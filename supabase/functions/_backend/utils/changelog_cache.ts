import type { Context } from 'hono'
import type { MiddlewareKeyVariables } from './hono.ts'
import { CacheHelper } from './cache.ts'
import { cloudlog, cloudlogErr, serializeError } from './logging.ts'

const pending = new Map<string, Promise<unknown>>()
const STALE_ERROR_EDGE_TTL_SECONDS = 60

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

async function readSharedCache<T>(
  c: Context<MiddlewareKeyVariables>,
  kv: ChangelogKv,
  kvKey: string,
  cache: CacheHelper,
  key: Request,
  ttlOption: number | ((value: T) => number),
): Promise<{ hit: T | null, stale: T | null }> {
  try {
    const shared = await kv.get<T | CachedEnvelope<T>>(kvKey, 'json')
    if (shared === null)
      return { hit: null, stale: null }
    if (isCachedEnvelope<T>(shared)) {
      const remainingMs = shared.freshUntil - Date.now()
      if (remainingMs > 0) {
        await cache.putJson(key, shared.value, Math.max(1, Math.ceil(remainingMs / 1000)), { timeoutMs: 1000 })
        return { hit: shared.value, stale: null }
      }
      return { hit: null, stale: shared.value }
    }
    const ttl = typeof ttlOption === 'function' ? ttlOption(shared) : ttlOption
    await cache.putJson(key, shared, ttl, { timeoutMs: 1000 })
    return { hit: shared, stale: null }
  }
  catch (error) {
    cloudlogErr({ requestId: c.get('requestId'), message: 'Changelog shared cache read failed', error: serializeError(error) })
    return { hit: null, stale: null }
  }
}

async function writeSharedCache<T>(
  c: Context<MiddlewareKeyVariables>,
  kv: ChangelogKv,
  kvKey: string,
  value: T,
  ttl: number,
  staleTtl?: number,
) {
  try {
    const useStaleEnvelope = typeof staleTtl === 'number' && staleTtl >= ttl
    const kvPayload = useStaleEnvelope
      ? { __changelogCacheV: 1, freshUntil: Date.now() + ttl * 1000, value } satisfies CachedEnvelope<T>
      : value
    const kvTtl = useStaleEnvelope ? staleTtl : ttl
    await kv.put(kvKey, JSON.stringify(kvPayload), { expirationTtl: kvTtl })
  }
  catch (error) {
    cloudlogErr({ requestId: c.get('requestId'), message: 'Changelog shared cache write failed', error: serializeError(error) })
  }
}

/** Share concurrent misses in an isolate; paid summaries also survive eviction and colo changes. */
export async function cachedChangelog<T>(c: Context<MiddlewareKeyVariables>, options: {
  path: string
  params: Record<string, string>
  ttl: number | ((value: T) => number)
  /** Set the KV lifetime. Equal to ttl preserves the original edge expiry across locations. */
  staleTtl?: number
  persistent?: boolean
  /** Skip both cache writes for results obtained from a failed upstream request. */
  shouldCache?: (value: T) => boolean
  /** Decide whether an error thrown by `load` may fall back to a stale KV entry. */
  shouldUseStaleOnError?: (error: unknown) => boolean
  load: () => Promise<T>
}): Promise<T> {
  const cache = new CacheHelper(c)
  const key = cache.buildRequest(options.path, options.params)
  const run = async () => {
    const hit = await cache.matchJson<T>(key, { timeoutMs: 1000 })
    if (hit !== null)
      return hit
    // Reuse the existing KV binding with a separate prefix. No plugin keys are read or changed.
    const kv = options.persistent ? c.env?.CHANNEL_SELF_STORE : undefined
    const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(new URL(key.url).pathname + new URL(key.url).search))
    const kvKey = `changelog:digest:${Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, '0')).join('')}`
    let staleFallback: T | null = null
    if (kv) {
      const shared = await readSharedCache<T>(c, kv, kvKey, cache, key, options.ttl)
      if (shared.hit !== null)
        return shared.hit
      staleFallback = shared.stale
    }
    let value: T
    try {
      value = await options.load()
    }
    catch (error) {
      if (staleFallback !== null && (!options.shouldUseStaleOnError || options.shouldUseStaleOnError(error))) {
        cloudlog({
          requestId: c.get('requestId'),
          message: 'Serving stale changelog cache after upstream failure',
          path: options.path,
          error: serializeError(error),
        })
        await cache.putJson(key, staleFallback, STALE_ERROR_EDGE_TTL_SECONDS, { timeoutMs: 1000 })
        return staleFallback
      }
      throw error
    }
    if (options.shouldCache && !options.shouldCache(value))
      return value
    const ttl = typeof options.ttl === 'function' ? options.ttl(value) : options.ttl
    if (kv)
      await writeSharedCache(c, kv, kvKey, value, ttl, options.staleTtl)
    await cache.putJson(key, value, ttl, { timeoutMs: 1000 })
    return value
  }
  // The key determines T at each call site. Only pending work is retained in memory.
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
