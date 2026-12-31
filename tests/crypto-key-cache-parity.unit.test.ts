import { Buffer } from 'node:buffer'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  buildCredentialsKeyVersion,
  createBuildCredentialsUploadToken,
  fromBase64Url,
  openBuildCredentials,
  sealBuildCredentials,
  toBase64Url,
  verifyBuildCredentialsUploadToken,
} from '../backend/functions/_backend/utils/build_credentials_crypto.ts'
import {
  BundleUploadTokenError,
  signBundleUploadToken,
  verifyBundleUploadToken,
} from '../backend/functions/_backend/utils/bundle_upload_token.ts'
import {
  createImageToken,
  verifyImageToken,
} from '../backend/functions/_backend/utils/image_storage.ts'
import {
  createSignedLinkToken,
  verifySignedLinkToken,
} from '../backend/functions/_backend/utils/signed_link.ts'
import {
  generateStandardWebhookSignature,
  generateWebhookSignature,
} from '../backend/functions/_backend/utils/webhook.ts'

const encoder = new TextEncoder()
const decoder = new TextDecoder()

function refToBase64Url(bytes: ArrayBuffer | Uint8Array): string {
  const arr = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes)
  return btoa(String.fromCodePoint(...arr)).replaceAll('+', '-').replaceAll('/', '_').replaceAll('=', '')
}

function refFromBase64Url(value: string): Uint8Array<ArrayBuffer> {
  const padded = value.replaceAll('-', '+').replaceAll('_', '/') + '='.repeat((4 - (value.length % 4)) % 4)
  const binary = atob(padded)
  const bytes = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i++)
    bytes[i] = binary.codePointAt(i) ?? 0
  return bytes
}

function refToHex(buffer: ArrayBuffer): string {
  return Array.from(new Uint8Array(buffer), b => b.toString(16).padStart(2, '0')).join('')
}

async function refWebCryptoHmac(rawKey: Uint8Array<ArrayBuffer>, data: string): Promise<ArrayBuffer> {
  const key = await crypto.subtle.importKey('raw', rawKey, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'])
  return crypto.subtle.sign('HMAC', key, encoder.encode(data))
}

function refDecodeWebhookSecret(secret: string): Uint8Array<ArrayBuffer> {
  if (!secret.startsWith('whsec_'))
    return new Uint8Array(encoder.encode(secret))
  try {
    const decoded = atob(secret.slice('whsec_'.length))
    const bytes = new Uint8Array(decoded.length)
    for (let i = 0; i < decoded.length; i++)
      bytes[i] = decoded.codePointAt(i) ?? 0
    if (bytes.length >= 24 && bytes.length <= 64)
      return bytes
  }
  catch {
    // Fall through to raw UTF-8
  }
  return new Uint8Array(encoder.encode(secret))
}

async function refDeriveBuildCredentialsAesKey(secret: string): Promise<CryptoKey> {
  const ikm = await crypto.subtle.importKey('raw', encoder.encode(secret), 'HKDF', false, ['deriveKey'])
  return crypto.subtle.deriveKey(
    { name: 'HKDF', hash: 'SHA-256', salt: encoder.encode('capgo-build-credentials'), info: encoder.encode('aes-256-gcm:v1') },
    ikm,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt'],
  )
}

describe('sync node:crypto + bounded key cache byte-for-byte parity with WebCrypto', () => {
  afterEach(() => {
    vi.unstubAllEnvs()
    vi.useRealTimers()
  })

  it('rejects empty raw HMAC keys like WebCrypto', async () => {
    const error = { name: 'DataError' }
    await expect(refWebCryptoHmac(new Uint8Array(0), 'payload')).rejects.toMatchObject(error)
    await expect(generateWebhookSignature('', '1', 'payload')).rejects.toMatchObject(error)
    await expect(generateStandardWebhookSignature('', 'id', '1', 'payload')).rejects.toMatchObject(error)
    await expect(createSignedLinkToken('', 'build_install', {}, 1)).rejects.toMatchObject(error)
    await expect(createBuildCredentialsUploadToken('', {
      app_id: 'com.example.test', platform: 'ios', mode: 'replace', user_id: 'u-1', apikey_id: 7, exp: 1,
    })).rejects.toMatchObject(error)
  })

  describe('webhook HMAC signatures', () => {
    const payload = JSON.stringify({ event: 'app_versions.INSERT', unicode: 'héllo 🚀', n: 42 })
    const timestamp = '1750000000'
    const messageId = 'evt_01234567-89ab-4cde-8f01-23456789abcd'

    const secrets = [
      // Valid 24-byte, 32-byte, and 64-byte Standard Webhooks keys
      `whsec_${Buffer.alloc(24, 0x24).toString('base64')}`,
      `whsec_${Buffer.alloc(32, 0x32).toString('base64')}`,
      `whsec_${Buffer.alloc(64, 0x64).toString('base64')}`,
      // Valid base64 with ASCII whitespace (atob ignores HTML whitespace)
      `whsec_ ${Buffer.alloc(32, 0x5A).toString('base64').slice(0, 16)}\n${Buffer.alloc(32, 0x5A).toString('base64').slice(16)} `,
      // Too short (< 24 bytes) -> must fall back to raw UTF-8 secret
      `whsec_${Buffer.alloc(23, 0x23).toString('base64')}`,
      // Too long (> 64 bytes) -> must fall back to raw UTF-8 secret
      `whsec_${Buffer.alloc(65, 0x65).toString('base64')}`,
      // Malformed base64 (non-base64 chars that Buffer.from(..., 'base64') would silently strip) -> must fall back to raw UTF-8
      'whsec_not_valid_base64_but_long_enough_to_be_32_bytes_12345!',
      'whsec_test_secret_key_12345',
      // Plain non-whsec secret & UTF-8 multibyte secret
      'plain-legacy-secret-0123456789',
      'unicode-secret-clé-🔑-0123456789',
    ]

    it.each(secrets)('matches WebCrypto byte-for-byte for legacy and standard signatures (%s)', async (secret) => {
      const legacyActual = await generateWebhookSignature(secret, timestamp, payload)
      const legacyRef = `v1=${timestamp}.${refToHex(await refWebCryptoHmac(new Uint8Array(encoder.encode(secret)), `${timestamp}.${payload}`))}`
      expect(legacyActual).toBe(legacyRef)

      const stdActual = await generateStandardWebhookSignature(secret, messageId, timestamp, payload)
      const stdSigBytes = await refWebCryptoHmac(refDecodeWebhookSecret(secret), `${messageId}.${timestamp}.${payload}`)
      const stdRef = `v1,${btoa(String.fromCodePoint(...new Uint8Array(stdSigBytes)))}`
      expect(stdActual).toBe(stdRef)
    })

    it('remains exact across bounded cache eviction (> 16 distinct secrets)', async () => {
      for (let i = 0; i < 24; i++) {
        const secret = `whsec_${Buffer.alloc(32, i + 1).toString('base64')}`
        const actual = await generateStandardWebhookSignature(secret, messageId, timestamp, payload)
        const stdSigBytes = await refWebCryptoHmac(refDecodeWebhookSecret(secret), `${messageId}.${timestamp}.${payload}`)
        expect(actual).toBe(`v1,${btoa(String.fromCodePoint(...new Uint8Array(stdSigBytes)))}`)
      }
    })
  })

  describe('image_storage tokens', () => {
    const userId = '11111111-1111-4111-8111-111111111111'

    it('matches WebCrypto SHA-256 derived key + HMAC-SHA256 base64url byte-for-byte', async () => {
      vi.useFakeTimers({ toFake: ['Date'] })
      vi.setSystemTime(new Date('2026-11-01T12:00:00.000Z'))
      const secret = 's3-image-token-secret-0123456789abcdef'
      vi.stubEnv('S3_SECRET_ACCESS_KEY', secret)
      const ctx = { env: { S3_SECRET_ACCESS_KEY: secret } } as never

      const issued = await createImageToken(ctx, userId, 3600)
      expect(issued).not.toBeNull()

      const material = new Uint8Array(await crypto.subtle.digest('SHA-256', encoder.encode(`capgo-image-token:v1:${secret}`)))
      const refSig = refToBase64Url(await refWebCryptoHmac(material, `v1\n${issued!.expiresAt}\n${userId}`))
      expect(issued!.token).toBe(`${userId}.${issued!.expiresAt}.${refSig}`)
      expect(await verifyImageToken(ctx, issued!.token)).toBe(userId)
      const padded = refSig.replaceAll('-', '+').replaceAll('_', '/') + '='
      expect(await verifyImageToken(ctx, `${userId}.${issued!.expiresAt}. ${padded}`)).toBe(userId)

      // Rejects wrong-length signatures without throwing RangeError from timingSafeEqual
      expect(await verifyImageToken(ctx, `${userId}.${issued!.expiresAt}.AAAA`)).toBeNull()
      // Rejects illegal base64url characters even if Buffer.from would ignore them
      expect(await verifyImageToken(ctx, `${userId}.${issued!.expiresAt}.${refSig}!`)).toBeNull()
    })

    it('handles > 16 distinct S3 secrets without cross-key contamination', async () => {
      const tokens: Array<{ secret: string, token: string }> = []
      for (let i = 0; i < 20; i++) {
        const secret = `image-secret-rotation-${i}-0123456789`
        vi.stubEnv('S3_SECRET_ACCESS_KEY', secret)
        const ctx = { env: { S3_SECRET_ACCESS_KEY: secret } } as never
        const issued = (await createImageToken(ctx, userId, 3600))!
        tokens.push({ secret, token: issued.token })
      }
      // Verify the earliest (evicted) secret still verifies accurately on re-derivation
      vi.stubEnv('S3_SECRET_ACCESS_KEY', tokens[0]!.secret)
      expect(await verifyImageToken({ env: { S3_SECRET_ACCESS_KEY: tokens[0]!.secret } } as never, tokens[0]!.token)).toBe(userId)
      expect(await verifyImageToken({ env: { S3_SECRET_ACCESS_KEY: tokens[0]!.secret } } as never, tokens[19]!.token)).toBeNull()
    })
  })

  describe('bundle_upload_token', () => {
    const secret = 'bundle-upload-secret-0123456789abcdef'
    const now = 1_800_000_000

    it('matches WebCrypto HMAC-SHA256 wire format byte-for-byte and handles invalid UTF-8 safely with hoisted decoder', async () => {
      const payload = { version_id: 99, app_id: 'com.capgo.demo', label: 'v1-émoji-🚀' }
      const { token, expiresAt } = await signBundleUploadToken(secret, payload, now, 3600)

      const refBody = refToBase64Url(encoder.encode(JSON.stringify({ ...payload, iat: now, exp: expiresAt })))
      const refSigned = `bu1.${refBody}`
      const refKey = new Uint8Array(encoder.encode(`capgo-bundle-upload:v1\n${secret}`))
      const refSig = refToBase64Url(await refWebCryptoHmac(refKey, refSigned))
      expect(token).toBe(`${refSigned}.${refSig}`)

      const verified = await verifyBundleUploadToken<typeof payload>(secret, token, now + 10)
      expect(verified).toEqual({ ...payload, iat: now, exp: expiresAt })

      // Valid signature over invalid UTF-8 bytes must throw malformed (fatal TextDecoder)
      const invalidUtf8Body = Buffer.from([0xFF, 0xFE, 0xFD]).toString('base64url')
      const badSigned = `bu1.${invalidUtf8Body}`
      const badSig = refToBase64Url(await refWebCryptoHmac(refKey, badSigned))
      await expect(verifyBundleUploadToken(secret, `${badSigned}.${badSig}`, now)).rejects.toMatchObject({ reason: 'malformed' })

      // Hoisted fatal TextDecoder must remain clean for subsequent valid tokens
      expect(await verifyBundleUploadToken(secret, token, now + 10)).toEqual({ ...payload, iat: now, exp: expiresAt })

      // Wrong signature length and malformed base64url length % 4 === 1
      await expect(verifyBundleUploadToken(secret, `${refSigned}.AAAA`, now)).rejects.toMatchObject({ reason: 'signature' })
      await expect(verifyBundleUploadToken(secret, `${refSigned}.A`, now)).rejects.toBeInstanceOf(BundleUploadTokenError)
    })

    it('evicts cleanly beyond 16 cached secrets', async () => {
      const first = await signBundleUploadToken('secret-0', { version_id: 1 }, now)
      for (let i = 1; i < 20; i++)
        await signBundleUploadToken(`secret-${i}`, { version_id: i }, now)
      await expect(verifyBundleUploadToken('secret-0', first.token, now)).resolves.toMatchObject({ version_id: 1 })
    })
  })

  describe('signed_link', () => {
    const secret = 'signed-link-secret-0123456789abcdef'
    const exp = 1_800_000_600

    it.each(['build_install', 'ios_device_registration'] as const)('matches WebCrypto byte-for-byte for purpose %s', async (purpose) => {
      const claims = { app_id: 'com.capgo.test', job_id: 'job_42', note: 'café' }
      const token = await createSignedLinkToken(secret, purpose, claims, exp)

      const refPayload = refToBase64Url(encoder.encode(JSON.stringify({ ...claims, purpose, exp })))
      const refSig = refToBase64Url(await refWebCryptoHmac(new Uint8Array(encoder.encode(secret)), `capgo-signed-link:v1:${purpose}.${refPayload}`))
      expect(token).toBe(`${refPayload}.${refSig}`)

      expect(await verifySignedLinkToken(secret, purpose, token, exp - 10)).toEqual({
        ok: true,
        claims: { ...claims, purpose, exp },
      })
      // Short signature returns invalid without throwing RangeError
      expect(await verifySignedLinkToken(secret, purpose, `${refPayload}.AAAA`, exp - 10)).toEqual({ ok: false, reason: 'invalid' })
    })

    it('evicts cleanly beyond 16 cached secrets', async () => {
      const first = await createSignedLinkToken('link-secret-0', 'build_install', { app_id: 'a' }, exp)
      for (let i = 1; i < 20; i++)
        await createSignedLinkToken(`link-secret-${i}`, 'build_install', { app_id: `a${i}` }, exp)
      expect(await verifySignedLinkToken('link-secret-0', 'build_install', first, exp - 1)).toMatchObject({ ok: true })
    })
  })

  describe('build_credentials_crypto', () => {
    const secret = 'build-credentials-secret-0123456789abcdef'
    const previousSecret = 'previous-credentials-secret-0123456789abcdef'

    it('matches WebCrypto kid, AES-256-GCM wire format (bidirectional), AAD, and upload token HMAC byte-for-byte', async () => {
      // 1. kid parity
      const refKidDigest = await crypto.subtle.digest('SHA-256', encoder.encode(`capgo-build-credentials-kid:v1:${secret}`))
      const refKid = `k_${refToHex(refKidDigest).slice(0, 16)}`
      expect(await buildCredentialsKeyVersion(secret)).toBe(refKid)

      // 2. Bidirectional AES-256-GCM wire parity across all SealScope values
      for (const platform of ['ios', 'android', 'code_sync'] as const) {
        const appId = 'com.capgo.parity'
        const creds = { P12_PASSWORD: 's€crét-🔑', KEY_ID: 'ABC123' }
        const aad = encoder.encode(`capgo-build-credentials:v1\n${appId}\n${platform}`)

        // Seal with sync node:crypto -> open with WebCrypto reference
        const sealed = await sealBuildCredentials({ secret, appId, platform, credentials: creds })
        expect(sealed.keyVersion).toBe(refKid)
        const [ver, ivB64, ctB64] = sealed.ciphertext.split(':')
        expect(ver).toBe('v1')
        const refAesKey = await refDeriveBuildCredentialsAesKey(secret)
        const refPlain = await crypto.subtle.decrypt(
          { name: 'AES-GCM', iv: refFromBase64Url(ivB64!), additionalData: aad },
          refAesKey,
          refFromBase64Url(ctB64!),
        )
        expect(JSON.parse(decoder.decode(refPlain))).toEqual(creds)

        // Seal with WebCrypto reference -> open with sync node:crypto
        const refIv = crypto.getRandomValues(new Uint8Array(12))
        const refEncrypted = await crypto.subtle.encrypt(
          { name: 'AES-GCM', iv: refIv, additionalData: aad },
          refAesKey,
          encoder.encode(JSON.stringify(creds)),
        )
        const refEnvelope = `v1:${refToBase64Url(refIv)}:${refToBase64Url(refEncrypted)}`
        const opened = await openBuildCredentials({
          keyring: { current: secret },
          appId,
          platform,
          ciphertext: refEnvelope,
          keyVersion: refKid,
        })
        expect(opened).toEqual({ credentials: creds, needsReseal: false })
      }

      // 3. Key rotation (current + previous) + error messages preserved
      const prevSealed = await sealBuildCredentials({ secret: previousSecret, appId: 'com.capgo.rot', platform: 'android', credentials: { ALIAS: 'capgo' } })
      const rotated = await openBuildCredentials({
        keyring: { current: secret, previous: previousSecret },
        appId: 'com.capgo.rot',
        platform: 'android',
        ...prevSealed,
      })
      expect(rotated).toEqual({ credentials: { ALIAS: 'capgo' }, needsReseal: true })
      await expect(openBuildCredentials({
        keyring: { current: secret },
        appId: 'com.capgo.rot',
        platform: 'android',
        ...prevSealed,
      })).rejects.toThrow('build credentials sealed with an unknown key version')

      // Truncated ciphertext (< 16-byte GCM tag) and unauthenticated ciphertext fail cleanly
      await expect(openBuildCredentials({
        keyring: { current: secret },
        appId: 'com.capgo.rot',
        platform: 'android',
        ciphertext: `v1:${toBase64Url(new Uint8Array(12))}:${toBase64Url(new Uint8Array(8))}`,
        keyVersion: refKid,
      })).rejects.toThrow('invalid build credentials envelope')
      await expect(openBuildCredentials({
        keyring: { current: secret },
        appId: 'com.capgo.rot',
        platform: 'android',
        ciphertext: `v1:${toBase64Url(new Uint8Array(12))}:${toBase64Url(new Uint8Array(32))}:extra`,
        keyVersion: refKid,
      })).rejects.toThrow()

      // 4. Upload capability token parity with WebCrypto
      const exp = 1_800_000_600
      const claims = { app_id: 'com.capgo.parity', platform: 'ios' as const, mode: 'replace' as const, user_id: 'u-1', apikey_id: 7, exp }
      const token = await createBuildCredentialsUploadToken(secret, claims)
      const [payloadPart, sigPart] = token.split('.')
      const refUploadSig = refToBase64Url(await refWebCryptoHmac(new Uint8Array(encoder.encode(secret)), `capgo-build-credentials-upload:v1.${payloadPart}`))
      expect(sigPart).toBe(refUploadSig)
      expect(await verifyBuildCredentialsUploadToken(secret, token, exp - 5)).toMatchObject({ ok: true, claims })
      expect(await verifyBuildCredentialsUploadToken(secret, `${payloadPart}.AAAA`, exp - 5)).toEqual({ ok: false, reason: 'invalid' })

      // 5. Base64url helpers preserve exact byte round-trip & reject invalid inputs
      const bytes = new Uint8Array([0, 1, 2, 253, 254, 255])
      expect(fromBase64Url(toBase64Url(bytes))).toEqual(bytes)
      expect(() => fromBase64Url('A')).toThrow('invalid base64url')
      expect(() => fromBase64Url('ab+cd')).toThrow('invalid base64url')
    })

    it('evicts cleanly beyond 16 cached encryption secrets', async () => {
      const s0 = 'rotation-secret-00-0123456789abcdef'
      const sealed0 = await sealBuildCredentials({ secret: s0, appId: 'com.capgo.evict', platform: 'ios', credentials: { K: 'v0' } })
      for (let i = 1; i < 20; i++)
        await sealBuildCredentials({ secret: `rotation-secret-${String(i).padStart(2, '0')}-0123456789abcdef`, appId: 'com.capgo.evict', platform: 'ios', credentials: { K: `v${i}` } })
      const opened = await openBuildCredentials({ keyring: { current: s0 }, appId: 'com.capgo.evict', platform: 'ios', ...sealed0 })
      expect(opened).toEqual({ credentials: { K: 'v0' }, needsReseal: false })
    })
  })
})
