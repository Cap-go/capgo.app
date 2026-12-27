import { app as updates } from '../backend/functions/_backend/plugin_runtime/plugins/updates.ts'
import { app as stats } from '../backend/functions/_backend/plugin_runtime/plugins/stats.ts'
import { app as channelSelf } from '../backend/functions/_backend/plugin_runtime/plugins/channel_self.ts'
import { resetReplicationLagMemory, setReplicationLagMemoryEntry } from '../backend/functions/_backend/plugin_runtime/utils/replicaFreshness.ts'
import { Hono } from 'hono'
import { afterEach, assert, beforeEach, describe, expect, it, vi } from 'vitest'
import plugin from '../cloudflare_workers/plugin/index.ts'
import snippet from '../cloudflare_workers/snippet/index.js'
import configs from '../configs.json'
import { CacheHelper } from '../backend/functions/_backend/plugin_runtime/utils/cache.ts'
import { getDatabaseURL, getReadReplicaBinding } from '../backend/functions/_backend/plugin_runtime/utils/pg.ts'
import { enforceServingPolicy, SERVING_POLICY_CACHE_TTL_SECONDS } from '../backend/functions/_backend/plugin_runtime/utils/servingPolicy.ts'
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
/** waitUntil work (cache refills) finishes before the next request. */
function executionContext() {
  const pending: Promise<unknown>[] = []
  return {
    ctx: { waitUntil: (promise: Promise<unknown>) => { pending.push(promise) }, passThroughOnException: () => {}, props: {} },
    settle: async () => { await Promise.all(pending.splice(0)) },
  }
}

beforeEach(() => { rollout.epoch = 'staging-test-epoch'; vi.stubEnv('ENV_NAME', 'capgo_plugin-eu-prod') })
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); vi.unstubAllEnvs(); vi.restoreAllMocks(); resetReplicationLagMemory() })

describe('serving policy', () => {
  it('reports disabled gateway status without R2 or a signing key', async () => {
    rollout.epoch = null
    const get = vi.fn(() => { throw new Error('Must not read policy store') })
    const response = await plugin.fetch(request('/serving_policy/' + appId), { PLUGIN_STATE_POINTERS: { get } })
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ app_id: appId, active: false, phase: 'disabled' })
    expect(get).not.toHaveBeenCalled()
  })

  it('fails closed on a policy-store outage before any app data', async () => {
    const { app, env, get, dataAccess } = harness(() => document())
    get.mockRejectedValueOnce(new Error('Synthetic provider outage'))
    expect((await app.fetch(request(), env)).status).toBe(503)
    expect(dataAccess).not.toHaveBeenCalled()
  })

  it('fails closed on a Deno gateway failure before any app data', async () => {
    const { app, env, dataAccess } = harness(() => document())
    const { PLUGIN_STATE_POINTERS: _binding, ...denoEnv } = env
    const fetcher = vi.fn<typeof fetch>(async () => Response.json({ active: false }, { status: 503 }))
    vi.stubGlobal('fetch', fetcher)
    expect((await app.fetch(request(), { ...denoEnv, PLUGIN_REGION_TARGETS: configs.plugin_region_targets.preprod })).status).toBe(503)
    expect(fetcher).toHaveBeenCalledOnce()
    expect(String(fetcher.mock.calls[0]?.[0])).toBe('https://plugin.preprod.capgo.app/serving_policy/' + appId)
    expect(dataAccess).not.toHaveBeenCalled()
  })

  it.each([
    ['prod', 'https://plugin.eu.capgo.app/serving_policy/'],
    ['preprod', 'https://plugin.preprod.capgo.app/serving_policy/'],
    ['local', 'http://localhost:8788/serving_policy/'],
  ] as const)('uses the configured %s policy store without an R2 binding', async (environment, baseUrl) => {
    const { app, env, dataAccess } = harness(() => document())
    const { PLUGIN_STATE_POINTERS: _binding, ...denoEnv } = env
    const fetcher = vi.fn<typeof fetch>(async () => Response.json({ ...document(), active: true, epoch: rollout.epoch }))
    vi.stubGlobal('fetch', fetcher)
    const response = await app.fetch(request(), { ...denoEnv, PLUGIN_REGION_TARGETS: configs.plugin_region_targets[environment] })
    expect(response.status).toBe(200)
    expect(String(fetcher.mock.calls[0]?.[0])).toBe(baseUrl + appId)
    expect(fetcher.mock.calls[0]?.[1]).toEqual({ redirect: 'manual', cache: 'no-store', signal: expect.any(AbortSignal) })
    expect(dataAccess).toHaveBeenCalledOnce()
  })

  it.each([
    { active: false, epoch: 'staging-test-epoch' },
    { active: true, epoch: 'another-test-epoch' },
  ])('rejects a disabled or different-epoch Deno policy gateway %j', async (activation) => {
    const { app, env, dataAccess } = harness(() => document())
    const { PLUGIN_STATE_POINTERS: _binding, ...denoEnv } = env
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({ ...document(), ...activation })))
    const response = await app.fetch(request(), { ...denoEnv, PLUGIN_REGION_TARGETS: configs.plugin_region_targets.preprod })
    expect(response.status).toBe(503)
    expect(dataAccess).not.toHaveBeenCalled()
  })

  it('does not silently query production when a Deno gateway is unconfigured', async () => {
    vi.stubEnv('PLUGIN_REGION_TARGETS', '')
    const { app, env, dataAccess } = harness(() => document())
    const { PLUGIN_STATE_POINTERS: _binding, ...denoEnv } = env
    const fetcher = vi.fn()
    vi.stubGlobal('fetch', fetcher)
    expect((await app.fetch(request(), denoEnv)).status).toBe(503)
    expect(fetcher).not.toHaveBeenCalled()
    expect(dataAccess).not.toHaveBeenCalled()
  })

  it('preserves legacy routing/cache keys with no policy/key/binding and ignores client activation', async () => {
    rollout.epoch = null
    const { app, env, get, dataAccess } = harness(() => { throw new Error('No policies initialized') })
    const fetcher = vi.fn(() => { throw new Error('No gateway allowed') })
    vi.stubGlobal('fetch', fetcher)
    const { PLUGIN_STATE_POINTERS: _pointers, ...legacyEnv } = env
    const response = await app.fetch(request('/', 'CDG', { 'x-capgo-serving-regions-enabled': 'true', 'envclient': 'prod', 'x-capgo-serving-ingress': 'fake' }), { ...legacyEnv, SERVING_REGIONS_ENABLED: 'true' })
    expect(await response.json()).toEqual({ url: 'postgres://eu', key: 'https://plugin.eu.capgo.app/cached' })
    expect(dataAccess).toHaveBeenCalledOnce()
    expect(get).not.toHaveBeenCalled()
    expect(fetcher).not.toHaveBeenCalled()
  })

  it('serves a warm pre-feature snippet cache while disabled with zero gateway calls', async () => {
    rollout.epoch = null
    const cache = { match: vi.fn(async () => Response.json({ error: 'on_premise_app' }, { status: 429 })), put: vi.fn(), delete: vi.fn() }
    vi.stubGlobal('caches', { default: cache })
    const fetcher = vi.fn(() => { throw new Error('No new dependency allowed') })
    vi.stubGlobal('fetch', fetcher)
    const req = new Request('https://plugin.capgo.app/updates', { method: 'POST', body: JSON.stringify({ app_id: appId }) })
    expect((await snippet.fetch(req)).status).toBe(429)
    expect(cache.match).toHaveBeenCalled()
    expect(fetcher).not.toHaveBeenCalled()
  })

  it.each([
    ['POST', '/updates'], ['POST', '/updates/manifest_size'], ['POST', '/plugin/updates'],
    ['POST', '/stats'], ['POST', '/plugin/stats'], ['POST', '/channel_self'],
    ['PUT', '/channel_self'], ['GET', '/channel_self'], ['DELETE', '/channel_self'],
  ])('gates shared %s %s on the cached policy before app-cache or database access', async (method, path) => {
    const app = new Hono()
    app.route('/updates', updates)
    app.route('/plugin/updates', updates)
    app.route('/stats', stats)
    app.route('/plugin/stats', stats)
    app.route('/channel_self', channelSelf)
    const cache = memoryCache()
    vi.stubGlobal('caches', { default: cache })
    const get = vi.fn(async () => ({ json: async () => document(['NA'], 'route') }))
    const body = { app_id: appId, device_id: '00000000-0000-4000-8000-000000000001', channel: 'production',
      platform: 'ios', version_name: '1.0.0', version_build: '1.0.0', version_os: '18',
      plugin_version: '8.35.0', is_prod: true, is_emulator: false, action: 'ping' }
    const query = new URLSearchParams(Object.fromEntries(Object.entries(body).map(([key, value]) => [key, String(value)])))
    const req = () => {
      const value = new Request('https://plugin.eu.capgo.app' + path + ((method === 'GET' || method === 'DELETE') ? '?' + query : ''), {
        method, headers: { 'content-type': 'application/json' },
        body: method === 'GET' || method === 'DELETE' ? undefined : JSON.stringify(body),
      })
      Object.defineProperty(value, 'cf', { value: { colo: 'CDG' } })
      return value
    }
    const { ctx, settle } = executionContext()
    const env = { PLUGIN_STATE_POINTERS: { get }, PLUGIN_STATE_KV: 'off' }
    expect((await app.fetch(req(), env, ctx)).status).toBe(403)
    await settle()
    expect((await app.fetch(req(), env, ctx)).status).toBe(403)
    // One refill per data center (its read plus the post-put re-read); every lookup was the policy copy.
    expect(get).toHaveBeenCalledTimes(2)
    expect(cache.match.mock.calls.map(([key]) => keyOf(key)).every(url => url.includes('/.serving-policy-v1'))).toBe(true)
  })

  it('defaults only absent legacy fields and rejects supplied malformed policies', () => {
    expect(parseServingPolicy(undefined, undefined)).toEqual({ regions: SERVING_REGIONS, mode: 'route' })
    for (const value of [null, [], ['EU', 'EU'], ['UNSUPPORTED'], 'EU'])
      expect(() => parseServingPolicy(value, 'route')).toThrow()
    expect(() => parseServingPolicy(['EU'], null)).toThrow()
  })

  it('reads the policy store once per data center and enforces later requests from the cached copy', async () => {
    const cache = memoryCache()
    vi.stubGlobal('caches', { default: cache })
    const { app, env, get, dataAccess } = harness(() => document(['NA'], 'route'))
    const { ctx, settle } = executionContext()
    expect((await app.fetch(request('/', 'EWR'), env, ctx)).status).toBe(200)
    await settle()
    for (let index = 0; index < 5; index++)
      expect((await app.fetch(request('/', index % 2 ? 'EWR' : 'CDG'), env, ctx)).status).toBe(index % 2 ? 200 : 403)
    // The refill's read and its post-put re-read; no read per request.
    expect(get).toHaveBeenCalledTimes(2)
    expect(dataAccess).toHaveBeenCalledTimes(3)
    const [[key, stored]] = [...cache.store.entries()]
    expect(key).toBe(`https://plugin.eu.capgo.app/.serving-policy-v1?app_id=${appId}`)
    // Long backstop only: the publication purge evicts it through the app's main tag.
    expect(stored.headers.get('Cache-Control')).toBe(`public, s-maxage=${SERVING_POLICY_CACHE_TTL_SECONDS}`)
    expect(stored.headers.get('Cache-Tag')).toBe(updatesAppCacheTag(appId))
    expect(SERVING_POLICY_CACHE_TTL_SECONDS).toBe(86400)
  })

  it('applies a published tightening once its purge evicts the cached copy', async () => {
    const cache = memoryCache()
    vi.stubGlobal('caches', { default: cache })
    let doc = document()
    const { app, env, get, dataAccess } = harness(() => doc)
    const { ctx, settle } = executionContext()
    expect((await app.fetch(request(), env, ctx)).status).toBe(200)
    await settle()
    doc = document(['NA'], 'block', '2')
    // Until the purge lands this data center keeps its copy: no per-request read.
    expect((await app.fetch(request(), env, ctx)).status).toBe(200)
    expect(get).toHaveBeenCalledTimes(2)
    cache.purgeTag(updatesAppCacheTag(appId))
    expect((await app.fetch(request(), env, ctx)).status).toBe(403)
    expect(get).toHaveBeenCalledTimes(4)
    expect(dataAccess).toHaveBeenCalledTimes(2)
  })

  it('overwrites a refill that a publication overtook with the newer policy', async () => {
    const cache = memoryCache()
    vi.stubGlobal('caches', { default: cache })
    let doc = document()
    const { app, env, get } = harness(() => doc)
    // The publication commits (and its purge already ran) while the put is in flight.
    cache.put.mockImplementationOnce(async (key: RequestInfo | URL, response: Response) => {
      cache.store.set(keyOf(key), response.clone())
      doc = document(['NA'], 'block', '2')
    })
    const { ctx, settle } = executionContext()
    expect((await app.fetch(request(), env, ctx)).status).toBe(200)
    await settle()
    // Read, re-read (newer: overwrite), re-read of the overwrite (unchanged: keep).
    expect(get).toHaveBeenCalledTimes(3)
    const [stored] = [...cache.store.values()]
    expect(await stored.clone().json()).toEqual({ v: { regions: ['NA'], mode: 'block' }, g: '2' })
    expect((await app.fetch(request(), env, ctx)).status).toBe(403)
    expect(get).toHaveBeenCalledTimes(3)
  })

  it('serves the refilled copy before its validation and the newer policy after it', async () => {
    const cache = memoryCache()
    vi.stubGlobal('caches', { default: cache })
    let doc = document()
    const { app, env, get } = harness(() => doc)
    const release = Promise.withResolvers<void>()
    const read = get.getMockImplementation()!
    // Hold the validation re-read: the publication lands meanwhile.
    get.mockImplementationOnce(read).mockImplementationOnce(async () => {
      await release.promise
      return read()
    })
    const { ctx, settle } = executionContext()
    expect((await app.fetch(request(), env, ctx)).status).toBe(200)
    doc = document(['NA'], 'block', '2')
    // Between put and re-read: the policy that was current when read from R2.
    expect((await app.fetch(request(), env, ctx)).status).toBe(200)
    release.resolve()
    await settle()
    expect((await app.fetch(request(), env, ctx)).status).toBe(403)
  })

  it.each([
    ['the overwrite put fails', { putFails: true, rereadFails: false, deleteFailures: 2 }, 0],
    ['the re-read fails', { putFails: false, rereadFails: true, deleteFailures: 1 }, 0],
    ['every delete fails', { putFails: true, rereadFails: false, deleteFailures: 3 }, 1],
  ])('deletes an overtaken copy with retries when %s', async (_, { putFails, rereadFails, deleteFailures }, remaining) => {
    const cache = memoryCache()
    vi.stubGlobal('caches', { default: cache })
    let doc = document()
    const { app, env, get } = harness(() => doc)
    cache.put.mockImplementationOnce(async (key: RequestInfo | URL, response: Response) => {
      cache.store.set(keyOf(key), response.clone())
      doc = document(['NA'], 'block', '2')
    })
    if (putFails)
      cache.put.mockImplementationOnce(async () => { throw new Error('Synthetic cache put failure') })
    if (rereadFails) {
      const read = get.getMockImplementation()!
      get.mockImplementationOnce(read).mockImplementationOnce(async () => { throw new Error('Synthetic R2 failure') })
    }
    for (let index = 0; index < deleteFailures; index++)
      cache.delete.mockImplementationOnce(async () => { throw new Error('Synthetic cache delete failure') })
    const { ctx, settle } = executionContext()
    expect((await app.fetch(request(), env, ctx)).status).toBe(200)
    await settle()
    expect(cache.delete).toHaveBeenCalledTimes(Math.min(deleteFailures + 1, 3))
    expect(cache.store.size).toBe(remaining)
  })

  it('keeps a refill whose re-read still sees the generation it was filled from', async () => {
    const cache = memoryCache()
    vi.stubGlobal('caches', { default: cache })
    const { app, env } = harness(() => document(['NA'], 'block', '7'))
    const { ctx, settle } = executionContext()
    await app.fetch(request('/', 'EWR'), env, ctx)
    await settle()
    expect(cache.store.size).toBe(1)
  })

  it('reads a missing document as the legacy all-regions default and caches it', async () => {
    const cache = memoryCache()
    vi.stubGlobal('caches', { default: cache })
    const { app, env, get, dataAccess } = harness(() => null)
    get.mockResolvedValue(null as never)
    const { ctx, settle } = executionContext()
    expect((await app.fetch(request('/', 'CDG'), env, ctx)).status).toBe(200)
    await settle()
    expect((await app.fetch(request('/', 'SYD'), env, ctx)).status).toBe(200)
    expect(get).toHaveBeenCalledTimes(2)
    expect(dataAccess).toHaveBeenCalledTimes(2)
  })

  it('marks a policy-store outage so the snippet does not open its circuit', async () => {
    const { app, env, get, dataAccess } = harness(() => document())
    get.mockRejectedValueOnce(new Error('Synthetic provider outage'))
    const response = await app.fetch(request(), env)
    expect(response.status).toBe(503)
    expect(response.headers.get('X-Serving-Policy')).toBe('unavailable')
    expect(dataAccess).not.toHaveBeenCalled()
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

  it('routes a request on a disabled Worker region to the EU replica and its own cache partition', async () => {
    const { app, env } = harness(() => document(['NA']))
    Object.defineProperty(env, 'HYPERDRIVE_CAPGO_DIRECT_EU', { get: () => { throw new Error('Forbidden primary selected') } })
    const response = await app.fetch(request('/', 'EWR'), env)
    expect(await response.json()).toEqual({ url: 'postgres://eu', key: 'https://plugin.eu.capgo.app/cached?serving_regions=NA' })
  })

  it('ignores a regional replica binding left over from an older deploy', async () => {
    const { app, env } = harness(() => document(['NA']))
    const stale = { ...env, HYPERDRIVE_CAPGO_READ_NA: { connectionString: 'postgres://retired-na' } }
    expect(await (await app.fetch(request('/', 'EWR'), stale)).json()).toMatchObject({ url: 'postgres://eu' })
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

  it('reads an allowed region without a replica of its own through the EU replica, never the primary', async () => {
    const { app, env } = harness(() => document(['AF']))
    Object.defineProperty(env, 'HYPERDRIVE_CAPGO_DIRECT_EU', { get: () => { throw new Error('Forbidden primary selected') } })
    const result = await (await app.fetch(request('/', 'JNB'), env)).json()
    assert(result && typeof result === 'object' && 'url' in result)
    expect(result.url).toBe('postgres://eu')
  })

  it('labels a retired region read with the EU replica it came from', async () => {
    const { env } = harness(() => document(['ME']))
    const app = new Hono()
    app.get('/', async (c) => {
      await enforceServingPolicy(c, appId)
      expect(getDatabaseURL(c, true)).toBe('postgres://eu')
      return c.json({ source: getReadReplicaBinding(c) })
    })
    expect(await (await app.fetch(request('/', 'DXB'), env)).json()).toEqual({ source: 'HYPERDRIVE_CAPGO_READ_EU' })
  })

  it('reports a completed restricted read after its replica becomes lagging, while rejecting new reads', async () => {
    const { env } = harness(() => document(['NA']))
    const app = new Hono()
    app.get('/', async (c) => {
      await enforceServingPolicy(c, appId)
      expect(getDatabaseURL(c, true)).toBe('postgres://eu')
      setReplicationLagMemoryEntry('HYPERDRIVE_CAPGO_READ_EU', { status: 'lagging', max_lag_seconds: 2400 })
      const source = getReadReplicaBinding(c)
      expect(() => getDatabaseURL(c, true)).toThrow()
      return c.json({ source })
    })
    const response = await app.fetch(request('/', 'EWR'), env)
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ source: 'HYPERDRIVE_CAPGO_READ_EU' })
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

  it('fences an old publisher and requires ingress readiness before restricting', async () => {
    const providers = publicationProviders()
    const old = createPluginStateSyncStore(providers.namespace, providers.pointers, '1')
    const latest = createPluginStateSyncStore(providers.namespace, providers.pointers, '2')
    await expect(latest.publishServingPolicy(appId, ['NA'], 'route', 'staging-test-epoch')).rejects.toThrow('ready')
    providers.objects.set('sr1:ready', { body: '{"f":1,"epoch":"staging-test-epoch"}', etag: 'ready' })
    await latest.publishServingPolicy(appId, ['NA'], 'route', 'staging-test-epoch')
    await old.publishServingPolicy(appId, ['EU'], 'route', 'staging-test-epoch')
    expect(JSON.parse(providers.objects.get('sr1:' + appId)!.body).policy.regions).toEqual(['NA'])
    const preparation = createPluginStateSyncStore(providers.namespace, providers.pointers, '3')
    await expect(preparation.publishServingPolicy(appId, [...SERVING_REGIONS], 'route')).rejects.toThrow('Preparation cannot replace')
    expect(providers.namespace.get).not.toHaveBeenCalled()
  })

  it('reports whether a publication changed the enforced policy, so only real changes purge', async () => {
    const providers = publicationProviders()
    providers.objects.set('sr1:ready', { body: JSON.stringify({ f: 1, epoch: rollout.epoch }), etag: 'ready' })
    const publish = (generation: string, regions: string[], mode: string, epoch: string | null = rollout.epoch) =>
      createPluginStateSyncStore(providers.namespace, providers.pointers, generation).publishServingPolicy(appId, regions, mode, epoch)
    // A missing document already reads as the legacy default.
    expect(await publish('1', [...SERVING_REGIONS], 'route', null)).toBe(false)
    expect(await publish('2', ['NA'], 'block')).toBe(true)
    expect(await publish('3', ['NA'], 'block')).toBe(false)
    // A retry that finds its own generation cannot know whether the lost attempt changed the policy: purge.
    expect(await publish('3', ['EU'], 'block')).toBe(true)
    expect(await publish('2', ['EU'], 'block')).toBe(false)
    // Neither conflicting EU call replaced the stored generation-3 document.
    expect(JSON.parse(providers.objects.get('sr1:' + appId)!.body)).toMatchObject({ generation: '3', policy: { regions: ['NA'], mode: 'block' } })
    expect(await publish('4', [...SERVING_REGIONS], 'route')).toBe(true)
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
  function subrequests(cache: ReturnType<typeof memoryCache>, fetcher: ReturnType<typeof vi.fn>) {
    return fetcher.mock.calls.length + cache.match.mock.calls.length + cache.put.mock.calls.length + cache.delete.mock.calls.length
  }

  it.each([null, 'staging-test-epoch'])('adds no subrequest for an unrestricted app with reader epoch %s', async (epoch) => {
    rollout.epoch = epoch
    const cache = memoryCache()
    vi.stubGlobal('caches', { default: cache })
    const fetcher = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) => Response.json({ status: 'ok' }))
    vi.stubGlobal('fetch', fetcher)
    expect((await snippet.fetch(snippetRequest('https://plugin.capgo.app/updates', 'CDG'))).status).toBe(200)
    // Edge entry, worker (circuit read skipped under Business 3-subrequest budget).
    expect(subrequests(cache, fetcher)).toBe(2)
    expect(fetcher.mock.calls.map(([url]) => String(url))).toEqual(['https://plugin.eu.capgo.app/updates'])
  })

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

  it.each([
    ['https://plugin.capgo.app/stats', 'stats/POST', { app_id: appId, device_id: 'device', action: 'ping' }],
    ['https://api.capgo.app/plugin/updates', 'updates/POST/ios/production', updatesBody],
    ['https://updates.example.com/updates', 'updates/POST/ios/production', updatesBody],
  ])('blocks %s from a stored policy without any backend call', async (url, variant, body) => {
    const cache = memoryCache()
    // api.capgo.app keeps its Cache API entries under plugin.capgo.app.
    const keyHost = new URL(url).hostname === 'api.capgo.app' ? 'plugin.capgo.app' : new URL(url).hostname
    cache.store.set(`https://${keyHost}/__internal__/edge-v4/${encodeURIComponent(appId)}/${variant}`, storedPolicy(['NA']))
    vi.stubGlobal('caches', { default: cache })
    const fetcher = vi.fn()
    vi.stubGlobal('fetch', fetcher)
    expect((await snippet.fetch(snippetRequest(url, 'CDG', body))).status).toBe(403)
    expect(fetcher).not.toHaveBeenCalled()
    expect(cache.match).toHaveBeenCalledOnce()
  })

  it.each([
    ['on-prem', { error: 'on_premise_app' }, 'app-onprem-v2:'],
    ['plan-upgrade', { error: 'need_plan_upgrade' }, 'app-plan-v2:'],
  ])('lets a policy publication evict a cached %s answer at the policy edge key', async (_, answer, ownTag) => {
    for (const epoch of [null, 'staging-test-epoch']) {
      rollout.epoch = epoch
      const cache = memoryCache()
      vi.stubGlobal('caches', { default: cache })
      vi.stubGlobal('fetch', vi.fn(async () => Response.json(answer, { status: 429, headers: { 'Cache-Control': 'max-age=600' } })))
      expect((await snippet.fetch(snippetRequest('https://plugin.capgo.app/updates', 'CDG'))).status).toBe(429)
      const tags = (cache.store.get(edgeKey)?.headers.get('Cache-Tag') ?? '').split(',')
      expect(tags).toContain(ownTag + appId)
      expect(tags.includes(updatesAppCacheTag(appId))).toBe(epoch !== null)
    }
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

  it('replaces a stored policy with a strictly newer publication', async () => {
    const cache = memoryCache()
    cache.store.set(edgeKey, storedPolicy(['NA'], rollout.epoch, '5'))
    vi.stubGlobal('caches', { default: cache })
    vi.stubGlobal('fetch', vi.fn(async () => restrictedAnswer(['NA', 'EU'], '12')))
    await snippet.fetch(snippetRequest('https://plugin.capgo.app/updates', 'EWR'))
    expect(await cache.store.get(edgeKey)?.clone().json()).toEqual({ sp: { e: rollout.epoch, r: ['NA', 'EU'], g: '12' } })
  })

  it.each([undefined, 'not-a-generation'])('learns nothing from a restricted answer without a valid generation (%s)', async (generation) => {
    const cache = memoryCache()
    vi.stubGlobal('caches', { default: cache })
    vi.stubGlobal('fetch', vi.fn(async () => restrictedAnswer(['NA'], generation)))
    expect((await snippet.fetch(snippetRequest('https://plugin.capgo.app/updates', 'CDG'))).status).toBe(403)
    expect(cache.store.has(edgeKey)).toBe(false)
  })

  it('ignores a stored policy without a generation', async () => {
    const cache = memoryCache()
    cache.store.set(edgeKey, Response.json({ sp: { e: rollout.epoch, r: ['NA'] } }, { headers: { 'X-Edge-Kind': 'answers' } }))
    vi.stubGlobal('caches', { default: cache })
    const fetcher = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) => Response.json({ status: 'ok' }))
    vi.stubGlobal('fetch', fetcher)
    expect((await snippet.fetch(snippetRequest('https://plugin.capgo.app/updates', 'CDG'))).status).toBe(200)
    expect(fetcher).toHaveBeenCalledOnce()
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

  it('filters every retry of an allowed ingress and never uses original origin, staying under three subrequests', async () => {
    const cache = memoryCache()
    cache.store.set(edgeKey, storedPolicy(['NA']))
    vi.stubGlobal('caches', { default: cache })
    const targets: string[] = []
    const fetcher = vi.fn(async (input: Request | string) => {
      targets.push(typeof input === 'string' ? input : input.url)
      return Response.json({ error: 'offline' }, { status: 503 })
    })
    vi.stubGlobal('fetch', fetcher)
    expect((await snippet.fetch(snippetRequest('https://plugin.capgo.app/updates', 'EWR'))).status).toBe(503)
    expect(targets.length).toBeGreaterThan(0)
    expect(targets.every(url => url.startsWith('https://plugin.na.capgo.app/'))).toBe(true)
    expect(subrequests(cache, fetcher)).toBeLessThanOrEqual(3)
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
    expect(fetcher.mock.calls.map(([url]) => String(url))).toEqual(['https://plugin.na.capgo.app/stats'])
  })

  it('answers a worker policy-store outage without opening the circuit or retrying', async () => {
    const cache = memoryCache()
    vi.stubGlobal('caches', { default: cache })
    const fetcher = vi.fn(async () => Response.json({ error: 'serving_policy_unavailable' }, { status: 503, headers: { 'X-Serving-Policy': 'unavailable' } }))
    vi.stubGlobal('fetch', fetcher)
    const response = await snippet.fetch(snippetRequest('https://plugin.capgo.app/updates', 'CDG'))
    expect(response.status).toBe(503)
    expect(response.headers.get('X-Serving-Policy')).toBeNull()
    expect(fetcher).toHaveBeenCalledOnce()
    expect([...cache.store.keys()].some(key => key.includes('circuit-breaker'))).toBe(false)
  })

  it.each([null, 'another-epoch'])('ignores a stored policy when the reader epoch differs (%s)', async (epoch) => {
    const cache = memoryCache()
    cache.store.set(edgeKey, storedPolicy(['NA'], 'stored-epoch'))
    rollout.epoch = epoch
    vi.stubGlobal('caches', { default: cache })
    const fetcher = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) => Response.json({ status: 'ok' }))
    vi.stubGlobal('fetch', fetcher)
    expect((await snippet.fetch(snippetRequest('https://plugin.capgo.app/updates', 'CDG'))).status).toBe(200)
    expect(fetcher.mock.calls.map(([url]) => String(url))).toEqual(['https://plugin.eu.capgo.app/updates'])
  })

  it.each([null, 'staging-test-epoch'])('fails over from an unhealthy primary under Business 3-subrequest budget (circuit read skipped) with reader epoch %s', async (epoch) => {
    rollout.epoch = epoch
    const cache = memoryCache()
    cache.store.set(edgeKey, storedPolicy(['NA', 'HK'], 'staging-test-epoch'))
    cache.store.set(`https://plugin.capgo.app/__internal__/circuit-breaker/IAD/${encodeURIComponent('https://plugin.na.capgo.app')}`, Response.json({ unhealthyAt: Date.now() }))
    vi.stubGlobal('caches', { default: cache })
    const fetcher = vi.fn(async (input: RequestInfo | URL, _init?: RequestInit) => String(input).startsWith('https://plugin.na.capgo.app/')
      ? Response.json({ error: 'bad_gateway' }, { status: 502 })
      : Response.json({ status: 'ok' }))
    vi.stubGlobal('fetch', fetcher)
    expect((await snippet.fetch(snippetRequest('https://plugin.capgo.app/updates', 'IAD'))).status).toBe(200)
    expect(fetcher.mock.calls.map(([url]) => String(url))).toEqual([
      'https://plugin.na.capgo.app/updates',
      epoch ? 'https://plugin.hk.capgo.app/updates' : 'https://plugin.eu.capgo.app/updates',
    ])
    expect(subrequests(cache, fetcher)).toBeLessThanOrEqual(3)

    // Subsequent request in the same isolate skips the unhealthy primary via the in-isolate circuit breaker.
    fetcher.mockClear()
    cache.match.mockClear()
    cache.put.mockClear()
    expect((await snippet.fetch(snippetRequest('https://plugin.capgo.app/updates', 'IAD'))).status).toBe(200)
    expect(fetcher.mock.calls.map(([url]) => String(url))).toEqual([
      epoch ? 'https://plugin.hk.capgo.app/updates' : 'https://plugin.eu.capgo.app/updates',
    ])
    expect(subrequests(cache, fetcher)).toBeLessThanOrEqual(3)
  })

  it('prioritizes persisting X-Capgo-Edge-Ip-Limit over updating a newer serving policy within 3 subrequests', async () => {
    rollout.epoch = 'staging-test-epoch'
    const cache = memoryCache()
    cache.store.set(edgeKey, storedPolicy(['NA'], rollout.epoch, '5'))
    vi.stubGlobal('caches', { default: cache })
    const resetAt = Math.floor(Date.now() / 1000) + 600
    const fetcher = vi.fn(async (_input: RequestInfo | URL, _init?: RequestInit) => Response.json(
      { error: 'rate_limited' },
      {
        status: 429,
        headers: {
          'X-Serving-Regions': 'NA,EU',
          'X-Serving-Policy-Generation': '12',
          'X-Capgo-Edge-Ip-Limit': String(resetAt),
        },
      },
    ))
    vi.stubGlobal('fetch', fetcher)

    const res = await snippet.fetch(snippetRequest('https://plugin.capgo.app/updates', 'EWR'))
    expect(res.status).toBe(429)
    expect(subrequests(cache, fetcher)).toBeLessThanOrEqual(3)
    expect([...cache.store.keys()].some(key => key.includes('/edge-ip-limit-v1/'))).toBe(true)
    expect(await cache.store.get(edgeKey)?.clone().json()).toEqual({ sp: { e: rollout.epoch, r: ['NA'], g: '5' } })
  })

  it.each([
    ['/updates', 'updates/POST/ios/production', updatesBody],
    ['/stats', 'stats/POST', { ...updatesBody, action: 'set' }],
    ['/channel_self', 'channel_self/POST', updatesBody],
  ])('probes a skipped policy-permitted primary when the secondary fails on %s so restricted apps do not strand', async (path, variant, reqBody) => {
    rollout.epoch = 'staging-test-epoch'
    const cache = memoryCache()
    cache.store.set(`https://plugin.capgo.app/__internal__/edge-v4/${encodeURIComponent(appId)}/${variant}`, storedPolicy(['NA', 'HK'], rollout.epoch))
    vi.stubGlobal('caches', { default: cache })
    let naHealthy = false
    let hkHealthy = true
    const fetcher = vi.fn(async (input: RequestInfo | URL, _init?: RequestInit) => {
      const origin = new URL(String(input)).origin
      if (origin === 'https://plugin.na.capgo.app' && !naHealthy)
        return Response.json({ error: 'bad_gateway' }, { status: 502 })
      if (origin === 'https://plugin.hk.capgo.app' && !hkHealthy)
        return Response.json({ error: 'bad_gateway' }, { status: 502 })
      return Response.json({ status: 'ok' })
    })
    vi.stubGlobal('fetch', fetcher)

    // Request 1: NA fails (local circuit opens), HK answers.
    expect((await snippet.fetch(snippetRequest(`https://plugin.capgo.app${path}`, 'IAD', reqBody))).status).toBe(200)
    expect(fetcher.mock.calls.map(([url]) => String(url))).toEqual([
      `https://plugin.na.capgo.app${path}`,
      `https://plugin.hk.capgo.app${path}`,
    ])

    // Request 2: NA has recovered while HK fails -> HK is tried, probe is queued before markUnhealthy, NA answers within 3 subrequests.
    naHealthy = true
    hkHealthy = false
    fetcher.mockClear()
    cache.match.mockClear()
    cache.put.mockClear()
    expect((await snippet.fetch(snippetRequest(`https://plugin.capgo.app${path}`, 'IAD', reqBody))).status).toBe(200)
    expect(fetcher.mock.calls.map(([url]) => String(url))).toEqual([
      `https://plugin.hk.capgo.app${path}`,
      `https://plugin.na.capgo.app${path}`,
    ])
    expect(subrequests(cache, fetcher)).toBeLessThanOrEqual(3)

    // Request 3: NA circuit was cleared by the successful probe.
    fetcher.mockClear()
    cache.match.mockClear()
    cache.put.mockClear()
    expect((await snippet.fetch(snippetRequest(`https://plugin.capgo.app${path}`, 'IAD', reqBody))).status).toBe(200)
    expect(fetcher.mock.calls.map(([url]) => String(url))).toEqual([`https://plugin.na.capgo.app${path}`])
    expect(subrequests(cache, fetcher)).toBeLessThanOrEqual(3)
  })
})
