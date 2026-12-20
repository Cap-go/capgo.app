import { beforeEach, describe, expect, it, vi } from 'vitest'
import { mockPgClient } from './support/reylo-mock-client.ts'

const {
  closeClientMock,
  cloudlogErrMock,
  cloudlogMock,
  getPgClientMock,
  withPgTransactionMock,
} = vi.hoisted(() => ({
  closeClientMock: vi.fn(),
  cloudlogErrMock: vi.fn(),
  cloudlogMock: vi.fn(),
  getPgClientMock: vi.fn(),
  withPgTransactionMock: vi.fn(),
}))

vi.mock('../supabase/functions/_backend/utils/logging.ts', () => ({
  cloudlog: cloudlogMock,
  cloudlogErr: cloudlogErrMock,
}))

vi.mock('../supabase/functions/_backend/utils/pg.ts', () => ({
  beginWriteTransaction: vi.fn(),
  checkoutPgClient: vi.fn(),
  closeClient: closeClientMock,
  getPgClient: getPgClientMock,
  releasePgClient: vi.fn(),
  withPgTransaction: withPgTransactionMock,
}))

function createContext() {
  return {
    get: (key: string) => key === 'requestId' ? 'req-test' : undefined,
  } as any
}

const sampleOverride = {
  app_id: 'com.example.app',
  channel_id: 42,
  device_id: '11111111-1111-4111-8111-111111111111',
  is_self_set: false,
  owner_org: '22222222-2222-4222-8222-222222222222',
}

describe('updateOrCreateChannelDevice', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('retries once on a fresh pg client when the pre-check SELECT hits a dead connection', async () => {
    const deadConnectionError = new Error('Client has encountered a connection error and is not queryable')
    const deadQuery = vi.fn(async () => {
      throw deadConnectionError
    })
    const deadClient = mockPgClient(deadQuery)
    const freshQuery = vi.fn(async (sql: string) => {
      if (sql.includes('FROM public.channel_devices'))
        return { rows: [] }
      if (sql.startsWith('INSERT INTO public.channel_devices'))
        return { rows: [] }
      throw new Error(`Unexpected SQL: ${sql}`)
    })
    const freshClient = mockPgClient(freshQuery)
    getPgClientMock
      .mockResolvedValueOnce(deadClient)
      .mockResolvedValueOnce(freshClient)

    const { updateOrCreateChannelDevice } = await import('../supabase/functions/_backend/utils/supabase.ts')
    const result = await updateOrCreateChannelDevice(createContext(), sampleOverride)

    expect(result).toEqual({ error: null })
    // Must not swallow the SELECT failure and attempt an upsert on the broken client.
    expect(deadQuery).toHaveBeenCalledTimes(1)
    expect(freshQuery).toHaveBeenCalledTimes(2)
    expect(closeClientMock).toHaveBeenCalledTimes(2)
    expect(closeClientMock).toHaveBeenNthCalledWith(1, expect.anything(), deadClient)
    expect(closeClientMock).toHaveBeenNthCalledWith(2, expect.anything(), freshClient)
  })

  it('retries once on a fresh pg client when the upsert hits a transient connection termination', async () => {
    const terminatedError = Object.assign(new Error('Connection terminated unexpectedly'), { code: '57P01' })
    const firstClient = mockPgClient(vi.fn(async (sql: string) => {
      if (sql.includes('FROM public.channel_devices'))
        return { rows: [] }
      throw terminatedError
    }))
    const freshClient = mockPgClient(vi.fn(async () => ({ rows: [] })))
    getPgClientMock
      .mockResolvedValueOnce(firstClient)
      .mockResolvedValueOnce(freshClient)

    const { updateOrCreateChannelDevice } = await import('../supabase/functions/_backend/utils/supabase.ts')
    const result = await updateOrCreateChannelDevice(createContext(), sampleOverride)

    expect(result).toEqual({ error: null })
    expect(getPgClientMock).toHaveBeenCalledTimes(2)
    expect(closeClientMock).toHaveBeenCalledTimes(2)
  })

  it('does not retry non-transient SQL errors such as foreign key violations', async () => {
    const fkError = Object.assign(new Error('insert or update on table "channel_devices" violates foreign key constraint'), {
      code: '23503',
    })
    const client = mockPgClient(vi.fn(async (sql: string) => {
      if (sql.includes('FROM public.channel_devices'))
        return { rows: [] }
      throw fkError
    }))
    getPgClientMock.mockResolvedValueOnce(client)

    const { updateOrCreateChannelDevice } = await import('../supabase/functions/_backend/utils/supabase.ts')
    const result = await updateOrCreateChannelDevice(createContext(), sampleOverride)

    expect(result).toEqual({ error: fkError })
    expect(getPgClientMock).toHaveBeenCalledTimes(1)
    expect(closeClientMock).toHaveBeenCalledTimes(1)
  })

  it('returns the last error when both attempts fail with transient connection errors', async () => {
    const firstError = Object.assign(new Error('Connection terminated unexpectedly'), { code: '57P01' })
    const secondError = Object.assign(new Error('Connection terminated unexpectedly'), { code: '08006' })
    const client1 = mockPgClient(vi.fn(async () => { throw firstError }))
    const client2 = mockPgClient(vi.fn(async () => { throw secondError }))
    getPgClientMock
      .mockResolvedValueOnce(client1)
      .mockResolvedValueOnce(client2)

    const { updateOrCreateChannelDevice } = await import('../supabase/functions/_backend/utils/supabase.ts')
    const result = await updateOrCreateChannelDevice(createContext(), sampleOverride)

    expect(result).toEqual({ error: secondError })
    expect(getPgClientMock).toHaveBeenCalledTimes(2)
    expect(closeClientMock).toHaveBeenCalledTimes(2)
  })

  it('skips upsert when the existing row already matches all fields', async () => {
    const query = vi.fn(async (sql: string) => {
      if (sql.includes('FROM public.channel_devices'))
        return { rows: [{ id: 1, ...sampleOverride, created_at: '2026-01-01T00:00:00.000Z', updated_at: '2026-01-01T00:00:00.000Z' }] }
      throw new Error(`Unexpected upsert: ${sql}`)
    })
    const client = mockPgClient(query)
    getPgClientMock.mockResolvedValueOnce(client)

    const { updateOrCreateChannelDevice } = await import('../supabase/functions/_backend/utils/supabase.ts')
    const result = await updateOrCreateChannelDevice(createContext(), sampleOverride)

    expect(result).toEqual({ error: null })
    expect(query).toHaveBeenCalledTimes(1)
  })

  it('runs caller-RLS DELETE and atomic conditional upsert in one transaction and rolls back on legacy conflict', async () => {
    const queries: string[] = []
    const txClient = mockPgClient(vi.fn(async (sql: string) => {
      queries.push(sql)
      if (sql.includes('remaining_legacy AS'))
        return { rows: [{ has_legacy_conflict: true }] }
      return { rows: [] }
    }))
    let rolledBack = false
    withPgTransactionMock.mockImplementationOnce(async (_pg: unknown, run: (client: unknown) => Promise<unknown>, options?: { appendSql?: string }) => {
      expect(options?.appendSql).toContain('request.headers')
      try {
        return await run(txClient)
      }
      catch (error) {
        rolledBack = true
        throw error
      }
    })
    getPgClientMock.mockResolvedValueOnce(mockPgClient(vi.fn()))

    const { updateOrCreateChannelDevice } = await import('../supabase/functions/_backend/utils/supabase.ts')
    const result = await updateOrCreateChannelDevice(createContext(), sampleOverride, {
      principal: { apikey: 'capg-key', kind: 'apikey' },
      rawDeviceId: '\t11111111-1111-4111-8111-111111111111\t',
    })

    expect(result).toEqual({ error: null, hasLegacyConflict: true })
    expect(rolledBack).toBe(true)
    expect(queries[0]).toContain('DELETE FROM public.channel_devices')
    expect(queries[1]).toBe('RESET ROLE')
    expect(queries[2]).toContain('remaining_legacy AS')
  })

  it('rolls back legacy DELETE when the canonical upsert fails inside the shared transaction', async () => {
    const fkError = Object.assign(new Error('violates foreign key constraint'), { code: '23503' })
    const txClient = mockPgClient(vi.fn(async (sql: string) => {
      if (sql.includes('remaining_legacy AS'))
        throw fkError
      return { rows: [] }
    }))
    let rolledBack = false
    withPgTransactionMock.mockImplementationOnce(async (_pg: unknown, run: (client: unknown) => Promise<unknown>) => {
      try {
        return await run(txClient)
      }
      catch (error) {
        rolledBack = true
        throw error
      }
    })
    getPgClientMock.mockResolvedValueOnce(mockPgClient(vi.fn()))

    const { updateOrCreateChannelDevice } = await import('../supabase/functions/_backend/utils/supabase.ts')
    const result = await updateOrCreateChannelDevice(createContext(), sampleOverride, {
      principal: { apikey: 'capg-key', kind: 'apikey' },
      rawDeviceId: '11111111-1111-4111-8111-111111111111',
    })

    expect(result).toEqual({ error: fkError })
    expect(rolledBack).toBe(true)
  })
})
