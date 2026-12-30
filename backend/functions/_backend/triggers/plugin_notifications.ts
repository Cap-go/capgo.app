import type { Context } from 'hono'
import type { MiddlewareKeyVariables } from '../utils/hono.ts'
import type { PluginNotificationQueueItem } from '../utils/plugin_notification_queue.ts'
import { Hono } from 'hono/tiny'
import { extractLegacyChannelShutdownOrgClaimUniqId, LEGACY_CHANNEL_UPGRADE_EVENT } from '../plugin_runtime/utils/legacy_channel_shutdown_contract.ts'
import { mapWithConcurrency } from '../utils/concurrency.ts'
import { BRES, middlewareAPISecret, parseBody, quickError, simpleError } from '../utils/hono.ts'
import { checkLegacyChannelShutdownEligibility } from '../utils/legacy_channel_shutdown_gate.ts'
import { cloudlog, cloudlogErr, serializeError } from '../utils/logging.ts'
import { hasNotifOrgClaim, sendNotifOrgWithResult } from '../utils/notifications.ts'
import { sendNotifToOrgMembersOnceWithResult } from '../utils/org_email_notifications.ts'
import { closeClient, getPgExecutor, getPgClient } from '../utils/pg.ts'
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

export type PluginNotificationSettledReason = 'already_claimed' | 'no_recipients' | 'org_not_found' | 'plan_valid' | 'below_legacy_threshold' | 'analytics_unavailable'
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

async function sendQueuedPluginNotification(c: Context, item: PluginNotificationQueueItem, pgDb: ReturnType<typeof getPgExecutor>): Promise<PluginNotificationSendResult> {
  if (item.type === 'org') {
    const result = await sendNotifOrgWithResult(c, item.eventName, item.eventData, item.orgId, item.uniqId, item.cron, item.managementEmail, pgDb)
    // The org paid after the notice was queued: nothing to retry, so drop it from the queue.
    if (!result.sent && result.skipped === 'plan_valid')
      return { settled: true, reason: 'plan_valid' }
    return result
  }

  let eventData = item.eventData
  let claimUniqId = item.uniqId

  const isLegacyChannelShutdown = item.eventName === LEGACY_CHANNEL_UPGRADE_EVENT
  if (isLegacyChannelShutdown) {
    claimUniqId = extractLegacyChannelShutdownOrgClaimUniqId(item.uniqId)
    const alreadyClaimed = await hasNotifOrgClaim(c, pgDb, item.eventName, item.orgId, claimUniqId)
    if (alreadyClaimed === null)
      return false
    if (alreadyClaimed)
      return { settled: true, reason: 'already_claimed' }

    const appId = typeof item.eventData.app_id === 'string' ? item.eventData.app_id.trim() : ''
    const eligibility = await checkLegacyChannelShutdownEligibility(c, appId)
    if (eligibility.status === 'error')
      return false
    if (eligibility.status === 'analytics_unavailable')
      return { settled: true, reason: 'analytics_unavailable' }
    if (eligibility.status === 'below_threshold')
      return { settled: true, reason: 'below_legacy_threshold' }

    eventData = {
      ...item.eventData,
      legacy_device_share_pct: eligibility.legacySharePct,
      legacy_device_count: eligibility.legacyDevices,
      total_device_count: eligibility.totalDevices,
    }
  }

  // Multiple eligible apps in the same org share one per-org stage claim and
  // can deliver concurrently. Require recorded delivery markers so a racing
  // second app never backfills the org claim if the first send fails.
  const result = isLegacyChannelShutdown
    ? await sendNotifToOrgMembersOnceWithResult(c, item.eventName, item.preferenceKey, eventData, item.orgId, claimUniqId, pgDb, item.audience, { recordDelivery: true })
    : await sendNotifToOrgMembersOnceWithResult(c, item.eventName, item.preferenceKey, eventData, item.orgId, claimUniqId, pgDb, item.audience)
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
  const pgDb = getPgExecutor(pgClient)
  let processed = 0
  let failed = 0
  let throttled = 0

  try {
    const results = await mapWithConcurrency(
      items,
      PLUGIN_NOTIFICATION_DELIVERY_CONCURRENCY,
      async (item): Promise<PluginNotificationItemResult> => {
        try {
          const result = getPluginNotificationItemResult(await sendQueuedPluginNotification(c, item, pgDb))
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
