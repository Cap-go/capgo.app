import { describe, expect, it, vi } from 'vitest'
import { statisticsTestUtils } from '../supabase/functions/_backend/public/statistics/index.ts'
import { readQuickErrorOriginalCause } from '../supabase/functions/_backend/utils/pg_errors.ts'
import { mockPgClient } from './support/reylo-mock-client.ts'

const fakeContext = {
  get: vi.fn(() => undefined),
} as any

describe('statistics retry helpers', () => {
  it('retries transient statistics query failures and returns the recovered result', async () => {
    const query = vi.fn()
      .mockResolvedValueOnce({ data: null, error: { message: 'error code: 502' }, status: 502 })
      .mockResolvedValueOnce({ data: [{ app_id: 'com.demo.app' }], error: null, status: 200 })

    const result = await statisticsTestUtils.executeStatsQueryWithRetry(fakeContext, 'test_metrics', query)

    expect(result).toEqual({ data: [{ app_id: 'com.demo.app' }], error: null, status: 200 })
    expect(query).toHaveBeenCalledTimes(2)
  })

  it('does not retry non-retryable statistics query failures', async () => {
    const query = vi.fn().mockResolvedValue({ data: null, error: { message: 'bad request' }, status: 400 })

    const result = await statisticsTestUtils.executeStatsQueryWithRetry(fakeContext, 'test_metrics', query)

    expect(result).toEqual({ data: null, error: { message: 'bad request' }, status: 400 })
    expect(query).toHaveBeenCalledTimes(1)
  })

  it('marks missing apps as not found when the lookup returns no rows', async () => {
    const query = vi.fn(async () => ({ rows: [] }))
    const db = vi.fn((runQuery: (client: any) => Promise<unknown>) => runQuery(mockPgClient(query))) as any

    const result = await statisticsTestUtils.resolveAppOwnerOrg(fakeContext, 'com.demo.missing', db)

    expect(result).toEqual({ ownerOrg: null, error: null, notFound: true })
    expect(query).toHaveBeenCalledWith('SELECT owner_org\nFROM public.apps\nWHERE app_id = $1', ['com.demo.missing'])
  })

  it('returns the lookup error without marking the app missing', async () => {
    const lookupError = Object.assign(new Error('permission denied for table apps'), { code: '42501' })
    const db = vi.fn(async () => {
      throw lookupError
    }) as any

    const result = await statisticsTestUtils.resolveAppOwnerOrg(fakeContext, 'com.demo.app', db)

    expect(result).toEqual({ ownerOrg: null, error: lookupError, notFound: false })
    expect(db).toHaveBeenCalledTimes(1)
  })

  it('detects missing-app errors in aggregated statistics results', () => {
    const result = statisticsTestUtils.getMissingAppStatsError([
      { error: 'cannot_get_user_statistics', status: 500 },
      { error: 'app_not_found', status: 404 },
    ])

    expect(result).toEqual({ error: 'app_not_found', status: 404 })
  })

  it('retries dead pg client not-queryable errors and recovers', async () => {
    const query = vi.fn()
      .mockRejectedValueOnce(new Error('Client has encountered a connection error and is not queryable'))
      .mockResolvedValueOnce({ data: [{ owner_org: '00000000-0000-4000-8000-000000000001' }], error: null })

    const result = await statisticsTestUtils.executeStatsQueryWithRetry(fakeContext, 'statistics_app_lookup', query)

    expect(result).toEqual({ data: [{ owner_org: '00000000-0000-4000-8000-000000000001' }], error: null })
    expect(query).toHaveBeenCalledTimes(2)
  })

  it('preserves originalCause on getStatsAppOwnerOrgOrThrow 500 errors without leaking raw error in moreInfo', async () => {
    const transientError = Object.assign(new Error('Connection terminated unexpectedly'), { code: '57P01' })
    const db = vi.fn(async () => {
      throw transientError
    }) as any

    let caught: any
    try {
      await statisticsTestUtils.getStatsAppOwnerOrgOrThrow(
        fakeContext,
        { userId: 'user-1', authType: 'jwt', apikey: null, jwt: 'jwt' },
        'com.demo.app',
        db,
      )
    }
    catch (error) {
      caught = error
    }

    expect(caught?.status).toBe(500)
    expect(caught?.cause?.error).toBe('cannot_get_app_statistics')
    expect(caught?.cause?.moreInfo).toEqual({})
    expect(readQuickErrorOriginalCause(caught)).toBe(transientError)
    expect(db).toHaveBeenCalledTimes(3)
  })

  it('ignores unrelated 404 errors when looking for missing apps', () => {
    const result = statisticsTestUtils.getMissingAppStatsError([
      { error: 'rpc_not_found', status: 404 },
    ])

    expect(result).toBeUndefined()
  })
})
