import type { Context } from 'hono'
import { getRuntimeKey } from 'hono/adapter'
import { getEnv } from './utils.ts'
import { cloudlog, cloudlogErr, serializeError } from './logging.ts'
import { closeClient, getPgClient } from './pg.ts'
import { getPurgeToken, resolvePurgeZoneIds } from './cloudflare_purge_zones.ts'
import { listOrgAppIdsForCachePurge, updatesCachePurgeEnabled } from './queries.generated.ts'

const CLOUDFLARE_API_BASE = 'https://api.cloudflare.com/client/v4'
/** Cloudflare purge_cache by tags accepts at most 100 tags per request. */
const CF_PURGE_TAG_BATCH_SIZE = 100

export function buildOnPremCacheTag(appId: string) {
  return `app-onprem-v2:${appId}`
}

export function buildPlanCacheTag(appId: string) {
  return `app-plan-v2:${appId}`
}

async function purgeByTags(c: Context, tags: string[], signal?: AbortSignal) {
  // Only run on Cloudflare Workers runtime
  if (getRuntimeKey() !== 'workerd') {
    cloudlog({ requestId: c.get('requestId'), message: 'Cloudflare cache purge skipped (not running on Cloudflare Workers)' })
    return 'disabled' as const
  }

  const token = getPurgeToken(c)
  // Hosted workers and explicit zone overrides require a working token.
  // Local/self-hosted workers without a Cloudflare cache have neither.
  if (!token)
    return c.env?.HYPERDRIVE_CAPGO_DIRECT_EU || getEnv(c, 'CF_CACHE_PURGE_ZONE_IDS') ? false : 'disabled' as const
  const zoneIds = await resolvePurgeZoneIds(c, token, signal)
  if (!zoneIds.length)
    return false

  const headers = {
    'Authorization': `Bearer ${token}`,
    'Content-Type': 'application/json',
    'User-Agent': 'Capgo/1.0',
  }

  let succeeded = true
  for (let offset = 0; offset < tags.length; offset += CF_PURGE_TAG_BATCH_SIZE) {
    if (signal?.aborted)
      return false
    const batch = tags.slice(offset, offset + CF_PURGE_TAG_BATCH_SIZE)
    const body = JSON.stringify({ tags: batch })

    await Promise.all(zoneIds.map(async (zoneId) => {
      try {
        const response = await fetch(`${CLOUDFLARE_API_BASE}/zones/${zoneId}/purge_cache`, {
          method: 'POST',
          signal,
          headers,
          body,
        })

        if (!response.ok) {
          succeeded = false
          const error = await response.json().catch(() => null)
          cloudlogErr({ requestId: c.get('requestId'), message: 'Cloudflare cache purge failed', zoneId, status: response.status, error, tagCount: batch.length })
          return
        }

        const result = await response.json().catch(() => null) as { success?: boolean } | null
        if (result?.success !== true) {
          succeeded = false
          cloudlogErr({ requestId: c.get('requestId'), message: 'Cloudflare cache purge returned error', zoneId, result, tagCount: batch.length })
          return
        }

        cloudlog({ requestId: c.get('requestId'), message: 'Cloudflare cache purged by tag', zoneId, tagCount: batch.length, tagOffset: offset })
      }
      catch (error) {
        succeeded = false
        cloudlogErr({ requestId: c.get('requestId'), message: 'Cloudflare cache purge error', zoneId, error: serializeError(error) })
      }
    }))
  }
  return succeeded
}

/**
 * Purge on-prem cache for an app.
 * Call this when an app is created to clear any stale on_premise_app responses.
 */
export async function purgeOnPremCache(c: Context, appId: string) {
  const tags = [buildOnPremCacheTag(appId)]
  await purgeByTags(c, tags)
}

/**
 * Purge plan-upgrade cache for an app.
 * Call this when payment succeeds to clear any stale need_plan_upgrade responses.
 */
export async function purgePlanCache(c: Context, appId: string) {
  const tags = [buildPlanCacheTag(appId)]
  await purgeByTags(c, tags)
}

/**
 * List all app_ids for an org (single SQL via pg — no PostgREST page cap).
 * Uses the primary DB: this runs from Stripe payment-recovery invalidation, not
 * the plugin hot path. Replica lag here would skip tags and leave stale 429s.
 * Plugin endpoints must keep using the read replica exclusively.
 */
export async function listOrgAppIds(c: Context, orgId: string): Promise<string[] | null> {
  const pg = await getPgClient(c)
  try {
    const rows = await listOrgAppIdsForCachePurge.run(pg, { orgId })
    return rows.map(row => row.app_id).filter(Boolean)
  }
  catch (error) {
    cloudlogErr({ requestId: c.get('requestId'), message: 'Failed to fetch apps for org cache purge', orgId, error: serializeError(error) })
    return null
  }
  finally {
    closeClient(c, pg)
  }
}

async function purgeCacheTagsForOrg(
  c: Context,
  orgId: string,
  buildTag: (appId: string) => string,
  logLabel: string,
  signal?: AbortSignal,
) {
  const appIds = await listOrgAppIds(c, orgId)
  if (appIds === null)
    return false

  if (appIds.length === 0) {
    cloudlog({ requestId: c.get('requestId'), message: `No apps found for org ${logLabel} cache purge`, orgId })
    return
  }

  const tags = appIds.map(buildTag)
  cloudlog({ requestId: c.get('requestId'), message: `Purging ${logLabel} cache for org apps`, orgId, appCount: appIds.length, tagBatches: Math.ceil(tags.length / CF_PURGE_TAG_BATCH_SIZE) })
  return purgeByTags(c, tags, signal)
}

/**
 * Purge plan-upgrade cache for all apps in an organization.
 * Call this when a subscription payment succeeds.
 */
export async function purgePlanCacheForOrg(c: Context, orgId: string, signal?: AbortSignal) {
  return purgeCacheTagsForOrg(c, orgId, buildPlanCacheTag, 'plan', signal)
}

/**
 * Purge on-prem cache for all apps in an organization.
 * Call this when a subscription payment succeeds so cancelled→valid apps
 * are not stuck on cached on_premise_app 429s for the full Retry-After TTL.
 */
export async function purgeOnPremCacheForOrg(c: Context, orgId: string, signal?: AbortSignal) {
  return purgeCacheTagsForOrg(c, orgId, buildOnPremCacheTag, 'on-prem', signal)
}

export function purgePlanCacheForApps(c: Context, appIds: string[], signal: AbortSignal) {
  return purgeByTags(c, appIds.map(buildPlanCacheTag), signal)
}

export function purgeOnPremCacheForApps(c: Context, appIds: string[], signal: AbortSignal) {
  return purgeByTags(c, appIds.map(buildOnPremCacheTag), signal)
}

/**
 * Reads the same CAPGO_UPDATES_CACHE_PURGE_ENABLED rollout switch as the stripe_info trigger,
 * so webhook-driven plugin cache purges stop when the switch is off. Fails closed.
 */
export async function isUpdatesCachePurgeEnabled(c: Context): Promise<boolean> {
  const pg = await getPgClient(c)
  try {
    const row = await updatesCachePurgeEnabled.run(pg, {})
    return row?.enabled === true
  }
  catch (error) {
    cloudlogErr({ requestId: c.get('requestId'), message: 'Failed to read updates cache purge rollout switch', error: serializeError(error) })
    return false
  }
  finally {
    closeClient(c, pg)
  }
}
