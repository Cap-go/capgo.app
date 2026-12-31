import type Stripe from 'stripe'

type CancellationState = { cancel_at_period_end?: boolean | null, cancel_at?: number | null }

// Stripe can return both fields for a period-end cancellation but accepts only one on update.
export function clearPendingCancellation(subscription: CancellationState): Pick<Stripe.SubscriptionUpdateParams, 'cancel_at' | 'cancel_at_period_end'> {
  if (subscription.cancel_at_period_end)
    return { cancel_at_period_end: false }
  if (typeof subscription.cancel_at === 'number')
    return { cancel_at: '' }
  return {}
}
