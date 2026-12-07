import { describe, expect, it } from 'vitest'
import {
  buildOrgAppCreatedWithinWindowSql,
  buildOrgPaidWithinWindowSql,
  evaluateTwoProportionExperiment,
  normalTwoSidedPValue,
  PAID_OBSERVATION_WINDOW_DAYS,
  summarizeMaturedCohort,
} from '../scripts/evaluate-conversion-experiments'

describe('evaluate-conversion-experiments', () => {
  it('computes accurate two-sided normal p-values', () => {
    expect(normalTwoSidedPValue(0)).toBe(1)
    expect(normalTwoSidedPValue(1.96)).toBeCloseTo(0.05, 2)
    expect(normalTwoSidedPValue(2.576)).toBeCloseTo(0.01, 2)
  })

  it('excludes still-trialing users from matured cohort counts and avoids premature KILL decisions', () => {
    const now = new Date('2026-12-12T00:00:00.000Z')
    const fiveDaysAgo = '2026-12-07T00:00:00.000Z'
    const trialingArm = Array.from({ length: 300 }, () => ({
      signedUpAt: fiveDaysAgo,
      convertedAt: null,
    }))
    const controlSummary = summarizeMaturedCohort(trialingArm, PAID_OBSERVATION_WINDOW_DAYS, now)
    const treatmentSummary = summarizeMaturedCohort(trialingArm, PAID_OBSERVATION_WINDOW_DAYS, now)

    expect(controlSummary).toEqual({ maturedUsers: 0, maturedConversions: 0, immatureUsers: 300 })
    const res = evaluateTwoProportionExperiment({
      experiment: 'getting_started_milestone_lockin',
      category: 'paid',
      observationWindowDays: PAID_OBSERVATION_WINDOW_DAYS,
      immatureControlUsers: controlSummary.immatureUsers,
      immatureTreatmentUsers: treatmentSummary.immatureUsers,
      control: { users: controlSummary.maturedUsers, conversions: controlSummary.maturedConversions },
      treatment: { users: treatmentSummary.maturedUsers, conversions: treatmentSummary.maturedConversions },
      minSamplePerArm: 250,
    })
    expect(res.decision).toBe('CONTINUE_RUNNING')
    expect(res.reason).toContain('300 control, 300 treatment still in 16d observation window')
  })

  it('counts matured conversions strictly inside [signedUpAt, signedUpAt + observationWindowDays]', () => {
    const now = new Date('2026-12-27T00:00:00.000Z')
    const signedUpAt = '2026-12-07T00:00:00.000Z' // 20 days before now (>= 16d matured)
    const summary = summarizeMaturedCohort([
      { signedUpAt, convertedAt: '2026-12-22T12:00:00.000Z' }, // +15.5d -> inside 16d window
      { signedUpAt, convertedAt: '2026-12-26T00:00:00.000Z' }, // +19d -> outside 16d window
      { signedUpAt, convertedAt: null }, // matured non-converter
      { signedUpAt: '2026-12-20T00:00:00.000Z', convertedAt: '2026-12-21T00:00:00.000Z' }, // only 7d old -> immature
    ], PAID_OBSERVATION_WINDOW_DAYS, now)

    expect(summary).toEqual({ maturedUsers: 3, maturedConversions: 1, immatureUsers: 1 })
  })

  it('returns CONTINUE_RUNNING when sample size is below minSamplePerArm without severe harm', () => {
    const res = evaluateTwoProportionExperiment({
      experiment: 'fast_first_app_onboarding',
      category: 'paid',
      control: { users: 80, conversions: 45 },
      treatment: { users: 82, conversions: 56 },
      minSamplePerArm: 200,
    })
    expect(res.decision).toBe('CONTINUE_RUNNING')
  })

  it('returns KEEP when minSamplePerArm is met with statistically significant positive lift', () => {
    const res = evaluateTwoProportionExperiment({
      experiment: 'fast_first_app_onboarding',
      category: 'paid',
      control: { users: 220, conversions: 121 }, // 55.0%
      treatment: { users: 220, conversions: 165 }, // 75.0%
      minSamplePerArm: 200,
    })
    expect(res.decision).toBe('KEEP')
    expect(res.pValueTwoSided).toBeLessThan(0.01)
  })

  it('returns KILL early on severe statistically significant regression once >= 100 per arm', () => {
    const res = evaluateTwoProportionExperiment({
      experiment: 'plans_annual_payg_clarity',
      category: 'paid',
      control: { users: 140, conversions: 35 }, // 25.0%
      treatment: { users: 140, conversions: 14 }, // 10.0%
      minSamplePerArm: 250,
    })
    expect(res.decision).toBe('KILL')
    expect(res.pValueTwoSided).toBeLessThan(0.02)
  })

  it('returns KILL when minSamplePerArm is reached without statistically significant lift', () => {
    const res = evaluateTwoProportionExperiment({
      experiment: 'getting_started_milestone_lockin',
      category: 'paid',
      control: { users: 260, conversions: 26 },
      treatment: { users: 260, conversions: 28 },
      minSamplePerArm: 250,
    })
    expect(res.decision).toBe('KILL')
  })

  it('preserves historical app creation and payment checks across deleted/archived apps and credit top-ups', () => {
    const bounded = buildOrgAppCreatedWithinWindowSql('o', 'u.created_at', 'specs.window_days')
    expect(bounded).toContain('public.apps')
    expect(bounded).toContain('public.deleted_apps')
    expect(bounded).toContain('public.old_apps')
    expect(bounded).toContain('public.audit_logs')
    expect(bounded).toContain('al.table_name = \'apps\'')
    expect(bounded).toContain('al.operation = \'INSERT\'')
    expect(bounded).toContain('specs.window_days')

    const unbounded = buildOrgAppCreatedWithinWindowSql('o', 'expanded.created_at')
    expect(unbounded).toContain('public.deleted_apps')
    expect(unbounded).not.toContain('make_interval')

    const paidSql = buildOrgPaidWithinWindowSql('expanded.id', 'expanded.created_at', '16')
    expect(paidSql).toContain('public.stripe_info')
    expect(paidSql).toContain('public.usage_credit_grants')
  })
})
