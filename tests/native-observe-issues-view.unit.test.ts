import type { AppLogRow } from './helpers/analyticsEngineSqlite.ts'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { app as nativeObserve } from '../backend/functions/_backend/private/native_observe_stats.ts'
import { createHono } from '../backend/functions/_backend/utils/hono.ts'
import { onError } from '../backend/functions/_backend/utils/on_error.ts'
import { createAppLogSqlite } from './helpers/analyticsEngineSqlite.ts'

const mocks = vi.hoisted(() => ({ permission: vi.fn() }))
vi.mock('../backend/functions/_backend/utils/logging.ts', async importOriginal => ({
  ...await importOriginal<object>(),
  cloudlog: vi.fn(),
  cloudlogErr: vi.fn(),
}))
vi.mock('../backend/functions/_backend/utils/hono_jwt.ts', async importOriginal => ({
  ...await importOriginal<object>(),
  middlewareAuth: async (_c: unknown, next: () => Promise<void>) => next(),
}))
vi.mock('../backend/functions/_backend/utils/org_billing_gate.ts', () => ({
  orgBillingGate: () => async (_c: unknown, next: () => Promise<void>) => next(),
}))
vi.mock('../backend/functions/_backend/utils/rbac.ts', () => ({
  checkPermission: (...args: unknown[]) => mocks.permission(...args),
  getDeniedChannelIdsForPermission: async () => new Set(),
}))
vi.mock('../backend/functions/_backend/utils/pg.ts', async importOriginal => ({
  ...await importOriginal<object>(),
  getPgClient: async () => ({}),
  closeClient: async () => {},
}))
vi.mock('../backend/functions/_backend/private/queries.generated.ts', async importOriginal => ({
  ...await importOriginal<object>(),
  listNativeObserveReleaseMarkers: { run: async () => [] },
}))

const appId = 'com.example.native'
const api = createHono('test', '1.0.0')
api.route('/', nativeObserve)
api.onError(onError('test'))

const now = new Date('2026-11-08T09:30:00.000Z')
const hoursAgo = (hours: number) => new Date(+now - hours * 3_600_000).toISOString().slice(0, 19).replace('T', ' ')

function serveAnalytics(rows: AppLogRow[]) {
  const run = createAppLogSqlite(appId, rows)
  const queries: string[] = []
  vi.stubGlobal('fetch', vi.fn(async (_url: string, init: { body: string }) => {
    queries.push(init.body)
    return new Response(JSON.stringify(run(init.body)))
  }))
  return queries
}

const post = (body: Record<string, unknown>) => api.request('/', {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ app_id: appId, ...body }),
}, { APP_LOG: {}, CF_ANALYTICS_TOKEN: 'token', CF_ACCOUNT_ANALYTICS_ID: 'account', ENV_NAME: 'test' })

async function readBoth(days: number) {
  const page = await (await post({ days, version_group: 'version' })).json() as { overview: { issue_count: number, affected_devices: number } }
  const tile = await (await post({ days, view: 'issues' })).json()
  return { page: { overview: { issue_count: page.overview.issue_count, affected_devices: page.overview.affected_devices } }, tile }
}

const mixedActions = ['app_crash', 'app_launch_ready', 'webview_javascript_error', 'webview_unclean_restart', 'webview_page_loaded', 'app_anr', 'app_memory_warning', 'app_nav']
const mixedRates = [1, 50, 5, 50, 50, 0, 20, 20]
const mixedRows: AppLogRow[] = Array.from({ length: 3_000 }, (_, index) => ({
  device: `device-${(index * 13) % 700}`,
  action: mixedActions[index % mixedActions.length]!,
  // Some rows of sampled actions predate sampling and store 0.
  rate: index % 11 === 0 ? 0 : mixedRates[index % mixedRates.length],
  at: hoursAgo((index * 0.07) % 200),
}))

beforeEach(() => {
  vi.useFakeTimers({ now, toFake: ['Date'] })
  mocks.permission.mockReset().mockResolvedValue(true)
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('native observe issues view', () => {
  it.each([1, 3, 7, 30])('returns the numbers of the global view with mixed sample rates over %i days', async (days) => {
    const queries = serveAnalytics(mixedRows)
    const { page, tile } = await readBoth(days)
    expect(tile).toEqual(page)
    expect(page.overview.issue_count).toBeGreaterThan(0)
    expect(queries.filter(sql => sql.includes('device_issues'))).toHaveLength(1)
    expect(queries.at(-1)).toContain('device_issues')
  })

  it('weighs a device by its smallest issue rate and never reports more devices than exist', async () => {
    serveAnalytics([
      // Issue rates 50 and 5: five devices. Its unsampled launch keeps the total at one.
      { device: 'a', action: 'webview_unclean_restart', rate: 50, at: hoursAgo(5) },
      { device: 'a', action: 'webview_javascript_error', rate: 5, at: hoursAgo(4) },
      { device: 'a', action: 'app_launch_ready', rate: 0, at: hoursAgo(3) },
      // No issue: counts for the total only.
      { device: 'b', action: 'webview_page_loaded', rate: 2, at: hoursAgo(3) },
      // Not a native action.
      { device: 'c', action: 'update_fail', rate: 0, at: hoursAgo(3) },
    ])
    const { page, tile } = await readBoth(7)
    expect(tile).toEqual({ overview: { issue_count: 55, affected_devices: 3 } })
    expect(tile).toEqual(page)
  })

  it('returns zeros without events', async () => {
    serveAnalytics([])
    const { page, tile } = await readBoth(7)
    expect(tile).toEqual({ overview: { issue_count: 0, affected_devices: 0 } })
    expect(tile).toEqual(page)
  })

  it('keeps the numbers of the raw read when Analytics Engine returned a sample', async () => {
    const queries = serveAnalytics([
      { device: 'a', action: 'app_crash', interval: 10, at: hoursAgo(5) },
      { device: 'b', action: 'webview_javascript_error', rate: 5, at: hoursAgo(5) },
    ])
    const { page, tile } = await readBoth(7)
    expect(tile).toEqual({ overview: { issue_count: 6, affected_devices: 6 } })
    expect(tile).toEqual(page)
    expect(queries.at(-1)).not.toContain('device_issues')
  })

  it('falls back to the raw read when Analytics Engine rejects the summary query', async () => {
    const run = createAppLogSqlite(appId, mixedRows)
    let rejected = 0
    vi.stubGlobal('fetch', vi.fn(async (_url: string, init: { body: string }) => {
      if (init.body.includes('device_issues')) {
        rejected++
        return new Response('unable to parse query', { status: 422 })
      }
      return new Response(JSON.stringify(run(init.body)))
    }))
    const { page, tile } = await readBoth(7)
    expect(rejected).toBe(1)
    expect(tile).toEqual(page)
    expect(page.overview.issue_count).toBeGreaterThan(0)
  })

  it.each([
    { name: 'the most events the raw read never cuts', count: 20_000, summaryOnly: true },
    { name: 'one event more', count: 20_001, summaryOnly: false },
    { name: 'a day the raw read cuts short', count: 30_000, summaryOnly: false },
  ])('shows the number of the page with $name, all on one day', async ({ count, summaryOnly }) => {
    const queries = serveAnalytics(Array.from({ length: count }, (_, index) => ({
      device: `device-${index % 900}`,
      action: 'webview_javascript_error',
      rate: 1,
      at: hoursAgo(26 + (index % 600) / 100),
    })))
    const { page, tile } = await readBoth(7)
    expect(tile).toEqual(page)
    expect(queries.at(-1)!.includes('device_issues')).toBe(summaryOnly)
  })

  it('needs the same permission and period as the global view, before any read', async () => {
    const queries = serveAnalytics(mixedRows)
    expect((await post({ days: 2, view: 'issues' })).status).toBe(400)

    mocks.permission.mockResolvedValue(false)
    const bodies = []
    for (const body of [{ days: 7 }, { days: 7, view: 'issues' }]) {
      const response = await post(body)
      expect(response.status).toBe(400)
      bodies.push(await response.json())
      expect(mocks.permission).toHaveBeenLastCalledWith(expect.anything(), 'app.read', { appId })
    }
    expect(bodies[0]).toMatchObject({ error: 'app_access_denied' })
    expect(bodies[1]).toEqual(bodies[0])
    expect(queries).toEqual([])
  })

  it('reports a failed read like the global view', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('down', { status: 503 })))
    for (const body of [{ days: 7 }, { days: 7, view: 'issues' }]) {
      const response = await post(body)
      expect(response.status).toBe(400)
      expect(await response.json()).toMatchObject({ error: 'fetch_error' })
    }
  })
})
