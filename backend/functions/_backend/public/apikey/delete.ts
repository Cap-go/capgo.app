import type { Database } from '../../utils/supabase.types.ts'
import { getErrorCode } from '../../utils/errors.ts'
import { BRES, honoFactory, quickError, simpleError } from '../../utils/hono.ts'
import { middlewareAuth } from '../../utils/hono_middleware.ts'
import { cloudlog } from '../../utils/logging.ts'
import { deleteOwnedApiKeyByIdentifier, ensureApiKeyCanManageTargetOrgIds, ensureApiKeyManagementAllowed, getApiKeyBindingOrgIds, isValidApiKeyIdFormat, requireApiKeyManagementAuth, requireJwtMfaForPrivilegedAction, selectOwnedApiKeyByIdentifier } from './scope.ts'

const app = honoFactory.createApp()

app.delete('/:id', middlewareAuth(), async (c) => {
  const auth = requireApiKeyManagementAuth(c, 'not_authorized', 'API key management requires authentication')
  const authApikey = c.get('apikey') as Database['public']['Tables']['apikeys']['Row'] | undefined

  if (auth.authType === 'jwt') {
    await requireJwtMfaForPrivilegedAction(c, auth)
  }

  await ensureApiKeyManagementAllowed(c, auth, authApikey, 'cannot_delete_apikey')

  const id = c.req.param('id')?.trim() ?? ''
  if (!id) {
    throw simpleError('api_key_id_required', 'API key ID is required')
  }

  // Validate id format to prevent PostgREST filter injection
  if (!isValidApiKeyIdFormat(id)) {
    throw simpleError('invalid_id_format', 'API key ID must be a valid UUID or number')
  }

  const { data: apikey, error: apikeyError } = await selectOwnedApiKeyByIdentifier(c, auth, id)
  if (apikeyError) {
    throw quickError(500, 'failed_to_delete_apikey', 'Failed to load API key', { supabaseError: apikeyError })
  }
  if (!apikey) {
    throw quickError(404, 'api_key_not_found', 'API key not found')
  }
  if (auth.authType === 'apikey' && authApikey?.id === apikey.id) {
    throw quickError(401, 'cannot_delete_apikey', 'API keys cannot delete themselves', { apikeyId: authApikey.id })
  }
  await ensureApiKeyCanManageTargetOrgIds(c, auth, authApikey, apikey.rbac_id ? await getApiKeyBindingOrgIds(c, apikey.rbac_id) : [], 'cannot_delete_apikey')

  const { deleted, error } = await deleteOwnedApiKeyByIdentifier(c, auth, id)

  // Deletion locks the key row before the orgs of its bindings, an update of the key the
  // other way round. When they wait for each other Postgres stops one: nothing was deleted.
  if (getErrorCode(error) === '40P01') {
    cloudlog({ requestId: c.get('requestId'), message: 'apikey_delete_deadlock', apikeyId: apikey.id, error })
    throw quickError(409, 'failed_to_delete_apikey', 'API key changed during the deletion, please retry', { apikeyId: apikey.id })
  }
  if (error) {
    throw quickError(500, 'failed_to_delete_apikey', 'Failed to delete API key', { supabaseError: error })
  }
  if (!deleted) {
    throw quickError(404, 'api_key_not_found', 'API key not found')
  }

  return c.json(BRES)
})

export default app
