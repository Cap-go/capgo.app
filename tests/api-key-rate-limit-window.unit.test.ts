import type { Context } from 'hono'
import { afterEach, describe, expect, it, vi } from 'vitest'

// In-memory stand-in for the Cloudflare cache that backs the rate limit counters.
const store = new Map<string, unknown>()
const putCalls: Array<{ url: string, payload: unknown, ttlSeconds: number }> = []
vi.mock('../backend/functions/_backend/utils/cache.ts', () => ({
  CacheHelper: class {
    buildRequest(path: string, params: Record<string, string> = {}) {
      return new Request(`https://cache.local${path}?${new URLSearchParams(params)}`)
    }

    async matchJson<T>(key: Request): Promise<T | null> {
      return (store.get(key.url) as T | undefined) ?? null
    }

    async putJson(key: Request, payload: unknown, ttlSeconds: number) {
      putCalls.push({ url: key.url, payload, ttlSeconds })
      store.set(key.url, payload)
    }
  },
}))

const {
  isAccountRateLimited,
  isAPIKeyRateLimited,
  isIPRateLimited,
  recordAPIKeyUsage,
  recordFailedAccountAuth,
  recordFailedAuth,
} = await import('../backend/functions/_backend/utils/rate_limit.ts')

function context(): Context {
  return {
    env: {},
    get: () => 'test-request',
    req: { header: (name: string) => (name === 'cf-connecting-ip' ? '203.0.113.7' : undefined) },
  } as unknown as Context
}

afterEach(() => {
  store.clear()
  putCalls.length = 0
  vi.unstubAllEnvs()
  vi.useRealTimers()
})

describe('API key rate limit window', () => {
  it('allows exactly the advertised quota per window', async () => {
    vi.stubEnv('RATE_LIMIT_API_KEY', '3')
    const c = context()
    const results: boolean[] = []
    for (let i = 0; i < 4; i++) {
      await recordAPIKeyUsage(c, 1)
      results.push((await isAPIKeyRateLimited(c, 1)).limited)
    }
    expect(results).toEqual([false, false, false, true])
  })

  it('keeps a fixed window: calls do not extend it, and the quota recovers when it ends', async () => {
    vi.stubEnv('RATE_LIMIT_API_KEY', '2')
    vi.useFakeTimers({ now: 1_000_000 })
    const c = context()
    const first = await recordAPIKeyUsage(c, 1)
    expect(first.resetAt).toBe(1_060_000)

    vi.setSystemTime(1_030_000)
    const second = await recordAPIKeyUsage(c, 1)
    expect(second).toEqual({ count: 2, resetAt: 1_060_000 })
    await recordAPIKeyUsage(c, 1)
    expect((await isAPIKeyRateLimited(c, 1)).limited).toBe(true)

    vi.setSystemTime(1_060_001)
    const next = await recordAPIKeyUsage(c, 1)
    expect(next).toEqual({ count: 1, resetAt: 1_120_001 })
    expect((await isAPIKeyRateLimited(c, 1)).limited).toBe(false)
  })
})

describe('failed-auth IP limit', () => {
  it('still blocks once the 20th failed attempt is recorded', async () => {
    const c = context()
    for (let i = 0; i < 19; i++)
      await recordFailedAuth(c)
    expect((await isIPRateLimited(c)).limited).toBe(false)
    await recordFailedAuth(c)
    expect((await isIPRateLimited(c)).limited).toBe(true)
  })

  it('uses a fixed 15-minute window: preserves resetAt/remaining TTL, stops rewriting at limit, and recovers on expiry', async () => {
    vi.stubEnv('RATE_LIMIT_FAILED_AUTH', '3')
    vi.useFakeTimers({ now: 1_000_000 })
    const c = context()
    const windowEnd = 1_000_000 + 15 * 60 * 1000

    await recordFailedAuth(c)
    expect(putCalls).toHaveLength(1)
    expect(putCalls[0]).toMatchObject({
      payload: { count: 1, resetAt: windowEnd },
      ttlSeconds: 900,
    })

    // 5 minutes later: resetAt stays fixed, TTL shrinks to 600s.
    vi.setSystemTime(1_000_000 + 5 * 60 * 1000)
    await recordFailedAuth(c)
    expect(putCalls).toHaveLength(2)
    expect(putCalls[1]).toMatchObject({
      payload: { count: 2, resetAt: windowEnd },
      ttlSeconds: 600,
    })
    expect((await isIPRateLimited(c)).limited).toBe(false)

    // 10 minutes later: reaches limit of 3, TTL shrinks to 300s.
    vi.setSystemTime(1_000_000 + 10 * 60 * 1000)
    await recordFailedAuth(c)
    expect(putCalls).toHaveLength(3)
    expect(putCalls[2]).toMatchObject({
      payload: { count: 3, resetAt: windowEnd },
      ttlSeconds: 300,
    })
    expect(await isIPRateLimited(c)).toEqual({ limited: true, resetAt: windowEnd })

    // Further retries while already limited must NOT rewrite or extend the window.
    vi.setSystemTime(1_000_000 + 14 * 60 * 1000)
    await recordFailedAuth(c)
    expect(putCalls).toHaveLength(3)
    expect(await isIPRateLimited(c)).toEqual({ limited: true, resetAt: windowEnd })

    // Once the fixed window expires, the IP is unblocked even before cache eviction,
    // and the next failure starts a fresh window with count 1.
    vi.setSystemTime(windowEnd + 1)
    expect(await isIPRateLimited(c)).toEqual({ limited: false })

    await recordFailedAuth(c)
    expect(putCalls).toHaveLength(4)
    expect(putCalls[3]).toMatchObject({
      payload: { count: 1, resetAt: windowEnd + 1 + 15 * 60 * 1000 },
      ttlSeconds: 900,
    })
  })

  it('prevents slow periodic retries (e.g. every 5 minutes) from ever locking out a shared IP', async () => {
    vi.useFakeTimers({ now: 1_000_000 })
    const c = context()

    // 30 retries spaced 5 minutes apart (2.5 hours): at most 3 failures per 15-minute window, never reaches 20.
    for (let i = 0; i < 30; i++) {
      vi.setSystemTime(1_000_000 + i * 5 * 60 * 1000)
      await recordFailedAuth(c)
      expect((await isIPRateLimited(c)).limited).toBe(false)
    }
  })
})

describe('failed-auth account limit', () => {
  it('uses a fixed 15-minute window and stops rewriting once the limit is reached', async () => {
    vi.stubEnv('RATE_LIMIT_FAILED_AUTH', '2')
    vi.useFakeTimers({ now: 2_000_000 })
    const c = context()
    const windowEnd = 2_000_000 + 15 * 60 * 1000

    await recordFailedAccountAuth(c, 'user@example.com')
    vi.setSystemTime(2_000_000 + 5 * 60 * 1000)
    await recordFailedAccountAuth(c, 'user@example.com')
    expect(putCalls).toHaveLength(2)
    expect(putCalls[1]).toMatchObject({
      payload: { count: 2, resetAt: windowEnd },
      ttlSeconds: 600,
    })
    expect(await isAccountRateLimited(c, 'user@example.com')).toEqual({ limited: true, resetAt: windowEnd })

    // Extra failures within the same window do not rewrite or extend.
    vi.setSystemTime(2_000_000 + 10 * 60 * 1000)
    await recordFailedAccountAuth(c, 'user@example.com')
    expect(putCalls).toHaveLength(2)

    // Unblocked once the fixed window ends.
    vi.setSystemTime(windowEnd + 1)
    expect(await isAccountRateLimited(c, 'user@example.com')).toEqual({ limited: false })
  })
})
