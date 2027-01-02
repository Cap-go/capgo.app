import Stripe from 'stripe'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mockPgClient } from './support/reylo-mock-client.ts'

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

vi.mock('../backend/functions/_backend/utils/supabase.ts', () => ({
  supabaseAdmin: mockedSupabaseAdmin,
}))

function fullPlanRow(row: Record<string, unknown>) {
  return {
    created_at: row.created_at ?? '2025-01-01T00:00:00.000Z',
    updated_at: row.updated_at ?? '2025-01-01T00:00:00.000Z',
    name: row.name ?? 'Test Plan',
    description: row.description ?? '',
    price_m: row.price_m ?? 14,
    price_y: row.price_y ?? 140,
    stripe_id: row.stripe_id ?? 'prod_test',
    id: row.id ?? 'plan_test',
    price_m_id: row.price_m_id ?? null,
    price_y_id: row.price_y_id ?? null,
    storage: row.storage ?? 0,
    bandwidth: row.bandwidth ?? 0,
    mau: row.mau ?? 0,
    market_desc: row.market_desc ?? null,
    build_time_unit: row.build_time_unit ?? 0,
    credit_id: row.credit_id ?? null,
    native_build_concurrency: row.native_build_concurrency ?? 1,
    stripe_id_us: row.stripe_id_us ?? null,
    price_m_id_us: row.price_m_id_us ?? null,
    price_y_id_us: row.price_y_id_us ?? null,
    credit_id_us: row.credit_id_us ?? null,
    alt_price_m_ids: row.alt_price_m_ids ?? [],
    alt_price_y_ids: row.alt_price_y_ids ?? [],
    regional_price_ids: row.regional_price_ids ?? null,
    native_build_queue_priority: row.native_build_queue_priority ?? 0,
    observe_events: row.observe_events ?? 0,
    price_amounts: row.price_amounts ?? null,
    terminal_time_unit: row.terminal_time_unit ?? 0,
    terminal_concurrency: row.terminal_concurrency ?? 0,
    terminal_max_session_minutes: row.terminal_max_session_minutes ?? 0,
  }
}

// stripe.ts / stripe_billing.ts now query Postgres directly; replay those reads on the
// supabase-js style mockedSupabaseAdmin so each case keeps its fixture.
async function replayOnSupabaseAdmin(text: string, values: readonly unknown[] = []) {
  if (text.includes('pg_advisory'))
    return [{ pg_advisory_xact_lock: '' }]
  if (text.startsWith('SELECT 1'))
    return [{ ok: 1 }]
  const admin = mockedSupabaseAdmin()
  const unwrap = ({ data, error }: { data: unknown, error: unknown }) => {
    if (error)
      throw error
    return data ? [data as Record<string, unknown>] : []
  }
  if (text.includes('FROM public.stripe_info'))
    return unwrap(await admin.from('stripe_info').select('billing_account').eq('customer_id', values[0]).maybeSingle())
  if (text.includes('SELECT p.*') && text.includes('FROM public.plans'))
    return unwrap(await admin.from('plans').select('*').or(`stripe_id.eq.${values[0]},stripe_id_us.eq.${values[0]}`).maybeSingle()).map(fullPlanRow)
  if (text.includes('FROM public.plans')) {
    const rows = unwrap(await admin.from('plans').select('price_m_id').or(`stripe_id.eq.${values[0]},stripe_id_us.eq.${values[0]}`).single())
    return rows.map(row => ({
      price_m_id: row.price_m_id ?? null,
      price_y_id: row.price_y_id ?? null,
      price_m_id_us: row.price_m_id_us ?? null,
      price_y_id_us: row.price_y_id_us ?? null,
      stripe_id: row.stripe_id ?? null,
      stripe_id_us: row.stripe_id_us ?? null,
      regional_price_ids: row.regional_price_ids ?? null,
    }))
  }
  throw new Error(`unexpected query ${text}`)
}

vi.mock('../backend/functions/_backend/utils/pg_rls.ts', async importOriginal => ({
  ...await importOriginal<typeof import('../backend/functions/_backend/utils/pg_rls.ts')>(),
  withRlsContext: async (_c: unknown, _principal: unknown, run: (client: unknown) => Promise<unknown>) => run(
    mockPgClient(async (text, values) => ({ rows: await replayOnSupabaseAdmin(text, values) })),
  ),
}))

function createContext(country = 'FR') {
  return {
    get: (key: string) => key === 'requestId' ? 'request-id' : undefined,
    req: { raw: { cf: { country } }, header: () => undefined },
  } as any
}

function createPriceList(recurringInterval = 'month', type = 'recurring') {
  return [
    {
      id: 'price_1',
      active: true,
      recurring: {
        interval: recurringInterval,
        usage_type: 'licensed',
      },
      type,
    },
  ]
}

// createCheckout reads the plan price currencies and the customer's pinned currency.
function subscriptionCheckoutMocks(customerCurrency: string | null = null, currencyOptions: Record<string, { unit_amount: number }> = { usd: { unit_amount: 1400 } }) {
  return {
    retrievePrice: vi.fn().mockResolvedValue({ id: 'price_1', currency: 'usd', unit_amount: 1400, currency_options: currencyOptions }),
    customers: { retrieve: vi.fn().mockResolvedValue({ id: 'cus_123', currency: customerCurrency }) },
  }
}

function mockBillingAccountLookup(billingAccount = 'ee') {
  mockedSupabaseAdmin.mockReturnValue({
    from: vi.fn().mockReturnValue({
      select: vi.fn().mockReturnValue({
        eq: vi.fn().mockReturnValue({
          maybeSingle: vi.fn().mockResolvedValue({
            data: { billing_account: billingAccount },
            error: null,
          }),
        }),
        or: vi.fn().mockReturnValue({
          maybeSingle: vi.fn().mockResolvedValue({
            data: null,
            error: null,
          }),
        }),
      }),
    }),
  })
}

afterEach(() => {
  delete mockedEnv.STRIPE_SECRET_KEY_US
  delete mockedEnv.STRIPE_API_BASE_URL
  delete mockedEnv.STRIPE_PUBLISHABLE_KEY
  mockedEnv.ENV = 'local'
  mockedEnv.WEBAPP_URL = 'https://capgo.test'
  mockedEnv.STRIPE_SECRET_KEY = 'sk_test_123'
  mockedSupabaseAdmin.mockReset()
  vi.restoreAllMocks()
})

describe('stripe redirect URL allowlist', () => {
  beforeEach(() => {
    mockBillingAccountLookup()
  })

  it('allows same-origin return URLs for billing portal', async () => {
    const createSession = vi.fn().mockResolvedValue({ url: 'https://pay.capgo.test/p/session' })
    const stripeClient = {
      billingPortal: {
        sessions: {
          create: createSession,
        },
      },
    } as any

    vi.mocked(Stripe).mockImplementation(function () {
      return stripeClient
    } as any)

    const { createPortal } = await import('../backend/functions/_backend/utils/stripe.ts')
    const result = await createPortal(createContext(), 'cus_123', '/app/usage')

    expect(result.url).toBe('https://pay.capgo.test/p/session')
    expect(createSession).toHaveBeenCalledWith({
      customer: 'cus_123',
      return_url: 'https://capgo.test/app/usage',
    })
  })

  it('rejects external return URLs for billing portal', async () => {
    const createSession = vi.fn()
    const stripeClient = {
      billingPortal: {
        sessions: {
          create: createSession,
        },
      },
    } as any

    vi.mocked(Stripe).mockImplementation(function () {
      return stripeClient
    } as any)

    const { createPortal } = await import('../backend/functions/_backend/utils/stripe.ts')
    const response = await createPortal(createContext(), 'cus_123', 'https://example.com/phishing').catch(error => error)

    expect(response).toBeInstanceOf(Error)
    expect(response.cause).toMatchObject({ error: 'invalid_redirect_url' })
    expect(response.status).toBe(400)
    expect(createSession).not.toHaveBeenCalled()
  })

  it('allows same-origin success and cancel URLs for checkout', async () => {
    const createSession = vi.fn().mockResolvedValue({ url: 'https://pay.capgo.test/p/pay' })
    const mocks = subscriptionCheckoutMocks()
    const stripeClient = {
      prices: {
        list: vi.fn().mockResolvedValue({ data: createPriceList() }),
        retrieve: mocks.retrievePrice,
      },
      customers: mocks.customers,
      subscriptions: { list: vi.fn().mockResolvedValue({ data: [], has_more: false }) },
      checkout: {
        sessions: {
          create: createSession,
        },
      },
    } as any

    vi.mocked(Stripe).mockImplementation(function () {
      return stripeClient
    } as any)

    const { createCheckout } = await import('../backend/functions/_backend/utils/stripe.ts')
    const result = await createCheckout(
      createContext(),
      'cus_123',
      'month',
      'prod_test',
      '/app/success',
      '/app/cancel',
      {
        clientReferenceId: 'org_123',
        attributionId: 'legacy_visitor_123',
        datafastAttribution: {
          visitorId: 'visitor_123',
          sessionId: 'session_123',
        },
        affonsoReferral: 'affonso_ref_123',
      },
    )

    expect(result.url).toBe('https://pay.capgo.test/p/pay')
    expect(createSession).toHaveBeenCalledWith(expect.objectContaining({
      allow_promotion_codes: true,
      success_url: 'https://capgo.test/app/success?success=true',
      cancel_url: 'https://capgo.test/app/cancel',
      client_reference_id: 'org_123',
      saved_payment_method_options: {
        allow_redisplay_filters: ['always', 'limited', 'unspecified'],
      },
      metadata: {
        attribution_id: 'legacy_visitor_123',
        datafast_visitor_id: 'visitor_123',
        datafast_session_id: 'session_123',
        affonso_referral: 'affonso_ref_123',
      },
    }), expect.anything())
  })

  it('rejects external success URLs for checkout', async () => {
    const createSession = vi.fn()
    const mocks = subscriptionCheckoutMocks()
    const stripeClient = {
      prices: {
        list: vi.fn().mockResolvedValue({ data: createPriceList() }),
        retrieve: mocks.retrievePrice,
      },
      customers: mocks.customers,
      subscriptions: { list: vi.fn().mockResolvedValue({ data: [], has_more: false }) },
      checkout: {
        sessions: {
          create: createSession,
        },
      },
    } as any

    vi.mocked(Stripe).mockImplementation(function () {
      return stripeClient
    } as any)

    const { createCheckout } = await import('../backend/functions/_backend/utils/stripe.ts')
    const response = await createCheckout(
      createContext(),
      'cus_123',
      'month',
      'prod_test',
      'https://example.com/phishing',
      '/app/cancel',
    ).catch(error => error)

    expect(response.cause).toMatchObject({ error: 'invalid_redirect_url' })
    expect(response.status).toBe(400)
    expect(createSession).not.toHaveBeenCalled()
  })

  it('rejects external cancel URLs for one-time checkout', async () => {
    const createSession = vi.fn()
    const stripeClient = {
      customers: { retrieve: vi.fn().mockResolvedValue({ currency: 'usd' }) },
      prices: {
        list: vi.fn().mockResolvedValue({ data: createPriceList('one_time', 'one_time') }),
        retrieve: vi.fn().mockResolvedValue({ active: true, type: 'one_time', billing_scheme: 'per_unit', currency: 'usd', unit_amount: 100 }),
      },
      subscriptions: { list: vi.fn().mockResolvedValue({ data: [], has_more: false }) },
      checkout: {
        sessions: {
          create: createSession,
        },
      },
    } as any

    vi.mocked(Stripe).mockImplementation(function () {
      return stripeClient
    } as any)

    const { createOneTimeCheckout } = await import('../backend/functions/_backend/utils/stripe.ts')
    const response = await createOneTimeCheckout(
      createContext(),
      'cus_123',
      'prod_123',
      1,
      '/app/success',
      'https://example.com/phishing',
    ).catch(error => error)

    expect(response).toBeInstanceOf(Error)
    expect(response.cause).toMatchObject({ error: 'invalid_redirect_url' })
    expect(response.status).toBe(400)
    expect(createSession).not.toHaveBeenCalled()
  })

  it.each([
    ['live credentials', 'http://host.docker.internal:4520', 'sk_live_123', 'local', 'STRIPE_API_BASE_URL must use https when using live Stripe credentials'],
    ['host.docker.internal outside local emulator config', 'http://host.docker.internal:4520', 'sk_test_123', 'production', 'STRIPE_API_BASE_URL host.docker.internal is only allowed for local emulator config'],
    ['non-loopback hosts', 'http://stripe.example.com', 'sk_test_123', 'local', 'STRIPE_API_BASE_URL must use https for non-loopback hosts'],
  ])('rejects an http Stripe API base URL for %s', async (_label, baseUrl, secretKey, envName, message) => {
    mockedEnv.STRIPE_API_BASE_URL = baseUrl
    mockedEnv.STRIPE_SECRET_KEY = secretKey
    mockedEnv.ENV = envName

    const { getStripe } = await import('../backend/functions/_backend/utils/stripe.ts')
    expect(() => getStripe(createContext())).toThrow(message)
  })

  it('does not create a bank-transfer subscription when the open card checkout already completed', async () => {
    const create = vi.fn()
    const stripeClient = {
      prices: {
        list: vi.fn().mockResolvedValue({ data: createPriceList('year') }),
        retrieve: subscriptionCheckoutMocks(null, { usd: { unit_amount: 1400 } }).retrievePrice,
      },
      customers: {
        retrieve: vi.fn().mockResolvedValue({
          id: 'cus_123',
          email: 'billing@example.com',
          currency: 'usd',
          address: { country: 'FR' },
          deleted: false,
        }),
      },
      subscriptions: { list: vi.fn().mockResolvedValue({ data: [], has_more: false }), create },
      subscriptionSchedules: { list: vi.fn().mockResolvedValue({ data: [] }) },
      checkout: {
        sessions: {
          list: vi.fn().mockResolvedValue({ data: [{ id: 'cs_open', mode: 'subscription' }], has_more: false }),
          expire: vi.fn().mockRejectedValue(new Error('already completed')),
        },
      },
    } as any
    vi.mocked(Stripe).mockImplementation(function () {
      return stripeClient
    } as any)

    const { createBankTransferSubscription } = await import('../backend/functions/_backend/utils/stripe.ts')
    await expect(createBankTransferSubscription(createContext(), 'cus_123', 'prod_test')).rejects.toThrow('already completed')
    expect(create).not.toHaveBeenCalled()
  })
})
