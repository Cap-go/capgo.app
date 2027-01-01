import type { Buffer } from 'node:buffer'
import { createHash, createHmac } from 'node:crypto'

/**
 * AWS Signature V4 helpers for S3-compatible requests:
 * - Header-based `signV4` for requests this runtime sends with its own fetch
 *   (s3-lite-client's makeRequest takes no AbortSignal, and its signer is not exported).
 * - Sync `presignS3GetUrlSync` using `node:crypto` with a bounded `kSigning` cache
 *   for hot-path presigned GET URLs (e.g., 1,000-row app/member list responses),
 *   matching `@bradenmacdonald/s3-lite-client` byte-for-byte.
 */

const encoder = new TextEncoder()
const SIGN_V4_ALGORITHM = 'AWS4-HMAC-SHA256'
const MAX_PRESIGN_EXPIRY_SECONDS = 60 * 60 * 24 * 7
const BUCKET_NAME_REGEX = /^[a-zA-Z0-9][a-zA-Z0-9.-]+[a-zA-Z0-9]$/
const AWS_URI_UNRESERVED = /^[A-Za-z0-9\-._~]*$/
const AWS_URI_UNRESERVED_WITH_SLASH = /^[A-Za-z0-9\-._~/]*$/
// Safe ASCII subset where URLSearchParams and AWS RFC 3986 encoding are identical (no `~`, spaces, or delimiters).
const SAFE_QUERY_COMPONENT = /^[A-Za-z0-9\-._]*$/

const SIGNING_KEY_CACHE_MAX_SIZE = 64
const signingKeyCache = new Map<string, Buffer>()

interface ParsedS3Endpoint {
  protocol: 'http:' | 'https:'
  endpointHost: string
  pathPrefix: string
}

const ENDPOINT_PARSE_CACHE_MAX_SIZE = 32
const parsedEndpointCache = new Map<string, ParsedS3Endpoint>()

let cachedDateSecond = -1
let cachedLongDate = ''
let cachedShortDate = ''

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

function encodeAwsExtra(ch: string): string {
  switch (ch) {
    case '!':
      return '%21'
    case '\'':
      return '%27'
    case '(':
      return '%28'
    case ')':
      return '%29'
    case '*':
      return '%2A'
    default:
      return ch
  }
}

/** RFC 3986 unreserved characters stay; everything else is %XX (uppercase), '/' optionally kept. */
function awsUriEncode(value: string, keepSlashes = false) {
  if (keepSlashes ? AWS_URI_UNRESERVED_WITH_SLASH.test(value) : AWS_URI_UNRESERVED.test(value))
    return value
  if (keepSlashes) {
    return value
      .split('/')
      .map(segment => encodeURIComponent(segment).replace(/[!'()*]/g, encodeAwsExtra))
      .join('/')
  }
  return encodeURIComponent(value).replace(/[!'()*]/g, encodeAwsExtra)
}

function formatAmzDate(date: Date): { longDate: string, shortDate: string } {
  const epochSeconds = Math.floor(date.getTime() / 1000)
  if (epochSeconds === cachedDateSecond)
    return { longDate: cachedLongDate, shortDate: cachedShortDate }
  const iso = date.toISOString()
  const longDate = `${iso.slice(0, 4)}${iso.slice(5, 7)}${iso.slice(8, 13)}${iso.slice(14, 16)}${iso.slice(17, 19)}Z`
  const shortDate = longDate.slice(0, 8)
  if (Number.isFinite(epochSeconds)) {
    cachedDateSecond = epochSeconds
    cachedLongDate = longDate
    cachedShortDate = shortDate
  }
  return { longDate, shortDate }
}

function deriveSigningKey(secretKey: string, shortDate: string, region: string, service = 's3'): Buffer {
  const cacheKey = `${shortDate}\0${region.length}:${region}\0${service.length}:${service}\0${secretKey}`
  const cached = signingKeyCache.get(cacheKey)
  if (cached)
    return cached

  const kDate = createHmac('sha256', `AWS4${secretKey}`).update(shortDate, 'utf8').digest()
  const kRegion = createHmac('sha256', kDate).update(region, 'utf8').digest()
  const kService = createHmac('sha256', kRegion).update(service, 'utf8').digest()
  const kSigning = createHmac('sha256', kService).update('aws4_request', 'utf8').digest()

  if (signingKeyCache.size >= SIGNING_KEY_CACHE_MAX_SIZE) {
    const oldestKey = signingKeyCache.keys().next().value
    if (oldestKey !== undefined)
      signingKeyCache.delete(oldestKey)
  }
  signingKeyCache.set(cacheKey, kSigning)
  return kSigning
}

function parseS3Endpoint(endPoint: string): ParsedS3Endpoint {
  const cached = parsedEndpointCache.get(endPoint)
  if (cached)
    return cached

  let hostname = endPoint
  let useSSL = true
  let port: number | undefined
  let pathPrefix = ''

  if (/^https?:\/\//i.test(endPoint)) {
    let url: URL
    try {
      url = new URL(endPoint)
    }
    catch {
      throw new Error(`Invalid endPoint URL: ${endPoint}`)
    }
    hostname = url.hostname
    useSSL = url.protocol === 'https:'
    port = url.port ? Number.parseInt(url.port, 10) : (useSSL ? 443 : 80)
    if (url.pathname && url.pathname !== '/') {
      pathPrefix = url.pathname.endsWith('/') ? url.pathname.slice(0, -1) : url.pathname
    }
  }

  if (typeof hostname !== 'string' || hostname.length === 0)
    throw new Error(`Invalid endPoint: ${endPoint}`)

  const defaultPort = useSSL ? 443 : 80
  const resolvedPort = port ?? defaultPort
  if (!Number.isInteger(resolvedPort) || resolvedPort < 1 || resolvedPort > 65535)
    throw new Error(`Invalid port: ${resolvedPort}`)

  if (pathPrefix && (!pathPrefix.startsWith('/') || pathPrefix.endsWith('/')))
    throw new Error(`Invalid pathPrefix: ${pathPrefix}`)

  const parsed: ParsedS3Endpoint = {
    protocol: useSSL ? 'https:' : 'http:',
    endpointHost: hostname.toLowerCase() + (resolvedPort !== defaultPort ? `:${resolvedPort}` : ''),
    pathPrefix,
  }

  if (parsedEndpointCache.size >= ENDPOINT_PARSE_CACHE_MAX_SIZE) {
    const oldestKey = parsedEndpointCache.keys().next().value
    if (oldestKey !== undefined)
      parsedEndpointCache.delete(oldestKey)
  }
  parsedEndpointCache.set(endPoint, parsed)
  return parsed
}

function isValidBucketName(bucket: string): boolean {
  return typeof bucket === 'string'
    && bucket.length <= 255
    && !bucket.includes('..')
    && BUCKET_NAME_REGEX.test(bucket)
}

function isValidObjectName(objectName: string): boolean {
  return typeof objectName === 'string' && objectName.length > 0 && objectName.length <= 1024
}

export interface PresignS3GetUrlOptions {
  /** Full endpoint URL (e.g. `https://account.r2.cloudflarestorage.com`) or bare hostname. */
  endPoint: string
  bucket: string
  objectName: string
  accessKey: string
  secretKey: string
  region: string
  /** Path-style (`https://endpoint/bucket/key`, default `true`) vs virtual-hosted style (`https://bucket.endpoint/key`). */
  pathStyle?: boolean
  /** Optional STS session token (`X-Amz-Security-Token`). */
  sessionToken?: string
  /** Lifetime in seconds (1..604800). Defaults to 7 days (604800). */
  expirySeconds?: number
  /** Extra query string parameters to include in the signed URL. */
  parameters?: Record<string, string>
  /** Signing timestamp; defaults to `new Date()`. */
  requestDate?: Date
}

/**
 * Synchronous AWS SigV4 presigned GET URL generator using `node:crypto` with a
 * bounded `kSigning` cache. Produces URLs byte-for-byte identical to
 * `@bradenmacdonald/s3-lite-client`'s `getPresignedUrl('GET', ...)`.
 */
export function presignS3GetUrlSync(options: PresignS3GetUrlOptions): string {
  const {
    endPoint,
    bucket,
    objectName,
    accessKey,
    secretKey,
    region,
    pathStyle = true,
    sessionToken,
    expirySeconds = MAX_PRESIGN_EXPIRY_SECONDS,
    parameters,
  } = options

  if (!accessKey)
    throw new Error('An accessKey is required to sign requests')
  if (!secretKey)
    throw new Error('A secretKey is required to sign requests')
  if (accessKey.startsWith('ASIA') && !sessionToken)
    throw new Error('If specifying temporary access key, session token must also be provided.')
  if (!isValidBucketName(bucket))
    throw new Error(`Invalid bucket name: ${bucket}`)
  if (!isValidObjectName(objectName))
    throw new Error(`Invalid object name: ${objectName}`)
  if (!Number.isFinite(expirySeconds) || expirySeconds < 1 || expirySeconds > MAX_PRESIGN_EXPIRY_SECONDS)
    throw new Error(`Expiry must be between 1 and ${MAX_PRESIGN_EXPIRY_SECONDS} seconds`)

  const { protocol, endpointHost, pathPrefix } = parseS3Endpoint(endPoint)
  if (pathPrefix && !pathStyle)
    throw new Error('pathPrefix is incompatible with pathStyle=false')

  const host = pathStyle ? endpointHost : `${bucket}.${endpointHost}`
  const basePath = pathStyle ? `${pathPrefix}/${bucket}/${objectName}` : `/${objectName}`
  const { longDate, shortDate } = formatAmzDate(options.requestDate ?? new Date())
  const scope = `${shortDate}/${region}/s3/aws4_request`

  let encodedPath: string
  let canonicalUri: string
  if (AWS_URI_UNRESERVED_WITH_SLASH.test(basePath)) {
    encodedPath = basePath
    canonicalUri = basePath
  }
  else {
    encodedPath = basePath.split('/').map(encodeURIComponent).join('/')
    canonicalUri = encodedPath.replace(/[!'()*]/g, encodeAwsExtra)
  }

  let queryString: string
  let canonicalQuery: string
  const hasExtraParameters = parameters !== undefined && Object.keys(parameters).length > 0
  if (!hasExtraParameters && !sessionToken && SAFE_QUERY_COMPONENT.test(accessKey) && SAFE_QUERY_COMPONENT.test(region)) {
    // Without extra params or a session token, the 5 X-Amz-* keys are already in
    // canonical code-unit order and contain no characters needing re-encoding.
    queryString = `X-Amz-Algorithm=${SIGN_V4_ALGORITHM}&X-Amz-Credential=${accessKey}%2F${shortDate}%2F${region}%2Fs3%2Faws4_request&X-Amz-Date=${longDate}&X-Amz-Expires=${expirySeconds}&X-Amz-SignedHeaders=host`
    canonicalQuery = queryString
  }
  else {
    const credential = `${accessKey}/${scope}`
    const query = new URLSearchParams(parameters)
    query.set('X-Amz-Algorithm', SIGN_V4_ALGORITHM)
    query.set('X-Amz-Credential', credential)
    query.set('X-Amz-Date', longDate)
    query.set('X-Amz-Expires', String(expirySeconds))
    query.set('X-Amz-SignedHeaders', 'host')
    if (sessionToken)
      query.set('X-Amz-Security-Token', sessionToken)
    queryString = query.toString().replaceAll('+', '%20')
    canonicalQuery = [...query.entries()]
      .map(([key, value]) => `${awsUriEncode(key)}=${awsUriEncode(value)}`)
      .sort(byCodeUnit)
      .join('&')
  }

  const canonicalRequest = `GET\n${canonicalUri}\n${canonicalQuery}\nhost:${host}\n\nhost\nUNSIGNED-PAYLOAD`
  const canonicalHash = createHash('sha256').update(canonicalRequest, 'utf8').digest('hex')
  const stringToSign = `${SIGN_V4_ALGORITHM}\n${longDate}\n${scope}\n${canonicalHash}`
  const signingKey = deriveSigningKey(secretKey, shortDate, region, 's3')
  const signature = createHmac('sha256', signingKey).update(stringToSign, 'utf8').digest('hex')

  return `${protocol}//${host}${encodedPath}?${queryString}&X-Amz-Signature=${signature}`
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
