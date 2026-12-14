import { beforeEach, describe, expect, it, vi } from 'vitest'

const {
  closeClientMock,
  getDrizzleClientMock,
  getPgClientMock,
  releasePgClientMock,
  withPgTransactionMock,
} = vi.hoisted(() => ({
  closeClientMock: vi.fn(),
  getDrizzleClientMock: vi.fn(() => ({})),
  getPgClientMock: vi.fn(),
  releasePgClientMock: vi.fn(),
  withPgTransactionMock: vi.fn(),
}))

vi.mock('../supabase/functions/_backend/utils/pg.ts', () => ({
  closeClient: closeClientMock,
  getDrizzleClient: getDrizzleClientMock,
  getPgClient: getPgClientMock,
  releasePgClient: releasePgClientMock,
  withPgTransaction: withPgTransactionMock,
}))

import { withRlsContext } from '../supabase/functions/_backend/utils/pg_rls.ts'

describe('withRlsContext broken client eviction', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('marks the pg client broken via releasePgClient before closeClient on retryable connection failures', async () => {
    const pg = { query: vi.fn() } as any
    const connectionError = new Error('Client has encountered a connection error and is not queryable')
    const order: string[] = []

    getPgClientMock.mockResolvedValue(pg)
    withPgTransactionMock.mockRejectedValue(connectionError)
    releasePgClientMock.mockImplementation(() => {
      order.push('release')
    })
    closeClientMock.mockImplementation(() => {
      order.push('close')
    })

    await expect(withRlsContext({} as any, { kind: 'anon' }, async () => 'ok')).rejects.toThrow(connectionError)

    expect(releasePgClientMock).toHaveBeenCalledWith(pg, pg, connectionError)
    expect(closeClientMock).toHaveBeenCalledWith({}, pg)
    expect(order).toEqual(['release', 'close'])
  })

  it('does not evict the pg client on non-retryable SQL errors', async () => {
    const pg = { query: vi.fn() } as any
    const sqlError = Object.assign(new Error('permission denied'), { code: '42501' })

    getPgClientMock.mockResolvedValue(pg)
    withPgTransactionMock.mockRejectedValue(sqlError)

    await expect(withRlsContext({} as any, { kind: 'anon' }, async () => 'ok')).rejects.toThrow(sqlError)

    expect(releasePgClientMock).not.toHaveBeenCalled()
    expect(closeClientMock).toHaveBeenCalledWith({}, pg)
  })
})
