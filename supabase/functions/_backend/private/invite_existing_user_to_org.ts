import type { Context } from 'hono'
import type { MiddlewareKeyVariables } from '../utils/hono.ts'
import type { orgsRef } from '../utils/shared_queries/billing.generated.ts'
import type { usersRef } from '../utils/shared_queries/identity.generated.ts'
import { z } from 'zod'
import { BRES, createHono, parseBody, quickError, useCors } from '../utils/hono.ts'
import { middlewareAuth } from '../utils/hono_jwt.ts'
import { cloudlog } from '../utils/logging.ts'
import { closeClient, getPgClient, withPgTransaction } from '../utils/pg.ts'
import { canCallerAssignOrgRole, checkPermission } from '../utils/rbac.ts'
import { safeParseSchema } from '../utils/schema_validation.ts'
import { findUserByEmail } from '../utils/shared_queries/lookups.ts'
import { version } from '../utils/version.ts'
import {
  findOrgUserInviteMembership,
  queueOrgInvitationEmail,
} from './auth_queries.generated.ts'
import { orgById } from './identity_queries.ts'
import { orgBillingGate } from '../utils/org_billing_gate.ts'

const inviteExistingUserSchema = z.object({
  email: z.email(),
  org_id: z.string().min(1),
})
const INVITE_RESEND_COOLDOWN_MINUTES = 5

type AppContext = Context<MiddlewareKeyVariables>

export const app = createHono('', version)

app.use('/', useCors)

function maskEmail(email: string) {
  const [localPart, domain = ''] = email.trim().toLowerCase().split('@')
  if (!localPart)
    return `***@${domain}`
  return `${localPart[0]}***@${domain}`
}

export function getInviteResendRequiredPermission(
  roleName: string | null | undefined,
  canInviteUser: boolean,
  canUpdateUserRoles: boolean,
) {
  if (!roleName?.trim())
    return null
  if (roleName === 'org_super_admin')
    return canUpdateUserRoles ? null : 'org.update_user_roles'
  return canInviteUser ? null : 'org.invite_user'
}

async function validateRequest(c: AppContext, rawBody: unknown) {
  const validationResult = safeParseSchema(inviteExistingUserSchema, rawBody)
  if (!validationResult.success)
    return quickError(400, 'invalid_request', 'Invalid request', { errors: validationResult.error.message })

  const body = validationResult.data
  // Check org-scoped permissions before fetching org details so this endpoint
  // does not become an organization-existence oracle for arbitrary ids.
  const canInviteUser = await checkPermission(c, 'org.invite_user', { orgId: body.org_id })
  const canUpdateUserRoles = await checkPermission(c, 'org.update_user_roles', { orgId: body.org_id })

  if (!canInviteUser && !canUpdateUserRoles) {
    return quickError(403, 'not_authorized', 'Not authorized', {
      requiredPermission: 'org.invite_user',
      orgId: body.org_id,
    })
  }

  return { body, canInviteUser, canUpdateUserRoles }
}

// Paywall (no-op without Stripe).
app.post('/', middlewareAuth, orgBillingGate({ fields: { orgKeys: ['org_id', 'orgId'], appKeys: [] } }), async (c) => {
  const requestId = c.get('requestId')
  const rawBody = await parseBody<unknown>(c)
  const validation = await validateRequest(c, rawBody)

  const { body, canInviteUser, canUpdateUserRoles } = validation
  const authContext = c.get('auth')
  const inviterId = authContext?.userId
  if (!inviterId) {
    cloudlog({ requestId, context: 'invite_existing_user_to_org unauthorized_inviter' })
    return quickError(401, 'not_authorized', 'Not authorized')
  }

  cloudlog({
    requestId,
    context: 'invite_existing_user_to_org validated body',
    inviterId,
    canUpdateUserRoles,
    body: {
      email: maskEmail(body.email),
      org_id: body.org_id,
    },
  })

  const pgPool = await getPgClient(c)
  try {
    cloudlog({ requestId, context: 'invite_existing_user_to_org fetch organization', orgId: body.org_id })
    let org: orgsRef.Row | null
    try {
      org = (await orgById(body.org_id).run(pgPool))[0] ?? null
    }
    catch (orgError) {
      return quickError(500, 'failed_to_invite_user', 'Failed to fetch organization', { error: (orgError as Error).message })
    }

    if (!org) {
      return quickError(404, 'organization_not_found', 'Organization not found')
    }

    cloudlog({
      requestId,
      context: 'invite_existing_user_to_org fetch invited user',
      orgId: body.org_id,
      invitedEmail: maskEmail(body.email),
    })
    let invitedUser: usersRef.Row | null
    try {
      invitedUser = await findUserByEmail(pgPool, body.email)
    }
    catch (invitedUserError) {
      return quickError(500, 'failed_to_invite_user', 'Failed to fetch invited user', { error: (invitedUserError as Error).message })
    }

    if (!invitedUser) {
      return quickError(404, 'user_not_found', 'User not found')
    }

    cloudlog({
      requestId,
      context: 'invite_existing_user_to_org fetch membership',
      orgId: body.org_id,
      invitedUserId: invitedUser.id,
    })
    let membership: findOrgUserInviteMembership.Row | null
    try {
      membership = await findOrgUserInviteMembership.run(pgPool, {
        orgId: body.org_id,
        userId: invitedUser.id,
      })
    }
    catch (membershipError) {
      return quickError(500, 'failed_to_invite_user', 'Failed to fetch organization membership', { error: (membershipError as Error).message })
    }

    if (!membership) {
      return quickError(404, 'invite_not_found', 'Pending invitation not found')
    }

    if (!membership.is_invite) {
      return quickError(409, 'invite_already_accepted', 'Invitation already accepted')
    }

    if (!membership.rbac_role_name) {
      return quickError(500, 'failed_to_invite_user', 'Invitation has no RBAC role')
    }

    const missingPermission = getInviteResendRequiredPermission(
      membership.rbac_role_name,
      canInviteUser,
      canUpdateUserRoles,
    )

    if (missingPermission) {
      return quickError(403, 'not_authorized', 'Not authorized', {
        requiredPermission: missingPermission,
        orgId: body.org_id,
      })
    }

    const canManageInviteRole = await canCallerAssignOrgRole(
      c,
      body.org_id,
      membership.rbac_role_name,
    )
    if (!canManageInviteRole) {
      return quickError(403, 'not_authorized', 'Not authorized', {
        requiredPermission: 'org.update_user_roles',
        orgId: body.org_id,
      })
    }

    // In a transaction: a cached answer would report QUEUED (or COOLDOWN)
    // without running the function, so no email would be queued.
    const { status } = await withPgTransaction(pgPool, tx => queueOrgInvitationEmail.run(tx, {
      inviteKind: 'existing',
      membershipId: membership.id,
      inviterId,
    }))
    if (status === 'COOLDOWN') {
      return quickError(409, 'user_already_invited', 'User already invited recently. Please wait before resending.', {
        reason: 'invite_recently_sent',
        cooldown_minutes: INVITE_RESEND_COOLDOWN_MINUTES,
      })
    }
    if (status === 'NOT_PENDING')
      return quickError(409, 'invite_already_accepted', 'Invitation is no longer pending')
    if (status !== 'QUEUED')
      return quickError(500, 'failed_to_send_invite_email', 'Failed to queue invitation email')

    cloudlog({ requestId, context: 'invite_existing_user_to_org queued', orgId: body.org_id, invitationId: String(membership.id) })
  }
  finally {
    closeClient(c, pgPool)
  }

  return c.json(BRES)
})
