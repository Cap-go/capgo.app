import { describe, expect, it } from 'vitest'
import { evaluateTwoProportionExperiment, normalTwoSidedPValue } from '../scripts/evaluate-conversion-experiments'

describe('evaluate-conversion-experiments', () => {
  it('computes accurate two-sided normal p-values', () => {
    expect(normalTwoSidedPValue(0)).toBe(1)
    expect(normalTwoSidedPValue(1.96)).toBeCloseTo(0.05, 2)
    expect(normalTwoSidedPValue(2.576)).toBeCloseTo(0.01, 2)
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
})
