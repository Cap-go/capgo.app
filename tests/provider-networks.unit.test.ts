import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { APPLE_PROVIDER_ASNS, GOOGLE_PROVIDER_ASNS, PROVIDER_INFRA_ASNS } from '../supabase/functions/_backend/plugin_runtime/utils/providerAsns.ts'
import { parseIpAddress } from '../supabase/functions/_backend/plugin_runtime/utils/providerNetworks.ts'

describe('provider ASNs', () => {
  it('match the snippet list', () => {
    const source = readFileSync(new URL('../cloudflare_workers/snippet/index.js', import.meta.url), 'utf8')
    const list = /const PROVIDER_ASNS = new Set\(\[([\d,\s]+)\]\)/.exec(source)?.[1]
    expect(list?.split(',').map(Number).sort((a, b) => a - b)).toEqual([...PROVIDER_INFRA_ASNS].sort((a, b) => a - b))
  })

  it('keep only first-party Google and Apple review ASNs', () => {
    expect(GOOGLE_PROVIDER_ASNS).toEqual([15169])
    expect(APPLE_PROVIDER_ASNS).toEqual([714, 6185])
    // Exclude home ISPs, consumer WiFi, YouTube, and GCP customer VMs/proxies.
    for (const excluded of [16591, 19527, 36040, 36492, 43515, 139070, 396982])
      expect(PROVIDER_INFRA_ASNS).not.toContain(excluded)
  })
})

describe('parseIpAddress', () => {
  it('parses IPv4, IPv6, and normalizes IPv4-mapped IPv6', () => {
    const v4 = parseIpAddress('136.23.48.10')
    expect(v4).toEqual({ version: 4, value: ((136 * 256 + 23) * 256 + 48) * 256 + 10 })
    expect(parseIpAddress('::ffff:136.23.48.10')).toEqual(v4)
    expect(parseIpAddress('::ffff:8817:300a')).toEqual(v4)
    expect(parseIpAddress('[2606:40::1]')).toEqual(parseIpAddress('2606:40::1'))
    expect(parseIpAddress('fe80::1%eth0')).toEqual(parseIpAddress('fe80::1'))
  })

  it.each(['', 'not-an-ip', '256.0.0.1', '1.2.3', '1::2::3', '::ffff:999.0.0.1'])('rejects invalid input %j', (ip) => {
    expect(parseIpAddress(ip)).toBeNull()
  })
})
