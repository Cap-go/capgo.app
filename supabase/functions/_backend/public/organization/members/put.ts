import type { Context } from 'hono'
import type { MiddlewareKeyVariables } from '../../../utils/hono.ts'
import { HTTPException } from 'hono/http-exception'
import { z } from 'zod'
import { getCallerMaxPriorityRank, isLastSuperAdminDemotionError, lockRbacOrgs, updateRoleBindingRole } from '../../../private/role_bindings.ts'
import { isPendingInvitationBinding } from '../../../private/pending_invitation_binding.ts'
import { BRES, quickError, simpleError } from '../../../utils/hono.ts'
import { cloudlog } from '../../../utils/logging.ts'
import { closeClient, getPgExecutor, getPgClient } from '../../../utils/pg.ts'
import { callerHoldsAllRolePermissions, checkPermission, checkPermissionPg, getRequestApikeyString } from '../../../utils/rbac.ts'
import { limit, where } from '../../../utils/reylo_clauses.ts'
import { safeParseSchema } from '../../../utils/schema_validation.ts'
import { usersRef } from '../../../utils/shared_queries/identity.generated.ts'
import { orgBillingById } from '../../../utils/shared_queries/lookups.ts'
import {
  getOrgRoleByName,
  getUserOrgRoleBinding,
} from '../../queries.generated.ts'
import { inviteTypeSchema, normalizeInviteRole } from './post.ts'

const updateRoleBodySchema = z.object({
  orgId: z.string().uuid(),
  email: z.email(),
  role: inviteTypeSchema,
})

type PgSession = ReturnType<typeof getPgExecutor>

/**
 * Change the org-level role of an existing member (same action as "edit role" in Settings > Members).
 * Requires org.update_user_roles. The caller can never assign or modify a role ranked above its own,
 * cannot change its own role, and cannot change the organization owner's role.
 */
export async function updateMemberRole(c: Context<MiddlewareKeyVariables>, bodyRaw: unknown) {
  const bodyParsed = safeParseSchema(updateRoleBodySchema, bodyRaw)
  if (!bodyParsed.success)
    throw simpleError('invalid_body', 'Invalid body', { error: bodyParsed.error })
  const body = bodyParsed.data
  const roleName = normalizeInviteRole(body.role)
  if (!roleName)
    throw simpleError('invalid_role', 'Invalid role', { role: body.role })

  const auth = c.get('auth')
  if (!auth?.userId)
    throw simpleError('cannot_access_organization', 'You can\'t access this organization', { orgId: body.orgId })

  // Target lookup stays behind role-management permission to avoid user enumeration.
  if (!(await checkPermission(c, 'org.update_user_roles', { orgId: body.orgId })))
    throw simpleError('cannot_access_organization', 'You can\'t access this organization', { orgId: body.orgId })

  let pgClient: Awaited<ReturnType<typeof getPgClient>> | undefined
  let targetUserId: string
  try {
    pgClient = await getPgClient(c)
    const pgSession = getPgExecutor(pgClient)

    // single(): a missing or ambiguous email is not found.
    const targetUsers = await usersRef.extend(where`${usersRef.$email} = ${body.email}`, limit(2)).run(pgSession)
    if (targetUsers.length !== 1)
      throw quickError(404, 'user_not_found', 'User not found')
    targetUserId = targetUsers[0].id
    if (targetUserId === auth.userId)
      throw simpleError('cannot_change_own_role', 'You cannot change your own role')

    const [org] = await orgBillingById(body.orgId).run(pgSession)
    if (!org)
      throw quickError(404, 'organization_not_found', 'Organization not found', { orgId: body.orgId })
    if (org.created_by === targetUserId)
      throw simpleError('cannot_change_owner_role', 'The organization owner role cannot be changed', { orgId: body.orgId })

    const apikeyString = auth.apikey?.key ?? c.get('capgkey') ?? null
    const callerPrincipalId = auth.authType === 'apikey' ? auth.apikey?.rbac_id : auth.userId
    if (!callerPrincipalId)
      throw simpleError('cannot_access_organization', 'You can\'t access this organization', { orgId: body.orgId })

    await pgSession.transaction(async (tx) => {
      const txPgSession = tx as unknown as PgSession
      await lockRbacOrgs(txPgSession, [body.orgId])

      // Recheck under the RBAC org lock, not the request-level snapshot.
      if (!(await checkPermissionPg(c, 'org.update_user_roles', { orgId: body.orgId }, txPgSession, auth.userId, apikeyString)))
        throw simpleError('cannot_access_organization', 'You can\'t access this organization', { orgId: body.orgId })

      const role = await getOrgRoleByName.run(tx, { roleName })
      if (!role || !role.is_assignable)
        throw simpleError('invalid_role', 'Role is not assignable', { role: roleName })

      const binding = await getUserOrgRoleBinding.run(tx, { targetUserId, orgId: body.orgId })
      if (!binding)
        throw quickError(404, 'organization_member_not_found', 'User is not a member of this organization', { orgId: body.orgId })
      // Same rule as PATCH /private/role_bindings: invite roles change through the invitation.
      if (isPendingInvitationBinding(binding))
        throw quickError(400, 'pending_invitation', 'Pending invitation roles are changed through the invitation update', { orgId: body.orgId })

      const callerMaxRank = await getCallerMaxPriorityRank(txPgSession, auth.authType, callerPrincipalId, body.orgId)
      if (role.priority_rank > callerMaxRank)
        throw quickError(403, 'cannot_assign_higher_role', 'Cannot assign a role with higher privileges than your own', { orgId: body.orgId })

      // API key callers are checked through the key's own bindings.
      if (!(await callerHoldsAllRolePermissions(txPgSession, auth.userId, role.id, { orgId: body.orgId }, getRequestApikeyString(c))))
        throw quickError(403, 'cannot_assign_role_permissions', 'Cannot assign a role whose permissions exceed your own', { orgId: body.orgId })

      // Only updates when the member's current role is not ranked above the caller.
      const updated = await updateRoleBindingRole(txPgSession, binding.id, binding, role.id, callerMaxRank)
      if (!updated)
        throw quickError(403, 'cannot_modify_higher_role', 'Cannot modify a member with a role higher than your own', { orgId: body.orgId })
    })
  }
  catch (error) {
    if (error instanceof HTTPException)
      throw error
    if (isLastSuperAdminDemotionError(error))
      throw simpleError('CANNOT_REMOVE_LAST_SUPER_ADMIN', 'Cannot demote the last super admin of the organization', { orgId: body.orgId })
    throw quickError(500, 'cannot_update_member_role', 'Cannot update member role', { error: error instanceof Error ? error.message : String(error) }, error)
  }
  finally {
    if (pgClient)
      await closeClient(c, pgClient)
  }

  cloudlog({ requestId: c.get('requestId'), message: 'Organization member role updated', data: { user_id: targetUserId, org_id: body.orgId, role: roleName } })
  return c.json(BRES)
}
