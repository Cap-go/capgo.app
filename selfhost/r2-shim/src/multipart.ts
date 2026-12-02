// Multipart uploads as r2.js drives them: `POST /<key>?uploads`, `PUT /<key>?part=<n>&upload=<id>`,
// and GET (parts), POST (complete) and DELETE (abort) on `/<key>?upload=<id>`.

import type { S3Client } from './s3'
import { BodyReader, contentLength } from './body'
import { fromS3Response, mapCode, ShimError } from './errors'
import { toS3Headers, unquote } from './headers'
import { children, childText, escapeXml, parseXml } from './xml'

/** The bucket service holds a part in memory (so a retry can resend it); larger ones are refused. */
const MAX_PART = 64 * 1024 * 1024
const MAX_PART_NUMBER = 10000

export interface UploadedPart {
  part: number
  etag: string
}

// The status of an error S3 reports inside a 200 answer to CompleteMultipartUpload.
const COMPLETE_ERROR_STATUS: Record<string, number> = {
  InvalidPart: 400,
  InvalidPartOrder: 400,
  EntityTooSmall: 400,
  NoSuchUpload: 404,
}

function partNumber(raw: string | null): number {
  const n = Number(raw)
  if (!Number.isInteger(n) || n < 1 || n > MAX_PART_NUMBER)
    throw new ShimError(400, 'InvalidArgument', 'Part numbers are integers from 1 to 10000.')
  return n
}

function uploadQuery(uploadId: string | null): string {
  if (!uploadId)
    throw new ShimError(400, 'NoSuchUpload', 'The upload id is missing.')
  return `uploadId=${encodeURIComponent(uploadId)}`
}

export async function createUpload(s3: S3Client, bucket: string, key: string, headers: Record<string, string>): Promise<string> {
  const response = await s3.ok({ method: 'POST', bucket, key, query: 'uploads', headers })
  const uploadId = childText(parseXml(await response.text()), 'UploadId')
  if (!uploadId)
    throw new ShimError(500, 'InternalError', 'CreateMultipartUpload answered no UploadId.')
  return uploadId
}

export async function createUploadResponse(s3: S3Client, bucket: string, key: string, request: Request): Promise<Response> {
  const uploadId = await createUpload(s3, bucket, key, toS3Headers(request.headers, { conditions: false }))
  return Response.json({ uploadId })
}

export async function uploadPart(s3: S3Client, bucket: string, key: string, request: Request, query: URLSearchParams): Promise<Response> {
  const part = partNumber(query.get('part'))
  const upload = uploadQuery(query.get('upload'))
  const size = contentLength(request)
  if (size > MAX_PART)
    throw new ShimError(400, 'EntityTooLarge', 'A part over 64 MiB is refused.')
  const body = await new BodyReader(request.body).read(size)
  const response = await s3.ok({ method: 'PUT', bucket, key, query: `partNumber=${part}&${upload}`, body })
  return Response.json({ etag: unquote(response.headers.get('etag')) })
}

/** Every part of an upload, `[{part, etag, size}]` in part order, across ListParts pages. */
export async function listParts(s3: S3Client, bucket: string, key: string, uploadId: string | null): Promise<Response> {
  const upload = uploadQuery(uploadId)
  const parts: { part: number, etag: string, size: number }[] = []
  let marker = ''
  for (;;) {
    const query = marker ? `${upload}&part-number-marker=${encodeURIComponent(marker)}` : upload
    const response = await s3.ok({ method: 'GET', bucket, key, query })
    const result = parseXml(await response.text())
    for (const p of children(result, 'Part')) {
      parts.push({
        part: Number(childText(p, 'PartNumber')),
        etag: unquote(childText(p, 'ETag')),
        size: Number(childText(p, 'Size')),
      })
    }
    const next = childText(result, 'NextPartNumberMarker')
    if (childText(result, 'IsTruncated') !== 'true' || !next || next === marker)
      break
    marker = next
  }
  return Response.json(parts.sort((a, b) => a.part - b.part))
}

/** Completes an upload; answers the object's ETag (unquoted), from the same answer. */
export async function completeUpload(s3: S3Client, bucket: string, key: string, uploadId: string, parts: UploadedPart[]): Promise<string> {
  const xml = `<CompleteMultipartUpload>${parts.map(p =>
    `<Part><PartNumber>${p.part}</PartNumber><ETag>"${escapeXml(p.etag)}"</ETag></Part>`).join('')}</CompleteMultipartUpload>`
  const response = await s3.send({ method: 'POST', bucket, key, query: uploadQuery(uploadId), body: xml })
  if (!response.ok)
    throw await fromS3Response(response)
  // S3 may answer 200 and still fail, with an Error document in the body.
  const result = parseXml(await response.text())
  if (result.name === 'Error') {
    const code = mapCode(childText(result, 'Code') ?? 'InternalError')
    throw new ShimError(COMPLETE_ERROR_STATUS[code] ?? 500, code, childText(result, 'Message') ?? code)
  }
  const etag = result.name === 'CompleteMultipartUploadResult' ? unquote(childText(result, 'ETag')) : ''
  if (!etag)
    throw new ShimError(500, 'InternalError', `CompleteMultipartUpload answered <${result.name}> with no ETag.`)
  return etag
}

export async function completeUploadResponse(s3: S3Client, bucket: string, key: string, request: Request, uploadId: string | null): Promise<Response> {
  let chosen: unknown
  try {
    chosen = await request.json()
  }
  catch {
    throw new ShimError(400, 'MalformedXML', 'The parts must be a JSON array.')
  }
  const valid = Array.isArray(chosen) && chosen.every(p =>
    typeof p === 'object' && p !== null && Number.isInteger(p.part) && typeof p.etag === 'string')
  if (!valid || !uploadId)
    throw new ShimError(400, 'MalformedXML', 'The parts must be [{part, etag}].')
  await completeUpload(s3, bucket, key, uploadId, chosen as UploadedPart[])
  return new Response('')
}

export async function abortUpload(s3: S3Client, bucket: string, key: string, uploadId: string | null): Promise<Response> {
  const response = await s3.ok({ method: 'DELETE', bucket, key, query: uploadQuery(uploadId) })
  await response.body?.cancel()
  return new Response('')
}
