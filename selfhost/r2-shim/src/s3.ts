// Signed S3 requests with a retry policy that knows which calls are safe to repeat.

import type { Config } from './config'
import { AwsClient } from 'aws4fetch'
import { fromS3Response, ShimError } from './errors'
import { s3Url } from './paths'

/**
 * - `idempotent`: repeat on a network error, 429 or 5xx.
 * - `conditional`: a conditional write. A network error may hide a write that landed, so repeating
 *   it could answer a spurious PreconditionFailed: only repeat when the server says it did nothing
 *   (429, 503).
 */
export type RetryMode = 'idempotent' | 'conditional'

export interface S3Request {
  method: 'GET' | 'HEAD' | 'PUT' | 'POST' | 'DELETE'
  bucket: string
  /** Null for a request on the bucket itself (a listing). */
  key: string | null
  query?: string
  headers?: Record<string, string>
  /** Always a buffer, so a retry can send it again. */
  body?: Uint8Array | string
  retry?: RetryMode
}

export type Fetcher = (request: Request, init?: RequestInit) => Promise<Response>

const ATTEMPTS = 3
const BASE_DELAY_MS = 100
const RETRY_IDEMPOTENT = new Set([429, 500, 502, 503, 504])
const RETRY_CONDITIONAL = new Set([429, 503])
const AWS_CLIENT_CACHE_MAX_ENTRIES = 16
const SIGNING_KEY_CACHE_MAX_DAYS = 8

const defaultSleep = (ms: number): Promise<void> => new Promise(resolve => setTimeout(resolve, ms))

class BoundedSigningKeyCache extends Map<string, ArrayBuffer> {
  override set(key: string, value: ArrayBuffer): this {
    if (!this.has(key) && this.size >= SIGNING_KEY_CACHE_MAX_DAYS) {
      const oldest = this.keys().next().value
      if (oldest !== undefined)
        this.delete(oldest)
    }
    return super.set(key, value)
  }
}

interface CachedAwsClientEntry {
  accessKeyId: string
  secretAccessKey: string
  region: string
  client: AwsClient
}

const awsClientCache = new Map<string, CachedAwsClientEntry>()
let lastAwsClientEntry: CachedAwsClientEntry | null = null
const defaultS3Clients = new WeakMap<Config, S3Client>()

export function getAwsClient(config: Config): AwsClient {
  if (
    lastAwsClientEntry
    && lastAwsClientEntry.accessKeyId === config.accessKeyId
    && lastAwsClientEntry.secretAccessKey === config.secretAccessKey
    && lastAwsClientEntry.region === config.region
  ) {
    return lastAwsClientEntry.client
  }

  const key = JSON.stringify([config.accessKeyId, config.secretAccessKey, config.region])
  const cached = awsClientCache.get(key)
  if (cached) {
    awsClientCache.delete(key)
    awsClientCache.set(key, cached)
    lastAwsClientEntry = cached
    return cached.client
  }

  // aws4fetch's own retries resend any request, conditional writes included: ours decide.
  const client = new AwsClient({
    accessKeyId: config.accessKeyId,
    secretAccessKey: config.secretAccessKey,
    service: 's3',
    region: config.region,
    cache: new BoundedSigningKeyCache(),
    retries: 0,
  })
  if (awsClientCache.size >= AWS_CLIENT_CACHE_MAX_ENTRIES) {
    const oldest = awsClientCache.keys().next().value
    if (oldest !== undefined)
      awsClientCache.delete(oldest)
  }
  const entry: CachedAwsClientEntry = {
    accessKeyId: config.accessKeyId,
    secretAccessKey: config.secretAccessKey,
    region: config.region,
    client,
  }
  awsClientCache.set(key, entry)
  lastAwsClientEntry = entry
  return client
}

export function getS3Client(config: Config, fetcher?: Fetcher): S3Client {
  if (fetcher !== undefined)
    return new S3Client(config, fetcher)
  let client = defaultS3Clients.get(config)
  if (!client) {
    client = new S3Client(config)
    defaultS3Clients.set(config, client)
  }
  return client
}

export class S3Client {
  private readonly aws: AwsClient

  constructor(
    private readonly config: Config,
    private readonly fetcher: Fetcher = (request, init) => fetch(request, init),
    private readonly sleep: (ms: number) => Promise<void> = defaultSleep,
  ) {
    this.aws = getAwsClient(config)
  }

  /** The server's answer, whatever its status, after the retries `request.retry` allows. */
  async send(request: S3Request): Promise<Response> {
    const url = s3Url(this.config.endpoint, request.bucket, request.key, request.query)
    const mode = request.retry ?? 'idempotent'
    const retryable = mode === 'conditional' ? RETRY_CONDITIONAL : RETRY_IDEMPOTENT
    for (let attempt = 1; ; attempt++) {
      const last = attempt === ATTEMPTS
      let response: Response
      try {
        const signed = await this.aws.sign(url.toString(), {
          method: request.method,
          headers: request.headers,
          body: request.body,
        })
        // The stored bytes, not decoded by their Content-Encoding (as r2.js asks of BLOBS).
        // Never follow a redirect: it could lead outside the checked `/<bucket>/<key>`.
        response = await this.fetcher(signed, { encodeResponseBody: 'manual', redirect: 'manual' })
      }
      catch (error) {
        if (last || mode === 'conditional')
          throw error
        await this.backoff(attempt)
        continue
      }
      if (response.status >= 300 && response.status < 400) {
        await response.body?.cancel()
        throw new ShimError(502, 'UnexpectedRedirect', `The S3 server answered ${response.status}; redirects are not followed.`)
      }
      if (last || !retryable.has(response.status))
        return response
      await response.body?.cancel()
      await this.backoff(attempt)
    }
  }

  /** Like `send`, but a failed answer throws its ShimError. */
  async ok(request: S3Request): Promise<Response> {
    const response = await this.send(request)
    if (!response.ok)
      throw await fromS3Response(response)
    return response
  }

  private backoff(attempt: number): Promise<void> {
    const ceiling = BASE_DELAY_MS * 2 ** (attempt - 1)
    return this.sleep(ceiling / 2 + Math.random() * ceiling / 2)
  }
}
