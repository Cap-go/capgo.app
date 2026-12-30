import type { DeviceComparable, DeviceExistingRowLike } from './deviceComparison.ts'
import type { DeviceWithoutCreatedAt } from './types.ts'
import { hasComparableDeviceChanged, toComparableDevice } from './deviceComparison.ts'

type DeviceInfoDedupInput = Omit<DeviceWithoutCreatedAt, 'platform'> & {
  platform?: DeviceWithoutCreatedAt['platform']
}

/**
 * Cache API timeout for background/replay analytics dedup (`trackDeviceUsageCF`
 * and `trackDevicesCF`). Both run inside `waitUntil` or the async snippet replay
 * queue (never on the synchronous device response path), so a 150ms budget avoids
 * the 20ms hot-path timeout failing open into duplicate Analytics Engine writes
 * during replay bursts.
 */
export const ANALYTICS_CACHE_TIMEOUT_MS = 150

const DEVICE_USAGE_MEMORY_MAX_ENTRIES = 50_000
const DEVICE_USAGE_MEMORY_TTL_MS = 24 * 60 * 60 * 1000

const MANIFEST_FILE_FAIL_MAX_PER_WINDOW = 3
const MANIFEST_FILE_FAIL_WINDOW_MS = 30 * 60 * 1000
const MANIFEST_FILE_FAIL_MEMORY_MAX_ENTRIES = 20_000
const APP_LOG_GET_MEMORY_MAX_ENTRIES = 50_000
const APP_LOG_DOWNLOAD_START_MEMORY_MAX_ENTRIES = 50_000
const UTC_HOUR_MS = 60 * 60 * 1000

/**
 * Restarting Map.keys() on each eviction repeatedly scans deleted slots in V8.
 * Keep recency in a doubly linked list of reusable slots instead. Slot zero is
 * the sentinel: next[0] is the oldest slot and prev[0] is the newest. Allocate
 * links on first use so isolates that never write pay no per-slot cost.
 */
function createLru<T>(limit: number) {
  const slots = new Map<string, number>()
  const keys: string[] = []
  const values: T[] = []
  const Links = limit <= 0xFFFF ? Uint16Array : Uint32Array
  let next = new Links(0)
  let prev = new Links(0)

  function promote(slot: number) {
    if (slot === prev[0])
      return
    next[prev[slot]] = next[slot]
    prev[next[slot]] = prev[slot]
    append(slot)
  }

  function append(slot: number) {
    prev[slot] = prev[0]
    next[slot] = 0
    next[prev[0]] = slot
    prev[0] = slot
  }

  return {
    get(key: string) {
      const slot = slots.get(key)
      if (slot === undefined)
        return undefined
      promote(slot)
      return values[slot]
    },
    set(key: string, value: T) {
      const existing = slots.get(key)
      if (existing !== undefined) {
        values[existing] = value
        promote(existing)
        return
      }

      let slot: number
      if (slots.size === limit) {
        slot = next[0]
        slots.delete(keys[slot])
        promote(slot)
      }
      else {
        if (slots.size === 0) {
          next = new Links(limit + 1)
          prev = new Links(limit + 1)
        }
        slot = slots.size + 1
        append(slot)
      }
      slots.set(key, slot)
      keys[slot] = key
      values[slot] = value
    },
    clear() {
      slots.clear()
      keys.length = 0
      values.length = 0
      next = new Links(0)
      prev = new Links(0)
    },
  }
}

const deviceUsageMemory = createLru<number>(DEVICE_USAGE_MEMORY_MAX_ENTRIES)
const deviceUsageInFlight = new Map<string, Promise<void>>()
const manifestFileFailCounts = createLru<{ count: number, windowStartMs: number }>(MANIFEST_FILE_FAIL_MEMORY_MAX_ENTRIES)
const appLogGetMemory = createLru<number>(APP_LOG_GET_MEMORY_MAX_ENTRIES)
const appLogDownloadStartMemory = createLru<number>(APP_LOG_DOWNLOAD_START_MEMORY_MAX_ENTRIES)

// DEVICE_INFO intentionally coalesces only concurrent in-flight writes per
// isolate (no long-lived isolate-local snapshot), so non-concurrent calls always
// revalidate against the colo-shared Cache API and detect cross-isolate
// rollbacks (v1 -> v2 on isolate B -> v1 on isolate A).
const deviceInfoInFlight = new Map<string, { comparable: DeviceComparable, promise: Promise<void> }>()

function rememberDeviceUsageMemory(key: string, nowMs = Date.now()) {
  deviceUsageMemory.set(key, nowMs)
}

/**
 * Synchronous in-isolate LRU + in-flight coalescing for `trackDeviceUsageCF`.
 * Daily MAU presence for `(app_id, device_id, day, platform, version_build)` is
 * monotonic within a calendar day, so isolate-local hits safely eliminate repeat
 * writes without cross-isolate staleness.
 */
export function dedupeDeviceUsageWrite(
  key: string,
  run: (rememberWritten: () => void) => Promise<void>,
): Promise<boolean> {
  const now = Date.now()
  const cachedAt = deviceUsageMemory.get(key)
  if (cachedAt !== undefined && now - cachedAt < DEVICE_USAGE_MEMORY_TTL_MS)
    return Promise.resolve(true)

  const existing = deviceUsageInFlight.get(key)
  if (existing)
    return existing.then(() => true)

  let work!: Promise<void>
  work = (async () => {
    try {
      await run(() => rememberDeviceUsageMemory(key))
    }
    finally {
      if (deviceUsageInFlight.get(key) === work)
        deviceUsageInFlight.delete(key)
    }
  })()

  deviceUsageInFlight.set(key, work)
  return work.then(() => false)
}

type DeviceInfoDedupOutcome = 'cache_hit' | 'wrote' | 'error'

/**
 * State-aware in-flight coalescing for `trackDevicesCF`.
 * Identical concurrent writes coalesce without duplicating Cache API or
 * Analytics Engine calls; a concurrent write with changed device fields queues
 * behind the in-flight write so newer state is never dropped or overwritten out
 * of order. Non-concurrent calls always revalidate against the colo-shared Cache API.
 */
export function dedupeDeviceInfoWrite(
  key: string,
  device: DeviceInfoDedupInput,
  run: () => Promise<DeviceInfoDedupOutcome>,
): Promise<DeviceInfoDedupOutcome> {
  const normalizedDevice = { ...device, platform: device.platform ?? null } as DeviceWithoutCreatedAt
  const comparable = toComparableDevice(normalizedDevice)
  const previous = deviceInfoInFlight.get(key)
  if (previous && !hasComparableDeviceChanged(previous.comparable as DeviceExistingRowLike, normalizedDevice))
    return previous.promise.then(() => 'cache_hit')

  let outcome: DeviceInfoDedupOutcome = 'wrote'
  let work!: Promise<void>
  work = (async () => {
    try {
      if (previous)
        await previous.promise.catch(() => undefined)
      outcome = await run()
    }
    finally {
      if (deviceInfoInFlight.get(key)?.promise === work)
        deviceInfoInFlight.delete(key)
    }
  })()

  deviceInfoInFlight.set(key, { comparable, promise: work })
  return work.then(() => outcome)
}

/**
 * Cap per-file `download_manifest_file_fail` bursts in-isolate to the first 3
 * failures per `(app_id, device_id, bundle_version)` per 30-minute window.
 * Preserves affected-device counts and initial failing file diagnostics while
 * stopping 50-500x retry storms from a single broken manifest download.
 */
export function allowManifestFileFailLog(
  appId: string,
  deviceId: string,
  versionName: string,
  nowMs = Date.now(),
): boolean {
  const colonIdx = versionName.indexOf(':')
  const bundleVersion = colonIdx > 0 ? versionName.slice(0, colonIdx) : versionName
  const key = `${appId}\0${deviceId.toLowerCase()}\0${bundleVersion}`
  const existing = manifestFileFailCounts.get(key)
  if (!existing || nowMs - existing.windowStartMs >= MANIFEST_FILE_FAIL_WINDOW_MS) {
    manifestFileFailCounts.set(key, { count: 1, windowStartMs: nowMs })
    return true
  }
  if (existing.count >= MANIFEST_FILE_FAIL_MAX_PER_WINDOW)
    return false
  existing.count += 1
  return true
}

/**
 * Dedupe `get` update-offer writes to `app_log` in-isolate to once per
 * `(app_id, device_id, version_name, UTC hour)`. Preserves hourly offer
 * evidence for both daily and hourly `public_live_update_metrics` queries
 * while suppressing repeat foreground-poll spam within the same hour.
 */
export function allowAppLogGet(
  appId: string,
  deviceId: string,
  versionName: string,
  nowMs = Date.now(),
): boolean {
  if (!appId || !deviceId)
    return true
  const utcHour = Math.floor(nowMs / UTC_HOUR_MS)
  const key = `${appId}\0${deviceId.toLowerCase()}\0${versionName}\0${utcHour}`
  if (appLogGetMemory.get(key) === utcHour)
    return false
  appLogGetMemory.set(key, utcHour)
  return true
}

/**
 * Keep the first download-start marker (`download_0`, `download_manifest_start`,
 * or `download_zip_start`) per `(app_id, device_id, version_name, UTC hour, attempt_id)`
 * unsampled in `app_log`, suppressing only redundant secondary start markers
 * emitted for the same download attempt. Distinct retry attempts carry a new
 * `attempt_id` (so retry start timestamps stay exact for `update_delivery_stats`
 * and `bundle_install_stats`), and legacy events without an `attempt_id` are
 * never suppressed.
 */
export function allowAppLogDownloadStart(
  appId: string,
  deviceId: string,
  versionName: string,
  attemptId?: string,
  nowMs = Date.now(),
): boolean {
  const normalizedAttemptId = attemptId?.trim()
  if (!appId || !deviceId || !normalizedAttemptId)
    return true
  const utcHour = Math.floor(nowMs / UTC_HOUR_MS)
  const key = `${appId}\0${deviceId.toLowerCase()}\0${versionName}\0${utcHour}\0${normalizedAttemptId}`
  if (appLogDownloadStartMemory.get(key) === utcHour)
    return false
  appLogDownloadStartMemory.set(key, utcHour)
  return true
}

/** Clear in-isolate Analytics Engine dedup state (unit tests only). */
export function resetAnalyticsWriteDedupForTests() {
  deviceUsageMemory.clear()
  deviceUsageInFlight.clear()
  deviceInfoInFlight.clear()
  manifestFileFailCounts.clear()
  appLogGetMemory.clear()
  appLogDownloadStartMemory.clear()
}
