import { performance } from 'node:perf_hooks'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { DoRequestScope } from '../backend/functions/_backend/utils/do_request_scope.ts'
import { mockPgClient } from './support/reylo-mock-client.ts'

const ORG_ID = '11111111-1111-4111-8111-111111111111'
const T1 = '2026-06-01T00:00:00.000Z'
const T2 = '2026-06-02T00:00:00.000Z'
const T3 = '2026-06-03T00:00:00.000Z'

const PKG_V6 = [{ name: '@capacitor/core', version: '6.0.0' }]
const PKG_V7 = [{ name: '@capacitor/core', version: '7.0.0' }]

type VersionRow = { id: number, name: string, native_packages: unknown[] | null }
type ChannelStoreRow = {
  id: number
  app_id: string
  public: boolean
  ios: boolean
  android: boolean
  electron: boolean
  version: number | null
  updated_at: string
  created_at: string
}

const { eventStore, channelStore, versionStore, dedupKey, pgQuery, closeClientMock } = vi.hoisted(() => {
  const store: any[] = []
  const channels: ChannelStoreRow[] = []
  const versions: Record<number, VersionRow> = {}
  const key = (r: any) => [r.app_id, r.channel_id, r.platform, r.current_version_id, r.previous_version_id, r.change_occurred_at].join('|')
  return {
    eventStore: store,
    channelStore: channels,
    versionStore: versions,
    dedupKey: key,
    pgQuery: vi.fn(),
    closeClientMock: vi.fn(),
  }
})

function parsePgArray(raw: unknown): string[] {
  if (Array.isArray(raw))
    return raw.map(v => String(v))
  const text = String(raw ?? '').trim()
  if (!text.startsWith('{') || !text.endsWith('}'))
    return text ? [text] : []
  const inner = text.slice(1, -1)
  if (!inner)
    return []
  const items: string[] = []
  let current = ''
  let inQuotes = false
  let escaping = false
  for (let i = 0; i < inner.length; i++) {
    const ch = inner[i]
    if (escaping) {
      current += ch
      escaping = false
      continue
    }
    if (ch === '\\' && inQuotes) {
      escaping = true
      continue
    }
    if (ch === '"') {
      inQuotes = !inQuotes
      continue
    }
    if (ch === ',' && !inQuotes) {
      items.push(current)
      current = ''
      continue
    }
    current += ch
  }
  items.push(current)
  return items
}

function compareChannelsDesc(a: ChannelStoreRow, b: ChannelStoreRow): number {
  if (a.updated_at !== b.updated_at)
    return b.updated_at.localeCompare(a.updated_at)
  if (a.created_at !== b.created_at)
    return b.created_at.localeCompare(a.created_at)
  return b.id - a.id
}

async function runQuery(
  sql: string,
  params: any[],
  ctx: { appVersionsById: Record<number, VersionRow>, events: any[], channels: ChannelStoreRow[] },
) {
  const wrapped = /^WITH q AS \(([\s\S]*)\) SELECT pg_catalog\.to_json\(q\.\*\) AS row FROM q$/.exec(sql)
  const rows = await routeQuery(wrapped ? wrapped[1] : sql, params, ctx)
  return { rows: wrapped ? rows.map(row => ({ row })) : rows, rowCount: rows.length }
}

async function routeQuery(
  sql: string,
  params: any[],
  ctx: { appVersionsById: Record<number, VersionRow>, events: any[], channels: ChannelStoreRow[] },
): Promise<any[]> {
  if (sql.includes('public.channels')) {
    if (sql.startsWith('UPDATE')) {
      const [appId, channelId, demoteIos, demoteAndroid, demoteElectron] = params
      const excludeId = Number(channelId)
      for (const ch of ctx.channels) {
        if (
          ch.app_id === appId
          && ch.id !== excludeId
          && ch.public
          && ((Boolean(demoteIos) && ch.ios) || (Boolean(demoteAndroid) && ch.android) || (Boolean(demoteElectron) && ch.electron))
        ) {
          ch.public = false
        }
      }
      return []
    }
    const appId = params[0]
    const channelId = Number(params[1])
    return ctx.channels
      .filter(ch => ch.app_id === appId && (ch.public || ch.id === channelId))
      .sort(compareChannelsDesc)
  }

  if (sql.includes('FROM public.app_versions')) {
    const ids = sql.includes('ANY(')
      ? parsePgArray(params[0]).map(Number)
      : [Number(params[0])]
    const seen = new Set<number>()
    const rows: VersionRow[] = []
    for (const id of ids) {
      if (seen.has(id))
        continue
      seen.add(id)
      const row = ctx.appVersionsById[id]
      if (row)
        rows.push(row)
    }
    return rows
  }

  if (sql.includes('public.compatibility_events')) {
    if (sql.startsWith('INSERT')) {
      const [
        org_id,
        app_id,
        channel_id,
        channel_name,
        current_version_id,
        current_version_name,
        change_occurred_at,
        rawSources,
        rawPlatforms,
        rawPrevIds,
        rawPrevNames,
        rawOffenders,
      ] = params
      const sources = parsePgArray(rawSources)
      const platforms = parsePgArray(rawPlatforms)
      const prevIds = parsePgArray(rawPrevIds).map(Number)
      const prevNames = parsePgArray(rawPrevNames)
      const offendersList = parsePgArray(rawOffenders)

      for (let i = 0; i < platforms.length; i++) {
        const row = {
          org_id,
          app_id,
          source: sources[i],
          platform: platforms[i],
          channel_id: Number(channel_id),
          channel_name,
          current_version_id: Number(current_version_id),
          current_version_name,
          previous_version_id: prevIds[i],
          previous_version_name: prevNames[i],
          offenders: JSON.parse(offendersList[i]),
          change_occurred_at,
        }
        const k = dedupKey(row)
        const existing = ctx.events.find(e => dedupKey(e) === k)
        if (existing) {
          Object.assign(existing, row)
        }
        else {
          ctx.events.push({
            id: ctx.events.length + 1,
            resolved_at: null,
            resolved_by: null,
            resolution_kind: null,
            resolution_note: null,
            ...row,
          })
        }
      }
      return []
    }
    if (sql.startsWith('UPDATE')) {
      const [resolvedAt, rawIds, rawNotes] = params
      const ids = parsePgArray(rawIds).map(Number)
      const notes = parsePgArray(rawNotes)
      for (let i = 0; i < ids.length; i++) {
        const target = ctx.events.find(e => e.id === ids[i] && e.resolved_at == null)
        if (target) {
          Object.assign(target, {
            resolved_at: resolvedAt,
            resolved_by: null,
            resolution_kind: 'auto_compatible',
            resolution_note: notes[i],
          })
        }
      }
      return []
    }
    const channelId = sql.includes('channel_id = $2') ? Number(params[1]) : undefined
    const limit = Number(params[channelId !== undefined ? 2 : 1] ?? 200)
    return ctx.events
      .filter(e => e.app_id === params[0] && e.resolved_at == null && (channelId === undefined || e.channel_id === channelId))
      .sort((a, b) => b.id - a.id)
      .slice(0, limit)
  }

  if (sql.includes('enqueue_updates_cache_purge'))
    return [{ ok: null }]

  return []
}

vi.mock('../backend/functions/_backend/utils/pg.ts', () => ({
  getPgClient: vi.fn(async () => mockPgClient((sql, params) => pgQuery(sql, params ? [...params] : []))),
  closeClient: closeClientMock,
  withPgTransaction: async (pg: any, run: (client: any) => unknown) => run(pg),
}))

vi.mock('../backend/functions/_backend/utils/logging.ts', () => ({
  cloudlog: vi.fn(),
  cloudlogErr: vi.fn(),
  serializeError: vi.fn((err: unknown) => String(err)),
}))

vi.mock('../backend/functions/_backend/utils/hono.ts', () => ({
  BRES: { status: 'ok' },
  middlewareAPISecret: async (_c: unknown, next: () => Promise<void>) => next(),
  simpleError: (code: string, message: string) => new Error(`${code}: ${message}`),
  triggerValidator: () => async (c: any, next: () => Promise<void>) => {
    const body = await c.req.json()
    if (body.type === 'UPDATE' && body.record) {
      c.set('webhookBody', body.record)
      c.set('oldRecord', body.old_record)
    }
    await next()
  },
}))

const { app } = await import('../backend/functions/_backend/triggers/on_channel_update.ts')

function channelRecord(overrides: Record<string, unknown> = {}) {
  return {
    id: 101,
    app_id: 'com.test.app',
    owner_org: ORG_ID,
    name: 'production',
    version: 700,
    public: true,
    ios: true,
    android: false,
    electron: false,
    disable_auto_update: 'major',
    disable_auto_update_under_native: true,
    created_at: T1,
    updated_at: T1,
    created_by: 'user-1',
    ...overrides,
  }
}

function updatePayload(record: Record<string, unknown>, oldRecord: Record<string, unknown>) {
  return {
    type: 'UPDATE',
    table: 'channels',
    schema: 'public',
    record,
    old_record: oldRecord,
  }
}

function post(body: unknown) {
  return app.request(new Request('http://local/', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  }))
}

describe('on_channel_update compatibility events (integration)', () => {
  beforeEach(() => {
    vi.stubEnv('CAPGO_PREVENT_BACKGROUND_FUNCTIONS', 'true')
    vi.clearAllMocks()
    eventStore.length = 0
    channelStore.length = 0
    channelStore.push({
      id: 101,
      app_id: 'com.test.app',
      public: true,
      ios: true,
      android: false,
      electron: false,
      version: 700,
      updated_at: T1,
      created_at: T1,
    })
    for (const key of Object.keys(versionStore))
      delete versionStore[Number(key)]
    versionStore[600] = { id: 600, name: '6.0.0', native_packages: PKG_V6 }
    versionStore[700] = { id: 700, name: '7.0.0', native_packages: PKG_V7 }

    pgQuery.mockImplementation((sql: string, params: any[] = []) =>
      runQuery(sql, params, { appVersionsById: versionStore, events: eventStore, channels: channelStore }),
    )
  })

  it('records one incompatible event on a default-channel version change (Case B)', async () => {
    const response = await post(updatePayload(channelRecord({ version: 700 }), channelRecord({ version: 600 })))

    expect(response.status).toBe(200)
    expect(eventStore).toHaveLength(1)
    expect(eventStore[0]).toMatchObject({
      app_id: 'com.test.app',
      org_id: ORG_ID,
      source: 'default_channel_version_changed',
      platform: 'ios',
      channel_id: 101,
      channel_name: 'production',
      current_version_id: 700,
      current_version_name: '7.0.0',
      previous_version_id: 600,
      previous_version_name: '6.0.0',
      offenders: ['@capacitor/core'],
    })
  })

  it('is idempotent: re-POSTing the same payload does not duplicate the row', async () => {
    const payload = updatePayload(channelRecord({ version: 700 }), channelRecord({ version: 600 }))

    await post(payload)
    await post(payload)

    expect(eventStore).toHaveLength(1)
  })

  it('preserves a resolved row across a redelivery (ON CONFLICT DO UPDATE keeps resolution columns)', async () => {
    const payload = updatePayload(channelRecord({ version: 700 }), channelRecord({ version: 600 }))

    await post(payload)
    expect(eventStore).toHaveLength(1)

    Object.assign(eventStore[0], {
      resolved_at: T3,
      resolved_by: 'user-9',
      resolution_kind: 'accepted',
      resolution_note: 'reviewed',
    })

    await post(payload)

    expect(eventStore).toHaveLength(1)
    expect(eventStore[0]).toMatchObject({
      resolved_at: T3,
      resolved_by: 'user-9',
      resolution_kind: 'accepted',
      resolution_note: 'reviewed',
    })
  })

  it('creates a NEW unresolved row when the same transition re-occurs later', async () => {
    await post(updatePayload(channelRecord({ version: 700 }), channelRecord({ version: 600 })))
    expect(eventStore).toHaveLength(1)

    Object.assign(eventStore[0], {
      resolved_at: T3,
      resolved_by: 'user-9',
      resolution_kind: 'accepted',
      resolution_note: 'reviewed',
    })

    await post(updatePayload(
      channelRecord({ version: 700, updated_at: T2 }),
      channelRecord({ version: 600, updated_at: T1 }),
    ))

    expect(eventStore).toHaveLength(2)
    expect(eventStore[0].resolution_kind).toBe('accepted')
    expect(eventStore[1].resolved_at).toBeNull()
    expect(eventStore[1].change_occurred_at).toBe(T2)
  })

  it('records no event when the version change is OTA-compatible', async () => {
    versionStore[650] = { id: 650, name: '6.0.1', native_packages: PKG_V6 }
    const response = await post(updatePayload(channelRecord({ version: 650 }), channelRecord({ version: 600 })))

    expect(response.status).toBe(200)
    expect(eventStore).toHaveLength(0)
  })

  it('fans out one event per default platform (ios + android, not electron) in a single batched upsert', async () => {
    const platforms = { ios: true, android: true, electron: false }
    channelStore[0] = { ...channelStore[0], ...platforms }

    const response = await post(updatePayload(
      channelRecord({ version: 700, ...platforms }),
      channelRecord({ version: 600, ...platforms }),
    ))

    expect(response.status).toBe(200)
    expect(eventStore).toHaveLength(2)
    expect(eventStore.map(e => e.platform).sort()).toEqual(['android', 'ios'])
    expect(eventStore.some(e => e.platform === 'electron')).toBe(false)

    const insertCalls = pgQuery.mock.calls.filter(([sql]) => String(sql).startsWith('INSERT INTO public.compatibility_events'))
    expect(insertCalls).toHaveLength(1)
  })

  it('auto-resolves an unresolved event when the default reverts to a compatible bundle', async () => {
    versionStore[800] = { id: 800, name: '6.0.1', native_packages: PKG_V6 }

    eventStore.push({
      id: 1,
      app_id: 'com.test.app',
      channel_id: 101,
      platform: 'ios',
      current_version_id: 700,
      previous_version_id: 600,
      previous_version_name: '6.0.0',
      resolved_at: null,
      resolved_by: null,
      resolution_kind: null,
      resolution_note: null,
    })

    const response = await post(updatePayload(
      channelRecord({ version: 800 }),
      channelRecord({ version: 800 }),
    ))

    expect(response.status).toBe(200)
    expect(eventStore).toHaveLength(1)
    expect(eventStore[0].resolved_at).not.toBeNull()
    expect(eventStore[0].resolution_kind).toBe('auto_compatible')
    expect(eventStore[0].resolved_by).toBeNull()
    expect(eventStore[0].resolution_note).toBe('Default channel returned to 6.0.1, which is compatible with 6.0.0.')
  })

  it('resolves 200 unresolved events across 150 distinct versions (with hard-deleted rows) in <= 6 DB queries', async () => {
    const platforms = ['ios', 'android', 'electron'] as const
    channelStore[0] = {
      id: 101,
      app_id: 'com.test.app',
      public: true,
      ios: true,
      android: true,
      electron: true,
      version: 1001,
      updated_at: T2,
      created_at: T1,
    }
    versionStore[1000] = { id: 1000, name: '6.0.0-old', native_packages: PKG_V6 }
    versionStore[1001] = { id: 1001, name: '6.0.1-new', native_packages: PKG_V6 }

    // 150 distinct versions:
    // - 2000..2119 (120 versions): compatible with PKG_V6
    // - 2120..2134 (15 versions): incompatible (PKG_V7) -> must NOT resolve
    // - 2135..2149 (15 versions): hard-deleted (missing from app_versions) -> must NOT resolve or re-query
    for (let i = 0; i < 120; i++)
      versionStore[2000 + i] = { id: 2000 + i, name: `6.0.${i}`, native_packages: PKG_V6 }
    for (let i = 120; i < 135; i++)
      versionStore[2000 + i] = { id: 2000 + i, name: `7.0.${i}`, native_packages: PKG_V7 }

    for (let i = 0; i < 200; i++) {
      const vid = 2000 + (i % 150)
      eventStore.push({
        id: 10_000 - i,
        app_id: 'com.test.app',
        channel_id: 101,
        platform: platforms[i % 3],
        current_version_id: 9999,
        previous_version_id: i === 199 ? null : vid,
        previous_version_name: i === 199 ? 'unknown' : `baseline-${vid}`,
        resolved_at: null,
        resolved_by: null,
        resolution_kind: null,
        resolution_note: null,
      })
    }

    const response = await post(updatePayload(
      channelRecord({ version: 1001, ios: true, android: true, electron: true, updated_at: T2 }),
      channelRecord({ version: 1000, ios: true, android: true, electron: true, updated_at: T1 }),
    ))

    expect(response.status).toBe(200)

    // Exact query count check:
    // 1. listAppPublicAndTargetChannels
    // 2. listUnresolvedCompatibilityEventsForApp
    // 3. getCompatibilityBundlesByIds
    // 4. autoResolveCompatibilityEventsBatch
    // 5. enqueue_updates_cache_purge (purgeUpdatesCache)
    expect(pgQuery.mock.calls.length).toBeLessThanOrEqual(6)

    const bundleQueries = pgQuery.mock.calls.filter(([sql]) => String(sql).includes('FROM public.app_versions'))
    expect(bundleQueries).toHaveLength(1)

    const autoResolveUpdates = pgQuery.mock.calls.filter(([sql]) =>
      String(sql).startsWith('UPDATE public.compatibility_events'),
    )
    expect(autoResolveUpdates).toHaveLength(1)

    // Verify exact resolution parity across all 200 events.
    for (const event of eventStore) {
      const shouldResolve = event.previous_version_id !== null
        && event.previous_version_id >= 2000
        && event.previous_version_id < 2120
      if (shouldResolve) {
        expect(event.resolved_at).not.toBeNull()
        expect(event.resolved_by).toBeNull()
        expect(event.resolution_kind).toBe('auto_compatible')
        expect(event.resolution_note).toBe(`Default channel returned to 6.0.1-new, which is compatible with ${event.previous_version_name}.`)
      }
      else {
        expect(event.resolved_at).toBeNull()
        expect(event.resolution_note).toBeNull()
      }
    }
  })

  it('demotes competing public channels across all winning platforms in one UPDATE and captures Case A baselines before demotion', async () => {
    channelStore.length = 0
    channelStore.push(
      // New winner on ios + android (Case A switch)
      {
        id: 202,
        app_id: 'com.test.app',
        public: true,
        ios: true,
        android: true,
        electron: true,
        version: 700,
        updated_at: T2,
        created_at: T2,
      },
      // Previous default for ios + android (older updated_at -> must be demoted and captured for BOTH platforms)
      {
        id: 101,
        app_id: 'com.test.app',
        public: true,
        ios: true,
        android: true,
        electron: false,
        version: 600,
        updated_at: T1,
        created_at: T1,
      },
      // Newer winner on electron only -> 202 does NOT win electron, so 303 must stay public
      {
        id: 303,
        app_id: 'com.test.app',
        public: true,
        ios: false,
        android: false,
        electron: true,
        version: 600,
        updated_at: T3,
        created_at: T3,
      },
    )

    const response = await post(updatePayload(
      channelRecord({ id: 202, name: 'release', version: 700, public: true, ios: true, android: true, electron: true, updated_at: T2 }),
      channelRecord({ id: 202, name: 'release', version: 700, public: false, ios: true, android: true, electron: true, updated_at: T1 }),
    ))

    expect(response.status).toBe(200)

    // Channel 101 demoted; 202 and 303 remain public.
    expect(channelStore.find(c => c.id === 101)?.public).toBe(false)
    expect(channelStore.find(c => c.id === 202)?.public).toBe(true)
    expect(channelStore.find(c => c.id === 303)?.public).toBe(true)

    // Only ONE demotion UPDATE query across both ios and android.
    const channelUpdates = pgQuery.mock.calls.filter(([sql]) => String(sql).startsWith('UPDATE public.channels'))
    expect(channelUpdates).toHaveLength(1)

    // Case A events recorded for BOTH ios and android (not electron, since 202 lost electron).
    expect(eventStore).toHaveLength(2)
    expect(eventStore.map(e => ({ platform: e.platform, source: e.source, prev: e.previous_version_id })).sort((a, b) => a.platform.localeCompare(b.platform)))
      .toEqual([
        { platform: 'android', source: 'default_channel_changed', prev: 600 },
        { platform: 'ios', source: 'default_channel_changed', prev: 600 },
      ])
  })

  it('skips compatibility and channel reconciliation queries on non-public channel updates', async () => {
    const response = await post(updatePayload(
      channelRecord({ public: false, version: 700 }),
      channelRecord({ public: false, version: 600 }),
    ))

    expect(response.status).toBe(200)
    const nonPurgeCalls = pgQuery.mock.calls.filter(([sql]) => !String(sql).includes('updates_edge_cache_purge') && !String(sql).includes('enqueue_updates_cache_purge'))
    expect(nonPurgeCalls).toHaveLength(0)
  })

  it('falls back to channel-scoped unresolved query only when app-wide scan is saturated by other channels', async () => {
    // 200 newer unresolved events on OTHER channel (999) + 1 older event on channel 101 (id=1: 600 -> 700).
    eventStore.push({
      id: 1,
      app_id: 'com.test.app',
      channel_id: 101,
      platform: 'ios',
      current_version_id: 700,
      previous_version_id: 600,
      previous_version_name: '6.0.0',
      resolved_at: null,
      resolved_by: null,
      resolution_kind: null,
      resolution_note: null,
    })
    for (let i = 0; i < 200; i++) {
      eventStore.push({
        id: 1000 + i,
        app_id: 'com.test.app',
        channel_id: 999,
        platform: 'android',
        current_version_id: 700,
        previous_version_id: 600,
        previous_version_name: '6.0.0',
        resolved_at: null,
        resolved_by: null,
        resolution_kind: null,
        resolution_note: null,
      })
    }

    // Channel 101 rolls back 700 -> 600. Because channel 999 saturated the 200-row app scan,
    // the fallback query must find event id=1 and suppress the mirror 700 -> 600 event.
    const response = await post(updatePayload(
      channelRecord({ version: 600, updated_at: T2 }),
      channelRecord({ version: 700, updated_at: T1 }),
    ))

    expect(response.status).toBe(200)
    expect(eventStore).toHaveLength(201) // No mirror event inserted!
    const channelScanCalls = pgQuery.mock.calls.filter(([sql]) => String(sql).includes('channel_id = $2'))
    expect(channelScanCalls).toHaveLength(1)
  })

  it('bounds huge unresolved backlogs (350 events) to scanLimit=200 in bounded queries', async () => {
    versionStore[800] = { id: 800, name: '6.0.1', native_packages: PKG_V6 }
    for (let i = 1; i <= 350; i++) {
      eventStore.push({
        id: i,
        app_id: 'com.test.app',
        channel_id: 101,
        platform: 'ios',
        current_version_id: 700,
        previous_version_id: 600,
        previous_version_name: '6.0.0',
        resolved_at: null,
        resolved_by: null,
        resolution_kind: null,
        resolution_note: null,
      })
    }

    const response = await post(updatePayload(
      channelRecord({ version: 800 }),
      channelRecord({ version: 800 }),
    ))

    expect(response.status).toBe(200)
    expect(eventStore.filter(e => e.resolved_at != null)).toHaveLength(200)
    expect(eventStore.filter(e => e.resolved_at == null)).toHaveLength(150)
    expect(pgQuery.mock.calls.length).toBeLessThanOrEqual(6)
  })

  it('completes well under the 30s DO timeout inside DoRequestScope under 80ms slow DB RTT with 200 events / 150 versions', async () => {
    vi.stubEnv('CAPGO_PREVENT_BACKGROUND_FUNCTIONS', 'false')
    const platforms = ['ios', 'android', 'electron'] as const
    channelStore[0] = {
      id: 101,
      app_id: 'com.test.app',
      public: true,
      ios: true,
      android: true,
      electron: true,
      version: 1001,
      updated_at: T2,
      created_at: T1,
    }
    versionStore[1000] = { id: 1000, name: '6.0.0-old', native_packages: PKG_V6 }
    versionStore[1001] = { id: 1001, name: '6.0.1-new', native_packages: PKG_V6 }
    for (let i = 0; i < 150; i++)
      versionStore[2000 + i] = { id: 2000 + i, name: `6.0.${i}`, native_packages: PKG_V6 }

    for (let i = 0; i < 200; i++) {
      eventStore.push({
        id: 10_000 - i,
        app_id: 'com.test.app',
        channel_id: 101,
        platform: platforms[i % 3],
        current_version_id: 9999,
        previous_version_id: 2000 + (i % 150),
        previous_version_name: `6.0.${i % 150}`,
        resolved_at: null,
        resolved_by: null,
        resolution_kind: null,
        resolution_note: null,
      })
    }

    pgQuery.mockImplementation(async (sql: string, params: any[] = []) => {
      await new Promise(resolve => setTimeout(resolve, 80))
      return runQuery(sql, params, { appVersionsById: versionStore, events: eventStore, channels: channelStore })
    })

    const scope = new DoRequestScope()
    const start = performance.now()
    const response = await app.fetch(new Request('http://local/', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(updatePayload(
        channelRecord({ version: 1001, ios: true, android: true, electron: true, updated_at: T2 }),
        channelRecord({ version: 1000, ios: true, android: true, electron: true, updated_at: T1 }),
      )),
    }), {} as any, scope)
    await response.arrayBuffer()
    await scope.settle()
    const elapsedMs = performance.now() - start

    expect(response.status).toBe(200)
    expect(eventStore.filter(e => e.resolved_at != null)).toHaveLength(200)
    // 5 queries × 80ms = ~400ms (well below the 30s MESSAGE_BACKGROUND_TIMEOUT_MS).
    expect(elapsedMs).toBeLessThan(3_000)
    expect(pgQuery.mock.calls.length).toBeLessThanOrEqual(6)
  })

  it('retries transient DB errors on batched auto-resolve and closes DB clients on dropped connections', async () => {
    versionStore[800] = { id: 800, name: '6.0.1', native_packages: PKG_V6 }
    eventStore.push({
      id: 1,
      app_id: 'com.test.app',
      channel_id: 101,
      platform: 'ios',
      current_version_id: 700,
      previous_version_id: 600,
      previous_version_name: '6.0.0',
      resolved_at: null,
      resolved_by: null,
      resolution_kind: null,
      resolution_note: null,
    })

    let updateAttempts = 0
    pgQuery.mockImplementation(async (sql: string, params: any[] = []) => {
      if (sql.startsWith('UPDATE public.compatibility_events') && updateAttempts++ === 0)
        throw new Error('connection terminated unexpectedly')
      return runQuery(sql, params, { appVersionsById: versionStore, events: eventStore, channels: channelStore })
    })

    const response = await post(updatePayload(
      channelRecord({ version: 800 }),
      channelRecord({ version: 800 }),
    ))

    expect(response.status).toBe(200)
    expect(updateAttempts).toBe(2)
    expect(eventStore[0].resolved_at).not.toBeNull()
    expect(closeClientMock).toHaveBeenCalled()

    // Now simulate a hard dropped connection during bundle lookup: must not throw or leak client.
    closeClientMock.mockClear()
    pgQuery.mockImplementation(async (sql: string, params: any[] = []) => {
      if (sql.includes('FROM public.app_versions'))
        throw new Error('ECONNRESET')
      return runQuery(sql, params, { appVersionsById: versionStore, events: eventStore, channels: channelStore })
    })

    const failedResponse = await post(updatePayload(
      channelRecord({ version: 700 }),
      channelRecord({ version: 600 }),
    ))
    expect(failedResponse.status).toBe(200)
    expect(closeClientMock).toHaveBeenCalled()
  })
})
