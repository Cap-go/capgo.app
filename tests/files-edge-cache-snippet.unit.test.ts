import { afterEach, describe, expect, it, vi } from 'vitest'
import snippet from '../cloudflare_workers/files_edge_cache/index.js'
import { FILES_EDGE_MAX_BYTES, FILES_EDGE_TEE_MAX_BYTES, FILES_SNIPPET_HEADER, filesEdgeCacheKey, storeFilesEdgeFill } from '../supabase/functions/_backend/files/files_edge_fill.ts'
import { updatesCacheTagForScope } from '../supabase/functions/_backend/plugin_runtime/utils/updatesCacheTag.ts'

const FILE_ID = 'orgs/org-1/apps/com.demo.app/delta/abc_index.js'
const READ_URL = `https://plugin.eu.capgo.app/files/read/attachments/${FILE_ID}?key=123&device_id=dev-1`

function memoryCache() {
  const store = new Map<string, Response>()
  return {
    store,
    match: vi.fn(async (key: string) => {
      const hit = store.get(key)
      return hit ? hit.clone() : undefined
    }),
    put: vi.fn(async (key: string, response: Response) => {
      const body = await response.arrayBuffer()
      store.set(key, new Response(body, { status: response.status, headers: response.headers }))
    }),
  }
}

const KEY = `https://capgo-files-snippet.internal/v1/files/read/attachments/${FILE_ID}?key=123`
const snippetRequest = (init: RequestInit = {}, url = READ_URL) =>
  new Request(url, { ...init, headers: { [FILES_SNIPPET_HEADER]: '1', ...(init.headers as Record<string, string> ?? {}) } })
const ok = (body = 'bytes', length = String(new TextEncoder().encode(body).length)) => new Response(body, {
  status: 200,
  headers: { 'content-length': length, 'cache-control': 'public, max-age=31536000, no-transform', 'x-checksum-sha256': 'sum' },
})
const waits: Promise<unknown>[] = []
const ctx = { waitUntil: (promise: Promise<unknown>) => { waits.push(promise) } }

describe('files edge cache: worker fill + snippet read', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
    waits.length = 0
  })

  it('the worker stores the read and the snippet answers the next device from it', async () => {
    const cache = memoryCache()
    vi.stubGlobal('caches', { default: cache })
    const worker = vi.fn(async (request: Request) => storeFilesEdgeFill(request, ok(), FILE_ID, false, cache, ctx, async () => ok()))
    vi.stubGlobal('fetch', worker)

    const first = await snippet.fetch(new Request(READ_URL))
    expect(await first.text()).toBe('bytes')
    await Promise.all(waits)
    expect(worker).toHaveBeenCalledTimes(1)
    expect(worker.mock.calls[0][0].headers.get(FILES_SNIPPET_HEADER)).toBe('1')
    expect(first.headers.get('cache-tag')).toBeNull()
    expect(first.headers.get('cache-control')).toBe('public, max-age=31536000, no-transform')
    expect([...cache.store.keys()]).toEqual([KEY])
    expect(cache.store.get(KEY)?.headers.get('cache-tag')).toBe('capgo-files-v1,capgo-files-v1-com.demo.app')
    expect(cache.store.get(KEY)?.headers.get('cache-control')).toBe('public, max-age=2592000')

    const second = await snippet.fetch(new Request(READ_URL.replace('dev-1', 'dev-2')))
    expect(worker).toHaveBeenCalledTimes(1)
    expect(second.headers.get('x-capgo-files-edge')).toBe('HIT')
    expect(second.headers.get('x-checksum-sha256')).toBe('sum')
    expect(second.headers.get('cache-control')).toBe('public, max-age=31536000, no-transform')
    expect(second.headers.get('cache-tag')).toBeNull()
    expect(second.headers.get('x-capgo-files-cache-control')).toBeNull()
    expect(await second.text()).toBe('bytes')
  })

  it.each([
    ['a range read', new Request(READ_URL, { headers: { range: 'bytes=0-1' } })],
    ['a CLI check', new Request(READ_URL, { headers: { 'x-cli-version': '7.0.0' } })],
    ['a nocache read', new Request(`${READ_URL}&nocache=1`)],
    ['a HEAD request', new Request(READ_URL, { method: 'HEAD' })],
    ['a browser read with an Origin', new Request(READ_URL, { headers: { origin: 'capacitor://localhost' } })],
    ['an upload path', new Request('https://api.capgo.app/files/upload/attachments/x')],
  ])('the snippet passes %s straight to the worker', async (_label, request) => {
    const cache = memoryCache()
    vi.stubGlobal('caches', { default: cache })
    const origin = vi.fn(async (_input: Request) => new Response('origin'))
    vi.stubGlobal('fetch', origin)
    await snippet.fetch(request)
    expect(origin).toHaveBeenCalledWith(request)
    expect(cache.match).not.toHaveBeenCalled()
  })

  it('stores large files first and streams them back from the copy', async () => {
    const cache = memoryCache()
    const big = ok('x', String(FILES_EDGE_TEE_MAX_BYTES + 1))
    const refetch = vi.fn(async () => ok())
    const answer = await storeFilesEdgeFill(snippetRequest(), big, FILE_ID, false, cache, ctx, refetch)
    expect(cache.put).toHaveBeenCalledTimes(1)
    expect(cache.match).toHaveBeenCalledWith(KEY)
    expect(refetch).not.toHaveBeenCalled()
    expect(answer.headers.get('cache-control')).toBe('public, max-age=31536000, no-transform')
    expect(answer.headers.get('cache-tag')).toBeNull()
  })

  it('refetches a large file for the device when the copy cannot be stored', async () => {
    const cache = { match: vi.fn(async () => undefined), put: vi.fn(async (_k: string, r: Response) => {
      await r.arrayBuffer()
      throw new Error('full')
    }) }
    const refetch = vi.fn(async () => ok('again'))
    const answer = await storeFilesEdgeFill(snippetRequest(), ok('x', String(FILES_EDGE_TEE_MAX_BYTES + 1)), FILE_ID, false, cache, ctx, refetch)
    expect(refetch).toHaveBeenCalledTimes(1)
    expect(await answer.text()).toBe('again')
  })

  it('a failed small store still serves the device', async () => {
    const cache = { match: vi.fn(async () => undefined), put: vi.fn(async (_k: string, r: Response) => {
      await r.arrayBuffer()
      throw new Error('full')
    }) }
    const answer = await storeFilesEdgeFill(snippetRequest(), ok(), FILE_ID, false, cache, ctx, async () => ok('never'))
    expect(await answer.text()).toBe('bytes')
    await Promise.all(waits)
  })

  it.each([
    ['the serving gate runs', snippetRequest(), ok(), FILE_ID, true],
    ['the snippet did not ask', new Request(READ_URL), ok(), FILE_ID, false],
    ['it is a range read', snippetRequest({ headers: { range: 'bytes=0-1' } }), ok(), FILE_ID, false],
    ['it is a CLI check', snippetRequest({ headers: { 'x-cli-version': '7' } }), ok(), FILE_ID, false],
    ['it is a browser read', snippetRequest({ headers: { origin: 'http://localhost' } }), ok(), FILE_ID, false],
    ['it is a nocache read', snippetRequest({}, `${READ_URL}&nocache=1`), ok(), FILE_ID, false],
    ['the body is too large', snippetRequest(), ok('x', String(FILES_EDGE_MAX_BYTES + 1)), FILE_ID, false],
    ['the size is unknown', snippetRequest(), new Response('bytes', { status: 200 }), FILE_ID, false],
    ['the read failed', snippetRequest(), new Response('no', { status: 500, headers: { 'content-length': '2' } }), FILE_ID, false],
    ['the path is not app scoped', snippetRequest(), ok(), 'legacy/file.zip', false],
  ])('the worker stores nothing when %s', async (_label, request, response, fileId, gate) => {
    const cache = memoryCache()
    expect(await storeFilesEdgeFill(request, response, fileId, gate, cache, ctx, async () => ok())).toBe(response)
    expect(cache.put).not.toHaveBeenCalled()
  })

  it('keeps a missing file for five minutes so retries skip the worker', async () => {
    const cache = memoryCache()
    vi.stubGlobal('caches', { default: cache })
    const notFound = () => new Response('{"error":"not_found"}', { status: 404, headers: { 'content-type': 'application/json' } })
    const worker = vi.fn(async (request: Request) => storeFilesEdgeFill(request, notFound(), FILE_ID, false, cache, ctx, async () => notFound()))
    vi.stubGlobal('fetch', worker)
    expect((await snippet.fetch(new Request(READ_URL))).status).toBe(404)
    await Promise.all(waits)
    expect(cache.store.get(KEY)?.headers.get('cache-control')).toBe('public, max-age=300')
    const again = await snippet.fetch(new Request(READ_URL))
    expect(again.status).toBe(404)
    expect(again.headers.get('x-capgo-files-edge')).toBe('HIT')
    expect(worker).toHaveBeenCalledTimes(1)
  })

  it('worker and snippet use the same key', () => {
    expect(filesEdgeCacheKey(new URL(`${READ_URL}&sg=g&b=2`))).toBe(`${KEY.replace('?key=123', '?b=2&key=123')}`)
  })

  it('purges the files tag for the files scope', () => {
    expect(updatesCacheTagForScope('com.demo.app', 'files')).toBe('capgo-files-v1-com.demo.app')
  })
})
