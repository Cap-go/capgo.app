import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cachedJwks, jwksCacheKey } from '../cloudflare_workers/gotrue/jwks_cache.ts'

const JWKS_URL = 'https://gotrue/.well-known/jwks.json'
const JWKS_BODY = JSON.stringify({ keys: [{ kid: 'k1', kty: 'EC' }] })

function memoryCache() {
  const entries = new Map<string, Response>()
  return {
    entries,
    match: vi.fn(async (key: Request) => entries.get(key.url)?.clone()),
    put: vi.fn(async (key: Request, response: Response) => {
      entries.set(key.url, response)
    }),
  }
}

function executionContext() {
  const pending: Promise<unknown>[] = []
  return {
    pending,
    ctx: { waitUntil: (promise: Promise<unknown>) => pending.push(promise), passThroughOnException: () => {} } as unknown as ExecutionContext,
  }
}

let cache: ReturnType<typeof memoryCache>

beforeEach(() => {
  cache = memoryCache()
  vi.stubGlobal('caches', { default: cache })
})

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('jwksCacheKey', () => {
  it('keys a GET of the JWKS by the Worker version', () => {
    expect(jwksCacheKey(new Request(JWKS_URL), 'v1')?.url).toBe('https://gotrue.internal/.well-known/jwks.json?version=v1')
    expect(jwksCacheKey(new Request(JWKS_URL), 'v2')?.url).not.toBe(jwksCacheKey(new Request(JWKS_URL), 'v1')?.url)
  })

  it('skips other paths, other methods and a missing version', () => {
    expect(jwksCacheKey(new Request('https://gotrue/user'), 'v1')).toBeNull()
    expect(jwksCacheKey(new Request(JWKS_URL, { method: 'POST' }), 'v1')).toBeNull()
    expect(jwksCacheKey(new Request(JWKS_URL), undefined)).toBeNull()
  })
})

describe('cachedJwks', () => {
  it('fetches once, stores the 200 for 10 minutes, then answers from the cache', async () => {
    const key = jwksCacheKey(new Request(JWKS_URL), 'v1')!
    const origin = vi.fn(async () => new Response(JWKS_BODY, { headers: { 'content-type': 'application/json' } }))
    const first = executionContext()

    const miss = await cachedJwks(key, first.ctx, origin)
    await Promise.all(first.pending)
    expect(await miss.text()).toBe(JWKS_BODY)
    expect(cache.entries.get(key.url)?.headers.get('cache-control')).toBe('public, max-age=600')

    const hit = await cachedJwks(key, executionContext().ctx, origin)
    expect(await hit.text()).toBe(JWKS_BODY)
    expect(origin).toHaveBeenCalledTimes(1)
  })

  it('never stores an error response', async () => {
    const key = jwksCacheKey(new Request(JWKS_URL), 'v1')!
    const { ctx, pending } = executionContext()

    const response = await cachedJwks(key, ctx, async () => new Response('down', { status: 503 }))
    await Promise.all(pending)
    expect(response.status).toBe(503)
    expect(cache.put).not.toHaveBeenCalled()
  })

  it('falls back to GoTrue when the cache fails', async () => {
    cache.match.mockRejectedValueOnce(new Error('cache unavailable'))
    cache.put.mockRejectedValueOnce(new Error('cache unavailable'))
    const key = jwksCacheKey(new Request(JWKS_URL), 'v1')!
    const { ctx, pending } = executionContext()

    const response = await cachedJwks(key, ctx, async () => new Response(JWKS_BODY))
    await expect(Promise.all(pending)).resolves.toBeDefined()
    expect(await response.text()).toBe(JWKS_BODY)
  })
})
