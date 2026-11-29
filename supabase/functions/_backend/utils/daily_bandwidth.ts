import type { PgClient } from './pg.ts'

export interface DailyBandwidthRow {
  app_id: string
  date: string
  bandwidth: number
}

/**
 * daily_bandwidth upsert of cron_stat_app: the Analytics Engine total of each
 * app and day plus the bytes of the historical file download repair
 * (daily_bandwidth_adjustment, scripts/repair-files-bandwidth-history.ts), so
 * a refresh of the current billing cycle keeps the repair instead of
 * overwriting it. Days without an adjustment are written as before.
 */
export const DAILY_BANDWIDTH_UPSERT_SQL = `INSERT INTO public.daily_bandwidth ("app_id", "date", "bandwidth")
SELECT r."app_id", r."date", r."bandwidth" + COALESCE(a."bandwidth", 0)
FROM pg_catalog.jsonb_to_recordset($1::jsonb) AS r("app_id" varchar, "date" date, "bandwidth" bigint)
LEFT JOIN public.daily_bandwidth_adjustment AS a ON a."app_id" = r."app_id" AND a."date" = r."date"
ON CONFLICT ("app_id", "date") DO UPDATE SET "bandwidth" = EXCLUDED."bandwidth"`

export async function upsertDailyBandwidth(pg: Pick<PgClient, 'query'>, rows: DailyBandwidthRow[]) {
  if (rows.length === 0)
    return
  await pg.query(DAILY_BANDWIDTH_UPSERT_SQL, [JSON.stringify(rows)])
}
