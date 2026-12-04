import forge from 'node-forge'
import { exportPKCS8, generateKeyPair } from 'jose'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const state = vi.hoisted(() => ({
  stored: {} as Record<string, string>,
  stores: [] as Array<Record<string, string>>,
  devices: [] as Array<{ id: string, udid: string, name: string, status: string, apple_device_id: string | null }>,
}))

vi.mock('../supabase/functions/_backend/public/build/credentials.ts', () => ({
  loadStoredBuildCredentials: async () => ({ ...state.stored }),
  storeBuildCredentials: async (_c: unknown, input: { incoming: Record<string, string> }) => {
    state.stores.push({ ...input.incoming })
    Object.assign(state.stored, input.incoming)
  },
  requireAppPermission: async () => {},
  withAdminPg: async (_c: unknown, fn: (pg: { query: (sql: string) => Promise<{ rows: unknown[] }> }) => unknown) =>
    fn({ query: async (sql: string) => ({ rows: sql.startsWith('SELECT') ? state.devices : [] }) }),
}))

const { setupIosSigning } = await import('../supabase/functions/_backend/public/build/ios_signing.ts')

const c = { get: () => 'request-id' } as any
const actor = { kind: 'user', userId: 'u1' } as any

/** Signs the CSR the way Apple would, with the team id in the subject OU. */
function issueCertificate(csrPem: string): string {
  const csr = forge.pki.certificationRequestFromPem(csrPem)
  const issuerKeys = forge.pki.rsa.generateKeyPair(1024)
  const cert = forge.pki.createCertificate()
  cert.publicKey = csr.publicKey!
  cert.serialNumber = '02'
  cert.validity.notBefore = new Date(0)
  cert.validity.notAfter = new Date(4_000_000_000_000)
  cert.setSubject([{ name: 'commonName', value: 'Apple Distribution: Example' }, { shortName: 'OU', value: 'TEAM123456' }])
  cert.setIssuer([{ name: 'commonName', value: 'Test WWDR' }])
  cert.sign(issuerKeys.privateKey, forge.md.sha256.create())
  return forge.util.encode64(forge.asn1.toDer(forge.pki.certificateToAsn1(cert)).getBytes())
}

describe('iOS signing setup', () => {
  beforeEach(async () => {
    const { privateKey } = await generateKeyPair('ES256', { extractable: true })
    state.stored = { APPLE_KEY_ID: 'KEY123', APPLE_ISSUER_ID: 'issuer', APPLE_KEY_CONTENT: btoa(await exportPKCS8(privateKey)) }
    state.stores = []
    state.devices = []
  })

  it('creates no certificate for an Ad Hoc setup without registered iPhones', async () => {
    const paths: string[] = []
    const fetchImpl = async (url: string, init?: RequestInit) => {
      paths.push(`${init?.method ?? 'GET'} ${url.replace('https://api.appstoreconnect.apple.com/v1', '')}`)
      return new Response('{}', { status: 500 })
    }
    await expect(setupIosSigning(c, { appId: 'com.example.app', actor, distribution: 'ad_hoc', fetchImpl })).rejects.toMatchObject({ cause: { error: 'no_registered_devices' } })
    expect(paths.filter(path => path.includes('/certificates'))).toEqual([])
    expect(state.stores).toEqual([])
  })

  it('keeps a new certificate when a later step fails, and reuses it on retry', async () => {
    let failProfiles = true
    let certificateContent = ''
    let created = 0
    const fetchImpl = async (url: string, init?: RequestInit) => {
      const path = url.replace('https://api.appstoreconnect.apple.com/v1', '')
      const method = init?.method ?? 'GET'
      if (method === 'POST' && path === '/certificates') {
        created++
        certificateContent = issueCertificate(JSON.parse(init!.body as string).data.attributes.csrContent)
        return Response.json({ data: { id: 'C1', attributes: { certificateContent, expirationDate: '2027-12-01' } } }, { status: 201 })
      }
      if (path.startsWith('/certificates?'))
        return Response.json({ data: [{ id: 'C1', attributes: { certificateContent, expirationDate: '2027-12-01', certificateType: 'DISTRIBUTION' } }] })
      if (path.startsWith('/bundleIds?'))
        return Response.json({ data: [{ id: 'B1', attributes: { identifier: 'com.example.app' } }] })
      if (path.startsWith('/profiles?'))
        return Response.json({ data: [] })
      if (method === 'POST' && path === '/profiles') {
        if (failProfiles)
          return Response.json({ errors: [{ status: '500', detail: 'Apple is down' }] }, { status: 500 })
        return Response.json({ data: { id: 'P1', attributes: { name: 'Capgo com.example.app AppStore', profileContent: 'PROFILE', expirationDate: '2027-12-01' } } }, { status: 201 })
      }
      return new Response('{}', { status: 404 })
    }

    await expect(setupIosSigning(c, { appId: 'com.example.app', actor, distribution: 'app_store', fetchImpl })).rejects.toBeDefined()
    expect(created).toBe(1)
    expect(state.stores).toHaveLength(1)
    expect(state.stores[0]).toMatchObject({ APP_STORE_CONNECT_TEAM_ID: 'TEAM123456' })
    expect(state.stores[0].BUILD_CERTIFICATE_BASE64).toBeTruthy()
    expect(state.stores[0].P12_PASSWORD).toBeTruthy()

    failProfiles = false
    const result = await setupIosSigning(c, { appId: 'com.example.app', actor, distribution: 'app_store', fetchImpl })
    expect(created).toBe(1)
    expect(result.certificate).toMatchObject({ id: 'C1', created: false })
    expect(JSON.parse(state.stored.CAPGO_IOS_PROVISIONING_MAP)).toEqual({ 'com.example.app': { profile: 'PROFILE', name: 'Capgo com.example.app AppStore' } })
  })
})
