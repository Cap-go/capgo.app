import type { AppLogRow } from './helpers/analyticsEngineSqlite.ts'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { APP_LOG_EVENT_COUNT_SQL } from '../backend/functions/_backend/plugin_runtime/utils/appLogSampling.ts'
import { readStatsInsightsCF } from '../backend/functions/_backend/utils/cloudflare.ts'
import { createAppLogSqlite } from './helpers/analyticsEngineSqlite.ts'

vi.mock('../backend/functions/_backend/utils/logging.ts', async importOriginal => ({
  ...await importOriginal<object>(),
  cloudlog: vi.fn(),
  cloudlogErr: vi.fn(),
}))

const appId = 'com.example.insights'
const actions = Array.from({ length: 34 }, (_, index) => `fail_${index}`)
// A rolling period: it starts and ends inside a day.
const params = { app_id: appId, start_date: '2026-11-01T09:30:00.000Z', end_date: '2026-11-08T09:30:00.000Z', actions }
const context = {
  env: { APP_LOG: {}, CF_ANALYTICS_TOKEN: 'token', CF_ACCOUNT_ANALYTICS_ID: 'account' },
  get: () => 'request-id',
} as unknown as Parameters<typeof readStatsInsightsCF>[0]

const rates = [0, 1, 5, 10, 20, 50, 1000]
const manyRows: AppLogRow[] = Array.from({ length: 2_000 }, (_, index) => ({
  device: `device-${index % 230}`,
  action: actions[(index * 7) % actions.length]!,
  version: `1.0.${index % 45}`,
  rate: rates[index % rates.length],
  interval: index % 6 === 0 ? 4 : 1,
  at: new Date(Date.UTC(2026, 9, 31) + index * 397_000).toISOString().slice(0, 19).replace('T', ' '),
}))
// Both sides of each limit of the period, of midnight, and of the action filter.
const edgeRows: AppLogRow[] = [
  { device: 'a', action: 'fail_1', rate: 5, at: '2026-11-01 09:29:59' },
  { device: 'a', action: 'fail_1', rate: 5, at: '2026-11-01 09:30:00' },
  { device: 'a', action: 'fail_1', rate: 5, interval: 3, at: '2026-11-01 23:59:59' },
  { device: 'b', action: 'fail_2', at: '2026-11-02 00:00:00' },
  { device: 'b', action: 'other_action', rate: 50, at: '2026-11-03 12:00:00' },
  { device: 'b', action: 'fail_2', at: '2026-11-08 09:29:59' },
  { device: 'c', action: 'fail_3', at: '2026-11-08 09:30:00' },
]

function serveAnalytics(rows: AppLogRow[], fails: (sql: string) => boolean = () => false) {
  const run = createAppLogSqlite(appId, rows)
  const queries: string[] = []
  vi.stubGlobal('fetch', vi.fn(async (_url: string, init: { body: string }) => {
    queries.push(init.body)
    return fails(init.body) ? new Response('bad query', { status: 422 }) : new Response(JSON.stringify(run(init.body)))
  }))
  // The dedicated summary query this read used to send, on the same filter.
  const readSummary = () => {
    const filter = /WHERE ([\s\S]+?)\n\s*GROUP BY/.exec(queries.find(sql => sql.includes('GROUP BY date, action'))!)![1]
    const [row] = run(`SELECT ${APP_LOG_EVENT_COUNT_SQL} AS total, COUNT(DISTINCT blob2) AS action_count FROM app_log WHERE ${filter}`).data
    return { total: Number(row!.total ?? 0), action_count: Number(row!.action_count) }
  }
  return { queries, readSummary }
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('updater errors read on Analytics Engine', () => {
  it.each([
    ['mixed sample rates and more actions than the actions list returns', manyRows, 34],
    ['period, midnight and action edges', edgeRows, 2],
    ['no rows', [], 0],
  ])('reports the same totals as a dedicated summary query: %s', async (_name, rows, actionCount) => {
    const { queries, readSummary } = serveAnalytics(rows)
    const result = await readStatsInsightsCF(context, params)

    expect(result.summary).toMatchObject(readSummary())
    expect(result.summary.action_count).toBe(actionCount)
    // A Worker opens six connections at a time: a seventh query costs a round trip.
    expect(queries).toHaveLength(6)
  })

  it('counts events from the start and up to the end of the period, on every day', async () => {
    serveAnalytics(edgeRows)
    const result = await readStatsInsightsCF(context, params)
    // 5 + 3 * 5 on day one, then 1 and 1.
    expect(result.summary).toEqual({ total: 22, device_count: 6, action_count: 2 })
  })

  it('never cuts the rows the totals come from', async () => {
    const { queries } = serveAnalytics(manyRows)
    await readStatsInsightsCF(context, params)
    expect(queries.find(sql => sql.includes('GROUP BY date, action'))).not.toMatch(/\bLIMIT\b/i)
  })

  it.each(['GROUP BY date, action', 'LIMIT 20', 'GROUP BY device_id'])('stays empty when one query fails: %s', async (marker) => {
    serveAnalytics(manyRows, sql => sql.includes(marker) && !sql.includes('GROUP BY action, device_id'))
    expect(await readStatsInsightsCF(context, params)).toEqual({
      summary: { total: 0, device_count: 0, action_count: 0 },
      actions: [],
      daily: [],
      versions: [],
      devices: [],
    })
  })
})
