import type { Ref } from 'vue'
import type { OrgPlanUsagePercent } from '~/utils/organizationBilling'
import { onScopeDispose, ref, watch } from 'vue'
import { getPlanUsagePercent } from '~/services/console'
import { useMainStore } from '~/stores/main'

// Usage only moves when the stats cron runs, so one lookup per org every few
// minutes is enough for the navbar warning.
const PLAN_USAGE_CACHE_TTL_MS = 10 * 60 * 1000
const PLAN_USAGE_CACHE_MAX_ENTRIES = 50
// Keyed by `${userId}:${orgId}`: usage needs billing access, so another user
// signing in on the same tab must never see this user's entries.
const planUsageCache = new Map<string, { usage: OrgPlanUsagePercent | null, statsKey: string, expiresAt: number }>()
// The desktop and mobile navbar banners mount together: share one request per org and stats key.
const planUsageInFlight = new Map<string, Promise<OrgPlanUsagePercent | null>>()

function cachePlanUsage(cacheKey: string, statsKey: string, usage: OrgPlanUsagePercent | null) {
  const now = Date.now()
  for (const [key, cached] of planUsageCache) {
    if (cached.expiresAt <= now)
      planUsageCache.delete(key)
  }
  // stats_updated_at is an ISO timestamp: never let an answer for older stats
  // replace one for newer stats that landed first.
  const current = planUsageCache.get(cacheKey)
  if (current && current.statsKey > statsKey)
    return
  if (!current && planUsageCache.size >= PLAN_USAGE_CACHE_MAX_ENTRIES) {
    const oldestKey = planUsageCache.keys().next().value
    if (oldestKey)
      planUsageCache.delete(oldestKey)
  }
  planUsageCache.set(cacheKey, { usage, statsKey, expiresAt: now + PLAN_USAGE_CACHE_TTL_MS })
}

function loadPlanUsage(cacheKey: string, orgId: string, statsKey: string): Promise<OrgPlanUsagePercent | null> {
  const inFlightKey = `${cacheKey}:${statsKey}`
  const pending = planUsageInFlight.get(inFlightKey)
  if (pending)
    return pending
  const request = getPlanUsagePercent(orgId)
    // Members without billing access get no row: they see no usage warning.
    .catch(() => null)
    .then((usage) => {
      cachePlanUsage(cacheKey, statsKey, usage)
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
  const main = useMainStore()
  const usage = ref<OrgPlanUsagePercent | null>(null)
  const userId = () => main.user?.id ?? ''

  async function refresh(force = false) {
    const id = orgId.value
    const uid = userId()
    if (!id || !uid) {
      usage.value = null
      return
    }
    const cacheKey = `${uid}:${id}`
    const key = statsKey.value ?? ''
    const cached = planUsageCache.get(cacheKey)
    if (!force && cached && cached.statsKey === key && cached.expiresAt > Date.now()) {
      usage.value = cached.usage
      return
    }
    const result = await loadPlanUsage(cacheKey, id, key)
    // Ignore a late answer for another user, another org, or older stats.
    if (userId() === uid && orgId.value === id && (statsKey.value ?? '') === key)
      usage.value = result
  }

  watch([orgId, () => main.user?.id], () => {
    usage.value = null
    void refresh()
  }, { immediate: true })
  watch(statsKey, () => void refresh())

  const timer = setInterval(() => void refresh(true), PLAN_USAGE_CACHE_TTL_MS)
  onScopeDispose(() => clearInterval(timer))

  return { usage }
}
