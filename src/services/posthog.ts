// @ts-nocheck
import { shouldSuppressPostHogExceptionEvent } from '~/services/staleAssetErrors'
import { isLocal } from '~/services/console'

const POSTHOG_URL_PROPERTY_KEY_SET = new Set([
  '$current_url',
  '$initial_current_url',
  '$initial_referrer',
  '$referrer',
  '$prev_pageview_pathname',
  '$pathname',
  'current_url',
  'url',
  'href',
  'src',
])

const HAS_QUERY_OR_HASH_CHAR_RE = /[?&#]/
const SENSITIVE_PARAM_HINT_RE = /token|code|expires_|invite|recovery|%[0-9a-f]{2}/i
const SENSITIVE_OR_NESTED_URL_PARAM_HINT_RE = /token|code|expires_|invite|recovery|[?&](?:return_|redirect_)?to=|%[0-9a-f]{2}/i

const SENSITIVE_POSTHOG_QUERY_PARAM_NAMES = new Set([
  'access_token',
  'refresh_token',
  'token',
  'token_hash',
  'code',
  'provider_token',
  'provider_refresh_token',
  'id_token',
  'expires_at',
  'expires_in',
  'claim_attempt_token',
])

const POSTHOG_NESTED_URL_QUERY_PARAM_NAMES = new Set([
  'to',
  'return_to',
  'redirect_to',
])

/** Console routes that receive auth tokens in query or hash, not in path segments. */
export const POSTHOG_AUTH_TOKEN_ROUTES = [
  '/login',
  '/login-cli',
  '/register',
  '/forgot_password',
  '/resend_email',
  '/confirm-signup',
  '/sso-callback',
  '/invitation',
  '/oauth/authorize',
  '/agent/claim',
  '/connect',
  '/mcp',
]

function isInvitationTokenKey(value: string): boolean {
  try {
    return decodeURIComponent(value.replace(/\+/g, ' ')).toLowerCase().includes('invite_magic_string')
  }
  catch {
    return value.toLowerCase().includes('invite_magic_string')
  }
}

function shouldRemovePostHogQueryParamValue(key: string, value: string): boolean {
  const normalizedKey = key.toLowerCase()
  if (normalizedKey === 'type' && value.toLowerCase() === 'recovery')
    return true
  return false
}

function shouldRemovePostHogQueryParam(key: string, values: string[]): boolean {
  const normalizedKey = key.toLowerCase()
  if (SENSITIVE_POSTHOG_QUERY_PARAM_NAMES.has(normalizedKey))
    return true
  if (isInvitationTokenKey(key))
    return true
  return values.some(value => shouldRemovePostHogQueryParamValue(key, value))
}

function isHttpUrlString(value: string): boolean {
  return /^https?:\/\//i.test(value)
}

function hasNonHttpUrlScheme(value: string): boolean {
  return /^[a-z][a-z\d+.-]*:/i.test(value) && !isHttpUrlString(value)
}

/** Query/hash param stripping without URL parsing or nested sanitizePostHogUrl calls. */
function stripSensitiveParamsFromUrlStringPlain(value: string): string {
  const withoutFragment = value.split('#')[0] ?? value
  const hadFragment = withoutFragment !== value

  let sanitized = withoutFragment
  let removedParam = false
  sanitized = sanitized.replace(/([?&])([^=&#]+)(?:=([^&#]*))?/g, (match, _separator, key, rawValue = '') => {
    if (!shouldRemovePostHogQueryParam(key, [rawValue]))
      return match
    removedParam = true
    return ''
  })
  sanitized = sanitized.replace(/[?&]+$/, '')
  sanitized = sanitized.replace(/\?&/, '?')

  if (removedParam || hadFragment)
    return sanitized
  return value
}

function looksLikeConsoleUrlString(key: string, value: string): boolean {
  if (POSTHOG_URL_PROPERTY_KEY_SET.has(key))
    return true
  if (isHttpUrlString(value))
    return true
  if (value.startsWith('/') && (value.includes('?') || value.includes('#')))
    return true
  return false
}

function encodeNestedRedirectQueryValue(sanitized: string, originalEncoded: string): string {
  if (/%2[fF]/.test(originalEncoded))
    return encodeURIComponent(sanitized)
  return sanitized
}

function decodeNestedRedirectQueryValue(rawValue: string): string {
  if (!/%[0-9a-f]{2}/i.test(rawValue))
    return rawValue

  try {
    return decodeURIComponent(rawValue.replace(/\+/g, ' '))
  }
  catch {
    return rawValue
  }
}

function sanitizeNestedRedirectQueryValue(rawValue: string, depth: number): string {
  if (depth > 2)
    return rawValue

  const decoded = decodeNestedRedirectQueryValue(rawValue)
  let candidate = decoded
  if (!candidate.startsWith('/') && !isHttpUrlString(candidate)) {
    if (rawValue.startsWith('/') || isHttpUrlString(rawValue))
      candidate = rawValue
    else
      return rawValue
  }

  const sanitized = sanitizePostHogUrl(candidate)
  if (sanitized === candidate)
    return rawValue

  return encodeNestedRedirectQueryValue(sanitized, rawValue)
}

function sanitizePostHogUrlSearchParams(url: URL): boolean {
  let changed = false

  for (const key of [...url.searchParams.keys()]) {
    if (!POSTHOG_NESTED_URL_QUERY_PARAM_NAMES.has(key.toLowerCase()))
      continue

    const values = url.searchParams.getAll(key)
    url.searchParams.delete(key)
    for (const value of values) {
      const next = sanitizeNestedRedirectQueryValue(value, 0)
      if (next !== value)
        changed = true
      url.searchParams.append(key, next)
    }
  }

  for (const key of [...url.searchParams.keys()]) {
    const values = url.searchParams.getAll(key)
    if (shouldRemovePostHogQueryParam(key, values)) {
      url.searchParams.delete(key)
      changed = true
    }
  }

  return changed
}

function formatSanitizedUrl(url: URL, original: string, isAbsolute: boolean): string {
  const pathAndSearch = `${url.pathname}${url.search}`
  if (isAbsolute) {
    if (url.protocol === 'http:' || url.protocol === 'https:')
      return `${url.origin}${pathAndSearch}`
    return url.toString().split('#')[0] ?? url.toString()
  }
  if (original.startsWith('//'))
    return `//${url.host}${pathAndSearch}`
  return pathAndSearch
}

/** Strips URL fragments and sensitive auth or invitation query params from analytics URLs. */
export function sanitizePostHogUrl(value: string): string {
  if (!HAS_QUERY_OR_HASH_CHAR_RE.test(value))
    return value

  const hashIndex = value.indexOf('#')
  if (hashIndex === -1 && !SENSITIVE_OR_NESTED_URL_PARAM_HINT_RE.test(value))
    return value

  const withoutFragment = hashIndex === -1 ? value : value.slice(0, hashIndex)
  const hadFragment = hashIndex !== -1

  if (hasNonHttpUrlScheme(withoutFragment))
    return value

  try {
    const isAbsolute = /^[a-z][a-z\d+.-]*:\/\//i.test(withoutFragment)
    const url = new URL(withoutFragment, 'https://redacted.invalid')
    const searchBefore = url.search
    sanitizePostHogUrlSearchParams(url)
    url.hash = ''
    const formatted = formatSanitizedUrl(url, withoutFragment, isAbsolute)
    if (formatted === value || (!hadFragment && searchBefore === url.search && formatted === withoutFragment))
      return value
    return formatted
  }
  catch {
    return stripSensitiveParamsFromUrlStringPlain(value)
  }
}

function scrubEmbeddedHttpUrlsInString(value: string): string {
  if (!value.includes('://'))
    return value

  let next = value
  const seen = new Set<string>()
  for (const match of value.matchAll(/https?:\/\/[^\s"'<>]+/gi)) {
    const url = match[0]
    if (seen.has(url))
      continue
    seen.add(url)
    const sanitized = sanitizePostHogUrl(url)
    if (sanitized === url)
      continue
    next = next.split(url).join(sanitized)
  }
  return next
}

/** Removes sensitive query-like fragments anywhere in a string (exception messages, etc.). */
export function scrubSensitiveParamsEmbeddedInString(value: string): string {
  if (!HAS_QUERY_OR_HASH_CHAR_RE.test(value))
    return value

  const withEmbeddedUrls = scrubEmbeddedHttpUrlsInString(value)
  if (!HAS_QUERY_OR_HASH_CHAR_RE.test(withEmbeddedUrls) || !SENSITIVE_PARAM_HINT_RE.test(withEmbeddedUrls))
    return withEmbeddedUrls

  let removed = false
  let sanitized = withEmbeddedUrls.replace(/([?#&])([^=&#\s]+)(?:=([^&#\s]*))?/g, (match, separator, rawKey, rawValue = '') => {
    let key = rawKey
    let paramValue = rawValue
    try {
      key = decodeURIComponent(rawKey.replace(/\+/g, ' '))
      paramValue = decodeURIComponent(rawValue.replace(/\+/g, ' '))
    }
    catch {
      // keep raw key/value
    }
    if (!shouldRemovePostHogQueryParam(key, [paramValue]))
      return match
    removed = true
    return ''
  })

  if (!removed)
    return withEmbeddedUrls

  sanitized = sanitized.replace(/[?#&]{2,}/g, separator => separator[0])
  sanitized = sanitized.replace(/[?#&]+$/, '')
  sanitized = sanitized.replace(/\?&/g, '?')

  return sanitized
}

function sanitizePostHogStringValue(key: string, value: string): string {
  if (!HAS_QUERY_OR_HASH_CHAR_RE.test(value))
    return value

  if (looksLikeConsoleUrlString(key, value)) {
    const sanitizedUrl = sanitizePostHogUrl(value)
    if (sanitizedUrl !== value)
      return scrubSensitiveParamsEmbeddedInString(sanitizedUrl)
  }
  return scrubSensitiveParamsEmbeddedInString(value)
}

function sanitizePostHogObject(record: Record<string, unknown>): Record<string, unknown> {
  let copy: Record<string, unknown> | null = null
  for (const childKey in record) {
    if (!Object.hasOwn(record, childKey))
      continue
    const childValue = record[childKey]
    const nextValue = sanitizePostHogEventValue(childKey, childValue)
    if (nextValue !== childValue) {
      if (!copy)
        copy = { ...record }
      copy[childKey] = nextValue
    }
  }
  return copy ?? record
}

function sanitizePostHogEventValue(key: string, value: unknown): unknown {
  if (typeof value === 'string')
    return sanitizePostHogStringValue(key, value)

  if (value === null || typeof value !== 'object')
    return value

  if (Array.isArray(value)) {
    const isSnapshotData = key === '$snapshot_data'
    let copy: unknown[] | null = null
    for (let i = 0; i < value.length; i++) {
      const item = value[i]
      const next = isSnapshotData
        ? sanitizeRrwebSnapshotEvent(item)
        : sanitizePostHogEventValue('', item)
      if (next !== item) {
        if (!copy)
          copy = value.slice()
        copy[i] = next
      }
    }
    return copy ?? value
  }

  return sanitizePostHogObject(value as Record<string, unknown>)
}

/** Sanitizes rrweb meta href URLs inside session replay snapshot events. */
export function sanitizeRrwebSnapshotEvent(event: unknown) {
  return sanitizePostHogEventValue('$snapshot_data', event)
}

function sanitizePostHogPersonPropertyBag(value: unknown): unknown {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    return value
  return sanitizePostHogObject(value as Record<string, unknown>)
}

export function sanitizePostHogInvitationEvent(event: unknown) {
  if (!event || typeof event !== 'object' || Array.isArray(event))
    return event

  const record = event as Record<string, unknown>
  let sanitized: Record<string, unknown> | null = null

  const properties = record.properties
  if (properties && typeof properties === 'object' && !Array.isArray(properties)) {
    const sanitizedProperties = sanitizePostHogObject(properties as Record<string, unknown>)
    if (sanitizedProperties !== properties) {
      sanitized = { ...record }
      sanitized.properties = sanitizedProperties
    }
  }

  for (const key of ['$set', '$set_once']) {
    const bag = record[key]
    const nextBag = sanitizePostHogPersonPropertyBag(bag)
    if (nextBag !== bag) {
      if (!sanitized)
        sanitized = { ...record }
      sanitized[key] = nextBag
    }
  }

  return sanitized ?? event
}

function maskCapturedNetworkRequest(request: { name?: string, url?: string } & Record<string, unknown>) {
  const rawUrl = typeof request.name === 'string'
    ? request.name
    : typeof request.url === 'string'
      ? request.url
      : null
  if (!rawUrl)
    return request

  const sanitized = sanitizePostHogUrl(rawUrl)
  if (sanitized === rawUrl)
    return request

  if (typeof request.name === 'string')
    return { ...request, name: sanitized }
  return { ...request, url: sanitized }
}

/** PostHog client options for the console: autocapture and web vitals off, analytics URLs sanitized. */
export function createPosthogClientOptions() {
  return {
    api_host: 'https://psthg.capgo.app',
    ui_host: 'https://eu.posthog.com',
    person_profiles: 'identified_only',
    defaults: '2026-05-30',
    disable_capture_url_hashes: true,
    autocapture: false,
    capture_performance: { web_vitals: false },
    session_recording: {
      // Assistant requests contain chat content and provider tokens. Do not let
      // remote replay settings enable capture of network payloads or headers.
      recordBody: false,
      recordHeaders: false,
      maskCapturedNetworkRequestFn: maskCapturedNetworkRequest,
    },
    before_send: (event) => {
      if (shouldSuppressPostHogExceptionEvent(event))
        return false
      return sanitizePostHogInvitationEvent(event)
    },
  }
}

export function posthogLoader(apiHost: string) {
  if (isLocal(apiHost))
    return
  !function (t, e) { var o, n, p, r; e.__SV || (window.posthog && window.posthog.__loaded) || (window.posthog = e, e._i = [], e.init = function (i, s, a) { function g(t, e) { var o = e.split("."); 2 == o.length && (t = t[o[0]], e = o[1]), t[e] = function () { t.push([e].concat(Array.prototype.slice.call(arguments, 0))) } } (p = t.createElement("script")).type = "text/javascript", p.crossOrigin = "anonymous", p.async = !0, p.src = s.api_host.replace(".i.posthog.com", "-assets.i.posthog.com") + "/static/array.js", (r = t.getElementsByTagName("script")[0]).parentNode.insertBefore(p, r); var u = e; for (void 0 !== a ? u = e[a] = [] : a = "posthog", u.people = u.people || [], u.toString = function (t) { var e = "posthog"; return "posthog" !== a && (e += "." + a), t || (e += " (stub)"), e }, u.people.toString = function () { return u.toString(1) + ".people (stub)" }, o = "ki Ci init qi Hi pr Bi zi Di capture calculateEventProperties Qi register register_once register_for_session unregister unregister_for_session Ki getFeatureFlag getFeatureFlagPayload getFeatureFlagResult getAllFeatureFlags isFeatureEnabled reloadFeatureFlags updateFlags updateEarlyAccessFeatureEnrollment getEarlyAccessFeatures on onFeatureFlags onSurveysLoaded onSessionId getSurveys getActiveMatchingSurveys renderSurvey displaySurvey cancelPendingSurvey canRenderSurvey canRenderSurveyAsync Xi identify setPersonProperties unsetPersonProperties group resetGroups setPersonPropertiesForFlags resetPersonPropertiesForFlags setGroupPropertiesForFlags resetGroupPropertiesForFlags reset shutdown setIdentity clearIdentity get_distinct_id getGroups get_session_id get_session_replay_url alias set_config startSessionRecording stopSessionRecording sessionRecordingStarted captureException addExceptionStep captureLog startExceptionAutocapture stopExceptionAutocapture loadToolbar get_property getSessionProperty Ji Gi createPersonProfile setInternalOrTestUser Yi Ai rn opt_in_capturing opt_out_capturing has_opted_in_capturing has_opted_out_capturing get_explicit_consent_status is_capturing clear_opt_in_out_capturing Vi debug mr it getPageViewId captureTraceFeedback captureTraceMetric Oi".split(" "), n = 0; n < o.length; n++)g(u, o[n]); e._i.push([i, s, a]) }, e.__SV = 1) }(document, window.posthog || []);
  posthog.init('phc_NXDyDajQaTQVwb25DEhIVZfxVUn4R0Y348Z7vWYHZUi', createPosthogClientOptions())
}

type JsonPrimitive = string | number | boolean | null
type PostHogProperties = Record<string, JsonPrimitive | readonly string[]>

export function pushEvent(nameEvent: string, apiHost: string, properties?: PostHogProperties): void {
  if (isLocal(apiHost))
    return
  globalThis.posthog?.capture?.(nameEvent, properties)
}

export function pushEventForUser(nameEvent: string, uuid: string, apiHost: string, properties?: PostHogProperties): void {
  if (isLocal(apiHost))
    return
  posthog.identify(uuid)
  posthog.capture(nameEvent, properties)
}

export function setUser(uuid: string, data: {
  first_name?: string
  last_name?: string
  nickname?: string
  phone?: string
  email?: string
  avatar?: string
}, apiHost: string): void {
  if (isLocal(apiHost))
    return
  // console.log('setUser')
  posthog.identify(
    uuid,
    { email: data.email, name: data.nickname, ...(data.first_name ? { first_name: data.first_name } : {}), ...(data.last_name ? { last_name: data.last_name } : {}) },
  )
  posthog.setPersonProperties(
    { avatar: data.avatar },
  )
}

export function reset(apiHost: string): void {
  if (isLocal(apiHost))
    return
  posthog.reset()
}