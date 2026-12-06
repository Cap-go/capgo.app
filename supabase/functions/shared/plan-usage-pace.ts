const DAY_MS = 24 * 60 * 60 * 1000

/**
 * Elapsed days never count as fewer than this. On day 1 a single busy day would
 * otherwise be multiplied by the whole cycle length (about 30).
 */
export const PACE_MIN_ELAPSED_DAYS = 3

/**
 * A metric is projected only once it has used this share of the current plan's
 * limit. Below it the plan the org picked still fits, so there is no reason to
 * recommend a bigger one from a guess.
 */
export const PACE_MIN_PLAN_USAGE_SHARE = 0.8

/**
 * How much a cumulative metric (MAU, build time) grows by the end of the billing
 * cycle if the org keeps the pace it had so far: cycle days / elapsed days.
 *
 * Plans are sized per month. A trial that used all of Solo in one week will need
 * about four Solo plans of usage by the end of the month, so the plan to
 * recommend is the one that fits that pace, not the plan picked at signup.
 *
 * Days are whole UTC days, the current day counts as elapsed, and elapsed days
 * are at least PACE_MIN_ELAPSED_DAYS. It is 1 when the cycle is unknown, invalid
 * or already over.
 */
export function cycleUsagePaceFactor(cycleStart: string | null | undefined, cycleEnd: string | null | undefined, nowMs = Date.now()): number {
  const startMs = cycleStart ? Date.parse(cycleStart) : Number.NaN
  const endMs = cycleEnd ? Date.parse(cycleEnd) : Number.NaN
  if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs <= startMs || nowMs < startMs)
    return 1
  const cycleDays = Math.max(Math.round((endMs - startMs) / DAY_MS), 1)
  const elapsedDays = Math.max(Math.floor(nowMs / DAY_MS) - Math.floor(startMs / DAY_MS) + 1, PACE_MIN_ELAPSED_DAYS)
  if (elapsedDays >= cycleDays)
    return 1
  return cycleDays / elapsedDays
}

/**
 * A cumulative metric (MAU, build time) at the cycle's pace, when it has used at
 * least PACE_MIN_PLAN_USAGE_SHARE of `planLimit`. Without a positive limit the
 * usage is kept as is. Storage is billed as an average: never scale it.
 */
export function atCyclePace(value: number, paceFactor: number, planLimit: number | null | undefined): number {
  const limit = Number(planLimit)
  if (!(paceFactor > 1) || !(limit > 0) || value < limit * PACE_MIN_PLAN_USAGE_SHARE)
    return value
  return Math.ceil(value * paceFactor)
}
