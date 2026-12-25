import type { Context } from 'hono'
import type { ContentfulStatusCode } from 'hono/utils/http-status'
import type { MiddlewareKeyVariables } from '../utils/hono.ts'
import type { rolesFull } from '../utils/shared_queries/identity.generated.ts'
import type { RoleBindingRow } from './identity_queries.ts'
import { getErrorCode } from '../utils/errors.ts'
import { createHono, useCors } from '../utils/hono.ts'
import { middlewareAuth } from '../utils/hono_middleware.ts'
import { assertJwtMfaAssurance } from '../utils/jwt_mfa_assurance.ts'
import { cloudlog, cloudlogErr } from '../utils/logging.ts'
import { closeClient, getPgClient, getPgExecutor } from '../utils/pg.ts'
import { callerHoldsAllRolePermissions, checkPermission, checkPermissionPg, getRequestApikeyString } from '../utils/rbac.ts'
import { lockRbacOrg, lockRbacOrgsPair } from '../utils/shared_queries/ops.generated.ts'
import { appVersionById } from '../utils/shared_queries/lookups.ts'
import type { OrgBillingTarget } from '../utils/org_billing_gate.ts'
import { orgBillingGate, peekJsonBody, withServicePg } from '../utils/org_billing_gate.ts'
import { version } from '../utils/version.ts'
import { isPendingInvitationBinding } from './pending_invitation_binding.ts'
import {
  callerAccessExpiredInTransaction,
  clearOrgUserRbacRole,
  deleteAppChannelPermissionOverrides,
  deleteChannelPermissionOverridesForChannel,
  deleteOrgChannelPermissionOverrides,
  deleteRoleBindingById,
  findActiveUserOrgRoleBindingWithRole,
  findApikeyUserByRbacId,
  findPendingOrgUserInvite,
  getApikeyMaxPriorityRank,
  getUserMaxPriorityRank,
  insertRoleBinding,
  listActiveApikeyRoleBindings,
  listAppChannelRoleBindings,
  listOrgAssignablePrincipals,
  listOrgRoleBindings,
  updateRoleBindingRole as updateRoleBindingRoleQuery,
} from './auth_queries.generated.ts'
import {
  activeUserOrgRoleBinding,
  appByUuid,
  appByUuidInOrg,
  channelByLegacyIdInApp,
  channelByRbacIdInApp,
  groupInOrg,
  roleBindingById,
  roleById,
  roleByName,
  rolesByNames,
  toRoleBindingRow,
} from './identity_queries.ts'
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
  validateParam,
} from './rbac_validation.ts'

type PrincipalType = 'user' | 'group' | 'apikey'
type ScopeType = 'org' | 'app' | 'channel' | 'bundle'

interface RoleBindingBody {
  principal_type: PrincipalType
  principal_id: string
  role_name: string
  scope_type: ScopeType
  org_id: string
  app_id?: string | null
  channel_id?: string | number | null
  bundle_id?: number | null
  reason?: string
}

type ValidationResult<T> = { ok: true, data: T } | { ok: false, status: number, error: string }
type RouteValidationResult<T> = { ok: true, data: T } | { ok: false, response: Response }
type RoleBindingRecord = RoleBindingRow
type RoleRecord = rolesFull.Row
const INVALID_APIKEY_ACCESS_ERROR = 'Invalid API key or access'
type PgSession = ReturnType<typeof getPgExecutor>
type QueryExecutor = Pick<PgSession, 'query'>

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
      await lockRbacOrgsPair.run(pgSession, { firstOrgId, secondOrgId })
    }
    else {
      await lockRbacOrg.run(pgSession, { orgId: firstOrgId })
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

const CANONICAL_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/** The app and/or org a role binding route acts on: `:app_id` (as public app id), `:binding_id` (app if scoped), `:org_id`, or body `app_id`/`org_id`. */
async function roleBindingBillingTarget(c: Context<MiddlewareKeyVariables>): Promise<OrgBillingTarget[]> {
  const orgId = c.req.param('org_id')
  if (orgId)
    return [{ orgId }]
  const rawAppUuid = c.req.param('app_id')
  const rawBindingId = c.req.param('binding_id')
  const appUuid = rawAppUuid && CANONICAL_UUID.test(rawAppUuid) ? rawAppUuid : null
  const bindingId = rawBindingId && CANONICAL_UUID.test(rawBindingId) ? rawBindingId : null
  let bodyAppUuid: string | null = null
  let bodyOrgId: string | null = null
  if (!rawAppUuid && !rawBindingId) {
    const body = await peekJsonBody(c)
    if (typeof body?.app_id === 'string' && CANONICAL_UUID.test(body.app_id))
      bodyAppUuid = body.app_id
    if (typeof body?.org_id === 'string' && CANONICAL_UUID.test(body.org_id))
      bodyOrgId = body.org_id
    if (!bodyAppUuid)
      return bodyOrgId ? [{ orgId: bodyOrgId }] : []
  }
  const lookupId = appUuid ?? bindingId ?? bodyAppUuid
  if (!lookupId)
    return bodyOrgId ? [{ orgId: bodyOrgId }] : []
  return withServicePg(c, async (pgClient) => {
    const pgSession = getPgExecutor(pgClient)
    if (appUuid) {
      const appRow = await loadRoleBindingApp(pgSession, appUuid)
      return appRow ? [{ appId: appRow.publicAppId }] : []
    }
    if (bindingId) {
      const [binding] = await roleBindingById(bindingId).run(pgSession)
      if (binding?.app_id) {
        const appRow = await loadRoleBindingApp(pgSession, binding.app_id)
        if (appRow)
          return [{ appId: appRow.publicAppId }]
      }
      return binding?.org_id ? [{ orgId: binding.org_id }] : []
    }
    const targets: OrgBillingTarget[] = []
    const appRow = await loadRoleBindingApp(pgSession, bodyAppUuid!)
    if (appRow)
      targets.push({ appId: appRow.publicAppId })
    if (bodyOrgId)
      targets.push({ orgId: bodyOrgId })
    return targets
  })
}

const roleBindingsBillingGate = orgBillingGate({ resolve: roleBindingBillingTarget })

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

function validateScope(
  scopeType: RoleBindingBody['scope_type'],
  appId?: string | null,
  channelId?: RoleBindingBody['channel_id'],
  bundleId?: number | null,
): ValidationResult<null> {
  if (scopeType === 'app' && !appId) {
    return { ok: false, status: 400, error: 'app_id required for app scope' }
  }
  if (scopeType === 'channel' && (!appId || !isSupportedChannelId(channelId))) {
    return { ok: false, status: 400, error: 'app_id and channel_id required for channel scope' }
  }
  if (scopeType === 'bundle' && (!appId || bundleId == null)) {
    return { ok: false, status: 400, error: 'app_id and bundle_id required for bundle scope' }
  }
  return { ok: true, data: null }
}

async function validateScopedAppOwnership(
  pgSession: ReturnType<typeof getPgExecutor>,
  scopeType: RoleBindingBody['scope_type'],
  orgId: string,
  appId?: string | null,
  channelId?: RoleBindingBody['channel_id'],
  bundleId?: number | null,
): Promise<ValidationResult<{
  channelRbacId: string | null
  publicAppId: string | null
  legacyChannelId: number | null
}>> {
  if (scopeType !== 'app' && scopeType !== 'channel' && scopeType !== 'bundle') {
    return { ok: true, data: { channelRbacId: null, publicAppId: null, legacyChannelId: null } }
  }

  const normalizedAppUuid = appId?.toLowerCase() ?? null

  if (scopeType === 'bundle') {
    if (!normalizedAppUuid || bundleId == null) {
      return { ok: false, status: 400, error: 'app_id and bundle_id required for bundle scope' }
    }
    const [appRow] = await appByUuidInOrg(normalizedAppUuid, orgId).run(pgSession)
    if (!appRow) {
      return { ok: false, status: 404, error: 'App not found in this org' }
    }
    const [version] = await appVersionById(appRow.app_id, bundleId).run(pgSession)
    if (!version || version.owner_org.toLowerCase() !== orgId.toLowerCase()) {
      return { ok: false, status: 404, error: 'Bundle not found in this org' }
    }
    return {
      ok: true,
      data: {
        channelRbacId: null,
        publicAppId: appRow.app_id,
        legacyChannelId: null,
      },
    }
  }

  const [appRow] = await appByUuidInOrg(normalizedAppUuid!, orgId).run(pgSession)
  const app = appRow ? { id: appRow.id, publicAppId: appRow.app_id } : null

  if (!app) {
    return { ok: false, status: 404, error: 'App not found in this org' }
  }

  if (scopeType === 'channel') {
    if (!isSupportedChannelId(channelId)) {
      return { ok: false, status: 400, error: 'app_id and channel_id required for channel scope' }
    }

    const legacyChannelRowId = getLegacyChannelRowId(channelId)
    const normalizedChannelId = typeof channelId === 'string' ? channelId.trim() : `${channelId}`
    const [channel] = legacyChannelRowId !== null
      ? await channelByLegacyIdInApp(legacyChannelRowId, app.publicAppId, orgId).run(pgSession)
      : await channelByRbacIdInApp(normalizedChannelId, app.publicAppId, orgId).run(pgSession)

    if (!channel) {
      return { ok: false, status: 404, error: 'Channel not found in this app/org' }
    }

    return {
      ok: true,
      data: {
        channelRbacId: channel.rbac_id,
        publicAppId: app.publicAppId,
        legacyChannelId: Number(channel.id),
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
  const targetRbacAccess = await findActiveUserOrgRoleBindingWithRole.run(pgSession, { principalId, orgId })

  if (targetRbacAccess) {
    return { ok: true, data: null }
  }

  const pendingInvite = await findPendingOrgUserInvite.run(pgSession, { userId: principalId, orgId })

  if (pendingInvite) {
    return { ok: false, status: 400, error: 'User has not accepted the org invitation yet' }
  }

  return { ok: false, status: 400, error: 'User is not a member of this org' }
}

async function validateGroupPrincipalAccess(
  pgSession: ReturnType<typeof getPgExecutor>,
  principalId: string,
  orgId: string,
): Promise<ValidationResult<null>> {
  const [group] = await groupInOrg(principalId, orgId).run(pgSession)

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
  const apiKey = await findApikeyUserByRbacId.run(pgSession, { rbacId: principalId })

  if (!apiKey) {
    cloudlogErr({
      message: 'validatePrincipalAccess: missing apiKey for role binding principal',
      principalId,
      orgId,
    })
    return { ok: false, status: 400, error: INVALID_APIKEY_ACCESS_ERROR }
  }

  const [ownerRbacAccess] = await activeUserOrgRoleBinding(apiKey.user_id, orgId).run(pgSession)

  if (ownerRbacAccess) {
    return { ok: true, data: null }
  }

  const pendingInvite = await findPendingOrgUserInvite.run(pgSession, {
    userId: apiKey.user_id,
    orgId,
  })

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
  const [binding] = await roleBindingById(bindingId).run(pgSession)

  return binding?.org_id ?? null
}

async function loadManagedBinding(
  c: Context<MiddlewareKeyVariables>,
  pgSession: ReturnType<typeof getPgExecutor>,
  bindingId: string,
): Promise<RouteValidationResult<RoleBindingRecord>> {
  const [bindingRow] = await roleBindingById(bindingId).run(pgSession)
  const binding = bindingRow ? toRoleBindingRow(bindingRow) : null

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

  if ((binding.scope_type !== 'app' && binding.scope_type !== 'channel' && binding.scope_type !== 'bundle') || !binding.app_id) {
    return false
  }

  const [appRow] = binding.org_id
    ? await appByUuidInOrg(binding.app_id, binding.org_id).run(pgSession)
    : await appByUuid(binding.app_id).run(pgSession)

  if (!appRow) {
    return false
  }
  const app = { publicAppId: appRow.app_id }

  return await checkPermissionPg(c, 'app.update_user_roles', { appId: app.publicAppId }, pgSession, auth.userId, apikeyString)
}

async function loadAssignableRoleForBinding(
  c: Context<MiddlewareKeyVariables>,
  pgSession: ReturnType<typeof getPgExecutor>,
  binding: RoleBindingRecord,
  roleName: string,
): Promise<RouteValidationResult<RoleRecord>> {
  const [role] = await roleByName(roleName).run(pgSession)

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
    const result = await getApikeyMaxPriorityRank.run(pgSession, { principalId, orgId })

    return result.max_rank ?? 0
  }

  const result = await getUserMaxPriorityRank.run(pgSession, { principalId, orgId })

  return result.max_rank ?? 0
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
  bundle_id?: number | null
  reason?: string
}

export type CreateBindingResult = {
  ok: true
  data: RoleBindingRecord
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
  // API key string of the request when the caller authenticated with a key
  // (getRequestApikeyString). Containment is then checked for the key itself.
  callerApikey?: string | null
  // Keys (see roleBindingGrantKey) of bindings the principal already holds. A
  // binding resent unchanged is not a new grant, so the permission containment
  // check is skipped for it. The rank check still applies. Used when an API key
  // update replaces the whole binding set.
  unchangedGrantKeys?: ReadonlySet<string>
  // False when API key expiry is extended or cleared so unchanged bindings are
  // still checked for permission containment.
  allowUnchangedGrantContainmentSkip?: boolean
}

/** True when a PUT widens how long the API key stays valid (extends or clears expires_at). */
export function isApikeyExpiryWidened(
  previousExpiresAt: string | null,
  nextExpiresAt: string | null | undefined,
  updateExpiresAt: boolean,
): boolean {
  if (!updateExpiresAt || nextExpiresAt === undefined)
    return false

  const previousMs = previousExpiresAt ? new Date(previousExpiresAt).getTime() : null
  const nextMs = nextExpiresAt ? new Date(nextExpiresAt).getTime() : null

  if (previousMs === null && nextMs === null)
    return false
  if (previousMs !== null && nextMs === null)
    return true
  if (previousMs === null && nextMs !== null)
    return false
  return nextMs! > previousMs!
}

export function roleBindingGrantKey(roleName: string, orgId: string, appId?: string | null, channelRbacId?: string | null): string {
  // Stored UUIDs are lowercase; normalize so a request in another case still matches.
  return [roleName, orgId.toLowerCase(), (appId ?? '').toLowerCase(), (channelRbacId ?? '').toLowerCase()].join('|')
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
  const rows = await rolesByNames(missing).run(pgSession)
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
  const [role] = await roleByName(roleName).run(pgSession)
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
    bundle_id,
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
  const scopeValidation = validateScope(scope_type, app_id, channel_id, bundle_id)
  if (!scopeValidation.ok) {
    return { ok: false, status: scopeValidation.status, error: scopeValidation.error }
  }

  // 5. App/channel ownership check; also normalises channel_id -> rbac_id
  const scopedAppValidation = await validateScopedAppOwnership(pgSession, scope_type, org_id, app_id, channel_id, bundle_id)
  if (!scopedAppValidation.ok) {
    return { ok: false, status: scopedAppValidation.status, error: scopedAppValidation.error }
  }
  const normalizedChannelId = scopedAppValidation.data.channelRbacId
  const { publicAppId, legacyChannelId } = scopedAppValidation.data

  // 5b. Caller must already hold every permission the role grants, whatever the
  // principal (user, group or API key, including the caller's own bindings).
  // API key callers are checked through the key's own bindings.
  const unchangedGrantAllowed = options?.allowUnchangedGrantContainmentSkip !== false
  const isUnchangedGrant = unchangedGrantAllowed
    && options?.unchangedGrantKeys?.has(roleBindingGrantKey(role_name, org_id, app_id, normalizedChannelId)) === true
  if (!isUnchangedGrant) {
    const holdsAllPermissions = await callerHoldsAllRolePermissions(
      pgSession,
      callerPrincipalId,
      role.id,
      {
        orgId: org_id,
        publicAppId,
        channelId: legacyChannelId,
      },
      options?.callerApikey ?? null,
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
  const binding = await insertRoleBinding.run(pgSession, {
    principalType: principal_type,
    principalId: principal_id,
    roleId: role.id,
    scopeType: scope_type,
    orgId: org_id,
    appId: app_id || null,
    bundleId: scope_type === 'bundle' ? (bundle_id ?? null) : null,
    channelId: normalizedChannelId,
    grantedBy,
    reason: reason || null,
  })

  return { ok: true, data: binding! }
}

export interface ApikeyBindingsContainmentCaller {
  userId: string
  authType: 'jwt' | 'apikey'
  // The user id for a session, the calling key's rbac_id for an API key.
  principalId: string
  // See CreateBindingOptions.callerApikey.
  callerApikey: string | null
}

export const APIKEY_UPDATE_CONFLICT_ERROR = 'API key access changed during the update, please retry'

/**
 * True when access of the caller in these orgs expired since the transaction
 * started, for example while it waited for a lock. The rank, membership and
 * permission checks compare with now(), the start of the transaction, so they
 * still count it. Call this after them and refuse with 409: a retry runs them
 * again at the current time. An API key is only updated for the user who owns it,
 * so caller.userId also covers the org membership of its owner.
 */
export async function callerAccessExpiredSinceStart(
  pgSession: QueryExecutor,
  orgIds: string[],
  caller: Pick<ApikeyBindingsContainmentCaller, 'userId' | 'principalId'>,
): Promise<boolean> {
  const { expired } = await callerAccessExpiredInTransaction.run(pgSession, {
    orgIds,
    userId: caller.userId,
    principalId: caller.principalId,
  })
  return expired === true
}

/** True when the API key holds an active binding outside these orgs. */
export async function apikeyHasActiveBindingOutsideOrgs(
  pgSession: QueryExecutor,
  apikeyRbacId: string,
  orgIds: string[],
): Promise<boolean> {
  const known = new Set(orgIds.map(orgId => orgId.toLowerCase()))
  const bindings = await listActiveApikeyRoleBindings.run(pgSession, { apikeyRbacId })
  return bindings.some(({ org_id }) => !org_id || !known.has(org_id.toLowerCase()))
}

/**
 * Checks that the caller could grant every active binding the API key already
 * holds: same rank, scope, containment and owner membership rules as
 * createRoleBindingForPrincipal, without writing anything. Used when an update
 * keeps the bindings but makes the key valid for longer.
 *
 * The caller must hold the advisory locks of lockedOrgIds and of the API key
 * principal in this transaction, so no binding can be added meanwhile. A binding
 * in any other org was added after the org locks were chosen, so the update is
 * refused with 409 and can be retried. The same goes for access of the caller
 * that expired meanwhile. A key without active bindings passes.
 */
export async function checkCallerCanGrantApikeyBindings(
  pgSession: PgSession,
  apikeyRbacId: string,
  lockedOrgIds: string[],
  caller: ApikeyBindingsContainmentCaller,
): Promise<ValidationResult<null>> {
  const bindings = await listActiveApikeyRoleBindings.run(pgSession, { apikeyRbacId })

  const lockedOrgs = new Set(lockedOrgIds.map(orgId => orgId.toLowerCase()))
  const callerMaxRankByOrg = new Map<string, number>()

  for (const { role_id, role_priority_rank, scope_type, org_id, app_id, channel_id, bundle_id } of bindings) {
    if (!org_id || !lockedOrgs.has(org_id.toLowerCase()))
      return { ok: false, status: 409, error: APIKEY_UPDATE_CONFLICT_ERROR }

    let callerMaxRank = callerMaxRankByOrg.get(org_id)
    if (callerMaxRank === undefined) {
      const ownerAccess = await validatePrincipalAccess(pgSession, 'apikey', apikeyRbacId, org_id)
      if (!ownerAccess.ok)
        return { ok: false, status: 403, error: ownerAccess.error }
      callerMaxRank = await getCallerMaxPriorityRank(pgSession, caller.authType, caller.principalId, org_id)
      callerMaxRankByOrg.set(org_id, callerMaxRank)
    }
    if (role_priority_rank > callerMaxRank)
      return { ok: false, status: 403, error: 'Cannot assign a role with higher privileges than your own' }

    const scope = await validateScopedAppOwnership(pgSession, scope_type as ScopeType, org_id, app_id, channel_id, bundle_id)
    if (!scope.ok)
      return scope

    const holdsAllPermissions = await callerHoldsAllRolePermissions(
      pgSession,
      caller.userId,
      role_id,
      { orgId: org_id, publicAppId: scope.data.publicAppId, channelId: scope.data.legacyChannelId },
      caller.callerApikey,
    )
    if (!holdsAllPermissions)
      return { ok: false, status: 403, error: 'Cannot assign a role whose permissions exceed your own' }
  }

  if (bindings.length > 0 && await callerAccessExpiredSinceStart(pgSession, lockedOrgIds, caller))
    return { ok: false, status: 409, error: APIKEY_UPDATE_CONFLICT_ERROR }

  return { ok: true, data: null }
}

export async function updateRoleBindingRole(
  pgSession: QueryExecutor,
  bindingId: string,
  binding: RoleBindingRecord,
  roleId: string,
  callerMaxRank: number,
): Promise<RoleBindingRecord | null> {
  return updateRoleBindingRoleQuery.run(pgSession, {
    roleId,
    bindingId,
    orgId: binding.org_id ?? null,
    appId: binding.app_id ?? null,
    bundleId: binding.bundle_id ?? null,
    channelId: binding.channel_id ?? null,
    scopeType: binding.scope_type,
    principalType: binding.principal_type,
    principalId: binding.principal_id,
    callerMaxRank,
  })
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
    await deleteAppChannelPermissionOverrides.run(tx, {
      bindingId: binding.id,
      appId: binding.app_id,
      principalType: binding.principal_type,
      principalId: binding.principal_id,
    })
    return
  }

  if (binding.scope_type === 'channel' && binding.app_id && binding.channel_id) {
    await deleteChannelPermissionOverridesForChannel.run(tx, {
      bindingId: binding.id,
      appId: binding.app_id,
      channelId: binding.channel_id,
      principalType: binding.principal_type,
      principalId: binding.principal_id,
    })
    return
  }

  if (binding.scope_type === 'org' && binding.org_id) {
    await deleteOrgChannelPermissionOverrides.run(tx, {
      bindingId: binding.id,
      orgId: binding.org_id,
      principalType: binding.principal_type,
      principalId: binding.principal_id,
    })
  }
}

async function loadRoleBindingApp(
  pgSession: ReturnType<typeof getPgExecutor>,
  appId: string,
): Promise<{
  publicAppId: string
  ownerOrg: string
} | null> {
  const [app] = await appByUuid(appId).run(pgSession)
  return app ? { publicAppId: app.app_id, ownerOrg: app.owner_org } : null
}

// GET /private/role_bindings/app/:app_id/channel - List direct channel role bindings for an app
app.get('/app/:app_id/channel', requireAuthAndGuardLimitedKeys, validateParam(appIdParamSchema, invalidAppIdHook), roleBindingsBillingGate, async (c) => {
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

    const bindings = await listAppChannelRoleBindings.run(pgSession, {
      appId,
      orgId: appRow.ownerOrg,
    })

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
app.get('/app/:app_id/principals', requireAuthAndGuardLimitedKeys, validateParam(appIdParamSchema, invalidAppIdHook), roleBindingsBillingGate, async (c) => {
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

    const principals = await listOrgAssignablePrincipals.run(pgClient, {
      orgId: appRow.ownerOrg,
    })

    cloudlog({
      requestId: c.get('requestId'),
      message: 'role_bindings_app_principals_fetch',
      appId,
      orgId: appRow.ownerOrg,
      count: principals.length,
    })

    return c.json(principals)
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
app.get('/:org_id', requireAuthAndGuardLimitedKeys, validateParam(orgIdParamSchema, invalidOrgIdHook), roleBindingsBillingGate, async (c) => {
  const { org_id: orgId } = c.req.valid('param')

  let pgClient
  try {
    pgClient = await getPgClient(c)
    const pgSession = getPgExecutor(pgClient)

    if (!(await checkPermission(c, 'org.read_members', { orgId }))) {
      return c.json({ error: 'Forbidden' }, 403)
    }

    // Retrieve all role bindings for the org with associated info
    const bindings = await listOrgRoleBindings.run(pgSession, { orgId })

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
app.post('/', requireAuthMfaAndGuardLimitedKeys, roleBindingsBillingGate, async (c) => {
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
    bundle_id: bodyBundleId,
    reason,
  } = bodyResult.data

  const bundle_id = bodyBundleId == null
    ? null
  : typeof bodyBundleId === 'number'
    ? bodyBundleId
    : Number(bodyBundleId)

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
      }))) {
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
        bundle_id: Number.isFinite(bundle_id) ? bundle_id : null,
        reason: reason ?? undefined,
      }, userId, 'jwt', userId, { callerApikey: getRequestApikeyString(c) })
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
      bundle_id: binding.bundle_id,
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
        bundle_id,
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
  validateParam(bindingIdParamSchema, invalidBindingIdHook),
  roleBindingsBillingGate,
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

        if (isPendingInvitationBinding(binding)) {
          return { ok: false as const, response: c.json({ error: 'Pending invitation roles are changed through the invitation, not the binding' }, 400) }
        }

        const roleResult = await loadAssignableRoleForBinding(c, txPgSession, binding, roleName)
        if (!roleResult.ok) {
          return roleResult
        }
        const role = roleResult.data

        // loadRoleBindingLockOrgId already returned 404 for a binding without org_id;
        // keep the same answer if the row changed before the lock.
        if (!binding.org_id) {
          return { ok: false as const, response: c.json({ error: 'Role binding not found' }, 404) }
        }

        const callerMaxRank = await getCallerMaxPriorityRank(txPgSession, 'jwt', auth.userId, binding.org_id)
        if (role.priority_rank > callerMaxRank) {
          return { ok: false as const, response: c.json({ error: 'Cannot assign a role with higher privileges than your own' }, 403) }
        }

        // The caller must already hold every permission the new role grants, for
        // every principal type, same rule as when the binding is created.
        const scopeResult = await validateScopedAppOwnership(
          txPgSession,
          binding.scope_type as ScopeType,
          binding.org_id,
          binding.app_id,
          binding.channel_id,
          binding.bundle_id,
        )
        if (!scopeResult.ok) {
          return { ok: false as const, response: c.json({ error: scopeResult.error }, scopeResult.status as ContentfulStatusCode) }
        }
        const holdsAllPermissions = await callerHoldsAllRolePermissions(txPgSession, auth.userId, role.id, {
          orgId: binding.org_id,
          publicAppId: scopeResult.data.publicAppId,
          channelId: scopeResult.data.legacyChannelId,
        }, getRequestApikeyString(c))
        if (!holdsAllPermissions) {
          return { ok: false as const, response: c.json({ error: 'Cannot assign a role whose permissions exceed your own' }, 403) }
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
app.delete('/:binding_id', requireAuthMfaAndGuardLimitedKeys, validateParam(bindingIdParamSchema, invalidBindingIdHook), roleBindingsBillingGate, async (c) => {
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
      const [targetRole] = await roleById(binding.role_id!).run(txPgSession)

      if (targetRole && targetRole.priority_rank > callerMaxRank) {
        return { ok: false as const, response: c.json({ error: 'Cannot delete a binding for a role with higher privileges than your own' }, 403) }
      }

      await deleteChannelPermissionOverridesForBinding(tx, binding)
      await deleteRoleBindingById.run(tx, { bindingId })

      if (binding.principal_type === 'user' && binding.scope_type === 'org' && binding.org_id) {
        await clearOrgUserRbacRole.run(tx, {
          userId: binding.principal_id,
          orgId: binding.org_id,
        })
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
