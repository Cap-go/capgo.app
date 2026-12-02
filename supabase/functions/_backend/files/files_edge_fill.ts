import { FILES_EDGE_CACHE_TAG, filesEdgeAppCacheTag } from '../plugin_runtime/utils/updatesCacheTag.ts'
import { cloudlogErr } from '../utils/logging.ts'
import { decodeTusUploadStorageKey, parseAppScopedAttachmentPath } from './util.ts'

/**
 * Fills for the files_edge_cache snippet (cloudflare_workers/files_edge_cache).
 * The snippet only reads the zone cache; this worker writes the copy into that
 * same zone cache, so file size is bounded by the Cache API, not by the
 * snippet's 2 MB memory.
 */
export const FILES_SNIPPET_HEADER = 'x-capgo-files-snippet'
export const FILES_ORIGINAL_CACHE_CONTROL_HEADER = 'x-capgo-files-cache-control'
/** A file never changes at a given URL; deleting a bundle purges the app tag. */
export const FILES_EDGE_TTL_SECONDS = 30 * 86400
/** A missing file is answered from the copy briefly, so retry storms skip the worker. */
export const FILES_EDGE_NOT_FOUND_TTL_SECONDS = 300
/** Cache API objects stay under 512 MB. */
export const FILES_EDGE_MAX_BYTES = 500 * 1024 * 1024
/** Up to this size the copy is a tee; larger files are stored first, then served from the copy. */
export const FILES_EDGE_TEE_MAX_BYTES = 8 * 1024 * 1024
const READ_PREFIXES = ['/files/read/attachments/', '/private/files/read/attachments/']
// Same as FILE_READ_TRACKING_QUERY_PARAMS: they never split the byte cache.
const TRACKING_PARAMS = ['device_id', 'sg']
const CACHE_ORIGIN = 'https://capgo-files-snippet.internal'

interface EdgeCache {
  put: (key: string, response: Response) => Promise<void>
  match: (key: string) => Promise<Response | undefined>
}

interface WaitUntil {
  waitUntil: (promise: Promise<unknown>) => void
}

/** Must stay identical to filesEdgeCacheKey in the snippet. */
export function filesEdgeCacheKey(url: URL): string | null {
  if (!READ_PREFIXES.some(prefix => url.pathname.startsWith(prefix)))
    return null
  const params = new URLSearchParams(url.search)
  if (params.has('nocache'))
    return null
  for (const param of TRACKING_PARAMS)
    params.delete(param)
  params.sort()
  const search = params.toString()
  return `${CACHE_ORIGIN}/v1${url.pathname}${search ? `?${search}` : ''}`
}

function isPlainFullGet(request: Request) {
  return request.method === 'GET'
    // Per-origin CORS answers are never shared (the snippet skips them too).
    && !request.headers.has('origin')
    && !request.headers.has('range')
    && !request.headers.get('x-cli-version')?.trim()
}

/** The copy to store and its key, or null when this response must not be shared. */
export function filesEdgeFill(request: Request, response: Response, fileId: string | null, servingGateEnabled: boolean) {
  if (servingGateEnabled || !fileId || request.headers.get(FILES_SNIPPET_HEADER) !== '1' || !isPlainFullGet(request))
    return null
  if (!response.body || response.headers.has('set-cookie'))
    return null
  const length = Number(response.headers.get('content-length'))
  let ttl = FILES_EDGE_TTL_SECONDS
  if (response.status === 404)
    ttl = FILES_EDGE_NOT_FOUND_TTL_SECONDS
  else if (response.status !== 200 || !Number.isInteger(length) || length <= 0 || length > FILES_EDGE_MAX_BYTES)
    return null
  const key = filesEdgeCacheKey(new URL(request.url))
  const scope = parseAppScopedAttachmentPath(decodeTusUploadStorageKey(fileId) ?? fileId)
  if (!key || scope?.kind !== 'scoped')
    return null
  return { key, ttl, small: response.status === 404 || length <= FILES_EDGE_TEE_MAX_BYTES, status: response.status, tags: `${FILES_EDGE_CACHE_TAG},${filesEdgeAppCacheTag(scope.app_id)}` }
}

function storedHeaders(response: Response, tags: string, ttl: number) {
  const headers = new Headers(response.headers)
  const original = headers.get('cache-control')
  if (original)
    headers.set(FILES_ORIGINAL_CACHE_CONTROL_HEADER, original)
  headers.set('cache-control', `public, max-age=${ttl}`)
  headers.set('cache-tag', tags)
  return headers
}

function withoutStoredHeaders(response: Response) {
  const headers = new Headers(response.headers)
  const original = headers.get(FILES_ORIGINAL_CACHE_CONTROL_HEADER)
  headers.delete(FILES_ORIGINAL_CACHE_CONTROL_HEADER)
  headers.delete('cache-tag')
  if (original)
    headers.set('cache-control', original)
  else
    headers.delete('cache-control')
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers })
}

/**
 * Stores a shareable read in the zone cache for the snippet and returns the
 * answer for this device. Small files are teed; large ones are stored first
 * and streamed back from the copy, so worker memory stays flat. `refetch`
 * serves the device when the large copy cannot be read back.
 */
export async function storeFilesEdgeFill(
  request: Request,
  response: Response,
  fileId: string | null,
  servingGateEnabled: boolean,
  cache: EdgeCache | undefined,
  ctx: WaitUntil,
  refetch: () => Promise<Response>,
): Promise<Response> {
  const fill = cache ? filesEdgeFill(request, response, fileId, servingGateEnabled) : null
  if (!fill || !cache)
    return response
  const log = (error: unknown) => cloudlogErr({ message: 'Files edge fill failed', error: error instanceof Error ? error.message : String(error) })
  if (fill.small) {
    const [copy, client] = response.body!.tee()
    ctx.waitUntil(cache.put(fill.key, new Response(copy, { status: fill.status, headers: storedHeaders(response, fill.tags, fill.ttl) })).catch(log))
    return new Response(client, response)
  }
  try {
    await cache.put(fill.key, new Response(response.body, { status: 200, headers: storedHeaders(response, fill.tags, fill.ttl) }))
    const stored = await cache.match(fill.key)
    if (stored)
      return withoutStoredHeaders(stored)
  }
  catch (error) {
    log(error)
  }
  return refetch()
}
