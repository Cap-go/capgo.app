import type { PostgresClient } from 'reylo'
import { quickError, simpleError } from '../../utils/hono.ts'
import {
  checkApikeyOrgCreateCapability,
  deleteApikeyGlobalPermissions,
  upsertApikeyOrgCreatePermission,
} from '../app_queries.generated.ts'

export const APIKEY_GLOBAL_PERMISSION_ORG_CREATE = 'org.create'

const SUPPORTED_APIKEY_GLOBAL_PERMISSIONS = new Set([
  APIKEY_GLOBAL_PERMISSION_ORG_CREATE,
])

const ORG_CREATE_ROLE_NAMES = new Set([
  'org_super_admin',
  'org_admin',
])

interface ApiKeyGlobalPermissionBinding {
  role_name: string
  scope_type: string
}

type QueryExecutor = PostgresClient

export function parseApiKeyGlobalPermissions(value: unknown, requestId?: string): string[] | undefined {
  if (value === undefined) {
    return undefined
  }

  if (!Array.isArray(value)) {
    throw simpleError('invalid_global_permissions', 'global_permissions must be an array', { requestId })
  }

  const permissions = [...new Set(value)]
  for (const permission of permissions) {
    if (typeof permission !== 'string' || !SUPPORTED_APIKEY_GLOBAL_PERMISSIONS.has(permission)) {
      throw simpleError('invalid_global_permissions', 'Unsupported API key global permission', { requestId, permission })
    }
  }

  return permissions
}

export function apiKeyBindingsAllowOrgCreate(bindings: ApiKeyGlobalPermissionBinding[]) {
  return bindings.some(binding =>
    binding.scope_type === 'org' && ORG_CREATE_ROLE_NAMES.has(binding.role_name),
  )
}

export function validateApiKeyGlobalPermissionsForBindings(
  permissions: string[],
  bindings: ApiKeyGlobalPermissionBinding[],
  requestId?: string,
) {
  if (!permissions.includes(APIKEY_GLOBAL_PERMISSION_ORG_CREATE)) {
    return
  }

  if (!apiKeyBindingsAllowOrgCreate(bindings)) {
    throw quickError(400, 'invalid_global_permissions', 'org.create requires an org-scoped admin API key binding', { requestId })
  }
}

export async function replaceApiKeyGlobalPermissions(
  db: QueryExecutor,
  apikeyRbacId: string,
  permissions: string[],
  grantedBy: string,
) {
  await deleteApikeyGlobalPermissions.run(db, { apikeyRbacId })

  if (!permissions.includes(APIKEY_GLOBAL_PERMISSION_ORG_CREATE)) {
    return
  }

  await upsertApikeyOrgCreatePermission.run(db, { apikeyRbacId, grantedBy })
}

export async function assertApiKeyCanKeepOrgCreateGrant(
  db: QueryExecutor,
  apikeyRbacId: string,
  permissions: string[],
  requestId?: string,
) {
  if (!permissions.includes(APIKEY_GLOBAL_PERMISSION_ORG_CREATE)) {
    return
  }

  const result = await checkApikeyOrgCreateCapability.run(db, { apikeyRbacId })
  if (result.allowed !== true) {
    throw quickError(400, 'invalid_global_permissions', 'org.create requires an org-scoped admin API key binding', { requestId })
  }
}

export function attachApiKeyGlobalPermissions<T extends { rbac_id: string | null }>(
  apikeys: T[],
  permissionRows: Array<{ apikey_rbac_id: string, permission_key: string }>,
) {
  const permissionsByRbacId = new Map<string, string[]>()

  for (const permission of permissionRows) {
    const existing = permissionsByRbacId.get(permission.apikey_rbac_id) ?? []
    existing.push(permission.permission_key)
    permissionsByRbacId.set(permission.apikey_rbac_id, existing)
  }

  return apikeys.map(apikey => ({
    ...apikey,
    global_permissions: apikey.rbac_id ? permissionsByRbacId.get(apikey.rbac_id) ?? [] : [],
  }))
}
