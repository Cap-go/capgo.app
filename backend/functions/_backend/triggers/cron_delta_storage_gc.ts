import type { Context } from 'hono'
import type { MiddlewareKeyVariables } from '../utils/hono.ts'
import type { PgClient } from '../utils/pg.ts'
import type { ListedObject } from '../utils/s3.ts'
import { Hono } from 'hono/tiny'
import { BRES, middlewareAPISecret } from '../utils/hono.ts'
import { cloudlog, cloudlogErr } from '../utils/logging.ts'
import { closeClient, getPgExecutor, getPgClient, withPgTransaction } from '../utils/pg.ts'
import { s3 } from '../utils/s3.ts'
import {
  deltaGcBeginDelete,
  deltaGcBeginOrphanDelete,
  deltaGcClaim,
  deltaGcClaimOrphanPrefixes,
  deltaGcClaimUnsettled,
  deltaGcConfirmDeleted,
  deltaGcEndDelete,
  deltaGcEndOrphanDelete,
  deltaGcFinish,
  deltaGcFinishError,
  deltaGcFinishOrphanPrefix,
  deltaGcSettle,
  deltaGcUnreferencedPaths,
} from './queries.generated.ts'

/**
 * Delta storage GC: reclaims R2 delta objects no kept version references.
 *
 * Per claimed app, one listing page (<= 1,000 keys); apps are claimed in
 * groups until the run budget is spent:
 *  1. skip objects younger than a day (uploads in flight, aborted sessions);
 *  2. drop paths still referenced (live versions, versions deleted < 7 days,
 *     in-progress uploads);
 *  3. copy the rest to the deleted-after-7-days/ trash, which the R2
 *     lifecycle rule purges, so a bad delete stays recoverable for 7 days;
 *  4. delta_gc_begin_delete re-checks under the per-app lock and opens a
 *     2-second lease that holds new uploads of this app (published CLIs insert
 *     through PostgREST under a 3-second anon statement timeout). The whole
 *     batch is deleted by one DeleteObjects request that only starts in the
 *     first DELTA_GC_DELETE_START_WINDOW_MS and is aborted after
 *     DELTA_GC_DELETE_TIMEOUT_MS, so it is settled well before the lease ends;
 *     then delta_gc_end_delete releases it.
 * No database transaction stays open during R2 calls.
 */

export const DELTA_GC_APPS_PER_RUN = 5
export const DELTA_GC_LIST_PAGE_SIZE = 1_000
export const DELTA_GC_MIN_OBJECT_AGE_MS = 24 * 60 * 60 * 1000
// Workers keep at most 6 outbound connections waiting at once and queue the
// rest, so more concurrency only delays requests.
export const DELTA_GC_STORAGE_CONCURRENCY = 6
// Paths per lease. Deletes cost one DeleteObjects request per batch (R2 takes
// up to 1,000 keys), so the batch is bounded by the delete latency, not the
// copies: R2 answered a DeleteObjects of 100 keys in about 0.5-0.8 s (200
// keys took 1.2-1.3 s), measured from outside Cloudflare on 2026-12-01. 100
// keys must be answered within DELTA_GC_DELETE_TIMEOUT_MS; the request starts
// inside the start window, so start window + timeout (1.6 s) stays under the
// 2 s lease. The copies before it (per-key CopyObject at 6 in flight, about
// 100-200 ms each) take about 2-3.5 s, so a run still fits about 2-3 batches
// in its budget. Copies stop starting at the budget either way, so the batch
// size never extends a run past budget + one copy timeout + one lease. A batch
// R2 does not answer in time confirms nothing ('DeleteObjects failed' logs),
// keeps its lease to the end and is repaired and listed again.
export const DELTA_GC_DELETE_BATCH = 100
export const DELTA_GC_LEASE_MS = 2_000
export const DELTA_GC_DELETE_START_WINDOW_MS = 400
export const DELTA_GC_DELETE_TIMEOUT_MS = 1_200
// The queue consumer aborts dispatches after 15 seconds. New work starts only
// before the budget and each storage call is bounded, so a run answers within
// about budget + DELTA_GC_STORAGE_TIMEOUT_MS plus one progress write.
export const DELTA_GC_BUDGET_MS = 9_000
export const DELTA_GC_STORAGE_TIMEOUT_MS = 2_000

type Database = ReturnType<typeof getPgExecutor>

/**
 * Every delta_gc_* function but delta_gc_unreferenced_paths* writes (claims,
 * leases, cursors, unsettled deletes). Hyperdrive can answer a bare SELECT of
 * one from its query cache without running it, so each write commits in its
 * own short transaction; none spans an R2 call. Reads stay cacheable.
 */
interface GcDb {
  read: Database
  write: <T>(run: (db: Database) => Promise<T>) => Promise<T>
}

function gcDb(pool: PgClient): GcDb {
  return {
    read: getPgExecutor(pool),
    write: run => withPgTransaction(pool, client => run(getPgExecutor(client))),
  }
}

// list_org: the organization prefix this pass is listing (current or former owner).
type ClaimedApp = { app_id: string, list_org: string, list_cursor: string | null }

export function deltaPrefix(ownerOrg: string, appId: string) {
  return `orgs/${ownerOrg}/apps/${appId}/delta/`
}

export function selectAgedKeys(objects: ListedObject[], now: number, minAgeMs = DELTA_GC_MIN_OBJECT_AGE_MS) {
  return objects
    .filter(object => Number.isFinite(object.lastModified.getTime()) && now - object.lastModified.getTime() >= minAgeMs)
    .map(object => object.key)
}

// A copy that outlives the timeout is treated as not copied: copies are
// idempotent, and an uncopied path is never authorized for deletion.
async function withTimeout<T>(promise: Promise<T>, timeoutMs: number, fallback: T): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    return await Promise.race([promise, new Promise<T>((resolve) => {
      timer = setTimeout(resolve, timeoutMs, fallback)
    })])
  }
  finally {
    clearTimeout(timer)
  }
}

// A listing that outlives the timeout fails the page; the next run retries it.
async function withDeadline<T>(promise: Promise<T>, timeoutMs: number, label: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    return await Promise.race([promise, new Promise<T>((_resolve, reject) => {
      timer = setTimeout(reject, timeoutMs, new Error(`${label} timed out after ${timeoutMs}ms`))
    })])
  }
  finally {
    clearTimeout(timer)
  }
}

/**
 * Per-run state. Once a storage call times out it may keep running in the
 * background, so no new storage work starts for the rest of the run (any
 * batch, app or orphan prefix): outstanding requests stay within the limits.
 */
interface GcRun { deadline: number, stalled: boolean }

function canStart(run: GcRun) {
  return !run.stalled && Date.now() < run.deadline
}

async function forEachBounded<T>(items: T[], concurrency: number, shouldStart: () => boolean, worker: (item: T) => Promise<void>) {
  let next = 0
  const runners = Array.from({ length: Math.min(concurrency, items.length) }, async () => {
    while (next < items.length && shouldStart()) {
      const item = items[next++]
      await worker(item)
    }
  })
  await Promise.all(runners)
}

// Every spelling /files/read resolves to one object shares its path_key
// (delta_canonical_path), so a key is unreferenced only when none is used.
// Candidates only: this lookup reads the page's app (..._by_app), and
// delta_gc_begin_delete checks each batch again over every app's rows.
async function unreferencedPaths(db: GcDb, paths: string[]) {
  if (paths.length === 0)
    return []
  const result = await deltaGcUnreferencedPaths.run(db.read, { paths })
  return result.paths?.filter((path): path is string => path !== null) ?? []
}

/** Where a batch is authorized: an app's delta prefix or an orphan prefix. */
interface DeleteTarget {
  begin: (db: Database, paths: string[]) => Promise<{ paths: (string | null)[] | null }>
  end: (db: Database) => Promise<unknown>
  label: string
}

function appTarget(appId: string): DeleteTarget {
  return {
    begin: (db, paths) => deltaGcBeginDelete.run(db, { appId, paths, leaseMs: DELTA_GC_LEASE_MS }),
    end: db => deltaGcEndDelete.run(db, { appId }),
    label: appId,
  }
}

function orphanTarget(prefix: string): DeleteTarget {
  return {
    begin: (db, paths) => deltaGcBeginOrphanDelete.run(db, { prefix, paths, leaseMs: DELTA_GC_LEASE_MS }),
    end: db => deltaGcEndOrphanDelete.run(db, { prefix }),
    label: prefix,
  }
}

/**
 * Copies, then deletes inside one lease. `complete` is false when an allowed
 * delete failed or never started (its delta_files row is already gone), or
 * when the target refused the batch for now: the page must be listed again
 * rather than skipped.
 */
async function trashBatch(c: Context, db: GcDb, target: DeleteTarget, paths: string[], run: GcRun) {
  const copied: string[] = []
  // A timed-out copy keeps running in the background: stop the whole run so
  // outstanding copies never exceed DELTA_GC_STORAGE_CONCURRENCY.
  await forEachBounded(paths, DELTA_GC_STORAGE_CONCURRENCY, () => canStart(run), async (path) => {
    const result = await withTimeout(s3.copyObjectToTrash(c, path).then(ok => ok ? 'copied' as const : 'failed' as const), DELTA_GC_STORAGE_TIMEOUT_MS, 'timeout' as const)
    if (result === 'copied')
      copied.push(path)
    else if (result === 'timeout')
      run.stalled = true
  })
  // Every candidate must be copied: a skipped or failed copy keeps the cursor.
  const copyComplete = copied.length === paths.length
  if (copied.length === 0)
    return { deleted: 0, complete: copyComplete }

  // Measured before the call: the database lease starts no earlier than this.
  const leaseStartedAt = Date.now()
  // The begin call also records every allowed path as an unsettled delete.
  const begin = await db.write(tx => target.begin(tx, copied))
  const allowed = begin.paths?.filter((path): path is string => path !== null) ?? null
  if (allowed == null)
    return { deleted: 0, complete: false }
  if (allowed.length === 0)
    return { deleted: 0, complete: copyComplete }
  // One DeleteObjects request: it starts inside the window or not at all, and
  // is aborted after DELTA_GC_DELETE_TIMEOUT_MS. Only keys the response does
  // not list as errors are confirmed; an unknown outcome confirms none.
  const result = await s3.deleteObjectKeysBounded(c, allowed, { startBy: leaseStartedAt + DELTA_GC_DELETE_START_WINDOW_MS, timeoutMs: DELTA_GC_DELETE_TIMEOUT_MS })
  const failed = new Set(result?.failed ?? allowed)
  const confirmed = allowed.filter(path => !failed.has(path))
  // Release early only when R2 confirmed every delete. An aborted or failed
  // request may still be applied, so the lease then runs to its end, and the
  // paths stay recorded for repairUnsettledDeletes.
  if (confirmed.length === allowed.length)
    await db.write(tx => target.end(tx))
  if (confirmed.length > 0)
    await db.write(tx => deltaGcConfirmDeleted.run(tx, { paths: confirmed }))
  if (confirmed.length < allowed.length)
    cloudlog({ requestId: c.get('requestId'), message: 'delta gc deletes left for the next pass', target: target.label, allowed: allowed.length, deleted: confirmed.length })
  return { deleted: confirmed.length, complete: confirmed.length === allowed.length && copyComplete }
}

async function collectAppPage(c: Context, db: GcDb, app: ClaimedApp, run: GcRun) {
  const { objects, nextToken } = await withDeadline(s3.listObjectPage(c, deltaPrefix(app.list_org, app.app_id), app.list_cursor, DELTA_GC_LIST_PAGE_SIZE), DELTA_GC_STORAGE_TIMEOUT_MS, 'R2 listing')
  const candidates = await unreferencedPaths(db, selectAgedKeys(objects, Date.now()))
  let deleted = 0
  let processed = 0
  let allDeleted = true
  while (processed < candidates.length && canStart(run)) {
    const batch = await trashBatch(c, db, appTarget(app.app_id), candidates.slice(processed, processed + DELTA_GC_DELETE_BATCH), run)
    deleted += batch.deleted
    allDeleted &&= batch.complete
    processed += DELTA_GC_DELETE_BATCH
    // An unconfirmed delete keeps the app lease to its end; a later batch
    // must not release it (delta_gc_end_delete), so stop this app's page.
    if (!batch.complete)
      break
  }

  // A page cut short by the run budget, or with an allowed delete that did not
  // happen, is listed again from the same token.
  const pageDone = processed >= candidates.length && allDeleted
  const nextCursor = pageDone ? nextToken : app.list_cursor
  return { listed: objects.length, candidates: candidates.length, deleted, nextCursor, pageDone }
}

async function repairUnsettledDeletes(c: Context, db: GcDb, run: GcRun) {
  const due = await db.write(tx => deltaGcClaimUnsettled.run(tx, { limit: 20 }))
  for (const item of due) {
    if (!canStart(run))
      break
    if (!item.path)
      continue
    const outcome = item.referenced
      ? await withTimeout(s3.restoreFromTrashIfMissing(c, item.path), DELTA_GC_STORAGE_TIMEOUT_MS, 'timeout' as const)
      : 'unreferenced'
    if (outcome === 'timeout')
      run.stalled = true
    // A referenced object is re-checked over a day before the record goes,
    // so a DELETE R2 applies very late is still repaired from the trash.
    if (outcome === 'present' || outcome === 'restored' || outcome === 'unreferenced')
      await db.write(tx => deltaGcSettle.run(tx, { path: item.path!, referenced: outcome !== 'unreferenced' }))
    else
      cloudlog({ requestId: c.get('requestId'), message: 'delta gc unsettled delete kept for retry', path: item.path, outcome })
  }
}

type OrphanPrefix = { prefix: string, list_cursor: string | null }

/**
 * Former-owner prefixes of deleted apps: listed page by page and sent through
 * the same trash copy and lease as app objects, because the app id may be
 * recreated. Objects need no minimum age: the app that wrote them is gone.
 */
async function drainOrphanPrefix(c: Context, db: GcDb, orphan: OrphanPrefix, run: GcRun) {
  const { objects, nextToken } = await withDeadline(s3.listObjectPage(c, orphan.prefix, orphan.list_cursor, DELTA_GC_LIST_PAGE_SIZE), DELTA_GC_STORAGE_TIMEOUT_MS, 'R2 listing')
  const keys = objects.map(object => object.key)
  let deleted = 0
  let processed = 0
  let allDeleted = true
  while (processed < keys.length && canStart(run)) {
    const batch = await trashBatch(c, db, orphanTarget(orphan.prefix), keys.slice(processed, processed + DELTA_GC_DELETE_BATCH), run)
    deleted += batch.deleted
    allDeleted &&= batch.complete
    processed += DELTA_GC_DELETE_BATCH
    if (!batch.complete)
      break
  }
  // A page cut short is listed again from the same token; the task is only
  // removed once its last page was fully processed.
  const pageDone = processed >= keys.length && allDeleted
  const nextCursor = pageDone ? nextToken : orphan.list_cursor
  await db.write(tx => deltaGcFinishOrphanPrefix.run(tx, { prefix: orphan.prefix, nextCursor: nextCursor ?? null, pageDone }))
  return { listed: objects.length, deleted, pageDone }
}

/** One page of one claimed app; a failure restarts that app's listing later. */
async function pageClaimedApp(c: Context, db: GcDb, claimedApp: ClaimedApp, run: GcRun) {
  if (!canStart(run)) {
    await db.write(tx => deltaGcFinish.run(tx, { appId: claimedApp.app_id, nextCursor: claimedApp.list_cursor, errorMessage: null, pageDone: false }))
    return
  }
  try {
    const page = await collectAppPage(c, db, claimedApp, run)
    await db.write(tx => deltaGcFinish.run(tx, { appId: claimedApp.app_id, nextCursor: page.nextCursor ?? null, errorMessage: null, pageDone: page.pageDone }))
    cloudlog({ requestId: c.get('requestId'), message: 'delta gc page done', appId: claimedApp.app_id, ...page })
  }
  catch (error) {
    cloudlogErr({ requestId: c.get('requestId'), message: 'delta gc app failed', appId: claimedApp.app_id, error })
    // Restart the listing on the next pass: continuation tokens are not durable.
    await db.write(tx => deltaGcFinishError.run(tx, { appId: claimedApp.app_id, errorMessage: error instanceof Error ? error.message : 'unknown error' }))
  }
}

/**
 * Most apps list an empty or small prefix, so apps are claimed in groups
 * until the budget is spent; each app gets at most one page per run.
 * Returns how many apps were claimed.
 */
async function pageClaimedApps(c: Context, db: GcDb, run: GcRun) {
  const seen = new Set<string>()
  while (canStart(run)) {
    const rawClaimed = await db.write(tx => deltaGcClaim.run(tx, { limit: DELTA_GC_APPS_PER_RUN }))
    const claimed: ClaimedApp[] = rawClaimed
      .filter((row): row is { app_id: string, list_org: string, list_cursor: string | null } => row.app_id !== null && row.list_org !== null)
    const fresh = claimed.filter(row => !seen.has(row.app_id))
    // Apps already paged in this run continue on the next run.
    for (const again of claimed.filter(row => seen.has(row.app_id)))
      await db.write(tx => deltaGcFinish.run(tx, { appId: again.app_id, nextCursor: again.list_cursor, errorMessage: null, pageDone: false }))
    if (fresh.length === 0)
      break
    for (const claimedApp of fresh) {
      seen.add(claimedApp.app_id)
      await pageClaimedApp(c, db, claimedApp, run)
    }
  }
  return seen.size
}

async function drainOrphanPrefixes(c: Context, db: GcDb, run: GcRun) {
  const rawOrphans = await db.write(tx => deltaGcClaimOrphanPrefixes.run(tx, { limit: 2 }))
  const orphans: OrphanPrefix[] = rawOrphans.filter((row): row is { prefix: string, list_cursor: string | null } => row.prefix !== null)
  for (const orphan of orphans) {
    if (!canStart(run))
      break
    try {
      const page = await drainOrphanPrefix(c, db, orphan, run)
      cloudlog({ requestId: c.get('requestId'), message: 'delta gc orphan prefix page done', prefix: orphan.prefix, ...page })
    }
    catch (error) {
      // The claim expires and the prefix is retried by a later run.
      cloudlogErr({ requestId: c.get('requestId'), message: 'delta gc orphan prefix failed', prefix: orphan.prefix, error })
    }
  }
}

export const app = new Hono<MiddlewareKeyVariables>()

app.post('/', middlewareAPISecret, async (c) => {
  const startedAt = Date.now()
  const run: GcRun = { deadline: startedAt + DELTA_GC_BUDGET_MS, stalled: false }
  const pool = await getPgClient(c, false)
  try {
    const db = gcDb(pool)
    if (canStart(run))
      await repairUnsettledDeletes(c, db, run)
    // Former-owner prefixes get up to a third of the budget first, so busy
    // live apps cannot postpone them indefinitely; a stall stops the run.
    if (canStart(run)) {
      const orphanRun: GcRun = { deadline: Math.min(run.deadline, Date.now() + DELTA_GC_BUDGET_MS / 3), stalled: false }
      await drainOrphanPrefixes(c, db, orphanRun)
      run.stalled ||= orphanRun.stalled
    }
    const claimedApps = await pageClaimedApps(c, db, run)
    cloudlog({ requestId: c.get('requestId'), message: 'delta gc run done', apps: claimedApps, durationMs: Date.now() - startedAt })
    return c.json(BRES)
  }
  finally {
    await closeClient(c, pool)
  }
})
