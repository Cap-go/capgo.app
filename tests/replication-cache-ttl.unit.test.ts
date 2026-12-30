import type { Context } from 'hono'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  clearDataCanaryCacheForTests,
  DATA_CANARY_KO_TTL_SECONDS,
  DATA_CANARY_OK_TTL_SECONDS,
  dataCanaryTtlSeconds,
  getCachedDataCanary,
} from '../backend/functions/_backend/public/replication.ts'
import { mockPgExecutor } from './support/reylo-mock-client.ts'

function createFakeContext(url = 'https://api.capgo.test/replication') {
  return {
    req: { url },
    get: (key: string) => (key === 'requestId' ? 'req-replication-ttl-test' : undefined),
  } as unknown as Context
}

function createFakeCacheStorage() {
  const store = new Map<string, Response>()
  const putCalls: Array<{ url: string, cacheControl: string | null }> = []

  const cache = {
    match: vi.fn(async (request: Request) => {
      const hit = store.get(request.url)
      return hit ? hit.clone() : undefined
    }),
    put: vi.fn(async (request: Request, response: Response) => {
      putCalls.push({
        url: request.url,
        cacheControl: response.headers.get('Cache-Control'),
      })
      store.set(request.url, response.clone())
    }),
    delete: vi.fn(async (request: Request) => store.delete(request.url)),
  }

  return {
    cache,
    putCalls,
    cachesGlobal: {
      default: cache,
      open: vi.fn(async () => cache),
    },
  }
}

function mockCountExecutor(counts: number[]) {
  let index = 0
  const query = vi.fn(async () => {
    const count = counts[Math.min(index, counts.length - 1)]
    index += 1
    return { rows: [{ count }] }
  })
  return {
    executor: mockPgExecutor(query),
    query,
  }
}

describe('replication data canary cache TTL', () => {
  afterEach(() => {
    clearDataCanaryCacheForTests()
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  it('uses 3600s TTL for ok and 300s TTL for ko/skipped', () => {
    expect(DATA_CANARY_OK_TTL_SECONDS).toBe(3600)
    expect(DATA_CANARY_KO_TTL_SECONDS).toBe(300)
    expect(dataCanaryTtlSeconds('ok')).toBe(3600)
    expect(dataCanaryTtlSeconds('ko')).toBe(300)
    expect(dataCanaryTtlSeconds('skipped')).toBe(300)
  })

  it('caches ok count checks for 3600s in both memory and Cache API with unchanged response shape', async () => {
    vi.useFakeTimers()
    const t0 = new Date('2026-12-30T12:00:00.000Z')
    vi.setSystemTime(t0)

    const { cachesGlobal, putCalls } = createFakeCacheStorage()
    vi.stubGlobal('caches', cachesGlobal)

    const primary = mockCountExecutor([354_000, 355_000])
    const replica = mockCountExecutor([353_900, 354_950])
    const ctx = createFakeContext()
    const source = `HYPERDRIVE_CAPGO_READ_EU_OK_${crypto.randomUUID()}`

    const first = await getCachedDataCanary(ctx, primary.executor as never, replica.executor as never, source)
    expect(first).toEqual({
      status: 'ok',
      table: 'app_versions',
      primary_count: 354_000,
      replica_count: 353_900,
      diff: 100,
      diff_percent: 0.000282,
      threshold_percent: 0.01,
      checked_at: t0.toISOString(),
      expires_at: new Date(t0.getTime() + 3600 * 1000).toISOString(),
      cached: false,
      reasons: [],
    })
    expect(putCalls).toHaveLength(1)
    expect(putCalls[0].cacheControl).toBe('public, s-maxage=3600')
    expect(primary.query).toHaveBeenCalledTimes(1)
    expect(replica.query).toHaveBeenCalledTimes(1)

    // Still cached after 301s (past the old 300s TTL) via in-memory cache.
    vi.setSystemTime(new Date(t0.getTime() + 301 * 1000))
    const memoryHit = await getCachedDataCanary(ctx, primary.executor as never, replica.executor as never, source)
    expect(memoryHit.cached).toBe(true)
    expect(memoryHit.status).toBe('ok')
    expect(memoryHit.expires_at).toBe(first.expires_at)
    expect(primary.query).toHaveBeenCalledTimes(1)
    expect(replica.query).toHaveBeenCalledTimes(1)

    // Clear in-memory cache at 3599s: Cache API still serves the 3600s entry.
    clearDataCanaryCacheForTests()
    vi.setSystemTime(new Date(t0.getTime() + 3599 * 1000))
    const edgeCacheHit = await getCachedDataCanary(ctx, primary.executor as never, replica.executor as never, source)
    expect(edgeCacheHit.cached).toBe(true)
    expect(edgeCacheHit.primary_count).toBe(354_000)
    expect(primary.query).toHaveBeenCalledTimes(1)
    expect(replica.query).toHaveBeenCalledTimes(1)

    // At 3601s the entry is expired and re-runs the count query.
    vi.setSystemTime(new Date(t0.getTime() + 3601 * 1000))
    const refreshed = await getCachedDataCanary(ctx, primary.executor as never, replica.executor as never, source)
    expect(refreshed.cached).toBe(false)
    expect(refreshed.status).toBe('ok')
    expect(refreshed.primary_count).toBe(355_000)
    expect(refreshed.replica_count).toBe(354_950)
    expect(refreshed.expires_at).toBe(new Date(t0.getTime() + 3601 * 1000 + 3600 * 1000).toISOString())
    expect(primary.query).toHaveBeenCalledTimes(2)
    expect(replica.query).toHaveBeenCalledTimes(2)
  })

  it('keeps 300s TTL for ko count_mismatch results', async () => {
    vi.useFakeTimers()
    const t0 = new Date('2026-12-30T12:00:00.000Z')
    vi.setSystemTime(t0)

    const { cachesGlobal, putCalls } = createFakeCacheStorage()
    vi.stubGlobal('caches', cachesGlobal)

    const primary = mockCountExecutor([354_000, 354_000])
    const replica = mockCountExecutor([300_000, 354_000])
    const ctx = createFakeContext()
    const source = `HYPERDRIVE_CAPGO_READ_EU_KO_${crypto.randomUUID()}`

    const first = await getCachedDataCanary(ctx, primary.executor as never, replica.executor as never, source)
    expect(first).toMatchObject({
      status: 'ko',
      table: 'app_versions',
      primary_count: 354_000,
      replica_count: 300_000,
      diff: 54_000,
      threshold_percent: 0.01,
      checked_at: t0.toISOString(),
      expires_at: new Date(t0.getTime() + 300 * 1000).toISOString(),
      cached: false,
      reasons: ['count_mismatch'],
    })
    expect(putCalls).toHaveLength(1)
    expect(putCalls[0].cacheControl).toBe('public, s-maxage=300')

    // Cached at 299s.
    vi.setSystemTime(new Date(t0.getTime() + 299 * 1000))
    const hit = await getCachedDataCanary(ctx, primary.executor as never, replica.executor as never, source)
    expect(hit.cached).toBe(true)
    expect(hit.status).toBe('ko')
    expect(primary.query).toHaveBeenCalledTimes(1)

    // Expired at 301s and recovers to ok with 3600s TTL.
    vi.setSystemTime(new Date(t0.getTime() + 301 * 1000))
    const recovered = await getCachedDataCanary(ctx, primary.executor as never, replica.executor as never, source)
    expect(recovered.cached).toBe(false)
    expect(recovered.status).toBe('ok')
    expect(recovered.expires_at).toBe(new Date(t0.getTime() + 301 * 1000 + 3600 * 1000).toISOString())
    expect(putCalls).toHaveLength(2)
    expect(putCalls[1].cacheControl).toBe('public, s-maxage=3600')
    expect(primary.query).toHaveBeenCalledTimes(2)
  })

  it('keeps 300s TTL for ko replica_empty results', async () => {
    vi.useFakeTimers()
    const t0 = new Date('2026-12-30T12:00:00.000Z')
    vi.setSystemTime(t0)

    const { cachesGlobal, putCalls } = createFakeCacheStorage()
    vi.stubGlobal('caches', cachesGlobal)

    const primary = mockCountExecutor([1_000])
    const replica = mockCountExecutor([0])
    const ctx = createFakeContext()
    const source = `HYPERDRIVE_CAPGO_READ_EU_EMPTY_${crypto.randomUUID()}`

    const result = await getCachedDataCanary(ctx, primary.executor as never, replica.executor as never, source)
    expect(result.status).toBe('ko')
    expect(result.reasons).toEqual(['replica_empty'])
    expect(result.expires_at).toBe(new Date(t0.getTime() + 300 * 1000).toISOString())
    expect(putCalls[0].cacheControl).toBe('public, s-maxage=300')
  })
})
