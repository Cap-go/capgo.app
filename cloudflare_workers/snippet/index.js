/* global __CAPGO_SNIPPET_SERVING_EPOCH__ */
import { trustedIngressRegion } from '../../backend/functions/_backend/plugin_runtime/utils/servingRegionIngress.ts'
import { parseServingRegions } from '../../backend/functions/_backend/plugin_runtime/utils/servingRegions.ts'

import { servingRegionReaderEpoch } from '../../backend/functions/_backend/plugin_runtime/utils/servingRegionRollout.js'

// Rules to match requests this Snippet will handle
// Expression
// Owned expression set by CI: scripts/snippet/owned-expression.ts
// (http.host eq "plugin.capgo.app")
// or (http.host eq "updater.capgo.com.cn")
// or (http.request.full_uri wildcard "*api.capgo.app/updates*")
// or (http.request.full_uri wildcard "*api.capgo.app/plugin/*")
// or (http.request.full_uri wildcard "*api.capgo.app/stats")
// or (http.request.full_uri wildcard "*api.capgo.app/channel_self")
// or (http.host eq "plugin.eu.capgo.app" and http.request.uri.path in {"/updates" "/stats" "/channel_self" "/updates/manifest_size" "/plugin/updates" "/plugin/stats" "/plugin/channel_self" "/plugin/updates/manifest_size"} and not any(http.request.headers.names[*] == "x-capgo-snippet-forward"))
// Circuit breaker configuration
const TIMEOUT_MS = 3000 // 3 seconds - matches plugin timeout
const CIRCUIT_RESET_MS = 5 * 60 * 1000 // 5 minutes before retrying unhealthy worker

// Business snippets get 3 subrequests (5 on Enterprise), and Cache API calls
// count: exceeding the limit turns requests into 1101 errors (#3575).
// Every fetch and cache call goes through the budget below; optional cache
// writes and secondary lookups are skipped instead of failing the request.
const MAX_SUBREQUESTS = 3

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
const CACHE_HOSTS = { 'api.capgo.app': 'plugin.capgo.app', 'plugin.eu.capgo.app': 'plugin.capgo.app' }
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
const CT = 'Content-Type'
const JSON_CT = 'application/json'
const NO_NEW_BODY_JSON = '{"error":"no_new_version_available","message":"No new version available","kind":"up_to_date"}'
const OFFER_PKGS = new Set(['all', 'zip', 'delta'])
const CC = 'Cache-Control'
const RA = 'Retry-After'
const RLR = 'X-RateLimit-Reset'
const CTAG = 'Cache-Tag'
const isStr = value => typeof value === 'string'
const isNum = value => typeof value === 'number'
const isBool = value => typeof value === 'boolean'

// Nearest-hub routing fallback for unknown/new Cloudflare colos (unrestricted
// routing only — serving_regions enforcement still fails closed via
// trustedIngressRegion). Uses free request.cf coordinates (0 subrequests).
// Hub coordinates match the 9 GCP placement regions in cloudflare_workers/plugin/cloudflare.config.ts.
const WORKER_HUBS = [
  'eu', 45.46, 9.19, // gcp:europe-west8 (Milan)
  'na', 39.96, -83, // gcp:us-east5 (Columbus)
  'sa', -23.55, -46.63, // gcp:southamerica-east1 (Sao Paulo)
  'oc', -33.87, 151.21, // gcp:australia-southeast1 (Sydney)
  'as', 19.08, 72.88, // gcp:asia-south1 (Mumbai)
  'jp', 35.68, 139.65, // gcp:asia-northeast1 (Tokyo)
  'hk', 22.32, 114.17, // gcp:asia-east2 (Hong Kong)
  'af', -26.2, 28.05, // gcp:africa-south1 (Johannesburg)
  'me', 25.29, 51.53, // gcp:me-central1 (Doha)
]
// Key order matches the historical WORKER_URL fallback priority for restricted apps.
const REGION_TO_CODE = { AS_INDIA: 'as', EU: 'eu', NA: 'na', SA: 'sa', OC: 'oc', AF: 'af', ME: 'me', HK: 'hk', AS_JAPAN: 'jp' }
const FALLBACK_CODES = { hk: 'hkjpas', jp: 'jphkas', as: 'ashkeu', af: 'afaseu', me: 'measeu', eu: 'euna', na: 'naeu', sa: 'sanaeu', oc: 'ochkas' }
const CONTINENT_CODES = { EU: 'eu', NA: 'na', SA: 'sa', OC: 'oc', AF: 'af', AS: 'as' }
const workerUrlFor = code => `https://plugin.${code}.capgo.app`

function parseCfCoord(value, maxAbs) {
  if (!isNum(value) && !(isStr(value) && value.trim() !== ''))
    return null
  const num = Number(value)
  return Number.isFinite(num) && Math.abs(num) <= maxAbs ? num : null
}

function fallbackRoutingCode(cf) {
  const lat = parseCfCoord(cf?.latitude, 90)
  const lon = parseCfCoord(cf?.longitude, 180)
  if (lat !== null && lon !== null && (lat || lon)) {
    const rad = Math.PI / 180
    const sLat = Math.sin(lat * rad)
    const cLat = Math.cos(lat * rad)
    let best = 'eu'
    let bestCos = -2
    for (let i = 0; i < WORKER_HUBS.length; i += 3) {
      const cos = sLat * Math.sin(WORKER_HUBS[i + 1] * rad) + cLat * Math.cos(WORKER_HUBS[i + 1] * rad) * Math.cos((lon - WORKER_HUBS[i + 2]) * rad)
      if (cos > bestCos) {
        bestCos = cos
        best = WORKER_HUBS[i]
      }
    }
    return best
  }
  return (isStr(cf?.continent) && CONTINENT_CODES[cf.continent.toUpperCase()]) || 'eu'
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

function offerEdgeCacheKey(edgeKey, versionName, pkg) {
  return `${edgeKey.replace('/__internal__/edge-v4/', '/__internal__/edge-v4-offer/')}/v${encodeURIComponent(versionName)}/${pkg}`
}

/**
 * /updates answers depend on platform and default channel; null when the
 * channel is too long to key on, or either is a URL dot segment (`.`, `..`:
 * the cache key URL would drop it and share another variant's entry).
 */
function getEdgeVariant(endpoint, method, body) {
  if (endpoint !== 'updates' || method !== 'POST' || !isPlainObject(body))
    return ''
  const channel = isStr(body.defaultChannel) ? body.defaultChannel : ''
  const platform = isStr(body.platform) ? body.platform : ''
  if (channel.length > MAX_EDGE_CHANNEL_LENGTH || channel === '.' || channel === '..' || platform === '.' || platform === '..')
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
  for (const name of [RA, RLR, CC, 'Content-Length'])
    headers.delete(name)
  headers.set(CT, JSON_CT)
  headers.set('X-Onprem-Count', String(events.length))
  const results = events.map((_, index) => ({ status: 'error', error: ON_PREMISE_ERROR, message: ON_PREMISE_MESSAGE, index }))
  return new Response(JSON.stringify({ status: 'ok', results }), { status: 200, headers })
}

// Endpoints that should be checked for on-prem caching
const ONPREM_CACHEABLE_ENDPOINTS = ['/updates', '/stats', '/channel_self']

// Bounded in-isolate state (0 subrequests) keyed per Cache instance so Cloudflare
// isolates share it across requests while each test's fresh Cache stays isolated.
const MAX_LOCAL_CIRCUITS = 128
const MAX_LOCAL_IP_LIMITS = 512
const localStates = new WeakMap()
let fallbackLocalState = null

function getLocalState() {
  const cacheObj = typeof caches === 'undefined' ? null : caches?.default
  if (cacheObj && (typeof cacheObj === 'object' || typeof cacheObj === 'function')) {
    let state = localStates.get(cacheObj)
    if (!state) {
      state = { circuits: new Map(), ipLimits: new Map(), seq: 0 }
      localStates.set(cacheObj, state)
    }
    return state
  }
  if (!fallbackLocalState)
    fallbackLocalState = { circuits: new Map(), ipLimits: new Map(), seq: 0 }
  return fallbackLocalState
}

function setBounded(map, key, value, maxSize) {
  if (map.has(key))
    map.delete(key)
  else if (map.size >= maxSize)
    map.delete(map.keys().next().value)
  map.set(key, value)
}

function localCircuitKey(hostname, colo, workerUrl) {
  return `${cacheHost(hostname)}|${colo ?? ''}|${workerUrl}`
}

function localCircuitSeq(hostname, colo, workerUrl) {
  const { circuits } = getLocalState()
  const key = localCircuitKey(hostname, colo, workerUrl)
  const entry = circuits.get(key)
  if (entry === undefined)
    return 0
  if (Date.now() - entry.at >= CIRCUIT_RESET_MS) {
    circuits.delete(key)
    return 0
  }
  return entry.seq
}

function markLocalCircuitOpen(hostname, colo, workerUrl) {
  const state = getLocalState()
  state.seq++
  setBounded(state.circuits, localCircuitKey(hostname, colo, workerUrl), { at: Date.now(), seq: state.seq }, MAX_LOCAL_CIRCUITS)
}

function clearLocalCircuit(hostname, colo, workerUrl) {
  getLocalState().circuits.delete(localCircuitKey(hostname, colo, workerUrl))
}

function localIpLimitKey(hostname, ip) {
  return `${cacheHost(hostname)}|${ip}`
}

function rememberLocalIpLimit(hostname, ip, resetAtMs) {
  setBounded(getLocalState().ipLimits, localIpLimitKey(hostname, ip), resetAtMs, MAX_LOCAL_IP_LIMITS)
}

function isLocalIpLimited(hostname, ip) {
  const { ipLimits } = getLocalState()
  const key = localIpLimitKey(hostname, ip)
  const resetAtMs = ipLimits.get(key)
  if (resetAtMs === undefined)
    return false
  if (Date.now() >= resetAtMs) {
    ipLimits.delete(key)
    return false
  }
  return true
}

async function markUnhealthy(budget, hostname, colo, workerUrl) {
  const response = new Response(JSON.stringify({ unhealthyAt: Date.now() }), {
    headers: {
      [CT]: JSON_CT,
      [CC]: `max-age=${Math.floor(CIRCUIT_RESET_MS / 1000)}`,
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
  return (typeof __CAPGO_SNIPPET_SERVING_EPOCH__ !== 'undefined' ? __CAPGO_SNIPPET_SERVING_EPOCH__ : servingRegionReaderEpoch) ? pathname.replace(/^\/plugin(?=\/)/, '') : pathname
}

function getEndpointName(pathname) {
  pathname = policyEndpointPath(pathname)
  for (const ep of ONPREM_CACHEABLE_ENDPOINTS) {
    if (matchesEndpoint(pathname, ep))
      return ep.slice(1)
  }
  return 'unknown'
}

function isCacheableEndpoint(pathname) {
  return ONPREM_CACHEABLE_ENDPOINTS.some(ep => matchesEndpoint(policyEndpointPath(pathname), ep))
}

function nonNegFloor(value) {
  return isNum(value) && Number.isFinite(value) && value >= 0 ? Math.floor(value) : null
}

function getRetryAfterSeconds(headers, responseBody) {
  const header = headers.get(RA)
  if (header) {
    const seconds = nonNegFloor(Number.parseFloat(header.trim()))
    if (seconds !== null)
      return seconds
  }
  return nonNegFloor(responseBody?.moreInfo?.retryAfterSeconds) ?? nonNegFloor(responseBody?.retryAfterSeconds)
}

function getCacheTtlSeconds(headers, responseBody) {
  const cacheControl = headers.get(CC)
  if (cacheControl) {
    const directives = cacheControl.split(',').map(part => part.trim().toLowerCase())
    if (directives.includes('no-store'))
      return null
    for (const prefix of ['s-maxage=', 'max-age=']) {
      const entry = directives.find(part => part.startsWith(prefix))
      if (entry) {
        const seconds = Number.parseInt(entry.slice(prefix.length), 10)
        if (Number.isFinite(seconds) && seconds > 0)
          return seconds
      }
    }
  }

  // Fall back to Retry-After so on_premise / plan-upgrade responses still edge-cache
  // and skip the worker for the client backoff window.
  const retryAfter = getRetryAfterSeconds(headers, responseBody)
  return isNum(retryAfter) && retryAfter > 0 ? retryAfter : null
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

  const resetHeader = headers.get(RLR)
  if (resetHeader) {
    const parsed = Number.parseInt(resetHeader, 10)
    if (Number.isFinite(parsed)) {
      resetAtSec = parsed
      remaining = Math.max(0, parsed - nowSec)
      headers.set(RA, String(remaining))
      headers.set(RLR, String(parsed))
      headers.set(CC, remaining <= 0 ? 'private, no-store' : `public, max-age=${remaining}`)
    }
  }

  let body = cachedResponse.body
  try {
    const text = await cachedResponse.clone().text()
    const json = JSON.parse(text)
    if (json?.moreInfo && typeof json.moreInfo === 'object' && isNum(remaining)) {
      json.moreInfo.retryAfterSeconds = remaining
      if (isNum(resetAtSec))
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
  const epoch = typeof __CAPGO_SNIPPET_SERVING_EPOCH__ !== 'undefined' ? __CAPGO_SNIPPET_SERVING_EPOCH__ : servingRegionReaderEpoch
  if (!epoch || !isPlainObject(document) || !isPlainObject(document.sp) || document.sp.e !== epoch
    || !isStr(document.sp.g) || !GENERATION_RE.test(document.sp.g))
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
  const epoch = typeof __CAPGO_SNIPPET_SERVING_EPOCH__ !== 'undefined' ? __CAPGO_SNIPPET_SERVING_EPOCH__ : servingRegionReaderEpoch
  const response = new Response(JSON.stringify({ sp: { e: epoch, r: regions, g: generation } }), {
    headers: {
      [CT]: JSON_CT,
      [CC]: `public, max-age=${SERVING_POLICY_TTL_SECONDS}`,
      [CTAG]: updatesAppCacheTag(appId),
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
  headers.set(CC, `public, max-age=${cacheTtl}`)

  const nowSec = Math.floor(Date.now() / 1000)
  const retryAfter = getRetryAfterSeconds(headers, responseBody)
  const fromBodyReset = isNum(responseBody?.moreInfo?.rateLimitResetAt)
    ? Math.ceil(responseBody.moreInfo.rateLimitResetAt / 1000)
    : null

  if (isNum(fromBodyReset) && Number.isFinite(fromBodyReset)) {
    headers.set(RLR, String(fromBodyReset))
    headers.set(RA, String(Math.max(0, fromBodyReset - nowSec)))
    return
  }

  if (isNum(retryAfter)) {
    if (!headers.has(RA))
      headers.set(RA, String(retryAfter))
    if (!headers.has(RLR))
      headers.set(RLR, String(nowSec + retryAfter))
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
  return (typeof __CAPGO_SNIPPET_SERVING_EPOCH__ !== 'undefined' ? __CAPGO_SNIPPET_SERVING_EPOCH__ : servingRegionReaderEpoch) ? `${tags},${updatesAppCacheTag(appId)}` : tags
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
  headers.set(CT, JSON_CT)
  headers.set(CTAG, cacheTagFor(`${config.tagPrefix}:${appId}`, appId, responseHeaders))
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
  return (status === 429 && responseBody?.error === ON_PREMISE_ERROR) || responseBody?.isOnprem === true
}

function isPlanUpgradeResponse(status, responseBody) {
  return status === 429 && responseBody?.error === 'need_plan_upgrade'
}

function buildRateLimitResponse(headerPrefix, appId, responseBody, status, responseHeaders) {
  const newHeaders = new Headers(responseHeaders)
  newHeaders.set(CT, JSON_CT)
  newHeaders.set(`${headerPrefix}-Cached`, 'false')
  newHeaders.set(`${headerPrefix}-App-Id`, appId)
  return new Response(JSON.stringify(responseBody), { status, headers: newHeaders })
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
    return first && typeof first === 'object' && isStr(first.app_id) && first.app_id ? first.app_id : null
  }
  return body && typeof body === 'object' ? (body.app_id ?? null) : null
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

/** Shared 32-bit FNV-1a hash used by edge sampling, KV cohorting, and device hashes. */
function fnv1a(input) {
  let hash = 0x811C9DC5
  for (const char of input) {
    hash ^= char.codePointAt(0) ?? 0
    hash = Math.imul(hash, 0x01000193)
  }
  return hash >>> 0
}

/** Same FNV-1a bucket as the worker's UPDATES_EDGE_CACHE sampling. */
function edgeBucket(appId, deviceId) {
  return fnv1a(`${appId}:${deviceId}`) % 10000
}

/** Same FNV-1a bucket as the worker's pluginStateBucket (KV canary cohort). */
function pluginStateBucket(appId, deviceId) {
  return fnv1a(`plugin-state:${appId}:${deviceId}`) % 10000
}

/** The worker serves this device from KV (fill.ks: its KV share). */
function isKvCohort(fill, appId, deviceId) {
  const share = isNum(fill?.ks) ? fill.ks : 0
  if (share >= 10000)
    return true
  return share > 0 && isStr(deviceId) && deviceId !== '' && pluginStateBucket(appId, deviceId.toLowerCase()) < share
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
  return value === undefined || (isStr(value) && value.length <= maxLength)
}

function fixSemver(version) {
  const dots = (version.match(/\./g) ?? []).length
  return dots === 0 ? `${version}.0.0` : dots === 1 ? `${version}.0` : version
}

/**
 * Plugins the worker answers from its read cache. Stricter on purpose: plain
 * x.y.z only, no v4 and older, no deprecated plugin, and with the legacy
 * channel_self store bound (fill.cs) none of the plugins that use it.
 */
function isAnswerablePluginVersion(pluginVersion, legacyChannelSelfStore) {
  const match = isStr(pluginVersion) ? PLAIN_SEMVER_RE.exec(pluginVersion) : null
  if (!match)
    return false
  const major = Number(match[1])
  return major >= 8 || (major >= 5 && Number(match[2]) >= (legacyChannelSelfStore ? 34 : major === 5 ? 10 : 25))
}

/** snippetDeviceHash (snippetEdgeAnswer.ts): FNV-1a of app and lowercased device id, 8 hex digits. */
function deviceHash(appId, deviceId) {
  return fnv1a(`${appId}:${deviceId.toLowerCase()}`).toString(16).padStart(8, '0')
}

/** v6: the app has a few device overrides, listed so the worker answers those devices. */
function isExcludedDevice(fill, appId, deviceId) {
  return Array.isArray(fill.xd) && (!isStr(deviceId) || fill.xd.includes(deviceHash(appId, deviceId)))
}

const CANONICAL_SEMVER_RE = /^(\d+)\.(\d+)\.(\d+)(?:-([\da-z.-]+))?(?:\+[\da-z-]+(?:\.[\da-z-]+)*)?$/i

function isCanonicalSemver(value) {
  const match = isStr(value) && value.length <= MAX_SEMVER_LENGTH ? CANONICAL_SEMVER_RE.exec(value) : null
  return match !== null
    && [match[1], match[2], match[3]].every(number => SEMVER_CORE_NUMBER_RE.test(number))
    && (match[4] === undefined || match[4].split('.').every(id => SEMVER_PRERELEASE_ID_RE.test(id) && (!/^\d+$/.test(id) || SEMVER_CORE_NUMBER_RE.test(id))))
}

function isBuiltinRule(rule) {
  return isPlainObject(rule) && ['prod', 'dev', 'device', 'emulator'].every(key => isBool(rule[key]))
}

function isBuiltinDevice(body, rule) {
  const plugin = isStr(body.plugin_version) ? PLAIN_SEMVER_RE.exec(body.plugin_version) : null
  return isPlainObject(rule)
    && plugin !== null && (Number(plugin[1]) > 6 || (Number(plugin[1]) === 6 && Number(plugin[2]) >= 2))
    && isCanonicalSemver(body.version_build)
    && isStoreBinary(body)
    && (body.is_prod === true ? rule.prod === true : rule.dev === true)
    && (body.is_emulator === true ? rule.emulator === true : rule.device === true)
}

/** plugin_parser turns version_name `builtin` into version_build (kept as is when canonical). */
function isStoreBinary(body) {
  return body.version_name === 'builtin' || body.version_name === body.version_build
}

function isBlockedCandidate(body) {
  return isPlainObject(body)
    && isStr(body.version_name) && body.version_name !== ''
    && isCanonicalSemver(body.version_build)
    && isStr(body.plugin_version) && PLAIN_SEMVER_RE.test(body.plugin_version)
}

function blockedEdgeCacheKey(edgeKey, body) {
  if (!isBlockedCandidate(body))
    return null
  return `${edgeKey.replace('/__internal__/edge-v4/', '/__internal__/edge-v4-blocked/')}/v${encodeURIComponent(body.version_build)}/p${encodeURIComponent(body.plugin_version)}/${isStoreBinary(body) ? 'b' : 'o'}`
}

function isBlockedRule(rule) {
  return isPlainObject(rule)
    && BLOCKED_ACTIONS.has(rule.a)
    && isCanonicalSemver(rule.vb)
    && isStr(rule.pv) && PLAIN_SEMVER_RE.test(rule.pv)
    && isBool(rule.ob)
}

function isBlockedDevice(body, fill) {
  return isBlockedCandidate(body)
    && isBlockedRule(fill.bl)
    && body.version_build === fill.bl.vb
    && body.plugin_version === fill.bl.pv
    && isStoreBinary(body) === fill.bl.ob
    && (body.version_name === 'builtin' ? body.version_build : body.version_name) !== fill.n
}

function isBlockedLookup(request, appId, mainFill, body) {
  return isPlainObject(mainFill)
    && mainFill.sb === true
    && mainFill.e === 'updates' && mainFill.kv !== true && mainFill.b === undefined
    && isStr(mainFill.n) && mainFill.n !== 'builtin'
    && isBlockedCandidate(body)
    && (body.version_name === 'builtin' ? body.version_build : body.version_name) !== mainFill.n
    && isLiveEdgeFill(mainFill, appId, body.device_id)
    && !isProviderNetwork(request, mainFill)
    && !isExcludedDevice(mainFill, appId, body.device_id)
    && isAnswerablePluginVersion(body.plugin_version, mainFill.cs)
    && (!body.key_id || !mainFill.k || body.key_id === mainFill.k)
}

function isCommonBody(body, appId) {
  return isPlainObject(body)
    && body.app_id === appId
    && isStr(body.device_id) && DEVICE_ID_RE.test(body.device_id)
    && isBool(body.is_emulator) && isBool(body.is_prod)
    && isOptionalString(body.install_source, 64)
    && isOptionalString(body.key_id, 20)
}

/** The worker's canServeUpToDateFromCache, plus the request schema it validates first. */
function isAnswerableUpdatesBody(body, appId, fill) {
  return isCommonBody(body, appId)
    && DEVICE_PLATFORMS.has(body.platform)
    && isStr(body.version_name) && body.version_name !== ''
    && (fill.bl !== undefined ? isBlockedDevice(body, fill) : fill.b ? isBuiltinDevice(body, fill.b) : body.version_name === fill.n)
    && isStr(body.version_build) && body.version_build !== 'unknown'
    && (fill.b || fill.bl !== undefined ? isCanonicalSemver(body.version_build) : isParsableVersionBuild(body.version_build))
    && !isExcludedDevice(fill, appId, body.device_id)
    && isAnswerablePluginVersion(body.plugin_version, fill.cs)
    && isOptionalString(body.defaultChannel, MAX_EDGE_CHANNEL_LENGTH)
    // A key mismatch is answered by the worker (key_id_mismatch for current plugins).
    && (!body.key_id || !fill.k || body.key_id === fill.k)
}

function isAnswerableChannelSelfBody(body, appId) {
  return isCommonBody(body, appId)
    && DEVICE_PLATFORMS.has(body.platform)
    && isStr(body.version_name)
    && isStr(body.version_build) && isAnswerableStatsVersionBuild(body.version_build)
    && isAnswerablePluginVersion(body.plugin_version, true)
    && ['defaultChannel', 'channel', 'custom_id', 'version_os'].every(key => isOptionalString(body[key]))
}

function isOfferRule(of, n, k) {
  return isPlainObject(of)
    && of.ro === undefined
    && of.ob === undefined
    && isStr(of.ver) && of.ver !== '' && of.ver !== 'builtin' && of.ver === n
    && OFFER_PKGS.has(of.pkg)
    && (of.key === null || isStr(of.key)) && of.key === k
    && ['prod', 'dev', 'device', 'emulator'].every(flag => isBool(of[flag]))
    && Number.isSafeInteger(of.chId) && of.chId > 0
    && isStr(of.chName) && of.chName !== '' && of.chName.length <= MAX_EDGE_CHANNEL_LENGTH
    && (of.bps === undefined || (isNum(of.bps) && of.bps > 0 && of.bps <= 10000))
}

function isAnswerableOfferBody(body, appId, fill) {
  const of = fill.of
  if (!isPlainObject(of) || !isCommonBody(body, appId))
    return false
  const offerBps = isNum(of.bps) ? Math.min(fill.bps, of.bps) : fill.bps
  if (edgeBucket(appId, body.device_id.toLowerCase()) >= offerBps)
    return false
  return DEVICE_PLATFORMS.has(body.platform)
    && isStr(body.version_name) && body.version_name !== '' && body.version_name !== of.ver
    && isStr(body.version_build) && body.version_build !== 'unknown'
    && isParsableVersionBuild(body.version_build)
    && !(body.version_name === 'builtin' && (body.version_build === of.ver || fixSemver(body.version_build) === of.ver))
    && !isExcludedDevice(fill, appId, body.device_id)
    && isAnswerablePluginVersion(body.plugin_version, fill.cs)
    && isOptionalString(body.defaultChannel, MAX_EDGE_CHANNEL_LENGTH)
    && (!body.key_id || !of.key || body.key_id === of.key)
    && (body.is_prod === true ? of.prod === true : of.dev === true)
    && (body.is_emulator === true ? of.emulator === true : of.device === true)
}

function isValidStatsMetadata(metadata) {
  if (metadata === undefined)
    return true
  if (!isPlainObject(metadata))
    return false
  const entries = Object.entries(metadata)
  return entries.length <= 30 && entries.every(([key, value]) => key.length <= 64 && isStr(value) && value.length <= 2048)
}

function isParsableVersionBuild(versionBuild) {
  if (!isStr(versionBuild))
    return false
  const version = fixSemver(versionBuild)
  return version.length <= MAX_SEMVER_LENGTH && isSemver(version)
}

function isAnswerableStatsVersionBuild(versionBuild) {
  return versionBuild === undefined || versionBuild === '' || isParsableVersionBuild(versionBuild)
}

function invalidVersionVariant(request, url, body) {
  if (!EDGE_ANSWERS_ENABLED || request.method !== 'POST' || url.pathname !== '/updates' || request.headers.has('Origin')
    || !isPlainObject(body) || !isStr(body.device_id) || !body.device_id)
    return null
  const version = body.version_build
  if (!isStr(version) || !version || version.length > MAX_SEMVER_LENGTH || isParsableVersionBuild(version))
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

function isAnswerableStatsAction(action, versionName) {
  if (!isStr(action) || action === 'set')
    return false
  if (action.endsWith('_fail') && !(isStr(versionName) && versionName.indexOf(':') > 0))
    return false
  return STATS_ACTION_RE.test(action)
}

function isAnswerableStatsEvent(event, appId) {
  return isCommonBody(event, appId)
    && isStr(event.platform)
    && isStr(event.version_name)
    && isStr(event.version_os)
    && isAnswerableStatsAction(event.action, event.version_name)
    && ['defaultChannel', 'channel', 'old_version_name', 'version_code', 'plugin_version'].every(key => isOptionalString(event[key]))
    && isAnswerableStatsVersionBuild(event.version_build)
    && isOptionalString(event.custom_id, 36)
    && isValidStatsMetadata(event.metadata)
}

function isProviderNetwork(request, fill) {
  const asn = request.cf?.asn
  if (!isPlainObject(fill))
    return !isNum(asn) || PROVIDER_ASNS.has(asn)
  if (fill.pa === undefined)
    return false
  return !isNum(asn) || !Array.isArray(fill.pa) || fill.pa.includes(asn)
}

/** The devices of this minute whose /stats teach the worker's answers. */
function isStatsLearnSample(appId, body) {
  const deviceId = (Array.isArray(body) ? body[0] : body)?.device_id
  return !isStr(deviceId) || edgeBucket(appId, `${deviceId.toLowerCase()}:${Math.floor(Date.now() / 60_000)}`) < STATS_LEARN_BPS
}

function isLiveEdgeFill(fill, appId, deviceId) {
  return isPlainObject(fill)
    && isNum(fill.exp) && fill.exp > Date.now()
    && isStr(deviceId)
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
    headers: { [CT]: JSON_CT, 'X-Capgo-Edge': 'answer', [EDGE_STAT_HEADER]: statHeader },
  })
}

function edgeOfferResponse(cachedOffer, statHeader) {
  return new Response(cachedOffer.body, {
    status: 200,
    headers: {
      [CT]: cachedOffer.headers.get(CT) || JSON_CT,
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
  if (endpoint === 'updates' && isProviderNetwork(request, fill ?? doc.fill ?? doc.kvFill))
    return null

  if (endpoint === 'updates') {
    if (!isLiveEdgeFill(fill, appId, body?.device_id))
      return null
    const ip = request.headers.get('cf-connecting-ip')
    if (!ip || isLocalIpLimited(url.hostname, ip))
      return null
    if (fill.v === 9) {
      if (!isOfferRule(fill.of, fill.n, fill.k))
        return null
      if (isAnswerableUpdatesBody(body, appId, fill)) {
        const statHeader = edgeStatHeader({ e: 'updates', b: rawBody, n: fill.n })
        if (!statHeader || !canSpend(budget, 1, 1))
          return null
        if (await cacheMatch(budget, getIpLimitCacheKey(url.hostname, ip), true))
          return null
        return edgeAnswerResponse(NO_NEW_BODY_JSON, statHeader)
      }
      if (!doc.edgeKey || !isAnswerableOfferBody(body, appId, fill))
        return null
      const statHeader = edgeStatHeader({ e: 'updates', b: rawBody, n: fill.of.ver, k: 'offer', ci: fill.of.chId, cn: fill.of.chName })
      if (!statHeader || !canSpend(budget, 2, 1))
        return null
      if (await cacheMatch(budget, getIpLimitCacheKey(url.hostname, ip), true))
        return null
      const cachedOffer = await cacheMatch(budget, offerEdgeCacheKey(doc.edgeKey, fill.of.ver, fill.of.pkg), null)
      if (!cachedOffer) {
        doc.offerBodyMissed = true
        return null
      }
      return edgeOfferResponse(cachedOffer, statHeader)
    }
    if (!isStr(fill.r) || !isAnswerableUpdatesBody(body, appId, fill))
      return null
    const statHeader = edgeStatHeader(fill.bl !== undefined ? { e: 'updates', b: rawBody, n: fill.n, a: fill.bl.a } : { e: 'updates', b: rawBody, n: fill.n })
    if (!statHeader || !canSpend(budget, 1, 1))
      return null
    if (await cacheMatch(budget, getIpLimitCacheKey(url.hostname, ip), true))
      return null
    return edgeAnswerResponse(fill.r, statHeader)
  }

  if (endpoint === 'stats') {
    if (events.length === 0 || !events.every(event => isAnswerableStatsEvent(event, appId)))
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
    const answer = body.channel
      ? { channel: body.channel, status: 'override', allowSet: true }
      : { channel: body.defaultChannel || 'production', status: 'default' }
    return edgeAnswerResponse(JSON.stringify(answer), statHeader)
  }

  return null
}

function parseEdgeFill(value, endpoint) {
  try {
    const f = JSON.parse(decodeURIComponent(value))
    // v3 carries the provider networks (pa) the snippet must leave to the worker.
    // v4: KV canary answer (kv: true), stored apart from the database one.
    // v5: already_on_builtin answer (b: channel switches), pa optional, never kv.
    // v6: /updates answer of an app with a few overrides (xd), pa and b optional, never kv.
    // v7: /updates auto-update strategy block (bl), pa and xd optional, never kv or b.
    // v8: PUT /channel_self answer, never kv, b, xd or bl.
    // v9: /updates positive offer + up-to-date fill (of), pa and xd optional, never kv, b, bl or sb.
    if (!isPlainObject(f) || !Number.isInteger(f.v) || f.v < 2 || f.v > 9 || f.e !== endpoint || !isStr(f.tags))
      return null
    if ((f.v === 2 && f.pa !== undefined) || (f.v === 3 && f.pa === undefined) || ((f.v === 4) !== (f.kv === true)))
      return null
    if (f.b === undefined ? f.v === 5 : (f.v !== 5 && f.v !== 6) || endpoint !== 'updates' || f.n !== 'builtin' || !isBuiltinRule(f.b))
      return null
    if (f.xd === undefined ? f.v === 6 : (f.v !== 6 && f.v !== 7 && f.v !== 9) || endpoint !== 'updates' || !Array.isArray(f.xd) || f.xd.length > MAX_EDGE_EXCLUDED_DEVICES || !f.xd.every(h => isStr(h) && DEVICE_HASH_RE.test(h)))
      return null
    if ((f.v === 7) !== (f.bl !== undefined) || (f.v === 8) !== (endpoint === 'channel_self'))
      return null
    if ((f.v === 9) !== (f.of !== undefined))
      return null
    if (f.bl !== undefined && (endpoint !== 'updates' || f.n === 'builtin' || !isBlockedRule(f.bl)))
      return null
    // sb: the channel has an auto-update strategy (up-to-date answers only);
    // older snippets ignore it.
    if (f.sb !== undefined && (f.sb !== true || endpoint !== 'updates' || f.bl !== undefined || f.b !== undefined || f.v === 9))
      return null
    if (f.ks !== undefined && (!isNum(f.ks) || f.ks < 0 || f.ks > 10000))
      return null
    if (f.pa !== undefined && (!Array.isArray(f.pa) || f.pa.length > MAX_EDGE_PROVIDER_ASNS || !f.pa.every(Number.isInteger)))
      return null
    if (!isNum(f.bps) || f.bps <= 0 || f.bps > 10000 || !isNum(f.ttl) || f.ttl < 1 || f.ttl > 3600)
      return null
    if (endpoint === 'updates' && (!isStr(f.n) || !isBool(f.cs) || (f.k !== null && !isStr(f.k))))
      return null
    if (f.of !== undefined && (endpoint !== 'updates' || f.kv === true || !isOfferRule(f.of, f.n, f.k)))
      return null
    if (endpoint === 'stats' && (!Array.isArray(f.actions) || f.actions.length > MAX_EDGE_ACTIONS || !f.actions.every(isStr)))
      return null
    return f
  }
  catch {
    return null
  }
}

/** Stores the fill as the entry's only answer (one subrequest). */
async function storeEdgeFill(budget, edgeKey, appId, endpoint, fill, responseText) {
  const entry = { ...fill, exp: Date.now() + fill.ttl * 1000 }
  if (endpoint === 'updates' && responseText !== undefined)
    entry.r = responseText
  const key = fill.kv === true ? kvEdgeCacheKey(edgeKey) : edgeKey
  const response = new Response(JSON.stringify({ fill: entry }), {
    headers: { [CT]: JSON_CT, [CC]: `public, max-age=${fill.ttl}`, [CTAG]: fill.tags, [EDGE_KIND_HEADER]: 'answers' },
  })
  if (await cachePut(budget, key, response))
    console.log(`Edge answer SET for ${appId}/${endpoint}`)
}

async function storeIpLimit(budget, hostname, ip, resetAtSec) {
  const ttl = Math.min(3600, resetAtSec - Math.floor(Date.now() / 1000))
  if (!ip || !Number.isFinite(ttl) || ttl <= 0)
    return
  rememberLocalIpLimit(hostname, ip, Date.now() + ttl * 1000)
  if (!canSpend(budget))
    return
  await cachePut(budget, getIpLimitCacheKey(hostname, ip), new Response('1', {
    headers: { [CC]: `public, max-age=${ttl}` },
  }))
}

/** The worker's X-Capgo-Edge-Invalid: how long and under which purge tags its 400 may be repeated. */
function parseInvalidHint(value) {
  try {
    const hint = JSON.parse(decodeURIComponent(value))
    return isPlainObject(hint) && hint.v === 1 && Number.isInteger(hint.ttl) && hint.ttl >= 1 && hint.ttl <= 3600 && isStr(hint.tags) ? hint : null
  }
  catch {
    return null
  }
}

function sameOptionalList(a, b) {
  if (a === undefined && b === undefined)
    return true
  return Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((v, i) => v === b[i])
}

function isRedundantEdgeFillWrite(existing, fill, endpoint) {
  if (!isPlainObject(existing) || !isNum(existing.exp) || existing.exp - Date.now() <= fill.ttl * 500 || existing.e !== endpoint)
    return false
  // Do not let a plain up-to-date fill overwrite a live v9 offer fill for the same version.
  if (endpoint === 'updates' && existing.v === 9 && isPlainObject(existing.of) && fill.v !== 9 && !fill.sb && !fill.b && !fill.bl
    && ['bps', 'ks', 'kv', 'tags', 'n', 'k', 'cs'].every(k => existing[k] === fill[k])
    && sameOptionalList(existing.pa, fill.pa) && sameOptionalList(existing.xd, fill.xd))
    return true
  return ['v', 'bps', 'ks', 'kv', 'tags', 'n', 'k', 'cs', 'sb'].every(k => existing[k] === fill[k])
    && sameOptionalList(existing.pa, fill.pa)
    && sameOptionalList(existing.xd, fill.xd)
    && (endpoint !== 'updates' || fill.v === 9 || isStr(existing.r))
    && (endpoint !== 'stats' || sameOptionalList(existing.actions, fill.actions))
    && JSON.stringify(existing.b) === JSON.stringify(fill.b)
    && JSON.stringify(existing.bl) === JSON.stringify(fill.bl)
    && JSON.stringify(existing.of) === JSON.stringify(fill.of)
}

async function maybeStoreInvalidHint(budget, response, headers, invalidHeader, ctx) {
  if (!EDGE_ANSWERS_ENABLED || !ctx.invalidKey || !invalidHeader || !ctx.edgeKey || !ctx.canCache || ctx.kvCanary || response.status !== 400)
    return null
  const hint = parseInvalidHint(invalidHeader)
  if (!hint || !canSpend(budget))
    return null
  const text = await response.text()
  const stored = new Headers(headers)
  stored.set(CC, `public, max-age=${hint.ttl}`)
  stored.set(CTAG, hint.tags)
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
  // They require a 4-subrequest ceiling (app entry, blocked entry, IP limit, worker reserve).
  let fillKey = ctx.edgeKey
  if (fill?.v === 7)
    fillKey = MAX_SUBREQUESTS >= 4 && ctx.blocked?.key && isBlockedDevice(ctx.blocked.body, fill) ? ctx.blocked.key : null
  // A KV canary answer may only fill the cohort's own slot, and only it may.
  if (!fill || !fillKey || (fill.kv === true) !== ctx.kvCanary)
    return null
  // Partial-KV fills (v4) are never read under the 3-subrequest Business budget;
  // skip storing them while still stripping X-Capgo-Edge-Fill cleanly.
  if (fill.v === 4 && MAX_SUBREQUESTS < 4)
    return new Response(response.body, { status: response.status, statusText: response.statusText, headers })
  const matchedExisting = fill.v === 7 ? ctx.blocked?.existingFill : ctx.existingFill
  const metaRedundant = isRedundantEdgeFillWrite(matchedExisting, fill, ctx.endpoint)
  if (fill.v === 9) {
    // v9 offer reads need 4 subrequests (app entry, IP limit, offer body, worker reserve);
    // skip caching (and single-put offer self-heals) when MAX_SUBREQUESTS < 4.
    if (MAX_SUBREQUESTS < 4 || (metaRedundant && !ctx.offerBodyMissed))
      return new Response(response.body, { status: response.status, statusText: response.statusText, headers })
    if (!canSpend(budget, metaRedundant ? 1 : 2))
      return new Response(response.body, { status: response.status, statusText: response.statusText, headers })
    const offerHeaders = {
      [CT]: headers.get(CT) || JSON_CT,
      [CC]: `public, max-age=${fill.ttl}`,
      [CTAG]: fill.tags,
      [EDGE_KIND_HEADER]: 'offer',
    }
    const offerStored = await cachePut(
      budget,
      offerEdgeCacheKey(fillKey, fill.of.ver, fill.of.pkg),
      new Response(response.clone().body, { status: 200, headers: offerHeaders }),
    )
    if (offerStored && !metaRedundant)
      await storeEdgeFill(budget, fillKey, ctx.appId, ctx.endpoint, fill)
    return new Response(response.body, { status: response.status, statusText: response.statusText, headers })
  }
  if (metaRedundant)
    return new Response(response.body, { status: response.status, statusText: response.statusText, headers })
  if (ctx.endpoint === 'updates') {
    const text = await response.text()
    await storeEdgeFill(budget, fillKey, ctx.appId, ctx.endpoint, fill, text)
    return new Response(text, { status: response.status, statusText: response.statusText, headers })
  }
  await storeEdgeFill(budget, fillKey, ctx.appId, ctx.endpoint, fill)
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers })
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

  if (ipLimitHeader)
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
    let offerBodyMissed = false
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
        if (typeof __CAPGO_SNIPPET_SERVING_EPOCH__ !== 'undefined' ? __CAPGO_SNIPPET_SERVING_EPOCH__ : servingRegionReaderEpoch) {
          storedPolicy = storedServingPolicy(entry.document)
          servingRegions = storedPolicy?.regions ?? null
          if (servingRegions) {
            // Restricted app: deny a deselected or unattested ingress here, and
            // never answer it from the edge (the worker answers allowed ones).
            const ingress = trustedIngressRegion(request.cf?.colo)
            if (!ingress || !servingRegions.includes(ingress))
              return Response.json({ error: 'serving_region_blocked', message: 'Requests from this region are blocked' }, { status: 403 })
          }
        }
        // The KV cohort's answer only for its devices, as the database
        // answer's share (ks) says: other devices spend no subrequest. Without
        // a database answer here, the KV cohort reaches the worker (at 100%
        // KV, PLUGIN_STATE_KV_AUTHORITATIVE shares the answers instead).
        const answerPath = method === 'POST' && EDGE_ANSWERS_ENABLED && EDGE_ANSWER_PATHS.has(url.pathname)
        const mainFill = isPlainObject(entry.document) ? entry.document.fill : null
        const deviceId = Array.isArray(body) ? body[0]?.device_id : body?.device_id
        const kvRead = answerPath && isPlainObject(mainFill) && isKvCohort(mainFill, appId, deviceId)
        // Partial-KV /updates needs 4 subrequests (app entry, KV entry, IP limit, worker reserve)
        // and /stats answers without reading fill; skip the 2nd lookup on both so unanswerable
        // partial-KV /stats events (e.g. `set`, bundle `*_fail`) keep 2-worker failover on Business.
        const kvReadReserve = endpoint === 'updates' ? 2 : 1
        const kvEntry = kvRead && endpoint !== 'stats' && canSpend(budget, 1, kvReadReserve)
          ? await readEdgeCache(budget, kvEdgeCacheKey(edgeKey))
          : {}
        const kvDoc = isPlainObject(kvEntry.document) ? kvEntry.document : null
        existingMainFill = mainFill
        existingKvFill = kvDoc?.fill ?? null
        const edgeDoc = isPlainObject(entry.document) || kvDoc
          ? { fill: entry.document?.fill, kvFill: kvDoc?.fill, kvRead, edgeKey }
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
          offerBodyMissed = edgeDoc.offerBodyMissed === true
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

    const colo = request.cf?.colo
    const code = REGION_TO_CODE[trustedIngressRegion(colo)] ?? fallbackRoutingCode(request.cf)
    const pathWithQuery = url.pathname + url.search

    const allCodes = Object.values(REGION_TO_CODE)
    const zoneCodes = (FALLBACK_CODES[code] || 'euna').match(/../g)
    const ownCode = allCodes.find(c => `plugin.${c}.capgo.app` === url.hostname)
    const preferredCodes = ownCode ? [ownCode, ...zoneCodes.filter(c => c !== ownCode)].slice(0, 3) : zoneCodes
    const targetCodes = (typeof __CAPGO_SNIPPET_SERVING_EPOCH__ !== 'undefined' ? __CAPGO_SNIPPET_SERVING_EPOCH__ : servingRegionReaderEpoch) && servingRegions
      ? [...new Set([...preferredCodes, ...allCodes])].filter(c => servingRegions.some(r => REGION_TO_CODE[r] === c)).slice(0, 3)
      : preferredCodes
    const fallbackUrls = targetCodes.map(workerUrlFor)
    // Set once a worker is skipped or fails; an on-prem answer seen after that is served but not cached.
    let fallbackFailure = false
    // Budget order: a fetch for every worker left, then the /updates IP limit
    // write (it keeps edge answers away from a limited IP), then the breaker.
    const hintReserve = endpoint === 'updates' ? 1 : 0
    // Its unfiltered original-origin fallback is forbidden too.
    const fallbackReserve = servingRegions ? 0 : 1

    const queue = fallbackUrls.map(workerUrl => ({ workerUrl, probe: false }))
    const skippedUrls = []
    for (let index = 0; index < queue.length; index++) {
      const { workerUrl, probe } = queue[index]
      const fetchesLeft = queue.length - index
      const enqueueSkippedProbe = () => {
        if (index !== queue.length - 1 || skippedUrls.length === 0)
          return
        let oldest = 0
        for (let i = 1; i < skippedUrls.length; i++) {
          if (skippedUrls[i].seq < skippedUrls[oldest].seq)
            oldest = i
        }
        const [next] = skippedUrls.splice(oldest, 1)
        queue.push({ workerUrl: next.workerUrl, probe: true })
      }
      // A restricted app's only allowed worker has no fallback to skip to; keep
      // the spare subrequest so a newer policy generation can still be stored.
      const canSkipWorker = !probe && (!servingRegions || fetchesLeft > 1)
      const localSeq = canSkipWorker ? localCircuitSeq(hostname, colo, workerUrl) : 0
      if (localSeq > 0) {
        fallbackFailure = true
        skippedUrls.push({ workerUrl, seq: localSeq })
        console.log(`Skipping ${workerUrl} (circuit open for ${colo})`)
        enqueueSkippedProbe()
        continue
      }
      const retryHintReserve = index > 0 ? hintReserve : 0
      const circuit = canSkipWorker && canSpend(budget, 1, fetchesLeft + retryHintReserve + fallbackReserve)
        ? await readCircuit(budget, hostname, colo, workerUrl)
        : { healthy: true, hasEntry: false }
      // Skip unhealthy workers (circuit is open)
      if (!circuit.healthy) {
        fallbackFailure = true
        skippedUrls.push({ workerUrl, seq: 0 })
        console.log(`Skipping ${workerUrl} (circuit open for ${colo})`)
        enqueueSkippedProbe()
        continue
      }
      if (!canSpend(budget, 1, 0))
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

        if (typeof __CAPGO_SNIPPET_SERVING_EPOCH__ !== 'undefined' ? __CAPGO_SNIPPET_SERVING_EPOCH__ : servingRegionReaderEpoch) {
          // The worker could not read its policy store: an outage of that one
          // store, not of this worker. Answer it without opening the circuit.
          if (response.status === 503 && response.headers.get(SERVING_POLICY_UNAVAILABLE_HEADER) === 'unavailable')
            return withoutHeader(response, SERVING_POLICY_UNAVAILABLE_HEADER)
          // Learn a restricted app's policy once per entry, so this data center
          // denies its deselected devices without a worker request.
          const learnedRegions = appId ? parseServingRegionsHeader(response.headers.get(SERVING_REGIONS_HEADER)) : null
          const learnedGeneration = response.headers.get(SERVING_POLICY_GENERATION_HEADER)
          const policyReserve = response.headers.has(EDGE_IP_LIMIT_HEADER) ? 1 : 0
          if (learnedRegions && GENERATION_RE.test(learnedGeneration ?? '') && response.status < 500 && edgeKey
            && isNewerGeneration(learnedGeneration, storedPolicy) && canSpend(budget, 1, policyReserve))
            await storeServingPolicy(budget, edgeKey, appId, learnedRegions, learnedGeneration)
        }

        // Check for server errors (5xx) - infrastructure problem
        if (response.status >= 500) {
          fallbackFailure = true
          console.log(`${workerUrl} returned ${response.status}, marking unhealthy`)
          markLocalCircuitOpen(hostname, colo, workerUrl)
          enqueueSkippedProbe()
          const remainingFetches = queue.length - index - 1
          if (canSpend(budget, 1, remainingFetches + hintReserve + fallbackReserve))
            await markUnhealthy(budget, hostname, colo, workerUrl)
          continue // try fallback
        }

        // Success (2xx, 3xx, 4xx) - worker is healthy
        clearLocalCircuit(hostname, colo, workerUrl)
        if (circuit.hasEntry && canSpend(budget, 1, hintReserve + fallbackReserve))
          await cacheDelete(budget, getCircuitBreakerCacheKey(hostname, colo, workerUrl))
        console.log(`Request served by ${workerUrl}`)
        // A KV canary response must not seed any cache shared with DB/control
        // devices. Keep rate-limit hints, but never learn its app-wide answers.
        // X-Plugin-State-Shared: KV is authoritative (every device reads it).
        const kvCanary = !!response.headers.get('X-Plugin-State')?.startsWith('kv') && response.headers.get('X-Plugin-State-Shared') !== '1'
        // A restricted answer never seeds an app-wide edge answer.
        const canCacheWorkerAnswer = !response.headers.has(SERVING_REGIONS_HEADER) && !kvCanary

        // Check if this is an on-prem or plan-upgrade response that should be cached.
        // Only 429 responses and HTTP 200 /stats responses (legacy { isOnprem: true } or
        // batch on_premise_app) can trigger rate-limit caching. Skipping clone().json()
        // on HTTP 200 /updates and /channel_self avoids buffering and parsing multi-MB
        // manifest responses inside the 5 ms CPU / 2 MB RAM Snippet limit.
        if (appId && endpoint) {
          if (response.status === 429 || (endpoint === 'stats' && response.status === 200)) {
            try {
              const responseBody = await response.clone().json()

              // Return on the first on-prem answer. Confirming with another worker costs
              // extra subrequests and blows the Business snippet limit (3), which turns
              // every on-prem request into a 1101. Stale on-prem entries from replica lag
              // are purged by tag on app/version create. During a partial outage the answer is
              // served but not cached.
              if (isOnPremResponse(response.status, responseBody) && !response.headers.has(EDGE_IP_LIMIT_HEADER)) {
                console.log(`On-prem detected by ${workerUrl} for ${appId}${fallbackFailure ? ' (after fallback failure, not caching)' : ''}`)
                if (!fallbackFailure && edgeKey && canCacheWorkerAnswer)
                  await setEdgeRateLimitCache(budget, edgeKey, ONPREM_CACHE_CONFIG, { appId, endpoint, method, responseBody, status: response.status, responseHeaders: response.headers })
                return buildRateLimitResponse('X-Onprem', appId, responseBody, response.status, response.headers)
              }

              // Batch /stats of an on-prem app: stored as the single event 429.
              if (endpoint === 'stats' && isOnPremBatchResponse(response.status, responseBody) && !fallbackFailure && edgeKey && canCacheWorkerAnswer) {
                const retryAfterSeconds = getCacheTtlSeconds(response.headers, null)
                const moreInfo = retryAfterSeconds ? { rateLimitResetAt: Date.now() + retryAfterSeconds * 1000, retryAfterSeconds } : {}
                await setEdgeRateLimitCache(budget, edgeKey, ONPREM_CACHE_CONFIG, { appId, endpoint, method, responseBody: { error: ON_PREMISE_ERROR, message: ON_PREMISE_MESSAGE, moreInfo }, status: 429, responseHeaders: response.headers })
                return new Response(JSON.stringify(responseBody), { status: response.status, statusText: response.statusText, headers: response.headers })
              }

              if (isPlanUpgradeResponse(response.status, responseBody)) {
                if (edgeKey && canCacheWorkerAnswer)
                  await setEdgeRateLimitCache(budget, edgeKey, PLAN_UPGRADE_CACHE_CONFIG, { appId, endpoint, method, responseBody, status: response.status, responseHeaders: response.headers })
                return buildRateLimitResponse('X-Plan-Upgrade', appId, responseBody, response.status, response.headers)
              }
            }
            catch {
              // Response is not JSON or parsing failed - skip on-prem cache check and return original response
            }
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
            offerBodyMissed,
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
        markLocalCircuitOpen(hostname, colo, workerUrl)
        enqueueSkippedProbe()
        const remainingFetches = queue.length - index - 1
        if (canSpend(budget, 1, remainingFetches + hintReserve + fallbackReserve))
          await markUnhealthy(budget, hostname, colo, workerUrl)
        // continue to next fallback
      }
      finally {
        clearTimeout(timeoutId)
      }
    }

    if (servingRegions || edgeKey || !canSpend(budget, 1, 0)) {
      console.log('Subrequest budget exhausted, no worker answered')
      return new Response(JSON.stringify({ error: 'service_unavailable', message: 'Service temporarily unavailable' }), {
        status: 503,
        headers: { [CT]: JSON_CT, [RA]: '30' },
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
