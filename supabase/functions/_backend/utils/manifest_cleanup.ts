import type { getPgExecutor } from './pg.ts'
import {
  finalizeDeletedVersionManifest,
  lockVersionForManifestCleanup,
  lockVersionManifestAdvisory,
  setManifestCleanupLockTimeout,
  setManifestCleanupStatementTimeout,
} from './queries.generated.ts'

/**
 * Finalizes a deleted version's manifest bookkeeping in one transaction.
 * Its version_files row stays: deleted versions keep their file references for
 * the 7-day restore window, and delta storage GC releases the R2 objects
 * afterwards. An inline app_versions.manifest is only cleared once the
 * version has version_files (otherwise it is the only reference GC sees).
 * The version lock is shared with manifest persistence, never with R2 I/O.
 */
export async function deleteVersionManifestBatch(database: ReturnType<typeof getPgExecutor>, versionId: number) {
  return database.transaction(async (tx) => {
    await setManifestCleanupStatementTimeout.run(tx)
    await setManifestCleanupLockTimeout.run(tx)
    // Lock app_versions FOR UPDATE before pg_advisory_xact_lock to match
    // public.lock_channel_bundle_lifecycle and prevent lock-order deadlocks.
    const version = await lockVersionForManifestCleanup.run(tx, { versionId })
    await lockVersionManifestAdvisory.run(tx, { versionId })
    if (!version || (!version.deleted && !version.deleted_at))
      return { deleted: 0, complete: true }

    await finalizeDeletedVersionManifest.run(tx, { versionId })
    return { deleted: 0, complete: true }
  })
}
