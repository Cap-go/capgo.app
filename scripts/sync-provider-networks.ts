#!/usr/bin/env bun
/**
 * Syncs Google's official published IP ranges into
 * `supabase/functions/_backend/plugin_runtime/utils/providerNetworks.generated.ts`:
 * - `https://www.gstatic.com/ipranges/cloud.json` (GCP customer VMs/proxies)
 * - `https://www.gstatic.com/ipranges/goog.json` (Google first-party fallback)
 * - Verifies `https://www.gstatic.com/vpn/geofeed` (VPN by Google) and
 *   `https://www.gstatic.com/fi/bridge/ipgeofeed.txt` (Google Fi VPN) are 100%
 *   covered by `GOOGLE_CONSUMER_VPN_*_CIDRS`.
 *
 * Run: `bun scripts/sync-provider-networks.ts`
 */
import { writeFileSync } from 'node:fs'
import { resolve } from 'node:path'

const ROOT = resolve(import.meta.dirname, '..')
export const GENERATED_PATH = resolve(ROOT, 'supabase/functions/_backend/plugin_runtime/utils/providerNetworks.generated.ts')

const GOOG_JSON_URL = 'https://www.gstatic.com/ipranges/goog.json'
const CLOUD_JSON_URL = 'https://www.gstatic.com/ipranges/cloud.json'
const VPN_BY_GOOGLE_GEOFEED_URL = 'https://www.gstatic.com/vpn/geofeed'
const GOOGLE_FI_VPN_GEOFEED_URL = 'https://www.gstatic.com/fi/bridge/ipgeofeed.txt'

// Official ARIN allocations for Google's consumer phone VPNs (WHOIS NetName:
// VPN-BY-GOOGLE-V4/V6, GOOGLE-VPN, GOOGLE-FI). Verified against the live
// RFC 8805 geofeeds every time this script runs.
export const GOOGLE_CONSUMER_VPN_V4_CIDRS = [
  '136.22.12.0/22',
  '136.22.16.0/20',
  '136.23.0.0/18',
  '162.120.128.0/17',
  '192.104.160.0/23',
  '209.107.176.0/20',
  '216.252.220.0/22',
] as const

export const GOOGLE_CONSUMER_VPN_V6_CIDRS = [
  '2605:ef80::/32',
  '2606:40::/32',
] as const

// Apple's first-party allocations used only as a fallback when request.cf.asn
// is absent (e.g. non-Cloudflare runtimes/tests). On Cloudflare, AS714 & AS6185
// cover every Apple network worldwide automatically.
export const APPLE_FIRST_PARTY_V4_CIDRS = [
  '17.0.0.0/8',
  '139.178.128.0/18',
  '144.178.0.0/16',
] as const

export const APPLE_FIRST_PARTY_V6_CIDRS = [
  '2403:300::/32',
  '2620:149::/32',
  '2a01:b740::/29',
] as const

interface Range {
  start: bigint
  end: bigint
}

function parseV4(ip: string): bigint {
  const parts = ip.split('.')
  if (parts.length !== 4)
    throw new Error(`Invalid IPv4: ${ip}`)
  let n = 0n
  for (const p of parts) {
    const v = Number(p)
    if (!Number.isInteger(v) || v < 0 || v > 255)
      throw new Error(`Invalid IPv4: ${ip}`)
    n = (n << 8n) | BigInt(v)
  }
  return n
}

function parseV6(ip: string): bigint {
  const halves = ip.split('::')
  if (halves.length > 2)
    throw new Error(`Invalid IPv6: ${ip}`)
  const left = halves[0] ? halves[0].split(':') : []
  const right = halves.length === 2 && halves[1] ? halves[1].split(':') : []
  const missing = 8 - left.length - right.length
  if (missing < 0 || (halves.length === 1 && missing !== 0))
    throw new Error(`Invalid IPv6: ${ip}`)
  const groups = [...left, ...Array.from({ length: missing }, () => '0'), ...right]
  if (groups.length !== 8)
    throw new Error(`Invalid IPv6: ${ip}`)
  let n = 0n
  for (const g of groups) {
    const v = Number.parseInt(g, 16)
    if (!Number.isInteger(v) || v < 0 || v > 0xFFFF)
      throw new Error(`Invalid IPv6: ${ip}`)
    n = (n << 16n) | BigInt(v)
  }
  return n
}

function cidrToRange(cidr: string, bits: 32 | 128): Range {
  const [ip, prefixStr] = cidr.split('/')
  const prefix = Number(prefixStr)
  if (!Number.isInteger(prefix) || prefix < 0 || prefix > bits)
    throw new Error(`Invalid CIDR: ${cidr}`)
  const addr = bits === 32 ? parseV4(ip) : parseV6(ip)
  const hostBits = BigInt(bits - prefix)
  const size = 1n << hostBits
  const start = (addr >> hostBits) << hostBits
  return { start, end: start + size - 1n }
}

function formatV4(addr: bigint): string {
  return [
    Number((addr >> 24n) & 0xFFn),
    Number((addr >> 16n) & 0xFFn),
    Number((addr >> 8n) & 0xFFn),
    Number(addr & 0xFFn),
  ].join('.')
}

function formatV6(addr: bigint): string {
  const groups: number[] = []
  for (let i = 7; i >= 0; i--)
    groups.push(Number((addr >> BigInt(i * 16)) & 0xFFFFn))
  let bestStart = -1
  let bestLen = 0
  let curStart = -1
  let curLen = 0
  for (let i = 0; i < 8; i++) {
    if (groups[i] === 0) {
      if (curStart === -1)
        curStart = i
      curLen++
      if (curLen > bestLen) {
        bestStart = curStart
        bestLen = curLen
      }
    }
    else {
      curStart = -1
      curLen = 0
    }
  }
  if (bestLen < 2)
    return groups.map(g => g.toString(16)).join(':')
  const left = groups.slice(0, bestStart).map(g => g.toString(16)).join(':')
  const right = groups.slice(bestStart + bestLen).map(g => g.toString(16)).join(':')
  return `${left}::${right}`
}

function mergeRanges(ranges: Range[]): Range[] {
  if (ranges.length === 0)
    return []
  const sorted = [...ranges].sort((a, b) => (a.start < b.start ? -1 : a.start > b.start ? 1 : a.end < b.end ? -1 : a.end > b.end ? 1 : 0))
  const merged: Range[] = [{ ...sorted[0] }]
  for (let i = 1; i < sorted.length; i++) {
    const prev = merged[merged.length - 1]
    const cur = sorted[i]
    if (cur.start <= prev.end + 1n) {
      if (cur.end > prev.end)
        prev.end = cur.end
    }
    else {
      merged.push({ ...cur })
    }
  }
  return merged
}

function subtractRanges(base: Range[], exclude: Range[]): Range[] {
  const mergedBase = mergeRanges(base)
  const mergedExcl = mergeRanges(exclude)
  const result: Range[] = []
  let ei = 0
  for (const r of mergedBase) {
    let curStart = r.start
    while (ei < mergedExcl.length && mergedExcl[ei].end < curStart)
      ei++
    let j = ei
    while (j < mergedExcl.length && mergedExcl[j].start <= r.end) {
      const ex = mergedExcl[j]
      if (ex.start > curStart)
        result.push({ start: curStart, end: ex.start - 1n })
      if (ex.end >= r.end) {
        curStart = r.end + 1n
        break
      }
      curStart = ex.end + 1n
      j++
    }
    if (curStart <= r.end)
      result.push({ start: curStart, end: r.end })
  }
  return result
}

function rangesToCidrs(ranges: Range[], bits: 32 | 128): string[] {
  const cidrs: string[] = []
  for (const r of mergeRanges(ranges)) {
    let cur = r.start
    while (cur <= r.end) {
      let maxSizeBits = 0
      while (maxSizeBits < bits && ((cur >> BigInt(maxSizeBits)) & 1n) === 0n) {
        const nextSize = 1n << BigInt(maxSizeBits + 1)
        if (cur + nextSize - 1n > r.end)
          break
        maxSizeBits++
      }
      const prefix = bits - maxSizeBits
      cidrs.push(`${bits === 32 ? formatV4(cur) : formatV6(cur)}/${prefix}`)
      cur += 1n << BigInt(maxSizeBits)
    }
  }
  return cidrs
}

function isRangeCovered(target: Range, covering: Range[]): boolean {
  return covering.some(c => c.start <= target.start && c.end >= target.end)
}

async function fetchJsonPrefixes(url: string) {
  const res = await fetch(url)
  if (!res.ok)
    throw new Error(`Failed to fetch ${url}: HTTP ${res.status}`)
  const data = await res.json() as { syncToken?: string, creationTime?: string, prefixes: Array<{ ipv4Prefix?: string, ipv6Prefix?: string }> }
  const v4: string[] = []
  const v6: string[] = []
  for (const p of data.prefixes) {
    if (p.ipv4Prefix)
      v4.push(p.ipv4Prefix)
    else if (p.ipv6Prefix)
      v6.push(p.ipv6Prefix)
  }
  return { creationTime: data.creationTime ?? 'unknown', v4, v6 }
}

async function fetchGeofeedCidrs(url: string) {
  const res = await fetch(url)
  if (!res.ok)
    throw new Error(`Failed to fetch ${url}: HTTP ${res.status}`)
  const text = await res.text()
  const v4: string[] = []
  const v6: string[] = []
  for (const raw of text.split('\n')) {
    const line = raw.trim()
    if (!line || line.startsWith('#'))
      continue
    const cidr = line.split(',')[0].trim()
    if (cidr.includes(':'))
      v6.push(cidr)
    else if (cidr.includes('.'))
      v4.push(cidr)
  }
  return { v4, v6 }
}

function formatStringArray(name: string, values: readonly string[]): string {
  const lines = values.map(v => `  '${v}',`)
  return `export const ${name}: readonly string[] = [\n${lines.join('\n')}\n]`
}

async function main() {
  const [goog, cloud, vpnFeed, fiFeed] = await Promise.all([
    fetchJsonPrefixes(GOOG_JSON_URL),
    fetchJsonPrefixes(CLOUD_JSON_URL),
    fetchGeofeedCidrs(VPN_BY_GOOGLE_GEOFEED_URL),
    fetchGeofeedCidrs(GOOGLE_FI_VPN_GEOFEED_URL),
  ])

  const vpnV4Ranges = mergeRanges(GOOGLE_CONSUMER_VPN_V4_CIDRS.map(c => cidrToRange(c, 32)))
  const vpnV6Ranges = mergeRanges(GOOGLE_CONSUMER_VPN_V6_CIDRS.map(c => cidrToRange(c, 128)))

  // Verify every single prefix in both official Google VPN geofeeds is covered.
  const uncoveredV4 = [...vpnFeed.v4, ...fiFeed.v4].filter(c => !isRangeCovered(cidrToRange(c, 32), vpnV4Ranges))
  const uncoveredV6 = [...vpnFeed.v6, ...fiFeed.v6].filter(c => !isRangeCovered(cidrToRange(c, 128), vpnV6Ranges))
  if (uncoveredV4.length > 0 || uncoveredV6.length > 0) {
    throw new Error(`Uncovered Google VPN geofeed prefixes! Add their parent ARIN blocks: v4=${uncoveredV4.slice(0, 10).join(', ')} v6=${uncoveredV6.slice(0, 10).join(', ')}`)
  }

  const cloudV4Ranges = mergeRanges(cloud.v4.map(c => cidrToRange(c, 32)))
  const cloudV6Ranges = mergeRanges(cloud.v6.map(c => cidrToRange(c, 128)))
  const googV4Ranges = mergeRanges(goog.v4.map(c => cidrToRange(c, 32)))
  const googV6Ranges = mergeRanges(goog.v6.map(c => cidrToRange(c, 128)))

  const cloudV4Cidrs = rangesToCidrs(cloudV4Ranges, 32)
  const cloudV6Cidrs = rangesToCidrs(cloudV6Ranges, 128)
  const firstPartyV4Cidrs = rangesToCidrs(subtractRanges(googV4Ranges, [...cloudV4Ranges, ...vpnV4Ranges]), 32)
  const firstPartyV6Cidrs = rangesToCidrs(subtractRanges(googV6Ranges, [...cloudV6Ranges, ...vpnV6Ranges]), 128)

  const content = `// Generated by scripts/sync-provider-networks.ts. Do not edit by hand.
// Sources:
// - Google Cloud customer IPs: ${CLOUD_JSON_URL} (${cloud.creationTime})
// - Google first-party IPs: ${GOOG_JSON_URL} (${goog.creationTime})
// - VPN by Google geofeed: ${VPN_BY_GOOGLE_GEOFEED_URL} (verified ${vpnFeed.v4.length} v4 + ${vpnFeed.v6.length} v6 entries covered)
// - Google Fi VPN geofeed: ${GOOGLE_FI_VPN_GEOFEED_URL} (verified ${fiFeed.v4.length} v4 + ${fiFeed.v6.length} v6 entries covered)
// Regenerate with \`bun scripts/sync-provider-networks.ts\`.

${formatStringArray('GOOGLE_CONSUMER_VPN_V4_CIDRS', GOOGLE_CONSUMER_VPN_V4_CIDRS)}

${formatStringArray('GOOGLE_CONSUMER_VPN_V6_CIDRS', GOOGLE_CONSUMER_VPN_V6_CIDRS)}

${formatStringArray('GOOGLE_CLOUD_CUSTOMER_V4_CIDRS', cloudV4Cidrs)}

${formatStringArray('GOOGLE_CLOUD_CUSTOMER_V6_CIDRS', cloudV6Cidrs)}

${formatStringArray('GOOGLE_FIRST_PARTY_V4_CIDRS', firstPartyV4Cidrs)}

${formatStringArray('GOOGLE_FIRST_PARTY_V6_CIDRS', firstPartyV6Cidrs)}

${formatStringArray('APPLE_FIRST_PARTY_V4_CIDRS', APPLE_FIRST_PARTY_V4_CIDRS)}

${formatStringArray('APPLE_FIRST_PARTY_V6_CIDRS', APPLE_FIRST_PARTY_V6_CIDRS)}
`

  writeFileSync(GENERATED_PATH, content, 'utf8')
  console.log(`Wrote ${GENERATED_PATH}:`)
  console.log(`  VPN:        ${GOOGLE_CONSUMER_VPN_V4_CIDRS.length} v4, ${GOOGLE_CONSUMER_VPN_V6_CIDRS.length} v6`)
  console.log(`  GCP cloud:  ${cloudV4Cidrs.length} v4, ${cloudV6Cidrs.length} v6`)
  console.log(`  Google 1P:  ${firstPartyV4Cidrs.length} v4, ${firstPartyV6Cidrs.length} v6`)
  console.log(`  Apple 1P:   ${APPLE_FIRST_PARTY_V4_CIDRS.length} v4, ${APPLE_FIRST_PARTY_V6_CIDRS.length} v6`)
}

if (import.meta.main)
  await main()
