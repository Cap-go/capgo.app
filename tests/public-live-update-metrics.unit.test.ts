import type { Context } from 'hono'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  getPublicLiveUpdateClosedDayTtlSeconds,
  getPublicLiveUpdateMetricsCF,
} from '../backend/functions/_backend/utils/public_live_update_metrics.ts'

interface AnalyticsColumn { name: string, type: string }

function analyticsResponse(meta: AnalyticsColumn[], data: Array<Record<string, string>>) {
  return new Response(JSON.stringify({
    meta,
    data,
    rows: data.length,
    rows_before_limit_at_least: data.length,
  }), { headers: { 'content-type': 'application/json' } })
}

function createContext() {
  return {
    env: {
      APP_LOG: {},
      DEVICE_USAGE: {},
      DEVICE_INFO: {},
      CF_ANALYTICS_TOKEN: 'analytics-token',
      CF_ACCOUNT_ANALYTICS_ID: 'analytics-account',
    },
    req: {
      url: 'http://localhost/private/website_stats/live_updates',
      raw: { headers: new Headers() },
    },
    get: () => 'public-live-update-metrics-test',
  } as unknown as Context
}

function createAnalyticsFetchMock(options?: {
  hourlyRows?: Array<Record<string, string>>
  failOnQuery?: (query: string) => boolean
  emptyOnQuery?: (query: string) => boolean
}) {
  const queries: string[] = []
  const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
    const query = String(init?.body ?? '')
    queries.push(query)

    if (options?.failOnQuery?.(query))
      return new Response('Analytics Engine error', { status: 500 })

    if (options?.emptyOnQuery?.(query))
      return analyticsResponse([], [])

    if (query.includes('SELECT date, sum(succeeded) AS successes') && query.includes('GROUP BY date')) {
      return analyticsResponse(
        [
          { name: 'date', type: 'String' },
          { name: 'successes', type: 'UInt64' },
          { name: 'failures', type: 'UInt64' },
          { name: 'first_tries', type: 'UInt64' },
        ],
        [
          { date: '2026-06-30', successes: '90', failures: '10', first_tries: '81' },
          { date: '2026-06-29', successes: '20', failures: '30', first_tries: '10' },
        ],
      )
    }

    if (query.includes('has_reset')) {
      return analyticsResponse(
        [
          { name: 'rollbacks', type: 'UInt64' },
          { name: 'outcomes', type: 'UInt64' },
        ],
        [{ rollbacks: '3', outcomes: '100' }],
      )
    }

    if (query.includes('zip_successes')) {
      return analyticsResponse(
        [
          { name: 'zip_successes', type: 'UInt64' },
          { name: 'zip_failures', type: 'UInt64' },
          { name: 'delta_successes', type: 'UInt64' },
          { name: 'delta_failures', type: 'UInt64' },
        ],
        [{ zip_successes: '40', zip_failures: '10', delta_successes: '80', delta_failures: '5' }],
      )
    }

    if (query.includes('SELECT action, count() AS devices') && !query.includes('AS key')) {
      return analyticsResponse(
        [
          { name: 'action', type: 'String' },
          { name: 'devices', type: 'UInt64' },
        ],
        [{ action: 'download_fail', devices: '3' }],
      )
    }

    if (query.includes('FROM device_usage')) {
      return analyticsResponse(
        [
          { name: 'platform', type: 'Float64' },
          { name: 'devices', type: 'UInt64' },
        ],
        [
          { platform: '0', devices: '80' },
          { platform: '1', devices: '30' },
          { platform: '2', devices: '10' },
        ],
      )
    }

    if (query.startsWith('SELECT date, platform AS key')) {
      return analyticsResponse(
        [
          { name: 'date', type: 'String' },
          { name: 'key', type: 'String' },
          { name: 'successes', type: 'UInt64' },
          { name: 'failures', type: 'UInt64' },
        ],
        query.includes(`'%Y-%m-%d %H:00'`)
          ? (options?.hourlyRows ?? [{ date: '2026-06-30 23:00', key: 'ios', successes: '9', failures: '1' }])
          : [
              { date: '2026-06-30', key: 'ios', successes: '45', failures: '5' },
              { date: '2026-06-30', key: 'android', successes: '30', failures: '10' },
            ],
      )
    }

    if (query.includes('platform AS key') && query.includes('sum(succeeded)')) {
      return analyticsResponse(
        [
          { name: 'key', type: 'String' },
          { name: 'successes', type: 'UInt64' },
          { name: 'failures', type: 'UInt64' },
        ],
        [
          { key: 'ios', successes: '80', failures: '5' },
          { key: 'android', successes: '40', failures: '20' },
        ],
      )
    }

    if (query.includes('platform AS key') && query.includes('action, count()')) {
      return analyticsResponse(
        [
          { name: 'key', type: 'String' },
          { name: 'action', type: 'String' },
          { name: 'devices', type: 'UInt64' },
        ],
        [
          { key: 'android', action: 'download_fail', devices: '12' },
          { key: 'ios', action: 'checksum_fail', devices: '2' },
        ],
      )
    }

    if (query.includes('FROM device_info') && query.includes('blob10')) {
      return analyticsResponse(
        [
          { name: 'key', type: 'String' },
          { name: 'devices', type: 'UInt64' },
        ],
        [
          { key: 'US', devices: '70' },
          { key: 'IQ', devices: '20' },
          { key: 'DE', devices: '10' },
        ],
      )
    }

    if (query.includes('country AS key') && query.includes('sum(succeeded)')) {
      return analyticsResponse(
        [
          { name: 'key', type: 'String' },
          { name: 'successes', type: 'UInt64' },
          { name: 'failures', type: 'UInt64' },
        ],
        [
          { key: 'US', successes: '90', failures: '5' },
          { key: 'IQ', successes: '20', failures: '40' },
        ],
      )
    }

    if (query.includes('country AS key') && query.includes('action, count()')) {
      return analyticsResponse(
        [
          { name: 'key', type: 'String' },
          { name: 'action', type: 'String' },
          { name: 'devices', type: 'UInt64' },
        ],
        [
          { key: 'IQ', action: 'download_fail', devices: '30' },
          { key: 'US', action: 'unzip_fail', devices: '2' },
        ],
      )
    }

    if (query.includes('FROM device_info') && query.includes('blob3')) {
      return analyticsResponse(
        [
          { name: 'key', type: 'String' },
          { name: 'devices', type: 'UInt64' },
        ],
        [
          { key: '8.1.0', devices: '60' },
          { key: '7.34.2', devices: '40' },
        ],
      )
    }

    if (query.includes('plugin_version AS key') && query.includes('sum(succeeded)')) {
      return analyticsResponse(
        [
          { name: 'key', type: 'String' },
          { name: 'successes', type: 'UInt64' },
          { name: 'failures', type: 'UInt64' },
        ],
        [
          { key: '8.1.0', successes: '70', failures: '5' },
          { key: '7.34.2', successes: '30', failures: '20' },
        ],
      )
    }

    if (query.includes('plugin_version AS key') && query.includes('action, count()')) {
      return analyticsResponse(
        [
          { name: 'key', type: 'String' },
          { name: 'action', type: 'String' },
          { name: 'devices', type: 'UInt64' },
        ],
        [{ key: '7.34.2', action: 'download_fail', devices: '15' }],
      )
    }

    return analyticsResponse([], [])
  })

  return { fetchMock, queries }
}

function createMemoryCache(options?: { matchDelayMs?: number }) {
  const store = new Map<string, { response: Response, cacheControl: string | null }>()
  const cache = {
    match: vi.fn(async (req: Request) => {
      if (options?.matchDelayMs)
        await new Promise(resolve => setTimeout(resolve, options.matchDelayMs))
      return store.get(req.url)?.response.clone()
    }),
    put: vi.fn(async (req: Request, res: Response) => {
      store.set(req.url, {
        response: res.clone(),
        cacheControl: res.headers.get('cache-control'),
      })
    }),
    delete: vi.fn(async (req: Request) => store.delete(req.url)),
  }
  return {
    store,
    cache,
    stub: () => {
      vi.stubGlobal('caches', {
        default: cache,
        open: vi.fn().mockResolvedValue(cache),
      })
    },
  }
}

describe('public live update metrics', () => {
  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllEnvs()
    vi.unstubAllGlobals()
  })

  it('returns device-day success plus dimensional breakdowns from app_log', async () => {
    const { fetchMock, queries } = createAnalyticsFetchMock()
    vi.stubEnv('CF_ANALYTICS_TOKEN', 'analytics-token')
    vi.stubEnv('CF_ACCOUNT_ANALYTICS_ID', 'analytics-account')
    vi.stubGlobal('fetch', fetchMock)

    const metrics = await getPublicLiveUpdateMetricsCF(
      createContext(),
      new Date('2026-07-01T00:00:00.000Z'),
    )

    expect(metrics.success_rate).toBe(73.3)
    expect(metrics.first_try_rate).toBe(82.7)
    expect(metrics.daily).toEqual([
      { date: '2026-06-29', success_rate: 40 },
      { date: '2026-06-30', success_rate: 90 },
    ])
    expect(metrics.first_day_rate).toBeNull()
    expect(metrics.first_day_success_rate).toBeNull()
    expect(metrics.period_days).toBe(30)
    expect(metrics.daily_window_days).toBe(90)
    expect(metrics.updated_at).toBe('2026-07-01T00:00:00.000Z')
    expect(metrics.daily_platforms).toHaveLength(90)
    expect(metrics.daily_platforms[0]).toEqual({ date: '2026-04-02', ios: null, android: null })
    expect(metrics.daily_platforms.at(-1)).toEqual({ date: '2026-06-30', ios: 90, android: 75 })
    expect(metrics.daily_platforms_sparkline).toEqual(metrics.daily_platforms.slice(-30))
    expect(metrics.hourly_platforms).toEqual([{ date: '2026-06-30 23:00', ios: 90, android: null }])
    expect(metrics.rollback_rate).toBe(3)
    expect(metrics.zip_success_rate).toBe(80)
    expect(metrics.delta_success_rate).toBe(94.1)
    expect(metrics.failures).toEqual([{ reason: 'download_fail', share: 100 }])
    expect(metrics.platforms.map(row => row.key)).toEqual(['android', 'ios', 'electron'])
    expect(metrics.platforms.find(row => row.key === 'android')?.success_rate).toBe(66.7)
    expect(metrics.platforms.find(row => row.key === 'android')?.top_failure).toEqual({
      reason: 'download_fail',
      share: 100,
    })
    expect(metrics.countries[0]).toMatchObject({ key: 'US', share: 70 })
    expect(metrics.countries.find(row => row.key === 'US')?.success_rate).toBe(94.7)
    expect(metrics.countries.find(row => row.key === 'IQ')?.success_rate).toBe(33.3)
    expect(metrics.updater_versions[0]).toMatchObject({ key: '8.1.0', share: 60 })
    expect(metrics.updater_versions.find(row => row.key === '8.1.0')?.success_rate).toBe(93.3)
    expect(queries.length).toBe(15)
    expect(queries.join('\n')).toContain('GROUP BY date, app_id, device_id')
    expect(queries.join('\n')).not.toContain('FROM version_usage')
    expect(queries.join('\n')).toContain('blob6')
    expect(queries.join('\n')).toContain('blob7')
    expect(queries.join('\n')).toContain('blob10')
    // Analytics Engine rejects a second level of subquery.
    for (const query of queries)
      expect(query.split('FROM (').length).toBeLessThanOrEqual(2)
    const failuresQuery = queries.find(query => query.startsWith('SELECT action, count() AS devices'))
    expect(failuresQuery).toContain(`NOT (blob2 = 'download_fail' AND (blob7 LIKE '0.%'`)
    const outcomesQuery = queries.find(query => query.startsWith('SELECT date, sum(succeeded) AS successes'))
    expect(outcomesQuery).toContain('download_failed = 1 AND offered = 1')
  })

  it('computes 300s TTL during 00:00-00:59 UTC and remaining-day TTL from 01:00 UTC onward', () => {
    expect(getPublicLiveUpdateClosedDayTtlSeconds(new Date('2026-07-01T00:00:00.000Z'))).toBe(300)
    expect(getPublicLiveUpdateClosedDayTtlSeconds(new Date('2026-07-01T00:30:00.000Z'))).toBe(300)
    expect(getPublicLiveUpdateClosedDayTtlSeconds(new Date('2026-07-01T00:59:59.999Z'))).toBe(300)
    expect(getPublicLiveUpdateClosedDayTtlSeconds(new Date('2026-07-01T01:00:00.000Z'))).toBe(82_800)
    expect(getPublicLiveUpdateClosedDayTtlSeconds(new Date('2026-07-01T12:00:00.000Z'))).toBe(43_200)
    expect(getPublicLiveUpdateClosedDayTtlSeconds(new Date('2026-07-01T23:55:00.000Z'))).toBe(300)
    expect(getPublicLiveUpdateClosedDayTtlSeconds(new Date('2026-07-01T23:59:30.000Z'))).toBe(300)
  })

  it('runs only platformsHourly on the second refresh within the same UTC day with exact parity', async () => {
    vi.stubEnv('CF_ANALYTICS_TOKEN', 'analytics-token')
    vi.stubEnv('CF_ACCOUNT_ANALYTICS_ID', 'analytics-account')

    const hourlyRows = [{ date: '2026-07-01 12:00', key: 'ios', successes: '19', failures: '1' }]
    const firstRun = createAnalyticsFetchMock({ hourlyRows })
    vi.stubGlobal('fetch', firstRun.fetchMock)
    const memCache = createMemoryCache()
    memCache.stub()

    const firstDate = new Date('2026-07-01T12:00:00.000Z')
    const first = await getPublicLiveUpdateMetricsCF(createContext(), firstDate)
    expect(firstRun.queries).toHaveLength(15)
    expect(first.updated_at).toBe('2026-07-01T12:00:00.000Z')

    const cachedEntry = [...memCache.store.entries()][0]
    expect(cachedEntry?.[0]).toContain('/.public-live-update-daily-metrics?v=1&day=2026-07-01')
    expect(cachedEntry?.[1].cacheControl).toBe('public, s-maxage=43200')

    // 5 minutes later: closed-day cache hits, only platformsHourly runs.
    const refreshedHourlyRows = [
      { date: '2026-07-01 12:00', key: 'ios', successes: '24', failures: '1' },
      { date: '2026-07-01 12:00', key: 'android', successes: '15', failures: '5' },
    ]
    const secondRun = createAnalyticsFetchMock({ hourlyRows: refreshedHourlyRows })
    vi.stubGlobal('fetch', secondRun.fetchMock)

    const secondDate = new Date('2026-07-01T12:05:00.000Z')
    const second = await getPublicLiveUpdateMetricsCF(createContext(), secondDate)
    expect(secondRun.queries).toHaveLength(1)
    expect(secondRun.queries[0]).toContain(`'%Y-%m-%d %H:00'`)
    expect(second.updated_at).toBe('2026-07-01T12:05:00.000Z')
    expect(second.hourly_platforms).toEqual([{ date: '2026-07-01 12:00', ios: 96, android: 75 }])

    // Verify exact parity with an uncached full-15-query computation for the same referenceDate.
    vi.stubGlobal('caches', undefined)
    const parityRun = createAnalyticsFetchMock({ hourlyRows: refreshedHourlyRows })
    vi.stubGlobal('fetch', parityRun.fetchMock)
    const uncached = await getPublicLiveUpdateMetricsCF(createContext(), secondDate)
    expect(parityRun.queries).toHaveLength(15)
    expect(second).toEqual(uncached)
    expect(Object.keys(second)).toEqual(Object.keys(uncached))
  })

  it('uses 300s closed-day TTL during 00:00-00:59 UTC and rolls over cleanly at UTC midnight', async () => {
    vi.stubEnv('CF_ANALYTICS_TOKEN', 'analytics-token')
    vi.stubEnv('CF_ACCOUNT_ANALYTICS_ID', 'analytics-account')

    const memCache = createMemoryCache()
    memCache.stub()

    // 23:55 UTC on day 1 caches under v=1&day=2026-07-01.
    const day1Run = createAnalyticsFetchMock()
    vi.stubGlobal('fetch', day1Run.fetchMock)
    await getPublicLiveUpdateMetricsCF(createContext(), new Date('2026-07-01T23:55:00.000Z'))
    expect(day1Run.queries).toHaveLength(15)
    expect(memCache.store.has('http://localhost/.public-live-update-daily-metrics?v=1&day=2026-07-01')).toBe(true)

    // 00:00:01 UTC on day 2 rolls over to v=1&day=2026-07-02 with 300s settling TTL.
    const day2SettleRun = createAnalyticsFetchMock()
    vi.stubGlobal('fetch', day2SettleRun.fetchMock)
    await getPublicLiveUpdateMetricsCF(createContext(), new Date('2026-07-02T00:00:01.000Z'))
    expect(day2SettleRun.queries).toHaveLength(15)
    expect(memCache.store.get('http://localhost/.public-live-update-daily-metrics?v=1&day=2026-07-02')?.cacheControl).toBe('public, s-maxage=300')

    // After settling TTL expires at 01:00 UTC, v=1&day=2026-07-02 locks in for the remaining 23h.
    memCache.store.delete('http://localhost/.public-live-update-daily-metrics?v=1&day=2026-07-02')
    const day2LockedRun = createAnalyticsFetchMock()
    vi.stubGlobal('fetch', day2LockedRun.fetchMock)
    await getPublicLiveUpdateMetricsCF(createContext(), new Date('2026-07-02T01:00:00.000Z'))
    expect(day2LockedRun.queries).toHaveLength(15)
    expect(memCache.store.get('http://localhost/.public-live-update-daily-metrics?v=1&day=2026-07-02')?.cacheControl).toBe('public, s-maxage=82800')
  })

  it('never caches failed or partial closed-day query results', async () => {
    vi.stubEnv('CF_ANALYTICS_TOKEN', 'analytics-token')
    vi.stubEnv('CF_ACCOUNT_ANALYTICS_ID', 'analytics-account')

    const memCache = createMemoryCache()
    memCache.stub()

    // One of the 14 closed-day queries fails.
    const partialDailyFail = createAnalyticsFetchMock({
      failOnQuery: query => query.includes('country AS key') && query.includes('action, count()'),
    })
    vi.stubGlobal('fetch', partialDailyFail.fetchMock)
    await expect(
      getPublicLiveUpdateMetricsCF(createContext(), new Date('2026-07-01T12:00:00.000Z')),
    ).rejects.toThrow()
    expect(memCache.store.size).toBe(0)
    expect(memCache.cache.put).not.toHaveBeenCalled()

    // Hourly query fails on cold cache -> still must not cache partial refresh.
    const hourlyFail = createAnalyticsFetchMock({
      failOnQuery: query => query.includes(`'%Y-%m-%d %H:00'`),
    })
    vi.stubGlobal('fetch', hourlyFail.fetchMock)
    await expect(
      getPublicLiveUpdateMetricsCF(createContext(), new Date('2026-07-01T12:00:00.000Z')),
    ).rejects.toThrow()
    expect(memCache.store.size).toBe(0)
    expect(memCache.cache.put).not.toHaveBeenCalled()
  })

  it('accepts a 50ms closed-day cache hit without re-running the 14 closed-day queries', async () => {
    vi.useFakeTimers()
    vi.stubEnv('CF_ANALYTICS_TOKEN', 'analytics-token')
    vi.stubEnv('CF_ACCOUNT_ANALYTICS_ID', 'analytics-account')

    const memCache = createMemoryCache({ matchDelayMs: 50 })
    memCache.stub()

    const firstRun = createAnalyticsFetchMock()
    vi.stubGlobal('fetch', firstRun.fetchMock)
    const firstPromise = getPublicLiveUpdateMetricsCF(createContext(), new Date('2026-07-01T12:00:00.000Z'))
    await vi.advanceTimersByTimeAsync(60)
    await firstPromise
    expect(firstRun.queries).toHaveLength(15)

    // Second refresh hits the 50ms delayed closed-day cache (would miss at default 20ms).
    const secondRun = createAnalyticsFetchMock()
    vi.stubGlobal('fetch', secondRun.fetchMock)
    const secondPromise = getPublicLiveUpdateMetricsCF(createContext(), new Date('2026-07-01T12:05:00.000Z'))
    await vi.advanceTimersByTimeAsync(60)
    await secondPromise
    expect(secondRun.queries).toHaveLength(1)
    expect(secondRun.queries[0]).toContain(`'%Y-%m-%d %H:00'`)
  })

  it('uses 300s TTL for all-empty or all-zero closed-day AE results at 02:00 UTC and remaining-day TTL for non-empty results', async () => {
    vi.stubEnv('CF_ANALYTICS_TOKEN', 'analytics-token')
    vi.stubEnv('CF_ACCOUNT_ANALYTICS_ID', 'analytics-account')

    const referenceDate = new Date('2026-07-01T02:00:00.000Z')
    const cacheKey = 'http://localhost/.public-live-update-daily-metrics?v=1&day=2026-07-01'

    // 1. All-empty 200 OK Analytics Engine responses -> 300s TTL, not 22h (79200s).
    const emptyCache = createMemoryCache()
    emptyCache.stub()
    vi.stubGlobal('fetch', vi.fn(async () => analyticsResponse([], [])))

    const emptyMetrics = await getPublicLiveUpdateMetricsCF(createContext(), referenceDate)
    expect(emptyMetrics.success_rate).toBe(0)
    expect(emptyMetrics.daily).toEqual([])
    expect(emptyCache.store.get(cacheKey)?.cacheControl).toBe('public, s-maxage=300')

    // 2. All-zero aggregate rows -> still 300s TTL, not 22h (79200s).
    const zeroCache = createMemoryCache()
    zeroCache.stub()
    vi.stubGlobal('fetch', vi.fn(async (_url: string, init?: RequestInit) => {
      const query = String(init?.body ?? '')
      if (query.includes('SELECT date, sum(succeeded) AS successes')) {
        return analyticsResponse(
          [
            { name: 'date', type: 'String' },
            { name: 'successes', type: 'UInt64' },
            { name: 'failures', type: 'UInt64' },
            { name: 'first_tries', type: 'UInt64' },
          ],
          [{ date: '2026-06-30', successes: '0', failures: '0', first_tries: '0' }],
        )
      }
      if (query.includes('has_reset')) {
        return analyticsResponse(
          [
            { name: 'rollbacks', type: 'UInt64' },
            { name: 'outcomes', type: 'UInt64' },
          ],
          [{ rollbacks: '0', outcomes: '0' }],
        )
      }
      if (query.includes('zip_successes')) {
        return analyticsResponse(
          [
            { name: 'zip_successes', type: 'UInt64' },
            { name: 'zip_failures', type: 'UInt64' },
            { name: 'delta_successes', type: 'UInt64' },
            { name: 'delta_failures', type: 'UInt64' },
          ],
          [{ zip_successes: '0', zip_failures: '0', delta_successes: '0', delta_failures: '0' }],
        )
      }
      if (query.includes('SELECT action, count() AS devices') && !query.includes('AS key')) {
        return analyticsResponse(
          [
            { name: 'action', type: 'String' },
            { name: 'devices', type: 'UInt64' },
          ],
          [{ action: 'download_fail', devices: '0' }],
        )
      }
      return analyticsResponse([], [])
    }))

    await getPublicLiveUpdateMetricsCF(createContext(), referenceDate)
    expect(zeroCache.store.get(cacheKey)?.cacheControl).toBe('public, s-maxage=300')

    // 3. Non-empty closed-day response at 02:00 UTC -> remaining UTC day TTL (22h = 79200s).
    const populatedCache = createMemoryCache()
    populatedCache.stub()
    const populatedRun = createAnalyticsFetchMock()
    vi.stubGlobal('fetch', populatedRun.fetchMock)

    await getPublicLiveUpdateMetricsCF(createContext(), referenceDate)
    expect(populatedCache.store.get(cacheKey)?.cacheControl).toBe('public, s-maxage=79200')
  })

  it('uses 300s TTL when any core closed-day query returns empty while others have data, but keeps remaining-day TTL when only optional breakdowns are empty', async () => {
    vi.stubEnv('CF_ANALYTICS_TOKEN', 'analytics-token')
    vi.stubEnv('CF_ACCOUNT_ANALYTICS_ID', 'analytics-account')

    const referenceDate = new Date('2026-07-01T02:00:00.000Z')
    const cacheKey = 'http://localhost/.public-live-update-daily-metrics?v=1&day=2026-07-01'

    // Exact partial-empty repro: only `outcomes` returns empty while the other 13 closed-day queries succeed with data.
    const outcomesEmptyCache = createMemoryCache()
    outcomesEmptyCache.stub()
    const outcomesEmptyRun = createAnalyticsFetchMock({
      emptyOnQuery: query => query.includes('SELECT date, sum(succeeded) AS successes') && query.includes('GROUP BY date'),
    })
    vi.stubGlobal('fetch', outcomesEmptyRun.fetchMock)

    const partialMetrics = await getPublicLiveUpdateMetricsCF(createContext(), referenceDate)
    expect(partialMetrics.success_rate).toBe(0)
    expect(partialMetrics.daily).toEqual([])
    expect(partialMetrics.platforms.length).toBeGreaterThan(0)
    expect(outcomesEmptyCache.store.get(cacheKey)?.cacheControl).toBe('public, s-maxage=300')

    // Every other core closed-day query returning empty must also fall back to the 300s settling TTL.
    const otherCoreMatchers: Array<[string, (query: string) => boolean]> = [
      ['rollback', query => query.includes('has_reset')],
      ['platformsShare', query => query.includes('FROM device_usage')],
      ['platformsDaily', query => query.startsWith('SELECT date, platform AS key') && !query.includes(`'%Y-%m-%d %H:00'`)],
      ['platformsOutcome', query => query.includes('platform AS key') && query.includes('sum(succeeded)') && !query.startsWith('SELECT date, platform AS key')],
      ['countriesShare', query => query.includes('FROM device_info') && query.includes('blob10')],
      ['countriesOutcome', query => query.includes('country AS key') && query.includes('sum(succeeded)')],
      ['versionsShare', query => query.includes('FROM device_info') && query.includes('blob3')],
      ['versionsOutcome', query => query.includes('plugin_version AS key') && query.includes('sum(succeeded)')],
    ]

    for (const [label, matcher] of otherCoreMatchers) {
      const partialCache = createMemoryCache()
      partialCache.stub()
      const partialRun = createAnalyticsFetchMock({ emptyOnQuery: matcher })
      vi.stubGlobal('fetch', partialRun.fetchMock)

      await getPublicLiveUpdateMetricsCF(createContext(), referenceDate)
      expect(partialCache.store.get(cacheKey)?.cacheControl, `core query "${label}" empty should use 300s TTL`).toBe('public, s-maxage=300')
    }

    // Optional/zeroable queries (package + failure breakdowns) returning empty on a healthy day still get full-day TTL.
    const optionalEmptyCache = createMemoryCache()
    optionalEmptyCache.stub()
    const optionalEmptyRun = createAnalyticsFetchMock({
      emptyOnQuery: query =>
        query.includes('zip_successes')
        || query.includes('action, count()'),
    })
    vi.stubGlobal('fetch', optionalEmptyRun.fetchMock)

    const healthyZeroFailures = await getPublicLiveUpdateMetricsCF(createContext(), referenceDate)
    expect(healthyZeroFailures.success_rate).toBe(73.3)
    expect(healthyZeroFailures.failures).toEqual([])
    expect(healthyZeroFailures.zip_success_rate).toBeNull()
    expect(healthyZeroFailures.delta_success_rate).toBeNull()
    expect(optionalEmptyCache.store.get(cacheKey)?.cacheControl).toBe('public, s-maxage=79200')
  })
})
