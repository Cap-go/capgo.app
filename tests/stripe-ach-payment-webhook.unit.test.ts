import { describe, expect, it, vi } from 'vitest'
import { stripeEventTestUtils } from '../supabase/functions/_backend/triggers/stripe_event.ts'
import { extractDataEvent } from '../supabase/functions/_backend/utils/stripe_event.ts'
import { subscriptionInvoicePaymentStateFromInvoice } from '../supabase/functions/_backend/utils/stripe.ts'
import { mockPgClient } from './support/reylo-mock-client.ts'

const mocks = vi.hoisted(() => ({
  getPgClient: vi.fn(),
  retrieveInvoice: vi.fn(),
}))

vi.mock('../supabase/functions/_backend/utils/pg.ts', async importOriginal => ({
  ...await importOriginal<typeof import('../supabase/functions/_backend/utils/pg.ts')>(),
  getPgClient: mocks.getPgClient,
  checkoutPgClient: (pg: unknown) => pg,
  beginWriteTransaction: vi.fn(),
  releasePgClient: vi.fn(),
  closeClient: vi.fn(),
}))
vi.mock('../supabase/functions/_backend/utils/stripe.ts', async importOriginal => ({
  ...await importOriginal<typeof import('../supabase/functions/_backend/utils/stripe.ts')>(),
  getStripe: () => ({ invoices: { retrieve: mocks.retrieveInvoice } }),
}))
vi.mock('../supabase/functions/_backend/utils/supabase.ts', async importOriginal => ({
  ...await importOriginal<typeof import('../supabase/functions/_backend/utils/supabase.ts')>(),
  customerToSegmentOrg: vi.fn(),
}))
vi.mock('../supabase/functions/_backend/utils/tracking.ts', () => ({ sendEventToTracking: vi.fn() }))
vi.mock('../supabase/functions/_backend/utils/posthog.ts', () => ({ groupIdentifyPosthog: vi.fn() }))

const mockContext = {
  get: (key: string) => key === 'requestId' ? 'test-request-id' : undefined,
  req: { header: () => undefined },
} as any

const { decideInvoicePayment, isCancellationGraceEligible, resolveActiveSubscriptionStatus } = stripeEventTestUtils

function makeSubscriptionEvent(
  type: 'customer.subscription.created' | 'customer.subscription.updated' | 'customer.subscription.deleted',
  subscription: Record<string, unknown> = {},
) {
  return {
    created: 1_711_925_200,
    type,
    data: {
      object: {
        id: 'sub_ach',
        customer: 'cus_ach',
        status: 'active',
        items: {
          data: [{
            current_period_end: 1_714_517_200,
            current_period_start: 1_711_925_200,
            plan: { id: 'price_ach_monthly', interval: 'month', product: 'prod_ach', usage_type: 'licensed' },
          }],
        },
        ...subscription,
      },
    },
  } as any
}

function makeInvoiceEvent(type: 'invoice.paid' | 'invoice.payment_succeeded', invoice: Record<string, unknown> = {}) {
  return {
    created: 1_712_184_400,
    type,
    data: {
      object: {
        id: 'in_ach',
        object: 'invoice',
        customer: 'cus_ach',
        status: 'paid',
        parent: { type: 'subscription_details', subscription_details: { subscription: 'sub_ach' } },
        ...invoice,
      },
    },
  } as any
}

describe('ACH subscription event extraction', () => {
  it.concurrent.each(['unpaid', 'incomplete_expired', 'canceled'])('maps a %s subscription to canceled', (status) => {
    const { data } = extractDataEvent(mockContext, makeSubscriptionEvent('customer.subscription.updated', { status }))
    expect(data.status).toBe('canceled')
  })

  it.concurrent('keeps an active subscription as a created or updated event, not as a payment', () => {
    expect(extractDataEvent(mockContext, makeSubscriptionEvent('customer.subscription.created')).data.status).toBe('created')
    expect(extractDataEvent(mockContext, makeSubscriptionEvent('customer.subscription.updated')).data.status).toBe('updated')
  })

  it.concurrent('maps payment_intent.payment_failed to a failed billing event', () => {
    const { data } = extractDataEvent(mockContext, {
      created: 1_712_184_400,
      type: 'payment_intent.payment_failed',
      data: { object: { id: 'pi_failed', customer: 'cus_ach', object: 'payment_intent' } },
    } as any)
    expect(data.customer_id).toBe('cus_ach')
    expect(data.status).toBe('failed')
  })

  it.concurrent.each(['invoice.paid', 'invoice.payment_succeeded'] as const)('reads the customer and subscription of a paid %s', (type) => {
    const { data } = extractDataEvent(mockContext, makeInvoiceEvent(type))
    expect(data.customer_id).toBe('cus_ach')
    expect(data.subscription_id).toBe('sub_ach')
    expect(data.status).toBe('succeeded')
    // Plan fields stay owned by subscription events.
    expect(data.price_id).toBeUndefined()
    expect(data.product_id).toBeUndefined()
  })

  it.concurrent('does not treat an unpaid or one-off invoice as a subscription payment', () => {
    expect(extractDataEvent(mockContext, makeInvoiceEvent('invoice.paid', { status: 'open' })).data.status).toBe('updated')
    expect(extractDataEvent(mockContext, makeInvoiceEvent('invoice.paid', { parent: null })).data.subscription_id).toBeUndefined()
  })
})

describe('active subscription status gating', () => {
  const unpaid = { status: null, subscription_id: null }

  it.concurrent('does not grant paid status while the first payment is processing', () => {
    expect(resolveActiveSubscriptionStatus('created', unpaid, 'sub_ach', 'unpaid')).toBe('created')
    expect(resolveActiveSubscriptionStatus('updated', { status: 'created', subscription_id: 'sub_ach' }, 'sub_ach', 'unpaid')).toBe('updated')
  })

  it.concurrent('grants paid status once the payment is confirmed', () => {
    expect(resolveActiveSubscriptionStatus('created', unpaid, 'sub_ach', 'paid')).toBe('succeeded')
    expect(resolveActiveSubscriptionStatus('updated', { status: 'created', subscription_id: 'sub_ach' }, 'sub_ach', 'paid')).toBe('succeeded')
  })

  it.concurrent('keeps an already paid subscription paid, including legacy rows', () => {
    expect(resolveActiveSubscriptionStatus('updated', { status: 'succeeded', subscription_id: 'sub_ach' }, 'sub_ach', 'unpaid')).toBe('succeeded')
  })

  it.concurrent('requires a payment for a new subscription of a paying org', () => {
    expect(resolveActiveSubscriptionStatus('created', { status: 'succeeded', subscription_id: 'sub_old' }, 'sub_ach', 'unpaid')).toBe('created')
  })

  it.concurrent('keeps a failed payment visible until a payment succeeds', () => {
    expect(resolveActiveSubscriptionStatus('updated', { status: 'failed', subscription_id: 'sub_ach' }, 'sub_ach', 'unpaid')).toBe('failed')
    expect(resolveActiveSubscriptionStatus('updated', { status: 'failed', subscription_id: 'sub_ach' }, 'sub_ach', 'paid')).toBe('succeeded')
  })

  it.concurrent('treats renewal invoices with a processing PaymentIntent as paid for access', () => {
    expect(subscriptionInvoicePaymentStateFromInvoice({ status: 'open', billing_reason: 'subscription_cycle' }, 'processing')).toBe('paid')
  })

  it.concurrent('does not treat the first subscription invoice as paid while processing', () => {
    expect(subscriptionInvoicePaymentStateFromInvoice({ status: 'open', billing_reason: 'subscription_create' }, 'processing')).toBe('first_invoice_unpaid')
  })

  it.concurrent('keeps the past_due grace period for renewals only', () => {
    expect(resolveActiveSubscriptionStatus('past_due', { status: 'succeeded', subscription_id: 'sub_ach' }, 'sub_ach', 'unpaid')).toBe('past_due')
    expect(resolveActiveSubscriptionStatus('past_due', { status: 'failed', subscription_id: 'sub_ach' }, 'sub_ach', 'unpaid')).toBe('past_due')
    // A returned first ACH debit leaves the subscription past_due: no access.
    expect(resolveActiveSubscriptionStatus('past_due', { status: 'created', subscription_id: 'sub_ach' }, 'sub_ach', 'first_invoice_unpaid')).toBe('failed')
  })
})

describe('invoice payment confirmation under the row lock', () => {
  const eventAt = '2026-04-04T00:00:00.000Z'
  const before = '2026-04-03T00:00:00.000Z'
  const after = '2026-04-05T00:00:00.000Z'

  it.concurrent('marks the stored subscription paid', () => {
    expect(decideInvoicePayment({ status: 'created', subscription_id: 'sub_ach', last_stripe_event_at: before }, 'sub_ach', eventAt)).toBe('apply')
  })

  it.concurrent('applies a confirmation that a newer subscription event overtook', () => {
    expect(decideInvoicePayment({ status: 'updated', subscription_id: 'sub_ach', last_stripe_event_at: after }, 'sub_ach', eventAt)).toBe('apply')
  })

  it.concurrent('ignores invoices of another subscription', () => {
    expect(decideInvoicePayment({ status: 'created', subscription_id: 'sub_new', last_stripe_event_at: before }, 'sub_ach', eventAt)).toBe('skip')
    expect(decideInvoicePayment({ status: 'created', subscription_id: null, last_stripe_event_at: before }, 'sub_ach', eventAt)).toBe('skip')
  })

  it.concurrent('never restores a canceled subscription', () => {
    expect(decideInvoicePayment({ status: 'canceled', subscription_id: 'sub_ach', last_stripe_event_at: before }, 'sub_ach', eventAt)).toBe('skip')
    expect(decideInvoicePayment({ status: 'deleted', subscription_id: 'sub_ach', last_stripe_event_at: before }, 'sub_ach', eventAt)).toBe('skip')
  })

  it.concurrent('lets a newer failed payment win over an older confirmation', () => {
    expect(decideInvoicePayment({ status: 'failed', subscription_id: 'sub_ach', last_stripe_event_at: after }, 'sub_ach', eventAt)).toBe('skip')
    // A retry that succeeded after the failure restores access.
    expect(decideInvoicePayment({ status: 'failed', subscription_id: 'sub_ach', last_stripe_event_at: before }, 'sub_ach', eventAt)).toBe('apply')
  })

  it.concurrent('leaves paid rows alone, without backfilling legacy paid_at', () => {
    expect(decideInvoicePayment({ status: 'succeeded', subscription_id: 'sub_ach', last_stripe_event_at: before }, 'sub_ach', eventAt)).toBe('skip')
  })
})

describe('cancellation grace period', () => {
  const paid = { status: 'succeeded' as const }

  it.concurrent('keeps paid access to period end after a requested cancellation', () => {
    const event = makeSubscriptionEvent('customer.subscription.deleted', { status: 'canceled', cancellation_details: { reason: 'cancellation_requested' } })
    expect(isCancellationGraceEligible(event, paid)).toBe(true)
  })

  it.concurrent.each(['unpaid', 'incomplete_expired'])('gives no grace to a %s subscription', (status) => {
    expect(isCancellationGraceEligible(makeSubscriptionEvent('customer.subscription.updated', { status }), paid)).toBe(false)
  })

  it.concurrent('gives no grace when Stripe canceled after a failed payment', () => {
    const event = makeSubscriptionEvent('customer.subscription.deleted', { status: 'canceled', cancellation_details: { reason: 'payment_failed' } })
    expect(isCancellationGraceEligible(event, paid)).toBe(false)
  })

  it.concurrent.each(['created', 'updated', 'failed'] as const)('gives no grace to a %s org that never had a confirmed payment', (status) => {
    const event = makeSubscriptionEvent('customer.subscription.deleted', { status: 'canceled' })
    expect(isCancellationGraceEligible(event, { status })).toBe(false)
  })
})

describe('cancellation webhook writes', () => {
  async function cancel(
    latestInvoice: unknown,
    options: {
      type?: 'customer.subscription.deleted' | 'customer.subscription.updated'
      reason?: string
      metadata?: Record<string, string>
      storedEnd?: string | null
      periodEndInPast?: boolean
    } = {},
  ) {
    const event = makeSubscriptionEvent(options.type ?? 'customer.subscription.deleted', {
      status: 'canceled',
      cancellation_details: { reason: options.reason ?? 'cancellation_requested' },
      latest_invoice: latestInvoice,
      metadata: options.metadata ?? {},
    })
    event.id = 'evt_test_1'
    const item = event.data.object.items.data[0]
    item.current_period_start = Math.floor(Date.now() / 1000)
    item.current_period_end = options.periodEndInPast
      ? item.current_period_start - 86400
      : item.current_period_start + 365 * 86400
    const customer = {
      last_stripe_event_at: null,
      past_due_at: null,
      status: 'succeeded',
      paid_at: null,
      subscription_anchor_end: options.storedEnd === undefined ? '2000-01-01T00:00:00.000Z' : options.storedEnd,
      subscription_id: 'sub_ach',
    }
    const update: Record<string, unknown> = {}
    mocks.getPgClient.mockResolvedValue(mockPgClient((sql, values) => {
      if (sql.includes('FOR UPDATE'))
        return { rows: [customer] }
      if (sql.startsWith('INSERT INTO public.processed_stripe_events'))
        return { rows: [{ ok: 1 }] }
      if (sql.startsWith('UPDATE public.stripe_info')) {
        for (const [, name, index] of sql.matchAll(/"([^"]+)" = \$(\d+)/g))
          update[name] = values?.[Number(index) - 1]
        return { rowCount: 1 }
      }
      return { rows: [] }
    }))
    mocks.retrieveInvoice.mockClear()
    const stripeData = extractDataEvent(mockContext, event)
    await stripeEventTestUtils.handleCanceledSubscriptionStripeEvent(
      mockContext, event, stripeData, { id: 'org_test_1' } as any,
      { ...customer, product_id: 'prod_stored', price_id: 'price_stored', extra_mau: 10 } as any,
    )
    return { update, item }
  }

  it.each(['open', 'draft', 'void', 'uncollectible', null, undefined])('does not advance either anchor for invoice %s', async (status) => {
    const { update } = await cancel(status ? { id: 'in_test_1', status } : status)
    expect(update.status).toBe('deleted')
    expect(update).not.toHaveProperty('subscription_anchor_start')
    expect(update).not.toHaveProperty('subscription_anchor_end')
    expect(mocks.retrieveInvoice).not.toHaveBeenCalled()
  })

  it('keeps a paid cancellation through the live cycle without refetching the invoice', async () => {
    const { update, item } = await cancel({ id: 'in_test_1', status: 'paid' })
    expect(update).toMatchObject({
      status: 'succeeded',
      subscription_anchor_start: new Date(item.current_period_start * 1000).toISOString(),
      subscription_anchor_end: new Date(item.current_period_end * 1000).toISOString(),
    })
    expect(mocks.retrieveInvoice).not.toHaveBeenCalled()
  })

  it.each(['payment_failed', 'payment_disputed'])('rejects %s without looking up an invoice', async (reason) => {
    const { update } = await cancel('in_test_1', { reason })
    expect(update.status).toBe('deleted')
    expect(update).not.toHaveProperty('subscription_anchor_end')
    expect(mocks.retrieveInvoice).not.toHaveBeenCalled()
  })

  it.each([
    ['open', 'canceled'],
    ['paid', 'succeeded'],
  ])('checks an updated subscription with a %s invoice by ID once', async (status, expected) => {
    mocks.retrieveInvoice.mockResolvedValueOnce({ id: 'in_test_1', status, billing_reason: 'subscription_cycle' })
    const { update } = await cancel('in_test_1', { type: 'customer.subscription.updated' })
    expect(update.status).toBe(expected)
    expect(mocks.retrieveInvoice).toHaveBeenCalledTimes(1)
    expect(mocks.retrieveInvoice.mock.calls[0][0]).toBe('in_test_1')
  })

  it('skips invoice lookup when an ordinary subscription cycle has already ended', async () => {
    mocks.retrieveInvoice.mockRejectedValueOnce(new Error('invoice unavailable'))
    try {
      const { update } = await cancel('in_test_1', { periodEndInPast: true })
      expect(update.status).toBe('deleted')
      expect(update).not.toHaveProperty('subscription_anchor_start')
      expect(update).not.toHaveProperty('subscription_anchor_end')
      expect(mocks.retrieveInvoice).not.toHaveBeenCalled()
    }
    finally {
      mocks.retrieveInvoice.mockReset()
    }
  })

  it('propagates invoice lookup errors for webhook retry', async () => {
    mocks.retrieveInvoice.mockRejectedValueOnce(new Error('invoice unavailable'))
    await expect(cancel('in_test_1')).rejects.toThrow('invoice unavailable')
    expect(mocks.retrieveInvoice).toHaveBeenCalledTimes(1)
  })

  it('accepts a zero-amount trial invoice marked paid', async () => {
    const { update } = await cancel(
      { id: 'in_test_1', status: 'paid', amount_paid: 0, billing_reason: 'subscription_create' },
      { metadata: { capgo_trial_plan: 'true' } },
    )
    expect(update.status).toBe('succeeded')
    expect(mocks.retrieveInvoice).not.toHaveBeenCalled()
  })

  it('checks a trial cancellation invoice by ID only once', async () => {
    mocks.retrieveInvoice.mockResolvedValueOnce({ id: 'in_test_1', status: 'open', billing_reason: 'subscription_create' })
    const { update } = await cancel('in_test_1', { type: 'customer.subscription.updated', metadata: { capgo_trial_plan: 'true' } })
    expect(update.status).toBe('canceled')
    expect(update).not.toHaveProperty('subscription_anchor_end')
    expect(mocks.retrieveInvoice).toHaveBeenCalledTimes(1)
  })

  it.each([
    ['2999-01-01T00:00:00.000Z', 'succeeded'],
    ['2000-01-01T00:00:00.000Z', 'deleted'],
    [null, 'deleted'],
  ])('keeps an unpaid bank-transfer upgrade on the stored plan through %s', async (storedEnd, status) => {
    mocks.retrieveInvoice.mockResolvedValueOnce({ id: 'in_test_1', status: 'open' })
    const { update } = await cancel('in_test_1', { metadata: { capgo_bank_transfer: '1' }, storedEnd })
    expect(update).toMatchObject({ status, product_id: 'prod_stored', price_id: 'price_stored', extra_mau: 10 })
    expect(update).not.toHaveProperty('subscription_anchor_start')
    expect(update).not.toHaveProperty('subscription_anchor_end')
    expect(mocks.retrieveInvoice).toHaveBeenCalledTimes(1)
  })
})
