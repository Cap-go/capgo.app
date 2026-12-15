import { beforeEach, describe, expect, it, vi } from 'vitest'
import { mockPgClient } from './support/reylo-mock-client.ts'

const getPgClientMock = vi.fn()
const closeClientMock = vi.fn()
const releasePgClientMock = vi.fn()
const queryMock = vi.fn<(...args: unknown[]) => Promise<{ rows: Record<string, unknown>[] }>>(async () => ({ rows: [{ ok: true }] }))

vi.mock('../supabase/functions/_backend/utils/pg.ts', async () => ({
  ...(await vi.importActual<typeof import('../supabase/functions/_backend/utils/pg.ts')>('../supabase/functions/_backend/utils/pg.ts')),
  getPgClient: (...args: unknown[]) => getPgClientMock(...args),
  closeClient: (...args: unknown[]) => closeClientMock(...args),
  releasePgClient: (...args: unknown[]) => releasePgClientMock(...args),
}))

vi.mock('../supabase/functions/_backend/utils/pg_rls.ts', async () => ({
  ...(await vi.importActual<typeof import('../supabase/functions/_backend/utils/pg_rls.ts')>('../supabase/functions/_backend/utils/pg_rls.ts')),
  // One fake transaction per read: record overlap on the same client.
  withRlsTransaction: async (pg: any, _principal: unknown, run: (client: unknown) => Promise<unknown>) => {
    if (pg.open)
      pg.interleaved = true
    pg.open = true
    pg.active.count++
    pg.active.max = Math.max(pg.active.max, pg.active.count)
    await new Promise(resolve => setTimeout(resolve, 5))
    try {
      return await run(mockPgClient((sql, values) => queryMock(sql, values)))
    }
    finally {
      pg.active.count--
      pg.open = false
    }
  },
}))

const { statisticsTestUtils } = await import('../supabase/functions/_backend/public/statistics/index.ts')

describe('statistics db lanes', () => {
  const active = { count: 0, max: 0 }
  const clients: any[] = []

  beforeEach(() => {
    active.count = 0
    active.max = 0
    clients.length = 0
    getPgClientMock.mockReset().mockImplementation(async () => {
      const pg = { open: false, interleaved: false, active }
      clients.push(pg)
      return pg
    })
    closeClientMock.mockReset()
    releasePgClientMock.mockReset()
    queryMock.mockReset().mockResolvedValue({ rows: [{ ok: true }] })
  })

  it('runs concurrent reads on at most four clients without interleaving one client', async () => {
    const c = {} as any
    await statisticsTestUtils.withStatsDb(c, { kind: 'service' }, db =>
      Promise.all(Array.from({ length: 12 }, (_, i) => db(client => client.query('SELECT $1', [i])))))

    expect(clients).toHaveLength(4)
    expect(active.max).toBe(4)
    expect(clients.some(pg => pg.interleaved)).toBe(false)
    expect(closeClientMock).toHaveBeenCalledTimes(4)
  })

  it('reuses one client for sequential reads', async () => {
    const c = {} as any
    await statisticsTestUtils.withStatsDb(c, { kind: 'service' }, async (db) => {
      await db(client => client.query('SELECT 1', []))
      await db(client => client.query('SELECT 2', []))
    })

    expect(clients).toHaveLength(1)
    expect(closeClientMock).toHaveBeenCalledTimes(1)
  })

  it('opens a fresh connection after one fails to connect', async () => {
    getPgClientMock.mockRejectedValueOnce(new Error('connect failed'))
    const c = {} as any
    await statisticsTestUtils.withStatsDb(c, { kind: 'service' }, async (db) => {
      await expect(db(client => client.query('SELECT 1', []))).rejects.toThrow('connect failed')
      await expect(db(client => client.query('SELECT 2', []))).resolves.toEqual({ rows: [{ ok: true }] })
    })

    expect(getPgClientMock).toHaveBeenCalledTimes(2)
    expect(closeClientMock).toHaveBeenCalledTimes(1)
  })

  it('evicts a dead lane on connection errors so retries run on a fresh client and closes every opened client', async () => {
    const deadError = new Error('Client has encountered a connection error and is not queryable')
    queryMock
      .mockRejectedValueOnce(deadError)
      .mockResolvedValueOnce({ rows: [{ owner_org: '00000000-0000-4000-8000-000000000001' }] })
    const c = { get: () => undefined } as any

    const owner = await statisticsTestUtils.withStatsDb(c, { kind: 'service' }, db =>
      statisticsTestUtils.resolveAppOwnerOrg(c, 'com.demo.app', db))

    expect(owner).toEqual({
      ownerOrg: '00000000-0000-4000-8000-000000000001',
      error: null,
      notFound: false,
    })
    expect(clients).toHaveLength(2)
    expect(releasePgClientMock).toHaveBeenCalledWith(clients[0], clients[0], deadError)
    expect(closeClientMock).toHaveBeenCalledTimes(2)
    expect(closeClientMock).toHaveBeenCalledWith(c, clients[0])
    expect(closeClientMock).toHaveBeenCalledWith(c, clients[1])
  })

  it('keeps the lane when a query fails with a non-connection error', async () => {
    const permError = Object.assign(new Error('permission denied for table apps'), { code: '42501' })
    queryMock
      .mockRejectedValueOnce(permError)
      .mockResolvedValueOnce({ rows: [{ ok: true }] })
    const c = {} as any

    await statisticsTestUtils.withStatsDb(c, { kind: 'service' }, async (db) => {
      await expect(db(client => client.query('SELECT 1', []))).rejects.toThrow('permission denied')
      await expect(db(client => client.query('SELECT 2', []))).resolves.toEqual({ rows: [{ ok: true }] })
    })

    expect(clients).toHaveLength(1)
    expect(releasePgClientMock).not.toHaveBeenCalled()
    expect(closeClientMock).toHaveBeenCalledTimes(1)
  })

  it('keeps a healthy lane reusable when retrying a 57014 statement timeout', async () => {
    const timeoutError = Object.assign(new Error('canceling statement due to statement timeout'), { code: '57014' })
    queryMock
      .mockRejectedValueOnce(timeoutError)
      .mockResolvedValueOnce({ rows: [{ owner_org: '00000000-0000-4000-8000-000000000001' }] })
    const c = { get: () => undefined } as any

    const owner = await statisticsTestUtils.withStatsDb(c, { kind: 'service' }, db =>
      statisticsTestUtils.resolveAppOwnerOrg(c, 'com.demo.app', db))

    expect(owner).toEqual({
      ownerOrg: '00000000-0000-4000-8000-000000000001',
      error: null,
      notFound: false,
    })
    expect(clients).toHaveLength(1)
    expect(releasePgClientMock).not.toHaveBeenCalled()
    expect(closeClientMock).toHaveBeenCalledTimes(1)
  })
})
