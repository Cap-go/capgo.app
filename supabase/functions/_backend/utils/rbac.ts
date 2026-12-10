/**
 * RBAC Permission System
 *
 * This module provides permission checks backed by role_bindings.
 *
 * Usage:
 *   import { checkPermission } from './rbac.ts'
 *
 *   // Check app-level permission
 *   const allowed = await checkPermission(c, 'app.upload_bundle', { appId: 'com.example.app' })
 *
 *   // Check channel-level permission (appId and orgId are auto-derived)
 *   const allowed = await checkPermission(c, 'channel.promote_bundle', { channelId: 123 })
 *
 *   // Check org-level permission
 *   const allowed = await checkPermission(c, 'org.invite_user', { orgId: 'uuid...' })
 */
import type { Context } from 'hono'
import type { MiddlewareKeyVariables } from './hono.ts'
import { sql } from 'drizzle-orm'
import { HTTPException } from 'hono/http-exception'
import { quickError } from './hono.ts'
import { cloudlog, cloudlogErr } from './logging.ts'
import { closeClient, getDrizzleClient, getPgClient } from './pg.ts'
import { waitAuthPgRetryJitter } from './pg_auth_retry.ts'
import { isTransientPgError } from './pg_errors.ts'

// =============================================================================
// Types
// =============================================================================

/**
 * All available RBAC permissions from the permissions table.
 * These match exactly the keys in public.permissions.
 */
export type Permission
  = | 'org.read'
    | 'org.create_app'
    | 'org.update_settings'
    | 'org.delete'
    | 'org.read_members'
    | 'org.invite_user'
    | 'org.manage_apikeys'
    | 'org.update_user_roles'
    | 'org.read_billing'
    | 'org.update_billing'
    | 'org.read_invoices'
    | 'org.read_audit'
    | 'org.read_billing_audit'
    // App permissions
    | 'app.read'
    | 'app.update_settings'
    | 'app.delete'
    | 'app.read_bundles'
    | 'app.upload_bundle'
    | 'app.create_channel'
    | 'app.read_channels'
    | 'app.read_logs'
    | 'app.manage_notifications'
    | 'app.manage_devices'
    | 'app.read_devices'
    | 'app.build_native'
    | 'app.read_audit'
    | 'app.update_user_roles'
    | 'app.manage_apikeys'
    // Bundle permissions
    | 'bundle.delete'
    // Channel permissions
    | 'channel.read'
    | 'channel.update_settings'
    | 'channel.delete'
    | 'channel.read_history'
    | 'channel.promote_bundle'
    | 'channel.rollback_bundle'
    | 'channel.manage_forced_devices'
    | 'channel.read_forced_devices'
    | 'channel.read_audit'

/**
 * Scope types for RBAC permissions
 */
export type ScopeType = 'org' | 'app' | 'channel'

/**
 * Scope identifiers for permission checks.
 * At least one must be provided. More specific scopes (channelId) will auto-derive
 * parent scopes (appId, orgId) if not explicitly provided.
 */
export interface PermissionScope {
  orgId?: string
  appId?: string
  channelId?: number
}

/**
 * Permission helpers must never map infrastructure failures to "denied".
 * Callers treat `false` as ACL deny (401/403). Transient Hyperdrive/Postgres
 * errors must surface as 503 so clients (especially TUS) can retry.
 * Non-transient query failures (invalid UUID, etc.) still deny.
 */
/**
 * Permission checks bind the caller's plaintext API key as a query parameter. Drizzle's
 * "Failed query" error repeats those parameters in its message, and driver errors can echo
 * them too, so only the error name, driver code and parameter-free message are logged.
 */
export function sanitizePermissionCheckError(error: unknown, secrets: Array<string | null | undefined> = []) {
  const clean = (text: unknown) => {
    if (typeof text !== 'string')
      return undefined
    let result = text.replace(/\n?\s*params:[\s\S]*$/i, '')
    for (const secret of secrets) {
      if (secret)
        result = result.split(secret).join('[redacted]')
    }
    return result
  }
  const describe = (value: unknown) => {
    if (!value || typeof value !== 'object')
      return { message: clean(String(value)) }
    const record = value as { name?: unknown, code?: unknown, message?: unknown }
    return {
      name: typeof record.name === 'string' ? record.name : undefined,
      code: typeof record.code === 'string' ? record.code : undefined,
      message: clean(record.message),
    }
  }
  const cause = error && typeof error === 'object' ? (error as { cause?: unknown }).cause : undefined
  return { ...describe(error), cause: cause === undefined ? undefined : describe(cause) }
}

function handlePermissionCheckError(
  c: Context<MiddlewareKeyVariables>,
  permission: Permission,
  scope: PermissionScope,
  error: unknown,
  source: 'checkPermission' | 'checkPermissionPg' | 'checkPermissionInMemberOrgs' | 'checkPermissionsBatch',
  // The key actually bound into the failed query; it can differ from the request's capgkey.
  boundApikey?: string | null,
): false {
  if (error instanceof HTTPException)
    throw error

  const transient = isTransientPgError(error)

  cloudlogErr({
    requestId: c.get('requestId'),
    message: `${source} error`,
    error: sanitizePermissionCheckError(error, [boundApikey, c.get('capgkey') as string | undefined]),
    permission,
    scope,
    transient,
  })

  if (transient) {
    quickError(
      503,
      'database_unavailable',
      'Database temporarily unavailable',
      { retryAfterSeconds: 2, permission, scope },
      undefined,
      { alert: false },
    )
  }

  return false
}

function isDatabaseUnavailableError(error: unknown): boolean {
  if (!(error instanceof HTTPException) || error.status !== 503)
    return false
  const cause = error.cause as { error?: string } | undefined
  return cause?.error === 'database_unavailable'
}

// =============================================================================
// Core Functions
// =============================================================================

/**
 * Main permission check function.
 *
 * Uses the SQL function rbac_check_permission_direct.
 *
 * @param c - Hono context with auth info
 * @param permission - The RBAC permission to check (e.g., 'app.upload_bundle')
 * @param scope - Scope identifiers (orgId, appId, channelId). Parent scopes are auto-derived by SQL function.
 * @returns true if the user has the permission, false otherwise
 *
 * @example
 * // Check app-level permission
 * if (await checkPermission(c, 'app.upload_bundle', { appId: 'com.example.app' })) {
 *   // User can upload bundles
 * }
 *
 * @example
 * // Check channel-level permission (appId and orgId are auto-derived)
 * if (await checkPermission(c, 'channel.promote_bundle', { channelId: 123 })) {
 *   // User can promote bundles on this channel
 * }
 *
 * @example
 * // Check org-level permission
 * if (await checkPermission(c, 'org.invite_user', { orgId: 'uuid...' })) {
 *   // User can invite members
 * }
 */
export async function checkPermission(
  c: Context<MiddlewareKeyVariables>,
  permission: Permission,
  scope: PermissionScope,
): Promise<boolean> {
  const auth = c.get('auth')
  if (!auth?.userId) {
    cloudlog({
      requestId: c.get('requestId'),
      message: 'checkPermission: no auth',
      permission,
    })
    return false
  }

  const { userId, apikey } = auth

  // For hashed keys, apikey.key is null, so we use capgkey from the request header
  const apikeyString = apikey?.key ?? c.get('capgkey') ?? null
  const { orgId = null, appId = null, channelId = null } = scope

  cloudlog({
    requestId: c.get('requestId'),
    message: 'checkPermission: checking',
    permission,
    scope,
    userId,
    hasApikey: !!apikeyString,
  })

  let pgClient
  try {
    pgClient = await getPgClient(c)
    const drizzleClient = getDrizzleClient(pgClient)

    if (auth.authType === 'apikey' && apikey?.rbac_id) {
      if (!apikeyString)
        return false

      const rbacOnlyResult = await drizzleClient.execute<{ allowed?: boolean }>(
        sql`SELECT public.rbac_check_permission_direct(
          ${permission},
          ${userId}::uuid,
          ${orgId}::uuid,
          ${appId},
          ${channelId}::bigint,
          ${apikeyString}
        ) AS allowed`,
      )

      const rbacOnlyAllowed = (rbacOnlyResult.rows[0] as any)?.allowed === true
      cloudlog({
        requestId: c.get('requestId'),
        message: 'checkPermission: rbac-only apikey result',
        permission,
        scope,
        allowed: rbacOnlyAllowed,
      })
      return rbacOnlyAllowed
    }

    // Use the unified SQL function for JWT checks and non-key fallbacks.
    const result = await drizzleClient.execute<{ allowed?: boolean }>(
      sql`SELECT public.rbac_check_permission_direct(
        ${permission},
        ${userId}::uuid,
        ${orgId}::uuid,
        ${appId},
        ${channelId}::bigint,
        ${apikeyString}
      ) as allowed`,
    )

    const allowed = (result.rows[0] as any)?.allowed === true

    cloudlog({
      requestId: c.get('requestId'),
      message: 'checkPermission: result',
      permission,
      scope,
      allowed,
    })

    return allowed
  }
  catch (e) {
    return handlePermissionCheckError(c, permission, scope, e, 'checkPermission', apikeyString)
  }
  finally {
    if (pgClient) {
      closeClient(c, pgClient)
    }
  }
}

/**
 * One permission check inside a batch.
 */
export interface PermissionCheck {
  permission: Permission
  scope: PermissionScope
}

/**
 * Upper bound of entries per public.rbac_check_permissions call (the SQL
 * function rejects larger arrays). Larger batches are split into several
 * statements on the same client.
 */
export const MAX_PERMISSION_CHECKS_PER_QUERY = 500

/**
 * Batch variant of checkPermissionPg on an existing Drizzle client: evaluates
 * every check with public.rbac_check_permissions, which runs
 * rbac_check_permission_direct per entry with the same principal arguments
 * checkPermissionPg passes. Results are returned in input order.
 *
 * Errors follow checkPermissionPg: transient database errors become 503,
 * other query failures deny every check of the batch.
 */
export async function checkPermissionsBatchPg(
  c: Context<MiddlewareKeyVariables>,
  checks: PermissionCheck[],
  drizzleClient: Pick<ReturnType<typeof getDrizzleClient>, 'execute'>,
  userId: string,
  apikeyString?: string | null,
): Promise<boolean[]> {
  if (checks.length === 0)
    return []
  if (!userId) {
    cloudlog({
      requestId: c.get('requestId'),
      message: 'checkPermissionsBatchPg: no userId',
      count: checks.length,
    })
    return checks.map(() => false)
  }

  const auth = c.get('auth')
  // Same guard as checkPermission / checkPermissionPg: an RBAC API key without
  // its plaintext value cannot be evaluated.
  if (auth?.authType === 'apikey' && auth.apikey?.rbac_id && !apikeyString)
    return checks.map(() => false)

  const results: boolean[] = []
  try {
    for (let start = 0; start < checks.length; start += MAX_PERMISSION_CHECKS_PER_QUERY) {
      const chunk = checks.slice(start, start + MAX_PERMISSION_CHECKS_PER_QUERY)
      const payload = chunk.map(({ permission, scope }) => ({
        permission_key: permission,
        user_id: userId,
        org_id: scope.orgId ?? null,
        app_id: scope.appId ?? null,
        channel_id: scope.channelId ?? null,
        apikey: apikeyString ?? null,
      }))
      const result = await drizzleClient.execute<{ idx: number | string, allowed: boolean }>(
        sql`SELECT idx, allowed FROM public.rbac_check_permissions(${JSON.stringify(payload)}::jsonb)`,
      )
      const allowedByIdx = new Map<number, boolean>()
      for (const row of result.rows as Array<{ idx: number | string, allowed: boolean | null }>)
        allowedByIdx.set(Number(row.idx), row.allowed === true)
      chunk.forEach((_check, idx) => results.push(allowedByIdx.get(idx) ?? false))
    }
  }
  catch (e) {
    const first = checks[0]
    handlePermissionCheckError(c, first.permission, first.scope, e, 'checkPermissionsBatch', apikeyString)
    return checks.map(() => false)
  }

  cloudlog({
    requestId: c.get('requestId'),
    message: 'checkPermissionsBatchPg: result',
    count: checks.length,
    allowedCount: results.filter(Boolean).length,
    hasApikey: !!apikeyString,
  })
  return results
}

/**
 * Batch variant of checkPermission(): same principal resolution, one pooled
 * client and one statement (per MAX_PERMISSION_CHECKS_PER_QUERY entries)
 * instead of one client per check. Results are returned in input order.
 */
export async function checkPermissionsBatch(
  c: Context<MiddlewareKeyVariables>,
  checks: PermissionCheck[],
): Promise<boolean[]> {
  if (checks.length === 0)
    return []
  const auth = c.get('auth')
  if (!auth?.userId) {
    cloudlog({
      requestId: c.get('requestId'),
      message: 'checkPermissionsBatch: no auth',
      count: checks.length,
    })
    return checks.map(() => false)
  }

  // For hashed keys, apikey.key is null, so we use capgkey from the request header
  const apikeyString = auth.apikey?.key ?? c.get('capgkey') ?? null
  let pgClient
  try {
    pgClient = await getPgClient(c)
    return await checkPermissionsBatchPg(c, checks, getDrizzleClient(pgClient), auth.userId, apikeyString)
  }
  catch (e) {
    const first = checks[0]
    handlePermissionCheckError(c, first.permission, first.scope, e, 'checkPermissionsBatch', apikeyString)
    return checks.map(() => false)
  }
  finally {
    if (pgClient)
      closeClient(c, pgClient)
  }
}

/**
 * Whether the caller holds an org-scoped permission in ANY organization that
 * `memberUserId` belongs to, evaluated in one query instead of one
 * checkPermission round trip per organization.
 */
export async function checkPermissionInMemberOrgs(
  c: Context<MiddlewareKeyVariables>,
  permission: Permission,
  memberUserId: string,
): Promise<boolean> {
  const auth = c.get('auth')
  if (!auth?.userId)
    return false

  const apikeyString = auth.apikey?.key ?? c.get('capgkey') ?? null
  const scope: PermissionScope = {}
  let pgClient
  try {
    pgClient = await getPgClient(c)
    const result = await getDrizzleClient(pgClient).execute<{ has_restricted?: boolean }>(
      sql`SELECT EXISTS (
        SELECT 1
        FROM public.org_users ou
        WHERE ou.user_id = ${memberUserId}::uuid
          AND public.rbac_check_permission_direct(
            ${permission},
            ${auth.userId}::uuid,
            ou.org_id,
            NULL::character varying,
            NULL::bigint,
            ${apikeyString}
          )
      ) AS allowed`,
    )
    return (result.rows[0] as any)?.allowed === true
  }
  catch (e) {
    return handlePermissionCheckError(c, permission, scope, e, 'checkPermissionInMemberOrgs', apikeyString)
  }
  finally {
    if (pgClient)
      closeClient(c, pgClient)
  }
}

/**
 * List the channels of an app where the caller is denied a channel-scoped permission.
 *
 * Use this when a route returns data for several channels at once (for example
 * deploy history across an app) and must drop rows for channels the caller
 * cannot see. The result is the effective permission, matching checkPermission()
 * with a concrete channelId: the app-level grant is evaluated once, then
 * channel overrides and channel-scoped role bindings are applied.
 *
 * A channel can only differ from the app-level result when it carries an
 * override for the permission or a channel-scoped role binding, so only those
 * channels are evaluated individually with rbac_check_permission_direct. When
 * the app-level grant is missing (for example an app_preview key), every
 * channel without such a grant is denied.
 *
 * Fails closed: infrastructure errors throw instead of returning an empty list.
 */
export async function getDeniedChannelIdsForPermission(
  c: Context<MiddlewareKeyVariables>,
  permission: Permission,
  appId: string,
): Promise<Set<number>> {
  const auth = c.get('auth')
  if (!auth?.userId)
    return quickError(401, 'not_authenticated', 'Authentication required')

  const { userId, apikey } = auth
  const apikeyString = apikey?.key ?? c.get('capgkey') ?? null

  let pgClient
  try {
    pgClient = await getPgClient(c)
    const drizzleClient = getDrizzleClient(pgClient)
    const result = await drizzleClient.execute<{ id: number | string }>(
      sql`SELECT ch.id
        FROM (
          SELECT
            a.app_id,
            public.rbac_check_permission_direct(
              ${permission},
              ${userId}::uuid,
              a.owner_org,
              a.app_id,
              NULL::bigint,
              ${apikeyString}
            ) AS allowed
          FROM public.apps a
          WHERE a.app_id = ${appId}
          OFFSET 0
        ) AS app_level
        INNER JOIN public.channels ch ON ch.app_id = app_level.app_id
        WHERE CASE
          WHEN EXISTS (
            SELECT 1
            FROM public.channel_permission_overrides o
            WHERE o.channel_id = ch.id
              AND o.permission_key = ${permission}
          ) OR EXISTS (
            SELECT 1
            FROM public.role_bindings rb
            WHERE rb.scope_type = public.rbac_scope_channel()
              AND rb.channel_id = ch.rbac_id
          ) THEN NOT public.rbac_check_permission_direct(
            ${permission},
            ${userId}::uuid,
            ch.owner_org,
            ch.app_id,
            ch.id,
            ${apikeyString}
          )
          ELSE NOT app_level.allowed
        END`,
    )
    return new Set((result.rows as Array<{ id: number | string }>).map(row => Number(row.id)))
  }
  catch (e) {
    handlePermissionCheckError(c, permission, { appId }, e, 'checkPermission', apikeyString)
    return quickError(403, 'permission_denied', `Permission denied: ${permission}`, { permission, appId })
  }
  finally {
    if (pgClient)
      closeClient(c, pgClient)
  }
}

/**
 * Require a permission, throwing an error if not allowed.
 * Use this for endpoints that should return 403 if permission is denied.
 *
 * @throws HTTPException with status 403 if permission is denied
 */
export async function requirePermission(
  c: Context<MiddlewareKeyVariables>,
  permission: Permission,
  scope: PermissionScope,
): Promise<void> {
  const allowed = await checkPermission(c, permission, scope)
  if (!allowed) {
    const { quickError } = await import('./hono.ts')
    quickError(403, 'permission_denied', `Permission denied: ${permission}`, {
      permission,
      scope,
    })
  }
}

/**
 * Check multiple permissions at once.
 * Returns true only if ALL permissions are granted.
 */
export async function checkPermissions(
  c: Context<MiddlewareKeyVariables>,
  permissions: Permission[],
  scope: PermissionScope,
): Promise<boolean> {
  if (permissions.length === 0)
    return true
  const results = await checkPermissionsBatch(c, permissions.map(permission => ({ permission, scope })))
  return results.every(Boolean)
}

/**
 * Check if ANY of the given permissions is granted.
 */
export async function checkAnyPermission(
  c: Context<MiddlewareKeyVariables>,
  permissions: Permission[],
  scope: PermissionScope,
): Promise<boolean> {
  if (permissions.length === 0)
    return false
  const results = await checkPermissionsBatch(c, permissions.map(permission => ({ permission, scope })))
  return results.some(Boolean)
}

/**
 * Check permission using an existing Drizzle client.
 * Use this when you already have a connection open and want to avoid opening a new one.
 *
 * @param c - Hono context with auth info
 * @param permission - The RBAC permission to check
 * @param scope - Scope identifiers
 * @param drizzleClient - An existing Drizzle client
 * @param userId - User ID to check (required, as it may come from API key lookup)
 * @param apikeyString - Optional API key string for additional validation
 */
export async function checkPermissionPg(
  c: Context<MiddlewareKeyVariables>,
  permission: Permission,
  scope: PermissionScope,
  drizzleClient: Pick<ReturnType<typeof getDrizzleClient>, 'execute'>,
  userId: string,
  apikeyString?: string | null,
): Promise<boolean> {
  if (!userId) {
    cloudlog({
      requestId: c.get('requestId'),
      message: 'checkPermissionPg: no userId',
      permission,
    })
    return false
  }

  const { orgId = null, appId = null, channelId = null } = scope
  const auth = c.get('auth')

  cloudlog({
    requestId: c.get('requestId'),
    message: 'checkPermissionPg: checking',
    permission,
    scope,
    userId,
    hasApikey: !!apikeyString,
  })

  try {
    if (auth?.authType === 'apikey' && auth.apikey?.rbac_id) {
      if (!apikeyString)
        return false

      const rbacOnlyResult = await drizzleClient.execute<{ allowed?: boolean }>(
        sql`SELECT public.rbac_check_permission_direct(
          ${permission},
          ${userId}::uuid,
          ${orgId}::uuid,
          ${appId},
          ${channelId}::bigint,
          ${apikeyString}
        ) AS allowed`,
      )

      const rbacOnlyAllowed = (rbacOnlyResult.rows[0] as any)?.allowed === true
      cloudlog({
        requestId: c.get('requestId'),
        message: 'checkPermissionPg: rbac-only apikey result',
        permission,
        scope,
        allowed: rbacOnlyAllowed,
      })
      return rbacOnlyAllowed
    }

    // Use the unified SQL function for JWT checks and non-key fallbacks.
    const result = await drizzleClient.execute<{ allowed?: boolean }>(
      sql`SELECT public.rbac_check_permission_direct(
        ${permission},
        ${userId}::uuid,
        ${orgId}::uuid,
        ${appId},
        ${channelId}::bigint,
        ${apikeyString ?? null}
      ) as allowed`,
    )

    const allowed = (result.rows[0] as any)?.allowed === true

    cloudlog({
      requestId: c.get('requestId'),
      message: 'checkPermissionPg: result',
      permission,
      scope,
      allowed,
    })

    return allowed
  }
  catch (e) {
    return handlePermissionCheckError(c, permission, scope, e, 'checkPermissionPg', apikeyString)
  }
}

/**
 * checkPermissionPg on a fresh pool connection, with one jittered retry on transient failures.
 * Use on hot upload paths; do not use inside an open transaction drizzle client.
 */
export async function checkPermissionPgFreshRetry(
  c: Context<MiddlewareKeyVariables>,
  permission: Permission,
  scope: PermissionScope,
  userId: string,
  apikeyString?: string | null,
  readOnly = false,
): Promise<boolean> {
  for (let attempt = 0; attempt < 2; attempt++) {
    let pgClient: Awaited<ReturnType<typeof getPgClient>> | undefined
    try {
      pgClient = await getPgClient(c, readOnly)
      const drizzleClient = getDrizzleClient(pgClient)
      return await checkPermissionPg(c, permission, scope, drizzleClient, userId, apikeyString)
    }
    catch (error) {
      if (attempt === 0 && (isDatabaseUnavailableError(error) || isTransientPgError(error))) {
        await waitAuthPgRetryJitter()
        continue
      }
      if (error instanceof HTTPException)
        throw error
      // Pool acquisition failures that are not transient are infra/config faults, not ACL denials.
      if (!pgClient && !isTransientPgError(error))
        throw error
      return handlePermissionCheckError(c, permission, scope, error, 'checkPermissionPg', apikeyString)
    }
    finally {
      if (pgClient)
        await closeClient(c, pgClient)
    }
  }
  return handlePermissionCheckError(
    c,
    permission,
    scope,
    new Error('checkPermissionPgFreshRetry exhausted retries'),
    'checkPermissionPg',
  )
}

// =============================================================================
// Utility Functions
// =============================================================================

/**
 * Match invite_user_to_org_rbac: caller max org priority_rank must be
 * >= the assignable target role's priority_rank.
 */
export async function canCallerAssignOrgRole(
  c: Context<MiddlewareKeyVariables>,
  orgId: string,
  roleName?: string | null,
): Promise<boolean> {
  const auth = c.get('auth')
  if (!auth?.userId)
    return false

  const targetRoleName = roleName?.trim()
  if (!targetRoleName)
    return false

  const apikeyString = auth.apikey?.key ?? c.get('capgkey') ?? null

  let principalType = 'user'
  let principalId = auth.userId
  if (auth.authType === 'apikey' && auth.apikey?.rbac_id) {
    principalType = 'apikey'
    principalId = auth.apikey.rbac_id
  }
  else if (auth.apikey?.rbac_id && apikeyString) {
    principalType = 'apikey'
    principalId = auth.apikey.rbac_id
  }
  if (!principalId)
    return false

  let pgClient
  try {
    pgClient = await getPgClient(c)
    const result = await pgClient.query<{ allowed: boolean }>(`
      WITH target_role AS (
        SELECT r.priority_rank
        FROM public.roles r
        WHERE r.name = $4
          AND r.scope_type = public.rbac_scope_org()
          AND r.is_assignable = true
        LIMIT 1
      ),
      active_caller_bindings AS (
        SELECT rb.role_id
        FROM public.role_bindings rb
        WHERE rb.principal_type = $1
          AND rb.principal_id = $2::uuid
          AND rb.org_id = $3::uuid
          AND rb.scope_type = public.rbac_scope_org()
          AND (rb.expires_at IS NULL OR rb.expires_at > now())

        UNION ALL

        SELECT rb.role_id
        FROM public.group_members gm
        INNER JOIN public.groups g
          ON g.id = gm.group_id
          AND g.org_id = $3::uuid
        INNER JOIN public.role_bindings rb
          ON rb.principal_type = public.rbac_principal_group()
          AND rb.principal_id = gm.group_id
          AND rb.org_id = g.org_id
          AND rb.scope_type = public.rbac_scope_org()
        WHERE $1 = public.rbac_principal_user()
          AND gm.user_id = $2::uuid
          AND (rb.expires_at IS NULL OR rb.expires_at > now())
      ),
      caller_priority AS (
        SELECT COALESCE(MAX(r.priority_rank), 0) AS max_priority
        FROM active_caller_bindings acb
        INNER JOIN public.roles r
          ON r.id = acb.role_id
          AND r.scope_type = public.rbac_scope_org()
      )
      SELECT
        (SELECT max_priority FROM caller_priority) >= COALESCE(
          (SELECT priority_rank FROM target_role),
          2147483647
        ) AS allowed
    `, [principalType, principalId, orgId, targetRoleName])

    return result.rows[0]?.allowed === true
  }
  catch (e) {
    return handlePermissionCheckError(c, 'org.update_user_roles', { orgId }, e, 'checkPermission')
  }
  finally {
    if (pgClient)
      closeClient(c, pgClient)
  }
}

export interface RolePermissionCheckScope {
  orgId: string
  publicAppId?: string | null
  channelId?: number | null
}

/**
 * Returns true when the caller already holds every deploy-capable permission
 * (app/channel/bundle) granted by the role at the binding scope. Org-only
 * permissions are enforced separately via deny-list and priority rank so
 * apikey_manager can still mint baseline org_member keys.
 */
export async function callerHoldsAllRolePermissions(
  drizzleClient: ReturnType<typeof getDrizzleClient>,
  callerUserId: string,
  roleId: string,
  scope: RolePermissionCheckScope,
): Promise<boolean> {
  const { orgId, publicAppId = null, channelId = null } = scope

  const result = await drizzleClient.execute<Record<string, unknown>>(
    sql`
      SELECT EXISTS (
        SELECT 1
        FROM public.role_permissions AS role_permission
        INNER JOIN public.permissions AS permission
          ON permission.id = role_permission.permission_id
        WHERE role_permission.role_id = ${roleId}::uuid
          AND (
            permission.key LIKE 'app.%'
            OR permission.key LIKE 'channel.%'
            OR permission.key LIKE 'bundle.%'
          )
          AND NOT public.rbac_check_permission_direct(
            permission.key,
            ${callerUserId}::uuid,
            ${orgId}::uuid,
            ${publicAppId},
            ${channelId}::bigint,
            NULL
          )
      ) AS missing_permission
    `,
  )

  return (result.rows[0] as { missing_permission?: boolean } | undefined)?.missing_permission !== true
}

/**
 * Infer the scope type from a permission key.
 */
export function getScopeTypeFromPermission(permission: Permission): ScopeType {
  if (permission.startsWith('org.'))
    return 'org'
  if (permission.startsWith('app.') || permission.startsWith('bundle.'))
    return 'app'
  if (permission.startsWith('channel.'))
    return 'channel'
  return 'org' // Default fallback
}
