import { describe, expect, it, vi } from 'vitest'
import {
  AFFECTED_FROM,
  appPathPattern,
  buildAppDaysQuery,
  buildRepairRows,
  buildZoneDaysQuery,
  DEFAULT_HEADER_BYTES,
  findAmbiguousAppIds,
  isBudgetDepleted,
  isQueryableAppId,
  parseAppDaysResponse,
  parseZoneDaysResponse,
  queryWindows,
  reconstructedBytes,
  repairEnd,
  summarize,
  toCsv,
} from '../scripts/repair-files-bandwidth-history.ts'
import { DAILY_BANDWIDTH_UPSERT_SQL, upsertDailyBandwidth } from '../supabase/functions/_backend/utils/daily_bandwidth.ts'

const ZONE = '7fe39404d772c5a0b4444f5a0475a586'
const group = (date: string, count: number, edgeResponseBytes: number) => ({ count, sum: { edgeResponseBytes }, dimensions: { date } })

/** A mocked GraphQL answer for buildAppDaysQuery: one alias per app. */
function appDaysResponse(perApp: ReturnType<typeof group>[][]) {
  return { data: { viewer: { zones: [Object.fromEntries(perApp.map((groups, index) => [`a${index}`, groups]))] } }, errors: null }
}

describe('repair-files-bandwidth-history queries', () => {
  it('filters each app on its attachment paths, eyeball 200/206 only', () => {
    const query = buildAppDaysQuery(ZONE, ['com.a.app', 'com.b.app'], { from: '2026-11-01T00:00:00.000Z', to: '2026-11-02T00:00:00.000Z' })
    expect(query).toContain(`zoneTag: "${ZONE}"`)
    expect(query).toContain(`a0: httpRequestsAdaptiveGroups(limit: 100, filter: { datetime_geq: "2026-11-01T00:00:00.000Z", datetime_lt: "2026-11-02T00:00:00.000Z", clientRequestPath_like: "${appPathPattern('com.a.app')}"`)
    expect(query).toContain('a1: httpRequestsAdaptiveGroups')
    expect(query.match(/requestSource: "eyeball", edgeResponseStatus_in: \[200, 206\]/g)).toHaveLength(2)
    expect(appPathPattern('com.a.app')).toBe('%/read/attachments/orgs/%/apps/com.a.app/%')
    expect(buildZoneDaysQuery(ZONE, { from: 'a', to: 'b' })).toContain('clientRequestPath_like: "%/read/attachments/orgs/%"')
  })

  it('refuses app IDs that could break out of the query or widen the LIKE', () => {
    for (const appId of ['com.a"} x', 'com.%', 'com a', ''])
      expect(isQueryableAppId(appId)).toBe(false)
    expect(isQueryableAppId('com.my_app-1.App')).toBe(true)
    expect(() => buildAppDaysQuery(ZONE, ['com.%'], { from: 'a', to: 'b' })).toThrow('Unsafe app id')
  })

  it('flags apps a `_` wildcard pattern cannot tell apart', () => {
    expect(findAmbiguousAppIds(['com.a_b', 'com.aXb', 'com.c_d', 'com.other'])).toEqual(new Set(['com.a_b', 'com.aXb']))
    expect(findAmbiguousAppIds(['com.a.b', 'com.aXb']).size).toBe(0)
  })

  it('splits the window under the 32-day query limit', () => {
    expect(queryWindows('2026-09-01', '2026-11-29')).toEqual([
      { from: '2026-09-01T00:00:00.000Z', to: '2026-10-03T00:00:00.000Z' },
      { from: '2026-10-03T00:00:00.000Z', to: '2026-11-04T00:00:00.000Z' },
      { from: '2026-11-04T00:00:00.000Z', to: '2026-11-29T00:00:00.000Z' },
    ])
    expect(queryWindows('2026-11-29', '2026-11-29')).toEqual([])
  })

  it('never repairs the cutover day or later', () => {
    expect(repairEnd('2026-11-29', null)).toBe('2026-11-29')
    expect(repairEnd('2026-12-20', '2026-12-01T06:00:00Z')).toBe('2026-12-01')
    expect(repairEnd('2026-11-29', '2027-01-01T00:00:00Z')).toBe('2026-11-29')
    expect(() => repairEnd('2026-11-29', 'soon')).toThrow('Invalid')
    expect(AFFECTED_FROM).toBe('2026-07-07')
  })
})

describe('repair-files-bandwidth-history parsing', () => {
  it('sums each app per day across zones and windows', () => {
    const reads = parseAppDaysResponse(appDaysResponse([[group('2026-11-01', 10, 50_000)], []]), ['com.a.app', 'com.b.app'])
    parseAppDaysResponse(appDaysResponse([[group('2026-11-01', 2, 5_000), group('2026-11-02', 1, 3_000)]]), ['com.a.app'], reads)
    expect(reads.get('com.a.app')).toEqual(new Map([['2026-11-01', { count: 12, edgeBytes: 55_000 }], ['2026-11-02', { count: 1, edgeBytes: 3_000 }]]))
    expect(reads.get('com.b.app')?.size).toBe(0)
    const zone = parseZoneDaysResponse({ data: { viewer: { zones: [{ all: [group('2026-11-01', 20, 90_000)] }] } }, errors: null })
    expect(zone.get('2026-11-01')).toEqual({ count: 20, edgeBytes: 90_000 })
  })

  it('fails loudly on GraphQL errors, a missing zone or a missing alias', () => {
    expect(() => parseAppDaysResponse({ data: null, errors: [{ message: 'quota' }] }, ['com.a.app'])).toThrow('GraphQL: quota')
    expect(() => parseAppDaysResponse({ data: { viewer: { zones: [] } }, errors: null }, ['com.a.app'])).toThrow('no zone')
    expect(() => parseAppDaysResponse(appDaysResponse([[]]), ['com.a.app', 'com.b.app'])).toThrow('missing alias a1')
  })

  it('waits out a depleted GraphQL budget, but not a query that is too big', () => {
    expect(isBudgetDepleted({ errors: [{ message: 'Rate limiter budget depleted. Please try again after 5 minutes.' }] }, 200)).toBe(true)
    expect(isBudgetDepleted(null, 429)).toBe(true)
    expect(isBudgetDepleted({ errors: [{ message: 'In combination, your request queries too many nodes, zones and accounts.' }] }, 200)).toBe(false)
    expect(isBudgetDepleted({ data: null, errors: null }, 200)).toBe(false)
  })

  it('takes the header allowance off the edge bytes, never below zero', () => {
    expect(reconstructedBytes({ count: 10, edgeBytes: 100_000 })).toBe(100_000 - 10 * DEFAULT_HEADER_BYTES)
    expect(reconstructedBytes({ count: 10, edgeBytes: 1_000 })).toBe(0)
    expect(reconstructedBytes({ count: 2, edgeBytes: 10_000 }, 500)).toBe(9_000)
  })
})

describe('repair-files-bandwidth-history rows', () => {
  const reads = new Map([['com.a.app', new Map([['2026-11-01', { count: 10, edgeBytes: 1_015_000 }], ['2026-11-02', { count: 1, edgeBytes: 2_500 }]])]])

  it('adds only what is missing, never lowers a day', () => {
    const rows = buildRepairRows(reads, new Map([['com.a.app|2026-11-01', 10_000], ['com.a.app|2026-11-02', 5_000]]), new Map())
    expect(rows).toEqual([
      { app_id: 'com.a.app', date: '2026-11-01', requests: 10, edge_bytes: 1_015_000, reconstructed: 1_000_000, recorded: 10_000, adjusted: 0, base: 10_000, missing: 990_000 },
      { app_id: 'com.a.app', date: '2026-11-02', requests: 1, edge_bytes: 2_500, reconstructed: 1_000, recorded: 5_000, adjusted: 0, base: 5_000, missing: 0 },
    ])
  })

  it('is idempotent: a second run after apply finds the same missing bytes', () => {
    const first = buildRepairRows(reads, new Map([['com.a.app|2026-11-01', 10_000]]), new Map())
    const applied = first[0]!
    // After apply: daily_bandwidth = base + missing, adjustment = missing.
    const second = buildRepairRows(reads, new Map([['com.a.app|2026-11-01', applied.base + applied.missing]]), new Map([['com.a.app|2026-11-01', applied.missing]]))
    expect(second[0]).toMatchObject({ base: 10_000, missing: 990_000, adjusted: 990_000 })
  })

  it('summarizes without app IDs and derives the apply confirmation from the report', () => {
    const rows = buildRepairRows(reads, new Map([['com.a.app|2026-11-01', 10_000]]), new Map())
    const summary = summarize(rows, new Map([['2026-11-01', { count: 12, edgeBytes: 1_200_000 }], ['2026-11-02', { count: 1, edgeBytes: 2_500 }]]))
    expect(summary).toMatchObject({ days: 2, apps: 1, appsToRaise: 1, rowsToRaise: 2, missing: 990_000 + 1_000, base: 10_000, topMissing: [991_000], confirmation: 'apply-2-991000' })
    expect(summary.unattributed).toBe(1_200_000 - 12 * DEFAULT_HEADER_BYTES + 1_000 - 1_001_000)
    expect(JSON.stringify(summary)).not.toContain('com.a.app')
    expect(toCsv(rows).split('\n')[0]).toBe('app_id,date,requests,edge_bytes,reconstructed,recorded,adjusted,base,missing')
  })
})

describe('cron_stat_app daily_bandwidth upsert', () => {
  it('adds the repair adjustment back instead of overwriting it', async () => {
    const query = vi.fn()
    await upsertDailyBandwidth({ query } as any, [{ app_id: 'com.a.app', date: '2026-11-01', bandwidth: 10 }])
    expect(query).toHaveBeenCalledWith(DAILY_BANDWIDTH_UPSERT_SQL, [JSON.stringify([{ app_id: 'com.a.app', date: '2026-11-01', bandwidth: 10 }])])
    expect(DAILY_BANDWIDTH_UPSERT_SQL).toContain('r."bandwidth" + COALESCE(a."bandwidth", 0)')
    expect(DAILY_BANDWIDTH_UPSERT_SQL).toContain('LEFT JOIN public.daily_bandwidth_adjustment AS a')
    await upsertDailyBandwidth({ query } as any, [])
    expect(query).toHaveBeenCalledOnce()
  })
})
