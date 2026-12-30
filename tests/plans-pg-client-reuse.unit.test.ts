import { beforeEach, describe, expect, it, vi } from 'vitest'
import { mockPgClient, mockPgExecutor } from './support/reylo-mock-client.ts'

const ORG_ID = '00000000-0000-4000-8000-000000000042'
const UNONBOARDED_ORG_ID = '00000000-0000-4000-8001-000000000042'

interface FixtureState {
  isOnboarded: boolean
  isOnboardingNeeded: boolean
  isGoodPlan: boolean
  totalPercent: number
  mau: number
  extraMau: number
  planName: string
  bestPlan: string
  terminalSeconds: number
  overageUnpaid: number
  failUncached: boolean
  failUncachedMissingFn: boolean
  dropOnQuery?: string
  dropRemaining: number
}

const state: FixtureState = {
  isOnboarded: true,
  isOnboardingNeeded: false,
  isGoodPlan: false,
  totalPercent: 150,
  mau: 1500,
  extraMau: 100,
  planName: 'Solo',
  bestPlan: 'Maker',
  terminalSeconds: 1800,
  overageUnpaid: 500,
  failUncached: false,
  failUncachedMissingFn: false,
  dropOnQuery: undefined,
  dropRemaining: 0,
}

const {
  executedSql,
  getPgClientMock,
  closeClientMock,
  withPgTransactionMock,
  withRlsContextMock,
  syncSubscriptionDataMock,
  sendNotifToOrgMembersMock,
  sendNotifToOrgMembersOnceMock,
  maybeAutoTopUpCreditsMock,
  checkExpiringPaymentMethodForOrgMock,
  isStripeConfiguredMock,
} = vi.hoisted(() => ({
  executedSql: [] as string[],
  getPgClientMock: vi.fn(),
  closeClientMock: vi.fn(),
  withPgTransactionMock: vi.fn(),
  withRlsContextMock: vi.fn(),
  syncSubscriptionDataMock: vi.fn(async () => ({ ok: true, subscriptionFound: false, hasDefaultPaymentMethod: false, defaultPaymentMethodCard: null })),
  sendNotifToOrgMembersMock: vi.fn(async () => true),
  sendNotifToOrgMembersOnceMock: vi.fn(async () => true),
  maybeAutoTopUpCreditsMock: vi.fn(async () => false),
  checkExpiringPaymentMethodForOrgMock: vi.fn(async () => ({ status: 'skipped' as const, bucket: null })),
  isStripeConfiguredMock: vi.fn(() => true),
}))

function handleSql(text: string, _values?: readonly unknown[]): { rows: Record<string, unknown>[] } {
  executedSql.push(text)

  if (state.dropOnQuery && state.dropRemaining > 0 && text.includes(state.dropOnQuery)) {
    state.dropRemaining -= 1
    throw Object.assign(new Error('Client has encountered a connection error and is not queryable'), {
      name: 'DrizzleQueryError',
    })
  }

  if (text.includes('FROM public.orgs AS o')) {
    return {
      rows: [{
        customer_id: 'cus_reuse_test',
        has_usage_credits: true,
        name: 'Reuse Test Org',
        website: 'https://reuse.example',
        onboarding: null,
        stripe_info: {
          status: 'succeeded',
          subscription_id: 'sub_reuse_test',
          subscription_anchor_start: '2026-10-01T00:00:00Z',
          subscription_anchor_end: '2099-11-01T00:00:00Z',
          trial_at: null,
          created_at: '2025-01-01T00:00:00Z',
          product_id: 'prod_solo',
          price_id: 'price_solo',
        },
      }],
    }
  }
  if (text.includes('get_plan_usage_and_fit_uncached')) {
    if (state.failUncachedMissingFn)
      throw new Error('function public.get_plan_usage_and_fit_uncached does not exist')
    if (state.failUncached)
      throw new Error('transient rpc error')
    return {
      rows: [{
        is_good_plan: state.isGoodPlan,
        total_percent: state.totalPercent,
        mau_percent: state.totalPercent,
        bandwidth_percent: 0,
        storage_percent: 10,
        build_time_percent: 10,
      }],
    }
  }
  if (text.includes('get_plan_usage_and_fit(')) {
    return {
      rows: [{
        is_good_plan: state.isGoodPlan,
        total_percent: state.totalPercent,
        mau_percent: state.totalPercent,
        bandwidth_percent: 0,
        storage_percent: 10,
        build_time_percent: 10,
      }],
    }
  }
  if (text.includes('get_plan_usage_percent_detailed')) {
    return {
      rows: [{
        total_percent: state.totalPercent,
        mau_percent: state.totalPercent,
        bandwidth_percent: 0,
        storage_percent: 10,
        build_time_percent: 10,
      }],
    }
  }
  if (text.includes('is_good_plan_v5_org'))
    return { rows: [{ result: state.isGoodPlan }] }
  if (text.includes('is_onboarded_org'))
    return { rows: [{ result: state.isOnboarded }] }
  if (text.includes('is_onboarding_needed_org'))
    return { rows: [{ result: state.isOnboardingNeeded }] }
  if (text.includes('get_total_metrics')) {
    return {
      rows: [{
        mau: state.mau,
        bandwidth: 0,
        storage: 100,
        build_time_unit: 100,
        get: 0,
        fail: 0,
        install: 0,
        uninstall: 0,
      }],
    }
  }
  if (text.includes('get_current_plan_name_org'))
    return { rows: [{ result: state.planName }] }
  if (text.includes('SELECT si.extra_mau'))
    return { rows: [{ extra_mau: state.extraMau }] }
  if (text.includes('FROM public.plans')) {
    return {
      rows: [{
        id: 'plan-solo',
        name: 'Solo',
        price_m: 10,
        price_y: 100,
        mau: 1000,
        storage: 1000,
        bandwidth: 1000,
        build_time_unit: 1000,
        observe_events: 0,
        terminal_time_unit: 3600,
        alt_price_m_ids: [],
        alt_price_y_ids: [],
      }],
    }
  }
  if (text.includes('get_cycle_info_org')) {
    return {
      rows: [{
        subscription_anchor_start: '2026-10-01T00:00:00Z',
        subscription_anchor_end: '2026-11-01T00:00:00Z',
      }],
    }
  }
  if (text.includes('get_org_terminal_time_unit'))
    return { rows: [{ seconds: state.terminalSeconds }] }
  if (text.includes('apply_usage_overage')) {
    return {
      rows: [{
        overage_amount: '400',
        credits_required: '1',
        credits_applied: '0',
        credits_remaining: '0',
        credit_step_id: 1,
        overage_covered: '0',
        overage_unpaid: String(state.overageUnpaid),
        overage_event_id: 'evt_1',
      }],
    }
  }
  if (text.includes('find_best_plan_v3'))
    return { rows: [{ plan: state.bestPlan }] }
  if (text.includes('UPDATE public.stripe_info'))
    return { rows: [] }
  if (text.includes('mark_org_stats_refreshed'))
    return { rows: [{ mark_org_stats_refreshed: null }] }
  throw new Error(`Unexpected SQL in test: ${text}`)
}

function makePgClient() {
  return mockPgClient(async (text, values) => handleSql(text, values))
}

function makePgExecutor(client?: ReturnType<typeof makePgClient>) {
  return mockPgExecutor(async (text, values) =>
    client
      ? await client.query(text, values) as { rows: Record<string, unknown>[] }
      : handleSql(text, values),
  )
}

vi.mock('../backend/functions/_backend/utils/pg.ts', () => ({
  beginWriteTransaction: vi.fn(),
  checkoutPgClient: vi.fn(async (pg: unknown) => pg),
  closeClient: closeClientMock,
  getPgClient: getPgClientMock,
  getPgExecutor: vi.fn((client: ReturnType<typeof makePgClient>) => makePgExecutor(client)),
  releasePgClient: vi.fn(),
  withPgTransaction: withPgTransactionMock,
}))

vi.mock('../backend/functions/_backend/utils/pg_rls.ts', () => ({
  authPrincipal: vi.fn(),
  queryJson: vi.fn(),
  rlsContextSql: vi.fn(() => ''),
  servicePrincipal: { kind: 'service' },
  withRlsContext: withRlsContextMock,
}))

vi.mock('../backend/functions/_backend/utils/card_expiry_dunning.ts', () => ({
  checkExpiringPaymentMethodForOrg: checkExpiringPaymentMethodForOrgMock,
}))

vi.mock('../backend/functions/_backend/utils/credit_auto_top_up.ts', () => ({
  maybeAutoTopUpCredits: maybeAutoTopUpCreditsMock,
}))

vi.mock('../backend/functions/_backend/utils/logging.ts', () => ({
  cloudlog: vi.fn(),
  cloudlogErr: vi.fn(),
  serializeError: (err: unknown) => err,
}))

vi.mock('../backend/functions/_backend/utils/org_email_notifications.ts', () => ({
  sendNotifToOrgMembers: sendNotifToOrgMembersMock,
  sendNotifToOrgMembersOnce: sendNotifToOrgMembersOnceMock,
}))

vi.mock('../backend/functions/_backend/utils/stripe.ts', () => ({
  syncSubscriptionData: syncSubscriptionDataMock,
}))

vi.mock('../backend/functions/_backend/utils/tracking.ts', () => ({
  sendEventToTracking: vi.fn(async () => undefined),
}))

vi.mock('../backend/functions/_backend/utils/utils.ts', () => ({
  getEnv: vi.fn((_c: unknown, key: string) => key === 'WEBAPP_URL' ? 'https://console.capgo.app/' : undefined),
  isStripeConfigured: isStripeConfiguredMock,
  trimTrailingSlashes: (value: string) => value.replace(/\/+$/, ''),
}))

vi.mock('../backend/functions/_backend/utils/retry.ts', async () => {
  const actual = await vi.importActual<typeof import('../backend/functions/_backend/utils/retry.ts')>(
    '../backend/functions/_backend/utils/retry.ts',
  )
  return {
    ...actual,
    retryWithBackoff: (
      fn: Parameters<typeof actual.retryWithBackoff>[0],
      opts: Parameters<typeof actual.retryWithBackoff>[1],
    ) => actual.retryWithBackoff(fn, { ...opts, baseDelayMs: 0 }),
  }
})

function createContext() {
  return {
    get: (key: string) => key === 'requestId' ? 'req-reuse-test' : undefined,
  } as any
}

describe('plans & supabase shared pgClient reuse', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    executedSql.length = 0
    Object.assign(state, {
      isOnboarded: true,
      isOnboardingNeeded: false,
      isGoodPlan: false,
      totalPercent: 150,
      mau: 1500,
      extraMau: 100,
      planName: 'Solo',
      bestPlan: 'Maker',
      terminalSeconds: 1800,
      overageUnpaid: 500,
      failUncached: false,
      failUncachedMissingFn: false,
      dropOnQuery: undefined,
      dropRemaining: 0,
    })
    isStripeConfiguredMock.mockReturnValue(true)
    getPgClientMock.mockImplementation(async () => makePgClient())
    withPgTransactionMock.mockImplementation(async (client: ReturnType<typeof makePgClient>, run: (tx: unknown) => Promise<unknown>) =>
      await run(client))
    withRlsContextMock.mockImplementation(async (_c: unknown, _principal: unknown, run: (client: unknown) => Promise<unknown>) => {
      const client = await getPgClientMock(_c, false)
      try {
        return await run(client)
      }
      finally {
        closeClientMock(_c, client)
      }
    })
  })

  it('checkPlanStatusOnly opens 0 extra PG or RLS connections on the over-plan path and skips isOnboardingNeeded when onboarded', async () => {
    const { checkPlanStatusOnly } = await import('../backend/functions/_backend/utils/plans.ts')
    const pgDb = makePgExecutor()

    await checkPlanStatusOnly(createContext(), ORG_ID, pgDb as any)

    expect(getPgClientMock).not.toHaveBeenCalled()
    expect(closeClientMock).not.toHaveBeenCalled()
    expect(withRlsContextMock).not.toHaveBeenCalled()
    expect(executedSql.some(sql => sql.includes('is_onboarded_org'))).toBe(true)
    expect(executedSql.some(sql => sql.includes('is_onboarding_needed_org'))).toBe(false)
    expect(executedSql.some(sql => sql.includes('get_plan_usage_and_fit_uncached'))).toBe(true)
    expect(executedSql.some(sql => sql.includes('get_total_metrics'))).toBe(true)
    expect(executedSql.some(sql => sql.includes('get_current_plan_name_org'))).toBe(true)
    expect(executedSql.some(sql => sql.includes('SELECT si.extra_mau'))).toBe(true)
    expect(executedSql.some(sql => sql.includes('find_best_plan_v3'))).toBe(true)
    expect(executedSql.some(sql => sql.includes('UPDATE public.stripe_info'))).toBe(true)
  })

  it('syncSubscriptionAndEvents opens 0 extra PG or RLS connections across both org reads and all plan helpers', async () => {
    const { syncSubscriptionAndEvents } = await import('../backend/functions/_backend/utils/plans.ts')
    const pgDb = makePgExecutor()

    await syncSubscriptionAndEvents(createContext(), ORG_ID, pgDb as any)

    expect(getPgClientMock).not.toHaveBeenCalled()
    expect(closeClientMock).not.toHaveBeenCalled()
    expect(withRlsContextMock).not.toHaveBeenCalled()
    expect(executedSql.filter(sql => sql.includes('FROM public.orgs AS o'))).toHaveLength(2)
    expect(executedSql.some(sql => sql.includes('is_onboarding_needed_org'))).toBe(false)
    expect(executedSql.some(sql => sql.includes('find_best_plan_v3'))).toBe(true)
  })

  it('calls isOnboardingNeeded (on the shared client) when is_onboarded is false', async () => {
    state.isOnboarded = false
    state.isOnboardingNeeded = true
    state.isGoodPlan = true
    state.totalPercent = 20

    const { checkPlanStatusOnly } = await import('../backend/functions/_backend/utils/plans.ts')
    const pgDb = makePgExecutor()

    await checkPlanStatusOnly(createContext(), UNONBOARDED_ORG_ID, pgDb as any)

    expect(getPgClientMock).not.toHaveBeenCalled()
    expect(withRlsContextMock).not.toHaveBeenCalled()
    expect(executedSql.some(sql => sql.includes('is_onboarded_org'))).toBe(true)
    expect(executedSql.some(sql => sql.includes('is_onboarding_needed_org'))).toBe(true)
    expect(sendNotifToOrgMembersOnceMock).toHaveBeenCalledWith(
      expect.anything(),
      'user:need_onboarding',
      'onboarding',
      expect.anything(),
      UNONBOARDED_ORG_ID,
      UNONBOARDED_ORG_ID,
      pgDb,
    )
  })

  it('reuses the shared client across calculatePlanStatusFresh and getPlanUsageAndFitUncached fallback paths', async () => {
    state.failUncachedMissingFn = true
    state.isGoodPlan = true
    state.totalPercent = 35

    const { calculatePlanStatusFresh } = await import('../backend/functions/_backend/utils/plans.ts')
    const pgDb = makePgExecutor()

    const fallbackMissing = await calculatePlanStatusFresh(createContext(), ORG_ID, pgDb as any)
    expect(fallbackMissing.is_good_plan).toBe(true)
    expect(fallbackMissing.percentUsage.total_percent).toBe(35)
    expect(getPgClientMock).not.toHaveBeenCalled()
    expect(executedSql.some(sql => sql.includes('get_plan_usage_and_fit('))).toBe(true)

    executedSql.length = 0
    state.failUncachedMissingFn = false
    state.failUncached = true

    const fallbackPercent = await calculatePlanStatusFresh(createContext(), ORG_ID, pgDb as any)
    expect(fallbackPercent.is_good_plan).toBe(true)
    expect(getPgClientMock).not.toHaveBeenCalled()
    expect(executedSql.some(sql => sql.includes('get_plan_usage_percent_detailed'))).toBe(true)
  })

  it('preserves exact functional parity when pgClient is omitted by standalone callers', async () => {
    const plans = await import('../backend/functions/_backend/utils/plans.ts')
    const supabase = await import('../backend/functions/_backend/utils/supabase.ts')
    const c = createContext()
    const pgDb = makePgExecutor()

    const withShared = {
      org: await plans.getOrgWithCustomerInfo(c, ORG_ID, pgDb as any),
      planStatus: await plans.calculatePlanStatusFresh(c, ORG_ID, pgDb as any),
      onboarded: await supabase.isOnboardedOrg(c, ORG_ID, pgDb as any),
      onboardingNeeded: await supabase.isOnboardingNeeded(c, ORG_ID, pgDb as any),
      totalStats: await supabase.getTotalStats(c, ORG_ID, pgDb as any),
      planName: await supabase.getCurrentPlanNameOrg(c, ORG_ID, pgDb as any),
      extraMau: await supabase.getOrgExtraMau(c, ORG_ID, pgDb as any),
      bestPlan: await plans.findBestPlan(c, { mau: 1500, storage: 100, build_time_unit: 100 }, pgDb as any),
    }
    expect(getPgClientMock).not.toHaveBeenCalled()
    expect(withRlsContextMock).not.toHaveBeenCalled()

    const withoutShared = {
      org: await plans.getOrgWithCustomerInfo(c, ORG_ID),
      planStatus: await plans.calculatePlanStatusFresh(c, ORG_ID),
      onboarded: await supabase.isOnboardedOrg(c, ORG_ID),
      onboardingNeeded: await supabase.isOnboardingNeeded(c, ORG_ID),
      totalStats: await supabase.getTotalStats(c, ORG_ID),
      planName: await supabase.getCurrentPlanNameOrg(c, ORG_ID),
      extraMau: await supabase.getOrgExtraMau(c, ORG_ID),
      bestPlan: await plans.findBestPlan(c, { mau: 1500, storage: 100, build_time_unit: 100 }),
    }

    expect(withoutShared).toEqual(withShared)
    expect(withRlsContextMock).toHaveBeenCalledTimes(2)
    expect(getPgClientMock).toHaveBeenCalledTimes(8)
    expect(closeClientMock).toHaveBeenCalledTimes(8)
  })

  it('cron_stat_org opens and closes exactly 1 PG connection end-to-end and retries cleanly if the shared client drops', async () => {
    vi.doMock('../backend/functions/_backend/utils/hono.ts', async () => {
      const actual = await vi.importActual<typeof import('../backend/functions/_backend/utils/hono.ts')>(
        '../backend/functions/_backend/utils/hono.ts',
      )
      return {
        ...actual,
        middlewareAPISecret: async (_c: unknown, next: () => Promise<void>) => await next(),
      }
    })
    const { app: cronStatOrg } = await import('../backend/functions/_backend/triggers/cron_stat_org.ts')

    const res = await cronStatOrg.request('http://localhost/', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ orgId: ORG_ID, statsTargetAt: '2026-12-01T00:00:00.000Z' }),
    })

    expect(res.status).toBe(200)
    expect(getPgClientMock).toHaveBeenCalledTimes(1)
    expect(closeClientMock).toHaveBeenCalledTimes(1)
    expect(withRlsContextMock).not.toHaveBeenCalled()

    // Simulate a dead Hyperdrive socket inside getOrgWithCustomerInfo: must retry on 1 fresh client and close both.
    vi.clearAllMocks()
    state.dropOnQuery = 'FROM public.orgs AS o'
    state.dropRemaining = 1

    const retryRes = await cronStatOrg.request('http://localhost/', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ orgId: ORG_ID, statsTargetAt: '2026-12-01T00:00:00.000Z' }),
    })

    expect(retryRes.status).toBe(200)
    expect(getPgClientMock).toHaveBeenCalledTimes(2)
    expect(closeClientMock).toHaveBeenCalledTimes(2)
    expect(withRlsContextMock).not.toHaveBeenCalled()
    vi.doUnmock('../backend/functions/_backend/utils/hono.ts')
  })

  it('cron_sync_sub opens and closes exactly 1 PG connection end-to-end and retries cleanly if the shared client drops after Stripe sync', async () => {
    vi.doMock('../backend/functions/_backend/utils/hono.ts', async () => {
      const actual = await vi.importActual<typeof import('../backend/functions/_backend/utils/hono.ts')>(
        '../backend/functions/_backend/utils/hono.ts',
      )
      return {
        ...actual,
        middlewareAPISecret: async (_c: unknown, next: () => Promise<void>) => await next(),
      }
    })
    const { app: cronSyncSub } = await import('../backend/functions/_backend/triggers/cron_sync_sub.ts')

    const res = await cronSyncSub.request('http://localhost/', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ orgId: ORG_ID }),
    })

    expect(res.status).toBe(200)
    expect(getPgClientMock).toHaveBeenCalledTimes(1)
    expect(closeClientMock).toHaveBeenCalledTimes(1)
    expect(withRlsContextMock).not.toHaveBeenCalled()

    // Drop the idle client on reload after Stripe sync -> retries cleanly on 1 fresh client and closes both.
    vi.clearAllMocks()
    state.dropOnQuery = 'is_onboarded_org'
    state.dropRemaining = 1

    const retryRes = await cronSyncSub.request('http://localhost/', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ orgId: ORG_ID }),
    })

    expect(retryRes.status).toBe(200)
    expect(getPgClientMock).toHaveBeenCalledTimes(2)
    expect(closeClientMock).toHaveBeenCalledTimes(2)
    expect(withRlsContextMock).not.toHaveBeenCalled()
    vi.doUnmock('../backend/functions/_backend/utils/hono.ts')
  })
})
