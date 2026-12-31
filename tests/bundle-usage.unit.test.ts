import { afterEach, describe, expect, it, vi } from 'vitest'
import { bundleUsageTestUtils } from '../backend/functions/_backend/public/statistics/index.ts'

describe('bundle usage helpers', () => {
  it('generateDateLabels builds an inclusive range', () => {
    // Use dates in the past that won't be affected by "today" capping
    const labels = bundleUsageTestUtils.generateDateLabels(
      new Date('2024-10-24T12:00:00Z'),
      new Date('2024-11-02T23:59:59Z'),
    )

    expect(labels).toEqual([
      '2024-10-24',
      '2024-10-25',
      '2024-10-26',
      '2024-10-27',
      '2024-10-28',
      '2024-10-29',
      '2024-10-30',
      '2024-10-31',
      '2024-11-01',
      '2024-11-02',
    ])
  })

  it('fillMissingDailyData carries forward the previous day when a full day has no data', () => {
    const sourceDatasets = [
      { label: 'v1', data: [10, 0, 0] },
      { label: 'v2', data: [20, 0, 0] },
    ]
    // Use dates in the past to avoid "today" special handling
    const labels = ['2024-10-24', '2024-10-25', '2024-10-26']

    const result = bundleUsageTestUtils.fillMissingDailyData(sourceDatasets, labels)

    expect(result).toEqual([
      { label: 'v1', data: [10, 10, 10] },
      { label: 'v2', data: [20, 20, 20] },
    ])

    // ensure original references are untouched
    expect(sourceDatasets).toEqual([
      { label: 'v1', data: [10, 0, 0] },
      { label: 'v2', data: [20, 0, 0] },
    ])
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('fillMissingDailyData preserves zeros for recent dates that may still be accumulating', () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2024-11-02T12:00:00Z'))
    // Use today's date to test the "skip filling for today" behavior
    const today = '2024-11-02'
    const yesterday = '2024-11-01'

    const sourceDatasets = [
      { label: 'v1', data: [10, 0] },
      { label: 'v2', data: [20, 0] },
    ]
    const labels = [yesterday, today]

    const result = bundleUsageTestUtils.fillMissingDailyData(sourceDatasets, labels)

    // Today's zero should be preserved (not filled forward)
    expect(result[0].data[1]).toBe(0)
    expect(result[1].data[1]).toBe(0)
  })

  it('buildDailyReportedCountsByName aggregates daily get counts by version', () => {
    const usage = [
      { date: '2024-10-24', app_id: 'app', version_name: '1.0.0', get: 3, install: 0, uninstall: 0 },
      { date: '2024-10-24', app_id: 'app', version_name: '1.1.0', get: 2, install: 0, uninstall: 0 },
      { date: '2024-10-25', app_id: 'app', version_name: '1.0.0', get: 1, install: 0, uninstall: 0 },
      { date: '2024-10-25', app_id: 'app', version_name: '1.1.0', get: 4, install: 0, uninstall: 0 },
    ]
    const dates = ['2024-10-24', '2024-10-25']
    const versions = ['1.0.0', '1.1.0']

    const counts = bundleUsageTestUtils.buildDailyReportedCountsByName(usage as any, dates, versions)
    expect(counts).toEqual({
      '2024-10-24': { '1.0.0': 3, '1.1.0': 2 },
      '2024-10-25': { '1.0.0': 1, '1.1.0': 4 },
    })
  })

  it('fillMissingDailyCounts carries forward historical zero days', () => {
    const versions = ['1.0.0', '1.1.0']
    const dates = ['2024-10-24', '2024-10-25', '2024-10-26']
    const counts = {
      '2024-10-24': { '1.0.0': 3, '1.1.0': 2 },
      '2024-10-25': { '1.0.0': 0, '1.1.0': 0 },
      '2024-10-26': { '1.0.0': 1, '1.1.0': 4 },
    }

    const filled = bundleUsageTestUtils.fillMissingDailyCounts(counts as any, dates, versions, '2024-11-01')
    expect(filled['2024-10-25']).toEqual({ '1.0.0': 3, '1.1.0': 2 })
  })

  it('convertCountsToPercentagesByName converts daily counts into 0-100 share', () => {
    const counts = {
      '2024-10-24': { '1.0.0': 3, '1.1.0': 2 },
      '2024-10-25': { '1.0.0': 1, '1.1.0': 4 },
    }
    const dates = ['2024-10-24', '2024-10-25']
    const versions = ['1.0.0', '1.1.0']

    const percentages = bundleUsageTestUtils.convertCountsToPercentagesByName(counts as any, dates, versions)
    expect(percentages['2024-10-24']['1.0.0']).toBe(60)
    expect(percentages['2024-10-24']['1.1.0']).toBe(40)
    expect(percentages['2024-10-25']['1.0.0']).toBe(20)
    expect(percentages['2024-10-25']['1.1.0']).toBe(80)
  })

  it('convertCountsToPercentagesByName keeps rounded totals at exactly 100', () => {
    const counts = {
      '2024-10-24': { '1.0.0': 1, '1.1.0': 1, '1.2.0': 1 },
    }
    const dates = ['2024-10-24']
    const versions = ['1.0.0', '1.1.0', '1.2.0']

    const percentages = bundleUsageTestUtils.convertCountsToPercentagesByName(counts as any, dates, versions)
    const total = versions.reduce((sum, version) => sum + percentages['2024-10-24'][version], 0)

    expect(total).toBeCloseTo(100, 5)
  })

  it('getLatestDayVersionShare returns top version share from latest day with data', () => {
    const versions = ['1.0.0', '1.1.0']
    const dates = ['2024-10-24', '2024-10-25']
    const counts = {
      '2024-10-24': { '1.0.0': 3, '1.1.0': 2 },
      '2024-10-25': { '1.0.0': 0, '1.1.0': 5 },
    }

    const latest = bundleUsageTestUtils.getLatestDayVersionShare(versions, dates, counts as any)
    expect(latest.name).toBe('1.1.0')
    expect(latest.percentage).toBe(100)
  })
})

describe('bundle usage chart parity', () => {
  const utils = bundleUsageTestUtils
  const from = new Date('2024-01-01T22:00:00Z')
  const labels = utils.generateDateLabels(from, new Date('2025-02-04'))
  const context = {} as Parameters<typeof utils.getBundleUsage>[0]
  type Row = { date: string, version_name: string, get: number | null }

  afterEach(() => {
    vi.useRealTimers()
  })

  async function check(rows: Row[], days: number, latest = true) {
    // Reconstruct the original response with the shared dense helpers.
    const dates = labels.slice(0, days)
    const versions = [...new Set(rows.map(row => row.version_name).filter(Boolean))]
    const counts = utils.buildDailyReportedCountsByName(rows, dates, versions)
    const filled = utils.fillMissingDailyCounts(counts, dates, versions)
    const percentages = utils.convertCountsToPercentagesByName(filled, dates, versions)
    const active = utils.getActiveVersionsByName(versions, filled)
    const datasets = utils.createDatasetsByName(active, dates, percentages, filled)
    const top = utils.getLatestDayVersionShare(active, dates, filled)
    const expected = {
      labels: dates,
      datasets,
      ...(latest && { latestVersion: { name: top.name, percentage: top.percentage.toFixed(1) } }),
    }
    const to = new Date(dates.at(-1) ?? '2023-12-31')
    const db = vi.fn().mockResolvedValue(rows)
    const result = await utils.getBundleUsage(context, 'demo', from, to, latest, db)
    expect(result).toStrictEqual({ data: expected, error: null })
  }

  it('keeps global rounding and latest ties, duplicate counts, and the UTC today boundary', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2024-01-05T00:01:00Z'))
    const rows = [
      { date: labels[0], version_name: '10', get: null },
      { date: labels[0], version_name: '', get: 77 },
      { date: labels[1], version_name: '2', get: 2 },
      { date: labels[1], version_name: 'constructor', get: 2 },
      { date: labels[1], version_name: '10', get: 0.6 },
      { date: labels[1], version_name: '10', get: 0.6 },
      { date: labels[2], version_name: 'never', get: -10 },
      { date: labels[3], version_name: '2', get: 0 },
      { date: labels[8], version_name: 'outside', get: 1 },
    ]
    await check(rows, 7)
    await check(rows, 7, false)
    await check([...rows, { date: labels[4], version_name: 'toString', get: 1 }], 7)
    await check([...rows, { date: labels[1], version_name: '__proto__', get: 1 }], 7)
  })

  it('preserves a dense month including days where just one series is inactive', async () => {
    const rows = labels.slice(0, 30).flatMap((date, index) =>
      Array.from({ length: 20 }, (_, version) => ({
        date,
        version_name: `1.0.${version}`,
        get: (version + index) % 20,
      })),
    )
    await check(rows, 30)
    await check(rows.filter(row => row.version_name === '1.0.0'), 30)
  })

  it('handles empty, reversed and zero-only ranges', async () => {
    await check([], 7)
    await check([{ date: labels[0], version_name: '1', get: 1 }], 0)
    await check([{ date: labels[0], version_name: '1', get: 0 }], 7)
  })

  it('matches seeded sparse and dense inputs with shuffled day and version order', async () => {
    let seed = 123456
    function random(limit: number) {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
      return Math.floor(seed / 2 ** 32 * limit)
    }
    const counts = [null, 0, -1, 0.4, 0.5, 1, 2, 3, 10, 999999]
    for (let trial = 0; trial < 60; trial++) {
      const days = 1 + random(30)
      const versions = 1 + random(25)
      const rows = Array.from({ length: random(500) }, () => ({
        date: labels[random(days)],
        version_name: `v${random(versions)}`,
        get: counts[random(counts.length)],
      }))
      await check(rows, days, trial % 2 === 0)
    }
  })

  it('matches a year of sparse reports at the 1000-row query cap', async () => {
    const rows = Array.from({ length: 1000 }, (_, index) => ({
      date: labels[Math.floor(index * 365 / 1000)],
      version_name: `v${index % 500}`,
      get: index + 1,
    }))
    await check(rows, 365, false)
  })

  it('returns the original query error without constructing a chart', async () => {
    const error = Object.assign(new Error('query failed'), { code: '42501' })
    const db = vi.fn().mockRejectedValue(error)
    expect(await utils.getBundleUsage(context, 'demo', from, from, true, db)).toEqual({ data: null, error })
    expect(db).toHaveBeenCalledTimes(1)
  })
})
