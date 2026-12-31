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

  it.concurrent('scales the refresh completion timeout with staggered org app count', async () => {
    const {
      CHART_REFRESH_STALE_MS,
      CHART_REFRESH_TIMEOUT_MS,
      getChartRefreshTimeoutMs,
      isChartRefreshInProgress,
      shouldAutoRequestChartRefresh,
    } = await import('../src/services/dashboardRefresh.ts')

    expect(CHART_REFRESH_STALE_MS).toBe(5 * 60 * 1000)
    expect(getChartRefreshTimeoutMs(1)).toBe(CHART_REFRESH_TIMEOUT_MS)
    expect(getChartRefreshTimeoutMs(10)).toBe(CHART_REFRESH_TIMEOUT_MS)
    expect(getChartRefreshTimeoutMs(11)).toBe(CHART_REFRESH_TIMEOUT_MS + 60_000)
    expect(getChartRefreshTimeoutMs(70)).toBe(CHART_REFRESH_TIMEOUT_MS + 6 * 60_000)
    expect(getChartRefreshTimeoutMs(100)).toBe(CHART_REFRESH_TIMEOUT_MS + 9 * 60_000)
    expect(getChartRefreshTimeoutMs(150)).toBe(CHART_REFRESH_TIMEOUT_MS + 14 * 60_000)

    const timeout100 = getChartRefreshTimeoutMs(100)
    const requestedAt = '2026-04-22T12:00:00'
    expect(isChartRefreshInProgress(requestedAt, null, Date.parse('2026-04-22T12:09:00.000Z'), timeout100)).toBe(true)
    expect(shouldAutoRequestChartRefresh('2026-04-22T11:50:00', requestedAt, Date.parse('2026-04-22T12:09:00.000Z'), timeout100)).toBe(false)
    expect(isChartRefreshInProgress(requestedAt, null, Date.parse('2026-04-22T12:14:11.000Z'), timeout100)).toBe(false)
    expect(shouldAutoRequestChartRefresh('2026-04-22T11:50:00', requestedAt, Date.parse('2026-04-22T12:14:11.000Z'), timeout100)).toBe(true)
  })

  it.concurrent('extends timeout and poll deadline from backend scheduled_until', async () => {
    const {
      CHART_REFRESH_TIMEOUT_MS,
      getChartRefreshPollDeadlineMs,
      getChartRefreshTimeoutMs,
    } = await import('../src/services/dashboardRefresh.ts')

    const requestedAt = '2026-04-22T12:00:00'
    const scheduled15m = '2026-04-22T12:15:00'
    expect(getChartRefreshTimeoutMs(1, requestedAt, scheduled15m)).toBe(15 * 60_000 + CHART_REFRESH_TIMEOUT_MS)
    expect(getChartRefreshTimeoutMs(1, requestedAt, '2026-04-22T11:59:00')).toBe(CHART_REFRESH_TIMEOUT_MS)
    expect(getChartRefreshTimeoutMs(100, requestedAt, '2026-04-22T12:02:00')).toBe(CHART_REFRESH_TIMEOUT_MS + 9 * 60_000)

    const timeout15m = getChartRefreshTimeoutMs(1, requestedAt, scheduled15m)
    const pollStartedMidWait = Date.parse('2026-04-22T12:10:00.000Z')
    expect(getChartRefreshPollDeadlineMs(pollStartedMidWait, timeout15m, requestedAt)).toBe(
      Date.parse('2026-04-22T12:15:00.000Z') + CHART_REFRESH_TIMEOUT_MS,
    )
    expect(getChartRefreshPollDeadlineMs(pollStartedMidWait, CHART_REFRESH_TIMEOUT_MS, null)).toBe(
      pollStartedMidWait + CHART_REFRESH_TIMEOUT_MS,
    )
    const scheduled30m = '2026-04-22T12:30:00'
    const timeout30m = getChartRefreshTimeoutMs(1, requestedAt, scheduled30m)
    expect(getChartRefreshPollDeadlineMs(Date.parse('2026-04-22T12:20:00.000Z'), timeout30m, requestedAt)).toBe(
      Date.parse('2026-04-22T12:35:10.000Z'),
    )
  })

  it.concurrent('waits for the org cache timestamp to reach the refresh request timestamp', async () => {
    const { isOrgCacheReadyForRefresh } = await import('../src/services/dashboardRefresh.ts')

    expect(isOrgCacheReadyForRefresh('2026-04-22T12:10:00', '2026-04-22T12:09:30')).toBe(true)
    expect(isOrgCacheReadyForRefresh('2026-04-22T12:09:00', '2026-04-22T12:09:30')).toBe(false)
    expect(isOrgCacheReadyForRefresh(null, '2026-04-22T12:09:30')).toBe(false)
    expect(isOrgCacheReadyForRefresh('2026-04-22T12:09:00', null)).toBe(true)
  })
})
