import { trustedIngressRegion } from '../../supabase/functions/_backend/plugin_runtime/utils/servingRegionIngress.ts'
import { parseServingRegions } from '../../supabase/functions/_backend/plugin_runtime/utils/servingRegions.ts'

import { servingRegionReaderEpoch } from '../../supabase/functions/_backend/plugin_runtime/utils/servingRegionRollout.js'

// Rules to match requests this Snippet will handle
// Expression
// Owned expression set by CI: scripts/snippet/owned-expression.ts
// (http.host eq "plugin.usecapgo.com")
// or (http.host eq "plugin.capgo.app")
// or (http.host eq "updater.capgo.com.cn")
// or (http.request.full_uri wildcard "*api.capgo.app/updates*")
// or (http.request.full_uri wildcard "*api.capgo.app/plugin/*")
// or (http.request.full_uri wildcard "*api.capgo.app/stats")
// or (http.request.full_uri wildcard "*api.capgo.app/channel_self")
// or (http.host eq "plugin.eu.capgo.app" and http.request.uri.path in {"/updates" "/stats" "/channel_self" "/updates/manifest_size" "/plugin/updates" "/plugin/stats" "/plugin/channel_self" "/plugin/updates/manifest_size"} and not any(http.request.headers.names[*] == "x-capgo-snippet-forward"))
// Circuit breaker configuration
const TIMEOUT_MS = 3000 // 3 seconds - matches plugin timeout
const CIRCUIT_RESET_MS = 5 * 60 * 1000 // 5 minutes before retrying unhealthy worker

// Enterprise snippets get 5 subrequests, and Cache API calls count: a single
// extra confirm fetch on the on-prem path turned it into 1101 errors (#3575).
// Every fetch and cache call goes through the budget below; optional cache
// writes are skipped instead of failing the request.
const MAX_SUBREQUESTS = 5

// Regional serving policy (enforcing builds only, servingRegionRollout.js).
// No policy request: a worker answer for a restricted app carries its allowed
// regions (X-Serving-Regions, set by servingPolicy.ts). The snippet stores
// them in the app's own edge entry, under the app's main purge tag, which a
// policy publication purges. Later requests read the policy with the edge
// entry they read anyway: zero added subrequests. Without a stored policy the
// app is treated as unrestricted here, and the worker (which enforces from
// its own cached policy on trusted request.cf.colo) still decides.
//
// Each stored policy keeps its publication generation (X-Serving-Policy-
// Generation). A request only stores a policy newer than the one it read, but
// the check and the write are not atomic: concurrent requests that read an
// empty entry can store in either order. The purge's +3s/+10s/+60s/+180s
// re-purges mitigate that (workers stop sending the old policy within seconds
// once their copies are purged and validated against R2); they do not
// guarantee eviction. A stale write landing after the last re-purge stays
// until the next purge or the 24h TTL: an accepted risk (storeServingPolicy).
const SERVING_REGIONS_HEADER = 'X-Serving-Regions'
const SERVING_POLICY_GENERATION_HEADER = 'X-Serving-Policy-Generation'
const GENERATION_RE = /^(?:0|[1-9]\d{0,18})$/
const SERVING_POLICY_UNAVAILABLE_HEADER = 'X-Serving-Policy'
/** Only a backstop: a policy publication purges the entry. */
const SERVING_POLICY_TTL_SECONDS = 86400

// On-prem and plan-upgrade caching use worker Cache-Control, with Retry-After as TTL fallback.
// Cached responses keep Retry-After / X-RateLimit-Reset so clients and edge skip the worker.

// Edge answers: the plugin worker marks answers this snippet may repeat with
// X-Capgo-Edge-Fill (see plugin_runtime/utils/snippetEdgeAnswer.ts). They are
// stored per data center under the app's purge tags, then served here without
// invoking a worker. Every served answer carries X-Capgo-Edge-Stat, which
// Logpush ships to R2 so the worker replays its stats in batches.
// Kill switch: false stops every edge answer and fill on the next paste. The
// worker secret SNIPPET_EDGE_ANSWER only stops new fills; the setter script
// purges the stored ones.
const EDGE_ANSWERS_ENABLED = true
// /stats needs no learned fill: the replay runs the full handler (plan,
// on-prem, LIMITED_APPS, unknown actions), so the device answer is all the
// worker would add. Requests without a fill still reach the worker at
// STATS_LEARN_BPS, so it can teach the answers that change what the device
// does: on-prem / plan-upgrade 429s (the plugin backs off on Retry-After).
// Installs and failures always reach the worker: rollout auto-pause sums
// their version usage, and the replay delivers at least once.
// Basis points of devices per minute (FNV bucket of app, device and minute,
// so every device takes its turn). 100 = 1%.
const STATS_LEARN_BPS = 100
const STATS_ACTION_RE = /^\w{1,64}$/
// PROVIDER_INFRA_ASNS (plugin_runtime/utils/providerAsns.ts): first-party
// Google (AS15169) and Apple (AS714, AS6185) networks whose /updates requests
// the worker checks for store reviewers. Keep in step with providerAsns.ts.
const PROVIDER_ASNS = new Set([15169, 714, 6185])
const EDGE_FILL_HEADER = 'X-Capgo-Edge-Fill'
const EDGE_IP_LIMIT_HEADER = 'X-Capgo-Edge-Ip-Limit'
const EDGE_STAT_HEADER = 'X-Capgo-Edge-Stat'
const EDGE_KIND_HEADER = 'X-Edge-Kind'
// The worker's semver_error 400 on /updates: it depends on the native version
// alone (the worker leaves out LIMITED_APPS apps, whose 429 comes first), so
// it is stored per app and version and devices that keep sending a version the
// worker refuses stop reaching it.
const EDGE_INVALID_HEADER = 'X-Capgo-Edge-Invalid'
// Paths Logpush ships (setup-snippet-edge-stats.ts): only those are answered.
// /channel_self: PUT (get channel) only, and only with a v8 fill, which the
// worker teaches once SNIPPET_EDGE_CHANNEL_SELF is on (after Logpush ships it).
const EDGE_ANSWER_PATHS = new Set(['/updates', '/stats', '/channel_self'])
// Hosts that reach the same workers keep their Cache API entries (edge
// answers, on-prem, IP limits, circuit breakers) under plugin.capgo.app: keys
// on another hostname of the zone work in snippets (snippet-edge-probe), and
// entries keyed on api.capgo.app never persist (measured 2026-12-02: every
// on-prem 429 on api.capgo.app/updates reached the worker, X-Onprem-Cached
// false on each repeat, while plugin.capgo.app cached it on the first).
const CACHE_HOSTS = { 'api.capgo.app': 'plugin.capgo.app', 'plugin.usecapgo.com': 'plugin.capgo.app', 'plugin.eu.capgo.app': 'plugin.capgo.app' }
// Set on every request this snippet sends. The rule for direct calls to a
// regional worker host (plugin.eu.capgo.app) skips requests carrying it, so a
// forward to that host never runs this snippet again.
const SNIPPET_FORWARD_HEADER = 'x-capgo-snippet-forward'
// The worker's batch /stats answer for an on-prem app (HTTP 200, every event
// on_premise_app) carries this Cache-Control: it is learned like the single
// event 429.
const ON_PREMISE_ERROR = 'on_premise_app'
const ON_PREMISE_MESSAGE = 'On-premise app detected'
const MAX_EDGE_CHANNEL_LENGTH = 128
const MAX_EDGE_ACTIONS = 128
const MAX_EDGE_PROVIDER_ASNS = 64
// v6 fills: overridden devices the snippet leaves to the worker (SNIPPET_EDGE_MAX_EXCLUDED_DEVICES).
const MAX_EDGE_EXCLUDED_DEVICES = 64
const DEVICE_HASH_RE = /^[0-9a-f]{8}$/
// Logpush header fields and the replay queue messages stay small.
const MAX_EDGE_STAT_BODY_BYTES = 6000
// Logpush cuts response header fields at 8192 bytes (measured); a cut stat
// can't be decoded, so bigger ones go to the worker.
const MAX_EDGE_STAT_HEADER_BYTES = 8000
const APP_ID_RE = /^[a-z0-9]+(?:\.[\w-]+)+$/i
const DEVICE_ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const PLAIN_SEMVER_RE = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/
// @std/semver FULL_REGEXP, piece by piece: core numbers kept below
// MAX_SAFE_INTEGER (its parse rejects larger ones), no surrounding whitespace
// (it trims) and a lowercase v prefix only.
const SEMVER_PARTS_RE = /^v?(\d+)\.(\d+)\.(\d+)(?:-([^+]+))?(?:\+(.+))?$/
const SEMVER_CORE_NUMBER_RE = /^(?:0|[1-9]\d{0,14})$/
const SEMVER_PRERELEASE_ID_RE = /^(?:0|[1-9]\d*|\d*[a-zA-Z-][\da-zA-Z-]*)$/
const SEMVER_BUILD_ID_RE = /^[\da-zA-Z-]+$/
const MAX_SEMVER_LENGTH = 256
const DEVICE_PLATFORMS = new Set(['ios', 'android', 'electron'])
// Nearest-hub routing fallback for unknown/new Cloudflare colos (unrestricted
// routing only — serving_regions enforcement still fails closed via
// trustedIngressRegion). Uses free request.cf coordinates (0 subrequests).
// Hub coordinates match the 9 GCP placement regions in cloudflare_workers/plugin/wrangler.jsonc.
const WORKER_HUBS = [
  ['EU', 45.46, 9.19], // gcp:europe-west8 (Milan)
  ['NA', 39.96, -83], // gcp:us-east5 (Columbus)
  ['SA', -23.55, -46.63], // gcp:southamerica-east1 (Sao Paulo)
  ['OC', -33.87, 151.21], // gcp:australia-southeast1 (Sydney)
  ['AS', 19.08, 72.88], // gcp:asia-south1 (Mumbai)
  ['JP', 35.68, 139.65], // gcp:asia-northeast1 (Tokyo)
  ['HK', 22.32, 114.17], // gcp:asia-east2 (Hong Kong)
  ['AF', -26.2, 28.05], // gcp:africa-south1 (Johannesburg)
  ['ME', 25.29, 51.53], // gcp:me-central1 (Doha)
]
const CONTINENT_FALLBACK_ZONE = {
  EU: 'EU', NA: 'NA', SA: 'SA', OC: 'OC', AF: 'AF', AS: 'AS',
}

function parseCfCoord(value, maxAbs) {
  if (typeof value !== 'number' && typeof value !== 'string')
    return null
  const trimmed = typeof value === 'string' ? value.trim() : value
  if (trimmed === '')
    return null
  const num = Number(trimmed)
  return Number.isFinite(num) && Math.abs(num) <= maxAbs ? num : null
}

function fallbackRoutingZone(cf) {
  const lat = parseCfCoord(cf?.latitude, 90)
  const lon = parseCfCoord(cf?.longitude, 180)
  if (lat !== null && lon !== null && !(lat === 0 && lon === 0)) {
    const rad = Math.PI / 180
    const sLat = Math.sin(lat * rad)
    const cLat = Math.cos(lat * rad)
    let bestZone = 'EU'
    let bestCos = -2
    for (const [zone, hLat, hLon] of WORKER_HUBS) {
      const cos = sLat * Math.sin(hLat * rad) + cLat * Math.cos(hLat * rad) * Math.cos((lon - hLon) * rad)
      if (cos > bestCos) {
        bestCos = cos
        bestZone = zone
      }
    }
    return bestZone
  }
  const continent = typeof cf?.continent === 'string' ? cf.continent.toUpperCase() : ''
  return CONTINENT_FALLBACK_ZONE[continent] ?? 'EU'
}

// v7 fills: the worker's auto-update strategy blocks (SNIPPET_EDGE_BLOCKED_ACTIONS).
const BLOCKED_ACTIONS = new Set(['disableAutoUpdateToMajor', 'disableAutoUpdateToMinor', 'disableAutoUpdateToPatch', 'disableAutoUpdateMetadata', 'disableAutoUpdateUnderNative'])

function createBudget() {
  return { used: 0 }
}

/** True when `count` more subrequests fit and still leave `reserve` for later ones. */
function canSpend(budget, count = 1, reserve = 0) {
  return budget.used + count + reserve <= MAX_SUBREQUESTS
}

/**
 * `onError`: what a lookup error reads as (a miss by default); `true` for
 * entries that block an answer, null where a miss would allow one.
 */
async function cacheMatch(budget, key, onError = undefined) {
  budget.used++
  try {
    return await caches.default.match(key)
  }
  catch {
    return onError
  }
}

async function cachePut(budget, key, response) {
  budget.used++
  try {
    await caches.default.put(key, response)
    return true
  }
  catch (e) {
    console.log(`Cache put failed: ${e.message}`)
    return false
  }
}

async function cacheDelete(budget, key) {
  budget.used++
  try {
    await caches.default.delete(key)
  }
  catch {
    // Ignore errors - the entry expires anyway
  }
}

// Helper to build cache keys using actual hostname to avoid DNS lookups on fake .internal domains
function getCircuitBreakerCacheKey(hostname, colo, workerUrl) {
  return `https://${hostname}/__internal__/circuit-breaker/${colo}/${encodeURIComponent(workerUrl)}`
}

// One entry per app, endpoint, method and (for /updates) platform + default
// channel: an on-prem or plan-upgrade answer, or the edge answer. One lookup
// serves all three. A fill only writes its own entry: merging into entries
// read before a purge would bring purged answers back.
function getEdgeCacheKey(hostname, appId, endpoint, method, variant) {
  return `https://${hostname}/__internal__/edge-v4/${encodeURIComponent(appId)}/${endpoint}/${method}${variant ? `/${variant}` : ''}`
}

/**
 * KV canary answers live under their own key, so neither cohort's purge or
 * fill touches the other's answer.
 */
function kvEdgeCacheKey(edgeKey) {
  return edgeKey.replace('/__internal__/edge-v4/', '/__internal__/edge-v4-kv/')
}

/**
 * /updates answers depend on platform and default channel; null when the
 * channel is too long to key on, or either is a URL dot segment (`.`, `..`:
 * the cache key URL would drop it and share another variant's entry).
 */
function getEdgeVariant(endpoint, method, body) {
  if (endpoint !== 'updates' || method !== 'POST' || !isPlainObject(body))
    return ''
  const channel = typeof body.defaultChannel === 'string' ? body.defaultChannel : ''
  const platform = typeof body.platform === 'string' ? body.platform : ''
  if (channel.length > MAX_EDGE_CHANNEL_LENGTH || [channel, platform].some(part => part === '.' || part === '..'))
    return null
  return `${encodeURIComponent(platform)}/${encodeURIComponent(channel)}`
}

/** The hostname this request's Cache API entries are keyed on. */
function cacheHost(hostname) {
  return CACHE_HOSTS[hostname] ?? hostname
}

function getIpLimitCacheKey(hostname, ip) {
  return `https://${cacheHost(hostname)}/__internal__/edge-ip-limit-v1/${encodeURIComponent(ip)}`
}

/** Every event of a batch /stats answered on_premise_app (HTTP 200, one result each). */
function isOnPremBatchResponse(status, responseBody) {
  return status === 200 && Array.isArray(responseBody?.results) && responseBody.results.length > 0
    && responseBody.results.every(result => result?.error === ON_PREMISE_ERROR)
}

/**
 * A stored on-prem answer is the single event 429. A batch /stats gets the
 * worker's batch shape instead: HTTP 200 and one on_premise_app per event.
 */
function onPremBatchAnswer(cached, events) {
  const headers = new Headers(cached.headers)
  for (const name of ['Retry-After', 'X-RateLimit-Reset', 'Cache-Control', 'Content-Length'])
    headers.delete(name)
  headers.set('Content-Type', 'application/json')
  const results = events.map((_, index) => ({ status: 'error', error: ON_PREMISE_ERROR, message: ON_PREMISE_MESSAGE, index }))
  return new Response(JSON.stringify({ status: 'ok', results }), { status: 200, headers })
}

// Endpoints that should be checked for on-prem caching
const ONPREM_CACHEABLE_ENDPOINTS = ['/updates', '/stats', '/channel_self']

async function markUnhealthy(budget, hostname, colo, workerUrl) {
  const response = new Response(JSON.stringify({ unhealthyAt: Date.now() }), {
    headers: {
      'Content-Type': 'application/json',
      'Cache-Control': `max-age=${Math.floor(CIRCUIT_RESET_MS / 1000)}`,
    },
  })
  if (await cachePut(budget, getCircuitBreakerCacheKey(hostname, colo, workerUrl), response))
    console.log(`Circuit OPEN for ${colo} → ${workerUrl}`)
}

/** Reads the breaker once; `hasEntry` lets a success clear it without another lookup. */
async function readCircuit(budget, hostname, colo, workerUrl) {
  const cached = await cacheMatch(budget, getCircuitBreakerCacheKey(hostname, colo, workerUrl))
  if (!cached)
    return { healthy: true, hasEntry: false } // No cache entry = healthy
  try {
    const data = await cached.json()
    // Circuit resets after CIRCUIT_RESET_MS (handled by Cache-Control, but double-check)
    return { healthy: Date.now() - data.unhealthyAt >= CIRCUIT_RESET_MS, hasEntry: true }
  }
  catch {
    return { healthy: true, hasEntry: true } // On error, assume healthy
  }
}

// On-prem caching helper functions
function matchesEndpoint(pathname, endpoint) {
  // More precise matching to avoid false positives (e.g., '/api/updates_history' matching '/updates')
  // Note: pathname never includes query strings (those are in url.search), so we only check exact match and path prefix
  return pathname === endpoint || pathname.startsWith(`${endpoint}/`)
}

function policyEndpointPath(pathname) {
  // Activated releases gate deprecated aliases before any learned answer or retry.
  return servingRegionReaderEpoch ? pathname.replace(/^\/plugin(?=\/)/, '') : pathname
}

function getEndpointName(pathname) {
  pathname = policyEndpointPath(pathname)
  if (matchesEndpoint(pathname, '/updates'))
    return 'updates'
  if (matchesEndpoint(pathname, '/stats'))
    return 'stats'
  if (matchesEndpoint(pathname, '/channel_self'))
    return 'channel_self'
  return 'unknown'
}

function isCacheableEndpoint(pathname) {
  return ONPREM_CACHEABLE_ENDPOINTS.some(ep => matchesEndpoint(policyEndpointPath(pathname), ep))
}

function getRetryAfterSeconds(headers, responseBody) {
  const header = headers.get('Retry-After') || headers.get('retry-after')
  if (header) {
    const seconds = Number.parseFloat(header.trim())
    if (Number.isFinite(seconds) && seconds >= 0)
      return Math.floor(seconds)
  }

  const moreInfo = responseBody && typeof responseBody === 'object' ? responseBody.moreInfo : null
  const fromMoreInfo = moreInfo && typeof moreInfo.retryAfterSeconds === 'number'
    ? moreInfo.retryAfterSeconds
    : null
  if (typeof fromMoreInfo === 'number' && Number.isFinite(fromMoreInfo) && fromMoreInfo >= 0)
    return Math.floor(fromMoreInfo)

  if (responseBody && typeof responseBody.retryAfterSeconds === 'number'
    && Number.isFinite(responseBody.retryAfterSeconds) && responseBody.retryAfterSeconds >= 0) {
    return Math.floor(responseBody.retryAfterSeconds)
  }

  return null
}

function getCacheTtlSeconds(headers, responseBody) {
  const cacheControl = headers.get('Cache-Control') || headers.get('cache-control')
  if (cacheControl) {
    const directives = cacheControl.split(',').map(part => part.trim().toLowerCase())
    if (directives.includes('no-store'))
      return null

    const sMaxAge = directives.find(part => part.startsWith('s-maxage='))
    if (sMaxAge) {
      const seconds = Number.parseInt(sMaxAge.split('=')[1] || '', 10)
      if (Number.isFinite(seconds) && seconds > 0)
        return seconds
    }

    const maxAge = directives.find(part => part.startsWith('max-age='))
    if (maxAge) {
      const seconds = Number.parseInt(maxAge.split('=')[1] || '', 10)
      if (Number.isFinite(seconds) && seconds > 0)
        return seconds
    }
  }

  // Fall back to Retry-After so on_premise / plan-upgrade responses still edge-cache
  // and skip the worker for the client backoff window.
  const retryAfter = getRetryAfterSeconds(headers, responseBody)
  if (typeof retryAfter === 'number' && retryAfter > 0)
    return retryAfter

  return null
}

/**
 * Keep rate-limit headers accurate when serving a cached 429.
 * Recompute Retry-After / Cache-Control from X-RateLimit-Reset (unix seconds),
 * and refresh moreInfo.retryAfterSeconds in the JSON body when present.
 */
async function withFreshRateLimitHeaders(cachedResponse) {
  const headers = new Headers(cachedResponse.headers)
  headers.delete(EDGE_KIND_HEADER)
  const nowSec = Math.floor(Date.now() / 1000)
  let remaining = null
  let resetAtSec = null

  const resetHeader = headers.get('X-RateLimit-Reset') || headers.get('x-ratelimit-reset')
  if (resetHeader) {
    const parsed = Number.parseInt(resetHeader, 10)
    if (Number.isFinite(parsed)) {
      resetAtSec = parsed
      remaining = Math.max(0, parsed - nowSec)
      headers.set('Retry-After', String(remaining))
      headers.set('X-RateLimit-Reset', String(parsed))
      if (remaining <= 0)
        headers.set('Cache-Control', 'private, no-store')
      else
        headers.set('Cache-Control', `public, max-age=${remaining}`)
    }
  }

  let body = cachedResponse.body
  try {
    const text = await cachedResponse.clone().text()
    const json = JSON.parse(text)
    if (json && typeof json === 'object' && json.moreInfo && typeof json.moreInfo === 'object' && typeof remaining === 'number') {
      json.moreInfo.retryAfterSeconds = remaining
      if (typeof resetAtSec === 'number')
        json.moreInfo.rateLimitResetAt = resetAtSec * 1000
      headers.delete('Content-Length')
      body = JSON.stringify(json)
    }
    else {
      body = text
    }
  }
  catch {
    // Keep original body stream when JSON rewrite is not possible.
  }

  return new Response(body, {
    status: cachedResponse.status,
    statusText: cachedResponse.statusText,
    headers,
  })
}

/** One lookup: an on-prem / plan-upgrade answer, or the answers document (fills and the serving policy). */
async function readEdgeCache(budget, edgeKey) {
  const cached = await cacheMatch(budget, edgeKey, null)
  if (!cached)
    return { miss: cached === undefined }
  if (cached.headers.get(EDGE_KIND_HEADER) !== 'answers')
    return { response: await withFreshRateLimitHeaders(cached), kind: cached.headers.get(EDGE_KIND_HEADER) }
  try {
    return { document: await cached.json() }
  }
  catch {
    return {}
  }
}

/** Same tag as the worker's updatesAppCacheTag: purged by every policy publication. */
function updatesAppCacheTag(appId) {
  return `capgo-updates-${appId.toLowerCase().replace(/[^a-z0-9._-]/g, '_')}`
}

/** The allowed regions a restricted worker answer carries, or null. */
function parseServingRegionsHeader(value) {
  if (!value)
    return null
  try {
    return parseServingRegions(value.split(','))
  }
  catch {
    return null
  }
}

/** A stored restricted policy (`sp`: regions and generation), or null: no stored policy reads as unrestricted. */
function storedServingPolicy(document) {
  if (!servingRegionReaderEpoch || !isPlainObject(document) || !isPlainObject(document.sp) || document.sp.e !== servingRegionReaderEpoch
    || typeof document.sp.g !== 'string' || !GENERATION_RE.test(document.sp.g))
    return null
  try {
    return { regions: parseServingRegions(document.sp.r), generation: document.sp.g }
  }
  catch {
    return null
  }
}

/** Only a strictly newer publication replaces what is stored. */
function isNewerGeneration(generation, stored) {
  return !stored || BigInt(generation) > BigInt(stored.generation)
}

/**
 * Stores the restricted policy as the entry's only content (one subrequest).
 * Restricted apps never get fills, so nothing learned is overwritten.
 * The write is not ordered against concurrent writers: two requests that both
 * read an empty entry can store in either order. The publication's re-purge
 * ladder (+3s/+10s/+60s/+180s) is the mitigation, not a proven bound: a stale
 * write that lands after the last re-purge (for example a worker still
 * serving a stale copy whose cleanup failed) stays until the next purge or
 * the 24h TTL. A compare-and-set would cost a subrequest per learn.
 */
async function storeServingPolicy(budget, edgeKey, appId, regions, generation) {
  const response = new Response(JSON.stringify({ sp: { e: servingRegionReaderEpoch, r: regions, g: generation } }), {
    headers: {
      'Content-Type': 'application/json',
      'Cache-Control': `public, max-age=${SERVING_POLICY_TTL_SECONDS}`,
      'Cache-Tag': updatesAppCacheTag(appId),
      [EDGE_KIND_HEADER]: 'answers',
    },
  })
  if (await cachePut(budget, edgeKey, response))
    console.log(`Serving policy SET for ${appId}`)
}

function withoutHeader(response, name) {
  if (!response.headers.has(name))
    return response
  const headers = new Headers(response.headers)
  headers.delete(name)
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers })
}

/** Persist absolute reset + Cache-Control so Cache API TTL and client countdown stay correct. */
function applyEdgeRateLimitCacheHeaders(headers, responseBody, cacheTtl) {
  headers.set('Cache-Control', `public, max-age=${cacheTtl}`)

  const nowSec = Math.floor(Date.now() / 1000)
  const retryAfter = getRetryAfterSeconds(headers, responseBody)
  const fromBodyReset = typeof responseBody?.moreInfo?.rateLimitResetAt === 'number'
    ? Math.ceil(responseBody.moreInfo.rateLimitResetAt / 1000)
    : null

  if (typeof fromBodyReset === 'number' && Number.isFinite(fromBodyReset)) {
    headers.set('X-RateLimit-Reset', String(fromBodyReset))
    headers.set('Retry-After', String(Math.max(0, fromBodyReset - nowSec)))
    return
  }

  if (typeof retryAfter === 'number') {
    if (!headers.has('Retry-After'))
      headers.set('Retry-After', String(retryAfter))
    if (!headers.has('X-RateLimit-Reset'))
      headers.set('X-RateLimit-Reset', String(nowSec + retryAfter))
  }
}

/** Same tag as the worker's pluginStateAppCacheTag. */
function pluginStateAppCacheTag(appId) {
  return `capgo-plugin-state-${appId.toLowerCase().replace(/[^a-z0-9._-]/g, '_')}`
}

/** Same tag as the worker's pluginStateSnippetAppCacheTag (follow-up re-purges). */
function pluginStateSnippetAppCacheTag(appId) {
  return `${pluginStateAppCacheTag(appId)}:snippet`
}

/**
 * A shared KV answer (X-Plugin-State-Shared) must leave with its snapshot
 * (initial plugin_state purge) and with the snippet-only follow-up re-purges
 * (+3s/+10s/+30s) in case an in-flight worker read raced the initial purge.
 */
function cacheTagFor(tag, appId, responseHeaders) {
  const tags = responseHeaders?.get('X-Plugin-State-Shared') === '1'
    ? `${tag},${pluginStateAppCacheTag(appId)},${pluginStateSnippetAppCacheTag(appId)}`
    : tag
  // On-prem / plan answers sit at the policy's edge key and are served before
  // any region check: a policy publication (app main tag) must evict them too.
  return servingRegionReaderEpoch ? `${tags},${updatesAppCacheTag(appId)}` : tags
}

async function setEdgeRateLimitCache(budget, edgeKey, config, { appId, endpoint, method, responseBody, status, responseHeaders }) {
  const cacheTtl = getCacheTtlSeconds(responseHeaders, responseBody)
  if (!cacheTtl) {
    console.log(`${config.label} cache SKIP for ${appId}/${endpoint}/${method} (missing cache TTL)`)
    return
  }
  if (!canSpend(budget)) {
    console.log(`${config.label} cache SKIP for ${appId}/${endpoint}/${method} (subrequest budget)`)
    return
  }

  const headers = new Headers(responseHeaders)
  headers.set('Content-Type', 'application/json')
  headers.set('Cache-Tag', cacheTagFor(`${config.tagPrefix}:${appId}`, appId, responseHeaders))
  headers.set(`${config.headerPrefix}-Cached`, 'true')
  headers.set(`${config.headerPrefix}-App-Id`, appId)
  headers.set(`${config.headerPrefix}-Ttl`, String(cacheTtl))
  headers.set(EDGE_KIND_HEADER, config.kind)
  applyEdgeRateLimitCacheHeaders(headers, responseBody, cacheTtl)

  const response = new Response(JSON.stringify(responseBody), { status, headers })
  if (await cachePut(budget, edgeKey, response))
    console.log(`${config.label} cache SET for ${appId}/${endpoint}/${method} (${cacheTtl}s TTL)`)
}

const ONPREM_CACHE_CONFIG = { label: 'On-prem', tagPrefix: 'app-onprem-v2', headerPrefix: 'X-Onprem', kind: 'onprem' }
const PLAN_UPGRADE_CACHE_CONFIG = { label: 'Plan-upgrade', tagPrefix: 'app-plan-v2', headerPrefix: 'X-Plan-Upgrade', kind: 'plan' }

function isOnPremResponse(status, responseBody) {
  // Check for 429 with on_premise_app error (from /updates)
  if (status === 429 && responseBody?.error === 'on_premise_app')
    return true
  // Check for isOnprem: true (from /stats)
  if (responseBody?.isOnprem === true)
    return true
  return false
}

function isPlanUpgradeResponse(status, responseBody) {
  return status === 429 && responseBody?.error === 'need_plan_upgrade'
}

function buildOnPremResponse(appId, responseBody, status, responseHeaders) {
  const newHeaders = new Headers(responseHeaders)
  newHeaders.set('Content-Type', 'application/json')
  newHeaders.set('X-Onprem-Cached', 'false')
  newHeaders.set('X-Onprem-App-Id', appId)

  return new Response(JSON.stringify(responseBody), {
    status,
    headers: newHeaders,
  })
}

function parseJsonBody(requestBody) {
  if (!requestBody)
    return undefined
  try {
    return JSON.parse(new TextDecoder().decode(requestBody))
  }
  catch {
    return undefined
  }
}

function extractAppIdFromBody(body) {
  if (Array.isArray(body)) {
    // /stats batch: first event app_id (handler enforces one app_id per batch)
    const first = body[0]
    if (first && typeof first === 'object' && typeof first.app_id === 'string' && first.app_id)
      return first.app_id
    return null
  }
  if (body && typeof body === 'object')
    return body.app_id ?? null
  return null
}

function extractAppIdFromRequest(request, url, body) {
  const method = request.method
  // For GET and DELETE on /channel_self, app_id is in query params
  if ((method === 'DELETE' || method === 'GET') && matchesEndpoint(url.pathname, '/channel_self')) {
    return url.searchParams.get('app_id')
  }
  // For POST and PUT methods, app_id is in the body (already buffered once).
  if (method === 'POST' || method === 'PUT')
    return extractAppIdFromBody(body)
  // For other HTTP methods (PATCH, OPTIONS, HEAD, etc.), on-prem caching is
  // intentionally skipped as these endpoints don't use those methods
  return null
}

// --- Edge answers ---------------------------------------------------------

/** Same FNV-1a bucket as the worker's UPDATES_EDGE_CACHE sampling. */
function edgeBucket(appId, deviceId) {
  let hash = 0x811C9DC5
  for (const char of `${appId}:${deviceId}`) {
    hash ^= char.codePointAt(0) ?? 0
    hash = Math.imul(hash, 0x01000193)
  }
  return (hash >>> 0) % 10000
}

/** Same FNV-1a bucket as the worker's pluginStateBucket (KV canary cohort). */
function pluginStateBucket(appId, deviceId) {
  let hash = 0x811C9DC5
  for (const char of `plugin-state:${appId}:${deviceId}`) {
    hash ^= char.codePointAt(0) ?? 0
    hash = Math.imul(hash, 0x01000193)
  }
  return (hash >>> 0) % 10000
}

/** The worker serves this device from KV (fill.ks: its KV share). */
function isKvCohort(fill, appId, deviceId) {
  const share = typeof fill?.ks === 'number' ? fill.ks : 0
  if (share >= 10000)
    return true
  return share > 0 && typeof deviceId === 'string' && deviceId !== '' && pluginStateBucket(appId, deviceId.toLowerCase()) < share
}

/**
 * Answer for this device: the KV canary answer (kvFill, own key) to its
 * cohort, the database answer (fill) to the other devices. Never one for the other.
 */
function edgeFillFor(doc, appId, deviceId) {
  if (isPlainObject(doc.kvFill) && isKvCohort(doc.kvFill, appId, deviceId))
    return doc.kvFill
  if (isPlainObject(doc.fill) && !isKvCohort(doc.fill, appId, deviceId))
    return doc.fill
  return null
}

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function isOptionalString(value, maxLength = Infinity) {
  return value === undefined || (typeof value === 'string' && value.length <= maxLength)
}

function fixSemver(version) {
  const dots = (version.match(/\./g) ?? []).length
  if (dots === 0)
    return `${version}.0.0`
  if (dots === 1)
    return `${version}.0`
  return version
}

/**
 * Plugins the worker answers from its read cache. Stricter on purpose: plain
 * x.y.z only, no v4 and older, no deprecated plugin, and with the legacy
 * channel_self store bound (fill.cs) none of the plugins that use it.
 */
function isAnswerablePluginVersion(pluginVersion, legacyChannelSelfStore) {
  const match = typeof pluginVersion === 'string' ? PLAIN_SEMVER_RE.exec(pluginVersion) : null
  if (!match)
    return false
  const major = Number(match[1])
  const minor = Number(match[2])
  if (major >= 8)
    return true
  if (major < 5)
    return false
  return minor >= (legacyChannelSelfStore ? 34 : major === 5 ? 10 : 25)
}

/** snippetDeviceHash (snippetEdgeAnswer.ts): FNV-1a of app and lowercased device id, 8 hex digits. */
function deviceHash(appId, deviceId) {
  let hash = 0x811C9DC5
  for (const char of `${appId}:${deviceId.toLowerCase()}`) {
    hash ^= char.codePointAt(0) ?? 0
    hash = Math.imul(hash, 0x01000193)
  }
  return (hash >>> 0).toString(16).padStart(8, '0')
}

/** v6: the app has a few device overrides, listed so the worker answers those devices. */
function isExcludedDevice(fill, appId, deviceId) {
  return Array.isArray(fill.xd) && (typeof deviceId !== 'string' || fill.xd.includes(deviceHash(appId, deviceId)))
}

const CANONICAL_SEMVER_RE = /^(\d+)\.(\d+)\.(\d+)(?:-([\da-z.-]+))?(?:\+[\da-z-]+(?:\.[\da-z-]+)*)?$/i

/**
 * A version_build plugin_parser keeps as is: x.y.z with an optional
 * pre-release and build metadata, no `v` prefix, and numbers small enough to
 * survive @std/semver parse and format.
 */
function isCanonicalSemver(value) {
  const match = typeof value === 'string' && value.length <= MAX_SEMVER_LENGTH ? CANONICAL_SEMVER_RE.exec(value) : null
  return match !== null
    && [match[1], match[2], match[3]].every(number => SEMVER_CORE_NUMBER_RE.test(number))
    && (match[4] === undefined || match[4].split('.').every(id => SEMVER_PRERELEASE_ID_RE.test(id) && (!/^\d+$/.test(id) || SEMVER_CORE_NUMBER_RE.test(id))))
}

function isBuiltinRule(rule) {
  return isPlainObject(rule) && ['prod', 'dev', 'device', 'emulator'].every(key => typeof rule[key] === 'boolean')
}

/**
 * The worker's `already_on_builtin` (updateWithPG, v5 fill): plugin 6.2.0 or
 * later, the store binary (plugin_parser turns version_name `builtin` into
 * version_build; a plain version_build is never reformatted first), and a
 * device the channel switches let through.
 */
function isBuiltinDevice(body, rule) {
  const plugin = typeof body.plugin_version === 'string' ? PLAIN_SEMVER_RE.exec(body.plugin_version) : null
  return isPlainObject(rule)
    && plugin !== null && (Number(plugin[1]) > 6 || (Number(plugin[1]) === 6 && Number(plugin[2]) >= 2))
    && isCanonicalSemver(body.version_build)
    && (body.version_name === 'builtin' || body.version_name === body.version_build)
    && (body.is_prod === true ? rule.prod === true : rule.dev === true)
    && (body.is_emulator === true ? rule.emulator === true : rule.device === true)
}

/** plugin_parser turns version_name `builtin` into version_build (kept as is when canonical). */
function isStoreBinary(body) {
  return body.version_name === 'builtin' || body.version_name === body.version_build
}

/**
 * A request that may have a v7 (auto-update blocked) answer: its native
 * version, plugin version and store-binary state key that answer.
 */
function isBlockedCandidate(body) {
  return isPlainObject(body)
    && typeof body.version_name === 'string' && body.version_name !== ''
    && isCanonicalSemver(body.version_build)
    && typeof body.plugin_version === 'string' && PLAIN_SEMVER_RE.test(body.plugin_version)
}

/**
 * The entry of a v7 answer: per native version, plugin version and store
 * binary, under the app's /updates key. null when the request has none.
 */
function blockedEdgeCacheKey(edgeKey, body) {
  if (!isBlockedCandidate(body))
    return null
  return `${edgeKey.replace('/__internal__/edge-v4/', '/__internal__/edge-v4-blocked/')}/v${encodeURIComponent(body.version_build)}/p${encodeURIComponent(body.plugin_version)}/${isStoreBinary(body) ? 'b' : 'o'}`
}

function isBlockedRule(rule) {
  return isPlainObject(rule)
    && BLOCKED_ACTIONS.has(rule.a)
    && isCanonicalSemver(rule.vb)
    && typeof rule.pv === 'string' && PLAIN_SEMVER_RE.test(rule.pv)
    && typeof rule.ob === 'boolean'
}

/**
 * The worker's auto-update strategy block (v7 fill): a device off the
 * channel's bundle with the exact native version, plugin version and store
 * binary state the worker answered. The snippet never compares versions.
 */
function isBlockedDevice(body, fill) {
  return isBlockedCandidate(body)
    && isBlockedRule(fill.bl)
    && body.version_build === fill.bl.vb
    && body.plugin_version === fill.bl.pv
    && isStoreBinary(body) === fill.bl.ob
    && (body.version_name === 'builtin' ? body.version_build : body.version_name) !== fill.n
}

/**
 * A device the up-to-date answer stored at the app's /updates key does not
 * cover, on a channel with an auto-update strategy (fill.sb), that a v7
 * answer could serve: worth reading its v7 entry. The read costs the circuit
 * breaker read of two-worker zones, so only devices the edge answers
 * (sampled, outside provider networks and overrides, answerable plugin and
 * key) spend it; the app's other fills share these values.
 */
function isBlockedLookup(request, appId, mainFill, body) {
  return isPlainObject(mainFill)
    && mainFill.sb === true
    && mainFill.e === 'updates' && mainFill.kv !== true && mainFill.b === undefined
    && typeof mainFill.n === 'string' && mainFill.n !== 'builtin'
    && isBlockedCandidate(body)
    && (body.version_name === 'builtin' ? body.version_build : body.version_name) !== mainFill.n
    && isLiveEdgeFill(mainFill, appId, body.device_id)
    && !isProviderNetwork(request, mainFill)
    && !isExcludedDevice(mainFill, appId, body.device_id)
    && isAnswerablePluginVersion(body.plugin_version, mainFill.cs)
    && (!body.key_id || !mainFill.k || body.key_id === mainFill.k)
}

/** The worker's canServeUpToDateFromCache, plus the request schema it validates first. */
function isAnswerableUpdatesBody(body, appId, fill) {
  return isPlainObject(body)
    && body.app_id === appId
    && typeof body.device_id === 'string' && DEVICE_ID_RE.test(body.device_id)
    && DEVICE_PLATFORMS.has(body.platform)
    && typeof body.version_name === 'string' && body.version_name !== ''
    && (fill.bl !== undefined ? isBlockedDevice(body, fill) : fill.b ? isBuiltinDevice(body, fill.b) : body.version_name === fill.n)
    && typeof body.version_build === 'string' && body.version_build !== 'unknown'
    && (fill.b || fill.bl !== undefined ? isCanonicalSemver(body.version_build) : isParsableVersionBuild(body.version_build))
    && !isExcludedDevice(fill, appId, body.device_id)
    && typeof body.is_emulator === 'boolean' && typeof body.is_prod === 'boolean'
    && isAnswerablePluginVersion(body.plugin_version, fill.cs)
    && isOptionalString(body.defaultChannel, MAX_EDGE_CHANNEL_LENGTH)
    && isOptionalString(body.install_source, 64)
    && isOptionalString(body.key_id, 20)
    // A key mismatch is answered by the worker (key_id_mismatch for current plugins).
    && (!body.key_id || !fill.k || body.key_id === fill.k)
}

/**
 * The worker's PUT /channel_self of a plugin keeping its override locally
 * (x.34.0+): channelSelfRequestSchema, a version_build the parser keeps, and
 * an answer that only echoes the body.
 */
function isAnswerableChannelSelfBody(body, appId) {
  return isPlainObject(body)
    && body.app_id === appId
    && typeof body.device_id === 'string' && DEVICE_ID_RE.test(body.device_id)
    && DEVICE_PLATFORMS.has(body.platform)
    && typeof body.version_name === 'string'
    && typeof body.version_build === 'string' && isAnswerableStatsVersionBuild(body.version_build)
    && typeof body.is_emulator === 'boolean' && typeof body.is_prod === 'boolean'
    && isAnswerablePluginVersion(body.plugin_version, true)
    && ['defaultChannel', 'channel', 'custom_id', 'version_os'].every(key => isOptionalString(body[key]))
    && isOptionalString(body.install_source, 64)
    && isOptionalString(body.key_id, 20)
}

function isValidStatsMetadata(metadata) {
  if (metadata === undefined)
    return true
  if (!isPlainObject(metadata))
    return false
  const entries = Object.entries(metadata)
  return entries.length <= 30 && entries.every(([key, value]) => key.length <= 64 && typeof value === 'string' && value.length <= 2048)
}

/**
 * parsePluginBody rejects a native version @std/semver cannot parse after
 * fixSemver; prerelease and build tags (1.2.3-native.4+ota.5) are valid.
 * Stricter than the worker on purpose (numbers, spaces): only for answers.
 */
function isParsableVersionBuild(versionBuild) {
  if (typeof versionBuild !== 'string')
    return false
  const version = fixSemver(versionBuild)
  return version.length <= MAX_SEMVER_LENGTH && isSemver(version)
}

function isAnswerableStatsVersionBuild(versionBuild) {
  return versionBuild === undefined || versionBuild === '' || isParsableVersionBuild(versionBuild)
}

/**
 * /updates with a native version the parser may refuse: the edge key variant
 * of the worker's semver_error answer for that version, else null. Only that
 * 400 is ever stored there, so a version the worker accepts still reaches it.
 * The `:` prefix never starts a platform/channel variant (always encoded),
 * and the `v` keeps `.` / `..` versions from being URL dot segments.
 * Browser callers (Origin) keep the worker's CORS answer.
 */
function invalidVersionVariant(request, url, body) {
  if (!EDGE_ANSWERS_ENABLED || request.method !== 'POST' || url.pathname !== '/updates' || request.headers.has('Origin')
    || !isPlainObject(body) || typeof body.device_id !== 'string' || !body.device_id)
    return null
  const version = body.version_build
  if (typeof version !== 'string' || !version || version.length > MAX_SEMVER_LENGTH || isParsableVersionBuild(version))
    return null
  try {
    return `:invalid/v${encodeURIComponent(version)}`
  }
  catch {
    // A lone surrogate: no key, the worker answers.
    return null
  }
}

function isSemver(version) {
  const parts = SEMVER_PARTS_RE.exec(version)
  if (!parts)
    return false
  // Absent tags read as '': SEMVER_PARTS_RE never captures an empty one.
  const [, major, minor, patch, prerelease = '', build = ''] = parts
  return [major, minor, patch].every(part => SEMVER_CORE_NUMBER_RE.test(part))
    && (!prerelease || prerelease.split('.').every(id => SEMVER_PRERELEASE_ID_RE.test(id)))
    && (!build || build.split('.').every(id => SEMVER_BUILD_ID_RE.test(id)))
}

/**
 * The stats request schema and an answerable action, never an install or a
 * bundle-level failure: the replay rejects any action it does not know.
 * File-level failures (`version_name` containing `:` after index 0, such as
 * `1.2.3:main.js`) never count toward `version_usage` or rollout auto-pause
 * (`stats.ts`), so they can be answered at the edge and replayed.
 */
function isAnswerableStatsAction(action, versionName) {
  if (typeof action !== 'string' || action === 'set')
    return false
  if (action.endsWith('_fail') && !(typeof versionName === 'string' && versionName.indexOf(':') > 0))
    return false
  return STATS_ACTION_RE.test(action)
}

function isAnswerableStatsEvent(event, appId) {
  return isPlainObject(event)
    && event.app_id === appId
    && typeof event.device_id === 'string' && DEVICE_ID_RE.test(event.device_id)
    && typeof event.platform === 'string'
    && typeof event.version_name === 'string'
    && typeof event.version_os === 'string'
    && typeof event.is_emulator === 'boolean' && typeof event.is_prod === 'boolean'
    && isAnswerableStatsAction(event.action, event.version_name)
    && ['defaultChannel', 'channel', 'old_version_name', 'version_code', 'plugin_version'].every(key => isOptionalString(event[key]))
    && isAnswerableStatsVersionBuild(event.version_build)
    && isOptionalString(event.install_source, 64)
    && isOptionalString(event.custom_id, 36)
    && isOptionalString(event.key_id, 20)
    && isValidStatsMetadata(event.metadata)
}

/**
 * The app blocks provider infrastructure (fill.pa): the worker looks the IP
 * up, the snippet can't. Requests from those networks, or of unknown network,
 * go to the worker.
 */
function isProviderNetwork(request, fill) {
  const asn = request.cf?.asn
  if (!isPlainObject(fill))
    return typeof asn !== 'number' || PROVIDER_ASNS.has(asn)
  if (fill.pa === undefined)
    return false
  return typeof asn !== 'number' || !Array.isArray(fill.pa) || fill.pa.includes(asn)
}

/** The devices of this minute whose /stats teach the worker's answers. */
function isStatsLearnSample(appId, body) {
  const deviceId = (Array.isArray(body) ? body[0] : body)?.device_id
  if (typeof deviceId !== 'string')
    return true
  return edgeBucket(appId, `${deviceId.toLowerCase()}:${Math.floor(Date.now() / 60_000)}`) < STATS_LEARN_BPS
}

function isLiveEdgeFill(fill, appId, deviceId) {
  return isPlainObject(fill)
    && typeof fill.exp === 'number' && fill.exp > Date.now()
    && typeof deviceId === 'string'
    && edgeBucket(appId, deviceId.toLowerCase()) < fill.bps
}

function base64UrlEncode(text) {
  const bytes = new TextEncoder().encode(text)
  let binary = ''
  for (let i = 0; i < bytes.length; i += 0x8000)
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

/** Encodes the stat for Logpush, or returns null when it would be cut. */
function edgeStatHeader(stat) {
  const value = base64UrlEncode(JSON.stringify(stat))
  return value.length <= MAX_EDGE_STAT_HEADER_BYTES ? value : null
}

function edgeAnswerResponse(body, statHeader) {
  return new Response(body, {
    status: 200,
    headers: {
      'Content-Type': 'application/json',
      'X-Capgo-Edge': 'answer',
      [EDGE_STAT_HEADER]: statHeader,
    },
  })
}

/** Serves the request from the stored edge answer, or returns null to call the worker. */
async function tryEdgeAnswer(budget, request, url, endpoint, appId, body, rawBody, doc) {
  // Browser callers need the worker's CORS answer; Logpush keeps small headers only.
  if (!EDGE_ANSWERS_ENABLED || !EDGE_ANSWER_PATHS.has(url.pathname) || request.headers.has('Origin') || rawBody.length > MAX_EDGE_STAT_BODY_BYTES || !APP_ID_RE.test(appId))
    return null
  const events = Array.isArray(body) ? body : [body]
  const fill = edgeFillFor(doc, appId, events[0]?.device_id)
  // /stats and /channel_self never block provider networks (only /updates
  // blocks store reviewers from getting OTA updates), so they answer on every network.
  if (endpoint === 'updates' && isProviderNetwork(request, fill ?? doc.fill ?? doc.kvFill))
    return null

  if (endpoint === 'updates') {
    if (!isLiveEdgeFill(fill, appId, body?.device_id) || typeof fill.r !== 'string' || !isAnswerableUpdatesBody(body, appId, fill))
      return null
    // An up-to-date answer confirms the bundle name: never give it to an IP
    // the worker's update enumeration guard limited.
    const ip = request.headers.get('cf-connecting-ip')
    // v7: the replay writes the worker's blocked stat instead of noNew.
    const statHeader = edgeStatHeader(fill.bl !== undefined ? { e: 'updates', b: rawBody, n: fill.n, a: fill.bl.a } : { e: 'updates', b: rawBody, n: fill.n })
    // Keep the worker fetch (and its fill when room is left) for an IP the guard limited.
    if (!ip || !statHeader || !canSpend(budget, 1, doc.kvRead ? 1 : 2))
      return null
    if (await cacheMatch(budget, getIpLimitCacheKey(url.hostname, ip), true))
      return null
    return edgeAnswerResponse(fill.r, statHeader)
  }

  if (endpoint === 'stats') {
    if (events.length === 0)
      return null
    if (!events.every(event => isAnswerableStatsEvent(event, appId)))
      return null
    const statHeader = edgeStatHeader({ e: 'stats', b: rawBody })
    if (!statHeader)
      return null
    const answer = Array.isArray(body)
      ? { status: 'ok', results: events.map((_, index) => ({ status: 'ok', index })) }
      : { status: 'ok' }
    return edgeAnswerResponse(JSON.stringify(answer), statHeader)
  }

  if (endpoint === 'channel_self') {
    if (request.method !== 'PUT' || fill?.v !== 8 || !isLiveEdgeFill(fill, appId, body?.device_id) || !isAnswerableChannelSelfBody(body, appId))
      return null
    const statHeader = edgeStatHeader({ e: 'channel_self', b: rawBody })
    if (!statHeader)
      return null
    // The worker's answer, key order included.
    const answer = body.channel
      ? { channel: body.channel, status: 'override', allowSet: true }
      : { channel: body.defaultChannel || 'production', status: 'default' }
    return edgeAnswerResponse(JSON.stringify(answer), statHeader)
  }

  return null
}

function parseEdgeFill(value, endpoint) {
  try {
    const fill = JSON.parse(decodeURIComponent(value))
    // v3 carries the provider networks (pa) the snippet must leave to the worker.
    // v4: KV canary answer (kv: true), stored apart from the database one.
    // v5: already_on_builtin answer (b: channel switches), pa optional, never kv.
    // v6: /updates answer of an app with a few overrides (xd), pa and b optional, never kv.
    // v7: /updates auto-update strategy block (bl), pa and xd optional, never kv or b.
    // v8: PUT /channel_self answer, never kv, b, xd or bl.
    if (!isPlainObject(fill) || ![2, 3, 4, 5, 6, 7, 8].includes(fill.v) || fill.e !== endpoint || typeof fill.tags !== 'string')
      return null
    if ((fill.v === 2 && fill.pa !== undefined) || (fill.v === 3 && fill.pa === undefined))
      return null
    if ((fill.v === 4) !== (fill.kv === true))
      return null
    if (fill.b === undefined ? fill.v === 5 : fill.v !== 5 && fill.v !== 6)
      return null
    if (fill.b !== undefined && (endpoint !== 'updates' || fill.n !== 'builtin' || !isBuiltinRule(fill.b)))
      return null
    if (fill.xd === undefined ? fill.v === 6 : fill.v !== 6 && fill.v !== 7)
      return null
    if (fill.xd !== undefined && (endpoint !== 'updates' || !Array.isArray(fill.xd) || fill.xd.length > MAX_EDGE_EXCLUDED_DEVICES || !fill.xd.every(hash => typeof hash === 'string' && DEVICE_HASH_RE.test(hash))))
      return null
    if ((fill.v === 7) !== (fill.bl !== undefined))
      return null
    if ((fill.v === 8) !== (endpoint === 'channel_self'))
      return null
    if (fill.bl !== undefined && (endpoint !== 'updates' || fill.n === 'builtin' || !isBlockedRule(fill.bl)))
      return null
    // sb: the channel has an auto-update strategy (up-to-date answers only);
    // older snippets ignore it.
    if (fill.sb !== undefined && (fill.sb !== true || endpoint !== 'updates' || fill.bl !== undefined || fill.b !== undefined))
      return null
    if (fill.ks !== undefined && (typeof fill.ks !== 'number' || fill.ks < 0 || fill.ks > 10000))
      return null
    if (fill.pa !== undefined && (!Array.isArray(fill.pa) || fill.pa.length > MAX_EDGE_PROVIDER_ASNS || !fill.pa.every(asn => Number.isInteger(asn))))
      return null
    if (typeof fill.bps !== 'number' || fill.bps <= 0 || fill.bps > 10000 || typeof fill.ttl !== 'number' || fill.ttl < 1 || fill.ttl > 3600)
      return null
    if (endpoint === 'updates' && (typeof fill.n !== 'string' || typeof fill.cs !== 'boolean' || (fill.k !== null && typeof fill.k !== 'string')))
      return null
    if (endpoint === 'stats' && (!Array.isArray(fill.actions) || fill.actions.length > MAX_EDGE_ACTIONS || !fill.actions.every(action => typeof action === 'string')))
      return null
    return fill
  }
  catch {
    return null
  }
}

/** Stores the fill as the entry's only answer (one subrequest). */
async function storeEdgeFill(budget, edgeKey, appId, endpoint, fill, responseText) {
  const entry = { ...fill, exp: Date.now() + fill.ttl * 1000 }
  if (endpoint === 'updates')
    entry.r = responseText
  // Each cohort has its own key: no merge, so a purge of one never comes back.
  const key = fill.kv === true ? kvEdgeCacheKey(edgeKey) : edgeKey
  const doc = { fill: entry }
  const tags = fill.tags
  const response = new Response(JSON.stringify(doc), {
    headers: {
      'Content-Type': 'application/json',
      'Cache-Control': `public, max-age=${fill.ttl}`,
      'Cache-Tag': tags,
      [EDGE_KIND_HEADER]: 'answers',
    },
  })
  if (await cachePut(budget, key, response))
    console.log(`Edge answer SET for ${appId}/${endpoint}`)
}

async function storeIpLimit(budget, hostname, ip, resetAtSec) {
  const ttl = Math.min(3600, resetAtSec - Math.floor(Date.now() / 1000))
  if (!ip || !Number.isFinite(ttl) || ttl <= 0)
    return
  await cachePut(budget, getIpLimitCacheKey(hostname, ip), new Response('1', {
    headers: { 'Cache-Control': `public, max-age=${ttl}` },
  }))
}

/** The worker's X-Capgo-Edge-Invalid: how long and under which purge tags its 400 may be repeated. */
function parseInvalidHint(value) {
  try {
    const hint = JSON.parse(decodeURIComponent(value))
    return isPlainObject(hint) && hint.v === 1 && Number.isInteger(hint.ttl) && hint.ttl >= 1 && hint.ttl <= 3600 && typeof hint.tags === 'string' ? hint : null
  }
  catch {
    return null
  }
}

/**
 * True when the existing cached fill already matches the incoming fill and has
 * more than half its TTL remaining, so rewriting the Cache API entry would be
 * redundant (stops ~150M/mo wasted PUTs on hot apps whose `set`/`*_fail` stats
 * hit the worker while a live `/stats` fill is already cached).
 */
function sameOptionalList(a, b) {
  if (a === undefined && b === undefined)
    return true
  if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length)
    return false
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i])
      return false
  }
  return true
}

function isRedundantEdgeFillWrite(existing, fill, endpoint) {
  if (!isPlainObject(existing) || typeof existing.exp !== 'number')
    return false
  if (existing.exp - Date.now() <= fill.ttl * 500)
    return false
  return existing.v === fill.v
    && existing.e === endpoint
    && existing.bps === fill.bps
    && existing.ks === fill.ks
    && existing.kv === fill.kv
    && existing.tags === fill.tags
    && existing.n === fill.n
    && existing.k === fill.k
    && existing.cs === fill.cs
    && existing.sb === fill.sb
    && sameOptionalList(existing.pa, fill.pa)
    && sameOptionalList(existing.xd, fill.xd)
    && (endpoint !== 'updates' || typeof existing.r === 'string')
    && (endpoint !== 'stats' || sameOptionalList(existing.actions, fill.actions))
    && JSON.stringify(existing.b) === JSON.stringify(fill.b)
    && JSON.stringify(existing.bl) === JSON.stringify(fill.bl)
}

async function maybeStoreInvalidHint(budget, response, headers, invalidHeader, ctx) {
  if (!EDGE_ANSWERS_ENABLED || !ctx.invalidKey || !invalidHeader || !ctx.edgeKey || !ctx.canCache || ctx.kvCanary || response.status !== 400)
    return null
  const hint = parseInvalidHint(invalidHeader)
  if (!hint || !canSpend(budget))
    return null
  const text = await response.text()
  const stored = new Headers(headers)
  stored.set('Cache-Control', `public, max-age=${hint.ttl}`)
  stored.set('Cache-Tag', hint.tags)
  stored.set(EDGE_KIND_HEADER, 'invalid')
  if (await cachePut(budget, ctx.edgeKey, new Response(text, { status: 400, headers: stored })))
    console.log(`Invalid version answer SET for ${ctx.appId}`)
  return new Response(text, { status: response.status, statusText: response.statusText, headers })
}

async function maybeStoreEdgeFillHint(budget, response, headers, fillHeader, ctx) {
  if (!EDGE_ANSWERS_ENABLED || !fillHeader || !ctx.edgeKey || ctx.invalidKey || !ctx.canCache || response.status !== 200 || !canSpend(budget))
    return null
  const fill = parseEdgeFill(fillHeader, ctx.endpoint)
  // v7 answers live under the device values they were taught for, never at edgeKey.
  const fillKey = fill?.v === 7
    ? (ctx.blocked?.key && isBlockedDevice(ctx.blocked.body, fill) ? ctx.blocked.key : null)
    : ctx.edgeKey
  // A KV canary answer may only fill the cohort's own slot, and only it may.
  if (!fill || !fillKey || (fill.kv === true) !== ctx.kvCanary)
    return null
  const matchedExisting = fill.v === 7 ? ctx.blocked?.existingFill : ctx.existingFill
  if (isRedundantEdgeFillWrite(matchedExisting, fill, ctx.endpoint))
    return new Response(response.body, { status: response.status, statusText: response.statusText, headers })
  const text = await response.text()
  await storeEdgeFill(budget, fillKey, ctx.appId, ctx.endpoint, fill, text)
  return new Response(text, { status: response.status, statusText: response.statusText, headers })
}

/**
 * Worker answer: learn the edge fill / IP limit / invalid version 400 it
 * carries, without exposing them to the client. `ctx.invalidKey`: edgeKey is a
 * native version's (invalidVersionVariant), where only that 400 is stored.
 * `ctx.blocked`: { key, body, existingFill } of a request that may carry a v7
 * fill, stored at `key` only, and only when it was taught for this request's
 * values. `ctx.existingFill`: already-read fill for `edgeKey` so unchanged
 * fresh entries skip redundant Cache API puts.
 */
async function handleEdgeHints(budget, response, request, ctx) {
  const fillHeader = response.headers.get(EDGE_FILL_HEADER)
  const ipLimitHeader = response.headers.get(EDGE_IP_LIMIT_HEADER)
  const invalidHeader = response.headers.get(EDGE_INVALID_HEADER)
  if (!fillHeader && !ipLimitHeader && !invalidHeader)
    return response

  const headers = new Headers(response.headers)
  headers.delete(EDGE_FILL_HEADER)
  headers.delete(EDGE_IP_LIMIT_HEADER)
  headers.delete(EDGE_INVALID_HEADER)

  if (ipLimitHeader && canSpend(budget))
    await storeIpLimit(budget, ctx.hostname, request.headers.get('cf-connecting-ip'), Number.parseInt(ipLimitHeader, 10))

  const invalidResponse = await maybeStoreInvalidHint(budget, response, headers, invalidHeader, ctx)
  if (invalidResponse)
    return invalidResponse

  const fillResponse = await maybeStoreEdgeFillHint(budget, response, headers, fillHeader, ctx)
  if (fillResponse)
    return fillResponse

  return new Response(response.body, { status: response.status, statusText: response.statusText, headers })
}

export default {
  async fetch(request) {
    const url = new URL(request.url)
    const method = request.method
    // Cache API entries of hosts that reach the same workers are shared.
    const hostname = cacheHost(url.hostname)
    const budget = createBudget()

    // Buffer POST/PUT body once — reused for app_id parse and regional fallbacks.
    const requestBody = method === 'POST' || method === 'PUT'
      ? await request.arrayBuffer()
      : undefined

    // Check the edge cache for cacheable endpoints BEFORE routing to workers
    let appId = null
    let endpoint = null
    let body
    // Regions a stored restricted policy allows (enforcing builds), else null.
    let servingRegions = null
    let storedPolicy = null
    const forwardedHeaders = new Headers(request.headers)
    // Plain headers never carry ingress authority; workers use request.cf.colo.
    forwardedHeaders.delete('x-capgo-serving-ingress')
    forwardedHeaders.set(SNIPPET_FORWARD_HEADER, '1')
    let edgeKey = null
    // The edge key is the native version's own: only the worker's 400 is learned there.
    let invalidVariant = null
    // Entry of this device's v7 answer (blockedEdgeCacheKey), or null.
    let blockedKey = null
    let existingMainFill = null
    let existingKvFill = null
    let existingBlockedFill = null
    if (isCacheableEndpoint(url.pathname) || /\/(?:plugin\/)?updates\/manifest_size$/.test(url.pathname)) {
      endpoint = getEndpointName(url.pathname)
      body = parseJsonBody(requestBody)
      appId = extractAppIdFromRequest(request, url, body)
      invalidVariant = endpoint === 'updates' && typeof appId === 'string' ? invalidVersionVariant(request, url, body) : null
      try {
        const variant = appId ? invalidVariant ?? getEdgeVariant(endpoint, method, body) : null
        edgeKey = variant === null ? null : getEdgeCacheKey(hostname, appId, endpoint, method, variant)
        // v7 answers (auto-update strategy blocks): their own entry per native version.
        blockedKey = edgeKey && !invalidVariant && endpoint === 'updates' && method === 'POST' && EDGE_ANSWERS_ENABLED && !request.headers.has('Origin') ? blockedEdgeCacheKey(edgeKey, body) : null
      }
      catch {
        // A lone surrogate in a keyed field cannot be encoded: no edge entry.
        edgeKey = null
        blockedKey = null
      }

      if (edgeKey) {
        // null: the lookup failed, which must not read as nothing learned.
        const entry = await readEdgeCache(budget, edgeKey)
        storedPolicy = storedServingPolicy(entry.document)
        servingRegions = storedPolicy?.regions ?? null
        if (servingRegions) {
          // Restricted app: deny a deselected or unattested ingress here, and
          // never answer it from the edge (the worker answers allowed ones).
          const ingress = trustedIngressRegion(request.cf?.colo)
          if (!ingress || !servingRegions.includes(ingress))
            return Response.json({ error: 'serving_region_blocked', message: 'Requests from this region are blocked' }, { status: 403 })
        }
        // The KV cohort's answer only for its devices, as the database
        // answer's share (ks) says: other devices spend no subrequest. Without
        // a database answer here, the KV cohort reaches the worker (at 100%
        // KV, PLUGIN_STATE_KV_AUTHORITATIVE shares the answers instead).
        const answerPath = method === 'POST' && EDGE_ANSWERS_ENABLED && EDGE_ANSWER_PATHS.has(url.pathname)
        const mainFill = isPlainObject(entry.document) ? entry.document.fill : null
        const deviceId = Array.isArray(body) ? body[0]?.device_id : body?.device_id
        const kvRead = answerPath && isPlainObject(mainFill) && isKvCohort(mainFill, appId, deviceId)
        const kvEntry = kvRead ? await readEdgeCache(budget, kvEdgeCacheKey(edgeKey)) : {}
        const kvDoc = isPlainObject(kvEntry.document) ? kvEntry.document : null
        existingMainFill = mainFill
        existingKvFill = kvDoc?.fill ?? null
        const edgeDoc = isPlainObject(entry.document) || kvDoc
          ? { fill: entry.document?.fill, kvFill: kvDoc?.fill, kvRead }
          : null
        if (entry.response) {
          console.log(`Edge cache HIT (${entry.kind}) for ${appId}/${endpoint}/${method}`)
          if (entry.kind === 'onprem' && endpoint === 'stats' && Array.isArray(body))
            return onPremBatchAnswer(entry.response, body)
          return entry.response
        }
        // A restricted app is only answered by the worker (its document holds no fill).
        if (edgeDoc && (method === 'POST' || (method === 'PUT' && endpoint === 'channel_self')) && !servingRegions) {
          const rawBody = new TextDecoder().decode(requestBody)
          const answer = await tryEdgeAnswer(budget, request, url, endpoint, appId, body, rawBody, edgeDoc)
          if (answer)
            return answer
          // Off the channel's bundle: the worker may have taught this native
          // version's block. Leaves the worker fetch and the fill store.
          if (blockedKey && answerPath && !kvRead && isBlockedLookup(request, appId, mainFill, body) && canSpend(budget, 1, 2)) {
            const blockedEntry = await readEdgeCache(budget, blockedKey)
            const blockedFill = isPlainObject(blockedEntry.document) ? blockedEntry.document.fill : null
            existingBlockedFill = blockedFill
            const blockedAnswer = isPlainObject(blockedFill) && blockedFill.bl !== undefined
              ? await tryEdgeAnswer(budget, request, url, endpoint, appId, body, rawBody, { fill: blockedFill })
              : null
            if (blockedAnswer)
              return blockedAnswer
          }
        }
        // Nothing learned for this app here yet: answer /stats anyway, except
        // the share left to the worker to learn from.
        else if (entry.miss && endpoint === 'stats' && method === 'POST' && !isStatsLearnSample(appId, body)) {
          const answer = await tryEdgeAnswer(budget, request, url, endpoint, appId, body, new TextDecoder().decode(requestBody), {})
          if (answer)
            return answer
        }
      }
    }

    // Regional worker URLs - each worker is co-located with its database replica
    const WORKER_URL = {
      ASIA: 'https://plugin.as.capgo.app', // AS_INDIA DB (Mumbai)
      EUROPE: 'https://plugin.eu.capgo.app', // EU DB
      NORTH_AMERICA: 'https://plugin.na.capgo.app', // NA DB
      SOUTH_AMERICA: 'https://plugin.sa.capgo.app', // SA DB
      OCEANIA: 'https://plugin.oc.capgo.app', // OC DB
      AFRICA: 'https://plugin.af.capgo.app', // Google AF DB (africa-south1)
      MIDDLE_EAST: 'https://plugin.me.capgo.app', // Google ME DB (me-central1)
      HONG_KONG: 'https://plugin.hk.capgo.app', // Google HK DB (asia-east2)
      JAPAN: 'https://plugin.jp.capgo.app', // AS_JAPAN DB (Tokyo)
    }

    // Zone codes used for routing decisions
    const ZONE = {
      ASIA: 'AS',
      EUROPE: 'EU',
      NORTH_AMERICA: 'NA',
      SOUTH_AMERICA: 'SA',
      OCEANIA: 'OC',
      AFRICA: 'AF',
      MIDDLE_EAST: 'ME',
      HONG_KONG: 'HK',
      JAPAN: 'JP',
    }


    // Fallback order for each zone
    const zoneFallbackUrls = {
      [ZONE.HONG_KONG]: [WORKER_URL.HONG_KONG, WORKER_URL.JAPAN, WORKER_URL.ASIA],
      [ZONE.JAPAN]: [WORKER_URL.JAPAN, WORKER_URL.HONG_KONG, WORKER_URL.ASIA],
      [ZONE.ASIA]: [WORKER_URL.ASIA, WORKER_URL.HONG_KONG, WORKER_URL.EUROPE],
      [ZONE.AFRICA]: [WORKER_URL.AFRICA, WORKER_URL.ASIA, WORKER_URL.EUROPE],
      [ZONE.MIDDLE_EAST]: [WORKER_URL.MIDDLE_EAST, WORKER_URL.ASIA, WORKER_URL.EUROPE],
      [ZONE.EUROPE]: [WORKER_URL.EUROPE, WORKER_URL.NORTH_AMERICA],
      [ZONE.NORTH_AMERICA]: [WORKER_URL.NORTH_AMERICA, WORKER_URL.EUROPE],
      [ZONE.SOUTH_AMERICA]: [WORKER_URL.SOUTH_AMERICA, WORKER_URL.NORTH_AMERICA, WORKER_URL.EUROPE],
      [ZONE.OCEANIA]: [WORKER_URL.OCEANIA, WORKER_URL.HONG_KONG, WORKER_URL.ASIA],
    }

    // Use the cf object to obtain the colo of the request
    // colo: The three-letter IATA airport code of the data center that the request hit, for example, "DFW".
    // more on the cf object: https://developers.cloudflare.com/workers/runtime-apis/request#incomingrequestcfproperties
    const colo = request.cf?.colo
    const regionToZone = {
      EU: ZONE.EUROPE, NA: ZONE.NORTH_AMERICA, SA: ZONE.SOUTH_AMERICA, OC: ZONE.OCEANIA,
      AS_INDIA: ZONE.ASIA, AS_JAPAN: ZONE.JAPAN, HK: ZONE.HONG_KONG, AF: ZONE.AFRICA, ME: ZONE.MIDDLE_EAST,
    }
    const zone = regionToZone[trustedIngressRegion(colo)] ?? fallbackRoutingZone(request.cf)
    const pathWithQuery = url.pathname + url.search

    const regionByUrl = {
      [WORKER_URL.EUROPE]: 'EU', [WORKER_URL.NORTH_AMERICA]: 'NA', [WORKER_URL.SOUTH_AMERICA]: 'SA',
      [WORKER_URL.OCEANIA]: 'OC', [WORKER_URL.ASIA]: 'AS_INDIA', [WORKER_URL.JAPAN]: 'AS_JAPAN',
      [WORKER_URL.HONG_KONG]: 'HK', [WORKER_URL.AFRICA]: 'AF', [WORKER_URL.MIDDLE_EAST]: 'ME',
    }
    const zoneUrls = zoneFallbackUrls[zone] || [WORKER_URL.EUROPE]
    // A direct call to a regional worker host keeps that worker first.
    const ownWorker = Object.values(WORKER_URL).find(target => target === `https://${url.hostname}`)
    const preferred = ownWorker ? [ownWorker, ...zoneUrls.filter(target => target !== ownWorker)].slice(0, 3) : zoneUrls
    // A known restricted app only reaches workers of its allowed regions.
    const fallbackUrls = servingRegions
      ? [...new Set([...preferred, ...Object.values(WORKER_URL)])].filter(target => servingRegions.includes(regionByUrl[target])).slice(0, 3)
      : preferred
    // Set once a worker is skipped or fails; an on-prem answer seen after that is served but not cached.
    let fallbackFailure = false
    // Budget order: a fetch for every worker left, then the /updates IP limit
    // write (it keeps edge answers away from a limited IP), then the breaker.
    const hintReserve = endpoint === 'updates' ? 1 : 0
    // Its unfiltered original-origin fallback is forbidden too.
    const fallbackReserve = servingRegions ? 0 : 1

    for (let index = 0; index < fallbackUrls.length; index++) {
      const workerUrl = fallbackUrls[index]
      const fetchesLeft = fallbackUrls.length - index
      const circuit = canSpend(budget, 1, fetchesLeft + (index > 0 ? hintReserve : 0) + fallbackReserve)
        ? await readCircuit(budget, hostname, colo, workerUrl)
        : { healthy: true, hasEntry: false }
      // Skip unhealthy workers (circuit is open)
      if (!circuit.healthy) {
        fallbackFailure = true
        console.log(`Skipping ${workerUrl} (circuit open for ${colo})`)
        continue
      }
      if (!canSpend(budget, 1, fallbackReserve))
        break

      let timeoutId
      const abortController = new AbortController()
      try {
        timeoutId = setTimeout(() => abortController.abort(), TIMEOUT_MS)

        budget.used++
        const response = await fetch(`${workerUrl}${pathWithQuery}`, {
          method: request.method,
          headers: forwardedHeaders,
          redirect: 'manual',
          body: requestBody ? requestBody.slice(0) : undefined,
          signal: abortController.signal,
        })

        clearTimeout(timeoutId)

        // The worker could not read its policy store: an outage of that one
        // store, not of this worker. Answer it without opening the circuit.
        if (servingRegionReaderEpoch && response.status === 503 && response.headers.get(SERVING_POLICY_UNAVAILABLE_HEADER) === 'unavailable')
          return withoutHeader(response, SERVING_POLICY_UNAVAILABLE_HEADER)

        // Learn a restricted app's policy once per entry, so this data center
        // denies its deselected devices without a worker request.
        const learnedRegions = servingRegionReaderEpoch && appId ? parseServingRegionsHeader(response.headers.get(SERVING_REGIONS_HEADER)) : null
        const learnedGeneration = response.headers.get(SERVING_POLICY_GENERATION_HEADER)
        if (learnedRegions && GENERATION_RE.test(learnedGeneration ?? '') && response.status < 500 && edgeKey
          && isNewerGeneration(learnedGeneration, storedPolicy) && canSpend(budget, 1, hintReserve))
          await storeServingPolicy(budget, edgeKey, appId, learnedRegions, learnedGeneration)

        // Check for server errors (5xx) - infrastructure problem
        if (response.status >= 500) {
          fallbackFailure = true
          console.log(`${workerUrl} returned ${response.status}, marking unhealthy`)
          if (canSpend(budget, 1, fetchesLeft - 1 + hintReserve + fallbackReserve))
            await markUnhealthy(budget, hostname, colo, workerUrl)
          continue // try fallback
        }

        // Success (2xx, 3xx, 4xx) - worker is healthy
        if (circuit.hasEntry && canSpend(budget, 1, hintReserve + fallbackReserve))
          await cacheDelete(budget, getCircuitBreakerCacheKey(hostname, colo, workerUrl))
        console.log(`Request served by ${workerUrl}`)
        // A KV canary response must not seed any cache shared with DB/control
        // devices. Keep rate-limit hints, but never learn its app-wide answers.
        // X-Plugin-State-Shared: KV is authoritative (every device reads it).
        const kvCanary = !!response.headers.get('X-Plugin-State')?.startsWith('kv') && response.headers.get('X-Plugin-State-Shared') !== '1'
        // A restricted answer never seeds an app-wide edge answer.
        const canCacheWorkerAnswer = !response.headers.has(SERVING_REGIONS_HEADER) && !kvCanary

        // Check if this is an on-prem response that should be cached
        if (appId && endpoint) {
          try {
            const responseBody = await response.clone().json()

            // Return on the first on-prem answer. Confirming with another worker costs
            // extra subrequests and blows the Enterprise snippet limit (5), which turns
            // every on-prem request into a 1101. Stale on-prem entries from replica lag
            // are purged by tag on app/version create. During a partial outage the answer is
            // served but not cached.
            if (isOnPremResponse(response.status, responseBody) && !response.headers.has(EDGE_IP_LIMIT_HEADER)) {
              console.log(`On-prem detected by ${workerUrl} for ${appId}${fallbackFailure ? ' (after fallback failure, not caching)' : ''}`)
              if (!fallbackFailure && edgeKey && canCacheWorkerAnswer)
                await setEdgeRateLimitCache(budget, edgeKey, ONPREM_CACHE_CONFIG, { appId, endpoint, method, responseBody, status: response.status, responseHeaders: response.headers })
              return buildOnPremResponse(appId, responseBody, response.status, response.headers)
            }

            // Batch /stats of an on-prem app: stored as the single event 429.
            if (endpoint === 'stats' && isOnPremBatchResponse(response.status, responseBody) && !fallbackFailure && edgeKey && canCacheWorkerAnswer) {
              const retryAfterSeconds = getCacheTtlSeconds(response.headers, null)
              const moreInfo = retryAfterSeconds ? { rateLimitResetAt: Date.now() + retryAfterSeconds * 1000, retryAfterSeconds } : {}
              await setEdgeRateLimitCache(budget, edgeKey, ONPREM_CACHE_CONFIG, { appId, endpoint, method, responseBody: { error: ON_PREMISE_ERROR, message: ON_PREMISE_MESSAGE, moreInfo }, status: 429, responseHeaders: response.headers })
              return new Response(JSON.stringify(responseBody), { status: response.status, statusText: response.statusText, headers: response.headers })
            }

            if (isPlanUpgradeResponse(response.status, responseBody)) {
              // Cache plan-upgrade responses for a short TTL to reduce burst traffic
              if (edgeKey && canCacheWorkerAnswer)
                await setEdgeRateLimitCache(budget, edgeKey, PLAN_UPGRADE_CACHE_CONFIG, { appId, endpoint, method, responseBody, status: response.status, responseHeaders: response.headers })

              const newHeaders = new Headers(response.headers)
              newHeaders.set('Content-Type', 'application/json')
              newHeaders.set('X-Plan-Upgrade-Cached', 'false')
              newHeaders.set('X-Plan-Upgrade-App-Id', appId)

              return new Response(JSON.stringify(responseBody), {
                status: response.status,
                headers: newHeaders,
              })
            }
          }
          catch {
            // Response is not JSON or parsing failed - skip on-prem cache check and return original response
          }
          return await handleEdgeHints(budget, response, request, {
            hostname,
            edgeKey,
            appId,
            endpoint,
            canCache: !fallbackFailure && !response.headers.has(SERVING_REGIONS_HEADER),
            kvCanary,
            invalidKey: invalidVariant !== null,
            blocked: blockedKey ? { key: blockedKey, body, existingFill: existingBlockedFill } : null,
            existingFill: kvCanary ? existingKvFill : existingMainFill,
          })
        }

        return response
      }
      catch (error) {
        abortController.abort()
        clearTimeout(timeoutId)
        // Network failure or timeout - mark unhealthy
        fallbackFailure = true
        console.log(`${workerUrl} failed: ${error.message}, marking unhealthy`)
        if (canSpend(budget, 1, fetchesLeft - 1 + hintReserve + fallbackReserve))
          await markUnhealthy(budget, hostname, colo, workerUrl)
        // continue to next fallback
      }
      finally {
        clearTimeout(timeoutId)
      }
    }

    if (servingRegions || !canSpend(budget, 1, 0)) {
      console.log('Subrequest budget exhausted, no worker answered')
      return new Response(JSON.stringify({ error: 'service_unavailable', message: 'Service temporarily unavailable' }), {
        status: 503,
        headers: { 'Content-Type': 'application/json', 'Retry-After': '30' },
      })
    }

    console.log('All workers failed, falling back to original request')

    // All workers failed or are unhealthy - try the original request as last resort.
    // Body was consumed into requestBody — rebuild Request when needed.
    // With the forward header: a regional worker host must not run this snippet again.
    if (requestBody) {
      return fetch(new Request(request.url, {
        method: request.method,
        headers: forwardedHeaders,
        body: requestBody.slice(0),
      }))
    }
    return fetch(new Request(request, { headers: forwardedHeaders }))
  },
}
