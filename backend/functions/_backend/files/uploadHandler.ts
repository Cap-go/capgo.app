import type { R2UploadedPart } from '@cloudflare/workers-types'
import type { Context } from 'hono'
import type { BlankSchema } from 'hono/types'
import type { MiddlewareKeyVariables } from '../utils/hono.ts'
import type { Digester } from './digest.ts'
import type { UploadMetadata } from './parse.ts'
import type {
  RetryMultipartUpload,
} from './retry.ts'
import type { ErrorPart, FinalPart } from './util.ts'
import { Buffer } from 'node:buffer'
import { DurableObject } from 'cloudflare:workers'
import { HTTPException } from 'hono/http-exception'
import { logger } from 'hono/logger'
import { requestId } from 'hono/request-id'
import { Hono } from 'hono/tiny'
import { quickError } from '../utils/hono.ts'
import { cloudlog, cloudlogErr } from '../utils/logging.ts'
import { createManifestSizeReceipt, getManifestReceiptBucket, MANIFEST_SIZE_RECEIPT_HEADER, manifestSizeReceiptEvidenceFromR2 } from '../utils/manifest_size_receipt.ts'
import { onError } from '../utils/on_error.ts'
import { noopDigester, sha256Digester } from './digest.ts'
import { parseChecksum, parseUploadMetadata } from './parse.ts'
import {
  DEFAULT_RETRY_PARAMS,
  isR2ChecksumError,
  isR2MultipartDoesNotExistError,
  isR2OriginError,
  isR2TransientError,
  RetryBucket,
} from './retry.ts'
import { STATELESS_TUS_SESSION_HEADER, STATELESS_TUS_SESSION_METADATA_KEY } from './statelessTusUpload.ts'
import {
  ALLOWED_HEADERS,
  ALLOWED_METHODS,
  AsyncLock,
  BUFFER_SIZE,
  buildFileHttpMetadata,
  encodeR2KeyForUploadLocation,
  EXPOSED_HEADERS,
  generateParts,
  isRetryableDurableObjectResetError,
  MAX_UPLOAD_LENGTH_BYTES,
  readIntFromHeader,
  toBase64,
  TUS_EXTENSIONS,
  TUS_VERSION,
  UPLOAD_EXPIRATION_MS,
  UPLOAD_HANDLER_RESET_REASON,
  UPLOAD_HANDLER_RESET_URL,
  UPLOAD_INFO_KEY,
  UPLOAD_OFFSET_KEY,
  TusClientDisconnectedError,
  WritableStreamBuffer,
  X_CHECKSUM_SHA256,
  X_UPLOAD_HANDLER_RESET,
  X_UPLOAD_HANDLER_RETRYABLE,
} from './util.ts'

// Stored for each part with the key of the multipart part number. Part numbers start with 1
interface StoredR2Part {
  part: R2UploadedPart

  // the length of the part
  length: number
}

// Infrequently changing information about the upload
interface StoredUploadInfo {
  uploadLength?: number
  checksum?: Uint8Array
  multipartUploadId?: string
  contentType?: string
  // Storage key bound at creation; later PATCH/HEAD requests must target the same key.
  r2Key?: string
  // Stored alongside upload info so create/patch use one storage write unit instead of two.
  uploadOffset?: number
  // True only after a partial chunk is stashed in R2 under tempkey().
  hasTempObject?: boolean
  // Stateless TUS session ID propagated when a stateless upload is promoted to the DO.
  tusSessionId?: string
}

// Parts of one upload that may be on their way to R2 at once. With the buffer being filled from the
// client that is at most 15 MB of buffers (the R2 binding holds its own copy of a part while it sends it).
const MAX_PARTS_ON_THEIR_WAY = 3
// Kill switch: TUS_R2_PARTS_IN_FLIGHT=1 sends one part at a time again, as before. Values are capped to
// 1..MAX_PARTS_ON_THEIR_WAY, anything unreadable falls back to the default.
export const TUS_R2_PARTS_IN_FLIGHT_ENV = 'TUS_R2_PARTS_IN_FLIGHT'

export function readPartsInFlight(value: string | undefined): number {
  const parsed = Number.parseInt(value ?? '', 10)
  if (!Number.isFinite(parsed))
    return MAX_PARTS_ON_THEIR_WAY
  return Math.min(MAX_PARTS_ON_THEIR_WAY, Math.max(1, parsed))
}
// Upload objects share a 128 MB isolate. Above this many parts on their way in the isolate, an upload
// waits for its part before it reads on, which is one part at a time.
const MAX_ISOLATE_PARTS_TO_READ_AHEAD = 4
// An object that the runtime resets (deploy, crash) never sees its parts settle, so its entries are
// dropped after this time.
const ISOLATE_PART_EXPIRY_MS = 60_000
// R2 calls have no timeout and cannot be cancelled. Give up on a part after this time, so a stuck call
// does not keep the lock: the client gets a retryable 503 and resumes from the recorded parts.
const PART_TIMEOUT_MS = 60_000
// A request that ends early (client gone, error) waits this long in total for the parts on their way.
// Anything still pending keeps the object billed, so then the object is reset (docs/durable-objects.md).
const LEAVE_TIMEOUT_MS = 10_000
// The caller resets the object as soon as it has read the answer. This is for a caller that is gone.
const RESET_FALLBACK_MS = 2_000
interface IsolatePart { sentAt: number }
const isolateParts = new Set<IsolatePart>()

export function countIsolateParts(): number {
  for (const part of isolateParts) {
    if (Date.now() - part.sentAt > ISOLATE_PART_EXPIRY_MS)
      isolateParts.delete(part)
  }
  return isolateParts.size
}

// A part sent to R2 whose result is not recorded yet
interface SentPart {
  upload: Promise<R2UploadedPart>
  state: 'sending' | 'stored' | 'failed'
  bytes: Uint8Array
  // upload offset once this part is recorded
  offsetAfter: number
}

// The parts one request sends
interface PartRun {
  // oldest first
  sent: SentPart[]
  // how many parts may be on their way at once (1 = one at a time)
  maxSent: number
  digester: Digester
  checksum: Uint8Array | undefined
  spareBuffers: ArrayBuffer[]
  // set once the request is ending early
  leaveBy?: number
  stored: number
  r2Ms: number
  waitMs: number
}

function isUploadKeyMismatch(uploadInfo: StoredUploadInfo | undefined, r2Key: string): boolean {
  return uploadInfo?.r2Key != null && uploadInfo.r2Key !== r2Key
}

const TUS_UPLOAD_CONTENT_TYPE = 'application/offset+octet-stream'

function normalizeContentType(contentType: string | null | undefined): string | null {
  return contentType?.split(';', 1)[0]?.trim().toLowerCase() || null
}

function optionsHandler(c: Context) {
  cloudlog({ requestId: c.get('requestId'), message: 'in DO optionsHandler' })
  return c.newResponse(null, 204, {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization, Content-Length, X-Signal-Checksum-SHA256, tus-resumable, tus-version, tus-max-size, tus-extension, tus-checksum-sha256, upload-metadata, upload-length, upload-offset',
    'Tus-Resumable': TUS_VERSION,
    'Tus-Version': TUS_VERSION,
    'Tus-Max-Size': MAX_UPLOAD_LENGTH_BYTES.toString(),
    'Tus-Extension': TUS_EXTENSIONS,
  })
}

interface AppendBodyResult {
  uploadOffset: number
  object: R2Object | null
}

interface Env {
  ENV_NAME?: string
  TUS_R2_PARTS_IN_FLIGHT?: string
  ATTACHMENT_BUCKET: R2Bucket
  MANIFEST_SIZE_RECEIPT_SECRET: string
}

export class UploadHandler extends DurableObject {
  router: Hono<MiddlewareKeyVariables, BlankSchema, '/'>
  parts: StoredR2Part[]
  multipart: RetryMultipartUpload | undefined
  retryBucket: RetryBucket
  receiptSecret: string
  receiptBucket: string
  private readonly partsInFlight: number
  private cachedAlarmMs: number | null | undefined = undefined
  private hasTempObjectInMemory = false
  private persistedToStorage = false
  // Uploads of the running request that R2 has not answered. A request never leaves one behind: see leave().
  private readonly partsOnTheirWay = new Map<IsolatePart, Promise<unknown>>()
  private resetting = false

  // only allow a single request to operate at a time
  requestGate: AsyncLock

  constructor(ctx: ConstructorParameters<typeof DurableObject>[0], env: Env) {
    super(ctx, env)
    const bucket = env.ATTACHMENT_BUCKET
    this.receiptSecret = env.MANIFEST_SIZE_RECEIPT_SECRET
    this.receiptBucket = getManifestReceiptBucket(env.ENV_NAME)
    this.partsInFlight = readPartsInFlight(env.TUS_R2_PARTS_IN_FLIGHT)
    this.parts = []
    this.requestGate = new AsyncLock()
    this.retryBucket = new RetryBucket(bucket, DEFAULT_RETRY_PARAMS)
    // Preserve Hono v4 hono/tiny trailing-slash-insensitive matching for TUS upload routes.
    this.router = new Hono<MiddlewareKeyVariables>({ strict: false })
    // Extract requestId from X-Request-Id header passed by Worker
    this.router.use('*', requestId({ headerName: 'X-Request-Id' }))
    this.router.use('*', logger())
    this.router.options('/files/upload/:bucket', optionsHandler as any)
    this.router.post('/files/upload/:bucket', this.exclusive(this.create) as any)
    this.router.options('/files/upload/:bucket/:id{.+}', optionsHandler as any)
    this.router.patch('/files/upload/:bucket/:id{.+}', this.exclusive(this.patch) as any)
    this.router.get('/files/upload/:bucket/:id{.+}', this.exclusive(this.head) as any)
    // TODO: remove this when all users have been migrated
    this.router.options('/private/files/upload/:bucket', optionsHandler as any)
    this.router.post('/private/files/upload/:bucket', this.exclusive(this.create) as any)
    this.router.options('/private/files/upload/:bucket/:id{.+}', optionsHandler as any)
    this.router.patch('/private/files/upload/:bucket/:id{.+}', this.exclusive(this.patch) as any)
    this.router.get('/private/files/upload/:bucket/:id{.+}', this.exclusive(this.head) as any)
    const defaultOnError = onError('TUS handler')
    this.router.onError(async (error, c) => {
      // Storage-origin transient failures (including generic "internal error; reference"
      // messages) have already exhausted RetryBucket retries and must return a direct 503
      // with Retry-After rather than triggering Durable Object reset retries.
      if (isR2OriginError(error) && isR2TransientError(error)) {
        return this.transientR2UnavailableResponse(c, error)
      }

      if (isRetryableDurableObjectResetError(error)) {
        cloudlogErr({
          requestId: c.get('requestId'),
          message: 'TUS handler hit retryable durable object reset',
          error,
          fileId: this.safeRequestFileId(c),
        })

        return this.retryableResponse(c)
      }

      if (isR2TransientError(error)) {
        return this.transientR2UnavailableResponse(c, error)
      }

      return await defaultOnError(error, c)
    })
  }

  private retryableResponse(c: Context): Response {
    const response = c.json({
      error: 'durable_object_temporarily_unavailable',
      message: 'Upload handler temporarily unavailable',
    }, 503)
    response.headers.set(X_UPLOAD_HANDLER_RETRYABLE, '1')
    return response
  }

  private transientR2UnavailableResponse(c: Context, error: unknown): Response {
    cloudlogErr({
      requestId: c.get('requestId'),
      message: 'TUS handler hit transient R2 storage error',
      error,
      fileId: this.safeRequestFileId(c),
    })

    const response = c.json({
      error: 'upstream_unavailable',
      message: 'File storage temporarily unavailable. Retry the upload request.',
      moreInfo: { retryAfterSeconds: 1 },
    }, 503)
    response.headers.set('Retry-After', '1')
    response.headers.set('Tus-Resumable', TUS_VERSION)
    return response
  }

  private safeRequestFileId(c: Context): string | undefined {
    const paramId = c.req.param('id')
    if (paramId)
      return paramId
    try {
      return parseUploadMetadata(c, c.req.raw.headers).filename
    }
    catch {
      return undefined
    }
  }

  // forbid concurrent requests while running clsMethod
  exclusive(clsMethod: (c: Context) => Promise<Response>): (c: Context) => Promise<Response> {
    return async (c) => {
      const release = await this.requestGate.lock()
      if (this.resetting) {
        release()
        return this.retryableResponse(c)
      }
      try {
        return await clsMethod.bind(this)(c)
      }
      catch (e) {
        if (e instanceof UnrecoverableError) {
          try {
            const unrecoverableError = e as UnrecoverableError
            cloudlogErr({ requestId: c.get('requestId'), message: `Upload for ${unrecoverableError.r2Key} failed with unrecoverable error ${unrecoverableError.message}` })
            // this upload can never make progress, try to clean up
            await this.cleanup(unrecoverableError.r2Key)
          }
          catch (cleanupError) {
            // ignore errors cleaning up
            cloudlogErr({ requestId: c.get('requestId'), message: `error cleaning up ${cleanupError}` })
          }
        }
        throw e
      }
      finally {
        if (this.partsOnTheirWay.size > 0)
          await this.prepareReset(c)
        release()
      }
    }
  }

  // R2 did not answer in time: only a reset ends the calls and retry timers that are left. The upload
  // state goes to disk first. The caller (files.ts) resets the object once it has read the answer, and
  // requests that waited for the lock get a retryable answer.
  private async prepareReset(c: Context): Promise<void> {
    cloudlogErr({ requestId: c.get('requestId'), message: 'TUS handler resets, R2 did not answer', parts: this.partsOnTheirWay.size, fileId: this.safeRequestFileId(c) })
    this.resetting = true
    try {
      await this.ctx.storage.sync()
    }
    catch (error) {
      cloudlogErr({ requestId: c.get('requestId'), message: 'TUS handler could not sync before its reset', error })
    }
    // Do not remove: it ends with the object.
    setTimeout(() => this.reset(), RESET_FALLBACK_MS)
  }

  private reset(): void {
    for (const part of this.partsOnTheirWay.keys())
      isolateParts.delete(part)
    this.ctx.abort(UPLOAD_HANDLER_RESET_REASON)
  }

  override async fetch(request: Request): Promise<Response> {
    if (request.url === UPLOAD_HANDLER_RESET_URL) {
      // Throws in the caller with UPLOAD_HANDLER_RESET_REASON.
      if (this.resetting)
        this.reset()
      return new Response(null, { status: 204 })
    }
    // Pass env + DO state so shared middleware (onError alerts, backgroundTask)
    // gets bindings and a waitUntil-capable context instead of throwing.
    const response = await this.router.fetch(request, this.env, this.ctx as unknown as Parameters<typeof this.router.fetch>[2])
    if (!this.resetting)
      return response
    const lastResponse = new Response(response.body, response)
    lastResponse.headers.set(X_UPLOAD_HANDLER_RESET, '1')
    return lastResponse
  }

  override async alarm() {
    return await this.cleanup()
  }

  private async getStoredUploadState(): Promise<{ offset: number | undefined, info: StoredUploadInfo | undefined }> {
    const info: StoredUploadInfo | undefined = await this.ctx.storage.get(UPLOAD_INFO_KEY)
    if (info?.uploadOffset != null) {
      return { offset: info.uploadOffset, info }
    }
    const legacyOffset: number | undefined = await this.ctx.storage.get(UPLOAD_OFFSET_KEY)
    return { offset: legacyOffset, info }
  }

  private async persistUploadState(uploadInfo: StoredUploadInfo, uploadOffset: number): Promise<void> {
    uploadInfo.uploadOffset = uploadOffset
    this.persistedToStorage = true
    await this.ctx.storage.put(UPLOAD_INFO_KEY, uploadInfo)
  }

  private async ensureAlarm(expirationMs = Date.now() + UPLOAD_EXPIRATION_MS): Promise<Date> {
    if (this.cachedAlarmMs != null)
      return new Date(this.cachedAlarmMs)
    const expiration = new Date(expirationMs)
    await this.ctx.storage.setAlarm(expiration)
    this.cachedAlarmMs = expirationMs
    return expiration
  }

  async initCreate(c: Context, uploadMetadata: UploadMetadata) {
    cloudlog({
      requestId: c.get('requestId'),
      message: 'TUS initCreate - start',
      metadata: uploadMetadata,
    })

    const r2Key = uploadMetadata.filename ?? ''
    if (r2Key == null) {
      cloudlog({
        requestId: c.get('requestId'),
        message: 'TUS initCreate - r2Key is null',
        metadata: uploadMetadata,
      })
      throw new HTTPException(400, {
        res: c.json({
          error: 'bad_filename_metadata',
          message: 'Filename metadata is missing or invalid',
          moreInfo: { metadata: uploadMetadata, requestId: c.get('requestId') },
        }),
      })
    }

    cloudlog({
      requestId: c.get('requestId'),
      message: 'TUS initCreate - r2Key extracted',
      r2Key,
    })

    const { offset: existingUploadOffset, info: existingUploadInfo } = await this.getStoredUploadState()
    const hasExistingState = existingUploadOffset != null || existingUploadInfo != null
    if (existingUploadOffset != null && existingUploadOffset > 0) {
      cloudlog({
        requestId: c.get('requestId'),
        message: 'TUS initCreate - duplicate upload detected, cleaning up',
        r2Key,
        existingUploadOffset,
      })
      await this.cleanup(r2Key)
      throw new HTTPException(409, {
        res: c.json({
          error: 'duplicate_upload',
          message: 'Upload already exists',
          moreInfo: { r2Key, existingUploadOffset, requestId: c.get('requestId') },
        }),
      })
    }

    const contentType = c.req.header('Content-Type')
    cloudlog({
      requestId: c.get('requestId'),
      message: 'TUS initCreate - checking content type',
      contentType,
    })

    if (contentType != null && normalizeContentType(contentType) !== TUS_UPLOAD_CONTENT_TYPE) {
      cloudlog({
        requestId: c.get('requestId'),
        message: 'TUS initCreate - invalid content type',
        contentType,
        expected: TUS_UPLOAD_CONTENT_TYPE,
      })
      throw new HTTPException(415, {
        res: c.json({
          error: 'invalid_content_type',
          message: 'Create only supports application/offset+octet-stream content-type',
          moreInfo: { contentType, requestId: c.get('requestId') },
        }),
      })
    }

    const contentLength = readIntFromHeader(c.req.raw.headers, 'Content-Length')
    if (!Number.isNaN(contentLength) && contentLength > 0 && contentType == null) {
      cloudlog({
        requestId: c.get('requestId'),
        message: 'TUS initCreate - content-type required for body',
        contentLength,
      })
      throw new HTTPException(415, {
        res: c.json({
          error: 'missing_content_type',
          message: 'Body requires application/offset+octet-stream content-type',
          moreInfo: { contentLength, requestId: c.get('requestId') },
        }),
      })
    }

    const hasContent = c.req.raw.body != null && contentType != null
    const uploadLength = readIntFromHeader(c.req.raw.headers, 'Upload-Length')
    const uploadDeferLength = readIntFromHeader(c.req.raw.headers, 'Upload-Defer-Length')

    cloudlog({
      requestId: c.get('requestId'),
      message: 'TUS initCreate - checking upload length headers',
      uploadLength,
      uploadDeferLength,
      hasContent,
    })

    if (Number.isNaN(uploadLength) && Number.isNaN(uploadDeferLength)) {
      cloudlog({
        requestId: c.get('requestId'),
        message: 'TUS initCreate - missing upload length header',
      })
      throw new HTTPException(400, {
        res: c.json({
          error: 'missing_upload_length',
          message: 'Must contain Upload-Length or Upload-Defer-Length header',
          moreInfo: { requestId: c.get('requestId') },
        }),
      })
    }

    if (!Number.isNaN(uploadDeferLength) && uploadDeferLength !== 1) {
      cloudlog({
        requestId: c.get('requestId'),
        message: 'TUS initCreate - invalid Upload-Defer-Length',
        uploadDeferLength,
      })
      throw new HTTPException(400, {
        res: c.json({
          error: 'bad_upload_defer_length',
          message: 'Invalid Upload-Defer-Length value',
          moreInfo: { uploadDeferLength, requestId: c.get('requestId') },
        }),
      })
    }

    cloudlog({
      requestId: c.get('requestId'),
      message: 'TUS initCreate - validation complete',
      r2Key,
      uploadLength,
      hasContent,
    })

    return {
      r2Key,
      uploadLength,
      hasContent,
      hasExistingState,
    }
  }

  // create a new TUS upload
  async create(c: Context): Promise<Response> {
    cloudlog({
      requestId: c.get('requestId'),
      message: 'TUS create - start',
      url: c.req.url,
      method: c.req.method,
    })
    const uploadMetadata = parseUploadMetadata(c, c.req.raw.headers)
    cloudlog({
      requestId: c.get('requestId'),
      message: 'TUS create - parsed metadata',
      metadata: uploadMetadata,
    })
    const checksum = parseChecksum(c.req.raw.headers)
    cloudlog({
      requestId: c.get('requestId'),
      message: 'TUS create - parsed checksum',
      checksum,
    })

    const { r2Key, uploadLength, hasContent, hasExistingState } = await this.initCreate(c, uploadMetadata)
    cloudlog({
      requestId: c.get('requestId'),
      message: 'TUS create - initialized',
      r2Key,
      uploadLength,
      hasContent,
    })

    const uploadInfo: StoredUploadInfo = { r2Key, hasTempObject: false }

    const expiration = new Date(Date.now() + UPLOAD_EXPIRATION_MS)
    if (!Number.isNaN(uploadLength)) {
      uploadInfo.uploadLength = uploadLength
    }
    if (checksum != null) {
      uploadInfo.checksum = checksum
    }
    if (uploadMetadata.filetype) {
      uploadInfo.contentType = uploadMetadata.filetype
    }
    const tusSessionId = c.req.raw?.headers?.get(STATELESS_TUS_SESSION_HEADER)?.trim()
    if (tusSessionId) {
      uploadInfo.tusSessionId = tusSessionId
    }

    const uploadLocation = new URL(encodeR2KeyForUploadLocation(r2Key), c.req.url.endsWith('/') ? c.req.url : `${c.req.url}/`)

    // Zero-byte creates and single-part creation-with-upload can complete in one shot
    // without paying DO alarm + storage write units unless the stream stops early.
    const canDeferPersistence = (!hasContent && uploadLength === 0)
      || (hasContent && !Number.isNaN(uploadLength) && uploadLength <= BUFFER_SIZE)

    this.persistedToStorage = hasExistingState
    this.hasTempObjectInMemory = false
    // Parts of an abandoned upload to this key may still be on their way. A new upload can have other
    // bytes, so it never shares their multipart upload.
    this.multipart = undefined
    this.parts = []
    if (!canDeferPersistence) {
      await this.ensureAlarm(expiration.getTime())
      await this.persistUploadState(uploadInfo, 0)
    }

    const result = hasContent
      ? await this.appendBody(c, r2Key, c.req.raw.body as ReadableStream<Uint8Array>, 0, uploadInfo)
      : { uploadOffset: 0, object: null as R2Object | null }
    const uploadOffset = result.uploadOffset
    if (!hasContent && uploadLength === 0) {
      result.object = await this.r2Put(c, r2Key, new Uint8Array(), checksum, uploadInfo.contentType, uploadInfo.tusSessionId)
      if (this.persistedToStorage)
        await this.cleanup()
    }
    const receipt = await this.completedUploadReceipt(c, r2Key, uploadOffset, uploadInfo, result.object)
    return new Response(null, {
      status: 201,
      headers: new Headers({
        'Location': uploadLocation.href,
        'Upload-Expires': expiration.toString(),
        'Upload-Offset': uploadOffset.toString(),
        'Tus-Resumable': TUS_VERSION,
        'Access-Control-Allow-Origin': '*',
        'Access-Control-Allow-Methods': ALLOWED_METHODS,
        'Access-Control-Allow-Headers': ALLOWED_HEADERS,
        'Access-Control-Expose-Headers': EXPOSED_HEADERS,
        ...(receipt ? { [MANIFEST_SIZE_RECEIPT_HEADER]: receipt } : {}),
      }),
    })
  }

  // get the current upload offset to resume an upload
  async head(c: Context): Promise<Response> {
    cloudlog({ requestId: c.get('requestId'), message: 'in DO head detected' })
    const r2Key = c.req.param('id')
    if (!r2Key)
      return quickError(400, 'missing_upload_id', 'Missing upload id')

    let { offset, info } = await this.getStoredUploadState()
    let uploadLength: number | undefined
    let object: R2Object | null = null
    let readStartedAt = Date.now()
    const requestedSessionId = c.req.raw?.headers?.get(STATELESS_TUS_SESSION_HEADER)?.trim() || undefined
    if (offset != null && requestedSessionId != null && info?.tusSessionId !== requestedSessionId) {
      cloudlog({ requestId: c.get('requestId'), message: 'in DO files head active upload belongs to another session', r2Key })
      offset = undefined
      info = undefined
    }
    if (offset == null) {
      const headResponse = await this.retryBucket.head(r2Key)
      object = headResponse
      if (headResponse == null) {
        cloudlog({ requestId: c.get('requestId'), message: 'in DO files head headResponse is null' })
        return quickError(404, 'not_found', 'Not Found')
      }
      // For stateless upload HEAD retries, an existing R2 object only proves completion if it
      // carries this session's ID; otherwise it is an older object being replaced.
      if (requestedSessionId != null && headResponse.customMetadata?.[STATELESS_TUS_SESSION_METADATA_KEY] !== requestedSessionId) {
        cloudlog({ requestId: c.get('requestId'), message: 'in DO files head existing object belongs to another session', r2Key })
        return quickError(404, 'not_found', 'Not Found')
      }
      offset = headResponse.size
      uploadLength = headResponse.size
    }
    else {
      if (isUploadKeyMismatch(info, r2Key)) {
        cloudlog({ requestId: c.get('requestId'), message: 'in DO files head upload key mismatch', r2Key })
        return quickError(400, 'upload_key_mismatch', 'Upload key does not match the created upload')
      }
      uploadLength = info?.uploadLength
    }

    const headers = new Headers({
      'Upload-Offset': offset?.toString() ?? '0',
      'Upload-Expires': (await this.expirationTime()).toString(),
      'Cache-Control': 'no-store',
      'Tus-Resumable': TUS_VERSION,
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': ALLOWED_METHODS,
      'Access-Control-Allow-Headers': ALLOWED_HEADERS,
      'Access-Control-Expose-Headers': EXPOSED_HEADERS,
    })
    if (uploadLength != null) {
      headers.set('Upload-Length', uploadLength.toString())
    }
    if (offset === uploadLength && this.receiptSecret) {
      if (!object) {
        readStartedAt = Date.now()
        object = await this.retryBucket.head(r2Key)
      }
      if (object?.size === offset && object.key === r2Key) {
        try {
          headers.set(MANIFEST_SIZE_RECEIPT_HEADER, await createManifestSizeReceipt(this.receiptSecret, this.receiptBucket, r2Key, manifestSizeReceiptEvidenceFromR2(object, 'r2_read', readStartedAt)))
        }
        catch (error) {
          cloudlogErr({ requestId: c.get('requestId'), message: 'TUS HEAD receipt evidence unavailable', error })
          throw quickError(503, 'upstream_unavailable', 'File storage evidence temporarily unavailable', undefined, error, { alert: false })
        }
      }
    }
    return new Response(null, { headers })
  }

  // append to the upload at the current upload offset
  async patch(c: Context): Promise<Response> {
    const r2Key = c.req.param('id')
    if (!r2Key)
      return quickError(400, 'missing_upload_id', 'Missing upload id')
    cloudlog({ requestId: c.get('requestId'), message: 'in DO patch', r2Key })

    let { offset: uploadOffset, info: uploadInfo } = await this.getStoredUploadState()
    if (uploadOffset == null) {
      cloudlog({ requestId: c.get('requestId'), message: 'in DO files patch uploadOffset is null' })
      return c.text('Not Found', 404)
    }
    this.persistedToStorage = true
    const currentUploadOffset = uploadOffset

    const headerOffset = readIntFromHeader(c.req.raw.headers, 'Upload-Offset')
    if (uploadOffset !== headerOffset) {
      cloudlog({ requestId: c.get('requestId'), message: 'in DO files patch incorrect upload offset' })
      return c.text('incorrect upload offset', 409)
    }

    if (uploadInfo == null) {
      throw new UnrecoverableError('existing upload should have had uploadInfo', r2Key)
    }
    const requestedSessionId = c.req.raw?.headers?.get(STATELESS_TUS_SESSION_HEADER)?.trim() || undefined
    if (requestedSessionId != null && uploadInfo.tusSessionId !== requestedSessionId) {
      cloudlog({ requestId: c.get('requestId'), message: 'in DO files patch upload session mismatch', r2Key })
      return c.text('Not Found', 404)
    }
    if (isUploadKeyMismatch(uploadInfo, r2Key)) {
      cloudlog({ requestId: c.get('requestId'), message: 'in DO files patch upload key mismatch', r2Key })
      return quickError(400, 'upload_key_mismatch', 'Upload key does not match the created upload')
    }
    const headerUploadLength = readIntFromHeader(c.req.raw.headers, 'Upload-Length')
    if (uploadInfo.uploadLength != null && !Number.isNaN(headerUploadLength) && uploadInfo.uploadLength !== headerUploadLength) {
      cloudlog({ requestId: c.get('requestId'), message: 'in DO files patch upload length cannot change' })
      return c.text('upload length cannot change', 400)
    }

    if (uploadInfo.uploadLength == null && !Number.isNaN(headerUploadLength)) {
      uploadInfo.uploadLength = headerUploadLength
      await this.persistUploadState(uploadInfo, currentUploadOffset)
    }

    if (c.req.raw.body == null) {
      cloudlog({ requestId: c.get('requestId'), message: 'in DO files patch must provide request body' })
      return c.text('Must provide request body', 400)
    }

    try {
      const result = await this.appendBody(c, r2Key, c.req.raw.body, currentUploadOffset, uploadInfo)
      uploadOffset = result.uploadOffset

      const receipt = await this.completedUploadReceipt(c, r2Key, uploadOffset, uploadInfo, result.object)
      return new Response(null, {
        status: 204,
        headers: new Headers({
          'Upload-Offset': uploadOffset.toString(),
          'Upload-Expires': (await this.expirationTime()).toString(),
          'Tus-Resumable': TUS_VERSION,
          'Access-Control-Allow-Origin': '*',
          'Access-Control-Allow-Methods': ALLOWED_METHODS,
          'Access-Control-Allow-Headers': ALLOWED_HEADERS,
          'Access-Control-Expose-Headers': EXPOSED_HEADERS,
          ...(receipt ? { [MANIFEST_SIZE_RECEIPT_HEADER]: receipt } : {}),
        }),
      })
    }
    catch (error) {
      if (error instanceof TusClientDisconnectedError) {
        const { offset: storedOffset } = await this.getStoredUploadState()
        const offsetAfterAbort = typeof storedOffset === 'number' ? storedOffset : currentUploadOffset
        const declaredLength = uploadInfo.uploadLength
        const uploadComplete = declaredLength != null && offsetAfterAbort >= declaredLength
        if (uploadComplete) {
          cloudlog({
            requestId: c.get('requestId'),
            message: 'TUS PATCH error after declared upload length reached, not treating as client abort',
            r2Key,
            uploadOffset: offsetAfterAbort,
          })
          throw error
        }
        cloudlog({
          requestId: c.get('requestId'),
          message: 'TUS PATCH aborted, returning resumable offset',
          r2Key,
          uploadOffset: offsetAfterAbort,
        })
        return new Response(null, {
          status: error.status,
          headers: new Headers({
            'Upload-Offset': String(offsetAfterAbort),
            'Upload-Expires': (await this.expirationTime()).toString(),
            'Tus-Resumable': TUS_VERSION,
            'Access-Control-Allow-Origin': '*',
            'Access-Control-Allow-Methods': ALLOWED_METHODS,
            'Access-Control-Allow-Headers': ALLOWED_HEADERS,
            'Access-Control-Expose-Headers': EXPOSED_HEADERS,
          }),
        })
      }
      throw error
    }
  }

  async completedUploadReceipt(c: Context, r2Key: string, uploadOffset: number, uploadInfo: StoredUploadInfo, object: R2Object | null): Promise<string | null> {
    if (!this.receiptSecret || uploadInfo.uploadLength !== uploadOffset || object?.size !== uploadOffset || object.key !== r2Key)
      return null
    try {
      return await createManifestSizeReceipt(this.receiptSecret, this.receiptBucket, r2Key, manifestSizeReceiptEvidenceFromR2(object, 'r2_upload'))
    }
    catch (error) {
      cloudlogErr({ requestId: c.get('requestId'), message: 'TUS upload receipt evidence unavailable, checking exact R2 metadata', error })
      // Only exceptional write evidence (for example provider clock skew) uses a
      // fresh exact-key read. Normal completions never add a per-file HEAD.
      const readStartedAt = Date.now()
      try {
        const readObject = await this.retryBucket.head(r2Key)
        if (!readObject || readObject.key !== r2Key || readObject.size !== uploadOffset)
          throw new Error('Completed upload metadata is unavailable')
        return await createManifestSizeReceipt(this.receiptSecret, this.receiptBucket, r2Key, manifestSizeReceiptEvidenceFromR2(readObject, 'r2_read', readStartedAt))
      }
      catch (readError) {
        throw quickError(503, 'upstream_unavailable', 'Upload completed but storage evidence is temporarily unavailable', undefined, readError, { alert: false })
      }
    }
  }

  // Start sending a part. The caller records it later, in order, with recordOldestPart.
  private sendPart(r2Key: string, run: PartRun, bytes: Uint8Array, offsetAfter: number): SentPart {
    if (this.multipart == null) {
      throw new UnrecoverableError('cannot upload a part with no multipart upload', r2Key)
    }
    const isolatePart: IsolatePart = { sentAt: Date.now() }
    isolateParts.add(isolatePart)
    const settle = (state: 'stored' | 'failed') => {
      isolateParts.delete(isolatePart)
      this.partsOnTheirWay.delete(isolatePart)
      part.state = state
    }
    const part: SentPart = {
      state: 'sending',
      bytes,
      offsetAfter,
      upload: this.multipart.uploadPart(this.parts.length + run.sent.length + 1, bytes).then((uploadedPart) => {
        settle('stored')
        run.stored++
        run.r2Ms += Date.now() - isolatePart.sentAt
        return uploadedPart
      }, (error) => {
        settle('failed')
        throw error
      }),
    }
    // Whoever waits for the part sees the error. Nobody does when an earlier part failed.
    this.partsOnTheirWay.set(isolatePart, part.upload.catch(() => {}))
    return part
  }

  // Wait for the oldest part and store it with the new offset. Only the request that holds the lock
  // records parts, one by one and in order, so the offset never covers a part R2 has not confirmed.
  private async recordOldestPart(c: Context, r2Key: string, uploadInfo: StoredUploadInfo, run: PartRun): Promise<void> {
    const { bytes, offsetAfter } = run.sent[0]
    const storedPart: StoredR2Part = { part: await this.waitForPart(c, r2Key, run, run.sent[0]), length: bytes.byteLength }
    const writePart = this.ctx.storage.put((this.parts.length + 1).toString(), storedPart)
    const writeState = this.persistUploadState(uploadInfo, offsetAfter)
    await Promise.all([writePart, writeState])
    this.parts.push(storedPart)
    run.sent.shift()
    run.spareBuffers.push(bytes.buffer as ArrayBuffer)
  }

  // The request ends early: keep the parts the client already sent, so its resume starts after them.
  // Returns false if R2 did not confirm them all in time.
  private async recordPartsBeforeLeaving(c: Context, r2Key: string, uploadInfo: StoredUploadInfo, run: PartRun): Promise<boolean> {
    run.leaveBy ??= Date.now() + LEAVE_TIMEOUT_MS
    try {
      // cleanup() drops the multipart upload: then there is nothing to resume.
      while (run.sent.length > 0 && this.multipart != null)
        await this.recordOldestPart(c, r2Key, uploadInfo, run)
      return run.sent.length === 0
    }
    catch (error) {
      cloudlogErr({ requestId: c.get('requestId'), message: 'TUS parts not recorded before the request ended', error, r2Key })
      return false
    }
  }

  // Every way out of appendBody ends here. Wait for the parts on their way, for a limited time.
  // exclusive() resets the object if one is still pending after that.
  private async leave(run: PartRun): Promise<void> {
    if (this.partsOnTheirWay.size === 0)
      return
    run.leaveBy ??= Date.now() + LEAVE_TIMEOUT_MS
    let timer: ReturnType<typeof setTimeout> | undefined
    const timeout = new Promise<void>((resolve) => {
      timer = setTimeout(resolve, Math.max(0, run.leaveBy! - Date.now()))
    })
    await Promise.race([Promise.all(this.partsOnTheirWay.values()), timeout])
    clearTimeout(timer)
  }

  private mayReadAhead(run: PartRun): boolean {
    return run.sent.length < run.maxSent
      && countIsolateParts() <= MAX_ISOLATE_PARTS_TO_READ_AHEAD
  }

  async finishBody(c: Context, r2Key: string, uploadOffset: number, uploadInfo: StoredUploadInfo, part: FinalPart | ErrorPart, run: PartRun): Promise<AppendBodyResult> {
    let object: R2Object | null = null
    const newLength = uploadOffset + part.bytes.byteLength
    const finished = uploadInfo.uploadLength != null && newLength === uploadInfo.uploadLength
    // the last part can be less than the 5mb min part size
    const lastPart = finished && this.multipart ? this.sendPart(r2Key, run, part.bytes, newLength) : undefined
    while (run.sent.length > 0)
      await this.recordOldestPart(c, r2Key, uploadInfo, run)

    if (!finished) {
      // write the partial part to a temporary object so we can rehydrate it
      // later, and then we're done
      await this.ensureAlarm()
      await this.r2Put(c, this.tempkey(), part.bytes)
      this.hasTempObjectInMemory = true
      uploadInfo.hasTempObject = true
      await this.persistUploadState(uploadInfo, newLength)
    }
    else if (!lastPart) {
      // all the bytes fit into a single in memory buffer, so we can just upload
      // it directly without using multipart
      object = await this.r2Put(c, r2Key, part.bytes, run.checksum, uploadInfo.contentType, uploadInfo.tusSessionId)
      await this.cleanup(undefined, uploadInfo)
    }
    else {
      const uploadedPart = await this.waitForPart(c, r2Key, run, lastPart)
      this.parts.push({ part: uploadedPart, length: part.bytes.byteLength })
      object = await this.r2CompleteMultipartUpload(c, r2Key, await run.digester.digest(), run.checksum)
      await this.cleanup(undefined, uploadInfo)
    }
    return { uploadOffset: newLength, object }
  }

  // Append body and retain the metadata of a successfully completed R2 write.
  //
  // The body is streamed into a fixed length buffer. If the object fits into a single
  // buffer, it's uploaded directly. Otherwise, each full buffer is uploaded to a
  // multipart transaction, and the next buffer is filled meanwhile.
  //
  // Part N always holds the same bytes of the upload (all parts but the last are BUFFER_SIZE), and the
  // ETag of an R2 part is the MD5 of its bytes. So a part that was not recorded (R2 stuck, object
  // reset) is sent again under the same number, and a late write of the first attempt changes nothing.
  // https://developers.cloudflare.com/r2/objects/upload-objects/
  //
  // If the stream ends but we have not hit uploadLength (either due to an error or a
  // partial upload), the remaining buffer is written to a temporary object. When
  // the upload is resumed, we retrieve the temporary and repopulate the buffer.
  //
  // If the client provides a checksum we need to do two things:
  // A. Reject the upload if it doesn't match the provided checksum
  // B. Once the object is uploaded, return the checksum on subsequent GET/HEAD requests
  //
  // Depending on how the object is uploaded, we achieve A and B different ways. If the object can be uploaded without
  // using multipart upload, R2 provides support for A and B directly. Otherwise, we support B by
  // adding custom metadata to the object when we create the multipart upload. For A, if the client manages to upload
  // the object in one-shot we calculate the digest as it comes in. Otherwise, after the multipart upload is
  // finished, we retrieve the object from R2 and recompute the digest.
  async appendBody(c: Context, r2Key: string, body: ReadableStream<Uint8Array>, uploadOffset: number, uploadInfo: StoredUploadInfo): Promise<AppendBodyResult> {
    let object: R2Object | null = null
    if ((uploadInfo.uploadLength ?? 0) > MAX_UPLOAD_LENGTH_BYTES) {
      await this.cleanup(r2Key)
      cloudlog({ requestId: c.get('requestId'), message: 'files append body Upload-Length exceeds maximum upload size' })
      throw new HTTPException(413, { message: 'Upload-Length exceeds maximum upload size' })
    }

    // Size the buffer to the upload when it fits under BUFFER_SIZE to avoid allocating 5 MB per small delta file.
    const bufferSize = uploadInfo.uploadLength != null && uploadInfo.uploadLength < BUFFER_SIZE
      ? Math.max(1024, uploadInfo.uploadLength)
      : BUFFER_SIZE
    const mem = new WritableStreamBuffer(new ArrayBuffer(bufferSize))

    const requestedOffset = uploadOffset
    uploadOffset = await this.resumeUpload(r2Key, uploadOffset, uploadInfo, mem)

    const isSinglePart = uploadInfo.uploadLength != null && uploadInfo.uploadLength <= BUFFER_SIZE
    const checksum: Uint8Array | undefined = uploadInfo.checksum
    // optimization: only bother calculating the stream's checksum if the client provided it, and we're not resuming
    const digester: Digester = checksum != null && uploadOffset === 0 && !isSinglePart ? sha256Digester() : noopDigester()

    const startedAt = Date.now()
    const run: PartRun = { sent: [], maxSent: this.partsInFlight, digester, checksum, spareBuffers: [], stored: 0, r2Ms: 0, waitMs: 0 }
    try {
      for await (const part of generateParts(c, body, mem)) {
        while (run.sent.length > 0 && run.sent[0].state !== 'sending')
          await this.recordOldestPart(c, r2Key, uploadInfo, run)

        const newLength = uploadOffset + part.bytes.byteLength
        await this.refuseLongerBody(c, r2Key, uploadInfo, newLength)

        if (part.kind === 'error' && !await this.recordPartsBeforeLeaving(c, r2Key, uploadInfo, run)) {
          // R2 is stuck. The client resumes from the recorded parts.
          return { uploadOffset: uploadInfo.uploadOffset ?? requestedOffset, object }
        }

        await digester.update(part.bytes)
        if (part.kind !== 'intermediate') {
          const result = await this.finishBody(c, r2Key, uploadOffset, uploadInfo, part, run)
          uploadOffset = result.uploadOffset
          object = result.object ?? object
          continue
        }

        this.multipart ??= await this.r2CreateMultipartUpload(r2Key, uploadInfo)
        run.sent.push(this.sendPart(r2Key, run, part.bytes, newLength))
        uploadOffset = newLength
        while (run.sent.length > 0 && !this.mayReadAhead(run))
          await this.recordOldestPart(c, r2Key, uploadInfo, run)
        // The parts on their way keep their buffers, so read on into a free one.
        mem.buf = run.spareBuffers.pop() ?? new ArrayBuffer(BUFFER_SIZE)
      }
    }
    catch (error) {
      await this.recordPartsBeforeLeaving(c, r2Key, uploadInfo, run)
      throw error
    }
    finally {
      await this.leave(run)
      if (run.stored > 0)
        cloudlog({ requestId: c.get('requestId'), message: 'TUS part timing', parts: run.stored, r2Ms: run.r2Ms, waitMs: run.waitMs, totalMs: Date.now() - startedAt })
    }
    return { uploadOffset, object }
  }

  private async refuseLongerBody(c: Context, r2Key: string, uploadInfo: StoredUploadInfo, newLength: number): Promise<void> {
    if (uploadInfo.uploadLength != null && newLength > uploadInfo.uploadLength) {
      await this.cleanup(r2Key)
      cloudlog({ requestId: c.get('requestId'), message: 'files append body body exceeds Upload-Length' })
      throw new HTTPException(413, { message: 'body exceeds Upload-Length' })
    }
    if (newLength > MAX_UPLOAD_LENGTH_BYTES) {
      await this.cleanup(r2Key)
      cloudlog({ requestId: c.get('requestId'), message: 'files append body body exceeds maximum upload size' })
      throw new HTTPException(413, { message: 'body exceeds maximum upload size' })
    }
  }

  // Check a checksum, throwing a 415 if the checksum does not match
  async checkChecksum(c: Context, r2Key: string, expected: Uint8Array, actual: ArrayBuffer) {
    if (!Buffer.from(actual).equals(expected)) {
      await this.cleanup(r2Key)
      cloudlog({ requestId: c.get('requestId'), message: 'files checksum checksum does not match' })
      throw new HTTPException(415, { message: `The SHA-256 checksum you specified ${toBase64(actual)} did not match what we received ${toBase64(expected)}.` })
    }
  }

  // Compute the SHA-256 checksum of a remote r2 object
  async retrieveChecksum(r2Key: string): Promise<ArrayBuffer> {
    const body = await this.retryBucket.get(r2Key)
    if (body == null) {
      throw new UnrecoverableError(`Object ${r2Key} not found directly after uploading`, r2Key)
    }
    // @ts-expect-error-next-line
    const digest = new crypto.DigestStream('SHA-256')
    await body.body.pipeTo(digest)
    return await digest.digest
  }

  // Prepare to begin uploading from uploadOffset.
  // Resume any ongoing multipart upload, and fetch stashed temporary object from R2 into mem.
  //
  // Return the uploadOffset for the first byte of mem
  async resumeUpload(r2Key: string, uploadOffset: number, uploadInfo: StoredUploadInfo, mem: WritableStreamBuffer): Promise<number> {
    if (uploadOffset === 0) {
      return 0
    }

    // Resume any existing multipart upload
    const partOffset = await this.hydrateParts(r2Key, uploadOffset, uploadInfo)
    if (partOffset === uploadOffset) {
      // the uploadOffset the client is starting at picks up exactly at the end
      // of the last multipart part we uploaded
      return partOffset
    }

    // Otherwise, we should have stashed a temporary object in R2 with whatever was
    // left-over after the last part we uploaded
    const tempobj = await this.retryBucket.get(this.tempkey())
    if (tempobj == null) {
      throw new UnrecoverableError(`we claimed to have ${uploadOffset} bytes, only had ${partOffset}`, r2Key)
    }
    this.hasTempObjectInMemory = true
    if (partOffset + tempobj.size !== uploadOffset) {
      throw new UnrecoverableError(`we claimed to have ${uploadOffset} bytes,  had ${partOffset + tempobj.size}`, r2Key)
    }

    // Fill mem with the temporary object
    if (tempobj.size > mem.buf.byteLength) {
      throw new UnrecoverableError(`bad temp object ${this.tempkey()} of length ${tempobj.size}`, r2Key)
    }

    // copy into our temp buffer
    await tempobj.body.pipeTo(new WritableStream({
      write(chunk) {
        return mem.write(chunk)
      },
    }))

    // return the location in the overall upload where our memory buffer starts
    return uploadOffset - tempobj.size
  }

  // load part infos from durable object storage
  async hydrateParts(r2Key: string, uploadOffset: number, uploadInfo: StoredUploadInfo): Promise<number> {
    if (this.multipart != null) {
      return this.parts
        .map(p => p.length)
        .reduce((a, b) => a + b, 0)
    }

    let partOffset = 0
    for (; ;) {
      const part: StoredR2Part | undefined = await this.ctx.storage.get((this.parts.length + 1).toString())
      if (part == null) {
        break
      }
      partOffset += part.length
      if (partOffset > uploadOffset) {
        // this part is past where we've told the client to start uploading
        break
      }
      this.parts.push(part)
    }
    if (this.parts.length > 0) {
      if (uploadInfo.multipartUploadId == null) {
        throw new UnrecoverableError(`had ${this.parts.length} stored parts but no stored multipartUploadId`, r2Key)
      }
      this.multipart = this.r2ResumeMultipartUpload(r2Key, uploadInfo.multipartUploadId)
    }
    return partOffset
  }

  async r2CreateMultipartUpload(r2Key: string, uploadInfo: StoredUploadInfo): Promise<RetryMultipartUpload> {
    const customMetadata: Record<string, string> = {}
    if (uploadInfo.checksum != null) {
      customMetadata[X_CHECKSUM_SHA256] = toBase64(uploadInfo.checksum)
    }
    if (uploadInfo.tusSessionId) {
      customMetadata[STATELESS_TUS_SESSION_METADATA_KEY] = uploadInfo.tusSessionId
    }
    const httpMetadata = buildFileHttpMetadata(uploadInfo.contentType)
    const upload = await this.retryBucket.createMultipartUpload(r2Key, { customMetadata, httpMetadata })
    uploadInfo.multipartUploadId = upload.r2MultipartUpload.uploadId
    this.persistedToStorage = true
    await this.ctx.storage.put(UPLOAD_INFO_KEY, uploadInfo)
    return upload
  }

  r2ResumeMultipartUpload(r2Key: string, multipartUploadId: string): RetryMultipartUpload {
    return this.retryBucket.resumeMultipartUpload(r2Key, multipartUploadId)
  }

  async r2Put(c: Context, r2Key: string, bytes: Uint8Array, checksum?: Uint8Array, contentType?: string, tusSessionId?: string): Promise<R2Object | null> {
    try {
      const httpMetadata = buildFileHttpMetadata(contentType)
      const customMetadata = tusSessionId ? { [STATELESS_TUS_SESSION_METADATA_KEY]: tusSessionId } : undefined
      return await this.retryBucket.put(r2Key, bytes, checksum as any, httpMetadata, customMetadata)
    }
    catch (e) {
      if (isR2ChecksumError(e)) {
        cloudlogErr({ requestId: c.get('requestId'), message: `checksum failure: ${e}` })
        await this.cleanup()
        cloudlog({ requestId: c.get('requestId'), message: 'files put checksum failure' })
        throw new HTTPException(415)
      }
      throw e
    }
  }

  private async waitForPart(c: Context, r2Key: string, run: PartRun, part: SentPart): Promise<R2UploadedPart> {
    const signal = run.leaveBy == null ? c.req.raw.signal : null
    const waitStartedAt = Date.now()
    let stopWaiting = (_error: Error) => {}
    const stopped = new Promise<never>((_, reject) => {
      stopWaiting = reject
    })
    const onAbort = () => stopWaiting(new TusClientDisconnectedError())
    const timer = setTimeout(() => stopWaiting(new Error('uploadPart: R2 did not answer in time, storage is temporarily unavailable')), run.leaveBy == null ? PART_TIMEOUT_MS : Math.max(0, run.leaveBy - Date.now()))
    signal?.addEventListener('abort', onAbort, { once: true })
    if (signal?.aborted)
      onAbort()
    try {
      return await Promise.race([part.upload, stopped])
    }
    catch (e) {
      if (isR2MultipartDoesNotExistError(e)) {
        // The multipart transaction we persisted no longer exists (expired or already completed).
        // Clean up durable-object state and return 409 so tus-js-client retries, HEAD sees 404, and
        // shipped CLIs restart the upload without treating this as a server failure.
        await this.cleanup(r2Key)
        throw new HTTPException(409, { message: 'multipart upload expired' })
      }
      throw e
    }
    finally {
      clearTimeout(timer)
      signal?.removeEventListener('abort', onAbort)
      run.waitMs += Date.now() - waitStartedAt
    }
  }

  async r2CompleteMultipartUpload(c: Context, r2Key: string, actualChecksum?: ArrayBuffer, expectedChecksum?: Uint8Array): Promise<R2Object> {
    if (this.multipart == null) {
      throw new UnrecoverableError('cannot call complete multipart with no multipart upload', r2Key)
    }

    // If we were able to calculate the streaming digest, we can accept or reject now.
    if (actualChecksum != null && expectedChecksum != null) {
      await this.checkChecksum(c, r2Key, expectedChecksum, actualChecksum)
    }

    const object = await this.multipart.complete(this.parts.map(storedPart => storedPart.part))

    // Otherwise we have to compute the digest from the finished upload
    if (actualChecksum == null && expectedChecksum != null) {
      await this.checkChecksum(c, r2Key, expectedChecksum, await this.retrieveChecksum(r2Key))
    }
    return object
  }

  tempkey(): string {
    return `temporary/${this.ctx.id.toString()}`
  }

  // Cleanup the state for this durable object. If r2Key is provided, the method will make
  // a best-effort attempt to clean any temporary R2 objects that may exist.
  //
  // Cleanup should be called when:
  // 1. The upload is successfully completed
  // 2. The server experiences an error condition where retrying would be futile. Cleanup ensures a subsequent retry
  //    will hit a 404.
  // 3. The client has made a mistake uploading that cannot be fixed by retrying with different arguments. e.g.,
  //    an upload with an incorrect checksum.
  async cleanup(r2Key?: string, knownUploadInfo?: StoredUploadInfo): Promise<void> {
    // try our best to clean up R2 state we may have left around, but
    // if we fail these objects/transactions will eventually expire
    try {
      let info = knownUploadInfo
      let storedOffset: number | undefined
      if (info == null && (r2Key != null || !this.hasTempObjectInMemory)) {
        const stored = await this.getStoredUploadState()
        info = stored.info
        storedOffset = stored.offset
      }
      // Only delete tempkey() when a partial chunk was actually stashed (or legacy state with non-zero offset).
      const shouldDeleteTemp = this.hasTempObjectInMemory
        || info?.hasTempObject === true
        || (info?.hasTempObject === undefined && ((info?.uploadOffset ?? storedOffset ?? 0) > 0 || (info == null && r2Key == null)))
      if (shouldDeleteTemp) {
        await this.retryBucket.delete(this.tempkey())
      }
      if (r2Key != null) {
        await this.hydrateParts(
          r2Key,
          info?.uploadOffset ?? storedOffset ?? 0,
          info ?? {},
        )
        if (this.multipart != null) {
          await this.multipart.abort()
        }
      }
    }
    catch (e) {
      cloudlog(`failed to cleanup R2 state: ${e}`)
    }

    this.multipart = undefined
    this.parts = []
    this.hasTempObjectInMemory = false
    if (this.persistedToStorage || knownUploadInfo == null) {
      await this.ctx.storage.deleteAll()
      await this.ctx.storage.deleteAlarm()
    }
    this.persistedToStorage = false
    this.cachedAlarmMs = null
  }

  // After this time, the upload can no longer be used
  async expirationTime(): Promise<Date> {
    if (this.cachedAlarmMs !== undefined) {
      return this.cachedAlarmMs == null ? new Date() : new Date(this.cachedAlarmMs)
    }
    const expiration = await this.ctx.storage.getAlarm()
    this.cachedAlarmMs = expiration
    if (expiration == null) {
      return new Date()
    }
    return new Date(expiration)
  }
}

export class AttachmentUploadHandler extends UploadHandler {}

class UnrecoverableError extends Error {
  r2Key: string

  constructor(message: string, r2Key: string) {
    super(message)
    this.name = this.constructor.name
    this.r2Key = r2Key
  }
}
