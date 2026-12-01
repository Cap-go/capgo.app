import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  query: vi.fn(),
  closeClient: vi.fn(),
}))

vi.mock('../supabase/functions/_backend/utils/pg.ts', () => ({
  getPgClient: vi.fn(async () => ({ query: mocks.query })),
  closeClient: mocks.closeClient,
}))
vi.mock('../supabase/functions/_backend/utils/hono.ts', async importOriginal => ({
  ...await importOriginal<typeof import('../supabase/functions/_backend/utils/hono.ts')>(),
  middlewareAPISecret: async (_c: unknown, next: () => Promise<void>) => next(),
}))

const { app, parseZoneBandwidthJob } = await import('../supabase/functions/_backend/triggers/cron_bandwidth_zone.ts')
const { DAILY_BANDWIDTH_RAISE_SQL, DAILY_BANDWIDTH_UPSERT_SQL } = await import('../supabase/functions/_backend/utils/daily_bandwidth.ts')
const { DEFAULT_HEADER_BYTES, resetZoneBandwidthCaches } = await import('../supabase/functions/_backend/utils/zoneBandwidth.ts')

const ZONE = '7fe39404d772c5a0b4444f5a0475a586'
const ZONE_B = 'df17bdd2be16ca09f5232058ce5790ce'
const ORG = '046a36ac-e03c-4590-9257-bd6c9dba9ee8'
const ORG_B = '9d3c3b1a-1111-4222-8333-444455556666'
const DATE = new Date().toISOString().slice(0, 10)

const group = (count: number, edgeResponseBytes: number) => ({ count, sum: { edgeResponseBytes }, dimensions: { date: DATE } })
const settings = { data: { viewer: { zones: [{ settings: { httpRequestsAdaptiveGroups: { maxDuration: 2_764_800, notOlderThan: 7_776_000 } } }] } }, errors: null }

function post(body: unknown) {
  return app.request('/', { method: 'POST', body: JSON.stringify(body), headers: { 'Content-Type': 'application/json' } })
}

describe('cron_bandwidth_zone', () => {
  let fetchMock: ReturnType<typeof vi.fn>

  beforeEach(() => {
    vi.clearAllMocks()
    resetZoneBandwidthCaches()
    mocks.query.mockResolvedValue({ rows: [] })
    vi.stubEnv('FILES_BANDWIDTH_ZONE_TAGS', `${ZONE},${ZONE_B}`)
    vi.stubEnv('CF_ZONE_ANALYTICS_TOKEN', 'zone-token')
    // Per zone: the job's three owned apps (com.a.app twice: two orgs, then com.b.app).
    fetchMock = vi.fn(async (_url: string, init: RequestInit) => {
      const { query } = JSON.parse(String(init.body)) as { query: string }
      if (query.includes('settings'))
        return Response.json(settings)
      const zone = query.includes(ZONE) ? 'a' : 'b'
      const aliases = zone === 'a'
        ? { a0: [group(10, 1_015_000)], a1: [group(1, 2_500)], a2: [] }
        : { a0: [group(2, 4_000)], a1: [], a2: [] }
      return Response.json({ data: { viewer: { zones: [aliases] } }, errors: null })
    })
    vi.stubGlobal('fetch', fetchMock)
  })

  afterEach(() => {
    vi.unstubAllEnvs()
    vi.unstubAllGlobals()
  })

  const job = {
    date: DATE,
    apps: [
      { app_id: 'com.a.app', owner_org: ORG },
      { app_id: 'com.a.app', owner_org: ORG_B },
      { app_id: 'com.b.app', owner_org: ORG },
    ],
  }

  it('writes the absolute daily total of each app with reads, summed over zones and orgs', async () => {
    const response = await post(job)
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ status: 'ok', date: DATE, apps: 2 })
    expect(mocks.query).toHaveBeenCalledTimes(2)
    const [sql, [rows]] = mocks.query.mock.calls[1]!
    expect(sql).toBe(DAILY_BANDWIDTH_UPSERT_SQL)
    // com.b.app had no reads: written as zero, replacing any older value of the day.
    expect(JSON.parse(rows)).toEqual([
      { app_id: 'com.a.app', date: DATE, bandwidth: 1_021_500 - 13 * DEFAULT_HEADER_BYTES },
      { app_id: 'com.b.app', date: DATE, bandwidth: 0 },
    ])
    expect(mocks.closeClient).toHaveBeenCalledTimes(1)
    // Two zones: settings once each, then one request each.
    expect(fetchMock).toHaveBeenCalledTimes(4)
    expect(fetchMock.mock.calls.every(([, init]) => (init as RequestInit).headers && ((init as RequestInit).headers as Record<string, string>).Authorization === 'Bearer zone-token')).toBe(true)
  })

  it('does nothing without FILES_BANDWIDTH_ZONE_TAGS (self-hosted)', async () => {
    vi.stubEnv('FILES_BANDWIDTH_ZONE_TAGS', '')
    const response = await post(job)
    expect(response.status).toBe(200)
    expect(fetchMock).not.toHaveBeenCalled()
    expect(mocks.query).not.toHaveBeenCalled()
  })

  it('falls back to CF_ANALYTICS_TOKEN and fails without any token', async () => {
    vi.stubEnv('CF_ZONE_ANALYTICS_TOKEN', '')
    vi.stubEnv('CF_ANALYTICS_TOKEN', 'analytics-token')
    expect((await post(job)).status).toBe(200)
    expect(((fetchMock.mock.calls[0]![1] as RequestInit).headers as Record<string, string>).Authorization).toBe('Bearer analytics-token')
    vi.stubEnv('CF_ANALYTICS_TOKEN', '')
    expect((await post(job)).status).toBeGreaterThanOrEqual(400)
  })

  it('writes zone A then fails on a depleted zone B budget so the queue retries later', async () => {
    fetchMock.mockImplementation(async (_url: string, init: RequestInit) => {
      const { query } = JSON.parse(String(init.body)) as { query: string }
      if (query.includes('settings'))
        return Response.json(settings)
      if (query.includes(ZONE_B))
        return Response.json({ errors: [{ message: 'Rate limiter budget depleted' }] })
      return Response.json({ data: { viewer: { zones: [{ a0: [group(1, 9_000)], a1: [], a2: [] }] } }, errors: null })
    })
    expect((await post(job)).status).toBe(429)
    expect(mocks.query).toHaveBeenCalledTimes(1)
    const [, [rows]] = mocks.query.mock.calls[0]!
    expect(JSON.parse(rows)).toEqual([
      { app_id: 'com.a.app', date: DATE, bandwidth: 9_000 - DEFAULT_HEADER_BYTES },
      { app_id: 'com.b.app', date: DATE, bandwidth: 0 },
    ])
  })

  it('writes zero totals when no queried app had reads, replacing older values', async () => {
    fetchMock.mockImplementation(async (_url: string, init: RequestInit) => {
      const { query } = JSON.parse(String(init.body)) as { query: string }
      return Response.json(query.includes('settings') ? settings : { data: { viewer: { zones: [{ a0: [], a1: [], a2: [] }] } }, errors: null })
    })
    expect(await (await post(job)).json()).toEqual({ status: 'ok', date: DATE, apps: 2 })
    const [, [rows]] = mocks.query.mock.calls[0]!
    expect(JSON.parse(rows)).toEqual([
      { app_id: 'com.a.app', date: DATE, bandwidth: 0 },
      { app_id: 'com.b.app', date: DATE, bandwidth: 0 },
    ])
  })

  it('never lowers a stored day when a zone no longer keeps it (partial coverage)', async () => {
    // 40 days ago: ZONE keeps 90 days, ZONE_B only 31.
    const oldDate = new Date(Date.now() - 40 * 86_400_000).toISOString().slice(0, 10)
    fetchMock.mockImplementation(async (_url: string, init: RequestInit) => {
      const { query } = JSON.parse(String(init.body)) as { query: string }
      if (query.includes('settings')) {
        const notOlderThan = query.includes(ZONE_B) ? 2_678_400 : 7_776_000
        return Response.json({ data: { viewer: { zones: [{ settings: { httpRequestsAdaptiveGroups: { maxDuration: 2_764_800, notOlderThan } } }] } }, errors: null })
      }
      expect(query).toContain(ZONE)
      return Response.json({ data: { viewer: { zones: [{ a0: [], a1: [], a2: [{ count: 1, sum: { edgeResponseBytes: 3_500 }, dimensions: { date: oldDate } }] }] } }, errors: null })
    })
    expect(await (await post({ ...job, date: oldDate })).json()).toEqual({ status: 'ok', date: oldDate, apps: 2 })
    const [sql, [rows]] = mocks.query.mock.calls[0]!
    expect(sql).toBe(DAILY_BANDWIDTH_RAISE_SQL)
    expect(JSON.parse(rows)).toEqual([
      { app_id: 'com.a.app', date: oldDate, bandwidth: 0 },
      { app_id: 'com.b.app', date: oldDate, bandwidth: 3_500 - DEFAULT_HEADER_BYTES },
    ])
  })

  it('validates the job', () => {
    expect(() => parseZoneBandwidthJob({ date: '2026-11-01T00:00:00Z', apps: [] })).toThrow()
    expect(() => parseZoneBandwidthJob({ date: '2026-11-01' })).toThrow()
    expect(() => parseZoneBandwidthJob({ date: '2026-11-01', apps: Array.from({ length: 11 }, (_, i) => ({ app_id: `a${i}`, owner_org: ORG })) })).not.toThrow()
    expect(() => parseZoneBandwidthJob({ date: '2026-11-01', apps: Array.from({ length: 41 }, (_, i) => ({ app_id: `a${i}`, owner_org: ORG })) })).toThrow()
    // 10 apps where one recreated app has two owners: 11 pairs, a valid producer job.
    const tenApps = [...Array.from({ length: 10 }, (_, i) => ({ app_id: `a${i}`, owner_org: ORG })), { app_id: 'a9', owner_org: ORG_B }]
    expect(parseZoneBandwidthJob({ date: '2026-11-01', apps: tenApps }).apps).toHaveLength(11)
    // The producer bounds apps, not pairs: many owners of 10 apps still parse.
    expect(parseZoneBandwidthJob({ date: '2026-11-01', apps: Array.from({ length: 31 }, (_, i) => ({ app_id: `a${i % 10}`, owner_org: `${ORG}${i}` })) }).apps).toHaveLength(31)
    expect(parseZoneBandwidthJob({ date: '2026-11-01', apps: [{ app_id: 'a', owner_org: ORG }, { app_id: 1 }] })).toEqual({ date: '2026-11-01', apps: [{ app_id: 'a', owner_org: ORG }] })
  })
})
