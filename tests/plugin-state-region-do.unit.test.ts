import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { Hono } from 'hono'
import { afterEach, describe, expect, it, vi } from 'vitest'
import pluginWorker, { PluginStateRegion } from '../cloudflare_workers/plugin/index.ts'
import {
  deletePluginStateRegionApp,
  deletePluginStateRegionDocs,
  derivePluginStateRegionCode,
  getPluginStateRegionStub,
  isPluginStateRegionDoEnabled,
  isRevisionAtLeast,
  locationHintForRegion,
  PLUGIN_STATE_REGION_DO_LRU_MAX_BYTES,
  PLUGIN_STATE_REGION_DO_LRU_MAX_ENTRIES,
  PLUGIN_STATE_REGION_DO_MAX_ENTRY_BYTES,
  PLUGIN_STATE_REGION_DO_TTL_MS,
  PLUGIN_STATE_REGION_SHARDS,
  PLUGIN_STATE_REGION_SYNC_PATH,
  pluginStateRegionDoName,
  pluginStateRegionShard,
  putPluginStateRegionDocs,
  readPluginStateRegionDoc,
  REGION_TO_LOCATION_HINT,
} from '../supabase/functions/_backend/plugin_runtime/utils/pluginStateRegionDo.ts'

interface SqlStoredRow {
  cache_key: string
  app_id: string
  revision: string | null
  body: string
  updated_at: number
}

function createFakeSqlStorage(options: { hasAppIdColumn?: boolean } = {}) {
  const rows = new Map<string, SqlStoredRow>()
  const columns = options.hasAppIdColumn === false
    ? ['cache_key', 'revision', 'body', 'updated_at']
    : ['cache_key', 'app_id', 'revision', 'body', 'updated_at']
  const exec = vi.fn((query: string, ...bindings: unknown[]) => {
    const normalized = query.trim().replace(/\s+/g, ' ').toUpperCase()
    if (normalized.startsWith('CREATE TABLE IF NOT EXISTS PLUGIN_STATE_DOCS'))
      return { toArray: () => [] }
    if (normalized.startsWith('PRAGMA TABLE_INFO(PLUGIN_STATE_DOCS)'))
      return { toArray: () => columns.map(name => ({ name })) }
    if (normalized.startsWith('ALTER TABLE PLUGIN_STATE_DOCS ADD COLUMN APP_ID')) {
      if (!columns.includes('app_id'))
        columns.push('app_id')
      return { toArray: () => [] }
    }
    if (normalized.startsWith('CREATE INDEX IF NOT EXISTS IDX_PLUGIN_STATE_DOCS_APP_ID'))
      return { toArray: () => [] }
    if (normalized.startsWith('SELECT CACHE_KEY, APP_ID, REVISION, BODY, UPDATED_AT FROM PLUGIN_STATE_DOCS WHERE CACHE_KEY = ?')) {
      const row = rows.get(String(bindings[0]))
      return { toArray: () => row ? [{ ...row }] : [] }
    }
    if (normalized.startsWith('SELECT REVISION, UPDATED_AT FROM PLUGIN_STATE_DOCS WHERE CACHE_KEY = ?')) {
      const row = rows.get(String(bindings[0]))
      return { toArray: () => row ? [{ revision: row.revision, updated_at: row.updated_at }] : [] }
    }
    if (normalized.startsWith('SELECT REVISION FROM PLUGIN_STATE_DOCS WHERE CACHE_KEY = ?')) {
      const row = rows.get(String(bindings[0]))
      return { toArray: () => row ? [{ revision: row.revision }] : [] }
    }
    if (normalized.startsWith('INSERT OR REPLACE INTO PLUGIN_STATE_DOCS')) {
      const [cacheKey, appId, revision, body, updatedAt] = bindings as [string, string, string | null, string, number]
      rows.set(cacheKey, { cache_key: cacheKey, app_id: appId, revision, body, updated_at: updatedAt })
      return { toArray: () => [] }
    }
    if (normalized.startsWith('DELETE FROM PLUGIN_STATE_DOCS WHERE CACHE_KEY = ?')) {
      rows.delete(String(bindings[0]))
      return { toArray: () => [] }
    }
    if (normalized.startsWith('SELECT CACHE_KEY FROM PLUGIN_STATE_DOCS WHERE APP_ID = ?')) {
      const appId = String(bindings[0])
      const matches = [...rows.values()]
        .filter(row => row.app_id === appId)
        .map(row => ({ cache_key: row.cache_key }))
      return { toArray: () => matches }
    }
    if (normalized.startsWith('DELETE FROM PLUGIN_STATE_DOCS WHERE APP_ID = ?')) {
      const appId = String(bindings[0])
      for (const [key, row] of rows.entries()) {
        if (row.app_id === appId)
          rows.delete(key)
      }
      return { toArray: () => [] }
    }
    throw new Error(`Unexpected SQL query in test harness: ${query}`)
  })
  return { rows, sql: { exec } }
}

function createDoNamespace() {
  const shards = new Map<string, PluginStateRegion>()
  const sqlStores = new Map<string, ReturnType<typeof createFakeSqlStorage>>()
  const getCalls: Array<{ name: string, options: unknown }> = []

  const ns = {
    idFromName: vi.fn((name: string) => name),
    get: vi.fn((id: unknown, options?: { locationHint?: string }) => {
      const name = String(id)
      getCalls.push({ name, options })
      let instance = shards.get(name)
      if (!instance) {
        const store = createFakeSqlStorage()
        sqlStores.set(name, store)
        instance = new PluginStateRegion({ storage: { sql: store.sql } } as any, {})
        shards.set(name, instance)
      }
      return {
        fetch: (input: RequestInfo | URL, init?: RequestInit) => {
          const request = input instanceof Request ? input : new Request(String(input), init)
          return instance!.fetch(request)
        },
      }
    }),
  }

  return { ns, shards, sqlStores, getCalls }
}

describe('PluginStateRegion Durable Object & helpers', () => {
  afterEach(() => {
    vi.unstubAllEnvs()
    vi.restoreAllMocks()
  })

  it('contains zero timers, alarms, sockets, or outbound background calls inside PluginStateRegion', () => {
    const sourcePath = resolve(import.meta.dirname, '../cloudflare_workers/plugin/plugin_state_region_do.ts')
    const rawSource = readFileSync(sourcePath, 'utf8')
    // Strip comments and the DO's own `async fetch(...)` entrypoint signature before scanning.
    const codeOnly = rawSource
      .replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, '')
      .replace(/\basync\s+fetch\s*\(/g, 'async handleFetch(')
    expect(codeOnly).not.toMatch(/\bsetTimeout\s*\(|\bsetInterval\s*\(|\bAbortSignal\.timeout\s*\(|\bsetAlarm\s*\(|\bwaitUntil\s*\(|\bbackgroundTask\s*\(|\bfetch\s*\(/)
  })

  it('routes app ids deterministically across 16 shards and maps all 9 region locationHints', () => {
    const shards = new Set<number>()
    for (let i = 0; i < 200; i++) {
      const appId = `com.example.app${i}`
      const shard = pluginStateRegionShard(appId)
      expect(shard).toBeGreaterThanOrEqual(0)
      expect(shard).toBeLessThan(PLUGIN_STATE_REGION_SHARDS)
      expect(shard).toBe(pluginStateRegionShard(appId))
      shards.add(shard)
    }
    expect(shards.size).toBe(PLUGIN_STATE_REGION_SHARDS)

    expect(derivePluginStateRegionCode('capgo_plugin-eu-prod')).toBe('eu')
    expect(derivePluginStateRegionCode('capgo_plugin-na-prod')).toBe('na')
    expect(derivePluginStateRegionCode('capgo_plugin-eu-preprod')).toBe('eu')
    expect(derivePluginStateRegionCode('capgo_plugin-local')).toBe('local')
    expect(derivePluginStateRegionCode('capgo_plugin-alpha')).toBe('eu')
    expect(derivePluginStateRegionCode(undefined)).toBe('eu')

    const expectedHints: Record<string, string> = {
      eu: 'weur',
      na: 'enam',
      sa: 'sam',
      oc: 'oc',
      as: 'apac',
      hk: 'apac',
      jp: 'apac',
      af: 'afr',
      me: 'me',
    }
    expect(REGION_TO_LOCATION_HINT).toEqual(expectedHints)
    for (const [region, hint] of Object.entries(expectedHints))
      expect(locationHintForRegion(region)).toBe(hint)
    expect(locationHintForRegion('local')).toBe('weur')
    expect(locationHintForRegion('unknown')).toBe('weur')
    expect(pluginStateRegionDoName('na', 7)).toBe('ps-region:na:7')
  })

  it('persists documents in SQLite across fresh DO instances, enforces monotonic revisions, and evicts bounded LRU', async () => {
    const store = createFakeSqlStorage()
    const first = new PluginStateRegion({ storage: { sql: store.sql } } as any, {})

    expect(first.putDocs([
      { cacheKey: 'ps1:a:com.example.app', revision: '10', body: '{"v":{"ok":1}}' },
    ])).toEqual({ stored: 1, skippedStale: 0, skippedOversize: 0 })

    // Lower revision is skipped; equal or higher overwrites.
    expect(first.putDocs([
      { cacheKey: 'ps1:a:com.example.app', revision: '9', body: '{"v":{"ok":0}}' },
      { cacheKey: 'ps1:a:com.example.app', revision: null, body: '{"v":{"ok":0}}' },
    ])).toEqual({ stored: 0, skippedStale: 2, skippedOversize: 0 })

    expect(first.putDocs([
      { cacheKey: 'ps1:a:com.example.app', revision: '10', body: '{"v":{"ok":10}}' },
      { cacheKey: 'ps1:a:com.example.app', revision: '11', body: '{"v":{"ok":11}}' },
    ])).toEqual({ stored: 2, skippedStale: 0, skippedOversize: 0 })

    // New DO instance with empty in-memory LRU reads back persisted SQLite state.
    const restarted = new PluginStateRegion({ storage: { sql: store.sql } } as any, {})
    expect(restarted.getDoc('ps1:a:com.example.app')).toMatchObject({
      cacheKey: 'ps1:a:com.example.app',
      revision: '11',
      body: '{"v":{"ok":11}}',
    })
    // Second read hits the LRU without touching SQLite again.
    const callsBeforeHit = store.sql.exec.mock.calls.length
    expect(restarted.getDoc('ps1:a:com.example.app')?.body).toBe('{"v":{"ok":11}}')
    expect(store.sql.exec.mock.calls.length).toBe(callsBeforeHit)

    // Large BigInt generation ordering works numerically (e.g. "9" < "10").
    expect(isRevisionAtLeast('10', '9')).toBe(true)
    expect(isRevisionAtLeast('9', '10')).toBe(false)
    expect(isRevisionAtLeast('5', null)).toBe(true)
    expect(isRevisionAtLeast(null, '5')).toBe(false)

    // Entry cap (> 1.5 MiB) skips DO storage without throwing.
    const oversized = 'x'.repeat(PLUGIN_STATE_REGION_DO_MAX_ENTRY_BYTES + 1)
    expect(restarted.putDocs([{ cacheKey: 'ps1:m:big', revision: '1', body: oversized }])).toEqual({
      stored: 0,
      skippedStale: 0,
      skippedOversize: 1,
    })
    expect(restarted.getDoc('ps1:m:big')).toBeNull()

    // Bounded LRU entry count + byte budget still reads evicted items cleanly from SQLite.
    const bulk = Array.from({ length: PLUGIN_STATE_REGION_DO_LRU_MAX_ENTRIES + 20 }, (_, idx) => ({
      cacheKey: `ps1:v:item-${idx}`,
      revision: '1',
      body: `{"v":${idx}}`,
    }))
    expect(restarted.putDocs(bulk)).toMatchObject({ stored: bulk.length, skippedStale: 0, skippedOversize: 0 })
    expect(restarted.getDoc('ps1:v:item-0')?.body).toBe('{"v":0}')

    // Byte cap eviction check using ~1 MiB entries over 8 MiB budget.
    const bigChunk = 'y'.repeat(1_048_576)
    const byteCount = Math.ceil(PLUGIN_STATE_REGION_DO_LRU_MAX_BYTES / 1_048_576) + 2
    for (let i = 0; i < byteCount; i++) {
      restarted.putDocs([{ cacheKey: `ps1:m:chunk-${i}`, revision: '1', body: bigChunk }])
    }
    expect(restarted.getDoc('ps1:m:chunk-0')?.body).toBe(bigChunk)

    // Deletes remove from both SQLite and LRU.
    expect(restarted.deleteDocs(['ps1:a:com.example.app', 'ps1:a:missing'])).toEqual({ deleted: 1 })
    expect(restarted.getDoc('ps1:a:com.example.app')).toBeNull()
  })

  it('handles HTTP routes cleanly and fails open on DO error or 50ms timeout', async () => {
    const { ns, getCalls } = createDoNamespace()
    const app = new Hono()
    app.get('/test', async (c) => {
      const enabled = isPluginStateRegionDoEnabled(c)
      const stub = getPluginStateRegionStub(c, 'com.example.app')
      const putRes = await putPluginStateRegionDocs(c, 'com.example.app', [
        { cacheKey: 'k1', revision: '2', body: '{"v":2}' },
        { cacheKey: 'k-big', revision: '2', body: 'z'.repeat(PLUGIN_STATE_REGION_DO_MAX_ENTRY_BYTES + 1) },
      ])
      const readRes = await readPluginStateRegionDoc(c, 'com.example.app', 'k1')
      const delRes = await deletePluginStateRegionDocs(c, 'com.example.app', ['k1'])
      const afterDel = await readPluginStateRegionDoc(c, 'com.example.app', 'k1')
      return c.json({ enabled, hasStub: Boolean(stub), putRes, readRes, delRes, afterDel })
    })

    const res = await app.request('/test', undefined, {
      ENV_NAME: 'capgo_plugin-na-prod',
      PLUGIN_STATE_REGION_DO: ns,
    })
    expect(await res.json()).toEqual({
      enabled: true,
      hasStub: true,
      putRes: { stored: 1, skippedStale: 0, skippedOversize: 1 },
      readRes: { revision: '2', body: '{"v":2}', updatedAt: expect.any(Number) },
      delRes: { deleted: 1 },
      afterDel: null,
    })
    expect(getCalls[0]).toEqual({
      name: `ps-region:na:${pluginStateRegionShard('com.example.app')}`,
      options: { locationHint: 'enam' },
    })

    // Switch off via PLUGIN_STATE_REGION_DO_ENABLED=off and PLUGIN_STATE_REGION_DO=off.
    const disabledApp = new Hono()
    disabledApp.get('/check', c => c.json({
      enabled: isPluginStateRegionDoEnabled(c),
      stub: getPluginStateRegionStub(c, 'com.example.app'),
    }))
    expect(await (await disabledApp.request('/check', undefined, {
      PLUGIN_STATE_REGION_DO: ns,
      PLUGIN_STATE_REGION_DO_ENABLED: 'off',
    })).json()).toEqual({ enabled: false, stub: null })
    expect(await (await disabledApp.request('/check', undefined, {
      PLUGIN_STATE_REGION_DO: 'off',
    })).json()).toEqual({ enabled: false, stub: null })

    // Fail open on DO fetch throw and timeout.
    const throwingNs = {
      idFromName: (name: string) => name,
      get: () => ({ fetch: async () => { throw new Error('DO unreachable') } }),
    }
    const timeoutNs = {
      idFromName: (name: string) => name,
      get: () => ({
        fetch: (_input: RequestInfo | URL, init?: RequestInit) => new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => reject(new Error('aborted')))
        }),
      }),
    }
    const readApp = new Hono()
    readApp.get('/read', async c => c.json({ doc: await readPluginStateRegionDoc(c, 'com.example.app', 'k1', 15) }))
    expect(await (await readApp.request('/read', undefined, { PLUGIN_STATE_REGION_DO: throwingNs })).json()).toEqual({ doc: null })
    expect(await (await readApp.request('/read', undefined, { PLUGIN_STATE_REGION_DO: timeoutNs })).json()).toEqual({ doc: null })

    // Direct DO HTTP validation checks.
    const store = createFakeSqlStorage()
    const doInstance = new PluginStateRegion({ storage: { sql: store.sql } } as any, {})
    expect((await doInstance.fetch(new Request('https://do.internal/get', { method: 'GET' }))).status).toBe(405)
    expect((await doInstance.fetch(new Request('https://do.internal/get', { method: 'POST', body: 'bad-json' }))).status).toBe(400)
    expect((await doInstance.fetch(new Request('https://do.internal/unknown', { method: 'POST', body: '{}' }))).status).toBe(404)
  })

  it('protects POST /plugin_state/region_sync with API_SECRET and syncs/deletes documents', async () => {
    const { ns } = createDoNamespace()
    vi.stubEnv('API_SECRET', 'test-secret')
    vi.stubEnv('ENV_NAME', 'capgo_plugin-eu-prod')
    const env = {
      API_SECRET: 'test-secret',
      ENV_NAME: 'capgo_plugin-eu-prod',
      PLUGIN_STATE_REGION_DO: ns,
    } as any

    const unauth = await pluginWorker.fetch(
      new Request(`https://plugin.eu.capgo.app${PLUGIN_STATE_REGION_SYNC_PATH}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'apisecret': 'wrong' },
        body: JSON.stringify({ app_id: 'com.example.app', docs: [{ cache_key: 'k1', revision: '5', body: '{"v":5}' }] }),
      }),
      env,
      {} as any,
    )
    expect(unauth.status).toBe(401)

    const bad = await pluginWorker.fetch(
      new Request(`https://plugin.eu.capgo.app${PLUGIN_STATE_REGION_SYNC_PATH}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'apisecret': 'test-secret' },
        body: JSON.stringify({ app_id: 'invalid app id', docs: [] }),
      }),
      env,
      {} as any,
    )
    expect(bad.status).toBe(400)

    const syncRes = await pluginWorker.fetch(
      new Request(`https://plugin.eu.capgo.app${PLUGIN_STATE_REGION_SYNC_PATH}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'apisecret': 'test-secret' },
        body: JSON.stringify({
          app_id: 'com.example.app',
          docs: [{ cache_key: 'ps1:a:com.example.app', revision: '5', body: '{"v":{"ok":5}}' }],
        }),
      }),
      env,
      {} as any,
    )
    expect(syncRes.status).toBe(200)
    expect(await syncRes.json()).toEqual({
      status: 'ok',
      app_id: 'com.example.app',
      put: { stored: 1, skippedStale: 0, skippedOversize: 0 },
    })

    const delRes = await pluginWorker.fetch(
      new Request(`https://plugin.eu.capgo.app${PLUGIN_STATE_REGION_SYNC_PATH}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'apisecret': 'test-secret' },
        body: JSON.stringify({
          app_id: 'com.example.app',
          delete_keys: ['ps1:a:com.example.app'],
        }),
      }),
      env,
      {} as any,
    )
    expect(delRes.status).toBe(200)
    expect(await delRes.json()).toEqual({
      status: 'ok',
      app_id: 'com.example.app',
      deleted: 1,
    })

    const disabledRes = await pluginWorker.fetch(
      new Request(`https://plugin.eu.capgo.app${PLUGIN_STATE_REGION_SYNC_PATH}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'apisecret': 'test-secret' },
        body: JSON.stringify({
          app_id: 'com.example.app',
          docs: [{ cache_key: 'ps1:a:com.example.app', revision: '5', body: '{"v":5}' }],
        }),
      }),
      { ...env, PLUGIN_STATE_REGION_DO_ENABLED: 'off' },
      {} as any,
    )
    expect(disabledRes.status).toBe(200)
    expect(await disabledRes.json()).toEqual({
      status: 'ok',
      app_id: 'com.example.app',
      skipped: 'disabled',
    })
  })

  it('enforces 24h entry TTL, migrates legacy schemas missing app_id, and supports app-wide invalidation', async () => {
    const store = createFakeSqlStorage({ hasAppIdColumn: false })
    const t0 = 1_700_000_000_000
    const region = new PluginStateRegion({ storage: { sql: store.sql } } as any, {})

    expect(region.putDocs([
      { cacheKey: 'ps1:a:com.example.app', appId: 'com.example.app', revision: '50', body: '{"v":50}' },
      { cacheKey: 'ps1:v:com.example.app:1', appId: 'com.example.app', revision: '50', body: '{"ver":1}' },
      { cacheKey: 'ps1:a:com.example.other', appId: 'com.example.other', revision: '9', body: '{"v":9}' },
    ], t0)).toEqual({ stored: 3, skippedStale: 0, skippedOversize: 0 })

    // ALTER TABLE migration ran once for the missing app_id column.
    expect(store.sql.exec.mock.calls.some(([q]) => String(q).includes('ALTER TABLE plugin_state_docs ADD COLUMN app_id'))).toBe(true)

    // Still readable just before TTL expiry.
    expect(region.getDoc('ps1:a:com.example.app', t0 + PLUGIN_STATE_REGION_DO_TTL_MS - 1)).toMatchObject({
      cacheKey: 'ps1:a:com.example.app',
      revision: '50',
      updatedAt: t0,
    })

    // Once expired, getDoc deletes both SQLite row and LRU entry, and putDocs lets a lower revision replace it.
    expect(region.getDoc('ps1:a:com.example.app', t0 + PLUGIN_STATE_REGION_DO_TTL_MS)).toBeNull()
    expect(store.rows.has('ps1:a:com.example.app')).toBe(false)
    expect(region.putDocs([
      { cacheKey: 'ps1:v:com.example.app:1', appId: 'com.example.app', revision: '1', body: '{"ver":"fresh"}' },
    ], t0 + PLUGIN_STATE_REGION_DO_TTL_MS)).toEqual({ stored: 1, skippedStale: 0, skippedOversize: 0 })
    expect(region.getDoc('ps1:v:com.example.app:1', t0 + PLUGIN_STATE_REGION_DO_TTL_MS + 10)).toMatchObject({
      revision: '1',
      body: '{"ver":"fresh"}',
    })

    // deleteApp wipes every key belonging to the app while leaving unrelated apps intact.
    expect(region.deleteApp('com.example.app')).toEqual({ deleted: 1 })
    expect(region.getDoc('ps1:v:com.example.app:1', t0 + PLUGIN_STATE_REGION_DO_TTL_MS + 10)).toBeNull()
    expect(region.getDoc('ps1:a:com.example.other', t0 + 10)).toMatchObject({ revision: '9', body: '{"v":9}' })

    // HTTP /delete_app helper and /plugin_state/region_sync invalidate_app work end-to-end.
    const { ns } = createDoNamespace()
    const app = new Hono()
    app.get('/app-del', async (c) => {
      await putPluginStateRegionDocs(c, 'com.example.app', [
        { cacheKey: 'ps1:a:com.example.app', appId: 'com.example.app', revision: '10', body: '{"v":10}' },
        { cacheKey: 'ps1:m:99', appId: 'com.example.app', revision: '10', body: '{"m":99}' },
      ])
      const delApp = await deletePluginStateRegionApp(c, 'com.example.app')
      const after = await readPluginStateRegionDoc(c, 'com.example.app', 'ps1:m:99')
      return c.json({ delApp, after })
    })
    const helperRes = await app.request('/app-del', undefined, {
      ENV_NAME: 'capgo_plugin-eu-prod',
      PLUGIN_STATE_REGION_DO: ns,
    })
    expect(await helperRes.json()).toEqual({
      delApp: { deleted: 2 },
      after: null,
    })

    const env = {
      ENV_NAME: 'capgo_plugin-eu-prod',
      API_SECRET: 'test-secret',
      PLUGIN_STATE_REGION_DO: ns,
    }
    vi.stubEnv('API_SECRET', 'test-secret')
    vi.stubEnv('ENV_NAME', 'capgo_plugin-eu-prod')
    try {
      const seedRes = await pluginWorker.fetch(
        new Request(`https://plugin.eu.capgo.app${PLUGIN_STATE_REGION_SYNC_PATH}`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'apisecret': 'test-secret' },
          body: JSON.stringify({
            app_id: 'com.example.app',
            docs: [{ cache_key: 'ps1:a:com.example.app', revision: '20', body: '{"v":20}' }],
          }),
        }),
        env,
        {} as any,
      )
      expect(seedRes.status).toBe(200)

      const invRes = await pluginWorker.fetch(
        new Request(`https://plugin.eu.capgo.app${PLUGIN_STATE_REGION_SYNC_PATH}`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'apisecret': 'test-secret' },
          body: JSON.stringify({
            app_id: 'com.example.app',
            invalidate_app: true,
            docs: [{ cache_key: 'ps1:a:com.example.app', revision: '1', body: '{"v":1}' }],
          }),
        }),
        env,
        {} as any,
      )
      expect(invRes.status).toBe(200)
      expect(await invRes.json()).toEqual({
        status: 'ok',
        app_id: 'com.example.app',
        app_deleted: 1,
        put: { stored: 1, skippedStale: 0, skippedOversize: 0 },
      })
    }
    finally {
      vi.unstubAllEnvs()
    }
  })
})
