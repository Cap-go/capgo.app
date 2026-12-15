import type { PgClient } from './pg.ts'
import {
  raiseDailyBandwidth as raiseDailyBandwidthQuery,
  upsertDailyBandwidth as upsertDailyBandwidthQuery,
} from './queries.generated.ts'

export interface DailyBandwidthRow {
  app_id: string
  date: string
  bandwidth: number
}

/**
 * daily_bandwidth upsert: the absolute total of each app and day, overwriting
 * the stored value, so a repeated write is idempotent. Written by
 * cron_bandwidth_zone from the zone HTTP analytics on the hosted deployment,
 * else by cron_stat_app from Analytics Engine / Supabase stats
 * (docs/files-bandwidth.md). One plain statement, no locks.
 */
export const DAILY_BANDWIDTH_UPSERT_SQL = upsertDailyBandwidthQuery.sql

/**
 * Same rows, but a stored value is only ever raised: for a day some sources no
 * longer cover (a zone past its retention), a partial total must not erase
 * usage the stored value already holds from those sources.
 */
export const DAILY_BANDWIDTH_RAISE_SQL = raiseDailyBandwidthQuery.sql

export async function upsertDailyBandwidth(pg: Pick<PgClient, 'query'>, rows: DailyBandwidthRow[], options: { neverLower?: boolean } = {}) {
  if (rows.length === 0)
    return
  const payload = rows.map(row => ({ app_id: row.app_id, date: row.date, bandwidth: row.bandwidth }))
  await (options.neverLower ? raiseDailyBandwidthQuery : upsertDailyBandwidthQuery).run(pg, { rows: payload })
}
