import type { Context } from 'hono'
import type { MiddlewareKeyVariables } from '../backend/functions/_backend/utils/hono.ts'
import type { DeltaPackFile } from '../backend/functions/_backend/utils/bundle_zip.ts'
import type { UploadSessionClaims } from '../backend/functions/_backend/public/bundle/upload_session.ts'
import { Buffer } from 'node:buffer'
import { createHash } from 'node:crypto'
import { brotliCompressSync, brotliDecompressSync, constants } from 'node:zlib'
import AdmZip from 'adm-zip'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const persistEntriesMock = vi.fn(async () => ({ inserted: 0, alreadyPresent: false }))
const s3StatObjectMock = vi.fn()
const s3PutObjectMock = vi.fn()
const s3RemoveObjectMock = vi.fn()
const s3GetObjectRangeMock = vi.fn()
const s3ReadObjectStreamMock = vi.fn()
const capabilitySignerMock = vi.fn()
const sha256HexCalls: number[] = []

vi.mock('../backend/functions/_backend/utils/manifest_persist.ts', () => ({
  persistVersionManifestEntries: persistEntriesMock,
}))

vi.mock('../backend/functions/_backend/utils/s3.ts', async (importOriginal) => {
  const original = await importOriginal<typeof import('../backend/functions/_backend/utils/s3.ts')>()
  return {
    ...original,
    s3: {
      ...original.s3,
      statObject: s3StatObjectMock,
      putObject: s3PutObjectMock,
      removeObject: s3RemoveObjectMock,
      getObjectRange: s3GetObjectRangeMock,
      readObjectStream: s3ReadObjectStreamMock,
    },
  }
})

vi.mock('../backend/functions/_backend/utils/bundle_zip.ts', async (importOriginal) => {
  const original = await importOriginal<typeof import('../backend/functions/_backend/utils/bundle_zip.ts')>()
  return {
    ...original,
    sha256Hex: (bytes: Uint8Array) => {
      sha256HexCalls.push(bytes.byteLength)
      return original.sha256Hex(bytes)
    },
  }
})

vi.mock('../backend/functions/_backend/utils/manifest_upload_capability.ts', async (importOriginal) => {
  const original = await importOriginal<typeof import('../backend/functions/_backend/utils/manifest_upload_capability.ts')>()
  return {
    ...original,
    createManifestUploadCapabilitySigner: (...args: Parameters<typeof original.createManifestUploadCapabilitySigner>) => {
      capabilitySignerMock(...args)
      return original.createManifestUploadCapabilitySigner(...args)
    },
  }
})

const { inspectBundle, writeDeltaManifest, R2_DELTA_LIST_MIN_FILES, R2_DELTA_STORAGE_CONCURRENCY } = await import('../backend/functions/_backend/public/bundle/upload_session.ts')
const { bundleStorage, getDirectR2Bucket } = await import('../backend/functions/_backend/utils/bundle_storage.ts')
const { createManifestUploadResponse, resolveManifestUploadPaths, validateManifestUploadRequest } = await import('../backend/functions/_backend/utils/manifest_upload.ts')

const ORG_ID = '00000000-0000-0000-0000-000000000001'
const APP_ID = 'com.example.delta'
const PREFIX = `orgs/${ORG_ID}/apps/${APP_ID}/delta/`

function sha256(bytes: Uint8Array | string): string {
  return createHash('sha256').update(bytes).digest('hex')
}

function makeDeltaFile(index: number, options: { brotli?: boolean, body?: string } = {}): DeltaPackFile {
  const raw = new TextEncoder().encode(options.body ?? `file-content-${index}`)
  const fileHash = sha256(raw)
  return {
    file_name: options.brotli ? `assets/chunk-${index}.js.br` : `assets/chunk-${index}.js`,
    file_hash: fileHash,
    compression: options.brotli ? 'brotli' : 'none',
    payload: raw,
    sha256: fileHash,
  }
}

function makeClaims(): UploadSessionClaims {
  return {
    v: 1,
    apikey_id: 1,
    user_id: '00000000-0000-0000-0000-000000000002',
    app_id: APP_ID,
    owner_org: ORG_ID,
    version_id: 42,
    version: '1.2.3',
    bundle_path: `orgs/${ORG_ID}/apps/${APP_ID}/1.2.3.zip`,
    upload_path: `upload-sessions-expire-after-1-day/orgs/${ORG_ID}/apps/${APP_ID}/42/test-bundle.zip`,
    encrypted: false,
    checksum_algorithm: 'sha256',
    delta: 'server',
    index_check: true,
    notify_check: true,
    checksum_check: true,
    channels: [{ name: 'prod', compatibility: 'compatible', incompatible_count: 0 }],
    self_assign: false,
    delete_linked_bundle: false,
    accept_incompatible: false,
    compat: {
      ignore_metadata_check: false,
      auto_min_update_version: false,
      fail_on_incompatible: false,
    },
  }
}

function makeContext(env: Record<string, unknown> = {}): Context<MiddlewareKeyVariables> {
  return {
    env,
    req: { url: 'https://api.capgo.app/bundle/upload/complete' },
    get: (key: string) => key === 'requestId' ? 'req-test-1' : undefined,
  } as unknown as Context<MiddlewareKeyVariables>
}

interface FakeR2Entry {
  size: number
  etag?: string
  uploaded?: Date
  payload?: Uint8Array
}

function createFakeR2Bucket(
  initialObjects: Map<string, FakeR2Entry>,
  options: {
    pageSize?: number
    failListOnPage?: number
    listDelayMs?: number
    putDelayMs?: number
  } = {},
) {
  const store = new Map<string, FakeR2Entry>(initialObjects)
  const calls = {
    list: [] as Array<{ prefix?: string, limit?: number, cursor?: string }>,
    head: [] as string[],
    put: [] as Array<{ key: string, size: number, contentType?: string }>,
    delete: [] as string[],
  }
  let inFlightPuts = 0
  let maxInFlightPuts = 0

  const bucket = {
    list: async (opts: { prefix?: string, limit?: number, cursor?: string } = {}) => {
      calls.list.push(opts)
      if (options.listDelayMs)
        await new Promise(resolve => setTimeout(resolve, options.listDelayMs))
      if (options.failListOnPage && calls.list.length === options.failListOnPage)
        throw new Error('transient R2 list failure')
      const prefix = opts.prefix ?? ''
      const keys = [...store.keys()].filter(key => key.startsWith(prefix)).sort()
      const start = opts.cursor ? Number(opts.cursor) : 0
      const pageSize = Math.min(options.pageSize ?? 1_000, opts.limit ?? 1_000)
      const slice = keys.slice(start, start + pageSize)
      const next = start + pageSize
      const objects = slice.map((key) => {
        const entry = store.get(key)!
        return {
          key,
          size: entry.size,
          etag: entry.etag ?? 'etag-1',
          uploaded: entry.uploaded ?? new Date(1_700_000_000_000),
        }
      })
      if (next < keys.length)
        return { objects, truncated: true, cursor: String(next), delimitedPrefixes: [] }
      return { objects, truncated: false, delimitedPrefixes: [] }
    },
    head: async (key: string) => {
      calls.head.push(key)
      const entry = store.get(key)
      if (!entry)
        return null
      return {
        key,
        size: entry.size,
        etag: entry.etag ?? 'etag-1',
        uploaded: entry.uploaded ?? new Date(1_700_000_000_000),
      }
    },
    put: async (key: string, value: Uint8Array, putOpts?: { httpMetadata?: { contentType?: string } }) => {
      inFlightPuts++
      maxInFlightPuts = Math.max(maxInFlightPuts, inFlightPuts)
      try {
        if (options.putDelayMs)
          await new Promise(resolve => setTimeout(resolve, options.putDelayMs))
        calls.put.push({ key, size: value.byteLength, contentType: putOpts?.httpMetadata?.contentType })
        const entry: FakeR2Entry = { size: value.byteLength, etag: `"put-${key.length}"`, payload: value }
        store.set(key, entry)
        return { key, size: entry.size, etag: entry.etag, uploaded: new Date(1_700_000_000_000) }
      }
      finally {
        inFlightPuts--
      }
    },
    delete: async (key: string) => {
      calls.delete.push(key)
      store.delete(key)
    },
  } as unknown as R2Bucket

  return {
    bucket,
    store,
    calls,
    getMaxInFlightPuts: () => maxInFlightPuts,
  }
}

async function expectedPathsFor(files: DeltaPackFile[], options: { sessionKey?: string | null, encrypted?: boolean, format?: 'sha256_hex' | 'rsa_v3_hex' } = {}) {
  const req = validateManifestUploadRequest({
    protocol_version: 1,
    version_id: 42,
    delta_encryption: { enabled: options.encrypted ?? false },
    manifest_upload_auto_enabled: false,
    file_hash_format: options.format ?? 'sha256_hex',
    entries: files.map((file, index) => ({
      id: index,
      file_name: file.file_name,
      compression: file.compression,
      file_hash: file.file_hash,
      uploaded_bytes_sha256: file.sha256,
      uploaded_bytes_size: file.payload.byteLength,
    })),
  })
  return resolveManifestUploadPaths(req, {
    ownerOrg: ORG_ID,
    appId: APP_ID,
    sessionKey: options.sessionKey ?? null,
  })
}

beforeEach(() => {
  vi.clearAllMocks()
  sha256HexCalls.length = 0
})

describe('writeDeltaManifest with direct R2 ATTACHMENT_BUCKET', () => {
  it('reuses the same object path for different Brotli representations of one source', async () => {
    const file = makeDeltaFile(0, { brotli: true, body: Array.from({ length: 2000 }, (_, i) => `export const test${i} = ${i * 9}`).join('\n') })
    const encode = (quality: number) => {
      const payload = brotliCompressSync(file.payload, { params: { [constants.BROTLI_PARAM_QUALITY]: quality } })
      expect(brotliDecompressSync(payload).equals(file.payload)).toBe(true)
      return { ...file, payload, sha256: sha256(payload) }
    }
    const fast = encode(6)
    const dense = encode(11)
    expect(fast.sha256).not.toBe(dense.sha256)
    expect((await expectedPathsFor([fast])).paths).toEqual((await expectedPathsFor([dense])).paths)
  })

  it('lists existing objects, puts only missing blobs directly, skips per-file head/statObject, and signs no capability tokens', async () => {
    const files = Array.from({ length: 10 }, (_, index) => makeDeltaFile(index, { brotli: index % 3 === 0 }))
    const resolved = await expectedPathsFor(files)
    const initial = new Map<string, FakeR2Entry>([
      // Include a 0-byte existing object and a distinct listed size to verify listed size is preserved.
      [resolved.paths[0]!, { size: 0 }],
      [resolved.paths[1]!, { size: 999 }],
      [resolved.paths[2]!, { size: files[2]!.payload.byteLength }],
      [resolved.paths[4]!, { size: files[4]!.payload.byteLength }],
      [resolved.paths[6]!, { size: files[6]!.payload.byteLength }],
      [resolved.paths[8]!, { size: files[8]!.payload.byteLength }],
      [`${PREFIX}${'f'.repeat(64)}_unrelated-old.js`, { size: 1234 }],
    ])
    const fake = createFakeR2Bucket(initial)
    const signSpy = vi.spyOn(crypto.subtle, 'sign')
    try {
      const c = makeContext({ ATTACHMENT_BUCKET: fake.bucket })
      const result = await writeDeltaManifest(c, makeClaims(), null, files, 'sha256_hex', false, { listMinFiles: 0 })

      expect(result).toEqual({
        files: 10,
        uploaded: 4,
        reused: 6,
        brotli: 4,
      })
      expect(fake.calls.list).toEqual([{ prefix: PREFIX, limit: 1_000, cursor: undefined }])
      expect(fake.calls.head).toEqual([])
      expect(fake.calls.put.map(entry => entry.key)).toEqual([
        resolved.paths[3],
        resolved.paths[5],
        resolved.paths[7],
        resolved.paths[9],
      ])
      expect(fake.calls.put.every(entry => entry.contentType === 'application/octet-stream')).toBe(true)
      expect(s3StatObjectMock).not.toHaveBeenCalled()
      expect(s3PutObjectMock).not.toHaveBeenCalled()
      expect(capabilitySignerMock).not.toHaveBeenCalled()
      expect(signSpy).not.toHaveBeenCalled()

      expect(persistEntriesMock).toHaveBeenCalledTimes(1)
      const [, versionArg, entriesArg, optionsArg] = persistEntriesMock.mock.calls[0]! as unknown as [
        unknown,
        { id: number, app_id: string },
        Array<{ file_name: string, file_hash: string, s3_path: string, file_size: number }>,
        { s3PathPrefix: string, trustFileSizes: boolean },
      ]
      expect(versionArg).toEqual({ id: 42, app_id: APP_ID })
      expect(optionsArg).toEqual({ s3PathPrefix: `orgs/${ORG_ID}/apps/${APP_ID}/`, trustFileSizes: true })
      expect(entriesArg).toHaveLength(10)
      expect(entriesArg[0]!.file_size).toBe(0)
      expect(entriesArg[1]!.file_size).toBe(999)
      expect(entriesArg[3]!.file_size).toBe(files[3]!.payload.byteLength)
    }
    finally {
      signSpy.mockRestore()
    }
  })

  it('paginates R2 list() across multiple pages without per-file heads', async () => {
    const files = Array.from({ length: 6 }, (_, index) => makeDeltaFile(index))
    const resolved = await expectedPathsFor(files)
    const initial = new Map<string, FakeR2Entry>([
      [resolved.paths[0]!, { size: 11 }],
      [resolved.paths[2]!, { size: 22 }],
      [resolved.paths[4]!, { size: 44 }],
      [`${PREFIX}${'0'.repeat(64)}_other-a.js`, { size: 1 }],
      [`${PREFIX}${'f'.repeat(64)}_other-z.js`, { size: 2 }],
    ])
    const fake = createFakeR2Bucket(initial, { pageSize: 2 })
    const c = makeContext({ ATTACHMENT_BUCKET: fake.bucket })

    const result = await writeDeltaManifest(c, makeClaims(), null, files, 'sha256_hex', false, { listMinFiles: 0 })
    expect(result).toEqual({ files: 6, uploaded: 3, reused: 3, brotli: 0 })
    expect(fake.calls.list).toHaveLength(3)
    expect(fake.calls.list[0]!.cursor).toBeUndefined()
    expect(fake.calls.list[1]!.cursor).toBe('2')
    expect(fake.calls.list[2]!.cursor).toBe('4')
    expect(fake.calls.head).toEqual([])
    expect(fake.calls.put.map(entry => entry.key)).toEqual([
      resolved.paths[1],
      resolved.paths[3],
      resolved.paths[5],
    ])
  })

  it('stops paginating early as soon as all wanted paths are found', async () => {
    const files = [makeDeltaFile(0), makeDeltaFile(1)]
    const resolved = await expectedPathsFor(files)
    const initial = new Map<string, FakeR2Entry>([
      [resolved.paths[0]!, { size: 10 }],
      [resolved.paths[1]!, { size: 20 }],
      [`${PREFIX}z-extra-1`, { size: 1 }],
      [`${PREFIX}z-extra-2`, { size: 2 }],
      [`${PREFIX}z-extra-3`, { size: 3 }],
    ])
    const fake = createFakeR2Bucket(initial, { pageSize: 2 })
    const c = makeContext({ ATTACHMENT_BUCKET: fake.bucket })

    const result = await writeDeltaManifest(c, makeClaims(), null, files, 'sha256_hex', false, { listMinFiles: 0 })
    expect(result).toEqual({ files: 2, uploaded: 0, reused: 2, brotli: 0 })
    expect(fake.calls.list).toHaveLength(1)
    expect(fake.calls.head).toEqual([])
    expect(fake.calls.put).toEqual([])
  })

  it('falls back to per-object R2 head() only for unfound keys when listing hits the page cap', async () => {
    const files = [makeDeltaFile(0), makeDeltaFile(1), makeDeltaFile(2)]
    const resolved = await expectedPathsFor(files)
    const sorted = [...resolved.paths].sort()
    const initial = new Map<string, FakeR2Entry>([
      [sorted[0]!, { size: 101 }],
      [sorted[1]!, { size: 202 }],
    ])
    const fake = createFakeR2Bucket(initial, { pageSize: 1 })
    const c = makeContext({ ATTACHMENT_BUCKET: fake.bucket })

    const result = await writeDeltaManifest(c, makeClaims(), null, files, 'sha256_hex', false, { maxListPages: 1, listMinFiles: 0 })
    expect(result).toEqual({ files: 3, uploaded: 1, reused: 2, brotli: 0 })
    expect(fake.calls.list).toHaveLength(1)
    // sorted[0] was already found on page 1 so head() is skipped for it.
    expect(fake.calls.head.sort()).toEqual([sorted[1], sorted[2]].sort())
    expect(fake.calls.put.map(entry => entry.key)).toEqual([sorted[2]])
  })

  it('falls back gracefully to R2 head() + put() when list() throws mid-pagination', async () => {
    const files = [makeDeltaFile(0), makeDeltaFile(1), makeDeltaFile(2)]
    const resolved = await expectedPathsFor(files)
    const sorted = [...resolved.paths].sort()
    const initial = new Map<string, FakeR2Entry>([
      [sorted[0]!, { size: 111 }],
      [sorted[1]!, { size: 222 }],
    ])
    const fake = createFakeR2Bucket(initial, { pageSize: 1, failListOnPage: 2 })
    const c = makeContext({ ATTACHMENT_BUCKET: fake.bucket })

    const result = await writeDeltaManifest(c, makeClaims(), null, files, 'sha256_hex', false, { listMinFiles: 0 })
    expect(result).toEqual({ files: 3, uploaded: 1, reused: 2, brotli: 0 })
    expect(fake.calls.list).toHaveLength(2)
    expect(fake.calls.head.sort()).toEqual([sorted[1], sorted[2]].sort())
    expect(fake.calls.put.map(entry => entry.key)).toEqual([sorted[2]])
  })

  it('skips prefix listing for small uploads (<= R2_DELTA_LIST_MIN_FILES) and uses direct head() + put()', async () => {
    const files = [makeDeltaFile(0), makeDeltaFile(1), makeDeltaFile(2)]
    const resolved = await expectedPathsFor(files)
    const initial = new Map<string, FakeR2Entry>([
      [resolved.paths[0]!, { size: files[0]!.payload.byteLength }],
    ])
    for (let i = 0; i < 2_000; i++)
      initial.set(`${PREFIX}${'e'.repeat(60)}${String(i).padStart(4, '0')}_old.js`, { size: 128 })

    const fake = createFakeR2Bucket(initial)
    const c = makeContext({ ATTACHMENT_BUCKET: fake.bucket })
    const result = await writeDeltaManifest(c, makeClaims(), null, files, 'sha256_hex', false)

    expect(result).toEqual({ files: 3, uploaded: 2, reused: 1, brotli: 0 })
    expect(fake.calls.list).toHaveLength(0)
    expect(fake.calls.head).toHaveLength(3)
    expect(fake.calls.put.map(entry => entry.key)).toEqual([resolved.paths[1], resolved.paths[2]])
  })

  it('uses prefix listing by default when upload size exceeds R2_DELTA_LIST_MIN_FILES', async () => {
    const count = R2_DELTA_LIST_MIN_FILES + 4
    const files = Array.from({ length: count }, (_, index) => makeDeltaFile(index))
    const resolved = await expectedPathsFor(files)
    const initial = new Map<string, FakeR2Entry>(
      resolved.paths.slice(0, count - 2).map((path, idx) => [path, { size: files[idx]!.payload.byteLength }]),
    )
    const fake = createFakeR2Bucket(initial)
    const c = makeContext({ ATTACHMENT_BUCKET: fake.bucket })
    const result = await writeDeltaManifest(c, makeClaims(), null, files, 'sha256_hex', false)

    expect(result).toEqual({ files: count, uploaded: 2, reused: count - 2, brotli: 0 })
    expect(fake.calls.list).toHaveLength(1)
    expect(fake.calls.head).toHaveLength(0)
    expect(fake.calls.put).toHaveLength(2)
  })

  it('falls back to head() when R2 list() exceeds its deadline', async () => {
    const files = [makeDeltaFile(0), makeDeltaFile(1)]
    const resolved = await expectedPathsFor(files)
    const fake = createFakeR2Bucket(new Map([[resolved.paths[0]!, { size: 55 }]]), { listDelayMs: 60 })
    const c = makeContext({ ATTACHMENT_BUCKET: fake.bucket })

    const result = await writeDeltaManifest(c, makeClaims(), null, files, 'sha256_hex', false, {
      listMinFiles: 0,
      listTimeoutMs: 10,
    })
    expect(result).toEqual({ files: 2, uploaded: 1, reused: 1, brotli: 0 })
    expect(fake.calls.head.sort()).toEqual([...resolved.paths].sort())
    expect(fake.calls.put.map(entry => entry.key)).toEqual([resolved.paths[1]])
  })

  it('bounds direct R2 put concurrency to R2_DELTA_STORAGE_CONCURRENCY (6, matching Workers I/O limit)', async () => {
    const files = Array.from({ length: 24 }, (_, index) => makeDeltaFile(index))
    const fake = createFakeR2Bucket(new Map(), { putDelayMs: 5 })
    const c = makeContext({ ATTACHMENT_BUCKET: fake.bucket })

    const result = await writeDeltaManifest(c, makeClaims(), null, files, 'sha256_hex', false, { listMinFiles: 0 })
    expect(result).toEqual({ files: 24, uploaded: 24, reused: 0, brotli: 0 })
    expect(fake.getMaxInFlightPuts()).toBeGreaterThan(1)
    expect(fake.getMaxInFlightPuts()).toBeLessThanOrEqual(R2_DELTA_STORAGE_CONCURRENCY)
  })

  it('derives encrypted delta paths identically to createManifestUploadResponse without signing tokens', async () => {
    const files: DeltaPackFile[] = [{
      file_name: 'assets/100% café/app.js.br',
      file_hash: 'c'.repeat(512),
      compression: 'brotli',
      payload: new TextEncoder().encode('encrypted-bytes'),
      sha256: sha256('encrypted-bytes'),
    }]
    const sessionKey = 'iv-b64:enc-key-b64'
    const req = validateManifestUploadRequest({
      protocol_version: 1,
      version_id: 42,
      delta_encryption: { enabled: true },
      manifest_upload_auto_enabled: false,
      file_hash_format: 'rsa_v3_hex',
      entries: [{
        id: 0,
        file_name: files[0]!.file_name,
        compression: files[0]!.compression,
        file_hash: files[0]!.file_hash,
        uploaded_bytes_sha256: files[0]!.sha256,
        uploaded_bytes_size: files[0]!.payload.byteLength,
      }],
    })
    const fullResponse = await createManifestUploadResponse(req, {
      ownerOrg: ORG_ID,
      appId: APP_ID,
      sessionKey,
      secret: '0123456789abcdef0123456789abcdef',
      keyId: 'k1',
      publicBaseUrl: 'https://api.capgo.app',
    })
    const expectedPath = `${fullResponse.default_s3_path_prefix}${fullResponse.entries[0]!.s3_path_suffix}`
    capabilitySignerMock.mockClear()

    const fake = createFakeR2Bucket(new Map())
    const c = makeContext({ ATTACHMENT_BUCKET: fake.bucket })
    const result = await writeDeltaManifest(c, makeClaims(), sessionKey, files, 'rsa_v3_hex', true, { listMinFiles: 0 })

    expect(result).toEqual({ files: 1, uploaded: 1, reused: 0, brotli: 1 })
    expect(fake.calls.list[0]!.prefix).toBe(fullResponse.default_s3_path_prefix)
    expect(fake.calls.put[0]!.key).toBe(expectedPath)
    expect(capabilitySignerMock).not.toHaveBeenCalled()
  })
})

describe('writeDeltaManifest fallback without ATTACHMENT_BUCKET', () => {
  it('falls back cleanly to bundleStorage S3 statObject + putObject at concurrency 6', async () => {
    const files = Array.from({ length: 12 }, (_, index) => makeDeltaFile(index))
    const resolved = await expectedPathsFor(files)
    const existing = new Set(resolved.paths.slice(0, 4))
    let inFlight = 0
    let maxInFlight = 0

    s3StatObjectMock.mockImplementation(async (_c: unknown, path: string) => {
      inFlight++
      maxInFlight = Math.max(maxInFlight, inFlight)
      try {
        await new Promise(resolve => setTimeout(resolve, 4))
        return existing.has(path) ? { size: 777, etag: 's3-etag', lastModified: null } : null
      }
      finally {
        inFlight--
      }
    })
    s3PutObjectMock.mockImplementation(async () => ({ etag: 'put-etag' }))

    const c = makeContext({})
    const result = await writeDeltaManifest(c, makeClaims(), null, files, 'sha256_hex', false)

    expect(result).toEqual({ files: 12, uploaded: 8, reused: 4, brotli: 0 })
    expect(s3StatObjectMock).toHaveBeenCalledTimes(12)
    expect(s3PutObjectMock).toHaveBeenCalledTimes(8)
    expect(maxInFlight).toBeLessThanOrEqual(6)
    expect(capabilitySignerMock).not.toHaveBeenCalled()
  })
})

describe('bundleStorage direct R2 binding routing', () => {
  it('routes statObject, putObject, and removeObject through ATTACHMENT_BUCKET when bound', async () => {
    const uploadedAt = 1_700_000_000_000
    const fake = createFakeR2Bucket(new Map([
      ['orgs/o/apps/a/1.0.0.zip', { size: 512, etag: '"abc123"', uploaded: new Date(uploadedAt) }],
    ]))
    const c = makeContext({ ATTACHMENT_BUCKET: fake.bucket })
    expect(getDirectR2Bucket(c)).toBe(fake.bucket)

    expect(await bundleStorage.statObject(c, 'orgs/o/apps/a/1.0.0.zip')).toEqual({
      size: 512,
      etag: 'abc123',
      lastModified: uploadedAt,
    })
    expect(await bundleStorage.statObject(c, 'orgs/o/apps/a/missing.zip')).toBeNull()

    const putResult = await bundleStorage.putObject(c, 'orgs/o/apps/a/new.bin', new Uint8Array([1, 2, 3]), 'application/zip')
    expect(putResult.etag).toBe('put-21')
    expect(fake.calls.put).toEqual([{ key: 'orgs/o/apps/a/new.bin', size: 3, contentType: 'application/zip' }])

    await bundleStorage.removeObject(c, 'orgs/o/apps/a/new.bin')
    expect(fake.calls.delete).toEqual(['orgs/o/apps/a/new.bin'])
    expect(s3StatObjectMock).not.toHaveBeenCalled()
    expect(s3PutObjectMock).not.toHaveBeenCalled()
    expect(s3RemoveObjectMock).not.toHaveBeenCalled()
  })

  it('falls back to S3 when ATTACHMENT_BUCKET is absent or incomplete', async () => {
    s3StatObjectMock.mockResolvedValue({ size: 123, etag: 's3-1', lastModified: null })
    s3PutObjectMock.mockResolvedValue({ etag: 's3-put' })
    s3RemoveObjectMock.mockResolvedValue(undefined)

    for (const env of [{}, { ATTACHMENT_BUCKET: {} }]) {
      const c = makeContext(env)
      expect(getDirectR2Bucket(c)).toBeUndefined()
      expect(await bundleStorage.statObject(c, 'k')).toEqual({ size: 123, etag: 's3-1', lastModified: null })
      expect(await bundleStorage.putObject(c, 'k', new Uint8Array([1]))).toEqual({ etag: 's3-put' })
      await bundleStorage.removeObject(c, 'k')
    }
    expect(s3StatObjectMock).toHaveBeenCalledTimes(2)
    expect(s3PutObjectMock).toHaveBeenCalledTimes(2)
    expect(s3RemoveObjectMock).toHaveBeenCalledTimes(2)
  })
})

describe('inspectBundle double-hash elimination', () => {
  it('hashes uncompressed (<8 KB and incompressible) delta files once and brotli-compressed files twice', async () => {
    const smallHtml = Buffer.from('<html><script src="assets/app.js"></script></html>')
    const smallJs = Buffer.from('CapacitorUpdater.notifyAppReady()')
    // 12 KB incompressible blob (>= BROTLI_MIN_SIZE, brotli bails out -> payload === content)
    const seed = createHash('sha512').update('incompressible-seed').digest()
    const incompressible = Buffer.concat(Array.from({ length: 192 }, (_, i) => createHash('sha512').update(seed).update(String(i)).digest()))
    // 16 KB compressible JS (>= BROTLI_MIN_SIZE, brotli shrinks -> payload !== content)
    const compressible = Buffer.from('export const repeated = "hello world";\n'.repeat(450))

    const zip = new AdmZip()
    zip.addFile('index.html', smallHtml)
    zip.addFile('assets/app.js', smallJs)
    zip.addFile('assets/random.bin', incompressible)
    zip.addFile('assets/large.js', compressible)
    const zipBytes = new Uint8Array(zip.toBuffer())

    s3GetObjectRangeMock.mockImplementation(async (_c: unknown, _path: string, offset: number, length: number) =>
      zipBytes.subarray(offset, offset + length))
    s3ReadObjectStreamMock.mockImplementation(async () => new Response(zipBytes))

    const result = await inspectBundle(makeContext({}), makeClaims(), {
      size: zipBytes.byteLength,
      etag: 'etag-zip-1',
      lastModified: null,
    })

    expect(result.checksum).toBe(sha256(zipBytes))
    expect(result.deltaFiles).not.toBeNull()
    const byName = new Map(result.deltaFiles!.map(file => [file.file_name, file]))

    const htmlEntry = byName.get('index.html')!
    const jsEntry = byName.get('assets/app.js')!
    const binEntry = byName.get('assets/random.bin')!
    const largeEntry = byName.get('assets/large.js.br')!

    expect(htmlEntry.compression).toBe('none')
    expect(htmlEntry.file_hash).toBe(sha256(smallHtml))
    expect(htmlEntry.sha256).toBe(htmlEntry.file_hash)

    expect(jsEntry.compression).toBe('none')
    expect(jsEntry.file_hash).toBe(sha256(smallJs))
    expect(jsEntry.sha256).toBe(jsEntry.file_hash)

    expect(binEntry.compression).toBe('none')
    expect(binEntry.file_hash).toBe(sha256(incompressible))
    expect(binEntry.sha256).toBe(binEntry.file_hash)

    expect(largeEntry.compression).toBe('brotli')
    expect(largeEntry.file_hash).toBe(sha256(compressible))
    expect(largeEntry.sha256).toBe(sha256(largeEntry.payload))
    expect(largeEntry.sha256).not.toBe(largeEntry.file_hash)

    // 3 uncompressed files hashed once each + 1 brotli-compressed file hashed twice (content + compressed payload) = 5 total.
    expect(sha256HexCalls).toHaveLength(5)
  })
})
