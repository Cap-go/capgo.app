const DAY_MS = 24 * 60 * 60 * 1000

/**
 * How much a cumulative metric (MAU, build time) grows by the end of the billing
 * cycle if the org keeps the pace it had so far: cycle days / elapsed days.
 *
 * Plans are sized per month. A trial that used all of Solo in one week will need
 * about four Solo plans of usage by the end of the month, so the plan to
 * recommend is the one that fits that pace, not the plan picked at signup.
 *
 * Days are whole UTC days, and the current day counts as elapsed, so the factor
 * is at most the cycle length. It is 1 when the cycle is unknown, invalid or
 * already over.
 */
export function cycleUsagePaceFactor(cycleStart: string | null | undefined, cycleEnd: string | null | undefined, nowMs = Date.now()): number {
  const startMs = cycleStart ? Date.parse(cycleStart) : Number.NaN
  const endMs = cycleEnd ? Date.parse(cycleEnd) : Number.NaN
  if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs <= startMs || nowMs < startMs)
    return 1
  const cycleDays = Math.max(Math.round((endMs - startMs) / DAY_MS), 1)
  const elapsedDays = Math.floor(nowMs / DAY_MS) - Math.floor(startMs / DAY_MS) + 1
  if (elapsedDays >= cycleDays)
    return 1
  return cycleDays / elapsedDays
}

/** A cumulative metric (MAU, build time) at the cycle's pace. Storage is billed as an average: never scale it. */
export function atCyclePace(value: number, paceFactor: number): number {
  return paceFactor > 1 ? Math.ceil(value * paceFactor) : value
}
