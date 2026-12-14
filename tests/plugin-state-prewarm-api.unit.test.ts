import { Buffer } from 'node:buffer'
import { createHash } from 'node:crypto'
import process from 'node:process'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { pluginStateAppKey, pluginStateImmutableKey, pluginStateManifestKey, pluginStateVersionKey } from '../supabase/functions/_backend/plugin_runtime/utils/pluginStateFormat.ts'
import { readPrewarmRequestBody } from '../supabase/functions/_backend/plugin_runtime/utils/pluginStatePushPrewarm.ts'
import { prewarm } from '../supabase/functions/_backend/public/app/prewarm.ts'
import { PLUGIN_REGIONS } from '../supabase/functions/_backend/utils/pluginRegionTargets.ts'
import { checkPermission } from '../supabase/functions/_backend/utils/rbac.ts'

vi.mock('../supabase/functions/_backend/utils/rbac.ts', () => ({ checkPermission: vi.fn() }))

const APP_ID = 'com.example.prewarm'
// An inherited PLUGIN_REGION_TARGETS would replace the production region list.
const inheritedTargets = process.env.PLUGIN_REGION_TARGETS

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

  it('returns one line per region for the app', async () => {
    vi.mocked(checkPermission).mockResolvedValue(true)
    vi.stubEnv('ENV_NAME', 'capgo_api-prod')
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
    expect(body.regions.map(region => region.region)).toEqual(PLUGIN_REGIONS.map(region => region.name))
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
    expect(body.regions).toHaveLength(PLUGIN_REGIONS.length)
    expect(body.regions.every(region => region.status === 200 && region.cached === 3 && region.revision === '7' && region.error === null)).toBe(true)
    // Assembled once in EU (3 pointers + 3 KV values), then pushed gzipped to all 9 regions.
    expect(bindings.PLUGIN_STATE_POINTERS.get).toHaveBeenCalledTimes(3)
    expect(bindings.PLUGIN_STATE.get).toHaveBeenCalledTimes(3)
    expect(receivedBodies).toHaveLength(PLUGIN_REGIONS.length)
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
})
