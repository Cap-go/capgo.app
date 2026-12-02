// Errors as the `bucket` service answers them: `{code, message}` JSON with an object store's
// error code. r2.js turns the codes it knows into R2 errors and logs any other as an internal
// error with its status and code.

import type { XmlElement } from './xml'
import { childText, parseXml } from './xml'

export class ShimError extends Error {
  constructor(readonly status: number, readonly code: string, message: string = code) {
    super(message)
  }
}

// Codes some S3 servers use where r2.js expects another name.
const ALIASES: Record<string, string> = {
  XMinioInvalidObjectName: 'InvalidObjectName',
  KeyTooLongError: 'InvalidObjectName',
  InvalidPartOrder: 'InvalidPart',
  XAmzContentSHA256Mismatch: 'BadDigest',
  InvalidDigest: 'BadDigest',
  ConditionalRequestConflict: 'PreconditionFailed',
}

// What a status means when the answer has no body to name the error (HEAD, or an empty body).
const BY_STATUS: Record<number, string> = {
  404: 'NoSuchKey',
  412: 'PreconditionFailed',
  416: 'InvalidRange',
}

export function errorResponse(error: ShimError): Response {
  return Response.json({ code: error.code, message: error.message }, { status: error.status })
}

/** The R2-facing code for an S3 error code. */
export function mapCode(code: string): string {
  return ALIASES[code] ?? code
}

/** An S3 error document's code and message, or null when `xml` isn't one. */
export function readS3Error(xml: string): { code: string, message: string } | null {
  let root: XmlElement
  try {
    root = parseXml(xml)
  }
  catch {
    return null
  }
  if (root.name !== 'Error')
    return null
  return { code: childText(root, 'Code') ?? '', message: childText(root, 'Message') ?? '' }
}

/** The ShimError for a failed S3 answer, reading its body when it has one. */
export async function fromS3Response(response: Response): Promise<ShimError> {
  const body = response.status === 204 ? '' : await response.text().catch(() => '')
  const parsed = body ? readS3Error(body) : null
  const s3Code = parsed?.code || BY_STATUS[response.status] || `HTTP${response.status}`
  // 412 and a few others mean one thing whatever the server calls them.
  const code = BY_STATUS[response.status] === 'PreconditionFailed' ? 'PreconditionFailed' : mapCode(s3Code)
  // S3 answers a conditional write that lost a race 409; R2 answers 412.
  const status = code === 'PreconditionFailed' ? 412 : response.status
  return new ShimError(status, code, parsed?.message || code)
}
