import forge from 'node-forge'
import { exportPKCS8, generateKeyPair, jwtVerify } from 'jose'
import { describe, expect, it } from 'vitest'
import { generateAndroidKeystore, keystoreSha256FromStored } from '../supabase/functions/_backend/public/build/android_signing.ts'
import {
  ascClient,
  ascToken,
  certificateFromP12,
  certificateFingerprint,
  createP12,
  generateSigningKey,
  p8Pem,
  registerDevice,
  replaceProfile,
  teamIdFromCertificate,
} from '../supabase/functions/_backend/public/build/apple_connect.ts'
import { parseBranch, parseRepository, verifyGithubAccess } from '../supabase/functions/_backend/public/build/code_sync.ts'
import { buildInstallManifest, formatIosDistribution } from '../supabase/functions/_backend/public/build/install.ts'
import { buildConfigWithIosDistribution } from '../supabase/functions/_backend/public/build/request.ts'
import { buildRegistrationMobileconfig, parseDeviceAttributes } from '../supabase/functions/_backend/public/build/ios_devices.ts'
import { appMonogram, formatPhoneTimestamp, formatTimeRemaining, isSafeExternalIconUrl, PHONE_PAGE_CONTENT_SECURITY_POLICY, phonePageResponse, renderPhonePage, resolveAppIconUrl } from '../supabase/functions/_backend/public/build/phone_page.ts'
import { isSecretBodyRoute, redactSensitiveUrl } from '../supabase/functions/_backend/utils/sensitive_url.ts'
import { createSignedLinkToken, verifySignedLinkToken } from '../supabase/functions/_backend/utils/signed_link.ts'

const SECRET = 'x'.repeat(40)

describe('signed phone links', () => {
  it('verifies its own purpose only, and expires', async () => {
    const now = 1_800_000_000
    const token = await createSignedLinkToken(SECRET, 'build_install', { app_id: 'com.example.app', job_id: 'job_1' }, now + 60)
    const ok = await verifySignedLinkToken<{ app_id: string }>(SECRET, 'build_install', token, now)
    expect(ok).toMatchObject({ ok: true, claims: { app_id: 'com.example.app', purpose: 'build_install' } })
    expect(await verifySignedLinkToken(SECRET, 'ios_device_registration', token, now)).toEqual({ ok: false, reason: 'invalid' })
    expect(await verifySignedLinkToken(SECRET, 'build_install', token, now + 61)).toEqual({ ok: false, reason: 'expired' })
    expect(await verifySignedLinkToken(`${SECRET}y`, 'build_install', token, now)).toEqual({ ok: false, reason: 'invalid' })
    const [payload, signature] = token.split('.')
    const forged = `${btoa(JSON.stringify({ app_id: 'other', job_id: 'job_1', purpose: 'build_install', exp: now + 60 })).replace(/=+$/, '')}.${signature}`
    expect(payload).not.toBe(forged.split('.')[0])
    expect(await verifySignedLinkToken(SECRET, 'build_install', forged, now)).toEqual({ ok: false, reason: 'invalid' })
  })
})

describe('iPhone registration profile', () => {
  it('asks iOS for the UDID and posts it to the callback', () => {
    const xml = buildRegistrationMobileconfig({ callbackUrl: 'https://api.capgo.app/build/ios/register/a.b/callback', appName: 'My <App>', payloadUuid: 'UUID-1' })
    expect(xml).toContain('<string>Profile Service</string>')
    expect(xml).toContain('<string>https://api.capgo.app/build/ios/register/a.b/callback</string>')
    expect(xml).toContain('<string>UDID</string>')
    expect(xml).toContain('My &lt;App&gt;')
  })

  it('reads the device attributes out of the signed body iOS posts', () => {
    const plist = `<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0"><dict>
<key>DEVICE_NAME</key><string>Martin’s iPhone &amp; co</string>
<key>PRODUCT</key><string>iPhone16,1</string>
<key>UDID</key><string>00008110-000a1b2c3d4e5f60</string>
<key>VERSION</key><string>22B83</string>
</dict></plist>`
    const plistBytes = new TextEncoder().encode(plist)
    // CMS envelope: binary bytes before and after the clear plist content.
    const body = new Uint8Array([0x30, 0x82, 0x0B, 0x15, 0x06, 0x09, ...plistBytes, 0xA0, 0x82, 0x03, 0xFF])
    expect(parseDeviceAttributes(body)).toEqual({
      udid: '00008110-000A1B2C3D4E5F60',
      product: 'iPhone16,1',
      version: '22B83',
      deviceName: 'Martin’s iPhone & co',
    })
    expect(parseDeviceAttributes(new TextEncoder().encode(plist.replace('00008110-000a1b2c3d4e5f60', '"><script>')))).toBeNull()
    expect(parseDeviceAttributes(new Uint8Array([1, 2, 3]))).toBeNull()
  })
})

describe('install page', () => {
  it('builds an over-the-air manifest with escaped values and optional icon assets', () => {
    const xml = buildInstallManifest({ ipaUrl: 'https://builder.capgo.app/builder_download_direct_artefact/t?x=1&y=2', bundleId: 'com.example.app', title: 'A & B' })
    expect(xml).toContain('<string>software-package</string>')
    expect(xml).toContain('t?x=1&amp;y=2')
    expect(xml).toContain('<string>A &amp; B</string>')
    expect(xml).not.toContain('<string>display-image</string>')

    const withIcon = buildInstallManifest({
      ipaUrl: 'https://builder.capgo.app/builder_download_direct_artefact/t',
      bundleId: 'com.example.app',
      title: 'Demo',
      iconUrl: 'https://api.capgo.app/build/install/tok/icon?v=1&s=2',
    })
    expect(withIcon).toContain('<string>display-image</string>')
    expect(withIcon).toContain('<string>full-size-image</string>')
    expect(withIcon).toContain('https://api.capgo.app/build/install/tok/icon?v=1&amp;s=2')
  })

  it('does not fabricate an iOS distribution when none was stored on the build', () => {
    expect(formatIosDistribution('ad_hoc')).toBe('Ad Hoc')
    expect(formatIosDistribution('development')).toBe('Development')
    expect(formatIosDistribution('enterprise')).toBe('Enterprise')
    expect(formatIosDistribution('app_store')).toBe('App Store')
    expect(formatIosDistribution('unsigned')).toBe('Unsigned')
    expect(formatIosDistribution(null)).toBeNull()
    expect(formatIosDistribution(undefined)).toBeNull()
    expect(formatIosDistribution('unknown')).toBeNull()
  })

  it('persists resolved build_options.iosDistribution onto build_config for iOS builds', () => {
    expect(buildConfigWithIosDistribution({}, 'ios', { iosDistribution: 'unsigned' })).toEqual({
      iosDistribution: 'unsigned',
    })
    expect(buildConfigWithIosDistribution({ scheme: 'App' }, 'ios', { iosDistribution: 'ad_hoc' })).toEqual({
      scheme: 'App',
      iosDistribution: 'ad_hoc',
    })
    expect(buildConfigWithIosDistribution({ flavor: 'prod' }, 'android', { iosDistribution: 'unsigned' })).toEqual({
      flavor: 'prod',
    })
    expect(buildConfigWithIosDistribution({ scheme: 'App' }, 'ios', {})).toEqual({
      scheme: 'App',
    })
  })

  it('escapes page content across app header, details, actions, and steps', () => {
    const html = renderPhonePage({
      title: '<x>',
      badge: '<badge>',
      app: {
        name: 'Acme <App>',
        subtitle: 'com.example.<app>',
        iconUrl: 'https://api.capgo.app/build/install/tok/icon?a=1&b=2',
        badges: ['iOS · <AdHoc>'],
      },
      heading: '"h"',
      intro: 'Install <b>now</b>',
      details: [{ label: 'Build <ID>', value: 'job_<1>', mono: true }],
      actions: [{ label: 'Install', href: 'itms-services://?action=download-manifest&url=https%3A%2F%2Fa', icon: 'download' }],
      stepsTitle: 'Steps <1>',
      steps: ['Open in <Safari>'],
      note: 'Note & info',
      footer: 'Footer <end>',
    })
    expect(html).toContain('&lt;x&gt;')
    expect(html).toContain('&lt;badge&gt;')
    expect(html).toContain('Acme &lt;App&gt;')
    expect(html).toContain('com.example.&lt;app&gt;')
    expect(html).toContain('src="https://api.capgo.app/build/install/tok/icon?a=1&amp;b=2"')
    expect(html).toContain('iOS · &lt;AdHoc&gt;')
    expect(html).toContain('&quot;h&quot;')
    expect(html).toContain('job_&lt;1&gt;')
    expect(html).toContain('href="itms-services://?action=download-manifest&amp;url=https%3A%2F%2Fa"')
    expect(html).toContain('Open in &lt;Safari&gt;')
    expect(html).toContain('Note &amp; info')
    expect(html).not.toContain('<script')

    const monogramHtml = renderPhonePage({
      title: 'Fallback',
      app: { name: 'Acme Field', subtitle: 'com.example.acmefield', iconUrl: null },
      heading: 'Ready',
      details: [
        { label: 'Platform', value: 'iOS (.ipa)' },
        { label: 'Build Mode', value: 'Release' },
        { label: 'Expires', value: 'Dec 15 (in 7 days)' },
        { label: 'Build ID', value: 'job_1', mono: true, full: true },
      ],
    })
    expect(monogramHtml).toContain('>AF</div>')
    expect(monogramHtml).not.toContain('<img ')
    // 3 half-width items + 1 explicit full item -> the odd 3rd item spans full width too.
    expect(monogramHtml).toContain('<div class="detail-cell"><span class="detail-label">Platform</span>')
    expect(monogramHtml).toContain('<div class="detail-cell full"><span class="detail-label">Expires</span>')
    expect(monogramHtml).toContain('<div class="detail-cell full"><span class="detail-label">Build ID</span>')

    const response = phonePageResponse({ title: 'Test', heading: 'Test' })
    expect(response.headers.get('content-security-policy')).toBe(PHONE_PAGE_CONTENT_SECURITY_POLICY)
    expect(response.headers.get('x-content-type-options')).toBe('nosniff')
  })

  it('formats monograms, timestamps, remaining time, and resolves safe app icon URLs', () => {
    expect(appMonogram('Acme Field')).toBe('AF')
    expect(appMonogram('com.example.acmefield')).toBe('AC')
    expect(appMonogram('Capgo')).toBe('CA')
    expect(formatPhoneTimestamp('2026-12-08T01:24:00Z')).toBe('Dec 8, 2026 · 01:24 UTC')
    expect(formatPhoneTimestamp('not-a-date')).toBeNull()
    expect(formatTimeRemaining(1_800_000_000 + 7 * 86400, 1_800_000_000_000)).toBe('in 7 days')
    expect(formatTimeRemaining(1_800_000_000 + 3 * 3600, 1_800_000_000_000)).toBe('in 3 hours')
    expect(formatTimeRemaining(1_800_000_000 + 15 * 60, 1_800_000_000_000)).toBe('in 15 min')
    expect(formatTimeRemaining(1_800_000_000 - 10, 1_800_000_000_000)).toBeNull()

    expect(isSafeExternalIconUrl('https://is1-ssl.mzstatic.com/image/icon.png')).toBe(true)
    expect(isSafeExternalIconUrl('http://example.com/icon.png')).toBe(false)
    expect(isSafeExternalIconUrl('javascript:alert(1)')).toBe(false)
    expect(isSafeExternalIconUrl('https://user:pass@example.com/icon.png')).toBe(false)
    expect(isSafeExternalIconUrl('https://evil.example/storage/v1/object/public/images/org/o/a/icon.png')).toBe(false)

    const mockCtx = { env: { SUPABASE_URL: 'https://sb.example.test' } } as never
    expect(resolveAppIconUrl(mockCtx, 'org/org-1/com.example.app/icon.png', { orgId: 'org-1', appId: 'com.example.app' }, 'https://api.capgo.app/build/install/tok/icon'))
      .toBe('https://api.capgo.app/build/install/tok/icon')
    expect(resolveAppIconUrl(mockCtx, 'org/other-org/com.example.app/icon.png', { orgId: 'org-1', appId: 'com.example.app' }, 'https://api.capgo.app/build/install/tok/icon'))
      .toBeNull()
    expect(resolveAppIconUrl(mockCtx, 'https://is1-ssl.mzstatic.com/image/icon.png', { orgId: 'org-1', appId: 'com.example.app' }, 'https://api.capgo.app/build/install/tok/icon'))
      .toBe('https://is1-ssl.mzstatic.com/image/icon.png')
    expect(resolveAppIconUrl(mockCtx, 'https://evil.example/storage/v1/object/public/images/org/org-1/com.example.app/icon.png', { orgId: 'org-1', appId: 'com.example.app' }, 'https://api.capgo.app/build/install/tok/icon'))
      .toBeNull()
  })
})

describe('code sync repository', () => {
  it('parses GitHub repository forms', () => {
    expect(parseRepository('octo/app')).toBe('octo/app')
    expect(parseRepository('https://github.com/octo/app.git')).toBe('octo/app')
    expect(parseRepository('git@github.com:octo/app.git')).toBe('octo/app')
    expect(parseRepository('https://gitlab.com/octo/app')).toBeNull()
    expect(parseRepository('octo/../app')).toBeNull()
    expect(parseRepository('octo/app; rm -rf /')).toBeNull()
    expect(parseBranch(undefined)).toBe('main')
    expect(parseBranch('feature/x')).toBe('feature/x')
    expect(parseBranch('-x')).toBeNull()
    expect(parseBranch('release.')).toBeNull()
    expect(parseBranch('/main')).toBeNull()
    expect(parseBranch('feature//login')).toBeNull()
    expect(parseBranch('feature.lock/login')).toBeNull()
    expect(parseBranch('.hidden')).toBeNull()
    expect(parseBranch('@')).toBeNull()
  })

  it('redacts signed phone link tokens in URLs and treats code-sync as a secret body route', () => {
    expect(redactSensitiveUrl('https://api.capgo.app/build/ios/register/secret.sig/callback')).toBe('https://api.capgo.app/build/ios/register/[redacted]/callback')
    expect(redactSensitiveUrl('https://api.capgo.app/build/ios/register/secret.sig/icon')).toBe('https://api.capgo.app/build/ios/register/[redacted]/icon')
    expect(redactSensitiveUrl('https://api.capgo.app/build/install/secret.sig/manifest.plist')).toBe('https://api.capgo.app/build/install/[redacted]/manifest.plist')
    expect(redactSensitiveUrl('https://api.capgo.app/build/install/secret.sig/icon')).toBe('https://api.capgo.app/build/install/[redacted]/icon')
    expect(isSecretBodyRoute('https://api.capgo.app/build/code-sync/session')).toBe(true)
  })

  it('checks push access and creates a missing private repository', async () => {
    const calls: Array<{ url: string, method: string, body?: string }> = []
    const fetchImpl = async (url: string, init?: RequestInit) => {
      calls.push({ url, method: init?.method ?? 'GET', body: init?.body as string | undefined })
      if (url.endsWith('/user'))
        return Response.json({ login: 'octo' })
      if (url.endsWith('/repos/octo/app'))
        return new Response('{}', { status: 404 })
      if (url.endsWith('/user/repos'))
        return Response.json({ full_name: 'octo/app' }, { status: 201 })
      return new Response('{}', { status: 500 })
    }
    const result = await verifyGithubAccess({ token: 'ghp_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', repository: 'octo/app', create: true, fetchImpl })
    expect(result).toEqual({ login: 'octo', created: true })
    expect(JSON.parse(calls.at(-1)!.body!)).toMatchObject({ name: 'app', private: true })

    const readOnly = async (url: string) => url.endsWith('/user') ? Response.json({ login: 'octo' }) : Response.json({ permissions: { push: false } })
    await expect(verifyGithubAccess({ token: 'ghp_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', repository: 'octo/app', create: false, fetchImpl: readOnly })).rejects.toMatchObject({ status: 400 })
  })
})

describe('App Store Connect signing helpers', () => {
  it('signs an ES256 token Apple accepts from the base64 .p8', async () => {
    const { privateKey, publicKey } = await generateKeyPair('ES256', { extractable: true })
    const pem = await exportPKCS8(privateKey)
    expect(p8Pem(btoa(pem))).toBe(pem.trim())
    const token = await ascToken({ keyId: 'KEY123', issuerId: 'issuer-uuid', keyContent: btoa(pem) }, 1_800_000_000)
    const { payload, protectedHeader } = await jwtVerify(token, publicKey, { currentDate: new Date(1_800_000_100_000) })
    expect(protectedHeader).toMatchObject({ alg: 'ES256', kid: 'KEY123', typ: 'JWT' })
    expect(payload).toMatchObject({ iss: 'issuer-uuid', aud: 'appstoreconnect-v1', exp: 1_800_000_000 + 900 })
    expect(() => p8Pem('bm90IGEga2V5')).toThrow()
  })

  it('creates a CSR and a .p12 that opens with its password and matches the certificate', async () => {
    const { csrPem, privateKeyPem } = await generateSigningKey()
    const csr = forge.pki.certificationRequestFromPem(csrPem)
    expect(csr.verify()).toBe(true)
    // Stand-in for Apple's certificate: self-signed from the same key, with the team in the OU.
    const key = forge.pki.privateKeyFromPem(privateKeyPem) as forge.pki.rsa.PrivateKey
    const cert = forge.pki.createCertificate()
    cert.publicKey = csr.publicKey!
    cert.serialNumber = '01'
    cert.validity.notBefore = new Date(0)
    cert.validity.notAfter = new Date(4_000_000_000_000)
    cert.setSubject([{ name: 'commonName', value: 'Apple Distribution: Example' }, { shortName: 'OU', value: 'ABCDE12345' }])
    cert.setIssuer(cert.subject.attributes)
    cert.sign(key, forge.md.sha256.create())
    const certBase64 = forge.util.encode64(forge.asn1.toDer(forge.pki.certificateToAsn1(cert)).getBytes())

    const p12 = createP12(certBase64, privateKeyPem, 'secret-pass')
    const fromP12 = certificateFromP12(p12, 'secret-pass')
    expect(await certificateFingerprint(fromP12)).toBe(await certificateFingerprint(certBase64))
    expect(() => certificateFromP12(p12, 'wrong')).toThrow()
    expect(teamIdFromCertificate(certBase64)).toBe('ABCDE12345')
  })

  it('re-enables an existing device and creates a new one otherwise', async () => {
    const calls: Array<{ path: string, method: string, body?: any }> = []
    let existing = true
    const fetchImpl = async (url: string, init?: RequestInit) => {
      const path = url.replace('https://api.appstoreconnect.apple.com/v1', '')
      calls.push({ path, method: init?.method ?? 'GET', body: init?.body ? JSON.parse(init.body as string) : undefined })
      if (path.startsWith('/devices?'))
        return Response.json({ data: existing ? [{ id: 'D1', attributes: { udid: 'U1', name: 'Old', status: 'DISABLED' } }] : [] })
      if (path === '/devices/D1')
        return Response.json({ data: { id: 'D1' } })
      if (path === '/devices')
        return Response.json({ data: { id: 'D2', attributes: { udid: 'U2', name: 'Ann s iPhone', status: 'ENABLED' } } }, { status: 201 })
      return new Response('{}', { status: 500 })
    }
    const asc = ascClient('token', fetchImpl)
    expect(await registerDevice(asc, 'U1', 'x')).toMatchObject({ id: 'D1', status: 'ENABLED' })
    expect(calls[1]).toMatchObject({ path: '/devices/D1', method: 'PATCH' })
    existing = false
    expect(await registerDevice(asc, 'U2', 'Ann’s iPhone 🎉')).toMatchObject({ id: 'D2' })
    expect(calls.at(-1)!.body.data.attributes).toEqual({ name: 'Ann s iPhone', udid: 'U2', platform: 'IOS' })
  })

  it('replaces the Capgo Ad Hoc profile with every registered device', async () => {
    const calls: Array<{ path: string, method: string, body?: any }> = []
    const fetchImpl = async (url: string, init?: RequestInit) => {
      const path = url.replace('https://api.appstoreconnect.apple.com/v1', '')
      calls.push({ path, method: init?.method ?? 'GET', body: init?.body ? JSON.parse(init.body as string) : undefined })
      if (path.startsWith('/profiles?'))
        return Response.json({ data: [{ id: 'P_OLD', attributes: { name: 'Capgo com.example.app AdHoc' } }, { id: 'P_OTHER', attributes: { name: 'Mine' } }] })
      if (path === '/profiles/P_OLD')
        return new Response(null, { status: 204 })
      if (path === '/profiles')
        return Response.json({ data: { id: 'P_NEW', attributes: { name: 'Capgo com.example.app AdHoc', profileContent: 'BASE64', expirationDate: '2027-12-01' } } }, { status: 201 })
      return new Response('{}', { status: 500 })
    }
    const profile = await replaceProfile(ascClient('token', fetchImpl), { bundleIdResourceId: 'B1', bundleId: 'com.example.app', certificateId: 'C1', type: 'IOS_APP_ADHOC', deviceIds: ['D1', 'D2'] })
    expect(profile).toEqual({ id: 'P_NEW', name: 'Capgo com.example.app AdHoc', content: 'BASE64', expirationDate: '2027-12-01' })
    expect(calls.filter(call => call.method === 'DELETE').map(call => call.path)).toEqual(['/profiles/P_OLD'])
    const created = calls.at(-1)!.body.data
    expect(created.attributes).toEqual({ name: 'Capgo com.example.app AdHoc', profileType: 'IOS_APP_ADHOC' })
    expect(created.relationships.devices.data).toEqual([{ type: 'devices', id: 'D1' }, { type: 'devices', id: 'D2' }])
  })
})

describe('Android keystore', () => {
  it('generates a PKCS#12 keystore with the capgo alias that opens with its password', async () => {
    const keystore = await generateAndroidKeystore('com.example.app', new Date('2026-12-04T00:00:00Z'))
    expect(keystore.alias).toBe('capgo')
    expect(keystore.sha256).toMatch(/^([0-9A-F]{2}:){31}[0-9A-F]{2}$/)
    const p12 = forge.pkcs12.pkcs12FromAsn1(forge.asn1.fromDer(forge.util.decode64(keystore.keystoreBase64)), false, keystore.password)
    const keyBags = p12.getBags({ bagType: forge.pki.oids.pkcs8ShroudedKeyBag! })[forge.pki.oids.pkcs8ShroudedKeyBag!]!
    expect(keyBags[0]!.attributes.friendlyName).toEqual(['capgo'])
    const cert = p12.getBags({ bagType: forge.pki.oids.certBag! })[forge.pki.oids.certBag!]![0]!.cert!
    expect(cert.subject.getField('CN').value).toBe('com.example.app')
    expect(cert.validity.notAfter.getUTCFullYear()).toBe(2056)
    expect(keystoreSha256FromStored({
      ANDROID_KEYSTORE_FILE: keystore.keystoreBase64,
      KEYSTORE_STORE_PASSWORD: keystore.password,
    })).toBe(keystore.sha256)
    expect(keystoreSha256FromStored({ ANDROID_KEYSTORE_FILE: keystore.keystoreBase64, KEYSTORE_STORE_PASSWORD: 'wrong' })).toBeNull()
  })
})
