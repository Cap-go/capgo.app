// Headers between the `bucket` service API and S3.
//
// r2.js stores the content headers as headers and its record as user metadata `x-meta-workerd-r2`.
// An object's version (which `If-Match` fences on) is its ETag without quotes: it names the bytes
// the key holds now, and S3 can fence a PUT on it.

const CONTENT_HEADERS = ['content-type', 'content-language', 'content-disposition', 'content-encoding', 'cache-control']
const SHIM_META = 'x-meta-'
const S3_META = 'x-amz-meta-'

export function unquote(etag: string | null | undefined): string {
  return (etag ?? '').replace(/^(?:W\/)?"|"$/g, '')
}

/** The S3 headers for a write: content headers, user metadata and the precondition. */
export function toS3Headers(headers: Headers, { conditions = true } = {}): Record<string, string> {
  const out: Record<string, string> = {}
  for (const [name, value] of headers) {
    if (CONTENT_HEADERS.includes(name))
      out[name] = value
    else if (name.startsWith(SHIM_META))
      out[S3_META + name.slice(SHIM_META.length)] = value
  }
  if (conditions) {
    const ifMatch = headers.get('if-match')
    if (ifMatch !== null)
      out['if-match'] = `"${unquote(ifMatch)}"`
    if (headers.get('if-none-match') === '*')
      out['if-none-match'] = '*'
  }
  return out
}

/** Whether a write is fenced on a version (and so must not be repeated blindly). */
export function isConditional(headers: Headers): boolean {
  return headers.has('if-match') || headers.has('if-none-match')
}

/** The `bucket` service headers of an S3 object answer. */
export function fromS3Headers(headers: Headers): Headers {
  const out = new Headers()
  for (const [name, value] of headers) {
    if (CONTENT_HEADERS.includes(name) || name === 'content-length' || name === 'content-range')
      out.set(name, value)
    else if (name.startsWith(S3_META))
      out.set(SHIM_META + name.slice(S3_META.length), value)
  }
  const etag = headers.get('etag')
  if (etag) {
    out.set('etag', `"${unquote(etag)}"`)
    out.set('x-version', unquote(etag))
  }
  const modified = Date.parse(headers.get('last-modified') ?? '')
  if (!Number.isNaN(modified))
    out.set('x-modified', String(modified))
  return out
}
