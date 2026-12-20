import type { getPgExecutor } from './pg.ts'
import {
  finalizeDeletedVersionManifest,
  lockVersionForManifestCleanup,
} from './queries.generated.ts'
import { advisoryXactLockById, setLocalConfig } from './shared_queries/ops.generated.ts'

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
    await setLocalConfig.run(tx, { name: 'statement_timeout', value: '15s' })
    await setLocalConfig.run(tx, { name: 'lock_timeout', value: '2s' })
    // Lock app_versions FOR UPDATE before pg_advisory_xact_lock to match
    // public.lock_channel_bundle_lifecycle and prevent lock-order deadlocks.
    const version = await lockVersionForManifestCleanup.run(tx, { versionId })
    await advisoryXactLockById.run(tx, { lockId: versionId })
    if (!version || (!version.deleted && !version.deleted_at))
      return { deleted: 0, complete: true }

    await finalizeDeletedVersionManifest.run(tx, { versionId })
    return { deleted: 0, complete: true }
  })
}
