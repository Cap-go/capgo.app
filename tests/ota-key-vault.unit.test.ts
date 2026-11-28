import { generateKeyPairSync } from 'node:crypto'
import { describe, expect, it } from 'vitest'
import { rsaPublicKeyFingerprint, sealOtaPrivateKey } from '../cli/src/key/vault-envelope.ts'
import { parseEnvelope, publicKeyFingerprint } from '../supabase/functions/_backend/public/app/ota_key_vault.ts'

// The backend can only check shape and the public-key binding; it must agree with every client.
describe('OTA key vault backend validation', () => {
  const keys = generateKeyPairSync('rsa', { modulusLength: 2048 })
  const privateKeyPem = keys.privateKey.export({ type: 'pkcs1', format: 'pem' }) as string
  const publicKeyPem = keys.publicKey.export({ type: 'pkcs1', format: 'pem' }) as string

  it('computes the same fingerprint as the CLI and the console', async () => {
    expect(await publicKeyFingerprint(publicKeyPem)).toBe(await rsaPublicKeyFingerprint(publicKeyPem))
  })

  it('accepts a client envelope and strips unknown fields', async () => {
    const { envelope } = await sealOtaPrivateKey({ appId: 'com.example.app', privateKeyPem, secret: 'a-long-vault-secret' })
    const parsed = parseEnvelope({ ...envelope, plaintext: privateKeyPem })
    expect(parsed).toEqual(envelope)
    expect(JSON.stringify(parsed)).not.toContain('PRIVATE KEY')
  })

  it('rejects weak or malformed envelopes and non-RSA public keys', async () => {
    const { envelope } = await sealOtaPrivateKey({ appId: 'com.example.app', privateKeyPem, secret: 'a-long-vault-secret' })
    for (const bad of [
      null,
      { ...envelope, version: 2 },
      { ...envelope, kdf: { ...envelope.kdf, iterations: 100_000 } },
      { ...envelope, kdf: { ...envelope.kdf, salt: 'AAAA' } },
      { ...envelope, cipher: { ...envelope.cipher, name: 'AES-128-CBC' } },
      { ...envelope, ciphertext: 'not base64!' },
      { ...envelope, public_key_sha256: 'XYZ' },
    ])
      expect(() => parseEnvelope(bad)).toThrow()
    await expect(publicKeyFingerprint(privateKeyPem)).rejects.toThrow()
    await expect(publicKeyFingerprint('-----BEGIN RSA PUBLIC KEY-----\nAAAA\n-----END RSA PUBLIC KEY-----')).rejects.toThrow()
    // Right length, not an RSA key: a SEQUENCE header followed by zero bytes.
    const fake = Buffer.concat([Buffer.from([0x30, 0x81, 0xC7]), Buffer.alloc(199)]).toString('base64')
    await expect(publicKeyFingerprint(`-----BEGIN RSA PUBLIC KEY-----\n${fake}\n-----END RSA PUBLIC KEY-----`)).rejects.toThrow()
    // A well-formed RSAPublicKey with a 1024-bit modulus is refused (built by hand: no weak key generated).
    const modulus = Buffer.concat([Buffer.from([0xC3]), Buffer.alloc(127, 0x5A)])
    const body = Buffer.concat([Buffer.from([0x02, 0x81, 0x81, 0x00]), modulus, Buffer.from([0x02, 0x03, 0x01, 0x00, 0x01])])
    const small = Buffer.concat([Buffer.from([0x30, 0x81, body.length]), body]).toString('base64')
    await expect(publicKeyFingerprint(`-----BEGIN RSA PUBLIC KEY-----\n${small}\n-----END RSA PUBLIC KEY-----`)).rejects.toThrow(/2048/)
  })
})
