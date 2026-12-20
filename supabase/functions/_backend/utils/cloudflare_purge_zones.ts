import type { Context } from 'hono'
import { FILES_ROUTE_ZONE_NAMES, PLUGIN_ROUTE_HOSTS, PLUGIN_ROUTE_ZONE_NAMES } from '../plugin_runtime/utils/pluginRouteHosts.generated.ts'
import { cloudlog, cloudlogErr, serializeError } from './logging.ts'
import { getEnv } from './utils.ts'

const ZONE_LIST_TTL_MS = 60 * 60 * 1000

/** Dedicated purge token, else the account's existing Cloudflare API token. */
export function getPurgeToken(c: Context) {
  return getEnv(c, 'CF_CACHE_PURGE_TOKEN') || getEnv(c, 'CF_ANALYTICS_TOKEN')
}

let zoneListCache: { token: string, zoneIds: string[], expiresAt: number } | null = null

/**
 * True when a Cloudflare zone can hold plugin cache entries: it is named by a
 * plugin route, one of the plugin worker's hostnames sits in it, or the files
 * worker is routed on it (it caches serving policies under the same tags).
 */
export function isPluginZone(zoneName: string, hosts: readonly string[] = PLUGIN_ROUTE_HOSTS, zoneNames: readonly string[] = PLUGIN_ROUTE_ZONE_NAMES, filesZoneNames: readonly string[] = FILES_ROUTE_ZONE_NAMES) {
  const name = zoneName.toLowerCase()
  return zoneNames.includes(name) || filesZoneNames.includes(name) || hosts.some(host => host === name || host.endsWith(`.${name}`))
}

/** Pages through the account zones the token can read and keeps the plugin's zones. */
async function fetchPluginZoneIds(token: string, signal: AbortSignal): Promise<string[]> {
  async function fetchPage(page: number) {
    const response = await fetch(`https://api.cloudflare.com/client/v4/zones?status=active&per_page=50&page=${page}`, {
      headers: { Authorization: `Bearer ${token}` },
      signal,
    })
    if (!response.ok)
      throw new Error(`zone list HTTP ${response.status}`)
    const body = await response.json() as { result?: { id?: string, name?: string }[], result_info?: { total_pages?: number } }
    const totalPages = body.result_info?.total_pages ?? 1
    if (!Number.isSafeInteger(totalPages) || totalPages < 0 || !Array.isArray(body.result))
      throw new Error('Invalid Cloudflare zone list')
    const ids = body.result.filter(zone => zone.id && zone.name && isPluginZone(zone.name)).map(zone => zone.id as string)
    return { ids, totalPages }
  }

  const first = await fetchPage(1)
  const ids = first.ids
  async function fetchBatch(start: number): Promise<void> {
    const length = Math.min(4, first.totalPages - start + 1)
    // Drain every request in the batch before clearing the shared deadline.
    const pages = await Promise.allSettled(Array.from({ length }, (_, index) => fetchPage(start + index)))
    for (const page of pages) {
      if (page.status === 'rejected')
        throw page.reason
      if (page.value.totalPages !== first.totalPages)
        throw new Error('Cloudflare zone page count changed during discovery')
      ids.push(...page.value.ids)
    }
    if (start + length <= first.totalPages)
      await fetchBatch(start + length)
  }
  if (first.totalPages > 1)
    await fetchBatch(2)
  return ids
}

async function discoverZones(token: string) {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), 5000)
  try {
    return await fetchPluginZoneIds(token, controller.signal)
  }
  finally {
    clearTimeout(timer)
  }
}

let zoneListInflight: { token: string, promise: Promise<string[]> } | null = null

/**
 * Zone ids to purge: the explicit override, else the zones of the account
 * the plugin worker is routed on (from cloudflare_workers/plugin/cloudflare.config.ts),
 * looked up once per hour. Concurrent callers share one lookup. A token scoped
 * to all zones purges only those.
 */
export async function resolvePurgeZoneIds(c: Context, token: string, signal?: AbortSignal): Promise<string[]> {
  const override = parseCsv(getEnv(c, 'CF_CACHE_PURGE_ZONE_IDS'))
  if (override.length > 0)
    return override
  if (zoneListCache?.token === token && zoneListCache.expiresAt > Date.now())
    return zoneListCache.zoneIds
  // A caller with its own deadline must not abort a shared lookup.
  if (signal) {
    const ids = await fetchPluginZoneIds(token, signal)
    if (ids.length)
      zoneListCache = { token, zoneIds: ids, expiresAt: Date.now() + ZONE_LIST_TTL_MS }
    return ids
  }
  if (zoneListInflight?.token !== token)
    zoneListInflight = { token, promise: discoverZones(token) }
  const inflight = zoneListInflight

  try {
    const zoneIds = await inflight.promise
    zoneListCache = { token, zoneIds, expiresAt: Date.now() + ZONE_LIST_TTL_MS }
    if (zoneIds.length === 0)
      cloudlog({ requestId: c.get('requestId'), message: 'updates cache purge found no plugin zone for the token' })
    return zoneIds
  }
  catch (error) {
    cloudlogErr({ requestId: c.get('requestId'), message: 'updates cache purge zone discovery failed', error: serializeError(error) })
    return zoneListCache?.token === token ? zoneListCache.zoneIds : []
  }
  finally {
    if (zoneListInflight === inflight)
      zoneListInflight = null
  }
}

/** Test hook. */
export function resetPurgeZoneCache() {
  zoneListCache = null
  zoneListInflight = null
}

export function parseCsv(raw: string): string[] {
  return raw.split(',').map(value => value.trim()).filter(Boolean)
}
