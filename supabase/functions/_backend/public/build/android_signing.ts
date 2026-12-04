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

/** Best-effort SHA-256 fingerprint of a stored PKCS#12 keystore (null for JKS or unreadable stores). */
export function keystoreSha256FromStored(stored: Record<string, string> | null | undefined): string | null {
  const raw = stored?.ANDROID_KEYSTORE_FILE
  if (!raw)
    return null
  const passwords = [stored.KEYSTORE_STORE_PASSWORD, stored.KEYSTORE_KEY_PASSWORD, ''].filter((value): value is string => typeof value === 'string')
  for (const password of new Set(passwords)) {
    try {
      const p12 = forge.pkcs12.pkcs12FromAsn1(forge.asn1.fromDer(forge.util.decode64(raw)), false, password)
      const bags = p12.getBags({ bagType: forge.pki.oids.certBag! })[forge.pki.oids.certBag!] ?? []
      const cert = bags.find(bag => bag.cert)?.cert
      if (cert)
        return fingerprint(cert)
    }
    catch {
      // Try next password or fall back to null.
    }
  }
  return null
}

function isCredentialsRaceError(error: unknown): boolean {
  if (!error || typeof error !== 'object')
    return false
  const status = (error as { status?: unknown }).status
  const code = (error as { cause?: { error?: unknown } }).cause?.error
  return status === 409 && (code === 'build_credentials_key_exists' || code === 'build_credentials_conflict')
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

export interface AndroidSigningResult {
  app_id: string
  created: boolean
  alias: string | null
  sha256: string | null
}

/** Ensures the app has an Android keystore without letting concurrent initializations overwrite each other. */
export async function setupAndroidSigning(c: Context, appId: string, actor: AuditActor): Promise<AndroidSigningResult> {
  const stored = await loadStoredBuildCredentials(c, appId, 'android')
  if (stored?.ANDROID_KEYSTORE_FILE) {
    return {
      app_id: appId,
      created: false,
      alias: stored.KEYSTORE_KEY_ALIAS ?? null,
      sha256: keystoreSha256FromStored(stored),
    }
  }
  const keystore = await generateAndroidKeystore(appId)
  // Up to 2 attempts: a conflict from an unrelated concurrent write (e.g. PLAY_CONFIG_JSON) retries
  // once; a conflict where another caller already created the keystore returns that winning key.
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      await storeBuildCredentials(c, {
        appId,
        platform: 'android',
        mode: 'merge',
        onlyIfKeyAbsent: 'ANDROID_KEYSTORE_FILE',
        incoming: {
          ANDROID_KEYSTORE_FILE: keystore.keystoreBase64,
          KEYSTORE_KEY_ALIAS: keystore.alias,
          KEYSTORE_KEY_PASSWORD: keystore.password,
          KEYSTORE_STORE_PASSWORD: keystore.password,
        },
        actor,
      })
      cloudlog({ requestId: c.get('requestId'), message: 'Android keystore generated', app_id: appId })
      return { app_id: appId, created: true, alias: keystore.alias, sha256: keystore.sha256 }
    }
    catch (error) {
      if (!isCredentialsRaceError(error))
        throw error
      const latest = await loadStoredBuildCredentials(c, appId, 'android')
      if (latest?.ANDROID_KEYSTORE_FILE) {
        return {
          app_id: appId,
          created: false,
          alias: latest.KEYSTORE_KEY_ALIAS ?? null,
          sha256: keystoreSha256FromStored(latest),
        }
      }
      if (attempt === 1)
        throw error
    }
  }
  throw new Error('unreachable')
}

/** POST /build/android/signing (app.update_settings): body { app_id }. */
export async function setupAndroidSigningRoute(c: Context, actor: AuditActor, body: Record<string, unknown>): Promise<Response> {
  const appId = typeof body.app_id === 'string' ? body.app_id.trim() : ''
  if (!appId)
    quickError(400, 'missing_parameter', 'app_id is required', {}, undefined, { alert: false })
  await requireAppPermission(c, 'app.update_settings', appId)
  return c.json(await setupAndroidSigning(c, appId, actor))
}
