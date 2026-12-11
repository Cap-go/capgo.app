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
 * 2. Deduped monthly threshold notifications (`admins_and_billing` audience)
 * 3. Non-blocking quota metadata attachment for Observe API responses and future
 *    `cron_stat_app` / `cron_stat_org` integration once daily Postgres rollups exist.
 */

export const OBSERVE_QUOTA_THRESHOLDS = [100, 90, 70, 50] as const
export type ObserveQuotaThreshold = (typeof OBSERVE_QUOTA_THRESHOLDS)[number]

export const OBSERVE_QUOTA_ALERT_EVENTS: Record<ObserveQuotaThreshold, string> = {
  50: 'user:observe_usage_50_percent',
  70: 'user:observe_usage_70_percent',
  90: 'user:observe_usage_90_percent',
  100: 'user:observe_usage_100_percent',
}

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

/** Sends a deduped monthly Observe quota threshold alert (50/70/90/100%) when reached. */
export async function notifyObserveQuotaThreshold(
  c: Context,
  orgId: string,
  evaluation: ObserveQuotaEvaluation,
  drizzleClient: ReturnType<typeof getDrizzleClient>,
): Promise<boolean> {
  if (!evaluation.threshold)
    return false

  const eventName = OBSERVE_QUOTA_ALERT_EVENTS[evaluation.threshold]
  const sent = await sendNotifToOrgMembers(
    c,
    eventName,
    'usage_limit',
    {
      metric: 'observe_events',
      metric_percent: evaluation.usagePercent,
      percent: String(evaluation.threshold),
      threshold: evaluation.threshold,
      events_used: evaluation.eventsUsed,
      plan_allowance: evaluation.planAllowance,
      overage_events: evaluation.overageEvents,
      plans_url: getConsolePlansUrl(c, orgId),
    },
    orgId,
    orgId,
    '0 0 1 * *',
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
