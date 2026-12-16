import type Stripe from 'stripe'
import { randomUUID } from 'node:crypto'
import { createServer } from 'node:net'
import { createEmulator } from 'emulate'
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { createCheckout, createOneTimeCheckout, getCreditCheckoutDetails, getStripe } from '../supabase/functions/_backend/utils/stripe.ts'
import type { BillingAccount } from '../supabase/functions/_backend/utils/stripe_billing.ts'
import { mockPgClient } from './support/reylo-mock-client.ts'

const { mockedSupabaseAdmin } = vi.hoisted(() => ({
  mockedSupabaseAdmin: vi.fn(),
}))

vi.mock('../supabase/functions/_backend/utils/supabase.ts', () => ({
  supabaseAdmin: mockedSupabaseAdmin,
}))

// stripe.ts / stripe_billing.ts now query Postgres directly; replay those reads on the
// supabase-js style mockedSupabaseAdmin so each case keeps its fixture.
function toFullPlanRow(row: Record<string, unknown>): Record<string, unknown> {
  return {
    created_at: row.created_at ?? '2026-01-01T00:00:00.000Z',
    updated_at: row.updated_at ?? '2026-01-01T00:00:00.000Z',
    name: row.name ?? 'Test Plan',
    description: row.description ?? null,
    price_m: row.price_m ?? 0,
    price_y: row.price_y ?? 0,
    stripe_id: row.stripe_id ?? null,
    id: row.id ?? 'plan_test',
    price_m_id: row.price_m_id ?? null,
    price_y_id: row.price_y_id ?? null,
    storage: row.storage ?? 0,
    bandwidth: row.bandwidth ?? 0,
    mau: row.mau ?? 0,
    market_desc: row.market_desc ?? null,
    build_time_unit: row.build_time_unit ?? 0,
    credit_id: row.credit_id ?? null,
    native_build_concurrency: row.native_build_concurrency ?? 0,
    stripe_id_us: row.stripe_id_us ?? null,
    price_m_id_us: row.price_m_id_us ?? null,
    price_y_id_us: row.price_y_id_us ?? null,
    credit_id_us: row.credit_id_us ?? null,
    alt_price_m_ids: row.alt_price_m_ids ?? [],
    alt_price_y_ids: row.alt_price_y_ids ?? [],
    regional_price_ids: row.regional_price_ids ?? {},
    native_build_queue_priority: row.native_build_queue_priority ?? 0,
    observe_events: row.observe_events ?? 0,
    price_amounts: row.price_amounts ?? {},
    terminal_time_unit: row.terminal_time_unit ?? 0,
    terminal_concurrency: row.terminal_concurrency ?? 0,
    terminal_max_session_minutes: row.terminal_max_session_minutes ?? 0,
  }
}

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
  if (text.includes('SELECT p.*\nFROM public.plans') || text.includes('SELECT * FROM public.plans'))
    return unwrap(await admin.from('plans').select('*').or(`stripe_id.eq.${values[0]},stripe_id_us.eq.${values[0]}`).maybeSingle()).map(toFullPlanRow)
  if (text.includes('FROM public.plans'))
    return unwrap(await admin.from('plans').select('price_m_id').or(`stripe_id.eq.${values[0]},stripe_id_us.eq.${values[0]}`).single())
  throw new Error(`unexpected query ${text}`)
}

vi.mock('../supabase/functions/_backend/utils/pg_rls.ts', async importOriginal => ({
  ...await importOriginal<typeof import('../supabase/functions/_backend/utils/pg_rls.ts')>(),
  withRlsContext: async (_c: unknown, _principal: unknown, run: (client: unknown) => Promise<unknown>) => run(
    mockPgClient(async (text: string, values?: readonly unknown[]) => {
      const rows = await replayOnSupabaseAdmin(text, values)
      return { rows: text.startsWith('WITH q AS') ? rows.map(row => ({ row })) : rows }
    }),
  ),
}))

function createContext() {
  return {
    get: (key: string) => key === 'requestId' ? 'stripe-emulator-test' : undefined,
    req: { raw: {}, header: () => undefined },
  } as any
}

function stubStripeEnv(baseUrl: string) {
  vi.stubEnv('STRIPE_SECRET_KEY', 'sk_test_emulator')
  vi.stubEnv('STRIPE_API_BASE_URL', baseUrl)
  vi.stubEnv('WEBAPP_URL', 'https://capgo.test')
}

function expectCheckoutUrlOnEmulator(url: string, baseUrl: string) {
  const checkoutUrl = new URL(url)
  const emulatorUrl = new URL(baseUrl)

  expect(checkoutUrl.port).toBe(emulatorUrl.port)
  expect(checkoutUrl.pathname).toMatch(/^\/checkout\/cs_/)
}

function mockBillingAccountLookup(billingAccount: BillingAccount | null = 'ee') {
  mockedSupabaseAdmin.mockReturnValue({
    from: vi.fn().mockImplementation((table: string) => {
      if (table === 'stripe_info') {
        return {
          select: vi.fn().mockReturnValue({
            eq: vi.fn().mockReturnValue({
              maybeSingle: vi.fn().mockResolvedValue({
                data: billingAccount ? { billing_account: billingAccount } : null,
                error: null,
              }),
            }),
          }),
        }
      }
      throw new Error(`unexpected table ${table}`)
    }),
  })
}

function mockCheckoutAdmin(planProductId: string, priceMonthId: string, priceYearId: string) {
  const planRow = {
    price_m_id: priceMonthId,
    price_y_id: priceYearId,
    price_m_id_us: null,
    price_y_id_us: null,
    stripe_id: planProductId,
    stripe_id_us: null,
    regional_price_ids: null,
  }

  mockedSupabaseAdmin.mockReturnValue({
    from: vi.fn().mockImplementation((table: string) => {
      if (table === 'stripe_info') {
        return {
          select: vi.fn().mockReturnValue({
            eq: vi.fn().mockReturnValue({
              maybeSingle: vi.fn().mockResolvedValue({ data: { billing_account: 'ee' }, error: null }),
            }),
          }),
        }
      }

      return {
        select: vi.fn().mockReturnValue({
          eq: vi.fn().mockReturnValue({
            single: vi.fn().mockResolvedValue({ data: planRow, error: null }),
            maybeSingle: vi.fn().mockResolvedValue({ data: planRow, error: null }),
          }),
          or: vi.fn().mockReturnValue({
            single: vi.fn().mockResolvedValue({ data: planRow, error: null }),
            maybeSingle: vi.fn().mockResolvedValue({ data: planRow, error: null }),
          }),
        }),
      }
    }),
  })
}

async function getFreePort(): Promise<number> {
  return await new Promise((resolve, reject) => {
    const server = createServer()
    server.listen(0, '127.0.0.1', () => {
      const address = server.address()
      if (!address || typeof address === 'string') {
        server.close(() => reject(new Error('Unable to allocate a free port for the Stripe emulator')))
        return
      }

      const { port } = address
      server.close((error) => {
        if (error) {
          reject(error)
          return
        }
        resolve(port)
      })
    })
    server.on('error', reject)
  })
}

async function startStripeEmulatorWithRetry(maxAttempts = 5) {
  let lastError: Error | null = null

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    const port = await getFreePort()

    try {
      const instance = await createEmulator({
        service: 'stripe' as any,
        port,
      })

      return {
        baseUrl: `http://127.0.0.1:${port}`,
        instance,
      }
    }
    catch (error) {
      const emulatorError = error instanceof Error ? error : new Error(String(error))
      const errorCode = typeof error === 'object' && error !== null && 'code' in error
        ? (error as NodeJS.ErrnoException).code
        : undefined

      lastError = emulatorError

      if (errorCode !== 'EADDRINUSE')
        throw emulatorError
    }
  }

  throw lastError ?? new Error('Failed to start Stripe emulator')
}

describe('stripe emulator integration', () => {
  let emulator: Awaited<ReturnType<typeof createEmulator>> | undefined
  let stripeApiBaseUrl = ''

  beforeAll(async () => {
    const started = await startStripeEmulatorWithRetry()
    stripeApiBaseUrl = started.baseUrl
    emulator = started.instance
  })

  afterEach(() => {
    vi.unstubAllEnvs()
    mockedSupabaseAdmin.mockReset()
  })

  afterAll(async () => {
    if (emulator)
      await emulator.close()
  })

  it('creates subscription checkout sessions through emulate using stored plan prices', async () => {
    stubStripeEnv(stripeApiBaseUrl)

    const context = createContext()
    const stripe = getStripe(context)
    const shortId = randomUUID().replaceAll('-', '').slice(0, 12)

    const customer = await stripe.customers.create({
      email: `checkout-${shortId}@capgo.app`,
      name: 'Checkout Emulator Test',
    })
    const product = await stripe.products.create({
      name: `Plan ${shortId}`,
    })
    const monthlyPrice = await stripe.prices.create({
      product: product.id,
      currency: 'usd',
      unit_amount: 1200,
      recurring: {
        interval: 'month',
        usage_type: 'licensed',
      },
    })
    const yearlyPrice = await stripe.prices.create({
      product: product.id,
      currency: 'usd',
      unit_amount: 12000,
      recurring: {
        interval: 'year',
        usage_type: 'licensed',
      },
    })

    mockCheckoutAdmin(product.id, monthlyPrice.id, yearlyPrice.id)

    const checkout = await createCheckout(
      context,
      customer.id,
      'month',
      product.id,
      '/settings/organization/plans',
      '/settings/organization/plans',
    )

    expect(checkout.url).toBeTruthy()
    expectCheckoutUrlOnEmulator(checkout.url as string, stripeApiBaseUrl)
    expect(mockedSupabaseAdmin).toHaveBeenCalled()

    const sessions = await stripe.checkout.sessions.list({ limit: 10 })
    const session = sessions.data.find(candidate => candidate.url === checkout.url)

    expect(session).toMatchObject({
      customer: customer.id,
      mode: 'subscription',
      success_url: 'https://capgo.test/settings/organization/plans?success=true',
      cancel_url: 'https://capgo.test/settings/organization/plans',
    })
  })

  it('falls back to checkout metadata when emulate does not implement line item reads', async () => {
    stubStripeEnv(stripeApiBaseUrl)
    mockBillingAccountLookup()

    const context = createContext()
    const stripe = getStripe(context)
    const shortId = randomUUID().replaceAll('-', '').slice(0, 12)

    const customer = await stripe.customers.create({
      email: `credits-${shortId}@capgo.app`,
      name: 'Credits Emulator Test',
    })
    const product = await stripe.products.create({
      name: `Credits ${shortId}`,
    })
    const oneTimePrice = await stripe.prices.create({
      product: product.id,
      currency: 'usd',
      unit_amount: 100,
    })

    const checkout = await createOneTimeCheckout(
      context,
      customer.id,
      product.id,
      75,
      '/settings/organization/credits',
      '/settings/organization/credits',
      `org_${shortId}`,
    )

    expect(checkout.url).toBeTruthy()
    expectCheckoutUrlOnEmulator(checkout.url as string, stripeApiBaseUrl)

    const sessions = await stripe.checkout.sessions.list({ limit: 10 })
    const session = sessions.data.find(candidate => candidate.url === checkout.url) as Stripe.Checkout.Session | undefined

    expect(session).toMatchObject({
      customer: customer.id,
      mode: 'payment',
      metadata: expect.objectContaining({
        intendedQuantity: '75',
        orgId: `org_${shortId}`,
        productId: product.id,
      }),
    })
    expect(oneTimePrice.id).toMatch(/^price_/)

    const details = await getCreditCheckoutDetails(context, session as Stripe.Checkout.Session, product.id)
    expect(details).toEqual({
      creditQuantity: 75,
      itemsSummary: [
        {
          id: null,
          quantity: 75,
          priceId: null,
          productId: product.id,
        },
      ],
    })
  })
})
