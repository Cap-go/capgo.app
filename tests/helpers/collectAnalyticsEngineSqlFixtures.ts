import type { Context } from 'hono'
import {
  buildDeviceVersionCountsCFQuery,
  buildNativeObserveIssueSummaryCFQuery,
  buildNativeObservePluginTotalDevicesCFQuery,
  buildNativeObservePluginVersionsCFQuery,
  buildReadDevicesCFQuery,
  buildUpdateDeliveryTimingEventsCFQuery,
  countDevicesCF,
  countInstallSourcesCF,
  countUpdatesFromLogsCF,
  countUpdatesFromLogsExternalCF,
  readBandwidthUsageCF,
  readDevicesCF,
  readDeviceUsageCF,
  readDeviceVersionCountsCF,
  readNativeVersionUsageCF,
  readStatsCF,
  readStatsVersionCF,
  readUpdateDeliveryTimingEventsCF,
} from '../../backend/functions/_backend/utils/cloudflare.ts'
import {
  buildRolloutLegacyFailsCFQuery,
  buildRolloutVersionTotalsCFQuery,
} from '../../backend/functions/_backend/utils/cloudflare_rollout_stats.ts'
import { getPublicLiveUpdateMetricsCF } from '../../backend/functions/_backend/utils/public_live_update_metrics.ts'
import {
  buildNotificationStatsQuery,
} from '../../backend/functions/_backend/utils/nativeNotifications.ts'
import { releaseLiveTestUtils } from '../../backend/functions/_backend/private/release_live.ts'

export interface AnalyticsEngineSqlFixture {
  name: string
  query: string
}

const SAMPLE_APP_ID = 'com.example.app'
const SAMPLE_DEVICE_ID = '11111111-1111-4111-8111-111111111111'
const SAMPLE_START = '2026-06-01 00:00:00'
const SAMPLE_END = '2026-07-01 00:00:00'
const SAMPLE_REFERENCE_DATE = new Date('2026-07-01T00:00:00.000Z')

function createAnalyticsEngineSqlResponse(query: string) {
  const lowerQuery = query.toLowerCase()
  const fields = new Set<string>()

  for (const match of query.matchAll(/\bAS\s+(\w+)\b/g)) {
    fields.add(match[1])
  }

  const scalarDefaults: Record<string, string> = {
    count: '0',
    total: '0',
    mau: '0',
    installs: '0',
    fails: '0',
    failures: '0',
    bandwidth: '0',
    updates: '0',
    apps_count: '0',
    active_apps: '0',
    total_bandwidth: '0',
    android_devices: '0',
    ios_devices: '0',
    electron_devices: '0',
    total_devices: '0',
    active_orgs: '0',
    success_rate: '0',
    failure_rate: '0',
    total_actions: '0',
    device_count: '0',
    failed: '0',
    set: '0',
    get: '0',
    downloads: '0',
    storage_bytes: '0',
    bandwidth_bytes: '0',
    bundles_created: '0',
    apps_created: '0',
    uploads: '0',
    date: '2026-01-01',
    day: '2026-01-01',
    p50_ms: '0',
    p75_ms: '0',
    p95_ms: '0',
    p99_ms: '0',
    samples: '0',
    sample_weight: '1',
    duration_ms: '0',
    app_id: 'com.example.app',
    org_id: 'org-id',
    device_id: '11111111-1111-4111-8111-111111111111',
    version_name: '1.0.0',
    install_source: 'app_store',
    plugin_version: '8.0.0',
    platform: 'android',
    version_build: '1',
    action: 'get',
    metadata: '{}',
    first_at: '2026-06-01 00:00:00',
    created_at: '2026-01-01 00:00:00',
  }

  for (const name of Object.keys(scalarDefaults)) {
    if (lowerQuery.includes(name))
      fields.add(name)
  }

  if (fields.size === 0)
    fields.add('count')

  const row: Record<string, string> = {}
  const meta = [...fields].map((name) => {
    row[name] = scalarDefaults[name] ?? '0'
    const stringField = name.includes('id')
      || name.includes('source')
      || name.includes('name')
      || name.includes('version')
      || name.includes('date')
      || name === 'day'
      || name.includes('platform')
      || name.includes('action')
      || name.includes('metadata')
      || name.includes('created_at')
      || name.includes('app_id')
      || name.includes('org_id')
    return { name, type: name === 'first_at' ? 'DateTime' : stringField ? 'String' : 'UInt64' }
  })

  return new Response(JSON.stringify({
    meta,
    data: [row],
    rows: 1,
    rows_before_limit_at_least: 1,
  }), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  })
}

function createMockContext() {
  return {
    env: {
      SUPABASE_URL: 'http://localhost:54321',
      SUPABASE_SERVICE_ROLE_KEY: 'service-role-key',
      CF_ANALYTICS_TOKEN: 'cf-analytics-token',
      CF_ACCOUNT_ANALYTICS_ID: 'cf-account-id',
      DEVICE_INFO: {},
      DEVICE_USAGE: {},
      BANDWIDTH_USAGE: {},
      VERSION_USAGE: {},
      APP_LOG: {},
      APP_LOG_EXTERNAL: {},
    },
    req: {
      url: 'http://localhost/private/devices',
      raw: { cf: { country: 'US' }, headers: new Headers() },
    },
    get: (key: string) => key === 'requestId' ? 'analytics-sql-fixture' : undefined,
  } as unknown as Context
}

export interface AnalyticsEngineSqlCapture {
  fixtures: AnalyticsEngineSqlFixture[]
  setPendingName: (name: string) => void
  restore: () => void
}

export function installAnalyticsEngineSqlCapture(): AnalyticsEngineSqlCapture {
  const fixtures: AnalyticsEngineSqlFixture[] = []
  const pendingCounts = new Map<string, number>()
  const state = { pendingName: 'unknown' }
  const originalFetch = globalThis.fetch
  const originalCaches = globalThis.caches

  globalThis.fetch = (async (_url: string, init?: RequestInit) => {
    const query = String(init?.body ?? '').trim()
    if (query) {
      const count = pendingCounts.get(state.pendingName) ?? 0
      pendingCounts.set(state.pendingName, count + 1)
      const name = count === 0 ? state.pendingName : `${state.pendingName}[${count}]`
      fixtures.push({ name, query })
    }
    return createAnalyticsEngineSqlResponse(query)
  }) as typeof fetch

  globalThis.caches = {
    open: async () => ({
      match: async () => null,
      put: async () => undefined,
    }),
  } as unknown as CacheStorage

  return {
    fixtures,
    setPendingName: (name: string) => {
      state.pendingName = name
    },
    restore: () => {
      globalThis.fetch = originalFetch
      globalThis.caches = originalCaches
    },
  }
}

export async function collectAnalyticsEngineSqlFixtures(): Promise<AnalyticsEngineSqlFixture[]> {
  const capture = installAnalyticsEngineSqlCapture()
  const previousAnalyticsToken = process.env.CF_ANALYTICS_TOKEN
  const previousAnalyticsAccountId = process.env.CF_ACCOUNT_ANALYTICS_ID
  process.env.CF_ANALYTICS_TOKEN = 'cf-analytics-token'
  process.env.CF_ACCOUNT_ANALYTICS_ID = 'cf-account-id'

  try {
    const context = createMockContext()

    async function captureCall(name: string, fn: () => Promise<unknown>) {
      capture.setPendingName(name)
      await fn()
    }

    const rolloutWindows = [
      { appId: SAMPLE_APP_ID, channel: { id: 42, name: 'production' }, versionName: '1.2.3', start: '2026-06-30 23:00:00' },
      { appId: SAMPLE_APP_ID, channel: { id: 43, name: 'beta' }, versionName: '2.0.0', start: '2026-06-30 12:00:00' },
    ]
    const staticFixtures: AnalyticsEngineSqlFixture[] = [
      {
        name: 'releaseLive.buildSeriesQueryCF.channel',
        query: releaseLiveTestUtils.buildSeriesQueryCF(
          SAMPLE_APP_ID,
          '1.2.3',
          Date.parse('2026-06-30T22:00:00.000Z'),
          Date.parse('2026-07-01T00:00:00.000Z'),
          5,
          { id: 42, name: 'production' },
        ),
      },
      {
        name: 'releaseLive.buildFailuresQueryCF.channel',
        query: releaseLiveTestUtils.buildFailuresQueryCF(
          SAMPLE_APP_ID,
          '1.2.3',
          Date.parse('2026-06-30T22:00:00.000Z'),
          Date.parse('2026-07-01T00:00:00.000Z'),
          { id: 42, name: 'production' },
        ),
      },
      {
        name: 'releaseLive.buildFailedDevicesQueryCF.channel',
        query: releaseLiveTestUtils.buildFailedDevicesQueryCF(
          SAMPLE_APP_ID,
          '1.2.3',
          Date.parse('2026-06-30T22:00:00.000Z'),
          Date.parse('2026-07-01T00:00:00.000Z'),
          { id: 42, name: 'production' },
        ),
      },
      { name: 'buildRolloutVersionTotalsCFQuery.channels', query: buildRolloutVersionTotalsCFQuery(rolloutWindows, SAMPLE_END) },
      { name: 'buildRolloutLegacyFailsCFQuery.channels', query: buildRolloutLegacyFailsCFQuery(rolloutWindows, SAMPLE_END) },
      {
        name: 'buildDeviceVersionCountsCFQuery.channelOverrides',
        query: buildDeviceVersionCountsCFQuery(SAMPLE_APP_ID, 'production', {
          into: [SAMPLE_DEVICE_ID],
          elsewhere: ['22222222-2222-4222-8222-222222222222'],
        }),
      },
      {
        name: 'buildNotificationStatsQuery.app',
        query: buildNotificationStatsQuery({
          dataset: 'notification_events',
          appId: SAMPLE_APP_ID,
          days: 7,
          now: SAMPLE_REFERENCE_DATE,
        }),
      },
      {
        name: 'buildNotificationStatsQuery.orgApps',
        query: buildNotificationStatsQuery({
          dataset: 'notification_events',
          appIds: [SAMPLE_APP_ID, 'com.example.app2'],
          days: 7,
          now: SAMPLE_REFERENCE_DATE,
        }),
      },
      {
        name: 'buildUpdateDeliveryTimingEventsCFQuery.app',
        query: buildUpdateDeliveryTimingEventsCFQuery({
          start_date: SAMPLE_START,
          end_date: SAMPLE_END,
          actions: ['download_complete', 'download_0'],
          app_ids: [SAMPLE_APP_ID],
          limit: 10,
        }),
      },
      {
        name: 'buildUpdateDeliveryTimingEventsCFQuery.platformPairing',
        query: buildUpdateDeliveryTimingEventsCFQuery({
          start_date: SAMPLE_START,
          end_date: SAMPLE_END,
          actions: [
            'download_complete',
            'download_zip_complete',
            'download_0',
            'download_zip_start',
            'download_manifest_start',
          ],
          limit: 50_000,
        }),
      },
      {
        name: 'buildNativeObserveIssueSummaryCFQuery.default',
        query: buildNativeObserveIssueSummaryCFQuery({
          app_id: SAMPLE_APP_ID,
          start_date: SAMPLE_START,
          end_date: SAMPLE_END,
          actions: ['app_crash', 'app_launch_ready'],
          issue_actions: ['app_crash'],
        }),
      },
      {
        name: 'buildNativeObservePluginVersionsCFQuery.default',
        query: buildNativeObservePluginVersionsCFQuery(SAMPLE_APP_ID, 12),
      },

      {
        name: 'buildReadDevicesCFQuery.default',
        query: buildReadDevicesCFQuery({ app_id: SAMPLE_APP_ID, limit: 10 }, false),
      },
      {
        name: 'buildNativeObservePluginTotalDevicesCFQuery.default',
        query: buildNativeObservePluginTotalDevicesCFQuery(SAMPLE_APP_ID),
      },

      {
        name: 'buildReadDevicesCFQuery.installSources',
        query: buildReadDevicesCFQuery({
          app_id: SAMPLE_APP_ID,
          installSources: ['app_store', 'testflight'],
          cursor: `${SAMPLE_START}|${SAMPLE_DEVICE_ID}`,
          limit: 10,
        }, false),
      },
      {
        name: 'buildReadDevicesCFQuery.customIdMode',
        query: buildReadDevicesCFQuery({
          app_id: SAMPLE_APP_ID,
          search: 'demo',
          version_name: '1.0.0',
          deviceIds: [SAMPLE_DEVICE_ID],
          order: [{ key: 'updated_at', sortable: 'desc' }],
          limit: 10,
        }, true),
      },
      {
        name: 'buildReadDevicesCFQuery.customIds',
        query: buildReadDevicesCFQuery({
          app_id: SAMPLE_APP_ID,
          customIds: ['user-123'],
          order: [{ key: 'updated_at', sortable: 'desc' }],
          limit: 10,
        }, false),
      },
    ]

    await captureCall('readDeviceUsageCF', () => readDeviceUsageCF(context, SAMPLE_APP_ID, SAMPLE_START, SAMPLE_END))
    await captureCall('readBandwidthUsageCF', () => readBandwidthUsageCF(context, SAMPLE_APP_ID, SAMPLE_START, SAMPLE_END))
    await captureCall('readStatsVersionCF', () => readStatsVersionCF(context, SAMPLE_APP_ID, SAMPLE_START, SAMPLE_END))
    await captureCall('readStatsVersionCF.channel', () => readStatsVersionCF(context, SAMPLE_APP_ID, SAMPLE_START, SAMPLE_END, { id: 42, name: 'production' }))
    await captureCall('readStatsVersionCF.channelWithLegacyGets', () => readStatsVersionCF(context, SAMPLE_APP_ID, SAMPLE_START, SAMPLE_END, { id: 42, name: 'production' }, { includeUnattributedGets: true }))
    await captureCall('readNativeVersionUsageCF', () => readNativeVersionUsageCF(context, SAMPLE_APP_ID, SAMPLE_START, SAMPLE_END))
    await captureCall('readDeviceVersionCountsCF', () => readDeviceVersionCountsCF(context, SAMPLE_APP_ID, 'production'))
    await captureCall('countInstallSourcesCF', () => countInstallSourcesCF(context, SAMPLE_APP_ID))
    await captureCall('countDevicesCF', () => countDevicesCF(context, SAMPLE_APP_ID, false, [SAMPLE_DEVICE_ID], '1.0.0', 'demo'))
    await captureCall('readDevicesCF', () => readDevicesCF(context, {
      app_id: SAMPLE_APP_ID,
      installSources: ['app_store'],
      search: 'demo',
      limit: 10,
    }, false))
    await captureCall('readUpdateDeliveryTimingEventsCF', () => readUpdateDeliveryTimingEventsCF(context, {
      start_date: SAMPLE_START,
      end_date: SAMPLE_END,
      actions: ['download_complete', 'download_0', 'download_zip_start'],
      app_ids: [SAMPLE_APP_ID],
      limit: 10,
    }))
    await captureCall('readStatsCF', () => readStatsCF(context, {
      app_id: SAMPLE_APP_ID,
      start_date: SAMPLE_START,
      end_date: SAMPLE_END,
      search: 'demo',
      actions: ['get', 'set'],
      deviceIds: [SAMPLE_DEVICE_ID],
      version_name: '1.2.3',
      order: [{ key: 'created_at', sortable: 'desc' }],
      limit: 10,
    }))
    await captureCall('countUpdatesFromLogsCF', () => countUpdatesFromLogsCF(context, SAMPLE_REFERENCE_DATE))
    await captureCall('countUpdatesFromLogsExternalCF', () => countUpdatesFromLogsExternalCF(context, SAMPLE_REFERENCE_DATE))
    await captureCall('getPublicLiveUpdateMetricsCF', () => getPublicLiveUpdateMetricsCF(context, SAMPLE_REFERENCE_DATE))

    return [...staticFixtures, ...capture.fixtures]
  }
  finally {
    if (previousAnalyticsToken === undefined)
      delete process.env.CF_ANALYTICS_TOKEN
    else process.env.CF_ANALYTICS_TOKEN = previousAnalyticsToken
    if (previousAnalyticsAccountId === undefined)
      delete process.env.CF_ACCOUNT_ANALYTICS_ID
    else process.env.CF_ACCOUNT_ANALYTICS_ID = previousAnalyticsAccountId
    capture.restore()
  }
}
