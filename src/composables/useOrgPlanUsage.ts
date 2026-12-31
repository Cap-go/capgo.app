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
 * visible tabs poll across stats runs and billing-cycle rollovers. Returning
 * to a hidden tab checks the cache before restarting the poll.
 */
export function useOrgPlanUsage(
  orgId: Readonly<Ref<string | null | undefined>>,
  statsKey: Readonly<Ref<string | null | undefined>>,
) {
  const main = useMainStore()
  const usage = ref<OrgPlanUsagePercent | null>(null)
  const userId = () => main.user?.id ?? ''
  let timer: ReturnType<typeof setTimeout> | undefined

  function refreshWhenVisible(force = false) {
    if (typeof document === 'undefined' || document.visibilityState !== 'hidden')
      void refresh(force)
  }

  const refreshIfDue = () => refreshWhenVisible()

  async function refresh(force = false) {
    clearTimeout(timer)
    const id = orgId.value
    const uid = userId()
    if (!id || !uid) {
      usage.value = null
      return
    }
    const cacheKey = `${uid}:${id}`
    const key = statsKey.value ?? ''
    const cached = planUsageCache.get(cacheKey)
    const now = Date.now()
    if (!force && cached && cached.statsKey === key && cached.expiresAt > now) {
      timer = setTimeout(refreshIfDue, cached.expiresAt - now)
      usage.value = cached.usage
      return
    }
    // Start the next ten minutes here so an overdue resume cannot be followed
    // by a second request at the old poll boundary.
    timer = setTimeout(() => refreshWhenVisible(true), PLAN_USAGE_CACHE_TTL_MS)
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

  if (typeof document !== 'undefined')
    document.addEventListener('visibilitychange', refreshIfDue)
  onScopeDispose(() => {
    clearTimeout(timer)
    if (typeof document !== 'undefined')
      document.removeEventListener('visibilitychange', refreshIfDue)
  })

  return { usage }
}
