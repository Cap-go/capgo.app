/**
 * Paid-ads signups carry `offer = 'trial_card'` (or legacy `offer = 'direct'`) in their
 * auth app metadata. Only these exact values have any effect. Keep in sync with
 * public.generate_org_user_stripe_info_on_org_create().
 */
export const TRIAL_CARD_OFFER = 'trial_card'
export const DIRECT_OFFER = 'direct'

/** Zero-length trial window threshold (paid-ads orgs start with trial_at ~= created_at). */
const ZERO_LENGTH_TRIAL_MAX_MS = 24 * 60 * 60 * 1000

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

/** True when an org was created without a free trial (`trial_at` within 24h of `created_at`). */
export function isZeroLengthTrial(orgCreatedAt: string | null | undefined, trialAt: string | null | undefined): boolean {
  if (!orgCreatedAt || !trialAt)
    return false
  const created = Date.parse(orgCreatedAt)
  const trialEnd = Date.parse(trialAt)
  if (Number.isNaN(created) || Number.isNaN(trialEnd))
    return false
  return Math.abs(trialEnd - created) <= ZERO_LENGTH_TRIAL_MAX_MS
}
