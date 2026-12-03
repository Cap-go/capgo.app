import {
  APPLE_FIRST_PARTY_V4_CIDRS,
  APPLE_FIRST_PARTY_V6_CIDRS,
  GOOGLE_CLOUD_CUSTOMER_V4_CIDRS,
  GOOGLE_CLOUD_CUSTOMER_V6_CIDRS,
  GOOGLE_CONSUMER_VPN_V4_CIDRS,
  GOOGLE_CONSUMER_VPN_V6_CIDRS,
  GOOGLE_FIRST_PARTY_V4_CIDRS,
  GOOGLE_FIRST_PARTY_V6_CIDRS,
} from './providerNetworks.generated.ts'

interface V4Range {
  start: number
  end: number
}

interface V6Range {
  start: bigint
  end: bigint
}

interface CompiledCidrSet {
  v4: V4Range[]
  v6: V6Range[]
}

const IPV4_OCTET_RE = /^(?:0|[1-9]\d{0,2})$/
const IPV6_GROUP_RE = /^[0-9a-f]{1,4}$/
const IPV4_MAPPED_PREFIX = 0x0000_FFFFn

function parseIpv4(ip: string): number | null {
  const parts = ip.split('.')
  if (parts.length !== 4)
    return null
  let value = 0
  for (const part of parts) {
    if (!IPV4_OCTET_RE.test(part))
      return null
    const octet = Number(part)
    if (octet > 255)
      return null
    value = (value * 256) + octet
  }
  return value >>> 0
}

function parseIpv6(ip: string): bigint | null {
  const halves = ip.split('::')
  if (halves.length > 2)
    return null
  const left = halves[0] ? halves[0].split(':') : []
  const right = halves.length === 2 && halves[1] ? halves[1].split(':') : []
  const missing = 8 - left.length - right.length
  if (missing < 0 || (halves.length === 1 && missing !== 0))
    return null
  const groups = [...left, ...Array.from({ length: missing }, () => '0'), ...right]
  if (groups.length !== 8)
    return null
  let value = 0n
  for (const group of groups) {
    if (!IPV6_GROUP_RE.test(group))
      return null
    value = (value << 16n) | BigInt(Number.parseInt(group, 16))
  }
  return value
}

export type ParsedIp = { version: 4, value: number } | { version: 6, value: bigint }

export function parseIpAddress(raw: string): ParsedIp | null {
  let ip = raw.trim().toLowerCase()
  if (!ip)
    return null
  if (ip.startsWith('[') && ip.endsWith(']'))
    ip = ip.slice(1, -1)
  const zoneIndex = ip.indexOf('%')
  if (zoneIndex !== -1)
    ip = ip.slice(0, zoneIndex)

  if (!ip.includes(':')) {
    const v4 = parseIpv4(ip)
    return v4 === null ? null : { version: 4, value: v4 }
  }

  // Handle dotted IPv4-mapped IPv6 such as `::ffff:136.23.48.1`.
  if (ip.includes('.')) {
    const lastColon = ip.lastIndexOf(':')
    const v4Part = parseIpv4(ip.slice(lastColon + 1))
    if (v4Part === null)
      return null
    const hi = ((v4Part >>> 16) & 0xFFFF).toString(16)
    const lo = (v4Part & 0xFFFF).toString(16)
    ip = `${ip.slice(0, lastColon + 1)}${hi}:${lo}`
  }

  const v6 = parseIpv6(ip)
  if (v6 === null)
    return null

  // Normalize IPv4-mapped IPv6 (`::ffff:0:0/96`) to IPv4 so both forms match.
  if ((v6 >> 32n) === IPV4_MAPPED_PREFIX)
    return { version: 4, value: Number(v6 & 0xFFFF_FFFFn) >>> 0 }

  return { version: 6, value: v6 }
}

function compileV4Cidrs(cidrs: readonly string[]): V4Range[] {
  const ranges: V4Range[] = []
  for (const cidr of cidrs) {
    const [ip, prefixStr] = cidr.split('/')
    const prefix = Number(prefixStr)
    const addr = parseIpv4(ip)
    if (addr === null || !Number.isInteger(prefix) || prefix < 0 || prefix > 32)
      continue
    const mask = prefix === 0 ? 0 : (0xFFFF_FFFF << (32 - prefix)) >>> 0
    const start = (addr & mask) >>> 0
    const end = prefix === 0 ? 0xFFFF_FFFF : (start | (~mask >>> 0)) >>> 0
    ranges.push({ start, end })
  }
  ranges.sort((a, b) => a.start - b.start || a.end - b.end)
  const merged: V4Range[] = []
  for (const range of ranges) {
    const prev = merged[merged.length - 1]
    if (prev && range.start <= prev.end + 1)
      prev.end = Math.max(prev.end, range.end)
    else
      merged.push({ ...range })
  }
  return merged
}

function compileV6Cidrs(cidrs: readonly string[]): V6Range[] {
  const ranges: V6Range[] = []
  for (const cidr of cidrs) {
    const [ip, prefixStr] = cidr.split('/')
    const prefix = Number(prefixStr)
    const addr = parseIpv6(ip.toLowerCase())
    if (addr === null || !Number.isInteger(prefix) || prefix < 0 || prefix > 128)
      continue
    const hostBits = BigInt(128 - prefix)
    const start = (addr >> hostBits) << hostBits
    const end = start + (1n << hostBits) - 1n
    ranges.push({ start, end })
  }
  ranges.sort((a, b) => (a.start < b.start ? -1 : a.start > b.start ? 1 : a.end < b.end ? -1 : a.end > b.end ? 1 : 0))
  const merged: V6Range[] = []
  for (const range of ranges) {
    const prev = merged[merged.length - 1]
    if (prev && range.start <= prev.end + 1n) {
      if (range.end > prev.end)
        prev.end = range.end
    }
    else {
      merged.push({ ...range })
    }
  }
  return merged
}

function createLazyCidrMatcher(v4Cidrs: readonly string[], v6Cidrs: readonly string[]) {
  let compiled: CompiledCidrSet | null = null
  return (parsed: ParsedIp): boolean => {
    compiled ??= {
      v4: compileV4Cidrs(v4Cidrs),
      v6: compileV6Cidrs(v6Cidrs),
    }
    if (parsed.version === 4) {
      const ranges = compiled.v4
      let lo = 0
      let hi = ranges.length - 1
      while (lo <= hi) {
        const mid = (lo + hi) >>> 1
        const r = ranges[mid]
        if (parsed.value < r.start)
          hi = mid - 1
        else if (parsed.value > r.end)
          lo = mid + 1
        else
          return true
      }
      return false
    }
    const ranges = compiled.v6
    let lo = 0
    let hi = ranges.length - 1
    while (lo <= hi) {
      const mid = (lo + hi) >>> 1
      const r = ranges[mid]
      if (parsed.value < r.start)
        hi = mid - 1
      else if (parsed.value > r.end)
        lo = mid + 1
      else
        return true
    }
    return false
  }
}

const matchGoogleConsumerVpn = createLazyCidrMatcher(GOOGLE_CONSUMER_VPN_V4_CIDRS, GOOGLE_CONSUMER_VPN_V6_CIDRS)
const matchGoogleCloudCustomer = createLazyCidrMatcher(GOOGLE_CLOUD_CUSTOMER_V4_CIDRS, GOOGLE_CLOUD_CUSTOMER_V6_CIDRS)
const matchGoogleFirstParty = createLazyCidrMatcher(GOOGLE_FIRST_PARTY_V4_CIDRS, GOOGLE_FIRST_PARTY_V6_CIDRS)
const matchAppleFirstParty = createLazyCidrMatcher(APPLE_FIRST_PARTY_V4_CIDRS, APPLE_FIRST_PARTY_V6_CIDRS)

/** VPN by Google (Pixel / Google One) and Google Fi VPN egress ranges. */
export function isGoogleConsumerVpnIp(parsed: ParsedIp): boolean {
  return matchGoogleConsumerVpn(parsed)
}

/** Google Cloud customer ranges (`cloud.json`): third-party VMs, proxies, VPNs. */
export function isGoogleCloudCustomerIp(parsed: ParsedIp): boolean {
  return matchGoogleCloudCustomer(parsed)
}

/** Fallback when `request.cf.asn` is absent: Google first-party minus cloud & VPNs. */
export function isGoogleFirstPartyFallbackIp(parsed: ParsedIp): boolean {
  return matchGoogleFirstParty(parsed)
}

/** Fallback when `request.cf.asn` is absent: Apple's primary allocations. */
export function isAppleFirstPartyFallbackIp(parsed: ParsedIp): boolean {
  return matchAppleFirstParty(parsed)
}
