import type { Context } from 'hono'
import { enqueueUpdatesEdgeCachePurge, hasPurgeTarget, nudgeUpdatesCachePurgeDrain } from '../triggers/updates_cache_purge.ts'
import { isUpdatesCachePurgeEnabled, listOrgAppIds } from './cloudflare_cache_purge.ts'
import { cloudlog, cloudlogErr, serializeError } from './logging.ts'

/**
 * Purges the plugin read caches (updates edge cache and plugin state documents) of every app
 * in an org. A successful charge changes the org plan, and devices must not keep reading the
 * previous plan, which would send a payment notice to an org that just paid. The stripe_info
 * trigger also queues these purges, but only after the replicas and queues catch up, so the
 * webhook asks for them explicitly. Honors the CAPGO_UPDATES_CACHE_PURGE_ENABLED rollout switch
 * like the trigger does. Never throws.
 */
export async function purgeOrgPluginCaches(c: Context, orgId: string) {
  try {
    if (!await isUpdatesCachePurgeEnabled(c)) {
      cloudlog({ requestId: c.get('requestId'), message: 'Plugin cache purge for org skipped: updates cache purge disabled', orgId })
      return false
    }
    const appIds = await listOrgAppIds(c, orgId)
    if (!appIds?.length)
      return false
    // enqueueUpdatesEdgeCachePurge reports failure as false instead of throwing: keep draining what was queued.
    let allQueued = true
    for (const scope of ['app', 'plugin_state', 'plugin_state_snippet'] as const)
      allQueued = await enqueueUpdatesEdgeCachePurge(c, appIds, scope) && allQueued
    if (hasPurgeTarget(c))
      await nudgeUpdatesCachePurgeDrain(c)
    if (!allQueued) {
      cloudlogErr({ requestId: c.get('requestId'), message: 'Plugin cache purge for org was not fully queued', orgId, appCount: appIds.length })
      return false
    }
    cloudlog({ requestId: c.get('requestId'), message: 'Plugin caches purged for org after charge', orgId, appCount: appIds.length })
    return true
  }
  catch (error) {
    cloudlogErr({ requestId: c.get('requestId'), message: 'Plugin cache purge for org failed', orgId, error: serializeError(error) })
    return false
  }
}
