import { describe, expect, it } from 'vitest'
import { parseCronExpression } from '../supabase/functions/_backend/utils/cron.ts'

describe('parseCronExpression', () => {
  it('computes the next date for every cron expression used in notifications', () => {
    const base = new Date(2026, 5, 3, 12, 30, 45) // Wed Jun 3 2026 12:30:45 local

    const everyMinute = parseCronExpression('* * * * *').getNextDate(base)
    expect(everyMinute).toEqual(new Date(2026, 5, 3, 12, 31, 0))

    const daily = parseCronExpression('0 0 * * *').getNextDate(base)
    expect(daily).toEqual(new Date(2026, 5, 4, 0, 0, 0))

    const weeklySunday = parseCronExpression('0 0 * * 0').getNextDate(base)
    expect(weeklySunday).toEqual(new Date(2026, 5, 7, 0, 0, 0))

    const weeklyMonday = parseCronExpression('0 0 * * 1').getNextDate(base)
    expect(weeklyMonday).toEqual(new Date(2026, 5, 8, 0, 0, 0))

    const monthly = parseCronExpression('0 0 1 * *').getNextDate(base)
    expect(monthly).toEqual(new Date(2026, 6, 1, 0, 0, 0))
  })

  it('supports steps, ranges, lists, aliases, Sunday=7, and nicknames', () => {
    const base = new Date(2026, 0, 1, 10, 2, 0)
    expect(parseCronExpression('*/15 * * * *').getNextDate(base)).toEqual(new Date(2026, 0, 1, 10, 15, 0))
    expect(parseCronExpression('0 9-17/2 * * mon-fri').getNextDate(new Date(2026, 0, 2, 10, 0, 0))).toEqual(new Date(2026, 0, 2, 11, 0, 0))
    expect(parseCronExpression('0 0 * * 7').getNextDate(new Date(2026, 5, 3, 12, 0, 0))).toEqual(new Date(2026, 5, 7, 0, 0, 0))
    expect(parseCronExpression('0 0 * * sun-tue').getNextDate(new Date(2026, 5, 3, 12, 0, 0))).toEqual(new Date(2026, 5, 7, 0, 0, 0))
    expect(parseCronExpression('5,20 12 * * *').getNextDate(new Date(2026, 5, 3, 12, 5, 0))).toEqual(new Date(2026, 5, 3, 12, 20, 0))
    expect(parseCronExpression('@daily').getNextDate(new Date(2026, 5, 3, 12, 0, 0))).toEqual(new Date(2026, 5, 4, 0, 0, 0))
    expect(parseCronExpression('0 0 15 jan,dec *').getNextDate(new Date(2026, 11, 16, 0, 0, 0))).toEqual(new Date(2027, 0, 15, 0, 0, 0))
  })

  it('handles leap years, year rollover, whitespace, and DOM+DOW OR semantics', () => {
    expect(parseCronExpression('0 0 29 2 *').getNextDate(new Date(2026, 0, 1, 0, 0, 0))).toEqual(new Date(2028, 1, 29, 0, 0, 0))
    // Century non-leap year 2100 requires searching more than 5 years.
    expect(parseCronExpression('0 0 29 2 *').getNextDate(new Date(2096, 2, 1, 0, 0, 0))).toEqual(new Date(2104, 1, 29, 0, 0, 0))
    expect(parseCronExpression('0 0 1 1 *').getNextDate(new Date(2026, 11, 31, 23, 59, 0))).toEqual(new Date(2027, 0, 1, 0, 0, 0))
    // Tab-separated and multi-whitespace expressions are valid cron syntax.
    expect(parseCronExpression('0\t9\t*\t*\t*').getNextDate(new Date(2026, 5, 3, 8, 0, 0))).toEqual(new Date(2026, 5, 3, 9, 0, 0))
    // 2026-06-03 is Wednesday; 2026-06-07 is Sunday (DOW=0); DOM=15 is later -> Sunday wins (OR)
    expect(parseCronExpression('0 0 15 * 0').getNextDate(new Date(2026, 5, 3, 12, 0, 0))).toEqual(new Date(2026, 5, 7, 0, 0, 0))
    // 2026-06-08 is Monday; DOM=10 is Wednesday -> DOM wins (OR)
    expect(parseCronExpression('0 0 10 * 0').getNextDate(new Date(2026, 5, 8, 12, 0, 0))).toEqual(new Date(2026, 5, 10, 0, 0, 0))
    // Explicit full-range day (1-31) retains OR semantics with weekday (runs every day, not only Mondays).
    expect(parseCronExpression('0 0 1-31 * 1').getNextDate(new Date(2026, 5, 3, 12, 0, 0))).toEqual(new Date(2026, 5, 4, 0, 0, 0))
    // Wildcard step */1 behaves like * (runs only on Mondays when weekday is restricted).
    expect(parseCronExpression('0 0 */1 * 1').getNextDate(new Date(2026, 5, 3, 12, 0, 0))).toEqual(new Date(2026, 5, 8, 0, 0, 0))
  })

  it('throws on invalid cron expressions', () => {
    expect(() => parseCronExpression('not a cron')).toThrow()
    expect(() => parseCronExpression('60 * * * *')).toThrow()
    expect(() => parseCronExpression('0 24 * * *')).toThrow()
    expect(() => parseCronExpression('0 0 32 * *')).toThrow()
    expect(() => parseCronExpression('0 0 * 13 *')).toThrow()
    expect(() => parseCronExpression('0 0 * * 8')).toThrow()
    expect(() => parseCronExpression('*/0 * * * *')).toThrow()
    expect(() => parseCronExpression('5-2 * * * *')).toThrow()
    expect(() => parseCronExpression('0 0 31 2 *').getNextDate(new Date(2026, 0, 1, 0, 0, 0))).toThrow('No valid next date was found.')
    expect(() => parseCronExpression(123 as unknown as string)).toThrow(TypeError)
  })
})
