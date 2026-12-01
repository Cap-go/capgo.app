import type { Context } from 'hono'
import { getEnv } from './utils.ts'

/**
 * File download bandwidth from the zone HTTP analytics (docs/files-bandwidth.md).
 *
 * The Workers cache answers almost every file read before the files handler
 * runs, so a count in the handler misses most downloads. The zones' HTTP
 * analytics (GraphQL httpRequestsAdaptiveGroups) see every eyeball request,
 * cache hit or not: the cron_bandwidth_zone trigger reads each app's daily
 * bytes there, in batches, and writes daily_bandwidth. No per-request work.
 *
 * Bandwidth is display only (unlimited, never billed), so the estimate below
 * (adaptive sampling, a header allowance per response) is good enough.
 * Runtime-safe: no Node imports (Workers and Supabase functions).
 */
export { FILES_BANDWIDTH_ZONE_TAGS, parseZoneBandwidthTags, usesZoneBandwidth, zoneBandwidthTags } from '../plugin_runtime/utils/zoneBandwidthConfig.ts'

/** Producer job size (enqueue_zone_bandwidth_jobs): distinct apps per queue message. */
export const APPS_PER_REQUEST = 40
/** Aliased sub-queries per GraphQL request: 40 aliases risk the 4.5s GraphQL abort. */
export const GRAPHQL_ALIASES_PER_REQUEST = 10
export const ZONE_BANDWIDTH_BUDGET_ERROR = 'zone_analytics_budget_depleted'
export const ZONE_BANDWIDTH_BUDGET_RETRY_SECONDS = 300
/**
 * edgeResponseBytes counts the response headers too (no body bytes in this
 * dataset). Measured ~1,460 bytes on delta reads; 1,500 per request keeps the
 * estimate on the low side, never counting headers.
 */
export const DEFAULT_HEADER_BYTES = 1500
const DAY_MS = 86_400_000

/** The files worker read routes. */
export const FILES_BANDWIDTH_READ_PREFIXES = ['/files/read/attachments/', '/private/files/read/attachments/'] as const
/**
 * Every route whose bytes the files handler counted: the read prefixes and the
 * upload route, which also serves a GET.
 */
export const FILES_BANDWIDTH_PATH_PREFIXES = [...FILES_BANDWIDTH_READ_PREFIXES, '/files/upload/attachments/', '/private/files/upload/attachments/'] as const
/** Hosts of non-production files workers on the same zones: their downloads are not counted. */
export const FILES_BANDWIDTH_EXCLUDED_HOST_SUFFIXES = ['.preprod.capgo.app', '.dev.capgo.app', '.preprod.usecapgo.com', '.dev.usecapgo.com'] as const

/** The token for the zone analytics: it needs Analytics Read (Zone) on every zone of FILES_BANDWIDTH_ZONE_TAGS. */
export function zoneAnalyticsToken(c: Context) {
  return (getEnv(c, 'CF_ZONE_ANALYTICS_TOKEN') || getEnv(c, 'CF_ANALYTICS_TOKEN')).trim()
}

/** App IDs safe inside a GraphQL string and a LIKE pattern (`%` would match anything). */
export function isQueryableAppId(appId: string) {
  return /^[\w.-]{1,255}$/.test(appId)
}

/**
 * An app ID as a literal inside a LIKE pattern: `_` and `%` are wildcards,
 * so each is escaped with `\` (the GraphQL `_like` filter honours it: checked
 * against prod, `\_` matches only a literal underscore). Without it
 * `com.example.a_b` would also match `com.example.aXb`.
 */
export function escapeLike(value: string) {
  return value.replace(/[\\%_]/g, '\\$&')
}

/**
 * An app is queried as an (owner_org, app_id) pair, written `<owner_org>/<app_id>`.
 * The storage path already names the org (`orgs/<owner_org>/apps/<app_id>/`),
 * so each pair's pattern carries the exact org: reads of one org are counted
 * for that org only, also when another org deleted or recreated the same
 * app_id. A fixed org segment also anchors the app ID to the segment
 * parseAppScopedAttachmentPath reads, so a file named
 * `assets/apps/<other app>/main.js` never matches another app.
 */
export function ownedAppKey(ownerOrg: string, appId: string) {
  return `${ownerOrg}/${appId}`
}

export function splitOwnedApp(key: string) {
  const slash = key.indexOf('/')
  return { ownerOrg: key.slice(0, slash), appId: key.slice(slash + 1) }
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

/** An owned-app key safe for the query: a uuid org and a queryable app ID. */
export function isQueryableOwnedApp(key: string) {
  const { ownerOrg, appId } = splitOwnedApp(key)
  return UUID_RE.test(ownerOrg) && isQueryableAppId(appId)
}

/** Paths of one org's app under each counted route (FILES_BANDWIDTH_PATH_PREFIXES). */
export function appPathPatterns(ownerOrg: string, appId: string) {
  return FILES_BANDWIDTH_PATH_PREFIXES.map(prefix => `${prefix}orgs/${escapeLike(ownerOrg.toLowerCase())}/apps/${escapeLike(appId)}/%`)
}

/**
 * A parameter named exactly `device_id` (right after the `?` zone analytics
 * keep, or after an `&`) with a non-empty value: the files handler counted
 * only reads that name a device. `notdevice_id=` and `device_id=&...` are
 * excluded.
 */
// The parameter name is escaped (escapeLike): its `_` would otherwise match any
// character, so `?deviceXid=d` would pass. The `_` after `=` stays a wildcard
// (one value character required).
const DEVICE_PARAM = escapeLike('device_id=')
const likeLiteral = (pattern: string) => JSON.stringify(pattern)
export const DEVICE_ID_QUERY_FILTER = [
  `{ OR: [{ clientRequestQuery_like: ${likeLiteral(`?${DEVICE_PARAM}_%`)} }, { clientRequestQuery_like: ${likeLiteral(`%&${DEVICE_PARAM}_%`)} }] }`,
  `{ clientRequestQuery_notlike: ${likeLiteral(`?${DEVICE_PARAM}&%`)} }`,
  `{ clientRequestQuery_notlike: ${likeLiteral(`%&${DEVICE_PARAM}&%`)} }`,
]

/**
 * Downloads the files handler counted, as far as the dataset can express it:
 * eyeball (no worker subrequest), GET, 200/206, a non-empty device_id in the
 * query (unless the zone cannot filter on it) and no preprod/dev host. The
 * path comes from `pathPatterns`.
 */
export function billableReadFilter(pathPatterns: string[], withDeviceFilter = true) {
  const hosts = FILES_BANDWIDTH_EXCLUDED_HOST_SUFFIXES.map(suffix => `{ clientRequestHTTPHost_notlike: "%${suffix}" }`).join(', ')
  // JSON string escaping is valid GraphQL string escaping: keeps the LIKE escapes' backslashes.
  const paths = pathPatterns.map(pattern => `{ clientRequestPath_like: ${JSON.stringify(pattern)} }`).join(', ')
  const device = withDeviceFilter ? `, ${DEVICE_ID_QUERY_FILTER.join(', ')}` : ''
  // GET only: a HEAD has no body, and its header-only edge bytes, below the
  // per-response allowance, would pull the day's estimate down.
  return `requestSource: "eyeball", clientRequestHTTPMethodName: "GET", edgeResponseStatus_in: [200, 206], AND: [${hosts}${device}], OR: [${paths}]`
}

/** One request: per-day sums of each owned app's file reads, one alias per (owner_org, app_id). */
export function buildAppDaysQuery(zoneTag: string, ownedApps: string[], window: { from: string, to: string }, withDeviceFilter = true) {
  const parts = ownedApps.map((key, index) => {
    if (!isQueryableOwnedApp(key))
      throw new Error(`Unsafe app id at ${index}`)
    const { ownerOrg, appId } = splitOwnedApp(key)
    return `a${index}: httpRequestsAdaptiveGroups(limit: 100, filter: { datetime_geq: "${window.from}", datetime_lt: "${window.to}", ${billableReadFilter(appPathPatterns(ownerOrg, appId), withDeviceFilter)} }) { count sum { edgeResponseBytes } dimensions { date } }`
  })
  return `{ viewer { zones(filter: { zoneTag: "${zoneTag}" }) { ${parts.join(' ')} } } }`
}

export interface ZoneLimits {
  /** settings.httpRequestsAdaptiveGroups.maxDuration, seconds. */
  maxDuration: number
  /** settings.httpRequestsAdaptiveGroups.notOlderThan, seconds (capgo.app: 90 days, usecapgo.com: 31). */
  notOlderThan: number
}

export function buildZoneSettingsQuery(zoneTag: string) {
  return `{ viewer { zones(filter: { zoneTag: "${zoneTag}" }) { settings { httpRequestsAdaptiveGroups { maxDuration notOlderThan } } } } }`
}

export function parseZoneSettingsResponse(json: GraphqlResponse): ZoneLimits {
  const settings = (zoneGroups(json) as unknown as { settings?: { httpRequestsAdaptiveGroups?: ZoneLimits } }).settings?.httpRequestsAdaptiveGroups
  if (!settings?.maxDuration || !settings.notOlderThan)
    throw new Error('GraphQL: no httpRequestsAdaptiveGroups settings for the zone')
  return settings
}

/**
 * Whether the zone still keeps the whole UTC day: it must start after
 * now - notOlderThan (a query reaching further back is refused).
 */
export function zoneKeepsDay(date: string, limits: ZoneLimits, nowMs = Date.now()) {
  const oldestMs = Math.ceil((nowMs - limits.notOlderThan * 1000) / DAY_MS) * DAY_MS
  return Date.parse(`${date}T00:00:00Z`) >= oldestMs
}

/** The zone's plan cannot filter on the query string (usecapgo.com): device_id cannot be checked there. */
export function lacksQueryFilter(json: GraphqlResponse) {
  return Boolean(json.errors?.some(error => /access to the field 'clientrequestquery'/i.test(error.message)))
}

export interface DaySum { count: number, edgeBytes: number }
interface Group { count: number, sum: { edgeResponseBytes: number }, dimensions: { date: string } }
export interface GraphqlResponse { data?: { viewer?: { zones?: Record<string, Group[]>[] } } | null, errors?: { message: string }[] | null }

function zoneGroups(json: GraphqlResponse) {
  if (json.errors?.length)
    throw new Error(`GraphQL: ${json.errors.map(error => error.message).join('; ')}`)
  const zone = json.data?.viewer?.zones?.[0]
  if (!zone)
    throw new Error('GraphQL: no zone in the response (token lacks Analytics Read on it?)')
  return zone
}

function addDay(target: Map<string, DaySum>, group: Group) {
  const day = target.get(group.dimensions.date) ?? { count: 0, edgeBytes: 0 }
  day.count += group.count
  day.edgeBytes += group.sum.edgeResponseBytes
  target.set(group.dimensions.date, day)
}

/** Response of buildAppDaysQuery -> owned app (`<owner_org>/<app_id>`) -> day -> sums, added into `into`. */
export function parseAppDaysResponse(json: GraphqlResponse, appIds: string[], into = new Map<string, Map<string, DaySum>>()) {
  const zone = zoneGroups(json)
  appIds.forEach((appId, index) => {
    const groups = zone[`a${index}`]
    if (!Array.isArray(groups))
      throw new Error(`GraphQL: missing alias a${index}`)
    const days = into.get(appId) ?? new Map<string, DaySum>()
    for (const group of groups)
      addDay(days, group)
    into.set(appId, days)
  })
  return into
}

/** Body bytes estimate: edge bytes minus a header allowance per response, never below zero. */
export function reconstructedBytes(day: DaySum, headerBytes = DEFAULT_HEADER_BYTES) {
  return Math.max(0, Math.round(day.edgeBytes - day.count * headerBytes))
}

/** The GraphQL budget refills every 5 minutes; a depleted one says so in an error. */
export function isBudgetDepleted(json: GraphqlResponse | null, status: number) {
  return status === 429 || Boolean(json?.errors?.some(error => /budget depleted|rate limit/i.test(error.message)))
}

export class ZoneAnalyticsBudgetDepleted extends Error {
  readonly code = ZONE_BANDWIDTH_BUDGET_ERROR
  readonly retryAfterSeconds = ZONE_BANDWIDTH_BUDGET_RETRY_SECONDS
  constructor() {
    super('Zone analytics GraphQL budget depleted')
  }
}

/** [date, date + 1 day) as the ISO instants the GraphQL datetime filters take. */
export function dayWindow(date: string) {
  const start = Date.parse(`${date}T00:00:00Z`)
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !Number.isFinite(start))
    throw new Error(`Invalid date ${date}`)
  return { from: new Date(start).toISOString(), to: new Date(start + DAY_MS).toISOString() }
}

/**
 * Per app_id, the estimated bytes of `date`, summed over every owner org and
 * zone. Apps without reads that day are left out.
 */
/**
 * Daily totals per app. `queriedAppIds` (apps a zone that keeps the day was
 * asked about) get a zero total when they had no reads, so an overwrite
 * replaces an older value instead of leaving it in place.
 */
export function appDayTotals(reads: Map<string, Map<string, DaySum>>, date: string, headerBytes = DEFAULT_HEADER_BYTES, queriedAppIds: Iterable<string> = []) {
  const perApp = new Map<string, DaySum>()
  for (const appId of queriedAppIds)
    perApp.set(appId, { count: 0, edgeBytes: 0 })
  for (const [owned, days] of reads) {
    const day = days.get(date)
    if (!day || day.count <= 0)
      continue
    const { appId } = splitOwnedApp(owned)
    const total = perApp.get(appId) ?? { count: 0, edgeBytes: 0 }
    total.count += day.count
    total.edgeBytes += day.edgeBytes
    perApp.set(appId, total)
  }
  return [...perApp].map(([app_id, day]) => ({ app_id, date, bandwidth: reconstructedBytes(day, headerBytes) }))
    .sort((a, b) => a.app_id.localeCompare(b.app_id))
}

export const ZONE_GRAPHQL_URL = 'https://api.cloudflare.com/client/v4/graphql'
/**
 * The queue consumer aborts a dispatch after 15 s. A max job (`APPS_PER_REQUEST`
 * owner pairs) must need at most three sequential stages per zone on a cold
 * isolate: settings, one parallel wave of every alias-batch query, then one
 * parallel unfiltered retry wave when the zone rejects query-string filters.
 */
const GRAPHQL_TIMEOUT_MS = 4_500
/** Workers allow six connections awaiting response headers per invocation. */
const ZONE_GRAPHQL_MAX_OPEN = 6

let zoneGraphqlInFlight = 0
const zoneGraphqlWaiters: (() => void)[] = []

async function withZoneGraphqlSlot<T>(run: () => Promise<T>): Promise<T> {
  while (zoneGraphqlInFlight >= ZONE_GRAPHQL_MAX_OPEN)
    await new Promise<void>(resolve => zoneGraphqlWaiters.push(resolve))
  zoneGraphqlInFlight++
  try {
    return await run()
  }
  finally {
    zoneGraphqlInFlight--
    const next = zoneGraphqlWaiters.shift()
    if (next)
      next()
  }
}

/**
 * One GraphQL request. Throws on HTTP errors and a depleted budget, so the
 * queue retries the job later; GraphQL errors are returned for the caller
 * (lacksQueryFilter) and thrown by parseAppDaysResponse.
 */
export async function zoneGraphql(token: string, query: string, fetchImpl: typeof fetch = fetch): Promise<GraphqlResponse> {
  return withZoneGraphqlSlot(async () => {
  const response = await fetchImpl(ZONE_GRAPHQL_URL, {
    method: 'POST',
    headers: { 'Authorization': `Bearer ${token}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ query }),
    signal: AbortSignal.timeout(GRAPHQL_TIMEOUT_MS),
  })
  const json = await response.json().catch(() => null) as GraphqlResponse | null
  if (isBudgetDepleted(json, response.status))
    throw new ZoneAnalyticsBudgetDepleted()
  if (!response.ok || !json)
    throw new Error(`Zone analytics GraphQL HTTP ${response.status}`)
  return json
  })
}

/** Per isolate: zones whose plan refused the query string filter, and each zone's retention. */
const zonesWithoutQueryFilter = new Set<string>()
const zoneLimitsCache = new Map<string, ZoneLimits>()

async function zoneLimits(zoneTag: string, token: string, fetchImpl: typeof fetch) {
  let limits = zoneLimitsCache.get(zoneTag)
  if (!limits) {
    limits = parseZoneSettingsResponse(await zoneGraphql(token, buildZoneSettingsQuery(zoneTag), fetchImpl))
    zoneLimitsCache.set(zoneTag, limits)
  }
  return limits
}

/**
 * Bytes of `date` per app_id, from one request per zone (plus, once per
 * isolate, the zone's retention settings, and a second request on a zone that
 * cannot filter on the query string). Zones are read in parallel; each GraphQL
 * call waits for one of six open connection slots before fetch starts its timeout; a
 * zone that no longer keeps the day is skipped (usecapgo.com keeps 31 days); every
 * other zone must answer, else the job throws and the queue retries it.
 */
export async function readZoneBandwidth(zoneTags: string[], token: string, date: string, ownedApps: string[], fetchImpl: typeof fetch = fetch, nowMs = Date.now()) {
  return (await readZoneBandwidthDay(zoneTags, token, date, ownedApps, fetchImpl, nowMs)).rows
}

/**
 * The day's totals, and whether every zone still keeps the day (`complete`).
 * When only some do, the totals miss the expired zones: write them with
 * upsertDailyBandwidth({ neverLower: true }) so stored usage is never erased.
 */
export async function readZoneBandwidthDay(zoneTags: string[], token: string, date: string, ownedApps: string[], fetchImpl: typeof fetch = fetch, nowMs = Date.now()) {
  const window = dayWindow(date)
  const apps = ownedApps.filter(isQueryableOwnedApp)
  if (apps.length === 0)
    return { rows: [], complete: true }
  const reads = new Map<string, Map<string, DaySum>>()
  // Zones that kept the day: with at least one, apps without reads had none there.
  let coveredZones = 0
  await Promise.all(zoneTags.map(async (zoneTag) => {
    if (!zoneKeepsDay(date, await zoneLimits(zoneTag, token, fetchImpl), nowMs))
      return
    coveredZones++
    // At most GRAPHQL_ALIASES_PER_REQUEST aliases per request (the GraphQL node quota);
    // all parts are summed before the caller overwrites the daily totals.
    const parts: string[][] = []
    for (let index = 0; index < apps.length; index += GRAPHQL_ALIASES_PER_REQUEST)
      parts.push(apps.slice(index, index + GRAPHQL_ALIASES_PER_REQUEST))
    // Every alias batch of the zone runs in one wave so pair count cannot add stages.
    await Promise.all(parts.map(async (part) => {
      let withDeviceFilter = !zonesWithoutQueryFilter.has(zoneTag)
      let json = await zoneGraphql(token, buildAppDaysQuery(zoneTag, part, window, withDeviceFilter), fetchImpl)
      if (withDeviceFilter && lacksQueryFilter(json)) {
        // Display only: on such a zone, reads without a device_id (console, CLI) are counted too.
        zonesWithoutQueryFilter.add(zoneTag)
        withDeviceFilter = false
        json = await zoneGraphql(token, buildAppDaysQuery(zoneTag, part, window, withDeviceFilter), fetchImpl)
      }
      parseAppDaysResponse(json, part, reads)
    }))
  }))
  const rows = appDayTotals(reads, date, DEFAULT_HEADER_BYTES, coveredZones > 0 ? apps.map(owned => splitOwnedApp(owned).appId) : [])
  return { rows, complete: coveredZones === zoneTags.length }
}

/** Test hook: forget the per-isolate zone settings. */
export function resetZoneBandwidthCaches() {
  zonesWithoutQueryFilter.clear()
  zoneLimitsCache.clear()
}
