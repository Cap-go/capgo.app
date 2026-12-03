import type { StoredAppleTestNetworks } from '../plugin_runtime/utils/appleTestNetworks.ts'
import { APPLE_TEST_NETWORKS_KV_KEY, APPLE_TEST_NETWORKS_KV_TTL_SECONDS } from '../plugin_runtime/utils/appleTestNetworks.ts'
import { networkKey } from '../plugin_runtime/utils/networkKey.ts'
import { APPLE_PROVIDER_ASNS } from '../plugin_runtime/utils/providerAsns.ts'

/**
 * Finds the Apple networks that App Review and Apple's test devices use, for
 * apps with `block_provider_infra_requests`.
 *
 * Apple's own network (AS714, AS6185) also carries its employees, and
 * ip-api labels their office egress as hosting while it labels the App Review
 * networks as not hosting, so neither the ASN nor ip-api can tell them apart.
 * The traffic can: an App Review network serves the plugin requests of dozens
 * of different apps a day, an office network those of a handful.
 *
 * It reads the last APPLE_TEST_NETWORK_DAYS full UTC days of plugin requests
 * from Apple's ASNs (Cloudflare GraphQL, zone capgo.app) and keeps every /24
 * (IPv4) or /48 (IPv6) that served at least MIN_APPS distinct apps on one day.
 * Only the networks leave this module: no app id is stored or logged.
 *
 * Two callers: the API worker's daily cron (refreshAppleTestNetworks, into
 * PLUGIN_STATE, read by the plugin workers) and
 * scripts/generate-apple-test-networks.ts (the bundled fallback list).
 */
export const APPLE_TEST_NETWORK_DAYS = 7
/** Distinct apps one network must serve on one day. Offices top out around 7, App Review networks serve 40 to 130. */
export const MIN_APPS = 15
const CAPGO_ZONE_ID = '7fe39404d772c5a0b4444f5a0475a586'
const WINDOW_HOURS = 6
const ROW_LIMIT = 10_000
const PLUGIN_PATHS = ['/updates', '/stats', '/channel_self', '/updates/manifest_size', '/plugin/updates', '/plugin/stats', '/plugin/channel_self', '/plugin/updates/manifest_size']
const QUERY = `query($zone:String!,$from:Time!,$to:Time!,$asns:[String!],$paths:[String!],$limit:uint64!){viewer{zones(filter:{zoneTag:$zone}){httpRequestsAdaptiveGroups(limit:$limit,filter:{datetime_geq:$from,datetime_lt:$to,clientAsn_in:$asns,clientRequestPath_in:$paths,userAgent_like:"CapacitorUpdater/%"}){dimensions{clientIP userAgent}}}}}`

export interface PluginRequestRow { clientIP: string, userAgent: string }

/** The app id of a plugin User-Agent: `CapacitorUpdater/8.51.16 (com.example.app) ios/27.2`. */
export function appIdFromUserAgent(userAgent: string): string | null {
  return /^CapacitorUpdater\/\S+ \(([^()\s]+)\)/.exec(userAgent)?.[1] ?? null
}

/** Networks that served at least minApps distinct apps on one of the days. */
export function testNetworks(days: PluginRequestRow[][], minApps = MIN_APPS): string[] {
  const networks = new Set<string>()
  for (const rows of days) {
    const apps = new Map<string, Set<string>>()
    for (const row of rows) {
      const key = networkKey(row.clientIP)
      const appId = appIdFromUserAgent(row.userAgent)
      if (!key || !appId)
        continue
      const set = apps.get(key) ?? new Set<string>()
      set.add(appId)
      apps.set(key, set)
    }
    for (const [key, set] of apps) {
      if (set.size >= minApps)
        networks.add(key)
    }
  }
  return [...networks].sort((a, b) => a.localeCompare(b))
}

async function fetchWindow(token: string, from: Date, to: Date, fetchImpl: typeof fetch): Promise<PluginRequestRow[]> {
  const response = await fetchImpl('https://api.cloudflare.com/client/v4/graphql', {
    method: 'POST',
    headers: { 'Authorization': `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ query: QUERY, variables: { zone: CAPGO_ZONE_ID, from: from.toISOString(), to: to.toISOString(), asns: APPLE_PROVIDER_ASNS.map(String), paths: PLUGIN_PATHS, limit: ROW_LIMIT } }),
  })
  const body = await response.json().catch(() => null) as { data?: { viewer: { zones: { httpRequestsAdaptiveGroups: { dimensions: PluginRequestRow }[] }[] } }, errors?: unknown } | null
  if (!response.ok || !body || body.errors || !body.data)
    throw new Error(`Cloudflare GraphQL failed (HTTP ${response.status}): ${JSON.stringify(body?.errors ?? null)}`)
  const groups = body.data.viewer.zones[0]?.httpRequestsAdaptiveGroups ?? []
  if (groups.length >= ROW_LIMIT)
    throw new Error(`${from.toISOString()}: ${ROW_LIMIT} rows, the window is truncated; lower WINDOW_HOURS`)
  return groups.map(group => group.dimensions)
}

/**
 * The Apple test networks of the APPLE_TEST_NETWORK_DAYS full UTC days before
 * `now`. Throws when none is found: an empty list would silently stop blocking
 * App Review, so callers keep the list they have.
 */
export async function readAppleTestNetworks(token: string, now = new Date(), fetchImpl: typeof fetch = fetch): Promise<StoredAppleTestNetworks> {
  const end = new Date(now)
  end.setUTCHours(0, 0, 0, 0)
  const days: PluginRequestRow[][] = []
  for (let day = APPLE_TEST_NETWORK_DAYS; day >= 1; day--) {
    const rows: PluginRequestRow[] = []
    for (let hour = 0; hour < 24; hour += WINDOW_HOURS) {
      // One query at a time: the zone GraphQL budget is shared with cron_bandwidth_zone.
      const from = new Date(end.getTime() - day * 86_400_000 + hour * 3_600_000)
      rows.push(...await fetchWindow(token, from, new Date(from.getTime() + WINDOW_HOURS * 3_600_000), fetchImpl))
    }
    days.push(rows)
  }
  const networks = testNetworks(days)
  if (networks.length === 0)
    throw new Error(`No Apple network served ${MIN_APPS} apps on one day of the last ${APPLE_TEST_NETWORK_DAYS} (${days.flat().length} rows read)`)
  return { generatedAt: end.toISOString().slice(0, 10), networks }
}

export interface AppleTestNetworksRefreshEnv {
  CF_ANALYTICS_TOKEN?: string
  PLUGIN_STATE?: KVNamespace
}

/**
 * Daily cron of the API worker: writes the current list to PLUGIN_STATE, where
 * the plugin workers read it (appleTestNetworkKeys). The key expires after
 * APPLE_TEST_NETWORKS_KV_TTL_SECONDS, so a refresh that keeps failing falls
 * back to the bundled list instead of an ever older one.
 */
export async function refreshAppleTestNetworks(env: AppleTestNetworksRefreshEnv, now = new Date(), fetchImpl: typeof fetch = fetch) {
  const token = env.CF_ANALYTICS_TOKEN?.trim()
  if (!token)
    throw new Error('CF_ANALYTICS_TOKEN is not set')
  if (!env.PLUGIN_STATE)
    throw new Error('PLUGIN_STATE is not bound')
  const stored = await readAppleTestNetworks(token, now, fetchImpl)
  await env.PLUGIN_STATE.put(APPLE_TEST_NETWORKS_KV_KEY, JSON.stringify(stored), { expirationTtl: APPLE_TEST_NETWORKS_KV_TTL_SECONDS })
  return stored
}
