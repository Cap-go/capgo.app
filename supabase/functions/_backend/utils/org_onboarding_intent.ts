import type { Context } from 'hono'
import { isBentoConfigured, syncBentoSubscriberTags } from './bento.ts'
import { cloudlog } from './logging.ts'
import { getOrgAdminMemberEmailsForTags } from './org_email_notifications.ts'
import { closeClient, getPgExecutor, getPgClient } from './pg.ts'
import { getUserEmailById } from './shared_queries/lookups.ts'
import { getEnv, trimTrailingSlashes } from './utils.ts'

export const ORG_ONBOARDING_INTENTS = ['unknown', 'ota', 'builder', 'both', 'exploring', 'publish'] as const
export type OrgOnboardingIntent = typeof ORG_ONBOARDING_INTENTS[number]
export const ORG_ONBOARDING_DEVELOPMENT_ENVIRONMENTS = ['hosted_builder', 'ai_assistant', 'hand_coded', 'other', 'local_project', 'exploring', 'skipped'] as const
export type OrgOnboardingDevelopmentEnvironment = typeof ORG_ONBOARDING_DEVELOPMENT_ENVIRONMENTS[number]

export function parseOrgOnboardingIntent(onboarding: unknown): OrgOnboardingIntent {
  if (!onboarding || typeof onboarding !== 'object' || !('intent' in onboarding))
    return 'unknown'

  const intent = (onboarding as { intent?: unknown }).intent
  if (typeof intent === 'string' && (ORG_ONBOARDING_INTENTS as readonly string[]).includes(intent))
    return intent as OrgOnboardingIntent

  return 'unknown'
}

export function parseOrgOnboardingDevelopmentEnvironment(onboarding: unknown): OrgOnboardingDevelopmentEnvironment {
  if (!onboarding || typeof onboarding !== 'object' || !('development_environment' in onboarding))
    return 'skipped'

  const developmentEnvironment = (onboarding as { development_environment?: unknown }).development_environment
  if (typeof developmentEnvironment === 'string' && (ORG_ONBOARDING_DEVELOPMENT_ENVIRONMENTS as readonly string[]).includes(developmentEnvironment))
    return developmentEnvironment as OrgOnboardingDevelopmentEnvironment

  return 'skipped'
}

export function buildOnboardingIntentBentoTags(intent: OrgOnboardingIntent): { segments: string[], deleteSegments: string[] } {
  const activeTag = `onboarding_intent:${intent}`
  // Keep syncing the legacy ab:new_emails tag for known intents so Bento's live
  // "Aha moment" workflow keeps routing subscribers to the new email sequence.
  const hasKnownIntent = intent !== 'unknown'

  return {
    segments: [
      activeTag,
      ...(hasKnownIntent ? ['ab:new_emails'] : []),
    ],
    deleteSegments: [
      ...ORG_ONBOARDING_INTENTS
        .filter(value => value !== intent)
        .map(value => `onboarding_intent:${value}`),
      ...(hasKnownIntent ? ['ab:no_new_emails'] : []),
    ],
  }
}

export function buildOnboardingIntentBentoEventData(
  c: Context,
  intent: OrgOnboardingIntent,
  org: { id: string, name: string, website?: string | null },
): Record<string, string | null> {
  const baseUrl = trimTrailingSlashes(getEnv(c, 'WEBAPP_URL') || '')
  const onboardingUrlOta = baseUrl ? `${baseUrl}/app/new` : null
  const onboardingUrlBuilder = baseUrl ? `${baseUrl}/apps` : null

  // Bento emails need a next-step URL. Publish is a “make a native app” path, so it
  // uses the same dashboard landing as builder instead of the OTA create-app flow.
  let onboardingUrl: string | null = onboardingUrlOta
  if (intent === 'builder' || intent === 'publish')
    onboardingUrl = onboardingUrlBuilder
  else if (intent === 'exploring' || intent === 'unknown')
    onboardingUrl = baseUrl ? `${baseUrl}/apps` : null

  return {
    org_id: org.id,
    org_name: org.name,
    org_website: org.website ?? null,
    onboarding_intent: intent,
    onboarding_url: onboardingUrl,
    onboarding_url_ota: onboardingUrlOta,
    onboarding_url_builder: onboardingUrlBuilder,
  }
}

async function lookupUserEmail(
  c: Context,
  pgSession: ReturnType<typeof getPgExecutor>,
  userId: string,
): Promise<string | null> {
  try {
    return await getUserEmailById(pgSession, userId)
  }
  catch (error) {
    cloudlog({ requestId: c.get('requestId'), message: 'lookupUserEmail failed', userId, error })
    return null
  }
}

export async function syncOrgOnboardingIntentBentoTags(
  c: Context,
  intent: OrgOnboardingIntent,
  emails: Array<string | null | undefined>,
) {
  if (!isBentoConfigured(c))
    return

  const tags = buildOnboardingIntentBentoTags(intent)
  const uniqueEmails = Array.from(new Set(
    emails
      .map(email => email?.trim().toLowerCase())
      .filter((email): email is string => Boolean(email)),
  ))

  if (uniqueEmails.length === 0)
    return

  await syncBentoSubscriberTags(c, uniqueEmails.map(email => ({
    email,
    segments: tags.segments,
    deleteSegments: tags.deleteSegments,
  })))

  cloudlog({
    requestId: c.get('requestId'),
    message: 'syncOrgOnboardingIntentBentoTags',
    intent,
    recipientCount: uniqueEmails.length,
  })
}

export async function syncOrgOnboardingIntentForOrg(
  c: Context,
  org: { id: string, management_email?: string | null, created_by?: string | null, onboarding?: unknown },
) {
  const intent = parseOrgOnboardingIntent(org.onboarding)
  const pgClient = await getPgClient(c, true)
  const pgDb = getPgExecutor(pgClient)

  try {
    const { emails: adminEmails } = await getOrgAdminMemberEmailsForTags(c, org.id, pgDb)
    const emailSet = new Set(adminEmails.map(email => email.trim().toLowerCase()))

    if (org.management_email) {
      const managementEmail = org.management_email.trim().toLowerCase()
      if (managementEmail)
        emailSet.add(managementEmail)
    }

    if (org.created_by) {
      const creatorEmail = await lookupUserEmail(c, pgDb, org.created_by)
      if (creatorEmail)
        emailSet.add(creatorEmail.trim().toLowerCase())
    }

    await syncOrgOnboardingIntentBentoTags(c, intent, Array.from(emailSet))
  }
  finally {
    await closeClient(c, pgClient)
  }
}

export const orgOnboardingIntentTestUtils = {
  lookupUserEmail,
}
