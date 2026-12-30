import type { Context } from 'hono'
import type { getPgExecutor } from './pg.ts'
import { sendNotifToOrgMembersCached } from './org_email_notifications.ts'
import { pluginStateQueriesFor } from './pluginStateRegistry.ts'
import { backgroundTask } from './utils.ts'

export const LEGACY_CHANNEL_UPGRADE_EVENT = 'plugin:legacy_channel_upgrade'
export const LEGACY_CHANNEL_SHUTDOWN_DATE = '2027-03-31'
export const LEGACY_CHANNEL_SHUTDOWN_DATE_DISPLAY = 'March 31, 2027'
export const LEGACY_CHANNEL_SHUTDOWN_AT_MS = Date.parse('2027-04-01T00:00:00Z')
export const LEGACY_CHANNEL_UPGRADE_COMMAND = 'npx @capgo/cli@latest channel-self upgrade'
export const LEGACY_CHANNEL_SHUTDOWN_MIN_DEVICE_SHARE_PCT = 70

const DAY_MS = 86_400_000
const LEGACY_CHANNEL_SHUTDOWN_CRON = '0 0 * * *'
const LEGACY_CHANNEL_STAGE_UNIQ_ID_RE = /^(legacy-channel-shutdown:\d{4}-\d{2}-\d{2}:(?:90d|60d|30d|14d|7d|2d|past))(?::.+)?$/

export type LegacyChannelShutdownStageId = '90d' | '60d' | '30d' | '14d' | '7d' | '2d' | 'past'

export type LegacyChannelUsageSource
  = | 'channel_self_set'
    | 'channel_self_get'
    | 'channel_self_delete'
    | 'updates_override'

export interface LegacyChannelShutdownStage {
  id: LegacyChannelShutdownStageId
  urgencyPrefix: string
  daysRemaining: number
  uniqId: string
}

export interface LegacyChannelShutdownInput {
  orgId: string
  appId: string
  channel?: string | null
  pluginVersion?: string | null
  source: LegacyChannelUsageSource
}

export interface LegacyChannelShutdownOverrideCheckInput {
  pgDb: ReturnType<typeof getPgExecutor>
  appId: string
  deviceId: string
  channelId: number
  isDeviceSelfSet?: boolean
  lookupChannelDeviceOverride?: () => Promise<{ channelId: number } | null>
}

/**
 * Checks whether a passive legacy CHANNEL_SELF_STORE override read should skip
 * sending a shutdown reminder because the override originated from a
 * console/API forced override or its origin cannot be verified. New writes set
 * `is_device_self_set` directly (`true` on device `POST /channel_self`, `false`
 * on mirrored console/API overrides) and short-circuit with zero lookups. For
 * pre-deploy unmarked KV entries, this always verifies against
 * `public.channel_devices` (via PLUGIN_STATE or read-replica fallback) even if
 * the asynchronously queued `channel_device_count` is `0`, because device
 * self-set writes never touch Postgres when CHANNEL_SELF_STORE is enabled and
 * `cleanup_old_channel_devices` expires `is_self_set = true` rows after 90
 * days. Defers the reminder (returns `true`) on PluginStateMiss or lookup
 * errors so unverified origins neither disrupt serving nor burn a stage claim
 * on a false email (on >500-override apps, active `POST`/`DELETE` calls and
 * read-replica reads still notify).
 */
export async function shouldSkipLegacyChannelShutdownForOverride(
  input: LegacyChannelShutdownOverrideCheckInput,
): Promise<boolean> {
  if (input.isDeviceSelfSet === false)
    return true
  if (input.isDeviceSelfSet === true)
    return false

  try {
    const state = pluginStateQueriesFor(input.pgDb, input.appId)
    if (state) {
      const override = await state.channelDeviceOverride(input.deviceId)
      return override?.channel_id.id === input.channelId
    }
    if (!input.lookupChannelDeviceOverride)
      return true
    const override = await input.lookupChannelDeviceOverride()
    return override?.channelId === input.channelId
  }
  catch {
    return true
  }
}

function stageMeta(daysRemaining: number): { id: LegacyChannelShutdownStageId, urgencyPrefix: string } {
  if (daysRemaining > 60)
    return { id: '90d', urgencyPrefix: 'Action required' }
  if (daysRemaining > 30)
    return { id: '60d', urgencyPrefix: `${daysRemaining} days left` }
  if (daysRemaining > 14)
    return { id: '30d', urgencyPrefix: `${daysRemaining} days left` }
  if (daysRemaining > 7)
    return { id: '14d', urgencyPrefix: `${daysRemaining} days left` }
  if (daysRemaining > 2)
    return { id: '7d', urgencyPrefix: 'Final week' }
  if (daysRemaining > 0)
    return { id: '2d', urgencyPrefix: daysRemaining === 1 ? 'Final day' : 'Final notice' }
  return { id: 'past', urgencyPrefix: 'Urgent' }
}

/**
 * Resolves the active 3-month shutdown reminder stage for the legacy
 * server-side channel self-store. Each stage has its own claim key so an org
 * still using the old system gets at most one escalating email per stage.
 */
export function resolveLegacyChannelShutdownStage(nowMs: number = Date.now()): LegacyChannelShutdownStage {
  const remainingMs = LEGACY_CHANNEL_SHUTDOWN_AT_MS - nowMs
  const daysRemaining = remainingMs > 0 ? Math.ceil(remainingMs / DAY_MS) : 0
  const { id, urgencyPrefix } = stageMeta(daysRemaining)
  return {
    id,
    urgencyPrefix,
    daysRemaining,
    uniqId: `legacy-channel-shutdown:${LEGACY_CHANNEL_SHUTDOWN_DATE}:${id}`,
  }
}

export function buildLegacyChannelShutdownEventData(
  input: Omit<LegacyChannelShutdownInput, 'orgId'>,
  stage: LegacyChannelShutdownStage,
) {
  return {
    app_id: input.appId,
    channel: input.channel ?? '',
    plugin_version: input.pluginVersion ?? '',
    cutoff_date: LEGACY_CHANNEL_SHUTDOWN_DATE,
    cutoff_date_display: LEGACY_CHANNEL_SHUTDOWN_DATE_DISPLAY,
    stage: stage.id,
    days_remaining: stage.daysRemaining,
    urgency_prefix: stage.urgencyPrefix,
    upgrade_command: LEGACY_CHANNEL_UPGRADE_COMMAND,
    source: input.source,
  }
}

export function buildLegacyChannelShutdownQueueUniqId(stageUniqId: string, appId: string): string {
  const trimmedAppId = appId.trim()
  return trimmedAppId ? `${stageUniqId}:${trimmedAppId}` : stageUniqId
}

export function extractLegacyChannelShutdownOrgClaimUniqId(queueUniqId: string): string {
  const match = LEGACY_CHANNEL_STAGE_UNIQ_ID_RE.exec(queueUniqId)
  return match ? match[1]! : queueUniqId
}

export function notifyLegacyChannelShutdown(
  c: Context,
  pgDb: ReturnType<typeof getPgExecutor>,
  input: LegacyChannelShutdownInput,
  nowMs?: number,
) {
  const stage = resolveLegacyChannelShutdownStage(nowMs)
  backgroundTask(c, sendNotifToOrgMembersCached(
    c,
    LEGACY_CHANNEL_UPGRADE_EVENT,
    'channel_self_rejected',
    buildLegacyChannelShutdownEventData(input, stage),
    input.orgId,
    buildLegacyChannelShutdownQueueUniqId(stage.uniqId, input.appId),
    LEGACY_CHANNEL_SHUTDOWN_CRON,
    pgDb,
  ))
}
