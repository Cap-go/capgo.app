import { Hono } from 'hono'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { CacheHelper } from '../backend/functions/_backend/plugin_runtime/utils/cache.ts'

const mocks = vi.hoisted(() => ({
  query: vi.fn(),
}))

vi.mock('../backend/functions/_backend/plugin_runtime/queries.generated.ts', async (importOriginal) => {
  const original = await importOriginal<typeof import('../backend/functions/_backend/plugin_runtime/queries.generated.ts')>()
  return {
    ...original,
    getVersionManifestRows: {
      ...original.getVersionManifestRows,
      run: mocks.query,
    },
  }
})

const { requestManifestEntriesPostgres } = await import('../backend/functions/_backend/plugin_runtime/utils/pg.ts')

const rows = [
  {
    file_name: 'index.html',
    file_hash: 'aaa',
    s3_path: 'orgs/org/apps/com.example.app/delta/index.html',
  },
]

function stubCache(entries: Map<string, Response>) {
  vi.stubGlobal('caches', {
    open: async () => ({
      match: async (request: Request) => entries.get(request.url)?.clone(),
      put: async (request: Request, response: Response) => {
        entries.set(request.url, response.clone())
      },
    }),
  })
}

async function gzipJson(payload: unknown) {
  const encoded = new TextEncoder().encode(JSON.stringify(payload))
  const stream = new Blob([encoded]).stream().pipeThrough(new CompressionStream('gzip'))
  return new Uint8Array(await new Response(stream).arrayBuffer())
}

function makeApp() {
  const app = new Hono()
  app.get('/', async (c) => {
    const result = await requestManifestEntriesPostgres(c, 4242, {} as any, 'com.example.app')
    return c.json(result)
  })
  return app
}

afterEach(() => {
  vi.clearAllMocks()
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

describe('manifest rows gzip cache', () => {
  it('roundtrips gzip v2 entries without reading the replica again', async () => {
    vi.stubEnv('CAPGO_PREVENT_BACKGROUND_FUNCTIONS', 'true')
    const entries = new Map<string, Response>()
    stubCache(entries)
    mocks.query.mockResolvedValueOnce([
      { ...rows[0], expected: 1 },
    ])

    const app = makeApp()
    const first = await app.request('http://plugin.eu.capgo.app/')
    expect(first.status).toBe(200)
    expect(await first.json()).toEqual(rows)
    expect(mocks.query).toHaveBeenCalledOnce()

    const cached = entries.get('http://plugin.eu.capgo.app/.manifest-rows-v2?version_id=4242')
    expect(cached).toBeDefined()
    const bytes = new Uint8Array(await cached!.clone().arrayBuffer())
    expect(bytes[0]).toBe(0x1F)
    expect(bytes[1]).toBe(0x8B)
    expect(entries.has('http://plugin.eu.capgo.app/.manifest-rows-v1?version_id=4242')).toBe(false)

    const warm = await app.request('http://plugin.eu.capgo.app/')
    expect(warm.status).toBe(200)
    expect(await warm.json()).toEqual(rows)
    expect(mocks.query).toHaveBeenCalledOnce()
  })

  it('falls back to uncompressed v1 JSON when v2 is missing', async () => {
    vi.stubEnv('CAPGO_PREVENT_BACKGROUND_FUNCTIONS', 'true')
    const entries = new Map<string, Response>()
    stubCache(entries)
    entries.set(
      'http://plugin.eu.capgo.app/.manifest-rows-v1?version_id=4242',
      new Response(JSON.stringify(rows), { headers: { 'Content-Type': 'application/json' } }),
    )

    const app = makeApp()
    const res = await app.request('http://plugin.eu.capgo.app/')
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual(rows)
    expect(mocks.query).not.toHaveBeenCalled()
  })

  it('fails open to the replica when v2 gzip is corrupt', async () => {
    vi.stubEnv('CAPGO_PREVENT_BACKGROUND_FUNCTIONS', 'true')
    const entries = new Map<string, Response>()
    stubCache(entries)
    entries.set(
      'http://plugin.eu.capgo.app/.manifest-rows-v2?version_id=4242',
      new Response(new Uint8Array([0x1F, 0x8B, 0x00, 0x01, 0x02]), { headers: { 'Content-Type': 'application/gzip' } }),
    )
    entries.set(
      'http://plugin.eu.capgo.app/.manifest-rows-v1?version_id=4242',
      new Response(JSON.stringify(rows), { headers: { 'Content-Type': 'application/json' } }),
    )
    mocks.query.mockResolvedValueOnce([
      { ...rows[0], expected: 1 },
    ])

    const app = makeApp()
    const res = await app.request('http://plugin.eu.capgo.app/')
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual(rows)
    expect(mocks.query).toHaveBeenCalledOnce()
  })

  it('leaves other CacheHelper JSON caches uncompressed', async () => {
    const entries = new Map<string, Response>()
    stubCache(entries)
    const helper = new CacheHelper({
      req: { url: 'https://plugin.eu.capgo.app/updates' },
      get: (key: string) => key === 'requestId' ? 'req-other-cache' : undefined,
    } as any)
    const key = helper.buildRequest('/.app-status-v3', { app_id: 'com.example.app' })
    await helper.putJson(key, { status: 'cloud' }, 60)
    const stored = entries.get(key.url)
    expect(stored?.headers.get('Content-Type')).toBe('application/json')
    expect(await stored!.clone().json()).toEqual({ status: 'cloud' })
    await expect(helper.matchJson(key)).resolves.toEqual({ status: 'cloud' })

    const gzipKey = helper.buildRequest('/.manifest-rows-v2', { version_id: '1' })
    await helper.putGzipJson(gzipKey, rows, 60)
    const gzipStored = entries.get(gzipKey.url)
    const gzipBytes = new Uint8Array(await gzipStored!.clone().arrayBuffer())
    expect(gzipBytes[0]).toBe(0x1F)
    await expect(helper.matchGzipJson(gzipKey)).resolves.toEqual({ kind: 'hit', value: rows })
    await expect(helper.matchJson(gzipKey)).resolves.toBeNull()
  })

  it('roundtrips gzip helper payloads', async () => {
    const packed = await gzipJson(rows)
    const stream = new Blob([packed]).stream().pipeThrough(new DecompressionStream('gzip'))
    expect(JSON.parse(await new Response(stream).text())).toEqual(rows)
  })
})
