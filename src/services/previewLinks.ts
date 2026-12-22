export interface ChannelPreviewLink {
  type: 'channel'
  appId: string
  channelId?: number
  channelName: string
  payloadUrl?: string
  previewBaseDomain?: string
}

export interface BundlePreviewLink {
  type: 'bundle'
  appId?: string
  versionId?: number
  payloadUrl?: string
  previewBaseDomain?: string
}

export type PreviewDeepLink = ChannelPreviewLink | BundlePreviewLink

const CHANNEL_PREVIEW_PATH = '/preview/channel'
const BUNDLE_PREVIEW_PATH = '/preview/bundle'
const CHANNEL_PREVIEW_SCHEME_URL = 'capgo://preview/channel'
const BUNDLE_PREVIEW_SCHEME_URL = 'capgo://preview/bundle'
const DEFAULT_PUBLIC_PREVIEW_ORIGIN = 'https://console.capgo.app'
const LOCAL_PREVIEW_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]'])
export const NATIVE_CONFIRMED_PREVIEW_PARAM = 'nativeConfirmedPreview'

function parseUrl(value: string): URL | null {
  try {
    return new URL(value.trim())
  }
  catch {
    return null
  }
}

const PREVIEW_ENV_HOST_RE = /^console\.(dev|development|preprod|staging)\.capgo\.app$/i

function isPublicCapgoPreviewHost(hostname: string) {
  const normalizedHostname = hostname.toLowerCase()
  return normalizedHostname === 'web.capgo.app'
    || normalizedHostname === 'console.capgo.app'
    || PREVIEW_ENV_HOST_RE.test(normalizedHostname)
}

function resolvePreviewBaseDomain(originOrHost?: string): string {
  if (!originOrHost)
    return 'capgo.app'

  const parsed = parseUrl(originOrHost)
  const hostname = (parsed ? parsed.hostname : originOrHost).toLowerCase()
  const match = hostname.match(PREVIEW_ENV_HOST_RE)
  if (match) {
    const env = match[1].toLowerCase() === 'development' ? 'dev' : match[1].toLowerCase()
    return `${env}.capgo.app`
  }

  return 'capgo.app'
}

function isAllowedWebPreviewHost(hostname: string) {
  const normalizedHostname = hostname.toLowerCase()
  return LOCAL_PREVIEW_HOSTS.has(normalizedHostname)
    || isPublicCapgoPreviewHost(normalizedHostname)
}

function normalizeWebPreviewOrigin(origin?: string): string | undefined {
  if (!origin)
    return undefined

  const parsed = parseUrl(origin)
  if (!parsed)
    return undefined

  if (parsed.protocol === 'https:' && isAllowedWebPreviewHost(parsed.hostname))
    return parsed.origin

  if (parsed.protocol === 'http:' && LOCAL_PREVIEW_HOSTS.has(parsed.hostname.toLowerCase()))
    return parsed.origin

  return undefined
}

export function resolvePreviewLinkOrigin(options: {
  isNativePlatform?: boolean
  locationOrigin?: string
  configuredAppUrl?: string
} = {}): string | undefined {
  const configuredUrl = options.configuredAppUrl ? parseUrl(options.configuredAppUrl) : null
  const publicConfiguredOrigin = configuredUrl
    && configuredUrl.protocol === 'https:'
    && isPublicCapgoPreviewHost(configuredUrl.hostname)
    ? configuredUrl.origin
    : undefined

  if (options.isNativePlatform) {
    if (publicConfiguredOrigin)
      return publicConfiguredOrigin

    if (configuredUrl && !LOCAL_PREVIEW_HOSTS.has(configuredUrl.hostname.toLowerCase()))
      return undefined

    return DEFAULT_PUBLIC_PREVIEW_ORIGIN
  }

  return normalizeWebPreviewOrigin(options.locationOrigin) ?? publicConfiguredOrigin
}

function isPreviewLinkOriginAllowed(url: URL) {
  if (url.protocol === 'capgo:')
    return true

  if (url.protocol === 'https:')
    return isAllowedWebPreviewHost(url.hostname)

  if (url.protocol === 'http:' || url.protocol === 'capacitor:')
    return LOCAL_PREVIEW_HOSTS.has(url.hostname.toLowerCase())

  return false
}

function rawHttpPathname(rawValue: string) {
  const trimmed = rawValue.trim()
  const match = trimmed.match(/^[a-z][a-z\d+.-]*:\/\/[^/?#]*/i)
  if (!match)
    return null

  const rest = trimmed.slice(match[0].length)
  const end = rest.search(/[?#]/)
  return end === -1 ? rest : rest.slice(0, end)
}

function rawCapgoAuthorityPath(value: string) {
  const trimmed = value.trim()
  const standardMatch = trimmed.match(/^capgo:\/\/([^/?#]*)([^?#]*)/i)
  if (standardMatch) {
    return {
      host: standardMatch[1] ?? '',
      path: standardMatch[2] ?? '',
    }
  }

  const slashMatch = trimmed.match(/^capgo:\/([^?#]+)/i)
  if (!slashMatch)
    return null

  const authorityPath = slashMatch[1] ?? ''
  const slashIndex = authorityPath.indexOf('/')
  if (slashIndex === -1)
    return { host: authorityPath, path: '' }

  return {
    host: authorityPath.slice(0, slashIndex),
    path: authorityPath.slice(slashIndex),
  }
}

function decodePreviewPathSegment(segment: string) {
  try {
    return decodeURIComponent(segment)
  }
  catch {
    return segment
  }
}

function expandPreviewPathParts(decodedSegment: string) {
  return decodedSegment.split(/[/\\]+/).filter(Boolean)
}

export function previewRawPathHasSensitiveEncoding(rawPath: string) {
  if (!rawPath)
    return false

  if (/\\/.test(rawPath))
    return true

  if (/%2f/i.test(rawPath) || /%2e/i.test(rawPath) || /%5c/i.test(rawPath))
    return true

  if (/(?:^|\/)\.(?:\/|$)/.test(rawPath))
    return true

  if (/(?:^|\/)\.\.(?:\/|$)/.test(rawPath))
    return true

  return false
}

export function normalizePreviewPath(rawPath: string) {
  const collapsed = rawPath.replace(/[/\\]+/g, '/').replace(/\/+/g, '/')
  const trailingSlash = collapsed.length > 1 && collapsed.endsWith('/') ? '/' : ''
  const segments = collapsed.split('/').filter(Boolean)
  const resolved: string[] = []

  for (const segment of segments) {
    const decoded = decodePreviewPathSegment(segment)
    for (const part of expandPreviewPathParts(decoded)) {
      if (part === '.')
        continue

      if (part === '..') {
        if (resolved.length === 0)
          return null
        resolved.pop()
        continue
      }

      resolved.push(part)
    }
  }

  return `/${resolved.join('/')}${trailingSlash}`
}

export function isCanonicalPreviewPath(normalizedPath: string | null) {
  return normalizedPath === CHANNEL_PREVIEW_PATH || normalizedPath === BUNDLE_PREVIEW_PATH
}

function rawCapgoAuthorityPathString(rawValue: string) {
  const authorityPath = rawCapgoAuthorityPath(rawValue)
  if (!authorityPath)
    return null

  return authorityPath.host
    ? `/${authorityPath.host}${authorityPath.path}`
    : (authorityPath.path || '/')
}

export function previewLinkRawPathHasSensitiveEncoding(rawValue: string) {
  const url = parseUrl(rawValue)
  if (!url)
    return false

  if (url.protocol === 'capgo:') {
    const rawPath = rawCapgoAuthorityPathString(rawValue)
    return rawPath ? previewRawPathHasSensitiveEncoding(rawPath) : false
  }

  const rawPath = rawHttpPathname(rawValue) ?? url.pathname
  return previewRawPathHasSensitiveEncoding(rawPath)
}

function getPreviewPath(url: URL, rawValue?: string) {
  if (url.protocol === 'capgo:') {
    const authorityPath = rawCapgoAuthorityPath(rawValue ?? url.toString())
    const rawHost = authorityPath?.host ?? ''
    const host = rawHost.includes(':') || rawHost.includes('@')
      ? url.hostname
      : (rawHost || url.hostname)
    const hostPath = authorityPath
      ? (host
          ? `/${host}${authorityPath.path}`
          : authorityPath.path || '/')
      : (url.hostname ? `/${url.hostname}${url.pathname}` : url.pathname)
    return normalizePreviewPath(hostPath)
  }

  const rawPath = rawHttpPathname(rawValue ?? url.toString())
  return normalizePreviewPath(rawPath || url.pathname)
}

function getTrimmedParam(url: URL, ...names: string[]) {
  for (const name of names) {
    const value = url.searchParams.get(name)?.trim()
    if (value)
      return value
  }
  return undefined
}

function parseSafeIntegerParam(url: URL, names: string[], options: { min: number }) {
  const value = getTrimmedParam(url, ...names)
  if (!value || !/^\d+$/.test(value))
    return undefined

  const parsed = Number.parseInt(value, 10)
  if (!Number.isSafeInteger(parsed) || parsed < options.min)
    return undefined

  return parsed
}

function getHttpUrlParam(url: URL, ...names: string[]) {
  for (const name of names) {
    const value = url.searchParams.get(name)?.trim()
    const parsed = value ? parseUrl(value) : null
    if (parsed && (parsed.protocol === 'https:' || parsed.protocol === 'http:'))
      return parsed.toString()
  }
  return undefined
}

export function buildChannelPreviewDeepLink(options: {
  appId: string
  channelId?: number
  channelName: string
  payloadUrl?: string
  origin?: string
}) {
  const normalizedOrigin = normalizeWebPreviewOrigin(options.origin)
  const url = normalizedOrigin
    ? new URL(CHANNEL_PREVIEW_PATH, normalizedOrigin)
    : new URL(CHANNEL_PREVIEW_SCHEME_URL)
  url.searchParams.set('appId', options.appId)
  url.searchParams.set('channel', options.channelName)
  if (typeof options.channelId === 'number')
    url.searchParams.set('channelId', String(options.channelId))
  if (options.payloadUrl)
    url.searchParams.set('url', options.payloadUrl)
  return url.toString()
}

export function buildBundlePreviewDeepLink(options: {
  appId?: string
  versionId?: number
  payloadUrl?: string
  origin?: string
}) {
  const normalizedOrigin = normalizeWebPreviewOrigin(options.origin)
  const url = normalizedOrigin
    ? new URL(BUNDLE_PREVIEW_PATH, normalizedOrigin)
    : new URL(BUNDLE_PREVIEW_SCHEME_URL)
  if (options.payloadUrl)
    url.searchParams.set('url', options.payloadUrl)
  if (options.appId)
    url.searchParams.set('appId', options.appId)
  if (typeof options.versionId === 'number')
    url.searchParams.set('versionId', String(options.versionId))
  return url.toString()
}

export function canonicalizePreviewLink(
  value: string,
  options: {
    isNativePlatform?: boolean
    locationOrigin?: string
    configuredAppUrl?: string
  } = {},
) {
  const parsed = parsePreviewDeepLink(value)
  if (!parsed)
    return value

  const origin = resolvePreviewLinkOrigin(options)
  const canonical = parsed.type === 'channel'
    ? buildChannelPreviewDeepLink({
        appId: parsed.appId,
        channelId: parsed.channelId,
        channelName: parsed.channelName,
        origin,
        payloadUrl: parsed.payloadUrl,
      })
    : buildBundlePreviewDeepLink({
        appId: parsed.appId,
        origin,
        payloadUrl: parsed.payloadUrl,
        versionId: parsed.versionId,
      })

  return canonical
}

export function parsePreviewDeepLink(value: string): PreviewDeepLink | null {
  const url = parseUrl(value)
  if (!url)
    return null

  if (!isPreviewLinkOriginAllowed(url))
    return null

  const previewPath = getPreviewPath(url, value)
  if (!isCanonicalPreviewPath(previewPath))
    return null

  const payloadUrl = getHttpUrlParam(url, 'url', 'payloadUrl')
  const resolvedBaseDomain = url.protocol === 'https:' ? resolvePreviewBaseDomain(url.hostname) : 'capgo.app'
  const previewBaseDomain = resolvedBaseDomain !== 'capgo.app' ? resolvedBaseDomain : undefined
  if (previewPath === BUNDLE_PREVIEW_PATH) {
    const parsedVersionId = parseSafeIntegerParam(url, ['versionId', 'bundleId'], { min: 0 })
    const appId = getTrimmedParam(url, 'appId', 'app')
    if (!payloadUrl && (!appId || typeof parsedVersionId !== 'number'))
      return null

    return {
      type: 'bundle',
      appId,
      payloadUrl,
      ...(previewBaseDomain ? { previewBaseDomain } : {}),
      versionId: parsedVersionId,
    }
  }

  const appId = getTrimmedParam(url, 'appId', 'app')
  const channelName = getTrimmedParam(url, 'channel', 'channelName')
  const channelId = parseSafeIntegerParam(url, ['channelId'], { min: 1 })

  if (!appId || !channelName)
    return null

  return {
    type: 'channel',
    appId,
    channelId,
    channelName,
    payloadUrl,
    ...(previewBaseDomain ? { previewBaseDomain } : {}),
  }
}

const BARE_HOST_URL_RE = /^(?:localhost|[a-z\d-]+(?:\.[a-z\d-]+)+)(?::\d+)?(?:[/?#][^\r\n"'<>`]*)?$/i
const EMBEDDED_SCHEME_AFTER_SPACE_RE = /\s\S*:\/\//

function isStandaloneSupportedUrl(value: string) {
  if (!value || /[\r\n]/.test(value))
    return false

  // If whitespace is followed by another scheme (e.g. "See https://... then capgo://..."),
  // treat the input as surrounding prose so the link extractor can pick the right URL.
  if (EMBEDDED_SCHEME_AFTER_SPACE_RE.test(value))
    return false

  const hasWhitespace = /\s/.test(value)
  if (hasWhitespace) {
    // If the leading token is already a structured preview deep link (e.g.
    // "https://console.capgo.app/preview/bundle?... please open"), do not treat
    // trailing prose as part of the URL.
    const firstToken = value.split(/\s/, 1)[0]
    if (parsePreviewDeepLink(firstToken))
      return false
  }

  const parsed = parseUrl(value)
  if (parsed && (parsed.protocol === 'capgo:' || parsed.protocol === 'capacitor:' || parsed.protocol === 'https:' || parsed.protocol === 'http:')) {
    if (!hasWhitespace)
      return true
    return (parsed.protocol === 'https:' || parsed.protocol === 'http:') && !/\s["'<>`([]/.test(value)
  }

  if (BARE_HOST_URL_RE.test(value))
    return parseUrl(`https://${value}`) !== null

  return false
}

function matchBoundedUrl(value: string, pattern: RegExp) {
  const match = value.match(pattern)
  return match ? match[1] : null
}

/**
 * Normalize a scanned QR payload into a single URL. Scanners and QR generators
 * can wrap the link in whitespace, quotes, angle brackets, markdown, or extra
 * text ("Open: capgo://..."), which made valid preview links fail to parse.
 */
export function normalizeScannedPreviewValue(value: string) {
  const trimmed = value.replace(/[\u200B-\u200D\uFEFF]/g, '').trim()
  // Keep complete standalone URLs (including scheme-less bare-host URLs and
  // HTTP(S) URLs containing embedded query parameters) verbatim before
  // attempting to extract a link from surrounding prose.
  if (isStandaloneSupportedUrl(trimmed))
    return trimmed

  // A capgo:// link wins over any earlier https:// URL in surrounding prose.
  // Match capacitor:// at a token boundary so an embedded query param like
  // `?returnTo=capacitor://...` inside an HTTP URL is not extracted by mistake.
  const extracted = matchBoundedUrl(trimmed, /(?:^|[\s"'<>`([])(capgo:\/\/[^\s"'<>`]+)/i)
    ?? matchBoundedUrl(trimmed, /(?:^|[\s"'<>`([])(capacitor:\/\/[^\s"'<>`]+)/i)
    ?? matchBoundedUrl(trimmed, /(?:^|[\s"'<>`([])(https?:\/\/[^\s"'<>`]+)/i)
    ?? trimmed.match(/capgo:\/\/[^\s"'<>`]+/i)?.[0]
    ?? trimmed.match(/https?:\/\/[^\s"'<>`]+/i)?.[0]
  if (!extracted)
    return trimmed
  // A clean payload is kept verbatim: channel names may legitimately end in "."
  if (extracted === trimmed)
    return trimmed

  // Wrapped in text: drop sentence punctuation and closers that are not part of the URL.
  let url = extracted
  for (;;) {
    const last = url[url.length - 1]
    if (last && '.,;:!?'.includes(last)) {
      url = url.slice(0, -1)
      continue
    }
    if (last === ')' && url.split('(').length < url.split(')').length) {
      url = url.slice(0, -1)
      continue
    }
    if (last === ']' && url.split('[').length < url.split(']').length) {
      url = url.slice(0, -1)
      continue
    }
    return url
  }
}

export function stripNativeConfirmedPreviewParam(value: string) {
  const trimmed = value.trim()
  const queryStart = trimmed.indexOf('?')
  if (queryStart === -1)
    return value

  const hashStart = trimmed.indexOf('#', queryStart + 1)
  const pathPart = trimmed.slice(0, queryStart)
  const query = trimmed.slice(queryStart + 1, hashStart === -1 ? undefined : hashStart)
  const hash = hashStart === -1 ? '' : trimmed.slice(hashStart)
  const kept: string[] = []

  for (const part of query.split('&')) {
    if (!part)
      continue

    const equalsIndex = part.indexOf('=')
    const rawName = equalsIndex === -1 ? part : part.slice(0, equalsIndex)
    if (rawName === NATIVE_CONFIRMED_PREVIEW_PARAM)
      continue

    kept.push(part)
  }

  if (kept.length === 0)
    return `${pathPart}${hash}`

  return `${pathPart}?${kept.join('&')}${hash}`
}

function rawQueryHasLiteralParam(rawValue: string, paramName: string, expectedValue: string) {
  const queryStart = rawValue.indexOf('?')
  if (queryStart === -1)
    return false

  const hashStart = rawValue.indexOf('#', queryStart + 1)
  const query = rawValue.slice(queryStart + 1, hashStart === -1 ? undefined : hashStart)
  for (const part of query.split('&')) {
    if (!part)
      continue

    const equalsIndex = part.indexOf('=')
    const rawName = equalsIndex === -1 ? part : part.slice(0, equalsIndex)
    if (rawName !== paramName)
      continue

    const rawValuePart = equalsIndex === -1 ? '' : part.slice(equalsIndex + 1)
    try {
      if (decodeURIComponent(rawValuePart.replace(/\+/g, ' ')) === expectedValue)
        return true
    }
    catch {
      if (rawValuePart === expectedValue)
        return true
    }
  }

  return false
}

export function rawUrlClaimsNativeConfirmedPreview(value: string) {
  const trimmed = value.trim()
  if (!rawQueryHasLiteralParam(trimmed, NATIVE_CONFIRMED_PREVIEW_PARAM, '1'))
    return false

  const url = parseUrl(trimmed)
  return url?.searchParams.get(NATIVE_CONFIRMED_PREVIEW_PARAM) === '1'
}

export function buildDeferredPreviewInstallReferrerUrl(value: string) {
  const previewLink = parsePreviewDeepLink(value)
  const url = parseUrl(value)
  if (!previewLink || !url || (url.protocol !== 'https:' && url.protocol !== 'http:'))
    return undefined

  const previewPath = getPreviewPath(url, value)
  if (!previewPath)
    return undefined

  const referrerUrl = new URL(previewPath, url.origin)
  if (previewLink.type === 'channel') {
    referrerUrl.searchParams.set('appId', previewLink.appId)
    referrerUrl.searchParams.set('channel', previewLink.channelName)
    if (typeof previewLink.channelId === 'number')
      referrerUrl.searchParams.set('channelId', String(previewLink.channelId))
    return referrerUrl.toString()
  }

  if (!previewLink.appId || typeof previewLink.versionId !== 'number')
    return undefined

  referrerUrl.searchParams.set('appId', previewLink.appId)
  referrerUrl.searchParams.set('versionId', String(previewLink.versionId))
  return referrerUrl.toString()
}

const DEFERRED_PREVIEW_REFERRER_KEYS = ['capgo_preview', 'preview']

function tryDecodeURIComponent(value: string) {
  try {
    return decodeURIComponent(value)
  }
  catch {
    return undefined
  }
}

function getReferrerCandidates(referrer?: string) {
  const trimmedReferrer = referrer?.trim()
  if (!trimmedReferrer)
    return []

  const referrerCandidates = new Set<string>([trimmedReferrer])
  const decodedReferrer = tryDecodeURIComponent(trimmedReferrer)
  if (decodedReferrer)
    referrerCandidates.add(decodedReferrer)
  return [...referrerCandidates]
}

function validatedPreviewLink(value: string | null) {
  const trimmedValue = value?.trim()
  if (!trimmedValue)
    return undefined

  return [trimmedValue, tryDecodeURIComponent(trimmedValue)]
    .find((candidate): candidate is string => !!candidate && !!parsePreviewDeepLink(candidate))
}

function previewLinkFromReferrerParams(candidate: string) {
  const params = new URLSearchParams(candidate)
  for (const key of DEFERRED_PREVIEW_REFERRER_KEYS) {
    const previewLink = validatedPreviewLink(params.get(key))
    if (previewLink)
      return previewLink
  }

  return undefined
}

export function previewLinkFromInstallReferrer(referrer?: string) {
  for (const candidate of getReferrerCandidates(referrer)) {
    const previewLink = validatedPreviewLink(candidate) ?? previewLinkFromReferrerParams(candidate)
    if (previewLink)
      return previewLink
  }

  return undefined
}

export function parseChannelPreviewDeepLink(value: string): ChannelPreviewLink | null {
  const previewLink = parsePreviewDeepLink(value)
  return previewLink?.type === 'channel' ? previewLink : null
}

export function buildChannelPreviewLatestOptions(previewLink: ChannelPreviewLink) {
  return {
    appId: previewLink.appId,
    channel: previewLink.channelName,
    preview: true,
  }
}
