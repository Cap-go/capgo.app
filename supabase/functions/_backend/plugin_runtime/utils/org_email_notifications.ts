import type { Context } from 'hono'
import type { getPgExecutor } from './pg.ts'
import { queuePluginOrgMembersNotification } from './plugin_notification_queue.ts'
import { logSkippedSupabaseWrite, shouldQueuePluginNotifications } from './supabase_write_guard.ts'

/**
 * Email preference keys that map to the JSONB email_preferences column in both users and orgs tables.
 * These control which types of emails a user/org wants to receive.
 */
export type EmailPreferenceKey
  = | 'usage_limit'
    | 'credit_usage'
    | 'onboarding'
    | 'builder_onboarding'
    | 'weekly_stats'
    | 'monthly_stats'
    | 'billing_period_stats'
    | 'deploy_stats_24h'
    | 'bundle_created'
    | 'bundle_deployed'
    | 'device_error'
    | 'channel_self_rejected'
    | 'daily_fail_ratio'
    | 'cli_realtime_feed'
    | 'bundle_incompatible'
    | 'bundle_incompatible_expected'
    | 'app_too_large'
    | 'security_updates'

export interface EmailPreferences {
  usage_limit?: boolean
  credit_usage?: boolean
  onboarding?: boolean
  builder_onboarding?: boolean
  weekly_stats?: boolean
  monthly_stats?: boolean
  billing_period_stats?: boolean
  deploy_stats_24h?: boolean
  bundle_created?: boolean
  bundle_deployed?: boolean
  device_error?: boolean
  channel_self_rejected?: boolean
  daily_fail_ratio?: boolean
  cli_realtime_feed?: boolean
  bundle_incompatible?: boolean
  bundle_incompatible_expected?: boolean
  app_too_large?: boolean
  security_updates?: boolean
}

/**
 * Which org members receive a notification.
 * - 'admins': org_admin + org_super_admin (org management + usage-credit data; the default).
 * - 'billing': org_super_admin + org_billing_admin (billing/payment actions; the org.update_billing holders).
 */
export type NotificationAudience = 'admins' | 'billing'

/**
 * Plugin runtime org-member notification helper: queues notifications into KV
 * for the API worker cron flush. Direct Postgres/RBAC/Bento logic stays in the
 * API worker (`supabase/functions/_backend/utils/org_email_notifications.ts`).
 */
export async function sendNotifToOrgMembersCached(
  c: Context,
  eventName: string,
  preferenceKey: EmailPreferenceKey,
  eventData: Record<string, unknown>,
  orgId: string,
  uniqId: string,
  cron: string,
  _pgDb: ReturnType<typeof getPgExecutor>,
  audience: NotificationAudience = 'admins',
): Promise<boolean> {
  if (shouldQueuePluginNotifications(c)) {
    await queuePluginOrgMembersNotification(c, {
      eventName,
      preferenceKey,
      eventData,
      orgId,
      uniqId,
      cron,
      audience,
    })
    return false
  }
  logSkippedSupabaseWrite(c, 'sendNotifToOrgMembersCached')
  return false
}
