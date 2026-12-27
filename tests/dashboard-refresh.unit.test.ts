import { describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  useConsole: vi.fn(),
}))

vi.mock('~/services/console', () => ({
  useConsole: mocks.useConsole,
}))

describe('dashboard refresh helpers', () => {
  it('reads organization refresh state through the protected RPC', async () => {
    const single = vi.fn().mockResolvedValue({
      data: {
        stats_refresh_requested_at: '2026-04-22T12:09:30',
        stats_updated_at: '2026-04-22T12:10:00',
      },
      error: null,
    })
    const rpc = vi.fn().mockReturnValue({ single })
    mocks.useConsole.mockReturnValue({ rpc } as any)
    const { fetchOrgChartRefreshState } = await import('../src/services/dashboardRefresh.ts')

    await expect(fetchOrgChartRefreshState('org-id')).resolves.toEqual({
      stats_refresh_requested_at: '2026-04-22T12:09:30',
      stats_updated_at: '2026-04-22T12:10:00',
    })
    expect(rpc).toHaveBeenCalledWith('get_org_stats_refresh_state', { p_org_id: 'org-id' })
    expect(single).toHaveBeenCalledTimes(1)
  })

  it('reads only app publication when organization status returns no row', async () => {
    const maybeSingle = vi.fn().mockResolvedValue({ data: null, error: null })
    const single = vi.fn().mockResolvedValue({ data: { app_id: 'com.example.app', published_through: '2026-04-22T12:10:00' }, error: null })
    const rpc = vi.fn().mockReturnValue({ maybeSingle, single })
    mocks.useConsole.mockReturnValue({ rpc } as any)
    const { fetchOrgChartRefreshState } = await import('../src/services/dashboardRefresh.ts')
    expect(await fetchOrgChartRefreshState('org-id', undefined, 'com.example.app')).toEqual({
      appOnly: true, stats_updated_at: '2026-04-22T12:10:00', stats_refresh_requested_at: null,
    })
    expect(rpc).toHaveBeenLastCalledWith('get_app_chart_publication', { p_app_id: 'com.example.app' })
    single.mockResolvedValueOnce({ data: null, error: { code: 'CAPGO402' } })
    await expect(fetchOrgChartRefreshState('org-id', undefined, 'com.example.app')).rejects.toMatchObject({ code: 'CAPGO402' })
    single.mockClear()
    maybeSingle.mockResolvedValue({ data: null, error: { code: 'CAPGO402' } })
    await expect(fetchOrgChartRefreshState('org-id', undefined, 'com.example.app')).rejects.toMatchObject({ code: 'CAPGO402' })
    expect(single).not.toHaveBeenCalled()
  })

  it('passes cancellation to refresh submissions and status reads', async () => {
    const abortSignal = vi.fn()
    const single = vi.fn().mockResolvedValue({ data: { owner_org: 'org-id' }, error: null })
    mocks.useConsole.mockReturnValue({ rpc: () => ({ abortSignal, single }) })
    const { fetchAppChartRefreshState, fetchOrgChartRefreshState, requestAppChartRefresh, requestOrgChartRefresh } = await import('../src/services/dashboardRefresh.ts')
    const { signal } = new AbortController()
    await fetchAppChartRefreshState('com.example.app', signal)
    await fetchOrgChartRefreshState('org-id', signal)
    await requestAppChartRefresh('com.example.app', signal)
    await requestOrgChartRefresh('org-id', signal)
    expect(abortSignal.mock.calls).toEqual([[signal], [signal], [signal], [signal]])
  })

  it.concurrent('detects stale and in-progress refresh states from timestamp strings without timezone suffixes', async () => {
    const {
      isChartDataStale,
      isChartRefreshInProgress,
      parseDashboardRefreshTimestamp,
      shouldAutoRequestChartRefresh,
    } = await import('../src/services/dashboardRefresh.ts')

    const now = Date.parse('2026-04-22T12:10:00.000Z')

    expect(parseDashboardRefreshTimestamp('2026-04-22T12:00:00')).toBe(Date.parse('2026-04-22T12:00:00.000Z'))
    expect(isChartDataStale('2026-04-22T12:04:59', now)).toBe(true)
    expect(isChartDataStale('2026-04-22T12:05:01', now)).toBe(false)
    expect(isChartRefreshInProgress('2026-04-22T12:09:00', '2026-04-22T12:08:00', now)).toBe(true)
    expect(isChartRefreshInProgress('2026-04-22T12:08:00', '2026-04-22T12:09:00', now)).toBe(false)
    expect(isChartRefreshInProgress('2026-04-22T12:00:00', null, Date.parse('2026-04-22T12:05:11.000Z'))).toBe(false)
    expect(shouldAutoRequestChartRefresh('2026-04-22T12:04:59', null, now)).toBe(true)
    expect(shouldAutoRequestChartRefresh('2026-04-22T12:04:59', '2026-04-22T12:09:00', now)).toBe(false)
    expect(shouldAutoRequestChartRefresh('2026-04-22T11:59:59', '2026-04-22T12:00:00', Date.parse('2026-04-22T12:05:11.000Z'))).toBe(true)
  })

  it.concurrent('waits for the org cache timestamp to reach the refresh request timestamp', async () => {
    const { isOrgCacheReadyForRefresh } = await import('../src/services/dashboardRefresh.ts')

    expect(isOrgCacheReadyForRefresh('2026-04-22T12:10:00', '2026-04-22T12:09:30')).toBe(true)
    expect(isOrgCacheReadyForRefresh('2026-04-22T12:09:00', '2026-04-22T12:09:30')).toBe(false)
    expect(isOrgCacheReadyForRefresh(null, '2026-04-22T12:09:30')).toBe(false)
    expect(isOrgCacheReadyForRefresh('2026-04-22T12:09:00', null)).toBe(true)
  })
})
