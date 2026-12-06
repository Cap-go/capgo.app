import { describe, expect, it } from 'vitest'
import { atCyclePace, cycleUsagePaceFactor, PACE_MIN_ELAPSED_DAYS } from '../supabase/functions/shared/plan-usage-pace.ts'

const CYCLE_START = '2026-12-01T00:00:00Z'
const CYCLE_END = '2026-12-31T00:00:00Z'

describe('cycleUsagePaceFactor', () => {
  it('scales a week of usage to the whole 30-day cycle', () => {
    // Day 7 of the cycle (Dec 1 to Dec 7 inclusive).
    expect(cycleUsagePaceFactor(CYCLE_START, CYCLE_END, Date.parse('2026-12-07T15:00:00Z'))).toBeCloseTo(30 / 7)
  })

  it('counts at least three elapsed days, so day 1 is not multiplied by 30', () => {
    expect(PACE_MIN_ELAPSED_DAYS).toBe(3)
    expect(cycleUsagePaceFactor(CYCLE_START, CYCLE_END, Date.parse('2026-12-01T08:00:00Z'))).toBe(10)
    expect(cycleUsagePaceFactor(CYCLE_START, CYCLE_END, Date.parse('2026-12-02T08:00:00Z'))).toBe(10)
    expect(cycleUsagePaceFactor(CYCLE_START, CYCLE_END, Date.parse('2026-12-03T08:00:00Z'))).toBe(10)
    // Day 4 is past the floor: counted as is.
    expect(cycleUsagePaceFactor(CYCLE_START, CYCLE_END, Date.parse('2026-12-04T08:00:00Z'))).toBe(7.5)
  })

  it('projects a period shorter than a month (a trial period) to a 30-day month', () => {
    // A 15-day trial period on day 7: a monthly plan needs 30 days at this pace, not 15.
    expect(cycleUsagePaceFactor('2026-12-01T00:00:00Z', '2026-12-16T00:00:00Z', Date.parse('2026-12-07T12:00:00Z'))).toBeCloseTo(30 / 7)
    // Its last day still doubles the usage.
    expect(cycleUsagePaceFactor('2026-12-01T00:00:00Z', '2026-12-16T00:00:00Z', Date.parse('2026-12-15T12:00:00Z'))).toBe(2)
  })

  it('keeps the real length of a monthly cycle, February included', () => {
    expect(cycleUsagePaceFactor('2027-02-01T00:00:00Z', '2027-03-01T00:00:00Z', Date.parse('2027-02-07T12:00:00Z'))).toBe(4)
  })

  it('keeps usage as is once a short trial period is over', () => {
    expect(cycleUsagePaceFactor('2026-12-01T00:00:00Z', '2026-12-16T00:00:00Z', Date.parse('2026-12-20T12:00:00Z'))).toBe(1)
  })

  it('keeps usage as is on the last day or once the cycle is over', () => {
    expect(cycleUsagePaceFactor(CYCLE_START, CYCLE_END, Date.parse('2026-12-30T12:00:00Z'))).toBe(1)
    expect(cycleUsagePaceFactor(CYCLE_START, CYCLE_END, Date.parse('2027-01-05T12:00:00Z'))).toBe(1)
  })

  it.each([
    [null, CYCLE_END],
    [CYCLE_START, undefined],
    ['not a date', CYCLE_END],
    [CYCLE_END, CYCLE_START],
  ])('keeps usage as is without a valid cycle (%s, %s)', (start, end) => {
    expect(cycleUsagePaceFactor(start, end, Date.parse('2026-12-07T12:00:00Z'))).toBe(1)
  })

  it('keeps usage as is before the cycle starts', () => {
    expect(cycleUsagePaceFactor(CYCLE_START, CYCLE_END, Date.parse('2026-11-30T12:00:00Z'))).toBe(1)
  })
})

describe('atCyclePace', () => {
  it('projects Solo MAU used in a week past Solo', () => {
    // Solo includes 2,000 MAU: all of it in 7 days is ~8,572 MAU a month.
    expect(atCyclePace(2000, 30 / 7, 2000)).toBe(8572)
  })

  it('projects from 80% of the plan limit, and over it', () => {
    expect(atCyclePace(1600, 30 / 7, 2000)).toBe(6858)
    expect(atCyclePace(3000, 30 / 7, 2000)).toBe(12858)
  })

  it('leaves usage below 80% of the plan limit alone', () => {
    expect(atCyclePace(1599, 30 / 7, 2000)).toBe(1599)
    expect(atCyclePace(0, 30 / 7, 2000)).toBe(0)
  })

  it.each([undefined, null, 0, Number.NaN])('leaves usage alone without a plan limit (%s)', (limit) => {
    expect(atCyclePace(2000, 30 / 7, limit)).toBe(2000)
  })

  it('leaves usage alone at a factor of 1 or less', () => {
    expect(atCyclePace(2000, 1, 2000)).toBe(2000)
    expect(atCyclePace(2000, 0.5, 2000)).toBe(2000)
    expect(atCyclePace(2000, Number.NaN, 2000)).toBe(2000)
  })
})
