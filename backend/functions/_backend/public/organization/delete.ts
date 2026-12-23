import type { Context } from 'hono'
import type { MiddlewareKeyVariables } from '../../utils/hono.ts'
import type { Database } from '../../utils/supabase.types.ts'
import { BRES, quickError, simpleError } from '../../utils/hono.ts'
import { apikeyPrincipal, withRlsContext } from '../../utils/pg_rls.ts'
import { checkPermission } from '../../utils/rbac.ts'
import { deleteOrgById } from '../queries.generated.ts'

const ORG_ID_UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

interface DeleteOrganizationParams {
  orgId?: unknown
}

export async function deleteOrg(c: Context<MiddlewareKeyVariables>, body: DeleteOrganizationParams | null | undefined, apikey: Database['public']['Tables']['apikeys']['Row']): Promise<Response> {
  const rawOrgId = typeof body?.orgId === 'string' ? body.orgId.trim() : ''

  if (!rawOrgId) {
    throw simpleError('missing_org_id', 'Missing orgId')
  }

  if (!ORG_ID_UUID_REGEX.test(rawOrgId)) {
    throw simpleError('invalid_org_id', 'Invalid orgId', { org_id: rawOrgId })
  }

  const orgId = rawOrgId

  // Check if user has right to delete the organization (requires super_admin equivalent)
  // Auth context is already set by middlewareKey
  if (!(await checkPermission(c, 'org.delete', { orgId }))) {
    throw quickError(403, 'invalid_org_id', 'You can\'t delete this organization', { org_id: orgId })
  }

  const principal = apikeyPrincipal(c, apikey.key)
  let deletedOrg: { id: string } | null = null
  try {
    deletedOrg = await withRlsContext(c, principal, client => deleteOrgById.run(client, { orgId }))
  }
  catch (error) {
    throw simpleError('cannot_delete_organization', 'Cannot delete organization', { error })
  }

  if (!deletedOrg) {
    throw quickError(403, 'invalid_org_id', 'You can\'t delete this organization', { org_id: orgId })
  }

  return c.json(BRES)
}
