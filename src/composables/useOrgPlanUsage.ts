import type { Ref } from 'vue'
import type { OrgPlanUsagePercent } from '~/utils/organizationBilling'
import { onScopeDispose, ref, watch } from 'vue'
import { getPlanUsagePercent } from '~/services/console'

// Usage only moves when the stats cron runs, so one lookup per org every few
// minutes is enough for the navbar warning.
const PLAN_USAGE_CACHE_TTL_MS = 10 * 60 * 1000
const PLAN_USAGE_CACHE_MAX_ENTRIES = 50
const planUsageCache = new Map<string, { usage: OrgPlanUsagePercent | null, statsKey: string, expiresAt: number }>()
// The desktop and mobile navbar banners mount together: share one request per org.
const planUsageInFlight = new Map<string, Promise<OrgPlanUsagePercent | null>>()

function cachePlanUsage(orgId: string, statsKey: string, usage: OrgPlanUsagePercent | null) {
  const now = Date.now()
  for (const [cachedOrgId, cached] of planUsageCache) {
    if (cached.expiresAt <= now)
      planUsageCache.delete(cachedOrgId)
  }
  if (!planUsageCache.has(orgId) && planUsageCache.size >= PLAN_USAGE_CACHE_MAX_ENTRIES) {
    const oldestOrgId = planUsageCache.keys().next().value
    if (oldestOrgId)
      planUsageCache.delete(oldestOrgId)
  }
  planUsageCache.set(orgId, { usage, statsKey, expiresAt: now + PLAN_USAGE_CACHE_TTL_MS })
}

function loadPlanUsage(orgId: string, statsKey: string): Promise<OrgPlanUsagePercent | null> {
  const inFlightKey = `${orgId}:${statsKey}`
  const pending = planUsageInFlight.get(inFlightKey)
  if (pending)
    return pending
  const request = getPlanUsagePercent(orgId)
    // Members without billing access get no row: they see no usage warning.
    .catch(() => null)
    .then((usage) => {
      cachePlanUsage(orgId, statsKey, usage)
      return usage
    })
    .finally(() => planUsageInFlight.delete(inFlightKey))
  planUsageInFlight.set(inFlightKey, request)
  return request
}

/**
 * Current-cycle plan usage of an org, for the near-limit warning.
 * Pass a null/undefined org id to skip the lookup (for example when the org
 * is already over its limit and the usage cannot change the status).
 * `statsKey` (the org's stats_updated_at) refetches as soon as new stats land;
 * a periodic refresh covers a console left open across stats runs and
 * billing-cycle rollovers.
 */
export function useOrgPlanUsage(
  orgId: Readonly<Ref<string | null | undefined>>,
  statsKey: Readonly<Ref<string | null | undefined>>,
) {
  const usage = ref<OrgPlanUsagePercent | null>(null)

  async function refresh(force = false) {
    const id = orgId.value
    if (!id) {
      usage.value = null
      return
    }
    const key = statsKey.value ?? ''
    const cached = planUsageCache.get(id)
    if (!force && cached && cached.statsKey === key && cached.expiresAt > Date.now()) {
      usage.value = cached.usage
      return
    }
    const result = await loadPlanUsage(id, key)
    // Ignore a late answer for an org the user already switched away from.
    if (orgId.value === id)
      usage.value = result
  }

  watch(orgId, () => {
    usage.value = null
    void refresh()
  }, { immediate: true })
  watch(statsKey, () => void refresh())

  const timer = setInterval(() => void refresh(true), PLAN_USAGE_CACHE_TTL_MS)
  onScopeDispose(() => clearInterval(timer))

  return { usage }
}
