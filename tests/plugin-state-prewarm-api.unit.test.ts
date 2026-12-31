import { Buffer } from 'node:buffer'
import { createHash } from 'node:crypto'
import process from 'node:process'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { pluginStateAppKey, pluginStateImmutableKey, pluginStateManifestKey, pluginStateVersionKey } from '../backend/functions/_backend/plugin_runtime/utils/pluginStateFormat.ts'
import { PREWARM_MAX_APPS } from '../backend/functions/_backend/plugin_runtime/utils/pluginStatePrewarmLimits.ts'
import { readPrewarmRequestBody, type PushedPluginStateApp } from '../backend/functions/_backend/plugin_runtime/utils/pluginStatePushPrewarm.ts'
import { prewarm } from '../backend/functions/_backend/public/app/prewarm.ts'
import { PLUGIN_REGIONS } from '../backend/functions/_backend/utils/pluginRegionTargets.ts'
import { prewarmPluginStateRegions, schedulePluginStatePrewarm } from '../backend/functions/_backend/utils/pluginStatePrewarm.ts'
import { checkPermission } from '../backend/functions/_backend/utils/rbac.ts'

vi.mock('../backend/functions/_backend/utils/rbac.ts', () => ({ checkPermission: vi.fn() }))

const APP_ID = 'com.example.prewarm'
// An inherited PLUGIN_REGION_TARGETS would replace the production region list.
const inheritedTargets = process.env.PLUGIN_REGION_TARGETS

const TEST_MULTI_REGIONS = [
  { name: 'eu', envName: 'capgo_plugin-eu-prod', url: 'https://plugin.eu.capgo.app/ok' },
  { name: 'me', envName: 'capgo_plugin-me-prod', url: 'https://plugin.me.capgo.app/ok' },
  { name: 'hk', envName: 'capgo_plugin-hk-prod', url: 'https://plugin.hk.capgo.app/ok' },
  { name: 'jp', envName: 'capgo_plugin-jp-prod', url: 'https://plugin.jp.capgo.app/ok' },
  { name: 'as', envName: 'capgo_plugin-as-prod', url: 'https://plugin.as.capgo.app/ok' },
  { name: 'na', envName: 'capgo_plugin-na-prod', url: 'https://plugin.na.capgo.app/ok' },
  { name: 'af', envName: 'capgo_plugin-af-prod', url: 'https://plugin.af.capgo.app/ok' },
  { name: 'oc', envName: 'capgo_plugin-oc-prod', url: 'https://plugin.oc.capgo.app/ok' },
  { name: 'sa', envName: 'capgo_plugin-sa-prod', url: 'https://plugin.sa.capgo.app/ok' },
]

beforeEach(() => {
  delete process.env.PLUGIN_REGION_TARGETS
})

function context(env: Record<string, unknown> = {}) {
  const raw = new Request(`https://api.capgo.app/app/${APP_ID}/prewarm`, { method: 'POST' })
  return { env, req: { url: raw.url, raw, header: () => undefined }, get: () => 'req-prewarm-api', set: () => {}, json: (body: unknown) => Response.json(body) } as any
}

afterEach(() => {
  // Undo this file's stubs first, then put back what the parent environment had.
  vi.unstubAllEnvs()
  if (inheritedTargets === undefined)
    delete process.env.PLUGIN_REGION_TARGETS
  else
    process.env.PLUGIN_REGION_TARGETS = inheritedTargets
  vi.mocked(checkPermission).mockReset()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('POST /app/:id/prewarm', () => {
  it('requires upload permission on the app', async () => {
    vi.mocked(checkPermission).mockResolvedValue(false)
    const fetchMock = vi.fn()
    vi.stubGlobal('fetch', fetchMock)
    await expect(prewarm(context(), APP_ID)).rejects.toMatchObject({ status: 401 })
    expect(checkPermission).toHaveBeenCalledWith(expect.anything(), 'app.upload_bundle', { appId: APP_ID })
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('answers 503 when the server cannot call the regional workers', async () => {
    vi.mocked(checkPermission).mockResolvedValue(true)
    vi.stubEnv('ENV_NAME', 'capgo_api-prod')
    vi.stubEnv('API_SECRET', '')
    await expect(prewarm(context(), APP_ID)).rejects.toMatchObject({ status: 503 })
  })

  it('rejects an invalid app id before checking permissions', async () => {
    await expect(prewarm(context(), 'not an app')).rejects.toMatchObject({ status: 400 })
    expect(checkPermission).not.toHaveBeenCalled()
  })

  it('returns ok with the default single EU region when PLUGIN_REGION_TARGETS is unset', async () => {
    expect(PLUGIN_REGIONS).toEqual([
      { name: 'eu', envName: 'capgo_plugin-eu-prod', url: 'https://plugin.eu.capgo.app/ok' },
    ])
  })

  it('returns one line per configured region for the app', async () => {
    vi.mocked(checkPermission).mockResolvedValue(true)
    vi.stubEnv('ENV_NAME', 'capgo_api-prod')
    vi.stubEnv('PLUGIN_REGION_TARGETS', JSON.stringify(TEST_MULTI_REGIONS))
    vi.stubEnv('API_SECRET', 'prewarm-secret')
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      if (url.includes('plugin.sa.'))
        throw new Error('network down')
      if (url.includes('plugin.oc.'))
        return Response.json({ results: [] }, { headers: { 'cf-placement': 'remote-SYD' } })
      if (url.includes('plugin.af.'))
        return Response.json({ results: [{ app_id: APP_ID, revision: null, cached: 0, skipped: 'disabled' }] }, { headers: { 'cf-placement': 'remote-JNB' } })
      // Japan without cf-placement: the worker's own measurement still pins it.
      if (url.includes('plugin.jp.'))
        return Response.json({ colo: 'LHR', ran_in: 'NRT', results: [{ app_id: APP_ID, revision: '7', cached: 3 }] })
      return Response.json({ results: [{ app_id: APP_ID, revision: '7', cached: 3 }] }, { headers: { 'cf-placement': 'remote-XXX' } })
    }))
    const response = await prewarm(context(), APP_ID)
    const body = await response.json() as { app_id: string, regions: Record<string, unknown>[] }
    expect(body.app_id).toBe(APP_ID)
    expect(body.regions.map(region => region.region)).toEqual(TEST_MULTI_REGIONS.map(region => region.name))
    expect(body.regions.find(region => region.region === 'na')).toEqual({ region: 'na', status: 200, placement: 'remote-XXX', pinned: true, revision: '7', cached: 3, skipped: null, error: null })
    expect(body.regions.find(region => region.region === 'jp')).toMatchObject({ placement: 'remote-NRT', pinned: true })
    expect(body.regions.find(region => region.region === 'af')).toMatchObject({ skipped: 'disabled', cached: 0 })
    expect(body.regions.find(region => region.region === 'sa')).toMatchObject({ status: null, error: 'network down', cached: 0 })
    // HTTP 200 without this app's outcome is a failure, not an "already warm" result.
    expect(body.regions.find(region => region.region === 'oc')).toMatchObject({ status: 200, cached: 0, error: 'missing_result' })
  })

  it('pushes gzipped EU plugin state to regions when PLUGIN_STATE bindings are present', async () => {
    vi.spyOn(crypto.subtle, 'digest').mockImplementation(async (algorithm: AlgorithmIdentifier, data: BufferSource) => {
      const name = (typeof algorithm === 'string' ? algorithm : algorithm.name).toLowerCase().replace('-', '')
      const bytes = data instanceof ArrayBuffer ? new Uint8Array(data) : new Uint8Array(data.buffer, data.byteOffset, data.byteLength)
      const digest = createHash(name).update(Buffer.from(bytes)).digest()
      return digest.buffer.slice(digest.byteOffset, digest.byteOffset + digest.byteLength) as ArrayBuffer
    })
    vi.mocked(checkPermission).mockResolvedValue(true)
    vi.stubEnv('ENV_NAME', 'capgo_api-prod')
    vi.stubEnv('PLUGIN_REGION_TARGETS', JSON.stringify(TEST_MULTI_REGIONS))
    vi.stubEnv('API_SECRET', 'prewarm-secret')

    const owner = '00000000-0000-4000-8000-000000000001'
    const pointers = new Map<string, unknown>()
    const values = new Map<string, unknown>()
    const publish = async (logicalKey: string, generation: string, value: unknown) => {
      const kvKey = await pluginStateImmutableKey(logicalKey, generation)
      pointers.set(logicalKey, { f: 1, generation, kvKey })
      values.set(kvKey, value)
    }
    const appDoc = {
      f: 1,
      app_id: APP_ID,
      built_at: 1,
      exists: true,
      owner: { owner_org: owner, block_provider_infra_requests: false },
      plan: { has_credits: false, customer_id: null, stripe: null },
      channels: [{
        channels: { id: 1, name: 'prod', allow_dev: true, allow_prod: true, allow_emulator: true, allow_device: true, ios: true, android: true, electron: true, public: true, allow_device_self_set: false },
        version: { id: 11, name: '1.0.0' },
        rolloutVersion: { id: null },
        version_ref: 11,
        owner_org: owner,
      }],
      overrides: {},
      manifest_ids: [11],
    }
    await publish(await pluginStateAppKey(APP_ID), '7', appDoc)
    await publish(await pluginStateVersionKey(APP_ID, '1.0.0'), '7', { id: 11, owner_org: owner, deleted: false })
    await publish(pluginStateManifestKey(11), '7', { f: 1, built_at: 1, version_id: 11, app_id: APP_ID, deleted: false, entries: [], sizes: [] })

    const bindings = {
      PLUGIN_STATE: { get: vi.fn(async (key: string) => values.get(key) ?? null) },
      PLUGIN_STATE_POINTERS: { get: vi.fn(async (key: string) => pointers.has(key) ? { json: async () => pointers.get(key) } : null) },
    }
    const receivedBodies: Array<{ encoding: string | null, decoded: unknown }> = []
    vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit) => {
      const req = new Request(url, init)
      receivedBodies.push({
        encoding: req.headers.get('content-encoding'),
        decoded: await readPrewarmRequestBody(req),
      })
      return Response.json({ results: [{ app_id: APP_ID, revision: '7', cached: 3 }] }, { headers: { 'cf-placement': 'remote-XXX' } })
    }))

    const response = await prewarm(context(bindings), APP_ID)
    const body = await response.json() as { app_id: string, regions: Record<string, unknown>[] }
    expect(body.app_id).toBe(APP_ID)
    expect(body.regions).toHaveLength(TEST_MULTI_REGIONS.length)
    expect(body.regions.every(region => region.status === 200 && region.cached === 3 && region.revision === '7' && region.error === null)).toBe(true)
    // Assembled once in EU (3 pointers + 3 KV values), then pushed gzipped to all configured regions.
    expect(bindings.PLUGIN_STATE_POINTERS.get).toHaveBeenCalledTimes(3)
    expect(bindings.PLUGIN_STATE.get).toHaveBeenCalledTimes(3)
    expect(receivedBodies).toHaveLength(TEST_MULTI_REGIONS.length)
    for (const entry of receivedBodies) {
      expect(entry.encoding).toBe('gzip')
      expect(entry.decoded).toMatchObject({
        push: [{
          app_id: APP_ID,
          revision: '7',
          entries: expect.arrayContaining([
            expect.objectContaining({ kind: 'app', revision: '7' }),
            expect.objectContaining({ kind: 'version', revision: '7' }),
            expect.objectContaining({ kind: 'manifest', revision: '7' }),
          ]),
        }],
      })
    }
  })

  it('bounds assembly memory via sequential manifest size checks and incremental batch flushing', async () => {
    vi.useRealTimers()
    vi.spyOn(crypto.subtle, 'digest').mockImplementation(async (algorithm: AlgorithmIdentifier, data: BufferSource) => {
      const name = (typeof algorithm === 'string' ? algorithm : algorithm.name).toLowerCase().replace('-', '')
      const bytes = data instanceof ArrayBuffer ? new Uint8Array(data) : new Uint8Array(data.buffer, data.byteOffset, data.byteLength)
      const digest = createHash(name).update(Buffer.from(bytes)).digest()
      return digest.buffer.slice(digest.byteOffset, digest.byteOffset + digest.byteLength) as ArrayBuffer
    })
    vi.stubEnv('ENV_NAME', 'capgo_api-local')
    vi.stubEnv('PLUGIN_REGION_TARGETS', JSON.stringify([{ name: 'na', envName: 'capgo_plugin-na-prod', url: 'https://plugin.na.capgo.app/ok' }]))
    vi.stubEnv('API_SECRET', 'prewarm-secret')

    const owner = '00000000-0000-4000-8000-000000000001'
    const pointers = new Map<string, unknown>()
    const values = new Map<string, unknown>()
    const events: string[] = []
    const publish = async (logicalKey: string, generation: string, value: unknown) => {
      const kvKey = await pluginStateImmutableKey(logicalKey, generation)
      pointers.set(logicalKey, { f: 1, generation, kvKey })
      values.set(kvKey, value)
    }

    // 12 normal apps: batch 1 (apps 0..9) must dispatch before app 10's pointer is even read.
    const smallAppIds = Array.from({ length: PREWARM_MAX_APPS + 2 }, (_, idx) => `com.example.batch${idx}`)
    for (const id of smallAppIds) {
      await publish(await pluginStateAppKey(id), '1', {
        f: 1,
        app_id: id,
        built_at: 1,
        exists: true,
        owner: { owner_org: owner, block_provider_infra_requests: false },
        plan: { has_credits: false, customer_id: null, stripe: null },
        channels: [],
        overrides: {},
      })
    }

    // 1 oversized app with 5 x ~3.5 MiB manifests (~17.5 MiB > 12 MiB): reading must abort before manifest 5.
    const bigApp = 'com.example.bigmanifests'
    const bigPad = 'x'.repeat(3_500_000)
    const bigChannels = Array.from({ length: 5 }, (_, idx) => ({
      channels: { id: idx + 1, name: `ch-${idx}`, allow_dev: true, allow_prod: true, allow_emulator: true, allow_device: true, ios: true, android: true, electron: true, public: true, allow_device_self_set: false },
      version: { id: 500 + idx, name: `1.0.${idx}` },
      rolloutVersion: { id: null },
      version_ref: 500 + idx,
      owner_org: owner,
    }))
    await publish(await pluginStateAppKey(bigApp), '2', {
      f: 1,
      app_id: bigApp,
      built_at: 1,
      exists: true,
      owner: { owner_org: owner, block_provider_infra_requests: false },
      plan: { has_credits: false, customer_id: null, stripe: null },
      channels: bigChannels,
      overrides: {},
      manifest_ids: bigChannels.map(ch => ch.version.id),
    })
    for (const ch of bigChannels) {
      await publish(await pluginStateVersionKey(bigApp, ch.version.name), '2', { id: ch.version.id, owner_org: owner, deleted: false })
      await publish(pluginStateManifestKey(ch.version.id), '2', {
        f: 1,
        built_at: 1,
        version_id: ch.version.id,
        app_id: bigApp,
        deleted: false,
        entries: [{ file_name: 'bundle.js', file_hash: bigPad, s3_path: 'bundle.js' }],
        sizes: [],
      })
    }

    const app10Key = await pluginStateAppKey(smallAppIds[10]!)
    const manifest5Key = pluginStateManifestKey(504)
    const bindings = {
      PLUGIN_STATE: { get: vi.fn(async (key: string) => values.get(key) ?? null) },
      PLUGIN_STATE_POINTERS: {
        get: vi.fn(async (key: string) => {
          if (key === app10Key)
            events.push('read:app10')
          if (key === manifest5Key)
            events.push('read:manifest5')
          return pointers.has(key) ? { json: async () => pointers.get(key) } : null
        }),
      },
    }

    const fetchedPayloads: Record<string, unknown>[] = []
    vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit) => {
      events.push('fetch:start')
      const req = new Request(url, init)
      const decoded = await readPrewarmRequestBody(req) as Record<string, unknown>
      fetchedPayloads.push(decoded)
      if (Array.isArray(decoded.push)) {
        const pushApps = decoded.push as PushedPluginStateApp[]
        events.push(`fetch:push:${pushApps.length}`)
        return Response.json({ results: pushApps.map(item => ({ app_id: item.app_id, revision: '1', cached: 1 })) })
      }
      const ids = decoded.app_ids as string[]
      events.push(`fetch:pull:${ids.join(',')}`)
      return Response.json({ results: ids.map(app_id => ({ app_id, revision: '2', cached: 1 })) })
    }))

    await prewarmPluginStateRegions(context(bindings), [...smallAppIds, bigApp])
    // Incremental dispatch started batch 1 requests before assembling app #11.
    expect(events.indexOf('fetch:start')).toBeGreaterThan(-1)
    expect(events.indexOf('fetch:start')).toBeLessThan(events.indexOf('read:app10'))
    expect(events).toContain('fetch:push:10')
    // Oversized app aborted manifest loop cleanly without ever reading manifest #5 (504).
    expect(events).not.toContain('read:manifest5')
    expect(fetchedPayloads.some(payload => Array.isArray(payload.app_ids) && payload.app_ids.includes(bigApp))).toBe(true)
  })

  it('bounds assembly slot waits by assembly budget and anchors dispatch lastStart at run start plus delayMs', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
    vi.spyOn(console, 'log').mockImplementation(() => undefined)
    vi.stubEnv('ENV_NAME', 'capgo_api-prod')
    vi.stubEnv('PLUGIN_REGION_TARGETS', JSON.stringify(TEST_MULTI_REGIONS))
    vi.stubEnv('API_SECRET', 'prewarm-secret')
    vi.stubEnv('CAPGO_PREVENT_BACKGROUND_FUNCTIONS', 'true')

    const owner = '00000000-0000-4000-8000-000000000001'
    const app2 = 'com.example.overlap'
    const appKey = await pluginStateAppKey(app2)
    const kvKey = await pluginStateImmutableKey(appKey, '1')
    const pointerGet2 = vi.fn(async () => ({ json: async () => ({ f: 1, generation: '1', kvKey }) }))
    const drainRaw = new Request('https://api.capgo.app/triggers/updates_cache_purge', { method: 'POST' })
    const drainRun1 = { env: {}, req: { url: drainRaw.url, raw: drainRaw, header: () => undefined }, get: () => 'drain-1', set: () => {} } as any
    const drainRun2 = {
      env: {
        PLUGIN_STATE: { get: vi.fn(async () => ({ f: 1, app_id: app2, built_at: 1, exists: true, owner: { owner_org: owner, block_provider_infra_requests: false }, plan: { has_credits: false, customer_id: null, stripe: null }, channels: [], overrides: {} })) },
        PLUGIN_STATE_POINTERS: { get: pointerGet2 },
      },
      req: { url: drainRaw.url, raw: drainRaw, header: () => undefined },
      get: () => 'drain-2',
      set: () => {},
    } as any

    const run2StartOffsets: number[] = []
    const t0 = Date.now()
    vi.stubGlobal('fetch', vi.fn(async (_url: string, init: RequestInit) => {
      const body = await readPrewarmRequestBody(new Request(_url, init)) as { app_ids?: string[] }
      if (body.app_ids?.[0] === app2)
        run2StartOffsets.push(Date.now() - t0)
      await new Promise(resolve => setTimeout(resolve, 3500))
      return Response.json({ results: [{ app_id: body.app_ids?.[0] ?? 'com.example.r1', revision: '1', cached: 1 }] })
    }))

    // Run 1 occupies all 3 connection slots for ~10.5 s (9 regions * 3.5 s / 3 slots).
    schedulePluginStatePrewarm(drainRun1, ['com.example.r1'], 0)
    await vi.advanceTimersByTimeAsync(500)

    // Run 2 starts at +0.5 s (lastStart = +12.5 s, assemblyEndsAt = +4.5 s).
    const run2Promise = prewarmPluginStateRegions(drainRun2, [app2])
    await vi.advanceTimersByTimeAsync(20_000)
    const run2Results = await run2Promise

    // Assembly stopped waiting for a slot at +4.5 s (did not even hit R2 while blocked), fell back to { app_ids },
    // and NO regional call started after +12.5 s.
    expect(pointerGet2).not.toHaveBeenCalled()
    expect(run2StartOffsets.every(offset => offset <= 12_500)).toBe(true)
    expect(run2StartOffsets.length).toBeGreaterThan(0)
    expect(run2Results.some(region => region.error === 'budget_exhausted')).toBe(true)
  })
})
