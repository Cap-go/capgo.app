import type { Context } from 'hono'
import type { MiddlewareKeyVariables } from './hono.ts'
import { HTTPException } from 'hono/http-exception'
import { CacheHelper, withCacheDeadline } from './cache.ts'
import { cloudlog, cloudlogErr, serializeError } from './logging.ts'
import { backgroundTask, canRunInBackground } from './utils.ts'

const KV_TIMEOUT_MS = 1000
const KV_WRITE_INTERVAL_MS = 1100
const REJECTION_BUDGET_MS = 2 * KV_TIMEOUT_MS + KV_WRITE_INTERVAL_MS
const pendingByRequest = new WeakMap<Context<MiddlewareKeyVariables>, Map<string, Promise<unknown>>>()
const STALE_ERROR_EDGE_TTL_SECONDS = 60
const BACKOFF_KV_SUFFIX = ':backoff'

interface CachedEnvelope<T> {
  __changelogCacheV: 1
  freshUntil: number
  publishedAt?: number
  generation?: string
  sourceGeneration?: string | number
  sourcePublishedAt?: number
  value: T
}

type CacheRead<T> = T | CachedEnvelope<T> | null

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
let cachePublications = 0

async function publishEdge(c: Context<MiddlewareKeyVariables>, cache: CacheHelper, key: Request, payload: unknown, ttl: number) {
  cachePublications++
  try {
    await awaitPublication(c, key.url, payload, ttl, (data, seconds) =>
      cache.putJson(key, data, seconds))
  }
  catch (error) {
    cloudlogErr({ requestId: c.get('requestId'), message: 'Changelog edge cache write failed', error: serializeError(error) })
  }
}

// Capture before the first edge await, including the case where an older
// miss returns after a newer publication has already left pendingWrites.
function promotionVersion(key: Request) {
  return pendingWrites.has(key.url) ? null : cachePublications
}

interface CacheLocation {
  cache: CacheHelper
  key: Request
  kv: ChangelogKv | undefined
  kvKey: string
  deniedHistory?: Set<string | number>
  staleGeneration?: string | number
  stalePublishedAt?: number
  checkReleaseFailure?: () => void
}

// A newer remote catalog can arrive while a local put is already in
// flight. Let that writer repair either layer with the adopted snapshot,
// preserving its absolute authorization deadline without starting a new put.
function adoptCatalog<T>(key: Request, kvKey: string, snapshot: CachedEnvelope<T>, preferCurrent: NonNullable<ChangelogCacheOptions<T>['preferCurrent']>) {
  const current = preferCurrent(snapshot.freshUntil, snapshot.value)
  if (current !== undefined)
    return current
  for (const id of [key.url, kvKey]) {
    const writes = pendingWrites.get(id)
    if (!writes)
      continue
    const previous = writes.latest.payload
    if (isCachedEnvelope(previous) && previous.freshUntil < snapshot.freshUntil)
      writes.latest = { payload: snapshot, expires: snapshot.freshUntil }
  }
}

function edgePayload<T>(snapshot: CachedEnvelope<T>, strictExpiry: boolean) {
  return strictExpiry || snapshot.publishedAt !== undefined ? snapshot : snapshot.value
}

async function readSharedCache<T>(
  c: Context<MiddlewareKeyVariables>,
  { cache, key, kv, kvKey }: CacheLocation & { kv: ChangelogKv },
  ttlOption: number | ((value: T) => number),
  strictExpiry: boolean,
  version: number | null,
  preferCurrent?: (freshUntil: number, value: T) => T | undefined,
): Promise<{ hit: T | null, stale: T | null, envelope?: CachedEnvelope<T> }> {
  try {
    // An older dispatched KV write can temporarily cover a newer value.
    // Never extend that snapshot's lifetime on edge, even if the repair
    // completes while the read is awaiting its response.
    const canPromote = (pendingWrites.get(kvKey)?.until ?? 0) <= Date.now()
    const promote = async (value: unknown, ttl: number) => {
      if (canPromote && version === cachePublications)
        await publishEdge(c, cache, key, value, ttl)
    }
    const shared = await withCacheDeadline(kv.get<T | CachedEnvelope<T>>(kvKey, 'json'), KV_TIMEOUT_MS)
    if (shared === null || isInvalidated(key.url, shared))
      return { hit: null, stale: null }
    if (isCachedEnvelope<T>(shared)) {
      const remainingMs = shared.freshUntil - Date.now()
      if (remainingMs <= 0)
        return { hit: null, stale: shared.value, envelope: shared }

      const current = preferCurrent && adoptCatalog(key, kvKey, shared, preferCurrent)
      const snapshot = current === undefined ? shared : { ...shared, value: current }
      await promote(edgePayload(snapshot, strictExpiry), Math.max(1, Math.ceil(remainingMs / 1000)))
      if (strictExpiry && shared.freshUntil <= Date.now())
        return { hit: null, stale: shared.value, envelope: shared }
      return { hit: snapshot.value, stale: null, envelope: snapshot }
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

// A late delete could erase another isolate's recovery. Suppress pre-failure
// publications locally, including writes that were dispatched before the 404.
const rejectedReleases = new Map<string, { at: number, through: number, expires: number }>()

function activeRejection(url: string) {
  const cutoff = rejectedReleases.get(url)
  const now = Date.now()
  if (cutoff && (now < cutoff.at || now >= cutoff.expires)) {
    rejectedReleases.delete(url)
    return undefined
  }
  return cutoff
}

function isInvalidated(url: string, value: unknown) {
  const cutoff = activeRejection(url)
  if (!cutoff)
    return false
  return !isCachedEnvelope(value) || (value.publishedAt ?? 0) <= cutoff.through
}

function publicationTime(url: string) {
  // A retry can complete in the same Worker clock tick as the rejection.
  return Math.max(Date.now(), (activeRejection(url)?.through ?? 0) + 1)
}

type CachePut = (data: unknown, seconds: number) => Promise<unknown>

async function orderedPut(id: string, payload: unknown, ttl: number, put: CachePut, repairDelayMs: number) {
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
    // A deadline cannot cancel a dispatched put. Keep tracking the actual
    // settlement of every put for as long as the originating Worker runs.
    await put(latest.payload, ttl)
    let written = latest
    // Each repair pass requires a distinct newer publication.
    // Stop when the registry expires or
    // the Worker releases this request.
    while (writes.latest !== written && pendingWrites.get(id) === writes && Date.now() < writes.until) {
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

async function awaitPublication(c: Context<MiddlewareKeyVariables>, id: string, payload: unknown, ttl: number, put: CachePut, repairDelayMs = 0, foregroundMs = KV_TIMEOUT_MS) {
  const write = orderedPut(id, payload, ttl, put, repairDelayMs)
  // Keep the repair on the originating request even if the foreground deadline
  // fires. Never transfer its promise or binding to a different request.
  if (canRunInBackground(c)) {
    const repair = write.catch((error) => {
      cloudlogErr({ requestId: c.get('requestId'), message: 'Changelog publication did not finish', error: serializeError(error) })
    })
    // The runtime owns the background lifetime. Bound only the caller’s wait.
    await withCacheDeadline(Promise.all([backgroundTask(c, repair), write]), foregroundMs)
    return
  }
  await withCacheDeadline(write, foregroundMs)
}

async function writeSharedCache<T>(
  c: Context<MiddlewareKeyVariables>,
  kv: ChangelogKv,
  kvKey: string,
  payload: T,
  expirationTtl: number,
) {
  try {
    cachePublications++
    await awaitPublication(c, kvKey, payload, expirationTtl, (data, seconds) =>
      kv.put(kvKey, JSON.stringify(data), { expirationTtl: Math.max(60, seconds) }), KV_WRITE_INTERVAL_MS)
  }
  catch (error) {
    cloudlogErr({ requestId: c.get('requestId'), message: 'Changelog shared cache write failed', error: serializeError(error) })
  }
}

function freshEdgeValue<T>(hit: CacheRead<T>, strictExpiry = false): T | null {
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
  /** Prefer a newer completed local snapshot over a delayed cache hit. */
  preferCurrent?: (freshUntil: number, value: T) => T | undefined
  /** Keep KV copies longer than `ttl` so a failed refresh can serve stale data. */
  staleTtl?: number
  persistent?: boolean
  refresh?: { leaseMs: number, waitForResult?: boolean, busy: () => T }
  ownsPublication?: () => boolean
  /** Skip both cache writes for results obtained from a failed upstream request. */
  shouldCache?: (value: T, ttl: number) => boolean
  /** Store short-lived failures on a separate KV key so they never overwrite a fresher main entry. */
  backoffValue?: (value: T) => boolean
  /** Decide whether an error thrown by `load` may fall back to a stale KV entry. */
  shouldUseStaleOnError?: (error: unknown) => boolean
  load: (renewLease: () => void) => Promise<T>
}

function freshSnapshot<T>(entry: CacheRead<T>, strictExpiry: boolean) {
  const value = freshEdgeValue<T>(entry, strictExpiry)
  if (value === null)
    return null
  const expires = Date.now() + WRITE_BUDGET_MS
  return { value, freshUntil: isCachedEnvelope<T>(entry) ? Math.min(entry.freshUntil, expires) : expires }
}

async function readFreshMainValue<T>(
  c: Context<MiddlewareKeyVariables>,
  kv: ChangelogKv | undefined,
  kvKey: string,
  cache: CacheHelper,
  key: Request,
  strictExpiry: boolean,
) {
  const edge = await cache.matchJson<T | CachedEnvelope<T>>(key, { timeoutMs: 1000 })
  const edgeHit = freshSnapshot<T>(edge, strictExpiry)
  if (edgeHit !== null && !isInvalidated(key.url, edge))
    return edgeHit
  if (!kv)
    return null
  try {
    const shared = await withCacheDeadline(kv.get<T | CachedEnvelope<T>>(kvKey, 'json'), KV_TIMEOUT_MS)
    if (shared === null || isInvalidated(key.url, shared))
      return null
    return freshSnapshot<T>(shared, strictExpiry)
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
  const ttl = typeof options.ttl === 'function' ? options.ttl(value) : options.ttl
  if (options.shouldCache && !options.shouldCache(value, ttl))
    return
  const kvTtl = options.strictExpiry ? ttl : Math.max(ttl, options.staleTtl ?? ttl)
  const release = options.staleTtl ? { publishedAt: publicationTime(key.url), generation: crypto.randomUUID() } : undefined
  const payload = options.strictExpiry || release || kvTtl > ttl
    ? { __changelogCacheV: 1, freshUntil: Date.now() + ttl * 1000, ...release, value } satisfies CachedEnvelope<T>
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
  await publishEdge(c, cache, key, options.strictExpiry || options.staleTtl ? payload : value, ttl)
}

// A failed refresh must never write the success key, even if a concurrent
// success finishes between the last read and the fallback write.
async function readBackoff<T>(c: Context<MiddlewareKeyVariables>, options: ChangelogCacheOptions<T>, cache: CacheHelper, key: Request, kv: ChangelogKv | undefined, kvKey: string): Promise<CachedEnvelope<T> | null> {
  const retryKey = backoffRequest(key)
  const version = promotionVersion(retryKey)
  const retry = await cache.matchJson<CachedEnvelope<T>>(retryKey, { timeoutMs: 1000 })
  if (isCachedEnvelope<T>(retry) && retry.freshUntil > Date.now() && !isInvalidated(key.url, retry))
    return retry
  if (!kv || !options.backoffValue)
    return null
  const backoff = await readSharedCache<T>(c, { cache, key: retryKey, kv, kvKey: kvKey + BACKOFF_KV_SUFFIX }, options.ttl, true, version)
  return backoff.envelope ?? null
}

// The main reads can outlast the backoff. Preserve its absolute deadline
// for both the calling request and any followers sharing this result.
async function recheckMain<T>(c: Context<MiddlewareKeyVariables>, location: CacheLocation, options: ChangelogCacheOptions<T>, retry: CachedEnvelope<T> | null) {
  const { cache, key, kv, kvKey } = location
  const main = await readFreshMainValue<T>(c, kv, kvKey, cache, key, !!options.strictExpiry)
  const expires = Date.now() + WRITE_BUDGET_MS
  if (main !== null)
    return { ...main, expires: main.freshUntil, backoff: false as const }
  if (retry && options.staleTtl && !await canServeHistory(c, location, retry.sourceGeneration, retry.sourcePublishedAt))
    return null
  if (retry && retry.freshUntil > Date.now())
    return { ...retry, backoff: true as const, expires: Math.min(expires, retry.freshUntil) }
  return null
}

// Retry only a rejected put, never a foreground timeout. Keep the retry
// inside the ordered publication so a newer cutoff can supersede it.
async function publishRejection(c: Context<MiddlewareKeyVariables>, kv: ChangelogKv, key: string, value: true | number, retention: number) {
  const put = async (data: unknown, seconds: number) => {
    const entry = pendingWrites.get(key)?.latest
    const body = JSON.stringify(data)
    try {
      await kv.put(key, body, { expirationTtl: Math.max(60, seconds) })
    }
    catch (error) {
      if (!entry || entry.payload !== data)
        throw error
      await new Promise(resolve => setTimeout(resolve, KV_WRITE_INTERVAL_MS))
      if (pendingWrites.get(key)?.latest !== entry)
        return
      const remaining = Math.floor((entry.expires - Date.now()) / 1000)
      if (remaining > 0)
        await kv.put(key, body, { expirationTtl: Math.max(60, remaining) })
    }
  }
  try {
    await awaitPublication(c, key, value, retention, put, KV_WRITE_INTERVAL_MS, REJECTION_BUDGET_MS)
  }
  catch (error) {
    cloudlogErr({ requestId: c.get('requestId'), message: 'Changelog rejection publication unconfirmed', error: serializeError(error) })
  }
}

async function invalidateRelease(c: Context<MiddlewareKeyVariables>, location: CacheLocation, slot: RefreshSlot, error: unknown, retention: number) {
  const { key, kv } = location
  if (refreshes.get(key.url) !== slot)
    return
  const failure = releaseFailure(error)
  slot.expires = Date.now() + REJECTION_BUDGET_MS
  if (failure) {
    failure.publishingUntil = kv ? slot.expires : undefined
    slot.completed = { failure }
    const readers = initialReads.get(key.url)
    if (readers)
      readers.invalidation = failure
  }

  const now = Date.now()
  for (const [url, cutoff] of rejectedReleases) {
    if (cutoff.expires <= now)
      rejectedReleases.delete(url)
  }
  rejectedReleases.set(key.url, { at: now, through: publicationTime(key.url), expires: now + retention * 1000 })
  if (!kv)
    return
  // Other locations may still hold earlier generations. Reject those too,
  // without deleting a recovery that lands while these writes are pending.
  try {
    await Promise.all([
      location.staleGeneration !== undefined && publishRejection(c, kv, rejectionKey(location.kvKey, location.staleGeneration), true, retention),
      publishRejection(c, kv, cutoffKey(location.kvKey), now, retention),
    ])
  }
  finally {
    if (failure)
      failure.publishingUntil = undefined
  }
}

function cutoffKey(key: string) {
  return `${key}:rejected-through`
}

function rejectionKey(key: string, generation: string | number) {
  return `${key}:rejected:${generation}`
}

// Fail closed for unverified history, but distinguish KV outages from a
// confirmed rejection. Fresh hits never depend on this extra lookup.
async function canServeHistory(c: Context<MiddlewareKeyVariables>, location: CacheLocation, generation?: string | number, publishedAt = 0) {
  const { kv, kvKey } = location
  if (!kv || generation === undefined || location.deniedHistory?.has(generation))
    return false
  try {
    const [marker, cutoff] = await withCacheDeadline(Promise.all([
      kv.get(rejectionKey(kvKey, generation), 'json'),
      kv.get<number>(cutoffKey(kvKey), 'json'),
    ]), KV_TIMEOUT_MS)
    if (marker === null && (cutoff === null || publishedAt > cutoff))
      return true
  }
  catch (error) {
    cloudlogErr({ requestId: c.get('requestId'), message: 'Changelog rejection check unavailable', error: serializeError(error) })
  }
  // A later read in this request must not revive the same generation from
  // a captured refresh, even if KV subsequently returns a missing marker.
  location.deniedHistory ??= new Set()
  location.deniedHistory.add(generation)
  return false
}

async function recoverStaleRelease<T>(
  c: Context<MiddlewareKeyVariables>,
  options: ChangelogCacheOptions<T>,
  location: CacheLocation,
  staleFallback: T,
  error: unknown,
  slot?: RefreshSlot,
): Promise<T> {
  const { cache, key, kv, kvKey } = location
  // The upstream lease may be nearly spent. Reserve the edge and KV
  // read deadlines and the rejection marker lookup before serving stale data.
  if (slot && refreshes.get(key.url) === slot)
    slot.expires = Date.now() + WRITE_BUDGET_MS + KV_TIMEOUT_MS
  const recovered = await readFreshMainValue<T>(c, kv, kvKey, cache, key, !!options.strictExpiry)
  if (recovered !== null) {
    if (slot && refreshes.get(key.url) === slot)
      slot.completed = recovered
    return recovered.value
  }
  if (!await canServeHistory(c, location, location.staleGeneration, location.stalePublishedAt))
    throw error
  // A replacement may already have rejected this repository. A displaced
  // request cannot establish a backoff for later callers.
  if (slot && refreshes.get(key.url) !== slot)
    throw error
  cloudlog({
    requestId: c.get('requestId'),
    message: 'Serving stale changelog cache after upstream failure',
    path: options.path,
    error: serializeError(error),
  })
  const backoff = { __changelogCacheV: 1, freshUntil: Date.now() + STALE_ERROR_EDGE_TTL_SECONDS * 1000, publishedAt: publicationTime(key.url), sourceGeneration: location.staleGeneration, sourcePublishedAt: location.stalePublishedAt, value: staleFallback } satisfies CachedEnvelope<T>
  if (slot) {
    slot.completed = backoff
    slot.expires = Date.now() + WRITE_BUDGET_MS
  }
  await publishEdge(c, cache, backoffRequest(key), backoff, STALE_ERROR_EDGE_TTL_SECONDS)
  return staleFallback
}

async function loadChangelog<T>(c: Context<MiddlewareKeyVariables>, options: ChangelogCacheOptions<T>, location: CacheLocation, staleFallback: T | null, slot?: RefreshSlot): Promise<T> {
  const { cache, key, kv, kvKey } = location
  let value: T
  try {
    value = await options.load(() => {
      if (slot && options.refresh && refreshes.get(key.url) === slot)
        slot.expires = Date.now() + options.refresh.leaseMs
    })
  }
  catch (error) {
    if (options.shouldUseStaleOnError && !options.shouldUseStaleOnError(error)) {
      if (options.staleTtl && slot)
        await invalidateRelease(c, location, slot, error, options.staleTtl)
      throw error
    }
    if (staleFallback === null)
      throw error
    return recoverStaleRelease(c, options, location, staleFallback, error, slot)
  }
  await storeChangelog(c, options, cache, key, kv, kvKey, value)
  return value
}

// These slots contain only plain completed data and deadlines. Each follower
// uses its own timers. A dropped Worker request cannot strand another request.
interface RefreshFailure {
  publishingUntil?: number
  status: HTTPException['status']
  message: string
  code: string
  moreInfo: Record<string, string | number>
  suppressDiscordAlert: boolean
}

// Copy only public release diagnostics. Never keep a response, exception,
// request-owned cause or callback in the shared slot.
function releaseFailure(error: unknown): RefreshFailure | undefined {
  if (!(error instanceof HTTPException))
    return
  const cause = error.cause as { error?: string, moreInfo?: Record<string, unknown>, suppressDiscordAlert?: boolean } | undefined
  if (typeof cause?.error !== 'string' || !cause.error.startsWith('changelog_'))
    return
  const moreInfo: Record<string, string | number> = {}
  for (const field of ['repo', 'status', 'retryAfterSeconds']) {
    const value = cause.moreInfo?.[field]
    if (typeof value === 'string' || typeof value === 'number')
      moreInfo[field] = value
  }
  return { status: error.status, message: error.message, code: cause.error, moreInfo, suppressDiscordAlert: !!cause.suppressDiscordAlert }
}

interface RefreshSlot {
  expires: number
  completed?: { value: unknown, freshUntil: number, sourceGeneration?: string | number, sourcePublishedAt?: number } | { failure: RefreshFailure }
}
const refreshes = new Map<string, RefreshSlot>()
// Track ownership changes during cache reads. Slot identity is the version:
// each reader ignores prior completions and follows the newest refresh that
// started during its reads, even if that owner has already finished.
interface InitialReads {
  expires: number
  count: number
  invalidation?: RefreshFailure
  slot?: RefreshSlot
}
const initialReads = new Map<string, InitialReads>()

// A cancelled Worker may never run finally. Drop expired groups in insertion
// order on admission, without detaching readers from the object they captured.
function admitReader(url: string) {
  const now = Date.now()
  for (const [key, group] of initialReads) {
    if (group.expires > now)
      break
    initialReads.delete(key)
  }
  const group = initialReads.get(url) ?? { count: 0, expires: now + 180_000 }
  group.count++
  initialReads.set(url, group)
  return group
}

// A lookup can start before publication and return a miss after slot removal.
// This counter is only a hint to repeat reads, never a cache of request data.
let completedRefreshes = 0
const REFRESH_DELAYS_MS = [25, 50, 100, 200, 400, 800, 1600]
// Even with stale history, release followers must wait for the publisher to
// classify errors. Cover five pages, a retry, an auth fallback and markdown
// (ten seconds each), plus cache I/O. Stop early if ownership expires.
const RELEASE_DELAYS_MS = [...REFRESH_DELAYS_MS, ...Array.from({ length: 55 }, () => 1600)]
export const WRITE_BUDGET_MS = KV_TIMEOUT_MS + 1000
// Both keys can require edge and KV reads. A KV-only backoff can also
// require an edge promotion before the main key is rechecked.
const RECHECK_BUDGET_MS = 2 * (1000 + KV_TIMEOUT_MS) + KV_TIMEOUT_MS

function pruneRefreshes(now: number) {
  for (const [id, slot] of refreshes) {
    // A slow load may still publish if nobody has taken over its key.
    if (slot.expires + 60_000 <= now)
      refreshes.delete(id)
  }
}

// Unwind cache reads immediately on rejection. Each follower waits with
// its own timer, never a promise belonging to the publishing request.
class PendingRejection extends Error {
  constructor(readonly failure: RefreshFailure) {
    super('Release rejection publication pending')
  }
}

async function waitForRejection(error: unknown): Promise<never> {
  if (!(error instanceof PendingRejection))
    throw error
  const { failure } = error
  while (failure.publishingUntil && failure.publishingUntil > Date.now()) {
    const delay = Math.min(50, failure.publishingUntil - Date.now())
    await new Promise(resolve => setTimeout(resolve, delay))
  }
  return completedResult<never>({ failure })
}

function completedResult<T>(outcome: NonNullable<RefreshSlot['completed']>): T {
  if ('value' in outcome)
    return outcome.value as T
  if (outcome.failure.publishingUntil && outcome.failure.publishingUntil > Date.now())
    throw new PendingRejection(outcome.failure)
  const { status, message, code, moreInfo, suppressDiscordAlert } = outcome.failure
  throw new HTTPException(status, {
    message,
    cause: { error: code, message, moreInfo: { ...moreInfo }, originalCause: undefined, suppressDiscordAlert },
  })
}

// The lease controls who can join. A caller already holding a slot uses
// the result's own freshness deadline, even when cache reads are slow.
function activeRefresh(url: string) {
  const slot = refreshes.get(url)
  return slot && slot.expires > Date.now() ? slot : undefined
}

// A terminal failure belongs to callers that captured this slot, even if
// their own reads ran past the write deadline. New callers cannot see it.
async function availableOutcome(c: Context<MiddlewareKeyVariables>, location: CacheLocation, slot: RefreshSlot) {
  const result = slot.completed
  if (!result || 'failure' in result)
    return result
  if (result.sourceGeneration !== undefined) {
    const allowed = await canServeHistory(c, location, result.sourceGeneration, result.sourcePublishedAt)
    location.checkReleaseFailure?.()
    if (!allowed)
      return undefined
  }
  return result.freshUntil > Date.now() ? result : undefined
}

// The publisher may finish and remove its active slot during a marker read.
// The reader group retains its result until the overlapping requests finish.
function replacementRefresh(url: string, peer: RefreshSlot | undefined, outcome: RefreshSlot['completed']) {
  if (outcome && ('failure' in outcome || outcome.sourceGeneration === undefined))
    return undefined
  const current = activeRefresh(url)
  if (current)
    return current !== peer ? current : undefined
  const latest = initialReads.get(url)?.slot
  if (peer?.completed && 'value' in peer.completed && peer.completed.sourceGeneration !== undefined && latest !== peer && latest?.completed)
    return latest
}

function refreshAfterPoll(url: string, peer: RefreshSlot) {
  // Existing waiters retain their result even after the publisher removes
  // the slot. Later requests must be able to retry terminal failures.
  if (peer.completed)
    return peer
  // A successor can finish between polls without publishing to either
  // cache. Its result still belongs to this overlapping reader group.
  const latest = initialReads.get(url)?.slot
  return activeRefresh(url) ?? (latest?.completed ? latest : undefined)
}

async function coordinatedLoad<T>(c: Context<MiddlewareKeyVariables>, options: ChangelogCacheOptions<T>, location: CacheLocation, stale: T | null, observed: number, successor?: RefreshSlot): Promise<T> {
  const { cache, key, kv, kvKey } = location
  pruneRefreshes(Date.now())
  let peer = successor ?? activeRefresh(key.url)
  const delays = options.staleTtl || options.refresh?.waitForResult ? RELEASE_DELAYS_MS : REFRESH_DELAYS_MS
  for (const delay of delays) {
    if (!peer || peer.expires <= Date.now() || peer.completed)
      break
    await new Promise(resolve => setTimeout(resolve, delay))
    location.checkReleaseFailure?.()
    peer = refreshAfterPoll(key.url, peer)
  }
  const outcome = peer?.completed && await availableOutcome(c, location, peer)
  const rejoin = (next: RefreshSlot) => successor
    ? options.refresh!.busy()
    : coordinatedLoad(c, options, location, stale, observed, next)
  // Preserve terminal errors and fresh results. Stale history must defer to
  // a replacement even when KV reported no rejection. Bound turnover to one join.
  const current = replacementRefresh(key.url, peer, outcome)
  if (current)
    return rejoin(current)
  if (outcome)
    return completedResult<T>(outcome)
  if (peer && peer.expires > Date.now()) {
    const fresh = await readFreshMainValue<T>(c, kv, kvKey, cache, key, !!options.strictExpiry)
    location.checkReleaseFailure?.()
    // A terminal result can arrive during the cache reads. Only the publisher
    // can decide whether the upstream failure permits stale history.
    const finalOutcome = await availableOutcome(c, location, peer)
    const replacement = replacementRefresh(key.url, peer, finalOutcome)
    if (replacement)
      return rejoin(replacement)
    if (finalOutcome)
      return completedResult<T>(finalOutcome)
    return fresh?.value ?? options.refresh!.busy()
  }
  return publishRefresh(c, options, location, stale, observed)
}

function publicationOptions<T>(options: ChangelogCacheOptions<T>, key: Request, slot: RefreshSlot): ChangelogCacheOptions<T> {
  const ownsPublication = () => refreshes.get(key.url) === slot
  return {
    ...options,
    ownsPublication,
    shouldCache: (value, ttl) => {
      if (options.shouldCache && !options.shouldCache(value, ttl)) {
        // Partial history belongs to readers already admitted to this slot.
        // Its delivery deadline is independent of the cache write budget.
        // The slot is removed on return so subsequent callers can retry.
        if (ownsPublication() && options.staleTtl)
          slot.completed = { value, freshUntil: Date.now() + ttl * 1000 }
        return false
      }
      if (!ownsPublication())
        return !!options.backoffValue?.(value)
      const now = Date.now()
      slot.completed = { value, freshUntil: now + ttl * 1000 }
      slot.expires = Math.min(now + WRITE_BUDGET_MS, slot.completed.freshUntil)
      return true
    },
  }
}

async function publishRefresh<T>(c: Context<MiddlewareKeyVariables>, options: ChangelogCacheOptions<T>, location: CacheLocation, stale: T | null, observed: number): Promise<T> {
  const { cache, key, kv, kvKey } = location
  const refresh = options.refresh!
  const slot: RefreshSlot = { expires: Date.now() + refresh.leaseMs }
  refreshes.set(key.url, slot)
  const readers = initialReads.get(key.url)
  if (readers)
    readers.slot = slot
  try {
    // Claim first, so concurrent rechecks cannot both become publishers.
    if (observed !== completedRefreshes) {
      slot.expires = Date.now() + RECHECK_BUDGET_MS
      const retry = await readBackoff(c, options, cache, key, kv, kvKey)
      const current = await recheckMain(c, location, options, retry)
      location.checkReleaseFailure?.()
      if (current) {
        slot.completed = current
        slot.expires = current.expires
        return current.value
      }
      slot.expires = Date.now() + refresh.leaseMs
    }
    const result = await loadChangelog(c, publicationOptions(options, key, slot), location, stale, slot)
    // Stale-on-error and concurrent recovery bypass storeChangelog. Give
    // existing waiters the completed response before removing their slot.
    if (!slot.completed && refreshes.get(key.url) === slot) {
      slot.expires = Date.now() + WRITE_BUDGET_MS
      slot.completed = { value: result, freshUntil: slot.expires }
    }
    return result
  }
  catch (error) {
    const failure = releaseFailure(error)
    if (failure && refreshes.get(key.url) === slot) {
      slot.completed = { failure }
      slot.expires = Date.now() + WRITE_BUDGET_MS
    }
    throw error
  }
  finally {
    if (refreshes.get(key.url) === slot) {
      if (slot.completed && 'value' in slot.completed)
        completedRefreshes++
      refreshes.delete(key.url)
    }
  }
}

async function readFreshBackoff<T>(c: Context<MiddlewareKeyVariables>, options: ChangelogCacheOptions<T>, location: CacheLocation) {
  if (!options.backoffValue && (options.strictExpiry || !options.staleTtl))
    return null
  const { cache, key, kv, kvKey } = location
  const retry = await readBackoff(c, options, cache, key, kv, kvKey)
  if (retry === null)
    return null
  return recheckMain(c, location, options, retry)
}

function usableBackoff<T>(location: CacheLocation, fallback: CachedEnvelope<T> | null) {
  if (!fallback || fallback.freshUntil <= Date.now())
    return null
  if (fallback.sourceGeneration !== undefined && location.deniedHistory?.has(fallback.sourceGeneration))
    return null
  return fallback
}

async function reconcileRefresh<T>(
  c: Context<MiddlewareKeyVariables>,
  options: ChangelogCacheOptions<T>,
  location: CacheLocation,
  staleFallback: T | null,
  state: {
    observed: number
    initialSlot: RefreshSlot | undefined
    overlapping: RefreshSlot | undefined
    readers: InitialReads | undefined
    fallback: CachedEnvelope<T> | null
  },
): Promise<T> {
  const { observed, initialSlot, overlapping, readers } = state
  const latest = readers?.slot
  const candidate = latest !== initialSlot ? latest : overlapping
  const captured = candidate?.completed && await availableOutcome(c, location, candidate)
  if (candidate && options.staleTtl && options.refresh) {
    const replacement = replacementRefresh(location.key.url, candidate, captured)
    if (replacement)
      return coordinatedLoad(c, options, location, staleFallback, observed, replacement)
  }
  const fallback = usableBackoff(location, state.fallback)
  return finishLookup(c, options, location, staleFallback, { observed, captured, overlapping, fallback })
}

async function finishLookup<T>(
  c: Context<MiddlewareKeyVariables>,
  options: ChangelogCacheOptions<T>,
  location: CacheLocation,
  staleFallback: T | null,
  state: {
    observed: number
    captured: RefreshSlot['completed']
    overlapping: RefreshSlot | undefined
    fallback: { value: T } | null
  },
): Promise<T> {
  const { observed, captured, overlapping, fallback } = state
  if (fallback !== null) {
    // Only the current release owner can decide whether stale history
    // is still permitted. Join it even if an earlier backoff was visible.
    if (options.staleTtl && options.refresh && activeRefresh(location.key.url))
      return coordinatedLoad(c, options, location, staleFallback, observed)
    if (captured && ('failure' in captured || options.staleTtl || options.backoffValue?.(captured.value as T) === false))
      return completedResult<T>(captured)
    return fallback.value
  }
  // A fallback published during these reads can already have been
  // superseded. Preserve the main-key recheck for that case.
  if (captured && (overlapping || 'failure' in captured || !options.backoffValue?.(captured.value as T)))
    return completedResult<T>(captured)
  if (options.refresh)
    return coordinatedLoad(c, options, location, staleFallback, observed)
  return loadChangelog(c, options, location, staleFallback)
}

function releaseReadGuard(readers?: InitialReads, overlapping?: RefreshSlot) {
  // A retry can replace the owner while a pre-rejection snapshot is
  // pending. Track invalidation independently, scoped to existing readers.
  const initialInvalidation = readers?.invalidation
  const overlappingFailure = overlapping?.completed && 'failure' in overlapping.completed ? overlapping.completed.failure : undefined
  return () => {
    const failure = readers?.invalidation
    if (failure && (failure !== initialInvalidation || failure === overlappingFailure))
      completedResult({ failure })
  }
}

function resolveEdgeHit<T>(key: Request, catalogKey: string | undefined, edge: CacheRead<T>, options: ChangelogCacheOptions<T>) {
  if (isInvalidated(key.url, edge))
    return null
  const hit = freshEdgeValue<T>(edge, options.strictExpiry)
  if (hit !== null && catalogKey && options.preferCurrent && isCachedEnvelope<T>(edge))
    return adoptCatalog(key, catalogKey, edge, options.preferCurrent) ?? hit
  return hit
}

async function sharedCacheKey(key: Request) {
  const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(new URL(key.url).pathname + new URL(key.url).search))
  return `changelog:digest:${Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, '0')).join('')}`
}

/** Coalesce misses within one request. Only completed values can cross Worker request boundaries. */
export async function cachedChangelog<T>(c: Context<MiddlewareKeyVariables>, options: ChangelogCacheOptions<T>): Promise<T> {
  const cache = new CacheHelper(c)
  const key = cache.buildRequest(options.path, options.params)
  let readers: InitialReads | undefined
  const run = async () => {
    // A publisher can finish and remove its slot during the initial cache
    // reads. Keep only the slot observed by this caller, never its promise.
    const overlapping = options.refresh ? activeRefresh(key.url) : undefined
    if (options.refresh)
      readers = admitReader(key.url)
    const initialSlot = readers?.slot
    const checkReleaseFailure = releaseReadGuard(readers, overlapping)
    const observed = completedRefreshes
    const version = promotionVersion(key)
    const catalogKey = options.preferCurrent ? await sharedCacheKey(key) : undefined
    const edge = await cache.matchJson<T | CachedEnvelope<T>>(key, { timeoutMs: 1000 })
    checkReleaseFailure()
    const hit = resolveEdgeHit(key, catalogKey, edge, options)
    if (hit !== null)
      return hit
    // Reuse the existing KV binding with a separate prefix. No plugin keys are read or changed.
    const kv = options.persistent ? c.env?.CHANNEL_SELF_STORE : undefined
    const kvKey = catalogKey ?? await sharedCacheKey(key)
    const location: CacheLocation = { cache, key, kv, kvKey, checkReleaseFailure }
    let staleFallback: T | null = null
    if (kv) {
      const shared = await readSharedCache<T>(c, { cache, key, kv, kvKey }, options.ttl, !!options.strictExpiry, version, options.preferCurrent)
      checkReleaseFailure()
      if (shared.hit !== null)
        return shared.hit
      if (!options.strictExpiry) {
        staleFallback = shared.stale
        location.stalePublishedAt = shared.envelope?.publishedAt
        location.staleGeneration = shared.envelope?.generation ?? shared.envelope?.freshUntil
      }
    }
    const fallback = await readFreshBackoff(c, options, location)
    checkReleaseFailure()
    if (fallback && !fallback.backoff)
      return fallback.value
    return reconcileRefresh(c, options, location, staleFallback, { observed, initialSlot, overlapping, readers, fallback })
  }
  let pending = pendingByRequest.get(c)
  if (!pending) {
    pending = new Map()
    pendingByRequest.set(c, pending)
  }
  const existing = pending.get(key.url)
  if (existing)
    return await existing as T
  const promise = run().catch(waitForRejection)
  pending.set(key.url, promise)
  try {
    return await promise
  }
  finally {
    if (readers && --readers.count === 0 && initialReads.get(key.url) === readers)
      initialReads.delete(key.url)
    pending.delete(key.url)
  }
}
