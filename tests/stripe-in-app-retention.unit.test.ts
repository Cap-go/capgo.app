import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  getActiveSubscriptionId: vi.fn(),
  lookupActiveSubscriptionId: vi.fn(),
  syncSubscriptionData: vi.fn(),
  findPlanByProductId: vi.fn(),
  getTrialPriceTier: vi.fn(async () => 'p100' as const),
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
    getTrialPriceTier: mocks.getTrialPriceTier,
    releaseTrialPlanSchedule: vi.fn(),
  }
})

vi.mock('../supabase/functions/_backend/utils/stripe_billing_profile_sync.ts', () => ({
  syncBillingProfile: vi.fn(),
}))

const {
  computePauseResumeUnix,
  downgradeSubscription,
  parsePauseMonths,
  pauseSubscription,
  resumeSubscription,
} = await import('../supabase/functions/_backend/utils/stripe_in_app.ts')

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
  mocks.getTrialPriceTier.mockResolvedValue('p100')
})

describe('pauseSubscription & resumeSubscription', () => {
  it('validates pause duration strictly to 1, 2, or 3 months', () => {
    expect(parsePauseMonths(1)).toBe(1)
    expect(parsePauseMonths(2)).toBe(2)
    expect(parsePauseMonths(3)).toBe(3)
    expect(() => parsePauseMonths(0)).toThrow()
    expect(() => parsePauseMonths(4)).toThrow()
    expect(() => parsePauseMonths('2')).toThrow()
  })

  it('sets pause_collection void with resumes_at for 1-3 months', async () => {
    const stripe = createStripe()
    const resumesAt = computePauseResumeUnix(2, new Date('2026-06-01T00:00:00.000Z'))
    expect(new Date(resumesAt * 1000).toISOString()).toBe('2026-08-01T00:00:00.000Z')

    stripe.subscriptions.retrieve
      .mockResolvedValueOnce({
        id: 'sub_123',
        status: 'active',
        cancel_at_period_end: false,
        cancel_at: null,
        schedule: null,
        items: {
          data: [{
            price: { recurring: { interval: 'month', interval_count: 1, usage_type: 'licensed' } },
          }],
        },
      })
      .mockResolvedValueOnce({
        id: 'sub_123',
        status: 'active',
        cancel_at_period_end: false,
        cancel_at: null,
        pause_collection: { behavior: 'void', resumes_at: 1_900_000_000 },
        items: { data: [{ current_period_end: 1_890_000_000, price: { recurring: { interval: 'month', interval_count: 1, usage_type: 'licensed' } } }] },
      })

    const summary = await pauseSubscription(createContext(), createBillingContext(stripe), 2)
    expect(stripe.subscriptions.update).toHaveBeenCalledWith(
      'sub_123',
      { pause_collection: { behavior: 'void', resumes_at: expect.any(Number) } },
      expect.anything(),
    )
    expect(mocks.syncSubscriptionData).toHaveBeenCalledWith(expect.anything(), 'cus_123', 'sub_123')
    expect(summary?.pausedUntil).toBe(new Date(1_900_000_000 * 1000).toISOString())
  })

  it('rejects pausing annual subscriptions so pause_collection void never voids an annual renewal', async () => {
    const stripe = createStripe()
    stripe.subscriptions.retrieve.mockResolvedValueOnce({
      id: 'sub_annual',
      status: 'active',
      cancel_at_period_end: false,
      cancel_at: null,
      schedule: null,
      items: {
        data: [{
          price: { recurring: { interval: 'year', interval_count: 1, usage_type: 'licensed' } },
        }],
      },
    })

    await expect(pauseSubscription(createContext(), createBillingContext(stripe), 1))
      .rejects.toMatchObject({
        status: 400,
        cause: expect.objectContaining({ error: 'pause_monthly_only' }),
      })
    expect(stripe.subscriptions.update).not.toHaveBeenCalled()
    expect(mocks.syncSubscriptionData).not.toHaveBeenCalled()
  })

  it('rejects pausing multi-month or mixed annual/metered subscriptions', async () => {
    const stripe = createStripe()
    stripe.subscriptions.retrieve
      .mockResolvedValueOnce({
        id: 'sub_quarterly',
        status: 'active',
        cancel_at_period_end: false,
        cancel_at: null,
        schedule: null,
        items: {
          data: [{
            price: { recurring: { interval: 'month', interval_count: 3, usage_type: 'licensed' } },
          }],
        },
      })
      .mockResolvedValueOnce({
        id: 'sub_mixed',
        status: 'active',
        cancel_at_period_end: false,
        cancel_at: null,
        schedule: null,
        items: {
          data: [
            { price: { recurring: { interval: 'month', interval_count: 1, usage_type: 'metered' } } },
            { price: { recurring: { interval: 'year', interval_count: 1, usage_type: 'licensed' } } },
          ],
        },
      })

    await expect(pauseSubscription(createContext(), createBillingContext(stripe), 1))
      .rejects.toMatchObject({ status: 400, cause: expect.objectContaining({ error: 'pause_monthly_only' }) })
    await expect(pauseSubscription(createContext(), createBillingContext(stripe), 1))
      .rejects.toMatchObject({ status: 400, cause: expect.objectContaining({ error: 'pause_monthly_only' }) })
    expect(stripe.subscriptions.update).not.toHaveBeenCalled()
  })

  it('clears pause_collection when resuming a paused subscription', async () => {
    const stripe = createStripe()
    stripe.subscriptions.retrieve.mockResolvedValue({
      id: 'sub_123',
      status: 'active',
      cancel_at_period_end: false,
      cancel_at: null,
      pause_collection: { behavior: 'void', resumes_at: 1_900_000_000 },
      items: { data: [] },
    })
    stripe.subscriptions.update.mockResolvedValue({ currency: 'usd' })

    await resumeSubscription(createContext(), createBillingContext(stripe))
    expect(stripe.subscriptions.update).toHaveBeenCalledWith(
      'sub_123',
      expect.objectContaining({ pause_collection: '' }),
      expect.anything(),
    )
  })
})

describe('downgradeSubscription', () => {
  it('downgrades Team -> Maker keeping the current billing interval', async () => {
    const stripe = createStripe()
    stripe.subscriptions.retrieve.mockResolvedValue({
      id: 'sub_123',
      status: 'active',
      cancel_at_period_end: false,
      cancel_at: null,
      schedule: null,
      items: {
        data: [{
          id: 'si_team',
          quantity: 1,
          current_period_end: 1_900_000_000,
          price: {
            id: 'price_team_m',
            product: 'prod_team',
            recurring: { interval: 'month', interval_count: 1, usage_type: 'licensed' },
          },
        }],
      },
    })
    mocks.findPlanByProductId.mockImplementation(async (_c: unknown, id: string) => {
      if (id === 'prod_team')
        return { data: { name: 'Team', stripe_id: 'prod_team', price_m: 99, price_m_id: 'price_team_m', price_y_id: 'price_team_y', regional_price_ids: null } }
      if (id === 'prod_maker')
        return { data: { name: 'Maker', stripe_id: 'prod_maker', price_m: 39, price_m_id: 'price_maker_m', price_y_id: 'price_maker_y', regional_price_ids: null } }
      return { data: null }
    })

    const result = await downgradeSubscription(createContext(), createBillingContext(stripe), 'prod_maker')
    expect(result.planName).toBe('Maker')
    expect(stripe.subscriptions.update).toHaveBeenCalledWith(
      'sub_123',
      {
        items: [{ id: 'si_team', price: 'price_maker_m', quantity: 1 }],
        proration_behavior: 'create_prorations',
      },
      expect.anything(),
    )
    expect(mocks.syncSubscriptionData).toHaveBeenCalledWith(expect.anything(), 'cus_123', 'sub_123')
  })

  it('rejects upgrading through the downgrade endpoint', async () => {
    const stripe = createStripe()
    stripe.subscriptions.retrieve.mockResolvedValue({
      id: 'sub_123',
      status: 'active',
      cancel_at_period_end: false,
      cancel_at: null,
      schedule: null,
      items: {
        data: [{
          id: 'si_solo',
          quantity: 1,
          price: { id: 'price_solo_m', product: 'prod_solo', recurring: { interval: 'month', interval_count: 1, usage_type: 'licensed' } },
        }],
      },
    })
    mocks.findPlanByProductId.mockImplementation(async (_c: unknown, id: string) => {
      if (id === 'prod_solo')
        return { data: { name: 'Solo', stripe_id: 'prod_solo', price_m: 14, price_m_id: 'price_solo_m', price_y_id: 'price_solo_y' } }
      return { data: { name: 'Team', stripe_id: 'prod_team', price_m: 99, price_m_id: 'price_team_m', price_y_id: 'price_team_y' } }
    })

    await expect(downgradeSubscription(createContext(), createBillingContext(stripe), 'prod_team')).rejects.toThrow('lower tier')
    expect(stripe.subscriptions.update).not.toHaveBeenCalled()
  })
})
