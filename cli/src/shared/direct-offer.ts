import { formatAgentPlanRequiredMessage } from './agent-notices'
import { DIRECT_OFFER_GUARANTEE_MESSAGE } from './plan-copy'

// Paid-ads orgs are created with a zero-length trial until a card is saved: stripe_info.trial_at
// equals the org creation time. Allow brief creation skew, but exclude one-day standard trials.
// Legacy provisioning also requires a positive server verdict from the caller.
// Same rule as the console's isZeroLengthTrial.
const ZERO_LENGTH_TRIAL_MAX_MS = 5 * 60 * 1000

export const DIRECT_OFFER_PLAN_MESSAGE = `Start your 14-day free trial to begin using Capgo. ${DIRECT_OFFER_GUARANTEE_MESSAGE}`

/** True when the org was created without a free trial (trial_at ~= org created_at). */
export function isZeroLengthTrial(orgCreatedAt: string | null | undefined, trialAt: string | null | undefined, provisionedAt?: unknown): boolean {
  if (!orgCreatedAt || !trialAt)
    return false
  const created = Date.parse(orgCreatedAt)
  const trialEnd = Date.parse(trialAt)
  if (Number.isNaN(created) || Number.isNaN(trialEnd))
    return false
  if (Math.abs(trialEnd - created) <= ZERO_LENGTH_TRIAL_MAX_MS)
    return true
  const delay = typeof provisionedAt === 'string' ? Date.parse(provisionedAt) - trialEnd : Number.NaN
  return trialEnd > created && delay >= 0 && delay <= ZERO_LENGTH_TRIAL_MAX_MS
}

/** Copy shown when a metered action is blocked because the org has no usable plan. */
export function formatPlanRequiredMessage(plansUrl: string, directOffer: boolean, agent = false): string {
  if (agent)
    return formatAgentPlanRequiredMessage(plansUrl, directOffer)
  return directOffer
    ? `${DIRECT_OFFER_PLAN_MESSAGE}\n Choose a plan here: ${plansUrl}\n`
    : `You need to upgrade your plan to continue to use capgo.\n Upgrade here: ${plansUrl}\n`
}
