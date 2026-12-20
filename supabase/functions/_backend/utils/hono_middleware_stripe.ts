import type { Bindings } from './cloudflare.ts'
import type { StripeData } from './stripe.ts'
import type { BillingAccount } from './stripe_billing.ts'
import { createFactory } from 'hono/factory'
import Stripe from 'stripe'
import { simpleError } from './hono.ts'
import { cloudlog } from './logging.ts'
import { getStripeWebhookSecret } from './stripe_billing.ts'
import { extractDataEvent, parseStripeEvent } from './stripe_event.ts'

export interface MiddlewareKeyVariablesStripe {
  Bindings: Bindings
  Variables: {
    stripeEvent?: Stripe.Event
    stripeData?: StripeData
    stripeBillingAccount?: BillingAccount
  }
}

export const honoFactory = createFactory<MiddlewareKeyVariablesStripe>()

function isStripeSignatureVerificationError(error: unknown): error is Stripe.errors.StripeSignatureVerificationError {
  if (error instanceof Stripe.errors.StripeSignatureVerificationError)
    return true
  return error instanceof Error
    && 'type' in error
    && (error as { type?: unknown }).type === 'StripeSignatureVerificationError'
}

export function middlewareStripeWebhook(billingAccount: BillingAccount = 'ee') {
  return honoFactory.createMiddleware(async (c, next) => {
    const webhookSecret = getStripeWebhookSecret(c, billingAccount)
    if (!webhookSecret) {
      cloudlog({ requestId: c.get('requestId'), message: 'Webhook Error: no secret found', billingAccount })
      throw simpleError('webhook_error_no_secret', 'Webhook Error: no secret found')
    }
    const signature = c.req.raw.headers.get('stripe-signature')
    if (!signature) {
      cloudlog({ requestId: c.get('requestId'), message: 'Webhook Error: no signature', billingAccount })
      throw simpleError('webhook_error_no_signature', 'Webhook Error: no signature')
    }
    const body = await c.req.text()
    let stripeEvent: Stripe.Event
    try {
      stripeEvent = await parseStripeEvent(c, body, signature, billingAccount)
    }
    catch (error) {
      if (isStripeSignatureVerificationError(error)) {
        cloudlog({
          requestId: c.get('requestId'),
          message: 'Webhook Error: invalid signature',
          billingAccount,
          errorMessage: error.message,
        })
        throw simpleError('webhook_error_invalid_signature', 'Webhook Error: invalid signature')
      }
      throw error
    }
    const stripeDataEvent = extractDataEvent(c, stripeEvent)
    const stripeData = stripeDataEvent.data
    // Accept refunds without a customer; the admin dashboard owns refund history.
    if (stripeData.customer_id === '' && stripeEvent.type !== 'charge.refunded') {
      cloudlog({ requestId: c.get('requestId'), message: 'Webhook Error: no customer found', billingAccount })
      throw simpleError('webhook_error_no_customer', 'Webhook Error: no customer found')
    }
    c.set('stripeEvent', stripeEvent)
    c.set('stripeData', stripeDataEvent)
    c.set('stripeBillingAccount', billingAccount)
    await next()
  })
}
