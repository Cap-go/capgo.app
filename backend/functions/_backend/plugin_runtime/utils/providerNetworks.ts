import {
  APPLE_FIRST_PARTY_V4_DELTA,
  APPLE_FIRST_PARTY_V6_DELTA,
  GOOGLE_ALL_V4_DELTA,
  GOOGLE_ALL_V6_DELTA,
  GOOGLE_CLOUD_CUSTOMER_V4_DELTA,
  GOOGLE_CLOUD_CUSTOMER_V6_DELTA,
  GOOGLE_CONSUMER_VPN_V4_DELTA,
  GOOGLE_CONSUMER_VPN_V6_DELTA,
} from './providerNetworks.generated.ts'

const IPV4_OCTET_RE = /^(?:0|[1-9]\d{0,2})$/
const IPV6_GROUP_RE = /^[0-9a-f]{1,4}$/
const IPV4_MAPPED_PREFIX = 0xFFFFn
const IPV4_MASK = 0xFFFFFFFFn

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
    return { version: 4, value: Number(v6 & IPV4_MASK) >>> 0 }

  return { version: 6, value: v6 }
}

function decodeV4Ranges(encoded: string): Array<[number, number]> {
  if (!encoded)
    return []
  const ranges: Array<[number, number]> = []
  let prevEnd = 0
  for (const token of encoded.split(',')) {
    const sep = token.indexOf(':')
    const start = prevEnd + Number.parseInt(token.slice(0, sep), 36)
    const end = start + Number.parseInt(token.slice(sep + 1), 36)
    ranges.push([start, end])
    prevEnd = end
  }
  return ranges
}

function decodeV6Ranges(encoded: string): Array<[bigint, bigint]> {
  if (!encoded)
    return []
  const ranges: Array<[bigint, bigint]> = []
  let prevEnd = 0n
  for (const token of encoded.split(',')) {
    const sep = token.indexOf(':')
    const start = prevEnd + BigInt(`0x${token.slice(0, sep)}`)
    const end = start + BigInt(`0x${token.slice(sep + 1)}`)
    ranges.push([start, end])
    prevEnd = end
  }
  return ranges
}

function inSortedRanges<T extends number | bigint>(value: T, ranges: readonly (readonly [T, T])[]): boolean {
  let lo = 0
  let hi = ranges.length - 1
  while (lo <= hi) {
    const mid = (lo + hi) >>> 1
    const [start, end] = ranges[mid]
    if (value < start)
      hi = mid - 1
    else if (value > end)
      lo = mid + 1
    else
      return true
  }
  return false
}

function createLazyRangeMatcher(v4Encoded: string, v6Encoded: string) {
  let decoded: { v4: Array<[number, number]>, v6: Array<[bigint, bigint]> } | null = null
  return (parsed: ParsedIp): boolean => {
    decoded ??= {
      v4: decodeV4Ranges(v4Encoded),
      v6: decodeV6Ranges(v6Encoded),
    }
    return parsed.version === 4
      ? inSortedRanges(parsed.value, decoded.v4)
      : inSortedRanges(parsed.value, decoded.v6)
  }
}

const matchGoogleConsumerVpn = createLazyRangeMatcher(GOOGLE_CONSUMER_VPN_V4_DELTA, GOOGLE_CONSUMER_VPN_V6_DELTA)
const matchGoogleCloudCustomer = createLazyRangeMatcher(GOOGLE_CLOUD_CUSTOMER_V4_DELTA, GOOGLE_CLOUD_CUSTOMER_V6_DELTA)
const matchGoogleAll = createLazyRangeMatcher(GOOGLE_ALL_V4_DELTA, GOOGLE_ALL_V6_DELTA)
const matchAppleFirstParty = createLazyRangeMatcher(APPLE_FIRST_PARTY_V4_DELTA, APPLE_FIRST_PARTY_V6_DELTA)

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
  return matchGoogleAll(parsed) && !matchGoogleCloudCustomer(parsed) && !matchGoogleConsumerVpn(parsed)
}

/** Fallback when `request.cf.asn` is absent: Apple's primary allocations. */
export function isAppleFirstPartyFallbackIp(parsed: ParsedIp): boolean {
  return matchAppleFirstParty(parsed)
}
