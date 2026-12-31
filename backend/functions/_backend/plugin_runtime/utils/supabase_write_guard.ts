import type { Context } from 'hono'
import { cloudlog } from './logging.ts'

const PLUGIN_SUPABASE_WRITE_SKIPPED_MESSAGE = 'Supabase write fallback skipped for plugin endpoint'

function getRequestId(c: Context) {
  try {
    return c.get('requestId')
  }
  catch {
    return undefined
  }
}

function getBooleanContextFlag(c: Context, key: string): boolean {
  try {
    return c.get(key as any) === true
  }
  catch {
    return false
  }
}

/**
 * Plugin Worker policy: skip the Postgres stats fallback only where Analytics Engine
 * records the stats. Self-hosted workerd has no Analytics Engine, so its stats go to
 * Postgres, as they do on the Supabase runtime.
 */
export function pluginSkipsSupabaseStatsFallback(env: { DEVICE_USAGE?: unknown } | undefined): boolean {
  return Boolean(env?.DEVICE_USAGE)
}

export function shouldSkipSupabaseStatsFallback(c: Context): boolean {
  return getBooleanContextFlag(c, 'skipSupabaseStatsFallback')
}

/**
 * This run only builds the response: the EU plugin worker handles the same
 * request and records its stats, device and notifications (cloudflare_workers/plugin/near.ts).
 */
export function isAnswerOnly(c: Context): boolean {
  return getBooleanContextFlag(c, 'answerOnly')
}

export function shouldSkipSupabaseNotificationWrites(c: Context): boolean {
  return getBooleanContextFlag(c, 'skipSupabaseNotificationWrites')
}

export function shouldQueuePluginNotifications(c: Context): boolean {
  return getBooleanContextFlag(c, 'queuePluginNotifications')
}

export function shouldRequireReadReplica(c: Context): boolean {
  return getBooleanContextFlag(c, 'requireReadReplica')
}

export function shouldSkipDirectHyperdriveFallback(c: Context): boolean {
  return shouldRequireReadReplica(c)
}

export function shouldSkipChannelSelfPostgresFallback(c: Context): boolean {
  return getBooleanContextFlag(c, 'skipChannelSelfPostgresFallback')
}

export function logSkippedSupabaseWrite(c: Context, operation: string): void {
  cloudlog({
    requestId: getRequestId(c),
    message: PLUGIN_SUPABASE_WRITE_SKIPPED_MESSAGE,
    operation,
  })
}
