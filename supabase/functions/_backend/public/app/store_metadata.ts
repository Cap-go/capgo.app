import type { Context } from 'hono'
import type { MiddlewareKeyVariables } from '../../utils/hono.ts'
import { quickError } from '../../utils/hono.ts'
import { cloudlog, serializeError } from '../../utils/logging.ts'

export interface FetchStoreMetadataBody {
  url?: string
}

interface AppleLookupResult {
  trackName?: string
  artworkUrl512?: string
  artworkUrl100?: string
  bundleId?: string
  screenshotUrls?: string[]
}

const APPLE_LOOKUP_TIMEOUT_MS = 5_000
const STORE_ICON_FETCH_TIMEOUT_MS = 5_000
const MAX_STORE_ICON_BYTES = 5 * 1024 * 1024
const ALLOWED_STORE_HOSTS = new Set([
  'apps.apple.com',
  'itunes.apple.com',
  'play.google.com',
  'play-lh.googleusercontent.com',
  'play.googleusercontent.com',
])
const ALLOWED_STORE_ICON_HOSTS = new Set([
  'play-lh.googleusercontent.com',
  'play.googleusercontent.com',
])
const APPLE_STORE_ICON_HOST_PATTERN = /^[a-z0-9-]+\.mzstatic\.com$/

export function isAllowedStoreIconUrl(rawUrl: string): boolean {
  try {
    const parsedUrl = new URL(rawUrl)
    if (parsedUrl.protocol !== 'https:' || parsedUrl.username || parsedUrl.password || parsedUrl.port)
      return false
    const host = parsedUrl.hostname.replace(/\.$/, '').toLowerCase()
    return ALLOWED_STORE_ICON_HOSTS.has(host) || APPLE_STORE_ICON_HOST_PATTERN.test(host)
  }
  catch {
    return false
  }
}

function uint8ArrayToBase64(bytes: Uint8Array) {
  let binary = ''
  const chunkSize = 0x8000

  for (let index = 0; index < bytes.length; index += chunkSize) {
    const chunk = bytes.subarray(index, index + chunkSize)
    binary += String.fromCodePoint(...chunk)
  }

  return btoa(binary)
}

async function fetchIconDataUrl(iconUrl: string | null) {
  if (!iconUrl || !isAllowedStoreIconUrl(iconUrl))
    return null

  const controller = new AbortController()
  const timeoutId = setTimeout(() => controller.abort(), STORE_ICON_FETCH_TIMEOUT_MS)
  try {
    const response = await fetch(iconUrl, {
      headers: {
        'user-agent': 'Mozilla/5.0 (compatible; CapgoOnboardingBot/1.0)',
        'accept-language': 'en-US,en;q=0.9',
      },
      // Workers only supports follow or manual. Reject redirects via response.ok below.
      redirect: 'manual',
      signal: controller.signal,
    })

    if (!response.ok)
      return null

    const contentType = response.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase() ?? ''
    if (!contentType.startsWith('image/'))
      return null

    const declaredLength = Number(response.headers.get('content-length'))
    if (Number.isFinite(declaredLength) && declaredLength > MAX_STORE_ICON_BYTES)
      return null

    const bytes = new Uint8Array(await response.arrayBuffer())
    if (bytes.byteLength === 0 || bytes.byteLength > MAX_STORE_ICON_BYTES)
      return null

    return `data:${contentType};base64,${uint8ArrayToBase64(bytes)}`
  }
  catch {
    return null
  }
  finally {
    clearTimeout(timeoutId)
  }
}

function assertAllowedStoreUrl(rawUrl: string) {
  const parsedUrl = new URL(rawUrl)

  if (parsedUrl.protocol !== 'https:' || !ALLOWED_STORE_HOSTS.has(parsedUrl.hostname.toLowerCase()))
    throw quickError(400, 'invalid_url', 'Only official App Store and Google Play URLs are allowed', { url: rawUrl })

  return parsedUrl
}

function extractAndroidAppId(url: URL) {
  const host = url.hostname.toLowerCase()
  if (host !== 'play.google.com') {
    return null
  }

  const appId = url.searchParams.get('id')?.trim()
  return appId || null
}

function extractAppleStoreId(url: URL) {
  const host = url.hostname.toLowerCase()
  if (host !== 'apps.apple.com') {
    return null
  }

  const match = /\/id(\d+)(?:[/?#]|$)/i.exec(url.pathname)
  return match?.[1] ?? null
}

function extractAppleStoreCountry(url: URL) {
  if (url.hostname.toLowerCase() !== 'apps.apple.com')
    return null

  const match = /^\/([a-z]{2})(?:\/|$)/i.exec(url.pathname)
  return match?.[1]?.toLowerCase() ?? null
}

async function fetchAppleLookupMetadata(c: Context<MiddlewareKeyVariables>, storeId: string, storeCountry: string | null) {
  const lookupCountries = storeCountry ? [storeCountry, null] : [null]

  for (const country of lookupCountries) {
    const lookupUrl = new URL('https://itunes.apple.com/lookup')
    lookupUrl.searchParams.set('id', storeId)
    if (country)
      lookupUrl.searchParams.set('country', country)

    try {
      const response = await fetch(lookupUrl.toString(), {
        headers: {
          'user-agent': 'Mozilla/5.0 (compatible; CapgoOnboardingBot/1.0)',
          'accept-language': 'en-US,en;q=0.9',
        },
        signal: AbortSignal.timeout(APPLE_LOOKUP_TIMEOUT_MS),
      })
      if (!response.ok) {
        cloudlog({
          requestId: c.get('requestId'),
          message: 'Apple store lookup failed',
          country: country ?? 'default',
          status: response.status,
        })
        continue
      }

      const data = await response.json() as { results?: AppleLookupResult[] }
      const result = data.results?.find(item => item.bundleId?.trim()) ?? null
      cloudlog({
        requestId: c.get('requestId'),
        message: 'Apple store lookup completed',
        country: country ?? 'default',
        resultCount: data.results?.length ?? 0,
        hasBundleId: Boolean(result),
      })
      if (result)
        return result
    }
    catch (error) {
      cloudlog({
        requestId: c.get('requestId'),
        message: 'Apple store lookup errored',
        country: country ?? 'default',
        error: serializeError(error),
      })
    }
  }

  return null
}

export function extractMetaTag(html: string, name: string) {
  const patterns = [
    new RegExp(`<meta[^>]+property=["']${name}["'][^>]+content=["']([^"']+)["']`, 'i'),
    new RegExp(`<meta[^>]+content=["']([^"']+)["'][^>]+property=["']${name}["']`, 'i'),
    new RegExp(`<meta[^>]+name=["']${name}["'][^>]+content=["']([^"']+)["']`, 'i'),
    new RegExp(`<meta[^>]+content=["']([^"']+)["'][^>]+name=["']${name}["']`, 'i'),
  ]

  for (const pattern of patterns) {
    const match = pattern.exec(html)
    if (match?.[1])
      return decodeHtml(match[1])
  }

  return ''
}

export function extractTitle(html: string) {
  const titleMatch = /<title[^>]*>([^<]+)<\/title>/i.exec(html)
  return titleMatch?.[1] ? decodeHtml(titleMatch[1]) : ''
}

function decodeHtml(value: string) {
  return value
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, '\'')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&')
}

export function normalizeStoreName(name: string, url: URL) {
  const trimmed = name.trim()
  const host = url.hostname.toLowerCase()

  if (host === 'play.google.com') {
    return trimmed
      .replace(/[ \t]*[-|:][ \t]*Apps on Google Play[ \t]*$/gi, '')
      .replace(/[ \t]*[-|:][ \t]*Google Play[ \t]*$/gi, '')
      .trim()
  }

  return trimmed
}

export async function fetchStoreMetadata(c: Context<MiddlewareKeyVariables>, body: FetchStoreMetadataBody): Promise<Response> {
  if (!body.url) {
    throw quickError(400, 'missing_url', 'Missing store URL')
  }

  let parsedUrl: URL
  try {
    parsedUrl = assertAllowedStoreUrl(body.url)
  }
  catch {
    throw quickError(400, 'invalid_url', 'Invalid store URL', { url: body.url })
  }

  const response = await fetch(parsedUrl.toString(), {
    headers: {
      'user-agent': 'Mozilla/5.0 (compatible; CapgoOnboardingBot/1.0)',
      'accept-language': 'en-US,en;q=0.9',
    },
  })

  if (!response.ok) {
    throw quickError(400, 'cannot_fetch_store_metadata', 'Unable to fetch store metadata', {
      status: response.status,
      url: parsedUrl.toString(),
    })
  }

  const html = await response.text()
  const scrapedName = extractMetaTag(html, 'og:title') || extractMetaTag(html, 'twitter:title') || extractTitle(html)
  const scrapedIconUrl = extractMetaTag(html, 'og:image') || extractMetaTag(html, 'twitter:image')
  const android_app_id = extractAndroidAppId(parsedUrl)
  const appleStoreId = extractAppleStoreId(parsedUrl)
  const appleStoreCountry = extractAppleStoreCountry(parsedUrl)
  const appleLookup = appleStoreId ? await fetchAppleLookupMetadata(c, appleStoreId, appleStoreCountry) : null
  const app_id_lookup_failed = Boolean(appleStoreId && !appleLookup)
  const ios_bundle_id = appleLookup?.bundleId?.trim() || null
  const screenshot_url = appleLookup?.screenshotUrls?.[0]?.trim() || null
  const app_id = android_app_id || ios_bundle_id
  const name = appleLookup?.trackName?.trim() || normalizeStoreName(scrapedName, parsedUrl)
  const icon_url = appleLookup?.artworkUrl512?.trim() || appleLookup?.artworkUrl100?.trim() || scrapedIconUrl
  const icon_data_url = await fetchIconDataUrl(icon_url)

  return c.json({
    status: 'ok',
    name,
    icon_url,
    icon_data_url,
    screenshot_url,
    app_id,
    app_id_lookup_failed,
    android_app_id,
    ios_bundle_id,
    url: parsedUrl.toString(),
  })
}
