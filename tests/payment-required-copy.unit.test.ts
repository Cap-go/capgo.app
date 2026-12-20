import { describe, expect, it } from 'vitest'
import { canOfferTrialBankTransfer, isDirectOfferMetadata, isZeroLengthTrial, onboardingPlanSubtitleKey, requireTrialEligibility, resolveBillingPaidAt, resolveUnpaidCopyVariant, shouldShowExpiredTrialCopy, shouldShowExpiredTrialPlansState, shouldShowPlanFailureBanner } from '../src/services/paymentRequired'

describe('payment required copy', () => {
  it.each([null, { scheduled: false }, { scheduled: true }])('rejects legacy billing responses before checkout or confirmation for %j', (plan) => {
    expect(() => requireTrialEligibility({ plan })).toThrow('Unable to verify trial eligibility')
  })

  it('uses explicit trial verdicts and rejects a conflicting scheduled plan', () => {
    expect(requireTrialEligibility({ plan: null, requiresCardForTrial: true })).toBe(true)
    expect(requireTrialEligibility({ plan: null, requiresCardForTrial: false })).toBe(false)
    expect(requireTrialEligibility({ plan: { scheduled: true }, requiresCardForTrial: false })).toBe(false)
    expect(() => requireTrialEligibility({ plan: { scheduled: true }, requiresCardForTrial: true })).toThrow('Unable to verify trial eligibility')
  })

  it('withholds annual invoices during pending or failed history and for card-required trials', () => {
    expect(canOfferTrialBankTransfer(undefined, false)).toBe(false)
    expect(canOfferTrialBankTransfer(null, true)).toBe(false)
    expect(canOfferTrialBankTransfer(null, false)).toBe(true)
    expect(canOfferTrialBankTransfer('2026-10-01', false)).toBe(true)
  })

  it.concurrent('shows expired-trial copy for a never-paid web organization', () => {
    expect(shouldShowExpiredTrialCopy(false, null)).toBe(true)
  })

  it.concurrent('treats a missing billing relation as never paid', () => {
    expect(resolveBillingPaidAt(null)).toBe(null)
  })

  it.concurrent('keeps subscription copy for a previously paid web organization', () => {
    expect(shouldShowExpiredTrialCopy(false, '2026-01-15T12:00:00.000Z')).toBe(false)
  })

  it.concurrent('keeps existing copy while billing history is unresolved', () => {
    expect(shouldShowExpiredTrialCopy(false, undefined)).toBe(false)
  })

  it.concurrent('never shows purchase-oriented trial copy in the native app', () => {
    expect(shouldShowExpiredTrialCopy(true, null)).toBe(false)
  })

  it.concurrent('shows the plans-page state only for an expired never-paid organization', () => {
    expect(shouldShowExpiredTrialPlansState(true, false, null)).toBe(true)
    expect(shouldShowExpiredTrialPlansState(false, false, null)).toBe(false)
    expect(shouldShowExpiredTrialPlansState(true, false, '2026-01-15T12:00:00.000Z')).toBe(false)
    expect(shouldShowExpiredTrialPlansState(true, false, undefined)).toBe(false)
  })

  it.concurrent('keeps the plans failure banner neutral while billing history loads', () => {
    expect(shouldShowPlanFailureBanner(true, false, undefined)).toBe(false)
  })

  it.concurrent('shows the plans failure banner only for resolved non-trial failures', () => {
    expect(shouldShowPlanFailureBanner(true, false, null)).toBe(false)
    expect(shouldShowPlanFailureBanner(true, false, '2026-01-15T12:00:00.000Z')).toBe(true)
    expect(shouldShowPlanFailureBanner(false, false, '2026-01-15T12:00:00.000Z')).toBe(false)
    expect(shouldShowPlanFailureBanner(true, true, undefined)).toBe(true)
    expect(shouldShowPlanFailureBanner(true, false, undefined, true)).toBe(true)
  })

  it.concurrent('detects orgs created without a free trial', () => {
    const createdAt = '2026-10-20T12:00:00.000Z'
    expect(isZeroLengthTrial(createdAt, '2026-10-20T12:00:00.500Z')).toBe(true)
    expect(isZeroLengthTrial(createdAt, '2026-10-20T11:59:59.000Z')).toBe(true)
    expect(isZeroLengthTrial(createdAt, '2026-11-04T12:00:00.000Z')).toBe(false)
    // A trial end far before creation is not a skipped trial either.
    expect(isZeroLengthTrial(createdAt, '2026-01-01T00:00:00.000Z')).toBe(false)
    expect(isZeroLengthTrial(createdAt, null)).toBe(false)
    expect(isZeroLengthTrial(null, '2026-10-20T12:00:00.000Z')).toBe(false)
    expect(isZeroLengthTrial(createdAt, 'not-a-date')).toBe(false)
  })

  it.concurrent('detects direct-offer metadata only for the exact offer value', () => {
    expect(isDirectOfferMetadata({ offer: 'direct' })).toBe(true)
    expect(isDirectOfferMetadata({ offer: 'other' })).toBe(false)
    expect(isDirectOfferMetadata({})).toBe(false)
    expect(isDirectOfferMetadata(null)).toBe(false)
    expect(isDirectOfferMetadata(undefined)).toBe(false)
  })

  it.concurrent('selects unpaid copy only when organization history confirms a skipped trial', () => {
    expect(resolveUnpaidCopyVariant({ isNative: false, paidAt: null, trialSkipped: true })).toBe('no_trial')
  })

  it.concurrent('keeps expired-trial copy for a never-paid org that had a trial', () => {
    expect(resolveUnpaidCopyVariant({ isNative: false, paidAt: null, trialSkipped: false })).toBe('expired_trial')
  })

  it.concurrent('keeps lapsed-subscription copy for previously paid orgs and while billing is unresolved', () => {
    expect(resolveUnpaidCopyVariant({ isNative: false, paidAt: '2026-01-15T12:00:00.000Z', trialSkipped: false })).toBe('lapsed')
    expect(resolveUnpaidCopyVariant({ isNative: false, paidAt: undefined, trialSkipped: false })).toBe('lapsed')
  })

  it.concurrent('keeps native copy in the native app even when a trial was skipped', () => {
    expect(resolveUnpaidCopyVariant({ isNative: true, paidAt: null, trialSkipped: true })).toBe('native')
  })

  it.concurrent('selects the no-trial onboarding plan subtitle for direct-offer users', () => {
    expect(onboardingPlanSubtitleKey({ isInvite: false, isDirectOfferUser: false })).toBe('ai-onboarding-plan-subtitle')
    expect(onboardingPlanSubtitleKey({ isInvite: true, isDirectOfferUser: false })).toBe('invite-onboarding-plan-subtitle')
    expect(onboardingPlanSubtitleKey({ isInvite: false, isDirectOfferUser: true })).toBe('ai-onboarding-plan-subtitle-no-trial')
    expect(onboardingPlanSubtitleKey({ isInvite: true, isDirectOfferUser: true })).toBe('invite-onboarding-plan-subtitle-no-trial')
  })
})
