import type { ReyloRows } from '../reylo.generated.ts'
import type { Context } from 'hono'
import type { ContentfulStatusCode } from 'hono/utils/http-status'
import type { MiddlewareKeyVariables } from '../utils/hono.ts'
import { sValidator } from '@hono/standard-validator'
import { sql } from '../plugin_runtime/utils/pg_sql.ts'
import { getErrorCode } from '../utils/errors.ts'
import { createHono, useCors } from '../utils/hono.ts'
import { middlewareAuth } from '../utils/hono_middleware.ts'
import { assertJwtMfaAssurance } from '../utils/jwt_mfa_assurance.ts'
import { cloudlog, cloudlogErr } from '../utils/logging.ts'
import { closeClient, getPgExecutor, getPgClient } from '../utils/pg.ts'
import { callerHoldsAllRolePermissions, checkPermission, checkPermissionPg } from '../utils/rbac.ts'
import { version } from '../utils/version.ts'
import {
  appIdParamSchema,
  bindingIdParamSchema,
  createRoleBindingBodyHook,
  createRoleBindingBodySchema,
  invalidAppIdHook,
  invalidBindingIdHook,
  invalidOrgIdHook,
  orgIdParamSchema,
  updateRoleBindingBodyHook,
  updateRoleBindingBodySchema,
  validateJsonBody,
} from './rbac_validation.ts'

type PrincipalType = 'user' | 'group' | 'apikey'
type ScopeType = 'org' | 'app' | 'channel'

interface RoleBindingBody {
  principal_type: PrincipalType
  principal_id: string
  role_name: string
  scope_type: ScopeType
  org_id: string
  app_id?: string | null
  channel_id?: string | number | null
  reason?: string
}

type ValidationResult<T> = { ok: true, data: T } | { ok: false, status: number, error: string }
type RouteValidationResult<T> = { ok: true, data: T } | { ok: false, response: Response }
type RoleBindingRecord = ReyloRows['loadManagedBinding.binding']
type RoleRecord = ReyloRows['resolveRoleByName.role']
const INVALID_APIKEY_ACCESS_ERROR = 'Invalid API key or access'
type PgSession = ReturnType<typeof getPgExecutor>
type QueryExecutor = Pick<PgSession, 'execute'>

export async function lockRbacOrgs(
  pgSession: QueryExecutor,
  orgIds: Array<string | null | undefined>,
): Promise<void> {
  const sortedOrgIds = [...new Set(orgIds.filter((orgId): orgId is string => Boolean(orgId)))].sort((left, right) => left.localeCompare(right))

  // Acquire transaction locks in sorted order to prevent deadlocks. Neither call consumes a row.
  for (let index = 0; index < sortedOrgIds.length; index += 2) {
    const firstOrgId = sortedOrgIds[index]!
    const secondOrgId = sortedOrgIds[index + 1]

    if (secondOrgId) {
      await pgSession.execute(sql`SELECT public.lock_rbac_orgs(${firstOrgId}::uuid, ${secondOrgId}::uuid)`)
    }
    else {
      await pgSession.execute(sql`SELECT public.lock_rbac_orgs(${firstOrgId}::uuid)`)
    }
  }
}

export const app = createHono('', version)

app.use('*', useCors)
app.use('*', middlewareAuth())

function createRequireAuthAndGuardLimitedKeys(requireMfa: boolean) {
  return async (c: Context<MiddlewareKeyVariables>, next: () => Promise<void>) => {
    const auth = c.get('auth')
    if (!auth?.userId) {
      return c.json({ error: 'Unauthorized' }, 401)
    }

    // API keys must not manage role bindings. V2 API-key permissions are scoped
    // by these bindings, so allowing keys to mutate them would let a key widen
    // its own access or mint another broad key.
    if (auth.authType === 'apikey') {
      return c.json({ error: 'API keys cannot manage role bindings' }, 403)
    }

    if (requireMfa) {
      await assertJwtMfaAssurance(c, auth)
    }

    await next()
  }
}

const requireAuthAndGuardLimitedKeys = createRequireAuthAndGuardLimitedKeys(false)
const requireAuthMfaAndGuardLimitedKeys = createRequireAuthAndGuardLimitedKeys(true)

function isSupportedChannelId(channelId: RoleBindingBody['channel_id']): channelId is string | number {
  if (typeof channelId === 'number') {
    return Number.isSafeInteger(channelId) && channelId > 0
  }

  return typeof channelId === 'string' && channelId.trim().length > 0
}

function getLegacyChannelRowId(channelId: string | number): number | null {
  if (typeof channelId === 'number') {
    return channelId
  }

  const trimmedChannelId = channelId.trim()
  if (!/^\d+$/.test(trimmedChannelId)) {
    return null
  }

  const parsedChannelId = Number(trimmedChannelId)
  return Number.isSafeInteger(parsedChannelId) && parsedChannelId > 0 ? parsedChannelId : null
}

function validateScope(scopeType: RoleBindingBody['scope_type'], appId?: string | null, channelId?: RoleBindingBody['channel_id']): ValidationResult<null> {
  if (scopeType === 'app' && !appId) {
    return { ok: false, status: 400, error: 'app_id required for app scope' }
  }
  if (scopeType === 'channel' && (!appId || !isSupportedChannelId(channelId))) {
    return { ok: false, status: 400, error: 'app_id and channel_id required for channel scope' }
  }
  return { ok: true, data: null }
}

async function validateScopedAppOwnership(
  pgSession: ReturnType<typeof getPgExecutor>,
  scopeType: RoleBindingBody['scope_type'],
  orgId: string,
  appId?: string | null,
  channelId?: RoleBindingBody['channel_id'],
): Promise<ValidationResult<{
  channelRbacId: string | null
  publicAppId: string | null
  legacyChannelId: number | null
}>> {
  if (scopeType !== 'app' && scopeType !== 'channel') {
    return { ok: true, data: { channelRbacId: null, publicAppId: null, legacyChannelId: null } }
  }

  const [app] = await pgSession.execute<ReyloRows['validateScopedAppOwnership.app']>(sql`
    SELECT apps.id,
           apps.app_id AS "publicAppId"
    FROM public.apps
    WHERE (apps.id = ${appId!} AND apps.owner_org = ${orgId})
    LIMIT 1
  `).then(result => result.rows)

  if (!app) {
    return { ok: false, status: 404, error: 'App not found in this org' }
  }

  if (scopeType === 'channel') {
    if (!isSupportedChannelId(channelId)) {
      return { ok: false, status: 400, error: 'app_id and channel_id required for channel scope' }
    }

    const legacyChannelRowId = getLegacyChannelRowId(channelId)
    const normalizedChannelId = typeof channelId === 'string' ? channelId.trim() : `${channelId}`
    const [channel] = await pgSession.execute<ReyloRows['validateScopedAppOwnership.channel']>(sql`
      SELECT channels.rbac_id AS "rbacId",
             channels.id AS "legacyId"
      FROM public.channels
      WHERE (${legacyChannelRowId !== null ? sql`channels.id = ${legacyChannelRowId}` : sql`channels.rbac_id = ${normalizedChannelId}`} AND channels.app_id = ${app.publicAppId} AND channels.owner_org = ${orgId})
      LIMIT 1
    `).then(result => result.rows)

    if (!channel) {
      return { ok: false, status: 404, error: 'Channel not found in this app/org' }
    }

    return {
      ok: true,
      data: {
        channelRbacId: channel.rbacId,
        publicAppId: app.publicAppId,
        legacyChannelId: Number(channel.legacyId),
      },
    }
  }

  return {
    ok: true,
    data: {
      channelRbacId: null,
      publicAppId: app.publicAppId,
      legacyChannelId: null,
    },
  }
}

export function validateRoleScope(roleScopeType: string, bindingScopeType: string): ValidationResult<null> {
  if (roleScopeType !== bindingScopeType) {
    return { ok: false, status: 400, error: 'Role scope_type does not match binding scope' }
  }
  return { ok: true, data: null }
}

async function validateUserPrincipalAccess(
  pgSession: ReturnType<typeof getPgExecutor>,
  principalId: string,
  orgId: string,
): Promise<ValidationResult<null>> {
  const targetRbacAccess = await pgSession.execute<ReyloRows['validateUserPrincipalAccess.targetRbacAccess']>(sql`
    SELECT role_bindings.id
    FROM public.role_bindings
    INNER JOIN public.roles ON (role_bindings.role_id = roles.id AND role_bindings.scope_type = roles.scope_type)
    WHERE (role_bindings.principal_type = 'user' AND role_bindings.principal_id = ${principalId} AND role_bindings.org_id = ${orgId} AND (role_bindings.expires_at IS NULL OR role_bindings.expires_at > now()))
    LIMIT 1
  `).then(result => result.rows)

  if (targetRbacAccess.length) {
    return { ok: true, data: null }
  }

  const pendingInvite = await pgSession.execute<ReyloRows['validateUserPrincipalAccess.pendingInvite']>(sql`
    SELECT org_users.id
    FROM public.org_users
    WHERE (org_users.user_id = ${principalId} AND org_users.org_id = ${orgId} AND org_users.is_invite = true)
    LIMIT 1
  `).then(result => result.rows)

  if (pendingInvite.length) {
    return { ok: false, status: 400, error: 'User has not accepted the org invitation yet' }
  }

  return { ok: false, status: 400, error: 'User is not a member of this org' }
}

async function validateGroupPrincipalAccess(
  pgSession: ReturnType<typeof getPgExecutor>,
  principalId: string,
  orgId: string,
): Promise<ValidationResult<null>> {
  const [group] = await pgSession.execute<ReyloRows['validateGroupPrincipalAccess.group']>(sql`
    SELECT id, org_id, name, description, is_system, created_by, created_at
    FROM public.groups
    WHERE (groups.id = ${principalId} AND groups.org_id = ${orgId})
    LIMIT 1
  `).then(result => result.rows)

  if (!group) {
    return { ok: false, status: 400, error: 'Group not found in this org' }
  }

  return { ok: true, data: null }
}

async function validateApiKeyPrincipalAccess(
  pgSession: ReturnType<typeof getPgExecutor>,
  principalId: string,
  orgId: string,
): Promise<ValidationResult<null>> {
  const [apiKey] = await pgSession.execute<ReyloRows['validateApiKeyPrincipalAccess.apiKey']>(sql`
    SELECT apikeys.user_id
    FROM public.apikeys
    WHERE apikeys.rbac_id = ${principalId}
    LIMIT 1
  `).then(result => result.rows)

  if (!apiKey) {
    cloudlogErr({
      message: 'validatePrincipalAccess: missing apiKey for role binding principal',
      principalId,
      orgId,
    })
    return { ok: false, status: 400, error: INVALID_APIKEY_ACCESS_ERROR }
  }

  const [ownerRbacAccess] = await pgSession.execute<ReyloRows['validateApiKeyPrincipalAccess.ownerRbacAccess']>(sql`
    SELECT role_bindings.id
    FROM public.role_bindings
    WHERE (role_bindings.principal_type = 'user' AND role_bindings.principal_id = ${apiKey.user_id} AND role_bindings.org_id = ${orgId} AND (role_bindings.expires_at IS NULL OR role_bindings.expires_at > now()))
    LIMIT 1
  `).then(result => result.rows)

  if (ownerRbacAccess) {
    return { ok: true, data: null }
  }

  const [pendingInvite] = await pgSession.execute<ReyloRows['validateApiKeyPrincipalAccess.pendingInvite']>(sql`
    SELECT org_users.id
    FROM public.org_users
    WHERE (org_users.user_id = ${apiKey.user_id} AND org_users.org_id = ${orgId} AND org_users.is_invite = true)
    LIMIT 1
  `).then(result => result.rows)

  if (pendingInvite) {
    cloudlogErr({
      message: 'validatePrincipalAccess: apiKey owner has pending invite, not active member',
      principalId,
      orgId,
      apiKeyUserId: apiKey.user_id,
    })
    return { ok: false, status: 400, error: INVALID_APIKEY_ACCESS_ERROR }
  }

  cloudlogErr({
    message: 'validatePrincipalAccess: apiKey owner RBAC access not found',
    principalId,
    orgId,
    apiKeyUserId: apiKey.user_id,
  })
  return { ok: false, status: 400, error: INVALID_APIKEY_ACCESS_ERROR }
}

export async function validatePrincipalAccess(
  pgSession: ReturnType<typeof getPgExecutor>,
  principalType: RoleBindingBody['principal_type'],
  principalId: string,
  orgId: string,
): Promise<ValidationResult<null>> {
  if (principalType === 'user') {
    return validateUserPrincipalAccess(pgSession, principalId, orgId)
  }

  if (principalType === 'group') {
    return validateGroupPrincipalAccess(pgSession, principalId, orgId)
  }

  if (principalType === 'apikey') {
    return validateApiKeyPrincipalAccess(pgSession, principalId, orgId)
  }

  return { ok: true, data: null }
}

async function loadRoleBindingLockOrgId(
  pgSession: PgSession,
  bindingId: string,
): Promise<string | null> {
  const [binding] = await pgSession.execute<ReyloRows['loadRoleBindingLockOrgId.binding']>(sql`
    SELECT role_bindings.org_id AS "orgId"
    FROM public.role_bindings
    WHERE role_bindings.id = ${bindingId}
    LIMIT 1
  `).then(result => result.rows)

  return binding?.orgId ?? null
}

async function loadManagedBinding(
  c: Context<MiddlewareKeyVariables>,
  pgSession: ReturnType<typeof getPgExecutor>,
  bindingId: string,
): Promise<RouteValidationResult<RoleBindingRecord>> {
  const [binding] = await pgSession.execute<ReyloRows['loadManagedBinding.binding']>(sql`
    SELECT id, principal_type, principal_id, role_id, scope_type, org_id, app_id, bundle_id::float8 AS bundle_id, channel_id, granted_by, granted_at, expires_at, reason, is_direct, parent_binding_id
    FROM public.role_bindings
    WHERE role_bindings.id = ${bindingId}
    LIMIT 1
  `).then(result => result.rows)

  if (!binding) {
    return { ok: false, response: c.json({ error: 'Role binding not found' }, 404) }
  }

  if (!(await canManageRoleBindingScope(c, pgSession, binding))) {
    return { ok: false, response: c.json({ error: 'Forbidden - Admin rights required' }, 403) }
  }

  return { ok: true, data: binding }
}

async function canManageRoleBindingScope(
  c: Context<MiddlewareKeyVariables>,
  pgSession: PgSession,
  binding: Pick<RoleBindingRecord, 'scope_type' | 'org_id' | 'app_id'>,
): Promise<boolean> {
  const auth = c.get('auth')
  if (!auth?.userId) {
    return false
  }

  const apikeyString = auth.apikey?.key ?? c.get('capgkey') ?? null
  if (binding.org_id && await checkPermissionPg(c, 'org.update_user_roles', { orgId: binding.org_id }, pgSession, auth.userId, apikeyString)) {
    return true
  }

  if ((binding.scope_type !== 'app' && binding.scope_type !== 'channel') || !binding.app_id) {
    return false
  }

  const [app] = await pgSession.execute<ReyloRows['canManageRoleBindingScope.app']>(sql`
    SELECT apps.app_id AS "publicAppId",
           apps.owner_org AS "ownerOrg"
    FROM public.apps
    WHERE (apps.id = ${binding.app_id} AND ${binding.org_id ? sql`apps.owner_org = ${binding.org_id}` : sql`true`})
    LIMIT 1
  `).then(result => result.rows)

  if (!app) {
    return false
  }

  return await checkPermissionPg(c, 'app.update_user_roles', { appId: app.publicAppId }, pgSession, auth.userId, apikeyString)
}

async function loadAssignableRoleForBinding(
  c: Context<MiddlewareKeyVariables>,
  pgSession: ReturnType<typeof getPgExecutor>,
  binding: RoleBindingRecord,
  roleName: string,
): Promise<RouteValidationResult<RoleRecord>> {
  const [role] = await pgSession.execute<ReyloRows['loadAssignableRoleForBinding.role']>(sql`
    SELECT id, name, scope_type, description, priority_rank::float8 AS priority_rank, is_assignable, created_at, created_by
    FROM public.roles
    WHERE roles.name = ${roleName}
    LIMIT 1
  `).then(result => result.rows)

  if (!role) {
    return { ok: false, response: c.json({ error: 'Role not found' }, 404) }
  }

  if (!role.is_assignable) {
    return { ok: false, response: c.json({ error: 'Role is not assignable' }, 403) }
  }

  const principalValidation = binding.org_id
    ? await validatePrincipalAccess(pgSession, binding.principal_type as RoleBindingBody['principal_type'], binding.principal_id, binding.org_id)
    : { ok: true as const, data: null }
  if (!principalValidation.ok) {
    return { ok: false, response: c.json({ error: principalValidation.error }, principalValidation.status as ContentfulStatusCode) }
  }

  const roleScopeValidation = validateRoleScope(role.scope_type, binding.scope_type)
  if (!roleScopeValidation.ok) {
    return { ok: false, response: c.json({ error: roleScopeValidation.error }, roleScopeValidation.status as ContentfulStatusCode) }
  }

  return { ok: true, data: role }
}

export async function getCallerMaxPriorityRank(
  pgSession: ReturnType<typeof getPgExecutor>,
  authType: 'apikey' | 'jwt',
  principalId: string,
  orgId: string,
): Promise<number> {
  if (authType === 'apikey') {
    const result = await pgSession.execute<ReyloRows['getCallerMaxPriorityRank.result']>(sql`
      SELECT MAX(roles.priority_rank) AS "max_rank"
      FROM public.role_bindings
      INNER JOIN public.roles ON (role_bindings.role_id = roles.id AND role_bindings.scope_type = roles.scope_type)
      WHERE (role_bindings.principal_type = 'apikey' AND role_bindings.principal_id = ${principalId} AND role_bindings.org_id = ${orgId} AND (role_bindings.expires_at IS NULL OR role_bindings.expires_at > now()))
      LIMIT 1
    `).then(result => result.rows)

    return result[0]?.max_rank ?? 0
  }

  const result = await pgSession.execute<ReyloRows['getCallerMaxPriorityRank']>(
    sql`
      WITH active_caller_bindings AS (
        SELECT role_bindings.role_id, role_bindings.scope_type
        FROM public.role_bindings role_bindings
        WHERE role_bindings.principal_type = public.rbac_principal_user()
          AND role_bindings.principal_id = ${principalId}::uuid
          AND role_bindings.org_id = ${orgId}::uuid
          AND (role_bindings.expires_at IS NULL OR role_bindings.expires_at > now())

        UNION ALL

        SELECT role_bindings.role_id, role_bindings.scope_type
        FROM public.group_members group_members
        INNER JOIN public.groups groups
          ON groups.id = group_members.group_id
          AND groups.org_id = ${orgId}::uuid
        INNER JOIN public.role_bindings role_bindings
          ON role_bindings.principal_type = public.rbac_principal_group()
          AND role_bindings.principal_id = group_members.group_id
          AND role_bindings.org_id = groups.org_id
        WHERE group_members.user_id = ${principalId}::uuid
          AND (role_bindings.expires_at IS NULL OR role_bindings.expires_at > now())
      )
      SELECT MAX(roles.priority_rank) AS max_rank
      FROM active_caller_bindings
      INNER JOIN public.roles roles
        ON roles.id = active_caller_bindings.role_id
        AND roles.scope_type = active_caller_bindings.scope_type
    `,
  )

  const maxRank = result.rows[0]?.max_rank
  if (typeof maxRank === 'number') {
    return maxRank
  }
  if (typeof maxRank === 'string') {
    return Number(maxRank)
  }

  return 0
}

// Reusable binding creation logic - used by both the POST route and apikey/post.ts
export interface CreateBindingParams {
  principal_type: PrincipalType
  principal_id: string
  role_name: string
  scope_type: ScopeType
  org_id: string
  app_id?: string | null
  channel_id?: string | number | null
  reason?: string
}

export type CreateBindingResult = {
  ok: true
  data: ReyloRows['loadManagedBinding.binding']
} | {
  ok: false
  status: number
  error: string
}

export interface CreateBindingOptions {
  // Caller must already hold advisory locks for every org_id in this request.
  skipOrgLock?: boolean
  // Caller must already have proven the principal exists and the owner has
  // active org access. API key create may set this after inserting the key in
  // the same txn and asserting org.manage_apikeys for each org. Do not use this
  // to skip owner-active-member / pending-invite checks on an existing principal.
  skipPrincipalValidation?: boolean
  // Shared across every binding of one request (see createRoleBindingBatchCache):
  // roles and the caller's max rank per org are looked up once for the set.
  batchCache?: RoleBindingBatchCache
}

/**
 * Per-request lookups shared by createRoleBindingForPrincipal calls that write
 * a set of bindings in one transaction (API key create / update).
 */
export interface RoleBindingBatchCache {
  roles: Map<string, RoleRecord | null>
  callerMaxRank: Map<string, number>
}

export function createRoleBindingBatchCache(): RoleBindingBatchCache {
  return { roles: new Map(), callerMaxRank: new Map() }
}

/**
 * Load every role named by a binding set with one query into the batch cache.
 */
export async function prefetchRolesForBindings(
  pgSession: ReturnType<typeof getPgExecutor>,
  cache: RoleBindingBatchCache,
  roleNames: string[],
): Promise<void> {
  const missing = [...new Set(roleNames)].filter(name => !cache.roles.has(name))
  if (missing.length === 0)
    return
  const rows = await pgSession.execute<ReyloRows['prefetchRolesForBindings.rows']>(sql`
    SELECT id, name, scope_type, description, priority_rank::float8 AS priority_rank, is_assignable, created_at, created_by
    FROM public.roles
    WHERE roles.name = ANY(${missing})
  `).then(result => result.rows)
  for (const name of missing)
    cache.roles.set(name, rows.find(row => row.name === name) ?? null)
}

async function resolveRoleByName(
  pgSession: ReturnType<typeof getPgExecutor>,
  roleName: string,
  cache?: RoleBindingBatchCache,
): Promise<RoleRecord | null> {
  if (cache?.roles.has(roleName))
    return cache.roles.get(roleName) ?? null
  const [role] = await pgSession.execute<ReyloRows['resolveRoleByName.role']>(sql`
    SELECT id, name, scope_type, description, priority_rank::float8 AS priority_rank, is_assignable, created_at, created_by
    FROM public.roles
    WHERE roles.name = ${roleName}
    LIMIT 1
  `).then(result => result.rows)
  cache?.roles.set(roleName, role ?? null)
  return role ?? null
}

export async function createRoleBindingForPrincipal(
  pgSession: ReturnType<typeof getPgExecutor>,
  params: CreateBindingParams,
  grantedBy: string,
  authType: 'jwt' | 'apikey',
  callerPrincipalId: string,
  options?: CreateBindingOptions,
): Promise<CreateBindingResult> {
  const {
    principal_type,
    principal_id,
    role_name,
    scope_type,
    org_id,
    app_id,
    channel_id,
    reason,
  } = params

  if (!options?.skipOrgLock) {
    await lockRbacOrgs(pgSession, [org_id])
  }

  const batchCache = options?.batchCache

  // 1. Resolve role by name
  const role = await resolveRoleByName(pgSession, role_name, batchCache)

  if (!role) {
    return { ok: false, status: 404, error: 'Role not found' }
  }

  if (!role.is_assignable) {
    return { ok: false, status: 403, error: 'Role is not assignable' }
  }
  // 2. Role scope must match binding scope
  const roleScopeValidation = validateRoleScope(role.scope_type, scope_type)
  if (!roleScopeValidation.ok) {
    return { ok: false, status: roleScopeValidation.status, error: roleScopeValidation.error }
  }

  // 3. Anti-escalation: caller's max priority rank must be >= role.priority_rank
  // The rank is cached per org only when the new binding cannot change it
  // (it targets another principal than the caller).
  const rankCacheable = !!batchCache && principal_id !== callerPrincipalId
  const rankKey = `${authType}|${callerPrincipalId}|${org_id}`
  let callerMaxRank = rankCacheable ? batchCache.callerMaxRank.get(rankKey) : undefined
  if (callerMaxRank === undefined) {
    callerMaxRank = await getCallerMaxPriorityRank(pgSession, authType, callerPrincipalId, org_id)
    if (rankCacheable)
      batchCache.callerMaxRank.set(rankKey, callerMaxRank)
  }
  if (role.priority_rank > callerMaxRank) {
    return { ok: false, status: 403, error: 'Cannot assign a role with higher privileges than your own' }
  }

  // 4. Scope field validation (app_id / channel_id required when scope demands it)
  const scopeValidation = validateScope(scope_type, app_id, channel_id)
  if (!scopeValidation.ok) {
    return { ok: false, status: scopeValidation.status, error: scopeValidation.error }
  }

  // 5. App/channel ownership check; also normalises channel_id -> rbac_id
  const scopedAppValidation = await validateScopedAppOwnership(pgSession, scope_type, org_id, app_id, channel_id)
  if (!scopedAppValidation.ok) {
    return { ok: false, status: scopedAppValidation.status, error: scopedAppValidation.error }
  }
  const normalizedChannelId = scopedAppValidation.data.channelRbacId
  const { publicAppId, legacyChannelId } = scopedAppValidation.data

  // 5b. API-key bindings: caller must already hold every permission the role grants
  if (principal_type === 'apikey' && authType === 'jwt') {
    const holdsAllPermissions = await callerHoldsAllRolePermissions(
      pgSession,
      callerPrincipalId,
      role.id,
      {
        orgId: org_id,
        publicAppId,
        channelId: legacyChannelId,
      },
    )
    if (!holdsAllPermissions) {
      return { ok: false, status: 403, error: 'Cannot assign a role whose permissions exceed your own' }
    }
  }

  // 6. Principal existence & org-membership check
  if (!options?.skipPrincipalValidation) {
    const principalValidation = await validatePrincipalAccess(pgSession, principal_type, principal_id, org_id)
    if (!principalValidation.ok) {
      return { ok: false, status: principalValidation.status, error: principalValidation.error }
    }
  }

  // 7. Create the binding
  const [binding] = await pgSession.execute<ReyloRows['createRoleBindingForPrincipal.binding']>(sql`
    INSERT INTO public.role_bindings (principal_type, principal_id, role_id, scope_type, org_id, app_id, channel_id, granted_by, reason, is_direct)
    VALUES (${principal_type}, ${principal_id}, ${role.id}, ${scope_type}, ${org_id}, ${app_id || null}, ${normalizedChannelId}, ${grantedBy}, ${reason || null}, true)
    RETURNING id, principal_type, principal_id, role_id, scope_type, org_id, app_id, bundle_id::float8 AS bundle_id, channel_id, granted_by, granted_at, expires_at, reason, is_direct, parent_binding_id
  `).then(result => result.rows)

  return { ok: true, data: binding }
}

export async function updateRoleBindingRole(
  pgSession: QueryExecutor,
  bindingId: string,
  binding: RoleBindingRecord,
  roleId: string,
  callerMaxRank: number,
): Promise<RoleBindingRecord | null> {
  const updateResult = await pgSession.execute<RoleBindingRecord>(sql`
    UPDATE public.role_bindings AS rb
    SET role_id = ${roleId}::uuid
    FROM public.roles AS bound_role
    WHERE rb.id = ${bindingId}::uuid
      AND rb.org_id IS NOT DISTINCT FROM ${binding.org_id}::uuid
      AND rb.app_id IS NOT DISTINCT FROM ${binding.app_id}::uuid
      AND rb.bundle_id IS NOT DISTINCT FROM ${binding.bundle_id}::bigint
      AND rb.channel_id IS NOT DISTINCT FROM ${binding.channel_id}::uuid
      AND rb.scope_type = ${binding.scope_type}::text
      AND rb.principal_type = ${binding.principal_type}::text
      AND rb.principal_id = ${binding.principal_id}::uuid
      AND rb.role_id = bound_role.id
      AND bound_role.priority_rank <= ${callerMaxRank}::integer
    RETURNING rb.*
  `)

  return updateResult.rows[0] ?? null
}

export function isLastSuperAdminDemotionError(error: unknown): boolean {
  const errorCodes = [
    'CANNOT_DEMOTE_LAST_SUPER_ADMIN_BINDING',
    'CANNOT_DELETE_LAST_SUPER_ADMIN_BINDING',
    'CANNOT_REMOVE_LAST_EFFECTIVE_SUPER_ADMIN',
  ]
  let currentError = error
  for (let depth = 0; depth < 4 && currentError !== null && currentError !== undefined; depth += 1) {
    const errorRecord = typeof currentError === 'object'
      ? currentError as { cause?: unknown, code?: unknown, message?: unknown }
      : null
    let errorMessage = ''
    if (typeof errorRecord?.message === 'string')
      errorMessage = errorRecord.message
    else if (typeof currentError === 'string')
      errorMessage = currentError
    if (errorCodes.some(code => errorMessage.includes(code) || errorRecord?.code === code))
      return true
    currentError = errorRecord?.cause
  }
  return false
}

async function deleteChannelPermissionOverridesForBinding(
  tx: Parameters<Parameters<ReturnType<typeof getPgExecutor>['transaction']>[0]>[0],
  binding: RoleBindingRecord,
) {
  if (binding.scope_type === 'app' && binding.app_id) {
    await tx.execute(sql`
      DELETE FROM public.channel_permission_overrides AS overrides
      USING public.channels AS channels
      INNER JOIN public.apps AS apps
        ON apps.app_id = channels.app_id
      WHERE overrides.channel_id = channels.id
        AND apps.id = ${binding.app_id}
        AND overrides.principal_type = ${binding.principal_type}
        AND overrides.principal_id = ${binding.principal_id}
        AND NOT EXISTS (
          SELECT 1
          FROM public.role_bindings AS remaining_bindings
          WHERE remaining_bindings.id <> ${binding.id}
            AND remaining_bindings.principal_type = ${binding.principal_type}
            AND remaining_bindings.principal_id = ${binding.principal_id}
            AND remaining_bindings.app_id = ${binding.app_id}
            AND (remaining_bindings.expires_at IS NULL OR remaining_bindings.expires_at > now())
            AND (
              remaining_bindings.scope_type = 'app'
              OR (
                remaining_bindings.scope_type = 'channel'
                AND remaining_bindings.channel_id = channels.rbac_id
              )
            )
        )
    `)
    return
  }

  if (binding.scope_type === 'channel' && binding.app_id && binding.channel_id) {
    await tx.execute(sql`
      DELETE FROM public.channel_permission_overrides AS overrides
      USING public.channels AS channels
      INNER JOIN public.apps AS apps
        ON apps.app_id = channels.app_id
      WHERE overrides.channel_id = channels.id
        AND apps.id = ${binding.app_id}
        AND channels.rbac_id = ${binding.channel_id}
        AND overrides.principal_type = ${binding.principal_type}
        AND overrides.principal_id = ${binding.principal_id}
        AND NOT EXISTS (
          SELECT 1
          FROM public.role_bindings AS remaining_bindings
          WHERE remaining_bindings.id <> ${binding.id}
            AND remaining_bindings.principal_type = ${binding.principal_type}
            AND remaining_bindings.principal_id = ${binding.principal_id}
            AND remaining_bindings.app_id = ${binding.app_id}
            AND (remaining_bindings.expires_at IS NULL OR remaining_bindings.expires_at > now())
            AND (
              remaining_bindings.scope_type = 'app'
              OR (
                remaining_bindings.scope_type = 'channel'
                AND remaining_bindings.channel_id = ${binding.channel_id}
              )
            )
        )
    `)
    return
  }

  if (binding.scope_type === 'org' && binding.org_id) {
    await tx.execute(sql`
      DELETE FROM public.channel_permission_overrides AS overrides
      USING public.channels AS channels
      INNER JOIN public.apps AS apps
        ON apps.app_id = channels.app_id
      WHERE overrides.channel_id = channels.id
        AND apps.owner_org = ${binding.org_id}
        AND overrides.principal_type = ${binding.principal_type}
        AND overrides.principal_id = ${binding.principal_id}
        AND NOT EXISTS (
          SELECT 1
          FROM public.role_bindings AS remaining_bindings
          WHERE remaining_bindings.id <> ${binding.id}
            AND remaining_bindings.principal_type = ${binding.principal_type}
            AND remaining_bindings.principal_id = ${binding.principal_id}
            AND remaining_bindings.org_id = ${binding.org_id}
            AND (remaining_bindings.expires_at IS NULL OR remaining_bindings.expires_at > now())
        )
    `)
  }
}

async function loadRoleBindingApp(
  pgSession: ReturnType<typeof getPgExecutor>,
  appId: string,
): Promise<{
  publicAppId: string
  ownerOrg: string
} | null> {
  const [appRow] = await pgSession.execute<ReyloRows['loadRoleBindingApp.appRow']>(sql`
    SELECT apps.app_id AS "publicAppId",
           apps.owner_org AS "ownerOrg"
    FROM public.apps
    WHERE apps.id = ${appId}
    LIMIT 1
  `).then(result => result.rows)

  return appRow ?? null
}

// GET /private/role_bindings/app/:app_id/channel - List direct channel role bindings for an app
app.get('/app/:app_id/channel', requireAuthAndGuardLimitedKeys, sValidator('param', appIdParamSchema, invalidAppIdHook), async (c) => {
  const { app_id: appId } = c.req.valid('param')

  let pgClient
  try {
    pgClient = await getPgClient(c)
    const pgSession = getPgExecutor(pgClient)

    const appRow = await loadRoleBindingApp(pgSession, appId)
    if (!appRow) {
      return c.json({ error: 'App not found' }, 404)
    }

    if (!(await checkPermission(c, 'app.read', { appId: appRow.publicAppId }))) {
      return c.json({ error: 'Forbidden' }, 403)
    }

    const bindings = await pgSession.execute<ReyloRows['role_bindings.bindings']>(sql`
      SELECT role_bindings.id,
             role_bindings.principal_type,
             role_bindings.principal_id,
             role_bindings.role_id,
             roles.name AS "role_name",
             roles.description AS "role_description",
             role_bindings.scope_type,
             role_bindings.org_id,
             role_bindings.app_id,
             role_bindings.channel_id,
             role_bindings.granted_at,
             role_bindings.granted_by,
             role_bindings.expires_at,
             role_bindings.reason,
             role_bindings.is_direct,

          CASE
            WHEN role_bindings.principal_type = 'user' THEN users.email
            WHEN role_bindings.principal_type = 'group' THEN groups.name
            ELSE role_bindings.principal_id::text
          END
         AS "principal_name"
      FROM public.role_bindings
      INNER JOIN public.roles ON role_bindings.role_id = roles.id
      LEFT JOIN public.users ON (role_bindings.principal_type = 'user' AND role_bindings.principal_id = users.id)
      LEFT JOIN public.groups ON (role_bindings.principal_type = 'group' AND role_bindings.principal_id = groups.id)
      WHERE (role_bindings.scope_type = 'channel' AND role_bindings.app_id = ${appId} AND role_bindings.org_id = ${appRow.ownerOrg})
      ORDER BY role_bindings.granted_at
    `).then(result => result.rows)

    cloudlog({
      requestId: c.get('requestId'),
      message: 'role_bindings_app_channels_fetch',
      appId,
      orgId: appRow.ownerOrg,
      count: bindings.length,
    })

    return c.json(bindings)
  }
  catch (error) {
    cloudlogErr({
      requestId: c.get('requestId'),
      message: 'role_bindings_app_channels_fetch_failed',
      appId,
      error,
    })
    return c.json({ error: 'Internal server error' }, 500)
  }
  finally {
    if (pgClient) {
      await closeClient(c, pgClient)
    }
  }
})

// GET /private/role_bindings/app/:app_id/principals - List users/groups assignable for app/channel access
app.get('/app/:app_id/principals', requireAuthAndGuardLimitedKeys, sValidator('param', appIdParamSchema, invalidAppIdHook), async (c) => {
  const { app_id: appId } = c.req.valid('param')

  let pgClient
  try {
    pgClient = await getPgClient(c)
    const pgSession = getPgExecutor(pgClient)

    const appRow = await loadRoleBindingApp(pgSession, appId)
    if (!appRow) {
      return c.json({ error: 'App not found' }, 404)
    }

    const canManageOrgRoles = await checkPermission(c, 'org.update_user_roles', { orgId: appRow.ownerOrg })
    const canManageAppRoles = await checkPermission(c, 'app.update_user_roles', { appId: appRow.publicAppId })
    if (!canManageOrgRoles && !canManageAppRoles) {
      return c.json({ error: 'Forbidden' }, 403)
    }

    const principalResult = await pgClient.query<ReyloRows['private_role_bindings.principalResult']>(`
      WITH active_users AS (
        SELECT DISTINCT
          'user'::text AS type,
          users.id,
          users.email AS label,
          NULL::text AS detail
        FROM public.users users
        WHERE EXISTS (
          SELECT 1
          FROM public.role_bindings role_bindings
          WHERE role_bindings.principal_type = public.rbac_principal_user()
            AND role_bindings.principal_id = users.id
            AND role_bindings.org_id = $1::uuid
            AND (role_bindings.expires_at IS NULL OR role_bindings.expires_at > now())
        )
      ),
      org_groups AS (
        SELECT
          'group'::text AS type,
          groups.id,
          groups.name AS label,
          groups.description AS detail
        FROM public.groups groups
        WHERE groups.org_id = $1::uuid
      )
      SELECT type, id, label, detail
      FROM active_users
      UNION ALL
      SELECT type, id, label, detail
      FROM org_groups
      ORDER BY label
    `, [appRow.ownerOrg])

    cloudlog({
      requestId: c.get('requestId'),
      message: 'role_bindings_app_principals_fetch',
      appId,
      orgId: appRow.ownerOrg,
      count: principalResult.rows.length,
    })

    return c.json(principalResult.rows)
  }
  catch (error) {
    cloudlogErr({
      requestId: c.get('requestId'),
      message: 'role_bindings_app_principals_fetch_failed',
      appId,
      error,
    })
    return c.json({ error: 'Internal server error' }, 500)
  }
  finally {
    if (pgClient) {
      await closeClient(c, pgClient)
    }
  }
})

// GET /private/role_bindings/:org_id - List role bindings for an org
app.get('/:org_id', requireAuthAndGuardLimitedKeys, sValidator('param', orgIdParamSchema, invalidOrgIdHook), async (c) => {
  const { org_id: orgId } = c.req.valid('param')

  let pgClient
  try {
    pgClient = await getPgClient(c)
    const pgSession = getPgExecutor(pgClient)

    if (!(await checkPermission(c, 'org.read_members', { orgId }))) {
      return c.json({ error: 'Forbidden' }, 403)
    }

    // Retrieve all role bindings for the org with associated info
    const bindings = await pgSession.execute<ReyloRows['role_bindings.bindings2']>(sql`
      SELECT role_bindings.id,
             role_bindings.principal_type,
             role_bindings.principal_id,
             role_bindings.role_id,
             roles.name AS "role_name",
             roles.description AS "role_description",
             role_bindings.scope_type,
             role_bindings.org_id,
             role_bindings.app_id,
             role_bindings.channel_id,
             role_bindings.granted_at,
             role_bindings.granted_by,
             role_bindings.expires_at,
             role_bindings.reason,
             role_bindings.is_direct
      FROM public.role_bindings
      INNER JOIN public.roles ON role_bindings.role_id = roles.id
      WHERE role_bindings.org_id = ${orgId}
      ORDER BY role_bindings.granted_at
    `).then(result => result.rows)

    cloudlog({
      requestId: c.get('requestId'),
      message: 'role_bindings_fetch',
      orgId,
      count: bindings.length,
    })

    return c.json(bindings)
  }
  catch (error) {
    cloudlogErr({
      requestId: c.get('requestId'),
      message: 'role_bindings_fetch_failed',
      orgId,
      error,
    })
    return c.json({ error: 'Internal server error' }, 500)
  }
  finally {
    if (pgClient) {
      await closeClient(c, pgClient)
    }
  }
})

// POST /private/role_bindings - Assign a role
app.post('/', requireAuthMfaAndGuardLimitedKeys, async (c) => {
  const auth = c.get('auth')!
  const userId = auth.userId

  const bodyResult = await validateJsonBody(c, createRoleBindingBodySchema, createRoleBindingBodyHook)
  if (!bodyResult.ok) {
    return bodyResult.response
  }

  const {
    principal_type,
    principal_id,
    role_name,
    scope_type,
    org_id,
    app_id,
    channel_id,
    reason,
  } = bodyResult.data

  let pgClient
  try {
    pgClient = await getPgClient(c)
    const pgSession = getPgExecutor(pgClient)
    const result = await pgSession.transaction(async (tx) => {
      const txPgSession = tx as unknown as PgSession
      await lockRbacOrgs(txPgSession, [org_id])

      if (!(await canManageRoleBindingScope(c, txPgSession, {
        scope_type,
        org_id,
        app_id: app_id || null,
      } as Pick<RoleBindingRecord, 'scope_type' | 'org_id' | 'app_id'>))) {
        return { ok: false as const, status: 403, error: 'Forbidden - Admin rights required' }
      }

      return createRoleBindingForPrincipal(txPgSession, {
        principal_type,
        principal_id,
        role_name,
        scope_type,
        org_id,
        app_id,
        channel_id,
        reason: reason ?? undefined,
      }, userId, 'jwt', userId)
    })

    if (!result.ok) {
      return c.json({ error: result.error }, result.status as ContentfulStatusCode)
    }

    const binding = result.data
    cloudlog({
      requestId: c.get('requestId'),
      message: 'role_binding_created',
      orgId: org_id,
      bindingId: binding?.id,
      principal_type,
      principal_id,
      role_id: binding.role_id,
      scope_type,
      app_id,
      channel_id: binding.channel_id,
      granted_by: userId,
    })

    return c.json(binding)
  }
  catch (error: unknown) {
    if (getErrorCode(error) === '23505') {
      cloudlog({
        requestId: c.get('requestId'),
        message: 'role_binding_duplicate',
        orgId: org_id,
        principal_type,
        principal_id,
        scope_type,
        app_id,
        channel_id,
      })
      return c.json({ error: 'User already has a role in this family at this scope' }, 409)
    }

    cloudlogErr({
      requestId: c.get('requestId'),
      message: 'role_binding_create_failed',
      orgId: org_id,
      principal_type,
      principal_id,
      scope_type,
      app_id,
      channel_id,
      error,
    })

    return c.json({ error: 'Internal server error' }, 500)
  }
  finally {
    if (pgClient) {
      await closeClient(c, pgClient)
    }
  }
})

// PATCH /private/role_bindings/:binding_id - Update a role binding
app.patch(
  '/:binding_id',
  requireAuthMfaAndGuardLimitedKeys,
  sValidator('param', bindingIdParamSchema, invalidBindingIdHook),
  async (c) => {
    const { binding_id: bindingId } = c.req.valid('param')
    const auth = c.get('auth')!

    const bodyResult = await validateJsonBody(c, updateRoleBindingBodySchema, updateRoleBindingBodyHook)
    if (!bodyResult.ok) {
      return bodyResult.response
    }

    const { role_name: roleName } = bodyResult.data

    let pgClient
    try {
      pgClient = await getPgClient(c)
      const pgSession = getPgExecutor(pgClient)
      const lockOrgId = await loadRoleBindingLockOrgId(pgSession, bindingId)
      if (!lockOrgId) {
        return c.json({ error: 'Role binding not found' }, 404)
      }

      const result = await pgSession.transaction(async (tx) => {
        const txPgSession = tx as unknown as PgSession
        await lockRbacOrgs(txPgSession, [lockOrgId])

        const bindingResult = await loadManagedBinding(c, txPgSession, bindingId)
        if (!bindingResult.ok) {
          return bindingResult
        }
        const binding = bindingResult.data

        const roleResult = await loadAssignableRoleForBinding(c, txPgSession, binding, roleName)
        if (!roleResult.ok) {
          return roleResult
        }
        const role = roleResult.data

        const callerMaxRank = await getCallerMaxPriorityRank(txPgSession, 'jwt', auth.userId, binding.org_id!)
        if (role.priority_rank > callerMaxRank) {
          return { ok: false as const, response: c.json({ error: 'Cannot assign a role with higher privileges than your own' }, 403) }
        }

        const updated = await updateRoleBindingRole(txPgSession, bindingId, binding, role.id, callerMaxRank)
        if (!updated) {
          return { ok: false as const, response: c.json({ error: 'Cannot modify a binding for a role with higher privileges than your own' }, 403) }
        }

        return { ok: true as const, data: { binding, role, updated } }
      })

      if (!result.ok) {
        return result.response
      }

      const { binding, role, updated } = result.data
      cloudlog({
        requestId: c.get('requestId'),
        message: 'role_binding_updated',
        bindingId,
        orgId: binding.org_id,
        principal_type: binding.principal_type,
        principal_id: binding.principal_id,
        old_role_id: binding.role_id,
        new_role_id: role.id,
        scope_type: binding.scope_type,
        app_id: binding.app_id,
        channel_id: binding.channel_id,
      })

      return c.json(updated)
    }
    catch (error) {
      cloudlogErr({
        requestId: c.get('requestId'),
        message: 'role_binding_update_failed',
        bindingId,
        error,
      })
      if (isLastSuperAdminDemotionError(error)) {
        return c.json({ error: 'Cannot demote the last org_super_admin' }, 409)
      }
      return c.json({ error: 'Internal server error' }, 500)
    }
    finally {
      if (pgClient) {
        await closeClient(c, pgClient)
      }
    }
  },
)

// DELETE /private/role_bindings/:binding_id - Remove a role
app.delete('/:binding_id', requireAuthMfaAndGuardLimitedKeys, sValidator('param', bindingIdParamSchema, invalidBindingIdHook), async (c) => {
  const { binding_id: bindingId } = c.req.valid('param')

  const auth = c.get('auth')!

  let pgClient
  try {
    pgClient = await getPgClient(c)
    const pgSession = getPgExecutor(pgClient)
    const lockOrgId = await loadRoleBindingLockOrgId(pgSession, bindingId)
    if (!lockOrgId) {
      return c.json({ error: 'Role binding not found' }, 404)
    }

    const result = await pgSession.transaction(async (tx) => {
      const txPgSession = tx as unknown as PgSession
      await lockRbacOrgs(txPgSession, [lockOrgId])

      const bindingResult = await loadManagedBinding(c, txPgSession, bindingId)
      if (!bindingResult.ok) {
        return bindingResult
      }
      const binding = bindingResult.data

      const callerMaxRank = await getCallerMaxPriorityRank(txPgSession, 'jwt', auth.userId, binding.org_id!)
      const [targetRole] = await txPgSession.execute<ReyloRows['role_bindings.targetRole']>(sql`
        SELECT roles.priority_rank
        FROM public.roles
        WHERE roles.id = ${binding.role_id!}
        LIMIT 1
      `).then(result => result.rows)

      if (targetRole && targetRole.priority_rank > callerMaxRank) {
        return { ok: false as const, response: c.json({ error: 'Cannot delete a binding for a role with higher privileges than your own' }, 403) }
      }

      await deleteChannelPermissionOverridesForBinding(tx, binding)
      await tx.execute(sql`
        DELETE FROM public.role_bindings
        WHERE role_bindings.id = ${bindingId}
      `)

      if (binding.principal_type === 'user' && binding.scope_type === 'org' && binding.org_id) {
        await tx.execute(sql`
          UPDATE public.org_users
          SET rbac_role_name = null, is_invite = false, updated_at = now()
          WHERE (org_users.user_id = ${binding.principal_id} AND org_users.org_id = ${binding.org_id} AND org_users.app_id IS NULL AND org_users.channel_id IS NULL AND org_users.is_invite = false)
        `)
      }

      return { ok: true as const, data: binding }
    })

    if (!result.ok) {
      return result.response
    }

    const binding = result.data
    cloudlog({
      requestId: c.get('requestId'),
      message: 'role_binding_deleted',
      bindingId,
      orgId: binding.org_id,
      principal_type: binding.principal_type,
      principal_id: binding.principal_id,
      role_id: binding.role_id,
      scope_type: binding.scope_type,
      app_id: binding.app_id,
      channel_id: binding.channel_id,
    })

    return c.json({ success: true })
  }
  catch (error) {
    cloudlogErr({
      requestId: c.get('requestId'),
      message: 'role_binding_delete_failed',
      bindingId,
      error,
    })
    if (isLastSuperAdminDemotionError(error)) {
      return c.json({ error: 'Cannot demote the last org_super_admin' }, 409)
    }
    return c.json({ error: 'Internal server error' }, 500)
  }
  finally {
    if (pgClient) {
      await closeClient(c, pgClient)
    }
  }
})
