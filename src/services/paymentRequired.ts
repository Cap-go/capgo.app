export { isCardTrialEligible, isDelayedTrialCandidate, isDirectOfferMetadata, isZeroLengthTrial } from '../../supabase/functions/_backend/utils/direct_offer_metadata.ts'

export function resolveBillingPaidAt(stripeInfo: { paid_at: string | null } | null): string | null {
  return stripeInfo?.paid_at ?? null
}

export function shouldShowExpiredTrialCopy(isNative: boolean, paidAt: string | null | undefined): boolean {
  return !isNative && paidAt === null
}

export function shouldShowExpiredTrialPlansState(currentOrganizationFailed: boolean, isNative: boolean, paidAt: string | null | undefined): boolean {
  return currentOrganizationFailed && shouldShowExpiredTrialCopy(isNative, paidAt)
}

export function shouldShowPlanFailureBanner(
  currentOrganizationFailed: boolean,
  isNative: boolean,
  paidAt: string | null | undefined,
  billingLookupFailed = false,
): boolean {
  return currentOrganizationFailed
    && (isNative || billingLookupFailed || paidAt !== undefined)
    && !shouldShowExpiredTrialPlansState(currentOrganizationFailed, isNative, paidAt)
}

export type UnpaidCopyVariant = 'no_trial' | 'expired_trial' | 'lapsed' | 'native'

export type OnboardingPlanSubtitleKey
  = | 'ai-onboarding-plan-subtitle'
    | 'ai-onboarding-plan-subtitle-no-trial'
    | 'invite-onboarding-plan-subtitle'
    | 'invite-onboarding-plan-subtitle-no-trial'

/**
 * Copy variant for unpaid-org surfaces. Does not change gating.
 * Fresh orgs that never had a trial (`trialSkipped`) see "choose a plan to
 * start shipping". Expired trials and lapsed subscriptions keep their existing
 * copy. While billing history is still loading or a lookup failed, keep the
 * existing lapsed copy. Account metadata is not used here; after history
 * resolves, only the organization signal decides.
 */
export function resolveUnpaidCopyVariant(options: {
  isNative: boolean
  paidAt: string | null | undefined
  trialSkipped: boolean
}): UnpaidCopyVariant {
  if (options.isNative)
    return 'native'
  if (options.trialSkipped)
    return 'no_trial'
  if (options.paidAt === null)
    return 'expired_trial'
  return 'lapsed'
}

/** Plan-step subtitle for AI or invite onboarding. Direct-offer users never see trial copy. */
export function onboardingPlanSubtitleKey(options: {
  isInvite: boolean
  isDirectOfferUser: boolean
}): OnboardingPlanSubtitleKey {
  if (options.isDirectOfferUser) {
    return options.isInvite
      ? 'invite-onboarding-plan-subtitle-no-trial'
      : 'ai-onboarding-plan-subtitle-no-trial'
  }
  return options.isInvite
    ? 'invite-onboarding-plan-subtitle'
    : 'ai-onboarding-plan-subtitle'
}

// An undefined paidAt means history is pending or failed. Neither permits
// an invoice checkout that could bypass a card-required trial.
export function canOfferTrialBankTransfer(paidAt: string | null | undefined, trialSkipped: boolean) {
  return paidAt !== undefined && !trialSkipped
}

// Older billing servers return a card and plan without checking trial eligibility.
// Neither an immediate checkout nor an activation confirmation is safe in that case.
export function requireTrialEligibility(response: { requiresCardForTrial?: boolean, plan: { scheduled: boolean } | null }) {
  if (typeof response.requiresCardForTrial !== 'boolean' || (response.plan?.scheduled && response.requiresCardForTrial))
    throw new Error('Unable to verify trial eligibility')
  return response.requiresCardForTrial
}
