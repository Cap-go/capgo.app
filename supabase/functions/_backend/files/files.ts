import type { Context, Next } from 'hono'
import type { MiddlewareKeyVariables } from '../utils/hono.ts'
import type { Database } from '../utils/supabase.types.ts'
import { getRuntimeKey } from 'hono/adapter'
import { HTTPException } from 'hono/http-exception'
import { Hono } from 'hono/tiny'
import { app as download_link } from '../private/download_link.ts'
import { app as upload_link } from '../private/upload_link.ts'
import { app as ok } from '../public/ok.ts'
import { serviceHeaders, storageObjectUrl } from '../utils/bundle_storage.ts'
import { sendDiscordAlert } from '../utils/discord.ts'
import { quickError, simpleError, simpleRateLimit } from '../utils/hono.ts'
import { middlewareKey } from '../utils/hono_middleware.ts'
import { cloudlog, cloudlogErr } from '../utils/logging.ts'
import { getDotfileDeltaStorageCandidateKeys } from '../utils/manifest_encoding.ts'
import { createManifestSizeReceipt, getManifestReceiptBucket, MANIFEST_SIZE_RECEIPT_HEADER, manifestSizeReceiptEvidenceFromR2, verifyManifestSizeReceiptFacts } from '../utils/manifest_size_receipt.ts'
import { MANIFEST_UPLOAD_CAPABILITY_HEADER, verifyManifestUploadCapability } from '../utils/manifest_upload_capability.ts'
import { closeClient, getPgClient } from '../utils/pg.ts'
import { throwDatabaseLookupError } from '../utils/pg_auth_lookup.ts'
import { getAppPlanStatePg, getUserIdFromApikey, withFreshPgRetry } from '../utils/pg_files.ts'
import { isIPRateLimited, recordFailedAuth } from '../utils/rate_limit.ts'
import { buildRateLimitInfo, onPremiseAppResponse } from '../utils/rateLimitInfo.ts'
import { checkPermissionPgFreshRetry } from '../utils/rbac.ts'
import { createStatsBandwidth } from '../utils/stats.ts'
import { backgroundTask, getEnv } from '../utils/utils.ts'
import { usesZoneBandwidth } from '../utils/zoneBandwidth.ts'
import { buildFileReadCacheRequest, deletionEvidenceAllowsRestore, getFileReadCache, isAttachmentVersionDeleted } from './file_read_cache.ts'
import { enforceFileServingPolicy, withFileServingHeaders } from './file_serving_policy.ts'
import { FILES_SNIPPET_HEADER } from './files_edge_fill.ts'
import { app as files_config } from './files_config.ts'
import { parseUploadMetadata } from './parse.ts'
import { DEFAULT_RETRY_PARAMS, RetryBucket } from './retry.ts'
import { buildDoPromotionCreateRequest, buildStatelessTusHeadFallbackResponse, resolveStatelessTusSession, STATELESS_TUS_SESSION_HEADER, stripStatelessTusTokenFromUrl, tryStatelessTusCompletedHead, tryStatelessTusCreate, tryStatelessTusPatch } from './statelessTusUpload.ts'
import type { StatelessPromoteToDo } from './statelessTusUpload.ts'
import { supabaseTusCreateHandler, supabaseTusHeadHandler, supabaseTusPatchHandler } from './supabaseTusProxy.ts'
import { ALLOWED_HEADERS, ALLOWED_METHODS, buildFileHttpMetadata, decodeTusUploadStorageKey, decodeUploadLocationKey, encodeR2KeyForUploadLocation, EXPOSED_HEADERS, getSafeAttachmentReadCandidateKeys, headFirstExistingAttachmentCandidate, isRetryableDurableObjectResetError, isSafeAttachmentKey, MAX_UPLOAD_LENGTH_BYTES, NO_TRANSFORM_CACHE_CONTROL, parseAppScopedAttachmentPath, toBase64, TUS_EXTENSIONS, TUS_VERSION, withNoTransformCacheControl, X_CHECKSUM_SHA256, X_UPLOAD_HANDLER_RETRYABLE } from './util.ts'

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

async function recoverUploadOffsetFromDurableObject(
  c: Context,
  handler: DurableObjectStub,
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
  handler: DurableObjectStub,
  request: Request,
): Promise<Response> {
  const canRetryRequest = canReplayUploadRequest(request)
  const maxAttempts = canRetryRequest ? DO_FETCH_RETRY_ATTEMPTS : 1
  let lastError: unknown

  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      const response = await handler.fetch(buildDurableObjectRequest(request))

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

function toHeadersOnlyResponse(response: Response): Response {
  return new Response(null, {
    headers: response.headers,
    status: response.status,
    statusText: response.statusText,
  })
}

function notFoundAttachmentResponse(c: Context, isHead: boolean): Response {
  // HEAD must stay body-less (same HTTP/2 Content-Length trap as 200 hits).
  if (isHead)
    return new Response(null, { status: 404 })
  return c.json({ error: 'not_found', message: 'Not found' }, 404)
}

function ensureNoTransformResponse(response: Response): Response {
  const cacheControl = withFileReadCacheControl(response.headers.get('cache-control'))
  if (cacheControl === response.headers.get('cache-control')) {
    return response
  }

  const headers = new Headers(response.headers)
  headers.set('cache-control', cacheControl)
  return new Response(response.body, {
    headers,
    status: response.status,
    statusText: response.statusText,
  })
}

function withAttachmentResponseHeaders(response: Response, fileId: string, includeBody = true): Response {
  const headers = new Headers(response.headers)
  headers.set('cache-control', withFileReadCacheControl(headers.get('cache-control')))
  headers.set('content-disposition', `attachment; filename="${fileId}"`)

  return new Response(includeBody ? response.body : null, {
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

/** A HEAD error has no body; the metadata route says which 400 it was without downloading the object. */
async function getStorageInfoErrorBody(c: Context, fileId: string): Promise<string> {
  const infoUrl = storageObjectUrl(c, fileId, true, 'capgo').replace('/storage/v1/object/', '/storage/v1/object/info/')
  try {
    const info = await fetch(infoUrl, { headers: serviceHeaders(c) })
    if (info.ok) {
      await info.body?.cancel()
      return ''
    }
    return await info.text()
  }
  catch (error) {
    cloudlogErr({ requestId: c.get('requestId'), message: 'getHandler files storage info fetch failed', fileId, error })
    return ''
  }
}

async function getSupabaseStorageResponse(c: Context, fileId: string): Promise<Response> {
  const method = c.req.raw.method === 'HEAD' ? 'HEAD' : 'GET'
  // fetch() resolves `..` segments, which would let the service key read outside the bucket.
  if (!isSafeAttachmentKey(fileId))
    return notFoundAttachmentResponse(c, method === 'HEAD')
  const rangeHeader = c.req.header('range')
  const range: Record<string, string> = method === 'GET' && rangeHeader ? { Range: rangeHeader } : {}

  let response: Response
  try {
    // Same bucket as the TUS upload proxy (supabaseTusProxy.ts), not S3_BUCKET.
    response = await fetch(storageObjectUrl(c, fileId, true, 'capgo'), { method, headers: serviceHeaders(c, range) })
  }
  catch (error) {
    cloudlogErr({ requestId: c.get('requestId'), message: 'getHandler files storage fetch failed', fileId, error })
    throw quickError(503, 'upstream_unavailable', 'File storage temporarily unavailable', { fileId }, error, { alert: false })
  }

  if (!response.ok) {
    // Supabase Storage answers a missing object, and a missing bucket, with 400 and a message body.
    let responseBody = await response.text().catch(() => '')
    if (method === 'HEAD' && response.status === 400 && !responseBody)
      responseBody = await getStorageInfoErrorBody(c, fileId)
    const isMissing = response.status === 404 || (response.status === 400 && /object not found|resource was not found/i.test(responseBody))
    cloudlogErr({
      requestId: c.get('requestId'),
      message: 'getHandler files storage response failed',
      fileId,
      status: response.status,
      responseBody,
    })
    if (isMissing) {
      return notFoundAttachmentResponse(c, method === 'HEAD')
    }
    throw quickError(503, 'upstream_unavailable', 'File storage temporarily unavailable', { fileId, status: response.status }, responseBody, { alert: false })
  }

  if (method !== 'HEAD') {
    await saveBandwidthUsage(c, getTransferredBytesFromResponse(response))
  }
  // Signed URLs sent no Cache-Control, so the file read policy applied; the authenticated
  // route sends the object's stored value (often no-cache), so drop it to keep that policy.
  const headers = new Headers(response.headers)
  headers.delete('cache-control')
  const storageResponse = new Response(response.body, { headers, status: response.status, statusText: response.statusText })
  return withAttachmentResponseHeaders(storageResponse, fileId, method !== 'HEAD')
}

async function fileDeliveryPolicy(c: Context, next: Next) {
  await enforceFileServingPolicy(c, c.get('fileId'))
  await next()
  c.res = withFileServingHeaders(c.res)
}

async function getHandler(c: Context): Promise<Response> {
  const fileId = c.get('fileId')
  const isHead = isHeadRequest(c)
  // File reads stay off the primary DB. A deleted version may still be in the
  // edge cache after R2 trash; check the deleted marker or one indexed r2_path
  // lookup before serving or restoring that cache entry.

  cloudlog({ requestId: c.get('requestId'), message: 'getHandler files', fileId })
  if (getRuntimeKey() !== 'workerd') {
    cloudlog({ requestId: c.get('requestId'), message: 'getHandler files using supabase storage' })
    return getSupabaseStorageResponse(c, fileId)
  }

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
  const cacheKey = buildFileReadCacheRequest(c.req.raw)
  let response = cache && useInnerFileReadCache ? await cache.match(cacheKey) : null
  if (response != null) {
    if (await isAttachmentVersionDeleted(c, fileId)) {
      cloudlog({ requestId: c.get('requestId'), message: 'getHandler files cache hit for deleted version', fileId })
      return notFoundAttachmentResponse(c, isHead)
    }

    const cachedResponse = ensureNoTransformResponse(response)
    response = cachedResponse
    cloudlog({ requestId: c.get('requestId'), message: 'getHandler files cache hit' })
    // Best-effort restore: if a live file is cached but missing in R2, write it back.
    // Never from replica evidence: a replica behind a committed deletion would
    // write the deleted object back to R2.
    if (deletionEvidenceAllowsRestore(c)) {
      await backgroundTask(c, (async () => {
        // Clone before the first await, before the response body is handed to the client.
        const cached = cachedResponse.clone()
        try {
          if (await isAttachmentVersionDeleted(c, fileId))
            return

          const retryBucket = new RetryBucket(bucket, DEFAULT_RETRY_PARAMS)
          const existingObject = await headFirstExistingAttachmentCandidate(retryBucket, candidateKeys)
          if (existingObject != null)
            return

          const data = await cached.arrayBuffer()
          if (await isAttachmentVersionDeleted(c, fileId))
            return

          const contentType = cached.headers.get('content-type') || undefined
          const httpMetadata = buildFileHttpMetadata(contentType, cached.headers.get('cache-control'))
          await bucket.put(fileId, data, { httpMetadata })
          cloudlog({ requestId: c.get('requestId'), message: 'Restored cached file to R2', fileId })
          await sendDiscordAlert(c, {
            content: `🛠️ Restored cached file to R2\nFile: ${fileId}\nRequest ID: ${c.get('requestId') ?? 'unknown'}`,
          }, { notifyAgent: false })
        }
        catch (err) {
          cloudlog({ requestId: c.get('requestId'), message: 'Failed to restore cached file to R2', fileId, error: String(err) })
        }
        finally {
          if (!cached.bodyUsed)
            void cached.body?.cancel().catch(() => {})
        }
      })())
    }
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
          if (!objectInfo || objectInfo.key !== fileId)
            return notFoundAttachmentResponse(c, isHead)
          await addManifestSizeReceipt(c, cachedHeaders, objectInfo, readStartedAt)
        }
        catch (error) {
          cloudlogErr({ requestId: c.get('requestId'), message: 'Cached file receipt R2 metadata unavailable', fileId, error })
          throw quickError(503, 'upstream_unavailable', 'File storage evidence temporarily unavailable', { fileId }, error, { alert: false })
        }
      }
    }
    if (!isHead)
      await saveBandwidthUsage(c, getTransferredBytesFromResponse(cachedResponse))
    const responseWithRequestHeaders = new Response(cachedResponse.body, {
      headers: cachedHeaders,
      status: cachedResponse.status,
      statusText: cachedResponse.statusText,
    })
    return isHead ? toHeadersOnlyResponse(responseWithRequestHeaders) : responseWithRequestHeaders
  }

  if (await isAttachmentVersionDeleted(c, fileId)) {
    cloudlog({ requestId: c.get('requestId'), message: 'getHandler files cache miss for deleted version', fileId })
    return notFoundAttachmentResponse(c, isHead)
  }

  const rangeHeaderFromRequest = c.req.header('range')
  if (rangeHeaderFromRequest && !isHead) {
    cloudlog({ requestId: c.get('requestId'), message: 'getHandler files range request', range: rangeHeaderFromRequest })
    try {
      const retryBucket = new RetryBucket(bucket, DEFAULT_RETRY_PARAMS)
      const objectInfo = await headFirstExistingAttachmentCandidate(retryBucket, candidateKeys)
      if (objectInfo != null) {
        const fileSize = objectInfo.size
        const rangeMatch = rangeHeaderFromRequest.match(/bytes=(\d+)-(\d*)/)
        if (rangeMatch) {
          const rangeStart = Number.parseInt(rangeMatch[1])
          if (rangeStart >= fileSize) {
            const emptyHeaders = new Headers()
            emptyHeaders.set('Content-Range', `bytes */${fileSize}`)
            return new Response(isHead ? null : new Uint8Array(0), { status: 206, headers: emptyHeaders })
          }
        }
      }
    }
    catch (error) {
      cloudlogErr({ requestId: c.get('requestId'), message: 'getHandler files head failed', fileId, error })
    }
  }

  if (isHead) {
    // HEAD must use R2 metadata only (head()), never bucket.get() — streaming a
    // multi-MB body and stripping it breaks HTTP/2 Content-Length on Workers.
    let objectInfo: R2Object | null = null
    const readStartedAt = Date.now()
    try {
      objectInfo = await headFirstExistingAttachmentCandidate(new RetryBucket(bucket, DEFAULT_RETRY_PARAMS), candidateKeys)
    }
    catch (error) {
      cloudlogErr({ requestId: c.get('requestId'), message: 'getHandler files head failed', fileId, error })
      throw quickError(503, 'upstream_unavailable', 'File storage temporarily unavailable', { fileId }, error, { alert: false })
    }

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

  let object: R2ObjectBody | null = null
  const readStartedAt = Date.now()
  try {
    for (const candidateKey of candidateKeys) {
      object = await new RetryBucket(bucket, DEFAULT_RETRY_PARAMS).get(candidateKey, {
        range: c.req.raw.headers,
      })
      if (object != null)
        break
    }
  }
  catch (error) {
    cloudlogErr({ requestId: c.get('requestId'), message: 'getHandler files get failed', fileId, error })
    throw quickError(503, 'upstream_unavailable', 'File storage temporarily unavailable', { fileId }, error, { alert: false })
  }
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
    cloudlog({ requestId: c.get('requestId'), message: 'getHandler files cache saved', fileId })
    await backgroundTask(c, cache.put(cacheKey, cacheResponse))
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
    const handler = getAttachmentUploadDurableObjectStub(durableObjNs, durableObjNs.idFromName(r2Key))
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

  const handler = getAttachmentUploadDurableObjectStub(durableObjNs, durableObjNs.idFromName(normalizedRequestId))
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
    let readyBundlePath: { rows: { id: number }[] }
    try {
      readyBundlePath = await withFreshPgRetry(c, 'checkWriteAppAccess.readyBundlePath', pgClient, client => client.query<{ id: number }>(
        `
          SELECT id
          FROM public.app_versions
          WHERE owner_org = $1
            AND app_id = $2
            AND r2_path = $3
            AND COALESCE(deleted, false) = false
            AND storage_provider IS DISTINCT FROM 'r2-direct'
          LIMIT 1
        `,
        [owner_org, app_id, requestId],
      ))
    }
    catch (error) {
      throwDatabaseLookupError(c, 'checkWriteAppAccess.readyBundlePath', error, { app_id })
    }

    if (readyBundlePath.rows.length > 0) {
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
  if (getRuntimeKey() !== 'workerd') {
    return supabaseTusCreateHandler(c)
  }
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
      if (getRuntimeKey() !== 'workerd') {
        cloudlog({ requestId: c.get('requestId'), message: 'Routing HEAD TUS request to supabaseTusHeadHandler' })
        return supabaseTusHeadHandler(c)
      }

      cloudlog({ requestId: c.get('requestId'), message: 'Routing HEAD TUS request to uploadHandler (DO)' })
      return uploadHandler(c)
    }

    return getHandler(c)
  },
)
app.get(`/read/${ATTACHMENT_PREFIX}/:id{.+}`, setKeyFromIdParam, fileDeliveryPolicy, getHandler)
app.patch(`/upload/${ATTACHMENT_PREFIX}/:id{.+}`, authenticateAttachmentUpload, setKeyFromIdParam, authorizeAttachmentUpload, (c) => {
  if (getRuntimeKey() !== 'workerd') {
    return supabaseTusPatchHandler(c)
  }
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
