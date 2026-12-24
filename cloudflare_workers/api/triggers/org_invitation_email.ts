import type { Context } from 'hono'
import type { MiddlewareKeyVariables } from '../../../backend/functions/_backend/utils/hono.ts'
import type { PgQueryClient } from '../../../backend/functions/_backend/utils/pg.ts'
import { cloudlog } from '../../../backend/functions/_backend/utils/logging.ts'
import { closeClient, getPgClient, withPgTransaction } from '../../../backend/functions/_backend/utils/pg.ts'
import { getEnv, trimTrailingSlashes } from '../../../backend/functions/_backend/utils/utils.ts'
import { renderOrgInvitationEmail } from '../email_templates/org_invite.ts'
import { isRecipientSuppressedError, sendCloudflareEmail } from '../email_templates/send.ts'
import {
  markOrgInvitationEmailSent,
  selectOrgInvitation as selectOrgInvitationQuery,
  selectOrgInvitationForUpdate as selectOrgInvitationForUpdateQuery,
} from '../queries.generated.ts'

export interface OrgInvitation {
  id: string
  org_id: string
  recipient_user_id: string | null
  org_user_id: string | null
  tmp_user_id: number | null
  sent_at: string | null
  bento_synced_at: string | null
  bento_email: string | null
  is_pending: boolean
  email: string
  first_name: string | null
  last_name: string | null
  org_name: string
  org_admin_name: string
  invite_magic_string: string | null
}

// Every join starts from its primary key; this is an internal low-volume path.
export async function selectOrgInvitation(client: PgQueryClient, invitationId: string, forUpdate = false): Promise<OrgInvitation | undefined> {
  const row = forUpdate
    ? await selectOrgInvitationForUpdateQuery.run(client, { invitationId })
    : await selectOrgInvitationQuery.run(client, { invitationId })
  if (!row)
    return undefined
  return {
    ...row,
    org_name: row.org_name.trim() || 'Unnamed team',
    org_user_id: row.org_user_id === null ? null : String(row.org_user_id),
    email: row.email ?? '',
    is_pending: Boolean(row.is_pending),
  }
}

// Email delivery and durable Bento-target preparation serialize on
// the request row. Bento's network call uses only the subscriber lock.
export function selectOrgInvitationForUpdate(client: PgQueryClient, invitationId: string): Promise<OrgInvitation | undefined> {
  return selectOrgInvitation(client, invitationId, true)
}

export function orgInvitationLink(c: Context, invitation: OrgInvitation): string {
  const webappUrl = trimTrailingSlashes(getEnv(c, 'WEBAPP_URL'))
  const isNewUser = invitation.tmp_user_id !== null
  if (!webappUrl || (isNewUser && !invitation.invite_magic_string))
    throw new Error('Missing organization invitation email configuration')
  return isNewUser
    ? `${webappUrl}/invitation?invite_magic_string=${encodeURIComponent(invitation.invite_magic_string!)}`
    : `${webappUrl}/dashboard?invite_org=${encodeURIComponent(invitation.org_id)}`
}

export async function sendOrgInvitationEmail(c: Context<MiddlewareKeyVariables>, invitationId: string): Promise<boolean> {
  const pgPool = await getPgClient(c)
  let suppressed = false
  try {
    await withPgTransaction(pgPool, async (client) => {
      // Cover the queue's 15-second HTTP timeout plus the Worker's 30-second
      // waitUntil lifetime, while staying below the 120-second queue visibility.
      await client.query('SET LOCAL idle_in_transaction_session_timeout = 60000')
      const invitation = await selectOrgInvitationForUpdate(client, invitationId)
      if (!invitation || invitation.sent_at || !invitation.is_pending) {
        cloudlog({ requestId: c.get('requestId'), message: 'organization invitation email skipped', invitationId })
        return
      }

      const isNewUser = invitation.tmp_user_id !== null
      const emailActionType = isNewUser ? 'org_invite_new' : 'org_invite_existing'
      const content = renderOrgInvitationEmail(isNewUser, {
        org_name: invitation.org_name,
        org_admin_name: invitation.org_admin_name,
        invited_first_name: invitation.first_name?.trim() || invitation.email.split('@')[0],
        invited_last_name: invitation.last_name?.trim() || '',
        invite_link: orgInvitationLink(c, invitation),
      })
      let messageId: string
      try {
        messageId = await sendCloudflareEmail(c, invitation.email, content, {
          invitationId,
          email_action_type: emailActionType,
        })
      }
      catch (error) {
        if (isRecipientSuppressedError(error)) {
          suppressed = true
          cloudlog({
            requestId: c.get('requestId'),
            message: 'organization invitation email skipped: recipient suppressed by Cloudflare',
            invitationId,
            email_action_type: emailActionType,
          })
          return
        }
        throw error
      }
      // The marker acknowledges provider acceptance, not recipient inbox delivery.
      await markOrgInvitationEmailSent.run(client, { invitationId, messageId })
    })
  }
  finally {
    closeClient(c, pgPool)
  }
  return !suppressed
}
