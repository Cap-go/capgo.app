import type { KeyObject } from 'node:crypto'
import { Buffer } from 'node:buffer'
import {
  constants,
  createCipheriv,
  createDecipheriv,
  createHash,
  createPrivateKey,
  createPublicKey,
  generateKeyPairSync,
  privateEncrypt,
  publicDecrypt,
  randomBytes,
  timingSafeEqual,
} from 'node:crypto'

export type PrivateKeyInput = string | KeyObject

/** Parse a PEM private key once so callers can reuse the KeyObject across many RSA operations. */
export function toPrivateKeyObject(key: PrivateKeyInput): KeyObject {
  return typeof key === 'string' ? createPrivateKey(key) : key
}

const algorithm = 'aes-128-cbc'
const formatB64 = 'base64'
const formatHex = 'hex'
const padding = constants.RSA_PKCS1_PADDING

export function generateSessionKey(key: PrivateKeyInput): { sessionKey: Buffer, ivSessionKey: string } {
  const initVector = randomBytes(16)
  const sessionKey = randomBytes(16)
  const ivB64 = initVector.toString(formatB64)
  const sessionb64Encrypted = privateEncrypt(
    {
      key,
      padding,
    },
    sessionKey,
  ).toString(formatB64)

  return {
    sessionKey,
    ivSessionKey: `${ivB64}:${sessionb64Encrypted}`,
  }
}

export function encryptSource(source: Buffer, sessionKey: Buffer, ivSessionKey: string): Buffer {
  const [ivB64] = ivSessionKey.split(':')
  const initVector = Buffer.from(ivB64, formatB64)
  // AES-128-CBC remains required for updater backward compatibility; signed checksums provide integrity verification.
  const cipher = createCipheriv(algorithm, sessionKey, initVector) // NOSONAR
  cipher.setAutoPadding(true)
  const encryptedData = Buffer.concat([cipher.update(source), cipher.final()])
  return encryptedData
}

export function decryptSource(source: Buffer, ivSessionKey: string, key: string): Buffer {
  const [ivB64, sessionb64Encrypted] = ivSessionKey.split(':')
  const sessionKey: Buffer = publicDecrypt(
    {
      key,
      padding,
    },
    Buffer.from(sessionb64Encrypted, formatB64),
  )

  // ivB64 to uft-8
  const initVector = Buffer.from(ivB64, formatB64)
  // console.log('\nSessionB64', sessionB64)

  // Keep decrypt behavior aligned with legacy bundles encrypted with AES-128-CBC.
  const decipher = createDecipheriv(algorithm, sessionKey, initVector) // NOSONAR
  decipher.setAutoPadding(true)
  const decryptedData = Buffer.concat([decipher.update(source), decipher.final()])

  return decryptedData
}

/**
 * Encrypt a checksum with V2 RSA (legacy: treats the digest argument as base64 bytes, not hex).
 * Prefer encryptChecksumV3 for current plugin versions.
 */
export function encryptChecksum(checksum: string, key: PrivateKeyInput): string {
  const checksumEncrypted = privateEncrypt(
    {
      key,
      padding,
    },
    Buffer.from(checksum, formatB64),
  ).toString(formatB64)

  return checksumEncrypted
}

/** Encrypt a SHA-256 hex digest with V3 RSA; ciphertext is hex-encoded. */
export function encryptChecksumV3(checksum: string, key: PrivateKeyInput): string {
  const checksumEncrypted = privateEncrypt(
    {
      key,
      padding,
    },
    Buffer.from(checksum, formatHex),
  ).toString(formatHex)

  return checksumEncrypted
}

/** Byte length of one SHA-256 digest. */
const SHA256_BYTES = 32
/** Byte length of a V4 signed payload: plaintext SHA-256 followed by ciphertext SHA-256. */
const CHECKSUM_V4_PAYLOAD_BYTES = SHA256_BYTES * 2
const SHA256_HEX_PATTERN = /^[0-9a-f]{64}$/i

/** SHA-256 of a buffer as lowercase hex. */
export function sha256Hex(data: Buffer): string {
  return createHash('sha256').update(data).digest(formatHex)
}

/** Decode a SHA-256 hex digest to its 32 bytes, or throw when it is not one. */
function sha256HexToBytes(digest: string, label: string): Buffer {
  if (!SHA256_HEX_PATTERN.test(digest))
    throw new Error(`${label} must be a SHA-256 hex digest`)
  return Buffer.from(digest, formatHex)
}

/**
 * Sign the plaintext SHA-256 and the SHA-256 of the encrypted bytes together (V4, updater 9.0.0+ and 5.55.0+, 6.55.0+, 7.55.0+, 8.55.0+).
 * The updater checks the encrypted bytes against the signed digest before it runs any AES decryption,
 * so tampered ciphertext is rejected without ever reaching the CBC padding check.
 * The output has the same shape as V3: hex RSA ciphertext.
 */
export function encryptChecksumV4(plainSha256Hex: string, ciphertextSha256Hex: string, key: PrivateKeyInput): string {
  const payload = Buffer.concat([
    sha256HexToBytes(plainSha256Hex, 'Plaintext checksum'),
    sha256HexToBytes(ciphertextSha256Hex, 'Ciphertext checksum'),
  ])
  return privateEncrypt({ key, padding }, payload).toString(formatHex)
}

export interface ChecksumV4 {
  /** SHA-256 hex of the decrypted bundle or file. */
  plainSha256Hex: string
  /** SHA-256 hex of the encrypted bytes the updater downloads. */
  ciphertextSha256Hex: string
}

/** Decrypt a V4 checksum; returns null when the checksum is not a V4 payload signed by this key. */
export function decryptChecksumV4(checksum: string, key: string): ChecksumV4 | null {
  if (!/^(?:[0-9a-f]{2})+$/i.test(checksum))
    return null
  let payload: Buffer
  try {
    payload = publicDecrypt({ key, padding }, Buffer.from(checksum, formatHex))
  }
  catch {
    return null
  }
  if (payload.length !== CHECKSUM_V4_PAYLOAD_BYTES)
    return null
  return {
    plainSha256Hex: payload.subarray(0, SHA256_BYTES).toString(formatHex),
    ciphertextSha256Hex: payload.subarray(SHA256_BYTES).toString(formatHex),
  }
}

/**
 * Content identity of a bundle checksum for duplicate detection.
 * V4 signatures include the SHA-256 of bytes encrypted with a fresh session key, so the same bundle gets a
 * different V4 checksum on every upload. Signed checksums are reduced to the plaintext digest they authenticate,
 * tagged with their format: the same content signed V3 and V4 stays different, because an updater that requires
 * V4 cannot verify the V3 delivery, and a signed checksum never equals an unsigned one. Other checksums are
 * returned unchanged.
 * `key` may be the RSA private key: Node derives the public key from it.
 */
export function signedChecksumContentKey(checksum: string, key: string): string {
  const v4 = decryptChecksumV4(checksum, key)
  if (v4)
    return `signed-v4-sha256:${v4.plainSha256Hex}`
  if (/^(?:[0-9a-f]{2})+$/i.test(checksum) && checksum.length > SHA256_HEX_LENGTH) {
    try {
      const plain = decryptChecksumV3(checksum, key)
      if (SHA256_HEX_PATTERN.test(plain))
        return `signed-v3-sha256:${plain.toLowerCase()}`
    }
    catch {
      // Not signed with this key: compare it as is.
    }
  }
  return checksum
}

/** Constant-time comparison of two SHA-256 hex digests. */
export function sha256HexEquals(left: string, right: string): boolean {
  if (!SHA256_HEX_PATTERN.test(left) || !SHA256_HEX_PATTERN.test(right))
    return false
  return timingSafeEqual(Buffer.from(left, formatHex), Buffer.from(right, formatHex))
}

/** Decrypt a V2 bundle checksum ciphertext (canonical base64) to its plaintext digest string. */
export function decryptChecksum(checksum: string, key: string): string {
  const ciphertext = decodeCanonicalBase64(checksum)
  if (!ciphertext)
    throw new Error('Encrypted checksum is not canonical base64')

  const checksumDecrypted = publicDecrypt(
    {
      key,
      padding,
    },
    ciphertext,
  ).toString(formatB64)

  return checksumDecrypted
}

/** Decrypt a V3 bundle checksum ciphertext (hex) to its plaintext digest string. */
export function decryptChecksumV3(checksum: string, key: string): string {
  // V3: Correctly treats checksum as hex string and outputs hex
  const checksumDecrypted = publicDecrypt(
    {
      key,
      padding,
    },
    Buffer.from(checksum, formatHex),
  ).toString(formatHex)

  return checksumDecrypted
}

const SHA256_HEX_LENGTH = 64
// Standard base64 alphabet with optional padding. base64url (-_) is intentionally not accepted.
const CANONICAL_BASE64_PATTERN = /^[A-Za-z0-9+/]+={0,2}$/

/** Decode standard base64 ciphertext when it round-trips canonically; reject base64url and malformed input. */
function decodeCanonicalBase64(value: string): Buffer | null {
  if (!CANONICAL_BASE64_PATTERN.test(value))
    return null

  try {
    const decoded = Buffer.from(value, formatB64)
    if (decoded.length === 0)
      return null
    if (decoded.toString(formatB64) !== value)
      return null
    return decoded
  }
  catch {
    return null
  }
}

/**
 * Compare a computed SHA-256 hex digest with decrypted checksum plaintext from RSA.
 * V2 plugins expose the digest as base64; V3 uses hex. Both encode the same 32 bytes.
 */
export function sha256DigestMatchesComputed(computedSha256Hex: string, decryptedPlaintext: string): boolean {
  const expected = Buffer.from(computedSha256Hex, formatHex)
  if (expected.length !== 32)
    return false

  if (new RegExp(`^[0-9a-fA-F]{${SHA256_HEX_LENGTH}}$`).test(decryptedPlaintext)) {
    const fromHex = Buffer.from(decryptedPlaintext, formatHex)
    if (fromHex.length === 32 && timingSafeEqual(fromHex, expected))
      return true
  }

  const fromB64 = decodeCanonicalBase64(decryptedPlaintext)
  if (fromB64 && fromB64.length === 32 && timingSafeEqual(fromB64, expected))
    return true

  return false
}

/**
 * Decrypt a bundle checksum with V3 and V2 RSA encodings. Returns unique plaintext candidates.
 */
export function decryptChecksumPlaintexts(encryptedChecksum: string, key: string): string[] {
  const plaintexts: string[] = []
  const seen = new Set<string>()

  /** Record a unique decrypted checksum plaintext candidate. */
  function add(value: string) {
    if (!seen.has(value)) {
      seen.add(value)
      plaintexts.push(value)
    }
  }

  try {
    add(decryptChecksumV3(encryptedChecksum, key))
  }
  catch {
    // Not V3 hex ciphertext or wrong key
  }

  try {
    add(decryptChecksum(encryptedChecksum, key))
  }
  catch {
    // Not V2 base64 ciphertext or wrong key
  }

  return plaintexts
}

/** Try V4, V3 and V2 RSA checksum decryption and compare each plaintext digest to the zip SHA-256 hex. */
export function verifyDecryptedBundleChecksum(
  computedSha256Hex: string,
  encryptedChecksum: string,
  publicKey: string,
): { matches: boolean, decryptedPlaintexts: string[] } {
  const v4 = decryptChecksumV4(encryptedChecksum, publicKey)
  if (v4) {
    return {
      matches: sha256HexEquals(computedSha256Hex, v4.plainSha256Hex),
      decryptedPlaintexts: [v4.plainSha256Hex],
    }
  }
  const decryptedPlaintexts = decryptChecksumPlaintexts(encryptedChecksum, publicKey)
  const matches = decryptedPlaintexts.some(plaintext =>
    sha256DigestMatchesComputed(computedSha256Hex, plaintext),
  )
  return { matches, decryptedPlaintexts }
}

/** Format decrypted checksum plaintext for CLI mismatch errors (hex as-is, base64 with derived hex). */
export function formatDecryptedChecksumForError(decryptedPlaintext: string): string {
  if (new RegExp(`^[0-9a-fA-F]{${SHA256_HEX_LENGTH}}$`).test(decryptedPlaintext))
    return decryptedPlaintext.toLowerCase()

  const fromB64 = decodeCanonicalBase64(decryptedPlaintext)
  if (fromB64 && fromB64.length === 32)
    return `${decryptedPlaintext} (sha256 hex: ${fromB64.toString(formatHex)})`

  return decryptedPlaintext
}

interface RSAKeys {
  publicKey: string
  privateKey: string
}
export function createRSA(): RSAKeys {
  const { publicKey, privateKey } = generateKeyPairSync('rsa', {
    modulusLength: 2048,
  })

  // Generate RSA key pair
  return {
    publicKey: publicKey.export({
      type: 'pkcs1',
      format: 'pem',
    }) as string,
    privateKey: privateKey.export({
      type: 'pkcs1',
      format: 'pem',
    }) as string,
  }
}

export function derivePublicKeyFromPrivate(privateKeyPem: string): string {
  return createPublicKey(privateKeyPem).export({ type: 'pkcs1', format: 'pem' }) as string
}

/**
 * Calculate the key ID from a public key
 * Shows the first 20 characters of base64-encoded key body for easy visual verification
 * Note: First 12 characters (MIIBCgKCAQEA) are always the same for 2048-bit RSA PKCS#1 keys,
 * but we show all of them so users can easily match with their key file
 * @param publicKey - RSA public key in PEM format
 * @returns 20-character key ID or empty string if key is invalid
 */
export function calcKeyId(publicKey: string): string {
  if (!publicKey) {
    return ''
  }

  // Remove PEM headers and whitespace to get the raw key data
  const cleanedKey = publicKey
    .replace(/-----BEGIN RSA PUBLIC KEY-----/g, '')
    .replace(/-----END RSA PUBLIC KEY-----/g, '')
    .replace(/\n/g, '')
    .replace(/\r/g, '')
    .replace(/ /g, '')

  // Return first 20 characters - includes the standard header plus 8 unique chars
  // This makes it easy for users to visually verify against their key file
  return cleanedKey.substring(0, 20)
}
