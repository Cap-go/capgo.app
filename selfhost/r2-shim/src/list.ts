// `GET /?list&prefix=<bucket>/<prefix>&start-after=&delimiter=&max=&token=` as ListObjectsV2.
//
// The prefix's first segment is the bucket; every key and prefix answered keeps it, as r2.js
// strips it. The token is S3's continuation token, passed through.

import type { S3Client } from './s3'
import { ShimError } from './errors'
import { splitObjectPath } from './paths'
import { unquote } from './headers'
import { children, childText, parseXml } from './xml'

const MAX_KEYS = 1000

export interface Listing {
  objects: { key: string, size: number, etag: string, version: string, modified: number }[]
  prefixes: string[]
  token: string | null
}

export async function listObjects(s3: S3Client, buckets: ReadonlySet<string>, query: URLSearchParams): Promise<Response> {
  const { bucket, key: prefix } = splitObjectPath(query.get('prefix') ?? '', buckets, true)
  const root = `${bucket}/`
  const max = Number(query.get('max') ?? MAX_KEYS)
  if (!Number.isInteger(max) || max < 1 || max > MAX_KEYS)
    throw new ShimError(400, 'InvalidMaxKeys', 'max must be an integer from 1 to 1000.')
  const s3Query = new URLSearchParams({ 'list-type': '2', 'prefix': prefix, 'max-keys': String(max) })
  const startAfter = query.get('start-after')
  if (startAfter) {
    if (!startAfter.startsWith(root))
      throw new ShimError(400, 'InvalidArgument', 'start-after must be in the listed bucket.')
    s3Query.set('start-after', startAfter.slice(root.length))
  }
  const token = query.get('token')
  if (token)
    s3Query.set('continuation-token', token)
  const delimiter = query.get('delimiter')
  if (delimiter)
    s3Query.set('delimiter', delimiter)

  const response = await s3.ok({ method: 'GET', bucket, key: null, query: s3Query.toString() })
  const result = parseXml(await response.text())
  const listing: Listing = {
    objects: children(result, 'Contents').map((c) => {
      const etag = unquote(childText(c, 'ETag'))
      return {
        key: root + (childText(c, 'Key') ?? ''),
        size: Number(childText(c, 'Size')),
        etag,
        version: etag,
        modified: Date.parse(childText(c, 'LastModified') ?? ''),
      }
    }),
    prefixes: children(result, 'CommonPrefixes').map(p => root + (childText(p, 'Prefix') ?? '')),
    token: childText(result, 'IsTruncated') === 'true' ? (childText(result, 'NextContinuationToken') || null) : null,
  }
  return Response.json(listing)
}
