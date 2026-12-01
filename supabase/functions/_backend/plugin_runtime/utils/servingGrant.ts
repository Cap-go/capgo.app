import type { Context } from 'hono'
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
const VERIFIED_MAX_ENTRIES = 4096

const keys = new Map<string, Promise<CryptoKey>>()
/** Verified grants per signing key: a rotated key never inherits the old key's verifications. */
const verified = new WeakMap<CryptoKey, Set<string>>()

function signingSecret(c: Context): string | undefined {
  const value: unknown = c.env?.SERVING_REGION_SIGNING_KEY ?? getEnv(c, 'SERVING_REGION_SIGNING_KEY')
  return typeof value === 'string' && value.length >= 32 ? value : undefined
}

function signingKey(secret: string) {
  let key = keys.get(secret)
  if (!key) {
    key = crypto.subtle.importKey('raw', new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'])
    keys.set(secret, key)
  }
  return key
}

function base64Url(bytes: Uint8Array) {
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

async function signature(key: CryptoKey, appId: string, mask: number, expires: number) {
  const mac = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(`sg1\n${appId}\n${mask}\n${expires}`))
  // 128 bits of HMAC-SHA256 keep 5k manifest URLs short.
  return base64Url(new Uint8Array(mac, 0, 16))
}

function timingSafeEqual(left: string, right: string) {
  if (left.length !== right.length)
    return false
  let diff = 0
  for (let index = 0; index < left.length; index++)
    diff |= left.charCodeAt(index) ^ right.charCodeAt(index)
  return diff === 0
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
  return `${mask}.${expires}.${await signature(await signingKey(secret), appId, mask, expires)}`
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
  const key = await signingKey(secret)
  let known = verified.get(key)
  if (!known) {
    known = new Set()
    verified.set(key, known)
  }
  const memo = `${appId}\n${grant}`
  if (!known.has(memo)) {
    if (!timingSafeEqual(match[3], await signature(key, appId, mask, expires)))
      return null
    if (known.size >= VERIFIED_MAX_ENTRIES)
      known.clear()
    known.add(memo)
  }
  return policy
}
