import { afterEach, describe, expect, it, vi } from 'vitest'
import { invalidIpInfo } from '../supabase/functions/_backend/plugin_runtime/utils/invalids_ip.ts'

function requestContext(cf?: Record<string, unknown>) {
  const raw = new Request('https://plugin.capgo.test/updates')
  if (cf)
    Object.defineProperty(raw, 'cf', { value: cf })
  return {
    req: { url: raw.url, header: () => undefined, raw },
    get: () => undefined,
  } as any
}

describe('provider reviewer IP classifier', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('never calls external APIs (zero fetch calls)', async () => {
    const fetchMock = vi.fn()
    vi.stubGlobal('fetch', fetchMock)

    await invalidIpInfo('139.178.129.20', requestContext({ asn: 714 }), { platform: 'ios' })
    await invalidIpInfo('66.249.84.10', requestContext({ asn: 15169 }), { platform: 'android' })
    await invalidIpInfo('136.23.48.10', requestContext({ asn: 15169 }), { platform: 'android' })
    await invalidIpInfo('198.51.100.10', requestContext({ asn: 3215 }), { platform: 'ios' })
    await invalidIpInfo('198.51.100.10', requestContext(), { platform: 'android' })
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it.each([
    ['US App Review network', '139.178.129.20', 714],
    ['Ireland (Cork) international App Review', '17.64.126.20', 714],
    ['APAC Apple network', '2403:300:13c2::1', 714],
    ['any unseen Apple IP on AS714', '17.11.151.20', 714],
    ['AS6185', '17.57.144.20', 6185],
  ])('blocks Apple iOS traffic: %s', async (_name, ip, asn) => {
    await expect(invalidIpInfo(ip, requestContext({ asn }), { platform: 'ios' })).resolves.toEqual({ blocked: true, provider: 'apple' })
    // Apple App Review never reviews Android or Electron builds.
    await expect(invalidIpInfo(ip, requestContext({ asn }), { platform: 'android' })).resolves.toEqual({ blocked: false, provider: null })
    await expect(invalidIpInfo(ip, requestContext({ asn }), { platform: 'electron' })).resolves.toEqual({ blocked: false, provider: null })
  })

  it.each([
    ['Google Play Review / fetcher US', '66.249.84.10'],
    ['Google Play Review 192.178', '192.178.11.10'],
    ['Google Play Review 74.125', '74.125.213.10'],
    ['Firebase Test Lab US', '108.177.24.10'],
    ['Firebase Test Lab Germany', '108.177.29.10'],
    ['Firebase Test Lab IPv6', '2001:4860:101d::1'],
  ])('blocks Google Play Android traffic: %s', async (_name, ip) => {
    await expect(invalidIpInfo(ip, requestContext({ asn: 15169 }), { platform: 'android' })).resolves.toEqual({ blocked: true, provider: 'google' })
    // Google Play never reviews iOS or Electron builds.
    await expect(invalidIpInfo(ip, requestContext({ asn: 15169 }), { platform: 'ios' })).resolves.toEqual({ blocked: false, provider: null })
    await expect(invalidIpInfo(ip, requestContext({ asn: 15169 }), { platform: 'electron' })).resolves.toEqual({ blocked: false, provider: null })
  })

  it.each([
    ['VPN by Google 136.22.12/22', '136.22.12.5', 15169, 'android'],
    ['VPN by Google 136.22.16/20', '136.22.24.10', 15169, 'android'],
    ['VPN by Google 136.23/18', '136.23.48.10', 15169, 'android'],
    ['VPN by Google 162.120.128/17', '162.120.198.10', 15169, 'android'],
    ['VPN by Google IPv6', '2606:40::1234', 15169, 'android'],
    ['VPN by Google IPv4-mapped IPv6', '::ffff:136.23.48.10', 15169, 'android'],
    ['Google Fi VPN 192.104.160/23', '192.104.160.10', 15169, 'android'],
    ['Google Fi VPN 209.107.176/20', '209.107.176.10', 15169, 'android'],
    ['Google Fi VPN 216.252.220/22', '216.252.222.10', 15169, 'android'],
    ['Google Fi VPN IPv6', '2605:ef80:4000::1', 15169, 'android'],
    ['Google Fi VPN IPv4-mapped IPv6', '::ffff:216.252.222.10', 15169, 'android'],
    ['GCP customer VM / proxy routed on AS15169', '35.214.164.10', 15169, 'android'],
    ['GCP customer ASN (AS396982) corporate proxy', '199.19.248.10', 396982, 'android'],
    ['GCP customer ASN (AS396982) VM', '34.73.34.10', 396982, 'android'],
    ['GCP customer ASN (AS19527)', '35.212.178.10', 19527, 'android'],
    ['Google Fiber (home ISP)', '136.56.10.10', 16591, 'android'],
    ['Google WiFi', '136.22.142.10', 36492, 'android'],
    ['iCloud Private Relay (Akamai)', '104.28.50.10', 36183, 'ios'],
    ['normal carrier / residential ISP', '198.51.100.10', 3215, 'ios'],
  ])('lets real users and phone proxies through: %s', async (_name, ip, asn, platform) => {
    await expect(invalidIpInfo(ip, requestContext({ asn }), { platform })).resolves.toEqual({ blocked: false, provider: null })
  })

  it.each([
    ['Apple US App Review', '139.178.131.40', 'ios', { blocked: true, provider: 'apple' }],
    ['Apple Ireland App Review', '17.64.126.40', 'ios', { blocked: true, provider: 'apple' }],
    ['Apple IP on Android', '139.178.131.40', 'android', { blocked: false, provider: null }],
    ['Google Play Review', '66.249.84.10', 'android', { blocked: true, provider: 'google' }],
    ['Google Firebase Test Lab IPv6', '2001:4860:101d::1', 'android', { blocked: true, provider: 'google' }],
    ['Google Play Review IP on iOS', '66.249.84.10', 'ios', { blocked: false, provider: null }],
    ['VPN by Google', '136.23.48.10', 'android', { blocked: false, provider: null }],
    ['Google Fi VPN', '216.252.222.10', 'android', { blocked: false, provider: null }],
    ['GCP customer VM', '35.214.164.10', 'android', { blocked: false, provider: null }],
    ['residential IP', '198.51.100.10', 'android', { blocked: false, provider: null }],
  ])('classifies without Cloudflare ASN (fallback): %s', async (_name, ip, platform, expected) => {
    await expect(invalidIpInfo(ip, requestContext(), { platform })).resolves.toEqual(expected)
  })

  it.each([
    '10.0.0.1',
    '127.0.0.1',
    '172.16.0.1',
    '192.168.1.1',
    '::1',
    '[::1]',
    '::ffff:10.0.0.1',
    'fc00::1',
    'fe80::1',
    'febf::1',
    'localhost',
    '',
  ])('never blocks private or empty IP %s', async (ip) => {
    await expect(invalidIpInfo(ip, requestContext({ asn: 714 }), { platform: 'ios' })).resolves.toEqual({ blocked: false, provider: null })
  })
})
