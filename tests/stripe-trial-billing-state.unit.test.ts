import { beforeEach, expect, it, vi } from 'vitest'
import { scheduleTrialPlan, startTrialPlanNow } from '../supabase/functions/_backend/utils/stripe_trial_plan'
import { mockPgClient } from './support/reylo-mock-client.ts'

const mocks = vi.hoisted(() => ({ billing: vi.fn(), query: vi.fn(async (_sql?: string, _params?: readonly unknown[]) => ({ rows: [] })), assertHeld: vi.fn(), lockLost: false }))
vi.mock('../supabase/functions/_backend/utils/regional_price.ts', async (original) => ({
  ...await original<typeof import('../supabase/functions/_backend/utils/regional_price')>(), getCustomerBilling: mocks.billing,
}))
vi.mock('../supabase/functions/_backend/utils/billing_profile_lock.ts', () => ({
  billingRequestOptions: { timeout: 10000, maxNetworkRetries: 1 },
  withBillingProfileLock: (_c: unknown, _account: string, _customer: string, run: (assertHeld: () => Promise<void>) => unknown) => run(mocks.assertHeld),
}))
vi.mock('../supabase/functions/_backend/utils/stripe.ts', () => ({ getStripe: vi.fn() }))
vi.mock('../supabase/functions/_backend/utils/bento.ts', () => ({ syncBentoSubscriberTags: vi.fn(), trackBentoEvent: vi.fn() }))
vi.mock('../supabase/functions/_backend/utils/pg.ts', () => ({
  TRANSACTION_IDLE_TIMEOUT_MS: 10000,
  getPgClient: vi.fn(),
  checkoutPgClient: async () => mockPgClient(async (sql: string) => {
    if (sql.includes('pg_advisory'))
      return { rows: [{ pg_advisory_lock: '' }] }
    if (sql.startsWith('SELECT 1'))
      return { rows: [{ ok: 1 }] }
    return { rows: [] }
  }),
  releasePgClient: vi.fn(),
  closeClient: vi.fn(),
}))
vi.mock('../supabase/functions/_backend/utils/pg_rls.ts', () => ({
  servicePrincipal: {},
  withRlsContext: (_c: unknown, _p: unknown, run: (client: unknown) => unknown) => run(mockPgClient(async (sql, params) => {
    if (sql.includes('pg_advisory'))
      return { rows: [{ pg_advisory_xact_lock: '' }] }
    if (sql.startsWith('SELECT 1'))
      return { rows: [{ ok: 1 }] }
    if (sql.includes('FROM public.stripe_info') && !sql.includes('trial_activation_receipts')) {
      return { rows: [{ product_id: 'prod_solo', trial_at: '2100-01-01T00:00:00.000Z', status: null, subscription_id: null }] }
    }
    return mocks.query(sql, params)
  })),
}))
vi.mock('../supabase/functions/_backend/utils/stripe_billing.ts', async (original) => ({
  ...await original<typeof import('../supabase/functions/_backend/utils/stripe_billing')>(),
  getRequestCountry: () => 'IN',
  findPlanByProductId: async (_c: unknown, productId: string) => ({ data: { name: productId === 'prod_maker' ? 'Maker' : 'Solo', stripe_id: productId, price_m_id: 'price_full', regional_price_ids: { p50: { price_m_id: 'price_regional' } } } }),
}))
const stripe = {
  customers: { retrieve: vi.fn(), update: vi.fn() },
  subscriptions: { list: vi.fn(), create: vi.fn() },
  subscriptionSchedules: { list: vi.fn(), create: vi.fn(), cancel: vi.fn() },
  prices: { retrieve: vi.fn() },
}
const c = { get: () => undefined } as any
const ctx = { customerId: 'cus_trial_example', stripe, billingAccount: 'ee' } as any
beforeEach(() => {
  vi.resetAllMocks()
  mocks.lockLost = false
  mocks.assertHeld.mockImplementation(async () => { if (mocks.lockLost) throw new Error('billing lock lost') })
  mocks.billing.mockResolvedValue({ countries: ['IN'], currency: 'inr' })
  stripe.customers.retrieve.mockResolvedValue({ address: { country: 'IN' }, invoice_settings: { default_payment_method: 'pm_example' } })
  stripe.subscriptions.list.mockResolvedValue({ data: [] })
  stripe.subscriptionSchedules.list.mockResolvedValue({ data: [] })
  stripe.subscriptionSchedules.create.mockResolvedValue({ id: 'sched_new' })
  stripe.prices.retrieve.mockResolvedValue({ id: 'price_full', currency: 'inr', unit_amount: 1000, currency_options: { inr: { unit_amount: 1000 }, usd: { unit_amount: 1400 } } })
})

it.each([scheduleTrialPlan, startTrialPlanNow])('rejects a currency change between the price snapshot and the billing lock: %s', async (run) => {
  mocks.billing.mockResolvedValueOnce({ countries: ['IN'], currency: 'inr' }).mockResolvedValue({ countries: ['IN'], currency: 'usd' })
  await expect(run(c, ctx, 'org_example')).rejects.toThrow('billing currency changed')
  expect(mocks.billing).toHaveBeenCalledTimes(2)
  expect(stripe.subscriptions.create).not.toHaveBeenCalled()
  expect(stripe.subscriptionSchedules.create).not.toHaveBeenCalled()
})

it.each([scheduleTrialPlan, startTrialPlanNow])('does not create a plan if the billing lock is lost during the live subscription lookup: %s', async (run) => {
  stripe.subscriptions.list.mockImplementation(async () => { mocks.lockLost = true; return { data: [] } })
  await expect(run(c, ctx, 'org_example')).rejects.toThrow('billing lock lost')
  expect(stripe.subscriptions.create).not.toHaveBeenCalled()
  expect(stripe.subscriptionSchedules.create).not.toHaveBeenCalled()
})

it('does not create a schedule after losing the lock during the schedule lookup', async () => {
  stripe.subscriptionSchedules.list.mockImplementation(async () => { mocks.lockLost = true; return { data: [] } })
  await expect(scheduleTrialPlan(c, ctx, 'org_example')).rejects.toThrow('billing lock lost')
  expect(stripe.subscriptionSchedules.create).not.toHaveBeenCalled()
})

it('does not cancel another schedule if the billing lock is lost during cleanup reads', async () => {
  stripe.subscriptionSchedules.list.mockResolvedValueOnce({ data: [] }).mockImplementation(async () => {
    mocks.lockLost = true
    return { data: ['sched_new', 'sched_duplicate'].map((id, created) => ({ id, created, status: 'not_started', metadata: { capgo_trial_plan: 'true' } })) }
  })
  await expect(scheduleTrialPlan(c, ctx, 'org_example')).rejects.toThrow('billing lock lost')
  expect(stripe.subscriptionSchedules.create).toHaveBeenCalledTimes(1)
  expect(stripe.subscriptionSchedules.cancel).not.toHaveBeenCalled()
})

it.each([
  { currency: 'inr', countries: ['IN'], price: 'price_regional', billed: 'inr' },
  { currency: null, countries: ['US'], price: 'price_full', billed: 'usd' },
])('schedules the matching price and currency from an unchanged snapshot: %j', async ({ currency, countries, price, billed }) => {
  mocks.billing.mockResolvedValue({ currency, countries })
  await scheduleTrialPlan(c, ctx, 'org_example')
  expect(stripe.subscriptionSchedules.create).toHaveBeenCalledWith(expect.objectContaining({
    phases: [expect.objectContaining({ currency: billed, items: [{ price, quantity: 1 }] })],
  }), expect.anything())
})

it('restores the activation receipt when automatic renewal is re-enabled after cancellation', async () => {
  mocks.query.mockResolvedValueOnce({ rows: [{ attempt_id: 'committed' }] } as any)
  await scheduleTrialPlan(c, ctx, 'org_example')
  const metadata = expect.objectContaining({ trial_activation_id: 'committed' })
  expect(stripe.subscriptionSchedules.create).toHaveBeenCalledWith(expect.objectContaining({
    metadata, phases: [expect.objectContaining({ metadata })],
  }), expect.anything())
})

function pendingEuroPlan() {
  mocks.billing.mockResolvedValue({ currency: null, countries: ['US'] })
  stripe.subscriptionSchedules.list.mockResolvedValue({ data: [{
    id: 'sched_euro',
    status: 'not_started',
    metadata: { capgo_trial_plan: 'true' },
    phases: [{ currency: 'eur', items: [{ price: 'price_scheduled' }] }],
  }] })
  stripe.prices.retrieve.mockImplementation(async (id: string) => ({
    id, product: 'prod_solo', recurring: { interval: 'month' },
    currency: 'usd', unit_amount: 1400, currency_options: { eur: { unit_amount: 1200 } },
  }))
  stripe.subscriptions.create.mockResolvedValue({ id: 'sub_euro', created: 1800000000, currency: 'eur' })
}

it('starts an unpinned customer on the scheduled EUR price, not a new USD quote', async () => {
  pendingEuroPlan()
  const result = await startTrialPlanNow(c, ctx, 'org_example', {}, 'prod_solo', 'month', { currency: 'eur', amount: 1200 })
  expect(stripe.subscriptions.create).toHaveBeenCalledWith(expect.objectContaining({
    currency: 'eur', items: [{ price: 'price_scheduled', quantity: 1 }],
  }), expect.anything())
  expect(result.plan).toMatchObject({ currency: 'eur', amount: 1200 })
  expect(stripe.subscriptionSchedules.cancel).toHaveBeenCalledTimes(1)
})

it.each([{ currency: 'usd', amount: 1200 }, { currency: 'eur', amount: 1000 }])('refuses a stale start-now quote without losing the schedule: %j', async (quote) => {
  pendingEuroPlan()
  await expect(startTrialPlanNow(c, ctx, 'org_example', {}, 'prod_solo', 'month', quote)).rejects.toThrow('latest price')
  expect(stripe.subscriptions.create).not.toHaveBeenCalled()
  expect(stripe.subscriptionSchedules.cancel).not.toHaveBeenCalled()
})

it('keeps the selected product and schedule when another tab requests a different product', async () => {
  pendingEuroPlan()
  await expect(startTrialPlanNow(c, ctx, 'org_example', {}, 'prod_maker', 'month', { currency: 'eur', amount: 1200 })).rejects.toThrow('Review the latest trial plan')
  expect(mocks.query).not.toHaveBeenCalledWith(expect.stringContaining('UPDATE public.stripe_info'), expect.anything())
  expect(stripe.subscriptions.create).not.toHaveBeenCalled()
  expect(stripe.subscriptionSchedules.cancel).not.toHaveBeenCalled()
})

it('allows an explicit legacy Start Now switch without a quote and cancels the old renewal', async () => {
  pendingEuroPlan()
  stripe.prices.retrieve.mockImplementation(async (id: string) => ({
    id, product: id === 'price_scheduled' ? 'prod_solo' : 'prod_maker', recurring: { interval: 'month' },
    currency: 'usd', unit_amount: 1400, currency_options: { eur: { unit_amount: 1200 } },
  }))
  stripe.subscriptions.create.mockResolvedValue({ id: 'sub_maker', created: 1800000000, currency: 'usd' })
  await startTrialPlanNow(c, ctx, 'org_example', {}, 'prod_maker', 'month')
  expect(stripe.subscriptions.create).toHaveBeenCalledWith(expect.objectContaining({
    currency: 'usd', items: [{ price: 'price_full', quantity: 1 }],
  }), expect.anything())
  expect(stripe.subscriptionSchedules.cancel).toHaveBeenCalledTimes(1)
})

it('preserves monthly billing for a legacy org-only Start Now with an annual renewal', async () => {
  pendingEuroPlan()
  stripe.prices.retrieve.mockImplementation(async (id: string) => ({
    id, product: 'prod_solo', recurring: { interval: id === 'price_scheduled' ? 'year' : 'month' },
    currency: 'usd', unit_amount: 1400, currency_options: { eur: { unit_amount: 12000 } },
  }))
  stripe.subscriptions.create.mockResolvedValue({ id: 'sub_month', created: 1800000000, currency: 'usd' })
  await startTrialPlanNow(c, ctx, 'org_example')
  expect(stripe.subscriptions.create).toHaveBeenCalledWith(expect.objectContaining({
    currency: 'usd', items: [{ price: 'price_full', quantity: 1 }],
  }), expect.anything())
  expect(stripe.subscriptionSchedules.cancel).toHaveBeenCalledTimes(1)
})
