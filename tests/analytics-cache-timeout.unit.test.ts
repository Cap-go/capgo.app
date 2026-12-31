import type { Context } from 'hono'
import type { ConsoleQueryRequest } from '../backend/functions/_backend/private/console_query_sql.ts'
import type { AdvisoryFeed } from '../backend/functions/shared/security_advisory.ts'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { CACHE_MATCH_TIMEOUT_MS, CacheHelper } from '../backend/functions/_backend/utils/cache.ts'
import { mockPgClient } from './support/reylo-mock-client.ts'

const mocks = vi.hoisted(() => ({
  cloudlog: vi.fn(),
  cloudlogErr: vi.fn(),
  checkPermission: vi.fn(async () => true),
  getDeniedChannelIdsForPermission: vi.fn(async () => new Set<number>()),
  countAllApps: vi.fn(),
  countAllUpdates: vi.fn(),
  countAllUpdatesExternal: vi.fn(),
  readChannelDevicePopulation: vi.fn(),
  readDeviceVersionCounts: vi.fn(),
  readStatsVersion: vi.fn(),
  readUpdateDeliveryTimingEventsCF: vi.fn(),
  readLegacyCheckFailuresCF: vi.fn(),
  readLegacyDownloadFailsCF: vi.fn(),
  runQueryToCFA: vi.fn(),
  catalogQuery: vi.fn(),
  userQuery: vi.fn(),
  releaseClient: vi.fn(),
  withRlsContext: vi.fn(),
}))

vi.mock('../backend/functions/_backend/utils/logging.ts', () => ({
  cloudlog: mocks.cloudlog,
  cloudlogErr: mocks.cloudlogErr,
  serializeError: (error: unknown) => error,
}))

vi.mock('../backend/functions/_backend/utils/hono_jwt.ts', () => ({
  middlewareAuth: async (c: Context, next: () => Promise<void>) => {
    c.set('auth', { userId: '11111111-1111-4111-8111-111111111111' } as never)
    await next()
  },
}))

vi.mock('../backend/functions/_backend/utils/org_billing_gate.ts', () => ({
  orgBillingGate: () => async (_c: Context, next: () => Promise<void>) => {
    await next()
  },
}))

vi.mock('../backend/functions/_backend/utils/rbac.ts', () => ({
  checkPermission: mocks.checkPermission,
  getDeniedChannelIdsForPermission: mocks.getDeniedChannelIdsForPermission,
}))

vi.mock('../backend/functions/_backend/utils/stats.ts', () => ({
  countAllApps: mocks.countAllApps,
  countAllUpdates: mocks.countAllUpdates,
  countAllUpdatesExternal: mocks.countAllUpdatesExternal,
  readChannelDevicePopulation: mocks.readChannelDevicePopulation,
  readDeviceVersionCounts: mocks.readDeviceVersionCounts,
  readStatsVersion: mocks.readStatsVersion,
}))

vi.mock('../backend/functions/_backend/utils/cloudflare.ts', async (importOriginal) => {
  const original = await importOriginal<typeof import('../backend/functions/_backend/utils/cloudflare.ts')>()
  return {
    ...original,
    readUpdateDeliveryTimingEventsCF: mocks.readUpdateDeliveryTimingEventsCF,
    readLegacyCheckFailuresCF: mocks.readLegacyCheckFailuresCF,
    readLegacyDownloadFailsCF: mocks.readLegacyDownloadFailsCF,
    runQueryToCFA: mocks.runQueryToCFA,
  }
})

vi.mock('../backend/functions/_backend/utils/pg_rls.ts', async (importOriginal) => {
  const original = await importOriginal<typeof import('../backend/functions/_backend/utils/pg_rls.ts')>()
  return {
    ...original,
    authPrincipal: () => ({ kind: 'anon' as const }),
    withRlsContext: mocks.withRlsContext,
  }
})

vi.mock('../backend/functions/_backend/utils/pg.ts', async (importOriginal) => {
  const original = await importOriginal<typeof import('../backend/functions/_backend/utils/pg.ts')>()
  const client = Object.assign(
    mockPgClient(async (text: string) => {
      if (text.includes('AS foreign_keys'))
        return mocks.catalogQuery(text)
      if (text.includes('FROM "public"."orgs"'))
        return mocks.userQuery(text)
      return { rows: [] }
    }),
    { release: mocks.releaseClient },
  )
  return {
    ...original,
    getPgClient: vi.fn(async () => ({ connect: async () => client })),
    closeClient: vi.fn(),
  }
})

const { app: publicStatsApp } = await import('../backend/functions/_backend/private/public_stats.ts')
const { app: updateDeliveryApp } = await import('../backend/functions/_backend/private/update_delivery_stats.ts')
const { app: bundleInstallApp } = await import('../backend/functions/_backend/private/bundle_install_stats.ts')
const { readReleaseLive } = await import('../backend/functions/_backend/private/release_live.ts')
const { app: channelImpactApp } = await import('../backend/functions/_backend/private/channel_impact.ts')
const { clearConsoleQueryCatalogCache, runConsoleQuery } = await import('../backend/functions/_backend/private/console_query_run.ts')
const {
  configurableSecurityAdvisoryFeedLoader,
  fixtureAdvisoryFeedForTests,
} = await import('../backend/functions/_backend/utils/security_advisory_feed.ts')

const SLOW_CACHE_HIT_MS = 50
const FIXED_NOW = new Date('2026-07-01T12:00:00.000Z')

function stubDelayedCache(entries: Record<string, unknown>, delayMs = SLOW_CACHE_HIT_MS) {
  const store = new Map<string, Response>()
  for (const [url, payload] of Object.entries(entries)) {
    store.set(url, new Response(JSON.stringify(payload), {
      headers: { 'Content-Type': 'application/json' },
    }))
  }
  const cache = {
    match: vi.fn(async (req: Request) => {
      await new Promise(resolve => setTimeout(resolve, delayMs))
      return store.get(req.url)?.clone()
    }),
    put: vi.fn(async (req: Request, res: Response) => {
      store.set(req.url, res.clone())
    }),
    delete: vi.fn(async (req: Request) => store.delete(req.url)),
  }
  vi.stubGlobal('caches', {
    default: cache,
    open: vi.fn().mockResolvedValue(cache),
  })
  return { cache, store }
}

describe('heavy analytics CacheHelper 200ms read timeout', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    clearConsoleQueryCatalogCache()
    vi.useFakeTimers()
    vi.setSystemTime(FIXED_NOW)
    mocks.userQuery.mockResolvedValue({ rows: [{ row: { id: '11111111-1111-4111-8111-111111111111' } }] })
  })

  afterEach(() => {
    vi.restoreAllMocks()
    vi.useRealTimers()
    vi.unstubAllEnvs()
    vi.unstubAllGlobals()
  })

  it('keeps the default CacheHelper timeout at 20ms while heavy callers pass 200ms', () => {
    expect(CACHE_MATCH_TIMEOUT_MS).toBe(20)
    expect(SLOW_CACHE_HIT_MS).toBeGreaterThan(CACHE_MATCH_TIMEOUT_MS)
  })

  it('public_stats accepts 50ms cache hits for / and /live_updates without querying upstream', async () => {
    const matchSpy = vi.spyOn(CacheHelper.prototype, 'matchJson')
    const cachedWebsiteStats = { apps: 2500, updates: 2_000_000_000, stars: 900 }
    const cachedLiveMetrics = {
      success_rate: 98.1,
      first_try_rate: 94.2,
      first_day_rate: null,
      first_day_success_rate: null,
      rollback_rate: 1.2,
      zip_success_rate: 95.5,
      delta_success_rate: 98.8,
      period_days: 30,
      daily_window_days: 90,
      updated_at: FIXED_NOW.toISOString(),
      daily: [{ date: '2026-06-30', success_rate: 98.1 }],
      daily_platforms: [{ date: '2026-06-30', ios: 98.5, android: 97.7 }],
      daily_platforms_sparkline: [{ date: '2026-06-30', ios: 98.5, android: 97.7 }],
      hourly_platforms: [{ date: '2026-07-01 11:00', ios: 99, android: 98 }],
      failures: [],
      platforms: [],
      countries: [],
      updater_versions: [],
    }
    stubDelayedCache({
      'http://localhost/.public-website-stats': cachedWebsiteStats,
      'http://localhost/.public-live-update-metrics': cachedLiveMetrics,
    })

    const websitePending = publicStatsApp.request('http://localhost/')
    await vi.advanceTimersByTimeAsync(60)
    const websiteRes = await websitePending
    expect(websiteRes.status).toBe(200)
    expect(await websiteRes.json()).toEqual(cachedWebsiteStats)

    const livePending = publicStatsApp.request('http://localhost/live_updates')
    await vi.advanceTimersByTimeAsync(60)
    const liveRes = await livePending
    expect(liveRes.status).toBe(200)
    expect(await liveRes.json()).toEqual(cachedLiveMetrics)

    expect(mocks.countAllApps).not.toHaveBeenCalled()
    expect(mocks.countAllUpdates).not.toHaveBeenCalled()
    expect(mocks.runQueryToCFA).not.toHaveBeenCalled()
    expect(matchSpy).toHaveBeenCalledTimes(2)
    for (const call of matchSpy.mock.calls)
      expect(call[1]).toEqual({ timeoutMs: 200 })
  })

  it('update_delivery_stats accepts a 50ms cache hit without querying Analytics Engine', async () => {
    const matchSpy = vi.spyOn(CacheHelper.prototype, 'matchJson')
    const cachedResponse = {
      scope: 'app',
      labels: ['2026-06-25'],
      period: { requested_days: 7, actual_days: 1, start: '2026-06-25T00:00:00.000Z', end: '2026-07-01T23:59:59.999Z' },
      overview: { samples: 12, devices: 10, p50_ms: 420, p75_ms: 600, p95_ms: 1200, p99_ms: 1800 },
      daily: { samples: [12], p50_ms: [420], p75_ms: [600], p95_ms: [1200], p99_ms: [1800] },
    }
    stubDelayedCache({
      'http://localhost/.update-delivery-stats?scope=app&scopeId=com.example.app&days=7': cachedResponse,
    })

    const pending = updateDeliveryApp.request('http://localhost/', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ scope: 'app', app_id: 'com.example.app', days: 7 }),
    }, { APP_LOG: {} })
    await vi.advanceTimersByTimeAsync(60)
    const res = await pending

    expect(res.status).toBe(200)
    expect(await res.json()).toEqual(cachedResponse)
    expect(mocks.readUpdateDeliveryTimingEventsCF).not.toHaveBeenCalled()
    expect(matchSpy).toHaveBeenCalledWith(expect.any(Request), { timeoutMs: 200 })
  })

  it('bundle_install_stats accepts a 50ms cache hit without querying Analytics Engine', async () => {
    const matchSpy = vi.spyOn(CacheHelper.prototype, 'matchJson')
    const cachedResponse = {
      period: { requested_days: 7, actual_days: 7, start: '2026-06-25T00:00:00.000Z', end: '2026-07-01T23:59:59.999Z' },
      bundles: [{
        version_name: '1.2.3',
        install: 100,
        fail: 2,
        success_rate: 98,
        timing: { samples: 90, p50_ms: 300, p70_ms: 450, p90_ms: 900, p95_ms: 1100 },
      }],
      totals: { install: 100, fail: 2, success_rate: 98 },
      legacy_check_failures: null,
      legacy_check_failures_by_bundle: [],
    }
    stubDelayedCache({
      'http://localhost/.bundle-install-stats?appId=com.example.app&days=7&channelId=': cachedResponse,
    })

    const pending = bundleInstallApp.request('http://localhost/', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ app_id: 'com.example.app', days: 7 }),
    }, { APP_LOG: {} })
    await vi.advanceTimersByTimeAsync(60)
    const res = await pending

    expect(res.status).toBe(200)
    expect(await res.json()).toEqual(cachedResponse)
    expect(mocks.readUpdateDeliveryTimingEventsCF).not.toHaveBeenCalled()
    expect(mocks.readLegacyCheckFailuresCF).not.toHaveBeenCalled()
    expect(matchSpy).toHaveBeenCalledWith(expect.any(Request), { timeoutMs: 200 })
  })

  it('release_live accepts 50ms cache hits for candidates and activity without querying Analytics Engine', async () => {
    const matchSpy = vi.spyOn(CacheHelper.prototype, 'matchJson')
    const bucket = String(Math.floor(FIXED_NOW.getTime() / (60 * 1000)))
    const deployedAt = '2026-07-01T11:00:00.000Z'
    const candidates = {
      channels: [{
        id: 42,
        name: 'production',
        public: true,
        current: {
          bundle_id: 10,
          version_name: '1.2.3',
          channel_id: 42,
          channel_name: 'production',
          deployed_at: deployedAt,
        },
        rollout: null,
      }],
      deployments: [{
        bundle_id: 10,
        version_name: '1.2.3',
        channel_id: 42,
        channel_name: 'production',
        deployed_at: deployedAt,
      }],
    }
    const activity = {
      window: { start: deployedAt, end: FIXED_NOW.toISOString(), bucket_minutes: 1, truncated: false },
      totals: { get: 50, install: 48, fail: 2, success_rate: 96 },
      adoption: { devices_on_release: 48, total_devices: 100, percent: 48 },
      failures: [],
      failed_devices: { total: 2, recovered: 1, stuck: 1 },
      legacy_check_failures: null,
      series: [],
      rollout: null,
      generated_at: FIXED_NOW.toISOString(),
    }
    const activityParams = new URLSearchParams({
      appId: 'com.example.app',
      channelId: '42',
      version: '1.2.3',
      since: deployedAt,
      rollout: '',
      bucket,
    })
    stubDelayedCache({
      [`http://localhost/.release-live-candidates?appId=com.example.app&v=4&bucket=${bucket}`]: candidates,
      [`http://localhost/.release-live-activity?${activityParams.toString()}`]: activity,
    })

    const ctx = {
      env: { VERSION_USAGE: {}, APP_LOG: {} },
      req: { url: 'http://localhost/private/release_live' },
      get: () => undefined,
    } as unknown as Context

    const pending = readReleaseLive(ctx as never, 'com.example.app', 42)
    await vi.advanceTimersByTimeAsync(120)
    const result = await pending

    expect(result.release?.version_name).toBe('1.2.3')
    if (result.release)
      expect(result.totals.install).toBe(48)
    expect(mocks.runQueryToCFA).not.toHaveBeenCalled()
    expect(mocks.readDeviceVersionCounts).not.toHaveBeenCalled()
    expect(matchSpy).toHaveBeenCalledTimes(2)
    for (const call of matchSpy.mock.calls)
      expect(call[1]).toEqual({ timeoutMs: 200 })
  })

  it('release_live also passes timeoutMs 200 for named bundle and adoption caches on 50ms hits', async () => {
    const matchSpy = vi.spyOn(CacheHelper.prototype, 'matchJson')
    const candidatesBucket = String(Math.floor(FIXED_NOW.getTime() / (60 * 1000)))
    const adoptionBucket = String(Math.floor(FIXED_NOW.getTime() / (300 * 1000)))
    const uploadedAt = '2026-07-01T10:00:00.000Z'
    const candidates = {
      channels: [{ id: 42, name: 'production', public: true, current: null, rollout: null }],
      deployments: [],
    }
    const namedBundle = {
      bundle: {
        bundle_id: 99,
        version_name: '2.0.0',
        channel_id: null,
        channel_name: null,
        deployed_at: uploadedAt,
      },
    }
    mocks.runQueryToCFA.mockResolvedValue([])
    mocks.readLegacyDownloadFailsCF.mockResolvedValue(new Map())
    mocks.readLegacyCheckFailuresCF.mockResolvedValue([])
    stubDelayedCache({
      [`http://localhost/.release-live-candidates?appId=com.example.app&v=4&bucket=${candidatesBucket}`]: candidates,
      [`http://localhost/.release-live-candidates?appId=com.example.app&version=2.0.0&bucket=${candidatesBucket}`]: namedBundle,
      [`http://localhost/.release-live-adoption?appId=com.example.app&channelId=42&channelName=production&bucket=${adoptionBucket}`]: {
        '2.0.0': 40,
        '1.0.0': 60,
      },
    })

    const ctx = {
      env: { VERSION_USAGE: {}, APP_LOG: {} },
      req: { url: 'http://localhost/private/release_live' },
      get: () => undefined,
    } as unknown as Context

    const pending = readReleaseLive(ctx as never, 'com.example.app', 42, '2.0.0')
    await vi.advanceTimersByTimeAsync(250)
    const result = await pending

    expect(result.release?.version_name).toBe('2.0.0')
    if (result.release)
      expect(result.adoption).toEqual({ devices_on_release: 40, total_devices: 100, percent: 40 })
    expect(mocks.readDeviceVersionCounts).not.toHaveBeenCalled()
    expect(matchSpy).toHaveBeenCalledTimes(4)
    for (const call of matchSpy.mock.calls)
      expect(call[1]).toEqual({ timeoutMs: 200 })
  })

  it('channel_impact accepts a 50ms population cache hit without running device_info scan', async () => {
    const matchSpy = vi.spyOn(CacheHelper.prototype, 'matchJson')
    const bucket = String(Math.floor(FIXED_NOW.getTime() / (120 * 1000)))
    mocks.withRlsContext.mockResolvedValueOnce({
      id: 42,
      name: 'production',
      public: true,
      allow_device_self_set: false,
      paused_at: null,
      disable_auto_update: 'none',
      disable_auto_update_under_native: false,
      ios: true,
      android: true,
      electron: false,
      allow_prod: true,
      allow_dev: true,
      allow_device: true,
      allow_emulator: true,
      update_package: null,
      rollout_enabled: false,
      rollout_percentage_bps: 0,
      rollout_paused_at: null,
      current_bundle: { id: 1, name: '1.0.0' },
      rollout_bundle: null,
      previous_bundle: null,
      bundles: [{ id: 2, name: '1.1.0', deleted: false, has_zip: true }],
      app_allows_self_assignment: false,
    })
    stubDelayedCache({
      [`http://localhost/.channel-impact-population?appId=com.example.app&channelId=42&channelName=production&bucket=${bucket}`]: {
        total_devices: 25,
        truncated: false,
        overrides_truncated: false,
        groups: [],
      },
    })

    const pending = channelImpactApp.request('http://localhost/', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        app_id: 'com.example.app',
        channel_id: 42,
        targets: [{ kind: 'bundle', version_id: 2 }],
      }),
    })
    await vi.advanceTimersByTimeAsync(60)
    const res = await pending

    expect(res.status).toBe(200)
    const body = await res.json() as { total_devices: number }
    expect(body.total_devices).toBe(25)
    expect(mocks.readChannelDevicePopulation).not.toHaveBeenCalled()
    expect(matchSpy).toHaveBeenCalledWith(expect.any(Request), { timeoutMs: 200 })
  })

  it('console_query_run accepts a 50ms catalog cache hit without querying pg_catalog', async () => {
    const matchSpy = vi.spyOn(CacheHelper.prototype, 'matchJson')
    const catalogPayload = {
      columns: [{ table_name: 'orgs', column_name: 'id', udt: 'uuid' }],
      foreign_keys: [],
      functions: [],
    }
    const cache = {
      match: vi.fn(async () => {
        await new Promise(resolve => setTimeout(resolve, SLOW_CACHE_HIT_MS))
        return new Response(JSON.stringify(catalogPayload), {
          headers: { 'Content-Type': 'application/json' },
        })
      }),
      put: vi.fn(),
      delete: vi.fn(),
    }
    vi.stubGlobal('caches', {
      default: cache,
      open: vi.fn().mockResolvedValue(cache),
    })

    const ctx = {
      get: () => undefined,
      req: { url: 'https://api.capgo.app/private/console/query', header: () => undefined },
    } as unknown as Context
    const request: ConsoleQueryRequest = {
      kind: 'table',
      name: 'orgs',
      args: [],
      operations: [{ method: 'select', args: ['id'] }],
    }
    const session = { role: 'authenticated' as const, claims: { sub: '11111111-1111-4111-8111-111111111111' } }

    const pending = runConsoleQuery(ctx, request, session)
    await vi.advanceTimersByTimeAsync(60)
    const result = await pending

    expect(result.error).toBeNull()
    expect(mocks.catalogQuery).not.toHaveBeenCalled()
    expect(matchSpy).toHaveBeenCalledWith(expect.any(Request), { timeoutMs: 200 })
  })

  it('security_advisory_feed accepts a 50ms cache hit without fetching upstream', async () => {
    const matchSpy = vi.spyOn(CacheHelper.prototype, 'matchJson')
    const feed: AdvisoryFeed = fixtureAdvisoryFeedForTests()
    const fetchMock = vi.fn()
    vi.stubGlobal('fetch', fetchMock)
    vi.stubEnv('SECURITY_ADVISORIES_BASE_URL', 'https://advisories.example.test')

    const keyUrl = `http://localhost/private/security-advisories-feed?${new URLSearchParams({ base: 'https://advisories.example.test' }).toString()}`
    stubDelayedCache({ [keyUrl]: feed })

    const ctx = {
      env: { SECURITY_ADVISORIES_BASE_URL: 'https://advisories.example.test' },
      req: { url: 'http://localhost/private/security_advisories' },
      get: () => undefined,
    } as unknown as Context

    const pending = configurableSecurityAdvisoryFeedLoader.loadFeed(ctx)
    await vi.advanceTimersByTimeAsync(60)
    const loaded = await pending

    expect(loaded).toEqual(feed)
    expect(fetchMock).not.toHaveBeenCalled()
    expect(matchSpy).toHaveBeenCalledWith(expect.any(Request), { timeoutMs: 200 })
  })
})
