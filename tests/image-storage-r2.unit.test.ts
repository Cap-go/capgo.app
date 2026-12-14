import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mockPgClient } from './support/reylo-mock-client.ts'

const ORG_ID = '22222222-2222-4222-8222-222222222222'
const USER_ID = '11111111-1111-4111-8111-111111111111'
const OTHER_USER_ID = '33333333-3333-4333-8333-333333333333'

const mocks = vi.hoisted(() => ({
  checkPermission: vi.fn(),
  checkPermissionInMemberOrgs: vi.fn(),
  cloudlogErr: vi.fn(),
  app: { data: null as unknown, error: null as unknown },
  client: {
    copyObject: vi.fn(),
    deleteObject: vi.fn(),
    exists: vi.fn(),
    getObject: vi.fn(),
    getPresignedUrl: vi.fn(),
    listObjects: vi.fn(),
    listObjectsGrouped: vi.fn(),
    makeRequest: vi.fn(),
    statObject: vi.fn(),
  },
  supabaseStorage: {
    download: vi.fn(),
    list: vi.fn(),
    remove: vi.fn(),
  },
}))

vi.mock('@bradenmacdonald/s3-lite-client', () => ({
  S3Client: class {
    copyObject = mocks.client.copyObject
    deleteObject = mocks.client.deleteObject
    exists = mocks.client.exists
    getObject = mocks.client.getObject
    getPresignedUrl = mocks.client.getPresignedUrl
    listObjects = mocks.client.listObjects
    listObjectsGrouped = mocks.client.listObjectsGrouped
    makeRequest = mocks.client.makeRequest
    statObject = mocks.client.statObject
  },
}))

vi.mock('../supabase/functions/_backend/utils/logging.ts', () => ({
  cloudlog: vi.fn(),
  cloudlogErr: (...args: unknown[]) => mocks.cloudlogErr(...args),
  serializeError: (error: unknown) => error,
}))

const TEST_ENV: Record<string, string> = {
  S3_ENDPOINT: 'https://r2.example',
  S3_BUCKET: 'capgo',
  S3_ACCESS_KEY_ID: 'test-access-key',
  S3_SECRET_ACCESS_KEY: 'test-secret-key',
  SUPABASE_URL: 'https://sb.example',
  SUPABASE_SERVICE_ROLE_KEY: 'service-key',
}

vi.mock('../supabase/functions/_backend/utils/utils.ts', () => ({
  getEnv: (c: { env?: Record<string, unknown> } | undefined, key: string) => {
    const fromCtx = c?.env?.[key]
    return typeof fromCtx === 'string' ? fromCtx : (TEST_ENV[key] ?? '')
  },
}))

vi.mock('../supabase/functions/_backend/utils/rbac.ts', () => ({
  checkPermission: (...args: unknown[]) => mocks.checkPermission(...args),
  checkPermissionInMemberOrgs: (...args: unknown[]) => mocks.checkPermissionInMemberOrgs(...args),
}))

// mocks.app keeps the supabase-js `{ data, error }` shape of the apps lookup.
vi.mock('../supabase/functions/_backend/utils/pg.ts', () => ({
  getPgClient: async () => mockPgClient(async (text: string) => {
    expect(text).toContain('FROM public.apps')
    const { data, error } = mocks.app as { data: unknown, error: unknown }
    if (error)
      throw error
    return { rows: data ? [data as Record<string, unknown>] : [] }
  }),
  closeClient: () => {},
}))

const fetchMock = vi.fn()
vi.stubGlobal('fetch', fetchMock)

const storage = await import('../supabase/functions/_backend/utils/image_storage.ts')
const { canAccessImagePath, parseImagePath } = await import('../supabase/functions/_backend/utils/image_access.ts')

function context(userId: string | null = USER_ID, env: Record<string, unknown> = {}) {
  return {
    env,
    req: { header: () => undefined, url: 'https://api.example/' },
    get: (key: string) => (key === 'auth' ? (userId ? { userId } : undefined) : undefined),
  } as any
}

function keysInDeleteXml(body: string) {
  return [...body.matchAll(/<Key>(.*?)<\/Key>/g)].map(match => match[1])
}

function createFakeR2Bucket(initialKeys: string[]) {
  const stored = new Set(initialKeys)
  const list = vi.fn(async (options?: { prefix?: string, limit?: number, cursor?: string }) => {
    const prefix = options?.prefix ?? ''
    const limit = options?.limit ?? 1_000
    const matching = [...stored].filter(key => key.startsWith(prefix)).sort()
    const start = options?.cursor ? matching.findIndex(key => key > options.cursor!) : 0
    const page = start < 0 ? [] : matching.slice(start, start + limit)
    const truncated = start >= 0 && start + page.length < matching.length
    return {
      objects: page.map(key => ({ key })),
      delimitedPrefixes: [],
      ...(truncated ? { truncated: true as const, cursor: page.at(-1)! } : { truncated: false as const }),
    }
  })
  const del = vi.fn(async (keys: string | string[]) => {
    for (const key of Array.isArray(keys) ? keys : [keys])
      stored.delete(key)
  })
  return { bucket: { list, delete: del }, stored, list, delete: del }
}

function mockS3KeyStore(initialKeys: string[]) {
  const stored = new Set(initialKeys)
  mocks.client.listObjectsGrouped.mockImplementation(async function* (options: { prefix?: string, maxResults?: number, continuationToken?: string }) {
    const prefix = options.prefix ?? ''
    const limit = options.maxResults ?? 1_000
    const matching = [...stored].filter(key => key.startsWith(prefix)).sort()
    const start = options.continuationToken ? matching.findIndex(key => key > options.continuationToken!) : 0
    const page = start < 0 ? [] : matching.slice(start, start + limit)
    for (const key of page)
      yield { type: 'Object', key, lastModified: new Date(0), size: 1 }
    const last = page.at(-1)
    return last && start + page.length < matching.length ? last : undefined
  })
  mocks.client.makeRequest.mockImplementation(async (options: { payload: string }) => {
    for (const key of keysInDeleteXml(options.payload))
      stored.delete(key)
    return new Response('<?xml version="1.0" encoding="UTF-8"?><DeleteResult></DeleteResult>')
  })
  mocks.client.deleteObject.mockImplementation(async (key: string) => {
    stored.delete(key)
  })
  return stored
}

async function* yieldAll<T>(items: T[]) {
  for (const item of items)
    yield item
}

beforeEach(() => {
  vi.clearAllMocks()
  mocks.app = { data: null, error: null }
  mocks.client.exists.mockResolvedValue(false)
  mocks.client.getPresignedUrl.mockResolvedValue('https://r2.example/put')
  fetchMock.mockResolvedValue(new Response(null, { status: 200 }))
  mocks.client.deleteObject.mockResolvedValue(undefined)
  mocks.client.makeRequest.mockResolvedValue(new Response('<?xml version="1.0" encoding="UTF-8"?><DeleteResult></DeleteResult>'))
  mocks.checkPermission.mockResolvedValue(false)
  mocks.checkPermissionInMemberOrgs.mockResolvedValue(false)
})

describe('R2 image storage', () => {
  it('stores images under the images/ prefix with their content type', async () => {
    const bytes = new Uint8Array([1, 2, 3])
    await expect(storage.uploadImage(context(), `org/${ORG_ID}/logo/a.png`, bytes, { contentType: 'image/png', upsert: true })).resolves.toBe('ok')
    expect(mocks.client.exists).not.toHaveBeenCalled()
    expect(mocks.client.getPresignedUrl).toHaveBeenCalledWith('PUT', `images/org/${ORG_ID}/logo/a.png`, expect.objectContaining({
      parameters: expect.objectContaining({ 'X-Amz-Content-Sha256': 'UNSIGNED-PAYLOAD' }),
    }))
    expect(fetchMock).toHaveBeenCalledWith('https://r2.example/put', expect.objectContaining({
      method: 'PUT',
      body: bytes,
      headers: expect.objectContaining({ 'Content-Type': 'image/png' }),
    }))
  })

  it('throws when the bucket rejects the upload', async () => {
    fetchMock.mockResolvedValue(new Response('<Error/>', { status: 403 }))
    await expect(storage.uploadImage(context(), `${USER_ID}/a.png`, new Uint8Array([1]), { upsert: true })).rejects.toThrow('status 403')
  })

  it('reports a conflict instead of overwriting without upsert', async () => {
    mocks.client.exists.mockResolvedValue(true)
    await expect(storage.uploadImage(context(), `${USER_ID}/a.png`, new Uint8Array([1]))).resolves.toBe('conflict')
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('returns null when downloading a missing object', async () => {
    mocks.client.getObject.mockRejectedValue(Object.assign(new Error('missing'), { statusCode: 404 }))
    await expect(storage.downloadImage(context(), 'x/y.png')).resolves.toBeNull()
  })

  it('ignores missing objects on delete but surfaces other failures', async () => {
    await expect(storage.removeImages(context(), [])).resolves.toBeUndefined()
    expect(mocks.client.deleteObject).not.toHaveBeenCalled()
    expect(mocks.client.makeRequest).not.toHaveBeenCalled()

    // Single key uses deleteObject and ignores missing keys.
    mocks.client.deleteObject.mockRejectedValueOnce(Object.assign(new Error('missing'), { code: 'NoSuchKey' }))
    await expect(storage.removeImages(context(), ['a/1.png'])).resolves.toBeUndefined()
    expect(mocks.client.deleteObject).toHaveBeenCalledWith('images/a/1.png')

    // Single key surfaces non-404 errors.
    mocks.client.deleteObject.mockRejectedValueOnce(Object.assign(new Error('boom'), { statusCode: 500 }))
    await expect(storage.removeImages(context(), ['a/1.png'])).rejects.toThrow('boom')

    // Multiple keys batch into DeleteObjects, ignoring NoSuchKey and surfacing other errors.
    mocks.client.makeRequest.mockResolvedValueOnce(new Response('<DeleteResult><Error><Key>images/a/1.png</Key><Code>NoSuchKey</Code></Error></DeleteResult>'))
    await expect(storage.removeImages(context(), ['a/1.png', 'a/2.png'])).resolves.toBeUndefined()
    expect(mocks.client.makeRequest).toHaveBeenCalledWith(expect.objectContaining({ method: 'POST', query: { delete: '' } }))

    mocks.client.makeRequest.mockResolvedValueOnce(new Response('<DeleteResult><Error><Key>images/a/1.png</Key><Code>InternalError</Code></Error></DeleteResult>'))
    await expect(storage.removeImages(context(), ['a/1.png', 'a/2.png'])).rejects.toThrow('Failed to delete 1 image object(s)')
  })

  it('batches removeImages into 1,000-key R2 delete calls when ATTACHMENT_BUCKET is bound', async () => {
    const paths = Array.from({ length: 1_500 }, (_, i) => `org/${ORG_ID}/icon-${String(i).padStart(4, '0')}.png`)
    const r2 = createFakeR2Bucket(paths.map(path => `images/${path}`))

    await expect(storage.removeImages(context(USER_ID, { ATTACHMENT_BUCKET: r2.bucket }), paths)).resolves.toBeUndefined()
    expect(r2.delete).toHaveBeenCalledTimes(2)
    expect((r2.delete.mock.calls[0]![0] as string[])).toHaveLength(1_000)
    expect((r2.delete.mock.calls[1]![0] as string[])).toHaveLength(500)
    expect(r2.stored.size).toBe(0)
    expect(mocks.client.makeRequest).not.toHaveBeenCalled()
    expect(mocks.client.deleteObject).not.toHaveBeenCalled()
  })

  it('batches removeImages into 1,000-key S3 DeleteObjects calls when no R2 binding exists', async () => {
    const paths = Array.from({ length: 1_500 }, (_, i) => `org/${ORG_ID}/icon-${String(i).padStart(4, '0')}.png`)
    const stored = mockS3KeyStore(paths.map(path => `images/${path}`))

    await expect(storage.removeImages(context(), paths)).resolves.toBeUndefined()
    expect(mocks.client.makeRequest).toHaveBeenCalledTimes(2)
    expect(keysInDeleteXml((mocks.client.makeRequest.mock.calls[0]![0] as { payload: string }).payload)).toHaveLength(1_000)
    expect(keysInDeleteXml((mocks.client.makeRequest.mock.calls[1]![0] as { payload: string }).payload)).toHaveLength(500)
    expect(mocks.client.deleteObject).not.toHaveBeenCalled()
    expect(stored.size).toBe(0)
  })

  it('lists one folder level as files and sub-folders', async () => {
    mocks.client.listObjectsGrouped.mockReturnValue(yieldAll([
      { type: 'CommonPrefix', prefix: `images/org/${ORG_ID}/logo/` },
      { type: 'CommonPrefix', prefix: `images/org/${ORG_ID}/com.app/` },
      { type: 'Object', key: `images/org/${ORG_ID}/stray.png` },
    ]))
    await expect(storage.listImageFolder(context(), `org/${ORG_ID}`)).resolves.toEqual([
      { name: 'logo', isFolder: true },
      { name: 'com.app', isFolder: true },
      { name: 'stray.png', isFolder: false },
    ])
    expect(mocks.client.listObjectsGrouped).toHaveBeenCalledWith({ prefix: `images/org/${ORG_ID}/`, delimiter: '/', maxResults: undefined })
  })

  it('removes a folder recursively without touching sibling prefixes (S3 batched DeleteObjects)', async () => {
    const stored = mockS3KeyStore([
      `images/${USER_ID}/a.png`,
      `images/${USER_ID}/nested/b.png`,
      `images/${USER_ID}-sibling/keep.png`,
    ])
    await expect(storage.removeImageFolder(context(), USER_ID)).resolves.toBe(2)
    expect(mocks.client.listObjectsGrouped).toHaveBeenCalledWith(expect.objectContaining({ prefix: `images/${USER_ID}/` }))
    expect(mocks.client.makeRequest).toHaveBeenCalledTimes(1)
    expect(mocks.client.deleteObject).not.toHaveBeenCalled()
    expect([...stored]).toEqual([`images/${USER_ID}-sibling/keep.png`])
  })

  it('batches 1,500 S3 folder deletes into 2 DeleteObjects calls (1,000 + 500)', async () => {
    const stored = mockS3KeyStore([
      ...Array.from({ length: 1_500 }, (_, i) => `images/org/${ORG_ID}/app-${String(i).padStart(4, '0')}/icon.png`),
      `images/org/${ORG_ID}-other/keep.png`,
    ])

    await expect(storage.removeImageFolder(context(), `org/${ORG_ID}`)).resolves.toBe(1_500)
    expect(mocks.client.makeRequest).toHaveBeenCalledTimes(2)
    expect(mocks.client.deleteObject).not.toHaveBeenCalled()
    const batchSizes = mocks.client.makeRequest.mock.calls.map(([req]) => keysInDeleteXml((req as { payload: string }).payload).length)
    expect(batchSizes).toEqual([1_000, 500])
    expect([...stored]).toEqual([`images/org/${ORG_ID}-other/keep.png`])
  })

  it('falls back to batched S3 DeleteObjects when ENV_NAME ATTACHMENT_BUCKET disagrees with S3_BUCKET', async () => {
    const r2 = createFakeR2Bucket([`images/org/${ORG_ID}/wrong-bucket.png`])
    const stored = mockS3KeyStore([
      `images/org/${ORG_ID}/a.png`,
      `images/org/${ORG_ID}/b.png`,
    ])
    const mismatched = context(USER_ID, {
      ATTACHMENT_BUCKET: r2.bucket,
      ENV_NAME: 'capgo_api-preprod',
      S3_BUCKET: 'capgo',
    })

    await expect(storage.removeImageFolder(mismatched, `org/${ORG_ID}`)).resolves.toBe(2)
    expect(r2.list).not.toHaveBeenCalled()
    expect(r2.delete).not.toHaveBeenCalled()
    expect(mocks.client.makeRequest).toHaveBeenCalledTimes(1)
    expect(stored.size).toBe(0)

    const stored2 = mockS3KeyStore([`images/org/${ORG_ID}/c.png`, `images/org/${ORG_ID}/d.png`])
    await expect(storage.removeImages(mismatched, [`org/${ORG_ID}/c.png`, `org/${ORG_ID}/d.png`])).resolves.toBeUndefined()
    expect(r2.delete).not.toHaveBeenCalled()
    expect(stored2.size).toBe(0)

    // Matching prod ENV_NAME + S3_BUCKET continues using the direct R2 binding.
    const matching = context(USER_ID, {
      ATTACHMENT_BUCKET: r2.bucket,
      ENV_NAME: 'capgo_api-prod',
      S3_BUCKET: 'capgo',
    })
    await expect(storage.removeImageFolder(matching, `org/${ORG_ID}`)).resolves.toBe(1)
    expect(r2.list).toHaveBeenCalledTimes(1)
    expect(r2.delete).toHaveBeenCalledTimes(1)
  })

  it('batches 1,500 R2 folder deletes into 2 bucket.delete calls (1,000 + 500) when ATTACHMENT_BUCKET is bound', async () => {
    const r2 = createFakeR2Bucket([
      ...Array.from({ length: 1_500 }, (_, i) => `images/org/${ORG_ID}/app-${String(i).padStart(4, '0')}/icon.png`),
      `images/org/${ORG_ID}-other/keep.png`,
    ])

    await expect(storage.removeImageFolder(context(USER_ID, { ATTACHMENT_BUCKET: r2.bucket }), `org/${ORG_ID}`)).resolves.toBe(1_500)
    expect(r2.list).toHaveBeenCalledTimes(2)
    expect(r2.delete).toHaveBeenCalledTimes(2)
    expect(r2.delete.mock.calls.map(([keys]) => (keys as string[]).length)).toEqual([1_000, 500])
    expect(mocks.client.listObjectsGrouped).not.toHaveBeenCalled()
    expect(mocks.client.makeRequest).not.toHaveBeenCalled()
    expect(mocks.client.deleteObject).not.toHaveBeenCalled()
    expect([...r2.stored]).toEqual([`images/org/${ORG_ID}-other/keep.png`])
  })

  it('returns 0 and skips delete calls for an empty folder on both R2 and S3', async () => {
    const r2 = createFakeR2Bucket([`images/org/${ORG_ID}-other/keep.png`])
    await expect(storage.removeImageFolder(context(USER_ID, { ATTACHMENT_BUCKET: r2.bucket }), `org/${ORG_ID}`)).resolves.toBe(0)
    expect(r2.list).toHaveBeenCalledTimes(1)
    expect(r2.delete).not.toHaveBeenCalled()

    mockS3KeyStore([`images/org/${ORG_ID}-other/keep.png`])
    await expect(storage.removeImageFolder(context(), `org/${ORG_ID}`)).resolves.toBe(0)
    expect(mocks.client.makeRequest).not.toHaveBeenCalled()
    expect(mocks.client.deleteObject).not.toHaveBeenCalled()
  })

  it.each(['', '/', '///'])('refuses to remove the whole images/ space (prefix %j)', async (prefix) => {
    const r2 = createFakeR2Bucket([`images/org/${ORG_ID}/a.png`])
    await expect(storage.removeImageFolder(context(), prefix)).rejects.toThrow('non-empty folder')
    await expect(storage.removeImageFolder(context(USER_ID, { ATTACHMENT_BUCKET: r2.bucket }), prefix)).rejects.toThrow('non-empty folder')
    expect(mocks.client.listObjectsGrouped).not.toHaveBeenCalled()
    expect(r2.list).not.toHaveBeenCalled()
    expect(r2.delete).not.toHaveBeenCalled()
  })

  it('stops removing an S3 folder once the deadline has passed', async () => {
    const stored = mockS3KeyStore(
      Array.from({ length: 1_500 }, (_, i) => `images/org/${ORG_ID}/app-${String(i).padStart(4, '0')}/icon.png`),
    )
    let now = 1_000
    const spy = vi.spyOn(Date, 'now').mockImplementation(() => now)
    mocks.client.makeRequest.mockImplementation(async (options: { payload: string }) => {
      for (const key of keysInDeleteXml(options.payload))
        stored.delete(key)
      now += 1_500
      return new Response('<DeleteResult/>')
    })
    try {
      await expect(storage.removeImageFolder(context(), `org/${ORG_ID}`, { deadline: 2_000 })).resolves.toBe(1_000)
      expect(mocks.client.makeRequest).toHaveBeenCalledTimes(1)
      expect(stored.size).toBe(500)
    }
    finally {
      spy.mockRestore()
    }
  })

  it('stops removing an R2 folder once the deadline has passed', async () => {
    const r2 = createFakeR2Bucket(
      Array.from({ length: 1_500 }, (_, i) => `images/org/${ORG_ID}/app-${String(i).padStart(4, '0')}/icon.png`),
    )
    let now = 1_000
    const spy = vi.spyOn(Date, 'now').mockImplementation(() => now)
    r2.delete.mockImplementation(async (keys: string | string[]) => {
      for (const key of Array.isArray(keys) ? keys : [keys])
        r2.stored.delete(key)
      now += 1_500
    })
    try {
      await expect(storage.removeImageFolder(context(USER_ID, { ATTACHMENT_BUCKET: r2.bucket }), `org/${ORG_ID}`, { deadline: 2_000 })).resolves.toBe(1_000)
      expect(r2.list).toHaveBeenCalledTimes(1)
      expect(r2.delete).toHaveBeenCalledTimes(1)
      expect(r2.stored.size).toBe(500)
    }
    finally {
      spy.mockRestore()
    }
  })

  it('throws when S3 DeleteObjects reports non-NoSuchKey errors and ignores NoSuchKey', async () => {
    mockS3KeyStore([`images/org/${ORG_ID}/a.png`, `images/org/${ORG_ID}/b.png`])
    mocks.client.makeRequest.mockResolvedValueOnce(new Response(`<DeleteResult>
      <Error><Key>images/org/${ORG_ID}/a.png</Key><Code>NoSuchKey</Code></Error>
    </DeleteResult>`))
    await expect(storage.removeImageFolder(context(), `org/${ORG_ID}`)).resolves.toBe(2)

    mockS3KeyStore([`images/org/${ORG_ID}/a.png`, `images/org/${ORG_ID}/b.png`])
    mocks.client.makeRequest.mockResolvedValueOnce(new Response(`<DeleteResult>
      <Error><Key>images/org/${ORG_ID}/a.png</Key><Code>AccessDenied</Code></Error>
    </DeleteResult>`))
    await expect(storage.removeImageFolder(context(), `org/${ORG_ID}`)).rejects.toThrow('Failed to delete 1 image object(s)')
  })

  it('propagates R2 delete errors from removeImageFolder', async () => {
    const r2 = createFakeR2Bucket([`images/org/${ORG_ID}/a.png`])
    r2.delete.mockRejectedValueOnce(new Error('r2 unavailable'))
    await expect(storage.removeImageFolder(context(USER_ID, { ATTACHMENT_BUCKET: r2.bucket }), `org/${ORG_ID}`)).rejects.toThrow('r2 unavailable')
  })

  it('skips starting deletes when the deadline expires during listing on R2 and S3', async () => {
    const r2 = createFakeR2Bucket([`images/org/${ORG_ID}/a.png`])
    let now = 1_000
    const spy = vi.spyOn(Date, 'now').mockImplementation(() => now)
    r2.list.mockImplementationOnce(async () => {
      now = 2_500
      return { objects: [{ key: `images/org/${ORG_ID}/a.png` }], delimitedPrefixes: [], truncated: false as const }
    })
    try {
      await expect(storage.removeImageFolder(context(USER_ID, { ATTACHMENT_BUCKET: r2.bucket }), `org/${ORG_ID}`, { deadline: 2_000 })).resolves.toBe(0)
      expect(r2.delete).not.toHaveBeenCalled()

      now = 1_000
      mocks.client.listObjectsGrouped.mockImplementationOnce(async function* () {
        yield { type: 'Object', key: `images/org/${ORG_ID}/a.png`, lastModified: new Date(0), size: 1 }
        now = 2_500
        return undefined
      })
      await expect(storage.removeImageFolder(context(), `org/${ORG_ID}`, { deadline: 2_000 })).resolves.toBe(0)
      expect(mocks.client.makeRequest).not.toHaveBeenCalled()
      expect(mocks.client.deleteObject).not.toHaveBeenCalled()
    }
    finally {
      spy.mockRestore()
    }
  })

  it('falls back to single-key deletes when S3 rejects DeleteObjects', async () => {
    const stored = mockS3KeyStore(
      Array.from({ length: 20 }, (_, i) => `images/org/${ORG_ID}/icon-${String(i).padStart(2, '0')}.png`),
    )
    mocks.client.makeRequest.mockRejectedValueOnce(Object.assign(new Error('not implemented'), { statusCode: 501 }))

    await expect(storage.removeImageFolder(context(), `org/${ORG_ID}`)).resolves.toBe(20)
    expect(mocks.client.deleteObject).toHaveBeenCalledTimes(20)
    expect(stored.size).toBe(0)
  })

  it('presigns GET URLs on the images/ key, capped at seven days', async () => {
    mocks.client.getPresignedUrl.mockResolvedValue('https://r2.example/signed')
    await expect(storage.presignImageUrl(context(), 'org/x/logo/a.png', 10 * 24 * 3600)).resolves.toBe('https://r2.example/signed')
    expect(mocks.client.getPresignedUrl).toHaveBeenCalledWith('GET', 'images/org/x/logo/a.png', { expirySeconds: 604800 })
  })
})

describe('image tokens', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(new Date('2026-10-29T12:00:00.999Z'))
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('round-trips the user it was issued to', async () => {
    const issued = await storage.createImageToken(context(), USER_ID)
    expect(issued?.token).toMatch(new RegExp(`^${USER_ID}\\.\\d+\\.[\\w-]+$`))
    expect(issued!.expiresAt - Math.floor(Date.now() / 1000)).toBe(storage.IMAGE_TOKEN_TTL_SECONDS)
    await expect(storage.verifyImageToken(context(), issued!.token)).resolves.toBe(USER_ID)
  })

  it('rejects a token moved to another user, extended, tampered or malformed', async () => {
    const { token } = (await storage.createImageToken(context(), USER_ID))!
    const [, expiresAt, signature] = token.split('.')
    await expect(storage.verifyImageToken(context(), `${OTHER_USER_ID}.${expiresAt}.${signature}`)).resolves.toBeNull()
    await expect(storage.verifyImageToken(context(), `${USER_ID}.${Number(expiresAt) + 10}.${signature}`)).resolves.toBeNull()
    await expect(storage.verifyImageToken(context(), `${USER_ID}.${expiresAt}.${signature.slice(0, -2)}AA`)).resolves.toBeNull()
    await expect(storage.verifyImageToken(context(), 'garbage')).resolves.toBeNull()
    await expect(storage.createImageToken(context(), 'not-a-uuid')).resolves.toBeNull()
  })

  it('rejects an expired token and caps the lifetime', async () => {
    const short = (await storage.createImageToken(context(), USER_ID, 60))!
    const long = (await storage.createImageToken(context(), USER_ID, 30 * 24 * 3600))!
    expect(long.expiresAt - Math.floor(Date.now() / 1000)).toBe(storage.IMAGE_TOKEN_TTL_SECONDS)

    vi.setSystemTime(Date.now() + 120_000)
    await expect(storage.verifyImageToken(context(), short.token)).resolves.toBeNull()
  })
})

describe('legacy Supabase image import', () => {
  const ICON = `org/${ORG_ID}/com.app/icon`
  const STORAGE = 'https://sb.example/storage/v1'
  const notFound = () => Object.assign(new Error('missing'), { statusCode: 404 })
  const r2Puts = () => fetchMock.mock.calls.filter(([url]) => url === 'https://r2.example/put')

  function legacyEntry(updatedAt: string) {
    mocks.supabaseStorage.list.mockResolvedValue(Response.json([{ id: 'obj-1', name: 'icon', updated_at: updatedAt }]))
  }

  beforeEach(() => {
    // Routes the Storage REST calls to the handlers; anything else is the R2 PUT.
    fetchMock.mockImplementation(async (url: string, init: RequestInit = {}) => {
      if (url === `${STORAGE}/object/list/images`)
        return mocks.supabaseStorage.list(init)
      if (url === `${STORAGE}/object/authenticated/images/${ICON}`)
        return mocks.supabaseStorage.download(init)
      if (url === `${STORAGE}/object/images`)
        return mocks.supabaseStorage.remove(init)
      return new Response(null, { status: 200 })
    })
    mocks.supabaseStorage.download.mockImplementation(async () => new Response(new Uint8Array([9, 9]), { headers: { 'content-type': 'image/png' } }))
    mocks.supabaseStorage.remove.mockImplementation(async () => Response.json([]))
  })

  it('moves a fresh legacy upload into R2 and removes the Supabase copy', async () => {
    legacyEntry('2026-10-26T12:00:00Z')
    mocks.client.statObject.mockRejectedValue(notFound())

    await expect(storage.importLegacySupabaseImage(context(), ICON)).resolves.toBe(true)
    const listInit = mocks.supabaseStorage.list.mock.calls[0]![0] as RequestInit
    expect(listInit.method).toBe('POST')
    expect(listInit.headers).toEqual(expect.objectContaining({ Authorization: 'Bearer service-key', apikey: 'service-key' }))
    expect(JSON.parse(listInit.body as string)).toEqual({
      limit: 100,
      offset: 0,
      sortBy: { column: 'name', order: 'asc' },
      search: 'icon',
      prefix: `org/${ORG_ID}/com.app`,
    })
    expect(mocks.supabaseStorage.download).toHaveBeenCalledWith(expect.objectContaining({
      headers: expect.objectContaining({ Authorization: 'Bearer service-key' }),
    }))
    expect(mocks.client.getPresignedUrl).toHaveBeenCalledWith('PUT', `images/${ICON}`, expect.anything())
    expect(fetchMock).toHaveBeenCalledWith('https://r2.example/put', expect.objectContaining({
      body: new Uint8Array([9, 9]),
      headers: expect.objectContaining({ 'Content-Type': 'image/png' }),
    }))
    const removeInit = mocks.supabaseStorage.remove.mock.calls[0]![0] as RequestInit
    expect(removeInit.method).toBe('DELETE')
    expect(JSON.parse(removeInit.body as string)).toEqual({ prefixes: [ICON] })
  })

  it('overwrites R2 when an old CLI re-uploaded the icon after it', async () => {
    legacyEntry('2026-10-26T12:00:00Z')
    mocks.client.statObject.mockResolvedValue({ lastModified: new Date('2026-10-26T11:00:00Z') })

    await expect(storage.importLegacySupabaseImage(context(), ICON)).resolves.toBe(true)
    expect(r2Puts()).toHaveLength(1)
  })

  it('drops a stale migration leftover instead of overwriting a newer R2 upload', async () => {
    legacyEntry('2026-10-01T00:00:00Z')
    mocks.client.statObject.mockResolvedValue({ lastModified: new Date('2026-10-26T12:00:00Z') })

    await expect(storage.importLegacySupabaseImage(context(), ICON)).resolves.toBe(false)
    expect(mocks.supabaseStorage.download).not.toHaveBeenCalled()
    expect(r2Puts()).toHaveLength(0)
    expect(mocks.supabaseStorage.remove).toHaveBeenCalledOnce()
  })

  it('does nothing when Supabase has no such object', async () => {
    mocks.supabaseStorage.list.mockResolvedValue(Response.json([{ id: null, name: 'icon' }]))
    await expect(storage.importLegacySupabaseImage(context(), ICON)).resolves.toBe(false)
    expect(mocks.supabaseStorage.download).not.toHaveBeenCalled()
    expect(mocks.supabaseStorage.remove).not.toHaveBeenCalled()
    expect(r2Puts()).toHaveLength(0)
  })

  it.each([
    ['an error status', () => mocks.supabaseStorage.list.mockResolvedValue(new Response('boom', { status: 500 }))],
    ['a network error', () => mocks.supabaseStorage.list.mockRejectedValue(new TypeError('fetch failed'))],
  ])('logs and skips the import when the lookup fails with %s', async (_label, fail) => {
    fail()
    await expect(storage.importLegacySupabaseImage(context(), ICON)).resolves.toBe(false)
    expect(mocks.cloudlogErr).toHaveBeenCalledWith(expect.objectContaining({ message: 'Cannot look up legacy Supabase image', path: ICON }))
    expect(mocks.supabaseStorage.download).not.toHaveBeenCalled()
    expect(mocks.supabaseStorage.remove).not.toHaveBeenCalled()
  })

  it('keeps the Supabase copy when the download fails', async () => {
    legacyEntry('2026-10-26T12:00:00Z')
    mocks.client.statObject.mockRejectedValue(notFound())
    // Storage answers a missing object with 400 "Object not found".
    mocks.supabaseStorage.download.mockImplementation(async () => Response.json({ error: 'not_found' }, { status: 400 }))

    await expect(storage.importLegacySupabaseImage(context(), ICON)).resolves.toBe(false)
    expect(mocks.cloudlogErr).toHaveBeenCalledWith(expect.objectContaining({ message: 'Cannot download legacy Supabase image', path: ICON }))
    expect(r2Puts()).toHaveLength(0)
    expect(mocks.supabaseStorage.remove).not.toHaveBeenCalled()
  })

  it('still reports the import when removing the Supabase copy fails', async () => {
    legacyEntry('2026-10-26T12:00:00Z')
    mocks.client.statObject.mockRejectedValue(notFound())
    mocks.supabaseStorage.remove.mockImplementation(async () => new Response('denied', { status: 403 }))

    await expect(storage.importLegacySupabaseImage(context(), ICON)).resolves.toBe(true)
    expect(r2Puts()).toHaveLength(1)
    expect(mocks.cloudlogErr).toHaveBeenCalledWith(expect.objectContaining({ message: 'Could not remove the legacy Supabase image', path: ICON }))
  })
})

describe('image access rules', () => {
  it('parses the ownership layout and rejects unsafe paths', () => {
    expect(parseImagePath(`org/${ORG_ID}/logo/a.png`)).toEqual({ kind: 'org_logo', orgId: ORG_ID })
    expect(parseImagePath(`org/${ORG_ID}/com.app/icon`)).toEqual({ kind: 'app', orgId: ORG_ID, appId: 'com.app', fileName: 'icon' })
    expect(parseImagePath(`${USER_ID}/avatar.png`)).toEqual({ kind: 'user', userId: USER_ID })
    expect(parseImagePath('public/capgo.png')).toEqual({ kind: 'public' })
    expect(parseImagePath(`org/${ORG_ID}/com.app`)).toBeNull()
    expect(parseImagePath(`org/not-a-uuid/logo/a.png`)).toBeNull()
    expect(parseImagePath(`${USER_ID}/../x.png`)).toBeNull()
    expect(parseImagePath('bare.png')).toBeNull()
    expect(parseImagePath('someone/avatar.png')).toBeNull()
  })

  it('requires a signed-in caller', async () => {
    await expect(canAccessImagePath(context(null), 'public/capgo.png', 'read')).resolves.toBe(false)
  })

  it('lets users manage their own folder and blocks other users', async () => {
    await expect(canAccessImagePath(context(), `${USER_ID}/a.png`, 'write')).resolves.toBe(true)
    await expect(canAccessImagePath(context(), `${OTHER_USER_ID}/a.png`, 'write')).resolves.toBe(false)
    await expect(canAccessImagePath(context(), `${OTHER_USER_ID}/a.png`, 'delete')).resolves.toBe(false)
  })

  it('lets org member readers see a teammate avatar with one batched check', async () => {
    mocks.checkPermissionInMemberOrgs.mockResolvedValue(true)
    await expect(canAccessImagePath(context(), `${OTHER_USER_ID}/a.png`, 'read')).resolves.toBe(true)
    expect(mocks.checkPermissionInMemberOrgs).toHaveBeenCalledTimes(1)
    expect(mocks.checkPermissionInMemberOrgs).toHaveBeenCalledWith(expect.anything(), 'org.read_members', OTHER_USER_ID)
    expect(mocks.checkPermission).not.toHaveBeenCalled()
  })

  it('maps org logo access to org permissions', async () => {
    mocks.checkPermission.mockImplementation(async (_c: unknown, permission: string) => permission === 'org.read')
    await expect(canAccessImagePath(context(), `org/${ORG_ID}/logo/a.png`, 'read')).resolves.toBe(true)
    await expect(canAccessImagePath(context(), `org/${ORG_ID}/logo/a.png`, 'write')).resolves.toBe(false)
    expect(mocks.checkPermission).toHaveBeenCalledWith(expect.anything(), 'org.update_settings', { orgId: ORG_ID })
  })

  it('allows a create-only grant to write the onboarding icon of a new app only', async () => {
    mocks.checkPermission.mockImplementation(async (_c: unknown, permission: string) => permission === 'org.create_app')
    await expect(canAccessImagePath(context(), `org/${ORG_ID}/com.new/icon`, 'write')).resolves.toBe(true)
    await expect(canAccessImagePath(context(), `org/${ORG_ID}/com.new/other.png`, 'write')).resolves.toBe(false)

    mocks.app = { data: { owner_org: ORG_ID, need_onboarding: false }, error: null }
    await expect(canAccessImagePath(context(), `org/${ORG_ID}/com.new/icon`, 'write')).resolves.toBe(false)

    mocks.app = { data: { owner_org: ORG_ID, need_onboarding: true }, error: null }
    await expect(canAccessImagePath(context(), `org/${ORG_ID}/com.new/icon`, 'write')).resolves.toBe(true)
  })

  it('refuses app image writes when the app belongs to another org', async () => {
    mocks.checkPermission.mockResolvedValue(true)
    mocks.app = { data: { owner_org: '44444444-4444-4444-8444-444444444444', need_onboarding: true }, error: null }
    await expect(canAccessImagePath(context(), `org/${ORG_ID}/com.app/icon`, 'write')).resolves.toBe(false)
  })

  it('keeps public assets read-only', async () => {
    await expect(canAccessImagePath(context(), 'public/capgo.png', 'read')).resolves.toBe(true)
    await expect(canAccessImagePath(context(), 'public/capgo.png', 'write')).resolves.toBe(false)
  })
})
