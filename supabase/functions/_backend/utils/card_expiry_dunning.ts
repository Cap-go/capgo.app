import type { Context } from 'hono'
import type Stripe from 'stripe'
import { cloudlogErr } from './logging.ts'
import { getStripe } from './stripe.ts'
import { findPlanByProductId, getBillingAccountForCustomer, isStripeConfiguredForAccount } from './stripe_billing.ts'
import { sendEventToTracking } from './tracking.ts'
import { getEnv } from './utils.ts'

// Reminder ladder for expiring cards (days before the card's expiration month ends).
export const CARD_EXPIRY_DUNNING_DAYS = [30, 20, 10, 5, 1] as const
export type CardExpiryDunningBucket = (typeof CARD_EXPIRY_DUNNING_DAYS)[number]

const ASCENDING_DUNNING_BUCKETS: readonly CardExpiryDunningBucket[] = [1, 5, 10, 20, 30]
const DAY_MS = 24 * 60 * 60 * 1000

export interface ExpiringCardInfo {
  expMonth: number
  expYear: number
  last4?: string | null
  brand?: string | null
  fingerprint?: string | null
  paymentMethodId?: string | null
}

/** Last UTC calendar day of the card's expiration month (cards stay valid through that month). */
export function getCardExpiryUtcDate(expMonth: number, expYear: number): Date | null {
  if (!Number.isInteger(expMonth) || expMonth < 1 || expMonth > 12)
    return null
  if (!Number.isInteger(expYear) || expYear < 2000 || expYear > 2200)
    return null
  // Day 0 of the following month is the last day of expMonth in UTC.
  return new Date(Date.UTC(expYear, expMonth, 0))
}

/** Whole UTC calendar days remaining until the card's expiration month ends. */
export function daysUntilCardExpiry(expMonth: number, expYear: number, now = new Date()): number | null {
  const expiryDate = getCardExpiryUtcDate(expMonth, expYear)
  if (!expiryDate)
    return null
  const todayUtcMs = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate())
  return Math.round((expiryDate.getTime() - todayUtcMs) / DAY_MS)
}

/**
 * Maps days remaining until expiry onto the dunning ladder (30, 20, 10, 5, 1 days).
 * Uses range buckets so daily cron runs never miss a milestone due to timing drift,
 * while permanent `once: true` claims per bucket prevent duplicate emails.
 */
export function getCardExpiryDunningBucket(
  expMonth: number,
  expYear: number,
  now = new Date(),
): { bucket: CardExpiryDunningBucket, daysUntilExpiry: number } | null {
  const daysUntilExpiry = daysUntilCardExpiry(expMonth, expYear, now)
  if (daysUntilExpiry === null || daysUntilExpiry < 0 || daysUntilExpiry > 30)
    return null
  for (const bucket of ASCENDING_DUNNING_BUCKETS) {
    if (daysUntilExpiry <= bucket)
      return { bucket, daysUntilExpiry }
  }
  return null
}

/**
 * Shared dedupe key for both modern PaymentMethod cron checks and legacy
 * `customer.source.expiring` webhooks so a customer never receives duplicate emails.
 */
export function buildCardExpiringUniqId(card: ExpiringCardInfo, bucket: CardExpiryDunningBucket): string {
  const cardIdentity = card.fingerprint?.trim()
    || `${(card.brand ?? 'card').trim().toLowerCase()}:${(card.last4 ?? 'unknown').trim()}`
  const expiryKey = `${card.expYear}-${String(card.expMonth).padStart(2, '0')}`
  return `org:card_expiring:${cardIdentity}:${expiryKey}:d${bucket}`
}

export function extractCardFromPaymentMethod(paymentMethod: string | Stripe.PaymentMethod | null | undefined): ExpiringCardInfo | null {
  if (!paymentMethod || typeof paymentMethod === 'string' || !paymentMethod.card)
    return null
  const { exp_month, exp_year, last4, brand, fingerprint } = paymentMethod.card
  if (!exp_month || !exp_year)
    return null
  return {
    expMonth: exp_month,
    expYear: exp_year,
    last4,
    brand,
    fingerprint,
    paymentMethodId: paymentMethod.id,
  }
}

export function extractCardFromLegacySource(source: unknown): ExpiringCardInfo | null {
  if (!source || typeof source !== 'object')
    return null
  const record = source as {
    id?: string
    exp_month?: number
    exp_year?: number
    last4?: string
    brand?: string
    fingerprint?: string | null
    card?: { exp_month?: number, exp_year?: number, last4?: string, brand?: string, fingerprint?: string | null }
  }
  const card = record.card ?? record
  if (typeof card.exp_month !== 'number' || typeof card.exp_year !== 'number')
    return null
  return {
    expMonth: card.exp_month,
    expYear: card.exp_year,
    last4: card.last4 ?? null,
    brand: card.brand ?? null,
    fingerprint: card.fingerprint ?? null,
    paymentMethodId: record.id ?? null,
  }
}

/** Enterprise billing is handled by the account team, not the automated dunning emails. */
export async function isEnterpriseProduct(c: Context, productId: string | null | undefined): Promise<boolean> {
  if (!productId)
    return false
  // A lookup error fails open: a missed payment email costs more than one sent to Enterprise.
  const { data } = await findPlanByProductId(c, productId)
  return data?.name === 'Enterprise'
}

/** Console billing page for the org; `action=update_card` opens the card form. */
function getConsoleBillingUrl(c: Context, orgId: string): string | null {
  const base = (getEnv(c, 'WEBAPP_URL') || '').replace(/\/+$/, '')
  return base ? `${base}/settings/organization/billing?oid=${encodeURIComponent(orgId)}&action=update_card` : null
}

export async function notifyExpiringCard(
  c: Context,
  orgId: string,
  card: ExpiringCardInfo,
  options: { now?: Date, forcedBucket?: CardExpiryDunningBucket } = {},
): Promise<CardExpiryDunningBucket | null> {
  const now = options.now ?? new Date()
  const matched = getCardExpiryDunningBucket(card.expMonth, card.expYear, now)
  const bucket = matched?.bucket ?? options.forcedBucket ?? null
  if (!bucket)
    return null

  const daysUntilExpiry = matched?.daysUntilExpiry ?? daysUntilCardExpiry(card.expMonth, card.expYear, now) ?? bucket
  const expirationDate = `${String(card.expMonth).padStart(2, '0')}/${card.expYear}`
  const billingUrl = getConsoleBillingUrl(c, orgId)

  await sendEventToTracking(c, {
    bento: {
      once: true,
      data: {
        expiration_date: expirationDate,
        exp_month: card.expMonth,
        exp_year: card.expYear,
        ...(card.last4 ? { last4: card.last4 } : {}),
        ...(card.brand ? { brand: card.brand } : {}),
        days_until_expiry: daysUntilExpiry,
        dunning_day: bucket,
        ...(billingUrl ? { billing_url: billingUrl } : {}),
      },
      event: 'org:card_expiring',
      preferenceKey: 'credit_usage',
      uniqId: buildCardExpiringUniqId(card, bucket),
      audience: 'billing',
    },
    channel: 'usage',
    event: 'Credit Card Expiring',
    sentToBento: true,
    user_id: orgId,
    groups: { organization: orgId },
    tags: {
      dunning_day: bucket,
      days_until_expiry: daysUntilExpiry,
    },
  }, { background: false, strict: true })

  return bucket
}

type CardExpiryCheckResult
  = | { status: 'notified', bucket: CardExpiryDunningBucket }
    | { status: 'skipped', bucket: null }
    | { status: 'failed', bucket: CardExpiryDunningBucket | null, error: unknown }

/**
 * Daily cron check for modern Stripe PaymentMethod card expirations (30, 20, 10, 5, 1 days).
 * Uses the card expanded on the subscription when available (zero extra Stripe API calls),
 * falling back to the customer's invoice default payment method only when the caller
 * confirmed the subscription has no default payment method (`knownCard === null`).
 */
export async function checkExpiringPaymentMethodForOrg(
  c: Context,
  orgId: string,
  customerId: string,
  knownCard: ExpiringCardInfo | null = null,
  now = new Date(),
  productId: string | null = null,
): Promise<CardExpiryCheckResult> {
  let matchedBucket: CardExpiryDunningBucket | null = null
  try {
    let card = knownCard
    if (!card) {
      const billingAccount = await getBillingAccountForCustomer(c, customerId)
      if (!isStripeConfiguredForAccount(c, billingAccount))
        return { status: 'skipped', bucket: null }
      const stripe = getStripe(c, billingAccount)
      const customer = await stripe.customers.retrieve(customerId, {
        expand: ['invoice_settings.default_payment_method'],
      })
      if (customer.deleted)
        return { status: 'skipped', bucket: null }
      card = extractCardFromPaymentMethod(customer.invoice_settings?.default_payment_method)
    }
    if (!card)
      return { status: 'skipped', bucket: null }

    const matched = getCardExpiryDunningBucket(card.expMonth, card.expYear, now)
    if (!matched)
      return { status: 'skipped', bucket: null }
    matchedBucket = matched.bucket
    if (await isEnterpriseProduct(c, productId))
      return { status: 'skipped', bucket: null }

    const bucket = await notifyExpiringCard(c, orgId, card, { now })
    if (!bucket)
      return { status: 'skipped', bucket: null }
    return { status: 'notified', bucket }
  }
  catch (error) {
    cloudlogErr({
      requestId: c.get('requestId'),
      message: 'checkExpiringPaymentMethodForOrg failed',
      orgId,
      customerId,
      bucket: matchedBucket,
      error,
    })
    return { status: 'failed', bucket: matchedBucket, error }
  }
}
