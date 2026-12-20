import type Stripe from 'stripe'

// Stripe cards remain valid through the last day of the expiry month.
export function isCurrentCard(month: number, year: number, now = new Date()) {
  return Number.isInteger(month) && month >= 1 && month <= 12 && Number.isInteger(year)
    && (year > now.getUTCFullYear() || (year === now.getUTCFullYear() && month >= now.getUTCMonth() + 1))
}

// Stripe returns attached cards newest first. Only infer a primary when
// there is no explicit default, and never use a card still being saved.
export function currentAttachedCard(cards: Stripe.PaymentMethod[], excludeId?: string) {
  return cards.find(method => method.id !== excludeId && method.card && isCurrentCard(method.card.exp_month, method.card.exp_year))
}
