import type { ReyloRows } from '../../reylo.generated.ts'
/**
 * Stored native build credentials (per app, per platform).
 *
 * GET    /build/credentials?app_id=            -> non-secret summary per platform (app.build_native)
 * PUT    /build/credentials                    -> validate, encrypt, upsert         (app.update_settings)
 * DELETE /build/credentials                    -> delete one platform               (app.update_settings)
 * POST   /build/credentials/upload-url         -> 10 min signed upload capability   (app.update_settings)
 * PUT    /build/credentials/upload/:token      -> raw JSON credentials, token auth only; single use; permission re-checked
 * GET|PUT|DELETE /build/credentials/session     -> the console's equivalents, authorized by the signed-in user
 *
 * Secrets never leave this module in clear except toward the builder in /build/request.
 * Request bodies are read from the raw stream (not cloned) so error reporters cannot
 * re-read and forward them; nothing here logs credential values.
 */
import type { Context } from 'hono'
import type { PgClient, PgQueryClient } from '../../utils/pg.ts'
import type { BuildCredentialsUploadClaims, BuildCredentialsWriteMode } from '../../utils/build_credentials_crypto.ts'
import type { BuildCredentialsSummary, BuildPlatform, CredentialRecord } from '../../utils/build_credentials_validation.ts'
import type { Database, Json } from '../../utils/supabase.types.ts'
import { sql } from '../../plugin_runtime/utils/pg_sql.ts'
import {
  BUILD_CREDENTIALS_UPLOAD_TTL_SECONDS,
  createBuildCredentialsUploadToken,
  getBuildCredentialsKeyring,
  getBuildCredentialsUploadSecret,
  openBuildCredentials,
  sealBuildCredentials,
  verifyBuildCredentialsUploadToken,
} from '../../utils/build_credentials_crypto.ts'
import {
  assertStorableCredentialKeys,
  BuildCredentialsValidationError,
  normalizeCredentialValues,
  parseCredentialRecord,
  summarizeCredentials,
  withoutStoredReservedEnvKeys,
} from '../../utils/build_credentials_validation.ts'
import { quickError } from '../../utils/hono.ts'
import { cloudlog, cloudlogErr, serializeError } from '../../utils/logging.ts'
import { closeClient, getPgExecutor, getPgClient, withPgTransaction } from '../../utils/pg.ts'
import { queryJson } from '../../utils/pg_rls.ts'
import { getPublicApiUrl } from '../../utils/publicApiUrl.ts'
import { checkPermission } from '../../utils/rbac.ts'

type ApikeyRow = Database['public']['Tables']['apikeys']['Row']

/** JSON body cap for PUT /build/credentials (base64 keystores/certs are a few hundred KB). */
export const BUILD_CREDENTIALS_MAX_BODY_BYTES = 10 * 1024 * 1024
const PLATFORMS: readonly BuildPlatform[] = ['ios', 'android']
const READ_PERMISSION = 'app.build_native' as const
// Signing secrets are admin-grade: only roles that can change app settings
// (app_admin, org_admin, org_super_admin) may write or delete them.
const WRITE_PERMISSION = 'app.update_settings' as const

export interface PutBuildCredentialsBody {
  app_id: string
  platform: BuildPlatform
  credentials: Record<string, string>
  mode?: BuildCredentialsWriteMode
}

export interface BuildCredentialsWriteResponse {
  app_id: string
  platform: BuildPlatform
  mode: BuildCredentialsWriteMode
  updated_at: string
  summary: BuildCredentialsSummary
}

export interface BuildCredentialsPlatformStatus {
  platform: BuildPlatform
  configured: boolean
  updated_at?: string
  created_at?: string
  summary?: BuildCredentialsSummary
}

function invalid(message: string): never {
  quickError(400, 'invalid_parameter', message, {}, undefined, { alert: false })
}

function asValidationError(error: unknown): never {
  if (error instanceof BuildCredentialsValidationError)
    quickError(400, 'invalid_build_credentials', error.message, {}, undefined, { alert: false })
  throw error
}

function parseAppId(value: unknown): string {
  if (typeof value !== 'string' || !value.trim())
    quickError(400, 'missing_parameter', 'app_id is required', {}, undefined, { alert: false })
  if (value.length > 255 || !/^[\w.-]+$/.test(value))
    invalid('app_id is invalid')
  return value
}

function parsePlatform(value: unknown): BuildPlatform {
  if (value === undefined || value === null || value === '')
    quickError(400, 'missing_parameter', 'platform is required', {}, undefined, { alert: false })
  if (!PLATFORMS.includes(value as BuildPlatform))
    invalid('platform must be ios or android')
  return value as BuildPlatform
}

function parseMode(value: unknown): BuildCredentialsWriteMode {
  if (value === undefined || value === null || value === '')
    return 'replace'
  if (value !== 'replace' && value !== 'merge')
    invalid('mode must be replace or merge')
  return value
}

/** Reads the raw request body once with a hard size cap (never cloned, never logged). */
async function readRawBody(c: Context, maxBytes = BUILD_CREDENTIALS_MAX_BODY_BYTES): Promise<string> {
  const declared = Number(c.req.header('content-length'))
  if (Number.isFinite(declared) && declared > maxBytes)
    quickError(413, 'payload_too_large', `Credentials body must be at most ${maxBytes} bytes`, {}, undefined, { alert: false })
  const stream = c.req.raw.body
  if (!stream)
    return ''
  const reader = stream.getReader()
  const chunks: Uint8Array[] = []
  let total = 0
  while (true) {
    const { done, value } = await reader.read()
    if (done)
      break
    total += value.byteLength
    if (total > maxBytes) {
      await reader.cancel().catch(() => {})
      quickError(413, 'payload_too_large', `Credentials body must be at most ${maxBytes} bytes`, {}, undefined, { alert: false })
    }
    chunks.push(value)
  }
  const bytes = new Uint8Array(total)
  let offset = 0
  for (const chunk of chunks) {
    bytes.set(chunk, offset)
    offset += chunk.byteLength
  }
  return new TextDecoder().decode(bytes)
}

async function readJsonBody(c: Context): Promise<Record<string, unknown>> {
  const text = await readRawBody(c)
  let parsed: unknown
  try {
    parsed = text ? JSON.parse(text) : {}
  }
  catch {
    invalid('Body must be valid JSON')
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed))
    invalid('Body must be a JSON object')
  return parsed as Record<string, unknown>
}

export async function requireAppPermission(c: Context, permission: typeof READ_PERMISSION | typeof WRITE_PERMISSION, appId: string, orgId?: string) {
  if (!(await checkPermission(c, permission, orgId ? { orgId, appId } : { appId }))) {
    cloudlog({ requestId: c.get('requestId'), message: 'Build credentials permission denied', app_id: appId, permission })
    quickError(403, 'permission_denied', `Capgo permission denied: you do not have ${permission} for this app.`, { app_id: appId, permission }, undefined, { alert: false })
  }
}

export async function withAdminPg<T>(c: Context, run: (pg: Awaited<ReturnType<typeof getPgClient>>) => Promise<T>): Promise<T> {
  const pg = await getPgClient(c)
  try {
    return await run(pg)
  }
  finally {
    closeClient(c, pg)
  }
}

export async function getAppOwnerOrg(c: Context, appId: string): Promise<string> {
  let data: { owner_org: string } | null = null
  let error: unknown = null
  try {
    data = await withAdminPg(c, async pg => (await pg.query<ReyloRows['getAppOwnerOrg']>('SELECT owner_org FROM public.apps WHERE app_id = $1', [appId])).rows[0] ?? null)
  }
  catch (err) {
    error = err
  }
  if (error) {
    cloudlogErr({ requestId: c.get('requestId'), message: 'Build credentials app lookup failed', app_id: appId, error })
    quickError(503, 'database_unavailable', 'Cannot load app')
  }
  if (!data)
    quickError(404, 'app_not_found', 'App not found', { app_id: appId }, undefined, { alert: false })
  return data.owner_org
}

type StoredRow = Pick<Database['public']['Tables']['app_build_credentials']['Row'], 'id' | 'platform' | 'ciphertext' | 'key_version' | 'summary' | 'created_at' | 'updated_at' | 'created_by'>

/**
 * Hyperdrive caches every SELECT by (query text, params) for about 60s, and the AGENTS.md hard rule
 * forbids bypassing that cache. Reads that run right before a credentials write (the write itself,
 * the signing setups) therefore use their own query text: the pre-write state they see (often "no
 * row yet") must never be cached under the key that /build/request, the install link and the status
 * route read, or a build started right after `build credentials push` gets that stale "not found".
 */
const STORED_ROWS_SQL = `SELECT id, platform, ciphertext, key_version, summary, created_at, updated_at, created_by
      FROM public.app_build_credentials
      WHERE app_id = $1 AND ($2::text IS NULL OR platform = $2)`
const STORED_ROWS_BEFORE_WRITE_SQL = `SELECT id, platform, ciphertext, key_version, summary, created_at, updated_at, created_by
      FROM public.app_build_credentials
      WHERE app_id = $1 AND platform = $2`

interface LoadStoredBuildCredentialsOptions {
  /** True when the caller reads to decide what to write next: uses the write path's cache key. */
  beforeWrite?: boolean
}

async function loadStoredRows(c: Context, appId: string, platform?: BuildPlatform, options: LoadStoredBuildCredentialsOptions = {}): Promise<StoredRow[]> {
  let data: StoredRow[] | null = null
  let error: unknown = null
  const beforeWrite = options.beforeWrite === true && platform !== undefined
  try {
    data = await withAdminPg(c, pg => queryJson<StoredRow>(
      pg,
      beforeWrite ? STORED_ROWS_BEFORE_WRITE_SQL : STORED_ROWS_SQL,
      beforeWrite ? [appId, platform] : [appId, platform ?? null],
    ))
  }
  catch (err) {
    error = err
  }
  if (error) {
    cloudlogErr({ requestId: c.get('requestId'), message: 'Build credentials load failed', app_id: appId, platform, error })
    quickError(503, 'database_unavailable', 'Cannot load stored build credentials')
  }
  return data ?? []
}

/**
 * Re-encrypts a row opened with the previous key, so rotation completes on read and
 * BUILD_CREDENTIALS_ENCRYPTION_KEY_PREVIOUS can be dropped. Best effort: guarded by the
 * key version read, so a concurrent write is never overwritten.
 */
async function resealWithCurrentKey(c: Context, secret: string, appId: string, platform: BuildPlatform, row: StoredRow, credentials: CredentialRecord): Promise<string> {
  try {
    const sealed = await sealBuildCredentials({ secret, appId, platform, credentials })
    try {
      const updated = await withAdminPg(c, pg => pg.query<ReyloRows['resealWithCurrentKey.updated']>(
        'UPDATE public.app_build_credentials SET ciphertext = $3, key_version = $4 WHERE id = $1 AND key_version = $2 AND ciphertext = $5 RETURNING ciphertext',
        [row.id, row.key_version, sealed.ciphertext, sealed.keyVersion, row.ciphertext],
      ))
      if (updated.rows.length > 0)
        return sealed.ciphertext
    }
    catch (error) {
      cloudlogErr({ requestId: c.get('requestId'), message: 'Build credentials reseal failed', app_id: appId, platform, error })
    }
  }
  catch (error) {
    cloudlogErr({ requestId: c.get('requestId'), message: 'Build credentials reseal failed', app_id: appId, platform, error: (error as Error)?.message })
  }
  return row.ciphertext
}

/**
 * Decrypts the stored credentials and opaque row version (`ciphertext`, unique per write via random IV)
 * for one app/platform; null when none are stored.
 */
export async function loadStoredBuildCredentialsWithVersion(c: Context, appId: string, platform: BuildPlatform, options: LoadStoredBuildCredentialsOptions = {}): Promise<{ credentials: CredentialRecord, updatedAt: string, version: string } | null> {
  const [row] = await loadStoredRows(c, appId, platform, options)
  if (!row)
    return null
  const keyring = getBuildCredentialsKeyring(c)
  try {
    const { credentials, needsReseal } = await openBuildCredentials({ keyring, appId, platform, ciphertext: row.ciphertext, keyVersion: row.key_version })
    const version = needsReseal
      ? await resealWithCurrentKey(c, keyring.current, appId, platform, row, credentials)
      : row.ciphertext
    return { credentials, updatedAt: row.updated_at, version }
  }
  catch (error) {
    // Message only: never serialize the ciphertext or plaintext.
    cloudlogErr({ requestId: c.get('requestId'), message: 'Stored build credentials cannot be decrypted', app_id: appId, platform, key_version: row.key_version, error: (error as Error)?.message })
    quickError(500, 'build_credentials_decrypt_failed', 'Stored build credentials cannot be decrypted. Save them again with `npx @capgo/cli@latest build credentials push`.', { app_id: appId, platform })
  }
}

/**
 * Decrypts the stored credentials for one app/platform; null when none are stored.
 * Used by /build/request (use_stored_credentials). Caller must have checked permission.
 */
export async function loadStoredBuildCredentials(c: Context, appId: string, platform: BuildPlatform, options: LoadStoredBuildCredentialsOptions = {}): Promise<CredentialRecord | null> {
  return (await loadStoredBuildCredentialsWithVersion(c, appId, platform, options))?.credentials ?? null
}

export interface AuditActor {
  userId: string
  apikeyId: number | null
  apikeyName: string | null
}

/** Summary-only audit row; the generic audit trigger is not used because it would copy ciphertext. */
async function writeAuditLog(c: Context, input: {
  orgId: string
  recordId: string
  operation: 'INSERT' | 'UPDATE' | 'DELETE'
  actor: AuditActor
  appId: string
  platform: BuildPlatform
  oldSummary: Json | null
  newSummary: Json | null
}) {
  const oldRecord = input.oldSummary === null ? null : { app_id: input.appId, platform: input.platform, summary: input.oldSummary }
  const newRecord = input.newSummary === null ? null : { app_id: input.appId, platform: input.platform, summary: input.newSummary }
  try {
    await withAdminPg(c, pg => pg.query(
      `INSERT INTO public.audit_logs (
        table_name, record_id, operation, org_id, user_id, actor_type, actor_user_id,
        actor_apikey_id, actor_apikey_name, old_record, new_record, changed_fields
      ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10::jsonb, $11::jsonb, $12::text[])`,
      [
        'app_build_credentials',
        input.recordId,
        input.operation,
        input.orgId,
        input.actor.userId,
        input.actor.apikeyId ? 'apikey' : 'user',
        input.actor.userId,
        input.actor.apikeyId,
        input.actor.apikeyName,
        oldRecord === null ? null : JSON.stringify(oldRecord),
        newRecord === null ? null : JSON.stringify(newRecord),
        input.operation === 'UPDATE' ? ['credentials'] : null,
      ],
    ))
  }
  catch (error) {
    cloudlogErr({ requestId: c.get('requestId'), message: 'Build credentials audit log insert failed', app_id: input.appId, platform: input.platform, error })
  }
}

function preserveExtensionProfiles(actor: AuditActor, base: CredentialRecord, incoming: CredentialRecord, normalized: CredentialRecord) {
  // The console edits the main profile. Preserve extension profiles in the same version-checked write.
  if (actor.apikeyId === null && base.CAPGO_IOS_PROVISIONING_MAP && incoming.CAPGO_IOS_PROVISIONING_MAP) {
    normalized.CAPGO_IOS_PROVISIONING_MAP = JSON.stringify({
      ...JSON.parse(base.CAPGO_IOS_PROVISIONING_MAP),
      ...JSON.parse(normalized.CAPGO_IOS_PROVISIONING_MAP!),
    })
  }
}

export interface StoreBuildCredentialsInput {
  appId: string
  platform: BuildPlatform
  mode: BuildCredentialsWriteMode
  incoming: unknown
  actor: AuditActor
  /** Merge guard: abort with 409 build_credentials_key_exists when this key is already stored. */
  onlyIfKeyAbsent?: string
  /** Optimistic CAS guard against the opaque row version (unique ciphertext) read before slow external work. */
  expectedVersion?: string | null
  /**
   * The credentials the caller holds at `expectedVersion` (e.g. returned by its previous save).
   * With both set, a merge builds on this snapshot and the write itself enforces the version, so a
   * pre-read served from the read cache (up to 60s old) cannot reject the caller's own next save.
   */
  expectedCredentials?: CredentialRecord
  /** Runs after validation, right before the write (single-use upload token burn). */
  beforeWrite?: () => Promise<void>
  /**
   * Optional transactional invariant check run inside the same transaction as the credential write,
   * after locking `public.apps` FOR UPDATE for `appId` (e.g. re-checking enrolled Ad Hoc devices
   * atomically against concurrent enrollments).
   */
  verifyInTx?: (client: PgQueryClient) => Promise<void>
}

/** Internal write returning the merged credentials snapshot and new opaque version alongside the public response. */
export async function storeBuildCredentialsWithVersion(c: Context, input: StoreBuildCredentialsInput): Promise<{ response: BuildCredentialsWriteResponse, version: string, credentials: CredentialRecord }> {
  const { appId, platform, mode, actor } = input
  let incoming: CredentialRecord
  try {
    incoming = parseCredentialRecord(input.incoming)
    assertStorableCredentialKeys(incoming)
  }
  catch (error) {
    asValidationError(error)
  }

  const keyring = getBuildCredentialsKeyring(c)
  const ownerOrg = await getAppOwnerOrg(c, appId)
  // Write-path cache key: never seeds the "not found yet" read that /build/request would reuse.
  const [existing] = await loadStoredRows(c, appId, platform, { beforeWrite: true })
  const known = mode === 'merge' && typeof input.expectedVersion === 'string' && input.expectedCredentials
    ? { version: input.expectedVersion, credentials: input.expectedCredentials }
    : null

  if (!known && mode === 'merge' && input.expectedVersion !== undefined && (existing?.ciphertext ?? null) !== input.expectedVersion) {
    quickError(409, 'build_credentials_conflict', 'The stored credentials changed while merging; retry the merge.', { app_id: appId, platform }, undefined, { alert: false })
  }

  let base: CredentialRecord = {}
  if (known) {
    base = withoutStoredReservedEnvKeys(known.credentials)
  }
  else if (mode === 'merge' && existing) {
    try {
      base = withoutStoredReservedEnvKeys((await openBuildCredentials({ keyring, appId, platform, ciphertext: existing.ciphertext, keyVersion: existing.key_version })).credentials)
    }
    catch (error) {
      cloudlogErr({ requestId: c.get('requestId'), message: 'Stored build credentials cannot be decrypted for merge', app_id: appId, platform, error: (error as Error)?.message })
      quickError(409, 'build_credentials_decrypt_failed', 'Existing stored credentials cannot be decrypted; use mode "replace"', { app_id: appId, platform }, undefined, { alert: false })
    }
  }

  if (mode === 'merge' && input.onlyIfKeyAbsent && base[input.onlyIfKeyAbsent]) {
    quickError(409, 'build_credentials_key_exists', `${input.onlyIfKeyAbsent} is already stored for this app.`, { app_id: appId, platform, key: input.onlyIfKeyAbsent }, undefined, { alert: false })
  }

  let normalized: CredentialRecord
  try {
    normalized = normalizeCredentialValues(platform, { ...base, ...incoming })
    preserveExtensionProfiles(actor, base, incoming, normalized)
  }
  catch (error) {
    asValidationError(error)
  }
  if (Object.keys(normalized).length === 0)
    invalid('credentials must contain at least one non-empty value')

  const sealed = await sealBuildCredentials({ secret: keyring.current, appId, platform, credentials: normalized })
  const summary = summarizeCredentials(platform, normalized)
  const now = new Date().toISOString()

  if (input.beforeWrite)
    await input.beforeWrite()

  const values = {
    app_id: appId,
    owner_org: ownerOrg,
    platform,
    ciphertext: sealed.ciphertext,
    key_version: sealed.keyVersion,
    summary: summary as unknown as Json,
    created_by: existing ? existing.created_by : actor.userId,
    updated_by: actor.userId,
    updated_at: now,
  }
  // A merge is built on one exact row version (the caller's known one, else the one read): write it
  // only if the stored ciphertext, unique per write, is still that version. Nothing else can slip
  // past, and a stale cached read can only fail safely as a conflict. A first merge (no version)
  // inserts only, so a concurrent first write is a conflict, not lost.
  const casVersion = known ? known.version : (existing?.ciphertext ?? null)
  const params = [
    values.app_id,
    values.owner_org,
    values.platform,
    values.ciphertext,
    values.key_version,
    JSON.stringify(values.summary),
    values.created_by,
    values.updated_by,
    values.updated_at,
  ]
  const insertSql = `INSERT INTO public.app_build_credentials
      (app_id, owner_org, platform, ciphertext, key_version, summary, created_by, updated_by, updated_at)
      VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7, $8, $9)`
  // `inserted` comes from the write itself, so the audit operation stays right even when the
  // cached pre-read above is up to 60s old. xmax = 0 tells an upsert's insert from its conflict
  // update; a plain UPDATE also leaves xmax = 0 on the new row, so the merge paths state it.
  const returning = 'RETURNING id, updated_at, (xmax = 0) AS inserted'
  const returningUpdated = 'RETURNING id, updated_at, false AS inserted'
  const returningInserted = 'RETURNING id, updated_at, true AS inserted'
  let row: { id: string, updated_at: string, inserted: boolean } | null = null
  let error: { code?: string } | null = null
  try {
    const executeWrite = async (queryClient: PgClient | PgQueryClient) => {
      return mode !== 'merge'
        // created_by is kept from the stored row on conflict (the pre-read may be stale).
        ? queryJson<{ id: string, updated_at: string, inserted: boolean }>(queryClient, `${insertSql}
      ON CONFLICT (app_id, platform) DO UPDATE SET
        owner_org = EXCLUDED.owner_org,
        ciphertext = EXCLUDED.ciphertext,
        key_version = EXCLUDED.key_version,
        summary = EXCLUDED.summary,
        updated_by = EXCLUDED.updated_by,
        updated_at = EXCLUDED.updated_at
      ${returning}`, params)
        : casVersion
          ? queryJson<{ id: string, updated_at: string, inserted: boolean }>(queryClient, `UPDATE public.app_build_credentials SET
          owner_org = $2, ciphertext = $4, key_version = $5, summary = $6::jsonb,
          created_by = COALESCE(created_by, $7::uuid), updated_by = $8, updated_at = $9
        WHERE app_id = $1 AND platform = $3 AND ciphertext = $10
        ${returningUpdated}`, [...params, casVersion])
          : queryJson<{ id: string, updated_at: string, inserted: boolean }>(queryClient, `${insertSql} ${returningInserted}`, params)
    }
    const rows = await withAdminPg(c, pg => input.verifyInTx
      ? withPgTransaction(pg, async (txClient) => {
          const locked = await txClient.query<ReyloRows['storeBuildCredentialsWithVersion.locked']>('SELECT owner_org FROM public.apps WHERE app_id = $1 FOR UPDATE', [appId])
          if (locked.rows[0]?.owner_org !== ownerOrg)
            quickError(409, 'build_credentials_conflict', 'The app moved to another organization while its credentials were saving; retry the save.', { app_id: appId, platform }, undefined, { alert: false })
          await input.verifyInTx!(txClient)
          return executeWrite(txClient)
        })
      : executeWrite(pg))
    row = rows[0] ?? null
  }
  catch (err) {
    if (err && typeof err === 'object' && 'status' in err)
      throw err
    error = err as { code?: string }
  }
  if (mode === 'merge' && ((!error && !row) || error?.code === '23505'))
    quickError(409, 'build_credentials_conflict', 'The stored credentials changed while merging; retry the merge. If you used a signed upload URL, request a new one: each URL works only once.', { app_id: appId, platform }, undefined, { alert: false })
  if (error || !row) {
    cloudlogErr({ requestId: c.get('requestId'), message: 'Build credentials upsert failed', app_id: appId, platform, error })
    quickError(503, 'database_unavailable', 'Cannot store build credentials')
  }

  cloudlog({ requestId: c.get('requestId'), message: 'Build credentials stored', app_id: appId, platform, mode, key_count: summary.keys.length, missing_count: summary.missing.length })
  await writeAuditLog(c, {
    orgId: ownerOrg,
    recordId: row.id,
    operation: row.inserted ? 'INSERT' : 'UPDATE',
    actor,
    appId,
    platform,
    oldSummary: row.inserted
      ? null
      : known
        ? summarizeCredentials(platform, known.credentials) as unknown as Json
        : (existing?.summary ?? null),
    newSummary: summary as unknown as Json,
  })

  return {
    response: { app_id: appId, platform, mode, updated_at: row.updated_at, summary },
    version: sealed.ciphertext,
    credentials: normalized,
  }
}

/** Validate + encrypt + upsert. Shared by the API-key PUT and the token upload PUT. */
export async function storeBuildCredentials(c: Context, input: StoreBuildCredentialsInput): Promise<BuildCredentialsWriteResponse> {
  return (await storeBuildCredentialsWithVersion(c, input)).response
}

export function actorFromApikey(c: Context, apikey: ApikeyRow): AuditActor {
  const authKey = (c.get('auth')?.apikey as ApikeyRow | undefined) ?? apikey
  return { userId: apikey.user_id, apikeyId: authKey?.id ?? null, apikeyName: authKey?.name ?? null }
}

/** API key callers are audited by key; console sessions must be a signed-in user. */
function resolveWriteActor(c: Context, apikey?: ApikeyRow): AuditActor {
  if (apikey)
    return actorFromApikey(c, apikey)
  const auth = c.get('auth')
  if (auth?.authType !== 'jwt' || !auth.userId)
    quickError(401, 'unauthorized', 'A signed-in user is required')
  return { userId: auth.userId, apikeyId: null, apikeyName: null }
}

// ---------------------------------------------------------------------------
// Handlers
// ---------------------------------------------------------------------------

export async function getBuildCredentialsStatus(c: Context): Promise<Response> {
  const appId = parseAppId(c.req.query('app_id'))
  await requireAppPermission(c, READ_PERMISSION, appId)
  const rows = await loadStoredRows(c, appId)
  const platforms: BuildCredentialsPlatformStatus[] = PLATFORMS.map((platform) => {
    const row = rows.find(r => r.platform === platform)
    return row
      ? { platform, configured: true, created_at: row.created_at, updated_at: row.updated_at, summary: row.summary as unknown as BuildCredentialsSummary }
      : { platform, configured: false }
  })
  return c.json({ app_id: appId, platforms })
}

export async function putBuildCredentials(c: Context, apikey?: ApikeyRow): Promise<Response> {
  const body = await readJsonBody(c)
  const appId = parseAppId(body.app_id)
  const platform = parsePlatform(body.platform)
  const mode = parseMode(body.mode)
  await requireAppPermission(c, WRITE_PERMISSION, appId)
  const actor = resolveWriteActor(c, apikey)
  const result = await storeBuildCredentials(c, { appId, platform, mode, incoming: body.credentials, actor })
  return c.json(result)
}

export async function deleteBuildCredentials(c: Context, apikey?: ApikeyRow): Promise<Response> {
  let body: Record<string, unknown>
  try {
    body = await readJsonBody(c)
  }
  catch {
    body = {}
  }
  const query = c.req.query()
  const appId = parseAppId(body.app_id ?? query.app_id)
  const platform = parsePlatform(body.platform ?? query.platform)
  await requireAppPermission(c, WRITE_PERMISSION, appId)
  const actor = resolveWriteActor(c, apikey)

  type DeletedRow = Pick<Database['public']['Tables']['app_build_credentials']['Row'], 'id' | 'owner_org' | 'summary' | 'updated_at'>
  let data: DeletedRow[] | null = null
  let error: unknown = null
  try {
    data = await withAdminPg(c, pg => queryJson<DeletedRow>(
      pg,
      // Audited under the app's current organization: owner_org on the row is not updated by app transfers.
      `DELETE FROM public.app_build_credentials AS cred WHERE cred.app_id = $1 AND cred.platform = $2
       RETURNING cred.id, COALESCE((SELECT a.owner_org FROM public.apps AS a WHERE a.app_id = cred.app_id), cred.owner_org) AS owner_org, cred.summary, cred.updated_at`,
      [appId, platform],
    ))
  }
  catch (err) {
    error = err
  }
  if (error) {
    cloudlogErr({ requestId: c.get('requestId'), message: 'Build credentials delete failed', app_id: appId, platform, error })
    quickError(503, 'database_unavailable', 'Cannot delete build credentials')
  }
  const deleted = data?.[0]
  if (!deleted)
    quickError(404, 'build_credentials_not_found', 'No stored build credentials for this app and platform', { app_id: appId, platform }, undefined, { alert: false })

  cloudlog({ requestId: c.get('requestId'), message: 'Build credentials deleted', app_id: appId, platform })
  await writeAuditLog(c, {
    orgId: deleted.owner_org,
    recordId: deleted.id,
    operation: 'DELETE',
    actor,
    appId,
    platform,
    oldSummary: deleted.summary,
    newSummary: null,
  })
  // The deleted row's version (server clock): clients hide cached copies up to it, not rows written after.
  return c.json({ status: 'ok', app_id: appId, platform, deleted: true, deleted_updated_at: deleted.updated_at })
}

export async function createBuildCredentialsUploadUrl(c: Context, apikey: ApikeyRow): Promise<Response> {
  const body = await readJsonBody(c)
  const appId = parseAppId(body.app_id)
  const platform = parsePlatform(body.platform)
  const mode = parseMode(body.mode)
  await requireAppPermission(c, WRITE_PERMISSION, appId)
  // Fail early (503) when storage is not configured instead of after the upload.
  getBuildCredentialsKeyring(c)

  const authKey = (c.get('auth')?.apikey as ApikeyRow | undefined) ?? apikey
  const exp = Math.floor(Date.now() / 1000) + BUILD_CREDENTIALS_UPLOAD_TTL_SECONDS
  const token = await createBuildCredentialsUploadToken(getBuildCredentialsUploadSecret(c), {
    app_id: appId,
    platform,
    mode,
    user_id: apikey.user_id,
    apikey_id: authKey.id,
    exp,
  })
  const baseUrl = getPublicApiUrl(c)
  const uploadUrl = `${baseUrl}/build/credentials/upload/${token}`
  cloudlog({ requestId: c.get('requestId'), message: 'Build credentials upload URL created', app_id: appId, platform, mode })
  return c.json({
    app_id: appId,
    platform,
    mode,
    method: 'PUT',
    upload_url: uploadUrl,
    content_type: 'application/json',
    max_bytes: BUILD_CREDENTIALS_MAX_BODY_BYTES,
    expires_at: new Date(exp * 1000).toISOString(),
    curl: `curl -fsS -X PUT -H 'Content-Type: application/json' --data-binary @credentials.json '${uploadUrl}'`,
  })
}

/**
 * Re-checks, at upload time, that the API key that minted the token still exists, is not
 * expired, belongs to the same user, and still holds the write permission on the app.
 * Mirrors rbac_check_permission_direct's API-key principal branch.
 */
async function assertUploadTokenStillAuthorized(c: Context, claims: BuildCredentialsUploadClaims): Promise<AuditActor> {
  let pgClient: Awaited<ReturnType<typeof getPgClient>> | undefined
  try {
    pgClient = await getPgClient(c)
    const result = await getPgExecutor(pgClient).execute<ReyloRows['assertUploadTokenStillAuthorized']>(sql`
      SELECT
        k.user_id::text AS user_id,
        k.name AS name,
        public.is_apikey_expired(k.expires_at) AS expired,
        public.rbac_has_permission(
          public.rbac_principal_apikey(),
          k.rbac_id,
          ${WRITE_PERMISSION},
          a.owner_org,
          a.app_id,
          NULL::bigint
        ) AS allowed
      FROM public.apikeys AS k
      JOIN public.apps AS a ON a.app_id = ${claims.app_id}
      WHERE k.id = ${claims.apikey_id}
      LIMIT 1
    `)
    const row = result.rows[0]
    if (!row || row.user_id !== claims.user_id || row.expired === true || row.allowed !== true) {
      cloudlog({ requestId: c.get('requestId'), message: 'Build credentials upload token no longer authorized', app_id: claims.app_id, platform: claims.platform })
      quickError(403, 'permission_denied', `Capgo permission denied: you do not have ${WRITE_PERMISSION} for this app.`, { app_id: claims.app_id }, undefined, { alert: false })
    }
    return { userId: claims.user_id, apikeyId: claims.apikey_id, apikeyName: row.name ?? null }
  }
  catch (error) {
    if (error && typeof error === 'object' && 'status' in error)
      throw error
    cloudlogErr({ requestId: c.get('requestId'), message: 'Build credentials upload permission check failed', error: serializeError(error) })
    quickError(503, 'database_unavailable', 'Cannot verify upload permission')
  }
  finally {
    if (pgClient)
      closeClient(c, pgClient)
  }
}

/**
 * Burns the upload token (its signed nonce) atomically, so a URL works exactly once.
 * Called after validation, so a rejected file can be fixed and re-sent with the same URL.
 * Also prunes a bounded batch of expired entries (an expired token is refused by its exp anyway).
 */
async function consumeUploadToken(c: Context, claims: BuildCredentialsUploadClaims): Promise<void> {
  let pgClient: Awaited<ReturnType<typeof getPgClient>> | undefined
  let consumed = false
  try {
    pgClient = await getPgClient(c)
    const result = await getPgExecutor(pgClient).execute<ReyloRows['consumeUploadToken']>(sql`
      WITH pruned AS (
        DELETE FROM public.build_credentials_upload_token_uses
        WHERE nonce IN (
          SELECT nonce FROM public.build_credentials_upload_token_uses
          WHERE expires_at < now()
          ORDER BY expires_at
          LIMIT 100
        )
      )
      INSERT INTO public.build_credentials_upload_token_uses (nonce, app_id, expires_at)
      VALUES (${claims.nonce}, ${claims.app_id}, to_timestamp(${claims.exp}))
      ON CONFLICT (nonce) DO NOTHING
      RETURNING nonce
    `)
    consumed = result.rows.length === 1
  }
  catch (error) {
    cloudlogErr({ requestId: c.get('requestId'), message: 'Build credentials upload token consume failed', app_id: claims.app_id, error: serializeError(error) })
    quickError(503, 'database_unavailable', 'Cannot verify upload URL', {}, undefined, { alert: false })
  }
  finally {
    if (pgClient)
      closeClient(c, pgClient)
  }
  if (!consumed) {
    cloudlog({ requestId: c.get('requestId'), message: 'Build credentials upload token replayed', app_id: claims.app_id, platform: claims.platform })
    quickError(409, 'upload_url_used', 'This credentials upload URL was already used; request a new one', {}, undefined, { alert: false })
  }
}

export async function uploadBuildCredentialsWithToken(c: Context, token: string): Promise<Response> {
  const verification = await verifyBuildCredentialsUploadToken(getBuildCredentialsUploadSecret(c), token)
  if (!verification.ok) {
    quickError(401, verification.reason === 'expired' ? 'upload_url_expired' : 'invalid_upload_token', verification.reason === 'expired'
      ? 'This credentials upload URL has expired; request a new one'
      : 'Invalid credentials upload URL', {}, undefined, { alert: false })
  }
  const { claims } = verification
  // Read (and so consume) the body before any DB work: an error report can then never
  // re-read it, and on_error never copies /build/credentials bodies anyway.
  const body = await readJsonBody(c)
  const actor = await assertUploadTokenStillAuthorized(c, claims)
  const incoming = unwrapSavedCredentialsFile(body, claims.app_id, claims.platform)
  const result = await storeBuildCredentials(c, {
    appId: claims.app_id,
    platform: claims.platform,
    mode: claims.mode,
    incoming,
    actor,
    beforeWrite: () => consumeUploadToken(c, claims),
  })
  return c.json(result)
}

/**
 * Accepts the flat one-platform record, `{ "<platform>": {...} }`, or the whole CLI saved
 * credentials file `{ "<appId>": { "<platform>": {...} } }` (only this app/platform is kept;
 * everything else in the file is discarded and never stored).
 */
export function unwrapSavedCredentialsFile(body: Record<string, unknown>, appId: string, platform: BuildPlatform): unknown {
  const isRecord = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value)
  const appEntry = body[appId]
  if (isRecord(appEntry)) {
    if (isRecord(appEntry[platform]))
      return appEntry[platform]
    quickError(400, 'invalid_build_credentials', `The credentials file has no ${platform} credentials for ${appId}`, {}, undefined, { alert: false })
  }
  const platformEntry = body[platform]
  if (isRecord(platformEntry))
    return platformEntry
  return body
}
