import dayjs from 'dayjs'
import utc from 'dayjs/plugin/utc.js'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { statisticsTestUtils } from '../backend/functions/_backend/public/statistics/index.ts'

dayjs.extend(utc)

interface MetricRow {
  app_id: string
  date: string
  mau: number
  storage: number
  bandwidth: number
  build_time_unit: number
  get: number
  fail: number
  install: number
  uninstall: number
}

const fakeContext = { get: vi.fn(() => 'req-test-id') } as any

function makeRow(
  app_id: string,
  date: string,
  overrides: Partial<Omit<MetricRow, 'app_id' | 'date'>> = {},
): MetricRow {
  return {
    app_id,
    date,
    mau: 0,
    storage: 0,
    bandwidth: 0,
    build_time_unit: 0,
    get: 0,
    fail: 0,
    install: 0,
    uninstall: 0,
    ...overrides,
  }
}

/** Reference oracle mirroring the original dayjs-based assembleNormalStats semantics. */
function referenceAssembleNormalStats(params: {
  metricsByApp: Record<string, MetricRow[]>
  from: Date
  graphDays: number
  isDashboard: boolean
  includeBreakdown: boolean
  noAccumulate: boolean
}) {
  const { metricsByApp, from, graphDays, isDashboard, includeBreakdown, noAccumulate } = params
  const firstDay = dayjs(from).utc().startOf('day')
  const baseDay = dayjs(from).utc()
  const now = dayjs().utc()
  const todayEnd = now.utc().endOf('day')

  const accumulate = (values: number[]) =>
    values.reduce<number[]>((result, value) => {
      result.push(value + (result.at(-1) ?? 0))
      return result
    }, [])

  const buildSeries = (rows: MetricRow[]) => {
    let mau = Array.from({ length: graphDays }, () => 0)
    const byteHours = Array.from({ length: graphDays }, () => 0)
    let bandwidth = Array.from({ length: graphDays }, () => 0)
    let buildTime = Array.from({ length: graphDays }, () => 0)
    let gets = isDashboard ? Array.from({ length: graphDays }, () => 0) : []

    const sorted = rows.toSorted((a, b) => new Date(a.date).getTime() - new Date(b.date).getTime())
    for (const item of sorted) {
      if (!item.date)
        continue
      const dayNumber = dayjs.utc(item.date).startOf('day').diff(firstDay, 'day')
      if (!Number.isFinite(dayNumber) || dayNumber < 0 || dayNumber >= graphDays)
        continue
      mau[dayNumber] += item.mau
      byteHours[dayNumber] += Number(item.storage ?? 0)
      bandwidth[dayNumber] += item.bandwidth ?? 0
      buildTime[dayNumber] += item.build_time_unit ?? 0
      if (isDashboard)
        gets[dayNumber] += item.get
    }

    const levels = byteHours.map((value, index) => {
      const hours = Math.min(24, now.diff(firstDay.add(index, 'day'), 'hour', true))
      if (hours <= 0)
        return 0
      return Math.round(value / hours)
    })
    const storage = noAccumulate
      ? { storage: levels.map((v, idx) => idx === 0 ? v : v - levels[idx - 1]), storageByteHours: byteHours }
      : { storage: levels, storageByteHours: accumulate(byteHours) }

    if (!noAccumulate) {
      mau = accumulate(mau)
      bandwidth = accumulate(bandwidth)
      buildTime = accumulate(buildTime)
      if (isDashboard)
        gets = accumulate(gets)
    }

    return { mau, storage, bandwidth, buildTime, gets }
  }

  const allRows = Object.values(metricsByApp).flat()
  const globalSeries = buildSeries(allRows)
  const global = []
  for (let i = 0; i < graphDays; i++) {
    const day = baseDay.add(i, 'day')
    if (day.utc().startOf('day').isAfter(todayEnd))
      continue
    global.push({
      mau: globalSeries.mau[i],
      storage: globalSeries.storage.storage[i],
      storage_byte_hours: globalSeries.storage.storageByteHours[i],
      bandwidth: globalSeries.bandwidth[i],
      build_time_seconds: globalSeries.buildTime[i],
      get: isDashboard ? globalSeries.gets[i] : undefined,
      date: day.toISOString(),
    })
  }

  if (!includeBreakdown)
    return { data: global, error: null }

  const byApp = []
  for (const appId of Object.keys(metricsByApp)) {
    const appSeries = buildSeries(metricsByApp[appId])
    for (let i = 0; i < graphDays; i++) {
      const day = baseDay.add(i, 'day')
      if (day.utc().startOf('day').isAfter(todayEnd))
        continue
      byApp.push({
        app_id: appId,
        date: day.toISOString(),
        mau: appSeries.mau[i],
        storage: appSeries.storage.storage[i],
        storage_byte_hours: appSeries.storage.storageByteHours[i],
        bandwidth: appSeries.bandwidth[i],
        build_time_seconds: appSeries.buildTime[i],
        get: isDashboard ? appSeries.gets[i] : undefined,
      })
    }
  }

  return { data: { global, byApp }, error: null }
}

describe('assembleNormalStats parity and edge cases', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-01-05T06:30:00.000Z'))
  })

  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  it('matches reference output across all flag combinations with unsorted, duplicate, timezone-shifted, partial-today, and future dates', () => {
    const metricsByApp: Record<string, MetricRow[]> = {
      'com.example.alpha': [
        // Unsorted + out-of-range + empty date
        makeRow('com.example.alpha', '2026-01-05', { mau: 40, storage: 130, bandwidth: 400, build_time_unit: 4, get: 400 }),
        makeRow('com.example.alpha', '2026-01-02', { mau: 15, storage: 240, bandwidth: 150, build_time_unit: 2, get: 150 }),
        // Duplicates on 2026-01-02 using ISO Z and timezone offsets crossing UTC midnight
        makeRow('com.example.alpha', '2026-01-02T15:45:00.000Z', { mau: 5, storage: 120, bandwidth: 50, build_time_unit: 1, get: 50 }),
        makeRow('com.example.alpha', '2026-01-01T23:30:00-02:00', { mau: 7, storage: 96, bandwidth: 70, build_time_unit: 3, get: 70 }),
        makeRow('com.example.alpha', '2026-01-03T00:30:00+02:00', { mau: 3, storage: 24, bandwidth: 30, build_time_unit: 1, get: 30 }),
        // SQL space-separated UTC and naive timestamps
        makeRow('com.example.alpha', '2026-01-03 12:00:00+00', { mau: 25, storage: 720, bandwidth: 250, build_time_unit: 5, get: 250 }),
        makeRow('com.example.alpha', '2026-01-04 08:00:00', { mau: 30, storage: 960, bandwidth: 300, build_time_unit: 6, get: 300 }),
        // Future day inside graphDays (excluded from output)
        makeRow('com.example.alpha', '2026-01-06', { mau: 999, storage: 9999, bandwidth: 9999, build_time_unit: 99, get: 999 }),
        // Out of range before/after and blank
        makeRow('com.example.alpha', '2025-12-31', { mau: 999, storage: 9999, bandwidth: 9999, build_time_unit: 99, get: 999 }),
        makeRow('com.example.alpha', '2026-01-20', { mau: 999, storage: 9999, bandwidth: 9999, build_time_unit: 99, get: 999 }),
        makeRow('com.example.alpha', '', { mau: 999, storage: 9999, bandwidth: 9999, build_time_unit: 99, get: 999 }),
      ],
      'com.example.empty': [],
      'com.example.beta': [
        makeRow('com.example.beta', '2026-01-05T03:00:00Z', { mau: 12, storage: 65, bandwidth: 120, build_time_unit: 2, get: 80 }),
        makeRow('com.example.beta', '2026-01-01', { mau: 10, storage: 480, bandwidth: 100, build_time_unit: 1, get: 60 }),
      ],
    }

    const fromCases = [
      new Date('2026-01-01T00:00:00.000Z'),
      new Date('2026-01-01T14:30:15.123Z'),
      new Date('2026-01-10T00:00:00.000Z'), // entirely in the future
    ]

    for (const from of fromCases) {
      for (const includeBreakdown of [false, true]) {
        for (const noAccumulate of [false, true]) {
          for (const isDashboard of [false, true]) {
            const params = {
              metricsByApp,
              from,
              graphDays: 8,
              isDashboard,
              includeBreakdown,
              noAccumulate,
            }
            const actual = statisticsTestUtils.assembleNormalStats(fakeContext, params)
            const expected = referenceAssembleNormalStats(params)
            expect(actual).toEqual(expected)
            expect(JSON.stringify(actual)).toBe(JSON.stringify(expected))
          }
        }
      }
    }
  })

  it('handles exact UTC midnight on current day (0 elapsed hours -> 0 storage level)', () => {
    vi.setSystemTime(new Date('2026-01-03T00:00:00.000Z'))
    const from = new Date('2026-01-01T00:00:00.000Z')
    const params = {
      metricsByApp: {
        'com.example.midnight': [
          makeRow('com.example.midnight', '2026-01-01', { mau: 1, storage: 240 }),
          makeRow('com.example.midnight', '2026-01-03', { mau: 2, storage: 120 }),
        ],
      },
      from,
      graphDays: 4,
      isDashboard: false,
      includeBreakdown: true,
      noAccumulate: false,
    }

    const actual = statisticsTestUtils.assembleNormalStats(fakeContext, params)
    const expected = referenceAssembleNormalStats(params)
    expect(actual).toEqual(expected)
    expect(actual.data.global).toHaveLength(3)
    expect(actual.data.global[2].storage).toBe(0)
    expect(actual.data.global[2].storage_byte_hours).toBe(360)
  })

  it('handles metricDayNumber timezone offsets, leap days, rollover, and invalid strings', () => {
    const from = new Date('2028-02-27T12:00:00.000Z')
    expect(statisticsTestUtils.metricDayNumber('2028-02-27', from, 5)).toBe(0)
    expect(statisticsTestUtils.metricDayNumber('2028-02-29', from, 5)).toBe(2)
    expect(statisticsTestUtils.metricDayNumber('2028-03-01', from, 5)).toBe(3)
    expect(statisticsTestUtils.metricDayNumber('2028-02-28T23:30:00-02:00', from, 5)).toBe(2)
    expect(statisticsTestUtils.metricDayNumber('2028-02-28T00:30:00+02:00', from, 5)).toBe(0)
    expect(statisticsTestUtils.metricDayNumber('2028-02-27T00:30:00+02:00', from, 5)).toBeNull()
    expect(statisticsTestUtils.metricDayNumber('2028-02-30', from, 5)).toBe(3) // rolls over to 2028-03-01 like dayjs.utc
    expect(statisticsTestUtils.metricDayNumber('2028-02-28 10:00:00', from, 5)).toBe(1)
    expect(statisticsTestUtils.metricDayNumber('not-a-date', from, 5)).toBeNull()
  })

  it('emits zero sortedArrItem debug logs and handles a huge 500-app x 365-day account accurately', () => {
    vi.setSystemTime(new Date('2026-01-10T12:00:00.000Z'))
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {})

    const appCount = 500
    const graphDays = 365
    const from = new Date('2025-01-01T00:00:00.000Z')
    const fromStartMs = Date.UTC(2025, 0, 1)
    const dates = Array.from({ length: graphDays }, (_, i) =>
      new Date(fromStartMs + i * 86_400_000).toISOString().slice(0, 10))

    const metricsByApp: Record<string, MetricRow[]> = {}
    for (let a = 0; a < appCount; a++) {
      const appId = `com.example.huge.${String(a).padStart(4, '0')}`
      const rows: MetricRow[] = []
      // Insert in reverse order to exercise unsorted inputs at scale.
      for (let d = graphDays - 1; d >= 0; d--) {
        rows.push(makeRow(appId, dates[d], {
          mau: 2,
          storage: 24 * 100,
          bandwidth: 10,
          build_time_unit: 1,
          get: 5,
        }))
      }
      metricsByApp[appId] = rows
    }

    const result = statisticsTestUtils.assembleNormalStats(fakeContext, {
      metricsByApp,
      from,
      graphDays,
      isDashboard: true,
      includeBreakdown: true,
      noAccumulate: false,
    })

    expect(result.error).toBeNull()
    expect(logSpy).not.toHaveBeenCalled()
    expect(result.data.global).toHaveLength(graphDays)
    expect(result.data.byApp).toHaveLength(appCount * graphDays)

    // Day 0 totals: 500 apps * per-day values
    expect(result.data.global[0]).toEqual({
      date: '2025-01-01T00:00:00.000Z',
      mau: 1000,
      storage: 50_000,
      storage_byte_hours: 1_200_000,
      bandwidth: 5000,
      build_time_seconds: 500,
      get: 2500,
    })

    // Last day (day 364) accumulated totals: 365 * daily totals (storage stays average level)
    expect(result.data.global[graphDays - 1]).toEqual({
      date: '2025-12-31T00:00:00.000Z',
      mau: 1000 * graphDays,
      storage: 50_000,
      storage_byte_hours: 1_200_000 * graphDays,
      bandwidth: 5000 * graphDays,
      build_time_seconds: 500 * graphDays,
      get: 2500 * graphDays,
    })

    // Verify per-app ordering and values for first and last app
    expect(result.data.byApp[0]).toEqual({
      app_id: 'com.example.huge.0000',
      date: '2025-01-01T00:00:00.000Z',
      mau: 2,
      storage: 100,
      storage_byte_hours: 2400,
      bandwidth: 10,
      build_time_seconds: 1,
      get: 5,
    })
    expect(result.data.byApp[appCount * graphDays - 1]).toEqual({
      app_id: 'com.example.huge.0499',
      date: '2025-12-31T00:00:00.000Z',
      mau: 2 * graphDays,
      storage: 100,
      storage_byte_hours: 2400 * graphDays,
      bandwidth: 10 * graphDays,
      build_time_seconds: graphDays,
      get: 5 * graphDays,
    })
  })
})
