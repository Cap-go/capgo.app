import type { Context } from 'hono'
import { Buffer } from 'node:buffer'
import { createHash, createHmac, timingSafeEqual } from 'node:crypto'
import { getOrSetBoundedCache } from './bounded_cache.ts'
import { DELETE_OBJECTS_MAX_KEYS, initS3, resolveStorageEndpoint, s3 } from './s3.ts'
import { presignS3GetUrlSync } from './s3_sign.ts'
import { getEnv } from './utils.ts'

// Avatars, org logos and app icons live in R2 under this prefix of the main
// bucket. The object path after the prefix is the value stored in
// users.image_url, orgs.logo and apps.icon_url (e.g. `org/{orgId}/{appId}/icon`).
export const IMAGE_KEY_PREFIX = 'images/'
// Same lifetime the Supabase signed URLs had; also the S3 presign maximum.
export const IMAGE_SIGNED_URL_TTL_SECONDS = 60 * 60 * 24 * 7
// Both R2 bucket.delete(keys) and S3 DeleteObjects accept up to 1,000 keys per call.
export const IMAGE_DELETE_BATCH_SIZE = DELETE_OBJECTS_MAX_KEYS
// Both R2 bucket.list() and S3 ListObjectsV2 return up to 1,000 objects per page.
export const IMAGE_LIST_PAGE_SIZE = 1_000

const IMAGE_TOKEN_VERSION = 'v1'
// Long enough to keep image URLs stable across a working session; the console
// fetches a new one before it runs out.
export const IMAGE_TOKEN_TTL_SECONDS = 60 * 60 * 12
const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const IMAGE_TOKEN_KEY_CACHE_MAX = 16
const imageTokenKeyCache = new Map<string, Buffer>()

export interface ImageObjectEntry {
  /** Path relative to the `images/` prefix (e.g. `{userId}/avatar.png`, `org/{orgId}/logo/a.png`). */
  path: string
  /** Last modified / uploaded timestamp, or null when storage omitted a valid date. */
  lastModified: Date | null
}

export interface ImageObjectsPage {
  objects: ImageObjectEntry[]
  /** Pagination cursor / continuation token for the next page, or null when done. */
  nextCursor: string | null
}

// Every image operation is sent by this runtime; presigned GET URLs are the
// exception and keep the client-facing endpoint.
function imageClient(c: Context) {
  return initS3(c, { serverSide: true })
}

function expectedAttachmentBucketName(envName: string): string | null {
  if (envName.endsWith('-prod'))
    return 'capgo'
  if (envName.endsWith('-preprod'))
    return 'capgo-preprod'
  if (envName.endsWith('-local'))
    return 'capgo-local'
  return null
}

// On Cloudflare Workers, ATTACHMENT_BUCKET is bound per worker environment
// (`capgo` / `capgo-preprod` / `capgo-local` in api/cloudflare.config.ts).
// Only use direct R2 list/delete when ATTACHMENT_BUCKET is bound and does not disagree
// with the configured S3_BUCKET used by uploadImage/listImageObjectsPage; otherwise fall back
// to S3 HTTP APIs so non-prod environments with mismatched S3_BUCKET stay safe.
function imageR2Bucket(c: Context): R2Bucket | undefined {
  const bucket = (c.env as { ATTACHMENT_BUCKET?: unknown } | undefined)?.ATTACHMENT_BUCKET
  if (!bucket || typeof bucket !== 'object' || typeof (bucket as R2Bucket).list !== 'function' || typeof (bucket as R2Bucket).delete !== 'function')
    return undefined
  const envName = getEnv(c, 'ENV_NAME').trim()
  const configuredBucket = getEnv(c, 'S3_BUCKET').trim()
  if (envName && configuredBucket) {
    const boundBucket = expectedAttachmentBucketName(envName)
    if (!boundBucket || boundBucket !== configuredBucket)
      return undefined
  }
  return bucket as R2Bucket
}

function trimSlashes(value: string, { start = true, end = false } = {}) {
  let from = 0
  let to = value.length
  while (start && from < to && value[from] === '/')
    from++
  while (end && to > from && value[to - 1] === '/')
    to--
  return value.slice(from, to)
}

export function imageObjectKey(path: string) {
  return `${IMAGE_KEY_PREFIX}${path.charCodeAt(0) === 47 /* '/' */ ? trimSlashes(path) : path}`
}

function folderKey(prefix: string) {
  const trimmed = trimSlashes(prefix, { end: true })
  return trimmed ? `${IMAGE_KEY_PREFIX}${trimmed}/` : IMAGE_KEY_PREFIX
}

function isNotFound(error: unknown) {
  if (!error || typeof error !== 'object')
    return false
  const candidate = error as { code?: unknown, status?: unknown, statusCode?: unknown }
  return candidate.statusCode === 404 || candidate.status === 404 || candidate.code === 'NoSuchKey'
}

export function imageExists(c: Context, path: string): Promise<boolean> {
  return imageClient(c).exists(imageObjectKey(path))
}

/**
 * Store an image object. Without `upsert`, an existing object is left untouched
 * and `conflict` is returned, matching the Supabase Storage 409 behaviour.
 */
export async function uploadImage(
  c: Context,
  path: string,
  data: Uint8Array,
  options: { contentType?: string, upsert?: boolean } = {},
): Promise<'ok' | 'conflict'> {
  const client = imageClient(c)
  const key = imageObjectKey(path)
  if (!options.upsert && await client.exists(key))
    return 'conflict'
  // Presigned PUT with an unsigned payload, like bundle uploads: the body and
  // its headers are not part of the signature, so proxies in front of the
  // bucket (local Kong) cannot invalidate it.
  const url = await client.getPresignedUrl('PUT', key, {
    expirySeconds: 300,
    parameters: { 'X-Amz-Content-Sha256': 'UNSIGNED-PAYLOAD', 'x-id': 'PutObject' },
  })
  const response = await fetch(url, {
    method: 'PUT',
    body: data as Uint8Array<ArrayBuffer>,
    headers: {
      'Content-Type': options.contentType || 'application/octet-stream',
      'Cache-Control': 'private, max-age=0',
    },
    signal: AbortSignal.timeout(30_000),
  })
  if (!response.ok) {
    const detail = await response.text().catch(() => '')
    throw Object.assign(new Error(`Image upload failed with status ${response.status}`), { statusCode: response.status, detail: detail.slice(0, 500) })
  }
  await response.body?.cancel()
  return 'ok'
}

/** Download an image object; null when it does not exist. */
export async function downloadImage(c: Context, path: string): Promise<Response | null> {
  try {
    return await imageClient(c).getObject(imageObjectKey(path))
  }
  catch (error) {
    if (isNotFound(error))
      return null
    throw error
  }
}

/** Delete image objects; a missing object is not an error. */
export async function removeImages(c: Context, paths: string[]) {
  if (paths.length === 0)
    return
  const keys = paths.map(imageObjectKey)
  const bucket = imageR2Bucket(c)
  if (bucket) {
    for (let i = 0; i < keys.length; i += IMAGE_DELETE_BATCH_SIZE)
      await bucket.delete(keys.slice(i, i + IMAGE_DELETE_BATCH_SIZE))
    return
  }
  const client = imageClient(c)
  if (keys.length === 1) {
    try {
      await client.deleteObject(keys[0])
    }
    catch (error) {
      if (!isNotFound(error))
        throw error
    }
    return
  }
  const failed: string[] = []
  for (let i = 0; i < keys.length; i += IMAGE_DELETE_BATCH_SIZE) {
    const result = await s3.deleteObjectKeys(c, keys.slice(i, i + IMAGE_DELETE_BATCH_SIZE), { client })
    failed.push(...result.failed)
  }
  if (failed.length > 0)
    throw new Error(`Failed to delete ${failed.length} image object(s)`)
}

function normalizeTimestamp(value: unknown): Date | null {
  return value instanceof Date && Number.isFinite(value.getTime()) ? value : null
}

/**
 * List one flat page of image objects under `prefix` (default: all `images/`),
 * using the direct R2 binding when available and falling back to flat S3
 * `ListObjectsV2` (without a delimiter) for self-hosted or unbound environments.
 */
export async function listImageObjectsPage(
  c: Context,
  prefix = '',
  cursor?: string | null,
  limit = IMAGE_LIST_PAGE_SIZE,
): Promise<ImageObjectsPage> {
  const fullPrefix = folderKey(prefix)
  const pageSize = Math.max(1, Math.min(Math.trunc(limit), IMAGE_LIST_PAGE_SIZE))

  const bucket = imageR2Bucket(c)
  if (bucket) {
    const listed = await bucket.list({
      prefix: fullPrefix,
      limit: pageSize,
      cursor: cursor || undefined,
    })
    const objects: ImageObjectEntry[] = []
    for (const object of listed.objects) {
      if (!object.key.startsWith(IMAGE_KEY_PREFIX))
        continue
      const path = object.key.slice(IMAGE_KEY_PREFIX.length)
      if (!path || path.endsWith('/'))
        continue
      objects.push({ path, lastModified: normalizeTimestamp(object.uploaded) })
    }
    const nextCursor = listed.truncated && listed.cursor ? listed.cursor : null
    return { objects, nextCursor }
  }

  const iterator = imageClient(c).listObjectsGrouped({
    prefix: fullPrefix,
    pageSize,
    maxResults: pageSize,
    continuationToken: cursor || undefined,
  })
  const objects: ImageObjectEntry[] = []
  let result = await iterator.next()
  while (!result.done) {
    if (result.value.type === 'Object' && result.value.key.startsWith(IMAGE_KEY_PREFIX)) {
      const path = result.value.key.slice(IMAGE_KEY_PREFIX.length)
      if (path && !path.endsWith('/'))
        objects.push({ path, lastModified: normalizeTimestamp(result.value.lastModified) })
    }
    result = await iterator.next()
  }
  const nextCursor = typeof result.value === 'string' && result.value.length > 0 ? result.value : null
  return { objects, nextCursor }
}

/**
 * Delete every image object under a folder, recursively. Returns how many were
 * removed. With a `deadline` (epoch ms) it stops starting deletes once that has
 * passed, leaving the rest of the folder for a later call.
 */
export async function removeImageFolder(c: Context, prefix: string, options: { deadline?: number } = {}) {
  // An empty or slash-only prefix would target every image object.
  if (!trimSlashes(prefix, { end: true }))
    throw new Error('removeImageFolder requires a non-empty folder')
  const fullPrefix = folderKey(prefix)

  const bucket = imageR2Bucket(c)
  if (bucket) {
    let deleted = 0
    let cursor: string | undefined
    while (true) {
      if (options.deadline !== undefined && Date.now() >= options.deadline)
        break
      const listed = await bucket.list({ prefix: fullPrefix, limit: IMAGE_DELETE_BATCH_SIZE, cursor })
      const keys = listed.objects.map(object => object.key)
      for (let i = 0; i < keys.length; i += IMAGE_DELETE_BATCH_SIZE) {
        if (options.deadline !== undefined && Date.now() >= options.deadline)
          return deleted
        const batch = keys.slice(i, i + IMAGE_DELETE_BATCH_SIZE)
        await bucket.delete(batch)
        deleted += batch.length
      }
      if (!listed.truncated || !listed.cursor)
        break
      cursor = listed.cursor
    }
    return deleted
  }

  const result = await s3.deleteObjectsWithPrefix(c, fullPrefix, { deadline: options.deadline })
  if (result.failed > 0)
    throw new Error(`Failed to delete ${result.failed} image object(s) under ${fullPrefix}`)
  return result.deleted
}

interface ResolvedImagePresignConfig {
  endPoint: string
  bucket: string
  accessKey: string
  secretKey: string
  region: string
}

// Per-request hoist so 1,000-row list responses resolve S3 env & endpoint once per Context.
const requestPresignConfigCache = new WeakMap<object, ResolvedImagePresignConfig>()

function getImagePresignConfig(c: Context): ResolvedImagePresignConfig {
  const cacheable = c !== null && typeof c === 'object'
  if (cacheable) {
    const cached = requestPresignConfigCache.get(c)
    if (cached)
      return cached
  }
  const config: ResolvedImagePresignConfig = {
    endPoint: resolveStorageEndpoint(c),
    bucket: getEnv(c, 'S3_BUCKET'),
    accessKey: getEnv(c, 'S3_ACCESS_KEY_ID'),
    secretKey: getEnv(c, 'S3_SECRET_ACCESS_KEY'),
    region: getEnv(c, 'S3_REGION') || 'us-east-1',
  }
  if (cacheable)
    requestPresignConfigCache.set(c, config)
  return config
}

/** Synchronous presigned R2 GET URL for an image object path. Callers must check ownership first. */
export function presignImageUrlSync(
  c: Context,
  path: string,
  expirySeconds = IMAGE_SIGNED_URL_TTL_SECONDS,
  requestDate?: Date,
): string {
  const config = getImagePresignConfig(c)
  return presignS3GetUrlSync({
    endPoint: config.endPoint,
    bucket: config.bucket,
    objectName: imageObjectKey(path),
    accessKey: config.accessKey,
    secretKey: config.secretKey,
    region: config.region,
    pathStyle: true,
    expirySeconds: Math.min(expirySeconds, IMAGE_SIGNED_URL_TTL_SECONDS),
    requestDate,
  })
}

/** Presigned R2 GET URL for an image object path. Callers must check ownership first. */
export async function presignImageUrl(
  c: Context,
  path: string,
  expirySeconds = IMAGE_SIGNED_URL_TTL_SECONDS,
  requestDate?: Date,
): Promise<string> {
  return presignImageUrlSync(c, path, expirySeconds, requestDate)
}

function imageTokenKey(c: Context): Buffer | null {
  const secret = getEnv(c, 'S3_SECRET_ACCESS_KEY')
  if (!secret)
    return null
  return getOrSetBoundedCache(imageTokenKeyCache, secret, IMAGE_TOKEN_KEY_CACHE_MAX, () =>
    createHash('sha256')
      .update(`capgo-image-token:${IMAGE_TOKEN_VERSION}:${secret}`, 'utf8')
      .digest())
}

function fromBase64Url(value: string): Buffer | null {
  try {
    return Buffer.from(atob(value.replaceAll('-', '+').replaceAll('_', '/')), 'latin1')
  }
  catch {
    return null
  }
}

/**
 * Image token: `<userId>.<expiresAt>.<hmac>`. A JWT-like credential that can
 * only read images, so it may sit in `<img src>` URLs, which cannot send the
 * session bearer header. The read endpoint resolves the user from it and runs
 * the normal per-path permission check, so one token covers every image the
 * user may see and URLs stay stable (cacheable) for its lifetime.
 */
export async function createImageToken(c: Context, userId: string, expiresInSeconds = IMAGE_TOKEN_TTL_SECONDS) {
  const key = imageTokenKey(c)
  if (!key || !UUID_REGEX.test(userId))
    return null
  const expiresAt = Math.floor(Date.now() / 1000) + Math.min(expiresInSeconds, IMAGE_TOKEN_TTL_SECONDS)
  const signature = createHmac('sha256', key)
    .update(`${IMAGE_TOKEN_VERSION}\n${expiresAt}\n${userId}`, 'utf8')
    .digest('base64url')
  return { token: `${userId}.${expiresAt}.${signature}`, expiresAt }
}

/** The user an image token was issued to, or null when it is invalid or expired. */
export async function verifyImageToken(c: Context, token: string): Promise<string | null> {
  const [userId, expiresAtRaw, signatureRaw, ...rest] = token.split('.')
  if (rest.length > 0 || !userId || !UUID_REGEX.test(userId) || !expiresAtRaw || !/^\d{1,12}$/.test(expiresAtRaw) || !signatureRaw)
    return null
  const expiresAt = Number(expiresAtRaw)
  if (expiresAt < Math.floor(Date.now() / 1000))
    return null
  const signature = fromBase64Url(signatureRaw)
  const key = imageTokenKey(c)
  if (!signature || !key)
    return null
  const expected = createHmac('sha256', key)
    .update(`${IMAGE_TOKEN_VERSION}\n${expiresAt}\n${userId}`, 'utf8')
    .digest()
  return signature.length === expected.length && timingSafeEqual(signature, expected) ? userId : null
}
