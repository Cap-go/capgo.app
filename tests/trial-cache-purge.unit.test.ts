import { afterEach, expect, it, vi } from 'vitest'
import { purgePlanCacheForApps } from '../supabase/functions/_backend/utils/cloudflare_cache_purge.ts'
import { resetPurgeZoneCache } from '../supabase/functions/_backend/utils/cloudflare_purge_zones.ts'

vi.mock('hono/adapter', () => ({ getRuntimeKey: () => 'workerd', env: (c: any) => c.env }))
vi.mock('../supabase/functions/_backend/utils/logging.ts', () => ({ cloudlog: vi.fn(), cloudlogErr: vi.fn(), serializeError: String }))
const purge = (env: Record<string, unknown>) => purgePlanCacheForApps({ env, get: () => 'test' } as any, ['com.example.app'], new AbortController().signal)

afterEach(() => {
  vi.unstubAllGlobals()
  resetPurgeZoneCache()
})

it('discovers plugin zones with the analytics token and requires purge acknowledgement', async () => {
  const fetch = vi.fn().mockResolvedValueOnce(Response.json({ result: [{ id: 'zone', name: 'capgo.app' }] }))
    .mockResolvedValueOnce(Response.json({ success: true }))
    .mockResolvedValueOnce(Response.json({ success: false }))
  vi.stubGlobal('fetch', fetch)
  const env = { CF_ANALYTICS_TOKEN: 'fixture' }
  expect(await purge(env)).toBe(true)
  expect(fetch.mock.calls[1][0]).toContain('/zones/zone/purge_cache')
  expect(fetch.mock.calls[1][1].headers.Authorization).toBe('Bearer fixture')
  expect(await purge(env)).toBe(false)
})

it('distinguishes a worker without a cache from a missing token or inaccessible zones', async () => {
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json({ result: [] })))
  expect(await purge({})).toBe('disabled')
  expect(await purge({ CF_CACHE_PURGE_ZONE_IDS: 'zone' })).toBe(false)
  expect(await purge({ HYPERDRIVE_CAPGO_DIRECT_EU: {} })).toBe(false)
  expect(await purge({ CF_CACHE_PURGE_TOKEN: 'fixture' })).toBe(false)
})
