import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  checkPermission: vi.fn(),
  createPortal: vi.fn(),
  ensureOrgStripeCustomerId: vi.fn(),
  withRlsContext: vi.fn(),
}))

vi.mock('../supabase/functions/_backend/utils/hono_jwt.ts', () => ({
  middlewareAuth: async (c: { set: (key: string, value: unknown) => void }, next: () => Promise<void>) => {
    c.set('authorization', 'Bearer test-jwt')
    c.set('auth', { userId: 'user-test-123' })
    await next()
  },
}))

vi.mock('../supabase/functions/_backend/utils/pg_rls.ts', () => ({
  authPrincipal: vi.fn(() => ({ kind: 'auth' })),
  queryJsonOne: vi.fn(),
  withRlsContext: mocks.withRlsContext,
}))

vi.mock('../supabase/functions/_backend/utils/rbac.ts', () => ({
  checkPermission: mocks.checkPermission,
}))

vi.mock('../supabase/functions/_backend/utils/stripe.ts', () => ({
  createPortal: mocks.createPortal,
}))

vi.mock('../supabase/functions/_backend/utils/stripe_org.ts', () => ({
  ensureOrgStripeCustomerId: mocks.ensureOrgStripeCustomerId,
}))

const { app } = await import('../supabase/functions/_backend/private/stripe_portal.ts')
const { onError } = await import('../supabase/functions/_backend/utils/on_error.ts')
app.onError(onError('stripe_portal'))

const ORG_ID = '00000000-0000-4000-8000-000000000001'
const PENDING_CUSTOMER_ID = `pending_${ORG_ID}`
const CALLBACK_URL = 'https://console.capgo.app/settings/organization/plans'

function postPortal(body: unknown) {
  return app.request('http://localhost/', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
}

describe('private/stripe_portal', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.withRlsContext.mockResolvedValue({ customer_id: 'cus_test_123' })
    mocks.checkPermission.mockResolvedValue(true)
    mocks.ensureOrgStripeCustomerId.mockImplementation(async (_c: unknown, _orgId: string, customerId: string | null) => customerId)
    mocks.createPortal.mockResolvedValue({ url: 'https://billing.stripe.test/session' })
  })

  it('finalizes a pending_ customer id before calling createPortal', async () => {
    mocks.withRlsContext.mockResolvedValue({ customer_id: PENDING_CUSTOMER_ID })
    mocks.ensureOrgStripeCustomerId.mockResolvedValue('cus_finalized_123')

    const response = await postPortal({ orgId: ORG_ID, callbackUrl: CALLBACK_URL })

    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ url: 'https://billing.stripe.test/session' })
    expect(mocks.ensureOrgStripeCustomerId).toHaveBeenCalledWith(expect.anything(), ORG_ID, PENDING_CUSTOMER_ID)
    expect(mocks.createPortal).toHaveBeenCalledWith(expect.anything(), 'cus_finalized_123', CALLBACK_URL, undefined)
  })

  it('returns 503 customer_provisioning instead of passing pending_ to Stripe when finalization fails', async () => {
    mocks.withRlsContext.mockResolvedValue({ customer_id: PENDING_CUSTOMER_ID })
    mocks.ensureOrgStripeCustomerId.mockResolvedValue(null)

    const response = await postPortal({ orgId: ORG_ID, callbackUrl: CALLBACK_URL })

    expect(response.status).toBe(503)
    expect(response.headers.get('Retry-After')).toBe('5')
    expect(await response.json()).toMatchObject({ error: 'customer_provisioning' })
    expect(mocks.createPortal).not.toHaveBeenCalled()
  })

  it('checks org.update_billing permission before finalizing a pending customer id', async () => {
    mocks.withRlsContext.mockResolvedValue({ customer_id: PENDING_CUSTOMER_ID })
    mocks.checkPermission.mockResolvedValue(false)

    const response = await postPortal({ orgId: ORG_ID, callbackUrl: CALLBACK_URL })

    expect(response.status).toBe(400)
    expect(await response.json()).toMatchObject({ error: 'not_authorize' })
    expect(mocks.ensureOrgStripeCustomerId).not.toHaveBeenCalled()
    expect(mocks.createPortal).not.toHaveBeenCalled()
  })

  it('returns 400 no_customer when the org has no customer_id', async () => {
    mocks.withRlsContext.mockResolvedValue({ customer_id: null })

    const response = await postPortal({ orgId: ORG_ID, callbackUrl: CALLBACK_URL })

    expect(response.status).toBe(400)
    expect(await response.json()).toMatchObject({ error: 'no_customer' })
    expect(mocks.ensureOrgStripeCustomerId).not.toHaveBeenCalled()
    expect(mocks.createPortal).not.toHaveBeenCalled()
  })

  it('forwards cancel_subscription flow and ignores unsupported flow values', async () => {
    const cancelRes = await postPortal({ orgId: ORG_ID, callbackUrl: CALLBACK_URL, flow: 'cancel_subscription' })
    expect(cancelRes.status).toBe(200)
    expect(mocks.createPortal).toHaveBeenLastCalledWith(expect.anything(), 'cus_test_123', CALLBACK_URL, 'cancel_subscription')

    const otherRes = await postPortal({ orgId: ORG_ID, callbackUrl: CALLBACK_URL, flow: 'unknown_flow' })
    expect(otherRes.status).toBe(200)
    expect(mocks.createPortal).toHaveBeenLastCalledWith(expect.anything(), 'cus_test_123', CALLBACK_URL, undefined)
  })

  it.each([
    ['null body', null, 'invalid_json_body'],
    ['array body', [], 'invalid_json_body'],
    ['missing orgId', { callbackUrl: CALLBACK_URL }, 'no_org_id_provided'],
    ['non-string orgId', { orgId: 123, callbackUrl: CALLBACK_URL }, 'no_org_id_provided'],
    ['missing callbackUrl', { orgId: ORG_ID }, 'invalid_redirect_url'],
    ['blank callbackUrl', { orgId: ORG_ID, callbackUrl: '   ' }, 'invalid_redirect_url'],
  ])('returns 400 %s without calling DB or Stripe', async (_label, body, expectedError) => {
    const response = await postPortal(body)

    expect(response.status).toBe(400)
    expect(await response.json()).toMatchObject({ error: expectedError })
    expect(mocks.withRlsContext).not.toHaveBeenCalled()
    expect(mocks.ensureOrgStripeCustomerId).not.toHaveBeenCalled()
    expect(mocks.createPortal).not.toHaveBeenCalled()
  })
})
