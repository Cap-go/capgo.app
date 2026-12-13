import type { Context } from 'hono'
import type { PgAuthLookupResult } from './pg_auth_lookup.ts'
import type { APIKeyRateLimitScope } from './rate_limit.ts'
import type { Database } from './supabase.types.ts'
import { and, eq, isNull, or, sql } from 'drizzle-orm'
import { honoFactory, quickError, simpleRateLimit } from './hono.ts'
import { getClaimsFromJWT } from './hono_jwt.ts'
import { cloudlog } from './logging.ts'
import { getInternalVerifiedApikey } from './internal_dispatch_auth.ts'
import { closeClient, getDrizzleClient, getPgClient, logPgError } from './pg.ts'
import { throwDatabaseUnavailable } from './pg_auth_lookup.ts'
import { waitAuthPgRetryJitter } from './pg_auth_retry.ts'
import { isFreshPgClientRetryError } from './pg_errors.ts'
import * as schema from './postgres_schema.ts'
import { getClientIP, isAPIKeyRateLimited, isIPRateLimited, recordAPIKeyUsage, recordFailedAuth, setAPIKeyRateLimitHeaders, setFailedAuthRateLimitPolicyHeader } from './rate_limit.ts'
import { buildRateLimitInfo } from './rateLimitInfo.ts'
import { checkKey, checkKeyById } from './supabase.ts'

// TODO: make universal middleware who
//  Accept authorization header (JWT)
//  Accept capgkey header (legacy apikey header name for CLI)
//  Accept x-api-key header (new apikey header name for CLI + public api)
//  Accept x-limited-key-id header (subkey id, for whitelabel api, only work in combination with x-api-key)
// It sets apikey, capgkey, subkey to the context
// It throws an error if the apikey is invalid
// It throws an error if the subkey is invalid
// It throws an error if the apikey is invalid and the subkey is invalid
// It throws an error if the apikey is invalid and the subkey is invalid
// It throws an error if no apikey or subkey is provided

/**
 * API keys are a UUID, optionally prefixed with `capgo_` (every key generated since the prefix
 * was introduced). Older keys stay bare UUIDs and must keep working.
 */
function isApiKeyFormat(str: string) {
  return /^(?:capgo_)?[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(str)
}

function maskSecret(value?: string | null) {
  if (!value) {
    return undefined
  }
  return `${value.slice(0, 8)}...`
}

/**
 * SQL condition for non-expired API keys: expires_at IS NULL OR expires_at > now()
 */
const notExpiredCondition = or(
  isNull(schema.apikeys.expires_at),
  sql`${schema.apikeys.expires_at} > now()`,
)

// Type for the find_apikey_by_value result
type FindApikeyByValueResult = {
  id: number
  created_at: string | null
  user_id: string
  key: string | null
  key_hash: string | null
  rbac_id: string
  updated_at: string | null
  name: string
  expires_at: string | null
} & Record<string, unknown>

/**
 * Check API key using Postgres/Drizzle instead of Supabase SDK
 * Uses find_apikey_by_value SQL function to look up both plain-text and hashed keys
 */
type ApikeyRow = Database['public']['Tables']['apikeys']['Row']

function mapFindApikeyRow(apiKey: FindApikeyByValueResult): ApikeyRow {
  return {
    id: Number(apiKey.id),
    created_at: apiKey.created_at,
    user_id: apiKey.user_id,
    key: apiKey.key,
    key_hash: apiKey.key_hash,
    rbac_id: apiKey.rbac_id,
    updated_at: apiKey.updated_at,
    name: apiKey.name,
    expires_at: apiKey.expires_at,
  } as ApikeyRow
}

async function checkKeyPg(
  _c: Context,
  keyString: string,
  drizzleClient: ReturnType<typeof getDrizzleClient>,
): Promise<PgAuthLookupResult<ApikeyRow>> {
  try {
    const result = await drizzleClient.execute<FindApikeyByValueResult>(
      sql`SELECT * FROM find_apikey_by_value(${keyString})`,
    )

    const apiKey = result.rows[0]
    if (!apiKey) {
      cloudlog({ requestId: _c.get('requestId'), message: 'Invalid apikey (pg)', keyStringPrefix: keyString?.substring(0, 8) })
      return { kind: 'not_found' }
    }

    if (apiKey.expires_at && new Date(apiKey.expires_at) < new Date()) {
      cloudlog({ requestId: _c.get('requestId'), message: 'Apikey expired (pg)', keyStringPrefix: keyString?.substring(0, 8) })
      return { kind: 'not_found' }
    }

    return { kind: 'ok', value: mapFindApikeyRow(apiKey) }
  }
  catch (e: unknown) {
    logPgError(_c, 'checkKeyPg', e)
    return { kind: 'db_error', error: e }
  }
}

/**
 * Check API key by ID using Postgres/Drizzle instead of Supabase SDK
 * Expiration is checked directly in SQL query - no JS check needed
 */
async function checkKeyByIdPg(
  _c: Context,
  id: number,
  drizzleClient: ReturnType<typeof getDrizzleClient>,
  expectedUserId?: string,
): Promise<PgAuthLookupResult<ApikeyRow>> {
  try {
    const conditions = [
      eq(schema.apikeys.id, id),
      notExpiredCondition,
    ]
    if (expectedUserId) {
      conditions.push(eq(schema.apikeys.user_id, expectedUserId))
    }
    const result = await drizzleClient
      .select()
      .from(schema.apikeys)
      .where(and(
        ...conditions,
      ))
      .limit(1)
      .then(data => data[0])

    if (!result) {
      return { kind: 'not_found' }
    }

    return {
      kind: 'ok',
      value: {
        id: result.id,
        created_at: result.created_at?.toISOString() || null,
        user_id: result.user_id,
        key: result.key,
        key_hash: result.key_hash,
        rbac_id: result.rbac_id,
        updated_at: result.updated_at?.toISOString() || null,
        name: result.name,
        expires_at: result.expires_at?.toISOString() || null,
      } as ApikeyRow,
    }
  }
  catch (e: unknown) {
    logPgError(_c, 'checkKeyByIdPg', e)
    return { kind: 'db_error', error: e }
  }
}

/**
 * Parses and validates the x-limited-key-id header.
 *
 * Empty or malformed header values are treated as failed auth attempts so they
 * participate in the IP throttling flow like other invalid credentials.
 *
 * @param c - Hono context used to read headers and record failed auth attempts.
 * @returns The parsed subkey id when present and valid, otherwise null.
 */
async function getSubkeyId(c: Context) {
  if (!c.req.raw.headers.has('x-limited-key-id')) {
    return null
  }

  const headerValue = c.req.header('x-limited-key-id') ?? ''
  if (!/^[1-9]\d*$/.test(headerValue)) {
    await recordFailedAuth(c)
    return quickError(401, 'invalid_subkey', 'Invalid x-limited-key-id')
  }

  const subkeyId = Number(headerValue)
  if (!Number.isSafeInteger(subkeyId)) {
    await recordFailedAuth(c)
    return quickError(401, 'invalid_subkey', 'Invalid x-limited-key-id')
  }

  return subkeyId
}

/**
 * Persists the authenticated API key on the context for downstream middleware.
 *
 * @param c - Hono context used to store auth data.
 * @param apikey - The row representing the authenticated API key.
 * @param keyString - The raw API key string that was provided.
 */
export function setApiKeyAuthContext(c: Context, apikey: Database['public']['Tables']['apikeys']['Row'], keyString: string) {
  c.set('auth', {
    userId: apikey.user_id,
    authType: 'apikey',
    apikey,
    jwt: null,
  })
  c.set('apikey', apikey)
  c.set('parentApikey', apikey)
  c.set('capgkey', keyString)
}

/**
 * Overrides the context auth payload with the subkey and its owning user id.
 *
 * @param c - Hono context used to store auth data.
 * @param userId - The owner of the parent API key.
 * @param subkey - The row representing the validated subkey.
 * @param subkeySecret - The plaintext subkey secret to propagate to downstream checks.
 */
function setSubkeyAuthContext(c: Context, userId: string, subkey: Database['public']['Tables']['apikeys']['Row'], subkeySecret: string) {
  c.set('auth', {
    userId,
    authType: 'apikey',
    apikey: subkey,
    jwt: null,
  })
  c.set('apikey', subkey)
  c.set('subkey', subkey)
  c.set('capgkey', subkeySecret)
}

/**
 * Ensures the subkey enforces at least one organization or application limit.
 *
 * @param c - Hono context used for logging.
 * @param subkey - The candidate subkey row.
 * @returns quickError response when invalid limits are detected, otherwise null.
 */
async function hasLimitedRbacSubkeyScope(
  c: Context,
  subkey: Database['public']['Tables']['apikeys']['Row'],
) {
  if (!subkey.rbac_id)
    return false

  let pgClient: Awaited<ReturnType<typeof getPgClient>> | null = null
  try {
    pgClient = await getPgClient(c)
    const result = await pgClient.query<{ is_limited: boolean }>(
      `
      WITH user_orgs AS (
        SELECT rb.org_id
        FROM public.role_bindings rb
        WHERE rb.principal_type = public.rbac_principal_user()
          AND rb.principal_id = $1::uuid
          AND rb.org_id IS NOT NULL
          AND (rb.expires_at IS NULL OR rb.expires_at > now())

        UNION

        SELECT g.org_id
        FROM public.group_members gm
        INNER JOIN public.groups g ON g.id = gm.group_id
        INNER JOIN public.role_bindings rb
          ON rb.principal_type = public.rbac_principal_group()
          AND rb.principal_id = gm.group_id
          AND rb.org_id = g.org_id
        WHERE gm.user_id = $1::uuid
          AND rb.org_id IS NOT NULL
          AND (rb.expires_at IS NULL OR rb.expires_at > now())
      ),
      active_bindings AS (
        SELECT rb.scope_type, rb.org_id, r.name AS role_name
        FROM public.role_bindings rb
        INNER JOIN public.roles r ON r.id = rb.role_id
        WHERE rb.principal_type = public.rbac_principal_apikey()
          AND rb.principal_id = $2::uuid
          AND (rb.expires_at IS NULL OR rb.expires_at > now())
      )
      SELECT (
        EXISTS (SELECT 1 FROM active_bindings)
        AND (
          EXISTS (
            SELECT 1
            FROM active_bindings
            WHERE scope_type <> public.rbac_scope_org()
          )
          OR EXISTS (
            SELECT 1
            FROM user_orgs u
            WHERE NOT EXISTS (
              SELECT 1
              FROM active_bindings b
              WHERE b.scope_type = public.rbac_scope_org()
                AND b.org_id = u.org_id
                AND b.role_name IN (public.rbac_role_org_super_admin(), public.rbac_role_org_admin())
            )
          )
          OR NOT EXISTS (
            SELECT 1
            FROM active_bindings b
            WHERE b.scope_type = public.rbac_scope_org()
              AND b.role_name IN (public.rbac_role_org_super_admin(), public.rbac_role_org_admin())
          )
        )
      ) AS is_limited
      `,
      [subkey.user_id, subkey.rbac_id],
    )

    return result.rows[0]?.is_limited === true
  }
  catch (error) {
    logPgError(c, 'hasLimitedRbacSubkeyScope', error)
    return false
  }
  finally {
    if (pgClient) {
      await closeClient(c, pgClient)
    }
  }
}

async function validateSubkeyLimits(c: Context, subkey: Database['public']['Tables']['apikeys']['Row']) {
  if (!(await hasLimitedRbacSubkeyScope(c, subkey))) {
    cloudlog({
      requestId: c.get('requestId'),
      message: 'Invalid subkey, no limited apps or orgs',
      subkeyId: subkey.id,
      subkeyUserId: subkey.user_id,
    })
    return quickError(401, 'invalid_subkey', 'Invalid subkey, no limited apps or orgs')
  }
  return null
}

/**
 * Rejects hashed-only subkeys because downstream SQL/RLS paths still require a
 * plaintext key string and would otherwise fall back to the parent API key.
 *
 * @param c - Hono context used for logging.
 * @param subkey - The candidate subkey row.
 * @throws quickError when the subkey cannot be safely represented.
 */
function assertSubkeyHasPlaintextSecret(
  c: Context,
  subkey: Database['public']['Tables']['apikeys']['Row'],
): asserts subkey is Database['public']['Tables']['apikeys']['Row'] & { key: string } {
  if (!subkey.key) {
    cloudlog({
      requestId: c.get('requestId'),
      message: 'Invalid hashed subkey, cannot propagate subkey auth context',
      subkeyId: subkey.id,
      subkeyUserId: subkey.user_id,
    })
    quickError(401, 'invalid_subkey', 'Invalid subkey')
  }
}

/**
 * Verifies that a subkey belongs to the same user as its parent API key.
 *
 * @param c - Hono context used for logging.
 * @param subkey - The subkey row.
 * @param apikey - The parent API key row.
 * @returns quickError response when the user IDs differ, otherwise null.
 */
function validateSubkeyUser(c: Context, subkey: Database['public']['Tables']['apikeys']['Row'], apikey: Database['public']['Tables']['apikeys']['Row']) {
  if (subkey.user_id !== apikey.user_id) {
    cloudlog({
      requestId: c.get('requestId'),
      message: 'Subkey user_id does not match apikey user_id',
      subkeyId: subkey.id,
      subkeyUserId: subkey.user_id,
      apikeyId: apikey.id,
      apikeyUserId: apikey.user_id,
    })
    return quickError(401, 'invalid_subkey', 'Invalid subkey')
  }
  return null
}

/**
 * Returns true when every effective subkey permission and global permission is
 * covered by the parent API key at the same or broader scope.
 */
async function parentCanDelegateToSubkey(
  c: Context,
  parent: Database['public']['Tables']['apikeys']['Row'],
  subkey: Database['public']['Tables']['apikeys']['Row'],
) {
  if (!parent.rbac_id || !subkey.rbac_id) {
    return false
  }

  if (parent.id === subkey.id) {
    return true
  }

  let pgClient: Awaited<ReturnType<typeof getPgClient>> | null = null
  try {
    pgClient = await getPgClient(c)
    const result = await pgClient.query<{ can_delegate: boolean }>(
      `
      WITH RECURSIVE child_direct_bindings AS (
        SELECT
          rb.role_id,
          rb.scope_type,
          rb.org_id,
          rb.app_id,
          rb.bundle_id,
          rb.channel_id
        FROM public.role_bindings AS rb
        INNER JOIN public.roles AS child_role
          ON child_role.id = rb.role_id
          AND child_role.scope_type = rb.scope_type
        WHERE rb.principal_type = public.rbac_principal_apikey()
          AND rb.principal_id = $2::uuid
          AND (rb.expires_at IS NULL OR rb.expires_at > now())
          AND (
            child_role.name <> 'channel_preview'
            OR (
              rb.is_direct IS FALSE
              AND rb.parent_binding_id IS NOT NULL
              AND EXISTS (
                SELECT 1
                FROM public.role_bindings AS parent_binding
                INNER JOIN public.roles AS parent_role
                  ON parent_role.id = parent_binding.role_id
                  AND parent_role.scope_type = parent_binding.scope_type
                WHERE parent_binding.id = rb.parent_binding_id
                  AND parent_binding.principal_type = rb.principal_type
                  AND parent_binding.principal_id = rb.principal_id
                  AND parent_binding.scope_type = public.rbac_scope_app()
                  AND parent_binding.org_id = rb.org_id
                  AND parent_binding.app_id = rb.app_id
                  AND parent_role.name = 'app_preview'
                  AND (parent_binding.expires_at IS NULL OR parent_binding.expires_at > now())
              )
            )
          )
      ),
      child_role_closure AS (
        SELECT
          child_direct_bindings.role_id,
          child_direct_bindings.role_id AS effective_role_id,
          child_direct_bindings.scope_type,
          child_direct_bindings.org_id,
          child_direct_bindings.app_id,
          child_direct_bindings.bundle_id,
          child_direct_bindings.channel_id
        FROM child_direct_bindings

        UNION

        SELECT
          child_role_closure.role_id,
          role_hierarchy.child_role_id,
          child_role_closure.scope_type,
          child_role_closure.org_id,
          child_role_closure.app_id,
          child_role_closure.bundle_id,
          child_role_closure.channel_id
        FROM child_role_closure
        INNER JOIN public.role_hierarchy
          ON role_hierarchy.parent_role_id = child_role_closure.effective_role_id
        INNER JOIN public.roles AS child_role
          ON child_role.id = role_hierarchy.child_role_id
          AND child_role.scope_type = child_role_closure.scope_type
      ),
      child_permissions AS (
        SELECT DISTINCT
          permissions.key AS permission_key,
          child_role_closure.scope_type,
          child_role_closure.org_id,
          child_role_closure.app_id,
          child_role_closure.bundle_id,
          child_role_closure.channel_id
        FROM child_role_closure
        INNER JOIN public.role_permissions
          ON role_permissions.role_id = child_role_closure.effective_role_id
        INNER JOIN public.permissions
          ON permissions.id = role_permissions.permission_id
      ),
      uncovered_permission AS (
        SELECT child_permissions.permission_key
        FROM child_permissions
        WHERE NOT EXISTS (
          SELECT 1
          FROM public.role_bindings AS parent_binding
          WHERE parent_binding.principal_type = public.rbac_principal_apikey()
            AND parent_binding.principal_id = $1::uuid
            AND (parent_binding.expires_at IS NULL OR parent_binding.expires_at > now())
            AND (
              (
                parent_binding.scope_type = public.rbac_scope_org()
                AND parent_binding.org_id = child_permissions.org_id
              )
              OR (
                child_permissions.scope_type IN (
                  public.rbac_scope_app(),
                  public.rbac_scope_bundle(),
                  public.rbac_scope_channel()
                )
                AND parent_binding.scope_type = public.rbac_scope_app()
                AND parent_binding.org_id = child_permissions.org_id
                AND parent_binding.app_id = child_permissions.app_id
              )
              OR (
                child_permissions.scope_type IN (
                  public.rbac_scope_bundle(),
                  public.rbac_scope_channel()
                )
                AND parent_binding.scope_type = public.rbac_scope_bundle()
                AND parent_binding.org_id = child_permissions.org_id
                AND parent_binding.app_id = child_permissions.app_id
                AND parent_binding.bundle_id = child_permissions.bundle_id
              )
              OR (
                child_permissions.scope_type = public.rbac_scope_channel()
                AND parent_binding.scope_type = public.rbac_scope_channel()
                AND parent_binding.org_id = child_permissions.org_id
                AND parent_binding.app_id = child_permissions.app_id
                AND parent_binding.channel_id = child_permissions.channel_id
              )
            )
            AND EXISTS (
              WITH RECURSIVE parent_role_closure AS (
                SELECT parent_binding.role_id AS effective_role_id

                UNION

                SELECT role_hierarchy.child_role_id
                FROM parent_role_closure
                INNER JOIN public.role_hierarchy
                  ON role_hierarchy.parent_role_id = parent_role_closure.effective_role_id
                INNER JOIN public.roles AS inherited_role
                  ON inherited_role.id = role_hierarchy.child_role_id
                  AND inherited_role.scope_type = parent_binding.scope_type
              )
              SELECT 1
              FROM parent_role_closure
              INNER JOIN public.role_permissions
                ON role_permissions.role_id = parent_role_closure.effective_role_id
              INNER JOIN public.permissions
                ON permissions.id = role_permissions.permission_id
              WHERE permissions.key = child_permissions.permission_key
            )
        )
        LIMIT 1
      ),
      uncovered_global AS (
        SELECT child_global.permission_key
        FROM public.apikey_global_permissions AS child_global
        WHERE child_global.apikey_rbac_id = $2::uuid
          AND NOT EXISTS (
            SELECT 1
            FROM public.apikey_global_permissions AS parent_global
            WHERE parent_global.apikey_rbac_id = $1::uuid
              AND parent_global.permission_key = child_global.permission_key
          )
        LIMIT 1
      )
      SELECT (
        NOT EXISTS (SELECT 1 FROM uncovered_permission)
        AND NOT EXISTS (SELECT 1 FROM uncovered_global)
      ) AS can_delegate
      `,
      [parent.rbac_id, subkey.rbac_id],
    )

    return result.rows[0]?.can_delegate === true
  }
  catch (error) {
    logPgError(c, 'parentCanDelegateToSubkey', error)
    return false
  }
  finally {
    if (pgClient) {
      await closeClient(c, pgClient)
    }
  }
}

async function validateSubkeyDelegation(
  c: Context,
  parent: Database['public']['Tables']['apikeys']['Row'],
  subkey: Database['public']['Tables']['apikeys']['Row'],
) {
  if (!(await parentCanDelegateToSubkey(c, parent, subkey))) {
    cloudlog({
      requestId: c.get('requestId'),
      message: 'Parent API key cannot delegate to subkey',
      parentApikeyId: parent.id,
      subkeyId: subkey.id,
    })
    return quickError(401, 'invalid_subkey', 'Invalid subkey')
  }
  return null
}

async function applyValidatedSubkeyContext(
  c: Context,
  parent: Database['public']['Tables']['apikeys']['Row'],
  subkey: Database['public']['Tables']['apikeys']['Row'],
) {
  const userError = validateSubkeyUser(c, subkey, parent)
  if (userError) {
    return userError
  }

  const delegationError = await validateSubkeyDelegation(c, parent, subkey)
  if (delegationError) {
    return delegationError
  }

  const limitError = await validateSubkeyLimits(c, subkey)
  if (limitError) {
    return limitError
  }

  assertSubkeyHasPlaintextSecret(c, subkey)
  setSubkeyAuthContext(c, parent.user_id, subkey, subkey.key)
  return null
}

/**
 * API keys are (optionally `capgo_`-prefixed) UUIDs. OAuth clients send them as `Authorization: Bearer <key>` (the MCP OAuth
 * access token is a Capgo API key), so accept that form wherever a raw key is accepted.
 */
function readAuthorizationHeader(c: Context) {
  const value = c.req.header('authorization')
  if (!value)
    return value
  const bearer = /^Bearer\s+(\S+)$/i.exec(value)
  return bearer && isApiKeyFormat(bearer[1]) ? bearer[1] : value
}

function isJwtLike(token: string): boolean {
  const parts = token.split('.')
  return parts.length === 3 && parts.every(part => part.length > 0)
}

function resolveAuthHeaders(c: Context, preferApiKey = false) {
  let jwt = readAuthorizationHeader(c)
  let capgkey = c.req.header('capgkey') ?? c.req.header('x-api-key')

  if (jwt && isApiKeyFormat(jwt)) {
    cloudlog({ requestId: c.get('requestId'), message: 'Setting apikey in capgkey_string', jwtPrefix: maskSecret(jwt) })
    capgkey = jwt
    jwt = undefined
  }

  return { jwt: capgkey && preferApiKey ? undefined : jwt, capgkey }
}

function resolveKeyHeaders(c: Context) {
  const capgkeyString = c.req.header('capgkey') ?? c.req.header('x-api-key')
  const apikeyString = readAuthorizationHeader(c)
  const key = capgkeyString ?? apikeyString
  return { capgkeyString, apikeyString, key }
}

async function resolveApiKey(
  c: Context,
  key: string,
  usePostgres: boolean,
  readOnly = true,
): Promise<PgAuthLookupResult<ApikeyRow>> {
  if (!usePostgres) {
    const row = await checkKey(c, key)
    if (!row)
      return { kind: 'not_found' }
    return { kind: 'ok', value: row }
  }

  let lastOutcome: PgAuthLookupResult<ApikeyRow> = {
    kind: 'db_error',
    error: new Error('resolveApiKey exhausted retries'),
  }
  for (let attempt = 0; attempt < 2; attempt++) {
    let pgClient: Awaited<ReturnType<typeof getPgClient>> | undefined
    try {
      pgClient = await getPgClient(c, readOnly)
      const drizzleClient = getDrizzleClient(pgClient)
      const outcome = await checkKeyPg(c, key, drizzleClient)
      lastOutcome = outcome
      if (outcome.kind === 'db_error' && attempt === 0 && isFreshPgClientRetryError(outcome.error)) {
        await waitAuthPgRetryJitter()
        continue
      }
      return outcome
    }
    catch (error) {
      if (attempt === 0 && isFreshPgClientRetryError(error)) {
        await waitAuthPgRetryJitter()
        lastOutcome = { kind: 'db_error', error }
        continue
      }
      if (isFreshPgClientRetryError(error))
        return { kind: 'db_error', error }
      throw error
    }
    finally {
      if (pgClient)
        await closeClient(c, pgClient)
    }
  }
  return lastOutcome
}

function unwrapApiKeyLookup(
  c: Context,
  outcome: PgAuthLookupResult<ApikeyRow>,
): ApikeyRow | null {
  if (outcome.kind === 'db_error')
    throwDatabaseUnavailable(c, 'resolveApiKey', outcome.error)
  if (outcome.kind === 'not_found')
    return null
  return outcome.value
}

async function resolveSubkey(
  c: Context,
  subkeyId: number,
  usePostgres: boolean,
  expectedUserId?: string,
  readOnly = true,
): Promise<PgAuthLookupResult<ApikeyRow>> {
  if (!usePostgres) {
    const row = await checkKeyById(c, subkeyId, expectedUserId)
    if (!row)
      return { kind: 'not_found' }
    return { kind: 'ok', value: row }
  }

  let lastOutcome: PgAuthLookupResult<ApikeyRow> = {
    kind: 'db_error',
    error: new Error('resolveSubkey exhausted retries'),
  }
  for (let attempt = 0; attempt < 2; attempt++) {
    let subkeyPgClient: Awaited<ReturnType<typeof getPgClient>> | undefined
    try {
      subkeyPgClient = await getPgClient(c, readOnly)
      const drizzleClient = getDrizzleClient(subkeyPgClient)
      const outcome = await checkKeyByIdPg(c, subkeyId, drizzleClient, expectedUserId)
      lastOutcome = outcome
      if (outcome.kind === 'db_error' && attempt === 0 && isFreshPgClientRetryError(outcome.error)) {
        await waitAuthPgRetryJitter()
        continue
      }
      return outcome
    }
    catch (error) {
      if (attempt === 0 && isFreshPgClientRetryError(error)) {
        await waitAuthPgRetryJitter()
        lastOutcome = { kind: 'db_error', error }
        continue
      }
      if (isFreshPgClientRetryError(error))
        return { kind: 'db_error', error }
      throw error
    }
    finally {
      if (subkeyPgClient)
        await closeClient(c, subkeyPgClient)
    }
  }
  return lastOutcome
}

function unwrapSubkeyLookup(
  c: Context,
  outcome: PgAuthLookupResult<ApikeyRow>,
): ApikeyRow | null {
  if (outcome.kind === 'db_error')
    throwDatabaseUnavailable(c, 'resolveSubkey', outcome.error)
  if (outcome.kind === 'not_found')
    return null
  return outcome.value
}

/**
 * Authenticates an API key string, performs rate limiting, and optionally resolves a matching subkey.
 *
 * @param c - Hono context used for logging and auth storage.
 * @param capgkeyString - The key string provided in capgkey or authorization headers.
 * @returns quickError when authentication fails or undefined when authentication succeeds.
 */
async function foundAPIKey(c: Context, capgkeyString: string, verifiedApikey: ApikeyRow | null = null) {
  const subkey_id = await getSubkeyId(c)

  cloudlog({ requestId: c.get('requestId'), message: 'Capgkey provided', capgkeyPrefix: maskSecret(capgkeyString), internalVerified: !!verifiedApikey })
  // Prefer direct Postgres on primary. PostgREST/Kong under parallel Vitest load
  // returns upstream errors that were previously misclassified as invalid_apikey 401
  // (flaky organization-api on backend shard 5/6). readOnly=false avoids replica lag
  // right after key creation. In-process MCP dispatch reuses the row it already verified.
  const apikey = verifiedApikey ?? unwrapApiKeyLookup(c, await resolveApiKey(c, capgkeyString, true, false))
  if (!apikey) {
    cloudlog({ requestId: c.get('requestId'), message: 'Invalid apikey', capgkeyPrefix: maskSecret(capgkeyString) })
    // Record failed auth attempt - await to ensure accurate counting
    await recordFailedAuth(c)
    return quickError(401, 'invalid_apikey', 'Invalid apikey')
  }

  // Record API usage first, then check if rate limited
  const usage = await recordAPIKeyUsage(c, apikey.id)
  setAPIKeyRateLimitHeaders(c, 'default', usage)

  // Check if API key is rate limited after recording usage
  const apiKeyRateLimited = await isAPIKeyRateLimited(c, apikey.id)
  if (apiKeyRateLimited.limited) {
    return simpleRateLimit({ reason: 'api_key_rate_limit_exceeded', apikey_id: apikey.id, ...buildRateLimitInfo(apiKeyRateLimited.resetAt) })
  }

  // Store the original key string for hashed key authentication
  // This is needed because hashed keys have key=null in the database
  setApiKeyAuthContext(c, apikey, capgkeyString)
  if (subkey_id !== null) {
    cloudlog({ requestId: c.get('requestId'), message: 'Subkey id provided', subkey_id })
    const subkey = unwrapSubkeyLookup(c, await resolveSubkey(c, subkey_id, false, apikey.user_id))
    if (!subkey) {
      cloudlog({ requestId: c.get('requestId'), message: 'Invalid subkey', subkey_id })
      return quickError(401, 'invalid_subkey', 'Invalid subkey')
    }
    cloudlog({
      requestId: c.get('requestId'),
      message: 'Subkey resolved',
      subkeyId: subkey.id,
      subkeyUserId: subkey.user_id,
    })
    const subkeyError = await applyValidatedSubkeyContext(c, apikey, subkey)
    if (subkeyError) {
      return subkeyError
    }
  }
}

async function failedAuthLimitResponse(c: Context, known?: Awaited<ReturnType<typeof isIPRateLimited>>) {
  const limit = known ?? await isIPRateLimited(c)
  if (limit.limited)
    return simpleRateLimit({ reason: 'too_many_failed_auth_attempts', ...buildRateLimitInfo(limit.resetAt) })
}

// Separate, short allowance for cold verification from already limited IPs.
// Charge each network call synchronously within this isolate, including JWKS
// misses. Cached claims and locally verifiable signatures need no allowance.
const remoteWindows = new Map<string, { until: number, used: number }>()
const remoteWindowMs = 10_000
const maxRemoteCalls = 5
const maxRemoteWindows = 1024

function reserveRemoteCall(ip: string): number | undefined {
  const now = Date.now()
  for (const [key, window] of remoteWindows) {
    if (window.until > now)
      break
    remoteWindows.delete(key)
  }
  let counter = remoteWindows.get(ip)
  if (!counter) {
    if (remoteWindows.size >= maxRemoteWindows)
      return remoteWindows.values().next().value?.until ?? now + remoteWindowMs
    counter = { until: now + remoteWindowMs, used: 0 }
    remoteWindows.set(ip, counter)
  }
  if (counter.used >= maxRemoteCalls)
    return counter.until
  counter.used++
  return undefined
}

async function foundJWT(c: Context, jwt: string) {
  cloudlog({ requestId: c.get('requestId'), message: 'JWT provided', jwtPrefix: maskSecret(jwt) })

  let status: Awaited<ReturnType<typeof isIPRateLimited>> | undefined
  const claims = await getClaimsFromJWT(c, jwt, async () => {
    status ??= await isIPRateLimited(c)
    if (!status.limited)
      return true
    const retryAt = reserveRemoteCall(getClientIP(c))
    if (retryAt === undefined)
      return true
    status = { ...status, resetAt: Math.min(status.resetAt ?? retryAt, retryAt) }
    return false
  })
  if (!claims?.sub) {
    const limited = await failedAuthLimitResponse(c, status)
    if (limited)
      return limited
    cloudlog({ requestId: c.get('requestId'), message: 'Invalid JWT claims' })
    // Record failed auth attempt - await to ensure accurate counting
    await recordFailedAuth(c)
    return quickError(401, 'invalid_jwt', 'Invalid JWT')
  }

  c.set('auth', {
    userId: claims.sub,
    authType: 'jwt',
    jwt,
    apikey: null,
    claims,
  })
}

export function middlewareAuth(options: { preferApiKey?: boolean } = {}) {
  return honoFactory.createMiddleware(async (c, next) => {
    setFailedAuthRateLimitPolicyHeader(c)
    const { jwt: jwtToken, capgkey } = resolveAuthHeaders(c, options.preferApiKey)

    // Local JWT verification can proceed even on a limited IP.
    // The MCP entry point already checked the IP for internally verified keys.
    const verifiedApikey = !jwtToken && capgkey ? getInternalVerifiedApikey(c, capgkey) : null
    if (!verifiedApikey && !(jwtToken && isJwtLike(jwtToken))) {
      const limited = await failedAuthLimitResponse(c)
      if (limited)
        return limited
    }

    if (jwtToken) {
      const res = await foundJWT(c, jwtToken)
      if (res) {
        return res
      }
      // JWT sessions are not covered by the failed-auth or API key quotas advertised for keys.
      c.header('RateLimit-Policy', undefined)
      await next()
      return
    }

    if (capgkey) {
      const res = await foundAPIKey(c, capgkey, verifiedApikey)
      if (res) {
        return res
      }
    }
    else {
      cloudlog({ requestId: c.get('requestId'), message: 'No apikey or subkey provided' })
      // Record failed auth attempt - await to ensure accurate counting
      await recordFailedAuth(c)
      return quickError(401, 'no_jwt_apikey_or_subkey', 'No JWT, apikey or subkey provided')
    }
    await next()
  })
}

/**
 * Compatibility alias for routes that have not yet switched to middlewareAuth.
 *
 * RBAC authorizes requests after authentication, so the former key-mode
 * argument is intentionally no longer enforced here.
 */
export function middlewareV2(_rights: string[]) {
  return middlewareAuth()
}

interface MiddlewareKeyOptions {
  usePostgres?: boolean
  readOnly?: boolean
  rateLimitScope?: APIKeyRateLimitScope
}

function resolveMiddlewareKeyOptions(
  optionsOrRights: MiddlewareKeyOptions | string[] | undefined,
  legacyUsePostgres: boolean,
  legacyReadOnly: boolean,
  legacyRateLimitScope: APIKeyRateLimitScope,
) {
  if (Array.isArray(optionsOrRights)) {
    return {
      usePostgres: legacyUsePostgres,
      readOnly: legacyReadOnly,
      rateLimitScope: legacyRateLimitScope,
    }
  }

  const options = optionsOrRights ?? {}
  return {
    usePostgres: options.usePostgres ?? false,
    readOnly: options.readOnly ?? true,
    rateLimitScope: options.rateLimitScope ?? 'default',
  }
}

/**
 * Middleware factory that validates API keys and optional subkeys.
 *
 * Route handlers and RLS authorize with RBAC after authentication succeeds.
 */
export function middlewareKey(
  optionsOrRights?: MiddlewareKeyOptions | string[],
  legacyUsePostgres = false,
  legacyReadOnly = true,
  legacyRateLimitScope: APIKeyRateLimitScope = 'default',
) {
  const { usePostgres, readOnly, rateLimitScope } = resolveMiddlewareKeyOptions(
    optionsOrRights,
    legacyUsePostgres,
    legacyReadOnly,
    legacyRateLimitScope,
  )
  const subMiddlewareKey = honoFactory.createMiddleware(async (c, next) => {
    setFailedAuthRateLimitPolicyHeader(c)
    const { capgkeyString, apikeyString, key } = resolveKeyHeaders(c)
    // In-process MCP dispatch: the key and the failed-auth IP check already passed at the MCP entry.
    const verifiedApikey = key ? getInternalVerifiedApikey(c, key) : null
    if (!verifiedApikey) {
      // Check if IP is rate limited due to failed auth attempts
      const ipRateLimited = await isIPRateLimited(c)
      if (ipRateLimited.limited) {
        return simpleRateLimit({ reason: 'too_many_failed_auth_attempts', ...buildRateLimitInfo(ipRateLimited.resetAt) })
      }
    }
    const subkey_id = await getSubkeyId(c)

    cloudlog({
      requestId: c.get('requestId'),
      message: 'middlewareKey - checking authorization',
      method: c.req.method,
      url: c.req.url,
      hasCapgkey: !!capgkeyString,
      hasAuthorization: !!apikeyString,
      hasKey: !!key,
      usePostgres,
    })
    if (!key) {
      cloudlog({ requestId: c.get('requestId'), message: 'No key provided', method: c.req.method, url: c.req.url })
      // Record failed auth attempt - await to ensure accurate counting
      await recordFailedAuth(c)
      return quickError(401, 'no_key_provided', 'No key provided')
    }

    const apikey = verifiedApikey ?? unwrapApiKeyLookup(c, await resolveApiKey(c, key, usePostgres, readOnly))

    if (!apikey) {
      cloudlog({ requestId: c.get('requestId'), message: 'Invalid apikey', keyPrefix: maskSecret(key), method: c.req.method, url: c.req.url })
      // Record failed auth attempt - await to ensure accurate counting
      await recordFailedAuth(c)
      return quickError(401, 'invalid_apikey', 'Invalid apikey')
    }

    // Record API usage first, then check if rate limited
    const usage = await recordAPIKeyUsage(c, apikey.id, rateLimitScope)
    setAPIKeyRateLimitHeaders(c, rateLimitScope, usage)

    // Check if API key is rate limited after recording usage
    const apiKeyRateLimited = await isAPIKeyRateLimited(c, apikey.id, rateLimitScope)
    if (apiKeyRateLimited.limited) {
      const reason = rateLimitScope === 'upload' ? 'api_key_upload_rate_limit_exceeded' : 'api_key_rate_limit_exceeded'
      return simpleRateLimit({ reason, apikey_id: apikey.id, ...buildRateLimitInfo(apiKeyRateLimited.resetAt) })
    }

    // Set auth context for RBAC (can be overridden by subkey below)
    setApiKeyAuthContext(c, apikey, key)

    if (subkey_id !== null) {
      const subkey = unwrapSubkeyLookup(c, await resolveSubkey(c, subkey_id, usePostgres, apikey.user_id, readOnly))

      if (!subkey) {
        cloudlog({ requestId: c.get('requestId'), message: 'Invalid subkey', subkey_id })
        return quickError(401, 'invalid_subkey', 'Invalid subkey')
      }
      const subkeyError = await applyValidatedSubkeyContext(c, apikey, subkey)
      if (subkeyError) {
        return subkeyError
      }
    }
    await next()
  })
  return subMiddlewareKey
}
