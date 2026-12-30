/**
 * Encryption + upload-capability helpers for stored native build credentials.
 *
 * - Credentials are sealed with AES-256-GCM. The AES key is derived (HKDF-SHA-256, with a
 *   build-credentials label) from BUILD_CREDENTIALS_ENCRYPTION_KEY, or from API_SECRET when
 *   that optional dedicated key is not set; the additional authenticated data binds the
 *   ciphertext to app_id + platform so a row cannot be replayed onto another app.
 * - key_version is a fingerprint of the secret that sealed the row. Rotation: set the new
 *   secret in BUILD_CREDENTIALS_ENCRYPTION_KEY and the old one in
 *   BUILD_CREDENTIALS_ENCRYPTION_KEY_PREVIOUS (API_SECRET is the implicit previous key, so
 *   moving off the fallback needs nothing else); rows in both app_build_credentials and
 *   app_code_sync are re-sealed with the current key on their next write and on read, via
 *   needsReseal. Before dropping BUILD_CREDENTIALS_ENCRYPTION_KEY_PREVIOUS, verify no rows
 *   in app_build_credentials or app_code_sync still hold the retired key_version.
 * - Upload tokens are HMAC-SHA-256 capabilities signed with BUILD_CREDENTIALS_UPLOAD_SECRET
 *   (falls back to API_SECRET, same pattern as notification secrets). They are single use:
 *   the signed nonce is recorded in build_credentials_upload_token_uses on first upload.
 *
 * Never log plaintext, ciphertext or tokens.
 */
import type { Context } from 'hono'
import type { BuildPlatform } from './build_credentials_validation.ts'
import { Buffer } from 'node:buffer'
import { createCipheriv, createDecipheriv, createHash, createHmac, hkdfSync, randomBytes, timingSafeEqual } from 'node:crypto'
import { quickError } from './hono.ts'
import { getEnv } from './utils.ts'

export const BUILD_CREDENTIALS_ENCRYPTION_KEY_ENV = 'BUILD_CREDENTIALS_ENCRYPTION_KEY'
export const BUILD_CREDENTIALS_ENCRYPTION_KEY_PREVIOUS_ENV = 'BUILD_CREDENTIALS_ENCRYPTION_KEY_PREVIOUS'
export const BUILD_CREDENTIALS_UPLOAD_SECRET_ENV = 'BUILD_CREDENTIALS_UPLOAD_SECRET'
export const BUILD_CREDENTIALS_UPLOAD_TTL_SECONDS = 10 * 60

const ENVELOPE_VERSION = 'v1'
const MIN_SECRET_BYTES = 32
const MIN_FALLBACK_SECRET_BYTES = 16
const GCM_IV_BYTES = 12
const GCM_AUTH_TAG_BYTES = 16
const KEY_CACHE_MAX = 16
const HKDF_SALT = Buffer.from('capgo-build-credentials', 'utf8')
const HKDF_INFO = Buffer.from('aes-256-gcm:v1', 'utf8')
const decoder = new TextDecoder()

interface DerivedEncryptionKey {
  aesKey: Buffer
  kid: string
}

const encryptionKeyCache = new Map<string, DerivedEncryptionKey>()
const uploadHmacKeyCache = new Map<string, Buffer>()

export function toBase64Url(bytes: Uint8Array): string {
  return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength).toString('base64url')
}

export function fromBase64Url(value: string): Uint8Array<ArrayBuffer> {
  if (!/^[\w-]*$/.test(value) || value.length % 4 === 1)
    throw new Error('invalid base64url')
  return new Uint8Array(Buffer.from(value, 'base64url'))
}

function isStrongSecret(secret: string | undefined): secret is string {
  return !!secret && Buffer.byteLength(secret, 'utf8') >= MIN_SECRET_BYTES
}

/** API_SECRET already guards internal service calls; HKDF still separates this use of it. */
function isUsableFallbackSecret(secret: string | undefined): secret is string {
  return !!secret && Buffer.byteLength(secret, 'utf8') >= MIN_FALLBACK_SECRET_BYTES
}

function getDerivedEncryptionKey(secret: string): DerivedEncryptionKey {
  const cached = encryptionKeyCache.get(secret)
  if (cached)
    return cached
  const kid = `k_${createHash('sha256').update(`capgo-build-credentials-kid:v1:${secret}`, 'utf8').digest('hex').slice(0, 16)}`
  const aesKey = Buffer.from(hkdfSync('sha256', Buffer.from(secret, 'utf8'), HKDF_SALT, HKDF_INFO, 32))
  const entry: DerivedEncryptionKey = { aesKey, kid }
  if (encryptionKeyCache.size >= KEY_CACHE_MAX) {
    const oldest = encryptionKeyCache.keys().next().value
    if (oldest !== undefined)
      encryptionKeyCache.delete(oldest)
  }
  encryptionKeyCache.set(secret, entry)
  return entry
}

export async function buildCredentialsKeyVersion(secret: string): Promise<string> {
  return getDerivedEncryptionKey(secret).kid
}

/** `code_sync` seals the app's repository token (app_code_sync) with the same keyring. */
export type SealScope = BuildPlatform | 'code_sync'

function buildAad(appId: string, platform: SealScope): Buffer {
  return Buffer.from(`capgo-build-credentials:${ENVELOPE_VERSION}\n${appId}\n${platform}`, 'utf8')
}

export interface SealedBuildCredentials {
  ciphertext: string
  keyVersion: string
}

export async function sealBuildCredentials(input: {
  secret: string
  appId: string
  platform: SealScope
  credentials: Record<string, string>
}): Promise<SealedBuildCredentials> {
  const iv = randomBytes(GCM_IV_BYTES)
  const { aesKey, kid } = getDerivedEncryptionKey(input.secret)
  const cipher = createCipheriv('aes-256-gcm', aesKey, iv)
  cipher.setAAD(buildAad(input.appId, input.platform))
  const encrypted = cipher.update(JSON.stringify(input.credentials), 'utf8')
  const final = cipher.final()
  const authTag = cipher.getAuthTag()
  const sealed = Buffer.concat([encrypted, final, authTag])
  return {
    ciphertext: `${ENVELOPE_VERSION}:${iv.toString('base64url')}:${sealed.toString('base64url')}`,
    keyVersion: kid,
  }
}

export interface BuildCredentialsKeyring {
  current: string
  previous?: string
}

/**
 * Opens a sealed row. Picks the secret by key_version (current, then previous).
 * Throws on unknown key version, tampering, or an app_id/platform mismatch (AAD).
 */
export async function openBuildCredentials(input: {
  keyring: BuildCredentialsKeyring
  appId: string
  platform: SealScope
  ciphertext: string
  keyVersion: string
}): Promise<{ credentials: Record<string, string>, needsReseal: boolean }> {
  const { keyring } = input
  const currentDerived = getDerivedEncryptionKey(keyring.current)
  let aesKey: Buffer | undefined
  let needsReseal = false
  if (input.keyVersion === currentDerived.kid) {
    aesKey = currentDerived.aesKey
  }
  else if (keyring.previous) {
    const previousDerived = getDerivedEncryptionKey(keyring.previous)
    if (input.keyVersion === previousDerived.kid) {
      aesKey = previousDerived.aesKey
      needsReseal = true
    }
  }
  if (!aesKey)
    throw new Error('build credentials sealed with an unknown key version')

  const parts = input.ciphertext.split(':')
  if (parts.length !== 3)
    throw new Error('invalid build credentials envelope')
  const [version, ivValue, cipherValue] = parts
  if (version !== ENVELOPE_VERSION || !ivValue || !cipherValue)
    throw new Error('invalid build credentials envelope')
  const iv = fromBase64Url(ivValue)
  const cipherAndTag = fromBase64Url(cipherValue)
  if (cipherAndTag.byteLength < GCM_AUTH_TAG_BYTES)
    throw new Error('invalid build credentials envelope')
  const ciphertext = cipherAndTag.subarray(0, cipherAndTag.byteLength - GCM_AUTH_TAG_BYTES)
  const authTag = cipherAndTag.subarray(cipherAndTag.byteLength - GCM_AUTH_TAG_BYTES)

  const decipher = createDecipheriv('aes-256-gcm', aesKey, iv)
  decipher.setAAD(buildAad(input.appId, input.platform))
  decipher.setAuthTag(authTag)
  const plaintext = Buffer.concat([decipher.update(ciphertext), decipher.final()])

  const parsed = JSON.parse(decoder.decode(plaintext)) as unknown
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed))
    throw new Error('invalid build credentials payload')
  const credentials: Record<string, string> = {}
  for (const [k, v] of Object.entries(parsed)) {
    if (typeof v === 'string')
      credentials[k] = v
  }
  return { credentials, needsReseal }
}

/** Runtime keyring; 503 when the encryption key is not configured (feature unavailable). */
export function getBuildCredentialsKeyring(c: Context): BuildCredentialsKeyring {
  const dedicated = getEnv(c, BUILD_CREDENTIALS_ENCRYPTION_KEY_ENV)
  const apiSecret = getEnv(c, 'API_SECRET')
  const current = isStrongSecret(dedicated) ? dedicated : (isUsableFallbackSecret(apiSecret) ? apiSecret : undefined)
  if (!current) {
    throw quickError(503, 'build_credentials_unavailable', 'Stored build credentials are not configured on this server', {}, undefined, { alert: false })
  }
  const explicitPrevious = getEnv(c, BUILD_CREDENTIALS_ENCRYPTION_KEY_PREVIOUS_ENV)
  const previous = isStrongSecret(explicitPrevious)
    ? explicitPrevious
    : (current !== apiSecret && isUsableFallbackSecret(apiSecret) ? apiSecret : undefined)
  return { current, previous }
}

// ---------------------------------------------------------------------------
// Upload capability token
// ---------------------------------------------------------------------------

export type BuildCredentialsWriteMode = 'replace' | 'merge'

export interface BuildCredentialsUploadClaims {
  app_id: string
  platform: BuildPlatform
  mode: BuildCredentialsWriteMode
  /** User that minted the token. */
  user_id: string
  /** API key row that minted the token; permission is re-checked against it at upload time. */
  apikey_id: number
  /** Unix seconds. */
  exp: number
  /** Random id; burned on first successful upload (single-use token). */
  nonce: string
}

const TOKEN_DOMAIN = 'capgo-build-credentials-upload:v1'

function getUploadHmacKey(secret: string): Buffer {
  const cached = uploadHmacKeyCache.get(secret)
  if (cached)
    return cached
  const key = Buffer.from(secret, 'utf8')
  if (uploadHmacKeyCache.size >= KEY_CACHE_MAX) {
    const oldest = uploadHmacKeyCache.keys().next().value
    if (oldest !== undefined)
      uploadHmacKeyCache.delete(oldest)
  }
  uploadHmacKeyCache.set(secret, key)
  return key
}

function hmac(secret: string, value: string): Buffer {
  return createHmac('sha256', getUploadHmacKey(secret))
    .update(`${TOKEN_DOMAIN}.${value}`, 'utf8')
    .digest()
}

export function getBuildCredentialsUploadSecret(c: Context): string {
  const secret = getEnv(c, BUILD_CREDENTIALS_UPLOAD_SECRET_ENV) || getEnv(c, 'API_SECRET')
  if (!secret)
    throw quickError(503, 'build_credentials_unavailable', 'Stored build credentials upload is not configured on this server', {}, undefined, { alert: false })
  return secret
}

export async function createBuildCredentialsUploadToken(secret: string, claims: Omit<BuildCredentialsUploadClaims, 'nonce'>): Promise<string> {
  const payload = Buffer.from(JSON.stringify({ ...claims, nonce: randomBytes(12).toString('base64url') }), 'utf8').toString('base64url')
  return `${payload}.${hmac(secret, payload).toString('base64url')}`
}

export type BuildCredentialsUploadTokenVerification =
  | { ok: true, claims: BuildCredentialsUploadClaims }
  | { ok: false, reason: 'invalid' | 'expired' }

export async function verifyBuildCredentialsUploadToken(secret: string, token: string, nowSeconds = Math.floor(Date.now() / 1000)): Promise<BuildCredentialsUploadTokenVerification> {
  if (token.length > 2048)
    return { ok: false, reason: 'invalid' }
  const parts = token.split('.')
  if (parts.length !== 2 || !parts[0] || !parts[1])
    return { ok: false, reason: 'invalid' }
  const [payload, signature] = parts as [string, string]
  let provided: Uint8Array
  try {
    provided = fromBase64Url(signature)
  }
  catch {
    return { ok: false, reason: 'invalid' }
  }
  const expected = hmac(secret, payload)
  if (provided.byteLength !== expected.byteLength || !timingSafeEqual(provided, expected))
    return { ok: false, reason: 'invalid' }

  let claims: BuildCredentialsUploadClaims
  try {
    claims = JSON.parse(decoder.decode(fromBase64Url(payload))) as BuildCredentialsUploadClaims
  }
  catch {
    return { ok: false, reason: 'invalid' }
  }
  if (
    typeof claims?.app_id !== 'string'
    || (claims.platform !== 'ios' && claims.platform !== 'android')
    || (claims.mode !== 'replace' && claims.mode !== 'merge')
    || typeof claims.user_id !== 'string'
    || !Number.isSafeInteger(claims.apikey_id)
    || !Number.isSafeInteger(claims.exp)
    || typeof claims.nonce !== 'string'
    || !/^[\w-]{16,64}$/.test(claims.nonce)
  ) {
    return { ok: false, reason: 'invalid' }
  }
  if (claims.exp < nowSeconds)
    return { ok: false, reason: 'expired' }
  return { ok: true, claims }
}
