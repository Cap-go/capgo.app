import { Hono } from 'hono'
import { afterEach, expect, it, vi } from 'vitest'
import { getManifestDownloadSize, MAX_MANIFEST_SIZE_VERSIONS } from '../backend/functions/_backend/plugin_runtime/utils/manifest_size.ts'
import { pluginStateAppKey, pluginStateManifestKey } from '../backend/functions/_backend/plugin_runtime/utils/pluginStateFormat.ts'
import { pluginStateBucket } from '../backend/functions/_backend/plugin_runtime/utils/pluginStateSwitch.ts'

const database = vi.hoisted(() => ({ query: vi.fn() }))

vi.mock('../backend/functions/_backend/plugin_runtime/utils/pg.ts', async (importOriginal) => ({
  ...await importOriginal<typeof import('../backend/functions/_backend/plugin_runtime/utils/pg.ts')>(),
  getPgClient: async () => ({ query: database.query }),
  closeClient: async () => undefined,
}))

vi.mock('../backend/functions/_backend/plugin_runtime/utils/pluginStateStore.ts', () => ({
  // Pointer re-check after a cache write: unchanged, like the unversioned reads below.
  readPublishedGeneration: async () => null,
  readPublishedPluginState: async (_context: unknown, store: { get: (key: string) => unknown }, key: string) => ({ value: await store.get(key), revision: null }),
}))

afterEach(() => {
  database.query.mockReset()
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

const scopedFile = { file_name: 'a.js', file_hash: 'shared', download_url: 'https://example.com/read?key=42' }

it('skips cache and replica reads when no files survive normalization', async () => {
  const open = vi.fn()
  vi.stubGlobal('caches', { open })
  const app = new Hono()
  app.get('/', async c => c.json(await getManifestDownloadSize(c, 'com.example.app', '1.0', 42, [null, { file_hash: '' }])))

  const response = await app.request('/')
  expect(await response.json()).toEqual({ totalSize: 0, knownFiles: 0, unknownFiles: 0, files: [] })
  expect(open).not.toHaveBeenCalled()
  expect(database.query).not.toHaveBeenCalled()
})

it('preserves order, distinct names and unknown hashes on a scoped cache hit', async () => {
  const match = vi.fn(async () => new Response('{"__proto__":7,"constructor":9,"shared":3}'))
  vi.stubGlobal('caches', { open: async () => ({ match }) })
  const files = ['__proto__', 'toString', 'constructor', 'shared', 'shared', 'missing']
    .map((file_hash, index) => ({ ...scopedFile, file_hash, file_name: `${index}.js` }))
  const app = new Hono()
  app.get('/', async c => c.json(await getManifestDownloadSize(c, 'com.example.app', undefined, 99, [files[0], ...files])))

  const response = await app.request('/')
  expect(await response.json()).toEqual({
    totalSize: 22,
    knownFiles: 4,
    unknownFiles: 2,
    files: [
      { ...files[0], size: 7 },
      { ...files[1], error: 'size_unknown' },
      { ...files[2], size: 9 },
      { ...files[3], size: 3 },
      { ...files[4], size: 3 },
      { ...files[5], error: 'size_unknown' },
    ],
  })
  expect(match).toHaveBeenCalledOnce()
  expect(database.query).not.toHaveBeenCalled()
})

it.each([undefined, '{', '[]', '{"shared":3,"other":0}', '{"shared":3,"other":"5"}'])('uses replica rows for a missing or invalid map (%s)', async (body) => {
  vi.stubEnv('CAPGO_PREVENT_BACKGROUND_FUNCTIONS', 'true')
  const put = vi.fn()
  vi.stubGlobal('caches', { open: async () => ({ match: async () => body && new Response(body), put }) })
  database.query.mockResolvedValue({ rows: [{ version_id: 42, file_hash: 'shared', file_size: '11' }] })
  const app = new Hono()
  app.get('/', async c => c.json(await getManifestDownloadSize(c, 'com.example.app', undefined, undefined, [scopedFile])))

  const response = await app.request('/')
  expect(await response.json()).toMatchObject({ totalSize: 11, knownFiles: 1 })
  expect(database.query).toHaveBeenCalledOnce()
  expect(put).toHaveBeenCalledOnce()
})

it('propagates replica errors when a previously warm map disappears', async () => {
  const match = vi.fn().mockResolvedValueOnce(new Response('{"shared":3}')).mockResolvedValueOnce(undefined)
  vi.stubGlobal('caches', { open: async () => ({ match }) })
  const failure = new Error('replica unavailable')
  database.query.mockRejectedValue(failure)
  const app = new Hono()
  app.get('/', async c => c.json(await getManifestDownloadSize(c, 'com.example.app', undefined, undefined, [scopedFile])))
  const onError = vi.fn(() => new Response(null, { status: 500 }))
  app.onError(onError)

  const warm = await app.request('/')
  expect(await warm.json()).toMatchObject({ totalSize: 3 })
  expect((await app.request('/')).status).toBe(500)
  expect(onError).toHaveBeenCalledWith(failure, expect.anything())
  expect(database.query).toHaveBeenCalledOnce()
})

it('keeps the scoped size and merges fallback rows for unscoped files', async () => {
  vi.stubGlobal('caches', { open: async () => ({ match: async () => new Response('{"shared":3,"cached":5}') }) })
  database.query.mockResolvedValue({ rows: [{ version_id: 99, file_hash: 'shared', file_size: '11' }] })
  const app = new Hono()
  app.get('/', async c => c.json(await getManifestDownloadSize(c, 'com.example.app', undefined, 99, [
    scopedFile, { file_hash: 'shared' }, { file_hash: 'cached' },
  ])))

  const response = await app.request('/')
  expect(await response.json()).toMatchObject({
    totalSize: 19,
    files: [{ size: 3 }, { size: 11 }, { size: 5 }],
  })
  expect(database.query).toHaveBeenCalledOnce()
})

it('keeps KV canary size maps separate from the unchanged DB/control cache', async () => {
  vi.stubEnv('CAPGO_PREVENT_BACKGROUND_FUNCTIONS', 'true')
  vi.stubEnv('PLUGIN_STATE_KV', '1%')
  const appId = 'com.example.manifestcanary'
  const devices = Array.from({ length: 10_000 }, (_, i) => `device-${i}`)
  const canary = devices.find(device => pluginStateBucket(appId, device) < 100)
  const control = devices.find(device => pluginStateBucket(appId, device) >= 100)
  if (!canary || !control)
    throw new Error('Expected distinct canary and control fixture devices')
  const entries = new Map<string, Response>()
  vi.stubGlobal('caches', { open: async () => ({
    match: async (request: Request) => entries.get(request.url)?.clone(),
    put: async (request: Request, response: Response) => { entries.set(request.url, response.clone()) },
  }) })
  database.query.mockResolvedValue({ rows: [{ file_hash: 'hash', version_id: 42, file_size: 100 }] })
  const appKey = await pluginStateAppKey(appId)
  const appDoc = {
    f: 1, app_id: appId, exists: true, built_at: Date.now(),
    owner: { owner_org: '00000000-0000-4000-8000-000000000001', block_provider_infra_requests: false },
    plan: { has_credits: false, customer_id: null, stripe: null }, channels: [], overrides: {},
  }
  const get = vi.fn(async (key: string) => {
    if (key === appKey)
      return appDoc
    if (key === pluginStateManifestKey(42))
      return { f: 1, built_at: Date.now(), app_id: appId, version_id: 42, deleted: false, entries: [], sizes: [['hash', '200']] }
    throw new Error('unexpected state read')
  })
  const app = new Hono()
  app.get('/', async c => c.json(await getManifestDownloadSize(c, appId, undefined, 42, Array.from({ length: Number(c.req.query('versions') ?? 1) }, (_, i) => (
    { file_name: `file-${i}.js`, file_hash: i === 0 ? 'hash' : `hash-${i}`, download_url: `https://example.com/files/read?key=${42 + i}` }
  )), c.req.query('device'))))
  const env = { PLUGIN_STATE: { get } }
  const db = await app.request(`/?device=${control}`, undefined, env)
  expect(await db.json()).toMatchObject({ totalSize: 100 })
  expect(get).not.toHaveBeenCalled()
  expect(database.query).toHaveBeenCalledOnce()
  const dbEntry = entries.get(`http://localhost/.manifest-sizes-v1?app_id=${appId}&version_id=42`)
  expect(dbEntry?.headers.get('Cache-Control')).toBe('public, s-maxage=86400')
  expect(dbEntry?.headers.get('Cache-Tag')).toBeNull()

  const kv = await app.request(`/?device=${canary}`, undefined, env)
  expect(await kv.json()).toMatchObject({ totalSize: 200 })
  expect(kv.headers.get('X-Plugin-State')).toBe('kv')
  expect(get).toHaveBeenCalledTimes(2)
  expect(database.query).toHaveBeenCalledOnce()
  const kvEntry = entries.get(`http://localhost/.plugin-state-manifest-sizes-v1?app_id=${appId}&version_id=42`)
  expect(kvEntry?.headers.get('Cache-Control')).toBe('public, s-maxage=30')
  expect(kvEntry?.headers.get('Cache-Tag')).toBe(`capgo-plugin-state-${appId}`)

  const warmControl = await app.request(`/?device=${control}`, undefined, env)
  expect(await warmControl.json()).toMatchObject({ totalSize: 100 })
  const warmCanary = await app.request(`/?device=${canary}`, undefined, env)
  expect(await warmCanary.json()).toMatchObject({ totalSize: 200 })
  expect(database.query).toHaveBeenCalledOnce()
  expect(get).toHaveBeenCalledTimes(2)

  // A public request spanning many version ids uses one batched replica query
  // before reading any per-version KV documents, without truncating its files.
  const large = await app.request(`/?device=${canary}&versions=${MAX_MANIFEST_SIZE_VERSIONS}`, undefined, env)
  expect(large.headers.get('X-Plugin-State')).toBe('fallback')
  expect(await large.json()).toMatchObject({ totalSize: 100, knownFiles: 1, unknownFiles: MAX_MANIFEST_SIZE_VERSIONS - 1, files: expect.any(Array) })
  expect(database.query).toHaveBeenCalledTimes(2)
  expect(get).toHaveBeenCalledTimes(2)

  // Past the version cap the request is refused before any read: each version
  // id would load that bundle's whole manifest from the replica.
  const tooMany = await app.request(`/?device=${canary}&versions=${MAX_MANIFEST_SIZE_VERSIONS + 1}`, undefined, env)
  expect(tooMany.status).toBe(400)
  expect(database.query).toHaveBeenCalledTimes(2)
  expect(get).toHaveBeenCalledTimes(2)
})
