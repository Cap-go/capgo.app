import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { renderGenerated } from '../scripts/generate-apple-test-networks.ts'
import { APPLE_TEST_NETWORKS } from '../supabase/functions/_backend/plugin_runtime/utils/appleTestNetworks.generated.ts'
import { networkKey } from '../supabase/functions/_backend/plugin_runtime/utils/networkKey.ts'
import { PROVIDER_INFRA_ASNS } from '../supabase/functions/_backend/plugin_runtime/utils/providerAsns.ts'
import { appIdFromUserAgent, MIN_APPS, testNetworks } from '../supabase/functions/_backend/utils/appleTestNetworksRefresh.ts'

describe('networkKey', () => {
  it.each([
    ['139.178.129.20', '139.178.129'],
    [' 17.185.64.1 ', '17.185.64'],
    ['2620:149:13c2::1', '2620:149:13c2'],
    ['2620:0149:13C2:0:0:0:0:1', '2620:149:13c2'],
    ['2403:300::', '2403:300:0'],
    ['::ffff:17.185.64.1', '0:0:0'],
    ['::1', '0:0:0'],
  ])('%s is in %s', (ip, key) => {
    expect(networkKey(ip)).toBe(key)
  })

  it.each(['', 'unknown', '256.1.1.1', '1.2.3', '1:2:3', '1::2::3', 'g::1', '1:2:3:4:5:6:7:8:9'])('rejects %j', (ip) => {
    expect(networkKey(ip)).toBeNull()
  })
})

describe('Apple test networks', () => {
  it('reads the app id of a plugin User-Agent only', () => {
    expect(appIdFromUserAgent('CapacitorUpdater/8.51.16 (com.example.app) ios/27.2')).toBe('com.example.app')
    expect(appIdFromUserAgent('Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X)')).toBeNull()
  })

  it('keeps the networks that served MIN_APPS distinct apps on one day', () => {
    const row = (clientIP: string, app: string) => ({ clientIP, userAgent: `CapacitorUpdater/8.0.0 (${app}) ios/27.2` })
    const review = Array.from({ length: MIN_APPS }, (_, i) => row(`139.178.129.${i + 1}`, `com.review.app${i}`))
    // An office: many requests, few apps, and the same app from many devices.
    const office = Array.from({ length: 200 }, (_, i) => row(`17.11.151.${i % 250}`, `com.office.app${i % 3}`))
    // Apps spread over days never add up to MIN_APPS on one.
    const spread = Array.from({ length: MIN_APPS - 1 }, (_, i) => row(`17.64.126.${i + 1}`, `com.day1.app${i}`))
    const spreadNextDay = [row('17.64.126.9', 'com.day2.app')]

    expect(testNetworks([[...review, ...office, ...spread], spreadNextDay])).toEqual(['139.178.129'])
  })

  it('renders a generated file that holds networks only', () => {
    const text = renderGenerated(['139.178.129', '2620:149:13c2'], '2026-12-03')
    expect(text).toContain(`  '139.178.129',\n  '2620:149:13c2',\n]`)
    expect(text).not.toMatch(/com\./)
  })

  it('holds valid network keys', () => {
    expect(APPLE_TEST_NETWORKS.length).toBeGreaterThan(0)
    for (const key of APPLE_TEST_NETWORKS)
      expect(key.includes(':') ? networkKey(`${key}::1`) : networkKey(`${key}.1`)).toBe(key)
  })
})

describe('provider ASNs', () => {
  it('match the snippet list', () => {
    const source = readFileSync(new URL('../cloudflare_workers/snippet/index.js', import.meta.url), 'utf8')
    const list = /const PROVIDER_ASNS = new Set\(\[([\d,\s]+)\]\)/.exec(source)?.[1]
    expect(list?.split(',').map(Number).sort((a, b) => a - b)).toEqual([...PROVIDER_INFRA_ASNS].sort((a, b) => a - b))
  })

  it('leave Google Fiber, a home internet provider, alone', () => {
    expect(PROVIDER_INFRA_ASNS).not.toContain(16591)
  })
})
