import type { Context } from 'hono'
import { fromBase64Url, getBuildCredentialsUploadSecret, toBase64Url } from './build_credentials_crypto.ts'

/**
 * Stateless signed links for pages opened on a phone without a Capgo login: the iOS device
 * registration page and the build install page. A link is `<payload>.<hmac>`; the payload is
 * base64url JSON with `purpose` and `exp` (unix seconds). Each purpose has its own HMAC domain,
 * so a link minted for one page is never accepted by another.
 */

export type SignedLinkPurpose = 'ios_device_registration' | 'build_install'

const encoder = new TextEncoder()
const decoder = new TextDecoder()
const MAX_LINK_LENGTH = 2048

async function sign(secret: string, purpose: SignedLinkPurpose, payload: string): Promise<Uint8Array> {
  const key = await crypto.subtle.importKey('raw', encoder.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'])
  return new Uint8Array(await crypto.subtle.sign('HMAC', key, encoder.encode(`capgo-signed-link:v1:${purpose}.${payload}`)))
}

function constantTimeEqual(a: Uint8Array, b: Uint8Array): boolean {
  if (a.length !== b.length)
    return false
  let diff = 0
  for (let i = 0; i < a.length; i++)
    diff |= a[i]! ^ b[i]!
  return diff === 0
}

export function signedLinkSecret(c: Context): string {
  return getBuildCredentialsUploadSecret(c)
}

export async function createSignedLinkToken<T extends Record<string, unknown>>(secret: string, purpose: SignedLinkPurpose, claims: T, exp: number): Promise<string> {
  const payload = toBase64Url(encoder.encode(JSON.stringify({ ...claims, purpose, exp })))
  return `${payload}.${toBase64Url(await sign(secret, purpose, payload))}`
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
    if (!constantTimeEqual(provided, await sign(secret, purpose, payload)))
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
