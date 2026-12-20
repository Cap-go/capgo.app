import { afterEach, describe, expect, it, vi } from 'vitest'
import { mockPgClient } from './support/reylo-mock-client.ts'

// The purge queue RPCs write (leases, throttle, requeues, pending rows). A
// bare SELECT of a custom function can be answered from Hyperdrive's query
// cache without running it, so each one must run inside a transaction.
const mocks = vi.hoisted(() => {
  const queries: { sql: string, inTransaction: boolean }[] = []
  let inTransaction = false
  const queryFn = vi.fn(async (sql: string) => {
    queries.push({ sql, inTransaction })
    return { rows: [{ result: { status: 'empty' } }] }
  })
  return {
    queries,
    queryFn,
    getPgClient: vi.fn(),
    closeClient: vi.fn(),
    withPgTransaction: vi.fn(async (pg: unknown, run: (tx: unknown) => unknown) => {
      inTransaction = true
      try {
        return await run(pg)
      }
      finally {
        inTransaction = false
      }
    }),
  }
})

const reyloClient = mockPgClient((sql) => mocks.queryFn(sql))
mocks.getPgClient.mockImplementation(async () => reyloClient)

vi.mock('../supabase/functions/_backend/utils/pg.ts', () => ({
  getPgClient: mocks.getPgClient,
  closeClient: mocks.closeClient,
  withPgTransaction: mocks.withPgTransaction,
}))

const { enqueueUpdatesEdgeCachePurge, nudgeUpdatesCachePurgeDrain } = await import('../supabase/functions/_backend/triggers/updates_cache_purge.ts')

function makeContext() {
  return {
    env: { CF_CACHE_PURGE_TOKEN: 'token', CF_CACHE_PURGE_ZONE_IDS: 'zone-a' },
    get: (key: string) => key === 'requestId' ? 'req-purge-tx' : undefined,
  } as any
}

describe('updates cache purge queue writes', () => {
  afterEach(() => {
    mocks.queries.length = 0
    vi.clearAllMocks()
    vi.unstubAllEnvs()
  })

  it('claims inside a transaction', async () => {
    vi.stubEnv('CF_CACHE_PURGE_TOKEN', 'token')
    vi.stubEnv('CF_CACHE_PURGE_ZONE_IDS', 'zone-a')
    await nudgeUpdatesCachePurgeDrain(makeContext())

    const claims = mocks.queries.filter(query => query.sql.includes('claim_updates_cache_purge'))
    expect(claims.length).toBeGreaterThan(0)
    expect(claims.every(query => query.inTransaction)).toBe(true)
  })

  it('enqueues a purge inside a transaction', async () => {
    await expect(enqueueUpdatesEdgeCachePurge(makeContext(), 'com.example.app', 'files')).resolves.toBe(true)

    const enqueues = mocks.queries.filter(query => query.sql.includes('notify_updates_edge_cache_purge'))
    expect(enqueues).toEqual([expect.objectContaining({ inTransaction: true })])
  })
})
