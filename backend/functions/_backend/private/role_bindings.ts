import type { Context } from 'hono'
import type { ContentfulStatusCode } from 'hono/utils/http-status'
import type { MiddlewareKeyVariables } from '../utils/hono.ts'
import type { rolesFull } from '../utils/shared_queries/identity.generated.ts'
import type { RoleBindingRow } from './identity_queries.ts'
import { HTTPException } from 'hono/http-exception'
import { getErrorCode } from '../utils/errors.ts'
import { createHono, quickError, useCors } from '../utils/hono.ts'
import { middlewareAuth } from '../utils/hono_middleware.ts'
import { assertJwtMfaAssurance } from '../utils/jwt_mfa_assurance.ts'
import { cloudlog, cloudlogErr } from '../utils/logging.ts'
import { closeClient, getPgClient, getPgExecutor } from '../utils/pg.ts'
import { listActiveGroupRoleBindingScopes } from '../utils/queries.generated.ts'
import { callerHoldsAllRolePermissions, callerHoldsAllRolePermissionsBatch, checkPermission, checkPermissionPg, getRequestApikeyString, isStaleGroupBinding } from '../utils/rbac.ts'
import { lockRbacOrg, lockRbacOrgsPair } from '../utils/shared_queries/ops.generated.ts'
import { appVersionById } from '../utils/shared_queries/lookups.ts'
import type { OrgBillingTarget } from '../utils/org_billing_gate.ts'
import { orgBillingGate, peekJsonBody, withServicePg } from '../utils/org_billing_gate.ts'
import { version } from '../utils/version.ts'
import { isPendingInvitationBinding } from './pending_invitation_binding.ts'
import {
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
  getUserMaxPriorityRanksBatch,
  insertRoleBinding,
  insertRoleBindingsBatch,
  listAppChannelRoleBindings,
  listOrgAssignablePrincipals,
  listOrgRoleBindings,
  lockRoleBindingApp,
  updateRoleBindingRole as updateRoleBindingRoleQuery,
} from './auth_queries.generated.ts'
import {
  activeUserOrgRoleBinding,
  appByUuid,
  appByUuidInOrg,
  appsByUuids,
  channelByLegacyIdInApp,
  channelByRbacIdInApp,
  channelsByLegacyIds,
  channelsByRbacIds,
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
export async function roleBindingBillingTarget(c: Context<MiddlewareKeyVariables>): Promise<OrgBillingTarget[]> {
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
        if (c.req.method === 'DELETE' && binding.org_id && appRow && appRow.ownerOrg !== binding.org_id)
          return [{ orgId: binding.org_id }]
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

async function resolveAppInOrg(
  pgSession: ReturnType<typeof getPgExecutor>,
  normalizedAppUuid: string,
  orgId: string,
  batchCache?: RoleBindingBatchCache,
): Promise<{ id: string, publicAppId: string } | null> {
  const appCacheKey = `${normalizedAppUuid}|${orgId.toLowerCase()}`
  if (batchCache?.apps) {
    const cached = batchCache.apps.get(appCacheKey)
    if (cached !== undefined)
      return cached
    if (batchCache.prefetchedAppUuids?.has(normalizedAppUuid))
      return null
  }
  const [appRow] = await appByUuidInOrg(normalizedAppUuid, orgId).run(pgSession)
  const resolved = appRow?.id ? { id: appRow.id, publicAppId: appRow.app_id } : null
  if (resolved && batchCache?.apps)
    batchCache.apps.set(appCacheKey, resolved)
  return resolved
}

async function resolveChannelInApp(
  pgSession: ReturnType<typeof getPgExecutor>,
  channelId: string | number,
  publicAppId: string,
  orgId: string,
  batchCache?: RoleBindingBatchCache,
): Promise<{ rbacId: string, legacyId: number } | null> {
  const legacyChannelRowId = getLegacyChannelRowId(channelId)
  const normalizedOrgId = orgId.toLowerCase()
  if (legacyChannelRowId !== null) {
    const cacheKey = `${legacyChannelRowId}|${publicAppId}|${normalizedOrgId}`
    if (batchCache?.channelsByLegacyId) {
      const cached = batchCache.channelsByLegacyId.get(cacheKey)
      if (cached !== undefined)
        return cached
      if (batchCache.prefetchedLegacyChannelIds?.has(legacyChannelRowId))
        return null
    }
    const [channel] = await channelByLegacyIdInApp(legacyChannelRowId, publicAppId, orgId).run(pgSession)
    const resolved = channel ? { rbacId: channel.rbac_id, legacyId: Number(channel.id) } : null
    if (resolved && batchCache?.channelsByLegacyId)
      batchCache.channelsByLegacyId.set(cacheKey, resolved)
    return resolved
  }

  const normalizedChannelId = typeof channelId === 'string' ? channelId.trim() : `${channelId}`
  const lowerChannelId = normalizedChannelId.toLowerCase()
  const cacheKey = `${lowerChannelId}|${publicAppId}|${normalizedOrgId}`
  if (batchCache?.channelsByRbacId) {
    const cached = batchCache.channelsByRbacId.get(cacheKey)
    if (cached !== undefined)
      return cached
    if (batchCache.prefetchedChannelRbacIds?.has(lowerChannelId))
      return null
  }
  const [channel] = await channelByRbacIdInApp(normalizedChannelId, publicAppId, orgId).run(pgSession)
  const resolved = channel ? { rbacId: channel.rbac_id, legacyId: Number(channel.id) } : null
  if (resolved && batchCache?.channelsByRbacId)
    batchCache.channelsByRbacId.set(cacheKey, resolved)
  return resolved
}

async function validateScopedAppOwnership(
  pgSession: ReturnType<typeof getPgExecutor>,
  scopeType: RoleBindingBody['scope_type'],
  orgId: string,
  appId?: string | null,
  channelId?: RoleBindingBody['channel_id'],
  bundleId?: number | null,
  batchCache?: RoleBindingBatchCache,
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
    const app = await resolveAppInOrg(pgSession, normalizedAppUuid, orgId, batchCache)
    if (!app) {
      return { ok: false, status: 404, error: 'App not found in this org' }
    }
    const [version] = await appVersionById(app.publicAppId, bundleId).run(pgSession)
    if (!version || version.owner_org.toLowerCase() !== orgId.toLowerCase()) {
      return { ok: false, status: 404, error: 'Bundle not found in this org' }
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

  const app = await resolveAppInOrg(pgSession, normalizedAppUuid!, orgId, batchCache)

  if (!app) {
    return { ok: false, status: 404, error: 'App not found in this org' }
  }

  if (scopeType === 'channel') {
    if (!isSupportedChannelId(channelId)) {
      return { ok: false, status: 400, error: 'app_id and channel_id required for channel scope' }
    }

    const channel = await resolveChannelInApp(pgSession, channelId, app.publicAppId, orgId, batchCache)

    if (!channel) {
      return { ok: false, status: 404, error: 'Channel not found in this app/org' }
    }

    return {
      ok: true,
      data: {
        channelRbacId: channel.rbacId,
        publicAppId: app.publicAppId,
        legacyChannelId: channel.legacyId,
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
  batchCache?: RoleBindingBatchCache,
): Promise<ValidationResult<null>> {
  if (principalType === 'user') {
    return validateUserPrincipalAccess(pgSession, principalId, orgId)
  }

  if (principalType === 'group') {
    return validateGroupPrincipalAccess(pgSession, principalId, orgId)
  }

  if (principalType === 'apikey') {
    const cacheKey = `${principalId.toLowerCase()}|${orgId.toLowerCase()}`
    const cached = batchCache?.apiKeyPrincipalAccess?.get(cacheKey)
    if (cached !== undefined)
      return cached
    const result = await validateApiKeyPrincipalAccess(pgSession, principalId, orgId)
    batchCache?.apiKeyPrincipalAccess?.set(cacheKey, result)
    return result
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
 * Per-request lookups shared by createRoleBindingForPrincipal /
 * createRoleBindingsForPrincipalBatch calls that write a set of bindings in one
 * transaction (API key create / update).
 */
export interface RoleBindingBatchCache {
  roles: Map<string, RoleRecord | null>
  callerMaxRank: Map<string, number>
  apps?: Map<string, { id: string, publicAppId: string }>
  prefetchedAppUuids?: Set<string>
  channelsByLegacyId?: Map<string, { rbacId: string, legacyId: number }>
  prefetchedLegacyChannelIds?: Set<number>
  channelsByRbacId?: Map<string, { rbacId: string, legacyId: number }>
  prefetchedChannelRbacIds?: Set<string>
  apiKeyPrincipalAccess?: Map<string, ValidationResult<null>>
  callerRolePermissions?: Map<string, boolean>
}

export function createRoleBindingBatchCache(): RoleBindingBatchCache {
  return {
    roles: new Map(),
    callerMaxRank: new Map(),
    apps: new Map(),
    prefetchedAppUuids: new Set(),
    channelsByLegacyId: new Map(),
    prefetchedLegacyChannelIds: new Set(),
    channelsByRbacId: new Map(),
    prefetchedChannelRbacIds: new Set(),
    apiKeyPrincipalAccess: new Map(),
    callerRolePermissions: new Map(),
  }
}

function callerRolePermissionCacheKey(
  callerUserId: string,
  callerApikey: string | null,
  roleId: string,
  orgId: string,
  publicAppId: string | null,
  channelId: number | null,
): string {
  return [
    callerUserId.toLowerCase(),
    callerApikey ?? '',
    roleId.toLowerCase(),
    orgId.toLowerCase(),
    publicAppId ?? '',
    channelId == null ? '' : String(channelId),
  ].join('|')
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

/**
 * Batch-prefetch apps and channels referenced by a set of role bindings into
 * `cache`, using `= ANY($1)` queries instead of 1-2 queries per binding.
 * Only syntactically valid UUIDs / positive integer channel IDs are prefetched
 * so invalid inputs still fail in exact binding order during validation.
 */
export async function prefetchAppsAndChannelsForBindings(
  pgSession: ReturnType<typeof getPgExecutor>,
  cache: RoleBindingBatchCache,
  bindings: ReadonlyArray<Pick<CreateBindingParams, 'scope_type' | 'app_id' | 'channel_id'>>,
): Promise<void> {
  cache.apps ??= new Map()
  cache.prefetchedAppUuids ??= new Set()
  cache.channelsByLegacyId ??= new Map()
  cache.prefetchedLegacyChannelIds ??= new Set()
  cache.channelsByRbacId ??= new Map()
  cache.prefetchedChannelRbacIds ??= new Set()

  const missingAppUuids = [...new Set(
    bindings
      .filter(b => b.scope_type === 'app' || b.scope_type === 'channel' || b.scope_type === 'bundle')
      .map(b => b.app_id?.trim().toLowerCase() ?? '')
      .filter(id => CANONICAL_UUID.test(id) && !cache.prefetchedAppUuids!.has(id)),
  )]

  if (missingAppUuids.length > 0) {
    const appRows = await appsByUuids(missingAppUuids).run(pgSession)
    for (const uuid of missingAppUuids)
      cache.prefetchedAppUuids.add(uuid)
    for (const row of appRows) {
      if (row.id && row.owner_org) {
        cache.apps.set(`${row.id.toLowerCase()}|${row.owner_org.toLowerCase()}`, {
          id: row.id,
          publicAppId: row.app_id,
        })
      }
    }
  }

  const missingLegacyChannelIds = new Set<number>()
  const missingChannelRbacIds = new Set<string>()
  for (const binding of bindings) {
    if (binding.scope_type !== 'channel' || !isSupportedChannelId(binding.channel_id))
      continue
    const legacyId = getLegacyChannelRowId(binding.channel_id)
    if (legacyId !== null) {
      if (!cache.prefetchedLegacyChannelIds.has(legacyId))
        missingLegacyChannelIds.add(legacyId)
    }
    else if (typeof binding.channel_id === 'string') {
      const normalized = binding.channel_id.trim().toLowerCase()
      if (CANONICAL_UUID.test(normalized) && !cache.prefetchedChannelRbacIds.has(normalized))
        missingChannelRbacIds.add(normalized)
    }
  }

  if (missingLegacyChannelIds.size > 0) {
    const ids = [...missingLegacyChannelIds]
    const channelRows = await channelsByLegacyIds(ids).run(pgSession)
    for (const id of ids)
      cache.prefetchedLegacyChannelIds.add(id)
    for (const ch of channelRows) {
      if (ch.rbac_id && ch.app_id && ch.owner_org) {
        cache.channelsByLegacyId.set(`${Number(ch.id)}|${ch.app_id}|${ch.owner_org.toLowerCase()}`, {
          rbacId: ch.rbac_id,
          legacyId: Number(ch.id),
        })
      }
    }
  }

  if (missingChannelRbacIds.size > 0) {
    const rbacIds = [...missingChannelRbacIds]
    const channelRows = await channelsByRbacIds(rbacIds).run(pgSession)
    for (const rbacId of rbacIds)
      cache.prefetchedChannelRbacIds.add(rbacId)
    for (const ch of channelRows) {
      if (ch.rbac_id && ch.app_id && ch.owner_org) {
        cache.channelsByRbacId.set(`${ch.rbac_id.toLowerCase()}|${ch.app_id}|${ch.owner_org.toLowerCase()}`, {
          rbacId: ch.rbac_id,
          legacyId: Number(ch.id),
        })
      }
    }
  }
}

async function prefetchCallerMaxPriorityRanks(
  pgSession: ReturnType<typeof getPgExecutor>,
  cache: RoleBindingBatchCache,
  authType: 'jwt' | 'apikey',
  callerPrincipalId: string,
  orgIds: string[],
): Promise<void> {
  const missingOrgIds = [...new Set(orgIds)]
    .filter(orgId => CANONICAL_UUID.test(orgId) && !cache.callerMaxRank.has(`${authType}|${callerPrincipalId}|${orgId}`))
  if (missingOrgIds.length === 0)
    return

  if (authType === 'jwt' && missingOrgIds.length > 1) {
    const rows = await getUserMaxPriorityRanksBatch.run(pgSession, {
      principalId: callerPrincipalId,
      orgIds: missingOrgIds,
    })
    const rankByOrg = new Map<string, number>()
    for (const row of rows)
      rankByOrg.set(row.org_id.toLowerCase(), row.max_rank ?? 0)
    for (const orgId of missingOrgIds)
      cache.callerMaxRank.set(`${authType}|${callerPrincipalId}|${orgId}`, rankByOrg.get(orgId.toLowerCase()) ?? 0)
    return
  }

  for (const orgId of missingOrgIds) {
    const rank = await getCallerMaxPriorityRank(pgSession, authType, callerPrincipalId, orgId)
    cache.callerMaxRank.set(`${authType}|${callerPrincipalId}|${orgId}`, rank)
  }
}

async function prefetchCallerRolePermissionsForBindings(
  pgSession: ReturnType<typeof getPgExecutor>,
  cache: RoleBindingBatchCache,
  bindings: ReadonlyArray<CreateBindingParams>,
  callerPrincipalId: string,
  options?: CreateBindingOptions,
): Promise<void> {
  cache.callerRolePermissions ??= new Map()
  const callerApikey = options?.callerApikey ?? null
  const unchangedGrantAllowed = options?.allowUnchangedGrantContainmentSkip !== false

  const checks: Array<{
    cacheKey: string
    roleId: string
    scope: { orgId: string, publicAppId: string | null, channelId: number | null }
  }> = []
  const seenKeys = new Set<string>()

  for (const binding of bindings) {
    if (!CANONICAL_UUID.test(binding.org_id))
      continue
    const role = cache.roles.get(binding.role_name)
    if (!role || !role.is_assignable || role.scope_type !== binding.scope_type)
      continue
    if (!validateScope(binding.scope_type, binding.app_id, binding.channel_id, binding.bundle_id).ok)
      continue

    let publicAppId: string | null = null
    let normalizedChannelId: string | null = null
    let legacyChannelId: number | null = null

    if (binding.scope_type === 'app' || binding.scope_type === 'channel' || binding.scope_type === 'bundle') {
      const normalizedAppUuid = binding.app_id?.trim().toLowerCase() ?? ''
      const app = cache.apps?.get(`${normalizedAppUuid}|${binding.org_id.toLowerCase()}`)
      if (!app)
        continue
      publicAppId = app.publicAppId

      if (binding.scope_type === 'channel') {
        if (!isSupportedChannelId(binding.channel_id))
          continue
        const legacyId = getLegacyChannelRowId(binding.channel_id)
        const channel = legacyId !== null
          ? cache.channelsByLegacyId?.get(`${legacyId}|${publicAppId}|${binding.org_id.toLowerCase()}`)
          : typeof binding.channel_id === 'string'
            ? cache.channelsByRbacId?.get(`${binding.channel_id.trim().toLowerCase()}|${publicAppId}|${binding.org_id.toLowerCase()}`)
            : undefined
        if (!channel)
          continue
        normalizedChannelId = channel.rbacId
        legacyChannelId = channel.legacyId
      }
    }

    const isUnchangedGrant = unchangedGrantAllowed
      && options?.unchangedGrantKeys?.has(roleBindingGrantKey(binding.role_name, binding.org_id, binding.app_id, normalizedChannelId)) === true
    if (isUnchangedGrant)
      continue

    const cacheKey = callerRolePermissionCacheKey(
      callerPrincipalId,
      callerApikey,
      role.id,
      binding.org_id,
      publicAppId,
      legacyChannelId,
    )
    if (cache.callerRolePermissions.has(cacheKey) || seenKeys.has(cacheKey))
      continue
    seenKeys.add(cacheKey)
    checks.push({
      cacheKey,
      roleId: role.id,
      scope: {
        orgId: binding.org_id,
        publicAppId,
        channelId: legacyChannelId,
      },
    })
  }

  if (checks.length === 0)
    return

  const results = await callerHoldsAllRolePermissionsBatch(
    pgSession,
    callerPrincipalId,
    checks.map(check => ({ roleId: check.roleId, scope: check.scope })),
    callerApikey,
  )
  for (let index = 0; index < checks.length; index++)
    cache.callerRolePermissions.set(checks[index]!.cacheKey, results[index] === true)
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

interface PreparedRoleBindingInsert {
  principalType: PrincipalType
  principalId: string
  roleId: string
  scopeType: ScopeType
  orgId: string
  appId: string | null
  bundleId: number | null
  channelId: string | null
  reason: string | null
}

async function prepareRoleBindingForPrincipal(
  pgSession: ReturnType<typeof getPgExecutor>,
  params: CreateBindingParams,
  authType: 'jwt' | 'apikey',
  callerPrincipalId: string,
  options: CreateBindingOptions | undefined,
  assumeNoInterveningWrites: boolean,
): Promise<ValidationResult<PreparedRoleBindingInsert>> {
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
  // (it targets another principal than the caller, or no writes have run yet in a batch).
  const rankCacheable = !!batchCache && (assumeNoInterveningWrites || principal_id !== callerPrincipalId)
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
  const scopedAppValidation = await validateScopedAppOwnership(
    pgSession,
    scope_type,
    org_id,
    app_id,
    channel_id,
    bundle_id,
    batchCache,
  )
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
    const callerApikey = options?.callerApikey ?? null
    const permissionCacheable = !!batchCache?.callerRolePermissions && (assumeNoInterveningWrites || principal_id !== callerPrincipalId)
    const permCacheKey = callerRolePermissionCacheKey(
      callerPrincipalId,
      callerApikey,
      role.id,
      org_id,
      publicAppId,
      legacyChannelId,
    )
    let holdsAllPermissions = permissionCacheable
      ? batchCache.callerRolePermissions!.get(permCacheKey)
      : undefined
    if (holdsAllPermissions === undefined) {
      holdsAllPermissions = await callerHoldsAllRolePermissions(
        pgSession,
        callerPrincipalId,
        role.id,
        {
          orgId: org_id,
          publicAppId,
          channelId: legacyChannelId,
        },
        callerApikey,
      )
      if (permissionCacheable)
        batchCache.callerRolePermissions!.set(permCacheKey, holdsAllPermissions)
    }
    if (!holdsAllPermissions) {
      return { ok: false, status: 403, error: 'Cannot assign a role whose permissions exceed your own' }
    }
  }

  // 6. Principal existence & org-membership check
  if (!options?.skipPrincipalValidation) {
    const principalValidation = await validatePrincipalAccess(pgSession, principal_type, principal_id, org_id, batchCache)
    if (!principalValidation.ok) {
      return { ok: false, status: principalValidation.status, error: principalValidation.error }
    }
  }

  return {
    ok: true,
    data: {
      principalType: principal_type,
      principalId: principal_id,
      roleId: role.id,
      scopeType: scope_type,
      orgId: org_id,
      appId: app_id || null,
      bundleId: scope_type === 'bundle' ? (bundle_id ?? null) : null,
      channelId: normalizedChannelId,
      reason: reason || null,
    },
  }
}

export async function createRoleBindingForPrincipal(
  pgSession: ReturnType<typeof getPgExecutor>,
  params: CreateBindingParams,
  grantedBy: string,
  authType: 'jwt' | 'apikey',
  callerPrincipalId: string,
  options?: CreateBindingOptions,
): Promise<CreateBindingResult> {
  if (!options?.skipOrgLock) {
    await lockRbacOrgs(pgSession, [params.org_id])
  }

  const prepared = await prepareRoleBindingForPrincipal(
    pgSession,
    params,
    authType,
    callerPrincipalId,
    options,
    false,
  )
  if (!prepared.ok) {
    return prepared
  }

  // 7. Create the binding
  const binding = await insertRoleBinding.run(pgSession, {
    ...prepared.data,
    grantedBy,
  })

  return { ok: true, data: binding! }
}

export type CreateBindingsBatchResult = {
  ok: true
  data: RoleBindingRecord[]
} | {
  ok: false
  status: number
  error: string
  failedBinding: CreateBindingParams
}

/**
 * Validate and insert a batch of role bindings inside a single transaction,
 * prefetching roles, apps, channels, caller max ranks, and role-permission
 * containment checks in O(1) queries and inserting all validated bindings in a
 * single multi-row statement while preserving exact per-binding validation
 * order and first-error behavior.
 */
export async function createRoleBindingsForPrincipalBatch(
  pgSession: ReturnType<typeof getPgExecutor>,
  bindings: ReadonlyArray<CreateBindingParams>,
  grantedBy: string,
  authType: 'jwt' | 'apikey',
  callerPrincipalId: string,
  options?: CreateBindingOptions,
): Promise<CreateBindingsBatchResult> {
  if (bindings.length === 0) {
    return { ok: true, data: [] }
  }

  if (!options?.skipOrgLock) {
    await lockRbacOrgs(pgSession, bindings.map(binding => binding.org_id))
  }

  const batchCache = options?.batchCache ?? createRoleBindingBatchCache()
  const effectiveOptions: CreateBindingOptions = {
    ...options,
    skipOrgLock: true,
    batchCache,
  }

  await prefetchRolesForBindings(pgSession, batchCache, bindings.map(binding => binding.role_name))
  await prefetchAppsAndChannelsForBindings(pgSession, batchCache, bindings)
  await prefetchCallerMaxPriorityRanks(pgSession, batchCache, authType, callerPrincipalId, bindings.map(binding => binding.org_id))
  await prefetchCallerRolePermissionsForBindings(pgSession, batchCache, bindings, callerPrincipalId, effectiveOptions)

  const preparedRows: PreparedRoleBindingInsert[] = []
  for (const binding of bindings) {
    const prepared = await prepareRoleBindingForPrincipal(
      pgSession,
      binding,
      authType,
      callerPrincipalId,
      effectiveOptions,
      true,
    )
    if (!prepared.ok) {
      return {
        ok: false,
        status: prepared.status,
        error: prepared.error,
        failedBinding: binding,
      }
    }
    preparedRows.push(prepared.data)
  }

  const inserted = await insertRoleBindingsBatch.run(pgSession, {
    bindings: preparedRows.map(row => ({
      principal_type: row.principalType,
      principal_id: row.principalId,
      role_id: row.roleId,
      scope_type: row.scopeType,
      org_id: row.orgId,
      app_id: row.appId,
      bundle_id: row.bundleId,
      channel_id: row.channelId,
      granted_by: grantedBy,
      reason: row.reason,
    })),
  })

  if (bindings.some(binding => binding.principal_id === callerPrincipalId)) {
    batchCache.callerMaxRank.clear()
    batchCache.callerRolePermissions?.clear()
  }

  return { ok: true, data: inserted }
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
app.delete('/:binding_id', requireAuthMfaAndGuardLimitedKeys, validateParam(bindingIdParamSchema, invalidBindingIdHook), roleBindingsBillingGate, c =>
  removeRoleBinding(c, c.req.valid('param').binding_id, false))

// DELETE /private/role_bindings/:binding_id/stale - Remove a group role only while its scope is stale.
// A path rather than a query flag: a version without it answers 404 instead of deleting a live role.
app.delete('/:binding_id/stale', requireAuthMfaAndGuardLimitedKeys, validateParam(bindingIdParamSchema, invalidBindingIdHook), roleBindingsBillingGate, c =>
  removeRoleBinding(c, c.req.valid('param').binding_id, true))

async function removeRoleBinding(c: Context<MiddlewareKeyVariables>, bindingId: string, staleOnly: boolean) {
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

      // Serialize with transfer_app until both the scope check and delete commit.
      const app = binding.app_id ? await lockRoleBindingApp.run(tx, { appId: binding.app_id }) : null
      if (staleOnly) {
        const scopes = binding.principal_type === 'group' && binding.org_id
          ? await listActiveGroupRoleBindingScopes.run(tx, {
              groupId: binding.principal_id,
              orgId: binding.org_id,
              callerUserId: auth.userId,
              callerApikey: getRequestApikeyString(c),
            })
          : []
        if (!scopes.some(scope => scope.id === bindingId.toLowerCase() && isStaleGroupBinding(scope)))
          throw quickError(409, 'role_binding_not_stale', 'Binding is no longer stale')
      }

      // A former owner can remove its binding, but cannot change the new owner's overrides.
      if (!binding.app_id || app?.owner_org === binding.org_id)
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
    if (error instanceof HTTPException)
      throw error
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
}
