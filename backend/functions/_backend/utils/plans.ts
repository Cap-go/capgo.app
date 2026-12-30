import type { Context } from 'hono'
import type { SubscriptionSyncOutcome } from './stripe.ts'
import type { AdminPgExecutor, PlanUsage } from './supabase.ts'
import type { Database } from './supabase.types.ts'
import { atCyclePace, cycleUsagePaceFactor } from '../../shared/plan-usage-pace.ts'
import {
  applyUsageOverage,
  findBestPlan as findBestPlanQuery,
  getCycleInfoOrg,
  getOrgIsGoodPlan,
  getOrgTerminalTimeUnit as getOrgTerminalTimeUnitQuery,
  getOrgWithCustomerInfo as getOrgWithCustomerInfoQuery,
  queueCronStatOrgForOrg,
  updateStripeInfoExceededFlags,
  updateStripeInfoFinalIsGoodPlan,
  updateStripeInfoPlanStatus,
  updateStripeInfoPlanStatusWithFlags,
  updateStripeInfoTerminalTimeExceeded,
} from './billing_queries.generated.ts'
import { plansNamed } from './billing_rows.ts'
import { checkExpiringPaymentMethodForOrg } from './card_expiry_dunning.ts'
import { maybeAutoTopUpCredits } from './credit_auto_top_up.ts'
import { closeClient, getPgExecutor, getPgClient, withPgTransaction } from './pg.ts'
import { isFreshPgClientRetryError } from './pg_errors.ts'
import { quickError } from './hono.ts'
import { cloudlog, cloudlogErr } from './logging.ts'
import { sendNotifToOrgMembers, sendNotifToOrgMembersOnce } from './org_email_notifications.ts'
import { buildOnboardingIntentBentoEventData, parseOrgOnboardingIntent } from './org_onboarding_intent.ts'
import { servicePrincipal, withRlsContext } from './pg_rls.ts'
import type { plansFull } from './shared_queries/billing.generated.ts'
import { syncSubscriptionData } from './stripe.ts'
import {
  getCurrentPlanNameOrg,
  getOrgExtraMau,
  getPlanUsageAndFitUncached,
  getPlanUsagePercent,
  getTotalStats,
  isGoodPlanOrg,
  isOnboardedOrg,
  isOnboardingNeeded,
} from './supabase.ts'
import { sendEventToTracking } from './tracking.ts'
import { getEnv, isStripeConfigured } from './utils.ts'

type CreditMetric = Database['public']['Enums']['credit_metric_type']
type PlanUsageMetric = Exclude<keyof PlanUsage, 'total_percent'>

const PLAN_USAGE_ALERT_THRESHOLDS = [90, 70, 50] as const
const PLAN_USAGE_ALERT_EVENT_BY_THRESHOLD: Record<(typeof PLAN_USAGE_ALERT_THRESHOLDS)[number], string> = {
  50: 'user:usage_50_percent_of_plan',
  70: 'user:usage_70_percent_of_plan',
  90: 'user:usage_90_percent_of_plan',
}
// Bandwidth is unlimited on every plan: it never drives usage alerts or the total percent.
const PLAN_USAGE_METRICS: Array<{ key: PlanUsageMetric, metric: CreditMetric }> = [
  { key: 'mau_percent', metric: 'mau' },
  { key: 'storage_percent', metric: 'storage' },
  { key: 'build_time_percent', metric: 'build_time' },
]

interface StripeInfoForPlanCheck {
  subscription_id: string | null
  subscription_anchor_start?: string | null
  subscription_anchor_end?: string | null
  status?: Database['public']['Enums']['stripe_status'] | null
  trial_at?: string | null
  created_at?: string | null
  product_id?: string | null
  price_id?: string | null
}

interface OrgWithCustomerInfo {
  customer_id: string | null
  has_usage_credits?: boolean | null
  name?: string | null
  website?: string | null
  stripe_info: StripeInfoForPlanCheck | null
}

interface BillingCycleRange {
  subscription_anchor_start: string
  subscription_anchor_end: string
}

interface CreditApplicationResult {
  overage_amount: number
  credits_required: number
  credits_applied: number
  credits_remaining: number
  overage_covered: number
  overage_unpaid: number
  credit_step_id: number | null
}

interface PlanExceededFlags {
  bandwidth_exceeded: boolean
  build_time_exceeded: boolean
  mau_exceeded: boolean
  storage_exceeded: boolean
  /** null: terminal usage could not be read (no billing cycle or plan), keep the stored value. */
  terminal_time_exceeded: boolean | null
}

interface PlanNotificationResult {
  standaloneTerminalExceeded?: boolean | null
  exceededFlags: PlanExceededFlags | null
  finalIsGoodPlan: boolean
}

interface UserAbovePlanResult {
  exceededFlags: PlanExceededFlags | null
  needsUpgrade: boolean
}

const EXCEEDED_FLAG_BY_METRIC: Record<CreditMetric, keyof PlanExceededFlags> = {
  bandwidth: 'bandwidth_exceeded',
  build_time: 'build_time_exceeded',
  mau: 'mau_exceeded',
  storage: 'storage_exceeded',
  terminal_time: 'terminal_time_exceeded',
}

function createEmptyExceededFlags(): PlanExceededFlags {
  return {
    bandwidth_exceeded: false,
    build_time_exceeded: false,
    mau_exceeded: false,
    storage_exceeded: false,
    terminal_time_exceeded: false,
  }
}

function getHighestPlanUsage(percentUsage: PlanUsage) {
  return PLAN_USAGE_METRICS.reduce((highest, current) => {
    const percent = Number(percentUsage[current.key] ?? 0)
    if (percent > highest.percent) {
      return {
        metric: current.metric,
        percent,
      }
    }
    return highest
  }, {
    metric: 'mau' as CreditMetric,
    percent: 0,
  })
}

function normalizePlanUsage(percentUsage: PlanUsage): PlanUsage {
  const highestUsage = getHighestPlanUsage(percentUsage)
  return {
    ...percentUsage,
    total_percent: highestUsage.percent,
  }
}

function getPlanUsageAlert(percentUsage: PlanUsage) {
  const normalizedUsage = normalizePlanUsage(percentUsage)
  const highestUsage = getHighestPlanUsage(normalizedUsage)
  const threshold = PLAN_USAGE_ALERT_THRESHOLDS.find(value => highestUsage.percent >= value)
  if (!threshold)
    return null

  return {
    eventName: PLAN_USAGE_ALERT_EVENT_BY_THRESHOLD[threshold],
    metric: highestUsage.metric,
    metricPercent: highestUsage.percent,
    percentUsage: normalizedUsage,
    threshold,
  }
}

const DAY_MS = 24 * 60 * 60 * 1000

/**
 * Whole trial days left: a trial runs while its trial_at calendar day (UTC)
 * is after today, like trial_left in get_orgs_v7 and the plan gates.
 */
function trialDaysLeft(trialAt: string | null | undefined, nowMs = Date.now()): number {
  const trialAtMs = trialAt ? Date.parse(trialAt) : Number.NaN
  if (!Number.isFinite(trialAtMs))
    return 0
  return Math.max(Math.floor(trialAtMs / DAY_MS) - Math.floor(nowMs / DAY_MS), 0)
}

/**
 * Trial fields for usage emails, so one template can word limits as trial limits.
 * Strings, not booleans: Bento Liquid compares them as `== 'true'`.
 */
export function getTrialEmailDetails(stripeInfo: { status?: string | null, trial_at?: string | null } | null | undefined, nowMs = Date.now()) {
  const daysLeft = trialDaysLeft(stripeInfo?.trial_at, nowMs)
  if (stripeInfo?.status === 'succeeded' || daysLeft <= 0)
    return { is_trial: 'false', trial_days_left: 0 }
  return { is_trial: 'true', trial_days_left: daysLeft }
}

/**
 * Which limits are actually blocked, for the above-plan email. Each limit only
 * blocks its own action (builds, new-device live updates, uploads), so the
 * email must name the exceeded ones instead of listing all of them.
 * Strings, not booleans: Bento Liquid compares them as `== 'true'`.
 */
export function getExceededEmailDetails(flags: PlanExceededFlags | null | undefined) {
  return {
    mau_exceeded: String(flags?.mau_exceeded === true),
    storage_exceeded: String(flags?.storage_exceeded === true),
    build_time_exceeded: String(flags?.build_time_exceeded === true),
  }
}

function isActivePlanStatus(status: string | null | undefined): boolean {
  return status === 'succeeded'
}

function hasActivePlanEntitlement(org: Pick<OrgWithCustomerInfo, 'stripe_info'>): boolean {
  const stripeInfo = org.stripe_info
  if (!stripeInfo)
    return false

  // Same calendar-day cutoff as the plan gates: a trial ends at 00:00 UTC on its trial_at day.
  if (trialDaysLeft(stripeInfo.trial_at) > 0)
    return true

  if (!isActivePlanStatus(stripeInfo.status))
    return false

  if (!stripeInfo.subscription_anchor_end)
    return true

  const subscriptionEnd = Date.parse(stripeInfo.subscription_anchor_end)
  if (!Number.isFinite(subscriptionEnd))
    return true

  return subscriptionEnd > Date.now()
}

function isCreditOnlyBillingOrg(org: Pick<OrgWithCustomerInfo, 'has_usage_credits' | 'stripe_info'>): boolean {
  return org.has_usage_credits === true && !hasActivePlanEntitlement(org)
}

/**
 * Whether the trial ended inside this billing cycle. The cycle's usage counts from its start, so
 * it includes usage the trial plan already covered: billing it from zero would charge for that.
 * The trial ends at 00:00 UTC on its trial_at day, the same cutoff as trialDaysLeft.
 */
function trialEndsInCycle(stripeInfo: Pick<StripeInfoForPlanCheck, 'trial_at' | 'created_at'> | null, cycle: BillingCycleRange | null): boolean {
  const trialAt = Date.parse(stripeInfo?.trial_at ?? '')
  if (cycle === null || !Number.isFinite(trialAt))
    return false
  // A zero-length trial (direct offer: trial_at is the creation time) covered no usage.
  const createdAt = Date.parse(stripeInfo?.created_at ?? '')
  const trialStart = Math.max(Date.parse(cycle.subscription_anchor_start), Number.isFinite(createdAt) ? createdAt : Number.NEGATIVE_INFINITY)
  return Math.floor(trialAt / DAY_MS) * DAY_MS > trialStart
}

/** A running trial gets at most one hour of terminal, the same cap as terminal_org_limits. */
const TRIAL_TERMINAL_TIME_SECONDS = 60 * 60

function terminalTimeIncluded(
  org: { stripe_info: Pick<StripeInfoForPlanCheck, 'status' | 'trial_at'> | null },
  plan: Pick<Database['public']['Tables']['plans']['Row'], 'terminal_time_unit'> | null,
  trialCycle = false,
): number {
  const planSeconds = Number(plan?.terminal_time_unit ?? 0)
  const stripeInfo = org.stripe_info
  if (stripeInfo && stripeInfo.status !== 'succeeded' && (trialCycle || trialDaysLeft(stripeInfo.trial_at) > 0))
    return Math.min(planSeconds, TRIAL_TERMINAL_TIME_SECONDS)
  return planSeconds
}

function toPlanRow(row: plansFull.Row): Database['public']['Tables']['plans']['Row'] {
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
  } as unknown as Database['public']['Tables']['plans']['Row']
}

/** Terminal seconds billed to the org in the cycle (ended sessions; see get_org_terminal_time_unit). */
async function getOrgTerminalTimeUnit(c: Context, orgId: string, cycle: BillingCycleRange, pgDb: PgSession): Promise<number> {
  const row = await getOrgTerminalTimeUnitQuery.run(pgDb, {
    orgId,
    cycleStart: cycle.subscription_anchor_start,
    cycleEnd: cycle.subscription_anchor_end,
  })
  const seconds = Number(row.seconds ?? 0)
  if (!Number.isFinite(seconds)) {
    cloudlogErr({ requestId: c.get('requestId'), message: 'getOrgTerminalTimeUnit invalid result', orgId })
    return 0
  }
  return seconds
}

async function loadPlanByName(c: Context, planName: string | null | undefined, pgDb: PgSession): Promise<Database['public']['Tables']['plans']['Row'] | null> {
  try {
    // `name = NULL` matched no plan in the former query; skip the round trip for a missing name.
    const plans = planName == null ? [] : await plansNamed(planName).run(pgDb)
    if (plans.length === 1)
      return toPlanRow(plans[0])
    cloudlogErr({ requestId: c.get('requestId'), message: 'currentPlanError', error: SINGLE_ROW_ERROR })
  }
  catch (currentPlanError) {
    cloudlogErr({ requestId: c.get('requestId'), message: 'currentPlanError', error: currentPlanError })
  }
  return null
}

/**
 * Debits credits for terminal minutes past the plan allowance when userAbovePlan did not run.
 * Plan fit (is_good_plan) only looks at MAU, storage and build time, so an org inside those
 * limits would otherwise use terminal minutes past its plan without paying for them.
 * Returns whether unpaid terminal overage remains (stripe_info.terminal_time_exceeded), or null
 * when the billing cycle or the plan is unknown: the caller then keeps the stored flag instead
 * of clearing it, and nothing is billed against a guessed cycle or a zero allowance.
 */
async function applyTerminalTimeOverage(c: Context, org: Pick<OrgWithCustomerInfo, 'has_usage_credits' | 'stripe_info'>, orgId: string, pgDb: PgSession): Promise<boolean | null> {
  const billingCycle = await getBillingCycleRange(c, orgId, pgDb)
  if (!billingCycle) {
    cloudlogErr({ requestId: c.get('requestId'), message: 'applyTerminalTimeOverage skipped: billing cycle unavailable', orgId })
    return null
  }
  const usage = await getOrgTerminalTimeUnit(c, orgId, billingCycle, pgDb)
  if (usage <= 0)
    return false

  const creditOnlyMode = isCreditOnlyBillingOrg(org)
  // A credit-only org has no allowance, except in the cycle its trial ended in.
  const trialCycle = creditOnlyMode && trialEndsInCycle(org.stripe_info, billingCycle)
  const noAllowance = creditOnlyMode && !trialCycle
  const currentPlan = noAllowance ? null : await loadPlanByName(c, await getCurrentPlanNameOrg(c, orgId, pgDb), pgDb)
  if (!noAllowance && !currentPlan) {
    cloudlogErr({ requestId: c.get('requestId'), message: 'applyTerminalTimeOverage skipped: plan unavailable', orgId })
    return null
  }
  const limit = noAllowance ? 0 : terminalTimeIncluded(org, currentPlan, trialCycle)
  const overage = usage - limit
  if (overage <= 0)
    return false

  const creditResult = await applyCreditsForMetric(c, orgId, 'terminal_time', overage, currentPlan?.id, usage, limit, billingCycle, pgDb)
  return (creditResult?.overage_unpaid ?? overage) > 0
}

// Overage/credit application is keyed by billing_cycle_start/end, so it must
// only ever use the SQL cycle (get_cycle_info_org). Never substitute a guessed
// range here: a different key re-debits credits for the same period.
type PgSession = ReturnType<typeof getPgExecutor>

function isPgSession(pg: AdminPgExecutor): pg is PgSession {
  return 'transaction' in pg && typeof pg.transaction === 'function'
}

const SINGLE_ROW_ERROR = { code: 'PGRST116', message: 'JSON object requested, multiple (or no) rows returned' }

async function getBillingCycleRange(c: Context, orgId: string, pgDb: PgSession): Promise<BillingCycleRange | null> {
  try {
    const rows = await getCycleInfoOrg.run(pgDb, { orgId })
    if (rows.length !== 1) {
      cloudlogErr({ requestId: c.get('requestId'), message: 'getBillingCycleRange error', orgId, error: SINGLE_ROW_ERROR })
      return null
    }
    const data = rows[0]
    if (!data?.subscription_anchor_start || !data?.subscription_anchor_end) {
      cloudlogErr({
        requestId: c.get('requestId'),
        message: 'getBillingCycleRange missing cycle',
        orgId,
        billingCycle: data,
      })
      return null
    }
    return {
      subscription_anchor_start: data.subscription_anchor_start,
      subscription_anchor_end: data.subscription_anchor_end,
    }
  }
  catch (error) {
    cloudlogErr({ requestId: c.get('requestId'), message: 'getBillingCycleRange error', orgId, error })
    return null
  }
}

async function applyCreditsForMetric(
  c: Context,
  orgId: string,
  metric: CreditMetric,
  overageAmount: number,
  planId: string | undefined,
  usage: number,
  limit: number | null | undefined,
  billingCycle: BillingCycleRange,
  pgDb: PgSession,
): Promise<CreditApplicationResult | null> {
  if (overageAmount <= 0)
    return null

  if (!planId) {
    cloudlog({
      requestId: c.get('requestId'),
      message: 'applyCreditsForMetric missing plan context, continuing',
      orgId,
      metric,
      billingCycle,
    })
  }
  try {
    // In a transaction: Hyperdrive can answer a bare SELECT of this writing
    // function from its query cache without running it.
    const rows = await pgDb.transaction(tx => applyUsageOverage.run(tx, {
      orgId,
      metric,
      overageAmount: String(overageAmount),
      billingCycleStart: billingCycle.subscription_anchor_start,
      billingCycleEnd: billingCycle.subscription_anchor_end,
      details: { usage, limit: limit ?? 0 },
      includedAmount: String(Math.max(Number(limit ?? 0), 0)),
    }))
    // Tiers follow total usage: p_included_amount prices the overage above the plan limit.
    const data = rows.length === 1 ? rows[0] : null

    if (!data) {
      cloudlogErr({ requestId: c.get('requestId'), message: 'apply_usage_overage error', orgId, metric, overageAmount, error: SINGLE_ROW_ERROR })
      return {
        overage_amount: overageAmount,
        credits_required: 0,
        credits_applied: 0,
        credits_remaining: 0,
        overage_covered: 0,
        overage_unpaid: overageAmount,
        credit_step_id: null,
      }
    }

    return {
      overage_amount: Number(data?.overage_amount ?? overageAmount),
      credits_required: Number(data?.credits_required ?? 0),
      credits_applied: Number(data?.credits_applied ?? 0),
      credits_remaining: Number(data?.credits_remaining ?? 0),
      overage_covered: Number(data?.overage_covered ?? 0),
      overage_unpaid: Number(data?.overage_unpaid ?? overageAmount),
      credit_step_id: data?.credit_step_id == null ? null : Number(data.credit_step_id),
    }
  }
  catch (error) {
    cloudlogErr({ requestId: c.get('requestId'), message: 'applyCreditsForMetric exception', orgId, metric, overageAmount, error })
    return {
      overage_amount: overageAmount,
      credits_required: 0,
      credits_applied: 0,
      credits_remaining: 0,
      overage_covered: 0,
      overage_unpaid: overageAmount,
      credit_step_id: null,
    }
  }
}

function planToInt(plan: string) {
  switch (plan) {
    case 'Solo':
      return 1
    case 'Maker':
      return 2
    case 'Team':
      return 3
    case 'Enterprise':
      return 4
    default:
      return 1
  }
}

interface FindBestPlanArgs {
  mau: number
  storage: number
  build_time_unit?: number
}

/** Smallest plan that fits MAU, storage and build time. Bandwidth is unlimited, so it never counts. */
export async function findBestPlan(c: Context, stats: FindBestPlanArgs, pgClient?: AdminPgExecutor): Promise<string> {
  const buildTimeSeconds = 'build_time_unit' in stats ? stats.build_time_unit : 0
  const params = {
    mau: stats.mau ?? 0,
    bandwidth: 0,
    storage: stats.storage,
    buildTimeUnit: buildTimeSeconds ?? 0,
  }

  let data: string | null
  try {
    if (pgClient) {
      const row = await findBestPlanQuery.run(pgClient, params)
      data = row.plan ?? null
    }
    else {
      data = await withRlsContext(c, servicePrincipal, async (client) => {
        const row = await findBestPlanQuery.run(client, params)
        return row.plan ?? null
      })
    }
  }
  catch (error) {
    cloudlogErr({ requestId: c.get('requestId'), message: 'findBestPlan', error })
    throw new Error(error instanceof Error ? error.message : String(error), { cause: error })
  }

  return data ?? 'Team'
}

async function userAbovePlan(c: Context, org: {
  customer_id: string | null
  has_usage_credits?: boolean | null
  stripe_info: {
    subscription_id: string | null
    status?: Database['public']['Enums']['stripe_status'] | null
    trial_at?: string | null
    created_at?: string | null
    subscription_anchor_end?: string | null
  } | null
}, orgId: string, is_good_plan: boolean, pgDb: ReturnType<typeof getPgExecutor>, forceCreditMode = false): Promise<UserAbovePlanResult> {
  const creditOnlyMode = forceCreditMode || isCreditOnlyBillingOrg(org)
  cloudlog({ requestId: c.get('requestId'), message: 'userAbovePlan', orgId, is_good_plan, creditOnlyMode })
  const hasActivePlan = hasActivePlanEntitlement(org)
  const totalStats = await getTotalStats(c, orgId, pgDb)
  if (!totalStats) {
    return { exceededFlags: null, needsUpgrade: false }
  }

  const currentPlanName = await getCurrentPlanNameOrg(c, orgId, pgDb)
  const currentPlan = await loadPlanByName(c, currentPlanName, pgDb)

  const billingCycle = await getBillingCycleRange(c, orgId, pgDb)
  const planId = currentPlan?.id
  // A credit-only org has no allowance, except in the cycle its trial ended in.
  const trialCycle = creditOnlyMode && trialEndsInCycle(org.stripe_info, billingCycle)
  const noAllowance = creditOnlyMode && !trialCycle
  const extraMau = noAllowance ? 0 : await getOrgExtraMau(c, orgId, pgDb)
  // Terminal usage is only known with the cycle, and its allowance only with the plan (a
  // credit-only org has none). Otherwise skip the metric and keep the stored flag.
  const terminalTimeKnown = billingCycle !== null && (noAllowance || currentPlan !== null)
  const terminalTimeUsage = terminalTimeKnown && billingCycle ? await getOrgTerminalTimeUnit(c, orgId, billingCycle, pgDb) : 0

  // Bandwidth is unlimited on every plan: it never creates an overage, debits
  // credits or sets bandwidth_exceeded.
  const metrics: Array<{ key: CreditMetric, usage: number, limit: number | null | undefined }> = [
    { key: 'mau', usage: Number(totalStats.mau ?? 0), limit: noAllowance ? 0 : (currentPlan?.mau == null ? currentPlan?.mau : currentPlan.mau + extraMau) },
    { key: 'storage', usage: Number(totalStats.storage ?? 0), limit: noAllowance ? 0 : currentPlan?.storage },
    { key: 'build_time', usage: Number(totalStats.build_time_unit ?? 0), limit: noAllowance ? 0 : currentPlan?.build_time_unit },
    { key: 'terminal_time', usage: terminalTimeUsage, limit: noAllowance ? 0 : terminalTimeIncluded(org, currentPlan, trialCycle) },
  ]

  const creditResults: Record<CreditMetric, CreditApplicationResult | null> = {
    mau: null,
    storage: null,
    bandwidth: null,
    build_time: null,
    terminal_time: null,
  }

  let hasUnpaidOverage = false
  const exceededFlags = createEmptyExceededFlags()
  if (!terminalTimeKnown)
    exceededFlags.terminal_time_exceeded = null

  for (const metric of metrics) {
    const planLimit = Number(metric.limit ?? 0)
    const overage = metric.usage - planLimit
    if (overage > 0) {
      if (!noAllowance && !currentPlan) {
        // An unknown plan reads as a zero allowance and would debit usage the plan covers.
        // Nothing was applied yet: throwing lets the queue retry once the plan loads.
        cloudlogErr({ requestId: c.get('requestId'), message: 'userAbovePlan skipped overage: plan unavailable', orgId, metric: metric.key, overage })
        throw new Error(`plan_unavailable for org ${orgId}`)
      }
      if (!billingCycle) {
        // Skip this run instead of applying overage under a guessed cycle key
        // (a different key re-debits credits). Nothing was applied yet: every
        // metric needs the cycle. Throwing leaves stripe_info untouched and
        // lets the queue retry.
        cloudlogErr({ requestId: c.get('requestId'), message: 'userAbovePlan skipped overage: billing cycle unavailable', orgId, metric: metric.key, overage })
        throw new Error(`billing_cycle_unavailable for org ${orgId}`)
      }
      const creditResult = await applyCreditsForMetric(c, orgId, metric.key, overage, planId, metric.usage, metric.limit, billingCycle, pgDb)
      creditResults[metric.key] = creditResult
      const unpaid = creditResult?.overage_unpaid ?? overage
      exceededFlags[EXCEEDED_FLAG_BY_METRIC[metric.key]] = unpaid > 0
      // Unpaid terminal minutes only stop new terminal sessions (terminal_org_limits).
      // They never make the plan "not good", which would block updates and uploads.
      if (unpaid > 0 && metric.key !== 'terminal_time')
        hasUnpaidOverage = true
    }
  }

  if (!hasUnpaidOverage) {
    cloudlog({ requestId: c.get('requestId'), message: 'Overage fully covered by credits', orgId, creditResults })
    return { exceededFlags, needsUpgrade: false }
  }

  if (!hasActivePlan) {
    cloudlog({ requestId: c.get('requestId'), message: 'Credits-only org overage check completed', orgId, creditResults })
    return { exceededFlags, needsUpgrade: true }
  }

  // A trial that ran out of its plan early in the cycle needs a plan sized for a
  // whole month at that pace, not the plan it picked at signup.
  const paceFactor = getTrialEmailDetails(org.stripe_info).is_trial === 'true'
    ? cycleUsagePaceFactor(billingCycle?.subscription_anchor_start, billingCycle?.subscription_anchor_end)
    : 1
  // Only metrics near or over their limit are projected (see atCyclePace).
  const planLimit = (key: CreditMetric) => metrics.find(metric => metric.key === key)?.limit
  const bestPlan = await findBestPlan(c, {
    mau: atCyclePace(Number(totalStats.mau ?? 0), paceFactor, planLimit('mau')),
    storage: totalStats.storage,
    build_time_unit: atCyclePace(Number(totalStats.build_time_unit ?? 0), paceFactor, planLimit('build_time')),
  }, pgDb)

  // If the calculated best plan ranks lower than the current one, the org is over-provisioned, so skip upgrade nudges.
  if (currentPlanName && planToInt(bestPlan) < planToInt(currentPlanName)) {
    return { exceededFlags, needsUpgrade: true }
  }

  const bestPlanKey = bestPlan.toLowerCase().replace(' ', '_')
  // Enterprise has no bigger plan: tell it to add MAU or credits instead of "upgrade to Enterprise".
  const eventName = currentPlanName === 'Enterprise' ? 'user:enterprise_above_plan' : `user:upgrade_to_${bestPlanKey}`
  const sent = await sendNotifToOrgMembers(
    c,
    eventName,
    'usage_limit',
    {
      best_plan: bestPlanKey,
      best_name: bestPlan,
      plan_name: currentPlanName,
      plans_url: getConsolePlansUrl(c, orgId),
      ...getTrialEmailDetails(org.stripe_info),
      ...getExceededEmailDetails(exceededFlags),
    },
    orgId,
    orgId,
    '0 0 * * 1',
    pgDb,
    'admins_and_billing',
  )
  if (sent) {
    cloudlog({ requestId: c.get('requestId'), message: eventName, orgId })
    await sendEventToTracking(c, {
      channel: 'usage',
      event: currentPlanName === 'Enterprise' ? 'Enterprise above plan' : `User need upgrade to ${bestPlanKey}`,
      user_id: orgId,
      groups: { organization: orgId },
    }).catch()
  }

  return { exceededFlags, needsUpgrade: true }
}

function getConsolePlansUrl(c: Context, orgId: string) {
  const base = (getEnv(c, 'WEBAPP_URL') || '').replace(/\/+$/, '')
  return base ? `${base}/settings/organization/plans?oid=${encodeURIComponent(orgId)}` : null
}

async function userIsAtPlanUsage(c: Context, org: Pick<OrgWithCustomerInfo, 'stripe_info'>, orgId: string, percentUsage: PlanUsage, pgDb: ReturnType<typeof getPgExecutor>) {
  const alert = getPlanUsageAlert(percentUsage)
  if (!alert)
    return

  const sent = await sendNotifToOrgMembers(c, alert.eventName, 'usage_limit', {
    metric: alert.metric,
    metric_percent: alert.metricPercent,
    percent: String(alert.threshold),
    usage: alert.percentUsage,
    threshold: alert.threshold,
    plans_url: getConsolePlansUrl(c, orgId),
    ...getTrialEmailDetails(org.stripe_info),
  }, orgId, orgId, '0 0 1 * *', pgDb, 'admins_and_billing')
  if (sent) {
    await sendEventToTracking(c, {
      channel: 'usage',
      event: `User is at ${alert.threshold}% of plan usage`,
      user_id: orgId,
      groups: { organization: orgId },
      tags: {
        metric: alert.metric,
        metric_percent: alert.metricPercent.toString(),
        threshold: alert.threshold.toString(),
      },
    }).catch()
  }
}

// Get org data with customer info
export async function getOrgWithCustomerInfo(c: Context, orgId: string, pgClient?: AdminPgExecutor) {
  let org: OrgWithCustomerInfo & { name: string, website: string | null, onboarding: Database['public']['Tables']['orgs']['Row']['onboarding'] } | null
  try {
    // Keep this read transactional when reusing an admin connection: callers reload
    // right after Stripe writes (syncOrgSubscriptionData, stripe_event) and must not
    // receive an earlier Hyperdrive-cached stripe_info row.
    const row = pgClient
      ? await (isPgSession(pgClient)
          ? pgClient.transaction(tx => getOrgWithCustomerInfoQuery.run(tx, { orgId }))
          : withPgTransaction(pgClient, tx => getOrgWithCustomerInfoQuery.run(tx, { orgId })))
      : await withRlsContext(c, servicePrincipal, client => getOrgWithCustomerInfoQuery.run(client, { orgId }))
    org = row
      ? {
          customer_id: row.customer_id,
          has_usage_credits: row.has_usage_credits,
          name: row.name,
          website: row.website,
          onboarding: row.onboarding as Database['public']['Tables']['orgs']['Row']['onboarding'],
          stripe_info: row.stripe_info as StripeInfoForPlanCheck | null,
        }
      : null
  }
  catch (userError) {
    if (pgClient && isFreshPgClientRetryError(userError))
      throw userError
    return quickError(500, 'cannot_get_org', 'Cannot get org', { orgId, userError }, userError)
  }
  if (!org)
    return quickError(404, 'org_not_found', 'Org not found', { orgId })
  return org
}

// Sync subscription data with Stripe
export async function syncOrgSubscriptionData(c: Context, org: any): Promise<SubscriptionSyncOutcome> {
  if (org.customer_id) {
    return (await syncSubscriptionData(c, org.customer_id, org?.stripe_info?.subscription_id ?? null)) ?? { ok: false }
  }
  return { ok: false }
}

export async function calculatePlanStatusFresh(c: Context, orgId: string, pgClient?: AdminPgExecutor) {
  try {
    const planUsage = await getPlanUsageAndFitUncached(c, orgId, pgClient)
    const { is_good_plan, total_percent, mau_percent, bandwidth_percent, storage_percent, build_time_percent } = planUsage
    const percentUsage = normalizePlanUsage({ total_percent, mau_percent, bandwidth_percent, storage_percent, build_time_percent })
    return { is_good_plan, percentUsage }
  }
  catch (error) {
    cloudlogErr({ requestId: c.get('requestId'), message: 'calculatePlanStatusFresh fallback', orgId, error })
    const percentUsage = normalizePlanUsage(await getPlanUsagePercent(c, orgId, pgClient))
    const is_good_plan = await isGoodPlanOrg(c, orgId, pgClient)
    return { is_good_plan, percentUsage }
  }
}

// Handle notifications and events based on org status
async function notifyOnboardingNeeded(c: Context, org: any, orgId: string, pgDb: ReturnType<typeof getPgExecutor>) {
  const onboardingIntent = parseOrgOnboardingIntent(org.onboarding)
  // Once returns true only on the first org claim (not on later cron passes).
  const sent = await sendNotifToOrgMembersOnce(c, 'user:need_onboarding', 'onboarding', buildOnboardingIntentBentoEventData(c, onboardingIntent, {
    id: orgId,
    name: org.name ?? '',
    website: org.website ?? null,
  }), orgId, orgId, pgDb)
  if (sent) {
    await sendEventToTracking(c, {
      channel: 'usage',
      event: 'User need onboarding',
      user_id: orgId,
      groups: { organization: orgId },
    }).catch()
  }
}

export async function handleOrgNotificationsAndEvents(c: Context, org: any, orgId: string, is_good_plan: boolean, percentUsage: PlanUsage, pgDb: ReturnType<typeof getPgExecutor>): Promise<PlanNotificationResult> {
  const is_onboarded = await isOnboardedOrg(c, orgId, pgDb)
  const is_onboarding_needed = is_onboarded ? false : await isOnboardingNeeded(c, orgId, pgDb)
  // Paying orgs that only use native builds never upload a bundle, so they are never
  // "onboarded"; they still need over-plan detection, upgrade emails and the console banner.
  const checksPlanUsage = is_onboarded || hasActivePlanEntitlement(org)

  let finalIsGoodPlan = is_good_plan
  let exceededFlags: PlanExceededFlags | null = null

  const creditOnly = is_onboarded && isCreditOnlyBillingOrg(org)
  if (creditOnly || (!is_good_plan && checksPlanUsage)) {
    const result = await userAbovePlan(c, org, orgId, is_good_plan, pgDb, creditOnly)
    finalIsGoodPlan = !result.needsUpgrade
    exceededFlags = result.exceededFlags
  }
  else {
    if (!is_onboarded && is_onboarding_needed)
      await notifyOnboardingNeeded(c, org, orgId, pgDb)
    // A paying build-only org gets both the onboarding nudge and its usage-threshold alerts.
    if (is_good_plan && checksPlanUsage)
      await userIsAtPlanUsage(c, org, orgId, percentUsage, pgDb)
  }

  // userAbovePlan bills terminal overage with the other metrics. When it did not run, bill the
  // terminal minutes alone: they never change plan fit, so they must not depend on it.
  const terminalTimeExceeded: boolean | null = exceededFlags ? false : await applyTerminalTimeOverage(c, org, orgId, pgDb)

  if (is_good_plan)
    exceededFlags ??= createEmptyExceededFlags()
  if (exceededFlags && terminalTimeExceeded !== false)
    exceededFlags.terminal_time_exceeded = terminalTimeExceeded

  return exceededFlags || terminalTimeExceeded == null ? { exceededFlags, finalIsGoodPlan } : { exceededFlags, finalIsGoodPlan, standaloneTerminalExceeded: terminalTimeExceeded }
}

async function updateExceededFlags(customerId: string | null, flags: PlanExceededFlags, pgDb: ReturnType<typeof getPgExecutor>): Promise<void> {
  if (!customerId)
    return

  await updateStripeInfoExceededFlags.run(pgDb, {
    customerId,
    mauExceeded: flags.mau_exceeded,
    storageExceeded: flags.storage_exceeded,
    bandwidthExceeded: flags.bandwidth_exceeded,
    buildTimeExceeded: flags.build_time_exceeded,
    terminalTimeExceeded: flags.terminal_time_exceeded ?? null,
  })
}

export type PlanBillingGuard = {
  productId: string | null | undefined
  priceId: string | null | undefined
}

// Update stripe_info once, and only when the calculated plan state changed.
export async function updatePlanStatus(
  org: any,
  result: PlanNotificationResult,
  isAbovePlan: boolean,
  percentUsage: PlanUsage,
  pgDb: ReturnType<typeof getPgExecutor>,
  billingGuard?: PlanBillingGuard,
): Promise<void> {
  if (!org.customer_id)
    return

  const normalizedUsage = normalizePlanUsage(percentUsage)
  const planUsage = Math.round(normalizedUsage.total_percent)
  if (!result.exceededFlags) {
    await updateStripeInfoPlanStatus.run(pgDb, {
      customerId: org.customer_id,
      isAbovePlan,
      isGoodPlan: result.finalIsGoodPlan,
      planUsage,
      terminalTimeExceeded: result.standaloneTerminalExceeded ?? null,
      checkBillingGuard: Boolean(billingGuard),
      guardProductId: billingGuard?.productId ?? null,
      guardPriceId: billingGuard?.priceId ?? null,
    })
    return
  }

  const flags = result.exceededFlags
  await updateStripeInfoPlanStatusWithFlags.run(pgDb, {
    customerId: org.customer_id,
    isAbovePlan,
    isGoodPlan: result.finalIsGoodPlan,
    planUsage,
    mauExceeded: flags.mau_exceeded,
    storageExceeded: flags.storage_exceeded,
    bandwidthExceeded: flags.bandwidth_exceeded,
    buildTimeExceeded: flags.build_time_exceeded,
    terminalTimeExceeded: flags.terminal_time_exceeded ?? null,
    checkBillingGuard: Boolean(billingGuard),
    guardProductId: billingGuard?.productId ?? null,
    guardPriceId: billingGuard?.priceId ?? null,
  })
}

// New function for cron_stat_org - handles is_good_plan + plan % + exceeded flags
export async function checkPlanStatusOnly(c: Context, orgId: string, pgDb: ReturnType<typeof getPgExecutor>): Promise<void> {
  // This cron task updates plan usage + exceeded flags based on DB state.
  // It must run even when Stripe is not configured (e.g. local tests / on-prem),
  // as it does not require Stripe API calls.
  const org = await getOrgWithCustomerInfo(c, orgId, pgDb)
  const billingGuard: PlanBillingGuard = {
    productId: org.stripe_info?.product_id,
    priceId: org.stripe_info?.price_id,
  }

  // Trial orgs are limited to their plan like paying orgs: no trial shortcut here.
  const applyPlanStatus = async (): Promise<unknown> => {
    // Calculate plan status and usage
    let planStatus: { is_good_plan: boolean, percentUsage: PlanUsage } | undefined
    try {
      planStatus = await calculatePlanStatusFresh(c, orgId, pgDb)
    }
    catch (error) {
      cloudlogErr({ requestId: c.get('requestId'), message: 'calculatePlanStatus failed', orgId, error })
      throw error
    }
    if (!planStatus)
      return undefined
    const { is_good_plan, percentUsage } = planStatus
    // Credits can restore final plan eligibility, so retain the raw usage threshold separately.
    const isAbovePlan = percentUsage.total_percent > 100
    try {
      const result = await handleOrgNotificationsAndEvents(c, org, orgId, is_good_plan, percentUsage, pgDb)
      await updatePlanStatus(org, result, isAbovePlan, percentUsage, pgDb, billingGuard)
      return undefined
    }
    catch (error) {
      cloudlogErr({ requestId: c.get('requestId'), message: 'plan status write failed', orgId, error })
      return error
    }
  }

  let planStatusWriteError: unknown = await applyPlanStatus()

  let autoTopUpGranted = false
  try {
    autoTopUpGranted = await maybeAutoTopUpCredits(c, orgId)
  }
  catch (error) {
    cloudlogErr({ requestId: c.get('requestId'), message: 'credit auto top-up failed', orgId, error })
  }
  // Fresh auto top-up credits must cover the overage now, not on the next stats run.
  if (autoTopUpGranted)
    planStatusWriteError = await applyPlanStatus()
  if (planStatusWriteError)
    throw planStatusWriteError
}

async function queueCronStatOrgForCreditGrant(c: Context, orgId: string): Promise<void> {
  try {
    await withRlsContext(c, servicePrincipal, client => queueCronStatOrgForOrg.run(client, { orgId }))
  }
  catch (queueError) {
    cloudlogErr({ requestId: c.get('requestId'), message: 'queue cron_stat_org after credit grant failed', orgId, error: queueError })
  }
}

// Purchased credits must restore access right away: apply them to the current
// overage and recompute is_good_plan instead of waiting for the next stats run.
// Never throws. A credit-application error is swallowed per metric and looks like
// insufficient credits, so any org still not on a good plan also gets cron_stat_org
// queued as a retry; the refresh is never lost.
export async function refreshPlanStatusAfterCreditGrant(c: Context, orgId: string): Promise<void> {
  let stillBlocked = true
  try {
    const pgClient = await getPgClient(c, false)
    try {
      const pgDb = getPgExecutor(pgClient)
      await checkPlanStatusOnly(c, orgId, pgDb)
      const row = await pgDb.transaction(tx => getOrgIsGoodPlan.run(tx, { orgId }))
      stillBlocked = row?.is_good_plan !== true
    }
    finally {
      closeClient(c, pgClient)
    }
    cloudlog({ requestId: c.get('requestId'), message: 'plan status refreshed after credit grant', orgId, stillBlocked })
  }
  catch (error) {
    cloudlogErr({ requestId: c.get('requestId'), message: 'plan status refresh after credit grant failed', orgId, error })
  }
  if (stillBlocked)
    await queueCronStatOrgForCreditGrant(c, orgId)
}

// New function for cron_sync_sub - handles subscription sync + events
export async function syncSubscriptionAndEvents(c: Context, orgId: string, pgDb: ReturnType<typeof getPgExecutor>): Promise<void> {
  if (!isStripeConfigured(c))
    return
  const staleOrg = await getOrgWithCustomerInfo(c, orgId, pgDb)

  // Sync subscription data with Stripe
  const syncResult = await syncOrgSubscriptionData(c, staleOrg)
  // Reload so trial and plan-entitlement checks see the freshly synced stripe_info.
  const org = await getOrgWithCustomerInfo(c, orgId, pgDb)

  // Fresh calculation (same as cron_stat_org) because this path persists is_good_plan.
  const { is_good_plan, percentUsage } = await calculatePlanStatusFresh(c, orgId, pgDb)

  // Handle notifications and events
  const result = await handleOrgNotificationsAndEvents(c, org, orgId, is_good_plan, percentUsage, pgDb)
  if (result.exceededFlags)
    await updateExceededFlags(org.customer_id, result.exceededFlags, pgDb)
  else if (result.standaloneTerminalExceeded != null && org.customer_id) {
    await updateStripeInfoTerminalTimeExceeded.run(pgDb, {
      customerId: org.customer_id,
      terminalTimeExceeded: result.standaloneTerminalExceeded,
    })
  }
  // Persist the credit-adjusted eligibility too, so can_use_more does not lag until the next stats run.
  await updateFinalIsGoodPlan(org, result.finalIsGoodPlan, pgDb)

  // Daily PaymentMethod card-expiry dunning (30, 20, 10, 5, 1 days before expiry) for active paying orgs.
  // Run after persisting plan status so transient delivery errors never block entitlement updates,
  // and propagate failures so pgmq retries cron_sync_sub on the same day (critical for the d1 milestone).
  // Allow the customer invoice-default fallback only after Stripe confirmed the subscription has no default PM.
  if (org.customer_id && org.stripe_info?.status === 'succeeded' && syncResult.ok && syncResult.subscriptionFound) {
    if (syncResult.defaultPaymentMethodCard !== null || !syncResult.hasDefaultPaymentMethod) {
      const expiryCheck = await checkExpiringPaymentMethodForOrg(
        c,
        orgId,
        org.customer_id,
        syncResult.defaultPaymentMethodCard,
      )
      if (expiryCheck.status === 'failed') {
        throw expiryCheck.error instanceof Error
          ? expiryCheck.error
          : new Error('Card expiry dunning check failed', { cause: expiryCheck.error })
      }
    }
  }
}

async function updateFinalIsGoodPlan(org: any, finalIsGoodPlan: boolean, pgDb: ReturnType<typeof getPgExecutor>): Promise<void> {
  if (!org.customer_id)
    return
  await updateStripeInfoFinalIsGoodPlan.run(pgDb, {
    customerId: org.customer_id,
    isGoodPlan: finalIsGoodPlan,
    productId: org.stripe_info?.product_id ?? null,
    priceId: org.stripe_info?.price_id ?? null,
  })
}
