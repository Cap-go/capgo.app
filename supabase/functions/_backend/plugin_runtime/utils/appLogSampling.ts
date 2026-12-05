// Measured 2026-11-18 (app_log ~120.5M/day) and 2026-12-04/05 (~28.9M/day after
// Wave 1). Foreground, background, noNew and getChannel are not used by failure
// insights or native observe and are not stored.
// Cohort-sampled actions keep a deterministic device hash prefix in full (never
// a per-event coin flip) and store their rate in double2 so population totals
// and cohort device counts scale back. Higher-rate cohorts (1-in-10) are strict
// subsets of 1-in-5 cohorts. Real crashes, installs, update checks (`get`), and
// update/download failures stay 100% unsampled.
export const APP_LOG_VOLUME_SAMPLE_RATE = 5
export const APP_LOG_TELEMETRY_SAMPLE_RATE = 10

export const APP_LOG_DROPPED_ACTIONS = [
  'app_moved_to_background',
  'app_moved_to_foreground',
  'getChannel',
  'noNew',
] as const

export const APP_LOG_ACTION_SAMPLE_RATES = {
  app_killed_low_memory: APP_LOG_VOLUME_SAMPLE_RATE,
  app_launch_ready: APP_LOG_VOLUME_SAMPLE_RATE,
  app_launch_start: APP_LOG_TELEMETRY_SAMPLE_RATE,
  delete: APP_LOG_VOLUME_SAMPLE_RATE,
  disableAutoUpdateMetadata: APP_LOG_TELEMETRY_SAMPLE_RATE,
  disableAutoUpdateUnderNative: APP_LOG_TELEMETRY_SAMPLE_RATE,
  webview_dom_content_loaded: APP_LOG_TELEMETRY_SAMPLE_RATE,
  webview_page_loaded: APP_LOG_TELEMETRY_SAMPLE_RATE,
  webview_resource_error: APP_LOG_VOLUME_SAMPLE_RATE,
  webview_unclean_restart: APP_LOG_VOLUME_SAMPLE_RATE,
} as const

export const APP_LOG_VOLUME_SAMPLED_ACTIONS = Object.keys(APP_LOG_ACTION_SAMPLE_RATES) as (keyof typeof APP_LOG_ACTION_SAMPLE_RATES)[]

const APP_LOG_DROPPED_ACTION_SET: ReadonlySet<string> = new Set(APP_LOG_DROPPED_ACTIONS)
const APP_LOG_ACTION_SAMPLE_RATE_MAP: ReadonlyMap<string, number> = new Map(Object.entries(APP_LOG_ACTION_SAMPLE_RATES))

// Population totals. A single device's own rows are complete, so do not use this
// when the query is grouped by device id.
export const APP_LOG_EVENT_COUNT_SQL = 'sum(_sample_interval * if(double2 > 0, double2, 1.0))'
export const APP_LOG_OWN_EVENT_COUNT_SQL = 'sum(_sample_interval)'

export function scaleCohortDeviceCount(row: { device_count?: unknown, sample_rate_min?: unknown, sample_rate_max?: unknown }) {
  const min = Number(row.sample_rate_min)
  const seen = Number(row.device_count)
  // Mixed windows containing unsampled rows have sample_rate_min = 1 and stay
  // unscaled. When every row in the group is cohort-sampled (min > 1), cohorts
  // are nested hash prefixes, so scaling by the smallest active rate (min) is
  // exact for single-rate groups and safe across 5x/10x transitions.
  if (Number.isFinite(min) && min > 1 && Number.isFinite(seen))
    row.device_count = seen * min
}

function appLogDeviceHash(deviceId: string) {
  let hash = 2166136261
  for (let i = 0; i < deviceId.length; i++)
    hash = Math.imul(hash ^ deviceId.charCodeAt(i), 16777619)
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
