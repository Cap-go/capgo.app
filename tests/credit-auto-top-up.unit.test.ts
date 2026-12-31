import type Stripe from 'stripe'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { extractDataEvent } from '../backend/functions/_backend/utils/stripe_event.ts'
import {
  AUTO_TOP_UP_COOLDOWN_MS,
  AUTO_TOP_UP_KIND,
  customerHasSavedPaymentMethod,
  getAutoTopUpSettings,
  handleAutoTopUpInvoicePaid,
  maybeAutoTopUpCredits,
  normalizeAutoTopUpMonthlyLimit,
  payAutoTopUpInvoice,
  shouldAttemptAutoTopUp,
} from '../backend/functions/_backend/utils/credit_auto_top_up.ts'
import { mockPgClient } from './support/reylo-mock-client.ts'

const {
  queryMock,
  withRlsContextMock,
  withRlsContextExitMock,
  getStripeMock,
  getOneTimePriceIdMock,
  getBillingAccountForCustomerSpy,
} = vi.hoisted(() => ({
  queryMock: vi.fn(),
  withRlsContextMock: vi.fn(),
  withRlsContextExitMock: vi.fn(),
  getStripeMock: vi.fn(),
  getOneTimePriceIdMock: vi.fn(),
  getBillingAccountForCustomerSpy: vi.fn(),
}))

vi.mock('../backend/functions/_backend/utils/pg_rls.ts', async importOriginal => ({
  ...await importOriginal<typeof import('../backend/functions/_backend/utils/pg_rls.ts')>(),
  withRlsContext: async (c: unknown, principal: unknown, run: (client: unknown) => Promise<unknown>) => {
    expect(principal).toEqual({ kind: 'service' })
    withRlsContextMock(c, principal)
    try {
      return await run(mockPgClient(queryMock))
    }
    finally {
      withRlsContextExitMock(c, principal)
    }
  },
}))

vi.mock('../backend/functions/_backend/utils/stripe.ts', async (importOriginal) => {
  const original = await importOriginal<typeof import('../backend/functions/_backend/utils/stripe.ts')>()
  return {
    ...original,
    getStripe: (...args: Parameters<typeof original.getStripe>) => getStripeMock(...args),
    getOneTimePriceId: (...args: Parameters<typeof original.getOneTimePriceId>) => getOneTimePriceIdMock(...args),
    getBillingAccountForCustomer: (...args: Parameters<typeof original.getBillingAccountForCustomer>) => {
      getBillingAccountForCustomerSpy(...args)
      return original.getBillingAccountForCustomer(...args)
    },
  }
})

describe('credit auto top-up decision', () => {
  const base = { enabled: true, availableCredits: 0, threshold: 10, lastAttemptAt: null as string | null }
  const now = Date.parse('2026-08-24T12:00:00.000Z')
  it.concurrent.each([
    ['does not attempt when disabled', { enabled: false }, false],
    ['does not attempt when available credits are at the threshold', { availableCredits: 10 }, false],
    ['does not attempt below the $10 minimum threshold', { threshold: 9 }, false],
    ['attempts when enabled, below threshold, and off cooldown', { availableCredits: 3 }, true],
    ['does not attempt during the cooldown window', { lastAttemptAt: '2026-08-24T11:30:00.000Z', now }, false],
    ['attempts again after the cooldown window ends', { lastAttemptAt: '2026-08-24T10:59:00.000Z', now }, true],
    ['attempts when the last attempt timestamp is unparsable', { lastAttemptAt: 'not-a-date' }, true],
    ['ignores the monthly limit when it is 0', { monthlyLimit: 0, monthlyTotal: 1000 }, true],
    ['attempts while the next charge fits in the monthly limit', { monthlyLimit: 30, monthlyTotal: 20 }, true],
    ['stops when the next charge would exceed the monthly limit', { monthlyLimit: 25, monthlyTotal: 20 }, false],
    // Regression (found by model checking): a charge whose credits have not landed
    // still counts, so a failed grant can no longer let every hourly claim charge again.
    ['counts unsettled charges toward the monthly limit', { monthlyLimit: 29, monthlyTotal: 10, unsettledTotal: 10 }, false],
    ['the same charge fits once the unsettled one is settled or released', { monthlyLimit: 29, monthlyTotal: 10 }, true],
    ['does not attempt while a recent charge is unsettled, even without a limit', { monthlyLimit: 0, hasRecentUnsettled: true }, false],
  ])('%s', (_label, overrides, expected) => {
    expect(shouldAttemptAutoTopUp({ ...base, ...overrides })).toBe(expected)
  })
})

describe('credit auto top-up monthly limit validation', () => {
  it.concurrent('accepts 0 as no limit', () => {
    expect(normalizeAutoTopUpMonthlyLimit(0, 10)).toBe(0)
  })

  it.concurrent('accepts a limit at least equal to the top-up amount', () => {
    expect(normalizeAutoTopUpMonthlyLimit(10, 10)).toBe(10)
    expect(normalizeAutoTopUpMonthlyLimit('100.7', 25)).toBe(100)
  })

  it.concurrent('rejects negative, non-finite, or too-small limits', () => {
    expect(normalizeAutoTopUpMonthlyLimit(-1, 10)).toBeNull()
    expect(normalizeAutoTopUpMonthlyLimit(Number.POSITIVE_INFINITY, 10)).toBeNull()
    expect(normalizeAutoTopUpMonthlyLimit('abc', 10)).toBeNull()
    expect(normalizeAutoTopUpMonthlyLimit(5, 10)).toBeNull()
    expect(normalizeAutoTopUpMonthlyLimit(1_000_000_000_000, 10)).toBeNull()
  })

  it.concurrent('rejects malformed values instead of treating them as no limit', () => {
    expect(normalizeAutoTopUpMonthlyLimit(null, 10)).toBeNull()
    expect(normalizeAutoTopUpMonthlyLimit(false, 10)).toBeNull()
    expect(normalizeAutoTopUpMonthlyLimit('', 10)).toBeNull()
    expect(normalizeAutoTopUpMonthlyLimit('  ', 10)).toBeNull()
  })
})

describe('credit auto top-up invoice', () => {
  const context = { get: () => 'request-id' } as any
  const input = {
    orgId: 'org_1',
    customerId: 'cus_1',
    quantity: 25,
    productId: 'prod_credits',
    priceId: 'price_credits',
    paymentMethodId: 'pm_1',
    automaticTax: true,
  }

  // paid: card charged. declined: pay throws. unpaid: pay returns an open invoice.
  // covered: the customer balance pays it at finalize. item_error: adding the line fails.
  // lost: the card is charged but the pay response never arrives.
  function fakeStripe(mode: 'paid' | 'declined' | 'unpaid' | 'covered' | 'item_error' | 'lost') {
    const state: { status: string } = { status: 'draft' }
    const payments = { data: mode === 'covered' ? [] : [{ payment: { type: 'payment_intent', payment_intent: 'pi_1' } }] }
    const stripe = {
      subscriptions: { list: vi.fn().mockResolvedValue({ data: [] }) },
    customers: { retrieve: vi.fn(async () => ({ currency: 'eur' })) },
      prices: { retrieve: vi.fn(async () => ({ active: true, type: 'one_time', billing_scheme: 'per_unit', currency: 'usd', unit_amount: 100, currency_options: { eur: { unit_amount: 92 } } })) },
      invoices: {
        create: vi.fn(async () => ({ id: 'in_1', status: 'draft' })),
        finalizeInvoice: vi.fn(async () => Object.assign(state, { status: mode === 'covered' ? 'paid' : 'open', id: 'in_1', payments })),
        pay: vi.fn(async () => {
          if (mode === 'declined')
            throw new Error('card_declined')
          if (mode === 'lost') {
            state.status = 'paid'
            throw new Error('socket hang up')
          }
          return Object.assign(state, { status: mode === 'unpaid' ? 'open' : 'paid' })
        }),
        retrieve: vi.fn(async () => ({ id: 'in_1', ...state })),
        voidInvoice: vi.fn(async () => Object.assign(state, { status: 'void' })),
        del: vi.fn(async () => ({ id: 'in_1', deleted: true })),
      },
      invoiceItems: {
        create: vi.fn(async () => {
          if (mode === 'item_error')
            throw new Error('invalid_price')
          return { id: 'ii_1' }
        }),
      },
      paymentIntents: { update: vi.fn(async () => ({ id: 'pi_1' })) },
    } as unknown as Stripe
    return stripe as any
  }

  it('bills the top-up through a paid invoice and tags its PaymentIntent', async () => {
    const stripe = fakeStripe('paid')
    await expect(payAutoTopUpInvoice(context, stripe, { ...input, claimId: 'claim_1' })).resolves.toEqual({ paymentId: 'pi_1' })

    expect(stripe.invoices.create).toHaveBeenCalledWith(expect.objectContaining({
      customer: 'cus_1',
      currency: 'eur',
      automatic_tax: { enabled: true },
      pending_invoice_items_behavior: 'exclude',
      metadata: expect.objectContaining({ kind: AUTO_TOP_UP_KIND, orgId: 'org_1', intendedQuantity: '25', claimId: 'claim_1' }),
    }), expect.anything())
    expect(stripe.invoiceItems.create).toHaveBeenCalledWith(expect.objectContaining({
      invoice: 'in_1',
      pricing: { price: 'price_credits' },
      currency: 'eur',
      quantity: 25,
    }), expect.anything())
    expect(stripe.paymentIntents.update).toHaveBeenCalledWith('pi_1', { metadata: expect.objectContaining({ kind: AUTO_TOP_UP_KIND, claimId: 'claim_1' }) })
    expect(stripe.invoices.pay).toHaveBeenCalledWith('in_1', expect.objectContaining({ payment_method: 'pm_1', off_session: true }))
    expect(stripe.invoices.voidInvoice).not.toHaveBeenCalled()
  })

  it('voids the invoice when the card is declined', async () => {
    const stripe = fakeStripe('declined')
    await expect(payAutoTopUpInvoice(context, stripe, input)).resolves.toEqual({ paymentId: null, notCharged: true })
    expect(stripe.invoices.voidInvoice).toHaveBeenCalledWith('in_1')
  })

  it('voids the invoice when the payment does not settle', async () => {
    const stripe = fakeStripe('unpaid')
    await expect(payAutoTopUpInvoice(context, stripe, input)).resolves.toEqual({ paymentId: null, notCharged: true })
    expect(stripe.invoices.voidInvoice).toHaveBeenCalledWith('in_1')
  })

  it('returns the invoice id when the customer balance pays it at finalize', async () => {
    const stripe = fakeStripe('covered')
    await expect(payAutoTopUpInvoice(context, stripe, input)).resolves.toEqual({ paymentId: 'in_1' })
    expect(stripe.invoices.pay).not.toHaveBeenCalled()
    expect(stripe.paymentIntents.update).not.toHaveBeenCalled()
  })

  it('deletes the draft when building the invoice fails', async () => {
    const stripe = fakeStripe('item_error')
    await expect(payAutoTopUpInvoice(context, stripe, input)).resolves.toEqual({ paymentId: null, notCharged: true })
    expect(stripe.invoices.del).toHaveBeenCalledWith('in_1')
    expect(stripe.invoices.finalizeInvoice).not.toHaveBeenCalled()
  })

  // Regression: the request fails after the card was charged. Reporting "not charged"
  // would release the claim and let the next claim charge again before the credits land.
  it('keeps the claim when the card may have been charged', async () => {
    const stripe = fakeStripe('lost')
    await expect(payAutoTopUpInvoice(context, stripe, input)).resolves.toEqual({ paymentId: null, notCharged: false })
    expect(stripe.invoices.voidInvoice).not.toHaveBeenCalled()
  })
})

describe('credit auto top-up invoice webhook', () => {
  const context = { get: () => 'request-id' } as any
  const event = (invoice: Record<string, unknown>) => ({ type: 'invoice.updated', created: 1_711_925_200, data: { object: { id: 'in_1', object: 'invoice', customer: 'cus_1', status: 'paid', ...invoice } } }) as unknown as Stripe.Event

  it('routes the paid auto top-up invoice to its customer through the webhook extraction', () => {
    const invoice = event({ metadata: { kind: AUTO_TOP_UP_KIND, orgId: 'org_1', intendedQuantity: '25' }, amount_paid: 0 })
    expect(extractDataEvent(context, invoice).data.customer_id).toBe('cus_1')
  })

  it('leaves other invoices to the regular invoice handlers', async () => {
    await expect(handleAutoTopUpInvoicePaid(context, event({ metadata: {}, amount_paid: 0 }), 'org_1')).resolves.toBe(false)
  })

  it('leaves card-paid auto top-up invoices to the PaymentIntent webhook', async () => {
    const invoice = event({ metadata: { kind: AUTO_TOP_UP_KIND, orgId: 'org_1', intendedQuantity: '25' }, amount_paid: 2500 })
    await expect(handleAutoTopUpInvoicePaid(context, invoice, 'org_1')).resolves.toBe(true)
  })

  it('grants a balance-paid auto top-up from the invoice, keyed by the invoice id', async () => {
    const orgId = '00000000-0000-4000-8000-000000000001'
    queryMock.mockResolvedValueOnce({
      rowCount: 1,
      rows: [{ grant_id: '00000000-0000-4000-8000-000000000002', transaction_id: 1n, available_credits: '25', total_credits: '25', next_expiration: null }],
    })
    const invoice = event({ metadata: { kind: AUTO_TOP_UP_KIND, orgId, intendedQuantity: '25' }, amount_paid: 0 })
    await expect(handleAutoTopUpInvoicePaid(context, invoice, orgId)).resolves.toBe(true)
    const [text, values] = queryMock.mock.calls[0] as [string, unknown[]]
    expect(text).toContain('public.top_up_usage_credits(')
    expect(values.slice(0, 2)).toEqual([orgId, '25'])
    expect(JSON.parse(values[4] as string)).toMatchObject({ paymentIntentId: 'in_1', quantity: 25 })
  })

  it('settles the claim that charged a balance-paid top-up', async () => {
    const orgId = '00000000-0000-4000-8000-000000000001'
    queryMock.mockResolvedValueOnce({
      rowCount: 1,
      rows: [{ grant_id: '00000000-0000-4000-8000-000000000002', transaction_id: 1n, available_credits: '25', total_credits: '25', next_expiration: null }],
    })
    const invoice = event({ metadata: { kind: AUTO_TOP_UP_KIND, orgId, intendedQuantity: '25', claimId: 'claim_1' }, amount_paid: 0 })
    await expect(handleAutoTopUpInvoicePaid(context, invoice, orgId)).resolves.toBe(true)
    const [, values] = queryMock.mock.calls.at(-1) as [string, unknown[]]
    expect(JSON.parse(values[4] as string)).toMatchObject({ paymentIntentId: 'in_1', claimId: 'claim_1' })
  })
})

const TEST_ORG_ID = '00000000-0000-4000-8000-000000000001'
const TEST_CLAIM_ID = '00000000-0000-4000-8000-000000000009'

function makeContext(envOverrides: Record<string, string> = {}) {
  return {
    get: () => 'request-id',
    env: {
      STRIPE_SECRET_KEY: 'sk_test_ee_key',
      STRIPE_SECRET_KEY_US: 'sk_test_us_key',
      ...envOverrides,
    },
  } as any
}

function makeOrgBillingRow(overrides: Record<string, unknown> = {}) {
  return {
    id: TEST_ORG_ID,
    name: 'Example Org',
    created_by: '00000000-0000-4000-8000-000000000010',
    created_at: '2026-01-01T00:00:00.000Z',
    management_email: 'billing@example.com',
    customer_id: 'cus_test_1',
    has_usage_credits: false,
    auto_top_up_enabled: false,
    auto_top_up_threshold: '25',
    auto_top_up_monthly_limit: '0',
    auto_top_up_last_attempt_at: null,
    stats_updated_at: null,
    last_stats_updated_at: null,
    stats_refresh_requested_at: null,
    enforcing_2fa: false,
    enforce_hashed_api_keys: false,
    require_apikey_expiration: false,
    max_apikey_expiration_days: null,
    enforce_encrypted_bundles: false,
    password_policy_config: null,
    ...overrides,
  }
}

function makeStripeInfoRow(overrides: Record<string, unknown> = {}) {
  return {
    id: 1,
    customer_id: 'cus_test_1',
    subscription_id: 'sub_test_1',
    product_id: 'prod_plan_1',
    price_id: 'price_plan_1',
    status: 'succeeded',
    is_good_plan: true,
    is_above_plan: false,
    billing_account: 'ee',
    billing_currency: 'usd',
    customer_country: 'FR',
    trial_at: '2026-01-01T00:00:00.000Z',
    paid_at: '2026-01-01T00:00:00.000Z',
    canceled_at: null,
    upgraded_at: null,
    past_due_at: null,
    last_stripe_event_at: null,
    subscription_anchor_start: '2026-01-01T00:00:00.000Z',
    subscription_anchor_end: '2026-02-01T00:00:00.000Z',
    mau_exceeded: false,
    storage_exceeded: false,
    bandwidth_exceeded: false,
    build_time_exceeded: false,
    terminal_time_exceeded: false,
    plan_usage: 0n,
    extra_mau: 0n,
    created_at: '2026-01-01T00:00:00.000Z',
    updated_at: '2026-01-01T00:00:00.000Z',
    ...overrides,
  }
}

function makePlanRow(overrides: Record<string, unknown> = {}) {
  return {
    created_at: '2026-01-01T00:00:00.000Z',
    updated_at: '2026-01-01T00:00:00.000Z',
    name: 'Maker',
    description: 'Maker plan',
    price_m: 100n,
    price_y: 1000n,
    stripe_id: 'prod_plan_1',
    id: 'plan_1',
    price_m_id: 'price_m_1',
    price_y_id: 'price_y_1',
    storage: 100n,
    bandwidth: 100n,
    mau: 1000n,
    market_desc: null,
    build_time_unit: 100n,
    credit_id: 'prod_credits_ee',
    native_build_concurrency: 1,
    stripe_id_us: 'prod_plan_1_us',
    price_m_id_us: 'price_m_1_us',
    price_y_id_us: 'price_y_1_us',
    credit_id_us: 'prod_credits_us',
    alt_price_m_ids: [],
    alt_price_y_ids: [],
    regional_price_ids: {},
    native_build_queue_priority: 1,
    observe_events: 1000n,
    price_amounts: {},
    terminal_time_unit: 100n,
    terminal_concurrency: 1,
    terminal_max_session_minutes: 30,
    ...overrides,
  }
}

function makeStripeClientForAutoTopUp(options?: {
  customer?: Record<string, unknown>
  listCards?: Array<{ id: string, type: string }>
  retrievePm?: Record<string, unknown>
  onCustomerRetrieve?: (customerId: string, params?: unknown) => void
}) {
  const customer = options?.customer ?? {
    id: 'cus_test_1',
    currency: 'usd',
    invoice_settings: {
      default_payment_method: { id: 'pm_card_1', type: 'card' },
    },
    tax: { automatic_tax: 'supported' },
  }
  const payments = { data: [{ payment: { type: 'payment_intent', payment_intent: 'pi_top_up_1' } }] }
  return {
    customers: {
      retrieve: vi.fn(async (customerId: string, params?: unknown) => {
        options?.onCustomerRetrieve?.(customerId, params)
        return customer
      }),
    },
    paymentMethods: {
      retrieve: vi.fn(async () => options?.retrievePm ?? { id: 'pm_fallback_1', type: 'card' }),
      list: vi.fn(async () => ({ data: options?.listCards ?? [] })),
    },
    subscriptions: { list: vi.fn(async () => ({ data: [] })) },
    prices: {
      retrieve: vi.fn(async () => ({
        active: true,
        type: 'one_time',
        billing_scheme: 'per_unit',
        currency: 'usd',
        unit_amount: 100,
        currency_options: {},
      })),
    },
    invoices: {
      create: vi.fn(async () => ({ id: 'in_top_up_1', status: 'draft' })),
      finalizeInvoice: vi.fn(async () => ({ id: 'in_top_up_1', status: 'open', payments })),
      pay: vi.fn(async () => ({ id: 'in_top_up_1', status: 'paid', payments })),
      retrieve: vi.fn(async () => ({ id: 'in_top_up_1', status: 'open' })),
      voidInvoice: vi.fn(async () => ({ id: 'in_top_up_1', status: 'void' })),
      del: vi.fn(async () => ({ id: 'in_top_up_1', deleted: true })),
    },
    invoiceItems: { create: vi.fn(async () => ({ id: 'ii_top_up_1' })) },
    paymentIntents: { update: vi.fn(async () => ({ id: 'pi_top_up_1' })) },
  } as unknown as Stripe
}

describe('maybeAutoTopUpCredits fast-skip and coalescing', () => {
  beforeEach(() => {
    vi.resetAllMocks()
    vi.stubEnv('STRIPE_SECRET_KEY', 'sk_test_ee_key')
    vi.stubEnv('STRIPE_SECRET_KEY_US', 'sk_test_us_key')
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllEnvs()
  })

  it('fast-skips a disabled paying org inside 1 RLS transaction with 1 org read, 0 downstream queries, and 0 Stripe calls', async () => {
    queryMock.mockResolvedValueOnce({ rowCount: 1, rows: [makeOrgBillingRow({ auto_top_up_enabled: false })] })
    const context = makeContext()

    await expect(maybeAutoTopUpCredits(context, TEST_ORG_ID)).resolves.toBe(false)

    expect(withRlsContextMock).toHaveBeenCalledTimes(1)
    expect(withRlsContextExitMock).toHaveBeenCalledTimes(1)
    expect(queryMock).toHaveBeenCalledTimes(1)
    expect(String(queryMock.mock.calls[0][0])).toContain('FROM public.orgs')
    expect(getBillingAccountForCustomerSpy).not.toHaveBeenCalled()
    expect(getOneTimePriceIdMock).not.toHaveBeenCalled()
    expect(getStripeMock).not.toHaveBeenCalled()
  })

  it('fast-skips an org with threshold below the $10 minimum after 1 org read without downstream queries', async () => {
    queryMock.mockResolvedValueOnce({
      rowCount: 1,
      rows: [makeOrgBillingRow({ auto_top_up_enabled: true, auto_top_up_threshold: '9' })],
    })

    await expect(maybeAutoTopUpCredits(makeContext(), TEST_ORG_ID)).resolves.toBe(false)

    expect(withRlsContextMock).toHaveBeenCalledTimes(1)
    expect(queryMock).toHaveBeenCalledTimes(1)
    expect(String(queryMock.mock.calls[0][0])).toContain('FROM public.orgs')
    expect(getStripeMock).not.toHaveBeenCalled()
  })

  it('returns false with 0 Stripe calls and no product-lookup error log when the initial org read fails', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    queryMock.mockRejectedValueOnce(new Error('transient read error'))

    try {
      await expect(maybeAutoTopUpCredits(makeContext(), TEST_ORG_ID)).resolves.toBe(false)
      expect(withRlsContextMock).toHaveBeenCalledTimes(1)
      expect(withRlsContextExitMock).toHaveBeenCalledTimes(1)
      expect(getStripeMock).not.toHaveBeenCalled()
      expect(errorSpy).not.toHaveBeenCalled()
    }
    finally {
      errorSpy.mockRestore()
    }
  })

  it('skips a cooldown-active org after 1 org read with 0 downstream queries and 0 Stripe calls', async () => {
    vi.useFakeTimers()
    const now = Date.parse('2026-08-24T12:00:00.000Z')
    vi.setSystemTime(now)
    const recentAttempt = new Date(now - AUTO_TOP_UP_COOLDOWN_MS + 1000).toISOString()
    queryMock.mockResolvedValueOnce({
      rowCount: 1,
      rows: [makeOrgBillingRow({ auto_top_up_enabled: true, auto_top_up_last_attempt_at: recentAttempt })],
    })

    await expect(maybeAutoTopUpCredits(makeContext(), TEST_ORG_ID)).resolves.toBe(false)

    expect(withRlsContextMock).toHaveBeenCalledTimes(1)
    expect(queryMock).toHaveBeenCalledTimes(1)
    expect(String(queryMock.mock.calls[0][0])).toContain('FROM public.orgs')
    expect(getStripeMock).not.toHaveBeenCalled()
  })

  it('proceeds when the cooldown has expired and coalesces org, stripe_info, plan, and claim into one RLS transaction', async () => {
    vi.useFakeTimers()
    const now = Date.parse('2026-08-24T12:00:00.000Z')
    vi.setSystemTime(now)
    const expiredAttempt = new Date(now - AUTO_TOP_UP_COOLDOWN_MS).toISOString()

    queryMock
      .mockResolvedValueOnce({
        rowCount: 1,
        rows: [makeOrgBillingRow({ auto_top_up_enabled: true, auto_top_up_last_attempt_at: expiredAttempt })],
      })
      .mockResolvedValueOnce({ rowCount: 1, rows: [makeStripeInfoRow()] })
      .mockResolvedValueOnce({ rowCount: 1, rows: [makePlanRow()] })
      .mockResolvedValueOnce({
        rowCount: 1,
        rows: [{ claimed: false, auto_top_up_enabled: true, auto_top_up_threshold: '25', customer_id: 'cus_test_1', available_credits: '30', claim_id: null }],
      })

    await expect(maybeAutoTopUpCredits(makeContext(), TEST_ORG_ID)).resolves.toBe(false)

    expect(withRlsContextMock).toHaveBeenCalledTimes(1)
    const sqlTexts = queryMock.mock.calls.map(([sql]) => String(sql))
    expect(sqlTexts.filter(sql => sql.includes('FROM public.orgs'))).toHaveLength(1)
    expect(sqlTexts.filter(sql => sql.includes('FROM public.stripe_info'))).toHaveLength(1)
    expect(sqlTexts.filter(sql => sql.includes('FROM public.plans'))).toHaveLength(1)
    expect(sqlTexts.filter(sql => sql.includes('try_claim_credit_auto_top_up'))).toHaveLength(1)
    expect(getBillingAccountForCustomerSpy).not.toHaveBeenCalled()
    expect(getStripeMock).not.toHaveBeenCalled()
  })

  it('deduplicates stripe_info, closes DB before Stripe HTTP, and expands payment method + tax in 1 customer retrieve', async () => {
    const timeline: string[] = []
    withRlsContextExitMock.mockImplementation(() => {
      timeline.push('rls:exit')
    })

    queryMock
      .mockImplementationOnce(async () => {
        timeline.push('tx_org')
        return { rowCount: 1, rows: [makeOrgBillingRow({ auto_top_up_enabled: true, auto_top_up_threshold: '25' })] }
      })
      .mockImplementationOnce(async () => {
        timeline.push('tx_stripe_info')
        return { rowCount: 1, rows: [makeStripeInfoRow({ billing_account: 'ee', product_id: 'prod_plan_1' })] }
      })
      .mockImplementationOnce(async () => {
        timeline.push('tx_plan')
        return { rowCount: 1, rows: [makePlanRow({ credit_id: 'prod_credits_ee' })] }
      })
      .mockImplementationOnce(async () => {
        timeline.push('tx_claim')
        return {
          rowCount: 1,
          rows: [{ claimed: true, auto_top_up_enabled: true, auto_top_up_threshold: '25', customer_id: 'cus_test_1', available_credits: '0', claim_id: TEST_CLAIM_ID }],
        }
      })
      .mockImplementationOnce(async () => {
        timeline.push('tx_grant')
        return {
          rowCount: 1,
          rows: [{ grant_id: '00000000-0000-4000-8000-000000000002', transaction_id: 1n, available_credits: '25', total_credits: '25', next_expiration: null }],
        }
      })

    getOneTimePriceIdMock.mockImplementationOnce(async () => {
      timeline.push('stripe_price_lookup')
      return 'price_credits_ee'
    })
    const stripe = makeStripeClientForAutoTopUp({
      onCustomerRetrieve: (_id, params) => {
        timeline.push(params ? 'stripe_customer_expanded' : 'stripe_customer_quote')
      },
    })
    getStripeMock.mockReturnValue(stripe)

    await expect(maybeAutoTopUpCredits(makeContext(), TEST_ORG_ID)).resolves.toBe(true)

    // 1 coalesced tx for org + stripe_info + plan + claim, then 1 tx for grant after payment.
    expect(withRlsContextMock).toHaveBeenCalledTimes(2)
    expect(getBillingAccountForCustomerSpy).not.toHaveBeenCalled()
    expect(getOneTimePriceIdMock).toHaveBeenCalledWith(expect.anything(), 'prod_credits_ee', 'ee')

    // The claim-phase withRlsContext callback exits strictly before any Stripe HTTP call begins.
    expect(timeline.indexOf('tx_org')).toBeLessThan(timeline.indexOf('tx_stripe_info'))
    expect(timeline.indexOf('tx_claim')).toBeLessThan(timeline.indexOf('rls:exit'))
    expect(timeline.indexOf('rls:exit')).toBeLessThan(timeline.indexOf('stripe_price_lookup'))
    expect(timeline.indexOf('stripe_price_lookup')).toBeLessThan(timeline.indexOf('stripe_customer_expanded'))
    expect(timeline.indexOf('stripe_customer_expanded')).toBeLessThan(timeline.indexOf('tx_grant'))

    // Customer payment method and tax fetched in ONE expanded retrieve, with 0 extra paymentMethods calls.
    expect((stripe.customers.retrieve as any).mock.calls[0]).toEqual([
      'cus_test_1',
      { expand: ['invoice_settings.default_payment_method', 'tax'] },
    ])
    expect(stripe.paymentMethods.retrieve).not.toHaveBeenCalled()
    expect(stripe.paymentMethods.list).not.toHaveBeenCalled()
    expect(stripe.invoices.create).toHaveBeenCalledWith(expect.objectContaining({
      default_payment_method: 'pm_card_1',
      automatic_tax: { enabled: true },
    }), expect.anything())
  })

  it('uses Solo fallback in the same transaction and releases the claim when no card is saved', async () => {
    queryMock
      .mockResolvedValueOnce({
        rowCount: 1,
        rows: [makeOrgBillingRow({ auto_top_up_enabled: true, auto_top_up_threshold: '25' })],
      })
      .mockResolvedValueOnce({ rowCount: 1, rows: [makeStripeInfoRow({ billing_account: 'us', product_id: 'prod_custom_unlisted' })] })
      .mockResolvedValueOnce({ rowCount: 0, rows: [] }) // queryPlanByProductId -> null
      .mockResolvedValueOnce({ rowCount: 1, rows: [makePlanRow({ name: 'Solo', credit_id_us: 'prod_solo_credits_us' })] }) // Solo fallback
      .mockResolvedValueOnce({
        rowCount: 1,
        rows: [{ claimed: true, auto_top_up_enabled: true, auto_top_up_threshold: '25', customer_id: 'cus_test_1', available_credits: '0', claim_id: TEST_CLAIM_ID }],
      })
      .mockResolvedValueOnce({ rowCount: 1, rows: [] }) // releaseCreditAutoTopUpClaim

    getOneTimePriceIdMock.mockResolvedValueOnce('price_solo_us')
    const stripe = makeStripeClientForAutoTopUp({
      customer: {
        id: 'cus_test_1',
        currency: 'usd',
        invoice_settings: { default_payment_method: { id: 'pm_sepa_1', type: 'sepa_debit' } },
      },
      listCards: [],
    })
    getStripeMock.mockReturnValue(stripe)

    await expect(maybeAutoTopUpCredits(makeContext(), TEST_ORG_ID)).resolves.toBe(false)

    // 1 tx for org + stripe_info + plan + Solo fallback + claim, 1 tx for releasing the claim.
    expect(withRlsContextMock).toHaveBeenCalledTimes(2)
    expect(getOneTimePriceIdMock).toHaveBeenCalledWith(expect.anything(), 'prod_solo_credits_us', 'us')
    // US billing account does not enable automatic tax, so only payment method is expanded.
    expect((stripe.customers.retrieve as any)).toHaveBeenCalledTimes(1)
    expect((stripe.customers.retrieve as any)).toHaveBeenCalledWith('cus_test_1', {
      expand: ['invoice_settings.default_payment_method'],
    })
    expect(stripe.paymentMethods.retrieve).not.toHaveBeenCalled()
    expect(stripe.paymentMethods.list).toHaveBeenCalledWith({ customer: 'cus_test_1', type: 'card', limit: 1 })
    expect(stripe.invoices.create).not.toHaveBeenCalled()
    expect(String(queryMock.mock.calls.at(-1)?.[0])).toContain('UPDATE public.credit_auto_top_up_claims')
  })

  it('does not claim when stripe_info has an invalid product id', async () => {
    queryMock
      .mockResolvedValueOnce({
        rowCount: 1,
        rows: [makeOrgBillingRow({ auto_top_up_enabled: true, auto_top_up_threshold: '25' })],
      })
      .mockResolvedValueOnce({
        rowCount: 1,
        rows: [makeStripeInfoRow({ product_id: 'invalid_product' })],
      })

    await expect(maybeAutoTopUpCredits(makeContext(), TEST_ORG_ID)).resolves.toBe(false)

    expect(withRlsContextMock).toHaveBeenCalledTimes(1)
    expect(queryMock).toHaveBeenCalledTimes(2)
    expect(getStripeMock).not.toHaveBeenCalled()
  })

  it('returns false with 0 Stripe calls when try_claim_credit_auto_top_up fails', async () => {
    queryMock
      .mockResolvedValueOnce({
        rowCount: 1,
        rows: [makeOrgBillingRow({ auto_top_up_enabled: true, auto_top_up_threshold: '25' })],
      })
      .mockResolvedValueOnce({ rowCount: 1, rows: [makeStripeInfoRow()] })
      .mockResolvedValueOnce({ rowCount: 1, rows: [makePlanRow()] })
      .mockRejectedValueOnce(new Error('claim db failure'))

    await expect(maybeAutoTopUpCredits(makeContext(), TEST_ORG_ID)).resolves.toBe(false)

    expect(withRlsContextMock).toHaveBeenCalledTimes(1)
    expect(getStripeMock).not.toHaveBeenCalled()
  })

  it('falls back to a separate tax-only lookup when combined expansion fails and keeps automatic tax enabled when supported', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    queryMock
      .mockResolvedValueOnce({
        rowCount: 1,
        rows: [makeOrgBillingRow({ auto_top_up_enabled: true, auto_top_up_threshold: '25' })],
      })
      .mockResolvedValueOnce({ rowCount: 1, rows: [makeStripeInfoRow({ billing_account: 'ee', product_id: 'prod_plan_1' })] })
      .mockResolvedValueOnce({ rowCount: 1, rows: [makePlanRow({ credit_id: 'prod_credits_ee' })] })
      .mockResolvedValueOnce({
        rowCount: 1,
        rows: [{ claimed: true, auto_top_up_enabled: true, auto_top_up_threshold: '25', customer_id: 'cus_test_1', available_credits: '0', claim_id: TEST_CLAIM_ID }],
      })
      .mockResolvedValueOnce({
        rowCount: 1,
        rows: [{ grant_id: '00000000-0000-4000-8000-000000000002', transaction_id: 1n, available_credits: '25', total_credits: '25', next_expiration: null }],
      })

    getOneTimePriceIdMock.mockResolvedValueOnce('price_credits_ee')
    const stripe = makeStripeClientForAutoTopUp()
    ;(stripe.customers.retrieve as ReturnType<typeof vi.fn>).mockImplementation(async (_id: string, params?: { expand?: string[] }) => {
      const expand = params?.expand ?? []
      if (expand.includes('invoice_settings.default_payment_method') && expand.includes('tax'))
        throw new Error('combined_expansion_failed')
      if (expand.length === 1 && expand[0] === 'tax')
        return { id: 'cus_test_1', tax: { automatic_tax: 'supported' } }
      return {
        id: 'cus_test_1',
        currency: 'usd',
        invoice_settings: { default_payment_method: { id: 'pm_card_1', type: 'card' } },
      }
    })
    getStripeMock.mockReturnValue(stripe)

    try {
      await expect(maybeAutoTopUpCredits(makeContext(), TEST_ORG_ID)).resolves.toBe(true)

      expect((stripe.customers.retrieve as ReturnType<typeof vi.fn>).mock.calls[0]).toEqual([
        'cus_test_1',
        { expand: ['invoice_settings.default_payment_method', 'tax'] },
      ])
      expect((stripe.customers.retrieve as ReturnType<typeof vi.fn>).mock.calls[1]).toEqual([
        'cus_test_1',
        { expand: ['invoice_settings.default_payment_method'] },
      ])
      expect((stripe.customers.retrieve as ReturnType<typeof vi.fn>).mock.calls[2]).toEqual([
        'cus_test_1',
        { expand: ['tax'] },
      ])
      expect(stripe.invoices.create).toHaveBeenCalledWith(expect.objectContaining({
        default_payment_method: 'pm_card_1',
        automatic_tax: { enabled: true },
      }), expect.anything())
      expect(errorSpy.mock.calls.some(args => args.includes('credit_auto_top_up_tax_lookup_failed'))).toBe(false)
      expect(queryMock.mock.calls.some(([sql]) => String(sql).includes('UPDATE public.credit_auto_top_up_claims'))).toBe(false)
    }
    finally {
      errorSpy.mockRestore()
    }
  })

  it('logs tax lookup failure and disables automatic tax when both combined expansion and separate tax lookup fail', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    queryMock
      .mockResolvedValueOnce({
        rowCount: 1,
        rows: [makeOrgBillingRow({ auto_top_up_enabled: true, auto_top_up_threshold: '25' })],
      })
      .mockResolvedValueOnce({ rowCount: 1, rows: [makeStripeInfoRow({ billing_account: 'ee', product_id: 'prod_plan_1' })] })
      .mockResolvedValueOnce({ rowCount: 1, rows: [makePlanRow({ credit_id: 'prod_credits_ee' })] })
      .mockResolvedValueOnce({
        rowCount: 1,
        rows: [{ claimed: true, auto_top_up_enabled: true, auto_top_up_threshold: '25', customer_id: 'cus_test_1', available_credits: '0', claim_id: TEST_CLAIM_ID }],
      })
      .mockResolvedValueOnce({
        rowCount: 1,
        rows: [{ grant_id: '00000000-0000-4000-8000-000000000002', transaction_id: 1n, available_credits: '25', total_credits: '25', next_expiration: null }],
      })

    getOneTimePriceIdMock.mockResolvedValueOnce('price_credits_ee')
    const stripe = makeStripeClientForAutoTopUp()
    ;(stripe.customers.retrieve as ReturnType<typeof vi.fn>).mockImplementation(async (_id: string, params?: { expand?: string[] }) => {
      if (params?.expand?.includes('tax'))
        throw new Error('tax_lookup_unavailable')
      return {
        id: 'cus_test_1',
        currency: 'usd',
        invoice_settings: { default_payment_method: { id: 'pm_card_1', type: 'card' } },
      }
    })
    getStripeMock.mockReturnValue(stripe)

    try {
      await expect(maybeAutoTopUpCredits(makeContext(), TEST_ORG_ID)).resolves.toBe(true)

      expect((stripe.customers.retrieve as ReturnType<typeof vi.fn>).mock.calls[0]).toEqual([
        'cus_test_1',
        { expand: ['invoice_settings.default_payment_method', 'tax'] },
      ])
      expect((stripe.customers.retrieve as ReturnType<typeof vi.fn>).mock.calls[1]).toEqual([
        'cus_test_1',
        { expand: ['invoice_settings.default_payment_method'] },
      ])
      expect((stripe.customers.retrieve as ReturnType<typeof vi.fn>).mock.calls[2]).toEqual([
        'cus_test_1',
        { expand: ['tax'] },
      ])
      expect(errorSpy.mock.calls.some(args => args.includes('credit_auto_top_up_tax_lookup_failed'))).toBe(true)
      expect(stripe.invoices.create).toHaveBeenCalledWith(expect.objectContaining({
        default_payment_method: 'pm_card_1',
        automatic_tax: { enabled: false },
      }), expect.anything())
      expect(queryMock.mock.calls.some(([sql]) => String(sql).includes('UPDATE public.credit_auto_top_up_claims'))).toBe(false)
    }
    finally {
      errorSpy.mockRestore()
    }
  })

  it('propagates payment-method customer lookup errors and releases the claim when retry without tax also fails', async () => {
    queryMock
      .mockResolvedValueOnce({
        rowCount: 1,
        rows: [makeOrgBillingRow({ auto_top_up_enabled: true, auto_top_up_threshold: '25' })],
      })
      .mockResolvedValueOnce({ rowCount: 1, rows: [makeStripeInfoRow({ billing_account: 'ee', product_id: 'prod_plan_1' })] })
      .mockResolvedValueOnce({ rowCount: 1, rows: [makePlanRow({ credit_id: 'prod_credits_ee' })] })
      .mockResolvedValueOnce({
        rowCount: 1,
        rows: [{ claimed: true, auto_top_up_enabled: true, auto_top_up_threshold: '25', customer_id: 'cus_test_1', available_credits: '0', claim_id: TEST_CLAIM_ID }],
      })
      .mockResolvedValueOnce({ rowCount: 1, rows: [] }) // releaseCreditAutoTopUpClaim

    getOneTimePriceIdMock.mockResolvedValueOnce('price_credits_ee')
    const stripe = makeStripeClientForAutoTopUp()
    ;(stripe.customers.retrieve as ReturnType<typeof vi.fn>).mockRejectedValue(new Error('stripe_down'))
    getStripeMock.mockReturnValue(stripe)

    await expect(maybeAutoTopUpCredits(makeContext(), TEST_ORG_ID)).rejects.toThrow('stripe_down')

    expect(stripe.customers.retrieve).toHaveBeenCalledTimes(2)
    expect(stripe.invoices.create).not.toHaveBeenCalled()
    expect(String(queryMock.mock.calls.at(-1)?.[0])).toContain('UPDATE public.credit_auto_top_up_claims')
  })

  it('recovers from a failed plan SQL statement in a fresh transaction without 25P02 and still reaches the claim', async () => {
    // Model PostgreSQL transaction abort state: a failed SQL statement poisons the current
    // transaction with 25P02 until withRlsContext exits and a new transaction starts.
    let currentTxAborted = false
    withRlsContextMock.mockImplementation(() => {
      currentTxAborted = false
    })

    queryMock.mockImplementation(async (sql: string) => {
      if (currentTxAborted)
        throw Object.assign(new Error('current transaction is aborted, commands ignored until end of transaction block'), { code: '25P02' })
      if (sql.includes('FROM public.orgs'))
        return { rowCount: 1, rows: [makeOrgBillingRow({ auto_top_up_enabled: true, auto_top_up_threshold: '25' })] }
      if (sql.includes('FROM public.stripe_info'))
        return { rowCount: 1, rows: [makeStripeInfoRow({ billing_account: 'ee', product_id: 'prod_plan_1' })] }
      if (sql.includes('FROM public.plans') && sql.includes('stripe_id =')) {
        currentTxAborted = true
        throw Object.assign(new Error('canceling statement due to statement timeout'), { code: '57014' })
      }
      if (sql.includes('FROM public.plans'))
        return { rowCount: 1, rows: [makePlanRow({ name: 'Solo', credit_id: 'prod_solo_fallback_ee' })] }
      if (sql.includes('try_claim_credit_auto_top_up')) {
        return {
          rowCount: 1,
          rows: [{ claimed: true, auto_top_up_enabled: true, auto_top_up_threshold: '25', customer_id: 'cus_test_1', available_credits: '0', claim_id: TEST_CLAIM_ID }],
        }
      }
      if (sql.includes('top_up_usage_credits')) {
        return {
          rowCount: 1,
          rows: [{ grant_id: '00000000-0000-4000-8000-000000000002', transaction_id: 1n, available_credits: '25', total_credits: '25', next_expiration: null }],
        }
      }
      throw new Error(`Unexpected SQL: ${sql}`)
    })

    getOneTimePriceIdMock.mockResolvedValueOnce('price_solo_fallback_ee')
    const stripe = makeStripeClientForAutoTopUp()
    getStripeMock.mockReturnValue(stripe)

    await expect(maybeAutoTopUpCredits(makeContext(), TEST_ORG_ID)).resolves.toBe(true)

    // Tx 1 aborted on plan lookup -> Tx 2 ran Solo fallback + claim -> Tx 3 granted credits.
    expect(withRlsContextMock).toHaveBeenCalledTimes(3)
    expect(getOneTimePriceIdMock).toHaveBeenCalledWith(expect.anything(), 'prod_solo_fallback_ee', 'ee')
    expect(stripe.invoices.create).toHaveBeenCalledWith(expect.objectContaining({
      customer: 'cus_test_1',
      metadata: expect.objectContaining({ productId: 'prod_solo_fallback_ee' }),
    }), expect.anything())
  })

  it('re-resolves billing account and credit product when claim.customer_id differs from org.customer_id', async () => {
    const timeline: string[] = []
    withRlsContextExitMock.mockImplementation(() => {
      timeline.push('rls:exit')
    })

    queryMock.mockImplementation(async (sql: string, values?: unknown[]) => {
      if (sql.includes('FROM public.orgs'))
        return { rowCount: 1, rows: [makeOrgBillingRow({ customer_id: 'cus_old_ee', auto_top_up_enabled: true, auto_top_up_threshold: '25' })] }
      if (sql.includes('FROM public.stripe_info')) {
        const requestedCustomerId = values?.[0]
        if (requestedCustomerId === 'cus_old_ee')
          return { rowCount: 1, rows: [makeStripeInfoRow({ customer_id: 'cus_old_ee', billing_account: 'ee', product_id: 'prod_plan_old' })] }
        if (requestedCustomerId === 'cus_new_us') {
          timeline.push('tx_re_resolve_stripe_info')
          return { rowCount: 1, rows: [makeStripeInfoRow({ customer_id: 'cus_new_us', billing_account: 'us', product_id: 'prod_plan_new' })] }
        }
      }
      if (sql.includes('FROM public.plans') && values?.[0] === 'prod_plan_old')
        return { rowCount: 1, rows: [makePlanRow({ stripe_id: 'prod_plan_old', credit_id: 'prod_credits_old_ee' })] }
      if (sql.includes('FROM public.plans') && values?.[0] === 'prod_plan_new')
        return { rowCount: 1, rows: [makePlanRow({ stripe_id_us: 'prod_plan_new', credit_id_us: 'prod_credits_new_us' })] }
      if (sql.includes('try_claim_credit_auto_top_up')) {
        return {
          rowCount: 1,
          rows: [{ claimed: true, auto_top_up_enabled: true, auto_top_up_threshold: '25', customer_id: 'cus_new_us', available_credits: '0', claim_id: TEST_CLAIM_ID }],
        }
      }
      if (sql.includes('top_up_usage_credits')) {
        return {
          rowCount: 1,
          rows: [{ grant_id: '00000000-0000-4000-8000-000000000002', transaction_id: 1n, available_credits: '25', total_credits: '25', next_expiration: null }],
        }
      }
      throw new Error(`Unexpected SQL: ${sql} values=${JSON.stringify(values)}`)
    })

    getOneTimePriceIdMock.mockImplementationOnce(async () => {
      timeline.push('stripe_price_lookup')
      return 'price_credits_new_us'
    })
    const stripeUs = makeStripeClientForAutoTopUp({
      customer: {
        id: 'cus_new_us',
        currency: 'usd',
        invoice_settings: { default_payment_method: { id: 'pm_card_us', type: 'card' } },
      },
    })
    getStripeMock.mockReturnValue(stripeUs)

    await expect(maybeAutoTopUpCredits(makeContext(), TEST_ORG_ID)).resolves.toBe(true)

    // Tx 1: org + customer + claim -> Tx 2: re-resolve claim.customer_id -> Tx 3: grant.
    expect(withRlsContextMock).toHaveBeenCalledTimes(3)
    expect(timeline.indexOf('tx_re_resolve_stripe_info')).toBeLessThan(timeline.lastIndexOf('rls:exit'))
    expect(timeline.indexOf('rls:exit', timeline.indexOf('tx_re_resolve_stripe_info'))).toBeLessThan(timeline.indexOf('stripe_price_lookup'))
    expect(getOneTimePriceIdMock).toHaveBeenCalledWith(expect.anything(), 'prod_credits_new_us', 'us')
    expect(getStripeMock).toHaveBeenCalledWith(expect.anything(), 'us')
    expect((stripeUs.customers.retrieve as ReturnType<typeof vi.fn>).mock.calls[0]).toEqual([
      'cus_new_us',
      { expand: ['invoice_settings.default_payment_method'] },
    ])
    expect(stripeUs.invoices.create).toHaveBeenCalledWith(expect.objectContaining({
      customer: 'cus_new_us',
      default_payment_method: 'pm_card_us',
      automatic_tax: { enabled: false },
      metadata: expect.objectContaining({ productId: 'prod_credits_new_us' }),
    }), expect.anything())
  })

  it('releases the claim with 0 Stripe calls if re-resolving a mismatched claim.customer_id fails', async () => {
    queryMock.mockImplementation(async (sql: string, values?: unknown[]) => {
      if (sql.includes('FROM public.orgs'))
        return { rowCount: 1, rows: [makeOrgBillingRow({ customer_id: 'cus_old_ee', auto_top_up_enabled: true, auto_top_up_threshold: '25' })] }
      if (sql.includes('FROM public.stripe_info')) {
        if (values?.[0] === 'cus_old_ee')
          return { rowCount: 1, rows: [makeStripeInfoRow({ customer_id: 'cus_old_ee', billing_account: 'ee', product_id: 'prod_plan_old' })] }
        if (values?.[0] === 'cus_new_us')
          return { rowCount: 1, rows: [makeStripeInfoRow({ customer_id: 'cus_new_us', billing_account: 'us', product_id: 'invalid_product' })] }
      }
      if (sql.includes('FROM public.plans'))
        return { rowCount: 1, rows: [makePlanRow({ stripe_id: 'prod_plan_old', credit_id: 'prod_credits_old_ee' })] }
      if (sql.includes('try_claim_credit_auto_top_up')) {
        return {
          rowCount: 1,
          rows: [{ claimed: true, auto_top_up_enabled: true, auto_top_up_threshold: '25', customer_id: 'cus_new_us', available_credits: '0', claim_id: TEST_CLAIM_ID }],
        }
      }
      if (sql.includes('UPDATE public.credit_auto_top_up_claims'))
        return { rowCount: 1, rows: [] }
      throw new Error(`Unexpected SQL: ${sql}`)
    })

    await expect(maybeAutoTopUpCredits(makeContext(), TEST_ORG_ID)).resolves.toBe(false)

    expect(getStripeMock).not.toHaveBeenCalled()
    expect(getOneTimePriceIdMock).not.toHaveBeenCalled()
    expect(String(queryMock.mock.calls.at(-1)?.[0])).toContain('UPDATE public.credit_auto_top_up_claims')
  })
})

describe('customerHasSavedPaymentMethod and getAutoTopUpSettings', () => {
  beforeEach(() => {
    vi.resetAllMocks()
    vi.stubEnv('STRIPE_SECRET_KEY', 'sk_test_ee_key')
    vi.stubEnv('STRIPE_SECRET_KEY_US', 'sk_test_us_key')
  })

  afterEach(() => {
    vi.unstubAllEnvs()
  })

  it('avoids duplicate getBillingAccountForCustomer lookups and uses expanded default_payment_method', async () => {
    queryMock.mockResolvedValueOnce({ rowCount: 1, rows: [makeStripeInfoRow({ billing_account: 'ee' })] })
    const stripe = makeStripeClientForAutoTopUp()
    getStripeMock.mockReturnValue(stripe)

    await expect(customerHasSavedPaymentMethod(makeContext(), 'cus_test_1')).resolves.toBe(true)

    expect(getBillingAccountForCustomerSpy).toHaveBeenCalledTimes(1)
    expect(withRlsContextMock).toHaveBeenCalledTimes(1)
    expect((stripe.customers.retrieve as any)).toHaveBeenCalledTimes(1)
    expect((stripe.customers.retrieve as any)).toHaveBeenCalledWith('cus_test_1', {
      expand: ['invoice_settings.default_payment_method'],
    })
    expect(stripe.paymentMethods.retrieve).not.toHaveBeenCalled()
    expect(stripe.paymentMethods.list).not.toHaveBeenCalled()
  })

  it('parallelizes payment method, balance, and monthly total reads in getAutoTopUpSettings', async () => {
    let resolveBalance!: (value: { rowCount: number, rows: Array<{ available_credits: string }> }) => void
    let resolveMonthTotal!: (value: { rowCount: number, rows: Array<{ total: string }> }) => void
    let resolveStripeInfo!: (value: { rowCount: number, rows: Array<ReturnType<typeof makeStripeInfoRow>> }) => void
    let started = 0

    queryMock.mockImplementation((sql: string) => {
      if (sql.includes('FROM public.orgs')) {
        return Promise.resolve({
          rowCount: 1,
          rows: [makeOrgBillingRow({ auto_top_up_enabled: true, auto_top_up_threshold: '50', auto_top_up_monthly_limit: '200' })],
        })
      }
      if (sql.includes('FROM public.stripe_info')) {
        started++
        return new Promise((resolve) => {
          resolveStripeInfo = resolve
        })
      }
      if (sql.includes('FROM public.usage_credit_balances')) {
        started++
        return new Promise((resolve) => {
          resolveBalance = resolve
        })
      }
      if (sql.includes('get_credit_auto_top_up_month_total')) {
        started++
        return new Promise((resolve) => {
          resolveMonthTotal = resolve
        })
      }
      throw new Error(`Unexpected SQL: ${sql}`)
    })

    const stripe = makeStripeClientForAutoTopUp()
    getStripeMock.mockReturnValue(stripe)

    const settingsPromise = getAutoTopUpSettings(makeContext(), TEST_ORG_ID)
    // Wait a microtask tick for org lookup to finish and kick off all three reads concurrently.
    await vi.waitFor(() => expect(started).toBe(3))

    resolveStripeInfo({ rowCount: 1, rows: [makeStripeInfoRow()] })
    resolveBalance({ rowCount: 1, rows: [{ available_credits: '12.5' }] })
    resolveMonthTotal({ rowCount: 1, rows: [{ total: '75' }] })

    await expect(settingsPromise).resolves.toEqual({
      enabled: true,
      threshold: 50,
      hasPaymentMethod: true,
      availableCredits: 12.5,
      monthlyLimit: 200,
      monthlyTotal: 75,
    })
    expect(getBillingAccountForCustomerSpy).toHaveBeenCalledTimes(1)
  })
})
