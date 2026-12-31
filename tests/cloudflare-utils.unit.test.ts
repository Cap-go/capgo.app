import type { Context } from 'hono'
import { brotliCompressSync, brotliDecompressSync } from 'node:zlib'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as analyticsEngineSqlString from '../backend/functions/_backend/plugin_runtime/utils/analyticsEngineSqlString.ts'
import { AnalyticsEngineSearchBudgetExceededError, buildAnalyticsEngineSqlContainsLower, collectExactAnalyticsEngineSearchPage, countExactAnalyticsEngineSearchMatches, encodeAnalyticsEngineSqlHex, MAX_EXACT_DEVICES_CANDIDATE_PAGE_SIZE, normalizeAnalyticsEngineCursorTime } from '../backend/functions/_backend/plugin_runtime/utils/analyticsEngineSqlString.ts'
import { buildReadBandwidthUsageQuery as buildPluginReadBandwidthUsageQuery, buildReadDevicesCFQuery as buildPluginReadDevicesCFQuery, trackBandwidthUsageCF as trackPluginBandwidthUsageCF } from '../backend/functions/_backend/plugin_runtime/utils/cloudflare.ts'
import { lintAnalyticsEngineSql } from '../backend/functions/_backend/utils/analyticsEngineSqlLint.ts'
import { BANDWIDTH_EVENT_TIME_SQL, buildDeviceIdsByInstallSourcesQuery, buildReadBandwidthUsageQuery, buildReadDevicesCFQuery, CloudflareAnalyticsHttpError, computeCfaRateLimitDelayMs, countDevicesCF, countInstallSourcesCF, formatDateCF, parseCfaRetryAfterMs, readBandwidthUsageCF, ReadDevicesIncompleteScanError, readDevicesCF, readDeviceUsageCF, readStatsCF, readStatsInsightsCF, readStatsVersionCF, runQueryToCFA, trackBandwidthUsageCF } from '../backend/functions/_backend/utils/cloudflare.ts'
import { readDevices } from '../backend/functions/_backend/utils/stats.ts'
import { readDevicesSB, readStatsVersionSB } from '../backend/functions/_backend/utils/supabase.ts'
import { mockPgClient } from './support/reylo-mock-client.ts'

const pgMocks = vi.hoisted(() => ({
  getPgClient: vi.fn(),
  runtimeKey: undefined as string | undefined,
}))

vi.mock('hono/adapter', async (importOriginal) => {
  const actual = await importOriginal<typeof import('hono/adapter')>()
  return {
    ...actual,
    env: (c: Context, runtime?: Parameters<typeof actual.env>[1]) => (pgMocks.runtimeKey === 'workerd' ? (c as Context & { env?: Record<string, unknown> }).env ?? {} : actual.env(c, runtime)),
    getRuntimeKey: () => pgMocks.runtimeKey ?? actual.getRuntimeKey(),
  }
})

vi.mock('../backend/functions/_backend/utils/pg.ts', async importOriginal => ({
  ...await importOriginal<typeof import('../backend/functions/_backend/utils/pg.ts')>(),
  getPgClient: pgMocks.getPgClient,
  closeClient: vi.fn(),
}))

function createContextMock() {
  return {
    env: {
      SUPABASE_URL: 'http://localhost:54321',
      SUPABASE_SERVICE_ROLE_KEY: 'service-role-key',
      CF_ANALYTICS_TOKEN: 'cf-analytics-token',
      CF_ACCOUNT_ANALYTICS_ID: 'cf-account-id',
      BANDWIDTH_USAGE: {},
    },
    req: { url: 'http://localhost/private/devices' },
    get: vi.fn((key: string) => key === 'requestId' ? 'test-request' : undefined),
  }
}

beforeEach(() => {
  pgMocks.getPgClient.mockReset()
  pgMocks.runtimeKey = undefined
  vi.unstubAllGlobals()
})

afterEach(() => {
  vi.useRealTimers()
})

describe('buildReadDevicesCFQuery', () => {
  it.concurrent('applies default device_id cursor pagination when no order is provided', () => {
    const query = buildReadDevicesCFQuery({
      app_id: 'com.example.app',
      cursor: '2026-04-04 03:05:59|11111111-1111-4111-8111-111111111111',
      limit: 1,
    }, false)

    const groupByIndex = query.indexOf('GROUP BY blob1')
    const cursorIndex = query.indexOf(`WHERE device_id > '11111111-1111-4111-8111-111111111111'`)

    expect(groupByIndex).toBeGreaterThan(-1)
    expect(cursorIndex).toBeGreaterThan(groupByIndex)
    expect(query).toContain('ORDER BY device_id ASC')
  })

  const installSourceArgMax = 'argMax(blob9, if(blob9 != \'\', timestamp, toDateTime(\'1970-01-01 00:00:00\'))) AS install_source'

  it.concurrent('reads install_source from blob9 on default device listing', () => {
    const query = buildReadDevicesCFQuery({
      app_id: 'com.example.app',
      limit: 1,
    }, false)

    expect(query).toContain(installSourceArgMax)
    expect(query).not.toContain('blob10')
  })

  it.concurrent('reads install_source from blob9 in plugin-runtime device listing', () => {
    const query = buildPluginReadDevicesCFQuery({
      app_id: 'com.example.app',
      limit: 1,
    }, false)

    expect(query).toContain(installSourceArgMax)
  })

  it.concurrent('does not read country code for custom id listing without device ids', () => {
    const query = buildReadDevicesCFQuery({
      app_id: 'com.example.app',
      limit: 1,
    }, true)

    expect(query).toContain('custom_id != \'\'')
    expect(query).not.toContain('blob5 != \'\'')
    expect(query).not.toContain('blob10')
  })

  it.concurrent('reads country code when devices are requested by id', () => {
    const query = buildReadDevicesCFQuery({
      app_id: 'com.example.app',
      deviceIds: ['11111111-1111-4111-8111-111111111111'],
      limit: 1,
    }, false)

    expect(query).toContain('argMax(blob10, if(blob10 != \'\', timestamp, toDateTime(\'1970-01-01 00:00:00\'))) AS country_code')
  })

  it.concurrent('pushes installSources into outer filter with country code and search parity', () => {
    const query = buildReadDevicesCFQuery({
      app_id: 'com.example.app',
      installSources: ['app_store', 'testflight'],
      search: 'abc',
      limit: 1,
    }, false)

    const groupByIndex = query.indexOf('GROUP BY blob1')
    expect(query.indexOf(`install_source IN ('app_store', 'testflight')`)).toBeGreaterThan(groupByIndex)
    expect(query).toContain('argMax(blob10, if(blob10 != \'\', timestamp, toDateTime(\'1970-01-01 00:00:00\'))) AS country_code')
    expect(query).not.toContain('toLower(device_id)')
  })

  it.concurrent('applies descending cursor pagination after device grouping', () => {
    const query = buildReadDevicesCFQuery({
      app_id: 'com.example.app',
      cursor: '2026-04-04 03:05:59|11111111-1111-4111-8111-111111111111',
      limit: 1,
      order: [{ key: 'updated_at', sortable: 'desc' }],
    }, false)

    const groupByIndex = query.indexOf('GROUP BY blob1')
    const cursorIndex = query.indexOf(`WHERE (updated_at < toDateTime('2026-04-04 03:05:59')`)
    const tiebreakerIndex = query.indexOf(`AND device_id > '11111111-1111-4111-8111-111111111111'`)

    expect(groupByIndex).toBeGreaterThan(-1)
    expect(cursorIndex).toBeGreaterThan(groupByIndex)
    expect(tiebreakerIndex).toBeGreaterThan(cursorIndex)
    expect(query).not.toContain(`AND (timestamp < toDateTime('2026-04-04 03:05:59')`)
    expect(query).toContain(`ORDER BY updated_at DESC, device_id ASC`)
  })

  it.concurrent('applies ascending cursor pagination after device grouping', () => {
    const query = buildReadDevicesCFQuery({
      app_id: 'com.example.app',
      cursor: '2026-04-04 03:05:59|11111111-1111-4111-8111-111111111111',
      limit: 1,
      order: [{ key: 'updated_at', sortable: 'asc' }],
    }, false)

    const cursorIndex = query.indexOf(`WHERE (updated_at > toDateTime('2026-04-04 03:05:59')`)
    const tiebreakerIndex = query.indexOf(`AND device_id > '11111111-1111-4111-8111-111111111111'`)

    expect(query).toContain(`WHERE (updated_at > toDateTime('2026-04-04 03:05:59')`)
    expect(tiebreakerIndex).toBeGreaterThan(cursorIndex)
    expect(query).toContain(`ORDER BY updated_at ASC, device_id ASC`)
  })

  it.concurrent('builds install source device lookup from non-empty blob9 rows', () => {
    const query = buildDeviceIdsByInstallSourcesQuery('com.example.app', ['app_store', 'amazon_appstore'])

    expect(query).toContain(`WHERE index1 = 'com.example.app' AND blob9 != ''`)
    expect(query).toContain('GROUP BY blob1')
    expect(query).toContain(`install_source IN ('app_store', 'amazon_appstore')`)
  })
  it.concurrent('filters devices with updated_at greater than the provided timestamp', () => {
    const query = buildReadDevicesCFQuery({
      app_id: 'com.example.app',
      updated_at_gt: '2026-04-04T03:05:59.000Z',
      limit: 1,
    }, false)

    const groupByIndex = query.indexOf('GROUP BY blob1')
    const innerFilterIndex = query.indexOf(`timestamp > toDateTime('2026-04-04 03:05:59')`)
    const outerFilterIndex = query.indexOf(`WHERE updated_at > toDateTime('2026-04-04 03:05:59')`)

    expect(groupByIndex).toBeGreaterThan(-1)
    expect(innerFilterIndex).toBeGreaterThan(-1)
    expect(innerFilterIndex).toBeLessThan(groupByIndex)
    expect(outerFilterIndex).toBeGreaterThan(groupByIndex)
  })

  it.concurrent('filters devices by latest aggregated platform and version after grouping', () => {
    const query = buildReadDevicesCFQuery({
      app_id: 'com.example.app',
      platform: 'ios',
      version_name: '1.2.3',
      limit: 1,
    }, false)

    const groupByIndex = query.indexOf('GROUP BY blob1')
    const outerWhereIndex = query.indexOf('WHERE platform = 1 AND version_name = \'1.2.3\'')
    const altOuterWhereIndex = query.indexOf('WHERE version_name = \'1.2.3\' AND platform = 1')

    expect(query).not.toContain(`blob2 = '1.2.3'`)
    expect(Math.max(outerWhereIndex, altOuterWhereIndex)).toBeGreaterThan(groupByIndex)
  })

  it.concurrent('filters devices by latest aggregated default_channel after grouping', () => {
    const query = buildReadDevicesCFQuery({
      app_id: 'com.example.app',
      default_channel: 'beta\'s',
      limit: 1,
    }, false)

    const groupByIndex = query.indexOf('GROUP BY blob1')
    expect(query).not.toContain(`blob7 = `)
    expect(query.indexOf(`hex(default_channel) = '626574612773'`)).toBeGreaterThan(groupByIndex)
  })

  it('compares latest versions before offset and lookahead without unsupported Analytics Engine SQL', async () => {
    const queries: string[] = []
    const row = (device_id: string, version_name: string, os_version: string) => ({
      device_id, version_name, os_version, updated_at: '2026-04-04 03:05:59', custom_id: '',
    })
    const rows = [
      row('a', '1.10.0', '14'),
      row('b', '1.2.3', '13'),
      row('c', '1.2.3', 'Android 14'),
      row('d', '1.2', '15'),
      row('e', '1.1.9', '14.1'),
    ]
    vi.stubGlobal('fetch', vi.fn(async (_url: string, init?: RequestInit) => {
      const sql = String(init?.body)
      queries.push(sql)
      if (sql.startsWith('SELECT version_name, os_version, COUNT()')) {
        const data = rows.map(({ version_name, os_version }) => ({ version_name, os_version, total: '2' }))
        return Response.json({ meta: [{ name: 'version_name', type: 'String' }, { name: 'os_version', type: 'String' }, { name: 'total', type: 'UInt64' }], data })
      }
      const firstPage = sql.startsWith('SELECT *') && !sql.includes("device_id > 'a499'")
      const data = firstPage ? Array.from({ length: 500 }, (_, i) => row(`a${i}`, '2', '15')) : rows
      return Response.json({ meta: Object.keys(rows[0]!).map(name => ({ name, type: 'String' })), data })
    }))
    const ctx = createContextMock() as unknown as Context
    const osVersionCompare = { op: 'gte', value: '14' } as const
    const versionNameCompare = { op: 'lte', value: '1.2.3' } as const
    const devices = await readDevicesCF(ctx, {
      app_id: 'com.example.app',
      os_version_compare: osVersionCompare,
      version_name_compare: versionNameCompare,
      offset: 1,
      limit: 1,
    }, false)
    expect(devices.map(device => device.device_id)).toEqual(['d', 'e'])
    expect(await countDevicesCF(ctx, 'com.example.app', false, [], undefined, undefined, { osVersionCompare, versionNameCompare })).toBe(6)
    expect(queries[2]).toContain('GROUP BY version_name, os_version')
    expect(queries).toHaveLength(3)
    expect(queries[1]).toContain("device_id > 'a499'")
    for (const sql of queries) {
      expect(sql).toContain('argMax(blob4, timestamp) AS os_version')
      expect(sql).toContain('argMax(blob2, timestamp) AS version_name')
      expect(sql).not.toMatch(/splitByChar|toUInt32OrZero|OFFSET|WHERE\s+ORDER BY/i)
    }
  })

  it.each([true, false])('skips 20,000 rejected devices before a sparse match (present=%s)', async (present) => {
    const queries: string[] = []
    const row = (index: number, version_name: string, os_version: string) => ({
      device_id: String(index).padStart(5, '0'), version_name, os_version, updated_at: '2026-04-04 03:05:59',
    })
    const fleet = Array.from({ length: 20_000 }, (_, i) => i % 2 ? row(i, '2', '13') : row(i, "1'", '15'))
    if (present)
      fleet.push(row(20_000, '2', '15'))
    vi.stubGlobal('fetch', vi.fn(async (_url: string, init?: RequestInit) => {
      const sql = String(init?.body)
      queries.push(sql)
      const cursor = sql.match(/device_id > '([0-9]+)'/)?.[1] ?? ''
      const data = fleet.filter(device => device.device_id > cursor
        && (!sql.includes("NOT (hex(version_name) = '3127')") || device.version_name === '2')
        && (!sql.includes("NOT (os_version = '13')") || device.os_version === '15')).slice(0, 500)
      return Response.json({ meta: Object.keys(fleet[0]!).map(name => ({ name, type: 'String' })), data })
    }))
    const devices = await readDevicesCF(createContextMock() as unknown as Context, {
      app_id: 'com.example.app',
      version_name_compare: { op: 'gte', value: '2' },
      os_version_compare: { op: 'gte', value: '14' },
      limit: 10,
    }, false)
    expect(devices.map(device => device.device_id)).toEqual(present ? ['20000'] : [])
    expect(queries).toHaveLength(2)
    expect(queries[1]).toContain("device_id > '00499'")
    expect(queries[1]!.indexOf('NOT (hex(version_name)')).toBeGreaterThan(queries[1]!.indexOf('GROUP BY blob1'))
  })

  it('resumes version-filtered device list when candidate scan budget is exhausted', async () => {
    pgMocks.runtimeKey = 'workerd'
    const deviceMeta = [
      { name: 'device_id', type: 'String' },
      { name: 'version_name', type: 'String' },
      { name: 'plugin_version', type: 'String' },
      { name: 'os_version', type: 'String' },
      { name: 'custom_id', type: 'String' },
      { name: 'version_build', type: 'String' },
      { name: 'default_channel', type: 'String' },
      { name: 'key_id', type: 'String' },
      { name: 'install_source', type: 'String' },
      { name: 'platform', type: 'Float64' },
      { name: 'is_prod', type: 'Float64' },
      { name: 'is_emulator', type: 'Float64' },
      { name: 'updated_at', type: 'String' },
    ]
    const row = (device_id: string, version_name: string) => ({
      device_id,
      version_name,
      os_version: '18',
      updated_at: '2026-04-04 03:05:59',
      custom_id: '',
      plugin_version: '9.0.0',
      version_build: '1',
      default_channel: 'default',
      key_id: '',
      install_source: 'app_store',
      platform: '1',
      is_prod: '1',
      is_emulator: '0',
    })
    const scanResumeCursor = '2026-04-04 03:05:59|last-scanned'
    const originalCollect = analyticsEngineSqlString.collectExactAnalyticsEngineSearchPage
    let collectCalls = 0
    const collectSpy = vi.spyOn(analyticsEngineSqlString, 'collectExactAnalyticsEngineSearchPage').mockImplementation(async (options) => {
      collectCalls++
      if (collectCalls === 1)
        throw new AnalyticsEngineSearchBudgetExceededError(scanResumeCursor, [])
      return originalCollect(options)
    })
    const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
      const sql = String(init?.body)
      if (sql.startsWith('SELECT version_name, os_version, COUNT()'))
        return Response.json({ meta: deviceMeta.slice(0, 3), data: [] })
      const data = sql.includes('last-scanned')
        ? [row('beyond-boundary', '1.2.0')]
        : Array.from({ length: 500 }, (_, i) => row(`nomatch-${i}`, '9.0.0'))
      return Response.json({ meta: deviceMeta, data })
    })
    vi.stubGlobal('fetch', fetchMock)

    const ctx = {
      ...createContextMock(),
      env: { ...createContextMock().env, DEVICE_INFO: {} },
    } as unknown as Context
    const versionNameCompare = { op: 'lte', value: '1.2.3' } as const

    const firstPage = await readDevices(ctx, {
      app_id: 'com.example.app',
      version_name_compare: versionNameCompare,
      limit: 10,
    }, false)
    expect(firstPage.data).toEqual([])
    expect(firstPage.hasMore).toBe(true)
    expect(firstPage.nextCursor).toBe(scanResumeCursor)
    collectCalls = 0
    await expect(readDevices(ctx, {
      app_id: 'com.example.app',
      version_name_compare: versionNameCompare,
      limit: 10,
    }, false, { requireCompletePage: true })).rejects.toThrow()

    const secondPage = await readDevices(ctx, {
      app_id: 'com.example.app',
      version_name_compare: versionNameCompare,
      limit: 10,
      cursor: scanResumeCursor,
    }, false)
    expect(secondPage.data.map(device => device.device_id)).toEqual(['beyond-boundary'])
    expect(secondPage.hasMore).toBe(false)

    collectSpy.mockRestore()
  })

  it('maps scan budget overflow to ReadDevicesIncompleteScanError in readDevicesCF', async () => {
    const scanResumeCursor = '2026-04-04 03:05:59|d499'
    vi.spyOn(analyticsEngineSqlString, 'collectExactAnalyticsEngineSearchPage').mockImplementation(async () => {
      throw new AnalyticsEngineSearchBudgetExceededError(scanResumeCursor, [])
    })
    const ctx = {
      ...createContextMock(),
      env: { ...createContextMock().env, DEVICE_INFO: {} },
    } as unknown as Context
    await expect(readDevicesCF(ctx, {
      app_id: 'com.example.app',
      version_name_compare: { op: 'lte', value: '1.0.0' },
      limit: 10,
    }, false)).rejects.toBeInstanceOf(ReadDevicesIncompleteScanError)
    vi.mocked(analyticsEngineSqlString.collectExactAnalyticsEngineSearchPage).mockRestore()
  })

  it.each([
    { scenario: 'match', condition: "version_name = '2'" },
    { scenario: 'no match', condition: '1 = 0' },
    { scenario: 'truncated', condition: 'NOT (version_name IN' },
    { scenario: 'missing column', condition: 'NOT (version_name IN' },
    { scenario: 'oversized', condition: 'NOT (version_name IN' },
  ])('narrows a saturated version scan only with complete, bounded bundle groups ($scenario)', async ({ scenario, condition }) => {
    const row = (index: number, version_name: string) => ({
      device_id: String(index).padStart(5, '0'), version_name, os_version: '15', updated_at: '2026-04-04 03:05:59',
    })
    const fleet = Array.from({ length: 20_128 }, (_, i) => row(i, i < 128 ? `1.${i}` : '1.128'))
    if (scenario !== 'no match')
      fleet.push(row(20_128, '2'))
    const queries: string[] = []
    vi.stubGlobal('fetch', async (_url: string, init?: RequestInit) => {
      const sql = String(init?.body)
      queries.push(sql)
      const cursor = sql.match(/device_id > '([0-9]+)'/)?.[1] ?? ''
      if (sql.startsWith('SELECT version_name\n')) {
        if (scenario === 'missing column')
          return Response.json({ meta: [{ name: 'os_version', type: 'String' }], data: [{ os_version: '15' }] })
        let data = [{ version_name: '1.128' }]
        if (scenario === 'truncated')
          data = Array.from({ length: MAX_EXACT_DEVICES_CANDIDATE_PAGE_SIZE }, (_, i) => ({ version_name: `1.${i}` }))
        else if (scenario === 'oversized')
          data = Array.from({ length: 1500 }, (_, i) => ({ version_name: `2.${i}` }))
        else if (scenario === 'match')
          data.push({ version_name: '2' })
        return Response.json({ meta: [{ name: 'version_name', type: 'String' }], data })
      }
      const narrowed = sql.includes("version_name = '2'") || (sql.includes('NOT (version_name IN') && sql.includes("'1.128'"))
      const data = sql.includes('1 = 0') ? [] : fleet.filter(device => device.device_id > cursor && (!narrowed || device.version_name === '2')).slice(0, 500)
      return Response.json({ meta: Object.keys(fleet[0]!).map(name => ({ name, type: 'String' })), data })
    })
    const devices = await readDevicesCF(createContextMock() as unknown as Context, {
      app_id: 'com.example.app',
      version_name_compare: { op: 'gte', value: '2' },
      limit: 10,
    }, false)
    expect(devices.map(device => device.device_id)).toEqual(scenario === 'no match' ? [] : ['20128'])
    expect(queries).toHaveLength(3)
    expect(queries[1]).toContain("device_id > '00499'")
    expect(queries[1]).toContain(`GROUP BY version_name\nLIMIT ${MAX_EXACT_DEVICES_CANDIDATE_PAGE_SIZE}`)
    expect(queries[2]).toContain(condition)
  })

  it.each([false, true])('groups saturated OS comparisons with latest filters and exact search (compare bundle=%s)', async (compareBundle) => {
    const queries: string[] = []
    const columns = compareBundle ? 'version_name, os_version' : 'os_version'
    const row = (device_id: string, os_version: string, custom_id = "team'") => ({
      device_id, version_name: '2', os_version, custom_id, updated_at: '2026-04-04 03:05:59',
    })
    const rejected = Array.from({ length: 500 }, (_, i) => row(`a${String(i).padStart(3, '0')}`, `13.${i}`))
    const candidates = [row('b', "14'", 'bpbpbp'), row('c', "14'"), row('d', "14'"), row('e', "14'")]
    vi.stubGlobal('fetch', async (_url: string, init?: RequestInit) => {
      const sql = String(init?.body)
      queries.push(sql)
      if (sql.startsWith(`SELECT ${columns}\n`)) {
        const data = compareBundle ? [{ version_name: '2', os_version: "14'" }] : [{ os_version: "14'" }]
        return Response.json({ meta: columns.split(', ').map(name => ({ name, type: 'String' })), data })
      }
      const data = sql.includes("device_id > 'a499'") ? candidates : rejected
      return Response.json({ meta: Object.keys(data[0]!).map(name => ({ name, type: 'String' })), data })
    })
    const devices = await readDevicesCF(createContextMock() as unknown as Context, {
      app_id: 'com.example.app',
      os_version_compare: { op: 'gte', value: '14' },
      version_name_compare: compareBundle ? { op: 'gte', value: '2' } : undefined,
      version_name: '2',
      search: "'",
      platform: 'ios',
      default_channel: "beta's",
      order: [{ key: 'updated_at', sortable: 'desc' }],
      offset: 1,
      limit: 1,
    }, true)
    expect(devices.map(device => device.device_id)).toEqual(['d', 'e'])
    expect(queries).toHaveLength(3)
    const grouped = queries[1]!
    expect(lintAnalyticsEngineSql(grouped)).toEqual([])
    expect(grouped).toContain(`GROUP BY ${columns}\nLIMIT ${MAX_EXACT_DEVICES_CANDIDATE_PAGE_SIZE}`)
    const outer = grouped.split('GROUP BY blob1')[1]!
    expect(outer).toContain('updated_at < toDateTime(')
    expect(outer).toContain("device_id > 'a499'")
    expect(outer).toContain("custom_id != ''")
    expect(outer).toContain('platform = 1')
    expect(outer).toContain("hex(default_channel) = '626574612773'")
    expect(outer).toContain('hex(toLower(version_name))')
    expect(outer.includes("version_name = '2'")).toBe(!compareBundle)
    expect(queries[2]).toContain("version_name = '2'")
    expect(queries[2]).toContain("hex(os_version) = '313427'")
    expect(queries[2]).toContain('ORDER BY updated_at DESC, device_id ASC')
    expect(queries.join('\n')).not.toContain('OFFSET')
  })

  it.concurrent('filters devices by multiple version names after grouping', () => {
    const query = buildReadDevicesCFQuery({
      app_id: 'com.example.app',
      version_name: ['1.2.3', '2.0.0'],
      limit: 1,
    }, false)

    const groupByIndex = query.indexOf('GROUP BY blob1')
    const outerWhereIndex = query.indexOf(`WHERE version_name IN ('1.2.3', '2.0.0')`)

    expect(query).not.toContain(`blob2 IN ('1.2.3', '2.0.0')`)
    expect(outerWhereIndex).toBeGreaterThan(groupByIndex)
  })

  it.concurrent('filters plugin-runtime devices by multiple version names', () => {
    const query = buildPluginReadDevicesCFQuery({
      app_id: 'com.example.app',
      version_name: ['1.2.3', '2.0.0'],
      limit: 1,
    }, false)

    expect(query).toContain(`blob2 IN ('1.2.3', '2.0.0')`)
  })

  it.concurrent('applies search against latest aggregated device fields after grouping', () => {
    const query = buildReadDevicesCFQuery({
      app_id: 'com.example.app',
      platform: 'android',
      search: 'abc',
      limit: 1,
    }, false)

    const groupByIndex = query.indexOf('GROUP BY blob1')
    const searchIndex = query.indexOf(`position('abc' IN toLower(device_id))`)

    expect(query).not.toContain(`toLower(blob1)`)
    expect(searchIndex).toBeGreaterThan(groupByIndex)
    expect(query.indexOf('platform = 0')).toBeGreaterThan(groupByIndex)
  })

  it('maps install_source from Analytics Engine rows in readDevicesCF', async () => {
    let query = ''
    const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
      query = String(init?.body ?? '')
      return new Response(JSON.stringify({
        meta: [
          { name: 'device_id', type: 'String' },
          { name: 'version_name', type: 'String' },
          { name: 'plugin_version', type: 'String' },
          { name: 'os_version', type: 'String' },
          { name: 'custom_id', type: 'String' },
          { name: 'version_build', type: 'String' },
          { name: 'default_channel', type: 'String' },
          { name: 'key_id', type: 'String' },
          { name: 'install_source', type: 'String' },
          { name: 'platform', type: 'Float64' },
          { name: 'is_prod', type: 'Float64' },
          { name: 'is_emulator', type: 'Float64' },
          { name: 'updated_at', type: 'DateTime' },
        ],
        data: [{
          device_id: '11111111-1111-4111-8111-111111111111',
          version_name: '1.0.0',
          plugin_version: '8.0.0',
          os_version: '17.0',
          custom_id: '',
          version_build: '1',
          default_channel: 'production',
          key_id: '',
          install_source: 'app_store',
          platform: 1,
          is_prod: 1,
          is_emulator: 0,
          updated_at: '2026-04-04 03:05:59',
        }],
      }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      })
    })
    vi.stubGlobal('fetch', fetchMock)

    const devices = await readDevicesCF(createContextMock() as unknown as Context, {
      app_id: 'com.example.app',
      limit: 1,
    }, false)

    expect(query).toContain(installSourceArgMax)
    expect(devices).toHaveLength(1)
    expect(devices[0]?.install_source).toBe('app_store')
  })
})

describe('countDevicesCF', () => {
  it('groups only by OS after filtering the latest device fields, including exact bundle names', async () => {
    const queries: string[] = []
    vi.stubGlobal('fetch', async (_url: string, init?: RequestInit) => {
      queries.push(String(init?.body))
      return Response.json({
        meta: [{ name: 'os_version', type: 'String' }, { name: 'total', type: 'UInt64' }],
        data: [
          { os_version: 'Android 14', total: '2' },
          { os_version: '14.1', total: '1' },
          { os_version: '13', total: '1' },
          { os_version: 'unknown', total: '1' },
        ],
      })
    })
    const ctx = createContextMock() as unknown as Context
    const count = await countDevicesCF(ctx, 'com.example.app', true, ['a', 'b', 'c', 'd', 'e'], ['1.2', '1.3'], 'Team', {
      osVersionCompare: { op: 'gte', value: '14' },
      defaultChannel: 'beta',
      platform: 'android',
      updatedAt: { gt: '2026-04-01T00:00:00Z', lte: '2026-04-02T00:00:00Z' },
    })
    expect(count).toBe(3)
    expect(queries).toHaveLength(1)
    const sql = queries[0]!
    expect(lintAnalyticsEngineSql(sql)).toEqual([])
    expect(sql).toMatch(/^SELECT os_version, COUNT\(\) AS total\n/)
    expect(sql).toContain(`GROUP BY os_version\nLIMIT ${MAX_EXACT_DEVICES_CANDIDATE_PAGE_SIZE}`)
    const [inner, outer] = sql.split('GROUP BY blob1')
    expect(inner).toContain("blob1 IN ('a', 'b', 'c', 'd', 'e')")
    expect(inner).toContain("timestamp > toDateTime('2026-04-01 00:00:00')")
    expect(inner).toContain("timestamp <= toDateTime('2026-04-02 00:00:00')")
    expect(inner).toContain('argMax(blob2, timestamp) AS version_name')
    expect(outer).toContain("custom_id != ''")
    expect(outer).toContain("version_name IN ('1.2', '1.3')")
    expect(outer).toContain('platform = 0')
    expect(outer).toContain("default_channel = 'beta'")
    expect(outer).toContain("position('team' IN toLower(version_name))")
    expect(outer).toContain("position('team' IN toLower(custom_id))")
    expect(outer).not.toContain('toLower(device_id)')
  })

  it('sums only matching bundle groups below the page limit without requiring OS values', async () => {
    const queries: string[] = []
    vi.stubGlobal('fetch', async (_url: string, init?: RequestInit) => {
      queries.push(String(init?.body))
      return Response.json({
        meta: [{ name: 'version_name', type: 'String' }, { name: 'total', type: 'UInt64' }],
        data: [
          { version_name: '1.10.2', total: '13' },
          { version_name: 'v1.10-beta', total: '9' },
          { version_name: '', total: '17' },
          { version_name: 'invalid', total: '11' },
          ...Array.from({ length: MAX_EXACT_DEVICES_CANDIDATE_PAGE_SIZE - 5 }, (_, i) => ({ version_name: `1.9.${i}`, total: '1' })),
        ],
      })
    })
    const ctx = createContextMock() as unknown as Context
    const options = { versionNameCompare: { op: 'gt', value: '1.9' } } as const
    expect(await countDevicesCF(ctx, 'com.example.app', false, [], 'ignored', undefined, options)).toBe(22)
    expect(queries).toHaveLength(1)
    const sql = queries[0]!
    expect(lintAnalyticsEngineSql(sql)).toEqual([])
    expect(sql).toMatch(/^SELECT version_name, COUNT\(\) AS total\n/)
    expect(sql).toContain(`GROUP BY version_name\nLIMIT ${MAX_EXACT_DEVICES_CANDIDATE_PAGE_SIZE}`)
    expect(sql).not.toContain('ignored')
  })

  const versionNameCompare = { op: 'gt', value: '1.9' } as const
  const osVersionCompare = { op: 'gte', value: '14' } as const
  it.each([
    { columns: 'version_name', options: { versionNameCompare }, count: 2, searchCount: 1 },
    { columns: 'os_version', options: { osVersionCompare }, count: 2, searchCount: 2 },
    { columns: 'version_name, os_version', options: { versionNameCompare, osVersionCompare }, count: 1, searchCount: 1 },
  ])('falls back on a full page of $columns groups and skips grouping for exact search', async ({ columns, options, count, searchCount }) => {
    const queries: string[] = []
    const rows = [
      { device_id: 'a', version_name: '1.2', os_version: '14', custom_id: "a'" },
      { device_id: 'b', version_name: '1.10', os_version: '14', custom_id: "b'" },
      { device_id: 'c', version_name: '1.11', os_version: '13', custom_id: 'other' },
    ]
    vi.stubGlobal('fetch', vi.fn(async (_url: string, init?: RequestInit) => {
      const sql = String(init?.body)
      queries.push(sql)
      const data = sql.includes(`GROUP BY ${columns}\n`)
        ? Array.from({ length: MAX_EXACT_DEVICES_CANDIDATE_PAGE_SIZE }, (_, i) => ({
            ...('versionNameCompare' in options && { version_name: String(i) }),
            ...('osVersionCompare' in options && { os_version: String(i) }),
            total: 1,
          }))
        : rows
      return Response.json({ meta: Object.keys(data[0]!).map(name => ({ name, type: 'String' })), data })
    }))
    const ctx = createContextMock() as unknown as Context
    expect(await countDevicesCF(ctx, 'com.example.app', false, [], undefined, undefined, options)).toBe(count)
    expect(await countDevicesCF(ctx, 'com.example.app', false, [], undefined, "'", options)).toBe(searchCount)
    expect(queries).toHaveLength(3)
    expect(queries[0]).toContain(`SELECT ${columns}, COUNT() AS total`)
    expect(queries[0]).toContain(`GROUP BY ${columns}\nLIMIT ${MAX_EXACT_DEVICES_CANDIDATE_PAGE_SIZE}`)
    expect(queries[1]).toContain('ORDER BY device_id ASC')
    expect(queries[2]).toContain('ORDER BY device_id ASC')
    expect(queries[2]).not.toMatch(/GROUP BY (version_name|os_version)/)
  })


  it('does not read install source blob on default device counts', async () => {
    let query = ''
    const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
      query = String(init?.body ?? '')
      return new Response(JSON.stringify({
        meta: [{ name: 'total', type: 'UInt64' }],
        data: [{ total: 12 }],
      }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      })
    })
    vi.stubGlobal('fetch', fetchMock)

    const count = await countDevicesCF(
      createContextMock() as unknown as Context,
      'com.example.app',
      false,
    )

    expect(count).toBe(12)
    expect(query).toContain('COUNT(DISTINCT blob1) AS total')
    expect(query).not.toContain('blob9')
    expect(query).not.toContain('install_source')
  })
})

describe('countDevicesCF default channel', () => {
  it('filters counts by latest aggregated default_channel', async () => {
    let query = ''
    const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
      query = String(init?.body ?? '')
      return new Response(JSON.stringify({
        meta: [{ name: 'total', type: 'UInt64' }],
        data: [{ total: 3 }],
      }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      })
    })
    vi.stubGlobal('fetch', fetchMock)

    const count = await countDevicesCF(
      createContextMock() as unknown as Context,
      'com.example.app',
      false,
      [],
      undefined,
      undefined,
      { defaultChannel: 'beta' },
    )

    expect(count).toBe(3)
    expect(query).toContain('argMax(blob7, timestamp) AS default_channel')
    expect(query.indexOf(`default_channel = 'beta'`)).toBeGreaterThan(query.indexOf('GROUP BY blob1'))
  })
})

describe('readBandwidthUsageCF', () => {
  it('filters and groups on the event time (double2) of older points, falling back to the write time', () => {
    const query = buildReadBandwidthUsageQuery('com.example.app', '2026-06-01', '2026-07-01')
    expect(BANDWIDTH_EVENT_TIME_SQL).toBe('toDateTime(if(double2 > 0, toUInt32(double2), toUInt32(toUnixTimestamp(timestamp))))')
    expect(query).toContain(`formatDateTime(toStartOfInterval(${BANDWIDTH_EVENT_TIME_SQL}, INTERVAL '1' DAY), '%Y-%m-%d') AS date`)
    expect(query).toContain(`${BANDWIDTH_EVENT_TIME_SQL} >= toDateTime('${formatDateCF('2026-06-01')}')`)
    expect(query).toContain(`AND ${BANDWIDTH_EVENT_TIME_SQL} < toDateTime('${formatDateCF('2026-07-01')}')`)
    expect(query).not.toMatch(/WHERE\s+timestamp/)
    expect(lintAnalyticsEngineSql(query)).toEqual([])
    // The plugin runtime copy builds the same query.
    expect(buildPluginReadBandwidthUsageQuery('com.example.app', '2026-06-01', '2026-07-01')).toBe(query)
  })

  it('writes request-path points without an event time (double2 = 0 reads as the write time)', () => {
    for (const track of [trackBandwidthUsageCF, trackPluginBandwidthUsageCF]) {
      const writeDataPoint = vi.fn()
      track({ env: { BANDWIDTH_USAGE: { writeDataPoint } } } as unknown as Context, 'device-1', 'com.example.app', 42)
      expect(writeDataPoint).toHaveBeenCalledWith({ blobs: ['device-1'], doubles: [42], indexes: ['com.example.app'] })
    }
  })

  it('throws strict bandwidth read failures instead of returning empty usage', async () => {
    const fetchMock = vi.fn(async () => {
      throw new Error('analytics unavailable')
    })
    vi.stubGlobal('fetch', fetchMock)

    await expect(readBandwidthUsageCF(
      createContextMock() as unknown as Context,
      'com.example.app',
      '2026-06-01',
      '2026-07-01',
      { throwOnError: true },
    )).rejects.toThrow('runQueryToCFA encountered an error')

    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('includes Cloudflare Analytics HTTP error details in strict bandwidth failures', async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({
      errors: [{ message: 'bad Analytics Engine query' }],
    }), {
      status: 400,
      headers: { 'content-type': 'application/json' },
    }))
    vi.stubGlobal('fetch', fetchMock)

    await expect(readBandwidthUsageCF(
      createContextMock() as unknown as Context,
      'com.example.app',
      '2026-06-01',
      '2026-07-01',
      { throwOnError: true },
    )).rejects.toThrow('runQueryToCFA HTTP 400: {"errors":[{"message":"bad Analytics Engine query"}]}')
  })
})

describe('countInstallSourcesCF', () => {
  it('counts latest install sources in a dedicated aggregate query', async () => {
    let query = ''
    const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
      query = String(init?.body ?? '')
      return new Response(JSON.stringify({
        meta: [
          { name: 'install_source', type: 'String' },
          { name: 'total', type: 'UInt64' },
        ],
        data: [
          { install_source: 'app_store', total: 3 },
          { install_source: 'testflight', total: 2 },
        ],
      }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      })
    })
    vi.stubGlobal('fetch', fetchMock)

    const counts = await countInstallSourcesCF(createContextMock() as unknown as Context, 'com.example.app')

    expect(counts).toEqual({ app_store: 3, testflight: 2 })
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(query).toContain('GROUP BY install_source')
    expect(query).toContain('argMax(blob9, timestamp) AS install_source')
    expect(query).toContain('COUNT() AS total')
    expect(query).not.toContain('COUNT(DISTINCT blob1) AS total')
    expect(query).not.toContain('CASE WHEN blob9')
  })

  it('reuses cached install source counts for the same app', async () => {
    const cachedResponses = new Map<string, Response>()
    vi.stubGlobal('caches', {
      open: vi.fn(async () => ({
        match: vi.fn(async (request: Request) => cachedResponses.get(request.url)),
        put: vi.fn(async (request: Request, response: Response) => {
          cachedResponses.set(request.url, response)
        }),
      })),
    })
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({
      meta: [
        { name: 'install_source', type: 'String' },
        { name: 'total', type: 'UInt64' },
      ],
      data: [{ install_source: 'app_store', total: 3 }],
    }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    }))
    vi.stubGlobal('fetch', fetchMock)

    const context = createContextMock() as unknown as Context
    await expect(countInstallSourcesCF(context, 'com.example.app')).resolves.toEqual({ app_store: 3 })
    await expect(countInstallSourcesCF(context, 'com.example.app')).resolves.toEqual({ app_store: 3 })

    expect(fetchMock).toHaveBeenCalledTimes(1)
  })
})

describe('readDevicesSB', () => {
  async function readDevicesQuery(params: Parameters<typeof readDevicesSB>[1], customIdMode = false) {
    const query = vi.fn(async (_text: string, _values: unknown[]) => ({ rows: [] }))
    pgMocks.getPgClient.mockResolvedValueOnce({ query })
    await readDevicesSB(createContextMock() as unknown as Context, params, customIdMode)
    expect(query).toHaveBeenCalledTimes(1)
    const [text, values] = query.mock.calls[0]!
    return { text, values }
  }

  it('applies default device_id cursor pagination when no order is provided', async () => {
    const { text, values } = await readDevicesQuery({
      app_id: 'com.example.app',
      cursor: '2026-04-04 03:05:59|11111111-1111-4111-8111-111111111111',
      limit: 1,
    })

    expect(text).toContain('FROM public.devices WHERE app_id = $1 AND device_id > $2 ORDER BY device_id ASC LIMIT $3')
    expect(values).toEqual(['com.example.app', '11111111-1111-4111-8111-111111111111', 2])
    expect(pgMocks.getPgClient).toHaveBeenLastCalledWith(expect.anything(), false)
  })

  it('applies install source filters', async () => {
    const { text, values } = await readDevicesQuery({
      app_id: 'com.example.app',
      installSources: ['app_store', 'testflight'],
      limit: 1,
    })

    expect(text).toContain('install_source = ANY($2::text[])')
    expect(values).toContainEqual(['app_store', 'testflight'])
  })

  it('applies platform and version_name filters together', async () => {
    const { text, values } = await readDevicesQuery({
      app_id: 'com.example.app',
      platform: 'android',
      version_name: '2.0.0',
      limit: 1,
    })

    expect(text).toContain('version_name = $2')
    expect(text).toContain('platform = $3::public.platform_os')
    expect(values).toEqual(['com.example.app', '2.0.0', 'android', 2])
  })

  it('applies default_channel filter', async () => {
    const { text, values } = await readDevicesQuery({
      app_id: 'com.example.app',
      default_channel: 'beta',
      limit: 1,
    })

    expect(text).toContain('default_channel = $2')
    expect(values).toEqual(['com.example.app', 'beta', 2])
  })

  it('filters devices with updated_at greater than the provided timestamp', async () => {
    const { text, values } = await readDevicesQuery({
      app_id: 'com.example.app',
      updated_at_gt: '2026-04-04T03:05:59.000Z',
      limit: 1,
    })

    expect(text).toContain('updated_at > $2::timestamptz')
    expect(values).toEqual(['com.example.app', '2026-04-04T03:05:59.000Z', 2])
  })

  it('orders devices by updated_at when requested', async () => {
    const { text } = await readDevicesQuery({
      app_id: 'com.example.app',
      order: [{ key: 'updated_at', sortable: 'desc' }],
      limit: 1,
    })

    expect(text).toContain('ORDER BY updated_at DESC, device_id ASC')
  })

  it('returns rows as PostgREST JSON', async () => {
    const { text } = await readDevicesQuery({ app_id: 'com.example.app', limit: 1 })

    expect(text).toContain('pg_catalog.to_json(q.*)')
  })

  it('propagates Postgres query failures instead of returning an empty device list', async () => {
    pgMocks.getPgClient.mockResolvedValueOnce({
      query: vi.fn().mockRejectedValueOnce(new Error('postgres unavailable')),
    })
    await expect(readDevicesSB(createContextMock() as unknown as Context, {
      app_id: 'com.example.app',
      limit: 1,
    }, false)).rejects.toThrow('postgres unavailable')
  })

  it('propagates Analytics Engine 503 failures in readDevicesCF instead of returning an empty device list', async () => {
    const originalFetch = globalThis.fetch
    globalThis.fetch = vi.fn().mockResolvedValue(new Response('Service Unavailable', { status: 503 })) as unknown as typeof fetch
    try {
      await expect(readDevicesCF(createContextMock() as unknown as Context, {
        app_id: 'com.example.app',
        limit: 1,
      }, false)).rejects.toThrow('runQueryToCFA HTTP 503')
    }
    finally {
      globalThis.fetch = originalFetch
    }
  })
})

describe('formatDateCF', () => {
  it.concurrent.each([
    ['Date objects', new Date('2026-03-17T09:08:07.654Z')],
    ['ISO strings with offsets', '2026-03-17T10:08:07+01:00'],
  ] as const)('normalizes %s to a stable UTC SQL timestamp', (_name, input) => {
    expect(formatDateCF(input)).toBe('2026-03-17 09:08:07')
  })
})

function createDeviceUsageContext() {
  return {
    env: {
      CF_ANALYTICS_TOKEN: 'cf-analytics-token',
      CF_ACCOUNT_ANALYTICS_ID: 'cf-account-id',
      DEVICE_USAGE: {},
    },
    get: (key: string) => key === 'requestId' ? 'device-usage-test' : undefined,
  } as unknown as Context
}

describe('readDeviceUsageCF', () => {
  it('aggregates daily MAU inside Analytics Engine instead of returning one row per device', async () => {
    const queries: string[] = []
    vi.stubGlobal('fetch', vi.fn(async (_url: string, init?: RequestInit) => {
      queries.push(String(init?.body))
      return new Response(JSON.stringify({
        meta: [
          { name: 'date', type: 'String' },
          { name: 'app_id', type: 'String' },
          { name: 'org_id', type: 'String' },
          { name: 'mau', type: 'UInt64' },
        ],
        data: [
          { date: '2026-09-01', app_id: 'com.example.app', org_id: 'org-new', mau: '600000' },
          { date: '2026-09-01', app_id: 'com.example.app', org_id: 'org-old', mau: '5' },
          { date: '2026-09-02', app_id: 'com.example.app', org_id: 'org-new', mau: '328104' },
        ],
        rows: 3,
      }), { status: 200, headers: { 'content-type': 'application/json' } })
    }))

    const usage = await readDeviceUsageCF(createDeviceUsageContext(), 'com.example.app', '2026-09-01T00:00:00Z', '2026-10-01T00:00:00Z', { throwOnError: true })

    expect(queries).toHaveLength(1)
    // Device ids stay inside the inner GROUP BY; the result is one row per day/org.
    expect(queries[0]).toMatch(/count\(\) AS mau/)
    expect(queries[0]).toMatch(/GROUP BY date, app_id, org_id/)
    expect(queries[0]!.split('\n')[1]!.trim()).toBe('date,')
    expect(usage).toEqual([
      { date: '2026-09-01', app_id: 'com.example.app', org_id: 'org-new', mau: 600005 },
      { date: '2026-09-02', app_id: 'com.example.app', org_id: 'org-new', mau: 328104 },
    ])
  })
})


describe('strict version usage for report emails', () => {
  it('propagates Cloudflare failures while retaining the dashboard fallback', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('unavailable', { status: 503 })))
    const c = { ...createContextMock(), env: { ...createContextMock().env, VERSION_USAGE: {}, APP_LOG: {} } } as unknown as Context
    await expect(readStatsVersionCF(c, 'com.example.app', '2026-11-01', '2026-11-02', undefined, { throwOnError: true })).rejects.toThrow('HTTP 503')
    await expect(readStatsVersionCF(c, 'com.example.app', '2026-11-01', '2026-11-02')).resolves.toEqual([])
  })

  it('propagates Postgres failures for strict reads', async () => {
    pgMocks.getPgClient.mockResolvedValue(mockPgClient(vi.fn().mockRejectedValue(new Error('database unavailable'))))
    const c = createContextMock() as unknown as Context
    await expect(readStatsVersionSB(c, 'com.example.app', '2026-11-01', '2026-11-02', undefined, { throwOnError: true })).rejects.toThrow('database unavailable')
    await expect(readStatsVersionSB(c, 'com.example.app', '2026-11-01', '2026-11-02')).resolves.toEqual([])
  })
})


describe('complete failure analytics for report emails', () => {
  function reportContext() {
    return { ...createContextMock(), env: { ...createContextMock().env, VERSION_USAGE: {}, APP_LOG: {} } } as unknown as Context
  }

  function response(data: Record<string, string>[], numeric: string[]) {
    return new Response(JSON.stringify({
      data,
      meta: Object.keys(data[0] ?? {}).map(name => ({ name, type: numeric.includes(name) ? 'Float64' : 'String' })),
    }), { status: 200 })
  }

  it('defers strict reads if the correction provider fails, but preserves dashboard fallback', async () => {
    vi.stubGlobal('fetch', vi.fn(async (_url, init) => String(init.body).includes('FROM app_log')
      ? new Response('unavailable', { status: 503 })
      : response([{ app_id: 'com.example.app', version_name: '1.0.0', date: '2026-11-01', install: '10', fail: '3' }], ['install', 'fail'])))
    await expect(readStatsVersionCF(reportContext(), 'com.example.app', '2026-11-01', '2026-11-02', undefined, { throwOnError: true })).rejects.toThrow('HTTP 503')
    await expect(readStatsVersionCF(reportContext(), 'com.example.app', '2026-11-01', '2026-11-02')).resolves.toMatchObject([{ fail: 3 }])
  })

  it('subtracts legacy check failures before reporting the failure count', async () => {
    vi.stubGlobal('fetch', vi.fn(async (_url, init) => String(init.body).includes('FROM app_log')
      ? response([{ bucket: '2026-11-01', version_name: '1.0.0', plugin_version: '8.41.1', count: '2' }], ['count'])
      : response([{ app_id: 'com.example.app', version_name: '1.0.0', date: '2026-11-01', install: '10', fail: '3' }], ['install', 'fail'])))
    await expect(readStatsVersionCF(reportContext(), 'com.example.app', '2026-11-01', '2026-11-02', undefined, { throwOnError: true })).resolves.toMatchObject([{ install: 10, fail: 1 }])
  })

  it('rejects malformed correction counts', async () => {
    vi.stubGlobal('fetch', vi.fn(async (_url, init) => String(init.body).includes('FROM app_log')
      ? response([{ bucket: '2026-11-01', version_name: '1.0.0', plugin_version: '8.41.1', count: 'NaN' }], ['count'])
      : response([{ app_id: 'com.example.app', version_name: '1.0.0', date: '2026-11-01', install: '10', fail: '3' }], ['install', 'fail'])))
    await expect(readStatsVersionCF(reportContext(), 'com.example.app', '2026-11-01', '2026-11-02', undefined, { throwOnError: true })).rejects.toThrow('Invalid legacy failure count')
  })

  it.each(['NaN', '-1', '1.5'])('rejects bad raw failure counts before correction can mask them: %s', async (fail) => {
    vi.stubGlobal('fetch', vi.fn(async (_url, init) => String(init.body).includes('FROM app_log')
      ? response([{ bucket: '2026-11-01', version_name: '1.0.0', plugin_version: '8.41.1', count: '2' }], ['count'])
      : response([{ app_id: 'com.example.app', version_name: '1.0.0', date: '2026-11-01', install: '10', fail }], ['install', 'fail'])))
    await expect(readStatsVersionCF(reportContext(), 'com.example.app', '2026-11-01', '2026-11-02', undefined, { throwOnError: true })).rejects.toThrow('Invalid version failure count')
  })

  it('rejects missing correction configuration for strict reads', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => response([], [])))
    const c = reportContext()
    delete c.env.APP_LOG
    await expect(readStatsVersionCF(c, 'com.example.app', '2026-11-01', '2026-11-02', undefined, { throwOnError: true })).rejects.toThrow('requires APP_LOG')
  })
})

describe('runQueryToCFA rate-limit retries', () => {
  const successPayload = () => new Response(JSON.stringify({
    meta: [{ name: 'total', type: 'UInt64' }],
    data: [{ total: '7' }],
    rows: 1,
    rows_before_limit_at_least: 1,
  }), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  })

  it.concurrent('parses Retry-After seconds and HTTP-dates while rejecting invalid or negative values', () => {
    const nowMs = Date.UTC(2026, 11, 11, 7, 0, 0)
    expect(parseCfaRetryAfterMs('2', nowMs)).toBe(2_000)
    expect(parseCfaRetryAfterMs('1.2', nowMs)).toBe(1_200)
    expect(parseCfaRetryAfterMs('0', nowMs)).toBe(0)
    expect(parseCfaRetryAfterMs('Fri, 11 Dec 2026 07:00:03 GMT', nowMs)).toBe(3_000)
    expect(parseCfaRetryAfterMs('Fri, 11 Dec 2026 06:59:55 GMT', nowMs)).toBe(0)
    expect(parseCfaRetryAfterMs('-5', nowMs)).toBeNull()
    expect(parseCfaRetryAfterMs('not-a-date', nowMs)).toBeNull()
    expect(parseCfaRetryAfterMs('', nowMs)).toBeNull()
    expect(parseCfaRetryAfterMs(null, nowMs)).toBeNull()
  })

  it.concurrent('computes bounded retry delays and fails fast when Retry-After exceeds remaining budget', () => {
    const nowMs = Date.UTC(2026, 11, 11, 7, 0, 0)
    expect(computeCfaRateLimitDelayMs(0, null, 5_000, nowMs, 0.5)).toBe(400)
    expect(computeCfaRateLimitDelayMs(1, null, 5_000, nowMs, 0.5)).toBe(800)
    expect(computeCfaRateLimitDelayMs(0, '2', 5_000, nowMs, 0)).toBe(2_000)
    expect(computeCfaRateLimitDelayMs(0, '60', 5_000, nowMs, 0.5)).toBeNull()
    expect(computeCfaRateLimitDelayMs(0, null, 0, nowMs, 0.5)).toBeNull()
  })

  it('retries transient HTTP 429 responses and returns data when a later attempt succeeds', async () => {
    vi.useFakeTimers()
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(new Response('Too Many Requests', { status: 429 }))
      .mockResolvedValueOnce(new Response('Too Many Requests', { status: 429, headers: { 'Retry-After': '1' } }))
      .mockResolvedValueOnce(successPayload())
    vi.stubGlobal('fetch', fetchMock)

    const queryPromise = runQueryToCFA<{ total: number }>(createContextMock() as unknown as Context, 'SELECT 7 AS total')
    await vi.runAllTimersAsync()

    await expect(queryPromise).resolves.toEqual([{ total: 7 }])
    expect(fetchMock).toHaveBeenCalledTimes(3)
  })

  it('throws CloudflareAnalyticsHttpError after exhausting all 4 attempts on sustained HTTP 429', async () => {
    vi.useFakeTimers()
    const fetchMock = vi.fn(async () => new Response('Too Many Requests', { status: 429 }))
    vi.stubGlobal('fetch', fetchMock)

    const queryPromise = runQueryToCFA(createContextMock() as unknown as Context, 'SELECT 1')
    const caught = queryPromise.catch(error => error)
    await vi.runAllTimersAsync()

    const error = await caught
    expect(error).toBeInstanceOf(CloudflareAnalyticsHttpError)
    expect((error as CloudflareAnalyticsHttpError).status).toBe(429)
    expect((error as Error).message).toBe('runQueryToCFA HTTP 429: Too Many Requests')
    expect(fetchMock).toHaveBeenCalledTimes(4)
  })

  it('fails fast without retrying when Retry-After exceeds the retry budget', async () => {
    const fetchMock = vi.fn(async () => new Response('Too Many Requests', {
      status: 429,
      headers: { 'Retry-After': '60' },
    }))
    vi.stubGlobal('fetch', fetchMock)

    const error = await runQueryToCFA(createContextMock() as unknown as Context, 'SELECT 1').catch(err => err)
    expect(error).toBeInstanceOf(CloudflareAnalyticsHttpError)
    expect((error as CloudflareAnalyticsHttpError).status).toBe(429)
    expect((error as CloudflareAnalyticsHttpError).retryAfterSeconds).toBe(60)
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('aborts promptly when AbortSignal fires during a 429 retry delay', async () => {
    vi.useFakeTimers()
    const controller = new AbortController()
    const fetchMock = vi.fn(async () => new Response('Too Many Requests', {
      status: 429,
      headers: { 'Retry-After': '3' },
    }))
    vi.stubGlobal('fetch', fetchMock)

    const queryPromise = runQueryToCFA(createContextMock() as unknown as Context, 'SELECT 1', controller.signal)
    const caught = queryPromise.catch(error => error)

    await vi.advanceTimersByTimeAsync(100)
    controller.abort(new DOMException('Cancelled', 'AbortError'))

    const error = await caught
    expect(error).toBeInstanceOf(Error)
    expect((error as Error).message).toContain('runQueryToCFA encountered an error')
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(vi.getTimerCount()).toBe(0)
  })

  it.each([500, 504])('does not retry HTTP %s for unrelated Analytics Engine queries', async (status) => {
    const fetchMock = vi.fn(async () => new Response(null, { status }))
    vi.stubGlobal('fetch', fetchMock)
    await expect(runQueryToCFA(createContextMock() as unknown as Context, 'SELECT 1')).rejects.toThrow(`runQueryToCFA HTTP ${status}`)
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  function devicePageFailure(status: number | 'brotli') {
    if (status !== 'brotli')
      return new Response(null, { status })
    return new Response(new ReadableStream({
      start(controller) {
        const encoded = brotliCompressSync(JSON.stringify({ data: [], meta: [] }))
        try {
          controller.enqueue(brotliDecompressSync(encoded.subarray(0, -1)))
          controller.close()
        }
        catch (cause) {
          // Simulate workerd's decoder message only for a real truncated Brotli stream.
          expect(cause).toMatchObject({ code: 'Z_BUF_ERROR' })
          controller.error(new Error('Brotli compressed stream ended prematurely.', { cause }))
        }
      },
    }))
  }

  it('keeps one gzip replay after a rate limit and stops on repeated truncation', async () => {
    vi.useFakeTimers()
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(devicePageFailure(429))
      .mockResolvedValueOnce(devicePageFailure('brotli'))
      .mockResolvedValueOnce(devicePageFailure('brotli'))
    vi.stubGlobal('fetch', fetchMock)
    const result = runQueryToCFA(createContextMock() as unknown as Context, 'SELECT 1', undefined, { retryInitialDevicePageFailure: true }).catch(err => err)
    await vi.runAllTimersAsync()
    expect(await result).toMatchObject({ message: expect.stringContaining('Brotli compressed stream ended prematurely.') })
    expect(fetchMock).toHaveBeenCalledTimes(3)
    expect(fetchMock.mock.calls[1][1].headers['Accept-Encoding']).toContain('br')
    expect(fetchMock.mock.calls[2][1].headers['Accept-Encoding']).toBe('gzip')
  })

  it('does not retry a truncated Brotli stream for unrelated analytics queries', async () => {
    const fetchMock = vi.fn(async () => devicePageFailure('brotli'))
    vi.stubGlobal('fetch', fetchMock)
    await expect(runQueryToCFA(createContextMock() as unknown as Context, 'SELECT 1')).rejects.toThrow('Brotli compressed stream ended prematurely.')
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it.each([429, 408, 500, 504, 'brotli'] as const)('recovers in readDevices after a transient Analytics Engine failure (%s)', async (status) => {
    vi.useFakeTimers()
    pgMocks.runtimeKey = 'workerd'
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(devicePageFailure(status))
      .mockResolvedValueOnce(new Response(JSON.stringify({
        meta: [
          { name: 'device_id', type: 'String' },
          { name: 'version_name', type: 'String' },
          { name: 'plugin_version', type: 'String' },
          { name: 'os_version', type: 'String' },
          { name: 'custom_id', type: 'String' },
          { name: 'version_build', type: 'String' },
          { name: 'default_channel', type: 'String' },
          { name: 'key_id', type: 'String' },
          { name: 'install_source', type: 'String' },
          { name: 'platform', type: 'Float64' },
          { name: 'is_prod', type: 'Float64' },
          { name: 'is_emulator', type: 'Float64' },
          { name: 'updated_at', type: 'String' },
        ],
        data: [{
          device_id: 'device-1',
          version_name: '1.0.0',
          plugin_version: '8.0.0',
          os_version: '18.0',
          custom_id: '',
          version_build: '1',
          default_channel: 'default',
          key_id: '',
          install_source: 'app_store',
          platform: '1',
          is_prod: '1',
          is_emulator: '0',
          updated_at: '2026-12-11 07:00:00',
        }],
        rows: 1,
        rows_before_limit_at_least: 1,
      }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      }))
    vi.stubGlobal('fetch', fetchMock)

    const ctx = {
      ...createContextMock(),
      env: {
        ...createContextMock().env,
        DEVICE_INFO: {},
      },
    } as unknown as Context

    const filter = status !== 429
      ? { cursor: '2026-12-11 08:00:00|11111111-1111-4111-8111-111111111111' }
      : { deviceIds: ['device-1'] }
    const readPromise = readDevices(ctx, { app_id: 'com.example.app', ...filter, limit: 1 }, false)
    await vi.runAllTimersAsync()

    const result = await readPromise
    expect(result.data).toHaveLength(1)
    expect(result.data[0].device_id).toBe('device-1')
    expect(fetchMock).toHaveBeenCalledTimes(2)
    if (status === 'brotli')
      expect(fetchMock.mock.calls[1][1].headers['Accept-Encoding']).toBe('gzip')
    if (status !== 429)
      expect(fetchMock.mock.calls[0][1].body).toContain("device_id > '11111111-1111-4111-8111-111111111111'")
    expect(fetchMock.mock.calls[1][1].body).toBe(fetchMock.mock.calls[0][1].body)
  })

  it.each([408, 500, 504, 'brotli'] as const)('stops after one device page retry for %s and preserves the 503', async (status) => {
    vi.useFakeTimers()
    pgMocks.runtimeKey = 'workerd'
    const fetchMock = vi.fn(async () => devicePageFailure(status))
    vi.stubGlobal('fetch', fetchMock)
    const ctx = {
      ...createContextMock(),
      env: { ...createContextMock().env, DEVICE_INFO: {} },
    } as unknown as Context

    const failure = readDevices(ctx, { app_id: 'com.example.app', limit: 1 }, false).catch(err => err)
    await vi.runAllTimersAsync()

    expect(await failure).toMatchObject({ status: 503, cause: { error: 'cannot_load_devices' } })
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })

  it('returns 429 with retryAfterSeconds when readDevices exhausts Analytics Engine 429 retries', async () => {
    pgMocks.runtimeKey = 'workerd'
    const fetchMock = vi.fn(async () => new Response('Too Many Requests', {
      status: 429,
      headers: { 'Retry-After': '30' },
    }))
    vi.stubGlobal('fetch', fetchMock)

    const ctx = {
      ...createContextMock(),
      env: {
        ...createContextMock().env,
        DEVICE_INFO: {},
      },
    } as unknown as Context

    const error = await readDevices(ctx, { app_id: 'com.example.app', deviceIds: ['device-1'], limit: 1 }, false).catch(err => err)
    expect(error?.status).toBe(429)
    expect(error?.cause?.error).toBe('cannot_load_devices')
    expect(error?.cause?.moreInfo).toEqual(expect.objectContaining({
      app_id: 'com.example.app',
      retryAfterSeconds: 30,
      upstreamStatus: 429,
      upstreamErrorName: 'CloudflareAnalyticsHttpError',
    }))
  })

  it('falls back to retryAfterSeconds=1 on 429 when Analytics Engine 429 omits Retry-After', async () => {
    vi.useFakeTimers()
    pgMocks.runtimeKey = 'workerd'
    const fetchMock = vi.fn(async () => new Response('Too Many Requests', { status: 429 }))
    vi.stubGlobal('fetch', fetchMock)

    const ctx = {
      ...createContextMock(),
      env: {
        ...createContextMock().env,
        DEVICE_INFO: {},
      },
    } as unknown as Context

    const readPromise = readDevices(ctx, { app_id: 'com.example.app', deviceIds: ['device-1'], limit: 1 }, false)
    const caught = readPromise.catch(err => err)
    await vi.runAllTimersAsync()

    const error = await caught
    expect(error?.status).toBe(429)
    expect(error?.cause?.error).toBe('cannot_load_devices')
    expect(error?.cause?.moreInfo).toEqual(expect.objectContaining({
      app_id: 'com.example.app',
      retryAfterSeconds: 1,
      upstreamStatus: 429,
    }))
    expect(fetchMock).toHaveBeenCalledTimes(4)
  })

  it('maps Analytics Engine 400 failures to invalid_devices_query', async () => {
    pgMocks.runtimeKey = 'workerd'
    const fetchMock = vi.fn(async () => new Response('bad query syntax', { status: 400 }))
    vi.stubGlobal('fetch', fetchMock)

    const ctx = {
      ...createContextMock(),
      env: {
        ...createContextMock().env,
        DEVICE_INFO: {},
      },
    } as unknown as Context

    const error = await readDevices(ctx, { app_id: 'com.example.app', deviceIds: ['device-1'], limit: 1 }, false).catch(err => err)
    expect(error?.status).toBe(400)
    expect(error?.cause?.error).toBe('invalid_devices_query')
    expect(error?.cause?.moreInfo).toEqual(expect.objectContaining({
      app_id: 'com.example.app',
      upstreamStatus: 400,
      upstreamError: 'bad query syntax',
    }))
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it.each([401, 403])('keeps Analytics Engine %i credential failures on the 503 server error path', async (status) => {
    pgMocks.runtimeKey = 'workerd'
    const fetchMock = vi.fn(async () => new Response('invalid token', { status }))
    vi.stubGlobal('fetch', fetchMock)

    const ctx = {
      ...createContextMock(),
      env: {
        ...createContextMock().env,
        DEVICE_INFO: {},
      },
    } as unknown as Context

    const error = await readDevices(ctx, { app_id: 'com.example.app', deviceIds: ['device-1'], limit: 1 }, false).catch(err => err)
    expect(error?.status).toBe(503)
    expect(error?.cause?.error).toBe('cannot_load_devices')
    expect(error?.cause?.moreInfo).toEqual(expect.objectContaining({ app_id: 'com.example.app', upstreamStatus: status }))
  })

  it('does not expose raw Postgres fallback error messages in device responses', async () => {
    pgMocks.getPgClient.mockResolvedValue(mockPgClient(vi.fn().mockRejectedValue(new Error('relation "devices" does not exist'))))

    const error = await readDevices(createContextMock() as unknown as Context, { app_id: 'com.example.app', deviceIds: ['device-1'], limit: 1 }, false).catch(err => err)
    expect(error?.status).toBe(503)
    expect(error?.cause?.error).toBe('cannot_load_devices')
    expect(error?.cause?.moreInfo).toEqual({ app_id: 'com.example.app' })
  })
})

describe('Analytics Engine SQL single-quote and backslash safety', () => {
  afterEach(() => {
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  function expectNoQuotedQuotesOrBackslashes(sql: string) {
    // Analytics Engine rejects any single-quote or backslash inside SQL string literals.
    const literals = sql.match(/'[^']*'/g) ?? []
    expect(literals.length).toBeGreaterThan(0)
    for (const literal of literals)
      expect(literal).not.toContain('\\')
    // No doubled single-quote escape sequences (e.g. 'f''') outside empty string ''
    expect(sql).not.toMatch(/'[^']''/)
    expect(sql).not.toMatch(/''[^']'/)
  }

  it.concurrent('avoids single-quote and backslash literals in readDevicesCF search and exact filters', () => {
    const query = buildReadDevicesCFQuery({
      app_id: 'com.example.app',
      search: 'f\'',
      default_channel: 'prod\'uction',
      version_name: ['1.0.0', '2.0.0\\beta'],
      customIds: ['o\'connor@example.com'],
      cursor: '2026-12-11 09:41:16|dev\'1',
      order: [{ key: 'updated_at', sortable: 'desc' }],
      limit: 10,
    }, false)

    expect(lintAnalyticsEngineSql(query)).toEqual([])
    expectNoQuotedQuotesOrBackslashes(query)
    expect(query).toContain('toLower(custom_id) LIKE \'%f_%\' AND (position(\'6627\' IN hex(toLower(custom_id))) % 2 = 1')
    expect(query).toContain('hex(default_channel) = \'70726F6427756374696F6E\'')
    expect(query).toContain('hex(version_name) IN (\'312E302E30\', \'322E302E305C62657461\')')
    expect(query).toContain('hex(custom_id) = \'6F27636F6E6E6F72406578616D706C652E636F6D\'')
    expect(query).toContain('hex(device_id) > \'6465762731\'')
  })

  it.concurrent('avoids single-quote and backslash literals in plugin-runtime readDevicesCF query', () => {
    const query = buildPluginReadDevicesCFQuery({
      app_id: 'com.example.app',
      search: 'corp\\user\'1',
      version_name: '1.0\'rc',
      customIds: ['o\'connor'],
      limit: 10,
    }, false)

    expect(lintAnalyticsEngineSql(query)).toEqual([])
    expectNoQuotedQuotesOrBackslashes(query)
    expect(query).toContain('toLower(custom_id) LIKE \'%corp_user_1%\' AND (position(\'636F72705C757365722731\' IN hex(toLower(custom_id))) % 2 = 1')
    expect(query).toContain('hex(blob2) = \'312E30277263\'')
    expect(query).toContain('hex(custom_id) = \'6F27636F6E6E6F72\'')
  })

  it.concurrent('avoids single-quote and backslash literals in install source lookups', () => {
    const query = buildDeviceIdsByInstallSourcesQuery('com.example.app', ['play\'store', 'corp\\sideload'])

    expect(lintAnalyticsEngineSql(query)).toEqual([])
    expectNoQuotedQuotesOrBackslashes(query)
    expect(query).toContain('hex(install_source) IN (\'706C61792773746F7265\', \'636F72705C736964656C6F6164\')')
  })

  it.concurrent('ignores malformed cursor timestamps containing quotes in readDevicesCF', () => {
    const query = buildReadDevicesCFQuery({
      app_id: 'com.example.app',
      cursor: '2026-12-11\'|11111111-1111-4111-8111-111111111111',
      order: [{ key: 'updated_at', sortable: 'desc' }],
      limit: 10,
    }, false)

    expect(lintAnalyticsEngineSql(query)).toEqual([])
    expectNoQuotedQuotesOrBackslashes(query)
    expect(query).not.toContain('toDateTime(\'2026-12-11')
  })

  it('avoids single-quote and backslash literals in countDevicesCF, readStatsCF, and readStatsInsightsCF', async () => {
    const queries: string[] = []
    const fetchMock = vi.fn(async (_input: string | URL | Request, init?: RequestInit) => {
      queries.push(String(init?.body ?? ''))
      return new Response(JSON.stringify({ meta: [], data: [] }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      })
    })
    vi.stubGlobal('fetch', fetchMock)

    const ctx = {
      ...createContextMock(),
      env: {
        ...createContextMock().env,
        APP_LOG: {},
        DEVICE_INFO: {},
      },
    } as unknown as Context

    await countDevicesCF(ctx, 'com.example.app', false, [], '1.0\'rc', 'f\'', { defaultChannel: 'team\\qa' })
    await readStatsCF(ctx, {
      app_id: 'com.example.app',
      search: 'can\'t\\unzip',
      version_name: '1.0\'rc',
      limit: 10,
    })
    await readStatsInsightsCF(ctx, {
      app_id: 'com.example.app',
      start_date: '2026-12-01T00:00:00.000Z',
      end_date: '2026-12-11T00:00:00.000Z',
      actions: ['download_fail'],
      version_name: '1.0\'rc',
    })

    expect(queries.length).toBeGreaterThanOrEqual(3)
    for (const query of queries) {
      expect(lintAnalyticsEngineSql(query)).toEqual([])
      expectNoQuotedQuotesOrBackslashes(query)
    }
    expect(queries[0]).toContain('position(\'6627\' IN hex(toLower(custom_id))) % 2 = 1')
    expect(queries[0]).toContain('hex(default_channel) = \'7465616D5C7161\'')
    expect(queries[1]).toContain('hex(blob3) = \'312E30277263\'')
    expect(queries[1]).toContain('position(\'63616E27745C756E7A6970\' IN hex(toLower(blob4))) % 2 = 1')
    expect(queries.slice(2).every(query => query.includes('hex(blob3) = \'312E30277263\''))).toBe(true)
  })

  it.concurrent('matches hex search terms only at UTF-8 byte boundaries (rejecting cross-byte false positives like bp)', () => {
    // Evaluate the exact Analytics Engine SQL predicate semantics against candidate values.
    function stripOuterParens(expr: string): string {
      let current = expr.trim()
      while (current.startsWith('(') && current.endsWith(')')) {
        let depth = 0
        let wrapsAll = true
        for (let i = 0; i < current.length - 1; i++) {
          if (current[i] === '(')
            depth++
          else if (current[i] === ')')
            depth--
          if (depth === 0) {
            wrapsAll = false
            break
          }
        }
        if (!wrapsAll)
          break
        current = current.slice(1, -1).trim()
      }
      return current
    }

    function splitTopLevel(expr: string, keyword: 'AND' | 'OR'): string[] {
      const parts: string[] = []
      let depth = 0
      let inQuote = false
      let start = 0
      const token = ` ${keyword} `
      for (let i = 0; i < expr.length; i++) {
        const ch = expr[i]
        if (ch === '\'')
          inQuote = !inQuote
        else if (!inQuote && ch === '(')
          depth++
        else if (!inQuote && ch === ')')
          depth--
        else if (!inQuote && depth === 0 && expr.startsWith(token, i)) {
          parts.push(expr.slice(start, i).trim())
          i += token.length - 1
          start = i + 1
        }
      }
      parts.push(expr.slice(start).trim())
      return parts
    }

    function evalStringExpr(raw: string, colValue: string): string {
      const expr = stripOuterParens(raw)
      if (expr === 'custom_id')
        return colValue
      if (expr.startsWith('\'') && expr.endsWith('\''))
        return expr.slice(1, -1)
      if (expr.startsWith('toLower(') && expr.endsWith(')'))
        return evalStringExpr(expr.slice(8, -1), colValue).toLowerCase()
      if (expr.startsWith('hex(') && expr.endsWith(')'))
        return encodeAnalyticsEngineSqlHex(evalStringExpr(expr.slice(4, -1), colValue))
      if (expr.startsWith('substring(') && expr.endsWith(')')) {
        const inner = expr.slice(10, -1)
        let depth = 0
        let inQuote = false
        let comma = -1
        for (let i = 0; i < inner.length; i++) {
          const ch = inner[i]
          if (ch === '\'')
            inQuote = !inQuote
          else if (!inQuote && ch === '(')
            depth++
          else if (!inQuote && ch === ')')
            depth--
          else if (!inQuote && depth === 0 && ch === ',') {
            comma = i
            break
          }
        }
        const str = evalStringExpr(inner.slice(0, comma), colValue)
        const offset = evalNumberExpr(inner.slice(comma + 1), colValue)
        return str.slice(Math.max(0, offset - 1))
      }
      throw new Error(`Unsupported string expr: ${expr}`)
    }

    function evalNumberExpr(raw: string, colValue: string): number {
      const expr = stripOuterParens(raw)
      if (expr.endsWith(' + 1'))
        return evalNumberExpr(expr.slice(0, -4), colValue) + 1
      if (expr.startsWith('position(') && expr.endsWith(')')) {
        const inner = expr.slice(9, -1)
        const inIdx = inner.indexOf(' IN ')
        const needle = evalStringExpr(inner.slice(0, inIdx), colValue)
        const haystack = evalStringExpr(inner.slice(inIdx + 4), colValue)
        const found = haystack.indexOf(needle)
        return found === -1 ? 0 : found + 1
      }
      throw new Error(`Unsupported number expr: ${expr}`)
    }

    function matchLike(value: string, pattern: string): boolean {
      const escaped = pattern.replace(/[.+*?^${}()|[\]\\]/g, '\\$&').replace(/%/g, '.*').replace(/_/g, '.')
      return new RegExp(`^${escaped}$`, 's').test(value)
    }

    function evalBoolExpr(raw: string, colValue: string): boolean {
      const expr = stripOuterParens(raw)
      const orParts = splitTopLevel(expr, 'OR')
      if (orParts.length > 1)
        return orParts.some(part => evalBoolExpr(part, colValue))
      const andParts = splitTopLevel(expr, 'AND')
      if (andParts.length > 1)
        return andParts.every(part => evalBoolExpr(part, colValue))
      const likeIdx = expr.indexOf(' LIKE ')
      if (likeIdx !== -1)
        return matchLike(evalStringExpr(expr.slice(0, likeIdx), colValue), evalStringExpr(expr.slice(likeIdx + 6), colValue))
      if (expr.endsWith(' % 2 = 1'))
        return evalNumberExpr(expr.slice(0, -8), colValue) % 2 === 1
      if (expr.endsWith(' % 2 = 0'))
        return evalNumberExpr(expr.slice(0, -8), colValue) % 2 === 0
      if (expr.endsWith(' > 0'))
        return evalNumberExpr(expr.slice(0, -4), colValue) > 0
      throw new Error(`Unsupported bool expr: ${expr}`)
    }

    const quoteSql = buildAnalyticsEngineSqlContainsLower('custom_id', '\'')
    expectNoQuotedQuotesOrBackslashes(quoteSql)
    expect(evalBoolExpr(quoteSql, 'bp')).toBe(false)
    expect(evalBoolExpr(quoteSql, 'builtin')).toBe(false)
    expect(evalBoolExpr(quoteSql, 'version')).toBe(false)
    expect(evalBoolExpr(quoteSql, 'bpbp')).toBe(false)
    expect(evalBoolExpr(quoteSql, 'bp\'')).toBe(true)
    expect(evalBoolExpr(quoteSql, 'bpbp\'')).toBe(true)
    expect(evalBoolExpr(quoteSql, 'bpbpbp\'')).toBe(true)
    expect(evalBoolExpr(quoteSql, 'bpbpbpbp\'')).toBe(true)
    expect(evalBoolExpr(quoteSql, 'O\'Connor')).toBe(true)

    const fQuoteSql = buildAnalyticsEngineSqlContainsLower('custom_id', 'f\'')
    expectNoQuotedQuotesOrBackslashes(fQuoteSql)
    expect(evalBoolExpr(fQuoteSql, 'vbu')).toBe(false)
    expect(evalBoolExpr(fQuoteSql, 'vbu f1')).toBe(false)
    expect(evalBoolExpr(fQuoteSql, 'vbu f\'')).toBe(true)
    expect(evalBoolExpr(fQuoteSql, 'F\'test')).toBe(true)
  })

  it('post-filters overflow candidates in readDevicesCF, countDevicesCF, and readStatsCF without dropping deep matches like bpbpbp\'', async () => {
    const fetchMock = vi.fn(async (_input: string | URL | Request, init?: RequestInit) => {
      const sql = String(init?.body ?? '')
      if (sql.includes('FROM app_log')) {
        return new Response(JSON.stringify({
          meta: [
            { name: 'app_id', type: 'String' },
            { name: 'device_id', type: 'String' },
            { name: 'action', type: 'String' },
            { name: 'version_name', type: 'String' },
            { name: 'metadata', type: 'String' },
            { name: 'created_at', type: 'String' },
          ],
          data: [
            { app_id: 'com.example.app', device_id: 'd1', action: 'download_fail', version_name: '1.0.0', metadata: '{"msg":"bpbpbp"}', created_at: '2026-12-11 09:00:00' },
            { app_id: 'com.example.app', device_id: 'd2', action: 'download_fail', version_name: '1.0.0', metadata: '{"msg":"bpbpbp\'"}', created_at: '2026-12-11 09:01:00' },
          ],
        }), { status: 200, headers: { 'content-type': 'application/json' } })
      }
      if (sql.startsWith('SELECT device_id, version_name, custom_id')) {
        return new Response(JSON.stringify({
          meta: [
            { name: 'device_id', type: 'String' },
            { name: 'version_name', type: 'String' },
            { name: 'custom_id', type: 'String' },
          ],
          data: [
            { device_id: 'd1', version_name: '1.0.0', custom_id: 'bpbpbp' },
            { device_id: 'd2', version_name: '1.0.0', custom_id: 'bpbpbp\'' },
            { device_id: 'd3', version_name: '1.0.0', custom_id: 'O\'Connor' },
          ],
        }), { status: 200, headers: { 'content-type': 'application/json' } })
      }
      return new Response(JSON.stringify({
        meta: [
          { name: 'device_id', type: 'String' },
          { name: 'version_name', type: 'String' },
          { name: 'plugin_version', type: 'String' },
          { name: 'os_version', type: 'String' },
          { name: 'custom_id', type: 'String' },
          { name: 'version_build', type: 'String' },
          { name: 'default_channel', type: 'String' },
          { name: 'key_id', type: 'String' },
          { name: 'install_source', type: 'String' },
          { name: 'platform', type: 'Float64' },
          { name: 'is_prod', type: 'Float64' },
          { name: 'is_emulator', type: 'Float64' },
          { name: 'updated_at', type: 'String' },
        ],
        data: [
          { device_id: 'd1', version_name: '1.0.0', plugin_version: '9.0.0', os_version: '18', custom_id: 'bpbpbp', version_build: '1', default_channel: 'default', key_id: '', install_source: 'app_store', platform: '1', is_prod: '1', is_emulator: '0', updated_at: '2026-12-11 09:00:00' },
          { device_id: 'd2', version_name: '1.0.0', plugin_version: '9.0.0', os_version: '18', custom_id: 'bpbpbp\'', version_build: '1', default_channel: 'default', key_id: '', install_source: 'app_store', platform: '1', is_prod: '1', is_emulator: '0', updated_at: '2026-12-11 09:01:00' },
          { device_id: 'd3', version_name: '1.0.0', plugin_version: '9.0.0', os_version: '18', custom_id: 'O\'Connor', version_build: '1', default_channel: 'default', key_id: '', install_source: 'app_store', platform: '1', is_prod: '1', is_emulator: '0', updated_at: '2026-12-11 09:02:00' },
        ],
      }), { status: 200, headers: { 'content-type': 'application/json' } })
    })
    vi.stubGlobal('fetch', fetchMock)

    const ctx = {
      ...createContextMock(),
      env: {
        ...createContextMock().env,
        APP_LOG: {},
        DEVICE_INFO: {},
      },
    } as unknown as Context

    const devices = await readDevicesCF(ctx, { app_id: 'com.example.app', search: '\'', offset: 1, limit: 1 }, false)
    expect(devices.map(device => device.device_id)).toEqual(['d3'])

    const allDevices = await readDevicesCF(ctx, { app_id: 'com.example.app', search: '\'', limit: 10 }, false)
    expect(allDevices.map(device => device.device_id)).toEqual(['d2', 'd3'])

    const count = await countDevicesCF(ctx, 'com.example.app', false, [], undefined, '\'')
    expect(count).toBe(2)

    const stats = await readStatsCF(ctx, { app_id: 'com.example.app', search: '\'', limit: 10 })
    expect(stats.map(row => row.device_id)).toEqual(['d2'])
  })

  it.each([
    { cursors: [undefined], reason: 'missing' },
    { cursors: ['a', 'a'], reason: 'repeated' },
    { cursors: ['a', 'b', 'a'], reason: 'cyclic' },
  ])('rejects full candidate pages with a $reason cursor for both lists and counts', async ({ cursors }) => {
    const options = {
      candidatePageSize: 1,
      getFields: () => [],
      getCursor: (_row: string, page: number) => cursors[page],
      fetchPage: async () => ['match'],
    }
    await expect(collectExactAnalyticsEngineSearchPage({ ...options, limit: cursors.length })).rejects.toThrow('cursor did not advance')
    await expect(countExactAnalyticsEngineSearchMatches(options)).rejects.toThrow('cursor did not advance')
  })

  it.concurrent('paginates across multiple candidate pages for large offsets, overflow false positives, and exact counts', async () => {
    const dataset = [
      { id: 'd1', custom: 'bpbpbp' },
      { id: 'd2', custom: 'bpbpbp' },
      { id: 'd3', custom: 'bpbpbp\'' },
      { id: 'd4', custom: 'bpbpbp' },
      { id: 'd5', custom: 'O\'Connor' },
      { id: 'd6', custom: 'F\'test' },
      { id: 'd7', custom: 'bpbpbp' },
      { id: 'd8', custom: 'user\'4' },
    ]
    const seenCursors: Array<string | undefined> = []
    const fetchPage = async (cursor: string | undefined) => {
      seenCursors.push(cursor)
      const startIndex = cursor ? dataset.findIndex(item => item.id === cursor) + 1 : 0
      return dataset.slice(startIndex, startIndex + 2)
    }

    // Offset >= candidatePageSize (2) and overflow false positives spanning multiple pages.
    const page = await collectExactAnalyticsEngineSearchPage({
      search: '\'',
      getFields: row => [row.custom],
      offset: 2,
      limit: 2,
      candidatePageSize: 2,
      getCursor: row => row.id,
      fetchPage,
    })
    expect(page.map(row => row.id)).toEqual(['d6', 'd8'])
    expect(seenCursors).toEqual([undefined, 'd2', 'd4', 'd6'])

    // Exact count exhausts all candidate pages across overflow false positives.
    const total = await countExactAnalyticsEngineSearchMatches<{ id: string, custom: string }>({
      search: '\'',
      getFields: row => [row.custom],
      candidatePageSize: 2,
      getCursor: row => row.id,
      fetchPage: async (cursor) => {
        const startIndex = cursor ? dataset.findIndex(item => item.id === cursor) + 1 : 0
        return dataset.slice(startIndex, startIndex + 2)
      },
    })
    expect(total).toBe(4)

    // Reaching maxPages with a full advancing batch throws instead of silently claiming exhaustion.
    await expect(collectExactAnalyticsEngineSearchPage<{ id: string, custom: string }>({
      search: '\'',
      getFields: row => [row.custom],
      limit: 5,
      candidatePageSize: 2,
      maxPages: 2,
      getCursor: row => row.id,
      fetchPage: async (cursor) => {
        const startIndex = cursor ? dataset.findIndex(item => item.id === cursor) + 1 : 0
        return dataset.slice(startIndex, startIndex + 2)
      },
    })).rejects.toMatchObject({
      name: 'AnalyticsEngineSearchBudgetExceededError',
      nextCursor: 'd4',
      partialResults: [{ id: 'd3', custom: 'bpbpbp\'' }],
    })

    await expect(countExactAnalyticsEngineSearchMatches<{ id: string, custom: string }>({
      search: '\'',
      getFields: row => [row.custom],
      candidatePageSize: 2,
      maxPages: 2,
      getCursor: row => row.id,
      fetchPage: async (cursor) => {
        const startIndex = cursor ? dataset.findIndex(item => item.id === cursor) + 1 : 0
        return dataset.slice(startIndex, startIndex + 2)
      },
    })).rejects.toBeInstanceOf(AnalyticsEngineSearchBudgetExceededError)
  })

  it.concurrent('validates ISO and Cloudflare timestamps strictly in normalizeAnalyticsEngineCursorTime', () => {
    expect(normalizeAnalyticsEngineCursorTime('2026-02-30T12:00:00Z')).toBeNull()
    expect(normalizeAnalyticsEngineCursorTime('2026-02-29T00:00:00Z')).toBeNull()
    expect(normalizeAnalyticsEngineCursorTime('2026-02-28T12:00:00Z')).toBe('2026-02-28 12:00:00')
    expect(normalizeAnalyticsEngineCursorTime('2026-02-28T12:00:00+02:00')).toBe('2026-02-28 10:00:00')
    expect(normalizeAnalyticsEngineCursorTime('2026-02-28T23:30:00-02:00')).toBe('2026-03-01 01:30:00')
    expect(normalizeAnalyticsEngineCursorTime('2026-04-04 03:05:59')).toBe('2026-04-04 03:05:59')
  })

  it('advances across a second candidate SQL query in readDevicesCF, countDevicesCF, and readStatsCF, and propagates continuation failures', async () => {
    const deviceQueries: string[] = []
    const countQueries: string[] = []
    const statsQueries: string[] = []
    const deviceMeta = [
      { name: 'device_id', type: 'String' },
      { name: 'version_name', type: 'String' },
      { name: 'plugin_version', type: 'String' },
      { name: 'os_version', type: 'String' },
      { name: 'custom_id', type: 'String' },
      { name: 'version_build', type: 'String' },
      { name: 'default_channel', type: 'String' },
      { name: 'key_id', type: 'String' },
      { name: 'install_source', type: 'String' },
      { name: 'platform', type: 'Float64' },
      { name: 'is_prod', type: 'Float64' },
      { name: 'is_emulator', type: 'Float64' },
      { name: 'updated_at', type: 'String' },
    ]
    const makeDeviceRow = (idx: number, customId: string) => ({
      device_id: `dev-${String(idx).padStart(5, '0')}`,
      version_name: '1.0.0',
      plugin_version: '9.0.0',
      os_version: '18',
      custom_id: customId,
      version_build: '1',
      default_channel: 'default',
      key_id: '',
      install_source: 'app_store',
      platform: '1',
      is_prod: '1',
      is_emulator: '0',
      updated_at: '2026-12-11 09:00:00',
    })
    const statsMeta = [
      { name: 'app_id', type: 'String' },
      { name: 'device_id', type: 'String' },
      { name: 'action', type: 'String' },
      { name: 'version_name', type: 'String' },
      { name: 'metadata', type: 'String' },
      { name: 'created_at', type: 'String' },
    ]
    let failCountContinuation = false

    const fetchMock = vi.fn(async (_input: string | URL | Request, init?: RequestInit) => {
      const sql = String(init?.body ?? '')
      if (sql.includes('FROM app_log')) {
        statsQueries.push(sql)
        const repeatedHit = { app_id: 'com.example.app', device_id: 'd-hit-1', action: 'download_fail', version_name: '1.0.0', metadata: '{"msg":"O\'Connor"}', created_at: '2026-12-11 09:01:00' }
        if (sql.includes('OFFSET 250')) {
          return new Response(JSON.stringify({
            meta: statsMeta,
            // Simulate a boundary shift repeating d-hit-1 on page 2 before returning d-hit-2.
            data: [
              repeatedHit,
              { app_id: 'com.example.app', device_id: 'd-hit-2', action: 'download_fail', version_name: '1.0.0', metadata: '{"msg":"F\'test"}', created_at: '2026-12-11 09:00:30' },
            ],
          }), { status: 200, headers: { 'content-type': 'application/json' } })
        }
        return new Response(JSON.stringify({
          meta: statsMeta,
          data: [
            ...Array.from({ length: 249 }, (_, i) => ({
              app_id: 'com.example.app',
              device_id: `d-${i}`,
              action: 'download_fail',
              version_name: '1.0.0',
              metadata: '{"msg":"bpbpbp"}',
              created_at: '2026-12-11 09:00:00',
            })),
            repeatedHit,
          ],
        }), { status: 200, headers: { 'content-type': 'application/json' } })
      }
      if (sql.startsWith('SELECT device_id, version_name, custom_id')) {
        countQueries.push(sql)
        const expectedCursor = `device_id > 'dev-${String(MAX_EXACT_DEVICES_CANDIDATE_PAGE_SIZE - 1).padStart(5, '0')}'`
        if (sql.includes(expectedCursor)) {
          if (failCountContinuation)
            return new Response('upstream error', { status: 503 })
          return new Response(JSON.stringify({
            meta: [
              { name: 'device_id', type: 'String' },
              { name: 'version_name', type: 'String' },
              { name: 'custom_id', type: 'String' },
            ],
            data: [{ device_id: 'dev-99999', version_name: '1.0.0', custom_id: 'O\'Connor' }],
          }), { status: 200, headers: { 'content-type': 'application/json' } })
        }
        return new Response(JSON.stringify({
          meta: [
            { name: 'device_id', type: 'String' },
            { name: 'version_name', type: 'String' },
            { name: 'custom_id', type: 'String' },
          ],
          data: Array.from({ length: MAX_EXACT_DEVICES_CANDIDATE_PAGE_SIZE }, (_, i) => ({
            device_id: `dev-${String(i).padStart(5, '0')}`,
            version_name: '1.0.0',
            custom_id: i === 0 ? 'F\'first' : 'bpbpbp',
          })),
        }), { status: 200, headers: { 'content-type': 'application/json' } })
      }
      deviceQueries.push(sql)
      if (sql.includes(`device_id > 'dev-00499'`)) {
        return new Response(JSON.stringify({
          meta: deviceMeta,
          data: [makeDeviceRow(500, 'O\'Connor')],
        }), { status: 200, headers: { 'content-type': 'application/json' } })
      }
      return new Response(JSON.stringify({
        meta: deviceMeta,
        data: Array.from({ length: 500 }, (_, i) => makeDeviceRow(i, 'bpbpbp')),
      }), { status: 200, headers: { 'content-type': 'application/json' } })
    })
    vi.stubGlobal('fetch', fetchMock)

    const ctx = {
      ...createContextMock(),
      env: {
        ...createContextMock().env,
        APP_LOG: {},
        DEVICE_INFO: {},
      },
    } as unknown as Context

    const devices = await readDevicesCF(ctx, { app_id: 'com.example.app', search: '\'', limit: 10 }, false)
    expect(devices.map(d => d.device_id)).toEqual(['dev-00500'])
    expect(deviceQueries).toHaveLength(2)
    expect(deviceQueries[1]).toContain(`device_id > 'dev-00499'`)

    const stats = await readStatsCF(ctx, {
      app_id: 'com.example.app',
      search: '\'',
      order: [{ key: 'app_id', sortable: 'asc' }],
      limit: 10,
    })
    expect(stats.map(s => s.device_id)).toEqual(['d-hit-1', 'd-hit-2'])
    expect(statsQueries).toHaveLength(2)
    expect(statsQueries[0]).toContain('ORDER BY app_id ASC, created_at DESC, device_id ASC, action ASC, version_name ASC, metadata ASC')
    expect(statsQueries[0]).toContain('LIMIT 250')
    expect(statsQueries[1]).toContain('OFFSET 250')

    const count = await countDevicesCF(ctx, 'com.example.app', false, [], undefined, '\'')
    expect(count).toBe(2)
    expect(countQueries).toHaveLength(2)

    failCountContinuation = true
    await expect(countDevicesCF(ctx, 'com.example.app', false, [], undefined, '\'')).rejects.toThrow('runQueryToCFA HTTP 503')
  })
})
