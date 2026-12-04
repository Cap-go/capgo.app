import type { Context } from 'hono'
import type { AuditActor } from './credentials.ts'
import forge from 'node-forge'
import { quickError } from '../../utils/hono.ts'
import { cloudlog } from '../../utils/logging.ts'
import { generateRsaPrivateKey, randomP12Password } from './apple_connect.ts'
import { loadStoredBuildCredentials, requireAppPermission, storeBuildCredentials } from './credentials.ts'

/**
 * Android signing without a computer: every Android cloud build (debug included) is signed
 * with the app's keystore. When none is saved, Capgo generates one (PKCS#12, RSA 2048, valid
 * 30 years) and stores it encrypted with the app's build credentials. It never leaves Capgo.
 */

export const ANDROID_KEY_ALIAS = 'capgo'

export interface GeneratedKeystore {
  keystoreBase64: string
  alias: string
  password: string
  sha256: string
}

function fingerprint(cert: forge.pki.Certificate): string {
  const der = forge.asn1.toDer(forge.pki.certificateToAsn1(cert)).getBytes()
  const md = forge.md.sha256.create()
  md.update(der)
  return md.digest().toHex().toUpperCase().match(/../g)!.join(':')
}

export async function generateAndroidKeystore(appId: string, now = new Date()): Promise<GeneratedKeystore> {
  const privateKey = await generateRsaPrivateKey()
  const cert = forge.pki.createCertificate()
  cert.publicKey = forge.pki.setRsaPublicKey(privateKey.n, privateKey.e)
  cert.serialNumber = `01${forge.util.bytesToHex(forge.random.getBytesSync(15))}`
  cert.validity.notBefore = now
  cert.validity.notAfter = new Date(now.getTime() + 30 * 365 * 24 * 60 * 60 * 1000)
  const subject = [{ name: 'commonName', value: appId.slice(0, 64) }, { name: 'organizationName', value: 'Capgo build' }]
  cert.setSubject(subject)
  cert.setIssuer(subject)
  cert.sign(privateKey, forge.md.sha256.create())
  const password = randomP12Password()
  const p12 = forge.pkcs12.toPkcs12Asn1(privateKey, [cert], password, { algorithm: '3des', friendlyName: ANDROID_KEY_ALIAS })
  return {
    keystoreBase64: forge.util.encode64(forge.asn1.toDer(p12).getBytes()),
    alias: ANDROID_KEY_ALIAS,
    password,
    sha256: fingerprint(cert),
  }
}

/** POST /build/android/signing (app.update_settings): body { app_id }. */
export async function setupAndroidSigningRoute(c: Context, actor: AuditActor, body: Record<string, unknown>): Promise<Response> {
  const appId = typeof body.app_id === 'string' ? body.app_id.trim() : ''
  if (!appId)
    quickError(400, 'missing_parameter', 'app_id is required', {}, undefined, { alert: false })
  await requireAppPermission(c, 'app.update_settings', appId)
  const stored = await loadStoredBuildCredentials(c, appId, 'android')
  if (stored?.ANDROID_KEYSTORE_FILE) {
    return c.json({ app_id: appId, created: false, alias: stored.KEYSTORE_KEY_ALIAS ?? null, sha256: null })
  }
  const keystore = await generateAndroidKeystore(appId)
  await storeBuildCredentials(c, {
    appId,
    platform: 'android',
    mode: 'merge',
    incoming: {
      ANDROID_KEYSTORE_FILE: keystore.keystoreBase64,
      KEYSTORE_KEY_ALIAS: keystore.alias,
      KEYSTORE_KEY_PASSWORD: keystore.password,
      KEYSTORE_STORE_PASSWORD: keystore.password,
    },
    actor,
  })
  cloudlog({ requestId: c.get('requestId'), message: 'Android keystore generated', app_id: appId })
  return c.json({ app_id: appId, created: true, alias: keystore.alias, sha256: keystore.sha256 })
}
