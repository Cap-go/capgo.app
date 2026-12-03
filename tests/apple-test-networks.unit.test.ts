import { afterEach, describe, expect, it, vi } from 'vitest'
import { APPLE_TEST_NETWORKS_KV_KEY, APPLE_TEST_NETWORKS_KV_TTL_SECONDS, appleTestNetworkKeys, parseStoredAppleTestNetworks, resetAppleTestNetworkKeys } from '../supabase/functions/_backend/plugin_runtime/utils/appleTestNetworks.ts'
import { APPLE_TEST_NETWORKS } from '../supabase/functions/_backend/plugin_runtime/utils/appleTestNetworks.generated.ts'
import { invalidIpInfo } from '../supabase/functions/_backend/plugin_runtime/utils/invalids_ip.ts'
import { APPLE_TEST_NETWORK_DAYS, MIN_APPS, refreshAppleTestNetworks } from '../supabase/functions/_backend/utils/appleTestNetworksRefresh.ts'

function kvStore(value: unknown) {
  return {
    get: vi.fn(async () => value),
    put: vi.fn(async () => undefined),
  }
}

function requestContext(store?: ReturnType<typeof kvStore>, cf: Record<string, unknown> = { asn: 714, asOrganization: 'Apple Inc.' }) {
  const raw = new Request('https://plugin.capgo.test/stats')
  Object.defineProperty(raw, 'cf', { value: cf })
  return {
    env: store ? { PLUGIN_STATE: store } : {},
    req: { url: raw.url, header: () => undefined, raw },
    get: () => undefined,
  } as any
}

afterEach(() => {
  resetAppleTestNetworkKeys()
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

describe('stored Apple test networks', () => {
  it.each([
    [{ generatedAt: '2026-12-03', networks: ['139.178.129', '2620:149:13c2'] }, ['139.178.129', '2620:149:13c2']],
    [{ networks: [] }, null],
    [{ networks: ['139.178.129.0/24'] }, null],
    [{ networks: ['139.178.129', 42] }, null],
    [{ networks: '139.178.129' }, null],
    [null, null],
  ])('parses %j', (value, expected) => {
    expect(parseStoredAppleTestNetworks(value)).toEqual(expected)
  })

  it('uses the list the cron stored, once per isolate window', async () => {
    const store = kvStore({ generatedAt: '2026-12-03', networks: ['17.11.151'] })

    // An office network the refreshed list now counts as App Review; the bundled one no longer does.
    await expect(invalidIpInfo('17.11.151.20', requestContext(store))).resolves.toEqual({ blocked: true, provider: 'apple' })
    await expect(invalidIpInfo('139.178.129.20', requestContext(store))).resolves.toEqual({ blocked: false, provider: null })
    expect(store.get).toHaveBeenCalledTimes(1)
    expect(store.get).toHaveBeenCalledWith(APPLE_TEST_NETWORKS_KV_KEY, expect.objectContaining({ type: 'json' }))
  })

  it.each([
    ['missing', kvStore(null)],
    ['unusable', kvStore({ networks: [] })],
    ['unreadable', { get: vi.fn(async () => { throw new Error('KV down') }), put: vi.fn() }],
  ])('falls back to the bundled list when the stored one is %s', async (_name, store) => {
    expect(await appleTestNetworkKeys(requestContext(store as ReturnType<typeof kvStore>))).toEqual(new Set(APPLE_TEST_NETWORKS))
    await expect(invalidIpInfo('139.178.129.20', requestContext(store as ReturnType<typeof kvStore>))).resolves.toEqual({ blocked: true, provider: 'apple' })
  })

  it('reads the stored list again after the isolate window', async () => {
    vi.useFakeTimers()
    const store = kvStore({ networks: ['17.11.151'] })
    await appleTestNetworkKeys(requestContext(store))
    vi.advanceTimersByTime(11 * 60 * 1000)
    await appleTestNetworkKeys(requestContext(store))
    expect(store.get).toHaveBeenCalledTimes(2)
  })
})

describe('daily Apple test networks refresh', () => {
  const now = new Date('2026-12-03T04:17:00Z')
  const row = (clientIP: string, app: string) => ({ dimensions: { clientIP, userAgent: `CapacitorUpdater/8.0.0 (${app}) ios/27.2` } })

  function graphql(rows: ReturnType<typeof row>[]) {
    return vi.fn(async (_url: string | URL | Request, _init?: RequestInit) => new Response(JSON.stringify({ data: { viewer: { zones: [{ httpRequestsAdaptiveGroups: rows }] } } })))
  }

  it('stores the networks of the last full days, never the app ids', async () => {
    const review = Array.from({ length: MIN_APPS }, (_, i) => row(`139.178.130.${i + 1}`, `com.review.app${i}`))
    const office = Array.from({ length: 50 }, (_, i) => row(`17.11.151.${i + 1}`, 'com.office.app'))
    const fetchMock = graphql([...review, ...office])
    const store = kvStore(null)

    await expect(refreshAppleTestNetworks({ CF_ANALYTICS_TOKEN: 'token', PLUGIN_STATE: store as any }, now, fetchMock as typeof fetch))
      .resolves.toEqual({ generatedAt: '2026-12-03', networks: ['139.178.130'] })

    expect(fetchMock).toHaveBeenCalledTimes(APPLE_TEST_NETWORK_DAYS * 4)
    const firstWindow = JSON.parse(String(fetchMock.mock.calls[0][1]?.body)).variables
    expect(firstWindow.from).toBe('2026-11-26T00:00:00.000Z')
    expect(JSON.parse(String(fetchMock.mock.calls.at(-1)![1]?.body)).variables.to).toBe('2026-12-03T00:00:00.000Z')
    expect(store.put).toHaveBeenCalledWith(APPLE_TEST_NETWORKS_KV_KEY, JSON.stringify({ generatedAt: '2026-12-03', networks: ['139.178.130'] }), { expirationTtl: APPLE_TEST_NETWORKS_KV_TTL_SECONDS })
    expect(JSON.stringify(store.put.mock.calls)).not.toMatch(/com\./)
  })

  it('keeps the stored list when no network qualifies', async () => {
    const store = kvStore(null)
    await expect(refreshAppleTestNetworks({ CF_ANALYTICS_TOKEN: 'token', PLUGIN_STATE: store as any }, now, graphql([row('17.11.151.1', 'com.office.app')]) as typeof fetch))
      .rejects.toThrow(/No Apple network/)
    expect(store.put).not.toHaveBeenCalled()
  })

  it('keeps the stored list when Cloudflare GraphQL fails', async () => {
    const store = kvStore(null)
    const failing = vi.fn(async () => new Response(JSON.stringify({ errors: [{ message: 'budget' }] }), { status: 200 }))
    await expect(refreshAppleTestNetworks({ CF_ANALYTICS_TOKEN: 'token', PLUGIN_STATE: store as any }, now, failing as typeof fetch)).rejects.toThrow(/GraphQL failed/)
    expect(store.put).not.toHaveBeenCalled()
  })

  it('needs the analytics token', async () => {
    await expect(refreshAppleTestNetworks({ PLUGIN_STATE: kvStore(null) as any }, now)).rejects.toThrow(/CF_ANALYTICS_TOKEN/)
  })
})
