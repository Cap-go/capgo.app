import type { Context } from 'hono'
import { Buffer } from 'node:buffer'
import { createHmac, timingSafeEqual } from 'node:crypto'
import { getEnv } from './utils.ts'

export const MANIFEST_UPLOAD_CAPABILITY_HEADER = 'X-Capgo-Upload-Token'
export const MANIFEST_UPLOAD_CAPABILITY_SECRET_ENV = 'MANIFEST_UPLOAD_CAPABILITY_SECRET'
export const MANIFEST_UPLOAD_CAPABILITY_KEY_ID_ENV = 'MANIFEST_UPLOAD_CAPABILITY_KEY_ID'
export const MANIFEST_UPLOAD_CAPABILITY_PREVIOUS_SECRETS_ENV = 'MANIFEST_UPLOAD_CAPABILITY_PREVIOUS_SECRETS'
export const MANIFEST_UPLOAD_CAPABILITY_MAX_LIFETIME_SECONDS = 10 * 60
export const MANIFEST_UPLOAD_CAPABILITY_CLOCK_SKEW_SECONDS = 60

const CAPABILITY_VERSION = 'v1'
const CAPABILITY_SCOPE = 'tus-write'
const MIN_SECRET_BYTES = 32
const keyIdPattern = /^[A-Za-z0-9_-]{1,64}$/
const signaturePattern = /^[A-Za-z0-9_-]{43}$/
const positiveIntegerPattern = /^[1-9]\d*$/

export interface ManifestUploadCapabilityClaims {
  expiresAt: number
  keyId: string
  manifestUploadAutoEnabled: boolean
  versionId: number
}

export interface ManifestUploadCapabilitySigningInput extends ManifestUploadCapabilityClaims {
  secret: string
}

export interface ManifestUploadCapabilityInput extends ManifestUploadCapabilitySigningInput {
  path: string
}

export interface ManifestUploadCapabilityToken {
  token: string
  tokenPrefix: string
  uploadToken: string
}

export interface ManifestUploadCapabilitySigner {
  tokenPrefix: string
  create: (path: string) => Promise<ManifestUploadCapabilityToken>
  signUploadToken: (path: string) => string
}

export type ManifestUploadCapabilityVerification =
  | { ok: true, claims: ManifestUploadCapabilityClaims }
  | { ok: false, reason: 'expired', claims: ManifestUploadCapabilityClaims }
  | { ok: false, reason: 'invalid' | 'unavailable' }

function isValidSecret(secret: string): boolean {
  return Buffer.byteLength(secret, 'utf8') >= MIN_SECRET_BYTES
}

function isPositiveSafeInteger(value: number): boolean {
  return Number.isSafeInteger(value) && value > 0
}

function buildPayloadPrefix(claims: ManifestUploadCapabilityClaims): string {
  return `capgo-manifest-upload:v1\n${claims.keyId}\n${claims.expiresAt}\n${claims.versionId}\n${claims.manifestUploadAutoEnabled ? '1' : '0'}\n${CAPABILITY_SCOPE}\n`
}

function parseCanonicalPositiveInteger(rawValue: string): number | null {
  if (!positiveIntegerPattern.test(rawValue))
    return null

  const value = Number(rawValue)
  return isPositiveSafeInteger(value) && value.toString() === rawValue ? value : null
}

function parseToken(token: string): { claims: ManifestUploadCapabilityClaims, signature: string } | null {
  if (token.length > 512)
    return null

  const [version, keyId, rawExpiresAt, rawVersionId, rawAutoEnabled, rawSignature, extra] = token.split('.')
  const expiresAt = parseCanonicalPositiveInteger(rawExpiresAt ?? '')
  const versionId = parseCanonicalPositiveInteger(rawVersionId ?? '')

  if (
    version !== CAPABILITY_VERSION
    || !keyId
    || !keyIdPattern.test(keyId)
    || expiresAt == null
    || versionId == null
    || (rawAutoEnabled !== '0' && rawAutoEnabled !== '1')
    || !rawSignature
    || !signaturePattern.test(rawSignature)
    || extra != null
  ) {
    return null
  }

  return {
    claims: {
      expiresAt,
      keyId,
      manifestUploadAutoEnabled: rawAutoEnabled === '1',
      versionId,
    },
    signature: rawSignature,
  }
}

function validateSigningInput(input: ManifestUploadCapabilitySigningInput, issuedAtUnixSeconds: number): void {
  if (
    !keyIdPattern.test(input.keyId)
    || !isValidSecret(input.secret)
    || !isPositiveSafeInteger(input.expiresAt)
    || !isPositiveSafeInteger(input.versionId)
    || !Number.isSafeInteger(issuedAtUnixSeconds)
    || issuedAtUnixSeconds < 0
    || input.expiresAt <= issuedAtUnixSeconds
    || input.expiresAt - issuedAtUnixSeconds > MANIFEST_UPLOAD_CAPABILITY_MAX_LIFETIME_SECONDS
  ) {
    throw new Error('Cannot sign invalid manifest upload capability')
  }
}

export function getManifestUploadCapabilitySigningKey(c: Context): { keyId: string, secret: string } | null {
  const keyId = getEnv(c, MANIFEST_UPLOAD_CAPABILITY_KEY_ID_ENV).trim()
  const secret = getEnv(c, MANIFEST_UPLOAD_CAPABILITY_SECRET_ENV)
  if (!keyIdPattern.test(keyId) || !isValidSecret(secret))
    return null
  return { keyId, secret }
}

function getPreviousSecrets(c: Context): Record<string, string> {
  const rawValue = getEnv(c, MANIFEST_UPLOAD_CAPABILITY_PREVIOUS_SECRETS_ENV).trim()
  if (!rawValue)
    return {}

  try {
    const parsedValue = JSON.parse(rawValue) as unknown
    if (!parsedValue || typeof parsedValue !== 'object' || Array.isArray(parsedValue))
      return {}

    return Object.fromEntries(Object.entries(parsedValue).filter(([keyId, secret]) =>
      keyIdPattern.test(keyId) && typeof secret === 'string' && isValidSecret(secret),
    ))
  }
  catch {
    return {}
  }
}

export function getManifestUploadCapabilityVerificationSecret(c: Context, keyId: string): string | null {
  const currentKey = getManifestUploadCapabilitySigningKey(c)
  if (currentKey?.keyId === keyId)
    return currentKey.secret

  const previousSecrets = getPreviousSecrets(c)
  return Object.hasOwn(previousSecrets, keyId) ? previousSecrets[keyId] ?? null : null
}

function getManifestUploadCapabilityVerificationKey(c: Context, keyId: string): { configured: boolean, secret: string | null } {
  const currentKey = getManifestUploadCapabilitySigningKey(c)
  const previousSecrets = getPreviousSecrets(c)
  const previousSecret = Object.hasOwn(previousSecrets, keyId) ? previousSecrets[keyId] ?? null : null
  return {
    configured: currentKey != null || Object.keys(previousSecrets).length > 0,
    secret: currentKey?.keyId === keyId ? currentKey.secret : previousSecret,
  }
}

/**
 * Prepare a signer once and reuse its encoded secret and payload prefix for every path in a manifest.
 */
export async function createManifestUploadCapabilitySigner(
  input: ManifestUploadCapabilitySigningInput,
  issuedAtUnixSeconds = Math.floor(Date.now() / 1000),
): Promise<ManifestUploadCapabilitySigner> {
  validateSigningInput(input, issuedAtUnixSeconds)

  const claims: ManifestUploadCapabilityClaims = {
    expiresAt: input.expiresAt,
    keyId: input.keyId,
    manifestUploadAutoEnabled: input.manifestUploadAutoEnabled,
    versionId: input.versionId,
  }
  const tokenPrefix = `${CAPABILITY_VERSION}.${claims.keyId}.${claims.expiresAt}.${claims.versionId}.${claims.manifestUploadAutoEnabled ? '1' : '0'}.`
  const secretBuf = Buffer.from(input.secret, 'utf8')
  const payloadPrefix = buildPayloadPrefix(claims)
  const signUploadToken = (path: string): string => {
    if (!path)
      throw new Error('Cannot sign invalid manifest upload capability')

    return createHmac('sha256', secretBuf)
      .update(`${payloadPrefix}${path}`, 'utf8')
      .digest('base64url')
  }

  return {
    tokenPrefix,
    signUploadToken,
    create: async (path) => {
      const uploadToken = signUploadToken(path)
      return {
        token: `${tokenPrefix}${uploadToken}`,
        tokenPrefix,
        uploadToken,
      }
    },
  }
}

export async function createManifestUploadCapability(
  input: ManifestUploadCapabilityInput,
  issuedAtUnixSeconds = Math.floor(Date.now() / 1000),
): Promise<ManifestUploadCapabilityToken> {
  const signer = await createManifestUploadCapabilitySigner(input, issuedAtUnixSeconds)
  return await signer.create(input.path)
}

export async function verifyManifestUploadCapability(
  c: Context,
  token: string,
  path: string,
  nowUnixSeconds = Math.floor(Date.now() / 1000),
): Promise<ManifestUploadCapabilityVerification> {
  const parsedToken = parseToken(token)
  if (!parsedToken || !path || !Number.isSafeInteger(nowUnixSeconds) || nowUnixSeconds < 0)
    return { ok: false, reason: 'invalid' }

  const verificationKey = getManifestUploadCapabilityVerificationKey(c, parsedToken.claims.keyId)
  if (!verificationKey.secret)
    return { ok: false, reason: verificationKey.configured ? 'invalid' : 'unavailable' }

  const expectedSignature = createHmac('sha256', Buffer.from(verificationKey.secret, 'utf8'))
    .update(`${buildPayloadPrefix(parsedToken.claims)}${path}`, 'utf8')
    .digest('base64url')
  const providedBuf = Buffer.from(parsedToken.signature, 'utf8')
  const expectedBuf = Buffer.from(expectedSignature, 'utf8')
  if (providedBuf.byteLength !== expectedBuf.byteLength || !timingSafeEqual(providedBuf, expectedBuf))
    return { ok: false, reason: 'invalid' }

  // Issuance enforces the ten-minute lifetime. This grace only prevents small
  // clock differences between the service issuing and verifying the token.
  if (
    parsedToken.claims.expiresAt - nowUnixSeconds
    > MANIFEST_UPLOAD_CAPABILITY_MAX_LIFETIME_SECONDS + MANIFEST_UPLOAD_CAPABILITY_CLOCK_SKEW_SECONDS
  ) {
    return { ok: false, reason: 'invalid' }
  }

  if (parsedToken.claims.expiresAt <= nowUnixSeconds)
    return { ok: false, reason: 'expired', claims: parsedToken.claims }

  return { ok: true, claims: parsedToken.claims }
}
