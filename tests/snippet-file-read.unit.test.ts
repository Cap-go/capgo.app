import { readFileSync } from 'node:fs'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import snippet from '../cloudflare_workers/snippet/index.js'
import { OWNED_PLUGIN_EXPRESSION } from '../scripts/snippet/owned-expression'
import { parseSnippetFileKey, snippetFileAppTag, snippetFileKeyFromPath, snippetFileTag } from '../supabase/functions/_backend/files/snippet_file_cache.ts'

const ORG = '11111111-2222-4333-8444-555555555555'
const APP = 'com.example.files'
const DELTA_KEY = `orgs/${ORG}/apps/${APP}/delta/${'a'.repeat(64)}_assets/index-D4x9.js.br`
const PLAIN_KEY = `orgs/${ORG}/apps/${APP}/delta/${'b'.repeat(64)}_index.html`
const CACHE_ORIGIN = 'https://plugin.capgo.app/__internal__/files-v1/'
const BODY = new Uint8Array([0x1B, 0x8B, 0x00, 0xF8, 0x25, 0xFF, 0x00, 0x80, 0x0A, 0x0D])

/** Headers the files worker sends for a whole-file read (objectHeaders + content-length + disposition). */
function workerFileHeaders(key: string, contentType = 'application/javascript', length = BODY.byteLength) {
  return {
    'content-type': contentType,
    'cache-control': 'public, max-age=31536000, immutable, no-transform',
    'etag': '"5d41402abc4b2a76b9719d911017c592"',
    'X-Checksum-Sha256': 'LCa0a2j/xo/5m0U8HTBBNBNCLXBkg7+g+YpeiGJm564=',
    'content-length': String(length),
    'Content-Disposition': `attachment; filename="${key}"`,
  }
}

type Worker = (request: Request) => Response | Promise<Response>

function buildCache() {
  const store = new Map<string, Response>()
  const keyOf = (key: RequestInfo | URL) => key instanceof Request ? key.url : String(key)
  return {
    store,
    failPut: false,
    match: vi.fn(async (key: RequestInfo | URL) => store.get(keyOf(key))?.clone()),
    put: vi.fn(async (key: RequestInfo | URL, response: Response) => {
      const body = await response.arrayBuffer()
      if (cache.failPut)
        throw new Error('put failed')
      store.set(keyOf(key), new Response(body, { status: response.status, headers: response.headers }))
    }),
    delete: vi.fn(async (key: RequestInfo | URL) => store.delete(keyOf(key))),
  }
}

let cache: ReturnType<typeof buildCache>
let worker: ReturnType<typeof vi.fn>

function installWorker(answer: Worker) {
  worker = vi.fn(async (input: Request | string) => answer(input instanceof Request ? input : new Request(input)))
  vi.stubGlobal('fetch', worker)
}

/** The files worker as today: GET whole file, HEAD metadata, Range 206, 404 for unknown keys. */
function filesWorker(objects: Record<string, { body: Uint8Array, type?: string }>): Worker {
  return (request) => {
    const url = new URL(request.url)
    const key = snippetFileKeyFromPath(url.pathname)?.key ?? url.pathname.replace(/^\/(?:private\/)?files\/read\/attachments\//, '')
    const object = objects[key]
    if (!object) {
      return request.method === 'HEAD'
        ? new Response(null, { status: 404 })
        : Response.json({ error: 'not_found', message: 'Not found' }, { status: 404 })
    }
    const headers = workerFileHeaders(key, object.type, object.body.byteLength)
    const range = request.headers.get('range')
    if (range && request.method === 'GET') {
      const [, start, end] = /bytes=(\d+)-(\d+)/.exec(range)!
      const { 'Content-Disposition': _, ...partial } = headers
      return new Response(object.body.slice(Number(start), Number(end) + 1), {
        status: 206,
        headers: { ...partial, 'content-length': String(Number(end) - Number(start) + 1), 'content-range': `bytes ${start}-${end}/${object.body.byteLength}` },
      })
    }
    return new Response(request.method === 'HEAD' ? null : object.body.slice(), { status: 200, headers })
  }
}

function read(path: string, init: RequestInit = {}, host = 'plugin.eu.capgo.app') {
  const request = new Request(`https://${host}${path}`, init)
  Object.defineProperty(request, 'cf', { value: { colo: 'CDG', asn: 3215 } })
  return request
}

function headerEntries(response: Response) {
  return [...response.headers.entries()].sort(([a], [b]) => a.localeCompare(b))
}

async function workerReference(request: Request) {
  return filesWorker({ [DELTA_KEY]: { body: BODY }, [PLAIN_KEY]: { body: BODY, type: 'text/html' } })(request)
}

function subrequests() {
  return cache.match.mock.calls.length + cache.put.mock.calls.length + cache.delete.mock.calls.length + worker.mock.calls.length
}

const deltaPath = `/files/read/attachments/${DELTA_KEY}`

describe('snippet delta file reads', () => {
  beforeEach(() => {
    vi.spyOn(console, 'log').mockImplementation(() => {})
    cache = buildCache()
    vi.stubGlobal('caches', { default: cache })
    installWorker(filesWorker({ [DELTA_KEY]: { body: BODY }, [PLAIN_KEY]: { body: BODY, type: 'text/html' } }))
  })

  afterEach(() => {
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  it('fills from the worker once, then answers byte and header identical without the worker', async () => {
    const reference = await workerReference(read(`${deltaPath}?key=12&device_id=dev-1`))
    const referenceBytes = new Uint8Array(await reference.clone().arrayBuffer())

    const fill = await snippet.fetch(read(`${deltaPath}?key=12&device_id=dev-1`))
    expect(fill.status).toBe(200)
    expect(headerEntries(fill)).toEqual(headerEntries(reference))
    expect(new Uint8Array(await fill.arrayBuffer())).toEqual(referenceBytes)
    expect(worker).toHaveBeenCalledOnce()

    // Another device, another query string, the /private alias: same entry.
    for (const path of [`${deltaPath}?key=12&device_id=dev-2`, `/private${deltaPath}`, deltaPath]) {
      const hit = await snippet.fetch(read(path))
      expect(hit.status).toBe(200)
      expect(headerEntries(hit)).toEqual(headerEntries(reference))
      expect(new Uint8Array(await hit.arrayBuffer())).toEqual(referenceBytes)
    }
    expect(worker).toHaveBeenCalledOnce()
    expect([...cache.store.keys()]).toEqual([`${CACHE_ORIGIN}${DELTA_KEY}`])
  })

  it('keeps a .br delta untransformed: its stored content type, no content-encoding, no-transform', async () => {
    await snippet.fetch(read(deltaPath))
    const hit = await snippet.fetch(read(deltaPath, { headers: { 'Accept-Encoding': 'gzip, br' } }))
    expect(hit.headers.get('content-type')).toBe('application/javascript')
    expect(hit.headers.has('content-encoding')).toBe(false)
    expect(hit.headers.get('cache-control')).toContain('no-transform')
    expect(new Uint8Array(await hit.arrayBuffer())).toEqual(BODY)
  })

  it('stores the entry with its purge tags and without Cloudflare per-answer headers', async () => {
    installWorker(() => new Response(BODY, { headers: { ...workerFileHeaders(DELTA_KEY), 'cf-ray': 'abc-CDG', 'date': 'Mon, 30 Nov 2026 00:00:00 GMT', 'cf-cache-status': 'HIT' } }))
    await snippet.fetch(read(deltaPath))
    const stored = cache.store.get(`${CACHE_ORIGIN}${DELTA_KEY}`)!
    expect(stored.headers.get('cache-tag')).toBe(`${snippetFileTag(DELTA_KEY)},${snippetFileAppTag(ORG, APP)}`)
    expect(stored.headers.has('cf-ray')).toBe(false)
    expect(stored.headers.has('date')).toBe(false)
    expect(Number(stored.headers.get('x-capgo-file-stored-at'))).toBeGreaterThan(0)
    const hit = await snippet.fetch(read(deltaPath))
    expect(hit.headers.has('x-capgo-file-stored-at')).toBe(false)
    expect(hit.headers.has('cache-tag')).toBe(false)
  })

  it('answers HEAD from a stored entry with the worker\'s HEAD headers and no body', async () => {
    const reference = await workerReference(read(deltaPath, { method: 'HEAD' }))
    // A HEAD miss is the worker's.
    const miss = await snippet.fetch(read(deltaPath, { method: 'HEAD' }))
    expect(worker).toHaveBeenCalledOnce()
    expect((worker.mock.calls[0][0] as Request).method).toBe('HEAD')
    expect(headerEntries(miss)).toEqual(headerEntries(reference))
    expect(cache.put).not.toHaveBeenCalled()

    await snippet.fetch(read(deltaPath))
    const hit = await snippet.fetch(read(deltaPath, { method: 'HEAD' }))
    expect(hit.status).toBe(200)
    expect(headerEntries(hit)).toEqual(headerEntries(reference))
    expect(hit.body).toBeNull()
    expect(worker).toHaveBeenCalledTimes(2)
  })

  it('leaves Range (206) reads to the worker, even with a stored entry', async () => {
    await snippet.fetch(read(deltaPath))
    const lookups = cache.match.mock.calls.length
    const request = read(deltaPath, { headers: { Range: 'bytes=2-5' } })
    const reference = await workerReference(read(deltaPath, { headers: { Range: 'bytes=2-5' } }))
    const response = await snippet.fetch(request)
    expect(response.status).toBe(206)
    expect(headerEntries(response)).toEqual(headerEntries(reference))
    expect(new Uint8Array(await response.arrayBuffer())).toEqual(BODY.slice(2, 6))
    expect(worker).toHaveBeenLastCalledWith(request)
    expect(cache.match).toHaveBeenCalledTimes(lookups)
  })

  it('returns the worker 404 unchanged and stores nothing', async () => {
    const path = `/files/read/attachments/orgs/${ORG}/apps/${APP}/delta/${'c'.repeat(64)}_gone.js`
    const reference = await workerReference(read(path))
    for (let i = 0; i < 2; i++) {
      const response = await snippet.fetch(read(path))
      expect(response.status).toBe(404)
      expect(headerEntries(response)).toEqual(headerEntries(reference))
      expect(await response.json()).toEqual({ error: 'not_found', message: 'Not found' })
    }
    expect(worker).toHaveBeenCalledTimes(2)
    expect(cache.store.size).toBe(0)
  })

  it.each([
    ['a serving grant', `${deltaPath}?sg=grant`, {}],
    ['a manifest size receipt (nocache)', `${deltaPath}?nocache=1`, {}],
    ['a CLI existence check', deltaPath, { headers: { 'x-cli-version': '7.0.0' } }],
    ['a browser read (Origin: CORS comes from the worker)', deltaPath, { headers: { Origin: 'https://console.capgo.app' } }],
    ['a conditional request', deltaPath, { headers: { 'If-None-Match': '"x"' } }],
    ['a POST', deltaPath, { method: 'POST', body: 'x' }],
    ['a bundle zip', `/files/read/attachments/orgs/${ORG}/apps/${APP}/delta/1.0.0.zip`, {}],
    ['a dotfile candidate key', `/files/read/attachments/orgs/${ORG}/apps/${APP}/delta/${'d'.repeat(64)}_.env`, {}],
    ['a percent-encoded key', `/files/read/attachments/orgs/${ORG}/apps/${APP}/delta/${'d'.repeat(64)}_a%20b.js`, {}],
    ['a non-delta key', `/files/read/attachments/orgs/${ORG}/apps/${APP}/1.0.0.zip`, {}],
    ['a legacy unscoped key', '/files/read/attachments/apps/user/app/file.js', {}],
  ])('sends %s straight to the worker, untouched', async (_name, path, init) => {
    const request = read(path, init as RequestInit)
    await snippet.fetch(request)
    expect(worker).toHaveBeenCalledOnce()
    expect(worker.mock.calls[0][0]).toBe(request)
    expect(cache.match).not.toHaveBeenCalled()
    expect(cache.put).not.toHaveBeenCalled()
  })

  it('streams big or unsized worker answers without storing them', async () => {
    const big = workerFileHeaders(DELTA_KEY, 'application/javascript', 2 * 1024 * 1024)
    installWorker(() => new Response(BODY, { headers: big }))
    const response = await snippet.fetch(read(deltaPath))
    expect(response.headers.get('content-length')).toBe(String(2 * 1024 * 1024))
    const { 'content-length': _, ...unsized } = workerFileHeaders(DELTA_KEY)
    installWorker(() => new Response(BODY, { headers: unsized }))
    await snippet.fetch(read(deltaPath))
    expect(cache.put).not.toHaveBeenCalled()
  })

  it.each([
    ['private', 'private, no-store, no-transform'],
    ['no-cache', 'no-cache, no-transform'],
    ['without a max-age', 'no-transform'],
  ])('does not store a %s answer', async (_name, cacheControl) => {
    installWorker(() => new Response(BODY, { headers: { ...workerFileHeaders(DELTA_KEY), 'cache-control': cacheControl } }))
    const response = await snippet.fetch(read(deltaPath))
    expect(response.headers.get('cache-control')).toBe(cacheControl)
    expect(cache.put).not.toHaveBeenCalled()
  })

  it('asks the worker again when the store fails, within 5 subrequests', async () => {
    cache.failPut = true
    const response = await snippet.fetch(read(deltaPath))
    expect(response.status).toBe(200)
    expect(new Uint8Array(await response.arrayBuffer())).toEqual(BODY)
    expect(worker).toHaveBeenCalledTimes(2)
    expect(subrequests()).toBeLessThanOrEqual(5)
  })

  it('falls back to the worker when the cache lookup throws', async () => {
    cache.match.mockRejectedValueOnce(new Error('cache down'))
    const response = await snippet.fetch(read(deltaPath))
    expect(response.status).toBe(200)
    expect(subrequests()).toBeLessThanOrEqual(5)
  })

  it('refills an entry older than the 7-day backstop', async () => {
    await snippet.fetch(read(deltaPath))
    const key = `${CACHE_ORIGIN}${DELTA_KEY}`
    const old = cache.store.get(key)!
    const headers = new Headers(old.headers)
    headers.set('x-capgo-file-stored-at', String(Date.now() - 8 * 86400 * 1000))
    cache.store.set(key, new Response(await old.arrayBuffer(), { headers }))
    await snippet.fetch(read(deltaPath))
    expect(worker).toHaveBeenCalledTimes(2)
  })

  it('marks the path only when asked for the debug header', async () => {
    const fill = await snippet.fetch(read(deltaPath, { headers: { 'X-Capgo-Files-Snippet': '1' } }))
    expect(fill.headers.get('x-capgo-files-snippet')).toBe('fill')
    const hit = await snippet.fetch(read(deltaPath, { headers: { 'X-Capgo-Files-Snippet': '1' } }))
    expect(hit.headers.get('x-capgo-files-snippet')).toBe('hit')
    expect((await snippet.fetch(read(deltaPath))).headers.has('x-capgo-files-snippet')).toBe(false)
  })

  it('only handles the files worker hosts: plugin.capgo.app keeps its regional routing', async () => {
    const response = await snippet.fetch(read(deltaPath, {}, 'plugin.capgo.app'))
    expect(response.status).toBe(200)
    // Routed to a regional worker host, as before; no file cache use.
    const target = worker.mock.calls[0][0] as Request | string
    expect(target instanceof Request ? target.url : target).toMatch(/^https:\/\/plugin\.[a-z]{2}\.capgo\.app\/files\/read\//)
    expect(cache.put).not.toHaveBeenCalled()
  })
})

describe('snippet delta file keys', () => {
  it('accepts plain delta keys and rejects everything the worker resolves itself', () => {
    expect(parseSnippetFileKey(DELTA_KEY)).toEqual({ key: DELTA_KEY, ownerOrg: ORG, appId: APP })
    for (const key of [
      `orgs/${ORG}/apps/${APP}/delta/x.zip`,
      `orgs/${ORG}/apps/${APP}/delta/a/../b.js`,
      `orgs/${ORG}/apps/${APP}/delta/.hidden`,
      `orgs/${ORG}/apps/${APP}/delta/a//b.js`,
      `orgs/${ORG}/apps/${APP}/delta/%2Eenv`,
      `orgs/${ORG}/apps/${APP}/delta/${'e'.repeat(64)}_.env`,
      `orgs/${ORG}/apps/${APP}/delta/a b.js`,
      `orgs/${ORG}/apps/${APP}/delta/`,
      `orgs/not-a-uuid/apps/${APP}/delta/a.js`,
      `orgs/${ORG}/apps/${APP}/1.0.0/a.js`,
      `orgs/${ORG}/apps/${APP}/delta/${'x'.repeat(1100)}`,
    ])
      expect(parseSnippetFileKey(key)).toBeNull()
  })

  it('derives stable tags the backend recomputes from the R2 key', () => {
    expect(snippetFileTag(DELTA_KEY)).toMatch(/^capgo-file-[0-9a-f]{16}$/)
    expect(snippetFileTag(DELTA_KEY)).toBe(snippetFileTag(`${DELTA_KEY}`))
    expect(snippetFileTag(DELTA_KEY)).not.toBe(snippetFileTag(PLAIN_KEY))
    expect(snippetFileAppTag(ORG, 'Com.Example+App')).toBe(`capgo-files-${ORG}-com.example_app`)
  })

  it('routes exactly the snippet hosts through the owned expression and keeps a one-line kill switch', () => {
    const source = readFileSync('cloudflare_workers/snippet/index.js', 'utf8')
    const hosts = JSON.parse(`[${/const FILES_READ_HOSTS = new Set\(\[([^\]]+)\]\)/.exec(source)![1].replaceAll('\'', '"')}]`) as string[]
    const ruleHosts = [.../http\.host in \{([^}]+)\}/.exec(OWNED_PLUGIN_EXPRESSION)![1].matchAll(/"([^"]+)"/g)].map(match => match[1])
    expect(ruleHosts.sort()).toEqual([...hosts].sort())
    expect(hosts).not.toContain('files.capgo.app')
    expect(hosts.every(host => !host.includes('preprod') && !host.includes('.dev.'))).toBe(true)
    expect(source).toMatch(/^const FILE_READS_ENABLED = true$/m)
  })
})
