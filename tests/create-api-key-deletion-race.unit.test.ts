import { beforeEach, describe, expect, it, vi } from 'vitest'
import { mockPgClient } from './support/reylo-mock-client.ts'

const {
  closeClientMock,
  getPgClientMock,
  pgConnectMock,
  pgQueryMock,
  pgReleaseMock,
} = vi.hoisted(() => {
  const pgQueryMock = vi.fn()
  const pgReleaseMock = vi.fn()
  const pgConnectMock = vi.fn()
  return {
    closeClientMock: vi.fn(),
    getPgClientMock: vi.fn(() => ({ connect: pgConnectMock })),
    pgConnectMock,
    pgQueryMock,
    pgReleaseMock,
  }
})

pgConnectMock.mockImplementation(async () => Object.assign(
  mockPgClient((text, values) => values === undefined ? pgQueryMock(text) : pgQueryMock(text, values)),
  { release: pgReleaseMock },
))

vi.mock('../supabase/functions/_backend/utils/pg.ts', async () => ({
  ...(await import('./helpers/pg-checkout-release-mocks.ts')),
  closeClient: closeClientMock,
  getPgClient: getPgClientMock,
}))

const { createApiKey } = await import('../supabase/functions/_backend/utils/supabase.ts')

const USER_ID = '11111111-1111-4111-8111-111111111111'

const PRECHECK = 'SELECT EXISTS ( SELECT 1 FROM public.apikeys WHERE user_id = $1::uuid ) AS has_keys'
const SET_LOCK_TIMEOUT = `SELECT pg_catalog.set_config('lock_timeout', '5s', true) AS timeout`

function normalizedQuery(query: unknown) {
  return String(query).replace(/\s+/g, ' ').trim()
}

function context() {
  return { get: vi.fn(() => 'request-id') } as never
}

describe('createApiKey account-deletion serialization', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('locks the public profile and rolls back before API-key reads when deletion is scheduled', async () => {
    pgQueryMock.mockImplementation(async (query: unknown) => {
      const sql = normalizedQuery(query)
      if (sql === PRECHECK)
        return { rowCount: 1, rows: [{ has_keys: false }] }
      if (sql === 'BEGIN' || sql === 'ROLLBACK')
        return { rowCount: 0, rows: [] }
      if (sql === SET_LOCK_TIMEOUT)
        return { rowCount: 1, rows: [{ timeout: '5s' }] }
      if (sql.includes('SELECT id FROM public.users'))
        return { rowCount: 1, rows: [{ id: USER_ID }] }
      if (sql.includes('FROM public.to_delete_accounts'))
        return { rowCount: 1, rows: [{ deletion_scheduled: true }] }
      throw new Error(`Unexpected query: ${sql}`)
    })

    await createApiKey(context(), USER_ID)

    const queries = pgQueryMock.mock.calls.map(([query]) => normalizedQuery(query))
    expect(queries).toEqual([
      PRECHECK,
      'BEGIN',
      SET_LOCK_TIMEOUT,
      'SELECT id FROM public.users WHERE id = $1::uuid FOR UPDATE',
      'SELECT EXISTS ( SELECT 1 FROM public.to_delete_accounts WHERE account_id = $1::uuid ) AS deletion_scheduled',
      'ROLLBACK',
    ])
    expect(queries.slice(1).some(query => query.includes('FROM public.apikeys'))).toBe(false)
    expect(pgConnectMock).toHaveBeenCalledOnce()
    expect(pgReleaseMock).toHaveBeenCalledWith(true)
    expect(closeClientMock).toHaveBeenCalledOnce()
  })

  it('continues default-key provisioning only after the deletion guard is clear', async () => {
    pgQueryMock.mockImplementation(async (query: unknown) => {
      const sql = normalizedQuery(query)
      if (sql === PRECHECK)
        return { rowCount: 1, rows: [{ has_keys: false }] }
      if (sql === 'BEGIN' || sql === 'COMMIT')
        return { rowCount: 0, rows: [] }
      if (sql === SET_LOCK_TIMEOUT)
        return { rowCount: 1, rows: [{ timeout: '5s' }] }
      if (sql.includes('SELECT id FROM public.users'))
        return { rowCount: 1, rows: [{ id: USER_ID }] }
      if (sql.includes('FROM public.to_delete_accounts'))
        return { rowCount: 1, rows: [{ deletion_scheduled: false }] }
      if (sql.includes('SELECT count(*)::int AS count FROM public.apikeys'))
        return { rowCount: 1, rows: [{ count: 0 }] }
      if (sql.includes('default_keys(name)'))
        return { rowCount: 3, rows: [] }
      if (sql.includes('SELECT DISTINCT rb.org_id'))
        return { rowCount: 1, rows: [{ org_id: '22222222-2222-4222-8222-222222222222' }] }
      throw new Error(`Unexpected query: ${sql}`)
    })

    await createApiKey(context(), USER_ID)

    const queries = pgQueryMock.mock.calls.map(([query]) => normalizedQuery(query))
    const guardIndex = queries.findIndex(query => query.includes('FROM public.to_delete_accounts'))
    const insertIndex = queries.findIndex(query => query.includes('default_keys(name)'))
    expect(guardIndex).toBeGreaterThan(0)
    expect(insertIndex).toBeGreaterThan(guardIndex)
    expect(queries.at(-1)).toBe('COMMIT')
    expect(pgConnectMock).toHaveBeenCalledOnce()
    expect(pgReleaseMock).toHaveBeenCalledWith(true)
    expect(closeClientMock).toHaveBeenCalledOnce()
  })

  it('rolls back, destroys the client, and propagates a lock timeout for queue retry', async () => {
    const lockTimeout = Object.assign(new Error('canceling statement due to lock timeout'), { code: '55P03' })
    pgQueryMock.mockImplementation(async (query: unknown) => {
      const sql = normalizedQuery(query)
      if (sql === PRECHECK)
        return { rowCount: 1, rows: [{ has_keys: false }] }
      if (sql === 'BEGIN' || sql === 'ROLLBACK')
        return { rowCount: 0, rows: [] }
      if (sql === SET_LOCK_TIMEOUT)
        return { rowCount: 1, rows: [{ timeout: '5s' }] }
      if (sql.includes('SELECT id FROM public.users'))
        throw lockTimeout
      throw new Error(`Unexpected query: ${sql}`)
    })

    await expect(createApiKey(context(), USER_ID)).rejects.toBe(lockTimeout)

    expect(pgQueryMock.mock.calls.map(([query]) => normalizedQuery(query))).toEqual([
      PRECHECK,
      'BEGIN',
      SET_LOCK_TIMEOUT,
      'SELECT id FROM public.users WHERE id = $1::uuid FOR UPDATE',
      'ROLLBACK',
    ])
    expect(pgReleaseMock).toHaveBeenCalledWith(true)
    expect(closeClientMock).toHaveBeenCalledOnce()
  })

  it('skips the user row lock when the user already has API keys', async () => {
    pgQueryMock.mockImplementation(async (query: unknown) => {
      const sql = normalizedQuery(query)
      if (sql === PRECHECK)
        return { rowCount: 1, rows: [{ has_keys: true }] }
      throw new Error(`Unexpected query: ${sql}`)
    })

    await createApiKey(context(), USER_ID)

    expect(pgQueryMock.mock.calls.map(([query]) => normalizedQuery(query))).toEqual([PRECHECK])
    expect(pgReleaseMock).toHaveBeenCalledWith(true)
    expect(closeClientMock).toHaveBeenCalledOnce()
  })
})
