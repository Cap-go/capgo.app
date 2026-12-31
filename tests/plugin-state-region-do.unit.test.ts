import { resolveAndParseConfig } from '@cloudflare/config'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { Hono } from 'hono'
import { afterEach, describe, expect, it, vi } from 'vitest'
import pluginWorkerConfig from '../cloudflare_workers/plugin/cloudflare.config.ts'
import pluginWorker, { PluginStateRegion } from '../cloudflare_workers/plugin/index.ts'
import { readWorkerConfig } from '../scripts/lib/cloudflare-config.ts'
import {
  resetPluginStateMemory,
  startPluginStateRequest,
  syncPrewarmedAppToRegionDo,
} from '../backend/functions/_backend/plugin_runtime/utils/pluginState.ts'
import { pluginStateAppKey, pluginStateImmutableKey } from '../backend/functions/_backend/plugin_runtime/utils/pluginStateFormat.ts'
import { prewarmPluginStateApp } from '../backend/functions/_backend/plugin_runtime/utils/pluginStatePrewarm.ts'
import {
  deletePluginStateRegionApp,
  deletePluginStateRegionDocs,
  derivePluginStateRegionCode,
  fnv1a32,
  getPluginStateRegionStub,
  isPluginStateRegionDoEnabled,
  isRevisionAtLeast,
  locationHintForRegion,
  PLUGIN_STATE_REGION_DO_LRU_MAX_BYTES,
  PLUGIN_STATE_REGION_DO_LRU_MAX_ENTRIES,
  PLUGIN_STATE_REGION_DO_MAX_ENTRY_BYTES,
  PLUGIN_STATE_REGION_DO_MAX_SQLITE_ROWS,
  PLUGIN_STATE_REGION_DO_PRUNE_BATCH,
  PLUGIN_STATE_REGION_DO_TTL_MS,
  PLUGIN_STATE_REGION_SHARDS,
  PLUGIN_STATE_REGION_SYNC_PATH,
  pluginStateRegionDoName,
  pluginStateRegionShard,
  putPluginStateRegionDocs,
  readPluginStateRegionDoc,
  REGION_TO_LOCATION_HINT,
  utf8ByteLength,
} from '../backend/functions/_backend/plugin_runtime/utils/pluginStateRegionDo.ts'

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
    if (normalized.startsWith('CREATE INDEX IF NOT EXISTS IDX_PLUGIN_STATE_DOCS_UPDATED_AT'))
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
    if (normalized.startsWith('SELECT CACHE_KEY FROM PLUGIN_STATE_DOCS WHERE UPDATED_AT <= ? ORDER BY UPDATED_AT ASC LIMIT ?')) {
      const cutoff = Number(bindings[0])
      const limit = Number(bindings[1])
      const expired = [...rows.values()]
        .filter(row => row.updated_at <= cutoff)
        .sort((a, b) => a.updated_at - b.updated_at)
        .slice(0, limit)
        .map(row => ({ cache_key: row.cache_key }))
      return { toArray: () => expired }
    }
    if (normalized.startsWith('SELECT COUNT(*) AS COUNT FROM PLUGIN_STATE_DOCS'))
      return { toArray: () => [{ count: rows.size }] }
    if (normalized.startsWith('SELECT CACHE_KEY FROM PLUGIN_STATE_DOCS ORDER BY UPDATED_AT ASC LIMIT ?')) {
      const limit = Number(bindings[0])
      const oldest = [...rows.values()]
        .sort((a, b) => a.updated_at - b.updated_at)
        .slice(0, limit)
        .map(row => ({ cache_key: row.cache_key }))
      return { toArray: () => oldest }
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

    const legacyLong = `com.${'a'.repeat(90)}.app`
    expect(legacyLong.length).toBeGreaterThan(96)
    const legacySyncRes = await pluginWorker.fetch(
      new Request(`https://plugin.eu.capgo.app${PLUGIN_STATE_REGION_SYNC_PATH}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'apisecret': 'test-secret' },
        body: JSON.stringify({
          app_id: legacyLong,
          docs: [{ cache_key: `ps1:a:${legacyLong}`, revision: '5', body: '{"v":{"ok":5}}' }],
        }),
      }),
      env,
      {} as any,
    )
    expect(legacySyncRes.status).toBe(200)
    expect(await legacySyncRes.json()).toMatchObject({
      status: 'ok',
      app_id: legacyLong,
      put: { stored: 1, skippedStale: 0, skippedOversize: 0 },
    })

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
    ], t0)).toEqual({ stored: 2, skippedStale: 0, skippedOversize: 0 })
    expect(region.putDocs([
      { cacheKey: 'ps1:a:com.example.other', appId: 'com.example.other', revision: '9', body: '{"v":9}' },
    ], t0 + 1000)).toEqual({ stored: 1, skippedStale: 0, skippedOversize: 0 })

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

    // deleteApp wipes every key belonging to the app while leaving unrelated non-expired apps intact.
    expect(region.deleteApp('com.example.app')).toEqual({ deleted: 1 })
    expect(region.getDoc('ps1:v:com.example.app:1', t0 + PLUGIN_STATE_REGION_DO_TTL_MS + 10)).toBeNull()
    expect(region.getDoc('ps1:a:com.example.other', t0 + PLUGIN_STATE_REGION_DO_TTL_MS + 10)).toMatchObject({ revision: '9', body: '{"v":9}' })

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

  it('prunes expired rows and excess rows in bounded indexed batches on writes', () => {
    const store = createFakeSqlStorage()
    const t0 = 1_700_000_000_000
    const region = new PluginStateRegion({ storage: { sql: store.sql } } as any, {})

    // Seed 100 expired docs across distinct keys at t0.
    const expiredBatch = Array.from({ length: 100 }, (_, i) => ({
      cacheKey: `ps1:d:com.example.app:dev-${i}`,
      appId: 'com.example.app',
      revision: '1',
      body: '{"v":null}',
    }))
    expect(region.putDocs(expiredBatch, t0)).toEqual({ stored: 100, skippedStale: 0, skippedOversize: 0 })
    expect(store.rows.size).toBe(100)

    // After 24h TTL, first write prunes up to PLUGIN_STATE_REGION_DO_PRUNE_BATCH (64) expired rows.
    const t1 = t0 + PLUGIN_STATE_REGION_DO_TTL_MS
    expect(region.putDocs([
      { cacheKey: 'ps1:a:com.example.fresh1', appId: 'com.example.fresh1', revision: '2', body: '{"v":2}' },
    ], t1)).toEqual({ stored: 1, skippedStale: 0, skippedOversize: 0 })
    expect(store.rows.size).toBe(100 - PLUGIN_STATE_REGION_DO_PRUNE_BATCH + 1)

    // Second write prunes the remaining 36 expired rows cleanly.
    expect(region.putDocs([
      { cacheKey: 'ps1:a:com.example.fresh2', appId: 'com.example.fresh2', revision: '2', body: '{"v":2}' },
    ], t1 + 1)).toEqual({ stored: 1, skippedStale: 0, skippedOversize: 0 })
    expect(store.rows.size).toBe(2)

    // Seed up to PLUGIN_STATE_REGION_DO_MAX_SQLITE_ROWS, then overflow by 80:
    // first overflow write trims 64 oldest rows; next write trims remaining 16 down to the cap.
    const fillRemaining = Array.from({ length: PLUGIN_STATE_REGION_DO_MAX_SQLITE_ROWS - 2 }, (_, i) => ({
      cacheKey: `ps1:v:fill-${i}`,
      appId: 'com.example.fill',
      revision: '1',
      body: '{"v":1}',
    }))
    expect(region.putDocs(fillRemaining, t1 + 10)).toMatchObject({ stored: PLUGIN_STATE_REGION_DO_MAX_SQLITE_ROWS - 2 })
    expect(store.rows.size).toBe(PLUGIN_STATE_REGION_DO_MAX_SQLITE_ROWS)

    const overflow = Array.from({ length: 80 }, (_, i) => ({
      cacheKey: `ps1:v:overflow-${i}`,
      appId: 'com.example.overflow',
      revision: '1',
      body: '{"v":1}',
    }))
    expect(region.putDocs(overflow, t1 + 20)).toMatchObject({ stored: 80 })
    expect(store.rows.size).toBe(PLUGIN_STATE_REGION_DO_MAX_SQLITE_ROWS + 80 - PLUGIN_STATE_REGION_DO_PRUNE_BATCH)

    expect(region.putDocs([
      { cacheKey: 'ps1:v:overflow-tail', appId: 'com.example.overflow', revision: '1', body: '{"v":1}' },
    ], t1 + 30)).toMatchObject({ stored: 1 })
    expect(store.rows.size).toBe(PLUGIN_STATE_REGION_DO_MAX_SQLITE_ROWS)
    expect(store.rows.has('ps1:a:com.example.fresh1')).toBe(false)
    expect(store.rows.has('ps1:v:overflow-79')).toBe(true)
    expect(store.rows.has('ps1:v:overflow-tail')).toBe(true)
    expect(store.sql.exec.mock.calls.filter(([q]) => String(q).toUpperCase().includes('SELECT COUNT(*)')).length).toBe(1)

    // deleteDocs and deleteApp decrement in-memory rowCount without extra SELECT COUNT(*) scans.
    expect(region.deleteDocs(['ps1:v:overflow-79', 'ps1:v:overflow-tail'])).toEqual({ deleted: 2 })
    expect(region.deleteApp('com.example.overflow')).toEqual({ deleted: 79 })
    expect(store.rows.size).toBe(PLUGIN_STATE_REGION_DO_MAX_SQLITE_ROWS - 81)

    // Refilling exact deleted slots stays at capacity without prematurely evicting fill-79.
    const refill = Array.from({ length: 81 }, (_, i) => ({
      cacheKey: `ps1:v:refill-${i}`,
      appId: 'com.example.refill',
      revision: '1',
      body: '{"v":1}',
    }))
    expect(region.putDocs(refill, t1 + 40)).toMatchObject({ stored: 81 })
    expect(store.rows.size).toBe(PLUGIN_STATE_REGION_DO_MAX_SQLITE_ROWS)
    expect(store.rows.has('ps1:v:fill-79')).toBe(true)

    // One write past capacity trims fill-79, showing rowCount did not undercount either.
    expect(region.putDocs([
      { cacheKey: 'ps1:v:refill-extra', appId: 'com.example.refill', revision: '1', body: '{"v":1}' },
    ], t1 + 50)).toMatchObject({ stored: 1 })
    expect(store.rows.size).toBe(PLUGIN_STATE_REGION_DO_MAX_SQLITE_ROWS)
    expect(store.rows.has('ps1:v:fill-79')).toBe(false)
    expect(store.sql.exec.mock.calls.filter(([q]) => String(q).toUpperCase().includes('SELECT COUNT(*)')).length).toBe(1)
  })

  it('seeds DO from real prewarm without a cached pointer and hits DO on cold colo after one R2 pointer read', async () => {
    resetPluginStateMemory()
    let entries = new Map<string, Response>()
    const installCache = () => {
      const cache = {
        match: vi.fn(async (request: Request) => entries.get(request.url)?.clone()),
        put: vi.fn(async (request: Request, response: Response) => { entries.set(request.url, response.clone()) }),
        delete: vi.fn(async (request: Request) => entries.delete(request.url)),
      }
      vi.stubGlobal('caches', { open: async () => cache })
      return cache
    }
    installCache()

    const appId = 'com.example.realprewarm'
    const appKey = await pluginStateAppKey(appId)
    const makeDoc = (versionName: string) => ({
      f: 1,
      app_id: appId,
      built_at: Date.now(),
      exists: true,
      owner: { owner_org: '00000000-0000-4000-8000-000000000001', block_provider_infra_requests: false },
      plan: { has_credits: false, customer_id: null, stripe: null },
      channels: [{
        channels: {
          id: 1,
          name: 'production',
          app_id: appId,
          public: true,
          ios: true,
          android: true,
          electron: true,
          allow_device_self_set: true,
          allow_emulator: false,
          allow_device: true,
          allow_dev: false,
          allow_prod: true,
        },
        version_ref: 11,
        version: { id: 11, name: versionName, comment: 'notes', link: 'https://example.com' },
        rolloutVersion: { id: null },
        owner_org: '00000000-0000-4000-8000-000000000001',
      }],
      overrides: {},
    })

    const pointers = new Map<string, unknown>()
    const kv = new Map<string, unknown>()
    const publish = async (generation: string, versionName: string) => {
      const kvKey = await pluginStateImmutableKey(appKey, generation)
      pointers.set(appKey, { f: 1, generation, kvKey })
      kv.set(kvKey, makeDoc(versionName))
    }
    await publish('50', '1.0.0')

    const r2Get = vi.fn(async (key: string) => {
      const pointer = pointers.get(key)
      return pointer ? { json: async () => pointer } : null
    })
    const kvGet = vi.fn(async (key: string) => kv.get(key) ?? null)

    const { ns } = createDoNamespace()
    const doOperations: string[] = []
    const instrumentedNs = {
      idFromName: ns.idFromName,
      get: (id: unknown, options?: { locationHint?: string }) => {
        const stub = ns.get(id, options)
        return {
          fetch: (input: RequestInfo | URL, init?: RequestInit) => {
            doOperations.push(new URL(String(input)).pathname)
            return stub.fetch(input, init)
          },
        }
      },
    }

    vi.stubEnv('PLUGIN_STATE_KV', 'on')
    vi.stubEnv('PLUGIN_STATE_KV_AUTHORITATIVE', 'true')
    vi.stubEnv('ENV_NAME', 'capgo_plugin-na-prod')
    vi.stubEnv('CAPGO_PREVENT_BACKGROUND_FUNCTIONS', 'true')
    try {
      const prewarmApp = new Hono()
      prewarmApp.post('/plugin_state/prewarm', async (c) => {
        const result = await prewarmPluginStateApp(c, appId)
        await syncPrewarmedAppToRegionDo(c, appId, result.revision)
        return c.json(result)
      })
      const baseEnv = {
        ENV_NAME: 'capgo_plugin-na-prod',
        PLUGIN_STATE: { get: kvGet },
        PLUGIN_STATE_POINTERS: { get: r2Get },
        PLUGIN_STATE_REGION_DO: instrumentedNs,
      }
      const warmRes = await prewarmApp.request('https://plugin.na.capgo.app/plugin_state/prewarm', { method: 'POST' }, baseEnv)
      expect(await warmRes.json()).toMatchObject({ app_id: appId, revision: '50' })
      expect(doOperations).toEqual(['/delete_app', '/put'])

      // Clear Cache API + isolate memory (simulate another cold colo in NA) and make KV throw.
      entries = new Map()
      installCache()
      resetPluginStateMemory()
      doOperations.length = 0
      r2Get.mockClear()
      const throwingKv = vi.fn(() => { throw new Error('KV must not be called on cold-colo DO hit') })

      const reqApp = new Hono()
      reqApp.get('/', async (c) => {
        const session = await startPluginStateRequest(c, appId, 'device-1')
        return c.json({ served: Boolean(session), appId: session?.appId ?? null })
      })
      const coldColoRes = await reqApp.request('https://plugin.na.capgo.app/', undefined, {
        ...baseEnv,
        PLUGIN_STATE: { get: throwingKv },
      })
      expect(await coldColoRes.json()).toEqual({ served: true, appId })
      expect(throwingKv).not.toHaveBeenCalled()
      // 1st R2 read resolves the pointer before the DO hit; 2nd is reconcileDocument's verification check.
      expect(r2Get).toHaveBeenCalledTimes(2)
      expect(doOperations).toEqual(['/get'])
      expect([...entries.keys()].some(url => url.includes('/.plugin-state-app-v2'))).toBe(true)
      expect([...entries.keys()].some(url => url.includes('/.plugin-state-pointer-v1'))).toBe(true)

      // Second request on the now-warm colo hits local Cache API without touching R2, DO, or KV.
      const warmHitRes = await reqApp.request('https://plugin.na.capgo.app/', undefined, {
        ...baseEnv,
        PLUGIN_STATE: { get: throwingKv },
      })
      expect(await warmHitRes.json()).toEqual({ served: true, appId })
      expect(r2Get).toHaveBeenCalledTimes(2)
      expect(doOperations).toEqual(['/get'])
      expect(throwingKv).not.toHaveBeenCalled()

      // Publication moves to '51' while another cold colo reads stale '50' from DO:
      // single R2 pointer '51' rejects DO '50', deletes DO '50', reads KV '51', and seeds DO '51'.
      await publish('51', '1.1.0')
      entries = new Map()
      installCache()
      resetPluginStateMemory()
      doOperations.length = 0
      kvGet.mockClear()

      const updatedRes = await reqApp.request('https://plugin.na.capgo.app/', undefined, baseEnv)
      expect(await updatedRes.json()).toEqual({ served: true, appId })
      expect(kvGet).toHaveBeenCalledTimes(1)
      expect(doOperations).toEqual(['/get', '/delete', '/put'])
    }
    finally {
      vi.unstubAllEnvs()
      vi.unstubAllGlobals()
    }
  })

  it('skips DO writes for missing pointers, missing per-device overrides, and tombstone pointers', async () => {
    resetPluginStateMemory()
    let entries = new Map<string, Response>()
    const installCache = () => {
      const cache = {
        match: vi.fn(async (request: Request) => entries.get(request.url)?.clone()),
        put: vi.fn(async (request: Request, response: Response) => { entries.set(request.url, response.clone()) }),
        delete: vi.fn(async (request: Request) => entries.delete(request.url)),
      }
      vi.stubGlobal('caches', { open: async () => cache })
      return cache
    }
    installCache()

    const pointers = new Map<string, unknown>()
    const kv = new Map<string, unknown>()
    const r2Get = vi.fn(async (key: string) => {
      const pointer = pointers.get(key)
      return pointer ? { json: async () => pointer } : null
    })
    const kvGet = vi.fn(async (key: string) => kv.get(key) ?? null)

    const { ns, sqlStores } = createDoNamespace()
    const doOperations: string[] = []
    const instrumentedNs = {
      idFromName: ns.idFromName,
      get: (id: unknown, options?: { locationHint?: string }) => {
        const stub = ns.get(id, options)
        return {
          fetch: (input: RequestInfo | URL, init?: RequestInit) => {
            doOperations.push(new URL(String(input)).pathname)
            return stub.fetch(input, init)
          },
        }
      },
    }

    vi.stubEnv('PLUGIN_STATE_KV', 'on')
    vi.stubEnv('PLUGIN_STATE_KV_AUTHORITATIVE', 'true')
    vi.stubEnv('ENV_NAME', 'capgo_plugin-na-prod')
    vi.stubEnv('CAPGO_PREVENT_BACKGROUND_FUNCTIONS', 'true')
    try {
      const baseEnv = {
        ENV_NAME: 'capgo_plugin-na-prod',
        PLUGIN_STATE: { get: kvGet },
        PLUGIN_STATE_POINTERS: { get: r2Get },
        PLUGIN_STATE_REGION_DO: instrumentedNs,
      }
      const reqApp = new Hono()
      reqApp.get('/:appId', async (c) => {
        const targetAppId = c.req.param('appId')
        const session = await startPluginStateRequest(c, targetAppId, 'dev-missing')
        let overrideError = false
        if (session) {
          await session.overrideChannelId('dev-missing').catch(() => {
            overrideError = true
          })
        }
        return c.json({ served: Boolean(session), overrideError })
      })

      // (a) Unpublished app (missing R2 pointer): cold misses do not touch or pollute DO.
      const unpubAppId = 'com.example.unpublished'
      const firstUnpub = await reqApp.request(`https://plugin.na.capgo.app/${unpubAppId}`, undefined, baseEnv)
      expect(await firstUnpub.json()).toEqual({ served: false, overrideError: false })
      expect(doOperations).toEqual([])
      expect(sqlStores.size).toBe(0)

      entries = new Map()
      installCache()
      resetPluginStateMemory()
      const secondUnpub = await reqApp.request(`https://plugin.na.capgo.app/${unpubAppId}`, undefined, baseEnv)
      expect(await secondUnpub.json()).toEqual({ served: false, overrideError: false })
      expect(doOperations).toEqual([])
      expect(sqlStores.size).toBe(0)

      // (b) Published app without inline overrides: only the published app doc goes to DO, never missing device docs.
      const largeAppId = 'com.example.largeoverrides'
      const largeAppKey = await pluginStateAppKey(largeAppId)
      const largeKvKey = await pluginStateImmutableKey(largeAppKey, '50')
      pointers.set(largeAppKey, { f: 1, generation: '50', kvKey: largeKvKey })
      kv.set(largeKvKey, {
        f: 1,
        app_id: largeAppId,
        built_at: Date.now(),
        exists: true,
        owner: { owner_org: '00000000-0000-4000-8000-000000000001', block_provider_infra_requests: false },
        plan: { has_credits: false, customer_id: null, stripe: null },
        channels: [],
      })

      const largeRes = await reqApp.request(`https://plugin.na.capgo.app/${largeAppId}`, undefined, baseEnv)
      expect(await largeRes.json()).toEqual({ served: true, overrideError: true })
      expect(doOperations).toEqual(['/get', '/put'])
      const largeShard = sqlStores.get(pluginStateRegionDoName('na', pluginStateRegionShard(largeAppId)))
      expect(largeShard?.rows.size).toBe(1)
      expect(largeShard?.rows.has(largeAppKey)).toBe(true)

      // (c) Tombstone pointer (kvKey === null): never written to DO.
      doOperations.length = 0
      const tombstoneAppId = 'com.example.tombstone'
      const tombstoneAppKey = await pluginStateAppKey(tombstoneAppId)
      pointers.set(tombstoneAppKey, { f: 1, generation: '51', kvKey: null })
      const tombRes = await reqApp.request(`https://plugin.na.capgo.app/${tombstoneAppId}`, undefined, baseEnv)
      expect(await tombRes.json()).toEqual({ served: true, overrideError: false })
      expect(doOperations).toEqual([])
      const tombShard = sqlStores.get(pluginStateRegionDoName('na', pluginStateRegionShard(tombstoneAppId)))
      expect(tombShard?.rows.has(tombstoneAppKey) ?? false).toBe(false)
    }
    finally {
      vi.unstubAllEnvs()
      vi.unstubAllGlobals()
    }
  })

  it('binds PluginStateRegion on preprod and local while omitting prod_eu and selfhost', async () => {
    const doEnabledModes = ['preprod', 'local'] as const
    const doOmittedModes = ['prod_eu', 'near_prod', 'selfhost'] as const

    for (const mode of doEnabledModes) {
      const cfg = await readWorkerConfig('plugin', mode)
      const bindings = cfg.durable_objects?.bindings ?? []
      expect(bindings, `${mode} should bind PLUGIN_STATE_REGION_DO`).toContainEqual(
        expect.objectContaining({ name: 'PLUGIN_STATE_REGION_DO', class_name: 'PluginStateRegion' }),
      )
      const parsed = await resolveAndParseConfig(pluginWorkerConfig, { mode, isPreview: false })
      expect(parsed.success, `${mode} should resolve cleanly`).toBe(true)
      if (!parsed.success)
        throw parsed.error
      const workerExports = (parsed.data as { worker: { exports?: Record<string, unknown> } }).worker.exports
      expect(workerExports?.PluginStateRegion, `${mode} should export PluginStateRegion`).toEqual({
        type: 'durable-object',
        storage: 'sqlite',
      })
    }

    for (const mode of doOmittedModes) {
      const cfg = await readWorkerConfig('plugin', mode)
      const bindings = cfg.durable_objects?.bindings ?? []
      expect(bindings.some(b => b.name === 'PLUGIN_STATE_REGION_DO'), `${mode} must not bind PLUGIN_STATE_REGION_DO`).toBe(false)
      const parsed = await resolveAndParseConfig(pluginWorkerConfig, { mode, isPreview: false })
      expect(parsed.success, `${mode} should resolve cleanly`).toBe(true)
      if (!parsed.success)
        throw parsed.error
      const workerExports = (parsed.data as { worker: { exports?: Record<string, unknown> } }).worker.exports
      expect(workerExports?.PluginStateRegion, `${mode} must not export PluginStateRegion`).toBeUndefined()
    }
  })

  it('matches TextEncoder UTF-8 byte lengths across edge cases and 5k-file manifests', () => {
    const encoder = new TextEncoder()
    const cases = [
      '',
      'ascii-only-app-id',
      'café-résumé-naïve',
      '界'.repeat(200),
      '😀🎉🚀👨‍👩‍👧‍👦',
      '\uD800',
      '\uDC00',
      '\uD800a',
      'a\uDC00',
      '\uDC00\uD800',
      '\uD800\uD800\uDC00',
      '\u0000\u007F\u0080\u07FF\u0800\uFFFF',
    ]
    for (const sample of cases)
      expect(utf8ByteLength(sample)).toBe(encoder.encode(sample).byteLength)

    const largeManifest = JSON.stringify({
      f: 1,
      built_at: 1767080000000,
      version_id: 987654,
      app_id: 'com.example.large',
      deleted: false,
      entries: Array.from({ length: 5000 }, (_, i) => ({
        file_name: `assets/chunk-${i}-café.js`,
        file_hash: `${'a'.repeat(56)}${String(i).padStart(8, '0')}`,
        s3_path: `orgs/org-1/apps/com.example.large/versions/987654/chunk-${i}.br`,
      })),
      sizes: Array.from({ length: 5000 }, (_, i) => [`${'a'.repeat(56)}${String(i).padStart(8, '0')}`, 4096 + i]),
    })
    expect(utf8ByteLength(largeManifest)).toBe(encoder.encode(largeManifest).byteLength)
    expect(utf8ByteLength(largeManifest)).toBeGreaterThan(1_000_000)
  })

  it('matches reference code-point FNV-1a 32-bit hashing for ASCII, astral, and lone-surrogate strings', () => {
    function refFnv1a32(input: string): number {
      let hash = 0x811C9DC5
      for (const char of input) {
        hash ^= char.codePointAt(0) ?? 0
        hash = Math.imul(hash, 0x01000193)
      }
      return hash >>> 0
    }
    for (const sample of ['', 'com.example.app', 'com.example.😀.app', 'a\uD800b\uDC00c', '\uD800\uDC00\uD800'])
      expect(fnv1a32(sample)).toBe(refFnv1a32(sample))
    expect(isRevisionAtLeast('42', '42')).toBe(true)
    expect(isRevisionAtLeast('9223372036854775807', '9223372036854775807')).toBe(true)
  })
})
