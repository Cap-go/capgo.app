import type { Context } from 'hono'
import type { AuthInfo, MiddlewareKeyVariables } from '../../utils/hono.ts'
import type { getPgExecutor } from '../../utils/pg.ts'
import type { RlsPrincipal } from '../../utils/pg_rls.ts'
import type { Database } from '../../utils/supabase.types.ts'
import { quickError } from '../../utils/hono.ts'
import { assertJwtMfaAssurance } from '../../utils/jwt_mfa_assurance.ts'
import { closeClient, getPgClient } from '../../utils/pg.ts'
import { applyRlsContext, authPrincipal, queryJson, servicePrincipal, withRlsContext } from '../../utils/pg_rls.ts'
import { checkPermission, checkPermissionsBatch, checkPermissionsBatchPg } from '../../utils/rbac.ts'
import {
  deleteOwnedApikeyById,
  deleteOwnedApikeyByKey,
  getOwnedApikeyPrincipalById,
  getOwnedApikeyPrincipalByKey,
  listApikeyBindingOrgIds,
  listApikeyOrgCreateBootstrapOrgIds,
  listApikeyOrgRoleBindings,
} from '../app_queries.generated.ts'
import { lockRbacApikeyPrincipal } from '../queries.generated.ts'

type ApiKeyRow = Database['public']['Tables']['apikeys']['Row']
type ApiKeyManagementOrgMap = Map<string, string[]>

export function requireApiKeyManagementAuth(
  c: Context<MiddlewareKeyVariables>,
  errorCode: string,
  message: string,
  moreInfo: Record<string, unknown> = {},
): AuthInfo {
  const auth = c.get('auth') as AuthInfo | undefined
  if (!auth?.userId) {
    throw quickError(401, errorCode, message, moreInfo)
  }

  return auth
}

export async function requireJwtMfaForPrivilegedAction(
  c: Context<MiddlewareKeyVariables>,
  auth: AuthInfo,
): Promise<void> {
  await assertJwtMfaAssurance(c, auth)
}

export function isValidApiKeyIdFormat(id: string): boolean {
  const uuidRegex = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
  const numericRegex = /^\d+$/
  const legacyKeyRegex = /^[\w.:-]{8,256}$/
  return uuidRegex.test(id) || numericRegex.test(id) || legacyKeyRegex.test(id)
}

function isNumericApiKeyId(id: string): boolean {
  return /^\d+$/.test(id)
}

async function loadApiKeyBindingOrgIdsForRbacIds(
  c: Context<MiddlewareKeyVariables>,
  rbacIds: string[],
): Promise<ApiKeyManagementOrgMap> {
  const uniqueRbacIds = [...new Set(rbacIds.filter(Boolean))]
  const orgIdsByRbacId: ApiKeyManagementOrgMap = new Map(uniqueRbacIds.map(rbacId => [rbacId, []]))
  if (uniqueRbacIds.length === 0) {
    return orgIdsByRbacId
  }

  let pgClient: Awaited<ReturnType<typeof getPgClient>> | undefined
  try {
    pgClient = await getPgClient(c)
    const rows = await listApikeyBindingOrgIds.run(pgClient, { rbacIds: uniqueRbacIds })

    for (const row of rows) {
      if (!row.org_id)
        continue
      const orgIds = orgIdsByRbacId.get(row.principal_id) ?? []
      orgIds.push(row.org_id)
      orgIdsByRbacId.set(row.principal_id, orgIds)
    }

    return orgIdsByRbacId
  }
  finally {
    if (pgClient) {
      await closeClient(c, pgClient)
    }
  }
}

async function getApiKeyManageableOrgIds(
  c: Context<MiddlewareKeyVariables>,
  authApikey: ApiKeyRow | undefined,
): Promise<Set<string>> {
  if (!authApikey?.rbac_id) {
    return new Set()
  }

  const callerOrgIds = (await loadApiKeyBindingOrgIdsForRbacIds(c, [authApikey.rbac_id])).get(authApikey.rbac_id) ?? []
  // One pooled client and one batched statement for every bound org.
  const allowed = await checkPermissionsBatch(c, callerOrgIds.map(orgId => ({
    permission: 'org.manage_apikeys' as const,
    scope: { orgId },
  })))
  return new Set(callerOrgIds.filter((_orgId, idx) => allowed[idx]))
}

function assertTargetOrgIdsAreManageable(
  manageableOrgIds: Set<string>,
  targetOrgIds: string[],
) {
  return targetOrgIds.length > 0 && targetOrgIds.every(orgId => manageableOrgIds.has(orgId))
}

export interface ClientBindingInput {
  role_name: string
  scope_type: 'org' | 'app' | 'channel'
  org_id: string
  app_id?: string | null
  channel_id?: string | number | null
  reason?: string
}

function parseOptionalAppId(value: unknown): string | null {
  if (value === undefined || value === null)
    return null
  if (typeof value !== 'string')
    throw quickError(400, 'invalid_bindings', 'app_id must be a string when provided')
  const trimmed = value.trim()
  return trimmed || null
}

function parseOptionalChannelId(value: unknown): string | number | null {
  if (value === undefined || value === null)
    return null
  if (typeof value !== 'string' && typeof value !== 'number')
    throw quickError(400, 'invalid_bindings', 'channel_id must be a string or number when provided')
  return value
}

/**
 * Maximum bindings per API key create/update request. Each binding runs several
 * sequential queries inside a transaction that holds org advisory locks, so an
 * unbounded array would hold those locks for an unbounded time.
 */
export const MAX_API_KEY_BINDINGS = 100

export function sanitizeClientBindings(bindings: unknown[]): ClientBindingInput[] {
  if (bindings.length > MAX_API_KEY_BINDINGS) {
    throw quickError(400, 'too_many_bindings', `An API key accepts at most ${MAX_API_KEY_BINDINGS} bindings per request`, {
      max: MAX_API_KEY_BINDINGS,
      received: bindings.length,
    })
  }
  return bindings.map((binding) => {
    if (!binding || typeof binding !== 'object') {
      throw quickError(400, 'invalid_bindings', 'Each binding must be an object')
    }
    const value = binding as Record<string, unknown>
    const role_name = typeof value.role_name === 'string' ? value.role_name.trim() : ''
    const scope_type = typeof value.scope_type === 'string' ? value.scope_type.trim() : value.scope_type
    const org_id = typeof value.org_id === 'string' ? value.org_id.trim() : ''
    if (!role_name) {
      throw quickError(400, 'invalid_bindings', 'Each binding must have a role_name')
    }
    if (scope_type !== 'org' && scope_type !== 'app' && scope_type !== 'channel') {
      throw quickError(400, 'invalid_bindings', 'Each binding must have a valid scope_type (org, app, channel)')
    }
    if (!org_id) {
      throw quickError(400, 'invalid_bindings', 'Each binding must have an org_id')
    }
    return {
      role_name,
      scope_type,
      org_id,
      app_id: parseOptionalAppId(value.app_id),
      channel_id: parseOptionalChannelId(value.channel_id),
      reason: typeof value.reason === 'string' ? value.reason : undefined,
    }
  })
}

const APIKEY_MANAGER_DENIED_ASSIGNABLE_ROLES = new Set([
  'org_super_admin',
  'org_admin',
  'app_admin',
  'app_preview',
  'channel_admin',
])

export async function assertApiKeyManagerCanAssignBindings(
  c: Parameters<typeof checkPermission>[0],
  auth: AuthInfo,
  bindings: Array<{ role_name: string, org_id: string }>,
  pgSession?: ReturnType<typeof getPgExecutor>,
) {
  // API-key managers use JWT sessions to create keys. Determine whether the
  // caller can assign sensitive roles from RBAC permissions, not auth type.
  const apikeyString = auth.apikey?.key ?? c.get('capgkey') ?? null
  const orgIds = [...new Set(bindings.map(binding => binding.org_id))]
  const checks = orgIds.map(orgId => ({ permission: 'org.update_user_roles' as const, scope: { orgId } }))
  const canUpdateUserRolesByOrg = pgSession
    ? await checkPermissionsBatchPg(c, checks, pgSession, auth.userId, apikeyString)
    : await checkPermissionsBatch(c, checks)
  for (const [orgIdx, orgId] of orgIds.entries()) {
    if (canUpdateUserRolesByOrg[orgIdx]) {
      continue
    }

    for (const binding of bindings) {
      if (binding.org_id !== orgId) {
        continue
      }
      if (APIKEY_MANAGER_DENIED_ASSIGNABLE_ROLES.has(binding.role_name)) {
        throw quickError(403, 'forbidden_binding', `Forbidden - API key managers cannot assign the ${binding.role_name} role`)
      }
    }
  }
}

async function loadApiKeyOrgRoleBindings(
  c: Context<MiddlewareKeyVariables>,
  apikeyRbacId: string,
): Promise<Array<{ role_name: string, org_id: string }>> {
  let pgClient: Awaited<ReturnType<typeof getPgClient>> | undefined
  try {
    pgClient = await getPgClient(c)
    const rows = await listApikeyOrgRoleBindings.run(pgClient, { apikeyRbacId })
    return rows.filter((row): row is { role_name: string, org_id: string } => row.org_id !== null)
  }
  finally {
    if (pgClient) {
      await closeClient(c, pgClient)
    }
  }
}

export async function assertApiKeyManagerCanRotateTarget(
  c: Context<MiddlewareKeyVariables>,
  auth: AuthInfo,
  targetRbacId: string,
) {
  const bindings = await loadApiKeyOrgRoleBindings(c, targetRbacId)
  const bootstrapOrgIds = await getApiKeyOrgCreateBootstrapOrgIds(c, targetRbacId)
  const bindingOrgIds = new Set(bindings.map(binding => binding.org_id))
  const mergedBindings = [
    ...bindings,
    ...bootstrapOrgIds
      .filter(orgId => !bindingOrgIds.has(orgId))
      .map(orgId => ({ role_name: 'org_super_admin', org_id: orgId })),
  ]
  await assertApiKeyManagerCanAssignBindings(c, auth, mergedBindings)
}

export async function ensureApiKeyManagementAllowed(
  c: Context<MiddlewareKeyVariables>,
  auth: AuthInfo,
  authApikey: ApiKeyRow | undefined,
  errorCode: string,
  moreInfo: Record<string, unknown> = {},
) {
  if (auth.authType === 'jwt') {
    return
  }

  const manageableOrgIds = await getApiKeyManageableOrgIds(c, authApikey)
  if (manageableOrgIds.size === 0) {
    throw quickError(401, errorCode, 'API key management requires RBAC org role management permission', { ...moreInfo, apikeyId: authApikey?.id ?? auth.apikey?.id })
  }
}

export async function getApiKeyBindingOrgIds(
  c: Context<MiddlewareKeyVariables>,
  apikeyRbacId: string,
): Promise<string[]> {
  return (await loadApiKeyBindingOrgIdsForRbacIds(c, [apikeyRbacId])).get(apikeyRbacId) ?? []
}

export async function getApiKeyOrgCreateBootstrapOrgIds(
  c: Context<MiddlewareKeyVariables>,
  apikeyRbacId: string,
  pgClient?: Awaited<ReturnType<typeof getPgClient>>,
): Promise<string[]> {
  const ownedClient = pgClient === undefined
  let client = pgClient
  try {
    if (!client) {
      client = await getPgClient(c)
    }
    const rows = await listApikeyOrgCreateBootstrapOrgIds.run(client, { apikeyRbacId })
    return rows.map(row => row.id)
  }
  finally {
    if (ownedClient && client) {
      await closeClient(c, client)
    }
  }
}

export async function ensureApiKeyCanManageTargetOrgIds(
  c: Context<MiddlewareKeyVariables>,
  auth: AuthInfo,
  authApikey: ApiKeyRow | undefined,
  targetOrgIds: string[],
  errorCode: string,
  moreInfo: Record<string, unknown> = {},
) {
  if (auth.authType === 'jwt') {
    return
  }

  const manageableOrgIds = await getApiKeyManageableOrgIds(c, authApikey)
  if (!assertTargetOrgIdsAreManageable(manageableOrgIds, targetOrgIds)) {
    throw quickError(401, errorCode, 'API key cannot manage this API key', { ...moreInfo, apikeyId: authApikey?.id ?? auth.apikey?.id })
  }
}
export async function filterApiKeysManageableByAuth<T extends Pick<ApiKeyRow, 'rbac_id'>>(
  c: Context<MiddlewareKeyVariables>,
  auth: AuthInfo,
  authApikey: ApiKeyRow | undefined,
  apikeys: T[],
): Promise<T[]> {
  if (auth.authType === 'jwt') {
    return apikeys
  }

  const manageableOrgIds = await getApiKeyManageableOrgIds(c, authApikey)
  if (manageableOrgIds.size === 0) {
    return []
  }

  const apikeyRbacIds = apikeys.map(apikey => apikey.rbac_id).filter((rbacId): rbacId is string => !!rbacId)
  const orgIdsByRbacId = await loadApiKeyBindingOrgIdsForRbacIds(c, apikeyRbacIds)
  return apikeys.filter((apikey) => {
    if (!apikey.rbac_id) {
      return false
    }
    return assertTargetOrgIdsAreManageable(manageableOrgIds, orgIdsByRbacId.get(apikey.rbac_id) ?? [])
  })
}

export function apiKeyManagerPrincipal(c: Context<MiddlewareKeyVariables>, auth: AuthInfo): RlsPrincipal {
  return auth.authType === 'apikey' ? servicePrincipal : authPrincipal(c, auth)
}

// Column lists are code constants; still reject anything that is not a plain identifier.
function apiKeySelectColumns(columns: string) {
  if (columns.trim() === '*')
    return '*'
  return columns.split(',').map((column) => {
    const name = column.trim()
    if (!/^[a-z_]+$/.test(name))
      throw new Error(`Invalid apikeys column: ${name}`)
    return `"${name}"`
  }).join(', ')
}

function ownedApiKeyFilter(id: string): { column: string, value: number | string } {
  return isNumericApiKeyId(id) ? { column: 'id', value: Number(id) } : { column: 'key', value: id }
}

export async function selectOwnedApiKeyByIdentifier<T = ApiKeyRow>(
  c: Context<MiddlewareKeyVariables>,
  auth: AuthInfo,
  id: string,
  columns = '*',
): Promise<{ data: T | null, error: unknown }> {
  const filter = ownedApiKeyFilter(id)
  try {
    // LIMIT 2 keeps PostgREST .single(): anything but exactly one row is "not found".
    const rows = await withRlsContext(c, apiKeyManagerPrincipal(c, auth), client => queryJson<T>(
      client,
      `SELECT ${apiKeySelectColumns(columns)} FROM public.apikeys WHERE user_id = $1::uuid AND ${filter.column} = $2 LIMIT 2`,
      [auth.userId, filter.value],
    ))
    return { data: rows.length === 1 ? rows[0] : null, error: null }
  }
  catch (error) {
    return { data: null, error }
  }
}

/**
 * Deleting a key also deletes its bindings, which takes the API-key principal lock.
 * Resolve the principal without locking the row, lock it, then delete the row only if
 * it still matches: the same order as PUT /apikey.
 */
export async function deleteOwnedApiKeyByIdentifier(c: Context<MiddlewareKeyVariables>, auth: AuthInfo, id: string): Promise<{ deleted: boolean, error: unknown }> {
  try {
    const principal = apiKeyManagerPrincipal(c, auth)
    // Client roles cannot take the principal lock, so the caller's context starts after it.
    const deleted = await withRlsContext(c, servicePrincipal, async (client) => {
      const target = isNumericApiKeyId(id)
        ? await getOwnedApikeyPrincipalById.run(client, { userId: auth.userId, id: Number(id) })
        : await getOwnedApikeyPrincipalByKey.run(client, { userId: auth.userId, key: id })
      if (!target)
        return false
      const rbacId = target.rbac_id
      await lockRbacApikeyPrincipal.run(client, { rbacId })
      await applyRlsContext(client, principal)
      const row = isNumericApiKeyId(id)
        ? await deleteOwnedApikeyById.run(client, { userId: auth.userId, id: Number(id), rbacId })
        : await deleteOwnedApikeyByKey.run(client, { userId: auth.userId, key: id, rbacId })
      return row !== null
    })
    return { deleted, error: null }
  }
  catch (error) {
    return { deleted: false, error }
  }
}
