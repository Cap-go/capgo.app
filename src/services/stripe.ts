import type { Stripe } from '@stripe/stripe-js'
import type { BillingCurrencyPreview, BillingCurrencyState, BillingDetails, BillingProfile, BillingTaxId } from '../../backend/functions/shared/billing-profile'
import type { InvoiceDocument } from '../../backend/functions/shared/invoice-document'
import { loadStripe } from '@stripe/stripe-js'
import { i18n } from '~/modules/i18n'
import { getAffonsoReferral, getDatafastAttribution } from '~/services/attributionCookies'
import { invokeCapgoApi } from '~/services/capgoApi'
import { FunctionsHttpError } from '~/services/consoleClient'
import { getFormatLocale } from '~/services/formatLocale'
import { stripeAmountToMajorUnits } from '../../backend/functions/shared/stripe-amount.ts'

interface CheckoutSessionResponse {
  url?: string | null
  clientSecret?: string | null
  publishableKey?: string
  sessionId?: string
  bankTransfer?: 'invoice' | 'renewal'
}

// Embedded card checkout mounts in Capgo. A hosted URL is the local Stripe emulator, or a bank-transfer invoice page.
// A yearly bank transfer either opens that invoice or switches the next renewal.
export type CheckoutSession
  = | { kind: 'embedded', clientSecret: string, publishableKey: string, sessionId: string }
    | { kind: 'hosted', url: string }
    | { kind: 'bank_transfer_renewal' }

function toCheckoutSession(data: CheckoutSessionResponse): CheckoutSession | null {
  if (data.bankTransfer === 'renewal')
    return { kind: 'bank_transfer_renewal' }
  if (data.clientSecret && data.publishableKey && data.sessionId)
    return { kind: 'embedded', clientSecret: data.clientSecret, publishableKey: data.publishableKey, sessionId: data.sessionId }
  if (data.url)
    return { kind: 'hosted', url: data.url }
  return null
}

const stripeInstances = new Map<string, Promise<Stripe | null>>()

// One Stripe.js instance per account key (EE and US orgs use different accounts).
export function getStripeJs(publishableKey: string) {
  let instance = stripeInstances.get(publishableKey)
  if (!instance) {
    // Forget failed loads (network error, blocker) so a retry can try again.
    instance = loadStripe(publishableKey).then((stripe) => {
      if (!stripe)
        stripeInstances.delete(publishableKey)
      return stripe
    }, (error) => {
      stripeInstances.delete(publishableKey)
      throw error
    })
    stripeInstances.set(publishableKey, instance)
  }
  return instance
}

export interface SubscriptionCheckoutRequest {
  priceId: string
  successUrl: string
  cancelUrl: string
  isYear: boolean
  orgId: string
  extraMau?: number
  // One of the currencies returned by private/plan_prices.
  currency?: string
  // Buy the full price instead of the regional discount.
  standardPrice?: boolean
  paymentMethod?: 'card' | 'bank_transfer'
}

const BANK_TRANSFER_ERROR_CODES = new Set([
  'billing_email_required',
  'billing_address_required',
  'bank_transfer_unavailable',
  'bank_transfer_yearly_only',
  'bank_transfer_schedule',
  'bank_transfer_already_paid',
])

export class BankTransferCheckoutError extends Error {
  constructor(readonly code: string) {
    super(code)
  }
}

export class CheckoutAmountLimitError extends Error {
  constructor(readonly canSwitchToUsd: boolean) {
    super('checkout_amount_limit')
  }
}

export async function startSubscriptionCheckout(request: SubscriptionCheckoutRequest): Promise<CheckoutSession | null> {
  const datafastAttribution = await getDatafastAttribution()
  const affonsoReferral = await getAffonsoReferral()
  const { data, error } = await invokeCapgoApi<CheckoutSessionResponse>('private/stripe_checkout', {
    body: JSON.stringify({
      priceId: request.priceId,
      successUrl: request.successUrl,
      cancelUrl: request.cancelUrl,
      recurrence: request.isYear ? 'year' : 'month',
      orgId: request.orgId,
      attributionId: datafastAttribution.visitorId,
      datafastVisitorId: datafastAttribution.visitorId,
      datafastSessionId: datafastAttribution.sessionId,
      affonsoReferral,
      embedded: true,
      ...(request.extraMau ? { extraMau: request.extraMau } : {}),
      ...(request.currency ? { currency: request.currency } : {}),
      ...(request.standardPrice ? { standardPrice: true } : {}),
      ...(request.paymentMethod === 'bank_transfer' ? { paymentMethod: 'bank_transfer' } : {}),
    }),
  })
  if (error || !data) {
    if (error instanceof FunctionsHttpError) {
      const body = await error.context.clone().json().catch(() => null) as { error?: string, moreInfo?: { canSwitchToUsd?: boolean } } | null
      if (body?.error === 'checkout_amount_limit')
        throw new CheckoutAmountLimitError(body.moreInfo?.canSwitchToUsd === true)
      if (body?.error && BANK_TRANSFER_ERROR_CODES.has(body.error))
        throw new BankTransferCheckoutError(body.error)
    }
    console.error('Cannot start subscription checkout', error)
    return null
  }
  return toCheckoutSession(data)
}

export async function getCreditQuote(orgId: string): Promise<{ currency: string, unitAmount: number, unitPrice: number }> {
  const { data, error } = await invokeCapgoApi<{ currency: string, unitAmount: number, unitPrice: number }>('private/credits/quote', { body: JSON.stringify({ orgId }) })
  if (error || !data)
    throw new Error('Credit pricing unavailable')
  return data
}

export async function startCreditTopUp(orgId: string, quantity = 100): Promise<CheckoutSession> {
  const datafastAttribution = await getDatafastAttribution()
  const affonsoReferral = await getAffonsoReferral()
  const { data, error } = await invokeCapgoApi<CheckoutSessionResponse>('private/credits/start-top-up', {
    body: JSON.stringify({
      orgId,
      quantity,
      datafastVisitorId: datafastAttribution.visitorId,
      datafastSessionId: datafastAttribution.sessionId,
      affonsoReferral,
      embedded: true,
    }),
  })
  const session = !error && data ? toCheckoutSession(data) : null
  if (!session) {
    console.error('Cannot start credit top-up checkout', error ?? data)
    throw error ?? new Error('Missing checkout session')
  }
  return session
}

export async function completeCreditTopUp(orgId: string, sessionId?: string | null) {
  if (!orgId)
    return null

  const { data, error } = await invokeCapgoApi('private/credits/complete-top-up', {
    body: JSON.stringify({
      orgId,
      ...(sessionId ? { sessionId } : {}),
    }),
  })
  if (error)
    throw error
  return data?.grant ?? null
}

export async function getCreditAutoTopUp(orgId: string) {
  if (!orgId)
    return null
  const { data, error } = await invokeCapgoApi(`private/credits/auto-top-up?orgId=${encodeURIComponent(orgId)}`, {
    method: 'GET',
  })
  if (error) {
    console.error('Failed to load credit auto top-up', error)
    throw error
  }
  return data as {
    enabled: boolean
    threshold: number
    hasPaymentMethod: boolean
    availableCredits: number
    monthlyLimit: number
    monthlyTotal: number | null
  } | null
}

export async function saveCreditAutoTopUp(orgId: string, enabled: boolean, threshold: number, monthlyLimit: number) {
  if (!orgId)
    return null
  const { data, error } = await invokeCapgoApi('private/credits/auto-top-up', {
    body: JSON.stringify({ orgId, enabled, threshold, monthlyLimit }),
  })
  if (error) {
    console.error('Failed to save credit auto top-up', error)
    throw error
  }
  return data as {
    enabled: boolean
    threshold: number
    hasPaymentMethod: boolean
    availableCredits: number
    monthlyLimit: number
    monthlyTotal: number | null
  } | null
}

interface PastDueInvoice {
  hosted_invoice_url: string | null
  amount_due: number
  currency: string
  attempt_count: number
  next_payment_attempt: string | null
}

export interface PastDueStatus {
  past_due: boolean
  invoice: PastDueInvoice | null
  payment_processing?: boolean
}

export async function getPastDueStatus(orgId: string): Promise<PastDueStatus | null> {
  if (!orgId)
    return null
  const { data, error } = await invokeCapgoApi<PastDueStatus>('private/stripe_past_due', {
    body: JSON.stringify({ orgId }),
  })
  if (error || !data)
    return null
  return data
}

export interface BillingCard {
  id: string
  brand: string
  last4: string
  expMonth: number
  expYear: number
}

export interface BillingSubscription {
  pendingCurrency?: string
  status: string
  cancelAtPeriodEnd: boolean
  cancelAt: string | null
  currentPeriodEnd: string | null
  interval?: 'month' | 'year' | null
  canSwitchToYearly?: boolean
  pausedUntil?: string | null
}

export interface BillingInvoice {
  id: string
  number: string | null
  created: string
  total: number
  amountDue: number
  currency: string
  status: 'draft' | 'open' | 'paid' | 'uncollectible' | 'void' | null
}

// The plan that starts (and is first charged) when the free trial ends.
export interface TrialPlan {
  planName: string
  productId: string
  amount: number
  currency: string
  interval: 'month' | 'year'
  startsAt: string
  scheduled: boolean
}

// Solo / Maker / Team choices shown when saving a card to auto-start a plan.
export interface TrialPlanOption {
  productId: string
  planName: string
  amount: number
  yearlyAmount?: number
  currency: string
  // Full monthly price when a regional discount applies (it needs a card and billing address from that region).
  regularAmount?: number
  regularYearlyAmount?: number
}

export interface TrialPlanResponse {
  cardTrialActive?: boolean
  card: BillingCard | null
  plan: TrialPlan | null
  plans: TrialPlanOption[]
  requiresCardForTrial?: boolean
  trialDays?: number
}

export interface BillingOverview {
  publishableKey: string
  card: BillingCard | null
  // Charged automatically when the default card fails a renewal.
  backupCard: BillingCard | null
  subscription: BillingSubscription | null
  invoices: BillingInvoice[]
  openInvoice: { id: string, amountDue: number, currency: string, paymentProcessing?: boolean } | null
  trialPlan: TrialPlan | null
}

export const CANCEL_REASONS = [
  'too_expensive',
  'missing_features',
  'switched_service',
  'unused',
  'too_complex',
  'low_quality',
  'customer_service',
  'other',
] as const

export type CancelReason = typeof CANCEL_REASONS[number]

// The founder call the cancel flow offers when a conversation can help more than a
// price (the backend decides from the reason).
export const FOUNDER_CALL_URL = 'https://book.capgo.app/meet-martin'

export interface IntentSecret {
  clientSecret: string
  publishableKey: string
}

type PayInvoiceResponse
  = | { status: 'paid' }
    | { status: 'requires_action', clientSecret: string, publishableKey: string }
    | { status: 'processing', message: string }
    | { status: 'requires_payment_method', message: string }

export type PayInvoiceResult = Exclude<PayInvoiceResponse, { status: 'requires_action' }>

async function callBilling<T>(path: string, body: Record<string, unknown>) {
  const { data, error } = await invokeCapgoApi<T>(`private/stripe_billing/${path}`, {
    body: JSON.stringify(body),
  })
  if (error || !data)
    throw error ?? new Error(`Empty billing response for ${path}`)
  return data
}

export function getBillingOverview(orgId: string) {
  return callBilling<BillingOverview>('overview', { orgId })
}

export function getTrialEligibility(orgId: string) {
  return callBilling<{ requiresCardForTrial: boolean }>('trial-eligibility', { orgId })
}

export function getTrialPlan(orgId: string, currency?: string, standardPrice?: boolean) {
  return callBilling<TrialPlanResponse>('trial-plan', { orgId, currency, standardPrice })
}

export async function scheduleTrialPlan(orgId: string, productId?: string, interval?: 'month' | 'year') {
  const datafastAttribution = await getDatafastAttribution()
  const affonsoReferral = await getAffonsoReferral()
  return callBilling<{ plan: TrialPlan }>('trial-plan/schedule', {
    orgId,
    ...(productId ? { productId } : {}),
    ...(interval ? { interval } : {}),
    affonsoReferral,
    datafastVisitorId: datafastAttribution.visitorId,
    datafastSessionId: datafastAttribution.sessionId,
  })
}

export async function startTrialWithCard(orgId: string, productId: string, interval: 'month' | 'year', quote: { currency: string, amount: number, standardPrice: boolean }) {
  const datafastAttribution = await getDatafastAttribution()
  const affonsoReferral = await getAffonsoReferral()
  return callBilling<{ plan: TrialPlan, trialEndsAt: string }>('trial-plan/start-with-card', {
    ...quote,
    orgId,
    productId,
    interval,
    affonsoReferral,
    datafastVisitorId: datafastAttribution.visitorId,
    datafastSessionId: datafastAttribution.sessionId,
  })
}

// Starts the trial plan today: charges the saved card now and restarts the billing cycle.
export async function startTrialPlanNow(orgId: string, plan: TrialPlan) {
  const datafastAttribution = await getDatafastAttribution()
  const affonsoReferral = await getAffonsoReferral()
  return callBilling<{ plan: TrialPlan, subscriptionId: string }>('trial-plan/start-now', {
    orgId,
    productId: plan.productId || undefined,
    interval: plan.interval,
    currency: plan.currency,
    amount: plan.amount,
    affonsoReferral,
    datafastVisitorId: datafastAttribution.visitorId,
    datafastSessionId: datafastAttribution.sessionId,
  })
}

export function cancelTrialPlan(orgId: string) {
  return callBilling<{ plan: TrialPlan | null }>('trial-plan/cancel', { orgId })
}

export function createCardSetupIntent(orgId: string) {
  return callBilling<IntentSecret>('setup-intent', { orgId })
}

export function getInvoicePaymentIntent(orgId: string) {
  return callBilling<IntentSecret>('invoice-payment-intent', { orgId })
}

// intentId is the confirmed SetupIntent (new card) or PaymentIntent (invoice paid with a new card).
export function savePaymentMethod(orgId: string, intentId: string, role: 'default' | 'backup' = 'default') {
  return callBilling<{ card: BillingCard | null }>('payment-method', { orgId, intentId, role })
}

export function removeBackupCard(orgId: string, paymentMethodId: string) {
  return callBilling<{ card: BillingCard | null, backupCard: BillingCard | null }>('remove-backup-card', { orgId, paymentMethodId })
}

export interface DowngradePlanOption {
  planName: string
  productId: string
  amount: number
  currency: string
  interval: 'month' | 'year'
}

// Discount offered to stay instead of canceling a subscription (monthly or yearly).
// The offer depends on the cancel reason: a discount to keep the plan, or (for
// monthly customers who barely use it) credits worth one month to replace the plan.
export type CancelSaveOffer
  = | {
    id: string
    type: 'discount'
    interval?: 'month' | 'year'
    percentOff: number
    durationMonths: number
    // Minor units, like every Stripe amount.
    monthlyAmount: number
    discountedAmount: number
    currency: string
  }
  | {
    id: string
    type: 'credits'
    credits: number
    monthlyAmount: number
    currency: string
  }

export type AcceptCancelSaveOfferResult
  = | { type: 'discount', discountEnd: string }
    | { type: 'credits', credits: number }

// attemptId: the recorded cancel attempt (null if it could not be saved), passed back
// on cancel and on the founder call click so the admin report can measure each outcome.
export function getCancelSaveOffer(orgId: string, reason: CancelReason) {
  return callBilling<{
    offer: CancelSaveOffer | null
    founderCall?: boolean
    attemptId?: string | null
    pauseAvailable?: boolean
    downgradeOption?: DowngradePlanOption | null
  }>('cancel-offer', { orgId, reason })
}

export function pauseSubscription(orgId: string, months: 1 | 2 | 3) {
  return callBilling<{ subscription: BillingSubscription | null }>('pause', { orgId, months })
}

export function downgradeSubscription(orgId: string, targetProductId: string) {
  return callBilling<{ subscription: BillingSubscription | null, planName: string }>('downgrade', { orgId, targetProductId })
}

export function recordFounderCallClick(orgId: string, attemptId: string) {
  return callBilling<{ ok: boolean }>('cancel-offer/founder-click', { orgId, attemptId })
}

// comment: sent to Stripe when accepting credits cancels the plan.
export function acceptCancelSaveOffer(orgId: string, offerId: string, comment = '', attemptId?: string) {
  return callBilling<AcceptCancelSaveOfferResult & { subscription: BillingSubscription | null }>('cancel-offer/accept', { orgId, offerId, ...(comment ? { comment } : {}), ...(attemptId ? { attemptId } : {}) })
}

// offerId: the save offer the customer turned down before canceling.
export function cancelSubscriptionWithReason(orgId: string, reason: CancelReason, comment: string, offerId?: string, attemptId?: string) {
  return callBilling<{ subscription: BillingSubscription | null }>('cancel', { orgId, reason, comment, ...(offerId ? { offerId } : {}), ...(attemptId ? { attemptId } : {}) })
}

export function resumeSubscription(orgId: string) {
  return callBilling<{ subscription: BillingSubscription | null }>('resume', { orgId })
}

export function switchSubscriptionToYearly(orgId: string) {
  return callBilling<{ subscription: BillingSubscription | null, planName: string }>('switch-to-yearly', { orgId })
}

// Pays the open renewal invoice with the saved card and finishes 3DS in place when asked.
export async function payOpenInvoice(orgId: string): Promise<PayInvoiceResult> {
  const result = await callBilling<PayInvoiceResponse>('pay-invoice', { orgId })
  if (result.status !== 'requires_action')
    return result
  const stripe = await getStripeJs(result.publishableKey)
  if (!stripe)
    return { status: 'requires_payment_method', message: i18n.global.t('billing-stripe-load-error') }
  const { error, paymentIntent } = await stripe.handleNextAction({ clientSecret: result.clientSecret })
  if (paymentIntent?.status === 'processing')
    return { status: 'processing', message: i18n.global.t('billing-invoice-payment-processing') }
  if (error || paymentIntent?.status !== 'succeeded')
    return { status: 'requires_payment_method', message: error?.message ?? i18n.global.t('billing-payment-failed') }
  return { status: 'paid' }
}

const STRIPE_AMOUNT_FORMATTER_CACHE_LIMIT = 64
const stripeAmountFormatters = new Map<string, Intl.NumberFormat>()

function getStripeAmountFormatter(locale: string, normalizedCurrency: string): Intl.NumberFormat {
  const cacheKey = `${locale}|${normalizedCurrency}`
  let formatter = stripeAmountFormatters.get(cacheKey)
  if (!formatter) {
    formatter = new Intl.NumberFormat(locale, { style: 'currency', currency: normalizedCurrency })
    if (stripeAmountFormatters.size >= STRIPE_AMOUNT_FORMATTER_CACHE_LIMIT) {
      const oldestKey = stripeAmountFormatters.keys().next().value
      if (oldestKey !== undefined)
        stripeAmountFormatters.delete(oldestKey)
    }
    stripeAmountFormatters.set(cacheKey, formatter)
  }
  return formatter
}

export function formatStripeAmount(amount: number, currency: string) {
  const value = stripeAmountToMajorUnits(amount, currency)
  const normalizedCurrency = currency.toUpperCase()
  try {
    return getStripeAmountFormatter(getFormatLocale(), normalizedCurrency).format(value)
  }
  catch {
    return `${value} ${normalizedCurrency}`
  }
}

export function getBillingProfile(orgId: string) {
  return callBilling<BillingProfile>('profile', { orgId })
}

export function updateBillingDetails(orgId: string, details: BillingDetails) {
  return callBilling<BillingDetails>('profile/update', { orgId, details })
}

export function addBillingTaxId(orgId: string, taxId: { type: string, value: string }) {
  return callBilling<BillingTaxId>('tax-id/add', { orgId, taxId })
}

export function removeBillingTaxId(orgId: string, taxIdId: string) {
  return callBilling<{ status: 'ok' }>('tax-id/remove', { orgId, taxIdId })
}

export interface BillingDiscount {
  name: string | null
  code: string | null
  percentOff: number | null
  amountOff: number | null
  currency: string | null
  endsAt: string | null
}

export interface BillingDiscounts {
  discounts: BillingDiscount[]
}

export function getBillingDiscounts(orgId: string) {
  return callBilling<BillingDiscounts>('discounts', { orgId })
}

export function getInvoiceDocument(orgId: string, invoiceId: string) {
  return callBilling<InvoiceDocument>('invoice-document', { orgId, invoiceId })
}

export function getInvoiceEmailPreferences(orgId: string) {
  return callBilling<import('../../backend/functions/shared/invoice-email').InvoiceEmailPreferences>('invoice-email', { orgId })
}

export function updateInvoiceEmailPreferences(orgId: string, preferences: { enabled: boolean, recipients: string[] }) {
  return callBilling<{ enabled: boolean, recipients: string[] }>('invoice-email/update', { orgId, preferences })
}

export function getBillingCurrencyState(orgId: string) {
  return callBilling<BillingCurrencyState>('currency', { orgId })
}

export function changeBillingCurrency(orgId: string, currency: string, confirmedSubscription: string | null, quoteId?: string) {
  return callBilling<BillingCurrencyState>('currency/update', { orgId, currency, confirmedSubscription, quoteId })
}

export function previewBillingCurrency(orgId: string, currency: string) {
  return callBilling<BillingCurrencyPreview>('currency/preview', { orgId, currency })
}

export async function billingCurrencyErrorMessage(error: unknown, fallback: 'billing-currency-preview-error' | 'billing-currency-save-error') {
  if (error instanceof FunctionsHttpError) {
    const body = await error.context.clone().json().catch(() => null) as { error?: string } | null
    if (body?.error === 'billing_currency_payment_method_required')
      return i18n.global.t('billing-currency-update-card')
  }
  return i18n.global.t(fallback)
}
