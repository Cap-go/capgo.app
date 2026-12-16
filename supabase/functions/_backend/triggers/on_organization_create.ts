import type { Context } from 'hono'
import type { MiddlewareKeyVariables } from '../utils/hono.ts'
import type { PgClient } from '../utils/pg.ts'
import type { Database } from '../utils/supabase.types.ts'
import { Hono } from 'hono/tiny'
import { parseSignupAttributionRecord, signupAttributionEventTags } from '../../shared/signup-attribution.ts'
import { syncBentoSubscriberTags } from '../utils/bento.ts'
import { applyDirectOfferBentoTags, buildBillingPlanBentoTags, hasProvisionedCardTrial } from '../utils/billing_bento_tags.ts'
import { DIRECT_OFFER_BENTO_TAG, getDirectOfferStatus } from '../utils/direct_offer.ts'
import { gotrueAdmin } from '../utils/gotrue_admin.ts'
import { BRES, middlewareAPISecret, simpleError, triggerValidator } from '../utils/hono.ts'
import { cloudlog, cloudlogErr } from '../utils/logging.ts'
import { buildOnboardingIntentBentoEventData, parseOrgOnboardingIntent, syncOrgOnboardingIntentForOrg } from '../utils/org_onboarding_intent.ts'
import { closeClient, getPgClient } from '../utils/pg.ts'
import { groupIdentifyPosthog } from '../utils/posthog.ts'
import { limit, where } from '../utils/reylo_clauses.ts'
import { orgsFull } from '../utils/shared_queries/billing.generated.ts'
import { resolveSignupAttributionForOrg, resolveSignupAttributionForUser } from '../utils/signup_attribution.ts'
import { createStripeCustomer, finalizePendingStripeCustomer, isPendingStripeCustomerId, resolveTrialPlanNameForCustomer } from '../utils/stripe_org.ts'
import { sendEventToTracking } from '../utils/tracking.ts'
import { backgroundTask } from '../utils/utils.ts'
import { getUserEmailById, updateOrgSignupPlugin } from './queries.generated.ts'

export const app = new Hono<MiddlewareKeyVariables>()

/** Processes committed org creation with stable analytics identity and notification claims. */
app.post('/', middlewareAPISecret, triggerValidator('orgs', 'INSERT'), async (c) => {
  const queuedRecord = c.get('webhookBody') as Database['public']['Tables']['orgs']['Row']
  cloudlog({ requestId: c.get('requestId'), message: 'record', record: queuedRecord })

  if (!queuedRecord.id) {
    cloudlog({ requestId: c.get('requestId'), message: 'No id' })
    throw simpleError('no_id', 'No id', { record: queuedRecord })
  }

  if (!queuedRecord.created_at || !Number.isFinite(new Date(queuedRecord.created_at).getTime()))
    throw simpleError('invalid_payload', 'Missing organization creation timestamp')

  const pg = await getPgClient(c)
  try {
    return await processOrgCreate(c, pg, queuedRecord, new Date(queuedRecord.created_at).toISOString())
  }
  finally {
    closeClient(c, pg)
  }
})

async function processOrgCreate(c: Context<MiddlewareKeyVariables>, pg: PgClient, queuedRecord: Database['public']['Tables']['orgs']['Row'], occurredAt: string) {
  // INSERT queue payloads omit customer_id when org-create assigns it in a later
  // AFTER INSERT trigger; reload the committed row before Stripe bootstrap.
  let orgRow: Database['public']['Tables']['orgs']['Row'] | null = null
  let orgLoadError: unknown
  try {
    const [row] = await orgsFull.extend(where`${orgsFull.$id} = ${queuedRecord.id}`, limit(1)).run(pg)
    orgRow = (row ?? null) as unknown as Database['public']['Tables']['orgs']['Row'] | null
  }
  catch (error) {
    orgLoadError = error
  }

  if (orgLoadError || !orgRow) {
    cloudlog({
      requestId: c.get('requestId'),
      message: 'org create reload failed, using queue payload',
      orgId: queuedRecord.id,
      error: orgLoadError instanceof Error ? orgLoadError.message : undefined,
    })
  }

  const org = orgRow ?? queuedRecord

  let signupPlugin = parseSignupAttributionRecord({
    signup_plugin: org.signup_plugin,
  }).signup_plugin ?? null
  if (!signupPlugin) {
    try {
      const creatorAttribution = await resolveSignupAttributionForUser(c, org.created_by)
      signupPlugin = creatorAttribution.signup_plugin ?? null
      if (signupPlugin) {
        try {
          await updateOrgSignupPlugin.run(pg, { signupPlugin, orgId: org.id })
        }
        catch (signupPluginUpdateError) {
          cloudlog({
            requestId: c.get('requestId'),
            message: 'org signup_plugin persist failed',
            orgId: org.id,
            error: signupPluginUpdateError instanceof Error ? signupPluginUpdateError.message : signupPluginUpdateError,
          })
        }
      }
    }
    catch (error) {
      cloudlog({
        requestId: c.get('requestId'),
        message: 'creator signup attribution lookup failed',
        orgId: org.id,
        userId: org.created_by,
        error,
      })
    }
  }

  let trialPlanName: string | null | undefined
  if (!org.customer_id) {
    trialPlanName = await createStripeCustomer(c, org)
  }
  else if (isPendingStripeCustomerId(org.customer_id)) {
    trialPlanName = await finalizePendingStripeCustomer(c, org)
  }
  else {
    trialPlanName = await resolveTrialPlanNameForCustomer(c, org.customer_id)
  }

  // A delayed signup must not overwrite a card trial activated on demand.
  // An unknown offer (lookup failed) only skips the trial tag; later syncs reconcile it.
  const directOffer = await getDirectOfferStatus(c, gotrueAdmin(c), org.created_by)
  if (trialPlanName || directOffer === true) {
    let creator: { email: string } | undefined
    try {
      creator = await getUserEmailById.run(pg, { userId: org.created_by }) ?? undefined
    }
    catch (creatorError) {
      cloudlog({ requestId: c.get('requestId'), message: 'trial plan Bento creator lookup failed', userId: org.created_by, error: creatorError })
    }
    if (creator?.email) {
      const activated = directOffer && await hasProvisionedCardTrial(pg, org.created_by)
      await backgroundTask(c, syncBentoSubscriberTags(c, {
        email: creator.email.trim().toLowerCase(),
        ...activated ? { segments: [DIRECT_OFFER_BENTO_TAG], deleteSegments: [] } : applyDirectOfferBentoTags(buildBillingPlanBentoTags(trialPlanName, 'trial'), directOffer),
      }))
    }
  }

  await backgroundTask(c, groupIdentifyPosthog(c, {
    groupType: 'organization',
    groupKey: org.id,
    properties: {
      name: org.name,
      management_email: org.management_email,
      customer_id: org.customer_id,
      created_by: org.created_by,
      created_at: org.created_at,
      website: org.website,
    },
  }))

  const onboardingIntent = parseOrgOnboardingIntent(org.onboarding)
  const onboardingBentoData = buildOnboardingIntentBentoEventData(c, onboardingIntent, {
    id: org.id,
    name: org.name,
    website: org.website,
  })

  await backgroundTask(c, syncOrgOnboardingIntentForOrg(c, org).catch((error) => {
    cloudlogErr({ requestId: c.get('requestId'), message: 'syncOrgOnboardingIntentForOrg failed', error })
  }))

  const orgForAttribution = signupPlugin ? { ...org, signup_plugin: signupPlugin } : org
  let orgCreatedAttributionTags: ReturnType<typeof signupAttributionEventTags> = {}
  try {
    orgCreatedAttributionTags = signupAttributionEventTags(
      await resolveSignupAttributionForOrg(c, orgForAttribution),
    )
  }
  catch (error) {
    cloudlog({
      requestId: c.get('requestId'),
      message: 'org created attribution tags lookup failed',
      orgId: org.id,
      error,
    })
  }

  await sendEventToTracking(c, {
    bento: {
      once: true,
      data: onboardingBentoData,
      event: 'org:created',
      preferenceKey: 'onboarding',
      uniqId: `org:created:${org.id}`,
    },
    channel: 'org-created',
    event: 'Org Created',
    // pgmq.send is part of the org INSERT transaction; delivery starts after commit.
    occurred_at: occurredAt,
    timeoutMs: 1000,
    sentToBento: true,
    user_id: queuedRecord.created_by,
    groups: { organization: org.id },
    nonPersonTags: {
      org_id: org.id,
      $insert_id: `org-created:${org.id}`,
      capture_source: 'database_trigger',
    },
    tags: {
      owner_org: org.id,
      ...orgCreatedAttributionTags,
    },
  }, { background: false, strict: true, requirePosthogDelivery: true })

  return c.json(BRES)
}
