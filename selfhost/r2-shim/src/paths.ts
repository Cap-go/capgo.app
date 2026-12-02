// Turning a `bucket` service path into an S3 URL without letting it leave the bucket.
//
// r2.js names an object `/<bucket>/<key>`, the whole path percent-encoded once more, so the
// pathname carries no raw `/`. The first segment of the decoded path is the R2 bucket, which is
// also the S3 bucket: R2 key = S3 key.

import { ShimError } from './errors'

// S3's rule for bucket names (path-style), without adjacent dots.
const BUCKET_NAME = /^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/
const MAX_KEY_BYTES = 1024

export function isValidBucketName(name: string): boolean {
  return BUCKET_NAME.test(name) && !name.includes('..')
}

/**
 * Splits `<bucket>/<key>` and checks both. A listing `prefix` only travels as query data, so it
 * gets the bucket check alone (it may be empty or `.`).
 */
export function splitObjectPath(path: string, buckets: ReadonlySet<string>, prefix = false): { bucket: string, key: string } {
  const slash = path.indexOf('/')
  if (slash <= 0)
    throw new ShimError(400, 'InvalidBucketName', 'The path must start with an allowed bucket.')
  const bucket = path.slice(0, slash)
  const key = path.slice(slash + 1)
  if (!buckets.has(bucket))
    throw new ShimError(403, 'AccessDenied', `Bucket ${JSON.stringify(bucket)} is not in S3_BUCKETS.`)
  if (!prefix)
    checkKey(key)
  return { bucket, key }
}

/** Refuses keys S3 or a proxy could resolve outside the bucket, or that name the bucket itself. */
export function checkKey(key: string): void {
  if (key === '')
    throw new ShimError(400, 'InvalidObjectName', 'An object key cannot be empty.')
  if (new TextEncoder().encode(key).byteLength > MAX_KEY_BYTES)
    throw new ShimError(400, 'InvalidObjectName', 'The object key is too long.')
  if (key.split('/').some(segment => segment === '.' || segment === '..'))
    throw new ShimError(400, 'InvalidObjectName', 'An object key cannot have a "." or ".." segment.')
}

/** Every segment percent-encoded, so nothing in the key is read as URL syntax. */
export function encodeKey(key: string): string {
  return key.split('/').map(segment => encodeURIComponent(segment)
    .replace(/[!'()*]/g, c => `%${c.charCodeAt(0).toString(16).toUpperCase()}`)).join('/')
}

/**
 * The S3 URL of `key` in `bucket` (or of the bucket itself when `key` is null), path-style.
 * Refuses any URL the parser normalised: its origin must be the endpoint's and its path exactly
 * `/<bucket>/<encoded key>`, which starts with `/<bucket>/`.
 */
export function s3Url(endpoint: URL, bucket: string, key: string | null, query = ''): URL {
  if (!isValidBucketName(bucket))
    throw new ShimError(400, 'InvalidBucketName', 'The bucket name is not valid.')
  if (key !== null)
    checkKey(key)
  const path = key === null ? `/${bucket}` : `/${bucket}/${encodeKey(key)}`
  const url = new URL(`${endpoint.origin}${path}${query ? `?${query}` : ''}`)
  const inBucket = key === null ? url.pathname === path : url.pathname.startsWith(`/${bucket}/`)
  if (url.origin !== endpoint.origin || url.pathname !== path || !inBucket)
    throw new ShimError(400, 'InvalidObjectName', 'The object key does not stay inside its bucket.')
  return url
}
