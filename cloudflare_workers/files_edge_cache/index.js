// Files edge cache snippet: serves device bundle file reads from this data
// center's zone cache so they skip the files worker invocation. The worker
// writes each shareable read into that cache (files_edge_fill.ts); this
// snippet only reads it, so it never holds a file in memory. Every miss
// passes through to the worker once, marked with x-capgo-files-snippet.
//
// Rule (scripts/snippet/catalog.ts): GET /files/read/attachments/... and
// /private/files/read/attachments/... on Capgo-owned files hosts.
//
// Safety: the worker only stores a copy while the serving-region gate is off,
// for a plain full GET of an app-scoped attachment. Copies carry the
// capgo-files-v1 tags; deleting a bundle purges its app tag zone-wide through
// the updates cache purge queue ('files' scope), and the TTL bounds the rest.

const READ_PREFIXES = ['/files/read/attachments/', '/private/files/read/attachments/']
// Same as FILE_READ_TRACKING_QUERY_PARAMS: they never split the byte cache.
const TRACKING_PARAMS = ['device_id', 'sg']
const SNIPPET_HEADER = 'x-capgo-files-snippet'
const ORIGINAL_CACHE_CONTROL = 'x-capgo-files-cache-control'
const HIT_HEADER = 'x-capgo-files-edge'
const CACHE_ORIGIN = 'https://capgo-files-snippet.internal'

// Must stay identical to filesEdgeCacheKey in files_edge_fill.ts.
function filesEdgeCacheKey(url) {
  if (!READ_PREFIXES.some(prefix => url.pathname.startsWith(prefix)))
    return null
  const params = new URLSearchParams(url.search)
  // A nocache read must reach the worker (CLI and support checks).
  if (params.has('nocache'))
    return null
  for (const param of TRACKING_PARAMS)
    params.delete(param)
  params.sort()
  const search = params.toString()
  return `${CACHE_ORIGIN}/v1${url.pathname}${search ? `?${search}` : ''}`
}

// Browser reads carry Origin and get a per-origin CORS answer from the
// worker; native downloads send none, so only those use the shared copy.
function isEdgeEligible(request) {
  return request.method === 'GET'
    && !request.headers.has('origin')
    && !request.headers.has('range')
    && !request.headers.get('x-cli-version')?.trim()
}

function fromCopy(cached) {
  const headers = new Headers(cached.headers)
  const original = headers.get(ORIGINAL_CACHE_CONTROL)
  headers.delete(ORIGINAL_CACHE_CONTROL)
  headers.delete('cache-tag')
  if (original)
    headers.set('cache-control', original)
  else
    headers.delete('cache-control')
  headers.set(HIT_HEADER, 'HIT')
  return new Response(cached.body, { status: cached.status, statusText: cached.statusText, headers })
}

export default {
  async fetch(request) {
    const url = new URL(request.url)
    const key = isEdgeEligible(request) ? filesEdgeCacheKey(url) : null
    if (!key)
      return fetch(request)

    try {
      const cached = await caches.default.match(key)
      if (cached)
        return fromCopy(cached)
    }
    catch {
      // A failed lookup is a miss.
    }

    const headers = new Headers(request.headers)
    headers.set(SNIPPET_HEADER, '1')
    return fetch(new Request(request, { headers }))
  },
}
