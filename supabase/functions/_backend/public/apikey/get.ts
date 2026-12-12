import type { ReyloRows } from '../../reylo.generated.ts'
import type { Context } from 'hono'
import type { MiddlewareKeyVariables } from '../../utils/hono.ts'
import type { Database } from '../../utils/supabase.types.ts'
import { honoFactory, quickError, simpleError } from '../../utils/hono.ts'
import { middlewareAuth } from '../../utils/hono_middleware.ts'
import { closeClient, getPgClient } from '../../utils/pg.ts'
import { queryJson, withRlsContext } from '../../utils/pg_rls.ts'
import { attachApiKeyGlobalPermissions } from './global_permissions.ts'
import { apiKeyManagerPrincipal, ensureApiKeyCanManageTargetOrgIds, ensureApiKeyManagementAllowed, filterApiKeysManageableByAuth, getApiKeyBindingOrgIds, isValidApiKeyIdFormat, requireApiKeyManagementAuth, selectOwnedApiKeyByIdentifier } from './scope.ts'

type ApiKeyRow = Database['public']['Tables']['apikeys']['Row']
type ApiKeyPublicSelectRow = Pick<ApiKeyRow, 'created_at' | 'expires_at' | 'id' | 'key_hash' | 'name' | 'rbac_id' | 'updated_at' | 'user_id'>
type ApiKeyPublicRow = Omit<ApiKeyPublicSelectRow, 'key_hash'> & { is_hashed_key: boolean }

const app = honoFactory.createApp()
const APIKEY_PUBLIC_COLUMNS = 'created_at, expires_at, id, key_hash, name, rbac_id, updated_at, user_id'

function toApiKeyPublicRow(apikey: ApiKeyPublicSelectRow): ApiKeyPublicRow {
  const { key_hash, ...publicApiKey } = apikey
  return {
    ...publicApiKey,
    is_hashed_key: key_hash !== null,
  }
}

async function withGlobalPermissions<T extends { rbac_id: string | null }>(
  c: Context<MiddlewareKeyVariables>,
  apikeys: T[],
) {
  const rbacIds = apikeys.map(key => key.rbac_id).filter((rbacId): rbacId is string => !!rbacId)
  if (rbacIds.length === 0) {
    return attachApiKeyGlobalPermissions(apikeys, [])
  }

  let pgClient
  try {
    pgClient = await getPgClient(c)
    const { rows } = await pgClient.query<ReyloRows['withGlobalPermissions']>(
      `SELECT apikey_rbac_id::text, permission_key
       FROM public.apikey_global_permissions
       WHERE apikey_rbac_id = ANY($1::uuid[])`,
      [rbacIds],
    )
    return attachApiKeyGlobalPermissions(apikeys, rows)
  }
  finally {
    if (pgClient) {
      await closeClient(c, pgClient)
    }
  }
}

app.get('/', middlewareAuth(), async (c) => {
  const auth = requireApiKeyManagementAuth(c, 'not_authorized', 'API key management requires authentication')
  const apikey = c.get('apikey') as ApiKeyRow | undefined

  await ensureApiKeyManagementAllowed(c, auth, apikey, 'cannot_list_apikeys')

  let apikeys: ApiKeyPublicSelectRow[]
  try {
    // LIMIT keeps the PostgREST max_rows cap the old query had
    apikeys = await withRlsContext(c, apiKeyManagerPrincipal(c, auth), client => queryJson<ReyloRows['json.apikey_get']>(
      client,
      'SELECT created_at, expires_at, id, key_hash, name, rbac_id, updated_at, user_id FROM public.apikeys WHERE user_id = $1::uuid LIMIT 1000',
      [auth.userId],
    ))
  }
  catch (error) {
    throw quickError(500, 'failed_to_list_apikeys', 'Failed to list API keys', { supabaseError: error })
  }

  const publicApiKeys = apikeys.map(toApiKeyPublicRow)
  const manageableApiKeys = await filterApiKeysManageableByAuth(c, auth, apikey, publicApiKeys)
  return c.json(await withGlobalPermissions(c, manageableApiKeys))
})

app.get('/:id', middlewareAuth(), async (c) => {
  const auth = requireApiKeyManagementAuth(c, 'not_authorized', 'API key management requires authentication')
  const authApikey = c.get('apikey') as ApiKeyRow | undefined

  await ensureApiKeyManagementAllowed(c, auth, authApikey, 'cannot_get_apikey')

  const id = c.req.param('id')?.trim() ?? ''
  if (!id) {
    throw simpleError('api_key_id_required', 'API key ID is required')
  }

  // Validate id format to prevent PostgREST filter injection while keeping legacy plain-key lookup working.
  if (!isValidApiKeyIdFormat(id)) {
    throw simpleError('invalid_id_format', 'API key ID must be a numeric ID, UUID key, or legacy key token')
  }

  const { data: fetchedApikey, error } = await selectOwnedApiKeyByIdentifier<ApiKeyPublicSelectRow>(c, auth, id, APIKEY_PUBLIC_COLUMNS)
  if (error) {
    throw quickError(500, 'failed_to_get_apikey', 'Failed to get API key', { supabaseError: error })
  }
  if (!fetchedApikey) {
    throw quickError(404, 'failed_to_get_apikey', 'Failed to get API key')
  }
  await ensureApiKeyCanManageTargetOrgIds(c, auth, authApikey, fetchedApikey.rbac_id ? await getApiKeyBindingOrgIds(c, fetchedApikey.rbac_id) : [], 'cannot_get_apikey')
  const [apikeyWithPermissions] = await withGlobalPermissions(c, [toApiKeyPublicRow(fetchedApikey)])
  return c.json(apikeyWithPermissions)
})

export default app
