import type { Context } from 'hono'
import { Buffer } from 'node:buffer'
import { createHmac, timingSafeEqual } from 'node:crypto'
import type { ServingPolicy } from './servingRegions.ts'
import { isRestrictedServingPolicy, SERVING_REGIONS } from './servingRegions.ts'
import { getEnv } from './utils.ts'

/**
 * Download grants: /updates checks the serving policy once, then signs the
 * allowed regions into every zip/manifest URL it issues. The files ingress
 * verifies the grant with local crypto (no policy read, no subrequest) and
 * only compares its own trusted request.cf.colo with the signed regions.
 *
 * The grant is bound to the app (the files ingress reads the app from the
 * storage key, never from a parameter) and to an expiry. It carries no
 * device or path, so every URL of one /updates answer repeats the same
 * value, which compresses well and verifies once per isolate.
 */
export const SERVING_GRANT_QUERY_PARAM = 'sg'
/** Long enough for a slow 5k-file delta download; after it the ingress re-checks the cached policy. */
export const SERVING_GRANT_LIFETIME_SECONDS = 24 * 3600
/** Expiry rounds up to this step so URLs issued within it are identical. */
const SERVING_GRANT_STEP_SECONDS = 3600
const RESTRICTED_BIT = 1 << SERVING_REGIONS.length
const MAX_MASK = (RESTRICTED_BIT << 1) - 1
const GRANT_RE = /^(\d{1,4})\.(\d{1,12})\.([\w-]{22})$/
const SIGNING_KEYS_MAX_ENTRIES = 16
const ISSUED_MAX_ENTRIES = 4096
const VERIFIED_MAX_ENTRIES = 4096

/**
 * Raw UTF-8 secret bytes per signing key (bounded, oldest-evicting). Using
 * synchronous Buffers avoids caching cross-request Promise<CryptoKey> values
 * across Cloudflare Workers requests.
 */
const keys = new Map<string, Buffer>()
/** Issued grants per signing key: deterministic within a 1-hour expiry step. */
const issued = new WeakMap<Buffer, Map<string, string>>()
/** Verified grants per signing key: a rotated key never inherits the old key's verifications. */
const verified = new WeakMap<Buffer, Set<string>>()

function signingSecret(c: Context): string | undefined {
  const value: unknown = c.env?.SERVING_REGION_SIGNING_KEY ?? getEnv(c, 'SERVING_REGION_SIGNING_KEY')
  return typeof value === 'string' && value.length >= 32 ? value : undefined
}

function signingKey(secret: string): Buffer {
  const existing = keys.get(secret)
  if (existing)
    return existing
  if (keys.size >= SIGNING_KEYS_MAX_ENTRIES) {
    const oldest = keys.keys().next().value
    if (oldest !== undefined)
      keys.delete(oldest)
  }
  const key = Buffer.from(secret, 'utf8')
  keys.set(secret, key)
  return key
}

function signature(key: Buffer, appId: string, mask: number, expires: number): string {
  // 128 bits of HMAC-SHA256 keep 5k manifest URLs short.
  return createHmac('sha256', key)
    .update(`sg1\n${appId}\n${mask}\n${expires}`, 'utf8')
    .digest()
    .subarray(0, 16)
    .toString('base64url')
}

function equalSignature(left: string, right: string): boolean {
  const leftBuf = Buffer.from(left, 'utf8')
  const rightBuf = Buffer.from(right, 'utf8')
  return leftBuf.byteLength === rightBuf.byteLength && timingSafeEqual(leftBuf, rightBuf)
}

export function servingGrantMask(policy: ServingPolicy) {
  let mask = isRestrictedServingPolicy(policy) ? RESTRICTED_BIT : 0
  for (const region of policy.regions)
    mask |= 1 << SERVING_REGIONS.indexOf(region)
  return mask
}

function policyFromMask(mask: number): ServingPolicy | null {
  if (mask > MAX_MASK)
    return null
  const regions = SERVING_REGIONS.filter((_, index) => (mask & (1 << index)) !== 0)
  if (regions.length === 0)
    return null
  const policy: ServingPolicy = { regions, mode: (mask & RESTRICTED_BIT) !== 0 ? 'block' : 'route' }
  // A canonical encoding only: the restricted bit must match the region set.
  return servingGrantMask(policy) === mask ? policy : null
}

/**
 * Signs the admitted policy for this app. null when no signing key is
 * configured: URLs are then issued without a grant and the files ingress
 * falls back to its cached policy.
 */
export async function issueServingGrant(c: Context, appId: string, policy: ServingPolicy, now = Date.now()): Promise<string | null> {
  const secret = signingSecret(c)
  if (!secret)
    return null
  const mask = servingGrantMask(policy)
  const expires = Math.ceil((now / 1000 + SERVING_GRANT_LIFETIME_SECONDS) / SERVING_GRANT_STEP_SECONDS) * SERVING_GRANT_STEP_SECONDS
  const key = signingKey(secret)
  let known = issued.get(key)
  if (!known) {
    known = new Map()
    issued.set(key, known)
  }
  const cacheKey = `${appId}\n${mask}\n${expires}`
  const cached = known.get(cacheKey)
  if (cached !== undefined)
    return cached
  const grant = `${mask}.${expires}.${signature(key, appId, mask, expires)}`
  if (known.size >= ISSUED_MAX_ENTRIES) {
    const oldest = known.keys().next().value
    if (oldest !== undefined)
      known.delete(oldest)
  }
  known.set(cacheKey, grant)
  return grant
}

/**
 * The policy signed into a grant for this app, or null when the grant is
 * absent, malformed, expired, for another app or not signed by our key.
 * Local crypto only; a verified signature is remembered per isolate.
 */
export async function verifyServingGrant(c: Context, appId: string, grant: string | null | undefined, now = Date.now()): Promise<ServingPolicy | null> {
  if (!grant)
    return null
  const match = GRANT_RE.exec(grant)
  const secret = signingSecret(c)
  if (!match || !secret)
    return null
  const mask = Number(match[1])
  const expires = Number(match[2])
  const policy = policyFromMask(mask)
  const nowSeconds = now / 1000
  if (!policy || expires < nowSeconds || expires > nowSeconds + SERVING_GRANT_LIFETIME_SECONDS + SERVING_GRANT_STEP_SECONDS)
    return null
  const key = signingKey(secret)
  let known = verified.get(key)
  if (!known) {
    known = new Set()
    verified.set(key, known)
  }
  const memo = `${appId}\n${grant}`
  if (!known.has(memo)) {
    if (!equalSignature(match[3], signature(key, appId, mask, expires)))
      return null
    if (known.size >= VERIFIED_MAX_ENTRIES) {
      const oldest = known.values().next().value
      if (oldest !== undefined)
        known.delete(oldest)
    }
    known.add(memo)
  }
  return policy
}
