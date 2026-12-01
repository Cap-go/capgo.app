#!/usr/bin/env bun
/**
 * Historical repair of file download bandwidth (docs/files-bandwidth-logpush.md,
 * "Historical repair").
 *
 * Since the files worker served reads from the Workers cache (commit 34133f01cf,
 * PR #2624, 2026-07-07), cache hits (~99% of reads) skipped createStatsBandwidth,
 * so daily_bandwidth holds only the cache misses. This script rebuilds each app's
 * daily file download bytes from the zone HTTP analytics (GraphQL
 * httpRequestsAdaptiveGroups, eyeball 200/206 reads of the attachment paths, on
 * capgo.app and usecapgo.com), compares them with daily_bandwidth, and reports
 * the difference. Zone analytics keep 90 days (`notOlderThan`), so older days
 * cannot be rebuilt here.
 *
 * Dry run (default, read only): writes ./tmp/files_bandwidth_repair.{json,csv}.
 *   bun scripts/repair-files-bandwidth-history.ts [--days=89] [--until=YYYY-MM-DD]
 *     [--logpush-from=<ISO>] [--app-id=<id>] [--header-bytes=1500] [--env-file=...]
 *
 * Apply (DISPLAY ONLY, owner decision: dashboards and usage trends, never
 * billing; still needs the owner's approval of the report):
 *   FILES_BANDWIDTH_REPAIR_CONFIRM=<confirmation printed by the dry run> \
 *     bun scripts/repair-files-bandwidth-history.ts --apply [same options]
 *
 * Apply writes daily_bandwidth_adjustment only, never daily_bandwidth: each
 * written day stores its reconstructed total (keeping a larger earlier one,
 * so repeated applies converge). Charts and the statistics API show
 * GREATEST(daily_bandwidth, repaired_bandwidth) through
 * seed_get_app_metrics_caches; every billing and limit reader keeps reading
 * daily_bandwidth, which stays what Analytics Engine counted.
 *
 * Env: MAIN_SUPABASE_DB_URL (or DATABASE_URL); CLOUDFLARE_API_TOKEN with
 * Analytics Read on both zones, else the wrangler OAuth token
 * (`bunx wrangler whoami` refreshes it).
 */
import type pg from 'pg'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { mkdir, writeFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import process from 'node:process'
import { DEFAULT_ENV_FILE, getArgValue, loadEnv, parsePositiveInteger } from './admin_stripe_backfill_utils.ts'
import { parseFilesBandwidthCutover } from '../supabase/functions/_backend/plugin_runtime/utils/filesBandwidthCutover.ts'
import { FILES_BANDWIDTH_EXCLUDED_HOST_SUFFIXES, FILES_BANDWIDTH_READ_PREFIXES } from '../supabase/functions/_backend/plugin_runtime/utils/filesBandwidthReplay.ts'
import { connectScriptDb, getDatabaseUrl } from './script_db.ts'

export const ZONES = [
  { name: 'capgo.app', tag: '7fe39404d772c5a0b4444f5a0475a586' },
  { name: 'usecapgo.com', tag: 'df17bdd2be16ca09f5232058ce5790ce' },
] as const
/** The files worker started serving Workers cache hits (PR #2624). */
export const AFFECTED_FROM = '2026-07-07'
/**
 * Longest retention of the zones (capgo.app settings.notOlderThan = 7776000 s,
 * 90 days), minus the partial oldest day. Each zone is clipped to its own
 * settings (usecapgo.com: 31 days, 30 per query) by zoneLimits.
 */
export const MAX_DAYS = 89
const MAX_QUERY_DAYS = 32
/** Aliased sub-queries per GraphQL request: 100 exceeds the node quota, 50 passes. */
export const APPS_PER_REQUEST = 40
/**
 * edgeResponseBytes counts the response headers too (no body bytes in this
 * dataset). Measured ~1,460 bytes on delta reads; 1,500 per request keeps the
 * estimate on the low side, never billing headers.
 */
export const DEFAULT_HEADER_BYTES = 1500
const MAX_RETRIES = 12
const OUTPUT_DIR = './tmp'
const SOURCE = 'zone-http-analytics'
/** Printed with every report: what an apply writes and who reads it. */
export const FLOOR_RULE = [
  'Apply rule (display only, never billed): each written day stores reconstructed in daily_bandwidth_adjustment.repaired_bandwidth,',
  'keeping a larger earlier value. daily_bandwidth (billing, limits, overage, credits, emails) is never written.',
  'Dashboards and the statistics API show GREATEST(daily_bandwidth, repaired_bandwidth) (seed_get_app_metrics_caches).',
  'rowsToWrite = days shown higher (rowsToRaise) + days whose repaired total is only stored (floorOnlyRows);',
  'missing = bytes the dashboards gain. The confirmation hashes the exact (app_id, date, repaired_bandwidth) write set.',
].join('\n')
const DAY_MS = 86_400_000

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
 * A repaired app is an (owner_org, app_id) pair, written `<owner_org>/<app_id>`.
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

/**
 * Every route whose bytes the files handler bills: the read prefixes the
 * replay counts, and the upload route, which also serves a GET and which the
 * handler keeps counting after the cutover (it is outside the Logpush job).
 * The repaired floor is the whole day the handler would have billed, so it
 * must hold both: a floor of read bytes only would let GREATEST drop the
 * upload-route bytes Analytics Engine already holds.
 */
export const REPAIR_PATH_PREFIXES = [...FILES_BANDWIDTH_READ_PREFIXES, '/files/upload/attachments/', '/private/files/upload/attachments/'] as const

/** Paths of one org's app under each billed route (REPAIR_PATH_PREFIXES). */
export function appPathPatterns(ownerOrg: string, appId: string) {
  return REPAIR_PATH_PREFIXES.map(prefix => `${prefix}orgs/${escapeLike(ownerOrg.toLowerCase())}/apps/${escapeLike(appId)}/%`)
}

export interface ZoneLimits {
  /** settings.httpRequestsAdaptiveGroups.maxDuration, seconds. */
  maxDuration: number
  /** settings.httpRequestsAdaptiveGroups.notOlderThan, seconds. */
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
 * The zone's part of [from, to): whole UTC days it still keeps (a day must
 * start after now - notOlderThan), and its query window length in days.
 */
export function zoneRange(from: string, to: string, limits: ZoneLimits, nowMs = Date.now()) {
  const oldestMs = Math.ceil((nowMs - limits.notOlderThan * 1000) / DAY_MS) * DAY_MS
  const oldest = new Date(oldestMs).toISOString().slice(0, 10)
  return {
    from: oldest > from ? oldest : from,
    to,
    windowDays: Math.max(1, Math.min(MAX_QUERY_DAYS, Math.floor(limits.maxDuration / 86_400))),
  }
}

/** Whole UTC days [from, to) split into query windows of at most MAX_QUERY_DAYS. */
export function queryWindows(from: string, to: string, maxDays = MAX_QUERY_DAYS) {
  const windows: { from: string, to: string }[] = []
  for (let start = Date.parse(`${from}T00:00:00Z`); start < Date.parse(`${to}T00:00:00Z`);) {
    const end = Math.min(start + maxDays * DAY_MS, Date.parse(`${to}T00:00:00Z`))
    windows.push({ from: new Date(start).toISOString(), to: new Date(end).toISOString() })
    start = end
  }
  return windows
}

/**
 * The predicates of parseFilesBandwidthLine the dataset can express: eyeball
 * (no worker subrequest), 200/206, a non-empty device_id in the query, and no
 * preprod/dev host (isExcludedHost). The path comes from `pathPatterns`.
 */
/**
 * deviceIdOfRequestUri as far as LIKE can express it: a parameter named
 * exactly `device_id` (right after the `?` zone analytics keep, or after an
 * `&`) with a non-empty value. `notdevice_id=` and `device_id=&...` are
 * excluded. Residual differences from the replay, documented in "Historical
 * repair" with their measured size (0 requests over the 89-day window): a whitespace-only
 * or longer-than-128-character value is counted here but refused by the
 * replay, and `?device_id=x&device_id=&...` is excluded here although the
 * replay takes the first value.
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

export function billableReadFilter(pathPatterns: string[], withDeviceFilter = true) {
  const hosts = FILES_BANDWIDTH_EXCLUDED_HOST_SUFFIXES.map(suffix => `{ clientRequestHTTPHost_notlike: "%${suffix}" }`).join(', ')
  // JSON string escaping is valid GraphQL string escaping: keeps the LIKE escapes' backslashes.
  const paths = pathPatterns.map(pattern => `{ clientRequestPath_like: ${JSON.stringify(pattern)} }`).join(', ')
  const device = withDeviceFilter ? `, ${DEVICE_ID_QUERY_FILTER.join(', ')}` : ''
  // GET only: a HEAD has no body (the replay skips zero body bytes), and its header-only
  // edge bytes, below the per-response allowance, would pull the day's estimate down.
  return `requestSource: "eyeball", clientRequestHTTPMethodName: "GET", edgeResponseStatus_in: [200, 206], AND: [${hosts}${device}], OR: [${paths}]`
}

/** One request: per-day sums of each owned app's attachment reads, one alias per (owner_org, app_id). */
export function buildAppDaysQuery(zoneTag: string, ownedApps: string[], window: { from: string, to: string }) {
  const parts = ownedApps.map((key, index) => {
    if (!isQueryableOwnedApp(key))
      throw new Error(`Unsafe app id at ${index}`)
    const { ownerOrg, appId } = splitOwnedApp(key)
    return `a${index}: httpRequestsAdaptiveGroups(limit: 100, filter: { datetime_geq: "${window.from}", datetime_lt: "${window.to}", ${billableReadFilter(appPathPatterns(ownerOrg, appId))} }) { count sum { edgeResponseBytes } dimensions { date } }`
  })
  return `{ viewer { zones(filter: { zoneTag: "${zoneTag}" }) { ${parts.join(' ')} } } }`
}

/** Per-day sums of every attachment read of the zone: the coverage check. */
/**
 * Every character the replay's `.trim()` removes (deviceIdOfRequestUri):
 * ECMAScript WhiteSpace and LineTerminator. A device_id made only of these is
 * empty to the replay.
 */
export const TRIM_WHITESPACE = [
  '\t', '\n', '\v', '\f', '\r', ' ', '\u00A0', '\u1680',
  '\u2000', '\u2001', '\u2002', '\u2003', '\u2004', '\u2005', '\u2006', '\u2007', '\u2008', '\u2009', '\u200A',
  '\u2028', '\u2029', '\u202F', '\u205F', '\u3000', '\uFEFF',
] as const

/**
 * How a TRIM_WHITESPACE character can start a device_id value in the raw
 * query zone analytics keep: `+` (form-encoded space), its percent-encoded
 * UTF-8 bytes in every hex case combination, and the raw character.
 */
/** Every upper/lower combination of the hex letters A-F in a percent-encoded string. */
export function hexCaseVariants(encoded: string) {
  let variants = ['']
  for (let index = 0; index < encoded.length; index++) {
    const char = encoded[index]!
    const inEscape = (encoded[index - 1] === '%' || encoded[index - 2] === '%') && /[A-F]/i.test(char)
    variants = inEscape
      ? variants.flatMap(prefix => [prefix + char.toUpperCase(), prefix + char.toLowerCase()])
      : variants.map(prefix => prefix + char)
  }
  return variants
}

export function whitespaceQueryForms(chars: readonly string[] = TRIM_WHITESPACE) {
  const forms = new Set<string>()
  for (const char of chars) {
    if (char === ' ')
      forms.add('+')
    const encoded = encodeURIComponent(char) === char
      ? `%${char.charCodeAt(0).toString(16).padStart(2, '0').toUpperCase()}`
      : encodeURIComponent(char)
    // The zone LIKE is case-sensitive (checked live: `/FILES/READ/...` matches nothing), and a
    // client may mix hex cases (`%c2%A0`): every case combination of the hex letters.
    for (const form of hexCaseVariants(encoded.toUpperCase()))
      forms.add(form)
    forms.add(char)
  }
  return [...forms]
}

const WHITESPACE_QUERY_FORMS = whitespaceQueryForms()

/**
 * The device_id cases where the repair and the replay disagree, counted on
 * every run (reported as `unverifiable`, never fixed up): the repair counts
 * a whitespace-only value and one longer than 128 characters (an upper
 * bound: 129 characters after `device_id=`), which the replay refuses; it
 * excludes `?device_id=x&device_id=&...`, which the replay accepts.
 */
export const DEVICE_ID_RESIDUALS: Record<string, string> = {
  whitespace: `{ OR: [${WHITESPACE_QUERY_FORMS.flatMap(space => [`{ clientRequestQuery_like: ${likeLiteral(`?${DEVICE_PARAM}${escapeLike(space)}%`)} }`, `{ clientRequestQuery_like: ${likeLiteral(`%&${DEVICE_PARAM}${escapeLike(space)}%`)} }`]).join(', ')}] }`,
  over128: `{ OR: [{ clientRequestQuery_like: ${likeLiteral(`?${DEVICE_PARAM}${'_'.repeat(129)}%`)} }, { clientRequestQuery_like: ${likeLiteral(`%&${DEVICE_PARAM}${'_'.repeat(129)}%`)} }] }`,
  laterEmpty: `{ clientRequestQuery_like: ${likeLiteral(`%${DEVICE_PARAM}_%&${DEVICE_PARAM}&%`)} }`,
}

/** One request: the zone's DEVICE_ID_RESIDUALS totals over a window, on the billable routes. */
export function buildResidualsQuery(zoneTag: string, window: { from: string, to: string }) {
  const parts = Object.entries(DEVICE_ID_RESIDUALS).map(([name, filter]) => `${name}: httpRequestsAdaptiveGroups(limit: 1, filter: { datetime_geq: "${window.from}", datetime_lt: "${window.to}", ${billableReadFilter(REPAIR_PATH_PREFIXES.map(prefix => `${prefix}%`), false).replace('AND: [', `AND: [${filter}, `)} }) { count sum { edgeResponseBytes } }`)
  return `{ viewer { zones(filter: { zoneTag: "${zoneTag}" }) { ${parts.join(' ')} } } }`
}

/** Response of buildResidualsQuery -> totals per case, added into `into`. */
export function parseResidualsResponse(json: GraphqlResponse, into: Record<string, DaySum> = {}) {
  const zone = zoneGroups(json)
  for (const name of Object.keys(DEVICE_ID_RESIDUALS)) {
    const total = into[name] ?? { count: 0, edgeBytes: 0 }
    for (const group of zone[name] ?? []) {
      total.count += group.count
      total.edgeBytes += group.sum.edgeResponseBytes
    }
    into[name] = total
  }
  return into
}

export function buildZoneDaysQuery(zoneTag: string, window: { from: string, to: string }, withDeviceFilter = true) {
  return `{ viewer { zones(filter: { zoneTag: "${zoneTag}" }) { all: httpRequestsAdaptiveGroups(limit: 100, filter: { datetime_geq: "${window.from}", datetime_lt: "${window.to}", ${billableReadFilter(REPAIR_PATH_PREFIXES.map(prefix => `${prefix}%`), withDeviceFilter)} }) { count sum { edgeResponseBytes } dimensions { date } } } } }`
}

/** The zone's plan cannot filter on the query string (usecapgo.com): device_id cannot be checked there. */
export function lacksQueryFilter(json: GraphqlResponse) {
  return Boolean(json.errors?.some(error => /access to the field 'clientrequestquery'/i.test(error.message)))
}

export interface DaySum { count: number, edgeBytes: number }
interface Group { count: number, sum: { edgeResponseBytes: number }, dimensions: { date: string } }
interface GraphqlResponse { data?: { viewer?: { zones?: Record<string, Group[]>[] } } | null, errors?: { message: string }[] | null }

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

export function parseZoneDaysResponse(json: GraphqlResponse, into = new Map<string, DaySum>()) {
  for (const group of zoneGroups(json).all ?? [])
    addDay(into, group)
  return into
}

/** Body bytes estimate: edge bytes minus a header allowance per response, never below zero. */
export function reconstructedBytes(day: DaySum, headerBytes = DEFAULT_HEADER_BYTES) {
  return Math.max(0, Math.round(day.edgeBytes - day.count * headerBytes))
}

export interface RepairRow {
  app_id: string
  /** The org whose paths these reads were on, and which the repair is stored for. */
  owner_org: string
  date: string
  requests: number
  edge_bytes: number
  reconstructed: number
  /** What the org's dashboard shows today: GREATEST(daily_bandwidth, floor). */
  recorded: number
  /** Repaired total an earlier apply stored (daily_bandwidth_adjustment.repaired_bandwidth). */
  floor: number
  /** Bytes the day lacks to reach the reconstruction; never negative. */
  missing: number
}

/**
 * Rows of every owned app and day with reads. `recorded` is keyed
 * `<app_id>|<date>` (daily_bandwidth is per app), `adjusted` and `reads` by
 * owned app (`<owner_org>/<app_id>`). After an apply a day is at its
 * reconstruction, so a rerun finds nothing missing.
 */
export function buildRepairRows(
  reads: Map<string, Map<string, DaySum>>,
  recorded: Map<string, number>,
  adjusted: Map<string, number>,
  headerBytes = DEFAULT_HEADER_BYTES,
) {
  const rows: RepairRow[] = []
  for (const [owned, days] of reads) {
    const { ownerOrg, appId } = splitOwnedApp(owned)
    for (const [date, day] of days) {
      const floor = adjusted.get(`${owned}|${date}`) ?? 0
      // The display read shows a repaired day at its floor or above.
      const recordedBytes = Math.max(recorded.get(`${appId}|${date}`) ?? 0, floor)
      const reconstructed = reconstructedBytes(day, headerBytes)
      rows.push({ app_id: appId, owner_org: ownerOrg, date, requests: day.count, edge_bytes: day.edgeBytes, reconstructed, recorded: recordedBytes, floor, missing: Math.max(0, reconstructed - recordedBytes) })
    }
  }
  return rows.sort((a, b) => a.date.localeCompare(b.date) || a.app_id.localeCompare(b.app_id) || a.owner_org.localeCompare(b.owner_org))
}

/**
 * Rows an apply writes: every day whose reconstruction is above its stored
 * floor, also when the day already holds more (missing = 0). Its floor is
 * then still stored, so a later lower Analytics Engine total cannot take the
 * day below the reconstruction.
 */
export function rowsToWrite(rows: RepairRow[]) {
  return rows.filter(row => row.reconstructed > row.floor)
}

export function summarize(rows: RepairRow[], zoneTotals: Map<string, DaySum>, headerBytes = DEFAULT_HEADER_BYTES) {
  const days = [...new Set(rows.map(row => row.date))].sort()
  const byApp = new Map<string, number>()
  for (const row of rows)
    byApp.set(ownedAppKey(row.owner_org, row.app_id), (byApp.get(ownedAppKey(row.owner_org, row.app_id)) ?? 0) + row.missing)
  const sum = (pick: (row: RepairRow) => number) => rows.reduce((total, row) => total + pick(row), 0)
  const zoneReconstructed = [...zoneTotals.values()].reduce((total, day) => total + reconstructedBytes(day, headerBytes), 0)
  const missing = sum(row => row.missing)
  return {
    days: days.length,
    firstDay: days[0] ?? null,
    lastDay: days.at(-1) ?? null,
    apps: byApp.size,
    appsToRaise: [...byApp.values()].filter(bytes => bytes > 0).length,
    rowsToRaise: rows.filter(row => row.missing > 0).length,
    /** Days whose floor is stored or raised without raising the day itself. */
    floorOnlyRows: rows.filter(row => row.missing === 0 && row.reconstructed > row.floor).length,
    rowsToWrite: rowsToWrite(rows).length,
    requests: sum(row => row.requests),
    reconstructed: sum(row => row.reconstructed),
    recorded: sum(row => row.recorded),
    missing,
    /** Zone-wide reads the per-app queries did not attribute (apps outside the candidates, unparseable paths). */
    unattributed: Math.max(0, zoneReconstructed - sum(row => row.reconstructed)),
    /** Largest per-app totals to add, without app IDs (public reports). */
    topMissing: [...byApp.values()].sort((a, b) => b - a).slice(0, 10),
    confirmation: applyConfirmation(rows),
  }
}

/**
 * Binds the approval to the exact write set: the row count and the first 12
 * hex characters of SHA-256 over every written (owner_org, app_id, date,
 * value), sorted.
 * A different allocation with the same totals gives another token.
 */
export function applyConfirmation(rows: RepairRow[]) {
  const writes = rowsToWrite(rows)
    .map(row => `${row.owner_org}\t${row.app_id}\t${row.date}\t${row.reconstructed}`)
    .sort((a, b) => (a < b ? -1 : a > b ? 1 : 0))
  return `apply-${writes.length}-${createHash('sha256').update(writes.join('\n')).digest('hex').slice(0, 12)}`
}

export function toCsv(rows: RepairRow[]) {
  const header = 'owner_org,app_id,date,requests,edge_bytes,reconstructed,recorded,floor,missing'
  return `${[header, ...rows.map(row => [row.owner_org, row.app_id, row.date, row.requests, row.edge_bytes, row.reconstructed, row.recorded, row.floor, row.missing].join(','))].join('\n')}\n`
}

/** Last whole day to repair (exclusive end): yesterday's end, and never the day of the Logpush cutover or later. */
export function repairEnd(today: string, logpushFrom: string | null) {
  if (!logpushFrom)
    return today
  // Same parser as the workers: ISO with a time zone, or unix seconds.
  const fromMs = parseFilesBandwidthCutover(logpushFrom)
  if (fromMs === null)
    throw new Error('Invalid --logpush-from')
  // The cutover day mixes handler and replay counts: stop before it.
  const fromDay = new Date(fromMs).toISOString().slice(0, 10)
  return fromDay < today ? fromDay : today
}

/** The wrangler OAuth token lasts about an hour: a 401 refreshes it once (`wrangler whoami`). */
let refreshOAuthToken: (() => string) | null = null

function cloudflareToken(env: Record<string, string | undefined>) {
  const token = env.CLOUDFLARE_API_TOKEN?.trim()
  if (token)
    return token
  refreshOAuthToken = () => {
    spawnSync('bunx', ['wrangler', 'whoami'], { stdio: 'ignore' })
    return readOAuthToken()
  }
  return readOAuthToken()
}

function readOAuthToken() {
  const config = `${homedir()}/Library/Preferences/.wrangler/config/default.toml`
  const fallback = `${homedir()}/.config/.wrangler/config/default.toml`
  const path = [config, fallback].find(existsSync)
  const match = path ? /^oauth_token\s*=\s*"([^"]+)"/m.exec(readFileSync(path, 'utf8')) : null
  if (!match)
    throw new Error('Missing CLOUDFLARE_API_TOKEN (or run `bunx wrangler login`)')
  return match[1]!
}

/** The GraphQL budget refills every 5 minutes; a depleted one says so in an error. */
export function isBudgetDepleted(json: GraphqlResponse | null, status: number) {
  return status === 429 || Boolean(json?.errors?.some(error => /budget depleted|rate limit/i.test(error.message)))
}

const BUDGET_WAIT_MS = 5 * 60_000 + 10_000
const CACHE_FILE = `${OUTPUT_DIR}/files_bandwidth_repair_cache.json`
/** Answers already fetched (by query), so a run stopped by the budget resumes where it was. */
let responseCache: Record<string, GraphqlResponse> = {}

async function loadResponseCache() {
  if (existsSync(CACHE_FILE))
    responseCache = JSON.parse(readFileSync(CACHE_FILE, 'utf8')) as Record<string, GraphqlResponse>
}

let currentToken = ''

async function graphql(token: string, query: string): Promise<GraphqlResponse> {
  if (!currentToken)
    currentToken = token
  const cached = responseCache[query]
  if (cached)
    return cached
  for (let attempt = 0; ; attempt++) {
    const response = await fetch('https://api.cloudflare.com/client/v4/graphql', {
      method: 'POST',
      headers: { 'Authorization': `Bearer ${currentToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ query }),
    })
    const json = await response.json().catch(() => null) as GraphqlResponse | null
    if (isBudgetDepleted(json, response.status) && attempt < MAX_RETRIES) {
      process.stdout.write(' (GraphQL budget depleted, waiting 5 minutes)')
      await new Promise(resolve => setTimeout(resolve, BUDGET_WAIT_MS))
      continue
    }
    if (response.status === 401 && refreshOAuthToken && attempt < MAX_RETRIES) {
      currentToken = refreshOAuthToken()
      continue
    }
    if (!response.ok || !json)
      throw new Error(`GraphQL HTTP ${response.status}`)
    if (!json.errors?.length) {
      responseCache[query] = json
      await writeFile(CACHE_FILE, JSON.stringify(responseCache))
    }
    return json
  }
}

/** Every (app_id, owner_org) pair the repair may store rows for: live apps and deleted_apps rows. */
export const OWNER_PAIRS_SQL = `SELECT apps.app_id, apps.owner_org FROM public.apps
  UNION SELECT deleted_apps.app_id, deleted_apps.owner_org FROM public.deleted_apps`

/**
 * Every org that owned an app with usage (MAU or bandwidth) in the window, as
 * owned-app keys: the live owner and every deleted_apps owner of the app_id,
 * so reads of an app deleted and recreated by another org stay with the org
 * whose paths they were on. Reads of other apps and orgs show up as
 * `unattributed` in the summary.
 */
async function readCandidateOwnedApps(db: pg.Client, from: string, to: string, onlyApp: string | null) {
  const { rows } = await db.query<{ app_id: string, owner_org: string }>(
    `SELECT DISTINCT owners.app_id, owners.owner_org::text AS owner_org
     FROM (${OWNER_PAIRS_SQL}) AS owners
     WHERE ($3::varchar IS NOT NULL AND owners.app_id = $3::varchar)
        OR ($3::varchar IS NULL AND owners.app_id IN (
          SELECT app_id FROM public.daily_bandwidth WHERE date >= $1::date AND date < $2::date
          UNION SELECT app_id FROM public.daily_mau WHERE date >= $1::date AND date < $2::date))`,
    [from, to, onlyApp],
  )
  return rows.map(row => ownedAppKey(row.owner_org, row.app_id))
}

async function readDays(db: pg.Client, table: 'daily_bandwidth' | 'daily_bandwidth_adjustment', from: string, to: string) {
  const values = new Map<string, number>()
  if (table === 'daily_bandwidth_adjustment') {
    const { rows } = await db.query<{ exists: boolean }>(`SELECT to_regclass('public.daily_bandwidth_adjustment') IS NOT NULL AS exists`)
    if (!rows[0]?.exists)
      return { values, exists: false }
  }
  // daily_bandwidth is per app; a repair row belongs to one org (`<owner_org>/<app_id>|<date>`).
  const { rows } = await db.query<{ key: string, date: string, bandwidth: number }>(
    table === 'daily_bandwidth'
      ? `SELECT app_id AS key, date::text AS date, bandwidth FROM public.daily_bandwidth WHERE date >= $1::date AND date < $2::date`
      : `SELECT dba.owner_org::text || '/' || dba.app_id AS key, dba.date::text AS date, dba.repaired_bandwidth AS bandwidth
         FROM public.daily_bandwidth_adjustment dba
         WHERE dba.date >= $1::date AND dba.date < $2::date`,
    [from, to],
  )
  for (const row of rows)
    values.set(`${row.key}|${row.date}`, Number(row.bandwidth))
  return { values, exists: true }
}

/**
 * One apply batch, inside the caller's transaction. It first locks the owner
 * rows of the batch's apps (FOR SHARE), so a concurrent delete_old_deleted_apps
 * waits for the commit and then purges these rows too. It then inserts each
 * row under the org whose paths its reads were on, and only when that
 * (app_id, owner_org) pair still exists in public.apps or public.deleted_apps,
 * in one INSERT ... SELECT. A row whose pair is gone (purged before the apply)
 * is skipped and reported, never left behind unpurgeable.
 */
export async function applyRepairBatch(client: Pick<pg.Client, 'query'>, changes: Pick<RepairRow, 'app_id' | 'owner_org' | 'date' | 'reconstructed'>[]) {
  const appIds = [...new Set(changes.map(row => row.app_id))]
  await client.query('SELECT 1 FROM public.apps WHERE app_id = ANY($1::varchar[]) FOR SHARE', [appIds])
  await client.query('SELECT 1 FROM public.deleted_apps WHERE app_id = ANY($1::varchar[]) FOR SHARE', [appIds])
  const batch = JSON.stringify(changes.map(row => ({ app_id: row.app_id, owner_org: row.owner_org, date: row.date, total: row.reconstructed })))
  // Display only: daily_bandwidth (billing) is never written. A lower reconstruction keeps the earlier value.
  const { rows: written } = await client.query<{ app_id: string, owner_org: string, date: string }>(
    `INSERT INTO public.daily_bandwidth_adjustment (app_id, owner_org, date, repaired_bandwidth, source)
     SELECT r.app_id, r.owner_org, r.date, r.total, $2 FROM pg_catalog.jsonb_to_recordset($1::jsonb) AS r(app_id varchar, owner_org uuid, date date, total bigint)
     WHERE EXISTS (SELECT 1 FROM (${OWNER_PAIRS_SQL}) AS owners WHERE owners.app_id = r.app_id AND owners.owner_org = r.owner_org)
     ON CONFLICT (app_id, owner_org, date) DO UPDATE SET repaired_bandwidth = GREATEST(public.daily_bandwidth_adjustment.repaired_bandwidth, EXCLUDED.repaired_bandwidth), source = EXCLUDED.source, created_at = now()
     RETURNING app_id, owner_org::text AS owner_org, date::text AS date`,
    [batch, SOURCE],
  )
  const done = new Set(written.map(row => `${row.owner_org}/${row.app_id}|${row.date}`))
  const skipped = changes
    .filter(row => !done.has(`${row.owner_org.toLowerCase()}/${row.app_id}|${row.date}`))
    .map(row => ({ app_id: row.app_id, owner_org: row.owner_org, date: row.date }))
  return { written: written.length, skipped }
}

async function applyRepair(client: pg.Client, rows: RepairRow[]) {
  const changes = rowsToWrite(rows)
  let written = 0
  const skipped: { app_id: string, owner_org: string, date: string }[] = []
  try {
    await client.query('BEGIN')
    await client.query(`SET LOCAL statement_timeout = '60s'`)
    for (let index = 0; index < changes.length; index += 1000) {
      const result = await applyRepairBatch(client, changes.slice(index, index + 1000))
      written += result.written
      skipped.push(...result.skipped)
    }
    // Charts read a per-org cache built without the repair: drop it for the orgs of these apps.
    await client.query(
      `DELETE FROM public.app_metrics_cache WHERE org_id IN (
         SELECT owner_org FROM public.apps WHERE app_id = ANY($1::varchar[])
         UNION SELECT owner_org FROM public.deleted_apps WHERE app_id = ANY($1::varchar[]))`,
      [[...new Set(changes.map(row => row.app_id))]],
    )
    await client.query('COMMIT')
  }
  catch (error) {
    await client.query('ROLLBACK').catch(() => undefined)
    throw error
  }
  if (skipped.length > 0) {
    // App IDs stay in the local report only; the console shows counts.
    await writeFile(`${OUTPUT_DIR}/files_bandwidth_repair_skipped.json`, `${JSON.stringify(skipped, null, 2)}\n`)
    console.log(`Skipped ${skipped.length} app days of ${new Set(skipped.map(row => row.app_id)).size} apps with no owner left (purged): ${OUTPUT_DIR}/files_bandwidth_repair_skipped.json`)
  }
  return written
}

async function main() {
  const args = process.argv.slice(2)
  const apply = args.includes('--apply')
  const env = { ...await loadEnv(getArgValue(args, '--env-file') ?? DEFAULT_ENV_FILE), ...process.env }
  const days = Math.min(parsePositiveInteger(getArgValue(args, '--days'), '--days', MAX_DAYS), MAX_DAYS)
  const headerBytes = parsePositiveInteger(getArgValue(args, '--header-bytes'), '--header-bytes', DEFAULT_HEADER_BYTES)
  const today = getArgValue(args, '--until') ?? new Date().toISOString().slice(0, 10)
  const to = repairEnd(today, getArgValue(args, '--logpush-from') ?? env.FILES_BANDWIDTH_LOGPUSH_FROM ?? null)
  const oldest = new Date(Date.parse(`${today}T00:00:00Z`) - days * DAY_MS).toISOString().slice(0, 10)
  const from = oldest > AFFECTED_FROM ? oldest : AFFECTED_FROM
  const onlyApp = getArgValue(args, '--app-id')
  const token = cloudflareToken(env)
  await mkdir(OUTPUT_DIR, { recursive: true })
  await loadResponseCache()
  const db = await connectScriptDb(getDatabaseUrl(env))
  // Reads run in one read-only transaction (a dry run can never write); apply commits separately.
  await db.query(`BEGIN READ ONLY`)
  await db.query(`SET LOCAL statement_timeout = '20s'`)
  await db.query(`SET LOCAL lock_timeout = '1s'`)
  try {
    console.log(`${apply ? 'Apply' : 'Dry run'}: ${from} to ${to} (exclusive). Unrecoverable: ${AFFECTED_FROM} to ${oldest} (zone analytics retention).`)
    const known = await readCandidateOwnedApps(db, from, to, onlyApp)
    // --app-id must name an app the repair can store rows for: live, or still in deleted_apps.
    if (onlyApp && known.length === 0)
      throw new Error('--app-id names no app in public.apps or public.deleted_apps')
    // Patterns match each (owner_org, app_id) exactly, so --app-id cannot pull in another app's or org's reads.
    const apps = known.filter(isQueryableOwnedApp)
    const recorded = await readDays(db, 'daily_bandwidth', from, to)
    const adjusted = await readDays(db, 'daily_bandwidth_adjustment', from, to)
    // Never hold the transaction open through the analytics queries.
    await db.query('ROLLBACK')
    console.log(`${apps.length} (org, app) pairs to query (${known.length - apps.length} unsafe app IDs left out)`)

    const reads = new Map<string, Map<string, DaySum>>()
    const zoneTotals = new Map<string, DaySum>()
    /**
     * Per zone: the days read, its billable reads, and, on a zone that cannot
     * filter on device_id, the file reads that therefore stay unrecoverable.
     */
    const coverage: Record<string, { from: string, to: string, requests: number, unverifiableRequests?: number, unverifiableEdgeBytes?: number, deviceIdResiduals?: Record<string, DaySum> }> = {}
    for (const zone of ZONES) {
      const range = zoneRange(from, to, parseZoneSettingsResponse(await graphql(token, buildZoneSettingsQuery(zone.tag))))
      coverage[zone.name] = { from: range.from, to: range.to, requests: 0 }
      for (const window of queryWindows(range.from, range.to, range.windowDays)) {
        const answer = await graphql(token, buildZoneDaysQuery(zone.tag, window))
        if (lacksQueryFilter(answer)) {
          // Without the device_id predicate the reads cannot be matched to what the replay bills:
          // report them, never attribute or apply them.
          const unverifiable = parseZoneDaysResponse(await graphql(token, buildZoneDaysQuery(zone.tag, window, false)))
          const entry = coverage[zone.name]!
          for (const day of unverifiable.values()) {
            entry.unverifiableRequests = (entry.unverifiableRequests ?? 0) + day.count
            entry.unverifiableEdgeBytes = (entry.unverifiableEdgeBytes ?? 0) + day.edgeBytes
          }
          continue
        }
        const windowTotals = parseZoneDaysResponse(answer)
        let windowRequests = 0
        for (const [date, day] of windowTotals) {
          windowRequests += day.count
          const total = zoneTotals.get(date) ?? { count: 0, edgeBytes: 0 }
          zoneTotals.set(date, { count: total.count + day.count, edgeBytes: total.edgeBytes + day.edgeBytes })
        }
        coverage[zone.name]!.requests += windowRequests
        // Unverifiable device_id cases of this exact run, totals only. Always run: a window the
        // device_id filter matches nothing in can still hold reads it excluded (laterEmpty).
        coverage[zone.name]!.deviceIdResiduals = parseResidualsResponse(await graphql(token, buildResidualsQuery(zone.tag, window)), coverage[zone.name]!.deviceIdResiduals)
        // No file reads on the zone in this window: nothing to attribute.
        if (windowRequests === 0)
          continue
        for (let index = 0; index < apps.length; index += APPS_PER_REQUEST) {
          const batch = apps.slice(index, index + APPS_PER_REQUEST)
          parseAppDaysResponse(await graphql(token, buildAppDaysQuery(zone.tag, batch, window)), batch, reads)
          process.stdout.write(`\r${zone.name} ${window.from.slice(0, 10)}: ${Math.min(index + APPS_PER_REQUEST, apps.length)}/${apps.length} apps`)
        }
        process.stdout.write('\n')
      }
    }
    for (const [appId, appDays] of reads) {
      if (appDays.size === 0)
        reads.delete(appId)
    }

    const rows = buildRepairRows(reads, recorded.values, adjusted.values, headerBytes)
    const summary = summarize(rows, zoneTotals, headerBytes)
    await mkdir(OUTPUT_DIR, { recursive: true })
    await writeFile(`${OUTPUT_DIR}/files_bandwidth_repair.json`, `${JSON.stringify({ from, to, headerBytes, coverage, summary, rows }, null, 2)}\n`)
    await writeFile(`${OUTPUT_DIR}/files_bandwidth_repair.csv`, toCsv(rows))
    console.log(JSON.stringify({ coverage, summary }, null, 2))
    console.log(FLOOR_RULE)
    console.log(`Report: ${OUTPUT_DIR}/files_bandwidth_repair.{json,csv}`)

    if (!apply)
      return
    if (!adjusted.exists)
      throw new Error('daily_bandwidth_adjustment does not exist: deploy the migration first (the display path reads it)')
    if (process.env.FILES_BANDWIDTH_REPAIR_CONFIRM !== summary.confirmation)
      throw new Error(`Refusing to apply: set FILES_BANDWIDTH_REPAIR_CONFIRM=${summary.confirmation} after the owner approved this report`)
    console.log(`Applied ${await applyRepair(db, rows)} app days`)
  }
  finally {
    await db.end()
  }
}

if (import.meta.main) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.message : error)
    process.exit(1)
  })
}
