import { afterEach, describe, expect, it, vi } from 'vitest'
import { CACHE_QUOTA_READ_UNAVAILABLE, CacheHelper } from '../supabase/functions/_backend/utils/cache.ts'

function makeContext() {
  return {
    req: { url: 'https://api.capgo.test/private/docs/feedback' },
    get: (key: string) => key === 'requestId' ? 'req-cache-quota' : undefined,
  } as any
}

function stubCache(match: ReturnType<typeof vi.fn>) {
  const cache = { match, put: vi.fn(), delete: vi.fn() }
  vi.stubGlobal('caches', { open: vi.fn().mockResolvedValue(cache) })
}

describe('CacheHelper.matchJsonForQuota', () => {
  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  it('returns the cached counter', async () => {
    stubCache(vi.fn().mockResolvedValue(new Response(JSON.stringify({ count: 3, resetAt: 1 }))))
    const helper = new CacheHelper(makeContext())
    await expect(helper.matchJsonForQuota(helper.buildRequest('/rl', { ip: 'a' }))).resolves.toEqual({ count: 3, resetAt: 1 })
  })

  it('returns null for a genuine miss', async () => {
    stubCache(vi.fn().mockResolvedValue(undefined))
    const helper = new CacheHelper(makeContext())
    await expect(helper.matchJsonForQuota(helper.buildRequest('/rl', { ip: 'b' }))).resolves.toBeNull()
  })

  it('reports a thrown match() as unavailable, not as a miss', async () => {
    stubCache(vi.fn().mockRejectedValue(new Error('cache read failed')))
    const helper = new CacheHelper(makeContext())
    await expect(helper.matchJsonForQuota(helper.buildRequest('/rl', { ip: 'c' }))).resolves.toBe(CACHE_QUOTA_READ_UNAVAILABLE)
  })

  it('reports an unreadable cached body as unavailable, not as a miss', async () => {
    stubCache(vi.fn().mockResolvedValue(new Response('not json')))
    const helper = new CacheHelper(makeContext())
    await expect(helper.matchJsonForQuota(helper.buildRequest('/rl', { ip: 'd' }))).resolves.toBe(CACHE_QUOTA_READ_UNAVAILABLE)
  })

  it('reports a missing Cache API as unavailable', async () => {
    vi.stubGlobal('caches', undefined)
    const helper = new CacheHelper(makeContext())
    await expect(helper.matchJsonForQuota(helper.buildRequest('/rl', { ip: 'e' }))).resolves.toBe(CACHE_QUOTA_READ_UNAVAILABLE)
  })

  it('reports a stalled read as unavailable', async () => {
    vi.useFakeTimers()
    stubCache(vi.fn().mockImplementation(() => new Promise(() => {})))
    const helper = new CacheHelper(makeContext())
    const pending = helper.matchJsonForQuota(helper.buildRequest('/rl', { ip: 'f' }), { timeoutMs: 10 })
    await vi.advanceTimersByTimeAsync(11)
    await expect(pending).resolves.toBe(CACHE_QUOTA_READ_UNAVAILABLE)
  })
})
