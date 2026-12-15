import type Stripe from 'stripe'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { mockPgClient } from './support/reylo-mock-client.ts'

const mocks = vi.hoisted(() => ({
  getActiveSubscriptionId: vi.fn(),
  pgQuery: vi.fn(),
}))

vi.mock('../supabase/functions/_backend/utils/stripe.ts', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../supabase/functions/_backend/utils/stripe.ts')>()
  return {
    ...actual,
    getActiveSubscriptionId: mocks.getActiveSubscriptionId,
  }
})

vi.mock('../supabase/functions/_backend/utils/pg.ts', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../supabase/functions/_backend/utils/pg.ts')>()
  return {
    ...actual,
    getPgClient: vi.fn(async () => mockPgClient(mocks.pgQuery)),
    closeClient: vi.fn(async () => undefined),
  }
})

const {
  actualMonthlyUsdForSubscription,
  creditsForPlanPrice,
  getCancelSaveAlternatives,
  getSaveableMonthlyAmount,
  hasSufficientUsageCredits,
  offerTypeFor,
  planProductIds,
} = await import('../supabase/functions/_backend/utils/cancel_save_offer.ts')

function item(unitAmount: number, interval: 'month' | 'year' = 'month', options: { id?: string, quantity?: number, usageType?: 'licensed' | 'metered', intervalCount?: number, metadata?: Record<string, string> } = {}) {
  return {
    quantity: options.quantity ?? 1,
    price: {
      id: options.id ?? 'price_default',
      unit_amount: unitAmount,
      metadata: options.metadata ?? {},
      recurring: { interval, interval_count: options.intervalCount ?? 1, usage_type: options.usageType ?? 'licensed' },
    },
  }
}

function subscription(overrides: Partial<Record<string, unknown>> = {}, items = [item(2900)]) {
  return {
    status: 'active',
    cancel_at_period_end: false,
    cancel_at: null,
    pause_collection: null,
    discounts: [],
    currency: 'usd',
    items: { data: items },
    ...overrides,
  } as unknown as Stripe.Subscription
}

describe('getSaveableMonthlyAmount', () => {
  it('returns the licensed monthly price of an active monthly plan', () => {
    expect(getSaveableMonthlyAmount(subscription({}, [item(2900, 'month', { quantity: 2 }), item(0, 'month', { usageType: 'metered' })])))
      .toEqual({ amount: 5800, billingAmount: 5800, currency: 'usd', interval: 'month' })
  })

  it('supports active yearly subscriptions with monthly-equivalent amount', () => {
    expect(getSaveableMonthlyAmount(subscription({}, [item(29000, 'year')])))
      .toEqual({ amount: 2417, billingAmount: 29000, currency: 'usd', interval: 'year' })
  })

  it('skips subscriptions that cannot take the discount', () => {
    expect(getSaveableMonthlyAmount(subscription({ status: 'trialing' }))).toBeNull()
    expect(getSaveableMonthlyAmount(subscription({ status: 'past_due' }))).toBeNull()
    expect(getSaveableMonthlyAmount(subscription({ cancel_at_period_end: true }))).toBeNull()
    expect(getSaveableMonthlyAmount(subscription({ cancel_at: 1_900_000_000 }))).toBeNull()
    expect(getSaveableMonthlyAmount(subscription({ pause_collection: { behavior: 'void', resumes_at: 1_900_000_000 } }))).toBeNull()
    expect(getSaveableMonthlyAmount(subscription({ discounts: ['di_existing'] }))).toBeNull()
    expect(getSaveableMonthlyAmount(subscription({}, [item(8700, 'month', { intervalCount: 3 })]))).toBeNull()
    expect(getSaveableMonthlyAmount(subscription({}, [item(0)]))).toBeNull()
  })
})

describe('PPP credit arbitrage protection & leftover credit balance eligibility', () => {
  it('caps save credits to actual billed monthly USD so $7/mo PPP Solo never gets $14', () => {
    expect(creditsForPlanPrice(14, 7)).toBe(7)
    expect(creditsForPlanPrice(14, 7.0)).toBe(7)
    // Never exceeds list price even if billed amount is higher.
    expect(creditsForPlanPrice(14, 20)).toBe(14)
    // Computes actual billed USD directly from USD Stripe unit_amount.
    const pppUsdSub = subscription({ currency: 'usd' }, [item(700, 'month', { id: 'price_solo_m_p50' })])
    expect(actualMonthlyUsdForSubscription(pppUsdSub, { price_m: 14 })).toBe(7)
    expect(creditsForPlanPrice(14, actualMonthlyUsdForSubscription(pppUsdSub, { price_m: 14 }))).toBe(7)
    // Computes actual billed USD from plans.price_amounts for non-USD PPP currency (e.g. INR).
    const pppInrSub = subscription({ currency: 'inr' }, [item(60000, 'month', { id: 'price_solo_m_p50' })])
    expect(actualMonthlyUsdForSubscription(pppInrSub, { price_m: 14, price_amounts: { price_solo_m_p50: 700 } })).toBe(7)
    // Falls back to regional tier share when price_amounts lacks the price id.
    expect(actualMonthlyUsdForSubscription(pppInrSub, {
      price_m: 14,
      regional_price_ids: { p50: { price_m_id: 'price_solo_m_p50' } },
    })).toBe(7)
  })

  it('allows orgs with small leftover credits (< 1 month price) to receive save offers', () => {
    expect(hasSufficientUsageCredits(0, 14)).toBe(false)
    expect(hasSufficientUsageCredits(1, 14)).toBe(false)
    expect(hasSufficientUsageCredits(13.99, 14)).toBe(false)
    expect(hasSufficientUsageCredits(14, 14)).toBe(true)
    expect(hasSufficientUsageCredits(50, 14)).toBe(true)
  })
})

describe('offer by cancel reason', () => {
  it('offers credits worth the plan\'s monthly dollar price to monthly customers who barely use it', () => {
    expect(creditsForPlanPrice(14)).toBe(14)
    expect(creditsForPlanPrice('39')).toBe(39)
    expect(offerTypeFor('unused', 14)).toBe('credits')
    expect(offerTypeFor('other', 39)).toBe('credits')
  })

  it('offers a renewal discount for yearly subscriptions regardless of reason', () => {
    expect(offerTypeFor('unused', 14, 'year')).toBe('discount')
    expect(offerTypeFor('too_expensive', 14, 'year')).toBe('discount')
  })

  it('offers the discount for every other reason', () => {
    for (const reason of ['too_expensive', 'missing_features', 'switched_service', 'too_complex', 'low_quality', 'customer_service'] as const)
      expect(offerTypeFor(reason, 14)).toBe('discount')
  })

  it('falls back to the discount when the plan price is unknown', () => {
    expect(creditsForPlanPrice(null)).toBeNull()
    expect(creditsForPlanPrice(0)).toBeNull()
    expect(offerTypeFor('unused', null)).toBe('discount')
  })

  it('finds the plan from its licensed items only', () => {
    const plan = item(1400)
    const usage = item(0, 'month', { usageType: 'metered' })
    Object.assign(plan.price, { product: 'prod_plan' })
    Object.assign(usage.price, { product: 'prod_usage' })
    const sub = subscription({}, [plan, usage])
    expect(planProductIds(sub)).toEqual(['prod_plan'])
  })
})

describe('getCancelSaveAlternatives', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.getActiveSubscriptionId.mockResolvedValue('sub_123')
    mocks.pgQuery.mockResolvedValue({ rows: [] })
  })

  function billingContext(sub: Stripe.Subscription) {
    return {
      customerId: 'cus_123',
      billingAccount: 'ee' as const,
      publishableKey: 'pk_test',
      stripe: {
        subscriptions: { retrieve: vi.fn().mockResolvedValue(sub) },
        prices: { retrieve: vi.fn() },
      } as any,
    }
  }

  const fakeContext = { get: () => 'req_test' } as any

  it('enables pause for active monthly subscriptions', async () => {
    const plan = item(3900, 'month')
    Object.assign(plan.price, { product: 'prod_solo' })
    const result = await getCancelSaveAlternatives(fakeContext, billingContext(subscription({}, [plan])))
    expect(result.pauseAvailable).toBe(true)
  })

  it('disables pause for yearly subscriptions', async () => {
    const plan = item(39000, 'year')
    Object.assign(plan.price, { product: 'prod_solo' })
    const result = await getCancelSaveAlternatives(fakeContext, billingContext(subscription({}, [plan])))
    expect(result.pauseAvailable).toBe(false)
  })

  it('disables pause for multi-month and scheduled monthly subscriptions', async () => {
    const quarterly = item(8700, 'month', { intervalCount: 3 })
    Object.assign(quarterly.price, { product: 'prod_solo' })
    expect((await getCancelSaveAlternatives(fakeContext, billingContext(subscription({}, [quarterly])))).pauseAvailable).toBe(false)

    const scheduledMonthly = item(3900, 'month')
    Object.assign(scheduledMonthly.price, { product: 'prod_solo' })
    expect((await getCancelSaveAlternatives(fakeContext, billingContext(subscription({ schedule: 'sub_sched_1' }, [scheduledMonthly])))).pauseAvailable).toBe(false)
  })

  it('hides downgrade option when the latest invoice is unpaid and shows it when paid', async () => {
    const plan = item(99000, 'year')
    Object.assign(plan.price, { product: 'prod_team' })
    mocks.pgQuery
      .mockResolvedValueOnce({ rows: [{ name: 'Team' }] })
      .mockResolvedValueOnce({
        rows: [{
          name: 'Maker',
          stripe_id: 'prod_maker',
          price_m_id: 'price_maker_m',
          price_y_id: 'price_maker_y',
          stripe_id_us: null,
          price_m_id_us: null,
          price_y_id_us: null,
          regional_price_ids: null,
        }],
      })

    const unpaid = await getCancelSaveAlternatives(
      fakeContext,
      billingContext(subscription({ latest_invoice: { id: 'in_bt_open', status: 'open', amount_remaining: 99000 } }, [plan])),
    )
    expect(unpaid.downgradeOption).toBeNull()

    const paidCtx = billingContext(subscription({ latest_invoice: { id: 'in_bt_paid', status: 'paid', amount_remaining: 0 } }, [plan]))
    paidCtx.stripe.prices.retrieve.mockResolvedValue({ id: 'price_maker_y', currency: 'usd', unit_amount: 39000 })
    const paid = await getCancelSaveAlternatives(fakeContext, paidCtx)
    expect(paid.downgradeOption).toEqual({
      planName: 'Maker',
      productId: 'prod_maker',
      amount: 39000,
      currency: 'usd',
      interval: 'year',
    })
  })
})
