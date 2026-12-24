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
async function runWithAbort(work: () => Promise<boolean>, signal?: AbortSignal): Promise<boolean> {
  if (!signal)
    return work()
  if (signal.aborted)
    return false
  const task = work().catch(() => false)
  let onAbort: (() => void) | undefined
  try {
    return await Promise.race([
      task,
      new Promise<boolean>((resolve) => {
        onAbort = () => resolve(false)
        signal.addEventListener('abort', onAbort, { once: true })
      }),
    ])
  }
  finally {
    if (onAbort)
      signal.removeEventListener('abort', onAbort)
  }
}

export async function purgeOrgPluginCaches(c: Context, orgId: string, signal?: AbortSignal, drainBudgetMs?: number) {
  return runWithAbort(async () => {
    try {
      if (signal?.aborted)
        return false
      if (!await isUpdatesCachePurgeEnabled(c)) {
        cloudlog({ requestId: c.get('requestId'), message: 'Plugin cache purge for org skipped: updates cache purge disabled', orgId })
        return false
      }
      if (signal?.aborted)
        return false
      const appIds = await listOrgAppIds(c, orgId)
      if (!appIds?.length || signal?.aborted)
        return false
      // enqueueUpdatesEdgeCachePurge reports failure as false instead of throwing: keep draining what was queued.
      let allQueued = true
      for (const scope of ['app', 'plugin_state', 'plugin_state_snippet'] as const) {
        if (signal?.aborted)
          return false
        allQueued = await enqueueUpdatesEdgeCachePurge(c, appIds, scope) && allQueued
      }
      if (signal?.aborted)
        return false
      if (hasPurgeTarget(c))
        await nudgeUpdatesCachePurgeDrain(c, { budgetMs: drainBudgetMs, signal })
      if (signal?.aborted)
        return false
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
  }, signal)
}
