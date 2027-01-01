import type { Context } from 'hono'
import { getRuntimeKey } from 'hono/adapter'
import { cloudlogErr, serializeError } from './logging.ts'

const CACHE_METHOD = 'GET'

/**
 * Known production API hosts whose Cache API entries do not persist in
 * Cloudflare (measured in production 2026-12-02; see
 * `cloudflare_workers/snippet/index.js` and
 * `backend/functions/_backend/plugin_runtime/utils/cache.ts`).
 * Rewriting them onto `plugin.eu.capgo.app` (on the same `capgo.app` zone)
 * gives `capgo_api-prod` working Cache API persistence across reads, writes,
 * and deletes while keeping preprod, localhost, and self-hosted domains
 * unchanged.
 */
const CANONICAL_API_CACHE_HOSTS: Readonly<Record<string, string>> = {
  'api.capgo.app': 'plugin.eu.capgo.app',
  'api.capgo.com.cn': 'plugin.eu.capgo.app',
}

/**
 * Normalize known non-persisting API hostnames onto the canonical Cache API
 * host on the `capgo.app` zone so reads, writes, and deletes share one
 * persisting namespace. Preprod, localhost, and custom/self-hosted hostnames
 * keep their own hostname unchanged.
 */
export function canonicalApiCacheHostname(hostname: string): string {
  return CANONICAL_API_CACHE_HOSTS[hostname.toLowerCase()] ?? hostname
}

/** Hot-path Cache API reads must not block /updates P999 when CF Cache stalls. */
export const CACHE_MATCH_TIMEOUT_MS = 20
/** Cache puts also run under waitUntil and inflate Workers Wall Time charts. */
export const CACHE_PUT_TIMEOUT_MS = 20
/** Doc feedback edge quota counters: fail closed on read, so match the write budget. */
export const CACHE_QUOTA_MATCH_TIMEOUT_MS = 500

type CacheLike = Cache & { default?: Cache, open?: (cacheName: string) => Promise<Cache> }

const TIMEOUT = Symbol('cache-timeout')

/** Returned by {@link CacheHelper.matchJsonForQuota} when the cache cannot be read in time. */
export const CACHE_QUOTA_READ_UNAVAILABLE = Symbol('cache-quota-read-unavailable')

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

export async function withCacheDeadline<T>(promise: Promise<T>, timeoutMs: number): Promise<T> {
  const result = await withTimeout(promise, timeoutMs)
  if (result === TIMEOUT)
    throw new Error('Cache operation timed out')
  return result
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

export class CacheHelper {
  private cache: Cache | null = null
  private cachePromise: Promise<Cache | null> | null = null

  constructor(private context: Context) {}

  private async ensureCache(): Promise<Cache | null> {
    this.cachePromise ??= resolveGlobalCache()
    this.cache = await this.cachePromise
    return this.cache
  }

  /**
   * True only after `ensureCache()` has resolved (for example after an awaited
   * `matchJson`/`putJson`/`delete`). Do not check this synchronously right
   * after `new CacheHelper(c)` — it is always `false` before `ensureCache()`.
   */
  get available() {
    return this.cache !== null
  }

  buildRequest(path: string, params: CacheKeyParams = {}) {
    const url = new URL(this.context.req.url)
    url.hostname = canonicalApiCacheHostname(url.hostname)
    url.pathname = path
    url.search = ''
    Object.entries(params).forEach(([key, value]) => {
      url.searchParams.set(key, value)
    })
    return new Request(url.toString(), { method: CACHE_METHOD })
  }

  /**
   * Read JSON from Cache API. On timeout or error, fail open with null so hot
   * paths (app status, manifest rows) continue via DB/cold logic instead of
   * hanging the worker wall clock.
   */
  async matchJson<T>(key: Request, options?: { timeoutMs?: number }): Promise<T | null> {
    const timeoutMs = options?.timeoutMs ?? CACHE_MATCH_TIMEOUT_MS
    const result = await withTimeout(this.matchJsonUnbound<T>(key), timeoutMs)
    if (result === TIMEOUT)
      return null
    return result
  }

  /**
   * Quota counters: distinguish a miss from timeout / error / missing Cache API.
   * Callers should fail closed (treat as over limit) when unavailable.
   */
  async matchJsonForQuota<T>(key: Request, options?: { timeoutMs?: number }): Promise<T | null | typeof CACHE_QUOTA_READ_UNAVAILABLE> {
    const timeoutMs = options?.timeoutMs ?? CACHE_QUOTA_MATCH_TIMEOUT_MS
    try {
      // Read here (not through matchJsonUnbound, which fails open), so a missing cache or a thrown
      // match() or json() is reported as unavailable instead of a miss. A genuine miss stays null.
      const read = (async (): Promise<T | null | typeof CACHE_QUOTA_READ_UNAVAILABLE> => {
        const cache = await this.ensureCache()
        if (!cache)
          return CACHE_QUOTA_READ_UNAVAILABLE
        const cachedResponse = await cache.match(key)
        return cachedResponse ? await cachedResponse.json<T>() : null
      })()
      // A read that rejects after the timeout already won must not become an unhandled rejection.
      read.catch(() => {})
      const result = await withTimeout(read, timeoutMs)
      if (result === TIMEOUT)
        return CACHE_QUOTA_READ_UNAVAILABLE
      return result
    }
    catch (error) {
      this.logCacheError('Error reading quota cache', error)
      return CACHE_QUOTA_READ_UNAVAILABLE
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
   * Write JSON to Cache API.
   * Pass `timeoutMs` for best-effort waitUntil caches (device/MAU). Omit it for
   * rate-limit counters that must finish the write before treating it as recorded.
   */
  async putJson(key: Request, payload: unknown, ttlSeconds: number, options?: { timeoutMs?: number }): Promise<boolean> {
    if (options?.timeoutMs == null)
      return this.putJsonUnbound(key, payload, ttlSeconds)
    const result = await withTimeout(this.putJsonUnbound(key, payload, ttlSeconds), options.timeoutMs)
    return result !== TIMEOUT && result === true
  }

  private async putJsonUnbound(key: Request, payload: unknown, ttlSeconds: number): Promise<boolean> {
    try {
      const cache = await this.ensureCache()
      if (!cache)
        return false
      const headers = new Headers({
        'Content-Type': 'application/json',
        'Cache-Control': this.buildCacheControl(ttlSeconds),
      })
      const response = new Response(JSON.stringify(payload), { headers })
      await cache.put(key, response.clone())
      return true
    }
    catch (error) {
      this.logCacheError('Error writing cached response', error)
      return false
    }
  }

  async delete(key: Request) {
    const cache = await this.ensureCache()
    if (!cache)
      return
    try {
      await cache.delete(key)
    }
    catch (error) {
      this.logCacheError('Error deleting cached response', error)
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
