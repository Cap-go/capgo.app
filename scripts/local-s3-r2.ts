// Local dev and CI only: an S3-compatible front for the files worker's R2
// bucket, so the backend's S3 client (utils/s3.ts: presigned PUT/GET/HEAD/
// DELETE, statObject, copyObject, deleteObject, ListObjectsV2, DeleteObjects) and the
// ATTACHMENT_BUCKET binding use the same objects, like R2 in prod.
//
// Wrangler's local R2 has no S3 API. This runs in the local router worker,
// which binds the same bucket name, and listens on loopback only
// (scripts/local-cloudflare-workers.ts), so request signatures are not checked.

interface R2ObjectLike {
  key: string
  size: number
  etag: string
  httpEtag: string
  uploaded: Date
  httpMetadata?: { contentType?: string, cacheControl?: string, contentDisposition?: string, contentEncoding?: string }
  customMetadata?: Record<string, string>
}
interface R2ObjectBodyLike extends R2ObjectLike {
  body: ReadableStream
}
export interface LocalR2Bucket {
  head: (key: string) => Promise<R2ObjectLike | null>
  get: (key: string, options?: { range?: { offset: number, length?: number } }) => Promise<R2ObjectBodyLike | R2ObjectLike | null>
  put: (key: string, value: ReadableStream | ArrayBuffer | string | null, options?: { httpMetadata?: Record<string, string>, customMetadata?: Record<string, string> }) => Promise<R2ObjectLike | null>
  delete: (keys: string | string[]) => Promise<void>
  list: (options: { prefix?: string, cursor?: string, limit?: number, delimiter?: string, startAfter?: string }) => Promise<{
    objects: R2ObjectLike[]
    delimitedPrefixes: string[]
    truncated: boolean
    cursor?: string
  }>
}

const XML_HEADERS = { 'content-type': 'application/xml' }

function xmlEscape(value: string): string {
  return value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&apos;')
}

function s3Error(status: number, code: string, message: string, key = ''): Response {
  const body = `<?xml version="1.0" encoding="UTF-8"?><Error><Code>${code}</Code><Message>${xmlEscape(message)}</Message><Key>${xmlEscape(key)}</Key></Error>`
  return new Response(body, { status, headers: XML_HEADERS })
}

function objectHeaders(object: R2ObjectLike): Headers {
  const headers = new Headers({
    'etag': object.httpEtag,
    'last-modified': object.uploaded.toUTCString(),
    'content-length': String(object.size),
    'accept-ranges': 'bytes',
    'content-type': object.httpMetadata?.contentType ?? 'application/octet-stream',
  })
  if (object.httpMetadata?.cacheControl)
    headers.set('cache-control', object.httpMetadata.cacheControl)
  if (object.httpMetadata?.contentDisposition)
    headers.set('content-disposition', object.httpMetadata.contentDisposition)
  for (const [name, value] of Object.entries(object.customMetadata ?? {}))
    headers.set(`x-amz-meta-${name}`, value)
  return headers
}

function parseRange(header: string | null, size: number): { offset: number, length: number } | null {
  const match = header ? /^bytes=(\d*)-(\d*)$/.exec(header.trim()) : null
  if (!match)
    return null
  if (match[1] === '') {
    const suffix = Number(match[2])
    return { offset: Math.max(size - suffix, 0), length: Math.min(suffix, size) }
  }
  const offset = Number(match[1])
  const end = match[2] === '' ? size - 1 : Math.min(Number(match[2]), size - 1)
  return { offset, length: Math.max(end - offset + 1, 0) }
}

function putOptions(request: Request) {
  const httpMetadata: Record<string, string> = {}
  for (const [header, field] of [['content-type', 'contentType'], ['cache-control', 'cacheControl'], ['content-disposition', 'contentDisposition'], ['content-encoding', 'contentEncoding']] as const) {
    const value = request.headers.get(header)
    if (value)
      httpMetadata[field] = value
  }
  const customMetadata: Record<string, string> = {}
  for (const [name, value] of request.headers) {
    if (name.startsWith('x-amz-meta-'))
      customMetadata[name.slice('x-amz-meta-'.length)] = value
  }
  return { httpMetadata, customMetadata }
}

async function listObjects(bucket: LocalR2Bucket, bucketName: string, params: URLSearchParams): Promise<Response> {
  const prefix = params.get('prefix') ?? ''
  const delimiter = params.get('delimiter') ?? undefined
  const maxKeys = Math.min(Math.max(Number(params.get('max-keys') ?? '1000') || 1000, 1), 1000)
  const result = await bucket.list({
    prefix,
    delimiter,
    limit: maxKeys,
    cursor: params.get('continuation-token') ?? undefined,
    startAfter: params.get('start-after') ?? undefined,
  })
  const contents = result.objects.map(object => `<Contents><Key>${xmlEscape(object.key)}</Key><LastModified>${object.uploaded.toISOString()}</LastModified><ETag>${xmlEscape(object.httpEtag)}</ETag><Size>${object.size}</Size><StorageClass>STANDARD</StorageClass></Contents>`).join('')
  const prefixes = result.delimitedPrefixes.map(value => `<CommonPrefixes><Prefix>${xmlEscape(value)}</Prefix></CommonPrefixes>`).join('')
  const next = result.truncated && result.cursor ? `<NextContinuationToken>${xmlEscape(result.cursor)}</NextContinuationToken>` : ''
  const body = `<?xml version="1.0" encoding="UTF-8"?><ListBucketResult xmlns="http://s3.amazonaws.com/doc/2006-03-01/"><Name>${xmlEscape(bucketName)}</Name><Prefix>${xmlEscape(prefix)}</Prefix><KeyCount>${result.objects.length + result.delimitedPrefixes.length}</KeyCount><MaxKeys>${maxKeys}</MaxKeys>${delimiter ? `<Delimiter>${xmlEscape(delimiter)}</Delimiter>` : ''}<IsTruncated>${result.truncated}</IsTruncated>${next}${contents}${prefixes}</ListBucketResult>`
  return new Response(body, { headers: XML_HEADERS })
}

function xmlUnescape(value: string): string {
  return value.replace(/&#13;|&#xD;/gi, '\r').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, '\'').replace(/&amp;/g, '&')
}

/** S3 DeleteObjects (`POST /<bucket>?delete`): one R2 batch delete; a missing key counts as deleted, as on R2. */
async function deleteObjects(bucket: LocalR2Bucket, body: string): Promise<Response> {
  const keys = [...body.matchAll(/<Key>([\s\S]*?)<\/Key>/g)].map(match => xmlUnescape(match[1]))
  if (keys.length === 0 || keys.length > 1000)
    return s3Error(400, 'MalformedXML', 'DeleteObjects needs 1 to 1000 keys')
  await bucket.delete(keys)
  const quiet = /<Quiet>\s*true\s*<\/Quiet>/i.test(body)
  const deleted = quiet ? '' : keys.map(key => `<Deleted><Key>${xmlEscape(key)}</Key></Deleted>`).join('')
  return new Response(`<?xml version="1.0" encoding="UTF-8"?><DeleteResult xmlns="http://s3.amazonaws.com/doc/2006-03-01/">${deleted}</DeleteResult>`, { headers: XML_HEADERS })
}

/** Path-style S3 request (`/<bucket>/<key>`) against one R2 bucket. */
export async function handleLocalS3(request: Request, bucket: LocalR2Bucket): Promise<Response> {
  const url = new URL(request.url)
  const [bucketName = '', ...keyParts] = url.pathname.replace(/^\/+/, '').split('/')
  const key = keyParts.map(part => decodeURIComponent(part)).join('/')
  if (!bucketName)
    return s3Error(400, 'InvalidRequest', 'Path-style bucket required')

  if (!key) {
    if (request.method === 'GET')
      return listObjects(bucket, bucketName, url.searchParams)
    if (request.method === 'HEAD')
      return new Response(null, { status: 200 })
    if (request.method === 'POST' && url.searchParams.has('delete'))
      return deleteObjects(bucket, await request.text())
    return s3Error(501, 'NotImplemented', `${request.method} on a bucket is not supported locally`)
  }

  switch (request.method) {
    case 'HEAD': {
      const object = await bucket.head(key)
      return object ? new Response(null, { headers: objectHeaders(object) }) : new Response(null, { status: 404 })
    }
    case 'GET': {
      const head = await bucket.head(key)
      if (!head)
        return s3Error(404, 'NoSuchKey', 'The specified key does not exist.', key)
      const range = parseRange(request.headers.get('range'), head.size)
      const object = await bucket.get(key, range ? { range } : undefined)
      if (!object || !('body' in object))
        return s3Error(404, 'NoSuchKey', 'The specified key does not exist.', key)
      const headers = objectHeaders(head)
      if (range) {
        headers.set('content-length', String(range.length))
        headers.set('content-range', `bytes ${range.offset}-${range.offset + range.length - 1}/${head.size}`)
        return new Response(object.body, { status: 206, headers })
      }
      return new Response(object.body, { headers })
    }
    case 'PUT': {
      const copySource = request.headers.get('x-amz-copy-source')
      if (copySource) {
        const sourceKey = decodeURIComponent(copySource.replace(/^\/+/, '').split('?')[0]).split('/').slice(1).join('/')
        const source = await bucket.get(sourceKey)
        if (!source || !('body' in source))
          return s3Error(404, 'NoSuchKey', 'The specified key does not exist.', sourceKey)
        const copied = await bucket.put(key, source.body, { httpMetadata: source.httpMetadata as Record<string, string> | undefined, customMetadata: source.customMetadata })
        const body = `<?xml version="1.0" encoding="UTF-8"?><CopyObjectResult><LastModified>${(copied?.uploaded ?? new Date()).toISOString()}</LastModified><ETag>${xmlEscape(copied?.httpEtag ?? '')}</ETag></CopyObjectResult>`
        return new Response(body, { headers: XML_HEADERS })
      }
      const stored = await bucket.put(key, request.body ?? new ArrayBuffer(0), putOptions(request))
      return new Response(null, { headers: { etag: stored?.httpEtag ?? '' } })
    }
    case 'DELETE':
      await bucket.delete(key)
      return new Response(null, { status: 204 })
    default:
      return s3Error(501, 'NotImplemented', `${request.method} is not supported locally`, key)
  }
}
