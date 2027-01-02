import type { Context } from 'hono'
import { cloudlog } from './logging.ts'
import { isPostgresSafeText, normalizeLegacyEncodedManifestFileName } from './manifest_encoding.ts'
import { closeClient, getPgClient, getPgExecutor } from './pg.ts'
import { readPgErrorCauseMessage, readPgErrorCode, readPgErrorField } from './pg_errors.ts'
import {
  checkVersionFilesPresent,
  clearAppVersionLegacyManifest,
  incrementAppManifestBundleCount,
  insertVersionFiles,
  lockDeltaGcShared,
  lockVersionForManifestPersist,
  queueUnsizedDeltaFiles,
  updateAppVersionManifestCount,
  updateAppVersionManifestCountAndClearManifest,
  upsertDeltaFiles,
} from './queries.generated.ts'
import { advisoryXactLockById } from './shared_queries/ops.generated.ts'

export interface ManifestPersistEntry {
  file_name?: string | null
  file_hash?: string | null
  s3_path?: string | null
  // Used only after server-side receipt verification.
  file_size?: number | null
  file_size_receipt?: string | null
}

export interface PersistVersionManifestResult {
  inserted: number
  alreadyPresent: boolean
}

export function buildTrustedManifestRows(
  appVersionId: number,
  entries: ManifestPersistEntry[],
  s3PathPrefix?: string | null,
  trustFileSizes = false,
  preserveFileNames = false,
) {
  return entries
    .filter(entry => entry.file_name && entry.file_hash && entry.s3_path)
    .filter(entry => !s3PathPrefix || entry.s3_path!.startsWith(s3PathPrefix))
    .map(entry => ({
      app_version_id: appVersionId,
      file_name: preserveFileNames ? entry.file_name! : normalizeLegacyEncodedManifestFileName(entry.file_name, entry.s3_path)!,
      file_hash: entry.file_hash!,
      s3_path: entry.s3_path!,
      file_size: trustFileSizes ? entry.file_size! : 0,
    }))
    // Drop rows that would raise Postgres 54000 "null character not permitted".
    .filter(entry =>
      isPostgresSafeText(entry.file_name)
      && isPostgresSafeText(entry.file_hash)
      && isPostgresSafeText(entry.s3_path),
    )
}

type PersistTransaction = Parameters<Parameters<ReturnType<typeof getPgExecutor>['transaction']>[0]>[0]

/**
 * Writes one version's entries: unique files go to delta_files (deduplicated
 * across versions), the ordered id list to version_files.
 */
async function persistDeltaStorageRows(
  tx: PersistTransaction,
  record: { id: number, app_id: string },
  rows: Array<{ file_name: string, s3_path: string, file_hash: string, file_size: number }>,
  trustFileSizes: boolean,
) {
  // Unique by entry key; the largest trusted size wins inside one request.
  // Entries already stored with a size (or without a new one) are skipped
  // before the insert: ON CONFLICT DO UPDATE locks every conflicting row even
  // when its WHERE rejects the update, which dirtied and WAL-logged one old
  // heap page per file reused from an earlier version. GC deletes rows only
  // under the exclusive per-app lock this transaction holds the shared side
  // of, so those row locks protected nothing. ON CONFLICT still resolves
  // concurrent uploads of the same file.
  await upsertDeltaFiles.run(tx, { appId: record.app_id, rows })
  await insertVersionFiles.run(tx, { versionId: record.id, rows })

  if (!trustFileSizes) {
    // Without receipts, sizes come from one R2 lookup per new unsized file.
    await queueUnsizedDeltaFiles.run(tx, { versionId: record.id })
  }
}

async function clearLegacyAppVersionManifest(c: Context, versionId: number) {
  try {
    const pg = await getPgClient(c)
    try {
      await clearAppVersionLegacyManifest.run(pg, { versionId })
    }
    finally {
      closeClient(c, pg)
    }
  }
  catch (deleteError) {
    cloudlog({ requestId: c.get('requestId'), message: 'error delete manifest in app_versions', error: deleteError })
  }
}

const DELTA_FILES_CONCURRENT_UNIQUE_CONSTRAINTS = new Set([
  'delta_files_entry_key_cover_idx',
  'delta_files_entry_key_idx',
])
const MANIFEST_UNIQUE_CONFLICT_MAX_RETRIES = 2
const DELTA_FILES_ENTRY_KEY_INDEX_RE = /delta_files_entry_key(?:_cover)?_idx/i

function readPgErrorStringField(error: unknown, key: 'constraint' | 'table', depth = 0): string | undefined {
  if (!error || depth > 6)
    return undefined
  const value = readPgErrorField(error, key)
  if (typeof value === 'string' && value.length > 0)
    return value
  const cause = readPgErrorField(error, 'cause')
  return cause !== undefined ? readPgErrorStringField(cause, key, depth + 1) : undefined
}

function isRetryableDeltaFilesUniqueViolation(error: unknown): boolean {
  if (readPgErrorCode(error) !== '23505')
    return false
  const constraint = readPgErrorStringField(error, 'constraint')
  if (constraint)
    return DELTA_FILES_CONCURRENT_UNIQUE_CONSTRAINTS.has(constraint)
  if (readPgErrorStringField(error, 'table') === 'delta_files')
    return true
  return DELTA_FILES_ENTRY_KEY_INDEX_RE.test(readPgErrorCauseMessage(error) ?? '')
}

async function persistVersionManifestOnce(
  tx: PersistTransaction,
  record: { id: number, app_id: string },
  validEntries: Array<{ file_name: string, s3_path: string, file_hash: string, file_size: number }>,
  options: { clearAppVersionsManifest?: boolean, trustFileSizes?: boolean, manifestChecksum?: string },
): Promise<boolean> {
  // Shared side of the per-app delta GC lock: GC cannot decide to delete
  // while references are added, and sees this version as in progress.
  await lockDeltaGcShared.run(tx, { appId: record.app_id })
  // Acquire app_versions FOR UPDATE before pg_advisory_xact_lock(id) to match
  // public.lock_channel_bundle_lifecycle and prevent lock-order deadlocks.
  // upload_in_progress mirrors delta_app_has_upload_in_progress (GC's view).
  const version = await lockVersionForManifestPersist.run(tx, { versionId: record.id })
  await advisoryXactLockById.run(tx, { lockId: record.id })
  // An upload may have passed its route check before deletion started.
  // Serialize with cleanup and recheck before inserting any references.
  if (!version || version.deleted || version.deleted_at)
    throw new Error('Deleted versions cannot receive manifest entries')
  const existing = await checkVersionFilesPresent.run(tx, { versionId: record.id })
  const alreadyPresent = existing.present === true
  // New references are only added while GC treats the upload as in progress.
  if (!alreadyPresent && (version.storage_provider !== 'r2-direct' || version.upload_in_progress !== true))
    throw new Error('Only in-progress uploads can receive manifest entries')

  if (!alreadyPresent) {
    const rows = validEntries.map(({ file_name, s3_path, file_hash, file_size }) => ({ file_name, s3_path, file_hash, file_size }))
    await persistDeltaStorageRows(tx, record, rows, options.trustFileSizes === true)

    if (options.clearAppVersionsManifest)
      await updateAppVersionManifestCountAndClearManifest.run(tx, { manifestCount: validEntries.length, versionId: record.id })
    else
      await updateAppVersionManifestCount.run(tx, { manifestChecksum: options.manifestChecksum ?? '', manifestCount: validEntries.length, versionId: record.id })
    await incrementAppManifestBundleCount.run(tx, { appId: record.app_id })
  }

  return alreadyPresent
}

async function persistVersionManifestWithRetry(
  c: Context,
  pgPool: Awaited<ReturnType<typeof getPgClient>>,
  record: { id: number, app_id: string },
  validEntries: Array<{ file_name: string, s3_path: string, file_hash: string, file_size: number }>,
  options: { clearAppVersionsManifest?: boolean, trustFileSizes?: boolean, manifestChecksum?: string },
): Promise<boolean> {
  const maxAttempts = 1 + MANIFEST_UNIQUE_CONFLICT_MAX_RETRIES
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    try {
      return await getPgExecutor(pgPool).transaction(tx => persistVersionManifestOnce(tx, record, validEntries, options))
    }
    catch (error) {
      if (attempt < maxAttempts && isRetryableDeltaFilesUniqueViolation(error)) {
        // PostgreSQL documents spurious 23505 on INSERT ... ON CONFLICT while
        // CREATE UNIQUE INDEX CONCURRENTLY builds a second unique index.
        cloudlog({ requestId: c.get('requestId'), message: 'retrying manifest persist after delta_files unique conflict', id: record.id, attempt })
        continue
      }
      throw error
    }
  }
  throw new Error('Unreachable manifest persist retry state')
}

/**
 * Inserts manifest rows for a version when none exist yet.
 * Writes receipt-verified sizes directly; legacy callers are queued for R2 lookup.
 */
export async function persistVersionManifestEntries(
  c: Context,
  record: { id: number, app_id: string },
  manifestEntries: ManifestPersistEntry[],
  options: {
    clearAppVersionsManifest?: boolean
    manifestChecksum?: string
    s3PathPrefix?: string | null
    trustFileSizes?: boolean
  } = {},
): Promise<PersistVersionManifestResult> {
  if (!Array.isArray(manifestEntries))
    return { inserted: 0, alreadyPresent: false }

  const validEntries = buildTrustedManifestRows(record.id, manifestEntries, options.s3PathPrefix, options.trustFileSizes, !!options.manifestChecksum)
  const dropped = manifestEntries.length - validEntries.length
  if (dropped > 0 && options.manifestChecksum)
    throw new Error('Cannot discard entries from a checksummed manifest')
  if (dropped > 0) {
    cloudlog({
      requestId: c.get('requestId'),
      message: 'manifest persist dropped invalid entries',
      id: record.id,
      dropped,
      total: manifestEntries.length,
      kept: validEntries.length,
    })
  }

  if (validEntries.length === 0) {
    if (options.clearAppVersionsManifest)
      await clearLegacyAppVersionManifest(c, record.id)
    return { inserted: 0, alreadyPresent: false }
  }

  const pgPool = await getPgClient(c, false)
  let alreadyPresent = false
  try {
    alreadyPresent = await persistVersionManifestWithRetry(c, pgPool, record, validEntries, options)
  }
  catch (error) {
    cloudlog({ requestId: c.get('requestId'), message: 'error insert manifest', error, id: record.id })
    throw error
  }
  finally {
    await closeClient(c, pgPool)
  }

  if (alreadyPresent) {
    if (options.clearAppVersionsManifest)
      await clearLegacyAppVersionManifest(c, record.id)
    return { inserted: 0, alreadyPresent: true }
  }

  return { inserted: validEntries.length, alreadyPresent: false }
}
