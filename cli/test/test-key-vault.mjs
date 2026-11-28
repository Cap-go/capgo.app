#!/usr/bin/env node
// OTA key vault envelope: round trip, binding to the app, tamper and wrong-secret rejection,
// and reuse of the decrypted key in the existing bundle signing helpers.
import assert from 'node:assert/strict'
import { generateKeyPairSync } from 'node:crypto'

const vault = await import('../src/key/vault-envelope.ts')
const { createRSA, decryptChecksum, encryptChecksum } = await import('../src/api/crypto.ts')
const { assertKeyVaultOptions } = await import('../src/key/vault.ts')

const appId = 'com.example.vault'
const { publicKey, privateKey } = createRSA()
const secret = vault.generateVaultSecret()
assert.match(secret, /^capgo-vault-[\w-]{43}$/)

// Fingerprint is identical whether computed from the public key or derived from the private key.
const fingerprint = await vault.rsaPublicKeyFingerprint(publicKey)
assert.equal(await vault.rsaPrivateKeyFingerprint(privateKey), fingerprint)
assert.equal(vault.rsaPublicKeyPemFromPrivateKey(privateKey), publicKey)

const pkcs8 = generateKeyPairSync('rsa', { modulusLength: 2048 })
assert.equal(
  await vault.rsaPrivateKeyFingerprint(pkcs8.privateKey.export({ type: 'pkcs8', format: 'pem' })),
  await vault.rsaPublicKeyFingerprint(pkcs8.publicKey.export({ type: 'pkcs1', format: 'pem' })),
)

const sealed = await vault.sealOtaPrivateKey({ appId, privateKeyPem: privateKey, secret })
assert.equal(sealed.publicKeySha256, fingerprint)
assert.equal(sealed.envelope.kdf.iterations, vault.OTA_KEY_VAULT_DEFAULT_ITERATIONS)
assert.ok(!JSON.stringify(sealed.envelope).includes('PRIVATE KEY'), 'envelope must not contain the plaintext key')
const roundTrip = JSON.parse(JSON.stringify(sealed.envelope))
const opened = await vault.openOtaPrivateKey({ appId, envelope: roundTrip, secret })
assert.equal(opened.trim(), privateKey.trim())

// The decrypted key signs exactly like the key file does.
const checksum = 'a'.repeat(64)
assert.equal(decryptChecksum(encryptChecksum(checksum, opened), publicKey), checksum)

async function rejects(envelope, overrides = {}, pattern = /Cannot decrypt|Invalid key vault envelope/) {
  await assert.rejects(vault.openOtaPrivateKey({ appId, envelope, secret, ...overrides }), pattern)
}
await rejects(sealed.envelope, { secret: `${secret}x` })
await rejects(sealed.envelope, { appId: 'com.example.other' })
const flipped = Buffer.from(sealed.envelope.ciphertext, 'base64')
flipped[0] ^= 1
await rejects({ ...sealed.envelope, ciphertext: flipped.toString('base64') })
await rejects({ ...sealed.envelope, kdf: { ...sealed.envelope.kdf, iterations: 700_000 } })
await rejects({ ...sealed.envelope, public_key_sha256: 'b'.repeat(64) })
await rejects({ ...sealed.envelope, kdf: { ...sealed.envelope.kdf, iterations: 1000 } }, {}, /unsupported key derivation/)
await rejects({ ...sealed.envelope, version: 2 }, {}, /unsupported format/)

await assert.rejects(vault.sealOtaPrivateKey({ appId, privateKeyPem: privateKey, secret: 'short' }), /at least 16/)
await assert.rejects(vault.sealOtaPrivateKey({ appId, privateKeyPem: publicKey, secret }), /Expected a PEM/)

assert.throws(() => assertKeyVaultOptions({ keyV2: '.capgo_key_v2' }), /cannot be combined/)
assert.throws(() => assertKeyVaultOptions({ key: false }), /--no-key/)
assert.throws(() => assertKeyVaultOptions({ external: 'https://example.com' }), /external/)
assertKeyVaultOptions({})

// --key-vault enables encryption, so it must be rejected with --force-crc32-checksum like --key-data-v2.
const { checkValidOptions } = await import('../src/bundle/upload.ts')
assert.throws(() => checkValidOptions({ apikey: 'x', keyVault: true, forceCrc32Checksum: true }), /force-crc32-checksum/)

console.log('✅ key vault envelope tests passed')
