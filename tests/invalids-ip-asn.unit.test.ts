import { afterEach, describe, expect, it, vi } from 'vitest'
import { invalidIpInfo } from '../supabase/functions/_backend/plugin_runtime/utils/invalids_ip.ts'

function requestContext(cf?: Record<string, unknown>) {
  const raw = new Request('https://plugin.capgo.test/stats')
  if (cf)
    Object.defineProperty(raw, 'cf', { value: cf })
  return {
    req: { url: raw.url, header: () => undefined, raw },
    get: () => undefined,
  } as any
}

function randomIp() {
  return `198.51.${Math.floor(Math.random() * 250) + 1}.${Math.floor(Math.random() * 250) + 1}`
}

function ipApiResponse(body: Record<string, unknown>, init?: ResponseInit) {
  return new Response(JSON.stringify(body), init)
}

const googleDatacenter = { status: 'success', isp: 'Google LLC', org: 'Google Cloud', as: 'AS15169 Google LLC', asname: 'GOOGLE', proxy: false, hosting: true }

describe('provider IP lookup', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('skips ip-api for a network Cloudflare knows is not Google or Apple', async () => {
    vi.stubGlobal('caches', undefined)
    const fetchMock = vi.fn()
    vi.stubGlobal('fetch', fetchMock)

    await expect(invalidIpInfo(randomIp(), requestContext({ asn: 3215, asOrganization: 'Orange' }))).resolves.toEqual({ blocked: false, provider: null })
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it.each([
    ['a provider ASN', { asn: 15169, asOrganization: 'Google LLC' }],
    ['a provider-named organization on another ASN', { asn: 64500, asOrganization: 'Google Cloud Partner' }],
    ['an unknown network', undefined],
  ])('looks %s up', async (_name, cf) => {
    vi.stubGlobal('caches', undefined)
    const fetchMock = vi.fn(async () => ipApiResponse(googleDatacenter))
    vi.stubGlobal('fetch', fetchMock)

    await expect(invalidIpInfo(randomIp(), requestContext(cf))).resolves.toEqual({ blocked: true, provider: 'google' })
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  // Measured 2026-12-03 on ip-api: VPN by Google exits (136.23.0.0/18, 162.120.128.0/17)
  // are proxy, not hosting. Apple offices are hosting, App Review (139.178.129.0/24) is not.
  const googleVpn = { status: 'success', isp: 'Google LLC', org: 'Google One Services', as: 'AS15169 Google LLC', asname: 'GOOGLE', proxy: true, hosting: false }
  const appleOffice = { status: 'success', isp: 'Apple Inc.', org: 'Apple Inc', as: 'AS714 Apple Inc.', asname: 'APPLE-ENGINEERING', proxy: false, hosting: true }
  const appleReview = { ...appleOffice, hosting: false }

  it.each([
    ['proxy without hosting', googleVpn],
    ['Google One even when labelled hosting', { ...googleVpn, hosting: true }],
  ])('lets VPN by Google through: %s', async (_name, body) => {
    vi.stubGlobal('caches', undefined)
    const fetchMock = vi.fn(async () => ipApiResponse(body))
    vi.stubGlobal('fetch', fetchMock)

    await expect(invalidIpInfo(`136.23.48.${Math.floor(Math.random() * 250) + 1}`, requestContext({ asn: 15169, asOrganization: 'Google LLC' }))).resolves.toEqual({ blocked: false, provider: null })
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it.each([
    ['Google Fiber, a home internet provider', { asn: 16591, asOrganization: 'Google Fiber Inc.' }],
    ['iCloud Private Relay', { asn: 36183, asOrganization: 'Akamai Technologies, Inc.' }],
  ])('never looks up %s', async (_name, cf) => {
    vi.stubGlobal('caches', undefined)
    const fetchMock = vi.fn(async () => ipApiResponse(googleDatacenter))
    vi.stubGlobal('fetch', fetchMock)

    await expect(invalidIpInfo(randomIp(), requestContext(cf))).resolves.toEqual({ blocked: false, provider: null })
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it.each([
    ['blocks an App Review network', '139.178.129.20', { blocked: true, provider: 'apple' }],
    ['lets the next /24 of the same Apple block through', '139.178.128.20', { blocked: false, provider: null }],
    ['lets an Apple office through', '17.11.151.20', { blocked: false, provider: null }],
  ])('Apple network: %s without ip-api', async (_name, ip, expected) => {
    vi.stubGlobal('caches', undefined)
    const fetchMock = vi.fn(async () => ipApiResponse(appleOffice))
    vi.stubGlobal('fetch', fetchMock)

    await expect(invalidIpInfo(ip, requestContext({ asn: 714, asOrganization: 'Apple Inc.' }))).resolves.toEqual(expected)
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it.each([
    ['App Review, which ip-api labels not hosting', '139.178.131.40', appleReview, { blocked: true, provider: 'apple' }],
    ['an Apple office, which ip-api labels hosting', '17.11.151.40', appleOffice, { blocked: false, provider: null }],
  ])('classifies a replay (no Cloudflare ASN) from %s by network', async (_name, ip, body, expected) => {
    vi.stubGlobal('caches', undefined)
    const fetchMock = vi.fn(async () => ipApiResponse(body))
    vi.stubGlobal('fetch', fetchMock)

    await expect(invalidIpInfo(ip, requestContext())).resolves.toEqual(expected)
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('retries a failed lookup after minutes, not a day', async () => {
    vi.useFakeTimers()
    try {
      vi.stubGlobal('caches', undefined)
      const ip = randomIp()
      const fetchMock = vi.fn(async () => ipApiResponse({ status: 'fail' }))
      vi.stubGlobal('fetch', fetchMock)

      await expect(invalidIpInfo(ip, requestContext())).resolves.toEqual({ blocked: false, provider: null })
      vi.advanceTimersByTime(6 * 60_000)
      fetchMock.mockImplementation(async () => ipApiResponse(googleDatacenter))
      await expect(invalidIpInfo(ip, requestContext())).resolves.toEqual({ blocked: true, provider: 'google' })
      expect(fetchMock).toHaveBeenCalledTimes(2)
    }
    finally {
      vi.useRealTimers()
    }
  })

  it('keeps the short TTL of a failed lookup read from the shared cache', async () => {
    vi.useFakeTimers()
    try {
      // Another isolate stored a failed lookup: this one only sees the shared cache.
      const stored = { blocked: false, provider: null, cachedUntil: Date.now() + 5 * 60_000 }
      const match = vi.fn(async () => new Response(JSON.stringify(stored)))
      vi.stubGlobal('caches', { open: async () => ({ match: () => match(), put: async () => {} }) })
      const fetchMock = vi.fn(async () => ipApiResponse(googleDatacenter))
      vi.stubGlobal('fetch', fetchMock)
      const ip = randomIp()

      await expect(invalidIpInfo(ip, requestContext())).resolves.toEqual({ blocked: false, provider: null })
      expect(fetchMock).not.toHaveBeenCalled()

      vi.advanceTimersByTime(6 * 60_000)
      match.mockImplementation(async () => new Response(null, { status: 404 }))
      await expect(invalidIpInfo(ip, requestContext())).resolves.toEqual({ blocked: true, provider: 'google' })
      expect(fetchMock).toHaveBeenCalledTimes(1)
    }
    finally {
      vi.useRealTimers()
    }
  })

  // Last: the backoff it starts outlives the test inside this module.
  it('stops calling ip-api until its rate limit window resets', async () => {
    vi.useFakeTimers()
    try {
      vi.stubGlobal('caches', undefined)
      const fetchMock = vi.fn(async () => ipApiResponse({}, { status: 429, headers: { 'X-Rl': '0', 'X-Ttl': '30' } }))
      vi.stubGlobal('fetch', fetchMock)

      await expect(invalidIpInfo(randomIp(), requestContext())).resolves.toEqual({ blocked: false, provider: null })
      await expect(invalidIpInfo(randomIp(), requestContext())).resolves.toEqual({ blocked: false, provider: null })
      expect(fetchMock).toHaveBeenCalledTimes(1)

      vi.advanceTimersByTime(31_000)
      fetchMock.mockImplementation(async () => ipApiResponse(googleDatacenter))
      await expect(invalidIpInfo(randomIp(), requestContext())).resolves.toEqual({ blocked: true, provider: 'google' })
      expect(fetchMock).toHaveBeenCalledTimes(2)
    }
    finally {
      vi.useRealTimers()
    }
  })
})
