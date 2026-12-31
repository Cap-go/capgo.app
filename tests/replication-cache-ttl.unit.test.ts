import type { Context } from 'hono'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { mockPgClient, mockPgExecutor } from './support/reylo-mock-client.ts'

const mockGetPgClient = vi.hoisted(() => vi.fn())
const mockCloseClient = vi.hoisted(() => vi.fn(async () => {}))
const mockValidateAccess = vi.hoisted(() => vi.fn(async () => {}))
const mockSendDiscordAlert = vi.hoisted(() => vi.fn(async () => {}))

vi.mock('../backend/functions/_backend/utils/pg.ts', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../backend/functions/_backend/utils/pg.ts')>()
  return {
    ...actual,
    getPgClient: mockGetPgClient,
    closeClient: mockCloseClient,
    logPgError: vi.fn(),
  }
})

vi.mock('../backend/functions/_backend/utils/platform_admin_access.ts', () => ({
  validatePlatformAdminOrApiSecret: mockValidateAccess,
}))

vi.mock('../backend/functions/_backend/utils/discord.ts', () => ({
  sendDiscordAlert: mockSendDiscordAlert,
}))

import {
  app,
  clearDataCanaryCacheForTests,
  DATA_CANARY_KO_TTL_SECONDS,
  DATA_CANARY_OK_TTL_SECONDS,
  dataCanaryTtlSeconds,
  getCachedDataCanary,
} from '../backend/functions/_backend/public/replication.ts'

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
    vi.clearAllMocks()
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  it('uses 3600s TTL for ok when long TTL is allowed and 300s TTL for unverified ok or ko/skipped', () => {
    expect(DATA_CANARY_OK_TTL_SECONDS).toBe(3600)
    expect(DATA_CANARY_KO_TTL_SECONDS).toBe(300)
    expect(dataCanaryTtlSeconds('ok')).toBe(3600)
    expect(dataCanaryTtlSeconds('ok', true)).toBe(3600)
    expect(dataCanaryTtlSeconds('ok', false)).toBe(300)
    expect(dataCanaryTtlSeconds('ko')).toBe(300)
    expect(dataCanaryTtlSeconds('ko', false)).toBe(300)
    expect(dataCanaryTtlSeconds('skipped')).toBe(300)
  })

  it('caches ok count checks for 3600s in both memory and Cache API when replica identity is verified', async () => {
    vi.useFakeTimers()
    const t0 = new Date('2026-12-30T12:00:00.000Z')
    vi.setSystemTime(t0)

    const { cachesGlobal, putCalls } = createFakeCacheStorage()
    vi.stubGlobal('caches', cachesGlobal)

    const primary = mockCountExecutor([354_000, 355_000])
    const replica = mockCountExecutor([353_900, 354_950])
    const ctx = createFakeContext()
    const source = `HYPERDRIVE_CAPGO_READ_EU_OK_${crypto.randomUUID()}`

    const first = await getCachedDataCanary(ctx, primary.executor as never, replica.executor as never, source, {
      replicaIdentityVerified: true,
    })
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
    const memoryHit = await getCachedDataCanary(ctx, primary.executor as never, replica.executor as never, source, {
      replicaIdentityVerified: true,
    })
    expect(memoryHit.cached).toBe(true)
    expect(memoryHit.status).toBe('ok')
    expect(memoryHit.expires_at).toBe(first.expires_at)
    expect(primary.query).toHaveBeenCalledTimes(1)
    expect(replica.query).toHaveBeenCalledTimes(1)

    // Clear in-memory cache at 3599s: Cache API still serves the 3600s entry.
    clearDataCanaryCacheForTests()
    vi.setSystemTime(new Date(t0.getTime() + 3599 * 1000))
    const edgeCacheHit = await getCachedDataCanary(ctx, primary.executor as never, replica.executor as never, source, {
      replicaIdentityVerified: true,
    })
    expect(edgeCacheHit.cached).toBe(true)
    expect(edgeCacheHit.primary_count).toBe(354_000)
    expect(primary.query).toHaveBeenCalledTimes(1)
    expect(replica.query).toHaveBeenCalledTimes(1)

    // At 3601s the entry is expired and re-runs the count query.
    vi.setSystemTime(new Date(t0.getTime() + 3601 * 1000))
    const refreshed = await getCachedDataCanary(ctx, primary.executor as never, replica.executor as never, source, {
      replicaIdentityVerified: true,
    })
    expect(refreshed.cached).toBe(false)
    expect(refreshed.status).toBe('ok')
    expect(refreshed.primary_count).toBe(355_000)
    expect(refreshed.replica_count).toBe(354_950)
    expect(refreshed.expires_at).toBe(new Date(t0.getTime() + 3601 * 1000 + 3600 * 1000).toISOString())
    expect(primary.query).toHaveBeenCalledTimes(2)
    expect(replica.query).toHaveBeenCalledTimes(2)
  })

  it('caps ok count cache TTL at 300s when replica identity is unverified', async () => {
    vi.useFakeTimers()
    const t0 = new Date('2026-12-30T12:00:00.000Z')
    vi.setSystemTime(t0)

    const { cachesGlobal, putCalls } = createFakeCacheStorage()
    vi.stubGlobal('caches', cachesGlobal)

    const primary = mockCountExecutor([354_000, 354_000])
    const replica = mockCountExecutor([354_000, 353_950])
    const ctx = createFakeContext()
    const source = `HYPERDRIVE_CAPGO_READ_EU_UNVERIFIED_${crypto.randomUUID()}`

    const unverified = await getCachedDataCanary(ctx, primary.executor as never, replica.executor as never, source, {
      routedToPrimary: false,
      replicaIdentityVerified: false,
    })
    expect(unverified.status).toBe('ok')
    expect(unverified.cached).toBe(false)
    expect(unverified.expires_at).toBe(new Date(t0.getTime() + 300 * 1000).toISOString())
    expect(putCalls).toHaveLength(1)
    expect(putCalls[0].cacheControl).toBe('public, s-maxage=300')

    // Expired after 301s; once identity is verified, ok uses 3600s TTL.
    vi.setSystemTime(new Date(t0.getTime() + 301 * 1000))
    const verified = await getCachedDataCanary(ctx, primary.executor as never, replica.executor as never, source, {
      routedToPrimary: false,
      replicaIdentityVerified: true,
    })
    expect(verified.status).toBe('ok')
    expect(verified.cached).toBe(false)
    expect(verified.expires_at).toBe(new Date(t0.getTime() + 301 * 1000 + 3600 * 1000).toISOString())
    expect(putCalls).toHaveLength(2)
    expect(putCalls[1].cacheControl).toBe('public, s-maxage=3600')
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

    const first = await getCachedDataCanary(ctx, primary.executor as never, replica.executor as never, source, {
      replicaIdentityVerified: true,
    })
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
    const hit = await getCachedDataCanary(ctx, primary.executor as never, replica.executor as never, source, {
      replicaIdentityVerified: true,
    })
    expect(hit.cached).toBe(true)
    expect(hit.status).toBe('ko')
    expect(primary.query).toHaveBeenCalledTimes(1)

    // Expired at 301s and recovers to ok with 3600s TTL.
    vi.setSystemTime(new Date(t0.getTime() + 301 * 1000))
    const recovered = await getCachedDataCanary(ctx, primary.executor as never, replica.executor as never, source, {
      replicaIdentityVerified: true,
    })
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

    const result = await getCachedDataCanary(ctx, primary.executor as never, replica.executor as never, source, {
      replicaIdentityVerified: true,
    })
    expect(result.status).toBe('ko')
    expect(result.reasons).toEqual(['replica_empty'])
    expect(result.expires_at).toBe(new Date(t0.getTime() + 300 * 1000).toISOString())
    expect(putCalls[0].cacheControl).toBe('public, s-maxage=300')
  })

  it('skips querying and caching when replica session is routed to primary so a healed replica is checked live', async () => {
    vi.useFakeTimers()
    const t0 = new Date('2026-12-30T12:00:00.000Z')
    vi.setSystemTime(t0)

    const { cachesGlobal, putCalls } = createFakeCacheStorage()
    vi.stubGlobal('caches', cachesGlobal)

    const primary = mockCountExecutor([354_000])
    const replica = mockCountExecutor([300_000])
    const ctx = createFakeContext()
    const source = `HYPERDRIVE_CAPGO_READ_EU_MISROUTED_${crypto.randomUUID()}`

    const misrouted = await getCachedDataCanary(
      ctx,
      primary.executor as never,
      replica.executor as never,
      source,
      { routedToPrimary: true },
    )
    expect(misrouted).toEqual({
      status: 'skipped',
      table: 'app_versions',
      primary_count: null,
      replica_count: null,
      diff: null,
      diff_percent: null,
      threshold_percent: 0.01,
      checked_at: t0.toISOString(),
      expires_at: t0.toISOString(),
      cached: false,
      reasons: ['replica_routed_to_primary'],
    })
    expect(primary.query).not.toHaveBeenCalled()
    expect(replica.query).not.toHaveBeenCalled()
    expect(putCalls).toHaveLength(0)

    // Next probe after healing lands on the real replica: no stale primary-vs-primary 'ok'
    // was cached, so the count mismatch is caught immediately.
    vi.setSystemTime(new Date(t0.getTime() + 30 * 1000))
    const healed = await getCachedDataCanary(
      ctx,
      primary.executor as never,
      replica.executor as never,
      source,
      { routedToPrimary: false },
    )
    expect(healed.cached).toBe(false)
    expect(healed.status).toBe('ko')
    expect(healed.reasons).toEqual(['count_mismatch'])
    expect(primary.query).toHaveBeenCalledTimes(1)
    expect(replica.query).toHaveBeenCalledTimes(1)
    expect(putCalls).toHaveLength(1)
    expect(putCalls[0].cacheControl).toBe('public, s-maxage=300')
  })

  it('does not cache a primary-vs-primary ok canary through the /replication handler when replica is misrouted', async () => {
    vi.useFakeTimers()
    const t0 = new Date('2026-12-30T12:00:00.000Z')
    vi.setSystemTime(t0)

    const { cachesGlobal, putCalls } = createFakeCacheStorage()
    vi.stubGlobal('caches', cachesGlobal)

    const replicaSource = `HYPERDRIVE_CAPGO_READ_EU_HANDLER_${crypto.randomUUID()}`
    const primaryIdentity = {
      in_recovery: false,
      server_addr: '10.206.6.45/32',
      started_at: '2026-12-30 00:00:00+00',
    }
    const standbyIdentity = {
      in_recovery: true,
      server_addr: '10.206.129.1/32',
      started_at: '2026-12-30 00:01:00+00',
    }

    const makeClient = (identity: typeof primaryIdentity, appVersionsCount: number) =>
      mockPgClient(async (sql: string) => {
        if (sql.includes('pg_replication_slots'))
          return { rows: [] }
        if (sql.includes('pg_subscription'))
          return { rows: [] }
        if (sql.includes('pg_last_xact_replay_timestamp'))
          return { rows: [{ in_recovery: identity.in_recovery, marker_age_seconds: '2', replay_age_seconds: '2' }] }
        if (sql.includes('inet_server_addr'))
          return { rows: [{ ...identity, checked_at: new Date().toISOString() }] }
        if (sql.includes('plugin_state_sync_pending'))
          return { rows: [{ pending_count: '0', stale_count: '0', oldest_age_seconds: null, failed_count: '0' }] }
        if (sql.includes('updates_cache_purge_pending'))
          return { rows: [{ pending_count: '0', stale_count: '0', oldest_overdue_seconds: null }] }
        if (sql.includes('app_versions'))
          return { rows: [{ count: appVersionsCount }] }
        throw new Error(`Unexpected SQL: ${sql}`)
      })

    // Probe 1: replica binding lands on primary (same server_addr & started_at, in_recovery=false).
    const misroutedPrimaryClient = makeClient(primaryIdentity, 354_000)
    const misroutedReplicaClient = makeClient(primaryIdentity, 354_000)
    mockGetPgClient.mockImplementationOnce(async () => misroutedPrimaryClient)
    mockGetPgClient.mockImplementationOnce(async (c: Context) => {
      c.header('X-Database-Source', replicaSource)
      return misroutedReplicaClient
    })

    const res1 = await app.request('http://localhost/')
    expect(res1.status).toBe(200)
    const body1 = await res1.json() as Record<string, any>
    expect(body1.replica_routing).toMatchObject({
      status: 'warning',
      routed_to_primary: true,
    })
    expect(body1.data_canary).toMatchObject({
      status: 'skipped',
      cached: false,
      primary_count: null,
      replica_count: null,
      reasons: ['replica_routed_to_primary'],
    })
    const canaryPutCallsAfterMisrouted = putCalls.filter(call => call.url.includes('/cache/replication-data-canary'))
    expect(canaryPutCallsAfterMisrouted).toHaveLength(0)

    // Probe 2 (30s later): replica session healed onto a standby whose app_versions count lags.
    vi.setSystemTime(new Date(t0.getTime() + 30 * 1000))
    const healedPrimaryClient = makeClient(primaryIdentity, 354_000)
    const healedReplicaClient = makeClient(standbyIdentity, 300_000)
    mockGetPgClient.mockImplementationOnce(async () => healedPrimaryClient)
    mockGetPgClient.mockImplementationOnce(async (c: Context) => {
      c.header('X-Database-Source', replicaSource)
      return healedReplicaClient
    })

    const res2 = await app.request('http://localhost/')
    expect(res2.status).toBe(503)
    const body2 = await res2.json() as Record<string, any>
    expect(body2.replica_routing).toMatchObject({
      status: 'ok',
      routed_to_primary: false,
    })
    expect(body2.data_canary).toMatchObject({
      status: 'ko',
      cached: false,
      primary_count: 354_000,
      replica_count: 300_000,
      reasons: ['count_mismatch'],
    })
    const canaryPutCallsAfterHealed = putCalls.filter(call => call.url.includes('/cache/replication-data-canary'))
    expect(canaryPutCallsAfterHealed).toHaveLength(1)
    expect(canaryPutCallsAfterHealed[0].cacheControl).toBe('public, s-maxage=300')
  })

  it('caps /replication ok canary cache TTL at 300s when server identity check fails or returns nulls, and uses 3600s when distinct replica identity is verified', async () => {
    vi.useFakeTimers()
    const t0 = new Date('2026-12-30T12:00:00.000Z')
    vi.setSystemTime(t0)

    const { cachesGlobal, putCalls } = createFakeCacheStorage()
    vi.stubGlobal('caches', cachesGlobal)

    const primaryIdentity = {
      in_recovery: false,
      server_addr: '10.206.6.45/32',
      started_at: '2026-12-30 00:00:00+00',
    }
    const standbyIdentity = {
      in_recovery: true,
      server_addr: '10.206.129.1/32',
      started_at: '2026-12-30 00:01:00+00',
    }
    const nullIdentity = {
      in_recovery: false,
      server_addr: null as string | null,
      started_at: null as string | null,
    }

    const makeClient = (
      identity: { in_recovery: boolean, server_addr: string | null, started_at: string | null } | 'throw',
      appVersionsCount: number,
      freshnessInRecovery = false,
    ) =>
      mockPgClient(async (sql: string) => {
        if (sql.includes('pg_replication_slots'))
          return { rows: [] }
        if (sql.includes('pg_subscription'))
          return { rows: [] }
        if (sql.includes('pg_last_xact_replay_timestamp'))
          return { rows: [{ in_recovery: identity === 'throw' ? freshnessInRecovery : identity.in_recovery, marker_age_seconds: '2', replay_age_seconds: '2' }] }
        if (sql.includes('inet_server_addr')) {
          if (identity === 'throw')
            throw new Error('identity query failed')
          return { rows: [{ ...identity, checked_at: new Date().toISOString() }] }
        }
        if (sql.includes('plugin_state_sync_pending'))
          return { rows: [{ pending_count: '0', stale_count: '0', oldest_age_seconds: null, failed_count: '0' }] }
        if (sql.includes('updates_cache_purge_pending'))
          return { rows: [{ pending_count: '0', stale_count: '0', oldest_overdue_seconds: null }] }
        if (sql.includes('app_versions'))
          return { rows: [{ count: appVersionsCount }] }
        throw new Error(`Unexpected SQL: ${sql}`)
      })

    // Case 1: replica identity query fails (throws) -> canary still runs ('ok'), cached for 300s.
    const sourceFailedIdentity = `HYPERDRIVE_CAPGO_READ_EU_ID_FAIL_${crypto.randomUUID()}`
    mockGetPgClient.mockImplementationOnce(async () => makeClient(primaryIdentity, 354_000))
    mockGetPgClient.mockImplementationOnce(async (c: Context) => {
      c.header('X-Database-Source', sourceFailedIdentity)
      return makeClient('throw', 354_000, true)
    })

    const resFailed = await app.request('http://localhost/')
    expect(resFailed.status).toBe(200)
    const bodyFailed = await resFailed.json() as Record<string, any>
    expect(bodyFailed.replica_routing).toMatchObject({
      status: 'skipped',
      routed_to_primary: false,
      reasons: ['identity_unknown'],
    })
    expect(bodyFailed.data_canary).toMatchObject({
      status: 'ok',
      cached: false,
      expires_at: new Date(t0.getTime() + 300 * 1000).toISOString(),
    })
    const putFailed = putCalls.filter(call => call.url.includes(encodeURIComponent(`app_versions:${sourceFailedIdentity}`)))
    expect(putFailed).toHaveLength(1)
    expect(putFailed[0].cacheControl).toBe('public, s-maxage=300')

    // Case 2: identity query returns nulls -> canary still runs ('ok'), cached for 300s.
    const sourceNullIdentity = `HYPERDRIVE_CAPGO_READ_EU_ID_NULL_${crypto.randomUUID()}`
    mockGetPgClient.mockImplementationOnce(async () => makeClient(primaryIdentity, 354_000))
    mockGetPgClient.mockImplementationOnce(async (c: Context) => {
      c.header('X-Database-Source', sourceNullIdentity)
      return makeClient(nullIdentity, 354_000)
    })

    const resNull = await app.request('http://localhost/')
    const bodyNull = await resNull.json() as Record<string, any>
    expect(bodyNull.data_canary).toMatchObject({
      status: 'ok',
      cached: false,
      expires_at: new Date(t0.getTime() + 300 * 1000).toISOString(),
    })
    const putNull = putCalls.filter(call => call.url.includes(encodeURIComponent(`app_versions:${sourceNullIdentity}`)))
    expect(putNull).toHaveLength(1)
    expect(putNull[0].cacheControl).toBe('public, s-maxage=300')

    // Case 3: verified distinct replica -> 'ok' canary uses 3600s TTL.
    const sourceVerified = `HYPERDRIVE_CAPGO_READ_EU_ID_OK_${crypto.randomUUID()}`
    mockGetPgClient.mockImplementationOnce(async () => makeClient(primaryIdentity, 354_000))
    mockGetPgClient.mockImplementationOnce(async (c: Context) => {
      c.header('X-Database-Source', sourceVerified)
      return makeClient(standbyIdentity, 353_950)
    })

    const resVerified = await app.request('http://localhost/')
    expect(resVerified.status).toBe(200)
    const bodyVerified = await resVerified.json() as Record<string, any>
    expect(bodyVerified.replica_routing).toMatchObject({
      status: 'ok',
      routed_to_primary: false,
    })
    expect(bodyVerified.data_canary).toMatchObject({
      status: 'ok',
      cached: false,
      expires_at: new Date(t0.getTime() + 3600 * 1000).toISOString(),
    })
    const putVerified = putCalls.filter(call => call.url.includes(encodeURIComponent(`app_versions:${sourceVerified}`)))
    expect(putVerified).toHaveLength(1)
    expect(putVerified[0].cacheControl).toBe('public, s-maxage=3600')
  })
})
