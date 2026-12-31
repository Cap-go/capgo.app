import type { Context } from 'hono'
import type { SimpleErrorResponse } from './hono.ts'
import { serializeCloudflareAnalyticsCause } from './cloudflare.ts'
import { sendDiscordAlert500 } from './discord.ts'
import { cloudlog, cloudlogErr, serializeError } from './logging.ts'
import { isTransientDatabaseError, readPgErrorCode, readQuickErrorOriginalCause } from './pg_errors.ts'
import { applyPreviewXRobotsTag, isPreviewCapgoHost } from '../files/preview-host-headers.ts'
import { capturePosthogException } from './posthog.ts'
import { isSecretBodyRoute, redactSensitiveUrl } from './sensitive_url.ts'
import { backgroundTask } from './utils.ts'

const drizzleErrorNames = new Set(['DrizzleError', 'DrizzleQueryError', 'TransactionRollbackError'])
const filesUploadFunctionNames = new Set(['files', 'TUS handler'])
const queueRetryHeaderNames = {
  maxReads: 'x-capgo-queue-max-reads',
  name: 'x-capgo-queue-name',
  readCount: 'x-capgo-queue-read-count',
}
const sensitiveRequestBodyKeys = new Set([
  'captchaToken',
  'captcha_token',
  'invite_magic_string',
  'magic_invite_string',
  'password',
  'id_token',
  'access_token',
  'refresh_token',
  'authorization_code',
  'code',
  'nonce',
  'code_verifier',
  'first_name',
  'last_name',
  'full_name',
  'givenName',
  'familyName',
  // Native build signing secrets (/build/request, /build/credentials).
  'credentials',
  'build_credentials',
])

// Generic secret-looking key names (build env style P12_PASSWORD, APPLE_KEY_CONTENT,
// ANDROID_KEYSTORE_FILE, BUILD_PROVISION_PROFILE_BASE64, apikey, ...).
const sensitiveRequestBodyKeyPattern = /PASSWORD|SECRET|KEY|TOKEN|CERTIFICATE|KEYSTORE|PLAY_CONFIG_JSON|PROVISION/i

function isSensitiveRequestBodyKey(key: string): boolean {
  return sensitiveRequestBodyKeys.has(key) || sensitiveRequestBodyKeyPattern.test(key)
}

function redactSensitiveRequestBody(value: unknown): unknown {
  if (Array.isArray(value))
    return value.map(redactSensitiveRequestBody)

  if (!value || typeof value !== 'object')
    return value

  return Object.fromEntries(Object.entries(value).map(([key, entryValue]) => [
    key,
    isSensitiveRequestBodyKey(key) ? '[redacted]' : redactSensitiveRequestBody(entryValue),
  ]))
}

export const SECRET_ROUTE_BODY_PLACEHOLDER = '[redacted: secret request body]'

function isFilesDurableObjectTransientError(functionName: string, error: unknown): boolean {
  if (!filesUploadFunctionNames.has(functionName) || !error || typeof error !== 'object' || !('message' in error))
    return false

  const { message } = error as { message?: unknown }
  if (typeof message !== 'string')
    return false

  const normalizedMessage = message.toLowerCase()
  const isStorageTimeout = normalizedMessage.includes('storage operation exceeded timeout')
    && normalizedMessage.includes('object to be reset')
  // Cloudflare's generic "internal error; reference = <id>" from the upload
  // Durable Object call is transient too; the retry loop already recovers it,
  // so any residual occurrence should stay off the Discord alert channel.
  const isCloudflareInternalError = normalizedMessage.includes('internal error; reference')
  return isStorageTimeout || isCloudflareInternalError
}

function readRequestHeader(c: Context, name: string): string | undefined {
  const fromHono = c.req.header?.(name)
  if (fromHono)
    return fromHono
  return c.req.raw.headers.get(name) ?? undefined
}

async function withPreviewHostErrorHeaders(c: Context, response: Response | Promise<Response>): Promise<Response> {
  const resolved = await response
  const hostname = readRequestHeader(c, 'host') || new URL(c.req.url).hostname
  if (!isPreviewCapgoHost(hostname))
    return resolved

  applyPreviewXRobotsTag(resolved.headers)
  return resolved
}

function parsePositiveInteger(value: string | undefined): number | null {
  if (!value)
    return null
  const parsed = Number(value)
  if (!Number.isInteger(parsed) || parsed <= 0)
    return null
  return parsed
}

function shouldSuppressQueueRetryAlert(c: Context): boolean {
  const queueName = readRequestHeader(c, queueRetryHeaderNames.name)
  const readCount = parsePositiveInteger(readRequestHeader(c, queueRetryHeaderNames.readCount))
  const maxReads = parsePositiveInteger(readRequestHeader(c, queueRetryHeaderNames.maxReads))
  return Boolean(queueName) && readCount !== null && maxReads !== null && readCount < maxReads
}

function isRequestCancellationAfterClientAbort(c: Context, e: unknown): boolean {
  if (!e || typeof e !== 'object')
    return false
  const err = e as Error
  const signal = c.req.raw.signal
  if (!signal?.aborted)
    return false
  if (err.name === 'AbortError')
    return true
  const cause = (e as { cause?: unknown }).cause
  return cause instanceof Error && cause.name === 'AbortError'
}

const upstreamUnavailableResponse: SimpleErrorResponse = {
  error: 'upstream_unavailable',
  message: 'Database temporarily unavailable',
  moreInfo: {},
}

function isDrizzleErrorObject(e: unknown): boolean {
  return typeof e === 'object' && e !== null && 'name' in e && typeof e.name === 'string' && drizzleErrorNames.has(e.name)
}

function logTransientPgError(c: Context, functionName: string, e: unknown, kind: 'transient_pg_error' | 'drizzle_error') {
  const pgErrorCode = readPgErrorCode(e)
  const moreInfo: Record<string, unknown> = {}
  if (pgErrorCode)
    moreInfo.pgErrorCode = pgErrorCode
  if (kind === 'drizzle_error')
    moreInfo.drizzleErrorCause = serializeError((e as Error).cause)

  cloudlogErr({
    requestId: c.get('requestId'),
    functionName,
    kind,
    method: c.req.method,
    url: redactSensitiveUrl(c.req.url),
    errorMessage: (e as Error)?.message ?? 'Unknown error',
    stack: serializeError(e)?.stack ?? 'N/A',
    transient: true,
    ...(Object.keys(moreInfo).length > 0 ? { moreInfo } : {}),
  })
}

// Finish receiving the chunk so clients can read the rejection without a broken
// pipe. A 4xx never sends the alert that would need a copy of the request body.
async function drainRejectedUpload(stream: ReadableStream<Uint8Array>) {
  let reader: ReadableStreamBYOBReader
  try {
    reader = stream.getReader({ mode: 'byob' })
  }
  catch {
    // Streams without byte source support only provide a default reader.
    return stream.pipeTo(new WritableStream())
  }

  try {
    let buffer = new Uint8Array(64 * 1024)
    while (true) {
      const { done, value } = await reader.read(buffer)
      if (done)
        return
      // read() transfers the buffer and may return a short view.
      buffer = new Uint8Array(value.buffer)
    }
  }
  finally {
    reader.releaseLock()
  }
}

export function onError(functionName: string) {
  return async (e: any, c: Context) => {
    if (isRequestCancellationAfterClientAbort(c, e)) {
      cloudlog({
        requestId: c.get('requestId'),
        functionName,
        kind: 'request_cancelled',
        method: c.req.method,
        url: redactSensitiveUrl(c.req.url),
      })
      return c.json({
        error: 'request_cancelled',
        message: 'Request cancelled',
        moreInfo: {},
      }, 499 as Parameters<Context['json']>[1])
    }
    let body = 'N/A'
    const rawReq = c.req.raw
    const method = c.req.method.toUpperCase()
    const isHttpException = e && typeof e === 'object' && typeof e.status === 'number' && typeof e.getResponse === 'function'
    const shouldReadBody = method !== 'GET' && method !== 'HEAD' && method !== 'OPTIONS'
    // Signing secrets and assistant conversations must never be read here.
    if (shouldReadBody && isSecretBodyRoute(c.req.url)) {
      body = SECRET_ROUTE_BODY_PLACEHOLDER
    }
    else if (shouldReadBody) {
      try {
        if (rawReq?.bodyUsed) {
          body = 'Body already consumed'
        }
        else if (
          functionName === 'files' && method === 'PATCH'
          && isHttpException && e.status >= 400 && e.status < 500
          && /^\/(?:private\/)?files\/upload\/attachments\/.+/.test(c.req.path)
          && rawReq.body && !rawReq.body.locked
        ) {
          await drainRejectedUpload(rawReq.body)
        }
        else {
          const textBody = await rawReq?.clone().text()
          if (textBody) {
            try {
              body = JSON.stringify(redactSensitiveRequestBody(JSON.parse(textBody)))
            }
            catch {
              body = textBody
            }
          }
          else {
            body = '(empty body)'
          }
        }
        if (body.length > 1000) {
          body = `${body.substring(0, 1000)}... (truncated)`
        }
      }
      catch (failToReadBody) {
        cloudlogErr({ requestId: c.get('requestId'), message: 'failToReadBody', failToReadBody })
        body = `Failed to read body (${JSON.stringify(failToReadBody)})`
      }
    }

    // const safeCause = e ? JSON.stringify(e, Object.getOwnPropertyNames(e)) : undefined
    const defaultResponse: SimpleErrorResponse = {
      error: 'unknown_error',
      message: 'Unknown error',
      // cause: safeCause,
      moreInfo: {},
    }

    const isDrizzleError = isDrizzleErrorObject(e)

    if (isHttpException) {
      const originalCause = readQuickErrorOriginalCause(e)
      if (originalCause !== undefined && isTransientDatabaseError(originalCause)) {
        logTransientPgError(c, functionName, originalCause, isDrizzleErrorObject(originalCause) ? 'drizzle_error' : 'transient_pg_error')
        return await withPreviewHostErrorHeaders(c, c.json(upstreamUnavailableResponse, 503))
      }
    }

    if (isHttpException) {
      // Extract error details from the cause (set by quickError)
      let res: SimpleErrorResponse = defaultResponse
      try {
        // First try to get details from cause (new approach from quickError)
        if (e.cause && typeof e.cause === 'object' && 'error' in e.cause) {
          const causeData = e.cause as any
          res = {
            error: typeof causeData.error === 'string' ? causeData.error : 'unknown_error',
            message: typeof causeData.message === 'string' ? causeData.message : e.message || 'Unknown error',
            moreInfo: causeData.moreInfo ?? {},
          }
        }
        // Fallback: try parsing response body (for backward compatibility)
        else if (e.res) {
          const parsed = await e.getResponse().json()
          res = {
            error: typeof parsed?.error === 'string' ? parsed.error : 'unknown_error',
            message: typeof parsed?.message === 'string' ? parsed.message : 'Unknown error',
            moreInfo: parsed?.moreInfo ?? (typeof parsed === 'object' ? parsed : {}),
          }
        }
      }
      catch {
        // ignore errors; fall back to default
      }
      // Single, structured log entry. 4xx are expected client errors (invalid
      // app id, no access, ...): log them without the error console or a stack
      // trace so Cloudflare Workers Issues only groups real backend failures.
      const upstreamCause = serializeCloudflareAnalyticsCause(readQuickErrorOriginalCause(e))
      const httpExceptionLog = {
        requestId: c.get('requestId'),
        functionName,
        kind: 'http_exception',
        method: c.req.method,
        url: redactSensitiveUrl(c.req.url),
        status: e.status,
        errorCode: res.error,
        errorMessage: res.message,
        moreInfo: res.moreInfo,
        ...(upstreamCause ? { upstreamCause } : {}),
      }
      if (e.status >= 500)
        cloudlogErr({ ...httpExceptionLog, stack: serializeError(e)?.stack ?? 'N/A' })
      else
        cloudlog(httpExceptionLog)
      const suppressDiscordAlert = e.cause
        && typeof e.cause === 'object'
        && (e.cause as { suppressDiscordAlert?: unknown }).suppressDiscordAlert === true
      const suppressBackendAlert = suppressDiscordAlert || shouldSuppressQueueRetryAlert(c)
      if (e.status === 429 || e.status === 503) {
        // Preserve the thrower's JSON body (see `return c.json(res, e.status)` below).
        // 429: rate limit headers from moreInfo. 503: optional Retry-After only.
        const rateLimitResetAt = typeof res.moreInfo?.rateLimitResetAt === 'number' ? res.moreInfo.rateLimitResetAt : undefined
        let retryAfterSeconds = typeof res.moreInfo?.retryAfterSeconds === 'number' ? res.moreInfo.retryAfterSeconds : undefined
        if (e.status === 429) {
          if (typeof rateLimitResetAt === 'number' && Number.isFinite(rateLimitResetAt) && !(typeof retryAfterSeconds === 'number' && Number.isFinite(retryAfterSeconds))) {
            retryAfterSeconds = Math.max(0, Math.ceil((rateLimitResetAt - Date.now()) / 1000))
          }
          if (typeof rateLimitResetAt === 'number' && Number.isFinite(rateLimitResetAt)) {
            c.header('X-RateLimit-Reset', String(Math.ceil(rateLimitResetAt / 1000)))
          }
        }
        if (typeof retryAfterSeconds === 'number' && Number.isFinite(retryAfterSeconds)) {
          c.header('Retry-After', String(Math.max(0, Math.floor(retryAfterSeconds))))
        }
      }
      if (e.status >= 500 && !suppressBackendAlert) {
        await backgroundTask(c, sendDiscordAlert500(c, functionName, body, e))
        void backgroundTask(c, capturePosthogException(c, {
          error: e,
          functionName,
          kind: 'http_exception',
          status: e.status,
        }))
      }
      return await withPreviewHostErrorHeaders(c, c.json(res, e.status))
    }
    if (isTransientDatabaseError(e)) {
      logTransientPgError(c, functionName, e, isDrizzleError ? 'drizzle_error' : 'transient_pg_error')
      return await withPreviewHostErrorHeaders(c, c.json(upstreamUnavailableResponse, 503))
    }
    if (isDrizzleError) {
      const suppressQueueRetryAlert = shouldSuppressQueueRetryAlert(c)
      cloudlogErr({
        requestId: c.get('requestId'),
        functionName,
        kind: 'drizzle_error',
        method: c.req.method,
        url: redactSensitiveUrl(c.req.url),
        errorMessage: e?.message ?? 'Unknown error',
        stack: serializeError(e)?.stack ?? 'N/A',
        moreInfo: {
          drizzleErrorCause: serializeError((e as Error).cause),
        },
      })
      if (!suppressQueueRetryAlert) {
        await backgroundTask(c, sendDiscordAlert500(c, functionName, body, e))
        void backgroundTask(c, capturePosthogException(c, {
          error: e,
          functionName,
          kind: 'drizzle_error',
          status: 500,
        }))
      }
      return await withPreviewHostErrorHeaders(c, c.json(defaultResponse, 500))
    }
    // Non-HTTP errors: log with stack and return 500
    const suppressQueueRetryAlert = shouldSuppressQueueRetryAlert(c)
    const suppressDiscordAlert = suppressQueueRetryAlert || isFilesDurableObjectTransientError(functionName, e)
    cloudlogErr({
      requestId: c.get('requestId'),
      functionName,
      kind: 'unhandled_error',
      method: c.req.method,
      url: redactSensitiveUrl(c.req.url),
      errorMessage: e?.message ?? 'Unknown error',
      stack: serializeError(e)?.stack ?? 'N/A',
    })
    if (!suppressDiscordAlert)
      await backgroundTask(c, sendDiscordAlert500(c, functionName, body, e))

    if (!suppressQueueRetryAlert) {
      void backgroundTask(c, capturePosthogException(c, {
        error: e,
        functionName,
        kind: 'unhandled_error',
        status: 500,
      }))
    }
    return await withPreviewHostErrorHeaders(c, c.json(defaultResponse, 500))
  }
}
