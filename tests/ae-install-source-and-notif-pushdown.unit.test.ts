import type { Context } from 'hono'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { lintAnalyticsEngineSql } from '../backend/functions/_backend/utils/analyticsEngineSqlLint.ts'
import { buildReadDevicesCFQuery, readDevicesCF } from '../backend/functions/_backend/utils/cloudflare.ts'
import { buildNotificationRegistryLookupQuery } from '../backend/functions/_backend/utils/nativeNotifications.ts'

function createContextMock() {
  return {
    env: {
      SUPABASE_URL: 'http://localhost:54321',
      SUPABASE_SERVICE_ROLE_KEY: 'service-role-key',
      CF_ANALYTICS_TOKEN: 'cf-analytics-token',
      CF_ACCOUNT_ANALYTICS_ID: 'cf-account-id',
      DEVICE_INFO: {},
    },
    req: { url: 'http://localhost/private/devices' },
    get: vi.fn((key: string) => (key === 'requestId' ? 'test-request' : undefined)),
  } as unknown as Context
}

const DEVICE_META = [
  { name: 'device_id', type: 'String' },
  { name: 'version_name', type: 'String' },
  { name: 'plugin_version', type: 'String' },
  { name: 'os_version', type: 'String' },
  { name: 'custom_id', type: 'String' },
  { name: 'version_build', type: 'String' },
  { name: 'default_channel', type: 'String' },
  { name: 'key_id', type: 'String' },
  { name: 'install_source', type: 'String' },
  { name: 'country_code', type: 'String' },
  { name: 'platform', type: 'Float64' },
  { name: 'is_prod', type: 'Float64' },
  { name: 'is_emulator', type: 'Float64' },
  { name: 'updated_at', type: 'DateTime' },
]

function makeDeviceRow(overrides: Partial<Record<string, unknown>> = {}) {
  return {
    device_id: '11111111-1111-4111-8111-111111111111',
    version_name: '1.0.0',
    plugin_version: '8.0.0',
    os_version: '18.0',
    custom_id: 'user-1',
    version_build: '1',
    default_channel: 'production',
    key_id: '',
    install_source: 'app_store',
    country_code: 'FR',
    platform: 1,
    is_prod: 1,
    is_emulator: 0,
    updated_at: '2026-04-04 03:05:59',
    ...overrides,
  }
}

afterEach(() => {
  vi.unstubAllGlobals()
})

describe('readDevicesCF install_source pushdown', () => {
  const countryCodeArgMax = 'argMax(blob10, if(blob10 != \'\', timestamp, toDateTime(\'1970-01-01 00:00:00\'))) AS country_code'

  it.concurrent('pushes single and multiple installSources into outerConditions with country_code and search parity', () => {
    const singleQuery = buildReadDevicesCFQuery({
      app_id: 'com.example.app',
      installSources: ['app_store'],
      search: 'demo',
      limit: 50,
    }, false)
    const singleGroupBy = singleQuery.indexOf('GROUP BY blob1')
    expect(singleQuery.indexOf(`install_source = 'app_store'`)).toBeGreaterThan(singleGroupBy)
    expect(singleQuery).toContain(countryCodeArgMax)
    expect(singleQuery).not.toContain(`toLower(device_id)`)
    expect(singleQuery).toContain(`position('demo' IN toLower(custom_id)) > 0 OR position('demo' IN toLower(version_name)) > 0`)
    expect(lintAnalyticsEngineSql(singleQuery)).toEqual([])

    const multiQuery = buildReadDevicesCFQuery({
      app_id: 'com.example.app',
      installSources: ['app_store', 'testflight', 'app_store'],
      limit: 50,
    }, false)
    const multiGroupBy = multiQuery.indexOf('GROUP BY blob1')
    expect(multiQuery.indexOf(`install_source IN ('app_store', 'testflight')`)).toBeGreaterThan(multiGroupBy)
    expect(multiQuery).toContain(countryCodeArgMax)
    expect(lintAnalyticsEngineSql(multiQuery)).toEqual([])
  })

  it.concurrent('preserves empty installSources behavior and filters out blank install source values', () => {
    const emptyListQuery = buildReadDevicesCFQuery({
      app_id: 'com.example.app',
      installSources: [],
      search: 'demo',
      limit: 50,
    }, false)
    expect(emptyListQuery).not.toContain(`install_source =`)
    expect(emptyListQuery).not.toContain(`install_source IN`)
    expect(emptyListQuery).not.toContain('blob10')
    expect(emptyListQuery).toContain(`position('demo' IN toLower(device_id)) > 0`)
    expect(lintAnalyticsEngineSql(emptyListQuery)).toEqual([])

    const mixedEmptyQuery = buildReadDevicesCFQuery({
      app_id: 'com.example.app',
      installSources: ['app_store', ''],
      limit: 50,
    }, false)
    expect(mixedEmptyQuery).toContain(`install_source = 'app_store'`)
    expect(lintAnalyticsEngineSql(mixedEmptyQuery)).toEqual([])

    const onlyEmptyQuery = buildReadDevicesCFQuery({
      app_id: 'com.example.app',
      installSources: [''],
      limit: 50,
    }, false)
    expect(onlyEmptyQuery.indexOf('1 = 0')).toBeGreaterThan(onlyEmptyQuery.indexOf('GROUP BY blob1'))
    expect(lintAnalyticsEngineSql(onlyEmptyQuery)).toEqual([])
  })

  it.concurrent('hex-encodes installSources containing quotes or backslashes without unsafe SQL literals', () => {
    const query = buildReadDevicesCFQuery({
      app_id: 'com.example.app',
      installSources: ['play\'store', 'corp\\sideload'],
      limit: 50,
    }, false)

    expect(query.indexOf('hex(install_source) IN (\'706C61792773746F7265\', \'636F72705C736964656C6F6164\')')).toBeGreaterThan(query.indexOf('GROUP BY blob1'))
    expect(lintAnalyticsEngineSql(query)).toEqual([])
  })

  it.concurrent('combines pushed installSources with platform, channel, version, customIds, cursor, sort, and offset', () => {
    const query = buildReadDevicesCFQuery({
      app_id: 'com.example.app',
      installSources: ['app_store', 'play_store'],
      platform: 'ios',
      default_channel: 'production',
      version_name: '2.0.0',
      customIds: ['cust-1'],
      deviceIds: ['11111111-1111-4111-8111-111111111111'],
      cursor: '2026-04-04 03:05:59|11111111-1111-4111-8111-111111111111',
      order: [{ key: 'updated_at', sortable: 'desc' }],
      offset: 100,
      limit: 50,
    }, true)

    const groupBy = query.indexOf('GROUP BY blob1')
    expect(query.indexOf(`blob1 = '11111111-1111-4111-8111-111111111111'`)).toBeLessThan(groupBy)
    expect(query.indexOf(`install_source IN ('app_store', 'play_store')`)).toBeGreaterThan(groupBy)
    expect(query.indexOf('platform = 1')).toBeGreaterThan(groupBy)
    expect(query.indexOf(`default_channel = 'production'`)).toBeGreaterThan(groupBy)
    expect(query.indexOf(`version_name = '2.0.0'`)).toBeGreaterThan(groupBy)
    expect(query.indexOf(`custom_id = 'cust-1'`)).toBeGreaterThan(groupBy)
    expect(query.indexOf(`custom_id != ''`)).toBeGreaterThan(groupBy)
    expect(query).toContain('ORDER BY updated_at DESC, device_id ASC')
    expect(query).toContain('LIMIT 51')
    expect(query).toContain('OFFSET 100')
    expect(query).toContain(countryCodeArgMax)
    expect(lintAnalyticsEngineSql(query)).toEqual([])
  })

  it('runs a single AE query when installSources is set without updated_at bounds and returns country_code', async () => {
    const queries: string[] = []
    vi.stubGlobal('fetch', vi.fn(async (_url: string, init?: RequestInit) => {
      queries.push(String(init?.body ?? ''))
      return Response.json({
        meta: DEVICE_META,
        data: [makeDeviceRow({ install_source: 'testflight', country_code: 'DE' })],
      })
    }))

    const devices = await readDevicesCF(createContextMock(), {
      app_id: 'com.example.app',
      installSources: ['app_store', 'testflight'],
      limit: 50,
    }, false)

    expect(queries).toHaveLength(1)
    const sql = queries[0]!
    expect(sql).toContain(countryCodeArgMax)
    expect(sql.indexOf(`install_source IN ('app_store', 'testflight')`)).toBeGreaterThan(sql.indexOf('GROUP BY blob1'))
    expect(sql).not.toContain('blob1 IN')
    expect(lintAnalyticsEngineSql(sql)).toEqual([])
    expect(devices).toHaveLength(1)
    expect(devices[0]?.install_source).toBe('testflight')
    expect(devices[0]?.country_code).toBe('DE')
  })

  it('runs a single AE query when combining installSources and deviceIds without updated_at bounds', async () => {
    const queries: string[] = []
    vi.stubGlobal('fetch', vi.fn(async (_url: string, init?: RequestInit) => {
      queries.push(String(init?.body ?? ''))
      return Response.json({
        meta: DEVICE_META,
        data: [makeDeviceRow({ device_id: 'dev-1', install_source: 'app_store', country_code: 'US' })],
      })
    }))

    const devices = await readDevicesCF(createContextMock(), {
      app_id: 'com.example.app',
      deviceIds: ['dev-1', 'dev-2'],
      installSources: ['app_store'],
      limit: 50,
    }, false)

    expect(queries).toHaveLength(1)
    const sql = queries[0]!
    const groupBy = sql.indexOf('GROUP BY blob1')
    expect(sql.indexOf(`blob1 IN ('dev-1', 'dev-2')`)).toBeLessThan(groupBy)
    expect(sql.indexOf(`install_source = 'app_store'`)).toBeGreaterThan(groupBy)
    expect(sql).toContain(countryCodeArgMax)
    expect(devices.map(d => d.device_id)).toEqual(['dev-1'])
  })

  it('skips device_id in exact JS post-filter search when installSources is pushed down', async () => {
    const queries: string[] = []
    vi.stubGlobal('fetch', vi.fn(async (_url: string, init?: RequestInit) => {
      queries.push(String(init?.body ?? ''))
      return Response.json({
        meta: DEVICE_META,
        data: [
          makeDeviceRow({ device_id: 'match\'only-device-id', custom_id: 'other', version_name: '1.0.0' }),
          makeDeviceRow({ device_id: 'dev-2', custom_id: 'match\'custom', version_name: '1.0.0' }),
          makeDeviceRow({ device_id: 'dev-3', custom_id: 'other', version_name: 'match\'version' }),
        ],
      })
    }))

    const devices = await readDevicesCF(createContextMock(), {
      app_id: 'com.example.app',
      installSources: ['app_store'],
      search: 'match\'',
      limit: 50,
    }, false)

    expect(queries).toHaveLength(1)
    expect(queries[0]).not.toContain('toLower(device_id)')
    expect(queries[0]).toContain(`install_source = 'app_store'`)
    expect(devices.map(d => d.device_id)).toEqual(['dev-2', 'dev-3'])
  })

  it('returns empty without querying AE when installSources contains only empty strings and no updated_at bounds', async () => {
    const fetchMock = vi.fn()
    vi.stubGlobal('fetch', fetchMock)

    const devices = await readDevicesCF(createContextMock(), {
      app_id: 'com.example.app',
      installSources: [''],
      limit: 50,
    }, false)

    expect(devices).toEqual([])
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it.each([
    ['updated_at_gt', { updated_at_gt: '2026-04-04T03:05:59.000Z' }],
    ['updated_at_lte', { updated_at_lte: '2026-04-05T03:05:59.000Z' }],
    ['both updated_at bounds', { updated_at_gt: '2026-04-04T03:05:59.000Z', updated_at_lte: '2026-04-05T03:05:59.000Z' }],
  ])('preserves the two-query path when %s is set with installSources', async (_label, timeFilter) => {
    const queries: string[] = []
    vi.stubGlobal('fetch', vi.fn(async (_url: string, init?: RequestInit) => {
      const sql = String(init?.body ?? '')
      queries.push(sql)
      if (queries.length === 1) {
        return Response.json({
          meta: [{ name: 'device_id', type: 'String' }],
          data: [{ device_id: 'dev-1' }, { device_id: 'dev-2' }],
        })
      }
      return Response.json({
        meta: DEVICE_META,
        data: [makeDeviceRow({ device_id: 'dev-1', install_source: '', country_code: 'JP' })],
      })
    }))

    const devices = await readDevicesCF(createContextMock(), {
      app_id: 'com.example.app',
      installSources: ['app_store'],
      ...timeFilter,
      limit: 50,
    }, false)

    expect(queries).toHaveLength(2)
    expect(queries[0]).toContain('SELECT blob1 AS device_id')
    expect(queries[0]).toContain(`AND blob9 != ''`)
    expect(queries[0]).toContain(`install_source = 'app_store'`)
    expect(queries[1]).toContain(`blob1 IN ('dev-1', 'dev-2')`)
    expect(queries[1]).toContain(countryCodeArgMax)
    expect(queries[1]).not.toContain(`install_source = 'app_store'`)
    expect(lintAnalyticsEngineSql(queries[0]!)).toEqual([])
    expect(lintAnalyticsEngineSql(queries[1]!)).toEqual([])
    expect(devices).toHaveLength(1)
    expect(devices[0]?.country_code).toBe('JP')
  })
})

describe('buildNotificationRegistryLookupQuery inner blob1 pushdown', () => {
  it.concurrent('pushes blob1 equality into innerConditions before GROUP BY blob1 while keeping outer output shape', () => {
    const query = buildNotificationRegistryLookupQuery({
      dataset: 'notification_registry',
      appId: 'com.demo.app',
      deviceKey: 'device-key-123',
      now: new Date('2026-05-06T00:00:00Z'),
    })

    const groupByIndex = query.indexOf('GROUP BY blob1')
    const innerDeviceIndex = query.indexOf(`blob1 = 'device-key-123'`)
    const outerDeviceIndex = query.indexOf(`device_key = 'device-key-123'`)

    expect(groupByIndex).toBeGreaterThan(-1)
    expect(innerDeviceIndex).toBeGreaterThan(-1)
    expect(innerDeviceIndex).toBeLessThan(groupByIndex)
    expect(outerDeviceIndex).toBeGreaterThan(groupByIndex)
    expect(query).toContain('SELECT *\nFROM (')
    expect(query).toContain('argMax(blob1, timestamp) AS device_key,')
    expect(query).toContain('max(timestamp) AS updated_at')
    expect(query).toContain('WHERE active = 1 AND consent = 1 AND device_key = \'device-key-123\'')
    expect(lintAnalyticsEngineSql(query)).toEqual([])
  })

  it.concurrent('escapes special characters in pushed-down deviceKey predicate', () => {
    const query = buildNotificationRegistryLookupQuery({
      dataset: 'notification_registry',
      appId: 'com.demo.app',
      buckets: ['0a'],
      deviceKey: `dev'ice\\key`,
      now: new Date('2026-05-06T00:00:00Z'),
    })

    const groupByIndex = query.indexOf('GROUP BY blob1')
    const innerDeviceIndex = query.indexOf(`blob1 = 'dev''ice\\\\key'`)
    const outerDeviceIndex = query.indexOf(`device_key = 'dev''ice\\\\key'`)

    expect(innerDeviceIndex).toBeGreaterThan(-1)
    expect(innerDeviceIndex).toBeLessThan(groupByIndex)
    expect(outerDeviceIndex).toBeGreaterThan(groupByIndex)
  })

  it.concurrent('combines deviceKey pushdown with deviceKeyAfter, recipientKey, tag, and orderByDeviceKey', () => {
    const query = buildNotificationRegistryLookupQuery({
      dataset: 'notification_registry',
      appId: 'com.demo.app',
      buckets: ['0a'],
      recipientKey: 'recipient-1',
      deviceKey: 'device-2',
      deviceKeyAfter: 'device-1',
      tag: 'Beta Users',
      orderByDeviceKey: true,
      limit: 25,
      now: new Date('2026-05-06T00:00:00Z'),
    })

    const groupByIndex = query.indexOf('GROUP BY blob1')
    expect(query.indexOf(`blob1 = 'device-2'`)).toBeLessThan(groupByIndex)
    expect(query.indexOf(`blob1 > 'device-1'`)).toBeLessThan(groupByIndex)
    expect(query.indexOf(`recipient_key = 'recipient-1'`)).toBeGreaterThan(groupByIndex)
    expect(query.indexOf(`device_key = 'device-2'`)).toBeGreaterThan(groupByIndex)
    expect(query.indexOf(`device_key > 'device-1'`)).toBeGreaterThan(groupByIndex)
    expect(query.indexOf(`position('|beta_users|' IN tags) > 0`)).toBeGreaterThan(groupByIndex)
    expect(query).toContain('ORDER BY device_key ASC')
    expect(query).toContain('LIMIT 25')
    expect(lintAnalyticsEngineSql(query)).toEqual([])
  })

  it.concurrent('does not emit blob1 equality when deviceKey is omitted', () => {
    const query = buildNotificationRegistryLookupQuery({
      dataset: 'notification_registry',
      appId: 'com.demo.app',
      buckets: ['0a'],
      recipientKey: 'recipient-1',
      now: new Date('2026-05-06T00:00:00Z'),
    })

    expect(query).not.toContain('blob1 =')
    expect(query).not.toContain('device_key =')
  })
})
