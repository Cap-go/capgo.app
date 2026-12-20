import type { Context } from 'hono'
import type { getPgExecutor } from './pg.ts'
import { parseCronExpression } from 'cron-schedule'
import {
  deleteNotificationClaim as deleteNotificationClaimQuery,
  getNotification as getNotificationQuery,
  insertNotificationClaim as insertNotificationClaimQuery,
  rollbackInsertedNotificationClaim,
  rollbackUpdatedNotificationClaim,
  updateNotificationClaim,
} from '../plugin_runtime/notification_queries.generated.ts'
import { trackBentoEvent } from './bento.ts'
import { CacheHelper } from './cache.ts'
import { cloudlog } from './logging.ts'
import { closeClient, getPgExecutor as createPgSession, getPgClient, logPgError } from './pg.ts'
import { isOrgPlanStillValid, PLAN_RECHECK_EVENTS } from './notification_plan_check.ts'
import { logSkippedSupabaseWrite, shouldQueuePluginNotifications, shouldSkipSupabaseNotificationWrites } from './supabase_write_guard.ts'
import { backgroundTask } from './utils.ts'

interface EventData {
  [key: string]: any
}

export interface SendNotifOrgOnceResult {
  cleanupFailed: boolean
  sent: boolean
}

export interface SendNotifOrgOnceOptions {
  /**
   * After the provider accepts the email, also write a `${uniqId}:delivered`
   * row. The pre-send claim alone only proves an attempt (it survives when a
   * failed send cannot delete it), so gates that must know an email went out
   * (canceled-org retention cleanup) read this marker instead.
   */
  recordDelivery?: boolean
}

/** Delivery marker uniq_id written by sendNotifOrgOnce when `recordDelivery` is set. */
export function buildNotifDeliveryUniqId(uniqId: string): string {
  return `${uniqId}:delivered`
}

const NOTIF_CACHE_PATH = '/.notif-sendable'

interface NotifCachePayload {
  sendable: boolean
}

function buildNotifCacheRequest(c: Context, orgId: string, eventName: string, uniqId: string) {
  const helper = new CacheHelper(c)
  // Do not check helper.available synchronously — CacheHelper resolves async.
  return {
    helper,
    request: helper.buildRequest(NOTIF_CACHE_PATH, { org_id: orgId, event: eventName, uniq_id: uniqId }),
  }
}

async function getNotifCacheStatus(c: Context, orgId: string, eventName: string, uniqId: string): Promise<boolean | null> {
  const cacheEntry = buildNotifCacheRequest(c, orgId, eventName, uniqId)
  const payload = await cacheEntry.helper.matchJson<NotifCachePayload>(cacheEntry.request)
  if (!payload)
    return null
  return payload.sendable
}

function setNotifCacheStatus(c: Context, orgId: string, eventName: string, uniqId: string, sendable: boolean, ttlSeconds: number) {
  return backgroundTask(c, (async () => {
    const cacheEntry = buildNotifCacheRequest(c, orgId, eventName, uniqId)
    await cacheEntry.helper.putJson(cacheEntry.request, { sendable }, ttlSeconds)
  })())
}

/**
 * Calculate seconds until the next cron window opens based on last send time.
 */
function getSecondsUntilNextCronWindow(lastSendAt: string, cron: string): number {
  const interval = parseCronExpression(cron)
  const lastSendDate = new Date(lastSendAt)
  const now = new Date()
  const nextDate = interval.getNextDate(lastSendDate)
  const diffMs = nextDate.getTime() - now.getTime()
  // Return at least 1 second, and cap at reasonable max (1 week)
  return Math.max(1, Math.min(Math.ceil(diffMs / 1000), 604800))
}

function isSendable(c: Context, last: string, cron: string) {
  const interval = parseCronExpression(cron)
  const last_send_at = new Date(last)
  const now = new Date()
  const nextDate = interval.getNextDate(last_send_at)
  const sendable = now.getTime() > nextDate.getTime()
  cloudlog({ requestId: c.get('requestId'), message: 'isSendable', cron, last_send_at, nextDate, now, sendable })

  return sendable
  // return false
}

/**
 * Get notification from database using pgSession (read replica)
 */
async function getNotification(
  c: Context,
  pgDb: ReturnType<typeof getPgExecutor>,
  orgId: string,
  eventName: string,
  uniqId: string,
): Promise<{ last_send_at: string, last_send_at_exact: string, total_send: number } | null | undefined> {
  try {
    const notif = await getNotificationQuery.run(pgDb, { orgId, eventName, uniqId })

    return notif ? { ...notif, total_send: Number(notif.total_send) } : null
  }
  catch (e: unknown) {
    logPgError(c, 'getNotification', e)
    return undefined
  }
}

export async function hasNotifOrgClaim(
  c: Context,
  pgDb: ReturnType<typeof getPgExecutor>,
  eventName: string,
  orgId: string,
  uniqId: string,
): Promise<boolean | null> {
  const notif = await getNotification(c, pgDb, orgId, eventName, uniqId)
  if (notif === undefined)
    return null
  return notif !== null
}

async function insertNotificationClaim(
  writeClient: ReturnType<typeof getPgExecutor>,
  eventName: string,
  orgId: string,
  uniqId: string,
  claimedAt: Date = new Date(),
): Promise<boolean> {
  const inserted = await insertNotificationClaimQuery.run(writeClient, {
    eventName,
    uniqId,
    orgId,
    claimedAt: claimedAt.toISOString(),
  })

  return inserted !== null
}

async function deleteNotificationClaim(
  writeClient: ReturnType<typeof getPgExecutor>,
  eventName: string,
  orgId: string,
  uniqId: string,
) {
  await deleteNotificationClaimQuery.run(writeClient, { eventName, uniqId, orgId })
}

type NotificationClaimRollback
  = | { claimedAt: Date, kind: 'insert' }
    | { claimedAt: Date, kind: 'update', previousLastSendAtExact: string, previousTotalSend: number }

async function rollbackNotificationClaim(
  c: Context,
  writeClient: ReturnType<typeof getPgExecutor>,
  eventName: string,
  orgId: string,
  uniqId: string,
  claim: NotificationClaimRollback,
) {
  try {
    if (claim.kind === 'insert') {
      await rollbackInsertedNotificationClaim.run(writeClient, {
        eventName,
        uniqId,
        orgId,
        claimedAt: claim.claimedAt.toISOString(),
      })
      return true
    }

    await rollbackUpdatedNotificationClaim.run(writeClient, {
      previousLastSendAtExact: claim.previousLastSendAtExact,
      previousTotalSend: claim.previousTotalSend,
      eventName,
      uniqId,
      orgId,
      claimedAt: claim.claimedAt.toISOString(),
    })
    return true
  }
  catch (e: unknown) {
    logPgError(c, 'rollbackNotificationClaim', e)
    return false
  }
}

export type SendNotifOrgResult
  = | { sent: true, lastSendAt: string }
    | { sent: false, lastSendAt?: string, skipped?: 'plan_valid' }

export async function sendNotifOrgWithResult(
  c: Context,
  eventName: string,
  eventData: EventData,
  orgId: string,
  uniqId: string,
  cron: string,
  managementEmail: string,
  pgDb: ReturnType<typeof getPgExecutor>,
): Promise<SendNotifOrgResult> {
  if (shouldSkipSupabaseNotificationWrites(c)) {
    logSkippedSupabaseWrite(c, 'sendNotifOrg')
    return { sent: false }
  }

  // Check if notification has already been sent (read from replica)
  const notif = await getNotification(c, pgDb, orgId, eventName, uniqId)
  if (notif === undefined) {
    cloudlog({ requestId: c.get('requestId'), message: 'notif lookup failed', event: eventName, orgId, uniqId })
    return { sent: false }
  }

  // Create write-capable pgSession client for mutations
  const pgClient = await getPgClient(c)
  const writeClient = createPgSession(pgClient)

  let shouldSend = false
  let isFirstSend = false
  let claimRollback: NotificationClaimRollback | undefined

  // The request that queued a payment notice read a plan that may be stale, and the item can wait in the queue.
  // Recheck on the primary before claiming, so a paid org keeps its claim untouched and gets no dunning.
  const isPaidSinceQueued = async () => {
    if (!PLAN_RECHECK_EVENTS.has(eventName) || !await isOrgPlanStillValid(c, writeClient, orgId, uniqId))
      return false
    cloudlog({ requestId: c.get('requestId'), message: 'notif dropped, plan is valid', eventName, orgId, uniqId })
    return true
  }

  try {
    if (!notif) {
      if (await isPaidSinceQueued())
        return { sent: false, skipped: 'plan_valid' }
      // First time: use insert with onConflictDoNothing to avoid error logs
      isFirstSend = true

      // Only send if we successfully inserted (won the race)
      const claimedAt = new Date()
      shouldSend = await insertNotificationClaim(writeClient, eventName, orgId, uniqId, claimedAt)
      if (!shouldSend) {
        cloudlog({ requestId: c.get('requestId'), message: 'notif insert race lost', event: eventName, orgId })
        return { sent: false }
      }
      claimRollback = { kind: 'insert', claimedAt }
    }
    else {
      // Notification exists, check if sendable
      const lastSendAtStr = notif.last_send_at
      if (!isSendable(c, lastSendAtStr, cron)) {
        cloudlog({ requestId: c.get('requestId'), message: 'notif already sent', event: eventName, orgId })
        return { sent: false, lastSendAt: lastSendAtStr }
      }

      if (await isPaidSinceQueued())
        return { sent: false, skipped: 'plan_valid' }

      // Atomically update ONLY if timestamp hasn't changed (optimistic locking to prevent race)
      const claimedAt = new Date()
      const updated = await updateNotificationClaim.run(writeClient, {
        claimedAt: claimedAt.toISOString(),
        totalSend: notif.total_send + 1,
        eventName,
        uniqId,
        orgId,
        previousLastSendAtExact: notif.last_send_at_exact,
      })

      // Only send if we successfully claimed it (update succeeded)
      shouldSend = updated !== null
      if (!shouldSend) {
        cloudlog({ requestId: c.get('requestId'), message: 'notif update race lost', event: eventName, orgId })
        return { sent: false }
      }
      claimRollback = { kind: 'update', claimedAt, previousLastSendAtExact: notif.last_send_at_exact, previousTotalSend: notif.total_send }
    }

    // Only send if we successfully claimed the notification
    if (shouldSend) {
      cloudlog({ requestId: c.get('requestId'), message: isFirstSend ? 'notif never sent' : 'notif ready to sent', event: eventName, uniqId })
      const res = await trackBentoEvent(c, managementEmail, eventData, eventName)
      if (!res) {
        const rollbackSucceeded = await rollbackNotificationClaim(c, writeClient, eventName, orgId, uniqId, claimRollback!)
        cloudlog({ requestId: c.get('requestId'), message: 'trackEvent failed', eventName, email: managementEmail, eventData, rollbackSucceeded })
        return { sent: false }
      }

      cloudlog({ requestId: c.get('requestId'), message: 'send notif done', eventName, email: managementEmail })
      return { sent: true, lastSendAt: claimRollback!.claimedAt.toISOString() }
    }

    return { sent: false }
  }
  catch (e: unknown) {
    if (claimRollback)
      await rollbackNotificationClaim(c, writeClient, eventName, orgId, uniqId, claimRollback)
    logPgError(c, 'sendNotifOrg', e)
    return { sent: false }
  }
  finally {
    await closeClient(c, pgClient)
  }
}

export async function sendNotifOrg(
  c: Context,
  eventName: string,
  eventData: EventData,
  orgId: string,
  uniqId: string,
  cron: string,
  managementEmail: string,
  pgDb: ReturnType<typeof getPgExecutor>,
): Promise<boolean | { sent: false, lastSendAt: string }> {
  const result = await sendNotifOrgWithResult(c, eventName, eventData, orgId, uniqId, cron, managementEmail, pgDb)
  if (result.sent)
    return true
  return result.lastSendAt ? { sent: false, lastSendAt: result.lastSendAt } : false
}

export async function claimNotifOrgOnce(
  c: Context,
  eventName: string,
  orgId: string,
  uniqId: string,
  writeClient?: ReturnType<typeof createPgSession>,
): Promise<boolean> {
  return await claimNotifOrgOnceWithResult(c, eventName, orgId, uniqId, writeClient) === 'claimed'
}

/**
 * Like claimNotifOrgOnce, but tells a duplicate claim (`already_claimed`)
 * apart from a failed write (`failed`), which callers must keep retryable.
 */
export async function claimNotifOrgOnceWithResult(
  c: Context,
  eventName: string,
  orgId: string,
  uniqId: string,
  writeClient?: ReturnType<typeof createPgSession>,
): Promise<'claimed' | 'already_claimed' | 'failed'> {
  if (shouldSkipSupabaseNotificationWrites(c)) {
    logSkippedSupabaseWrite(c, 'claimNotifOrgOnce')
    return 'failed'
  }

  const ownedPgClient = writeClient ? undefined : await getPgClient(c)
  const effectiveWriteClient = writeClient ?? createPgSession(ownedPgClient!)

  try {
    const claimed = await insertNotificationClaim(effectiveWriteClient, eventName, orgId, uniqId)
    if (!claimed) {
      cloudlog({ requestId: c.get('requestId'), message: 'notif once already claimed', event: eventName, orgId, uniqId })
      return 'already_claimed'
    }
    return 'claimed'
  }
  catch (e: unknown) {
    logPgError(c, 'claimNotifOrgOnce', e)
    return 'failed'
  }
  finally {
    if (ownedPgClient)
      await closeClient(c, ownedPgClient)
  }
}

export async function sendNotifOrgOnce(
  c: Context,
  eventName: string,
  eventData: EventData,
  orgId: string,
  uniqId: string,
  recipientEmail: string,
  _pgDb: ReturnType<typeof getPgExecutor>,
  writeClient?: ReturnType<typeof createPgSession>,
  options: SendNotifOrgOnceOptions = {},
): Promise<SendNotifOrgOnceResult> {
  if (shouldSkipSupabaseNotificationWrites(c)) {
    logSkippedSupabaseWrite(c, 'sendNotifOrgOnce')
    return { sent: false, cleanupFailed: false }
  }

  const ownedPgClient = writeClient ? undefined : await getPgClient(c)
  const effectiveWriteClient = writeClient ?? createPgSession(ownedPgClient!)

  try {
    const claimed = await claimNotifOrgOnce(c, eventName, orgId, uniqId, effectiveWriteClient)
    if (!claimed)
      return { sent: false, cleanupFailed: false }

    const cleanupClaim = async (): Promise<boolean> => {
      try {
        await deleteNotificationClaim(effectiveWriteClient, eventName, orgId, uniqId)
        return true
      }
      catch (cleanupError) {
        logPgError(c, 'sendNotifOrgOnce cleanup', cleanupError)
        return false
      }
    }

    try {
      const res = await trackBentoEvent(c, recipientEmail, eventData, eventName)
      if (!res) {
        const cleanupSucceeded = await cleanupClaim()
        cloudlog({ requestId: c.get('requestId'), message: 'trackEvent failed for one-time notif', eventName, email: recipientEmail, eventData })
        return { sent: false, cleanupFailed: !cleanupSucceeded }
      }

      cloudlog({ requestId: c.get('requestId'), message: 'send one-time notif done', eventName, email: recipientEmail, uniqId })
      if (options.recordDelivery) {
        try {
          await insertNotificationClaim(effectiveWriteClient, eventName, orgId, buildNotifDeliveryUniqId(uniqId))
        }
        catch (markerError) {
          // The email already went out, so do not report a failed send. Without
          // the marker, delivery-gated callers stay conservative and wait.
          logPgError(c, 'sendNotifOrgOnce delivery marker', markerError)
        }
      }
      return { sent: true, cleanupFailed: false }
    }
    catch (e: unknown) {
      const cleanupSucceeded = await cleanupClaim()
      logPgError(c, 'sendNotifOrgOnce', e)
      return { sent: false, cleanupFailed: !cleanupSucceeded }
    }
  }
  finally {
    if (ownedPgClient)
      await closeClient(c, ownedPgClient)
  }
}

// dayjs subtract one week
// const last_send_at = dayjs().subtract(1, 'week').toISOString()
// cloudlog(c.get('requestId'), 'isSendable', isSendable(last_send_at, '0 0 1 * *'))

/**
 * Cached version of sendNotifOrg that checks cache before querying the database.
 * If a notification was recently checked and found to be "not sendable", the cached
 * result is returned immediately without hitting the database.
 *
 * The cache TTL is calculated based on the cron schedule and last send time,
 * so the cache expires exactly when the notification becomes sendable again.
 */
export async function sendNotifOrgCached(
  c: Context,
  eventName: string,
  eventData: EventData,
  orgId: string,
  uniqId: string,
  cron: string,
  managementEmail: string,
  pgDb: ReturnType<typeof getPgExecutor>,
): Promise<boolean> {
  if (shouldQueuePluginNotifications(c)) {
    const { queuePluginOrgNotification } = await import('./plugin_notification_queue.ts')
    await queuePluginOrgNotification(c, eventName, eventData, orgId, uniqId, cron, managementEmail)
    return false
  }

  // Check cache first - if we recently checked and it wasn't sendable, skip DB query
  const cachedSendable = await getNotifCacheStatus(c, orgId, eventName, uniqId)
  if (cachedSendable === false) {
    cloudlog({ requestId: c.get('requestId'), message: 'notif cache hit - not sendable', event: eventName, orgId, uniqId })
    return false
  }

  // Cache miss, call the actual function
  const result = await sendNotifOrg(c, eventName, eventData, orgId, uniqId, cron, managementEmail, pgDb)

  // Handle the "not sendable" case with lastSendAt for proper TTL calculation.
  // Cap at 1 hour so a concurrent claim rolled back on send failure cannot be
  // suppressed for an entire week while still absorbing repeated DB lookups.
  if (typeof result === 'object' && result.sent === false && result.lastSendAt) {
    const ttlSeconds = Math.min(getSecondsUntilNextCronWindow(result.lastSendAt, cron), 3600)
    cloudlog({ requestId: c.get('requestId'), message: 'notif caching not sendable', event: eventName, orgId, ttlSeconds })
    await setNotifCacheStatus(c, orgId, eventName, uniqId, false, ttlSeconds)
    return false
  }

  // For other cases (true/false), just return the boolean result
  // No need to cache "sent=true" as next check should query DB anyway
  return result === true
}
