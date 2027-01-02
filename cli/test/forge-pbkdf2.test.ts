import { Buffer } from 'node:buffer'
import { describe, expect, it } from 'bun:test'
import forge from 'node-forge'
import { withNativeForgePbkdf2 } from '../src/build/forge-pbkdf2'
import { listKeystoreAliases, tryUnlockPrivateKey } from '../src/build/onboarding/android/keystore'
import { openP12 } from '../src/build/prescan/checks/ios-certs'

/**
 * Build a synthetic PBES2 AES-256 PKCS#12 fixture purely in memory with a chosen
 * PBKDF2 PRF digest (`sha1` | `sha256` | `sha384` | `sha512`) and iteration count.
 */
function buildSyntheticPbes2P12(options: {
  password: string
  prfAlgorithm: 'sha1' | 'sha256' | 'sha384' | 'sha512'
  count?: number
  friendlyName?: string
  keys: forge.pki.rsa.KeyPair
  cert: forge.pki.Certificate
}): { der: string, base64: string, bytes: Buffer } {
  const count = options.count ?? 2048
  const privateKeyInfo = forge.pki.wrapRsaPrivateKey(forge.pki.privateKeyToAsn1(options.keys.privateKey))
  const epki = withNativeForgePbkdf2(() =>
    forge.pki.encryptPrivateKeyInfo(privateKeyInfo, options.password, {
      algorithm: 'aes256',
      count,
      prfAlgorithm: options.prfAlgorithm,
    }),
  )

  const friendlyAttr = options.friendlyName
    ? [forge.asn1.create(forge.asn1.Class.UNIVERSAL, forge.asn1.Type.SET, true, [
        forge.asn1.create(forge.asn1.Class.UNIVERSAL, forge.asn1.Type.SEQUENCE, true, [
          forge.asn1.create(forge.asn1.Class.UNIVERSAL, forge.asn1.Type.OID, false, forge.asn1.oidToDer(forge.pki.oids.friendlyName).getBytes()),
          forge.asn1.create(forge.asn1.Class.UNIVERSAL, forge.asn1.Type.SET, true, [
            forge.asn1.create(forge.asn1.Class.UNIVERSAL, forge.asn1.Type.BMPSTRING, false, forge.util.encodeUtf8(options.friendlyName)),
          ]),
        ]),
      ])]
    : []

  const keyBag = forge.asn1.create(forge.asn1.Class.UNIVERSAL, forge.asn1.Type.SEQUENCE, true, [
    forge.asn1.create(forge.asn1.Class.UNIVERSAL, forge.asn1.Type.OID, false, forge.asn1.oidToDer(forge.pki.oids.pkcs8ShroudedKeyBag).getBytes()),
    forge.asn1.create(forge.asn1.Class.CONTEXT_SPECIFIC, 0, true, [epki]),
    ...friendlyAttr,
  ])

  const certBag = forge.asn1.create(forge.asn1.Class.UNIVERSAL, forge.asn1.Type.SEQUENCE, true, [
    forge.asn1.create(forge.asn1.Class.UNIVERSAL, forge.asn1.Type.OID, false, forge.asn1.oidToDer(forge.pki.oids.certBag).getBytes()),
    forge.asn1.create(forge.asn1.Class.CONTEXT_SPECIFIC, 0, true, [
      forge.asn1.create(forge.asn1.Class.UNIVERSAL, forge.asn1.Type.SEQUENCE, true, [
        forge.asn1.create(forge.asn1.Class.UNIVERSAL, forge.asn1.Type.OID, false, forge.asn1.oidToDer(forge.pki.oids.x509Certificate).getBytes()),
        forge.asn1.create(forge.asn1.Class.CONTEXT_SPECIFIC, 0, true, [
          forge.asn1.create(forge.asn1.Class.UNIVERSAL, forge.asn1.Type.OCTETSTRING, false, forge.asn1.toDer(forge.pki.certificateToAsn1(options.cert)).getBytes()),
        ]),
      ]),
    ]),
    ...friendlyAttr,
  ])

  const safeContents = forge.asn1.create(forge.asn1.Class.UNIVERSAL, forge.asn1.Type.SEQUENCE, true, [keyBag, certBag])
  const contentInfo = forge.asn1.create(forge.asn1.Class.UNIVERSAL, forge.asn1.Type.SEQUENCE, true, [
    forge.asn1.create(forge.asn1.Class.UNIVERSAL, forge.asn1.Type.OID, false, forge.asn1.oidToDer(forge.pki.oids.data).getBytes()),
    forge.asn1.create(forge.asn1.Class.CONTEXT_SPECIFIC, 0, true, [
      forge.asn1.create(forge.asn1.Class.UNIVERSAL, forge.asn1.Type.OCTETSTRING, false, forge.asn1.toDer(safeContents).getBytes()),
    ]),
  ])
  const authSafe = forge.asn1.create(forge.asn1.Class.UNIVERSAL, forge.asn1.Type.SEQUENCE, true, [contentInfo])
  const pfx = forge.asn1.create(forge.asn1.Class.UNIVERSAL, forge.asn1.Type.SEQUENCE, true, [
    forge.asn1.create(forge.asn1.Class.UNIVERSAL, forge.asn1.Type.INTEGER, false, String.fromCharCode(3)),
    forge.asn1.create(forge.asn1.Class.UNIVERSAL, forge.asn1.Type.SEQUENCE, true, [
      forge.asn1.create(forge.asn1.Class.UNIVERSAL, forge.asn1.Type.OID, false, forge.asn1.oidToDer(forge.pki.oids.data).getBytes()),
      forge.asn1.create(forge.asn1.Class.CONTEXT_SPECIFIC, 0, true, [
        forge.asn1.create(forge.asn1.Class.UNIVERSAL, forge.asn1.Type.OCTETSTRING, false, forge.asn1.toDer(authSafe).getBytes()),
      ]),
    ]),
  ])

  const der = forge.asn1.toDer(pfx).getBytes()
  return { der, base64: forge.util.encode64(der), bytes: Buffer.from(der, 'binary') }
}

const sharedKeys = forge.pki.rsa.generateKeyPair(1024)
const sharedCert = (() => {
  const cert = forge.pki.createCertificate()
  cert.publicKey = sharedKeys.publicKey
  cert.serialNumber = '01'
  cert.validity.notBefore = new Date(Date.now() - 86_400_000)
  cert.validity.notAfter = new Date(Date.now() + 365 * 86_400_000)
  const attrs = [{ name: 'commonName', value: 'PBKDF2 Parity Test Cert' }]
  cert.setSubject(attrs)
  cert.setIssuer(attrs)
  cert.sign(sharedKeys.privateKey, forge.md.sha256.create())
  return cert
})()

describe('withNativeForgePbkdf2', () => {
  it('produces bit-identical key and cert extraction across PBES2 SHA-1/SHA-256/SHA-384/SHA-512 P12s vs unpatched node-forge', () => {
    const expectedKeyPem = forge.pki.privateKeyToPem(sharedKeys.privateKey)
    const expectedCertPem = forge.pki.certificateToPem(sharedCert)

    for (const prfAlgorithm of ['sha1', 'sha256', 'sha384', 'sha512'] as const) {
      const password = `pass-${prfAlgorithm}-123!`
      const fixture = buildSyntheticPbes2P12({
        password,
        prfAlgorithm,
        count: 1024,
        friendlyName: `alias-${prfAlgorithm}`,
        keys: sharedKeys,
        cert: sharedCert,
      })

      // Unpatched node-forge pure-JS reference
      const unpatched = forge.pkcs12.pkcs12FromAsn1(forge.asn1.fromDer(fixture.der), password)
      const unpatchedKey = unpatched.getBags({ bagType: forge.pki.oids.pkcs8ShroudedKeyBag })[forge.pki.oids.pkcs8ShroudedKeyBag]?.[0]?.key
      const unpatchedCert = unpatched.getBags({ bagType: forge.pki.oids.certBag })[forge.pki.oids.certBag]?.[0]?.cert

      // Native-accelerated path
      const accelerated = withNativeForgePbkdf2(() =>
        forge.pkcs12.pkcs12FromAsn1(forge.asn1.fromDer(fixture.der), password),
      )
      const acceleratedKey = accelerated.getBags({ bagType: forge.pki.oids.pkcs8ShroudedKeyBag })[forge.pki.oids.pkcs8ShroudedKeyBag]?.[0]?.key
      const acceleratedCert = accelerated.getBags({ bagType: forge.pki.oids.certBag })[forge.pki.oids.certBag]?.[0]?.cert

      expect(unpatchedKey).toBeDefined()
      expect(acceleratedKey).toBeDefined()
      expect(forge.pki.privateKeyToPem(acceleratedKey!)).toBe(forge.pki.privateKeyToPem(unpatchedKey!))
      expect(forge.pki.privateKeyToPem(acceleratedKey!)).toBe(expectedKeyPem)
      expect(forge.pki.certificateToPem(acceleratedCert!)).toBe(forge.pki.certificateToPem(unpatchedCert!))
      expect(forge.pki.certificateToPem(acceleratedCert!)).toBe(expectedCertPem)

      // Verify CLI consumers work identically on the PBES2 fixture
      const opened = openP12(fixture.base64, password)
      expect(forge.pki.certificateToPem(opened.cert)).toBe(expectedCertPem)
      expect(tryUnlockPrivateKey(fixture.bytes, password)).toEqual({ ok: true })
      expect(listKeystoreAliases(fixture.bytes, password)).toEqual({ ok: true, aliases: [`alias-${prfAlgorithm}`] })
    }
  })
})
