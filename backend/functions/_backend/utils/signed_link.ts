import type { Context } from 'hono'
import { Buffer } from 'node:buffer'
import { createHmac, timingSafeEqual } from 'node:crypto'
import { fromBase64Url, getBuildCredentialsUploadSecret } from './build_credentials_crypto.ts'

/**
 * Stateless signed links for pages opened on a phone without a Capgo login: the iOS device
 * registration page and the build install page. A link is `<payload>.<hmac>`; the payload is
 * base64url JSON with `purpose` and `exp` (unix seconds). Each purpose has its own HMAC domain,
 * so a link minted for one page is never accepted by another.
 */

export type SignedLinkPurpose = 'ios_device_registration' | 'build_install'

const decoder = new TextDecoder()
const MAX_LINK_LENGTH = 2048
const HMAC_KEY_CACHE_MAX = 16
const hmacKeyCache = new Map<string, Buffer>()

function hmacKey(secret: string): Buffer {
  const cached = hmacKeyCache.get(secret)
  if (cached)
    return cached
  const key = Buffer.from(secret, 'utf8')
  if (hmacKeyCache.size >= HMAC_KEY_CACHE_MAX) {
    const oldest = hmacKeyCache.keys().next().value
    if (oldest !== undefined)
      hmacKeyCache.delete(oldest)
  }
  hmacKeyCache.set(secret, key)
  return key
}

function sign(secret: string, purpose: SignedLinkPurpose, payload: string): Buffer {
  return createHmac('sha256', hmacKey(secret))
    .update(`capgo-signed-link:v1:${purpose}.${payload}`, 'utf8')
    .digest()
}

export function signedLinkSecret(c: Context): string {
  return getBuildCredentialsUploadSecret(c)
}

export async function createSignedLinkToken<T extends Record<string, unknown>>(secret: string, purpose: SignedLinkPurpose, claims: T, exp: number): Promise<string> {
  const payload = Buffer.from(JSON.stringify({ ...claims, purpose, exp }), 'utf8').toString('base64url')
  return `${payload}.${sign(secret, purpose, payload).toString('base64url')}`
}

export type SignedLinkVerification<T> =
  | { ok: true, claims: T & { purpose: SignedLinkPurpose, exp: number } }
  | { ok: false, reason: 'invalid' | 'expired' }

export async function verifySignedLinkToken<T extends Record<string, unknown>>(
  secret: string,
  purpose: SignedLinkPurpose,
  token: string,
  nowSeconds = Math.floor(Date.now() / 1000),
): Promise<SignedLinkVerification<T>> {
  if (!token || token.length > MAX_LINK_LENGTH)
    return { ok: false, reason: 'invalid' }
  const parts = token.split('.')
  if (parts.length !== 2 || !parts[0] || !parts[1])
    return { ok: false, reason: 'invalid' }
  const [payload, signature] = parts as [string, string]
  let provided: Uint8Array
  let claims: T & { purpose?: unknown, exp?: unknown }
  try {
    provided = fromBase64Url(signature)
    const expected = sign(secret, purpose, payload)
    if (provided.byteLength !== expected.byteLength || !timingSafeEqual(provided, expected))
      return { ok: false, reason: 'invalid' }
    claims = JSON.parse(decoder.decode(fromBase64Url(payload)))
  }
  catch {
    return { ok: false, reason: 'invalid' }
  }
  if (!claims || typeof claims !== 'object' || claims.purpose !== purpose || !Number.isSafeInteger(claims.exp))
    return { ok: false, reason: 'invalid' }
  if ((claims.exp as number) < nowSeconds)
    return { ok: false, reason: 'expired' }
  return { ok: true, claims: claims as T & { purpose: SignedLinkPurpose, exp: number } }
}
