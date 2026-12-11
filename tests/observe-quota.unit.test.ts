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
        metric_percent: 99.99,
        percent: '90',
        threshold: 90,
      }),
      'org-1',
      'org-1',
      '0 0 1 * *',
      expect.anything(),
      'admins_and_billing',
    )
  })

  it('sends deduped monthly alerts only when a threshold is reached', async () => {
    const below = evaluateObserveQuota(100_000, 500_000)
    expect(await notifyObserveQuotaThreshold(makeContext(), 'org-1', below, {} as any)).toBe(false)
    expect(mocks.sendNotifToOrgMembers).not.toHaveBeenCalled()

    const at90 = evaluateObserveQuota(460_000, 500_000)
    expect(await notifyObserveQuotaThreshold(makeContext(), 'org-1', at90, {} as any)).toBe(true)
    expect(mocks.sendNotifToOrgMembers).toHaveBeenCalledWith(
      expect.anything(),
      OBSERVE_QUOTA_ALERT_EVENTS[90],
      'usage_limit',
      expect.objectContaining({
        metric: 'observe_events',
        threshold: 90,
        events_used: 460_000,
        plan_allowance: 500_000,
        overage_events: 0,
        plans_url: 'https://console.capgo.app/settings/organization/plans?oid=org-1',
      }),
      'org-1',
      'org-1',
      '0 0 1 * *',
      expect.anything(),
      'admins_and_billing',
    )
    expect(mocks.sendEventToTracking).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({
      event: 'Observe usage reached 90% of plan allowance',
      user_id: 'org-1',
      groups: { organization: 'org-1' },
    }))
  })
})
