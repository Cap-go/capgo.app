import type { Context } from 'hono'
import type { ParsedIp } from './providerNetworks.ts'

import { APPLE_PROVIDER_ASNS, GOOGLE_PROVIDER_ASNS } from './providerAsns.ts'
import {
  isAppleFirstPartyFallbackIp,
  isGoogleCloudCustomerIp,
  isGoogleConsumerVpnIp,
  isGoogleFirstPartyFallbackIp,
  parseIpAddress,
} from './providerNetworks.ts'

export type Provider = 'google' | 'apple'

export interface InvalidIpInfo {
  blocked: boolean
  provider: Provider | null
}

export interface InvalidIpOptions {
  /** Device platform (`ios`, `android`, `electron`). Store reviewers only review their own platform. */
  platform?: string
}

const APPLE_ASN_NUMBERS = new Set<number>(APPLE_PROVIDER_ASNS)
const GOOGLE_ASN_NUMBERS = new Set<number>(GOOGLE_PROVIDER_ASNS)
const NOT_BLOCKED: InvalidIpInfo = { blocked: false, provider: null }

function isPrivateParsedIp(parsed: ParsedIp): boolean {
  if (parsed.version === 4) {
    const a = (parsed.value >>> 24) & 0xFF
    const b = (parsed.value >>> 16) & 0xFF
    return a === 10
      || a === 127
      || (a === 169 && b === 254)
      || (a === 172 && b >= 16 && b <= 31)
      || (a === 192 && b === 168)
  }
  if (parsed.value === 1n)
    return true // ::1 loopback
  const top16 = Number((parsed.value >> 112n) & 0xFFFFn)
  return (top16 & 0xFE00) === 0xFC00 // fc00::/7 unique local
    || (top16 & 0xFFC0) === 0xFE80 // fe80::/10 link-local
}

function connectingAsn(context: Context | undefined) {
  const cf = (context?.req?.raw as { cf?: { asn?: unknown } } | undefined)?.cf
  return typeof cf?.asn === 'number' && cf.asn > 0 ? cf.asn : null
}

function platformMatchesProvider(provider: Provider, platform: string | undefined): boolean {
  if (!platform)
    return true
  return provider === 'apple' ? platform === 'ios' : platform === 'android'
}

function resultForProvider(provider: Provider, platform: string | undefined): InvalidIpInfo {
  return platformMatchesProvider(provider, platform)
    ? { blocked: true, provider }
    : { ...NOT_BLOCKED }
}

function classifyByAsn(asn: number, parsed: ParsedIp | null, platform: string | undefined): InvalidIpInfo {
  // Apple App Review (worldwide: US, Ireland, APAC, unseen blocks): AS714 / AS6185.
  if (APPLE_ASN_NUMBERS.has(asn))
    return resultForProvider('apple', platform)

  // Google Play Review / Play Pre-Launch Report / Firebase Test Lab: AS15169
  // excluding consumer phone VPNs (VPN by Google, Google Fi VPN) and GCP
  // customer VMs/proxies (`cloud.json`).
  if (!GOOGLE_ASN_NUMBERS.has(asn))
    return { ...NOT_BLOCKED }

  if (parsed && (isGoogleConsumerVpnIp(parsed) || isGoogleCloudCustomerIp(parsed)))
    return { ...NOT_BLOCKED }

  return resultForProvider('google', platform)
}

function classifyByFallbackIp(parsed: ParsedIp | null, platform: string | undefined): InvalidIpInfo {
  if (!parsed)
    return { ...NOT_BLOCKED }
  if (isAppleFirstPartyFallbackIp(parsed))
    return resultForProvider('apple', platform)
  if (isGoogleFirstPartyFallbackIp(parsed))
    return resultForProvider('google', platform)
  return { ...NOT_BLOCKED }
}

/**
 * Classifies whether a request comes from Apple App Review or Google Play
 * Review / Firebase Test Lab infrastructure, using Cloudflare's connecting ASN
 * and official Google/Apple IP allocations — with zero external API calls.
 *
 * Consumers on phone proxies/VPNs are never blocked:
 * - iCloud Private Relay egresses via third-party CDNs (Akamai/Cloudflare/Fastly),
 *   never Apple's ASNs (AS714/AS6185).
 * - VPN by Google (Pixel / Google One) and Google Fi VPN are excluded using
 *   Google's official RFC 8805 geofeed allocations.
 * - Third-party VPNs and corporate proxies hosted on Google Cloud (AS396982,
 *   AS19527, or `cloud.json` ranges routed on AS15169) are excluded.
 * - Cross-platform traffic is never blocked (Google Play never reviews iOS;
 *   Apple App Review never reviews Android).
 */
export function classifyProviderIp(ip: string, context?: Context, options?: InvalidIpOptions): InvalidIpInfo {
  if (!ip || ip.trim().toLowerCase() === 'localhost')
    return { ...NOT_BLOCKED }

  const parsed = parseIpAddress(ip)
  if (parsed && isPrivateParsedIp(parsed))
    return { ...NOT_BLOCKED }

  const asn = connectingAsn(context)
  return asn !== null
    ? classifyByAsn(asn, parsed, options?.platform)
    : classifyByFallbackIp(parsed, options?.platform)
}

export function invalidIpInfo(ip: string, context?: Context, options?: InvalidIpOptions): Promise<InvalidIpInfo> {
  return Promise.resolve(classifyProviderIp(ip, context, options))
}

export function invalidIp(ip: string, context?: Context, options?: InvalidIpOptions): Promise<boolean> {
  return Promise.resolve(classifyProviderIp(ip, context, options).blocked)
}

export function invalidIps(ips: string[], context?: Context, options?: InvalidIpOptions): Promise<boolean> {
  for (const ip of ips) {
    if (classifyProviderIp(ip, context, options).blocked)
      return Promise.resolve(true)
  }
  return Promise.resolve(false)
}
