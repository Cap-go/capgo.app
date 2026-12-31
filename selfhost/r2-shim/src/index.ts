// An S3-backed `bucket` service for self-hosted workerd: the `BLOBS` binding of workerd's bundled
// R2 Worker (`/workerd/r2.js`). r2.js keeps the R2 semantics; this Worker stores each object
// `<bucket>/<key>` as key `<key>` in S3 bucket `<bucket>`, so R2 key = S3 key and Capgo's S3 code
// sees the same objects. The API it serves is documented on `ClusterBucket` in workerd.capnp.
//
// Self-host only: never deployed to Cloudflare, never bundled into Capgo's Workers.

import type { Env } from './config'
import { readConfig } from './config'
import { errorResponse, ShimError } from './errors'
import { listObjects } from './list'
import { abortUpload, completeUploadResponse, createUploadResponse, listParts, uploadPart } from './multipart'
import { deleteObject, putObject, readObject } from './objects'
import { splitObjectPath } from './paths'
import type { Fetcher } from './s3'
import { getS3Client } from './s3'

/** Serves one request; `fetcher` replaces `fetch` for S3 in unit tests. */
export async function handle(request: Request, env: Env, fetcher?: Fetcher): Promise<Response> {
  const config = readConfig(env)
  const s3 = getS3Client(config, fetcher)
  const url = new URL(request.url)
  const query = url.searchParams
  let path: string
  try {
    path = decodeURIComponent(url.pathname.slice(1))
  }
  catch {
    throw new ShimError(400, 'InvalidObjectName', 'The path is not valid percent-encoding.')
  }
  const { method } = request

  if (path === '') {
    if (method === 'GET' && query.has('list'))
      return listObjects(s3, config.buckets, query)
    throw new ShimError(400, 'InvalidRequest', 'Only listing is served at the root.')
  }
  const { bucket, key } = splitObjectPath(path, config.buckets)

  if (method === 'POST' && query.has('uploads'))
    return createUploadResponse(s3, bucket, key, request)
  if (method === 'PUT' && query.has('part'))
    return uploadPart(s3, bucket, key, request, query)
  if (query.has('upload')) {
    const uploadId = query.get('upload')
    if (method === 'GET')
      return listParts(s3, bucket, key, uploadId)
    if (method === 'POST')
      return completeUploadResponse(s3, bucket, key, request, uploadId)
    if (method === 'DELETE')
      return abortUpload(s3, bucket, key, uploadId)
  }
  else if (method === 'HEAD' || method === 'GET') {
    return readObject(s3, bucket, key, request)
  }
  else if (method === 'PUT') {
    return putObject(s3, bucket, key, request)
  }
  else if (method === 'DELETE') {
    return deleteObject(s3, bucket, key)
  }
  throw new ShimError(405, 'MethodNotAllowed', `${method} is not served here.`)
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    try {
      return await handle(request, env)
    }
    catch (error) {
      if (error instanceof ShimError)
        return errorResponse(error)
      console.error('r2-shim:', error)
      return errorResponse(new ShimError(500, 'InternalError', 'The S3 shim failed; see its log.'))
    }
  },
}
