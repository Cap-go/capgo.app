import type { Context } from 'hono'
import type { PostHogCapturePayload, PostHogDeliveryResult } from './posthog_delivery.ts'
import { cloudlog, cloudlogErr, serializeError } from './logging.ts'
import { takePosthogExceptionSlot } from './posthog_exception_throttle.ts'
import { serializeCloudflareAnalyticsCause } from './cloudflare.ts'
import { drizzleErrorFingerprintSegment, readPgErrorCauseMessage, readPgErrorCode, readQuickErrorOriginalCause } from './pg_errors.ts'
import { captureProperties, deliverPosthogCapture, getPostHogCaptureUrl, stripPostHogEndpoint } from './posthog_delivery.ts'
import { redactSensitiveUrl } from './sensitive_url.ts'
import { existInEnv, getEnv, trimTrailingSlashes } from './utils.ts'

const POSTHOG_CAPTURE_URL = 'https://eu.i.posthog.com/capture/'
const POSTHOG_EXCEPTION_URL = 'https://eu.i.posthog.com/i/v0/e/'
const POSTHOG_SNAPSHOT_URL = 'https://eu.i.posthog.com/s/'
const POSTHOG_DELIVERY_TIMEOUT_MS = 5000
const POSTHOG_IDENTIFY_TIMEOUT_MS = 250
const RRWEB_META_EVENT_TYPE = 4

export type { PostHogDeliveryResult, PostHogGroups } from './posthog_delivery.ts'

export async function deliverPosthogEvent(c: Context, payload: PostHogCapturePayload): Promise<PostHogDeliveryResult> {
  const delivery = await deliverPosthogCapture({
    apiKey: existInEnv(c, 'POSTHOG_API_KEY') ? getEnv(c, 'POSTHOG_API_KEY') : undefined,
    host: getEnv(c, 'POSTHOG_API_HOST'),
  }, payload)
  const log = delivery.outcome === 'delivered' ? cloudlog : cloudlogErr
  log({
    requestId: c.get('requestId'),
    message: 'tracking_provider_delivery',
    provider: 'posthog',
    event_id: payload.event_id,
    outcome: delivery.outcome,
    duration_ms: delivery.duration_ms,
    http_status: delivery.http_status,
    ...('reason' in delivery ? { reason: delivery.reason } : {}),
  })
  return delivery
}

export async function trackPosthogEvent(c: Context, payload: PostHogCapturePayload) {
  return (await deliverPosthogEvent(c, payload)).legacy_success
}

// Queue batches can complete many steps at once. Send their events in one
// request so telemetry cannot consume the queue handler's request budget.
export async function trackPosthogEventBatch(c: Context, payloads: PostHogCapturePayload[]) {
  if (!payloads.length)
    return true
  const apiKey = getEnv(c, 'POSTHOG_API_KEY')
  if (!apiKey || !existInEnv(c, 'POSTHOG_API_KEY')) {
    cloudlog({ requestId: c.get('requestId'), message: 'PostHog not configured' })
    return false
  }
  const host = getEnv(c, 'POSTHOG_API_HOST') || POSTHOG_CAPTURE_URL
  const normalizedHost = stripPostHogEndpoint(trimTrailingSlashes(host))
  const url = new URL('batch/', normalizedHost.endsWith('/') ? normalizedHost : `${normalizedHost}/`).toString()
  const controller = new AbortController()
  const timeoutId = setTimeout(() => controller.abort(), 3000)
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        api_key: apiKey,
        batch: payloads.map(payload => ({
          event: payload.event,
          distinct_id: payload.user_id || payload.distinct_id || 'anonymous',
          properties: {
            ...captureProperties(payload),
            distinct_id: payload.user_id || payload.distinct_id || 'anonymous',
          },
          timestamp: payload.timestamp ?? new Date().toISOString(),
        })),
        sent_at: new Date().toISOString(),
      }),
      signal: controller.signal,
    })
    if (!res.ok) {
      cloudlogErr({ requestId: c.get('requestId'), message: 'PostHog batch error', status: res.status, error: (await res.text()).slice(0, 500), count: payloads.length })
      return false
    }
    cloudlog({ requestId: c.get('requestId'), message: 'PostHog batch sent', count: payloads.length })
    return true
  }
  catch (error) {
    cloudlogErr({ requestId: c.get('requestId'), message: 'PostHog batch fetch failed', error: serializeError(error), count: payloads.length })
    return false
  }
  finally {
    clearTimeout(timeoutId)
  }
}

function getPostHogSnapshotUrl(host: string) {
  const trimmedHost = trimTrailingSlashes(host)
  if (trimmedHost.endsWith('/s'))
    return `${trimmedHost}/`

  const normalizedHost = stripPostHogEndpoint(trimmedHost)
  return new URL('s/', normalizedHost.endsWith('/') ? normalizedHost : `${normalizedHost}/`).toString()
}
function jsonByteLength(value: unknown) {
  return new TextEncoder().encode(JSON.stringify(value)).length
}

export interface PostHogReplaySnapshotPayload {
  currentUrl: string
  distinctId: string
  events: unknown[]
  lib: string
  libVersion: string
  sessionId: string
  snapshotBytes?: number
  timestamp: string
  userEmail?: string
  userId: string
  windowId: string
}

export async function capturePosthogReplaySnapshot(c: Context, payload: PostHogReplaySnapshotPayload) {
  const apiKey = getEnv(c, 'POSTHOG_API_KEY')
  if (!apiKey || !existInEnv(c, 'POSTHOG_API_KEY')) {
    cloudlog({ requestId: c.get('requestId'), message: 'PostHog not configured' })
    return false
  }

  const host = getEnv(c, 'POSTHOG_API_HOST') || POSTHOG_SNAPSHOT_URL
  let posthogUrl: string
  try {
    posthogUrl = getPostHogSnapshotUrl(host)
  }
  catch (e) {
    cloudlogErr({ requestId: c.get('requestId'), message: 'Invalid PostHog replay host', error: serializeError(e), host })
    return false
  }

  const isInitialSnapshot = payload.events.some(event => typeof event === 'object' && event !== null && 'type' in event && event.type === RRWEB_META_EVENT_TYPE)
  if (isInitialSnapshot && payload.userEmail) {
    await trackPosthogEvent(c, {
      channel: 'cli',
      event: '$identify',
      // Resizes emit another rrweb Meta event. Keep retries backend-only while
      // letting PostHog deduplicate them into one identify event per session.
      nonPersonTags: { $insert_id: `cli-replay-identify:${payload.sessionId}` },
      personProperties: { email: payload.userEmail },
      timeoutMs: POSTHOG_IDENTIFY_TIMEOUT_MS,
      user_id: payload.userId,
    }).catch(error => cloudlogErr({ requestId: c.get('requestId'), message: 'PostHog identification failed', error: serializeError(error), userId: payload.userId }))
  }

  const body = {
    api_key: apiKey,
    distinct_id: payload.distinctId,
    event: '$snapshot',
    properties: {
      $current_url: payload.currentUrl,
      $lib: payload.lib,
      $lib_version: payload.libVersion,
      $session_id: payload.sessionId,
      ...(payload.userEmail ? { $set: { email: payload.userEmail } } : {}),
      $snapshot_bytes: payload.snapshotBytes ?? jsonByteLength(payload.events),
      $snapshot_data: payload.events,
      $snapshot_source: 'web',
      $window_id: payload.windowId,
      distinct_id: payload.distinctId,
      token: apiKey,
      user_id: payload.userId,
    },
    timestamp: payload.timestamp,
  }
  try {
    const controller = new AbortController()
    const timeoutId = setTimeout(() => controller.abort(), POSTHOG_DELIVERY_TIMEOUT_MS)
    try {
      const res = await fetch(posthogUrl, {
        body: JSON.stringify(body),
        headers: { 'Content-Type': 'application/json' },
        method: 'POST',
        signal: controller.signal,
      })

      if (!res.ok) {
        const error = await res.text()
        cloudlogErr({ requestId: c.get('requestId'), message: 'PostHog replay error', status: res.status, error, sessionId: payload.sessionId, distinctId: payload.distinctId })
        return false
      }

      cloudlog({ requestId: c.get('requestId'), message: 'PostHog replay sent', sessionId: payload.sessionId, distinctId: payload.distinctId })
      return true
    }
    finally {
      clearTimeout(timeoutId)
    }
  }
  catch (e) {
    cloudlogErr({ requestId: c.get('requestId'), message: 'PostHog replay fetch failed', error: serializeError(e), sessionId: payload.sessionId, distinctId: payload.distinctId })
    return false
  }
}

function getPostHogExceptionUrl(host: string) {
  const trimmedHost = trimTrailingSlashes(host)
  if (trimmedHost.endsWith('/i/v0/e'))
    return `${trimmedHost}/`

  const normalizedHost = trimmedHost.endsWith('/capture') ? `${trimmedHost.slice(0, -'/capture'.length)}/` : trimmedHost
  return new URL('i/v0/e/', normalizedHost.endsWith('/') ? normalizedHost : `${normalizedHost}/`).toString()
}
// Cloudflare's "internal error; reference = <id>" carries a random reference id
// that would otherwise land in the error-tracking issue title and make every
// occurrence look like a new issue. Drop the id so the class groups under one
// stable title.
function stripCloudflareInternalErrorReference(message: string | undefined): string | undefined {
  if (typeof message !== 'string')
    return message
  return message.replace(/(internal error; reference)\s*=\s*\S+/gi, '$1')
}

function getRequestPath(url: string) {
  try {
    return redactSensitiveUrl(new URL(url).pathname) || '/'
  }
  catch {
    return '/'
  }
}

function parseExceptionFrames(stack: string | undefined, fallbackFunctionName: string) {
  const frames = stack?.split('\n')
    .slice(1)
    .map((line) => {
      const trimmed = line.trim()
      const withoutAt = trimmed.startsWith('at ') ? trimmed.slice(3) : trimmed
      let functionName = fallbackFunctionName
      let location = withoutAt

      const groupedLocationIndex = withoutAt.lastIndexOf(' (')
      if (groupedLocationIndex !== -1 && withoutAt.endsWith(')')) {
        functionName = withoutAt.slice(0, groupedLocationIndex).trim() || fallbackFunctionName
        location = withoutAt.slice(groupedLocationIndex + 2, -1)
      }

      const lastColonIndex = location.lastIndexOf(':')
      const secondLastColonIndex = lastColonIndex === -1 ? -1 : location.lastIndexOf(':', lastColonIndex - 1)
      if (lastColonIndex === -1 || secondLastColonIndex === -1) {
        return {
          function: fallbackFunctionName,
          platform: 'custom',
          lang: 'javascript',
        }
      }

      return {
        function: functionName,
        filename: location.slice(0, secondLastColonIndex),
        lineno: Number.parseInt(location.slice(secondLastColonIndex + 1, lastColonIndex), 10),
        colno: Number.parseInt(location.slice(lastColonIndex + 1), 10),
        platform: 'custom',
        lang: 'javascript',
      }
    })
    .filter(Boolean)

  return frames && frames.length > 0
    ? frames
    : [{
        function: fallbackFunctionName,
        platform: 'custom',
        lang: 'javascript',
      }]
}

export async function capturePosthogException(c: Context, payload: {
  error: unknown
  functionName: string
  kind: 'drizzle_error' | 'http_exception' | 'unhandled_error'
  status?: number
}) {
  const apiKey = getEnv(c, 'POSTHOG_API_KEY')
  if (!apiKey || !existInEnv(c, 'POSTHOG_API_KEY')) {
    cloudlog({ requestId: c.get('requestId'), message: 'PostHog not configured' })
    return false
  }

  const host = getEnv(c, 'POSTHOG_API_HOST') || POSTHOG_EXCEPTION_URL
  let posthogUrl: string
  try {
    posthogUrl = getPostHogExceptionUrl(host)
  }
  catch (e) {
    cloudlogErr({ requestId: c.get('requestId'), message: 'Invalid PostHog host', error: serializeError(e), host })
    return false
  }
  const serializedError = serializeError(payload.error)
  const distinctId = `backend:${getEnv(c, 'ENV_NAME') || 'unknown'}:${payload.functionName}`
  const frames = parseExceptionFrames(serializedError.stack, payload.functionName)
  const topFrame = frames[0]
  const requestPath = getRequestPath(c.req.url)
  const drizzleSegment = payload.kind === 'drizzle_error'
    ? drizzleErrorFingerprintSegment(payload.error)
    : undefined
  const fingerprint = [
    distinctId,
    payload.kind,
    serializedError.name || 'Error',
    drizzleSegment || topFrame?.function || payload.functionName,
    topFrame?.filename || 'unknown',
    String(payload.status ?? 500),
  ].join(':')
  const pgErrorCode = payload.kind === 'drizzle_error'
    ? readPgErrorCode(payload.error)
    : undefined
  const pgErrorCauseMessage = payload.kind === 'drizzle_error'
    ? readPgErrorCauseMessage(payload.error)
    : undefined
  const upstreamCause = payload.kind === 'http_exception'
    ? serializeCloudflareAnalyticsCause(readQuickErrorOriginalCause(payload.error))
    : undefined
  const exceptionMessage = pgErrorCauseMessage && payload.kind === 'drizzle_error'
    ? `${serializedError.message} (${pgErrorCauseMessage})`
    : serializedError.message
  const exceptionValue = stripCloudflareInternalErrorReference(exceptionMessage)
  const suppressedCount = takePosthogExceptionSlot(`${fingerprint}:${exceptionValue}`)
  if (suppressedCount === null)
    return false

  const body = {
    token: apiKey,
    event: '$exception',
    properties: {
      distinct_id: distinctId,
      $exception_list: [{
        type: serializedError.name || 'Error',
        value: exceptionValue,
        mechanism: {
          handled: true,
          synthetic: false,
        },
        stacktrace: {
          type: 'raw',
          frames,
        },
      }],
      $exception_fingerprint: fingerprint,
      error_kind: payload.kind,
      function_name: payload.functionName,
      method: c.req.method,
      request_id: c.get('requestId'),
      status: payload.status,
      url_path: requestPath,
      ...(pgErrorCode ? { pg_error_code: pgErrorCode } : {}),
      ...(pgErrorCauseMessage ? { pg_error_cause_message: pgErrorCauseMessage } : {}),
      ...(upstreamCause ? { upstream_cause: upstreamCause } : {}),
      ...(suppressedCount ? { exception_suppressed_count: suppressedCount } : {}),
    },
    timestamp: new Date().toISOString(),
  }

  try {
    const controller = new AbortController()
    const timeoutId = setTimeout(() => controller.abort(), POSTHOG_DELIVERY_TIMEOUT_MS)
    let res: Response
    try {
      res = await fetch(posthogUrl, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(body),
        signal: controller.signal,
      })
      clearTimeout(timeoutId)
    }
    catch (fetchError) {
      clearTimeout(timeoutId)
      throw fetchError
    }
    if (!res.ok) {
      const error = await res.text()
      cloudlogErr({ requestId: c.get('requestId'), message: 'PostHog exception error', status: res.status, error, event: '$exception', distinctId })
      return false
    }

    cloudlog({ requestId: c.get('requestId'), message: 'PostHog exception sent', event: '$exception', distinctId })
    return true
  }
  catch (e) {
    cloudlogErr({ requestId: c.get('requestId'), message: 'PostHog exception fetch failed', error: serializeError(e), event: '$exception', distinctId })
    return false
  }
}

export interface PostHogGroupIdentifyPayload {
  groupType: string
  groupKey: string
  properties?: Record<string, unknown>
}

export async function groupIdentifyPosthog(c: Context, payload: PostHogGroupIdentifyPayload) {
  const apiKey = getEnv(c, 'POSTHOG_API_KEY')
  if (!apiKey || !existInEnv(c, 'POSTHOG_API_KEY')) {
    cloudlog({ requestId: c.get('requestId'), message: 'PostHog not configured' })
    return false
  }

  const host = getEnv(c, 'POSTHOG_API_HOST') || POSTHOG_CAPTURE_URL
  const body = {
    api_key: apiKey,
    event: '$groupidentify',
    distinct_id: `$${payload.groupType}_${payload.groupKey}`,
    properties: {
      $group_type: payload.groupType,
      $group_key: payload.groupKey,
      $group_set: payload.properties ?? {},
    },
    timestamp: new Date().toISOString(),
  }

  try {
    const posthogUrl = getPostHogCaptureUrl(host)
    const res = await fetch(posthogUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    })

    if (!res.ok) {
      const error = await res.text()
      cloudlogErr({
        requestId: c.get('requestId'),
        message: 'PostHog $groupidentify error',
        status: res.status,
        error,
        groupType: payload.groupType,
        groupKey: payload.groupKey,
      })
      return false
    }

    cloudlog({
      requestId: c.get('requestId'),
      message: 'PostHog $groupidentify sent',
      groupType: payload.groupType,
      groupKey: payload.groupKey,
    })
    return true
  }
  catch (e) {
    cloudlogErr({
      requestId: c.get('requestId'),
      message: 'PostHog $groupidentify fetch failed',
      error: serializeError(e),
      groupType: payload.groupType,
      groupKey: payload.groupKey,
    })
    return false
  }
}
