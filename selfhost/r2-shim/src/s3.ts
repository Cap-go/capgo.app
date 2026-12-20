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

const defaultSleep = (ms: number): Promise<void> => new Promise(resolve => setTimeout(resolve, ms))

export class S3Client {
  private readonly aws: AwsClient

  constructor(
    private readonly config: Config,
    private readonly fetcher: Fetcher = (request, init) => fetch(request, init),
    private readonly sleep: (ms: number) => Promise<void> = defaultSleep,
  ) {
    // aws4fetch's own retries resend any request, conditional writes included: ours decide.
    this.aws = new AwsClient({
      accessKeyId: config.accessKeyId,
      secretAccessKey: config.secretAccessKey,
      service: 's3',
      region: config.region,
      retries: 0,
    })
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
