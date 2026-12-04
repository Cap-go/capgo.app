import { describe, expect, it } from 'bun:test'
import { Buffer } from 'node:buffer'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  createRSA,
  encryptChecksum,
  decryptChecksumV3,
  decryptChecksumV4,
  encryptChecksumV3,
  encryptChecksumV4,
  encryptSource,
  generateSessionKey,
  sha256DigestMatchesComputed,
  sha256Hex,
  verifyDecryptedBundleChecksum,
} from '../../src/api/crypto'
import { resolveChecksumSignatureFormat } from '../../src/bundle/checksum-signature'
import { decryptZipInternal } from '../../src/bundle/decrypt'
import { getChecksum } from '../../src/checksum'
import { parse } from '@std/semver'

describe('sha256DigestMatchesComputed', () => {
  const computedHex = 'c5da7c794a1902f24ecc7399dc850f65d334421c8d80715505098cbc3ab97f4f'
  const v2Base64 = 'xdp8eUoZAvJOzHOZ3IUPZdM0QhyNgHFVBQmMvDq5f08='

  it('treats hex and base64 encodings of the same digest as equal', () => {
    expect(sha256DigestMatchesComputed(computedHex, computedHex)).toBe(true)
    expect(sha256DigestMatchesComputed(computedHex, v2Base64)).toBe(true)
    expect(sha256DigestMatchesComputed(computedHex, computedHex.toUpperCase())).toBe(true)
  })

  it('rejects a genuinely different digest', () => {
    const otherHex = 'aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'
    expect(sha256DigestMatchesComputed(computedHex, otherHex)).toBe(false)
    expect(sha256DigestMatchesComputed(computedHex, Buffer.alloc(32, 0).toString('base64'))).toBe(false)
  })

  it('rejects empty, short, and malformed hex plaintext', () => {
    expect(sha256DigestMatchesComputed(computedHex, '')).toBe(false)
    expect(sha256DigestMatchesComputed(computedHex, computedHex.slice(0, 32))).toBe(false)
    expect(sha256DigestMatchesComputed(computedHex, `${computedHex}zz`)).toBe(false)
    expect(sha256DigestMatchesComputed(computedHex, 'not-a-hex-digest')).toBe(false)
  })

  it('rejects non-canonical base64 plaintext (base64url, unpadded, whitespace, junk)', () => {
    const unpadded = v2Base64.replace(/=+$/, '')
    const base64url = unpadded.replace(/\+/g, '-').replace(/\//g, '_')
    expect(sha256DigestMatchesComputed(computedHex, unpadded)).toBe(false)
    expect(sha256DigestMatchesComputed(computedHex, base64url)).toBe(false)
    expect(sha256DigestMatchesComputed(computedHex, ` ${v2Base64}`)).toBe(false)
    expect(sha256DigestMatchesComputed(computedHex, `${v2Base64}\n`)).toBe(false)
    expect(sha256DigestMatchesComputed(computedHex, `\0${v2Base64}`)).toBe(false)
    expect(sha256DigestMatchesComputed(computedHex, `${v2Base64}extra`)).toBe(false)
  })
})

describe('bundle decrypt --checksum', () => {
  /** Build a minimal encrypted bundle zip and checksum for decrypt regression tests. */
  async function prepareEncryptedBundle(encryptChecksumFn: (hex: string, privateKey: string, encryptedZip: Buffer) => string) {
    const { publicKey, privateKey } = createRSA()
    const zipContent = Buffer.from('capgo decrypt checksum regression payload')
    const checksumHex = await getChecksum(zipContent, 'sha256')
    const { sessionKey, ivSessionKey } = generateSessionKey(privateKey)
    const encryptedZip = encryptSource(zipContent, sessionKey, ivSessionKey)
    const encryptedChecksum = encryptChecksumFn(checksumHex, privateKey, encryptedZip)

    const tempDir = mkdtempSync(join(tmpdir(), 'capgo-decrypt-checksum-'))
    const zipPath = join(tempDir, 'bundle.zip')
    const keyPath = join(tempDir, 'public.pem')
    writeFileSync(zipPath, encryptedZip)
    writeFileSync(keyPath, publicKey)

    return {
      tempDir,
      zipPath,
      keyPath,
      ivSessionKey,
      checksumHex,
      encryptedChecksum,
      publicKey,
      privateKey,
    }
  }

  it('verifies V3 checksum when updater version is unknown', async () => {
    const fixture = await prepareEncryptedBundle(encryptChecksumV3)
    try {
      const result = await decryptZipInternal(
        fixture.zipPath,
        fixture.ivSessionKey,
        { key: fixture.keyPath, checksum: fixture.encryptedChecksum },
        true,
      )
      expect(result.checksumMatches).toBe(true)
      const decryptedBytes = readFileSync(result.outputPath)
      expect(decryptedBytes.toString()).toBe('capgo decrypt checksum regression payload')
    }
    finally {
      rmSync(fixture.tempDir, { recursive: true, force: true })
    }
  })

  it('verifies V3 checksum when updater version is V3-capable', async () => {
    const fixture = await prepareEncryptedBundle(encryptChecksumV3)
    const packageJsonPath = join(fixture.tempDir, 'package.json')
    writeFileSync(packageJsonPath, JSON.stringify({
      dependencies: {
        '@capgo/capacitor-updater': '7.30.0',
      },
    }))
    try {
      const result = await decryptZipInternal(
        fixture.zipPath,
        fixture.ivSessionKey,
        {
          key: fixture.keyPath,
          checksum: fixture.encryptedChecksum,
          packageJson: packageJsonPath,
        },
        true,
      )
      expect(result.checksumMatches).toBe(true)
    }
    finally {
      rmSync(fixture.tempDir, { recursive: true, force: true })
    }
  })

  it('verifies V2 checksum plaintext encoding when ciphertext was produced with V2', async () => {
    // V2 encryptChecksum expects a base64-encoded SHA-256 digest, not the hex string.
    const fixture = await prepareEncryptedBundle((checksum, privateKey) =>
      encryptChecksum(Buffer.from(checksum, 'hex').toString('base64'), privateKey),
    )
    try {
      const { matches } = verifyDecryptedBundleChecksum(
        fixture.checksumHex,
        fixture.encryptedChecksum,
        fixture.publicKey,
      )
      expect(matches).toBe(true)

      const result = await decryptZipInternal(
        fixture.zipPath,
        fixture.ivSessionKey,
        { key: fixture.keyPath, checksum: fixture.encryptedChecksum },
        true,
      )
      expect(result.checksumMatches).toBe(true)
    }
    finally {
      rmSync(fixture.tempDir, { recursive: true, force: true })
    }
  })

  it('fails when the decrypted checksum digest does not match the zip', async () => {
    const fixture = await prepareEncryptedBundle(encryptChecksumV3)
    const wrongHex = 'ffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff'
    const wrongEncrypted = encryptChecksumV3(wrongHex, fixture.privateKey)
    try {
      await expect(decryptZipInternal(
        fixture.zipPath,
        fixture.ivSessionKey,
        { key: fixture.keyPath, checksum: wrongEncrypted },
        true,
      )).rejects.toThrow(/Checksum does not match/)
    }
    finally {
      rmSync(fixture.tempDir, { recursive: true, force: true })
    }
  })

  it('verifies checksum when the encrypted checksum ciphertext is base64 instead of hex', async () => {
    const fixture = await prepareEncryptedBundle(encryptChecksumV3)
    const base64Ciphertext = Buffer.from(fixture.encryptedChecksum, 'hex').toString('base64')
    try {
      const result = await decryptZipInternal(
        fixture.zipPath,
        fixture.ivSessionKey,
        { key: fixture.keyPath, checksum: base64Ciphertext },
        true,
      )
      expect(result.checksumMatches).toBe(true)
    }
    finally {
      rmSync(fixture.tempDir, { recursive: true, force: true })
    }
  })

  it('verifies a V4 checksum against the encrypted and the decrypted zip', async () => {
    const fixture = await prepareEncryptedBundle((checksum, privateKey, encryptedZip) =>
      encryptChecksumV4(checksum, sha256Hex(encryptedZip), privateKey),
    )
    try {
      const result = await decryptZipInternal(
        fixture.zipPath,
        fixture.ivSessionKey,
        { key: fixture.keyPath, checksum: fixture.encryptedChecksum },
        true,
      )
      expect(result.checksumMatches).toBe(true)
      expect(readFileSync(result.outputPath).toString()).toBe('capgo decrypt checksum regression payload')
    }
    finally {
      rmSync(fixture.tempDir, { recursive: true, force: true })
    }
  })

  it('rejects a tampered zip with a V4 checksum before decrypting it', async () => {
    const fixture = await prepareEncryptedBundle((checksum, privateKey, encryptedZip) =>
      encryptChecksumV4(checksum, sha256Hex(encryptedZip), privateKey),
    )
    try {
      const tampered = readFileSync(fixture.zipPath)
      tampered[tampered.length - 1] ^= 1
      writeFileSync(fixture.zipPath, tampered)
      await expect(decryptZipInternal(
        fixture.zipPath,
        fixture.ivSessionKey,
        { key: fixture.keyPath, checksum: fixture.encryptedChecksum },
        true,
      )).rejects.toThrow(/Encrypted zip checksum does not match/)
      expect(existsSync(`${fixture.zipPath}_decrypted.zip`)).toBe(false)
    }
    finally {
      rmSync(fixture.tempDir, { recursive: true, force: true })
    }
  })

  it('fails when the V4 plaintext digest does not match the decrypted zip', async () => {
    const wrongHex = 'ffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff'
    const fixture = await prepareEncryptedBundle((_checksum, privateKey, encryptedZip) =>
      encryptChecksumV4(wrongHex, sha256Hex(encryptedZip), privateKey),
    )
    try {
      await expect(decryptZipInternal(
        fixture.zipPath,
        fixture.ivSessionKey,
        { key: fixture.keyPath, checksum: fixture.encryptedChecksum },
        true,
      )).rejects.toThrow(/Checksum does not match/)
    }
    finally {
      rmSync(fixture.tempDir, { recursive: true, force: true })
    }
  })

  it('reproduces the production false mismatch scenario (hex vs base64 plaintext)', () => {
    const computedHex = 'c5da7c794a1902f24ecc7399dc850f65d334421c8d80715505098cbc3ab97f4f'
    const v2Plaintext = 'xdp8eUoZAvJOzHOZ3IUPZdM0QhyNgHFVBQmMvDq5f08='
    expect(sha256DigestMatchesComputed(computedHex, v2Plaintext)).toBe(true)
    expect(computedHex === v2Plaintext).toBe(false)
  })
})

describe('V4 checksum signature', () => {
  const plainHex = 'c5da7c794a1902f24ecc7399dc850f65d334421c8d80715505098cbc3ab97f4f'
  const cipherHex = '2c26b46b68ffc68ff99b453c1d30413413422d706483bfa0f98a5e886266e7ae'

  it('signs the plaintext digest followed by the ciphertext digest', () => {
    const { publicKey, privateKey } = createRSA()
    const signed = encryptChecksumV4(plainHex, cipherHex, privateKey)
    expect(signed).toMatch(/^[0-9a-f]{512}$/)
    expect(decryptChecksumV4(signed, publicKey)).toEqual({ plainSha256Hex: plainHex, ciphertextSha256Hex: cipherHex })
    expect(decryptChecksumV3(signed, publicKey)).toBe(`${plainHex}${cipherHex}`)
  })

  it('does not read a V3 checksum as V4', () => {
    const { publicKey, privateKey } = createRSA()
    expect(decryptChecksumV4(encryptChecksumV3(plainHex, privateKey), publicKey)).toBeNull()
    expect(decryptChecksumV4('not hex', publicKey)).toBeNull()
  })

  it('refuses digests that are not SHA-256 hex', () => {
    const { privateKey } = createRSA()
    expect(() => encryptChecksumV4('abcd1234', cipherHex, privateKey)).toThrow(/SHA-256/)
    expect(() => encryptChecksumV4(plainHex, `${cipherHex}00`, privateKey)).toThrow(/SHA-256/)
  })

  it('uses V4 only for @capgo/capacitor-updater 9 and later, or the 5-8 LTS lines from x.55.0', () => {
    expect(resolveChecksumSignatureFormat(undefined)).toBe('v2')
    expect(resolveChecksumSignatureFormat(parse('7.29.0'))).toBe('v2')
    expect(resolveChecksumSignatureFormat(parse('7.30.0'))).toBe('v3')
    expect(resolveChecksumSignatureFormat(parse('8.54.2'))).toBe('v3')
    expect(resolveChecksumSignatureFormat(parse('9.0.0'))).toBe('v4')
    expect(resolveChecksumSignatureFormat(parse('9.0.0-beta.1'))).toBe('v4')
    expect(resolveChecksumSignatureFormat(parse('10.1.0'))).toBe('v4')
    expect(resolveChecksumSignatureFormat(parse('9.0.0'), '@capgo/cordova-updater')).toBe('v3')
  })

  it('uses V4 on the 5-8 LTS lines from the x.55.0 backport onward', () => {
    for (const major of [5, 6, 7, 8]) {
      expect(resolveChecksumSignatureFormat(parse(`${major}.54.2`))).toBe('v3')
      expect(resolveChecksumSignatureFormat(parse(`${major}.54.99`))).toBe('v3')
      // A prerelease of x.55.0 sorts before x.55.0, so it keeps V3, which the backport still accepts.
      expect(resolveChecksumSignatureFormat(parse(`${major}.55.0-alpha.1`))).toBe('v3')
      expect(resolveChecksumSignatureFormat(parse(`${major}.55.0`))).toBe('v4')
      expect(resolveChecksumSignatureFormat(parse(`${major}.55.3`))).toBe('v4')
      expect(resolveChecksumSignatureFormat(parse(`${major}.104.1`))).toBe('v4')
      expect(resolveChecksumSignatureFormat(parse(`${major}.55.0`), '@capgo/cordova-updater')).toBe('v3')
    }
    // Majors without the backport keep their previous format.
    expect(resolveChecksumSignatureFormat(parse('4.55.0'))).toBe('v3')
    expect(resolveChecksumSignatureFormat(parse('5.29.0'))).toBe('v2')
  })
})
