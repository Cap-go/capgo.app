import type { ReyloRows } from '../reylo.generated.ts'
import { currentAttachedCard, isCurrentCard } from './card_expiry.ts'
import { billingRequestOptions, expireBillingCheckouts, withBillingProfileLock } from './billing_profile_lock.ts'
import type { Context } from 'hono'
import type Stripe from 'stripe'
import type { InAppBillingContext } from './stripe_in_app.ts'
import { stripeAmountToMajorUnits } from '../../shared/stripe-amount.ts'
import { hashEmailSha256 } from './accountProvisioning.ts'
import { sendClaimedBentoEvent, syncBentoSubscriberTags, trackBentoEvent } from './bento.ts'
import { TRIAL_CARD_BENTO_TAG } from './billing_bento_tags.ts'
import { purgeOnPremCacheForApps, purgePlanCacheForApps } from './cloudflare_cache_purge.ts'
import { resolveCardTrialEligibility, TRIAL_CARD_DAYS } from './direct_offer.ts'
import type { CardTrialEligibilityRow } from './direct_offer_metadata.ts'
import { quickError, simpleError } from './hono.ts'
import { cloudlog, cloudlogErr } from './logging.ts'
import type { PgQueryClient } from './pg.ts'
import { checkoutPgClient, closeClient, getPgClient, releasePgClient, TRANSACTION_IDLE_TIMEOUT_MS } from './pg.ts'
import { queryJson, servicePrincipal, withRlsContext } from './pg_rls.ts'
import type { BillingAccount } from './stripe_billing.ts'
import type { PriceTier } from './country_price_tier.ts'
import { FULL_PRICE_TIER, priceTierForCountries } from './country_price_tier.ts'
import type { CustomerBilling } from './regional_price.ts'
import { getCustomerBilling, isRegionalCurrency } from './regional_price.ts'
import { getStripe } from './stripe.ts'
import type { Database } from './supabase.types.ts'
import { findPlanByProductId, getBillingAccountForCustomer, getPlanPriceId, getPlanProductId, getRegionalPlanPriceId, getRequestCountry, isAutomaticTaxEnabled, singleRowOrNull, TRIAL_PLAN_SCHEDULE_METADATA_KEY } from './stripe_billing.ts'

type PlanRow = Database['public']['Tables']['plans']['Row']

function adminQuery<T>(c: Context, run: (client: PgQueryClient) => Promise<T>) {
  return withRlsContext(c, servicePrincipal, run)
}

function setStripeInfoProduct(c: Context, customerId: string, productId: string) {
  return adminQuery(c, client => client.query('UPDATE public.stripe_info SET product_id = $2 WHERE customer_id = $1', [customerId, productId]))
}

// Starts the plan picked during onboarding when the free trial ends, charging the saved card.
// A subscription schedule creates no subscription until its start date, so the org stays a
// trial org (no paying flag, revenue or "subscribed" emails) until Stripe actually bills it.

export const TRIAL_CARD_ADDED_BENTO_EVENT = 'org:trial_card_added'
export const TRIAL_PLAN_CANCELED_BENTO_EVENT = 'org:trial_plan_canceled'
export const TRIAL_PLAN_STARTED_NOW_BENTO_EVENT = 'org:trial_plan_started_now'

// Marks a trial plan subscription the user started before the trial ended ("Start now").
// It also carries TRIAL_PLAN_SCHEDULE_METADATA_KEY so the webhook converts it like a
// schedule-born trial plan once its first invoice is paid.
export const TRIAL_PLAN_STARTED_NOW_METADATA_KEY = 'capgo_trial_started_now'

// Fixed plans that can auto-start when the trial ends (monthly or yearly). Enterprise needs a custom MAU quote.
export const SCHEDULABLE_TRIAL_PLAN_NAMES = ['Solo', 'Maker', 'Team'] as const

export type TrialPlanInterval = 'month' | 'year'

export function parseTrialPlanInterval(value: unknown): TrialPlanInterval | undefined {
  if (value === undefined || value === null)
    return undefined
  if (value === 'month' || value === 'year')
    return value
  throw simpleError('invalid_trial_plan_interval', 'Interval must be month or year')
}

// Internal proof context only. Never serialize activation metadata into billing responses.
const cardActivation = Symbol('cardActivation')

export interface TrialPlanSummary {
  [cardActivation]?: boolean
  planName: string
  // Stripe product id for this billing account; used when the user switches plan before scheduling.
  productId: string
  amount: number
  currency: string
  interval: TrialPlanInterval
  // When the plan starts and the first invoice is charged.
  startsAt: string
  scheduled: boolean
}

// Plans the user can pick in the card/prompt flow (default = onboarding product).
export interface TrialPlanOption {
  productId: string
  planName: string
  // Monthly list price in the smallest currency unit (same as Stripe unit_amount).
  amount: number
  // Yearly price (2 months free) in the smallest currency unit, when available in this currency.
  yearlyAmount?: number
  currency: string
  // Full monthly price when a regional discount applies, for the strike-through.
  regularAmount?: number
  regularYearlyAmount?: number
}

export interface TrialPlanAttribution {
  affonsoReferral?: string | null
  datafastVisitorId?: string | null
  datafastSessionId?: string | null
}

interface TrialState {
  productChanged?: boolean
  tier: PriceTier
  currency: string
  planName: string
  productId: string
  priceId: string
  interval: TrialPlanInterval
  startsAt: Date
}

// The plugin gate allows trial traffic while trial_at::date > CURRENT_DATE (UTC), so access
// ends at 00:00 UTC on the trial_at date: start the plan exactly then.
export function getTrialPlanStartDate(trialAt: string | null | undefined, now = Date.now()): Date | null {
  if (!trialAt)
    return null
  const parsed = new Date(trialAt)
  if (Number.isNaN(parsed.getTime()))
    return null
  const start = new Date(Date.UTC(parsed.getUTCFullYear(), parsed.getUTCMonth(), parsed.getUTCDate()))
  return start.getTime() > now ? start : null
}

type TrialPlanPriceRow = Parameters<typeof getPlanPriceId>[0] & { regional_price_ids?: unknown }

// Same price as checkout: plans with regional prices (Solo) charge the tier of the most expensive
// of the visitor, billing address and saved card countries (the card the trial will charge).
export function getTrialPlanPriceId(plan: TrialPlanPriceRow, billingAccount: BillingAccount, tier: PriceTier, interval: TrialPlanInterval = 'month'): string {
  return getRegionalPlanPriceId(plan.regional_price_ids, tier, billingAccount, interval) ?? getPlanPriceId(plan, billingAccount, interval)
}

async function readTrialEligibility(c: Context, ctx: Pick<InAppBillingContext, 'customerId'> | null, orgId: string) {
  const result = await adminQuery(c, client => client.query<CardTrialEligibilityRow>(
    `SELECT o.created_at, s.trial_at, s.paid_at, s.canceled_at, s.subscription_id, s.status, o.created_by, s.created_at AS provisioned_at
     FROM public.orgs o
     JOIN public.stripe_info s ON s.customer_id = o.customer_id
     WHERE o.id = $1 AND ($2::text IS NULL OR s.customer_id = $2)
     LIMIT 2`,
    [orgId, ctx?.customerId ?? null],
  ))
  const row = result.rows.length === 1 ? result.rows[0] : null
  // Only a verified billing record may send the console to paid checkout.
  if (!row)
    throw quickError(503, 'trial_eligibility_unavailable', 'Billing setup is still being verified. Try again shortly.', { retryAfterSeconds: 5 })
  return { row, eligible: await resolveCardTrialEligibility(c, row) }
}

export function hasActiveCardTrial(plan: TrialPlanSummary | null) {
  return plan?.[cardActivation] === true && Date.parse(plan.startsAt) > Date.now()
}

export async function isOrgRequiringCardForTrial(c: Context, ctx: Pick<InAppBillingContext, 'customerId'> | null, orgId: string, plan?: TrialPlanSummary | null): Promise<boolean> {
  const { row, eligible } = await readTrialEligibility(c, ctx, orgId)
  // A pending Stripe schedule alone does not prove access was granted. The
  // offer endpoint must not report activation until the stored trial matches.
  // Ordinary schedules can still have the previous date while an extension syncs.
  if (plan?.[cardActivation]) {
    const trialAt = row.trial_at
    const end = getTrialPlanStartDate(trialAt instanceof Date ? trialAt.toISOString() : trialAt, 0)
    if (eligible || end?.getTime() !== Date.parse(plan.startsAt))
      throw simpleError('trial_activation_pending', 'Trial activation is still being verified. Try again later.')
    return false
  }
  return eligible
}

// Currencies the tier's regional price is sold in, so USD can stand in where Stripe lacks the local one.
async function getRegionalSoldCurrencies(c: Context, ctx: InAppBillingContext, tier: PriceTier): Promise<string[] | null> {
  const plans = await adminQuery(c, client => queryJson<Pick<PlanRow, 'regional_price_ids'>>(
    client,
    'SELECT regional_price_ids FROM public.plans WHERE name = ANY($1::text[])',
    [[...SCHEDULABLE_TRIAL_PLAN_NAMES]],
  ))
  const priceId = plans.map(plan => getRegionalPlanPriceId(plan.regional_price_ids, tier, ctx.billingAccount, 'month')).find(id => !!id)
  if (!priceId)
    return null
  const price = await ctx.stripe.prices.retrieve(priceId, { expand: ['currency_options'] })
  return Object.keys(price.currency_options ?? {})
}

// The schedule bills in the customer's Stripe currency, USD until one is pinned: a regional price needs it
// to be the region's currency, or USD where Stripe does not sell that one.
export async function getTrialPriceTier(c: Context, ctx: InAppBillingContext): Promise<PriceTier> {
  return trialPriceTierForBilling(c, ctx, await getCustomerBilling(ctx.stripe, ctx.customerId, () => firstAttachedCard(ctx)))
}

async function trialPriceTierForBilling(c: Context, ctx: InAppBillingContext, { countries: billingCountries, currency }: CustomerBilling): Promise<PriceTier> {
  const countries = [getRequestCountry(c), ...billingCountries]
  const billedCurrency = currency ?? 'usd'
  const tier = priceTierForCountries(countries)
  if (isRegionalCurrency(countries, tier, billedCurrency, null))
    return tier
  // Only USD can still qualify, and only when Stripe does not sell the local currency.
  if (billedCurrency !== 'usd')
    return FULL_PRICE_TIER
  return isRegionalCurrency(countries, tier, billedCurrency, await getRegionalSoldCurrencies(c, ctx, tier)) ? tier : FULL_PRICE_TIER
}

async function loadTrialState(c: Context, ctx: InAppBillingContext, interval: TrialPlanInterval = 'month'): Promise<TrialState | null> {
  const info = singleRowOrNull(await adminQuery(c, client => queryJson<{ product_id: string | null, trial_at: string | null, status: string | null, subscription_id: string | null }>(
    client,
    'SELECT product_id, trial_at, status, subscription_id FROM public.stripe_info WHERE customer_id = $1 LIMIT 2',
    [ctx.customerId],
  )))
  // Orgs that already subscribed manage their plan through checkout, not this flow. A linked
  // subscription counts even when a failed charge left the status at failed.
  const hasLiveSubscription = !!info?.subscription_id && info.status !== 'canceled' && info.status !== 'deleted'
  if (!info?.product_id || info.status === 'succeeded' || hasLiveSubscription)
    return null
  const startsAt = getTrialPlanStartDate(info.trial_at)
  if (!startsAt)
    return null
  const { data: plan } = await findPlanByProductId(c, info.product_id)
  if (!plan)
    return null
  // Outside the try: a Stripe failure must be retried, not read as a missing trial plan.
  const billing = await getCustomerBilling(ctx.stripe, ctx.customerId, () => firstAttachedCard(ctx))
  const tier = await trialPriceTierForBilling(c, ctx, billing)
  let priceId: string
  let productId: string
  try {
    priceId = getTrialPlanPriceId(plan, ctx.billingAccount, tier, interval)
    productId = getPlanProductId(plan, ctx.billingAccount)
  }
  catch {
    return null
  }
  if (!priceId || !productId)
    return null
  return { planName: plan.name, productId, priceId, startsAt, tier, currency: billing.currency ?? 'usd', interval }
}

function isSchedulableTrialPlanName(name: string | null | undefined): boolean {
  return !!name && (SCHEDULABLE_TRIAL_PLAN_NAMES as readonly string[]).includes(name)
}

// Monthly and yearly Solo/Maker/Team for the org's billing account so the prompt or Plans page can pick before scheduling.
export async function listSchedulableTrialPlans(c: Context, ctx: InAppBillingContext, requestedCurrency?: string, standardPrice = false): Promise<TrialPlanOption[]> {
  const { billingAccount } = ctx
  const [plans, billing] = await Promise.all([
    adminQuery(c, client => queryJson<Pick<PlanRow, 'name' | 'price_m' | 'stripe_id' | 'price_m_id' | 'price_y_id' | 'stripe_id_us' | 'price_m_id_us' | 'price_y_id_us' | 'regional_price_ids'>>(
      client,
      'SELECT name, price_m, stripe_id, price_m_id, price_y_id, stripe_id_us, price_m_id_us, price_y_id_us, regional_price_ids FROM public.plans WHERE name = ANY($1::text[])',
      [[...SCHEDULABLE_TRIAL_PLAN_NAMES]],
    )),
    getCustomerBilling(ctx.stripe, ctx.customerId, () => firstAttachedCard(ctx)),
  ])
  const currency = billing.currency ?? requestedCurrency ?? 'usd'
  const tier = standardPrice ? FULL_PRICE_TIER : await trialPriceTierForBilling(c, ctx, { ...billing, currency })
  const options = await Promise.all(plans.map(async (plan): Promise<TrialPlanOption | null> => {
    try {
      const productId = getPlanProductId(plan, billingAccount)
      if (!productId || !isSchedulableTrialPlanName(plan.name))
        return null
      const priceId = getTrialPlanPriceId(plan, billingAccount, tier, 'month')
      const regularId = getPlanPriceId(plan, billingAccount, 'month')
      const price = await priceInCurrency(ctx, priceId, currency)
      const regular = priceId === regularId ? price : await priceInCurrency(ctx, regularId, currency)
      const amount = price.unit_amount ?? 0
      const regularAmount = regular.unit_amount ?? amount
      if (!Number.isFinite(amount) || amount <= 0)
        return null
      let yearlyAmount: number | undefined
      let regularYearlyAmount: number | undefined
      try {
        const yearlyPriceId = getTrialPlanPriceId(plan, billingAccount, tier, 'year')
        const regularYearlyId = getPlanPriceId(plan, billingAccount, 'year')
        const yearlyPrice = await priceInCurrency(ctx, yearlyPriceId, currency)
        const regularYearly = yearlyPriceId === regularYearlyId ? yearlyPrice : await priceInCurrency(ctx, regularYearlyId, currency)
        if (yearlyPrice.unit_amount && Number.isFinite(yearlyPrice.unit_amount) && yearlyPrice.unit_amount > 0) {
          yearlyAmount = yearlyPrice.unit_amount
          if (regularYearly.unit_amount && yearlyAmount < regularYearly.unit_amount)
            regularYearlyAmount = regularYearly.unit_amount
        }
      }
      catch {
        // Yearly price unavailable in this currency: still offer monthly.
      }

      return {
        productId,
        planName: plan.name!,
        amount,
        ...(yearlyAmount ? { yearlyAmount } : {}),
        currency,
        ...(amount < regularAmount ? { regularAmount } : {}),
        ...(regularYearlyAmount ? { regularYearlyAmount } : {}),
      }
    }
    catch {
      return null
    }
  }))
  return options.filter((option): option is TrialPlanOption => !!option).sort((a, b) => a.amount - b.amount)
}

// Resolve a candidate without changing the stored plan before validation.
async function resolveTrialPlanProduct(c: Context, ctx: InAppBillingContext, productId: string | undefined, interval: TrialPlanInterval = 'month'): Promise<TrialState | null> {
  const state = await loadTrialState(c, ctx, interval)
  if (!state)
    return null
  if (!productId || productId === state.productId)
    return state
  const { data: plan } = await findPlanByProductId(c, productId)
  if (!plan || !isSchedulableTrialPlanName(plan.name))
    throw simpleError('invalid_trial_plan', 'This plan cannot start automatically when the trial ends')
  // Outside the try: a Stripe failure must be retried, not reported as an invalid plan.
  const tier = state.tier
  let nextProductId: string
  let priceId: string
  try {
    nextProductId = getPlanProductId(plan, ctx.billingAccount)
    priceId = getTrialPlanPriceId(plan, ctx.billingAccount, tier, interval)
  }
  catch {
    throw simpleError('invalid_trial_plan', 'This plan cannot start automatically when the trial ends')
  }
  if (nextProductId !== productId)
    throw simpleError('invalid_trial_plan', 'This plan cannot start automatically when the trial ends')
  return { productChanged: true, planName: plan.name!, productId: nextProductId, priceId, startsAt: state.startsAt, tier, currency: state.currency, interval }
}

async function listTrialPlanSchedules(stripe: Stripe, customerId: string) {
  // Read every page so cancellation is exhaustive.
  const all: Stripe.SubscriptionSchedule[] = []
  let startingAfter: string | undefined
  do {
    const page = await stripe.subscriptionSchedules.list({ customer: customerId, limit: 100, ...(startingAfter ? { starting_after: startingAfter } : {}) })
    all.push(...page.data)
    startingAfter = page.has_more ? page.data.at(-1)?.id : undefined
  } while (startingAfter)
  return all
    .filter(schedule => schedule.metadata?.[TRIAL_PLAN_SCHEDULE_METADATA_KEY] === 'true')
    .sort((a, b) => a.created - b.created)
}

async function listPendingTrialPlanSchedules(stripe: Stripe, customerId: string) {
  return (await listTrialPlanSchedules(stripe, customerId)).filter(schedule => schedule.status === 'not_started')
}

// Stripe lists by creation time, so an abandoned create can precede a valid
// replacement. Only legacy schedules and receipted activations can win.
async function verifiedRenewals(c: Context, customerId: string, pending: Stripe.SubscriptionSchedule[]) {
  const attempts = pending.flatMap(item => item.metadata?.trial_activation_id ? [item.metadata.trial_activation_id] : [])
  if (!attempts.length)
    return { confirmed: pending, abandoned: [] as Stripe.SubscriptionSchedule[] }
  const result = await adminQuery(c, client => client.query<{ attempt_id: string, committed: boolean }>(
    'SELECT attempt_id, committed AND deleted_at IS NULL AS committed FROM public.trial_activation_receipts WHERE customer_id = $1 AND attempt_id = ANY($2::uuid[])',
    [customerId, attempts],
  ))
  const receipts = new Map(result.rows.map(row => [row.attempt_id, row.committed]))
  return {
    confirmed: pending.filter(item => !item.metadata?.trial_activation_id || receipts.get(item.metadata.trial_activation_id) === true),
    abandoned: pending.filter(item => receipts.get(item.metadata?.trial_activation_id ?? '') === false),
  }
}

async function confirmedRenewals(c: Context, stripe: Stripe, customerId: string) {
  const pending = await listPendingTrialPlanSchedules(stripe, customerId)
  const { confirmed } = await verifiedRenewals(c, customerId, pending)
  if (pending.length && !confirmed.length)
    throw simpleError('trial_activation_pending', 'Trial activation is still being verified. Try again later.')
  return confirmed
}

// Only reverse invoices for periods without trial or organization access.
// Retain recovery until Stripe confirms reversal, including after a lost response.
async function reverseOrphanInvoice(stripe: Stripe, invoice: Stripe.Invoice) {
  if (invoice.status === 'open' || invoice.status === 'uncollectible') {
    await stripe.invoices.voidInvoice(invoice.id, {}, billingRequestOptions)
    return
  }
  if (invoice.status !== 'paid' || !invoice.amount_paid)
    return
  const payments = await stripe.invoicePayments.list({ invoice: invoice.id, status: 'paid', limit: 2 }, billingRequestOptions)
  const payment = payments.data[0]
  const intent = payment?.payment.payment_intent
  if (payments.data.length !== 1 || !intent || payment?.amount_paid !== invoice.amount_paid)
    throw new Error('Cannot verify orphan invoice payment')
  const intentId = typeof intent === 'string' ? intent : intent.id
  const pi = await stripe.paymentIntents.retrieve(intentId, { expand: ['latest_charge'] }, billingRequestOptions)
  const charge = pi.latest_charge
  if (!charge || typeof charge === 'string' || charge.amount !== invoice.amount_paid || charge.currency !== invoice.currency)
    throw new Error('Cannot verify orphan invoice charge')
  await confirmOrphanRefund(stripe, invoice.id, charge)
}

async function confirmOrphanRefund(stripe: Stripe, invoiceId: string, charge: Stripe.Charge) {
  // Pending refunds can be visible before the charge totals change.
  const refunds = await stripe.refunds.list({ charge: charge.id, limit: 100 }, billingRequestOptions)
  if (refunds.has_more || refunds.data.some(item => !['succeeded', 'failed', 'canceled'].includes(item.status ?? '')))
    throw new Error('Orphan invoice refund not fully settled')
  const returned = refunds.data.reduce((sum, item) => item.status === 'succeeded' ? sum + item.amount : sum, 0)
  if (returned === charge.amount)
    return
  if (returned !== charge.amount_refunded || returned > charge.amount || charge.refunded)
    throw new Error('Inconsistent orphan refund balance')
  const outstanding = charge.amount - returned
  // Retain the key on transport errors. Only a definitive failure of our
  // previous reversal permits another attempt for the same balance.
  const failures = refunds.data.filter(item => item.metadata?.orphan_trial_invoice === invoiceId
    && (item.status === 'failed' || item.status === 'canceled')).length
  const refund = await stripe.refunds.create({ charge: charge.id, amount: outstanding, metadata: { orphan_trial_invoice: invoiceId } }, {
    ...billingRequestOptions, idempotencyKey: `orphan-trial-${invoiceId}-${charge.id}-${outstanding}-${failures}`,
  })
  if (refund.status !== 'succeeded')
    throw new Error('Orphan invoice refund not confirmed')
}

// Settle all outstanding Stripe calls before releasing the customer lock.
async function reconcileBatch<T>(items: T[], run: (item: T) => Promise<void>): Promise<void> {
  const results = await Promise.allSettled(items.slice(0, 4).map(run))
  const failed = results.find(result => result.status === 'rejected')
  if (failed)
    throw failed.reason
  if (items.length > 4)
    await reconcileBatch(items.slice(4), run)
}

function isPostDeletionInvoice(invoice: Stripe.Invoice, deletedAt: string, billingAccount: BillingAccount) {
  const cutoff = Math.floor(new Date(deletedAt).getTime() / 1000)
  const paidAt = invoice.status_transitions?.paid_at
  // Preserve payments completed before deletion. For a tie at Stripe's
  // second precision, require evidence of a new period without access.
  if (paidAt != null && paidAt !== cutoff)
    return paidAt > cutoff
  if (invoice.created > cutoff)
    return true
  if (invoice.lines?.data.some(line => line.period.start > cutoff))
    return true
  if (invoice.status === 'paid' && invoice.amount_paid && (paidAt == null || paidAt === cutoff)) {
    cloudlogErr({
      message: 'Trial payment timing ambiguous after deletion, manual reconciliation required',
      billingAccount,
      invoiceId: invoice.id,
      deletedAt,
      paidAt,
    })
  }
  return false
}

// An earlier invoice may still settle after cancellation. A failed card
// awaiting a new payment method does not by itself warrant another sweep.
async function checkPendingSettlement(stripe: Stripe, invoice: Stripe.Invoice) {
  const payments = await stripe.invoicePayments.list({
    invoice: invoice.id, limit: 100, expand: ['data.payment.payment_intent'],
  }, billingRequestOptions)
  if (payments.has_more)
    throw new Error('Trial payment history requires reconciliation')
  for (const payment of payments.data) {
    if (payment.status === 'canceled')
      continue
    const intent = payment.payment.payment_intent
    const state = typeof intent === 'string' ? (await stripe.paymentIntents.retrieve(intent, {}, billingRequestOptions)).status : intent?.status
    if (payment.status === 'paid' || !state || ['processing', 'requires_capture', 'succeeded'].includes(state))
      throw new Error('Trial invoice payment awaiting settlement')
  }
}

// Cancellation can cross the schedule start while Stripe is unavailable.
// An active schedule owns its subscription, a released one no longer does.
async function cancelOrphanSchedule(stripe: Stripe, schedule: Stripe.SubscriptionSchedule, receipt?: { deleted_at: string | null, billing_account: BillingAccount }) {
  const noInvoice = { invoice_now: false, prorate: false }
  // Stripe can start a subscription between listing and cancellation.
  const canceled = schedule.status === 'not_started' || schedule.status === 'active'
    ? await stripe.subscriptionSchedules.cancel(schedule.id, noInvoice, billingRequestOptions)
    : schedule
  const subscription = canceled.subscription ?? canceled.released_subscription ?? schedule.subscription ?? schedule.released_subscription
  const id = typeof subscription === 'string' ? subscription : subscription?.id
  if (!id)
    return
  const current = await stripe.subscriptions.retrieve(id)
  if (current.metadata?.trial_activation_id !== schedule.metadata?.trial_activation_id)
    throw new Error('Cannot verify orphan trial activation')
  if (current.status !== 'canceled' && current.status !== 'incomplete_expired') {
    if (current.schedule)
      throw new Error('Cannot verify ownership of orphan trial subscription')
    await stripe.subscriptions.cancel(id, noInvoice, billingRequestOptions)
  }
  // The invoice can predate the payment. Read the subscription's invoices
  // without a creation cutoff so a late settlement stays visible on retries.
  const invoices = await stripe.invoices.list({ subscription: id, limit: 100 }, billingRequestOptions)
  if (invoices.has_more)
    throw new Error('Orphan invoice history requires reconciliation')
  const deletedAt = receipt?.deleted_at
  const affected = deletedAt ? invoices.data.filter(invoice => isPostDeletionInvoice(invoice, deletedAt, receipt.billing_account)) : invoices.data
  await reconcileBatch(affected, invoice => reverseOrphanInvoice(stripe, invoice))
  if (deletedAt) {
    const earlier = invoices.data.filter(invoice => (invoice.status === 'open' || invoice.status === 'uncollectible') && !affected.includes(invoice))
    await reconcileBatch(earlier, invoice => checkPendingSettlement(stripe, invoice))
  }
}

export async function findPendingTrialPlanSchedule(stripe: Stripe, customerId: string) {
  return (await listPendingTrialPlanSchedules(stripe, customerId))[0] ?? null
}

export type SyncPendingTrialPlanScheduleResult = 'updated' | 'unchanged' | 'no_schedule' | 'canceled' | 'failed'

function pendingTrialPlanScheduleStartUnix(schedule: Stripe.SubscriptionSchedule): number | null {
  const phaseStart = schedule.phases[0]?.start_date
  if (typeof phaseStart === 'number')
    return phaseStart
  return null
}

async function loadStripeInfoTrialAt(c: Context, customerId: string): Promise<string | null> {
  return singleRowOrNull(await adminQuery(c, client => queryJson<{ trial_at: string | null }>(
    client,
    'SELECT trial_at FROM public.stripe_info WHERE customer_id = $1 LIMIT 2',
    [customerId],
  )))?.trial_at ?? null
}

async function readTrialRecovery(c: Context, customerId: string) {
  const result = await adminQuery(c, client => client.query<{ activation: TrialActivation | null, attempt_id: string, active_product: string | null }>(
    `SELECT r.activation, r.attempt_id, CASE WHEN s.paid_at IS NULL AND s.subscription_id IS NULL
       AND s.status IS DISTINCT FROM 'succeeded' AND s.status IS DISTINCT FROM 'deleted'
       THEN s.product_id END AS active_product
     FROM public.trial_schedule_recovery r
     LEFT JOIN public.stripe_info s ON s.customer_id = r.customer_id
     WHERE r.customer_id = $1`,
    [customerId],
  ))
  return result.rows[0]
}

async function isDueCardRenewal(c: Context, customerId: string, schedule: Stripe.SubscriptionSchedule, trialAt: string | null) {
  const attempt = schedule.metadata?.trial_activation_id
  const boundary = getTrialPlanStartDate(trialAt, 0)
  if (!attempt || !boundary || boundary.getTime() / 1000 !== pendingTrialPlanScheduleStartUnix(schedule))
    return false
  return activationCommitted(c, customerId, attempt)
}

// Stripe can still report not_started while processing the first invoice.
async function reconcileEndedTrial(c: Context, stripe: Stripe, customerId: string, schedules: Stripe.SubscriptionSchedule[], trialAt: string | null) {
  if (await isDueCardRenewal(c, customerId, schedules[0]!, trialAt)) {
    await cancelSchedules(c, stripe, customerId, schedules.slice(1), 'duplicate trial plan schedule at renewal')
    return 'unchanged' as const
  }
  await cancelSchedules(c, stripe, customerId, schedules, 'trial plan schedule canceled because trial ended')
  return 'canceled' as const
}

// Moves a pending trial-end subscription schedule to match stripe_info.trial_at.
// stripe_info.trial_at is the only source of truth under the advisory lock; queue payloads are not authoritative.
// Stripe failures leave stripe_info unchanged and return failed (queue retries).
export async function syncPendingTrialPlanScheduleWithTrialAt(
  c: Context,
  stripe: Stripe,
  customerId: string,
): Promise<SyncPendingTrialPlanScheduleResult> {
  let committed: TrialActivation | undefined
  let outcome: SyncPendingTrialPlanScheduleResult = 'no_schedule'
  try {
    await withTrialPlanLockForScheduleSync(c, customerId, async () => {
      const trialAtNow = await loadStripeInfoTrialAt(c, customerId)
      const lockedStart = getTrialPlanStartDate(trialAtNow)
      const recovery = await readTrialRecovery(c, customerId)
      // A later trial extension is not proof that this card activation committed.
      // Cancel only the schedule from the failed attempt, never a separate renewal.
      const all = await listTrialPlanSchedules(stripe, customerId)
      const uncommitted = recovery && !recovery.activation ? recovery.attempt_id : null
      const orphans = uncommitted ? all.filter(item => item.metadata?.trial_activation_id === uncommitted) : []
      await reconcileBatch(orphans, schedule => cancelOrphanSchedule(stripe, schedule))
      const pending = all.filter(item => item.status === 'not_started' && !orphans.includes(item))
      const { confirmed: schedules, abandoned } = await verifiedRenewals(c, customerId, pending)
      await reconcileBatch(abandoned, item => reconcileAbandonedAttempt(c, stripe, customerId, item.metadata!.trial_activation_id))
      const acknowledge = async () => {
        if (!recovery)
          return
        if (recovery.activation) {
          committed = recovery.activation
          return
        }
        await adminQuery(c, client => client.query(
          `WITH abandoned AS (
             DELETE FROM public.trial_schedule_recovery WHERE customer_id = $1
             AND attempt_id = $3 AND activation IS NULL
             AND (NOT $2::boolean OR verify_empty_after <= pg_catalog.now())
             RETURNING customer_id, attempt_id, billing_account
           )
           INSERT INTO public.trial_activation_receipts (customer_id, attempt_id, billing_account, committed)
           SELECT customer_id, attempt_id, billing_account, false FROM abandoned`,
          [customerId, orphans.length === 0, recovery.attempt_id],
        ))
      }
      if (schedules.length === 0) {
        // A timed-out create can finish after this read. Keep the sweep armed
        // until the grace period has elapsed, independent of retry_at resets.
        await acknowledge()
        outcome = orphans.length ? 'canceled' : 'no_schedule'
        return
      }
      const primary = schedules[0]!
      if (!lockedStart) {
        outcome = await reconcileEndedTrial(c, stripe, customerId, schedules, trialAtNow)
        await acknowledge()
        return
      }
      const lockedStartUnix = Math.floor(lockedStart.getTime() / 1000)
      if (pendingTrialPlanScheduleStartUnix(primary) === lockedStartUnix) {
        await cancelPendingTrialPlanSchedulesExcept(
          c,
          stripe,
          customerId,
          primary.id,
          'duplicate trial plan schedule canceled during trial end sync',
        )
        await acknowledge()
        outcome = 'unchanged'
        return
      }
      const primaryPhase = primary.phases[0]
      const primaryPrice = primaryPhase?.items[0]?.price
      const priceId = typeof primaryPrice === 'string' ? primaryPrice : primaryPrice?.id
      if (!primaryPhase || !priceId)
        throw new Error('pending trial plan schedule missing price')
      const phaseMetadata = primaryPhase.metadata ?? {}
      const orgId = typeof primary.metadata?.org_id === 'string'
        ? primary.metadata.org_id
        : (typeof phaseMetadata.org_id === 'string' ? phaseMetadata.org_id : undefined)
      await stripe.subscriptionSchedules.update(primary.id, {
        phases: [{
          ...(primaryPhase.currency ? { currency: primaryPhase.currency } : {}),
          items: [{ price: priceId, quantity: 1 }],
          start_date: lockedStartUnix,
          metadata: {
            ...primaryPhase.metadata,
            [TRIAL_PLAN_SCHEDULE_METADATA_KEY]: 'true',
            ...(orgId ? { org_id: orgId } : {}),
          },
        }],
      })
      await cancelPendingTrialPlanSchedulesExcept(
        c,
        stripe,
        customerId,
        primary.id,
        'duplicate trial plan schedule canceled during trial end sync',
      )
      await acknowledge()
      outcome = 'updated'
      cloudlog({
        requestId: c.get('requestId'),
        message: 'trial plan schedule start synced to trial end',
        customerId,
        scheduleId: primary.id,
        startsAt: lockedStart.toISOString(),
      })
    })
    if (committed)
      await finalizeTrial(c, stripe, customerId, committed)
  }
  catch (error) {
    cloudlogErr({
      requestId: c.get('requestId'),
      message: 'trial plan schedule start sync failed',
      customerId,
      error,
    })
    return 'failed'
  }
  return outcome
}

export async function syncTrialPlanScheduleForCustomer(
  c: Context,
  customerId: string,
  _trialAt?: string | null,
): Promise<SyncPendingTrialPlanScheduleResult> {
  // The org deletion trigger can remove stripe_info before a delayed Stripe
  // response arrives. Keep the original account with the durable work.
  const routing = await adminQuery(c, client => client.query<{ billing_account: BillingAccount }>(
    `SELECT billing_account FROM public.trial_schedule_recovery WHERE customer_id = $1
     UNION SELECT billing_account FROM public.trial_activation_receipts
     WHERE customer_id = $1 AND retry_at IS NOT NULL`,
    [customerId],
  ))
  if (routing.rows.length > 1)
    throw new Error('Ambiguous trial recovery billing account')
  const billingAccount = routing.rows[0]?.billing_account ?? await getBillingAccountForCustomer(c, customerId)
  const stripe = getStripe(c, billingAccount)
  const late = await adminQuery(c, client => client.query<{ attempt_id: string }>(
    `SELECT attempt_id FROM public.trial_activation_receipts
     WHERE customer_id = $1 AND retry_at IS NOT NULL
     ORDER BY retry_at, attempt_id LIMIT 4`,
    [customerId],
  ))
  // A pending refund on an old attempt must not block a new renewal or extension.
  const result = await syncPendingTrialPlanScheduleWithTrialAt(c, stripe, customerId)
  await reconcileBatch(late.rows, row => reconcileLateTrial(c, stripe, customerId, row.attempt_id))
  return result
}

async function cancelSchedules(c: Context, stripe: Stripe, customerId: string, schedules: readonly Stripe.SubscriptionSchedule[], message: string, assertHeld: () => Promise<void> = async () => {}) {
  await Promise.all(schedules.map(async (schedule) => {
    await assertHeld()
    await stripe.subscriptionSchedules.cancel(schedule.id, {}, billingRequestOptions)
    cloudlog({ requestId: c.get('requestId'), message, customerId, scheduleId: schedule.id })
  }))
}

// Keep the oldest pending schedule; concurrent requests may each have created one.
export async function cancelDuplicateTrialPlanSchedules(c: Context, stripe: Stripe, customerId: string, assertHeld?: () => Promise<void>) {
  const [, ...duplicates] = await confirmedRenewals(c, stripe, customerId)
  await cancelSchedules(c, stripe, customerId, duplicates, 'duplicate trial plan schedule canceled', assertHeld)
}

// Cancel every pending trial plan schedule, duplicates included, so none can still charge.
async function cancelAllPendingTrialPlanSchedules(c: Context, stripe: Stripe, customerId: string, message: string, assertHeld?: () => Promise<void>) {
  const schedules = await listPendingTrialPlanSchedules(stripe, customerId)
  await cancelSchedules(c, stripe, customerId, schedules, message, assertHeld)
  return schedules.length
}

async function cancelPendingTrialPlanSchedulesExcept(
  c: Context,
  stripe: Stripe,
  customerId: string,
  keepScheduleId: string,
  message: string,
  assertHeld?: () => Promise<void>,
) {
  const schedules = (await confirmedRenewals(c, stripe, customerId))
    .filter(schedule => schedule.id !== keepScheduleId)
  await cancelSchedules(c, stripe, customerId, schedules, message, assertHeld)
  return schedules.length
}

async function priceInCurrency(ctx: InAppBillingContext, priceId: string, currency: string) {
  const price = await ctx.stripe.prices.retrieve(priceId, { expand: ['currency_options'] })
  if (price.currency === currency)
    return price
  const option = price.currency_options?.[currency]
  if (!option || option.unit_amount === null)
    throw simpleError('invalid_currency', 'This plan is not available in your billing currency')
  return { ...price, currency, unit_amount: option.unit_amount }
}

function pendingSchedulePrice(ctx: InAppBillingContext, schedule: Stripe.SubscriptionSchedule) {
  const phase = schedule.phases[0]
  const scheduledPrice = phase?.items[0]?.price
  const priceId = typeof scheduledPrice === 'string' ? scheduledPrice : scheduledPrice?.id
  if (!phase || !priceId)
    return null
  return phase.currency ? priceInCurrency(ctx, priceId, phase.currency) : ctx.stripe.prices.retrieve(priceId)
}

// Describes the pending schedule as Stripe will bill it, whether or not the org would be
// eligible to schedule a new one, so Billing always shows (and can cancel) a pending charge.
async function summarizePendingSchedule(c: Context, ctx: InAppBillingContext, schedule: Stripe.SubscriptionSchedule): Promise<TrialPlanSummary | null> {
  const phase = schedule.phases[0]
  const price = await pendingSchedulePrice(ctx, schedule)
  if (!price)
    return null
  const productId = typeof price.product === 'string' ? price.product : price.product.id
  const { data: plan } = await findPlanByProductId(c, productId)
  const interval: TrialPlanInterval = price.recurring?.interval === 'year' ? 'year' : 'month'
  return {
    planName: plan?.name ?? '',
    productId,
    amount: price.unit_amount ?? 0,
    currency: price.currency,
    interval,
    [cardActivation]: !!schedule.metadata?.trial_activation_id,
    startsAt: new Date(phase.start_date * 1000).toISOString(),
    scheduled: true,
  }
}

async function activationCommitted(c: Context, customerId: string, attemptId: string) {
  const result = await adminQuery(c, client => client.query(
    'SELECT 1 FROM public.trial_activation_receipts WHERE attempt_id = $1 AND customer_id = $2 AND committed AND deleted_at IS NULL',
    [attemptId, customerId],
  ))
  return result.rows.length === 1
}

async function confirmedSchedule(c: Context, ctx: InAppBillingContext) {
  return (await confirmedRenewals(c, ctx.stripe, ctx.customerId))[0] ?? null
}

export async function getTrialPlanSummary(c: Context, ctx: InAppBillingContext): Promise<TrialPlanSummary | null> {
  const schedule = await confirmedSchedule(c, ctx)
  if (schedule)
    return summarizePendingSchedule(c, ctx, schedule)
  // Eligibility only gates offering a new plan.
  const state = await loadTrialState(c, ctx)
  if (!state)
    return null
  const price = await priceInCurrency(ctx, state.priceId, state.currency)
  return {
    planName: state.planName,
    productId: state.productId,
    amount: price.unit_amount ?? 0,
    currency: price.currency,
    interval: price.recurring?.interval === 'year' ? 'year' : state.interval,
    startsAt: state.startsAt.toISOString(),
    scheduled: false,
  }
}

function attributionMetadata(attribution: TrialPlanAttribution): Record<string, string> {
  const metadata: Record<string, string> = {}
  const add = (key: string, value: string | null | undefined) => {
    if (typeof value === 'string' && value && value.length <= 500)
      metadata[key] = value
  }
  add('affonso_referral', attribution.affonsoReferral)
  add('datafast_visitor_id', attribution.datafastVisitorId)
  add('datafast_session_id', attribution.datafastSessionId)
  return metadata
}

// Stripe Tax needs a customer location; the card form only fills the payment method's
// billing address, so copy it to the customer when the customer has none.
async function ensureCustomerTaxAddress(ctx: InAppBillingContext, assertHeld: () => Promise<void> = async () => {}) {
  const customer = await ctx.stripe.customers.retrieve(ctx.customerId, { expand: ['invoice_settings.default_payment_method'] })
  if (customer.deleted || customer.address?.country)
    return
  const paymentMethod = customer.invoice_settings?.default_payment_method
  const address = paymentMethod && typeof paymentMethod === 'object' ? paymentMethod.billing_details?.address : null
  if (!address?.country)
    return
  await assertHeld()
  await ctx.stripe.customers.update(ctx.customerId, {
    address: {
      country: address.country,
      ...(address.postal_code ? { postal_code: address.postal_code } : {}),
      ...(address.line1 ? { line1: address.line1 } : {}),
      ...(address.line2 ? { line2: address.line2 } : {}),
      ...(address.city ? { city: address.city } : {}),
      ...(address.state ? { state: address.state } : {}),
    },
  })
}

function isUsableTrialCard(method: Stripe.PaymentMethod | string) {
  if (typeof method === 'string' || method.type !== 'card' || !method.card)
    return false
  return isCurrentCard(method.card.exp_month, method.card.exp_year)
}

// Quote the same attached card that activation would promote, without
// changing the Stripe customer until the user confirms the quote.
async function firstAttachedCard(ctx: InAppBillingContext) {
  const cards = await ctx.stripe.paymentMethods.list({ customer: ctx.customerId, type: 'card', limit: 100 }, billingRequestOptions)
  return currentAttachedCard(cards.data)
}

// Older customers can have a card attached without a default; the schedule charges the
// default, so promote that card instead of failing.
async function ensureDefaultPaymentMethod(ctx: InAppBillingContext, cardTrial?: { assertHeld: () => Promise<void> }) {
  const customer = await ctx.stripe.customers.retrieve(ctx.customerId, { expand: ['invoice_settings.default_payment_method'] }, billingRequestOptions)
  if (customer.deleted)
    return false
  const method = customer.invoice_settings?.default_payment_method
  // Never replace a chosen non-card default with a different saved method.
  if (method)
    return !cardTrial || isUsableTrialCard(method)
  const card = await firstAttachedCard(ctx)
  if (!card || (cardTrial && !isUsableTrialCard(card)))
    return false
  await cardTrial?.assertHeld()
  await ctx.stripe.customers.update(ctx.customerId, { invoice_settings: { default_payment_method: card.id } }, billingRequestOptions)
  return true
}

async function getTrialPlanBentoEmails(c: Context, orgId: string, userId: string | undefined, strict: boolean) {
  function lookupFailed(error: unknown) {
    if (strict)
      throw error
    return null
  }
  const [org, user] = await Promise.all([
    adminQuery(c, client => client.query<ReyloRows['getTrialPlanBentoEmails']>('SELECT management_email FROM public.orgs WHERE id = $1 LIMIT 2', [orgId]))
      .then(result => result.rows.length === 1 ? result.rows[0] : null, lookupFailed),
    userId
      ? adminQuery(c, client => client.query<ReyloRows['getTrialPlanBentoEmails.2']>('SELECT email FROM public.users WHERE id = $1 LIMIT 2', [userId]))
          .then(result => result.rows.length === 1 ? result.rows[0] : null, lookupFailed)
      : Promise.resolve(null),
  ])
  return Array.from(new Set([org?.management_email, user?.email]
    .filter((email): email is string => typeof email === 'string' && email.trim().length > 0)
    .map(email => email.trim().toLowerCase())))
}

type TrialPlanBentoChange = 'scheduled' | 'canceled' | 'started_now'

// Three sequential HTTP stages (purge, tags, events) share the billing lock
// with cancellation, which waits up to ten seconds. Clear timers on success.
async function withTrialProviderDeadline<T>(run: (signal: AbortSignal) => Promise<T>) {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), 2000)
  try {
    return await run(controller.signal)
  }
  finally {
    clearTimeout(timer)
  }
}

async function restoreActiveTrialTags(c: Context, emails: string[], productId: string, originalPlan: string, scheduled: boolean) {
  const { data: plan, error } = await findPlanByProductId(c, productId)
  if (error)
    throw error
  const segments = ['trial', ...(plan?.name ? [`trial-plan:${plan.name}`] : []), ...(scheduled ? [TRIAL_CARD_BENTO_TAG] : [])]
  const deleteSegments = plan?.name && originalPlan && plan.name !== originalPlan ? [`trial-plan:${originalPlan}`] : []
  const synced = await withTrialProviderDeadline(signal => syncBentoSubscriberTags(c, emails.map(email => ({ email, segments, deleteSegments })), signal))
  if (synced === false)
    throw new Error('Trial subscriber tag sync failed')
}

async function notifyBento(
  c: Context,
  orgId: string,
  userId: string | undefined,
  change: TrialPlanBentoChange,
  summary: TrialPlanSummary,
  recovery?: { customerId: string, activation: TrialActivation, emails: string[], stripe: Stripe, schedule: Stripe.SubscriptionSchedule },
) {
  try {
    const emails = recovery?.emails ?? await getTrialPlanBentoEmails(c, orgId, userId, false)
    const activeTrialSegments = recovery
      ? ['trial', ...(summary.planName ? [`trial-plan:${summary.planName}`] : [])]
      : []
    const tags = change === 'scheduled'
      ? { segments: [TRIAL_CARD_BENTO_TAG, ...activeTrialSegments], deleteSegments: [] }
      : { segments: [], deleteSegments: [TRIAL_CARD_BENTO_TAG] }
    const event = {
      scheduled: TRIAL_CARD_ADDED_BENTO_EVENT,
      canceled: TRIAL_PLAN_CANCELED_BENTO_EVENT,
      started_now: TRIAL_PLAN_STARTED_NOW_BENTO_EVENT,
    }[change]
    const data = {
      org_id: orgId,
      plan_name: summary.planName,
      amount: stripeAmountToMajorUnits(summary.amount, summary.currency),
      currency: summary.currency,
      starts_at: summary.startsAt,
    }
    const synced = await withTrialProviderDeadline(signal => syncBentoSubscriberTags(c, emails.map(email => ({ email, ...tags })), signal))
    if (recovery && synced === false)
      throw new Error('Trial subscriber tag sync failed')
    if (!recovery) {
      await Promise.all(emails.map(email => withTrialProviderDeadline(signal => trackBentoEvent(c, email, data, event, signal))))
      return
    }
    // Reserve before delivery. A crash or lost provider response can leave an
    // event unsent, but must never trigger an automatic duplicate confirmation.
    const { customerId, activation } = recovery
    // At most two recipients (organization and user). Keep the lock until both
    // attempts settle, even when one claim or delivery fails.
    const deliveries = await Promise.allSettled(emails.map(async (email) => {
      const recipient = await hashEmailSha256(email)
      // A rejection recorded on the schedule may replace only that exact
      // delivery claim. Never expose addresses or a reusable email hash.
      const key = `rejected_${(await hashEmailSha256(activation.scheduleId + recipient)).slice(0, 30)}`
      const token = crypto.randomUUID()
      const params = [customerId, activation.scheduleId, recipient, token]
      const claim = await adminQuery(c, client => client.query(
        `UPDATE public.trial_schedule_recovery
         SET activation = jsonb_set(activation, '{claimed}', COALESCE(activation->'claimed', '{}'::jsonb) || jsonb_build_object($3::text, $4::text))
         WHERE customer_id = $1 AND activation->>'scheduleId' = $2
           AND (activation->'claimed'->>$3::text IS NULL OR activation->'claimed'->>$3::text = $5)
         RETURNING customer_id`,
        [...params, recovery.schedule.metadata?.[key] ?? null],
      ))
      if (!claim.rows.length)
        return
      const delivery = await withTrialProviderDeadline(signal => sendClaimedBentoEvent(c, email, data, event, signal))
      if (delivery === 'unknown') {
        cloudlogErr({ requestId: c.get('requestId'), message: 'trial event outcome unknown, suppressing replay', orgId, scheduleId: activation.scheduleId })
      }
      if (delivery === 'rejected') {
        const release = () => adminQuery(c, client => client.query(
          `UPDATE public.trial_schedule_recovery
           SET activation = jsonb_set(activation, '{claimed}', (activation->'claimed') - $3::text)
           WHERE customer_id = $1 AND activation->>'scheduleId' = $2 AND activation->'claimed'->>$3::text = $4`,
          params,
        ))
        // A confirmed rejection is safe to release twice even if the first
        // write committed but its acknowledgement was lost.
        await release().catch(release).catch(async () => {
          // Both database writes failed. Leave an independent retry marker
          // on the existing schedule, scoped to this rejected attempt.
          await recovery.stripe.subscriptionSchedules.update(activation.scheduleId, {
            metadata: { [key]: token },
          }, billingRequestOptions)
        })
        throw new Error('Trial event delivery failed')
      }
    }))
    const failed = deliveries.find(result => result.status === 'rejected')
    if (failed)
      throw failed.reason
  }
  catch (error) {
    cloudlogErr({ requestId: c.get('requestId'), message: 'trial plan bento sync failed', orgId, change, error })
    if (recovery)
      throw error
  }
}

interface TrialActivation {
  purgeAfter?: number
  purgedThrough?: string
  orgId: string
  scheduleId: string
  userId?: string
  summary: TrialPlanSummary
}

// Keep app pagination, HTTP purges and recipient lookups outside the lock.
async function finalizeTrial(c: Context, stripe: Stripe, customerId: string, activation: TrialActivation) {
  const { orgId, userId, scheduleId, summary, purgeAfter } = activation
  if (purgeAfter && Date.now() < purgeAfter)
    return
  await purgeTrialAccess(c, customerId, activation)
  const emails = await getTrialPlanBentoEmails(c, orgId, userId, true)
  await withTrialPlanLockForScheduleSync(c, customerId, async () => {
    const current = await readTrialRecovery(c, customerId)
    if (current?.activation?.scheduleId !== scheduleId || current.activation.purgeAfter !== purgeAfter)
      return
    // Cancellation, replacement or Start Now can win while purges run.
    const end = getTrialPlanStartDate(await loadStripeInfoTrialAt(c, customerId))
    if (end && !await findLiveSubscription(stripe, customerId)) {
      const remaining = (await confirmedRenewals(c, stripe, customerId))[0]
      if (!purgeAfter && remaining?.id === scheduleId)
        await notifyBento(c, orgId, userId, 'scheduled', { ...summary, startsAt: end.toISOString() }, { customerId, activation, emails, stripe, schedule: remaining })
      else if (current.active_product)
        await restoreActiveTrialTags(c, emails, current.active_product, summary.planName, !!purgeAfter && !!remaining)
    }
    // A signup job can start removing stale tags before activation and
    // finish after the first tag write. The delayed pass repairs current
    // membership without sending another confirmation.
    if (purgeAfter) {
      await adminQuery(c, client => client.query(
        `DELETE FROM public.trial_schedule_recovery WHERE customer_id = $1
         AND activation->>'scheduleId' = $2 AND activation ? 'purgeAfter'`,
        [customerId, scheduleId],
      ))
      return
    }
    // A denial already in flight at activation can refill the edge after
    // the first purge. The sweeper performs a second pass without sending mail.
    await adminQuery(c, client => client.query(
      `UPDATE public.trial_schedule_recovery
       SET activation = (activation - 'purgedThrough') || jsonb_build_object('purgeAfter', $3::bigint),
           retry_at = pg_catalog.now() + interval '90 seconds'
       WHERE customer_id = $1 AND activation->>'scheduleId' = $2`,
      [customerId, scheduleId, Date.now() + 90_000],
    ))
  })
}

// Checkpoint only batches accepted by both caches. The next bounded attempt
// resumes by app ID even if apps were removed while recovery was pending.
async function purgeTrialAccess(c: Context, customerId: string, activation: TrialActivation) {
  await withTrialProviderDeadline(signal => purgeTrialPage(c, customerId, activation, signal, activation.purgedThrough))
}

async function purgeTrialPage(c: Context, customerId: string, activation: TrialActivation, signal: AbortSignal, after?: string): Promise<void> {
  signal.throwIfAborted()
  const result = await adminQuery(c, client => client.query<{ app_id: string }>(
    'SELECT app_id FROM public.apps WHERE owner_org = $1::uuid AND app_id > $2 ORDER BY app_id LIMIT 101',
    [activation.orgId, after ?? ''],
  ))
  if (!result.rows.length)
    return
  const ids = result.rows.slice(0, 100).map(row => row.app_id)
  const purges = await Promise.allSettled([
    purgePlanCacheForApps(c, ids, signal),
    purgeOnPremCacheForApps(c, ids, signal),
  ])
  if (purges.some(result => result.status === 'rejected' || (result.value !== true && result.value !== 'disabled')))
    throw new Error('Trial activation cache purge failed')
  if (result.rows.length <= 100)
    return
  const cursor = ids[ids.length - 1]!
  const saved = await adminQuery(c, client => client.query(
    `UPDATE public.trial_schedule_recovery
     SET activation = jsonb_set(activation, '{purgedThrough}', to_jsonb($3::text))
     WHERE customer_id = $1 AND activation->>'scheduleId' = $2
       AND (activation ? 'purgeAfter') = $4::boolean RETURNING customer_id`,
    [customerId, activation.scheduleId, cursor, !!activation.purgeAfter],
  ))
  if (!saved.rows.length)
    throw new Error('Trial cache purge checkpoint unavailable')
  return purgeTrialPage(c, customerId, activation, signal, cursor)
}

// Canceling renewal leaves access and the original activation receipt intact.
// A previously paid customer cannot carry that identity into another trial.
async function renewalActivation(c: Context, customerId: string) {
  const result = await adminQuery(c, client => client.query<{ attempt_id: string }>(
    `SELECT r.attempt_id FROM public.trial_activation_receipts r
     JOIN public.stripe_info s ON s.customer_id = r.customer_id
     WHERE r.customer_id = $1 AND r.committed AND r.deleted_at IS NULL AND s.paid_at IS NULL AND s.subscription_id IS NULL
     LIMIT 2`,
    [customerId],
  ))
  if (result.rows.length > 1)
    throw new Error('Ambiguous trial activation receipt')
  return result.rows[0]?.attempt_id
}

export async function scheduleTrialPlan(
  c: Context,
  ctx: InAppBillingContext,
  orgId: string,
  attribution: TrialPlanAttribution = {},
  productId?: string,
  interval: TrialPlanInterval = 'month',
) {
  const state = await resolveTrialPlanProduct(c, ctx, productId, interval)
  if (!state)
    throw simpleError('trial_plan_unavailable', 'This organization is not on a free trial')
  if (!await ensureDefaultPaymentMethod(ctx))
    throw simpleError('missing_payment_method', 'Add a card before starting the plan')

  // Same lock as Start now: a schedule created next to a started-now subscription would
  // charge the org a second time when the trial ends.
  const scheduleUnderLock = async (assertHeld: () => Promise<void>) => {
    const currency = (await getCustomerBilling(ctx.stripe, ctx.customerId)).currency ?? 'usd'
    if (currency !== state.currency)
      throw simpleError('billing_currency_quote_changed', 'Your billing currency changed. Review the plan and try again.')
    await assertHeld()
    if (await findLiveSubscription(ctx.stripe, ctx.customerId))
      throw simpleError('trial_plan_already_subscribed', 'This organization already has a subscription')
    const existing = await confirmedSchedule(c, ctx)
    if (state.productChanged)
      await setStripeInfoProduct(c, ctx.customerId, state.productId)
    const existingPrice = existing?.phases[0]?.items[0]?.price
    const existingPriceId = typeof existingPrice === 'string' ? existingPrice : existingPrice?.id
    const needsReplacement = !!existing && !!existingPriceId && existingPriceId !== state.priceId
    const createsSchedule = !existing || needsReplacement
    if (createsSchedule) {
      await ensureCustomerTaxAddress(ctx, assertHeld)
      const metadata = attributionMetadata(attribution)
      if (Object.keys(metadata).length) {
        await assertHeld()
        await ctx.stripe.customers.update(ctx.customerId, { metadata }, billingRequestOptions)
      }
      const attempt = existing?.metadata?.trial_activation_id ?? await renewalActivation(c, ctx.customerId)
      const scheduleMetadata = {
        [TRIAL_PLAN_SCHEDULE_METADATA_KEY]: 'true',
        org_id: orgId,
        ...(attempt ? { trial_activation_id: attempt } : {}),
      }
      // Create the replacement before canceling any pending schedule so a Stripe failure
      // leaves the previously confirmed automatic start intact.
      await assertHeld()
      const schedule = await ctx.stripe.subscriptionSchedules.create({
        customer: ctx.customerId,
        start_date: Math.floor(state.startsAt.getTime() / 1000),
        end_behavior: 'release',
        default_settings: {
          automatic_tax: { enabled: isAutomaticTaxEnabled(ctx.billingAccount) },
          collection_method: 'charge_automatically',
        },
        // Phase metadata lands on the subscription so the webhook can recognize it.
        phases: [{ currency: state.currency, items: [{ price: state.priceId, quantity: 1 }], metadata: { ...metadata, ...scheduleMetadata } }],
        metadata: scheduleMetadata,
      }, billingRequestOptions)
      cloudlog({ requestId: c.get('requestId'), message: 'trial plan scheduled', orgId, scheduleId: schedule.id, startsAt: state.startsAt.toISOString(), productId: state.productId, interval })
      if (needsReplacement) {
        await cancelPendingTrialPlanSchedulesExcept(
          c,
          ctx.stripe,
          ctx.customerId,
          schedule.id,
          'trial plan schedule replaced by plan change',
          assertHeld,
        )
      }
    }
    // No idempotency key (it would replay a canceled schedule): drop duplicates from concurrent
    // submits instead, on every call so a retry repairs a cleanup that failed earlier.
    await cancelDuplicateTrialPlanSchedules(c, ctx.stripe, ctx.customerId, assertHeld)
    return createsSchedule
  }

  return withTrialPlanLock(c, ctx.customerId, async () => {
    const created = await withBillingProfileLock(c, ctx.billingAccount, ctx.customerId, scheduleUnderLock)
    const summary = await getTrialPlanSummary(c, ctx)
    if (!summary)
      throw simpleError('trial_plan_unavailable', 'This organization is not on a free trial')
    if (created)
      await notifyBento(c, orgId, c.get('auth')?.userId, 'scheduled', summary)
    return summary
  })
}

/**
 * Start a 14-day card-required free trial for a paid-ads organization whose initial trial window is 0 days.
 * Saves the chosen plan + interval as a Stripe subscription schedule starting in 14 days ($0 today)
 * and atomically extends `stripe_info.trial_at`, rolling back the Stripe schedule if the DB guard rejects.
 */
export async function startTrialWithCard(
  c: Context,
  ctx: InAppBillingContext,
  orgId: string,
  attribution: TrialPlanAttribution,
  productId: string | undefined,
  interval: TrialPlanInterval,
  quote: { currency: string, amount: number, standardPrice?: boolean },
): Promise<{ plan: TrialPlanSummary, trialEndsAt: string }> {
  if (!productId)
    throw simpleError('invalid_trial_plan', 'Choose a plan before starting your trial')
  const { data: plan } = await findPlanByProductId(c, productId)
  if (!plan || !isSchedulableTrialPlanName(plan.name))
    throw simpleError('invalid_trial_plan', 'This plan cannot start automatically when the trial ends')
  let nextProductId: string
  try {
    nextProductId = getPlanProductId(plan, ctx.billingAccount)
  }
  catch {
    throw simpleError('invalid_trial_plan', 'This plan cannot start automatically when the trial ends')
  }
  if (nextProductId !== productId)
    throw simpleError('invalid_trial_plan', 'This plan cannot start automatically when the trial ends')

  const activate = async (assertHeld: () => Promise<void>, lockedClient: PgQueryClient) => {
    await assertHeld()
    if (await findLiveSubscription(ctx.stripe, ctx.customerId))
      throw simpleError('trial_plan_already_subscribed', 'This organization already has a subscription')

    const { row, eligible } = await readTrialEligibility(c, ctx, orgId)
    if (!eligible)
      throw simpleError('trial_card_ineligible', 'This organization is not eligible for a card-required free trial')

    if (!await ensureDefaultPaymentMethod(ctx, { assertHeld }))
      throw simpleError('missing_payment_method', 'Add a card before starting the 14-day free trial')

    const billing = await getCustomerBilling(ctx.stripe, ctx.customerId)
    const currency = billing.currency ?? quote.currency
    const tier = quote.standardPrice ? FULL_PRICE_TIER : await trialPriceTierForBilling(c, ctx, { ...billing, currency })
    let priceId: string
    try {
      priceId = getTrialPlanPriceId(plan, ctx.billingAccount, tier, interval)
    }
    catch {
      throw simpleError('invalid_trial_plan', 'This plan cannot start automatically when the trial ends')
    }
    const price = await priceInCurrency(ctx, priceId, currency)

    if (price.currency !== quote.currency || !price.unit_amount || price.unit_amount !== quote.amount)
      throw simpleError('trial_price_changed', 'Confirm the latest price before starting the trial')

    if (await findPendingTrialPlanSchedule(ctx.stripe, ctx.customerId))
      throw simpleError('trial_already_scheduled', 'A trial plan is already scheduled')

    await ensureCustomerTaxAddress(ctx, assertHeld)
    const metadata = attributionMetadata(attribution)
    if (Object.keys(metadata).length) {
      await assertHeld()
      await ctx.stripe.customers.update(ctx.customerId, { metadata }, billingRequestOptions)
    }

    await assertHeld()
    // A hosted subscription checkout can complete without either advisory
    // lock. Close it and check Stripe again before reserving this trial.
    await expireBillingCheckouts(ctx.stripe, ctx.customerId, assertHeld, 'subscription')
    if (await findLiveSubscription(ctx.stripe, ctx.customerId))
      throw simpleError('trial_plan_already_subscribed', 'This organization already has a subscription')
    await assertHeld()
    // Persist recovery before Stripe can accept a schedule, even if its response is lost.
    // The consumer takes this same lock, then cancels on an expired trial or syncs a committed one.
    // Do not start a second create while the first might still arrive at Stripe.
    // Only reconciliation may release this reservation, even after a timeout.
    const attemptId = crypto.randomUUID()
    const reservation = await adminQuery(c, client => client.query(
      `WITH recovery AS (
         INSERT INTO public.trial_schedule_recovery (customer_id, attempt_id, billing_account) VALUES ($1, $2, $3)
         ON CONFLICT (customer_id) DO NOTHING
         RETURNING customer_id
       ) SELECT public.wake_sync_trial_plan_schedule(customer_id, NULL) FROM recovery`,
      [ctx.customerId, attemptId, ctx.billingAccount],
    ))
    if (!reservation.rows.length)
      throw simpleError('trial_activation_pending', 'The previous trial request is still being verified. Try again later.')
    await assertHeld()
    // Access ends at midnight UTC. Round up to guarantee at least 336 hours.
    const day = 86_400_000
    const trialStart = new Date((Math.ceil(Date.now() / day) + TRIAL_CARD_DAYS) * day)
    const schedule = await ctx.stripe.subscriptionSchedules.create({
      customer: ctx.customerId,
      start_date: Math.floor(trialStart.getTime() / 1000),
      end_behavior: 'release',
      default_settings: {
        automatic_tax: { enabled: isAutomaticTaxEnabled(ctx.billingAccount) },
        collection_method: 'charge_automatically',
      },
      phases: [{
        currency,
        items: [{ price: priceId, quantity: 1 }],
        metadata: { ...metadata, org_id: orgId, [TRIAL_PLAN_SCHEDULE_METADATA_KEY]: 'true', trial_activation_id: attemptId },
      }],
      metadata: { [TRIAL_PLAN_SCHEDULE_METADATA_KEY]: 'true', org_id: orgId, trial_activation_id: attemptId },
    }, billingRequestOptions)

    const activation: TrialActivation = {
      orgId,
      scheduleId: schedule.id,
      userId: c.get('auth')?.userId,
      summary: {
        planName: plan.name!,
        productId: nextProductId,
        amount: price.unit_amount ?? 0,
        currency: price.currency,
        interval,
        startsAt: trialStart.toISOString(),
        scheduled: true,
      },
    }
    // The profile lock can be lost during Stripe's create. Leave the durable
    // reservation for cleanup instead of committing a potentially stale quote.
    await assertHeld()
    // A lost COMMIT acknowledgement can mean the trial is already active.
    // Leave uncertain outcomes to locked reconciliation against stripe_info.
    const updated = await lockedClient.query<{ customer_id: string }>(
      `WITH activated AS (
       UPDATE public.stripe_info s
       SET product_id = $2, trial_at = $3, canceled_at = NULL, status = NULL, is_good_plan = true
       FROM public.orgs o
       WHERE s.customer_id = $1
         AND o.id = $4
         AND o.customer_id = s.customer_id
         AND s.paid_at IS NULL
         AND s.subscription_id IS NULL
         AND s.status IS DISTINCT FROM 'deleted'
         AND s.status IS DISTINCT FROM 'succeeded'
         AND (s.canceled_at IS NULL OR (s.status = 'canceled' AND s.canceled_at = s.trial_at))
         AND (ABS(EXTRACT(EPOCH FROM (s.trial_at - o.created_at))) <= 300
           OR (o.created_by = $5 AND s.trial_at = $6 AND s.trial_at > o.created_at + interval '5 minutes'
             AND s.trial_at BETWEEN s.created_at - interval '5 minutes' AND s.created_at))
         AND EXISTS (SELECT 1 FROM public.trial_schedule_recovery WHERE customer_id = $1 AND attempt_id = $8 FOR UPDATE)
       RETURNING s.customer_id
       ), receipt AS (
         INSERT INTO public.trial_activation_receipts (customer_id, attempt_id, billing_account, org_id)
         SELECT customer_id, $8, $9, $4 FROM activated RETURNING customer_id
       )
       UPDATE public.trial_schedule_recovery r SET activation = $7::jsonb
       FROM receipt WHERE r.customer_id = receipt.customer_id
       RETURNING r.customer_id`,
      [ctx.customerId, nextProductId, trialStart.toISOString(), orgId, row.created_by ?? null, row.trial_at, JSON.stringify(activation), attemptId, ctx.billingAccount],
    )
    if (!updated.rows.length) {
      await ctx.stripe.subscriptionSchedules.cancel(schedule.id, {}, billingRequestOptions).catch((cancelError) => {
        cloudlogErr({ requestId: c.get('requestId'), message: 'trial card schedule rollback failed', orgId, customerId: ctx.customerId, scheduleId: schedule.id, error: cancelError })
      })
      throw simpleError('trial_card_ineligible', 'This organization is not eligible for a card-required free trial')
    }

    cloudlog({ requestId: c.get('requestId'), message: 'card-required trial started', orgId, scheduleId: schedule.id, startsAt: trialStart.toISOString(), productId: nextProductId, interval })
    return activation
  }

  // The reservation commits independently, but the access write must use
  // the transaction holding both locks so a connection loss rolls it back.
  const activation = await withBillingProfileLock(c, ctx.billingAccount, ctx.customerId, activate, { lockTrialPlan: true })
  try {
    await finalizeTrial(c, ctx.stripe, ctx.customerId, activation)
  }
  catch (error) {
    // Access already committed. The durable recovery sweep retries finalization.
    cloudlogErr({ requestId: c.get('requestId'), message: 'trial activation finalization pending', orgId, error })
  }
  return { plan: activation.summary, trialEndsAt: activation.summary.startsAt }
}

export interface StartNowSubscriptionInput {
  currency?: string
  customerId: string
  orgId: string
  priceId: string
  paymentMethodId: string
  automaticTax: boolean
  metadata: Record<string, string>
}

// Statuses that mean the customer already has a subscription Stripe bills or may still bill.
const LIVE_SUBSCRIPTION_STATUSES = new Set<Stripe.Subscription.Status>(['active', 'trialing', 'past_due', 'unpaid', 'incomplete'])

// The webhook updates stripe_info only after the fact, so ask Stripe directly.
async function findLiveSubscription(stripe: Stripe, customerId: string) {
  const page = await stripe.subscriptions.list({ customer: customerId, status: 'all', limit: 100 })
  return page.data.find(subscription => LIVE_SUBSCRIPTION_STATUSES.has(subscription.status)) ?? null
}

// Charges the first month right away. error_if_incomplete makes Stripe reject the request
// (no subscription is left behind) when the card is declined or needs authentication.
// Callers hold the per-customer trial plan lock: an existing live subscription is reused when
// it is a started-now plan (a retry after a lost response) and refused otherwise, so two
// requests, other cards or other attribution cookies can never charge twice. No explicit
// idempotency key: Stripe would replay a declined card for 24 hours, so a fixed card could
// never be retried (stripe-node still adds one to its own network retries).
export async function createStartNowSubscription(stripe: Stripe, input: StartNowSubscriptionInput, assertHeld: () => Promise<void> = async () => {}): Promise<{ subscription: Stripe.Subscription, reused: boolean }> {
  const live = await findLiveSubscription(stripe, input.customerId)
  if (live) {
    if (isTrialPlanStartedNow(live))
      return { subscription: live, reused: true }
    throw simpleError('trial_plan_already_subscribed', 'This organization already has a subscription')
  }
  const metadata = {
    ...input.metadata,
    org_id: input.orgId,
    [TRIAL_PLAN_SCHEDULE_METADATA_KEY]: 'true',
    [TRIAL_PLAN_STARTED_NOW_METADATA_KEY]: 'true',
  }
  const params: Stripe.SubscriptionCreateParams = {
    customer: input.customerId,
    ...(input.currency ? { currency: input.currency } : {}),
    items: [{ price: input.priceId, quantity: 1 }],
    default_payment_method: input.paymentMethodId,
    collection_method: 'charge_automatically',
    payment_behavior: 'error_if_incomplete',
    automatic_tax: { enabled: input.automaticTax },
    metadata,
  }
  try {
    await assertHeld()
    return { subscription: await stripe.subscriptions.create(params, billingRequestOptions), reused: false }
  }
  catch (error) {
    const stripeError = error as { type?: string, statusCode?: number, code?: string }
    if (stripeError.type === 'StripeCardError' || stripeError.statusCode === 402)
      throw simpleError('trial_plan_payment_failed', 'The card could not be charged', { code: stripeError.code })
    throw error
  }
}

export function isTrialPlanStartedNow(subscription: Pick<Stripe.Subscription, 'metadata'>) {
  return subscription.metadata?.[TRIAL_PLAN_STARTED_NOW_METADATA_KEY] === 'true'
}

interface LockQueryClient { query: (queryText: string, values?: unknown[]) => Promise<unknown> }

// Holds a transaction-scoped advisory lock on `client` while `run` calls Stripe. `run` never
// uses the connection, so a heartbeat keeps the transaction from going idle: otherwise
// idle_in_transaction_session_timeout would end the session and release the lock mid-charge.
// The timeout stays set so a request that dies without its heartbeat frees the lock.
// The lock guards no writes, so a failed heartbeat or COMMIT after `run` succeeded is logged
// and the Stripe result is still returned.
export async function holdTrialPlanLock<T>(
  c: Context,
  client: LockQueryClient,
  customerId: string,
  run: () => Promise<T>,
  heartbeatMs = Math.floor(TRANSACTION_IDLE_TIMEOUT_MS / 3),
): Promise<{ result: T, connectionLost: boolean }> {
  await client.query(`BEGIN READ WRITE; SET LOCAL statement_timeout = 10000; SET LOCAL idle_in_transaction_session_timeout = ${TRANSACTION_IDLE_TIMEOUT_MS}`)
  let connectionLost = false
  let heartbeat: ReturnType<typeof setInterval> | undefined
  try {
    await client.query('SELECT pg_catalog.pg_advisory_xact_lock(hashtextextended($1, 0))', [`trial_plan:${customerId}`])
    heartbeat = setInterval(() => {
      client.query('SELECT 1').catch((error) => {
        connectionLost = true
        clearInterval(heartbeat)
        cloudlogErr({ requestId: c.get('requestId'), message: 'trial plan lock heartbeat failed', customerId, error })
      })
    }, heartbeatMs)
    const result = await run()
    clearInterval(heartbeat)
    try {
      await client.query('COMMIT')
    }
    catch (error) {
      connectionLost = true
      cloudlogErr({ requestId: c.get('requestId'), message: 'trial plan lock commit failed', customerId, error })
    }
    return { result, connectionLost }
  }
  catch (error) {
    clearInterval(heartbeat)
    await client.query('ROLLBACK').catch(() => {})
    throw error
  }
}

// Serializes every trial plan charge (Start now and the trial-end schedule) per Stripe customer.
async function withTrialPlanLock<T>(c: Context, customerId: string, run: () => Promise<T>): Promise<T> {
  const pool = await getPgClient(c)
  let client: Awaited<ReturnType<typeof checkoutPgClient>> | null = null
  let broken = false
  try {
    client = await checkoutPgClient(pool)
    const { result, connectionLost } = await holdTrialPlanLock(c, client, customerId, run)
    broken = connectionLost
    return result
  }
  finally {
    releasePgClient(pool, client, broken)
    closeClient(c, pool)
  }
}

// Same lock as withTrialPlanLock, but fails when the DB connection drops so queue retries can reconcile Stripe.
async function withTrialPlanLockForScheduleSync(c: Context, customerId: string, run: () => Promise<void>): Promise<void> {
  const pool = await getPgClient(c)
  let client: Awaited<ReturnType<typeof checkoutPgClient>> | null = null
  let broken = false
  try {
    client = await checkoutPgClient(pool)
    const { connectionLost } = await holdTrialPlanLock(c, client, customerId, run)
    broken = connectionLost
    if (connectionLost)
      throw new Error('trial plan schedule sync lock connection lost')
  }
  finally {
    releasePgClient(pool, client, broken)
    closeClient(c, pool)
  }
}

interface StartNowQuote {
  currency: string
  amount: number
}

// Billing displays the pending phase, which can have a different currency or
// regional price from a fresh quote. Read it again under both billing locks.
async function startNowPrice(c: Context, ctx: InAppBillingContext, state: TrialState, quote?: StartNowQuote) {
  const billing = await getCustomerBilling(ctx.stripe, ctx.customerId)
  const schedule = await confirmedSchedule(c, ctx)
  const scheduled = schedule ? await pendingSchedulePrice(ctx, schedule) : null
  // Unquoted legacy requests use the resolved selection, including the
  // monthly default when the caller supplied only an organization ID.
  const override = !quote && scheduled && !matchesTrialPlan(scheduled, state)
  const price = schedule && !override ? scheduled : await priceInCurrency(ctx, state.priceId, state.currency)
  if (!price || (schedule && !matchesTrialPlan(price, state)))
    throw simpleError('trial_plan_unavailable', 'Review the latest trial plan before starting it')
  const currency = billing.currency ?? (schedule && !override ? price.currency : 'usd')
  if (currency !== price.currency)
    throw simpleError('billing_currency_quote_changed', 'Your billing currency changed. Review the plan and try again.')
  if (quote && (quote.currency !== price.currency || quote.amount !== price.unit_amount))
    throw simpleError('trial_price_changed', 'Review the latest price before starting the plan')
  return price
}

function matchesTrialPlan(price: Stripe.Price, state: TrialState) {
  const productId = typeof price.product === 'string' ? price.product : price.product.id
  return productId === state.productId && price.recurring?.interval === state.interval
}

// "Start now": begin the trial plan today instead of when the trial ends. Stripe's billing
// period starts today and the billing cycle (subscription_anchor_start/end) follows it. Usage
// is summed per UTC day from the cycle start date, so today's usage stays in the new cycle.
export async function startTrialPlanNow(
  c: Context,
  ctx: InAppBillingContext,
  orgId: string,
  attribution: TrialPlanAttribution = {},
  productId?: string,
  interval: TrialPlanInterval = 'month',
  quote?: StartNowQuote,
) {
  const state = await resolveTrialPlanProduct(c, ctx, productId, interval)
  if (!state)
    throw simpleError('trial_plan_unavailable', 'This organization is not on a free trial')
  if (!await ensureDefaultPaymentMethod(ctx))
    throw simpleError('missing_payment_method', 'Add a card before starting the plan')
  await ensureCustomerTaxAddress(ctx)
  const metadata = attributionMetadata(attribution)
  if (Object.keys(metadata).length)
    await ctx.stripe.customers.update(ctx.customerId, { metadata })
  const customer = await ctx.stripe.customers.retrieve(ctx.customerId)
  const defaultPaymentMethod = customer.deleted ? null : customer.invoice_settings?.default_payment_method
  const paymentMethodId = typeof defaultPaymentMethod === 'string' ? defaultPaymentMethod : defaultPaymentMethod?.id
  if (!paymentMethodId)
    throw simpleError('missing_payment_method', 'Add a card before starting the plan')

  const { subscription, reused } = await withTrialPlanLock(c, ctx.customerId, async () => withBillingProfileLock(c, ctx.billingAccount, ctx.customerId, async (assertHeld) => {
    const confirmed = await startNowPrice(c, ctx, state, quote)
    state.priceId = confirmed.id
    state.currency = confirmed.currency
    await assertHeld()
    if (state.productChanged)
      await setStripeInfoProduct(c, ctx.customerId, state.productId)
    const created = await createStartNowSubscription(ctx.stripe, {
      customerId: ctx.customerId,
      orgId,
      priceId: state.priceId,
      currency: state.currency,
      paymentMethodId,
      automaticTax: isAutomaticTaxEnabled(ctx.billingAccount),
      metadata,
    }, assertHeld)
    // The plan already started: a pending trial-end schedule would bill a second subscription.
    // Cleaning up under the lock means no schedule can be created after it. The webhook
    // repeats this for the new subscription, so a failure here is retried there.
    try {
      await cancelAllPendingTrialPlanSchedules(c, ctx.stripe, ctx.customerId, `trial plan schedule replaced by start now ${created.subscription.id}`, assertHeld)
    }
    catch (error) {
      cloudlogErr({ requestId: c.get('requestId'), message: 'trial plan start now schedule cleanup failed', orgId, subscriptionId: created.subscription.id, error })
    }
    return created
  }))
  cloudlog({ requestId: c.get('requestId'), message: reused ? 'trial plan already started now' : 'trial plan started now', orgId, subscriptionId: subscription.id, productId: state.productId })
  // A reused subscription may be on another plan than this request picked: report what Stripe
  // bills and put the org's selected product back to it.
  const subscribedPrice = subscription.items?.data[0]?.price
  const subscribedPriceId = typeof subscribedPrice === 'string' ? subscribedPrice : subscribedPrice?.id
  const price = await priceInCurrency(ctx, reused && subscribedPriceId ? subscribedPriceId : state.priceId, subscription.currency ?? state.currency)
  let planName = state.planName
  let planProductId = state.productId
  if (price.id !== state.priceId) {
    planProductId = typeof price.product === 'string' ? price.product : price.product.id
    const { data: plan } = await findPlanByProductId(c, planProductId)
    planName = plan?.name ?? ''
    const error = await setStripeInfoProduct(c, ctx.customerId, planProductId).then(() => null, (updateError: unknown) => updateError)
    if (error)
      cloudlogErr({ requestId: c.get('requestId'), message: 'trial plan start now product restore failed', orgId, subscriptionId: subscription.id, error })
  }
  const summary: TrialPlanSummary = {
    planName,
    productId: planProductId,
    amount: price.unit_amount ?? 0,
    currency: price.currency,
    interval: price.recurring?.interval === 'year' ? 'year' : state.interval,
    startsAt: new Date(subscription.created * 1000).toISOString(),
    scheduled: false,
  }
  if (!reused)
    await notifyBento(c, orgId, c.get('auth')?.userId, 'started_now', summary)
  return { plan: summary, subscriptionId: subscription.id }
}

export async function cancelTrialPlan(c: Context, ctx: InAppBillingContext, orgId: string) {
  // Serialize the Stripe snapshot and notification with activation recovery.
  return withTrialPlanLock(c, ctx.customerId, () => cancelTrialPlanUnderLock(c, ctx, orgId))
}

async function cancelTrialPlanUnderLock(c: Context, ctx: InAppBillingContext, orgId: string) {
  // Cancel before enriching the summary so a temporary Stripe/price error cannot leave the charge active.
  const schedule = await findPendingTrialPlanSchedule(ctx.stripe, ctx.customerId)
  const canceled = await cancelAllPendingTrialPlanSchedules(c, ctx.stripe, ctx.customerId, 'trial plan schedule canceled')
  if (!canceled)
    return getTrialPlanSummary(c, ctx)
  let summary: TrialPlanSummary | null = null
  if (schedule) {
    try {
      summary = await summarizePendingSchedule(c, ctx, schedule)
    }
    catch (error) {
      cloudlogErr({ requestId: c.get('requestId'), message: 'trial plan cancel summary enrichment failed', orgId, error })
      const phase = schedule.phases[0]
      summary = {
        planName: '',
        productId: '',
        amount: 0,
        currency: 'usd',
        interval: 'month',
        startsAt: phase ? new Date(phase.start_date * 1000).toISOString() : new Date().toISOString(),
        scheduled: true,
      }
    }
  }
  const next = summary ? { ...summary, scheduled: false } : null
  if (next)
    await notifyBento(c, orgId, c.get('auth')?.userId, 'canceled', next)
  return next
}

// A subscription bought through checkout replaces the scheduled trial plan: drop the schedule
// so the customer is not billed twice when the trial ends.
// Only a subscription that is live (paid checkout) replaces the trial plan; an incomplete
// checkout that is abandoned must keep the scheduled plan.
const REPLACING_SUBSCRIPTION_STATUSES = new Set<Stripe.Subscription.Status>(['active', 'trialing'])

// A trial plan started now (no schedule) replaces the pending trial-end schedule too.
export async function cancelTrialPlanScheduleForSubscription(c: Context, stripe: Stripe, subscription: Stripe.Subscription) {
  if (subscription.schedule || (isTrialPlanSubscription(subscription) && !isTrialPlanStartedNow(subscription)) || !REPLACING_SUBSCRIPTION_STATUSES.has(subscription.status))
    return
  const customerId = typeof subscription.customer === 'string' ? subscription.customer : subscription.customer.id
  await withTrialPlanLock(c, customerId, async () => {
    await cancelAllPendingTrialPlanSchedules(c, stripe, customerId, `trial plan schedule replaced by subscription ${subscription.id}`)
  })
}

// A trial plan subscription whose first invoice never got paid (e.g. Stripe gave up on it).
export async function isTrialPlanFirstInvoiceUnpaid(stripe: Stripe, subscription: Stripe.Subscription) {
  if (!isTrialPlanSubscription(subscription))
    return false
  const invoiceId = typeof subscription.latest_invoice === 'string' ? subscription.latest_invoice : subscription.latest_invoice?.id
  if (!invoiceId)
    return true
  const invoice = typeof subscription.latest_invoice === 'object' && subscription.latest_invoice
    ? subscription.latest_invoice
    : await stripe.invoices.retrieve(invoiceId)
  return invoice.billing_reason === 'subscription_create' && invoice.status !== 'paid'
}

export function isTrialPlanSubscription(subscription: Pick<Stripe.Subscription, 'metadata'>) {
  return subscription.metadata?.[TRIAL_PLAN_SCHEDULE_METADATA_KEY] === 'true'
}

// A timed-out schedule may surface after the reservation has been released.
// Require a durable negative outcome or deletion before touching a late subscription.
async function reconcileLateTrial(c: Context, stripe: Stripe, customerId: string, attempt: string) {
  await withTrialPlanLockForScheduleSync(c, customerId, () => reconcileAbandonedAttempt(c, stripe, customerId, attempt))
}

async function reconcileAbandonedAttempt(c: Context, stripe: Stripe, customerId: string, attempt: string) {
  const abandoned = await adminQuery(c, client => client.query<{ deleted_at: string | null, billing_account: BillingAccount }>(
    `UPDATE public.trial_activation_receipts
     SET retry_at = pg_catalog.now() + interval '15 minutes'
     WHERE attempt_id = $1 AND customer_id = $2 AND (NOT committed OR deleted_at IS NOT NULL) RETURNING deleted_at, billing_account`,
    [attempt, customerId],
  ))
  if (!abandoned.rows.length)
    throw new Error('Trial activation outcome unavailable')
  const schedules = await listTrialPlanSchedules(stripe, customerId)
  const matching = schedules.filter(schedule => schedule.metadata?.trial_activation_id === attempt)
  if (!matching.length)
    throw new Error('Late trial schedule unavailable')
  await reconcileBatch(matching, schedule => cancelOrphanSchedule(stripe, schedule, abandoned.rows[0]))
  await adminQuery(c, client => client.query(
    `UPDATE public.trial_activation_receipts SET retry_at = NULL
     WHERE attempt_id = $1 AND customer_id = $2 AND (NOT committed OR deleted_at IS NOT NULL)`,
    [attempt, customerId],
  ))
}

// Duplicate and deletion events can outlive the temporary recovery record.
export async function reconcileOrphanTrial(c: Context, stripe: Stripe, subscription: Pick<Stripe.Subscription, 'metadata' | 'customer'>, webhookAccount?: BillingAccount) {
  const attempt = subscription.metadata?.trial_activation_id
  if (!attempt || !isTrialPlanSubscription(subscription))
    return false
  const customerId = typeof subscription.customer === 'string' ? subscription.customer : subscription.customer.id
  if (await activationCommitted(c, customerId, attempt))
    return false
  if (webhookAccount) {
    const route = await adminQuery(c, client => client.query(
      `SELECT 1 FROM public.trial_schedule_recovery
       WHERE attempt_id = $1 AND customer_id = $2 AND billing_account = $3
       UNION ALL SELECT 1 FROM public.trial_activation_receipts
       WHERE attempt_id = $1 AND customer_id = $2 AND billing_account = $3 AND (NOT committed OR deleted_at IS NOT NULL)`,
      [attempt, customerId, webhookAccount],
    ))
    if (!route.rows.length)
      throw new Error('Trial activation outcome unavailable for webhook account')
  }
  const recovery = await readTrialRecovery(c, customerId)
  if (recovery?.attempt_id === attempt && !recovery.activation) {
    const result = await syncPendingTrialPlanScheduleWithTrialAt(c, stripe, customerId)
    if (result === 'failed' || result === 'no_schedule')
      throw new Error('Uncommitted trial cancellation failed')
  }
  else {
    await reconcileLateTrial(c, stripe, customerId, attempt)
  }
  return true
}

// first_paid: the first invoice is paid (convert). unpaid: still waiting for it.
// renewal: a later invoice, handled by the normal subscription flow.
export type TrialPlanFirstInvoiceState = 'orphan' | 'first_paid' | 'unpaid' | 'renewal'

// A schedule-born subscription is active before its first invoice is paid (Stripe finalizes it
// about an hour later). Charge it now and only let the org convert once it is paid; on failure
// the subscription goes past_due and the regular dunning flow takes over.
// Statuses in which we may still collect the first invoice. A canceled or expired
// subscription must never be charged, even by a delayed webhook carrying an old snapshot.
const COLLECTIBLE_SUBSCRIPTION_STATUSES = new Set<Stripe.Subscription.Status>(['active', 'past_due'])

export async function settleTrialPlanFirstInvoice(c: Context, stripe: Stripe, eventSubscription: Stripe.Subscription, account: BillingAccount): Promise<TrialPlanFirstInvoiceState> {
  // Work from the live subscription, not the webhook snapshot.
  const subscription = await stripe.subscriptions.retrieve(eventSubscription.id)
  if (await reconcileOrphanTrial(c, stripe, subscription))
    return 'orphan'
  if (!subscription.metadata?.trial_activation_id)
    return collectFirstInvoice(c, stripe, subscription)

  const customerId = typeof subscription.customer === 'string' ? subscription.customer : subscription.customer.id
  return withBillingProfileLock(c, account, customerId, async (assertHeld, client) => {
    // Deletion cancels Stripe under the same locks. Do not collect on a snapshot
    // from before cancellation, or let deletion remove the org mid-payment.
    const org = await client.query('SELECT 1 FROM public.orgs WHERE customer_id = $1 FOR KEY SHARE', [customerId])
    if (!org.rows.length)
      return 'orphan'
    const current = await stripe.subscriptions.retrieve(subscription.id, {}, billingRequestOptions)
    return collectFirstInvoice(c, stripe, current, assertHeld)
  }, { lockTrialPlan: true })
}

async function collectFirstInvoice(c: Context, stripe: Stripe, subscription: Stripe.Subscription, assertHeld?: () => Promise<void>): Promise<TrialPlanFirstInvoiceState> {
  const invoiceId = typeof subscription.latest_invoice === 'string' ? subscription.latest_invoice : subscription.latest_invoice?.id
  if (!invoiceId)
    return 'unpaid'
  let invoice = await stripe.invoices.retrieve(invoiceId)
  if (invoice.billing_reason !== 'subscription_create')
    return 'renewal'
  if (invoice.status !== 'paid' && !COLLECTIBLE_SUBSCRIPTION_STATUSES.has(subscription.status)) {
    cloudlog({ requestId: c.get('requestId'), message: 'trial plan first invoice not collected: subscription no longer live', subscriptionId: subscription.id, status: subscription.status })
    return 'unpaid'
  }
  for (const status of ['draft', 'open'] as const) {
    if (invoice.status !== status)
      continue
    await assertHeld?.()
    try {
      invoice = status === 'draft'
        ? await stripe.invoices.finalizeInvoice(invoice.id)
        : await stripe.invoices.pay(invoice.id, { off_session: true })
    }
    catch (error) {
      // Card declined, authentication required, or another event already finalized/paid it.
      cloudlog({ requestId: c.get('requestId'), message: 'trial plan first invoice not paid yet', subscriptionId: subscription.id, invoiceId, error })
      invoice = await stripe.invoices.retrieve(invoiceId)
      break
    }
  }
  if (invoice.status !== 'paid')
    return 'unpaid'
  // The schedule only existed to start the plan: release it so plan changes and
  // cancellation work like any other subscription.
  if (subscription.schedule)
    await releaseTrialPlanSchedule(c, stripe, subscription.id)
  return 'first_paid'
}

// Stripe rejects direct updates to a subscription a schedule still manages. Release the
// trial plan schedule (it only existed to start the plan) so cancel/resume work; other
// schedules keep their future phases.
export async function releaseTrialPlanSchedule(c: Context, stripe: Stripe, subscriptionId: string) {
  const subscription = await stripe.subscriptions.retrieve(subscriptionId)
  const scheduleId = typeof subscription.schedule === 'string' ? subscription.schedule : subscription.schedule?.id
  if (!scheduleId)
    return
  const schedule = await stripe.subscriptionSchedules.retrieve(scheduleId)
  if (schedule.metadata?.[TRIAL_PLAN_SCHEDULE_METADATA_KEY] !== 'true' || (schedule.status !== 'active' && schedule.status !== 'not_started'))
    return
  try {
    await stripe.subscriptionSchedules.release(scheduleId)
  }
  catch (error) {
    // A concurrent caller (webhook settlement vs. in-app cancel) may have released it first.
    const latest = await stripe.subscriptionSchedules.retrieve(scheduleId)
    if (latest.status === 'active' || latest.status === 'not_started')
      throw error
    return
  }
  cloudlog({ requestId: c.get('requestId'), message: 'trial plan schedule released', subscriptionId, scheduleId })
}
