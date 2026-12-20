// Every API Worker instance fetches GoTrue's JWKS, and each fetch through the
// Durable Object and container can take seconds. The keys change only with a
// deploy (secrets), so the cache key carries the Worker version; the 10-minute
// lifetime covers keys GoTrue loads only when its container restarts.
const JWKS_PATH = '/.well-known/jwks.json'
const JWKS_CACHE_CONTROL = 'public, max-age=600'

export function jwksCacheKey(request: Request, versionId: string | undefined): Request | null {
  if (!versionId || request.method !== 'GET' || new URL(request.url).pathname !== JWKS_PATH)
    return null
  return new Request(`https://gotrue.internal${JWKS_PATH}?version=${encodeURIComponent(versionId)}`)
}

export async function cachedJwks(key: Request, ctx: ExecutionContext, origin: () => Promise<Response>): Promise<Response> {
  const cache = (caches as CacheStorage & { default: Cache }).default
  const cached = await cache.match(key).catch(() => undefined)
  if (cached)
    return cached
  const response = await origin()
  if (response.ok) {
    const copy = new Response(response.clone().body, response)
    copy.headers.set('cache-control', JWKS_CACHE_CONTROL)
    ctx.waitUntil(cache.put(key, copy).catch(() => {}))
  }
  return response
}
