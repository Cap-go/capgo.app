import type { Context } from 'hono'
import { cloudlog, cloudlogErr } from './logging.ts'
import { findPlanByProductId } from './stripe_billing.ts'
import { getInAppBillingContext, getSavedCards } from './stripe_in_app.ts'
import { sendEventToTracking } from './tracking.ts'
import { getEnv, trimTrailingSlashes } from './utils.ts'

const CARD_EXPIRING_EVENT = 'org:card_expiring'
// Reminder steps of the Bento Dunning card-expiry emails (days left before the card stops working).
const CARD_EXPIRY_OFFSETS = [30, 20, 10, 5, 1] as const
type CardExpiryOffset = typeof CARD_EXPIRY_OFFSETS[number] | 0
// An expired card is reported only this many days after expiry, so the first run does not email old cards.
const EXPIRED_NOTICE_WINDOW_DAYS = 7
const DAY_MS = 24 * 60 * 60 * 1000

/** Days until the card stops working: a card is valid through the last day of its expiry month (UTC). */
export function cardDaysLeft(expMonth: number, expYear: number, now = new Date()): number {
  // Date.UTC rolls month 12 over to January of the next year.
  return Math.ceil((Date.UTC(expYear, expMonth, 1) - now.getTime()) / DAY_MS)
}

/** The reminder step a card is in today (0 = expired), or null when no email is due. */
export function cardExpiryOffset(daysLeft: number): CardExpiryOffset | null {
  if (daysLeft <= 0)
    return daysLeft > -EXPIRED_NOTICE_WINDOW_DAYS ? 0 : null
  // Smallest step still >= daysLeft: a missed daily run sends the current step, never a stale one.
  return [...CARD_EXPIRY_OFFSETS].reverse().find(offset => daysLeft <= offset) ?? null
}

export async function isEnterpriseProduct(c: Context, productId: string | null | undefined): Promise<boolean> {
  if (!productId)
    return false
  // A lookup error fails open: a missed payment email costs more than one sent to Enterprise.
  const { data } = await findPlanByProductId(c, productId)
  return data?.name === 'Enterprise'
}

/** Console billing page for the org, opening the card form. */
function getCardUpdateUrl(c: Context, orgId: string) {
  const baseUrl = trimTrailingSlashes(getEnv(c, 'WEBAPP_URL') || '')
  return baseUrl ? `${baseUrl}/settings/organization/billing?oid=${encodeURIComponent(orgId)}&action=update_card` : null
}

interface CardExpiryOrg {
  customer_id: string | null
  stripe_info: { product_id?: string | null } | null
}

/**
 * Emits org:card_expiring once per card and reminder step. Stripe's
 * customer.source.expiring only covers legacy Sources, not the PaymentMethod
 * cards Checkout and the console save, so the daily cron_sync_sub run checks
 * the card Stripe charges. Callers pass only orgs with an active paid plan.
 */
export async function notifyCardExpiring(c: Context, orgId: string, org: CardExpiryOrg, now = new Date()) {
  if (!org.customer_id || await isEnterpriseProduct(c, org.stripe_info?.product_id))
    return
  const { card } = await getSavedCards(c, await getInAppBillingContext(c, org.customer_id))
  if (!card)
    return
  const daysLeft = cardDaysLeft(card.expMonth, card.expYear, now)
  const offset = cardExpiryOffset(daysLeft)
  if (offset === null)
    return
  const billingUrl = getCardUpdateUrl(c, orgId)
  cloudlog({ requestId: c.get('requestId'), message: 'notifyCardExpiring', orgId, offset, daysLeft })
  await sendEventToTracking(c, {
    bento: {
      data: {
        expiry_offset: offset,
        days_until_expiry: Math.max(daysLeft, 0),
        expiration_date: `${card.expMonth}/${card.expYear}`,
        card_brand: card.brand,
        card_last4: card.last4,
        org_id: orgId,
        ...(billingUrl ? { billing_url: billingUrl } : {}),
      },
      event: CARD_EXPIRING_EVENT,
      once: true,
      preferenceKey: 'credit_usage',
      // Per card, expiry and step: a new card or an updated expiry starts a fresh ladder.
      uniqId: `card_expiring:${card.id}:${card.expYear}-${card.expMonth}:${offset}`,
      audience: 'billing',
    },
    channel: 'usage',
    event: 'Credit Card Expiring',
    sentToBento: true,
    user_id: orgId,
    groups: { organization: orgId },
  }, { background: false })
}

/** Never fails the caller: a card check must not block the subscription sync. */
export async function notifyCardExpiringSafe(c: Context, orgId: string, org: CardExpiryOrg) {
  try {
    await notifyCardExpiring(c, orgId, org)
  }
  catch (error) {
    cloudlogErr({ requestId: c.get('requestId'), message: 'notifyCardExpiring failed', orgId, error })
  }
}
