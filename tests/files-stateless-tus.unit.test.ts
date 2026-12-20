import type { Context, Next } from 'hono'
import { createHash } from 'node:crypto'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { verifyManifestSizeReceiptFacts } from '../supabase/functions/_backend/utils/manifest_size_receipt.ts'

const {
  doFetchMock,
  isIPRateLimitedMock,
  recordFailedAuthMock,
  sendDiscordAlert500Mock,
} = vi.hoisted(() => ({
  doFetchMock: vi.fn(),
  isIPRateLimitedMock: vi.fn(),
  recordFailedAuthMock: vi.fn(),
  sendDiscordAlert500Mock: vi.fn(async () => {}),
}))

vi.mock('cloudflare:workers', () => ({
  DurableObject: class {
    ctx: any
    env: any
    constructor(ctx: any, env: any) {
      this.ctx = ctx
      this.env = env
    }
  },
}))

vi.mock('hono/adapter', async importOriginal => ({
  ...await importOriginal<typeof import('hono/adapter')>(),
  getRuntimeKey: () => 'workerd',
}))

vi.mock('../supabase/functions/_backend/utils/discord.ts', () => ({
  sendDiscordAlert: vi.fn(async () => {}),
  sendDiscordAlert500: sendDiscordAlert500Mock,
}))

vi.mock('../supabase/functions/_backend/utils/hono_middleware.ts', () => ({
  middlewareKey: () => async (c: Context, next: Next) => {
    c.set('capgkey', 'legacy-api-key')
    c.set('apikey', { id: 1, user_id: '00000000-0000-0000-0000-000000000001' } as any)
    await next()
  },
}))

vi.mock('../supabase/functions/_backend/utils/rate_limit.ts', () => ({
  isIPRateLimited: isIPRateLimitedMock,
  recordFailedAuth: recordFailedAuthMock,
}))

vi.mock('../supabase/functions/_backend/utils/pg.ts', async () => {
  const { mockPgClient } = await import('./support/reylo-mock-client.ts')
  return {
    closeClient: vi.fn(async () => {}),
    getDatabaseURL: vi.fn(() => 'postgres://test'),
    getPgExecutor: vi.fn(() => ({})),
    getPgClient: vi.fn(async () => mockPgClient(vi.fn(async () => ({ rows: [] })))),
  }
})

vi.mock('../supabase/functions/_backend/utils/pg_files.ts', async () => {
  const { mockPgClient } = await import('./support/reylo-mock-client.ts')
  return {
    getUserIdFromApikey: vi.fn(async () => ({ kind: 'ok', value: '00000000-0000-0000-0000-000000000001' })),
    getAppPlanStatePg: vi.fn(async () => ({ kind: 'ok', value: { owner_org: '00000000-0000-0000-0000-000000000001', plan_valid: true } })),
    withFreshPgRetry: vi.fn(async (_c: unknown, _name: string, _client: unknown, fn: (client: any) => Promise<any>) => fn(mockPgClient(async () => ({ rows: [] })))),
  }
})

vi.mock('../supabase/functions/_backend/utils/rbac.ts', () => ({
  checkPermissionPgFreshRetry: vi.fn(async () => true),
}))

const KEY_ID = '2026-12-a'
const CAPABILITY_SECRET = 'manifest-upload-capability-secret-for-stateless-tests'
const RECEIPT_SECRET = 'receipt-secret-for-stateless-tus-tests-32b'
const ORG_ID = '00000000-0000-0000-0000-000000000001'
const APP_ID = 'com.example.stateless'
const HASH = 'a'.repeat(64)
const DELTA_PATH = `orgs/${ORG_ID}/apps/${APP_ID}/delta/${HASH}_index.js`
const ENCRYPTED_DELTA_PATH = `orgs/${ORG_ID}/apps/${APP_ID}/delta/${'1234567890abcdef'.repeat(4)}/${HASH}_index.js`
const ZIP_PATH = `orgs/${ORG_ID}/apps/${APP_ID}/1.0.0.zip`

function encodeUploadMetadata(filename: string, filetype?: string): string {
  const encode = (v: string) => btoa(String.fromCharCode(...new TextEncoder().encode(v)))
  return filetype ? `filename ${encode(filename)},filetype ${encode(filetype)}` : `filename ${encode(filename)}`
}

function makeR2Object(key: string, bytes: Uint8Array, options: { uploadedAt?: number, etag?: string, sha256?: ArrayBuffer | null, customMetadata?: Record<string, string> } = {}): R2Object {
  const sha256Buf = options.sha256 === undefined
    ? createHash('sha256').update(bytes).digest()
    : options.sha256
  const sha256ArrayBuffer = sha256Buf
    ? (sha256Buf instanceof ArrayBuffer ? sha256Buf : sha256Buf.buffer.slice(sha256Buf.byteOffset, sha256Buf.byteOffset + sha256Buf.byteLength))
    : undefined
  const etag = options.etag ?? createHash('sha256').update(bytes).digest('hex').slice(0, 32)
  return {
    key,
    size: bytes.byteLength,
    uploaded: new Date(options.uploadedAt ?? Date.now() - 5_000),
    etag,
    httpEtag: `"${etag}"`,
    version: 'v1',
    storageClass: 'Standard',
    checksums: {
      ...(sha256ArrayBuffer ? { sha256: sha256ArrayBuffer } : {}),
      toJSON: () => ({}),
    },
    customMetadata: options.customMetadata ?? {},
    httpMetadata: {},
    writeHttpMetadata: () => {},
  } as unknown as R2Object
}

function createFakeBucket() {
  const stored = new Map<string, { bytes: Uint8Array, obj: R2Object }>()
  const bucket = {
    stored,
    put: vi.fn(async (key: string, value: Uint8Array | ArrayBuffer, opts?: any) => {
      const bytes = value instanceof Uint8Array ? new Uint8Array(value) : new Uint8Array(value)
      if (opts?.sha256) {
        const expected = new Uint8Array(opts.sha256 instanceof Uint8Array ? opts.sha256 : opts.sha256)
        const actual = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))
        if (actual.length !== expected.length || actual.some((b, i) => b !== expected[i])) {
          throw new Error('The SHA-256 checksum you specified did not match what we received (10037)')
        }
      }
      const obj = makeR2Object(key, bytes, {
        sha256: opts?.sha256 instanceof ArrayBuffer ? opts.sha256 : null,
        customMetadata: opts?.customMetadata,
      })
      stored.set(key, { bytes, obj })
      return obj
    }),
    head: vi.fn(async (key: string) => stored.get(key)?.obj ?? null),
    get: vi.fn(async (key: string) => {
      const entry = stored.get(key)
      if (!entry)
        return null
      return {
        ...entry.obj,
        body: new Response(entry.bytes as Uint8Array<ArrayBuffer>).body,
      }
    }),
    delete: vi.fn(async (key: string) => {
      stored.delete(key)
    }),
    createMultipartUpload: vi.fn(),
    resumeMultipartUpload: vi.fn(),
  }
  return bucket
}

async function createFilesApp() {
  const { app: files } = await import('../supabase/functions/_backend/files/files.ts')
  const { Hono } = await import('hono/tiny')
  const app = new Hono<{ Variables: { requestId: string } }>()
  app.use('*', async (c, next) => {
    c.set('requestId', 'req-stateless-test')
    await next()
  })
  app.route('/files', files)
  return app
}

async function createCapabilityToken(path: string) {
  const { createManifestUploadCapability } = await import('../supabase/functions/_backend/utils/manifest_upload_capability.ts')
  const nowUnix = Math.floor(Date.now() / 1000)
  return await createManifestUploadCapability({
    expiresAt: nowUnix + 600,
    keyId: KEY_ID,
    manifestUploadAutoEnabled: false,
    path,
    secret: CAPABILITY_SECRET,
    versionId: 99,
  }, nowUnix)
}

function buildEnv(bucket: ReturnType<typeof createFakeBucket>) {
  return {
    ENV_NAME: 'capgo_files-prod',
    MANIFEST_UPLOAD_CAPABILITY_KEY_ID: KEY_ID,
    MANIFEST_UPLOAD_CAPABILITY_SECRET: CAPABILITY_SECRET,
    MANIFEST_SIZE_RECEIPT_SECRET: RECEIPT_SECRET,
    ATTACHMENT_BUCKET: bucket,
    ATTACHMENT_UPLOAD_HANDLER: {
      get: () => ({ fetch: doFetchMock }),
      idFromName: (name: string) => name,
    },
  }
}

describe('stateless single-part TUS uploads and delta dedup', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.stubEnv('MANIFEST_UPLOAD_CAPABILITY_KEY_ID', KEY_ID)
    vi.stubEnv('MANIFEST_UPLOAD_CAPABILITY_SECRET', CAPABILITY_SECRET)
    vi.stubEnv('MANIFEST_SIZE_RECEIPT_SECRET', RECEIPT_SECRET)
    vi.stubEnv('ENV_NAME', 'capgo_files-prod')
    isIPRateLimitedMock.mockResolvedValue({ limited: false })
    recordFailedAuthMock.mockResolvedValue(undefined)
    doFetchMock.mockResolvedValue(new Response(null, { status: 201 }))
  })

  afterEach(() => {
    vi.unstubAllEnvs()
    vi.restoreAllMocks()
  })

  it('completes POST + PATCH for <= 5 MB capability uploads with zero DO invocations and a verifiable receipt', async () => {
    const bucket = createFakeBucket()
    const env = buildEnv(bucket)
    const app = await createFilesApp()
    const capability = await createCapabilityToken(DELTA_PATH)
    const payload = new TextEncoder().encode('console.log("hello capgo");')

    const createRes = await app.fetch(new Request('https://api.capgo.app/files/upload/attachments', {
      method: 'POST',
      headers: {
        'Tus-Resumable': '1.0.0',
        'Upload-Length': String(payload.byteLength),
        'Upload-Metadata': encodeUploadMetadata(DELTA_PATH, 'application/javascript'),
        'X-Capgo-Upload-Token': capability.token,
      },
    }), env, { waitUntil: () => {} } as any)

    expect(createRes.status).toBe(201)
    const location = createRes.headers.get('Location')!
    expect(location).toContain('?t=')
    expect(createRes.headers.get('Upload-Offset')).toBe('0')
    expect(doFetchMock).not.toHaveBeenCalled()

    const patchRes = await app.fetch(new Request(location, {
      method: 'PATCH',
      headers: {
        'Tus-Resumable': '1.0.0',
        'Content-Type': 'application/offset+octet-stream',
        'Content-Length': String(payload.byteLength),
        'Upload-Offset': '0',
        'X-Capgo-Upload-Token': capability.token,
      },
      body: payload,
    }), env, { waitUntil: () => {} } as any)

    expect(patchRes.status).toBe(204)
    expect(patchRes.headers.get('Upload-Offset')).toBe(String(payload.byteLength))
    expect(doFetchMock).not.toHaveBeenCalled()
    // Capability uploads skip pre-PUT HEAD and go straight to R2.put.
    expect(bucket.head).not.toHaveBeenCalled()
    expect(bucket.put).toHaveBeenCalledTimes(1)
    expect(bucket.delete).not.toHaveBeenCalled()

    const receipt = patchRes.headers.get('X-Capgo-Manifest-Size-Receipt')!
    expect(await verifyManifestSizeReceiptFacts(RECEIPT_SECRET, 'capgo', [{ path: DELTA_PATH, receipt }])).toEqual([
      expect.objectContaining({ size: payload.byteLength, source: 'r2_upload' }),
    ])
  })

  it('skips redundant R2 PutObject for identical legacy unencrypted delta files and mints an r2_read receipt', async () => {
    const bucket = createFakeBucket()
    const payload = new TextEncoder().encode('identical-delta-content')
    bucket.stored.set(DELTA_PATH, { bytes: payload, obj: makeR2Object(DELTA_PATH, payload) })

    const env = buildEnv(bucket)
    const app = await createFilesApp()

    const createRes = await app.fetch(new Request('https://files.capgo.app/files/upload/attachments', {
      method: 'POST',
      headers: {
        'Authorization': 'legacy-api-key',
        'Tus-Resumable': '1.0.0',
        'Upload-Length': String(payload.byteLength),
        'Upload-Metadata': encodeUploadMetadata(DELTA_PATH, 'application/javascript'),
      },
    }), env, { waitUntil: () => {} } as any)

    expect(createRes.status).toBe(201)
    const location = createRes.headers.get('Location')!

    const patchRes = await app.fetch(new Request(location, {
      method: 'PATCH',
      headers: {
        'Authorization': 'legacy-api-key',
        'Tus-Resumable': '1.0.0',
        'Content-Type': 'application/offset+octet-stream',
        'Content-Length': String(payload.byteLength),
        'Upload-Offset': '0',
      },
      body: payload,
    }), env, { waitUntil: () => {} } as any)

    expect(patchRes.status).toBe(204)
    expect(doFetchMock).not.toHaveBeenCalled()
    expect(bucket.head).toHaveBeenCalledTimes(1)
    expect(bucket.put).not.toHaveBeenCalled()

    const receipt = patchRes.headers.get('X-Capgo-Manifest-Size-Receipt')!
    expect(await verifyManifestSizeReceiptFacts(RECEIPT_SECRET, 'capgo', [{ path: DELTA_PATH, receipt }])).toEqual([
      expect.objectContaining({ size: payload.byteLength, source: 'r2_read' }),
    ])
  })

  it('still writes to R2 when an existing delta object has different bytes at the same key', async () => {
    const bucket = createFakeBucket()
    const oldBytes = new TextEncoder().encode('old-content-12345')
    const newBytes = new TextEncoder().encode('new-content-12345')
    bucket.stored.set(DELTA_PATH, { bytes: oldBytes, obj: makeR2Object(DELTA_PATH, oldBytes) })

    const env = buildEnv(bucket)
    const app = await createFilesApp()

    const createRes = await app.fetch(new Request('https://files.capgo.app/files/upload/attachments', {
      method: 'POST',
      headers: {
        'Authorization': 'legacy-api-key',
        'Tus-Resumable': '1.0.0',
        'Upload-Length': String(newBytes.byteLength),
        'Upload-Metadata': encodeUploadMetadata(DELTA_PATH),
      },
    }), env, { waitUntil: () => {} } as any)

    const patchRes = await app.fetch(new Request(createRes.headers.get('Location')!, {
      method: 'PATCH',
      headers: {
        'Authorization': 'legacy-api-key',
        'Tus-Resumable': '1.0.0',
        'Content-Type': 'application/offset+octet-stream',
        'Content-Length': String(newBytes.byteLength),
        'Upload-Offset': '0',
      },
      body: newBytes,
    }), env, { waitUntil: () => {} } as any)

    expect(patchRes.status).toBe(204)
    expect(bucket.head).toHaveBeenCalledTimes(1)
    expect(bucket.put).toHaveBeenCalledTimes(1)
  })

  it('does not run dedup HEAD for encrypted delta keys or bundle zip keys', async () => {
    const { isUnencryptedContentAddressedDeltaKey } = await import('../supabase/functions/_backend/files/statelessTusUpload.ts')
    expect(isUnencryptedContentAddressedDeltaKey(DELTA_PATH)).toBe(true)
    expect(isUnencryptedContentAddressedDeltaKey(ENCRYPTED_DELTA_PATH)).toBe(false)
    expect(isUnencryptedContentAddressedDeltaKey(ZIP_PATH)).toBe(false)
  })

  it('handles zero-byte POST and creation-with-upload POST without touching the DO', async () => {
    const bucket = createFakeBucket()
    const env = buildEnv(bucket)
    const app = await createFilesApp()
    const capability = await createCapabilityToken(DELTA_PATH)

    const emptyRes = await app.fetch(new Request('https://api.capgo.app/files/upload/attachments', {
      method: 'POST',
      headers: {
        'Tus-Resumable': '1.0.0',
        'Upload-Length': '0',
        'Upload-Metadata': encodeUploadMetadata(DELTA_PATH),
        'X-Capgo-Upload-Token': capability.token,
      },
    }), env, { waitUntil: () => {} } as any)

    expect(emptyRes.status).toBe(201)
    expect(doFetchMock).not.toHaveBeenCalled()
    expect(bucket.put).toHaveBeenCalledTimes(1)
    expect(emptyRes.headers.get('X-Capgo-Manifest-Size-Receipt')).toBeTruthy()

    const inlinePayload = new TextEncoder().encode('inline-tus-body')
    const inlineRes = await app.fetch(new Request('https://api.capgo.app/files/upload/attachments', {
      method: 'POST',
      headers: {
        'Tus-Resumable': '1.0.0',
        'Content-Type': 'application/offset+octet-stream',
        'Content-Length': String(inlinePayload.byteLength),
        'Upload-Length': String(inlinePayload.byteLength),
        'Upload-Metadata': encodeUploadMetadata(DELTA_PATH),
        'X-Capgo-Upload-Token': capability.token,
      },
      body: inlinePayload,
    }), env, { waitUntil: () => {} } as any)

    expect(inlineRes.status).toBe(201)
    expect(inlineRes.headers.get('Upload-Offset')).toBe(String(inlinePayload.byteLength))
    expect(doFetchMock).not.toHaveBeenCalled()
    expect(bucket.put).toHaveBeenCalledTimes(2)
    expect(inlineRes.headers.get('X-Capgo-Manifest-Size-Receipt')).toBeTruthy()
  })

  it('promotes multi-chunk PATCHes on a stateless Location cleanly to the DO and handles HEAD fallback', async () => {
    const bucket = createFakeBucket()
    const env = buildEnv(bucket)
    const app = await createFilesApp()
    const capability = await createCapabilityToken(DELTA_PATH)

    const createRes = await app.fetch(new Request('https://api.capgo.app/files/upload/attachments', {
      method: 'POST',
      headers: {
        'Tus-Resumable': '1.0.0',
        'Upload-Length': '10',
        'Upload-Metadata': encodeUploadMetadata(DELTA_PATH, 'text/plain'),
        'X-Capgo-Upload-Token': capability.token,
      },
    }), env, { waitUntil: () => {} } as any)
    const location = createRes.headers.get('Location')!

    // HEAD before any PATCH: DO returns 404, stateless fallback returns offset 0.
    doFetchMock.mockResolvedValueOnce(new Response(null, { status: 404 }))
    const headRes = await app.fetch(new Request(location, {
      method: 'HEAD',
      headers: {
        'Tus-Resumable': '1.0.0',
        'X-Capgo-Upload-Token': capability.token,
      },
    }), env, { waitUntil: () => {} } as any)
    expect(headRes.status).toBe(200)
    expect(headRes.headers.get('Upload-Offset')).toBe('0')
    expect(headRes.headers.get('Upload-Length')).toBe('10')

    // Partial chunk 1 (5 of 10 bytes): promotes to DO as creation-with-upload POST, translates 201 -> 204.
    doFetchMock.mockResolvedValueOnce(new Response(null, {
      status: 201,
      headers: {
        'Location': location.split('?')[0]!,
        'Upload-Offset': '5',
        'Tus-Resumable': '1.0.0',
      },
    }))
    const chunk1Res = await app.fetch(new Request(location, {
      method: 'PATCH',
      headers: {
        'Tus-Resumable': '1.0.0',
        'Content-Type': 'application/offset+octet-stream',
        'Content-Length': '5',
        'Upload-Offset': '0',
        'X-Capgo-Upload-Token': capability.token,
      },
      body: new Uint8Array(5),
    }), env, { waitUntil: () => {} } as any)

    expect(chunk1Res.status).toBe(204)
    expect(chunk1Res.headers.get('Upload-Offset')).toBe('5')
    expect(chunk1Res.headers.get('Location')).toBeNull()
    const promotedReq = doFetchMock.mock.calls[1]![0] as Request
    expect(promotedReq.method).toBe('POST')
    expect(promotedReq.headers.get('Upload-Length')).toBe('10')

    // Chunk 2 (Upload-Offset: 5): forwards directly to DO as PATCH with ?t= stripped.
    doFetchMock.mockResolvedValueOnce(new Response(null, { status: 204, headers: { 'Upload-Offset': '10' } }))
    const chunk2Res = await app.fetch(new Request(location, {
      method: 'PATCH',
      headers: {
        'Tus-Resumable': '1.0.0',
        'Content-Type': 'application/offset+octet-stream',
        'Content-Length': '5',
        'Upload-Offset': '5',
        'X-Capgo-Upload-Token': capability.token,
      },
      body: new Uint8Array(5),
    }), env, { waitUntil: () => {} } as any)
    expect(chunk2Res.status).toBe(204)
    const forwardedPatch = doFetchMock.mock.calls[2]![0] as Request
    expect(forwardedPatch.method).toBe('PATCH')
    expect(new URL(forwardedPatch.url).search).toBe('')
  })

  it('forwards uploads larger than BUFFER_SIZE to the DO', async () => {
    const { BUFFER_SIZE } = await import('../supabase/functions/_backend/files/util.ts')
    const bucket = createFakeBucket()
    const env = buildEnv(bucket)
    const app = await createFilesApp()
    const capability = await createCapabilityToken(DELTA_PATH)

    const createRes = await app.fetch(new Request('https://api.capgo.app/files/upload/attachments', {
      method: 'POST',
      headers: {
        'Tus-Resumable': '1.0.0',
        'Upload-Length': String(BUFFER_SIZE + 1),
        'Upload-Metadata': encodeUploadMetadata(DELTA_PATH),
        'X-Capgo-Upload-Token': capability.token,
      },
    }), env, { waitUntil: () => {} } as any)

    expect(createRes.status).toBe(201)
    expect(doFetchMock).toHaveBeenCalledTimes(1)
  })
})

describe('UploadHandler DO storage and R2 cleanup optimizations', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.stubEnv('MANIFEST_UPLOAD_CAPABILITY_KEY_ID', KEY_ID)
    vi.stubEnv('MANIFEST_UPLOAD_CAPABILITY_SECRET', CAPABILITY_SECRET)
    vi.stubEnv('MANIFEST_SIZE_RECEIPT_SECRET', RECEIPT_SECRET)
    vi.stubEnv('ENV_NAME', 'capgo_files-prod')
    isIPRateLimitedMock.mockResolvedValue({ limited: false })
    recordFailedAuthMock.mockResolvedValue(undefined)
    doFetchMock.mockResolvedValue(new Response(null, { status: 201 }))
  })

  afterEach(() => {
    vi.unstubAllEnvs()
    vi.restoreAllMocks()
  })

  it('writes only one KV key on create and skips R2.delete(tempkey) on clean completion', async () => {
    const { UploadHandler } = await import('../supabase/functions/_backend/files/uploadHandler.ts')
    const { TUS_VERSION } = await import('../supabase/functions/_backend/files/util.ts')
    const data = new Map<string, unknown>()
    const storage = {
      get: vi.fn(async (key: string) => data.get(key)),
      put: vi.fn(async (key: string, value: unknown) => { data.set(key, value) }),
      deleteAll: vi.fn(async () => data.clear()),
      deleteAlarm: vi.fn(async () => {}),
      setAlarm: vi.fn(async () => {}),
      getAlarm: vi.fn(async () => Date.now() + 86_400_000),
    }
    const bucket = createFakeBucket()
    const handler = new UploadHandler({ id: { toString: () => 'do-opt-1' }, storage, waitUntil: () => {} } as any, {
      ATTACHMENT_BUCKET: bucket as any,
      MANIFEST_SIZE_RECEIPT_SECRET: RECEIPT_SECRET,
      ENV_NAME: 'capgo_files-prod',
    } as any)

    const createRes = await handler.fetch(new Request('http://localhost/files/upload/attachments', {
      method: 'POST',
      headers: {
        'Tus-Resumable': TUS_VERSION,
        'Upload-Length': '5',
        'Upload-Metadata': encodeUploadMetadata(DELTA_PATH),
      },
    }))
    expect(createRes.status).toBe(201)
    // Only one KV put (combined state) + one setAlarm.
    expect(storage.put).toHaveBeenCalledTimes(1)
    expect(storage.setAlarm).toHaveBeenCalledTimes(1)

    const patchRes = await handler.fetch(new Request(`http://localhost/files/upload/attachments/${DELTA_PATH}`, {
      method: 'PATCH',
      headers: {
        'Tus-Resumable': TUS_VERSION,
        'Content-Type': 'application/offset+octet-stream',
        'Upload-Offset': '0',
      },
      body: new Uint8Array([1, 2, 3, 4, 5]),
    }))
    expect(patchRes.status).toBe(204)
    expect(bucket.put).toHaveBeenCalledTimes(1)
    // No temp object was ever created, so cleanup must not issue a wasted R2 DeleteObject.
    expect(bucket.delete).not.toHaveBeenCalled()
    // Cached alarm state means expirationTime() does not issue a post-cleanup getAlarm() read.
    expect(storage.getAlarm).not.toHaveBeenCalled()
  })

  it('performs zero DO storage writes or alarms for zero-byte create uploads', async () => {
    const { UploadHandler } = await import('../supabase/functions/_backend/files/uploadHandler.ts')
    const { TUS_VERSION } = await import('../supabase/functions/_backend/files/util.ts')
    const storage = {
      get: vi.fn(async () => undefined),
      put: vi.fn(async () => {}),
      deleteAll: vi.fn(async () => {}),
      deleteAlarm: vi.fn(async () => {}),
      setAlarm: vi.fn(async () => {}),
      getAlarm: vi.fn(async () => null),
    }
    const bucket = createFakeBucket()
    const handler = new UploadHandler({ id: { toString: () => 'do-opt-zero' }, storage, waitUntil: () => {} } as any, {
      ATTACHMENT_BUCKET: bucket as any,
      MANIFEST_SIZE_RECEIPT_SECRET: RECEIPT_SECRET,
      ENV_NAME: 'capgo_files-prod',
    } as any)

    const res = await handler.fetch(new Request('http://localhost/files/upload/attachments', {
      method: 'POST',
      headers: {
        'Tus-Resumable': TUS_VERSION,
        'Upload-Length': '0',
        'Upload-Metadata': encodeUploadMetadata(DELTA_PATH),
      },
    }))
    expect(res.status).toBe(201)
    expect(storage.put).not.toHaveBeenCalled()
    expect(storage.setAlarm).not.toHaveBeenCalled()
    expect(storage.deleteAll).not.toHaveBeenCalled()
    expect(storage.deleteAlarm).not.toHaveBeenCalled()
    expect(bucket.delete).not.toHaveBeenCalled()
  })

  it('deletes tempkey() during cleanup when a partial chunk was actually stashed', async () => {
    const { UploadHandler } = await import('../supabase/functions/_backend/files/uploadHandler.ts')
    const { TUS_VERSION } = await import('../supabase/functions/_backend/files/util.ts')
    const data = new Map<string, unknown>()
    const storage = {
      get: vi.fn(async (key: string) => data.get(key)),
      put: vi.fn(async (key: string, value: unknown) => { data.set(key, value) }),
      deleteAll: vi.fn(async () => data.clear()),
      deleteAlarm: vi.fn(async () => {}),
      setAlarm: vi.fn(async () => {}),
      getAlarm: vi.fn(async () => Date.now() + 86_400_000),
    }
    const bucket = createFakeBucket()
    const handler = new UploadHandler({ id: { toString: () => 'do-opt-partial' }, storage, waitUntil: () => {} } as any, {
      ATTACHMENT_BUCKET: bucket as any,
      MANIFEST_SIZE_RECEIPT_SECRET: RECEIPT_SECRET,
      ENV_NAME: 'capgo_files-prod',
    } as any)

    await handler.fetch(new Request('http://localhost/files/upload/attachments', {
      method: 'POST',
      headers: {
        'Tus-Resumable': TUS_VERSION,
        'Upload-Length': '10',
        'Upload-Metadata': encodeUploadMetadata(DELTA_PATH),
      },
    }))
    const partialRes = await handler.fetch(new Request(`http://localhost/files/upload/attachments/${DELTA_PATH}`, {
      method: 'PATCH',
      headers: {
        'Tus-Resumable': TUS_VERSION,
        'Content-Type': 'application/offset+octet-stream',
        'Upload-Offset': '0',
      },
      body: new Uint8Array([1, 2, 3, 4]),
    }))
    expect(partialRes.status).toBe(204)
    expect(bucket.stored.has('temporary/do-opt-partial')).toBe(true)

    const finalRes = await handler.fetch(new Request(`http://localhost/files/upload/attachments/${DELTA_PATH}`, {
      method: 'PATCH',
      headers: {
        'Tus-Resumable': TUS_VERSION,
        'Content-Type': 'application/offset+octet-stream',
        'Upload-Offset': '4',
      },
      body: new Uint8Array([5, 6, 7, 8, 9, 10]),
    }))
    expect(finalRes.status).toBe(204)
    expect(bucket.delete).toHaveBeenCalledWith('temporary/do-opt-partial')
  })

  it('preserves X-Checksum-Sha256 when promoting a checksum-bearing partial upload to the DO', async () => {
    const { parseChecksum } = await import('../supabase/functions/_backend/files/parse.ts')
    const { buildDoPromotionCreateRequest } = await import('../supabase/functions/_backend/files/statelessTusUpload.ts')
    const { X_CHECKSUM_SHA256 } = await import('../supabase/functions/_backend/files/util.ts')
    const expectedHash = new Uint8Array(createHash('sha256').update('full-payload-bytes').digest())
    const expectedBase64 = createHash('sha256').update('full-payload-bytes').digest('base64')

    const req = buildDoPromotionCreateRequest(
      `https://files.capgo.app/files/upload/attachments/${ZIP_PATH}?t=tok`,
      ZIP_PATH,
      18,
      'application/zip',
      expectedBase64,
      'req-promo-checksum',
      new TextEncoder().encode('full-'),
      new AbortController().signal,
      'session-123',
    )

    expect(req.headers.get(X_CHECKSUM_SHA256)).toBe(expectedBase64)
    expect(req.headers.get('Upload-Checksum')).toBeNull()
    const parsed = parseChecksum(req.headers)
    expect(parsed).toBeDefined()
    expect(Array.from(parsed!)).toEqual(Array.from(expectedHash))
  })

  it('HEAD on a replacement stateless upload returns offset 0 until this session writes to R2, then reports completion', async () => {
    const { AttachmentUploadHandler } = await import('../supabase/functions/_backend/files/uploadHandler.ts')
    const { TUS_VERSION } = await import('../supabase/functions/_backend/files/util.ts')
    const bucket = createFakeBucket()
    const oldBytes = new TextEncoder().encode('old-bundle-v1')
    const newBytes = new TextEncoder().encode('new-replacement-bundle-v2')
    // Pre-existing object at the exact same key from an earlier upload (no matching session ID).
    bucket.stored.set(ZIP_PATH, { bytes: oldBytes, obj: makeR2Object(ZIP_PATH, oldBytes) })

    const storageMap = new Map<string, any>()
    const state = {
      id: { toString: () => 'do-replace-head' },
      storage: {
        get: vi.fn(async (key: string) => storageMap.get(key)),
        put: vi.fn(async (key: string, value: any) => { storageMap.set(key, value) }),
        delete: vi.fn(async (key: string) => { storageMap.delete(key) }),
        deleteAll: vi.fn(async () => { storageMap.clear() }),
        getAlarm: vi.fn(async () => null),
        setAlarm: vi.fn(async () => {}),
        deleteAlarm: vi.fn(async () => {}),
      },
    }
    const doEnv = {
      ENV_NAME: 'capgo_files-prod',
      ATTACHMENT_BUCKET: bucket,
      MANIFEST_SIZE_RECEIPT_SECRET: RECEIPT_SECRET,
    }
    const handler = new AttachmentUploadHandler(state as any, doEnv as any)
    doFetchMock.mockImplementation((req: Request) => handler.fetch(req))

    const app = await createFilesApp()
    const env = buildEnv(bucket)

    // 1. Start a new stateless replacement upload at ZIP_PATH.
    const createRes = await app.fetch(new Request('https://files.capgo.app/files/upload/attachments', {
      method: 'POST',
      headers: {
        'Authorization': 'legacy-api-key',
        'Tus-Resumable': TUS_VERSION,
        'Upload-Length': String(newBytes.byteLength),
        'Upload-Metadata': encodeUploadMetadata(ZIP_PATH, 'application/zip'),
      },
    }), env, { waitUntil: () => {} } as any)
    expect(createRes.status).toBe(201)
    const location = createRes.headers.get('Location')!

    // 2. Client disconnects before PATCH and retries with HEAD: must NOT report the old object as complete.
    const headBeforePatch = await app.fetch(new Request(location, {
      method: 'HEAD',
      headers: {
        'Authorization': 'legacy-api-key',
        'Tus-Resumable': TUS_VERSION,
      },
    }), env, { waitUntil: () => {} } as any)
    expect(headBeforePatch.status).toBe(200)
    expect(headBeforePatch.headers.get('Upload-Offset')).toBe('0')
    expect(headBeforePatch.headers.get('Upload-Length')).toBe(String(newBytes.byteLength))
    expect(headBeforePatch.headers.get('X-Capgo-Manifest-Size-Receipt')).toBeNull()

    // 3. Client completes PATCH with the replacement bytes.
    const patchRes = await app.fetch(new Request(location, {
      method: 'PATCH',
      headers: {
        'Authorization': 'legacy-api-key',
        'Tus-Resumable': TUS_VERSION,
        'Content-Type': 'application/offset+octet-stream',
        'Content-Length': String(newBytes.byteLength),
        'Upload-Offset': '0',
      },
      body: newBytes,
    }), env, { waitUntil: () => {} } as any)
    expect(patchRes.status).toBe(204)

    // 4. Subsequent HEAD with the same session token now recognizes completion and returns the new offset + receipt.
    const headAfterPatch = await app.fetch(new Request(location, {
      method: 'HEAD',
      headers: {
        'Authorization': 'legacy-api-key',
        'Tus-Resumable': TUS_VERSION,
      },
    }), env, { waitUntil: () => {} } as any)
    expect(headAfterPatch.status).toBe(200)
    expect(headAfterPatch.headers.get('Upload-Offset')).toBe(String(newBytes.byteLength))
    expect(headAfterPatch.headers.get('Upload-Length')).toBe(String(newBytes.byteLength))
    expect(headAfterPatch.headers.get('X-Capgo-Manifest-Size-Receipt')).toBeTruthy()
  })

  it('ignores older partial DO upload state on HEAD and rejects mismatched-session nonzero PATCHes', async () => {
    const { AttachmentUploadHandler } = await import('../supabase/functions/_backend/files/uploadHandler.ts')
    const { TUS_VERSION } = await import('../supabase/functions/_backend/files/util.ts')
    const bucket = createFakeBucket()
    const storageMap = new Map<string, any>()
    const state = {
      id: { toString: () => 'do-stale-partial' },
      storage: {
        get: vi.fn(async (key: string) => storageMap.get(key)),
        put: vi.fn(async (key: string, value: any) => { storageMap.set(key, value) }),
        delete: vi.fn(async (key: string) => { storageMap.delete(key) }),
        deleteAll: vi.fn(async () => { storageMap.clear() }),
        getAlarm: vi.fn(async () => null),
        setAlarm: vi.fn(async () => {}),
        deleteAlarm: vi.fn(async () => {}),
      },
    }
    const doEnv = {
      ENV_NAME: 'capgo_files-prod',
      ATTACHMENT_BUCKET: bucket,
      MANIFEST_SIZE_RECEIPT_SECRET: RECEIPT_SECRET,
    }
    const handler = new AttachmentUploadHandler(state as any, doEnv as any)
    doFetchMock.mockImplementation((req: Request) => handler.fetch(req))

    // Seed an older, partially uploaded DO session at ZIP_PATH (offset 4 of 10).
    await handler.fetch(new Request('http://localhost/files/upload/attachments', {
      method: 'POST',
      headers: {
        'Tus-Resumable': TUS_VERSION,
        'Upload-Length': '10',
        'Upload-Metadata': encodeUploadMetadata(ZIP_PATH, 'application/zip'),
      },
    }))
    const oldPartial = await handler.fetch(new Request(`http://localhost/files/upload/attachments/${ZIP_PATH}`, {
      method: 'PATCH',
      headers: {
        'Tus-Resumable': TUS_VERSION,
        'Content-Type': 'application/offset+octet-stream',
        'Upload-Offset': '0',
      },
      body: new Uint8Array([1, 2, 3, 4]),
    }))
    expect(oldPartial.status).toBe(204)

    // Start a NEW stateless upload for the same ZIP_PATH.
    const app = await createFilesApp()
    const env = buildEnv(bucket)
    const createRes = await app.fetch(new Request('https://files.capgo.app/files/upload/attachments', {
      method: 'POST',
      headers: {
        'Authorization': 'legacy-api-key',
        'Tus-Resumable': TUS_VERSION,
        'Upload-Length': '12',
        'Upload-Metadata': encodeUploadMetadata(ZIP_PATH, 'application/zip'),
      },
    }), env, { waitUntil: () => {} } as any)
    expect(createRes.status).toBe(201)
    const location = createRes.headers.get('Location')!

    // HEAD with the new stateless token must NOT return the older DO session's offset 4.
    const headRes = await app.fetch(new Request(location, {
      method: 'HEAD',
      headers: {
        'Authorization': 'legacy-api-key',
        'Tus-Resumable': TUS_VERSION,
      },
    }), env, { waitUntil: () => {} } as any)
    expect(headRes.status).toBe(200)
    expect(headRes.headers.get('Upload-Offset')).toBe('0')
    expect(headRes.headers.get('Upload-Length')).toBe('12')

    // A nonzero PATCH carrying the new session token must be rejected rather than splicing onto the older DO prefix.
    const splicedPatch = await app.fetch(new Request(location, {
      method: 'PATCH',
      headers: {
        'Authorization': 'legacy-api-key',
        'Tus-Resumable': TUS_VERSION,
        'Content-Type': 'application/offset+octet-stream',
        'Upload-Offset': '4',
      },
      body: new Uint8Array([5, 6, 7, 8, 9, 10, 11, 12]),
    }), env, { waitUntil: () => {} } as any)
    expect(splicedPatch.status).toBe(404)
  })

  it('HEAD acknowledges completion for deduplicated legacy unencrypted delta uploads without retransmitting', async () => {
    const { TUS_VERSION } = await import('../supabase/functions/_backend/files/util.ts')
    const bucket = createFakeBucket()
    const payload = new TextEncoder().encode('identical-dedup-content')
    bucket.stored.set(DELTA_PATH, { bytes: payload, obj: makeR2Object(DELTA_PATH, payload) })
    const env = buildEnv(bucket)
    const app = await createFilesApp()

    const createRes = await app.fetch(new Request('https://files.capgo.app/files/upload/attachments', {
      method: 'POST',
      headers: {
        'Authorization': 'legacy-api-key',
        'Tus-Resumable': TUS_VERSION,
        'Upload-Length': String(payload.byteLength),
        'Upload-Metadata': encodeUploadMetadata(DELTA_PATH, 'application/javascript'),
      },
    }), env, { waitUntil: () => {} } as any)
    expect(createRes.status).toBe(201)
    const location = createRes.headers.get('Location')!

    const patchRes = await app.fetch(new Request(location, {
      method: 'PATCH',
      headers: {
        'Authorization': 'legacy-api-key',
        'Tus-Resumable': TUS_VERSION,
        'Content-Type': 'application/offset+octet-stream',
        'Content-Length': String(payload.byteLength),
        'Upload-Offset': '0',
      },
      body: payload,
    }), env, { waitUntil: () => {} } as any)
    expect(patchRes.status).toBe(204)
    expect(bucket.put).not.toHaveBeenCalled()

    // Retry HEAD after lost 204 must acknowledge completion with offset + receipt and zero DO calls.
    const headRes = await app.fetch(new Request(location, {
      method: 'HEAD',
      headers: {
        'Authorization': 'legacy-api-key',
        'Tus-Resumable': TUS_VERSION,
      },
    }), env, { waitUntil: () => {} } as any)
    expect(headRes.status).toBe(200)
    expect(headRes.headers.get('Upload-Offset')).toBe(String(payload.byteLength))
    expect(headRes.headers.get('Upload-Length')).toBe(String(payload.byteLength))
    expect(headRes.headers.get('X-Capgo-Manifest-Size-Receipt')).toBeTruthy()
    expect(doFetchMock).not.toHaveBeenCalled()
  })

  it('binds creation-with-upload completions to a signed session so HEAD ignores older partial DO state', async () => {
    const { AttachmentUploadHandler } = await import('../supabase/functions/_backend/files/uploadHandler.ts')
    const { TUS_VERSION } = await import('../supabase/functions/_backend/files/util.ts')
    const bucket = createFakeBucket()
    const storageMap = new Map<string, any>()
    const state = {
      id: { toString: () => 'do-cwu-session' },
      storage: {
        get: vi.fn(async (key: string) => storageMap.get(key)),
        put: vi.fn(async (key: string, value: any) => { storageMap.set(key, value) }),
        delete: vi.fn(async (key: string) => { storageMap.delete(key) }),
        deleteAll: vi.fn(async () => { storageMap.clear() }),
        getAlarm: vi.fn(async () => null),
        setAlarm: vi.fn(async () => {}),
        deleteAlarm: vi.fn(async () => {}),
      },
    }
    const doEnv = {
      ENV_NAME: 'capgo_files-prod',
      ATTACHMENT_BUCKET: bucket,
      MANIFEST_SIZE_RECEIPT_SECRET: RECEIPT_SECRET,
    }
    const handler = new AttachmentUploadHandler(state as any, doEnv as any)
    doFetchMock.mockImplementation((req: Request) => handler.fetch(req))

    // Seed an older, partially uploaded DO session at ZIP_PATH (offset 4 of 10).
    await handler.fetch(new Request('http://localhost/files/upload/attachments', {
      method: 'POST',
      headers: {
        'Tus-Resumable': TUS_VERSION,
        'Upload-Length': '10',
        'Upload-Metadata': encodeUploadMetadata(ZIP_PATH, 'application/zip'),
      },
    }))
    await handler.fetch(new Request(`http://localhost/files/upload/attachments/${ZIP_PATH}`, {
      method: 'PATCH',
      headers: {
        'Tus-Resumable': TUS_VERSION,
        'Content-Type': 'application/offset+octet-stream',
        'Upload-Offset': '0',
      },
      body: new Uint8Array([1, 2, 3, 4]),
    }))

    // Complete a new creation-with-upload POST for ZIP_PATH.
    const app = await createFilesApp()
    const env = buildEnv(bucket)
    const replacement = new TextEncoder().encode('complete-replacement-body')
    const createRes = await app.fetch(new Request('https://files.capgo.app/files/upload/attachments', {
      method: 'POST',
      headers: {
        'Authorization': 'legacy-api-key',
        'Tus-Resumable': TUS_VERSION,
        'Content-Type': 'application/offset+octet-stream',
        'Content-Length': String(replacement.byteLength),
        'Upload-Length': String(replacement.byteLength),
        'Upload-Metadata': encodeUploadMetadata(ZIP_PATH, 'application/zip'),
      },
      body: replacement,
    }), env, { waitUntil: () => {} } as any)
    expect(createRes.status).toBe(201)
    const location = createRes.headers.get('Location')!
    expect(location).toContain('?t=')

    // Subsequent HEAD on Location must ignore the older partial DO state and report the completed replacement.
    const headRes = await app.fetch(new Request(location, {
      method: 'HEAD',
      headers: {
        'Authorization': 'legacy-api-key',
        'Tus-Resumable': TUS_VERSION,
      },
    }), env, { waitUntil: () => {} } as any)
    expect(headRes.status).toBe(200)
    expect(headRes.headers.get('Upload-Offset')).toBe(String(replacement.byteLength))
    expect(headRes.headers.get('Upload-Length')).toBe(String(replacement.byteLength))
    expect(headRes.headers.get('X-Capgo-Manifest-Size-Receipt')).toBeTruthy()
  })

  it('clears stale zero-offset DO state when a subsequent creation-with-upload completes in one shot', async () => {
    const { AttachmentUploadHandler } = await import('../supabase/functions/_backend/files/uploadHandler.ts')
    const { TUS_VERSION } = await import('../supabase/functions/_backend/files/util.ts')
    const bucket = createFakeBucket()
    const storageMap = new Map<string, any>()
    const state = {
      id: { toString: () => 'do-clear-zero-offset' },
      storage: {
        get: vi.fn(async (key: string) => storageMap.get(key)),
        put: vi.fn(async (key: string, value: any) => { storageMap.set(key, value) }),
        delete: vi.fn(async (key: string) => { storageMap.delete(key) }),
        deleteAll: vi.fn(async () => { storageMap.clear() }),
        getAlarm: vi.fn(async () => null),
        setAlarm: vi.fn(async () => {}),
        deleteAlarm: vi.fn(async () => {}),
      },
    }
    const handler = new AttachmentUploadHandler(state as any, {
      ENV_NAME: 'capgo_files-prod',
      ATTACHMENT_BUCKET: bucket,
    } as any)

    // 1. Empty POST persists zero-offset state in the DO.
    const emptyPost = await handler.fetch(new Request('http://localhost/files/upload/attachments', {
      method: 'POST',
      headers: {
        'Tus-Resumable': TUS_VERSION,
        'Upload-Length': '50',
        'Upload-Metadata': encodeUploadMetadata(ZIP_PATH, 'application/zip'),
      },
    }))
    expect(emptyPost.status).toBe(201)
    expect(storageMap.size).toBeGreaterThan(0)

    // 2. Subsequent single-part creation-with-upload POST completes and clears the stale DO state.
    const body = new TextEncoder().encode('fresh-complete-body')
    const cwuPost = await handler.fetch(new Request('http://localhost/files/upload/attachments', {
      method: 'POST',
      headers: {
        'Tus-Resumable': TUS_VERSION,
        'Content-Type': 'application/offset+octet-stream',
        'Content-Length': String(body.byteLength),
        'Upload-Length': String(body.byteLength),
        'Upload-Metadata': encodeUploadMetadata(ZIP_PATH, 'application/zip'),
      },
      body,
    }))
    expect(cwuPost.status).toBe(201)
    expect(storageMap.size).toBe(0)

    // 3. HEAD now reports the completed R2 object rather than stale offset 0 / length 50.
    const headRes = await handler.fetch(new Request(`http://localhost/files/upload/attachments/${ZIP_PATH}`, {
      method: 'HEAD',
      headers: { 'Tus-Resumable': TUS_VERSION },
    }))
    expect(headRes.status).toBe(200)
    expect(headRes.headers.get('Upload-Offset')).toBe(String(body.byteLength))
    expect(headRes.headers.get('Upload-Length')).toBe(String(body.byteLength))
  })
})

describe('files_edge_cache snippet miss avoids duplicate caches.default entries', () => {
  const originalCaches = globalThis.caches

  afterEach(() => {
    globalThis.caches = originalCaches
  })

  it('skips inner caches.default match and put when x-capgo-files-snippet is set', async () => {
    const match = vi.fn(async () => null)
    const put = vi.fn(async () => {})
    globalThis.caches = { default: { match, put } } as any

    const bucket = createFakeBucket()
    const payload = new TextEncoder().encode('bundle-asset-bytes')
    bucket.stored.set(DELTA_PATH, { bytes: payload, obj: makeR2Object(DELTA_PATH, payload) })
    const app = await createFilesApp()

    const snippetMissRes = await app.fetch(
      new Request(`https://plugin.eu.capgo.app/files/read/attachments/${DELTA_PATH}`, {
        headers: { 'x-capgo-files-snippet': '1' },
      }),
      buildEnv(bucket),
      { waitUntil: () => {} } as any,
    )
    expect(snippetMissRes.status).toBe(200)
    expect(await snippetMissRes.text()).toBe('bundle-asset-bytes')
    expect(match).not.toHaveBeenCalled()
    expect(put).not.toHaveBeenCalled()

    // Non-snippet reads still populate the inner cache as before.
    const directRes = await app.fetch(
      new Request(`https://plugin.eu.capgo.app/files/read/attachments/${DELTA_PATH}`),
      buildEnv(bucket),
      { waitUntil: () => {} } as any,
    )
    expect(directRes.status).toBe(200)
    expect(match).toHaveBeenCalledTimes(1)
    expect(put).toHaveBeenCalledTimes(1)
  })
})

describe('transient R2 storage errors during TUS uploads', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    vi.stubEnv('MANIFEST_UPLOAD_CAPABILITY_KEY_ID', KEY_ID)
    vi.stubEnv('MANIFEST_UPLOAD_CAPABILITY_SECRET', CAPABILITY_SECRET)
    vi.stubEnv('MANIFEST_SIZE_RECEIPT_SECRET', RECEIPT_SECRET)
    vi.stubEnv('ENV_NAME', 'capgo_files-prod')
    isIPRateLimitedMock.mockResolvedValue({ limited: false })
    recordFailedAuthMock.mockResolvedValue(undefined)
    doFetchMock.mockResolvedValue(new Response(null, { status: 201 }))
  })

  afterEach(() => {
    vi.unstubAllEnvs()
    vi.restoreAllMocks()
  })

  async function createFilesWorkerApp() {
    const { app: files } = await import('../supabase/functions/_backend/files/files.ts')
    const { createAllCatch, createHono } = await import('../supabase/functions/_backend/utils/hono.ts')
    const { version } = await import('../supabase/functions/_backend/utils/version.ts')
    const app = createHono('files', version)
    app.route('/files', files)
    createAllCatch(app, 'files')
    return app
  }

  function speedUpRetryTimers() {
    const realSetTimeout = globalThis.setTimeout
    return vi.spyOn(globalThis, 'setTimeout').mockImplementation(((fn: (...args: any[]) => void, _ms?: number, ...args: any[]) => {
      return realSetTimeout(fn, 0, ...args)
    }) as typeof setTimeout)
  }

  it('returns retryable 503 without Discord 500 alert when stateless PATCH hits R2 put 10001 and object is absent', async () => {
    speedUpRetryTimers()
    const { TUS_VERSION } = await import('../supabase/functions/_backend/files/util.ts')
    const bucket = createFakeBucket()
    bucket.put.mockRejectedValue(new Error('put: We encountered an internal error. Please try again. (10001)'))
    const env = buildEnv(bucket)
    const app = await createFilesWorkerApp()
    const payload = new TextEncoder().encode('delta-bundle-asset-body')
    const capability = await createCapabilityToken(DELTA_PATH)

    const createRes = await app.fetch(new Request('https://api.capgo.app/files/upload/attachments', {
      method: 'POST',
      headers: {
        'Tus-Resumable': TUS_VERSION,
        'Upload-Length': String(payload.byteLength),
        'Upload-Metadata': encodeUploadMetadata(DELTA_PATH, 'application/javascript'),
        'X-Capgo-Upload-Token': capability.token,
      },
    }), env, { waitUntil: () => {} } as any)
    expect(createRes.status).toBe(201)
    const location = createRes.headers.get('Location')!

    const patchRes = await app.fetch(new Request(location, {
      method: 'PATCH',
      headers: {
        'Tus-Resumable': TUS_VERSION,
        'Content-Type': 'application/offset+octet-stream',
        'Content-Length': String(payload.byteLength),
        'Upload-Offset': '0',
        'X-Capgo-Upload-Token': capability.token,
      },
      body: payload,
    }), env, { waitUntil: () => {} } as any)

    expect(patchRes.status).toBe(503)
    expect(patchRes.headers.get('Retry-After')).toBe('1')
    expect(await patchRes.json()).toMatchObject({ error: 'upstream_unavailable' })
    expect(bucket.put).toHaveBeenCalledTimes(6)
    expect(bucket.head).toHaveBeenCalledTimes(1)
    expect(sendDiscordAlert500Mock).not.toHaveBeenCalled()
  })

  it('recovers a stateless delta PATCH from R2 put 10001 when identical content-addressed bytes already exist in R2', async () => {
    speedUpRetryTimers()
    const { TUS_VERSION } = await import('../supabase/functions/_backend/files/util.ts')
    const bucket = createFakeBucket()
    const payload = new TextEncoder().encode('concurrent-delta-asset-body')
    // Simulate a concurrent upload that committed the exact same content-addressed object.
    bucket.stored.set(DELTA_PATH, { bytes: payload, obj: makeR2Object(DELTA_PATH, payload) })
    bucket.put.mockRejectedValue(new Error('put: We encountered an internal error. Please try again. (10001)'))
    const env = buildEnv(bucket)
    const app = await createFilesWorkerApp()
    const capability = await createCapabilityToken(DELTA_PATH)

    const createRes = await app.fetch(new Request('https://api.capgo.app/files/upload/attachments', {
      method: 'POST',
      headers: {
        'Tus-Resumable': TUS_VERSION,
        'Upload-Length': String(payload.byteLength),
        'Upload-Metadata': encodeUploadMetadata(DELTA_PATH, 'application/javascript'),
        'X-Capgo-Upload-Token': capability.token,
      },
    }), env, { waitUntil: () => {} } as any)
    expect(createRes.status).toBe(201)
    const location = createRes.headers.get('Location')!

    const patchRes = await app.fetch(new Request(location, {
      method: 'PATCH',
      headers: {
        'Tus-Resumable': TUS_VERSION,
        'Content-Type': 'application/offset+octet-stream',
        'Content-Length': String(payload.byteLength),
        'Upload-Offset': '0',
        'X-Capgo-Upload-Token': capability.token,
      },
      body: payload,
    }), env, { waitUntil: () => {} } as any)

    expect(patchRes.status).toBe(204)
    expect(patchRes.headers.get('Upload-Offset')).toBe(String(payload.byteLength))
    const receipt = patchRes.headers.get('X-Capgo-Manifest-Size-Receipt')
    expect(receipt).toBeTruthy()
    const facts = await verifyManifestSizeReceiptFacts(RECEIPT_SECRET, 'capgo', [{ path: DELTA_PATH, receipt: receipt! }])
    expect(facts?.[0]?.size).toBe(payload.byteLength)
    expect(sendDiscordAlert500Mock).not.toHaveBeenCalled()
  })

  it('rejects mismatched X-Checksum-Sha256 with 415 even when R2 put fails with 10001 and existing bytes match body', async () => {
    speedUpRetryTimers()
    const { TUS_VERSION, X_CHECKSUM_SHA256 } = await import('../supabase/functions/_backend/files/util.ts')
    const bucket = createFakeBucket()
    const payload = new TextEncoder().encode('delta-body-with-wrong-declared-checksum')
    const wrongChecksum = createHash('sha256').update('different-content').digest('base64')
    bucket.stored.set(DELTA_PATH, { bytes: payload, obj: makeR2Object(DELTA_PATH, payload) })
    bucket.put.mockRejectedValue(new Error('put: We encountered an internal error. Please try again. (10001)'))
    const env = buildEnv(bucket)
    const app = await createFilesWorkerApp()
    const capability = await createCapabilityToken(DELTA_PATH)

    const createRes = await app.fetch(new Request('https://api.capgo.app/files/upload/attachments', {
      method: 'POST',
      headers: {
        'Tus-Resumable': TUS_VERSION,
        'Upload-Length': String(payload.byteLength),
        'Upload-Metadata': encodeUploadMetadata(DELTA_PATH, 'application/javascript'),
        'X-Capgo-Upload-Token': capability.token,
        [X_CHECKSUM_SHA256]: wrongChecksum,
      },
    }), env, { waitUntil: () => {} } as any)
    expect(createRes.status).toBe(201)
    const location = createRes.headers.get('Location')!

    const patchRes = await app.fetch(new Request(location, {
      method: 'PATCH',
      headers: {
        'Tus-Resumable': TUS_VERSION,
        'Content-Type': 'application/offset+octet-stream',
        'Content-Length': String(payload.byteLength),
        'Upload-Offset': '0',
        'X-Capgo-Upload-Token': capability.token,
      },
      body: payload,
    }), env, { waitUntil: () => {} } as any)

    expect(patchRes.status).toBe(415)
    expect(bucket.head).not.toHaveBeenCalled()
  })

  it('still surfaces non-transient R2 put errors as 500 with Discord alert', async () => {
    speedUpRetryTimers()
    const { TUS_VERSION } = await import('../supabase/functions/_backend/files/util.ts')
    const bucket = createFakeBucket()
    bucket.put.mockRejectedValue(new Error('unexpected non-transient r2 failure'))
    const env = buildEnv(bucket)
    const app = await createFilesWorkerApp()
    const payload = new TextEncoder().encode('delta-body-non-transient')
    const capability = await createCapabilityToken(DELTA_PATH)

    const createRes = await app.fetch(new Request('https://api.capgo.app/files/upload/attachments', {
      method: 'POST',
      headers: {
        'Tus-Resumable': TUS_VERSION,
        'Upload-Length': String(payload.byteLength),
        'Upload-Metadata': encodeUploadMetadata(DELTA_PATH, 'application/javascript'),
        'X-Capgo-Upload-Token': capability.token,
      },
    }), env, { waitUntil: () => {} } as any)
    expect(createRes.status).toBe(201)
    const location = createRes.headers.get('Location')!

    const patchRes = await app.fetch(new Request(location, {
      method: 'PATCH',
      headers: {
        'Tus-Resumable': TUS_VERSION,
        'Content-Type': 'application/offset+octet-stream',
        'Content-Length': String(payload.byteLength),
        'Upload-Offset': '0',
        'X-Capgo-Upload-Token': capability.token,
      },
      body: payload,
    }), env, { waitUntil: () => {} } as any)

    expect(patchRes.status).toBe(500)
    expect(sendDiscordAlert500Mock).toHaveBeenCalledTimes(1)
  })

  it('returns retryable 503 without Discord alert when stateless completed HEAD hits R2 10001', async () => {
    speedUpRetryTimers()
    const { TUS_VERSION, X_CHECKSUM_SHA256 } = await import('../supabase/functions/_backend/files/util.ts')
    const bucket = createFakeBucket()
    const payload = new TextEncoder().encode('completed-head-transient-r2')
    const checksum = createHash('sha256').update(payload).digest('base64')
    const env = buildEnv(bucket)
    const app = await createFilesWorkerApp()
    const capability = await createCapabilityToken(DELTA_PATH)

    const createRes = await app.fetch(new Request('https://api.capgo.app/files/upload/attachments', {
      method: 'POST',
      headers: {
        'Tus-Resumable': TUS_VERSION,
        'Upload-Length': String(payload.byteLength),
        'Upload-Metadata': encodeUploadMetadata(DELTA_PATH, 'application/javascript'),
        'X-Capgo-Upload-Token': capability.token,
        [X_CHECKSUM_SHA256]: checksum,
      },
    }), env, { waitUntil: () => {} } as any)
    expect(createRes.status).toBe(201)
    const location = createRes.headers.get('Location')!

    bucket.head.mockRejectedValue(new Error('head: We encountered an internal error. Please try again. (10001)'))
    const headRes = await app.fetch(new Request(location, {
      method: 'HEAD',
      headers: {
        'Tus-Resumable': TUS_VERSION,
        'X-Capgo-Upload-Token': capability.token,
      },
    }), env, { waitUntil: () => {} } as any)

    expect(headRes.status).toBe(503)
    expect(headRes.headers.get('Retry-After')).toBe('1')
    expect(await headRes.text()).toBe('')
    expect(sendDiscordAlert500Mock).not.toHaveBeenCalled()
  })

  it('returns retryable 503 without X-Capgo-DO-Retryable or Discord alert when UploadHandler DO hits R2 10001', async () => {
    speedUpRetryTimers()
    const { AttachmentUploadHandler } = await import('../supabase/functions/_backend/files/uploadHandler.ts')
    const { TUS_VERSION, X_UPLOAD_HANDLER_RETRYABLE } = await import('../supabase/functions/_backend/files/util.ts')
    const bucket = createFakeBucket()
    bucket.put.mockRejectedValue(new Error('put: We encountered an internal error. Please try again. (10001)'))
    const storageMap = new Map<string, any>()
    const state = {
      id: { toString: () => 'do-r2-10001' },
      storage: {
        get: vi.fn(async (key: string) => storageMap.get(key)),
        put: vi.fn(async (key: string, value: any) => { storageMap.set(key, value) }),
        delete: vi.fn(async (key: string) => { storageMap.delete(key) }),
        deleteAll: vi.fn(async () => { storageMap.clear() }),
        getAlarm: vi.fn(async () => Date.now() + 86_400_000),
        setAlarm: vi.fn(async () => {}),
        deleteAlarm: vi.fn(async () => {}),
      },
    }
    const handler = new AttachmentUploadHandler(state as any, {
      ENV_NAME: 'capgo_files-prod',
      ATTACHMENT_BUCKET: bucket,
      MANIFEST_SIZE_RECEIPT_SECRET: RECEIPT_SECRET,
    } as any)

    const createRes = await handler.fetch(new Request('http://localhost/files/upload/attachments', {
      method: 'POST',
      headers: {
        'Tus-Resumable': TUS_VERSION,
        'Upload-Length': '5',
        'Upload-Metadata': encodeUploadMetadata(ZIP_PATH, 'application/zip'),
      },
    }))
    expect(createRes.status).toBe(201)

    const patchRes = await handler.fetch(new Request(`http://localhost/files/upload/attachments/${ZIP_PATH}`, {
      method: 'PATCH',
      headers: {
        'Tus-Resumable': TUS_VERSION,
        'Content-Type': 'application/offset+octet-stream',
        'Upload-Offset': '0',
      },
      body: new Uint8Array([1, 2, 3, 4, 5]),
    }))

    expect(patchRes.status).toBe(503)
    expect(patchRes.headers.get('Retry-After')).toBe('1')
    expect(patchRes.headers.get('Tus-Resumable')).toBe(TUS_VERSION)
    expect(patchRes.headers.get(X_UPLOAD_HANDLER_RETRYABLE)).toBeNull()
    expect(await patchRes.json()).toMatchObject({ error: 'upstream_unavailable' })
    expect(sendDiscordAlert500Mock).not.toHaveBeenCalled()
  })

  it('routes R2-origin generic internal errors to 503 upstream_unavailable while keeping DO-origin resets retryable', async () => {
    speedUpRetryTimers()
    const { AttachmentUploadHandler } = await import('../supabase/functions/_backend/files/uploadHandler.ts')
    const { TUS_VERSION, X_UPLOAD_HANDLER_RETRYABLE } = await import('../supabase/functions/_backend/files/util.ts')

    // Case 1: R2-origin "internal error; reference" on HEAD goes to upstream_unavailable with Retry-After: 1.
    const r2FailBucket = createFakeBucket()
    r2FailBucket.head.mockRejectedValue(new Error('internal error; reference = r2ref123'))
    const r2State = {
      id: { toString: () => 'do-r2-generic-ref' },
      storage: {
        get: vi.fn(async () => undefined),
        put: vi.fn(async () => {}),
        delete: vi.fn(async () => {}),
        deleteAll: vi.fn(async () => {}),
        getAlarm: vi.fn(async () => null),
        setAlarm: vi.fn(async () => {}),
        deleteAlarm: vi.fn(async () => {}),
      },
    }
    const r2Handler = new AttachmentUploadHandler(r2State as any, {
      ENV_NAME: 'capgo_files-prod',
      ATTACHMENT_BUCKET: r2FailBucket,
      MANIFEST_SIZE_RECEIPT_SECRET: RECEIPT_SECRET,
    } as any)

    const r2HeadRes = await r2Handler.fetch(new Request(`http://localhost/files/upload/attachments/${ZIP_PATH}`, {
      method: 'HEAD',
      headers: { 'Tus-Resumable': TUS_VERSION },
    }))
    expect(r2HeadRes.status).toBe(503)
    expect(r2HeadRes.headers.get('Retry-After')).toBe('1')
    expect(r2HeadRes.headers.get('Tus-Resumable')).toBe(TUS_VERSION)
    expect(r2HeadRes.headers.get(X_UPLOAD_HANDLER_RETRYABLE)).toBeNull()

    // Case 2: DO storage-origin "internal error; reference" keeps the DO reset response + retry header.
    const doFailBucket = createFakeBucket()
    const doFailState = {
      id: { toString: () => 'do-storage-generic-ref' },
      storage: {
        get: vi.fn(async () => {
          throw new Error('internal error; reference = doref456')
        }),
        put: vi.fn(async () => {}),
        delete: vi.fn(async () => {}),
        deleteAll: vi.fn(async () => {}),
        getAlarm: vi.fn(async () => null),
        setAlarm: vi.fn(async () => {}),
        deleteAlarm: vi.fn(async () => {}),
      },
    }
    const doHandler = new AttachmentUploadHandler(doFailState as any, {
      ENV_NAME: 'capgo_files-prod',
      ATTACHMENT_BUCKET: doFailBucket,
      MANIFEST_SIZE_RECEIPT_SECRET: RECEIPT_SECRET,
    } as any)

    const doHeadRes = await doHandler.fetch(new Request(`http://localhost/files/upload/attachments/${ZIP_PATH}`, {
      method: 'HEAD',
      headers: { 'Tus-Resumable': TUS_VERSION },
    }))
    expect(doHeadRes.status).toBe(503)
    expect(doHeadRes.headers.get(X_UPLOAD_HANDLER_RETRYABLE)).toBe('1')
    expect(doHeadRes.headers.get('Retry-After')).toBeNull()
    expect(sendDiscordAlert500Mock).not.toHaveBeenCalled()
  })
})
