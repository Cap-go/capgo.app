import { beforeEach, describe, expect, it, vi } from 'vitest'
import { mockPgClient, mockPgExecutor } from './support/reylo-mock-client.ts'

const ONBOARDING_PREFIX = '00000000-0000-4000-8001-'
const ALREADY_CLAIMED_PREFIX = '00000000-0000-4000-8002-'
const orgUuid = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const onboardingOrgUuid = (n: number) => `${ONBOARDING_PREFIX}${String(n).padStart(12, '0')}`
const alreadyClaimedOnboardingOrgUuid = (n: number) => `${ALREADY_CLAIMED_PREFIX}${String(n).padStart(12, '0')}`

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

function trackingCalls(orgId: string) {
  return (sendEventToTrackingMock.mock.calls as unknown[][])
    .filter(([, event]) => (event as { user_id?: string } | undefined)?.user_id === orgId)
}

describe('handleOrgNotificationsAndEvents onboarding reminder', () => {
  it.concurrent('sends the trial-expired onboarding reminder only through the one-time helper with org context', async () => {
    const { handleOrgNotificationsAndEvents } = await import('../backend/functions/_backend/utils/plans.ts')
    const orgId = onboardingOrgUuid(1)

    const result = await handleOrgNotificationsAndEvents(
      createContext(),
      {
        customer_id: null,
        name: 'Acme Mobile',
        stripe_info: null,
        website: 'https://acme.example/',
      },
      orgId,
      false,
      ZERO_USAGE,
      {} as any,
    )

    expect(result).toEqual({
      exceededFlags: null,
      finalIsGoodPlan: false,
    })
    expect(orgNotificationCalls(sendNotifToOrgMembersMock, orgId)).toHaveLength(0)
    expect(sendNotifToOrgMembersOnceMock).toHaveBeenCalledWith(
      expect.anything(),
      'user:need_onboarding',
      'onboarding',
      expect.objectContaining({
        org_id: orgId,
        org_name: 'Acme Mobile',
        org_website: 'https://acme.example/',
        onboarding_intent: 'unknown',
        onboarding_url: 'https://console.capgo.app/apps',
        onboarding_url_ota: 'https://console.capgo.app/app/new',
        onboarding_url_builder: 'https://console.capgo.app/apps',
      }),
      orgId,
      orgId,
      expect.anything(),
    )
    expect(trackingCalls(orgId)).toEqual([
      [
        expect.anything(),
        expect.objectContaining({
          channel: 'usage',
          event: 'User need onboarding',
          user_id: orgId,
        }),
      ],
    ])
  })

  it.concurrent('does not re-emit User need onboarding when the once-helper finds an existing claim', async () => {
    const { handleOrgNotificationsAndEvents } = await import('../backend/functions/_backend/utils/plans.ts')
    const orgId = alreadyClaimedOnboardingOrgUuid(2)

    await handleOrgNotificationsAndEvents(
      createContext(),
      {
        customer_id: null,
        name: 'Acme Mobile',
        website: 'https://acme.example/',
        onboarding: null,
      },
      orgId,
      false,
      ZERO_USAGE,
      {} as any,
    )

    expect(trackingCalls(orgId)).toHaveLength(0)
  })

  it.concurrent('does not send plan usage alerts from stale total percent alone', async () => {
    const { handleOrgNotificationsAndEvents } = await import('../backend/functions/_backend/utils/plans.ts')
    const orgId = orgUuid(3)

    const result = await handleOrgNotificationsAndEvents(
      createContext(),
      {
        customer_id: 'cus_123',
        name: 'Acme Mobile',
        stripe_info: null,
        website: 'https://acme.example/',
      },
      orgId,
      true,
      {
        total_percent: 51,
        mau_percent: 20,
        bandwidth_percent: 0,
        storage_percent: 0,
        build_time_percent: 0,
      },
      {} as any,
    )

    expect(result).toEqual({
      exceededFlags: {
        bandwidth_exceeded: false,
        build_time_exceeded: false,
        mau_exceeded: false,
        storage_exceeded: false,
        // No billing cycle in this test (no pgSession client): terminal usage is unknown, so
        // the stored terminal_time_exceeded is kept (null) instead of being cleared.
        terminal_time_exceeded: null,
      },
      finalIsGoodPlan: true,
    })
    expect(orgNotificationCalls(sendNotifToOrgMembersMock, orgId)).toHaveLength(0)
    expect(trackingCalls(orgId)).toHaveLength(0)
  })

  it.concurrent.each([50, 70, 90])('sends the %i percent alert expected by the email template', async (threshold) => {
    const { handleOrgNotificationsAndEvents } = await import('../backend/functions/_backend/utils/plans.ts')
    const orgId = orgUuid(100 + threshold)

    const result = await handleOrgNotificationsAndEvents(
      createContext(),
      {
        customer_id: 'cus_123',
        name: 'Acme Mobile',
        stripe_info: null,
        website: 'https://acme.example/',
      },
      orgId,
      true,
      {
        total_percent: 20,
        mau_percent: 20,
        bandwidth_percent: 0,
        storage_percent: threshold + 1,
        build_time_percent: 0,
      },
      {} as any,
    )

    expect(result).toEqual({
      exceededFlags: {
        bandwidth_exceeded: false,
        build_time_exceeded: false,
        mau_exceeded: false,
        storage_exceeded: false,
        // No billing cycle in this test (no pgSession client): terminal usage is unknown, so
        // the stored terminal_time_exceeded is kept (null) instead of being cleared.
        terminal_time_exceeded: null,
      },
      finalIsGoodPlan: true,
    })
    expect(sendNotifToOrgMembersMock).toHaveBeenCalledWith(
      expect.anything(),
      `user:usage_${threshold}_percent_of_plan`,
      'usage_limit',
      {
        metric: 'storage',
        metric_percent: threshold + 1,
        percent: String(threshold),
        usage: {
          total_percent: threshold + 1,
          mau_percent: 20,
          bandwidth_percent: 0,
          storage_percent: threshold + 1,
          build_time_percent: 0,
        },
        threshold,
        plans_url: `https://console.capgo.app/settings/organization/plans?oid=${orgId}`,
        is_trial: 'false',
        trial_days_left: 0,
      },
      orgId,
      orgId,
      '0 0 1 * *',
      expect.anything(),
      'admins_and_billing',
    )
    expect(sendEventToTrackingMock).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        channel: 'usage',
        event: `User is at ${threshold}% of plan usage`,
        user_id: orgId,
        tags: {
          metric: 'storage',
          metric_percent: String(threshold + 1),
          threshold: String(threshold),
        },
      }),
    )
  })

  it.concurrent('never sends a usage alert for bandwidth (bandwidth is unlimited)', async () => {
    const { handleOrgNotificationsAndEvents } = await import('../backend/functions/_backend/utils/plans.ts')
    const orgId = orgUuid(4)

    const result = await handleOrgNotificationsAndEvents(
      createContext(),
      {
        customer_id: 'cus_123',
        name: 'Acme Mobile',
        stripe_info: null,
        website: 'https://acme.example/',
      },
      orgId,
      true,
      {
        total_percent: 250,
        mau_percent: 10,
        bandwidth_percent: 250,
        storage_percent: 0,
        build_time_percent: 0,
      },
      {} as any,
    )

    expect(result.finalIsGoodPlan).toBe(true)
    expect(result.exceededFlags?.bandwidth_exceeded).toBe(false)
    expect(orgNotificationCalls(sendNotifToOrgMembersMock, orgId)).toHaveLength(0)
    expect(trackingCalls(orgId)).toHaveLength(0)
  })

  it.concurrent('sends both the onboarding nudge and the usage alert to a paying build-only org', async () => {
    const { handleOrgNotificationsAndEvents } = await import('../backend/functions/_backend/utils/plans.ts')
    // "onboarding" in the id makes the org not onboarded and onboarding-needed.
    const orgId = onboardingOrgUuid(5)
    await handleOrgNotificationsAndEvents(createContext(), payingOrg(), orgId, true, {
      total_percent: 71,
      mau_percent: 0,
      bandwidth_percent: 0,
      storage_percent: 0,
      build_time_percent: 71,
    }, {} as any)
    expect(sendNotifToOrgMembersOnceMock).toHaveBeenCalledWith(expect.anything(), 'user:need_onboarding', 'onboarding', expect.anything(), orgId, orgId, expect.anything())
    expect(sendNotifToOrgMembersMock).toHaveBeenCalledWith(expect.anything(), 'user:usage_70_percent_of_plan', 'usage_limit', expect.anything(), orgId, orgId, '0 0 1 * *', expect.anything(), 'admins_and_billing')
  })

  it('skips isOnboardingNeeded when the org is already onboarded and calls it when not onboarded', async () => {
    const { handleOrgNotificationsAndEvents } = await import('../backend/functions/_backend/utils/plans.ts')
    const onboardedOrgId = orgUuid(99)
    const unonboardedOrgId = onboardingOrgUuid(99)

    isOnboardingNeededMock.mockClear()
    await handleOrgNotificationsAndEvents(createContext(), payingOrg(), onboardedOrgId, true, ZERO_USAGE, {} as any)
    expect(isOnboardingNeededMock).not.toHaveBeenCalled()

    await handleOrgNotificationsAndEvents(createContext(), payingOrg(), unonboardedOrgId, true, ZERO_USAGE, {} as any)
    expect(isOnboardingNeededMock).toHaveBeenCalledWith(expect.anything(), unonboardedOrgId, expect.anything())
  })
})

describe('trial usage emails', () => {
  it.concurrent('marks the usage alert of an org in trial with its days left', async () => {
    const { handleOrgNotificationsAndEvents } = await import('../backend/functions/_backend/utils/plans.ts')
    const orgId = orgUuid(6)
    const trialAt = new Date(Date.now() + 5 * 24 * 60 * 60 * 1000).toISOString()
    await handleOrgNotificationsAndEvents(createContext(), {
      customer_id: 'cus_trial',
      name: 'Trial Co',
      website: null,
      stripe_info: { subscription_id: null, status: 'canceled', trial_at: trialAt },
    } as any, orgId, true, {
      total_percent: 91,
      mau_percent: 0,
      bandwidth_percent: 0,
      storage_percent: 0,
      build_time_percent: 91,
    }, {} as any)
    expect(sendNotifToOrgMembersMock).toHaveBeenCalledWith(
      expect.anything(),
      'user:usage_90_percent_of_plan',
      'usage_limit',
      expect.objectContaining({ metric: 'build_time', is_trial: 'true', trial_days_left: 5 }),
      orgId,
      orgId,
      '0 0 1 * *',
      expect.anything(),
      'admins_and_billing',
    )
  })
})

describe('trial entitlement cutoff', () => {
  it.concurrent.each([
    ['a trial with days left', 3 * 24, true],
    ['a trial on its expiry day, before trial_at', 0, false],
  ])('checks build-only usage for %s: %s', async (_label, hoursAhead, expectsAlert) => {
    const { handleOrgNotificationsAndEvents } = await import('../backend/functions/_backend/utils/plans.ts')
    // "onboarding" in the id makes the org not onboarded, so only an active
    // plan entitlement (a running trial here) turns on plan usage checks.
    const orgId = onboardingOrgUuid(200 + hoursAhead)
    const now = new Date()
    // Later today in UTC for the expiry-day case: still before trial_at, but
    // the trial already ended by calendar date.
    const trialAt = hoursAhead === 0
      ? new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), 23, 59, 59)).toISOString()
      : new Date(now.getTime() + hoursAhead * 3600_000).toISOString()
    await handleOrgNotificationsAndEvents(createContext(), {
      customer_id: 'cus_trial_cutoff',
      name: 'Trial Co',
      website: null,
      stripe_info: { subscription_id: null, status: 'canceled', trial_at: trialAt },
    } as any, orgId, true, {
      total_percent: 71,
      mau_percent: 0,
      bandwidth_percent: 0,
      storage_percent: 0,
      build_time_percent: 71,
    }, {} as any)
    const alertCalls = (sendNotifToOrgMembersMock.mock.calls as unknown[][]).filter(call => call[1] === 'user:usage_70_percent_of_plan' && call[4] === orgId)
    expect(alertCalls).toHaveLength(expectsAlert ? 1 : 0)
  })
})

describe('getTrialEmailDetails', () => {
  it.concurrent.each([
    ['a running trial', { status: 'canceled', trial_at: '2026-12-08T10:00:00Z' }, { is_trial: 'true', trial_days_left: 6 }],
    ['the last day before expiry', { status: null, trial_at: '2026-12-03T01:00:00Z' }, { is_trial: 'true', trial_days_left: 1 }],
    ['the expiry day, before the trial_at time', { status: null, trial_at: '2026-12-02T23:00:00Z' }, { is_trial: 'false', trial_days_left: 0 }],
    ['an ended trial', { status: 'canceled', trial_at: '2026-12-01T10:00:00Z' }, { is_trial: 'false', trial_days_left: 0 }],
    ['a paid subscription inside its trial dates', { status: 'succeeded', trial_at: '2026-12-08T10:00:00Z' }, { is_trial: 'false', trial_days_left: 0 }],
    ['no stripe info', null, { is_trial: 'false', trial_days_left: 0 }],
  ])('for %s', async (_label, stripeInfo, expected) => {
    const { getTrialEmailDetails } = await import('../backend/functions/_backend/utils/plans.ts')
    expect(getTrialEmailDetails(stripeInfo, Date.parse('2026-12-02T12:00:00Z'))).toEqual(expected)
  })
})

describe('getExceededEmailDetails', () => {
  it.concurrent.each([
    ['only build time', { bandwidth_exceeded: false, build_time_exceeded: true, mau_exceeded: false, storage_exceeded: false, terminal_time_exceeded: false }, { mau_exceeded: 'false', storage_exceeded: 'false', build_time_exceeded: 'true' }],
    ['MAU and storage', { bandwidth_exceeded: false, build_time_exceeded: false, mau_exceeded: true, storage_exceeded: true, terminal_time_exceeded: true }, { mau_exceeded: 'true', storage_exceeded: 'true', build_time_exceeded: 'false' }],
    ['no flags', null, { mau_exceeded: 'false', storage_exceeded: 'false', build_time_exceeded: 'false' }],
  ])('for %s', async (_label, flags, expected) => {
    const { getExceededEmailDetails } = await import('../backend/functions/_backend/utils/plans.ts')
    expect(getExceededEmailDetails(flags)).toEqual(expected)
  })
})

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

  it('does not re-run plan status when no auto top-up was granted', async () => {
    const orgId = orgUuid(12)
    getPlanUsageAndFitUncachedMock.mockReset()
    getPlanUsageAndFitUncachedMock.mockResolvedValue({ is_good_plan: true, ...ZERO_USAGE })
    supabaseAdminMock.mockReturnValue(orgAdminMock(orgId))

    const { checkPlanStatusOnly } = await import('../backend/functions/_backend/utils/plans.ts')
    await checkPlanStatusOnly(createContext(), orgId, replayPgSession as any)

    expect(getPlanUsageAndFitUncachedMock).toHaveBeenCalledTimes(1)
    getPlanUsageAndFitUncachedMock.mockReset()
    supabaseAdminMock.mockReset()
  })

  it('queues cron_stat_org when the org is still blocked after the refresh', async () => {
    const orgId = orgUuid(13)
    getPlanUsageAndFitUncachedMock.mockReset()
    getPlanUsageAndFitUncachedMock.mockResolvedValue({ is_good_plan: true, ...ZERO_USAGE })
    supabaseAdminMock.mockReturnValue(orgAdminMock(orgId))
    isGoodPlanAfterRefreshMock.mockReturnValueOnce(false)
    queuedCronStatOrgMock.mockClear()

    const { refreshPlanStatusAfterCreditGrant } = await import('../backend/functions/_backend/utils/plans.ts')
    await refreshPlanStatusAfterCreditGrant(createContext(), orgId)

    expect(queuedCronStatOrgMock).toHaveBeenCalledWith(orgId)
    getPlanUsageAndFitUncachedMock.mockReset()
    supabaseAdminMock.mockReset()
  })

  it('does not queue cron_stat_org when the refresh unblocked the org', async () => {
    const orgId = orgUuid(14)
    getPlanUsageAndFitUncachedMock.mockReset()
    getPlanUsageAndFitUncachedMock.mockResolvedValue({ is_good_plan: true, ...ZERO_USAGE })
    supabaseAdminMock.mockReturnValue(orgAdminMock(orgId))
    queuedCronStatOrgMock.mockClear()

    const { refreshPlanStatusAfterCreditGrant } = await import('../backend/functions/_backend/utils/plans.ts')
    await refreshPlanStatusAfterCreditGrant(createContext(), orgId)

    expect(queuedCronStatOrgMock).not.toHaveBeenCalled()
    getPlanUsageAndFitUncachedMock.mockReset()
    supabaseAdminMock.mockReset()
  })

  it('queues cron_stat_org when the immediate refresh fails', async () => {
    const orgId = orgUuid(15)
    getPgClientMock.mockRejectedValueOnce(new Error('pg unavailable'))
    queuedCronStatOrgMock.mockClear()

    const { refreshPlanStatusAfterCreditGrant } = await import('../backend/functions/_backend/utils/plans.ts')
    await expect(refreshPlanStatusAfterCreditGrant(createContext(), orgId)).resolves.toBeUndefined()

    expect(queuedCronStatOrgMock).toHaveBeenCalledWith(orgId)
    expect(cloudlogErrMock).toHaveBeenCalledWith(expect.objectContaining({
      message: 'plan status refresh after credit grant failed',
      orgId,
    }))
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

  it('charges terminal minutes past the plan to credits and flags only the terminal when unpaid', async () => {
    getTotalStatsMock.mockResolvedValue({
      mau: 500,
      storage: 0,
      bandwidth: 0,
      build_time_unit: 0,
      get: 0,
      fail: 0,
      install: 0,
      uninstall: 0,
    })
    const orgId = orgUuid(24)
    terminalSecondsMock.mockImplementation(id => id === orgId ? 3_600_000 : 0)
    rpcMock.mockImplementation((name: string) => ({
      single: vi.fn(async () => ({ data: name === 'get_cycle_info_org'
        ? { subscription_anchor_start: '2026-10-01T00:00:00Z', subscription_anchor_end: '2026-11-01T00:00:00Z' }
        : name === 'find_best_plan_v3' ? 'Maker' : { overage_unpaid: 500 }, error: null })),
    }))
    try {
      const { handleOrgNotificationsAndEvents } = await import('../backend/functions/_backend/utils/plans.ts')
      const result = await handleOrgNotificationsAndEvents(createContext(), payingOrg(), orgId, false, ZERO_USAGE, replayPgSession as any)

      expect(rpcMock).toHaveBeenCalledWith('apply_usage_overage', expect.objectContaining({ p_metric: 'terminal_time', p_overage_amount: 3_596_400, p_included_amount: 3600 }))
      expect(result.exceededFlags?.terminal_time_exceeded).toBe(true)
      // Unpaid terminal minutes block new terminals only, never the plan or its updates.
      expect(result.finalIsGoodPlan).toBe(true)
      expect(result.exceededFlags?.mau_exceeded).toBe(false)
      expect(rpcNames()).not.toContain('find_best_plan_v3')
      expect(orgNotificationCalls(sendNotifToOrgMembersMock, orgId)).toHaveLength(0)
    }
    finally {
      terminalSecondsMock.mockImplementation(() => 0)
    }
  })

  it('charges terminal minutes past the plan even when MAU, storage and build time fit the plan', async () => {
    const orgId = orgUuid(25)
    terminalSecondsMock.mockImplementation(id => id === orgId ? 3_600_000 : 0)
    rpcMock.mockImplementation((name: string) => ({
      single: vi.fn(async () => ({ data: name === 'get_cycle_info_org'
        ? { subscription_anchor_start: '2026-10-01T00:00:00Z', subscription_anchor_end: '2026-11-01T00:00:00Z' }
        : { overage_unpaid: 0 }, error: null })),
    }))
    try {
      const { handleOrgNotificationsAndEvents } = await import('../backend/functions/_backend/utils/plans.ts')
      const result = await handleOrgNotificationsAndEvents(createContext(), payingOrg(), orgId, true, ZERO_USAGE, replayPgSession as any)

      expect(rpcMock).toHaveBeenCalledWith('apply_usage_overage', expect.objectContaining({ p_metric: 'terminal_time', p_overage_amount: 3_596_400, p_included_amount: 3600 }))
      expect(rpcMock).not.toHaveBeenCalledWith('apply_usage_overage', expect.objectContaining({ p_metric: 'mau' }))
      expect(result.finalIsGoodPlan).toBe(true)
      expect(result.exceededFlags?.terminal_time_exceeded).toBe(false)
    }
    finally {
      terminalSecondsMock.mockImplementation(() => 0)
    }
  })

  it('does not debit terminal usage inside the included allowance', async () => {
    const orgId = orgUuid(26)
    terminalSecondsMock.mockImplementation(id => id === orgId ? 3599 : 0)
    rpcMock.mockImplementation((name: string) => ({
      single: vi.fn(async () => ({ data: name === 'get_cycle_info_org'
        ? { subscription_anchor_start: '2026-10-01T00:00:00Z', subscription_anchor_end: '2026-11-01T00:00:00Z' }
        : null, error: null })),
    }))
    try {
      const { handleOrgNotificationsAndEvents } = await import('../backend/functions/_backend/utils/plans.ts')
      await handleOrgNotificationsAndEvents(createContext(), payingOrg(), orgId, true, ZERO_USAGE, replayPgSession as any)
      expect(terminalSecondsMock).toHaveBeenCalledWith(orgId)
      expect(rpcMock).not.toHaveBeenCalledWith('apply_usage_overage', expect.objectContaining({ p_metric: 'terminal_time' }))
    }
    finally {
      terminalSecondsMock.mockImplementation(() => 0)
    }
  })

  it('flags unpaid terminal minutes on a good plan without changing plan fit', async () => {
    const orgId = orgUuid(27)
    terminalSecondsMock.mockImplementation(id => id === orgId ? 3_600_000 : 0)
    rpcMock.mockImplementation((name: string) => ({
      single: vi.fn(async () => ({ data: name === 'get_cycle_info_org'
        ? { subscription_anchor_start: '2026-10-01T00:00:00Z', subscription_anchor_end: '2026-11-01T00:00:00Z' }
        : { overage_unpaid: 500 }, error: null })),
    }))
    try {
      const { handleOrgNotificationsAndEvents } = await import('../backend/functions/_backend/utils/plans.ts')
      const result = await handleOrgNotificationsAndEvents(createContext(), payingOrg(), orgId, true, ZERO_USAGE, replayPgSession as any)

      expect(result.finalIsGoodPlan).toBe(true)
      expect(result.exceededFlags?.terminal_time_exceeded).toBe(true)
      expect(result.exceededFlags?.build_time_exceeded).toBe(false)
    }
    finally {
      terminalSecondsMock.mockImplementation(() => 0)
    }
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

  it('includes the display name, org-specific destination, and billing audience', async () => {
    const orgId = orgUuid(29)
    rpcMock.mockImplementation((name: string) => ({
      single: vi.fn(async () => ({ data: name === 'get_cycle_info_org'
        ? { subscription_anchor_start: '2026-10-01T00:00:00Z', subscription_anchor_end: '2026-11-01T00:00:00Z' }
        : name === 'find_best_plan_v3' ? 'Maker' : { overage_unpaid: 500 }, error: null })),
    }))
    const { handleOrgNotificationsAndEvents } = await import('../backend/functions/_backend/utils/plans.ts')
    await handleOrgNotificationsAndEvents(createContext(), payingOrg(), orgId, false, ZERO_USAGE, replayPgSession as any)
    expect(sendNotifToOrgMembersMock).toHaveBeenCalledWith(
      expect.anything(), 'user:upgrade_to_maker', 'usage_limit',
      { best_plan: 'maker', best_name: 'Maker', plan_name: 'Solo', plans_url: `https://console.capgo.app/settings/organization/plans?oid=${orgId}`, is_trial: 'false', trial_days_left: 0, mau_exceeded: 'true', storage_exceeded: 'false', build_time_exceeded: 'false' },
      orgId, orgId, '0 0 * * 1', expect.anything(), 'admins_and_billing',
    )
  })

  it.each([
    { label: 'a trial sizes the plan for the whole cycle at its pace', trial: true, mau: 6000 },
    { label: 'a paying org sizes the plan for its usage so far', trial: false, mau: 1500 },
  ])('$label', async ({ trial, mau }) => {
    const orgId = orgUuid(trial ? 35 : 36)
    // Day 7 of a 28-day cycle: 1,500 MAU so far is 6,000 MAU by the end at this pace.
    const cycleStart = new Date(Math.floor(Date.now() / 86_400_000) * 86_400_000 - 6 * 86_400_000)
    const cycleEnd = new Date(cycleStart.getTime() + 28 * 86_400_000)
    rpcMock.mockImplementation((name: string) => ({
      single: vi.fn(async () => ({ data: name === 'get_cycle_info_org'
        ? { subscription_anchor_start: cycleStart.toISOString(), subscription_anchor_end: cycleEnd.toISOString() }
        : name === 'find_best_plan_v3' ? 'Maker' : { overage_unpaid: 500 }, error: null })),
    }))
    const org = payingOrg()
    if (trial) {
      org.stripe_info.status = 'canceled' as any
      org.stripe_info.trial_at = new Date(Date.now() + 8 * 86_400_000).toISOString() as any
    }
    const { handleOrgNotificationsAndEvents } = await import('../backend/functions/_backend/utils/plans.ts')
    await handleOrgNotificationsAndEvents(createContext(), org, orgId, false, ZERO_USAGE, replayPgSession as any)
    expect(rpcMock).toHaveBeenCalledWith('find_best_plan_v3', { mau, bandwidth: 0, storage: 0, build_time_unit: 0 })
  })

  it('a trial only projects the metrics near or over their plan limit', async () => {
    const orgId = orgUuid(37)
    // Day 7 of a 28-day cycle. MAU (1,500 of Solo's 1,000) is projected to 6,000;
    // build time (500 of 1,000, under 80%) stays as is.
    getTotalStatsMock.mockResolvedValueOnce({ mau: 1500, storage: 0, bandwidth: 0, build_time_unit: 500, get: 0, fail: 0, install: 0, uninstall: 0 })
    const cycleStart = new Date(Math.floor(Date.now() / 86_400_000) * 86_400_000 - 6 * 86_400_000)
    const cycleEnd = new Date(cycleStart.getTime() + 28 * 86_400_000)
    rpcMock.mockImplementation((name: string) => ({
      single: vi.fn(async () => ({ data: name === 'get_cycle_info_org'
        ? { subscription_anchor_start: cycleStart.toISOString(), subscription_anchor_end: cycleEnd.toISOString() }
        : name === 'find_best_plan_v3' ? 'Maker' : { overage_unpaid: 500 }, error: null })),
    }))
    const org = payingOrg()
    org.stripe_info.status = 'canceled' as any
    org.stripe_info.trial_at = new Date(Date.now() + 8 * 86_400_000).toISOString() as any
    const { handleOrgNotificationsAndEvents } = await import('../backend/functions/_backend/utils/plans.ts')
    await handleOrgNotificationsAndEvents(createContext(), org, orgId, false, ZERO_USAGE, replayPgSession as any)
    expect(rpcMock).toHaveBeenCalledWith('find_best_plan_v3', { mau: 6000, bandwidth: 0, storage: 0, build_time_unit: 500 })
  })

  it('warns paying build-only orgs that never uploaded a bundle', async () => {
    // "onboarding" in the id makes isOnboardedOrg false, like an org with native builds but no bundle.
    const orgId = onboardingOrgUuid(30)
    rpcMock.mockImplementation((name: string) => ({
      single: vi.fn(async () => ({ data: name === 'get_cycle_info_org'
        ? { subscription_anchor_start: '2026-10-01T00:00:00Z', subscription_anchor_end: '2026-11-01T00:00:00Z' }
        : name === 'find_best_plan_v3' ? 'Maker' : { overage_unpaid: 500 }, error: null })),
    }))
    const { handleOrgNotificationsAndEvents } = await import('../backend/functions/_backend/utils/plans.ts')
    const result = await handleOrgNotificationsAndEvents(createContext(), payingOrg(), orgId, false, ZERO_USAGE, replayPgSession as any)
    expect(result.finalIsGoodPlan).toBe(false)
    expect(result.exceededFlags?.mau_exceeded).toBe(true)
    expect(orgNotificationCalls(sendNotifToOrgMembersMock, orgId)).toHaveLength(1)
    expect(sendNotifToOrgMembersOnceMock).not.toHaveBeenCalledWith(expect.anything(), 'user:need_onboarding', expect.anything(), expect.anything(), orgId, orgId, expect.anything())
  })
})

describe('syncSubscriptionAndEvents card expiry dunning orchestration', () => {
  function setupSyncOrg(orgId: string) {
    isStripeConfiguredMock.mockReturnValue(true)
    checkExpiringPaymentMethodForOrgMock.mockReset()
    checkExpiringPaymentMethodForOrgMock.mockResolvedValue({ status: 'skipped', bucket: null })
    syncSubscriptionDataMock.mockReset()
    stripeInfoUpdatesMock.mockClear()
    getPlanUsageAndFitUncachedMock.mockResolvedValue({
      is_good_plan: true,
      ...ZERO_USAGE,
    })
    getTotalStatsMock.mockResolvedValue({ mau: 0, bandwidth: 0, storage: 0, build_time_unit: 0 })
    rpcMock.mockImplementation((name: string) => ({
      single: vi.fn(async () => ({
        data: name === 'get_cycle_info_org'
          ? { subscription_anchor_start: '2026-10-01T00:00:00Z', subscription_anchor_end: '2026-11-01T00:00:00Z' }
          : null,
        error: null,
      })),
    }))
    supabaseAdminMock.mockReturnValue({
      rpc: rpcMock,
      from: (table: string) => ({
        select: () => ({
          eq: () => ({
            maybeSingle: async () => ({
              data: table === 'orgs'
                ? {
                    id: orgId,
                    customer_id: 'cus_dunning',
                    has_usage_credits: false,
                    name: 'Dunning Org',
                    website: null,
                    onboarding: null,
                    stripe_info: {
                      status: 'succeeded',
                      subscription_id: 'sub_dunning',
                      subscription_anchor_start: '2026-10-01T00:00:00Z',
                      subscription_anchor_end: '2026-11-01T00:00:00Z',
                      trial_at: null,
                      created_at: '2025-01-01T00:00:00Z',
                      product_id: 'prod_solo',
                      price_id: 'price_solo',
                    },
                  }
                : null,
              error: null,
            }),
            single: async () => ({ data: { name: 'Solo', terminal_time_unit: 3600, alt_price_m_ids: [], alt_price_y_ids: [] }, error: null }),
          }),
        }),
      }),
    })
  }

  it('skips card-expiry customer fallback when syncSubscriptionData fails', async () => {
    const orgId = orgUuid(31)
    setupSyncOrg(orgId)
    syncSubscriptionDataMock.mockResolvedValueOnce({ ok: false })

    const { syncSubscriptionAndEvents } = await import('../backend/functions/_backend/utils/plans.ts')
    await syncSubscriptionAndEvents(createContext(), orgId, replayPgSession as any)

    expect(checkExpiringPaymentMethodForOrgMock).not.toHaveBeenCalled()
    expect(stripeInfoUpdatesMock).toHaveBeenCalled()

    // Also treats an unexpected undefined sync result as failed rather than a confirmed missing card.
    checkExpiringPaymentMethodForOrgMock.mockClear()
    syncSubscriptionDataMock.mockResolvedValueOnce(undefined)
    await syncSubscriptionAndEvents(createContext(), orgId, replayPgSession as any)
    expect(checkExpiringPaymentMethodForOrgMock).not.toHaveBeenCalled()
  })

  it('allows customer invoice-default fallback when syncSubscriptionData confirms subscription has no default payment method', async () => {
    const orgId = orgUuid(32)
    setupSyncOrg(orgId)
    syncSubscriptionDataMock.mockResolvedValueOnce({
      ok: true,
      subscriptionFound: true,
      hasDefaultPaymentMethod: false,
      defaultPaymentMethodCard: null,
    })

    const { syncSubscriptionAndEvents } = await import('../backend/functions/_backend/utils/plans.ts')
    await syncSubscriptionAndEvents(createContext(), orgId, replayPgSession as any)

    expect(checkExpiringPaymentMethodForOrgMock).toHaveBeenCalledWith(
      expect.anything(),
      orgId,
      'cus_dunning',
      null,
    )
  })

  it('skips customer invoice-default fallback when subscription uses a non-card default payment method', async () => {
    const orgId = orgUuid(33)
    setupSyncOrg(orgId)
    syncSubscriptionDataMock.mockResolvedValueOnce({
      ok: true,
      subscriptionFound: true,
      hasDefaultPaymentMethod: true,
      defaultPaymentMethodCard: null,
    })

    const { syncSubscriptionAndEvents } = await import('../backend/functions/_backend/utils/plans.ts')
    await syncSubscriptionAndEvents(createContext(), orgId, replayPgSession as any)

    expect(checkExpiringPaymentMethodForOrgMock).not.toHaveBeenCalled()
  })

  it('persists plan status first and propagates card-expiry delivery failures so cron_sync_sub retries', async () => {
    const orgId = orgUuid(34)
    setupSyncOrg(orgId)
    const card = { expMonth: 6, expYear: 2026, last4: '4242', brand: 'visa', fingerprint: 'fp_1', paymentMethodId: 'pm_1' }
    syncSubscriptionDataMock.mockResolvedValueOnce({
      ok: true,
      subscriptionFound: true,
      hasDefaultPaymentMethod: true,
      defaultPaymentMethodCard: card,
    })
    const deliveryError = new Error('bento tracking returned false')
    checkExpiringPaymentMethodForOrgMock.mockResolvedValueOnce({
      status: 'failed',
      bucket: 1,
      error: deliveryError,
    })

    const { syncSubscriptionAndEvents } = await import('../backend/functions/_backend/utils/plans.ts')
    await expect(syncSubscriptionAndEvents(createContext(), orgId, replayPgSession as any)).rejects.toThrow('bento tracking returned false')

    expect(checkExpiringPaymentMethodForOrgMock).toHaveBeenCalledWith(
      expect.anything(),
      orgId,
      'cus_dunning',
      card,
    )
    // Plan eligibility was still persisted before rethrowing the notification failure.
    expect(stripeInfoUpdatesMock).toHaveBeenCalled()
  })
})
