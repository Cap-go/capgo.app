import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { Client } from '../backend/functions/_backend/plugin_runtime/utils/pg_driver.ts'
import {
  getBundleInstallTimings,
  getBundleInstallTimingsFiltered,
  getUpdateDeliveryStatsByApp,
  getUpdateDeliveryStatsByOrg,
} from '../backend/functions/_backend/private/queries.generated.ts'
import { POSTGRES_URL } from './test-utils.ts'

const runId = randomUUID().slice(0, 8)
const orgId = randomUUID()
const otherOrgId = randomUUID()
const app1 = `com.timing.stats.app1.${runId}`
const app2 = `com.timing.stats.app2.${runId}`
const appOther = `com.timing.stats.other.${runId}`

const startAt = '2026-07-02T00:00:00.000Z'
const endExclusive = '2026-07-04T00:00:00.000Z'

const installStartActions = ['download_0', 'download_zip_start', 'download_manifest_start'] as const
const installTimingActions = ['set', ...installStartActions] as const

const deliveryEndActions = ['download_complete', 'download_zip_complete'] as const
const deliveryStartActions = ['download_0', 'download_zip_start', 'download_manifest_start'] as const
const deliveryTimingActions = [...deliveryEndActions, ...deliveryStartActions] as const

function percentileCont(values: number[], q: number): number | null {
  if (!values.length)
    return null
  const sorted = [...values].sort((a, b) => a - b)
  if (sorted.length === 1)
    return sorted[0]!
  const idx = (sorted.length - 1) * q
  const lo = Math.floor(idx)
  const hi = Math.ceil(idx)
  if (lo === hi)
    return sorted[lo]!
  const w = idx - lo
  return sorted[lo]! * (1 - w) + sorted[hi]! * w
}

function compileNamedSql(sql: string, params: Record<string, unknown>): { text: string, values: unknown[] } {
  const indexByName = new Map<string, number>()
  const values: unknown[] = []
  const text = sql.replace(/(?<!:):([a-zA-Z_][a-zA-Z0-9_]*)/g, (_match, name: string) => {
    if (!(name in params))
      throw new Error(`Missing param :${name}`)
    let idx = indexByName.get(name)
    if (idx === undefined) {
      values.push(params[name])
      idx = values.length
      indexByName.set(name, idx)
    }
    return `$${idx}`
  })
  return { text, values }
}

describe('timing stats SQL window-function queries', () => {
  let client: Client

  beforeAll(async () => {
    client = new Client({ connectionString: POSTGRES_URL })
    await client.connect()

    const userRes = await client.query<{ id: string }>(`SELECT id FROM public.users LIMIT 1`)
    const ownerUserId = userRes.rows[0]?.id
    if (!ownerUserId)
      throw new Error('Expected at least one seeded user in public.users')

    await client.query(
      `INSERT INTO public.orgs (id, created_by, name, management_email)
       VALUES ($1, $3, $4, 'timing-org1@example.com'), ($2, $3, $5, 'timing-org2@example.com')`,
      [orgId, otherOrgId, ownerUserId, `Timing Stats Org 1 ${runId}`, `Timing Stats Org 2 ${runId}`],
    )
    await client.query(
      `INSERT INTO public.apps (app_id, name, icon_url, owner_org)
       VALUES ($1, 'Timing App 1', 'https://example.com/1.png', $3),
              ($2, 'Timing App 2', 'https://example.com/2.png', $3),
              ($4, 'Timing Other App', 'https://example.com/3.png', $5)`,
      [app1, app2, orgId, appOther, otherOrgId],
    )

    const seedRows: Array<[string, string, string, string, string, Record<string, unknown> | null]> = [
      // Normal start -> end
      [app1, 'dev-normal', '1.0.0', 'download_0', '2026-07-02T10:00:00.000Z', null],
      [app1, 'dev-normal', '1.0.0', 'download_complete', '2026-07-02T10:00:01.250Z', null], // 1250ms
      [app1, 'dev-normal', '1.0.0', 'set', '2026-07-02T10:00:03.500Z', null], // 3500ms

      // Simultaneous timestamps (start == end -> 0ms)
      [app1, 'dev-same-ts', '1.0.0', 'download_zip_start', '2026-07-02T11:00:00.000Z', null],
      [app1, 'dev-same-ts', '1.0.0', 'set', '2026-07-02T11:00:00.000Z', null], // 0ms
      [app1, 'dev-same-ts', '1.0.0', 'download_zip_complete', '2026-07-02T11:00:00.000Z', null], // 0ms

      // Multiple starts and ends at exact same timestamp -> both ends pair at 0ms
      [app1, 'dev-multi-same-ts', '1.0.0', 'download_0', '2026-07-02T11:30:00.000Z', null],
      [app1, 'dev-multi-same-ts', '1.0.0', 'download_manifest_start', '2026-07-02T11:30:00.000Z', null],
      [app1, 'dev-multi-same-ts', '1.0.0', 'set', '2026-07-02T11:30:00.000Z', null], // 0ms
      [app1, 'dev-multi-same-ts', '1.0.0', 'set', '2026-07-02T11:30:00.000Z', null], // 0ms

      // Exact 2-hour boundary: strict `>` excludes it
      [app1, 'dev-exact-2h', '1.0.0', 'download_0', '2026-07-02T10:00:00.000Z', null],
      [app1, 'dev-exact-2h', '1.0.0', 'set', '2026-07-02T12:00:00.000Z', null],
      [app1, 'dev-exact-2h', '1.0.0', 'download_complete', '2026-07-02T12:00:00.000Z', null],

      // 1ms inside 2-hour boundary -> 7,199,999ms included
      [app1, 'dev-under-2h', '1.0.0', 'download_0', '2026-07-02T10:00:00.001Z', null],
      [app1, 'dev-under-2h', '1.0.0', 'set', '2026-07-02T12:00:00.000Z', null], // 7199999ms
      [app1, 'dev-under-2h', '1.0.0', 'download_complete', '2026-07-02T12:00:00.000Z', null], // 7199999ms

      // Stale start (> 2h ago) -> excluded
      [app1, 'dev-stale', '1.0.0', 'download_0', '2026-07-02T09:00:00.000Z', null],
      [app1, 'dev-stale', '1.0.0', 'set', '2026-07-02T12:00:00.000Z', null],

      // Multiple starts per device -> always pairs with latest start <= end
      [app1, 'dev-multi-start', '1.0.0', 'download_0', '2026-07-02T13:00:00.000Z', null],
      [app1, 'dev-multi-start', '1.0.0', 'download_zip_start', '2026-07-02T13:00:10.000Z', null],
      [app1, 'dev-multi-start', '1.0.0', 'set', '2026-07-02T13:00:12.000Z', null], // 2000ms
      [app1, 'dev-multi-start', '1.0.0', 'download_manifest_start', '2026-07-02T13:05:00.000Z', null],
      [app1, 'dev-multi-start', '1.0.0', 'set', '2026-07-02T13:05:04.000Z', null], // 4000ms

      // Start in 2-hour lookback before startAt, end inside period
      [app1, 'dev-lookback', '2.0.0', 'download_0', '2026-07-01T23:55:00.000Z', null],
      [app1, 'dev-lookback', '2.0.0', 'set', '2026-07-02T00:05:00.000Z', null], // 600000ms
      [app1, 'dev-lookback', '2.0.0', 'download_complete', '2026-07-02T00:01:00.000Z', null], // 360000ms

      // End before startAt -> excluded
      [app1, 'dev-before-start', '2.0.0', 'download_0', '2026-07-01T23:00:00.000Z', null],
      [app1, 'dev-before-start', '2.0.0', 'set', '2026-07-01T23:30:00.000Z', null],
      [app1, 'dev-before-start', '2.0.0', 'download_complete', '2026-07-01T23:30:00.000Z', null],

      // End at exact endExclusive -> excluded
      [app1, 'dev-at-end', '2.0.0', 'download_0', '2026-07-03T23:59:50.000Z', null],
      [app1, 'dev-at-end', '2.0.0', 'set', '2026-07-04T00:00:00.000Z', null],

      // Metadata overrides & bounds
      [app1, 'dev-meta-1', '2.0.0', 'set', '2026-07-02T14:00:00.000Z', { duration_ms: '1234.5' }], // 1234.5ms
      [app1, 'dev-meta-2', '2.0.0', 'set', '2026-07-02T14:01:00.000Z', { duration: '0' }], // 0ms
      [app1, 'dev-meta-3', '2.0.0', 'download_complete', '2026-07-02T14:02:00.000Z', { duration_ms: '7200000' }], // 7200000ms
      // Invalid metadata > 7200000 overrides paired start and is excluded
      [app1, 'dev-meta-over', '2.0.0', 'download_0', '2026-07-02T14:03:00.000Z', null],
      [app1, 'dev-meta-over', '2.0.0', 'set', '2026-07-02T14:03:05.000Z', { duration_ms: '7200001' }],
      // Non-numeric / >15-char metadata falls back to paired start
      [app1, 'dev-meta-bad', '2.0.0', 'download_0', '2026-07-02T14:04:00.000Z', null],
      [app1, 'dev-meta-bad', '2.0.0', 'set', '2026-07-02T14:04:02.000Z', { duration_ms: 'bad' }], // 2000ms
      [app1, 'dev-meta-long', '2.0.0', 'download_0', '2026-07-02T14:05:00.000Z', null],
      [app1, 'dev-meta-long', '2.0.0', 'set', '2026-07-02T14:05:03.000Z', { duration_ms: '1234567890123456' }], // 3000ms

      // Missing start & no metadata -> excluded
      [app1, 'dev-no-start', '3.0.0', 'set', '2026-07-02T15:00:00.000Z', null],
      [app1, 'dev-no-start', '3.0.0', 'download_complete', '2026-07-02T15:00:00.000Z', null],

      // Empty version_name normalizes to 'unknown' and pairs across '' and 'unknown'
      [app1, 'dev-empty-ver', '', 'download_0', '2026-07-02T16:00:00.000Z', null],
      [app1, 'dev-empty-ver', '', 'set', '2026-07-02T16:00:02.500Z', null], // 2500ms
      [app1, 'dev-empty-ver', 'unknown', 'download_complete', '2026-07-02T16:00:04.000Z', null], // 4000ms

      // Different versions on same device must not cross-pair
      [app1, 'dev-cross-ver', '1.0.0', 'download_0', '2026-07-02T17:00:00.000Z', null],
      [app1, 'dev-cross-ver', '2.0.0', 'set', '2026-07-02T17:00:01.000Z', null],

      // Same device_id across two apps in same org must not cross-pair
      [app1, 'dev-shared', '1.0.0', 'download_0', '2026-07-03T08:00:00.000Z', null],
      [app2, 'dev-shared', '1.0.0', 'download_complete', '2026-07-03T08:00:01.000Z', null],
      // Second app, second UTC day
      [app2, 'dev-app2', '1.0.0', 'download_0', '2026-07-03T09:00:00.000Z', null],
      [app2, 'dev-app2', '1.0.0', 'download_complete', '2026-07-03T09:00:02.000Z', null], // 2000ms

      // Other org app -> excluded from org1 query
      [appOther, 'dev-other', '1.0.0', 'download_0', '2026-07-02T10:00:00.000Z', null],
      [appOther, 'dev-other', '1.0.0', 'download_complete', '2026-07-02T10:00:01.000Z', null],
    ]

    for (const [appId, deviceId, versionName, action, createdAt, metadata] of seedRows) {
      await client.query(
        `INSERT INTO public.stats (app_id, device_id, version_name, action, created_at, metadata)
         VALUES ($1, $2, $3, $4::public.stats_action, $5::timestamptz, $6::jsonb)`,
        [appId, deviceId, versionName, action, createdAt, metadata ? JSON.stringify(metadata) : null],
      )
    }
  })

  afterAll(async () => {
    try {
      await client.query(`DELETE FROM public.stats WHERE app_id = ANY($1::text[])`, [[app1, app2, appOther]])
      await client.query(`DELETE FROM public.apps WHERE app_id = ANY($1::text[])`, [[app1, app2, appOther]])
      await client.query(`DELETE FROM public.orgs WHERE id = ANY($1::uuid[])`, [[orgId, otherOrgId]])
    }
    finally {
      await client.end()
    }
  })

  it('computes exact bundle install timings across all pairing and boundary edge cases', async () => {
    const rows = await getBundleInstallTimings.run(client, {
      appId: app1,
      startAt,
      endExclusive,
      timingActions: [...installTimingActions],
      startActions: [...installStartActions],
    })

    const byVersion = new Map(rows.map(row => [row.version_name, row]))
    expect([...byVersion.keys()].sort()).toEqual(['1.0.0', '2.0.0', 'unknown'])

    const v1Durations = [0, 0, 0, 2000, 3500, 4000, 7_199_999]
    expect(byVersion.get('1.0.0')).toEqual({
      version_name: '1.0.0',
      samples: v1Durations.length,
      p50_ms: expect.closeTo(percentileCont(v1Durations, 0.5)!, 6),
      p70_ms: expect.closeTo(percentileCont(v1Durations, 0.7)!, 6),
      p90_ms: expect.closeTo(percentileCont(v1Durations, 0.9)!, 6),
      p95_ms: expect.closeTo(percentileCont(v1Durations, 0.95)!, 6),
    })

    const v2Durations = [0, 1234.5, 2000, 3000, 600_000]
    expect(byVersion.get('2.0.0')).toEqual({
      version_name: '2.0.0',
      samples: v2Durations.length,
      p50_ms: expect.closeTo(percentileCont(v2Durations, 0.5)!, 6),
      p70_ms: expect.closeTo(percentileCont(v2Durations, 0.7)!, 6),
      p90_ms: expect.closeTo(percentileCont(v2Durations, 0.9)!, 6),
      p95_ms: expect.closeTo(percentileCont(v2Durations, 0.95)!, 6),
    })

    expect(byVersion.get('unknown')).toEqual({
      version_name: 'unknown',
      samples: 1,
      p50_ms: 2500,
      p70_ms: 2500,
      p90_ms: 2500,
      p95_ms: 2500,
    })

    // Empty result set returns no rows
    const empty = await getBundleInstallTimings.run(client, {
      appId: `com.missing.${runId}`,
      startAt,
      endExclusive,
      timingActions: [...installTimingActions],
      startActions: [...installStartActions],
    })
    expect(empty).toEqual([])
  })

  it('filters bundle install timings by version_name including normalized unknown', async () => {
    const rows = await getBundleInstallTimingsFiltered.run(client, {
      appId: app1,
      startAt,
      endExclusive,
      timingActions: [...installTimingActions],
      startActions: [...installStartActions],
      versionNames: ['2.0.0', 'unknown'],
    })

    const byVersion = new Map(rows.map(row => [row.version_name, row]))
    expect([...byVersion.keys()].sort()).toEqual(['2.0.0', 'unknown'])
    expect(byVersion.get('2.0.0')?.samples).toBe(5)
    expect(byVersion.get('unknown')?.samples).toBe(1)
  })

  it('computes exact update delivery stats by app and by org without cross-app pairing', async () => {
    const appResult = await getUpdateDeliveryStatsByApp.run(client, {
      appId: app1,
      startAt,
      endExclusive,
      timingActions: [...deliveryTimingActions],
      endActions: [...deliveryEndActions],
      startActions: [...deliveryStartActions],
    })

    const appDay1Durations = [0, 1250, 4000, 360_000, 7_199_999, 7_200_000]
    expect(appResult.daily).toEqual([
      {
        day: '2026-07-02',
        samples: appDay1Durations.length,
        p50_ms: expect.closeTo(percentileCont(appDay1Durations, 0.5)!, 6),
        p75_ms: expect.closeTo(percentileCont(appDay1Durations, 0.75)!, 6),
        p95_ms: expect.closeTo(percentileCont(appDay1Durations, 0.95)!, 6),
        p99_ms: expect.closeTo(percentileCont(appDay1Durations, 0.99)!, 6),
      },
    ])
    expect(appResult.overview).toEqual({
      samples: appDay1Durations.length,
      devices: 6,
      p50_ms: expect.closeTo(percentileCont(appDay1Durations, 0.5)!, 6),
      p75_ms: expect.closeTo(percentileCont(appDay1Durations, 0.75)!, 6),
      p95_ms: expect.closeTo(percentileCont(appDay1Durations, 0.95)!, 6),
      p99_ms: expect.closeTo(percentileCont(appDay1Durations, 0.99)!, 6),
    })

    const orgResult = await getUpdateDeliveryStatsByOrg.run(client, {
      orgId,
      startAt,
      endExclusive,
      timingActions: [...deliveryTimingActions],
      endActions: [...deliveryEndActions],
      startActions: [...deliveryStartActions],
    })

    const orgAllDurations = [...appDay1Durations, 2000]
    expect(orgResult.daily).toEqual([
      {
        day: '2026-07-02',
        samples: appDay1Durations.length,
        p50_ms: expect.closeTo(percentileCont(appDay1Durations, 0.5)!, 6),
        p75_ms: expect.closeTo(percentileCont(appDay1Durations, 0.75)!, 6),
        p95_ms: expect.closeTo(percentileCont(appDay1Durations, 0.95)!, 6),
        p99_ms: expect.closeTo(percentileCont(appDay1Durations, 0.99)!, 6),
      },
      {
        day: '2026-07-03',
        samples: 1,
        p50_ms: 2000,
        p75_ms: 2000,
        p95_ms: 2000,
        p99_ms: 2000,
      },
    ])
    expect(orgResult.overview).toEqual({
      samples: orgAllDurations.length,
      devices: 7,
      p50_ms: expect.closeTo(percentileCont(orgAllDurations, 0.5)!, 6),
      p75_ms: expect.closeTo(percentileCont(orgAllDurations, 0.75)!, 6),
      p95_ms: expect.closeTo(percentileCont(orgAllDurations, 0.95)!, 6),
      p99_ms: expect.closeTo(percentileCont(orgAllDurations, 0.99)!, 6),
    })

    // Empty org returns default zeroed overview and empty daily array
    const emptyOrg = await getUpdateDeliveryStatsByOrg.run(client, {
      orgId: randomUUID(),
      startAt,
      endExclusive,
      timingActions: [...deliveryTimingActions],
      endActions: [...deliveryEndActions],
      startActions: [...deliveryStartActions],
    })
    expect(emptyOrg.daily).toEqual([])
    expect(emptyOrg.overview).toEqual({
      samples: 0,
      devices: 0,
      p50_ms: null,
      p75_ms: null,
      p95_ms: null,
      p99_ms: null,
    })
  })

  it('handles overlapping startActions and endActions identically to lateral self-match', async () => {
    const rows = await getBundleInstallTimings.run(client, {
      appId: app1,
      startAt,
      endExclusive,
      timingActions: [...installTimingActions],
      startActions: [...installStartActions, 'set'],
    })
    const byVersion = new Map(rows.map(row => [row.version_name, row]))
    // dev-no-start (v3.0.0) has a `set` row with no download start -> matches itself at 0ms
    expect(byVersion.get('3.0.0')).toEqual({
      version_name: '3.0.0',
      samples: 1,
      p50_ms: 0,
      p70_ms: 0,
      p90_ms: 0,
      p95_ms: 0,
    })
  })

  it('uses a single-pass WindowAgg plan instead of a nested lateral scan', async () => {
    const bundleCompiled = compileNamedSql(readFileSync(getBundleInstallTimings.source, 'utf8'), {
      startAt,
      appId: app1,
      endExclusive,
      timingActions: [...installTimingActions],
      startActions: [...installStartActions],
    })
    const bundleRes = await client.query<{ 'QUERY PLAN': string }>(
      `EXPLAIN ${bundleCompiled.text}`,
      bundleCompiled.values,
    )
    const bundlePlan = bundleRes.rows.map(row => row['QUERY PLAN']).join('\n')
    expect(bundlePlan).toContain('WindowAgg')
    expect(bundlePlan).not.toContain('Nested Loop Left Join')

    const orgCompiled = compileNamedSql(readFileSync(getUpdateDeliveryStatsByOrg.source, 'utf8'), {
      startAt,
      orgId,
      endExclusive,
      timingActions: [...deliveryTimingActions],
      endActions: [...deliveryEndActions],
      startActions: [...deliveryStartActions],
    })
    const orgRes = await client.query<{ 'QUERY PLAN': string }>(
      `EXPLAIN ${orgCompiled.text}`,
      orgCompiled.values,
    )
    const orgPlan = orgRes.rows.map(row => row['QUERY PLAN']).join('\n')
    expect(orgPlan).toContain('WindowAgg')
    expect(orgPlan).not.toContain('Nested Loop Left Join')
  })
})
