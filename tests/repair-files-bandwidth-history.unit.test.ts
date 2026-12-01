import { describe, expect, it, vi } from 'vitest'
import {
  AFFECTED_FROM,
  applyConfirmation,
  appPathPatterns,
  billableReadFilter,
  buildAppDaysQuery,
  buildRepairRows,
  buildResidualsQuery,
  buildZoneSettingsQuery,
  buildZoneDaysQuery,
  DEFAULT_HEADER_BYTES,
  escapeLike,
  ownedAppKey,
  isBudgetDepleted,
  isQueryableAppId,
  lacksQueryFilter,
  parseAppDaysResponse,
  parseResidualsResponse,
  parseZoneDaysResponse,
  parseZoneSettingsResponse,
  queryWindows,
  reconstructedBytes,
  REPAIR_PATH_PREFIXES,
  repairEnd,
  rowsToWrite,
  summarize,
  toCsv,
  TRIM_WHITESPACE,
  hexCaseVariants,
  whitespaceQueryForms,
  zoneRange,
} from '../scripts/repair-files-bandwidth-history.ts'
import { parseAppScopedAttachmentPath } from '../supabase/functions/_backend/plugin_runtime/utils/attachmentPath.ts'
import { isLogpushCountedPath } from '../supabase/functions/_backend/plugin_runtime/utils/filesBandwidthCutover.ts'
import { FILES_BANDWIDTH_EXCLUDED_HOST_SUFFIXES, FILES_BANDWIDTH_READ_PREFIXES } from '../supabase/functions/_backend/plugin_runtime/utils/filesBandwidthReplay.ts'
import { readFileSync } from 'node:fs'
import { BANDWIDTH_LOOKBACK_DAYS, bandwidthLookbackRange, DAILY_BANDWIDTH_UPSERT_SQL, lookbackRows, upsertDailyBandwidth } from '../supabase/functions/_backend/utils/daily_bandwidth.ts'

const ZONE = '7fe39404d772c5a0b4444f5a0475a586'
const ORG = '046a36ac-e03c-4590-9257-bd6c9dba9ee8'

/** SQL LIKE with `\\` as the escape character: the rule the GraphQL `_like` filter applies. */
function sqlLike(value: string, likePattern: string) {
  let source = ''
  for (let index = 0; index < likePattern.length; index++) {
    const char = likePattern[index]!
    if (char === '\\') {
      source += likePattern[++index]!.replace(/[.*+?^${}()|[\]\\/-]/g, '\\$&')
      continue
    }
    source += char === '%' ? '[\\s\\S]*' : char === '_' ? '[\\s\\S]' : char.replace(/[.*+?^${}()|[\]\\/-]/g, '\\$&')
  }
  return new RegExp(`^${source}$`).test(value)
}
const group = (date: string, count: number, edgeResponseBytes: number) => ({ count, sum: { edgeResponseBytes }, dimensions: { date } })

/** A mocked GraphQL answer for buildAppDaysQuery: one alias per app. */
function appDaysResponse(perApp: ReturnType<typeof group>[][]) {
  return { data: { viewer: { zones: [Object.fromEntries(perApp.map((groups, index) => [`a${index}`, groups]))] } }, errors: null }
}

describe('repair-files-bandwidth-history queries', () => {
  it('filters each app on its attachment paths, eyeball GET 200/206 only', () => {
    const query = buildAppDaysQuery(ZONE, [ownedAppKey(ORG, 'com.a.app'), ownedAppKey(ORG, 'com.b.app')], { from: '2026-11-01T00:00:00.000Z', to: '2026-11-02T00:00:00.000Z' })
    expect(query).toContain(`zoneTag: "${ZONE}"`)
    expect(query).toContain(`a0: httpRequestsAdaptiveGroups(limit: 100, filter: { datetime_geq: "2026-11-01T00:00:00.000Z", datetime_lt: "2026-11-02T00:00:00.000Z", ${billableReadFilter(appPathPatterns(ORG, 'com.a.app'))} }`)
    expect(query).toContain('a1: httpRequestsAdaptiveGroups')
    expect(query.match(/requestSource: "eyeball", clientRequestHTTPMethodName: "GET", edgeResponseStatus_in: \[200, 206\]/g)).toHaveLength(2)
    expect(appPathPatterns(ORG, 'com.a.app')).toEqual([
      `/files/read/attachments/orgs/${ORG}/apps/com.a.app/%`,
      `/private/files/read/attachments/orgs/${ORG}/apps/com.a.app/%`,
      `/files/upload/attachments/orgs/${ORG}/apps/com.a.app/%`,
      `/private/files/upload/attachments/orgs/${ORG}/apps/com.a.app/%`,
    ])
    expect(buildZoneDaysQuery(ZONE, { from: 'a', to: 'b' })).toContain('OR: [{ clientRequestPath_like: "/files/read/attachments/%" }, { clientRequestPath_like: "/private/files/read/attachments/%" }, { clientRequestPath_like: "/files/upload/attachments/%" }, { clientRequestPath_like: "/private/files/upload/attachments/%" }]')
  })

  it('detects a zone that cannot filter on device_id, and reads it without the predicate', () => {
    expect(lacksQueryFilter({ data: null, errors: [{ message: 'zone \'x\' does not have access to the field \'clientrequestquery\' from the path' }] })).toBe(true)
    expect(lacksQueryFilter({ data: null, errors: [{ message: 'quota' }] })).toBe(false)
    expect(buildZoneDaysQuery(ZONE, { from: 'a', to: 'b' }, false)).not.toContain('clientRequestQuery_like')
    expect(buildZoneDaysQuery(ZONE, { from: 'a', to: 'b' })).toContain('clientRequestQuery_like')
  })

  it('keeps only the reads the replay bills (parseFilesBandwidthLine)', () => {
    const filter = billableReadFilter(['/p/%'])
    expect(filter).toContain('requestSource: "eyeball"')
    // A HEAD has no body; the replay skips it.
    expect(filter).toContain('clientRequestHTTPMethodName: "GET"')
    expect(filter).toContain('edgeResponseStatus_in: [200, 206]')
    // No device_id, no billing.
    // device\_id is escaped in the GraphQL text (\\_), so `?deviceXid=d` cannot match.
    expect(filter).toContain(String.raw`{ OR: [{ clientRequestQuery_like: "?device\\_id=_%" }, { clientRequestQuery_like: "%&device\\_id=_%" }] }`)
    expect(filter).toContain(String.raw`{ clientRequestQuery_notlike: "?device\\_id=&%" }`)
    expect(filter).not.toContain('"?device_id=')
    // The hosts isExcludedHost drops.
    for (const suffix of FILES_BANDWIDTH_EXCLUDED_HOST_SUFFIXES)
      expect(filter).toContain(`{ clientRequestHTTPHost_notlike: "%${suffix}" }`)
    expect(filter).toContain('OR: [{ clientRequestPath_like: "/p/%" }]')
    // Every read prefix the replay counts, plus the upload route the handler always counts.
    expect(appPathPatterns(ORG, 'x').map(pattern => pattern.slice(0, pattern.indexOf('orgs/')))).toEqual([...REPAIR_PATH_PREFIXES])
    expect(REPAIR_PATH_PREFIXES.slice(0, FILES_BANDWIDTH_READ_PREFIXES.length)).toEqual([...FILES_BANDWIDTH_READ_PREFIXES])
    // Exactly the routes the handler counts outside the Logpush job.
    for (const prefix of REPAIR_PATH_PREFIXES.slice(FILES_BANDWIDTH_READ_PREFIXES.length))
      expect(isLogpushCountedPath(`${prefix}orgs/o/apps/a/x.zip`)).toBe(false)
  })

  it('refuses app IDs that could break out of the query or widen the LIKE', () => {
    for (const appId of ['com.a"} x', 'com.%', 'com a', ''])
      expect(isQueryableAppId(appId)).toBe(false)
    expect(isQueryableAppId('com.my_app-1.App')).toBe(true)
    expect(() => buildAppDaysQuery(ZONE, [ownedAppKey(ORG, 'com.%')], { from: 'a', to: 'b' })).toThrow('Unsafe app id')
  })

  it('matches an app ID with `_` exactly, never the app that differs only there', () => {
    expect(escapeLike('com.example.a_b')).toBe('com.example.a\\_b')
    expect(escapeLike('50%\\x')).toBe('50\\%\\\\x')
    const [pattern] = appPathPatterns(ORG, 'com.example.a_b')
    expect(pattern).toBe(`/files/read/attachments/orgs/${ORG}/apps/com.example.a\\_b/%`)
    const like = sqlLike
    expect(like(`/files/read/attachments/orgs/${ORG}/apps/com.example.a_b/x.zip`, pattern!)).toBe(true)
    expect(like(`/files/read/attachments/orgs/${ORG}/apps/com.example.aXb/x.zip`, pattern!)).toBe(false)
    // In the query the backslash survives GraphQL string escaping.
    const query = buildAppDaysQuery(ZONE, [ownedAppKey(ORG, 'com.example.a_b'), ownedAppKey(ORG, 'com.example.aXb')], { from: 'a', to: 'b' })
    expect(query).toContain(`clientRequestPath_like: "/files/read/attachments/orgs/${ORG}/apps/com.example.a\\\\_b/%"`)
    expect(query).toContain(`clientRequestPath_like: "/files/read/attachments/orgs/${ORG}/apps/com.example.aXb/%"`)
  })

  it('splits the window under the 32-day query limit', () => {
    expect(queryWindows('2026-09-01', '2026-11-29')).toEqual([
      { from: '2026-09-01T00:00:00.000Z', to: '2026-10-03T00:00:00.000Z' },
      { from: '2026-10-03T00:00:00.000Z', to: '2026-11-04T00:00:00.000Z' },
      { from: '2026-11-04T00:00:00.000Z', to: '2026-11-29T00:00:00.000Z' },
    ])
    expect(queryWindows('2026-11-29', '2026-11-29')).toEqual([])
  })

  it('clips each zone to its own retention and query length', () => {
    const now = Date.parse('2026-11-29T02:30:00Z')
    // capgo.app: 90 days, 32 per query.
    expect(zoneRange('2026-09-01', '2026-11-29', { maxDuration: 2_764_800, notOlderThan: 7_776_000 }, now)).toEqual({ from: '2026-09-01', to: '2026-11-29', windowDays: 32 })
    // usecapgo.com: 31 days, 30 per query.
    expect(zoneRange('2026-09-01', '2026-11-29', { maxDuration: 2_592_000, notOlderThan: 2_678_400 }, now)).toEqual({ from: '2026-10-30', to: '2026-11-29', windowDays: 30 })
    expect(parseZoneSettingsResponse({ data: { viewer: { zones: [{ settings: { httpRequestsAdaptiveGroups: { maxDuration: 1, notOlderThan: 2 } } } as any] } }, errors: null })).toEqual({ maxDuration: 1, notOlderThan: 2 })
    expect(() => parseZoneSettingsResponse({ data: { viewer: { zones: [{}] } }, errors: null })).toThrow('settings')
    expect(buildZoneSettingsQuery(ZONE)).toContain('httpRequestsAdaptiveGroups { maxDuration notOlderThan }')
  })

  it('never repairs the cutover day or later', () => {
    expect(repairEnd('2026-11-29', null)).toBe('2026-11-29')
    expect(repairEnd('2026-12-20', '2026-12-01T06:00:00Z')).toBe('2026-12-01')
    expect(repairEnd('2026-11-29', '2027-01-01T00:00:00Z')).toBe('2026-11-29')
    expect(() => repairEnd('2026-11-29', 'soon')).toThrow('Invalid')
    // Unix seconds, like FILES_BANDWIDTH_LOGPUSH_FROM on the workers.
    expect(repairEnd('2026-12-20', String(Date.UTC(2026, 11, 1, 6) / 1000))).toBe('2026-12-01')
    // A local time would shift with the machine: refused like the workers do.
    expect(() => repairEnd('2026-12-20', '2026-12-01T06:00:00')).toThrow('Invalid')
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
  const reads = new Map([[ownedAppKey(ORG, 'com.a.app'), new Map([['2026-11-01', { count: 10, edgeBytes: 1_015_000 }], ['2026-11-02', { count: 1, edgeBytes: 2_500 }]])]])

  it('adds only what is missing, never lowers a day', () => {
    const rows = buildRepairRows(reads, new Map([['com.a.app|2026-11-01', 10_000], ['com.a.app|2026-11-02', 5_000]]), new Map())
    expect(rows).toEqual([
      { app_id: 'com.a.app', owner_org: ORG, date: '2026-11-01', requests: 10, edge_bytes: 1_015_000, reconstructed: 1_000_000, recorded: 10_000, floor: 0, missing: 990_000 },
      { app_id: 'com.a.app', owner_org: ORG, date: '2026-11-02', requests: 1, edge_bytes: 2_500, reconstructed: 1_000, recorded: 5_000, floor: 0, missing: 0 },
    ])
  })

  it('is idempotent and converges: after an apply nothing is missing, even with a lower reconstruction', () => {
    const first = buildRepairRows(reads, new Map([['com.a.app|2026-11-01', 10_000]]), new Map())
    const applied = first[0]!
    // After apply: repaired_bandwidth = reconstructed; dashboards show GREATEST(daily_bandwidth, it).
    const floor = new Map([[`${ORG}/com.a.app|2026-11-01`, applied.reconstructed]])
    const second = buildRepairRows(reads, new Map([['com.a.app|2026-11-01', applied.reconstructed]]), floor)
    expect(second[0]).toMatchObject({ recorded: 1_000_000, floor: 1_000_000, missing: 0 })
    // A refresh that rewrote the day from a lower Analytics Engine total still reads at the floor.
    expect(buildRepairRows(reads, new Map([['com.a.app|2026-11-01', 12_000]]), floor)[0]).toMatchObject({ recorded: 1_000_000, missing: 0 })
    // A lower reconstruction (bigger header allowance) adds nothing and never lowers the floor.
    expect(buildRepairRows(reads, new Map([['com.a.app|2026-11-01', 1_000_000]]), floor, 5_000)[0]).toMatchObject({ reconstructed: 965_000, missing: 0 })
  })

  it('stores the floor of a day it does not raise, and counts it in the write set', () => {
    // recorded 1,200,000 > reconstructed 1,000,000 > floor 900,000: nothing missing, the floor still rises.
    const rows = buildRepairRows(reads, new Map([['com.a.app|2026-11-01', 1_200_000]]), new Map([[`${ORG}/com.a.app|2026-11-01`, 900_000]]))
    expect(rows[0]).toMatchObject({ reconstructed: 1_000_000, floor: 900_000, missing: 0 })
    expect(rowsToWrite(rows).map(row => row.date)).toEqual(['2026-11-01', '2026-11-02'])
    const summary = summarize(rows, new Map())
    expect(summary).toMatchObject({ rowsToRaise: 1, floorOnlyRows: 1, rowsToWrite: 2, missing: 1000 })
    expect(summary.confirmation).toMatch(/^apply-2-[0-9a-f]{12}$/)
    // After that apply the floor equals the reconstruction: nothing left to write.
    const after = buildRepairRows(reads, new Map([['com.a.app|2026-11-01', 1_200_000], ['com.a.app|2026-11-02', 1_000]]), new Map([[`${ORG}/com.a.app|2026-11-01`, 1_000_000], [`${ORG}/com.a.app|2026-11-02`, 1_000]]))
    expect(rowsToWrite(after)).toEqual([])
  })

  it('counts the unverifiable device_id cases on every run (totals only)', () => {
    const query = buildResidualsQuery(ZONE, { from: 'a', to: 'b' })
    for (const name of ['whitespace', 'over128', 'laterEmpty'])
      expect(query).toContain(`${name}: httpRequestsAdaptiveGroups(limit: 1`)
    // The billable routes and methods, without the device_id predicate the cases fall outside of.
    expect(query).toContain('clientRequestHTTPMethodName: "GET"')
    expect(query).not.toContain('clientRequestQuery_notlike')
    const totals = parseResidualsResponse({ data: { viewer: { zones: [{ whitespace: [group('x', 2, 10)], over128: [], laterEmpty: [group('x', 1, 5)] }] } }, errors: null })
    parseResidualsResponse({ data: { viewer: { zones: [{ whitespace: [group('x', 1, 1)], over128: [], laterEmpty: [] }] } }, errors: null }, totals)
    expect(totals).toEqual({ whitespace: { count: 3, edgeBytes: 11 }, over128: { count: 0, edgeBytes: 0 }, laterEmpty: { count: 1, edgeBytes: 5 } })
  })

  it('derives the whitespace residuals from the replay trim rule', () => {
    // Exactly the characters String.prototype.trim removes (what deviceIdOfRequestUri applies).
    const trimmed: string[] = []
    for (let code = 0; code <= 0xFFFF; code++) {
      const char = String.fromCharCode(code)
      if (char.trim() === '')
        trimmed.push(char)
    }
    expect([...TRIM_WHITESPACE].sort()).toEqual(trimmed.sort())
    const forms = whitespaceQueryForms()
    for (const form of ['+', '%20', '%09', '%0A', '%0a', '%0D', '%0B', '%0C', '%C2%A0', '%c2%a0', '%E2%80%A8', '\n'])
      expect(forms).toContain(form)
    // The zone LIKE is case-sensitive: every hex case mix is generated (`%c2%A0`, `%C2%a0`, ...).
    for (const form of ['%c2%A0', '%C2%a0', '%e2%80%a8', '%E2%80%a8', '%eF%Bb%bF'])
      expect(forms).toContain(form)
    expect(hexCaseVariants('%EF%BB%BF')).toHaveLength(64)
    expect(new Set(hexCaseVariants('%EF%BB%BF').map(form => form.toUpperCase()))).toEqual(new Set(['%EF%BB%BF']))
    expect(hexCaseVariants('%20')).toEqual(['%20'])
    // Each form decodes back to a value the replay trims to empty.
    for (const form of forms.filter(value => value.startsWith('%') || value === '+'))
      expect(new URLSearchParams(`device_id=${form}`).get('device_id')!.trim()).toBe('')
    // In the query, `%` of an encoding is a literal, not a LIKE wildcard.
    expect(buildResidualsQuery(ZONE, { from: 'a', to: 'b' })).toContain('device\\\\_id=\\\\%0A%')
  })

  it('binds the confirmation to the exact write set, not only its totals', () => {
    const twoApps = new Map([
      [ownedAppKey(ORG, 'com.a.app'), new Map([['2026-11-01', { count: 0, edgeBytes: 600 }]])],
      [ownedAppKey(ORG, 'com.b.app'), new Map([['2026-11-01', { count: 0, edgeBytes: 400 }]])],
    ])
    const token = applyConfirmation(buildRepairRows(twoApps, new Map(), new Map()))
    // Same row count and byte total, another allocation between the apps: refused.
    const swapped = new Map([
      [ownedAppKey(ORG, 'com.a.app'), new Map([['2026-11-01', { count: 0, edgeBytes: 400 }]])],
      [ownedAppKey(ORG, 'com.b.app'), new Map([['2026-11-01', { count: 0, edgeBytes: 600 }]])],
    ])
    expect(applyConfirmation(buildRepairRows(swapped, new Map(), new Map()))).not.toBe(token)
    // Another day for the same bytes: refused too.
    const moved = new Map([
      [ownedAppKey(ORG, 'com.a.app'), new Map([['2026-11-02', { count: 0, edgeBytes: 600 }]])],
      [ownedAppKey(ORG, 'com.b.app'), new Map([['2026-11-01', { count: 0, edgeBytes: 400 }]])],
    ])
    expect(applyConfirmation(buildRepairRows(moved, new Map(), new Map()))).not.toBe(token)
    // Order of the report rows does not matter.
    expect(applyConfirmation(buildRepairRows(twoApps, new Map(), new Map()).reverse())).toBe(token)
    expect(token).toMatch(/^apply-2-[0-9a-f]{12}$/)
  })

  it('summarizes without app IDs and derives the apply confirmation from the report', () => {
    const rows = buildRepairRows(reads, new Map([['com.a.app|2026-11-01', 10_000]]), new Map())
    const summary = summarize(rows, new Map([['2026-11-01', { count: 12, edgeBytes: 1_200_000 }], ['2026-11-02', { count: 1, edgeBytes: 2_500 }]]))
    expect(summary).toMatchObject({ days: 2, apps: 1, appsToRaise: 1, rowsToRaise: 2, missing: 990_000 + 1_000, recorded: 10_000, topMissing: [991_000] })
    expect(summary.confirmation).toBe(applyConfirmation(rows))
    expect(summary.unattributed).toBe(1_200_000 - 12 * DEFAULT_HEADER_BYTES + 1_000 - 1_001_000)
    expect(JSON.stringify(summary)).not.toContain('com.a.app')
    expect(toCsv(rows).split('\n')[0]).toBe('owner_org,app_id,date,requests,edge_bytes,reconstructed,recorded,floor,missing')
  })
})

describe('cron_stat_app daily_bandwidth upsert (billing)', () => {
  it('writes exactly what Analytics Engine counted: no repair, no lock', async () => {
    const query = vi.fn()
    await upsertDailyBandwidth({ query } as any, [{ app_id: 'com.a.app', date: '2026-11-01', bandwidth: 10 }])
    expect(query).toHaveBeenCalledWith(DAILY_BANDWIDTH_UPSERT_SQL, [JSON.stringify([{ app_id: 'com.a.app', date: '2026-11-01', bandwidth: 10 }])])
    expect(DAILY_BANDWIDTH_UPSERT_SQL).not.toContain('daily_bandwidth_adjustment')
    expect(DAILY_BANDWIDTH_UPSERT_SQL).not.toMatch(/advisory|GREATEST/i)
    expect(DAILY_BANDWIDTH_UPSERT_SQL).toContain('ON CONFLICT ("app_id", "date") DO UPDATE SET "bandwidth" = EXCLUDED."bandwidth"')
    await upsertDailyBandwidth({ query } as any, [])
    expect(query).toHaveBeenCalledOnce()
  })

  it('reads the repair on the display path only', () => {
    const migration = readFileSync(new URL('../supabase/migrations/20261129191006_daily_bandwidth_adjustment.sql', import.meta.url), 'utf8')
    // The migration redefines the app metrics behind the charts and the deleted-app purge, nothing on the billing side.
    expect([...migration.matchAll(/CREATE OR REPLACE FUNCTION (public\.[a-z_]+)/g)].map(match => match[1])).toEqual(['public.seed_get_app_metrics_caches', 'public.delete_old_deleted_apps'])
    // Retention: purged with the daily_bandwidth rows it repairs.
    const purge = migration.slice(migration.indexOf('CREATE OR REPLACE FUNCTION public.delete_old_deleted_apps'))
    expect(purge).toContain('DELETE FROM public.daily_bandwidth db')
    expect(purge).toContain('DELETE FROM public.daily_bandwidth_adjustment dba')
    expect(migration).toContain('GREATEST(COALESCE(cb.bandwidth, 0), COALESCE(rb.repaired_bandwidth, 0))')
    // Owner-scoped: a recreated app_id never shows a former owner's repair.
    expect(migration).toContain('PRIMARY KEY (app_id, owner_org, date)')
    expect(migration).toContain('WHERE dba.owner_org = p_org_id')
    expect(migration).not.toMatch(/advisory/i)
    expect(migration).not.toMatch(/INSERT INTO public\.daily_bandwidth\b(?!_)/)
    // Billing readers stay on daily_bandwidth alone: none of them may read the repair.
    const billing = readFileSync(new URL('../supabase/migrations/20261117152120_storage_gb_hours_billing.sql', import.meta.url), 'utf8')
    for (const name of ['calculate_org_metrics_cache_entry', 'get_total_metrics']) {
      const start = billing.indexOf(`CREATE OR REPLACE FUNCTION public.${name}`)
      expect(start).toBeGreaterThan(0)
      expect(billing.slice(start, billing.indexOf('$$;', start))).not.toContain('daily_bandwidth_adjustment')
    }
  })
})

describe('cron_stat_app bandwidth lookback', () => {
  it('re-reads the whole days before the cycle, never the cycle itself', () => {
    expect(BANDWIDTH_LOOKBACK_DAYS).toBe(3)
    // A cycle anchored mid-day: its first day stays with the cycle read.
    const range = bandwidthLookbackRange('2026-12-01T14:30:00+00:00')!
    expect(range).toEqual({ start: '2026-11-28T00:00:00.000Z', end: '2026-12-01T00:00:00.000Z', endDay: '2026-12-01' })
    expect(bandwidthLookbackRange('not a date')).toBeNull()
  })

  it('keeps only lookback days, so one upsert never writes a day twice', () => {
    const range = bandwidthLookbackRange('2026-12-01T00:00:00Z')!
    const rows = [
      { app_id: 'a', date: '2026-11-28', bandwidth: 1 },
      { app_id: 'a', date: '2026-11-30', bandwidth: 2 },
      { app_id: 'a', date: '2026-12-01', bandwidth: 3 },
    ]
    expect(lookbackRows(rows, range)).toEqual(rows.slice(0, 2))
  })

  it('upserts lookback rows idempotently by (app_id, date), with the cycle rows', async () => {
    const query = vi.fn()
    const rows = [{ app_id: 'a', date: '2026-11-30', bandwidth: 5 }, { app_id: 'a', date: '2026-12-01', bandwidth: 7 }]
    await upsertDailyBandwidth({ query } as any, rows)
    await upsertDailyBandwidth({ query } as any, rows)
    expect(query.mock.calls[0]).toEqual(query.mock.calls[1])
    expect(DAILY_BANDWIDTH_UPSERT_SQL).toContain('ON CONFLICT ("app_id", "date") DO UPDATE SET "bandwidth" = EXCLUDED."bandwidth"')
  })
})

describe('repair-files-bandwidth-history attribution', () => {
  it('counts each org\'s paths for that org only, after a delete and recreation of the app_id', () => {
    const orgA = '11111111-1111-4111-8111-111111111111'
    const orgB = '22222222-2222-4222-8222-222222222222'
    const prefix = '/files/read/attachments/'
    const pathA = `${prefix}orgs/${orgA}/apps/com.example.reused/delta/abc_main.js`
    const pathB = `${prefix}orgs/${orgB}/apps/com.example.reused/delta/abc_main.js`
    const [patternA] = appPathPatterns(orgA, 'com.example.reused')
    const [patternB] = appPathPatterns(orgB, 'com.example.reused')
    expect([sqlLike(pathA, patternA!), sqlLike(pathB, patternA!)]).toEqual([true, false])
    expect([sqlLike(pathA, patternB!), sqlLike(pathB, patternB!)]).toEqual([false, true])
    // The two pairs are queried and repaired apart: each row carries its own org.
    const reads = parseAppDaysResponse(appDaysResponse([[group('2026-11-01', 0, 700)], [group('2026-11-01', 0, 300)]]), [ownedAppKey(orgA, 'com.example.reused'), ownedAppKey(orgB, 'com.example.reused')])
    const rows = buildRepairRows(reads, new Map([['com.example.reused|2026-11-01', 50]]), new Map())
    expect(rows.map(row => [row.owner_org, row.app_id, row.reconstructed])).toEqual([[orgA, 'com.example.reused', 700], [orgB, 'com.example.reused', 300]])
    expect(buildAppDaysQuery(ZONE, [ownedAppKey(orgA, 'com.example.reused')], { from: 'a', to: 'b' })).toContain(`orgs/${orgA}/apps/com.example.reused/%`)
    expect(() => buildAppDaysQuery(ZONE, [ownedAppKey('not-a-uuid', 'com.example.reused')], { from: 'a', to: 'b' })).toThrow('Unsafe app id')
  })

  it('never attributes a nested file name to another app (parseAppScopedAttachmentPath decides)', () => {
    const prefix = '/files/read/attachments/'
    const paths = [
      `${prefix}orgs/${ORG}/apps/com.example.first/delta/abc_assets/apps/com.example.second/main.js`,
      `${prefix}orgs/${ORG}/apps/com.example.first/assets/apps/com.example.second/main.js`,
      `${prefix}orgs/${ORG}/apps/com.example.second/delta/abc_main.js`,
      `${prefix}orgs/${ORG}/apps/com.example.second/1.0.0.zip`,
      `${prefix}orgs/not-a-uuid/apps/com.example.second/1.0.0.zip`,
    ]
    for (const appId of ['com.example.first', 'com.example.second']) {
      const [pattern] = appPathPatterns(ORG, appId)
      for (const path of paths) {
        const scope = parseAppScopedAttachmentPath(path.slice(prefix.length))
        // The LIKE match agrees with the replay's parser: same org, same app.
        const matches = scope?.kind === 'scoped' && scope.owner_org === ORG && scope.app_id === appId
        expect(sqlLike(path, pattern!), `${appId} vs ${path}`).toBe(matches)
      }
    }
    // The nested case of the finding, spelled out.
    expect(sqlLike(paths[1]!, appPathPatterns(ORG, 'com.example.second')[0]!)).toBe(false)
    expect(sqlLike(paths[1]!, appPathPatterns(ORG, 'com.example.first')[0]!)).toBe(true)
  })
})
