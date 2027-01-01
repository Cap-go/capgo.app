import { Buffer } from 'node:buffer'
import { describe, expect, it } from 'bun:test'
import forge from 'node-forge'
import { withNativeForgePbkdf2 } from '../src/build/forge-pbkdf2'
import { listKeystoreAliases, tryUnlockPrivateKey } from '../src/build/onboarding/android/keystore'
import { keystoreOpens } from '../src/build/prescan/checks/android-keystore'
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

  it('opens PBES2 PKCS#12 keystores via android/keystore-opens prescan check', async () => {
    const fixture = buildSyntheticPbes2P12({
      password: 'android-pbes2-password',
      prfAlgorithm: 'sha256',
      count: 1024,
      friendlyName: 'upload',
      keys: sharedKeys,
      cert: sharedCert,
    })

    const findings = await keystoreOpens.run({
      appId: 'com.demo.app',
      platform: 'android',
      hostPlatform: 'darwin',
      projectDir: '/tmp',
      credentials: {
        ANDROID_KEYSTORE_FILE: fixture.base64,
        KEYSTORE_STORE_PASSWORD: 'android-pbes2-password',
        KEYSTORE_KEY_ALIAS: 'upload',
      },
    })
    expect(findings).toEqual([])
  })

  it('matches raw forge.pkcs5.pbkdf2 output bit-for-bit across MessageDigest objects, empty/non-ASCII inputs, and multi-block dkLen', () => {
    const cases: Array<{ password: string, salt: string, iterations: number, dkLen: number, md: () => forge.md.MessageDigest }> = [
      { password: 'secret', salt: '\x01\x02\x03\x04\x05\x06\x07\x08', iterations: 64, dkLen: 32, md: () => forge.md.sha1.create() },
      { password: '', salt: 'salt-bytes', iterations: 32, dkLen: 48, md: () => forge.md.sha256.create() },
      { password: 'p\u00e9ss\u00ffword', salt: '\x00\xff\x80\x7f', iterations: 32, dkLen: 64, md: () => forge.md.sha384.create() },
      { password: 'long-key', salt: 's', iterations: 16, dkLen: 96, md: () => forge.md.sha512.create() },
      { password: '密码', salt: 'salt-bytes', iterations: 32, dkLen: 32, md: () => forge.md.sha256.create() },
      { password: 'пароль', salt: '\x01\x02\x03\x04', iterations: 32, dkLen: 32, md: () => forge.md.sha1.create() },
      { password: 'ascii-pw', salt: 'salt-密码', iterations: 32, dkLen: 32, md: () => forge.md.sha256.create() },
    ]

    for (const tc of cases) {
      const expected = forge.pkcs5.pbkdf2(tc.password, tc.salt, tc.iterations, tc.dkLen, tc.md())
      const actual = withNativeForgePbkdf2(() =>
        forge.pkcs5.pbkdf2(tc.password, tc.salt, tc.iterations, tc.dkLen, tc.md()),
      )
      expect(actual).toBe(expected)
    }
  })

  it('opens AES-256 P12s encrypted by unpatched node-forge with non-Latin-1 passwords (> U+00FF)', () => {
    const password = '密码-пароль'
    const privateKeyInfo = forge.pki.wrapRsaPrivateKey(forge.pki.privateKeyToAsn1(sharedKeys.privateKey))
    // Encrypt with unpatched node-forge directly (no wrapper)
    const epki = forge.pki.encryptPrivateKeyInfo(privateKeyInfo, password, {
      algorithm: 'aes256',
      count: 512,
      prfAlgorithm: 'sha256',
    })
    const keyBag = forge.asn1.create(forge.asn1.Class.UNIVERSAL, forge.asn1.Type.SEQUENCE, true, [
      forge.asn1.create(forge.asn1.Class.UNIVERSAL, forge.asn1.Type.OID, false, forge.asn1.oidToDer(forge.pki.oids.pkcs8ShroudedKeyBag).getBytes()),
      forge.asn1.create(forge.asn1.Class.CONTEXT_SPECIFIC, 0, true, [epki]),
    ])
    const certBag = forge.asn1.create(forge.asn1.Class.UNIVERSAL, forge.asn1.Type.SEQUENCE, true, [
      forge.asn1.create(forge.asn1.Class.UNIVERSAL, forge.asn1.Type.OID, false, forge.asn1.oidToDer(forge.pki.oids.certBag).getBytes()),
      forge.asn1.create(forge.asn1.Class.CONTEXT_SPECIFIC, 0, true, [
        forge.asn1.create(forge.asn1.Class.UNIVERSAL, forge.asn1.Type.SEQUENCE, true, [
          forge.asn1.create(forge.asn1.Class.UNIVERSAL, forge.asn1.Type.OID, false, forge.asn1.oidToDer(forge.pki.oids.x509Certificate).getBytes()),
          forge.asn1.create(forge.asn1.Class.CONTEXT_SPECIFIC, 0, true, [
            forge.asn1.create(forge.asn1.Class.UNIVERSAL, forge.asn1.Type.OCTETSTRING, false, forge.asn1.toDer(forge.pki.certificateToAsn1(sharedCert)).getBytes()),
          ]),
        ]),
      ]),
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
    const opened = openP12(forge.util.encode64(der), password)
    expect(forge.pki.certificateToPem(opened.cert)).toBe(forge.pki.certificateToPem(sharedCert))
  })

  it('falls back to original node-forge for unsupported digests (MD5, SHA-224), async callbacks, and usePureJavaScript', async () => {
    const salt = '12345678'

    // MD5 digest object
    const expectedMd5 = forge.pkcs5.pbkdf2('pw', salt, 16, 16, forge.md.md5.create())
    const actualMd5 = withNativeForgePbkdf2(() =>
      forge.pkcs5.pbkdf2('pw', salt, 16, 16, forge.md.md5.create()),
    )
    expect(actualMd5).toBe(expectedMd5)

    // SHA-224 digest object
    const expectedSha224 = forge.pkcs5.pbkdf2('pw', salt, 16, 28, forge.md.sha512.sha224.create())
    const actualSha224 = withNativeForgePbkdf2(() =>
      forge.pkcs5.pbkdf2('pw', salt, 16, 28, forge.md.sha512.sha224.create()),
    )
    expect(actualSha224).toBe(expectedSha224)

    // Async callback (6-arg with MessageDigest object)
    const expectedSync = forge.pkcs5.pbkdf2('pw', salt, 16, 20, forge.md.sha256.create())
    const asyncKey = await new Promise<string>((resolve, reject) => {
      withNativeForgePbkdf2(() => {
        forge.pkcs5.pbkdf2('pw', salt, 16, 20, forge.md.sha256.create(), (err, derivedKey) => {
          if (err)
            reject(err)
          else
            resolve(derivedKey ?? '')
        })
      })
    })
    expect(asyncKey).toBe(expectedSync)

    // Respects forge.options.usePureJavaScript = true
    const originalUsePureJs = forge.options.usePureJavaScript
    try {
      forge.options.usePureJavaScript = true
      const pureResult = withNativeForgePbkdf2(() =>
        forge.pkcs5.pbkdf2('pw', salt, 16, 20, forge.md.sha256.create()),
      )
      expect(pureResult).toBe(expectedSync)
    }
    finally {
      forge.options.usePureJavaScript = originalUsePureJs
    }
  })

  it('restores original forge.pkcs5.pbkdf2 across nested calls and exceptions', () => {
    const original = forge.pkcs5.pbkdf2

    const result = withNativeForgePbkdf2(() => {
      const outerWrapped = forge.pkcs5.pbkdf2
      expect(outerWrapped).not.toBe(original)

      expect(() => withNativeForgePbkdf2(() => {
        expect(forge.pkcs5.pbkdf2).toBe(outerWrapped)
        throw new Error('inner boom')
      })).toThrow('inner boom')

      // Still patched inside outer scope after inner threw
      expect(forge.pkcs5.pbkdf2).toBe(outerWrapped)
      return 'ok'
    })

    expect(result).toBe('ok')
    expect(forge.pkcs5.pbkdf2).toBe(original)
  })
})
