import { describe, expect, it } from 'vitest'
import { stripeEventTestUtils } from '../supabase/functions/_backend/triggers/stripe_event.ts'
import {
  bankTransferPaymentState,
  shouldBlockPastDueForProcessingPayment,
  subscriptionInvoicePaymentStateFromInvoice,
} from '../supabase/functions/_backend/utils/stripe.ts'

const { resolveActiveSubscriptionStatus } = stripeEventTestUtils

describe('subscriptionInvoicePaymentStateFromInvoice', () => {
  it.concurrent('treats a processing open invoice as paid for access', () => {
    expect(subscriptionInvoicePaymentStateFromInvoice({ status: 'open', billing_reason: 'subscription_cycle' }, 'processing')).toBe('paid')
  })

  it.concurrent('keeps first invoice unpaid when still open', () => {
    expect(subscriptionInvoicePaymentStateFromInvoice({ status: 'open', billing_reason: 'subscription_create' }, null)).toBe('first_invoice_unpaid')
  })

  it.concurrent('stays unpaid when a renewal is open without a processing intent', () => {
    expect(subscriptionInvoicePaymentStateFromInvoice({ status: 'open', billing_reason: 'subscription_cycle' }, 'requires_payment_method')).toBe('unpaid')
  })

  it.concurrent('treats a void non-first invoice as paid only when allowVoidRecovery is enabled', () => {
    const updateInvoiceState = subscriptionInvoicePaymentStateFromInvoice({ status: 'void', billing_reason: 'subscription_update' }, null, { allowVoidRecovery: true })
    const cycleInvoiceState = subscriptionInvoicePaymentStateFromInvoice({ status: 'void', billing_reason: 'subscription_cycle' }, null, { allowVoidRecovery: true })
    expect(updateInvoiceState).toBe('paid')
    expect(cycleInvoiceState).toBe('paid')
    expect(resolveActiveSubscriptionStatus('updated', { status: 'failed', subscription_id: 'sub_1' }, 'sub_1', updateInvoiceState)).toBe('succeeded')
    expect(resolveActiveSubscriptionStatus('updated', { status: 'updated', subscription_id: 'sub_1' }, 'sub_1', cycleInvoiceState)).toBe('succeeded')
  })

  it.concurrent('keeps void invoices unpaid by default so bank-transfer first/upgrade invoices are never treated as paid', () => {
    const defaultVoid = subscriptionInvoicePaymentStateFromInvoice({ status: 'void', billing_reason: 'subscription_update' }, null)
    expect(defaultVoid).toBe('unpaid')
    expect(bankTransferPaymentState(true, defaultVoid, false)).toBe('first_invoice_unpaid')
    expect(bankTransferPaymentState(true, defaultVoid, true)).toBe('bank_transfer_due')
  })

  it.concurrent('keeps void first invoices and uncollectible/open renewal invoices unpaid even with allowVoidRecovery', () => {
    expect(subscriptionInvoicePaymentStateFromInvoice({ status: 'void', billing_reason: 'subscription_create' }, null, { allowVoidRecovery: true })).toBe('first_invoice_unpaid')
    expect(subscriptionInvoicePaymentStateFromInvoice({ status: 'uncollectible', billing_reason: 'subscription_cycle' }, null, { allowVoidRecovery: true })).toBe('unpaid')
    const openUnpaid = subscriptionInvoicePaymentStateFromInvoice({ status: 'open', billing_reason: 'subscription_cycle' }, 'requires_payment_method', { allowVoidRecovery: true })
    expect(openUnpaid).toBe('unpaid')
    expect(resolveActiveSubscriptionStatus('updated', { status: 'failed', subscription_id: 'sub_1' }, 'sub_1', openUnpaid)).toBe('failed')
  })
})

describe('shouldBlockPastDueForProcessingPayment', () => {
  it.concurrent('suppresses past due while payment is processing', () => {
    expect(shouldBlockPastDueForProcessingPayment(true)).toBe(true)
    expect(shouldBlockPastDueForProcessingPayment(false)).toBe(false)
  })
})
