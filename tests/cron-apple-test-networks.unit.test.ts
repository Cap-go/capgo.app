import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../supabase/functions/_backend/utils/hono.ts', async importOriginal => ({
  ...await importOriginal<typeof import('../supabase/functions/_backend/utils/hono.ts')>(),
  middlewareAPISecret: async (_c: unknown, next: () => Promise<void>) => next(),
}))

const { app } = await import('../supabase/functions/_backend/triggers/cron_apple_test_networks.ts')
const { APPLE_TEST_NETWORKS_KV_KEY } = await import('../supabase/functions/_backend/plugin_runtime/utils/appleTestNetworks.ts')
const { MIN_APPS } = await import('../supabase/functions/_backend/utils/appleTestNetworksRefresh.ts')

const ZONE = '7fe39404d772c5a0b4444f5a0475a586'
const rows = Array.from({ length: MIN_APPS }, (_, i) => ({ dimensions: { clientIP: `139.178.130.${i + 1}`, userAgent: `CapacitorUpdater/8.0.0 (com.review.app${i}) ios/27.2` } }))

function post(store?: { put: ReturnType<typeof vi.fn> }) {
  return app.request('/', { method: 'POST', body: '{}', headers: { 'Content-Type': 'application/json' } }, store ? { PLUGIN_STATE: store } : {})
}

describe('cron_apple_test_networks', () => {
  let fetchMock: ReturnType<typeof vi.fn>

  beforeEach(() => {
    vi.stubEnv('FILES_BANDWIDTH_ZONE_TAGS', ZONE)
    vi.stubEnv('CF_ZONE_ANALYTICS_TOKEN', 'zone-token')
    vi.stubEnv('CF_ANALYTICS_TOKEN', 'engine-token')
    fetchMock = vi.fn(async () => Response.json({ data: { viewer: { zones: [{ httpRequestsAdaptiveGroups: rows }] } } }))
    vi.stubGlobal('fetch', fetchMock)
  })

  afterEach(() => {
    vi.unstubAllEnvs()
    vi.unstubAllGlobals()
  })

  it('stores the networks with the zone analytics token', async () => {
    const store = { put: vi.fn(async () => undefined) }
    const response = await post(store)

    expect(response.status).toBe(200)
    expect(await response.json()).toMatchObject({ status: 'ok', networks: 1 })
    expect(store.put).toHaveBeenCalledWith(APPLE_TEST_NETWORKS_KV_KEY, expect.stringContaining('"139.178.130"'), expect.anything())
    expect(fetchMock.mock.calls.every(([, init]) => (init as RequestInit).headers && JSON.stringify((init as RequestInit).headers).includes('Bearer zone-token'))).toBe(true)
  })

  it('does nothing where the capgo.app zone analytics are not configured', async () => {
    vi.stubEnv('FILES_BANDWIDTH_ZONE_TAGS', '')
    const store = { put: vi.fn() }

    expect((await post(store)).status).toBe(200)
    expect(fetchMock).not.toHaveBeenCalled()
    expect(store.put).not.toHaveBeenCalled()
  })

  it('fails the message, keeping the stored list, when the refresh fails', async () => {
    fetchMock.mockImplementation(async () => Response.json({ errors: [{ message: 'budget' }] }))
    const store = { put: vi.fn() }

    expect((await post(store)).status).toBeGreaterThanOrEqual(400)
    expect(store.put).not.toHaveBeenCalled()
  })
})
