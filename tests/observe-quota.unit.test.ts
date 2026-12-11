import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  sendNotifToOrgMembers: vi.fn(async () => true),
  sendEventToTracking: vi.fn(async () => undefined),
}))

vi.mock('../supabase/functions/_backend/utils/org_email_notifications.ts', () => ({
  sendNotifToOrgMembers: mocks.sendNotifToOrgMembers,
}))

vi.mock('../supabase/functions/_backend/utils/tracking.ts', () => ({
  sendEventToTracking: mocks.sendEventToTracking,
}))

vi.mock('../supabase/functions/_backend/utils/utils.ts', () => ({
  getEnv: vi.fn((_c: unknown, key: string) => key === 'WEBAPP_URL' ? 'https://console.capgo.app' : ''),
}))

const {
  evaluateObserveQuota,
  notifyObserveQuotaThreshold,
  OBSERVE_QUOTA_ALERT_EVENTS,
  resolveObserveOverPlanEvent,
  resolveObservePlanAllowance,
} = await import('../supabase/functions/_backend/utils/observe_quota.ts')

function makeContext() {
  return { get: (key: string) => key === 'requestId' ? 'req-observe-quota' : undefined } as any
}

beforeEach(() => {
  vi.clearAllMocks()
  mocks.sendNotifToOrgMembers.mockResolvedValue(true)
})

describe('observe_events quota evaluation', () => {
  it('resolves plan allowances from DB column or published fallback', () => {
    expect(resolveObservePlanAllowance({ name: 'Solo', observe_events: 500_000 })).toBe(500_000)
    expect(resolveObservePlanAllowance({ name: 'Maker', observe_events: 0 })).toBe(3_000_000)
    expect(resolveObservePlanAllowance({ name: 'Team' })).toBe(20_000_000)
    expect(resolveObservePlanAllowance({ name: 'Enterprise' })).toBe(600_000_000)
    expect(resolveObservePlanAllowance({ name: 'Unknown' })).toBe(0)
  })

  it('evaluates 50/70/90/100% thresholds and overage events accurately', () => {
    expect(evaluateObserveQuota(200_000, 500_000)).toEqual({
      eventsUsed: 200_000,
      planAllowance: 500_000,
      usagePercent: 40,
      threshold: null,
      overageEvents: 0,
      exceeded: false,
    })

    expect(evaluateObserveQuota(250_000, 500_000)).toMatchObject({ usagePercent: 50, threshold: 50, overageEvents: 0, exceeded: false })
    expect(evaluateObserveQuota(350_000, 500_000)).toMatchObject({ usagePercent: 70, threshold: 70, overageEvents: 0, exceeded: false })
    expect(evaluateObserveQuota(450_000, 500_000)).toMatchObject({ usagePercent: 90, threshold: 90, overageEvents: 0, exceeded: false })
    expect(evaluateObserveQuota(500_000, 500_000)).toMatchObject({ usagePercent: 100, threshold: 100, overageEvents: 0, exceeded: true })
    expect(evaluateObserveQuota(620_000, 500_000)).toMatchObject({ usagePercent: 124, threshold: 100, overageEvents: 120_000, exceeded: true })
  })

  it('does not cross thresholds early due to percentage rounding', async () => {
    expect(evaluateObserveQuota(249_999, 500_000)).toEqual({
      eventsUsed: 249_999,
      planAllowance: 500_000,
      usagePercent: 49.99,
      threshold: null,
      overageEvents: 0,
      exceeded: false,
    })

    expect(evaluateObserveQuota(349_999, 500_000)).toEqual({
      eventsUsed: 349_999,
      planAllowance: 500_000,
      usagePercent: 69.99,
      threshold: 50,
      overageEvents: 0,
      exceeded: false,
    })

    expect(evaluateObserveQuota(449_999, 500_000)).toEqual({
      eventsUsed: 449_999,
      planAllowance: 500_000,
      usagePercent: 89.99,
      threshold: 70,
      overageEvents: 0,
      exceeded: false,
    })

    const justBelowCap = evaluateObserveQuota(499_999, 500_000)
    expect(justBelowCap).toEqual({
      eventsUsed: 499_999,
      planAllowance: 500_000,
      usagePercent: 99.99,
      threshold: 90,
      overageEvents: 0,
      exceeded: false,
    })

    expect(await notifyObserveQuotaThreshold(makeContext(), 'org-1', justBelowCap, {} as any)).toBe(true)
    expect(mocks.sendNotifToOrgMembers).toHaveBeenCalledWith(
      expect.anything(),
      OBSERVE_QUOTA_ALERT_EVENTS[90],
      'usage_limit',
      expect.objectContaining({
        metric: 'observe_events',
        metric_percent: 99.99,
        percent: '90',
        threshold: 90,
      }),
      'org-1',
      'org-1:observe_events',
      '0 0 1 * *',
      expect.anything(),
      'admins_and_billing',
    )
  })

  it('reuses Bento Billing warning events for 50%, 70%, and 90% thresholds', async () => {
    const below = evaluateObserveQuota(100_000, 500_000)
    expect(await notifyObserveQuotaThreshold(makeContext(), 'org-1', below, {} as any)).toBe(false)
    expect(mocks.sendNotifToOrgMembers).not.toHaveBeenCalled()

    const cases = [
      { used: 250_000, threshold: 50 as const, eventName: 'user:usage_50_percent_of_plan', isTrial: false },
      { used: 350_000, threshold: 70 as const, eventName: 'user:usage_70_percent_of_plan', isTrial: true },
      { used: 460_000, threshold: 90 as const, eventName: 'user:usage_90_percent_of_plan', isTrial: false },
    ]

    for (const testCase of cases) {
      vi.clearAllMocks()
      mocks.sendNotifToOrgMembers.mockResolvedValue(true)

      const evaluation = evaluateObserveQuota(testCase.used, 500_000)
      expect(await notifyObserveQuotaThreshold(
        makeContext(),
        'org-1',
        evaluation,
        {} as any,
        { planName: 'Solo', isTrial: testCase.isTrial },
      )).toBe(true)

      expect(OBSERVE_QUOTA_ALERT_EVENTS[testCase.threshold]).toBe(testCase.eventName)
      expect(mocks.sendNotifToOrgMembers).toHaveBeenCalledWith(
        expect.anything(),
        testCase.eventName,
        'usage_limit',
        {
          metric: 'observe_events',
          metric_percent: evaluation.usagePercent,
          percent: String(testCase.threshold),
          threshold: testCase.threshold,
          events_used: testCase.used,
          plan_allowance: 500_000,
          overage_events: 0,
          plans_url: 'https://console.capgo.app/settings/organization/plans?oid=org-1',
          plan_name: 'Solo',
          is_trial: testCase.isTrial ? 'true' : 'false',
        },
        'org-1',
        'org-1:observe_events',
        '0 0 1 * *',
        expect.anything(),
        'admins_and_billing',
      )
      expect(mocks.sendEventToTracking).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({
        event: `Observe usage reached ${testCase.threshold}% of plan allowance`,
        user_id: 'org-1',
        groups: { organization: 'org-1' },
      }))
    }
  })

  it('resolves over-plan Billing events by current plan and event volume', () => {
    expect(resolveObserveOverPlanEvent('Solo', 600_000)).toEqual({
      eventName: 'user:upgrade_to_maker',
      bestPlan: 'Maker',
      bestPlanKey: 'maker',
    })
    expect(resolveObserveOverPlanEvent('Solo', 5_000_000)).toEqual({
      eventName: 'user:upgrade_to_team',
      bestPlan: 'Team',
      bestPlanKey: 'team',
    })
    expect(resolveObserveOverPlanEvent('Solo', 25_000_000)).toEqual({
      eventName: 'user:upgrade_to_enterprise',
      bestPlan: 'Enterprise',
      bestPlanKey: 'enterprise',
    })
    expect(resolveObserveOverPlanEvent('Maker', 4_000_000)).toEqual({
      eventName: 'user:upgrade_to_team',
      bestPlan: 'Team',
      bestPlanKey: 'team',
    })
    expect(resolveObserveOverPlanEvent('Team', 25_000_000)).toEqual({
      eventName: 'user:upgrade_to_enterprise',
      bestPlan: 'Enterprise',
      bestPlanKey: 'enterprise',
    })
    expect(resolveObserveOverPlanEvent('Enterprise', 700_000_000)).toEqual({
      eventName: 'user:enterprise_above_plan',
      bestPlan: 'Enterprise',
      bestPlanKey: 'enterprise',
    })
    expect(resolveObserveOverPlanEvent('  enterprise  ', 600_000_000)).toEqual({
      eventName: 'user:enterprise_above_plan',
      bestPlan: 'Enterprise',
      bestPlanKey: 'enterprise',
    })
    expect(resolveObserveOverPlanEvent(undefined, 600_000)).toEqual({
      eventName: 'user:upgrade_to_maker',
      bestPlan: 'Maker',
      bestPlanKey: 'maker',
    })
    expect(resolveObserveOverPlanEvent(null, 5_000_000)).toEqual({
      eventName: 'user:upgrade_to_team',
      bestPlan: 'Team',
      bestPlanKey: 'team',
    })
    expect(resolveObserveOverPlanEvent('Custom', 25_000_000)).toEqual({
      eventName: 'user:upgrade_to_enterprise',
      bestPlan: 'Enterprise',
      bestPlanKey: 'enterprise',
    })
  })

  it('reuses Bento Billing over-plan events at 100% with weekly dedup and template fields', async () => {
    const cases = [
      {
        planName: 'Solo',
        allowance: 500_000,
        used: 600_000,
        isTrial: false,
        eventName: 'user:upgrade_to_maker',
        bestPlan: 'Maker',
        bestPlanKey: 'maker',
      },
      {
        planName: 'Solo',
        allowance: 500_000,
        used: 5_000_000,
        isTrial: true,
        eventName: 'user:upgrade_to_team',
        bestPlan: 'Team',
        bestPlanKey: 'team',
      },
      {
        planName: 'Solo',
        allowance: 500_000,
        used: 25_000_000,
        isTrial: false,
        eventName: 'user:upgrade_to_enterprise',
        bestPlan: 'Enterprise',
        bestPlanKey: 'enterprise',
      },
      {
        planName: 'Maker',
        allowance: 3_000_000,
        used: 4_000_000,
        isTrial: false,
        eventName: 'user:upgrade_to_team',
        bestPlan: 'Team',
        bestPlanKey: 'team',
      },
      {
        planName: 'Team',
        allowance: 20_000_000,
        used: 25_000_000,
        isTrial: false,
        eventName: 'user:upgrade_to_enterprise',
        bestPlan: 'Enterprise',
        bestPlanKey: 'enterprise',
      },
      {
        planName: 'Enterprise',
        allowance: 600_000_000,
        used: 700_000_000,
        isTrial: false,
        eventName: 'user:enterprise_above_plan',
        bestPlan: 'Enterprise',
        bestPlanKey: 'enterprise',
      },
    ]

    for (const testCase of cases) {
      vi.clearAllMocks()
      mocks.sendNotifToOrgMembers.mockResolvedValue(true)

      const evaluation = evaluateObserveQuota(testCase.used, testCase.allowance)
      expect(await notifyObserveQuotaThreshold(
        makeContext(),
        'org-1',
        evaluation,
        {} as any,
        { planName: testCase.planName, isTrial: testCase.isTrial },
      )).toBe(true)

      expect(mocks.sendNotifToOrgMembers).toHaveBeenCalledWith(
        expect.anything(),
        testCase.eventName,
        'usage_limit',
        {
          metric: 'observe_events',
          metric_percent: evaluation.usagePercent,
          percent: '100',
          threshold: 100,
          events_used: testCase.used,
          plan_allowance: testCase.allowance,
          overage_events: testCase.used - testCase.allowance,
          observe_events_exceeded: 'true',
          best_plan: testCase.bestPlanKey,
          best_name: testCase.bestPlan,
          plan_name: testCase.planName,
          is_trial: testCase.isTrial ? 'true' : 'false',
          plans_url: 'https://console.capgo.app/settings/organization/plans?oid=org-1',
        },
        'org-1',
        'org-1:observe_events',
        '0 0 * * 1',
        expect.anything(),
        'admins_and_billing',
      )
    }
  })

  it('keeps options optional at 100% and omits plan_name when not provided', async () => {
    const exceeded = evaluateObserveQuota(600_000, 500_000)
    expect(await notifyObserveQuotaThreshold(makeContext(), 'org-1', exceeded, {} as any)).toBe(true)

    expect(mocks.sendNotifToOrgMembers).toHaveBeenCalledWith(
      expect.anything(),
      'user:upgrade_to_maker',
      'usage_limit',
      {
        metric: 'observe_events',
        metric_percent: 120,
        percent: '100',
        threshold: 100,
        events_used: 600_000,
        plan_allowance: 500_000,
        overage_events: 100_000,
        observe_events_exceeded: 'true',
        best_plan: 'maker',
        best_name: 'Maker',
        is_trial: 'false',
        plans_url: 'https://console.capgo.app/settings/organization/plans?oid=org-1',
      },
      'org-1',
      'org-1:observe_events',
      '0 0 * * 1',
      expect.anything(),
      'admins_and_billing',
    )
  })
})
