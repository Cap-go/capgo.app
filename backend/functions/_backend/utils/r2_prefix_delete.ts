import type { Context } from 'hono'
import type { PrefixDeleteResult } from './s3.ts'
import { cloudlog } from './logging.ts'
import { s3 } from './s3.ts'
import { getEnv } from './utils.ts'

// R2 bucket.list({ limit }) and bucket.delete(keys) both accept up to 1,000 keys per call.
const R2_PREFIX_DELETE_BATCH_SIZE = 1_000

type R2PrefixDeleteBucket = Pick<R2Bucket, 'list' | 'delete'>

interface DeleteObjectsWithPrefixFastOptions {
  /** Epoch ms after which no new list/delete operations are started. */
  deadline?: number
  /** Relative budget in ms from call start (ignored when `deadline` is provided). */
  budgetMs?: number
}

function expectedAttachmentBucketName(envName: string): string | null {
  if (envName.endsWith('-prod'))
    return 'capgo'
  if (envName.endsWith('-preprod'))
    return 'capgo-preprod'
  if (envName.endsWith('-local'))
    return 'capgo-local'
  return null
}

// Mirrors imageR2Bucket() in utils/image_storage.ts: only use the direct R2 binding
// when ATTACHMENT_BUCKET is present with list/delete methods and does not disagree
// with S3_BUCKET for the worker's ENV_NAME. Local, selfhost, custom-bucket, and
// mismatched environments fall back cleanly to s3.deleteObjectsWithPrefix().
function directR2PrefixBucket(c: Context): R2PrefixDeleteBucket | undefined {
  const bucket = (c.env as { ATTACHMENT_BUCKET?: unknown } | undefined)?.ATTACHMENT_BUCKET
  if (!bucket || typeof bucket !== 'object' || typeof (bucket as R2Bucket).list !== 'function' || typeof (bucket as R2Bucket).delete !== 'function')
    return undefined
  const envName = getEnv(c, 'ENV_NAME').trim()
  const configuredBucket = getEnv(c, 'S3_BUCKET').trim()
  if (envName && configuredBucket) {
    const boundBucket = expectedAttachmentBucketName(envName)
    if (!boundBucket || boundBucket !== configuredBucket)
      return undefined
  }
  return bucket as R2PrefixDeleteBucket
}

function resolveDeadline(options: DeleteObjectsWithPrefixFastOptions): number | undefined {
  if (options.deadline !== undefined)
    return options.deadline
  if (options.budgetMs !== undefined)
    return Date.now() + options.budgetMs
  return undefined
}

interface DeleteChunksOutcome {
  deleted: number
  failed: number
  stoppedByDeadline: boolean
  lastError: unknown
}

async function deleteKeyChunks(
  bucket: R2PrefixDeleteBucket,
  keys: string[],
  deadline: number | undefined,
): Promise<DeleteChunksOutcome> {
  let deleted = 0
  let failed = 0
  for (let i = 0; i < keys.length; i += R2_PREFIX_DELETE_BATCH_SIZE) {
    if (deadline !== undefined && Date.now() >= deadline)
      return { deleted, failed, stoppedByDeadline: true, lastError: undefined }
    const batch = keys.slice(i, i + R2_PREFIX_DELETE_BATCH_SIZE)
    try {
      await bucket.delete(batch)
      deleted += batch.length
    }
    catch (error) {
      failed += batch.length
      return { deleted, failed, stoppedByDeadline: false, lastError: error }
    }
  }
  return { deleted, failed, stoppedByDeadline: false, lastError: undefined }
}

type PipelinedListOutcome =
  | { ok: true, page: R2Objects }
  | { ok: false, error: unknown }

/**
 * Deletes every object under `prefix` using the direct R2 `ATTACHMENT_BUCKET`
 * binding when available and safe, pipelining the next `bucket.list()` page
 * while awaiting the current `bucket.delete()` batch (bounded to 2 concurrent
 * ops, zero timers, and every in-flight promise settled before returning).
 * Falls back to `s3.deleteObjectsWithPrefix()` when `ATTACHMENT_BUCKET` is
 * unavailable or disagrees with `S3_BUCKET` for `ENV_NAME`.
 */
export async function deleteObjectsWithPrefixFast(
  c: Context,
  prefix: string,
  options: DeleteObjectsWithPrefixFastOptions = {},
): Promise<PrefixDeleteResult> {
  // An empty or slash-only prefix would target the whole bucket.
  if (!prefix || !prefix.replaceAll('/', '').trim())
    throw new Error('deleteObjectsWithPrefixFast requires a non-empty prefix')

  const deadline = resolveDeadline(options)
  const bucket = directR2PrefixBucket(c)
  if (!bucket)
    return s3.deleteObjectsWithPrefix(c, prefix, deadline !== undefined ? { deadline } : {})

  const isExpired = () => deadline !== undefined && Date.now() >= deadline
  if (isExpired())
    return { deleted: 0, failed: 0, done: false }

  let deleted = 0
  let failed = 0
  let lastCursor: string | undefined
  let currentPage: R2Objects = await bucket.list({
    prefix,
    limit: R2_PREFIX_DELETE_BATCH_SIZE,
  })

  while (true) {
    const keys = currentPage.objects.map(object => object.key)
    const hasMorePages = currentPage.truncated
    const nextCursor = currentPage.truncated && currentPage.cursor ? currentPage.cursor : undefined
    const stuckCursor = nextCursor !== undefined && nextCursor === lastCursor

    if (keys.length === 0) {
      if (!hasMorePages)
        return { deleted, failed, done: failed === 0 }
      if (!nextCursor || stuckCursor || isExpired())
        return { deleted, failed, done: false }
      lastCursor = nextCursor
      currentPage = await bucket.list({
        prefix,
        limit: R2_PREFIX_DELETE_BATCH_SIZE,
        cursor: nextCursor,
      })
      continue
    }

    if (isExpired())
      return { deleted, failed, done: false }

    // Pipeline at most 2 ops: delete current page while prefetching the next
    // page's cursor (strictly > current page keys). Both promises are always
    // settled before leaving the iteration so no subrequest leaks in a DO.
    const canPrefetchNext = nextCursor !== undefined && !stuckCursor
    const deletePromise = deleteKeyChunks(bucket, keys, deadline)
    const nextListPromise: Promise<PipelinedListOutcome> | null = canPrefetchNext
      ? bucket.list({
          prefix,
          limit: R2_PREFIX_DELETE_BATCH_SIZE,
          cursor: nextCursor,
        }).then(
          page => ({ ok: true as const, page }),
          error => ({ ok: false as const, error }),
        )
      : null

    const [deleteOutcome, nextListOutcome] = nextListPromise
      ? await Promise.all([deletePromise, nextListPromise])
      : [await deletePromise, null]

    deleted += deleteOutcome.deleted
    failed += deleteOutcome.failed

    if (deleteOutcome.failed > 0) {
      cloudlog({
        requestId: c.get('requestId'),
        message: 'deleteObjectsWithPrefixFast R2 delete failed',
        prefix,
        deleted,
        failed,
        error: deleteOutcome.lastError,
      })
      return { deleted, failed, done: false }
    }

    if (deleteOutcome.stoppedByDeadline)
      return { deleted, failed, done: false }

    if (!hasMorePages)
      return { deleted, failed, done: failed === 0 }

    if (!nextCursor || stuckCursor || !nextListOutcome)
      return { deleted, failed, done: false }

    if (!nextListOutcome.ok) {
      cloudlog({
        requestId: c.get('requestId'),
        message: 'deleteObjectsWithPrefixFast R2 list failed',
        prefix,
        deleted,
        failed,
        error: nextListOutcome.error,
      })
      return { deleted, failed, done: false }
    }

    lastCursor = nextCursor
    currentPage = nextListOutcome.page
  }
}
