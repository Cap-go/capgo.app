import type { Context } from 'hono'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { toAnalyticsEngineIndex } from '../supabase/functions/_backend/plugin_runtime/utils/analyticsEngineWrite.ts'
import {
  buildReadBandwidthUsageQuery as buildPluginReadBandwidthUsageQuery,
  buildReadDevicesCFQuery as buildPluginReadDevicesCFQuery,
  readStatsCF as readPluginStatsCF,
} from '../supabase/functions/_backend/plugin_runtime/utils/cloudflare.ts'
import { lintAnalyticsEngineSql } from '../supabase/functions/_backend/utils/analyticsEngineSqlLint.ts'
import { buildChannelPopulationCFQuery } from '../supabase/functions/_backend/utils/channel_impact_population.ts'
import {
  buildDeviceUsageCFQuery,
  buildLegacyCheckFailuresQueryCF,
  buildNativeObservePluginVersionsCFQuery,
  buildReadBandwidthUsageQuery,
  buildReadDevicesCFQuery,
  buildUpdateDeliveryTimingEventsCFQuery,
  readBandwidthUsageCF,
  readDeviceUsageCF,
  readStatsCF,
  readUpdateDeliveryTimingEventsCF,
} from '../supabase/functions/_backend/utils/cloudflare.ts'
import { buildRolloutVersionTotalsCFQuery } from '../supabase/functions/_backend/utils/cloudflare_rollout_stats.ts'
import { oversizeReverseDomainAppId } from './test-utils/oversize-app-id.ts'

const LONG_APP_ID = oversizeReverseDomainAppId()
const LONG_INDEX = toAnalyticsEngineIndex(LONG_APP_ID)

function context(env: Record<string, unknown>) {
  return {
    env: { CF_ANALYTICS_TOKEN: 'cf-analytics-token', CF_ACCOUNT_ANALYTICS_ID: 'cf-account-id', ...env },
    get: (key: string) => key === 'requestId' ? 'index-read-test' : undefined,
  } as unknown as Context
}

/** Stubs the Analytics Engine SQL API: records each query and answers with `data`. */
function stubAnalyticsEngine(
  data: Record<string, unknown>[],
  metaTypes: Partial<Record<string, string>> = {},
) {
  const queries: string[] = []
  vi.stubGlobal('fetch', vi.fn(async (_url: string, init?: RequestInit) => {
    queries.push(String(init?.body))
    const columns = Object.keys(data[0] ?? {})
    return new Response(JSON.stringify({
      meta: columns.map(name => ({ name, type: metaTypes[name] ?? 'String' })),
      data: data.map(row => Object.fromEntries(
        Object.entries(row).map(([name, value]) => [name, value instanceof Date ? value.toISOString().replace('T', ' ').slice(0, 19) : String(value)]),
      )),
      rows: data.length,
    }), { status: 200, headers: { 'content-type': 'application/json' } })
  }))
  return queries
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('analytics engine reads of app ids over the 96-byte index limit', () => {
  it('filters every app-scoped query on the mapped index, never the raw app id', () => {
    const queries = [
      buildDeviceUsageCFQuery(LONG_APP_ID, '2026-09-01', '2026-10-01'),
      buildReadBandwidthUsageQuery(LONG_APP_ID, '2026-09-01', '2026-10-01'),
      buildPluginReadBandwidthUsageQuery(LONG_APP_ID, '2026-09-01', '2026-10-01'),
      buildReadDevicesCFQuery({ app_id: LONG_APP_ID, limit: 10 }, false),
      buildPluginReadDevicesCFQuery({ app_id: LONG_APP_ID, limit: 10 }, false),
      buildLegacyCheckFailuresQueryCF({ appId: LONG_APP_ID, start: '2026-09-01', end: '2026-10-01' }),
      buildNativeObservePluginVersionsCFQuery(LONG_APP_ID),
      buildChannelPopulationCFQuery(LONG_APP_ID, 'production', undefined, new Date('2026-09-01T00:00:00Z')),
      buildRolloutVersionTotalsCFQuery([{ appId: LONG_APP_ID, channel: { id: 1, name: 'production' }, versionName: '1.0.0', start: '2026-09-01' }], '2026-10-01'),
      buildUpdateDeliveryTimingEventsCFQuery({ start_date: '2026-09-01', end_date: '2026-09-02', actions: ['set'], app_ids: [LONG_APP_ID] }),
      buildUpdateDeliveryTimingEventsCFQuery({ start_date: '2026-09-01', end_date: '2026-09-02', actions: ['set'], app_ids: [LONG_APP_ID, 'com.example.app'] }),
    ]
    for (const query of queries) {
      expect(query).toContain(`'${LONG_INDEX}'`)
      expect(query).not.toContain(LONG_APP_ID)
      expect(lintAnalyticsEngineSql(query)).toEqual([])
    }
    expect(buildReadDevicesCFQuery({ app_id: LONG_APP_ID, limit: 10 }, false)).toContain(`index1 = '${LONG_INDEX}'`)
    expect(buildDeviceUsageCFQuery(LONG_APP_ID, '2026-09-01', '2026-10-01')).toContain(`app_id = '${LONG_INDEX}'`)
  })

  it('keeps short app ids as the raw index', () => {
    expect(buildReadDevicesCFQuery({ app_id: 'com.example.app', limit: 10 }, false)).toContain(`index1 = 'com.example.app'`)
  })

  it('accepts the real or the mapped app id as the delivery timing cursor', () => {
    const base = { start_date: '2026-09-01', end_date: '2026-09-02', actions: ['set'] }
    const cursor = { created_at: '2026-09-01T10:00:00Z', device_id: 'device-1', action: 'set' }
    const fromReal = buildUpdateDeliveryTimingEventsCFQuery({ ...base, after_cursor: { ...cursor, app_id: LONG_APP_ID } })
    const fromIndex = buildUpdateDeliveryTimingEventsCFQuery({ ...base, after_cursor: { ...cursor, app_id: LONG_INDEX } })
    expect(fromReal).toBe(fromIndex)
    expect(fromReal).toContain(`index1 > '${LONG_INDEX}'`)
  })

  it('reports the real app id on MAU, bandwidth and stats rows', async () => {
    const mauQueries = stubAnalyticsEngine(
      [{ date: '2026-09-01', app_id: LONG_INDEX, org_id: 'org-1', mau: '3' }],
      { mau: 'UInt64' },
    )
    await expect(readDeviceUsageCF(context({ DEVICE_USAGE: {} }), LONG_APP_ID, '2026-09-01', '2026-10-01', { throwOnError: true }))
      .resolves
      .toEqual([{ date: '2026-09-01', app_id: LONG_APP_ID, org_id: 'org-1', mau: 3 }])
    expect(mauQueries[0]).toContain(`app_id = '${LONG_INDEX}'`)

    stubAnalyticsEngine(
      [{ date: '2026-09-01', app_id: LONG_INDEX, bandwidth: '10' }],
      { bandwidth: 'Float64' },
    )
    await expect(readBandwidthUsageCF(context({ BANDWIDTH_USAGE: {} }), LONG_APP_ID, '2026-09-01', '2026-10-01', { throwOnError: true }))
      .resolves
      .toEqual([{ date: '2026-09-01', app_id: LONG_APP_ID, bandwidth: 10 }])

    const statsRow = { app_id: LONG_INDEX, device_id: 'device-1', action: 'set', version_name: '1.0.0', metadata: '', created_at: '2026-09-01 00:00:00' }
    for (const read of [readStatsCF, readPluginStatsCF]) {
      const statsQueries = stubAnalyticsEngine([statsRow])
      const rows = await read(context({ APP_LOG: {} }), { app_id: LONG_APP_ID, limit: 10 })
      expect(rows.map(row => row.app_id)).toEqual([LONG_APP_ID])
      expect(statsQueries[0]).toContain(`app_id = '${LONG_INDEX}'`)
    }
  })

  it('restores real app ids on scoped delivery timing reads and keeps the index on platform-wide scans', async () => {
    const row = {
      app_id: LONG_INDEX,
      device_id: 'device-1',
      action: 'set',
      version_name: '1.0.0',
      metadata: '',
      duration_ms: '0',
      sample_weight: '1',
      created_at: '2026-09-01 00:00:00',
    }
    stubAnalyticsEngine([row])
    const scoped = await readUpdateDeliveryTimingEventsCF(context({ APP_LOG: {} }), { start_date: '2026-09-01', end_date: '2026-09-02', actions: ['set'], app_ids: [LONG_APP_ID, 'com.example.app'] })
    expect(scoped.map(event => event.app_id)).toEqual([LONG_APP_ID])

    stubAnalyticsEngine([row])
    const global = await readUpdateDeliveryTimingEventsCF(context({ APP_LOG: {} }), { start_date: '2026-09-01', end_date: '2026-09-02', actions: ['set'] })
    expect(global.map(event => event.app_id)).toEqual([LONG_INDEX])
  })
})
