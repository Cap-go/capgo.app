import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mockPgClient } from './support/reylo-mock-client.ts'

const retryGetMock = vi.fn()
const retryHeadMock = vi.fn()
const queryMock = vi.fn()
const closeClientMock = vi.fn()
const getPgClientMock = vi.fn(async () => mockPgClient(queryMock))

vi.mock('hono/adapter', async (importOriginal) => {
  const actual = await importOriginal<typeof import('hono/adapter')>()
  return {
    ...actual,
    getRuntimeKey: () => 'workerd',
  }
})

vi.mock('../backend/functions/_backend/utils/discord.ts', () => ({
  sendDiscordAlert500: () => Promise.resolve(),
  sendDiscordAlert: () => Promise.resolve(),
}))

vi.mock('../backend/functions/_backend/plugin_runtime/utils/pg.ts', () => ({
  closeClient: closeClientMock,
  getPgClient: getPgClientMock,
}))

vi.mock('../backend/functions/_backend/utils/pg.ts', () => ({
  closeClient: closeClientMock,
  getAppOwnerPostgres: vi.fn(),
  getDatabaseURL: vi.fn(() => 'postgres://test'),
  getPgExecutor: vi.fn(() => ({})),
  getPgClient: getPgClientMock,
}))

vi.mock('../backend/functions/_backend/files/retry.ts', () => ({
  DEFAULT_RETRY_PARAMS: {},
  RetryBucket: class RetryBucketMock {
    get(key: string) {
      return retryGetMock(key)
    }

    head(key: string) {
      return retryHeadMock(key)
    }
  },
}))

const NON_PERSISTING_CF_HOSTS = new Set([
  'api.capgo.app',
  'api.capgo.com.cn',
  'plugin.capgo.app',
  'updater.capgo.com.cn',
])

interface StoredEntry {
  bytes: Uint8Array
  headers: Array<[string, string]>
  status: number
  statusText: string
}

/**
 * Strict Cloudflare Cache API mock:
 * - Drops puts and misses matches on hosts known not to persist in Cloudflare Cache API.
 * - Only caches and matches GET requests (HEAD keys miss GET entries).
 * - Keys strictly by full request.url (no pathname fallback).
 * - Tracks Response.clone() calls and ReadableStream.cancel() calls on matched responses.
 */
function createStrictCfCache() {
  const entries = new Map<string, StoredEntry>()
  const cloneSpy = vi.fn()
  const cancelSpy = vi.fn()
  const putRequests: Request[] = []

  const cache = {
    async match(request: Request) {
      const url = new URL(request.url)
      if (NON_PERSISTING_CF_HOSTS.has(url.hostname))
        return undefined
      if (request.method !== 'GET')
        return undefined
      const stored = entries.get(request.url)
      if (!stored)
        return undefined

      const storedHeaders = new Headers(stored.headers)
      const ifNoneMatch = request.headers.get('if-none-match')
      const storedEtag = storedHeaders.get('etag')
      const ifModifiedSince = request.headers.get('if-modified-since')
      const storedLastModified = storedHeaders.get('last-modified')
      const etagMatches = Boolean(ifNoneMatch && storedEtag && (ifNoneMatch === '*' || ifNoneMatch.split(',').map(v => v.trim()).includes(storedEtag)))
      const notModifiedSince = Boolean(
        !ifNoneMatch
        && ifModifiedSince
        && storedLastModified
        && Number.isFinite(Date.parse(ifModifiedSince))
        && Number.isFinite(Date.parse(storedLastModified))
        && Date.parse(storedLastModified) <= Date.parse(ifModifiedSince),
      )
      if (etagMatches || notModifiedSince) {
        const headers304 = new Headers()
        for (const name of ['etag', 'cache-control', 'last-modified']) {
          const val = storedHeaders.get(name)
          if (val != null)
            headers304.set(name, val)
        }
        return new Response(null, { status: 304, statusText: 'Not Modified', headers: headers304 })
      }

      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(stored.bytes.slice())
          controller.close()
        },
        cancel() {
          cancelSpy()
        },
      })
      const response = new Response(body, {
        status: stored.status,
        statusText: stored.statusText,
        headers: stored.headers,
      })
      const originalClone = response.clone.bind(response)
      response.clone = () => {
        cloneSpy()
        return originalClone()
      }
      return response
    },
    async put(request: Request, response: Response) {
      putRequests.push(request)
      const url = new URL(request.url)
      if (NON_PERSISTING_CF_HOSTS.has(url.hostname) || request.method !== 'GET')
        return
      const bytes = new Uint8Array(await response.arrayBuffer())
      entries.set(request.url, {
        bytes,
        headers: [...response.headers.entries()],
        status: response.status,
        statusText: response.statusText,
      })
    },
    async delete(request: Request) {
      if (request.method !== 'GET')
        return false
      return entries.delete(request.url)
    },
  }

  return { cache, entries, cloneSpy, cancelSpy, putRequests }
}

function createR2Object(key: string, bodyText = 'bundle payload bytes'): R2ObjectBody {
  const encoded = new TextEncoder().encode(bodyText)
  return {
    body: new Response(encoded).body,
    checksums: {},
    customMetadata: { 'X-Checksum-Sha256': 'abc123checksum==' },
    etag: 'etag-1',
    httpEtag: '"etag-1"',
    httpMetadata: {},
    key,
    size: encoded.byteLength,
    uploaded: new Date(),
    version: 'v1',
    writeHttpMetadata(headers: Headers) {
      headers.set('content-type', key.endsWith('.zip') ? 'application/zip' : 'application/javascript')
    },
  } as unknown as R2ObjectBody
}

function createR2HeadObject(key: string, size: number): R2Object {
  return {
    checksums: {},
    customMetadata: { 'X-Checksum-Sha256': 'abc123checksum==' },
    etag: 'etag-1',
    httpEtag: '"etag-1"',
    httpMetadata: {},
    key,
    size,
    uploaded: new Date(),
    version: 'v1',
    writeHttpMetadata(headers: Headers) {
      headers.set('content-type', key.endsWith('.zip') ? 'application/zip' : 'application/javascript')
    },
  } as unknown as R2Object
}

async function createFilesApp() {
  const { app: files } = await import('../backend/functions/_backend/files/files.ts')
  const { createAllCatch, createHono } = await import('../backend/functions/_backend/utils/hono.ts')
  const { version } = await import('../backend/functions/_backend/utils/version.ts')

  const appGlobal = createHono('files', version)
  appGlobal.route('/files', files)
  createAllCatch(appGlobal, 'files')
  return appGlobal
}

const originalCaches = globalThis.caches

describe('file read cache key canonicalization, HEAD hits, and zero-overhead live cache hits', () => {
  beforeEach(() => {
    vi.resetModules()
    vi.clearAllMocks()
    vi.stubEnv('FILES_BANDWIDTH_ZONE_TAGS', 'zone-tag-test')
    queryMock.mockResolvedValue({ rows: [] })
  })

  afterEach(() => {
    globalThis.caches = originalCaches
    vi.unstubAllEnvs()
  })

  it('canonicalizes alias hosts and HEAD/GET methods to the same GET Cache API key', async () => {
    const { buildFileReadCacheRequest } = await import('../backend/functions/_backend/files/file_read_cache.ts')
    const path = '/files/read/attachments/orgs/org-1/apps/com.example.app/bundle.zip'
    const expectedUrl = `https://plugin.eu.capgo.app${path}?key=sha256val&range=`

    const variants = [
      new Request(`https://api.capgo.app${path}?device_id=d1&sg=grant1&key=sha256val`, { method: 'GET' }),
      new Request(`https://api.capgo.com.cn${path}?key=sha256val&device_id=d2`, { method: 'GET' }),
      new Request(`https://plugin.capgo.app${path}?key=sha256val`, { method: 'HEAD', headers: { authorization: 'Bearer secret' } }),
      new Request(`https://updater.capgo.com.cn${path}?key=sha256val&sg=grant2`, { method: 'HEAD' }),
      new Request(`https://plugin.eu.capgo.app${path}?key=sha256val`, { method: 'GET' }),
    ]

    for (const req of variants) {
      const cacheReq = buildFileReadCacheRequest(req)
      expect(cacheReq.url).toBe(expectedUrl)
      expect(cacheReq.method).toBe('GET')
      expect(cacheReq.headers.get('authorization')).toBeNull()
    }

    // Regional, custom, preprod, and local hosts keep their own hostname unchanged.
    expect(buildFileReadCacheRequest(new Request(`https://plugin.na.capgo.app${path}`)).url)
      .toBe(`https://plugin.na.capgo.app${path}?range=`)
    expect(buildFileReadCacheRequest(new Request(`https://files.capgo.app${path}`)).url)
      .toBe(`https://files.capgo.app${path}?range=`)
    expect(buildFileReadCacheRequest(new Request(`https://plugin.preprod.capgo.app${path}`)).url)
      .toBe(`https://plugin.preprod.capgo.app${path}?range=`)
    expect(buildFileReadCacheRequest(new Request(`http://localhost:8787${path}`)).url)
      .toBe(`http://localhost:8787${path}?range=`)
    expect(buildFileReadCacheRequest(new Request(`https://files.selfhosted.example${path}`)).url)
      .toBe(`https://files.selfhosted.example${path}?range=`)

    // Range requests remain distinct from full-file entries.
    const rangedHead = buildFileReadCacheRequest(new Request(`https://api.capgo.app${path}`, {
      method: 'HEAD',
      headers: { range: 'bytes=0-99' },
    }))
    expect(rangedHead.method).toBe('GET')
    expect(rangedHead.url).toBe(`https://plugin.eu.capgo.app${path}?range=bytes%3D0-99`)
  })

  it('purges canonicalized read entries across alias hosts and files.capgo.app', async () => {
    const { cache, entries } = createStrictCfCache()
    globalThis.caches = { default: cache } as any

    const {
      buildDeletedFileMarkerRequest,
      buildFileReadCacheRequest,
      fileReadCacheTestUtils,
      purgeFileReadCache,
    } = await import('../backend/functions/_backend/files/file_read_cache.ts')

    const fileId = 'orgs/org-1/apps/com.example.purge/1.0.0.zip'
    const checksum = 'b'.repeat(64)

    const apiKey = buildFileReadCacheRequest(new Request(`https://api.capgo.app/files/read/attachments/${fileId}`))
    const cnKeyedKey = buildFileReadCacheRequest(new Request(`https://api.capgo.com.cn/files/read/attachments/${fileId}?device_id=dev-1&key=${checksum}`))
    const filesHostKey = buildFileReadCacheRequest(new Request(`https://files.capgo.app/files/read/attachments/${fileId}?key=${checksum}`))
    const naKey = buildFileReadCacheRequest(new Request(`https://plugin.na.capgo.app/files/read/attachments/${fileId}?key=${checksum}`))
    const hkKey = buildFileReadCacheRequest(new Request(`https://plugin.hk.capgo.app/files/read/attachments/${fileId}`))

    await cache.put(apiKey, new Response('zip-1'))
    await cache.put(cnKeyedKey, new Response('zip-2'))
    await cache.put(filesHostKey, new Response('zip-3'))
    await cache.put(naKey, new Response('zip-na'))
    await cache.put(hkKey, new Response('zip-hk'))

    // Confirm all entries were stored under canonical keys in strict CF cache.
    expect(apiKey.url).toBe(`https://plugin.eu.capgo.app/files/read/attachments/${fileId}?range=`)
    expect(cnKeyedKey.url).toBe(`https://plugin.eu.capgo.app/files/read/attachments/${fileId}?key=${checksum}&range=`)
    expect(naKey.url).toBe(`https://plugin.na.capgo.app/files/read/attachments/${fileId}?key=${checksum}&range=`)
    expect(hkKey.url).toBe(`https://plugin.hk.capgo.app/files/read/attachments/${fileId}?range=`)
    expect(await cache.match(apiKey)).toBeDefined()
    expect(await cache.match(cnKeyedKey)).toBeDefined()
    expect(await cache.match(filesHostKey)).toBeDefined()
    expect(await cache.match(naKey)).toBeDefined()
    expect(await cache.match(hkKey)).toBeDefined()

    // Purge request list uses canonicalized GET requests with regional origins and no duplicates.
    const purgeRequests = fileReadCacheTestUtils.buildFileReadCacheRequestsForPath(fileId, checksum)
    expect(purgeRequests.every(req => req.method === 'GET')).toBe(true)
    expect(purgeRequests.some(req => new URL(req.url).hostname === 'api.capgo.app')).toBe(false)
    expect(new Set(purgeRequests.map(req => req.url)).size).toBe(purgeRequests.length)
    const purgeHosts = new Set(purgeRequests.map(req => new URL(req.url).hostname))
    for (const host of [
      'plugin.eu.capgo.app',
      'plugin.na.capgo.app',
      'plugin.sa.capgo.app',
      'plugin.af.capgo.app',
      'plugin.as.capgo.app',
      'plugin.oc.capgo.app',
      'plugin.hk.capgo.app',
      'plugin.jp.capgo.app',
      'plugin.me.capgo.app',
      'files.capgo.app',
    ]) {
      expect(purgeHosts.has(host)).toBe(true)
    }

    await purgeFileReadCache(fileId, checksum)

    expect(await cache.match(apiKey)).toBeUndefined()
    expect(await cache.match(cnKeyedKey)).toBeUndefined()
    expect(await cache.match(filesHostKey)).toBeUndefined()
    expect(await cache.match(naKey)).toBeUndefined()
    expect(await cache.match(hkKey)).toBeUndefined()
    expect(entries.has(buildDeletedFileMarkerRequest(fileId).url)).toBe(true)
  })

  it('serves HEAD from a GET-cached entry across alias hosts with zero R2 calls and cancels body stream', async () => {
    const { cache, cloneSpy, cancelSpy } = createStrictCfCache()
    globalThis.caches = { default: cache } as any

    const fileId = 'orgs/org-1/apps/com.example.app/delta/hash_index.js'
    const payload = 'console.log("hello capgo");'
    retryGetMock.mockResolvedValue(createR2Object(fileId, payload))
    retryHeadMock.mockResolvedValue(createR2HeadObject(fileId, payload.length))

    const appGlobal = await createFilesApp()
    const waits: Promise<unknown>[] = []
    const ctx = { waitUntil: (p: Promise<unknown>) => waits.push(p) } as any
    const bucket = { put: vi.fn(), head: vi.fn(), get: vi.fn() }

    // 1. Cold GET on api.capgo.app populates canonical plugin.eu.capgo.app GET cache entry.
    const getRes = await appGlobal.fetch(
      new Request(`https://api.capgo.app/files/read/attachments/${fileId}?device_id=dev-1`),
      { ATTACHMENT_BUCKET: bucket },
      ctx,
    )
    expect(getRes.status).toBe(200)
    expect(await getRes.text()).toBe(payload)
    await Promise.all(waits)
    waits.length = 0
    expect(retryGetMock).toHaveBeenCalledTimes(1)
    expect(retryHeadMock).not.toHaveBeenCalled()

    // 2. HEAD on api.capgo.com.cn hits the GET-cached entry with zero R2 calls.
    const headRes = await appGlobal.fetch(
      new Request(`https://api.capgo.com.cn/files/read/attachments/${fileId}?device_id=dev-2`, { method: 'HEAD' }),
      { ATTACHMENT_BUCKET: bucket },
      ctx,
    )
    await Promise.all(waits)
    waits.length = 0

    expect(headRes.status).toBe(200)
    expect((await headRes.arrayBuffer()).byteLength).toBe(0)
    expect(headRes.headers.get('content-length')).toBe(String(payload.length))
    expect(headRes.headers.get('content-type')).toBe('application/javascript')
    expect(headRes.headers.get('etag')).toBe('"etag-1"')
    expect(headRes.headers.get('x-checksum-sha256')).toBe('abc123checksum==')
    expect(headRes.headers.get('content-disposition')).toBe(`attachment; filename="${fileId}"`)
    expect(headRes.headers.get('cache-control')).toBe('public, max-age=31536000, immutable, no-transform')
    expect(retryGetMock).toHaveBeenCalledTimes(1)
    expect(retryHeadMock).not.toHaveBeenCalled()
    expect(bucket.put).not.toHaveBeenCalled()
    expect(cloneSpy).not.toHaveBeenCalled()
    expect(cancelSpy).toHaveBeenCalledTimes(1)

    // 3. Ranged HEAD still misses full-file cache entry and returns 206 via R2 head().
    const rangedHead = await appGlobal.fetch(
      new Request(`https://api.capgo.app/files/read/attachments/${fileId}`, {
        method: 'HEAD',
        headers: { range: 'bytes=0-6' },
      }),
      { ATTACHMENT_BUCKET: bucket },
      ctx,
    )
    expect(rangedHead.status).toBe(206)
    expect(rangedHead.headers.get('content-length')).toBe('7')
    expect(rangedHead.headers.get('content-range')).toBe(`bytes 0-6/${payload.length}`)
    expect((await rangedHead.arrayBuffer()).byteLength).toBe(0)
    expect(retryHeadMock).toHaveBeenCalledTimes(1)
  })

  it('avoids redundant R2 bucket.head() and full-body response.clone() on normal live GET cache hits', async () => {
    const { cache, cloneSpy } = createStrictCfCache()
    globalThis.caches = { default: cache } as any

    const fileId = 'orgs/org-1/apps/com.example.app/bundle.zip'
    const payload = 'live-bundle-zip-bytes'
    retryGetMock.mockResolvedValue(createR2Object(fileId, payload))

    const appGlobal = await createFilesApp()
    const waits: Promise<unknown>[] = []
    const ctx = { waitUntil: (p: Promise<unknown>) => waits.push(p) } as any
    const bucket = { put: vi.fn(), head: vi.fn(), get: vi.fn() }

    // Warm the cache on api.capgo.app.
    const first = await appGlobal.fetch(
      new Request(`https://api.capgo.app/files/read/attachments/${fileId}?device_id=dev-1`),
      { ATTACHMENT_BUCKET: bucket },
      ctx,
    )
    expect(first.status).toBe(200)
    expect(await first.text()).toBe(payload)
    await Promise.all(waits)
    waits.length = 0

    // Subsequent GET hits on api.capgo.app and api.capgo.com.cn must never call R2 or clone().
    for (const host of ['api.capgo.app', 'api.capgo.com.cn', 'plugin.eu.capgo.app']) {
      const hit = await appGlobal.fetch(
        new Request(`https://${host}/files/read/attachments/${fileId}?device_id=dev-2`),
        { ATTACHMENT_BUCKET: bucket },
        ctx,
      )
      expect(hit.status).toBe(200)
      expect(await hit.text()).toBe(payload)
      await Promise.all(waits)
      waits.length = 0
    }

    expect(retryGetMock).toHaveBeenCalledTimes(1)
    expect(retryHeadMock).not.toHaveBeenCalled()
    expect(bucket.head).not.toHaveBeenCalled()
    expect(bucket.put).not.toHaveBeenCalled()
    expect(cloneSpy).not.toHaveBeenCalled()
  })

  it('blocks deleted cached bundles on both GET and HEAD and fails open on DB lookup errors', async () => {
    const { cache, cancelSpy } = createStrictCfCache()
    globalThis.caches = { default: cache } as any

    const fileId = 'orgs/org-1/apps/com.example.deleted/bundle.zip'
    const { buildFileReadCacheRequest, markFileDeletedInCache } = await import('../backend/functions/_backend/files/file_read_cache.ts')
    await cache.put(
      buildFileReadCacheRequest(new Request(`https://api.capgo.app/files/read/attachments/${fileId}`)),
      new Response('cached zip bytes', {
        headers: { 'content-type': 'application/zip', 'content-length': '16' },
      }),
    )

    const appGlobal = await createFilesApp()
    const ctx = { waitUntil: () => {} } as any
    const bucket = { put: vi.fn(), head: vi.fn(), get: vi.fn() }

    // 1. Deleted DB row -> 404 on both GET and HEAD, body cancelled, zero R2 ops.
    queryMock.mockResolvedValue({ rows: [{ deleted: true, deleted_at: '2026-12-01T00:00:00Z' }] })
    const deletedGet = await appGlobal.fetch(
      new Request(`https://api.capgo.app/files/read/attachments/${fileId}`),
      { ATTACHMENT_BUCKET: bucket },
      ctx,
    )
    const deletedHead = await appGlobal.fetch(
      new Request(`https://api.capgo.com.cn/files/read/attachments/${fileId}`, { method: 'HEAD' }),
      { ATTACHMENT_BUCKET: bucket },
      ctx,
    )
    expect(deletedGet.status).toBe(404)
    expect(await deletedGet.json()).toMatchObject({ error: 'not_found' })
    expect(deletedHead.status).toBe(404)
    expect((await deletedHead.arrayBuffer()).byteLength).toBe(0)
    expect(cancelSpy).toHaveBeenCalledTimes(2)
    expect(retryHeadMock).not.toHaveBeenCalled()
    expect(retryGetMock).not.toHaveBeenCalled()

    // 2. DB error -> fail open (200) on both GET and HEAD.
    queryMock.mockRejectedValue(new Error('hyperdrive blip'))
    const failOpenGet = await appGlobal.fetch(
      new Request(`https://api.capgo.app/files/read/attachments/${fileId}`),
      { ATTACHMENT_BUCKET: bucket },
      ctx,
    )
    const failOpenHead = await appGlobal.fetch(
      new Request(`https://api.capgo.com.cn/files/read/attachments/${fileId}`, { method: 'HEAD' }),
      { ATTACHMENT_BUCKET: bucket },
      ctx,
    )
    expect(failOpenGet.status).toBe(200)
    expect(await failOpenGet.text()).toBe('cached zip bytes')
    expect(failOpenHead.status).toBe(200)
    expect(failOpenHead.headers.get('content-length')).toBe('16')
    expect((await failOpenHead.arrayBuffer()).byteLength).toBe(0)
    expect(retryHeadMock).not.toHaveBeenCalled()

    // 3. Deleted marker -> 404 on both GET and HEAD without querying DB.
    queryMock.mockClear()
    await markFileDeletedInCache(fileId)
    const markerGet = await appGlobal.fetch(
      new Request(`https://api.capgo.app/files/read/attachments/${fileId}`),
      { ATTACHMENT_BUCKET: bucket },
      ctx,
    )
    const markerHead = await appGlobal.fetch(
      new Request(`https://api.capgo.com.cn/files/read/attachments/${fileId}`, { method: 'HEAD' }),
      { ATTACHMENT_BUCKET: bucket },
      ctx,
    )
    expect(markerGet.status).toBe(404)
    expect(markerHead.status).toBe(404)
    expect(queryMock).not.toHaveBeenCalled()
  })

  it('forwards conditional GET headers to cache.match for 304 hits while keeping cache.put keys clean', async () => {
    const { cache, putRequests } = createStrictCfCache()
    globalThis.caches = { default: cache } as any

    const { buildFileReadCacheRequest } = await import('../backend/functions/_backend/files/file_read_cache.ts')
    const fileId = 'orgs/org-1/apps/com.example.conditional/delta/hash_app.js'
    const url = `https://api.capgo.app/files/read/attachments/${fileId}?device_id=dev-1`
    const lastModified = 'Wed, 01 Dec 2026 00:00:00 GMT'

    // Unit check: only GET + includeConditionalHeaders preserves If-None-Match / If-Modified-Since.
    const conditionalGet = new Request(url, {
      method: 'GET',
      headers: {
        'authorization': 'Bearer secret',
        'if-none-match': '"etag-1"',
        'if-modified-since': lastModified,
      },
    })
    const matchReq = buildFileReadCacheRequest(conditionalGet, { includeConditionalHeaders: true })
    expect(matchReq.headers.get('if-none-match')).toBe('"etag-1"')
    expect(matchReq.headers.get('if-modified-since')).toBe(lastModified)
    expect(matchReq.headers.get('authorization')).toBeNull()

    const putReq = buildFileReadCacheRequest(conditionalGet)
    expect(putReq.headers.get('if-none-match')).toBeNull()
    expect(putReq.headers.get('if-modified-since')).toBeNull()

    const conditionalHead = new Request(url, {
      method: 'HEAD',
      headers: { 'if-none-match': '"etag-1"', 'if-modified-since': lastModified },
    })
    const headMatchReq = buildFileReadCacheRequest(conditionalHead, { includeConditionalHeaders: true })
    expect(headMatchReq.headers.get('if-none-match')).toBeNull()
    expect(headMatchReq.headers.get('if-modified-since')).toBeNull()

    // End-to-end: cold conditional GET stores with clean key, warm conditional GET returns 304.
    const payload = 'console.log("conditional");'
    retryGetMock.mockResolvedValue(createR2Object(fileId, payload))
    const appGlobal = await createFilesApp()
    const waits: Promise<unknown>[] = []
    const ctx = { waitUntil: (p: Promise<unknown>) => waits.push(p) } as any
    const bucket = { put: vi.fn(), head: vi.fn(), get: vi.fn() }

    const coldRes = await appGlobal.fetch(
      new Request(url, { headers: { 'if-none-match': '"stale-etag"', 'if-modified-since': lastModified } }),
      { ATTACHMENT_BUCKET: bucket },
      ctx,
    )
    expect(coldRes.status).toBe(200)
    expect(await coldRes.text()).toBe(payload)
    await Promise.all(waits)
    waits.length = 0

    // cache.put must receive a clean headerless GET request.
    expect(putRequests).toHaveLength(1)
    expect(putRequests[0]!.method).toBe('GET')
    expect(putRequests[0]!.headers.get('if-none-match')).toBeNull()
    expect(putRequests[0]!.headers.get('if-modified-since')).toBeNull()

    // Matching If-None-Match on GET returns 304 Not Modified with zero R2 reads.
    const notModifiedRes = await appGlobal.fetch(
      new Request(`https://api.capgo.com.cn/files/read/attachments/${fileId}`, {
        headers: { 'if-none-match': '"etag-1"' },
      }),
      { ATTACHMENT_BUCKET: bucket },
      ctx,
    )
    expect(notModifiedRes.status).toBe(304)
    expect(notModifiedRes.headers.get('etag')).toBe('"etag-1"')
    expect((await notModifiedRes.arrayBuffer()).byteLength).toBe(0)
    expect(retryGetMock).toHaveBeenCalledTimes(1)

    // Non-matching If-None-Match still gets 200 from cache.
    const mismatchRes = await appGlobal.fetch(
      new Request(url, { headers: { 'if-none-match': '"other-etag"' } }),
      { ATTACHMENT_BUCKET: bucket },
      ctx,
    )
    expect(mismatchRes.status).toBe(200)
    expect(await mismatchRes.text()).toBe(payload)
    expect(retryGetMock).toHaveBeenCalledTimes(1)

    // HEAD with matching If-None-Match keeps 200 metadata (including Content-Length).
    const headRes = await appGlobal.fetch(
      new Request(url, { method: 'HEAD', headers: { 'if-none-match': '"etag-1"' } }),
      { ATTACHMENT_BUCKET: bucket },
      ctx,
    )
    expect(headRes.status).toBe(200)
    expect(headRes.headers.get('content-length')).toBe(String(payload.length))
    expect((await headRes.arrayBuffer()).byteLength).toBe(0)
    expect(retryGetMock).toHaveBeenCalledTimes(1)
    expect(retryHeadMock).not.toHaveBeenCalled()
  })
})
