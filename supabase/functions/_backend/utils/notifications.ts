import type { ReyloRows } from '../reylo.generated.ts'
import type { Context } from 'hono'
import type { getPgExecutor } from './pg.ts'
import { parseCronExpression } from 'cron-schedule'
import { sql } from '../plugin_runtime/utils/pg_sql.ts'
import { trackBentoEvent } from './bento.ts'
import { CacheHelper } from './cache.ts'
import { cloudlog } from './logging.ts'
import { closeClient, getPgExecutor as createPgSession, getPgClient, logPgError } from './pg.ts'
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
  if (!helper.available)
    return null
  return {
    helper,
    request: helper.buildRequest(NOTIF_CACHE_PATH, { org_id: orgId, event: eventName, uniq_id: uniqId }),
  }
}

async function getNotifCacheStatus(c: Context, orgId: string, eventName: string, uniqId: string): Promise<boolean | null> {
  const cacheEntry = buildNotifCacheRequest(c, orgId, eventName, uniqId)
  if (!cacheEntry)
    return null
  const payload = await cacheEntry.helper.matchJson<NotifCachePayload>(cacheEntry.request)
  if (!payload)
    return null
  return payload.sendable
}

function setNotifCacheStatus(c: Context, orgId: string, eventName: string, uniqId: string, sendable: boolean, ttlSeconds: number) {
  return backgroundTask(c, async () => {
    const cacheEntry = buildNotifCacheRequest(c, orgId, eventName, uniqId)
    if (!cacheEntry)
      return
    await cacheEntry.helper.putJson(cacheEntry.request, { sendable }, ttlSeconds)
  })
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
): Promise<{ last_send_at: Date, last_send_at_exact: string, total_send: number } | null | undefined> {
  try {
    const notif = await pgDb.execute<ReyloRows['getNotification.notif']>(sql`
      SELECT notifications.last_send_at,
             notifications.last_send_at::text AS "last_send_at_exact",
             notifications.total_send
      FROM public.notifications
      WHERE (notifications.owner_org = ${orgId} AND notifications.event = ${eventName} AND notifications.uniq_id = ${uniqId})
      LIMIT 1
    `).then(result => result.rows)
      .then(data => data[0])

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
  const inserted = await writeClient.execute<ReyloRows['insertNotificationClaim.inserted']>(sql`
    INSERT INTO public.notifications (event, uniq_id, owner_org, last_send_at, total_send)
    VALUES (${eventName}, ${uniqId}, ${orgId}, ${claimedAt}, 1)
    ON CONFLICT (owner_org, event, uniq_id) DO NOTHING
    RETURNING *
  `).then(result => result.rows)

  return inserted.length > 0
}

async function deleteNotificationClaim(
  writeClient: ReturnType<typeof getPgExecutor>,
  eventName: string,
  orgId: string,
  uniqId: string,
) {
  await writeClient.execute(sql`
    DELETE FROM public.notifications
    WHERE (notifications.event = ${eventName} AND notifications.uniq_id = ${uniqId} AND notifications.owner_org = ${orgId})
  `)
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
      await writeClient.execute(sql`
        DELETE FROM public.notifications
        WHERE (notifications.event = ${eventName} AND notifications.uniq_id = ${uniqId} AND notifications.owner_org = ${orgId} AND notifications.last_send_at = ${claim.claimedAt})
      `)
      return true
    }

    await writeClient.execute(sql`
      UPDATE public.notifications
      SET last_send_at = ${claim.previousLastSendAtExact}::timestamptz, total_send = ${claim.previousTotalSend}
      WHERE (notifications.event = ${eventName} AND notifications.uniq_id = ${uniqId} AND notifications.owner_org = ${orgId} AND notifications.last_send_at = ${claim.claimedAt})
    `)
    return true
  }
  catch (e: unknown) {
    logPgError(c, 'rollbackNotificationClaim', e)
    return false
  }
}

export type SendNotifOrgResult
  = | { sent: true, lastSendAt: string }
    | { sent: false, lastSendAt?: string }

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

  try {
    if (!notif) {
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
      const lastSendAtStr = notif.last_send_at.toISOString()
      if (!isSendable(c, lastSendAtStr, cron)) {
        cloudlog({ requestId: c.get('requestId'), message: 'notif already sent', event: eventName, orgId })
        return { sent: false, lastSendAt: lastSendAtStr }
      }

      // Atomically update ONLY if timestamp hasn't changed (optimistic locking to prevent race)
      const claimedAt = new Date()
      const updated = await writeClient.execute<ReyloRows['sendNotifOrgWithResult.updated']>(sql`
        UPDATE public.notifications
        SET last_send_at = ${claimedAt}, total_send = ${notif.total_send + 1}
        WHERE (notifications.event = ${eventName} AND notifications.uniq_id = ${uniqId} AND notifications.owner_org = ${orgId} AND notifications.last_send_at = ${notif.last_send_at_exact}::timestamptz)
        RETURNING *
      `).then(result => result.rows)

      // Only send if we successfully claimed it (update succeeded)
      shouldSend = updated.length > 0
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

  // Handle the "not sendable" case with lastSendAt for proper TTL calculation
  if (typeof result === 'object' && result.sent === false && result.lastSendAt) {
    const ttlSeconds = getSecondsUntilNextCronWindow(result.lastSendAt, cron)
    cloudlog({ requestId: c.get('requestId'), message: 'notif caching not sendable', event: eventName, orgId, ttlSeconds })
    setNotifCacheStatus(c, orgId, eventName, uniqId, false, ttlSeconds)
    return false
  }

  // For other cases (true/false), just return the boolean result
  // No need to cache "sent=true" as next check should query DB anyway
  return result === true
}
