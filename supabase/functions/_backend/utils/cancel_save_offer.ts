import type { Context } from 'hono'
import type { CancelFeedback, InAppBillingContext } from './stripe_in_app.ts'
import Stripe from 'stripe'
import { stripeAmountToMajorUnits } from '../../shared/stripe-amount.ts'
import {
  completeCreditsSaveOfferAfterCancel as completeCreditsSaveOfferAfterCancelQuery,
  declineCancelSaveOffer as declineCancelSaveOfferQuery,
  findPlanNameByProductId,
  findPlanPricingByProductIds,
  getCancelSaveOfferForAccept,
  getOrgAvailableCredits,
  getUnfinishedCreditSaveOffer,
  hasAcceptedOrAcceptingSaveOffer,
  insertCancelSaveCreditGrant,
  insertCancelSaveCreditTransaction,
  insertCancelSaveOffer,
  linkSaveOfferCreditGrant,
  listStaleAcceptingSaveOffers,
  lockSaveOfferForCreditGrant,
  markCreditsSaveOfferAccepted,
  markSaveOfferDiscountAccepted,
  recordAcceptedDiscountSaveOffer,
  releaseAcceptingSaveOffer,
  releaseStaleSaveOffers,
  renewAcceptingSaveOffer,
  reserveOfferedSaveOffer,
  reuseCancelSaveOffer,
} from './billing_queries.generated.ts'
import { FULL_PRICE_TIER, isPriceTier, tierPricePercent } from './country_price_tier.ts'
import { simpleError } from './hono.ts'
import { cloudlog, cloudlogErr } from './logging.ts'
import { closeClient, getPgClient, withPgTransaction } from './pg.ts'
import { limit, where } from './reylo_clauses.ts'
import { plansFull } from './shared_queries/billing.generated.ts'
import { getActiveSubscriptionId, lookupActiveSubscriptionId, syncSubscriptionData } from './stripe.ts'
import { getPlanPriceId, getPlanProductId, getPriceAmount, getRegionalPlanPriceId, getRegionalPriceTier } from './stripe_billing.ts'
import { scheduleSubscriptionCancel } from './stripe_in_app.ts'
import { getTrialPriceTier } from './stripe_trial_plan.ts'

// Cancel flow save offer. What a monthly customer who starts to cancel is offered
// depends on the reason they give:
// - 'credits' for customers who barely use Capgo ("unused", "other"): a discount on
//   a plan they do not need does not help, so they stop the monthly plan at period
//   end and get usage credits worth one month of it to keep shipping updates.
// - 'discount' for everyone else: a percent off the next months.
// Customers who already hold credits are offered nothing. Each offer and its outcome
// is stored in public.cancel_save_offers so the admin dashboard can chart saves over
// time and whether customers kept paying once the discount ended.

export type CancelSaveOfferType = 'discount' | 'credits'

export const CANCEL_SAVE_OFFER_PERCENT_OFF = 50
export const CANCEL_SAVE_OFFER_DURATION_MONTHS = 3
export const CANCEL_SAVE_YEARLY_DURATION_MONTHS = 12
// Same ids in both Stripe accounts; created on first use.
export const CANCEL_SAVE_COUPON_ID = `capgo_cancel_save_${CANCEL_SAVE_OFFER_PERCENT_OFF}_${CANCEL_SAVE_OFFER_DURATION_MONTHS}m`
export const CANCEL_SAVE_YEARLY_COUPON_ID = `capgo_cancel_save_yearly_${CANCEL_SAVE_OFFER_PERCENT_OFF}_once`
const CANCEL_SAVE_COUPON_IDS = new Set([CANCEL_SAVE_COUPON_ID, CANCEL_SAVE_YEARLY_COUPON_ID])
// Reasons where using less, not paying less, is the problem.
const CREDITS_REASONS: readonly CancelFeedback[] = ['unused', 'other']
export const CANCEL_SAVE_CREDITS_EXPIRY_MONTHS = 12
// A reopened cancel dialog reuses the unanswered offer instead of counting a new one.
const OFFER_REUSE_HOURS = 24
// An accept that has not finished after this long failed without releasing its
// reservation (killed request): the subscription has no discount, so free it.
const STALE_ACCEPTING_MINUTES = 15

export const DOWNGRADE_PLAN_TARGET: Record<string, string> = {
  Enterprise: 'Team',
  Team: 'Maker',
  Maker: 'Solo',
}

export interface DowngradePlanOption {
  planName: string
  productId: string
  amount: number
  currency: string
  interval: 'month' | 'year'
}

export interface CancelSaveAlternatives {
  pauseAvailable: boolean
  downgradeOption: DowngradePlanOption | null
}

interface DiscountOffer {
  id: string
  type: 'discount'
  interval: 'month' | 'year'
  percentOff: number
  durationMonths: number
  monthlyAmount: number
  discountedAmount: number
  currency: string
}

interface CreditsOffer {
  id: string
  type: 'credits'
  credits: number
  monthlyAmount: number
  currency: string
}

export type CancelSaveOffer = DiscountOffer | CreditsOffer

interface OfferRow {
  id: string
  subscription_id: string
  reason: string
  offer_type: CancelSaveOfferType
  monthly_amount: string | number | bigint
  currency: string
  coupon_id: string | null
  percent_off: number | null
  duration_months: number | null
  credits: string | number | null
}

function toOffer(row: OfferRow): CancelSaveOffer {
  const monthlyAmount = Number(row.monthly_amount)
  if (row.offer_type === 'credits')
    return { id: row.id, type: 'credits', credits: Number(row.credits), monthlyAmount, currency: row.currency }
  const percentOff = row.percent_off ?? CANCEL_SAVE_OFFER_PERCENT_OFF
  const interval: 'month' | 'year' = row.coupon_id === CANCEL_SAVE_YEARLY_COUPON_ID ? 'year' : 'month'
  return {
    id: row.id,
    type: 'discount',
    interval,
    percentOff,
    durationMonths: row.duration_months ?? (interval === 'year' ? CANCEL_SAVE_YEARLY_DURATION_MONTHS : CANCEL_SAVE_OFFER_DURATION_MONTHS),
    monthlyAmount,
    discountedAmount: Math.round(monthlyAmount * (100 - percentOff) / 100),
    currency: row.currency,
  }
}

/**
 * Credits worth one month of what the customer actually pays. One credit costs one US dollar.
 * When the customer's actual billed monthly USD is known (e.g. a PPP regional price), cap at
 * the plan's monthly list price so a $7/mo PPP Solo customer gets 7 credits, never 14.
 */
export function creditsForPlanPrice(priceM: number | string | null | undefined, actualBilledMonthlyUsd?: number | null): number | null {
  const listRaw = priceM != null ? Number(priceM) : Number.NaN
  const listPrice = Number.isFinite(listRaw) && listRaw > 0 ? listRaw : null
  const billedRaw = actualBilledMonthlyUsd != null ? Number(actualBilledMonthlyUsd) : Number.NaN
  const billedPrice = Number.isFinite(billedRaw) && billedRaw > 0 ? billedRaw : null

  if (billedPrice !== null) {
    const capped = listPrice !== null ? Math.min(billedPrice, listPrice) : billedPrice
    const credits = Math.max(1, Math.round(capped))
    return Number.isFinite(credits) && credits > 0 ? credits : null
  }

  if (listPrice === null)
    return null
  const credits = Math.ceil(listPrice)
  return Number.isFinite(credits) && credits > 0 ? credits : null
}

export interface PlanPricingInfo {
  price_m?: number | string | null
  price_amounts?: unknown
  regional_price_ids?: unknown
}

/**
 * Resolves the customer's actual billed monthly amount in USD across licensed subscription items.
 * Prefers exact USD amounts from plans.price_amounts, then direct USD Stripe unit_amounts,
 * then regional tier share of plans.price_m for non-USD currencies.
 */
export function actualMonthlyUsdForSubscription(subscription: Stripe.Subscription, plan?: PlanPricingInfo | null): number | null {
  let totalMonthlyUsd = 0
  let resolvedAny = false
  const currency = (subscription.currency || 'usd').toLowerCase()
  const listPriceM = plan?.price_m != null && Number.isFinite(Number(plan.price_m)) && Number(plan.price_m) > 0
    ? Number(plan.price_m)
    : null

  for (const item of subscription.items.data) {
    const recurring = item.price.recurring
    if (!recurring || recurring.usage_type === 'metered')
      continue
    if (recurring.interval_count !== 1 || (recurring.interval !== 'month' && recurring.interval !== 'year'))
      return null

    const quantity = item.quantity ?? 1
    const divisor = recurring.interval === 'year' ? 12 : 1
    const priceId = item.price.id

    const storedAmountUsd = priceId ? getPriceAmount(plan?.price_amounts, priceId) : null
    if (storedAmountUsd !== null && storedAmountUsd > 0) {
      totalMonthlyUsd += (storedAmountUsd * quantity) / divisor
      resolvedAny = true
      continue
    }

    if (currency === 'usd' && item.price.unit_amount && item.price.unit_amount > 0) {
      totalMonthlyUsd += (stripeAmountToMajorUnits(item.price.unit_amount * quantity, 'usd')) / divisor
      resolvedAny = true
      continue
    }

    if (listPriceM !== null) {
      const metadataTier = item.price.metadata?.capgo_tier
      const tier = (priceId ? getRegionalPriceTier(plan?.regional_price_ids, priceId) : null)
        ?? (isPriceTier(metadataTier) ? metadataTier : null)
      if (tier && tier !== FULL_PRICE_TIER) {
        totalMonthlyUsd += (listPriceM * tierPricePercent(tier) / 100) * quantity
        resolvedAny = true
        continue
      }
    }

    return null
  }

  return resolvedAny && totalMonthlyUsd > 0 ? totalMonthlyUsd : null
}

/** True when leftover credits already cover at least a full month of the subscription. */
export function hasSufficientUsageCredits(availableCredits: number | string | null | undefined, monthlyUsd: number | null): boolean {
  const balance = Number(availableCredits ?? 0)
  if (!Number.isFinite(balance) || balance <= 0)
    return false
  if (monthlyUsd === null || !Number.isFinite(monthlyUsd) || monthlyUsd <= 0)
    return true
  return balance >= monthlyUsd
}

/** Which offer fits the reason, falling back to the discount when credits cannot be priced. */
export function offerTypeFor(reason: CancelFeedback, credits: number | null, interval: 'month' | 'year' = 'month'): CancelSaveOfferType {
  if (interval === 'year')
    return 'discount'
  return CREDITS_REASONS.includes(reason) && credits !== null ? 'credits' : 'discount'
}

/** Stripe products of the plan items (not metered usage), to find the Capgo plan. */
export function planProductIds(subscription: Stripe.Subscription): string[] {
  return subscription.items.data
    .filter(item => item.price.recurring?.usage_type !== 'metered')
    .map(item => typeof item.price.product === 'string' ? item.price.product : item.price.product?.id)
    .filter((id): id is string => !!id)
}

export interface SaveableSubscriptionAmount {
  /** Monthly equivalent in minor units (annual amount / 12 for yearly subscriptions). */
  amount: number
  /** Full billed amount per cycle in minor units. */
  billingAmount: number
  currency: string
  interval: 'month' | 'year'
}

/**
 * The price the offer is based on, or null when the subscription cannot be saved this way:
 * not active, already ending, already paused, already discounted, or billed on an unsupported interval.
 * Supports both monthly (1 month) and yearly (1 year) subscriptions.
 */
export function getSaveableMonthlyAmount(subscription: Stripe.Subscription): SaveableSubscriptionAmount | null {
  if (subscription.status !== 'active' || subscription.cancel_at_period_end || subscription.cancel_at || subscription.pause_collection)
    return null
  if ((subscription.discounts ?? []).length > 0)
    return null
  let billingAmount = 0
  let interval: 'month' | 'year' | null = null
  for (const item of subscription.items.data) {
    const recurring = item.price.recurring
    if (!recurring || recurring.interval_count !== 1)
      return null
    if (recurring.interval !== 'month' && recurring.interval !== 'year')
      return null
    // Metered usage is billed in arrears and does not set the plan price.
    if (recurring.usage_type === 'metered')
      continue
    if (interval && interval !== recurring.interval)
      return null
    interval = recurring.interval
    billingAmount += (item.price.unit_amount ?? 0) * (item.quantity ?? 1)
  }
  if (!interval || billingAmount <= 0)
    return null
  const amount = interval === 'year' ? Math.round(billingAmount / 12) : billingAmount
  return amount > 0 ? { amount, billingAmount, currency: subscription.currency, interval } : null
}

async function ensureCoupon(c: Context, stripe: Stripe, couponId: string) {
  try {
    await stripe.coupons.retrieve(couponId)
    return
  }
  catch (error) {
    if (!(error instanceof Stripe.errors.StripeInvalidRequestError && error.code === 'resource_missing'))
      throw error
  }
  try {
    if (couponId === CANCEL_SAVE_YEARLY_COUPON_ID) {
      await stripe.coupons.create({
        id: couponId,
        name: `Stay with Capgo: ${CANCEL_SAVE_OFFER_PERCENT_OFF}% off your next renewal`,
        percent_off: CANCEL_SAVE_OFFER_PERCENT_OFF,
        duration: 'once',
      })
    }
    else {
      await stripe.coupons.create({
        id: couponId,
        name: `Stay with Capgo: ${CANCEL_SAVE_OFFER_PERCENT_OFF}% off for ${CANCEL_SAVE_OFFER_DURATION_MONTHS} months`,
        percent_off: CANCEL_SAVE_OFFER_PERCENT_OFF,
        duration: 'repeating',
        duration_in_months: CANCEL_SAVE_OFFER_DURATION_MONTHS,
      })
    }
  }
  catch (createError) {
    // Another request created it first.
    if (createError instanceof Stripe.errors.StripeInvalidRequestError && createError.code === 'resource_already_exists')
      return
    cloudlogErr({ requestId: c.get('requestId'), message: 'cancel save coupon create failed', couponId, error: createError })
    throw createError
  }
}

type PgClient = Awaited<ReturnType<typeof getPgClient>>

async function withPg<T>(c: Context, run: (pg: PgClient) => Promise<T>): Promise<T> {
  const pg = await getPgClient(c)
  try {
    return await run(pg)
  }
  finally {
    await closeClient(c, pg)
  }
}

async function retrieveSubscription(ctx: InAppBillingContext, subscriptionId: string) {
  return await ctx.stripe.subscriptions.retrieve(subscriptionId, { expand: ['discounts', 'latest_invoice'] })
}

/** The offer to show before canceling, or null when this customer is not eligible. */
export async function prepareCancelSaveOffer(c: Context, ctx: InAppBillingContext, orgId: string, reason: CancelFeedback): Promise<CancelSaveOffer | null> {
  const subscriptionId = await getActiveSubscriptionId(c, ctx.customerId)
  if (!subscriptionId)
    return null
  const subscription = await retrieveSubscription(ctx, subscriptionId)
  const saveable = getSaveableMonthlyAmount(subscription)
  if (!saveable)
    return null
  const products = planProductIds(subscription)

  return await withPg(c, async (pg) => {
    // Credits granted on this subscription while it still renews (saveable above:
    // active, not canceling) mean the switch never finished. Offer it again so
    // accepting completes the cancellation, without a second grant.
    const unfinished = await getUnfinishedCreditSaveOffer.run(pg, {
      customerId: ctx.customerId,
      subscriptionId,
    })
    if (unfinished)
      return toOffer(unfinished)

    const rawPlanRow = products.length > 0
      ? await findPlanPricingByProductIds.run(pg, { productIds: products })
      : null
    const planRow = rawPlanRow
      ? { ...rawPlanRow, price_m: Number(rawPlanRow.price_m) }
      : undefined

    const actualMonthlyUsd = actualMonthlyUsdForSubscription(subscription, planRow)
    const fallbackMonthlyUsd = planRow?.price_m != null && Number(planRow.price_m) > 0
      ? Number(planRow.price_m)
      : stripeAmountToMajorUnits(saveable.amount, saveable.currency)
    const effectiveMonthlyUsd = actualMonthlyUsd ?? fallbackMonthlyUsd

    // Only skip save offers when leftover credits already cover at least one full month of the plan.
    // Orgs with small leftover balances (e.g. $1) still receive a save offer.
    const balanceRow = await getOrgAvailableCredits.run(pg, { orgId })
    if (hasSufficientUsageCredits(balanceRow.available_credits, effectiveMonthlyUsd))
      return null

    let planCredits: number | null = null
    if (saveable.interval === 'month' && CREDITS_REASONS.includes(reason) && (planRow || actualMonthlyUsd !== null)) {
      planCredits = creditsForPlanPrice(planRow?.price_m, actualMonthlyUsd)
    }
    const offerType = offerTypeFor(reason, planCredits, saveable.interval)
    const credits = offerType === 'credits' ? planCredits : null
    const couponId = saveable.interval === 'year' ? CANCEL_SAVE_YEARLY_COUPON_ID : CANCEL_SAVE_COUPON_ID
    const durationMonths = saveable.interval === 'year' ? CANCEL_SAVE_YEARLY_DURATION_MONTHS : CANCEL_SAVE_OFFER_DURATION_MONTHS

    // A stale reservation that never reached Stripe goes back, instead of blocking this
    // customer forever. Credits without a grant never did. A discount is read again from
    // its own subscription now (not trusted from the read above): found, it is recorded
    // as accepted; unreadable, it waits. Every accept attempt restarts the stale clock,
    // so no attempt still applying its discount is this old.
    const stale = await listStaleAcceptingSaveOffers.run(pg, {
      customerId: ctx.customerId,
      staleMinutes: STALE_ACCEPTING_MINUTES,
    })
    const releasable: string[] = []
    for (const row of stale) {
      if (row.offer_type !== 'discount') {
        releasable.push(row.id)
        continue
      }
      const discount = await retrieveSubscription(ctx, row.subscription_id).then(other => discountFor(other)).catch(() => undefined)
      if (discount === undefined)
        continue
      if (!discount) {
        releasable.push(row.id)
        continue
      }
      await markSaveOfferDiscountAccepted.run(pg, {
        offerId: row.id,
        discountStart: new Date(discount.start * 1000).toISOString(),
        discountEnd: discount.end ? new Date(discount.end * 1000).toISOString() : addMonths(discount.start, row.duration_months ?? CANCEL_SAVE_OFFER_DURATION_MONTHS),
      })
    }
    if (releasable.length > 0) {
      // Still stale: an accept retry that renewed the row since the select keeps it.
      await releaseStaleSaveOffers.run(pg, {
        offerIds: releasable,
        staleMinutes: STALE_ACCEPTING_MINUTES,
      })
    }

    const accepted = await hasAcceptedOrAcceptingSaveOffer.run(pg, { customerId: ctx.customerId })
    if (accepted)
      return null

    const reused = await reuseCancelSaveOffer.run(pg, {
      customerId: ctx.customerId,
      subscriptionId,
      reason,
      monthlyAmount: saveable.amount,
      currency: saveable.currency,
      reuseHours: OFFER_REUSE_HOURS,
      offerType,
      credits: credits !== null ? String(credits) : null,
      couponId: offerType === 'discount' ? couponId : null,
    })
    if (reused)
      return toOffer(reused)

    const discount = offerType === 'discount'
    const inserted = await insertCancelSaveOffer.run(pg, {
      orgId,
      customerId: ctx.customerId,
      subscriptionId,
      billingAccount: ctx.billingAccount,
      reason,
      monthlyAmount: saveable.amount,
      currency: saveable.currency,
      offerType,
      couponId: discount ? couponId : null,
      percentOff: discount ? CANCEL_SAVE_OFFER_PERCENT_OFF : null,
      durationMonths: discount ? durationMonths : null,
      credits: credits !== null ? String(credits) : null,
    })
    cloudlog({ requestId: c.get('requestId'), message: 'cancel save offer shown', customerId: ctx.customerId, subscriptionId, reason, offerType })
    return toOffer(inserted)
  })
}

function discountFor(subscription: Stripe.Subscription) {
  for (const discount of subscription.discounts ?? []) {
    if (typeof discount === 'string')
      continue
    const coupon = discount.source?.coupon
    const couponId = typeof coupon === 'string' ? coupon : coupon?.id
    if (couponId && CANCEL_SAVE_COUPON_IDS.has(couponId))
      return discount
  }
  return null
}

function isMonthlySubscriptionForPause(subscription: Pick<Stripe.Subscription, 'items'>): boolean {
  const licensedItems = subscription.items.data.filter(item => item.price?.recurring?.usage_type !== 'metered')
  return licensedItems.length > 0
    && subscription.items.data.every(
      item => item.price?.recurring?.interval === 'month' && (item.price.recurring.interval_count ?? 1) === 1,
    )
}

/** Pause and plan-downgrade alternatives shown in the cancel flow alongside any discount/credits offer. */
export async function getCancelSaveAlternatives(c: Context, ctx: InAppBillingContext): Promise<CancelSaveAlternatives> {
  const subscriptionId = await getActiveSubscriptionId(c, ctx.customerId)
  if (!subscriptionId)
    return { pauseAvailable: false, downgradeOption: null }
  const subscription = await retrieveSubscription(ctx, subscriptionId)
  if (subscription.status !== 'active' || subscription.cancel_at_period_end || subscription.cancel_at || subscription.pause_collection)
    return { pauseAvailable: false, downgradeOption: null }

  const pauseAvailable = !subscription.schedule && isMonthlySubscriptionForPause(subscription)
  const licensedItems = subscription.items.data.filter(item => item.price.recurring?.usage_type !== 'metered')
  const latestInvoice = subscription.latest_invoice && typeof subscription.latest_invoice === 'object'
    ? subscription.latest_invoice
    : (typeof subscription.latest_invoice === 'string' && ctx.stripe.invoices?.retrieve
        ? await ctx.stripe.invoices.retrieve(subscription.latest_invoice)
        : null)
  const latestInvoicePaid = !!latestInvoice
    && latestInvoice.status === 'paid'
    && !(typeof latestInvoice.amount_remaining === 'number' && latestInvoice.amount_remaining > 0)
  if (licensedItems.length !== 1 || subscription.schedule || !latestInvoicePaid)
    return { pauseAvailable, downgradeOption: null }

  const item = licensedItems[0]!
  const interval = item.price.recurring?.interval
  if ((interval !== 'month' && interval !== 'year') || item.price.recurring?.interval_count !== 1)
    return { pauseAvailable, downgradeOption: null }

  const currentProductId = typeof item.price.product === 'string' ? item.price.product : item.price.product?.id
  if (!currentProductId)
    return { pauseAvailable, downgradeOption: null }

  const targetPlan = await withPg(c, async (pg) => {
    const currentRow = await findPlanNameByProductId.run(pg, { productId: currentProductId })
    const targetName = currentRow?.name ? DOWNGRADE_PLAN_TARGET[currentRow.name] : undefined
    if (!targetName)
      return null
    const [targetRow] = await plansFull.extend(where`${plansFull.$name} = ${targetName}`, limit(1)).run(pg)
    return targetRow ?? null
  })

  if (!targetPlan)
    return { pauseAvailable, downgradeOption: null }

  try {
    const targetProductId = getPlanProductId(targetPlan, ctx.billingAccount)
    const tier = targetPlan.regional_price_ids ? await getTrialPriceTier(c, ctx).catch(() => FULL_PRICE_TIER) : FULL_PRICE_TIER
    const targetPriceId = getRegionalPlanPriceId(targetPlan.regional_price_ids, tier, ctx.billingAccount, interval)
      ?? getPlanPriceId(targetPlan, ctx.billingAccount, interval)
    const price = await ctx.stripe.prices.retrieve(targetPriceId, { expand: ['currency_options'] })
    const currency = subscription.currency.toLowerCase()
    const amount = price.currency === currency
      ? price.unit_amount
      : price.currency_options?.[currency]?.unit_amount ?? null
    if (!amount || amount <= 0)
      return { pauseAvailable, downgradeOption: null }
    return {
      pauseAvailable,
      downgradeOption: {
        planName: targetPlan.name,
        productId: targetProductId,
        amount,
        currency,
        interval,
      },
    }
  }
  catch (error) {
    cloudlogErr({ requestId: c.get('requestId'), message: 'cancel save downgrade option failed', customerId: ctx.customerId, error })
    return { pauseAvailable, downgradeOption: null }
  }
}

function addMonths(seconds: number, months: number) {
  const date = new Date(seconds * 1000)
  date.setUTCMonth(date.getUTCMonth() + months)
  return date.toISOString()
}

const UNIQUE_VIOLATION = '23505'

interface AcceptRow extends OfferRow {
  org_id: string
  outcome: 'offered' | 'accepting' | 'accepted' | 'declined'
  discount_end: string | null
  credit_grant_id: string | null
}

/**
 * Reserves the customer's one save before Stripe is touched: the partial unique
 * index on (customer_id) for accepting/accepted rejects a second reservation, even
 * from an older unanswered offer. Returns the offer in its current state.
 */
async function reserveOffer(c: Context, customerId: string, offerId: string): Promise<AcceptRow | null> {
  return await withPg(c, async (pg) => {
    const select = () => getCancelSaveOfferForAccept.run(pg, { offerId, customerId })
    let row = await select()
    if (row?.outcome === 'accepting') {
      // A retry rejoins the reservation: restart its stale clock, so the cleanup never
      // frees it while this attempt is still talking to Stripe. Both updates lock the row
      // and check its state: if the cleanup freed it first, reserve it again below.
      const renewed = await renewAcceptingSaveOffer.run(pg, { offerId, customerId })
      // Reread: the cleanup may have freed it and another accept reserved it again since
      // the first read, with the amounts of a newer offer. Reserved, the row no longer changes.
      if (renewed)
        return await select()
      row = await select()
    }
    if (row?.outcome !== 'offered')
      return row ?? null
    try {
      await reserveOfferedSaveOffer.run(pg, { offerId, customerId })
    }
    catch (error) {
      // The customer already took (or is taking) a save with another offer.
      if ((error as { code?: unknown })?.code === UNIQUE_VIOLATION)
        return null
      throw error
    }
    // A concurrent request may have moved it on; report what is stored now.
    return await select()
  })
}

async function releaseOffer(c: Context, customerId: string, offerId: string) {
  await withPg(c, pg => releaseAcceptingSaveOffer.run(pg, { offerId, customerId })).catch((error) => {
    // prepareCancelSaveOffer frees it later once it is stale.
    cloudlogErr({ requestId: c.get('requestId'), message: 'cancel save offer release failed', customerId, offerId, error })
  })
}

async function applyDiscount(c: Context, ctx: InAppBillingContext, subscriptionId: string, offerId: string, couponId: string) {
  const current = await retrieveSubscription(ctx, subscriptionId)
  // A retried accept finds the discount it already applied.
  if (discountFor(current))
    return current
  if (!getSaveableMonthlyAmount(current))
    throw simpleError('cancel_offer_unavailable', 'This offer is no longer available')
  await ensureCoupon(c, ctx.stripe, couponId)
  return await ctx.stripe.subscriptions.update(subscriptionId, {
    discounts: [{ coupon: couponId }],
    expand: ['discounts'],
  }, { idempotencyKey: `cancel_save_offer:${offerId}` })
}

async function acceptDiscount(c: Context, ctx: InAppBillingContext, offer: AcceptRow): Promise<{ discountEnd: string }> {
  const subscriptionId = offer.subscription_id
  const couponId = offer.coupon_id ?? CANCEL_SAVE_COUPON_ID
  let discount: Stripe.Discount | null
  try {
    discount = discountFor(await applyDiscount(c, ctx, subscriptionId, offer.id, couponId))
  }
  catch (error) {
    cloudlogErr({ requestId: c.get('requestId'), message: 'cancel save discount failed', customerId: ctx.customerId, offerId: offer.id, error })
    // An earlier attempt, or this failed call, may have applied the discount: look before releasing.
    const after = await retrieveSubscription(ctx, subscriptionId).then(subscription => discountFor(subscription)).catch(() => undefined)
    // Stripe unreadable: keep the reservation, a retry (or the stale cleanup) reconciles it.
    if (after === undefined)
      throw error
    if (!after) {
      await releaseOffer(c, ctx.customerId, offer.id)
      throw error
    }
    discount = after
  }
  if (!discount) {
    await releaseOffer(c, ctx.customerId, offer.id)
    throw simpleError('cancel_offer_failed', 'The discount could not be applied')
  }
  const discountStart = new Date(discount.start * 1000).toISOString()
  const discountEnd = discount.end ? new Date(discount.end * 1000).toISOString() : addMonths(discount.start, offer.duration_months ?? CANCEL_SAVE_OFFER_DURATION_MONTHS)

  // The discount is on the subscription, so record it even if a concurrent attempt on
  // this offer failed and released the reservation in the meantime.
  const recorded = await withPg(c, pg => recordAcceptedDiscountSaveOffer.run(pg, {
    offerId: offer.id,
    customerId: ctx.customerId,
    discountStart,
    discountEnd,
  }))
  if (!recorded)
    cloudlogErr({ requestId: c.get('requestId'), message: 'cancel save offer applied but not recorded', customerId: ctx.customerId, offerId: offer.id })
  cloudlog({ requestId: c.get('requestId'), message: 'cancel save offer accepted', customerId: ctx.customerId, subscriptionId, discountEnd })
  await syncSubscriptionData(c, ctx.customerId, subscriptionId)
  return { discountEnd }
}

/**
 * Grants the offer's credits once: the grant id is stored on the offer row in the
 * same transaction, so a retried accept never grants twice.
 */
/**
 * Grants the offer's credits once, and returns the amount granted. The amount is read
 * from the row locked here (or from the existing grant), never from an earlier read:
 * a released and re-offered row can carry a newer amount than the caller saw.
 */
async function grantOfferCredits(c: Context, offer: AcceptRow): Promise<number> {
  return await withPg(c, pg => withPgTransaction(pg, async (tx) => {
    const locked = await lockSaveOfferForCreditGrant.run(tx, { offerId: offer.id })
    if (locked?.credit_grant_id)
      return Number(locked.granted ?? locked.credits)
    // Grant only while this accept still holds the customer's one save: a concurrent
    // cancel may have declined or released the offer since it was reserved.
    if (locked?.outcome !== 'accepting')
      throw simpleError('cancel_offer_unavailable', 'This offer is no longer available')
    const credits = Number(locked.credits)
    const notes = 'Cancel flow: credits instead of the monthly plan'
    const sourceRef = { cancelSaveOfferId: offer.id }
    const grant = await insertCancelSaveCreditGrant.run(tx, {
      orgId: offer.org_id,
      credits: String(credits),
      expiryMonths: CANCEL_SAVE_CREDITS_EXPIRY_MONTHS,
      sourceRef,
      notes,
    })
    const grantId = grant.id
    await insertCancelSaveCreditTransaction.run(tx, {
      orgId: offer.org_id,
      grantId,
      amount: String(credits),
      description: notes,
      sourceRef,
    })
    await linkSaveOfferCreditGrant.run(tx, { offerId: offer.id, grantId })
    return credits
  }))
}

async function acceptCredits(c: Context, ctx: InAppBillingContext, offer: AcceptRow, comment?: string): Promise<{ credits: number }> {
  let credits = Number(offer.credits)
  try {
    // A first grant needs the subscription to still qualify, as when the offer was
    // shown (active, not ending, monthly, no discount). A grant-backed retry only
    // finishes the cancellation, so it skips this check.
    if (!offer.credit_grant_id && !getSaveableMonthlyAmount(await retrieveSubscription(ctx, offer.subscription_id)))
      throw simpleError('cancel_offer_unavailable', 'This offer is no longer available')
    credits = await grantOfferCredits(c, offer)
    // The monthly plan stops at period end; the credits take over from there.
    await scheduleSubscriptionCancel(c, ctx, offer.reason as CancelFeedback, comment, offer.subscription_id)
  }
  catch (error) {
    cloudlogErr({ requestId: c.get('requestId'), message: 'cancel save credits failed', customerId: ctx.customerId, offerId: offer.id, error })
    // Once the credits are granted the offer keeps the customer's one save
    // reserved: a retry finishes the cancellation without granting again, and no
    // other offer can grant a second time.
    // releaseOffer keeps the reservation once a grant exists.
    await releaseOffer(c, ctx.customerId, offer.id)
    throw error
  }
  await withPg(c, pg => markCreditsSaveOfferAccepted.run(pg, {
    offerId: offer.id,
    customerId: ctx.customerId,
  }))
  cloudlog({ requestId: c.get('requestId'), message: 'cancel save credits accepted', customerId: ctx.customerId, offerId: offer.id, credits })
  return { credits }
}

export type AcceptCancelSaveOfferResult
  = | { type: 'discount', discountEnd: string }
    | { type: 'credits', credits: number }

/** Applies the offer: a discount keeps the plan, credits replace it at period end. Safe to retry. */
export async function acceptCancelSaveOffer(c: Context, ctx: InAppBillingContext, offerId: string, comment?: string): Promise<AcceptCancelSaveOfferResult> {
  const offer = await reserveOffer(c, ctx.customerId, offerId)
  if (!offer || offer.outcome === 'offered' || offer.outcome === 'declined')
    throw simpleError('cancel_offer_unavailable', 'This offer is no longer available')
  // Already saved: a retry after a lost response returns the recorded result. A
  // credits offer is written 'accepted' only once its cancellation is scheduled, so
  // nothing is left to do (and a plan resumed since must not be canceled again). An
  // 'accepting' offer that already holds a grant goes on to finish its cancellation.
  if (offer.outcome === 'accepted' && offer.offer_type === 'credits')
    return { type: 'credits', credits: Number(offer.credits) }
  if (offer.outcome === 'accepted' && offer.offer_type === 'discount' && offer.discount_end)
    return { type: 'discount', discountEnd: offer.discount_end }

  let activeSubscriptionId: string | null
  try {
    const lookup = await lookupActiveSubscriptionId(c, ctx.customerId)
    if (!lookup.known)
      throw simpleError('cancel_offer_failed', 'The offer could not be applied')
    activeSubscriptionId = lookup.subscriptionId
  }
  catch (error) {
    // Credits are not granted yet, so that reservation can go. An earlier attempt of a
    // discount may have reached Stripe: keep it, the stale cleanup reconciles it later.
    if (offer.offer_type === 'credits')
      await releaseOffer(c, ctx.customerId, offerId)
    throw error
  }
  if (activeSubscriptionId !== offer.subscription_id) {
    // A discount is released only once Stripe shows its subscription never got it.
    const discounted = offer.offer_type === 'discount'
      && await retrieveSubscription(ctx, offer.subscription_id).then(subscription => !!discountFor(subscription)).catch(() => true)
    if (!discounted)
      await releaseOffer(c, ctx.customerId, offerId)
    throw simpleError('cancel_offer_unavailable', 'This offer is no longer available')
  }

  if (offer.offer_type === 'credits')
    return { type: 'credits', ...await acceptCredits(c, ctx, offer, comment) }
  return { type: 'discount', ...await acceptDiscount(c, ctx, offer) }
}

/**
 * Records that the customer canceled anyway. Never blocks the cancellation. Only an
 * unanswered offer is declined: an 'accepting' one may still be applying its discount or
 * grant, so it keeps the customer's one save reserved until its accept finishes, or until
 * the stale cleanup (which checks Stripe first) frees it. Granted credits are completed by
 * completeCreditsOfferAfterCancel.
 */
export async function declineCancelSaveOffer(c: Context, ctx: InAppBillingContext, offerId: string) {
  try {
    await withPg(c, pg => declineCancelSaveOfferQuery.run(pg, {
      offerId,
      customerId: ctx.customerId,
    }))
  }
  catch (error) {
    cloudlogErr({ requestId: c.get('requestId'), message: 'cancel save offer decline not recorded', customerId: ctx.customerId, error })
  }
}

/**
 * Called once a plain cancel has been scheduled: credits granted by an accept that
 * failed before canceling now have their switch completed, so the offer is accepted.
 */
export async function completeCreditsOfferAfterCancel(c: Context, ctx: InAppBillingContext, offerId: string) {
  try {
    await withPg(c, pg => completeCreditsSaveOfferAfterCancelQuery.run(pg, {
      offerId,
      customerId: ctx.customerId,
    }))
  }
  catch (error) {
    cloudlogErr({ requestId: c.get('requestId'), message: 'cancel save credits completion not recorded', customerId: ctx.customerId, offerId, error })
  }
}

export function parseOfferId(value: unknown) {
  if (typeof value === 'string' && /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(value))
    return value
  return undefined
}
