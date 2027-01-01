import type { AddressInfo } from 'node:net'
import { createServer } from 'node:http'
import { Hono } from 'hono'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { COPY_ABORT_GRACE_MS, parseDeleteObjectsResult, s3 } from '../backend/functions/_backend/utils/s3.ts'
import { sha256Hex, signV4 } from '../backend/functions/_backend/utils/s3_sign.ts'

const fetchMock = vi.fn<(input: RequestInfo | URL, init?: RequestInit) => Promise<Response>>()

async function runInContext<T>(fn: (c: any) => Promise<T>, endpoint = 'https://account.r2.cloudflarestorage.com'): Promise<T> {
  let result: T | undefined
  let failure: unknown
  const app = new Hono<{ Bindings: Record<string, string> }>()
  app.post('/', async (c) => {
    try {
      result = await fn(c)
    }
    catch (error) {
      failure = error
    }
    return c.text('ok')
  })
  await app.request('http://127.0.0.1/', { method: 'POST' }, {
    S3_ENDPOINT: endpoint,
    S3_BUCKET: 'capgo',
    S3_REGION: 'auto',
    S3_ACCESS_KEY_ID: 'id',
    S3_SECRET_ACCESS_KEY: 'secret',
  })
  if (failure)
    throw failure
  return result as T
}

const result = (body: string) => `<?xml version="1.0" encoding="UTF-8"?><DeleteResult xmlns="http://s3.amazonaws.com/doc/2006-03-01/">${body}</DeleteResult>`
const keys = ['orgs/o/apps/a/delta/a.js', 'orgs/o/apps/a/delta/b&c.js', 'orgs/o/apps/a/delta/d.js']

describe('signV4', () => {
  it('matches the AWS S3 header-signing example (GET object)', async () => {
    const headers = new Headers({ range: 'bytes=0-9' })
    await signV4({
      method: 'GET',
      url: new URL('https://examplebucket.s3.amazonaws.com/test.txt'),
      headers,
      payloadHash: await sha256Hex(''),
      accessKey: 'AKIAIOSFODNN7EXAMPLE',
      secretKey: 'wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY',
      region: 'us-east-1',
      date: new Date('2013-05-24T00:00:00Z'),
    })
    expect(headers.get('authorization')).toBe('AWS4-HMAC-SHA256 Credential=AKIAIOSFODNN7EXAMPLE/20130524/us-east-1/s3/aws4_request, SignedHeaders=host;range;x-amz-content-sha256;x-amz-date, Signature=f0e8bdb87c964420e857bd35b5d6ed310bd44f0170aba48dd91039c6036bdb41')
  })

  it('signs a DeleteObjects request exactly like s3-lite-client', async () => {
    // Not exported by the package: loaded by path for the comparison only.
    const liteSigningPath = '../node_modules/@bradenmacdonald/s3-lite-client/signing.js'
    const lite = await import(/* @vite-ignore */ liteSigningPath) as { signV4: (request: { headers: Headers, method: string, path: string, accessKey: string, secretKey: string, region: string, date: Date }) => Promise<string> }
    const date = new Date('2026-12-01T10:20:30Z')
    const payloadHash = await sha256Hex('<Delete/>')
    const extra = { 'content-type': 'application/xml', 'x-amz-checksum-sha256': 'abc=', 'x-amz-sdk-checksum-algorithm': 'SHA256' }
    const ours = new Headers(extra)
    await signV4({ method: 'POST', url: new URL('https://account.r2.cloudflarestorage.com/capgo?delete'), headers: ours, payloadHash, accessKey: 'id', secretKey: 'secret', region: 'auto', date })
    const theirs = new Headers({ ...extra, 'host': 'account.r2.cloudflarestorage.com', 'x-amz-date': '20261201T102030Z', 'x-amz-content-sha256': payloadHash })
    const expected = await lite.signV4({ headers: theirs, method: 'POST', path: '/capgo?delete=', accessKey: 'id', secretKey: 'secret', region: 'auto', date })
    expect(ours.get('authorization')).toBe(expected)
  })
})

describe('parseDeleteObjectsResult', () => {
  it('reads error keys, counts NoSuchKey as deleted and refuses unreadable bodies', () => {
    expect(parseDeleteObjectsResult('<DeleteResult xmlns="x"/>')).toEqual([])
    expect(parseDeleteObjectsResult(result('<Error><Key>a&amp;b</Key><Code>AccessDenied</Code></Error><Error><Key>c</Key><Code>NoSuchKey</Code></Error>'))).toEqual(['a&b'])
    expect(parseDeleteObjectsResult('')).toBeNull()
    expect(parseDeleteObjectsResult('<DeleteResult><Error><Key>a</Key>')).toBeNull()
    expect(parseDeleteObjectsResult(result('<Error><Code>InternalError</Code></Error>'))).toBeNull()
  })
})

describe('deleteObjectKeysBounded', () => {
  beforeEach(() => {
    fetchMock.mockReset()
    vi.stubGlobal('fetch', fetchMock)
    // Bindings are the env only on the Workers runtime (hono's env()).
    vi.stubGlobal('navigator', { userAgent: 'Cloudflare-Workers' })
  })
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('sends one signed DeleteObjects request with a body checksum', async () => {
    fetchMock.mockResolvedValue(new Response(result(''), { status: 200 }))

    const outcome = await runInContext(c => s3.deleteObjectKeysBounded(c, keys, { startBy: Date.now() + 1_000, timeoutMs: 800 }))

    expect(outcome).toEqual({ failed: [] })
    expect(fetchMock).toHaveBeenCalledOnce()
    const [url, init] = fetchMock.mock.calls[0]
    expect(String(url)).toBe('https://account.r2.cloudflarestorage.com/capgo?delete')
    expect(init?.method).toBe('POST')
    expect(init?.signal).toBeInstanceOf(AbortSignal)
    const headers = new Headers(init?.headers)
    const body = new TextDecoder().decode(init?.body as Uint8Array)
    expect([...body.matchAll(/<Key>(.*?)<\/Key>/g)].map(match => match[1])).toEqual(['orgs/o/apps/a/delta/a.js', 'orgs/o/apps/a/delta/b&amp;c.js', 'orgs/o/apps/a/delta/d.js'])
    const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(body)))
    expect(headers.get('x-amz-checksum-sha256')).toBe(btoa(String.fromCodePoint(...digest)))
    expect(headers.get('x-amz-content-sha256')).toBe(await sha256Hex(body))
    expect(headers.get('authorization')).toMatch(/^AWS4-HMAC-SHA256 Credential=id\/\d{8}\/auto\/s3\/aws4_request, SignedHeaders=host;x-amz-checksum-sha256;x-amz-content-sha256;x-amz-date;x-amz-sdk-checksum-algorithm, Signature=[0-9a-f]{64}$/)
  })

  it('reports the keys of the error entries only', async () => {
    fetchMock.mockResolvedValue(new Response(result('<Error><Key>orgs/o/apps/a/delta/b&amp;c.js</Key><Code>InternalError</Code></Error><Error><Key>orgs/o/apps/a/delta/d.js</Key><Code>NoSuchKey</Code></Error>'), { status: 200 }))

    const outcome = await runInContext(c => s3.deleteObjectKeysBounded(c, keys, { startBy: Date.now() + 1_000, timeoutMs: 800 }))

    expect(outcome).toEqual({ failed: ['orgs/o/apps/a/delta/b&c.js'] })
  })

  it('returns an unknown outcome without falling back to single deletes', async () => {
    fetchMock.mockResolvedValue(new Response('<Error><Code>NotImplemented</Code></Error>', { status: 501 }))
    expect(await runInContext(c => s3.deleteObjectKeysBounded(c, keys, { startBy: Date.now() + 1_000, timeoutMs: 800 }))).toBeNull()
    expect(fetchMock).toHaveBeenCalledOnce()

    fetchMock.mockClear()
    fetchMock.mockResolvedValue(new Response('<html>proxy error</html>', { status: 200 }))
    expect(await runInContext(c => s3.deleteObjectKeysBounded(c, keys, { startBy: Date.now() + 1_000, timeoutMs: 800 }))).toBeNull()

    fetchMock.mockClear()
    fetchMock.mockRejectedValue(new Error('network'))
    expect(await runInContext(c => s3.deleteObjectKeysBounded(c, keys, { startBy: Date.now() + 1_000, timeoutMs: 800 }))).toBeNull()
    expect(fetchMock).toHaveBeenCalledOnce()
  })

  it('does not start after the start window', async () => {
    expect(await runInContext(c => s3.deleteObjectKeysBounded(c, keys, { startBy: Date.now() - 1, timeoutMs: 800 }))).toBeNull()
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('aborts the request after the timeout and confirms nothing', async () => {
    let signal: AbortSignal | undefined
    // Headers arrive, then the body stalls, as a stuck R2 request would.
    fetchMock.mockImplementation(async (_url, init) => {
      signal = init?.signal ?? undefined
      return new Response(new ReadableStream({ start() {} }), { status: 200 })
    })

    const startedAt = Date.now()
    const outcome = await runInContext(c => s3.deleteObjectKeysBounded(c, keys, { startBy: Date.now() + 1_000, timeoutMs: 50 }))

    expect(outcome).toBeNull()
    expect(signal?.aborted).toBe(true)
    expect(Date.now() - startedAt).toBeLessThan(1_000)
  })

})

describe('copyObjectToTrash', () => {
  const backupId = crypto.randomUUID()
  const key = 'orgs/o/apps/a/delta/é b+c%2F(1)\'.js'
  const copied = '<?xml version="1.0" encoding="UTF-8"?><CopyObjectResult xmlns="http://s3.amazonaws.com/doc/2006-03-01/"><ETag>"x"</ETag><LastModified>2026-12-01T10:20:30.000Z</LastModified></CopyObjectResult>'

  beforeEach(() => {
    fetchMock.mockReset()
    vi.stubGlobal('fetch', fetchMock)
    vi.stubGlobal('navigator', { userAgent: 'Cloudflare-Workers' })
  })
  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  it('repairs from B when the provider completes cancelled A after confirming B', async () => {
    const source = 'orgs/o/apps/a/delta/shared.js'
    const bucket = new Map([[source, 'bytes A']])
    const first = crypto.randomUUID()
    let finishA!: () => void
    vi.unstubAllGlobals()
    vi.stubGlobal('navigator', { userAgent: 'Cloudflare-Workers' })
    const server = createServer((request, response) => {
      const target = decodeURIComponent(new URL(request.url!, 'http://localhost').pathname.slice('/capgo/'.length))
      if (request.method === 'HEAD') {
        response.writeHead(bucket.has(target) ? 200 : 404).end()
        return
      }
      const from = decodeURIComponent(String(request.headers['x-amz-copy-source']).slice('capgo/'.length))
      const bytes = bucket.get(from)
      if (!bytes) {
        response.writeHead(404).end()
        return
      }
      if (bytes === 'bytes A') {
        // The server retains its snapshot after the client disconnects.
        finishA = () => bucket.set(target, bytes)
        return
      }
      bucket.set(target, bytes)
      response.end(copied)
    })
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
    try {
      const endpoint = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
      expect(await runInContext(c => s3.copyObjectToTrash(c, source, 200, first), endpoint)).toBe('timeout')
      bucket.set(source, 'bytes B')
      expect(await runInContext(c => s3.copyObjectToTrash(c, source, 800, backupId), endpoint)).toBe('copied')
      finishA()
      expect(bucket.get(`deleted-after-7-days/delta-gc/${first}/${source}`)).toBe('bytes A')
      bucket.delete(source)
      expect(await runInContext(c => s3.restoreFromTrashIfMissing(c, source, backupId), endpoint)).toBe('restored')
      expect(bucket.get(source)).toBe('bytes B')
    }
    finally {
      server.closeAllConnections()
      server.close()
    }
  })

  it('only uses the legacy trash key for legacy intents', async () => {
    fetchMock.mockImplementation(async (_, init) => init?.method === 'HEAD' ? new Response(null, { status: 404 }) : new Response(copied))
    expect(await runInContext(c => s3.restoreFromTrashIfMissing(c, key, null))).toBe('restored')
    expect(decodeURIComponent(new Headers(fetchMock.mock.calls[1][1]?.headers).get('x-amz-copy-source')!)).toBe(`capgo/deleted-after-7-days/${key}`)
  })

  it('sends the same request as the client\'s copyObject, and can cancel it', async () => {
    fetchMock.mockImplementation(async () => new Response(copied, { status: 200 }))
    expect(await runInContext(c => s3.copyObjectToTrash(c, key, 800, backupId))).toBe('copied')

    expect(fetchMock).toHaveBeenCalledOnce()
    const [url, init] = fetchMock.mock.calls[0]
    expect(init?.signal).toBeInstanceOf(AbortSignal)
    const headers = new Headers(init?.headers)
    expect(headers.get('authorization')).toMatch(/^AWS4-HMAC-SHA256 Credential=id\/\d{8}\/auto\/s3\/aws4_request, SignedHeaders=host;x-amz-content-sha256;x-amz-copy-source;x-amz-date, Signature=[0-9a-f]{64}$/)
    expect(headers.get('x-amz-content-sha256')).toBe(await sha256Hex(''))

    const { S3Client } = await import('@bradenmacdonald/s3-lite-client')
    const client = new S3Client({ endPoint: 'https://account.r2.cloudflarestorage.com', bucket: 'capgo', region: 'auto', accessKey: 'id', secretKey: 'secret' })
    await client.copyObject({ sourceKey: key }, `deleted-after-7-days/delta-gc/${backupId}/${key}`)
    const [clientUrl, clientInit] = fetchMock.mock.calls[1]
    expect(init?.method).toBe(clientInit?.method)
    expect(String(url)).toBe(new URL(String(clientUrl)).href)
    expect(headers.get('x-amz-copy-source')).toBe(new Headers(clientInit?.headers).get('x-amz-copy-source'))
  })

  const bare = '<CopyObjectResult><LastModified>2026-12-01T10:20:30Z</LastModified><ETag>&quot;abc-2&quot;</ETag></CopyObjectResult>'

  it.each([
    bare,
    bare.replaceAll('&quot;', '&#34;'),
    bare.replaceAll('&quot;', ''),
    `  \n${copied}\r\n`,
    bare.replace('</CopyObjectResult>', '<ChecksumCRC64NVME>abc=</ChecksumCRC64NVME></CopyObjectResult>'),
  ])('accepts a complete S3-compatible response %s', async (body) => {
    fetchMock.mockResolvedValueOnce(new Response(body))
    expect(await runInContext(c => s3.copyObjectToTrash(c, key, 800, backupId))).toBe('copied')
  })

  it.each([
    `<Error>${bare}</Error>`,
    `${bare}<Error/>`,
    `${bare}${bare}`,
    `<!--${bare}-->`,
    bare.replace('</LastModified>', ''),
    bare.replace(/<ETag>.*<\/ETag>/, ''),
    bare.replace('&quot;abc-2&quot;', '""'),
    bare.replace('</ETag>', '</Other>'),
    bare.replace('<ETag>', '<Error/><ETag>'),
    bare.replace('<ETag>', '<ETag>x</ETag><ETag>'),
    bare.replace('2026-12-01T10:20:30Z', ''),
    bare.replace('2026-12-01T10:20:30Z', 'invalid'),
    bare.replace('&quot;abc-2&quot;', ' '),
    bare.replace('&quot;abc-2&quot;', '&unknown;'),
    bare.replace('<CopyObjectResult>', '<CopyObjectResult broken>'),
  ])('withholds delete permission for malformed or ambiguous 200 responses %s', async (body) => {
    fetchMock.mockResolvedValueOnce(new Response(body))
    expect(await runInContext(c => s3.copyObjectToTrash(c, key, 800, backupId))).toBe('failed')
  })

  it('takes only a complete copy result as a copy', async () => {
    const answers: Array<[string, number]> = [
      ['<Error><Code>InternalError</Code></Error>', 200],
      [`${copied}`.slice(0, -5), 200],
      ['<CopyObjectResult></CopyObjectResult>', 200],
      ['', 200],
      ['<html>proxy</html>', 200],
      [copied, 500],
      ['<Error><Code>NoSuchKey</Code></Error>', 404],
      ['<Error><Code>AccessDenied</Code></Error>', 403],
    ]
    for (const [body, status] of answers) {
      fetchMock.mockResolvedValueOnce(new Response(body, { status }))
      expect(await runInContext(c => s3.copyObjectToTrash(c, key, 800, backupId)), `${status} ${body}`).toBe('failed')
    }
    fetchMock.mockRejectedValueOnce(new Error('network'))
    expect(await runInContext(c => s3.copyObjectToTrash(c, key, 800, backupId))).toBe('failed')
  })

  it('refuses a key that a URL would turn into another one', async () => {
    for (const name of ['../b.js', 'x/../b.js', './b.js', 'x/..', '\uD800.js'])
      expect(await runInContext(c => s3.copyObjectToTrash(c, `orgs/o/apps/a/delta/${name}`, 800, backupId)), name).toBe('failed')
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('closes the connection of a copy that takes too long, before or during its answer', async () => {
    vi.unstubAllGlobals()
    vi.stubGlobal('navigator', { userAgent: 'Cloudflare-Workers' })
    let closed = 0
    const server = createServer((request, response) => {
      request.socket.once('close', () => closed++)
      if (request.url?.endsWith('body.js')) {
        response.writeHead(200)
        response.write('<CopyObjectResult>')
      }
    })
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
    try {
      const endpoint = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
      for (const name of ['headers.js', 'body.js'])
        expect(await runInContext(c => s3.copyObjectToTrash(c, `orgs/o/apps/a/delta/${name}`, 100, backupId), endpoint)).toBe('timeout')
      await vi.waitFor(() => expect(closed).toBe(2))
    }
    finally {
      server.closeAllConnections()
      server.close()
    }
  })

  it('reports a cancelled request that does not end, and leaves no timer behind', async () => {
    vi.useFakeTimers()
    fetchMock.mockReturnValue(new Promise(() => {}))
    let outcome: string | undefined
    const pending = runInContext(c => s3.copyObjectToTrash(c, key, 800, backupId)).then((value) => {
      outcome = value
    })
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledOnce())
    await vi.advanceTimersByTimeAsync(800)
    expect(fetchMock.mock.calls[0][1]?.signal?.aborted).toBe(true)
    expect(outcome).toBeUndefined()
    await vi.advanceTimersByTimeAsync(COPY_ABORT_GRACE_MS)
    await pending
    expect(outcome).toBe('stuck')
    expect(vi.getTimerCount()).toBe(0)

    fetchMock.mockResolvedValue(new Response(copied, { status: 200 }))
    expect(await runInContext(c => s3.copyObjectToTrash(c, key, 800, backupId))).toBe('copied')
    expect(vi.getTimerCount()).toBe(0)
  })
})
