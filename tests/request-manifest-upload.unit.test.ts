import { beforeEach, describe, expect, it, vi } from 'vitest'
import { mockPgExecutor } from './support/reylo-mock-client.ts'

vi.stubGlobal('EdgeRuntime', {})

const mocks = vi.hoisted(() => ({
  closeClient: vi.fn(async () => undefined),
  getAppPlanStatePg: vi.fn(),
  getPgExecutor: vi.fn(),
  getPgClient: vi.fn(() => ({ id: 'primary-client' })),
  checkPermissionPg: vi.fn(),
  statObject: vi.fn(async (_c: unknown, _key: string) => null as null | { size: number, etag: string | null, lastModified: number | null }),
  versionRows: [] as Array<Record<string, unknown>>,
  ownershipQuery: vi.fn(),
}))

vi.mock('../backend/functions/_backend/utils/hono_middleware.ts', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../backend/functions/_backend/utils/hono_middleware.ts')>()
  return {
    ...actual,
    middlewareKey: vi.fn(() => async (c: any, next: () => Promise<void>) => {
      c.set('auth', {
        userId: '00000000-0000-0000-0000-000000000001',
        authType: 'apikey',
        apikey: { id: 1, user_id: '00000000-0000-0000-0000-000000000001' },
        jwt: null,
      })
      c.set('apikey', { id: 1, user_id: '00000000-0000-0000-0000-000000000001' })
      c.set('capgkey', 'test-api-key')
      await next()
    }),
  }
})

vi.mock('../backend/functions/_backend/utils/pg.ts', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../backend/functions/_backend/utils/pg.ts')>()
  return {
    ...actual,
    closeClient: mocks.closeClient,
    getPgExecutor: mocks.getPgExecutor,
    getPgClient: mocks.getPgClient,
  }
})

vi.mock('../backend/functions/_backend/utils/pg_files.ts', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../backend/functions/_backend/utils/pg_files.ts')>()
  return { ...actual, getAppPlanStatePg: mocks.getAppPlanStatePg }
})

vi.mock('../backend/functions/_backend/utils/rbac.ts', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../backend/functions/_backend/utils/rbac.ts')>()
  return { ...actual, checkPermissionPg: mocks.checkPermissionPg }
})

vi.mock('../backend/functions/_backend/utils/s3.ts', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../backend/functions/_backend/utils/s3.ts')>()
  return { ...actual, s3: { ...actual.s3, statObject: mocks.statObject } }
})

const { verifyManifestSizeReceipts } = await import('../backend/functions/_backend/utils/manifest_size_receipt.ts')
const { default: apiWorker } = await import('../cloudflare_workers/api/index.ts')

function validRequestBody() {
  return {
    protocol_version: 1,
    version_id: 123,
    delta_encryption: { enabled: false },
    manifest_upload_auto_enabled: false,
    file_hash_format: 'sha256_hex',
    entries: [{
      id: 0,
      file_name: 'index.html',
      compression: 'none',
      file_hash: 'a'.repeat(64),
      uploaded_bytes_sha256: 'b'.repeat(64),
      uploaded_bytes_size: 123,
    }],
  }
}

async function postRequest(body: unknown) {
  return await apiWorker.fetch(new Request('https://api.capgo.app/private/request_manifest_upload', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  }))
}

describe('request_manifest_upload', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.unstubAllEnvs()
    vi.stubEnv('MANIFEST_UPLOAD_CAPABILITY_SECRET', 'dedicated-capability-secret-32-bytes')
    vi.stubEnv('MANIFEST_UPLOAD_CAPABILITY_KEY_ID', '2026-10-a')
    vi.stubEnv('PUBLIC_URL', 'https://api.capgo.app')
    vi.stubEnv('MANIFEST_SIZE_RECEIPT_SECRET', '')
    mocks.statObject.mockResolvedValue(null)
    mocks.versionRows = [{
      id: 123,
      appId: 'com.example.app',
      deleted: false,
      deletedAt: null,
      storageProvider: 'r2-direct',
      sessionKey: null,
    }]
    mocks.getPgExecutor.mockReturnValue(mockPgExecutor(async (text, values) => {
      if (text.includes('set_config'))
        return { rows: [{ headers: values![0] }] }
      if (text.includes('current_app_preview_apikey_rbac_id'))
        return { rows: [{ allowed: await mocks.ownershipQuery(values![0]) }] }
      return { rows: mocks.versionRows }
    }))
    mocks.ownershipQuery.mockResolvedValue(true)
    mocks.checkPermissionPg.mockResolvedValue(true)
    mocks.getAppPlanStatePg.mockResolvedValue({
      kind: 'ok',
      value: {
        owner_org: '00000000-0000-0000-0000-000000000001',
        plan_valid: true,
      },
    })
  })

  it('uses the request-invalid contract for malformed JSON', async () => {
    const response = await apiWorker.fetch(new Request('https://api.capgo.app/private/request_manifest_upload', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{',
    }))

    expect(response.status).toBe(400)
    await expect(response.json()).resolves.toMatchObject({
      error: 'error_manifest_upload_request_invalid',
      moreInfo: { field: 'body' },
    })
  })

  it('rejects a declared body larger than the bounded protocol limit', async () => {
    const response = await apiWorker.fetch(new Request('https://api.capgo.app/private/request_manifest_upload', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'content-length': String(32 * 1024 * 1024 + 1),
      },
      body: '{}',
    }))

    expect(response.status).toBe(413)
    await expect(response.json()).resolves.toMatchObject({ error: 'error_manifest_too_large' })
  })

  it('rejects client-owned path and ownership fields instead of ignoring them', async () => {
    const response = await apiWorker.fetch(new Request('https://api.capgo.app/private/request_manifest_upload', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ ...validRequestBody(), owner_org: 'attacker-selected-org' }),
    }))

    expect(response.status).toBe(400)
    await expect(response.json()).resolves.toMatchObject({
      error: 'error_manifest_upload_request_invalid',
      moreInfo: { field: 'owner_org' },
    })
  })

  it('authorizes once and returns server-selected paths with exact-path capabilities', async () => {
    const before = Math.floor(Date.now() / 1000)
    const response = await postRequest(validRequestBody())

    expect(response.status).toBe(200)
    const body = await response.json() as any
    expect(body).toMatchObject({
      protocol_version: 1,
      version_id: 123,
      default_action: 'upload_if_doesnt_exist',
      default_s3_path_prefix: 'orgs/00000000-0000-0000-0000-000000000001/apps/com.example.app/delta/',
      default_upload_target: 'capgo_tus_v1',
      upload_targets: [{
        id: 'capgo_tus_v1',
        protocol: 'tus',
        upload_url: 'https://api.capgo.app/files/upload/attachments/',
        existence_check_url_prefix: 'https://api.capgo.app/files/read/attachments/',
        authorization: {
          type: 'header',
          header_name: 'X-Capgo-Upload-Token',
        },
      }],
      entries: [{ id: 0 }],
    })
    const authorization = body.upload_targets[0].authorization
    expect(authorization.expires_at).toBeGreaterThanOrEqual(before + 599)
    expect(authorization.expires_at).toBeLessThanOrEqual(Math.floor(Date.now() / 1000) + 600)
    expect(authorization.token_prefix).toBe(`v1.2026-10-a.${authorization.expires_at}.123.0.`)
    expect(body.entries[0].s3_path_suffix).toMatch(/^[0-9a-f]{64}_index\.html$/)
    expect(body.entries[0].upload_token).toMatch(/^[\w-]{43}$/)

    expect(mocks.getPgClient).toHaveBeenCalledTimes(1)
    expect(mocks.getPgClient).toHaveBeenCalledWith(expect.anything(), false)
    expect(mocks.checkPermissionPg).toHaveBeenCalledTimes(1)
    expect(mocks.getAppPlanStatePg).toHaveBeenCalledTimes(1)
    expect(mocks.closeClient).toHaveBeenCalledTimes(1)
  })

  it('uses the configured files-service URL instead of the API request host', async () => {
    vi.stubEnv('FILES_PUBLIC_URL', 'https://files.example.invalid')
    const response = await postRequest(validRequestBody())
    const body = await response.json() as any

    expect(response.status).toBe(200)
    expect(body.upload_targets[0]).toMatchObject({
      upload_url: 'https://files.example.invalid/files/upload/attachments/',
      existence_check_url_prefix: 'https://files.example.invalid/files/read/attachments/',
    })
  })

  it('falls back to the request origin when no public files URL is configured', async () => {
    vi.stubEnv('FILES_PUBLIC_URL', '')
    vi.stubEnv('PUBLIC_URL', '')
    vi.stubEnv('SUPABASE_URL', 'https://project.supabase.co')
    const response = await postRequest(validRequestBody())
    const body = await response.json() as any

    expect(response.status).toBe(200)
    // No Supabase Edge Functions base anymore: the files routes live on the workers.
    expect(body.upload_targets[0]).toMatchObject({
      upload_url: 'https://api.capgo.app/files/upload/attachments/',
      existence_check_url_prefix: 'https://api.capgo.app/files/read/attachments/',
    })
  })

  it('uses the same non-oracle response for missing and inaccessible versions', async () => {
    mocks.versionRows = []
    const missing = await postRequest(validRequestBody())
    const missingBody = await missing.json()

    mocks.versionRows = [{
      id: 123,
      appId: 'com.example.app',
      deleted: false,
      deletedAt: null,
      storageProvider: 'r2-direct',
      sessionKey: null,
    }]
    mocks.checkPermissionPg.mockResolvedValue(false)
    const inaccessible = await postRequest(validRequestBody())

    expect(missing.status).toBe(404)
    expect(inaccessible.status).toBe(404)
    expect(await inaccessible.json()).toEqual(missingBody)
    expect(missingBody).toMatchObject({ error: 'error_version_not_found' })
  })

  it.each([
    ['deleted', { deleted: true }],
    ['finalized', { storageProvider: 'r2' }],
  ])('rejects %s versions as not uploadable', async (_state, versionOverride) => {
    mocks.versionRows = [{ ...mocks.versionRows[0], ...versionOverride }]
    const response = await postRequest(validRequestBody())

    expect(response.status).toBe(409)
    await expect(response.json()).resolves.toMatchObject({ error: 'error_version_not_uploadable' })
  })

  it('requires a stored session key for encrypted delta files', async () => {
    const body = validRequestBody()
    body.delta_encryption.enabled = true
    body.file_hash_format = 'rsa_v3_hex'
    body.entries[0]!.file_hash = 'c'.repeat(512)
    const response = await postRequest(body)

    expect(response.status).toBe(409)
    await expect(response.json()).resolves.toMatchObject({ error: 'error_delta_encryption_invalid' })
  })

  it('preserves the hosted-upload on-premise rejection contract', async () => {
    mocks.getAppPlanStatePg.mockResolvedValue({
      kind: 'ok',
      value: {
        owner_org: '00000000-0000-0000-0000-000000000001',
        plan_valid: false,
      },
    })
    const response = await postRequest(validRequestBody())

    expect(response.status).toBe(429)
    await expect(response.json()).resolves.toMatchObject({ error: 'on_premise_app' })
    expect(response.headers.get('cache-control')).toMatch(/^public, max-age=/)
  })

  it('returns retryable database_unavailable when plan state lookup fails', async () => {
    mocks.getAppPlanStatePg.mockResolvedValue({
      kind: 'db_error',
      error: new Error('Connection terminated unexpectedly'),
    })
    const response = await postRequest(validRequestBody())

    expect(response.status).toBe(503)
    await expect(response.json()).resolves.toMatchObject({
      error: 'database_unavailable',
      moreInfo: { retryAfterSeconds: 2 },
    })
  })

  it('keeps alerting upstream_unavailable when plan state lookup fails permanently', async () => {
    mocks.getAppPlanStatePg.mockResolvedValue({
      kind: 'db_error',
      error: Object.assign(new Error('column "foo" does not exist'), { code: '42703' }),
    })
    const response = await postRequest(validRequestBody())

    expect(response.status).toBe(503)
    await expect(response.json()).resolves.toMatchObject({ error: 'upstream_unavailable' })
  })

  it('encodes leading-dot manifest file names in delta storage suffixes', async () => {
    const body = validRequestBody()
    body.entries[0]!.file_name = '.htaccess'
    const response = await postRequest(body)
    const payload = await response.json() as any

    expect(response.status).toBe(200)
    expect(payload.entries[0].s3_path_suffix).toMatch(/^[0-9a-f]{64}_%2Ehtaccess$/)
    expect(payload.entries[0].s3_path_suffix).not.toContain('.htaccess')
  })

  it('returns 403 without upload tokens when a preview key does not own the version', async () => {
    mocks.ownershipQuery.mockResolvedValue(false)
    const response = await postRequest(validRequestBody())

    expect(response.status).toBe(403)
    const body = await response.json()
    expect(body).toMatchObject({ error: 'preview_version_not_owned', moreInfo: { version_id: 123 } })
    expect(body).not.toHaveProperty('entries')
    expect(mocks.ownershipQuery).toHaveBeenCalledExactlyOnceWith(123)
    expect(mocks.closeClient).toHaveBeenCalledTimes(1)
  })

  it('returns no upload tokens when the ownership lookup fails', async () => {
    mocks.ownershipQuery.mockRejectedValue(new Error('lookup failed'))
    const response = await postRequest(validRequestBody())

    expect(response.status).toBe(503)
    await expect(response.json()).resolves.not.toHaveProperty('entries')
  })

  it('fails closed when dedicated signing configuration is unavailable', async () => {
    vi.stubEnv('MANIFEST_UPLOAD_CAPABILITY_SECRET', '')
    const response = await postRequest(validRequestBody())

    expect(response.status).toBe(503)
    await expect(response.json()).resolves.toMatchObject({ error: 'upload_authorization_unavailable' })
    expect(mocks.closeClient).toHaveBeenCalledTimes(1)
  })

  it('refuses to reuse the manifest-size receipt secret', async () => {
    const reusedSecret = '0123456789abcdef0123456789abcdef'
    vi.stubEnv('MANIFEST_UPLOAD_CAPABILITY_SECRET', reusedSecret)
    vi.stubEnv('MANIFEST_SIZE_RECEIPT_SECRET', reusedSecret)
    const response = await postRequest(validRequestBody())

    expect(response.status).toBe(503)
    await expect(response.json()).resolves.toMatchObject({ error: 'upload_authorization_unavailable' })
  })

  it('returns reuse with a verifiable size receipt for objects already in storage', async () => {
    vi.stubEnv('MANIFEST_SIZE_RECEIPT_SECRET', 'receipt-secret-receipt-secret-32b')
    vi.stubEnv('S3_ACCESS_KEY_ID', 'test-access-key')
    vi.stubEnv('S3_SECRET_ACCESS_KEY', 'test-secret-key')
    vi.stubEnv('S3_BUCKET', 'capgo')
    vi.stubEnv('ENV_NAME', 'prod')
    mocks.statObject.mockResolvedValue({ size: 4321, etag: 'd41d8cd98f00b204e9800998ecf8427e', lastModified: Date.now() - 1_000 })

    const response = await postRequest(validRequestBody())
    const body = await response.json() as any

    expect(response.status).toBe(200)
    expect(mocks.statObject).toHaveBeenCalledTimes(1)
    expect(body.entries[0]).toMatchObject({ id: 0, action: 'reuse' })
    expect(body.entries[0]).not.toHaveProperty('upload_token')
    const path = `${body.default_s3_path_prefix}${body.entries[0].s3_path_suffix}`
    expect(mocks.statObject.mock.calls[0]![1]).toBe(path)
    await expect(verifyManifestSizeReceipts('receipt-secret-receipt-secret-32b', [{ path, receipt: body.entries[0].file_size_receipt }])).resolves.toEqual([4321])
  })

  it('keeps the client-side existence check when storage cannot answer', async () => {
    vi.stubEnv('MANIFEST_SIZE_RECEIPT_SECRET', 'receipt-secret-receipt-secret-32b')
    vi.stubEnv('S3_ACCESS_KEY_ID', 'test-access-key')
    vi.stubEnv('S3_SECRET_ACCESS_KEY', 'test-secret-key')
    vi.stubEnv('S3_BUCKET', 'capgo')
    mocks.statObject.mockRejectedValue(new Error('storage unavailable'))

    const response = await postRequest(validRequestBody())
    const body = await response.json() as any

    expect(response.status).toBe(200)
    expect(body.entries[0].action).toBeUndefined()
    expect(body.entries[0].upload_token).toMatch(/^[\w-]{43}$/)
  })

  it('serializes the manifest upload response JSON only once and returns application/json', async () => {
    const originalStringify = JSON.stringify
    let responseStringifyCalls = 0
    const stringifySpy = vi.spyOn(JSON, 'stringify').mockImplementation((...args: Parameters<typeof JSON.stringify>) => {
      const value = args[0] as { default_upload_target?: unknown } | null | undefined
      if (value && typeof value === 'object' && value.default_upload_target === 'capgo_tus_v1')
        responseStringifyCalls++
      return originalStringify(...args)
    })
    try {
      const response = await postRequest(validRequestBody())
      expect(response.status).toBe(200)
      expect(response.headers.get('content-type')).toBe('application/json')
      expect(responseStringifyCalls).toBe(1)
      const body = await response.json() as any
      expect(body.default_upload_target).toBe('capgo_tus_v1')
      expect(body.entries).toHaveLength(1)
    }
    finally {
      stringifySpy.mockRestore()
    }
  })
})
