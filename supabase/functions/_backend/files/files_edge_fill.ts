import { FILES_EDGE_CACHE_TAG, filesEdgeAppCacheTag } from '../plugin_runtime/utils/updatesCacheTag.ts'
import { decodeTusUploadStorageKey, parseAppScopedAttachmentPath } from './util.ts'

/**
 * Fills for the files_edge_cache snippet (cloudflare_workers/files_edge_cache).
 * The snippet asks with FILES_SNIPPET_HEADER; the worker answers with the TTL
 * and tags only when the bytes may be shared with every device of the app.
 */
export const FILES_SNIPPET_HEADER = 'x-capgo-files-snippet'
export const FILES_FILL_HEADER = 'x-capgo-files-fill'
export const FILES_FILL_TAGS_HEADER = 'x-capgo-files-fill-tags'
export const FILES_EDGE_TTL_SECONDS = 86400
/** Delta and chunk files the snippet can hold while storing (it gets 2 MB); larger ones stream from the worker. */
export const FILES_EDGE_MAX_BYTES = 1024 * 1024

function isPlainFullGet(request: Request) {
  const url = new URL(request.url)
  return request.method === 'GET'
    // Per-origin CORS answers are never shared (the snippet skips them too).
    && !request.headers.has('origin')
    && !request.headers.has('range')
    && !request.headers.get('x-cli-version')?.trim()
    && !url.searchParams.has('nocache')
}

/**
 * Adds the fill headers to a worker response the snippet may store, else
 * returns it unchanged. `servingGateEnabled`: while the serving-region gate
 * runs, every read must reach the ingress, so nothing is shared.
 */
export function withFilesEdgeFill(request: Request, response: Response, fileId: string | null, servingGateEnabled: boolean): Response {
  if (servingGateEnabled || !fileId || request.headers.get(FILES_SNIPPET_HEADER) !== '1' || !isPlainFullGet(request))
    return response
  if (response.status !== 200 || response.headers.has('set-cookie'))
    return response
  const length = Number(response.headers.get('content-length'))
  if (!Number.isInteger(length) || length <= 0 || length > FILES_EDGE_MAX_BYTES)
    return response
  const scope = parseAppScopedAttachmentPath(decodeTusUploadStorageKey(fileId) ?? fileId)
  if (scope?.kind !== 'scoped')
    return response
  const headers = new Headers(response.headers)
  headers.set(FILES_FILL_HEADER, String(FILES_EDGE_TTL_SECONDS))
  headers.set(FILES_FILL_TAGS_HEADER, `${FILES_EDGE_CACHE_TAG},${filesEdgeAppCacheTag(scope.app_id)}`)
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers })
}
