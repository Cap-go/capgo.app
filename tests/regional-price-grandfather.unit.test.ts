import { Hono } from 'hono/tiny'
import Stripe from 'stripe'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { onError } from '../supabase/functions/_backend/utils/on_error.ts'
import { mockPgClient } from './support/reylo-mock-client.ts'

const mocks = vi.hoisted(() => {
  const pgQuery = vi.fn()
  const closeClient = vi.fn()
  const getPgClient = vi.fn()
  const withRlsContext = vi.fn()
  const subscriptionsUpdate = vi.fn(async () => ({}))
  const subscriptionsList = vi.fn(async (): Promise<{ data: unknown[] }> => ({ data: [] }))
  const subscriptionsRetrieve = vi.fn()
  const customersRetrieve = vi.fn()
  const paymentMethodsRetrieve = vi.fn()
  const pricesRetrieve = vi.fn()
  const invoicesRetrieve = vi.fn()
  const findPlanByProductId = vi.fn()
  const syncBillingProfile = vi.fn(async () => null)
  const ensureCustomerMetadata = vi.fn(async () => undefined)
  const syncStripeCustomerCountry = vi.fn(async () => 'SA')
  const cancelTrialPlanScheduleForSubscription = vi.fn(async () => undefined)
  const reconcileOrphanTrial = vi.fn(async () => false)
  return {
    pgQuery,
    closeClient,
    getPgClient,
    withRlsContext,
    subscriptionsUpdate,
    subscriptionsList,
    subscriptionsRetrieve,
    customersRetrieve,
    paymentMethodsRetrieve,
    pricesRetrieve,
    invoicesRetrieve,
    findPlanByProductId,
    syncBillingProfile,
    ensureCustomerMetadata,
    syncStripeCustomerCountry,
    cancelTrialPlanScheduleForSubscription,
    reconcileOrphanTrial,
  }
})

vi.mock('../supabase/functions/_backend/utils/pg.ts', () => ({
  beginWriteTransaction: vi.fn(),
  checkoutPgClient: vi.fn(),
  closeClient: mocks.closeClient,
  getPgExecutor: vi.fn(() => ({})),
  getPgClient: mocks.getPgClient,
  releasePgClient: vi.fn(),
  withPgTransaction: vi.fn(async (pg: unknown, fn: (tx: unknown) => Promise<unknown>) => fn(pg)),
}))

vi.mock('../supabase/functions/_backend/utils/pg_rls.ts', () => ({
  queryJson: mocks.pgQuery,
  servicePrincipal: { role: 'service_role' },
  withRlsContext: mocks.withRlsContext,
}))

vi.mock('../supabase/functions/_backend/utils/logging.ts', () => ({
  cloudlog: vi.fn(),
  cloudlogErr: vi.fn(),
  serializeError: (error: unknown) => (error instanceof Error ? { message: error.message, stack: error.stack } : { message: String(error) }),
}))

vi.mock('../supabase/functions/_backend/utils/discord.ts', () => ({
  sendDiscordAlert500: vi.fn().mockResolvedValue(true),
  sendDiscordAlert: vi.fn().mockResolvedValue(true),
  sendDiscordMessage: vi.fn().mockResolvedValue(true),
}))

vi.mock('../supabase/functions/_backend/utils/stripe_billing_profile_sync.ts', () => ({
  syncBillingProfile: mocks.syncBillingProfile,
}))

vi.mock('../supabase/functions/_backend/utils/bento.ts', async importOriginal => ({
  ...await importOriginal<typeof import('../supabase/functions/_backend/utils/bento.ts')>(),
  sendBentoEvent: vi.fn().mockResolvedValue(undefined),
  syncBentoSubscriberTags: vi.fn().mockResolvedValue(undefined),
  upsertBentoSubscriber: vi.fn().mockResolvedValue(undefined),
}))

vi.mock('../supabase/functions/_backend/utils/stripe_billing.ts', async importOriginal => ({
  ...await importOriginal<typeof import('../supabase/functions/_backend/utils/stripe_billing.ts')>(),
  findPlanByProductId: mocks.findPlanByProductId,
}))

vi.mock('../supabase/functions/_backend/utils/stripe_trial_plan.ts', async importOriginal => ({
  ...await importOriginal<typeof import('../supabase/functions/_backend/utils/stripe_trial_plan.ts')>(),
  cancelTrialPlanScheduleForSubscription: mocks.cancelTrialPlanScheduleForSubscription,
  reconcileOrphanTrial: mocks.reconcileOrphanTrial,
  isTrialPlanSubscription: vi.fn(() => false),
}))

vi.mock('../supabase/functions/_backend/utils/stripe.ts', async importOriginal => ({
  ...await importOriginal<typeof import('../supabase/functions/_backend/utils/stripe.ts')>(),
  ensureCustomerMetadata: mocks.ensureCustomerMetadata,
  syncStripeCustomerCountry: mocks.syncStripeCustomerCountry,
  getStripe: vi.fn(() => ({
    webhooks: new Stripe('sk_test_ee_dummy').webhooks,
    subscriptions: {
      update: mocks.subscriptionsUpdate,
      list: mocks.subscriptionsList,
      retrieve: mocks.subscriptionsRetrieve,
    },
    customers: {
      retrieve: mocks.customersRetrieve,
    },
    paymentMethods: {
      retrieve: mocks.paymentMethodsRetrieve,
    },
    prices: {
      retrieve: mocks.pricesRetrieve,
    },
    invoices: {
      retrieve: mocks.invoicesRetrieve,
    },
  })),
}))

const EE_WEBHOOK_SECRET = 'whsec_test_regional_grandfather_secret'

const SA_REGIONAL_SUB = {
  id: 'sub_sa_existing',
  object: 'subscription',
  status: 'active',
  currency: 'usd',
  customer: 'cus_sa_1',
  default_payment_method: 'pm_sa_1',
  latest_invoice: 'in_sa_1',
  current_period_start: 1_765_000_000,
  current_period_end: 1_767_592_000,
  items: {
    data: [{
      id: 'si_sa_1',
      quantity: 1,
      current_period_start: 1_765_000_000,
      current_period_end: 1_767_592_000,
      plan: {
        id: 'price_solo_m_p50',
        product: 'prod_solo',
        interval: 'month',
        usage_type: 'licensed',
      },
      price: {
        id: 'price_solo_m_p50',
        product: 'prod_solo',
        recurring: { interval: 'month', usage_type: 'licensed' },
        metadata: { capgo_tier: 'p50' },
      },
    }],
  },
}

const SOLO_PLAN = {
  stripe_id: 'prod_solo',
  name: 'Solo',
  price_m_id: 'price_solo_m',
  price_y_id: 'price_solo_y',
  regional_price_ids: {
    p50: { price_m_id: 'price_solo_m_p50', price_y_id: 'price_solo_y_p50' },
  },
}

async function postWebhook(event: Record<string, unknown>) {
  const { createStripeEventApp } = await import('../supabase/functions/_backend/triggers/stripe_event.ts')
  const app = new Hono()
  app.onError(onError('stripe_event'))
  app.route('/', createStripeEventApp('ee'))

  const payload = JSON.stringify(event)
  const signature = Stripe.webhooks.generateTestHeaderString({
    payload,
    secret: EE_WEBHOOK_SECRET,
  })
  return app.fetch(new Request('http://localhost/', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'stripe-signature': signature,
    },
    body: payload,
  }))
}

describe('regional price grandfathering on Stripe webhooks', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.stubEnv('STRIPE_SECRET_KEY', 'sk_test_ee_dummy')
    vi.stubEnv('STRIPE_WEBHOOK_SECRET', EE_WEBHOOK_SECRET)

    mocks.findPlanByProductId.mockResolvedValue({ data: SOLO_PLAN, error: null })
    mocks.subscriptionsRetrieve.mockResolvedValue(SA_REGIONAL_SUB)
    mocks.subscriptionsList.mockResolvedValue({ data: [SA_REGIONAL_SUB] })
    mocks.customersRetrieve.mockResolvedValue({
      id: 'cus_sa_1',
      currency: 'usd',
      address: { country: 'SA' },
      invoice_settings: { default_payment_method: null },
    })
    mocks.paymentMethodsRetrieve.mockResolvedValue({
      id: 'pm_sa_1',
      card: { country: 'SA' },
      billing_details: { address: { country: 'SA' } },
    })
    mocks.pricesRetrieve.mockResolvedValue({
      id: 'price_solo_m_p50',
      currency: 'usd',
      currency_options: { usd: { unit_amount: 600 } },
    })
    mocks.invoicesRetrieve.mockResolvedValue({
      id: 'in_sa_1',
      status: 'paid',
      billing_reason: 'subscription_cycle',
    })

    const wrappedPg = mockPgClient(async (sql) => {
      const normalized = sql.toLowerCase()
      if (normalized.includes('orgs')) {
        return {
          rows: [{
            id: 'org_sa_1',
            name: 'SA Org',
            created_by: 'user_sa_1',
            customer_id: 'cus_sa_1',
            stripe_customer_id: 'cus_sa_1',
            billing_account: 'ee',
            email: 'owner@sa.test',
          }],
        }
      }
      if (normalized.includes('stripe_info')) {
        return {
          rows: [{
            id: 1,
            customer_id: 'cus_sa_1',
            subscription_id: 'sub_sa_existing',
            status: 'succeeded',
            billing_account: 'ee',
            plan_id: 'prod_solo',
            last_stripe_event_at: null,
            price_id: 'price_solo_m_p50',
            created_at: '2025-11-01T00:00:00Z',
            updated_at: '2025-12-01T00:00:00Z',
          }],
        }
      }
      return { rows: [] }
    })
    mocks.getPgClient.mockResolvedValue(wrappedPg)
    mocks.withRlsContext.mockImplementation(async (_c: unknown, _principal: unknown, fn: (client: unknown) => Promise<unknown>) => fn(wrappedPg))
  })

  afterEach(() => {
    vi.unstubAllEnvs()
  })

  it.each([
    ['status transition (past_due -> active)', { status: 'past_due' }],
    ['default_payment_method change', { default_payment_method: 'pm_old' }],
    ['schedule release', { schedule: 'sub_sched_1' }],
  ])('does not re-price an existing regional subscription in a removed country on customer.subscription.updated (%s)', async (_label, previousAttributes) => {
    const res = await postWebhook({
      id: 'evt_sub_updated_sa',
      object: 'event',
      created: 1_765_700_000,
      type: 'customer.subscription.updated',
      data: {
        object: SA_REGIONAL_SUB,
        previous_attributes: previousAttributes,
      },
    })

    expect(res.status, await res.clone().text()).toBe(200)
    expect(mocks.subscriptionsUpdate).not.toHaveBeenCalled()
  })

  it('does not re-price existing subscriptions on customer.updated when address or invoice_settings change', async () => {
    const res = await postWebhook({
      id: 'evt_cus_updated_sa',
      object: 'event',
      created: 1_765_700_000,
      type: 'customer.updated',
      data: {
        object: {
          id: 'cus_sa_1',
          object: 'customer',
          address: { country: 'SA' },
          invoice_settings: { default_payment_method: 'pm_sa_1' },
        },
        previous_attributes: {
          address: { country: 'AE' },
          invoice_settings: { default_payment_method: 'pm_old' },
        },
      },
    })

    expect(res.status, await res.clone().text()).toBe(200)
    expect(mocks.subscriptionsList).not.toHaveBeenCalled()
    expect(mocks.subscriptionsUpdate).not.toHaveBeenCalled()
  })

  it('still enforces regional pricing on customer.subscription.created for a new subscription', async () => {
    const res = await postWebhook({
      id: 'evt_sub_created_new',
      object: 'event',
      created: 1_765_700_000,
      type: 'customer.subscription.created',
      data: {
        object: SA_REGIONAL_SUB,
      },
    })

    expect(mocks.subscriptionsUpdate, `HTTP ${res.status}: ${await res.clone().text()}`).toHaveBeenCalledTimes(1)
    expect(mocks.subscriptionsUpdate).toHaveBeenCalledWith('sub_sa_existing', {
      items: [{ id: 'si_sa_1', price: 'price_solo_m' }],
      proration_behavior: 'always_invoice',
    })
  })
})
