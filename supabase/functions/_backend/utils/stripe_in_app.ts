import { updateCurrencyDiscountSchedule } from './billing_currency_discounts.ts'
import { billingRequestOptions, withBillingProfileLock } from './billing_profile_lock.ts'
import { clearCurrencyTransition, CURRENCY_REPLACES_KEY, CURRENCY_TRANSITION_KEY } from './billing_currency_transition.ts'
import { BILLING_CURRENCY_KEY } from './billing_currency.ts'
import { syncBillingProfile } from './stripe_billing_profile_sync.ts'
import type { Context } from 'hono'
import type Stripe from 'stripe'
import type { BillingAccount } from './stripe_billing.ts'
import { FULL_PRICE_TIER } from './country_price_tier.ts'
import { simpleError } from './hono.ts'
import { cloudlog, cloudlogErr } from './logging.ts'
import { findLatestOpenSubscriptionInvoice, getActiveSubscriptionId, getStripe, getSubscriptionInvoicePaymentIntent, invoiceAwaitingPayment, isSubscriptionInvoicePaymentProcessing, lookupActiveSubscriptionId, syncSubscriptionData } from './stripe.ts'
import { findPlanByProductId, getBillingAccountForCustomer, getPlanPriceId, getPlanProductId, getRegionalPlanPriceId, getRegionalPriceTier, getStripePublishableKey, isStripeConfiguredForAccount } from './stripe_billing.ts'
import { getTrialPriceTier, releaseTrialPlanSchedule } from './stripe_trial_plan.ts'

// In-app replacements for the Stripe billing portal and hosted invoice page.

export const CANCEL_FEEDBACK_VALUES = [
  'customer_service',
  'low_quality',
  'missing_features',
  'other',
  'switched_service',
  'too_complex',
  'too_expensive',
  'unused',
] as const satisfies readonly Stripe.SubscriptionUpdateParams.CancellationDetails.Feedback[]

export type CancelFeedback = typeof CANCEL_FEEDBACK_VALUES[number]

export const MAX_CANCEL_COMMENT_LENGTH = 1000

export interface InAppBillingContext {
  customerId: string
  billingAccount: BillingAccount
  stripe: Stripe
  // Empty when Stripe.js is not configured: server-only actions still work.
  publishableKey: string
}

export interface CardSummary {
  id: string
  brand: string
  last4: string
  expMonth: number
  expYear: number
}

export interface SubscriptionSummary {
  pendingCurrency?: string
  status: Stripe.Subscription.Status
  cancelAtPeriodEnd: boolean
  cancelAt: string | null
  currentPeriodEnd: string | null
  interval?: 'month' | 'year' | null
  canSwitchToYearly?: boolean
  pausedUntil?: string | null
}

export interface InvoiceListItem {
  id: string
  number: string | null
  created: string
  total: number
  amountDue: number
  currency: string
  status: Stripe.Invoice.Status | null
  pdfUrl: string | null
}

export interface OpenInvoiceSummary {
  id: string
  amountDue: number
  currency: string
  paymentProcessing?: boolean
}

export type PayInvoiceResult
  = | { status: 'paid' }
    | { status: 'requires_action', clientSecret: string, publishableKey: string }
    | { status: 'processing', message: string }
    | { status: 'requires_payment_method', message: string }

const INVOICE_PAYMENT_INTENT_SETUP_FUTURE_USAGE_UPDATABLE = new Set<Stripe.PaymentIntent.Status>([
  'requires_payment_method',
  'requires_confirmation',
  'requires_action',
])

export const INVOICE_PAYMENT_PROCESSING_MESSAGE = 'This invoice payment is already processing and should settle shortly. Refresh in a few minutes.'
const INVOICE_PAYMENT_SUCCEEDED_MESSAGE = 'This invoice payment already succeeded. Refresh billing in a moment.'
const INVOICE_PAYMENT_CANCELED_MESSAGE = 'This invoice payment was canceled. Try paying again.'
const INVOICE_PAYMENT_REQUIRES_CAPTURE_MESSAGE = 'This invoice payment is awaiting capture. Refresh in a moment or contact support if it stays open.'

function toIso(seconds: number | null | undefined) {
  return seconds ? new Date(seconds * 1000).toISOString() : null
}

export async function getInAppBillingContext(c: Context, customerId: string): Promise<InAppBillingContext> {
  const billingAccount = await getBillingAccountForCustomer(c, customerId)
  if (!isStripeConfiguredForAccount(c, billingAccount))
    throw simpleError('billing_account_unavailable', 'Billing is temporarily unavailable for this organization', { billingAccount })
  return { customerId, billingAccount, stripe: getStripe(c, billingAccount), publishableKey: getStripePublishableKey(c, billingAccount) }
}

// Card forms and 3DS run in Stripe.js, which needs the account's publishable key.
function requirePublishableKey(ctx: InAppBillingContext) {
  if (!ctx.publishableKey)
    throw simpleError('stripe_publishable_key_missing', 'Card entry is not configured for this organization', { billingAccount: ctx.billingAccount })
  return ctx.publishableKey
}

function toCardSummary(paymentMethod: Stripe.PaymentMethod | null | undefined): CardSummary | null {
  if (!paymentMethod?.card)
    return null
  return {
    id: paymentMethod.id,
    brand: paymentMethod.card.brand,
    last4: paymentMethod.card.last4,
    expMonth: paymentMethod.card.exp_month,
    expYear: paymentMethod.card.exp_year,
  }
}

export interface SavedCards {
  card: CardSummary | null
  backupCard: CardSummary | null
}

export type PaymentMethodRole = 'default' | 'backup'

function isExpired(paymentMethod: Stripe.PaymentMethod, now = new Date()) {
  const card = paymentMethod.card
  if (!card)
    return true
  const year = now.getUTCFullYear()
  return card.exp_year < year || (card.exp_year === year && card.exp_month < now.getUTCMonth() + 1)
}

// known is false when the lookup failed: the subscription card is then unknown, not absent.
async function getSubscriptionDefaultPaymentMethod(c: Context, stripe: Stripe, customerId: string) {
  try {
    // getActiveSubscriptionId collapses DB errors to null; use the typed lookup for detach safety.
    const { subscriptionId, known } = await lookupActiveSubscriptionId(c, customerId)
    if (!known)
      return { paymentMethod: null, known: false }
    if (!subscriptionId)
      return { paymentMethod: null, known: true }
    const subscription = await stripe.subscriptions.retrieve(subscriptionId, { expand: ['default_payment_method'] })
    const paymentMethod = subscription.default_payment_method
    return { paymentMethod: paymentMethod && typeof paymentMethod === 'object' ? paymentMethod : null, known: true }
  }
  catch (error) {
    cloudlogErr({ requestId: c.get('requestId'), message: 'getSubscriptionDefaultPaymentMethod', customerId, error })
    return { paymentMethod: null, known: false }
  }
}

// Primary: the card Stripe charges (subscription card, then customer default). The backup is the
// newest other valid card: Stripe only ever charges the primary on its own.
// newCardId is a card being saved right now: it must never be guessed as the primary.
async function findSavedPaymentMethods(c: Context, stripe: Stripe, customerId: string, newCardId?: string) {
  const customer = await stripe.customers.retrieve(customerId, { expand: ['invoice_settings.default_payment_method'] })
  if (customer.deleted) {
    return {
      defaultPaymentMethod: null,
      backupPaymentMethod: null,
      isCustomerDefault: false,
      spareCards: [],
      customerDefaultId: null,
      subscriptionKnown: true,
    }
  }
  const [cards, subscriptionLookup] = await Promise.all([
    // Stripe's page maximum; customers never get near it, so older eligible cards are not missed.
    stripe.paymentMethods.list({ customer: customerId, type: 'card', limit: 100 }),
    getSubscriptionDefaultPaymentMethod(c, stripe, customerId),
  ])
  const subscriptionDefault = subscriptionLookup.paymentMethod
  const customerDefault = customer.invoice_settings?.default_payment_method
  const isCustomerDefault = !!customerDefault && typeof customerDefault === 'object'
  // Very old customers only have the card Checkout saved, without any default.
  const defaultPaymentMethod = subscriptionDefault
    ?? (isCustomerDefault ? customerDefault : null)
    ?? cards.data.find(paymentMethod => paymentMethod.id !== newCardId)
    ?? null
  const defaultFingerprint = defaultPaymentMethod?.card?.fingerprint
  // Cards Stripe may charge on its own (subscription card, customer default) are never spare
  // and never the removable backup: detaching the customer default would break credit auto top-up.
  const inUse = new Set([subscriptionDefault?.id, isCustomerDefault ? customerDefault.id : undefined, defaultPaymentMethod?.id])
  // Without a known subscription default, another saved card might be the live subscription card.
  const backupPaymentMethod = subscriptionLookup.known
    ? cards.data.find(paymentMethod => !inUse.has(paymentMethod.id)
      && !isExpired(paymentMethod)
      && (!defaultFingerprint || paymentMethod.card?.fingerprint !== defaultFingerprint)) ?? null
    : null
  // Without the subscription card we cannot tell which cards are spare: detach nothing.
  const spareCards = subscriptionLookup.known ? cards.data.filter(paymentMethod => !inUse.has(paymentMethod.id)) : []
  return {
    defaultPaymentMethod,
    backupPaymentMethod,
    isCustomerDefault,
    spareCards,
    customerDefaultId: isCustomerDefault ? customerDefault.id : null,
    subscriptionKnown: subscriptionLookup.known,
  }
}

// Only one backup at a time: an older spare card must never come back as the backup.
async function detachSpareCards(c: Context, ctx: InAppBillingContext, spareCards: Stripe.PaymentMethod[], keepId?: string) {
  await Promise.all(spareCards.filter(paymentMethod => paymentMethod.id !== keepId).map(async (paymentMethod) => {
    try {
      await ctx.stripe.paymentMethods.detach(paymentMethod.id)
    }
    catch (error) {
      cloudlogErr({ requestId: c.get('requestId'), message: 'detachSpareCards', customerId: ctx.customerId, paymentMethodId: paymentMethod.id, error })
    }
  }))
}

export async function getSavedCards(c: Context, ctx: InAppBillingContext): Promise<SavedCards> {
  const { defaultPaymentMethod, backupPaymentMethod } = await findSavedPaymentMethods(c, ctx.stripe, ctx.customerId)
  return { card: toCardSummary(defaultPaymentMethod), backupCard: toCardSummary(backupPaymentMethod) }
}

/** True when a subscription invoice is settled and safe to prorate on plan changes. */
export function isSubscriptionInvoicePaid(
  invoice: Pick<Stripe.Invoice, 'status' | 'amount_remaining'> | null | undefined,
): boolean {
  if (!invoice)
    return false
  if (invoiceAwaitingPayment(invoice.status))
    return false
  if (typeof invoice.amount_remaining === 'number' && invoice.amount_remaining > 0)
    return false
  return invoice.status === 'paid'
}

async function resolveLatestSubscriptionInvoice(stripe: Stripe, subscription: Stripe.Subscription): Promise<Stripe.Invoice | null> {
  const latest = subscription.latest_invoice
  if (!latest)
    return null
  if (typeof latest !== 'string')
    return latest
  return await stripe.invoices.retrieve(latest, {}, billingRequestOptions)
}

async function hasUnpaidSubscriptionPeriod(stripe: Stripe, subscription: Stripe.Subscription): Promise<boolean> {
  const latestInvoice = await resolveLatestSubscriptionInvoice(stripe, subscription)
  if (!isSubscriptionInvoicePaid(latestInvoice))
    return true
  const openInvoices = await stripe.invoices.list({ subscription: subscription.id, status: 'open', limit: 1 }, billingRequestOptions)
  return openInvoices.data.length > 0
}

export async function getSubscriptionSummary(c: Context, ctx: InAppBillingContext): Promise<SubscriptionSummary | null> {
  const subscriptionId = await getActiveSubscriptionId(c, ctx.customerId)
  if (!subscriptionId)
    return null
  try {
    const subscription = await ctx.stripe.subscriptions.retrieve(subscriptionId, { expand: ['latest_invoice'] })
    const periodEnd = Math.max(0, ...subscription.items.data.map(item => item.current_period_end ?? 0))
    const cancelAt = subscription.cancel_at ?? await activeScheduleCancelAt(ctx.stripe, subscription)
    const pausedUntil = toIso(subscription.pause_collection?.resumes_at)
    const licensedItems = subscription.items.data.filter(item => item.price?.recurring?.usage_type !== 'metered')
    const rawInterval = licensedItems[0]?.price?.recurring?.interval
    const interval: 'month' | 'year' | null = rawInterval === 'month' || rawInterval === 'year' ? rawInterval : null
    let canSwitchToYearly = subscription.status === 'active'
      && !subscription.cancel_at_period_end
      && !cancelAt
      && !subscription.pause_collection
      && !subscription.schedule
      && licensedItems.length === 1
      && interval === 'month'
      && licensedItems[0]?.price?.recurring?.interval_count === 1
    if (canSwitchToYearly)
      canSwitchToYearly = isSubscriptionInvoicePaid(await resolveLatestSubscriptionInvoice(ctx.stripe, subscription))
    return {
      ...((subscription.cancel_at_period_end || cancelAt) && subscription.metadata?.[CURRENCY_TRANSITION_KEY] ? { pendingCurrency: subscription.metadata[CURRENCY_TRANSITION_KEY] } : {}),
      status: subscription.status,
      cancelAtPeriodEnd: subscription.cancel_at_period_end,
      cancelAt: toIso(cancelAt),
      currentPeriodEnd: toIso(periodEnd),
      ...(interval ? { interval } : {}),
      canSwitchToYearly,
      ...(pausedUntil ? { pausedUntil } : {}),
    }
  }
  catch (error) {
    cloudlogErr({ requestId: c.get('requestId'), message: 'getSubscriptionSummary', subscriptionId, error })
    return null
  }
}

export async function listInvoices(ctx: InAppBillingContext, limit = 24): Promise<InvoiceListItem[]> {
  const invoices = await ctx.stripe.invoices.list({ customer: ctx.customerId, limit })
  return invoices.data
    .filter(invoice => invoice.status !== 'draft' && !!invoice.id)
    .map(invoice => ({
      id: invoice.id!,
      number: invoice.number ?? null,
      created: toIso(invoice.created)!,
      total: invoice.total,
      amountDue: invoice.amount_remaining ?? invoice.amount_due,
      currency: invoice.currency,
      status: invoice.status ?? null,
      pdfUrl: invoice.invoice_pdf ?? null,
    }))
}

export async function getOpenInvoiceSummary(c: Context, ctx: InAppBillingContext): Promise<OpenInvoiceSummary | null> {
  const invoice = await findLatestOpenSubscriptionInvoice(c, ctx.customerId, ctx.billingAccount)
  if (!invoice?.id)
    return null
  let paymentProcessing = false
  try {
    const paymentIntent = await getSubscriptionInvoicePaymentIntent(ctx.stripe, invoice.id)
    paymentProcessing = isSubscriptionInvoicePaymentProcessing(paymentIntent)
  }
  catch (error) {
    cloudlogErr({ requestId: c.get('requestId'), message: 'getOpenInvoiceSummary payment intent', customerId: ctx.customerId, invoiceId: invoice.id, error })
  }
  return {
    id: invoice.id,
    amountDue: invoice.amount_remaining ?? invoice.amount_due,
    currency: invoice.currency,
    ...(paymentProcessing ? { paymentProcessing: true } : {}),
  }
}

export async function createCardSetupIntent(ctx: InAppBillingContext) {
  const publishableKey = requirePublishableKey(ctx)
  const setupIntent = await ctx.stripe.setupIntents.create({
    customer: ctx.customerId,
    // Renewals and credit auto top-up charge the card without the user present.
    usage: 'off_session',
    payment_method_types: ['card'],
  })
  return { clientSecret: setupIntent.client_secret, publishableKey }
}

async function resolveConfirmedPaymentMethodId(ctx: InAppBillingContext, intentId: string) {
  if (/^seti_\w+$/.test(intentId)) {
    const setupIntent = await ctx.stripe.setupIntents.retrieve(intentId)
    if (setupIntent.customer !== ctx.customerId || setupIntent.status !== 'succeeded')
      throw simpleError('invalid_setup_intent', 'Card setup is not complete')
    return typeof setupIntent.payment_method === 'string' ? setupIntent.payment_method : setupIntent.payment_method?.id ?? null
  }
  if (/^pi_\w+$/.test(intentId)) {
    const paymentIntent = await ctx.stripe.paymentIntents.retrieve(intentId)
    if (paymentIntent.customer !== ctx.customerId || paymentIntent.status !== 'succeeded')
      throw simpleError('invalid_payment_intent', 'Payment is not complete')
    return typeof paymentIntent.payment_method === 'string' ? paymentIntent.payment_method : paymentIntent.payment_method?.id ?? null
  }
  throw simpleError('invalid_intent_id', 'Invalid intent id')
}

// default: renewals, retries and auto top-up use it. backup: charged only when the default fails.
export async function savePaymentMethodFromIntent(c: Context, ctx: InAppBillingContext, intentId: string, role: PaymentMethodRole = 'default') {
  const paymentMethodId = await resolveConfirmedPaymentMethodId(ctx, intentId)
  if (!paymentMethodId)
    throw simpleError('missing_payment_method', 'No card was saved')
  const paymentMethod = await ctx.stripe.paymentMethods.retrieve(paymentMethodId)
  // Backup path resolves subscription role first so an unknown lookup never attaches or detaches.
  const backupCards = role === 'backup'
    ? await findSavedPaymentMethods(c, ctx.stripe, ctx.customerId, paymentMethodId)
    : null
  if (backupCards && !backupCards.subscriptionKnown)
    throw simpleError('subscription_lookup_unknown', 'Subscription payment method is temporarily unknown')
  if (paymentMethod.customer !== ctx.customerId)
    await ctx.stripe.paymentMethods.attach(paymentMethodId, { customer: ctx.customerId })
  if (backupCards) {
    const { defaultPaymentMethod, isCustomerDefault, spareCards } = backupCards
    if (defaultPaymentMethod && defaultPaymentMethod.id !== paymentMethodId) {
      const fingerprint = paymentMethod.card?.fingerprint
      if (fingerprint && fingerprint === defaultPaymentMethod.card?.fingerprint) {
        // The same physical card cannot back itself up.
        await ctx.stripe.paymentMethods.detach(paymentMethodId)
        throw simpleError('backup_same_as_primary', 'This card is already your main card')
      }
      // Pin the current primary so the newer backup can never be mistaken for it.
      if (!isCustomerDefault)
        await ctx.stripe.customers.update(ctx.customerId, { invoice_settings: { default_payment_method: defaultPaymentMethod.id } })
      await detachSpareCards(c, ctx, spareCards, paymentMethodId)
      cloudlog({ requestId: c.get('requestId'), message: 'in-app backup card saved', customerId: ctx.customerId, paymentMethodId })
      return toCardSummary(paymentMethod)
    }
    // Nothing to back up: the card becomes the primary.
  }
  await ctx.stripe.customers.update(ctx.customerId, { invoice_settings: { default_payment_method: paymentMethodId } })
  const subscriptionId = await getActiveSubscriptionId(c, ctx.customerId)
  if (subscriptionId) {
    try {
      await ctx.stripe.subscriptions.update(subscriptionId, { default_payment_method: paymentMethodId })
    }
    catch (error) {
      // The customer default still applies; a subscription-level default would only override it.
      cloudlogErr({ requestId: c.get('requestId'), message: 'setDefaultPaymentMethod subscription update', subscriptionId, error })
    }
  }
  return toCardSummary(paymentMethod)
}

export function parsePaymentMethodRole(value: unknown): PaymentMethodRole {
  if (value === undefined || value === null || value === 'default')
    return 'default'
  if (value === 'backup')
    return 'backup'
  throw simpleError('invalid_payment_method_role', 'Role must be default or backup')
}

// Only the backup can be removed: the default keeps renewals working.
export async function removeBackupCard(c: Context, ctx: InAppBillingContext, paymentMethodId: string) {
  const { backupPaymentMethod, spareCards, customerDefaultId, subscriptionKnown } = await findSavedPaymentMethods(c, ctx.stripe, ctx.customerId)
  // Refuse until the subscription default is verified: an unknown lookup can mislabel it as backup.
  if (!subscriptionKnown)
    throw simpleError('subscription_lookup_unknown', 'Subscription payment method is temporarily unknown')
  if (!backupPaymentMethod || backupPaymentMethod.id !== paymentMethodId || paymentMethodId === customerDefaultId)
    throw simpleError('invalid_payment_method', 'This card is not the backup card')
  await ctx.stripe.paymentMethods.detach(paymentMethodId)
  // Older spare cards would otherwise become the next backup and keep fallback charging on.
  await detachSpareCards(c, ctx, spareCards, paymentMethodId)
  cloudlog({ requestId: c.get('requestId'), message: 'in-app backup card removed', customerId: ctx.customerId, paymentMethodId })
  return await getSavedCards(c, ctx)
}

export interface FailedAttempt {
  chargeId?: string | null
  paymentMethodId?: string | null
}

export type BackupChargeResult = 'paid' | 'declined' | 'no_backup' | 'failed_card_is_backup'

function isCardError(error: unknown) {
  return !!error && typeof error === 'object' && 'type' in error && error.type === 'StripeCardError'
}

// Charges an open renewal with the backup card after the default was declined. Card declines are a
// result; any other Stripe error is thrown, since the outcome is unknown and the caller must retry.
// The key is scoped to the failed charge: the webhook and Pay now share one backup charge per attempt,
// and a later failed attempt (a new charge) is still eligible.
export async function payInvoiceWithBackupCard(c: Context, stripe: Stripe, customerId: string, invoiceId: string, attempt: FailedAttempt = {}): Promise<BackupChargeResult> {
  const { backupPaymentMethod, subscriptionKnown } = await findSavedPaymentMethods(c, stripe, customerId)
  // Unknown lookup: do not treat as no_backup (that would skip the webhook retry and send dunning).
  if (!subscriptionKnown)
    throw simpleError('subscription_lookup_unknown', 'Subscription payment method is temporarily unknown')
  if (!backupPaymentMethod)
    return 'no_backup'
  // A failed backup charge fires charge.failed again: never retry the card that just failed.
  if (backupPaymentMethod.id === attempt.paymentMethodId)
    return 'failed_card_is_backup'
  const options = attempt.chargeId ? { idempotencyKey: `capgo-backup-${invoiceId}-${attempt.chargeId}` } : undefined
  try {
    const paid = await stripe.invoices.pay(invoiceId, { payment_method: backupPaymentMethod.id, off_session: true }, options)
    cloudlog({ requestId: c.get('requestId'), message: 'backup card charged', customerId, invoiceId, status: paid.status })
    return paid.status === 'paid' ? 'paid' : 'declined'
  }
  catch (error) {
    if (!isCardError(error))
      throw error
    cloudlog({ requestId: c.get('requestId'), message: 'backup card declined', customerId, invoiceId, code: getStripeErrorCode(error) })
    return 'declined'
  }
}

function getStripeErrorChargeId(error: unknown) {
  return error && typeof error === 'object' && 'charge' in error && typeof error.charge === 'string' ? error.charge : null
}

function getStripeErrorPaymentMethodId(error: unknown) {
  if (!error || typeof error !== 'object' || !('payment_method' in error))
    return null
  const paymentMethod = error.payment_method
  if (typeof paymentMethod === 'string')
    return paymentMethod
  if (paymentMethod && typeof paymentMethod === 'object' && 'id' in paymentMethod && typeof paymentMethod.id === 'string')
    return paymentMethod.id
  return null
}

function paymentMethodIdFromIntent(paymentIntent: Stripe.PaymentIntent | null) {
  if (!paymentIntent?.payment_method)
    return null
  return typeof paymentIntent.payment_method === 'string' ? paymentIntent.payment_method : paymentIntent.payment_method.id
}

export function parseCancelFeedback(value: unknown): CancelFeedback {
  if (typeof value === 'string' && (CANCEL_FEEDBACK_VALUES as readonly string[]).includes(value))
    return value as CancelFeedback
  throw simpleError('invalid_cancel_reason', 'A valid cancellation reason is required', { allowed: CANCEL_FEEDBACK_VALUES })
}

export function parseCancelComment(value: unknown) {
  if (value === undefined || value === null)
    return undefined
  if (typeof value !== 'string')
    throw simpleError('invalid_cancel_comment', 'Comment must be a string')
  const trimmed = value.trim()
  return trimmed ? trimmed.slice(0, MAX_CANCEL_COMMENT_LENGTH) : undefined
}

async function requireActiveSubscriptionId(c: Context, ctx: InAppBillingContext) {
  const subscriptionId = await getActiveSubscriptionId(c, ctx.customerId)
  if (!subscriptionId)
    throw simpleError('no_active_subscription', 'No active subscription')
  return subscriptionId
}

function isScheduleCancellationUpdateError(error: unknown) {
  if (!error || typeof error !== 'object')
    return false
  if ('type' in error && typeof error.type === 'string' && error.type !== 'StripeInvalidRequestError')
    return false
  const message = 'message' in error && typeof error.message === 'string' ? error.message : ''
  return /managed by the subscription schedule/i.test(message) && /cancel(?:l)?ation/i.test(message)
}

function scheduleIdRef(value: string | { id: string } | null | undefined) {
  return typeof value === 'string' ? value : value?.id
}

// Stripe only mirrors a schedule cancellation onto subscription.cancel_at once the
// schedule enters its final phase; read the final phase end_date when an active
// schedule attached to this subscription already has end_behavior='cancel'.
async function activeScheduleCancelAt(stripe: Stripe, subscription: Stripe.Subscription): Promise<number | null> {
  const scheduleId = scheduleIdRef(subscription.schedule)
  if (!scheduleId)
    return null
  const schedule = await stripe.subscriptionSchedules.retrieve(scheduleId, {}, billingRequestOptions)
  const owner = scheduleIdRef(schedule.subscription)
  if (schedule.status !== 'active' || schedule.end_behavior !== 'cancel' || owner !== subscription.id)
    return null
  return schedule.phases?.at(-1)?.end_date ?? null
}

function phaseDiscountParam(discount: Stripe.SubscriptionSchedule.Phase.Discount): Stripe.SubscriptionScheduleUpdateParams.Phase.Discount | null {
  const discountId = scheduleIdRef(discount.discount)
  if (discountId)
    return { discount: discountId }
  const couponId = scheduleIdRef(discount.coupon)
  if (couponId)
    return { coupon: couponId }
  const promoId = scheduleIdRef(discount.promotion_code)
  if (promoId)
    return { promotion_code: promoId }
  return null
}

function toAddInvoiceItemParam(item: Stripe.SubscriptionSchedule.Phase.AddInvoiceItem): Stripe.SubscriptionScheduleUpdateParams.Phase.AddInvoiceItem | null {
  const price = scheduleIdRef(item.price)
  if (!price)
    return null
  const discounts = (item.discounts ?? [])
    .map(phaseDiscountParam)
    .filter((discount): discount is Stripe.SubscriptionScheduleUpdateParams.Phase.Discount => discount !== null)
  const taxRates = item.tax_rates?.map(rate => scheduleIdRef(rate)).filter((id): id is string => !!id)
  const period = item.period
    ? {
        start: {
          type: item.period.start.type,
          ...(item.period.start.timestamp != null ? { timestamp: item.period.start.timestamp } : {}),
        },
        end: {
          type: item.period.end.type,
          ...(item.period.end.timestamp != null ? { timestamp: item.period.end.timestamp } : {}),
        },
      }
    : undefined
  return {
    price,
    ...(item.quantity == null ? {} : { quantity: item.quantity }),
    ...(item.discountable == null ? {} : { discountable: item.discountable }),
    ...(discounts.length ? { discounts } : {}),
    ...(taxRates?.length ? { tax_rates: taxRates } : {}),
    ...(item.metadata ? { metadata: item.metadata } : {}),
    ...(period ? { period } : {}),
  }
}

function toPhaseInvoiceSettingsParam(settings: Stripe.SubscriptionSchedule.Phase.InvoiceSettings | null | undefined): Stripe.SubscriptionScheduleUpdateParams.Phase.InvoiceSettings | undefined {
  if (!settings)
    return undefined
  const accountTaxIds = settings.account_tax_ids?.map(id => scheduleIdRef(id)).filter((id): id is string => !!id)
  const issuer = settings.issuer
    ? {
        type: settings.issuer.type,
        ...(settings.issuer.account ? { account: scheduleIdRef(settings.issuer.account) } : {}),
      }
    : undefined
  const result: Stripe.SubscriptionScheduleUpdateParams.Phase.InvoiceSettings = {
    ...(settings.days_until_due != null ? { days_until_due: settings.days_until_due } : {}),
    ...(accountTaxIds?.length ? { account_tax_ids: accountTaxIds } : {}),
    ...(issuer ? { issuer } : {}),
  }
  return Object.keys(result).length ? result : undefined
}

function toPhaseBillingThresholdsParam(thresholds: Stripe.SubscriptionSchedule.Phase.BillingThresholds | null | undefined): Stripe.SubscriptionScheduleUpdateParams.Phase.BillingThresholds | undefined {
  if (!thresholds)
    return undefined
  const result: Stripe.SubscriptionScheduleUpdateParams.Phase.BillingThresholds = {
    ...(thresholds.amount_gte != null ? { amount_gte: thresholds.amount_gte } : {}),
    ...(thresholds.reset_billing_cycle_anchor != null ? { reset_billing_cycle_anchor: thresholds.reset_billing_cycle_anchor } : {}),
  }
  return Object.keys(result).length ? result : undefined
}

function toScheduleCancelPhase(
  sourcePhase: Stripe.SubscriptionSchedule.Phase,
  endDate: number,
  isFirst: boolean,
  fallbackCurrency: string,
  now: number,
): Stripe.SubscriptionScheduleUpdateParams.Phase {
  const trialEnd = sourcePhase.trial_end
  const trialParams = trialEnd && trialEnd > now
    ? (trialEnd < endDate ? { trial_end: trialEnd } : { trial: true })
    : {}
  const hasTrial = 'trial' in trialParams || 'trial_end' in trialParams
  const defaultPaymentMethod = scheduleIdRef(sourcePhase.default_payment_method)
  const defaultTaxRates = sourcePhase.default_tax_rates?.map(rate => scheduleIdRef(rate)).filter((id): id is string => !!id)
  const discounts = (sourcePhase.discounts ?? [])
    .map(phaseDiscountParam)
    .filter((discount): discount is Stripe.SubscriptionScheduleUpdateParams.Phase.Discount => discount !== null)
  const addInvoiceItems = (sourcePhase.add_invoice_items ?? [])
    .map(toAddInvoiceItemParam)
    .filter((item): item is Stripe.SubscriptionScheduleUpdateParams.Phase.AddInvoiceItem => item !== null)
  const billingThresholds = toPhaseBillingThresholdsParam(sourcePhase.billing_thresholds)
  const invoiceSettings = toPhaseInvoiceSettingsParam(sourcePhase.invoice_settings)
  const onBehalfOf = scheduleIdRef(sourcePhase.on_behalf_of)
  const transferDestination = scheduleIdRef(sourcePhase.transfer_data?.destination)
  const automaticTax = sourcePhase.automatic_tax
    ? {
        enabled: sourcePhase.automatic_tax.enabled,
        ...(sourcePhase.automatic_tax.liability
          ? {
              liability: {
                type: sourcePhase.automatic_tax.liability.type,
                ...(sourcePhase.automatic_tax.liability.account ? { account: scheduleIdRef(sourcePhase.automatic_tax.liability.account) } : {}),
              },
            }
          : {}),
      }
    : undefined
  const items: Stripe.SubscriptionScheduleUpdateParams.Phase.Item[] = sourcePhase.items.map((item) => {
    const price = scheduleIdRef(item.price)
    const itemDiscounts = (item.discounts ?? [])
      .map(phaseDiscountParam)
      .filter((discount): discount is Stripe.SubscriptionScheduleUpdateParams.Phase.Discount => discount !== null)
    const taxRates = item.tax_rates?.map(rate => scheduleIdRef(rate)).filter((id): id is string => !!id)
    return {
      price: price!,
      ...(item.quantity == null ? {} : { quantity: item.quantity }),
      ...(taxRates?.length ? { tax_rates: taxRates } : {}),
      ...(itemDiscounts.length ? { discounts: itemDiscounts } : {}),
      ...(item.metadata ? { metadata: item.metadata } : {}),
      ...(item.billing_thresholds?.usage_gte != null ? { billing_thresholds: { usage_gte: item.billing_thresholds.usage_gte } } : {}),
    }
  })
  return {
    ...(isFirst ? { start_date: sourcePhase.start_date } : {}),
    end_date: endDate,
    currency: sourcePhase.currency ?? fallbackCurrency,
    billing_cycle_anchor: isFirst || hasTrial ? 'automatic' : (sourcePhase.billing_cycle_anchor ?? 'automatic'),
    proration_behavior: isFirst ? 'none' : (sourcePhase.proration_behavior ?? 'none'),
    metadata: { ...(sourcePhase.metadata ?? {}), ...clearCurrencyTransition },
    ...(defaultTaxRates ? { default_tax_rates: defaultTaxRates } : {}),
    discounts,
    items,
    ...(addInvoiceItems.length ? { add_invoice_items: addInvoiceItems } : {}),
    ...(sourcePhase.application_fee_percent != null ? { application_fee_percent: sourcePhase.application_fee_percent } : {}),
    ...(billingThresholds ? { billing_thresholds: billingThresholds } : {}),
    ...(sourcePhase.collection_method ? { collection_method: sourcePhase.collection_method } : {}),
    ...(defaultPaymentMethod ? { default_payment_method: defaultPaymentMethod } : {}),
    ...(sourcePhase.description ? { description: sourcePhase.description } : {}),
    ...(automaticTax ? { automatic_tax: automaticTax } : {}),
    ...(invoiceSettings ? { invoice_settings: invoiceSettings } : {}),
    ...(onBehalfOf ? { on_behalf_of: onBehalfOf } : {}),
    ...(transferDestination
      ? {
          transfer_data: {
            destination: transferDestination,
            ...(sourcePhase.transfer_data?.amount_percent != null ? { amount_percent: sourcePhase.transfer_data.amount_percent } : {}),
          },
        }
      : {}),
    ...trialParams,
  }
}

// Stripe rejects cancel_at_period_end on any subscription controlled by a schedule.
// Currency replacement discount schedules are updated first (to preserve discount
// expiry boundaries) and trial plan schedules are released (they have no future
// phases). Any other active schedule (such as a scheduled downgrade/plan change)
// is updated in-place in a single atomic Stripe write so cancellation at period end
// is never lost if a later lock assertion or feedback write fails.
async function cancelManagedSchedule(c: Context, stripe: Stripe, subscriptionId: string, assertHeld: () => Promise<void>): Promise<boolean> {
  const subscription = await stripe.subscriptions.retrieve(subscriptionId, {}, billingRequestOptions)
  const scheduleId = scheduleIdRef(subscription.schedule)
  if (!scheduleId)
    return false
  const schedule = await stripe.subscriptionSchedules.retrieve(scheduleId, {}, billingRequestOptions)
  if (schedule.metadata?.[CURRENCY_REPLACES_KEY] || schedule.status !== 'active' || !schedule.current_phase)
    return false
  const currentPhaseIndex = schedule.phases?.findIndex(phase => phase.start_date === schedule.current_phase!.start_date) ?? -1
  if (currentPhaseIndex < 0)
    return false
  const currentPhase = schedule.phases[currentPhaseIndex]!
  // Build replacement phases from the same schedule snapshot that identifies
  // `current_phase` so a phase transition between reading `subscription` and
  // `schedule` can never pair the new phase dates with obsolete prices.
  let periodEnd = Math.max(0, ...subscription.items.data.map(item => item.current_period_end ?? 0))
  if (periodEnd <= currentPhase.start_date) {
    const freshSubscription = await stripe.subscriptions.retrieve(subscriptionId, {}, billingRequestOptions)
    periodEnd = Math.max(0, ...freshSubscription.items.data.map(item => item.current_period_end ?? 0))
  }
  const cancelAt = periodEnd > currentPhase.start_date ? periodEnd : currentPhase.end_date
  // Preserve every scheduled phase up through the paid billing-period end so an
  // intermediate phase boundary (e.g. mid-period discount expiry) never cuts the
  // paid period short, while dropping phases that start at or after renewal.
  const phasesToKeep = schedule.phases.slice(currentPhaseIndex).filter(phase => phase.start_date < cancelAt)
  if (!phasesToKeep.length || phasesToKeep.some(phase => !phase.items?.length || phase.items.some(item => !scheduleIdRef(item.price))))
    return false
  const now = Math.floor(Date.now() / 1000)
  const phases = phasesToKeep.map((sourcePhase, index) => toScheduleCancelPhase(
    sourcePhase,
    index === phasesToKeep.length - 1 ? cancelAt : sourcePhase.end_date,
    index === 0,
    subscription.currency,
    now,
  ))
  await assertHeld()
  try {
    await stripe.subscriptionSchedules.update(scheduleId, {
      end_behavior: 'cancel',
      proration_behavior: 'none',
      phases,
    }, billingRequestOptions)
  }
  catch (error) {
    // A concurrent caller may have released or completed the schedule first.
    const latest = await stripe.subscriptionSchedules.retrieve(scheduleId, {}, billingRequestOptions)
    if (latest.status === 'active' || latest.status === 'not_started')
      throw error
    return false
  }
  cloudlog({ requestId: c.get('requestId'), message: 'subscription schedule canceled at period end', subscriptionId, scheduleId })
  return true
}

// Resume a non-currency, non-trial subscription schedule without dropping its future phases.
async function resumeManagedSchedule(c: Context, stripe: Stripe, subscriptionId: string, assertHeld: () => Promise<void>): Promise<boolean> {
  const subscription = await stripe.subscriptions.retrieve(subscriptionId, {}, billingRequestOptions)
  const scheduleId = typeof subscription.schedule === 'string' ? subscription.schedule : subscription.schedule?.id
  if (!scheduleId)
    return false
  const schedule = await stripe.subscriptionSchedules.retrieve(scheduleId, {}, billingRequestOptions)
  if (schedule.metadata?.[CURRENCY_REPLACES_KEY] || (schedule.status !== 'active' && schedule.status !== 'not_started'))
    return false
  if (schedule.end_behavior === 'cancel') {
    await assertHeld()
    try {
      await stripe.subscriptionSchedules.update(scheduleId, { end_behavior: 'release' }, billingRequestOptions)
    }
    catch (error) {
      // A concurrent caller may have released or completed the schedule first.
      const latest = await stripe.subscriptionSchedules.retrieve(scheduleId, {}, billingRequestOptions)
      if (latest.status === 'active' || latest.status === 'not_started')
        throw error
      return false
    }
    cloudlog({ requestId: c.get('requestId'), message: 'subscription schedule resumed', subscriptionId, scheduleId })
  }
  return true
}

// Ends at period end, like the portal did; the reason is kept on the Stripe subscription.
// expectedSubscriptionId: cancel only that subscription (the one a save offer checked);
// it is compared under the billing lock, where replacement subscriptions are created.
export async function scheduleSubscriptionCancel(c: Context, ctx: InAppBillingContext, feedback: CancelFeedback, comment?: string, expectedSubscriptionId?: string) {
  const subscriptionId = await requireActiveSubscriptionId(c, ctx)
  await withBillingProfileLock(c, ctx.billingAccount, ctx.customerId, async (assertHeld) => {
    await assertHeld()
    if (expectedSubscriptionId && (subscriptionId !== expectedSubscriptionId || await requireActiveSubscriptionId(c, ctx) !== expectedSubscriptionId))
      throw simpleError('subscription_changed', 'The subscription changed; nothing was canceled')
    let scheduled = await updateCurrencyDiscountSchedule(ctx.stripe, subscriptionId, true, assertHeld, { metadata: clearCurrencyTransition })
    if (!scheduled) {
      await releaseTrialPlanSchedule(c, ctx.stripe, subscriptionId)
      scheduled = await cancelManagedSchedule(c, ctx.stripe, subscriptionId, assertHeld)
    }
    await assertHeld()
    try {
      await ctx.stripe.subscriptions.update(subscriptionId, {
        ...(scheduled ? {} : { cancel_at_period_end: true }),
        metadata: clearCurrencyTransition,
        cancellation_details: { feedback, ...(comment ? { comment } : {}) },
      })
    }
    catch (error) {
      if (!scheduled || !isScheduleCancellationUpdateError(error))
        throw error
      // The schedule update already set end_behavior=cancel and cleared transition metadata.
      cloudlog({ requestId: c.get('requestId'), message: 'subscription cancellation details skipped for scheduled subscription', customerId: ctx.customerId, subscriptionId })
    }
  })
  cloudlog({ requestId: c.get('requestId'), message: 'in-app subscription cancel scheduled', customerId: ctx.customerId, subscriptionId, feedback })
  await syncSubscriptionData(c, ctx.customerId, subscriptionId)
  return await getSubscriptionSummary(c, ctx)
}

/** Switches an active monthly single-item subscription to the annual (2 months free) price of the same plan. */
export async function switchSubscriptionToYearly(c: Context, ctx: InAppBillingContext) {
  const subscriptionId = await requireActiveSubscriptionId(c, ctx)
  let planName = ''
  await withBillingProfileLock(c, ctx.billingAccount, ctx.customerId, async (assertHeld) => {
    const current = await ctx.stripe.subscriptions.retrieve(subscriptionId, { expand: ['latest_invoice'] }, billingRequestOptions)
    if (current.status !== 'active' || current.cancel_at_period_end || current.cancel_at || current.pause_collection || current.schedule)
      throw simpleError('yearly_switch_unavailable', 'This subscription cannot switch to yearly billing directly')
    const licensedItems = current.items.data.filter(item => item.price.recurring?.usage_type !== 'metered')
    if (licensedItems.length !== 1)
      throw simpleError('yearly_switch_unavailable', 'This subscription cannot switch to yearly billing directly')
    const item = licensedItems[0]!
    if (item.price.recurring?.interval !== 'month' || item.price.recurring?.interval_count !== 1)
      throw simpleError('yearly_switch_unavailable', 'Only monthly subscriptions can switch to yearly billing')
    // Stripe credits unused time on the current period even if its invoice is unpaid; require a settled invoice first.
    if (await hasUnpaidSubscriptionPeriod(ctx.stripe, current))
      throw simpleError('yearly_switch_invoice_unpaid', 'Please pay your current invoice before switching to annual billing')
    const currentProductId = typeof item.price.product === 'string' ? item.price.product : item.price.product?.id
    if (!currentProductId)
      throw simpleError('yearly_switch_unavailable', 'Current plan could not be identified')
    const { data: plan } = await findPlanByProductId(c, currentProductId)
    if (!plan)
      throw simpleError('yearly_switch_unavailable', 'Current plan could not be identified')

    // Preserve any existing regional PPP tier the customer already pays on this plan.
    const existingTier = getRegionalPriceTier(plan.regional_price_ids, item.price.id)
    let yearlyPriceId: string
    try {
      yearlyPriceId = (existingTier ? getRegionalPlanPriceId(plan.regional_price_ids, existingTier, ctx.billingAccount, 'year') : null)
        ?? getPlanPriceId(plan, ctx.billingAccount, 'year')
    }
    catch {
      throw simpleError('yearly_switch_unavailable', 'Yearly billing is not available for this plan')
    }
    if (!yearlyPriceId)
      throw simpleError('yearly_switch_unavailable', 'Yearly billing is not available for this plan')
    planName = plan.name ?? ''

    await assertHeld()
    await ctx.stripe.subscriptions.update(subscriptionId, {
      items: [{ id: item.id, price: yearlyPriceId, quantity: item.quantity ?? 1 }],
      proration_behavior: 'create_prorations',
      payment_behavior: 'error_if_incomplete',
    }, billingRequestOptions)
  })
  cloudlog({ requestId: c.get('requestId'), message: 'in-app subscription switched to yearly', customerId: ctx.customerId, subscriptionId, planName })
  await syncSubscriptionData(c, ctx.customerId, subscriptionId)
  return { subscription: await getSubscriptionSummary(c, ctx), planName }
}

export function parsePauseMonths(value: unknown): 1 | 2 | 3 {
  if (value === 1 || value === 2 || value === 3)
    return value
  throw simpleError('invalid_pause_months', 'Pause duration must be 1, 2, or 3 months')
}

export function computePauseResumeUnix(months: 1 | 2 | 3, now = new Date()): number {
  const resume = new Date(now.getTime())
  resume.setUTCMonth(resume.getUTCMonth() + months)
  return Math.floor(resume.getTime() / 1000)
}

/** True when every subscription item bills monthly (interval='month', interval_count=1) with at least one licensed item. */
export function isMonthlySubscription(subscription: Pick<Stripe.Subscription, 'items'>): boolean {
  const licensedItems = subscription.items.data.filter(item => item.price?.recurring?.usage_type !== 'metered')
  return licensedItems.length > 0
    && subscription.items.data.every(
      item => item.price?.recurring?.interval === 'month' && (item.price.recurring.interval_count ?? 1) === 1,
    )
}

/** Pauses billing collection on the active monthly subscription for 1-3 months via Stripe pause_collection. */
export async function pauseSubscription(c: Context, ctx: InAppBillingContext, months: 1 | 2 | 3) {
  const subscriptionId = await requireActiveSubscriptionId(c, ctx)
  const resumesAt = computePauseResumeUnix(months)
  await withBillingProfileLock(c, ctx.billingAccount, ctx.customerId, async (assertHeld) => {
    const current = await ctx.stripe.subscriptions.retrieve(subscriptionId, {}, billingRequestOptions)
    if (current.status !== 'active' || current.cancel_at_period_end || current.cancel_at)
      throw simpleError('subscription_not_pausable', 'This subscription cannot be paused right now')
    if (current.schedule)
      throw simpleError('subscription_not_pausable', 'Scheduled subscriptions cannot be paused directly')
    if (!isMonthlySubscription(current))
      throw simpleError('pause_monthly_only', 'Subscription pause is only available for monthly plans')
    await assertHeld()
    await ctx.stripe.subscriptions.update(subscriptionId, {
      pause_collection: { behavior: 'void', resumes_at: resumesAt },
    }, billingRequestOptions)
  })
  cloudlog({ requestId: c.get('requestId'), message: 'in-app subscription paused', customerId: ctx.customerId, subscriptionId, months, resumesAt })
  await syncSubscriptionData(c, ctx.customerId, subscriptionId)
  return await getSubscriptionSummary(c, ctx)
}

/** Downgrades an active single-item subscription to a lower-priced plan on the same billing interval. */
export async function downgradeSubscription(c: Context, ctx: InAppBillingContext, targetProductId: string) {
  if (!targetProductId || typeof targetProductId !== 'string')
    throw simpleError('invalid_target_plan', 'A valid target plan is required')
  const subscriptionId = await requireActiveSubscriptionId(c, ctx)
  let targetPlanName = ''
  await withBillingProfileLock(c, ctx.billingAccount, ctx.customerId, async (assertHeld) => {
    const current = await ctx.stripe.subscriptions.retrieve(subscriptionId, { expand: ['latest_invoice'] }, billingRequestOptions)
    if (current.status !== 'active' || current.cancel_at_period_end || current.cancel_at || current.schedule || current.pause_collection)
      throw simpleError('subscription_not_downgradable', 'This subscription cannot be downgraded directly')
    // Never prorate an unpaid subscription period (e.g., an active bank-transfer subscription
    // awaiting payment), or Stripe will credit unused time the customer has not paid for.
    if (await hasUnpaidSubscriptionPeriod(ctx.stripe, current))
      throw simpleError('subscription_unpaid_invoice', 'Please settle your pending invoice before downgrading your plan')
    const licensedItems = current.items.data.filter(item => item.price.recurring?.usage_type !== 'metered')
    if (licensedItems.length !== 1)
      throw simpleError('subscription_not_downgradable', 'This subscription cannot be downgraded directly')
    const item = licensedItems[0]!
    const interval = item.price.recurring?.interval
    if ((interval !== 'month' && interval !== 'year') || item.price.recurring?.interval_count !== 1)
      throw simpleError('subscription_not_downgradable', 'This subscription cannot be downgraded directly')

    const currentProductId = typeof item.price.product === 'string' ? item.price.product : item.price.product?.id
    if (!currentProductId)
      throw simpleError('subscription_not_downgradable', 'Current plan could not be identified')
    const [{ data: currentPlan }, { data: targetPlan }] = await Promise.all([
      findPlanByProductId(c, currentProductId),
      findPlanByProductId(c, targetProductId),
    ])
    if (!currentPlan || !targetPlan || Number(targetPlan.price_m) >= Number(currentPlan.price_m))
      throw simpleError('invalid_target_plan', 'Target plan must be a lower tier than your current plan')
    const resolvedTargetProductId = getPlanProductId(targetPlan, ctx.billingAccount)
    if (resolvedTargetProductId !== targetProductId)
      throw simpleError('invalid_target_plan', 'Target plan is not available for this billing account')

    const tier = targetPlan.regional_price_ids ? await getTrialPriceTier(c, ctx).catch(() => FULL_PRICE_TIER) : FULL_PRICE_TIER
    const targetPriceId = getRegionalPlanPriceId(targetPlan.regional_price_ids, tier, ctx.billingAccount, interval)
      ?? getPlanPriceId(targetPlan, ctx.billingAccount, interval)
    targetPlanName = targetPlan.name ?? ''

    await assertHeld()
    await ctx.stripe.subscriptions.update(subscriptionId, {
      items: [{ id: item.id, price: targetPriceId, quantity: item.quantity ?? 1 }],
      proration_behavior: 'create_prorations',
    }, billingRequestOptions)
  })
  cloudlog({ requestId: c.get('requestId'), message: 'in-app subscription downgraded', customerId: ctx.customerId, subscriptionId, targetProductId, targetPlanName })
  await syncSubscriptionData(c, ctx.customerId, subscriptionId)
  return { subscription: await getSubscriptionSummary(c, ctx), planName: targetPlanName }
}

export async function resumeSubscription(c: Context, ctx: InAppBillingContext) {
  const subscriptionId = await requireActiveSubscriptionId(c, ctx)
  await withBillingProfileLock(c, ctx.billingAccount, ctx.customerId, async (assertHeld) => {
    const existing = await ctx.stripe.subscriptions.retrieve(subscriptionId, {}, billingRequestOptions)
    const isPaused = !!existing?.pause_collection
    await releaseTrialPlanSchedule(c, ctx.stripe, subscriptionId)
    const scheduled = await updateCurrencyDiscountSchedule(ctx.stripe, subscriptionId, false, assertHeld, { metadata: clearCurrencyTransition })
      || await resumeManagedSchedule(c, ctx.stripe, subscriptionId, assertHeld)
    // Clear both cancel styles: period end, and an explicit cancel_at date (plus pause_collection when paused).
    await assertHeld()
    let subscription: Stripe.Subscription
    try {
      subscription = await ctx.stripe.subscriptions.update(subscriptionId, {
        ...(scheduled ? {} : { cancel_at: '', cancel_at_period_end: false }),
        ...(isPaused ? { pause_collection: '' } : {}),
        metadata: clearCurrencyTransition,
        cancellation_details: { feedback: '', comment: '' },
      }, billingRequestOptions)
    }
    catch (error) {
      if (!scheduled || !isScheduleCancellationUpdateError(error))
        throw error
      // Schedule-managed subscriptions may reject direct cancellation_details updates; still clear transition metadata.
      cloudlog({ requestId: c.get('requestId'), message: 'subscription cancellation details reset skipped for scheduled subscription', customerId: ctx.customerId, subscriptionId })
      await assertHeld()
      subscription = await ctx.stripe.subscriptions.update(subscriptionId, {
        metadata: clearCurrencyTransition,
      }, billingRequestOptions)
    }
    // Keeping the current plan also abandons a pending currency change.
    await assertHeld()
    await ctx.stripe.customers.update(ctx.customerId, { metadata: { [BILLING_CURRENCY_KEY]: subscription.currency } }, billingRequestOptions)
  })
  await syncBillingProfile(c, ctx)
  await syncSubscriptionData(c, ctx.customerId, subscriptionId)
  return await getSubscriptionSummary(c, ctx)
}

async function ensureInvoicePaymentIntentOffSession(ctx: InAppBillingContext, paymentIntent: Stripe.PaymentIntent) {
  if (paymentIntent.setup_future_usage === 'off_session'
    || !INVOICE_PAYMENT_INTENT_SETUP_FUTURE_USAGE_UPDATABLE.has(paymentIntent.status))
    return paymentIntent
  return await ctx.stripe.paymentIntents.update(paymentIntent.id, { setup_future_usage: 'off_session' })
}

function getInvoicePaymentIntent(ctx: InAppBillingContext, invoiceId: string) {
  return getSubscriptionInvoicePaymentIntent(ctx.stripe, invoiceId)
}

function assertPayableInvoicePaymentIntent(paymentIntent: Stripe.PaymentIntent | null) {
  if (!paymentIntent?.client_secret)
    throw simpleError('invoice_payment_unavailable', 'No payment is available for this invoice right now')
  if (paymentIntent.status === 'processing')
    throw simpleError('invoice_payment_processing', INVOICE_PAYMENT_PROCESSING_MESSAGE)
  if (paymentIntent.status === 'succeeded')
    throw simpleError('invoice_payment_succeeded', INVOICE_PAYMENT_SUCCEEDED_MESSAGE)
  if (paymentIntent.status === 'canceled')
    throw simpleError('invoice_payment_canceled', INVOICE_PAYMENT_CANCELED_MESSAGE)
  if (paymentIntent.status === 'requires_capture')
    throw simpleError('invoice_payment_requires_capture', INVOICE_PAYMENT_REQUIRES_CAPTURE_MESSAGE)
  return paymentIntent
}

function getStripeErrorCode(error: unknown) {
  return error && typeof error === 'object' && 'code' in error && typeof error.code === 'string' ? error.code : ''
}

function getStripeErrorMessage(error: unknown) {
  return error instanceof Error ? error.message : 'Payment failed'
}

function isCapgoError(error: unknown, errorCode: string) {
  if (!error || typeof error !== 'object' || !('cause' in error))
    return false
  const cause = error.cause
  return !!cause && typeof cause === 'object' && 'error' in cause && cause.error === errorCode
}

// Only after a real decline, and only while the invoice is still open.
async function tryBackupAfterDecline(c: Context, ctx: InAppBillingContext, invoiceId: string, attempt: FailedAttempt) {
  try {
    const invoice = await ctx.stripe.invoices.retrieve(invoiceId)
    if (invoice.status === 'paid')
      return true
    if (invoice.status !== 'open')
      return false
    // Exclude the card that just failed so Pay now cannot charge the backup against itself.
    const paymentMethodId = attempt.paymentMethodId ?? paymentMethodIdFromIntent(await getInvoicePaymentIntent(ctx, invoiceId))
    return await payInvoiceWithBackupCard(c, ctx.stripe, ctx.customerId, invoiceId, { chargeId: attempt.chargeId, paymentMethodId }) === 'paid'
  }
  catch (error) {
    // Let the caller surface a retryable lookup failure instead of the primary card decline.
    if (isCapgoError(error, 'subscription_lookup_unknown'))
      throw error
    cloudlogErr({ requestId: c.get('requestId'), message: 'in-app backup card fallback', customerId: ctx.customerId, invoiceId, error })
    return false
  }
}

// Retry the open renewal invoice with the default card; 3DS is finished client-side.
export async function payOpenInvoice(c: Context, ctx: InAppBillingContext): Promise<PayInvoiceResult> {
  const invoice = await findLatestOpenSubscriptionInvoice(c, ctx.customerId, ctx.billingAccount)
  if (!invoice?.id)
    return { status: 'paid' }
  try {
    const existingIntent = await getInvoicePaymentIntent(ctx, invoice.id)
    if (isSubscriptionInvoicePaymentProcessing(existingIntent))
      return { status: 'processing', message: INVOICE_PAYMENT_PROCESSING_MESSAGE }
    if (existingIntent?.status === 'succeeded')
      return { status: 'paid' }
    if (existingIntent?.status === 'requires_capture')
      return { status: 'processing', message: INVOICE_PAYMENT_REQUIRES_CAPTURE_MESSAGE }
  }
  catch (error) {
    cloudlogErr({ requestId: c.get('requestId'), message: 'in-app invoice pay pre-check', customerId: ctx.customerId, invoiceId: invoice.id, error })
  }
  try {
    const paid = await ctx.stripe.invoices.pay(invoice.id)
    if (paid.status === 'paid')
      return { status: 'paid' }
  }
  catch (error) {
    const code = getStripeErrorCode(error)
    cloudlog({ requestId: c.get('requestId'), message: 'in-app invoice pay failed', customerId: ctx.customerId, invoiceId: invoice.id, code })
    if (code !== 'invoice_payment_intent_requires_action') {
      if (isCardError(error) && await tryBackupAfterDecline(c, ctx, invoice.id, {
        chargeId: getStripeErrorChargeId(error),
        paymentMethodId: getStripeErrorPaymentMethodId(error),
      }))
        return { status: 'paid' }
      return { status: 'requires_payment_method', message: getStripeErrorMessage(error) }
    }
  }
  const paymentIntent = await getInvoicePaymentIntent(ctx, invoice.id)
  if (isSubscriptionInvoicePaymentProcessing(paymentIntent))
    return { status: 'processing', message: INVOICE_PAYMENT_PROCESSING_MESSAGE }
  if (paymentIntent?.status === 'requires_capture')
    return { status: 'processing', message: INVOICE_PAYMENT_REQUIRES_CAPTURE_MESSAGE }
  // Without Stripe.js there is no way to run 3DS here; ask for another card instead.
  if (paymentIntent?.status === 'requires_action' && paymentIntent.client_secret && ctx.publishableKey)
    return { status: 'requires_action', clientSecret: paymentIntent.client_secret, publishableKey: ctx.publishableKey }
  if (paymentIntent?.status === 'succeeded')
    return { status: 'paid' }
  if (paymentIntent?.status === 'canceled')
    return { status: 'requires_payment_method', message: INVOICE_PAYMENT_CANCELED_MESSAGE }
  return { status: 'requires_payment_method', message: paymentIntent?.last_payment_error?.message ?? 'Payment failed' }
}

// Lets the user pay the open invoice with a new card in one step (Payment Element).
export async function getOpenInvoicePaymentSecret(c: Context, ctx: InAppBillingContext) {
  const publishableKey = requirePublishableKey(ctx)
  const invoice = await findLatestOpenSubscriptionInvoice(c, ctx.customerId, ctx.billingAccount)
  if (!invoice?.id)
    return null
  const paymentIntent = assertPayableInvoicePaymentIntent(await getInvoicePaymentIntent(ctx, invoice.id))
  await ensureInvoicePaymentIntentOffSession(ctx, paymentIntent)
  return { clientSecret: paymentIntent.client_secret!, publishableKey }
}
