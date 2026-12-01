import { beforeEach, describe, expect, it, vi } from 'vitest'

const PKG_V6 = [{ name: '@capacitor/core', version: '6.0.0' }]
const PKG_V7 = [{ name: '@capacitor/core', version: '7.0.0' }]

// app_versions rows the handler will load by id.
const appVersions: Record<number, { id: number, name: string, native_packages: unknown[] | null, min_update_version?: string | null }> = {
  600: { id: 600, name: '6.0.0', native_packages: PKG_V6 },
  700: { id: 700, name: '7.0.0', native_packages: PKG_V7 },
}

const { eventStore, dedupKey, pgQuery } = vi.hoisted(() => {
  const store: any[] = []
  const key = (r: any) => [r.app_id, r.channel_id, r.platform, r.current_version_id, r.previous_version_id, r.change_occurred_at].join('|')
  return { eventStore: store, dedupKey: key, pgQuery: vi.fn() }
})

// A tiny SQL-text router over an in-memory model. The handler only needs the
// channels winner lookup to return "this is the sole public default" and
// app_versions/compatibility_events. `queryJson` wraps statements in
// `WITH q AS (...) SELECT to_json(q.*) AS row FROM q`, so those rows come back as `{ row }`.
async function runQuery(sql: string, params: any[], ctx: { appVersionsById: typeof appVersions, events: any[] }) {
  const wrapped = /^WITH q AS \(([\s\S]*)\) SELECT pg_catalog\.to_json\(q\.\*\) AS row FROM q$/.exec(sql)
  const rows = await routeQuery(wrapped ? wrapped[1] : sql, params, ctx)
  return { rows: wrapped ? rows.map(row => ({ row })) : rows, rowCount: rows.length }
}

// The public default this update demotes (Case A), or none (Case B).
// Latest channel rows the trigger was told about (the gated insert locks and re-reads them).
const channelRows: Record<number, any> = {}
// Channels returned to the minimum-update-version recheck.
let minRecheckChannels: any[] = []
let demotedChannel: { id: number, version: number | null, disable_auto_update: string } | null = null

async function routeQuery(sql: string, params: any[], ctx: { appVersionsById: typeof appVersions, events: any[] }): Promise<any[]> {
  // loadGatedBaselines: one keyset page of this app's strategy-gated (platform, baseline) pairs, newest first.
  if (sql.includes('GROUP BY platform, previous_version_id')) {
    const [appId, platforms, cursor, limit] = params
    const latest = new Map<string, any>()
    for (const e of ctx.events) {
      if (e.app_id !== appId || e.resolution_kind !== 'strategy_gated' || e.previous_version_id == null || !platforms.includes(e.platform))
        continue
      const key = `${e.platform}|${e.previous_version_id}`
      if (!latest.has(key) || latest.get(key).id < e.id)
        latest.set(key, e)
    }
    return [...latest.values()]
      .filter(e => cursor == null || e.id < cursor)
      .sort((a, b) => b.id - a.id)
      .slice(0, limit)
      // LEFT JOIN: a purged bundle still comes back, with null bundle columns
      // and the snapshot of the newest gated row.
      .map((e) => {
        const bundle = ctx.appVersionsById[e.previous_version_id]
        return {
          platform: e.platform,
          last_id: e.id,
          previous_version_id: e.previous_version_id,
          bundle_name: bundle?.name ?? null,
          snapshot_name: e.previous_version_name,
          bundle_native_packages: bundle?.native_packages ?? null,
          snapshot_native_packages: e.previous_native_packages ?? null,
          min_update_version: bundle?.min_update_version ?? null,
        }
      })
  }

  // Gated insert: lock and re-read the channel strategy and bundle minimum.
  if (sql.includes('FOR SHARE OF ch, av')) {
    const channel = channelRows[params[0]]
    const bundle = ctx.appVersionsById[params[1]]
    return channel && bundle ? [{ disable_auto_update: channel.disable_auto_update, min_update_version: bundle.min_update_version ?? null }] : []
  }
  if (sql.includes('public.channels')) {
    // recheckCompatibilityAfterMinUpdateChange: version_number defaults serving the bundle.
    if (sql.startsWith('SELECT * FROM public.channels'))
      return minRecheckChannels.filter(channel => channel.version === params[1])
    // getCurrentChannel: select by id -> return the record as a public default.
    if (sql.startsWith('SELECT id, app_id, public'))
      return [{ id: params[0], app_id: 'com.test.app', public: true, ios: true, android: false, electron: false, updated_at: 't', created_at: 't' }]
    // getPreviousDefaultChannel: excludes record.id -> no other public default (Case B).
    if (sql.startsWith('SELECT id, version'))
      return demotedChannel ? [demotedChannel] : []
    // getCurrentPublicWinner: select id where public + platform -> the record itself wins.
    if (sql.startsWith('SELECT id FROM'))
      return [{ id: 101 }]
    // demotion update -> no-op success
    return []
  }

  if (sql.includes('FROM public.app_versions') && !sql.startsWith('INSERT')) {
    const row = ctx.appVersionsById[params[0]]
    return row ? [row] : []
  }

  if (sql.includes('public.compatibility_events')) {
    if (sql.startsWith('INSERT')) {
      const [org_id, app_id, source, platform, channel_id, channel_name, current_version_id, current_version_name, previous_version_id, previous_version_name, offenders, change_occurred_at, previous_native_packages] = params
      const row = { org_id, app_id, source, platform, channel_id, channel_name, current_version_id, current_version_name, previous_version_id, previous_version_name, offenders: JSON.parse(offenders), change_occurred_at, previous_native_packages: JSON.parse(previous_native_packages) }
      const k = dedupKey(row)
      const existing = ctx.events.find(e => dedupKey(e) === k)
      // Strategy-gated rows are stored resolved unless the locked re-read
      // changed the verdict ($15 false: stored open), ON CONFLICT DO NOTHING.
      if (sql.includes(`'strategy_gated'`)) {
        const [, , , , , , , , , , , , , note, stillGated] = params
        if (!existing) {
          ctx.events.push(stillGated
            ? { id: ctx.events.length + 1, ...row, resolved_at: 'now', resolved_by: null, resolution_kind: 'strategy_gated', resolution_note: note }
            : { id: ctx.events.length + 1, ...row, resolved_at: null, resolved_by: null, resolution_kind: null, resolution_note: null })
        }
        return []
      }
      if (existing) {
        // ON CONFLICT DO UPDATE: overwrite the payload columns of the existing
        // row. The insert payload never carries the resolution columns, so an
        // already-resolved row keeps its resolved_at / resolution_kind /
        // resolution_note across a redelivery.
        Object.assign(existing, row)
        return []
      }
      ctx.events.push({
        id: ctx.events.length + 1,
        resolved_at: null,
        resolved_by: null,
        resolution_kind: null,
        resolution_note: null,
        ...row,
      })
      return []
    }
    if (sql.startsWith('UPDATE')) {
      const [resolvedAt, note, id] = params
      const target = ctx.events.find(e => e.id === id && e.resolved_at == null)
      if (target)
        Object.assign(target, { resolved_at: resolvedAt, resolved_by: null, resolution_kind: 'auto_compatible', resolution_note: note })
      return []
    }
    // open transitions into the current bundle (dedup), read without a limit
    if (sql.startsWith('SELECT DISTINCT platform, previous_version_id')) {
      return ctx.events
        .filter(e => e.app_id === params[0] && e.channel_id === params[1] && e.current_version_id === params[2] && e.resolved_at == null)
        .map(e => ({ platform: e.platform, previous_version_id: e.previous_version_id }))
    }
    // select unresolved for app (and channel, for revert detection, which also
    // reads strategy-gated rows): newest first, bounded like the real queries
    const channelId = sql.includes('channel_id = $2') ? params[1] : undefined
    const withGated = sql.includes(`OR resolution_kind = 'strategy_gated'`)
    const limit = channelId === undefined ? params[1] : params[2]
    return ctx.events.filter(e => e.app_id === params[0]
      && (e.resolved_at == null || (withGated && e.resolution_kind === 'strategy_gated'))
      && (channelId === undefined || e.channel_id === channelId))
      .sort((a, b) => b.id - a.id)
      .slice(0, limit)
  }

  return []
}

vi.mock('../supabase/functions/_backend/utils/pg.ts', () => ({
  getPgClient: vi.fn(async () => ({ query: pgQuery })),
  closeClient: vi.fn(),
  // Runs the body on the mocked client: tests see the same queries.
  withPgTransaction: async (pg: any, run: (client: any) => unknown) => run(pg),
}))

vi.mock('../supabase/functions/_backend/utils/logging.ts', () => ({
  cloudlog: vi.fn(),
  cloudlogErr: vi.fn(),
}))

// Stub the API-secret guard and provide a minimal triggerValidator that mirrors
// the real one (sets webhookBody + oldRecord for UPDATE payloads).
vi.mock('../supabase/functions/_backend/utils/hono.ts', () => ({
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

const { app, recheckCompatibilityAfterMinUpdateChange } = await import('../supabase/functions/_backend/triggers/on_channel_update.ts')

function channelRecord(overrides: Record<string, unknown> = {}) {
  return {
    id: 101,
    app_id: 'com.test.app',
    owner_org: 'org-1',
    name: 'production',
    version: 700,
    public: true,
    ios: true,
    android: false,
    electron: false,
    // No update strategy: incompatible changes reach outdated store builds.
    disable_auto_update: 'none',
    created_at: 't',
    updated_at: 't',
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

function post(body: any) {
  if (body?.record?.id != null)
    channelRows[body.record.id] = body.record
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
    demotedChannel = null
    minRecheckChannels = []
    for (const id of Object.keys(channelRows))
      delete channelRows[Number(id)]
    pgQuery.mockImplementation((sql: string, params: any[] = []) => runQuery(sql, params, { appVersionsById: appVersions, events: eventStore }))
  })

  it('records one incompatible event on a default-channel version change (Case B)', async () => {
    const response = await post(updatePayload(channelRecord({ version: 700 }), channelRecord({ version: 600 })))

    expect(response.status).toBe(200)
    expect(eventStore).toHaveLength(1)
    expect(eventStore[0]).toMatchObject({
      app_id: 'com.test.app',
      org_id: 'org-1',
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

  describe('channel update strategy', () => {
    const open = () => eventStore.filter(e => e.resolved_at == null)
    const gated = () => eventStore.filter(e => e.resolution_kind === 'strategy_gated')

    it('stores a gated break resolved, then raises it when a looser strategy exposes it', async () => {
      // Under `major`, 6.0.0 -> 7.0.0 is expected: stored resolved, nothing open.
      await post(updatePayload(channelRecord({ version: 700, disable_auto_update: 'major' }), channelRecord({ version: 600, disable_auto_update: 'major' })))
      expect(open()).toHaveLength(0)
      expect(gated()).toHaveLength(1)
      expect(gated()[0]).toMatchObject({ current_version_id: 700, previous_version_id: 600, resolution_note: 'Expected: the update strategy keeps 7.0.0 away from store builds made for 6.0.0.' })

      // Dropping the strategy exposes 7.0.0 to store builds made for 6.0.0.
      await post(updatePayload(
        channelRecord({ version: 700, disable_auto_update: 'none', updated_at: 't2' }),
        channelRecord({ version: 700, disable_auto_update: 'major' }),
      ))
      expect(open()).toHaveLength(1)
      expect(open()[0]).toMatchObject({ current_version_id: 700, previous_version_id: 600, change_occurred_at: 't2' })

      // Back to major and loose again: the open transition is not raised twice.
      await post(updatePayload(
        channelRecord({ version: 700, disable_auto_update: 'major', updated_at: 't3' }),
        channelRecord({ version: 700, disable_auto_update: 'none' }),
      ))
      await post(updatePayload(
        channelRecord({ version: 700, disable_auto_update: 'none', updated_at: 't4' }),
        channelRecord({ version: 700, disable_auto_update: 'major' }),
      ))
      expect(open()).toHaveLength(1)
    })

    it('finds the gated baseline behind a native-identical successor when the strategy loosens', async () => {
      // 6.0.0 -> 7.0.0 (gated by major) -> 7.0.1 (same natives as 7.0.0).
      appVersions[710] = { id: 710, name: '7.0.1', native_packages: PKG_V7 }
      try {
        await post(updatePayload(channelRecord({ version: 700, disable_auto_update: 'major' }), channelRecord({ version: 600, disable_auto_update: 'major' })))
        await post(updatePayload(channelRecord({ version: 710, disable_auto_update: 'major', updated_at: 't2' }), channelRecord({ version: 700, disable_auto_update: 'major' })))
        expect(open()).toHaveLength(0)
        await post(updatePayload(
          channelRecord({ version: 710, disable_auto_update: 'none', updated_at: 't3' }),
          channelRecord({ version: 710, disable_auto_update: 'major' }),
        ))
        expect(open()).toHaveLength(1)
        expect(open()[0]).toMatchObject({ current_version_id: 710, previous_version_id: 600, previous_version_name: '6.0.0' })
      }
      finally {
        delete appVersions[710]
      }
    })

    it('raises a gated break when a later bundle reaches those store builds', async () => {
      // Under major: 6.0.0 -> 7.0.0 is gated. Then 6.1.0 ships 7.0.0's natives:
      // it matches 7.0.0 but reaches store builds made for 6.0.0.
      appVersions[720] = { id: 720, name: '6.1.0', native_packages: PKG_V7 }
      try {
        await post(updatePayload(channelRecord({ version: 700, disable_auto_update: 'major' }), channelRecord({ version: 600, disable_auto_update: 'major' })))
        await post(updatePayload(channelRecord({ version: 720, disable_auto_update: 'major', updated_at: 't2' }), channelRecord({ version: 700, disable_auto_update: 'major' })))
        expect(open()).toHaveLength(1)
        expect(open()[0]).toMatchObject({ current_version_id: 720, previous_version_id: 600, previous_version_name: '6.0.0' })
      }
      finally {
        delete appVersions[720]
      }
    })

    it('rechecks a gated default-channel switch when the new default loosens its strategy', async () => {
      // Channel 101 takes over the default from a channel serving 6.0.0, with 7.0.0 under major.
      demotedChannel = { id: 55, version: 600, disable_auto_update: 'none' }
      await post(updatePayload(
        channelRecord({ version: 700, disable_auto_update: 'major' }),
        channelRecord({ version: 700, disable_auto_update: 'major', public: false }),
      ))
      expect(open()).toHaveLength(0)
      expect(gated()[0]).toMatchObject({ source: 'default_channel_changed', previous_version_id: 600 })

      demotedChannel = null
      await post(updatePayload(
        channelRecord({ version: 700, disable_auto_update: 'none', updated_at: 't2' }),
        channelRecord({ version: 700, disable_auto_update: 'major' }),
      ))
      expect(open()).toHaveLength(1)
      expect(open()[0]).toMatchObject({ current_version_id: 700, previous_version_id: 600 })
    })

    it('carries another channel\'s gated baseline across a native-compatible default switch', async () => {
      // Channel 55 served 6.0.0 -> 7.0.0 under major: stored gated.
      eventStore.push({ id: 1, org_id: 'org-1', app_id: 'com.test.app', source: 'default_channel_version_changed', platform: 'ios', channel_id: 55, channel_name: 'old-default', current_version_id: 700, current_version_name: '7.0.0', previous_version_id: 600, previous_version_name: '6.0.0', offenders: ['@capacitor/core'], change_occurred_at: 't0', resolved_at: 't0', resolved_by: null, resolution_kind: 'strategy_gated', resolution_note: 'x' })
      // Channel 101 takes over with no strategy and 7.0.1 (same natives as 7.0.0).
      appVersions[710] = { id: 710, name: '7.0.1', native_packages: PKG_V7 }
      demotedChannel = { id: 55, version: 700, disable_auto_update: 'major' }
      try {
        await post(updatePayload(
          channelRecord({ version: 710, updated_at: 't2' }),
          channelRecord({ version: 710, public: false }),
        ))
        expect(open()).toHaveLength(1)
        expect(open()[0]).toMatchObject({ channel_id: 101, current_version_id: 710, previous_version_id: 600, source: 'default_channel_changed' })
      }
      finally {
        delete appVersions[710]
      }
    })

    it('raises every gated baseline a looser strategy exposes, not only the newest', async () => {
      const core = { name: '@capacitor/core', version: '6.0.0' }
      const camera = { name: '@capacitor/camera', version: '6.0.0' }
      const geo = { name: '@capacitor/geolocation', version: '6.0.0' }
      appVersions[100] = { id: 100, name: '1.0.0', native_packages: [core] }
      appVersions[200] = { id: 200, name: '2.0.0', native_packages: [core, camera] }
      appVersions[300] = { id: 300, name: '3.0.0', native_packages: [core, camera, geo] }
      try {
        await post(updatePayload(channelRecord({ version: 200, disable_auto_update: 'major' }), channelRecord({ version: 100, disable_auto_update: 'major' })))
        await post(updatePayload(channelRecord({ version: 300, disable_auto_update: 'major', updated_at: 't2' }), channelRecord({ version: 200, disable_auto_update: 'major' })))
        expect(open()).toHaveLength(0)
        await post(updatePayload(
          channelRecord({ version: 300, disable_auto_update: 'none', updated_at: 't3' }),
          channelRecord({ version: 300, disable_auto_update: 'major' }),
        ))
        expect(open().map(e => e.previous_version_id).sort()).toEqual([100, 200])
      }
      finally {
        delete appVersions[100]
        delete appVersions[200]
        delete appVersions[300]
      }
    })

    it('rechecks gated baselines even when the previous bundle raises its own event', async () => {
      const core = { name: '@capacitor/core', version: '6.0.0' }
      const camera = { name: '@capacitor/camera', version: '6.0.0' }
      const geo = { name: '@capacitor/geolocation', version: '6.0.0' }
      appVersions[100] = { id: 100, name: '1.0.0', native_packages: [core] }
      appVersions[200] = { id: 200, name: '2.0.0', native_packages: [core, camera] }
      appVersions[300] = { id: 300, name: '3.0.0', native_packages: [core, camera, geo] }
      try {
        await post(updatePayload(channelRecord({ version: 200, disable_auto_update: 'major' }), channelRecord({ version: 100, disable_auto_update: 'major' })))
        // New bundle and looser strategy at once: raises against 2.0.0 and the gated 1.0.0.
        await post(updatePayload(
          channelRecord({ version: 300, disable_auto_update: 'none', updated_at: 't2' }),
          channelRecord({ version: 200, disable_auto_update: 'major' }),
        ))
        expect(open().map(e => e.previous_version_id).sort()).toEqual([100, 200])
      }
      finally {
        delete appVersions[100]
        delete appVersions[200]
        delete appVersions[300]
      }
    })

    it('raises a gated break when the bundle\'s minimum update version is lowered', async () => {
      appVersions[700] = { ...appVersions[700], min_update_version: '7.0.0' }
      try {
        // version_number with minimum 7.0.0 keeps 7.0.0 off store builds made for 6.0.0.
        await post(updatePayload(channelRecord({ version: 700, disable_auto_update: 'version_number' }), channelRecord({ version: 600, disable_auto_update: 'version_number' })))
        expect(open()).toHaveLength(0)
        expect(gated()).toHaveLength(1)

        // Lowering the minimum to 6.0.0 lets 7.0.0 reach those store builds.
        appVersions[700] = { ...appVersions[700], min_update_version: '6.0.0' }
        // The channel row itself is unchanged (same updated_at as the gated transition).
        minRecheckChannels = [channelRecord({ version: 700, disable_auto_update: 'version_number' })]
        const context = { get: () => 'request-id', env: {} } as any
        const edit = { id: 700, app_id: 'com.test.app', min_update_version: '6.0.0', updated_at: 'bundle-edit' }
        await recheckCompatibilityAfterMinUpdateChange(context, edit, '7.0.0')
        expect(open()).toHaveLength(1)
        expect(open()[0]).toMatchObject({ current_version_id: 700, previous_version_id: 600, change_occurred_at: 'bundle-edit' })
        // A redelivery of the same edit does not add a row.
        await recheckCompatibilityAfterMinUpdateChange(context, edit, '7.0.0')
        expect(eventStore).toHaveLength(2)
      }
      finally {
        appVersions[700] = { id: 700, name: '7.0.0', native_packages: PKG_V7 }
      }
    })

    it('pages through every gated baseline, not only the newest ones', async () => {
      // The oldest gated pair (7.0.0 vs 6.0.0) sits behind 120 newer ones,
      // some of them pointing at purged bundles.
      await post(updatePayload(channelRecord({ version: 700, disable_auto_update: 'major' }), channelRecord({ version: 600, disable_auto_update: 'major' })))
      for (let n = 0; n < 120; n++) {
        const id = 5000 + n
        if (n % 3 !== 0)
          appVersions[id] = { id, name: `7.0.${n + 10}`, native_packages: PKG_V7 }
        eventStore.push({ id: eventStore.length + 1, org_id: 'org-1', app_id: 'com.test.app', source: 'default_channel_version_changed', platform: 'ios', channel_id: 101, channel_name: 'production', current_version_id: 700, current_version_name: '7.0.0', previous_version_id: id, previous_version_name: `7.0.${n + 10}`, offenders: [], change_occurred_at: `g${n}`, resolved_at: 'now', resolved_by: null, resolution_kind: 'strategy_gated', resolution_note: 'x' })
      }
      try {
        await post(updatePayload(
          channelRecord({ version: 700, disable_auto_update: 'none', updated_at: 't2' }),
          channelRecord({ version: 700, disable_auto_update: 'major' }),
        ))
        expect(open()).toHaveLength(1)
        expect(open()[0]).toMatchObject({ current_version_id: 700, previous_version_id: 600 })
      }
      finally {
        for (let n = 0; n < 120; n++)
          delete appVersions[5000 + n]
      }
    })

    it('rechecks a gated baseline from its snapshot after the baseline bundle is purged', async () => {
      await post(updatePayload(channelRecord({ version: 700, disable_auto_update: 'major' }), channelRecord({ version: 600, disable_auto_update: 'major' })))
      expect(gated()[0].previous_native_packages).toEqual(PKG_V6)
      // 6.0.0 is purged (delete_old_deleted_versions): only the snapshot is left.
      const purged = appVersions[600]
      delete appVersions[600]
      try {
        await post(updatePayload(
          channelRecord({ version: 700, disable_auto_update: 'none', updated_at: 't2' }),
          channelRecord({ version: 700, disable_auto_update: 'major' }),
        ))
        expect(open()).toHaveLength(1)
        expect(open()[0]).toMatchObject({ current_version_id: 700, previous_version_id: 600, previous_version_name: '6.0.0' })
      }
      finally {
        appVersions[600] = purged
      }
    })

    it('does not raise a rollback after a strategy-gated change while the downgrade guard is on', async () => {
      const guarded = { disable_auto_update: 'major', disable_auto_update_under_native: true }
      await post(updatePayload(channelRecord({ version: 700, ...guarded }), channelRecord({ version: 600, ...guarded })))
      expect(gated()).toHaveLength(1)
      // Back to 6.0.0: 7.x store builds are refused by the guard, 6.x builds are home again.
      await post(updatePayload(channelRecord({ version: 600, ...guarded, updated_at: 't2' }), channelRecord({ version: 700, ...guarded })))
      expect(open()).toHaveLength(0)
      // Suppressed, not stored as a resolved mirror event.
      expect(eventStore).toHaveLength(1)
    })

    it('does not raise an open transition twice when newer gated rows fill the revert history', async () => {
      await post(updatePayload(channelRecord({ version: 700, disable_auto_update: 'major' }), channelRecord({ version: 600, disable_auto_update: 'major' })))
      await post(updatePayload(channelRecord({ version: 700, disable_auto_update: 'none', updated_at: 't2' }), channelRecord({ version: 700, disable_auto_update: 'major' })))
      expect(open()).toHaveLength(1)
      // 210 newer gated rows on the channel push the open row out of the bounded history.
      for (let n = 0; n < 210; n++)
        eventStore.push({ id: eventStore.length + 1, org_id: 'org-1', app_id: 'com.test.app', source: 'default_channel_version_changed', platform: 'ios', channel_id: 101, channel_name: 'production', current_version_id: 9000 + n, current_version_name: `9.0.${n}`, previous_version_id: 8000 + n, previous_version_name: `8.0.${n}`, offenders: [], change_occurred_at: `g${n}`, resolved_at: 'now', resolved_by: null, resolution_kind: 'strategy_gated', resolution_note: 'x' })
      await post(updatePayload(channelRecord({ version: 700, disable_auto_update: 'major', updated_at: 't3' }), channelRecord({ version: 700, disable_auto_update: 'none' })))
      await post(updatePayload(channelRecord({ version: 700, disable_auto_update: 'none', updated_at: 't4' }), channelRecord({ version: 700, disable_auto_update: 'major' })))
      expect(open()).toHaveLength(1)
    })

    it('auto-resolves an exposed event from the snapshot once its baseline bundle is purged', async () => {
      await post(updatePayload(channelRecord({ version: 700, disable_auto_update: 'major' }), channelRecord({ version: 600, disable_auto_update: 'major' })))
      await post(updatePayload(channelRecord({ version: 700, disable_auto_update: 'none', updated_at: 't2' }), channelRecord({ version: 700, disable_auto_update: 'major' })))
      expect(open()).toHaveLength(1)
      const exposed = open()[0]
      const purged = appVersions[600]
      delete appVersions[600]
      appVersions[650] = { id: 650, name: '6.0.1', native_packages: PKG_V6 }
      try {
        // 6.0.1 ships 6.0.0's natives again: the 7.0.0 vs 6.0.0 event clears from the snapshot.
        await post(updatePayload(channelRecord({ version: 650, updated_at: 't3' }), channelRecord({ version: 700 })))
        expect(exposed.resolution_kind).toBe('auto_compatible')
        // (6.0.1 vs 7.0.0 is a new, separate incompatibility.)
        expect(open().map(e => `${e.current_version_id}<-${e.previous_version_id}`)).toEqual(['650<-700'])
      }
      finally {
        appVersions[600] = purged
        delete appVersions[650]
      }
    })

    it('still stores the direct event when the gated-baseline scan fails', async () => {
      const route = pgQuery.getMockImplementation()!
      pgQuery.mockImplementation(async (sql: string, params: any[] = []) => {
        if (sql.includes('GROUP BY platform, previous_version_id'))
          throw new Error('replica timeout')
        return route(sql, params)
      })
      // No strategy: 6.0.0 -> 7.0.0 is raised directly; the failed scan only skips exposure rechecks.
      await post(updatePayload(channelRecord({ version: 700 }), channelRecord({ version: 600 })))
      expect(open()).toHaveLength(1)
      expect(open()[0]).toMatchObject({ current_version_id: 700, previous_version_id: 600 })
    })

    it('stores a version_number gated event open when the minimum drops during the pass', async () => {
      appVersions[700] = { ...appVersions[700], min_update_version: '7.0.0' }
      const route = pgQuery.getMockImplementation()!
      pgQuery.mockImplementation(async (sql: string, params: any[] = []) => {
        // A concurrent bundle edit lowers the minimum after the decision, before the locked re-read.
        if (sql.includes('FOR SHARE OF ch, av'))
          appVersions[700] = { ...appVersions[700], min_update_version: '6.0.0' }
        return route(sql, params)
      })
      try {
        await post(updatePayload(channelRecord({ version: 700, disable_auto_update: 'version_number' }), channelRecord({ version: 600, disable_auto_update: 'version_number' })))
        expect(gated()).toHaveLength(0)
        expect(open()).toHaveLength(1)
        expect(open()[0]).toMatchObject({ current_version_id: 700, previous_version_id: 600 })
      }
      finally {
        appVersions[700] = { id: 700, name: '7.0.0', native_packages: PKG_V7 }
      }
    })

    it('stores a gated event open when the strategy is loosened concurrently', async () => {
      const route = pgQuery.getMockImplementation()!
      pgQuery.mockImplementation(async (sql: string, params: any[] = []) => {
        // A concurrent strategy change to none committed before the locked re-read.
        if (sql.includes('FOR SHARE OF ch, av'))
          channelRows[101] = { ...channelRows[101], disable_auto_update: 'none' }
        return route(sql, params)
      })
      await post(updatePayload(channelRecord({ version: 700, disable_auto_update: 'major' }), channelRecord({ version: 600, disable_auto_update: 'major' })))
      expect(gated()).toHaveLength(0)
      expect(open()).toHaveLength(1)
      expect(open()[0]).toMatchObject({ current_version_id: 700, previous_version_id: 600 })
    })

    it('does not recheck store builds that already received the previous bundle', async () => {
      // No strategy: 6.0.0 builds got 7.0.0 (raised then). 7.0.1 matches 7.0.0.
      appVersions[710] = { id: 710, name: '7.0.1', native_packages: PKG_V7 }
      try {
        await post(updatePayload(channelRecord({ version: 700 }), channelRecord({ version: 600 })))
        await post(updatePayload(channelRecord({ version: 710, updated_at: 't2' }), channelRecord({ version: 700 })))
        expect(eventStore).toHaveLength(1)
        expect(eventStore[0]).toMatchObject({ current_version_id: 700, previous_version_id: 600 })
      }
      finally {
        delete appVersions[710]
      }
    })

    it('raises nothing when a strategy change still keeps the bundle off older store builds', async () => {
      await post(updatePayload(channelRecord({ version: 700, disable_auto_update: 'major' }), channelRecord({ version: 600, disable_auto_update: 'major' })))
      await post(updatePayload(
        channelRecord({ version: 700, disable_auto_update: 'minor', updated_at: 't2' }),
        channelRecord({ version: 700, disable_auto_update: 'major' }),
      ))
      expect(open()).toHaveLength(0)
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

    // Someone (auto-resolve or manual accept) resolves the row out of band.
    Object.assign(eventStore[0], {
      resolved_at: '2026-06-03T00:00:00.000Z',
      resolved_by: 'user-9',
      resolution_kind: 'accepted',
      resolution_note: 'reviewed',
    })

    // A redelivery of the same webhook re-upserts the payload columns but must
    // NOT clobber the resolution columns (they are absent from the insert).
    await post(payload)

    expect(eventStore).toHaveLength(1)
    expect(eventStore[0]).toMatchObject({
      resolved_at: '2026-06-03T00:00:00.000Z',
      resolved_by: 'user-9',
      resolution_kind: 'accepted',
      resolution_note: 'reviewed',
    })
  })

  it('creates a NEW unresolved row when the same transition re-occurs later', async () => {
    await post(updatePayload(channelRecord({ version: 700 }), channelRecord({ version: 600 })))
    expect(eventStore).toHaveLength(1)

    // The first occurrence gets resolved (auto-resolve or manual accept).
    Object.assign(eventStore[0], {
      resolved_at: '2026-06-03T00:00:00.000Z',
      resolved_by: 'user-9',
      resolution_kind: 'accepted',
      resolution_note: 'reviewed',
    })

    // The SAME bundle pair goes live again later — a new channel update, so a
    // new `updated_at` (the occurrence identity in the dedup key). It must
    // create a fresh unresolved row instead of being absorbed by the resolved
    // first occurrence.
    await post(updatePayload(
      channelRecord({ version: 700, updated_at: 't2' }),
      channelRecord({ version: 600, updated_at: 't' }),
    ))

    expect(eventStore).toHaveLength(2)
    expect(eventStore[0].resolution_kind).toBe('accepted')
    expect(eventStore[1].resolved_at).toBeNull()
    expect(eventStore[1].change_occurred_at).toBe('t2')
  })

  it('records no event when the version change is OTA-compatible', async () => {
    // 6.0.0 -> 6.0.0 (same packages): compatible, no event. Use a distinct
    // current bundle id so it is treated as a real change but still compatible.
    appVersions[650] = { id: 650, name: '6.0.1', native_packages: PKG_V6 }
    const response = await post(updatePayload(channelRecord({ version: 650 }), channelRecord({ version: 600 })))

    expect(response.status).toBe(200)
    expect(eventStore).toHaveLength(0)
  })

  it('fans out one event per default platform (ios + android, not electron)', async () => {
    const platforms = { ios: true, android: true, electron: false }
    const response = await post(updatePayload(
      channelRecord({ version: 700, ...platforms }),
      channelRecord({ version: 600, ...platforms }),
    ))

    expect(response.status).toBe(200)
    expect(eventStore).toHaveLength(2)
    expect(eventStore.map(e => e.platform).sort()).toEqual(['android', 'ios'])
    expect(eventStore.some(e => e.platform === 'electron')).toBe(false)
  })

  it('auto-resolves an unresolved event when the default reverts to a compatible bundle', async () => {
    // The reverted default (id 800) ships v6 packages, compatible with baseline 600.
    appVersions[800] = { id: 800, name: '6.0.1', native_packages: PKG_V6 }

    // Seed one open ios event raised earlier (baseline 600 -> incompatible 700).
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

    // oldRecord version equals record version -> no NEW event is created; only the
    // auto-resolve path runs against the now-compatible default (800).
    const response = await post(updatePayload(
      channelRecord({ version: 800 }),
      channelRecord({ version: 800 }),
    ))

    expect(response.status).toBe(200)
    expect(eventStore).toHaveLength(1)
    expect(eventStore[0].resolved_at).not.toBeNull()
    expect(eventStore[0].resolution_kind).toBe('auto_compatible')
    expect(eventStore[0].resolved_by).toBeNull()
  })
})
