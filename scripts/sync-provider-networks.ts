#!/usr/bin/env bun
/**
 * Syncs Google's official published IP ranges into compact delta-encoded
 * base36 interval tables in
 * `supabase/functions/_backend/plugin_runtime/utils/providerNetworks.generated.ts`:
 * - `https://www.gstatic.com/ipranges/cloud.json` (GCP customer VMs/proxies)
 * - `https://www.gstatic.com/ipranges/goog.json` (Google all-ranges fallback)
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

function compareRanges(a: Range, b: Range): number {
  if (a.start !== b.start)
    return a.start < b.start ? -1 : 1
  if (a.end !== b.end)
    return a.end < b.end ? -1 : 1
  return 0
}

function mergeRanges(ranges: Range[]): Range[] {
  if (ranges.length === 0)
    return []
  const sorted = [...ranges].sort(compareRanges)
  const merged: Range[] = [{ ...sorted[0] }]
  for (let i = 1; i < sorted.length; i++) {
    const prev = merged.at(-1)!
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

function isRangeCovered(target: Range, covering: Range[]): boolean {
  return covering.some(c => c.start <= target.start && c.end >= target.end)
}

async function fetchJsonPrefixes(url: string) {
  const res = await fetch(url)
  if (!res.ok)
    throw new Error(`Failed to fetch ${url}: HTTP ${res.status}`)
  const data = await res.json() as { creationTime?: string, prefixes: Array<{ ipv4Prefix?: string, ipv6Prefix?: string }> }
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

/**
 * Encodes sorted disjoint `[start, end]` intervals as comma-separated
 * `<deltaFromPrevEnd>:<spanLength>` pairs in base36 (or hex for IPv6),
 * keeping the plugin worker bundle compact.
 */
function encodeDeltaRanges(ranges: readonly Range[], radix: 36 | 16): string {
  const parts: string[] = []
  let prevEnd = 0n
  for (const r of ranges) {
    const gap = r.start - prevEnd
    const span = r.end - r.start
    parts.push(`${gap.toString(radix)}:${span.toString(radix)}`)
    prevEnd = r.end
  }
  return parts.join(',')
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
  const appleV4Ranges = mergeRanges(APPLE_FIRST_PARTY_V4_CIDRS.map(c => cidrToRange(c, 32)))
  const appleV6Ranges = mergeRanges(APPLE_FIRST_PARTY_V6_CIDRS.map(c => cidrToRange(c, 128)))

  const content = `// Generated by scripts/sync-provider-networks.ts. Do not edit by hand.
// Compact delta-encoded sorted [start, end] IP intervals (base36 for v4, hex for v6).
// Sources:
// - Google Cloud customer IPs: ${CLOUD_JSON_URL} (${cloud.creationTime})
// - Google all IPs: ${GOOG_JSON_URL} (${goog.creationTime})
// - VPN by Google geofeed: ${VPN_BY_GOOGLE_GEOFEED_URL} (verified ${vpnFeed.v4.length} v4 + ${vpnFeed.v6.length} v6 entries covered)
// - Google Fi VPN geofeed: ${GOOGLE_FI_VPN_GEOFEED_URL} (verified ${fiFeed.v4.length} v4 + ${fiFeed.v6.length} v6 entries covered)
// Regenerate with \`bun scripts/sync-provider-networks.ts\`.

export const GOOGLE_CONSUMER_VPN_V4_DELTA = '${encodeDeltaRanges(vpnV4Ranges, 36)}'
export const GOOGLE_CONSUMER_VPN_V6_DELTA = '${encodeDeltaRanges(vpnV6Ranges, 16)}'
export const GOOGLE_CLOUD_CUSTOMER_V4_DELTA = '${encodeDeltaRanges(cloudV4Ranges, 36)}'
export const GOOGLE_CLOUD_CUSTOMER_V6_DELTA = '${encodeDeltaRanges(cloudV6Ranges, 16)}'
export const GOOGLE_ALL_V4_DELTA = '${encodeDeltaRanges(googV4Ranges, 36)}'
export const GOOGLE_ALL_V6_DELTA = '${encodeDeltaRanges(googV6Ranges, 16)}'
export const APPLE_FIRST_PARTY_V4_DELTA = '${encodeDeltaRanges(appleV4Ranges, 36)}'
export const APPLE_FIRST_PARTY_V6_DELTA = '${encodeDeltaRanges(appleV6Ranges, 16)}'
`

  writeFileSync(GENERATED_PATH, content, 'utf8')
  console.log(`Wrote ${GENERATED_PATH} (${content.length} bytes):`)
  console.log(`  VPN:        ${vpnV4Ranges.length} v4, ${vpnV6Ranges.length} v6`)
  console.log(`  GCP cloud:  ${cloudV4Ranges.length} v4, ${cloudV6Ranges.length} v6`)
  console.log(`  Google all: ${googV4Ranges.length} v4, ${googV6Ranges.length} v6`)
  console.log(`  Apple 1P:   ${appleV4Ranges.length} v4, ${appleV6Ranges.length} v6`)
}

if (import.meta.main)
  await main()
