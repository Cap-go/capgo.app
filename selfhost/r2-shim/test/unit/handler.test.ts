import type { Env } from '../../src/config'
import { describe, expect, it } from 'vitest'
import worker, { handle } from '../../src/index'
import { PART } from '../../src/objects'

const env: Env = {
  S3_ENDPOINT: 'http://s3.internal:9000',
  S3_ACCESS_KEY_ID: 'test-key',
  S3_SECRET_ACCESS_KEY: 'test-secret',
  S3_BUCKETS: 'capgo,other-bucket',
}

interface Seen {
  method: string
  url: URL
  headers: Headers
  body: Uint8Array
  init?: RequestInit
}

type Answer = (seen: Seen) => Response | Promise<Response>

/** A fake S3 that answers in order (the last answer repeats) and records what it was sent. */
function fakeS3(...answers: (Answer | Error)[]) {
  const seen: Seen[] = []
  const fetcher = async (request: Request, init?: RequestInit): Promise<Response> => {
    const s: Seen = { method: request.method, url: new URL(request.url), headers: request.headers, body: new Uint8Array(await request.arrayBuffer()), init }
    seen.push(s)
    const answer = answers[Math.min(seen.length - 1, answers.length - 1)]
    if (answer instanceof Error)
      throw answer
    return answer(s)
  }
  return { seen, fetcher }
}

// r2.js encodes `<bucket>/<key>` once more as a whole.
const blob = (path: string, query = ''): string => `http://blobs/${encodeURIComponent(path)}${query ? `?${query}` : ''}`

async function call(request: Request, fetcher: (r: Request, init?: RequestInit) => Promise<Response>): Promise<Response> {
  try {
    return await handle(request, env, fetcher)
  }
  catch (error) {
    // As the default export answers.
    if (error instanceof Error && 'status' in error)
      return Response.json({ code: (error as { code: string }).code }, { status: (error as { status: number }).status })
    throw error
  }
}

describe('path safety through the handler', () => {
  it.each([
    'capgo/../other-bucket/secret',
    'capgo/a/../../other-bucket/x',
    'capgo/./x',
    'capgo/',
    'unknown/x',
    '../capgo/x',
  ])('refuses %j without calling S3', async (path) => {
    const s3 = fakeS3(() => new Response('should not be called', { status: 500 }))
    const response = await call(new Request(blob(path), { method: 'GET' }), s3.fetcher)
    expect(response.status).toBeGreaterThanOrEqual(400)
    expect(s3.seen).toHaveLength(0)
  })

  it('refuses a listing outside the allowlist', async () => {
    const s3 = fakeS3(() => new Response('', { status: 500 }))
    const response = await call(new Request(`http://blobs/?list=&prefix=${encodeURIComponent('secret-bucket/')}`), s3.fetcher)
    expect(response.status).toBe(403)
    expect(s3.seen).toHaveLength(0)
  })

  it('never follows a redirect out of the checked path', async () => {
    const s3 = fakeS3(() => new Response(null, { status: 307, headers: { location: 'http://s3.internal:9000/other-bucket/stolen' } }))
    const response = await call(new Request(blob('capgo/k'), { method: 'PUT', headers: { 'content-length': '1' }, body: 'x' }), s3.fetcher)
    expect(response.status).toBe(502)
    expect(await response.json()).toMatchObject({ code: 'UnexpectedRedirect' })
    expect(s3.seen).toHaveLength(1)
    expect(s3.seen[0].init?.redirect).toBe('manual')
  })

  it('lists with the prefix "." (query data, not a path)', async () => {
    const s3 = fakeS3(() => new Response('<ListBucketResult><IsTruncated>false</IsTruncated></ListBucketResult>'))
    const response = await call(new Request(`http://blobs/?list=&prefix=${encodeURIComponent('capgo/.')}`), s3.fetcher)
    expect(response.status).toBe(200)
    expect(s3.seen[0].url.searchParams.get('prefix')).toBe('.')
  })

  it('answers errors as {code, message} JSON from the default export', async () => {
    const response = await worker.fetch(new Request(blob('capgo/a/../b')), env)
    expect(response.status).toBe(400)
    expect(await response.json()).toMatchObject({ code: 'InvalidObjectName' })
  })

  it('refuses a bad S3_ENDPOINT', async () => {
    const response = await worker.fetch(new Request(blob('capgo/a')), { ...env, S3_ENDPOINT: 'http://s3:9000/prefix' })
    expect(response.status).toBe(500)
  })
})

describe('objects', () => {
  it('reads with a range and translates headers', async () => {
    const s3 = fakeS3(() => new Response('bytes', {
      status: 206,
      headers: {
        'etag': '"abc"',
        'content-range': 'bytes 2-6/100',
        'content-type': 'application/zip',
        'last-modified': 'Wed, 02 Dec 2026 10:00:00 GMT',
        'x-amz-meta-workerd-r2': '{"custom":{}}',
      },
    }))
    const response = await call(new Request(blob('capgo/orgs/o1/a b.zip'), { headers: { range: 'bytes=2-6' } }), s3.fetcher)
    expect(s3.seen[0].url.pathname).toBe('/capgo/orgs/o1/a%20b.zip')
    expect(s3.seen[0].headers.get('range')).toBe('bytes=2-6')
    expect(s3.seen[0].headers.get('authorization')).toMatch(/^AWS4-HMAC-SHA256 /)
    expect(response.status).toBe(206)
    expect(response.headers.get('x-version')).toBe('abc')
    expect(response.headers.get('content-range')).toBe('bytes 2-6/100')
    expect(response.headers.get('x-meta-workerd-r2')).toBe('{"custom":{}}')
    expect(response.headers.get('x-modified')).toBe(String(Date.parse('Wed, 02 Dec 2026 10:00:00 GMT')))
    expect(await response.text()).toBe('bytes')
  })

  it('answers a missing object 404 NoSuchKey', async () => {
    const s3 = fakeS3(() => new Response(null, { status: 404 }))
    const response = await call(new Request(blob('capgo/missing'), { method: 'HEAD' }), s3.fetcher)
    expect(response.status).toBe(404)
  })

  it('retries a read after a network error and a 503', async () => {
    const s3 = fakeS3(new TypeError('connection reset'), () => new Response('', { status: 503 }), () => new Response('ok', { headers: { etag: '"e"' } }))
    const response = await call(new Request(blob('capgo/k')), s3.fetcher)
    expect(response.status).toBe(200)
    expect(s3.seen).toHaveLength(3)
  })

  it('gives up after 3 attempts', async () => {
    const s3 = fakeS3(() => new Response('<Error><Code>InternalError</Code></Error>', { status: 500 }))
    const response = await call(new Request(blob('capgo/k')), s3.fetcher)
    expect(response.status).toBe(500)
    expect(s3.seen).toHaveLength(3)
  })

  it('puts a small object in one fenced PUT with metadata', async () => {
    const s3 = fakeS3(() => new Response('', { headers: { etag: '"new"' } }))
    const response = await call(new Request(blob('capgo/state/sr1:ready'), {
      method: 'PUT',
      headers: { 'content-length': '2', 'content-type': 'application/json', 'x-meta-workerd-r2': '{"custom":{"a":"b"}}', 'if-match': 'old', 'x-other': 'dropped' },
      body: '{}',
    }), s3.fetcher)
    expect(response.status).toBe(200)
    expect(response.headers.get('x-version')).toBe('new')
    const sent = s3.seen[0]
    expect(sent.method).toBe('PUT')
    expect(sent.url.pathname).toBe('/capgo/state/sr1%3Aready')
    expect(sent.headers.get('if-match')).toBe('"old"')
    expect(sent.headers.get('x-amz-meta-workerd-r2')).toBe('{"custom":{"a":"b"}}')
    expect(sent.headers.get('content-type')).toBe('application/json')
    expect(sent.headers.has('x-other')).toBe(false)
    expect(new TextDecoder().decode(sent.body)).toBe('{}')
  })

  it('answers a failed precondition 412, and does not repeat a conditional PUT after a network error', async () => {
    const lost = fakeS3(() => new Response('<Error><Code>PreconditionFailed</Code></Error>', { status: 412 }))
    const response = await call(new Request(blob('capgo/k'), { method: 'PUT', headers: { 'content-length': '1', 'if-none-match': '*' }, body: 'x' }), lost.fetcher)
    expect(response.status).toBe(412)
    expect(await response.json()).toMatchObject({ code: 'PreconditionFailed' })

    const broken = fakeS3(new TypeError('connection reset'), () => new Response(''))
    await expect(handle(new Request(blob('capgo/k'), { method: 'PUT', headers: { 'content-length': '1', 'if-none-match': '*' }, body: 'x' }), env, broken.fetcher)).rejects.toThrow('connection reset')
    expect(broken.seen).toHaveLength(1)
  })

  it('needs a Content-Length to write', async () => {
    const s3 = fakeS3(() => new Response(''))
    const response = await call(new Request(blob('capgo/k'), { method: 'PUT', body: 'x' }), s3.fetcher)
    expect(response.status).toBe(411)
  })

  it('streams a put over 8 MiB as a multipart upload', async () => {
    const size = PART + 1234
    const s3 = fakeS3(({ method, url }) => {
      if (method === 'POST' && url.searchParams.has('uploads'))
        return new Response('<InitiateMultipartUploadResult><UploadId>up/1+=</UploadId></InitiateMultipartUploadResult>')
      if (method === 'PUT')
        return new Response('', { headers: { etag: `"p${url.searchParams.get('partNumber')}"` } })
      if (method === 'POST')
        return new Response('<CompleteMultipartUploadResult><ETag>&#34;m-2&#34;</ETag></CompleteMultipartUploadResult>')
      // A later write: the answer must still describe this one.
      return new Response(null, { headers: { 'etag': '"other"', 'content-length': '1' } })
    })
    const response = await call(new Request(blob('capgo/big.zip'), {
      method: 'PUT',
      headers: { 'content-length': String(size), 'x-meta-workerd-r2': '{}' },
      body: new Uint8Array(size),
    }), s3.fetcher)
    expect(response.status).toBe(200)
    expect(response.headers.get('x-version')).toBe('m-2')
    const calls = s3.seen.map(s => `${s.method} ${s.url.search}`)
    expect(calls).toEqual([
      'POST ?uploads',
      'PUT ?partNumber=1&uploadId=up%2F1%2B%3D',
      'PUT ?partNumber=2&uploadId=up%2F1%2B%3D',
      'POST ?uploadId=up%2F1%2B%3D',
    ])
    expect(s3.seen[0].headers.get('x-amz-meta-workerd-r2')).toBe('{}')
    expect(s3.seen[1].body.byteLength).toBe(PART)
    expect(s3.seen[2].body.byteLength).toBe(1234)
    expect(new TextDecoder().decode(s3.seen[3].body)).toBe('<CompleteMultipartUpload><Part><PartNumber>1</PartNumber><ETag>"p1"</ETag></Part><Part><PartNumber>2</PartNumber><ETag>"p2"</ETag></Part></CompleteMultipartUpload>')
  })

  it('aborts the multipart upload when the body fails (as r2.js fails a bad checksum)', async () => {
    const s3 = fakeS3(({ method, url }) => {
      if (method === 'POST')
        return new Response('<InitiateMultipartUploadResult><UploadId>u1</UploadId></InitiateMultipartUploadResult>')
      if (method === 'PUT')
        return new Response('', { headers: { etag: `"p${url.searchParams.get('partNumber')}"` } })
      return new Response(null, { status: 204 })
    })
    let sent = 0
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        if (sent >= PART + 10) {
          controller.error(new Error('checksum mismatch'))
          return
        }
        controller.enqueue(new Uint8Array(1024 * 1024))
        sent += 1024 * 1024
      },
    })
    await expect(handle(new Request(blob('capgo/big.zip'), {
      method: 'PUT',
      headers: { 'content-length': String(2 * PART) },
      body,
      duplex: 'half',
    } as RequestInit), env, s3.fetcher)).rejects.toThrow('checksum mismatch')
    expect(s3.seen.at(-1)?.method).toBe('DELETE')
    expect(s3.seen.at(-1)?.url.search).toBe('?uploadId=u1')
    expect(s3.seen.some(s => s.method === 'POST' && s.url.search === '?uploadId=u1')).toBe(false)
  })

  it('deletes, treating a missing key as deleted', async () => {
    const s3 = fakeS3(() => new Response(null, { status: 404 }))
    const response = await call(new Request(blob('capgo/k'), { method: 'DELETE' }), s3.fetcher)
    expect(response.status).toBe(200)
  })
})

describe('multipart API', () => {
  it('lists parts across pages, unquoting &#34; ETags', async () => {
    const page1 = '<ListPartsResult><IsTruncated>true</IsTruncated><NextPartNumberMarker>1</NextPartNumberMarker><Part><PartNumber>1</PartNumber><ETag>&#34;a&#34;</ETag><Size>5242880</Size></Part></ListPartsResult>'
    const page2 = '<ListPartsResult><IsTruncated>false</IsTruncated><Part><PartNumber>2</PartNumber><ETag>"b"</ETag><Size>10</Size></Part></ListPartsResult>'
    const s3 = fakeS3(() => new Response(page1), () => new Response(page2))
    const response = await call(new Request(blob('capgo/k', 'upload=u%2B1')), s3.fetcher)
    expect(await response.json()).toEqual([{ part: 1, etag: 'a', size: 5242880 }, { part: 2, etag: 'b', size: 10 }])
    expect(s3.seen.map(s => s.url.search)).toEqual(['?uploadId=u%2B1', '?uploadId=u%2B1&part-number-marker=1'])
  })

  it('maps an Error inside a 200 CompleteMultipartUpload answer', async () => {
    const s3 = fakeS3(() => new Response('\n  <Error><Code>InvalidPart</Code><Message>nope</Message></Error>'))
    const response = await call(new Request(blob('capgo/k', 'upload=u1'), { method: 'POST', body: JSON.stringify([{ part: 1, etag: 'x' }]) }), s3.fetcher)
    expect(response.status).toBe(400)
    expect(await response.json()).toMatchObject({ code: 'InvalidPart' })
  })

  it('uploads a part and answers its unquoted ETag', async () => {
    const s3 = fakeS3(() => new Response('', { headers: { etag: '"pe"' } }))
    const response = await call(new Request(blob('capgo/k', 'part=3&upload=u1'), { method: 'PUT', headers: { 'content-length': '3' }, body: 'abc' }), s3.fetcher)
    expect(await response.json()).toEqual({ etag: 'pe' })
    expect(s3.seen[0].url.search).toBe('?partNumber=3&uploadId=u1')
  })

  it('refuses a bad part number', async () => {
    const s3 = fakeS3(() => new Response(''))
    const response = await call(new Request(blob('capgo/k', 'part=0&upload=u1'), { method: 'PUT', headers: { 'content-length': '1' }, body: 'a' }), s3.fetcher)
    expect(response.status).toBe(400)
    expect(s3.seen).toHaveLength(0)
  })

  it('passes NoSuchUpload through on abort', async () => {
    const s3 = fakeS3(() => new Response('<Error><Code>NoSuchUpload</Code></Error>', { status: 404 }))
    const response = await call(new Request(blob('capgo/k', 'upload=u1'), { method: 'DELETE' }), s3.fetcher)
    expect(await response.json()).toMatchObject({ code: 'NoSuchUpload' })
  })
})

describe('listing', () => {
  it('lists with the bucket kept on keys and prefixes', async () => {
    const xml = `<ListBucketResult><IsTruncated>true</IsTruncated><NextContinuationToken>tok&amp;1</NextContinuationToken>
<Contents><Key>p/a &amp; b</Key><Size>3</Size><ETag>&#34;e1&#34;</ETag><LastModified>2026-12-02T10:00:00.000Z</LastModified></Contents>
<CommonPrefixes><Prefix>p/dir/</Prefix></CommonPrefixes></ListBucketResult>`
    const s3 = fakeS3(() => new Response(xml))
    const query = new URLSearchParams({ 'list': '', 'prefix': 'capgo/p/', 'max': '2', 'start-after': 'capgo/p/0', 'delimiter': '/', 'token': 't0' })
    const response = await call(new Request(`http://blobs/?${query}`), s3.fetcher)
    expect(await response.json()).toEqual({
      objects: [{ key: 'capgo/p/a & b', size: 3, etag: 'e1', version: 'e1', modified: Date.parse('2026-12-02T10:00:00.000Z') }],
      prefixes: ['capgo/p/dir/'],
      token: 'tok&1',
    })
    const sent = s3.seen[0].url
    expect(sent.pathname).toBe('/capgo')
    expect(Object.fromEntries(sent.searchParams)).toEqual({ 'list-type': '2', 'prefix': 'p/', 'max-keys': '2', 'start-after': 'p/0', 'continuation-token': 't0', 'delimiter': '/' })
  })

  it('refuses max over 1000', async () => {
    const s3 = fakeS3(() => new Response(''))
    const response = await call(new Request('http://blobs/?list=&prefix=capgo%2F&max=1001'), s3.fetcher)
    expect(response.status).toBe(400)
  })
})
