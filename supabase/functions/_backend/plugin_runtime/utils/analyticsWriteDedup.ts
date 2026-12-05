import type { DeviceComparable, DeviceExistingRowLike, DeviceInfoWriteCachePayload } from './deviceComparison.ts'
import type { DeviceWithoutCreatedAt } from './types.ts'
import { canSkipDeviceInfoWrite, hasComparableDeviceChanged, toComparableDevice } from './deviceComparison.ts'

type DeviceInfoDedupInput = Omit<DeviceWithoutCreatedAt, 'platform'> & {
  platform?: DeviceWithoutCreatedAt['platform'] | undefined
}

type DeviceInfoCacheLike = Omit<DeviceInfoWriteCachePayload, 'platform'> & {
  platform?: DeviceInfoWriteCachePayload['platform'] | undefined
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
const DEVICE_INFO_MEMORY_MAX_ENTRIES = 25_000

const deviceUsageMemory = new Map<string, number>()
const deviceUsageInFlight = new Map<string, Promise<void>>()

const deviceInfoMemory = new Map<string, DeviceInfoCacheLike>()
const deviceInfoInFlight = new Map<string, { comparable: DeviceComparable, promise: Promise<void> }>()

function getLru<T>(map: Map<string, T>, key: string): T | undefined {
  const value = map.get(key)
  if (value === undefined)
    return undefined
  map.delete(key)
  map.set(key, value)
  return value
}

function setLru<T>(map: Map<string, T>, key: string, value: T, maxEntries: number) {
  if (map.has(key))
    map.delete(key)
  map.set(key, value)
  if (map.size > maxEntries) {
    const oldest = map.keys().next().value
    if (oldest !== undefined)
      map.delete(oldest)
  }
}

function rememberDeviceUsageMemory(key: string, nowMs = Date.now()) {
  setLru(deviceUsageMemory, key, nowMs, DEVICE_USAGE_MEMORY_MAX_ENTRIES)
}

function rememberDeviceInfoMemory(key: string, payload: DeviceInfoCacheLike) {
  setLru(deviceInfoMemory, key, payload, DEVICE_INFO_MEMORY_MAX_ENTRIES)
}

/**
 * Synchronous in-isolate LRU + in-flight coalescing for `trackDeviceUsageCF`.
 * Eliminates concurrent batch/replay duplicate writes before touching Cache API.
 * `key` must include app_id, device_id, day, platform, version_build, and host.
 */
export function dedupeDeviceUsageWrite(
  key: string,
  run: (rememberWritten: () => void) => Promise<void>,
): Promise<boolean> {
  const now = Date.now()
  const cachedAt = getLru(deviceUsageMemory, key)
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
 * Synchronous in-isolate LRU + state-aware in-flight coalescing for `trackDevicesCF`.
 * Identical concurrent writes coalesce without touching Cache API; a concurrent
 * write with changed device fields queues behind the in-flight write so newer
 * state is never dropped or overwritten out of order.
 */
export function dedupeDeviceInfoWrite(
  key: string,
  device: DeviceInfoDedupInput,
  run: (rememberWritten: (payload: DeviceInfoCacheLike) => void) => Promise<DeviceInfoDedupOutcome>,
): Promise<DeviceInfoDedupOutcome> {
  const normalizedDevice = { ...device, platform: device.platform ?? null } as DeviceWithoutCreatedAt
  const memEntry = getLru(deviceInfoMemory, key)
  if (canSkipDeviceInfoWrite(memEntry as DeviceInfoWriteCachePayload | undefined, normalizedDevice))
    return Promise.resolve('cache_hit')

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
      const refreshed = getLru(deviceInfoMemory, key)
      if (canSkipDeviceInfoWrite(refreshed as DeviceInfoWriteCachePayload | undefined, normalizedDevice)) {
        outcome = 'cache_hit'
        return
      }
      outcome = await run(payload => rememberDeviceInfoMemory(key, payload))
    }
    finally {
      if (deviceInfoInFlight.get(key)?.promise === work)
        deviceInfoInFlight.delete(key)
    }
  })()

  deviceInfoInFlight.set(key, { comparable, promise: work })
  return work.then(() => outcome)
}

/** Clear in-isolate Analytics Engine dedup state (unit tests only). */
export function resetAnalyticsWriteDedupForTests() {
  deviceUsageMemory.clear()
  deviceUsageInFlight.clear()
  deviceInfoMemory.clear()
  deviceInfoInFlight.clear()
}
