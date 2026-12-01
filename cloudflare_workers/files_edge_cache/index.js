// Files edge cache snippet: serves device bundle file reads from this data
// center's cache so they skip the files worker invocation. Only responses the
// worker marks as shareable (x-capgo-files-fill) are stored; everything else,
// and every miss, passes through to the worker unchanged.
//
// Rule (scripts/snippet/catalog.ts): GET /files/read/attachments/... and
// /private/files/read/attachments/... on Capgo-owned files hosts.
//
// Safety: the worker only marks a fill while the serving-region gate is off,
// for a plain full GET of an app-scoped attachment. Copies carry the
// capgo-files-v1 tags; deleting a bundle purges its app tag zone-wide through
// the updates cache purge queue ('files' scope), and the TTL bounds the rest.

const READ_PREFIXES = ['/files/read/attachments/', '/private/files/read/attachments/']
// Same as FILE_READ_TRACKING_QUERY_PARAMS: they never split the byte cache.
const TRACKING_PARAMS = ['device_id', 'sg']
const SNIPPET_HEADER = 'x-capgo-files-snippet'
const FILL_HEADER = 'x-capgo-files-fill'
const FILL_TAGS_HEADER = 'x-capgo-files-fill-tags'
const ORIGINAL_CACHE_CONTROL = 'x-capgo-files-cache-control'
const HIT_HEADER = 'x-capgo-files-edge'
// A fill is held in memory while it is stored (snippets get 2 MB), and a
// snippet may call the origin only once, so the copy is a tee of that answer.
const MAX_FILL_BYTES = 1024 * 1024
const MAX_TTL_SECONDS = 86400
const CACHE_ORIGIN = 'https://capgo-files-snippet.internal'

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

/** `stored`: the response came from this snippet's copy (its Cache-Control is the copy's TTL). */
function withoutInternalHeaders(response, stored, hit = false) {
  const headers = new Headers(response.headers)
  const original = headers.get(ORIGINAL_CACHE_CONTROL)
  headers.delete(ORIGINAL_CACHE_CONTROL)
  headers.delete(FILL_HEADER)
  headers.delete(FILL_TAGS_HEADER)
  headers.delete('cache-tag')
  if (stored) {
    if (original)
      headers.set('cache-control', original)
    else
      headers.delete('cache-control')
  }
  if (hit)
    headers.set(HIT_HEADER, 'HIT')
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers })
}

/** The fill the worker allowed, or null when this response must not be shared. */
function readFill(response) {
  if (response.status !== 200 || !response.body)
    return null
  const ttl = Number(response.headers.get(FILL_HEADER))
  const tags = response.headers.get(FILL_TAGS_HEADER)
  const length = Number(response.headers.get('content-length'))
  if (!Number.isInteger(ttl) || ttl <= 0 || !tags)
    return null
  // A body of unknown size could be a whole zip: stream it, never store it.
  if (!Number.isInteger(length) || length <= 0 || length > MAX_FILL_BYTES)
    return null
  if (response.headers.has('set-cookie'))
    return null
  return { ttl: Math.min(ttl, MAX_TTL_SECONDS), tags }
}

async function storeAndServe(key, response, fill) {
  const [copy, client] = response.body.tee()
  const headers = new Headers(response.headers)
  const original = headers.get('cache-control')
  if (original)
    headers.set(ORIGINAL_CACHE_CONTROL, original)
  headers.set('cache-control', `public, max-age=${fill.ttl}`)
  headers.set('cache-tag', fill.tags)
  headers.delete(FILL_HEADER)
  headers.delete(FILL_TAGS_HEADER)
  try {
    await caches.default.put(key, new Response(copy, { status: 200, statusText: response.statusText, headers }))
  }
  catch (error) {
    console.log(`Files edge fill failed: ${error?.message}`)
  }
  // The worker's own answer either way: a snippet cannot call the origin twice.
  return withoutInternalHeaders(new Response(client, response), false)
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
        return withoutInternalHeaders(cached, true, true)
    }
    catch {
      // A failed lookup is a miss.
    }

    const headers = new Headers(request.headers)
    headers.set(SNIPPET_HEADER, '1')
    const response = await fetch(new Request(request, { headers }))
    const fill = readFill(response)
    if (!fill)
      return withoutInternalHeaders(response, false)
    return await storeAndServe(key, response, fill)
  },
}
