import type { Context } from 'hono'
import type { MiddlewareKeyVariables } from '../utils/hono.ts'
import type { Database } from '../utils/supabase.types.ts'
import { Hono } from 'hono/tiny'
import { isBentoConfigured, syncBentoSubscriberTags, trackBentoEvent } from '../utils/bento.ts'
import { normalizeBentoEmail, prepareNewUserProvisioning, syncBentoFirstOrgOnUserCreate } from '../utils/bento_first_org.ts'
import { directOfferTrialTagsToRemove, hasProvisionedCardTrial } from '../utils/billing_bento_tags.ts'
import { DIRECT_OFFER_BENTO_TAG, isDirectOfferMetadata } from '../utils/direct_offer.ts'
import { gotrueAdmin } from '../utils/gotrue_admin.ts'
import { BRES, middlewareAPISecret, quickError, triggerValidator } from '../utils/hono.ts'
import { cloudlog } from '../utils/logging.ts'
import { trackOpenAIRegistration } from '../utils/openai_ads.ts'
import { closeClient, getPgClient } from '../utils/pg.ts'
import { createApiKey } from '../utils/supabase.ts'
import { sendEventToTracking } from '../utils/tracking.ts'
import { syncUserAhaEmailTags } from '../utils/user_aha_email_tags.ts'
import { syncUserPreferenceTags } from '../utils/user_preferences.ts'
import { backgroundTask } from '../utils/utils.ts'
import { listPlanNames } from './queries.generated.ts'

export const app = new Hono<MiddlewareKeyVariables>()
const BENTO_REGISTERED_FROM_MOBILE_EVENT = 'user:registered_from_mobile'

async function getAuthUser(c: Context, userId: string) {
  const { data, error } = await gotrueAdmin(c).getUserById(userId)
  if (error)
    throw error
  return data.user
}

async function staleTrialTags(c: Context, userId: string) {
  const pg = await getPgClient(c)
  try {
    const rows = await listPlanNames.run(pg)
    return await hasProvisionedCardTrial(pg, userId) ? [] : directOfferTrialTagsToRemove(rows.map(plan => plan.name))
  }
  finally {
    closeClient(c, pg)
  }
}

app.post('/', middlewareAPISecret, triggerValidator('users', 'INSERT'), async (c) => {
  const record = c.get('webhookBody') as Database['public']['Tables']['users']['Row']
  cloudlog({ requestId: c.get('requestId'), message: 'user created', userId: record.id })
  // Configured Bento failures deliberately fail this queue message. Its
  // lifecycle tag writes are idempotent, and retrying avoids silently losing
  // the only recovery enrollment for a newly registered user.
  const shouldProvisionUser = await prepareNewUserProvisioning(c, record)
  if (!shouldProvisionUser)
    return c.json(BRES)

  const authUser = await getAuthUser(c, record.id)
  const registrationMetadata = authUser.user_metadata ?? {}
  await createApiKey(c, record.id)
  cloudlog({ requestId: c.get('requestId'), message: 'createCustomer stripe' })
  await syncUserPreferenceTags(c, normalizeBentoEmail(record.email), record)
  await syncBentoFirstOrgOnUserCreate(c, record)
  const ahaEmailResult = await syncUserAhaEmailTags(c, record.id, normalizeBentoEmail(record.email), record)
  if (ahaEmailResult === false)
    quickError(500, 'bento_aha_email_tag_failed', 'Bento Aha moment email tag delivery failed')
  // The offer lives in server-only app metadata (set by /auth/register).
  // Skip when Bento is off so the plans lookup can never fail provisioning for nothing.
  if (isBentoConfigured(c) && isDirectOfferMetadata(authUser.app_metadata)) {
    // Direct-offer (paid ads) signups: tag offer=direct so lifecycle emails can
    // target them, and remove trial tags a reused Bento subscriber may still
    // carry. Tag writes are idempotent on retry.
    const tagged = await syncBentoSubscriberTags(c, {
      email: normalizeBentoEmail(record.email),
      segments: [DIRECT_OFFER_BENTO_TAG],
      deleteSegments: await staleTrialTags(c, record.id),
    })
    if (tagged === false)
      quickError(500, 'bento_direct_offer_tag_failed', 'Bento direct offer tag delivery failed')
  }
  const deviceType = registrationMetadata.registration_device_type
  if (deviceType === 'mobile' || deviceType === 'tablet') {
    const result = await trackBentoEvent(c, normalizeBentoEmail(record.email), {
      registered_at: record.created_at,
      registration_browser: typeof registrationMetadata.registration_browser === 'string' ? registrationMetadata.registration_browser : 'unknown',
      registration_device_type: deviceType,
      registration_os: typeof registrationMetadata.registration_os === 'string' ? registrationMetadata.registration_os : 'unknown',
      user_id: record.id,
    }, BENTO_REGISTERED_FROM_MOBILE_EVENT)
    // Bento fact events are intentionally at-least-once; queue retries may repeat them.
    if (result === false)
      quickError(500, 'bento_mobile_registration_delivery_failed', 'Bento mobile registration delivery failed')
  }
  // "User Joined" should represent a self-signup (technical user expected to onboard),
  // not an account created by accepting an org invite.
  await sendEventToTracking(c, {
    channel: 'user-register',
    event: !record.created_via_invite ? 'User Joined' : 'User Joined by Invite',
    user_id: record.id,
  }).catch((error) => {
    cloudlog({
      requestId: c.get('requestId'),
      message: 'User registration tracking failed',
      error,
    })
  })
  // Server-side twin of the website pixel signup conversion (deduplicated by event id).
  // Invited users are not ad-driven self-signups, so they are not reported.
  if (!record.created_via_invite)
    await backgroundTask(c, trackOpenAIRegistration(c, { ...record, oppref: registrationMetadata.oppref }))
  return c.json(BRES)
})
