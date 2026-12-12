import { formatAgentPlanRequiredMessage } from './agent-notices'
import { DIRECT_OFFER_GUARANTEE_MESSAGE } from './plan-copy'

// Paid-ads orgs are created with a zero-length trial until a card is saved: stripe_info.trial_at
// equals the org creation time. Normal trials last 15 days without a card, so a trial ending
// within a day of org creation means the org still needs a card to unlock its 14-day trial.
// Same rule as the console's isZeroLengthTrial.
const ZERO_LENGTH_TRIAL_MAX_MS = 24 * 60 * 60 * 1000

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
  return trialEnd > created && delay >= 0 && delay <= 5 * 60 * 1000
}

/** Copy shown when a metered action is blocked because the org has no usable plan. */
export function formatPlanRequiredMessage(plansUrl: string, directOffer: boolean, agent = false): string {
  if (agent)
    return formatAgentPlanRequiredMessage(plansUrl, directOffer)
  return directOffer
    ? `${DIRECT_OFFER_PLAN_MESSAGE}\n Choose a plan here: ${plansUrl}\n`
    : `You need to upgrade your plan to continue to use capgo.\n Upgrade here: ${plansUrl}\n`
}
