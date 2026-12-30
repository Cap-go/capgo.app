import { getCreditQuote } from './credit_currency.ts'
import type { Context } from 'hono'
import type { PgQueryClient } from './pg.ts'
import type { BillingAccount } from './stripe.ts'
import Stripe from 'stripe'
import {
  getCreditAutoTopUpMonthTotal,
  getOrgUsageCreditBalance,
  releaseCreditAutoTopUpClaim,
  topUpUsageCreditsAuto,
  tryClaimCreditAutoTopUp,
  updateOrgAutoTopUpSettings,
  updateOrgAutoTopUpSettingsWithLimit,
} from './billing_queries.generated.ts'
import { findOrgBillingRow, findStripeInfoRow, plansNamed } from './billing_rows.ts'
import { getFallbackCreditProductId } from './credits.ts'
import { cloudlog, cloudlogErr } from './logging.ts'
import { servicePrincipal, withRlsContext } from './pg_rls.ts'
import type { orgsBilling, stripeInfoRef } from './shared_queries/billing.generated.ts'
import { getBillingAccountForCustomer, getOneTimePriceId, getStripe, isStripeConfiguredForAccount, normalizeBillingAccount, planProductIdOrFilter, resolvePlanCreditProductId } from './stripe.ts'
import { isAutomaticTaxEnabled, queryPlanByProductId, singleRowOrNull } from './stripe_billing.ts'

function adminQuery<T>(c: Context, run: (client: PgQueryClient) => Promise<T>) {
  return withRlsContext(c, servicePrincipal, run)
}

export const MIN_AUTO_TOP_UP_THRESHOLD = 10
// Must match the `interval '1 hour'` guard in public.try_claim_credit_auto_top_up.
export const AUTO_TOP_UP_COOLDOWN_MS = 60 * 60 * 1000
// orgs.auto_top_up_monthly_limit is numeric(18,6): 12 integer digits max.
export const MAX_AUTO_TOP_UP_MONTHLY_LIMIT = 999_999_999_999
export const AUTO_TOP_UP_KIND = 'credit_auto_top_up'
const AUTO_TOP_UP_SOURCE = 'stripe_top_up'

function isAutoTopUpInCooldown(
  lastAttemptAt: string | null | undefined,
  now = Date.now(),
  cooldownMs = AUTO_TOP_UP_COOLDOWN_MS,
): boolean {
  if (!lastAttemptAt)
    return false
  const lastAttempt = Date.parse(lastAttemptAt)
  return Number.isFinite(lastAttempt) && now - lastAttempt < cooldownMs
}

export interface AutoTopUpSettings {
  enabled: boolean
  threshold: number
  hasPaymentMethod: boolean
  availableCredits: number
  /** Max credits auto top-up may buy per calendar month (UTC). 0 means no limit. */
  monthlyLimit: number
  /** Credits bought by auto top-up so far this calendar month (UTC). null when the lookup failed. */
  monthlyTotal: number | null
}

// Mirrors try_claim_credit_auto_top_up eligibility (enabled, min $10, balance, 1h cooldown,
// unsettled charges, monthly limit).
// SQL remains the source of truth for charging; this helper exists for unit tests.
export function shouldAttemptAutoTopUp(input: {
  enabled: boolean
  availableCredits: number
  threshold: number
  lastAttemptAt: string | null
  monthlyLimit?: number
  monthlyTotal?: number
  /** Claimed this month and neither granted nor released: the card may have been charged. */
  unsettledTotal?: number
  /** An unsettled claim from the last 24 hours exists. */
  hasRecentUnsettled?: boolean
  now?: number
  cooldownMs?: number
}): boolean {
  if (!input.enabled)
    return false
  if (!Number.isFinite(input.threshold) || input.threshold < MIN_AUTO_TOP_UP_THRESHOLD)
    return false
  if (input.availableCredits >= input.threshold)
    return false
  if (isAutoTopUpInCooldown(input.lastAttemptAt, input.now ?? Date.now(), input.cooldownMs ?? AUTO_TOP_UP_COOLDOWN_MS))
    return false
  if (input.hasRecentUnsettled)
    return false
  const monthlyLimit = input.monthlyLimit ?? 0
  if (monthlyLimit > 0 && (input.monthlyTotal ?? 0) + (input.unsettledTotal ?? 0) + input.threshold > monthlyLimit)
    return false
  return true
}

export function normalizeAutoTopUpThreshold(value: unknown): number | null {
  const parsed = typeof value === 'number' ? value : Number(value)
  if (!Number.isFinite(parsed))
    return null
  const rounded = Math.floor(parsed)
  if (rounded < MIN_AUTO_TOP_UP_THRESHOLD)
    return null
  return rounded
}

// 0 means no limit. Otherwise the limit must allow at least one top-up of `threshold`.
export function normalizeAutoTopUpMonthlyLimit(value: unknown, threshold: number): number | null {
  // Reject null, booleans and empty strings so malformed input never becomes "no limit".
  if (typeof value !== 'number' && (typeof value !== 'string' || value.trim() === ''))
    return null
  const parsed = Number(value)
  if (!Number.isFinite(parsed) || parsed < 0 || parsed > MAX_AUTO_TOP_UP_MONTHLY_LIMIT)
    return null
  const rounded = Math.floor(parsed)
  if (rounded !== 0 && rounded < threshold)
    return null
  return rounded
}

async function getMonthlyAutoTopUpTotal(c: Context, orgId: string): Promise<number | null> {
  try {
    const row = await adminQuery(c, client => getCreditAutoTopUpMonthTotal.run(client, { orgId }))
    return Number(row.total ?? 0)
  }
  catch (error) {
    cloudlogErr({ requestId: c.get('requestId'), message: 'credit_auto_top_up_month_total_failed', orgId, error })
    // Report "unknown" instead of 0 so the UI never shows false usage, without failing the read or a committed save.
    return null
  }
}

async function getAvailableCredits(c: Context, orgId: string): Promise<number> {
  try {
    const data = await adminQuery(c, client => getOrgUsageCreditBalance.run(client, { orgId }))
    return Number(data?.available_credits ?? 0)
  }
  catch (error) {
    cloudlogErr({ requestId: c.get('requestId'), message: 'credit_auto_top_up_balance_failed', orgId, error })
    return 0
  }
}

export async function customerHasSavedPaymentMethod(c: Context, customerId: string): Promise<boolean> {
  try {
    const billingAccount = await getBillingAccountForCustomer(c, customerId)
    if (!isStripeConfiguredForAccount(c, billingAccount))
      return false
    return Boolean(await getDefaultPaymentMethodId(c, customerId, billingAccount))
  }
  catch (error) {
    cloudlogErr({ requestId: c.get('requestId'), message: 'credit_auto_top_up_payment_method_lookup_failed', customerId, error })
    return false
  }
}

async function resolveDefaultCardPaymentMethod(
  stripe: Stripe,
  customer: Stripe.Customer,
  customerId: string,
): Promise<string | null> {
  const defaultPm = customer.invoice_settings?.default_payment_method
  if (defaultPm && typeof defaultPm === 'object' && 'id' in defaultPm) {
    if (defaultPm.type === 'card')
      return defaultPm.id
  }
  else if (typeof defaultPm === 'string') {
    try {
      const paymentMethod = await stripe.paymentMethods.retrieve(defaultPm)
      if (paymentMethod.type === 'card')
        return paymentMethod.id
    }
    catch (error) {
      if (!(error instanceof Stripe.errors.StripeInvalidRequestError && error.code === 'resource_missing'))
        throw error
      // Fall through to the saved-card list when the default method is gone.
    }
  }
  const cards = await stripe.paymentMethods.list({ customer: customerId, type: 'card', limit: 1 })
  return cards.data[0]?.id ?? null
}

async function getCustomerAutoTopUpPayment(
  stripe: Stripe,
  customerId: string,
  includeTax: boolean,
  onTaxLookupError?: (error: unknown) => void,
): Promise<{ paymentMethodId: string | null, automaticTax: boolean }> {
  let customer: Stripe.Response<Stripe.Customer | Stripe.DeletedCustomer>
  let needsSeparateTaxLookup = false
  if (includeTax) {
    try {
      customer = await stripe.customers.retrieve(customerId, {
        expand: ['invoice_settings.default_payment_method', 'tax'],
      })
    }
    catch {
      // Retry without `tax` expansion: if this fails too, propagate the genuine
      // customer/payment-method lookup error; if it succeeds, attempt the original
      // separate tax-only lookup below so working automatic tax is preserved.
      customer = await stripe.customers.retrieve(customerId, {
        expand: ['invoice_settings.default_payment_method'],
      })
      needsSeparateTaxLookup = true
    }
  }
  else {
    customer = await stripe.customers.retrieve(customerId, {
      expand: ['invoice_settings.default_payment_method'],
    })
  }
  if (customer.deleted)
    return { paymentMethodId: null, automaticTax: false }
  const paymentMethodId = await resolveDefaultCardPaymentMethod(stripe, customer, customerId)
  if (!paymentMethodId)
    return { paymentMethodId: null, automaticTax: false }

  if (!includeTax)
    return { paymentMethodId, automaticTax: false }

  if (!needsSeparateTaxLookup) {
    return {
      paymentMethodId,
      automaticTax: AUTO_TAX_READY_STATUSES.has(customer.tax?.automatic_tax ?? 'unrecognized_location'),
    }
  }

  try {
    const taxCustomer = await stripe.customers.retrieve(customerId, { expand: ['tax'] })
    return {
      paymentMethodId,
      automaticTax: !taxCustomer.deleted
        && AUTO_TAX_READY_STATUSES.has(taxCustomer.tax?.automatic_tax ?? 'unrecognized_location'),
    }
  }
  catch (taxError) {
    onTaxLookupError?.(taxError)
    return { paymentMethodId, automaticTax: false }
  }
}

async function getDefaultPaymentMethodId(
  c: Context,
  customerId: string,
  billingAccount?: BillingAccount,
): Promise<string | null> {
  const account = billingAccount ?? await getBillingAccountForCustomer(c, customerId)
  const stripe = getStripe(c, account)
  const { paymentMethodId } = await getCustomerAutoTopUpPayment(stripe, customerId, false)
  return paymentMethodId
}

class PlanLookupFallbackError extends Error {
  constructor(
    readonly billingAccount: BillingAccount,
    readonly customerId: string,
    cause: unknown,
  ) {
    super('plan_lookup_failed', { cause })
  }
}

async function loadSoloCreditPlanOnClient(client: PgQueryClient, billingAccount: BillingAccount) {
  const data = singleRowOrNull(await plansNamed('Solo').run(client))
  return data ? { credit_id: resolvePlanCreditProductId(data, billingAccount) } : null
}

async function resolveCreditProductIdOnClient(
  c: Context,
  client: PgQueryClient,
  customerId: string,
  billingAccount: BillingAccount,
  stripeInfo: stripeInfoRef.Row | null,
): Promise<string> {
  const loadSoloPlan = () => loadSoloCreditPlanOnClient(client, billingAccount)

  if (!stripeInfo?.product_id)
    return await getFallbackCreditProductId(c, customerId, loadSoloPlan)

  const productId = stripeInfo.product_id
  // An invalid product id still throws, as the PostgREST filter builder did; lookup errors fall back.
  planProductIdOrFilter(productId)
  let plan: Awaited<ReturnType<typeof queryPlanByProductId>>
  try {
    plan = await queryPlanByProductId(client, productId)
  }
  catch (error) {
    // A failed SQL statement aborts the open PostgreSQL transaction (25P02), so let
    // withRlsContext roll it back and run the Solo fallback in a fresh transaction.
    throw new PlanLookupFallbackError(billingAccount, customerId, error)
  }

  if (!plan)
    return await getFallbackCreditProductId(c, customerId, loadSoloPlan)

  const creditProductId = resolvePlanCreditProductId(plan, billingAccount)
  if (!creditProductId)
    return await getFallbackCreditProductId(c, customerId, loadSoloPlan)

  return creditProductId
}

async function resolveCustomerCreditBilling(
  c: Context,
  customerId: string,
): Promise<{ billingAccount: BillingAccount, productId: string } | null> {
  try {
    return await adminQuery(c, async (client) => {
      const stripeInfo = await findStripeInfoRow(client, customerId)
      const billingAccount = normalizeBillingAccount(stripeInfo?.billing_account)
      if (!isStripeConfiguredForAccount(c, billingAccount))
        return null
      const productId = await resolveCreditProductIdOnClient(c, client, customerId, billingAccount, stripeInfo)
      return { billingAccount, productId }
    })
  }
  catch (error) {
    if (error instanceof PlanLookupFallbackError) {
      const productId = await adminQuery(c, client =>
        getFallbackCreditProductId(c, customerId, () => loadSoloCreditPlanOnClient(client, error.billingAccount)))
      return { billingAccount: error.billingAccount, productId }
    }
    throw error
  }
}

export async function grantCreditsFromAutoTopUpPayment(
  c: Context,
  orgId: string,
  quantity: number,
  paymentIntentId: string,
  claimId?: string | null,
): Promise<void> {
  // claimId settles the claim that charged it, so the claim stops counting as unsettled.
  const sourceRef = {
    paymentIntentId,
    kind: AUTO_TOP_UP_KIND,
    quantity,
    ...(claimId ? { claimId } : {}),
  }
  let error: unknown = null
  try {
    const rows = await adminQuery(c, client => topUpUsageCreditsAuto.run(client, {
      orgId,
      amount: String(quantity),
      source: AUTO_TOP_UP_SOURCE,
      notes: 'Automatic credit top-up',
      sourceRef,
    }))
    // `.single()` also failed when the function returned no row.
    if (rows.length !== 1)
      error = Object.assign(new Error('JSON object requested, multiple (or no) rows returned'), { code: 'PGRST116' })
  }
  catch (topUpError) {
    error = topUpError
  }

  if (error) {
    cloudlogErr({
      requestId: c.get('requestId'),
      message: 'credit_auto_top_up_grant_failed',
      orgId,
      paymentIntentId,
      error,
    })
    throw error
  }
}

// Customers whose address Stripe Tax can use; anything else would make finalize fail.
const AUTO_TAX_READY_STATUSES = new Set<Stripe.Customer.Tax.AutomaticTax>(['supported', 'not_collecting'])

interface AutoTopUpInvoiceInput {
  orgId: string
  customerId: string
  quantity: number
  productId: string
  priceId: string
  paymentMethodId: string
  automaticTax: boolean
  claimId?: string | null
}

// paymentId: what the grant is keyed by. Without one, notCharged says whether the card
// was certainly not charged; when unsure, the claim stays unsettled until a webhook grants it.
export type AutoTopUpCharge = { paymentId: string } | { paymentId: null, notCharged: boolean }

function getInvoicePaymentIntentId(invoice: Stripe.Invoice): string | null {
  const payment = invoice.payments?.data.find(entry => entry.payment.type === 'payment_intent')?.payment.payment_intent
  return typeof payment === 'string' ? payment : payment?.id ?? null
}

// A failed top-up must not leave an open invoice the customer could be asked to pay.
// Returns true only when the invoice can no longer be paid: deleted as a draft or void.
async function discardAutoTopUpInvoice(c: Context, stripe: Stripe, invoiceId: string): Promise<boolean> {
  try {
    const invoice = await stripe.invoices.retrieve(invoiceId)
    if (invoice.status === 'draft') {
      await stripe.invoices.del(invoiceId)
      return true
    }
    if (invoice.status === 'open') {
      await stripe.invoices.voidInvoice(invoiceId)
      return true
    }
    return invoice.status === 'void'
  }
  catch (error) {
    cloudlogErr({ requestId: c.get('requestId'), message: 'credit_auto_top_up_invoice_cleanup_failed', invoiceId, error })
    return false
  }
}

// Bill the top-up through an invoice so it shows in Billing > Invoices like any other purchase.
// Returns the PaymentIntent that paid it, or null when the charge did not succeed.
export async function payAutoTopUpInvoice(c: Context, stripe: Stripe, input: AutoTopUpInvoiceInput): Promise<AutoTopUpCharge> {
  const metadata = {
    kind: AUTO_TOP_UP_KIND,
    orgId: input.orgId,
    productId: input.productId,
    intendedQuantity: String(input.quantity),
    ...(input.claimId ? { claimId: input.claimId } : {}),
  }
  const idempotencyKey = `credit_auto_top_up:${input.orgId}:${input.quantity}:${Math.floor(Date.now() / (60 * 60 * 1000))}`
  let invoiceId: string | null = null
  try {
    const quote = await getCreditQuote(stripe, input.customerId, input.priceId, c)
    const draft = await stripe.invoices.create({
      currency: quote.currency,
      customer: input.customerId,
      collection_method: 'charge_automatically',
      auto_advance: false,
      pending_invoice_items_behavior: 'exclude',
      automatic_tax: { enabled: input.automaticTax },
      default_payment_method: input.paymentMethodId,
      description: 'Automatic credit top-up',
      metadata,
    }, { idempotencyKey: `${idempotencyKey}:invoice` })
    invoiceId = draft.id
    await stripe.invoiceItems.create({
      customer: input.customerId,
      invoice: draft.id,
      ...(quote.priceData ? { price_data: quote.priceData } : { pricing: { price: input.priceId } }),
      currency: quote.currency,
      quantity: input.quantity,
      metadata,
    }, { idempotencyKey: `${idempotencyKey}:item` })

    const finalized = await stripe.invoices.finalizeInvoice(draft.id, { auto_advance: false, expand: ['payments'] })
    const paymentIntentId = getInvoicePaymentIntentId(finalized)
    // The payment_intent.succeeded webhook grants the credits if this request dies after the charge.
    if (paymentIntentId)
      await stripe.paymentIntents.update(paymentIntentId, { metadata })

    const paid = finalized.status === 'paid'
      ? finalized
      : await stripe.invoices.pay(draft.id, { payment_method: input.paymentMethodId, off_session: true, expand: ['payments'] })
    if (paid.status !== 'paid')
      return { paymentId: null, notCharged: await discardAutoTopUpInvoice(c, stripe, draft.id) }
    // A zero-due invoice (covered by customer balance) has no PaymentIntent: the invoice id is the grant reference.
    return { paymentId: getInvoicePaymentIntentId(paid) ?? paymentIntentId ?? paid.id }
  }
  catch (error) {
    cloudlogErr({
      requestId: c.get('requestId'),
      message: 'credit_auto_top_up_charge_failed',
      orgId: input.orgId,
      customerId: input.customerId,
      invoiceId,
      error,
    })
    // No invoice yet: nothing could be charged. A paid invoice is not discarded, so the claim stays unsettled.
    return { paymentId: null, notCharged: invoiceId ? await discardAutoTopUpInvoice(c, stripe, invoiceId) : true }
  }
}

async function chargeOffSessionCredits(
  c: Context,
  orgId: string,
  customerId: string,
  quantity: number,
  billingAccount: BillingAccount,
  productId: string,
  priceId: string,
  claimId: string | null,
): Promise<AutoTopUpCharge> {
  const stripe = getStripe(c, billingAccount)
  const { paymentMethodId, automaticTax } = await getCustomerAutoTopUpPayment(
    stripe,
    customerId,
    isAutomaticTaxEnabled(billingAccount),
    (error) => {
      cloudlogErr({ requestId: c.get('requestId'), message: 'credit_auto_top_up_tax_lookup_failed', orgId, customerId, error })
    },
  )
  if (!paymentMethodId) {
    cloudlog({ requestId: c.get('requestId'), message: 'credit_auto_top_up_skipped_no_payment_method', orgId, customerId })
    return { paymentId: null, notCharged: true }
  }

  return await payAutoTopUpInvoice(c, stripe, { orgId, customerId, quantity, productId, priceId, paymentMethodId, automaticTax, claimId })
}

export async function getAutoTopUpSettings(c: Context, orgId: string): Promise<AutoTopUpSettings> {
  let org: orgsBilling.Row | null = null
  let error: unknown = null
  try {
    org = await adminQuery(c, client => findOrgBillingRow(client, orgId))
  }
  catch (lookupError) {
    error = lookupError
  }

  if (error || !org) {
    cloudlogErr({ requestId: c.get('requestId'), message: 'credit_auto_top_up_settings_lookup_failed', orgId, error })
    return {
      enabled: false,
      threshold: MIN_AUTO_TOP_UP_THRESHOLD,
      hasPaymentMethod: false,
      availableCredits: 0,
      monthlyLimit: 0,
      monthlyTotal: null,
    }
  }

  const [hasPaymentMethod, availableCredits, monthlyTotal] = await Promise.all([
    org.customer_id ? customerHasSavedPaymentMethod(c, org.customer_id) : Promise.resolve(false),
    getAvailableCredits(c, orgId),
    getMonthlyAutoTopUpTotal(c, orgId),
  ])

  return {
    enabled: Boolean(org.auto_top_up_enabled),
    threshold: Number(org.auto_top_up_threshold ?? MIN_AUTO_TOP_UP_THRESHOLD),
    hasPaymentMethod,
    availableCredits,
    monthlyLimit: Number(org.auto_top_up_monthly_limit ?? 0),
    monthlyTotal,
  }
}

export async function saveAutoTopUpSettings(
  c: Context,
  orgId: string,
  enabled: boolean,
  threshold: number,
  monthlyLimit?: number,
): Promise<AutoTopUpSettings> {
  const org = await adminQuery(c, client => findOrgBillingRow(client, orgId))

  if (!org)
    throw new Error('stripe_customer_missing')

  // When the caller keeps the stored limit, it must still allow one top-up at the new threshold.
  if (monthlyLimit === undefined && normalizeAutoTopUpMonthlyLimit(Number(org.auto_top_up_monthly_limit ?? 0), threshold) === null)
    throw new Error('invalid_monthly_limit')

  if (enabled) {
    if (!org.customer_id)
      throw new Error('stripe_customer_missing')
    const hasPaymentMethod = await customerHasSavedPaymentMethod(c, org.customer_id)
    if (!hasPaymentMethod)
      throw new Error('payment_method_required')
  }

  let updateError: { code?: string, message?: string } | null = null
  try {
    await adminQuery(c, client => monthlyLimit === undefined
      ? updateOrgAutoTopUpSettings.run(client, { orgId, enabled, threshold: String(threshold) })
      : updateOrgAutoTopUpSettingsWithLimit.run(client, { orgId, enabled, threshold: String(threshold), monthlyLimit: String(monthlyLimit) }))
  }
  catch (error) {
    updateError = error as { code?: string, message?: string }
  }

  if (updateError) {
    // A concurrent save can still break the limit >= threshold rule; the DB constraint rejects it.
    if (updateError.code === '23514' && updateError.message?.includes('orgs_auto_top_up_monthly_limit_valid')) {
      cloudlogErr({ requestId: c.get('requestId'), message: 'credit_auto_top_up_monthly_limit_constraint_failed', orgId, error: updateError })
      throw new Error('invalid_monthly_limit')
    }
    cloudlogErr({ requestId: c.get('requestId'), message: 'credit_auto_top_up_settings_update_failed', orgId, error: updateError })
    throw updateError
  }

  return await getAutoTopUpSettings(c, orgId)
}

/** Returns true when credits were granted, so the caller can re-apply them to the overage. */
export async function maybeAutoTopUpCredits(c: Context, orgId: string): Promise<boolean> {
  // Coalesce the fresh org eligibility check, stripe_info, plan lookup, and atomic claim
  // into one primary RLS transaction, closing the connection before any Stripe HTTP calls.
  // Disabled or cooldown-active orgs return after the single org read with 0 downstream
  // queries and 0 FOR UPDATE locks, while preserving fresh primary read semantics right
  // after enablement.
  const phase: { message: null | 'credit_auto_top_up_product_lookup_failed' | 'credit_auto_top_up_claim_failed' } = {
    message: null,
  }
  let prepared: {
    customerId: string
    billingAccount: BillingAccount
    productId: string
    claim: tryClaimCreditAutoTopUp.Row
  } | null
  try {
    try {
      prepared = await adminQuery(c, async (client) => {
        const org = await findOrgBillingRow(client, orgId)
        const threshold = Number(org?.auto_top_up_threshold ?? 0)
        if (
          !org?.customer_id
          || !org.auto_top_up_enabled
          || !Number.isFinite(threshold)
          || threshold < MIN_AUTO_TOP_UP_THRESHOLD
          || isAutoTopUpInCooldown(org.auto_top_up_last_attempt_at)
        ) {
          return null
        }

        const customerId = org.customer_id
        phase.message = 'credit_auto_top_up_product_lookup_failed'
        const stripeInfo = await findStripeInfoRow(client, customerId)
        const billingAccount = normalizeBillingAccount(stripeInfo?.billing_account)
        if (!isStripeConfiguredForAccount(c, billingAccount))
          return null
        const productId = await resolveCreditProductIdOnClient(c, client, customerId, billingAccount, stripeInfo)
        phase.message = 'credit_auto_top_up_claim_failed'
        const claim = singleRowOrNull(await tryClaimCreditAutoTopUp.run(client, { orgId }))
        if (!claim?.claimed)
          return null
        return { customerId, billingAccount, productId, claim }
      })
    }
    catch (error) {
      if (!(error instanceof PlanLookupFallbackError))
        throw error
      const { billingAccount: fallbackAccount, customerId } = error
      prepared = await adminQuery(c, async (client) => {
        const productId = await getFallbackCreditProductId(
          c,
          customerId,
          () => loadSoloCreditPlanOnClient(client, fallbackAccount),
        )
        phase.message = 'credit_auto_top_up_claim_failed'
        const claim = singleRowOrNull(await tryClaimCreditAutoTopUp.run(client, { orgId }))
        if (!claim?.claimed)
          return null
        return { customerId, billingAccount: fallbackAccount, productId, claim }
      })
    }
  }
  catch (error) {
    if (phase.message) {
      cloudlogErr({
        requestId: c.get('requestId'),
        message: phase.message,
        orgId,
        error,
      })
    }
    return false
  }

  if (!prepared)
    return false

  let { billingAccount, productId } = prepared
  const { customerId, claim } = prepared
  const claimId = claim.claim_id

  // payAutoTopUpInvoice never throws, so an error before it returns means nothing was charged.
  let charge: AutoTopUpCharge = { paymentId: null, notCharged: true }
  try {
    if (claim.customer_id && claim.customer_id !== customerId) {
      let resolved: { billingAccount: BillingAccount, productId: string } | null
      try {
        resolved = await resolveCustomerCreditBilling(c, claim.customer_id)
      }
      catch (error) {
        cloudlogErr({
          requestId: c.get('requestId'),
          message: 'credit_auto_top_up_product_lookup_failed',
          orgId,
          error,
        })
        return false
      }
      if (!resolved)
        return false
      billingAccount = resolved.billingAccount
      productId = resolved.productId
    }
    charge = await chargeClaimedTopUp(c, orgId, claim, billingAccount, productId, claimId)
  }
  finally {
    if (charge.paymentId === null && charge.notCharged && claimId)
      await releaseAutoTopUpClaim(c, orgId, claimId)
  }
  if (!charge.paymentId)
    return false

  await grantCreditsFromAutoTopUpPayment(c, orgId, Math.floor(Number(claim.auto_top_up_threshold)), charge.paymentId, claimId)
  return true
}

async function chargeClaimedTopUp(
  c: Context,
  orgId: string,
  claim: tryClaimCreditAutoTopUp.Row,
  billingAccount: BillingAccount,
  productId: string,
  claimId: string | null,
): Promise<AutoTopUpCharge> {
  if (!claim.customer_id)
    return { paymentId: null, notCharged: true }

  const quantity = Math.floor(Number(claim.auto_top_up_threshold ?? 0))
  if (quantity < MIN_AUTO_TOP_UP_THRESHOLD)
    return { paymentId: null, notCharged: true }

  const priceId = await getOneTimePriceId(c, productId, billingAccount)
  if (!priceId) {
    cloudlogErr({ requestId: c.get('requestId'), message: 'credit_auto_top_up_missing_price', orgId, productId })
    return { paymentId: null, notCharged: true }
  }

  return await chargeOffSessionCredits(c, orgId, claim.customer_id, quantity, billingAccount, productId, priceId, claimId)
}

// The card was not charged: the claim must not hold back the next top-up or count
// toward the monthly limit. If this fails, the claim only blocks top-ups for 24 hours.
async function releaseAutoTopUpClaim(c: Context, orgId: string, claimId: string) {
  try {
    await adminQuery(c, client => releaseCreditAutoTopUpClaim.run(client, { claimId, orgId }))
  }
  catch (error) {
    cloudlogErr({ requestId: c.get('requestId'), message: 'credit_auto_top_up_claim_release_failed', orgId, claimId, error })
  }
}

export async function handleAutoTopUpPaymentIntent(c: Context, event: Stripe.Event, orgId: string): Promise<boolean> {
  if (event.type !== 'payment_intent.succeeded')
    return false

  const paymentIntent = event.data.object as Stripe.PaymentIntent
  if (paymentIntent.metadata?.kind !== AUTO_TOP_UP_KIND)
    return false

  const metadataOrgId = paymentIntent.metadata.orgId
  if (metadataOrgId && metadataOrgId !== orgId) {
    cloudlogErr({
      requestId: c.get('requestId'),
      message: 'credit_auto_top_up_org_mismatch',
      orgId,
      metadataOrgId,
      paymentIntentId: paymentIntent.id,
    })
    return true
  }

  const quantity = Math.floor(Number(paymentIntent.metadata.intendedQuantity ?? 0))
  if (quantity < MIN_AUTO_TOP_UP_THRESHOLD)
    return true

  await grantCreditsFromAutoTopUpPayment(c, orgId, quantity, paymentIntent.id, paymentIntent.metadata.claimId)
  return true
}

// An auto top-up invoice fully covered by the customer's Stripe balance has no PaymentIntent,
// so payment_intent.succeeded never fires: grant from the paid invoice, keyed by its id.
// invoice.updated is the invoice event the webhook routes (it fires when the invoice becomes paid).
export async function handleAutoTopUpInvoicePaid(c: Context, event: Stripe.Event, orgId: string): Promise<boolean> {
  if (event.type !== 'invoice.updated')
    return false

  const invoice = event.data.object
  if (invoice.metadata?.kind !== AUTO_TOP_UP_KIND)
    return false
  // Invoices charged to a card are granted from their PaymentIntent.
  if (invoice.status !== 'paid' || invoice.amount_paid !== 0 || !invoice.id)
    return true

  const metadataOrgId = invoice.metadata.orgId
  if (metadataOrgId && metadataOrgId !== orgId) {
    cloudlogErr({ requestId: c.get('requestId'), message: 'credit_auto_top_up_org_mismatch', orgId, metadataOrgId, invoiceId: invoice.id })
    return true
  }

  const quantity = Math.floor(Number(invoice.metadata.intendedQuantity ?? 0))
  if (quantity < MIN_AUTO_TOP_UP_THRESHOLD)
    return true

  await grantCreditsFromAutoTopUpPayment(c, orgId, quantity, invoice.id, invoice.metadata.claimId)
  return true
}
