import type { Context } from 'hono'
import { Buffer } from 'node:buffer'
import { HTTPException } from 'hono/http-exception'
import { quickError } from '../utils/hono.ts'
import { cloudlog, cloudlogErr } from '../utils/logging.ts'
import { createManifestSizeReceipt, getManifestReceiptBucket, MANIFEST_SIZE_RECEIPT_HEADER, manifestSizeReceiptEvidenceFromR2 } from '../utils/manifest_size_receipt.ts'
import { getEnv } from '../utils/utils.ts'
import { parseChecksum, parseUploadMetadata } from './parse.ts'
import { DEFAULT_RETRY_PARAMS, isR2ChecksumError, isR2TransientError, RetryBucket } from './retry.ts'
import {
  ALLOWED_HEADERS,
  ALLOWED_METHODS,
  BUFFER_SIZE,
  buildFileHttpMetadata,
  encodeR2KeyForUploadLocation,
  EXPOSED_HEADERS,
  fromBase64,
  MAX_UPLOAD_LENGTH_BYTES,
  parseAppScopedAttachmentPath,
  readIntFromHeader,
  toBase64,
  TUS_CLIENT_DISCONNECTED_STATUS,
  TUS_VERSION,
  UPLOAD_EXPIRATION_MS,
  X_CHECKSUM_SHA256,
} from './util.ts'

const TUS_UPLOAD_CONTENT_TYPE = 'application/offset+octet-stream'
const STATELESS_TUS_TOKEN_PARAM = 't'
const STATELESS_TUS_HMAC_DOMAIN = 'capgo-tus-stateless-v1:'
const UNENCRYPTED_DELTA_SUFFIX_RE = /^[0-9a-f]{64}_.+$/
export const STATELESS_TUS_SESSION_HEADER = 'X-Capgo-Tus-Session-Id'
export const STATELESS_TUS_SESSION_METADATA_KEY = 'capgo-tus-sid'
const STATELESS_TUS_COMPLETED_CACHE_PREFIX = 'https://stateless-tus-completed.internal/v1/'

const encoder = new TextEncoder()
const decoder = new TextDecoder()

export interface StatelessTusTokenPayload {
  v: 1
  k: string
  l: number
  exp: number
  sid: string
  ct?: string
  cs?: string
  cap?: 1
}

export interface SinglePartPutResult {
  object: R2Object | null
  evidenceSource: 'r2_upload' | 'r2_read'
  readStartedAt?: number
  deduplicated: boolean
}

let cachedHmacSecret: string | null = null
let cachedHmacKey: Promise<CryptoKey> | null = null

function getStatelessTusHmacKey(secret: string): Promise<CryptoKey> {
  if (cachedHmacSecret === secret && cachedHmacKey)
    return cachedHmacKey

  cachedHmacSecret = secret
  cachedHmacKey = (async () => {
    const keyMaterial = await crypto.subtle.digest('SHA-256', encoder.encode(`${STATELESS_TUS_HMAC_DOMAIN}${secret}`))
    return await crypto.subtle.importKey('raw', keyMaterial, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign', 'verify'])
  })()
  return cachedHmacKey
}

function toBase64Url(bytes: Uint8Array | ArrayBuffer): string {
  const view = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes)
  return Buffer.from(view.buffer, view.byteOffset, view.byteLength)
    .toString('base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/g, '')
}

function fromBase64Url(value: string): Uint8Array | null {
  if (!value || !/^[A-Z0-9_-]+$/i.test(value))
    return null
  const padded = value.replace(/-/g, '+').replace(/_/g, '/') + '='.repeat((4 - (value.length % 4)) % 4)
  try {
    return new Uint8Array(Buffer.from(padded, 'base64'))
  }
  catch {
    return null
  }
}

function normalizeContentType(contentType: string | null | undefined): string | null {
  return contentType?.split(';', 1)[0]?.trim().toLowerCase() || null
}

/**
 * Unencrypted delta objects live at `orgs/<org>/apps/<app>/delta/<sha256_hex>_<filename>`.
 * Encrypted delta objects add a per-upload `<sessionKeyHex>/` directory segment before `<sha256_hex>_`,
 * so they never match this predicate.
 */
export function isUnencryptedContentAddressedDeltaKey(r2Key: string): boolean {
  const scope = parseAppScopedAttachmentPath(r2Key)
  if (scope?.kind !== 'scoped')
    return false
  const prefix = `orgs/${scope.owner_org}/apps/${scope.app_id}/delta/`
  if (!r2Key.startsWith(prefix))
    return false
  const suffix = r2Key.slice(prefix.length)
  return UNENCRYPTED_DELTA_SUFFIX_RE.test(suffix)
}

function toUint8Array(value: ArrayBuffer | Uint8Array): Uint8Array {
  return value instanceof Uint8Array ? value : new Uint8Array(value)
}

function bytesEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.byteLength !== b.byteLength)
    return false
  let diff = 0
  for (let i = 0; i < a.byteLength; i++)
    diff |= a[i]! ^ b[i]!
  return diff === 0
}

/**
 * Cryptographically verifies that an existing R2 object has identical length and SHA-256 digest
 * to `bytes` so skipping `R2.put()` can never preserve stale or mismatched data.
 */
export async function bytesMatchExistingR2Object(
  bytes: Uint8Array,
  existing: R2Object,
  precomputedSha256?: ArrayBuffer,
): Promise<boolean> {
  if (existing.size !== bytes.byteLength)
    return false

  if (existing.checksums?.sha256 == null)
    return false

  const actualSha256 = new Uint8Array(
    precomputedSha256 ?? await crypto.subtle.digest('SHA-256', bytes as Uint8Array<ArrayBuffer>),
  )
  return bytesEqual(actualSha256, toUint8Array(existing.checksums.sha256))
}

export async function signStatelessTusToken(secret: string, payload: StatelessTusTokenPayload): Promise<string> {
  const key = await getStatelessTusHmacKey(secret)
  const payloadBytes = encoder.encode(JSON.stringify(payload))
  const payloadPart = toBase64Url(payloadBytes)
  const sig = await crypto.subtle.sign('HMAC', key, encoder.encode(payloadPart))
  return `${payloadPart}.${toBase64Url(sig)}`
}

export async function verifyStatelessTusToken(
  secret: string,
  token: string,
  expectedR2Key: string,
  nowMs = Date.now(),
): Promise<StatelessTusTokenPayload | null> {
  const dot = token.indexOf('.')
  if (dot <= 0 || dot !== token.lastIndexOf('.'))
    return null

  const payloadPart = token.slice(0, dot)
  const sigPart = token.slice(dot + 1)
  const sigBytes = fromBase64Url(sigPart)
  const payloadBytes = fromBase64Url(payloadPart)
  if (!sigBytes || !payloadBytes)
    return null

  try {
    const key = await getStatelessTusHmacKey(secret)
    const valid = await crypto.subtle.verify('HMAC', key, sigBytes as Uint8Array<ArrayBuffer>, encoder.encode(payloadPart))
    if (!valid)
      return null

    const parsed = JSON.parse(decoder.decode(payloadBytes)) as Partial<StatelessTusTokenPayload>
    if (
      parsed.v !== 1
      || parsed.k !== expectedR2Key
      || typeof parsed.l !== 'number'
      || !Number.isSafeInteger(parsed.l)
      || parsed.l < 0
      || parsed.l > BUFFER_SIZE
      || typeof parsed.exp !== 'number'
      || !Number.isFinite(parsed.exp)
      || parsed.exp <= nowMs
      || typeof parsed.sid !== 'string'
      || parsed.sid.length === 0
    ) {
      return null
    }
    if (parsed.ct !== undefined && typeof parsed.ct !== 'string')
      return null
    if (parsed.cs !== undefined && typeof parsed.cs !== 'string')
      return null
    if (parsed.cap !== undefined && parsed.cap !== 1)
      return null

    return parsed as StatelessTusTokenPayload
  }
  catch {
    return null
  }
}

export function getStatelessTusTokenFromUrl(url: string): string | null {
  const token = new URL(url).searchParams.get(STATELESS_TUS_TOKEN_PARAM)
  return token && token.length > 0 ? token : null
}

export function stripStatelessTusTokenFromUrl(url: URL): void {
  url.searchParams.delete(STATELESS_TUS_TOKEN_PARAM)
}

async function verifyDeclaredChecksum(c: Context, bytes: Uint8Array, expectedChecksum: Uint8Array): Promise<ArrayBuffer> {
  const actualSha256Buffer = await crypto.subtle.digest('SHA-256', bytes as Uint8Array<ArrayBuffer>)
  const actualSha256 = new Uint8Array(actualSha256Buffer)
  if (!bytesEqual(actualSha256, expectedChecksum)) {
    cloudlog({ requestId: c.get('requestId'), message: 'stateless TUS checksum mismatch' })
    throw new HTTPException(415)
  }
  return actualSha256Buffer
}

async function tryReuseExistingDeltaObject(
  c: Context,
  headObject: (key: string) => Promise<R2Object | null>,
  r2Key: string,
  bytes: Uint8Array,
  computedSha256: ArrayBuffer | undefined,
  hitMessage: string,
  errorMessage: string,
): Promise<{ result: SinglePartPutResult | null, computedSha256: ArrayBuffer | undefined }> {
  try {
    const readStartedAt = Date.now()
    const existing = await headObject(r2Key)
    if (existing && existing.key === r2Key && existing.size === bytes.byteLength && existing.checksums?.sha256 != null) {
      const sha256 = computedSha256 ?? await crypto.subtle.digest('SHA-256', bytes as Uint8Array<ArrayBuffer>)
      if (await bytesMatchExistingR2Object(bytes, existing, sha256)) {
        cloudlog({ requestId: c.get('requestId'), message: hitMessage, r2Key, size: existing.size })
        return {
          result: { object: existing, evidenceSource: 'r2_read', readStartedAt, deduplicated: true },
          computedSha256: sha256,
        }
      }
      return { result: null, computedSha256: sha256 }
    }
  }
  catch (error) {
    cloudlogErr({ requestId: c.get('requestId'), message: errorMessage, r2Key, error })
  }
  return { result: null, computedSha256 }
}

/**
 * Writes a single-part object to R2, skipping the Class A `PutObject` when an identical
 * content-addressed delta object already exists (verified by exact key, size, and digest).
 *
 * Capability-bearing delta uploads skip the pre-PUT HEAD because `request_manifest_upload`
 * and the CLI's existence probe already proved the object absent (>99.5% miss rate).
 */
export async function putOrReuseSinglePart(
  c: Context,
  retryBucket: RetryBucket,
  r2Key: string,
  bytes: Uint8Array,
  options: {
    checksum?: Uint8Array
    contentType?: string
    checkExistingDelta?: boolean
    tusSessionId?: string
  },
): Promise<SinglePartPutResult> {
  const isUnencryptedDelta = isUnencryptedContentAddressedDeltaKey(r2Key)
  let computedSha256: ArrayBuffer | undefined
  let declaredChecksumVerified = false
  if (options.checkExistingDelta && isUnencryptedDelta) {
    if (options.checksum != null) {
      computedSha256 = await verifyDeclaredChecksum(c, bytes, options.checksum)
      declaredChecksumVerified = true
    }

    const dedup = await tryReuseExistingDeltaObject(
      c,
      key => retryBucket.head(key),
      r2Key,
      bytes,
      computedSha256,
      'stateless TUS skipped redundant R2 put for identical delta object',
      'stateless TUS dedup HEAD failed, proceeding with R2 put',
    )
    computedSha256 = dedup.computedSha256
    if (dedup.result)
      return dedup.result
  }

  try {
    const httpMetadata = buildFileHttpMetadata(options.contentType)
    // Persist R2 SHA-256 checksum metadata on unencrypted content-addressed delta puts so future
    // dedup HEAD checks can verify identity strictly with SHA-256.
    if (options.checksum == null && isUnencryptedDelta && computedSha256 == null)
      computedSha256 = await crypto.subtle.digest('SHA-256', bytes as Uint8Array<ArrayBuffer>)
    const putChecksum = options.checksum ?? computedSha256
    const customMetadata = options.tusSessionId
      ? { [STATELESS_TUS_SESSION_METADATA_KEY]: options.tusSessionId }
      : undefined
    const object = await retryBucket.put(r2Key, bytes, putChecksum as any, httpMetadata, customMetadata)
    return { object, evidenceSource: 'r2_upload', deduplicated: false }
  }
  catch (error) {
    if (isR2ChecksumError(error)) {
      cloudlogErr({ requestId: c.get('requestId'), message: `checksum failure: ${error}` })
      throw new HTTPException(415)
    }
    if (isR2TransientError(error)) {
      // For unencrypted content-addressed delta objects, a concurrent upload or a prior retry
      // whose response was lost may already have committed the exact same bytes to R2.
      if (isUnencryptedDelta) {
        if (options.checksum != null && !declaredChecksumVerified)
          computedSha256 = await verifyDeclaredChecksum(c, bytes, options.checksum)

        const singleHead = (key: string) => retryBucket.bucket ? retryBucket.bucket.head(key) : retryBucket.head(key)
        const recovered = await tryReuseExistingDeltaObject(
          c,
          singleHead,
          r2Key,
          bytes,
          computedSha256,
          'stateless TUS recovered from transient R2 put error via verified existing delta object',
          'stateless TUS post-put-error dedup HEAD failed',
        )
        if (recovered.result)
          return recovered.result
      }
      cloudlogErr({ requestId: c.get('requestId'), message: 'stateless TUS R2 put temporarily unavailable', r2Key, error })
      throw quickError(
        503,
        'upstream_unavailable',
        'File storage temporarily unavailable. Retry the upload request.',
        { retryAfterSeconds: 1 },
        error,
        { alert: false },
      )
    }
    throw error
  }
}

async function mintCompletedReceipt(
  c: Context,
  retryBucket: RetryBucket,
  receiptSecret: string,
  receiptBucket: string,
  r2Key: string,
  uploadLength: number,
  result: SinglePartPutResult,
): Promise<string | null> {
  const { object, evidenceSource, readStartedAt } = result
  if (!receiptSecret || object?.size !== uploadLength || object.key !== r2Key)
    return null

  try {
    return await createManifestSizeReceipt(
      receiptSecret,
      receiptBucket,
      r2Key,
      manifestSizeReceiptEvidenceFromR2(object, evidenceSource, readStartedAt),
    )
  }
  catch (error) {
    cloudlogErr({ requestId: c.get('requestId'), message: 'stateless TUS receipt evidence unavailable, checking exact R2 metadata', error })
    const fallbackReadStartedAt = Date.now()
    try {
      const readObject = await retryBucket.head(r2Key)
      if (!readObject || readObject.key !== r2Key || readObject.size !== uploadLength)
        throw new Error('Completed upload metadata is unavailable')
      return await createManifestSizeReceipt(
        receiptSecret,
        receiptBucket,
        r2Key,
        manifestSizeReceiptEvidenceFromR2(readObject, 'r2_read', fallbackReadStartedAt),
      )
    }
    catch (readError) {
      throw quickError(503, 'upstream_unavailable', 'Upload completed but storage evidence is temporarily unavailable', undefined, readError, { alert: false })
    }
  }
}

type ReadSinglePartResult
  = | { kind: 'complete', bytes: Uint8Array }
    | { kind: 'partial', bytes: Uint8Array }
    | { kind: 'aborted' }

async function readSinglePartBody(
  c: Context,
  body: ReadableStream<Uint8Array>,
  expectedLength: number,
): Promise<ReadSinglePartResult> {
  const signal = c.req.raw.signal
  const buffer = new Uint8Array(expectedLength)
  let offset = 0

  if (signal?.aborted)
    return { kind: 'aborted' }

  const reader = body.getReader()
  try {
    while (true) {
      if (signal?.aborted) {
        await reader.cancel().catch(() => {})
        return { kind: 'aborted' }
      }
      const { done, value } = await reader.read()
      if (done)
        break
      if (!value || value.byteLength === 0)
        continue

      const nextOffset = offset + value.byteLength
      if (nextOffset > expectedLength) {
        await reader.cancel().catch(() => {})
        cloudlog({ requestId: c.get('requestId'), message: 'stateless TUS body exceeds Upload-Length' })
        throw new HTTPException(413, { message: 'body exceeds Upload-Length' })
      }
      buffer.set(value, offset)
      offset = nextOffset
    }
  }
  catch (error) {
    if (error instanceof HTTPException)
      throw error
    if (signal?.aborted || (error instanceof Error && error.name === 'AbortError'))
      return { kind: 'aborted' }
    throw new HTTPException(400, { message: `error reading request body: ${error}` })
  }
  finally {
    reader.releaseLock()
  }

  if (signal?.aborted)
    return { kind: 'aborted' }

  if (offset < expectedLength)
    return { kind: 'partial', bytes: buffer.subarray(0, offset) }

  return { kind: 'complete', bytes: buffer }
}

function buildTusHeaders(extra: Record<string, string | undefined>): Headers {
  const headers = new Headers({
    'Tus-Resumable': TUS_VERSION,
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': ALLOWED_METHODS,
    'Access-Control-Allow-Headers': ALLOWED_HEADERS,
    'Access-Control-Expose-Headers': EXPOSED_HEADERS,
  })
  for (const [key, value] of Object.entries(extra)) {
    if (value !== undefined)
      headers.set(key, value)
  }
  return headers
}

function buildPromotionMetadataHeader(r2Key: string, contentType?: string): string {
  const encode = (value: string) => toBase64(encoder.encode(value))
  const parts = [`filename ${encode(r2Key)}`]
  if (contentType)
    parts.push(`filetype ${encode(contentType)}`)
  return parts.join(',')
}

function getStatelessConfig(c: Context): { bucket: R2Bucket, receiptSecret: string, receiptBucket: string } | null {
  const bucket = c.env?.ATTACHMENT_BUCKET as R2Bucket | undefined
  const receiptSecret = getEnv(c, 'MANIFEST_SIZE_RECEIPT_SECRET')
  if (!bucket || !receiptSecret)
    return null
  return {
    bucket,
    receiptSecret,
    receiptBucket: getManifestReceiptBucket(getEnv(c, 'ENV_NAME')),
  }
}

export type StatelessPromoteToDo = (
  r2Key: string,
  uploadLength: number,
  contentType: string | undefined,
  checksumBase64: string | undefined,
  body: ReadableStream<Uint8Array> | Uint8Array,
  tusSessionId?: string,
) => Promise<Response>

/**
 * Handles TUS `POST` statelessly (no Durable Object call) for uploads <= `BUFFER_SIZE` (5 MB).
 * Returns `null` when the request must be handled by the Durable Object (deferred length,
 * > 5 MB multipart uploads, or deployments without both `ATTACHMENT_BUCKET` and receipt secret).
 */
export async function tryStatelessTusCreate(
  c: Context,
  r2Key: string,
  usedCapabilityAuth: boolean,
  promoteToDo: StatelessPromoteToDo,
): Promise<Response | null> {
  const config = getStatelessConfig(c)
  if (!config)
    return null

  const uploadMetadata = parseUploadMetadata(c, c.req.raw.headers)
  const checksum = parseChecksum(c.req.raw.headers)
  const contentType = c.req.header('Content-Type')
  if (contentType != null && normalizeContentType(contentType) !== TUS_UPLOAD_CONTENT_TYPE) {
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
    throw new HTTPException(415, {
      res: c.json({
        error: 'missing_content_type',
        message: 'Body requires application/offset+octet-stream content-type',
        moreInfo: { contentLength, requestId: c.get('requestId') },
      }),
    })
  }

  const uploadLength = readIntFromHeader(c.req.raw.headers, 'Upload-Length')
  const uploadDeferLength = readIntFromHeader(c.req.raw.headers, 'Upload-Defer-Length')

  if (Number.isNaN(uploadLength) && Number.isNaN(uploadDeferLength)) {
    throw new HTTPException(400, {
      res: c.json({
        error: 'missing_upload_length',
        message: 'Must contain Upload-Length or Upload-Defer-Length header',
        moreInfo: { requestId: c.get('requestId') },
      }),
    })
  }

  if (!Number.isNaN(uploadDeferLength) && uploadDeferLength !== 1) {
    throw new HTTPException(400, {
      res: c.json({
        error: 'bad_upload_defer_length',
        message: 'Invalid Upload-Defer-Length value',
        moreInfo: { uploadDeferLength, requestId: c.get('requestId') },
      }),
    })
  }

  if (Number.isNaN(uploadLength))
    return null

  if (uploadLength < 0) {
    throw new HTTPException(400, {
      res: c.json({
        error: 'bad_upload_length',
        message: 'Upload-Length must be a non-negative integer',
        moreInfo: { uploadLength, requestId: c.get('requestId') },
      }),
    })
  }

  if (uploadLength > MAX_UPLOAD_LENGTH_BYTES) {
    throw new HTTPException(413, { message: 'Upload-Length exceeds maximum upload size' })
  }

  // Multipart uploads (> 5 MB) stay on the Durable Object.
  if (uploadLength > BUFFER_SIZE)
    return null

  const hasContent = c.req.raw.body != null
    && contentType != null
    && (Number.isNaN(contentLength) || contentLength > 0)
  const expirationMs = Date.now() + UPLOAD_EXPIRATION_MS
  const expiration = new Date(expirationMs)
  const baseUrl = new URL(c.req.url)
  baseUrl.search = ''
  if (!baseUrl.pathname.endsWith('/'))
    baseUrl.pathname += '/'
  const baseLocation = new URL(encodeR2KeyForUploadLocation(r2Key), baseUrl)
  const retryBucket = new RetryBucket(config.bucket, DEFAULT_RETRY_PARAMS)

  if (!hasContent && uploadLength === 0) {
    const sid = crypto.randomUUID()
    const putResult = await putOrReuseSinglePart(c, retryBucket, r2Key, new Uint8Array(0), {
      checksum,
      contentType: uploadMetadata.filetype,
      checkExistingDelta: !usedCapabilityAuth,
      tusSessionId: sid,
    })
    const receipt = await mintCompletedReceipt(c, retryBucket, config.receiptSecret, config.receiptBucket, r2Key, 0, putResult)
    if (putResult.deduplicated)
      await recordStatelessSessionCompleted(sid, expirationMs)
    const token = await signStatelessTusToken(config.receiptSecret, {
      v: 1,
      k: r2Key,
      l: 0,
      exp: expirationMs,
      sid,
      ...(uploadMetadata.filetype ? { ct: uploadMetadata.filetype } : {}),
      ...(checksum ? { cs: toBase64(checksum) } : {}),
      ...(usedCapabilityAuth ? { cap: 1 } : {}),
    })
    baseLocation.searchParams.set(STATELESS_TUS_TOKEN_PARAM, token)
    return new Response(null, {
      status: 201,
      headers: buildTusHeaders({
        'Location': baseLocation.href,
        'Upload-Expires': expiration.toString(),
        'Upload-Offset': '0',
        [MANIFEST_SIZE_RECEIPT_HEADER]: receipt ?? undefined,
      }),
    })
  }

  if (hasContent && c.req.raw.body) {
    const readResult = await readSinglePartBody(c, c.req.raw.body as ReadableStream<Uint8Array>, uploadLength)
    if (readResult.kind === 'aborted') {
      return new Response(null, {
        status: TUS_CLIENT_DISCONNECTED_STATUS,
        headers: buildTusHeaders({
          'Upload-Offset': '0',
          'Upload-Expires': expiration.toString(),
        }),
      })
    }
    if (readResult.kind === 'partial') {
      // Partial creation-with-upload body: promote buffered prefix to DO for resumability.
      return await promoteToDo(
        r2Key,
        uploadLength,
        uploadMetadata.filetype,
        checksum ? toBase64(checksum) : undefined,
        readResult.bytes,
      )
    }

    const sid = crypto.randomUUID()
    const putResult = await putOrReuseSinglePart(c, retryBucket, r2Key, readResult.bytes, {
      checksum,
      contentType: uploadMetadata.filetype,
      checkExistingDelta: !usedCapabilityAuth,
      tusSessionId: sid,
    })
    const receipt = await mintCompletedReceipt(c, retryBucket, config.receiptSecret, config.receiptBucket, r2Key, uploadLength, putResult)
    if (putResult.deduplicated)
      await recordStatelessSessionCompleted(sid, expirationMs)
    const token = await signStatelessTusToken(config.receiptSecret, {
      v: 1,
      k: r2Key,
      l: uploadLength,
      exp: expirationMs,
      sid,
      ...(uploadMetadata.filetype ? { ct: uploadMetadata.filetype } : {}),
      ...(checksum ? { cs: toBase64(checksum) } : {}),
      ...(usedCapabilityAuth ? { cap: 1 } : {}),
    })
    baseLocation.searchParams.set(STATELESS_TUS_TOKEN_PARAM, token)
    return new Response(null, {
      status: 201,
      headers: buildTusHeaders({
        'Location': baseLocation.href,
        'Upload-Expires': expiration.toString(),
        'Upload-Offset': uploadLength.toString(),
        [MANIFEST_SIZE_RECEIPT_HEADER]: receipt ?? undefined,
      }),
    })
  }

  // Standard empty POST for <= 5 MB file: issue a signed stateless Location URL and skip the DO.
  const token = await signStatelessTusToken(config.receiptSecret, {
    v: 1,
    k: r2Key,
    l: uploadLength,
    exp: expirationMs,
    sid: crypto.randomUUID(),
    ...(uploadMetadata.filetype ? { ct: uploadMetadata.filetype } : {}),
    ...(checksum ? { cs: toBase64(checksum) } : {}),
    ...(usedCapabilityAuth ? { cap: 1 } : {}),
  })
  baseLocation.searchParams.set(STATELESS_TUS_TOKEN_PARAM, token)

  return new Response(null, {
    status: 201,
    headers: buildTusHeaders({
      'Location': baseLocation.href,
      'Upload-Expires': expiration.toString(),
      'Upload-Offset': '0',
    }),
  })
}

/**
 * Handles TUS `PATCH` statelessly when the URL carries a valid stateless token and the upload
 * fits in a single request (`Upload-Offset: 0` with full body). Promotes multi-chunk or partial
 * uploads to the Durable Object seamlessly.
 */
export async function tryStatelessTusPatch(
  c: Context,
  r2Key: string,
  promoteToDo: StatelessPromoteToDo,
): Promise<Response | null> {
  const tokenParam = getStatelessTusTokenFromUrl(c.req.url)
  if (!tokenParam)
    return null

  const config = getStatelessConfig(c)
  if (!config)
    return null

  const payload = await verifyStatelessTusToken(config.receiptSecret, tokenParam, r2Key)
  if (!payload)
    return null

  const headerOffset = readIntFromHeader(c.req.raw.headers, 'Upload-Offset')
  if (Number.isNaN(headerOffset) || headerOffset < 0)
    return c.text('incorrect upload offset', 409)

  // Non-zero offset means chunk 1 already promoted this upload to the DO.
  if (headerOffset > 0)
    return null

  const headerUploadLength = readIntFromHeader(c.req.raw.headers, 'Upload-Length')
  if (!Number.isNaN(headerUploadLength) && headerUploadLength !== payload.l)
    return c.text('upload length cannot change', 400)

  if (c.req.raw.body == null)
    return c.text('Must provide request body', 400)

  // If the client declared a partial chunk smaller than total length, promote directly to DO
  // without buffering twice so subsequent chunks resume cleanly on the DO.
  const declaredContentLength = readIntFromHeader(c.req.raw.headers, 'Content-Length')
  if (!Number.isNaN(declaredContentLength) && declaredContentLength < payload.l) {
    const promoted = await promoteToDo(r2Key, payload.l, payload.ct, payload.cs, c.req.raw.body as ReadableStream<Uint8Array>, payload.sid)
    if (promoted.status === 201) {
      const headers = new Headers(promoted.headers)
      headers.delete('Location')
      return new Response(null, { status: 204, headers })
    }
    return promoted
  }

  const readResult = await readSinglePartBody(c, c.req.raw.body as ReadableStream<Uint8Array>, payload.l)
  if (readResult.kind === 'aborted') {
    return new Response(null, {
      status: TUS_CLIENT_DISCONNECTED_STATUS,
      headers: buildTusHeaders({
        'Upload-Offset': '0',
        'Upload-Expires': new Date(payload.exp).toString(),
      }),
    })
  }

  if (readResult.kind === 'partial') {
    const promoted = await promoteToDo(r2Key, payload.l, payload.ct, payload.cs, readResult.bytes, payload.sid)
    if (promoted.status === 201) {
      const headers = new Headers(promoted.headers)
      headers.delete('Location')
      return new Response(null, { status: 204, headers })
    }
    return promoted
  }

  const retryBucket = new RetryBucket(config.bucket, DEFAULT_RETRY_PARAMS)
  const checksum = payload.cs ? fromBase64(payload.cs) : undefined
  const putResult = await putOrReuseSinglePart(c, retryBucket, r2Key, readResult.bytes, {
    checksum,
    contentType: payload.ct,
    checkExistingDelta: payload.cap !== 1,
    tusSessionId: payload.sid,
  })
  const receipt = await mintCompletedReceipt(c, retryBucket, config.receiptSecret, config.receiptBucket, r2Key, payload.l, putResult)
  if (putResult.deduplicated)
    await recordStatelessSessionCompleted(payload.sid, payload.exp)

  return new Response(null, {
    status: 204,
    headers: buildTusHeaders({
      'Upload-Offset': payload.l.toString(),
      'Upload-Expires': new Date().toString(),
      [MANIFEST_SIZE_RECEIPT_HEADER]: receipt ?? undefined,
    }),
  })
}

const STATELESS_TUS_COMPLETED_MEMORY_MAX = 2048
const completedStatelessSessions = new Map<string, number>()

async function recordStatelessSessionCompleted(sid: string, expMs: number): Promise<void> {
  if (completedStatelessSessions.size >= STATELESS_TUS_COMPLETED_MEMORY_MAX) {
    const oldestKey = completedStatelessSessions.keys().next().value
    if (oldestKey !== undefined)
      completedStatelessSessions.delete(oldestKey)
  }
  completedStatelessSessions.set(sid, expMs)
  const defaultCache = (globalThis as { caches?: { default?: Cache } }).caches?.default
  if (!defaultCache)
    return
  const ttlSeconds = Math.max(60, Math.min(3600, Math.ceil((expMs - Date.now()) / 1000)))
  try {
    await defaultCache.put(
      new Request(`${STATELESS_TUS_COMPLETED_CACHE_PREFIX}${encodeURIComponent(sid)}`),
      new Response('1', { headers: { 'Cache-Control': `public, max-age=${ttlSeconds}` } }),
    )
  }
  catch {
    // Best-effort cache marker; fallback re-verifies via dedup HEAD on retry.
  }
}

async function hasStatelessSessionCompleted(sid: string): Promise<boolean> {
  const memExp = completedStatelessSessions.get(sid)
  if (memExp !== undefined) {
    if (memExp > Date.now())
      return true
    completedStatelessSessions.delete(sid)
  }
  const defaultCache = (globalThis as { caches?: { default?: Cache } }).caches?.default
  if (!defaultCache)
    return false
  try {
    const match = await defaultCache.match(new Request(`${STATELESS_TUS_COMPLETED_CACHE_PREFIX}${encodeURIComponent(sid)}`))
    return match != null
  }
  catch {
    return false
  }
}

/**
 * Checks whether a stateless upload session completed via R2 deduplication (skipping `R2.put()`
 * so the existing R2 object does not carry this session's `capgo-tus-sid` metadata) or via a
 * declared SHA-256 checksum matching the existing R2 object.
 */
export async function tryStatelessTusCompletedHead(
  c: Context,
  r2Key: string,
  payload: StatelessTusTokenPayload,
): Promise<Response | null> {
  const config = getStatelessConfig(c)
  if (!config)
    return null

  const completedInCache = await hasStatelessSessionCompleted(payload.sid)
  const declaredChecksum = payload.cs ? fromBase64(payload.cs) : undefined
  if (!completedInCache && !declaredChecksum)
    return null

  const retryBucket = new RetryBucket(config.bucket, DEFAULT_RETRY_PARAMS)
  const readStartedAt = Date.now()
  let existing: R2Object | null
  try {
    existing = await retryBucket.head(r2Key)
  }
  catch (error) {
    if (isR2TransientError(error)) {
      cloudlogErr({ requestId: c.get('requestId'), message: 'stateless TUS completed HEAD R2 metadata unavailable', r2Key, error })
      throw quickError(
        503,
        'upstream_unavailable',
        'File storage temporarily unavailable. Retry the upload request.',
        { retryAfterSeconds: 1 },
        error,
        { alert: false },
      )
    }
    throw error
  }
  if (!existing || existing.key !== r2Key || existing.size !== payload.l)
    return null

  const matchesDeclaredChecksum = declaredChecksum != null
    && existing.checksums?.sha256 != null
    && bytesEqual(declaredChecksum, toUint8Array(existing.checksums.sha256))
  if (!completedInCache && !matchesDeclaredChecksum)
    return null

  const receipt = await mintCompletedReceipt(
    c,
    retryBucket,
    config.receiptSecret,
    config.receiptBucket,
    r2Key,
    payload.l,
    { object: existing, evidenceSource: 'r2_read', readStartedAt, deduplicated: true },
  )
  return new Response(null, {
    status: 200,
    headers: buildTusHeaders({
      'Upload-Offset': payload.l.toString(),
      'Upload-Length': payload.l.toString(),
      'Upload-Expires': new Date(payload.exp).toString(),
      'Cache-Control': 'no-store',
      [MANIFEST_SIZE_RECEIPT_HEADER]: receipt ?? undefined,
    }),
  })
}
export async function resolveStatelessTusSession(c: Context, r2Key: string): Promise<StatelessTusTokenPayload | null> {
  const tokenParam = getStatelessTusTokenFromUrl(c.req.url)
  if (!tokenParam)
    return null

  const config = getStatelessConfig(c)
  if (!config)
    return null

  return await verifyStatelessTusToken(config.receiptSecret, tokenParam, r2Key)
}

export function buildStatelessTusHeadFallbackResponse(payload: StatelessTusTokenPayload): Response {
  return new Response(null, {
    status: 200,
    headers: buildTusHeaders({
      'Upload-Offset': '0',
      'Upload-Length': payload.l.toString(),
      'Upload-Expires': new Date(payload.exp).toString(),
      'Cache-Control': 'no-store',
    }),
  })
}

/**
 * Fallback for TUS `HEAD` after DO returned 404 (meaning neither DO nor R2 has bytes for this session yet):
 * if the URL carries a valid unexpired stateless token, the upload is still open at offset 0.
 */
export async function tryStatelessTusHeadFallback(c: Context, r2Key: string): Promise<Response | null> {
  const payload = await resolveStatelessTusSession(c, r2Key)
  if (!payload)
    return null
  return buildStatelessTusHeadFallbackResponse(payload)
}

export function buildDoPromotionCreateRequest(
  originalUrl: string,
  r2Key: string,
  uploadLength: number,
  contentType: string | undefined,
  checksumBase64: string | undefined,
  requestId: string,
  body: ReadableStream<Uint8Array> | Uint8Array,
  signal: AbortSignal,
  tusSessionId?: string,
): Request {
  const url = new URL(originalUrl)
  const uploadPrefix = '/upload/attachments/'
  const prefixIndex = url.pathname.indexOf(uploadPrefix)
  if (prefixIndex >= 0) {
    url.pathname = url.pathname.slice(0, prefixIndex + '/upload/attachments'.length)
  }
  url.search = ''

  const headers = new Headers({
    'Content-Type': TUS_UPLOAD_CONTENT_TYPE,
    'Tus-Resumable': TUS_VERSION,
    'Upload-Length': uploadLength.toString(),
    'Upload-Metadata': buildPromotionMetadataHeader(r2Key, contentType),
    'X-Request-Id': requestId,
  })
  if (checksumBase64)
    headers.set(X_CHECKSUM_SHA256, checksumBase64)
  if (tusSessionId)
    headers.set(STATELESS_TUS_SESSION_HEADER, tusSessionId)
  if (body instanceof Uint8Array)
    headers.set('Content-Length', body.byteLength.toString())

  const requestInit: RequestInit & { duplex?: 'half' } = {
    method: 'POST',
    headers,
    body: body as BodyInit,
    signal,
  }
  if (!(body instanceof Uint8Array))
    requestInit.duplex = 'half'

  return new Request(url, requestInit)
}
