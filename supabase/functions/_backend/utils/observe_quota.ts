import type { Context } from 'hono'
import type { getDrizzleClient } from './pg.ts'
import { sendNotifToOrgMembers } from './org_email_notifications.ts'
import { sendEventToTracking } from './tracking.ts'
import { getEnv } from './utils.ts'

/**
 * Capgo Observe event quota evaluation & soft-cap alerting helper.
 *
 * NOTE on Postgres aggregation:
 * `public.plans.observe_events` already holds the monthly included event allowances
 * (Solo: 500k, Maker: 3M, Team: 20M, Enterprise: 600M). However, `cron_stat_app`
 * currently aggregates `daily_mau`, `daily_bandwidth`, `daily_version`, and
 * `daily_storage_hourly` — Observe events are read from Cloudflare Analytics Engine
 * (or `public.stats` on self-host) and are not yet rolled up per org into a Postgres
 * `daily_observe_events` table or `credit_metric_type` enum.
 *
 * This module provides:
 * 1. Pure quota evaluation (50%, 70%, 90%, 100% thresholds + soft-cap overage calculation)
 * 2. Deduped threshold notifications (`admins_and_billing` audience) reusing the existing
 *    Bento `Billing` workflow (`flow_QV3er0mJER3ocR6zOBvDqwKb`, templates 43124 & 43125)
 * 3. Non-blocking quota metadata attachment for Observe API responses and future
 *    `cron_stat_app` / `cron_stat_org` integration once daily Postgres rollups exist.
 */

export const OBSERVE_QUOTA_THRESHOLDS = [100, 90, 70, 50] as const
export type ObserveQuotaThreshold = (typeof OBSERVE_QUOTA_THRESHOLDS)[number]
type ObserveQuotaWarningThreshold = Exclude<ObserveQuotaThreshold, 100>

/**
 * Reuses the existing Bento `Billing` workflow (`flow_QV3er0mJER3ocR6zOBvDqwKb`)
 * warning triggers (template 43124), which render Observe copy when `metric == 'observe_events'`.
 */
export const OBSERVE_QUOTA_ALERT_EVENTS: Record<ObserveQuotaWarningThreshold, string> = {
  50: 'user:usage_50_percent_of_plan',
  70: 'user:usage_70_percent_of_plan',
  90: 'user:usage_90_percent_of_plan',
}

const OBSERVE_PLAN_ORDER = ['Solo', 'Maker', 'Team', 'Enterprise'] as const
type ObservePlanName = (typeof OBSERVE_PLAN_ORDER)[number]

const OBSERVE_DEDUP_SUFFIX = 'observe_events'
const OBSERVE_WARNING_CRON = '0 0 1 * *'
const OBSERVE_OVER_PLAN_CRON = '0 0 * * 1'

export const OBSERVE_EVENTS_FALLBACK_ALLOWANCE: Record<string, number> = {
  Solo: 500_000,
  Maker: 3_000_000,
  Team: 20_000_000,
  Enterprise: 600_000_000,
}

export interface ObserveQuotaEvaluation {
  eventsUsed: number
  planAllowance: number
  usagePercent: number
  threshold: ObserveQuotaThreshold | null
  overageEvents: number
  exceeded: boolean
}

export interface ObserveOverPlanEvent {
  eventName: string
  bestPlan: ObservePlanName
  bestPlanKey: Lowercase<ObservePlanName>
}

export interface ObserveQuotaNotificationOptions {
  planName?: string | null
  isTrial?: boolean
}

/**
 * Resolves the Bento `Billing` workflow over-plan trigger (template 43125)
 * matching `plans.ts` (`user:upgrade_to_*` or `user:enterprise_above_plan`).
 */
export function resolveObserveOverPlanEvent(
  currentPlanName: string | null | undefined,
  eventsUsed: number,
): ObserveOverPlanEvent {
  const normalizedPlan = currentPlanName?.trim().toLowerCase() ?? ''
  const currentIndex = normalizedPlan
    ? OBSERVE_PLAN_ORDER.findIndex(plan => plan.toLowerCase() === normalizedPlan)
    : -1

  if (currentIndex === OBSERVE_PLAN_ORDER.length - 1) {
    return {
      eventName: 'user:enterprise_above_plan',
      bestPlan: 'Enterprise',
      bestPlanKey: 'enterprise',
    }
  }

  const safeUsed = Number.isFinite(eventsUsed) && eventsUsed > 0 ? Math.trunc(eventsUsed) : 0
  // Upgrade triggers in the Bento `Billing` workflow start at Maker (`user:upgrade_to_maker`).
  const candidateStartIndex = currentIndex >= 0 ? currentIndex + 1 : 1
  const candidates = OBSERVE_PLAN_ORDER.slice(candidateStartIndex)
  const bestPlan: ObservePlanName = candidates.find(plan => (OBSERVE_EVENTS_FALLBACK_ALLOWANCE[plan] ?? 0) >= safeUsed)
    ?? 'Enterprise'
  const bestPlanKey = bestPlan.toLowerCase() as Lowercase<ObservePlanName>

  return {
    eventName: `user:upgrade_to_${bestPlanKey}`,
    bestPlan,
    bestPlanKey,
  }
}

export function resolveObservePlanAllowance(plan: { name?: string | null, observe_events?: number | string | null } | null | undefined): number {
  if (!plan)
    return 0
  const raw = Number(plan.observe_events ?? 0)
  if (Number.isFinite(raw) && raw > 0)
    return Math.trunc(raw)
  if (plan.name && Object.hasOwn(OBSERVE_EVENTS_FALLBACK_ALLOWANCE, plan.name))
    return OBSERVE_EVENTS_FALLBACK_ALLOWANCE[plan.name]!
  return 0
}

export function evaluateObserveQuota(eventsUsed: number, planAllowance: number): ObserveQuotaEvaluation {
  const safeUsed = Number.isFinite(eventsUsed) && eventsUsed > 0 ? Math.trunc(eventsUsed) : 0
  const safeAllowance = Number.isFinite(planAllowance) && planAllowance > 0 ? Math.trunc(planAllowance) : 0
  if (safeAllowance <= 0) {
    return {
      eventsUsed: safeUsed,
      planAllowance: 0,
      usagePercent: 0,
      threshold: null,
      overageEvents: 0,
      exceeded: false,
    }
  }
  const usedCount = BigInt(safeUsed)
  const allowanceCount = BigInt(safeAllowance)
  const threshold = OBSERVE_QUOTA_THRESHOLDS.find(value => usedCount * 100n >= allowanceCount * BigInt(value)) ?? null
  const overageEvents = Math.max(0, safeUsed - safeAllowance)
  const exceeded = safeUsed >= safeAllowance
  const usagePercent = Number((usedCount * 10000n) / allowanceCount) / 100
  return {
    eventsUsed: safeUsed,
    planAllowance: safeAllowance,
    usagePercent,
    threshold,
    overageEvents,
    exceeded,
  }
}

function getConsolePlansUrl(c: Context, orgId: string): string | null {
  const base = (getEnv(c, 'WEBAPP_URL') || '').replace(/\/+$/, '')
  return base ? `${base}/settings/organization/plans?oid=${encodeURIComponent(orgId)}` : null
}

/**
 * Sends a deduped Observe quota threshold alert via the existing Bento `Billing` workflow:
 * - 50/70/90%: monthly (`0 0 1 * *`) `user:usage_{50,70,90}_percent_of_plan`
 * - 100%: weekly (`0 0 * * 1`) `user:upgrade_to_{maker,team,enterprise}` or `user:enterprise_above_plan`
 *
 * Uses `${orgId}:observe_events` as the notification `uniq_id` (`varchar(255)`) so Observe
 * alerts are deduped independently from MAU/storage/build_time alerts sharing the same event names.
 */
export async function notifyObserveQuotaThreshold(
  c: Context,
  orgId: string,
  evaluation: ObserveQuotaEvaluation,
  drizzleClient: ReturnType<typeof getDrizzleClient>,
  options?: ObserveQuotaNotificationOptions,
): Promise<boolean> {
  if (!evaluation.threshold)
    return false

  const normalizedPlanName = options?.planName?.trim() || null
  const baseEventData: Record<string, unknown> = {
    metric: 'observe_events',
    metric_percent: evaluation.usagePercent,
    percent: String(evaluation.threshold),
    threshold: evaluation.threshold,
    events_used: evaluation.eventsUsed,
    plan_allowance: evaluation.planAllowance,
    overage_events: evaluation.overageEvents,
    plans_url: getConsolePlansUrl(c, orgId),
    ...(normalizedPlanName ? { plan_name: normalizedPlanName } : {}),
  }

  let eventName: string
  let eventData: Record<string, unknown>
  let cron: string

  if (evaluation.threshold === 100) {
    const overPlan = resolveObserveOverPlanEvent(normalizedPlanName, evaluation.eventsUsed)
    eventName = overPlan.eventName
    cron = OBSERVE_OVER_PLAN_CRON
    eventData = {
      ...baseEventData,
      observe_events_exceeded: 'true',
      best_plan: overPlan.bestPlanKey,
      best_name: overPlan.bestPlan,
      is_trial: options?.isTrial ? 'true' : 'false',
    }
  }
  else {
    eventName = OBSERVE_QUOTA_ALERT_EVENTS[evaluation.threshold]
    cron = OBSERVE_WARNING_CRON
    eventData = {
      ...baseEventData,
      ...(options?.isTrial !== undefined ? { is_trial: options.isTrial ? 'true' : 'false' } : {}),
    }
  }

  const dedupId = `${orgId}:${OBSERVE_DEDUP_SUFFIX}`
  const sent = await sendNotifToOrgMembers(
    c,
    eventName,
    'usage_limit',
    eventData,
    orgId,
    dedupId,
    cron,
    drizzleClient,
    'admins_and_billing',
  )

  const wasSent = sent === true
  if (wasSent) {
    await sendEventToTracking(c, {
      channel: 'usage',
      event: `Observe usage reached ${evaluation.threshold}% of plan allowance`,
      user_id: orgId,
      groups: { organization: orgId },
      tags: {
        metric: 'observe_events',
        metric_percent: evaluation.usagePercent,
        threshold: evaluation.threshold,
        events_used: evaluation.eventsUsed,
        plan_allowance: evaluation.planAllowance,
      },
    }).catch(() => undefined)
  }

  return wasSent
}
