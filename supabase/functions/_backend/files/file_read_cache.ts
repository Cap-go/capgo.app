import type { Context } from 'hono'
import { getRuntimeKey } from 'hono/adapter'
import { quickError } from '../plugin_runtime/utils/hono.ts'
import { requestServingPolicy } from '../plugin_runtime/utils/servingPolicyAdmission.ts'
import { servingRegionReaderEpoch } from '../plugin_runtime/utils/servingRegionRollout.js'
import { closeClient, getDatabaseURL, getPgClient } from '../plugin_runtime/utils/pg.ts'
import { cloudlog } from '../utils/logging.ts'

// The serving grant (servingGrant.ts SERVING_GRANT_QUERY_PARAM) is verified at
// ingress and must not split the byte caches.
export const FILE_READ_TRACKING_QUERY_PARAMS = ['device_id', 'sg'] as const
export const DELETED_FILE_CACHE_HEADER = 'x-capgo-file-deleted'
const DELETED_FILE_MARKER_ORIGIN = 'https://capgo-files-cache.internal'
const FILE_READ_CACHE_NAME = 'capgo-file-read-cache'
const FILE_READ_CACHE_ORIGINS = ['https://api.capgo.app'] as const
const FILE_READ_PATH_PREFIXES = [
  '/files/read/attachments/',
  '/private/files/read/attachments/',
  '/read/attachments/',
] as const

/** Fail-open quickly on database blips; full zip download must not wait on 10s pool connect. */
const DELETED_LOOKUP_TIMEOUT_MS = 2000
const DELETED_LOOKUP_STATEMENT_TIMEOUT = `${DELETED_LOOKUP_TIMEOUT_MS}ms`
// Open the transaction and bound it in one round trip. If the deadline abandons
// the lookup after BEGIN (the request can end before COMMIT runs), PostgreSQL
// ends the idle transaction instead of pinning the Hyperdrive origin connection.
const DELETED_LOOKUP_BEGIN = `BEGIN READ ONLY; SET LOCAL statement_timeout = '${DELETED_LOOKUP_STATEMENT_TIMEOUT}'; SET LOCAL idle_in_transaction_session_timeout = '${DELETED_LOOKUP_STATEMENT_TIMEOUT}'`
const DELETED_LOOKUP_TIMEOUT_ERROR = 'deleted lookup timeout'
const DELETED_LOOKUP_SQL = `
  SELECT deleted, deleted_at
  FROM public.app_versions
  WHERE r2_path = $1
    AND (COALESCE(deleted, false) = true OR deleted_at IS NOT NULL)
  LIMIT 1
`

export function isVersionDeleted(row: { deleted?: boolean | null, deleted_at?: string | Date | null } | null | undefined): boolean {
  if (!row)
    return false
  return row.deleted === true || row.deleted_at != null
}

export function getAttachmentFileIdFromReadPath(pathname: string): string | null {
  for (const prefix of FILE_READ_PATH_PREFIXES) {
    if (pathname.startsWith(prefix)) {
      const fileId = pathname.slice(prefix.length)
      return fileId || null
    }
  }
  return null
}

export function buildFileReadCacheRequest(request: Request): Request {
  const cacheUrl = new URL(request.url)
  for (const queryParam of FILE_READ_TRACKING_QUERY_PARAMS) {
    cacheUrl.searchParams.delete(queryParam)
  }
  cacheUrl.searchParams.set('range', request.headers.get('range') || '')
  cacheUrl.searchParams.sort()
  return new Request(cacheUrl, request)
}

export function buildDeletedFileMarkerRequest(fileId: string): Request {
  return new Request(`${DELETED_FILE_MARKER_ORIGIN}/deleted/${encodeURIComponent(fileId)}`)
}

function normalizeSearch(url: URL, ignoredParams: readonly string[] = []): string {
  const searchParams = new URLSearchParams(url.search)
  for (const param of ignoredParams) {
    searchParams.delete(param)
  }
  searchParams.sort()
  const search = searchParams.toString()
  return search ? `?${search}` : ''
}

export function buildWorkersFileCacheKey(pathname: string, search = ''): string {
  const url = new URL(`https://capgo-files-cache.internal${pathname}${search}`)
  return `/files-cache${pathname}${normalizeSearch(url, FILE_READ_TRACKING_QUERY_PARAMS)}`
}

type CacheLike = Cache & {
  default?: Cache
  open?: (cacheName: string) => Promise<Cache>
}

let fileReadCachePromise: Promise<Cache | null> | null = null

async function resolveFileReadCache(): Promise<Cache | null> {
  if (typeof caches === 'undefined')
    return null

  const cacheStorage = caches as unknown as CacheLike
  if (getRuntimeKey() === 'workerd' && cacheStorage.default)
    return cacheStorage.default

  if (typeof cacheStorage.open === 'function') {
    try {
      return await cacheStorage.open(FILE_READ_CACHE_NAME)
    }
    catch {
      return null
    }
  }

  return null
}

export async function getFileReadCache(): Promise<Cache | null> {
  fileReadCachePromise ??= resolveFileReadCache()
  return fileReadCachePromise
}

export async function hasDeletedFileMarker(fileId: string): Promise<boolean> {
  const cache = await getFileReadCache()
  if (!cache?.match)
    return false

  try {
    const cached = await cache.match(buildDeletedFileMarkerRequest(fileId))
    return cached != null
  }
  catch {
    return false
  }
}

export async function markFileDeletedInCache(fileId: string): Promise<void> {
  const cache = await getFileReadCache()
  if (!cache?.put)
    return

  await cache.put(buildDeletedFileMarkerRequest(fileId), new Response('deleted', {
    status: 404,
    headers: {
      'Cache-Control': 'public, max-age=31536000',
      [DELETED_FILE_CACHE_HEADER]: '1',
    },
  }))
}

function buildFileReadCacheRequestsForPath(fileId: string, checksum?: string | null): Request[] {
  const identityParamSets: Array<Record<string, string>> = [{}]
  if (checksum)
    identityParamSets.push({ key: checksum })

  return FILE_READ_CACHE_ORIGINS.flatMap(origin =>
    FILE_READ_PATH_PREFIXES.flatMap((prefix) => {
      return identityParamSets.map((identityParams) => {
        const url = new URL(`${prefix}${fileId}`, origin)
        for (const [key, value] of Object.entries(identityParams))
          url.searchParams.set(key, value)
        url.searchParams.set('range', '')
        url.searchParams.sort()
        return new Request(url)
      })
    }),
  )
}

function buildWorkersFileCacheRequests(fileId: string, checksum?: string | null): Request[] {
  const searchVariants = ['']
  if (checksum)
    searchVariants.push(`?key=${encodeURIComponent(checksum)}`)

  return FILE_READ_PATH_PREFIXES
    .filter(prefix => prefix.startsWith('/files/') || prefix.startsWith('/private/'))
    .flatMap(prefix =>
      searchVariants.map(search =>
        new Request(`${DELETED_FILE_MARKER_ORIGIN}${buildWorkersFileCacheKey(`${prefix}${fileId}`, search)}`),
      ),
    )
}

// Per-DC cache delete/marker calls are best-effort accelerators. The globally durable
// deletion gate is isAttachmentVersionDeleted's indexed lookup on app_versions.r2_path
// (deleted/deleted_at), which the serve path checks before returning cached bytes or
// restoring to R2 (see files.ts cache-hit guard). Workers CachedFiles also short-circuits on the local deleted marker.
// Checksum is required so key=checksum cache variants are purged alongside path-only entries.
export async function purgeFileReadCache(fileId: string, checksum?: string | null): Promise<void> {
  await markFileDeletedInCache(fileId)

  const cache = await getFileReadCache()
  if (!cache || typeof cache.delete !== 'function')
    return

  const requests = [
    ...buildFileReadCacheRequestsForPath(fileId, checksum),
    ...buildWorkersFileCacheRequests(fileId, checksum),
  ]
  await Promise.all(requests.map(request => cache.delete(request).catch(() => false)))
}

const attachmentDeletedLookupByRequest = new WeakMap<Context, Map<string, Promise<boolean>>>()

function raceWithDeadline<T>(deadlineMs: number, operation: Promise<T>): Promise<T> {
  const remaining = Math.max(0, deadlineMs - Date.now())
  let timer: ReturnType<typeof setTimeout> | undefined
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error(DELETED_LOOKUP_TIMEOUT_ERROR)), remaining)
  })
  return Promise.race([operation, timeout]).finally(() => {
    if (timer !== undefined)
      clearTimeout(timer)
  })
}

function closeLatePgClient(c: Context, clientPromise: Promise<Awaited<ReturnType<typeof getPgClient>>>) {
  void clientPromise
    .then((client) => {
      closeClient(c, client)
    })
    .catch(() => {})
}

/** Deletion evidence comes from a regional replica (enforcing builds with a serving policy). */
function usesReplicaDeletionEvidence(c: Context) {
  return Boolean(servingRegionReaderEpoch && requestServingPolicy(c))
}

/**
 * Restoring a cached file to R2 needs deletion evidence that cannot lag a
 * committed deletion. Replica evidence can, so it only gates serving.
 */
export function deletionEvidenceAllowsRestore(c: Context) {
  return !usesReplicaDeletionEvidence(c)
}

async function lookupAttachmentVersionDeleted(c: Context, fileId: string): Promise<boolean> {
  const deadlineMs = Date.now() + DELETED_LOOKUP_TIMEOUT_MS
  const useReplica = usesReplicaDeletionEvidence(c)
  if (useReplica) {
    c.set('requireReadReplica', true)
    // Files workers have no regional identity. Prefer EU only when it is allowed;
    // the existing selector still fences subsets to their allowed healthy bindings.
    // Route/configuration failures are not transient lookup errors. Validate
    // outside the fail-open catch, before any DB client or cached bytes.
    try {
      getDatabaseURL(c, true, 'EU')
    }
    catch {
      throw quickError(503, 'serving_region_unavailable', 'File deletion evidence temporarily unavailable')
    }
  }
  const clientPromise = useReplica ? getPgClient(c, true, 'EU') : getPgClient(c, false)
  let pgClient: Awaited<ReturnType<typeof getPgClient>> | undefined
  try {
    pgClient = await raceWithDeadline(deadlineMs, clientPromise)
    // Run as a single standalone SELECT (no BEGIN/COMMIT transaction wrapper)
    // so Hyperdrive can cache the lookup and avoid 2 extra round-trips.
    // raceWithDeadline bounds wait time and fails open on error/timeout.
    const result = await raceWithDeadline(
      deadlineMs,
      pgClient.query<{ deleted: boolean | null, deleted_at: string | null }>(DELETED_LOOKUP_SQL, [fileId]),
    )
    return result.rows.length > 0
  }
  catch (error) {
    if (!pgClient)
      closeLatePgClient(c, clientPromise)
    cloudlog({
      requestId: c.get('requestId'),
      message: 'isAttachmentVersionDeleted lookup failed, failing open',
      fileId,
      error: error instanceof Error ? error.message : String(error),
    })
    return false
  }
  finally {
    if (pgClient)
      closeClient(c, pgClient)
  }
}

/**
 * Uncached primary lookup used only before restoring a cached .zip back to R2
 * when the object is missing from R2. Unlike the hot serving check, restore
 * must not rely on Hyperdrive's query cache or fail open, otherwise a recently
 * deleted bundle could be written back to R2.
 */
export async function isAttachmentVersionDeletedForRestore(c: Context, fileId: string): Promise<boolean> {
  if (!fileId.endsWith('.zip'))
    return false

  if (!deletionEvidenceAllowsRestore(c))
    return true

  if (await hasDeletedFileMarker(fileId))
    return true

  const deadlineMs = Date.now() + DELETED_LOOKUP_TIMEOUT_MS
  const clientPromise = getPgClient(c, false)
  let pgClient: Awaited<ReturnType<typeof getPgClient>> | undefined
  try {
    pgClient = await raceWithDeadline(deadlineMs, clientPromise)
    const result = await raceWithDeadline(deadlineMs, (async () => {
      try {
        // Inside try: if the batch fails after BEGIN ran, the catch still rolls it back.
        // The explicit transaction bypasses Hyperdrive's query cache so restore never
        // resurrects a bundle deleted within the cache TTL.
        await pgClient!.query(DELETED_LOOKUP_BEGIN)
        const queryResult = await pgClient!.query<{ deleted: boolean | null, deleted_at: string | null }>(
          DELETED_LOOKUP_SQL,
          [fileId],
        )
        await pgClient!.query('COMMIT')
        return queryResult
      }
      catch (error) {
        await pgClient!.query('ROLLBACK').catch(() => {})
        throw error
      }
    })())
    return result.rows.length > 0
  }
  catch (error) {
    if (!pgClient)
      closeLatePgClient(c, clientPromise)
    cloudlog({
      requestId: c.get('requestId'),
      message: 'isAttachmentVersionDeletedForRestore lookup failed, skipping restore',
      fileId,
      error: error instanceof Error ? error.message : String(error),
    })
    return true
  }
  finally {
    if (pgClient)
      closeClient(c, pgClient)
  }
}

export async function isAttachmentVersionDeleted(c: Context, fileId: string): Promise<boolean> {
  // app_versions.r2_path only tracks bundle zip objects, not arbitrary delta attachment uploads.
  if (!fileId.endsWith('.zip'))
    return false

  if (await hasDeletedFileMarker(fileId))
    return true

  let perRequest = attachmentDeletedLookupByRequest.get(c)
  if (!perRequest) {
    perRequest = new Map()
    attachmentDeletedLookupByRequest.set(c, perRequest)
  }

  let pending = perRequest.get(fileId)
  if (!pending) {
    pending = lookupAttachmentVersionDeleted(c, fileId)
    perRequest.set(fileId, pending)
  }
  return pending
}

export const fileReadCacheTestUtils = {
  buildFileReadCacheRequest,
  buildDeletedFileMarkerRequest,
  buildWorkersFileCacheKey,
  getAttachmentFileIdFromReadPath,
  isVersionDeleted,
  DELETED_LOOKUP_TIMEOUT_MS,
  DELETED_LOOKUP_BEGIN,
}
