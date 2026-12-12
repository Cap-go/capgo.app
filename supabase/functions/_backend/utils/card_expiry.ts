// Stripe cards remain valid through the last day of the expiry month.
export function isCurrentCard(month: number, year: number, now = new Date()) {
  return Number.isInteger(month) && month >= 1 && month <= 12 && Number.isInteger(year)
    && (year > now.getUTCFullYear() || (year === now.getUTCFullYear() && month >= now.getUTCMonth() + 1))
}
