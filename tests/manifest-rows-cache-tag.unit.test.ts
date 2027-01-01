import { Hono } from 'hono'
import { afterEach, describe, expect, it, vi } from 'vitest'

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

async function gzipJson(payload: unknown) {
  const encoded = new TextEncoder().encode(JSON.stringify(payload))
  const stream = new Blob([encoded]).stream().pipeThrough(new CompressionStream('gzip'))
  return new Uint8Array(await new Response(stream).arrayBuffer())
}

afterEach(() => {
  vi.clearAllMocks()
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

describe('manifest rows cache isolation', () => {
  it('caches non-empty immutable manifest rows without app-wide Cache-Tag', async () => {
    vi.stubEnv('CAPGO_PREVENT_BACKGROUND_FUNCTIONS', 'true')
    const entries = new Map<string, Response>()
    vi.stubGlobal('caches', {
      open: async () => ({
        match: async (request: Request) => entries.get(request.url)?.clone(),
        put: async (request: Request, response: Response) => {
          entries.set(request.url, response.clone())
        },
      }),
    })
    mocks.query.mockResolvedValueOnce([
      {
        file_name: 'index.html',
        file_hash: 'aaa',
        s3_path: 'orgs/org/apps/com.example.app/delta/index.html',
        expected: 1,
      },
    ])

    const app = new Hono()
    app.get('/', async (c) => {
      const rows = await requestManifestEntriesPostgres(c, 4242, {} as any, 'com.example.app')
      return c.json(rows)
    })

    const res = await app.request('http://plugin.eu.capgo.app/', undefined, {
      UPDATES_EDGE_CACHE: 'on',
      CF_CACHE_PURGE_TOKEN: 'test-token',
    })
    expect(res.status).toBe(200)
    expect(await res.json()).toEqual([
      {
        file_name: 'index.html',
        file_hash: 'aaa',
        s3_path: 'orgs/org/apps/com.example.app/delta/index.html',
      },
    ])

    const cached = entries.get('http://plugin.eu.capgo.app/.manifest-rows-v2?version_id=4242')
    expect(cached).toBeDefined()
    expect(cached?.headers.get('Cache-Control')).toBe('public, s-maxage=86400')
    expect(cached?.headers.get('Cache-Tag')).toBeNull()
    expect(cached?.headers.get('Content-Type')).toBe('application/gzip')
    const cachedBytes = new Uint8Array(await cached!.clone().arrayBuffer())
    expect(cachedBytes[0]).toBe(0x1F)
    expect(cachedBytes[1]).toBe(0x8B)

    const warm = await app.request('http://plugin.eu.capgo.app/', undefined, {
      UPDATES_EDGE_CACHE: 'on',
      CF_CACHE_PURGE_TOKEN: 'test-token',
    })
    expect(warm.status).toBe(200)
    expect(await warm.json()).toEqual([
      {
        file_name: 'index.html',
        file_hash: 'aaa',
        s3_path: 'orgs/org/apps/com.example.app/delta/index.html',
      },
    ])
    expect(mocks.query).toHaveBeenCalledOnce()
  })

  it('serves a hit whose body takes longer than the lookup bound without a second replica read', async () => {
    const rows = [{ file_name: 'index.html', file_hash: 'aaa', s3_path: 'orgs/org/apps/com.example.app/delta/index.html' }]
    const gzipped = await gzipJson(rows)
    vi.stubGlobal('caches', {
      open: async () => ({
        match: async () => new Response(new ReadableStream({
          start(controller) {
            setTimeout(() => {
              controller.enqueue(gzipped)
              controller.close()
            }, 40)
          },
        })),
        put: vi.fn(),
      }),
    })
    const app = new Hono()
    app.get('/', async c => c.json(await requestManifestEntriesPostgres(c, 4242, {} as any, 'com.example.app')))

    const res = await app.request('http://plugin.eu.capgo.app/')
    expect(await res.json()).toEqual(rows)
    expect(mocks.query).not.toHaveBeenCalled()
  })
})
