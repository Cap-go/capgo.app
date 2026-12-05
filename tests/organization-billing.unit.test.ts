import { describe, expect, it } from 'vitest'
import { dashboardPlanFit, findPlanLimitUsage, planFitBillingKey, isCreditsOnlyOrg, orgBillingStatusLabelKey, resolveOrgBillingStatus, trialUsagePaceFactor } from '~/utils/organizationBilling'

const visibleOptions = {
  stripeEnabled: true,
  lacksSecurityAccess: false,
  organizationFailed: false,
}

describe('isCreditsOnlyOrg', () => {
  it.concurrent.each([
    ['unpaid, no trial, and credits remain', { paying: false, trial_left: 0, credit_available: 120 }, true],
    ['paying', { paying: true, trial_left: 0, credit_available: 120 }, false],
    ['trial remains', { paying: false, trial_left: 3, credit_available: 120 }, false],
    ['credits are empty', { paying: false, trial_left: 0, credit_available: 0 }, false],
    ['null org', null, false],
  ])('when %s', (_label, org, expected) => {
    expect(isCreditsOnlyOrg(org)).toBe(expected)
  })
})

describe('resolveOrgBillingStatus', () => {
  it.concurrent.each([
    ['stripe is disabled', { stripeEnabled: false }],
    ['security access is missing', { lacksSecurityAccess: true }],
  ])('hides when %s', (_label, options) => {
    expect(resolveOrgBillingStatus({ paying: false, trial_left: 10 }, {
      ...visibleOptions,
      ...options,
    }).kind).toBe('hidden')
  })

  it.concurrent('shows remaining trial days even when stripe status is canceled', () => {
    expect(resolveOrgBillingStatus({
      paying: false,
      trial_left: 14,
      can_use_more: true,
    }, visibleOptions)).toMatchObject({
      kind: 'trial',
      trialDaysLeft: 14,
      tone: 'trial',
      cta: 'go_plans',
    })
  })

  it.concurrent('shows trial over when the trial has ended', () => {
    expect(resolveOrgBillingStatus({
      paying: false,
      trial_left: 0,
      can_use_more: false,
      credit_available: 0,
    }, {
      ...visibleOptions,
      organizationFailed: true,
    })).toMatchObject({
      kind: 'trial_over',
      cta: 'go_plans',
      tone: 'warning',
    })
  })

  it.concurrent('shows plan active for a healthy paid org', () => {
    expect(resolveOrgBillingStatus({
      paying: true,
      trial_left: 0,
      can_use_more: true,
    }, visibleOptions)).toMatchObject({
      kind: 'plan_active',
      cta: 'none',
      tone: 'success',
    })
  })

  it.concurrent('shows using credits for credits-only orgs', () => {
    expect(resolveOrgBillingStatus({
      paying: false,
      trial_left: 0,
      credit_available: 80,
      can_use_more: true,
    }, visibleOptions)).toMatchObject({
      kind: 'using_credits',
      cta: 'go_credits',
    })
  })

  it.concurrent.each([
    ['one day of trial stays trial, not inactive', { paying: false, trial_left: 1, can_use_more: true }, 'trial'],
    ['a trial over its plan without credits', { paying: false, trial_left: 5, can_use_more: false, credit_available: 0 }, 'limit_reached'],
    ['a paid org over quota without credits', { paying: true, trial_left: 0, can_use_more: false, credit_available: 0 }, 'limit_reached'],
    ['a paid org over quota with credits', { paying: true, trial_left: 0, can_use_more: false, credit_available: 40 }, 'limit_reached_credits'],
  ])('resolves %s', (_label, org, kind) => {
    expect(resolveOrgBillingStatus(org, visibleOptions).kind).toBe(kind)
  })

  it.concurrent.each([
    ['a trial over its plan without credits', { paying: false, trial_left: 5, can_use_more: false, credit_available: 0 }, 'critical'],
    ['a paid org over quota without credits', { paying: true, trial_left: 0, can_use_more: false, credit_available: 0 }, 'critical'],
    ['a paid org over quota with credits', { paying: true, trial_left: 0, can_use_more: false, credit_available: 40 }, 'warning'],
  ])('uses the %s tone so a stopped org stands out', (_label, org, tone) => {
    expect(resolveOrgBillingStatus(org, visibleOptions).tone).toBe(tone)
  })

  it.concurrent('warns a trial near its plan limit, keeping the days left', () => {
    expect(resolveOrgBillingStatus({ paying: false, trial_left: 6, can_use_more: true }, {
      ...visibleOptions,
      usage: { mau_percent: 12, storage_percent: 40, build_time_percent: 85.7 },
    })).toMatchObject({
      kind: 'near_limit',
      inTrial: true,
      trialDaysLeft: 6,
      tone: 'warning',
      cta: 'go_plans',
      usageMetric: 'build_time',
      usagePercent: 85,
    })
  })

  it.concurrent('warns a paid org near its plan limit', () => {
    expect(resolveOrgBillingStatus({ paying: true, trial_left: 0, can_use_more: true }, {
      ...visibleOptions,
      usage: { mau_percent: 92, storage_percent: 10, build_time_percent: 0 },
    })).toMatchObject({
      kind: 'near_limit',
      inTrial: false,
      cta: 'go_plans',
      usageMetric: 'mau',
      usagePercent: 92,
    })
  })

  it.concurrent.each([
    ['usage below the threshold', { paying: true, trial_left: 0, can_use_more: true }, { mau_percent: 79.9 }, 'plan_active'],
    ['credits cover the overage', { paying: true, trial_left: 0, can_use_more: true, credit_available: 50 }, { mau_percent: 95 }, 'plan_active'],
    ['a trial already over its plan', { paying: false, trial_left: 4, can_use_more: false }, { build_time_percent: 140 }, 'limit_reached'],
    ['usage is unknown', { paying: false, trial_left: 4, can_use_more: true }, null, 'trial'],
  ])('does not warn when %s', (_label, org, usage, kind) => {
    expect(resolveOrgBillingStatus(org, { ...visibleOptions, usage }).kind).toBe(kind)
  })

  it.concurrent.each([
    ['a trial', { paying: false, trial_left: 4, can_use_more: true }, 'trial'],
    ['a paid org', { paying: true, trial_left: 0, can_use_more: true }, 'plan_active'],
  ])('trusts can_use_more for %s over its plan: credits may already have paid the overage', (_label, org, kind) => {
    expect(resolveOrgBillingStatus(org, { ...visibleOptions, usage: { mau_percent: 378, build_time_percent: 85 } }).kind).toBe(kind)
  })
})

describe('findPlanLimitUsage', () => {
  it.concurrent('picks the most used metric from the near-limit threshold', () => {
    expect(findPlanLimitUsage({ storage_percent: 99.9, build_time_percent: 81 })).toEqual({ level: 'near', metric: 'storage', percent: 99 })
    expect(findPlanLimitUsage({ mau_percent: 100 })).toEqual({ level: 'near', metric: 'mau', percent: 100 })
    expect(findPlanLimitUsage({ mau_percent: 79.9 })).toBeNull()
  })

  it.concurrent('reports usage past the plan as over', () => {
    expect(findPlanLimitUsage({ storage_percent: 130, build_time_percent: 85 })).toEqual({ level: 'over', metric: 'storage', percent: 130 })
  })

  it.concurrent('ignores missing and non-finite values', () => {
    expect(findPlanLimitUsage({ mau_percent: Number.NaN, build_time_percent: null })).toBeNull()
  })
})

describe('orgBillingStatusLabelKey', () => {
  it.concurrent.each([
    ['near_limit', true, 'trial-limit-almost-reached'],
    ['near_limit', false, 'plan-limit-almost-reached'],
    ['limit_reached', true, 'trial-limit-reached'],
    ['limit_reached', false, 'plan-limit-reached'],
  ] as const)('%s (trial: %s) uses %s', (kind, inTrial, key) => {
    expect(orgBillingStatusLabelKey(kind, inTrial)).toBe(key)
  })
})

describe('trialUsagePaceFactor', () => {
  const cycle = { subscription_start: '2026-12-01T00:00:00Z', subscription_end: '2026-12-31T00:00:00Z' }
  const day7 = Date.parse('2026-12-07T12:00:00Z')

  it('scales a running trial to its whole cycle', () => {
    expect(trialUsagePaceFactor({ paying: false, trial_left: 8, ...cycle }, day7)).toBeCloseTo(30 / 7)
  })

  it.each([
    ['a paying org', { paying: true, trial_left: 0 }],
    ['an org after its trial', { paying: false, trial_left: 0 }],
  ])('keeps usage as is for %s', (_label, org) => {
    expect(trialUsagePaceFactor({ ...org, ...cycle }, day7)).toBe(1)
  })

  it('keeps usage as is without an org', () => {
    expect(trialUsagePaceFactor(undefined, day7)).toBe(1)
  })
})

describe('dashboardPlanFit', () => {
  it('sizes the plan from the org cycle at the trial pace', () => {
    const org = { paying: false, trial_left: 8, subscription_start: '2026-12-01T00:00:00Z', subscription_end: '2026-12-31T00:00:00Z' }
    expect(dashboardPlanFit(org)).toEqual({ cycleStart: org.subscription_start, paceFactor: trialUsagePaceFactor(org) })
    expect(dashboardPlanFit(undefined)).toEqual({ cycleStart: null, paceFactor: 1 })
  })
})

describe('planFitBillingKey', () => {
  const cycle = { subscription_start: '2026-12-01T00:00:00Z', subscription_end: '2026-12-31T00:00:00Z' }

  it('keeps the key while trial days count down', () => {
    expect(planFitBillingKey({ paying: false, trial_left: 8, ...cycle })).toBe(planFitBillingKey({ paying: false, trial_left: 7, ...cycle }))
  })

  it('changes the key when the trial starts paying or the cycle moves', () => {
    const trial = planFitBillingKey({ paying: false, trial_left: 8, ...cycle })
    expect(planFitBillingKey({ paying: true, trial_left: 8, ...cycle })).not.toBe(trial)
    expect(planFitBillingKey({ paying: false, trial_left: 8, ...cycle, subscription_start: '2026-12-31T00:00:00Z' })).not.toBe(trial)
  })
})
