import { describe, expect, it } from 'vitest'
import { aggregateBuildOutcomes, computeSuccessRateSeries, emptyBuildSeries, formatBuildDuration, overallSuccessRate, successAndFinishedPerDay, successRateAxisMin, summarizeBuilds } from '../src/services/buildCharts'

function row(overrides: Partial<Parameters<typeof summarizeBuilds>[0][number]> = {}) {
  return {
    app_id: 'com.example.one',
    status: 'succeeded',
    created_at: '2026-10-01T10:00:00.000Z',
    started_at: '2026-10-01T10:01:00.000Z',
    completed_at: '2026-10-01T10:06:00.000Z',
    runner_wait_seconds: 60,
    ...overrides,
  }
}

describe('summarizeBuilds', () => {
  it('returns empty totals without rows', () => {
    const { totals, apps } = summarizeBuilds([])
    expect(apps).toEqual([])
    expect(totals).toEqual({ total: 0, succeeded: 0, failed: 0, inProgress: 0, successRate: null, avgDurationSeconds: null, avgWaitSeconds: null })
  })

  it('aggregates org totals and a per-app breakdown sorted by volume', () => {
    const { totals, apps } = summarizeBuilds([
      row(),
      row({ status: 'failed', completed_at: '2026-10-01T10:04:00.000Z', runner_wait_seconds: 0 }),
      row({ status: 'running', completed_at: null, created_at: '2026-10-02T10:00:00.000Z' }),
      row({ app_id: 'com.example.two', status: 'completed', runner_wait_seconds: 120 }),
      row({ status: 'pending', started_at: null, completed_at: null, runner_wait_seconds: 0 }),
    ])

    expect(totals.total).toBe(5)
    expect(totals.succeeded).toBe(2)
    expect(totals.failed).toBe(1)
    expect(totals.inProgress).toBe(2)
    expect(totals.successRate).toBeCloseTo((2 / 3) * 100)
    // Finished runs: 300s, 180s, 300s
    expect(totals.avgDurationSeconds).toBe(260)
    // Started runs only: 60, 0, 60, 120 (pending row has not started)
    expect(totals.avgWaitSeconds).toBe(60)

    expect(apps.map(app => app.appId)).toEqual(['com.example.one', 'com.example.two'])
    expect(apps[0]).toMatchObject({ total: 4, succeeded: 1, failed: 1, inProgress: 2, successRate: 50, lastBuildAt: '2026-10-02T10:00:00.000Z' })
    expect(apps[1]).toMatchObject({ total: 1, succeeded: 1, failed: 0, successRate: 100, avgDurationSeconds: 300 })
  })
})

describe('formatBuildDuration', () => {
  it('formats compact durations', () => {
    expect(formatBuildDuration(null)).toBe('-')
    expect(formatBuildDuration(45.4)).toBe('45s')
    expect(formatBuildDuration(200)).toBe('3m 20s')
    expect(formatBuildDuration(3900)).toBe('1h 05m')
  })
})

describe('build success rate', () => {
  it('rates each day from its finished builds and skips days without any', () => {
    const { rates, counts } = computeSuccessRateSeries([1, 0, 3, 0], [2, 0, 3, 1], false, 5, 3)
    expect(rates).toEqual([50, null, 100, 0, null])
    expect(counts).toEqual([2, null, 3, 1, null])
  })

  it('accumulates succeeded and finished builds in cumulative mode', () => {
    const { rates, counts } = computeSuccessRateSeries([1, 0, 3], [2, 0, 4], true, 3, 2)
    expect(rates).toEqual([50, 50, (4 / 6) * 100])
    expect(counts).toEqual([2, 2, 6])
  })

  it('adds platforms and outcomes into succeeded and finished counts', () => {
    const series = emptyBuildSeries(2)
    series.ios_succeeded = [1, 0]
    series.android_succeeded = [2, 1]
    series.ios_failed = [1, 0]
    series.android_failed = [0, 1]
    expect(successAndFinishedPerDay(series)).toEqual({
      ios: { succeeded: [1, 0], finished: [2, 0] },
      android: { succeeded: [2, 1], finished: [2, 2] },
      succeeded: [3, 1],
      finished: [4, 2],
    })
  })

  it('zooms the axis to the lowest rate on a 10% step', () => {
    expect(successRateAxisMin([null, 56, 90, null])).toBe(50)
    expect(successRateAxisMin([100, 100])).toBe(90)
    expect(successRateAxisMin([3])).toBe(0)
    expect(successRateAxisMin([null])).toBe(0)
  })

  it('has no overall rate until a build finished', () => {
    expect(overallSuccessRate([0, 0], [0, 0])).toBeNull()
    expect(overallSuccessRate([3, 1], [4, 2])).toBeCloseTo((4 / 6) * 100)
  })

  it('counts terminal builds per platform and every triggered build', () => {
    const window = { windowStart: new Date('2026-12-01T00:00:00.000Z'), startISO: '', endISO: '', dayCount: 2 }
    const { series, dailyTriggered } = aggregateBuildOutcomes([
      { created_at: '2026-12-01T10:00:00.000Z', platform: 'ios', status: 'succeeded' },
      { created_at: '2026-12-01T11:00:00.000Z', platform: 'android', status: 'failed' },
      { created_at: '2026-12-02T09:00:00.000Z', platform: 'ios', status: 'running' },
      { created_at: '2026-11-20T09:00:00.000Z', platform: 'ios', status: 'succeeded' },
    ], window)
    expect(dailyTriggered).toEqual([2, 1])
    expect(series.ios_succeeded).toEqual([1, 0])
    expect(series.android_failed).toEqual([1, 0])
  })
})
