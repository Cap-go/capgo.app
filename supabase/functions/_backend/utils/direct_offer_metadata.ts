/**
 * Paid-ads signups carry `offer = 'trial_card'` (or legacy `offer = 'direct'`) in their
 * auth app metadata. Only these exact values have any effect. Keep in sync with
 * public.generate_org_user_stripe_info_on_org_create().
 */
export const TRIAL_CARD_OFFER = 'trial_card'
export const DIRECT_OFFER = 'direct'

/** Zero-length trial window threshold (paid-ads orgs start with trial_at ~= created_at). */
const ZERO_LENGTH_TRIAL_MAX_MS = 5 * 60 * 1000

/** Normalize `'trial_card'` and legacy `'direct'` to the canonical card-required trial offer. */
export function normalizeAdOffer(offer: unknown): typeof TRIAL_CARD_OFFER | null {
  if (offer === TRIAL_CARD_OFFER || offer === DIRECT_OFFER)
    return TRIAL_CARD_OFFER
  return null
}

/** True when auth app_metadata marks a paid-ads (card-required trial or legacy direct offer) signup. */
export function isDirectOfferMetadata(metadata: Record<string, unknown> | null | undefined): boolean {
  return normalizeAdOffer(metadata?.offer) !== null
}

/** True when an org was created without a free trial (`trial_at` within five minutes of `created_at`). */
export function isZeroLengthTrial(orgCreatedAt: string | null | undefined, trialAt: string | null | undefined): boolean {
  if (!orgCreatedAt || !trialAt)
    return false
  const created = Date.parse(orgCreatedAt)
  const trialEnd = Date.parse(trialAt)
  if (Number.isNaN(created) || Number.isNaN(trialEnd))
    return false
  return Math.abs(trialEnd - created) <= ZERO_LENGTH_TRIAL_MAX_MS
}

type TrialTimestamp = string | Date | null

function toIsoStringOrNull(value: TrialTimestamp): string | null {
  if (!value)
    return null
  return value instanceof Date ? value.toISOString() : value
}

export interface CardTrialEligibilityRow {
  created_by?: string | null
  provisioned_at?: TrialTimestamp
  created_at: TrialTimestamp
  trial_at: TrialTimestamp
  paid_at: TrialTimestamp
  canceled_at: TrialTimestamp
  subscription_id: string | null
  status: string | null
}

function hasEligibleHistory(row: CardTrialEligibilityRow): boolean {
  if (row.paid_at || row.subscription_id || row.status === 'deleted' || row.status === 'succeeded')
    return false
  // The expiry job marks a zero-length trial canceled at exactly trial_at.
  if (row.canceled_at && (row.status !== 'canceled' || Date.parse(toIsoStringOrNull(row.canceled_at)!) !== Date.parse(toIsoStringOrNull(row.trial_at)!)))
    return false
  return true
}

export function isCardTrialEligible(row: CardTrialEligibilityRow): boolean {
  return hasEligibleHistory(row) && isZeroLengthTrial(toIsoStringOrNull(row.created_at), toIsoStringOrNull(row.trial_at))
}

// Legacy workers set trial_at immediately before creating the Stripe customer.
// Only consider the provisioning window, and require server-side offer proof.
export function isDelayedTrialCandidate(row: CardTrialEligibilityRow): boolean {
  if (!hasEligibleHistory(row) || !row.created_at || !row.trial_at || !row.provisioned_at)
    return false
  const trial = new Date(row.trial_at).getTime()
  const delay = new Date(row.provisioned_at).getTime() - trial
  return trial - new Date(row.created_at).getTime() > ZERO_LENGTH_TRIAL_MAX_MS && delay >= 0 && delay <= ZERO_LENGTH_TRIAL_MAX_MS
}
