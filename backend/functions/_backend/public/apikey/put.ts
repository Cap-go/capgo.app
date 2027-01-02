import type { Context } from 'hono'
import type { CreateBindingParams } from '../../private/role_bindings.ts'
import type { AuthInfo, MiddlewareKeyVariables } from '../../utils/hono.ts'
import type { PgClient } from '../../utils/pg.ts'
import type { RlsPrincipal } from '../../utils/pg_rls.ts'
import type { Database } from '../../utils/supabase.types.ts'
import type { ClientBindingInput } from './scope.ts'
import { createRoleBindingBatchCache, createRoleBindingForPrincipal, isApikeyExpiryWidened, lockRbacOrgs, prefetchRolesForBindings, roleBindingGrantKey } from '../../private/role_bindings.ts'
import { getErrorCode, getErrorStatus } from '../../utils/errors.ts'
import { honoFactory, parseBody, quickError, simpleError } from '../../utils/hono.ts'
import { middlewareAuth } from '../../utils/hono_middleware.ts'
import { cloudlog, cloudlogErr } from '../../utils/logging.ts'
import { closeClient, getPgExecutor, getPgClient, withPgTransaction } from '../../utils/pg.ts'
import { queryJsonOne, withRlsContext } from '../../utils/pg_rls.ts'
import { normalizePgUuid, requireOrgsBillingActive, withServicePg } from '../../utils/org_billing_gate.ts'
import { checkPermissionsBatch, checkPermissionsBatchPg, getRequestApikeyString } from '../../utils/rbac.ts'
import { where } from '../../utils/reylo_clauses.ts'
import { roleBindingsRef } from '../../utils/shared_queries/identity.generated.ts'
import { validateExpirationAgainstOrgPolicies, validateExpirationDate } from '../../utils/supabase.ts'
import { isStripeConfigured } from '../../utils/utils.ts'
import {
  deleteApikeyRoleBindings,
  getOwnedApikeyPublic,
  listApikeyBindingOrgIds,
  listApikeyCreatedOrgIds,
  listApikeyOrgCreateBootstrapOrgIds,
  listApikeyRoleBindingGrants,
  listAppsByUuids,
  lockOwnedApikeyForUpdate,
  regenerateHashedApikeyForUser,
  regeneratePlainApikey,
  updateOwnedApikeyFields,
} from '../app_queries.generated.ts'
import { lockRbacApikeyPrincipal } from '../queries.generated.ts'
import { assertExpirationMatchesOrgPoliciesPg } from './expiration_policies.ts'
import { apiKeyBindingsAllowOrgCreate, assertApiKeyCanKeepOrgCreateGrant, parseApiKeyGlobalPermissions, replaceApiKeyGlobalPermissions, validateApiKeyGlobalPermissionsForBindings } from './global_permissions.ts'
import { apiKeyManagerPrincipal, assertApiKeyManagerCanAssignBindings, assertApiKeyManagerCanRotateTarget, ensureApiKeyCanManageTargetOrgIds, ensureApiKeyManagementAllowed, isValidApiKeyIdFormat, requireApiKeyManagementAuth, requireJwtMfaForPrivilegedAction, sanitizeClientBindings, selectOwnedApiKeyByIdentifier } from './scope.ts'

const app = honoFactory.createApp()
type ApiKeyRow = Database['public']['Tables']['apikeys']['Row']
type ApiKeyUpdateData = Partial<Pick<Database['public']['Tables']['apikeys']['Update'], 'name' | 'expires_at'>>
type ApiKeyLookupRow = Pick<ApiKeyRow, 'id' | 'rbac_id' | 'expires_at' | 'key' | 'key_hash'>
type ApiKeyPublicSelectRow = Pick<ApiKeyRow, 'created_at' | 'expires_at' | 'id' | 'key_hash' | 'name' | 'rbac_id' | 'updated_at' | 'user_id'>
type ApiKeyPublicRow = Omit<ApiKeyPublicSelectRow, 'key_hash'> & { is_hashed_key: boolean }
const APIKEY_PUBLIC_COLUMNS = 'created_at, expires_at, id, key_hash, name, rbac_id, updated_at, user_id'

interface ApiKeyPut {
  id?: string | number
  name?: string
  expires_at?: string | null
  regenerate?: boolean
  bindings?: BindingInput[]
  global_permissions?: unknown
}

function toApiKeyPublicRow(apikey: ApiKeyPublicSelectRow): ApiKeyPublicRow {
  const { key_hash, ...publicApiKey } = apikey
  return {
    ...publicApiKey,
    is_hashed_key: key_hash !== null,
  }
}

type BindingInput = ClientBindingInput

function parseBindingsForUpdate(body: ApiKeyPut, requestId: string): BindingInput[] | undefined {
  if (body.bindings === undefined) {
    return undefined
  }

  if (!Array.isArray(body.bindings)) {
    throw simpleError('invalid_bindings', 'bindings must be an array', { requestId })
  }

  if (body.bindings.length === 0) {
    throw simpleError('bindings_required', 'API key bindings are required', { requestId })
  }

  return sanitizeClientBindings(body.bindings)
}

/**
 * 403 on the first org (in input order) where the caller lacks
 * org.update_user_roles. All orgs are checked with one batched statement.
 */
async function assertCanUpdateUserRolesInOrgs(
  c: Context<MiddlewareKeyVariables>,
  orgIds: string[],
  pg?: { pgSession: ReturnType<typeof getPgExecutor>, userId: string },
) {
  const checks = orgIds.map(orgId => ({ permission: 'org.update_user_roles' as const, scope: { orgId } }))
  const allowed = pg
    ? await checkPermissionsBatchPg(c, checks, pg.pgSession, pg.userId)
    : await checkPermissionsBatch(c, checks)
  const deniedOrgId = orgIds.find((_orgId, idx) => !allowed[idx])
  if (deniedOrgId !== undefined) {
    throw quickError(403, 'forbidden_binding', `Forbidden - Admin rights required for org ${deniedOrgId}`, { requestId: c.get('requestId'), orgId: deniedOrgId })
  }
}

interface ApikeyRenewalScope {
  /** Orgs of the key's current (unexpired) bindings. */
  currentBindingOrgIds: string[]
  /** Orgs whose org-create bootstrap binding is renewed with the key, expired ones included. */
  bootstrapOrgIds: string[]
  /** Orgs the key created, with or without a remaining binding. */
  createdOrgIds: string[]
}

/** Reads the orgs an update of this key acts on. Inside a write, call lockApikeyRenewalScope instead. */
async function loadApikeyRenewalScope(pg: Parameters<typeof listApikeyBindingOrgIds.run>[0], rbacId: string): Promise<ApikeyRenewalScope> {
  const bindingRows = await listApikeyBindingOrgIds.run(pg, { rbacIds: [rbacId] })
  const bootstrapRows = await listApikeyOrgCreateBootstrapOrgIds.run(pg, { apikeyRbacId: rbacId })
  const createdRows = await listApikeyCreatedOrgIds.run(pg, { apikeyRbacId: rbacId })
  return {
    currentBindingOrgIds: bindingRows.map(row => row.org_id).filter((orgId): orgId is string => Boolean(orgId)),
    bootstrapOrgIds: bootstrapRows.map(row => row.id),
    createdOrgIds: createdRows.map(row => row.id),
  }
}

/**
 * Locks the API-key principal, then reads its scope. Binding and org-create writes
 * take the same lock, so the scope cannot change until the transaction ends.
 * Lock order everywhere: API-key principal first, then orgs.
 */
async function lockApikeyRenewalScope(tx: Parameters<typeof lockRbacApikeyPrincipal.run>[0], rbacId: string): Promise<ApikeyRenewalScope> {
  await lockRbacApikeyPrincipal.run(tx, { rbacId })
  return await loadApikeyRenewalScope(tx, rbacId)
}

function uniqueOrgIds(...orgIdLists: string[][]): string[] {
  return [...new Set(orgIdLists.flat())]
}

async function replaceApiKeyBindings(
  c: Context<MiddlewareKeyVariables>,
  auth: AuthInfo,
  apikey: { id: number, rbac_id: string },
  currentBindingOrgIds: string[],
  bindings: BindingInput[],
  globalPermissions?: string[],
  updateData?: ApiKeyUpdateData,
) {
  if (auth.authType !== 'jwt' || !auth.userId) {
    throw quickError(403, 'not_authorized', 'Only user sessions can update API key bindings', { requestId: c.get('requestId') })
  }

  const requestedOrgIds = bindings.map(binding => binding.org_id)

  await assertApiKeyManagerCanAssignBindings(c, auth, bindings)

  // Intentionally stricter than POST /apikey: app admins (app.manage_apikeys)
  // may create app-scoped keys but not re-scope existing ones. Relaxing this
  // must re-run the escalation checks of assertCanManageApiKeyBindingsPg.
  await assertCanUpdateUserRolesInOrgs(c, uniqueOrgIds(currentBindingOrgIds, requestedOrgIds))

  let pgClient: Awaited<ReturnType<typeof getPgClient>> | undefined
  try {
    pgClient = await getPgClient(c)
    const pgSession = getPgExecutor(pgClient)
    if (globalPermissions !== undefined) {
      validateApiKeyGlobalPermissionsForBindings(globalPermissions, bindings, c.get('requestId'))
    }

    await pgSession.transaction(async (tx) => {
      const txPgSession = tx as unknown as ReturnType<typeof getPgExecutor>
      const scope = await lockApikeyRenewalScope(tx, apikey.rbac_id)
      const affectedOrgIds = uniqueOrgIds(
        scope.currentBindingOrgIds,
        updateData?.expires_at !== undefined ? scope.bootstrapOrgIds : [],
        requestedOrgIds,
      )
      await lockRbacOrgs(txPgSession, affectedOrgIds)

      await assertCanUpdateUserRolesInOrgs(c, affectedOrgIds, { pgSession: txPgSession, userId: auth.userId })

      const lockedApikey = await lockOwnedApikeyForUpdate.run(tx, { apikeyId: apikey.id, userId: auth.userId })
      if (!lockedApikey) {
        throw quickError(404, 'api_key_not_found_or_access_denied', 'API key not found or access denied', { requestId: c.get('requestId'), apikeyId: apikey.id })
      }

      const updateExpiresAt = updateData?.expires_at !== undefined
      const expiryWidened = isApikeyExpiryWidened(
        lockedApikey.expires_at,
        updateData?.expires_at,
        updateExpiresAt,
      )

      // Bindings the key already holds are not new grants: resending one unchanged
      // (for example with a shorter expiry) must not need the caller to hold its
      // permissions again. Extending or clearing key expiry widens access and still
      // requires containment. Load grants before updating expires_at.
      // Only non-expiring bindings count: the replacement re-creates a binding without
      // an expiry, so a time-limited one would be extended and must be rechecked.
      const heldGrants = await listApikeyRoleBindingGrants.run(tx, { apikeyRbacId: apikey.rbac_id })
      const unchangedGrantKeys = new Set(heldGrants.map(grant => roleBindingGrantKey(grant.role_name, grant.org_id, grant.app_id || null, grant.channel_id || null)))

      if (updateData && Object.keys(updateData).length > 0) {
        const updated = await updateOwnedApikeyFields.run(tx, {
          name: updateData.name ?? null,
          updateExpiresAt,
          expiresAt: updateData.expires_at ? new Date(updateData.expires_at).toISOString() : null,
          apikeyId: apikey.id,
          userId: auth.userId,
        })

        if (!updated) {
          throw quickError(500, 'failed_to_update_apikey', 'Failed to update API key', { requestId: c.get('requestId'), apikeyId: apikey.id })
        }
      }

      await deleteApikeyRoleBindings.run(tx, { apikeyRbacId: apikey.rbac_id })

      // Resolve every role once for the whole binding set.
      const batchCache = createRoleBindingBatchCache()
      await prefetchRolesForBindings(txPgSession, batchCache, bindings.map(binding => binding.role_name))

      for (const binding of bindings) {
        const bindingParams: CreateBindingParams = {
          principal_type: 'apikey',
          principal_id: apikey.rbac_id,
          role_name: binding.role_name,
          scope_type: binding.scope_type,
          org_id: binding.org_id,
          app_id: binding.app_id,
          channel_id: binding.channel_id,
          reason: binding.reason,
        }

        const result = await createRoleBindingForPrincipal(
          txPgSession,
          bindingParams,
          auth.userId,
          'jwt',
          auth.userId,
          {
            skipOrgLock: true,
            batchCache,
            callerApikey: getRequestApikeyString(c),
            unchangedGrantKeys,
            allowUnchangedGrantContainmentSkip: !expiryWidened,
          },
        )

        if (!result.ok) {
          cloudlogErr({
            requestId: c.get('requestId'),
            message: 'apikey_binding_update_failed',
            apikeyId: apikey.id,
            binding,
            error: result.error,
          })
          throw quickError(result.status, 'binding_failed', result.error, { requestId: c.get('requestId'), apikeyId: apikey.id })
        }
      }

      if (globalPermissions !== undefined) {
        await replaceApiKeyGlobalPermissions(tx, apikey.rbac_id, globalPermissions, auth.userId)
      }
      else if (!apiKeyBindingsAllowOrgCreate(bindings)) {
        // Legacy clients can omit global_permissions; keep stored grants aligned with the new bindings.
        await replaceApiKeyGlobalPermissions(tx, apikey.rbac_id, [], auth.userId)
      }
    })

    cloudlog({
      requestId: c.get('requestId'),
      message: 'apikey_bindings_replaced',
      apikeyId: apikey.id,
      bindingsCount: bindings.length,
    })
  }
  catch (error: unknown) {
    if (getErrorStatus(error)) {
      throw error
    }
    if (getErrorCode(error) === '23505') {
      throw quickError(409, 'duplicate_binding', 'API key already has a role in this family at this scope', { requestId: c.get('requestId'), apikeyId: apikey.id }, error)
    }
    cloudlogErr({
      requestId: c.get('requestId'),
      message: 'apikey_bindings_replace_unexpected_error',
      apikeyId: apikey.id,
      error,
    })
    throw quickError(500, 'binding_update_failed', 'Failed to update role bindings for the API key', { requestId: c.get('requestId'), apikeyId: apikey.id }, error)
  }
  finally {
    if (pgClient) {
      await closeClient(c, pgClient)
    }
  }
}

async function replaceApiKeyGlobalPermissionsForExistingBindings(
  c: Context<MiddlewareKeyVariables>,
  auth: AuthInfo,
  apikey: { id: number, rbac_id: string },
  currentBindingOrgIds: string[],
  globalPermissions: string[],
  updateData?: ApiKeyUpdateData,
) {
  if (auth.authType !== 'jwt' || !auth.userId) {
    throw quickError(403, 'not_authorized', 'Only user sessions can update API key permissions', { requestId: c.get('requestId') })
  }

  await assertCanUpdateUserRolesInOrgs(c, currentBindingOrgIds)

  let pgClient: Awaited<ReturnType<typeof getPgClient>> | undefined
  try {
    pgClient = await getPgClient(c)
    const pgSession = getPgExecutor(pgClient)

    await pgSession.transaction(async (tx) => {
      const txPgSession = tx as unknown as ReturnType<typeof getPgExecutor>
      const scope = await lockApikeyRenewalScope(tx, apikey.rbac_id)
      // A new expiry also renews bootstrap bindings, including the ones that already expired.
      const updatesExpiry = updateData?.expires_at !== undefined
      const affectedOrgIds = uniqueOrgIds(scope.currentBindingOrgIds, updatesExpiry ? scope.bootstrapOrgIds : [])
      await lockRbacOrgs(txPgSession, affectedOrgIds)

      await assertCanUpdateUserRolesInOrgs(c, affectedOrgIds, { pgSession: txPgSession, userId: auth.userId })
      if (updatesExpiry) {
        await assertExpirationMatchesOrgPoliciesPg(tx, affectedOrgIds, updateData.expires_at ?? null)
      }
      if (updateData && Object.keys(updateData).length > 0) {
        const updated = await updateOwnedApikeyFields.run(tx, {
          name: updateData.name ?? null,
          updateExpiresAt: updateData.expires_at !== undefined,
          expiresAt: updateData.expires_at ? new Date(updateData.expires_at).toISOString() : null,
          apikeyId: apikey.id,
          userId: auth.userId,
        })

        if (!updated) {
          throw quickError(500, 'failed_to_update_apikey', 'Failed to update API key', { requestId: c.get('requestId'), apikeyId: apikey.id })
        }
      }

      await assertApiKeyCanKeepOrgCreateGrant(tx, apikey.rbac_id, globalPermissions, c.get('requestId'))
      await replaceApiKeyGlobalPermissions(tx, apikey.rbac_id, globalPermissions, auth.userId)
    })

    cloudlog({
      requestId: c.get('requestId'),
      message: 'apikey_global_permissions_replaced',
      apikeyId: apikey.id,
      permissionsCount: globalPermissions.length,
    })
  }
  catch (error: unknown) {
    if (getErrorStatus(error)) {
      throw error
    }
    cloudlogErr({
      requestId: c.get('requestId'),
      message: 'apikey_global_permissions_replace_unexpected_error',
      apikeyId: apikey.id,
      error,
    })
    throw quickError(500, 'global_permission_update_failed', 'Failed to update API key permissions', { requestId: c.get('requestId'), apikeyId: apikey.id }, error)
  }
  finally {
    if (pgClient) {
      await closeClient(c, pgClient)
    }
  }
}

export const PUBLIC_SELECT_SQL = APIKEY_PUBLIC_COLUMNS.split(', ').map(column => `"${column}"`).join(', ')

async function selectPublicApiKey(c: Context<MiddlewareKeyVariables>, principal: RlsPrincipal, apikeyId: number, userId: string): Promise<{ data: ApiKeyPublicSelectRow | null, error: unknown }> {
  try {
    const row = await withRlsContext(c, principal, client =>
      getOwnedApikeyPublic.run(client, { apikeyId, userId }))
    return { data: row ? { ...row, id: Number(row.id) } : null, error: null }
  }
  catch (error) {
    return { data: null, error }
  }
}

async function runServiceQuery<T>(c: Context<MiddlewareKeyVariables>, run: (pgClient: PgClient) => Promise<T | null>): Promise<{ data: T | null, error: unknown }> {
  let pgClient: PgClient | undefined
  try {
    pgClient = await getPgClient(c)
    return { data: await run(pgClient), error: null }
  }
  catch (error) {
    return { data: null, error }
  }
  finally {
    if (pgClient)
      await closeClient(c, pgClient)
  }
}

function updateOwnedApiKey<T>(
  c: Context<MiddlewareKeyVariables>,
  apikeyId: number,
  userId: string,
  values: ApiKeyUpdateData,
) {
  const entries = Object.entries(values).filter(([, value]) => value !== undefined)
  const setSql = entries.map(([column], index) => `"${column}" = $${index + 3}`).join(', ')
  return runServiceQuery<T>(c, pgClient => queryJsonOne<T>(
    pgClient,
    `UPDATE public.apikeys SET ${setSql} WHERE id = $1 AND user_id = $2::uuid RETURNING ${PUBLIC_SELECT_SQL}`,
    [apikeyId, userId, ...entries.map(([, value]) => value)],
  ))
}

function regenerateHashedApiKey(c: Context<MiddlewareKeyVariables>, apikeyId: number, userId: string) {
  // In a transaction: Hyperdrive can answer a bare SELECT of a writing function
  // from its query cache without running it, returning an earlier key.
  return runServiceQuery<ApiKeyRow>(c, pgClient => withPgTransaction(pgClient, async (tx) => {
    const row = await regenerateHashedApikeyForUser.run(tx, { apikeyId, userId })
    if (row.id === null)
      return null
    return { ...row, id: Number(row.id) } as ApiKeyRow
  }))
}

async function handlePut(c: Context<MiddlewareKeyVariables>, idParam?: string) {
  const requestId = c.get('requestId')
  const auth = requireApiKeyManagementAuth(c, 'not_authorized', 'API key management requires authentication', { requestId })
  const authApikey = c.get('apikey') as Database['public']['Tables']['apikeys']['Row'] | undefined

  if (auth.authType === 'jwt') {
    await requireJwtMfaForPrivilegedAction(c, auth)
  }

  await ensureApiKeyManagementAllowed(c, auth, authApikey, 'cannot_update_apikey', { requestId })

  const body = await parseBody<ApiKeyPut>(c)
  const { id, name, expires_at, regenerate } = body
  const bindings = parseBindingsForUpdate(body, requestId)
  const hasBindingUpdates = bindings !== undefined
  const globalPermissions = parseApiKeyGlobalPermissions(body.global_permissions, requestId)
  const hasGlobalPermissionUpdates = globalPermissions !== undefined

  const resolvedId = typeof idParam === 'string' && idParam.length > 0 ? idParam : (id !== undefined ? String(id) : '')
  if (!resolvedId) {
    throw simpleError('api_key_id_required', 'API key ID is required', { requestId })
  }

  // Validate id format to prevent PostgREST filter injection
  if (!isValidApiKeyIdFormat(resolvedId)) {
    throw simpleError('invalid_id_format', 'API key ID must be a valid UUID or number', { requestId })
  }

  // Validate expiration date format (throws if invalid)
  validateExpirationDate(expires_at)

  if (name !== undefined && typeof name !== 'string') {
    throw simpleError('name_must_be_a_string', 'Name must be a string', { requestId })
  }

  const trimmedName = name?.trim()
  if (name !== undefined && !trimmedName) {
    throw simpleError('name_is_required', 'Name is required', { requestId })
  }

  if (regenerate !== undefined && typeof regenerate !== 'boolean') {
    throw simpleError('regenerate_must_be_boolean', 'regenerate must be a boolean', { requestId })
  }

  // Build update data from only explicitly-provided fields.
  // Note: empty arrays are meaningful and should clear the list.
  const updateData: ApiKeyUpdateData = {}
  if (trimmedName !== undefined) {
    updateData.name = trimmedName
  }
  // Handle expires_at: null means remove expiration, undefined means don't update.
  // Normalize non-null dates to ISO-8601 UTC for Reylo's strict timestamptz parameter check.
  if (expires_at !== undefined) {
    updateData.expires_at = expires_at === null ? null : new Date(expires_at).toISOString()
  }

  const hasUpdates = Object.keys(updateData).length > 0

  if (!hasUpdates && !regenerate && !hasBindingUpdates && !hasGlobalPermissionUpdates) {
    throw simpleError('no_valid_fields_provided_for_update', 'No valid fields provided for update. Provide name, expires_at, bindings, global_permissions, or regenerate.', { requestId })
  }

  // Check if the API key to update exists. JWT callers rely on RLS.
  const { data: existingApikey, error: fetchError } = await selectOwnedApiKeyByIdentifier<ApiKeyLookupRow>(c, auth, resolvedId, 'id, rbac_id, expires_at, key, key_hash')

  if (fetchError) {
    // Not found/inaccessible comes back as no data below; an error here is a DB failure
    throw quickError(500, 'api_key_not_found_or_access_denied', 'API key not found or access denied', { requestId, supabaseError: fetchError })
  }
  if (!existingApikey) {
    throw quickError(404, 'api_key_not_found_or_access_denied', 'API key not found or access denied', { requestId })
  }
  if (!existingApikey.rbac_id) {
    throw quickError(409, 'apikey_missing_rbac_bindings', 'API key is missing RBAC bindings and cannot be updated', { requestId, apikeyId: existingApikey.id })
  }
  if (auth.authType === 'apikey' && authApikey?.id === existingApikey.id) {
    throw quickError(401, 'cannot_update_apikey', 'API keys cannot update themselves', { requestId, apikeyId: authApikey.id })
  }
  if (auth.authType === 'apikey' && (hasBindingUpdates || hasGlobalPermissionUpdates)) {
    throw quickError(401, 'cannot_update_apikey', 'API keys cannot update API key permissions', { requestId, apikeyId: authApikey?.id })
  }

  // Validate expiration against org policies (only if expiration or scopes are changing)
  // This read only rejects early; writes that renew bindings read the scope again under the principal lock.
  const { currentBindingOrgIds, bootstrapOrgIds } = await withServicePg(c, pg => loadApikeyRenewalScope(pg, existingApikey.rbac_id))
  const renewalScopeOrgIds = uniqueOrgIds(currentBindingOrgIds, bootstrapOrgIds)
  await ensureApiKeyCanManageTargetOrgIds(c, auth, authApikey, renewalScopeOrgIds, 'cannot_update_apikey', { requestId })
  const touchesRenewalScope = expires_at !== undefined || regenerate
  if (auth.authType === 'jwt' && touchesRenewalScope) {
    await assertCanUpdateUserRolesInOrgs(c, bootstrapOrgIds)
  }
  // Paywall (no-op without Stripe). Never pass callerAuthorized for JWT callers here: they have
  // only proved API-key ownership, not current org/app access. Check live app-scoped bindings
  // alongside org targets so active app-only admins hit 402 without leaking billing state to
  // former members.
  if (isStripeConfigured(c)) {
    const requestedAppPairs = hasBindingUpdates
      ? bindings.flatMap((binding) => {
          if (binding.scope_type === 'org')
            return []
          const appUuid = normalizePgUuid(binding.app_id)
          const orgId = normalizePgUuid(binding.org_id)
          return appUuid && orgId ? [{ appUuid, orgId }] : []
        })
      : []
    const targetAppTargets = await withServicePg(c, async (pg) => {
      const bindingsRows = await roleBindingsRef.extend(
        where`${roleBindingsRef.$principal_type} = ${'apikey'}`,
        where`${roleBindingsRef.$principal_id} = ${existingApikey.rbac_id}`,
      ).run(pg)
      const nowMs = Date.now()
      const existingAppPairs = bindingsRows.flatMap((row) => {
        if (row.expires_at && new Date(row.expires_at).getTime() <= nowMs)
          return []
        const appUuid = normalizePgUuid(row.app_id)
        const orgId = normalizePgUuid(row.org_id)
        return appUuid && orgId ? [{ appUuid, orgId }] : []
      })
      const appPairs = [...existingAppPairs, ...requestedAppPairs]
      const appUuids = [...new Set(appPairs.map(pair => pair.appUuid))]
      if (appUuids.length === 0)
        return []
      const apps = await listAppsByUuids.run(pg, { appUuids })
      const appByUuidAndOrg = new Map(apps.flatMap((app) => {
        const appUuid = normalizePgUuid(app.id)
        const ownerOrg = normalizePgUuid(app.owner_org)
        return appUuid && ownerOrg && app.app_id
          ? [[`${appUuid}|${ownerOrg}`, { appId: app.app_id, orgId: ownerOrg }] as const]
          : []
      }))
      const seenAppIds = new Set<string>()
      const resolvedTargets: Array<{ appId: string, orgId: string }> = []
      for (const pair of appPairs) {
        const target = appByUuidAndOrg.get(`${pair.appUuid}|${pair.orgId}`)
        if (!target || seenAppIds.has(target.appId))
          continue
        seenAppIds.add(target.appId)
        resolvedTargets.push(target)
      }
      return resolvedTargets
    })
    const targetOrgIds = [...new Set((hasBindingUpdates
      ? [...currentBindingOrgIds, ...bindings.map(binding => binding.org_id)]
      : currentBindingOrgIds).map(id => normalizePgUuid(id) ?? id.trim()).filter(Boolean))]
    await requireOrgsBillingActive(
      c,
      targetOrgIds,
      auth.userId,
      targetAppTargets.length > 0 ? { appTargets: targetAppTargets } : undefined,
    )
  }
  if (regenerate) {
    await assertApiKeyManagerCanRotateTarget(c, auth, existingApikey.rbac_id)
  }

  if (expires_at !== undefined || hasBindingUpdates) {
    const orgsToValidate = hasBindingUpdates
      ? [...new Set(bindings.map(binding => binding.org_id))]
      : renewalScopeOrgIds
    const expiresAtForValidation = expires_at === undefined ? existingApikey.expires_at : expires_at
    await validateExpirationAgainstOrgPolicies(c, orgsToValidate, expiresAtForValidation, apiKeyManagerPrincipal(c, auth))
  }

  const isHashedKey = existingApikey.key_hash !== null

  let updatedApikey: ApiKeyPublicRow | null = null
  if (hasBindingUpdates) {
    await replaceApiKeyBindings(c, auth, {
      id: existingApikey.id,
      rbac_id: existingApikey.rbac_id,
    }, currentBindingOrgIds, bindings, globalPermissions, hasUpdates ? updateData : undefined)

    const { data: updatedData, error: fetchUpdatedError } = await selectPublicApiKey(c, apiKeyManagerPrincipal(c, auth), existingApikey.id, auth.userId)

    if (fetchUpdatedError || !updatedData) {
      throw quickError(500, 'failed_to_update_apikey', 'Failed to load updated API key', { requestId, supabaseError: fetchUpdatedError })
    }
    updatedApikey = toApiKeyPublicRow(updatedData as ApiKeyPublicSelectRow)
  }
  else if (hasGlobalPermissionUpdates) {
    await replaceApiKeyGlobalPermissionsForExistingBindings(c, auth, {
      id: existingApikey.id,
      rbac_id: existingApikey.rbac_id,
    }, currentBindingOrgIds, globalPermissions, hasUpdates ? updateData : undefined)

    const { data: updatedData, error: fetchUpdatedError } = await selectPublicApiKey(c, apiKeyManagerPrincipal(c, auth), existingApikey.id, auth.userId)

    if (fetchUpdatedError || !updatedData) {
      throw quickError(500, 'failed_to_update_apikey', 'Failed to load updated API key', { requestId, supabaseError: fetchUpdatedError })
    }
    updatedApikey = toApiKeyPublicRow(updatedData as ApiKeyPublicSelectRow)
  }
  else if (hasUpdates) {
    // Expiry updates fire bootstrap binding sync; lock the API-key principal before its orgs.
    let updatedData: ApiKeyPublicSelectRow | null = null
    let updateError: unknown = null
    if (expires_at !== undefined) {
      const txResult = await runServiceQuery(c, async (pgClient) => withPgTransaction(pgClient, async (tx) => {
        const txPgSession = tx as unknown as ReturnType<typeof getPgExecutor>
        const scope = await lockApikeyRenewalScope(tx, existingApikey.rbac_id)
        const lockedRenewalOrgIds = uniqueOrgIds(scope.currentBindingOrgIds, scope.bootstrapOrgIds)

        const lockedApikey = await lockOwnedApikeyForUpdate.run(tx, { apikeyId: existingApikey.id, userId: auth.userId! })
        if (!lockedApikey) {
          return false
        }

        await lockRbacOrgs(txPgSession, uniqueOrgIds(lockedRenewalOrgIds, scope.createdOrgIds))

        if (auth.authType === 'jwt') {
          await assertCanUpdateUserRolesInOrgs(c, scope.bootstrapOrgIds, { pgSession: txPgSession, userId: auth.userId! })
        }
        else {
          const checks = lockedRenewalOrgIds.map(orgId => ({ permission: 'org.manage_apikeys' as const, scope: { orgId } }))
          const allowed = await checkPermissionsBatchPg(c, checks, txPgSession, auth.userId!, getRequestApikeyString(c))
          if (lockedRenewalOrgIds.length === 0 || lockedRenewalOrgIds.some((_orgId, idx) => !allowed[idx])) {
            throw quickError(401, 'cannot_update_apikey', 'API key cannot manage this API key', { requestId, apikeyId: authApikey?.id ?? auth.apikey?.id })
          }
        }
        await assertExpirationMatchesOrgPoliciesPg(tx, lockedRenewalOrgIds, updateData.expires_at ?? null)

        const updated = await updateOwnedApikeyFields.run(tx, {
          name: updateData.name ?? null,
          updateExpiresAt: updateData.expires_at !== undefined,
          expiresAt: updateData.expires_at ? new Date(updateData.expires_at).toISOString() : null,
          apikeyId: existingApikey.id,
          userId: auth.userId!,
        })
        return Boolean(updated)
      }))
      if (txResult.error) {
        if (getErrorStatus(txResult.error))
          throw txResult.error
        updateError = txResult.error
      }
      else if (!txResult.data) {
        updateError = new Error('failed_to_update_apikey')
      }
      else {
        // Manager principal: API-key callers must not use authPrincipal (anon is denied SELECT on apikeys).
        const selected = await selectPublicApiKey(c, apiKeyManagerPrincipal(c, auth), existingApikey.id, auth.userId!)
        updatedData = selected.data
        updateError = selected.error
      }
    }
    else {
      const result = await updateOwnedApiKey<ApiKeyPublicSelectRow>(c, existingApikey.id, auth.userId!, updateData)
      updatedData = result.data
      updateError = result.error
    }

    if (updateError || !updatedData) {
      if (updateError && getErrorStatus(updateError))
        throw updateError
      throw quickError(500, 'failed_to_update_apikey', 'Failed to update API key', { requestId, supabaseError: updateError })
    }
    updatedApikey = toApiKeyPublicRow(updatedData as ApiKeyPublicSelectRow)
  }

  if (regenerate) {
    if (isHashedKey) {
      const { data: regeneratedApikey, error: regenerateError } = await regenerateHashedApiKey(c, existingApikey.id, auth.userId)
      if (regenerateError || !regeneratedApikey) {
        throw quickError(500, 'failed_to_update_apikey', 'Failed to regenerate API key', { requestId, supabaseError: regenerateError })
      }
      return c.json({ ...regeneratedApikey, is_hashed_key: true })
    }

    // Under PostgREST a placeholder key made `apikeys_force_server_key()` generate the new
    // key, but that trigger skips the postgres session user, so generate it the same way here.
    const { data: updatedData, error: updateError } = await runServiceQuery<ApiKeyRow>(c, async (pgClient) => {
      const row = await regeneratePlainApikey.run(pgClient, { apikeyId: existingApikey.id, userId: auth.userId })
      return row ? ({ ...row, id: Number(row.id) } as ApiKeyRow) : null
    })

    if (updateError || !updatedData) {
      throw quickError(500, 'failed_to_update_apikey', 'Failed to regenerate API key', { requestId, supabaseError: updateError })
    }
    return c.json({ ...updatedData, is_hashed_key: updatedData.key_hash !== null })
  }

  if (!updatedApikey) {
    throw quickError(500, 'failed_to_update_apikey', 'Failed to load updated API key', { requestId, apikeyId: existingApikey.id })
  }

  if (globalPermissions !== undefined) {
    return c.json({
      ...updatedApikey,
      global_permissions: globalPermissions,
    })
  }

  return c.json(updatedApikey)
}

app.put('/', middlewareAuth(), async c => handlePut(c))
app.put('/:id', middlewareAuth(), async c => handlePut(c, c.req.param('id')))

export default app
