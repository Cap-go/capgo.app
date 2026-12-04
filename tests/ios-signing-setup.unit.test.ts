import forge from 'node-forge'
import { exportPKCS8, generateKeyPair } from 'jose'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { sealBuildCredentials } from '../supabase/functions/_backend/utils/build_credentials_crypto.ts'

const state = vi.hoisted(() => ({
  stored: {} as Record<string, string>,
  updatedAt: '2026-12-04T00:00:00.000Z' as string | null,
  versionSeq: 0,
  stores: [] as Array<Record<string, string>>,
  devices: [] as Array<{ id: string, udid: string, name: string, status: string, apple_device_id: string | null }>,
  queries: [] as Array<{ sql: string, params?: unknown[] }>,
  buildRow: null as { platform: string, status: string, name: string | null } | null,
  onStore: null as null | ((input: { incoming: Record<string, string>, onlyIfKeyAbsent?: string, expectedUpdatedAt?: string | null }) => void),
  onLoad: null as null | (() => void),
}))

vi.mock('../supabase/functions/_backend/public/build/credentials.ts', () => ({
  loadStoredBuildCredentials: async () => {
    state.onLoad?.()
    return Object.keys(state.stored).length ? { ...state.stored } : null
  },
  loadStoredBuildCredentialsWithVersion: async () => {
    state.onLoad?.()
    return Object.keys(state.stored).length ? { credentials: { ...state.stored }, updatedAt: state.updatedAt ?? '2026-12-04T00:00:00.000Z' } : null
  },
  storeBuildCredentials: async (_c: unknown, input: { incoming: Record<string, string>, onlyIfKeyAbsent?: string, expectedUpdatedAt?: string | null }) => {
    state.onStore?.(input)
    if (input.onlyIfKeyAbsent && state.stored[input.onlyIfKeyAbsent]) {
      const err = new Error('key exists') as Error & { status: number, cause: { error: string } }
      err.status = 409
      err.cause = { error: 'build_credentials_key_exists' }
      throw err
    }
    const currentVersion = Object.keys(state.stored).length ? state.updatedAt : null
    if (input.expectedUpdatedAt !== undefined && currentVersion !== input.expectedUpdatedAt) {
      const err = new Error('conflict') as Error & { status: number, cause: { error: string } }
      err.status = 409
      err.cause = { error: 'build_credentials_conflict' }
      throw err
    }
    state.stores.push({ ...input.incoming })
    Object.assign(state.stored, input.incoming)
    state.versionSeq++
    state.updatedAt = `2026-12-04T00:00:${String(state.versionSeq).padStart(2, '0')}.000Z`
    return { updated_at: state.updatedAt }
  },
  requireAppPermission: async () => {},
  getAppOwnerOrg: async () => 'org-1',
  withAdminPg: async (_c: unknown, fn: (pg: { query: (sql: string, params?: unknown[]) => Promise<{ rows: unknown[] }> }) => unknown) =>
    fn({
      query: async (sql: string, params?: unknown[]) => {
        state.queries.push({ sql, params })
        if (sql.includes('FROM public.build_requests'))
          return { rows: state.buildRow ? [state.buildRow] : [] }
        return { rows: sql.startsWith('SELECT') ? state.devices : [] }
      },
    }),
}))

const { setupAndroidSigning } = await import('../supabase/functions/_backend/public/build/android_signing.ts')
const { openCodeSyncToken } = await import('../supabase/functions/_backend/public/build/code_sync.ts')
const { createInstallLink } = await import('../supabase/functions/_backend/public/build/install.ts')
const { setupIosSigning } = await import('../supabase/functions/_backend/public/build/ios_signing.ts')

const envMap: Record<string, string> = {
  BUILD_CREDENTIALS_ENCRYPTION_KEY: 'new-key-0123456789abcdef0123456789abcdef',
  BUILD_CREDENTIALS_ENCRYPTION_KEY_PREVIOUS: 'old-key-0123456789abcdef0123456789abcdef',
  BUILD_CREDENTIALS_UPLOAD_SECRET: 'upload-secret-0123456789abcdef0123456789',
  BUILDER_URL: 'https://builder.example.test',
  BUILDER_API_KEY: 'builder-key',
  PUBLIC_URL: 'https://api.capgo.app',
  WEBAPP_URL: 'https://console.capgo.app',
}

function stubTestEnv() {
  for (const [key, value] of Object.entries(envMap))
    vi.stubEnv(key, value)
}

afterEach(() => {
  vi.unstubAllEnvs()
})

const c = {
  env: envMap,
  req: { url: 'https://api.capgo.app/build/install/link' },
  get: () => 'request-id',
  json: (body: unknown, status = 200) => Response.json(body, { status }),
} as any
const actor = { kind: 'user', userId: 'u1', apikeyId: 1, apikeyName: 'test' } as any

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
    state.updatedAt = '2026-12-04T00:00:00.000Z'
    state.versionSeq = 0
    state.stores = []
    state.devices = []
    state.queries = []
    state.buildRow = null
    state.onStore = null
    state.onLoad = null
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

  it('re-registers a device whose stored apple_device_id belongs to an older Apple team', async () => {
    state.devices = [{ id: 'row-1', udid: '00008110-000A1B2C3D4E5F60', name: 'Test iPhone', status: 'registered', apple_device_id: 'OLD_TEAM_DEV' }]
    let certificateContent = ''
    let profileDeviceIds: string[] = []
    const fetchImpl = async (url: string, init?: RequestInit) => {
      const path = url.replace('https://api.appstoreconnect.apple.com/v1', '')
      const method = init?.method ?? 'GET'
      if (method === 'GET' && path.startsWith('/devices?filter[platform]=IOS'))
        return Response.json({ data: [] })
      if (method === 'GET' && path.startsWith('/devices?filter[udid]='))
        return Response.json({ data: [] })
      if (method === 'POST' && path === '/devices')
        return Response.json({ data: { id: 'NEW_TEAM_DEV', attributes: { udid: '00008110-000A1B2C3D4E5F60', name: 'Test iPhone', status: 'ENABLED' } } }, { status: 201 })
      if (method === 'POST' && path === '/certificates') {
        certificateContent = issueCertificate(JSON.parse(init!.body as string).data.attributes.csrContent)
        return Response.json({ data: { id: 'C1', attributes: { certificateContent, expirationDate: '2027-12-01' } } }, { status: 201 })
      }
      if (path.startsWith('/bundleIds?'))
        return Response.json({ data: [{ id: 'B1', attributes: { identifier: 'com.example.app' } }] })
      if (path.startsWith('/profiles?'))
        return Response.json({ data: [] })
      if (method === 'POST' && path === '/profiles') {
        profileDeviceIds = JSON.parse(init!.body as string).data.relationships.devices.data.map((d: { id: string }) => d.id)
        return Response.json({ data: { id: 'P1', attributes: { name: 'Capgo com.example.app AdHoc', profileContent: 'PROFILE', expirationDate: '2027-12-01' } } }, { status: 201 })
      }
      return new Response('{}', { status: 404 })
    }

    const result = await setupIosSigning(c, { appId: 'com.example.app', actor, distribution: 'ad_hoc', fetchImpl })
    expect(profileDeviceIds).toEqual(['NEW_TEAM_DEV'])
    expect(result.registered_devices).toBe(1)
  })

  it('retries saving a newly created certificate after an unrelated merge conflict without losing it', async () => {
    let created = 0
    let conflictsLeft = 1
    state.onStore = (input) => {
      if (input.onlyIfKeyAbsent === 'BUILD_CERTIFICATE_BASE64' && conflictsLeft > 0) {
        conflictsLeft--
        const err = new Error('conflict') as Error & { status: number, cause: { error: string } }
        err.status = 409
        err.cause = { error: 'build_credentials_conflict' }
        throw err
      }
    }
    const fetchImpl = async (url: string, init?: RequestInit) => {
      const path = url.replace('https://api.appstoreconnect.apple.com/v1', '')
      const method = init?.method ?? 'GET'
      if (method === 'POST' && path === '/certificates') {
        created++
        const certificateContent = issueCertificate(JSON.parse(init!.body as string).data.attributes.csrContent)
        return Response.json({ data: { id: 'C_RETRY', attributes: { certificateContent, expirationDate: '2027-12-01' } } }, { status: 201 })
      }
      if (path.startsWith('/bundleIds?'))
        return Response.json({ data: [{ id: 'B1', attributes: { identifier: 'com.example.app' } }] })
      if (path.startsWith('/profiles?'))
        return Response.json({ data: [] })
      if (method === 'POST' && path === '/profiles')
        return Response.json({ data: { id: 'P1', attributes: { name: 'Capgo com.example.app AppStore', profileContent: 'PROFILE', expirationDate: '2027-12-01' } } }, { status: 201 })
      return new Response('{}', { status: 404 })
    }

    const result = await setupIosSigning(c, { appId: 'com.example.app', actor, distribution: 'app_store', fetchImpl })
    expect(created).toBe(1)
    expect(result.certificate).toMatchObject({ id: 'C_RETRY', created: true })
    expect(state.stored.BUILD_CERTIFICATE_BASE64).toBeTruthy()
  })

  it('revokes the newly created certificate when reloading credentials fails after a conflict', async () => {
    let loads = 0
    const deleted: string[] = []
    state.onLoad = () => {
      loads++
      if (loads >= 2)
        throw new Error('database unavailable')
    }
    state.onStore = () => {
      const err = new Error('conflict') as Error & { status: number, cause: { error: string } }
      err.status = 409
      err.cause = { error: 'build_credentials_conflict' }
      throw err
    }
    const fetchImpl = async (url: string, init?: RequestInit) => {
      const path = url.replace('https://api.appstoreconnect.apple.com/v1', '')
      const method = init?.method ?? 'GET'
      if (method === 'POST' && path === '/certificates') {
        const certificateContent = issueCertificate(JSON.parse(init!.body as string).data.attributes.csrContent)
        return Response.json({ data: { id: 'C_ORPHAN', attributes: { certificateContent, expirationDate: '2027-12-01' } } }, { status: 201 })
      }
      if (method === 'DELETE' && path.startsWith('/certificates/')) {
        deleted.push(path)
        return new Response(null, { status: 204 })
      }
      return new Response('{}', { status: 404 })
    }

    await expect(setupIosSigning(c, { appId: 'com.example.app', actor, distribution: 'app_store', fetchImpl })).rejects.toThrow('database unavailable')
    expect(deleted).toEqual(['/certificates/C_ORPHAN'])
  })

  it('keeps the newly created certificate intact when a write commits before throwing database_unavailable, so retry succeeds', async () => {
    const deleted: string[] = []
    let certificateContent = ''
    let failFirstSave = true
    state.onStore = (input) => {
      if (failFirstSave && input.onlyIfKeyAbsent === 'BUILD_CERTIFICATE_BASE64') {
        failFirstSave = false
        // Simulate Postgres committing the row, then dropping the connection before returning.
        Object.assign(state.stored, input.incoming)
        const err = new Error('Cannot store build credentials') as Error & { status: number, cause: { error: string } }
        err.status = 503
        err.cause = { error: 'database_unavailable' }
        throw err
      }
    }
    const fetchImpl = async (url: string, init?: RequestInit) => {
      const path = url.replace('https://api.appstoreconnect.apple.com/v1', '')
      const method = init?.method ?? 'GET'
      if (method === 'POST' && path === '/certificates') {
        certificateContent = issueCertificate(JSON.parse(init!.body as string).data.attributes.csrContent)
        return Response.json({ data: { id: 'C_COMMITTED', attributes: { certificateContent, expirationDate: '2027-12-01' } } }, { status: 201 })
      }
      if (method === 'DELETE' && path.startsWith('/certificates/')) {
        deleted.push(path)
        return new Response(null, { status: 204 })
      }
      if (method === 'GET' && path.startsWith('/certificates?')) {
        return Response.json({
          data: deleted.includes('/certificates/C_COMMITTED')
            ? []
            : [{ id: 'C_COMMITTED', attributes: { certificateContent, expirationDate: '2027-12-01', certificateType: 'DISTRIBUTION' } }],
        })
      }
      if (path.startsWith('/bundleIds?'))
        return Response.json({ data: [{ id: 'B1', attributes: { identifier: 'com.example.app' } }] })
      if (path.startsWith('/profiles?'))
        return Response.json({ data: [] })
      if (method === 'POST' && path === '/profiles')
        return Response.json({ data: { id: 'P1', attributes: { name: 'Capgo com.example.app AppStore', profileContent: 'PROFILE', expirationDate: '2027-12-01' } } }, { status: 201 })
      return new Response('{}', { status: 404 })
    }

    await expect(setupIosSigning(c, { appId: 'com.example.app', actor, distribution: 'app_store', fetchImpl })).rejects.toThrow('Cannot store build credentials')
    expect(deleted).toEqual([])
    expect(state.stored.BUILD_CERTIFICATE_BASE64).toBeTruthy()

    // Retry reuses the committed certificate instead of hitting certificate_not_in_team.
    const retryResult = await setupIosSigning(c, { appId: 'com.example.app', actor, distribution: 'app_store', fetchImpl })
    expect(retryResult.certificate).toMatchObject({ id: 'C_COMMITTED', created: false })
    expect(deleted).toEqual([])
  })

  it('revokes the newly created certificate when database_unavailable did not persist it, and skips revocation if reconciliation also fails', async () => {
    const deleted: string[] = []
    state.onStore = () => {
      const err = new Error('Cannot store build credentials') as Error & { status: number, cause: { error: string } }
      err.status = 503
      err.cause = { error: 'database_unavailable' }
      throw err
    }
    const fetchImpl = async (url: string, init?: RequestInit) => {
      const path = url.replace('https://api.appstoreconnect.apple.com/v1', '')
      const method = init?.method ?? 'GET'
      if (method === 'POST' && path === '/certificates') {
        const id = deleted.length === 0 ? 'C_UNSAVED' : 'C_UNCERTAIN'
        const certificateContent = issueCertificate(JSON.parse(init!.body as string).data.attributes.csrContent)
        return Response.json({ data: { id, attributes: { certificateContent, expirationDate: '2027-12-01' } } }, { status: 201 })
      }
      if (method === 'DELETE' && path.startsWith('/certificates/')) {
        deleted.push(path)
        return new Response(null, { status: 204 })
      }
      return new Response('{}', { status: 404 })
    }

    // 1. Write did not persist and reconciliation read succeeds: safe to revoke.
    await expect(setupIosSigning(c, { appId: 'com.example.app', actor, distribution: 'app_store', fetchImpl })).rejects.toThrow('Cannot store build credentials')
    expect(deleted).toEqual(['/certificates/C_UNSAVED'])

    // 2. Reconciliation read also fails (DB still down): leave certificate intact instead of guessing.
    let loads = 0
    state.onLoad = () => {
      loads++
      if (loads >= 2)
        throw new Error('database still unavailable')
    }
    await expect(setupIosSigning(c, { appId: 'com.example.app', actor, distribution: 'app_store', fetchImpl })).rejects.toThrow('Cannot store build credentials')
    expect(deleted).toEqual(['/certificates/C_UNSAVED'])
  })

  it('never overwrites a newer two-device profile with an older one-device snapshot', async () => {
    const { csrPem, privateKeyPem } = await (await import('../supabase/functions/_backend/public/build/apple_connect.ts')).generateSigningKey()
    const certContent = issueCertificate(csrPem)
    const p12 = (await import('../supabase/functions/_backend/public/build/apple_connect.ts')).createP12(certContent, privateKeyPem, 'pw')
    state.stored.BUILD_CERTIFICATE_BASE64 = p12
    state.stored.P12_PASSWORD = 'pw'
    state.stored.CAPGO_IOS_DISTRIBUTION = 'ad_hoc'
    state.devices = [{ id: 'row-1', udid: '00008110-000A1B2C3D4E5F61', name: 'Phone 1', status: 'registered', apple_device_id: 'D1' }]

    let firstProfileAttempt = true
    let releaseFirst!: () => void
    const firstPaused = new Promise<void>((resolve) => {
      releaseFirst = resolve
    })
    let firstStartedProfile!: () => void
    const firstReachedProfile = new Promise<void>((resolve) => {
      firstStartedProfile = resolve
    })

    const fetchImpl = async (url: string, init?: RequestInit) => {
      const path = url.replace('https://api.appstoreconnect.apple.com/v1', '')
      const method = init?.method ?? 'GET'
      if (method === 'GET' && path.startsWith('/devices?filter[platform]=IOS')) {
        return Response.json({
          data: state.devices.map(d => ({ id: d.apple_device_id, attributes: { udid: d.udid, name: d.name, status: 'ENABLED' } })),
        })
      }
      if (path.startsWith('/certificates?'))
        return Response.json({ data: [{ id: 'C1', attributes: { certificateContent: certContent, expirationDate: '2027-12-01', certificateType: 'DISTRIBUTION' } }] })
      if (path.startsWith('/bundleIds?'))
        return Response.json({ data: [{ id: 'B1', attributes: { identifier: 'com.example.app' } }] })
      if (path.startsWith('/profiles?'))
        return Response.json({ data: [] })
      if (method === 'POST' && path === '/profiles') {
        const deviceIds = JSON.parse(init!.body as string).data.relationships.devices.data.map((d: { id: string }) => d.id)
        if (firstProfileAttempt && deviceIds.length === 1) {
          firstProfileAttempt = false
          firstStartedProfile()
          await firstPaused
        }
        return Response.json({ data: { id: `P_${deviceIds.join('_')}`, attributes: { name: 'Capgo com.example.app AdHoc', profileContent: `PROFILE_${deviceIds.join('_')}`, expirationDate: '2027-12-01' } } }, { status: 201 })
      }
      return new Response('{}', { status: 404 })
    }

    const firstRun = setupIosSigning(c, { appId: 'com.example.app', actor, distribution: 'ad_hoc', fetchImpl })
    await firstReachedProfile

    // Second iPhone enrolls and finishes signing first, saving a 2-device profile.
    state.devices.push({ id: 'row-2', udid: '00008110-000A1B2C3D4E5F62', name: 'Phone 2', status: 'registered', apple_device_id: 'D2' })
    const secondResult = await setupIosSigning(c, { appId: 'com.example.app', actor, distribution: 'ad_hoc', fetchImpl })
    expect(secondResult.registered_devices).toBe(2)

    // First run resumes with its stale 1-device profile: CAS + device check forces regeneration with both devices.
    releaseFirst()
    const firstResult = await firstRun
    expect(firstResult.registered_devices).toBe(2)
    expect(JSON.parse(state.stored.CAPGO_IOS_PROVISIONING_MAP)['com.example.app'].profile).toBe('PROFILE_D1_D2')
  })

  it('rejects profile retry when the signing certificate was replaced mid-setup instead of saving a mismatched profile', async () => {
    const { csrPem, privateKeyPem } = await (await import('../supabase/functions/_backend/public/build/apple_connect.ts')).generateSigningKey()
    const certContent = issueCertificate(csrPem)
    const p12A = (await import('../supabase/functions/_backend/public/build/apple_connect.ts')).createP12(certContent, privateKeyPem, 'pw-a')
    state.stored.BUILD_CERTIFICATE_BASE64 = p12A
    state.stored.P12_PASSWORD = 'pw-a'

    let profileCalls = 0
    const fetchImpl = async (url: string, init?: RequestInit) => {
      const path = url.replace('https://api.appstoreconnect.apple.com/v1', '')
      const method = init?.method ?? 'GET'
      if (path.startsWith('/certificates?'))
        return Response.json({ data: [{ id: 'CERT_A', attributes: { certificateContent: certContent, expirationDate: '2027-12-01', certificateType: 'DISTRIBUTION' } }] })
      if (path.startsWith('/bundleIds?'))
        return Response.json({ data: [{ id: 'B1', attributes: { identifier: 'com.example.app' } }] })
      if (path.startsWith('/profiles?'))
        return Response.json({ data: [] })
      if (method === 'POST' && path === '/profiles') {
        profileCalls++
        // Admin replaces the stored certificate while Apple is creating the profile for CERT_A.
        state.stored.BUILD_CERTIFICATE_BASE64 = 'REPLACED_CERT_B_P12'
        state.stored.P12_PASSWORD = 'pw-b'
        state.updatedAt = '2026-12-04T01:00:00.000Z'
        return Response.json({ data: { id: 'P_CERT_A', attributes: { name: 'Capgo com.example.app AppStore', profileContent: 'PROFILE_FOR_CERT_A', expirationDate: '2027-12-01' } } }, { status: 201 })
      }
      return new Response('{}', { status: 404 })
    }

    await expect(setupIosSigning(c, { appId: 'com.example.app', actor, distribution: 'app_store', fetchImpl }))
      .rejects.toMatchObject({ status: 409, cause: { error: 'build_credentials_conflict' } })
    expect(profileCalls).toBe(1)
    expect(state.stored.CAPGO_IOS_PROVISIONING_MAP).toBeUndefined()
    expect(state.stored.BUILD_CERTIFICATE_BASE64).toBe('REPLACED_CERT_B_P12')
  })
})

describe('Android signing atomic initialization', () => {
  beforeEach(() => {
    state.stored = {}
    state.stores = []
    state.queries = []
    state.onStore = null
    state.onLoad = null
  })

  it('does not overwrite a keystore saved by a concurrent request and returns the winning metadata', async () => {
    const first = await setupAndroidSigning(c, 'com.example.app', actor)
    expect(first.created).toBe(true)
    expect(first.sha256).toBeTruthy()
    const winningStored = { ...state.stored }

    // Simulate a second request that started before the first committed: load sees empty initially,
    // then right before storeBuildCredentials writes, the first request's keystore is already saved.
    state.stored = {}
    state.onStore = () => {
      Object.assign(state.stored, winningStored)
    }
    const second = await setupAndroidSigning(c, 'com.example.app', actor)
    expect(second).toEqual({ app_id: 'com.example.app', created: false, alias: first.alias, sha256: first.sha256 })
    expect(state.stored.ANDROID_KEYSTORE_FILE).toBe(winningStored.ANDROID_KEYSTORE_FILE)
  })
})

describe('code sync key rotation', () => {
  beforeEach(() => {
    stubTestEnv()
    state.queries = []
  })

  it('re-seals a row opened with the previous key under the current key', async () => {
    const token = 'github_pat_11AAAAAAA0abcdefghijklmnopqrstuvwxyz0123456789'
    const oldSealed = await sealBuildCredentials({
      secret: envMap.BUILD_CREDENTIALS_ENCRYPTION_KEY_PREVIOUS,
      appId: 'com.example.app',
      platform: 'code_sync',
      credentials: { token },
    })
    const opened = await openCodeSyncToken(c, {
      app_id: 'com.example.app',
      ciphertext: oldSealed.ciphertext,
      key_version: oldSealed.keyVersion,
    })
    expect(opened).toBe(token)
    const update = state.queries.find(q => q.sql.startsWith('UPDATE public.app_code_sync'))
    expect(update).toBeDefined()
    expect(update!.params?.[0]).toBe('com.example.app')
    expect(update!.params?.[1]).toBe(oldSealed.keyVersion)
    expect(update!.params?.[3]).not.toBe(oldSealed.keyVersion)
  })
})

describe('install link live builder status', () => {
  beforeEach(() => {
    stubTestEnv()
    state.stored = {}
    state.queries = []
    state.buildRow = null
  })

  it('creates an install link when DB status is still running but builder already succeeded', async () => {
    state.buildRow = { platform: 'android', status: 'running', name: 'Demo App' }
    const expiresAt = Date.now() + 3_600_000
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      Response.json({
        job: { status: 'succeeded' },
        outputs: [{ kind: 'android_apk', downloadUrl: 'https://builder.capgo.app/builder_download_direct_artefact/tok', expiresAt }],
      }),
    )
    try {
      const response = await createInstallLink(c, { app_id: 'com.example.app', job_id: 'job_123' })
      expect(response.status).toBe(200)
      const body = await response.json() as { url: string, platform: string }
      expect(body.platform).toBe('android')
      expect(body.url).toMatch(/^https:\/\/api\.capgo\.app\/build\/install\//)
    }
    finally {
      fetchSpy.mockRestore()
    }
  })
})
