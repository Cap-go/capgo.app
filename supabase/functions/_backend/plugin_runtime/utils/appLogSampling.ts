import { writeAnalyticsDataPoint } from './analyticsEngineWrite.ts'

// Measured 2026-11-18 (app_log ~120.5M/day), 2026-12-04/05 (~28.9M/day after
// Wave 1, ~12.0M/day after Wave 2), 2026-12-07/09 (~9-12M/day after Wave 4).
// Foreground, background, noNew, getChannel, and uninstall (already tracked
// 100% unsampled in version_usage) are not needed in app_log and are dropped.
// Cohort-sampled actions keep a deterministic device hash prefix in full (never
// a per-event coin flip) and store their rate in double2 so population totals
// and cohort device counts scale back. Higher-rate cohorts (1-in-50 ⊂ 1-in-20
// ⊂ 1-in-10 ⊂ 1-in-5) are strict subsets of lower-rate cohorts. Real crashes,
// installs (`set`), rollbacks (`reset`), bundle completion outcomes
// (`download_complete`, `download_zip_complete`, `download_manifest_complete`),
// update offers (`get`, deduped once per device/bundle/UTC hour), the first
// download-start marker per device/bundle/UTC hour (`download_0`,
// `download_manifest_start`, `download_zip_start`), and update/download
// failures stay 100% unsampled so public daily/hourly live update metrics,
// delivery/install timing, and release failure diagnostics remain exact.
export const APP_LOG_VOLUME_SAMPLE_RATE = 5
export const APP_LOG_TELEMETRY_SAMPLE_RATE = 10
export const APP_LOG_HIGH_VOLUME_SAMPLE_RATE = 20
export const APP_LOG_ULTRA_VOLUME_SAMPLE_RATE = 50

/**
 * Sample rate for `version_usage` `get` rows (stored in double1 so
 * readStatsVersionCF / release_live scale totals back up). `install`,
 * `uninstall`, and `fail` stay 100% unsampled for exact rollout auto-pause.
 */
export const VERSION_USAGE_GET_SAMPLE_RATE = 10
const VERSION_USAGE_GET_SAMPLE_THRESHOLD = Math.floor(0x100000000 / VERSION_USAGE_GET_SAMPLE_RATE)
export const VERSION_USAGE_GET_COUNT_SQL = `sum(if(blob3 = 'get', _sample_interval * if(double1 > 0, double1, 1.0), 0.0))`

export function shouldSampleVersionUsageWrite(action: string): { keep: boolean, sampleRate: number } {
  if (action !== 'get')
    return { keep: true, sampleRate: 0 }
  // Compare against a 32-bit threshold instead of modulo so sampling avoids
  // biased-random modulo patterns while keeping an exact ~1-in-N rate.
  const keep = crypto.getRandomValues(new Uint32Array(1))[0]! < VERSION_USAGE_GET_SAMPLE_THRESHOLD
  return { keep, sampleRate: VERSION_USAGE_GET_SAMPLE_RATE }
}

export function writeVersionUsageDataPoint(
  dataset: { writeDataPoint: (point: { blobs: string[], doubles?: number[], indexes: string[] }) => void } | undefined,
  versionName: string,
  appId: string,
  action: string,
  channel?: { id?: number | null, name?: string | null } | string | null,
) {
  if (!dataset)
    return Promise.resolve()
  const { keep, sampleRate } = shouldSampleVersionUsageWrite(action)
  if (!keep)
    return Promise.resolve()
  const channelName = typeof channel === 'string' ? channel : channel?.name
  const channelId = typeof channel === 'object' && channel?.id ? String(channel.id) : ''
  writeAnalyticsDataPoint(dataset, {
    blobs: [appId, versionName, action, channelName ?? '', channelId],
    ...(sampleRate > 0 ? { doubles: [sampleRate] } : {}),
    indexes: [appId],
  }, { source: 'VERSION_USAGE' })
  return Promise.resolve()
}

export const APP_LOG_DROPPED_ACTIONS = [
  'app_moved_to_background',
  'app_moved_to_foreground',
  'getChannel',
  'noNew',
  'uninstall',
] as const

export const APP_LOG_ACTION_SAMPLE_RATES = {
  NoChannelOrOverride: APP_LOG_TELEMETRY_SAMPLE_RATE,
  app_killed_low_memory: APP_LOG_VOLUME_SAMPLE_RATE,
  app_launch_ready: APP_LOG_ULTRA_VOLUME_SAMPLE_RATE,
  app_launch_start: APP_LOG_ULTRA_VOLUME_SAMPLE_RATE,
  app_memory_warning: APP_LOG_HIGH_VOLUME_SAMPLE_RATE,
  app_nav: APP_LOG_HIGH_VOLUME_SAMPLE_RATE,
  channelPaused: APP_LOG_TELEMETRY_SAMPLE_RATE,
  delete: APP_LOG_VOLUME_SAMPLE_RATE,
  disableAutoUpdate: APP_LOG_HIGH_VOLUME_SAMPLE_RATE,
  disableAutoUpdateMetadata: APP_LOG_HIGH_VOLUME_SAMPLE_RATE,
  disableAutoUpdateToMajor: APP_LOG_HIGH_VOLUME_SAMPLE_RATE,
  disableAutoUpdateToMinor: APP_LOG_HIGH_VOLUME_SAMPLE_RATE,
  disableAutoUpdateToPatch: APP_LOG_HIGH_VOLUME_SAMPLE_RATE,
  disableAutoUpdateUnderNative: APP_LOG_ULTRA_VOLUME_SAMPLE_RATE,
  disableDevBuild: APP_LOG_HIGH_VOLUME_SAMPLE_RATE,
  disableDevice: APP_LOG_HIGH_VOLUME_SAMPLE_RATE,
  disableEmulator: APP_LOG_HIGH_VOLUME_SAMPLE_RATE,
  disablePlatformAndroid: APP_LOG_HIGH_VOLUME_SAMPLE_RATE,
  disablePlatformElectron: APP_LOG_HIGH_VOLUME_SAMPLE_RATE,
  disablePlatformIos: APP_LOG_HIGH_VOLUME_SAMPLE_RATE,
  disableProdBuild: APP_LOG_HIGH_VOLUME_SAMPLE_RATE,
  native_app_version_changed: APP_LOG_HIGH_VOLUME_SAMPLE_RATE,
  needPlanUpgrade: APP_LOG_HIGH_VOLUME_SAMPLE_RATE,
  os_version_changed: APP_LOG_HIGH_VOLUME_SAMPLE_RATE,
  setChannel: APP_LOG_TELEMETRY_SAMPLE_RATE,
  set_next: APP_LOG_VOLUME_SAMPLE_RATE,
  update_check_error: APP_LOG_TELEMETRY_SAMPLE_RATE,
  webview_dom_content_loaded: APP_LOG_ULTRA_VOLUME_SAMPLE_RATE,
  webview_javascript_error: APP_LOG_VOLUME_SAMPLE_RATE,
  webview_page_loaded: APP_LOG_ULTRA_VOLUME_SAMPLE_RATE,
  webview_resource_error: APP_LOG_HIGH_VOLUME_SAMPLE_RATE,
  webview_security_policy_violation: APP_LOG_HIGH_VOLUME_SAMPLE_RATE,
  webview_unclean_restart: APP_LOG_ULTRA_VOLUME_SAMPLE_RATE,
  webview_unhandled_rejection: APP_LOG_VOLUME_SAMPLE_RATE,
} as const

export const APP_LOG_VOLUME_SAMPLED_ACTIONS = Object.keys(APP_LOG_ACTION_SAMPLE_RATES) as (keyof typeof APP_LOG_ACTION_SAMPLE_RATES)[]

const APP_LOG_DROPPED_ACTION_SET: ReadonlySet<string> = new Set(APP_LOG_DROPPED_ACTIONS)
const APP_LOG_ACTION_SAMPLE_RATE_MAP: ReadonlyMap<string, number> = new Map(Object.entries(APP_LOG_ACTION_SAMPLE_RATES))

// Population totals. A single device's own rows are complete, so do not use this
// when the query is grouped by device id.
export const APP_LOG_EVENT_COUNT_SQL = 'sum(_sample_interval * if(double2 > 0, double2, 1.0))'
export const APP_LOG_OWN_EVENT_COUNT_SQL = 'sum(_sample_interval)'
// Per-device cohort weight: because higher-rate cohorts (1-in-10) are strict
// hash-prefix subsets of lower-rate cohorts (1-in-5) and unsampled rows (1),
// aggregating each device's minimum observed rate first and summing those
// weights gives an unbiased population estimate even across 1x/5x/10x transitions.
export const APP_LOG_DEVICE_WEIGHT_SQL = 'min(if(double2 > 1, double2, 1.0))'

export function buildStatsInsightsCFQueries(baseWhere: string) {
  return {
    summaryQuery: `SELECT
    ${APP_LOG_EVENT_COUNT_SQL} AS total,
    COUNT(DISTINCT blob2) AS action_count
  FROM app_log
  WHERE ${baseWhere}`,
    summaryDevicesQuery: `SELECT
    sum(device_weight) AS device_count
  FROM (
    SELECT
      blob1 AS device_id,
      ${APP_LOG_DEVICE_WEIGHT_SQL} AS device_weight
    FROM app_log
    WHERE ${baseWhere}
    GROUP BY device_id
  )`,
    actionsQuery: `SELECT
    blob2 AS action,
    ${APP_LOG_EVENT_COUNT_SQL} AS total,
    COUNT(DISTINCT blob3) AS version_count,
    min(timestamp) AS first_seen,
    max(timestamp) AS last_seen,
    argMax(blob3, timestamp) AS latest_version_name,
    argMax(blob1, timestamp) AS latest_device_id
  FROM app_log
  WHERE ${baseWhere}
  GROUP BY action
  ORDER BY total DESC
  LIMIT 20`,
    actionDevicesQuery: `SELECT
    action,
    sum(device_weight) AS device_count
  FROM (
    SELECT
      blob2 AS action,
      blob1 AS device_id,
      ${APP_LOG_DEVICE_WEIGHT_SQL} AS device_weight
    FROM app_log
    WHERE ${baseWhere}
    GROUP BY action, device_id
  )
  GROUP BY action`,
    dailyQuery: `SELECT
    formatDateTime(toStartOfInterval(timestamp, INTERVAL '1' DAY), '%Y-%m-%d') AS date,
    blob2 AS action,
    ${APP_LOG_EVENT_COUNT_SQL} AS total
  FROM app_log
  WHERE ${baseWhere}
  GROUP BY date, action
  ORDER BY date ASC, total DESC`,
    versionsQuery: `SELECT
    action,
    version_name,
    sum(device_total) AS total,
    sum(device_weight) AS device_count,
    max(last_seen) AS last_seen
  FROM (
    SELECT
      blob2 AS action,
      blob3 AS version_name,
      blob1 AS device_id,
      ${APP_LOG_EVENT_COUNT_SQL} AS device_total,
      ${APP_LOG_DEVICE_WEIGHT_SQL} AS device_weight,
      max(timestamp) AS last_seen
    FROM app_log
    WHERE ${baseWhere}
    GROUP BY action, version_name, device_id
  )
  GROUP BY action, version_name
  ORDER BY total DESC
  LIMIT 30`,
    devicesQuery: `SELECT
    blob2 AS action,
    blob1 AS device_id,
    ${APP_LOG_OWN_EVENT_COUNT_SQL} AS total,
    argMax(blob3, timestamp) AS version_name,
    max(timestamp) AS last_seen
  FROM app_log
  WHERE ${baseWhere}
  GROUP BY action, device_id
  ORDER BY total DESC
  LIMIT 30`,
  }
}

export function mergeStatsInsightsDeviceCounts<
  TSummary extends { device_count?: unknown },
  TAction extends { action?: unknown, device_count?: unknown },
>(
  summaryRows: TSummary[],
  summaryDeviceRows: { device_count?: unknown }[],
  actionRows: TAction[],
  actionDeviceRows: { action?: unknown, device_count?: unknown }[],
) {
  const actionDeviceCounts = new Map<string, unknown>(
    actionDeviceRows.map(row => [String(row.action ?? ''), row.device_count ?? 0]),
  )
  const summary = summaryRows[0]
    ? { ...summaryRows[0], device_count: summaryDeviceRows[0]?.device_count ?? 0 }
    : undefined
  for (const row of actionRows)
    row.device_count = actionDeviceCounts.get(String(row.action ?? '')) ?? 0
  return summary
}

function appLogDeviceHash(deviceId: string) {
  let hash = 2166136261
  for (const char of deviceId)
    hash = Math.imul(hash ^ (char.codePointAt(0) ?? 0), 16777619)
  return hash >>> 0
}

export function appLogVolumeSampleRate(action: string): number {
  return APP_LOG_ACTION_SAMPLE_RATE_MAP.get(action) ?? 1
}

export function appLogDeviceKept(deviceId: string, sampleRate: number = APP_LOG_VOLUME_SAMPLE_RATE) {
  if (sampleRate <= 1)
    return true
  const limit = Math.floor((2 ** 32) / sampleRate)
  return appLogDeviceHash(deviceId) < limit
}

export function keepAppLogVolumeSample(action: string, deviceId: string) {
  if (APP_LOG_DROPPED_ACTION_SET.has(action))
    return false
  const rate = appLogVolumeSampleRate(action)
  if (rate <= 1)
    return true
  return appLogDeviceKept(deviceId, rate)
}

export const APP_LOG_DOWNLOAD_START_ACTIONS = [
  'download_0',
  'download_manifest_start',
  'download_zip_start',
] as const

const APP_LOG_DOWNLOAD_START_ACTION_SET: ReadonlySet<string> = new Set(APP_LOG_DOWNLOAD_START_ACTIONS)

export function isAppLogDownloadStartAction(action: string): boolean {
  return APP_LOG_DOWNLOAD_START_ACTION_SET.has(action)
}

export const DOWNLOAD_PROGRESS_SAMPLE_RATE = 1000

export function isIntermediateDownloadProgress(action: string) {
  return /^download_[1-9]0$/.test(action)
}

export function resolveAppLogSampleRate(action: string): number {
  if (isIntermediateDownloadProgress(action))
    return DOWNLOAD_PROGRESS_SAMPLE_RATE
  const volumeRate = appLogVolumeSampleRate(action)
  return volumeRate > 1 ? volumeRate : 0
}
