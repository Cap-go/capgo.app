import type { Context } from 'hono'
import { toAnalyticsEngineIndex } from '../plugin_runtime/utils/analyticsEngineWrite.ts'
import { LEGACY_CHANNEL_SHUTDOWN_MIN_DEVICE_SHARE_PCT } from '../plugin_runtime/utils/legacy_channel_shutdown_contract.ts'
import { isLegacyChannelSelfStorePluginVersion } from '../plugin_runtime/utils/plugin_compatibility.ts'
import { escapeSqlString, formatDateCF, runQueryToCFA } from './cloudflare.ts'
import { cloudlog, cloudlogErr, serializeError } from './logging.ts'
import { getEnv } from './utils.ts'

export { LEGACY_CHANNEL_SHUTDOWN_MIN_DEVICE_SHARE_PCT }
export const LEGACY_CHANNEL_SHUTDOWN_WINDOW_DAYS = 30
const DAY_MS = 86_400_000

export interface LegacyChannelDeviceVersionRow {
  plugin_version?: unknown
  device_count?: unknown
}

export interface LegacyChannelFleetShareMetrics {
  eligible: boolean
  legacyDevices: number
  totalDevices: number
  legacyShare: number
  legacySharePct: number
}

export type LegacyChannelShutdownEligibilityResult
  = | ({ status: 'eligible' | 'below_threshold' } & LegacyChannelFleetShareMetrics)
    | { status: 'analytics_unavailable' }
    | { status: 'error' }

/**
 * 30-day rolling active device breakdown by latest reported plugin version for
 * one app from `device_info`, used to confirm that at least 70% of the app's
 * active fleet runs a plugin predating local channel storage before sending a
 * legacy channel shutdown email.
 */
export function buildLegacyChannelAppDeviceVersionsAeQuery(
  appId: string,
  windowStart: Date,
  windowEnd: Date,
): string {
  const appIndex = escapeSqlString(toAnalyticsEngineIndex(appId))
  return `SELECT
  plugin_version,
  sum(sample_weight) AS device_count
FROM (
  SELECT
    blob1 AS device_id,
    argMax(blob3, timestamp) AS plugin_version,
    min(_sample_interval) AS sample_weight
  FROM device_info
  WHERE timestamp >= toDateTime('${formatDateCF(windowStart)}')
    AND timestamp < toDateTime('${formatDateCF(windowEnd)}')
    AND index1 = '${appIndex}'
    AND blob3 != ''
  GROUP BY device_id
)
WHERE plugin_version != ''
GROUP BY plugin_version`
}

export function evaluateLegacyChannelFleetShare(
  rows: ReadonlyArray<LegacyChannelDeviceVersionRow>,
  minSharePct: number = LEGACY_CHANNEL_SHUTDOWN_MIN_DEVICE_SHARE_PCT,
): LegacyChannelFleetShareMetrics {
  let legacyDevices = 0
  let totalDevices = 0

  for (const row of rows) {
    const pluginVersion = typeof row.plugin_version === 'string' ? row.plugin_version.trim() : ''
    if (!pluginVersion)
      continue
    const count = Number(row.device_count)
    if (!Number.isFinite(count) || count <= 0)
      continue

    totalDevices += count
    if (isLegacyChannelSelfStorePluginVersion(pluginVersion))
      legacyDevices += count
  }

  const eligible = totalDevices > 0 && legacyDevices * 100 >= totalDevices * minSharePct
  const legacyShare = totalDevices > 0 ? legacyDevices / totalDevices : 0
  return {
    eligible,
    legacyDevices: Math.round(legacyDevices),
    totalDevices: Math.round(totalDevices),
    legacyShare,
    legacySharePct: totalDevices > 0 ? Math.round(legacyShare * 100) : 0,
  }
}

/**
 * Verifies an app has at least 70% of its 30-day active devices on legacy
 * channel self-store plugin versions before emailing its organization.
 * Fails closed (`analytics_unavailable` / `error`) so missing credentials or
 * Analytics Engine errors never bypass the threshold.
 */
export async function checkLegacyChannelShutdownEligibility(
  c: Context,
  appId: string,
  now: Date = new Date(),
): Promise<LegacyChannelShutdownEligibilityResult> {
  const trimmedAppId = appId.trim()
  if (!trimmedAppId) {
    return {
      status: 'below_threshold',
      eligible: false,
      legacyDevices: 0,
      totalDevices: 0,
      legacyShare: 0,
      legacySharePct: 0,
    }
  }

  if (!getEnv(c, 'CF_ANALYTICS_TOKEN') || !getEnv(c, 'CF_ACCOUNT_ANALYTICS_ID')) {
    cloudlog({
      requestId: c.get('requestId'),
      message: 'Legacy channel shutdown gate missing Analytics Engine credentials',
      appId: trimmedAppId,
    })
    return { status: 'analytics_unavailable' }
  }

  const windowEnd = now
  const windowStart = new Date(now.getTime() - LEGACY_CHANNEL_SHUTDOWN_WINDOW_DAYS * DAY_MS)
  try {
    const rows = await runQueryToCFA<LegacyChannelDeviceVersionRow>(
      c,
      buildLegacyChannelAppDeviceVersionsAeQuery(trimmedAppId, windowStart, windowEnd),
    )
    const metrics = evaluateLegacyChannelFleetShare(rows)
    return {
      status: metrics.eligible ? 'eligible' : 'below_threshold',
      ...metrics,
    }
  }
  catch (error) {
    cloudlogErr({
      requestId: c.get('requestId'),
      message: 'Legacy channel shutdown fleet share check failed',
      appId: trimmedAppId,
      error: serializeError(error),
    })
    return { status: 'error' }
  }
}
