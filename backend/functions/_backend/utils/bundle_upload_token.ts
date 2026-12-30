import type { Context } from 'hono'
import { Buffer } from 'node:buffer'
import { createHmac, timingSafeEqual } from 'node:crypto'
import { quickError } from './hono.ts'
import { getEnv } from './utils.ts'

// Stateless upload session token: base64url(JSON payload) + '.' + base64url(HMAC-SHA256).
// `complete` / `abort` only trust options carried here, so they cannot diverge from
// what `prepare` checked.

export const BUNDLE_UPLOAD_TOKEN_TTL_SECONDS = 60 * 60
const TOKEN_PREFIX = 'bu1'
const HMAC_KEY_CACHE_MAX = 16
const hmacKeyCache = new Map<string, Buffer>()
const utf8FatalDecoder = new TextDecoder('utf-8', { fatal: true })

export class BundleUploadTokenError extends Error {
  constructor(readonly reason: 'malformed' | 'signature' | 'expired') {
    super(`Invalid upload token (${reason})`)
  }
}

export function getBundleUploadSessionSecret(c: Context): string {
  const secret = getEnv(c, 'BUNDLE_UPLOAD_SESSION_SECRET') || getEnv(c, 'API_SECRET')
  if (!secret)
    throw quickError(503, 'upload_session_unavailable', 'Bundle upload sessions are not configured on this server')
  return secret
}

function fromBase64Url(value: string): Buffer {
  if (!/^[\w-]*$/.test(value) || value.length % 4 === 1)
    throw new BundleUploadTokenError('malformed')
  return Buffer.from(value, 'base64url')
}

function hmacKey(secret: string): Buffer {
  const cached = hmacKeyCache.get(secret)
  if (cached)
    return cached
  const key = Buffer.from(`capgo-bundle-upload:v1\n${secret}`, 'utf8')
  if (hmacKeyCache.size >= HMAC_KEY_CACHE_MAX) {
    const oldest = hmacKeyCache.keys().next().value
    if (oldest !== undefined)
      hmacKeyCache.delete(oldest)
  }
  hmacKeyCache.set(secret, key)
  return key
}

export async function signBundleUploadToken<T extends object>(secret: string, payload: T, nowSeconds = Math.floor(Date.now() / 1000), ttlSeconds = BUNDLE_UPLOAD_TOKEN_TTL_SECONDS): Promise<{ token: string, expiresAt: number }> {
  const expiresAt = nowSeconds + ttlSeconds
  const body = Buffer.from(JSON.stringify({ ...payload, iat: nowSeconds, exp: expiresAt }), 'utf8').toString('base64url')
  const signed = `${TOKEN_PREFIX}.${body}`
  const signature = createHmac('sha256', hmacKey(secret)).update(signed, 'utf8').digest('base64url')
  return { token: `${signed}.${signature}`, expiresAt }
}

export async function verifyBundleUploadToken<T extends object>(secret: string, token: unknown, nowSeconds = Math.floor(Date.now() / 1000)): Promise<T & { iat: number, exp: number }> {
  if (typeof token !== 'string' || token.length > 64 * 1024)
    throw new BundleUploadTokenError('malformed')
  const parts = token.split('.')
  if (parts.length !== 3 || parts[0] !== TOKEN_PREFIX)
    throw new BundleUploadTokenError('malformed')
  let signature: Buffer
  let bodyBytes: Buffer
  try {
    signature = fromBase64Url(parts[2]!)
    bodyBytes = fromBase64Url(parts[1]!)
  }
  catch {
    throw new BundleUploadTokenError('malformed')
  }
  const expected = createHmac('sha256', hmacKey(secret)).update(`${parts[0]}.${parts[1]}`, 'utf8').digest()
  if (signature.length !== expected.length || !timingSafeEqual(signature, expected))
    throw new BundleUploadTokenError('signature')
  let payload: T & { iat: number, exp: number }
  try {
    payload = JSON.parse(utf8FatalDecoder.decode(bodyBytes))
  }
  catch {
    throw new BundleUploadTokenError('malformed')
  }
  if (!payload || typeof payload !== 'object' || typeof payload.exp !== 'number')
    throw new BundleUploadTokenError('malformed')
  if (payload.exp <= nowSeconds)
    throw new BundleUploadTokenError('expired')
  return payload
}
