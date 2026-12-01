import type { MiddlewareKeyVariables } from '../utils/hono.ts'
import { Hono } from 'hono/tiny'
import { upsertDailyBandwidth } from '../utils/daily_bandwidth.ts'
import { BRES, middlewareAPISecret, parseBody, quickError, simpleError } from '../utils/hono.ts'
import { cloudlog } from '../utils/logging.ts'
import { closeClient, getPgClient } from '../utils/pg.ts'
import { LEGACY_APPS_PER_REQUEST, ownedAppKey, readZoneBandwidthDay, zoneAnalyticsToken, zoneBandwidthTags, ZONE_BANDWIDTH_BUDGET_ERROR, ZoneAnalyticsBudgetDepleted } from '../utils/zoneBandwidth.ts'

/**
 * One cron_bandwidth_zone job (public.enqueue_zone_bandwidth_jobs): a UTC day
 * and at most LEGACY_APPS_PER_REQUEST distinct apps (owner_org, app_id pairs). It reads the day's
 * file download bytes of those apps from the zone HTTP analytics, one GraphQL
 * request per zone, and writes the absolute total of each app and day to
 * daily_bandwidth (an overwrite, so a retried or repeated job is idempotent).
 * Charts read it through get_app_metrics / get_total_metrics, whose caches
 * expire after 5 minutes: nothing to invalidate. docs/files-bandwidth.md.
 */
export interface ZoneBandwidthJob {
  date: string
  apps: { app_id: string, owner_org: string }[]
}

export function parseZoneBandwidthJob(body: unknown): ZoneBandwidthJob {
  const job = body as Partial<ZoneBandwidthJob> | null
  if (!job || typeof job.date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(job.date) || !Array.isArray(job.apps))
    throw simpleError('invalid_zone_bandwidth_job', 'Invalid zone bandwidth job', { body })
  // Shared contract with enqueue_zone_bandwidth_jobs: a job holds at most
  // Up to LEGACY_APPS_PER_REQUEST distinct apps with every owner pair of each (current,
  // deleted and former owners), so the pair count has no fixed bound. The
  // reader splits pairs into GraphQL requests of GRAPHQL_ALIASES_PER_REQUEST aliases.
  const appCount = new Set(job.apps.map(app => app?.app_id)).size
  if (appCount > LEGACY_APPS_PER_REQUEST)
    throw simpleError('invalid_zone_bandwidth_job', 'Too many apps in a zone bandwidth job', { apps: appCount, pairs: job.apps.length })
  const apps = job.apps.filter((app): app is ZoneBandwidthJob['apps'][number] => typeof app?.app_id === 'string' && typeof app?.owner_org === 'string')
  return { date: job.date, apps }
}

export const app = new Hono<MiddlewareKeyVariables>()

app.post('/', middlewareAPISecret, async (c) => {
  const zoneTags = zoneBandwidthTags(c)
  // Self-hosted, Supabase functions, preprod, local: requests count bandwidth (createStatsBandwidth).
  if (zoneTags.length === 0)
    return c.json(BRES)
  const job = parseZoneBandwidthJob(await parseBody<unknown>(c))
  if (job.apps.length === 0)
    return c.json(BRES)
  const token = zoneAnalyticsToken(c)
  if (!token)
    throw simpleError('missing_zone_analytics_token', 'CF_ZONE_ANALYTICS_TOKEN (or CF_ANALYTICS_TOKEN) is not set')

  const ownedKeys = job.apps.map(app => ownedAppKey(app.owner_org, app.app_id))
  const pg = await getPgClient(c)
  let finalRows: Awaited<ReturnType<typeof readZoneBandwidthDay>>['rows'] = []
  let complete = false
  try {
    const result = await readZoneBandwidthDay(
      zoneTags,
      token,
      job.date,
      ownedKeys,
      fetch,
      Date.now(),
      async ({ rows: zoneRows, complete: zoneComplete }) => {
        if (zoneRows.length === 0)
          return
        await upsertDailyBandwidth(pg, zoneRows, { neverLower: !zoneComplete })
      },
    )
    finalRows = result.rows
    complete = result.complete
  }
  catch (error) {
    if (error instanceof ZoneAnalyticsBudgetDepleted)
      throw quickError(429, ZONE_BANDWIDTH_BUDGET_ERROR, error.message, { retry_after_seconds: error.retryAfterSeconds })
    throw error
  }
  finally {
    closeClient(c, pg)
  }
  cloudlog({ requestId: c.get('requestId'), message: 'cron_bandwidth_zone', date: job.date, apps: job.apps.length, appsWithReads: finalRows.filter(row => row.bandwidth > 0).length, rowsWritten: finalRows.length, complete, bytes: finalRows.reduce((total, row) => total + row.bandwidth, 0) })
  return c.json({ status: 'ok', date: job.date, apps: finalRows.length })
})
