import { beforeEach, describe, expect, it, vi } from 'vitest'
import { mockPgClient } from './support/reylo-mock-client.ts'

const mocks = vi.hoisted(() => ({
  checkPermission: vi.fn(),
  scheduleAffonsoSignup: vi.fn(),
  startTrialPlanNow: vi.fn(),
  closeClient: vi.fn(),
  ensureOrgStripeCustomerId: vi.fn(),
  getBillingAccountForCustomer: vi.fn(),
  getCheckoutPlanPrice: vi.fn(),
  getCustomerBilling: vi.fn(),
  getInAppBillingContext: vi.fn(),
  getPgClient: vi.fn(),
  getSavedCards: vi.fn(),
  getStripe: vi.fn(),
  getSubscriptionSummary: vi.fn(),
  getTrialPlanSummary: vi.fn(),
  isStripeConfiguredForAccount: vi.fn(),
  listInvoices: vi.fn(),
  getOpenInvoiceSummary: vi.fn(),
  queryJson: vi.fn(),
  queryJsonOne: vi.fn(),
  syncBillingBentoTagsFromStoredStripeInfo: vi.fn(),
  updateCustomerEmail: vi.fn(),
}))

vi.mock('../supabase/functions/_backend/utils/hono_jwt.ts', () => ({
  middlewareAuth: async (c: { set: (key: string, value: unknown) => void }, next: () => Promise<void>) => {
    c.set('authorization', 'Bearer test-jwt')
    c.set('auth', { userId: 'user-test-123', authType: 'jwt' })
    await next()
  },
}))

vi.mock('../supabase/functions/_backend/utils/hono_middleware.ts', () => ({
  middlewareAuth: () => async (c: { set: (key: string, value: unknown) => void }, next: () => Promise<void>) => {
    c.set('authorization', 'Bearer test-jwt')
    c.set('auth', { userId: 'user-test-123', authType: 'jwt' })
    await next()
  },
}))

vi.mock('../supabase/functions/_backend/utils/pg_rls.ts', () => ({
  authPrincipal: vi.fn(() => ({ kind: 'auth' })),
  queryJson: mocks.queryJson,
  queryJsonOne: mocks.queryJsonOne,
  withRlsContext: async (_c: unknown, _principal: unknown, run: (client: unknown) => Promise<unknown>) => run(
    mockPgClient(async (sql: string) => {
      if (sql.includes('FROM public.plans')) {
        const rows = (await mocks.queryJson()) ?? []
        return {
          rows: rows.map((r: Record<string, unknown>) => ({
            stripe_id: r.stripe_id ?? null,
            stripe_id_us: r.stripe_id_us ?? null,
            price_m_id: r.price_m_id ?? null,
            price_y_id: r.price_y_id ?? null,
            price_m_id_us: r.price_m_id_us ?? null,
            price_y_id_us: r.price_y_id_us ?? null,
            regional_price_ids: r.regional_price_ids ?? null,
          })),
        }
      }
      const row = await mocks.queryJsonOne()
      return { rows: row ? [row] : [] }
    }),
  ),
}))

vi.mock('../supabase/functions/_backend/utils/pg.ts', () => ({
  closeClient: mocks.closeClient,
  getPgClient: mocks.getPgClient,
}))

vi.mock('../supabase/functions/_backend/utils/rbac.ts', () => ({
  checkPermission: mocks.checkPermission,
}))

vi.mock('../supabase/functions/_backend/utils/stripe_org.ts', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../supabase/functions/_backend/utils/stripe_org.ts')>()
  return {
    ...actual,
    ensureOrgStripeCustomerId: mocks.ensureOrgStripeCustomerId,
  }
})

vi.mock('../supabase/functions/_backend/utils/stripe_in_app.ts', () => ({
  getInAppBillingContext: mocks.getInAppBillingContext,
  getOpenInvoiceSummary: mocks.getOpenInvoiceSummary,
  getSavedCards: mocks.getSavedCards,
  getSubscriptionSummary: mocks.getSubscriptionSummary,
  listInvoices: mocks.listInvoices,
}))

vi.mock('../supabase/functions/_backend/utils/affonso.ts', () => ({ scheduleAffonsoSignup: mocks.scheduleAffonsoSignup }))

vi.mock('../supabase/functions/_backend/utils/stripe_trial_plan.ts', () => ({
  parseTrialPlanInterval: vi.fn(),
  startTrialPlanNow: mocks.startTrialPlanNow,
  hasActiveCardTrial: vi.fn(() => false),
  isOrgRequiringCardForTrial: vi.fn(async () => true),
  getTrialPlanSummary: mocks.getTrialPlanSummary,
}))

vi.mock('../supabase/functions/_backend/utils/stripe_billing_profile.ts', () => ({}))
vi.mock('../supabase/functions/_backend/utils/stripe_billing_profile_sync.ts', () => ({ syncBillingProfile: vi.fn() }))
vi.mock('../supabase/functions/_backend/utils/stripe_billing_currency.ts', () => ({}))
vi.mock('../supabase/functions/_backend/utils/stripe_billing_discounts.ts', () => ({}))
vi.mock('../supabase/functions/_backend/utils/cancel_save_offer.ts', () => ({}))
vi.mock('../supabase/functions/_backend/utils/invoice_document.ts', () => ({}))
vi.mock('../supabase/functions/_backend/utils/invoice_email.ts', () => ({}))

vi.mock('../supabase/functions/_backend/triggers/stripe_event.ts', () => ({
  syncBillingBentoTagsFromStoredStripeInfo: mocks.syncBillingBentoTagsFromStoredStripeInfo,
}))

vi.mock('../supabase/functions/_backend/utils/stripe.ts', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../supabase/functions/_backend/utils/stripe.ts')>()
  return {
    ...actual,
    getCheckoutPlanPrice: mocks.getCheckoutPlanPrice,
    getStripe: mocks.getStripe,
    updateCustomerEmail: mocks.updateCustomerEmail,
  }
})

vi.mock('../supabase/functions/_backend/utils/stripe_billing.ts', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../supabase/functions/_backend/utils/stripe_billing.ts')>()
  return {
    ...actual,
    getBillingAccountForCustomer: mocks.getBillingAccountForCustomer,
    getRequestCountry: vi.fn(() => null),
    isStripeConfiguredForAccount: mocks.isStripeConfiguredForAccount,
  }
})

vi.mock('../supabase/functions/_backend/utils/regional_price.ts', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../supabase/functions/_backend/utils/regional_price.ts')>()
  return {
    ...actual,
    getCustomerBilling: mocks.getCustomerBilling,
  }
})

const { app: stripeBillingApp } = await import('../supabase/functions/_backend/private/stripe_billing.ts')
const { app: setOrgEmailApp } = await import('../supabase/functions/_backend/private/set_org_email.ts')
const { app: planPricesApp } = await import('../supabase/functions/_backend/private/plan_prices.ts')
const { onError } = await import('../supabase/functions/_backend/utils/on_error.ts')

stripeBillingApp.onError(onError('stripe_billing'))
setOrgEmailApp.onError(onError('set_org_email'))
planPricesApp.onError(onError('plan_prices'))

const ORG_ID = '00000000-0000-4000-8000-000000000001'
const PENDING_CUSTOMER_ID = `pending_${ORG_ID}`

describe('pending_ customer_id handling across private billing routes', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.checkPermission.mockResolvedValue(true)
    mocks.ensureOrgStripeCustomerId.mockResolvedValue('cus_finalized_123')
    mocks.getInAppBillingContext.mockResolvedValue({
      customerId: 'cus_finalized_123',
      billingAccount: 'ee',
      stripe: {},
      publishableKey: 'pk_test_123',
    })
    mocks.getSavedCards.mockResolvedValue({ card: null, backupCard: null })
    mocks.getSubscriptionSummary.mockResolvedValue(null)
    mocks.listInvoices.mockResolvedValue([])
    mocks.getOpenInvoiceSummary.mockResolvedValue(null)
    mocks.getTrialPlanSummary.mockResolvedValue(null)
    mocks.getPgClient.mockResolvedValue(mockPgClient(vi.fn().mockResolvedValue({ rows: [{ id: ORG_ID }] })))
    mocks.getBillingAccountForCustomer.mockResolvedValue('ee')
    mocks.isStripeConfiguredForAccount.mockReturnValue(true)
    mocks.queryJson.mockResolvedValue([])
  })

  it.each(['null', '{}', '{"orgId":42}'])('rejects invalid eligibility input %s before billing lookup', async (body) => {
    const response = await stripeBillingApp.request('http://localhost/trial-eligibility', {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body,
    })
    expect(await response.json()).toMatchObject({ error: 'invalid_body' })
    expect(mocks.queryJsonOne).not.toHaveBeenCalled()
  })

  it('rejects malformed trial currency before starting provider lookups', async () => {
    const response = await stripeBillingApp.request('http://localhost/trial-plan', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ orgId: ORG_ID, currency: 'invalid' }),
    })
    expect(await response.json()).toMatchObject({ error: 'invalid_currency' })
    expect(mocks.ensureOrgStripeCustomerId).not.toHaveBeenCalled()
    expect(mocks.getSavedCards).not.toHaveBeenCalled()
    expect(mocks.getTrialPlanSummary).not.toHaveBeenCalled()
  })

  it.each(['start-with-card', 'start-now'])('validates %s quotes before provisioning or attribution', async (action) => {
    mocks.queryJsonOne.mockResolvedValue({ customer_id: PENDING_CUSTOMER_ID })
    const request = (currency: string, amount: number) => stripeBillingApp.request(`http://localhost/trial-plan/${action}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ orgId: ORG_ID, currency, amount, affonsoReferral: 'example' }),
    })
    expect(await (await request('invalid', 1000)).json()).toMatchObject({ error: 'invalid_currency' })
    expect(await (await request('usd', -1)).json()).toMatchObject({ error: 'invalid_trial_price' })
    expect(mocks.ensureOrgStripeCustomerId).not.toHaveBeenCalled()
    expect(mocks.getInAppBillingContext).not.toHaveBeenCalled()
    expect(mocks.scheduleAffonsoSignup).not.toHaveBeenCalled()
  })

  it.each([undefined, 42, '   '])('rejects an invalid card trial product %j before provisioning', async (productId) => {
    mocks.queryJsonOne.mockResolvedValue({ customer_id: PENDING_CUSTOMER_ID })
    const response = await stripeBillingApp.request('http://localhost/trial-plan/start-with-card', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ orgId: ORG_ID, currency: 'usd', amount: 1000, productId, affonsoReferral: 'example' }),
    })
    expect(await response.json()).toMatchObject({ error: 'invalid_trial_plan' })
    expect(mocks.ensureOrgStripeCustomerId).not.toHaveBeenCalled()
    expect(mocks.scheduleAffonsoSignup).not.toHaveBeenCalled()
  })

  it('preserves the legacy start-now request without a quote', async () => {
    mocks.queryJsonOne.mockResolvedValue({ customer_id: PENDING_CUSTOMER_ID })
    mocks.startTrialPlanNow.mockResolvedValue({ status: 'ok' })
    const response = await stripeBillingApp.request('http://localhost/trial-plan/start-now', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ orgId: ORG_ID }),
    })
    expect(response.status).toBe(200)
    expect(mocks.startTrialPlanNow).toHaveBeenCalledOnce()
    expect(mocks.startTrialPlanNow.mock.calls[0]![6]).toBeUndefined()
  })

  it('lets billing readers check eligibility without exposing cards or authorizing activation', async () => {
    mocks.queryJsonOne.mockResolvedValue({ customer_id: 'cus_finalized_123' })
    mocks.checkPermission.mockImplementation(async (_, permission) => permission === 'org.read_billing')
    const request = (path: string) => stripeBillingApp.request(`http://localhost/${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ orgId: ORG_ID }),
    })
    const eligibility = await request('trial-eligibility')
    expect(eligibility.status).toBe(200)
    expect(await eligibility.json()).toEqual({ requiresCardForTrial: true })
    mocks.queryJsonOne.mockResolvedValueOnce({ customer_id: PENDING_CUSTOMER_ID })
    expect(await (await request('trial-eligibility')).json()).toEqual({ requiresCardForTrial: true })
    expect(mocks.ensureOrgStripeCustomerId).not.toHaveBeenCalled()
    expect(mocks.getInAppBillingContext).not.toHaveBeenCalled()
    expect(mocks.getSavedCards).not.toHaveBeenCalled()
    expect(await (await request('trial-plan/start-with-card')).json()).toMatchObject({ error: 'not_authorized' })
    mocks.checkPermission.mockResolvedValue(false)
    expect(await (await request('trial-eligibility')).json()).toMatchObject({ error: 'not_authorized' })
  })

  it('finalizes a pending customer id in /private/stripe_billing/overview before building billing context', async () => {
    mocks.queryJsonOne.mockResolvedValue({ customer_id: PENDING_CUSTOMER_ID })

    const response = await stripeBillingApp.request('http://localhost/overview', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ orgId: ORG_ID }),
    })

    expect(response.status).toBe(200)
    expect(mocks.ensureOrgStripeCustomerId).toHaveBeenCalledWith(expect.anything(), ORG_ID, PENDING_CUSTOMER_ID)
    expect(mocks.getInAppBillingContext).toHaveBeenCalledWith(expect.anything(), 'cus_finalized_123')
  })

  it('returns 503 customer_provisioning in /private/stripe_billing/overview when finalization fails', async () => {
    mocks.queryJsonOne.mockResolvedValue({ customer_id: PENDING_CUSTOMER_ID })
    mocks.ensureOrgStripeCustomerId.mockResolvedValue(null)

    const response = await stripeBillingApp.request('http://localhost/overview', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ orgId: ORG_ID }),
    })

    expect(response.status).toBe(503)
    expect(response.headers.get('Retry-After')).toBe('5')
    expect(await response.json()).toMatchObject({ error: 'customer_provisioning' })
    expect(mocks.getInAppBillingContext).not.toHaveBeenCalled()
  })

  it('finalizes a pending customer id in /private/set_org_email before calling Stripe', async () => {
    mocks.queryJsonOne.mockResolvedValue({
      customer_id: PENDING_CUSTOMER_ID,
      management_email: 'old@example.com',
      created_by: 'user-test-123',
      name: 'Example Org',
    })

    const response = await setOrgEmailApp.request('http://localhost/', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ org_id: ORG_ID, email: 'new@example.com' }),
    })

    expect(response.status).toBe(200)
    expect(mocks.ensureOrgStripeCustomerId).toHaveBeenCalledWith(expect.anything(), ORG_ID, PENDING_CUSTOMER_ID)
    expect(mocks.updateCustomerEmail).toHaveBeenCalledWith(expect.anything(), 'cus_finalized_123', 'new@example.com')
    expect(mocks.syncBillingBentoTagsFromStoredStripeInfo).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ customer_id: 'cus_finalized_123' }),
      'cus_finalized_123',
    )
  })

  it('checks org.update_billing before finalizing a pending customer in /private/set_org_email', async () => {
    mocks.queryJsonOne.mockResolvedValue({
      customer_id: PENDING_CUSTOMER_ID,
      management_email: 'old@example.com',
      created_by: 'user-test-123',
      name: 'Example Org',
    })
    mocks.checkPermission.mockResolvedValue(false)

    const response = await setOrgEmailApp.request('http://localhost/', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ org_id: ORG_ID, email: 'new@example.com' }),
    })

    expect(response.status).toBe(401)
    expect(mocks.ensureOrgStripeCustomerId).not.toHaveBeenCalled()
    expect(mocks.updateCustomerEmail).not.toHaveBeenCalled()
  })

  it('does not cache an empty public catalog as a successful lookup', async () => {
    const response = await planPricesApp.request('http://localhost/public')
    expect(response.status).toBe(200)
    expect(await response.json()).toMatchObject({ complete: false, currencies: [], prices: {} })
    expect(response.headers.get('Cache-Control')).toBe('no-store')
  })

  it('keeps an amountless interval retryable and caches a complete catalog', async () => {
    mocks.queryJson.mockResolvedValue([{ stripe_id: 'prod_example' }])
    mocks.getCheckoutPlanPrice.mockResolvedValue({ currency: 'usd', unit_amount: 1400 })
      .mockResolvedValueOnce({ currency: 'usd', unit_amount: null })
    const partial = await planPricesApp.request('http://localhost/public')
    expect(await partial.json()).toMatchObject({ complete: false, prices: { prod_example: { month: {}, year: { usd: 1400 } } } })
    expect(partial.headers.get('Cache-Control')).toBe('no-store')

    mocks.queryJson.mockResolvedValue([{ stripe_id: 'prod_complete' }])
    const full = await planPricesApp.request('http://localhost/public')
    expect(await full.json()).toMatchObject({ complete: true, currencies: ['usd'] })
    expect(full.headers.get('Cache-Control')).toBe('private, max-age=300')
  })

  it('skips Stripe customer retrieval in GET /private/plan_prices when customer_id is pending_', async () => {
    mocks.queryJsonOne.mockResolvedValue({ customer_id: PENDING_CUSTOMER_ID })

    const response = await planPricesApp.request(`http://localhost/?orgId=${ORG_ID}`, {
      method: 'GET',
    })

    expect(response.status).toBe(200)
    expect(mocks.getCustomerBilling).not.toHaveBeenCalled()
    expect(mocks.getStripe).not.toHaveBeenCalled()
  })
})
