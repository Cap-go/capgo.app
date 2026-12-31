import type { Context } from 'hono'
import type { JsonInput } from 'reylo'
import type { MiddlewareKeyVariables } from '../utils/hono.ts'
import type { PgClient } from '../utils/pg.ts'
import type { Database } from '../utils/supabase.types.ts'
import { Hono } from 'hono/tiny'
import { BRES, middlewareAPISecret, parseBody, triggerValidator } from '../utils/hono.ts'
import { removeImageFolder } from '../utils/image_storage.ts'
import { cloudlog, cloudlogErr } from '../utils/logging.ts'
import { closeClient, getPgClient, withPgTransaction } from '../utils/pg.ts'
import { deleteObjectsWithPrefixFast } from '../utils/r2_prefix_delete.ts'
import { backgroundTask } from '../utils/utils.ts'
import { finalizeDeletedAppStorageHourly } from './cron_stat_app.ts'
import {
  beginAppStorageCleanupPass,
  finishAppStorageCleanupPass,
  recordAppDeletionOnce,
} from './queries.generated.ts'

export const app = new Hono<MiddlewareKeyVariables>()

type AppRow = Database['public']['Tables']['apps']['Row']

// Storage work per pass. Cleanup runs in waitUntil, which Cloudflare stops 30s
// after the response, so each pass stops starting new delete batches after this
// and hands the rest of the prefix to a delayed follow-up message.
export const STORAGE_CLEANUP_BUDGET_MS = 20_000
// Follow-up passes are new queue messages (each with its own read count), not
// retries. Each pass removes thousands of objects, so this bounds even huge apps
// while making sure a prefix that never empties cannot requeue forever.
export const MAX_STORAGE_CLEANUP_PASSES = 50
export const STORAGE_CLEANUP_REQUEUE_DELAY_SECONDS = 5
// After this, public.requeue_stalled_app_storage_cleanups assumes a pass died
// (worker stopped, next message not queued) and queues the next one.
export const STORAGE_CLEANUP_LEASE_SECONDS = 120

function readCleanupPass(body: unknown): number {
  const pass = (body as { storage_cleanup_pass?: unknown } | null)?.storage_cleanup_pass
  return typeof pass === 'number' && Number.isInteger(pass) && pass > 0 ? pass : 0
}

async function deleteAppRows(c: Context<MiddlewareKeyVariables>, pg: PgClient, record: AppRow) {
  // Errors were ignored under supabase-js; log them and keep going.
  const deleteByAppId = (table: string) => pg.query(`DELETE FROM public.${table} WHERE app_id = $1`, [record.app_id])
    .catch((error: unknown) => cloudlog({ requestId: c.get('requestId'), message: `error deleting ${table}`, error, app_id: record.app_id }))

  // Run most deletions in parallel
  await Promise.all([
    'app_versions_meta',
    'daily_version',
    'version_usage',
    'channel_devices',
    'channels',
    'devices',
    'org_users',
    'deploy_history',
  ].map(deleteByAppId))

  await deleteByAppId('app_versions')
}

/** Outcome of claiming a storage pass; see public.begin_app_storage_cleanup_pass. */
export type StorageClaim = 'claimed' | 'recreated' | 'superseded' | 'running' | 'no_storage'

/**
 * Claims storage pass `pass` in public.app_storage_cleanups before the queue message is
 * acknowledged, so a pass that dies is requeued by the sweeper. The database decides, under the
 * lock the apps INSERT trigger takes, whether the app id exists again in this org ('recreated':
 * its prefix and rows are live again) and whether this message still owns the cleanup
 * ('superseded' / 'running' for a replaced or duplicate delivery).
 */
async function beginStoragePass(c: Context<MiddlewareKeyVariables>, record: AppRow, pass: number): Promise<StorageClaim> {
  const pg = await getPgClient(c)
  try {
    // A claim (it writes): a bare SELECT can be answered from Hyperdrive's
    // query cache without running it, so it runs in a transaction.
    const result = await withPgTransaction(pg, tx => beginAppStorageCleanupPass.run(tx, {
      appId: record.app_id,
      ownerOrg: record.owner_org!,
      pass,
      leaseSeconds: STORAGE_CLEANUP_LEASE_SECONDS,
      record: record as unknown as JsonInput,
    }))
    const claim = result.claim
    if (claim !== 'claimed' && claim !== 'recreated' && claim !== 'superseded' && claim !== 'running')
      throw new Error(`Unexpected storage cleanup claim: ${String(claim)}`)
    return claim
  }
  finally {
    closeClient(c, pg)
  }
}

/**
 * Ends storage pass `pass`: clears the cleanup state when `done`, otherwise queues the next
 * pass with a delay unless the app id exists again in this org. Returns whether a pass was queued.
 */
async function finishStoragePass(pg: PgClient, record: AppRow, pass: number, done: boolean): Promise<boolean> {
  // Writes (clears state or queues the next pass): run in a transaction, see beginStoragePass.
  const result = await withPgTransaction(pg, tx => finishAppStorageCleanupPass.run(tx, {
    appId: record.app_id,
    ownerOrg: record.owner_org!,
    pass,
    done,
    requeueDelaySeconds: STORAGE_CLEANUP_REQUEUE_DELAY_SECONDS,
    leaseSeconds: STORAGE_CLEANUP_LEASE_SECONDS,
  }))
  return result.msg_id != null
}

/**
 * One cleanup pass. The first pass removes the app's rows; every claimed pass deletes storage
 * under the app prefix until the deadline and then finishes the pass, which queues the next one
 * when objects are left instead of running past the runtime limit.
 */
export async function cleanupDeletedAppResources(
  c: Context<MiddlewareKeyVariables>,
  record: AppRow,
  pass = 0,
  claim: StorageClaim = 'claimed',
) {
  const startTime = Date.now()
  const deadline = startTime + STORAGE_CLEANUP_BUDGET_MS

  const pg = await getPgClient(c)
  try {
    // Rows are matched by app_id only: never delete them for an app id that exists again, or
    // again for a pass-0 message that was already handled.
    if (pass === 0 && (claim === 'claimed' || claim === 'no_storage'))
      await deleteAppRows(c, pg, record)

    if (claim !== 'claimed') {
      if (claim !== 'no_storage')
        cloudlog({ requestId: c.get('requestId'), message: 'skip app storage cleanup pass', claim, pass, app_id: record.app_id })
      return
    }

    // Delete app icon from image storage
    // App icons are stored at: images/org/{org_id}/{app_id}/icon
    // removeImageFolder cannot report leftovers, so a failure or a deadline hit keeps the
    // cleanup going: the next pass lists the folder again.
    let imagesDone = true
    try {
      const deleted = await removeImageFolder(c, `org/${record.owner_org}/${record.app_id}`, { deadline })
      imagesDone = Date.now() < deadline
      if (deleted > 0)
        cloudlog({ requestId: c.get('requestId'), message: 'deleted app images', count: deleted, app_id: record.app_id })
    }
    catch (error) {
      imagesDone = false
      cloudlog({ requestId: c.get('requestId'), message: 'error deleting app images', error, app_id: record.app_id })
    }

    let done = imagesDone
    try {
      const result = await deleteObjectsWithPrefixFast(c, `orgs/${record.owner_org}/apps/${record.app_id}/`, { deadline })
      done = imagesDone && result.done
      cloudlog({ requestId: c.get('requestId'), message: 'deleted app storage objects', count: result.deleted, failed: result.failed, done, pass, app_id: record.app_id })
    }
    catch (error) {
      done = false
      cloudlog({ requestId: c.get('requestId'), message: 'error deleting app storage objects', error, pass, app_id: record.app_id })
    }

    const outOfPasses = !done && pass + 1 >= MAX_STORAGE_CLEANUP_PASSES
    if (outOfPasses)
      cloudlogErr({ requestId: c.get('requestId'), message: 'app storage cleanup gave up after max passes', pass, app_id: record.app_id, owner_org: record.owner_org })
    try {
      const queued = await finishStoragePass(pg, record, pass, done || outOfPasses)
      if (!done && !outOfPasses && !queued)
        cloudlog({ requestId: c.get('requestId'), message: 'app recreated, stop storage cleanup', pass, app_id: record.app_id })
    }
    catch (error) {
      // The claimed state stays; requeue_stalled_app_storage_cleanups queues the next pass.
      cloudlogErr({ requestId: c.get('requestId'), message: 'error finishing app storage cleanup pass', error, pass, app_id: record.app_id })
    }
  }
  finally {
    closeClient(c, pg)
  }

  cloudlog({
    requestId: c.get('requestId'),
    context: 'app deletion completed',
    duration_ms: Date.now() - startTime,
    app_id: record.app_id,
    pass,
  })
}

app.post('/', middlewareAPISecret, triggerValidator('apps', 'DELETE'), async (c) => {
  const record = c.get('webhookBody') as AppRow
  cloudlog({ requestId: c.get('requestId'), message: 'record', record })

  if (!record?.app_id) {
    cloudlog({ requestId: c.get('requestId'), message: 'no app id' })
    return c.json(BRES)
  }

  const pass = readCleanupPass(await parseBody<unknown>(c).catch(() => null))

  // Storage is billed in GB-hours: record the hours since the last stats refresh up to the
  // deletion (the trigger event's time, not this handler's clock). cron_stat_app no longer
  // refreshes the app once it is gone, so a failure fails the job and the queue retries it. It runs
  // before the storage pass is claimed (a retry would otherwise find the pass running and skip it),
  // and it is idempotent. Follow-up storage passes were already finalized.
  if (pass === 0) {
    const pg = await getPgClient(c)
    try {
      await finalizeDeletedAppStorageHourly(c, pg, record, c.get('webhookOccurredAt'))
    }
    catch (error) {
      cloudlogErr({ requestId: c.get('requestId'), message: 'error finalizing deleted app storage hours', error, app_id: record.app_id })
      throw error
    }
    finally {
      closeClient(c, pg)
    }
  }

  // Persist the pass before this message is acknowledged: a database error here fails the
  // request, so the queue retries it; once claimed, a pass that dies is requeued by the sweeper.
  const claim: StorageClaim = record.owner_org ? await beginStoragePass(c, record, pass) : 'no_storage'

  // Track deleted app for billing before returning (queue consumer 15s HTTP budget).
  // Follow-up storage passes, and a pass-0 message delivered again after it was handled,
  // were already recorded; a pass 0 the sweeper replays records it at most once per cleanup.
  if (pass === 0 && claim !== 'superseded' && claim !== 'running') {
    let pg: PgClient | undefined
    try {
      pg = await getPgClient(c)
      // In a transaction: Hyperdrive can answer a bare SELECT of a writing
      // function from its query cache without running it.
      await withPgTransaction(pg, tx => recordAppDeletionOnce.run(tx, {
        appId: record.app_id,
        ownerOrg: record.owner_org ?? null,
        createdAt: record.created_at ?? null,
        transferHistory: (record.transfer_history ?? []) as JsonInput,
      }))
    }
    catch (error) {
      cloudlog({ requestId: c.get('requestId'), message: 'error inserting deleted_apps', error, app_id: record.app_id })
    }
    finally {
      if (pg)
        closeClient(c, pg)
    }
  }

  await backgroundTask(c, cleanupDeletedAppResources(c, record, pass, claim))

  return c.json(BRES)
})
