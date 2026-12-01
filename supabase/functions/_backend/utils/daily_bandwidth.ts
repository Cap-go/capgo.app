import type { PgClient } from './pg.ts'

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
export const DAILY_BANDWIDTH_UPSERT_SQL = `INSERT INTO public.daily_bandwidth ("app_id", "date", "bandwidth")
SELECT r."app_id", r."date", r."bandwidth"
FROM pg_catalog.jsonb_to_recordset($1::jsonb) AS r("app_id" varchar, "date" date, "bandwidth" bigint)
ON CONFLICT ("app_id", "date") DO UPDATE SET "bandwidth" = EXCLUDED."bandwidth"`

/**
 * Same rows, but a stored value is only ever raised: for a day some sources no
 * longer cover (a zone past its retention), a partial total must not erase
 * usage the stored value already holds from those sources.
 */
export const DAILY_BANDWIDTH_RAISE_SQL = `INSERT INTO public.daily_bandwidth ("app_id", "date", "bandwidth")
SELECT r."app_id", r."date", r."bandwidth"
FROM pg_catalog.jsonb_to_recordset($1::jsonb) AS r("app_id" varchar, "date" date, "bandwidth" bigint)
ON CONFLICT ("app_id", "date") DO UPDATE SET "bandwidth" = GREATEST(public.daily_bandwidth."bandwidth", EXCLUDED."bandwidth")`

export async function upsertDailyBandwidth(pg: Pick<PgClient, 'query'>, rows: DailyBandwidthRow[], options: { neverLower?: boolean } = {}) {
  if (rows.length === 0)
    return
  await pg.query(options.neverLower ? DAILY_BANDWIDTH_RAISE_SQL : DAILY_BANDWIDTH_UPSERT_SQL, [JSON.stringify(rows)])
}
