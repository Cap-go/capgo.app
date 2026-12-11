import { importPKCS8, SignJWT } from 'jose'
import forge from 'node-forge'

/**
 * Server-side App Store Connect client for zero-computer iOS signing: registering iPhones
 * (UDIDs), creating the distribution certificate and the App Store / Ad Hoc provisioning
 * profiles with only the App Store Connect API key the user saved (APPLE_KEY_ID,
 * APPLE_ISSUER_ID, APPLE_KEY_CONTENT). Mirrors cli/src/build/onboarding/apple-api.ts and
 * csr.ts, which do the same from the user's computer.
 */

const ASC_BASE_URL = 'https://api.appstoreconnect.apple.com/v1'
const ASC_TIMEOUT_MS = 20_000

export interface AscApiKey {
  keyId: string
  issuerId: string
  /** Base64 of the .p8 file (how the CLI and console store it) or the PEM itself. */
  keyContent: string
}

export class AscError extends Error {
  readonly status: number
  readonly code?: string
  constructor(status: number, message: string, code?: string) {
    super(message)
    this.name = 'AscError'
    this.status = status
    this.code = code
  }
}

export function p8Pem(keyContent: string): string {
  const trimmed = keyContent.trim()
  if (trimmed.includes('BEGIN PRIVATE KEY'))
    return trimmed
  let decoded = ''
  try {
    decoded = atob(trimmed.replace(/\s+/g, ''))
  }
  catch {
    throw new AscError(400, 'APPLE_KEY_CONTENT is not a .p8 key (expected the PEM or its base64).')
  }
  if (!decoded.includes('BEGIN PRIVATE KEY'))
    throw new AscError(400, 'APPLE_KEY_CONTENT is not a .p8 key (expected the PEM or its base64).')
  return decoded.trim()
}

/** ES256 token for the App Store Connect API (15 minutes, under Apple's 20 minute maximum). */
export async function ascToken(key: AscApiKey, nowSeconds = Math.floor(Date.now() / 1000)): Promise<string> {
  let privateKey: CryptoKey
  try {
    privateKey = await importPKCS8(p8Pem(key.keyContent), 'ES256')
  }
  catch (error) {
    if (error instanceof AscError)
      throw error
    throw new AscError(400, 'APPLE_KEY_CONTENT could not be read as an App Store Connect API key (.p8).')
  }
  return new SignJWT({})
    .setProtectedHeader({ alg: 'ES256', kid: key.keyId, typ: 'JWT' })
    .setIssuer(key.issuerId)
    .setIssuedAt(nowSeconds)
    .setExpirationTime(nowSeconds + 15 * 60)
    .setAudience('appstoreconnect-v1')
    .sign(privateKey)
}

export type AscFetch = (input: string, init?: RequestInit) => Promise<Response>

export interface AscClient {
  request: <T = any>(path: string, init?: RequestInit) => Promise<T>
}

export function ascClient(token: string, fetchImpl: AscFetch = fetch): AscClient {
  return {
    async request(path, init) {
      const response = await fetchImpl(`${ASC_BASE_URL}${path}`, {
        ...init,
        headers: { 'Authorization': `Bearer ${token}`, 'Content-Type': 'application/json', ...(init?.headers ?? {}) },
        signal: AbortSignal.timeout(ASC_TIMEOUT_MS),
      })
      if (response.status === 204)
        return undefined as any
      const text = await response.text()
      let body: any = null
      try {
        body = text ? JSON.parse(text) : null
      }
      catch {
        body = null
      }
      if (!response.ok) {
        const first = body?.errors?.[0]
        const detail = first ? `${first.title ?? ''}${first.detail ? `: ${first.detail}` : ''}`.trim() : `HTTP ${response.status}`
        throw new AscError(response.status, `App Store Connect: ${detail}`, first?.code)
      }
      return body
    },
  }
}

// ─── Devices ───────────────────────────────────────────────────────

export interface AscDevice {
  id: string
  udid: string
  name: string
  status: string
}

function toDevice(raw: any): AscDevice {
  return { id: raw.id, udid: raw.attributes?.udid ?? '', name: raw.attributes?.name ?? '', status: raw.attributes?.status ?? '' }
}

/** Lists iOS devices registered on the Apple team (up to 200; Apple caps iPhones at 100/year). */
export async function listIosDevices(asc: AscClient): Promise<AscDevice[]> {
  const body = await asc.request('/devices?filter[platform]=IOS&limit=200')
  return (body?.data ?? []).map(toDevice)
}

/** Enables a disabled Apple device resource. */
export async function enableDevice(asc: AscClient, deviceId: string): Promise<void> {
  await asc.request(`/devices/${encodeURIComponent(deviceId)}`, {
    method: 'PATCH',
    body: JSON.stringify({ data: { type: 'devices', id: deviceId, attributes: { status: 'ENABLED' } } }),
  })
}

/** Registers an iPhone, or returns the existing registration of that UDID (re-enabling it). */
export async function registerDevice(asc: AscClient, udid: string, name: string): Promise<AscDevice> {
  const variants = [...new Set([udid, udid.toUpperCase(), udid.toLowerCase()])]
  const found = await asc.request(`/devices?filter[udid]=${encodeURIComponent(variants.join(','))}&limit=5`)
  const existing = (found?.data ?? []).find((item: any) => String(item?.attributes?.udid ?? '').toUpperCase() === udid.toUpperCase()) ?? found?.data?.[0]
  if (existing) {
    const device = toDevice(existing)
    if (device.status !== 'ENABLED') {
      await enableDevice(asc, device.id)
      device.status = 'ENABLED'
    }
    return device
  }
  // Apple accepts letters, digits, spaces and a few punctuation marks in device names.
  const safeName = name.replace(/[^\w .'-]+/g, ' ').trim().slice(0, 50) || 'iPhone'
  const created = await asc.request('/devices', {
    method: 'POST',
    body: JSON.stringify({ data: { type: 'devices', attributes: { name: safeName, udid, platform: 'IOS' } } }),
  })
  return toDevice(created.data)
}

// ─── Apps, bundle ids, certificates and profiles ───────────────────

const MAX_LIST_PAGES = 10

function nextAscPath(next: unknown): string | null {
  if (typeof next !== 'string' || !next)
    return null
  if (next.startsWith(`${ASC_BASE_URL}/`))
    return next.slice(ASC_BASE_URL.length)
  if (next.startsWith('/') && !next.startsWith('//'))
    return next
  return null
}

export interface AscApp {
  id: string
  name: string
  bundleId: string
  sku: string
}

async function paginateAsc<T>(asc: AscClient, initialPath: string, extract: (item: any) => T | null): Promise<T[]> {
  const results: T[] = []
  let path: string | null = initialPath
  for (let page = 0; page < MAX_LIST_PAGES && path; page++) {
    const body = await asc.request(path)
    for (const item of body?.data ?? []) {
      const value = extract(item)
      if (value !== null)
        results.push(value)
    }
    path = nextAscPath(body?.links?.next)
  }
  if (path)
    throw new AscError(502, `App Store Connect returned more than ${MAX_LIST_PAGES} pages; listing is incomplete.`, 'PAGINATION_LIMIT_EXCEEDED')
  return results
}

/** Lists every App Store Connect app visible to the API key (bounded pagination). */
export async function listApps(asc: AscClient): Promise<AscApp[]> {
  return paginateAsc(asc, '/apps?limit=200', (item) => {
    const bundleId = item?.attributes?.bundleId
    if (typeof bundleId !== 'string' || !bundleId)
      return null
    return {
      id: String(item.id ?? ''),
      name: String(item.attributes?.name ?? ''),
      bundleId,
      sku: String(item.attributes?.sku ?? ''),
    }
  })
}

/** Lists every registered bundle ID identifier visible to the API key (bounded pagination). */
export async function listBundleIds(asc: AscClient): Promise<string[]> {
  return paginateAsc(asc, '/bundleIds?limit=200', (item) => {
    const identifier = item?.attributes?.identifier
    return typeof identifier === 'string' && identifier ? identifier : null
  })
}

export async function ensureBundleId(asc: AscClient, identifier: string): Promise<string> {
  const found = await asc.request(`/bundleIds?filter[identifier]=${encodeURIComponent(identifier)}&limit=200`)
  const exact = (found?.data ?? []).find((item: any) => item.attributes?.identifier === identifier)
  if (exact)
    return exact.id
  const name = `Capgo ${identifier.replace(/[^a-z0-9]+/gi, ' ').trim()}`.slice(0, 100)
  const created = await asc.request('/bundleIds', {
    method: 'POST',
    body: JSON.stringify({ data: { type: 'bundleIds', attributes: { identifier, name, platform: 'IOS' } } }),
  })
  return created.data.id
}

export interface AscCertificate {
  id: string
  content: string
  expirationDate: string
}

export async function listDistributionCertificates(asc: AscClient): Promise<AscCertificate[]> {
  const body = await asc.request('/certificates?filter[certificateType]=DISTRIBUTION,IOS_DISTRIBUTION&limit=200')
  return (body?.data ?? []).map((cert: any) => ({
    id: cert.id,
    content: cert.attributes?.certificateContent ?? '',
    expirationDate: cert.attributes?.expirationDate ?? '',
  }))
}

export async function createDistributionCertificate(asc: AscClient, csrPem: string): Promise<AscCertificate> {
  try {
    const body = await asc.request('/certificates', {
      method: 'POST',
      body: JSON.stringify({ data: { type: 'certificates', attributes: { certificateType: 'DISTRIBUTION', csrContent: csrPem } } }),
    })
    return { id: body.data.id, content: body.data.attributes.certificateContent, expirationDate: body.data.attributes.expirationDate }
  }
  catch (error) {
    if (error instanceof AscError && error.status === 409)
      throw new AscError(409, 'Apple refused a new distribution certificate: this team already has the maximum number. Revoke an unused one in the Apple Developer portal (Certificates), or save your existing certificate (.p12) in Capgo, then try again.', error.code)
    throw error
  }
}

export async function deleteCertificate(asc: AscClient, certificateId: string): Promise<void> {
  await asc.request(`/certificates/${encodeURIComponent(certificateId)}`, { method: 'DELETE' })
}

export type ProfileType = 'IOS_APP_ADHOC' | 'IOS_APP_STORE'

export function capgoProfileName(bundleId: string, type: ProfileType): string {
  // The App Store name matches the CLI (getCapgoProfileName), so both reuse the same profile.
  return type === 'IOS_APP_STORE' ? `Capgo ${bundleId} AppStore` : `Capgo ${bundleId} AdHoc`
}

/** Replaces the Capgo profile of this bundle id and type (deleting the old one first). */
export async function replaceProfile(asc: AscClient, input: {
  bundleIdResourceId: string
  bundleId: string
  certificateId: string
  type: ProfileType
  deviceIds: string[]
}): Promise<{ id: string, name: string, content: string, expirationDate: string }> {
  const name = capgoProfileName(input.bundleId, input.type)
  const existing = await asc.request(`/profiles?filter[name]=${encodeURIComponent(name)}&limit=200`)
  for (const profile of existing?.data ?? []) {
    if (profile.attributes?.name === name) {
      try {
        await asc.request(`/profiles/${encodeURIComponent(profile.id)}`, { method: 'DELETE' })
      }
      catch (error) {
        // Another concurrent signing setup may have already deleted the same profile.
        if (!(error instanceof AscError && error.status === 404))
          throw error
      }
    }
  }
  const relationships: Record<string, unknown> = {
    bundleId: { data: { type: 'bundleIds', id: input.bundleIdResourceId } },
    certificates: { data: [{ type: 'certificates', id: input.certificateId }] },
  }
  if (input.type === 'IOS_APP_ADHOC')
    relationships.devices = { data: input.deviceIds.map(id => ({ type: 'devices', id })) }
  const created = await asc.request('/profiles', {
    method: 'POST',
    body: JSON.stringify({ data: { type: 'profiles', attributes: { name, profileType: input.type }, relationships } }),
  })
  return {
    id: created.data.id,
    name: created.data.attributes.name,
    content: created.data.attributes.profileContent,
    expirationDate: created.data.attributes.expirationDate,
  }
}

// ─── Key, CSR and PKCS#12 ──────────────────────────────────────────

export interface GeneratedSigningKey {
  csrPem: string
  privateKeyPem: string
}

/** RSA 2048 private key generated with WebCrypto (fast), as a node-forge key. */
export async function generateRsaPrivateKey(): Promise<forge.pki.rsa.PrivateKey> {
  const pair = await crypto.subtle.generateKey(
    { name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' },
    true,
    ['sign', 'verify'],
  ) as CryptoKeyPair
  const pkcs8 = new Uint8Array(await crypto.subtle.exportKey('pkcs8', pair.privateKey) as ArrayBuffer)
  let binary = ''
  for (const byte of pkcs8)
    binary += String.fromCodePoint(byte)
  return forge.pki.privateKeyFromAsn1(forge.asn1.fromDer(binary)) as forge.pki.rsa.PrivateKey
}

/** RSA 2048 key and the CSR Apple needs for a distribution certificate. */
export async function generateSigningKey(): Promise<GeneratedSigningKey> {
  const privateKey = await generateRsaPrivateKey()
  const publicKey = forge.pki.setRsaPublicKey(privateKey.n, privateKey.e)
  const csr = forge.pki.createCertificationRequest()
  csr.publicKey = publicKey
  csr.setSubject([
    { name: 'commonName', value: 'Capgo Build' },
    { name: 'organizationName', value: 'Capgo' },
  ])
  csr.sign(privateKey, forge.md.sha256.create())
  return { csrPem: forge.pki.certificationRequestToPem(csr), privateKeyPem: forge.pki.privateKeyToPem(privateKey) }
}

export function randomP12Password(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(18))
  return btoa(String.fromCodePoint(...bytes)).replace(/[+/=]/g, '')
}

/** .p12 (3DES, like the CLI: macOS `security import` accepts it) of Apple's certificate and the key. */
export function createP12(certificateContentBase64: string, privateKeyPem: string, password: string): string {
  const cert = forge.pki.certificateFromAsn1(forge.asn1.fromDer(forge.util.decode64(certificateContentBase64)))
  const privateKey = forge.pki.privateKeyFromPem(privateKeyPem)
  const p12 = forge.pkcs12.toPkcs12Asn1(privateKey, [cert], password, { algorithm: '3des' })
  return forge.util.encode64(forge.asn1.toDer(p12).getBytes())
}

/** DER (base64) of the certificate inside a stored .p12; throws when the password is wrong. */
export function certificateFromP12(p12Base64: string, password: string): string {
  const p12 = forge.pkcs12.pkcs12FromAsn1(forge.asn1.fromDer(forge.util.decode64(p12Base64)), false, password)
  const bags = p12.getBags({ bagType: forge.pki.oids.certBag! })[forge.pki.oids.certBag!] ?? []
  for (const bag of bags) {
    if (bag.cert)
      return forge.util.encode64(forge.asn1.toDer(forge.pki.certificateToAsn1(bag.cert)).getBytes())
  }
  throw new AscError(400, 'The stored .p12 has no certificate.')
}

export async function certificateFingerprint(certificateContentBase64: string): Promise<string> {
  const binary = atob(certificateContentBase64.replace(/\s+/g, ''))
  const bytes = new Uint8Array(binary.length)
  for (let i = 0; i < binary.length; i++)
    bytes[i] = binary.codePointAt(i) ?? 0
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))
  return Array.from(digest, b => b.toString(16).padStart(2, '0')).join('')
}

/** Apple team id: the OU of the distribution certificate's subject. */
export function teamIdFromCertificate(certificateContentBase64: string): string {
  try {
    const cert = forge.pki.certificateFromAsn1(forge.asn1.fromDer(forge.util.decode64(certificateContentBase64)))
    const ou = cert.subject.getField('OU')
    return typeof ou?.value === 'string' ? ou.value : ''
  }
  catch {
    return ''
  }
}
