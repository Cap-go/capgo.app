import { createHmac } from 'node:crypto'
import { Hono } from 'hono/tiny'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { onError } from '../backend/functions/_backend/utils/on_error.ts'
import { mockPgClient } from './support/reylo-mock-client.ts'

const { pgQueryMock, closeClientMock, getPgClientMock, withRlsContextMock, cloudlogErrMock, sendDiscordAlert500Mock } = vi.hoisted(() => {
  const pgQueryMock = vi.fn()
  const closeClientMock = vi.fn()
  const getPgClientMock = vi.fn()
  const withRlsContextMock = vi.fn()
  const cloudlogErrMock = vi.fn()
  const sendDiscordAlert500Mock = vi.fn().mockResolvedValue(true)
  return { pgQueryMock, closeClientMock, getPgClientMock, withRlsContextMock, cloudlogErrMock, sendDiscordAlert500Mock }
})

vi.mock('../backend/functions/_backend/utils/pg.ts', () => ({
  beginWriteTransaction: vi.fn(),
  checkoutPgClient: vi.fn(),
  closeClient: closeClientMock,
  getPgExecutor: vi.fn(() => ({})),
  getPgClient: getPgClientMock,
  releasePgClient: vi.fn(),
  withPgTransaction: vi.fn(),
}))

vi.mock('../backend/functions/_backend/utils/pg_rls.ts', () => ({
  queryJson: pgQueryMock,
  servicePrincipal: { role: 'service_role' },
  withRlsContext: withRlsContextMock,
}))

vi.mock('../backend/functions/_backend/utils/logging.ts', () => ({
  cloudlog: vi.fn(),
  cloudlogErr: cloudlogErrMock,
  serializeError: (error: unknown) => (error instanceof Error ? { message: error.message, stack: error.stack } : { message: String(error) }),
}))

vi.mock('../backend/functions/_backend/utils/discord.ts', () => ({
  sendDiscordAlert500: sendDiscordAlert500Mock,
}))

const EE_WEBHOOK_SECRET = 'whsec_test_ee_webhook_secret_123'
const US_WEBHOOK_SECRET = 'whsec_test_us_webhook_secret_456'

async function makeWebhookApp(account: 'ee' | 'us') {
  const { createStripeEventApp } = await import('../backend/functions/_backend/triggers/stripe_event.ts')
  const root = new Hono()
  root.onError(onError(account === 'us' ? 'stripe_event_us' : 'stripe_event'))
  root.route('/', createStripeEventApp(account))
  return root
}

function makeSignedHeader(payload: string, secret: string, timestamp = Math.floor(Date.now() / 1000)) {
  return `t=${timestamp},v1=${createHmac('sha256', secret).update(`${timestamp}.${payload}`).digest('hex')}`
}

describe('triggers/stripe_event and triggers/stripe_event_us HTTP middleware & entity routing', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.stubEnv('STRIPE_SECRET_KEY', 'sk_test_ee_dummy')
    vi.stubEnv('STRIPE_WEBHOOK_SECRET', EE_WEBHOOK_SECRET)
    vi.stubEnv('STRIPE_SECRET_KEY_US', 'sk_test_us_dummy')
    vi.stubEnv('STRIPE_WEBHOOK_SECRET_US', US_WEBHOOK_SECRET)
    const wrappedPg = mockPgClient(async (sql, params) => {
      const res = await pgQueryMock(sql, params ? [...params] : [])
      return Array.isArray(res) ? { rows: res } : (res ?? { rows: [] })
    })
    getPgClientMock.mockResolvedValue(wrappedPg)
    withRlsContextMock.mockImplementation(async (_c: unknown, _principal: unknown, fn: (client: unknown) => Promise<unknown>) => {
      return fn(wrappedPg)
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

  it('returns 400 without 500 alerts for tampered payloads, wrong-entity signatures, malformed headers, empty bodies, and expired timestamps', async () => {
    const eeApp = await makeWebhookApp('ee')
    const usApp = await makeWebhookApp('us')
    const payload = JSON.stringify({
      id: 'evt_refund_tamper',
      object: 'event',
      type: 'charge.refunded',
      data: { object: { id: 'ch_1', object: 'charge', customer: 'cus_123' } },
    })

    const assertInvalidSignature = async (res: Response) => {
      expect(res.status).toBe(400)
      const body = await res.json() as { error: string, message: string }
      expect(body.error).toBe('webhook_error_invalid_signature')
      expect(body.message).toBe('Webhook Error: invalid signature')
    }

    // Wrong signature secret (US secret sent to EE endpoint)
    const wrongEntitySig = makeSignedHeader(payload, US_WEBHOOK_SECRET)
    await assertInvalidSignature(await eeApp.fetch(new Request('http://localhost/', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'stripe-signature': wrongEntitySig },
      body: payload,
    })))

    // Wrong signature secret (EE secret sent to US endpoint)
    const eeSigOnUs = makeSignedHeader(payload, EE_WEBHOOK_SECRET)
    await assertInvalidSignature(await usApp.fetch(new Request('http://localhost/', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'stripe-signature': eeSigOnUs },
      body: payload,
    })))

    // Expired timestamp (outside Stripe's 300s replay window)
    const expiredSig = makeSignedHeader(payload, EE_WEBHOOK_SECRET, Math.floor(Date.now() / 1000) - 600)
    await assertInvalidSignature(await eeApp.fetch(new Request('http://localhost/', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'stripe-signature': expiredSig },
      body: payload,
    })))

    // Tampered body after signing
    const validSig = makeSignedHeader(payload, EE_WEBHOOK_SECRET)
    await assertInvalidSignature(await eeApp.fetch(new Request('http://localhost/', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'stripe-signature': validSig },
      body: payload.replace('cus_123', 'cus_999'),
    })))

    // Malformed stripe-signature header
    await assertInvalidSignature(await eeApp.fetch(new Request('http://localhost/', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'stripe-signature': 'not-a-valid-header' },
      body: payload,
    })))

    // Empty body with stripe-signature header
    await assertInvalidSignature(await eeApp.fetch(new Request('http://localhost/', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'stripe-signature': validSig },
      body: '',
    })))

    expect(sendDiscordAlert500Mock).not.toHaveBeenCalled()
    expect(cloudlogErrMock).not.toHaveBeenCalled()
  })

  it('keeps returning 500 for non-signature errors after signature verification passes', async () => {
    const app = await makeWebhookApp('ee')
    const invalidJsonPayload = 'not-json'
    const res = await app.fetch(new Request('http://localhost/', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'stripe-signature': makeSignedHeader(invalidJsonPayload, EE_WEBHOOK_SECRET),
      },
      body: invalidJsonPayload,
    }))

    expect(res.status).toBe(500)
    expect(sendDiscordAlert500Mock).toHaveBeenCalledTimes(1)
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
        management_email: 'billing@example.com',
        created_by: 'user-1',
        name: 'US Customer Org',
        customer_id: 'cus_us_only_1',
        signup_plugin: null,
      }])
      .mockResolvedValueOnce([{
        created_at: '2025-01-01T00:00:00.000Z',
        updated_at: '2025-01-01T00:00:00.000Z',
        subscription_id: null,
        customer_id: 'cus_us_only_1',
        status: 'succeeded',
        product_id: '',
        trial_at: '2025-01-01T00:00:00.000Z',
        price_id: null,
        is_good_plan: null,
        plan_usage: null,
        subscription_anchor_start: '2025-01-01T00:00:00.000Z',
        subscription_anchor_end: '2025-02-01T00:00:00.000Z',
        canceled_at: null,
        mau_exceeded: null,
        storage_exceeded: null,
        bandwidth_exceeded: null,
        id: 1,
        plan_calculated_at: null,
        build_time_exceeded: null,
        upgraded_at: null,
        paid_at: null,
        customer_country: null,
        last_stripe_event_at: null,
        past_due_at: null,
        churn_reason: null,
        is_above_plan: null,
        extra_mau: 0,
        billing_account: 'us',
        billing_address: null,
        billing_currency: null,
        terminal_time_exceeded: null,
        dunning_emails: [],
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
