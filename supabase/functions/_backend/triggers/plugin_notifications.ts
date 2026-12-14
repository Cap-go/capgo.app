import type { Context } from 'hono'
import type { MiddlewareKeyVariables } from '../utils/hono.ts'
import type { PluginNotificationQueueItem } from '../utils/plugin_notification_queue.ts'
import { Hono } from 'hono/tiny'
import { mapWithConcurrency } from '../utils/concurrency.ts'
import { BRES, middlewareAPISecret, parseBody, quickError, simpleError } from '../utils/hono.ts'
import { cloudlog, cloudlogErr, serializeError } from '../utils/logging.ts'
import { isOrgPlanStillValid } from '../utils/notification_plan_check.ts'
import { sendNotifOrgWithResult } from '../utils/notifications.ts'
import { sendNotifToOrgMembersOnceWithResult } from '../utils/org_email_notifications.ts'
import { closeClient, getDrizzleClient, getPgClient } from '../utils/pg.ts'
import { MAX_PLUGIN_NOTIFICATION_BATCH } from '../utils/plugin_notification_queue.ts'

export { MAX_PLUGIN_NOTIFICATION_BATCH }

/**
 * Bound in-batch notification delivery concurrency to 4:
 * `processPluginNotifications` holds 1 read-only Hyperdrive `pg.Client` and
 * each concurrent item opens at most 1 write `pg.Client` (1 + 4 = 5 sockets),
 * staying strictly below Cloudflare Workers' 6-connection limit so outbound
 * Bento HTTP `fetch()` calls can never deadlock waiting for a socket slot.
 * All queries on the shared `drizzleClient` are standalone auto-commit reads,
 * which `pg.Client` safely queues in FIFO order.
 */
export const PLUGIN_NOTIFICATION_DELIVERY_CONCURRENCY = 4

interface PluginNotificationBatchBody {
  items?: PluginNotificationQueueItem[]
}

function isValidPluginNotificationItem(item: unknown): item is PluginNotificationQueueItem {
  if (!item || typeof item !== 'object')
    return false

  const value = item as Partial<PluginNotificationQueueItem>
  if (value.type === 'org') {
    return Boolean(value.eventName && value.orgId && value.uniqId && value.cron && value.managementEmail && value.eventData)
  }
  if (value.type === 'org_members') {
    return Boolean(value.eventName && value.preferenceKey && value.orgId && value.uniqId && value.cron && value.audience && value.eventData)
  }
  return false
}

export type PluginNotificationSettledReason = 'already_claimed' | 'no_recipients' | 'org_not_found' | 'plan_valid'

/** Payment notice that is stale once the org has a valid plan again. */
const MISSING_PAYMENT_EVENT = 'org:missing_payment'
type PluginNotificationSendResult
  = | boolean
    | { lastSendAt: string, sent: true }
    | { lastSendAt?: string, sent: false }
    | { reason: PluginNotificationSettledReason, settled: true }
export type PluginNotificationItemResult
  = | { lastSendAt?: string, status: 'delivered' }
    | { status: 'failed' }
    | { reason: PluginNotificationSettledReason, status: 'settled' }
    | { lastSendAt: string, status: 'throttled' }

function getPluginNotificationItemResult(result: PluginNotificationSendResult): PluginNotificationItemResult {
  if (result === true)
    return { status: 'delivered' }
  if (typeof result === 'object' && 'settled' in result)
    return { status: 'settled', reason: result.reason }
  if (typeof result === 'object' && result.sent === true)
    return { status: 'delivered', lastSendAt: result.lastSendAt }
  if (typeof result === 'object' && result.sent === false && result.lastSendAt)
    return { status: 'throttled', lastSendAt: result.lastSendAt }
  return { status: 'failed' }
}

async function sendQueuedPluginNotification(c: Context, item: PluginNotificationQueueItem, drizzleClient: ReturnType<typeof getDrizzleClient>): Promise<PluginNotificationSendResult> {
  if (item.type === 'org') {
    // The item may have waited in the queue since before the org paid: drop it instead of sending a stale payment notice.
    if (item.eventName === MISSING_PAYMENT_EVENT && await isOrgPlanStillValid(c, drizzleClient, item.orgId, item.uniqId))
      return { settled: true, reason: 'plan_valid' }
    return await sendNotifOrgWithResult(c, item.eventName, item.eventData, item.orgId, item.uniqId, item.cron, item.managementEmail, drizzleClient)
  }

  const result = await sendNotifToOrgMembersOnceWithResult(c, item.eventName, item.preferenceKey, item.eventData, item.orgId, item.uniqId, drizzleClient, item.audience)
  if (result === 'sent')
    return true
  // Terminal outcomes (already claimed, no recipients, org gone) can never be
  // delivered by a retry; treating them as failures kept them in the KV queue
  // forever and starved every newer item behind them.
  if (result === 'already_claimed' || result === 'no_recipients' || result === 'org_not_found')
    return { settled: true, reason: result }
  return false
}

async function processPluginNotifications(c: Context, items: PluginNotificationQueueItem[]) {
  const pgClient = await getPgClient(c, true)
  const drizzleClient = getDrizzleClient(pgClient)
  let processed = 0
  let failed = 0
  let throttled = 0

  try {
    const results = await mapWithConcurrency(
      items,
      PLUGIN_NOTIFICATION_DELIVERY_CONCURRENCY,
      async (item): Promise<PluginNotificationItemResult> => {
        try {
          const result = getPluginNotificationItemResult(await sendQueuedPluginNotification(c, item, drizzleClient))
          if (result.status === 'failed') {
            failed++
            // Expected outcomes (lost claim race, Bento not configured) land here
            // too; real causes (Postgres, Bento API) log their own errors.
            cloudlog({ requestId: c.get('requestId'), message: 'Plugin notification item was not delivered', type: item.type, eventName: item.eventName, orgId: item.orgId })
            return result
          }
          if (result.status === 'throttled')
            throttled++
          processed++
          return result
        }
        catch (error) {
          failed++
          cloudlogErr({ requestId: c.get('requestId'), message: 'Plugin notification item processing failed', type: item.type, eventName: item.eventName, orgId: item.orgId, error: serializeError(error) })
          return { status: 'failed' }
        }
      },
    )

    return { processed, failed, throttled, results }
  }
  finally {
    await closeClient(c, pgClient)
  }
}

export interface PluginNotificationDeliveryResult {
  processed: number
  failed: number
  throttled: number
  invalid: number
  results: PluginNotificationItemResult[]
}

export async function deliverQueuedPluginNotifications(
  c: Context,
  rawItems: PluginNotificationQueueItem[],
): Promise<PluginNotificationDeliveryResult> {
  if (rawItems.length > MAX_PLUGIN_NOTIFICATION_BATCH)
    throw simpleError('too_many_items', 'Too many plugin notification items', { max: MAX_PLUGIN_NOTIFICATION_BATCH, count: rawItems.length })

  const items = rawItems.filter(isValidPluginNotificationItem)
  const invalid = rawItems.length - items.length
  if (invalid > 0) {
    cloudlog({ requestId: c.get('requestId'), message: 'Plugin notification batch contained invalid items', invalid })
  }
  if (items.length === 0)
    return { processed: 0, failed: 0, throttled: 0, invalid, results: [] }

  const result = await processPluginNotifications(c, items)
  return { ...result, invalid }
}

export const app = new Hono<MiddlewareKeyVariables>()

app.post('/', middlewareAPISecret, async (c) => {
  const body = await parseBody<PluginNotificationBatchBody>(c)
  const rawItems = Array.isArray(body.items) ? body.items : []
  if (rawItems.length === 0)
    return c.json({ ...BRES, processed: 0, failed: 0, throttled: 0, results: [], invalid: 0 })

  const result = await deliverQueuedPluginNotifications(c, rawItems)
  if (result.failed > 0) {
    throw quickError(500, 'plugin_notification_batch_failed', 'Plugin notification batch failed', { ...result }, undefined, { alert: false })
  }
  return c.json({ ...BRES, ...result })
})
