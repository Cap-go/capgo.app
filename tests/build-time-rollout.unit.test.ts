import { Hono } from 'hono'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { app as consoleDataApp } from '../backend/functions/_backend/private/console_data'
import { CONSOLE_RPCS } from '../backend/functions/_backend/utils/console_query_allowlist'
import { onError } from '../backend/functions/_backend/utils/on_error'
import { fetchBuildTimeSeconds } from '../src/services/buildTime'
import { createConsoleClient, FunctionsFetchError } from '../src/services/consoleClient'

const startISO = '2026-03-01T00:00:00.000Z'
const endISO = '2026-03-03T12:34:56.000Z'
const window = { startISO, endISO, windowStart: new Date(startISO), dayCount: 3 }
const appId = 'com.example.build'
const orgId = '00000000-0000-4000-8000-000000000001'
const rpc = 'get_build_time_daily_seconds'

function read() {
  return fetchBuildTimeSeconds(createConsoleClient({ persistSession: false }), window, { appId, orgId: '' })
}

function success(data: object[]) {
  return Response.json({ data, error: null, count: null, status: 200 })
}

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

describe('build time during a rolling API deployment', () => {
  it.each([
    [{ appId, orgId: '' }, 'app_id', appId],
    [{ appId, orgId }, 'org_id', orgId],
  ] as const)('uses the original scoped pages for %o only while the API lacks the RPC', async (scope, column, value) => {
    const api = new Hono()
    api.onError(onError('api'))
    api.route('/private/console', consoleDataApp)
    // Let the real route reject the request exactly as the previous allowlist did.
    vi.spyOn(CONSOLE_RPCS, 'has').mockReturnValueOnce(false)
    const fetchMock = vi.fn()
      .mockImplementationOnce((_url, init) => api.request('https://api.example.com/private/console/query', init))
      .mockResolvedValueOnce(success(Array.from({ length: 1000 }, () => ({ created_at: startISO, billable_seconds: 7 }))))
      .mockResolvedValueOnce(success([{ created_at: endISO, billable_seconds: 13 }]))
      .mockResolvedValueOnce(success([{ day_index: 2, billable_seconds: 17 }]))
    vi.stubGlobal('fetch', fetchMock)

    const client = createConsoleClient({ persistSession: false })
    expect(await fetchBuildTimeSeconds(client, window, scope)).toEqual([7000, 0, 13])
    expect(await fetchBuildTimeSeconds(client, window, scope)).toEqual([0, 0, 17])
    const queries = fetchMock.mock.calls.map(([, init]) => JSON.parse(init.body))
    expect(queries.map(query => query.name)).toEqual([rpc, 'build_logs', 'build_logs', rpc])
    for (const [page, query] of queries.slice(1, 3).entries()) {
      expect(query.operations).toEqual([
        { method: 'select', args: ['created_at, billable_seconds'] },
        { method: 'eq', args: [column, value] },
        { method: 'gte', args: ['created_at', startISO] },
        { method: 'lte', args: ['created_at', endISO] },
        { method: 'order', args: ['created_at'] },
        { method: 'range', args: [page * 1000, page * 1000 + 999] },
      ])
    }
  })

  it.each([
    [403, { error: 'forbidden', moreInfo: { code: 'unsupported_query' } }],
    [401, { error: 'unsupported_query' }],
    [200, { data: null, error: { code: 'CAPGO402', message: 'Payment required' }, count: null, status: 402 }],
    [200, { data: null, error: { code: '42501', message: 'Permission denied' }, count: null, status: 403 }],
  ] as const)('propagates HTTP %i with %o without any extra read', async (status, body) => {
    const fetchMock = vi.fn().mockResolvedValueOnce(Response.json(body, { status }))
    vi.stubGlobal('fetch', fetchMock)
    await expect(read()).rejects.toBeInstanceOf(Error)
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('discards partial totals when the next authorized page fails', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(Response.json({ error: 'unsupported_query' }, { status: 403 }))
      .mockResolvedValueOnce(success(Array.from({ length: 1000 }, () => ({ created_at: startISO, billable_seconds: 7 }))))
      .mockResolvedValueOnce(Response.json({ data: null, error: { code: 'CAPGO402', message: 'Payment required' }, count: null, status: 402 }))
    vi.stubGlobal('fetch', fetchMock)
    await expect(read()).rejects.toMatchObject({ code: 'CAPGO402' })
    expect(fetchMock).toHaveBeenCalledTimes(3)
  })

  it('keeps network retries confined to the RPC', async () => {
    vi.useFakeTimers()
    const fetchMock = vi.fn().mockRejectedValue(new TypeError('Failed to fetch'))
    vi.stubGlobal('fetch', fetchMock)
    const failed = expect(read()).rejects.toBeInstanceOf(FunctionsFetchError)
    await vi.runAllTimersAsync()
    await failed
    expect(fetchMock.mock.calls.map(([, init]) => JSON.parse(init.body).name)).toEqual([rpc, rpc, rpc])
  })
})
