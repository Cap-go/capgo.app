import type { Context } from 'hono'
import type { Database } from '../utils/supabase.types.ts'
import { S3Client } from '@bradenmacdonald/s3-lite-client'
import { cloudlog, cloudlogErr, serializeError } from './logging.ts'
import { getManifestStorageCandidateKeys } from './manifest_encoding.ts'
import { sha256Hex, signV4 } from './s3_sign.ts'
import { getEnv } from './utils.ts'

function firstForwardedHeaderValue(value: string | undefined): string | undefined {
  if (!value)
    return undefined
  return value.split(',')[0]?.trim() || undefined
}

function resolveEndpointProtocol(c: Context): 'http' | 'https' {
  const forwardedProto = firstForwardedHeaderValue(c.req.header('X-Forwarded-Proto'))
  if (forwardedProto === 'http' || forwardedProto === 'https')
    return forwardedProto
  try {
    const requestProtocol = new URL(c.req.url).protocol.replace(':', '')
    if (requestProtocol === 'http' || requestProtocol === 'https')
      return requestProtocol
  }
  catch {
    // Ignore URL parsing failures and use the storage config fallback below.
  }
  return getEnv(c, 'S3_SSL') === 'true' ? 'https' : 'http'
}

interface CachedEndpointInfo {
  normalized: string
  isLocalStorage: boolean
}

const ENDPOINT_INFO_CACHE_MAX_SIZE = 32
const parsedEndpointInfoCache = new Map<string, CachedEndpointInfo>()

function getCachedEndpointInfo(rawEndpoint: string): CachedEndpointInfo | null {
  const cached = parsedEndpointInfoCache.get(rawEndpoint)
  if (cached)
    return cached
  try {
    const endpointUrl = new URL(rawEndpoint)
    const info: CachedEndpointInfo = {
      normalized: endpointUrl.toString(),
      isLocalStorage: endpointUrl.pathname.startsWith('/storage/v1/s3')
        && ['localhost', '127.0.0.1', 'kong'].includes(endpointUrl.hostname),
    }
    if (parsedEndpointInfoCache.size >= ENDPOINT_INFO_CACHE_MAX_SIZE) {
      const oldestKey = parsedEndpointInfoCache.keys().next().value
      if (oldestKey !== undefined)
        parsedEndpointInfoCache.delete(oldestKey)
    }
    parsedEndpointInfoCache.set(rawEndpoint, info)
    return info
  }
  catch {
    return null
  }
}

/**
 * `serverSide` is for requests this runtime sends itself rather than presigned
 * URLs handed to clients. It only changes the local Supabase Storage endpoint.
 */
export function resolveStorageEndpoint(c: Context, options: { serverSide?: boolean } = {}): string {
  const storageEndpoint = getEnv(c, 'S3_ENDPOINT')
  const rawEndpoint = storageEndpoint.includes('://')
    ? storageEndpoint
    : `${resolveEndpointProtocol(c)}://${storageEndpoint}`

  const cached = getCachedEndpointInfo(rawEndpoint)
  if (!cached)
    return rawEndpoint

  if (!cached.isLocalStorage || getEnv(c, 'S3_REWRITE_LOCAL_ENDPOINT') === 'false')
    return cached.normalized

  try {
    const protocol = resolveEndpointProtocol(c)
    const endpointUrl = new URL(rawEndpoint)
    const forwardedPort = firstForwardedHeaderValue(c.req.header('X-Forwarded-Port'))
    if (options.serverSide) {
      // Local Kong tells Storage its published port, and Storage checks the
      // signature against that host. The caller's host is not reachable from the
      // edge runtime container, so go back through the Docker host on that port.
      endpointUrl.protocol = `${protocol}:`
      endpointUrl.hostname = 'host.docker.internal'
      if (forwardedPort)
        endpointUrl.port = forwardedPort
      return endpointUrl.toString()
    }

    let forwardedHost = firstForwardedHeaderValue(c.req.header('X-Forwarded-Host'))
    const hostHeader = c.req.header('Host')

    if (forwardedHost && !forwardedHost.includes(':') && forwardedPort) {
      forwardedHost = `${forwardedHost}:${forwardedPort}`
    }

    endpointUrl.protocol = `${protocol}:`
    endpointUrl.host = forwardedHost || hostHeader || endpointUrl.host
    return endpointUrl.toString()
  }
  catch {
    return rawEndpoint
  }
}

export function initS3(c: Context, options: { serverSide?: boolean } = {}) {
  const access_key_id = getEnv(c, 'S3_ACCESS_KEY_ID')
  const access_key_secret = getEnv(c, 'S3_SECRET_ACCESS_KEY')
  const storageRegion = getEnv(c, 'S3_REGION') || 'us-east-1'
  const bucket = getEnv(c, 'S3_BUCKET')
  const client = new S3Client({
    endPoint: resolveStorageEndpoint(c, options),
    accessKey: access_key_id,
    pathStyle: true,
    secretKey: access_key_secret,
    region: storageRegion,
    bucket,
  })
  return client
}

const R2_TRASH_PREFIX = 'deleted-after-7-days/'

function getTrashPath(fileId: string, backupId: string | null) {
  if (backupId !== null)
    return `${R2_TRASH_PREFIX}delta-gc/${backupId}/${fileId}`
  return `${R2_TRASH_PREFIX}${fileId}`
}

export async function getPath(
  c: Context,
  record: Database['public']['Tables']['app_versions']['Row'],
) {
  if (!record.r2_path) {
    cloudlog({ requestId: c.get('requestId'), message: 'no r2_path' })
    return null
  }
  if (!record.r2_path && (!record.app_id || !record.user_id || !record.id)) {
    cloudlog({
      requestId: c.get('requestId'),
      message: 'no app_id or user_id or id',
    })
    return null
  }
  const exist = await checkIfExist(c, record.r2_path)
  if (!exist) {
    cloudlog({
      requestId: c.get('requestId'),
      message: 'not exist',
      vPath: record.r2_path,
    })
    return null
  }
  return record.r2_path
}

async function getUploadUrl(c: Context, fileId: string, expirySeconds = 1200) {
  const client = initS3(c)
  const url = await client.getPresignedUrl('PUT', fileId, {
    expirySeconds,
    parameters: {
      'X-Amz-Content-Sha256': 'UNSIGNED-PAYLOAD',
      'x-id': 'PutObject',
    },
  })
  return url
}

async function deleteObject(c: Context, fileId: string) {
  const client = initS3(c)
  const url = await client.getPresignedUrl('DELETE', fileId)
  const response = await fetch(url, {
    method: 'DELETE',
  })
  return response.status >= 200 && response.status < 300
}

function isMissingObjectError(error: unknown): boolean {
  if (!error || typeof error !== 'object')
    return false

  const candidate = error as { code?: unknown, status?: unknown, statusCode?: unknown }
  return candidate.status === 404 || candidate.statusCode === 404 || candidate.code === 'NoSuchKey'
}

function shouldUseSizeRangeFallback(size: number, headError: unknown): boolean {
  return !size && !isMissingObjectError(headError)
}

type ObjectPresence = 'present' | 'absent' | 'unknown'

async function getObjectPresence(c: Context, fileId: string | null): Promise<ObjectPresence> {
  if (!fileId)
    return 'absent'

  try {
    const client = initS3(c)
    const url = await client.getPresignedUrl('HEAD', fileId)
    const response = await fetch(url, {
      method: 'HEAD',
      signal: AbortSignal.timeout(10_000),
    })
    await response.body?.cancel()

    if (response.status === 404)
      return 'absent'
    if (response.status === 200)
      return 'present'

    cloudlogErr({
      requestId: c.get('requestId'),
      message: 'getObjectPresence unexpected HEAD status',
      fileId,
      status: response.status,
      statusText: response.statusText,
    })
    return 'unknown'
  }
  catch (error) {
    if (isMissingObjectError(error))
      return 'absent'
    cloudlogErr({
      requestId: c.get('requestId'),
      message: 'getObjectPresence failed',
      fileId,
      error: serializeStorageError(error),
    })
    return 'unknown'
  }
}

async function moveObjectToTrash(c: Context, fileId: string) {
  if (fileId.startsWith(R2_TRASH_PREFIX))
    return true

  // Only skip copy on a definitive absent object. Unknown HEAD must fail closed
  // so callers keep DB tracking until trash succeeds.
  const presence = await getObjectPresence(c, fileId)
  if (presence === 'absent') {
    cloudlog({ requestId: c.get('requestId'), message: 'R2 object missing before trash move, skip copy', fileId })
    return true
  }
  if (presence === 'unknown') {
    cloudlogErr({ requestId: c.get('requestId'), message: 'R2 object presence unknown, refuse trash skip', fileId })
    return false
  }

  const client = initS3(c)
  const trashPath = getTrashPath(fileId, null)
  try {
    await client.copyObject({ sourceKey: fileId }, trashPath)
    await client.deleteObject(fileId)
    cloudlog({ requestId: c.get('requestId'), message: 'moved R2 object to trash', fileId, trashPath })
    return true
  }
  catch (error) {
    if (isMissingObjectError(error)) {
      cloudlog({ requestId: c.get('requestId'), message: 'R2 object disappeared during trash move', fileId, error: serializeStorageError(error) })
      return true
    }

    cloudlogErr({ requestId: c.get('requestId'), message: 'move R2 object to trash failed', fileId, trashPath, error: serializeStorageError(error) })
    return false
  }
}

/** S3 DeleteObjects (and R2) accept at most this many keys per request. */
export const DELETE_OBJECTS_MAX_KEYS = 1_000
// Per-key fallback when a server rejects DeleteObjects: bounded parallel single-key deletes.
const SINGLE_DELETE_CONCURRENCY = 16

export interface PrefixDeleteResult {
  /** Objects removed in this call. */
  deleted: number
  /** Keys whose delete failed; a later call lists and retries them. */
  failed: number
  /** True when the prefix was listed to the end and every delete succeeded. */
  done: boolean
}

function escapeXml(value: string) {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll('\'', '&apos;')
    // XML parsers turn a literal CR into LF; the entity keeps the key intact.
    .replaceAll('\r', '&#13;')
}

function unescapeXml(value: string) {
  return value
    .replaceAll('&lt;', '<')
    .replaceAll('&gt;', '>')
    .replaceAll('&quot;', '"')
    .replaceAll('&apos;', '\'')
    .replaceAll('&#13;', '\r')
    .replaceAll('&#xD;', '\r')
    .replaceAll('&amp;', '&')
}

export function buildDeleteObjectsBody(keys: string[]) {
  const objects = keys.map(key => `<Object><Key>${escapeXml(key)}</Key></Object>`).join('')
  return `<?xml version="1.0" encoding="UTF-8"?><Delete xmlns="http://s3.amazonaws.com/doc/2006-03-01/"><Quiet>true</Quiet>${objects}</Delete>`
}

/** Keys reported in the `<Error>` entries of a DeleteObjects response; NoSuchKey counts as deleted. */
export function parseDeleteObjectsErrors(xml: string): string[] {
  const failed: string[] = []
  for (const match of xml.matchAll(/<Error>([\s\S]*?)<\/Error>/g)) {
    const entry = match[1]
    const key = /<Key>([\s\S]*?)<\/Key>/.exec(entry)?.[1]
    const code = /<Code>([\s\S]*?)<\/Code>/.exec(entry)?.[1]
    if (key !== undefined && code !== 'NoSuchKey')
      failed.push(unescapeXml(key))
  }
  return failed
}

interface KeyDeleteResult {
  /** Keys whose delete failed. */
  failed: string[]
  /** Keys not attempted because the deadline passed. */
  skipped: number
}

async function deleteKeysOneByOne(c: Context, client: ReturnType<typeof initS3>, keys: string[], deadline?: number): Promise<KeyDeleteResult> {
  const failed: string[] = []
  for (let i = 0; i < keys.length; i += SINGLE_DELETE_CONCURRENCY) {
    if (deadline !== undefined && Date.now() >= deadline)
      return { failed, skipped: keys.length - i }
    await Promise.all(keys.slice(i, i + SINGLE_DELETE_CONCURRENCY).map(async (key) => {
      try {
        await client.deleteObject(key)
      }
      catch (error) {
        if (isMissingObjectError(error))
          return
        failed.push(key)
        cloudlog({ requestId: c.get('requestId'), message: 'deleteObjectsWithPrefix item failed', key, error: serializeStorageError(error) })
      }
    }))
  }
  return { failed, skipped: 0 }
}

/**
 * Deletes up to DELETE_OBJECTS_MAX_KEYS keys with one DeleteObjects request.
 * A server that rejects the batch request gets bounded parallel single-key
 * deletes instead, which stop between waves once `deadline` (epoch ms) passed.
 */
async function deleteObjectKeys(c: Context, keys: string[], options: { client?: ReturnType<typeof initS3>, deadline?: number } = {}): Promise<KeyDeleteResult> {
  if (keys.length === 0)
    return { failed: [], skipped: 0 }
  if (keys.length > DELETE_OBJECTS_MAX_KEYS)
    throw new Error(`deleteObjectKeys accepts at most ${DELETE_OBJECTS_MAX_KEYS} keys`)

  const client = options.client ?? initS3(c, { serverSide: true })
  const body = buildDeleteObjectsBody(keys)
  try {
    // DeleteObjects requires a body integrity header: SHA-256 (accepted in place of Content-MD5).
    const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(body))
    const headers = new Headers({
      'Content-Type': 'application/xml',
      'x-amz-checksum-sha256': btoa(String.fromCodePoint(...new Uint8Array(digest))),
      'x-amz-sdk-checksum-algorithm': 'SHA256',
    })
    const response = await client.makeRequest({
      method: 'POST',
      objectName: '',
      query: { delete: '' },
      headers,
      payload: body,
      statusCode: 200,
      returnBody: true,
    })
    return { failed: parseDeleteObjectsErrors(await response.text()), skipped: 0 }
  }
  catch (error) {
    cloudlog({ requestId: c.get('requestId'), message: 'DeleteObjects failed, falling back to single deletes', count: keys.length, error: serializeStorageError(error) })
    return deleteKeysOneByOne(c, client, keys, options.deadline)
  }
}

/**
 * Deletes every object under `prefix`, one listing page (up to 1,000 keys) and
 * one DeleteObjects request at a time. With a `deadline` (epoch ms) it stops
 * before starting another page once that has passed and reports `done: false`,
 * leaving the rest for a later call.
 */
async function deleteObjectsWithPrefix(c: Context, prefix: string, options: { deadline?: number } = {}): Promise<PrefixDeleteResult> {
  // An empty prefix would target the whole bucket.
  if (!prefix || prefix === '/')
    throw new Error('deleteObjectsWithPrefix requires a non-empty prefix')
  const client = initS3(c, { serverSide: true })
  let deleted = 0
  let failed = 0
  let continuationToken: string | undefined

  while (true) {
    if (options.deadline !== undefined && Date.now() >= options.deadline)
      return { deleted, failed, done: false }

    const iterator = client.listObjectsGrouped({ prefix, pageSize: DELETE_OBJECTS_MAX_KEYS, maxResults: DELETE_OBJECTS_MAX_KEYS, continuationToken })
    const keys: string[] = []
    let page = await iterator.next()
    while (!page.done) {
      if (page.value.type === 'Object')
        keys.push(page.value.key)
      page = await iterator.next()
    }
    const nextToken = page.value ?? undefined

    if (keys.length > 0 && options.deadline !== undefined && Date.now() >= options.deadline)
      return { deleted, failed, done: false }

    const result = await deleteObjectKeys(c, keys, { client, deadline: options.deadline })
    deleted += keys.length - result.failed.length - result.skipped
    failed += result.failed.length
    // The deadline stopped the fallback mid-page: the rest of it is listed again next call.
    if (result.skipped > 0)
      return { deleted, failed, done: false }

    if (!nextToken)
      return { deleted, failed, done: failed === 0 }
    continuationToken = nextToken
  }
}

async function checkIfExist(c: Context, fileId: string | null) {
  if (!fileId) {
    cloudlog({ requestId: c.get('requestId'), message: 'checkIfExist skipped empty fileId' })
    return false
  }

  const bucket = getEnv(c, 'S3_BUCKET')
  const endpoint = getEnv(c, 'S3_ENDPOINT')

  try {
    const client = initS3(c)
    const url = await client.getPresignedUrl('HEAD', fileId)
    const response = await fetch(url, {
      method: 'HEAD',
      headers: {
        'Accept-Encoding': 'identity',
      },
    })
    const contentLengthHeader = response.headers.get('content-length')
    const contentLength = Number.parseInt(contentLengthHeader || '0')
    const exists = response.status === 200 && contentLength > 0
    await response.body?.cancel()

    if (!exists) {
      cloudlog({
        requestId: c.get('requestId'),
        message: 'checkIfExist returned false',
        bucket,
        contentLength,
        contentLengthHeader,
        endpoint,
        fileId,
        status: response.status,
        statusText: response.statusText,
      })
    }

    return exists
  }
  catch (error) {
    cloudlogErr({
      requestId: c.get('requestId'),
      message: 'checkIfExist failed',
      bucket,
      endpoint,
      error: serializeStorageError(error),
      fileId,
    })
    return false
  }
}

async function getSignedUrl(c: Context, fileId: string, expirySeconds: number) {
  const client = initS3(c)
  const url = await client.getPresignedUrl('GET', fileId, {
    expirySeconds,
    parameters: {
      'X-Amz-Content-Sha256': 'UNSIGNED-PAYLOAD',
      'x-id': 'PutObject',
    },
  })
  return url
}

function parseObjectSizeFromHeaders(status: number, contentRange: string | null, contentLength: string | null): number {
  // The fallback requests exactly byte zero. A partial length or a numeric
  // prefix in a malformed header cannot establish the object's billable size.
  if (status === 206) {
    if (!contentRange || (contentLength !== null && !/^0*1$/.test(contentLength)))
      return 0
  }
  else if (status !== 200 || contentRange !== null) {
    return 0
  }
  const raw = contentRange === null ? contentLength : /^bytes 0-0\/(\d+)$/i.exec(contentRange)?.[1]
  if (!raw || !/^\d+$/.test(raw))
    return 0
  const size = Number(raw)
  return Number.isSafeInteger(size) && size > 0 ? size : 0
}

function serializeStorageError(error: unknown) {
  const serialized = serializeError(error)
  const status = error && typeof error === 'object'
    ? ((error as { status?: unknown, statusCode?: unknown, code?: unknown }).status
      ?? (error as { statusCode?: unknown }).statusCode
      ?? (error as { code?: unknown }).code)
    : undefined

  return {
    ...serialized,
    status,
  }
}

interface SizeRangeDiagnostic {
  lastModified?: string
  contentLength?: string | null
  contentRange?: string | null
  error?: ReturnType<typeof serializeStorageError>
  reason: 'head_error' | 'missing_head_size'
  size: number
  status?: number
  statusText?: string
}

interface SizeKeyDiagnostic {
  fileId: string
  finalSize: number
  head: {
    error?: ReturnType<typeof serializeStorageError>
    /** When the object was written (upload completion), from the same HEAD. */
    lastModified?: string
    rawSize?: unknown
    size: number
    success: boolean
  }
  range?: SizeRangeDiagnostic
  usedFallback: boolean
}

export interface StorageSizeDiagnostics {
  bucket: string
  candidateKeys: string[]
  candidates: SizeKeyDiagnostic[]
  endpoint: string
  fileId: string
  /** When the selected object was written (upload completion), if storage returned it. */
  lastModified?: string | null
  selectedCandidateKey: string | null
  size: number
}

function isSerializedMissingObjectStatus(status: unknown): boolean {
  return status === 404 || status === 'NoSuchKey'
}

function isSizeCandidateDefinitelyMissing(candidate: SizeKeyDiagnostic): boolean {
  if (candidate.finalSize > 0)
    return false

  if (candidate.usedFallback && candidate.range?.status === 404)
    return true

  if (!candidate.head.success)
    return isSerializedMissingObjectStatus(candidate.head.error?.status)

  return false
}

/** True when every storage candidate is a definitive 404 (safe to ack without retry). */
export function isManifestStorageObjectDefinitelyMissing(diagnostics: StorageSizeDiagnostics): boolean {
  if (diagnostics.size > 0 || diagnostics.candidates.length === 0)
    return false

  return diagnostics.candidates.every(candidate => isSizeCandidateDefinitelyMissing(candidate))
}

async function getSizeFromRangeFallback(
  c: Context,
  client: ReturnType<typeof initS3>,
  fileId: string,
  reason: 'head_error' | 'missing_head_size',
): Promise<SizeRangeDiagnostic> {
  try {
    const url = await client.getPresignedUrl('GET', fileId, {
      parameters: { 'x-id': 'GetObject' },
    })
    const res = await fetch(url, {
      method: 'GET',
      headers: {
        'Range': 'bytes=0-0', // minimal range; forces Content-Range with total length
        'Accept-Encoding': 'identity',
      },
    })

    const contentRange = res.headers.get('content-range') || res.headers.get('Content-Range')
    const contentLength = res.headers.get('content-length') || res.headers.get('Content-Length')
    if (!res.ok) {
      await res.body?.cancel()
      const diagnostic = { contentLength, contentRange, reason, size: 0, status: res.status, statusText: res.statusText }
      cloudlog({
        requestId: c.get('requestId'),
        message: 'getSize range fallback returned non-success response',
        fileId,
        ...diagnostic,
      })
      return diagnostic
    }

    const size = parseObjectSizeFromHeaders(res.status, contentRange, contentLength)
    await res.body?.cancel()

    const header = res.headers.get('last-modified')
    const modified = new Date(header ?? '')
    const lastModified = Number.isFinite(modified.getTime()) && modified.toUTCString() === header
      ? modified.toISOString()
      : undefined
    const diagnostic = { contentLength, contentRange, lastModified, reason, size, status: res.status, statusText: res.statusText }
    cloudlog({
      requestId: c.get('requestId'),
      message: 'getSize range fallback result',
      fileId,
      ...diagnostic,
    })
    return diagnostic
  }
  catch (fallbackError) {
    const diagnostic = { error: serializeStorageError(fallbackError), reason, size: 0 }
    cloudlogErr({
      requestId: c.get('requestId'),
      message: 'getSize range fallback failed',
      fileId,
      ...diagnostic,
      bucket: getEnv(c, 'S3_BUCKET'),
      endpoint: getEnv(c, 'S3_ENDPOINT'),
    })
    return diagnostic
  }
}

async function getSizeForKey(c: Context, client: ReturnType<typeof initS3>, fileId: string): Promise<SizeKeyDiagnostic> {
  let size = 0
  let headError: unknown
  const diagnostic: SizeKeyDiagnostic = {
    fileId,
    finalSize: 0,
    head: { size: 0, success: false },
    usedFallback: false,
  }

  try {
    // Ask Cloudflare/R2 for the raw object (no brotli/gzip) so Content-Length is preserved.
    const file = await client.statObject(fileId, {
      headers: { 'Accept-Encoding': 'identity' },
    })
    size = Number.isFinite(file.size) ? file.size : 0
    const lastModified = file.lastModified instanceof Date && Number.isFinite(file.lastModified.getTime())
      ? file.lastModified.toISOString()
      : undefined
    diagnostic.head = { lastModified, rawSize: file.size, size, success: true }
    cloudlog({
      requestId: c.get('requestId'),
      message: 'getSize head result',
      fileId,
      headSize: size,
      headRawSize: file.size,
      bucket: getEnv(c, 'S3_BUCKET'),
      endpoint: getEnv(c, 'S3_ENDPOINT'),
    })
  }
  catch (error) {
    headError = error
    diagnostic.head = { error: serializeStorageError(error), size: 0, success: false }
    cloudlogErr({
      requestId: c.get('requestId'),
      message: 'getSize head failed',
      fileId,
      error: diagnostic.head.error,
      bucket: getEnv(c, 'S3_BUCKET'),
      endpoint: getEnv(c, 'S3_ENDPOINT'),
    })
  }

  if (shouldUseSizeRangeFallback(size, headError)) {
    diagnostic.usedFallback = true
    diagnostic.range = await getSizeFromRangeFallback(c, client, fileId, headError ? 'head_error' : 'missing_head_size')
    size = diagnostic.range.size
  }

  diagnostic.finalSize = size
  cloudlog({
    requestId: c.get('requestId'),
    message: 'getSize final',
    fileId,
    bucket: getEnv(c, 'S3_BUCKET'),
    endpoint: getEnv(c, 'S3_ENDPOINT'),
    finalSize: size,
    usedFallback: diagnostic.usedFallback,
    head: diagnostic.head,
    range: diagnostic.range,
  })
  return diagnostic
}

async function getSizeDiagnostics(c: Context, fileId: string): Promise<StorageSizeDiagnostics> {
  const client = initS3(c)
  const candidateKeys = getManifestStorageCandidateKeys(fileId)
  const diagnostics: StorageSizeDiagnostics = {
    bucket: getEnv(c, 'S3_BUCKET'),
    candidateKeys,
    candidates: [],
    endpoint: getEnv(c, 'S3_ENDPOINT'),
    fileId,
    selectedCandidateKey: null,
    size: 0,
  }

  for (const candidateKey of candidateKeys) {
    const candidate = await getSizeForKey(c, client, candidateKey)
    diagnostics.candidates.push(candidate)
    if (candidate.finalSize > 0) {
      diagnostics.selectedCandidateKey = candidateKey
      diagnostics.size = candidate.finalSize
      // The object can change between requests. Use the response that supplied the size.
      diagnostics.lastModified = (candidate.usedFallback ? candidate.range : candidate.head)?.lastModified ?? null
      if (candidateKey !== fileId) {
        cloudlog({
          requestId: c.get('requestId'),
          message: 'getSize recovered from manifest storage candidate',
          fileId,
          candidateKey,
          candidateKeys,
          size: candidate.finalSize,
        })
      }
      return diagnostics
    }
  }

  cloudlogErr({
    requestId: c.get('requestId'),
    message: 'getSize exhausted storage candidates',
    ...diagnostics,
  })

  return diagnostics
}

async function getSize(c: Context, fileId: string) {
  const diagnostics = await getSizeDiagnostics(c, fileId)
  return diagnostics.size
}

/** The stored object's size and when it was written (upload completion; null if unknown). */
async function getSizeAndUploadedAt(c: Context, fileId: string): Promise<{ size: number, uploadedAt: string | null }> {
  const diagnostics = await getSizeDiagnostics(c, fileId)
  return { size: diagnostics.size, uploadedAt: diagnostics.lastModified ?? null }
}

async function getObject(c: Context, fileId: string): Promise<Response | null> {
  const client = initS3(c)
  try {
    const url = await client.getPresignedUrl('GET', fileId, {
      expirySeconds: 60,
    })
    const response = await fetch(url)
    if (!response.ok) {
      cloudlog({ requestId: c.get('requestId'), message: 'getObject failed', fileId, status: response.status })
      return null
    }
    return response
  }
  catch (error) {
    cloudlog({ requestId: c.get('requestId'), message: 'getObject error', fileId, error })
    return null
  }
}

export interface ListedObject { key: string, lastModified: Date }

/** One listing page (at most 1,000 keys) plus the token for the next page. */
async function listObjectPage(c: Context, prefix: string, continuationToken: string | null, pageSize = 1_000) {
  const client = initS3(c)
  const iterator = client.listObjectsGrouped({ prefix, pageSize, maxResults: pageSize, continuationToken: continuationToken ?? undefined })
  const objects: ListedObject[] = []
  let result = await iterator.next()
  while (!result.done) {
    if (result.value.type === 'Object')
      objects.push({ key: result.value.key, lastModified: result.value.lastModified })
    result = await iterator.next()
  }
  return { objects, nextToken: result.value ?? null }
}

export interface ListedObjectMetadata { key: string, size: number, etag: string | null, lastModified: number | null }

/** One listing page with the size metadata a manifest size receipt needs. */
async function listObjectMetadataPage(c: Context, prefix: string, continuationToken: string | null, pageSize = 1_000) {
  const client = initS3(c)
  const iterator = client.listObjectsGrouped({ prefix, pageSize, maxResults: pageSize, continuationToken: continuationToken ?? undefined })
  const objects: ListedObjectMetadata[] = []
  let result = await iterator.next()
  while (!result.done) {
    if (result.value.type === 'Object') {
      const lastModified = result.value.lastModified.getTime()
      objects.push({
        key: result.value.key,
        size: result.value.size,
        etag: result.value.etag?.replaceAll('"', '') || null,
        lastModified: Number.isFinite(lastModified) ? lastModified : null,
      })
    }
    result = await iterator.next()
  }
  return { objects, nextToken: result.value ?? null }
}

/**
 * - copied: R2 confirmed the copy.
 * - failed: R2 refused it, or its answer confirms nothing.
 * - timeout: aborted, and its connection is closed.
 * - stuck: aborted, but the request did not end; it may still hold a connection.
 */
export type TrashCopyOutcome = 'copied' | 'failed' | 'timeout' | 'stuck'

// An aborted fetch rejects at once; this only covers a runtime that does not.
export const COPY_ABORT_GRACE_MS = 250

function isCopyResultValue(name: string, value: string): boolean {
  if (name === 'LastModified')
    return /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|[+-]\d\d:\d\d)$/.test(value) && Number.isFinite(Date.parse(value))
  if (name === 'ETag')
    return /^("|&quot;|&#34;|&#x22;)?[A-Za-z0-9._-]+\1$/.test(value)
  return /^[A-Za-z0-9+/=_-]+$/.test(value)
}

// Workers have no DOMParser. Accept only the flat S3/R2 success envelope,
// consuming every field in order so errors, junk and partial XML fail closed.
function isCopyObjectResult(xml: string): boolean {
  const body = xml.trim().replace(/^<\?xml version="1\.0"(?: encoding="(?:UTF-8|utf-8)")?(?: standalone="(?:yes|no)")?\?>[ \t\r\n]*/, '')
  const root = /^<CopyObjectResult(?: xmlns="https?:\/\/s3\.amazonaws\.com\/doc\/2006-03-01\/")?>([\s\S]*)<\/CopyObjectResult>$/.exec(body)
  if (!root)
    return false

  const content = root[1]!
  const field = /[ \t\r\n]*<(ETag|LastModified|Checksum[A-Za-z0-9]+)>([^<>]+)<\/\1>[ \t\r\n]*/y
  const seen = new Set<string>()
  while (field.lastIndex < content.length) {
    const match = field.exec(content)
    if (!match)
      return false
    const name = match[1]!
    const value = match[2]!
    if (seen.has(name))
      return false
    if (!isCopyResultValue(name, value))
      return false
    seen.add(name)
  }
  return seen.has('ETag') && seen.has('LastModified')
}

/**
 * Server-side copy into the lifecycle trash; the source stays in place. The
 * request is aborted after `timeoutMs`, body read included. R2 may still apply
 * an aborted copy later, so each attempt uses a new backup namespace.
 */
async function copyObjectToTrash(c: Context, fileId: string, timeoutMs: number, backupId: string): Promise<TrashCopyOutcome> {
  if (!backupId || fileId.startsWith(R2_TRASH_PREFIX))
    return 'failed'
  const requestId = c.get('requestId')
  const fail = (details: Record<string, unknown>): TrashCopyOutcome => {
    cloudlogErr({ requestId, message: 'copy R2 object to trash failed', fileId, ...details })
    return 'failed'
  }
  try {
    // Signed here: the client's copyObject takes no AbortSignal.
    const client = initS3(c, { serverSide: true })
    const encodePath = (...segments: string[]) => segments.map(segment => encodeURIComponent(segment)).join('/')
    const bucket = getEnv(c, 'S3_BUCKET')
    const path = `${client.pathPrefix ?? ''}/${encodePath(bucket, ...getTrashPath(fileId, backupId).split('/'))}`
    const url = new URL(`${client.protocol}//${client.host}${path}`)
    // URL resolves '.' and '..' segments: the copy would land on another key,
    // and be taken for the trash copy of this one.
    if (url.pathname !== path)
      return fail({ error: 'key cannot be sent in a URL' })
    const headers = new Headers({ 'x-amz-copy-source': encodePath(bucket, ...fileId.split('/')) })
    const body = new Uint8Array()
    await signV4({
      method: 'PUT',
      url,
      headers,
      payloadHash: await sha256Hex(body),
      accessKey: getEnv(c, 'S3_ACCESS_KEY_ID'),
      secretKey: getEnv(c, 'S3_SECRET_ACCESS_KEY'),
      region: client.region,
      date: new Date(),
    })
    const controller = new AbortController()
    const request = (async (): Promise<TrashCopyOutcome> => {
      try {
        const response = await fetch(url, { method: 'PUT', headers, body, signal: controller.signal })
        const text = await response.text()
        // S3 can answer 200 with an <Error> body when the copy itself failed.
        if (response.status === 200 && isCopyObjectResult(text))
          return 'copied'
        return text.includes('<Code>NoSuchKey</Code>') ? 'failed' : fail({ status: response.status, body: text.slice(0, 500) })
      }
      catch (error) {
        return controller.signal.aborted ? 'timeout' : fail({ error: serializeStorageError(error) })
      }
    })()
    let timer: ReturnType<typeof setTimeout> | undefined
    const stuck = new Promise<TrashCopyOutcome>((resolve) => {
      timer = setTimeout(() => {
        controller.abort()
        timer = setTimeout(resolve, COPY_ABORT_GRACE_MS, 'stuck')
      }, timeoutMs)
    })
    try {
      return await Promise.race([request, stuck])
    }
    finally {
      clearTimeout(timer)
    }
  }
  catch (error) {
    return fail({ error: serializeStorageError(error) })
  }
}

/** Bounded delete: the request is aborted after `timeoutMs`. */
/**
 * Restores `fileId` from its lifecycle-trash copy when it is definitely
 * missing. 'unknown' means presence could not be established; retry later.
 */
async function restoreFromTrashIfMissing(c: Context, fileId: string, backupId: string | null): Promise<'present' | 'restored' | 'unknown' | 'failed'> {
  const presence = await getObjectPresence(c, fileId)
  if (presence === 'present')
    return 'present'
  if (presence === 'unknown')
    return 'unknown'
  try {
    await initS3(c).copyObject({ sourceKey: getTrashPath(fileId, backupId) }, fileId)
    cloudlog({ requestId: c.get('requestId'), message: 'restored R2 object from trash after unsettled delete', fileId })
    return 'restored'
  }
  catch (error) {
    cloudlogErr({ requestId: c.get('requestId'), message: 'restore R2 object from trash failed', fileId, error: serializeStorageError(error) })
    return 'failed'
  }
}

async function deleteObjectKey(c: Context, fileId: string, timeoutMs = 10_000) {
  try {
    const url = await initS3(c).getPresignedUrl('DELETE', fileId)
    const response = await fetch(url, { method: 'DELETE', signal: AbortSignal.timeout(timeoutMs) })
    await response.body?.cancel()
    if ((response.status >= 200 && response.status < 300) || response.status === 404)
      return true
    cloudlogErr({ requestId: c.get('requestId'), message: 'delete R2 object failed', fileId, status: response.status })
    return false
  }
  catch (error) {
    cloudlogErr({ requestId: c.get('requestId'), message: 'delete R2 object failed', fileId, error: serializeStorageError(error) })
    return false
  }
}

/**
 * Strict read of a DeleteObjects response: the keys of its `<Error>` entries
 * (NoSuchKey counts as deleted), or null when the body is not one complete
 * DeleteResult or an error entry names no key, so nothing can be confirmed.
 */
export function parseDeleteObjectsResult(xml: string): string[] | null {
  if (!/<DeleteResult\b[^>]*\/>/.test(xml) && !/<DeleteResult\b[^>]*>[\s\S]*<\/DeleteResult>/.test(xml))
    return null
  const failed: string[] = []
  for (const match of xml.matchAll(/<Error>([\s\S]*?)<\/Error>/g)) {
    const key = /<Key>([\s\S]*?)<\/Key>/.exec(match[1])?.[1]
    if (key === undefined)
      return null
    if (/<Code>([\s\S]*?)<\/Code>/.exec(match[1])?.[1] !== 'NoSuchKey')
      failed.push(unescapeXml(key))
  }
  return failed
}

/**
 * One DeleteObjects request for `keys` that starts only before `startBy`
 * (epoch ms) and is aborted `timeoutMs` after it started, body read included.
 * Resolves to the keys R2 reported as not deleted, or null when the outcome
 * is unknown (not started, aborted, network or HTTP error, unreadable body):
 * then none of the keys may be treated as deleted. Never falls back to
 * single-key deletes, which would start requests after `startBy`.
 */
async function deleteObjectKeysBounded(c: Context, keys: string[], options: { startBy: number, timeoutMs: number }): Promise<{ failed: string[] } | null> {
  if (keys.length === 0)
    return { failed: [] }
  if (keys.length > DELETE_OBJECTS_MAX_KEYS)
    throw new Error(`deleteObjectKeysBounded accepts at most ${DELETE_OBJECTS_MAX_KEYS} keys`)
  const requestId = c.get('requestId')
  try {
    // Same endpoint resolution as the client; the secret is not readable from it.
    const client = initS3(c, { serverSide: true })
    const bucket = getEnv(c, 'S3_BUCKET')
    const url = new URL(`${client.protocol}//${client.host}${client.pathPrefix ?? ''}/${encodeURIComponent(bucket)}?delete`)
    const body = new TextEncoder().encode(buildDeleteObjectsBody(keys))
    const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', body))
    // DeleteObjects requires a body integrity header: SHA-256 (accepted in place of Content-MD5).
    const headers = new Headers({
      'content-type': 'application/xml',
      'x-amz-checksum-sha256': btoa(String.fromCodePoint(...digest)),
      'x-amz-sdk-checksum-algorithm': 'SHA256',
    })
    await signV4({
      method: 'POST',
      url,
      headers,
      payloadHash: await sha256Hex(body),
      accessKey: getEnv(c, 'S3_ACCESS_KEY_ID'),
      secretKey: getEnv(c, 'S3_SECRET_ACCESS_KEY'),
      region: client.region,
      date: new Date(),
    })
    if (Date.now() >= options.startBy) {
      cloudlog({ requestId, message: 'DeleteObjects not started: start window passed', count: keys.length })
      return null
    }
    const controller = new AbortController()
    let timer: ReturnType<typeof setTimeout> | undefined
    const deadline = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => {
        controller.abort()
        reject(new Error(`DeleteObjects aborted after ${options.timeoutMs}ms`))
      }, options.timeoutMs)
    })
    const request = (async () => {
      const response = await fetch(url, { method: 'POST', headers, body, signal: controller.signal })
      return { status: response.status, text: await response.text() }
    })()
    try {
      const { status, text } = await Promise.race([request, deadline])
      if (status !== 200) {
        cloudlogErr({ requestId, message: 'DeleteObjects failed', count: keys.length, status, body: text.slice(0, 500) })
        return null
      }
      const failed = parseDeleteObjectsResult(text)
      if (failed === null) {
        cloudlogErr({ requestId, message: 'DeleteObjects response unreadable', count: keys.length, body: text.slice(0, 500) })
        return null
      }
      return { failed }
    }
    finally {
      clearTimeout(timer)
    }
  }
  catch (error) {
    cloudlogErr({ requestId, message: 'DeleteObjects failed', count: keys.length, error: serializeStorageError(error) })
    return null
  }
}

export interface StoredObjectInfo {
  size: number
  etag: string | null
  lastModified: number | null
}

/** HEAD an object: null when absent, throws when the storage answer is not definitive. */
async function statObject(c: Context, fileId: string): Promise<StoredObjectInfo | null> {
  const client = initS3(c)
  const url = await client.getPresignedUrl('HEAD', fileId)
  const response = await fetch(url, { method: 'HEAD', headers: { 'Accept-Encoding': 'identity' }, signal: AbortSignal.timeout(15_000) })
  await response.body?.cancel()
  if (response.status === 404)
    return null
  if (response.status !== 200)
    throw new Error(`Storage HEAD returned ${response.status}`)
  const lastModified = Date.parse(response.headers.get('last-modified') ?? '')
  return {
    size: Number.parseInt(response.headers.get('content-length') ?? '0', 10) || 0,
    etag: response.headers.get('etag')?.replaceAll('"', '') || null,
    lastModified: Number.isFinite(lastModified) ? lastModified : null,
  }
}

async function putObject(c: Context, fileId: string, data: Uint8Array, contentType = 'application/octet-stream'): Promise<{ etag: string | null }> {
  const url = await initS3(c).getPresignedUrl('PUT', fileId, {
    expirySeconds: 300,
    parameters: { 'X-Amz-Content-Sha256': 'UNSIGNED-PAYLOAD', 'x-id': 'PutObject' },
  })
  const response = await fetch(url, {
    method: 'PUT',
    body: data as Uint8Array<ArrayBuffer>,
    headers: { 'Content-Type': contentType },
    signal: AbortSignal.timeout(60_000),
  })
  await response.body?.cancel()
  if (!response.ok)
    throw new Error(`Storage PUT returned ${response.status}`)
  return { etag: response.headers.get('etag')?.replaceAll('"', '') || null }
}

/** The object no longer has the ETag the caller pinned (it was overwritten). */
export class StorageObjectChangedError extends Error {
  constructor(readonly path: string) {
    super(`Storage object ${path} changed`)
  }
}

function normalizeEtag(value: string | null | undefined): string | null {
  return value?.replace(/^W\//, '').replaceAll('"', '') || null
}

/** Pin a read to one object version: send If-Match and verify the ETag that was served. */
function conditionalReadHeaders(ifMatch: string | null | undefined, headers: Record<string, string>) {
  return ifMatch ? { ...headers, 'If-Match': `"${ifMatch}"` } : headers
}

export function assertServedEtag(path: string, response: Response, ifMatch: string | null | undefined) {
  if (!ifMatch)
    return
  const served = normalizeEtag(response.headers.get('etag'))
  if (response.status === 412 || (served && served !== ifMatch))
    throw new StorageObjectChangedError(path)
}

async function getObjectRange(c: Context, fileId: string, offset: number, length: number, ifMatch?: string | null): Promise<Uint8Array> {
  const client = initS3(c)
  const url = await client.getPresignedUrl('GET', fileId, { expirySeconds: 60 })
  const response = await fetch(url, {
    headers: conditionalReadHeaders(ifMatch, { 'Range': `bytes=${offset}-${offset + length - 1}`, 'Accept-Encoding': 'identity' }),
    signal: AbortSignal.timeout(30_000),
  })
  if (response.status !== 206 && response.status !== 200) {
    await response.body?.cancel()
    assertServedEtag(fileId, response, ifMatch)
    throw new Error(`Storage range GET returned ${response.status}`)
  }
  try {
    assertServedEtag(fileId, response, ifMatch)
  }
  catch (error) {
    await response.body?.cancel()
    throw error
  }
  const bytes = new Uint8Array(await response.arrayBuffer())
  // A server ignoring Range returns the whole object; slice the requested window.
  return response.status === 200 ? bytes.subarray(offset, offset + length) : bytes
}

/** Full object stream for server-side processing; null when absent. */
async function readObjectStream(c: Context, fileId: string, ifMatch?: string | null): Promise<Response | null> {
  const url = await initS3(c).getPresignedUrl('GET', fileId, { expirySeconds: 300 })
  const response = await fetch(url, { headers: conditionalReadHeaders(ifMatch, { 'Accept-Encoding': 'identity' }) })
  if (response.status === 404) {
    await response.body?.cancel()
    return null
  }
  try {
    assertServedEtag(fileId, response, ifMatch)
  }
  catch (error) {
    await response.body?.cancel()
    throw error
  }
  if (!response.ok) {
    await response.body?.cancel()
    throw new Error(`Storage GET returned ${response.status}`)
  }
  return response
}

/**
 * Server-side copy inside the bucket. With `ifMatch`, the copy only happens while the
 * source still has that ETag (x-amz-copy-source-if-match), so the destination is exactly
 * the object version the caller verified.
 */
async function copyObject(c: Context, sourceKey: string, destinationKey: string, ifMatch?: string | null): Promise<void> {
  const client = initS3(c)
  const bucket = getEnv(c, 'S3_BUCKET')
  const headers = new Headers()
  headers.set('x-amz-copy-source', `${bucket}/${sourceKey.split('/').map(part => encodeURIComponent(part)).join('/')}`)
  if (ifMatch)
    headers.set('x-amz-copy-source-if-match', `"${ifMatch}"`)
  let text: string
  try {
    const response = await client.makeRequest({ method: 'PUT', objectName: destinationKey, headers, returnBody: true })
    text = await response.text()
  }
  catch (error) {
    if ((error as { statusCode?: number })?.statusCode === 412)
      throw new StorageObjectChangedError(sourceKey)
    throw error
  }
  // S3 can answer 200 with an error document when the copy fails mid-way.
  if (!text.includes('CopyObjectResult'))
    throw new Error(`Storage copy failed: ${text.slice(0, 200)}`)
}

async function removeObject(c: Context, fileId: string): Promise<void> {
  const url = await initS3(c).getPresignedUrl('DELETE', fileId)
  const response = await fetch(url, { method: 'DELETE', signal: AbortSignal.timeout(15_000) })
  await response.body?.cancel()
  if (response.status >= 300 && response.status !== 404)
    throw new Error(`Storage DELETE returned ${response.status}`)
}

export const s3 = {
  copyObjectToTrash,
  restoreFromTrashIfMissing,
  deleteObjectKey,
  deleteObjectKeysBounded,
  listObjectPage,
  listObjectMetadataPage,
  getSize,
  getSizeAndUploadedAt,
  deleteObject,
  statObject,
  putObject,
  getObjectRange,
  readObjectStream,
  copyObject,
  removeObject,
  getSizeDiagnostics,
  moveObjectToTrash,
  deleteObjectsWithPrefix,
  deleteObjectKeys,
  checkIfExist,
  getSignedUrl,
  getUploadUrl,
  getObject,
}

export const s3TestUtils = {
  isManifestStorageObjectDefinitelyMissing,
  shouldUseSizeRangeFallback,
}
