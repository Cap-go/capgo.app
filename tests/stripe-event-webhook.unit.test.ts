import { Hono } from 'hono/tiny'
import Stripe from 'stripe'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { onError } from '../supabase/functions/_backend/utils/on_error.ts'

const { pgQueryMock, closeClientMock, getPgClientMock, withRlsContextMock } = vi.hoisted(() => {
  const pgQueryMock = vi.fn()
  const closeClientMock = vi.fn()
  const getPgClientMock = vi.fn()
  const withRlsContextMock = vi.fn()
  return { pgQueryMock, closeClientMock, getPgClientMock, withRlsContextMock }
})

vi.mock('../supabase/functions/_backend/utils/pg.ts', () => ({
  beginWriteTransaction: vi.fn(),
  checkoutPgClient: vi.fn(),
  closeClient: closeClientMock,
  getDrizzleClient: vi.fn(() => ({})),
  getPgClient: getPgClientMock,
  releasePgClient: vi.fn(),
  withPgTransaction: vi.fn(),
}))

vi.mock('../supabase/functions/_backend/utils/pg_rls.ts', () => ({
  queryJson: pgQueryMock,
  servicePrincipal: { role: 'service_role' },
  withRlsContext: withRlsContextMock,
}))

vi.mock('../supabase/functions/_backend/utils/logging.ts', () => ({
  cloudlog: vi.fn(),
  cloudlogErr: vi.fn(),
  serializeError: (error: unknown) => (error instanceof Error ? { message: error.message, stack: error.stack } : { message: String(error) }),
}))

const EE_WEBHOOK_SECRET = 'whsec_test_ee_webhook_secret_123'
const US_WEBHOOK_SECRET = 'whsec_test_us_webhook_secret_456'

async function makeWebhookApp(account: 'ee' | 'us') {
  const { createStripeEventApp } = await import('../supabase/functions/_backend/triggers/stripe_event.ts')
  const root = new Hono()
  root.onError(onError(account === 'us' ? 'stripe_event_us' : 'stripe_event'))
  root.route('/', createStripeEventApp(account))
  return root
}

function makeSignedHeader(payload: string, secret: string, timestamp?: number) {
  return Stripe.webhooks.generateTestHeaderString({
    payload,
    secret,
    timestamp,
  })
}

describe('triggers/stripe_event and triggers/stripe_event_us HTTP middleware & entity routing', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.stubEnv('STRIPE_SECRET_KEY', 'sk_test_ee_dummy')
    vi.stubEnv('STRIPE_WEBHOOK_SECRET', EE_WEBHOOK_SECRET)
    vi.stubEnv('STRIPE_SECRET_KEY_US', 'sk_test_us_dummy')
    vi.stubEnv('STRIPE_WEBHOOK_SECRET_US', US_WEBHOOK_SECRET)
    getPgClientMock.mockResolvedValue({ query: pgQueryMock })
    withRlsContextMock.mockImplementation(async (_c: unknown, _principal: unknown, fn: (client: unknown) => Promise<unknown>) => {
      return fn({ query: pgQueryMock })
    })
  })

  afterEach(() => {
    vi.unstubAllEnvs()
    vi.clearAllMocks()
  })

  it('rejects requests when the webhook secret is missing for the billing account', async () => {
    vi.stubEnv('STRIPE_WEBHOOK_SECRET_US', '')
    const app = await makeWebhookApp('us')
    const res = await app.fetch(new Request('http://localhost/', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'stripe-signature': 't=123,v1=abc' },
      body: '{}',
    }))

    expect(res.status).toBe(400)
    expect((await res.json() as { error: string }).error).toBe('webhook_error_no_secret')
  })

  it('rejects requests without a stripe-signature header', async () => {
    const app = await makeWebhookApp('ee')
    const res = await app.fetch(new Request('http://localhost/', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{}',
    }))

    expect(res.status).toBe(400)
    expect((await res.json() as { error: string }).error).toBe('webhook_error_no_signature')
  })

  it('rejects tampered payloads, wrong-entity signatures, and expired timestamps', async () => {
    const app = await makeWebhookApp('ee')
    const payload = JSON.stringify({
      id: 'evt_refund_tamper',
      object: 'event',
      type: 'charge.refunded',
      data: { object: { id: 'ch_1', object: 'charge', customer: 'cus_123' } },
    })

    // Wrong signature secret (US secret sent to EE endpoint)
    const wrongEntitySig = makeSignedHeader(payload, US_WEBHOOK_SECRET)
    const wrongEntityRes = await app.fetch(new Request('http://localhost/', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'stripe-signature': wrongEntitySig },
      body: payload,
    }))
    expect(wrongEntityRes.status).toBeGreaterThanOrEqual(400)

    // Expired timestamp (outside Stripe's 300s replay window)
    const expiredSig = makeSignedHeader(payload, EE_WEBHOOK_SECRET, Math.floor(Date.now() / 1000) - 600)
    const expiredRes = await app.fetch(new Request('http://localhost/', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'stripe-signature': expiredSig },
      body: payload,
    }))
    expect(expiredRes.status).toBeGreaterThanOrEqual(400)

    // Tampered body after signing
    const validSig = makeSignedHeader(payload, EE_WEBHOOK_SECRET)
    const tamperedRes = await app.fetch(new Request('http://localhost/', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'stripe-signature': validSig },
      body: payload.replace('cus_123', 'cus_999'),
    }))
    expect(tamperedRes.status).toBeGreaterThanOrEqual(400)
  })

  it('accepts validly signed charge.refunded on EE and US endpoints even without a customer', async () => {
    const payload = JSON.stringify({
      id: 'evt_refund_ok',
      object: 'event',
      type: 'charge.refunded',
      data: { object: { id: 'ch_refund_1', object: 'charge', customer: null } },
    })

    const eeApp = await makeWebhookApp('ee')
    const eeRes = await eeApp.fetch(new Request('http://localhost/', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'stripe-signature': makeSignedHeader(payload, EE_WEBHOOK_SECRET),
      },
      body: payload,
    }))
    expect(eeRes.status).toBe(200)
    expect(await eeRes.json()).toEqual({ status: 'ok' })

    const usApp = await makeWebhookApp('us')
    const usRes = await usApp.fetch(new Request('http://localhost/', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'stripe-signature': makeSignedHeader(payload, US_WEBHOOK_SECRET),
      },
      body: payload,
    }))
    expect(usRes.status).toBe(200)
    expect(await usRes.json()).toEqual({ status: 'ok' })
  })

  it('rejects non-refund events whose extracted customer_id is empty', async () => {
    const app = await makeWebhookApp('ee')
    const payload = JSON.stringify({
      id: 'evt_no_customer',
      object: 'event',
      type: 'payment_intent.succeeded',
      data: { object: { id: 'pi_1', object: 'payment_intent', customer: null } },
    })

    const res = await app.fetch(new Request('http://localhost/', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'stripe-signature': makeSignedHeader(payload, EE_WEBHOOK_SECRET),
      },
      body: payload,
    }))
    expect(res.status).toBe(400)
    expect((await res.json() as { error: string }).error).toBe('webhook_error_no_customer')
  })

  it('rejects cross-entity webhooks when customer billing_account mismatches the endpoint account', async () => {
    // Org exists and belongs to US billing account, while webhook arrives on EE endpoint.
    pgQueryMock
      .mockResolvedValueOnce([{
        id: 'org-us-1',
        name: 'US Customer Org',
        management_email: 'billing@example.com',
        created_by: 'user-1',
        customer_id: 'cus_us_only_1',
      }])
      .mockResolvedValueOnce([{
        customer_id: 'cus_us_only_1',
        billing_account: 'us',
        status: 'succeeded',
      }])

    const eeApp = await makeWebhookApp('ee')
    const payload = JSON.stringify({
      id: 'evt_cross_entity',
      object: 'event',
      type: 'payment_intent.succeeded',
      data: { object: { id: 'pi_cross', object: 'payment_intent', customer: 'cus_us_only_1' } },
    })

    const res = await eeApp.fetch(new Request('http://localhost/', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'stripe-signature': makeSignedHeader(payload, EE_WEBHOOK_SECRET),
      },
      body: payload,
    }))
    expect(res.status).toBe(400)
    expect((await res.json() as { error: string }).error).toBe('webhook_billing_account_mismatch')
  })
})
