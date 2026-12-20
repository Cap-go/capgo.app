/**
 * Header-based AWS Signature V4 for S3-compatible requests this runtime sends
 * with its own fetch (s3-lite-client's makeRequest takes no AbortSignal, and
 * its signer is not exported). Same canonical form as s3-lite-client: every
 * header is signed except authorization, content-length, content-type and
 * user-agent, and the payload hash is the hex SHA-256 of the body.
 */

const encoder = new TextEncoder()

function toHex(bytes: ArrayBuffer | Uint8Array) {
  return Array.from(bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes), byte => byte.toString(16).padStart(2, '0')).join('')
}

export async function sha256Hex(data: string | Uint8Array<ArrayBuffer>) {
  return toHex(await crypto.subtle.digest('SHA-256', typeof data === 'string' ? encoder.encode(data) : data))
}

async function hmac(key: string | Uint8Array<ArrayBuffer>, data: string) {
  const cryptoKey = await crypto.subtle.importKey('raw', typeof key === 'string' ? encoder.encode(key) : key, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'])
  return new Uint8Array(await crypto.subtle.sign('HMAC', cryptoKey, encoder.encode(data)))
}

/** RFC 3986 unreserved characters stay; everything else is %XX (uppercase), '/' optionally kept. */
function awsUriEncode(value: string, keepSlashes = false) {
  let encoded = ''
  for (const byte of encoder.encode(value)) {
    const char = String.fromCodePoint(byte)
    if (/[\w.~-]/.test(char) || (keepSlashes && char === '/'))
      encoded += char
    else
      encoded += `%${byte.toString(16).toUpperCase().padStart(2, '0')}`
  }
  return encoded
}

const UNSIGNED_HEADERS = new Set(['authorization', 'content-length', 'content-type', 'user-agent'])

/** `YYYYMMDDTHHMMSSZ` */
export function amzDate(date: Date) {
  return date.toISOString().replace(/[:-]|\.\d{3}/g, '')
}

export interface SignV4Request {
  method: string
  url: URL
  /** Sent headers; host, x-amz-date and x-amz-content-sha256 are added. */
  headers: Headers
  /** Hex SHA-256 of the body. */
  payloadHash: string
  accessKey: string
  secretKey: string
  region: string
  date: Date
  service?: string
}

/** Adds host, x-amz-date, x-amz-content-sha256 and authorization to `headers`. */
// SigV4 orders by code unit (byte order for these ASCII names), not by locale.
function byCodeUnit(a: string, b: string) {
  if (a === b)
    return 0
  return a < b ? -1 : 1
}

export async function signV4(request: SignV4Request) {
  const service = request.service ?? 's3'
  const longDate = amzDate(request.date)
  const shortDate = longDate.slice(0, 8)
  const scope = `${shortDate}/${request.region}/${service}/aws4_request`
  request.headers.set('host', request.url.host)
  request.headers.set('x-amz-date', longDate)
  request.headers.set('x-amz-content-sha256', request.payloadHash)

  const signedHeaders = [...request.headers.keys()].map(key => key.toLowerCase()).filter(key => !UNSIGNED_HEADERS.has(key)).sort(byCodeUnit)
  const canonicalHeaders = signedHeaders.map(key => `${key}:${(request.headers.get(key) ?? '').trim().replace(/ +/g, ' ')}\n`).join('')
  // URL keeps the path percent-encoded: decode each segment, then encode it the AWS way.
  const canonicalUri = request.url.pathname.split('/').map(segment => awsUriEncode(decodeURIComponent(segment))).join('/')
  const canonicalQuery = [...request.url.searchParams.entries()]
    .map(([key, value]) => `${awsUriEncode(key)}=${awsUriEncode(value)}`)
    .sort(byCodeUnit)
    .join('&')
  const canonicalRequest = [request.method.toUpperCase(), canonicalUri, canonicalQuery, canonicalHeaders, signedHeaders.join(';'), request.payloadHash].join('\n')
  const stringToSign = ['AWS4-HMAC-SHA256', longDate, scope, await sha256Hex(canonicalRequest)].join('\n')

  const dateKey = await hmac(`AWS4${request.secretKey}`, shortDate)
  const regionKey = await hmac(dateKey, request.region)
  const serviceKey = await hmac(regionKey, service)
  const signingKey = await hmac(serviceKey, 'aws4_request')
  const signature = toHex(await hmac(signingKey, stringToSign))
  request.headers.set('authorization', `AWS4-HMAC-SHA256 Credential=${request.accessKey}/${scope}, SignedHeaders=${signedHeaders.join(';')}, Signature=${signature}`)
}
