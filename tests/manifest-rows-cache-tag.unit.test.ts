import { Hono } from 'hono'
import { afterEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  query: vi.fn(),
}))

vi.mock('../supabase/functions/_backend/plugin_runtime/queries.generated.ts', async (importOriginal) => {
  const original = await importOriginal<typeof import('../supabase/functions/_backend/plugin_runtime/queries.generated.ts')>()
  return {
    ...original,
    getVersionManifestRows: {
      ...original.getVersionManifestRows,
      run: mocks.query,
    },
  }
})

const { requestManifestEntriesPostgres } = await import('../supabase/functions/_backend/plugin_runtime/utils/pg.ts')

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

    const cached = entries.get('http://plugin.eu.capgo.app/.manifest-rows-v1?version_id=4242')
    expect(cached).toBeDefined()
    expect(cached?.headers.get('Cache-Control')).toBe('public, s-maxage=86400')
    expect(cached?.headers.get('Cache-Tag')).toBeNull()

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
})
