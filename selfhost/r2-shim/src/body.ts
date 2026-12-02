// Reading a request body in exact-size pieces, so a large put streams through bounded buffers.

import { ShimError } from './errors'

export class BodyReader {
  private readonly reader: ReadableStreamDefaultReader<Uint8Array> | null
  private rest: Uint8Array = new Uint8Array(0)

  constructor(body: ReadableStream<Uint8Array> | null) {
    this.reader = body?.getReader() ?? null
  }

  /**
   * The next `n` bytes in one buffer. A body that ends or fails early (as r2.js fails a put whose
   * checksum doesn't match) throws, so nothing short is ever written.
   */
  async read(n: number): Promise<Uint8Array> {
    const out = new Uint8Array(n)
    let at = 0
    while (at < n) {
      if (this.rest.byteLength === 0) {
        const chunk = this.reader ? await this.reader.read() : { done: true as const, value: undefined }
        if (chunk.done)
          throw new ShimError(400, 'IncompleteBody', `The body ended after ${at} of ${n} bytes.`)
        this.rest = chunk.value
      }
      const take = Math.min(n - at, this.rest.byteLength)
      out.set(this.rest.subarray(0, take), at)
      this.rest = this.rest.subarray(take)
      at += take
    }
    return out
  }
}

/** The request's declared length, which every write needs. */
export function contentLength(request: Request): number {
  const raw = request.headers.get('content-length')
  const size = raw === null ? Number.NaN : Number(raw)
  if (!Number.isSafeInteger(size) || size < 0)
    throw new ShimError(411, 'MissingContentLength', 'A write needs a Content-Length.')
  return size
}
