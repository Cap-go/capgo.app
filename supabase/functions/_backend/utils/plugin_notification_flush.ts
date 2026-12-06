import type { Context } from 'hono'
import type { PluginNotificationQueueItem } from './plugin_notification_queue.ts'
import { parseCronExpression } from 'cron-schedule'
import { deliverQueuedPluginNotifications } from '../triggers/plugin_notifications.ts'
import { cloudlog, cloudlogErr, serializeError } from './logging.ts'
import { parsePluginNotificationQueueItem, PLUGIN_NOTIFICATION_QUEUE_PREFIX, suppressPluginNotificationQueue } from './plugin_notification_queue.ts'
import { getEnv } from './utils.ts'

const PLUGIN_NOTIFICATION_FLUSH_LIMIT = 100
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
  results?: PluginNotificationTriggerItemResult[]
}

interface PluginNotificationTransferResult {
  accepted: boolean
  itemResult?: PluginNotificationTriggerItemResult
}

function getPluginNotificationTriggerUrl(c: Context) {
  const cfUrl = getEnv(c, 'CLOUDFLARE_FUNCTION_URL')
  if (cfUrl)
    return `${cfUrl}/triggers/plugin_notifications`

  const supabaseUrl = getEnv(c, 'SUPABASE_URL')
  if (supabaseUrl)
    return `${supabaseUrl}/functions/v1/triggers/plugin_notifications`

  return null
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
      // Bound no_recipients (and unknown settled reasons from older triggers)
      // to 24h so newly added or opted-in admins can still receive future
      // notifications without minute-by-minute KV churn.
      return PLUGIN_NOTIFICATION_NO_RECIPIENTS_THROTTLE_TTL_SECONDS
    }
    return null
  }

  if (itemResult.status === 'delivered' && itemResult.lastSendAt)
    return getPluginNotificationThrottleTtlSeconds(c, item, itemResult.lastSendAt, { skipIfExpired: true })

  return null
}

async function postPluginNotificationBatch(c: Context, items: PluginNotificationQueueItem[]): Promise<PluginNotificationTransferResult> {
  // Cron flush runs on the API worker: deliver in-process to avoid brittle self-HTTP (prod 522s).
  if (c.get('deliverPluginNotificationsInProcess')) {
    const result = await deliverQueuedPluginNotifications(c, items)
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
      return { accepted: false }
    }
    return { accepted: true, itemResult: result.results[0] }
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
    return { accepted: true, itemResult: body?.results?.[0] }
  }

  const body = await response.text().catch(() => '')
  cloudlogErr({ requestId: c.get('requestId'), message: 'Plugin notification trigger transfer failed', url, status: response.status, statusText: response.statusText, body })
  return { accepted: false }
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

async function releaseProcessingKeys(store: KVNamespace, processingKeys: string[]) {
  for (const key of processingKeys) {
    await store.delete(key)
  }
}

async function releaseProcessingKeysSafely(c: Context, store: KVNamespace, processingKeys: string[]) {
  try {
    await releaseProcessingKeys(store, processingKeys)
  }
  catch (error) {
    cloudlogErr({ requestId: c.get('requestId'), message: 'Plugin notification queue lock release failed', error: serializeError(error) })
  }
}

async function processBatch(
  c: Context,
  store: KVNamespace,
  items: PluginNotificationQueueItem[],
  itemKeys: string[],
  processingKeys: string[],
): Promise<{ transferred: number, deleted: number, failed: number }> {
  let transferred = 0
  let deleted = 0
  let failed = 0
  for (const [index, item] of items.entries()) {
    const itemKey = itemKeys[index]!
    const processingKey = processingKeys[index]!

    try {
      const transfer = await postPluginNotificationBatch(c, [item])
      if (!transfer.accepted) {
        failed++
        await releaseProcessingKeysSafely(c, store, [processingKey])
        continue
      }

      const suppressionTtlSeconds = getPluginNotificationSuppressionTtlSeconds(c, item, transfer.itemResult)
      if (suppressionTtlSeconds !== null) {
        await suppressPluginNotificationQueue(store, itemKey, suppressionTtlSeconds)
      }
      await store.delete(itemKey)
      deleted++
      transferred++
      // Keep the processing lock: it expires via expirationTtl and the queue item
      // is gone, so an explicit delete is a paid KV op (~1 per delivered item) for nothing.
      // A same-key re-enqueue within the lock TTL is flushed on a later tick.
    }
    catch (error) {
      failed++
      await releaseProcessingKeysSafely(c, store, [processingKey])
      cloudlogErr({ requestId: c.get('requestId'), message: 'Plugin notification queue transfer failed', key: itemKey, error: serializeError(error) })
    }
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

    const items: PluginNotificationQueueItem[] = []
    const itemKeys: string[] = []
    const processingKeys: string[] = []
    for (const key of listed.keys) {
      scanned++
      const raw = await store.get(key.name)
      if (!raw) {
        await store.delete(key.name)
        deleted++
        continue
      }

      const item = parsePluginNotificationQueueItem(c, key.name, raw)
      if (!item) {
        await store.delete(key.name)
        deleted++
        continue
      }

      const processingKey = await reserveQueueItem(store, key.name)
      if (!processingKey)
        continue

      items.push(item)
      itemKeys.push(key.name)
      processingKeys.push(processingKey)
    }

    if (items.length > 0) {
      const result = await processBatch(c, store, items, itemKeys, processingKeys)
      transferred += result.transferred
      deleted += result.deleted
      failed += result.failed
    }

    if (listed.list_complete)
      break
  } while (cursor)

  cloudlog({ requestId: c.get('requestId'), message: 'Plugin notification queue flush finished', scanned, transferred, deleted, failed })
  return { status: 'ok', scanned, transferred, deleted, failed }
}
