import type { R2Bucket, R2Conditional, R2ObjectBody } from '@cloudflare/workers-types'
import type { Context } from 'hono'
import { cloudlogErr, serializeError } from './logging.ts'

/**
 * Sliding 5-minute unsampled debug lease for single-device log inspection.
 *
 * When a user queries logs for a single device (frontend Device Logs / Observe
 * device view, API `/private/stats`, `/private/stats/export`, `/private/observe`,
 * or CLI `capgo app debug --device <id>`), `readStats` records a 5-minute lease
 * for `(app_id, device_id)` in the shared `PLUGIN_STATE_POINTERS` R2 bucket
 * (strongly consistent across `capgo_api` and all regional `capgo_plugin`
 * workers, without adding reads to `PLUGIN_STATE` KV).
 *
 * While the lease is active — and extended whenever single-device log queries
 * keep arriving — `app_log` drops, cohort sampling, intermediate progress
 * sampling, daily `get` dedup, and `download_manifest_file_fail` burst capping
 * are bypassed for that device (and written with weight 1.0, i.e. no `double2`
 * scaling, so fleet-wide Insights/Observe totals are never inflated).
 *
 * All leases live in a single compact JSON object polled at most once per
 * `APP_LOG_DEBUG_POLL_INTERVAL_MS` per warm plugin isolate (with a short-TTL
 * Cloudflare Cache API layer in front of R2 across isolates in the same colo),
 * keeping R2 Class B read volume bounded independent of request, app, or device count.
 */
export const APP_LOG_DEBUG_LEASE_TTL_MS = 5 * 60 * 1000
export const APP_LOG_DEBUG_REFRESH_INTERVAL_MS = 30 * 1000
/**
 * Remote R2 writes include one refresh-throttle interval of headroom so a final
 * query inside the 30s throttle window (e.g. t=0 and t=29s) still guarantees at
 * least a full 5-minute lease across all regional plugin workers without
 * keeping background timers alive in Cloudflare Workers.
 */
export const APP_LOG_DEBUG_REMOTE_LEASE_TTL_MS = APP_LOG_DEBUG_LEASE_TTL_MS + APP_LOG_DEBUG_REFRESH_INTERVAL_MS
export const APP_LOG_DEBUG_POLL_INTERVAL_MS = 10 * 1000
export const APP_LOG_DEBUG_STORAGE_KEY = 'app-log-debug/v1/active.json'
const APP_LOG_DEBUG_CACHE_BASE_URL = 'https://plugin.capgo.app/__internal__/app-log-debug-v1'

export const APP_LOG_DEBUG_STORE_TIMEOUT_MS = 1000
export const APP_LOG_DEBUG_FETCH_CLAIM_MS = APP_LOG_DEBUG_STORE_TIMEOUT_MS * 2 + 50
const APP_LOG_DEBUG_CACHE_TIMEOUT_MS = 50
export const APP_LOG_DEBUG_CACHE_TTL_SECONDS = 5
const APP_LOG_DEBUG_MAX_ENTRIES = 500
const APP_LOG_DEBUG_CAS_MAX_ATTEMPTS = 4
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export interface AppLogDebugLeaseEnv {
  PLUGIN_STATE_POINTERS?: R2Bucket
  ENV_NAME?: string
}

/**
 * Normalize `ENV_NAME` across Workers (`capgo_api-prod` and `capgo_plugin-eu-prod`
 * both resolve to `prod`) so prod, preprod, and alpha never share `caches.default`
 * debug lease entries while the API and plugin Workers of one environment share it.
 */
export function resolveAppLogDebugCacheEnv(env?: Pick<AppLogDebugLeaseEnv, 'ENV_NAME'>): string {
  const raw = env?.ENV_NAME?.trim().toLowerCase()
  if (!raw)
    return 'default'
  if (raw === 'prod' || raw.endsWith('-prod'))
    return 'prod'
  if (raw === 'preprod' || raw.endsWith('-preprod'))
    return 'preprod'
  if (raw === 'alpha' || raw.endsWith('-alpha'))
    return 'alpha'
  if (raw === 'local' || raw.endsWith('-local'))
    return 'local'
  return encodeURIComponent(raw)
}

export function appLogDebugCacheUrl(env?: Pick<AppLogDebugLeaseEnv, 'ENV_NAME'>): string {
  return `${APP_LOG_DEBUG_CACHE_BASE_URL}/${resolveAppLogDebugCacheEnv(env)}/active.json`
}

export const APP_LOG_DEBUG_CACHE_URL = appLogDebugCacheUrl()

interface StoredAppLogDebugLeases {
  v: 1
  leases: Record<string, number>
}

interface RemoteSnapshot {
  fetchedAtMs: number
  leases: Map<string, number>
}

interface RemoteFetchClaim {
  id: number
  startedAtMs: number
}

const localDebugDevices = new Map<string, number>()
const lastRemoteRefreshAt = new Map<string, number>()
let remoteSnapshot: RemoteSnapshot | null = null
// Never share a Promise at isolate scope across requests: Cloudflare Workers'
// `handle_cross_request_promise_resolution` rejects a request awaiting a
// promise created by another request that has ended. Coalesce concurrent reads
// within the same request via WeakMap and suppress cross-request R2 read
// stampedes with a bounded synchronous claim timestamp instead.
const remoteFetchInFlightByRequest = new WeakMap<object, Promise<Map<string, number>>>()
let activeRemoteFetchClaim: RemoteFetchClaim | null = null
let remoteFetchClaimSeq = 0

export function appLogDebugDeviceKey(appId: string, deviceId: string): string | null {
  const normalizedAppId = appId.trim()
  const normalizedDeviceId = deviceId.trim().toLowerCase()
  if (!normalizedAppId || !normalizedDeviceId)
    return null
  return `${normalizedAppId}\0${normalizedDeviceId}`
}

/**
 * Extracts the target device ID when a log query is scoped to a single device
 * (either `deviceIds` containing one distinct ID, or an unfiltered `search`
 * matching a full device UUID). Multi-device and app-wide queries return null.
 */
export function resolveSingleDebugDeviceId(params: { deviceIds?: string[], search?: string }): string | null {
  const uniqueDevices = new Map<string, string>()
  for (const raw of params.deviceIds ?? []) {
    const trimmed = raw.trim()
    if (!trimmed)
      continue
    const normalized = trimmed.toLowerCase()
    if (!uniqueDevices.has(normalized))
      uniqueDevices.set(normalized, trimmed)
  }
  if (uniqueDevices.size === 1)
    return uniqueDevices.values().next().value ?? null
  if (uniqueDevices.size > 1)
    return null

  const trimmedSearch = params.search?.trim()
  if (trimmedSearch && UUID_PATTERN.test(trimmedSearch))
    return trimmedSearch
  return null
}

function withTimeout<T>(
  operation: () => Promise<T>,
  timeoutMs: number,
  label: string,
  onTimeout?: () => void,
): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  return Promise.race([
    operation(),
    new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        onTimeout?.()
        reject(new Error(`${label} timed out`))
      }, timeoutMs)
    }),
  ]).finally(() => {
    clearTimeout(timer)
  })
}

function cancelBodyStream(stream: { cancel?: () => unknown } | null | undefined) {
  try {
    void Promise.resolve(stream?.cancel?.()).catch(() => undefined)
  }
  catch {
    // Ignore cancel errors on already-locked or mocked streams.
  }
}

async function readStreamTextWithCancel(
  stream: ReadableStream<Uint8Array>,
  registerCancel: (cancel: () => void) => void,
): Promise<string> {
  const reader = stream.getReader()
  // Cancel via reader.cancel() because getReader() locks the stream and
  // stream.cancel() rejects with TypeError on a locked ReadableStream.
  registerCancel(() => {
    void reader.cancel().catch(() => undefined)
  })
  const decoder = new TextDecoder()
  const chunks: string[] = []
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done)
        break
      if (value)
        chunks.push(decoder.decode(value, { stream: true }))
    }
    chunks.push(decoder.decode())
    return chunks.join('')
  }
  finally {
    try {
      reader.releaseLock()
    }
    catch {
      // Ignore release errors when the stream already errored or closed.
    }
  }
}

async function readBodyText(
  source: { body?: unknown, text: () => Promise<string> },
  registerCancel: (cancel: () => void) => void,
): Promise<string> {
  const stream = source.body as ReadableStream<Uint8Array> | null | undefined
  if (stream && typeof stream.getReader === 'function')
    return readStreamTextWithCancel(stream, registerCancel)
  return source.text()
}

function serializeStoredLeases(leases: Map<string, number>): string {
  return JSON.stringify({ v: 1, leases: Object.fromEntries(leases) } satisfies StoredAppLogDebugLeases)
}

function parseStoredLeases(raw: unknown, nowMs: number): Map<string, number> {
  const result = new Map<string, number>()
  if (!raw || typeof raw !== 'object')
    return result
  const leases = (raw as Partial<StoredAppLogDebugLeases>).leases
  if (!leases || typeof leases !== 'object' || Array.isArray(leases))
    return result
  for (const [key, expiresAtMs] of Object.entries(leases)) {
    if (typeof expiresAtMs === 'number' && Number.isFinite(expiresAtMs) && expiresAtMs > nowMs)
      result.set(key, expiresAtMs)
  }
  return result
}

function pruneAndCapLeases(leases: Map<string, number>, nowMs: number): Map<string, number> {
  const active: [string, number][] = []
  for (const [key, expiresAtMs] of leases) {
    if (expiresAtMs > nowMs)
      active.push([key, expiresAtMs])
  }
  if (active.length > APP_LOG_DEBUG_MAX_ENTRIES) {
    active.sort((a, b) => b[1] - a[1])
    active.length = APP_LOG_DEBUG_MAX_ENTRIES
  }
  return new Map(active)
}

function pruneLocalState(nowMs: number) {
  for (const [key, expiresAtMs] of localDebugDevices) {
    if (expiresAtMs <= nowMs)
      localDebugDevices.delete(key)
  }
  if (localDebugDevices.size > APP_LOG_DEBUG_MAX_ENTRIES) {
    const capped = pruneAndCapLeases(localDebugDevices, nowMs)
    localDebugDevices.clear()
    for (const [key, expiresAtMs] of capped)
      localDebugDevices.set(key, expiresAtMs)
  }
  for (const [key, refreshedAtMs] of lastRemoteRefreshAt) {
    if (nowMs - refreshedAtMs >= APP_LOG_DEBUG_REFRESH_INTERVAL_MS || !localDebugDevices.has(key))
      lastRemoteRefreshAt.delete(key)
  }
}

interface RemoteLeasesRead {
  etag: string | null
  leases: Map<string, number>
}

async function readRemoteLeasesWithEtag(bucket: R2Bucket, nowMs: number): Promise<RemoteLeasesRead> {
  let abandoned = false
  let current: R2ObjectBody | null = null
  let cancelActiveRead: (() => void) | null = null
  const discard = (object: R2ObjectBody | null) => {
    cancelBodyStream(object?.body)
  }
  const read = async (): Promise<RemoteLeasesRead> => {
    const object = await bucket.get(APP_LOG_DEBUG_STORAGE_KEY)
    if (abandoned) {
      discard(object)
      return { etag: null, leases: new Map() }
    }
    if (!object)
      return { etag: null, leases: new Map() }
    current = object
    const etag = typeof object.etag === 'string' && object.etag ? object.etag : null
    let text: string
    try {
      text = await readBodyText(object, (cancel) => {
        cancelActiveRead = cancel
      })
    }
    catch (error) {
      if (abandoned)
        return { etag, leases: new Map() }
      throw error
    }
    if (abandoned || !text)
      return { etag, leases: new Map() }
    try {
      return { etag, leases: parseStoredLeases(JSON.parse(text), nowMs) }
    }
    catch {
      return { etag, leases: new Map() }
    }
  }

  return withTimeout(read, APP_LOG_DEBUG_STORE_TIMEOUT_MS, 'app_log_debug R2 read', () => {
    abandoned = true
    if (cancelActiveRead) {
      cancelActiveRead()
      return
    }
    // The cast keeps TypeScript from narrowing the callback-assigned object to null.
    discard(current as R2ObjectBody | null)
  })
}

async function writeRemoteLeasesConditional(
  bucket: R2Bucket,
  leases: Map<string, number>,
  previousEtag: string | null,
): Promise<boolean> {
  const payload = serializeStoredLeases(leases)
  const onlyIf: R2Conditional = previousEtag !== null
    ? { etagMatches: previousEtag }
    : { etagDoesNotMatch: '*' }
  const written = await withTimeout(
    () => bucket.put(APP_LOG_DEBUG_STORAGE_KEY, payload, { onlyIf, httpMetadata: { contentType: 'application/json' } }),
    APP_LOG_DEBUG_STORE_TIMEOUT_MS,
    'app_log_debug R2 put',
  )
  return written !== null
}

function getDefaultEdgeCache(): Cache | null {
  if (typeof caches === 'undefined')
    return null
  const candidate = (caches as unknown as { default?: Cache }).default
  if (!candidate || typeof candidate.match !== 'function' || typeof candidate.put !== 'function')
    return null
  return candidate
}

function buildDebugLeaseCacheRequest(env?: Pick<AppLogDebugLeaseEnv, 'ENV_NAME'>): Request {
  return new Request(appLogDebugCacheUrl(env), { method: 'GET' })
}

function buildDebugLeaseCacheResponse(leases: Map<string, number>): Response {
  return new Response(serializeStoredLeases(leases), {
    status: 200,
    headers: {
      'Content-Type': 'application/json',
      'Cache-Control': `public, max-age=${APP_LOG_DEBUG_CACHE_TTL_SECONDS}`,
    },
  })
}

async function readCachedRemoteLeases(
  env: Pick<AppLogDebugLeaseEnv, 'ENV_NAME'> | undefined,
  nowMs: number,
): Promise<Map<string, number> | null> {
  const cache = getDefaultEdgeCache()
  if (!cache)
    return null
  let abandoned = false
  let current: Response | null = null
  let cancelActiveRead: (() => void) | null = null
  const read = async (): Promise<Map<string, number> | null> => {
    const cached = await cache.match(buildDebugLeaseCacheRequest(env))
    if (abandoned) {
      cancelBodyStream(cached?.body)
      return null
    }
    if (!cached)
      return null
    current = cached
    let text: string
    try {
      text = await readBodyText(cached, (cancel) => {
        cancelActiveRead = cancel
      })
    }
    catch (error) {
      if (abandoned)
        return null
      throw error
    }
    if (abandoned || !text)
      return null
    const parsed: unknown = JSON.parse(text)
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed))
      return null
    const rawLeases = (parsed as Partial<StoredAppLogDebugLeases>).leases
    if (!rawLeases || typeof rawLeases !== 'object' || Array.isArray(rawLeases))
      return null
    return parseStoredLeases(parsed, nowMs)
  }
  try {
    return await withTimeout(read, APP_LOG_DEBUG_CACHE_TIMEOUT_MS, 'app_log_debug cache match', () => {
      abandoned = true
      if (cancelActiveRead) {
        cancelActiveRead()
        return
      }
      cancelBodyStream((current as Response | null)?.body)
    })
  }
  catch {
    return null
  }
}

async function writeCachedRemoteLeases(
  env: Pick<AppLogDebugLeaseEnv, 'ENV_NAME'> | undefined,
  leases: Map<string, number>,
): Promise<void> {
  const cache = getDefaultEdgeCache()
  if (!cache)
    return
  try {
    await withTimeout(
      () => cache.put(buildDebugLeaseCacheRequest(env), buildDebugLeaseCacheResponse(leases)),
      APP_LOG_DEBUG_CACHE_TIMEOUT_MS,
      'app_log_debug cache put',
    )
  }
  catch {
    // Best-effort edge cache write; never fail a read/write on Cache API errors or timeouts.
  }
}

async function commitRemoteLeaseUpdate(
  env: AppLogDebugLeaseEnv | undefined,
  bucket: R2Bucket,
  key: string,
  nextExpiry: number,
  nowMs: number,
): Promise<boolean> {
  for (let attempt = 0; attempt < APP_LOG_DEBUG_CAS_MAX_ATTEMPTS; attempt++) {
    const { etag, leases: existing } = await readRemoteLeasesWithEtag(bucket, nowMs)
    for (const [localKey, localExp] of localDebugDevices) {
      if (localExp > nowMs)
        existing.set(localKey, Math.max(existing.get(localKey) ?? 0, localExp))
    }
    existing.set(key, Math.max(existing.get(key) ?? 0, nextExpiry))
    const merged = pruneAndCapLeases(existing, nowMs)
    if (await writeRemoteLeasesConditional(bucket, merged, etag)) {
      remoteSnapshot = { fetchedAtMs: nowMs, leases: merged }
      await writeCachedRemoteLeases(env, merged)
      return true
    }
  }
  return false
}

function getRequestKey(c: Context): object {
  return (c.req as { raw?: object } | undefined)?.raw ?? c
}

function isRemoteFetchClaimActive(nowMs: number): boolean {
  return activeRemoteFetchClaim !== null
    && nowMs >= activeRemoteFetchClaim.startedAtMs
    && nowMs - activeRemoteFetchClaim.startedAtMs < APP_LOG_DEBUG_FETCH_CLAIM_MS
}

function updateRemoteSnapshot(claimId: number, nowMs: number, leases: Map<string, number>): boolean {
  if (!remoteSnapshot || activeRemoteFetchClaim?.id === claimId || nowMs >= remoteSnapshot.fetchedAtMs) {
    remoteSnapshot = { fetchedAtMs: nowMs, leases }
    return true
  }
  return false
}

async function fetchRemoteLeasesSnapshot(
  env: AppLogDebugLeaseEnv | undefined,
  bucket: R2Bucket,
  claimId: number,
  nowMs: number,
): Promise<Map<string, number>> {
  const cached = await readCachedRemoteLeases(env, nowMs)
  if (cached !== null) {
    updateRemoteSnapshot(claimId, nowMs, cached)
    return cached
  }
  try {
    const { leases: fetched } = await readRemoteLeasesWithEtag(bucket, nowMs)
    if (updateRemoteSnapshot(claimId, nowMs, fetched))
      await writeCachedRemoteLeases(env, fetched)
    return fetched
  }
  catch {
    // Preserve any previously loaded non-expired leases during transient R2
    // errors, and still advance fetchedAtMs so errors never trigger hot-path read storms.
    // Never write error fallbacks into caches.default.
    const preserved = remoteSnapshot ? pruneAndCapLeases(remoteSnapshot.leases, nowMs) : new Map<string, number>()
    updateRemoteSnapshot(claimId, nowMs, preserved)
    return preserved
  }
}

async function loadRemoteLeasesCached(
  env: AppLogDebugLeaseEnv | undefined,
  nowMs: number,
  requestKey?: object,
): Promise<Map<string, number>> {
  const bucket = env?.PLUGIN_STATE_POINTERS
  if (!bucket)
    return new Map()

  if (remoteSnapshot && nowMs >= remoteSnapshot.fetchedAtMs && nowMs - remoteSnapshot.fetchedAtMs < APP_LOG_DEBUG_POLL_INTERVAL_MS)
    return remoteSnapshot.leases

  const sameRequestFetch = requestKey ? remoteFetchInFlightByRequest.get(requestKey) : undefined
  if (sameRequestFetch)
    return sameRequestFetch

  // Another request in this isolate is already refreshing from R2. Return the
  // last cached snapshot immediately (stale-while-revalidate) instead of
  // awaiting a promise created by a different request or triggering a stampede.
  if (isRemoteFetchClaimActive(nowMs))
    return remoteSnapshot?.leases ?? new Map()

  const claimId = ++remoteFetchClaimSeq
  activeRemoteFetchClaim = { id: claimId, startedAtMs: nowMs }

  const fetchPromise = fetchRemoteLeasesSnapshot(env, bucket, claimId, nowMs).finally(() => {
    if (activeRemoteFetchClaim?.id === claimId)
      activeRemoteFetchClaim = null
    if (requestKey && remoteFetchInFlightByRequest.get(requestKey) === fetchPromise)
      remoteFetchInFlightByRequest.delete(requestKey)
  })

  if (requestKey)
    remoteFetchInFlightByRequest.set(requestKey, fetchPromise)
  return fetchPromise
}

/**
 * Starts or slides a 5-minute unsampled `app_log` debug lease for `(appId, deviceId)`.
 * Updates in-isolate state immediately and throttles remote R2 refreshes to at most
 * once per `APP_LOG_DEBUG_REFRESH_INTERVAL_MS` per device while polling continues.
 */
export async function markAppLogDebugDevice(
  c: Context,
  appId: string,
  deviceId: string,
  nowMs = Date.now(),
): Promise<void> {
  const key = appLogDebugDeviceKey(appId, deviceId)
  if (!key)
    return

  const env = c.env as AppLogDebugLeaseEnv | undefined
  const bucket = env?.PLUGIN_STATE_POINTERS
  pruneLocalState(nowMs)
  const expiresAtMs = nowMs + (bucket ? APP_LOG_DEBUG_REMOTE_LEASE_TTL_MS : APP_LOG_DEBUG_LEASE_TTL_MS)
  const nextExpiry = Math.max(localDebugDevices.get(key) ?? 0, expiresAtMs)
  localDebugDevices.set(key, nextExpiry)
  if (remoteSnapshot)
    remoteSnapshot.leases.set(key, Math.max(remoteSnapshot.leases.get(key) ?? 0, nextExpiry))

  if (!bucket)
    return

  const lastRefreshed = lastRemoteRefreshAt.get(key)
  if (lastRefreshed !== undefined && nowMs >= lastRefreshed && nowMs - lastRefreshed < APP_LOG_DEBUG_REFRESH_INTERVAL_MS)
    return

  lastRemoteRefreshAt.set(key, nowMs)

  // Execute R2 CAS directly inside this request's I/O context rather than
  // chaining onto an isolate-global Promise from an earlier request.
  try {
    const committed = await commitRemoteLeaseUpdate(env, bucket, key, nextExpiry, nowMs)
    if (!committed && lastRemoteRefreshAt.get(key) === nowMs)
      lastRemoteRefreshAt.delete(key)
  }
  catch (error) {
    if (lastRemoteRefreshAt.get(key) === nowMs)
      lastRemoteRefreshAt.delete(key)
    cloudlogErr({ requestId: c.get('requestId'), message: 'app_log_debug_lease_write_failed', app_id: appId, error: serializeError(error) })
  }
}

/**
 * Returns true if `(appId, deviceId)` currently has an active 5-minute unsampled
 * debug lease (checked locally first, then against the isolate snapshot refreshed
 * every 10s via a 5s colo-shared Cache API layer in front of R2; new remote leases
 * become visible within ~15s, and cold-isolate refreshes hold their stale-while-
 * revalidate claim for up to ~1s while R2 completes).
 */
export async function isAppLogDebugDevice(
  c: Context,
  appId: string,
  deviceId: string,
  nowMs = Date.now(),
): Promise<boolean> {
  const key = appLogDebugDeviceKey(appId, deviceId)
  if (!key)
    return false

  const localExp = localDebugDevices.get(key)
  if (localExp !== undefined) {
    if (localExp > nowMs)
      return true
    localDebugDevices.delete(key)
  }

  const env = c.env as AppLogDebugLeaseEnv | undefined
  if (!env?.PLUGIN_STATE_POINTERS)
    return false

  const remoteLeases = await loadRemoteLeasesCached(env, nowMs, getRequestKey(c))
  const remoteExp = remoteLeases.get(key)
  return remoteExp !== undefined && remoteExp > nowMs
}

/**
 * Returns the set of active `"${appId}\0${deviceId.toLowerCase()}"` keys from
 * local + cached remote state (used by `snippetEdgeReplay` to avoid coalescing
 * or capping records for actively debugged devices).
 */
export async function getActiveAppLogDebugDeviceKeys(
  env: AppLogDebugLeaseEnv | undefined,
  nowMs = Date.now(),
): Promise<Set<string>> {
  const active = new Set<string>()
  for (const [key, expiresAtMs] of localDebugDevices) {
    if (expiresAtMs > nowMs)
      active.add(key)
    else
      localDebugDevices.delete(key)
  }
  const remoteLeases = await loadRemoteLeasesCached(env, nowMs)
  for (const [key, expiresAtMs] of remoteLeases) {
    if (expiresAtMs > nowMs)
      active.add(key)
  }
  return active
}

/** Clear in-isolate debug lease state (unit tests only). */
export function resetAppLogDebugLeaseForTests() {
  localDebugDevices.clear()
  lastRemoteRefreshAt.clear()
  remoteSnapshot = null
  activeRemoteFetchClaim = null
  remoteFetchClaimSeq = 0
}
