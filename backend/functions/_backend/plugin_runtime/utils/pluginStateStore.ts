import type { KVNamespace, R2Bucket, R2ObjectBody } from '@cloudflare/workers-types'
import type { Context } from 'hono'
import type { PluginStatePointer } from './pluginStateFormat.ts'
import { CacheHelper } from './cache.ts'
import { pluginStateImmutableKey } from './pluginStateFormat.ts'
import { PluginStateMiss } from './pluginStateRegistry.ts'
import { parsePluginStatePointer } from './pluginStateValidation.ts'
import { backgroundTask, getEnv } from './utils.ts'

export const R2_POINTER_TIMEOUT_MS = 50
export const NON_EU_R2_POINTER_TIMEOUT_MS = 300
const NON_EU_PLUGIN_ENV_RE = /^capgo_plugin-(?:na|sa|oc|as|hk|jp|af|me)-/

/**
 * EU/API/local/preprod keep the tight 50 ms R2 pointer budget; non-EU regional
 * plugin workers cross the ocean to WEUR R2 on cache misses, so give them 300 ms.
 */
export function r2PointerTimeoutMs(c?: Context): number {
  if (isNearWorker(c))
    return LATE_READ_TIMEOUT_MS
  const contextEnvName = (c?.env as { ENV_NAME?: unknown } | undefined)?.ENV_NAME
  const envName = typeof contextEnvName === 'string' ? contextEnvName : (c ? getEnv(c, 'ENV_NAME') : '')
  return NON_EU_PLUGIN_ENV_RE.test(envName) ? NON_EU_R2_POINTER_TIMEOUT_MS : R2_POINTER_TIMEOUT_MS
}
export const KV_VALUE_TIMEOUT_MS = 50
/** Front worker that races the EU worker (cloudflare_workers/plugin/near.ts). */
export const PLUGIN_NEAR_ENV_NAME = 'capgo_plugin-near-prod'

/**
 * The near worker never makes a device wait for these reads (the EU worker is
 * already answering), so it lets them finish: one cold request then fills
 * every document it needs instead of stopping at the first one.
 */
function isNearWorker(c?: Context): boolean {
  return (c?.env as { ENV_NAME?: unknown } | undefined)?.ENV_NAME === PLUGIN_NEAR_ENV_NAME
}
/** Background budget of each provider read that missed its request deadline. */
export const LATE_READ_TIMEOUT_MS = 2000
/**
 * Cloudflare Cache API layer in front of R2 pointer GETs.
 * Every cached pointer carries the caller's purge tags (e.g.
 * `capgo-plugin-state-<appId>`) so publications evict it globally in every
 * colo; the 24h TTL is only a backstop for a lost purge, matching documents.
 */
export const POINTER_CACHE_PATH = '/.plugin-state-pointer-v1'
export const POINTER_CACHE_TTL_SECONDS = 24 * 60 * 60
/** Tight local lookup budget so a cold Cache API miss never adds meaningful latency before R2. */
export const POINTER_CACHE_MATCH_TIMEOUT_MS = 15

export interface PointerReadInfo {
  source: 'cache' | 'r2'
  pointer: PluginStatePointer | null
}

export interface RegionalCacheHit {
  hit: true
  value: unknown
  ttlCapSeconds?: number
}

export type RegionalCacheResult = RegionalCacheHit | { hit: false }

export interface ReadPublishedPluginStateOptions {
  /**
   * Cache-Tag values that invalidate this pointer on publish (e.g.
   * `[pluginStateAppCacheTag(appId)]`). Pointer Cache API lookup only runs
   * when non-empty tags are provided so untagged entries are never cached.
   */
  cacheTags?: readonly string[]
  /** Receives the resolved pointer and its source (including for late background reads). */
  onPointer?: (info: PointerReadInfo) => void
  /** Optional regional fallback checked after pointer validation and before reading KV. */
  readRegionalCache?: (pointer: PluginStatePointer) => Promise<RegionalCacheResult>
}

export interface PluginStatePublication {
  value: unknown
  revision: string | null
}

/**
 * Receives the read that missed the request deadline. The request falls back
 * either way; the caller may finish this read in the background to refill its
 * cache. Request metrics are frozen at the deadline and never include it.
 * `sampledSince` is the read's start time for timing-sampled requests, else null.
 */
export type LatePluginStateRead = (publication: Promise<PluginStatePublication>, sampledSince: number | null) => void

type R2PointerFailure = 'none' | 'headers_timeout' | 'body_timeout' | 'headers_error' | 'body_error' | 'invalid_pointer'
type R2PointerPhase = { kind: 'headers' } | { kind: 'body' | 'validation', startedAt: number, headersMs: number }

const pointerFailureByPhase = {
  headers: 'headers_error',
  body: 'body_error',
  validation: 'invalid_pointer',
} satisfies Record<R2PointerPhase['kind'], R2PointerFailure>

interface PluginStateReadMetrics {
  r2_pointer_reads: number
  r2_pointer_cache_hits: number
  r2_pointer_ms: number
  r2_pointer_timeouts: number
  r2_pointer_headers_ms: number
  r2_pointer_body_ms: number
  r2_pointer_headers_timeouts: number
  r2_pointer_body_timeouts: number
  r2_pointer_first_failure: R2PointerFailure
  kv_value_reads: number
  kv_value_ms: number
  kv_value_timeouts: number
}

const readMetrics = new WeakMap<Request, PluginStateReadMetrics>()

function lateDeadline<T>(read: Promise<T>, what: string, onTimeout?: () => void): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  return Promise.race([
    read,
    new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => {
        onTimeout?.()
        reject(new PluginStateMiss(`${what} timed out in the background`))
      }, LATE_READ_TIMEOUT_MS)
    }),
  ]).finally(() => clearTimeout(timer))
}

/** Allocate provider counters only for requests selected by the timing sample. */
export function startPluginStateReadMetrics(c: Context): PluginStateReadMetrics {
  const metrics: PluginStateReadMetrics = {
    r2_pointer_reads: 0,
    r2_pointer_cache_hits: 0,
    r2_pointer_ms: 0,
    r2_pointer_timeouts: 0,
    r2_pointer_headers_ms: 0,
    r2_pointer_body_ms: 0,
    r2_pointer_headers_timeouts: 0,
    r2_pointer_body_timeouts: 0,
    r2_pointer_first_failure: 'none',
    kv_value_reads: 0,
    kv_value_ms: 0,
    kv_value_timeouts: 0,
  }
  readMetrics.set(c.req.raw, metrics)
  return metrics
}

/**
 * Scope the pointer cache key by both logical key and purge tags so a globally
 * keyed manifest (`ps1:m:<versionId>`) requested under one app's tag can never
 * share or poison another app's cached pointer entry.
 */
export function buildPointerCacheRequest(helper: CacheHelper, logicalKey: string, tags: readonly string[]): Request {
  return helper.buildRequest(POINTER_CACHE_PATH, { key: logicalKey, scope: tags.join(',') })
}

function parseCachedPointerEnvelope(value: unknown): { hit: true, pointer: PluginStatePointer | null } | { hit: false } {
  if (!value || typeof value !== 'object' || !Object.hasOwn(value, 'p'))
    return { hit: false }
  const raw = (value as { p: unknown }).p
  if (raw === null)
    return { hit: true, pointer: null }
  try {
    return { hit: true, pointer: parsePluginStatePointer(raw) }
  }
  catch {
    return { hit: false }
  }
}

export async function matchCachedPointer(
  helper: CacheHelper,
  logicalKey: string,
  tags: readonly string[],
): Promise<{ hit: true, pointer: PluginStatePointer | null } | { hit: false }> {
  const cached = await helper.matchJson<unknown>(buildPointerCacheRequest(helper, logicalKey, tags), {
    timeoutMs: POINTER_CACHE_MATCH_TIMEOUT_MS,
  })
  return parseCachedPointerEnvelope(cached)
}

export function putCachedPointer(
  helper: CacheHelper,
  logicalKey: string,
  tags: readonly string[],
  pointer: PluginStatePointer | null,
): Promise<boolean> {
  return helper.putJson(
    buildPointerCacheRequest(helper, logicalKey, tags),
    { p: pointer },
    POINTER_CACHE_TTL_SECONDS,
    { tags: [...tags] },
  )
}

export function deleteCachedPointer(
  helper: CacheHelper,
  logicalKey: string,
  tags: readonly string[],
): Promise<boolean> {
  return helper.delete(buildPointerCacheRequest(helper, logicalKey, tags))
}

/**
 * Bound pointer headers and body decoding. Without `onLate` a late object is
 * discarded; with it the pointer keeps loading under the background budget.
 */
async function readPointer(
  pointers: R2Bucket,
  logicalKey: string,
  metrics: PluginStateReadMetrics | undefined,
  onLate?: (pointer: Promise<PluginStatePointer | null>) => void,
  timeoutMs = R2_POINTER_TIMEOUT_MS,
): Promise<PluginStatePointer | null> {
  let timer: ReturnType<typeof setTimeout> | undefined
  let timedOut = false
  let keepLate = false
  let current: R2ObjectBody | null = null
  const startedAt = metrics ? performance.now() : 0
  const observation: { phase: R2PointerPhase, failure: R2PointerFailure, finished: boolean } | undefined = metrics
    ? { phase: { kind: 'headers' }, failure: 'none', finished: false }
    : undefined
  if (metrics)
    metrics.r2_pointer_reads++
  const discard = (object: R2ObjectBody | null) => { void object?.body?.cancel().catch(() => undefined) }
  const read = pointers.get(logicalKey).then(async (object) => {
    current = object
    if (timedOut && !keepLate) {
      discard(object)
      return null
    }
    if (!object)
      return null
    if (observation && !observation.finished) {
      const bodyStartedAt = performance.now()
      observation.phase = { kind: 'body', headersMs: bodyStartedAt - startedAt, startedAt: bodyStartedAt }
    }
    const pointer = await object.json<unknown>()
    if (observation?.phase.kind === 'body' && !observation.finished)
      observation.phase = { ...observation.phase, kind: 'validation' }
    return parsePluginStatePointer(pointer)
  })
  try {
    return await Promise.race([
      read,
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => {
          timedOut = true
          if (metrics) {
            metrics.r2_pointer_timeouts++
            if (observation?.phase.kind === 'headers') {
              metrics.r2_pointer_headers_timeouts++
              observation.failure = 'headers_timeout'
            }
            else if (observation) {
              metrics.r2_pointer_body_timeouts++
              observation.failure = 'body_timeout'
            }
          }
          if (onLate) {
            keepLate = true
            onLate(lateDeadline(read, 'publication index', () => {
              // Past the background budget too: an object whose headers arrive later is discarded.
              keepLate = false
              discard(current)
            }))
          }
          else {
            discard(current)
          }
          reject(new PluginStateMiss('publication index timed out'))
        }, timeoutMs)
      }),
    ])
  }
  catch (error) {
    if (observation?.failure === 'none')
      observation.failure = pointerFailureByPhase[observation.phase.kind]
    throw error
  }
  finally {
    // Freeze this operation before late headers or a late body can finish.
    if (observation)
      observation.finished = true
    clearTimeout(timer)
    if (metrics && observation) {
      const phase = observation.phase
      const endedAt = performance.now()
      metrics.r2_pointer_ms += endedAt - startedAt
      if (phase.kind === 'headers') {
        metrics.r2_pointer_headers_ms += endedAt - startedAt
      }
      else {
        metrics.r2_pointer_headers_ms += phase.headersMs
        // Body time includes JSON decoding and pointer validation.
        metrics.r2_pointer_body_ms += endedAt - phase.startedAt
      }
      if (metrics.r2_pointer_first_failure === 'none')
        metrics.r2_pointer_first_failure = observation.failure
    }
  }
}

/** Validate a pointer and name the immutable KV value it publishes (null: nothing to read). */
async function publishedKvKey(logicalKey: string, pointer: PluginStatePointer): Promise<string | null> {
  if (pointer.kvKey === null)
    return null
  if (pointer.kvKey !== await pluginStateImmutableKey(logicalKey, pointer.generation))
    throw new PluginStateMiss('publication pointer identity mismatch')
  return pointer.kvKey
}

function getValue(store: KVNamespace, kvKey: string) {
  return store.get<unknown>(kvKey, { type: 'json', cacheTtl: 30 })
}

function publishedValue(value: unknown, revision: string): PluginStatePublication {
  if (value === null)
    throw new PluginStateMiss('published value not propagated')
  return { value, revision }
}

/** The publication of a late pointer, read entirely under the background budget. */
async function latePublication(
  store: KVNamespace,
  logicalKey: string,
  read: Promise<PluginStatePointer | null>,
  onPointer?: (info: PointerReadInfo) => void,
): Promise<PluginStatePublication> {
  const pointer = await read
  onPointer?.({ source: 'r2', pointer })
  if (!pointer)
    return { value: null, revision: null }
  const kvKey = await publishedKvKey(logicalKey, pointer)
  if (kvKey === null)
    return { value: null, revision: pointer.generation }
  return publishedValue(await lateDeadline(getValue(store, kvKey), 'published value'), pointer.generation)
}

/**
 * Generation the R2 pointer publishes now (null: none). Background only: it
 * re-checks a stored cache fill against a publication it may have raced, with
 * the late-read budget, and frees a pointer body that arrives after it.
 */
export async function readPublishedGeneration(c: Context, logicalKey: string): Promise<string | null> {
  const pointers = (c.env as { PLUGIN_STATE_POINTERS?: R2Bucket } | undefined)?.PLUGIN_STATE_POINTERS
  if (!pointers)
    throw new PluginStateMiss('publication index unavailable')
  let abandoned = false
  let current: R2ObjectBody | null = null
  const discard = (object: R2ObjectBody | null) => { void object?.body?.cancel().catch(() => undefined) }
  const read = pointers.get(logicalKey).then(async (object) => {
    if (abandoned) {
      discard(object)
      return null
    }
    if (!object)
      return null
    current = object
    return parsePluginStatePointer(await object.json<unknown>()).generation
  })
  return lateDeadline(read, 'publication check', () => {
    abandoned = true
    // The cast keeps TypeScript from narrowing the callback-assigned object to null.
    discard(current as R2ObjectBody | null)
  })
}

/**
 * Strongly consistent publication index; only immutable values live in KV.
 * When `options.cacheTags` is provided, reads check the tag-invalidated
 * Cloudflare Cache API pointer entry first (0 R2 GETs on hit) and fall back to
 * R2 on miss. `onLate` receives a read that missed its request deadline.
 */
export async function readPublishedPluginState(
  c: Context,
  store: KVNamespace,
  logicalKey: string,
  onLate?: LatePluginStateRead,
  options?: ReadPublishedPluginStateOptions,
): Promise<PluginStatePublication> {
  const pointers = (c.env as { PLUGIN_STATE_POINTERS?: R2Bucket } | undefined)?.PLUGIN_STATE_POINTERS
  if (!pointers)
    throw new PluginStateMiss('publication index unavailable')
  const metrics = readMetrics.get(c.req.raw)
  const sampledSince = metrics ? performance.now() : null
  const cacheTags = options?.cacheTags?.length ? options.cacheTags : undefined
  const helper = cacheTags ? new CacheHelper(c) : null
  const pointerTimeoutMs = r2PointerTimeoutMs(c)
  let pointer: PluginStatePointer | null
  let fromCache = false
  if (helper && cacheTags) {
    const cached = await matchCachedPointer(helper, logicalKey, cacheTags)
    if (cached.hit) {
      fromCache = true
      pointer = cached.pointer
      if (metrics)
        metrics.r2_pointer_cache_hits++
      options?.onPointer?.({ source: 'cache', pointer })
    }
    else {
      pointer = await readPointer(
        pointers,
        logicalKey,
        metrics,
        onLate && (read => onLate(latePublication(store, logicalKey, read, options?.onPointer), sampledSince)),
        pointerTimeoutMs,
      )
      options?.onPointer?.({ source: 'r2', pointer })
    }
  }
  else {
    pointer = await readPointer(
      pointers,
      logicalKey,
      metrics,
      onLate && (read => onLate(latePublication(store, logicalKey, read, options?.onPointer), sampledSince)),
      pointerTimeoutMs,
    )
    options?.onPointer?.({ source: 'r2', pointer })
  }
  if (!pointer)
    return { value: null, revision: null }
  let kvKey: string | null
  try {
    kvKey = await publishedKvKey(logicalKey, pointer)
  }
  catch (error) {
    if (fromCache && helper && cacheTags)
      void backgroundTask(c, deleteCachedPointer(helper, logicalKey, cacheTags))
    if (metrics?.r2_pointer_first_failure === 'none')
      metrics.r2_pointer_first_failure = 'invalid_pointer'
    throw error
  }
  if (kvKey === null)
    return { value: null, revision: pointer.generation }
  if (options?.readRegionalCache) {
    const regional = await options.readRegionalCache(pointer).catch((): RegionalCacheResult => ({ hit: false }))
    if (regional.hit)
      return { value: regional.value, revision: pointer.generation }
  }
  const startedAt = metrics ? performance.now() : 0
  if (metrics)
    metrics.kv_value_reads++
  let value: unknown
  let timer: ReturnType<typeof setTimeout> | undefined
  const read = getValue(store, kvKey)
  const evictStalePointerIfMissing = (resolved: unknown) => {
    if (resolved === null && fromCache && helper && cacheTags)
      void backgroundTask(c, deleteCachedPointer(helper, logicalKey, cacheTags))
    return publishedValue(resolved, pointer.generation)
  }
  try {
    value = await Promise.race([
      read,
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => {
          if (metrics)
            metrics.kv_value_timeouts++
          onLate?.(lateDeadline(read, 'published value').then(evictStalePointerIfMissing), sampledSince)
          reject(new PluginStateMiss('published value timed out'))
        }, isNearWorker(c) ? LATE_READ_TIMEOUT_MS : KV_VALUE_TIMEOUT_MS)
      }),
    ])
  }
  finally {
    clearTimeout(timer)
    if (metrics)
      metrics.kv_value_ms += performance.now() - startedAt
  }
  return evictStalePointerIfMissing(value)
}
