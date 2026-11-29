/**
 * Optional OTA private-key vault (beta), one per app.
 *
 * GET    /app/:id/ota-key-vault -> status (app.read); the envelope too when the caller has app.upload_bundle
 * PUT    /app/:id/ota-key-vault -> store a customer-encrypted envelope            (app.update_settings)
 * DELETE /app/:id/ota-key-vault -> remove it                                       (app.update_settings)
 *
 * The envelope is encrypted on the customer's machine with a key derived from a vault secret that
 * never reaches Capgo (see cli/src/key/vault-envelope.ts). This module only checks its shape and that
 * the submitted public key hashes to the fingerprint bound inside the envelope; it cannot decrypt it.
 * Console sessions need verified MFA to write. Writes use compare-and-swap on "revision".
 */
import type { Context } from 'hono'
import type { AuthInfo, MiddlewareKeyVariables } from '../../utils/hono.ts'
import { quickError } from '../../utils/hono.ts'
import { assertJwtMfaAssurance } from '../../utils/jwt_mfa_assurance.ts'
import { cloudlog, cloudlogErr } from '../../utils/logging.ts'
import { closeClient, getPgClient } from '../../utils/pg.ts'
import { queryJson } from '../../utils/pg_rls.ts'
import { checkPermission } from '../../utils/rbac.ts'

export const OTA_KEY_VAULT_MAX_BODY_BYTES = 64 * 1024
const MIN_ITERATIONS = 600_000
const MAX_ITERATIONS = 10_000_000
const MAX_CIPHERTEXT_CHARS = 32 * 1024

type VaultContext = Context<MiddlewareKeyVariables>

interface OtaKeyVaultEnvelope {
  format: 'capgo-ota-key-vault'
  version: 1
  kdf: { name: 'PBKDF2-SHA256', iterations: number, salt: string }
  cipher: { name: 'AES-256-GCM', iv: string }
  ciphertext: string
  public_key_sha256: string
}

interface VaultRow {
  app_id: string
  envelope: OtaKeyVaultEnvelope
  public_key: string
  public_key_sha256: string
  revision: number
  created_at: string
  updated_at: string
}

function invalid(message: string): never {
  quickError(400, 'invalid_ota_key_vault', message, {}, undefined, { alert: false })
}

function parseAppId(value: string | undefined): string {
  if (!value || value.length > 255 || !/^[\w.-]+$/.test(value))
    quickError(400, 'invalid_parameter', 'app id is invalid', {}, undefined, { alert: false })
  return value
}

function decodedBase64Length(value: unknown): number {
  if (typeof value !== 'string' || !/^[A-Z0-9+/]+={0,2}$/i.test(value) || value.length % 4 !== 0)
    return -1
  return (value.length / 4) * 3 - (value.endsWith('==') ? 2 : value.endsWith('=') ? 1 : 0)
}

export function parseEnvelope(value: unknown): OtaKeyVaultEnvelope {
  const v = value as Partial<OtaKeyVaultEnvelope> | null
  if (!v || typeof v !== 'object' || Array.isArray(v))
    invalid('envelope must be an object')
  if (v.format !== 'capgo-ota-key-vault' || v.version !== 1)
    invalid('envelope format or version is not supported')
  const kdf = v.kdf
  if (!kdf || kdf.name !== 'PBKDF2-SHA256' || !Number.isInteger(kdf.iterations) || kdf.iterations < MIN_ITERATIONS || kdf.iterations > MAX_ITERATIONS)
    invalid(`envelope key derivation must be PBKDF2-SHA256 with ${MIN_ITERATIONS} to ${MAX_ITERATIONS} iterations`)
  if (decodedBase64Length(kdf.salt) !== 16)
    invalid('envelope salt must be 16 bytes of base64')
  const cipher = v.cipher
  if (!cipher || cipher.name !== 'AES-256-GCM' || decodedBase64Length(cipher.iv) !== 12)
    invalid('envelope cipher must be AES-256-GCM with a 12 byte IV')
  const ciphertextLength = decodedBase64Length(v.ciphertext)
  if (ciphertextLength <= 16 || (v.ciphertext as string).length > MAX_CIPHERTEXT_CHARS)
    invalid('envelope ciphertext is missing or too large')
  if (typeof v.public_key_sha256 !== 'string' || !/^[0-9a-f]{64}$/.test(v.public_key_sha256))
    invalid('envelope public_key_sha256 must be 64 lowercase hex characters')
  // Rebuild the object so no extra (possibly secret) fields are ever stored.
  return {
    format: 'capgo-ota-key-vault',
    version: 1,
    kdf: { name: 'PBKDF2-SHA256', iterations: kdf.iterations, salt: kdf.salt },
    cipher: { name: 'AES-256-GCM', iv: cipher.iv },
    ciphertext: v.ciphertext as string,
    public_key_sha256: v.public_key_sha256,
  }
}

function readDer(bytes: Uint8Array, offset: number): { tag: number, start: number, end: number } {
  if (offset + 2 > bytes.length)
    invalid('public_key is not a valid RSA public key')
  const tag = bytes[offset]
  let length = bytes[offset + 1]
  let start = offset + 2
  if (length & 0x80) {
    const count = length & 0x7F
    if (count === 0 || count > 2 || start + count > bytes.length || bytes[start] === 0)
      invalid('public_key is not a valid RSA public key')
    length = 0
    for (let i = 0; i < count; i++)
      length = length * 256 + bytes[start + i]
    start += count
    // DER: the long form is only for lengths >= 128, with no leading zero byte.
    if (length < 0x80)
      invalid('public_key is not canonical DER')
  }
  if (start + length > bytes.length)
    invalid('public_key is not a valid RSA public key')
  return { tag, start, end: start + length }
}

/** DER INTEGER: non-empty, positive (sign bit clear) and minimal (no redundant leading zero). */
function assertCanonicalPositiveInteger(der: Uint8Array, field: { start: number, end: number }, name: string) {
  if (field.end <= field.start || der[field.start] & 0x80)
    invalid(`public_key ${name} must be a positive integer`)
  if (der[field.start] === 0 && (field.end - field.start === 1 || !(der[field.start + 1] & 0x80)))
    invalid(`public_key ${name} is not canonical DER`)
}

/** PKCS#1 RSAPublicKey: SEQUENCE { INTEGER modulus (>= 2048 bits, positive), INTEGER exponent (odd, > 1) }. */
function assertRsaPublicKeyDer(der: Uint8Array) {
  const seq = readDer(der, 0)
  if (seq.tag !== 0x30 || seq.end !== der.length)
    invalid('public_key is not a valid RSA public key')
  const modulus = readDer(der, seq.start)
  const exponent = readDer(der, modulus.end)
  if (modulus.tag !== 0x02 || exponent.tag !== 0x02 || exponent.end !== seq.end)
    invalid('public_key is not a valid RSA public key')
  assertCanonicalPositiveInteger(der, modulus, 'modulus')
  assertCanonicalPositiveInteger(der, exponent, 'exponent')
  let first = modulus.start
  if (der[first] === 0x00)
    first++
  let bits = (modulus.end - first) * 8
  for (let top = der[first]; top !== undefined && !(top & 0x80) && bits > 0; top <<= 1)
    bits--
  if (bits < 2048)
    invalid('public_key must be an RSA key of at least 2048 bits')
  const e = der.subarray(exponent.start, exponent.end)
  if (e.length === 0 || e.length > 8 || !(e[e.length - 1] & 1) || (e.length === 1 && e[0] <= 1))
    invalid('public_key exponent is invalid')
}

/** SHA-256 hex of the PKCS#1 DER inside an `RSA PUBLIC KEY` PEM (same as the clients). */
export async function publicKeyFingerprint(publicKey: unknown): Promise<string> {
  if (typeof publicKey !== 'string' || publicKey.length > 8192)
    invalid('public_key must be an RSA PUBLIC KEY PEM')
  const match = /^-----BEGIN RSA PUBLIC KEY-----([A-Z0-9+/=\s]+)-----END RSA PUBLIC KEY-----$/i.exec(publicKey.trim())
  if (!match)
    invalid('public_key must be an RSA PUBLIC KEY PEM')
  let der: Uint8Array<ArrayBuffer>
  try {
    der = Uint8Array.from(atob(match[1].replace(/\s+/g, '')), ch => ch.charCodeAt(0))
  }
  catch {
    invalid('public_key must be an RSA PUBLIC KEY PEM')
  }
  assertRsaPublicKeyDer(der)
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', der))
  return Array.from(digest, b => b.toString(16).padStart(2, '0')).join('')
}

async function readJsonBody(c: VaultContext): Promise<Record<string, unknown>> {
  const declared = Number(c.req.header('content-length'))
  if (Number.isFinite(declared) && declared > OTA_KEY_VAULT_MAX_BODY_BYTES)
    quickError(413, 'payload_too_large', `Body must be at most ${OTA_KEY_VAULT_MAX_BODY_BYTES} bytes`, {}, undefined, { alert: false })
  const text = await c.req.text()
  if (text.length > OTA_KEY_VAULT_MAX_BODY_BYTES)
    quickError(413, 'payload_too_large', `Body must be at most ${OTA_KEY_VAULT_MAX_BODY_BYTES} bytes`, {}, undefined, { alert: false })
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

function parseExpectedRevision(value: unknown): number | undefined {
  if (value === undefined || value === null)
    return undefined
  if (!Number.isInteger(value) || (value as number) < 0)
    invalid('expected_revision must be a non-negative integer')
  return value as number
}

function requireAuth(c: VaultContext): AuthInfo {
  const auth = c.get('auth')
  if (!auth?.userId)
    quickError(401, 'unauthorized', 'Authentication required')
  return auth
}

async function requirePermission(c: VaultContext, permission: 'app.read' | 'app.upload_bundle' | 'app.update_settings', appId: string) {
  if (!(await checkPermission(c, permission, { appId }))) {
    cloudlog({ requestId: c.get('requestId'), message: 'OTA key vault permission denied', app_id: appId, permission })
    quickError(403, 'permission_denied', `Capgo permission denied: you do not have ${permission} for this app.`, { app_id: appId, permission }, undefined, { alert: false })
  }
}

/** Writes need app.update_settings; console sessions also need verified MFA when the user enrolled it. */
async function requireWriter(c: VaultContext, appId: string): Promise<AuthInfo> {
  const auth = requireAuth(c)
  await assertJwtMfaAssurance(c, auth)
  await requirePermission(c, 'app.update_settings', appId)
  return auth
}

async function withAdminPg<T>(c: VaultContext, run: (pg: Awaited<ReturnType<typeof getPgClient>>) => Promise<T>): Promise<T> {
  const pg = await getPgClient(c)
  try {
    return await run(pg)
  }
  catch (error) {
    cloudlogErr({ requestId: c.get('requestId'), message: 'OTA key vault query failed', error })
    quickError(503, 'database_unavailable', 'Cannot reach the OTA key vault')
  }
  finally {
    closeClient(c, pg)
  }
}

/** Write-path query: maps a missing app (FK violation) to 404 and any other failure to 503. */
async function writePg<T>(c: VaultContext, appId: string, run: (pg: Awaited<ReturnType<typeof getPgClient>>) => Promise<T>): Promise<T> {
  const pg = await getPgClient(c)
  try {
    return await run(pg)
  }
  catch (error) {
    if ((error as { code?: string })?.code === '23503')
      quickError(404, 'app_not_found', 'App not found', { app_id: appId }, undefined, { alert: false })
    cloudlogErr({ requestId: c.get('requestId'), message: 'OTA key vault write failed', app_id: appId, error })
    quickError(503, 'database_unavailable', 'Cannot reach the OTA key vault')
  }
  finally {
    closeClient(c, pg)
  }
}

async function loadRow(c: VaultContext, appId: string): Promise<VaultRow | null> {
  const rows = await withAdminPg(c, pg => queryJson<VaultRow>(
    pg,
    `SELECT app_id, envelope, public_key, public_key_sha256, revision, created_at, updated_at
    FROM public.app_ota_key_vault WHERE app_id = $1`,
    [appId],
  ))
  return rows[0] ?? null
}

/** Metadata-only audit row: never the envelope. */
async function writeAuditLog(c: VaultContext, auth: AuthInfo, input: { orgId: string, appId: string, operation: 'INSERT' | 'UPDATE' | 'DELETE', oldRow: Pick<VaultRow, 'public_key_sha256' | 'revision'> | null, newRow: Pick<VaultRow, 'public_key_sha256' | 'revision'> | null }) {
  const record = (row: typeof input.oldRow) => row ? JSON.stringify({ app_id: input.appId, public_key_sha256: row.public_key_sha256, revision: row.revision }) : null
  try {
    await withAdminPg(c, pg => pg.query(
      `INSERT INTO public.audit_logs (
        table_name, record_id, operation, org_id, user_id, actor_type, actor_user_id,
        actor_apikey_id, actor_apikey_name, old_record, new_record, changed_fields
      ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10::jsonb, $11::jsonb, $12::text[])`,
      [
        'app_ota_key_vault',
        input.appId,
        input.operation,
        input.orgId,
        auth.userId,
        auth.authType === 'apikey' ? 'apikey' : 'user',
        auth.userId,
        auth.apikey?.id ?? null,
        auth.apikey?.name ?? null,
        record(input.oldRow),
        record(input.newRow),
        input.operation === 'UPDATE' ? ['envelope'] : null,
      ],
    ))
  }
  catch {
    // withAdminPg already logged; an audit failure must not undo the write the caller saw.
  }
}

function statusBody(row: VaultRow | null, appId: string, includeEnvelope: boolean) {
  if (!row)
    return { app_id: appId, configured: false }
  return {
    app_id: appId,
    configured: true,
    revision: row.revision,
    public_key: row.public_key,
    public_key_sha256: row.public_key_sha256,
    kdf_iterations: row.envelope.kdf.iterations,
    created_at: row.created_at,
    updated_at: row.updated_at,
    ...(includeEnvelope ? { envelope: row.envelope } : {}),
  }
}

export async function getOtaKeyVault(c: VaultContext, rawAppId: string | undefined): Promise<Response> {
  const appId = parseAppId(rawAppId)
  requireAuth(c)
  await requirePermission(c, 'app.read', appId)
  const includeEnvelope = c.req.query('include_envelope') !== 'false' && await checkPermission(c, 'app.upload_bundle', { appId })
  const row = await loadRow(c, appId)
  return c.json({ ...statusBody(row, appId, includeEnvelope), envelope_access: includeEnvelope })
}

export async function putOtaKeyVault(c: VaultContext, rawAppId: string | undefined): Promise<Response> {
  const appId = parseAppId(rawAppId)
  const auth = await requireWriter(c, appId)
  const body = await readJsonBody(c)
  const envelope = parseEnvelope(body.envelope)
  const fingerprint = await publicKeyFingerprint(body.public_key)
  if (fingerprint !== envelope.public_key_sha256)
    invalid('public_key does not match the fingerprint bound in the envelope')
  const expectedRevision = parseExpectedRevision(body.expected_revision)
  const publicKey = `${(body.public_key as string).trim()}\n`

  // Every check below runs inside the write itself: reads go through the Hyperdrive cache and
  // could report a stale revision (or a stale "no row"), so they are never authoritative here.
  const expected = expectedRevision ?? 0
  const params = [appId, JSON.stringify(envelope), publicKey, fingerprint, auth.userId]
  type WriteRow = { row: VaultRow & Record<string, unknown>, owner_org: string | null, inserted?: boolean, old_public_key_sha256?: string }
  const result = await writePg(c, appId, async (pg) => {
    if (expected === 0) {
      // A conflicting upsert is a no-op update that returns the real stored row.
      return (await pg.query<WriteRow>(`INSERT INTO public.app_ota_key_vault
          (app_id, envelope, public_key, public_key_sha256, created_by, updated_by)
        VALUES ($1, $2::jsonb, $3, $4, $5, $5)
        ON CONFLICT (app_id) DO UPDATE SET app_id = EXCLUDED.app_id
        RETURNING to_json(app_ota_key_vault.*) AS row, (xmax = 0) AS inserted,
          (SELECT owner_org FROM public.apps WHERE app_id = $1) AS owner_org`, params)).rows[0] ?? null
    }
    const updated = (await pg.query<WriteRow>(`WITH old AS (
          SELECT public_key_sha256, revision FROM public.app_ota_key_vault
          WHERE app_id = $1 AND revision = $6::bigint FOR UPDATE
        )
        UPDATE public.app_ota_key_vault v SET
          envelope = $2::jsonb, public_key = $3, public_key_sha256 = $4,
          updated_by = $5, updated_at = now(), revision = nextval('public.app_ota_key_vault_revision_seq')
        FROM old WHERE v.app_id = $1 AND v.revision = old.revision
        RETURNING to_json(v.*) AS row, old.public_key_sha256 AS old_public_key_sha256,
          (SELECT owner_org FROM public.apps WHERE app_id = $1) AS owner_org`, [...params, expected])).rows[0]
    if (updated)
      return updated
    // Conflict: read the current key on the write path too (never from the read cache).
    const current = (await pg.query<{ row: VaultRow }>(
      'UPDATE public.app_ota_key_vault SET revision = revision WHERE app_id = $1 RETURNING to_json(app_ota_key_vault.*) AS row',
      [appId],
    )).rows[0]
    return { conflict: current?.row ?? null }
  })

  // The 409 carries the authoritative current key metadata, so clients show the key they must review.
  const conflict: (current: VaultRow | null) => never = current => quickError(409, 'ota_key_vault_conflict', current
    ? `A key is already stored (revision ${current.revision}). To replace it, resend with expected_revision ${current.revision}.`
    : 'No key is stored for this app anymore; resend with expected_revision 0.', {
    app_id: appId,
    revision: current ? Number(current.revision) : 0,
    current: current ? statusBody(current, appId, false) : { app_id: appId, configured: false },
  }, undefined, { alert: false })
  if (!result)
    conflict(null)
  if ('conflict' in result)
    conflict(result.conflict)
  if (result.inserted === false)
    conflict(result.row)
  const row = result.row
  const ownerOrg = result.owner_org
  const oldRow = result.old_public_key_sha256 ? { public_key_sha256: result.old_public_key_sha256, revision: expected } : null

  cloudlog({ requestId: c.get('requestId'), message: 'OTA key vault stored', app_id: appId, revision: row.revision })
  if (ownerOrg)
    await writeAuditLog(c, auth, { orgId: ownerOrg, appId, operation: oldRow ? 'UPDATE' : 'INSERT', oldRow, newRow: row })
  return c.json(statusBody(row, appId, false))
}

export async function deleteOtaKeyVault(c: VaultContext, rawAppId: string | undefined): Promise<Response> {
  const appId = parseAppId(rawAppId)
  const auth = await requireWriter(c, appId)
  const query = c.req.query('expected_revision')
  const expectedRevision = query === undefined || query === '' ? undefined : parseExpectedRevision(Number(query))
  const rows = await withAdminPg(c, pg => queryJson<Pick<VaultRow, 'public_key_sha256' | 'revision'> & { owner_org: string }>(
    pg,
    `DELETE FROM public.app_ota_key_vault v USING public.apps a
    WHERE v.app_id = $1 AND a.app_id = v.app_id AND ($2::bigint IS NULL OR v.revision = $2)
    RETURNING a.owner_org, v.public_key_sha256, v.revision`,
    [appId, expectedRevision ?? null],
  ))
  const deleted = rows[0]
  if (!deleted && expectedRevision !== undefined) {
    // Revision mismatch: report the current key, read on the write path (never the read cache).
    const current = (await writePg(c, appId, pg => pg.query<{ row: VaultRow }>(
      'UPDATE public.app_ota_key_vault SET revision = revision WHERE app_id = $1 RETURNING to_json(app_ota_key_vault.*) AS row',
      [appId],
    ))).rows[0]?.row
    if (current) {
      quickError(409, 'ota_key_vault_conflict', `The stored key changed (now revision ${current.revision}). Review it, then delete again with expected_revision ${current.revision}.`, {
        app_id: appId,
        revision: Number(current.revision),
        current: statusBody(current, appId, false),
      }, undefined, { alert: false })
    }
  }
  if (!deleted)
    quickError(404, 'ota_key_vault_not_found', 'No OTA key is stored for this app', { app_id: appId }, undefined, { alert: false })
  cloudlog({ requestId: c.get('requestId'), message: 'OTA key vault deleted', app_id: appId })
  await writeAuditLog(c, auth, { orgId: deleted.owner_org, appId, operation: 'DELETE', oldRow: deleted, newRow: null })
  return c.json({ status: 'ok', app_id: appId, deleted: true })
}
