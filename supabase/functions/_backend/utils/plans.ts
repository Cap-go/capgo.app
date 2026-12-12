import type { ReyloRows } from '../reylo.generated.ts'
import type { Context } from 'hono'
import type { SubscriptionSyncOutcome } from './stripe.ts'
import type { PlanUsage } from './supabase.ts'
import type { Database } from './supabase.types.ts'
import { sql } from 'drizzle-orm'
import { checkExpiringPaymentMethodForOrg } from './card_expiry_dunning.ts'
import { maybeAutoTopUpCredits } from './credit_auto_top_up.ts'
import { closeClient, getDrizzleClient, getPgClient } from './pg.ts'
import { quickError } from './hono.ts'
import { cloudlog, cloudlogErr } from './logging.ts'
import { sendNotifToOrgMembers, sendNotifToOrgMembersOnce } from './org_email_notifications.ts'
import { buildOnboardingIntentBentoEventData, parseOrgOnboardingIntent } from './org_onboarding_intent.ts'
import { queryJson, servicePrincipal, withRlsContext } from './pg_rls.ts'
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

/** Terminal seconds billed to the org in the cycle (ended sessions; see get_org_terminal_time_unit). */
async function getOrgTerminalTimeUnit(c: Context, orgId: string, cycle: BillingCycleRange, drizzleClient: DrizzleClient): Promise<number> {
  const rows = await executeJson<{ seconds: string | number | null }>(drizzleClient, sql`
    SELECT public.get_org_terminal_time_unit(
      ${orgId}::uuid,
      ${cycle.subscription_anchor_start}::timestamptz,
      ${cycle.subscription_anchor_end}::timestamptz
    ) AS seconds
  `)
  const seconds = Number(rows[0]?.seconds ?? 0)
  if (!Number.isFinite(seconds)) {
    cloudlogErr({ requestId: c.get('requestId'), message: 'getOrgTerminalTimeUnit invalid result', orgId })
    return 0
  }
  return seconds
}

async function loadPlanByName(c: Context, planName: string | null | undefined, drizzleClient: DrizzleClient): Promise<Database['public']['Tables']['plans']['Row'] | null> {
  try {
    const plans = await executeJson<Database['public']['Tables']['plans']['Row']>(drizzleClient, sql`SELECT * FROM public.plans WHERE name = ${planName} LIMIT 2`)
    if (plans.length === 1)
      return plans[0]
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
async function applyTerminalTimeOverage(c: Context, org: Pick<OrgWithCustomerInfo, 'has_usage_credits' | 'stripe_info'>, orgId: string, drizzleClient: DrizzleClient): Promise<boolean | null> {
  const billingCycle = await getBillingCycleRange(c, orgId, drizzleClient)
  if (!billingCycle) {
    cloudlogErr({ requestId: c.get('requestId'), message: 'applyTerminalTimeOverage skipped: billing cycle unavailable', orgId })
    return null
  }
  const usage = await getOrgTerminalTimeUnit(c, orgId, billingCycle, drizzleClient)
  if (usage <= 0)
    return false

  const creditOnlyMode = isCreditOnlyBillingOrg(org)
  // A credit-only org has no allowance, except in the cycle its trial ended in.
  const trialCycle = creditOnlyMode && trialEndsInCycle(org.stripe_info, billingCycle)
  const noAllowance = creditOnlyMode && !trialCycle
  const currentPlan = noAllowance ? null : await loadPlanByName(c, await getCurrentPlanNameOrg(c, orgId), drizzleClient)
  if (!noAllowance && !currentPlan) {
    cloudlogErr({ requestId: c.get('requestId'), message: 'applyTerminalTimeOverage skipped: plan unavailable', orgId })
    return null
  }
  const limit = noAllowance ? 0 : terminalTimeIncluded(org, currentPlan, trialCycle)
  const overage = usage - limit
  if (overage <= 0)
    return false

  const creditResult = await applyCreditsForMetric(c, orgId, 'terminal_time', overage, currentPlan?.id, usage, limit, billingCycle, drizzleClient)
  return (creditResult?.overage_unpaid ?? overage) > 0
}

// Overage/credit application is keyed by billing_cycle_start/end, so it must
// only ever use the SQL cycle (get_cycle_info_org). Never substitute a guessed
// range here: a different key re-debits credits for the same period.
type DrizzleClient = ReturnType<typeof getDrizzleClient>

const SINGLE_ROW_ERROR = { code: 'PGRST116', message: 'JSON object requested, multiple (or no) rows returned' }

/** Rows of `query` serialized like PostgREST (`to_json`): timestamps as ISO strings, bigint/numeric as numbers. */
async function executeJson<T>(drizzleClient: Pick<DrizzleClient, 'execute'>, query: ReturnType<typeof sql>): Promise<T[]> {
  const result = await drizzleClient.execute<{ row: T }>(sql`WITH q AS (${query}) SELECT pg_catalog.to_json(q.*) AS row FROM q`)
  return result.rows.map(r => r.row)
}

async function getBillingCycleRange(c: Context, orgId: string, drizzleClient: DrizzleClient): Promise<BillingCycleRange | null> {
  try {
    const rows = await executeJson<BillingCycleRange>(drizzleClient, sql`SELECT * FROM public.get_cycle_info_org(orgid => ${orgId}::uuid)`)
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
    return data as BillingCycleRange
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
  drizzleClient: DrizzleClient,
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
    const rows = await drizzleClient.transaction(tx => executeJson<{
      overage_amount: number | null
      credits_required: number | null
      credits_applied: number | null
      credits_remaining: number | null
      overage_covered: number | null
      overage_unpaid: number | null
      credit_step_id: number | null
    }>(tx, sql`SELECT * FROM public.apply_usage_overage(
      p_org_id => ${orgId}::uuid,
      p_metric => ${metric}::public.credit_metric_type,
      p_overage_amount => ${overageAmount}::numeric,
      p_billing_cycle_start => ${billingCycle.subscription_anchor_start}::timestamptz,
      p_billing_cycle_end => ${billingCycle.subscription_anchor_end}::timestamptz,
      p_details => ${JSON.stringify({ usage, limit: limit ?? 0 })}::jsonb,
      p_included_amount => ${Math.max(Number(limit ?? 0), 0)}::numeric
    )`))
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
      credit_step_id: data?.credit_step_id ?? null,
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
export async function findBestPlan(c: Context, stats: FindBestPlanArgs): Promise<string> {
  const buildTimeSeconds = 'build_time_unit' in stats ? stats.build_time_unit : 0

  let data: string | null
  try {
    data = await withRlsContext(c, servicePrincipal, async (client) => {
      const result = await client.query<ReyloRows['findBestPlan']>(
        'SELECT public.find_best_plan_v3(mau => $1::bigint, bandwidth => $2::double precision, storage => $3::double precision, build_time_unit => $4::bigint) AS plan',
        [stats.mau ?? 0, 0, stats.storage, buildTimeSeconds ?? 0],
      )
      return result.rows[0]?.plan ?? null
    })
  }
  catch (error) {
    cloudlogErr({ requestId: c.get('requestId'), message: 'findBestPlan', error })
    throw new Error(error instanceof Error ? error.message : String(error))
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
}, orgId: string, is_good_plan: boolean, drizzleClient: ReturnType<typeof getDrizzleClient>, forceCreditMode = false): Promise<UserAbovePlanResult> {
  const creditOnlyMode = forceCreditMode || isCreditOnlyBillingOrg(org)
  cloudlog({ requestId: c.get('requestId'), message: 'userAbovePlan', orgId, is_good_plan, creditOnlyMode })
  const hasActivePlan = hasActivePlanEntitlement(org)
  const totalStats = await getTotalStats(c, orgId)
  if (!totalStats) {
    return { exceededFlags: null, needsUpgrade: false }
  }

  const currentPlanName = await getCurrentPlanNameOrg(c, orgId)
  const currentPlan = await loadPlanByName(c, currentPlanName, drizzleClient)

  const billingCycle = await getBillingCycleRange(c, orgId, drizzleClient)
  const planId = currentPlan?.id
  // A credit-only org has no allowance, except in the cycle its trial ended in.
  const trialCycle = creditOnlyMode && trialEndsInCycle(org.stripe_info, billingCycle)
  const noAllowance = creditOnlyMode && !trialCycle
  const extraMau = noAllowance ? 0 : await getOrgExtraMau(c, orgId)
  // Terminal usage is only known with the cycle, and its allowance only with the plan (a
  // credit-only org has none). Otherwise skip the metric and keep the stored flag.
  const terminalTimeKnown = billingCycle !== null && (noAllowance || currentPlan !== null)
  const terminalTimeUsage = terminalTimeKnown && billingCycle ? await getOrgTerminalTimeUnit(c, orgId, billingCycle, drizzleClient) : 0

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
      const creditResult = await applyCreditsForMetric(c, orgId, metric.key, overage, planId, metric.usage, metric.limit, billingCycle, drizzleClient)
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

  const bestPlan = await findBestPlan(c, {
    mau: totalStats.mau,
    storage: totalStats.storage,
    build_time_unit: totalStats.build_time_unit,
  })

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
    drizzleClient,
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

async function userIsAtPlanUsage(c: Context, org: Pick<OrgWithCustomerInfo, 'stripe_info'>, orgId: string, percentUsage: PlanUsage, drizzleClient: ReturnType<typeof getDrizzleClient>) {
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
  }, orgId, orgId, '0 0 1 * *', drizzleClient, 'admins_and_billing')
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
export async function getOrgWithCustomerInfo(c: Context, orgId: string) {
  let org: OrgWithCustomerInfo & { name: string, website: string | null, onboarding: Database['public']['Tables']['orgs']['Row']['onboarding'] } | null
  try {
    const rows = await withRlsContext(c, servicePrincipal, client => queryJson<NonNullable<typeof org>>(client, `
      SELECT o.customer_id, o.has_usage_credits, o.name, o.website, o.onboarding,
        (
          SELECT pg_catalog.json_build_object(
            'status', si.status,
            'subscription_id', si.subscription_id,
            'subscription_anchor_start', si.subscription_anchor_start,
            'subscription_anchor_end', si.subscription_anchor_end,
            'trial_at', si.trial_at,
            'created_at', si.created_at,
            'product_id', si.product_id,
            'price_id', si.price_id
          )
          FROM public.stripe_info AS si
          WHERE si.customer_id = o.customer_id
        ) AS stripe_info
      FROM public.orgs AS o
      WHERE o.id = $1
      LIMIT 2`, [orgId]))
    if (rows.length > 1)
      throw SINGLE_ROW_ERROR
    org = rows[0] ?? null
  }
  catch (userError) {
    return quickError(500, 'cannot_get_org', 'Cannot get org', { orgId, userError })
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

export async function calculatePlanStatusFresh(c: Context, orgId: string) {
  try {
    const planUsage = await getPlanUsageAndFitUncached(c, orgId)
    const { is_good_plan, total_percent, mau_percent, bandwidth_percent, storage_percent, build_time_percent } = planUsage
    const percentUsage = normalizePlanUsage({ total_percent, mau_percent, bandwidth_percent, storage_percent, build_time_percent })
    return { is_good_plan, percentUsage }
  }
  catch (error) {
    cloudlogErr({ requestId: c.get('requestId'), message: 'calculatePlanStatusFresh fallback', orgId, error })
    const percentUsage = normalizePlanUsage(await getPlanUsagePercent(c, orgId))
    const is_good_plan = await isGoodPlanOrg(c, orgId)
    return { is_good_plan, percentUsage }
  }
}

// Handle notifications and events based on org status
export async function handleOrgNotificationsAndEvents(c: Context, org: any, orgId: string, is_good_plan: boolean, percentUsage: PlanUsage, drizzleClient: ReturnType<typeof getDrizzleClient>): Promise<PlanNotificationResult> {
  const is_onboarded = await isOnboardedOrg(c, orgId)
  const is_onboarding_needed = await isOnboardingNeeded(c, orgId)
  // Paying orgs that only use native builds never upload a bundle, so they are never
  // "onboarded"; they still need over-plan detection, upgrade emails and the console banner.
  const checksPlanUsage = is_onboarded || hasActivePlanEntitlement(org)

  let finalIsGoodPlan = is_good_plan
  let exceededFlags: PlanExceededFlags | null = null

  if (is_onboarded && isCreditOnlyBillingOrg(org)) {
    const result = await userAbovePlan(c, org, orgId, is_good_plan, drizzleClient, true)
    finalIsGoodPlan = !result.needsUpgrade
    exceededFlags = result.exceededFlags
  }
  else if (!is_good_plan && checksPlanUsage) {
    const result = await userAbovePlan(c, org, orgId, is_good_plan, drizzleClient)
    finalIsGoodPlan = !result.needsUpgrade
    exceededFlags = result.exceededFlags
  }
  else if (!is_onboarded && is_onboarding_needed) {
    const onboardingIntent = parseOrgOnboardingIntent(org.onboarding)
    // Once returns true only on the first org claim (not on later cron passes).
    const sent = await sendNotifToOrgMembersOnce(c, 'user:need_onboarding', 'onboarding', buildOnboardingIntentBentoEventData(c, onboardingIntent, {
      id: orgId,
      name: org.name ?? '',
      website: org.website ?? null,
    }), orgId, orgId, drizzleClient)
    if (sent) {
      await sendEventToTracking(c, {
        channel: 'usage',
        event: 'User need onboarding',
        user_id: orgId,
        groups: { organization: orgId },
      }).catch()
    }
    // A paying build-only org gets both the onboarding nudge and its usage-threshold alerts.
    if (is_good_plan && checksPlanUsage)
      await userIsAtPlanUsage(c, org, orgId, percentUsage, drizzleClient)
  }
  else if (is_good_plan && checksPlanUsage) {
    await userIsAtPlanUsage(c, org, orgId, percentUsage, drizzleClient)
  }

  // userAbovePlan bills terminal overage with the other metrics. When it did not run, bill the
  // terminal minutes alone: they never change plan fit, so they must not depend on it.
  const terminalTimeExceeded: boolean | null = exceededFlags ? false : await applyTerminalTimeOverage(c, org, orgId, drizzleClient)

  if (is_good_plan) {
    if (!(is_onboarded && isCreditOnlyBillingOrg(org)))
      finalIsGoodPlan = true
    if (!exceededFlags)
      exceededFlags = createEmptyExceededFlags()
  }
  if (exceededFlags && terminalTimeExceeded !== false)
    exceededFlags.terminal_time_exceeded = terminalTimeExceeded

  return exceededFlags || terminalTimeExceeded == null ? { exceededFlags, finalIsGoodPlan } : { exceededFlags, finalIsGoodPlan, standaloneTerminalExceeded: terminalTimeExceeded }
}

async function updateExceededFlags(customerId: string | null, flags: PlanExceededFlags, drizzleClient: ReturnType<typeof getDrizzleClient>): Promise<void> {
  if (!customerId)
    return

  await drizzleClient.execute(sql`
    UPDATE public.stripe_info
    SET mau_exceeded = ${flags.mau_exceeded},
        storage_exceeded = ${flags.storage_exceeded},
        bandwidth_exceeded = ${flags.bandwidth_exceeded},
        build_time_exceeded = ${flags.build_time_exceeded},
        terminal_time_exceeded = COALESCE(${flags.terminal_time_exceeded}::boolean, terminal_time_exceeded)
    WHERE customer_id = ${customerId}
      AND ROW(mau_exceeded, storage_exceeded, bandwidth_exceeded, build_time_exceeded, terminal_time_exceeded)
        IS DISTINCT FROM ROW(${flags.mau_exceeded}, ${flags.storage_exceeded}, ${flags.bandwidth_exceeded}, ${flags.build_time_exceeded}, COALESCE(${flags.terminal_time_exceeded}::boolean, terminal_time_exceeded))
  `)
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
  drizzleClient: ReturnType<typeof getDrizzleClient>,
  billingGuard?: PlanBillingGuard,
): Promise<void> {
  if (!org.customer_id)
    return

  const normalizedUsage = normalizePlanUsage(percentUsage)
  const planUsage = Math.round(normalizedUsage.total_percent)
  if (!result.exceededFlags) {
    await drizzleClient.execute(sql`
      UPDATE public.stripe_info
      SET is_above_plan = ${isAbovePlan},
          is_good_plan = ${result.finalIsGoodPlan},
          plan_usage = ${planUsage},
          terminal_time_exceeded = COALESCE(${result.standaloneTerminalExceeded ?? null}::boolean, terminal_time_exceeded)
      WHERE customer_id = ${org.customer_id}
        ${billingGuard
        ? sql`AND product_id IS NOT DISTINCT FROM ${billingGuard.productId ?? null}
             AND price_id IS NOT DISTINCT FROM ${billingGuard.priceId ?? null}`
        : sql``}
        AND ROW(is_above_plan, is_good_plan, plan_usage, terminal_time_exceeded)
          IS DISTINCT FROM ROW(${isAbovePlan}, ${result.finalIsGoodPlan}, ${planUsage}, COALESCE(${result.standaloneTerminalExceeded ?? null}::boolean, terminal_time_exceeded))
    `)
    return
  }

  const flags = result.exceededFlags
  await drizzleClient.execute(sql`
    UPDATE public.stripe_info
    SET is_above_plan = ${isAbovePlan},
        is_good_plan = ${result.finalIsGoodPlan},
        plan_usage = ${planUsage},
        mau_exceeded = ${flags.mau_exceeded},
        storage_exceeded = ${flags.storage_exceeded},
        bandwidth_exceeded = ${flags.bandwidth_exceeded},
        build_time_exceeded = ${flags.build_time_exceeded},
        terminal_time_exceeded = COALESCE(${flags.terminal_time_exceeded}::boolean, terminal_time_exceeded)
    WHERE customer_id = ${org.customer_id}
      ${billingGuard
      ? sql`AND product_id IS NOT DISTINCT FROM ${billingGuard.productId ?? null}
           AND price_id IS NOT DISTINCT FROM ${billingGuard.priceId ?? null}`
      : sql``}
      AND ROW(is_above_plan, is_good_plan, plan_usage, mau_exceeded, storage_exceeded, bandwidth_exceeded, build_time_exceeded, terminal_time_exceeded)
        IS DISTINCT FROM ROW(${isAbovePlan}, ${result.finalIsGoodPlan}, ${planUsage}, ${flags.mau_exceeded}, ${flags.storage_exceeded}, ${flags.bandwidth_exceeded}, ${flags.build_time_exceeded}, COALESCE(${flags.terminal_time_exceeded}::boolean, terminal_time_exceeded))
  `)
}

// New function for cron_stat_org - handles is_good_plan + plan % + exceeded flags
export async function checkPlanStatusOnly(c: Context, orgId: string, drizzleClient: ReturnType<typeof getDrizzleClient>): Promise<void> {
  // This cron task updates plan usage + exceeded flags based on DB state.
  // It must run even when Stripe is not configured (e.g. local tests / on-prem),
  // as it does not require Stripe API calls.
  const org = await getOrgWithCustomerInfo(c, orgId)
  const billingGuard: PlanBillingGuard = {
    productId: org.stripe_info?.product_id,
    priceId: org.stripe_info?.price_id,
  }

  // Trial orgs are limited to their plan like paying orgs: no trial shortcut here.
  const applyPlanStatus = async (): Promise<unknown> => {
    // Calculate plan status and usage
    let planStatus: { is_good_plan: boolean, percentUsage: PlanUsage } | undefined
    try {
      planStatus = await calculatePlanStatusFresh(c, orgId)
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
      const result = await handleOrgNotificationsAndEvents(c, org, orgId, is_good_plan, percentUsage, drizzleClient)
      await updatePlanStatus(org, result, isAbovePlan, percentUsage, drizzleClient, billingGuard)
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
    await withRlsContext(c, servicePrincipal, client => client.query<ReyloRows['queueCronStatOrgForCreditGrant']>(
      `SELECT public.queue_cron_stat_org_for_org(o.id, o.customer_id)
       FROM public.orgs AS o
       WHERE o.id = $1::uuid AND o.customer_id IS NOT NULL`,
      [orgId],
    ))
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
      await checkPlanStatusOnly(c, orgId, getDrizzleClient(pgClient))
    }
    finally {
      closeClient(c, pgClient)
    }
    const rows = await withRlsContext(c, servicePrincipal, client => queryJson<{ is_good_plan: boolean | null }>(client, `
      SELECT si.is_good_plan
      FROM public.orgs AS o
      JOIN public.stripe_info AS si ON si.customer_id = o.customer_id
      WHERE o.id = $1::uuid
      LIMIT 1`, [orgId]))
    stillBlocked = rows[0]?.is_good_plan !== true
    cloudlog({ requestId: c.get('requestId'), message: 'plan status refreshed after credit grant', orgId, stillBlocked })
  }
  catch (error) {
    cloudlogErr({ requestId: c.get('requestId'), message: 'plan status refresh after credit grant failed', orgId, error })
  }
  if (stillBlocked)
    await queueCronStatOrgForCreditGrant(c, orgId)
}

// New function for cron_sync_sub - handles subscription sync + events
export async function syncSubscriptionAndEvents(c: Context, orgId: string, drizzleClient: ReturnType<typeof getDrizzleClient>): Promise<void> {
  if (!isStripeConfigured(c))
    return
  const staleOrg = await getOrgWithCustomerInfo(c, orgId)

  // Sync subscription data with Stripe
  const syncResult = await syncOrgSubscriptionData(c, staleOrg)
  // Reload so trial and plan-entitlement checks see the freshly synced stripe_info.
  const org = await getOrgWithCustomerInfo(c, orgId)

  // Fresh calculation (same as cron_stat_org) because this path persists is_good_plan.
  const { is_good_plan, percentUsage } = await calculatePlanStatusFresh(c, orgId)

  // Handle notifications and events
  const result = await handleOrgNotificationsAndEvents(c, org, orgId, is_good_plan, percentUsage, drizzleClient)
  if (result.exceededFlags)
    await updateExceededFlags(org.customer_id, result.exceededFlags, drizzleClient)
  else if (result.standaloneTerminalExceeded != null && org.customer_id) {
    await drizzleClient.execute(sql`
      UPDATE public.stripe_info SET terminal_time_exceeded = ${result.standaloneTerminalExceeded}
      WHERE customer_id = ${org.customer_id} AND terminal_time_exceeded IS DISTINCT FROM ${result.standaloneTerminalExceeded}
    `)
  }
  // Persist the credit-adjusted eligibility too, so can_use_more does not lag until the next stats run.
  await updateFinalIsGoodPlan(org, result.finalIsGoodPlan, drizzleClient)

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

async function updateFinalIsGoodPlan(org: any, finalIsGoodPlan: boolean, drizzleClient: ReturnType<typeof getDrizzleClient>): Promise<void> {
  if (!org.customer_id)
    return
  await drizzleClient.execute(sql`
    UPDATE public.stripe_info
    SET is_good_plan = ${finalIsGoodPlan}
    WHERE customer_id = ${org.customer_id}
      AND product_id IS NOT DISTINCT FROM ${org.stripe_info?.product_id ?? null}
      AND price_id IS NOT DISTINCT FROM ${org.stripe_info?.price_id ?? null}
      AND is_good_plan IS DISTINCT FROM ${finalIsGoodPlan}
  `)
}
