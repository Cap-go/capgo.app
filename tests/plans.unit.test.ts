import { beforeEach, describe, expect, it, vi } from 'vitest'
import { mockPgClient, mockPgExecutor } from './support/reylo-mock-client.ts'
const orgUuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`

const {
  checkExpiringPaymentMethodForOrgMock,
  cloudlogErrMock,
  cloudlogMock,
  getCurrentPlanNameOrgMock,
  getPlanUsageAndFitUncachedMock,
  getPlanUsagePercentMock,
  isGoodPlanOrgMock,
  isOnboardedOrgMock,
  isOnboardingNeededMock,
  isStripeConfiguredMock,
  getTotalStatsMock,
  isTrialOrgMock,
  getPgClientMock,
  maybeAutoTopUpCreditsMock,
  queuedCronStatOrgMock,
  isGoodPlanAfterRefreshMock,
  rpcMock,
  sendEventToTrackingMock,
  sendNotifToOrgMembersMock,
  sendNotifToOrgMembersOnceMock,
  stripeInfoUpdatesMock,
  supabaseAdminMock,
  syncSubscriptionDataMock,
  terminalSecondsMock,
} = vi.hoisted(() => ({
  checkExpiringPaymentMethodForOrgMock: vi.fn(async (): Promise<{ status: 'notified', bucket: number } | { status: 'skipped', bucket: null } | { status: 'failed', bucket: number | null, error: unknown }> => ({ status: 'skipped', bucket: null })),
  cloudlogErrMock: vi.fn(),
  cloudlogMock: vi.fn(),
  getCurrentPlanNameOrgMock: vi.fn(async (_c?: unknown, _orgId?: string): Promise<string> => 'Solo'),
  getPlanUsageAndFitUncachedMock: vi.fn(),
  getPlanUsagePercentMock: vi.fn(),
  isGoodPlanOrgMock: vi.fn(async () => false),
  isOnboardedOrgMock: vi.fn(async (_c: unknown, orgId: string) => !orgId.startsWith('00000000-0000-4000-8001-') && !orgId.startsWith('00000000-0000-4000-8002-')),
  isOnboardingNeededMock: vi.fn(async (_c: unknown, orgId: string) => orgId.startsWith('00000000-0000-4000-8001-') || orgId.startsWith('00000000-0000-4000-8002-')),
  isStripeConfiguredMock: vi.fn(() => true),
  getTotalStatsMock: vi.fn(),
  isTrialOrgMock: vi.fn(async () => 0),
  getPgClientMock: vi.fn(async () => ({})),
  maybeAutoTopUpCreditsMock: vi.fn(async () => false),
  queuedCronStatOrgMock: vi.fn(),
  isGoodPlanAfterRefreshMock: vi.fn(() => true),
  rpcMock: vi.fn(),
  sendEventToTrackingMock: vi.fn(async () => undefined),
  sendNotifToOrgMembersMock: vi.fn(async () => true),
  sendNotifToOrgMembersOnceMock: vi.fn(async (_c: unknown, _event: string, _pref: string, _data: unknown, orgId: string) => !orgId.startsWith('00000000-0000-4000-8002-')),
  stripeInfoUpdatesMock: vi.fn(),
  supabaseAdminMock: vi.fn(),
  syncSubscriptionDataMock: vi.fn(),
  terminalSecondsMock: vi.fn((_orgId: unknown) => 0),
}))

vi.mock('../backend/functions/_backend/utils/card_expiry_dunning.ts', () => ({
  checkExpiringPaymentMethodForOrg: checkExpiringPaymentMethodForOrgMock,
}))

vi.mock('../backend/functions/_backend/utils/credit_auto_top_up.ts', () => ({
  maybeAutoTopUpCredits: maybeAutoTopUpCreditsMock,
}))

vi.mock('../backend/functions/_backend/utils/pg.ts', () => ({
  closeClient: vi.fn(),
  getPgExecutor: vi.fn(() => replayPgSession),
  getPgClient: getPgClientMock,
  withPgTransaction: vi.fn(async (client: unknown, run: (tx: unknown) => Promise<unknown>) => await run(client ?? replayPgSession.$client)),
}))

vi.mock('../backend/functions/_backend/utils/hono.ts', () => ({
  quickError: vi.fn(),
}))

vi.mock('../backend/functions/_backend/utils/logging.ts', () => ({
  cloudlog: cloudlogMock,
  cloudlogErr: cloudlogErrMock,
}))

vi.mock('../backend/functions/_backend/utils/org_email_notifications.ts', () => ({
  sendNotifToOrgMembers: sendNotifToOrgMembersMock,
  sendNotifToOrgMembersOnce: sendNotifToOrgMembersOnceMock,
}))

vi.mock('../backend/functions/_backend/utils/stripe.ts', () => ({
  syncSubscriptionData: syncSubscriptionDataMock,
}))

vi.mock('../backend/functions/_backend/utils/supabase.ts', () => ({
  getCurrentPlanNameOrg: getCurrentPlanNameOrgMock,
  getOrgExtraMau: vi.fn(async () => 0),
  getPlanUsageAndFit: vi.fn(),
  getPlanUsageAndFitUncached: getPlanUsageAndFitUncachedMock,
  getPlanUsagePercent: getPlanUsagePercentMock,
  getTotalStats: getTotalStatsMock,
  isGoodPlanOrg: isGoodPlanOrgMock,
  isOnboardedOrg: isOnboardedOrgMock,
  isOnboardingNeeded: isOnboardingNeededMock,
  isTrialOrg: isTrialOrgMock,
  set_build_time_exceeded: vi.fn(),
  set_mau_exceeded: vi.fn(),
  set_storage_exceeded: vi.fn(),
  supabaseAdmin: supabaseAdminMock,
}))

vi.mock('../backend/functions/_backend/utils/tracking.ts', () => ({
  sendEventToTracking: sendEventToTrackingMock,
}))

vi.mock('../backend/functions/_backend/utils/utils.ts', () => ({
  getEnv: vi.fn((_c: unknown, key: string) => key === 'WEBAPP_URL' ? 'https://console.capgo.app/' : undefined),
  isStripeConfigured: isStripeConfiguredMock,
  trimTrailingSlashes: (value: string) => {
    let end = value.length
    while (end > 0 && value[end - 1] === '/')
      end -= 1
    return value.slice(0, end)
  },
}))

// plans.ts now runs SQL directly (through pg_rls or the caller's pgSession client). Replay each
// statement on the supabase-js style supabaseAdminMock so the cases keep their meaning.
async function unwrapSingle(result: Promise<{ data: unknown, error: unknown }> | { data: unknown, error: unknown }) {
  const { data, error } = await result
  if (error)
    throw error
  return data
}

async function replayOnAdminMock(text: string, values: unknown[] = []): Promise<unknown[]> {
  const admin = supabaseAdminMock()
  if (text.includes('SELECT si.is_good_plan'))
    return [{ is_good_plan: isGoodPlanAfterRefreshMock() }]
  if (text.includes('queue_cron_stat_org_for_org')) {
    queuedCronStatOrgMock(values[0])
    return []
  }
  if (text.includes('find_best_plan_v3')) {
    const [mau, bandwidth, storage, build_time_unit] = values
    return [{ plan: await unwrapSingle(admin.rpc('find_best_plan_v3', { mau, bandwidth, storage, build_time_unit }).single()) }]
  }
  if (text.includes('get_cycle_info_org')) {
    const data = await unwrapSingle(admin.rpc('get_cycle_info_org', { orgid: values[0] }).single())
    return data ? [data] : []
  }
  if (text.includes('get_org_terminal_time_unit')) {
    return [{ seconds: terminalSecondsMock(values[0]) }]
  }
  if (text.includes('apply_usage_overage')) {
    const [p_org_id, p_metric, p_overage_amount, p_billing_cycle_start, p_billing_cycle_end, p_details, p_included_amount] = values
    const data = await unwrapSingle(admin.rpc('apply_usage_overage', {
      p_org_id,
      p_metric,
      p_overage_amount: Number(p_overage_amount),
      p_billing_cycle_start,
      p_billing_cycle_end,
      p_details: JSON.parse(p_details as string),
      p_included_amount: Number(p_included_amount),
    }).single())
    return data ? [data] : []
  }
  if (text.includes('FROM public.plans')) {
    const data = await unwrapSingle(admin.from('plans').select('*').eq('name', values[0]).single())
    return data ? [data] : []
  }
  if (text.includes('FROM public.orgs')) {
    const data = await unwrapSingle(admin.from('orgs').select('*').eq('id', values[0]).maybeSingle())
    return data ? [data] : []
  }
  if (text.includes('UPDATE public.stripe_info')) {
    stripeInfoUpdatesMock(text, values)
    return []
  }
  throw new Error(`unexpected query ${text}`)
}

vi.mock('../backend/functions/_backend/utils/pg_rls.ts', () => ({
  servicePrincipal: { kind: 'service' },
  withRlsContext: async (_c: unknown, _principal: unknown, run: (client: unknown) => Promise<unknown>) => run(mockPgClient(
    async (text: string, values?: readonly unknown[]) => ({ rows: (await replayOnAdminMock(text, values ? [...values] : [])) as Record<string, unknown>[] }),
  )),
  queryJson: async (client: { query: (text: string, values?: unknown[]) => Promise<{ rows: unknown[] }> }, text: string, values?: unknown[]) => (await client.query(text, values)).rows,
}))

const replayPgSession = mockPgExecutor(async (text: string, params?: readonly unknown[]) => ({
  rows: (await replayOnAdminMock(text, params ? [...params] : [])) as Record<string, unknown>[],
}))

const ZERO_USAGE = {
  total_percent: 0,
  mau_percent: 0,
  bandwidth_percent: 0,
  storage_percent: 0,
  build_time_percent: 0,
}

function createContext() {
  return {
    get: (key: string) => key === 'requestId' ? 'request-id' : undefined,
  } as any
}

function orgNotificationCalls(mock: typeof sendNotifToOrgMembersMock, orgId: string) {
  return (mock.mock.calls as unknown[][]).filter(call => call[4] === orgId && call[5] === orgId)
}

describe('checkPlanStatusOnly failures', () => {
  it('rethrows when both fresh and fallback plan calculation fail', async () => {
    const calculationError = new Error('plan calculation failed')
    getPlanUsageAndFitUncachedMock.mockRejectedValueOnce(new Error('fresh plan calculation failed'))
    getPlanUsagePercentMock.mockRejectedValueOnce(calculationError)
    supabaseAdminMock.mockReturnValueOnce({
      from: vi.fn(() => ({
        select: vi.fn(() => ({
          eq: vi.fn(() => ({
            maybeSingle: vi.fn(async () => ({
              data: {
                customer_id: 'cus_plan_calculation_failure',
                has_usage_credits: false,
                name: 'Plan Calculation Failure',
                onboarding: null,
                stripe_info: null,
                website: null,
              },
              error: null,
            })),
          })),
        })),
      })),
    })

    const { checkPlanStatusOnly } = await import('../backend/functions/_backend/utils/plans.ts')
    const orgId = orgUuid(10)
    const querySpy = vi.fn(async (text: string, values?: readonly unknown[]) => ({
      rows: (await replayOnAdminMock(text, values ? [...values] : [])) as Record<string, unknown>[],
    }))
    const pgDb = mockPgExecutor(querySpy)

    await expect(checkPlanStatusOnly(createContext(), orgId, pgDb as any))
      .rejects
      .toBe(calculationError)
    expect(querySpy.mock.calls.map(([sql]) => sql)).toEqual([expect.stringContaining('FROM public.orgs')])
    expect(cloudlogErrMock).toHaveBeenCalledWith(expect.objectContaining({
      message: 'calculatePlanStatus failed',
      orgId,
      error: calculationError,
    }))
  })
})

describe('plan status refresh after credit purchase', () => {
  function orgAdminMock(orgId: string) {
    return {
      rpc: vi.fn(() => ({
        single: vi.fn(async () => ({ data: null, error: null })),
      })),
      from: vi.fn(() => ({
        select: vi.fn(() => ({
          eq: vi.fn(() => ({
            maybeSingle: vi.fn(async () => ({
              data: {
                id: orgId,
                customer_id: `cus_${orgId}`,
                has_usage_credits: true,
                name: 'Credit Refresh Org',
                onboarding: null,
                stripe_info: null,
                website: null,
              },
              error: null,
            })),
          })),
        })),
      })),
    }
  }

  it('re-applies plan status when the auto top-up granted credits', async () => {
    const orgId = orgUuid(11)
    getPlanUsageAndFitUncachedMock.mockReset()
    getPlanUsageAndFitUncachedMock.mockResolvedValue({ is_good_plan: true, ...ZERO_USAGE })
    supabaseAdminMock.mockReturnValue(orgAdminMock(orgId))
    maybeAutoTopUpCreditsMock.mockClear()
    maybeAutoTopUpCreditsMock.mockResolvedValueOnce(true)

    const { checkPlanStatusOnly } = await import('../backend/functions/_backend/utils/plans.ts')
    await checkPlanStatusOnly(createContext(), orgId, replayPgSession as any)

    expect(maybeAutoTopUpCreditsMock).toHaveBeenCalledTimes(1)
    // Once before the auto top-up, once after it to apply the new credits.
    expect(getPlanUsageAndFitUncachedMock).toHaveBeenCalledTimes(2)
    getPlanUsageAndFitUncachedMock.mockReset()
    supabaseAdminMock.mockReset()
  })
})

const PLAN = {
  id: 'plan-solo',
  name: 'Solo',
  mau: 1000,
  storage: 1000,
  bandwidth: 1000,
  build_time_unit: 1000,
  terminal_time_unit: 3600,
  alt_price_m_ids: [],
  alt_price_y_ids: [],
}

function payingOrg() {
  return {
    customer_id: 'cus_overage_cycle_test',
    has_usage_credits: true,
    name: 'Overage Cycle Org',
    stripe_info: {
      status: 'succeeded' as const,
      subscription_id: 'sub_overage_cycle_test',
      subscription_anchor_end: new Date(Date.now() + 10 * 24 * 60 * 60 * 1000).toISOString(),
      trial_at: null,
    },
  }
}

function rpcNames() {
  return (rpcMock.mock.calls as unknown[][]).map(call => call[0])
}

describe('userAbovePlan overage billing cycle', () => {
  beforeEach(() => {
    rpcMock.mockReset()
    cloudlogErrMock.mockClear()
    getTotalStatsMock.mockResolvedValue({
      mau: 1500,
      storage: 0,
      bandwidth: 0,
      build_time_unit: 0,
      get: 0,
      fail: 0,
      install: 0,
      uninstall: 0,
    })
    supabaseAdminMock.mockReturnValue({
      from: vi.fn(() => ({
        select: vi.fn(() => ({
          eq: vi.fn((_column: string, value: unknown) => ({
            single: vi.fn(async () => value === 'No such plan'
              ? { data: null, error: { code: 'PGRST116', message: 'no rows' } }
              : { data: PLAN, error: null }),
          })),
        })),
      })),
      rpc: rpcMock,
    })
  })

  it('skips overage application instead of using a calendar-month key when the cycle RPC fails', async () => {
    rpcMock.mockImplementation((name: string) => ({
      single: vi.fn(async () => name === 'get_cycle_info_org'
        ? { data: null, error: { message: 'cycle lookup failed' } }
        : { data: null, error: null }),
    }))

    const { handleOrgNotificationsAndEvents } = await import('../backend/functions/_backend/utils/plans.ts')

    const orgId = orgUuid(20)
    await expect(handleOrgNotificationsAndEvents(createContext(), payingOrg(), orgId, false, ZERO_USAGE, replayPgSession as any))
      .rejects
      .toThrow('billing_cycle_unavailable')
    expect(rpcNames()).toContain('get_cycle_info_org')
    expect(rpcNames()).not.toContain('apply_usage_overage')
    expect(cloudlogErrMock).toHaveBeenCalledWith(expect.objectContaining({
      message: 'userAbovePlan skipped overage: billing cycle unavailable',
      orgId,
    }))
  })

  it('applies overage with the exact SQL billing cycle as the key', async () => {
    const cycle = {
      subscription_anchor_start: '2026-02-28T14:00:00+00:00',
      subscription_anchor_end: '2026-03-31T14:00:00+00:00',
    }
    rpcMock.mockImplementation((name: string) => ({
      single: vi.fn(async () => {
        if (name === 'get_cycle_info_org')
          return { data: cycle, error: null }
        return {
          data: {
            overage_amount: 500,
            credits_required: 1,
            credits_applied: 1,
            credits_remaining: 10,
            overage_covered: 500,
            overage_unpaid: 0,
            credit_step_id: 1,
          },
          error: null,
        }
      }),
    }))

    const orgId = orgUuid(21)
    const { handleOrgNotificationsAndEvents } = await import('../backend/functions/_backend/utils/plans.ts')
    const result = await handleOrgNotificationsAndEvents(createContext(), payingOrg(), orgId, false, ZERO_USAGE, replayPgSession as any)

    expect(result.finalIsGoodPlan).toBe(true)
    expect(rpcMock).toHaveBeenCalledWith('apply_usage_overage', expect.objectContaining({
      p_org_id: orgId,
      p_metric: 'mau',
      p_overage_amount: 500,
      p_billing_cycle_start: cycle.subscription_anchor_start,
      p_billing_cycle_end: cycle.subscription_anchor_end,
      p_included_amount: 1000,
    }))
  })

  const day = 24 * 60 * 60 * 1000
  // A cycle that started at 00:00 UTC 15 days ago.
  const cycleStart = Math.floor(Date.now() / day) * day - 15 * day
  it.each([
    ['keeps the plan allowance in the cycle the trial ended in', Date.now() - 2 * day, 1000],
    ['bills from zero in a later cycle', Date.now() - 40 * day, 0],
    ['bills from zero when trial_at is later on the cycle start day', cycleStart + 12 * 60 * 60 * 1000, 0],
    ['bills from zero for a zero-length trial created after the cycle start', cycleStart + 5 * day + 3_600_000, 0, cycleStart + 5 * day + 3_600_000],
  ])('credit-only org after its trial %s', async (_label, trialAt, included, createdAt?: number) => {
    getTotalStatsMock.mockResolvedValue({ mau: 0, storage: 0, bandwidth: 0, build_time_unit: 8815, get: 0, fail: 0, install: 0, uninstall: 0 })
    rpcMock.mockImplementation((name: string) => ({
      single: vi.fn(async () => ({ data: name === 'get_cycle_info_org'
        ? { subscription_anchor_start: new Date(cycleStart).toISOString(), subscription_anchor_end: new Date(cycleStart + 30 * day).toISOString() }
        : { overage_unpaid: 0 }, error: null })),
    }))
    const { handleOrgNotificationsAndEvents } = await import('../backend/functions/_backend/utils/plans.ts')
    await handleOrgNotificationsAndEvents(createContext(), {
      customer_id: 'cus_credit_only_after_trial',
      has_usage_credits: true,
      name: 'Credit Only Org',
      stripe_info: { status: 'canceled', subscription_id: null, trial_at: new Date(trialAt).toISOString(), created_at: createdAt ? new Date(createdAt).toISOString() : null },
    }, orgUuid(300 + Math.abs(Math.floor(trialAt / 1000)) % 100000), false, ZERO_USAGE, replayPgSession as any)

    expect(rpcMock).toHaveBeenCalledWith('apply_usage_overage', expect.objectContaining({
      p_metric: 'build_time',
      p_overage_amount: 8815 - included,
      p_included_amount: included,
      p_details: { usage: 8815, limit: included },
    }))
  })

  it('does not bill usage against a zero allowance when the plan cannot load', async () => {
    const orgId = orgUuid(22)
    getCurrentPlanNameOrgMock.mockImplementation(async (_c?: unknown, id?: string) => id === orgId ? 'No such plan' : 'Solo')
    getTotalStatsMock.mockResolvedValue({ mau: 0, storage: 0, bandwidth: 0, build_time_unit: 8815, get: 0, fail: 0, install: 0, uninstall: 0 })
    rpcMock.mockImplementation((name: string) => ({
      single: vi.fn(async () => ({ data: name === 'get_cycle_info_org'
        ? { subscription_anchor_start: '2026-10-01T00:00:00Z', subscription_anchor_end: '2026-11-01T00:00:00Z' }
        : { overage_unpaid: 0 }, error: null })),
    }))
    try {
      const { handleOrgNotificationsAndEvents } = await import('../backend/functions/_backend/utils/plans.ts')
      await expect(handleOrgNotificationsAndEvents(createContext(), payingOrg(), orgId, false, ZERO_USAGE, replayPgSession as any))
        .rejects
        .toThrow('plan_unavailable')
      expect(rpcNames()).not.toContain('apply_usage_overage')
    }
    finally {
      getCurrentPlanNameOrgMock.mockImplementation(async () => 'Solo')
    }
  })

  it('never bills, flags or upgrades for bandwidth far above the plan', async () => {
    getTotalStatsMock.mockResolvedValue({
      mau: 500,
      storage: 0,
      bandwidth: 1_099_511_627_776_000, // 1 PB on a plan that lists 1000 bytes
      build_time_unit: 0,
      get: 0,
      fail: 0,
      install: 0,
      uninstall: 0,
    })
    rpcMock.mockImplementation((name: string) => ({
      single: vi.fn(async () => ({ data: name === 'get_cycle_info_org'
        ? { subscription_anchor_start: '2026-10-01T00:00:00Z', subscription_anchor_end: '2026-11-01T00:00:00Z' }
        : name === 'find_best_plan_v3' ? 'Maker' : { overage_unpaid: 500 }, error: null })),
    }))
    const orgId = orgUuid(23)
    const { handleOrgNotificationsAndEvents } = await import('../backend/functions/_backend/utils/plans.ts')
    const result = await handleOrgNotificationsAndEvents(createContext(), payingOrg(), orgId, false, ZERO_USAGE, replayPgSession as any)

    expect(result.finalIsGoodPlan).toBe(true)
    expect(result.exceededFlags?.bandwidth_exceeded).toBe(false)
    expect(rpcMock).not.toHaveBeenCalledWith('apply_usage_overage', expect.objectContaining({ p_metric: 'bandwidth' }))
    expect(rpcNames()).not.toContain('find_best_plan_v3')
    expect(orgNotificationCalls(sendNotifToOrgMembersMock, orgId)).toHaveLength(0)
  })

  it('keeps the stored terminal flag when the plan is unknown instead of billing against a zero allowance', async () => {
    const orgId = orgUuid(28)
    terminalSecondsMock.mockImplementation(id => id === orgId ? 1_800 : 0)
    getCurrentPlanNameOrgMock.mockImplementation(async (_c?: unknown, id?: string) => id === orgId ? 'No such plan' : 'Solo')
    rpcMock.mockImplementation((name: string) => ({
      single: vi.fn(async () => ({ data: name === 'get_cycle_info_org'
        ? { subscription_anchor_start: '2026-10-01T00:00:00Z', subscription_anchor_end: '2026-11-01T00:00:00Z' }
        : { overage_unpaid: 500 }, error: null })),
    }))
    try {
      const { handleOrgNotificationsAndEvents } = await import('../backend/functions/_backend/utils/plans.ts')
      const result = await handleOrgNotificationsAndEvents(createContext(), payingOrg(), orgId, true, ZERO_USAGE, replayPgSession as any)

      expect(result.exceededFlags?.terminal_time_exceeded).toBeNull()
      expect(rpcMock).not.toHaveBeenCalledWith('apply_usage_overage', expect.anything())
    }
    finally {
      terminalSecondsMock.mockImplementation(() => 0)
      getCurrentPlanNameOrgMock.mockImplementation(async () => 'Solo')
    }
  })
})
