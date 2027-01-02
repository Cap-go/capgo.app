import { resetReplicationLagMemory, setReplicationLagMemoryEntry } from '../backend/functions/_backend/plugin_runtime/utils/replicaFreshness.ts'
import { Hono } from 'hono'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import snippet from '../cloudflare_workers/snippet/index.js'
import { CacheHelper } from '../backend/functions/_backend/plugin_runtime/utils/cache.ts'
import { getDatabaseURL } from '../backend/functions/_backend/plugin_runtime/utils/pg.ts'
import { enforceServingPolicy } from '../backend/functions/_backend/plugin_runtime/utils/servingPolicy.ts'
import { updatesAppCacheTag } from '../backend/functions/_backend/plugin_runtime/utils/updatesCacheTag.ts'
import { parseServingPolicy, SERVING_REGIONS } from '../backend/functions/_backend/plugin_runtime/utils/servingRegions.ts'
import { createPluginStateSyncStore } from '../backend/functions/_backend/triggers/plugin_state_sync.ts'
import { publicationProviders } from './plugin-state-publication-fixture.ts'

const rollout = vi.hoisted(() => ({ epoch: 'staging-test-epoch' as string | null }))
vi.mock('../backend/functions/_backend/plugin_runtime/utils/servingRegionRollout.js', () => ({ get servingRegionReaderEpoch() { return rollout.epoch } }))

vi.mock('hono/adapter', async (original) => ({ ...await original<typeof import('hono/adapter')>(), getRuntimeKey: () => 'workerd' }))
const appId = 'com.example.serving'
function document(regions: string[] = [...SERVING_REGIONS], mode = 'route', generation = '1') {
  return { f: 1, app_id: appId, generation, policy: { regions, mode } }
}
function request(path = '/', colo = 'CDG', headers = {}) {
  const req = new Request('https://plugin.eu.capgo.app' + path, { headers: { 'cf-connecting-ip': '192.0.2.1', ...headers } })
  Object.defineProperty(req, 'cf', { value: { colo } })
  return req
}
function harness(value: () => unknown) {
  const dataAccess = vi.fn()
  const get = vi.fn(async () => ({ json: async () => value() }))
  const app = new Hono()
  app.get('/', async (c) => {
    await enforceServingPolicy(c, appId)
    dataAccess()
    return c.json({ url: getDatabaseURL(c, true), key: new CacheHelper(c).buildRequest('/cached').url })
  })
  const env = {
    ENV_NAME: 'capgo_plugin-eu-prod', PLUGIN_STATE_KV: 'off',
    PLUGIN_STATE_POINTERS: { get },
    HYPERDRIVE_CAPGO_READ_EU: { connectionString: 'postgres://eu' },
    HYPERDRIVE_CAPGO_DIRECT_EU: { connectionString: 'postgres://forbidden-primary' },
  }
  return { app, env, get, dataAccess }
}

function keyOf(key: RequestInfo | URL) {
  return key instanceof Request ? key.url : String(key)
}
/** Cache API stand-in with purge-by-tag, shared by the Workers and the snippet. */
function memoryCache() {
  const store = new Map<string, Response>()
  return {
    store,
    match: vi.fn(async (key: RequestInfo | URL) => store.get(keyOf(key))?.clone()),
    put: vi.fn(async (key: RequestInfo | URL, response: Response) => { store.set(keyOf(key), response.clone()) }),
    delete: vi.fn(async (key: RequestInfo | URL) => store.delete(keyOf(key))),
    purgeTag(tag: string) {
      for (const [key, response] of store) {
        if ((response.headers.get('Cache-Tag') ?? '').split(',').includes(tag))
          store.delete(key)
      }
    },
  }
}

beforeEach(() => { rollout.epoch = 'staging-test-epoch'; vi.stubEnv('ENV_NAME', 'capgo_plugin-eu-prod') })
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); vi.unstubAllEnvs(); vi.restoreAllMocks(); resetReplicationLagMemory() })

describe('serving policy', () => {
  it('fails closed on a policy-store outage before any app data', async () => {
    const { app, env, get, dataAccess } = harness(() => document())
    get.mockRejectedValueOnce(new Error('Synthetic provider outage'))
    expect((await app.fetch(request(), env)).status).toBe(503)
    expect(dataAccess).not.toHaveBeenCalled()
  })

  it('defaults only absent legacy fields and rejects supplied malformed policies', () => {
    expect(parseServingPolicy(undefined, undefined)).toEqual({ regions: SERVING_REGIONS, mode: 'route' })
    for (const value of [null, [], ['EU', 'EU'], ['UNSUPPORTED'], 'EU'])
      expect(() => parseServingPolicy(value, 'route')).toThrow()
    expect(() => parseServingPolicy(['EU'], null)).toThrow()
  })

  it('ignores spoofed ingress headers: only trusted request.cf.colo counts', async () => {
    const { app, env, dataAccess } = harness(() => document(['NA'], 'block'))
    expect((await app.fetch(request('/', 'CDG', { 'X-Region': 'NA', 'x-capgo-serving-ingress': 'forged' }), env)).status).toBe(403)
    expect((await app.fetch(request('/', 'EWR', { 'X-Region': 'EU' }), env)).status).toBe(200)
    expect(dataAccess).toHaveBeenCalledOnce()
  })

  it('blocks a deselected device region even with a legacy route preference', async () => {
    const { app, env, dataAccess } = harness(() => document(['NA']))
    const response = await app.fetch(request(), env)
    expect(response.status).toBe(403)
    expect(dataAccess).not.toHaveBeenCalled()
  })

  it('fails closed before data for an invalid policy document', async () => {
    const { app, env, dataAccess } = harness(() => ({ ...document(), policy: { regions: null, mode: 'route' } }))
    expect((await app.fetch(request(), env)).status).toBe(503)
    expect(dataAccess).not.toHaveBeenCalled()
  })

  it.each([[['NA', 'HK'], 'EWR'], [['EU'], 'CDG'], [['AF', 'ME'], 'JNB']])('fails closed while the EU replica lags for %j, never reading the primary', async (regions, colo) => {
    const { app, env } = harness(() => document(regions))
    Object.defineProperty(env, 'HYPERDRIVE_CAPGO_DIRECT_EU', { get: () => { throw new Error('Forbidden primary selected') } })
    expect(await (await app.fetch(request('/', colo), env)).json()).toMatchObject({ url: 'postgres://eu' })
    setReplicationLagMemoryEntry('HYPERDRIVE_CAPGO_READ_EU', { status: 'lagging', max_lag_seconds: 2400 })
    expect((await app.fetch(request('/', colo), env)).status).toBe(503)
  })

  it('never falls back to the primary when the EU replica binding is absent', async () => {
    const { app, env } = harness(() => document(['HK']))
    const { HYPERDRIVE_CAPGO_READ_EU: _eu, ...withoutEU } = env
    expect((await app.fetch(request('/', 'HKG'), withoutEU)).status).toBe(503)
  })

  it('fences a delayed policy CAS after a newer publisher wins', async () => {
    const providers = publicationProviders()
    providers.objects.set('sr1:ready', { body: JSON.stringify({ f: 1, epoch: rollout.epoch }), etag: 'ready' })
    const old = createPluginStateSyncStore(providers.namespace, providers.pointers, '1')
    const latest = createPluginStateSyncStore(providers.namespace, providers.pointers, '2')
    const entered = Promise.withResolvers<void>()
    const release = Promise.withResolvers<void>()
    const put = providers.pointers.put.getMockImplementation()!
    providers.pointers.put.mockImplementation(async (...args) => {
      if (JSON.parse(args[1]).generation === '1') {
        entered.resolve()
        await release.promise
      }
      return put(...args)
    })
    const delayed = old.publishServingPolicy(appId, [...SERVING_REGIONS], 'route')
    await entered.promise
    await latest.publishServingPolicy(appId, ['NA'], 'block', rollout.epoch)
    release.resolve()
    await delayed
    expect(JSON.parse(providers.objects.get('sr1:' + appId)!.body)).toMatchObject({ generation: '2', policy: { regions: ['NA'], mode: 'block' } })
  })
})

describe('snippet serving policy from its edge entries', () => {
  const edgeKey = `https://plugin.capgo.app/__internal__/edge-v4/${encodeURIComponent(appId)}/updates/POST/ios/production`
  const updatesBody = { app_id: appId, device_id: '00000000-0000-4000-8000-000000000001', platform: 'ios', defaultChannel: 'production' }
  function snippetRequest(url: string, colo: string, body: unknown = updatesBody, extraCf: Record<string, unknown> = {}) {
    const req = new Request(url, { method: 'POST', headers: { 'cf-connecting-ip': '192.0.2.1' }, body: JSON.stringify(body) })
    Object.defineProperty(req, 'cf', { value: { colo, ...extraCf } })
    return req
  }
  function storedPolicy(regions: string[], epoch: string | null = rollout.epoch, generation = '1') {
    return Response.json({ sp: { e: epoch, r: regions, g: generation } }, { headers: { 'X-Edge-Kind': 'answers', 'Cache-Tag': updatesAppCacheTag(appId) } })
  }

  it('learns a restricted policy from the worker and then denies a deselected ingress at the edge', async () => {
    const cache = memoryCache()
    vi.stubGlobal('caches', { default: cache })
    const { app, env } = harness(() => document(['NA'], 'block'))
    // The worker sees the snippet data center as its own trusted colo.
    const fetcher = vi.fn(async (input: Request | string, init?: RequestInit) => {
      const req = new Request(input, init)
      return app.fetch(request('/', 'CDG', Object.fromEntries(req.headers)), env)
    })
    vi.stubGlobal('fetch', fetcher)
    const first = await snippet.fetch(snippetRequest('https://plugin.capgo.app/updates', 'CDG'))
    expect(first.status).toBe(403)
    expect(fetcher).toHaveBeenCalledTimes(1)
    const stored = cache.store.get(edgeKey)
    expect(await stored?.clone().json()).toEqual({ sp: { e: rollout.epoch, r: ['NA'], g: '1' } })
    expect(stored?.headers.get('Cache-Tag')).toBe(updatesAppCacheTag(appId))
    expect(stored?.headers.get('Cache-Control')).toBe('public, max-age=86400')

    fetcher.mockClear()
    cache.match.mockClear()
    cache.put.mockClear()
    const second = await snippet.fetch(snippetRequest('https://plugin.capgo.app/updates', 'CDG'))
    expect(second.status).toBe(403)
    expect(await second.json()).toMatchObject({ error: 'serving_region_blocked' })
    // The policy rode in the edge entry read anyway: no worker request at all.
    expect(fetcher).not.toHaveBeenCalled()
    expect(cache.match).toHaveBeenCalledOnce()
    expect(cache.put).not.toHaveBeenCalled()

    // A policy publication purges the app tag: the next request asks the worker again.
    cache.purgeTag(updatesAppCacheTag(appId))
    await snippet.fetch(snippetRequest('https://plugin.capgo.app/updates', 'CDG'))
    expect(fetcher).toHaveBeenCalledOnce()
  })

  function restrictedAnswer(regions: string[], generation?: string) {
    return Response.json({ error: 'serving_region_blocked' }, { status: 403, headers: { 'X-Serving-Regions': regions.join(','), ...(generation ? { 'X-Serving-Policy-Generation': generation } : {}) } })
  }

  it('never replaces a stored policy with a delayed answer from an older publication', async () => {
    const cache = memoryCache()
    // Allowed NA device: the newer generation 5 (NA only) is stored.
    cache.store.set(edgeKey, storedPolicy(['NA'], rollout.epoch, '5'))
    vi.stubGlobal('caches', { default: cache })
    // A worker answer still reflecting generation 4 (EU only) arrives late.
    vi.stubGlobal('fetch', vi.fn(async () => restrictedAnswer(['EU'], '4')))
    await snippet.fetch(snippetRequest('https://plugin.capgo.app/updates', 'EWR'))
    expect(await cache.store.get(edgeKey)?.clone().json()).toEqual({ sp: { e: rollout.epoch, r: ['NA'], g: '5' } })
    expect(cache.put).not.toHaveBeenCalled()
    // NA stays allowed at the edge (it reaches the worker), EU stays denied.
    expect((await snippet.fetch(snippetRequest('https://plugin.capgo.app/updates', 'CDG'))).status).toBe(403)
  })

  it('denies an unattested ingress of a stored restricted app', async () => {
    const cache = memoryCache()
    cache.store.set(edgeKey, storedPolicy([...SERVING_REGIONS]))
    vi.stubGlobal('caches', { default: cache })
    const fetcher = vi.fn()
    vi.stubGlobal('fetch', fetcher)
    expect((await snippet.fetch(snippetRequest('https://plugin.capgo.app/updates', 'UNKNOWN', updatesBody, { latitude: '48.85', longitude: '2.35', continent: 'EU' }))).status).toBe(403)
    expect(fetcher).not.toHaveBeenCalled()
  })

  it('never answers a stored restricted app from the edge, even for /stats', async () => {
    const cache = memoryCache()
    cache.store.set(`https://plugin.capgo.app/__internal__/edge-v4/${encodeURIComponent(appId)}/stats/POST`, storedPolicy(['NA']))
    vi.stubGlobal('caches', { default: cache })
    const fetcher = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) => Response.json({ status: 'ok' }))
    vi.stubGlobal('fetch', fetcher)
    const event = { app_id: appId, device_id: '00000000-0000-4000-8000-000000000001', platform: 'ios', version_name: '1.0.0', version_os: '18', is_emulator: false, is_prod: true, action: 'ping' }
    const response = await snippet.fetch(snippetRequest('https://plugin.capgo.app/stats', 'EWR', event))
    expect(response.status).toBe(200)
    expect(response.headers.get('X-Capgo-Edge')).toBeNull()
    expect(fetcher.mock.calls.map(([input]) => input instanceof Request ? input.url : String(input))).toEqual(['https://plugin.capgo.app/stats'])
  })
})
