import type { JsonInput } from 'reylo'
import type { MiddlewareKeyVariables } from '../utils/hono.ts'
import { Hono } from 'hono/tiny'
import type { ImageFolderEntry, ImageObjectEntry } from '../utils/image_storage.ts'
import type { PgClient } from '../utils/pg.ts'
import { BRES, middlewareAPISecret, simpleErrorWithStatus } from '../utils/hono.ts'
import { IMAGE_LIST_PAGE_SIZE, listImageObjectsPage, removeImages } from '../utils/image_storage.ts'
import { cloudlog, cloudlogErr } from '../utils/logging.ts'
import { closeClient, getPgClient, withPgTransaction } from '../utils/pg.ts'
import { queueWebhookDelivery } from '../utils/queries.generated.ts'
import {
  listExistingAppsByIds,
  listExistingOrgsLogoByIds,
  listExistingUsersImageUrlByIds,
} from './queries.generated.ts'

export const app = new Hono<MiddlewareKeyVariables>()

// The queue consumer aborts the HTTP call after 15s. Stop starting new pages
// well before that and re-enqueue a continuation message with the cursor so
// large buckets finish without burning queue retries.
const CLEANUP_BUDGET_MS = 10_000
// Flat listing page size (matches R2/S3 1,000-key maximum).
const LIST_PAGE_SIZE = IMAGE_LIST_PAGE_SIZE
// Matches LIST_PAGE_SIZE so each page takes at most 1 batched `= ANY(...)` DB query per table.
const LOOKUP_CHUNK_SIZE = 1_000
// Protect in-flight avatar/logo/onboarding uploads and cover Hyperdrive's 60s read cache TTL.
export const ORPHAN_IMAGE_GRACE_MS = 60 * 60 * 1000
// Hard ceiling on chained pgmq continuations per scheduled run to guard against runaway loops.
export const MAX_CONTINUATIONS = 100
// Stop early only when consecutive pages fail (e.g. prolonged DB/R2 outage), never on a single bad page.
export const MAX_CONSECUTIVE_PAGE_ERRORS = 5
const ORPHAN_IMAGES_QUEUE_NAME = 'cron_clean_orphan_images'
const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

function decodePathSegment(value: string) {
  try {
    return decodeURIComponent(value)
  }
  catch {
    return value
  }
}

function extractRawImageStoragePath(path?: string | null) {
  if (!path)
    return ''

  const pathWithoutQuery = path.split('?')[0]
  const signedUrlRegex = /\/storage\/v1\/object\/(?:public\/|sign\/)?images\/(.+)$/
  const signedUrlMatch = signedUrlRegex.exec(pathWithoutQuery)
  if (signedUrlMatch?.[1])
    return signedUrlMatch[1].replace(/^\/+/, '')

  return pathWithoutQuery.replace(/^\/+/, '').replace(/^images\//, '')
}

function matchesLinkedImagePath(objectPath: string, linkedPath?: string | null) {
  const rawLinkedPath = extractRawImageStoragePath(linkedPath)
  if (!rawLinkedPath)
    return false
  if (objectPath === rawLinkedPath)
    return true
  const decodedLinkedPath = decodePathSegment(rawLinkedPath).replace(/^\/+/, '')
  return objectPath === decodedLinkedPath
}

export function getStaleOrgLogoPaths(orgId: string, files: ImageFolderEntry[], linkedLogoPath?: string | null) {
  return files
    .filter(file => !file.isFolder)
    .map(file => `org/${orgId}/logo/${file.name}`)
    .filter(path => !matchesLinkedImagePath(path, linkedLogoPath))
}

export type ClassifiedImageObject
  = | { kind: 'user_avatar', path: string, userId: string, isDirectFile: boolean }
    | { kind: 'org_logo', path: string, orgId: string, isDirectFile: boolean }
    | { kind: 'org_app', path: string, orgId: string, appId: string }
    | { kind: 'org_other', path: string, orgId: string }

/**
 * Classifies a relative path under `images/` into its owning entity.
 * Returns `null` for `public/...`, malformed paths, or unrecognized layouts so
 * unknown objects are never deleted.
 */
export function classifyImageObjectPath(path: string): ClassifiedImageObject | null {
  if (!path || path.includes('\0'))
    return null
  const segments = path.split('/')
  if (segments.length < 2 || segments.some(segment => !segment || segment === '.' || segment === '..'))
    return null

  const [first, second, third] = segments
  if (first === 'org') {
    if (segments.length < 3 || !UUID_REGEX.test(second))
      return null
    if (third === 'logo') {
      return {
        kind: 'org_logo',
        path,
        orgId: second,
        // Direct logo file: `org/{orgId}/logo/{file}`
        isDirectFile: segments.length === 4,
      }
    }
    if (segments.length >= 4) {
      return {
        kind: 'org_app',
        path,
        orgId: second,
        appId: third,
      }
    }
    // Direct file under `org/{orgId}/{file}`: only orphaned when the org itself is gone.
    return { kind: 'org_other', path, orgId: second }
  }

  if (UUID_REGEX.test(first)) {
    return {
      kind: 'user_avatar',
      path,
      userId: first,
      // Direct avatar file: `{userId}/{file}`
      isDirectFile: segments.length === 2,
    }
  }

  return null
}

/**
 * Fail-closed grace window check: skip objects uploaded recently (or without a
 * valid timestamp) so in-flight uploads and Hyperdrive read-cache lag never
 * cause false deletions.
 */
export function isEligibleForOrphanCleanup(
  lastModified: Date | null,
  now: number,
  graceMs = ORPHAN_IMAGE_GRACE_MS,
): boolean {
  if (!lastModified)
    return false
  const modifiedMs = lastModified.getTime()
  return Number.isFinite(modifiedMs) && now - modifiedMs >= graceMs
}

function chunk<T>(items: T[], size: number): T[][] {
  const chunks: T[][] = []
  for (let i = 0; i < items.length; i += size)
    chunks.push(items.slice(i, i + size))
  return chunks
}

/**
 * Runs `worker` over `items` with bounded concurrency and stops starting new
 * items once `deadline` (epoch ms) has passed. Returns how many items started.
 */
export async function runWithDeadline<T>(
  items: T[],
  worker: (item: T) => Promise<void>,
  options: { concurrency: number, deadline: number, now?: () => number },
) {
  const now = options.now ?? Date.now
  let next = 0
  const runners = Array.from({ length: Math.min(options.concurrency, items.length) }, async () => {
    while (next < items.length && now() < options.deadline) {
      const item = items[next++]
      await worker(item)
    }
  })
  await Promise.all(runners)
  return next
}

interface CleanupStats {
  pagesScanned: number
  objectsScanned: number
  skippedRecent: number
  skippedUnrecognized: number
  deletedUserImages: number
  deletedOrgImages: number
  errors: number
  continued: boolean
  continuation: number
}

async function fetchExistingChunked<Row>(ids: string[], runChunk: (idsChunk: string[]) => Promise<Row[]>) {
  const rows: Row[] = []
  for (const idsChunk of chunk(ids, LOOKUP_CHUNK_SIZE))
    rows.push(...await runChunk(idsChunk))
  return rows
}

function parseContinuationPayload(raw: unknown): { cursor: string | null, continuation: number } {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw))
    return { cursor: null, continuation: 0 }
  const record = raw as Record<string, unknown>
  const cursor = typeof record.cursor === 'string' && record.cursor.length > 0 ? record.cursor : null
  const continuation = typeof record.continuation === 'number'
    && Number.isInteger(record.continuation)
    && record.continuation >= 0
    ? record.continuation
    : 0
  return { cursor, continuation }
}

interface PageLookupResult {
  usersById: Map<string, { id: string, image_url: string | null }> | null
  orgsById: Map<string, { id: string, logo: string | null }> | null
  existingAppIds: Set<string> | null
  failed: boolean
}

async function resolvePageReferences(
  pg: PgClient,
  classified: ClassifiedImageObject[],
  onError: (stage: string, error: unknown) => void,
): Promise<PageLookupResult> {
  const userIds = new Set<string>()
  const orgIds = new Set<string>()

  for (const item of classified) {
    if (item.kind === 'user_avatar')
      userIds.add(item.userId)
    else
      orgIds.add(item.orgId)
  }

  let usersById: Map<string, { id: string, image_url: string | null }> | null = new Map()
  let orgsById: Map<string, { id: string, logo: string | null }> | null = new Map()
  let existingAppIds: Set<string> | null = new Set()
  let failed = false

  if (userIds.size > 0) {
    try {
      const users = await fetchExistingChunked([...userIds], idsChunk => listExistingUsersImageUrlByIds.run(pg, { userIds: idsChunk }))
      usersById = new Map(users.map(user => [user.id, user]))
    }
    catch (error) {
      usersById = null
      failed = true
      onError('users lookup failed', error)
    }
  }

  if (orgIds.size > 0) {
    try {
      const orgs = await fetchExistingChunked([...orgIds], idsChunk => listExistingOrgsLogoByIds.run(pg, { orgIds: idsChunk }))
      orgsById = new Map(orgs.map(org => [org.id, org]))
    }
    catch (error) {
      orgsById = null
      existingAppIds = null
      failed = true
      onError('orgs lookup failed', error)
    }
  }

  if (orgsById) {
    const appIds = new Set<string>()
    for (const item of classified) {
      if (item.kind === 'org_app' && orgsById.has(item.orgId))
        appIds.add(item.appId)
    }
    if (appIds.size > 0) {
      try {
        const apps = await fetchExistingChunked([...appIds], idsChunk => listExistingAppsByIds.run(pg, { appIds: idsChunk }))
        existingAppIds = new Set(apps.map(row => row.app_id))
      }
      catch (error) {
        existingAppIds = null
        failed = true
        onError('apps lookup failed', error)
      }
    }
  }

  return { usersById, orgsById, existingAppIds, failed }
}

function collectVerifiedOrphans(
  classified: ClassifiedImageObject[],
  refs: PageLookupResult,
): { userOrphans: string[], orgOrphans: string[] } {
  const userOrphans: string[] = []
  const orgOrphans: string[] = []

  for (const item of classified) {
    if (item.kind === 'user_avatar') {
      if (!refs.usersById)
        continue
      const user = refs.usersById.get(item.userId)
      if (!user) {
        userOrphans.push(item.path)
      }
      else if (item.isDirectFile && !matchesLinkedImagePath(item.path, user.image_url)) {
        userOrphans.push(item.path)
      }
      continue
    }

    if (!refs.orgsById)
      continue
    const org = refs.orgsById.get(item.orgId)
    if (!org) {
      orgOrphans.push(item.path)
      continue
    }

    if (item.kind === 'org_logo') {
      if (item.isDirectFile && !matchesLinkedImagePath(item.path, org.logo))
        orgOrphans.push(item.path)
    }
    else if (item.kind === 'org_app') {
      if (refs.existingAppIds && !refs.existingAppIds.has(item.appId))
        orgOrphans.push(item.path)
    }
  }

  return { userOrphans, orgOrphans }
}

function filterAndClassifyPage(objects: ImageObjectEntry[], now: number, stats: CleanupStats): ClassifiedImageObject[] {
  const classified: ClassifiedImageObject[] = []
  for (const entry of objects) {
    if (!isEligibleForOrphanCleanup(entry.lastModified, now)) {
      stats.skippedRecent++
      continue
    }
    const parsed = classifyImageObjectPath(entry.path)
    if (!parsed) {
      stats.skippedUnrecognized++
      continue
    }
    classified.push(parsed)
  }
  return classified
}

async function enqueueContinuation(pg: PgClient, cursor: string | null, continuation: number) {
  const message = {
    function_name: ORPHAN_IMAGES_QUEUE_NAME,
    function_type: 'cloudflare',
    payload: { cursor, continuation },
  }
  // In a transaction so Hyperdrive never serves a bare SELECT pgmq.send() from cache.
  await withPgTransaction(pg, tx => queueWebhookDelivery.run(tx, {
    queueName: ORPHAN_IMAGES_QUEUE_NAME,
    message: message as unknown as JsonInput,
  }))
}

// This CRON job cleans up orphaned images from image storage (R2 / S3):
// - User avatars stored at: images/{user_id}/*
// - Org logos stored at: images/org/{org_id}/logo/*
// - App icons stored at: images/org/{org_id}/{app_id}/*
// Scans flat 1,000-object pages under `images/`, verifies ownership with at
// most 3 batched DB queries per page, protects objects within the grace window,
// and batch-deletes verified orphans. If a very large bucket exceeds the 10s
// run budget, re-enqueues a continuation message with the cursor so the entire
// bucket is covered without starving accounts past #1,000.
app.post('/', middlewareAPISecret, async (c) => {
  const rawBody = await c.req.json().catch(() => null)
  const initial = parseContinuationPayload(rawBody)
  cloudlog({
    requestId: c.get('requestId'),
    message: 'starting cron_clean_orphan_images',
    resumed: initial.cursor !== null,
    continuation: initial.continuation,
  })

  const startTime = Date.now()
  const deadline = startTime + CLEANUP_BUDGET_MS
  const stats: CleanupStats = {
    pagesScanned: 0,
    objectsScanned: 0,
    skippedRecent: 0,
    skippedUnrecognized: 0,
    deletedUserImages: 0,
    deletedOrgImages: 0,
    errors: 0,
    continued: false,
    continuation: initial.continuation,
  }

  let cursor = initial.cursor
  let abortedOnError = false
  let scanCompleted = false
  let consecutivePageErrors = 0
  let continuationEnqueueFailed = false

  const pg = await getPgClient(c)
  try {
    while (Date.now() < deadline) {
      let page
      try {
        page = await listImageObjectsPage(c, '', cursor, LIST_PAGE_SIZE)
      }
      catch (error) {
        cloudlogErr({ requestId: c.get('requestId'), message: 'error listing image objects page', error, cursor })
        stats.errors++
        abortedOnError = true
        break
      }

      stats.pagesScanned++
      stats.objectsScanned += page.objects.length

      let pageHadError = false
      const classified = filterAndClassifyPage(page.objects, Date.now(), stats)
      if (classified.length > 0) {
        const refs = await resolvePageReferences(pg, classified, (stage, error) => {
          cloudlogErr({ requestId: c.get('requestId'), message: `error in orphan image ${stage}`, error })
          stats.errors++
        })

        // Never delete any object whose owning DB lookup failed.
        const { userOrphans, orgOrphans } = collectVerifiedOrphans(classified, refs)
        const pathsToDelete = [...userOrphans, ...orgOrphans]

        if (pathsToDelete.length > 0) {
          if (Date.now() >= deadline) {
            // Stop before deleting so the continuation re-scans this page cleanly.
            break
          }
          try {
            await removeImages(c, pathsToDelete)
            stats.deletedUserImages += userOrphans.length
            stats.deletedOrgImages += orgOrphans.length
            cloudlog({
              requestId: c.get('requestId'),
              message: 'deleted orphaned images batch',
              user_count: userOrphans.length,
              org_count: orgOrphans.length,
              page: stats.pagesScanned,
            })
          }
          catch (error) {
            cloudlogErr({ requestId: c.get('requestId'), message: 'error deleting orphaned images batch', error, count: pathsToDelete.length })
            stats.errors++
            pageHadError = true
          }
        }

        if (refs.failed)
          pageHadError = true
      }

      if (pageHadError) {
        consecutivePageErrors++
        if (consecutivePageErrors >= MAX_CONSECUTIVE_PAGE_ERRORS) {
          abortedOnError = true
          break
        }
      }
      else {
        consecutivePageErrors = 0
      }

      if (!page.nextCursor) {
        cursor = null
        scanCompleted = true
        break
      }
      if (page.nextCursor === cursor) {
        cloudlogErr({ requestId: c.get('requestId'), message: 'non-advancing image listing cursor, stopping scan', cursor })
        stats.errors++
        cursor = null
        abortedOnError = true
        break
      }
      cursor = page.nextCursor
    }

    if (!abortedOnError && !scanCompleted) {
      if (initial.continuation < MAX_CONTINUATIONS) {
        try {
          await enqueueContinuation(pg, cursor, initial.continuation + 1)
          stats.continued = true
        }
        catch (error) {
          cloudlogErr({ requestId: c.get('requestId'), message: 'error enqueueing orphan image cleanup continuation', error, continuation: initial.continuation + 1 })
          stats.errors++
          continuationEnqueueFailed = true
        }
      }
      else {
        cloudlog({
          requestId: c.get('requestId'),
          message: 'orphan image cleanup reached max continuations, stopping until next scheduled run',
          continuation: initial.continuation,
        })
      }
    }
  }
  finally {
    closeClient(c, pg)
  }

  cloudlog({
    requestId: c.get('requestId'),
    context: 'orphan image cleanup completed',
    duration_ms: Date.now() - startTime,
    pages_scanned: stats.pagesScanned,
    objects_scanned: stats.objectsScanned,
    skipped_recent: stats.skippedRecent,
    skipped_unrecognized: stats.skippedUnrecognized,
    deleted_user_images: stats.deletedUserImages,
    deleted_org_images: stats.deletedOrgImages,
    continued: stats.continued,
    continuation: stats.continuation,
    errors: stats.errors,
  })

  if (continuationEnqueueFailed)
    return simpleErrorWithStatus(c, 500, 'enqueue_continuation_failed', 'Failed to enqueue orphan image cleanup continuation')

  return c.json(BRES)
})
