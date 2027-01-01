import type { Context } from 'hono'
import type { MiddlewareKeyVariables } from '../utils/hono.ts'
import type { PgClient } from '../utils/pg.ts'
import type { RetryableResult } from '../utils/retry.ts'
import type { StorageSizeDiagnostics } from '../utils/s3.ts'
import type { Database } from '../utils/supabase.types.ts'
import { Hono } from 'hono/tiny'
import { BRES, middlewareAPISecret, quickError, simpleError, triggerValidator } from '../utils/hono.ts'
import { cloudlog, cloudlogErr, serializeError } from '../utils/logging.ts'
import { getManifestStorageCandidateKeys } from '../utils/manifest_encoding.ts'
import * as manifestSizeBudget from '../utils/manifest_size_lookup_budget.ts'
import { closeClient, getPgClient } from '../utils/pg.ts'
import { isTransientDatabaseError } from '../utils/pg_errors.ts'
import { isRetryablePostgrestResult, retryWithBackoff } from '../utils/retry.ts'
import { isManifestStorageObjectDefinitelyMissing, s3 } from '../utils/s3.ts'
import { getEnv } from '../utils/utils.ts'
import { getDeltaFileSizeAndPath, updateDeltaFileSize as updateDeltaFileSizeQuery } from './queries.generated.ts'

const SIZE_RETRY_ATTEMPTS = 4
const SIZE_RETRY_DELAY_MS = 500
const MANIFEST_UPDATE_RETRY_ATTEMPTS = 3
const MANIFEST_UPDATE_RETRY_DELAY_MS = 300
/** Cloudflare Workers caps simultaneous open connections (including R2 head()) at 6 per request. */
const R2_SIZE_LOOKUP_CONCURRENCY = 6
/** List a shared prefix once a group has enough unsized keys that HEAD-per-key loses to paging. */
const R2_SIZE_LIST_MIN_KEYS = 16
const R2_SIZE_LIST_PAGE_SIZE = 1_000
/** Bound listing so a huge historical prefix cannot scan unbounded pages before HEAD fallback. */
const R2_SIZE_LIST_PAGE_BUDGET = 50
const PG_BIGINT_MIN = -9223372036854775808n
const PG_BIGINT_MAX = 9223372036854775807n

export interface QueueLogMetadata {
  queueName: string | null
  queueMsgId: string | null
  queueReadCount: string | null
  cfId: string | null
}

function getQueueLogMetadata(c: Context): QueueLogMetadata {
  return {
    queueName: c.req.header('x-capgo-queue-name') ?? null,
    queueMsgId: c.req.header('x-capgo-queue-msg-id') ?? null,
    queueReadCount: c.req.header('x-capgo-queue-read-count') ?? null,
    cfId: c.req.header('x-capgo-cf-id') ?? null,
  }
}

export interface ManifestSizeLookupRetryResult {
  attempts: number
  diagnostics?: StorageSizeDiagnostics
  lastError?: unknown
  spentSubrequests: number
}

type R2HeadBucket = Pick<R2Bucket, 'head'>
type R2ListBucket = Pick<R2Bucket, 'head' | 'list'>

interface ListedR2Size {
  size: number
  uploaded?: Date
}

function getAttachmentBucket(c: Context): R2HeadBucket | null {
  const bucket = (c.env as { ATTACHMENT_BUCKET?: unknown } | undefined)?.ATTACHMENT_BUCKET
  if (bucket && typeof (bucket as { head?: unknown }).head === 'function')
    return bucket as R2HeadBucket
  return null
}

function getAttachmentListBucket(c: Context): R2ListBucket | null {
  const bucket = getAttachmentBucket(c)
  if (bucket && typeof (bucket as { list?: unknown }).list === 'function')
    return bucket as R2ListBucket
  return null
}

/** Shared folder prefix for delta objects; null when the key is not under `/delta/`. */
function manifestDeltaListPrefix(s3Path: string): string | null {
  const marker = '/delta/'
  const idx = s3Path.indexOf(marker)
  if (idx < 0)
    return null
  return s3Path.slice(0, idx + marker.length)
}

function diagnosticsFromListedR2Object(
  c: Context,
  fileId: string,
  listed: ListedR2Size,
): StorageSizeDiagnostics {
  const candidateKeys = getManifestStorageCandidateKeys(fileId)
  const size = Number.isFinite(listed.size) && listed.size > 0 ? listed.size : 0
  const lastModified = listed.uploaded instanceof Date && Number.isFinite(listed.uploaded.getTime())
    ? listed.uploaded.toISOString()
    : undefined
  return {
    bucket: getEnv(c, 'S3_BUCKET') || 'ATTACHMENT_BUCKET',
    candidateKeys,
    candidates: [{
      fileId,
      finalSize: size,
      head: { lastModified, rawSize: listed.size, size, success: true },
      usedFallback: false,
    }],
    endpoint: 'r2://ATTACHMENT_BUCKET',
    fileId,
    lastModified: lastModified ?? null,
    selectedCandidateKey: fileId,
    size,
  }
}

/**
 * Fill sizes for exact keys by listing each shared `/delta/` prefix in pages of 1,000.
 * Hits with size > 0 skip HEAD. Misses, size 0, truncated leftovers, and list errors
 * stay on the existing HEAD path, which still tries getManifestStorageCandidateKeys.
 */
async function prefetchR2SizesByPrefix(
  c: Context,
  bucket: R2ListBucket,
  s3Paths: string[],
  limitIo: IoLimiter,
): Promise<Map<string, ListedR2Size>> {
  const found = new Map<string, ListedR2Size>()
  const groups = new Map<string, string[]>()
  for (const s3Path of s3Paths) {
    const prefix = manifestDeltaListPrefix(s3Path)
    if (!prefix)
      continue
    const group = groups.get(prefix)
    if (group)
      group.push(s3Path)
    else
      groups.set(prefix, [s3Path])
  }

  const listGroups = [...groups.entries()].filter(([, paths]) => paths.length >= R2_SIZE_LIST_MIN_KEYS)
  if (listGroups.length === 0)
    return found

  await Promise.all(listGroups.map(([prefix, paths]) => limitIo(() => listWantedPrefixSizes(c, bucket, prefix, paths, found))))

  cloudlog({
    requestId: c.get('requestId'),
    message: 'on_manifest_create listed R2 sizes by prefix',
    prefixes: listGroups.length,
    listedHits: found.size,
    uniquePaths: s3Paths.length,
  })
  return found
}

function foundCountFor(wanted: Set<string>, found: Map<string, ListedR2Size>): number {
  let count = 0
  for (const key of wanted) {
    if (found.has(key))
      count += 1
  }
  return count
}

function listedObjectSize(object: { size?: unknown }): number {
  return typeof object.size === 'number' && Number.isFinite(object.size) && object.size > 0 ? object.size : 0
}

function recordListedHits(
  wanted: Set<string>,
  found: Map<string, ListedR2Size>,
  objects: Array<{ key: string, size?: unknown, uploaded?: Date }> | undefined,
) {
  for (const object of objects ?? []) {
    if (!wanted.has(object.key))
      continue
    const size = listedObjectSize(object)
    if (size <= 0)
      continue
    found.set(object.key, {
      size,
      uploaded: object.uploaded instanceof Date ? object.uploaded : undefined,
    })
  }
}

async function listWantedPrefixSizes(
  c: Context,
  bucket: R2ListBucket,
  prefix: string,
  paths: string[],
  found: Map<string, ListedR2Size>,
) {
  const wanted = new Set(paths)
  let cursor: string | undefined
  let pages = 0
  try {
    while (true) {
      const remaining = wanted.size - foundCountFor(wanted, found)
      // A page must not cost more than the HEAD rounds it replaces, so historical-object-heavy
      // prefixes fall back to bounded-concurrency HEAD after a few pages instead of 50.
      if (remaining <= 0 || pages >= Math.min(R2_SIZE_LIST_PAGE_BUDGET, Math.ceil(remaining / R2_SIZE_LOOKUP_CONCURRENCY)))
        break
      const listed = await bucket.list({
        prefix,
        limit: R2_SIZE_LIST_PAGE_SIZE,
        cursor,
      })
      pages += 1
      recordListedHits(wanted, found, listed.objects)
      if (!listed.truncated || !listed.cursor)
        break
      cursor = listed.cursor
    }
  }
  catch (error) {
    cloudlogErr({
      requestId: c.get('requestId'),
      message: 'on_manifest_create R2 list failed, falling back to HEAD',
      prefix,
      pages,
      error: serializeR2BindingError(error),
    })
  }
}

function serializeR2BindingError(error: unknown) {
  const serialized = serializeError(error)
  const status = error && typeof error === 'object'
    ? ((error as { status?: unknown, statusCode?: unknown, code?: unknown }).status
      ?? (error as { statusCode?: unknown }).statusCode
      ?? (error as { code?: unknown }).code)
    : undefined

  return {
    ...serialized,
    status,
  }
}

async function getR2BucketSizeDiagnostics(
  c: Context,
  bucket: R2HeadBucket,
  fileId: string,
): Promise<StorageSizeDiagnostics> {
  const candidateKeys = getManifestStorageCandidateKeys(fileId)
  const bucketName = getEnv(c, 'S3_BUCKET') || 'ATTACHMENT_BUCKET'
  const diagnostics: StorageSizeDiagnostics = {
    bucket: bucketName,
    candidateKeys,
    candidates: [],
    endpoint: 'r2://ATTACHMENT_BUCKET',
    fileId,
    selectedCandidateKey: null,
    size: 0,
  }

  for (const candidateKey of candidateKeys) {
    try {
      const object = await bucket.head(candidateKey)
      if (!object) {
        diagnostics.candidates.push({
          fileId: candidateKey,
          finalSize: 0,
          head: {
            error: {
              cause: undefined,
              message: 'R2 object not found',
              name: 'NotFound',
              stack: undefined,
              status: 404,
            },
            size: 0,
            success: false,
          },
          usedFallback: false,
        })
        continue
      }

      const size = Number.isFinite(object.size) && object.size > 0 ? object.size : 0
      const lastModified = object.uploaded instanceof Date && Number.isFinite(object.uploaded.getTime())
        ? object.uploaded.toISOString()
        : undefined
      diagnostics.candidates.push({
        fileId: candidateKey,
        finalSize: size,
        head: { lastModified, rawSize: object.size, size, success: true },
        usedFallback: false,
      })

      if (size > 0) {
        diagnostics.selectedCandidateKey = candidateKey
        diagnostics.size = size
        diagnostics.lastModified = lastModified ?? null
        if (candidateKey !== fileId) {
          cloudlog({
            requestId: c.get('requestId'),
            message: 'getSize recovered from manifest storage candidate',
            fileId,
            candidateKey,
            candidateKeys,
            size,
            source: 'r2_binding',
          })
        }
        return diagnostics
      }
    }
    catch (error) {
      const storageError = serializeR2BindingError(error)
      diagnostics.candidates.push({
        fileId: candidateKey,
        finalSize: 0,
        head: { error: storageError, size: 0, success: false },
        usedFallback: false,
      })
      cloudlogErr({
        requestId: c.get('requestId'),
        message: 'getSize r2 binding head failed',
        fileId: candidateKey,
        error: storageError,
        bucket: bucketName,
      })
    }
  }

  cloudlogErr({
    requestId: c.get('requestId'),
    message: 'getSize exhausted storage candidates',
    ...diagnostics,
  })
  return diagnostics
}

export async function runManifestSizeLookupWithBudget(
  c: Context,
  candidateCount: number,
  lookupSize: (ctx: Context) => Promise<StorageSizeDiagnostics>,
  retryDelayMs = SIZE_RETRY_DELAY_MS,
): Promise<ManifestSizeLookupRetryResult> {
  const perMessageBudget = c.get('manifestSizeLookupSubrequestBudgetPerMessage') as number | undefined
  const effectiveCandidateCount = Math.max(1, Math.min(candidateCount, manifestSizeBudget.MANIFEST_SIZE_MAX_CANDIDATE_KEYS))
  const attemptsCap = perMessageBudget === undefined
    ? SIZE_RETRY_ATTEMPTS
    : manifestSizeBudget.maxManifestSizeLookupAttemptsForBudget(perMessageBudget, effectiveCandidateCount, SIZE_RETRY_ATTEMPTS)
  const perAttemptWorstCase = manifestSizeBudget.worstCaseSubrequestsPerAttemptForCandidateCount(effectiveCandidateCount)
  let spentSubrequests = 0

  const { result, lastError, attempts } = await retryWithBackoff(
    () => lookupSize(c),
    {
      attempts: attemptsCap,
      baseDelayMs: retryDelayMs,
      shouldRetry: (diagnostics) => {
        spentSubrequests += manifestSizeBudget.estimateManifestSizeLookupSubrequests(diagnostics)
        if (diagnostics.size > 0)
          return false
        if (isManifestStorageObjectDefinitelyMissing(diagnostics))
          return false
        if (perMessageBudget !== undefined
          && spentSubrequests + perAttemptWorstCase > perMessageBudget)
          return false
        return diagnostics.size <= 0
      },
    },
  )

  return { attempts, diagnostics: result, lastError, spentSubrequests }
}

type IoLimiter = <T>(operation: () => Promise<T>) => Promise<T>

function createIoLimiter(limit: number): IoLimiter {
  const maxConcurrent = Math.max(1, Math.trunc(limit))
  let active = 0
  const waiting: Array<() => void> = []

  return async <T>(operation: () => Promise<T>): Promise<T> => {
    if (active >= maxConcurrent) {
      await new Promise<void>((resolve) => {
        waiting.push(resolve)
      })
    }
    else {
      active += 1
    }
    try {
      return await operation()
    }
    finally {
      const next = waiting.shift()
      if (next)
        next()
      else
        active -= 1
    }
  }
}

async function getManifestSizeWithRetry(
  c: Context,
  s3Path: string,
  retryDelayMs = SIZE_RETRY_DELAY_MS,
  limitIo?: IoLimiter,
): Promise<ManifestSizeLookupRetryResult> {
  const candidateCount = manifestSizeBudget.manifestStorageCandidateCount(s3Path)
  const attachmentBucket = getAttachmentBucket(c)
  const runLookup = attachmentBucket
    ? (lookupCtx: Context) => getR2BucketSizeDiagnostics(lookupCtx, attachmentBucket, s3Path)
    : (lookupCtx: Context) => s3.getSizeDiagnostics(lookupCtx, s3Path)
  return runManifestSizeLookupWithBudget(
    c,
    candidateCount,
    limitIo ? lookupCtx => limitIo(() => runLookup(lookupCtx)) : runLookup,
    retryDelayMs,
  )
}

async function runManifestUpdateWithRetry(
  c: Context,
  operation: () => Promise<RetryableResult>,
): Promise<void> {
  const { result, lastError, attempts } = await retryWithBackoff(async () => {
    try {
      return await operation()
    }
    catch (error) {
      return { error }
    }
  }, {
    attempts: MANIFEST_UPDATE_RETRY_ATTEMPTS,
    baseDelayMs: MANIFEST_UPDATE_RETRY_DELAY_MS,
    shouldRetry: result => isRetryablePostgrestResult(result) || isTransientDatabaseError(result?.error),
  })

  if (!result) {
    throw new Error('update_manifest_file_size returned no result')
  }

  if (attempts > 1) {
    cloudlog({
      requestId: c.get('requestId'),
      message: 'on_manifest_create update retried',
      attempts,
      hadError: Boolean(result.error || lastError),
    })
  }

  if (lastError || result.error) {
    throw result.error ?? lastError
  }

  if (typeof result.status === 'number' && result.status >= 400) {
    throw new Error(`update_manifest_file_size failed with status ${result.status}`)
  }
}

/**
 * Size lookups queued for legacy public.manifest rows before the cutover:
 * those ids no longer exist (public.manifest is now a view over delta_files),
 * and the cutover queued delta_files lookups for every unsized file instead.
 */
export function skipLegacyManifestSize(c: Context, record: { id?: number | null }, queue = getQueueLogMetadata(c)) {
  cloudlog({ requestId: c.get('requestId'), message: 'legacy manifest size lookup skipped', id: record.id, queue })
  return c.json(BRES)
}

type DeltaFileRecord = Database['public']['Tables']['delta_files']['Row']

function isDeltaFileRecord(record: object): record is DeltaFileRecord {
  return 'entry_key' in record || 'path_key' in record
}

export interface DeltaFileBatchItem {
  record: DeltaFileRecord
  queue: QueueLogMetadata
}

export type DeltaFileBatchOutcome
  = | { ok: true, response: Response }
    | { ok: false, error: unknown }

export interface UpdateDeltaFileSizesBatchOptions {
  sizeLookupConcurrency?: number
  sizeRetryDelayMs?: number
}

interface SelectedDeltaFileRow {
  id: number | string
  file_size: number | string
  s3_path: string | null
}

function captureError(fn: () => never): unknown {
  try {
    fn()
  }
  catch (error) {
    return error
  }
}

function normalizeDeltaFileId(rawId: unknown): number | string | null {
  if (typeof rawId === 'number')
    return Number.isSafeInteger(rawId) && rawId !== 0 ? rawId : null
  if (typeof rawId === 'string') {
    const trimmed = rawId.trim()
    if (!/^-?\d+$/.test(trimmed) || trimmed === '0')
      return null
    const parsed = BigInt(trimmed)
    return parsed >= PG_BIGINT_MIN && parsed <= PG_BIGINT_MAX && parsed !== 0n ? trimmed : null
  }
  return null
}

/**
 * Batch-updates unsized `delta_files` rows on one DB connection:
 * 1 batched `SELECT ... WHERE id = ANY($1::bigint[])`, R2 prefix `list()` when a
 * group has many unsized keys (HEAD fallback otherwise), and 1 batched
 * `UPDATE ... FROM unnest(...)`. Preserves per-item ack/retry/error semantics.
 */
export async function updateDeltaFileSizesBatch(
  c: Context,
  items: DeltaFileBatchItem[],
  db?: PgClient,
  options: UpdateDeltaFileSizesBatchOptions = {},
): Promise<DeltaFileBatchOutcome[]> {
  if (items.length === 0)
    return []

  const outcomes: Array<DeltaFileBatchOutcome | undefined> = Array.from({ length: items.length })
  const validItems: Array<{ index: number, id: number | string, idKey: string, item: DeltaFileBatchItem }> = []
  const uniqueIdsByKey = new Map<string, number | string>()

  for (let i = 0; i < items.length; i++) {
    const item = items[i]!
    const rawId = item.record?.id
    if (!rawId) {
      outcomes[i] = {
        ok: false,
        error: captureError(() => simpleError('no_s3_path', 'No s3 path', { record: item.record })),
      }
      continue
    }
    const normalizedId = normalizeDeltaFileId(rawId)
    if (normalizedId === null) {
      outcomes[i] = {
        ok: false,
        error: captureError(() => simpleError('delta_file_read_failed', 'Failed to read delta file', { id: rawId })),
      }
      continue
    }
    const idKey = String(normalizedId)
    uniqueIdsByKey.set(idKey, normalizedId)
    validItems.push({ index: i, id: normalizedId, idKey, item })
  }

  if (validItems.length === 0)
    return outcomes as DeltaFileBatchOutcome[]

  const ownsPg = !db
  const pg = db ?? await getPgClient(c)
  try {
    let rowsById: Map<string, SelectedDeltaFileRow>
    try {
      const selectedRows = await getDeltaFileSizeAndPath.run(pg, {
        ids: [...uniqueIdsByKey.values()],
      })
      rowsById = new Map(selectedRows.map(row => [String(row.id), {
        id: Number(row.id),
        file_size: Number(row.file_size),
        s3_path: row.s3_path,
      }]))
    }
    catch (currentError) {
      for (const entry of validItems) {
        outcomes[entry.index] = {
          ok: false,
          error: captureError(() => simpleError('delta_file_read_failed', 'Failed to read delta file', { id: entry.item.record.id }, currentError)),
        }
      }
      return outcomes as DeltaFileBatchOutcome[]
    }

    const pendingLookups: Array<{ index: number, id: number | string, idKey: string, s3Path: string, item: DeltaFileBatchItem }> = []
    const uniqueS3Paths: string[] = []
    const seenS3Paths = new Set<string>()

    for (const entry of validItems) {
      const current = rowsById.get(entry.idKey)
      if (!current || Number(current.file_size) > 0) {
        cloudlog({ requestId: c.get('requestId'), message: 'delta file gone or already sized', id: entry.item.record.id, queue: entry.item.queue })
        outcomes[entry.index] = { ok: true, response: c.json(BRES) }
        continue
      }

      // The queued record may predate the row's compaction: read the path from the row.
      const s3Path = current.s3_path
      if (!s3Path) {
        outcomes[entry.index] = {
          ok: false,
          error: captureError(() => simpleError('no_s3_path', 'No s3 path', { record: entry.item.record })),
        }
        continue
      }

      pendingLookups.push({ ...entry, s3Path })
      if (!seenS3Paths.has(s3Path)) {
        seenS3Paths.add(s3Path)
        uniqueS3Paths.push(s3Path)
      }
    }

    if (pendingLookups.length === 0)
      return outcomes as DeltaFileBatchOutcome[]

    const lookupConcurrency = options.sizeLookupConcurrency ?? R2_SIZE_LOOKUP_CONCURRENCY
    const retryDelayMs = options.sizeRetryDelayMs ?? SIZE_RETRY_DELAY_MS
    // Cap only active storage I/O calls at lookupConcurrency so retry backoff sleeps
    // happen outside the semaphore instead of holding slots across failing chunks.
    const ioLimiter = createIoLimiter(lookupConcurrency)
    const listBucket = getAttachmentListBucket(c)
    const listedSizes = listBucket
      ? await prefetchR2SizesByPrefix(c, listBucket, uniqueS3Paths, ioLimiter)
      : new Map<string, ListedR2Size>()
    const lookupResults = await Promise.all(
      uniqueS3Paths.map((s3Path) => {
        const listed = listedSizes.get(s3Path)
        if (listed && listed.size > 0) {
          return Promise.resolve({
            attempts: 1,
            diagnostics: diagnosticsFromListedR2Object(c, s3Path, listed),
            spentSubrequests: 0,
          } satisfies ManifestSizeLookupRetryResult)
        }
        return getManifestSizeWithRetry(c, s3Path, retryDelayMs, ioLimiter)
      }),
    )
    const lookupByPath = new Map<string, ManifestSizeLookupRetryResult>(
      uniqueS3Paths.map((s3Path, idx) => [s3Path, lookupResults[idx]!]),
    )

    const pendingDbUpdates: Array<{ index: number, id: number | string, idKey: string, s3Path: string, size: number, attempts: number, item: DeltaFileBatchItem }> = []
    const uniqueUpdatesById = new Map<string, { id: number | string, size: number }>()

    for (const entry of pendingLookups) {
      const { diagnostics, lastError, attempts } = lookupByPath.get(entry.s3Path)!
      const rawSize = diagnostics?.size ?? 0
      const size = Number.isSafeInteger(rawSize) && rawSize > 0 ? rawSize : 0

      if (size <= 0) {
        if (diagnostics && isManifestStorageObjectDefinitelyMissing(diagnostics)) {
          cloudlogErr({
            requestId: c.get('requestId'),
            message: 'delta file storage object missing, acking queue without file_size',
            id: entry.item.record.id,
            s3_path: entry.s3Path,
            attempts,
            queue: entry.item.queue,
            storageDiagnostics: diagnostics,
          })
          outcomes[entry.index] = { ok: true, response: c.json(BRES) }
          continue
        }
        cloudlogErr({
          requestId: c.get('requestId'),
          message: 'delta file getSize returned 0 after retries',
          id: entry.item.record.id,
          s3_path: entry.s3Path,
          attempts,
          queue: entry.item.queue,
          error: lastError,
          storageDiagnostics: diagnostics,
        })
        // Non-2xx keeps only this message under the queue retry budget.
        outcomes[entry.index] = {
          ok: false,
          error: captureError(() => quickError(
            503,
            'manifest_size_not_found',
            'Manifest file size metadata was not found',
            { attempts, id: entry.item.record.id, queue: entry.item.queue, s3_path: entry.s3Path, storageDiagnostics: diagnostics },
            lastError,
            { alert: false },
          )),
        }
        continue
      }

      pendingDbUpdates.push({ ...entry, size, attempts })
      if (!uniqueUpdatesById.has(entry.idKey))
        uniqueUpdatesById.set(entry.idKey, { id: entry.id, size })
    }

    if (pendingDbUpdates.length > 0) {
      const sortedUpdates = [...uniqueUpdatesById.values()].sort((a, b) => {
        const aId = BigInt(a.id)
        const bId = BigInt(b.id)
        return aId < bId ? -1 : aId > bId ? 1 : 0
      })
      const updateIds = sortedUpdates.map(u => u.id)
      const updateSizes = sortedUpdates.map(u => u.size)

      try {
        await runManifestUpdateWithRetry(c, async () => {
          // Lock target rows in entry_key order (matching persistDeltaStorageRows)
          // before updating so concurrent manifest publishes cannot form a 40P01 lock cycle.
          await updateDeltaFileSizeQuery.run(pg, {
            ids: updateIds,
            sizes: updateSizes,
          })
          return { error: null }
        })
        for (const entry of pendingDbUpdates) {
          cloudlog({
            requestId: c.get('requestId'),
            message: 'delta file file_size updated',
            id: entry.item.record.id,
            s3_path: entry.s3Path,
            size: entry.size,
            attempts: entry.attempts,
            queue: entry.item.queue,
          })
          outcomes[entry.index] = { ok: true, response: c.json(BRES) }
        }
      }
      catch (updateError) {
        for (const entry of pendingDbUpdates) {
          outcomes[entry.index] = { ok: false, error: updateError }
        }
      }
    }

    return outcomes as DeltaFileBatchOutcome[]
  }
  finally {
    if (ownsPg)
      closeClient(c, pg)
  }
}

// One R2 lookup per unique unsized delta file; versions share the row.
export async function updateDeltaFileSize(
  c: Context,
  record: DeltaFileRecord,
  queue = getQueueLogMetadata(c),
  db?: PgClient,
) {
  const [outcome] = await updateDeltaFileSizesBatch(c, [{ record, queue }], db)
  if (!outcome)
    throw new Error('updateDeltaFileSizesBatch returned no outcome')
  if (!outcome.ok)
    throw outcome.error
  return outcome.response
}

export const app = new Hono<MiddlewareKeyVariables>()

app.post('/', middlewareAPISecret, triggerValidator(['manifest', 'delta_files'], 'INSERT'), (c) => {
  const webhookRecord = c.get('webhookBody') as object
  cloudlog({ requestId: c.get('requestId'), message: 'record', record: webhookRecord })
  if (isDeltaFileRecord(webhookRecord))
    return updateDeltaFileSize(c, webhookRecord)

  return skipLegacyManifestSize(c, webhookRecord as { id?: number | null })
})

export const onManifestCreateTestUtils = {
  getManifestSizeWithRetry,
  getR2BucketSizeDiagnostics,
  isRetryablePostgrestResult,
  manifestDeltaListPrefix,
  r2SizeListMinKeys: R2_SIZE_LIST_MIN_KEYS,
  r2SizeListPageBudget: R2_SIZE_LIST_PAGE_BUDGET,
  r2SizeLookupConcurrency: R2_SIZE_LOOKUP_CONCURRENCY,
  runManifestUpdateWithRetry,
  sizeRetryAttempts: SIZE_RETRY_ATTEMPTS,
  updateDeltaFileSizesBatch,
}
