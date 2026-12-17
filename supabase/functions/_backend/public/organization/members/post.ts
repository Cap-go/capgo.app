import type { Context } from 'hono'
import type { MiddlewareKeyVariables } from '../../../utils/hono.ts'
import type { PgQueryClient } from '../../../utils/pg.ts'
import type { Database } from '../../../utils/supabase.types.ts'
import { HTTPException } from 'hono/http-exception'
import { z } from 'zod'
import { BRES, quickError, simpleError } from '../../../utils/hono.ts'
import { cloudlog } from '../../../utils/logging.ts'
import { beginWriteTransaction, checkoutPgClient, closeClient, getPgClient, releasePgClient } from '../../../utils/pg.ts'
import { setRequestApikeyHeader } from '../../../utils/pg_rls.ts'
import { callerHoldsOrgInviteRolePermissions, checkPermission } from '../../../utils/rbac.ts'
import { safeParseSchema } from '../../../utils/schema_validation.ts'
import { callInviteUserToOrgRbac } from '../../queries.generated.ts'

const rbacInviteRoles = ['org_member', 'org_billing_admin', 'org_admin', 'org_super_admin'] as const

type RbacInviteRole = (typeof rbacInviteRoles)[number]

const inviteRoleAliases: Record<string, RbacInviteRole> = {
  read: 'org_member',
  upload: 'org_member',
  write: 'org_member',
  admin: 'org_admin',
  super_admin: 'org_super_admin',
  invite_read: 'org_member',
  invite_upload: 'org_member',
  invite_write: 'org_member',
  invite_admin: 'org_admin',
  invite_super_admin: 'org_super_admin',
}

const allowedInviteRoles = [...rbacInviteRoles, ...Object.keys(inviteRoleAliases)]
const allowedInviteRoleSet = new Set<string>(allowedInviteRoles)
const rbacInviteRoleSet = new Set<string>(rbacInviteRoles)
export const inviteTypeSchema = z.enum(allowedInviteRoles as [string, ...string[]])

const inviteBodySchema = z.object({
  orgId: z.string().trim().uuid(),
  email: z.string().trim().toLowerCase().pipe(z.email()),
  invite_type: z.string().trim().pipe(inviteTypeSchema),
})

export function normalizeInviteRole(inviteType: string): RbacInviteRole | null {
  if (!allowedInviteRoleSet.has(inviteType))
    return null

  if (rbacInviteRoleSet.has(inviteType))
    return inviteType as RbacInviteRole

  return inviteRoleAliases[inviteType]
}

const ROLE_PERMISSIONS_REFUSAL = 'Cannot assign a role whose permissions exceed your own'

// invite_user_to_org_rbac raises 42501 with this message when the API key or the
// recorded sponsor lacks a permission of the invited role. Other 42501 errors
// (missing grants) are not refusals of the role and keep the generic path.
export function isRolePermissionsRefusal(error: unknown): boolean {
  let current = error
  let hasCode = false
  let hasMessage = false
  for (let depth = 0; depth < 4 && typeof current === 'object' && current !== null; depth += 1) {
    const record = current as { cause?: unknown, code?: unknown, message?: unknown }
    if (record.code === '42501')
      hasCode = true
    if (typeof record.message === 'string' && record.message.includes(ROLE_PERMISSIONS_REFUSAL))
      hasMessage = true
    current = record.cause
  }
  return hasCode && hasMessage
}

export async function post(c: Context<MiddlewareKeyVariables>, bodyRaw: unknown, _apikey: Database['public']['Tables']['apikeys']['Row']) {
  const bodyParsed = safeParseSchema(inviteBodySchema, bodyRaw)
  if (!bodyParsed.success) {
    throw simpleError('invalid_body', 'Invalid body', { error: bodyParsed.error })
  }
  const body = bodyParsed.data

  // Auth context is already set by middlewareKey
  if (!(await checkPermission(c, 'org.invite_user', { orgId: body.orgId }))) {
    throw simpleError('cannot_access_organization', 'You can\'t access this organization', { orgId: body.orgId })
  }

  const effectiveApikey = _apikey?.key ?? c.get('capgkey')
  if (!effectiveApikey) {
    throw simpleError('not_authorized', 'Not authorized')
  }

  const rbacRoleName = normalizeInviteRole(body.invite_type)

  if (!rbacRoleName)
    throw simpleError('invalid_body', 'Invalid invite type', { invite_type: body.invite_type })

  if (!(await callerHoldsOrgInviteRolePermissions(c, body.orgId, rbacRoleName)))
    throw quickError(403, 'cannot_assign_role_permissions', 'Cannot assign a role whose permissions exceed your own', { orgId: body.orgId })

  // API-key PostgREST clients run as anon, so this checked endpoint calls
  // invite_user_to_org_rbac via Postgres (not service-role Supabase SDK) after
  // revoking anon execute. Mirrors organization/post.ts: BEGIN before
  // set_config(..., true) so capgkey survives until the RPC runs.
  const pgPool = await getPgClient(c)
  let dbClient: PgQueryClient | null = null
  let transactionStarted = false
  try {
    dbClient = await checkoutPgClient(pgPool)
    await beginWriteTransaction(dbClient)
    transactionStarted = true
    await setRequestApikeyHeader(dbClient, effectiveApikey)
    const result = await callInviteUserToOrgRbac.run(dbClient, {
      email: body.email,
      orgId: body.orgId,
      roleName: rbacRoleName,
    })
    const data = result.invite_user_to_org_rbac
    if (!data || data !== 'OK') {
      throw simpleError('error_inviting_user_to_organization', 'Error inviting user to organization', { data })
    }
    await dbClient.query('COMMIT')
    transactionStarted = false
  }
  catch (error) {
    if (dbClient && transactionStarted) {
      await dbClient.query('ROLLBACK').catch(() => {})
    }
    if (error instanceof HTTPException)
      throw error
    if (isRolePermissionsRefusal(error))
      throw quickError(403, 'cannot_assign_role_permissions', ROLE_PERMISSIONS_REFUSAL, { orgId: body.orgId })
    throw simpleError('error_inviting_user_to_organization', 'Error inviting user to organization', { error })
  }
  finally {
    releasePgClient(pgPool, dbClient)
    await closeClient(c, pgPool)
  }

  cloudlog({ requestId: c.get('requestId'), message: 'User invited to organization', data: { email: body.email, org_id: body.orgId } })
  return c.json(BRES)
}
