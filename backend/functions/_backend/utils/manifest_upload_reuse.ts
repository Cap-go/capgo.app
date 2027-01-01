import type { Context } from 'hono'
import type { ManifestSizeReceiptEvidence } from './manifest_size_receipt.ts'
import { cloudlog } from './logging.ts'
import { createManifestSizeReceiptSigner, getManifestReceiptBucket, MANIFEST_SIZE_RECEIPT_CONCURRENCY } from './manifest_size_receipt.ts'
import { s3 } from './s3.ts'
import { getEnv } from './utils.ts'

/**
 * Server-side existence check for `request_manifest_upload`.
 *
 * The CLI used to probe every delta file with its own GET (up to 10,000 round
 * trips). The server can answer most of that with one listing page per 1,000
 * keys, or a few HEADs, and sign the same `r2_read` size receipt the files read
 * route signs. Any storage failure only drops the entry back to
 * `upload_if_doesnt_exist`, where the CLI keeps its own check.
 *
 * The CLI checks 50 files at a time, a Worker only 6, so the server stops as soon
 * as leaving the rest to the CLI is faster than proving it here.
 */

export interface StoredManifestObject {
  size: number
  etag: string | null
  lastModified: number | null
}

export interface ManifestUploadObjectReader {
  head: (key: string) => Promise<StoredManifestObject | null>
  listPage: (prefix: string, continuationToken: string | null) => Promise<{
    objects: Array<StoredManifestObject & { key: string }>
    nextToken: string | null
  }>
}

export interface FoundManifestObject {
  object: StoredManifestObject
  /** Taken before the storage call that proved the object, like the files read route. */
  readStartedAt: number
}

export interface FindExistingManifestObjectsOptions {
  /** Storage calls (list pages plus HEADs) this request may spend. */
  subrequestBudget?: number
  listPageBudget?: number
  concurrency?: number
  deadlineMs?: number
  /** Prefer listing the prefix even for small manifests (e.g., per-version encrypted prefixes). */
  preferList?: boolean
  now?: () => number
}

// Workers allow 10k subrequests per request; stay well under it so the rest of
// the request (Postgres, logging) always fits.
export const MANIFEST_REUSE_SUBREQUEST_BUDGET = 2_000
export const MANIFEST_REUSE_LIST_PAGE_BUDGET = 200
// A Worker invocation has at most 6 calls waiting for an answer; more only queue.
export const MANIFEST_REUSE_CONCURRENCY = 6
// Never wait longer than the CLI needs to check the same files, within these bounds.
export const MANIFEST_REUSE_MIN_DEADLINE_MS = 2_500
export const MANIFEST_REUSE_DEADLINE_MS = 10_000
// What one unproven file costs the CLI (production median, 50 checks at a time).
const CLIENT_CHECK_MS_PER_FILE = 10
// Up to this many entries, HEADs are faster than listing a shared prefix.
export const MANIFEST_REUSE_HEAD_ONLY_MAX_ENTRIES = 32
// Up to this many remaining pages, following the first listing beats opening one per shard.
const SEQUENTIAL_LIST_MAX_PAGES = 3

/**
 * Short, non-sensitive label for a storage failure (error name, code, HTTP status),
 * so a failed existence proof shows its cause in logs. Never includes keys, URLs or messages.
 */
export function describeStorageFailure(error: unknown): string {
  if (error === null)
    return 'null'
  if (typeof error !== 'object')
    return typeof error
  const err = error as {
    name?: unknown
    code?: unknown
    statusCode?: unknown
    message?: unknown
    cause?: { code?: unknown }
    $metadata?: { httpStatusCode?: unknown }
  }
  // statObject only carries the HTTP status in its message; keep just the 3 digit status.
  const messageStatus = typeof err.message === 'string' ? /\b(?:returned|status) (\d{3})\b/.exec(err.message)?.[1] : undefined
  const parts = [err.name, err.code ?? err.cause?.code, err.statusCode ?? err.$metadata?.httpStatusCode ?? messageStatus]
    .filter(part => typeof part === 'string' || typeof part === 'number')
    .map(part => String(part).slice(0, 64))
  return parts.length > 0 ? parts.join(':') : 'unknown'
}

/** Wanted keys grouped by the first character after the prefix: listing `shard` answers all of them. */
function shardPaths(prefix: string, paths: Iterable<string>): Map<string, string[]> {
  const shards = new Map<string, string[]>()
  for (const path of paths) {
    const first = path.codePointAt(prefix.length)
    const shard = first === undefined ? prefix : prefix + String.fromCodePoint(first)
    const group = shards.get(shard)
    if (group)
      group.push(path)
    else
      shards.set(shard, [path])
  }
  return shards
}

async function headPaths(
  reader: ManifestUploadObjectReader,
  paths: string[],
  found: Map<string, FoundManifestObject>,
  checkedMissing: Set<string>,
  concurrency: number,
  deadline: number,
  now: () => number,
  onFailure: (error: unknown) => void = () => undefined,
): Promise<number> {
  let nextIndex = 0
  let failures = 0
  const workers = Array.from({ length: Math.min(concurrency, paths.length) }, async () => {
    while (nextIndex < paths.length && now() < deadline) {
      const path = paths[nextIndex++]!
      const readStartedAt = now()
      try {
        const object = await reader.head(path)
        if (object)
          found.set(path, { object, readStartedAt })
        else
          checkedMissing.add(path)
      }
      catch (error) {
        failures++
        onFailure(error)
      }
    }
  })
  await Promise.all(workers)
  return failures
}

/**
 * Returns the objects that exist at exactly these keys, plus which keys were proven absent.
 * Entries that cannot be proven within the budget are left out, never guessed.
 */
export async function findExistingManifestObjects(
  reader: ManifestUploadObjectReader,
  prefix: string,
  paths: string[],
  options: FindExistingManifestObjectsOptions = {},
): Promise<{
  found: Map<string, FoundManifestObject>
  checkedMissing: Set<string>
  allMissingProven: boolean
  listPages: number
  heads: number
  failures: number
  timedOut: boolean
  firstFailure: string | null
}> {
  const now = options.now ?? Date.now
  const budget = Math.max(0, options.subrequestBudget ?? MANIFEST_REUSE_SUBREQUEST_BUDGET)
  const listPageBudget = Math.min(budget, Math.max(0, options.listPageBudget ?? MANIFEST_REUSE_LIST_PAGE_BUDGET))
  const concurrency = Math.max(1, options.concurrency ?? MANIFEST_REUSE_CONCURRENCY)
  const found = new Map<string, FoundManifestObject>()
  const checkedMissing = new Set<string>()
  const wanted = new Set(paths.filter(path => path.startsWith(prefix)))
  // A per-version encrypted prefix is usually a single page, which is always worth waiting for.
  const deadlineMs = options.deadlineMs ?? (options.preferList
    ? MANIFEST_REUSE_DEADLINE_MS
    : Math.min(MANIFEST_REUSE_DEADLINE_MS, Math.max(MANIFEST_REUSE_MIN_DEADLINE_MS, wanted.size * CLIENT_CHECK_MS_PER_FILE)))
  const deadline = now() + deadlineMs
  const stats = { listPages: 0, heads: 0, failures: 0 }
  let workExhaustive = false
  let firstFailure: string | null = null
  const recordFailure = (label: string) => {
    firstFailure ??= label
  }

  /**
   * Follows one listing page by page until every key is found. Only a listing that reached its
   * end without an error proves which of `keys` (every wanted key it can hold) are missing.
   */
  const list = async (listPrefix: string, keys: string[], token: string | null, maxPages = Number.POSITIVE_INFINITY) => {
    let lastKey = ''
    try {
      for (let page = 0; page < maxPages && stats.listPages < listPageBudget && now() < deadline && keys.some(key => !found.has(key)); page++) {
        const readStartedAt = now()
        stats.listPages++
        const listed = await reader.listPage(listPrefix, token)
        for (const object of listed.objects) {
          lastKey = object.key
          if (wanted.has(object.key))
            found.set(object.key, { object: { size: object.size, etag: object.etag, lastModified: object.lastModified }, readStartedAt })
        }
        token = listed.nextToken
        if (!token) {
          for (const path of keys) {
            if (!found.has(path))
              checkedMissing.add(path)
          }
          break
        }
      }
    }
    catch (error) {
      stats.failures++
      recordFailure(`list:${describeStorageFailure(error)}`)
    }
    return { token, lastKey }
  }

  const work = (async () => {
    if (wanted.size === 0) {
      workExhaustive = true
      return
    }
    let headsAreFast = false
    if (listPageBudget > 0 && (options.preferList || wanted.size > MANIFEST_REUSE_HEAD_ONLY_MAX_ENTRIES)) {
      const firstStartedAt = now()
      const wantedPaths = [...wanted]
      const { token, lastKey } = await list(prefix, wantedPaths, null, 1)
      const callMs = now() - firstStartedAt
      headsAreFast = callMs / concurrency <= CLIENT_CHECK_MS_PER_FILE
      if (token) {
        // The share of wanted keys the first page went past tells how many pages are left.
        const passed = wantedPaths.filter(path => path <= lastKey).length
        const pagesLeft = passed > 0 ? Math.max(1, (wanted.size - passed) / passed) : Number.POSITIVE_INFINITY
        const clientMs = (wanted.size - found.size) * CLIENT_CHECK_MS_PER_FILE
        if (pagesLeft <= SEQUENTIAL_LIST_MAX_PAGES) {
          if (Math.ceil(pagesLeft) * callMs <= clientMs)
            await list(prefix, wantedPaths, token)
        }
        else {
          const shards = [...shardPaths(prefix, wantedPaths)].filter(([, keys]) => keys.some(key => !found.has(key)))
          if (Math.ceil((pagesLeft + shards.length) / concurrency) * callMs <= clientMs) {
            await Promise.all(Array.from({ length: concurrency }, async () => {
              for (let shard = shards.shift(); shard; shard = shards.shift()) {
                // The shard is read again from its start, so drop what the first page said about it.
                for (const key of shard[1])
                  found.delete(key)
                await list(shard[0], shard[1], null)
              }
            }))
          }
        }
      }
    }

    // One HEAD per file is slower than the CLI's own checks, unless few files are left or storage is near.
    const unchecked = [...wanted].filter(path => !found.has(path) && !checkedMissing.has(path))
    if (unchecked.length <= MANIFEST_REUSE_HEAD_ONLY_MAX_ENTRIES || headsAreFast) {
      const remaining = unchecked.slice(0, Math.max(0, budget - stats.listPages))
      stats.heads = remaining.length
      stats.failures += await headPaths(reader, remaining, found, checkedMissing, concurrency, deadline, now, error => recordFailure(`head:${describeStorageFailure(error)}`))
    }
    workExhaustive = stats.failures === 0 && found.size + checkedMissing.size === wanted.size
  })()

  // The deadline also bounds storage calls already in flight: a stalled listing or HEAD must not
  // hold upload authorization past it. Whatever was proven by then is returned; the rest stays
  // on the client-side existence check.
  let timer: ReturnType<typeof setTimeout> | undefined
  const expired = new Promise<'expired'>((resolve) => {
    timer = setTimeout(resolve, Math.max(0, deadlineMs), 'expired')
  })
  let timedOut = false
  try {
    if (await Promise.race([work.then(() => 'done' as const), expired]) === 'expired') {
      timedOut = true
      work.catch(() => undefined)
    }
  }
  finally {
    clearTimeout(timer)
  }
  // Snapshot: calls still in flight after the deadline must not change the returned sets.
  const foundSnapshot = new Map(found)
  const missingSnapshot = new Set(checkedMissing)
  const allMissingProven = !timedOut && workExhaustive && stats.failures === 0 && paths.every(path => foundSnapshot.has(path) || missingSnapshot.has(path))
  return { found: foundSnapshot, checkedMissing: missingSnapshot, allMissingProven, ...stats, timedOut, firstFailure }
}

export function manifestSizeReceiptEvidenceFromStoredObject(object: StoredManifestObject, readStartedAt: number): ManifestSizeReceiptEvidence {
  return {
    size: object.size,
    source: 'r2_read',
    evidenceAt: readStartedAt,
    uploadedAt: object.lastModified != null && object.lastModified > 0 ? object.lastModified : undefined,
    etag: object.etag ?? undefined,
  }
}

/** Receipts for every path proven to exist, plus paths proven absent. */
export async function createManifestReuseReceipts(
  reader: ManifestUploadObjectReader,
  secret: string,
  bucket: string,
  prefix: string,
  paths: string[],
  options: FindExistingManifestObjectsOptions = {},
): Promise<{
  receipts: Map<string, string>
  checkedMissing: Set<string>
  allMissingProven: boolean
  listPages: number
  heads: number
  failures: number
  timedOut: boolean
  firstFailure: string | null
}> {
  const receipts = new Map<string, string>()
  if (!secret || !bucket || paths.length === 0)
    return { receipts, checkedMissing: new Set(), allMissingProven: false, listPages: 0, heads: 0, failures: 0, timedOut: false, firstFailure: null }
  const result = await findExistingManifestObjects(reader, prefix, paths, options)
  let failures = result.failures
  let receiptFailures = 0
  let firstFailure = result.firstFailure
  if (result.found.size > 0) {
    let signer: Awaited<ReturnType<typeof createManifestSizeReceiptSigner>> | null = null
    try {
      signer = await createManifestSizeReceiptSigner(secret, bucket)
    }
    catch (error) {
      failures += result.found.size
      receiptFailures += result.found.size
      firstFailure ??= `receipt:${describeStorageFailure(error)}`
    }
    if (signer) {
      const entries = [...result.found.entries()]
      const signed = Array.from<string | null>({ length: entries.length }).fill(null)
      const errors = Array.from<unknown>({ length: entries.length })
      let nextIndex = 0
      const workers = Array.from({ length: Math.min(MANIFEST_SIZE_RECEIPT_CONCURRENCY, entries.length) }, async () => {
        while (nextIndex < entries.length) {
          const index = nextIndex++
          const [path, { object, readStartedAt }] = entries[index]!
          try {
            signed[index] = await signer.create(path, manifestSizeReceiptEvidenceFromStoredObject(object, readStartedAt))
          }
          catch (error) {
            errors[index] = error
          }
        }
      })
      await Promise.all(workers)
      for (let i = 0; i < entries.length; i++) {
        const receipt = signed[i]
        if (receipt !== null) {
          receipts.set(entries[i]![0], receipt)
        }
        else {
          failures++
          receiptFailures++
          firstFailure ??= `receipt:${describeStorageFailure(errors[i])}`
        }
      }
    }
  }
  // If any existing object failed receipt signing, it must fall back to upload_if_doesnt_exist (not 'upload').
  const allMissingProven = result.allMissingProven && receiptFailures === 0
  return {
    receipts,
    checkedMissing: result.checkedMissing,
    allMissingProven,
    listPages: result.listPages,
    heads: result.heads,
    failures,
    timedOut: result.timedOut,
    firstFailure,
  }
}

export function createR2ManifestObjectReader(bucket: R2Bucket): ManifestUploadObjectReader {
  return {
    head: async (key) => {
      const object = await bucket.head(key)
      if (!object)
        return null
      const lastModified = object.uploaded instanceof Date && Number.isFinite(object.uploaded.getTime())
        ? object.uploaded.getTime()
        : null
      return {
        size: object.size,
        etag: object.etag?.replaceAll('"', '') || null,
        lastModified,
      }
    },
    listPage: async (prefix, token) => {
      const listed = await bucket.list({ prefix, limit: 1_000, cursor: token ?? undefined })
      return {
        objects: listed.objects.map((object) => {
          const lastModified = object.uploaded instanceof Date && Number.isFinite(object.uploaded.getTime())
            ? object.uploaded.getTime()
            : null
          return {
            key: object.key,
            size: object.size,
            etag: object.etag?.replaceAll('"', '') || null,
            lastModified,
          }
        }),
        nextToken: listed.truncated ? listed.cursor : null,
      }
    },
  }
}

export function createStorageManifestObjectReader(c: Context): ManifestUploadObjectReader {
  return {
    head: key => s3.statObject(c, key),
    listPage: (prefix, token) => s3.listObjectMetadataPage(c, prefix, token),
  }
}

/**
 * Wiring for the endpoint: undefined when this deployment cannot sign receipts or
 * reach storage, so every entry keeps the client-side existence check.
 */
export function manifestReuseResolver(c: Context): ((
  prefix: string,
  paths: string[],
  options?: { preferList?: boolean },
) => Promise<{
  receipts: Map<string, string>
  checkedMissing: Set<string>
  allMissingProven: boolean
}>) | undefined {
  const secret = getEnv(c, 'MANIFEST_SIZE_RECEIPT_SECRET')
  if (!secret)
    return undefined
  const r2Bucket = c.env?.ATTACHMENT_BUCKET as R2Bucket | undefined
  const hasS3Credentials = Boolean(getEnv(c, 'S3_ACCESS_KEY_ID') && getEnv(c, 'S3_SECRET_ACCESS_KEY') && getEnv(c, 'S3_BUCKET'))
  if (!r2Bucket && !hasS3Credentials)
    return undefined
  const bucket = getManifestReceiptBucket(getEnv(c, 'ENV_NAME'))
  return async (prefix, paths, options) => {
    const startedAt = Date.now()
    const reader = r2Bucket ? createR2ManifestObjectReader(r2Bucket) : createStorageManifestObjectReader(c)
    const result = await createManifestReuseReceipts(reader, secret, bucket, prefix, paths, {
      preferList: options?.preferList,
    })
    cloudlog({
      requestId: c.get('requestId'),
      message: 'request_manifest_upload reuse check',
      reader: r2Bucket ? 'r2_binding' : 's3_http',
      entry_count: paths.length,
      reuse_count: result.receipts.size,
      missing_proven_count: result.checkedMissing.size,
      all_missing_proven: result.allMissingProven,
      list_pages: result.listPages,
      heads: result.heads,
      failures: result.failures,
      timed_out: result.timedOut,
      first_failure: result.firstFailure,
      elapsed_ms: Date.now() - startedAt,
    })
    return {
      receipts: result.receipts,
      checkedMissing: result.checkedMissing,
      allMissingProven: result.allMissingProven,
    }
  }
}
