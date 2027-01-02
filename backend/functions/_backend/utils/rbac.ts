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
import { HTTPException } from 'hono/http-exception'
import { quickError } from './hono.ts'
import { cloudlog, cloudlogErr } from './logging.ts'
import { closeClient, getPgExecutor, getPgClient } from './pg.ts'
import { waitAuthPgRetryJitter } from './pg_auth_retry.ts'
import { isTransientPgError } from './pg_errors.ts'
import {
  checkCallerMissingRolePermission,
  checkCallerMissingRolePermissionsBatch,
  checkCanCallerAssignOrgRole,
  checkPermissionDirect,
  checkPermissionInMemberOrgs as checkPermissionInMemberOrgsQuery,
  checkPermissionsBatch as checkPermissionsBatchQuery,
  listActiveGroupRoleBindingScopes,
  listDeniedChannelIdsForPermission,
} from './queries.generated.ts'
import { limit, where } from './reylo_clauses.ts'
import { rolesFull } from './shared_queries/identity.generated.ts'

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

interface DirectPermissionCheckInput {
  c: Context<MiddlewareKeyVariables>
  pgDb: Pick<ReturnType<typeof getPgExecutor>, 'query'>
  logPrefix: 'checkPermission' | 'checkPermissionPg'
  isRbacOnlyApikey: boolean
  permission: Permission
  scope: PermissionScope
  userId: string
  orgId: string | null
  appId: string | null
  channelId: number | null
  apikeyString: string | null
}

async function runDirectPermissionCheck({
  c,
  pgDb,
  logPrefix,
  isRbacOnlyApikey,
  permission,
  scope,
  userId,
  orgId,
  appId,
  channelId,
  apikeyString,
}: DirectPermissionCheckInput): Promise<boolean> {
  if (isRbacOnlyApikey && !apikeyString)
    return false

  const result = await checkPermissionDirect.run(pgDb, {
    permission,
    userId,
    orgId,
    appId,
    channelId,
    apikey: apikeyString,
  })
  const allowed = result.allowed === true
  cloudlog({
    requestId: c.get('requestId'),
    message: isRbacOnlyApikey ? `${logPrefix}: rbac-only apikey result` : `${logPrefix}: result`,
    permission,
    scope,
    allowed,
  })
  return allowed
}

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
    const pgDb = getPgExecutor(pgClient)

    return await runDirectPermissionCheck({
      c,
      pgDb,
      logPrefix: 'checkPermission',
      isRbacOnlyApikey: auth.authType === 'apikey' && Boolean(apikey?.rbac_id),
      permission,
      scope,
      userId,
      orgId,
      appId,
      channelId,
      apikeyString,
    })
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
 * Batch variant of checkPermissionPg on an existing pg executor: evaluates
 * every check with public.rbac_check_permissions, which runs
 * rbac_check_permission_direct per entry with the same principal arguments
 * checkPermissionPg passes. Results are returned in input order.
 *
 * Errors follow checkPermissionPg: transient database errors become 503,
 * other query failures deny every check of the batch.
 */
export interface PermissionsBatchOptions {
  /**
   * Answer 500 when the checks could not be evaluated, instead of reporting
   * every permission as denied. For callers that only report permissions (the
   * CLI asks "may this key do X?" to decide what to offer): a denial and "we
   * could not tell" must not look the same to them. Callers that enforce a
   * permission keep the default, where an unevaluated check is a denial.
   */
  failOnEvaluationError?: boolean
}

function failedPermissionsBatch(checks: PermissionCheck[], options?: PermissionsBatchOptions): boolean[] {
  // No generic alert: it would carry request metadata (client IP, user agent,
  // key fragments). The failure is already logged, sanitized, by
  // handlePermissionCheckError before we get here.
  if (options?.failOnEvaluationError)
    quickError(500, 'permission_check_failed', 'Cannot evaluate permissions', {}, undefined, { alert: false })
  return checks.map(() => false)
}

export async function checkPermissionsBatchPg(
  c: Context<MiddlewareKeyVariables>,
  checks: PermissionCheck[],
  pgDb: Pick<ReturnType<typeof getPgExecutor>, 'query'>,
  userId: string,
  apikeyString?: string | null,
  options?: PermissionsBatchOptions,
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
      const rows = await checkPermissionsBatchQuery.run(pgDb, { payload }) // NOSONAR: sequential chunks share one pg.Client connection
      const allowedByIdx = new Map<number, boolean>()
      for (const row of rows)
        allowedByIdx.set(Number(row.idx), row.allowed === true)
      chunk.forEach((_check, idx) => results.push(allowedByIdx.get(idx) ?? false))
    }
  }
  catch (e) {
    const first = checks[0]
    handlePermissionCheckError(c, first.permission, first.scope, e, 'checkPermissionsBatch', apikeyString)
    return failedPermissionsBatch(checks, options)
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
  options?: PermissionsBatchOptions,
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
    return await checkPermissionsBatchPg(c, checks, getPgExecutor(pgClient), auth.userId, apikeyString, options)
  }
  catch (e) {
    const first = checks[0]
    handlePermissionCheckError(c, first.permission, first.scope, e, 'checkPermissionsBatch', apikeyString)
    return failedPermissionsBatch(checks, options)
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
    const result = await checkPermissionInMemberOrgsQuery.run(getPgExecutor(pgClient), {
      memberUserId,
      permission,
      callerUserId: auth.userId,
      apikey: apikeyString,
    })
    return result.allowed === true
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
    const pgDb = getPgExecutor(pgClient)
    const rows = await listDeniedChannelIdsForPermission.run(pgDb, {
      permission,
      userId,
      appId,
      apikey: apikeyString,
    })
    return new Set(rows.map(row => Number(row.id)))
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
 * Check permission using an existing pg executor.
 * Use this when you already have a connection open and want to avoid opening a new one.
 *
 * @param c - Hono context with auth info
 * @param permission - The RBAC permission to check
 * @param scope - Scope identifiers
 * @param pgDb - An existing pg executor
 * @param userId - User ID to check (required, as it may come from API key lookup)
 * @param apikeyString - Optional API key string for additional validation
 */
export async function checkPermissionPg(
  c: Context<MiddlewareKeyVariables>,
  permission: Permission,
  scope: PermissionScope,
  pgDb: Pick<ReturnType<typeof getPgExecutor>, 'query'>,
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
    return await runDirectPermissionCheck({
      c,
      pgDb,
      logPrefix: 'checkPermissionPg',
      isRbacOnlyApikey: auth?.authType === 'apikey' && Boolean(auth.apikey?.rbac_id),
      permission,
      scope,
      userId,
      orgId,
      appId,
      channelId,
      apikeyString: apikeyString ?? null,
    })
  }
  catch (e) {
    return handlePermissionCheckError(c, permission, scope, e, 'checkPermissionPg', apikeyString)
  }
}

/**
 * checkPermissionPg on a fresh pool connection, with one jittered retry on transient failures.
 * Use on hot upload paths; do not use inside an open transaction pgSession client.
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
      const pgDb = getPgExecutor(pgClient)
      return await checkPermissionPg(c, permission, scope, pgDb, userId, apikeyString)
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
    const result = await checkCanCallerAssignOrgRole.run(pgClient, {
      principalType,
      principalId,
      orgId,
      targetRoleName,
    })

    return result.allowed === true
  }
  catch (e) {
    return handlePermissionCheckError(c, 'org.update_user_roles', { orgId }, e, 'checkPermission')
  }
  finally {
    if (pgClient)
      closeClient(c, pgClient)
  }
}

/**
 * The API key string of the current request, or null for JWT callers.
 * Hashed keys have no stored key, so the request header value is used.
 */
export function getRequestApikeyString(c: Context<MiddlewareKeyVariables>): string | null {
  const auth = c.get('auth')
  if (auth?.authType !== 'apikey')
    return null
  return auth.apikey?.key ?? c.get('capgkey') ?? null
}

export interface RolePermissionCheckScope {
  orgId: string
  publicAppId?: string | null
  channelId?: number | null
}

/**
 * Returns true when the caller already holds every permission granted by the
 * role (including roles it inherits through role_hierarchy) at the binding
 * scope. Every permission prefix is covered (org, app, channel, bundle,
 * platform). The only exemption is the baseline org_member permission set, so
 * apikey_manager can still mint org_member keys. That set is pinned by
 * backend/tests/123_test_role_binding_permission_containment.sql: adding a
 * permission to org_member fails that test until the exemption is reviewed.
 * The same rule is enforced in the database by
 * public.assert_request_principal_holds_role_permissions for direct writes.
 * Pass callerApikey (see getRequestApikeyString) for API key callers so the
 * key's own bindings are checked, not its owner's.
 */
export async function callerHoldsAllRolePermissions(
  pgDb: ReturnType<typeof getPgExecutor>,
  callerUserId: string,
  roleId: string,
  scope: RolePermissionCheckScope,
  callerApikey: string | null = null,
): Promise<boolean> {
  const { orgId, publicAppId = null, channelId = null } = scope

  const result = await checkCallerMissingRolePermission.run(pgDb, {
    roleId,
    callerUserId,
    orgId,
    publicAppId,
    channelId,
    callerApikey,
  })

  return result.missing_permission !== true
}

export function isStaleGroupBinding(binding: listActiveGroupRoleBindingScopes.Row) {
  return (binding.scope_type === 'app' && binding.public_app_id == null)
    || (binding.scope_type === 'bundle' && (binding.public_app_id == null || binding.resolved_bundle_id == null))
    || (binding.scope_type === 'channel' && (binding.public_app_id == null || binding.legacy_channel_id == null))
}

export async function getGroupRolePermissionError(
  pgDb: ReturnType<typeof getPgExecutor>,
  callerUserId: string,
  groupId: string,
  orgId: string,
  callerApikey: string | null = null,
): Promise<string | null> {
  const bindings = await listActiveGroupRoleBindingScopes.run(pgDb, { groupId, orgId, callerUserId, callerApikey })
  const permissionError = 'Cannot assign a role whose permissions exceed your own'
  for (const binding of bindings) {
    if (isStaleGroupBinding(binding)) {
      return 'This group has a role binding whose scope no longer exists in this organization. Remove the role on the group page before adding members.'
    }
    if (binding.has_channel_denial)
      return permissionError

    const holdsAll = await callerHoldsAllRolePermissions(
      pgDb,
      callerUserId,
      binding.role_id,
      {
        orgId,
        publicAppId: binding.public_app_id,
        channelId: binding.legacy_channel_id == null ? null : Number(binding.legacy_channel_id),
      },
      callerApikey,
    )
    if (!holdsAll)
      return permissionError
  }
  return null
}

export interface RolePermissionBatchCheck {
  roleId: string
  scope: RolePermissionCheckScope
}

/**
 * Batched variant of callerHoldsAllRolePermissions: evaluates every
 * (roleId, orgId, publicAppId, channelId) tuple in a single Postgres statement
 * using the exact same recursive role_hierarchy expansion, org_member baseline
 * exemption, and public.rbac_check_permission_direct checks. Results are
 * returned in input order and fail closed if a row is absent.
 */
export async function callerHoldsAllRolePermissionsBatch(
  pgDb: ReturnType<typeof getPgExecutor>,
  callerUserId: string,
  checks: RolePermissionBatchCheck[],
  callerApikey: string | null = null,
): Promise<boolean[]> {
  if (checks.length === 0)
    return []

  const payload = checks.map((check, idx) => ({
    idx,
    role_id: check.roleId,
    org_id: check.scope.orgId,
    public_app_id: check.scope.publicAppId ?? null,
    channel_id: check.scope.channelId ?? null,
  }))

  const rows = await checkCallerMissingRolePermissionsBatch.run(pgDb, {
    checks: payload,
    callerUserId,
    callerApikey,
  })
  const missingByIdx = new Map<number, boolean>()
  for (const row of rows) {
    if (row.idx !== null)
      missingByIdx.set(Number(row.idx), row.missing_permission === true)
  }
  return checks.map((_check, idx) => missingByIdx.get(idx) === false)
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

/**
 * True when the caller holds every permission of the org role it is about to
 * grant through an invite. Invites are written on the backend connection, so
 * the role_bindings trigger cannot run this check for them.
 */
export async function callerHoldsOrgInviteRolePermissions(
  c: Context<MiddlewareKeyVariables>,
  orgId: string,
  roleName: string,
): Promise<boolean> {
  const auth = c.get('auth')
  if (!auth?.userId)
    return false
  let pgClient: Awaited<ReturnType<typeof getPgClient>> | undefined
  try {
    pgClient = await getPgClient(c)
    const pgSession = getPgExecutor(pgClient)
    const [role] = await rolesFull.extend(
      where`${rolesFull.$name} = ${roleName}`,
      where`${rolesFull.$scope_type} = ${'org'}`,
      limit(1),
    ).run(pgSession)
    if (!role)
      return false
    return await callerHoldsAllRolePermissions(pgSession, auth.userId, role.id, { orgId }, getRequestApikeyString(c))
  }
  finally {
    if (pgClient)
      closeClient(c, pgClient)
  }
}
