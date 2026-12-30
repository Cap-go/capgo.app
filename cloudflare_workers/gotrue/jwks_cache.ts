// Every API Worker instance fetches GoTrue's JWKS, and each fetch through the
// Durable Object and container can take seconds. This Worker is zoneless
// (service-binding only), where caches.default can silently no-op, so we keep
// a bounded in-isolate L1 cache keyed by Worker version with singleflight
// deduplication and retain caches.default as a sanitized L2 fallback.
// The keys change only with a deploy (secrets), and the 10-minute lifetime
// covers keys GoTrue loads only when its container restarts.
const JWKS_PATH = '/.well-known/jwks.json'
const JWKS_TTL_SECONDS = 600
const JWKS_TTL_MS = JWKS_TTL_SECONDS * 1000
const IN_FLIGHT_MAX_AGE_MS = 15_000
const JWKS_CACHE_CONTROL = `public, max-age=${JWKS_TTL_SECONDS}`
const DEFAULT_CONTENT_TYPE = 'application/json'
const JSON_CONTENT_TYPE = /^application\/(?:[\w.+-]+\+)?json(?:\s*;\s*charset=[\w-]+)?$/i
const MAX_ISOLATE_VERSIONS = 4
const NULL_BODY_STATUSES = new Set([101, 204, 205, 304])

interface CachedJwksEntry {
  body: string
  contentType: string
  expiresAt: number
}

interface InFlightEntry {
  promise: Promise<JwksLoadResult>
  expiresAt: number
  settled: boolean
}

type JwksLoadResult =
  | { cached: true, entry: CachedJwksEntry }
  | { cached: false, status: number, statusText: string, body: string, headers: [string, string][] }

const isolateCache = new Map<string, CachedJwksEntry>()
const inFlight = new Map<string, InFlightEntry>()

function defaultCache(): Cache | undefined {
  return (globalThis.caches as (CacheStorage & { default?: Cache }) | undefined)?.default
}

function sanitizedContentType(raw: string | null): string {
  const value = raw?.trim()
  return value && JSON_CONTENT_TYPE.test(value) ? value : DEFAULT_CONTENT_TYPE
}

function isValidJwksBody(body: string): boolean {
  if (!body)
    return false
  try {
    const parsed: unknown = JSON.parse(body)
    if (typeof parsed !== 'object' || parsed === null)
      return false
    const { keys } = parsed as { keys?: unknown }
    return Array.isArray(keys) && keys.length > 0
  }
  catch {
    return false
  }
}

function remainingTtlMs(headers: Headers): number {
  const rawAge = headers.get('age')
  if (!rawAge)
    return JWKS_TTL_MS
  const ageSeconds = Number.parseInt(rawAge, 10)
  if (!Number.isFinite(ageSeconds) || ageSeconds <= 0)
    return JWKS_TTL_MS
  return Math.max(0, JWKS_TTL_MS - ageSeconds * 1000)
}

function readIsolateCache(cacheKey: string, now: number): CachedJwksEntry | undefined {
  const entry = isolateCache.get(cacheKey)
  if (!entry)
    return undefined
  if (entry.expiresAt <= now) {
    isolateCache.delete(cacheKey)
    return undefined
  }
  if (isolateCache.size > 1) {
    isolateCache.delete(cacheKey)
    isolateCache.set(cacheKey, entry)
  }
  return entry
}

function writeIsolateCache(cacheKey: string, entry: CachedJwksEntry): void {
  if (isolateCache.has(cacheKey)) {
    isolateCache.delete(cacheKey)
  }
  else if (isolateCache.size >= MAX_ISOLATE_VERSIONS) {
    const oldest = isolateCache.keys().next().value
    if (oldest !== undefined)
      isolateCache.delete(oldest)
  }
  isolateCache.set(cacheKey, entry)
}

function buildCachedResponse(entry: Pick<CachedJwksEntry, 'body' | 'contentType'>): Response {
  return new Response(entry.body, {
    status: 200,
    headers: {
      'content-type': entry.contentType,
      'cache-control': JWKS_CACHE_CONTROL,
    },
  })
}

function buildUncachedResponse(result: Extract<JwksLoadResult, { cached: false }>): Response {
  return new Response(NULL_BODY_STATUSES.has(result.status) ? null : result.body, {
    status: result.status,
    statusText: result.statusText,
    headers: result.headers,
  })
}

async function loadJwks(
  cacheKey: string,
  key: Request,
  ctx: ExecutionContext,
  origin: () => Promise<Response>,
): Promise<JwksLoadResult> {
  const cache = defaultCache()
  const l2 = cache ? await cache.match(key).catch(() => undefined) : undefined
  if (l2 && l2.status === 200) {
    const body = await l2.text()
    if (isValidJwksBody(body)) {
      const contentType = sanitizedContentType(l2.headers.get('content-type'))
      const ttlMs = remainingTtlMs(l2.headers)
      const entry: CachedJwksEntry = { body, contentType, expiresAt: Date.now() + ttlMs }
      if (ttlMs > 0)
        writeIsolateCache(cacheKey, entry)
      return { cached: true, entry }
    }
  }

  const response = await origin()
  const body = await response.text()
  if (response.status === 200 && isValidJwksBody(body)) {
    const contentType = sanitizedContentType(response.headers.get('content-type'))
    const entry: CachedJwksEntry = { body, contentType, expiresAt: Date.now() + JWKS_TTL_MS }
    writeIsolateCache(cacheKey, entry)
    if (cache)
      ctx.waitUntil(cache.put(key, buildCachedResponse(entry)).catch(() => {}))
    return { cached: true, entry }
  }

  return {
    cached: false,
    status: response.status,
    statusText: response.statusText,
    body,
    headers: Array.from(response.headers.entries()),
  }
}

export function jwksCacheKey(request: Request, versionId: string | undefined): Request | null {
  if (!versionId || request.method !== 'GET' || new URL(request.url).pathname !== JWKS_PATH)
    return null
  return new Request(`https://gotrue.internal${JWKS_PATH}?version=${encodeURIComponent(versionId)}`)
}

function joinOrStartInFlight(
  cacheKey: string,
  key: Request,
  ctx: ExecutionContext,
  origin: () => Promise<Response>,
): { entry: InFlightEntry, isLeader: boolean } {
  const now = Date.now()
  const existing = inFlight.get(cacheKey)
  if (existing) {
    if (now < existing.expiresAt)
      return { entry: existing, isLeader: false }
    inFlight.delete(cacheKey)
  }

  const entry: InFlightEntry = {
    promise: loadJwks(cacheKey, key, ctx, origin).then(
      (result) => {
        entry.settled = true
        if (inFlight.get(cacheKey) === entry)
          inFlight.delete(cacheKey)
        return result
      },
      (error) => {
        entry.settled = true
        if (inFlight.get(cacheKey) === entry)
          inFlight.delete(cacheKey)
        throw error
      },
    ),
    expiresAt: now + IN_FLIGHT_MAX_AGE_MS,
    settled: false,
  }
  inFlight.set(cacheKey, entry)
  ctx.waitUntil(entry.promise.catch(() => {}))
  return { entry, isLeader: true }
}

export async function cachedJwks(key: Request, ctx: ExecutionContext, origin: () => Promise<Response>): Promise<Response> {
  const cacheKey = key.url
  const hit = readIsolateCache(cacheKey, Date.now())
  if (hit)
    return buildCachedResponse(hit)

  // Share only plain resolved data across concurrent callers (never Response or
  // ReadableStream objects) so workerd never raises cross-request I/O errors.
  const { entry, isLeader } = joinOrStartInFlight(cacheKey, key, ctx, origin)

  let result: JwksLoadResult
  try {
    result = await entry.promise
  }
  catch (error) {
    // Only recover when a follower awaited a leader whose context was cancelled
    // before settling; real origin errors set entry.settled and must not fan out.
    if (isLeader || entry.settled)
      throw error

    if (inFlight.get(cacheKey) === entry)
      inFlight.delete(cacheKey)

    const retryHit = readIsolateCache(cacheKey, Date.now())
    if (retryHit)
      return buildCachedResponse(retryHit)

    const retry = joinOrStartInFlight(cacheKey, key, ctx, origin)
    result = await retry.entry.promise
  }

  return result.cached ? buildCachedResponse(result.entry) : buildUncachedResponse(result)
}
