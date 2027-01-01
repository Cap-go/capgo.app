import { describe, expect, it, vi } from 'vitest'
import { addUtcDays, normalizeToUtcStartOfDay } from '../src/services/date'
import {
  filterDailySeriesToBillingPeriod,
  resolveDashboardDailySeriesWindow,
} from '../src/utils/chartOptimizations'

const DAY_MS = 86_400_000

/** Reference implementation using Date allocations to verify exact parity. */
function referenceFilterDailySeriesToBillingPeriod(fullData: number[], seriesStart: Date, billingStart: Date) {
  const currentDate = normalizeToUtcStartOfDay()
  const cycleStart = normalizeToUtcStartOfDay(billingStart)

  if (Number.isNaN(cycleStart.getTime()) || cycleStart.getTime() > currentDate.getTime())
    return { data: [] as number[] }

  const currentBillingDay = Math.floor((currentDate.getTime() - cycleStart.getTime()) / DAY_MS) + 1
  const billingData = Array.from({ length: currentBillingDay }).fill(0) as number[]
  const windowStart = normalizeToUtcStartOfDay(seriesStart)

  for (let i = 0; i < fullData.length; i++) {
    const dataDate = addUtcDays(windowStart, i)
    if (dataDate.getTime() < cycleStart.getTime() || dataDate.getTime() > currentDate.getTime())
      continue
    const billingIndex = Math.floor((dataDate.getTime() - cycleStart.getTime()) / DAY_MS)
    if (billingIndex >= 0 && billingIndex < currentBillingDay)
      billingData[billingIndex] = fullData[i] ?? 0
  }

  return { data: billingData }
}

describe('chart optimizations billing window', () => {
  it('uses elapsed UTC days across month-length boundaries', () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-04-01T12:00:00.000Z'))

    try {
      const billingStart = new Date('2026-03-30T00:00:00.000Z')
      const seriesStart = new Date('2026-03-03T00:00:00.000Z')
      const fullData = Array.from({ length: 30 }).fill(0) as number[]
      // Index for March 30, 31, April 1 relative to seriesStart (Mar 3)
      fullData[27] = 1
      fullData[28] = 2
      fullData[29] = 3

      const { data } = filterDailySeriesToBillingPeriod(fullData, seriesStart, billingStart)
      expect(data).toHaveLength(3)
      expect(data).toEqual([1, 2, 3])
    }
    finally {
      vi.useRealTimers()
    }
  })

  it.concurrent('starts billing fetch windows at the cycle anchor for 31-day cycles', () => {
    const now = new Date('2026-03-31T15:00:00.000Z')
    const billingStart = new Date('2026-03-01T00:00:00.000Z')
    const window = resolveDashboardDailySeriesWindow(true, billingStart, now)

    expect(window.seriesStart.toISOString()).toBe('2026-03-01T00:00:00.000Z')
    expect(window.dayCount).toBe(31)
    expect(window.exclusiveEnd.toISOString()).toBe('2026-04-01T00:00:00.000Z')
  })

  it.concurrent('keeps trailing 30 days when not using billing period', () => {
    const now = new Date('2026-03-31T15:00:00.000Z')
    const billingStart = new Date('2026-03-01T00:00:00.000Z')
    const window = resolveDashboardDailySeriesWindow(false, billingStart, now)

    expect(window.seriesStart.toISOString()).toBe('2026-03-02T00:00:00.000Z')
    expect(window.dayCount).toBe(30)
  })

  it('matches reference Date arithmetic across leap years, year boundaries, DST transitions, and edge clamps', () => {
    vi.useFakeTimers()
    try {
      const scenarios: Array<{
        name: string
        now: string
        seriesStart: Date
        billingStart: Date
        fullData: number[]
      }> = [
        {
          name: 'leap year Feb 29 crossing',
          now: '2024-03-02T23:59:59.999Z',
          seriesStart: new Date('2024-02-26T18:30:00.000Z'),
          billingStart: new Date('2024-02-28T09:15:00.000Z'),
          fullData: [10, 20, 30, 40, 50, 60, 70],
        },
        {
          name: 'year rollover Dec -> Jan',
          now: '2026-01-03T00:00:00.001Z',
          seriesStart: new Date('2025-12-28T23:59:59.000Z'),
          billingStart: new Date('2025-12-30T00:00:00.000Z'),
          fullData: [1, 2, 3, 4, 5, 6, 7, 8, 9],
        },
        {
          name: 'US/EU spring-forward DST window',
          now: '2026-03-31T14:00:00.000Z',
          seriesStart: new Date('2026-03-01T00:00:00.000Z'),
          billingStart: new Date('2026-03-05T12:00:00.000Z'),
          fullData: Array.from({ length: 35 }, (_, i) => i + 1),
        },
        {
          name: 'fall-back DST window with seriesStart after billingStart',
          now: '2026-11-05T06:00:00.000Z',
          seriesStart: new Date('2026-10-28T00:00:00.000Z'),
          billingStart: new Date('2026-10-24T00:00:00.000Z'),
          fullData: [5, 6, 7, 8, 9],
        },
        {
          name: 'future billingStart returns empty',
          now: '2026-04-01T12:00:00.000Z',
          seriesStart: new Date('2026-03-01T00:00:00.000Z'),
          billingStart: new Date('2026-04-02T00:00:00.000Z'),
          fullData: [1, 2, 3],
        },
        {
          name: 'invalid billingStart returns empty',
          now: '2026-04-01T12:00:00.000Z',
          seriesStart: new Date('2026-03-01T00:00:00.000Z'),
          billingStart: new Date('invalid'),
          fullData: [1, 2, 3],
        },
        {
          name: 'invalid seriesStart returns zero-filled billing window',
          now: '2026-04-03T12:00:00.000Z',
          seriesStart: new Date('invalid'),
          billingStart: new Date('2026-04-01T00:00:00.000Z'),
          fullData: [1, 2, 3],
        },
        {
          name: 'series completely before billingStart',
          now: '2026-04-10T12:00:00.000Z',
          seriesStart: new Date('2026-03-01T00:00:00.000Z'),
          billingStart: new Date('2026-04-05T00:00:00.000Z'),
          fullData: [1, 2, 3, 4, 5],
        },
        {
          name: 'series completely after today',
          now: '2026-04-10T12:00:00.000Z',
          seriesStart: new Date('2026-04-15T00:00:00.000Z'),
          billingStart: new Date('2026-04-05T00:00:00.000Z'),
          fullData: [1, 2, 3],
        },
        {
          name: 'full 366-day leap-year billing cycle with undefined holes',
          now: '2024-12-31T23:00:00.000Z',
          seriesStart: new Date('2024-01-01T00:00:00.000Z'),
          billingStart: new Date('2024-01-01T00:00:00.000Z'),
          fullData: Array.from({ length: 370 }, (_, i) => (i % 17 === 0 ? (undefined as unknown as number) : i)),
        },
      ]

      for (const scenario of scenarios) {
        vi.setSystemTime(new Date(scenario.now))
        const actual = filterDailySeriesToBillingPeriod(scenario.fullData, scenario.seriesStart, scenario.billingStart)
        const expected = referenceFilterDailySeriesToBillingPeriod(scenario.fullData, scenario.seriesStart, scenario.billingStart)
        expect(actual, scenario.name).toEqual(expected)
      }
    }
    finally {
      vi.useRealTimers()
    }
  })
})
