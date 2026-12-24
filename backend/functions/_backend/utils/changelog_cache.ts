import type { Context } from 'hono'
import type { MiddlewareKeyVariables } from './hono.ts'
import { CacheHelper, withCacheDeadline } from './cache.ts'
import { cloudlog, cloudlogErr, serializeError } from './logging.ts'
import { backgroundTask, canRunInBackground } from './utils.ts'

const KV_TIMEOUT_MS = 1000
const pendingByRequest = new WeakMap<Context<MiddlewareKeyVariables>, Map<string, Promise<unknown>>>()
const STALE_ERROR_EDGE_TTL_SECONDS = 60
const BACKOFF_KV_SUFFIX = ':backoff'

interface CachedEnvelope<T> {
  __changelogCacheV: 1
  freshUntil: number
  value: T
}

interface ChangelogKv {
  get: <R = unknown>(key: string, type: 'json') => Promise<R | null>
  put: (key: string, value: string, options?: { expirationTtl?: number }) => Promise<void>
}

function isCachedEnvelope<T>(value: unknown): value is CachedEnvelope<T> {
  return typeof value === 'object'
    && value !== null
    && (value as Record<string, unknown>).__changelogCacheV === 1
    && typeof (value as Record<string, unknown>).freshUntil === 'number'
    && 'value' in value
}

// A shared read that overlaps a newer edge publication can serve its own
// caller but must not promote the old snapshot. Skipping a promotion is safe.
let edgePublications = 0

async function publishEdge(c: Context<MiddlewareKeyVariables>, cache: CacheHelper, key: Request, payload: unknown, ttl: number) {
  edgePublications++
  try {
    await awaitPublication(c, orderedPut(key.url, payload, ttl, (data, seconds) =>
      cache.putJson(key, data, seconds)))
  }
  catch (error) {
    cloudlogErr({ requestId: c.get('requestId'), message: 'Changelog edge cache write failed', error: serializeError(error) })
  }
}

// Capture before the first edge await, including the case where an older
// miss returns after a newer publication has already left pendingWrites.
function promotionVersion(key: Request) {
  return pendingWrites.has(key.url) ? null : edgePublications
}

async function readSharedCache<T>(
  c: Context<MiddlewareKeyVariables>,
  kv: ChangelogKv,
  kvKey: string,
  cache: CacheHelper,
  key: Request,
  ttlOption: number | ((value: T) => number),
  strictExpiry: boolean,
  version: number | null,
): Promise<{ hit: T | null, stale: T | null }> {
  try {
    const promote = async (value: unknown, ttl: number) => {
      if (version === edgePublications)
        await publishEdge(c, cache, key, value, ttl)
    }
    const shared = await withCacheDeadline(kv.get<T | CachedEnvelope<T>>(kvKey, 'json'), KV_TIMEOUT_MS)
    if (shared === null)
      return { hit: null, stale: null }
    if (isCachedEnvelope<T>(shared)) {
      const remainingMs = shared.freshUntil - Date.now()
      if (remainingMs > 0) {
        await promote(strictExpiry ? shared : shared.value, Math.max(1, Math.ceil(remainingMs / 1000)))
        if (!strictExpiry || shared.freshUntil > Date.now())
          return { hit: shared.value, stale: null }
      }
      return { hit: null, stale: shared.value }
    }
    if (strictExpiry)
      return { hit: null, stale: null }
    const ttl = typeof ttlOption === 'function' ? ttlOption(shared) : ttlOption
    await promote(shared, ttl)
    return { hit: shared, stale: null }
  }
  catch (error) {
    cloudlogErr({ requestId: c.get('requestId'), message: 'Changelog shared cache read failed', error: serializeError(error) })
    return { hit: null, stale: null }
  }
}

// A timeout stops waiting, but cannot cancel a dispatched put. Keep only
// completed payloads here. Each request repairs its own late write using its
// own binding, even when its deadline elapsed before the put settled.
interface PendingWrites {
  count: number
  until: number
  latest: { payload: unknown, expires: number }
}
const pendingWrites = new Map<string, PendingWrites>()

async function orderedPut(id: string, payload: unknown, ttl: number, put: (data: unknown, seconds: number) => Promise<unknown>, repairDelayMs = 0) {
  const now = Date.now()
  for (const [key, writes] of pendingWrites) {
    if (writes.until <= now)
      pendingWrites.delete(key)
  }
  const latest = { payload, expires: now + ttl * 1000 }
  const writes = pendingWrites.get(id) ?? { count: 0, until: 0, latest }
  writes.latest = latest
  writes.until = now + 60_000
  writes.count++
  pendingWrites.set(id, writes)
  try {
    await put(payload, ttl)
    let written = latest
    // A repair may itself overlap another publication. Bound retries even
    // under continuous churn or a misbehaving cache.
    for (let attempt = 0; attempt < 2 && writes.latest !== written && pendingWrites.get(id) === writes; attempt++) {
      // Workers KV allows one write per key per second. Select the newest
      // payload after the delay so a newer publication can supersede this one.
      if (repairDelayMs)
        await new Promise(resolve => setTimeout(resolve, repairDelayMs))
      if (pendingWrites.get(id) !== writes)
        break
      written = writes.latest
      const remaining = Math.floor((written.expires - Date.now()) / 1000)
      if (remaining <= 0)
        break
      await put(written.payload, remaining)
    }
  }
  finally {
    if (--writes.count === 0 && pendingWrites.get(id) === writes)
      pendingWrites.delete(id)
  }
}

async function awaitPublication(c: Context<MiddlewareKeyVariables>, write: Promise<void>) {
  // Keep the repair on the originating request even if the foreground deadline
  // fires. Never transfer its promise or binding to a different request.
  if (canRunInBackground(c)) {
    const repair = withCacheDeadline(write, 10_000).catch((error) => {
      cloudlogErr({ requestId: c.get('requestId'), message: 'Changelog publication did not finish', error: serializeError(error) })
    })
    await backgroundTask(c, repair)
  }
  await withCacheDeadline(write, KV_TIMEOUT_MS)
}

async function writeSharedCache<T>(
  c: Context<MiddlewareKeyVariables>,
  kv: ChangelogKv,
  kvKey: string,
  payload: T,
  expirationTtl: number,
) {
  try {
    await awaitPublication(c, orderedPut(kvKey, payload, expirationTtl, (data, seconds) =>
      kv.put(kvKey, JSON.stringify(data), { expirationTtl: Math.max(60, seconds) }), 1100))
  }
  catch (error) {
    cloudlogErr({ requestId: c.get('requestId'), message: 'Changelog shared cache write failed', error: serializeError(error) })
  }
}

function freshEdgeValue<T>(hit: T | CachedEnvelope<T> | null, strictExpiry = false): T | null {
  if (isCachedEnvelope<T>(hit))
    return hit.freshUntil > Date.now() ? hit.value : null
  return strictExpiry ? null : hit
}

interface ChangelogCacheOptions<T> {
  path: string
  params: Record<string, string>
  ttl: number | ((value: T) => number)
  /** Enforce one absolute deadline on both cache layers and never serve stale data. */
  strictExpiry?: boolean
  /** Keep KV copies longer than `ttl` so a failed refresh can serve stale data. */
  staleTtl?: number
  persistent?: boolean
  refresh?: { leaseMs: number, busy: () => T }
  ownsPublication?: () => boolean
  /** Skip both cache writes for results obtained from a failed upstream request. */
  shouldCache?: (value: T) => boolean
  /** Store short-lived failures on a separate KV key so they never overwrite a fresher main entry. */
  backoffValue?: (value: T) => boolean
  /** Decide whether an error thrown by `load` may fall back to a stale KV entry. */
  shouldUseStaleOnError?: (error: unknown) => boolean
  load: (renewLease: () => void) => Promise<T>
}

async function readFreshMainValue<T>(
  c: Context<MiddlewareKeyVariables>,
  kv: ChangelogKv | undefined,
  kvKey: string,
  cache: CacheHelper,
  key: Request,
  strictExpiry: boolean,
): Promise<T | null> {
  const edgeHit = freshEdgeValue<T>(await cache.matchJson<T | CachedEnvelope<T>>(key, { timeoutMs: 1000 }), strictExpiry)
  if (edgeHit !== null)
    return edgeHit
  if (!kv)
    return null
  try {
    const shared = await withCacheDeadline(kv.get<T | CachedEnvelope<T>>(kvKey, 'json'), KV_TIMEOUT_MS)
    if (shared === null)
      return null
    if (isCachedEnvelope<T>(shared))
      return shared.freshUntil > Date.now() ? shared.value : null
    return strictExpiry ? null : shared
  }
  catch (error) {
    cloudlogErr({ requestId: c.get('requestId'), message: 'Changelog shared cache read failed', error: serializeError(error) })
    return null
  }
}

function backoffRequest(key: Request) {
  const url = new URL(key.url)
  url.searchParams.set('__backoff', '1')
  return new Request(url)
}

async function storeChangelog<T>(c: Context<MiddlewareKeyVariables>, options: ChangelogCacheOptions<T>, cache: CacheHelper, key: Request, kv: ChangelogKv | undefined, kvKey: string, value: T): Promise<void> {
  if (options.shouldCache && !options.shouldCache(value))
    return
  const ttl = typeof options.ttl === 'function' ? options.ttl(value) : options.ttl
  const kvTtl = options.strictExpiry ? ttl : Math.max(ttl, options.staleTtl ?? ttl)
  const payload = options.strictExpiry || kvTtl > ttl
    ? { __changelogCacheV: 1, freshUntil: Date.now() + ttl * 1000, value } satisfies CachedEnvelope<T>
    : value
  if (options.backoffValue?.(value)) {
    const envelope = { __changelogCacheV: 1, freshUntil: Date.now() + ttl * 1000, value } satisfies CachedEnvelope<T>
    if (kv)
      await writeSharedCache(c, kv, kvKey + BACKOFF_KV_SUFFIX, envelope, ttl)
    await publishEdge(c, cache, backoffRequest(key), envelope, ttl)
    return
  }
  if (kv)
    await writeSharedCache(c, kv, kvKey, payload, kvTtl)
  if (options.ownsPublication && !options.ownsPublication())
    return
  await publishEdge(c, cache, key, options.strictExpiry ? payload : value, ttl)
}

// A failed refresh must never write the success key, even if a concurrent
// success finishes between the last read and the fallback write.
async function readBackoff<T>(c: Context<MiddlewareKeyVariables>, options: ChangelogCacheOptions<T>, cache: CacheHelper, key: Request, kv: ChangelogKv | undefined, kvKey: string): Promise<T | null> {
  const retryKey = backoffRequest(key)
  const version = promotionVersion(retryKey)
  const retry = freshEdgeValue<T>(await cache.matchJson<CachedEnvelope<T>>(retryKey, { timeoutMs: 1000 }), true)
  if (retry !== null || !kv || !options.backoffValue)
    return retry
  const backoff = await readSharedCache<T>(c, kv, kvKey + BACKOFF_KV_SUFFIX, cache, retryKey, options.ttl, true, version)
  return backoff.hit
}

async function loadChangelog<T>(c: Context<MiddlewareKeyVariables>, options: ChangelogCacheOptions<T>, cache: CacheHelper, key: Request, kv: ChangelogKv | undefined, kvKey: string, staleFallback: T | null, slot?: RefreshSlot): Promise<T> {
  let value: T
  try {
    value = await options.load(() => {
      if (slot && options.refresh && refreshes.get(key.url) === slot)
        slot.expires = Date.now() + options.refresh.leaseMs
    })
  }
  catch (error) {
    if (staleFallback !== null && (!options.shouldUseStaleOnError || options.shouldUseStaleOnError(error))) {
      // The upstream lease may be nearly spent. Reserve the edge and KV
      // read deadlines while checking whether another request recovered.
      if (slot && refreshes.get(key.url) === slot)
        slot.expires = Date.now() + WRITE_BUDGET_MS
      const recovered = await readFreshMainValue<T>(c, kv, kvKey, cache, key, !!options.strictExpiry)
      if (recovered !== null)
        return recovered
      cloudlog({
        requestId: c.get('requestId'),
        message: 'Serving stale changelog cache after upstream failure',
        path: options.path,
        error: serializeError(error),
      })
      if (slot && refreshes.get(key.url) === slot) {
        slot.completed = { value: staleFallback }
        slot.expires = Date.now() + WRITE_BUDGET_MS
      }
      const backoff = { __changelogCacheV: 1, freshUntil: Date.now() + STALE_ERROR_EDGE_TTL_SECONDS * 1000, value: staleFallback } satisfies CachedEnvelope<T>
      await publishEdge(c, cache, backoffRequest(key), backoff, STALE_ERROR_EDGE_TTL_SECONDS)
      return staleFallback
    }
    throw error
  }
  await storeChangelog(c, options, cache, key, kv, kvKey, value)
  return value
}

// These slots contain only plain completed data and deadlines. Each follower
// uses its own timers. A dropped Worker request cannot strand another request.
interface RefreshSlot {
  expires: number
  completed?: { value: unknown }
}
const refreshes = new Map<string, RefreshSlot>()
// A lookup can start before publication and return a miss after slot removal.
// This counter is only a hint to repeat reads, never a cache of request data.
let completedRefreshes = 0
const REFRESH_DELAYS_MS = [25, 50, 100, 200, 400, 800, 1600]
// A cold release follower has no stale history or deterministic digest to
// fall back to. Cover five pages, a retry, an auth fallback and markdown
// (ten seconds each), plus cache I/O. Stop early if ownership expires.
const COLD_RELEASE_DELAYS_MS = [...REFRESH_DELAYS_MS, ...Array.from({ length: 55 }, () => 1600)]
export const WRITE_BUDGET_MS = KV_TIMEOUT_MS + 1000

async function coordinatedLoad<T>(c: Context<MiddlewareKeyVariables>, options: ChangelogCacheOptions<T>, cache: CacheHelper, key: Request, kv: ChangelogKv | undefined, kvKey: string, stale: T | null, observed: number): Promise<T> {
  const now = Date.now()
  for (const [id, slot] of refreshes) {
    // A slow load may still publish if nobody has taken over its key.
    if (slot.expires + 60_000 <= now)
      refreshes.delete(id)
  }
  const refresh = options.refresh!
  let peer = refreshes.get(key.url)
  if (peer && peer.expires <= now)
    peer = undefined
  const delays = options.staleTtl && stale === null ? COLD_RELEASE_DELAYS_MS : REFRESH_DELAYS_MS
  for (const delay of delays) {
    if (!peer || peer.expires <= Date.now() || peer.completed)
      break
    await new Promise(resolve => setTimeout(resolve, delay))
    // The publisher can remove the slot while this timer sleeps. Keep the
    // completed object we already hold even if the map no longer has it.
    if (!peer.completed)
      peer = refreshes.get(key.url)
  }
  if (peer?.completed && peer.expires > Date.now())
    return peer.completed.value as T
  // Only one caller can take over an expired lease. Do not cache a busy
  // response or consume a second quota slot while another AI call is active.
  if (peer && peer.expires > Date.now()) {
    const fresh = await readFreshMainValue<T>(c, kv, kvKey, cache, key, !!options.strictExpiry)
    return fresh ?? stale ?? refresh.busy()
  }
  const slot: RefreshSlot = { expires: Date.now() + refresh.leaseMs }
  refreshes.set(key.url, slot)
  try {
    // Claim first, so concurrent rechecks cannot both become publishers.
    if (observed !== completedRefreshes) {
      slot.expires = Date.now() + 2 * WRITE_BUDGET_MS
      const retry = await readBackoff(c, options, cache, key, kv, kvKey)
      const current = (await readFreshMainValue<T>(c, kv, kvKey, cache, key, !!options.strictExpiry)) ?? retry
      if (current !== null) {
        slot.completed = { value: current }
        slot.expires = Date.now() + WRITE_BUDGET_MS
        return current
      }
      slot.expires = Date.now() + refresh.leaseMs
    }
    const result = await loadChangelog(c, {
      ...options,
      ownsPublication: () => refreshes.get(key.url) === slot,
      shouldCache: (value) => {
        if (options.shouldCache && !options.shouldCache(value))
          return false
        if (refreshes.get(key.url) !== slot)
          return !!options.backoffValue?.(value)
        slot.completed = { value }
        slot.expires = Date.now() + WRITE_BUDGET_MS
        return true
      },
    }, cache, key, kv, kvKey, stale, slot)
    // Stale-on-error and concurrent recovery bypass storeChangelog. Give
    // existing waiters the completed response before removing their slot.
    if (!slot.completed && refreshes.get(key.url) === slot) {
      slot.completed = { value: result }
      slot.expires = Date.now() + WRITE_BUDGET_MS
    }
    return result
  }
  finally {
    if (refreshes.get(key.url) === slot) {
      if (slot.completed)
        completedRefreshes++
      refreshes.delete(key.url)
    }
  }
}

/** Coalesce misses within one request. Only completed values can cross Worker request boundaries. */
export async function cachedChangelog<T>(c: Context<MiddlewareKeyVariables>, options: ChangelogCacheOptions<T>): Promise<T> {
  const cache = new CacheHelper(c)
  const key = cache.buildRequest(options.path, options.params)
  const run = async () => {
    const observed = completedRefreshes
    const version = promotionVersion(key)
    const hit = freshEdgeValue<T>(await cache.matchJson<T | CachedEnvelope<T>>(key, { timeoutMs: 1000 }), options.strictExpiry)
    if (hit !== null)
      return hit
    // Reuse the existing KV binding with a separate prefix. No plugin keys are read or changed.
    const kv = options.persistent ? c.env?.CHANNEL_SELF_STORE : undefined
    const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(new URL(key.url).pathname + new URL(key.url).search))
    const kvKey = `changelog:digest:${Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, '0')).join('')}`
    let staleFallback: T | null = null
    if (kv) {
      const shared = await readSharedCache<T>(c, kv, kvKey, cache, key, options.ttl, !!options.strictExpiry, version)
      if (shared.hit !== null)
        return shared.hit
      if (!options.strictExpiry)
        staleFallback = shared.stale
    }
    if (options.backoffValue || (!options.strictExpiry && options.staleTtl)) {
      const retry = await readBackoff(c, options, cache, key, kv, kvKey)
      if (retry !== null)
        return (await readFreshMainValue<T>(c, kv, kvKey, cache, key, !!options.strictExpiry)) ?? retry
    }
    if (options.refresh)
      return coordinatedLoad(c, options, cache, key, kv, kvKey, staleFallback, observed)
    return loadChangelog(c, options, cache, key, kv, kvKey, staleFallback)
  }
  let pending = pendingByRequest.get(c)
  if (!pending) {
    pending = new Map()
    pendingByRequest.set(c, pending)
  }
  const existing = pending.get(key.url)
  if (existing)
    return await existing as T
  const promise = run()
  pending.set(key.url, promise)
  try {
    return await promise
  }
  finally {
    pending.delete(key.url)
  }
}
