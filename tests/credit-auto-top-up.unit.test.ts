import type Stripe from 'stripe'
import { describe, expect, it, vi } from 'vitest'
import { extractDataEvent } from '../backend/functions/_backend/utils/stripe_event.ts'
import {
  AUTO_TOP_UP_KIND,
  handleAutoTopUpInvoicePaid,
  normalizeAutoTopUpMonthlyLimit,
  payAutoTopUpInvoice,
  shouldAttemptAutoTopUp,
} from '../backend/functions/_backend/utils/credit_auto_top_up.ts'
import { mockPgClient } from './support/reylo-mock-client.ts'

const {
  queryMock,
  withRlsContextMock,
  withRlsContextExitMock,
  getStripeMock,
  getOneTimePriceIdMock,
  getBillingAccountForCustomerSpy,
} = vi.hoisted(() => ({
  queryMock: vi.fn(),
  withRlsContextMock: vi.fn(),
  withRlsContextExitMock: vi.fn(),
  getStripeMock: vi.fn(),
  getOneTimePriceIdMock: vi.fn(),
  getBillingAccountForCustomerSpy: vi.fn(),
}))

vi.mock('../backend/functions/_backend/utils/pg_rls.ts', async importOriginal => ({
  ...await importOriginal<typeof import('../backend/functions/_backend/utils/pg_rls.ts')>(),
  withRlsContext: async (c: unknown, principal: unknown, run: (client: unknown) => Promise<unknown>) => {
    expect(principal).toEqual({ kind: 'service' })
    withRlsContextMock(c, principal)
    try {
      return await run(mockPgClient(queryMock))
    }
    finally {
      withRlsContextExitMock(c, principal)
    }
  },
}))

vi.mock('../backend/functions/_backend/utils/stripe.ts', async (importOriginal) => {
  const original = await importOriginal<typeof import('../backend/functions/_backend/utils/stripe.ts')>()
  return {
    ...original,
    getStripe: (...args: Parameters<typeof original.getStripe>) => getStripeMock(...args),
    getOneTimePriceId: (...args: Parameters<typeof original.getOneTimePriceId>) => getOneTimePriceIdMock(...args),
    getBillingAccountForCustomer: (...args: Parameters<typeof original.getBillingAccountForCustomer>) => {
      getBillingAccountForCustomerSpy(...args)
      return original.getBillingAccountForCustomer(...args)
    },
  }
})

describe('credit auto top-up decision', () => {
  const base = { enabled: true, availableCredits: 0, threshold: 10, lastAttemptAt: null as string | null }
  const now = Date.parse('2026-08-24T12:00:00.000Z')
  it.concurrent.each([
    ['does not attempt when disabled', { enabled: false }, false],
    ['does not attempt when available credits are at the threshold', { availableCredits: 10 }, false],
    ['does not attempt below the $10 minimum threshold', { threshold: 9 }, false],
    ['attempts when enabled, below threshold, and off cooldown', { availableCredits: 3 }, true],
    ['does not attempt during the cooldown window', { lastAttemptAt: '2026-08-24T11:30:00.000Z', now }, false],
    ['attempts again after the cooldown window ends', { lastAttemptAt: '2026-08-24T10:59:00.000Z', now }, true],
    ['attempts when the last attempt timestamp is unparsable', { lastAttemptAt: 'not-a-date' }, true],
    ['ignores the monthly limit when it is 0', { monthlyLimit: 0, monthlyTotal: 1000 }, true],
    ['attempts while the next charge fits in the monthly limit', { monthlyLimit: 30, monthlyTotal: 20 }, true],
    ['stops when the next charge would exceed the monthly limit', { monthlyLimit: 25, monthlyTotal: 20 }, false],
    // Regression (found by model checking): a charge whose credits have not landed
    // still counts, so a failed grant can no longer let every hourly claim charge again.
    ['counts unsettled charges toward the monthly limit', { monthlyLimit: 29, monthlyTotal: 10, unsettledTotal: 10 }, false],
    ['the same charge fits once the unsettled one is settled or released', { monthlyLimit: 29, monthlyTotal: 10 }, true],
    ['does not attempt while a recent charge is unsettled, even without a limit', { monthlyLimit: 0, hasRecentUnsettled: true }, false],
  ])('%s', (_label, overrides, expected) => {
    expect(shouldAttemptAutoTopUp({ ...base, ...overrides })).toBe(expected)
  })
})

describe('credit auto top-up monthly limit validation', () => {
  it.concurrent('rejects negative, non-finite, or too-small limits', () => {
    expect(normalizeAutoTopUpMonthlyLimit(-1, 10)).toBeNull()
    expect(normalizeAutoTopUpMonthlyLimit(Number.POSITIVE_INFINITY, 10)).toBeNull()
    expect(normalizeAutoTopUpMonthlyLimit('abc', 10)).toBeNull()
    expect(normalizeAutoTopUpMonthlyLimit(5, 10)).toBeNull()
    expect(normalizeAutoTopUpMonthlyLimit(1_000_000_000_000, 10)).toBeNull()
  })

  it.concurrent('rejects malformed values instead of treating them as no limit', () => {
    expect(normalizeAutoTopUpMonthlyLimit(null, 10)).toBeNull()
    expect(normalizeAutoTopUpMonthlyLimit(false, 10)).toBeNull()
    expect(normalizeAutoTopUpMonthlyLimit('', 10)).toBeNull()
    expect(normalizeAutoTopUpMonthlyLimit('  ', 10)).toBeNull()
  })
})

describe('credit auto top-up invoice', () => {
  const context = { get: () => 'request-id' } as any
  const input = {
    orgId: 'org_1',
    customerId: 'cus_1',
    quantity: 25,
    productId: 'prod_credits',
    priceId: 'price_credits',
    paymentMethodId: 'pm_1',
    automaticTax: true,
  }

  // paid: card charged. declined: pay throws. unpaid: pay returns an open invoice.
  // covered: the customer balance pays it at finalize. item_error: adding the line fails.
  // lost: the card is charged but the pay response never arrives.
  function fakeStripe(mode: 'paid' | 'declined' | 'unpaid' | 'covered' | 'item_error' | 'lost') {
    const state: { status: string } = { status: 'draft' }
    const payments = { data: mode === 'covered' ? [] : [{ payment: { type: 'payment_intent', payment_intent: 'pi_1' } }] }
    const stripe = {
      subscriptions: { list: vi.fn().mockResolvedValue({ data: [] }) },
    customers: { retrieve: vi.fn(async () => ({ currency: 'eur' })) },
      prices: { retrieve: vi.fn(async () => ({ active: true, type: 'one_time', billing_scheme: 'per_unit', currency: 'usd', unit_amount: 100, currency_options: { eur: { unit_amount: 92 } } })) },
      invoices: {
        create: vi.fn(async () => ({ id: 'in_1', status: 'draft' })),
        finalizeInvoice: vi.fn(async () => Object.assign(state, { status: mode === 'covered' ? 'paid' : 'open', id: 'in_1', payments })),
        pay: vi.fn(async () => {
          if (mode === 'declined')
            throw new Error('card_declined')
          if (mode === 'lost') {
            state.status = 'paid'
            throw new Error('socket hang up')
          }
          return Object.assign(state, { status: mode === 'unpaid' ? 'open' : 'paid' })
        }),
        retrieve: vi.fn(async () => ({ id: 'in_1', ...state })),
        voidInvoice: vi.fn(async () => Object.assign(state, { status: 'void' })),
        del: vi.fn(async () => ({ id: 'in_1', deleted: true })),
      },
      invoiceItems: {
        create: vi.fn(async () => {
          if (mode === 'item_error')
            throw new Error('invalid_price')
          return { id: 'ii_1' }
        }),
      },
      paymentIntents: { update: vi.fn(async () => ({ id: 'pi_1' })) },
    } as unknown as Stripe
    return stripe as any
  }

  it('bills the top-up through a paid invoice and tags its PaymentIntent', async () => {
    const stripe = fakeStripe('paid')
    await expect(payAutoTopUpInvoice(context, stripe, { ...input, claimId: 'claim_1' })).resolves.toEqual({ paymentId: 'pi_1' })

    expect(stripe.invoices.create).toHaveBeenCalledWith(expect.objectContaining({
      customer: 'cus_1',
      currency: 'eur',
      automatic_tax: { enabled: true },
      pending_invoice_items_behavior: 'exclude',
      metadata: expect.objectContaining({ kind: AUTO_TOP_UP_KIND, orgId: 'org_1', intendedQuantity: '25', claimId: 'claim_1' }),
    }), expect.anything())
    expect(stripe.invoiceItems.create).toHaveBeenCalledWith(expect.objectContaining({
      invoice: 'in_1',
      pricing: { price: 'price_credits' },
      currency: 'eur',
      quantity: 25,
    }), expect.anything())
    expect(stripe.paymentIntents.update).toHaveBeenCalledWith('pi_1', { metadata: expect.objectContaining({ kind: AUTO_TOP_UP_KIND, claimId: 'claim_1' }) })
    expect(stripe.invoices.pay).toHaveBeenCalledWith('in_1', expect.objectContaining({ payment_method: 'pm_1', off_session: true }))
    expect(stripe.invoices.voidInvoice).not.toHaveBeenCalled()
  })

  it('voids the invoice when the card is declined', async () => {
    const stripe = fakeStripe('declined')
    await expect(payAutoTopUpInvoice(context, stripe, input)).resolves.toEqual({ paymentId: null, notCharged: true })
    expect(stripe.invoices.voidInvoice).toHaveBeenCalledWith('in_1')
  })

  it('voids the invoice when the payment does not settle', async () => {
    const stripe = fakeStripe('unpaid')
    await expect(payAutoTopUpInvoice(context, stripe, input)).resolves.toEqual({ paymentId: null, notCharged: true })
    expect(stripe.invoices.voidInvoice).toHaveBeenCalledWith('in_1')
  })

  it('returns the invoice id when the customer balance pays it at finalize', async () => {
    const stripe = fakeStripe('covered')
    await expect(payAutoTopUpInvoice(context, stripe, input)).resolves.toEqual({ paymentId: 'in_1' })
    expect(stripe.invoices.pay).not.toHaveBeenCalled()
    expect(stripe.paymentIntents.update).not.toHaveBeenCalled()
  })

  it('deletes the draft when building the invoice fails', async () => {
    const stripe = fakeStripe('item_error')
    await expect(payAutoTopUpInvoice(context, stripe, input)).resolves.toEqual({ paymentId: null, notCharged: true })
    expect(stripe.invoices.del).toHaveBeenCalledWith('in_1')
    expect(stripe.invoices.finalizeInvoice).not.toHaveBeenCalled()
  })

  // Regression: the request fails after the card was charged. Reporting "not charged"
  // would release the claim and let the next claim charge again before the credits land.
  it('keeps the claim when the card may have been charged', async () => {
    const stripe = fakeStripe('lost')
    await expect(payAutoTopUpInvoice(context, stripe, input)).resolves.toEqual({ paymentId: null, notCharged: false })
    expect(stripe.invoices.voidInvoice).not.toHaveBeenCalled()
  })
})

describe('credit auto top-up invoice webhook', () => {
  const context = { get: () => 'request-id' } as any
  const event = (invoice: Record<string, unknown>) => ({ type: 'invoice.updated', created: 1_711_925_200, data: { object: { id: 'in_1', object: 'invoice', customer: 'cus_1', status: 'paid', ...invoice } } }) as unknown as Stripe.Event

  it('routes the paid auto top-up invoice to its customer through the webhook extraction', () => {
    const invoice = event({ metadata: { kind: AUTO_TOP_UP_KIND, orgId: 'org_1', intendedQuantity: '25' }, amount_paid: 0 })
    expect(extractDataEvent(context, invoice).data.customer_id).toBe('cus_1')
  })

  it('leaves other invoices to the regular invoice handlers', async () => {
    await expect(handleAutoTopUpInvoicePaid(context, event({ metadata: {}, amount_paid: 0 }), 'org_1')).resolves.toBe(false)
  })

  it('leaves card-paid auto top-up invoices to the PaymentIntent webhook', async () => {
    const invoice = event({ metadata: { kind: AUTO_TOP_UP_KIND, orgId: 'org_1', intendedQuantity: '25' }, amount_paid: 2500 })
    await expect(handleAutoTopUpInvoicePaid(context, invoice, 'org_1')).resolves.toBe(true)
  })

  it('grants a balance-paid auto top-up from the invoice, keyed by the invoice id', async () => {
    const orgId = '00000000-0000-4000-8000-000000000001'
    queryMock.mockResolvedValueOnce({
      rowCount: 1,
      rows: [{ grant_id: '00000000-0000-4000-8000-000000000002', transaction_id: 1n, available_credits: '25', total_credits: '25', next_expiration: null }],
    })
    const invoice = event({ metadata: { kind: AUTO_TOP_UP_KIND, orgId, intendedQuantity: '25' }, amount_paid: 0 })
    await expect(handleAutoTopUpInvoicePaid(context, invoice, orgId)).resolves.toBe(true)
    const [text, values] = queryMock.mock.calls[0] as [string, unknown[]]
    expect(text).toContain('public.top_up_usage_credits(')
    expect(values.slice(0, 2)).toEqual([orgId, '25'])
    expect(JSON.parse(values[4] as string)).toMatchObject({ paymentIntentId: 'in_1', quantity: 25 })
  })

  it('settles the claim that charged a balance-paid top-up', async () => {
    const orgId = '00000000-0000-4000-8000-000000000001'
    queryMock.mockResolvedValueOnce({
      rowCount: 1,
      rows: [{ grant_id: '00000000-0000-4000-8000-000000000002', transaction_id: 1n, available_credits: '25', total_credits: '25', next_expiration: null }],
    })
    const invoice = event({ metadata: { kind: AUTO_TOP_UP_KIND, orgId, intendedQuantity: '25', claimId: 'claim_1' }, amount_paid: 0 })
    await expect(handleAutoTopUpInvoicePaid(context, invoice, orgId)).resolves.toBe(true)
    const [, values] = queryMock.mock.calls.at(-1) as [string, unknown[]]
    expect(JSON.parse(values[4] as string)).toMatchObject({ paymentIntentId: 'in_1', claimId: 'claim_1' })
  })
})
