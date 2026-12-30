import type { Context, Next } from 'hono'
import type { MiddlewareKeyVariables } from '../utils/hono.ts'
import type { Database } from '../utils/supabase.types.ts'
import { HTTPException } from 'hono/http-exception'
import { Hono } from 'hono/tiny'
import { app as download_link } from '../private/download_link.ts'
import { app as upload_link } from '../private/upload_link.ts'
import { app as ok } from '../public/ok.ts'
import { quickError, simpleError, simpleRateLimit } from '../utils/hono.ts'
import { middlewareKey } from '../utils/hono_middleware.ts'
import { cloudlog, cloudlogErr } from '../utils/logging.ts'
import { getDotfileDeltaStorageCandidateKeys } from '../utils/manifest_encoding.ts'
import { createManifestSizeReceipt, getManifestReceiptBucket, MANIFEST_SIZE_RECEIPT_HEADER, manifestSizeReceiptEvidenceFromR2, verifyManifestSizeReceiptFacts } from '../utils/manifest_size_receipt.ts'
import { MANIFEST_UPLOAD_CAPABILITY_HEADER, verifyManifestUploadCapability } from '../utils/manifest_upload_capability.ts'
import { closeClient, getPgClient } from '../utils/pg.ts'
import { throwDatabaseLookupError } from '../utils/pg_auth_lookup.ts'
import { getAppPlanStatePg, getUserIdFromApikey, withFreshPgRetry } from '../utils/pg_files.ts'
import { requirePreviewVersionOwnership } from '../utils/preview_version_ownership.ts'
import { isIPRateLimited, recordFailedAuth } from '../utils/rate_limit.ts'
import { buildRateLimitInfo, onPremiseAppResponse } from '../utils/rateLimitInfo.ts'
import { checkPermissionPgFreshRetry } from '../utils/rbac.ts'
import { createStatsBandwidth } from '../utils/stats.ts'
import { backgroundTask, getEnv } from '../utils/utils.ts'
import { usesZoneBandwidth } from '../utils/zoneBandwidth.ts'
import { buildFileReadCacheRequest, getFileReadCache, isAttachmentVersionDeleted } from './file_read_cache.ts'
import { enforceFileServingPolicy, withFileServingHeaders } from './file_serving_policy.ts'
import { FILES_SNIPPET_HEADER } from './files_edge_fill.ts'
import { app as files_config } from './files_config.ts'
import { parseUploadMetadata } from './parse.ts'
import { findReadyBundleByPath, listBundleVersionsByUploadPath } from './queries.generated.ts'
import { DEFAULT_RETRY_PARAMS, RetryBucket } from './retry.ts'
import { buildDoPromotionCreateRequest, buildStatelessTusHeadFallbackResponse, resolveStatelessTusSession, STATELESS_TUS_SESSION_HEADER, stripStatelessTusTokenFromUrl, tryStatelessTusCompletedHead, tryStatelessTusCreate, tryStatelessTusPatch } from './statelessTusUpload.ts'
import type { StatelessPromoteToDo } from './statelessTusUpload.ts'
import { ALLOWED_HEADERS, ALLOWED_METHODS, buildFileHttpMetadata, decodeTusUploadStorageKey, decodeUploadLocationKey, encodeR2KeyForUploadLocation, EXPOSED_HEADERS, getSafeAttachmentReadCandidateKeys, headFirstExistingAttachmentCandidate, isRetryableDurableObjectResetError, isSafeAttachmentKey, MAX_UPLOAD_LENGTH_BYTES, NO_TRANSFORM_CACHE_CONTROL, parseAppScopedAttachmentPath, toBase64, TUS_EXTENSIONS, TUS_VERSION, UPLOAD_HANDLER_RESET_REASON, UPLOAD_HANDLER_RESET_URL, withNoTransformCacheControl, X_CHECKSUM_SHA256, X_UPLOAD_HANDLER_RESET, X_UPLOAD_HANDLER_RETRYABLE } from './util.ts'

const DO_CALL_TIMEOUT = 1000 * 60 * 30 // 30 minutes
const DO_FETCH_RETRY_ATTEMPTS = 3
const DO_FETCH_RETRY_DELAY_MS = 250

/** Disable runtime DO stub retries so only our replay aware loop counts (Workers runtime default is 4 retries). */
export const DO_STUB_DISABLE_RUNTIME_RETRY = { retry: { maxRetries: 0 } } as const

export function getAttachmentUploadDurableObjectStub(ns: DurableObjectNamespace, id: DurableObjectId): DurableObjectStub {
  return ns.get(id, DO_STUB_DISABLE_RUNTIME_RETRY as Parameters<DurableObjectNamespace['get']>[1])
}

// # test deploy

const ATTACHMENT_PREFIX = 'attachments'
// Bandwidth is unlimited on every plan, so it never blocks a download.
const ATTACHMENT_PLAN_LIMIT: Array<'mau' | 'storage'> = ['mau', 'storage']
const TUS_UPLOAD_CONTENT_TYPE = 'application/offset+octet-stream'
const FILE_READ_CACHE_CONTROL = 'public, max-age=31536000, immutable'

export const app = new Hono<MiddlewareKeyVariables>()
const legacyAttachmentUploadAuthentication = middlewareKey({ usePostgres: true, readOnly: false, rateLimitScope: 'upload' })

type UploadHandlerStub = Pick<DurableObjectStub, 'fetch'>

/** Takes a new stub for each call: one whose object was reset cannot be used again. */
function getUploadHandler(ns: DurableObjectNamespace, r2Key: string): UploadHandlerStub {
  return { fetch: (...args: Parameters<DurableObjectStub['fetch']>) => getAttachmentUploadDurableObjectStub(ns, ns.idFromName(r2Key)).fetch(...args) }
}

function isRetryableDurableObjectFetchError(error: unknown): boolean {
  return isRetryableDurableObjectResetError(error)
}

function readIntHeader(request: Request, headerName: string): number | null {
  const rawValue = request.headers.get(headerName)
  if (rawValue == null) {
    return null
  }

  const parsedValue = Number.parseInt(rawValue, 10)
  return Number.isFinite(parsedValue) ? parsedValue : Number.NaN
}

function isZeroLengthTusUploadBody(request: Request): boolean {
  return request.method !== 'HEAD'
    && request.headers.get('content-type')?.split(';', 1)[0]?.trim().toLowerCase() === TUS_UPLOAD_CONTENT_TYPE
    && readIntHeader(request, 'content-length') === 0
}

function requestHasNonEmptyUploadBody(request: Request): boolean {
  if (request.body == null) {
    return false
  }

  if (request.headers.has('transfer-encoding')) {
    return true
  }

  const contentLength = readIntHeader(request, 'content-length')
  if (contentLength == null) {
    return true
  }

  return Number.isNaN(contentLength) || contentLength > 0
}

function getForwardedUploadBody(request: Request): ReadableStream<Uint8Array> | ArrayBuffer | null {
  if (request.method === 'HEAD') {
    return null
  }

  if (isZeroLengthTusUploadBody(request)) {
    return new ArrayBuffer(0)
  }

  return requestHasNonEmptyUploadBody(request)
    ? request.body as ReadableStream<Uint8Array>
    : null
}

function canReplayUploadRequest(request: Request): boolean {
  return request.method === 'HEAD' || !requestHasNonEmptyUploadBody(request)
}

function buildDurableObjectRequest(request: Request): Request {
  const timeoutSignal = AbortSignal.timeout(DO_CALL_TIMEOUT)
  const clientSignal = request.signal
  const combinedSignal = typeof AbortSignal.any === 'function'
    ? AbortSignal.any([timeoutSignal, clientSignal])
    : timeoutSignal
  const requestInit: RequestInit & { duplex?: 'half' } = {
    headers: request.headers,
    method: request.method,
    signal: combinedSignal,
  }

  const uploadBody = getForwardedUploadBody(request)
  if (uploadBody != null) {
    requestInit.body = uploadBody
    requestInit.duplex = 'half'
  }

  return new Request(request.url, requestInit)
}

function isRetryableDurableObjectResponse(response: Response): boolean {
  return response.headers.get(X_UPLOAD_HANDLER_RETRYABLE) === '1'
}

// An upload object that still waits for R2 when its request ends must be reset, or it stays billed
// (docs/durable-objects.md). Do it after its answer is read and before the client can resume.
async function resetUploadHandlerIfAsked(c: Context, handler: UploadHandlerStub, response: Response): Promise<Response> {
  if (response.headers.get(X_UPLOAD_HANDLER_RESET) !== '1')
    return response

  const body = response.body == null ? null : await response.arrayBuffer()
  const headers = new Headers(response.headers)
  headers.delete(X_UPLOAD_HANDLER_RESET)
  try {
    await handler.fetch(new Request(UPLOAD_HANDLER_RESET_URL, { method: 'POST' }))
  }
  catch (error) {
    // The expected result of the reset. After any other error the object still resets itself.
    if (!(error instanceof Error && error.message.includes(UPLOAD_HANDLER_RESET_REASON)))
      cloudlogErr({ requestId: c.get('requestId'), message: 'upload handler - reset failed', error, fileId: c.get('fileId') })
  }
  return new Response(body, { status: response.status, headers })
}

async function recoverUploadOffsetFromDurableObject(
  c: Context,
  handler: UploadHandlerStub,
  request: Request,
  fallbackResponse: Response,
): Promise<Response> {
  if (request.method !== 'PATCH') {
    return fallbackResponse
  }

  try {
    const headers = new Headers(request.headers)
    headers.delete('content-length')

    const headResponse = await handler.fetch(new Request(request.url, {
      method: 'HEAD',
      headers,
      signal: AbortSignal.timeout(DO_CALL_TIMEOUT),
    }))

    const uploadOffset = headResponse.headers.get('Upload-Offset')
    if (!headResponse.ok || uploadOffset == null) {
      return fallbackResponse
    }

    cloudlog({
      requestId: c.get('requestId'),
      message: 'upload handler - recovered upload offset after durable object reset',
      fileId: c.get('fileId'),
      uploadOffset,
    })

    return new Response(null, {
      status: 409,
      headers: new Headers(headResponse.headers),
    })
  }
  catch (error) {
    cloudlogErr({
      requestId: c.get('requestId'),
      message: 'upload handler - failed to recover upload offset after durable object reset',
      error,
      fileId: c.get('fileId'),
    })
    return fallbackResponse
  }
}

function retryableUploadUnavailableResponse(): Response {
  return new Response(JSON.stringify({
    error: 'upload_retryable',
    message: 'Upload temporarily unavailable. Retry the upload request.',
  }), {
    status: 503,
    headers: {
      'Content-Type': 'application/json',
      'Retry-After': '1',
      'Tus-Resumable': TUS_VERSION,
    },
  })
}

async function fetchUploadHandlerWithRetry(
  c: Context,
  handler: UploadHandlerStub,
  request: Request,
): Promise<Response> {
  const canRetryRequest = canReplayUploadRequest(request)
  const maxAttempts = canRetryRequest ? DO_FETCH_RETRY_ATTEMPTS : 1
  let lastError: unknown

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      const response = await resetUploadHandlerIfAsked(c, handler, await handler.fetch(buildDurableObjectRequest(request)))

      const shouldRetryResponse = canRetryRequest
        && attempt < maxAttempts
        && isRetryableDurableObjectResponse(response)

      if (shouldRetryResponse) {
        cloudlogErr({
          requestId: c.get('requestId'),
          message: 'upload handler - durable object returned retryable response, retrying',
          attempt,
          fileId: c.get('fileId'),
          status: response.status,
        })
        await new Promise(resolve => setTimeout(resolve, DO_FETCH_RETRY_DELAY_MS * attempt))
        continue
      }

      if (!canRetryRequest && isRetryableDurableObjectResponse(response)) {
        return await recoverUploadOffsetFromDurableObject(c, handler, request, response)
      }

      if (attempt > 1) {
        cloudlog({
          requestId: c.get('requestId'),
          message: 'upload handler - durable object retry succeeded',
          attempt,
          fileId: c.get('fileId'),
        })
      }

      return response
    }
    catch (error) {
      lastError = error
      const isRetryableDurableObjectError = isRetryableDurableObjectFetchError(error)
      const shouldRetry = canRetryRequest
        && attempt < maxAttempts
        && isRetryableDurableObjectError

      cloudlogErr({
        requestId: c.get('requestId'),
        message: shouldRetry
          ? 'upload handler - durable object fetch failed, retrying'
          : 'upload handler - durable object fetch failed',
        error,
        attempt,
        fileId: c.get('fileId'),
        retryable: shouldRetry,
      })

      if (!shouldRetry) {
        if (isRetryableDurableObjectError) {
          cloudlog({
            requestId: c.get('requestId'),
            message: canRetryRequest
              ? 'upload handler - exhausted retryable durable object fetch attempts, returning retryable response'
              : 'upload handler - durable object fetch failed for streaming request, returning retryable response',
            attempt,
            fileId: c.get('fileId'),
          })
          return retryableUploadUnavailableResponse()
        }
        throw error
      }

      await new Promise(resolve => setTimeout(resolve, DO_FETCH_RETRY_DELAY_MS * attempt))
    }
  }

  throw lastError ?? new Error('Durable Object upload fetch failed')
}

function withFileReadCacheControl(cacheControl: string | null | undefined): string {
  const normalizedCacheControl = cacheControl?.trim().toLowerCase()
  if (!normalizedCacheControl || normalizedCacheControl === NO_TRANSFORM_CACHE_CONTROL) {
    return withNoTransformCacheControl(FILE_READ_CACHE_CONTROL)
  }

  return withNoTransformCacheControl(cacheControl)
}

function isHeadRequest(c: Context): boolean {
  return c.req.raw.method === 'HEAD'
}

function notFoundAttachmentResponse(c: Context, isHead: boolean): Response {
  // HEAD must stay body-less (same HTTP/2 Content-Length trap as 200 hits).
  if (isHead)
    return new Response(null, { status: 404 })
  return c.json({ error: 'not_found', message: 'Not found' }, 404)
}

type SettledResult<T> = { ok: true, value: T } | { ok: false, error: unknown }

async function settlePromise<T>(operation: () => Promise<T>): Promise<SettledResult<T>> {
  try {
    return { ok: true, value: await operation() }
  }
  catch (error) {
    return { ok: false, error }
  }
}

async function resolveDeletedCheck(
  deletedCheckPromise: Promise<SettledResult<boolean>> | null,
): Promise<boolean> {
  if (!deletedCheckPromise)
    return false
  const result = await deletedCheckPromise
  if (!result.ok)
    throw result.error
  return result.value
}

function cancelR2Body(body: ReadableStream | null | undefined): void {
  if (!body)
    return
  // Do not await: on a tee()'d stream (e.g. Response.clone() in Cache API mocks),
  // awaiting cancel() blocks until the other branch is also cancelled.
  void body.cancel().catch(() => {})
}

function ensureNoTransformResponse(response: Response): Response {
  const cacheControl = withFileReadCacheControl(response.headers.get('cache-control'))
  if (cacheControl === response.headers.get('cache-control')) {
    return response
  }

  const headers = new Headers(response.headers)
  headers.set('cache-control', cacheControl)
  return new Response(response.status === 304 ? null : response.body, {
    headers,
    status: response.status,
    statusText: response.statusText,
  })
}

function getTransferredBytesFromResponse(response: Response): number | null {
  const contentRange = response.headers.get('content-range')
  if (contentRange) {
    const match = /^bytes (\d+)-(\d+)\/(?:\d+|\*)$/i.exec(contentRange)
    if (match) {
      const startIndex = Number.parseInt(match[1], 10)
      const endIndex = Number.parseInt(match[2], 10)
      if (Number.isFinite(startIndex) && Number.isFinite(endIndex) && endIndex >= startIndex) {
        return endIndex - startIndex + 1
      }
    }
  }

  const contentLength = Number.parseInt(response.headers.get('content-length') || '', 10)
  if (Number.isFinite(contentLength) && contentLength > 0) {
    return contentLength
  }

  return null
}

function isPositiveFiniteNumber(value: number | null | undefined): value is number {
  return value != null && Number.isFinite(value) && value > 0
}

function getAppIdFromAttachmentPath(r2Path: string | null | undefined): string | undefined {
  if (!r2Path)
    return undefined

  const pathParts = r2Path.split('/')
  const appsIndex = pathParts.indexOf('apps')
  if (appsIndex === -1)
    return undefined

  return pathParts[appsIndex + 1]
}

async function saveBandwidthUsage(c: Context, fileSize: number | null | undefined) {
  // Hosted: the cron_bandwidth_zone trigger reads downloads from the zone HTTP
  // analytics (the Workers cache answers most reads before this handler runs).
  if (usesZoneBandwidth(c))
    return
  cloudlog({ requestId: c.get('requestId'), message: 'saveBandwidthUsage', fileSize })
  if (!isPositiveFiniteNumber(fileSize))
    return Promise.resolve()

  cloudlog({ requestId: c.get('requestId'), message: 'getHandler files track bandwidth', fileSize })
  const r2Path = c.get('fileId') || getRawAttachmentRouteId(c)
  const app_id = getAppIdFromAttachmentPath(r2Path)
  const device_id = c.req.query('device_id')
  if (app_id && device_id) {
    await createStatsBandwidth(c, device_id, app_id, fileSize)
  }
  else {
    cloudlog({ requestId: c.get('requestId'), message: 'getHandler files cannot track bandwidth no app_id or device_id', r2Path, app_id, device_id })
  }
}

async function fileDeliveryPolicy(c: Context, next: Next) {
  await enforceFileServingPolicy(c, c.get('fileId'))
  await next()
  c.res = withFileServingHeaders(c.res)
}

function isSingleSuffixRange(range: string): boolean {
  const match = /^bytes=-(\d+)$/i.exec(range)
  if (!match)
    return false
  const length = Number(match[1])
  return Number.isSafeInteger(length) && length > 0
}

async function getHandler(c: Context): Promise<Response> {
  const fileId = c.get('fileId')
  const isHead = isHeadRequest(c)
  // File reads stay off the primary DB. A deleted version may still be in the
  // edge cache after R2 trash; check the deleted marker or one indexed r2_path
  // lookup before serving that cache entry.

  cloudlog({ requestId: c.get('requestId'), message: 'getHandler files', fileId })
  const bucket: R2Bucket = c.env.ATTACHMENT_BUCKET

  if (bucket == null) {
    cloudlog({ requestId: c.get('requestId'), message: 'getHandler files bucket is null' })
    return notFoundAttachmentResponse(c, isHead)
  }

  const cache = await getFileReadCache()
  const rawFileId = getRawAttachmentRouteId(c)
  // Receipt-aware CLI checks must test the exact key they will put in the manifest.
  // Devices retain legacy alias reads, but an alias cannot satisfy upload existence.
  const wantsReceipt = shouldAddManifestSizeReceipt(c)
  const candidateKeys = wantsReceipt
    ? [fileId]
    : [...new Set(
      getSafeAttachmentReadCandidateKeys(fileId, rawFileId)
        .flatMap(key => getDotfileDeltaStorageCandidateKeys(key)),
    )]
  // Requests marked by files_edge_cache already missed this colo's caches.default and
  // CachedFiles; storeFilesEdgeFill writes the single canonical edge copy on return, so
  // skipping the inner caches.default read/write avoids duplicate storage and cache churn.
  const fromFilesEdgeSnippet = c.req.header(FILES_SNIPPET_HEADER) === '1'
  const useInnerFileReadCache = !fromFilesEdgeSnippet || wantsReceipt
  const cacheMatchKey = buildFileReadCacheRequest(c.req.raw, { includeConditionalHeaders: true })
  let response = cache && useInnerFileReadCache ? await cache.match(cacheMatchKey) : null
  if (response != null) {
    let isDeleted = false
    try {
      isDeleted = await isAttachmentVersionDeleted(c, fileId)
    }
    catch (error) {
      cancelR2Body(response.body)
      throw error
    }
    if (isDeleted) {
      cancelR2Body(response.body)
      cloudlog({ requestId: c.get('requestId'), message: 'getHandler files cache hit for deleted version', fileId })
      return notFoundAttachmentResponse(c, isHead)
    }

    const cachedResponse = ensureNoTransformResponse(response)
    response = cachedResponse
    cloudlog({ requestId: c.get('requestId'), message: 'getHandler files cache hit' })
    const cachedHeaders = new Headers(cachedResponse.headers)
    cachedHeaders.delete(MANIFEST_SIZE_RECEIPT_HEADER)
    const secret = getEnv(c, 'MANIFEST_SIZE_RECEIPT_SECRET')
    if (wantsReceipt) {
      const originalReceipt = cachedResponse.headers.get(MANIFEST_SIZE_RECEIPT_HEADER)
      const facts = originalReceipt ? await verifyManifestSizeReceiptFacts(secret, getManifestReceiptBucket(getEnv(c, 'ENV_NAME')), [{ path: fileId, receipt: originalReceipt }]) : null
      if (facts?.[0]?.version === 2) {
        // Cache evidence keeps its original receipt, including its original signing time.
        cachedHeaders.set(MANIFEST_SIZE_RECEIPT_HEADER, originalReceipt!)
      }
      else {
        // Older caches cannot attest current R2 presence. CLI existence checks may
        // obtain actual metadata; ordinary cached downloads do not do this work.
        const readStartedAt = Date.now()
        try {
          const objectInfo = await headFirstExistingAttachmentCandidate(new RetryBucket(bucket, DEFAULT_RETRY_PARAMS), candidateKeys)
          if (!objectInfo || objectInfo.key !== fileId) {
            cancelR2Body(cachedResponse.body)
            return notFoundAttachmentResponse(c, isHead)
          }
          await addManifestSizeReceipt(c, cachedHeaders, objectInfo, readStartedAt)
        }
        catch (error) {
          cancelR2Body(cachedResponse.body)
          cloudlogErr({ requestId: c.get('requestId'), message: 'Cached file receipt R2 metadata unavailable', fileId, error })
          throw quickError(503, 'upstream_unavailable', 'File storage evidence temporarily unavailable', { fileId }, error, { alert: false })
        }
      }
    }
    if (isHead || cachedResponse.status === 304) {
      cancelR2Body(cachedResponse.body)
      return new Response(null, {
        headers: cachedHeaders,
        status: cachedResponse.status,
        statusText: cachedResponse.statusText,
      })
    }
    await saveBandwidthUsage(c, getTransferredBytesFromResponse(cachedResponse))
    return new Response(cachedResponse.body, {
      headers: cachedHeaders,
      status: cachedResponse.status,
      statusText: cachedResponse.statusText,
    })
  }

  // Overlap the .zip deletion check with the R2 lookup on misses so a
  // Hyperdrive round-trip does not sit strictly ahead of R2. No bytes or
  // metadata are returned until the deletion check settles, and any R2 body
  // opened for a deleted or unverified version is cancelled before returning.
  const deletedCheckPromise = fileId.endsWith('.zip')
    ? settlePromise(() => isAttachmentVersionDeleted(c, fileId))
    : null

  const rangeHeaderFromRequest = c.req.header('range')
  if (rangeHeaderFromRequest && !isHead) {
    cloudlog({ requestId: c.get('requestId'), message: 'getHandler files range request', range: rangeHeaderFromRequest })
    let outOfRangeFileSize: number | null = null
    try {
      // A suffix has no explicit start to check against the size. R2 resolves it in the GET.
      const objectInfo = isSingleSuffixRange(rangeHeaderFromRequest)
        ? null
        : await headFirstExistingAttachmentCandidate(new RetryBucket(bucket, DEFAULT_RETRY_PARAMS), candidateKeys)
      if (objectInfo != null) {
        const fileSize = objectInfo.size
        const rangeMatch = rangeHeaderFromRequest.match(/bytes=(\d+)-(\d*)/)
        if (rangeMatch) {
          const rangeStart = Number.parseInt(rangeMatch[1])
          if (rangeStart >= fileSize)
            outOfRangeFileSize = fileSize
        }
      }
    }
    catch (error) {
      cloudlogErr({ requestId: c.get('requestId'), message: 'getHandler files head failed', fileId, error })
    }
    if (outOfRangeFileSize != null) {
      if (await resolveDeletedCheck(deletedCheckPromise)) {
        cloudlog({ requestId: c.get('requestId'), message: 'getHandler files cache miss for deleted version', fileId })
        return notFoundAttachmentResponse(c, isHead)
      }
      const emptyHeaders = new Headers()
      emptyHeaders.set('Content-Range', `bytes */${outOfRangeFileSize}`)
      return new Response(new Uint8Array(0), { status: 206, headers: emptyHeaders })
    }
  }

  if (isHead) {
    // HEAD must use R2 metadata only (head()), never bucket.get() — streaming a
    // multi-MB body and stripping it breaks HTTP/2 Content-Length on Workers.
    const readStartedAt = Date.now()
    const headResult = await settlePromise(() =>
      headFirstExistingAttachmentCandidate(new RetryBucket(bucket, DEFAULT_RETRY_PARAMS), candidateKeys),
    )

    if (await resolveDeletedCheck(deletedCheckPromise)) {
      cloudlog({ requestId: c.get('requestId'), message: 'getHandler files cache miss for deleted version', fileId })
      return notFoundAttachmentResponse(c, isHead)
    }

    if (!headResult.ok) {
      cloudlogErr({ requestId: c.get('requestId'), message: 'getHandler files head failed', fileId, error: headResult.error })
      throw quickError(503, 'upstream_unavailable', 'File storage temporarily unavailable', { fileId }, headResult.error, { alert: false })
    }

    const objectInfo = headResult.value
    if (objectInfo == null) {
      cloudlog({ requestId: c.get('requestId'), message: 'getHandler files object is null' })
      return notFoundAttachmentResponse(c, isHead)
    }

    const headers = objectHeaders(objectInfo)
    await addManifestSizeReceipt(c, headers, objectInfo, readStartedAt)
    headers.set('Content-Disposition', `attachment; filename="${objectInfo.key}"`)

    if (rangeHeaderFromRequest) {
      const parsedRange = parseAttachmentByteRange(rangeHeaderFromRequest, objectInfo.size)
      if (parsedRange.kind === 'invalid') {
        return buildInvalidAttachmentRangeResponse(objectInfo.size, false)
      }

      headers.set('content-length', parsedRange.bytesTransferred.toString())
      headers.set('content-range', `bytes ${parsedRange.start}-${parsedRange.end}/${objectInfo.size}`)
      return new Response(null, { headers, status: 206 })
    }

    headers.set('content-length', objectInfo.size.toString())
    return new Response(null, { status: 200, headers })
  }

  const readStartedAt = Date.now()
  const getResult = await settlePromise(async () => {
    for (const candidateKey of candidateKeys) {
      const candidateObject = await new RetryBucket(bucket, DEFAULT_RETRY_PARAMS).get(candidateKey, {
        range: c.req.raw.headers,
      })
      if (candidateObject != null)
        return candidateObject
    }
    return null
  })

  let isDeleted = false
  try {
    isDeleted = await resolveDeletedCheck(deletedCheckPromise)
  }
  catch (error) {
    if (getResult.ok)
      cancelR2Body(getResult.value?.body)
    throw error
  }

  if (isDeleted) {
    if (getResult.ok)
      cancelR2Body(getResult.value?.body)
    cloudlog({ requestId: c.get('requestId'), message: 'getHandler files cache miss for deleted version', fileId })
    return notFoundAttachmentResponse(c, isHead)
  }

  if (!getResult.ok) {
    cloudlogErr({ requestId: c.get('requestId'), message: 'getHandler files get failed', fileId, error: getResult.error })
    throw quickError(503, 'upstream_unavailable', 'File storage temporarily unavailable', { fileId }, getResult.error, { alert: false })
  }

  const object = getResult.value
  if (object == null) {
    cloudlog({ requestId: c.get('requestId'), message: 'getHandler files object is null' })
    return notFoundAttachmentResponse(c, isHead)
  }
  const bytesTransferred = calculateBytesTransferred(object.size, object.range)
  await saveBandwidthUsage(c, bytesTransferred)
  const headers = objectHeaders(object)
  headers.set('content-length', bytesTransferred.toString())
  if (object.range != null && c.req.header('range')) {
    cloudlog({ requestId: c.get('requestId'), message: 'getHandler files range request', range: rangeHeader(object.size, object.range) })
    headers.set('content-range', rangeHeader(object.size, object.range))
    await addManifestSizeReceipt(c, headers, object, readStartedAt)
    response = new Response(object.body, { headers, status: 206 })
    return response
  }
  headers.set('Content-Disposition', `attachment; filename="${object.key}"`)
  await addManifestSizeReceipt(c, headers, object, readStartedAt)
  response = new Response(object.body, { headers })
  if (cache && useInnerFileReadCache && !await isAttachmentVersionDeleted(c, fileId)) {
    const cacheResponse = response.clone()
    const cachePutKey = buildFileReadCacheRequest(c.req.raw)
    cloudlog({ requestId: c.get('requestId'), message: 'getHandler files cache saved', fileId })
    await backgroundTask(c, cache.put(cachePutKey, cacheResponse))
  }
  return response
}

function objectHeaders(object: R2Object): Headers {
  const headers = new Headers()
  object.writeHttpMetadata(headers)
  // Prevent CDN transformations (auto-minify, email obfuscation, etc.) that modify
  // bytes in transit, breaking checksum verification on devices.
  headers.set('cache-control', withFileReadCacheControl(headers.get('cache-control')))
  headers.set('etag', object.httpEtag)

  // the sha256 checksum was provided to R2 in the upload
  if (object.checksums.sha256 != null) {
    headers.set(X_CHECKSUM_SHA256, toBase64(object.checksums.sha256))
  }

  // it was a multipart upload, so we were forced to write a sha256 checksum as a custom header
  if (object.customMetadata?.[X_CHECKSUM_SHA256] != null) {
    headers.set(X_CHECKSUM_SHA256, object.customMetadata[X_CHECKSUM_SHA256])
  }
  return headers
}

function shouldAddManifestSizeReceipt(c: Context): boolean {
  const hasNoCacheQuery = new URL(c.req.url).searchParams.has('nocache')
  const cliVersion = c.req.header('x-cli-version')
  return hasNoCacheQuery || (cliVersion != null && cliVersion.trim().length > 0)
}

async function addManifestSizeReceipt(c: Context, headers: Headers, object: R2Object, readStartedAt: number) {
  headers.delete(MANIFEST_SIZE_RECEIPT_HEADER)
  const secret = getEnv(c, 'MANIFEST_SIZE_RECEIPT_SECRET')
  // Inventory evidence must describe the exact key the manifest will register.
  if (secret && shouldAddManifestSizeReceipt(c) && object.key === c.get('fileId')) {
    try {
      headers.set(MANIFEST_SIZE_RECEIPT_HEADER, await createManifestSizeReceipt(secret, getManifestReceiptBucket(getEnv(c, 'ENV_NAME')), object.key, manifestSizeReceiptEvidenceFromR2(object, 'r2_read', readStartedAt)))
    }
    catch (error) {
      cloudlogErr({ requestId: c.get('requestId'), message: 'File manifest size receipt evidence unavailable', error })
      throw quickError(503, 'upstream_unavailable', 'File storage evidence temporarily unavailable', undefined, error, { alert: false })
    }
  }
}

function rangeHeader(objLen: number, r2Range: R2Range): string {
  let startIndexInclusive = 0
  let endIndexInclusive = objLen - 1
  if ('offset' in r2Range && r2Range.offset != null) {
    startIndexInclusive = r2Range.offset
  }
  if ('length' in r2Range && r2Range.length != null) {
    endIndexInclusive = startIndexInclusive + r2Range.length - 1
  }
  if ('suffix' in r2Range && r2Range.suffix != null) {
    startIndexInclusive = objLen - r2Range.suffix
  }
  return `bytes ${startIndexInclusive}-${endIndexInclusive}/${objLen}`
}

export function calculateBytesTransferred(objLen: number, r2Range: R2Range | undefined): number {
  if (!r2Range)
    return objLen
  let startIndexInclusive = 0
  let endIndexInclusive = objLen - 1
  if ('offset' in r2Range && r2Range.offset != null) {
    startIndexInclusive = r2Range.offset
  }
  if ('length' in r2Range && r2Range.length != null) {
    endIndexInclusive = startIndexInclusive + r2Range.length - 1
  }
  if ('suffix' in r2Range && r2Range.suffix != null) {
    startIndexInclusive = objLen - r2Range.suffix
  }
  const bytesTransferred = endIndexInclusive - startIndexInclusive + 1
  return isPositiveFiniteNumber(bytesTransferred) ? bytesTransferred : objLen
}

type ParsedAttachmentByteRange
  = | { kind: 'partial', start: number, end: number, bytesTransferred: number }
  | { kind: 'invalid' }

export function parseAttachmentByteRange(rangeHeader: string, fileSize: number): ParsedAttachmentByteRange {
  if (!isPositiveFiniteNumber(fileSize)) {
    return { kind: 'invalid' }
  }

  const match = /^bytes=(\d*)-(\d*)$/i.exec(rangeHeader.trim())
  if (!match) {
    return { kind: 'invalid' }
  }

  const startRaw = match[1]
  const endRaw = match[2]

  if (startRaw === '' && endRaw !== '') {
    const suffixLength = Number.parseInt(endRaw, 10)
    if (!Number.isFinite(suffixLength) || suffixLength <= 0) {
      return { kind: 'invalid' }
    }

    if (suffixLength >= fileSize) {
      return { kind: 'partial', start: 0, end: fileSize - 1, bytesTransferred: fileSize }
    }

    const start = fileSize - suffixLength
    return { kind: 'partial', start, end: fileSize - 1, bytesTransferred: suffixLength }
  }

  if (startRaw === '') {
    return { kind: 'invalid' }
  }

  const rangeStart = Number.parseInt(startRaw, 10)
  if (!Number.isFinite(rangeStart) || rangeStart < 0) {
    return { kind: 'invalid' }
  }

  if (rangeStart >= fileSize) {
    return { kind: 'invalid' }
  }

  const rangeEnd = endRaw === '' ? fileSize - 1 : Number.parseInt(endRaw, 10)
  if (!Number.isFinite(rangeEnd) || rangeEnd < 0) {
    return { kind: 'invalid' }
  }

  const boundedEnd = Math.min(rangeEnd, fileSize - 1)
  if (boundedEnd < rangeStart) {
    return { kind: 'invalid' }
  }

  return {
    kind: 'partial',
    start: rangeStart,
    end: boundedEnd,
    bytesTransferred: boundedEnd - rangeStart + 1,
  }
}

function buildInvalidAttachmentRangeResponse(fileSize: number, includeBody: boolean): Response {
  const headers = new Headers()
  headers.set('Content-Range', `bytes */${fileSize}`)
  return new Response(includeBody ? new Uint8Array(0) : null, { status: 416, headers })
}

function optionsHandler(c: Context) {
  cloudlog({ requestId: c.get('requestId'), message: 'optionsHandler files optionsHandler' })
  return c.newResponse(null, 204, {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': ALLOWED_METHODS,
    'Access-Control-Allow-Headers': ALLOWED_HEADERS,
    'Access-Control-Expose-Headers': EXPOSED_HEADERS,
    'Tus-Resumable': TUS_VERSION,
    'Tus-Version': TUS_VERSION,
    'Tus-Max-Size': MAX_UPLOAD_LENGTH_BYTES.toString(),
    'Tus-Extension': TUS_EXTENSIONS,
  })
}

const ATTACHMENT_ROUTE_PREFIXES = [
  `/files/upload/${ATTACHMENT_PREFIX}/`,
  `/files/read/${ATTACHMENT_PREFIX}/`,
  `/upload/${ATTACHMENT_PREFIX}/`,
  `/read/${ATTACHMENT_PREFIX}/`,
]

function throwInvalidAttachmentPathEncoding(c: Context, value: string, context: string, error: unknown): never {
  cloudlogErr({
    requestId: c.get('requestId'),
    message: `${context} - invalid attachment path percent encoding`,
    value,
    error: error instanceof Error ? error.message : String(error),
  })

  throw new HTTPException(400, {
    res: c.json({
      error: 'invalid_file_path_encoding',
      message: 'Invalid attachment file path encoding',
      moreInfo: { requestId: c.get('requestId') },
    }),
  })
}

function assertValidPercentEncodedAttachmentKey(c: Context, value: string, context: string): void {
  if (!value.includes('%'))
    return

  try {
    decodeURIComponent(value)
  }
  catch (error) {
    throwInvalidAttachmentPathEncoding(c, value, context, error)
  }
}

function getRawAttachmentRouteId(c: Context): string | null {
  const pathname = new URL(c.req.url).pathname
  for (const prefix of ATTACHMENT_ROUTE_PREFIXES) {
    if (pathname.startsWith(prefix))
      return pathname.slice(prefix.length)
  }
  return null
}

function assertRawAttachmentRouteIdHasValidEncoding(c: Context, context: string): void {
  const rawRouteId = getRawAttachmentRouteId(c)
  if (rawRouteId != null)
    assertValidPercentEncodedAttachmentKey(c, rawRouteId, context)
}

function encodeUploadMetadataValue(value: string): string {
  return toBase64(new TextEncoder().encode(value))
}

function buildNormalizedUploadMetadataHeader(c: Context, filename: string): string {
  const originalMetadata = parseUploadMetadata(c, c.req.raw.headers)
  const metadata = [`filename ${encodeUploadMetadataValue(filename)}`]
  if (originalMetadata.filetype)
    metadata.push(`filetype ${encodeUploadMetadataValue(originalMetadata.filetype)}`)
  return metadata.join(',')
}

// TUS protocol requests (POST/PATCH/HEAD) — single-part uploads (<= 5 MB) run statelessly
// directly against R2 to avoid Durable Object invocations/storage writes; larger or chunked
// uploads are handled by AttachmentUploadHandler DO.
async function uploadHandler(c: Context) {
  const requestId = c.get('fileId') as string
  const normalizedRequestId = requestId
  const durableObjNs: DurableObjectNamespace | undefined = c.env.ATTACHMENT_UPLOAD_HANDLER
  const method = c.req.raw.method

  const promoteToDo: StatelessPromoteToDo = async (r2Key, uploadLength, contentType, checksumBase64, body, tusSessionId) => {
    if (durableObjNs == null) {
      cloudlog({ requestId: c.get('requestId'), message: 'files durableObjNs is null' })
      throw simpleError('invalid_bucket_configuration', 'Invalid bucket configuration')
    }
    const handler = getUploadHandler(durableObjNs, r2Key)
    const promotionRequest = buildDoPromotionCreateRequest(
      c.req.url,
      r2Key,
      uploadLength,
      contentType,
      checksumBase64,
      c.get('requestId') || 'unknown',
      body,
      c.req.raw.signal,
      tusSessionId,
    )
    return await fetchUploadHandlerWithRetry(c, handler, promotionRequest)
  }

  if (method === 'POST') {
    const statelessResponse = await tryStatelessTusCreate(
      c,
      normalizedRequestId,
      isCapabilityBearingTusRequest(c),
      promoteToDo,
    )
    if (statelessResponse)
      return statelessResponse
  }
  else if (method === 'PATCH') {
    const statelessResponse = await tryStatelessTusPatch(c, normalizedRequestId, promoteToDo)
    if (statelessResponse)
      return statelessResponse
  }

  if (durableObjNs == null) {
    cloudlog({ requestId: c.get('requestId'), message: 'files durableObjNs is null' })
    throw simpleError('invalid_bucket_configuration', 'Invalid bucket configuration')
  }

  const handler = getUploadHandler(durableObjNs, normalizedRequestId)
  cloudlog({ requestId: c.get('requestId'), message: 'upload handler - forwarding to DO', method, url: c.req.url })

  // Pass requestId to DO via header so it can use it in logs. For create requests,
  // rewrite filename metadata to the normalized key that authorization checked.
  const headers = new Headers(c.req.raw.headers)
  headers.set('X-Request-Id', c.get('requestId') || 'unknown')
  headers.delete(MANIFEST_UPLOAD_CAPABILITY_HEADER)
  headers.delete(STATELESS_TUS_SESSION_HEADER)
  const statelessSession = (method === 'HEAD' || method === 'PATCH')
    ? await resolveStatelessTusSession(c, normalizedRequestId)
    : null
  if (method === 'HEAD' && statelessSession) {
    const completedHead = await tryStatelessTusCompletedHead(c, normalizedRequestId, statelessSession)
    if (completedHead)
      return completedHead
  }
  if (statelessSession)
    headers.set(STATELESS_TUS_SESSION_HEADER, statelessSession.sid)
  if (method === 'POST')
    headers.set('Upload-Metadata', buildNormalizedUploadMetadataHeader(c, normalizedRequestId))

  const requestInit: RequestInit & { duplex?: 'half' } = {
    // HEAD must not forward a request body and must preserve the verb (Hono/tiny maps HEAD to GET).
    method,
    headers,
    signal: c.req.raw.signal,
  }
  const uploadBody = getForwardedUploadBody(c.req.raw)
  if (uploadBody != null) {
    requestInit.body = uploadBody
    requestInit.duplex = 'half'
  }
  const requestUrl = new URL(c.req.url)
  stripStatelessTusTokenFromUrl(requestUrl)
  if (method === 'HEAD' || method === 'PATCH') {
    const uploadPrefix = `/upload/${ATTACHMENT_PREFIX}/`
    const prefixIndex = requestUrl.pathname.indexOf(uploadPrefix)
    if (prefixIndex >= 0) {
      const routePrefix = requestUrl.pathname.slice(0, prefixIndex + uploadPrefix.length)
      requestUrl.pathname = `${routePrefix}${encodeR2KeyForUploadLocation(normalizedRequestId)}`
      // The URL parser may normalize the path (for example dot segments). The
      // durable object writes to the key from this URL, so it must be exactly
      // the key that was authorized.
      const forwardedKey = requestUrl.pathname.startsWith(routePrefix)
        ? decodeUploadLocationKey(requestUrl.pathname.slice(routePrefix.length))
        : null
      if (!isSafeAttachmentKey(normalizedRequestId) || forwardedKey !== normalizedRequestId) {
        cloudlog({ requestId: c.get('requestId'), message: 'upload handler - forwarded key mismatch', fileId: normalizedRequestId, forwardedKey })
        throw simpleError('invalid_file_path', 'Invalid file path')
      }
    }
  }

  const request = new Request(requestUrl, requestInit)
  const response = await fetchUploadHandlerWithRetry(c, handler, request)
  if (method === 'HEAD' && response.status === 404 && statelessSession) {
    return buildStatelessTusHeadFallbackResponse(statelessSession)
  }
  return response
}

async function setKeyFromMetadata(c: Context, next: Next) {
  const uploadMetadata = parseUploadMetadata(c, c.req.raw.headers)
  cloudlog({
    requestId: c.get('requestId'),
    message: 'setKeyFromMetadata - raw metadata',
    metadata: uploadMetadata,
  })

  const fileId = uploadMetadata.filename
  if (fileId == null) {
    cloudlog({
      requestId: c.get('requestId'),
      message: 'setKeyFromMetadata - fileId is null',
      uploadMetadataLength: c.req.header('Upload-Metadata')?.length ?? 0,
    })
    return c.json({ error: 'not_found', message: 'Not found' }, 404)
  }

  cloudlog({ requestId: c.get('requestId'), message: 'setKeyFromMetadata - raw fileId', fileId })

  // Decode base64 if necessary
  // Check if it looks like base64 (no slashes, only valid base64 chars)
  let decodedFileId = fileId
  const looksLikeBase64 = !fileId.includes('/') && /^[A-Z0-9+/]+=*$/i.test(fileId)

  if (looksLikeBase64) {
    try {
      decodedFileId = atob(fileId)
      cloudlog({ requestId: c.get('requestId'), message: 'setKeyFromMetadata - decoded from base64', decodedFileId })
    }
    catch (decodeError) {
      cloudlog({
        requestId: c.get('requestId'),
        message: 'setKeyFromMetadata - base64 decode failed, using raw',
        fileId,
        error: decodeError instanceof Error ? decodeError.message : String(decodeError),
      })
    }
  }
  else {
    cloudlog({
      requestId: c.get('requestId'),
      message: 'setKeyFromMetadata - fileId already decoded (contains slashes)',
      fileId,
    })
  }

  const normalizedFileId = decodedFileId
  cloudlog({ requestId: c.get('requestId'), message: 'setKeyFromMetadata - final normalized fileId', normalizedFileId })
  c.set('fileId', normalizedFileId)
  await next()
}

async function setKeyFromIdParam(c: Context, next: Next) {
  const fileId = c.req.param('id')
  cloudlog({
    requestId: c.get('requestId'),
    message: 'setKeyFromIdParam - raw param',
    fileId,
    url: c.req.url,
    method: c.req.method,
  })
  if (fileId == null) {
    cloudlog({ requestId: c.get('requestId'), message: 'setKeyFromIdParam - fileId is null' })
    return c.json({ error: 'not_found', message: 'Not found' }, 404)
  }

  assertRawAttachmentRouteIdHasValidEncoding(c, 'setKeyFromIdParam')
  const normalizedFileId = fileId

  // Supabase TUS upload IDs are base64-encoded paths like capgo/orgs/xxx/apps/yyy/file.zip/uuid.
  const tusStorageKey = decodeTusUploadStorageKey(normalizedFileId)
  const extractedFileId = tusStorageKey ?? normalizedFileId
  if (tusStorageKey)
    cloudlog({ requestId: c.get('requestId'), message: 'setKeyFromIdParam - extracted fileId from TUS ID', extractedFileId })

  cloudlog({
    requestId: c.get('requestId'),
    message: 'setKeyFromIdParam - final fileId',
    originalFileId: fileId,
    extractedFileId,
  })
  c.set('fileId', extractedFileId)
  await next()
}

function isCapabilityBearingTusRequest(c: Context): boolean {
  if (!c.req.raw.headers.has(MANIFEST_UPLOAD_CAPABILITY_HEADER))
    return false

  const method = c.req.raw.method
  return method === 'POST'
    || method === 'PATCH'
    || (method === 'HEAD' && c.req.header('Tus-Resumable') != null)
}

async function authenticateAttachmentUpload(c: Context, next: Next) {
  if (isCapabilityBearingTusRequest(c)) {
    const ipRateLimited = await isIPRateLimited(c)
    if (ipRateLimited.limited) {
      return simpleRateLimit({ reason: 'too_many_failed_auth_attempts', ...buildRateLimitInfo(ipRateLimited.resetAt) })
    }

    await next()
    return
  }

  return await legacyAttachmentUploadAuthentication(c, next)
}

function capabilityRejectionResponse(
  c: Context,
  status: 401 | 403 | 503,
  error: 'upload_authorization_unavailable' | 'upload_path_not_authorized' | 'upload_token_invalid',
  message: string,
) {
  return c.json({
    error,
    message,
    abandon_explicit_error: 'Upload authorization could not be verified. Please contact Capgo support.',
    moreInfo: { requestId: c.get('requestId') },
  }, status)
}

async function authorizeAttachmentUpload(c: Context, next: Next) {
  if (!isCapabilityBearingTusRequest(c))
    return await checkWriteAppAccess(c, next)

  const path = c.get('fileId') as string
  if (parseAppScopedAttachmentPath(path)?.kind !== 'scoped') {
    await recordFailedAuth(c)
    return capabilityRejectionResponse(c, 403, 'upload_path_not_authorized', 'Upload path is not authorized')
  }

  const verification = await verifyManifestUploadCapability(
    c,
    c.req.header(MANIFEST_UPLOAD_CAPABILITY_HEADER) ?? '',
    path,
  )

  if (!verification.ok) {
    if (verification.reason === 'unavailable') {
      return capabilityRejectionResponse(c, 503, 'upload_authorization_unavailable', 'Upload authorization is unavailable')
    }

    if (verification.reason === 'expired') {
      await recordFailedAuth(c)
      return c.json({
        error: 'upload_token_expired',
        message: 'Upload authorization expired',
        moreInfo: { requestId: c.get('requestId') },
        ...(verification.claims.manifestUploadAutoEnabled
          ? { abandon_manifest_only_explicit_error: 'Your manifest upload has expired. Uploading manifest files took too long. Continuing with ZIP-only upload.' }
          : { abandon_explicit_error: 'Your upload has expired. Uploading files took too long. Please re-run the command' }),
      }, 401)
    }

    await recordFailedAuth(c)
    return capabilityRejectionResponse(c, 401, 'upload_token_invalid', 'Upload authorization is invalid')
  }

  cloudlog({
    requestId: c.get('requestId'),
    message: 'authorizeAttachmentUpload - capability accepted',
    versionId: verification.claims.versionId,
  })
  await next()
}

async function checkWriteAppAccess(c: Context, next: Next) {
  const requestId = c.get('fileId') as string
  cloudlog({
    requestId: c.get('requestId'),
    message: 'checkWriteAppAccess - start',
    fileId: requestId,
  })

  const scopedPath = parseAppScopedAttachmentPath(requestId)

  if (scopedPath?.kind !== 'scoped') {
    cloudlog({
      requestId: c.get('requestId'),
      message: 'checkWriteAppAccess - invalid path structure',
      fileId: requestId,
      expected: 'orgs/*/apps/*/*',
    })
    throw new HTTPException(400, {
      res: c.json({
        error: 'invalid_file_path',
        message: 'Invalid file path structure. Expected: orgs/{owner_org}/apps/{app_id}/...',
        moreInfo: { fileId: requestId, requestId: c.get('requestId') },
      }),
    })
  }

  const { owner_org, app_id } = scopedPath

  cloudlog({
    requestId: c.get('requestId'),
    message: 'checkWriteAppAccess - parsed path',
    app_id,
    owner_org,
  })

  const capgkey = c.get('capgkey') as string
  const apikey = c.get('apikey') as Database['public']['Tables']['apikeys']['Row']

  cloudlog({
    requestId: c.get('requestId'),
    message: 'checkWriteAppAccess - checking api key',
    capgkey: capgkey ? `${capgkey.substring(0, 10)}...` : 'missing',
    capgkeyLength: capgkey?.length ?? 0,
    hasCapgkey: !!capgkey,
    userId: apikey.user_id,
  })

  // Use Postgres instead of Supabase SDK
  const pgClient = await getPgClient(c, false) // authz + plan gating must read primary

  try {
    // Get user_id from apikey using Postgres
    const userLookup = await getUserIdFromApikey(c, capgkey, pgClient)
    if (userLookup.kind === 'db_error')
      throwDatabaseLookupError(c, 'checkWriteAppAccess.getUserIdFromApikey', userLookup.error, { app_id })

    const userId = userLookup.kind === 'ok' ? userLookup.value : null

    cloudlog({
      requestId: c.get('requestId'),
      message: 'checkWriteAppAccess - get_user_id result',
      userId,
      userIdIsNull: userId === null,
    })

    if (userId === null) {
      cloudlog({
        requestId: c.get('requestId'),
        message: 'checkWriteAppAccess - user lookup failed',
        userId,
        app_id,
        capgkeyPrefix: capgkey ? capgkey.substring(0, 15) : 'missing',
      })
      throw new HTTPException(400, {
        res: c.json({
          error: 'user_not_found',
          message: 'User not found for the provided API key',
          moreInfo: { app_id, hasApiKey: !!capgkey, apiKeyLength: capgkey?.length ?? 0, requestId: c.get('requestId') },
        }),
      })
    }

    cloudlog({
      requestId: c.get('requestId'),
      message: 'checkWriteAppAccess - checking app permissions via checkPermissionPgFreshRetry',
      userId,
      app_id,
    })

    // Use the new RBAC permission check
    const hasPermission = await checkPermissionPgFreshRetry(c, 'app.upload_bundle', { appId: app_id }, userId, capgkey, false)

    cloudlog({
      requestId: c.get('requestId'),
      message: 'checkWriteAppAccess - checkPermissionPgFreshRetry result',
      hasPermission,
    })

    if (!hasPermission) {
      cloudlog({
        requestId: c.get('requestId'),
        message: 'checkWriteAppAccess - insufficient permissions',
        userId,
        app_id,
      })
      throw new HTTPException(403, {
        res: c.json({
          error: 'insufficient_permissions',
          message: 'You don\'t have permission to access this app',
          moreInfo: { app_id, requestId: c.get('requestId') },
        }),
      })
    }

    // One primary read for ownership + plan gating
    const appLookup = await getAppPlanStatePg(c, app_id, pgClient, ATTACHMENT_PLAN_LIMIT)
    if (appLookup.kind === 'db_error')
      throwDatabaseLookupError(c, 'checkWriteAppAccess.getAppPlanStatePg', appLookup.error, { app_id })

    const app = appLookup.kind === 'ok' ? appLookup.value : null

    if (!app) {
      cloudlog({
        requestId: c.get('requestId'),
        message: 'checkWriteAppAccess - app not found',
        app_id,
      })
      throw new HTTPException(404, {
        res: c.json({
          error: 'app_not_found',
          message: 'App not found',
          moreInfo: { app_id, requestId: c.get('requestId') },
        }),
      })
    }

    if (app.owner_org !== owner_org) {
      cloudlog({
        requestId: c.get('requestId'),
        message: 'checkWriteAppAccess - owner org mismatch',
        filePathOwnerOrg: owner_org,
        actualOwnerOrg: app.owner_org,
        app_id,
      })
      throw new HTTPException(403, {
        res: c.json({
          error: 'owner_org_mismatch',
          message: 'The owner organization in the file path does not match the app\'s owner organization',
          moreInfo: {
            app_id,
            filePathOwnerOrg: owner_org,
            actualOwnerOrg: app.owner_org,
            requestId: c.get('requestId'),
          },
        }),
      })
    }

    if (!app.plan_valid) {
      // Keep the explicit on_premise_app 429 (with Retry-After / Cache-Control) —
      // the edge cache contract depends on that error code and headers.
      return onPremiseAppResponse(c)
    }

    // Ready bundle objects are immutable. Refuse resumable uploads that target a
    // finalized bundle path even if the caller has upload permission on the app.
    let readyBundlePath: findReadyBundleByPath.Row | null
    try {
      readyBundlePath = await withFreshPgRetry(c, 'checkWriteAppAccess.readyBundlePath', pgClient, client =>
        findReadyBundleByPath.run(client, { ownerOrg: owner_org, appId: app_id, r2Path: requestId }))
    }
    catch (error) {
      throwDatabaseLookupError(c, 'checkWriteAppAccess.readyBundlePath', error, { app_id })
    }

    if (readyBundlePath !== null) {
      cloudlog({
        requestId: c.get('requestId'),
        message: 'checkWriteAppAccess - ready bundle path mutation blocked',
        app_id,
        owner_org,
        fileId: requestId,
      })
      throw new HTTPException(409, {
        res: c.json({
          error: 'bundle_already_ready',
          message: 'Bundle content cannot be changed after upload is complete. Upload a new bundle instead.',
          moreInfo: { app_id, requestId: c.get('requestId') },
        }),
      })
    }

    // r2_path can still be NULL while a bundle uploads, so match its default <name>.zip path too.
    // Delta files are shared between versions and have no single creator.
    const fileName = requestId.slice(`orgs/${owner_org}/apps/${app_id}/`.length)
    if (!fileName.startsWith('delta/')) {
      try {
        const versions = await withFreshPgRetry(c, 'checkWriteAppAccess.bundleVersions', pgClient, client =>
          listBundleVersionsByUploadPath.run(client, {
            ownerOrg: owner_org,
            appId: app_id,
            bundleName: fileName.endsWith('.zip') ? fileName.slice(0, -'.zip'.length) : '',
            r2Path: requestId,
          }))
        for (const version of versions)
          await requirePreviewVersionOwnership(c, Number(version.id), pgClient)
      }
      catch (error) {
        if (error instanceof HTTPException)
          throw error
        throwDatabaseLookupError(c, 'checkWriteAppAccess.bundleVersions', error, { app_id })
      }
    }

    cloudlog({
      requestId: c.get('requestId'),
      message: 'checkWriteAppAccess - access granted',
      app_id,
      owner_org,
    })
  }
  finally {
    // Always close the connection
    await closeClient(c, pgClient)
  }

  await next()
}

app.options(`/upload/${ATTACHMENT_PREFIX}`, optionsHandler)
app.post(`/upload/${ATTACHMENT_PREFIX}`, authenticateAttachmentUpload, setKeyFromMetadata, authorizeAttachmentUpload, (c) => {
  return uploadHandler(c)
})

app.options(`/upload/${ATTACHMENT_PREFIX}/:id{.+}`, optionsHandler)
// Combined GET/HEAD handler for TUS uploads - Hono tiny routes HEAD to GET
app.get(
  `/upload/${ATTACHMENT_PREFIX}/:id{.+}`,
  authenticateAttachmentUpload,
  setKeyFromIdParam,
  authorizeAttachmentUpload,
  (c) => {
    const isTusRequest = c.req.header('Tus-Resumable') != null
    // In Hono/tiny, HEAD is routed to the GET handler. Use the raw request method.
    const isHead = c.req.raw.method === 'HEAD'

    if (isHead && isTusRequest) {
      cloudlog({ requestId: c.get('requestId'), message: 'Routing HEAD TUS request to uploadHandler (DO)' })
      return uploadHandler(c)
    }

    return getHandler(c)
  },
)
app.get(`/read/${ATTACHMENT_PREFIX}/:id{.+}`, setKeyFromIdParam, fileDeliveryPolicy, getHandler)
app.patch(`/upload/${ATTACHMENT_PREFIX}/:id{.+}`, authenticateAttachmentUpload, setKeyFromIdParam, authorizeAttachmentUpload, (c) => {
  return uploadHandler(c)
})

app.route('/config', files_config)
app.route('/download_link', download_link)
app.route('/upload_link', upload_link)
app.route('/ok', ok)

export const filesTestUtils = {
  fetchUploadHandlerWithRetry,
  isRetryableDurableObjectFetchError,
  retryableUploadUnavailableResponse,
  DO_STUB_DISABLE_RUNTIME_RETRY,
  getAttachmentUploadDurableObjectStub,
}
