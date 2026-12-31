import type { Context } from 'hono'
import type { PluginNotificationQueueItem } from './plugin_notification_queue.ts'
import { parseCronExpression } from './cron.ts'
import { deliverQueuedPluginNotifications } from '../triggers/plugin_notifications.ts'
import { mapWithConcurrency } from './concurrency.ts'
import { cloudlog, cloudlogErr, serializeError } from './logging.ts'
import { MAX_PLUGIN_NOTIFICATION_BATCH, parsePluginNotificationQueueItem, PLUGIN_NOTIFICATION_QUEUE_PREFIX, suppressPluginNotificationQueue } from './plugin_notification_queue.ts'
import { getEnv } from './utils.ts'

const PLUGIN_NOTIFICATION_FLUSH_LIMIT = 100
export const PLUGIN_NOTIFICATION_KV_CONCURRENCY = 16
/** Per HTTP transfer timeout only, not the whole flush. Scheduled API flush delivers in-process without this signal. Aborting the request does not prove server-side work stopped. */
export const PLUGIN_NOTIFICATION_TRIGGER_TIMEOUT_MS = 15_000
const PLUGIN_NOTIFICATION_PROCESSING_PREFIX = 'plugin:notif:processing:v1:'
const PLUGIN_NOTIFICATION_PROCESSING_TTL_SECONDS = 120
const PLUGIN_NOTIFICATION_THROTTLE_FALLBACK_TTL_SECONDS = 60
const PLUGIN_NOTIFICATION_THROTTLE_MIN_TTL_SECONDS = 60
const PLUGIN_NOTIFICATION_NO_RECIPIENTS_THROTTLE_TTL_SECONDS = 24 * 60 * 60
const PLUGIN_NOTIFICATION_THROTTLE_MAX_TTL_SECONDS = 7 * 24 * 60 * 60

export interface PluginNotificationFlushResult {
  status: 'ok'
  scanned: number
  transferred: number
  deleted: number
  failed: number
}

interface PluginNotificationTriggerItemResult {
  lastSendAt?: string
  reason?: string
  status?: string
}

interface PluginNotificationTriggerBody {
  invalid?: number
  moreInfo?: {
    invalid?: number
    results?: PluginNotificationTriggerItemResult[]
  }
  results?: PluginNotificationTriggerItemResult[]
}

interface PluginNotificationBatchTransferResult {
  accepted: boolean
  itemResults?: PluginNotificationTriggerItemResult[]
}

type ScannedQueueEntry
  = | { kind: 'deleted' }
    | { kind: 'locked' }
    | { kind: 'reserved', item: PluginNotificationQueueItem, itemKey: string, processingKey: string }

function getPluginNotificationTriggerUrl(c: Context) {
  // Triggers run in the API worker only (no Supabase Edge Functions).
  const cfUrl = getEnv(c, 'CLOUDFLARE_FUNCTION_URL')
  return cfUrl ? `${cfUrl}/triggers/plugin_notifications` : null
}

function getPluginNotificationThrottleTtlSeconds(
  c: Context,
  item: PluginNotificationQueueItem,
  lastSendAt: string,
  options: { skipIfExpired?: boolean } = {},
): number | null {
  try {
    const interval = parseCronExpression(item.cron)
    const nextDate = interval.getNextDate(new Date(lastSendAt))
    const diffMs = nextDate.getTime() - Date.now()
    if (options.skipIfExpired && diffMs <= 0)
      return null
    return Math.max(PLUGIN_NOTIFICATION_THROTTLE_MIN_TTL_SECONDS, Math.min(Math.ceil(diffMs / 1000), PLUGIN_NOTIFICATION_THROTTLE_MAX_TTL_SECONDS))
  }
  catch (error) {
    cloudlogErr({ requestId: c.get('requestId'), message: 'Plugin notification throttle TTL calculation failed', type: item.type, eventName: item.eventName, orgId: item.orgId, error: serializeError(error) })
    return PLUGIN_NOTIFICATION_THROTTLE_FALLBACK_TTL_SECONDS
  }
}

function getPluginNotificationSuppressionTtlSeconds(
  c: Context,
  item: PluginNotificationQueueItem,
  itemResult: PluginNotificationTriggerItemResult | undefined,
): number | null {
  if (!itemResult?.status)
    return null

  if (itemResult.status === 'throttled' && itemResult.lastSendAt)
    return getPluginNotificationThrottleTtlSeconds(c, item, itemResult.lastSendAt)

  if (item.type === 'org_members') {
    // One-time org_members notifications are permanently claimed in Postgres
    // once delivered or settled as already_claimed/org_not_found.
    if (itemResult.status === 'delivered')
      return PLUGIN_NOTIFICATION_THROTTLE_MAX_TTL_SECONDS
    if (itemResult.status === 'settled') {
      if (itemResult.reason === 'already_claimed' || itemResult.reason === 'org_not_found')
        return PLUGIN_NOTIFICATION_THROTTLE_MAX_TTL_SECONDS
      // Bound no_recipients, below_legacy_threshold, analytics_unavailable
      // (and unknown settled reasons from older triggers) to 24h so newly added
      // admins or apps crossing the threshold can be re-evaluated daily without
      // minute-by-minute KV or Analytics Engine churn.
      return PLUGIN_NOTIFICATION_NO_RECIPIENTS_THROTTLE_TTL_SECONDS
    }
    return null
  }

  if (itemResult.status === 'delivered' && itemResult.lastSendAt)
    return getPluginNotificationThrottleTtlSeconds(c, item, itemResult.lastSendAt, { skipIfExpired: true })

  return null
}

function parseTriggerBody(rawBody: string): PluginNotificationTriggerBody | null {
  if (!rawBody)
    return null
  try {
    const parsed = JSON.parse(rawBody)
    if (parsed && typeof parsed === 'object')
      return parsed as PluginNotificationTriggerBody
  }
  catch {
    // Non-JSON upstream error (e.g. Cloudflare 522 HTML page).
  }
  return null
}

function getAlignedItemResults(
  results: PluginNotificationTriggerItemResult[] | undefined,
  invalidCount: number | undefined,
  expectedCount: number,
): PluginNotificationTriggerItemResult[] | undefined {
  if ((invalidCount ?? 0) !== 0)
    return undefined
  if (!Array.isArray(results) || results.length !== expectedCount)
    return undefined
  return results
}

function isBatchItemAccepted(
  transfer: PluginNotificationBatchTransferResult,
  itemResult: PluginNotificationTriggerItemResult | undefined,
): boolean {
  if (itemResult?.status === 'failed')
    return false
  if (itemResult?.status === 'delivered' || itemResult?.status === 'throttled' || itemResult?.status === 'settled')
    return true
  return transfer.accepted
}

async function postPluginNotificationBatch(c: Context, items: PluginNotificationQueueItem[]): Promise<PluginNotificationBatchTransferResult> {
  // Cron flush runs on the API worker: deliver in-process to avoid brittle self-HTTP (prod 522s).
  if (c.get('deliverPluginNotificationsInProcess')) {
    const result = await deliverQueuedPluginNotifications(c, items)
    const itemResults = getAlignedItemResults(result.results, result.invalid, items.length)
    if (result.failed > 0) {
      // Summary only: each failed item already logged its own cause. Keep this
      // off the error console so Workers Issues groups the real cause, not this.
      cloudlog({
        requestId: c.get('requestId'),
        message: 'Plugin notification in-process transfer failed',
        failed: result.failed,
        processed: result.processed,
        throttled: result.throttled,
        invalid: result.invalid,
      })
      return { accepted: false, itemResults }
    }
    return { accepted: true, itemResults }
  }

  const url = getPluginNotificationTriggerUrl(c)
  const apiSecret = getEnv(c, 'API_SECRET')
  if (!url || !apiSecret) {
    cloudlogErr({ requestId: c.get('requestId'), message: 'Plugin notification trigger config missing', hasUrl: Boolean(url), hasApiSecret: Boolean(apiSecret) })
    return { accepted: false }
  }

  const response = await fetch(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'apisecret': apiSecret,
    },
    body: JSON.stringify({ items }),
    signal: AbortSignal.timeout(PLUGIN_NOTIFICATION_TRIGGER_TIMEOUT_MS),
  })

  if (response.ok) {
    const body = await response.json().catch(() => null) as PluginNotificationTriggerBody | null
    const itemResults = getAlignedItemResults(body?.results, body?.invalid, items.length)
    return { accepted: true, itemResults }
  }

  const body = await response.text().catch(() => '')
  cloudlogErr({ requestId: c.get('requestId'), message: 'Plugin notification trigger transfer failed', url, status: response.status, statusText: response.statusText, body })
  const parsedBody = parseTriggerBody(body)
  const itemResults = getAlignedItemResults(
    parsedBody?.moreInfo?.results ?? parsedBody?.results,
    parsedBody?.moreInfo?.invalid ?? parsedBody?.invalid,
    items.length,
  )
  return { accepted: false, itemResults }
}

function buildProcessingKey(queueKey: string) {
  const suffix = queueKey.startsWith(PLUGIN_NOTIFICATION_QUEUE_PREFIX)
    ? queueKey.slice(PLUGIN_NOTIFICATION_QUEUE_PREFIX.length)
    : encodeURIComponent(queueKey)
  return `${PLUGIN_NOTIFICATION_PROCESSING_PREFIX}${suffix}`
}

async function reserveQueueItem(store: KVNamespace, queueKey: string) {
  const processingKey = buildProcessingKey(queueKey)
  const existingLock = await store.get(processingKey)
  if (existingLock)
    return null

  await store.put(processingKey, new Date().toISOString(), { expirationTtl: PLUGIN_NOTIFICATION_PROCESSING_TTL_SECONDS })
  return processingKey
}

async function releaseProcessingKeysSafely(c: Context, store: KVNamespace, processingKeys: string[]) {
  if (processingKeys.length === 0)
    return

  await mapWithConcurrency(processingKeys, PLUGIN_NOTIFICATION_KV_CONCURRENCY, async (key) => {
    try {
      await store.delete(key)
    }
    catch (error) {
      cloudlogErr({ requestId: c.get('requestId'), message: 'Plugin notification queue lock release failed', key, error: serializeError(error) })
    }
  })
}

async function processBatch(
  c: Context,
  store: KVNamespace,
  items: PluginNotificationQueueItem[],
  itemKeys: string[],
  processingKeys: string[],
  unsettledProcessingKeys: Set<string>,
): Promise<{ transferred: number, deleted: number, failed: number }> {
  let transferred = 0
  let deleted = 0
  let failed = 0

  for (let offset = 0; offset < items.length; offset += MAX_PLUGIN_NOTIFICATION_BATCH) {
    const batchItems = items.slice(offset, offset + MAX_PLUGIN_NOTIFICATION_BATCH)
    const batchItemKeys = itemKeys.slice(offset, offset + MAX_PLUGIN_NOTIFICATION_BATCH)
    const batchProcessingKeys = processingKeys.slice(offset, offset + MAX_PLUGIN_NOTIFICATION_BATCH)

    let transfer: PluginNotificationBatchTransferResult
    try {
      transfer = await postPluginNotificationBatch(c, batchItems)
    }
    catch (error) {
      failed += batchItems.length
      await releaseProcessingKeysSafely(c, store, batchProcessingKeys)
      for (const processingKey of batchProcessingKeys)
        unsettledProcessingKeys.delete(processingKey)
      cloudlogErr({
        requestId: c.get('requestId'),
        message: 'Plugin notification queue transfer failed',
        key: batchItemKeys[0],
        batchSize: batchItems.length,
        error: serializeError(error),
      })
      continue
    }

    await mapWithConcurrency(batchItems, PLUGIN_NOTIFICATION_KV_CONCURRENCY, async (item, index) => {
      const itemKey = batchItemKeys[index]!
      const processingKey = batchProcessingKeys[index]!
      const itemResult = transfer.itemResults?.[index]

      if (!isBatchItemAccepted(transfer, itemResult)) {
        failed++
        await releaseProcessingKeysSafely(c, store, [processingKey])
        unsettledProcessingKeys.delete(processingKey)
        return
      }

      try {
        const suppressionTtlSeconds = getPluginNotificationSuppressionTtlSeconds(c, item, itemResult)
        if (suppressionTtlSeconds !== null) {
          await suppressPluginNotificationQueue(store, itemKey, suppressionTtlSeconds)
        }
        await store.delete(itemKey)
        // Keep the processing lock: it expires via expirationTtl and the queue item
        // is gone, so an explicit delete is a paid KV op (~1 per delivered item) for nothing.
        // A same-key re-enqueue within the lock TTL is flushed on a later tick.
        unsettledProcessingKeys.delete(processingKey)
        deleted++
        transferred++
      }
      catch (error) {
        failed++
        await releaseProcessingKeysSafely(c, store, [processingKey])
        unsettledProcessingKeys.delete(processingKey)
        cloudlogErr({ requestId: c.get('requestId'), message: 'Plugin notification queue transfer failed', key: itemKey, error: serializeError(error) })
      }
    })
  }

  return { transferred, deleted, failed }
}

export async function flushQueuedPluginNotifications(c: Context, limit = PLUGIN_NOTIFICATION_FLUSH_LIMIT): Promise<PluginNotificationFlushResult> {
  const store = c.env.PLUGIN_NOTIFICATION_QUEUE
  if (!store) {
    cloudlogErr({ requestId: c.get('requestId'), message: 'Plugin notification KV queue missing during flush' })
    throw new Error('Plugin notification KV queue missing during flush')
  }

  let scanned = 0
  let transferred = 0
  let deleted = 0
  let failed = 0
  let cursor: string | undefined

  do {
    const remaining = limit - scanned
    if (remaining <= 0)
      break

    const listed = await store.list({
      prefix: PLUGIN_NOTIFICATION_QUEUE_PREFIX,
      cursor,
      limit: Math.min(100, remaining),
    })
    cursor = listed.cursor

    const unsettledProcessingKeys = new Set<string>()
    try {
      const seenKeys = new Set<string>()
      const listedKeys = listed.keys as Array<{ name: string }>
      const scannedEntries = await mapWithConcurrency(
        listedKeys,
        PLUGIN_NOTIFICATION_KV_CONCURRENCY,
        async (key): Promise<ScannedQueueEntry> => {
          if (seenKeys.has(key.name))
            return { kind: 'locked' }
          seenKeys.add(key.name)

          const raw = await store.get(key.name)
          if (!raw) {
            await store.delete(key.name)
            return { kind: 'deleted' }
          }

          const item = parsePluginNotificationQueueItem(c, key.name, raw)
          if (!item) {
            await store.delete(key.name)
            return { kind: 'deleted' }
          }

          const processingKey = await reserveQueueItem(store, key.name)
          if (!processingKey)
            return { kind: 'locked' }

          unsettledProcessingKeys.add(processingKey)
          return { kind: 'reserved', item, itemKey: key.name, processingKey }
        },
      )

      const items: PluginNotificationQueueItem[] = []
      const itemKeys: string[] = []
      const processingKeys: string[] = []
      for (const entry of scannedEntries) {
        scanned++
        if (entry.kind === 'deleted') {
          deleted++
          continue
        }
        if (entry.kind === 'reserved') {
          items.push(entry.item)
          itemKeys.push(entry.itemKey)
          processingKeys.push(entry.processingKey)
        }
      }

      if (items.length > 0) {
        const result = await processBatch(c, store, items, itemKeys, processingKeys, unsettledProcessingKeys)
        transferred += result.transferred
        deleted += result.deleted
        failed += result.failed
      }
    }
    finally {
      if (unsettledProcessingKeys.size > 0) {
        const remainingKeys = Array.from(unsettledProcessingKeys)
        unsettledProcessingKeys.clear()
        await releaseProcessingKeysSafely(c, store, remainingKeys)
      }
    }

    if (listed.list_complete)
      break
  } while (cursor)

  cloudlog({ requestId: c.get('requestId'), message: 'Plugin notification queue flush finished', scanned, transferred, deleted, failed })
  return { status: 'ok', scanned, transferred, deleted, failed }
}
