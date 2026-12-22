import { queueInvoiceEmail } from '../utils/invoice_email.ts'
import { completeCurrencyTransition } from '../utils/billing_currency_transition.ts'
import type { Context } from 'hono'
import type { JsonInput } from 'reylo'
import type Stripe from 'stripe'
import type { MiddlewareKeyVariablesStripe } from '../utils/hono_middleware_stripe.ts'
import type { NotificationAudience } from '../utils/org_email_notifications.ts'
import type { OpenSubscriptionInvoiceSummary, StripeData, StripeWebhookStatus } from '../utils/stripe.ts'
import type { PgClient, PgQueryClient } from '../utils/pg.ts'
import type { BillingAccount } from '../utils/stripe_billing.ts'
import type { Database } from '../utils/supabase.types.ts'
import { Hono } from 'hono/tiny'
import { stripeAmountToMajorUnits } from '../../shared/stripe-amount.ts'
import { isBentoConfigured, syncBentoSubscriberTags, trackBentoEvent } from '../utils/bento.ts'
import { findStripeInfoRow, plansNamed } from '../utils/billing_rows.ts'
import { atMostOne } from '../utils/reylo_rows.ts'
import { purgeOnPremCacheForOrg, purgePlanCacheForOrg } from '../utils/cloudflare_cache_purge.ts'
import { handleAutoTopUpInvoicePaid, handleAutoTopUpPaymentIntent } from '../utils/credit_auto_top_up.ts'
import { getFallbackCreditProductId } from '../utils/credits.ts'
import { BRES, quickError, simpleError } from '../utils/hono.ts'
import { middlewareStripeWebhook } from '../utils/hono_middleware_stripe.ts'
import { cloudlog, cloudlogErr, serializeError } from '../utils/logging.ts'
import { getOpenAIFirstPaymentAt, trackOpenAIFirstPayment } from '../utils/openai_ads_first_payment.ts'
import { getOrgAdminMemberEmailsForTags } from '../utils/org_email_notifications.ts'
import { purgeOrgPluginCaches } from '../utils/org_plugin_cache_purge.ts'
import { beginWriteTransaction, checkoutPgClient, closeClient, getPgExecutor, getPgClient, releasePgClient, withPgTransaction } from '../utils/pg.ts'
import { isTransientDatabaseError } from '../utils/pg_errors.ts'
import { extractCardFromLegacySource, notifyExpiringCard } from '../utils/card_expiry_dunning.ts'
import { tierPricePercent } from '../utils/country_price_tier.ts'
import { getPlanPriceInterval } from '../utils/plan_price_interval.ts'
import { groupIdentifyPosthog } from '../utils/posthog.ts'
import { enforceRegionalPrice, hasRegionalPriceBeenValidated, maybeMarkGrandfatheredRegionalPrice } from '../utils/regional_price.ts'
import { getRetryablePostgrestStatus, isRetryablePostgrestError } from '../utils/retry.ts'
import { limit, where } from '../utils/reylo_clauses.ts'
import { orgsRef, plansFull, stripeInfoFull } from '../utils/shared_queries/billing.generated.ts'
import { signupAttributionTagsForOrg } from '../utils/signup_attribution.ts'
import { bankTransferAfterPaymentAction, bankTransferInvoiceSettlesUpgrade, bankTransferPaymentState, bankTransferPlanAlreadyStored, bankTransferSubscriptionStillCurrent, canceledBankTransferKeepsStoredPlan, ensureCustomerMetadata, findInvoiceForCharge, getBillingAccountForCustomer, getCreditCheckoutDetails, getExtraMau, getLatestOpenSubscriptionInvoice, getStripe, getSubscriptionInvoicePaymentIntent, invoiceBillLines, isStripeConfiguredForAccount, isSubscriptionCharge, isSubscriptionInvoice, latestSubscriptionInvoice, normalizeBillingAccount, paidInvoiceExtraMau, paidThroughWrite, parsePriceIds, planProductIdOrFilter, resolvePlanCreditProductId, settledPaidThrough, storedPlanConflictsWithPaidInvoice, subscriptionInvoicePaymentStateFromInvoice, subscriptionItemPriceQuantities, syncStripeCustomerCountry, toOpenSubscriptionInvoiceSummary } from '../utils/stripe.ts'
import { getPriceAmount, getRegionalPriceTier, queryPlanByProductId } from '../utils/stripe_billing.ts'
import { payInvoiceWithBackupCard } from '../utils/stripe_in_app.ts'
import { syncBillingProfile } from '../utils/stripe_billing_profile_sync.ts'
import { buildTransferInvoiceFooter, getInvoiceSubscriptionId, getStripeCustomerEmailFromEvent, getTransferInvoiceFooterUpdate, isTransferInvoice, normalizeBillingEmail, shouldStampTransferInvoiceFooter, TRANSFER_INVOICE_FOOTER, TRANSFER_INVOICE_FOOTER_MAX_LENGTH } from '../utils/stripe_event.ts'
import { invoiceRecordsSelfServeBankTransfer, invoicedSubscriptionGrantsAccessBeforePayment, isSelfServeBankTransfer } from '../utils/transfer_invoice.ts'
import type { TrialPlanFirstInvoiceState } from '../utils/stripe_trial_plan.ts'
import { cancelTrialPlanScheduleForSubscription, isTrialPlanFirstInvoiceUnpaid, isTrialPlanSubscription, reconcileOrphanTrial, settleTrialPlanFirstInvoice } from '../utils/stripe_trial_plan.ts'
import { checkPlanStatusOnly, refreshPlanStatusAfterCreditGrant } from '../utils/plans.ts'
import { customerToSegmentOrg } from '../utils/supabase.ts'
import { sendEventToTracking } from '../utils/tracking.ts'
import { trackUsChargeRefunded, trackUsChargeSucceeded } from '../utils/us_revenue_tracking.ts'
import { backgroundTask, getEnv, trimTrailingSlashes } from '../utils/utils.ts'
import {
  applyStripeInfoInvoicePayment,
  checkBankTransferInvoiceCommitted,
  clearDunningEmails as clearDunningEmailsQuery,
  clearStripeInfoCanceledAt,
  clearStripeInfoPastDueOnInvoicePayment,
  deleteProcessedStripeEvent,
  findUserForOpenaiFirstPayment,
  getUserEmailById,
  insertOrgStatsRefreshState,
  insertProcessedStripeEvent,
  listPlansByProductIds,
  lockStripeInfoForInvoicePayment,
  lockStripeInfoForRevenueMovement,
  queueCronStatOrgForOrg,
  readLiveDunningEmails,
  recordDunningEmails as recordDunningEmailsQuery,
  setStripeInfoCanceledAt,
  topUpUsageCredits,
  touchOrgStatsRefreshRequested,
  updateOrgManagementEmail,
  validateAndClearPastDueOnPaidInvoice as validateAndClearPastDueOnPaidInvoiceQuery,
  writeStripeInfoPaidAt,
} from './queries.generated.ts'

async function withAdminPg<T>(c: Context, run: (pg: PgClient) => Promise<T>): Promise<T> {
  const pg = await getPgClient(c)
  try {
    return await run(pg)
  }
  finally {
    closeClient(c, pg)
  }
}

// PostgREST answered 5xx when the database was unreachable; pg throws connection errors instead.
function isRetryableLookupError(error: unknown) {
  return isRetryablePostgrestError(error) || isTransientDatabaseError(error)
}

function exactlyOneRow<T>(rows: T[]): T {
  if (rows.length !== 1)
    throw Object.assign(new Error('JSON object requested, multiple (or no) rows returned'), { code: 'PGRST116' })
  return rows[0]
}

function getWebhookBillingAccount(c: Context): BillingAccount {
  return c.get('stripeBillingAccount') ?? 'ee'
}

async function assertStripeBillingAccount(
  c: Context,
  customer: Pick<StripeInfoRow, 'billing_account' | 'customer_id'>,
) {
  const expected = getWebhookBillingAccount(c)
  const actual = normalizeBillingAccount(customer.billing_account)
  if (actual !== expected) {
    cloudlogErr({
      requestId: c.get('requestId'),
      message: 'Stripe webhook billing_account mismatch',
      customerId: customer.customer_id,
      expected,
      actual,
    })
    throw simpleError('webhook_billing_account_mismatch', 'Stripe webhook billing account mismatch', {
      customerId: customer.customer_id,
      expected,
      actual,
    })
  }
}

export function createStripeEventApp(webhookBillingAccount: BillingAccount = 'ee') {
  const app = new Hono<MiddlewareKeyVariablesStripe>()
  app.post('/', middlewareStripeWebhook(webhookBillingAccount), stripeEventHandler)
  return app
}

export const app = createStripeEventApp('ee')

interface Org {
  id: string
  name: string
  management_email: string
  created_by: string
  customer_id?: string | null
  signup_plugin?: string | null
}

type StripeInfoRow = Database['public']['Tables']['stripe_info']['Row'] & {
  dunning_emails?: string[] | null
}
type StripeInfoUpdate = Database['public']['Tables']['stripe_info']['Update']
type PlanRow = Database['public']['Tables']['plans']['Row']
type StripeInfoRevenueState = {
  is_good_plan?: boolean | null
  paid_at?: string | null
  price_id?: string | null
  product_id?: string | null
  status?: Database['public']['Enums']['stripe_status'] | null
} | null | undefined
type RevenuePlanRow = Pick<PlanRow, 'name' | 'price_m' | 'price_m_id' | 'price_y' | 'price_y_id' | 'stripe_id' | 'stripe_id_us' | 'price_m_id_us' | 'price_y_id_us' | 'alt_price_m_ids' | 'alt_price_y_ids' | 'regional_price_ids' | 'price_amounts'>
type RevenuePlanKey = 'solo' | 'maker' | 'team' | 'enterprise'
type ChurnReason = 'past_due_unresolved'
const CHURNED_SUBSCRIPTION_STATUSES = new Set<Database['public']['Enums']['stripe_status']>(['canceled', 'deleted'])
const REVENUE_SUBSCRIPTION_STATUSES = new Set<Database['public']['Enums']['stripe_status']>(['succeeded'])
const SUBSCRIPTION_UPDATE_STATUSES = new Set<StripeWebhookStatus>(['created', 'succeeded', 'updated', 'past_due'])

interface RevenueMovement {
  currentMrr: number
  nextMrr: number
  newBusinessMrr: number
  expansionMrr: number
  contractionMrr: number
  churnMrr: number
  lostPlan: RevenuePlanKey | null
}

type PersistRevenueMovementStatus = 'applied' | 'duplicate' | 'missing' | 'stale'
interface PersistRevenueMovementResult {
  status: PersistRevenueMovementStatus
  /** Set only by the write that moved paid_at from null to a value: the org's first payment. */
  firstPaidAt: string | null
}
interface BentoSegmentUpdate { segments: string[], deleteSegments: string[] }
interface BentoSubscriberTagUpdate { email: string, segments: string[], deleteSegments: string[] }
const BENTO_CHARGE_SUCCEEDED_EVENT = 'org:charge_succeeded'
const BENTO_FAILED_PAYMENT_EVENT = 'org:failed_payment'
const BENTO_PAYMENT_ACTION_REQUIRED_EVENT = 'org:payment_action_required'
const BENTO_DUNNING_EVENT_AUDIENCE: NotificationAudience = 'all'
const BENTO_TAG_AUDIENCE: NotificationAudience = 'billing'

const ZERO_REVENUE_MOVEMENT: RevenueMovement = {
  currentMrr: 0,
  nextMrr: 0,
  newBusinessMrr: 0,
  expansionMrr: 0,
  contractionMrr: 0,
  churnMrr: 0,
  lostPlan: null,
}
export const STRIPE_INFO_TRANSACTION_COLUMNS = [
  'bandwidth_exceeded',
  'build_time_exceeded',
  'canceled_at',
  'churn_reason',
  'customer_country',
  'extra_mau',
  'is_good_plan',
  'last_stripe_event_at',
  'mau_exceeded',
  'paid_at',
  'past_due_at',
  'plan_usage',
  'price_id',
  'product_id',
  'status',
  'storage_exceeded',
  'subscription_anchor_end',
  'subscription_anchor_start',
  'subscription_id',
  'terminal_time_exceeded',
  'trial_at',
  'upgraded_at',
] as const
const STRIPE_INFO_TRANSACTION_COLUMN_SET = new Set<string>(STRIPE_INFO_TRANSACTION_COLUMNS)

const checkoutSessionEventTypes = new Set([
  'checkout.session.completed',
  'checkout.session.async_payment_succeeded',
])

const customerProfileEventTypes = new Set([
  'customer.created',
  'customer.updated',
])

function isCheckoutSessionEvent(event: Stripe.Event) {
  return checkoutSessionEventTypes.has(event.type)
}

function isCustomerProfileEvent(event: Stripe.Event) {
  return customerProfileEventTypes.has(event.type)
}

function isSubscriptionUpdateStatus(
  status: StripeWebhookStatus | null | undefined,
): status is StripeWebhookStatus {
  return Boolean(status && SUBSCRIPTION_UPDATE_STATUSES.has(status))
}

function shouldReplaceOrgManagementEmail(currentEmail: string | null | undefined, stripeEmail: string | null): stripeEmail is string {
  return Boolean(stripeEmail && stripeEmail !== normalizeBillingEmail(currentEmail))
}

function didStripeCustomerEmailChange(event: Stripe.Event) {
  if (event.type === 'customer.created')
    return true
  if (event.type !== 'customer.updated')
    return false

  const previousAttributes = event.data.previous_attributes as Partial<Stripe.Customer> | undefined
  return Boolean(previousAttributes && Object.hasOwn(previousAttributes, 'email'))
}

function uniqueBillingEmails(emails: Array<string | null | undefined>): string[] {
  const emailSet = new Set<string>()
  const unique: string[] = []

  for (const email of emails) {
    const normalizedEmail = normalizeBillingEmail(email)
    if (!normalizedEmail || emailSet.has(normalizedEmail))
      continue

    emailSet.add(normalizedEmail)
    unique.push(normalizedEmail)
  }

  return unique
}

function buildBillingBentoTagUpdates(
  emails: Array<string | null | undefined>,
  segments: BentoSegmentUpdate,
): BentoSubscriberTagUpdate[] {
  return uniqueBillingEmails(emails).map(email => ({
    email,
    segments: [...segments.segments],
    deleteSegments: [...segments.deleteSegments],
  }))
}

function getPaidAtUpdate(
  currentStripeInfo: Pick<StripeInfoRow, 'paid_at' | 'status'> | null | undefined,
  nextStatus: StripeWebhookStatus | null | undefined,
  eventOccurredAtIso: string = new Date().toISOString(),
) {
  // Only a confirmed payment counts: a created subscription can still be waiting
  // for its first invoice (ACH debit processing, unpaid checkout).
  if (nextStatus !== 'succeeded')
    return undefined

  if (currentStripeInfo?.paid_at)
    return undefined

  if (currentStripeInfo?.status === 'succeeded')
    return undefined

  return eventOccurredAtIso
}

type NullableTimestamp = string | Date | null | undefined

/**
 * paid_at moves from null to a value at most once per org. Decided under the
 * stripe_info row lock, so concurrent webhooks and Stripe retries report the
 * first payment once.
 */
function resolveFirstPaidAt(
  lockedPaidAt: NullableTimestamp,
  nextPaidAt: string | null | undefined,
): string | null {
  if (lockedPaidAt || !nextPaidAt)
    return null
  return nextPaidAt
}

/**
 * Status to persist for an active subscription event (created / updated).
 * Paid access needs a confirmed payment: an `active` subscription can still be
 * waiting for its first invoice (an ACH debit settles days later).
 */
function resolveActiveSubscriptionStatus(
  webhookStatus: StripeWebhookStatus,
  currentStripeInfo: Pick<StripeInfoRow, 'status' | 'subscription_id'> | null | undefined,
  subscriptionId: string | null | undefined,
  payment: SubscriptionPaymentState,
): StripeWebhookStatus {
  // past_due is a dunning grace period for a renewal. A first invoice that was
  // never paid (a returned ACH debit) grants nothing.
  if (webhookStatus === 'past_due')
    return payment === 'first_invoice_unpaid' ? 'failed' : webhookStatus
  if (payment === 'bank_transfer_due')
    return 'succeeded'
  if (payment === 'paid' || isPaidSubscriptionUpdate(currentStripeInfo, subscriptionId))
    return 'succeeded'
  // Keep a failed payment visible until a payment succeeds.
  if (currentStripeInfo?.status === 'failed')
    return 'failed'
  return webhookStatus
}

/**
 * paid: the subscription's latest invoice is paid (or it needs no payment).
 * unpaid: still waiting for a payment. first_invoice_unpaid: past_due on the
 * first invoice, so the org never paid this subscription.
 * bank_transfer_due: a previously paid subscription changed plan, but the bank
 * transfer invoice is still open. Keep the stored plan until that invoice is paid.
 */
type SubscriptionPaymentState = 'paid' | 'unpaid' | 'first_invoice_unpaid' | 'bank_transfer_due'

/**
 * Renewals and plan changes of the subscription that is already paid keep
 * access without another payment check (legacy rows without paid_at included).
 */
function isPaidSubscriptionUpdate(
  currentStripeInfo: Pick<StripeInfoRow, 'status' | 'subscription_id'> | null | undefined,
  subscriptionId: string | null | undefined,
) {
  return currentStripeInfo?.status === 'succeeded'
    && !!subscriptionId
    && currentStripeInfo.subscription_id === subscriptionId
}

type InvoicePaymentDecision = 'skip' | 'apply'

/**
 * Whether a paid subscription invoice may mark the org as paid, decided under
 * the stripe_info row lock. Only the stored subscription counts, a canceled
 * subscription stays canceled, and a newer failed payment wins over an older
 * confirmation. Older confirmations otherwise apply (only status and paid_at
 * change), so a subscription event that overtook invoice.paid cannot leave an
 * org that paid without access.
 */
function decideInvoicePayment(
  lockedStripeInfo: Pick<StripeInfoRow, 'last_stripe_event_at' | 'status' | 'subscription_id'>,
  invoiceSubscriptionId: string,
  eventOccurredAtIso: string,
): InvoicePaymentDecision {
  if (lockedStripeInfo.subscription_id !== invoiceSubscriptionId)
    return 'skip'
  if (lockedStripeInfo.status && CHURNED_SUBSCRIPTION_STATUSES.has(lockedStripeInfo.status))
    return 'skip'
  if (lockedStripeInfo.status === 'failed' && isStaleStripeEvent(lockedStripeInfo, eventOccurredAtIso))
    return 'skip'
  // Already paid. Legacy rows without paid_at are not backfilled: that is not a first payment.
  if (lockedStripeInfo.status === 'succeeded')
    return 'skip'
  return 'apply'
}

function toStripeInfoUpdate(data: StripeData['data']): StripeInfoUpdate {
  const updateData = Object.fromEntries(
    Object.entries(data).filter(([, value]) => value !== undefined),
  ) as StripeInfoUpdate
  if (data.status === 'past_due')
    updateData.status = 'succeeded'
  return updateData
}

function compactMetadata(metadata: Record<string, string | undefined>) {
  return Object.fromEntries(
    Object.entries(metadata).filter(([, value]) => value !== undefined),
  ) as Record<string, string>
}

type PlanPriceIdsRow = Pick<PlanRow, 'price_m_id' | 'price_y_id' | 'price_m_id_us' | 'price_y_id_us' | 'alt_price_m_ids' | 'alt_price_y_ids'>

function getPlanType(
  plan: PlanPriceIdsRow,
  priceId: string | null | undefined,
) {
  return getPlanPriceInterval(plan, priceId)
}

export function shouldRecomputePlanStatusAfterStripeSubscriptionChange(
  stripeData: Pick<StripeData, 'data' | 'previousPriceId' | 'previousProductId'>,
) {
  const productChanged = Boolean(
    stripeData.previousProductId
    && stripeData.data.product_id
    && stripeData.previousProductId !== stripeData.data.product_id,
  )
  const priceChanged = Boolean(
    stripeData.previousPriceId
    && stripeData.data.price_id
    && stripeData.previousPriceId !== stripeData.data.price_id,
  )
  return productChanged || priceChanged
}

type PriorStripeInfoForPlanRefresh = {
  [K in 'product_id' | 'price_id' | 'status' | 'subscription_id' | 'subscription_anchor_start' | 'subscription_anchor_end' | 'extra_mau' | 'past_due_at']?: StripeInfoRow[K] | null
}

const NON_REFRESHABLE_SUBSCRIPTION_STATUSES = new Set<StripeWebhookStatus>([
  'created',
  'past_due',
  'failed',
  'canceled',
  'deleted',
])

function parseTimestampMs(value: NullableTimestamp): number | null {
  if (value instanceof Date)
    return Number.isFinite(value.getTime()) ? value.getTime() : null
  if (typeof value !== 'string' || !value.trim())
    return null
  const parsed = Date.parse(value)
  return Number.isFinite(parsed) ? parsed : null
}

function isSameTimestamp(a: NullableTimestamp, b: NullableTimestamp): boolean {
  const parsedA = parseTimestampMs(a)
  const parsedB = parseTimestampMs(b)
  if (parsedA !== null && parsedB !== null)
    return parsedA === parsedB
  return (a ?? null) === (b ?? null)
}

function isNonRefreshableSubscriptionStatus(
  nextStatus: StripeWebhookStatus | null,
  priorStripeInfo: PriorStripeInfoForPlanRefresh | null | undefined,
  originalStatus: StripeWebhookStatus | null | undefined,
): boolean {
  if (originalStatus === 'past_due')
    return true
  if (nextStatus !== null && NON_REFRESHABLE_SUBSCRIPTION_STATUSES.has(nextStatus))
    return true
  return nextStatus === 'updated'
    && priorStripeInfo?.status !== undefined
    && priorStripeInfo.status !== 'succeeded'
}

function hasTruthyValueChanged<T>(nextValue: T | null | undefined, priorValue: T | null | undefined): boolean {
  return Boolean(nextValue && priorValue !== undefined && priorValue !== nextValue)
}

function hasTimestampChanged(nextValue: NullableTimestamp, priorValue: NullableTimestamp): boolean {
  return Boolean(nextValue && priorValue !== undefined && !isSameTimestamp(nextValue, priorValue))
}

function hasStoredBillingFieldChanged(
  nextData: Pick<StripeData['data'], 'product_id' | 'price_id' | 'status' | 'subscription_id' | 'subscription_anchor_start' | 'subscription_anchor_end' | 'extra_mau'>,
  priorStripeInfo: PriorStripeInfoForPlanRefresh,
): boolean {
  if (
    hasTruthyValueChanged(nextData.product_id, priorStripeInfo.product_id)
    || hasTruthyValueChanged(nextData.price_id, priorStripeInfo.price_id)
    || hasTruthyValueChanged(nextData.subscription_id, priorStripeInfo.subscription_id)
  ) {
    return true
  }

  const statusBecameSucceeded = nextData.status === 'succeeded'
    && priorStripeInfo.status !== undefined
    && priorStripeInfo.status !== 'succeeded'
  const recoveredFromPastDue = nextData.status === 'succeeded'
    && Boolean(priorStripeInfo.past_due_at)
  const extraMauChanged = nextData.extra_mau !== undefined
    && priorStripeInfo.extra_mau !== undefined
    && Number(priorStripeInfo.extra_mau ?? 0) !== Number(nextData.extra_mau ?? 0)

  return statusBecameSucceeded
    || recoveredFromPastDue
    || hasTimestampChanged(nextData.subscription_anchor_start, priorStripeInfo.subscription_anchor_start)
    || hasTimestampChanged(nextData.subscription_anchor_end, priorStripeInfo.subscription_anchor_end)
    || extraMauChanged
}

export function shouldRefreshPlanStatusAfterStripeSubscriptionChange(
  stripeData: Pick<StripeData, 'data' | 'previousPriceId' | 'previousProductId'>,
  priorStripeInfo?: PriorStripeInfoForPlanRefresh | null,
  originalStatus?: StripeWebhookStatus | null,
) {
  const nextStatus = stripeData.data.status ?? null
  if (isNonRefreshableSubscriptionStatus(nextStatus, priorStripeInfo, originalStatus))
    return false

  if (shouldRecomputePlanStatusAfterStripeSubscriptionChange(stripeData))
    return true

  if (!stripeData.data.product_id && !stripeData.data.price_id && nextStatus !== 'succeeded')
    return false

  // A new paid subscription (including webhook retries) always recomputes usage against the paid cycle.
  if (originalStatus === 'created' && nextStatus === 'succeeded')
    return true

  return priorStripeInfo ? hasStoredBillingFieldChanged(stripeData.data, priorStripeInfo) : false
}

async function recomputeOrgPlanStatusAfterStripePlanChange(c: Context, orgId: string): Promise<void> {
  const pgClient = await getPgClient(c, false)
  const pgDb = getPgExecutor(pgClient)
  try {
    await checkPlanStatusOnly(c, orgId, pgDb)
  }
  finally {
    closeClient(c, pgClient)
  }
}

function toPlanRow(row: plansFull.Row): PlanRow {
  return {
    ...row,
    price_m: Number(row.price_m),
    price_y: Number(row.price_y),
    storage: Number(row.storage),
    bandwidth: Number(row.bandwidth),
    mau: Number(row.mau),
    build_time_unit: Number(row.build_time_unit),
    observe_events: Number(row.observe_events),
    terminal_time_unit: Number(row.terminal_time_unit),
    alt_price_m_ids: row.alt_price_m_ids.filter((id): id is string => id !== null),
    alt_price_y_ids: row.alt_price_y_ids.filter((id): id is string => id !== null),
  } as unknown as PlanRow
}

function toRevenuePlanRow(row: plansFull.Row): RevenuePlanRow {
  return {
    ...row,
    price_m: Number(row.price_m),
    price_y: Number(row.price_y),
    alt_price_m_ids: row.alt_price_m_ids.filter((id): id is string => id !== null),
    alt_price_y_ids: row.alt_price_y_ids.filter((id): id is string => id !== null),
  } as unknown as RevenuePlanRow
}

function toStripeInfoRow(row: stripeInfoFull.Row): StripeInfoRow {
  return {
    ...row,
    plan_usage: row.plan_usage === null ? null : Number(row.plan_usage),
    extra_mau: row.extra_mau === null || row.extra_mau === undefined ? 0 : Number(row.extra_mau),
    dunning_emails: Array.isArray(row.dunning_emails) ? row.dunning_emails.filter((email): email is string => email !== null) : [],
  } as unknown as StripeInfoRow
}

async function touchOrgPlanStatsRefreshRequested(c: Context, orgId: string): Promise<void> {
  await withAdminPg(c, async (pg) => {
    await insertOrgStatsRefreshState.run(pg, { orgId })
    await touchOrgStatsRefreshRequested.run(pg, { orgId })
  })
}

async function queueOrgPlanStatusRecompute(c: Context, orgId: string, customerId: string): Promise<void> {
  try {
    await touchOrgPlanStatsRefreshRequested(c, orgId)
  }
  catch (error) {
    cloudlogErr({
      requestId: c.get('requestId'),
      message: 'touch org stats refresh requested before cron_stat_org queue failed',
      orgId,
      customerId,
      error,
    })
  }
  // In a transaction: Hyperdrive can answer a bare SELECT of a writing function
  // from its query cache without running it.
  await withAdminPg(c, pg => withPgTransaction(pg, tx =>
    queueCronStatOrgForOrg.run(tx, { orgId, customerId }),
  ))
}

type StripeSubscriptionPersistOutcome = 'applied' | 'duplicate' | 'stale' | 'missing'

async function refreshOrgPlanStatusNow(
  c: Context,
  orgId: string,
  customerId: string | null | undefined,
): Promise<void> {
  try {
    await touchOrgPlanStatsRefreshRequested(c, orgId)
    await recomputeOrgPlanStatusAfterStripePlanChange(c, orgId)
  }
  catch (error) {
    cloudlogErr({
      requestId: c.get('requestId'),
      message: 'plan status recompute after Stripe plan change failed',
      orgId,
      customerId,
      error,
    })
    if (!customerId)
      return
    try {
      await queueOrgPlanStatusRecompute(c, orgId, customerId)
    }
    catch (queueError) {
      cloudlogErr({
        requestId: c.get('requestId'),
        message: 'queue cron_stat_org after plan recompute failure failed',
        orgId,
        customerId,
        error: queueError,
      })
    }
  }
}

async function refreshPlanStatusAfterStripeSubscriptionChange(
  c: Context,
  org: Org,
  stripeData: StripeData,
  didPersist: StripeSubscriptionPersistOutcome,
  priorStripeInfo?: PriorStripeInfoForPlanRefresh | null,
  originalStatus?: StripeWebhookStatus | null,
): Promise<boolean> {
  if (!shouldRefreshPlanStatusAfterStripeSubscriptionChange(stripeData, priorStripeInfo, originalStatus))
    return false
  if (didPersist !== 'applied' && didPersist !== 'duplicate' && didPersist !== 'stale')
    return false

  await refreshOrgPlanStatusNow(c, org.id, stripeData.data.customer_id)
  return true
}

function getSubscriptionTrackingState(
  stripeData: Pick<StripeData, 'data' | 'isUpgrade' | 'previousPriceId' | 'previousProductId'>,
  originalStatus: StripeWebhookStatus | null | undefined,
) {
  return {
    shouldSendPlanChange: Boolean(
      stripeData.previousProductId
      && stripeData.data.product_id
      && stripeData.previousProductId !== stripeData.data.product_id,
    ),
    statusName: stripeData.isUpgrade ? 'upgraded' : originalStatus ?? '',
  }
}

function buildSubscriptionEventMetadata(
  stripeData: Pick<StripeData, 'data' | 'previousPriceId' | 'previousProductId'>,
  currentPlan: Pick<PlanRow, 'name' | 'stripe_id' | 'stripe_id_us'> & PlanPriceIdsRow,
  previousPlan?: (Pick<PlanRow, 'name' | 'stripe_id' | 'stripe_id_us'> & PlanPriceIdsRow) | null,
) {
  const currentPlanType = getPlanType(currentPlan, stripeData.data.price_id)
  const fallbackPreviousPlan = stripeData.previousProductId === currentPlan.stripe_id
    || stripeData.previousProductId === currentPlan.stripe_id_us
    ? currentPlan
    : previousPlan
  const previousPlanType = fallbackPreviousPlan
    ? getPlanType(fallbackPreviousPlan, stripeData.previousPriceId)
    : undefined

  return compactMetadata({
    plan_name: currentPlan.name,
    plan_type: currentPlanType,
    previous_plan_name: fallbackPreviousPlan?.name,
    previous_plan_type: previousPlanType,
  })
}

function getPlanChangeTrackingEventName(statusName: string) {
  return statusName === 'upgraded' ? 'User Upgraded' : 'User Plan Changed'
}

function buildSubscriptionSubscribeBentoPayload(
  statusName: string,
  eventName: string,
  planName: string,
  subscriptionMetadata: Record<string, string>,
) {
  const base = {
    data: subscriptionMetadata,
    event: eventName,
    preferenceKey: 'credit_usage' as const,
    uniqId: `subscription:${eventName}:${planName}`,
    audience: 'billing' as const,
  }
  if (statusName === 'created')
    return { ...base, once: true as const }
  return { ...base, cron: '* * * * *' as const }
}

function getEventDateId(eventOccurredAtIso: string) {
  return new Date(eventOccurredAtIso).toISOString().slice(0, 10)
}

function getPlanKey(name: string | null | undefined): RevenuePlanKey | null {
  const normalized = name?.toLowerCase()
  if (normalized === 'solo' || normalized === 'maker' || normalized === 'team' || normalized === 'enterprise')
    return normalized
  return null
}

function getPlanMrr(plan: RevenuePlanRow | null | undefined, priceId: string | null | undefined) {
  if (!plan || !priceId)
    return 0

  const interval = getPlanPriceInterval(plan, priceId)
  // The amount the price actually bills, when recorded (regional and replaced prices).
  const billed = getPriceAmount(plan.price_amounts, priceId)
  if (billed !== null)
    return interval === 'yearly' ? billed / 12 : interval === 'monthly' ? billed : 0
  // Regional prices charge their tier's share of the plan price.
  const tier = getRegionalPriceTier(plan.regional_price_ids, priceId)
  const share = tier ? tierPricePercent(tier) / 100 : 1
  if (interval === 'monthly')
    return (Number(plan.price_m) || 0) * share

  if (interval === 'yearly')
    return (Number(plan.price_y) || 0) * share / 12

  return 0
}

function getPlanByProductId(plans: RevenuePlanRow[], productId: string | null | undefined) {
  if (!productId)
    return null

  return plans.find(plan => plan.stripe_id === productId || plan.stripe_id_us === productId) ?? null
}

async function lookupOrgCreatorEmail(
  c: Context,
  pgDb: ReturnType<typeof getPgExecutor>,
  org: Org,
): Promise<string | null> {
  try {
    const user = await getUserEmailById.run(pgDb, { userId: org.created_by })
    return user?.email ?? null
  }
  catch (error) {
    cloudlog({ requestId: c.get('requestId'), message: 'lookupOrgCreatorEmail failed', orgId: org.id, userId: org.created_by, error })
    return null
  }
}

async function retrieveStripeCustomerBillingEmail(c: Context, customerId: string): Promise<string | null> {
  if (!customerId)
    return null
  const billingAccount = await getBillingAccountForCustomer(c, customerId)
  if (!isStripeConfiguredForAccount(c, billingAccount))
    return null

  const customer = await getStripe(c, billingAccount).customers.retrieve(customerId)
  if ('deleted' in customer && customer.deleted)
    return null

  return normalizeBillingEmail(customer.email)
}

async function getStripeCustomerBillingEmail(c: Context, customerId: string): Promise<string | null> {
  try {
    return await retrieveStripeCustomerBillingEmail(c, customerId)
  }
  catch (error) {
    cloudlogErr({ requestId: c.get('requestId'), message: 'getStripeCustomerBillingEmail error', customerId, error })
    return null
  }
}

async function requireLiveStripeCustomerBillingEmail(c: Context, customerId: string): Promise<string | null> {
  try {
    return await retrieveStripeCustomerBillingEmail(c, customerId)
  }
  catch (error) {
    return quickError(500, 'stripe_customer_email_lookup_failed', 'Failed to read live Stripe customer email', {
      customerId,
      error,
    })
  }
}

async function getBillingBentoEmails(
  c: Context,
  org: Org,
  customerId: string,
  audience: NotificationAudience = BENTO_TAG_AUDIENCE,
) {
  const emails: Array<string | null | undefined> = [org.management_email]
  const pgClient = await getPgClient(c, true)

  try {
    const pgDb = getPgExecutor(pgClient)
    const { emails: memberEmails } = await getOrgAdminMemberEmailsForTags(c, org.id, pgDb, audience)
    emails.push(...memberEmails)

    const creatorEmail = await lookupOrgCreatorEmail(c, pgDb, org)
    emails.push(creatorEmail)
  }
  finally {
    closeClient(c, pgClient)
  }

  emails.push(await getStripeCustomerBillingEmail(c, customerId))

  return emails
}

async function getBillingPlans(c: Context): Promise<PlanRow[]> {
  try {
    return await withAdminPg(c, async pg => (await plansFull.run(pg)).map(toPlanRow))
  }
  catch (error) {
    cloudlogErr({ requestId: c.get('requestId'), message: 'getBillingPlans error', error })
    throw error
  }
}

async function syncBillingBentoTags(
  c: Context,
  org: Org,
  customerId: string,
  segment: BentoSegmentUpdate,
) {
  if (!isBentoConfigured(c))
    return

  const billingEmails = await getBillingBentoEmails(c, org, customerId)
  const updates = buildBillingBentoTagUpdates(billingEmails, segment)
  if (updates.length === 0)
    return

  const synced = await syncBentoSubscriberTags(c, updates)
  cloudlog({
    requestId: c.get('requestId'),
    message: 'syncBillingBentoTags',
    orgId: org.id,
    customerId,
    recipientCount: updates.length,
    synced: synced !== false,
  })
}

// Billing emails link to the in-console billing page (pay the open invoice, change card),
// with `oid` so members of several orgs land on the right one.
function getConsoleBillingUrl(c: Context, orgId: string) {
  const baseUrl = trimTrailingSlashes(getEnv(c, 'WEBAPP_URL') || '')
  return baseUrl ? `${baseUrl}/settings/organization/billing?oid=${encodeURIComponent(orgId)}` : null
}

async function recordDunningEmails(c: Context, customerId: string, emails: readonly string[]) {
  if (!customerId || emails.length === 0)
    return
  await withAdminPg(c, pg => recordDunningEmailsQuery.run(pg, { customerId, emails: [...emails] }))
}

// Reads live dunning_emails via a write-returning statement so Hyperdrive never serves
// a stale cached SELECT * snapshot after a recent org:failed_payment write.
// When dunning_emails is empty (normal renewals), the WHERE clause updates 0 rows.
async function readLiveDunningEmailsForRecovery(c: Context, customerId: string): Promise<string[]> {
  if (!customerId)
    return []
  const row = await withAdminPg(c, pg => readLiveDunningEmails.run(pg, { customerId }))
  return row?.dunning_emails.filter((email): email is string => email !== null) ?? []
}

async function clearDunningEmails(c: Context, customerId: string, sentEmails: readonly string[]) {
  if (!customerId || sentEmails.length === 0)
    return
  await withAdminPg(c, pg => clearDunningEmailsQuery.run(pg, { customerId, sentEmails: [...sentEmails] }))
}

async function trackBillingBentoEvent(
  c: Context,
  org: Org,
  customerId: string,
  event: string,
  data: Record<string, unknown> = {},
  extraEmails: ReadonlyArray<string | null | undefined> = [],
): Promise<string[]> {
  if (!isBentoConfigured(c))
    return []

  const emails = uniqueBillingEmails([
    ...await getBillingBentoEmails(c, org, customerId, BENTO_DUNNING_EVENT_AUDIENCE),
    ...extraEmails,
  ])
  if (emails.length === 0) {
    cloudlog({
      requestId: c.get('requestId'),
      message: 'trackBillingBentoEvent: no billing emails',
      orgId: org.id,
      customerId,
      event,
    })
    return []
  }

  // Record enrolled recipients before calling Bento so a partial acceptance followed by
  // payment still sends org:charge_succeeded to every address that may have entered dunning.
  if (event === BENTO_FAILED_PAYMENT_EVENT)
    await recordDunningEmails(c, customerId, emails)

  const billingUrl = getConsoleBillingUrl(c, org.id)
  const payload = {
    ...data,
    ...(billingUrl ? { billing_url: billingUrl } : {}),
    org_id: org.id,
    billing_account: getWebhookBillingAccount(c),
    stripe_event_id: c.get('stripeEvent')?.id,
  }
  const results = await Promise.allSettled(emails.map(email => trackBentoEvent(c, email, payload, event)))
  const acceptedCount = results.filter(result => result.status === 'fulfilled' && result.value === true).length
  if (acceptedCount !== emails.length) {
    // Stripe must retry rejected/ambiguous submissions. An accepted event is not
    // proof of inbox delivery; keep provider acceptance explicit in the logs.
    throw quickError(503, 'stripe_billing_bento_failed', 'Failed to forward billing notification to Bento', {
      event,
      billingAccount: getWebhookBillingAccount(c),
      stripeEventId: c.get('stripeEvent')?.id,
      recipientCount: emails.length,
      acceptedCount,
    })
  }
  cloudlog({
    requestId: c.get('requestId'),
    message: 'trackBillingBentoEvent',
    orgId: org.id,
    customerId,
    event,
    recipientCount: emails.length,
    acceptedCount,
    billingAccount: getWebhookBillingAccount(c),
    stripeEventId: c.get('stripeEvent')?.id,
  })
  return emails
}

export async function syncBillingBentoTagsFromStoredStripeInfo(c: Context, org: Org, customerId: string) {
  if (!isBentoConfigured(c))
    return

  let stripeInfo: Pick<StripeInfoRow, 'price_id' | 'product_id'> | null
  try {
    stripeInfo = await withAdminPg(c, pg => findStripeInfoRow(pg, customerId))
  }
  catch (stripeInfoError) {
    cloudlogErr({ requestId: c.get('requestId'), message: 'syncBillingBentoTagsFromStoredStripeInfo stripe_info error', customerId, error: stripeInfoError })
    return
  }
  if (!stripeInfo)
    return

  const plans = await getBillingPlans(c)
  const plan = plans.find(candidate => candidate.stripe_id === stripeInfo.product_id || candidate.stripe_id_us === stripeInfo.product_id) ?? null
  const trialPlanNames = plans.map(candidate => candidate.name)
  const segment = await customerToSegmentOrg(c, org, stripeInfo.price_id, plan, trialPlanNames)
  await syncBillingBentoTags(c, org, customerId, segment)
}

function getSubscriptionPlan(plans: RevenuePlanRow[], stripeInfo: StripeInfoRevenueState) {
  if (!stripeInfo?.status || !REVENUE_SUBSCRIPTION_STATUSES.has(stripeInfo.status) || stripeInfo.is_good_plan === false)
    return null

  return getPlanByProductId(plans, stripeInfo.product_id)
}

function getSubscriptionMrr(plans: RevenuePlanRow[], stripeInfo: StripeInfoRevenueState) {
  return getPlanMrr(getSubscriptionPlan(plans, stripeInfo), stripeInfo?.price_id)
}

function classifyRevenueMovement(
  currentStripeInfo: StripeInfoRevenueState,
  nextStripeInfo: StripeInfoRevenueState,
  plans: RevenuePlanRow[],
): RevenueMovement {
  const currentPlan = getSubscriptionPlan(plans, currentStripeInfo)
  const nextPlan = getSubscriptionPlan(plans, nextStripeInfo)
  const currentMrr = getPlanMrr(currentPlan, currentStripeInfo?.price_id)
  const nextMrr = getPlanMrr(nextPlan, nextStripeInfo?.price_id)
  const lostPlan = getPlanKey(currentPlan?.name)

  if (currentMrr === 0 && nextMrr === 0)
    return { ...ZERO_REVENUE_MOVEMENT }

  if (currentMrr === 0 && nextMrr > 0) {
    if (!currentStripeInfo?.paid_at) {
      return {
        ...ZERO_REVENUE_MOVEMENT,
        currentMrr,
        nextMrr,
        newBusinessMrr: nextMrr,
      }
    }

    return {
      ...ZERO_REVENUE_MOVEMENT,
      currentMrr,
      nextMrr,
      expansionMrr: nextMrr,
    }
  }

  if (currentMrr > 0 && nextMrr === 0) {
    return {
      ...ZERO_REVENUE_MOVEMENT,
      currentMrr,
      nextMrr,
      churnMrr: currentMrr,
      lostPlan,
    }
  }

  if (nextMrr > currentMrr) {
    return {
      ...ZERO_REVENUE_MOVEMENT,
      currentMrr,
      nextMrr,
      expansionMrr: nextMrr - currentMrr,
    }
  }

  if (currentMrr > nextMrr) {
    return {
      ...ZERO_REVENUE_MOVEMENT,
      currentMrr,
      nextMrr,
      contractionMrr: currentMrr - nextMrr,
      lostPlan,
    }
  }

  return {
    ...ZERO_REVENUE_MOVEMENT,
    currentMrr,
    nextMrr,
  }
}

function hasRevenueMovement(movement: RevenueMovement) {
  return movement.newBusinessMrr > 0
    || movement.expansionMrr > 0
    || movement.contractionMrr > 0
    || movement.churnMrr > 0
}

function shouldRecordProcessedStripeEvent(
  updateStatement: ReturnType<typeof buildStripeInfoUpdateStatement>,
  movement: RevenueMovement,
) {
  return Boolean(updateStatement) || hasRevenueMovement(movement)
}

/** Subscription subscribe Bento/tracking runs only after a fresh persist, not webhook replays. */
function shouldSendSubscriptionSubscribeTrackingAfterPersist(didPersist: PersistRevenueMovementStatus) {
  return didPersist === 'applied'
}

function getChurnReason(
  currentStripeInfo: Pick<StripeInfoRow, 'past_due_at' | 'status'> | null | undefined,
  nextStripeInfo: Pick<StripeInfoUpdate, 'status'> | null | undefined,
): ChurnReason | null {
  if (!nextStripeInfo?.status || !CHURNED_SUBSCRIPTION_STATUSES.has(nextStripeInfo.status))
    return null

  if (currentStripeInfo?.past_due_at)
    return 'past_due_unresolved'

  return null
}

function shouldTrackOrganizationUpgrade(_isUpgrade: boolean, movement: RevenueMovement) {
  // Only already-paying orgs that move to higher MRR (larger plan / expansion).
  // monthly->yearly alone is not enough if MRR does not increase.
  return movement.currentMrr > 0 && movement.nextMrr > movement.currentMrr
}

function isStaleStripeEvent(
  currentStripeInfo: Pick<StripeInfoRow, 'last_stripe_event_at'> | null | undefined,
  eventOccurredAtIso: string,
) {
  if (!currentStripeInfo?.last_stripe_event_at)
    return false

  return new Date(currentStripeInfo.last_stripe_event_at).getTime() > new Date(eventOccurredAtIso).getTime()
}

async function getRevenuePlans(c: Context): Promise<RevenuePlanRow[]> {
  try {
    return await withAdminPg(c, async pg => (await plansFull.extend(where`${plansFull.$name} = ANY(${['Solo', 'Maker', 'Team', 'Enterprise']})`).run(pg)).map(toRevenuePlanRow))
  }
  catch (error) {
    cloudlog({
      requestId: c.get('requestId'),
      message: 'Failed to load revenue plans for Stripe revenue movement tracking',
      error,
    })
    throw error
  }
}

export function buildStripeInfoUpdateStatement(customerId: string, updateData: StripeInfoUpdate) {
  const entries = Object.entries(updateData)
    .filter(([key, value]) => value !== undefined && STRIPE_INFO_TRANSACTION_COLUMN_SET.has(key))

  if (entries.length === 0)
    return null

  const values: unknown[] = [customerId]
  const assignments = entries.map(([key, value]) => {
    values.push(value)
    return `"${key}" = $${values.length}`
  })

  return {
    text: `UPDATE public.stripe_info SET ${assignments.join(', ')} WHERE customer_id = $1`,
    values,
  }
}

function bankTransferCommittedInvoiceKey(invoiceId: string) {
  return `bank_transfer_invoice:${invoiceId}`
}

async function recordCommittedBankTransferInvoice(
  pgClient: PgQueryClient,
  customerId: string,
  invoiceId: string | undefined,
  eventOccurredAtIso: string,
) {
  if (!invoiceId)
    return
  await insertProcessedStripeEvent.run(pgClient, {
    eventId: bankTransferCommittedInvoiceKey(invoiceId),
    customerId,
    dateId: getEventDateId(eventOccurredAtIso),
  })
}

// Uncached write-returning lookup so Hyperdrive cannot hide a bank-transfer upgrade
// invoice committed moments earlier before a Bento 503 retry or paired invoice.paid.
async function wasBankTransferInvoiceCommitted(
  c: Context,
  customerId: string,
  invoiceId: string | null | undefined,
): Promise<boolean> {
  if (!invoiceId)
    return false
  const row = await withAdminPg(c, pg => checkBankTransferInvoiceCommitted.run(pg, {
    eventId: bankTransferCommittedInvoiceKey(invoiceId),
    customerId,
  }))
  return row !== null
}

async function isBankTransferInvoiceRecoveryEligible(
  c: Context,
  customerId: string,
  invoiceId: string | null | undefined,
  settles: boolean,
  writeStatus?: PersistRevenueMovementStatus,
): Promise<boolean> {
  if (writeStatus === 'applied' || writeStatus === 'duplicate')
    return true
  if (writeStatus === 'missing')
    return false
  if (writeStatus === undefined && settles)
    return true
  return wasBankTransferInvoiceCommitted(c, customerId, invoiceId)
}

async function releaseProcessedStripeEventLedger(c: Context, stripeEventId: string) {
  await withAdminPg(c, pg => deleteProcessedStripeEvent.run(pg, { eventId: stripeEventId }))
}

async function persistStripeInfoAndRevenueMovement(
  c: Context,
  customerId: string,
  stripeEventId: string,
  updateData: StripeInfoUpdate,
  eventOccurredAtIso: string,
  movement: RevenueMovement,
  options?: { preserveLaterPaidThrough?: boolean, subscriptionId?: string, committedInvoiceId?: string },
): Promise<PersistRevenueMovementResult> {
  const transactionUpdateData: StripeInfoUpdate = {
    ...updateData,
    last_stripe_event_at: eventOccurredAtIso,
  }
  const shouldRecordMovement = hasRevenueMovement(movement)
  const updateStatementPreview = buildStripeInfoUpdateStatement(customerId, transactionUpdateData)

  if (!updateStatementPreview && !shouldRecordMovement)
    return { status: 'applied', firstPaidAt: null }

  // Pin one connection: BEGIN/COMMIT on the request-shared Pool could land on different ones.
  const pg = await getPgClient(c, false)
  let pgClient: PgQueryClient | undefined
  let rollbackFailed = false

  try {
    pgClient = await checkoutPgClient(pg)
    await beginWriteTransaction(pgClient)

    // Lock the row so concurrent retries serialize before we classify
    // the event as missing/stale/duplicate. The admin dashboard derives revenue
    // movement from the persisted stripe_info changes.
    const lockedStripeInfo = await lockStripeInfoForRevenueMovement.run(pgClient, { customerId })

    if (!lockedStripeInfo) {
      await pgClient.query('ROLLBACK')
      return { status: 'missing', firstPaidAt: null }
    }

    if (isStaleStripeEvent(lockedStripeInfo, eventOccurredAtIso)) {
      await pgClient.query('ROLLBACK')
      return { status: 'stale', firstPaidAt: null }
    }

    if (options?.subscriptionId && !bankTransferSubscriptionStillCurrent(lockedStripeInfo.subscription_id, options.subscriptionId)) {
      cloudlog({ requestId: c.get('requestId'), message: 'Bank-transfer invoice does not match the locked subscription', customerId, lockedSubscriptionId: lockedStripeInfo.subscription_id, invoiceSubscriptionId: options.subscriptionId })
      await pgClient.query('ROLLBACK')
      return { status: 'stale', firstPaidAt: null }
    }

    const firstPaidAt = resolveFirstPaidAt(lockedStripeInfo.paid_at, transactionUpdateData.paid_at)
    // A concurrent webhook already recorded the first payment: keep its paid_at.
    if (lockedStripeInfo.paid_at)
      delete transactionUpdateData.paid_at

    const churnReason = getChurnReason(lockedStripeInfo, transactionUpdateData)
    if (churnReason) {
      transactionUpdateData.churn_reason = churnReason
    }
    else if (transactionUpdateData.status && !CHURNED_SUBSCRIPTION_STATUSES.has(transactionUpdateData.status)) {
      transactionUpdateData.churn_reason = null
    }
    if (transactionUpdateData.past_due_at === undefined && transactionUpdateData.status && lockedStripeInfo.past_due_at)
      transactionUpdateData.past_due_at = null

    if (options?.preserveLaterPaidThrough) {
      const written = paidThroughWrite(lockedStripeInfo.subscription_anchor_end, {
        start: transactionUpdateData.subscription_anchor_start,
        end: transactionUpdateData.subscription_anchor_end,
      })
      if (written.subscription_anchor_end)
        transactionUpdateData.subscription_anchor_end = written.subscription_anchor_end
      else
        delete transactionUpdateData.subscription_anchor_end
      if (written.subscription_anchor_start)
        transactionUpdateData.subscription_anchor_start = written.subscription_anchor_start
      else
        delete transactionUpdateData.subscription_anchor_start
    }

    const updateStatement = buildStripeInfoUpdateStatement(customerId, transactionUpdateData)
    const shouldRecordProcessedEvent = shouldRecordProcessedStripeEvent(updateStatement, movement)

    if (shouldRecordProcessedEvent) {
      const processedEvent = await insertProcessedStripeEvent.run(pgClient, {
        eventId: stripeEventId,
        customerId,
        dateId: getEventDateId(eventOccurredAtIso),
      })

      if (!processedEvent) {
        await pgClient.query('ROLLBACK')
        return { status: 'duplicate', firstPaidAt: null }
      }
    }

    if (updateStatement) {
      const result = await pgClient.query(updateStatement.text, updateStatement.values)
      if ((result.rowCount ?? 0) === 0) {
        await pgClient.query('ROLLBACK')
        return { status: 'missing', firstPaidAt: null }
      }
    }

    await recordCommittedBankTransferInvoice(pgClient, customerId, options?.committedInvoiceId, eventOccurredAtIso)

    await pgClient.query('COMMIT')
    return { status: 'applied', firstPaidAt }
  }
  catch (error) {
    try {
      await pgClient?.query('ROLLBACK')
    }
    catch {
      // Rethrow the original error; the connection is discarded below.
      rollbackFailed = true
    }
    throw error
  }
  finally {
    releasePgClient(pg, pgClient, rollbackFailed)
    closeClient(c, pg)
  }
}

async function writePaidAtAtomically(c: Context, customerId: string, eventOccurredAtIso: string) {
  const pgClient = await getPgClient(c, false)
  const pgDb = getPgExecutor(pgClient)

  try {
    await writeStripeInfoPaidAt.run(pgDb, {
      occurredAt: new Date(eventOccurredAtIso).toISOString(),
      customerId,
    })
  }
  finally {
    closeClient(c, pgClient)
  }
}

interface InvoicePaymentResult {
  status: 'applied' | 'already_succeeded' | 'skipped' | 'missing'
  /** Set only when this write moved paid_at from null: the org's first payment. */
  firstPaidAt: string | null
  clearedPastDue?: boolean
}

function hasNewerPastDueFailure(
  current: Pick<StripeInfoRow, 'past_due_at'>,
  eventOccurredAtIso: string,
) {
  return Boolean(current.past_due_at && new Date(current.past_due_at).getTime() > new Date(eventOccurredAtIso).getTime())
}

interface LivePaidRenewalCheck {
  state: 'eligible' | 'fallback_to_persist' | 'ineligible'
  clearedPastDue: boolean
}

// Validates live subscription/status/failure-timestamp on the renewal fast path and
// clears past_due_at when eligible, via an uncached write-returning query so a stale
// Hyperdrive SELECT * snapshot cannot authorize recovery after a newer failure, hide
// a live past_due_at marker on a card renewal, or swallow a live failed row.
// On normal on-time card renewals (needsRecoveryValidation = false, live status = succeeded,
// live past_due_at IS NULL), the WHERE clause matches 0 rows (zero heap writes).
async function validateAndClearPastDueOnPaidInvoice(
  c: Context,
  customerId: string,
  subscriptionId: string,
  eventOccurredAtIso: string,
  needsRecoveryValidation: boolean,
): Promise<LivePaidRenewalCheck> {
  const rows = await withAdminPg(c, pg => validateAndClearPastDueOnPaidInvoiceQuery.run(pg, {
    occurredAt: eventOccurredAtIso,
    customerId,
    subscriptionId,
    needsRecoveryValidation,
  }))
  const row = rows[0]
  if (!row)
    return { state: 'ineligible', clearedPastDue: false }
  if (row.status === 'failed')
    return { state: 'fallback_to_persist', clearedPastDue: false }
  return { state: 'eligible', clearedPastDue: Boolean(row.cleared_past_due) }
}

/**
 * Mark the org as paid from a paid subscription invoice. Only status and
 * paid_at change (plan fields stay owned by subscription events), under the
 * row lock so it cannot race a newer failure or cancellation.
 */
async function persistInvoicePayment(
  c: Context,
  customerId: string,
  invoiceSubscriptionId: string,
  eventOccurredAtIso: string,
  invoicePlanPriceIds?: readonly string[],
  invoiceExtraMau?: number,
): Promise<InvoicePaymentResult> {
  // Pin one connection: BEGIN/COMMIT on the request-shared Pool could land on different ones.
  const pg = await getPgClient(c, false)
  let pgClient: PgQueryClient | undefined
  let rollbackFailed = false

  try {
    pgClient = await checkoutPgClient(pg)
    await beginWriteTransaction(pgClient)
    const lockedStripeInfo = await lockStripeInfoForInvoicePayment.run(pgClient, { customerId })
    if (!lockedStripeInfo) {
      await pgClient.query('ROLLBACK')
      return { status: 'missing', firstPaidAt: null, clearedPastDue: false }
    }
    if (storedPlanConflictsWithPaidInvoice(lockedStripeInfo.price_id, invoicePlanPriceIds)) {
      cloudlog({ requestId: c.get('requestId'), message: 'Paid bank-transfer invoice does not match the locked plan', customerId, storedPriceId: lockedStripeInfo.price_id })
      await pgClient.query('ROLLBACK')
      return { status: 'skipped', firstPaidAt: null, clearedPastDue: false }
    }
    if (decideInvoicePayment(lockedStripeInfo, invoiceSubscriptionId, eventOccurredAtIso) === 'skip') {
      const canRecoverAlreadySucceeded = lockedStripeInfo.subscription_id === invoiceSubscriptionId
        && lockedStripeInfo.status === 'succeeded'
        && !hasNewerPastDueFailure(lockedStripeInfo, eventOccurredAtIso)
      if (canRecoverAlreadySucceeded && lockedStripeInfo.past_due_at) {
        await clearStripeInfoPastDueOnInvoicePayment.run(pgClient, {
          occurredAt: eventOccurredAtIso,
          customerId,
        })
        await pgClient.query('COMMIT')
        return { status: 'already_succeeded', firstPaidAt: null, clearedPastDue: true }
      }
      await pgClient.query('ROLLBACK')
      return { status: canRecoverAlreadySucceeded ? 'already_succeeded' : 'skipped', firstPaidAt: null, clearedPastDue: false }
    }

    const firstPaidAt = resolveFirstPaidAt(lockedStripeInfo.paid_at, eventOccurredAtIso)
    // An older confirmation never moves last_stripe_event_at backward.
    await applyStripeInfoInvoicePayment.run(pgClient, {
      occurredAt: eventOccurredAtIso,
      invoiceExtraMau: invoiceExtraMau ?? null,
      customerId,
    })
    await pgClient.query('COMMIT')
    return { status: 'applied', firstPaidAt, clearedPastDue: Boolean(lockedStripeInfo.past_due_at) }
  }
  catch (error) {
    try {
      await pgClient?.query('ROLLBACK')
    }
    catch {
      // Rethrow the original error; the connection is discarded below.
      rollbackFailed = true
    }
    throw error
  }
  finally {
    releasePgClient(pg, pgClient, rollbackFailed)
    closeClient(c, pg)
  }
}

async function getCreditTopUpProductIdFromCustomer(c: Context, customerId: string): Promise<string> {
  const billingAccount = await getBillingAccountForCustomer(c, customerId)
  const fetchFallbackPlan = async () => {
    const data = await withAdminPg(c, async pg => toPlanRow(exactlyOneRow(await plansNamed('Solo').run(pg))))
    return { credit_id: resolvePlanCreditProductId(data, billingAccount) }
  }
  let stripeInfo: Pick<StripeInfoRow, 'product_id'> | null = null
  let stripeInfoError: unknown = null
  try {
    stripeInfo = await withAdminPg(c, pg => findStripeInfoRow(pg, customerId))
  }
  catch (error) {
    stripeInfoError = error
  }

  if (stripeInfoError) {
    if (isRetryableLookupError(stripeInfoError)) {
      const retryStatus = getRetryablePostgrestStatus(stripeInfoError) ?? 503
      throw quickError(retryStatus, 'stripe_info_lookup_failed', 'Temporary stripe_info lookup failure', {
        customerId,
        stripeInfoError,
      })
    }
    throw simpleError('stripe_info_lookup_failed', 'stripe_info lookup failed', { customerId, stripeInfoError })
  }

  if (!stripeInfo?.product_id) {
    cloudlog({
      requestId: c.get('requestId'),
      message: 'credit_plan_missing',
      customerId,
    })
    return await getFallbackCreditProductId(c, customerId, fetchFallbackPlan)
  }

  const planProductId = stripeInfo.product_id
  planProductIdOrFilter(planProductId)
  let plan: PlanRow | null = null
  let planError: unknown = null
  try {
    plan = await withAdminPg(c, pg => queryPlanByProductId(pg, planProductId))
  }
  catch (error) {
    planError = error
  }

  if (planError) {
    if (isRetryableLookupError(planError)) {
      const retryStatus = getRetryablePostgrestStatus(planError) ?? 503
      throw quickError(retryStatus, 'credit_plan_lookup_failed', 'Temporary credit plan lookup failure', {
        customerId,
        planStripeId: stripeInfo.product_id,
        planError,
      })
    }
    throw simpleError('credit_plan_lookup_failed', 'credit plan lookup failed', {
      customerId,
      planStripeId: stripeInfo.product_id,
      planError,
    })
  }

  if (!plan) {
    cloudlog({
      requestId: c.get('requestId'),
      message: 'credit_top_up_product_missing',
      customerId,
      planStripeId: stripeInfo.product_id,
    })
    return await getFallbackCreditProductId(c, customerId, fetchFallbackPlan)
  }

  const creditProductId = resolvePlanCreditProductId(plan, billingAccount)
  if (!creditProductId)
    return await getFallbackCreditProductId(c, customerId, fetchFallbackPlan)

  return creditProductId
}

async function handleCheckoutSessionCompleted(
  c: Context,
  stripeEvent: Stripe.Event,
  org: Org,
  customerId: string,
) {
  const session = stripeEvent.data.object as Stripe.Checkout.Session
  const sessionId = session.id

  if (session.mode !== 'payment') {
    cloudlog({ requestId: c.get('requestId'), message: 'Skipping non-payment checkout session', sessionId, mode: session.mode })
    return c.json(BRES)
  }

  if (session.payment_status !== 'paid') {
    cloudlog({ requestId: c.get('requestId'), message: 'Skipping unpaid checkout session', sessionId, paymentStatus: session.payment_status })
    return c.json(BRES)
  }

  if (session.status && session.status !== 'complete') {
    cloudlog({ requestId: c.get('requestId'), message: 'Skipping incomplete checkout session', sessionId, status: session.status })
    return c.json(BRES)
  }

  const clientReferenceId = typeof session.client_reference_id === 'string' ? session.client_reference_id : null
  if (clientReferenceId && clientReferenceId !== org.id) {
    throw simpleError('checkout_org_mismatch', 'Checkout session org does not match', {
      orgId: org.id,
      clientReferenceId,
      sessionId,
    })
  }

  const paymentIntentId = typeof session.payment_intent === 'string'
    ? session.payment_intent
    : session.payment_intent?.id ?? null

  const metadataProductId = typeof session.metadata?.productId === 'string'
    ? session.metadata?.productId
    : null

  const creditProductId = metadataProductId ?? await getCreditTopUpProductIdFromCustomer(c, customerId)
  const billingAccount = getWebhookBillingAccount(c)

  const { creditQuantity, itemsSummary } = await getCreditCheckoutDetails(c, session, creditProductId, billingAccount)

  if (creditQuantity <= 0) {
    throw simpleError('credit_product_not_found', 'Checkout session does not include the credit product', {
      sessionId,
      creditProductId,
      itemsSummary,
    })
  }

  cloudlog({
    requestId: c.get('requestId'),
    message: 'Completing credit top-up from webhook',
    orgId: org.id,
    sessionId,
    creditQuantity,
    itemsSummary,
  })

  const sourceRef = {
    sessionId,
    paymentIntentId,
    itemsSummary,
  }

  let grant: { grant_id: string | null } | null = null
  let rpcError = null as { code?: string, message?: string, details?: string, detail?: string, hint?: string } | null
  try {
    // In a transaction so Hyperdrive never answers it from its query cache.
    grant = exactlyOneRow(await withAdminPg(c, pg => withPgTransaction(pg, tx => topUpUsageCredits.run(tx, {
      orgId: org.id,
      amount: String(creditQuantity),
      source: 'stripe_top_up',
      notes: 'Stripe Checkout credit top-up',
      sourceRef: sourceRef as unknown as JsonInput,
    }))))
  }
  catch (error) {
    rpcError = (error ?? {}) as NonNullable<typeof rpcError>
  }

  if (rpcError) {
    const rpcErrorInfo = {
      code: rpcError.code ?? null,
      message: rpcError.message ?? null,
      details: rpcError.details ?? rpcError.detail ?? null,
      hint: rpcError.hint ?? null,
    }
    throw simpleError('top_up_failed', 'Failed to top up credits', { rpcError: rpcErrorInfo })
  }

  cloudlog({
    requestId: c.get('requestId'),
    message: 'credit_top_up_webhook_completed',
    orgId: org.id,
    sessionId,
    grantId: grant?.grant_id ?? null,
  })
  await refreshPlanStatusAfterCreditGrant(c, org.id)

  return c.json(BRES)
}

// Bento email payload for the open invoice. The pay link is billing_url (added by
// trackBillingBentoEvent), not Stripe's hosted invoice page.
function buildDunningInvoiceBentoData(invoice: OpenSubscriptionInvoiceSummary | null) {
  if (!invoice)
    return {}
  return {
    attempt_count: invoice.attempt_count,
    next_payment_attempt: invoice.next_payment_attempt,
    amount: stripeAmountToMajorUnits(invoice.amount_due, invoice.currency),
    currency: invoice.currency,
  }
}

async function invoicePaymentActionRequired(c: Context, org: Org, stripeEvent: Stripe.InvoicePaymentActionRequiredEvent, customerId: string) {
  const invoice = stripeEvent.data.object
  if (!isSubscriptionInvoice(invoice)) {
    cloudlog({
      requestId: c.get('requestId'),
      message: 'Skipping payment action required email',
      invoiceId: invoice.id,
      billingReason: invoice.billing_reason,
    })
    return c.json(BRES)
  }
  await trackBillingBentoEvent(
    c,
    org,
    customerId,
    BENTO_PAYMENT_ACTION_REQUIRED_EVENT,
    buildDunningInvoiceBentoData(toOpenSubscriptionInvoiceSummary(invoice)),
  )
  return c.json(BRES)
}

async function customerSourceCreated(c: Context, org: Org, stripeEvent: Stripe.CustomerSourceCreatedEvent) {
  const card = stripeEvent.data.object as any
  const expirationDate = card.exp_month && card.exp_year ? `${card.exp_month}/${card.exp_year}` : 'unknown'
  await sendEventToTracking(c, {
    bento: {
      cron: '* * * * *',
      data: { expiration_date: expirationDate },
      event: 'org:card_added',
      preferenceKey: 'credit_usage',
      uniqId: 'org:card_added',
      audience: 'billing',
    },
    channel: 'usage',
    event: 'Credit Card Added',
    sentToBento: true,
    user_id: org.id,
    groups: { organization: org.id },
  })
  return c.json(BRES)
}

async function customerSourceExpiring(c: Context, org: Org, stripeEvent?: Stripe.CustomerSourceExpiringEvent) {
  const card = extractCardFromLegacySource(stripeEvent?.data?.object)
  if (card) {
    // Share the same per-card/per-bucket uniqId as the daily PaymentMethod cron so customers
    // never receive duplicate emails when both legacy Source and PaymentMethod checks run.
    await notifyExpiringCard(c, org.id, card, { forcedBucket: 30 })
    return c.json(BRES)
  }

  await sendEventToTracking(c, {
    bento: {
      cron: '* * * * *',
      data: {},
      event: 'org:card_expiring',
      preferenceKey: 'credit_usage',
      uniqId: 'org:card_expiring',
      audience: 'billing',
    },
    channel: 'usage',
    event: 'Credit Card Expiring',
    sentToBento: true,
    user_id: org.id,
    groups: { organization: org.id },
  })
  return c.json(BRES)
}

async function invoiceCreatedOrUpdated(c: Context, stripeEvent: Stripe.InvoiceCreatedEvent | Stripe.InvoiceUpdatedEvent) {
  const eventInvoice = stripeEvent.data.object

  if (!shouldStampTransferInvoiceFooter(eventInvoice)) {
    cloudlog({
      requestId: c.get('requestId'),
      message: 'Skipping transfer invoice footer stamp',
      invoiceId: eventInvoice.id,
      status: eventInvoice.status,
      collectionMethod: eventInvoice.collection_method,
      paymentMethodTypes: eventInvoice.payment_settings?.payment_method_types,
      isTransferInvoice: isTransferInvoice(eventInvoice),
    })
    return c.json(BRES)
  }

  try {
    const billingAccount = getWebhookBillingAccount(c)
    const liveInvoice = await getStripe(c, billingAccount).invoices.retrieve(eventInvoice.id)
    const footer = getTransferInvoiceFooterUpdate(liveInvoice)
    if (!footer) {
      cloudlog({
        requestId: c.get('requestId'),
        message: 'Skipping transfer invoice footer stamp after live invoice retrieve',
        invoiceId: liveInvoice.id,
        status: liveInvoice.status,
        collectionMethod: liveInvoice.collection_method,
        paymentMethodTypes: liveInvoice.payment_settings?.payment_method_types,
        existingFooterLength: liveInvoice.footer?.length ?? 0,
        footerMaxLength: TRANSFER_INVOICE_FOOTER_MAX_LENGTH,
        isTransferInvoice: isTransferInvoice(liveInvoice),
      })
      return c.json(BRES)
    }

    await getStripe(c, billingAccount).invoices.update(eventInvoice.id, {
      footer,
    })
    cloudlog({
      requestId: c.get('requestId'),
      message: 'Stamped transfer invoice footer',
      invoiceId: eventInvoice.id,
      customerId: eventInvoice.customer,
    })
  }
  catch (error) {
    cloudlogErr({
      requestId: c.get('requestId'),
      message: 'Failed to stamp transfer invoice footer',
      invoiceId: eventInvoice.id,
      error,
    })
    throw simpleError('transfer_invoice_footer_update_failed', 'Failed to update transfer invoice footer', {
      invoiceId: eventInvoice.id,
    })
  }

  return c.json(BRES)
}

async function invoiceUpcoming(c: Context, org: Org, stripeEvent: Stripe.InvoiceUpcomingEvent, stripeData: StripeData) {
  const invoice = stripeEvent.data.object as any
  let planName = null
  let planType = 'monthly'
  // The first line can be the extra MAU item: match any line against the plans.
  const lineProductIds = (invoice.lines?.data ?? [])
    .map((line: any) => line.pricing?.price_details?.product)
    .filter((productId: unknown): productId is string => typeof productId === 'string')
  const productIds = [...new Set([stripeData.data.product_id, ...lineProductIds].filter((id): id is string => !!id))]
  if (productIds.length) {
    productIds.forEach(productId => planProductIdOrFilter(productId))
    const plans = await withAdminPg(c, pg => listPlansByProductIds.run(pg, { productIds })).catch((error: unknown) => {
      cloudlogErr({ requestId: c.get('requestId'), message: 'invoiceUpcoming plans lookup failed', productIds, error })
      return null
    })
    const plan = plans?.[0]
    if (!plan) {
      throw simpleError('failed_to_get_plan', 'failed to get plan', { stripeData })
    }
    planName = plan.name
    const linePriceIds = (invoice.lines?.data ?? []).map((line: any) => line.pricing?.price_details?.price)
    const yearlyPriceIds = new Set([plan.price_y_id, plan.price_y_id_us, ...(plan.alt_price_y_ids ?? [])].filter((id): id is string => !!id))
    if (yearlyPriceIds.has(stripeData.data.price_id ?? '') || linePriceIds.some((id: unknown) => typeof id === 'string' && yearlyPriceIds.has(id))) {
      planType = 'yearly'
    }
  }
  const price = invoice.total ? invoice.total / 100 : 0
  await sendEventToTracking(c, {
    bento: {
      cron: '* * * * *',
      data: { plan_name: planName, price, plan_type: planType, org_name: org.name },
      event: 'org:invoice_upcoming',
      preferenceKey: 'credit_usage',
      uniqId: 'org:invoice_upcoming',
      audience: 'billing',
    },
    channel: 'usage',
    event: 'Invoice Upcoming',
    sentToBento: true,
    user_id: org.id,
    groups: { organization: org.id },
  })
  return c.json(BRES)
}

async function createdOrUpdated(
  c: Context,
  stripeData: StripeData,
  org: Org,
  currentStripeInfo: StripeInfoRow | null | undefined,
  eventOccurredAtIso: string,
  originalStatus?: StripeWebhookStatus | null,
): Promise<Response | void> {
  const status = originalStatus ?? stripeData.data.status
  let statusName: string = status ?? ''
  if (isStaleStripeEvent(currentStripeInfo, eventOccurredAtIso)) {
    cloudlog({
      requestId: c.get('requestId'),
      message: 'Skipping stale Stripe subscription event',
      customerId: stripeData.data.customer_id,
      eventOccurredAtIso,
      currentStripeInfoLastStripeEventAt: currentStripeInfo?.last_stripe_event_at,
      subscriptionId: stripeData.data.subscription_id,
    })
    return
  }
  const productId = stripeData.data.product_id!
  planProductIdOrFilter(productId)
  const plan = await withAdminPg(c, pg => queryPlanByProductId(pg, productId)).catch((error: unknown) => {
    cloudlogErr({ requestId: c.get('requestId'), message: 'createdOrUpdated plan lookup failed', productId, error })
    return null
  })
  if (plan) {
    const trackingState = getSubscriptionTrackingState(stripeData, status)
    statusName = trackingState.statusName
    const updateData = toStripeInfoUpdate(stripeData.data)
    const shouldRefreshPlanStatus = shouldRefreshPlanStatusAfterStripeSubscriptionChange(
      stripeData,
      currentStripeInfo,
      originalStatus,
    )
    const shouldResetExceededFlags = shouldRefreshPlanStatus
      && stripeData.data.status === 'succeeded'
      && status !== 'past_due'
    if (shouldResetExceededFlags) {
      updateData.is_good_plan = true
      updateData.mau_exceeded = false
      updateData.storage_exceeded = false
      updateData.bandwidth_exceeded = false
      updateData.build_time_exceeded = false
      updateData.terminal_time_exceeded = false
    }
    if (status === 'past_due') {
      updateData.past_due_at = currentStripeInfo?.past_due_at ?? eventOccurredAtIso
      updateData.churn_reason = null
    }
    else {
      updateData.past_due_at = null
    }
    // The persisted status says whether the payment is confirmed (see resolveActiveSubscriptionStatus).
    const paidAt = getPaidAtUpdate(currentStripeInfo, stripeData.data.status, eventOccurredAtIso)
    if (paidAt)
      updateData.paid_at = paidAt
    const revenuePlans = await getRevenuePlans(c)
    const billingPlans = await getBillingPlans(c)
    const revenueMovement = classifyRevenueMovement(
      currentStripeInfo,
      { ...updateData, is_good_plan: updateData.is_good_plan ?? currentStripeInfo?.is_good_plan },
      revenuePlans,
    )
    if (shouldTrackOrganizationUpgrade(stripeData.isUpgrade, revenueMovement))
      updateData.upgraded_at = eventOccurredAtIso
    const stripeEventId = c.get('stripeEvent')!.id
    const { status: didPersist, firstPaidAt } = await persistStripeInfoAndRevenueMovement(
      c,
      stripeData.data.customer_id,
      stripeEventId,
      updateData,
      eventOccurredAtIso,
      revenueMovement,
    )
    if (!shouldSendSubscriptionSubscribeTrackingAfterPersist(didPersist)) {
      if (didPersist === 'duplicate') {
        cloudlog({
          requestId: c.get('requestId'),
          message: 'Skipping duplicate Stripe subscription event',
          customerId: stripeData.data.customer_id,
          eventOccurredAtIso,
          stripeEventId: c.get('stripeEvent')!.id,
          subscriptionId: stripeData.data.subscription_id,
        })
        await refreshPlanStatusAfterStripeSubscriptionChange(c, org, stripeData, didPersist, currentStripeInfo, originalStatus)
        return
      }
      if (didPersist === 'stale') {
        cloudlog({
          requestId: c.get('requestId'),
          message: 'Skipping stale Stripe subscription event after row lock',
          customerId: stripeData.data.customer_id,
          eventOccurredAtIso,
          subscriptionId: stripeData.data.subscription_id,
        })
        await refreshPlanStatusAfterStripeSubscriptionChange(c, org, stripeData, didPersist, currentStripeInfo, originalStatus)
        return
      }
      if (didPersist === 'missing')
        return quickError(404, 'succeeded_customer_id_not_found', `succeeded: customer_id not found`, { stripeData })
    }

    try {
      await refreshPlanStatusAfterStripeSubscriptionChange(c, org, stripeData, didPersist, currentStripeInfo, originalStatus)

      const openAIFirstPaymentAt = getOpenAIFirstPaymentAt({
      firstPaidAt,
      currentPaidAt: currentStripeInfo?.paid_at,
      stripeEvent: c.get('stripeEvent'),
      eventOccurredAtIso,
    })
    if (openAIFirstPaymentAt) {
      // Paid conversion for OpenAI Ads, for every first payment (direct offer
      // or converted trial). Scheduled right after the commit, before any step
      // that can fail the webhook: a Stripe retry no longer sees paid_at as new.
      // Background only: it never fails the webhook.
      await scheduleOpenAIFirstPayment(c, org, openAIFirstPaymentAt, plan.name || stripeData.data.price_id)
    }

    if (status === 'past_due')
      return

    const isNewSubscription = status === 'created'
    let signupAttributionTagsTask: Promise<Awaited<ReturnType<typeof signupAttributionTagsForOrg>>> | null = null
    const loadSignupAttributionTags = () => {
      if (!signupAttributionTagsTask) {
        signupAttributionTagsTask = signupAttributionTagsForOrg(c, org).catch((error) => {
          cloudlog({
            requestId: c.get('requestId'),
            message: 'signup attribution tags lookup failed',
            orgId: org.id,
            error,
          })
          return {}
        })
      }
      return signupAttributionTagsTask
    }

    let previousPlan: PlanRow | null = null
    if (trackingState.shouldSendPlanChange && stripeData.previousProductId) {
      const previousProductId = stripeData.previousProductId
      planProductIdOrFilter(previousProductId)
      previousPlan = await withAdminPg(c, pg => queryPlanByProductId(pg, previousProductId)).catch((error: unknown) => {
        cloudlogErr({ requestId: c.get('requestId'), message: 'createdOrUpdated previous plan lookup failed', previousProductId, error })
        return null
      })
      const planChangeMetadata = buildSubscriptionEventMetadata(stripeData, plan, previousPlan)
      const planChangeEventName = getPlanChangeTrackingEventName(trackingState.statusName)
      await sendEventToTracking(c, {
        bento: {
          cron: '* * * * *',
          data: planChangeMetadata,
          event: 'user:plan_change',
          preferenceKey: 'credit_usage',
          uniqId: 'user:plan_change',
          audience: 'billing',
        },
        channel: 'usage',
        event: planChangeEventName,
        sentToBento: true,
        user_id: org.id,
        groups: { organization: org.id },
        tags: {
          ...planChangeMetadata,
          ...(planChangeEventName === 'User Upgraded' ? await loadSignupAttributionTags() : {}),
        },
      })
    }

    if (paidAt) {
      await writePaidAtAtomically(c, stripeData.data.customer_id, paidAt)
    }

    const segment = await customerToSegmentOrg(c, org, stripeData.data.price_id, plan, billingPlans.map(candidate => candidate.name))
    const isMonthly = getPlanType(plan, stripeData.data.price_id) === 'monthly'
    const eventName = `user:subscribe_${statusName}:${isMonthly ? 'monthly' : 'yearly'}`
    const subscriptionMetadata = buildSubscriptionEventMetadata(stripeData, plan, previousPlan)
    await syncBillingBentoTags(c, org, stripeData.data.customer_id, segment)

    await backgroundTask(c, groupIdentifyPosthog(c, {
      groupType: 'organization',
      groupKey: org.id,
      properties: {
        plan_name: plan.name,
        plan_status: status,
        plan_type: isMonthly ? 'monthly' : 'yearly',
        subscription_status_name: statusName,
      },
    }))

    // Clear edge on-prem / plan-upgrade caches only on real recovery / plan-change
    // transitions — not on every subscription.updated renewal/metadata webhook.
    // past_due is stored as status=succeeded + past_due_at set (see toStripeInfoUpdate).
    const previousStatus = currentStripeInfo?.status ?? null
    // past_due returns earlier in this function, so status here is never past_due.
    const recoveredFromPastDue = Boolean(currentStripeInfo?.past_due_at)
      && (status === 'succeeded' || status === 'updated')
    const shouldPurgePluginEdgeCaches = Boolean(paidAt)
      || status === 'created'
      || Boolean(stripeData.isUpgrade)
      || shouldResetExceededFlags
      || recoveredFromPastDue
      || (
        (status === 'succeeded' || status === 'updated')
        && (previousStatus === 'canceled' || previousStatus === 'deleted')
      )
    if (shouldPurgePluginEdgeCaches) {
      await backgroundTask(c, Promise.all([
        purgePlanCacheForOrg(c, org.id),
        purgeOnPremCacheForOrg(c, org.id),
      ]))
    }

      await sendEventToTracking(c, {
        bento: buildSubscriptionSubscribeBentoPayload(statusName, eventName, plan.name, subscriptionMetadata),
        channel: 'usage',
        event: isNewSubscription ? 'User subscribe' : 'User update subscribe',
        sentToBento: true,
        user_id: org.id,
        groups: { organization: org.id },
        tags: {
          ...subscriptionMetadata,
          ...(isNewSubscription ? {} : await loadSignupAttributionTags()),
        },
      })
    }
    catch (error) {
      try {
        await releaseProcessedStripeEventLedger(c, stripeEventId)
      }
      catch (releaseError) {
        cloudlogErr({
          requestId: c.get('requestId'),
          message: 'Failed to release processed Stripe event ledger after subscribe side-effect error',
          stripeEventId,
          error: releaseError,
        })
      }
      throw error
    }
  }
  else {
    const segment = await customerToSegmentOrg(c, org, stripeData.data.price_id)
    await syncBillingBentoTags(c, org, stripeData.data.customer_id, segment)
  }
}

// Like a PostgREST PATCH: undefined values are left out. Keys are stripe_info
// column names from typed payloads; values are always bound.
export function buildStripeInfoPatch(customerId: string, updateData: StripeInfoUpdate) {
  const entries = Object.entries(updateData).filter(([, value]) => value !== undefined)
  if (!entries.length)
    return null
  for (const [column] of entries) {
    if (!/^[a-z_][a-z0-9_]*$/.test(column))
      throw new Error(`Invalid stripe_info column ${column}`)
  }
  const assignments = entries.map(([column], index) => `"${column}" = $${index + 2}`).join(', ')
  return {
    text: `UPDATE public.stripe_info SET ${assignments} WHERE customer_id = $1`,
    values: [customerId, ...entries.map(([, value]) => value)],
  }
}

async function updateStripeInfoColumns(c: Context, customerId: string, updateData: StripeInfoUpdate) {
  const patch = buildStripeInfoPatch(customerId, updateData)
  if (patch)
    await withAdminPg(c, pg => pg.query(patch.text, patch.values))
}

async function updateStripeInfo(c: Context, stripeData: StripeData) {
  const updateData = toStripeInfoUpdate(stripeData.data)
  let dbError2: unknown = null
  try {
    await updateStripeInfoColumns(c, stripeData.data.customer_id, updateData)
  }
  catch (error) {
    dbError2 = error
  }
  if (dbError2) {
    return quickError(404, 'canceled_customer_id_not_found', `canceled:  customer_id not found`, { dbError2, stripeData })
  }
  return false
}

async function didCancel(c: Context, org: Org, customerId: string) {
  const segment = await customerToSegmentOrg(c, org, 'canceled')
  await syncBillingBentoTags(c, org, customerId, segment)
  await sendEventToTracking(c, {
    bento: {
      cron: '* * * * *',
      data: {},
      event: 'user:cancel',
      preferenceKey: 'credit_usage',
      uniqId: 'user:cancel',
      audience: 'billing',
    },
    channel: 'usage',
    event: 'User cancel',
    sentToBento: true,
    user_id: org.id,
    groups: { organization: org.id },
  })

  await backgroundTask(c, groupIdentifyPosthog(c, {
    groupType: 'organization',
    groupKey: org.id,
    properties: {
      plan_status: 'canceled',
      canceled_at: new Date().toISOString(),
    },
  }))
}

async function getOrgForCustomerId(c: Context, customerId: string): Promise<Org | null> {
  try {
    return await withAdminPg(c, async pg => atMostOne(await orgsRef.extend(where`${orgsRef.$customer_id} = ${customerId}`, limit(2)).run(pg)))
  }
  catch (dbError) {
    cloudlogErr({ requestId: c.get('requestId'), message: 'getOrgForCustomerId error', customerId, error: dbError })
    return null
  }
}

async function syncOrgManagementEmailFromStripeCustomer(
  c: Context,
  org: Org,
  customerId: string,
  event: Stripe.Event,
): Promise<Org> {
  if (!didStripeCustomerEmailChange(event))
    return org

  // Live Stripe customer is the source of truth. Do not fall back to the webhook
  // snapshot: a failed retrieve plus a stale customer.updated would roll the email back.
  const stripeEmail = await requireLiveStripeCustomerBillingEmail(c, customerId)
  if (!shouldReplaceOrgManagementEmail(org.management_email, stripeEmail))
    return org

  let updatedOrg: { id: string } | null = null
  let error: unknown = null
  try {
    updatedOrg = await withAdminPg(c, pg => updateOrgManagementEmail.run(pg, {
      managementEmail: stripeEmail,
      orgId: org.id,
      customerId,
    }))
  }
  catch (updateError) {
    error = updateError
  }

  if (error || !updatedOrg) {
    return quickError(500, 'stripe_management_email_sync_failed', 'Failed to sync org management email from Stripe', {
      orgId: org.id,
      customerId,
      previousEmail: org.management_email,
      stripeEmail,
      error,
    })
  }

  cloudlog({
    requestId: c.get('requestId'),
    message: 'Synced org management_email from Stripe customer email',
    orgId: org.id,
    customerId,
    previousEmail: org.management_email,
    stripeEmail,
  })
  return { ...org, management_email: stripeEmail }
}

async function getOrg(c: Context, stripeData: StripeData) {
  const org = await getOrgForCustomerId(c, stripeData.data.customer_id)
  if (!org)
    throw simpleError('webhook_error_no_org_found', 'Webhook Error: no org found')

  return org
}

async function cancelingOrFinished(
  c: Context,
  stripeEvent: Stripe.Event,
  stripeData: StripeData['data'],
  currentStripeInfo: Pick<StripeInfoRow, 'last_stripe_event_at'> | null | undefined,
) {
  const eventOccurredAtIso = new Date(stripeEvent.created * 1000).toISOString()
  if (isStaleStripeEvent(currentStripeInfo, eventOccurredAtIso)) {
    cloudlog({
      requestId: c.get('requestId'),
      message: 'Skipping stale Stripe cancel-at-period-end toggle',
      customerId: stripeData.customer_id,
      eventOccurredAtIso,
      currentStripeInfoLastStripeEventAt: currentStripeInfo?.last_stripe_event_at,
      subscriptionId: stripeData.subscription_id,
    })
    return c.json(BRES)
  }

  const previousAttributes = stripeEvent.data.previous_attributes ?? {} as any
  if (stripeEvent.data.object.object === 'subscription' && stripeEvent.data.object.cancel_at_period_end === true && typeof previousAttributes.cancel_at_period_end === 'boolean' && previousAttributes.cancel_at_period_end === false) {
    // cloudlog('USER CANCELLED!!!!!!!!!!!!!!!')
    const canceledAt = stripeData.canceled_at ?? new Date().toISOString()
    const dbError2 = await withAdminPg(c, pg => setStripeInfoCanceledAt.run(pg, { canceledAt, customerId: stripeData.customer_id }))
      .then(() => null, (error: unknown) => error)
    if (dbError2) {
      return quickError(404, 'user_cancelled_customer_id_not_found', `USER CANCELLED, customer_id not found`, { dbError2, stripeData })
    }
  }
  else if (stripeEvent.data.object.object === 'subscription' && stripeEvent.data.object.cancel_at_period_end === false && typeof previousAttributes.cancel_at_period_end === 'boolean' && previousAttributes.cancel_at_period_end === true) {
    // cloudlog('USER UNCANCELED')
    const dbError2 = await withAdminPg(c, pg => clearStripeInfoCanceledAt.run(pg, { customerId: stripeData.customer_id }))
      .then(() => null, (error: unknown) => error)
    if (dbError2) {
      return quickError(404, 'user_uncancelled_customer_id_not_found', `USER UNCANCELED, customer_id not found`, { dbError2, stripeData })
    }
  }
  return c.json(BRES)
}

async function handleCustomerProfileStripeEvent(
  c: Context<MiddlewareKeyVariablesStripe>,
  stripeEvent: Stripe.Event,
  stripeData: StripeData,
) {
  const org = await getOrgForCustomerId(c, stripeData.data.customer_id)
  if (org) {
    const customer = await loadStripeCustomer(c, stripeData)
    await assertStripeBillingAccount(c, customer)
    await syncBillingProfile(c, { customerId: stripeData.data.customer_id, billingAccount: getWebhookBillingAccount(c), stripe: getStripe(c, getWebhookBillingAccount(c)) })
    await ensureCustomerMetadata(c, stripeData.data.customer_id, org.id, org.created_by)
    const billingOrg = await syncOrgManagementEmailFromStripeCustomer(
      c,
      org,
      stripeData.data.customer_id,
      stripeEvent,
    )
    await syncBillingBentoTagsFromStoredStripeInfo(c, billingOrg, stripeData.data.customer_id)
  }

  if (stripeEvent.type === 'customer.created') {
    // Backend replacement for Bento's native Stripe "CustomerCreated" trigger:
    // one send per customer.created delivery on BOTH billing accounts (EE/US), to
    // the Stripe customer's email only. Never fan out to org members.
    // Two live Bento flows use org:legacy_stripe_trial_started as their trigger:
    // - "Trial": countdown/upgrade emails on days 7/12/14/15/18/23/28:
    //   "Halfway", "3 days left", "ends today", "trial ended",
    //   "Stuck after trial? Reply EXTEND or ONBOARD", "Without Capgo...",
    //   "What was missing". The flow has its own "already paying" checks.
    // - "Onboarding": email drip from day 1 ("Can you DM Ionic's founder..."),
    //   then Channels, Device logs, "Live updates were one command. Native builds
    //   are too.", and Notifications. Deduplicated by flow_onboarding:started;
    //   stops on onboarded / first_app_update / onboarding_disabled.
    // Despite its name, ALWAYS send this event for every customer.created, even if
    // the org/user is NOT eligible for a trial (e.g. direct-offer/paid-ads signups
    // with no trial, or a customer created before the org is linked).
    // Onboarding depends on it for every new customer. Trial/paid filtering belongs
    // in Bento flows, not here: do not add trial/plan/cohort eligibility checks.
    // Org metadata is optional context, never an eligibility requirement.
    const email = getStripeCustomerEmailFromEvent(stripeEvent)
    const event = 'org:legacy_stripe_trial_started'
    const context = {
      customer_id: stripeData.data.customer_id,
      stripe_event_id: stripeEvent.id,
      billing_account: getWebhookBillingAccount(c),
    }
    if (!email || !isBentoConfigured(c)) {
      cloudlog({
        requestId: c.get('requestId'),
        message: 'Skipping legacy Stripe trial Bento event',
        event,
        reason: !email ? 'missing_customer_email' : 'bento_not_configured',
        ...context,
      })
    }
    else {
      const orgId = org?.id || stripeEvent.data.object.metadata?.org_id
      const accepted = await trackBentoEvent(c, email, {
        ...context,
        created_at: new Date(stripeEvent.created * 1000).toISOString(),
        ...(orgId ? { org_id: orgId } : {}),
      }, event)
      if (accepted !== true)
        throw quickError(503, 'stripe_trial_bento_failed', 'Failed to forward Stripe customer creation to Bento', context)
    }
  }
  return c.json(BRES)
}

async function loadStripeCustomer(c: Context<MiddlewareKeyVariablesStripe>, stripeData: StripeData) {
  let customer: StripeInfoRow | null = null
  let customerError: unknown = null
  try {
    customer = await withAdminPg(c, async (pg) => {
      const row = atMostOne(await stripeInfoFull.extend(where`${stripeInfoFull.$customer_id} = ${stripeData.data.customer_id}`, limit(2)).run(pg))
      return toStripeInfoRow(exactlyOneRow(row ? [row] : []))
    })
  }
  catch (error) {
    customerError = error
  }

  if (customerError) {
    if (isRetryableLookupError(customerError)) {
      const retryStatus = getRetryablePostgrestStatus(customerError) ?? 503
      throw quickError(retryStatus, 'stripe_info_lookup_failed', 'Temporary stripe_info lookup failure', {
        stripeData,
        customerError,
      })
    }
    throw simpleError('stripe_info_lookup_failed', 'stripe_info lookup failed', { stripeData, customerError })
  }

  if (!customer) {
    throw simpleError('no_customer_found', 'no customer found', { stripeData })
  }

  return customer
}

async function handlePaymentIntentStripeEvent(
  c: Context<MiddlewareKeyVariablesStripe>,
  stripeEvent: Stripe.Event,
  org: Org,
) {
  if (await handleAutoTopUpPaymentIntent(c, stripeEvent, org.id))
    await refreshPlanStatusAfterCreditGrant(c, org.id)
  return c.json(BRES)
}

async function handleCustomerSourceStripeEvent(
  c: Context<MiddlewareKeyVariablesStripe>,
  org: Org,
  stripeEvent: Stripe.Event,
) {
  if (stripeEvent.type === 'customer.source.expiring')
    return customerSourceExpiring(c, org, stripeEvent)
  if (stripeEvent.type === 'customer.source.created')
    return customerSourceCreated(c, org, stripeEvent)
  return null
}

// Paid conversion for OpenAI Ads, in the background: it never fails the webhook.
async function scheduleOpenAIFirstPayment(c: Context, org: Org, paidAt: string, planId: string | null | undefined) {
  const billingAccount = getWebhookBillingAccount(c)
  await backgroundTask(c, trackOpenAIFirstPayment(c, {
    orgId: org.id,
    ownerUserId: org.created_by,
    paidAt,
    planId,
    stripeEvent: c.get('stripeEvent'),
  }, {
    loadUser: userId => withAdminPg(c, pg => findUserForOpenaiFirstPayment.run(pg, { userId })),
    // Short, single-shot requests: the helper retries, inside the background budget.
    retrieveInvoice: invoiceId => getStripe(c, billingAccount).invoices.retrieve(invoiceId, {}, { timeout: 3_000, maxNetworkRetries: 0 }),
  }))
}

// An invoiced subscription's first invoice was paid after paid_at was set:
// report the conversion the subscription webhook had to skip.
async function recoverOpenAIFirstPaymentFromInvoice(c: Context<MiddlewareKeyVariablesStripe>, org: Org, stripeEvent: Stripe.Event, customer: StripeInfoRow) {
  // Subscription events are handled (with their stale-event checks) by createdOrUpdated.
  if (stripeEvent.type !== 'invoice.updated')
    return
  const paidAt = getOpenAIFirstPaymentAt({
    firstPaidAt: null,
    currentPaidAt: customer.paid_at,
    stripeEvent,
    eventOccurredAtIso: new Date(stripeEvent.created * 1000).toISOString(),
  })
  if (!paidAt)
    return
  try {
    const plans = await getBillingPlans(c)
    const plan = plans.find(candidate => candidate.stripe_id === customer.product_id || candidate.stripe_id_us === customer.product_id)
    await scheduleOpenAIFirstPayment(c, org, paidAt, plan?.name || customer.price_id)
  }
  catch (error) {
    // Ads reporting must never fail the webhook.
    cloudlogErr({ requestId: c.get('requestId'), message: 'OpenAI Ads invoice recovery failed', orgId: org.id, error })
  }
}

// The subscription webhook kept the previous plan while this invoice was open.
async function paidInvoiceSubscriptionLines(stripe: ReturnType<typeof getStripe>, invoice: Stripe.Invoice) {
  if (!invoice.lines.has_more)
    return invoice.lines.data
  const listed = await stripe.invoices.listLineItems(invoice.id, { limit: 100 })
  return listed.has_more ? [] : listed.data
}

async function applyBankTransferPlanAfterPayment(
  c: Context<MiddlewareKeyVariablesStripe>,
  org: Org,
  customer: StripeInfoRow,
  subscriptionId: string,
  eventOccurredAtIso: string,
  invoice: Stripe.Invoice,
): Promise<{ eligible: boolean, refreshedPlanStatus: boolean }> {
  if (!invoiceRecordsSelfServeBankTransfer(invoice))
    return { eligible: true, refreshedPlanStatus: false }
  const stripe = getStripe(c, getWebhookBillingAccount(c))
  const subscription = await stripe.subscriptions.retrieve(subscriptionId)
  if (!isSelfServeBankTransfer(subscription.metadata))
    return { eligible: false, refreshedPlanStatus: false }
  const rawLines = await paidInvoiceSubscriptionLines(stripe, invoice)
  const lines = invoiceBillLines(rawLines)
  const { priceId, productId } = parsePriceIds(c, subscription.items.data)
  const extraMau = getExtraMau(subscription.items.data)
  const storedPeriod = { start: customer.subscription_anchor_start, end: customer.subscription_anchor_end }
  const period = settledPaidThrough(storedPeriod, rawLines)
  const planAlreadyStored = !productId || bankTransferPlanAlreadyStored(
    { productId: customer.product_id, priceId: customer.price_id, extraMau: customer.extra_mau },
    { productId, priceId, extraMau },
  )
  const settles = bankTransferInvoiceSettlesUpgrade(lines, subscriptionItemPriceQuantities(subscription.items.data), { priceId: customer.price_id, extraMau: customer.extra_mau })
  const action = bankTransferAfterPaymentAction(settles, planAlreadyStored, !!period)
  if (action === 'ignore')
    return { eligible: false, refreshedPlanStatus: false }
  let writeStatus: PersistRevenueMovementStatus | undefined
  let refreshedPlanStatus = false
  if (action === 'write') {
    const updateData: StripeInfoUpdate = {
      product_id: productId ?? customer.product_id ?? undefined,
      price_id: priceId ?? customer.price_id ?? undefined,
      extra_mau: extraMau,
      status: 'succeeded',
      is_good_plan: true,
      mau_exceeded: false,
      storage_exceeded: false,
      bandwidth_exceeded: false,
      build_time_exceeded: false,
      terminal_time_exceeded: false,
      ...(period?.start ? { subscription_anchor_start: period.start } : {}),
      ...(period?.end ? { subscription_anchor_end: period.end } : {}),
    }
    const revenuePlans = await getRevenuePlans(c)
    const movement = classifyRevenueMovement(customer, updateData, revenuePlans)
    const stripeEventId = c.get('stripeEvent')?.id
    if (!stripeEventId)
      return { eligible: false, refreshedPlanStatus: false }
    const { status: didPersist } = await persistStripeInfoAndRevenueMovement(c, customer.customer_id, stripeEventId, updateData, eventOccurredAtIso, movement, {
      preserveLaterPaidThrough: true,
      subscriptionId,
      committedInvoiceId: invoice.id,
    })
    writeStatus = didPersist
    const extraChanged = extraMau !== (customer.extra_mau ?? 0)
    const planProductId = productId ?? customer.product_id
    if (planProductId) {
      const refreshData: StripeData['data'] = {
        customer_id: customer.customer_id,
        product_id: planProductId,
        status: 'succeeded',
        extra_mau: extraMau,
        ...(period?.start ? { subscription_anchor_start: period.start } : {}),
        ...(period?.end ? { subscription_anchor_end: period.end } : {}),
      }
      if (priceId)
        refreshData.price_id = priceId
      refreshedPlanStatus = await refreshPlanStatusAfterStripeSubscriptionChange(c, org, {
        data: refreshData,
        isUpgrade: false,
        // Keep synthetic previousProductId when extra MAU changed in case customer.extra_mau was omitted.
        previousProductId: extraChanged && productId === customer.product_id ? 'stored-plan' : customer.product_id ?? undefined,
        previousPriceId: customer.price_id ?? undefined,
      }, didPersist, customer)
    }
  }
  // A retry can arrive after the plan write committed and the tag sync failed. Still finish that sync.
  await syncBillingBentoTagsFromStoredStripeInfo(c, org, customer.customer_id)
  await backgroundTask(c, Promise.all([
    purgePlanCacheForOrg(c, org.id),
    purgeOnPremCacheForOrg(c, org.id),
  ]))
  return {
    eligible: await isBankTransferInvoiceRecoveryEligible(c, customer.customer_id, invoice.id, settles, writeStatus),
    refreshedPlanStatus,
  }
}

async function resolvePaidBankTransferInvoicePlan(
  c: Context<MiddlewareKeyVariablesStripe>,
  org: Org,
  invoice: Stripe.Invoice,
  subscriptionId: string,
): Promise<{ matched: true, invoicePlanPriceIds: string[], invoiceExtraMau: number | undefined } | { matched: false }> {
  const stripe = getStripe(c, getWebhookBillingAccount(c))
  const subscription = await stripe.subscriptions.retrieve(subscriptionId)
  const lines = invoiceBillLines(await paidInvoiceSubscriptionLines(stripe, invoice))
  const planPriceId = subscriptionItemPriceQuantities(subscription.items.data).find(item => !item.extra)?.priceId
  const positivePriceIds = lines.filter(line => line.amount > 0).map(line => line.priceId)
  if (!isSelfServeBankTransfer(subscription.metadata) || (planPriceId && !positivePriceIds.includes(planPriceId))) {
    cloudlog({ requestId: c.get('requestId'), message: 'Paid bank-transfer invoice does not match the current subscription', orgId: org.id, subscriptionId })
    return { matched: false }
  }
  return { matched: true, invoicePlanPriceIds: positivePriceIds, invoiceExtraMau: paidInvoiceExtraMau(lines, planPriceId) }
}

interface InvoicePaidOutcome {
  response: Response
  canRecoverDunning: boolean
}

function getPaidInvoiceObject(stripeEvent: Stripe.Event): Stripe.Invoice | null {
  return stripeEvent.type === 'invoice.paid' || stripeEvent.type === 'invoice.payment_succeeded'
    ? stripeEvent.data.object
    : null
}

interface PaidSubscriptionRenewalContext {
  paidInvoice: Stripe.Invoice | null
  customerId: string
  subscriptionId: string
  eventOccurredAtIso: string
}

async function handlePaidSubscriptionRenewal(
  c: Context<MiddlewareKeyVariablesStripe>,
  org: Org,
  stripeEvent: Stripe.Event,
  customer: StripeInfoRow,
  renewal: PaidSubscriptionRenewalContext,
): Promise<InvoicePaidOutcome | null> {
  const { paidInvoice, customerId, subscriptionId, eventOccurredAtIso } = renewal
  if (!isPaidSubscriptionUpdate(customer, subscriptionId))
    return null
  if (paidInvoice) {
    const { eligible: settledCurrentPlan } = await applyBankTransferPlanAfterPayment(c, org, customer, subscriptionId, eventOccurredAtIso, paidInvoice)
    if (!settledCurrentPlan)
      return { response: c.json(BRES), canRecoverDunning: false }
  }
  const needsRecoveryValidation = stripeEvent.type === 'invoice.paid'
    && Boolean(paidInvoice && invoiceSettledWithoutCardCharge(paidInvoice))
  const liveCheck = await validateAndClearPastDueOnPaidInvoice(
    c,
    customerId,
    subscriptionId,
    eventOccurredAtIso,
    needsRecoveryValidation,
  )
  // Live row moved to failed since the cached SELECT *: run the locked persistInvoicePayment path.
  if (liveCheck.state === 'fallback_to_persist')
    return null
  if (liveCheck.clearedPastDue) {
    await refreshOrgPlanStatusNow(c, org.id, customerId)
    await backgroundTask(c, Promise.all([
      purgePlanCacheForOrg(c, org.id),
      purgeOnPremCacheForOrg(c, org.id),
    ]))
  }
  return {
    response: c.json(BRES),
    canRecoverDunning: needsRecoveryValidation && liveCheck.state === 'eligible',
  }
}

// A paid subscription invoice is what grants paid access to a subscription that
// was waiting for its payment (ACH debit settled, checkout paid late).
async function invoicePaid(
  c: Context<MiddlewareKeyVariablesStripe>,
  org: Org,
  stripeEvent: Stripe.Event,
  stripeData: StripeData,
  customer: StripeInfoRow,
): Promise<InvoicePaidOutcome> {
  const subscriptionId = stripeData.data.subscription_id
  // Credit purchases and other one-off invoices say nothing about the plan.
  if (stripeData.data.status !== 'succeeded' || !subscriptionId)
    return { response: c.json(BRES), canRecoverDunning: false }

  const eventOccurredAtIso = new Date(stripeEvent.created * 1000).toISOString()
  const paidInvoice = getPaidInvoiceObject(stripeEvent)

  // Renewals of a paid subscription: validate live state and skip the row lock unless live status is failed.
  // A bank-transfer plan change kept the previous plan until this invoice was paid.
  const renewalOutcome = await handlePaidSubscriptionRenewal(c, org, stripeEvent, customer, {
    paidInvoice,
    customerId: stripeData.data.customer_id,
    subscriptionId,
    eventOccurredAtIso,
  })
  if (renewalOutcome)
    return renewalOutcome

  let invoicePlanPriceIds: string[] | undefined
  let invoiceExtraMau: number | undefined
  if (paidInvoice && invoiceRecordsSelfServeBankTransfer(paidInvoice)) {
    const resolved = await resolvePaidBankTransferInvoicePlan(c, org, paidInvoice, subscriptionId)
    if (!resolved.matched)
      return { response: c.json(BRES), canRecoverDunning: false }
    invoicePlanPriceIds = resolved.invoicePlanPriceIds
    invoiceExtraMau = resolved.invoiceExtraMau
  }
  const { status, firstPaidAt, clearedPastDue } = await persistInvoicePayment(c, stripeData.data.customer_id, subscriptionId, eventOccurredAtIso, invoicePlanPriceIds, invoiceExtraMau)
  if (status === 'missing')
    return { response: quickError(404, 'succeeded_customer_id_not_found', 'succeeded: customer_id not found', { stripeData }), canRecoverDunning: false }
  if (status === 'skipped') {
    cloudlog({ requestId: c.get('requestId'), message: 'Paid invoice does not change the stored subscription', orgId: org.id, subscriptionId, storedSubscriptionId: customer.subscription_id, storedStatus: customer.status })
    return { response: c.json(BRES), canRecoverDunning: false }
  }
  if (status === 'already_succeeded') {
    if (clearedPastDue) {
      await refreshOrgPlanStatusNow(c, org.id, stripeData.data.customer_id)
      await backgroundTask(c, Promise.all([
        purgePlanCacheForOrg(c, org.id),
        purgeOnPremCacheForOrg(c, org.id),
      ]))
    }
    return { response: c.json(BRES), canRecoverDunning: true }
  }

  // Sync can zero extra MAU while the first invoice is unpaid. Restore it once that invoice is paid.
  let bankTransferResult: { eligible: boolean, refreshedPlanStatus: boolean } | null = null
  try {
    bankTransferResult = paidInvoice
      ? await applyBankTransferPlanAfterPayment(c, org, customer, subscriptionId, eventOccurredAtIso, paidInvoice)
      : null
  }
  finally {
    if (!bankTransferResult?.refreshedPlanStatus)
      await refreshOrgPlanStatusNow(c, org.id, stripeData.data.customer_id)
  }

  cloudlog({ requestId: c.get('requestId'), message: 'Paid subscription invoice granted paid access', orgId: org.id, subscriptionId })
  const plans = await getBillingPlans(c)
  const plan = plans.find(candidate => candidate.stripe_id === customer.product_id || candidate.stripe_id_us === customer.product_id)
  if (firstPaidAt) {
    // Scheduled first, before any step that can fail the webhook (see createdOrUpdated).
    await scheduleOpenAIFirstPayment(c, org, firstPaidAt, plan?.name || customer.price_id)
  }
  await syncBillingBentoTagsFromStoredStripeInfo(c, org, stripeData.data.customer_id)
  await backgroundTask(c, Promise.all([
    purgePlanCacheForOrg(c, org.id),
    purgeOnPremCacheForOrg(c, org.id),
  ]))
  return { response: c.json(BRES), canRecoverDunning: true }
}

const NON_CARD_INVOICE_PAYMENT_METHOD_TYPES = new Set([
  'customer_balance',
  'ach_credit_transfer',
])

type PaidInvoiceRecoveryShape = Pick<
  Stripe.Invoice,
  'amount_paid' | 'amount_paid_off_stripe' | 'metadata' | 'parent' | 'payment_settings' | 'payments' | 'total'
>

function invoiceSettledWithoutCardCharge(invoice: PaidInvoiceRecoveryShape) {
  // If Stripe recorded a paid charge or PaymentIntent on the invoice, charge.succeeded is the canonical exit.
  const hasPaidStripeCharge = invoice.payments?.data?.some(
    payment => payment.status === 'paid' && (payment.payment?.type === 'charge' || payment.payment?.type === 'payment_intent'),
  )
  if (hasPaidStripeCharge)
    return false
  if ((invoice.amount_paid_off_stripe ?? 0) > 0)
    return true
  // Settled by customer credit balance or credit note rather than a card charge.
  if ((invoice.total ?? 0) > 0 && invoice.amount_paid === 0)
    return true
  // Capgo self-serve yearly bank transfer invoices allow customer_balance only.
  if (invoiceRecordsSelfServeBankTransfer(invoice))
    return true
  // Explicitly restricted to non-card transfer methods (not card-eligible send_invoice pages).
  const methodTypes = invoice.payment_settings?.payment_method_types ?? []
  return methodTypes.length > 0 && methodTypes.every(type => NON_CARD_INVOICE_PAYMENT_METHOD_TYPES.has(type))
}

function shouldEmitDunningRecoveryForPaidInvoice(
  stripeEvent: Stripe.Event,
  canRecoverDunning: boolean,
) {
  // Emit non-card recovery only on invoice.paid (never invoice.payment_succeeded) so
  // paired webhooks cannot duplicate recovery or depend on mutable dunning markers across retries.
  // Live subscription ownership was already validated by invoicePaid() (via validateAndClearPastDueOnPaidInvoice
  // or the row-locked persistInvoicePayment check), so do not re-check the cached Hyperdrive customer snapshot.
  if (!canRecoverDunning || stripeEvent.type !== 'invoice.paid')
    return false
  const invoice = stripeEvent.data.object
  if (invoice.status !== 'paid' || !isSubscriptionInvoice(invoice))
    return false
  // Card-paid invoices exit dunning once through the canonical charge.succeeded handler.
  return invoiceSettledWithoutCardCharge(invoice)
}

async function emitDunningRecovery(
  c: Context<MiddlewareKeyVariablesStripe>,
  org: Org,
  customerId: string,
  invoiceCustomerEmail?: string | null,
) {
  if (!isBentoConfigured(c))
    return
  const liveDunningEmails = await readLiveDunningEmailsForRecovery(c, customerId)
  const extraEmails = [
    ...liveDunningEmails,
    invoiceCustomerEmail,
  ]
  const sentEmails = await trackBillingBentoEvent(
    c,
    org,
    customerId,
    BENTO_CHARGE_SUCCEEDED_EVENT,
    {},
    extraEmails,
  )
  await clearDunningEmails(c, customerId, sentEmails)
}

async function handleInvoiceStripeEvent(
  c: Context<MiddlewareKeyVariablesStripe>,
  org: Org,
  stripeEvent: Stripe.Event,
  stripeData: StripeData,
  customer: StripeInfoRow,
) {
  if (await handleAutoTopUpInvoicePaid(c, stripeEvent, org.id)) {
    await refreshPlanStatusAfterCreditGrant(c, org.id)
    return c.json(BRES)
  }
  await recoverOpenAIFirstPaymentFromInvoice(c, org, stripeEvent, customer)
  if (stripeEvent.type === 'invoice.paid' || stripeEvent.type === 'invoice.payment_succeeded') {
    const { response, canRecoverDunning } = await invoicePaid(c, org, stripeEvent, stripeData, customer)
    // Commit paid access first. An outbox failure still retries the email via Stripe.
    await queueInvoiceEmail(c, org.id, getWebhookBillingAccount(c), stripeEvent)
    if (response.status < 400 && shouldEmitDunningRecoveryForPaidInvoice(stripeEvent, canRecoverDunning)) {
      await emitDunningRecovery(c, org, stripeData.data.customer_id, stripeEvent.data.object.customer_email)
    }
    return response
  }
  if (stripeEvent.type === 'invoice.upcoming')
    return invoiceUpcoming(c, org, stripeEvent, stripeData)
  if (stripeEvent.type === 'invoice.created' || stripeEvent.type === 'invoice.updated')
    return invoiceCreatedOrUpdated(c, stripeEvent)
  if (stripeEvent.type === 'invoice.payment_action_required')
    return invoicePaymentActionRequired(c, org, stripeEvent, stripeData.data.customer_id)
  return null
}

const CHARGE_CACHE_PURGE_TIMEOUT_MS = 10_000

async function handleChargeSucceededStripeEvent(
  c: Context<MiddlewareKeyVariablesStripe>,
  org: Org,
  stripeData: StripeData,
  invoiceCustomerEmail?: string | null,
) {
  // The org just paid: do not wait for the stripe_info trigger to reach every cache.
  // allSettled: one failing purge must not settle the task while siblings still run.
  // Bound the Cloudflare purge requests (and their response bodies): with background functions
  // disabled this await runs inline and must not hold dunning recovery or the webhook response.
  const purgeSignal = AbortSignal.timeout(CHARGE_CACHE_PURGE_TIMEOUT_MS)
  const purgeTasks = [
    { name: 'plan', promise: purgePlanCacheForOrg(c, org.id, purgeSignal) },
    { name: 'on-prem', promise: purgeOnPremCacheForOrg(c, org.id, purgeSignal) },
    { name: 'plugin', promise: purgeOrgPluginCaches(c, org.id, purgeSignal, CHARGE_CACHE_PURGE_TIMEOUT_MS) },
  ] as const
  await backgroundTask(c, Promise.allSettled(purgeTasks.map(task => task.promise)).then((results) => {
    for (const [index, result] of results.entries()) {
      const purge = purgeTasks[index]?.name
      if (result.status === 'rejected') {
        cloudlogErr({
          requestId: c.get('requestId'),
          message: 'Org cache purge failed after charge.succeeded',
          orgId: org.id,
          purge,
          error: serializeError(result.reason),
        })
      }
      else if (result.value === false) {
        cloudlogErr({
          requestId: c.get('requestId'),
          message: 'Org cache purge incomplete after charge.succeeded',
          orgId: org.id,
          purge,
          aborted: purgeSignal.aborted,
        })
      }
    }
  }))
  // Canonical dunning exit. Do not also emit this from subscription.updated:
  // Stripe sends both, and a plan change is not proof of payment recovery.
  await emitDunningRecovery(c, org, stripeData.data.customer_id, invoiceCustomerEmail)
  return c.json(BRES)
}

async function handleActiveSubscriptionUpdate(
  c: Context<MiddlewareKeyVariablesStripe>,
  stripeEvent: Stripe.Event,
  stripeData: StripeData,
  org: Org,
  customer: StripeInfoRow,
  payment: SubscriptionPaymentState,
) {
  const originalStatus = stripeData.data.status
  const eventOccurredAtIso = new Date(stripeEvent.created * 1000).toISOString()
  if (originalStatus)
    stripeData.data.status = resolveActiveSubscriptionStatus(originalStatus, customer, stripeData.data.subscription_id, payment)
  // The Stripe subscription already has the new price. Keep the stored plan until the invoice is paid.
  if (payment === 'bank_transfer_due') {
    stripeData.data.product_id = customer.product_id
    stripeData.data.price_id = customer.price_id ?? undefined
    stripeData.data.extra_mau = customer.extra_mau ?? 0
    if (customer.subscription_anchor_start)
      stripeData.data.subscription_anchor_start = customer.subscription_anchor_start
    if (customer.subscription_anchor_end)
      stripeData.data.subscription_anchor_end = customer.subscription_anchor_end
  }
  const createdOrUpdatedResponse = await createdOrUpdated(c, stripeData, org, customer, eventOccurredAtIso, originalStatus)
  if (createdOrUpdatedResponse)
    return createdOrUpdatedResponse
  return null
}

type BackupRecovery = 'recovered' | 'invoice_closed' | 'backup_attempt_failed' | 'not_recovered'

/** Stable idempotency anchor for backup charges (latest charge when present, else the PaymentIntent id). */
export function getBackupRecoveryChargeId(stripeEvent: Stripe.Event): string {
  if (stripeEvent.type === 'charge.failed')
    return stripeEvent.data.object.id
  if (stripeEvent.type === 'payment_intent.payment_failed') {
    const failedPaymentIntent = stripeEvent.data.object
    const latestCharge = failedPaymentIntent.latest_charge
    return (typeof latestCharge === 'string' ? latestCharge : latestCharge?.id)
      ?? failedPaymentIntent.id
      ?? 'unknown'
  }
  return 'unknown'
}

// Share the invoice lookup with the receipt check and backup-card recovery.
const paymentIntentCharges = new WeakMap<Stripe.PaymentIntent, Pick<Stripe.Charge, 'payment_intent'>>()
function paymentIntentCharge(intent: Stripe.PaymentIntent) {
  let charge = paymentIntentCharges.get(intent)
  if (!charge) {
    charge = { payment_intent: intent.id }
    paymentIntentCharges.set(intent, charge)
  }
  return charge
}

async function findInvoiceForFailedPayment(
  stripe: ReturnType<typeof getStripe>,
  stripeEvent: Stripe.Event,
  chargeLookup?: Pick<Stripe.Charge, 'payment_intent'>,
) {
  if (stripeEvent.type === 'charge.failed')
    return await findInvoiceForCharge(stripe, stripeEvent.data.object)
  if (stripeEvent.type === 'payment_intent.payment_failed')
    return await findInvoiceForCharge(stripe, chargeLookup ?? paymentIntentCharge(stripeEvent.data.object))
  return null
}

function getFailedPaymentMethodId(stripeEvent: Stripe.Event): string | null {
  if (stripeEvent.type === 'charge.failed')
    return typeof stripeEvent.data.object.payment_method === 'string' ? stripeEvent.data.object.payment_method : null
  if (stripeEvent.type === 'payment_intent.payment_failed')
    return typeof stripeEvent.data.object.payment_method === 'string' ? stripeEvent.data.object.payment_method : null
  return null
}

// Stripe only retries the default card; charge the backup before the org is marked failed.
// Stripe errors propagate so the webhook is retried; the backup charge is idempotent per failed charge.
async function chargeBackupCard(
  c: Context<MiddlewareKeyVariablesStripe>,
  stripeEvent: Stripe.Event,
  customerId: string,
  opts?: { chargeLookup?: Pick<Stripe.Charge, 'payment_intent'> },
): Promise<BackupRecovery> {
  const stripe = getStripe(c, getWebhookBillingAccount(c))
  // Retry the invoice this charge was for, not whichever invoice is newest.
  const invoice = await findInvoiceForFailedPayment(stripe, stripeEvent, opts?.chargeLookup)
  if (!invoice?.id || !isSubscriptionInvoice(invoice))
    return 'not_recovered'
  // Already settled (for example Pay now charged the backup first): nothing failed anymore.
  if (invoice.status === 'paid')
    return 'recovered'
  // Voided or uncollectible invoices cannot be paid; do not re-enroll dunning on delayed webhooks.
  if (invoice.status === 'void' || invoice.status === 'uncollectible')
    return 'invoice_closed'
  if (invoice.status !== 'open')
    return 'not_recovered'
  const result = await payInvoiceWithBackupCard(c, stripe, customerId, invoice.id, {
    chargeId: getBackupRecoveryChargeId(stripeEvent),
    paymentMethodId: getFailedPaymentMethodId(stripeEvent),
  })
  if (result === 'paid')
    return 'recovered'
  // The default card's failure already sent dunning; the backup's own failure must not send it twice.
  return result === 'failed_card_is_backup' ? 'backup_attempt_failed' : 'not_recovered'
}

async function handleFailedSubscriptionPayment(
  c: Context<MiddlewareKeyVariablesStripe>,
  stripeEvent: Stripe.Event,
  stripeData: StripeData,
  org: Org,
) {
  const paymentIntentLookup = stripeEvent.type === 'payment_intent.payment_failed'
    ? paymentIntentCharge(stripeEvent.data.object)
    : undefined
  if (paymentIntentLookup) {
    const stripe = getStripe(c, getWebhookBillingAccount(c))
    const invoice = await findInvoiceForCharge(stripe, paymentIntentLookup)
    if (!invoice || !isSubscriptionInvoice(invoice))
      return null
  }
  const recovery = await chargeBackupCard(c, stripeEvent, stripeData.data.customer_id, paymentIntentLookup ? { chargeLookup: paymentIntentLookup } : undefined)
  if (recovery !== 'not_recovered') {
    // recovered: charge.succeeded keeps the plan active. backup_attempt_failed: dunning already ran.
    cloudlog({ requestId: c.get('requestId'), message: 'Skipping failed payment handling', recovery, orgId: org.id })
    return null
  }
  // Keep billing state visible in the console even if email delivery must retry.
  await updateStripeInfo(c, stripeData)
  // Usage credits cover overages, not an unpaid subscription invoice.
  const openInvoice = await getLatestOpenSubscriptionInvoice(c, stripeData.data.customer_id, getWebhookBillingAccount(c))
  await trackBillingBentoEvent(c, org, stripeData.data.customer_id, BENTO_FAILED_PAYMENT_EVENT, buildDunningInvoiceBentoData(openInvoice))
  return null
}

function handleSubscriptionMissingPriceData(
  c: Context<MiddlewareKeyVariablesStripe>,
  stripeData: StripeData,
) {
  cloudlog({ requestId: c.get('requestId'), message: 'Subscription webhook missing price_id or product_id', stripeData, subscriptionId: stripeData.data.subscription_id })
  return null
}

/**
 * A canceled subscription keeps paid access to period end only when it was
 * paid and the customer (or Capgo) canceled it. Stripe's terminal failure
 * statuses (unpaid, incomplete_expired) end access right away.
 */
function isCancellationGraceEligible(
  stripeEvent: Pick<Stripe.Event, 'type' | 'data'>,
  customer: Pick<StripeInfoRow, 'status'> | null | undefined,
) {
  if (customer?.status !== 'succeeded')
    return false
  if (!stripeEvent.type.startsWith('customer.subscription.'))
    return false
  const subscription = stripeEvent.data.object as Stripe.Subscription
  if (subscription.status !== 'canceled')
    return false
  // Stripe canceled it after the payment failed or was disputed: no paid time left.
  const reason = subscription.cancellation_details?.reason
  return reason !== 'payment_failed' && reason !== 'payment_disputed'
}

async function handleCanceledSubscriptionStripeEvent(
  c: Context<MiddlewareKeyVariablesStripe>,
  stripeEvent: Stripe.Event,
  stripeData: StripeData,
  org: Org,
  customer: StripeInfoRow,
) {
  const eventOccurredAtIso = new Date(stripeEvent.created * 1000).toISOString()
  if (isStaleStripeEvent(customer, eventOccurredAtIso)) {
    cloudlog({
      requestId: c.get('requestId'),
      message: 'Skipping stale Stripe cancellation event',
      customerId: stripeData.data.customer_id,
      eventOccurredAtIso,
      currentStripeInfoLastStripeEventAt: customer?.last_stripe_event_at,
      subscriptionId: stripeData.data.subscription_id,
    })
    return c.json(BRES)
  }

  if (customer.subscription_id !== stripeData.data.subscription_id) {
    cloudlog({ requestId: c.get('requestId'), message: 'Ignoring canceled/deleted webhook for subscription not in database', subscriptionInDb: customer?.subscription_id, webhookSubscription: stripeData.data.subscription_id })
    return null
  }

  if (stripeEvent.type === 'customer.subscription.deleted' || stripeEvent.type === 'customer.subscription.updated') {
    const subscription = stripeEvent.data.object
    const gracePeriodEligible = isCancellationGraceEligible(stripeEvent, customer)
    const previouslyPaid = customer.status === 'succeeded' && customer.subscription_id === subscription.id
    const bankTransfer = isSelfServeBankTransfer(subscription.metadata)
    const now = new Date()
    const anchorInFuture = Boolean(
      stripeData.data.subscription_anchor_end
      && new Date(stripeData.data.subscription_anchor_end) > now,
    )
    const stripe = (gracePeriodEligible && anchorInFuture) || (bankTransfer && previouslyPaid)
      ? getStripe(c, getWebhookBillingAccount(c))
      : null
    const invoice = stripe ? await latestSubscriptionInvoice(stripe, subscription) : null
    const invoicePaid = invoice?.status === 'paid'
    const keepStoredPlan = canceledBankTransferKeepsStoredPlan(bankTransfer, previouslyPaid, invoicePaid)
    if (keepStoredPlan) {
      stripeData.data.product_id = customer.product_id
      stripeData.data.price_id = customer.price_id ?? undefined
      stripeData.data.extra_mau = customer.extra_mau ?? 0
    }

    // Only the stored bank-transfer plan can retain access without a paid invoice.
    // Reuse the resolved invoice for trial plans so an ID never causes a second read.
    const neverPaidTrialPlan = stripe && isTrialPlanSubscription(subscription)
      && await isTrialPlanFirstInvoiceUnpaid(stripe, { ...subscription, latest_invoice: invoice })
    const paidThrough = keepStoredPlan ? customer.subscription_anchor_end : stripeData.data.subscription_anchor_end
    const hasPaidPeriod = (invoicePaid || keepStoredPlan) && !neverPaidTrialPlan
    if (gracePeriodEligible && hasPaidPeriod && paidThrough && new Date(paidThrough) > now)
      stripeData.data.status = 'succeeded'

    // Only a paid live cycle can replace the stored anchors.
    if (keepStoredPlan || stripeData.data.status !== 'succeeded') {
      delete stripeData.data.subscription_anchor_start
      delete stripeData.data.subscription_anchor_end
    }
  }
  const updateData = toStripeInfoUpdate(stripeData.data)
  const revenuePlans = await getRevenuePlans(c)
  const revenueMovement = classifyRevenueMovement(
    customer,
    { ...updateData, is_good_plan: updateData.is_good_plan ?? customer.is_good_plan },
    revenuePlans,
  )
  const { status: didPersist } = await persistStripeInfoAndRevenueMovement(
    c,
    stripeData.data.customer_id,
    stripeEvent.id,
    updateData,
    eventOccurredAtIso,
    revenueMovement,
  )
  if (didPersist === 'duplicate') {
    cloudlog({
      requestId: c.get('requestId'),
      message: 'Skipping duplicate Stripe cancellation event',
      customerId: stripeData.data.customer_id,
      eventOccurredAtIso,
      stripeEventId: stripeEvent.id,
      subscriptionId: stripeData.data.subscription_id,
    })
    return c.json(BRES)
  }
  if (didPersist === 'stale') {
    cloudlog({
      requestId: c.get('requestId'),
      message: 'Skipping stale Stripe cancellation event after row lock',
      customerId: stripeData.data.customer_id,
      eventOccurredAtIso,
      subscriptionId: stripeData.data.subscription_id,
    })
    return c.json(BRES)
  }
  if (didPersist === 'missing')
    return quickError(404, 'canceled_customer_id_not_found', `canceled: customer_id not found`, { stripeData })

  await didCancel(c, org, stripeData.data.customer_id)
  return null
}

/**
 * Whether an active subscription event proves the org paid. Stripe marks a
 * subscription `active` while an ACH debit is still processing, so the latest
 * invoice decides. Stripe-managed trials and manually invoiced customers
 * keep access without a payment, as before. A yearly bank transfer started
 * from the plans page waits until that invoice is paid. Only orgs without a
 * confirmed payment hit Stripe: renewals of a paid subscription skip the lookup.
 */
async function getSubscriptionPaymentState(
  c: Context<MiddlewareKeyVariablesStripe>,
  stripeEvent: Stripe.Event,
  stripeData: StripeData,
  customer: StripeInfoRow,
  trialPlanPayment: TrialPlanFirstInvoiceState | null,
): Promise<SubscriptionPaymentState> {
  if (trialPlanPayment === 'first_paid')
    return 'paid'
  if (stripeEvent.type !== 'customer.subscription.created' && stripeEvent.type !== 'customer.subscription.updated')
    return 'unpaid'
  const isPastDue = stripeData.data.status === 'past_due'
  const subscription = stripeEvent.data.object
  const selfServeBankTransfer = isSelfServeBankTransfer(subscription.metadata)
  // Dunning of an org that paid before keeps its grace period.
  // A bank-transfer upgrade must not take that shortcut: past_due would store the unpaid plan.
  if (isPastDue && (customer.paid_at || customer.status === 'succeeded') && !selfServeBankTransfer)
    return 'unpaid'
  // A reused bank-transfer subscription can already be paid. Do not treat that as
  // proof the new plan's invoice is paid.
  if (!isPastDue && isPaidSubscriptionUpdate(customer, stripeData.data.subscription_id) && !selfServeBankTransfer)
    return 'paid'
  if (!isPastDue && invoicedSubscriptionGrantsAccessBeforePayment(subscription))
    return 'paid'
  const invoiceId = typeof subscription.latest_invoice === 'string' ? subscription.latest_invoice : subscription.latest_invoice?.id
  if (!invoiceId)
    return 'unpaid'
  // The event snapshot can predate the payment: read the live invoice.
  // Stripe errors fail the webhook so it is retried.
  const stripe = getStripe(c, getWebhookBillingAccount(c))
  const invoice = await stripe.invoices.retrieve(invoiceId)
  const paymentIntent = invoice.status === 'open' && invoice.id
    ? await getSubscriptionInvoicePaymentIntent(stripe, invoice.id)
    : null
  let allowVoidRecovery = false
  if (
    invoice.status === 'void'
    && invoice.billing_reason !== 'subscription_create'
    && !selfServeBankTransfer
    && (Boolean(customer.paid_at) || isPaidSubscriptionUpdate(customer, stripeData.data.subscription_id))
  ) {
    // Only recover from a void invoice when it is still the live subscription's latest_invoice
    // (not a stale/replaced invoice from an earlier webhook) and the live subscription is active.
    const liveSubscription = await stripe.subscriptions.retrieve(subscription.id)
    const liveLatestInvoiceId = typeof liveSubscription.latest_invoice === 'string'
      ? liveSubscription.latest_invoice
      : liveSubscription.latest_invoice?.id
    allowVoidRecovery = liveSubscription.status === 'active' && liveLatestInvoiceId === invoice.id
  }
  const state = subscriptionInvoicePaymentStateFromInvoice(invoice, paymentIntent?.status ?? null, { allowVoidRecovery })
  return bankTransferPaymentState(
    selfServeBankTransfer,
    state,
    isPaidSubscriptionUpdate(customer, stripeData.data.subscription_id),
  )
}

// The trial plan subscription only converts the org once its first invoice is paid.
async function getTrialPlanPaymentState(c: Context<MiddlewareKeyVariablesStripe>, stripeEvent: Stripe.Event): Promise<TrialPlanFirstInvoiceState | null> {
  if (stripeEvent.type !== 'customer.subscription.created' && stripeEvent.type !== 'customer.subscription.updated')
    return null
  const subscription = stripeEvent.data.object
  if (!isTrialPlanSubscription(subscription))
    return null
  return await settleTrialPlanFirstInvoice(c, getStripe(c, getWebhookBillingAccount(c)), subscription, getWebhookBillingAccount(c))
}

// Keep the live subscription visible to Billing (pay now, cancel) without converting the org.
// Same row-locked, ordered write as other subscription events, so an older unpaid event
// cannot overwrite a newer paid state.
async function persistUnpaidTrialPlanSubscription(c: Context<MiddlewareKeyVariablesStripe>, stripeEvent: Stripe.Event, stripeData: StripeData) {
  cloudlog({ requestId: c.get('requestId'), message: 'Trial plan subscription waits for its first payment', subscriptionId: stripeData.data.subscription_id })
  stripeData.data.status = 'failed'
  const { status: persisted } = await persistStripeInfoAndRevenueMovement(
    c,
    stripeData.data.customer_id,
    stripeEvent.id,
    toStripeInfoUpdate(stripeData.data),
    new Date(stripeEvent.created * 1000).toISOString(),
    ZERO_REVENUE_MOVEMENT,
  )
  if (persisted === 'missing')
    return quickError(404, 'customer_id_not_found', 'customer_id not found', { stripeData })
  return c.json(BRES)
}

async function handleSubscriptionStripeEvent(
  c: Context<MiddlewareKeyVariablesStripe>,
  stripeEvent: Stripe.Event,
  stripeData: StripeData,
  org: Org,
  customer: StripeInfoRow,
) {
  if (isSubscriptionUpdateStatus(stripeData.data.status) && stripeData.data.price_id && stripeData.data.product_id) {
    // An obsolete event must not reach the trial plan settlement, which can charge a card.
    if (isStaleStripeEvent(customer, new Date(stripeEvent.created * 1000).toISOString())) {
      cloudlog({ requestId: c.get('requestId'), message: 'Skipping stale Stripe subscription event', subscriptionId: stripeData.data.subscription_id })
      return c.json(BRES)
    }
    const trialPlanPayment = await getTrialPlanPaymentState(c, stripeEvent)
    // A first payment recovered after a decline arrives as an update: record it as the
    // conversion (paid_at, new business, subscribe event) the deferred create skipped.
    // Renewals (including a failed one reported as past_due) keep the normal flow.
    if (trialPlanPayment === 'first_paid' && customer.status !== 'succeeded' && stripeData.data.status !== 'past_due')
      stripeData.data.status = 'created'
    if (trialPlanPayment === 'orphan')
      return c.json(BRES)
    if (trialPlanPayment === 'unpaid')
      return persistUnpaidTrialPlanSubscription(c, stripeEvent, stripeData)
    const payment = await getSubscriptionPaymentState(c, stripeEvent, stripeData, customer, trialPlanPayment)
    const response = await handleActiveSubscriptionUpdate(c, stripeEvent, stripeData, org, customer, payment)
    if (response)
      return response
  }
  else if (stripeData.data.status === 'failed') {
    await handleFailedSubscriptionPayment(c, stripeEvent, stripeData, org)
  }
  else if (isSubscriptionUpdateStatus(stripeData.data.status) && (!stripeData.data.price_id || !stripeData.data.product_id)) {
    handleSubscriptionMissingPriceData(c, stripeData)
  }
  else if (['canceled', 'deleted'].includes(stripeData.data.status ?? '')) {
    const response = await handleCanceledSubscriptionStripeEvent(c, stripeEvent, stripeData, org, customer)
    if (response)
      return response
  }
  return null
}

// A payment event can arrive before subscription.created. Check its invoice
// before charging a backup card, sending dunning or updating billing state.
async function trialEventSubscription(stripe: Stripe, event: Stripe.Event) {
  if (event.type === 'customer.subscription.created' || event.type === 'customer.subscription.updated' || event.type === 'customer.subscription.deleted')
    return event.data.object
  let invoice: Stripe.Invoice | null = null
  if (event.data.object.object === 'invoice')
    invoice = event.data.object
  else if (event.type === 'charge.failed' || event.type === 'charge.succeeded')
    invoice = await findInvoiceForCharge(stripe, event.data.object)
  else if (event.type === 'payment_intent.payment_failed')
    invoice = await findInvoiceForCharge(stripe, paymentIntentCharge(event.data.object))
  if (!invoice)
    return null
  const subscriptionId = getInvoiceSubscriptionId(invoice)
  if (!subscriptionId)
    return null
  // Finalized invoices snapshot subscription metadata. Draft invoices may not.
  const details = invoice.parent?.subscription_details
  if (details?.metadata && typeof invoice.customer === 'string')
    return { metadata: details.metadata, customer: invoice.customer }
  return stripe.subscriptions.retrieve(subscriptionId)
}

async function handleOrphanTrialEvent(c: Context<MiddlewareKeyVariablesStripe>, event: Stripe.Event) {
  const stripe = getStripe(c, getWebhookBillingAccount(c))
  const subscription = await trialEventSubscription(stripe, event)
  if (subscription && await reconcileOrphanTrial(c, stripe, subscription, getWebhookBillingAccount(c)))
    return c.json(BRES)
  return null
}

function shouldEnforceRegionalPriceForEvent(
  stripeEvent: Stripe.Event,
  currentStripeInfo: Pick<StripeInfoRow, 'status' | 'subscription_id'> | null | undefined,
): stripeEvent is Stripe.CustomerSubscriptionCreatedEvent | Stripe.CustomerSubscriptionUpdatedEvent {
  if (stripeEvent.type !== 'customer.subscription.created' && stripeEvent.type !== 'customer.subscription.updated')
    return false
  const subscription = stripeEvent.data.object
  if (hasRegionalPriceBeenValidated(subscription))
    return false
  const establishedPaidOnThisSub = currentStripeInfo?.subscription_id === subscription.id
    && currentStripeInfo.status === 'succeeded'
  if (stripeEvent.type === 'customer.subscription.created')
    return true
  const previous = stripeEvent.data.previous_attributes
  const isDeferredScheduleRelease = Boolean(previous?.schedule) && !subscription.schedule && isTrialPlanSubscription(subscription)
  const isDeferredIncomplete = previous?.status === 'incomplete' || previous?.status === 'incomplete_expired'
  // Deferred one-time check when a trial-plan schedule releases or Checkout completes its first payment.
  if (isDeferredScheduleRelease || isDeferredIncomplete)
    return true
  if (establishedPaidOnThisSub)
    return false
  return false
}

async function stripeEventHandler(c: Context<MiddlewareKeyVariablesStripe>) {
  const stripeData = c.get('stripeData')!
  const stripeEvent = c.get('stripeEvent')!

  if (isCustomerProfileEvent(stripeEvent)) {
    return handleCustomerProfileStripeEvent(c, stripeEvent, stripeData)
  }

  if (stripeEvent.type === 'charge.refunded') {
    // Refund history is owned by the admin dashboard. Keep US billing side effects.
    // The US Stripe account also bills other products: only report Capgo customers.
    if (getWebhookBillingAccount(c) === 'us' && stripeData.data.customer_id && await getOrgForCustomerId(c, stripeData.data.customer_id))
      await backgroundTask(c, trackUsChargeRefunded(c, stripeEvent.data.object))
    return c.json(BRES)
  }

  // The signed event and durable trial records can outlive both billing and org rows.
  const orphanResponse = await handleOrphanTrialEvent(c, stripeEvent)
  if (orphanResponse)
    return orphanResponse

  const org = await getOrg(c, stripeData)
  const customer = await loadStripeCustomer(c, stripeData)

  await assertStripeBillingAccount(c, customer)
  if (stripeEvent.type === 'customer.subscription.deleted' && await completeCurrencyTransition(c, {
    customerId: stripeData.data.customer_id,
    currentSubscriptionId: customer.subscription_id,
    billingAccount: getWebhookBillingAccount(c),
    stripe: getStripe(c, getWebhookBillingAccount(c)),
    publishableKey: '',
  }, stripeEvent.data.object))
    return c.json(BRES)

  await ensureCustomerMetadata(c, stripeData.data.customer_id, org.id, org.created_by)
  stripeData.data.customer_country = await syncStripeCustomerCountry(c, stripeData.data.customer_id)

  if (isCheckoutSessionEvent(stripeEvent)) {
    return handleCheckoutSessionCompleted(c, stripeEvent, org, stripeData.data.customer_id)
  }

  if (stripeEvent.type === 'payment_intent.succeeded') {
    return handlePaymentIntentStripeEvent(c, stripeEvent, org)
  }

  const customerSourceResponse = await handleCustomerSourceStripeEvent(c, org, stripeEvent)
  if (customerSourceResponse)
    return customerSourceResponse

  const invoiceResponse = await handleInvoiceStripeEvent(c, org, stripeEvent, stripeData, customer)
  if (invoiceResponse)
    return invoiceResponse

  if (stripeEvent.type === 'charge.succeeded') {
    if (getWebhookBillingAccount(c) === 'us')
      await backgroundTask(c, trackUsChargeSucceeded(c, stripeEvent.data.object))
    const stripe = getStripe(c, getWebhookBillingAccount(c))
    // A credit purchase must not stop reminders for an unpaid subscription.
    if (!await isSubscriptionCharge(stripe, stripeEvent.data.object))
      return c.json(BRES)
    const chargeInvoice = stripeEvent.data.object.payment_intent
      ? await findInvoiceForCharge(stripe, stripeEvent.data.object)
      : null
    return handleChargeSucceededStripeEvent(c, org, stripeData, chargeInvoice?.customer_email)
  }

  if (stripeEvent.type === 'charge.failed' && !await isSubscriptionCharge(getStripe(c, getWebhookBillingAccount(c)), stripeEvent.data.object)) {
    // A failed credit top-up or one-off purchase must not mark the plan as failed.
    cloudlog({ requestId: c.get('requestId'), message: 'Ignoring failed non-subscription charge', orgId: org.id, chargeId: stripeEvent.data.object.id })
    return c.json(BRES)
  }

  // Fails the webhook on error so Stripe retries: a leftover schedule would bill the customer twice.
  // Checkout subscriptions can start incomplete, so also check when one becomes active.
  if (stripeEvent.type === 'customer.subscription.created'
    || (stripeEvent.type === 'customer.subscription.updated' && stripeEvent.data.previous_attributes?.status)) {
    await cancelTrialPlanScheduleForSubscription(c, getStripe(c, getWebhookBillingAccount(c)), stripeEvent.data.object)
  }

  // Enforce regional pricing once on newly created subscriptions, including deferred activations
  // (incomplete Checkout subscriptions and schedule-managed trial plans). Existing paid subscriptions
  // are grandfathered at their sold tier and must never be re-priced by update webhooks.
  const stripe = getStripe(c, getWebhookBillingAccount(c))
  if (stripeEvent.type === 'customer.subscription.created' || stripeEvent.type === 'customer.subscription.updated') {
    const subscription = stripeEvent.data.object
    if (shouldEnforceRegionalPriceForEvent(stripeEvent, customer)) {
      await enforceRegionalPrice(c, stripe, getWebhookBillingAccount(c), subscription)
    }
    else {
      await maybeMarkGrandfatheredRegionalPrice(stripe, subscription, customer)
    }
  }

  const subscriptionResponse = await handleSubscriptionStripeEvent(c, stripeEvent, stripeData, org, customer)
  if (subscriptionResponse)
    return subscriptionResponse

  return cancelingOrFinished(c, stripeEvent, stripeData.data, customer)
}

export const stripeEventTestUtils = {
  handleOrphanTrialEvent,
  shouldEnforceRegionalPriceForEvent,
  getSubscriptionPaymentState,
  BENTO_CHARGE_SUCCEEDED_EVENT,
  BENTO_FAILED_PAYMENT_EVENT,
  BENTO_PAYMENT_ACTION_REQUIRED_EVENT,
  BENTO_DUNNING_EVENT_AUDIENCE,
  BENTO_TAG_AUDIENCE,
  TRANSFER_INVOICE_FOOTER,
  TRANSFER_INVOICE_FOOTER_MAX_LENGTH,
  buildBillingBentoTagUpdates,
  buildDunningInvoiceBentoData,
  getConsoleBillingUrl,
  uniqueBillingEmails,
  buildSubscriptionEventMetadata,
  buildSubscriptionSubscribeBentoPayload,
  classifyRevenueMovement,
  shouldRecordProcessedStripeEvent,
  shouldSendSubscriptionSubscribeTrackingAfterPersist,
  persistStripeInfoAndRevenueMovement,
  releaseProcessedStripeEventLedger,
  getEventDateId,
  getPaidAtUpdate,
  resolveFirstPaidAt,
  resolveActiveSubscriptionStatus,
  decideInvoicePayment,
  isCancellationGraceEligible,
  handleCanceledSubscriptionStripeEvent,
  getPlanChangeTrackingEventName,
  getChurnReason,
  getSubscriptionMrr,
  getSubscriptionTrackingState,
  isStaleStripeEvent,
  shouldRecomputePlanStatusAfterStripeSubscriptionChange,
  shouldRefreshPlanStatusAfterStripeSubscriptionChange,
  refreshPlanStatusAfterStripeSubscriptionChange,
  recomputeOrgPlanStatusAfterStripePlanChange,
  createdOrUpdated,
  isCustomerProfileEvent,
  didStripeCustomerEmailChange,
  shouldReplaceOrgManagementEmail,
  shouldTrackOrganizationUpgrade,
  isTransferInvoice,
  invoicedSubscriptionGrantsAccessBeforePayment,
  shouldStampTransferInvoiceFooter,
  buildTransferInvoiceFooter,
  getTransferInvoiceFooterUpdate,
  getBackupRecoveryChargeId,
  invoiceSettledWithoutCardCharge,
  shouldEmitDunningRecoveryForPaidInvoice,
}
