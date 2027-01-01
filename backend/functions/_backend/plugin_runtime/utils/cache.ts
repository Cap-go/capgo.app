import type { Context } from 'hono'
import { getRuntimeKey } from 'hono/adapter'
import { cloudlog, cloudlogErr, serializeError } from './logging.ts'

import { servingCachePartition } from './servingPolicyAdmission.ts'

const CACHE_METHOD = 'GET'

/**
 * Alias hosts routed to `capgo_plugin-eu-prod` (and `capgo_files-prod` on the
 * `capgo.app` zone) share `plugin.eu.capgo.app` for Cache API keys:
 * - Cache API entries keyed on `api.capgo.app` never persist in Cloudflare
 *   (measured in production 2026-12-02; see cloudflare_workers/snippet/index.js).
 * - `snippetEdgeReplay.ts` replays edge-answered `/updates` and `/stats`
 *   events against `plugin.capgo.app`, while live snippet forwards and
 *   `pluginStatePrewarm.ts` use `plugin.eu.capgo.app` in the same placement colo.
 * - `api.capgo.com.cn` and `updater.capgo.com.cn` route to `capgo_plugin-eu-prod`
 *   under the `capgo.app` zone as well.
 * Regional hosts (`plugin.na.capgo.app`, ...), preprod/dev, localhost, and
 * self-hosted domains keep their own hostname unchanged.
 */
const CANONICAL_CACHE_HOSTS: Readonly<Record<string, string>> = {
  'api.capgo.app': 'plugin.eu.capgo.app',
  'plugin.capgo.app': 'plugin.eu.capgo.app',
  'api.capgo.com.cn': 'plugin.eu.capgo.app',
  'updater.capgo.com.cn': 'plugin.eu.capgo.app',
}

const PROD_PLUGIN_ENV_RE = /^capgo_plugin-([a-z]{2})-prod$/

function isLocalOrPreprodHostname(lower: string): boolean {
  return lower === 'localhost'
    || lower === '127.0.0.1'
    || lower === '::1'
    || lower.endsWith('.localhost')
    || lower.includes('.preprod.')
}

/**
 * Normalize known non-persisting or alias plugin hostnames (and custom domains
 * routed to a regional production plugin worker) onto their canonical Cache API
 * host so live requests and snippet replays share one cache namespace.
 */
export function canonicalCacheHostname(hostname: string, envName?: string): string {
  const lower = hostname.toLowerCase()
  const mapped = CANONICAL_CACHE_HOSTS[lower]
  if (mapped)
    return mapped
  if (envName && !isLocalOrPreprodHostname(lower)) {
    const match = PROD_PLUGIN_ENV_RE.exec(envName)
    if (match)
      return `plugin.${match[1]}.capgo.app`
  }
  return hostname
}

/** Hot-path Cache API reads must not block /updates P999 when CF Cache stalls. */
export const CACHE_MATCH_TIMEOUT_MS = 20
/** Cache puts also run under waitUntil and inflate Workers Wall Time charts. */
export const CACHE_PUT_TIMEOUT_MS = 20

type CacheLike = Cache & { default?: Cache, open?: (cacheName: string) => Promise<Cache> }

const TIMEOUT = Symbol('cache-timeout')

async function withTimeout<T>(promise: Promise<T>, timeoutMs: number): Promise<T | typeof TIMEOUT> {
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    return await Promise.race([
      promise,
      new Promise<typeof TIMEOUT>((resolve) => {
        timer = setTimeout(() => resolve(TIMEOUT), timeoutMs)
      }),
    ])
  }
  finally {
    if (timer !== undefined)
      clearTimeout(timer)
  }
}

async function resolveGlobalCache(): Promise<Cache | null> {
  if (typeof caches === 'undefined')
    return null

  const cacheStorage = caches as any as CacheLike
  // Cloudflare Workers uses caches.default
  if (getRuntimeKey() === 'workerd' && cacheStorage.default)
    return cacheStorage.default
  // Standard CacheStorage API requires opening a named cache
  if (typeof cacheStorage.open === 'function') {
    try {
      return await cacheStorage.open('capgo-cache')
    }
    catch {
      return null
    }
  }
  return null
}

export type CacheKeyParams = Record<string, string>

export interface CachePutOptions {
  timeoutMs?: number
  /**
   * Cloudflare `Cache-Tag` values. Cache API entries carrying a tag are
   * evicted in every data center by one zone purge-by-tag API call.
   */
  tags?: string[]
  /** Extra response headers stored with the entry (read back with matchResponse). */
  headers?: Record<string, string>
}

// Local workerd has no purge-by-tag API: remember tagged keys per isolate so
// the local purge route can emulate it with cache.delete.
const localTaggedKeys = new Map<string, Set<string>>()
/** Total (tag, key) entries kept; past it the index starts over (local only). */
const LOCAL_TAGGED_KEYS_MAX = 10_000
let localTaggedKeyCount = 0

function isLocalCacheEnv(context: Context) {
  const envName = (context.env as Record<string, unknown> | undefined)?.ENV_NAME
  return typeof envName === 'string' && envName.endsWith('-local')
}

function rememberLocalTaggedKey(tags: string[], url: string) {
  for (const tag of tags) {
    if (localTaggedKeys.get(tag)?.has(url))
      continue
    if (localTaggedKeyCount >= LOCAL_TAGGED_KEYS_MAX) {
      localTaggedKeys.clear()
      localTaggedKeyCount = 0
    }
    let urls = localTaggedKeys.get(tag)
    if (!urls) {
      urls = new Set()
      localTaggedKeys.set(tag, urls)
    }
    urls.add(url)
    localTaggedKeyCount++
  }
}

/** Local-only purge-by-tag emulation. Returns the number of deleted keys. */
export async function purgeLocalTaggedKeys(tags: string[]): Promise<number> {
  const cache = await resolveGlobalCache()
  if (!cache)
    return 0
  const urls: string[] = []
  for (const tag of tags) {
    const tagged = localTaggedKeys.get(tag.toLowerCase())
    if (!tagged)
      continue
    localTaggedKeys.delete(tag.toLowerCase())
    localTaggedKeyCount -= tagged.size
    urls.push(...tagged)
  }
  const results = await Promise.all(urls.map(url => cache.delete(new Request(url, { method: CACHE_METHOD }))))
  return results.filter(Boolean).length
}

export class CacheHelper {
  private cache: Cache | null = null
  private cachePromise: Promise<Cache | null> | null = null

  constructor(private context: Context) {}

  private async ensureCache(): Promise<Cache | null> {
    this.cachePromise ??= resolveGlobalCache()
    this.cache = await this.cachePromise
    return this.cache
  }

  get available() {
    return this.cache !== null
  }

  buildRequest(path: string, params: CacheKeyParams = {}) {
    const url = new URL(this.context.req.url)
    const rawEnvName = (this.context.env as Record<string, unknown> | undefined)?.ENV_NAME
    url.hostname = canonicalCacheHostname(url.hostname, typeof rawEnvName === 'string' ? rawEnvName : undefined)
    url.pathname = path
    url.search = ''
    const servingPartition = servingCachePartition(this.context)
    if (servingPartition)
      url.searchParams.set('serving_regions', servingPartition)
    Object.entries(params).forEach(([key, value]) => {
      url.searchParams.set(key, value)
    })
    return new Request(url.toString(), { method: CACHE_METHOD })
  }

  /**
   * Read JSON from Cache API. On timeout or error, fail open with null so hot
   * paths (app status, manifest rows) continue via DB/cold logic instead of
   * hanging the worker wall clock.
   * `timeoutMs` covers lookup, download and parsing. For multi-MB entries, pass
   * `bodyTimeoutMs`: `timeoutMs` then covers the lookup only, and a confirmed
   * hit gets its own time to download and parse.
   */
  async matchJson<T>(key: Request, options?: { timeoutMs?: number, bodyTimeoutMs?: number }): Promise<T | null> {
    const timeoutMs = options?.timeoutMs ?? CACHE_MATCH_TIMEOUT_MS
    if (options?.bodyTimeoutMs != null) {
      const response = await this.matchResponse(key, { timeoutMs })
      if (!response)
        return null
      const body = response.json<T>().catch((error: unknown) => {
        this.logCacheError('Error reading cached response', error)
        return null
      })
      const value = await withTimeout(body, options.bodyTimeoutMs)
      if (value !== TIMEOUT)
        return value
      cloudlog({ requestId: this.context.get('requestId'), message: 'cache_body_timeout', path: new URL(key.url).pathname, bodyTimeoutMs: options.bodyTimeoutMs })
      return null
    }
    const result = await withTimeout(this.matchJsonUnbound<T>(key), timeoutMs)
    if (result === TIMEOUT)
      return null
    return result
  }

  /** Raw cached response (headers and unread body), or null on miss, timeout or error. */
  async matchResponse(key: Request, options?: { timeoutMs?: number }): Promise<Response | null> {
    const timeoutMs = options?.timeoutMs ?? CACHE_MATCH_TIMEOUT_MS
    const lookup = this.matchResponseUnbound(key)
    const result = await withTimeout(lookup, timeoutMs)
    if (result === TIMEOUT) {
      // Release the body of a match that lands after the timeout.
      void lookup.then(response => response?.body?.cancel()).catch(() => undefined)
      return null
    }
    return result
  }

  /**
   * Like matchResponse, but tells a miss (null) from a lookup that failed or
   * timed out (undefined), for callers that must not overwrite what they could
   * not see.
   */
  async probeResponse(key: Request, timeoutMs: number): Promise<Response | null | undefined> {
    const lookup = this.lookupResponse(key)
    const result = await withTimeout(lookup, timeoutMs)
    if (result === TIMEOUT) {
      void lookup.then(response => response?.body?.cancel()).catch(() => undefined)
      return undefined
    }
    return result
  }

  /**
   * probeResponse without a timeout: settles only when cache.match does, for
   * callers that must account for the lookup until it really finishes.
   */
  lookupResponse(key: Request): Promise<Response | null | undefined> {
    return (async () => {
      const cache = await this.ensureCache()
      if (!cache)
        return undefined
      return (await cache.match(key)) ?? null
    })().catch((error: unknown) => {
      this.logCacheError('Error reading cached response', error)
      return undefined
    })
  }

  private async matchResponseUnbound(key: Request): Promise<Response | null> {
    try {
      const cache = await this.ensureCache()
      if (!cache)
        return null
      return (await cache.match(key)) ?? null
    }
    catch (error) {
      this.logCacheError('Error reading cached response', error)
      return null
    }
  }

  private async matchJsonUnbound<T>(key: Request): Promise<T | null> {
    try {
      const cache = await this.ensureCache()
      if (!cache)
        return null
      const cachedResponse = await cache.match(key)
      if (!cachedResponse)
        return null
      return await cachedResponse.json<T>()
    }
    catch (error) {
      this.logCacheError('Error reading cached response', error)
      return null
    }
  }

  /**
   * Write JSON to Cache API. Resolves true once cache.put accepted the entry
   * (Cloudflare does not confirm storage on put), false when there is no cache,
   * the write failed, or it exceeded `timeoutMs`: false is "not confirmed",
   * since a timed-out write is not cancelled and may still land.
   * Pass `timeoutMs` for best-effort waitUntil caches (device/MAU). Omit it for
   * rate-limit counters that must finish the write before treating it as recorded.
   */
  async putJson(key: Request, payload: unknown, ttlSeconds: number, options?: CachePutOptions): Promise<boolean> {
    if (options?.timeoutMs == null)
      return this.putJsonUnbound(key, payload, ttlSeconds, options?.tags, options?.headers)
    const result = await withTimeout(this.putJsonUnbound(key, payload, ttlSeconds, options.tags, options.headers), options.timeoutMs)
    return result !== TIMEOUT && result
  }

  /**
   * Write a pre-serialized JSON string to Cache API without re-running
   * JSON.stringify. Shares the same headers, tags, and timeout semantics as putJson.
   */
  async putSerializedJson(key: Request, serialized: string, ttlSeconds: number, options?: CachePutOptions): Promise<boolean> {
    if (options?.timeoutMs == null)
      return this.putSerializedJsonUnbound(key, serialized, ttlSeconds, options?.tags, options?.headers)
    const result = await withTimeout(this.putSerializedJsonUnbound(key, serialized, ttlSeconds, options.tags, options.headers), options.timeoutMs)
    return result !== TIMEOUT && result
  }

  private async putJsonUnbound(key: Request, payload: unknown, ttlSeconds: number, tags?: string[], extraHeaders?: Record<string, string>): Promise<boolean> {
    try {
      const cache = await this.ensureCache()
      if (!cache)
        return false
      return await this.putSerializedJsonWithCache(cache, key, JSON.stringify(payload), ttlSeconds, tags, extraHeaders)
    }
    catch (error) {
      this.logCacheError('Error writing cached response', error)
      return false
    }
  }

  private async putSerializedJsonUnbound(key: Request, serialized: string, ttlSeconds: number, tags?: string[], extraHeaders?: Record<string, string>): Promise<boolean> {
    try {
      const cache = await this.ensureCache()
      if (!cache)
        return false
      return await this.putSerializedJsonWithCache(cache, key, serialized, ttlSeconds, tags, extraHeaders)
    }
    catch (error) {
      this.logCacheError('Error writing cached response', error)
      return false
    }
  }

  private async putSerializedJsonWithCache(cache: Cache, key: Request, serialized: string, ttlSeconds: number, tags?: string[], extraHeaders?: Record<string, string>): Promise<boolean> {
    const headers = new Headers({
      ...extraHeaders,
      'Content-Type': 'application/json',
      'Cache-Control': this.buildCacheControl(ttlSeconds),
    })
    if (tags?.length) {
      headers.set('Cache-Tag', tags.join(','))
      if (isLocalCacheEnv(this.context))
        rememberLocalTaggedKey(tags.map(tag => tag.toLowerCase()), key.url)
    }
    const response = new Response(serialized, { headers })
    await cache.put(key, response.clone())
    return true
  }

  /**
   * Read a gzip Cache API payload as JSON. Same fail-open timeouts as
   * matchJson. Distinguishes a miss from a corrupt or timed-out entry so
   * callers can fall back to an older key only on a miss.
   * `bodyTimeoutMs` keeps the lookup on `timeoutMs` and gives a confirmed hit
   * its own time to download, gunzip and parse.
   */
  async matchGzipJson<T>(key: Request, options?: { timeoutMs?: number, bodyTimeoutMs?: number }): Promise<{ kind: 'hit', value: T } | { kind: 'miss' } | { kind: 'fail' }> {
    const timeoutMs = options?.timeoutMs ?? CACHE_MATCH_TIMEOUT_MS
    if (options?.bodyTimeoutMs != null) {
      const probed = await this.probeResponse(key, timeoutMs)
      if (probed === undefined)
        return { kind: 'fail' }
      if (probed === null)
        return { kind: 'miss' }
      const body = this.decodeGzipJson<T>(probed).catch((error: unknown) => {
        this.logCacheError('Error reading cached gzip response', error)
        return { kind: 'fail' } as const
      })
      const value = await withTimeout(body, options.bodyTimeoutMs)
      if (value !== TIMEOUT)
        return value
      cloudlog({ requestId: this.context.get('requestId'), message: 'cache_body_timeout', path: new URL(key.url).pathname, bodyTimeoutMs: options.bodyTimeoutMs })
      return { kind: 'fail' }
    }
    const result = await withTimeout(this.matchGzipJsonUnbound<T>(key), timeoutMs)
    if (result === TIMEOUT)
      return { kind: 'fail' }
    return result
  }

  /**
   * Write gzip JSON bytes to Cache API. Does not set Content-Encoding, so
   * Cache API match returns the stored gzip bytes unchanged.
   */
  async putGzipJson(key: Request, payload: unknown, ttlSeconds: number, options?: CachePutOptions): Promise<boolean> {
    if (options?.timeoutMs == null)
      return this.putGzipJsonUnbound(key, payload, ttlSeconds, options?.tags, options?.headers)
    const result = await withTimeout(this.putGzipJsonUnbound(key, payload, ttlSeconds, options.tags, options.headers), options.timeoutMs)
    return result !== TIMEOUT && result
  }

  private async matchGzipJsonUnbound<T>(key: Request): Promise<{ kind: 'hit', value: T } | { kind: 'miss' } | { kind: 'fail' }> {
    try {
      const cache = await this.ensureCache()
      if (!cache)
        return { kind: 'miss' }
      const cachedResponse = await cache.match(key)
      if (!cachedResponse)
        return { kind: 'miss' }
      return await this.decodeGzipJson<T>(cachedResponse)
    }
    catch (error) {
      this.logCacheError('Error reading cached gzip response', error)
      return { kind: 'fail' }
    }
  }

  private async decodeGzipJson<T>(cachedResponse: Response): Promise<{ kind: 'hit', value: T } | { kind: 'fail' }> {
    const bytes = new Uint8Array(await cachedResponse.arrayBuffer())
    if (bytes.length < 2 || bytes[0] !== 0x1F || bytes[1] !== 0x8B)
      return { kind: 'fail' }
    const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip') as unknown as TransformStream<Uint8Array, Uint8Array>)
    const json = await new Response(stream).text()
    return { kind: 'hit', value: JSON.parse(json) as T }
  }

  private async putGzipJsonUnbound(key: Request, payload: unknown, ttlSeconds: number, tags?: string[], extraHeaders?: Record<string, string>): Promise<boolean> {
    try {
      const cache = await this.ensureCache()
      if (!cache)
        return false
      const serialized = JSON.stringify(payload)
      const compressed = await gzipUtf8(serialized)
      const headers = new Headers({
        ...extraHeaders,
        'Content-Type': 'application/gzip',
        'Cache-Control': this.buildCacheControl(ttlSeconds),
      })
      if (tags?.length) {
        headers.set('Cache-Tag', tags.join(','))
        if (isLocalCacheEnv(this.context))
          rememberLocalTaggedKey(tags.map(tag => tag.toLowerCase()), key.url)
      }
      const response = new Response(compressed, { headers })
      await cache.put(key, response.clone())
      return true
    }
    catch (error) {
      this.logCacheError('Error writing cached gzip response', error)
      return false
    }
  }

  /** Resolves false when there is no cache or the delete failed (the error is logged). */
  async delete(key: Request): Promise<boolean> {
    const cache = await this.ensureCache()
    if (!cache)
      return false
    try {
      await cache.delete(key)
      return true
    }
    catch (error) {
      this.logCacheError('Error deleting cached response', error)
      return false
    }
  }

  private buildCacheControl(ttlSeconds: number) {
    const sanitized = Math.max(0, Math.floor(ttlSeconds))
    return `public, s-maxage=${sanitized}`
  }

  private logCacheError(message: string, error: unknown) {
    cloudlogErr({ requestId: this.context.get('requestId'), message, error: serializeError(error) })
  }
}

async function gzipUtf8(text: string): Promise<Uint8Array<ArrayBuffer>> {
  const input = new TextEncoder().encode(text)
  const stream = new Blob([input]).stream().pipeThrough(new CompressionStream('gzip') as unknown as TransformStream<Uint8Array, Uint8Array>)
  return new Uint8Array(await new Response(stream).arrayBuffer())
}
