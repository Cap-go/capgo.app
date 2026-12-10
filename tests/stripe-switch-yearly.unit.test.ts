import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  getActiveSubscriptionId: vi.fn(),
  lookupActiveSubscriptionId: vi.fn(),
  syncSubscriptionData: vi.fn(),
  findPlanByProductId: vi.fn(),
}))

vi.mock('../supabase/functions/_backend/utils/pg_rls.ts', () => ({
  servicePrincipal: {},
  withRlsContext: (_c: unknown, _p: unknown, run: (client: unknown) => unknown) => run({ query: async () => ({ rows: [] }) }),
}))

vi.mock('../supabase/functions/_backend/utils/stripe.ts', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../supabase/functions/_backend/utils/stripe.ts')>()
  return {
    ...actual,
    getActiveSubscriptionId: mocks.getActiveSubscriptionId,
    lookupActiveSubscriptionId: mocks.lookupActiveSubscriptionId,
    syncSubscriptionData: mocks.syncSubscriptionData,
  }
})

vi.mock('../supabase/functions/_backend/utils/stripe_billing.ts', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../supabase/functions/_backend/utils/stripe_billing.ts')>()
  return {
    ...actual,
    findPlanByProductId: mocks.findPlanByProductId,
  }
})

vi.mock('../supabase/functions/_backend/utils/stripe_trial_plan.ts', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../supabase/functions/_backend/utils/stripe_trial_plan.ts')>()
  return {
    ...actual,
    releaseTrialPlanSchedule: vi.fn(),
  }
})

vi.mock('../supabase/functions/_backend/utils/stripe_billing_profile_sync.ts', () => ({
  syncBillingProfile: vi.fn(),
}))

const {
  getSubscriptionSummary,
  switchSubscriptionToYearly,
} = await import('../supabase/functions/_backend/utils/stripe_in_app.ts')
const { getTrialPlanPriceId, parseTrialPlanInterval } = await import('../supabase/functions/_backend/utils/stripe_trial_plan.ts')

function createContext() {
  return { get: (key: string) => key === 'requestId' ? 'req-test' : undefined } as any
}

function createStripe() {
  return {
    customers: { retrieve: vi.fn(), update: vi.fn() },
    subscriptions: { retrieve: vi.fn(), update: vi.fn() },
    subscriptionSchedules: { retrieve: vi.fn() },
  }
}

function createBillingContext(stripe = createStripe()) {
  return { customerId: 'cus_123', billingAccount: 'ee' as const, stripe: stripe as any, publishableKey: 'pk_test_123' }
}

beforeEach(() => {
  vi.resetAllMocks()
  mocks.getActiveSubscriptionId.mockResolvedValue('sub_123')
  mocks.lookupActiveSubscriptionId.mockResolvedValue({ subscriptionId: 'sub_123', known: true })
})

describe('switchSubscriptionToYearly', () => {
  it('switches an active monthly subscription to the matching yearly price (preserving PPP tier)', async () => {
    const stripe = createStripe()
    stripe.subscriptions.retrieve.mockResolvedValue({
      id: 'sub_123',
      status: 'active',
      cancel_at_period_end: false,
      cancel_at: null,
      pause_collection: null,
      schedule: null,
      items: {
        data: [{
          id: 'si_solo',
          quantity: 1,
          current_period_end: 1_900_000_000,
          price: {
            id: 'price_solo_m_p50',
            product: 'prod_solo',
            recurring: { interval: 'month', interval_count: 1, usage_type: 'licensed' },
          },
        }],
      },
    })
    mocks.findPlanByProductId.mockResolvedValue({
      data: {
        name: 'Solo',
        stripe_id: 'prod_solo',
        price_m: 14,
        price_m_id: 'price_solo_m',
        price_y_id: 'price_solo_y',
        regional_price_ids: {
          p50: { price_m_id: 'price_solo_m_p50', price_y_id: 'price_solo_y_p50' },
        },
      },
    })

    const result = await switchSubscriptionToYearly(createContext(), createBillingContext(stripe))
    expect(result.planName).toBe('Solo')
    expect(stripe.subscriptions.update).toHaveBeenCalledWith(
      'sub_123',
      {
        items: [{ id: 'si_solo', price: 'price_solo_y_p50', quantity: 1 }],
        proration_behavior: 'create_prorations',
        payment_behavior: 'error_if_incomplete',
      },
      expect.anything(),
    )
    expect(mocks.syncSubscriptionData).toHaveBeenCalledWith(expect.anything(), 'cus_123', 'sub_123')
  })

  it('rejects switching a subscription that is already yearly', async () => {
    const stripe = createStripe()
    stripe.subscriptions.retrieve.mockResolvedValue({
      id: 'sub_123',
      status: 'active',
      cancel_at_period_end: false,
      cancel_at: null,
      pause_collection: null,
      schedule: null,
      items: {
        data: [{
          id: 'si_maker',
          quantity: 1,
          current_period_end: 1_900_000_000,
          price: {
            id: 'price_maker_y',
            product: 'prod_maker',
            recurring: { interval: 'year', interval_count: 1, usage_type: 'licensed' },
          },
        }],
      },
    })

    await expect(switchSubscriptionToYearly(createContext(), createBillingContext(stripe))).rejects.toThrow('Only monthly subscriptions')
    expect(stripe.subscriptions.update).not.toHaveBeenCalled()
  })

  it('marks active single-item monthly subscriptions as canSwitchToYearly=true and yearly/scheduled as false', async () => {
    const stripe = createStripe()
    stripe.subscriptions.retrieve.mockResolvedValueOnce({
      id: 'sub_123',
      status: 'active',
      cancel_at_period_end: false,
      cancel_at: null,
      pause_collection: null,
      schedule: null,
      items: {
        data: [{
          id: 'si_maker',
          quantity: 1,
          current_period_end: 1_900_000_000,
          price: { recurring: { interval: 'month', interval_count: 1, usage_type: 'licensed' } },
        }],
      },
    })
    const monthlySummary = await getSubscriptionSummary(createContext(), createBillingContext(stripe))
    expect(monthlySummary).toMatchObject({ interval: 'month', canSwitchToYearly: true })

    stripe.subscriptions.retrieve.mockResolvedValueOnce({
      id: 'sub_123',
      status: 'active',
      cancel_at_period_end: false,
      cancel_at: null,
      pause_collection: null,
      schedule: 'sub_sched_1',
      items: {
        data: [{
          id: 'si_maker',
          quantity: 1,
          current_period_end: 1_900_000_000,
          price: { recurring: { interval: 'month', interval_count: 1, usage_type: 'licensed' } },
        }],
      },
    })
    stripe.subscriptionSchedules.retrieve.mockResolvedValueOnce({ status: 'active', end_behavior: 'release', phases: [] })
    const scheduledSummary = await getSubscriptionSummary(createContext(), createBillingContext(stripe))
    expect(scheduledSummary).toMatchObject({ interval: 'month', canSwitchToYearly: false })
  })
})

describe('trial plan yearly interval support', () => {
  it('resolves yearly regional and standard trial plan prices', () => {
    const plan = {
      stripe_id: 'prod_solo',
      price_m_id: 'price_solo_m',
      price_y_id: 'price_solo_y',
      regional_price_ids: {
        p50: { price_m_id: 'price_solo_m_p50', price_y_id: 'price_solo_y_p50' },
      },
    }
    expect(parseTrialPlanInterval('year')).toBe('year')
    expect(parseTrialPlanInterval('month')).toBe('month')
    expect(parseTrialPlanInterval(undefined)).toBeUndefined()
    expect(() => parseTrialPlanInterval('week')).toThrow()
    expect(getTrialPlanPriceId(plan, 'ee', 'p100', 'year')).toBe('price_solo_y')
    expect(getTrialPlanPriceId(plan, 'ee', 'p50', 'year')).toBe('price_solo_y_p50')
  })
})
