import Stripe from 'stripe'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { BANK_TRANSFER_CURRENCIES, isBankTransferCurrency } from '../supabase/functions/shared/bank-transfer.ts'

const mockedEnv: Record<string, string> = {
  ENV: 'local',
  WEBAPP_URL: 'https://capgo.test',
  STRIPE_SECRET_KEY: 'sk_test_123',
}
const { mockedSupabaseAdmin } = vi.hoisted(() => ({
  mockedSupabaseAdmin: vi.fn(),
}))

vi.mock('hono/adapter', async (importOriginal) => {
  const actual = await importOriginal<typeof import('hono/adapter')>()
  return {
    ...actual,
    env: () => mockedEnv,
  }
})

vi.mock('stripe', () => {
  const MockStripe: any = vi.fn()
  MockStripe.createFetchHttpClient = vi.fn()
  MockStripe.errors = {
    StripeAuthenticationError: class StripeAuthenticationError extends Error {},
    StripeInvalidRequestError: class StripeInvalidRequestError extends Error {},
    StripePermissionError: class StripePermissionError extends Error {},
    StripeRateLimitError: class StripeRateLimitError extends Error {},
  }
  return { default: MockStripe }
})

vi.mock('../supabase/functions/_backend/utils/supabase.ts', () => ({
  supabaseAdmin: mockedSupabaseAdmin,
}))

// stripe.ts / stripe_billing.ts now query Postgres directly; replay those reads on the
// supabase-js style mockedSupabaseAdmin so each case keeps its fixture.
let lockLost = false

async function replayOnSupabaseAdmin(text: string, values: unknown[] = []) {
  if (text === 'SELECT 1' && lockLost)
    throw new Error('billing lock lost')
  if (text.includes('pg_advisory') || text === 'SELECT 1')
    return []
  const admin = mockedSupabaseAdmin()
  const unwrap = ({ data, error }: { data: unknown, error: unknown }) => {
    if (error)
      throw error
    return data ? [data] : []
  }
  if (text.includes('FROM public.stripe_info'))
    return unwrap(await admin.from('stripe_info').select('billing_account').eq('customer_id', values[0]).maybeSingle())
  if (text.includes('SELECT * FROM public.plans'))
    return unwrap(await admin.from('plans').select('*').or(`stripe_id.eq.${values[0]},stripe_id_us.eq.${values[0]}`).maybeSingle())
  if (text.includes('FROM public.plans'))
    return unwrap(await admin.from('plans').select('price_m_id').or(`stripe_id.eq.${values[0]},stripe_id_us.eq.${values[0]}`).single())
  throw new Error(`unexpected query ${text}`)
}

vi.mock('../supabase/functions/_backend/utils/pg_rls.ts', async importOriginal => ({
  ...await importOriginal<typeof import('../supabase/functions/_backend/utils/pg_rls.ts')>(),
  withRlsContext: async (_c: unknown, _principal: unknown, run: (client: unknown) => Promise<unknown>) => run({
    // queryJson wraps the statement in `WITH q AS (...)` and reads `row`.
    query: async (text: string, values?: unknown[]) => {
      const rows = await replayOnSupabaseAdmin(text, values)
      return { rows: text.startsWith('WITH q AS') ? rows.map(row => ({ row })) : rows }
    },
  }),
}))

function createContext(country = 'FR') {
  return {
    get: (key: string) => key === 'requestId' ? 'request-id' : undefined,
    req: { raw: { cf: { country } }, header: () => undefined },
  } as any
}

function mockBillingAccountLookup() {
  mockedSupabaseAdmin.mockReturnValue({
    from: vi.fn().mockReturnValue({
      select: vi.fn().mockReturnValue({
        eq: vi.fn().mockReturnValue({
          maybeSingle: vi.fn().mockResolvedValue({ data: { billing_account: 'ee' }, error: null }),
        }),
        or: vi.fn().mockReturnValue({
          maybeSingle: vi.fn().mockResolvedValue({ data: null, error: null }),
        }),
      }),
    }),
  })
}

const CUSTOMER_ID = 'cus_synthetic_bank'
const PLAN_ID = 'prod_synthetic_plan'
const CANDIDATE_CURRENCIES = ['usd', 'eur', 'gbp', 'jpy', 'mxn', 'aud', 'cad', 'chf', 'inr', 'brl']

interface FakeInvoice {
  id: string
  status: 'draft' | 'open' | 'paid' | 'void' | 'uncollectible'
  amount_due: number
  currency: string
  hosted_invoice_url: string | null
  collection_method: string
  subscription: string
  footer: string | null
  payment_settings: { payment_method_types: string[] }
  parent: { subscription_details: { subscription: string } }
}

interface FakeSubscription {
  id: string
  status: string
  currency: string
  collection_method: string
  metadata: Record<string, string>
  schedule: null
  items: { data: Array<{ id: string, quantity: number, price: { id: string, metadata: Record<string, string>, recurring: { usage_type: string } } }> }
  latest_invoice: string | null
  cancel_at_period_end: boolean
  cancel_at: null
}

// A stateful stand-in for the Stripe calls the bank-transfer and Checkout paths make.
function createFakeStripe(customerCurrency: string | null) {
  const customer = {
    id: CUSTOMER_ID,
    deleted: false,
    email: 'billing@example.test',
    address: { country: 'FR' },
    currency: customerCurrency,
    metadata: {} as Record<string, string>,
    invoice_settings: { default_payment_method: null },
  }
  const subscriptions: FakeSubscription[] = []
  const invoices = new Map<string, FakeInvoice>()
  const sessions: Array<Record<string, unknown>> = []
  const currencyOptions = Object.fromEntries(CANDIDATE_CURRENCIES.map(code => [code, { unit_amount: code === 'jpy' ? 20000 : 14000 }]))
  const draftInvoice = (subscription: FakeSubscription, collection: string) => {
    const invoice: FakeInvoice = {
      id: `in_synthetic_${invoices.size + 1}`,
      status: 'draft',
      amount_due: 14000,
      currency: subscription.currency,
      hosted_invoice_url: null,
      collection_method: collection,
      subscription: subscription.id,
      footer: null,
      payment_settings: { payment_method_types: collection === 'send_invoice' ? ['customer_balance'] : ['card'] },
      parent: { subscription_details: { subscription: subscription.id } },
    }
    invoices.set(invoice.id, invoice)
    return invoice
  }
  const withInvoice = (subscription: FakeSubscription, expand?: string[]) => ({
    ...subscription,
    latest_invoice: expand?.includes('latest_invoice') && subscription.latest_invoice ? { ...invoices.get(subscription.latest_invoice)! } : subscription.latest_invoice,
  })
  const client = {
    prices: {
      list: vi.fn(async () => ({ data: [{ id: 'price_synthetic_year', active: true, type: 'recurring', recurring: { interval: 'year', usage_type: 'licensed' } }], has_more: false })),
      retrieve: vi.fn(async () => ({ id: 'price_synthetic_year', currency: 'usd', unit_amount: 14000, metadata: {}, recurring: { interval: 'year', usage_type: 'licensed' }, currency_options: currencyOptions })),
    },
    customers: {
      retrieve: vi.fn(async () => ({ ...customer })),
      update: vi.fn(async (_id: string, params: { metadata?: Record<string, string> }) => {
        customer.metadata = { ...customer.metadata, ...params.metadata }
        return { ...customer }
      }),
    },
    subscriptions: {
      list: vi.fn(async (params: { limit?: number, starting_after?: string } = {}) => {
        const all = subscriptions.map(subscription => ({ ...subscription }))
        const start = params.starting_after ? all.findIndex(item => item.id === params.starting_after) + 1 : 0
        const limit = params.limit ?? 10
        return { data: all.slice(start, start + limit), has_more: start + limit < all.length }
      }),
      create: vi.fn(async (params: any) => {
        const subscription: FakeSubscription = {
          id: `sub_synthetic_${subscriptions.length + 1}`,
          status: 'active',
          currency: params.currency ?? 'usd',
          collection_method: params.collection_method ?? 'charge_automatically',
          metadata: { ...params.metadata },
          schedule: null,
          items: { data: params.items.map((item: { price: string, quantity: number }, index: number) => ({ id: `si_synthetic_${index}`, quantity: item.quantity, price: { id: item.price, metadata: {}, recurring: { usage_type: 'licensed' } } })) },
          latest_invoice: null,
          cancel_at_period_end: false,
          cancel_at: null,
        }
        subscription.latest_invoice = draftInvoice(subscription, subscription.collection_method).id
        subscriptions.push(subscription)
        return withInvoice(subscription, params.expand)
      }),
      update: vi.fn(async (id: string, params: any) => {
        const subscription = subscriptions.find(item => item.id === id)!
        subscription.metadata = { ...subscription.metadata, ...params.metadata }
        return withInvoice(subscription, params.expand)
      }),
      cancel: vi.fn(async (id: string) => {
        const subscription = subscriptions.find(item => item.id === id)!
        subscription.status = 'canceled'
        return { ...subscription }
      }),
    },
    subscriptionSchedules: {
      list: vi.fn(async () => ({ data: [], has_more: false })),
      cancel: vi.fn(),
    },
    invoices: {
      list: vi.fn(async (params: { subscription?: string, status?: string, limit?: number } = {}) => ({
        data: [...invoices.values()]
          .filter(invoice => (!params.subscription || invoice.subscription === params.subscription) && (!params.status || invoice.status === params.status))
          .slice(0, params.limit ?? 10)
          .map(invoice => ({ ...invoice })),
        has_more: false,
      })),
      retrieve: vi.fn(async (id: string) => ({ ...invoices.get(id)! })),
      update: vi.fn(async (id: string, params: { footer?: string }) => {
        const invoice = invoices.get(id)!
        invoice.footer = params.footer ?? invoice.footer
        return { ...invoice }
      }),
      finalizeInvoice: vi.fn(async (id: string) => {
        const invoice = invoices.get(id)!
        invoice.status = 'open'
        invoice.hosted_invoice_url = `https://invoice.stripe.test/${id}`
        return { ...invoice }
      }),
      voidInvoice: vi.fn(async (id: string) => {
        const invoice = invoices.get(id)!
        invoice.status = 'void'
        return { ...invoice }
      }),
      del: vi.fn(async (id: string) => {
        // Like Stripe: only one-off drafts can be deleted, subscription invoices must be voided.
        if (invoices.get(id)?.parent.subscription_details.subscription)
          throw new Error('subscription invoices cannot be deleted')
        invoices.delete(id)
        return { id, deleted: true }
      }),
    },
    checkout: {
      sessions: {
        list: vi.fn(async () => ({ data: [], has_more: false })),
        expire: vi.fn(),
        create: vi.fn(async (params: Record<string, unknown>) => {
          sessions.push(params)
          return { id: `cs_synthetic_${sessions.length}`, url: 'https://checkout.stripe.test/session' }
        }),
      },
    },
  }
  return { client, customer, subscriptions, invoices, sessions }
}

function useFakeStripe(fake: ReturnType<typeof createFakeStripe>) {
  vi.mocked(Stripe).mockImplementation(function () {
    return fake.client
  } as any)
}

// Open subscriptions whose bill is still payable: each one is a charge the customer can still be asked for.
function payableSubscriptions(fake: ReturnType<typeof createFakeStripe>) {
  return fake.subscriptions.filter((subscription) => {
    if (['canceled', 'incomplete_expired'].includes(subscription.status))
      return false
    const invoice = subscription.latest_invoice ? fake.invoices.get(subscription.latest_invoice) : undefined
    return !!invoice && ['draft', 'open', 'uncollectible'].includes(invoice.status)
  })
}

describe('bank transfer currencies', () => {
  beforeEach(() => {
    mockBillingAccountLookup()
  })

  it('lists exactly the currencies Stripe presents bank transfers in', () => {
    expect([...BANK_TRANSFER_CURRENCIES].sort()).toEqual(['eur', 'gbp', 'jpy', 'mxn', 'usd'])
    expect(isBankTransferCurrency('USD')).toBe(true)
    expect(isBankTransferCurrency('aud')).toBe(false)
    expect(isBankTransferCurrency(null)).toBe(false)
  })

  it('rejects AUD server side before any subscription is created', async () => {
    const fake = createFakeStripe('aud')
    useFakeStripe(fake)
    const { createBankTransferSubscription } = await import('../supabase/functions/_backend/utils/stripe.ts')

    await expect(createBankTransferSubscription(createContext(), CUSTOMER_ID, PLAN_ID, { currency: 'aud' }))
      .rejects.toMatchObject({ cause: { error: 'bank_transfer_unavailable', moreInfo: { currency: 'aud' } } })
    expect(fake.client.subscriptions.create).not.toHaveBeenCalled()
    expect(fake.invoices.size).toBe(0)
  })

  it.each(CANDIDATE_CURRENCIES)('the plans page and the server agree on %s', async (currency) => {
    const fake = createFakeStripe(currency)
    useFakeStripe(fake)
    const { createBankTransferSubscription } = await import('../supabase/functions/_backend/utils/stripe.ts')

    // The plans page enables the button with this same shared check.
    const pageAllows = isBankTransferCurrency(currency)
    const serverAllows = await createBankTransferSubscription(createContext(), CUSTOMER_ID, PLAN_ID, { currency })
      .then(() => true, (error: { cause?: { error?: string } }) => {
        if (error.cause?.error !== 'bank_transfer_unavailable')
          throw error
        return false
      })

    expect(serverAllows).toBe(pageAllows)
    expect(fake.client.subscriptions.create).toHaveBeenCalledTimes(pageAllows ? 1 : 0)
  })
})

describe('card checkout after a bank-transfer subscription', () => {
  beforeEach(() => {
    lockLost = false
    mockBillingAccountLookup()
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-12-01T10:00:00.000Z'))
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('currency switch, bank transfer 12s later, then card checkout leaves no unpaid subscription', async () => {
    const fake = createFakeStripe('usd')
    useFakeStripe(fake)
    const { createBankTransferSubscription, createCheckout } = await import('../supabase/functions/_backend/utils/stripe.ts')

    // 1. The billing currency moves from USD to EUR (the preference the currency switch saves).
    await fake.client.customers.update(CUSTOMER_ID, { metadata: { capgo_billing_currency: 'eur' } })
    fake.customer.currency = 'eur'

    // 2. Twelve seconds later the yearly plan is sent as a bank-transfer invoice.
    vi.advanceTimersByTime(12_000)
    const bankTransfer = await createBankTransferSubscription(createContext(), CUSTOMER_ID, PLAN_ID, { currency: 'eur' })
    expect(bankTransfer).toEqual({ url: expect.stringContaining('https://invoice.stripe.test/'), bankTransfer: 'invoice' })
    expect(payableSubscriptions(fake)).toHaveLength(1)
    const [bankSubscription] = fake.subscriptions
    const bankInvoiceId = bankSubscription!.latest_invoice!
    expect(bankSubscription).toMatchObject({ collection_method: 'send_invoice', currency: 'eur', metadata: { capgo_bank_transfer: '1' } })
    expect(fake.invoices.get(bankInvoiceId)?.status).toBe('open')

    // 3. The customer then pays by card instead.
    vi.advanceTimersByTime(5_000)
    const checkout = await createCheckout(createContext(), CUSTOMER_ID, 'year', PLAN_ID, '/app/success', '/app/cancel', { currency: 'eur' })
    expect(checkout.url).toBe('https://checkout.stripe.test/session')

    // The bank-transfer bill can no longer be paid, and its subscription is gone without a proration bill.
    expect(fake.invoices.get(bankInvoiceId)?.status).toBe('void')
    expect(fake.client.invoices.voidInvoice).toHaveBeenCalledWith(bankInvoiceId, {}, expect.anything())
    expect(fake.client.subscriptions.cancel).toHaveBeenCalledWith(bankSubscription!.id, { invoice_now: false, prorate: false }, expect.anything())
    expect(payableSubscriptions(fake)).toEqual([])
    // Only Checkout bills now: one session, and no other subscription or invoice was created.
    expect(fake.sessions).toHaveLength(1)
    expect(fake.client.subscriptions.create).toHaveBeenCalledTimes(1)
    expect(fake.invoices.size).toBe(1)
    expect(fake.client.invoices.voidInvoice.mock.invocationCallOrder[0]).toBeLessThan(fake.client.checkout.sessions.create.mock.invocationCallOrder[0]!)
  })

  it('finishes the cleanup on retry when the cancel failed after the void', async () => {
    const fake = createFakeStripe('eur')
    useFakeStripe(fake)
    const { createBankTransferSubscription, createCheckout } = await import('../supabase/functions/_backend/utils/stripe.ts')

    await createBankTransferSubscription(createContext(), CUSTOMER_ID, PLAN_ID, { currency: 'eur' })
    const [bankSubscription] = fake.subscriptions
    const bankInvoiceId = bankSubscription!.latest_invoice!
    fake.client.subscriptions.cancel.mockRejectedValueOnce(new Error('stripe unavailable'))

    await expect(createCheckout(createContext(), CUSTOMER_ID, 'year', PLAN_ID, '/app/success', '/app/cancel', { currency: 'eur' })).rejects.toThrow('stripe unavailable')
    expect(fake.invoices.get(bankInvoiceId)?.status).toBe('void')
    expect(bankSubscription!.status).toBe('active')
    expect(fake.sessions).toHaveLength(0)

    await createCheckout(createContext(), CUSTOMER_ID, 'year', PLAN_ID, '/app/success', '/app/cancel', { currency: 'eur' })
    expect(bankSubscription!.status).toBe('canceled')
    expect(payableSubscriptions(fake)).toEqual([])
    expect(fake.sessions).toHaveLength(1)
  })

  it('voids a replaced bank-transfer invoice left open by an earlier plan change', async () => {
    const fake = createFakeStripe('eur')
    useFakeStripe(fake)
    const { createBankTransferSubscription, createCheckout } = await import('../supabase/functions/_backend/utils/stripe.ts')

    await createBankTransferSubscription(createContext(), CUSTOMER_ID, PLAN_ID, { currency: 'eur' })
    const [bankSubscription] = fake.subscriptions
    // An older bill this subscription replaced, whose void had not finished.
    const replaced = { ...fake.invoices.get(bankSubscription!.latest_invoice!)!, id: 'in_synthetic_replaced', status: 'open' as const }
    fake.invoices.set(replaced.id, replaced)
    bankSubscription!.metadata.capgo_bank_transfer_replaces = replaced.id

    await createCheckout(createContext(), CUSTOMER_ID, 'year', PLAN_ID, '/app/success', '/app/cancel', { currency: 'eur' })

    expect(fake.invoices.get(replaced.id)?.status).toBe('void')
    expect(fake.invoices.get(bankSubscription!.latest_invoice!)?.status).toBe('void')
    expect(bankSubscription!.status).toBe('canceled')
  })

  it('voids a bank-transfer draft left behind when finalizing failed', async () => {
    const fake = createFakeStripe('eur')
    useFakeStripe(fake)
    const { createBankTransferSubscription, createCheckout } = await import('../supabase/functions/_backend/utils/stripe.ts')
    fake.client.invoices.finalizeInvoice.mockRejectedValueOnce(new Error('stripe unavailable'))

    await expect(createBankTransferSubscription(createContext(), CUSTOMER_ID, PLAN_ID, { currency: 'eur' })).rejects.toThrow('stripe unavailable')
    const [bankSubscription] = fake.subscriptions
    const draftId = bankSubscription!.latest_invoice!
    expect(fake.invoices.get(draftId)?.status).toBe('draft')

    await createCheckout(createContext(), CUSTOMER_ID, 'year', PLAN_ID, '/app/success', '/app/cancel', { currency: 'eur' })

    expect(fake.client.invoices.del).not.toHaveBeenCalled()
    expect(fake.client.invoices.finalizeInvoice).toHaveBeenLastCalledWith(draftId, { auto_advance: false }, expect.anything())
    expect(fake.invoices.get(draftId)?.status).toBe('void')
    expect(bankSubscription!.status).toBe('canceled')
    expect(payableSubscriptions(fake)).toEqual([])
    expect(fake.sessions).toHaveLength(1)
  })

  it('keeps the subscription when finalizing the leftover draft settles it from credit', async () => {
    const fake = createFakeStripe('eur')
    useFakeStripe(fake)
    const { createBankTransferSubscription, createCheckout } = await import('../supabase/functions/_backend/utils/stripe.ts')
    fake.client.invoices.finalizeInvoice.mockRejectedValueOnce(new Error('stripe unavailable'))
    await expect(createBankTransferSubscription(createContext(), CUSTOMER_ID, PLAN_ID, { currency: 'eur' })).rejects.toThrow('stripe unavailable')
    const [bankSubscription] = fake.subscriptions
    const draftId = bankSubscription!.latest_invoice!
    // The customer's credit balance covers the whole invoice when it is finalized.
    fake.client.invoices.finalizeInvoice.mockImplementationOnce(async () => {
      const invoice = fake.invoices.get(draftId)!
      invoice.status = 'paid'
      return { ...invoice }
    })

    await expect(createCheckout(createContext(), CUSTOMER_ID, 'year', PLAN_ID, '/app/success', '/app/cancel', { currency: 'eur' }))
      .rejects.toMatchObject({ cause: { error: 'bank_transfer_already_paid' } })

    expect(fake.client.invoices.voidInvoice).not.toHaveBeenCalled()
    expect(fake.client.subscriptions.cancel).not.toHaveBeenCalled()
    expect(bankSubscription!.status).toBe('active')
    expect(fake.invoices.get(draftId)?.status).toBe('paid')
    // No card plan is bought on top of the one credit already paid for.
    expect(fake.sessions).toHaveLength(0)

    // A retry finds a plain paid invoice, but the settlement was recorded, so it is still refused.
    await expect(createCheckout(createContext(), CUSTOMER_ID, 'year', PLAN_ID, '/app/success', '/app/cancel', { currency: 'eur' }))
      .rejects.toMatchObject({ cause: { error: 'bank_transfer_already_paid' } })
    expect(bankSubscription!.status).toBe('active')
    expect(fake.client.subscriptions.cancel).not.toHaveBeenCalled()
    expect(fake.sessions).toHaveLength(0)
  })

  it('keeps the subscription when a replaced draft settles from credit during cleanup', async () => {
    const fake = createFakeStripe('eur')
    useFakeStripe(fake)
    const { createBankTransferSubscription, createCheckout } = await import('../supabase/functions/_backend/utils/stripe.ts')
    await createBankTransferSubscription(createContext(), CUSTOMER_ID, PLAN_ID, { currency: 'eur' })
    const [bankSubscription] = fake.subscriptions
    const latestId = bankSubscription!.latest_invoice!
    const replaced = { ...fake.invoices.get(latestId)!, id: 'in_synthetic_replaced', status: 'draft' as const }
    fake.invoices.set(replaced.id, replaced)
    bankSubscription!.metadata.capgo_bank_transfer_replaces = replaced.id
    fake.client.invoices.finalizeInvoice.mockImplementationOnce(async (id: string) => {
      const invoice = fake.invoices.get(id)!
      invoice.status = 'paid'
      return { ...invoice }
    })

    const attempt = () => createCheckout(createContext(), CUSTOMER_ID, 'year', PLAN_ID, '/app/success', '/app/cancel', { currency: 'eur' })
    await expect(attempt()).rejects.toMatchObject({ cause: { error: 'bank_transfer_already_paid' } })
    expect(bankSubscription!.status).toBe('active')
    expect(fake.client.subscriptions.cancel).not.toHaveBeenCalled()
    expect(fake.sessions).toHaveLength(0)

    // The retry sees the replaced invoice as paid and still does not cancel or sell a second plan.
    await expect(attempt()).rejects.toMatchObject({ cause: { error: 'bank_transfer_already_paid' } })
    expect(bankSubscription!.status).toBe('active')
    expect(fake.client.subscriptions.cancel).not.toHaveBeenCalled()
    expect(fake.sessions).toHaveLength(0)
  })

  it('does not let a paid replaced invoice block cleanup of a later unpaid renewal', async () => {
    const fake = createFakeStripe('eur')
    useFakeStripe(fake)
    const { createBankTransferSubscription, createCheckout } = await import('../supabase/functions/_backend/utils/stripe.ts')
    await createBankTransferSubscription(createContext(), CUSTOMER_ID, PLAN_ID, { currency: 'eur' })
    const [bankSubscription] = fake.subscriptions
    const firstId = bankSubscription!.latest_invoice!
    const replaced = { ...fake.invoices.get(firstId)!, id: 'in_synthetic_replaced', status: 'paid' as const }
    fake.invoices.set(replaced.id, replaced)
    bankSubscription!.metadata.capgo_bank_transfer_replaces = replaced.id

    // The next cycle bills again and nobody has paid it.
    const renewal = { ...fake.invoices.get(firstId)!, id: 'in_synthetic_renewal', status: 'open' as const, billing_reason: 'subscription_cycle' as const }
    fake.invoices.set(renewal.id, renewal)
    bankSubscription!.latest_invoice = renewal.id

    await createCheckout(createContext(), CUSTOMER_ID, 'year', PLAN_ID, '/app/success', '/app/cancel', { currency: 'eur' })
    expect(fake.invoices.get(renewal.id)?.status).toBe('void')
    expect(bankSubscription!.status).toBe('canceled')
    expect(fake.sessions).toHaveLength(1)
  })

  it('refuses to bill a replacement plan when the replaced draft settles from credit', async () => {
    const fake = createFakeStripe('eur')
    useFakeStripe(fake)
    const { createBankTransferSubscription } = await import('../supabase/functions/_backend/utils/stripe.ts')
    await createBankTransferSubscription(createContext(), CUSTOMER_ID, PLAN_ID, { currency: 'eur' })
    const [bankSubscription] = fake.subscriptions
    const replaced = { ...fake.invoices.get(bankSubscription!.latest_invoice!)!, id: 'in_synthetic_replaced', status: 'draft' as const }
    fake.invoices.set(replaced.id, replaced)
    bankSubscription!.metadata.capgo_bank_transfer_replaces = replaced.id
    fake.client.invoices.finalizeInvoice.mockClear()
    fake.client.invoices.finalizeInvoice.mockImplementationOnce(async (id: string) => {
      const invoice = fake.invoices.get(id)!
      invoice.status = 'paid'
      return { ...invoice }
    })

    await expect(createBankTransferSubscription(createContext(), CUSTOMER_ID, PLAN_ID, { currency: 'eur' }))
      .rejects.toMatchObject({ cause: { error: 'bank_transfer_already_paid' } })

    // Only the replaced draft was finalized: no full-price bill consumed credit on top of it.
    expect(fake.client.invoices.finalizeInvoice).toHaveBeenCalledTimes(1)
    expect(bankSubscription!.metadata.capgo_bank_transfer_replaces).toBe(replaced.id)
  })

  it('finds an unpaid bank-transfer subscription behind a full page of newer ended ones', async () => {
    const fake = createFakeStripe('eur')
    useFakeStripe(fake)
    const { createBankTransferSubscription, createCheckout } = await import('../supabase/functions/_backend/utils/stripe.ts')
    await createBankTransferSubscription(createContext(), CUSTOMER_ID, PLAN_ID, { currency: 'eur' })
    const [bankSubscription] = fake.subscriptions
    const bankInvoiceId = bankSubscription!.latest_invoice!
    const ended = Array.from({ length: 100 }, (_, index) => ({
      ...bankSubscription!,
      id: `sub_synthetic_ended_${index}`,
      status: 'canceled' as const,
      collection_method: 'charge_automatically' as const,
      metadata: {},
      latest_invoice: null,
    }))
    fake.subscriptions.unshift(...ended)

    await createCheckout(createContext(), CUSTOMER_ID, 'year', PLAN_ID, '/app/success', '/app/cancel', { currency: 'eur' })

    expect(fake.invoices.get(bankInvoiceId)?.status).toBe('void')
    expect(bankSubscription!.status).toBe('canceled')
    expect(fake.sessions).toHaveLength(1)
  })

  it('still voids the replaced invoice on a retry after the leftover draft settled from credit', async () => {
    const fake = createFakeStripe('eur')
    useFakeStripe(fake)
    const { createBankTransferSubscription, createCheckout } = await import('../supabase/functions/_backend/utils/stripe.ts')
    fake.client.invoices.finalizeInvoice.mockRejectedValueOnce(new Error('stripe unavailable'))
    await expect(createBankTransferSubscription(createContext(), CUSTOMER_ID, PLAN_ID, { currency: 'eur' })).rejects.toThrow('stripe unavailable')
    const [bankSubscription] = fake.subscriptions
    const draftId = bankSubscription!.latest_invoice!
    const replaced = { ...fake.invoices.get(draftId)!, id: 'in_synthetic_replaced', status: 'open' as const }
    fake.invoices.set(replaced.id, replaced)
    bankSubscription!.metadata.capgo_bank_transfer_replaces = replaced.id
    fake.client.invoices.finalizeInvoice.mockImplementationOnce(async (id: string) => {
      const invoice = fake.invoices.get(id)!
      invoice.status = 'paid'
      return { ...invoice }
    })
    fake.client.invoices.voidInvoice.mockRejectedValueOnce(new Error('stripe unavailable'))
    const attempt = () => createCheckout(createContext(), CUSTOMER_ID, 'year', PLAN_ID, '/app/success', '/app/cancel', { currency: 'eur' })

    await expect(attempt()).rejects.toThrow('stripe unavailable')
    expect(fake.invoices.get(replaced.id)?.status).toBe('open')

    await expect(attempt()).rejects.toMatchObject({ cause: { error: 'bank_transfer_already_paid' } })
    expect(fake.invoices.get(replaced.id)?.status).toBe('void')
    expect(bankSubscription!.status).toBe('active')
    expect(fake.sessions).toHaveLength(0)
  })

  it('does not let a paid replaced invoice block a bank-transfer plan change on a later renewal', async () => {
    const fake = createFakeStripe('eur')
    useFakeStripe(fake)
    const { createBankTransferSubscription } = await import('../supabase/functions/_backend/utils/stripe.ts')
    await createBankTransferSubscription(createContext(), CUSTOMER_ID, PLAN_ID, { currency: 'eur' })
    const [bankSubscription] = fake.subscriptions
    const firstId = bankSubscription!.latest_invoice!
    const replaced = { ...fake.invoices.get(firstId)!, id: 'in_synthetic_replaced', status: 'paid' as const }
    fake.invoices.set(replaced.id, replaced)
    bankSubscription!.metadata.capgo_bank_transfer_replaces = replaced.id
    const renewal = { ...fake.invoices.get(firstId)!, id: 'in_synthetic_renewal', status: 'open' as const, billing_reason: 'subscription_cycle' as const }
    fake.invoices.set(renewal.id, renewal)
    bankSubscription!.latest_invoice = renewal.id

    await expect(createBankTransferSubscription(createContext(), CUSTOMER_ID, PLAN_ID, { currency: 'eur' })).resolves.toBeDefined()
    expect(bankSubscription!.metadata.capgo_bank_transfer_replaces).toBe('')
  })

  it('checks the replaced invoice before finalizing the latest draft', async () => {
    const fake = createFakeStripe('eur')
    useFakeStripe(fake)
    const { createBankTransferSubscription, createCheckout } = await import('../supabase/functions/_backend/utils/stripe.ts')
    fake.client.invoices.finalizeInvoice.mockRejectedValueOnce(new Error('stripe unavailable'))
    await expect(createBankTransferSubscription(createContext(), CUSTOMER_ID, PLAN_ID, { currency: 'eur' })).rejects.toThrow('stripe unavailable')
    const [bankSubscription] = fake.subscriptions
    const draftId = bankSubscription!.latest_invoice!
    const replaced = { ...fake.invoices.get(draftId)!, id: 'in_synthetic_replaced', status: 'paid' as const }
    fake.invoices.set(replaced.id, replaced)
    bankSubscription!.metadata.capgo_bank_transfer_replaces = replaced.id
    fake.client.invoices.finalizeInvoice.mockClear()

    await expect(createCheckout(createContext(), CUSTOMER_ID, 'year', PLAN_ID, '/app/success', '/app/cancel', { currency: 'eur' }))
      .rejects.toMatchObject({ cause: { error: 'bank_transfer_already_paid' } })

    // The latest draft is left alone, so no second bill consumes credit for the same cycle.
    expect(fake.client.invoices.finalizeInvoice).not.toHaveBeenCalled()
    expect(fake.invoices.get(draftId)?.status).toBe('draft')
    expect(fake.sessions).toHaveLength(0)
  })

  it('resolves the latest bill before treating a replaced reference as stale on a price change', async () => {
    const fake = createFakeStripe('eur')
    useFakeStripe(fake)
    const { createBankTransferSubscription } = await import('../supabase/functions/_backend/utils/stripe.ts')
    await createBankTransferSubscription(createContext(), CUSTOMER_ID, PLAN_ID, { currency: 'eur' })
    const [bankSubscription] = fake.subscriptions
    const firstId = bankSubscription!.latest_invoice!
    const replaced = { ...fake.invoices.get(firstId)!, id: 'in_synthetic_replaced', status: 'paid' as const }
    fake.invoices.set(replaced.id, replaced)
    bankSubscription!.metadata.capgo_bank_transfer_replaces = replaced.id
    const renewal = { ...fake.invoices.get(firstId)!, id: 'in_synthetic_renewal', status: 'open' as const, billing_reason: 'subscription_cycle' as const }
    fake.invoices.set(renewal.id, renewal)
    bankSubscription!.latest_invoice = renewal.id
    bankSubscription!.items.data[0]!.price.id = 'price_synthetic_other'

    await expect(createBankTransferSubscription(createContext(), CUSTOMER_ID, PLAN_ID, { currency: 'eur' })).resolves.toBeDefined()
  })

  it('starts a fresh bank-transfer subscription when a card checkout voided the old bill but failed to cancel it', async () => {
    const fake = createFakeStripe('eur')
    useFakeStripe(fake)
    const { createBankTransferSubscription, createCheckout } = await import('../supabase/functions/_backend/utils/stripe.ts')
    await createBankTransferSubscription(createContext(), CUSTOMER_ID, PLAN_ID, { currency: 'eur' })
    const [oldSubscription] = fake.subscriptions
    const oldInvoiceId = oldSubscription!.latest_invoice!
    fake.client.subscriptions.cancel.mockRejectedValueOnce(new Error('stripe unavailable'))
    await expect(createCheckout(createContext(), CUSTOMER_ID, 'year', PLAN_ID, '/app/success', '/app/cancel', { currency: 'eur' })).rejects.toThrow('stripe unavailable')
    expect(fake.invoices.get(oldInvoiceId)?.status).toBe('void')
    expect(oldSubscription!.status).toBe('active')

    const result = await createBankTransferSubscription(createContext(), CUSTOMER_ID, PLAN_ID, { currency: 'eur' })

    const fresh = fake.subscriptions.find(item => item.id !== oldSubscription!.id)!
    expect(result.url).toBeTruthy()
    expect(fake.invoices.get(fresh.latest_invoice!)?.status).toBe('open')
    expect(fake.invoices.get(oldInvoiceId)?.status).toBe('void')
    expect(oldSubscription!.status).toBe('canceled')
    expect(fresh.status).toBe('active')
  })

  it('keeps a paid plan whose upgrade bill is still unpaid', async () => {
    const fake = createFakeStripe('eur')
    useFakeStripe(fake)
    const { createBankTransferSubscription, createCheckout } = await import('../supabase/functions/_backend/utils/stripe.ts')
    await createBankTransferSubscription(createContext(), CUSTOMER_ID, PLAN_ID, { currency: 'eur' })
    const [bankSubscription] = fake.subscriptions
    fake.invoices.get(bankSubscription!.latest_invoice!)!.status = 'paid'
    const upgrade = { ...fake.invoices.get(bankSubscription!.latest_invoice!)!, id: 'in_synthetic_upgrade', status: 'open' as const, billing_reason: 'subscription_update' as const }
    fake.invoices.set(upgrade.id, upgrade)
    bankSubscription!.latest_invoice = upgrade.id

    await createCheckout(createContext(), CUSTOMER_ID, 'year', PLAN_ID, '/app/success', '/app/cancel', { currency: 'eur' })

    expect(bankSubscription!.status).toBe('active')
    expect(fake.invoices.get(upgrade.id)?.status).toBe('open')
    expect(fake.client.subscriptions.cancel).not.toHaveBeenCalled()
    expect(fake.sessions).toHaveLength(1)
  })

  it('saves the cleanup intent before finalizing: a failed save finalizes nothing and the retry still cleans up', async () => {
    const fake = createFakeStripe('eur')
    useFakeStripe(fake)
    const { createBankTransferSubscription, createCheckout } = await import('../supabase/functions/_backend/utils/stripe.ts')
    fake.client.invoices.finalizeInvoice.mockRejectedValueOnce(new Error('stripe unavailable'))
    await expect(createBankTransferSubscription(createContext(), CUSTOMER_ID, PLAN_ID, { currency: 'eur' })).rejects.toThrow('stripe unavailable')
    const [bankSubscription] = fake.subscriptions
    const draftId = bankSubscription!.latest_invoice!
    fake.client.invoices.finalizeInvoice.mockClear()
    fake.client.subscriptions.update.mockRejectedValueOnce(new Error('metadata write failed'))

    await expect(createCheckout(createContext(), CUSTOMER_ID, 'year', PLAN_ID, '/app/success', '/app/cancel', { currency: 'eur' })).rejects.toThrow('metadata write failed')
    expect(fake.client.invoices.finalizeInvoice).not.toHaveBeenCalled()
    expect(fake.invoices.get(draftId)?.status).toBe('draft')
    expect(fake.sessions).toHaveLength(0)

    await createCheckout(createContext(), CUSTOMER_ID, 'year', PLAN_ID, '/app/success', '/app/cancel', { currency: 'eur' })
    expect(fake.invoices.get(draftId)?.status).toBe('void')
    expect(bankSubscription!.status).toBe('canceled')
    expect(fake.sessions).toHaveLength(1)
  })

  it('does not carry a credit settlement over to a later unpaid renewal invoice', async () => {
    const fake = createFakeStripe('eur')
    useFakeStripe(fake)
    const { createBankTransferSubscription, createCheckout } = await import('../supabase/functions/_backend/utils/stripe.ts')
    fake.client.invoices.finalizeInvoice.mockRejectedValueOnce(new Error('stripe unavailable'))
    await expect(createBankTransferSubscription(createContext(), CUSTOMER_ID, PLAN_ID, { currency: 'eur' })).rejects.toThrow('stripe unavailable')
    const [bankSubscription] = fake.subscriptions
    const draftId = bankSubscription!.latest_invoice!
    fake.client.invoices.finalizeInvoice.mockImplementationOnce(async (id: string) => {
      const invoice = fake.invoices.get(id)!
      invoice.status = 'paid'
      return { ...invoice }
    })
    const attempt = () => createCheckout(createContext(), CUSTOMER_ID, 'year', PLAN_ID, '/app/success', '/app/cancel', { currency: 'eur' })
    await expect(attempt()).rejects.toMatchObject({ cause: { error: 'bank_transfer_already_paid' } })

    // A year later the subscription renews with a new bill nobody has paid.
    const renewal = { ...fake.invoices.get(draftId)!, id: 'in_synthetic_renewal', status: 'open' as const }
    fake.invoices.set(renewal.id, renewal)
    bankSubscription!.latest_invoice = renewal.id

    await attempt()
    expect(fake.invoices.get(renewal.id)?.status).toBe('void')
    expect(bankSubscription!.status).toBe('canceled')
    expect(fake.sessions).toHaveLength(1)
  })

  it('retries a renewal draft after a failed finalize even though an earlier cycle settled from credit', async () => {
    const fake = createFakeStripe('eur')
    useFakeStripe(fake)
    const { createBankTransferSubscription, createCheckout } = await import('../supabase/functions/_backend/utils/stripe.ts')
    fake.client.invoices.finalizeInvoice.mockRejectedValueOnce(new Error('stripe unavailable'))
    await expect(createBankTransferSubscription(createContext(), CUSTOMER_ID, PLAN_ID, { currency: 'eur' })).rejects.toThrow('stripe unavailable')
    const [bankSubscription] = fake.subscriptions
    const draftId = bankSubscription!.latest_invoice!
    fake.client.invoices.finalizeInvoice.mockImplementationOnce(async (id: string) => {
      const invoice = fake.invoices.get(id)!
      invoice.status = 'paid'
      return { ...invoice }
    })
    const attempt = () => createCheckout(createContext(), CUSTOMER_ID, 'year', PLAN_ID, '/app/success', '/app/cancel', { currency: 'eur' })
    await expect(attempt()).rejects.toMatchObject({ cause: { error: 'bank_transfer_already_paid' } })

    // A year later a renewal draft appears and finalizing it fails once.
    const renewal = { ...fake.invoices.get(draftId)!, id: 'in_synthetic_renewal', status: 'draft' as const }
    fake.invoices.set(renewal.id, renewal)
    bankSubscription!.latest_invoice = renewal.id
    fake.client.invoices.finalizeInvoice.mockRejectedValueOnce(new Error('stripe unavailable'))
    await expect(attempt()).rejects.toThrow('stripe unavailable')

    // The retry must finish the renewal cleanup, not be refused because of the old paid bill.
    await attempt()
    expect(fake.invoices.get(renewal.id)?.status).toBe('void')
    expect(bankSubscription!.status).toBe('canceled')
    expect(fake.sessions).toHaveLength(1)
  })

  it('rechecks the billing lock between finalizing and voiding a leftover draft', async () => {
    const fake = createFakeStripe('eur')
    useFakeStripe(fake)
    const { createBankTransferSubscription, createCheckout } = await import('../supabase/functions/_backend/utils/stripe.ts')
    fake.client.invoices.finalizeInvoice.mockRejectedValueOnce(new Error('stripe unavailable'))
    await expect(createBankTransferSubscription(createContext(), CUSTOMER_ID, PLAN_ID, { currency: 'eur' })).rejects.toThrow('stripe unavailable')
    const draftId = fake.subscriptions[0]!.latest_invoice!
    const finalize = fake.client.invoices.finalizeInvoice.getMockImplementation()!
    fake.client.invoices.finalizeInvoice.mockImplementationOnce(async (id: string) => {
      lockLost = true
      return finalize(id)
    })

    await expect(createCheckout(createContext(), CUSTOMER_ID, 'year', PLAN_ID, '/app/success', '/app/cancel', { currency: 'eur' })).rejects.toThrow('billing lock lost')

    expect(fake.client.invoices.voidInvoice).not.toHaveBeenCalled()
    expect(fake.invoices.get(draftId)?.status).toBe('open')
    expect(fake.sessions).toHaveLength(0)
  })

  it('stops the cleanup when the billing lock is lost, before any Stripe mutation', async () => {
    const fake = createFakeStripe('eur')
    useFakeStripe(fake)
    const { createBankTransferSubscription, createCheckout } = await import('../supabase/functions/_backend/utils/stripe.ts')
    await createBankTransferSubscription(createContext(), CUSTOMER_ID, PLAN_ID, { currency: 'eur' })
    const [bankSubscription] = fake.subscriptions
    const bankInvoiceId = bankSubscription!.latest_invoice!
    // The lock is lost while the cleanup reads the bank-transfer invoice.
    const retrieve = fake.client.invoices.retrieve.getMockImplementation()!
    fake.client.invoices.retrieve.mockImplementationOnce(async (id: string) => {
      lockLost = true
      return retrieve(id)
    })

    await expect(createCheckout(createContext(), CUSTOMER_ID, 'year', PLAN_ID, '/app/success', '/app/cancel', { currency: 'eur' })).rejects.toThrow('billing lock lost')

    expect(fake.client.invoices.voidInvoice).not.toHaveBeenCalled()
    expect(fake.client.subscriptions.cancel).not.toHaveBeenCalled()
    expect(fake.sessions).toHaveLength(0)
    expect(fake.invoices.get(bankInvoiceId)?.status).toBe('open')
  })

  it('keeps a paid bank-transfer subscription when checkout opens', async () => {
    const fake = createFakeStripe('eur')
    useFakeStripe(fake)
    const { createBankTransferSubscription, createCheckout } = await import('../supabase/functions/_backend/utils/stripe.ts')

    await createBankTransferSubscription(createContext(), CUSTOMER_ID, PLAN_ID, { currency: 'eur' })
    const [bankSubscription] = fake.subscriptions
    fake.invoices.get(bankSubscription!.latest_invoice!)!.status = 'paid'

    await createCheckout(createContext(), CUSTOMER_ID, 'year', PLAN_ID, '/app/success', '/app/cancel', { currency: 'eur' })

    expect(fake.client.invoices.voidInvoice).not.toHaveBeenCalled()
    expect(fake.client.subscriptions.cancel).not.toHaveBeenCalled()
    expect(bankSubscription!.status).toBe('active')
  })
})
