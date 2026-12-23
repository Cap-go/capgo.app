import type { Context } from 'hono'
import type { Database } from './supabase.types.ts'
import { isBentoConfigured, syncBentoSubscriberTags } from './bento.ts'
import { getUserBentoEventsState } from './billing_queries.generated.ts'
import { parseOrgOnboardingIntent } from './org_onboarding_intent.ts'
import { closeClient, getPgClient } from './pg.ts'

// Keep syncing the legacy ab:new_emails tag for users with a known onboarding
// intent so Bento's live "Aha moment" workflow keeps routing them properly.
// Reconciles against the authoritative primary public.users row before and
// after Bento delivery so out-of-order queue retries cannot re-enroll obsolete
// addresses or undo newer intent revocations.
export const AHA_EMAIL_ACTIVE_TAG = 'ab:new_emails'
export const AHA_EMAIL_REMOVED_TAG = 'ab:no_new_emails'
const MAX_RECONCILIATION_ATTEMPTS = 3

interface AuthoritativeAhaEmailState {
  email: string
  eligible: boolean
}

export function hasAhaEmailEligibleIntent(onboarding: unknown): boolean {
  return parseOrgOnboardingIntent(onboarding) !== 'unknown'
}

function hasPendingLegacyNewEmailsSync(onboarding: unknown): boolean {
  if (!onboarding || typeof onboarding !== 'object')
    return false
  const record = onboarding as Record<string, unknown>
  const abtests = record.abtests
  if (abtests && typeof abtests === 'object') {
    const newEmails = (abtests as Record<string, unknown>).new_emails
    if (newEmails && typeof newEmails === 'object') {
      const branch = (newEmails as Record<string, unknown>).branch
      if (typeof branch === 'string' && branch !== 'A')
        return true
    }
  }
  const bentoSync = record.abtests_bento_sync
  if (bentoSync && typeof bentoSync === 'object' && (bentoSync as Record<string, unknown>).pending === true)
    return true
  return false
}

export async function syncUserAhaEmailTags(
  c: Context,
  userId: string,
  snapshotEmail: string,
  record: Pick<Database['public']['Tables']['users']['Row'], 'onboarding'>,
  oldRecord?: Pick<Database['public']['Tables']['users']['Row'], 'onboarding'>,
  oldEmail?: string,
): Promise<boolean | undefined> {
  if (!isBentoConfigured(c))
    return undefined

  const normalizedSnapshotEmail = snapshotEmail.trim().toLowerCase()
  const normalizedOldEmail = oldEmail?.trim().toLowerCase()
  const snapshotEligible = hasAhaEmailEligibleIntent(record.onboarding)

  if (!oldRecord) {
    if (!snapshotEligible)
      return undefined
  }
  else {
    const oldEligible = hasAhaEmailEligibleIntent(oldRecord.onboarding)
    const emailChanged = Boolean(normalizedOldEmail && normalizedOldEmail !== normalizedSnapshotEmail)
    const legacySyncNeeded = hasPendingLegacyNewEmailsSync(record.onboarding)
    if (!emailChanged && oldEligible === snapshotEligible && !legacySyncNeeded)
      return undefined
    if (!oldEligible && !snapshotEligible && !legacySyncNeeded)
      return undefined
  }

  const candidateCleanupEmails = new Set<string>(
    [normalizedOldEmail, normalizedSnapshotEmail].filter((email): email is string => Boolean(email)),
  )

  const pg = await getPgClient(c, false)
  try {
    const readAuthoritativeState = async (): Promise<AuthoritativeAhaEmailState> => {
      const row = await getUserBentoEventsState.run(pg, { userId })
      const email = row?.email?.trim().toLowerCase() ?? ''
      return {
        email,
        eligible: Boolean(email && hasAhaEmailEligibleIntent(row?.onboarding)),
      }
    }

    let nextState = await readAuthoritativeState()
    for (let attempt = 0; attempt < MAX_RECONCILIATION_ATTEMPTS; attempt++) {
      const current = nextState
      const updates: Array<{ email: string, segments: string[], deleteSegments: string[] }> = []

      if (current.eligible) {
        updates.push({
          email: current.email,
          segments: [AHA_EMAIL_ACTIVE_TAG],
          deleteSegments: [AHA_EMAIL_REMOVED_TAG],
        })
        for (const stale of candidateCleanupEmails) {
          if (stale !== current.email) {
            updates.push({
              email: stale,
              segments: [],
              deleteSegments: [AHA_EMAIL_ACTIVE_TAG, AHA_EMAIL_REMOVED_TAG],
            })
          }
        }
      }
      else {
        const allAliases = new Set<string>([
          ...candidateCleanupEmails,
          ...(current.email ? [current.email] : []),
        ])
        for (const alias of allAliases) {
          updates.push({
            email: alias,
            segments: [],
            deleteSegments: [AHA_EMAIL_ACTIVE_TAG, AHA_EMAIL_REMOVED_TAG],
          })
        }
      }

      if (updates.length > 0) {
        const synced = await syncBentoSubscriberTags(c, updates)
        if (synced === false)
          return false
      }

      const after = await readAuthoritativeState()
      if (after.email === current.email && after.eligible === current.eligible)
        return true

      if (current.email)
        candidateCleanupEmails.add(current.email)
      nextState = after
    }

    // State kept changing across all passes; fail so PGMQ retries reconciliation.
    return false
  }
  finally {
    await closeClient(c, pg)
  }
}
