import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  checkPermission: vi.fn(),
  createBankTransferSubscription: vi.fn(),
  createCheckout: vi.fn(),
  scheduleAffonsoSignup: vi.fn(),
  withRlsContext: vi.fn(),
}))

vi.mock('../supabase/functions/_backend/utils/hono_jwt.ts', () => ({
  middlewareAuth: async (c: { set: (key: string, value: unknown) => void }, next: () => Promise<void>) => {
    c.set('authorization', 'Bearer test-token')
    c.set('auth', {
      userId: 'user-test-123',
      authType: 'jwt',
      apikey: null,
      jwt: 'test-token',
    })
    await next()
  },
}))
vi.mock('../supabase/functions/_backend/utils/rbac.ts', () => ({
  checkPermission: mocks.checkPermission,
}))
vi.mock('../supabase/functions/_backend/utils/pg_rls.ts', async importOriginal => ({
  ...await importOriginal<typeof import('../supabase/functions/_backend/utils/pg_rls.ts')>(),
  withRlsContext: mocks.withRlsContext,
}))
vi.mock('../supabase/functions/_backend/utils/affonso.ts', () => ({
  scheduleAffonsoSignup: mocks.scheduleAffonsoSignup,
}))
vi.mock('../supabase/functions/_backend/utils/stripe.ts', async importOriginal => ({
  ...await importOriginal<typeof import('../supabase/functions/_backend/utils/stripe.ts')>(),
  createCheckout: mocks.createCheckout,
  createBankTransferSubscription: mocks.createBankTransferSubscription,
}))

const { app } = await import('../supabase/functions/_backend/private/stripe_checkout.ts')
const { onError } = await import('../supabase/functions/_backend/utils/on_error.ts')
app.onError(onError('stripe_checkout'))

function postCheckout(body: unknown) {
  return app.request('http://localhost/', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
}

describe('private/stripe_checkout validation', () => {
  beforeEach(() => {
    mocks.checkPermission.mockReset()
    mocks.createBankTransferSubscription.mockReset()
    mocks.createCheckout.mockReset()
    mocks.scheduleAffonsoSignup.mockReset()
    mocks.withRlsContext.mockReset()

    mocks.withRlsContext.mockResolvedValue({ customer_id: 'cus_test_123' })
    mocks.checkPermission.mockResolvedValue(true)
    mocks.createCheckout.mockResolvedValue({ url: 'https://checkout.stripe.test/session' })
    mocks.createBankTransferSubscription.mockResolvedValue({ url: 'https://invoice.stripe.test/inv', bankTransfer: 'invoice' })
  })

  it.each([
    ['missing priceId', { orgId: 'org-test-123', recurrence: 'month' }],
    ['null priceId', { orgId: 'org-test-123', priceId: null, recurrence: 'month' }],
    ['empty priceId', { orgId: 'org-test-123', priceId: '', recurrence: 'month' }],
    ['Stripe price_ id instead of product id', { orgId: 'org-test-123', priceId: 'price_1KkINoGH46eYKnWwwEi97h1B', recurrence: 'month' }],
    ['non-string priceId', { orgId: 'org-test-123', priceId: 12345, recurrence: 'month' }],
    ['malformed product id', { orgId: 'org-test-123', priceId: 'prod_bad),stripe_id_us.eq.x', recurrence: 'month' }],
    ['bank transfer with invalid priceId', { orgId: 'org-test-123', priceId: 'price_123', recurrence: 'year', paymentMethod: 'bank_transfer' }],
  ])('returns 400 invalid_stripe_product_id for %s instead of throwing 500', async (_label, body) => {
    const response = await postCheckout(body)

    expect(response.status).toBe(400)
    expect(await response.json()).toMatchObject({ error: 'invalid_stripe_product_id' })
    expect(mocks.createCheckout).not.toHaveBeenCalled()
    expect(mocks.createBankTransferSubscription).not.toHaveBeenCalled()
    expect(mocks.scheduleAffonsoSignup).not.toHaveBeenCalled()
  })

  it.each([
    ['null body', null],
    ['array body', []],
  ])('returns 400 invalid_json_body for %s', async (_label, body) => {
    const response = await postCheckout(body)

    expect(response.status).toBe(400)
    expect(await response.json()).toMatchObject({ error: 'invalid_json_body' })
    expect(mocks.withRlsContext).not.toHaveBeenCalled()
  })

  it('returns 400 no_org_id_provided when orgId is not a non-empty string', async () => {
    const response = await postCheckout({ orgId: 123, priceId: 'prod_test_plan' })

    expect(response.status).toBe(400)
    expect(await response.json()).toMatchObject({ error: 'no_org_id_provided' })
    expect(mocks.withRlsContext).not.toHaveBeenCalled()
  })

  it('creates card checkout when priceId is a valid Stripe product ID', async () => {
    const response = await postCheckout({
      orgId: 'org-test-123',
      priceId: 'prod_test_plan',
      recurrence: 'month',
      successUrl: 'https://console.capgo.app/settings/organization/plans?success=1',
      cancelUrl: 'https://console.capgo.app/settings/organization/plans?cancel=1',
    })

    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ url: 'https://checkout.stripe.test/session' })
    expect(mocks.createCheckout).toHaveBeenCalledWith(
      expect.anything(),
      'cus_test_123',
      'month',
      'prod_test_plan',
      'https://console.capgo.app/settings/organization/plans?success=1',
      'https://console.capgo.app/settings/organization/plans?cancel=1',
      expect.objectContaining({ embedded: false, standardPrice: false }),
    )
  })

  it('creates bank transfer subscription when priceId is a valid Stripe product ID', async () => {
    const response = await postCheckout({
      orgId: 'org-test-123',
      priceId: 'prod_test_plan',
      recurrence: 'year',
      paymentMethod: 'bank_transfer',
    })

    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ url: 'https://invoice.stripe.test/inv', bankTransfer: 'invoice' })
    expect(mocks.createBankTransferSubscription).toHaveBeenCalledWith(
      expect.anything(),
      'cus_test_123',
      'prod_test_plan',
      expect.objectContaining({ embedded: false, standardPrice: false }),
    )
  })
})
