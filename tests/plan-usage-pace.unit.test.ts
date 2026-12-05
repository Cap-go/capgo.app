import { describe, expect, it } from 'vitest'
import { atCyclePace, cycleUsagePaceFactor } from '../supabase/functions/shared/plan-usage-pace.ts'

const CYCLE_START = '2026-12-01T00:00:00Z'
const CYCLE_END = '2026-12-31T00:00:00Z'

describe('cycleUsagePaceFactor', () => {
  it('scales a week of usage to the whole 30-day cycle', () => {
    // Day 7 of the cycle (Dec 1 to Dec 7 inclusive).
    expect(cycleUsagePaceFactor(CYCLE_START, CYCLE_END, Date.parse('2026-12-07T15:00:00Z'))).toBeCloseTo(30 / 7)
  })

  it('counts the first day as elapsed', () => {
    expect(cycleUsagePaceFactor(CYCLE_START, CYCLE_END, Date.parse('2026-12-01T08:00:00Z'))).toBe(30)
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
    expect(atCyclePace(2000, 30 / 7)).toBe(8572)
  })

  it('leaves usage alone at a factor of 1 or less', () => {
    expect(atCyclePace(2000, 1)).toBe(2000)
    expect(atCyclePace(2000, 0.5)).toBe(2000)
    expect(atCyclePace(2000, Number.NaN)).toBe(2000)
  })
})
