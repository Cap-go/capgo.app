import type { Context } from 'hono'
import type { getPgExecutor } from './pg.ts'
import { queuePluginOrgNotification } from './plugin_notification_queue.ts'
import { logSkippedSupabaseWrite, shouldQueuePluginNotifications } from './supabase_write_guard.ts'

interface EventData {
  [key: string]: any
}

/**
 * Plugin runtime notification helper: queues notifications into KV for the
 * API worker cron flush. Direct Postgres/Bento writes are intentionally absent
 * from the plugin isolate to keep the hot-path bundle minimal and off primary DB.
 */
export async function sendNotifOrgCached(
  c: Context,
  eventName: string,
  eventData: EventData,
  orgId: string,
  uniqId: string,
  cron: string,
  managementEmail: string,
  _pgDb: ReturnType<typeof getPgExecutor>,
): Promise<boolean> {
  if (shouldQueuePluginNotifications(c)) {
    await queuePluginOrgNotification(c, eventName, eventData, orgId, uniqId, cron, managementEmail)
    return false
  }
  logSkippedSupabaseWrite(c, 'sendNotifOrgCached')
  return false
}
