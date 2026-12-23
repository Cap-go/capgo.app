import type { Context } from 'hono'
import type { Database } from './supabase.types.ts'
import { syncBentoSubscriberTags } from './bento.ts'
import { parseOrgOnboardingIntent } from './org_onboarding_intent.ts'

// Keep syncing the legacy ab:new_emails tag for users with a known onboarding
// intent so Bento's live "Aha moment" workflow keeps routing them properly.
// This replaces the former user-scoped 100% A rollout of new_emails with
// queue-retried delivery in on_user_create and on_user_update.
export const AHA_EMAIL_ACTIVE_TAG = 'ab:new_emails'
export const AHA_EMAIL_REMOVED_TAG = 'ab:no_new_emails'

export function hasAhaEmailEligibleIntent(onboarding: unknown): boolean {
  return parseOrgOnboardingIntent(onboarding) !== 'unknown'
}

export async function syncUserAhaEmailTags(
  c: Context,
  newEmail: string,
  record: Pick<Database['public']['Tables']['users']['Row'], 'onboarding'>,
  oldRecord?: Pick<Database['public']['Tables']['users']['Row'], 'onboarding'>,
  oldEmail?: string,
): Promise<boolean | undefined> {
  const normalizedNewEmail = newEmail.trim().toLowerCase()
  const normalizedOldEmail = oldEmail?.trim().toLowerCase()
  const newEligible = hasAhaEmailEligibleIntent(record.onboarding)

  if (!oldRecord) {
    if (!newEligible || !normalizedNewEmail)
      return undefined

    return await syncBentoSubscriberTags(c, {
      email: normalizedNewEmail,
      segments: [AHA_EMAIL_ACTIVE_TAG],
      deleteSegments: [AHA_EMAIL_REMOVED_TAG],
    })
  }

  const oldEligible = hasAhaEmailEligibleIntent(oldRecord.onboarding)
  const emailChanged = Boolean(normalizedOldEmail && normalizedOldEmail !== normalizedNewEmail)
  if (!emailChanged && oldEligible === newEligible)
    return undefined

  const updates: Array<{ email: string, segments: string[], deleteSegments: string[] }> = []
  if (newEligible) {
    if (normalizedNewEmail) {
      updates.push({
        email: normalizedNewEmail,
        segments: [AHA_EMAIL_ACTIVE_TAG],
        deleteSegments: [AHA_EMAIL_REMOVED_TAG],
      })
    }
    if (emailChanged && normalizedOldEmail) {
      updates.push({
        email: normalizedOldEmail,
        segments: [],
        deleteSegments: [AHA_EMAIL_ACTIVE_TAG, AHA_EMAIL_REMOVED_TAG],
      })
    }
  }
  else if (oldEligible) {
    const aliases = new Set(
      [normalizedOldEmail, normalizedNewEmail].filter((email): email is string => Boolean(email)),
    )
    for (const email of aliases) {
      updates.push({
        email,
        segments: [],
        deleteSegments: [AHA_EMAIL_ACTIVE_TAG, AHA_EMAIL_REMOVED_TAG],
      })
    }
  }
  else {
    return undefined
  }

  if (updates.length === 0)
    return undefined

  return await syncBentoSubscriberTags(c, updates)
}
