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
  deltaGcDeferApp,
  deltaGcDeferOrphan,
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
 * groups until the run budget is spent. A page cut short continues at its first
 * unfinished key (see PageCursor):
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
// Keys whose references are looked up first on a page. A run is often cut short
// after a few copies, and every key looked up beyond that is wasted, so each
// lookup of a run only takes twice as many keys as the one before.
export const DELTA_GC_LOOKUP_KEYS = 100
// Where few keys can be deleted, look further before copying: every batch costs
// a lease and a DeleteObjects request, whatever its size.
export const DELTA_GC_MIN_BATCH = 18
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
// 2 s lease. The copies before it (per-key CopyObject at 6 in flight) take most
// of the budget in production, so a run fits about 1-2 batches. Copies stop starting at the budget either way, so the batch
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
// A copy over that limit is aborted and the run goes on. This many in one run
// mean storage itself is struggling: stop there. 1 stops at the first one.
export const DELTA_GC_MAX_COPY_TIMEOUTS = 18

type Database = ReturnType<typeof getPgExecutor>

/**
 * Every delta_gc_* function but delta_gc_unreferenced_paths writes (claims,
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

// Gives up waiting, but the call may go on in the background.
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
 * Per-run state. Once a storage call that cannot be aborted times out it may
 * keep running in the background, so no new storage work starts for the rest of
 * the run (any batch, app or orphan prefix): outstanding requests stay within
 * the limits. A copy is aborted instead, which frees its connection.
 */
interface GcRun { deadline: number, stalled: boolean, copies: { copied: number, failed: number, timedOut: number } }

function canStart(run: GcRun) {
  return !run.stalled && Date.now() < run.deadline
}

function countCopies(run: GcRun) {
  return run.copies.copied + run.copies.failed + run.copies.timedOut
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
async function unreferencedPaths(db: GcDb, paths: string[]) {
  if (paths.length === 0)
    return []
  const result = await deltaGcUnreferencedPaths.run(db.read, { paths })
  return result.paths?.filter((path): path is string => path !== null) ?? []
}

/** Where a batch is authorized: an app's delta prefix or an orphan prefix. */
interface DeleteTarget {
  begin: (db: Database, paths: string[], backupId: string) => Promise<{ paths: (string | null)[] | null }>
  end: (db: Database) => Promise<unknown>
  label: string
}

function appTarget(appId: string): DeleteTarget {
  return {
    begin: (db, paths, backupId) => deltaGcBeginDelete.run(db, { appId, paths, backupId, leaseMs: DELTA_GC_LEASE_MS }),
    end: db => deltaGcEndDelete.run(db, { appId }),
    label: appId,
  }
}

function orphanTarget(prefix: string): DeleteTarget {
  return {
    begin: (db, paths, backupId) => deltaGcBeginOrphanDelete.run(db, { prefix, paths, backupId, leaseMs: DELTA_GC_LEASE_MS }),
    end: db => deltaGcEndOrphanDelete.run(db, { prefix }),
    label: prefix,
  }
}

interface BatchResult {
  deleted: number
  /**
   * First path to handle again, null when none is left: it was not copied, its
   * allowed delete failed or never started (its delta_files row is already
   * gone), or the target refused the batch for now.
   */
  resumeAt: string | null
  /**
   * The target refused the batch, its lease is still open, or many copies
   * failed and none worked: start no other.
   */
  stop: boolean
  /** First paths left in place until the next pass. */
  skipped: number
}

function countSkippedPaths(paths: string[], timedOut: Set<string>, tried: number, copiedCount: number): number {
  // A resumed path that still cannot be copied would hold back the rest of the
  // app. Leave it until the next pass, with those right after it that were too
  // slow as well (large files may always be), or with every one tried when no
  // copy worked; only one when many fail, as storage itself may be failing.
  const firstInTime = paths.findIndex(path => !timedOut.has(path))
  const skipped = Math.min(firstInTime === -1 ? paths.length : firstInTime, DELTA_GC_STORAGE_CONCURRENCY)
  if (skipped === 0 && copiedCount === 0)
    return tried > DELTA_GC_STORAGE_CONCURRENCY ? 1 : tried
  return skipped
}

/**
 * Copies, then deletes inside one lease. `resumed`: the last run stopped at the
 * first path, so it was tried before.
 */
async function trashBatch(c: Context, db: GcDb, target: DeleteTarget, paths: string[], run: GcRun, resumed = false): Promise<BatchResult> {
  // A retry gets a fresh namespace even if the previous request is still
  // running at the provider. Never send two writes to the same backup key.
  const backupId = crypto.randomUUID()
  paths = [...new Set(paths)]
  const copied: string[] = []
  const timedOut = new Set<string>()
  let stuck = false
  let tried = 0
  // Each runner waits for its copy to end, also when it is aborted, so open
  // copies never exceed DELTA_GC_STORAGE_CONCURRENCY. An uncopied path is never
  // authorized for deletion.
  await forEachBounded(paths, DELTA_GC_STORAGE_CONCURRENCY, () => canStart(run), async (path) => {
    tried++
    const result = await s3.copyObjectToTrash(c, path, DELTA_GC_STORAGE_TIMEOUT_MS, backupId)
    if (result === 'copied') {
      copied.push(path)
      run.copies.copied++
    }
    else if (result === 'failed') {
      run.copies.failed++
    }
    else {
      timedOut.add(path)
      run.copies.timedOut++
      // A stuck copy may still hold its connection: start nothing on top of it.
      stuck ||= result === 'stuck'
      if (stuck || run.copies.timedOut >= DELTA_GC_MAX_COPY_TIMEOUTS)
        run.stalled = true
    }
  })
  // No delete lease or storage call while a copy still holds a connection.
  // Nothing in this batch was deleted, so retry from its first candidate.
  if (stuck)
    return { deleted: 0, resumeAt: paths[0], stop: true, skipped: 0 }
  // Every candidate must be copied: a skipped or failed copy keeps the cursor.
  const skipped = resumed ? countSkippedPaths(paths, timedOut, tried, copied.length) : 0
  if (copied.length === 0)
    return { deleted: 0, resumeAt: paths[skipped] ?? null, stop: tried > DELTA_GC_STORAGE_CONCURRENCY && timedOut.size < tried, skipped }

  // Measured before the call: the database lease starts no earlier than this.
  const leaseStartedAt = Date.now()
  // The begin call also records every allowed path as an unsettled delete.
  const begin = await db.write(tx => target.begin(tx, copied, backupId))
  const allowed = begin.paths?.filter((path): path is string => path !== null) ?? null
  if (allowed == null)
    return { deleted: 0, resumeAt: paths[0], stop: true, skipped: 0 }
  if (allowed.length === 0) {
    // All copied keys were retained. Copy completion order can differ from listing order.
    const retained = new Set(copied)
    const resumeAt = paths.find(path => !retained.has(path)) ?? null
    return { deleted: 0, resumeAt, stop: copied.length < tried, skipped: 0 }
  }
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
    await db.write(tx => deltaGcConfirmDeleted.run(tx, { paths: confirmed, backupId }))
  if (confirmed.length < allowed.length)
    cloudlog({ requestId: c.get('requestId'), message: 'delta gc deletes left for the next pass', target: target.label, allowed: allowed.length, deleted: confirmed.length })
  // A copied path that is no longer allowed is referenced again: nothing to do.
  const copiedPaths = new Set(copied)
  const unconfirmed = new Set(allowed.filter(path => failed.has(path)))
  return {
    deleted: confirmed.length,
    resumeAt: paths.slice(skipped).find(path => !copiedPaths.has(path) || unconfirmed.has(path)) ?? null,
    stop: unconfirmed.size > 0,
    skipped,
  }
}

/**
 * delta_gc_state.list_cursor holds the R2 continuation token of the page to
 * list (opaque, stored as R2 returned it; null: the first page). A page cut
 * short stores that token together with the first key it did not finish.
 */
interface PageCursor { token: string | null, from: string | null }

const PARTIAL_PAGE_PREFIX = '{"from":'

export function parsePageCursor(cursor: string | null): PageCursor {
  if (!cursor?.startsWith(PARTIAL_PAGE_PREFIX))
    return { token: cursor, from: null }
  // A damaged value throws: the app's listing then restarts from the beginning.
  const { from, token } = JSON.parse(cursor) as PageCursor
  return { token, from }
}

export function partialPageCursor(from: string, token: string | null) {
  return JSON.stringify({ from, token })
}

async function collectAppPage(c: Context, db: GcDb, app: ClaimedApp, run: GcRun) {
  const cursor = parsePageCursor(app.list_cursor)
  const { objects, nextToken } = await withDeadline(s3.listObjectPage(c, deltaPrefix(app.list_org, app.app_id), cursor.token, DELTA_GC_LIST_PAGE_SIZE), DELTA_GC_STORAGE_TIMEOUT_MS, 'R2 listing')
  const aged = selectAgedKeys(objects, Date.now())
  // When that key is gone, start the page over instead of guessing a position.
  let position = cursor.from == null ? 0 : Math.max(aged.indexOf(cursor.from), 0)
  let lookupKeys = DELTA_GC_LOOKUP_KEYS
  let candidates = 0
  let deleted = 0
  let skipped = 0
  let resumeAt: string | null = null
  let stop = false
  while (!stop && position < aged.length && canStart(run)) {
    // In listing order, so the first unfinished key is the one to resume at.
    const found: string[] = []
    while (found.length < DELTA_GC_MIN_BATCH && position < aged.length && canStart(run)) {
      const keys = aged.slice(position, position + lookupKeys)
      const unreferenced = new Set(await unreferencedPaths(db, keys))
      found.push(...keys.filter(key => unreferenced.has(key)))
      position += keys.length
      lookupKeys *= 2
    }
    candidates += found.length
    for (let start = 0; start < found.length && !stop; start += DELTA_GC_DELETE_BATCH) {
      if (!canStart(run)) {
        resumeAt ??= found[start]
        break
      }
      const paths = found.slice(start, start + DELTA_GC_DELETE_BATCH)
      const batch = await trashBatch(c, db, appTarget(app.app_id), paths, run, paths[0] === cursor.from)
      deleted += batch.deleted
      skipped += batch.skipped
      resumeAt ??= batch.resumeAt
      // An unconfirmed delete keeps the app lease to its end; a later batch
      // must not release it (delta_gc_end_delete), so stop this app's page.
      stop = batch.stop
    }
  }

  // A page cut short by the run budget, or with a key left to handle, is listed
  // again from the same token and continues at that key.
  if (position < aged.length)
    resumeAt ??= aged[position]
  const pageDone = resumeAt == null
  const nextCursor = resumeAt == null ? nextToken : partialPageCursor(resumeAt, cursor.token)
  return { listed: objects.length, candidates, deleted, skipped, nextCursor, pageDone }
}

async function repairUnsettledDeletes(c: Context, db: GcDb, run: GcRun) {
  const due = await db.write(tx => deltaGcClaimUnsettled.run(tx, { limit: 20 }))
  for (const item of due) {
    if (!canStart(run))
      break
    if (!item.path)
      continue
    const outcome = item.referenced
      ? await withTimeout(s3.restoreFromTrashIfMissing(c, item.path, item.backup_id), DELTA_GC_STORAGE_TIMEOUT_MS, 'timeout' as const)
      : 'unreferenced'
    if (outcome === 'timeout')
      run.stalled = true
    // A referenced object is re-checked over a day before the record goes,
    // so a DELETE R2 applies very late is still repaired from the trash.
    if (outcome === 'present' || outcome === 'restored' || outcome === 'unreferenced')
      await db.write(tx => deltaGcSettle.run(tx, { path: item.path!, backupId: item.backup_id, referenced: outcome !== 'unreferenced' }))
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
  const cursor = parsePageCursor(orphan.list_cursor)
  const { objects, nextToken } = await withDeadline(s3.listObjectPage(c, orphan.prefix, cursor.token, DELTA_GC_LIST_PAGE_SIZE), DELTA_GC_STORAGE_TIMEOUT_MS, 'R2 listing')
  const keys = objects.map(object => object.key)
  // Restart the page if the resume key disappeared between listings.
  let position = cursor.from == null ? 0 : Math.max(0, keys.indexOf(cursor.from))
  let deleted = 0
  const priorFailures = run.copies.failed + run.copies.timedOut
  let blocked = false
  while (position < keys.length && canStart(run)) {
    const paths = keys.slice(position, position + DELTA_GC_DELETE_BATCH)
    const batch = await trashBatch(c, db, orphanTarget(orphan.prefix), paths, run)
    deleted += batch.deleted
    if (batch.resumeAt != null) {
      position += Math.max(0, paths.indexOf(batch.resumeAt))
      blocked = batch.stop || run.copies.failed + run.copies.timedOut > priorFailures
      break
    }
    position += paths.length
  }
  // Retained objects remain in the listing even after a complete batch.
  const pageDone = position >= keys.length
  let nextCursor = cursor.token
  if (pageDone)
    nextCursor = nextToken ?? null
  else if (position > 0)
    nextCursor = partialPageCursor(keys[position], cursor.token)
  await db.write(async (tx) => {
    await deltaGcFinishOrphanPrefix.run(tx, { prefix: orphan.prefix, nextCursor: nextCursor ?? null, pageDone })
    // A blocked page would otherwise produce a
    // new set of abandoned backups every minute for the full lifecycle.
    if (blocked)
      await deltaGcDeferOrphan.run(tx, { prefix: orphan.prefix })
  })
  return { listed: objects.length, deleted, pageDone }
}

/** One page of one claimed app; a failure restarts that app's listing later. */
async function pageClaimedApp(c: Context, db: GcDb, claimedApp: ClaimedApp, run: GcRun) {
  if (!canStart(run)) {
    await db.write(tx => deltaGcFinish.run(tx, { appId: claimedApp.app_id, nextCursor: claimedApp.list_cursor, errorMessage: null, pageDone: false }))
    return
  }
  try {
    const priorCopies = countCopies(run)
    const { nextCursor, ...page } = await collectAppPage(c, db, claimedApp, run)
    await db.write(async (tx) => {
      await deltaGcFinish.run(tx, { appId: claimedApp.app_id, nextCursor: nextCursor ?? null, errorMessage: null, pageDone: page.pageDone })
      // Allow the first retry immediately. Back off if even the retry
      // cannot advance the cursor, even when later keys were deleted. A run
      // that ended before its first copy tried nothing: no reason to wait.
      if (!page.pageDone && nextCursor === claimedApp.list_cursor && countCopies(run) > priorCopies)
        await deltaGcDeferApp.run(tx, { appId: claimedApp.app_id })
    })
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
  const run: GcRun = { deadline: startedAt + DELTA_GC_BUDGET_MS, stalled: false, copies: { copied: 0, failed: 0, timedOut: 0 } }
  const pool = await getPgClient(c, false)
  try {
    const db = gcDb(pool)
    if (canStart(run))
      await repairUnsettledDeletes(c, db, run)
    // Former-owner prefixes get up to a third of the budget first, so busy
    // live apps cannot postpone them indefinitely; a stall stops the run.
    if (canStart(run)) {
      const orphanRun: GcRun = { deadline: Math.min(run.deadline, Date.now() + DELTA_GC_BUDGET_MS / 3), stalled: false, copies: run.copies }
      await drainOrphanPrefixes(c, db, orphanRun)
      run.stalled ||= orphanRun.stalled
    }
    const claimedApps = await pageClaimedApps(c, db, run)
    // stalled: storage calls timed out and cut this run short.
    cloudlog({ requestId: c.get('requestId'), message: 'delta gc run done', apps: claimedApps, durationMs: Date.now() - startedAt, stalled: run.stalled, ...run.copies })
    return c.json(BRES)
  }
  finally {
    await closeClient(c, pool)
  }
})
