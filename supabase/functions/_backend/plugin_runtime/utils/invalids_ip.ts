import type { Context } from 'hono'

import { CacheHelper } from './cache.ts'
import { appleTestNetworkKeys } from './appleTestNetworks.ts'
import { cloudlog } from './logging.ts'
import { networkKey } from './networkKey.ts'
import { APPLE_PROVIDER_ASNS, GOOGLE_PROVIDER_ASNS, PROVIDER_INFRA_ASNS } from './providerAsns.ts'

interface IpApiResponse {
  status: 'success' | 'fail'
  isp?: string
  org?: string
  as?: string
  asname?: string
  proxy?: boolean
  hosting?: boolean
}

type Provider = 'google' | 'apple'

interface InvalidIpInfo {
  blocked: boolean
  provider: Provider | null
}

// v2: lookups stored before Google VPN and Apple offices stopped being blocked
// would keep blocking them for a day.
const PROVIDER_IP_CACHE_PATH = '/provider-ip-classifier-v2'
const PROVIDER_IP_CACHE_TTL_SECONDS = 60 * 60 * 24 // 24h
const PROVIDER_IP_FALLBACK_TTL_SECONDS = 60 * 5 // 5min after a failed lookup
const IP_API_DEFAULT_BACKOFF_SECONDS = 60
const PROVIDER_IP_MEMORY_CACHE_MAX_ENTRIES = 10_000
const GOOGLE_KEYWORDS = ['google cloud', 'google llc', 'google infrastructure', 'google data center']
const GOOGLE_ASNS = new Set(GOOGLE_PROVIDER_ASNS.map(asn => `AS${asn}`))
const APPLE_KEYWORDS = ['apple inc', 'apple computer', 'apple cloud', 'apple data', 'apple internet']
const APPLE_ASNS = new Set(APPLE_PROVIDER_ASNS.map(asn => `AS${asn}`))
const APPLE_ASN_NUMBERS = new Set<number>(APPLE_PROVIDER_ASNS)
const PROVIDER_ASN_NUMBERS = new Set(PROVIDER_INFRA_ASNS)
// VPN by Google (Pixel, Google One): people's phones on Google's ASN. ip-api
// names it "Google One Services"; its own geofeed calls it "VPN by Google".
const GOOGLE_CONSUMER_KEYWORDS = ['google one', 'vpn by google']

type CacheableInvalidIpInfo = InvalidIpInfo & {
  cachedUntil: number
}

const inMemoryInvalidIpCache = new Map<string, CacheableInvalidIpInfo>()
// ip-api allows 45 requests a minute per egress IP and answers 429 past it.
// Once it says so, the isolate stops asking until its window resets.
let ipApiBlockedUntil = 0
// Dedupe in-flight lookups only within one request. A promise whose I/O
// belongs to another request never settles for the waiter once its owner
// finishes, and Workers then cancels the waiter as "code had hung".
const inflightLookupsByRequest = new WeakMap<Context, Map<string, Promise<InvalidIpInfo>>>()

function getInflightLookups(context: Context | undefined) {
  if (!context)
    return null
  let lookups = inflightLookupsByRequest.get(context)
  if (!lookups) {
    lookups = new Map()
    inflightLookupsByRequest.set(context, lookups)
  }
  return lookups
}

function normalize(value: string | undefined) {
  return (value ?? '').toLowerCase()
}

function parseAsn(asValue: string | undefined) {
  const match = /\bas(\d+)\b/.exec(normalize(asValue))
  return match ? `AS${match[1]}` : null
}

function hasKeywordMatch(value: string, terms: string[]) {
  return terms.some(term => value.includes(term))
}

/**
 * Apple's network carries its employees as well as App Review, and ip-api
 * cannot tell them apart (it labels office egress as hosting and the App
 * Review networks as not). Only the networks that serve dozens of different
 * apps a day are test devices (utils/appleTestNetworksRefresh.ts, refreshed
 * daily).
 */
async function appleTestNetworkInfo(ip: string, context: Context | undefined): Promise<InvalidIpInfo> {
  const key = networkKey(ip)
  return key !== null && (await appleTestNetworkKeys(context)).has(key)
    ? { blocked: true, provider: 'apple' }
    : { blocked: false, provider: null }
}

function isAppleIpInfo(ipInfo: IpApiResponse) {
  const asn = parseAsn(ipInfo.as)
  return (asn !== null && APPLE_ASNS.has(asn)) || hasKeywordMatch(normalize([ipInfo.isp, ipInfo.org, ipInfo.asname].join(' ')), APPLE_KEYWORDS)
}

function classifyNonAppleProvider(ipInfo: IpApiResponse): Provider | null {
  const asn = parseAsn(ipInfo.as)
  const text = normalize([ipInfo.isp, ipInfo.org, ipInfo.asname].join(' '))

  // Only hosting: a proxy without hosting is a consumer VPN or relay, whose
  // users are people (VPN by Google is proxy, not hosting, on ip-api).
  if (ipInfo.hosting !== true || hasKeywordMatch(text, GOOGLE_CONSUMER_KEYWORDS))
    return null

  if ((asn && GOOGLE_ASNS.has(asn)) || hasKeywordMatch(text, GOOGLE_KEYWORDS))
    return 'google'

  return null
}

async function parseProviderResult(ip: string, res: IpApiResponse, context: Context | undefined): Promise<InvalidIpInfo> {
  if (res.status !== 'success')
    return { blocked: false, provider: null }

  if (isAppleIpInfo(res))
    return appleTestNetworkInfo(ip, context)

  const provider = classifyNonAppleProvider(res)
  return { blocked: provider !== null, provider }
}

function isInternalOrPrivateIp(ip: string) {
  const lower = ip.toLowerCase()
  if (lower === 'localhost' || lower.startsWith('::1') || lower.startsWith('fc') || lower.startsWith('fd') || lower.startsWith('fe80'))
    return true

  if (lower.startsWith('10.') || lower.startsWith('127.') || lower.startsWith('192.168.') || lower.startsWith('169.254.'))
    return true

  if (!lower.startsWith('172.'))
    return false

  const secondOctetEnd = lower.indexOf('.', 4)
  if (secondOctetEnd === -1)
    return false

  const secondOctet = Number.parseInt(lower.slice(4, secondOctetEnd), 10)
  return secondOctet >= 16 && secondOctet <= 31
}

function connectingAsn(context: Context | undefined) {
  const cf = (context?.req?.raw as { cf?: { asn?: unknown } } | undefined)?.cf
  return typeof cf?.asn === 'number' && cf.asn > 0 ? cf.asn : null
}

/**
 * Cloudflare already knows the network of the connecting IP. A known network
 * that is neither a Google/Apple ASN nor named like one cannot be provider
 * infrastructure, so it needs no ip-api lookup. Replays carry no ASN and
 * still look the IP up.
 */
function isOutsideProviderNetwork(context: Context | undefined) {
  const cf = (context?.req?.raw as { cf?: { asn?: unknown, asOrganization?: unknown } } | undefined)?.cf
  if (typeof cf?.asn !== 'number' || cf.asn <= 0)
    return false
  if (PROVIDER_ASN_NUMBERS.has(cf.asn))
    return false
  const org = normalize(typeof cf.asOrganization === 'string' ? cf.asOrganization : undefined)
  return !hasKeywordMatch(org, GOOGLE_KEYWORDS) && !hasKeywordMatch(org, APPLE_KEYWORDS)
}

function noteIpApiRateLimit(response: Response) {
  const remaining = Number.parseInt(response.headers.get('x-rl') ?? '', 10)
  if (response.status !== 429 && remaining !== 0)
    return
  const ttlSeconds = Number.parseInt(response.headers.get('x-ttl') ?? '', 10)
  ipApiBlockedUntil = now() + (Number.isFinite(ttlSeconds) && ttlSeconds > 0 ? ttlSeconds : IP_API_DEFAULT_BACKOFF_SECONDS) * 1000
}

async function ipapi(ip: string, lang = 'en') {
  ip = ip ?? ''
  lang = lang ?? 'en'

  const langs = ['en', 'de', 'es', 'pt-BR', 'fr', 'ja', 'zh-CN', 'ru']

  if (!langs.includes(lang))
    throw new Error(`unknown language, supported ones are: ${langs.join(', ')}`)

  if (ipApiBlockedUntil > now())
    throw new Error('ipapi error: rate limited, backing off')

  try {
    const response = await fetch(`http://ip-api.com/json/${ip}?lang=${lang}&fields=66842623`)
    noteIpApiRateLimit(response)

    if (!response.ok) {
      await response.text()
      throw new Error(`ipapi error: HTTP ${response.status}`)
    }

    return await response.json() as IpApiResponse
  }
  catch (e) {
    throw new Error(`ipapi error: ${e instanceof Error ? e.message : String(e)}`)
  }
}

function now() {
  return Date.now()
}

function getCachedFromMemory(ip: string) {
  const cached = inMemoryInvalidIpCache.get(ip)
  if (!cached)
    return null

  if (cached.cachedUntil <= now()) {
    inMemoryInvalidIpCache.delete(ip)
    return null
  }

  return cached
}

function setCachedInMemory(ip: string, info: InvalidIpInfo, ttlSeconds = PROVIDER_IP_CACHE_TTL_SECONDS) {
  if (inMemoryInvalidIpCache.has(ip))
    inMemoryInvalidIpCache.delete(ip)

  inMemoryInvalidIpCache.set(ip, {
    ...info,
    cachedUntil: now() + ttlSeconds * 1000,
  })

  while (inMemoryInvalidIpCache.size > PROVIDER_IP_MEMORY_CACHE_MAX_ENTRIES) {
    const oldestIp = inMemoryInvalidIpCache.keys().next().value
    if (!oldestIp)
      break
    inMemoryInvalidIpCache.delete(oldestIp)
  }
}

async function cachedInvalidIpInfo(context: Context | undefined, ip: string) {
  const memoryCached = getCachedFromMemory(ip)
  if (memoryCached) {
    return {
      blocked: memoryCached.blocked,
      provider: memoryCached.provider,
    }
  }

  if (!context)
    return null

  try {
    const helper = new CacheHelper(context)
    const cacheRequest = helper.buildRequest(PROVIDER_IP_CACHE_PATH, { ip })
    const cached = await helper.matchJson<InvalidIpInfo & { cachedUntil?: number }>(cacheRequest)
    if (cached?.provider === undefined)
      return null
    // Keep the TTL it was stored with: a failed lookup stays short-lived.
    const remainingSeconds = typeof cached.cachedUntil === 'number'
      ? Math.floor((cached.cachedUntil - now()) / 1000)
      : PROVIDER_IP_FALLBACK_TTL_SECONDS
    if (remainingSeconds <= 0)
      return null
    const info = { blocked: cached.blocked, provider: cached.provider }
    setCachedInMemory(ip, info, remainingSeconds)
    return info
  }
  catch (error) {
    cloudlog({
      requestId: context.get('requestId'),
      message: 'Provider IP cache read failed in invalids_ip',
      error,
    })
    return null
  }
}

async function storeInvalidIpInfo(context: Context | undefined, ip: string, info: InvalidIpInfo, ttlSeconds = PROVIDER_IP_CACHE_TTL_SECONDS) {
  setCachedInMemory(ip, info, ttlSeconds)
  if (!context)
    return

  try {
    const helper = new CacheHelper(context)
    const cacheRequest = helper.buildRequest(PROVIDER_IP_CACHE_PATH, { ip })
    await helper.putJson(cacheRequest, { ...info, cachedUntil: now() + ttlSeconds * 1000 }, ttlSeconds)
  }
  catch (error) {
    cloudlog({
      requestId: context.get('requestId'),
      message: 'Provider IP cache write failed in invalids_ip',
      error,
    })
  }
}

async function fetchProviderIpInfo(ip: string, context?: Context): Promise<{ info: InvalidIpInfo, failed: boolean }> {
  try {
    const response = await ipapi(ip)
    return { info: await parseProviderResult(ip, response, context), failed: response.status !== 'success' }
  }
  catch (error) {
    cloudlog({
      requestId: context?.get('requestId'),
      message: 'IP provider classification failed in invalids_ip, failing open',
      ip,
      error,
    })
    return { info: { blocked: false, provider: null }, failed: true }
  }
}

function lookupProviderIpInfo(context: Context | undefined, ip: string) {
  const inflightLookups = getInflightLookups(context)
  const existing = inflightLookups?.get(ip)
  if (existing)
    return existing

  const lookup = (async () => {
    const cached = await cachedInvalidIpInfo(context, ip)
    if (cached?.provider !== undefined)
      return cached

    const { info, failed } = await fetchProviderIpInfo(ip, context)
    // A failed lookup fails open, briefly, so a provider IP is not let through for a day.
    const ttlSeconds = failed ? PROVIDER_IP_FALLBACK_TTL_SECONDS : PROVIDER_IP_CACHE_TTL_SECONDS
    await storeInvalidIpInfo(context, ip, info, ttlSeconds)
    return info
  })()

  inflightLookups?.set(ip, lookup)
  void lookup.finally(() => {
    inflightLookups?.delete(ip)
  })

  return lookup
}

export async function invalidIpInfo(ip: string, context?: Context): Promise<InvalidIpInfo> {
  if (!ip)
    return { blocked: false, provider: null }

  if (isInternalOrPrivateIp(ip))
    return { blocked: false, provider: null }

  if (isOutsideProviderNetwork(context))
    return { blocked: false, provider: null }

  // Apple is decided by network alone: no ip-api lookup.
  const asn = connectingAsn(context)
  if (asn !== null && APPLE_ASN_NUMBERS.has(asn))
    return appleTestNetworkInfo(ip, context)

  return lookupProviderIpInfo(context, ip).catch(() => ({ blocked: false, provider: null }))
}

export async function invalidIp(ip: string, context?: Context) {
  const result = await invalidIpInfo(ip, context)
  return result.blocked
}

export async function invalidIps(ips: string[], context?: Context) {
  for (const ip of ips) {
    const result = await invalidIpInfo(ip, context)
    if (result.blocked)
      return true
  }
  return false
}
