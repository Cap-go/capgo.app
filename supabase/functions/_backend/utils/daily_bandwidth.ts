import type { PgClient } from './pg.ts'

export interface DailyBandwidthRow {
  app_id: string
  date: string
  bandwidth: number
}

/**
 * daily_bandwidth upsert of cron_stat_app, through public.upsert_daily_bandwidth
 * (migration daily_bandwidth_adjustment): each app and day gets the larger of
 * its Analytics Engine total and the repaired total of the historical file
 * download repair (daily_bandwidth_adjustment.repaired_bandwidth). A floor,
 * not a delta, so a later or resampled Analytics Engine total can never add
 * to the repair. The function takes a shared advisory lock first: one
 * autocommit statement at READ COMMITTED that waits for a running repair to
 * commit, then sees its floor. Days without a repair are written as before.
 */
export const DAILY_BANDWIDTH_UPSERT_SQL = 'SELECT public.upsert_daily_bandwidth($1::jsonb)'

/** Advisory lock shared with the repair (exclusive there): see the migration. */
export const DAILY_BANDWIDTH_REPAIR_LOCK = 4729809840

export async function upsertDailyBandwidth(pg: Pick<PgClient, 'query'>, rows: DailyBandwidthRow[]) {
  if (rows.length === 0)
    return
  await pg.query(DAILY_BANDWIDTH_UPSERT_SQL, [JSON.stringify(rows)])
}

const DAY_MS = 86_400_000

/**
 * Whole UTC days before the billing cycle that a full cron_stat_app refresh
 * reads again. The Logpush replay bills a download on the day it happened
 * (double2), but writes it minutes to days later: Logpush retries a failed
 * batch for up to a day, then the files and replay queues retry with delays
 * (60 s resumes, at most 5 queue attempts) and an operator redrives the DLQ.
 * Three days covers that; a later arrival stays in Analytics Engine but no
 * longer reaches daily_bandwidth. A cycle refresh alone would never see it,
 * since it only reads the current cycle.
 */
export const BANDWIDTH_LOOKBACK_DAYS = 3

/**
 * [start, end) of the lookback: the BANDWIDTH_LOOKBACK_DAYS full UTC days
 * before the day the cycle starts. The cycle's own first day is left to the
 * cycle read, so the current cycle's rows and totals do not change.
 */
export function bandwidthLookbackRange(cycleStart: string, days = BANDWIDTH_LOOKBACK_DAYS) {
  const startMs = Date.parse(cycleStart)
  if (!Number.isFinite(startMs))
    return null
  const endMs = Math.floor(startMs / DAY_MS) * DAY_MS
  return { start: new Date(endMs - days * DAY_MS).toISOString(), end: new Date(endMs).toISOString(), endDay: new Date(endMs).toISOString().slice(0, 10) }
}

/** Lookback rows strictly before the cycle's first day (a reader may return a boundary row). */
export function lookbackRows<T extends { date: string }>(rows: T[], range: { endDay: string }) {
  return rows.filter(row => String(row.date).slice(0, 10) < range.endDay)
}
