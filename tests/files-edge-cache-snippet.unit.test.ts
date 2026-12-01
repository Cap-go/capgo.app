import { afterEach, describe, expect, it, vi } from 'vitest'
import snippet from '../cloudflare_workers/files_edge_cache/index.js'
import { FILES_EDGE_MAX_BYTES, FILES_FILL_HEADER, FILES_FILL_TAGS_HEADER, FILES_SNIPPET_HEADER, withFilesEdgeFill } from '../supabase/functions/_backend/files/files_edge_fill.ts'
import { filesEdgeAppCacheTag, updatesCacheTagForScope } from '../supabase/functions/_backend/plugin_runtime/utils/updatesCacheTag.ts'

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

function fillResponse(body = 'bytes', extra: Record<string, string> = {}) {
  return new Response(body, {
    status: 200,
    headers: {
      'content-type': 'application/javascript',
      'content-length': String(new TextEncoder().encode(body).length),
      'cache-control': 'public, max-age=31536000, no-transform',
      'x-checksum-sha256': 'sum',
      [FILES_FILL_HEADER]: '86400',
      [FILES_FILL_TAGS_HEADER]: `capgo-files-v1,${filesEdgeAppCacheTag('com.demo.app')}`,
      ...extra,
    },
  })
}

describe('files_edge_cache snippet', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('stores a worker fill once and answers the next device from the cache', async () => {
    const cache = memoryCache()
    vi.stubGlobal('caches', { default: cache })
    const origin = vi.fn(async (_request: Request) => fillResponse())
    vi.stubGlobal('fetch', origin)

    const first = await snippet.fetch(new Request(READ_URL))
    expect(await first.text()).toBe('bytes')
    expect(origin).toHaveBeenCalledTimes(1)
    expect(origin.mock.calls[0][0].headers.get(FILES_SNIPPET_HEADER)).toBe('1')
    expect(first.headers.get(FILES_FILL_HEADER)).toBeNull()
    expect(first.headers.get('cache-tag')).toBeNull()
    expect(first.headers.get('cache-control')).toBe('public, max-age=31536000, no-transform')

    // The device id never splits the copy; the checksum key does.
    const [key] = [...cache.store.keys()]
    expect(key).toBe(`https://capgo-files-snippet.internal/v1/files/read/attachments/${FILE_ID}?key=123`)
    expect(cache.store.get(key)?.headers.get('cache-tag')).toContain('capgo-files-v1-com.demo.app')

    const second = await snippet.fetch(new Request(READ_URL.replace('dev-1', 'dev-2')))
    expect(origin).toHaveBeenCalledTimes(1)
    expect(second.headers.get('x-capgo-files-edge')).toBe('HIT')
    expect(second.headers.get('x-checksum-sha256')).toBe('sum')
    expect(second.headers.get('cache-control')).toBe('public, max-age=31536000, no-transform')
    expect(second.headers.get('cache-tag')).toBeNull()
    expect(await second.text()).toBe('bytes')
  })

  it('never stores what the worker did not mark, nor large or unsized bodies', async () => {
    for (const response of [
      new Response('plain', { status: 200, headers: { 'content-length': '5' } }),
      fillResponse('x', { 'content-length': String(FILES_EDGE_MAX_BYTES + 1) }),
      new Response('missing', { status: 404, headers: { [FILES_FILL_HEADER]: '86400', [FILES_FILL_TAGS_HEADER]: 't' } }),
    ]) {
      const cache = memoryCache()
      vi.stubGlobal('caches', { default: cache })
      vi.stubGlobal('fetch', vi.fn(async () => response))
      const answer = await snippet.fetch(new Request(READ_URL))
      expect(answer.status).toBe(response.status)
      expect(answer.headers.get(FILES_FILL_HEADER)).toBeNull()
      expect(cache.put).not.toHaveBeenCalled()
    }
  })

  it.each([
    ['a range read', new Request(READ_URL, { headers: { range: 'bytes=0-1' } })],
    ['a CLI check', new Request(READ_URL, { headers: { 'x-cli-version': '7.0.0' } })],
    ['a nocache read', new Request(`${READ_URL}&nocache=1`)],
    ['a HEAD request', new Request(READ_URL, { method: 'HEAD' })],
    ['a browser read with an Origin', new Request(READ_URL, { headers: { origin: 'capacitor://localhost' } })],
    ['an upload path', new Request('https://api.capgo.app/files/upload/attachments/x')],
  ])('passes %s straight to the worker', async (_label, request) => {
    const cache = memoryCache()
    vi.stubGlobal('caches', { default: cache })
    const origin = vi.fn(async (_input: Request) => new Response('origin'))
    vi.stubGlobal('fetch', origin)
    await snippet.fetch(request)
    expect(origin).toHaveBeenCalledWith(request)
    expect(cache.match).not.toHaveBeenCalled()
  })

  it('returns the worker answer when storing fails, without a second origin call', async () => {
    vi.stubGlobal('caches', { default: { match: vi.fn(async () => undefined), put: vi.fn(async (_key: string, response: Response) => {
      await response.arrayBuffer()
      throw new Error('full')
    }) } })
    const origin = vi.fn(async () => fillResponse())
    vi.stubGlobal('fetch', origin)
    const answer = await snippet.fetch(new Request(READ_URL))
    expect(origin).toHaveBeenCalledTimes(1)
    expect(answer.status).toBe(200)
    expect(answer.headers.get(FILES_FILL_HEADER)).toBeNull()
    expect(await answer.text()).toBe('bytes')
  })
})

describe('withFilesEdgeFill', () => {
  const snippetRequest = (init: RequestInit = {}, url = READ_URL) =>
    new Request(url, { ...init, headers: { [FILES_SNIPPET_HEADER]: '1', ...(init.headers as Record<string, string> ?? {}) } })
  const ok = (length = '5') => new Response('bytes', { status: 200, headers: { 'content-length': length } })

  it('marks a plain full read of an app file for the snippet', () => {
    const response = withFilesEdgeFill(snippetRequest(), ok(), FILE_ID, false)
    expect(response.headers.get(FILES_FILL_HEADER)).toBe('86400')
    expect(response.headers.get(FILES_FILL_TAGS_HEADER)).toBe('capgo-files-v1,capgo-files-v1-com.demo.app')
  })

  it.each([
    ['the serving gate runs', snippetRequest(), ok(), FILE_ID, true],
    ['the snippet did not ask', new Request(READ_URL), ok(), FILE_ID, false],
    ['it is a range read', snippetRequest({ headers: { range: 'bytes=0-1' } }), ok(), FILE_ID, false],
    ['it is a CLI check', snippetRequest({ headers: { 'x-cli-version': '7' } }), ok(), FILE_ID, false],
    ['it is a browser read', snippetRequest({ headers: { origin: 'http://localhost' } }), ok(), FILE_ID, false],
    ['the body is too large', snippetRequest(), ok(String(FILES_EDGE_MAX_BYTES + 1)), FILE_ID, false],
    ['the size is unknown', snippetRequest(), new Response('bytes', { status: 200 }), FILE_ID, false],
    ['the read failed', snippetRequest(), new Response('no', { status: 404, headers: { 'content-length': '2' } }), FILE_ID, false],
    ['the path is not app scoped', snippetRequest(), ok(), 'legacy/file.zip', false],
  ])('leaves the response alone when %s', (_label, request, response, fileId, gate) => {
    expect(withFilesEdgeFill(request, response, fileId, gate)).toBe(response)
  })

  it('purges the files tag for the files scope', () => {
    expect(updatesCacheTagForScope('com.demo.app', 'files')).toBe('capgo-files-v1-com.demo.app')
  })
})
