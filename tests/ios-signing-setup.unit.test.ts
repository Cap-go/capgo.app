import forge from 'node-forge'
import { exportPKCS8, generateKeyPair } from 'jose'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { sealBuildCredentials } from '../supabase/functions/_backend/utils/build_credentials_crypto.ts'
import { mockPgClient } from './support/reylo-mock-client.ts'

const ORG_1 = '11111111-1111-4111-8111-111111111111'
const ORG_2 = '22222222-2222-4222-8222-222222222222'
const OLD_ORG = '33333333-3333-4333-8333-333333333333'
const NEW_ORG = '44444444-4444-4444-8444-444444444444'
const USER_1 = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1'
const USER_2 = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa2'
const DEV_ROW_1 = 'dddddddd-dddd-4ddd-8ddd-ddddddddddd1'
const DEV_ROW_2 = 'dddddddd-dddd-4ddd-8ddd-ddddddddddd2'

const state = vi.hoisted(() => ({
  stored: {} as Record<string, string>,
  updatedAt: '2026-12-04T00:00:00.000Z' as string | null,
  version: 'v0' as string | null,
  versionSeq: 0,
  ownerOrg: '11111111-1111-4111-8111-111111111111',
  codeSyncRow: null as Record<string, unknown> | null,
  codeSyncUpdateMatches: true,
  poolConnects: 0,
  poolReleases: 0,
  poolDirectQueries: 0,
  txQueries: [] as Array<{ sql: string, params?: unknown[] }>,
  stores: [] as Array<Record<string, string>>,
  devices: [] as Array<{ id: string, udid: string, name: string, status: string, apple_device_id: string | null }>,
  queries: [] as Array<{ sql: string, params?: unknown[] }>,
  buildRow: null as { platform: string, status: string, name: string | null } | null,
  onStore: null as null | ((input: { incoming: Record<string, string>, onlyIfKeyAbsent?: string, expectedVersion?: string | null }) => void),
  onLoad: null as null | (() => void),
}))

async function mockStoreWithVersion(_c: unknown, input: {
  incoming: Record<string, string>
  onlyIfKeyAbsent?: string
  expectedVersion?: string | null
  verifyInTx?: (client: { query: (sql: string, params?: unknown[]) => Promise<{ rows: unknown[] }> }) => Promise<void>
}) {
  state.onStore?.(input)
  if (input.onlyIfKeyAbsent && state.stored[input.onlyIfKeyAbsent]) {
    const err = new Error('key exists') as Error & { status: number, cause: { error: string } }
    err.status = 409
    err.cause = { error: 'build_credentials_key_exists' }
    throw err
  }
  const currentVersion = Object.keys(state.stored).length ? state.version : null
  if (input.expectedVersion !== undefined && currentVersion !== input.expectedVersion) {
    const err = new Error('conflict') as Error & { status: number, cause: { error: string } }
    err.status = 409
    err.cause = { error: 'build_credentials_conflict' }
    throw err
  }
  if (input.verifyInTx) {
    await input.verifyInTx(mockPgClient(async (sql: string, params?: readonly unknown[]) => {
      state.queries.push({ sql, params: params ? [...params] : undefined })
      state.txQueries.push({ sql, params: params ? [...params] : undefined })
      return { rows: sql.startsWith('SELECT') ? state.devices : [] }
    }) as any)
  }
  state.stores.push({ ...input.incoming })
  Object.assign(state.stored, input.incoming)
  state.versionSeq++
  state.updatedAt = `2026-12-04T00:00:${String(state.versionSeq).padStart(2, '0')}.000Z`
  state.version = `v${state.versionSeq}`
  return {
    response: { updated_at: state.updatedAt },
    version: state.version,
    credentials: { ...state.stored },
  }
}

vi.mock('../supabase/functions/_backend/public/build/credentials.ts', () => ({
  loadStoredBuildCredentials: async () => {
    state.onLoad?.()
    return Object.keys(state.stored).length ? { ...state.stored } : null
  },
  loadStoredBuildCredentialsWithVersion: async () => {
    state.onLoad?.()
    return Object.keys(state.stored).length
      ? { credentials: { ...state.stored }, updatedAt: state.updatedAt ?? '2026-12-04T00:00:00.000Z', version: state.version ?? 'v0' }
      : null
  },
  storeBuildCredentials: async (c: unknown, input: { incoming: Record<string, string>, onlyIfKeyAbsent?: string, expectedVersion?: string | null }) => (await mockStoreWithVersion(c, input)).response,
  storeBuildCredentialsWithVersion: mockStoreWithVersion,
  requireAppPermission: async () => {},
  getAppOwnerOrg: async () => state.ownerOrg,
  withAdminPg: async (_c: unknown, fn: (pg: {
    query: (sql: string, params?: unknown[]) => Promise<{ rows: unknown[] }>
    connect: () => Promise<{ query: (sql: string, params?: unknown[]) => Promise<{ rows: unknown[] }>, release: () => void }>
  }) => unknown) => {
    const runQuery = async (sql: string, params?: readonly unknown[], fromClient = false) => {
      state.queries.push({ sql, params: params ? [...params] : undefined })
      if (fromClient)
        state.txQueries.push({ sql, params: params ? [...params] : undefined })
      else
        state.poolDirectQueries++
      if (sql.includes('FROM public.build_requests'))
        return { rows: state.buildRow ? [state.buildRow] : [] }
      if (sql.includes('FROM public.apps') && sql.includes('FOR UPDATE'))
        return { rows: state.ownerOrg ? [{ owner_org: state.ownerOrg }] : [] }
      if (sql.includes('DELETE FROM public.app_code_sync')) {
        return {
          rows: state.codeSyncRow
            ? [{
                row_owner_org: state.codeSyncRow.owner_org,
                current_owner_org: state.ownerOrg,
                repository: state.codeSyncRow.repository,
                branch: state.codeSyncRow.branch,
              }]
            : [],
        }
      }
      if (sql.includes('INSERT INTO public.app_code_sync')) {
        return {
          rows: [{
            app_id: params?.[1],
            owner_org: params?.[2],
            provider: 'github',
            repository: params?.[3],
            branch: params?.[4],
            ciphertext: params?.[5],
            key_version: params?.[6],
            account_login: params?.[7],
            updated_at: '2026-12-05T00:00:00.000Z',
          }],
        }
      }
      if (sql.includes('FROM public.app_code_sync'))
        return { rows: state.codeSyncRow ? [state.codeSyncRow] : [] }
      if (sql.includes('UPDATE public.app_code_sync') && sql.includes('RETURNING'))
        return { rows: state.codeSyncUpdateMatches && state.codeSyncRow ? [{ ...state.codeSyncRow, branch: params?.[0] }] : [] }
      if (sql.includes('UPDATE public.build_ios_devices')) {
        const dev = state.devices.find(d => d.id === params?.[1])
        if (dev) {
          if (sql.includes(`status = 'registered'`)) {
            dev.status = 'registered'
            dev.apple_device_id = params?.[0] as string
          }
          else if (sql.includes(`status = 'failed'`)) {
            dev.status = 'failed'
          }
        }
        return { rows: [] }
      }
      if (sql.includes('INSERT INTO public.build_ios_devices'))
        return { rows: [{ inserted: true }] }
      return { rows: sql.startsWith('SELECT') ? state.devices : [] }
    }
    return fn(Object.assign(mockPgClient((sql, params) => runQuery(sql, params, false)), {
      connect: async () => {
        state.poolConnects++
        return Object.assign(mockPgClient((sql, params) => runQuery(sql, params, true)), {
          release: () => {
            state.poolReleases++
          },
        })
      },
    }) as any)
  },
}))

vi.mock('../supabase/functions/_backend/public/build/stored_credentials_access.ts', () => ({
  ensureStoredCredentialsPermission: async () => {},
}))

vi.mock('../supabase/functions/_backend/public/build/terminal.ts', () => ({
  requireSessionId: (id: string | undefined) => id ?? 'sess-1',
  resolveTerminalApp: async () => ({ appId: 'com.example.app', orgId: state.ownerOrg }),
  callTerminal: async () => ({ ok: true, status: 'pushed', commit: 'abc1234', output: '' }),
}))

const { createSignedLinkToken } = await import('../supabase/functions/_backend/utils/signed_link.ts')
const { keystoreSha256FromStored, setupAndroidSigning } = await import('../supabase/functions/_backend/public/build/android_signing.ts')
const { deleteCodeSync, getCodeSync, openCodeSyncToken, putCodeSync, terminalGitSync } = await import('../supabase/functions/_backend/public/build/code_sync.ts')
const { createInstallLink } = await import('../supabase/functions/_backend/public/build/install.ts')
const { iosRegistrationCallback, iosRegistrationDone } = await import('../supabase/functions/_backend/public/build/ios_devices.ts')
const { listRemoteIosApps, setupIosSigning } = await import('../supabase/functions/_backend/public/build/ios_signing.ts')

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
    state.version = 'v0'
    state.versionSeq = 0
    state.ownerOrg = ORG_1
    state.codeSyncRow = null
    state.codeSyncUpdateMatches = true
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
    state.devices = [{ id: DEV_ROW_1, udid: '00008110-000A1B2C3D4E5F60', name: 'Test iPhone', status: 'registered', apple_device_id: 'OLD_TEAM_DEV' }]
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
    state.devices = [{ id: DEV_ROW_1, udid: '00008110-000A1B2C3D4E5F61', name: 'Phone 1', status: 'registered', apple_device_id: 'D1' }]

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
    try {
      await Promise.race([
        firstReachedProfile,
        firstRun.then(
          () => {
            throw new Error('firstRun completed before reaching profile creation')
          },
          (error) => {
            throw error
          },
        ),
      ])

      // Second iPhone enrolls and finishes signing first, saving a 2-device profile.
      state.devices.push({ id: DEV_ROW_2, udid: '00008110-000A1B2C3D4E5F62', name: 'Phone 2', status: 'registered', apple_device_id: 'D2' })
      const secondResult = await setupIosSigning(c, { appId: 'com.example.app', actor, distribution: 'ad_hoc', fetchImpl })
      expect(secondResult.registered_devices).toBe(2)

      // First run resumes with its stale 1-device profile: CAS + device check forces regeneration with both devices.
      releaseFirst()
      const firstResult = await firstRun
      expect(firstResult.registered_devices).toBe(2)
      expect(JSON.parse(state.stored.CAPGO_IOS_PROVISIONING_MAP)['com.example.app'].profile).toBe('PROFILE_D1_D2')
    }
    finally {
      releaseFirst()
      await firstRun.catch(() => {})
    }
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
        state.version = 'v-replaced-same-ms'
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

  it('rejects and revokes a newly created certificate if the App Store Connect key changed while creating it, and preserves widget profiles added concurrently', async () => {
    const deleted: string[] = []
    let swapTeamOnCertCreate = true
    let addWidgetOnCertCreate = false
    const fetchImpl = async (url: string, init?: RequestInit) => {
      const path = url.replace('https://api.appstoreconnect.apple.com/v1', '')
      const method = init?.method ?? 'GET'
      if (method === 'POST' && path === '/certificates') {
        const certificateContent = issueCertificate(JSON.parse(init!.body as string).data.attributes.csrContent)
        if (swapTeamOnCertCreate) {
          swapTeamOnCertCreate = false
          state.stored.APPLE_KEY_ID = 'TEAM_B_KEY'
          state.version = 'v-team-b'
          return Response.json({ data: { id: 'C_TEAM_A', attributes: { certificateContent, expirationDate: '2027-12-01' } } }, { status: 201 })
        }
        if (addWidgetOnCertCreate) {
          addWidgetOnCertCreate = false
          state.stored.CAPGO_IOS_PROVISIONING_MAP = JSON.stringify({
            'com.example.app': { profile: 'OLD_MAIN', name: 'Old' },
            'com.example.app.widget': { profile: 'OLD_WIDGET', name: 'Old Widget' },
          })
          state.version = 'v-widget-added'
        }
        return Response.json({ data: { id: 'C_TEAM_B', attributes: { certificateContent, expirationDate: '2027-12-01' } } }, { status: 201 })
      }
      if (method === 'DELETE' && path.startsWith('/certificates/')) {
        deleted.push(path)
        return new Response(null, { status: 204 })
      }
      if (method === 'DELETE' && path.startsWith('/profiles/')) {
        // Simulate a concurrent request having already deleted the old profile (404 should not abort).
        return new Response('{}', { status: 404 })
      }
      if (path.startsWith('/bundleIds?')) {
        const id = new URL(url).searchParams.get('filter[identifier]')!
        return Response.json({ data: [{ id: `B_${id}`, attributes: { identifier: id } }] })
      }
      if (path.startsWith('/profiles?')) {
        const name = new URL(url).searchParams.get('filter[name]')!
        return Response.json({ data: [{ id: 'P_ALREADY_DELETED', attributes: { name } }] })
      }
      if (method === 'POST' && path === '/profiles') {
        const body = JSON.parse(init!.body as string)
        return Response.json({ data: { id: `P_${body.data.attributes.name}`, attributes: { name: body.data.attributes.name, profileContent: `NEW_${body.data.attributes.name}`, expirationDate: '2027-12-01' } } }, { status: 201 })
      }
      return new Response('{}', { status: 404 })
    }

    // 1. Key swapped to Team B while Team A cert was being created: rejected & Team A cert revoked.
    await expect(setupIosSigning(c, { appId: 'com.example.app', actor, distribution: 'app_store', fetchImpl }))
      .rejects.toMatchObject({ status: 409, cause: { error: 'build_credentials_conflict' } })
    expect(deleted).toEqual(['/certificates/C_TEAM_A'])
    expect(state.stored.BUILD_CERTIFICATE_BASE64).toBeUndefined()

    // 2. Unrelated widget profile added concurrently: cert merge retries cleanly, keeps widget profile, and ignores 404 on profile cleanup DELETE.
    addWidgetOnCertCreate = true
    const result = await setupIosSigning(c, { appId: 'com.example.app', actor, distribution: 'app_store', fetchImpl })
    expect(result.profiles.map(p => p.bundle_id).sort()).toEqual(['com.example.app', 'com.example.app.widget'])
    expect(Object.keys(JSON.parse(state.stored.CAPGO_IOS_PROVISIONING_MAP)).sort()).toEqual(['com.example.app', 'com.example.app.widget'])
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

  it('selects the SHA-256 fingerprint matching KEYSTORE_KEY_ALIAS in a multi-entry PKCS#12 and returns null when ambiguous', () => {
    const makeCert = (cn: string, serial: string) => {
      const keys = forge.pki.rsa.generateKeyPair(1024)
      const cert = forge.pki.createCertificate()
      cert.publicKey = keys.publicKey
      cert.serialNumber = serial
      cert.validity.notBefore = new Date(0)
      cert.validity.notAfter = new Date(4_000_000_000_000)
      cert.setSubject([{ name: 'commonName', value: cn }])
      cert.setIssuer([{ name: 'commonName', value: cn }])
      cert.sign(keys.privateKey, forge.md.sha256.create())
      const der = forge.asn1.toDer(forge.pki.certificateToAsn1(cert)).getBytes()
      const sha256 = forge.md.sha256.create().update(der).digest().toHex().toUpperCase().match(/../g)!.join(':')
      return { keys, cert, sha256 }
    }
    const oldEntry = makeCert('old', '01')
    const releaseEntry = makeCert('release', '02')
    const p12Old = forge.pkcs12.toPkcs12Asn1(oldEntry.keys.privateKey, [oldEntry.cert], 'pw', { friendlyName: 'old', useMac: false, algorithm: '3des' })
    const p12Release = forge.pkcs12.toPkcs12Asn1(releaseEntry.keys.privateKey, [releaseEntry.cert], 'pw', { friendlyName: 'release', useMac: false, algorithm: '3des' })
    const authSafeOld = forge.asn1.fromDer((((p12Old.value as forge.asn1.Asn1[])[1]!.value as forge.asn1.Asn1[])[1]!.value as forge.asn1.Asn1[])[0]!.value as string)
    const authSafeRelease = forge.asn1.fromDer((((p12Release.value as forge.asn1.Asn1[])[1]!.value as forge.asn1.Asn1[])[1]!.value as forge.asn1.Asn1[])[0]!.value as string)
    ;(authSafeOld.value as forge.asn1.Asn1[]).push(...(authSafeRelease.value as forge.asn1.Asn1[]))
    ;((((p12Old.value as forge.asn1.Asn1[])[1]!.value as forge.asn1.Asn1[])[1]!.value as forge.asn1.Asn1[])[0]!).value = forge.asn1.toDer(authSafeOld).getBytes()
    const multiBase64 = forge.util.encode64(forge.asn1.toDer(p12Old).getBytes())

    expect(keystoreSha256FromStored({ ANDROID_KEYSTORE_FILE: multiBase64, KEYSTORE_STORE_PASSWORD: 'pw', KEYSTORE_KEY_ALIAS: 'release' })).toBe(releaseEntry.sha256)
    expect(keystoreSha256FromStored({ ANDROID_KEYSTORE_FILE: multiBase64, KEYSTORE_STORE_PASSWORD: 'pw', KEYSTORE_KEY_ALIAS: 'old' })).toBe(oldEntry.sha256)
    expect(keystoreSha256FromStored({ ANDROID_KEYSTORE_FILE: multiBase64, KEYSTORE_STORE_PASSWORD: 'pw', KEYSTORE_KEY_ALIAS: 'missing' })).toBeNull()
    expect(keystoreSha256FromStored({ ANDROID_KEYSTORE_FILE: multiBase64, KEYSTORE_STORE_PASSWORD: 'pw' })).toBeNull()
  })
})

describe('code sync key rotation', () => {
  beforeEach(() => {
    stubTestEnv()
    state.queries = []
    state.ownerOrg = ORG_1
    state.codeSyncRow = null
    state.codeSyncUpdateMatches = true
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
    expect(update!.params?.[2]).toBe('com.example.app')
    expect(update!.params?.[3]).toBe(oldSealed.keyVersion)
    expect(update!.params?.[1]).not.toBe(oldSealed.keyVersion)
  })

  it('hides former-org code sync after transfer, blocks terminal sync and blank-token reuse, preserves microsecond updated_at on branch-only save, and rejects stale overwrites', async () => {
    const token = 'github_pat_11AAAAAAA0abcdefghijklmnopqrstuvwxyz0123456789'
    const microTimestamp = '2026-12-04 05:19:00.123456+00'
    const sealed = await sealBuildCredentials({
      secret: envMap.BUILD_CREDENTIALS_ENCRYPTION_KEY,
      appId: 'com.example.app',
      platform: 'code_sync',
      credentials: { token },
    })
    state.codeSyncRow = {
      app_id: 'com.example.app',
      owner_org: OLD_ORG,
      provider: 'github',
      repository: 'octo/app',
      branch: 'main',
      ciphertext: sealed.ciphertext,
      key_version: sealed.keyVersion,
      account_login: 'octo',
      updated_at: microTimestamp,
    }
    state.ownerOrg = NEW_ORG
    const statusRes = await getCodeSync(c, 'com.example.app')
    expect(await statusRes.json()).toMatchObject({ configured: false, repository: null })

    // Blank-token save after transfer cannot reuse the former org's saved token.
    await expect(putCodeSync(c, USER_1, { app_id: 'com.example.app', repository: 'octo/app', branch: 'dev', token: '' }))
      .rejects.toMatchObject({ status: 400, cause: { error: 'invalid_token' } })

    // Terminal git sync after transfer rejects the former org's token with 409 code_sync_owner_changed.
    await expect(terminalGitSync(c, 'push', 'sess-1', { app_id: 'com.example.app' }, USER_1, { authType: 'jwt', userId: USER_1 } as never))
      .rejects.toMatchObject({ status: 409, cause: { error: 'code_sync_owner_changed' } })

    // Same org, unreadable saved ciphertext on blank-token save returns actionable 409 instead of 500.
    state.ownerOrg = OLD_ORG
    state.codeSyncRow = { ...state.codeSyncRow, ciphertext: 'corrupt-ciphertext' }
    await expect(putCodeSync(c, USER_1, { app_id: 'com.example.app', repository: 'octo/app', branch: 'dev', token: '' }))
      .rejects.toMatchObject({ status: 409, cause: { error: 'code_sync_token_unreadable' } })

    // Same org, unchanged row with microsecond updated_at::text passes verbatim to conditional UPDATE and succeeds.
    state.queries = []
    state.codeSyncRow = { ...state.codeSyncRow, ciphertext: sealed.ciphertext }
    state.codeSyncUpdateMatches = true
    const ghFetch = async (url: string) => url.endsWith('/user')
      ? Response.json({ login: 'octo' })
      : Response.json({ permissions: { push: true }, default_branch: 'main' })
    const branchRes = await putCodeSync(c, USER_1, { app_id: 'com.example.app', repository: 'octo/app', branch: 'dev', token: '' }, ghFetch)
    expect(branchRes.status).toBe(200)
    expect(state.queries.find(q => q.sql.includes('FROM public.app_code_sync'))?.sql).toContain('updated_at::text AS updated_at')
    const branchUpdate = state.queries.find(q => q.sql.startsWith('UPDATE public.app_code_sync'))
    expect(branchUpdate?.params?.[6]).toBe(microTimestamp)
    expect(branchUpdate?.sql).not.toContain('ciphertext =')

    // Same org, valid token, but row changed concurrently while GitHub verified -> 409 code_sync_conflict (no stale token write-back).
    state.codeSyncUpdateMatches = false
    await expect(putCodeSync(c, USER_1, { app_id: 'com.example.app', repository: 'octo/app', branch: 'dev', token: '' }, ghFetch))
      .rejects.toMatchObject({ status: 409, cause: { error: 'code_sync_conflict' } })

    // Full save that pauses during GitHub verification while app transfers to org-2 must fail with 409
    // instead of overwriting org-2's row with owner_org = org-1.
    state.ownerOrg = ORG_1
    state.queries = []
    state.txQueries = []
    const ghFetchDuringTransfer = async (url: string) => {
      state.ownerOrg = ORG_2
      return url.endsWith('/user')
        ? Response.json({ login: 'octo' })
        : Response.json({ permissions: { push: true }, default_branch: 'main' })
    }
    const ghToken = 'github_pat_11AAAAAAA0abcdefghijklmnopqrstuvwxyz0123456789'
    await expect(putCodeSync(c, USER_1, { app_id: 'com.example.app', repository: 'octo/app', branch: 'main', token: ghToken }, ghFetchDuringTransfer))
      .rejects.toMatchObject({ status: 409, cause: { error: 'code_sync_conflict' } })
    expect(state.txQueries.some(q => q.sql.replace(/\s+/g, ' ').includes('SELECT owner_org FROM public.apps WHERE app_id = $1 FOR UPDATE'))).toBe(true)
    expect(state.txQueries.some(q => q.sql.includes('INSERT INTO public.app_code_sync'))).toBe(false)

    // Saving over or deleting a former org's row after transfer must NOT leak the former org's repo in destination audit logs.
    state.ownerOrg = ORG_2
    state.codeSyncRow = {
      app_id: 'com.example.app',
      owner_org: ORG_1,
      provider: 'github',
      repository: 'secret-former-org/private-repo',
      branch: 'secret-branch',
      ciphertext: sealed.ciphertext,
      key_version: sealed.keyVersion,
      account_login: 'former-user',
      updated_at: microTimestamp,
    }
    state.queries = []
    const saveAfterTransfer = await putCodeSync(c, USER_2, { app_id: 'com.example.app', repository: 'org2/app', branch: 'main', token: ghToken }, ghFetch)
    expect(saveAfterTransfer.status).toBe(200)
    const saveAudit = state.queries.find(q => q.sql.includes('INSERT INTO public.audit_logs'))
    expect(saveAudit?.params?.[2]).toBe('INSERT')
    expect(saveAudit?.params?.[3]).toBe(ORG_2)
    expect(saveAudit?.params?.[4]).toBeNull()

    state.queries = []
    const delAfterTransfer = await deleteCodeSync(c, USER_2, 'com.example.app')
    expect(delAfterTransfer.status).toBe(200)
    const delAudit = state.queries.find(q => q.sql.includes('INSERT INTO public.audit_logs'))
    expect(delAudit?.params?.[2]).toBe('DELETE')
    expect(delAudit?.params?.[3]).toBe(ORG_2)
    expect(delAudit?.params?.[4]).toBeNull()
  })
})

describe('iOS registration done page & failed-device signing setup', () => {
  beforeEach(() => {
    stubTestEnv()
    state.stored = {}
    state.devices = []
    state.stores = []
    state.queries = []
    state.txQueries = []
    state.ownerOrg = ORG_1
    state.onStore = null
    state.onLoad = null
  })

  it('does not promise Ad Hoc install works when no Apple key is saved on the done page', async () => {
    const exp = Math.floor(Date.now() / 1000) + 3600
    const token = await createSignedLinkToken(envMap.BUILD_CREDENTIALS_UPLOAD_SECRET, 'ios_device_registration', {
      app_id: 'com.example.app',
      owner_org: 'org-1',
      user_id: 'user-1',
      apikey_id: null,
    }, exp)
    const makeDoneCtx = () => ({
      env: envMap,
      get: () => 'request-id',
      req: { query: () => undefined },
    }) as never

    const noKeyHtml = await (await iosRegistrationDone(makeDoneCtx(), token)).text()
    expect(noKeyHtml).toContain('This iPhone is registered')
    expect(noKeyHtml).toContain('App Store Connect API key')
    expect(noKeyHtml).not.toContain('the install link it gives will work')

    state.stored = { APPLE_KEY_ID: 'K1', APPLE_ISSUER_ID: 'I1', APPLE_KEY_CONTENT: 'KEY' }
    const withKeyHtml = await (await iosRegistrationDone(makeDoneCtx(), token)).text()
    expect(withKeyHtml).toContain('run iOS signing setup (Ad Hoc)')
  })

  it('ignores retained apple_device_id on failed devices instead of failing with 409', async () => {
    const p8 = await exportPKCS8((await generateKeyPair('ES256', { extractable: true })).privateKey)
    state.stored = { APPLE_KEY_ID: 'KEY123', APPLE_ISSUER_ID: 'ISS456', APPLE_KEY_CONTENT: p8 }
    state.devices = [
      { id: DEV_ROW_1, udid: '00008110-0001111111111111', name: 'Good iPhone', status: 'pending', apple_device_id: null },
      // Device from an earlier team that retains an old apple_device_id and fails on the current team.
      { id: DEV_ROW_2, udid: '00008110-0002222222222222', name: 'Bad iPhone', status: 'failed', apple_device_id: 'OLD_TEAM_DEV_ID' },
    ]
    const fetchMock = async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      const method = init?.method ?? 'GET'
      if (url.includes('/v1/certificates') && method === 'GET')
        return Response.json({ data: [] })
      if (url.includes('/v1/certificates') && method === 'POST') {
        const body = JSON.parse(String(init?.body)) as { data: { attributes: { csrContent: string } } }
        return Response.json({ data: { id: 'CERT1', attributes: { certificateContent: issueCertificate(body.data.attributes.csrContent), expirationDate: '2027-12-04T00:00:00Z' } } })
      }
      if (url.includes('/v1/devices') && method === 'POST') {
        const body = JSON.parse(String(init?.body)) as { data: { attributes: { udid: string } } }
        if (body.data.attributes.udid === '00008110-0002222222222222')
          return Response.json({ errors: [{ status: '409', code: 'ENTITY_ERROR', detail: 'Device already registered on another team' }] }, { status: 409 })
        state.devices[0]!.status = 'registered'
        state.devices[0]!.apple_device_id = 'DEV1'
        return Response.json({ data: { id: 'DEV1', attributes: { udid: body.data.attributes.udid, status: 'ENABLED' } } })
      }
      if (url.includes('/v1/devices') && method === 'GET')
        return Response.json({ data: [] })
      if (url.includes('/v1/bundleIds') && method === 'GET')
        return Response.json({ data: [{ id: 'BID1', attributes: { identifier: 'com.example.app' } }] })
      if (url.includes('/v1/profiles') && method === 'GET')
        return Response.json({ data: [] })
      if (url.includes('/v1/profiles') && method === 'POST')
        return Response.json({ data: { id: 'PROF1', attributes: { name: 'Capgo com.example.app AdHoc', profileContent: btoa('prof'), expirationDate: '2027-12-04T00:00:00Z' } } })
      return Response.json({ data: [] })
    }
    const result = await setupIosSigning(c, { appId: 'com.example.app', distribution: 'ad_hoc', actor: { userId: 'u1', apikeyId: null, apikeyName: null }, fetchImpl: fetchMock })
    expect(result.registered_devices).toBe(1)
    expect(result.failed_devices).toHaveLength(1)
    expect(result.failed_devices[0]?.name).toBe('Bad iPhone')
  })

  it('listRemoteIosApps returns paginated ASC apps and bundle IDs without exposing the stored .p8 key', async () => {
    const p8 = await exportPKCS8((await generateKeyPair('ES256', { extractable: true })).privateKey)
    state.stored = {
      APPLE_KEY_ID: 'KEY123',
      APPLE_ISSUER_ID: 'ISSUER456',
      APPLE_KEY_CONTENT: btoa(p8),
    }
    const requestedUrls: string[] = []
    const fetchMock = async (input: RequestInfo | URL) => {
      const url = String(input)
      requestedUrls.push(url)
      if (url === 'https://api.appstoreconnect.apple.com/v1/apps?limit=200') {
        return Response.json({
          data: [{ id: '1', attributes: { name: 'Demo One', bundleId: 'com.example.one', sku: 'SKU1' } }],
          links: { next: 'https://api.appstoreconnect.apple.com/v1/apps?limit=200&cursor=p2' },
        })
      }
      if (url === 'https://api.appstoreconnect.apple.com/v1/apps?limit=200&cursor=p2') {
        return Response.json({
          data: [{ id: '2', attributes: { name: 'Demo Two', bundleId: 'com.example.two', sku: 'SKU2' } }],
          // Non-ASC host must be ignored for SSRF safety.
          links: { next: 'https://evil.example.test/v1/apps?cursor=p3' },
        })
      }
      if (url === 'https://api.appstoreconnect.apple.com/v1/bundleIds?limit=200') {
        return Response.json({
          data: [
            { id: 'B1', attributes: { identifier: 'com.example.one' } },
            { id: 'B2', attributes: { identifier: 'com.example.two' } },
          ],
        })
      }
      throw new Error(`Unexpected URL: ${url}`)
    }

    const res = await listRemoteIosApps(c, { appId: 'com.example.app', fetchImpl: fetchMock })
    expect(res).toEqual({
      app_id: 'com.example.app',
      apps: [
        { id: '1', name: 'Demo One', bundleId: 'com.example.one', sku: 'SKU1' },
        { id: '2', name: 'Demo Two', bundleId: 'com.example.two', sku: 'SKU2' },
      ],
      bundle_ids: ['com.example.one', 'com.example.two'],
    })
    expect(requestedUrls.some(u => u.includes('evil.example.test'))).toBe(false)
    expect(JSON.stringify(res)).not.toContain('BEGIN PRIVATE KEY')
  })

  it('listRemoteIosApps returns 409 when no App Store Connect API key is stored', async () => {
    await expect(listRemoteIosApps(c, { appId: 'com.example.app' })).rejects.toMatchObject({
      status: 409,
      cause: { error: 'missing_app_store_connect_key' },
    })
  })

  it('listRemoteIosApps maps Apple 401 responses to 403 app_store_connect_unauthorized', async () => {
    const p8 = await exportPKCS8((await generateKeyPair('ES256', { extractable: true })).privateKey)
    state.stored = {
      APPLE_KEY_ID: 'KEY123',
      APPLE_ISSUER_ID: 'ISSUER456',
      APPLE_KEY_CONTENT: btoa(p8),
    }
    const fetchMock = async () => Response.json({ errors: [{ title: 'NOT_AUTHORIZED', detail: 'Invalid key' }] }, { status: 401 })
    await expect(listRemoteIosApps(c, { appId: 'com.example.app', fetchImpl: fetchMock })).rejects.toMatchObject({
      status: 403,
      cause: { error: 'app_store_connect_unauthorized' },
    })
  })

  it('listRemoteIosApps rejects with 502 instead of returning a truncated app list when ASC exceeds MAX_LIST_PAGES', async () => {
    const p8 = await exportPKCS8((await generateKeyPair('ES256', { extractable: true })).privateKey)
    state.stored = {
      APPLE_KEY_ID: 'KEY123',
      APPLE_ISSUER_ID: 'ISSUER456',
      APPLE_KEY_CONTENT: btoa(p8),
    }
    let page = 0
    const fetchMock = async (input: RequestInfo | URL) => {
      const url = String(input)
      if (url.includes('/v1/apps')) {
        page++
        return Response.json({
          data: [{ id: String(page), attributes: { name: `App ${page}`, bundleId: `com.example.app${page}`, sku: `SKU${page}` } }],
          links: { next: `https://api.appstoreconnect.apple.com/v1/apps?limit=200&cursor=p${page + 1}` },
        })
      }
      return Response.json({ data: [] })
    }
    await expect(listRemoteIosApps(c, { appId: 'com.example.app', fetchImpl: fetchMock })).rejects.toMatchObject({
      status: 502,
      cause: { error: 'app_store_connect_error' },
    })
    expect(page).toBe(10)
  })

  it('setupIosSigning creates profiles for every target in bundleIds (main app + extensions)', async () => {
    const p8 = await exportPKCS8((await generateKeyPair('ES256', { extractable: true })).privateKey)
    state.stored = {
      APPLE_KEY_ID: 'KEY123',
      APPLE_ISSUER_ID: 'ISSUER456',
      APPLE_KEY_CONTENT: btoa(p8),
    }
    const fetchMock = async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      const method = init?.method ?? 'GET'
      if (url.includes('/v1/certificates') && method === 'POST') {
        const body = JSON.parse(String(init?.body)) as { data: { attributes: { csrContent: string } } }
        return Response.json({ data: { id: 'CERT1', attributes: { certificateContent: issueCertificate(body.data.attributes.csrContent), expirationDate: '2027-12-04T00:00:00Z' } } })
      }
      if (url.includes('/v1/bundleIds') && method === 'GET') {
        const id = new URL(url).searchParams.get('filter[identifier]')
        return Response.json({ data: [{ id: `BID_${id}`, attributes: { identifier: id } }] })
      }
      if (url.includes('/v1/profiles') && method === 'GET')
        return Response.json({ data: [] })
      if (url.includes('/v1/profiles') && method === 'POST') {
        const body = JSON.parse(String(init?.body)) as { data: { attributes: { name: string } } }
        return Response.json({ data: { id: `PROF_${body.data.attributes.name}`, attributes: { name: body.data.attributes.name, profileContent: btoa('prof'), expirationDate: '2027-12-04T00:00:00Z' } } })
      }
      return Response.json({ data: [] })
    }
    const result = await setupIosSigning(c, {
      appId: 'com.example.app',
      actor,
      distribution: 'app_store',
      bundleId: 'com.example.app',
      bundleIds: ['com.example.app', 'com.example.app.NotificationService'],
      fetchImpl: fetchMock,
    })
    expect(result.profiles.map(p => p.bundle_id).sort()).toEqual([
      'com.example.app',
      'com.example.app.NotificationService',
    ])
    const savedMap = JSON.parse(state.stored.CAPGO_IOS_PROVISIONING_MAP!)
    expect(Object.keys(savedMap).sort()).toEqual([
      'com.example.app',
      'com.example.app.NotificationService',
    ])
  })
})

describe('iOS device registration pooled transaction', () => {
  beforeEach(() => {
    stubTestEnv()
    state.stored = {}
    state.queries = []
    state.txQueries = []
    state.poolConnects = 0
    state.poolReleases = 0
    state.poolDirectQueries = 0
    state.ownerOrg = ORG_1
  })

  it('pins the FOR UPDATE owner check and enrollment write to one pooled client and rejects after transfer', async () => {
    const exp = Math.floor(Date.now() / 1000) + 3600
    const token = await createSignedLinkToken(envMap.BUILD_CREDENTIALS_UPLOAD_SECRET, 'ios_device_registration', {
      app_id: 'com.example.app',
      owner_org: ORG_1,
      user_id: USER_1,
      apikey_id: null,
    }, exp)
    const plistBody = `<?xml version="1.0" encoding="UTF-8"?><plist><dict><key>UDID</key><string>00008110-000A1B2C3D4E5F60</string><key>PRODUCT</key><string>iPhone16,1</string><key>VERSION</key><string>18.0</string></dict></plist>`
    const makeCtx = () => ({
      env: envMap,
      get: () => 'request-id',
      req: {
        url: `https://api.capgo.app/build/ios/register/${token}/callback`,
        header: () => undefined,
        raw: { body: new ReadableStream({ start(ctrl) { ctrl.enqueue(new TextEncoder().encode(plistBody)); ctrl.close() } }) },
      },
      redirect: (location: string, status = 302) => new Response(null, { status, headers: { location } }),
      executionCtx: { waitUntil: () => {} },
    }) as never

    // Transfer committed before callback locked the row: rejected with 410, never inserted, pinned to 1 checked-out client.
    state.ownerOrg = ORG_2
    const transferRes = await iosRegistrationCallback(makeCtx(), token)
    expect(transferRes.status).toBe(410)
    expect(state.poolConnects).toBe(1)
    expect(state.poolReleases).toBe(1)
    expect(state.poolDirectQueries).toBe(0)
    expect(state.txQueries[0]?.sql).toMatch(/^BEGIN\b/)
    expect(state.txQueries.some(q => q.sql.replace(/\s+/g, ' ').includes('SELECT owner_org FROM public.apps WHERE app_id = $1 FOR UPDATE'))).toBe(true)
    expect(state.txQueries.some(q => q.sql.includes('INSERT INTO public.build_ios_devices'))).toBe(false)
    expect(state.txQueries.at(-1)?.sql).toBe('COMMIT')

    // Matching owner: runs FOR UPDATE + INSERT on the same pinned client and redirects to /done.
    state.txQueries = []
    state.ownerOrg = ORG_1
    const okRes = await iosRegistrationCallback(makeCtx(), token)
    expect(okRes.status).toBe(301)
    expect(okRes.headers.get('location')).toMatch(/\/done$/)
    expect(state.poolConnects).toBe(2)
    expect(state.poolReleases).toBe(2)
    expect(state.poolDirectQueries).toBe(0)
    expect(state.txQueries.some(q => q.sql.includes('INSERT INTO public.build_ios_devices'))).toBe(true)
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
