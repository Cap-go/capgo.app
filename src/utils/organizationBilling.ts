import { cycleUsagePaceFactor } from '../../supabase/functions/shared/plan-usage-pace'

/** Org with credits but no active paid plan and no trial left. */
export function isCreditsOnlyOrg(org: {
  paying?: boolean | null
  trial_left?: number | null
  credit_available?: number | null
} | null | undefined): boolean {
  if (!org)
    return false
  return !org.paying && (org.trial_left ?? 0) <= 0 && Number(org.credit_available ?? 0) > 0
}

/**
 * Pace factor for sizing a trial's plan: a trial that used its plan early in the
 * cycle needs a plan sized for the whole cycle at that pace, not the plan it
 * picked at signup. 1 for any org that is not in a running trial.
 */
export function trialUsagePaceFactor(org: {
  paying?: boolean | null
  trial_left?: number | null
  subscription_start?: string | null
  subscription_end?: string | null
} | null | undefined, nowMs = Date.now()): number {
  if (!org || org.paying || (org.trial_left ?? 0) <= 0)
    return 1
  return cycleUsagePaceFactor(org.subscription_start, org.subscription_end, nowMs)
}

/**
 * The billing inputs dashboardPlanFit depends on, as a key that changes only when
 * they do: trial days counting down keep the same key, starting to pay does not.
 */
export function planFitBillingKey(org: Parameters<typeof trialUsagePaceFactor>[0]): string {
  const inTrial = !!org && !org.paying && (org.trial_left ?? 0) > 0
  return `${inTrial}|${org?.subscription_start ?? ''}|${org?.subscription_end ?? ''}`
}

/** How the dashboard sizes the plan suggestion for an org: its current cycle, at the trial's pace. */
export function dashboardPlanFit(org: Parameters<typeof trialUsagePaceFactor>[0]) {
  return { cycleStart: org?.subscription_start ?? null, paceFactor: trialUsagePaceFactor(org) }
}

export type OrgBillingStatusKind
  = 'hidden'
    | 'trial'
    | 'trial_over'
    | 'plan_active'
    | 'using_credits'
    | 'limit_reached'
    | 'limit_reached_credits'
    | 'near_limit'

// 'critical' marks the one state where live updates stop being served, so it
// must not look like the routine trial or near-limit warnings.
export type OrgBillingStatusTone = 'critical' | 'warning' | 'success' | 'neutral' | 'trial'
export type OrgBillingStatusCta = 'go_plans' | 'go_credits' | 'none'

export interface OrgBillingOrg {
  paying?: boolean | null
  trial_left?: number | null
  credit_available?: number | null
  can_use_more?: boolean | null
}

/** Plan metrics with a limit: bandwidth is unlimited on every plan. */
export type PlanUsageMetric = 'mau' | 'storage' | 'build_time'

/** Per-metric percent of the plan used in the current billing cycle. */
export interface OrgPlanUsagePercent {
  mau_percent?: number | null
  storage_percent?: number | null
  build_time_percent?: number | null
}

/** Usage at or above this percent of a plan limit shows the near-limit warning. */
export const NEAR_PLAN_LIMIT_PERCENT = 80

export interface OrgBillingStatus {
  kind: OrgBillingStatusKind
  trialDaysLeft: number
  tone: OrgBillingStatusTone
  cta: OrgBillingStatusCta
  /** True while the org is in its trial, so the UI can word limits as trial limits. */
  inTrial: boolean
  /** Most used plan metric, set for near_limit. */
  usageMetric?: PlanUsageMetric
  /** Rounded down percent of that metric used, set for near_limit. */
  usagePercent?: number
}

const HIDDEN_STATUS: OrgBillingStatus = {
  kind: 'hidden',
  trialDaysLeft: 0,
  tone: 'neutral',
  cta: 'none',
  inTrial: false,
}

/**
 * How close the org is to its plan limits, from its most used metric:
 * 'over' once a metric passed 100%, 'near' from NEAR_PLAN_LIMIT_PERCENT.
 * 'over' gets no warning: only can_use_more says whether the org is blocked.
 */
export function findPlanLimitUsage(usage: OrgPlanUsagePercent | null | undefined): { level: 'near' | 'over', metric: PlanUsageMetric, percent: number } | null {
  if (!usage)
    return null
  const candidates: Array<[PlanUsageMetric, number]> = [
    ['build_time', Number(usage.build_time_percent ?? 0)],
    ['mau', Number(usage.mau_percent ?? 0)],
    ['storage', Number(usage.storage_percent ?? 0)],
  ]
  let highest: { metric: PlanUsageMetric, percent: number } | null = null
  for (const [metric, percent] of candidates) {
    if (!Number.isFinite(percent) || percent < NEAR_PLAN_LIMIT_PERCENT)
      continue
    if (!highest || percent > highest.percent)
      highest = { metric, percent }
  }
  if (!highest)
    return null
  return {
    level: highest.percent > 100 ? 'over' : 'near',
    metric: highest.metric,
    percent: Math.floor(highest.percent),
  }
}

/**
 * Navbar billing state.
 *
 * Trial orgs are stored with stripe_info.status = canceled until they subscribe,
 * so is_canceled must not override an active trial.
 */
export function resolveOrgBillingStatus(
  org: OrgBillingOrg | null | undefined,
  options: {
    stripeEnabled: boolean
    lacksSecurityAccess: boolean
    organizationFailed: boolean
    /** Current-cycle plan usage, when known: drives the near-limit warning. */
    usage?: OrgPlanUsagePercent | null
  },
): OrgBillingStatus {
  if (!options.stripeEnabled || options.lacksSecurityAccess || !org)
    return HIDDEN_STATUS

  const trialDaysLeft = Math.max(org.trial_left ?? 0, 0)
  const paying = !!org.paying
  const inTrial = !paying && trialDaysLeft > 0
  const hasCredits = Number(org.credit_available ?? 0) > 0
  // Credits pay for usage past the plan, so they need no limit warning. Raw
  // usage over 100% is not a block either: credits may already have paid the
  // overage, and can_use_more carries that credit-adjusted eligibility.
  const limitUsage = org.can_use_more !== false && !hasCredits ? findPlanLimitUsage(options.usage) : null
  const nearLimit = limitUsage?.level === 'near' ? limitUsage : null

  if (isCreditsOnlyOrg(org)) {
    return {
      kind: 'using_credits',
      trialDaysLeft,
      tone: 'success',
      cta: 'go_credits',
      inTrial,
    }
  }

  // A trial is limited to its plan like a subscription: once over it (without
  // credits, which keep can_use_more=true), show the limit, not the countdown.
  if (inTrial && org.can_use_more === false) {
    return {
      kind: 'limit_reached',
      trialDaysLeft,
      tone: 'critical',
      cta: 'go_plans',
      inTrial,
    }
  }

  if (inTrial && nearLimit) {
    return {
      kind: 'near_limit',
      trialDaysLeft,
      tone: 'warning',
      cta: 'go_plans',
      inTrial,
      usageMetric: nearLimit.metric,
      usagePercent: nearLimit.percent,
    }
  }

  if (inTrial) {
    return {
      kind: 'trial',
      trialDaysLeft,
      tone: 'trial',
      cta: 'go_plans',
      inTrial,
    }
  }

  if (options.organizationFailed) {
    return {
      kind: 'trial_over',
      trialDaysLeft,
      tone: 'warning',
      cta: 'go_plans',
      inTrial,
    }
  }

  if (paying && !org.can_use_more) {
    // Over-quota paid orgs with remaining credits still have can_use_more=true
    // in get_orgs_v7, so they correctly fall through to plan_active.
    return {
      kind: hasCredits ? 'limit_reached_credits' : 'limit_reached',
      trialDaysLeft,
      tone: hasCredits ? 'warning' : 'critical',
      cta: hasCredits ? 'go_credits' : 'go_plans',
      inTrial,
    }
  }

  if (paying && nearLimit) {
    return {
      kind: 'near_limit',
      trialDaysLeft,
      tone: 'warning',
      cta: 'go_plans',
      inTrial,
      usageMetric: nearLimit.metric,
      usagePercent: nearLimit.percent,
    }
  }

  if (paying) {
    return {
      kind: 'plan_active',
      trialDaysLeft,
      tone: 'success',
      cta: 'none',
      inTrial,
    }
  }

  return {
    kind: 'trial_over',
    trialDaysLeft,
    tone: 'warning',
    cta: 'go_plans',
    inTrial,
  }
}

/** i18n key for the short billing status label shown in the console chrome. */
export function orgBillingStatusLabelKey(kind: OrgBillingStatusKind, inTrial = false): string {
  switch (kind) {
    case 'near_limit':
      return inTrial ? 'trial-limit-almost-reached' : 'plan-limit-almost-reached'
    case 'trial':
      return 'free-trial'
    case 'trial_over':
      return 'trial-over'
    case 'plan_active':
      return 'plan-active'
    case 'using_credits':
    case 'limit_reached_credits':
      return 'using-credits'
    case 'limit_reached':
      return inTrial ? 'trial-limit-reached' : 'plan-limit-reached'
    default:
      return ''
  }
}
