import type { Context } from 'hono'
import type { BentoBatchEvent } from '../../../supabase/functions/_backend/utils/bento.ts'
import type { MiddlewareKeyVariables } from '../../../supabase/functions/_backend/utils/hono.ts'
import type { PgQueryClient } from '../../../supabase/functions/_backend/utils/pg.ts'
import type { OrgInvitation } from './org_invitation_email.ts'
import { BENTO_EMPTY_FIELD_VALUE, isBentoConfigured, trackBentoEvents, updateBentoFields } from '../../../supabase/functions/_backend/utils/bento.ts'
import { cloudlog } from '../../../supabase/functions/_backend/utils/logging.ts'
import { closeClient, getPgClient, withPgTransaction } from '../../../supabase/functions/_backend/utils/pg.ts'
import { escapeHtml } from '../email_templates/render.ts'
import {
  listOpenOrgInvitationsForBento,
  listOpenOrgInvitationsForBentoEnrollment,
  lockBentoSubscriber as lockBentoSubscriberQuery,
  markOrgInvitationBentoSynced,
  setOrgInvitationBentoEmail,
} from '../queries.generated.ts'
import { orgInvitationLink, selectOrgInvitation, selectOrgInvitationForUpdate } from './org_invitation_email.ts'

// Bento owns reminder timing: the flow triggered by this event waits, then
// sends a reminder only while the invite id is still in OPEN_INVITES_FIELD.
export const INVITE_SENT_EVENT = 'org:invite_sent'
export const OPEN_INVITES_FIELD = 'capgo_open_invites'

// With no open invite the list is written as BENTO_EMPTY_FIELD_VALUE, never
// "": Bento ignores empty values and reminders would keep firing.
function openInvitesFieldValue(openInvites: readonly string[]): string {
  return openInvites.length === 0 ? BENTO_EMPTY_FIELD_VALUE : openInvites.join(' ')
}

// Serializes every Bento field write for one subscriber so a stale list can
// never land after a newer one. Each caller reads the open list after this.
async function lockBentoSubscriber(client: PgQueryClient, email: string) {
  await lockBentoSubscriberQuery.run(client, { email })
}

// Open invitations Bento tracks for one subscriber address, plus the
// generation being enrolled now. Bounded by the partial bento_email index
// and the request primary key; each join is by primary key.
async function readOpenInvites(client: PgQueryClient, email: string, enrollingId: string | null): Promise<string[]> {
  const rows = enrollingId === null
    ? await listOpenOrgInvitationsForBento.run(client, { email })
    : await listOpenOrgInvitationsForBentoEnrollment.run(client, { email, enrollingId })
  return rows.map(row => row.id)
}

export function buildInviteSentEvent(invitation: OrgInvitation, inviteLink: string, openInvites: readonly string[]): BentoBatchEvent {
  return {
    event: INVITE_SENT_EVENT,
    data: {
      invite_id: invitation.id,
      kind: invitation.tmp_user_id !== null ? 'new' : 'existing',
      org_id: invitation.org_id,
      org_name: escapeHtml(invitation.org_name),
      org_name_subject: invitation.org_name.replace(/[\r\n]+/g, ' '),
      org_admin_name: escapeHtml(invitation.org_admin_name),
      invited_first_name: escapeHtml(invitation.first_name?.trim() || invitation.email.split('@')[0]),
      invited_last_name: escapeHtml(invitation.last_name?.trim() || ''),
      invite_link: inviteLink,
    },
    fields: { [OPEN_INVITES_FIELD]: openInvitesFieldValue(openInvites) },
  }
}

// Starts the Bento reminder flow for a sent generation. The field update
// rides on the same event so the flow never sees the invite as closed. The
// subscriber lock orders the event before any concurrent close's field sync.
// The request row is never held across Bento's network call, so closes can
// commit and queue reconciliation while enrollment is still in flight.
// The marker suppresses confirmed repeats, but Bento and Postgres cannot
// commit atomically: an ambiguous failure can enroll the generation again.
export async function startOrgInvitationBentoFlow(c: Context<MiddlewareKeyVariables>, invitationId: string) {
  if (!isBentoConfigured(c))
    return
  const pgPool = await getPgClient(c)
  try {
    // Commit the target before contacting Bento. If acceptance is ambiguous
    // or the later marker rolls back, a close still knows which subscriber
    // needs reconciliation. Retries keep this identity after email changes.
    const email = await withPgTransaction(pgPool, async (client) => {
      const invitation = await selectOrgInvitationForUpdate(client, invitationId)
      if (!invitation?.sent_at || invitation.bento_synced_at || !invitation.is_pending)
        return null
      const email = (invitation.bento_email ?? invitation.email).trim().toLowerCase()
      await setOrgInvitationBentoEmail.run(client, { email, invitationId })
      return email
    })
    if (!email)
      return
    await withPgTransaction(pgPool, async (client) => {
      // Serialize subscriber writes and confirmed retries without locking the
      // request row while the provider is processing the event.
      await client.query('SET TRANSACTION ISOLATION LEVEL READ COMMITTED')
      await client.query('SET LOCAL idle_in_transaction_session_timeout = 60000')
      await lockBentoSubscriber(client, email)
      const invitation = await selectOrgInvitation(client, invitationId)
      if (!invitation?.sent_at || invitation.bento_synced_at || !invitation.is_pending) {
        cloudlog({ requestId: c.get('requestId'), message: 'organization invitation Bento flow skipped', invitationId })
        return
      }
      const openInvites = await readOpenInvites(client, email, invitation.id)
      // READ COMMITTED takes fresh snapshots after the subscriber lock, so a
      // queued close or a previous enrollment's marker cannot be missed.
      if (!openInvites.includes(invitation.id)) {
        cloudlog({ requestId: c.get('requestId'), message: 'organization invitation closed before Bento flow', invitationId })
        return
      }
      const event = buildInviteSentEvent(invitation, orgInvitationLink(c, invitation), openInvites)
      const accepted = await trackBentoEvents(c, email, [event], AbortSignal.timeout(10_000))
      if (accepted === false)
        throw new Error('Bento rejected the organization invitation event')
      // Without Bento configured there is no flow to start; leave it unmarked.
      if (accepted === undefined)
        return
      await markOrgInvitationBentoSynced.run(client, { email, invitationId })
    })
  }
  finally {
    closeClient(c, pgPool)
  }
}

// Rewrites a subscriber's open-invites field after an invitation closes or
// is resent, so running reminder flows for it stop at their next check.
export async function syncOrgInvitationBentoField(c: Context<MiddlewareKeyVariables>, email: string) {
  email = email.trim().toLowerCase()
  const pgPool = await getPgClient(c)
  try {
    await withPgTransaction(pgPool, async (client) => {
      await client.query('SET TRANSACTION ISOLATION LEVEL READ COMMITTED')
      await client.query('SET LOCAL idle_in_transaction_session_timeout = 60000')
      await lockBentoSubscriber(client, email)
      const openInvites = await readOpenInvites(client, email, null)
      const accepted = await updateBentoFields(c, email, { [OPEN_INVITES_FIELD]: openInvitesFieldValue(openInvites) }, AbortSignal.timeout(10_000))
      if (accepted !== true)
        throw new Error('Bento rejected the organization invitation field update')
    })
  }
  finally {
    closeClient(c, pgPool)
  }
}
