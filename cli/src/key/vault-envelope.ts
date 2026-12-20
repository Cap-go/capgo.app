/**
 * OTA private-key vault envelope (customer-side encryption).
 *
 * The Capgo OTA private key (`.capgo_key_v2`, RSA PKCS#1 or PKCS#8 PEM) is encrypted on the
 * customer's machine before it is sent to Capgo. The encryption key is derived from a vault
 * secret that only the customer holds (generated `capgo-vault-...` secret or a long passphrase),
 * so Capgo stores ciphertext it cannot open. Any client holding the vault secret and an API
 * key that can read the envelope (CLI, local MCP, CI, the console) decrypts it locally.
 *
 * - KDF: PBKDF2-HMAC-SHA256, random 16-byte salt, >= 600,000 iterations.
 * - Cipher: AES-256-GCM, random 96-bit IV.
 * - AAD binds the format version, app ID, public-key fingerprint and KDF/IV parameters, so an
 *   envelope copied to another app, or edited server-side, fails to open.
 * - After decryption the public key is re-derived from the private key and must match the
 *   stored fingerprint.
 *
 * Pure WebCrypto: runs in Node >= 20, Deno and browsers. Also imported by the console.
 */

export const OTA_KEY_VAULT_FORMAT = 'capgo-ota-key-vault'
export const OTA_KEY_VAULT_VERSION = 1
export const OTA_KEY_VAULT_DEFAULT_ITERATIONS = 600_000
export const OTA_KEY_VAULT_MIN_ITERATIONS = 600_000
export const OTA_KEY_VAULT_MAX_ITERATIONS = 10_000_000
export const OTA_KEY_VAULT_SECRET_PREFIX = 'capgo-vault-'
export const OTA_KEY_VAULT_MIN_SECRET_LENGTH = 16
export const OTA_KEY_VAULT_SECRET_ENV = 'CAPGO_KEY_VAULT_SECRET'
/** Ciphertext cap: a 4096-bit RSA PEM is ~3.3 KB; leave room for 8192-bit keys. */
export const OTA_KEY_VAULT_MAX_CIPHERTEXT_BYTES = 16 * 1024

export interface OtaKeyVaultEnvelope {
  format: typeof OTA_KEY_VAULT_FORMAT
  version: typeof OTA_KEY_VAULT_VERSION
  kdf: { name: 'PBKDF2-SHA256', iterations: number, salt: string }
  cipher: { name: 'AES-256-GCM', iv: string }
  ciphertext: string
  public_key_sha256: string
}

export class OtaKeyVaultError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'OtaKeyVaultError'
  }
}

/** WebCrypto input bytes, without depending on the DOM lib (the CLI compiles without it). */
type CryptoBytes = Parameters<SubtleCrypto['digest']>[1]

const encoder = new TextEncoder()
const decoder = new TextDecoder()

function subtle(): SubtleCrypto {
  const s = globalThis.crypto?.subtle
  if (!s)
    throw new OtaKeyVaultError('WebCrypto is not available in this runtime')
  return s
}

export function bytesToBase64(bytes: Uint8Array): string {
  let binary = ''
  for (let i = 0; i < bytes.length; i += 8192)
    binary += String.fromCharCode(...bytes.subarray(i, i + 8192))
  return btoa(binary)
}

export function base64ToBytes(value: string): Uint8Array {
  let binary: string
  try {
    binary = atob(value)
  }
  catch {
    throw new OtaKeyVaultError('Invalid base64 value')
  }
  const bytes = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i++)
    bytes[i] = binary.charCodeAt(i)
  return bytes
}

function toHex(bytes: Uint8Array): string {
  return Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('')
}

function randomBytes(length: number): Uint8Array {
  const bytes = new Uint8Array(length)
  globalThis.crypto.getRandomValues(bytes)
  return bytes
}

/** A new 256-bit vault secret, e.g. `capgo-vault-3q2-...`. Show it once; Capgo never sees it. */
export function generateVaultSecret(): string {
  return `${OTA_KEY_VAULT_SECRET_PREFIX}${bytesToBase64(randomBytes(32)).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '')}`
}

export function assertVaultSecret(secret: string | undefined | null): string {
  const value = (secret ?? '').trim()
  if (value.length < OTA_KEY_VAULT_MIN_SECRET_LENGTH)
    throw new OtaKeyVaultError(`The vault secret must be at least ${OTA_KEY_VAULT_MIN_SECRET_LENGTH} characters`)
  if (value.length > 1024)
    throw new OtaKeyVaultError('The vault secret is too long')
  return value
}

// ---------------------------------------------------------------------------
// Minimal DER handling for RSA keys (PKCS#1 and PKCS#8 private keys, PKCS#1 public keys)
// ---------------------------------------------------------------------------

interface Tlv { tag: number, start: number, end: number }

function readTlv(bytes: Uint8Array, offset: number): Tlv {
  if (offset + 2 > bytes.length)
    throw new OtaKeyVaultError('Truncated key')
  const tag = bytes[offset]
  let length = bytes[offset + 1]
  let start = offset + 2
  if (length & 0x80) {
    const count = length & 0x7F
    if (count === 0 || count > 4 || start + count > bytes.length)
      throw new OtaKeyVaultError('Unsupported key encoding')
    length = 0
    for (let i = 0; i < count; i++)
      length = length * 256 + bytes[start + i]
    start += count
  }
  const end = start + length
  if (end > bytes.length)
    throw new OtaKeyVaultError('Truncated key')
  return { tag, start, end }
}

function encodeLength(length: number): Uint8Array {
  if (length < 0x80)
    return Uint8Array.of(length)
  const out: number[] = []
  let value = length
  while (value > 0) {
    out.unshift(value & 0xFF)
    value = Math.floor(value / 256)
  }
  return Uint8Array.of(0x80 | out.length, ...out)
}

function concat(...parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((sum, p) => sum + p.length, 0))
  let offset = 0
  for (const part of parts) {
    out.set(part, offset)
    offset += part.length
  }
  return out
}

function tlv(tag: number, content: Uint8Array): Uint8Array {
  return concat(Uint8Array.of(tag), encodeLength(content.length), content)
}

const RSA_ENCRYPTION_OID = Uint8Array.of(0x2A, 0x86, 0x48, 0x86, 0xF7, 0x0D, 0x01, 0x01, 0x01)

function sameBytes(a: Uint8Array, b: Uint8Array): boolean {
  return a.length === b.length && a.every((v, i) => v === b[i])
}

function pemBody(pem: string, labels: string[]): { label: string, der: Uint8Array } {
  const match = /-----BEGIN ([A-Z ]+)-----([\s\S]*?)-----END \1-----/.exec(pem)
  if (!match || !labels.includes(match[1]))
    throw new OtaKeyVaultError(`Expected a PEM ${labels.join(' or ')}`)
  return { label: match[1], der: base64ToBytes(match[2].replace(/\s+/g, '')) }
}

/** Returns the PKCS#1 RSAPrivateKey DER of a PKCS#1 or PKCS#8 RSA private key PEM. */
function rsaPrivateKeyDer(privateKeyPem: string): Uint8Array {
  const { label, der } = pemBody(privateKeyPem, ['RSA PRIVATE KEY', 'PRIVATE KEY'])
  if (label === 'RSA PRIVATE KEY')
    return der
  const info = readTlv(der, 0)
  if (info.tag !== 0x30)
    throw new OtaKeyVaultError('Invalid PKCS#8 private key')
  const version = readTlv(der, info.start)
  const algorithm = readTlv(der, version.end)
  const oid = readTlv(der, algorithm.start)
  if (oid.tag !== 0x06 || !sameBytes(der.subarray(oid.start, oid.end), RSA_ENCRYPTION_OID))
    throw new OtaKeyVaultError('The private key must be an RSA key')
  const key = readTlv(der, algorithm.end)
  if (key.tag !== 0x04)
    throw new OtaKeyVaultError('Invalid PKCS#8 private key')
  return der.subarray(key.start, key.end)
}

function derUnsigned(bytes: Uint8Array): bigint {
  if (bytes[0] & 0x80)
    throw new OtaKeyVaultError('Invalid RSA private key: negative integer')
  let value = 0n
  for (const byte of bytes)
    value = (value << 8n) | BigInt(byte)
  return value
}

/**
 * Checks that the private fields really form the key: n = p*q, e*d = 1 mod (p-1) and (q-1),
 * the CRT exponents and coefficient match. A key with zeroed or forged fields cannot sign.
 */
function assertRsaPrivateParameters(n: bigint, e: bigint, [d, p, q, dP, dQ, qInv]: [bigint, bigint, bigint, bigint, bigint, bigint]) {
  const fail = (): never => {
    throw new OtaKeyVaultError('Invalid RSA private key: inconsistent private parameters')
  }
  if (e < 3n || e % 2n === 0n || d <= 1n || p <= 1n || q <= 1n || p * q !== n)
    fail()
  if (dP !== d % (p - 1n) || dQ !== d % (q - 1n) || (e * dP) % (p - 1n) !== 1n || (e * dQ) % (q - 1n) !== 1n)
    fail()
  if ((qInv * q) % p !== 1n)
    fail()
}

/** PKCS#1 RSAPublicKey DER (SEQUENCE { modulus, publicExponent }) derived from a private key PEM. */
export function rsaPublicKeyDerFromPrivateKey(privateKeyPem: string): Uint8Array {
  const der = rsaPrivateKeyDer(privateKeyPem)
  const seq = readTlv(der, 0)
  if (seq.tag !== 0x30)
    throw new OtaKeyVaultError('Invalid RSA private key')
  const version = readTlv(der, seq.start)
  const modulus = readTlv(der, version.end)
  const exponent = readTlv(der, modulus.end)
  if (version.tag !== 0x02 || modulus.tag !== 0x02 || exponent.tag !== 0x02)
    throw new OtaKeyVaultError('Invalid RSA private key')
  // RSAPrivateKey has 9 INTEGERs (version, n, e, d, p, q, dP, dQ, qInv) and nothing else
  // for two-prime keys: a public-only structure cannot sign and must not be stored.
  let field: Tlv = exponent
  const privateFields: bigint[] = []
  for (let i = 0; i < 6; i++) {
    if (field.end >= seq.end)
      throw new OtaKeyVaultError('Invalid RSA private key: missing private fields')
    field = readTlv(der, field.end)
    if (field.tag !== 0x02 || field.end - field.start < 1)
      throw new OtaKeyVaultError('Invalid RSA private key: missing private fields')
    privateFields.push(derUnsigned(der.subarray(field.start, field.end)))
  }
  if (field.end !== seq.end || der[version.start] !== 0)
    throw new OtaKeyVaultError('Invalid RSA private key: only two-prime PKCS#1 keys are supported')
  assertRsaPrivateParameters(
    derUnsigned(der.subarray(modulus.start, modulus.end)),
    derUnsigned(der.subarray(exponent.start, exponent.end)),
    privateFields as [bigint, bigint, bigint, bigint, bigint, bigint],
  )
  if (modulus.end - modulus.start < 256)
    throw new OtaKeyVaultError('The RSA key must be at least 2048 bits')
  return tlv(0x30, concat(der.subarray(version.end, modulus.end), der.subarray(modulus.end, exponent.end)))
}

function derToPem(der: Uint8Array, label: string): string {
  const lines = bytesToBase64(der).match(/.{1,64}/g) ?? []
  return `-----BEGIN ${label}-----\n${lines.join('\n')}\n-----END ${label}-----\n`
}

export function rsaPublicKeyPemFromPrivateKey(privateKeyPem: string): string {
  return derToPem(rsaPublicKeyDerFromPrivateKey(privateKeyPem), 'RSA PUBLIC KEY')
}

async function sha256Hex(bytes: Uint8Array): Promise<string> {
  return toHex(new Uint8Array(await subtle().digest('SHA-256', bytes as CryptoBytes)))
}

/** SHA-256 (hex) of the PKCS#1 DER of an `RSA PUBLIC KEY` PEM, the format in capacitor.config. */
export async function rsaPublicKeyFingerprint(publicKeyPem: string): Promise<string> {
  return sha256Hex(pemBody(publicKeyPem, ['RSA PUBLIC KEY']).der)
}

export async function rsaPrivateKeyFingerprint(privateKeyPem: string): Promise<string> {
  return sha256Hex(rsaPublicKeyDerFromPrivateKey(privateKeyPem))
}

// ---------------------------------------------------------------------------
// Envelope
// ---------------------------------------------------------------------------

function additionalData(appId: string, envelope: Pick<OtaKeyVaultEnvelope, 'kdf' | 'cipher' | 'public_key_sha256'>): Uint8Array {
  return encoder.encode([
    OTA_KEY_VAULT_FORMAT,
    `v${OTA_KEY_VAULT_VERSION}`,
    appId,
    envelope.public_key_sha256,
    envelope.kdf.name,
    String(envelope.kdf.iterations),
    envelope.kdf.salt,
    envelope.cipher.name,
    envelope.cipher.iv,
  ].join('\n'))
}

async function deriveKey(secret: string, salt: Uint8Array, iterations: number): Promise<CryptoKey> {
  const material = await subtle().importKey('raw', encoder.encode(secret) as CryptoBytes, 'PBKDF2', false, ['deriveKey'])
  return subtle().deriveKey(
    { name: 'PBKDF2', hash: 'SHA-256', salt: salt as CryptoBytes, iterations },
    material,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt'],
  )
}

/** Structural validation shared by every client (the backend has an equivalent check). */
export function parseOtaKeyVaultEnvelope(value: unknown): OtaKeyVaultEnvelope {
  const v = value as Partial<OtaKeyVaultEnvelope> | null
  const fail = (message: string): never => {
    throw new OtaKeyVaultError(`Invalid key vault envelope: ${message}`)
  }
  if (!v || typeof v !== 'object' || Array.isArray(v))
    fail('not an object')
  if (v!.format !== OTA_KEY_VAULT_FORMAT || v!.version !== OTA_KEY_VAULT_VERSION)
    fail('unsupported format or version')
  const kdf = v!.kdf
  if (!kdf || kdf.name !== 'PBKDF2-SHA256' || !Number.isInteger(kdf.iterations) || kdf.iterations < OTA_KEY_VAULT_MIN_ITERATIONS || kdf.iterations > OTA_KEY_VAULT_MAX_ITERATIONS)
    fail('unsupported key derivation')
  if (typeof kdf!.salt !== 'string' || base64ToBytes(kdf!.salt).length !== 16)
    fail('salt must be 16 bytes')
  const cipher = v!.cipher
  if (!cipher || cipher.name !== 'AES-256-GCM' || typeof cipher.iv !== 'string' || base64ToBytes(cipher.iv).length !== 12)
    fail('unsupported cipher')
  if (typeof v!.ciphertext !== 'string' || v!.ciphertext.length === 0 || v!.ciphertext.length > OTA_KEY_VAULT_MAX_CIPHERTEXT_BYTES * 2)
    fail('ciphertext missing or too large')
  if (base64ToBytes(v!.ciphertext!).length <= 16)
    fail('ciphertext too short')
  if (typeof v!.public_key_sha256 !== 'string' || !/^[0-9a-f]{64}$/.test(v!.public_key_sha256))
    fail('public_key_sha256 must be 64 lowercase hex characters')
  return {
    format: OTA_KEY_VAULT_FORMAT,
    version: OTA_KEY_VAULT_VERSION,
    kdf: { name: 'PBKDF2-SHA256', iterations: kdf!.iterations, salt: kdf!.salt },
    cipher: { name: 'AES-256-GCM', iv: cipher!.iv },
    ciphertext: v!.ciphertext!,
    public_key_sha256: v!.public_key_sha256!,
  }
}

export interface SealedOtaPrivateKey {
  envelope: OtaKeyVaultEnvelope
  publicKeyPem: string
  publicKeySha256: string
}

/** Encrypts the OTA private key locally. Only the returned envelope and public key leave the machine. */
export async function sealOtaPrivateKey(input: { appId: string, privateKeyPem: string, secret: string, iterations?: number }): Promise<SealedOtaPrivateKey> {
  const secret = assertVaultSecret(input.secret)
  const iterations = input.iterations ?? OTA_KEY_VAULT_DEFAULT_ITERATIONS
  if (!Number.isInteger(iterations) || iterations < OTA_KEY_VAULT_MIN_ITERATIONS || iterations > OTA_KEY_VAULT_MAX_ITERATIONS)
    throw new OtaKeyVaultError('Unsupported iteration count')
  const privateKeyPem = input.privateKeyPem.trim()
  const publicKeyPem = rsaPublicKeyPemFromPrivateKey(privateKeyPem)
  const publicKeySha256 = await rsaPrivateKeyFingerprint(privateKeyPem)
  const salt = randomBytes(16)
  const iv = randomBytes(12)
  const partial = {
    kdf: { name: 'PBKDF2-SHA256' as const, iterations, salt: bytesToBase64(salt) },
    cipher: { name: 'AES-256-GCM' as const, iv: bytesToBase64(iv) },
    public_key_sha256: publicKeySha256,
  }
  const key = await deriveKey(secret, salt, iterations)
  const ciphertext = new Uint8Array(await subtle().encrypt(
    { name: 'AES-GCM', iv: iv as CryptoBytes, additionalData: additionalData(input.appId, partial) as CryptoBytes },
    key,
    encoder.encode(privateKeyPem) as CryptoBytes,
  ))
  return {
    envelope: { format: OTA_KEY_VAULT_FORMAT, version: OTA_KEY_VAULT_VERSION, ...partial, ciphertext: bytesToBase64(ciphertext) },
    publicKeyPem,
    publicKeySha256,
  }
}

/** Decrypts locally and checks that the private key still matches the stored public-key fingerprint. */
export async function openOtaPrivateKey(input: { appId: string, envelope: unknown, secret: string }): Promise<string> {
  const envelope = parseOtaKeyVaultEnvelope(input.envelope)
  const secret = assertVaultSecret(input.secret)
  const key = await deriveKey(secret, base64ToBytes(envelope.kdf.salt), envelope.kdf.iterations)
  let plaintext: ArrayBuffer
  try {
    plaintext = await subtle().decrypt(
      { name: 'AES-GCM', iv: base64ToBytes(envelope.cipher.iv) as CryptoBytes, additionalData: additionalData(input.appId, envelope) as CryptoBytes },
      key,
      base64ToBytes(envelope.ciphertext) as CryptoBytes,
    )
  }
  catch {
    throw new OtaKeyVaultError('Cannot decrypt the OTA private key: wrong vault secret, or the envelope belongs to another app or was modified')
  }
  const privateKeyPem = decoder.decode(plaintext)
  if (await rsaPrivateKeyFingerprint(privateKeyPem) !== envelope.public_key_sha256)
    throw new OtaKeyVaultError('The decrypted private key does not match the stored public key fingerprint')
  return `${privateKeyPem}\n`
}
