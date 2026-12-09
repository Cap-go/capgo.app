import type { KVNamespace, R2Bucket } from '@cloudflare/workers-types'
import type { Context } from 'hono'
import { cloudlogErr, serializeError } from './logging.ts'

/**
 * Sliding 5-minute unsampled debug lease for single-device log inspection.
 *
 * When a user queries logs for a single device (frontend Device Logs / Observe
 * device view, API `/private/stats`, `/private/stats/export`, `/private/observe`,
 * or CLI `capgo app debug --device <id>`), `readStats` records a 5-minute lease
 * for `(app_id, device_id)` in the shared `PLUGIN_STATE_POINTERS` R2 bucket
 * (falling back to `PLUGIN_STATE` KV when R2 is absent).
 *
 * While the lease is active — and extended whenever single-device log queries
 * keep arriving — `app_log` drops, cohort sampling, intermediate progress
 * sampling, daily `get` dedup, and `download_manifest_file_fail` burst capping
 * are bypassed for that device (and written with weight 1.0, i.e. no `double2`
 * scaling, so fleet-wide Insights/Observe totals are never inflated).
 *
 * All leases live in a single compact JSON object polled at most once per
 * `APP_LOG_DEBUG_POLL_INTERVAL_MS` per warm plugin isolate, keeping R2 Class B
 * read volume O(isolates) independent of request, app, or device count.
 */
export const APP_LOG_DEBUG_LEASE_TTL_MS = 5 * 60 * 1000
export const APP_LOG_DEBUG_REFRESH_INTERVAL_MS = 30 * 1000
export const APP_LOG_DEBUG_POLL_INTERVAL_MS = 10 * 1000
export const APP_LOG_DEBUG_STORAGE_KEY = 'app-log-debug/v1/active.json'

const APP_LOG_DEBUG_STORE_TIMEOUT_MS = 100
const APP_LOG_DEBUG_MAX_ENTRIES = 500
const APP_LOG_DEBUG_KV_TTL_SECONDS = 600
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export interface AppLogDebugLeaseEnv {
  PLUGIN_STATE_POINTERS?: R2Bucket
  PLUGIN_STATE?: KVNamespace
}

interface StoredAppLogDebugLeases {
  v: 1
  leases: Record<string, number>
}

interface RemoteSnapshot {
  fetchedAtMs: number
  leases: Map<string, number>
}

const localDebugDevices = new Map<string, number>()
const lastRemoteRefreshAt = new Map<string, number>()
let remoteSnapshot: RemoteSnapshot | null = null
let remoteFetchInFlight: Promise<Map<string, number>> | null = null
let remoteWriteChain: Promise<void> = Promise.resolve()

export function appLogDebugDeviceKey(appId: string, deviceId: string): string | null {
  const normalizedAppId = appId.trim()
  const normalizedDeviceId = deviceId.trim().toLowerCase()
  if (!normalizedAppId || !normalizedDeviceId)
    return null
  return `${normalizedAppId}\0${normalizedDeviceId}`
}

/**
 * Extracts the target device ID when a log query is scoped to a single device
 * (either `deviceIds` containing one distinct ID, or an unfiltered `search`
 * matching a full device UUID). Multi-device and app-wide queries return null.
 */
export function resolveSingleDebugDeviceId(params: { deviceIds?: string[], search?: string }): string | null {
  const uniqueDevices = new Map<string, string>()
  for (const raw of params.deviceIds ?? []) {
    const trimmed = raw.trim()
    if (!trimmed)
      continue
    const normalized = trimmed.toLowerCase()
    if (!uniqueDevices.has(normalized))
      uniqueDevices.set(normalized, trimmed)
  }
  if (uniqueDevices.size === 1)
    return uniqueDevices.values().next().value ?? null
  if (uniqueDevices.size > 1)
    return null

  const trimmedSearch = params.search?.trim()
  if (trimmedSearch && UUID_PATTERN.test(trimmedSearch))
    return trimmedSearch
  return null
}

function withStoreTimeout<T>(operation: () => Promise<T>, label: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  return Promise.race([
    operation(),
    new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error(`${label} timed out`)), APP_LOG_DEBUG_STORE_TIMEOUT_MS)
    }),
  ]).finally(() => {
    clearTimeout(timer)
  })
}

function parseStoredLeases(raw: unknown, nowMs: number): Map<string, number> {
  const result = new Map<string, number>()
  if (!raw || typeof raw !== 'object')
    return result
  const leases = (raw as Partial<StoredAppLogDebugLeases>).leases
  if (!leases || typeof leases !== 'object' || Array.isArray(leases))
    return result
  for (const [key, expiresAtMs] of Object.entries(leases)) {
    if (typeof expiresAtMs === 'number' && Number.isFinite(expiresAtMs) && expiresAtMs > nowMs)
      result.set(key, expiresAtMs)
  }
  return result
}

function pruneAndCapLeases(leases: Map<string, number>, nowMs: number): Map<string, number> {
  const active: [string, number][] = []
  for (const [key, expiresAtMs] of leases) {
    if (expiresAtMs > nowMs)
      active.push([key, expiresAtMs])
  }
  if (active.length > APP_LOG_DEBUG_MAX_ENTRIES) {
    active.sort((a, b) => b[1] - a[1])
    active.length = APP_LOG_DEBUG_MAX_ENTRIES
  }
  return new Map(active)
}

function pruneLocalState(nowMs: number) {
  for (const [key, expiresAtMs] of localDebugDevices) {
    if (expiresAtMs <= nowMs)
      localDebugDevices.delete(key)
  }
  if (localDebugDevices.size > APP_LOG_DEBUG_MAX_ENTRIES) {
    const capped = pruneAndCapLeases(localDebugDevices, nowMs)
    localDebugDevices.clear()
    for (const [key, expiresAtMs] of capped)
      localDebugDevices.set(key, expiresAtMs)
  }
  for (const [key, refreshedAtMs] of lastRemoteRefreshAt) {
    if (nowMs - refreshedAtMs >= APP_LOG_DEBUG_REFRESH_INTERVAL_MS || !localDebugDevices.has(key))
      lastRemoteRefreshAt.delete(key)
  }
}

async function readRemoteLeases(env: AppLogDebugLeaseEnv | undefined, nowMs: number): Promise<Map<string, number>> {
  if (env?.PLUGIN_STATE_POINTERS) {
    const object = await withStoreTimeout(() => env.PLUGIN_STATE_POINTERS!.get(APP_LOG_DEBUG_STORAGE_KEY), 'app_log_debug R2 get')
    if (!object)
      return new Map()
    const text = await withStoreTimeout(() => object.text(), 'app_log_debug R2 text')
    if (!text)
      return new Map()
    try {
      return parseStoredLeases(JSON.parse(text), nowMs)
    }
    catch {
      return new Map()
    }
  }
  if (env?.PLUGIN_STATE) {
    const text = await withStoreTimeout(() => env.PLUGIN_STATE!.get(APP_LOG_DEBUG_STORAGE_KEY), 'app_log_debug KV get')
    if (!text)
      return new Map()
    try {
      return parseStoredLeases(JSON.parse(text), nowMs)
    }
    catch {
      return new Map()
    }
  }
  return new Map()
}

async function writeRemoteLeases(env: AppLogDebugLeaseEnv | undefined, leases: Map<string, number>): Promise<void> {
  const payload = JSON.stringify({ v: 1, leases: Object.fromEntries(leases) } satisfies StoredAppLogDebugLeases)
  if (env?.PLUGIN_STATE_POINTERS) {
    await withStoreTimeout(
      () => env.PLUGIN_STATE_POINTERS!.put(APP_LOG_DEBUG_STORAGE_KEY, payload, { httpMetadata: { contentType: 'application/json' } }),
      'app_log_debug R2 put',
    )
    return
  }
  if (env?.PLUGIN_STATE) {
    await withStoreTimeout(
      () => env.PLUGIN_STATE!.put(APP_LOG_DEBUG_STORAGE_KEY, payload, { expirationTtl: APP_LOG_DEBUG_KV_TTL_SECONDS }),
      'app_log_debug KV put',
    )
  }
}

function hasRemoteStore(env: AppLogDebugLeaseEnv | undefined): boolean {
  return Boolean(env?.PLUGIN_STATE_POINTERS || env?.PLUGIN_STATE)
}

async function loadRemoteLeasesCached(env: AppLogDebugLeaseEnv | undefined, nowMs: number): Promise<Map<string, number>> {
  if (!hasRemoteStore(env))
    return new Map()

  if (remoteSnapshot && nowMs >= remoteSnapshot.fetchedAtMs && nowMs - remoteSnapshot.fetchedAtMs < APP_LOG_DEBUG_POLL_INTERVAL_MS)
    return remoteSnapshot.leases

  if (remoteFetchInFlight)
    return remoteFetchInFlight

  let fetchPromise!: Promise<Map<string, number>>
  fetchPromise = (async () => {
    try {
      const fetched = await readRemoteLeases(env, nowMs)
      remoteSnapshot = { fetchedAtMs: nowMs, leases: fetched }
      return fetched
    }
    catch {
      // Preserve any previously loaded non-expired leases during transient R2/KV
      // errors, and still advance fetchedAtMs so errors never trigger hot-path read storms.
      const preserved = remoteSnapshot ? pruneAndCapLeases(remoteSnapshot.leases, nowMs) : new Map<string, number>()
      remoteSnapshot = { fetchedAtMs: nowMs, leases: preserved }
      return preserved
    }
    finally {
      if (remoteFetchInFlight === fetchPromise)
        remoteFetchInFlight = null
    }
  })()

  remoteFetchInFlight = fetchPromise
  return fetchPromise
}

/**
 * Starts or slides a 5-minute unsampled `app_log` debug lease for `(appId, deviceId)`.
 * Updates in-isolate state immediately and throttles remote R2/KV refreshes to at most
 * once per `APP_LOG_DEBUG_REFRESH_INTERVAL_MS` per device while polling continues.
 */
export async function markAppLogDebugDevice(
  c: Context,
  appId: string,
  deviceId: string,
  nowMs = Date.now(),
): Promise<void> {
  const key = appLogDebugDeviceKey(appId, deviceId)
  if (!key)
    return

  pruneLocalState(nowMs)
  const expiresAtMs = nowMs + APP_LOG_DEBUG_LEASE_TTL_MS
  const nextExpiry = Math.max(localDebugDevices.get(key) ?? 0, expiresAtMs)
  localDebugDevices.set(key, nextExpiry)
  if (remoteSnapshot)
    remoteSnapshot.leases.set(key, Math.max(remoteSnapshot.leases.get(key) ?? 0, nextExpiry))

  const env = c.env as AppLogDebugLeaseEnv | undefined
  if (!hasRemoteStore(env))
    return

  const lastRefreshed = lastRemoteRefreshAt.get(key)
  if (lastRefreshed !== undefined && nowMs >= lastRefreshed && nowMs - lastRefreshed < APP_LOG_DEBUG_REFRESH_INTERVAL_MS)
    return

  lastRemoteRefreshAt.set(key, nowMs)

  const writeOp = remoteWriteChain.catch(() => undefined).then(async () => {
    try {
      const existing = await readRemoteLeases(env, nowMs)
      for (const [localKey, localExp] of localDebugDevices) {
        if (localExp > nowMs)
          existing.set(localKey, Math.max(existing.get(localKey) ?? 0, localExp))
      }
      existing.set(key, Math.max(existing.get(key) ?? 0, nextExpiry))
      const merged = pruneAndCapLeases(existing, nowMs)
      await writeRemoteLeases(env, merged)
      remoteSnapshot = { fetchedAtMs: nowMs, leases: merged }
    }
    catch (error) {
      if (lastRemoteRefreshAt.get(key) === nowMs)
        lastRemoteRefreshAt.delete(key)
      cloudlogErr({ requestId: c.get('requestId'), message: 'app_log_debug_lease_write_failed', app_id: appId, error: serializeError(error) })
    }
  })

  remoteWriteChain = writeOp
  await writeOp
}

/**
 * Returns true if `(appId, deviceId)` currently has an active 5-minute unsampled
 * debug lease (checked locally first, then against the 10s-cached R2/KV snapshot).
 */
export async function isAppLogDebugDevice(
  c: Context,
  appId: string,
  deviceId: string,
  nowMs = Date.now(),
): Promise<boolean> {
  const key = appLogDebugDeviceKey(appId, deviceId)
  if (!key)
    return false

  const localExp = localDebugDevices.get(key)
  if (localExp !== undefined) {
    if (localExp > nowMs)
      return true
    localDebugDevices.delete(key)
  }

  const env = c.env as AppLogDebugLeaseEnv | undefined
  if (!hasRemoteStore(env))
    return false

  const remoteLeases = await loadRemoteLeasesCached(env, nowMs)
  const remoteExp = remoteLeases.get(key)
  return remoteExp !== undefined && remoteExp > nowMs
}

/**
 * Returns the set of active `"${appId}\0${deviceId.toLowerCase()}"` keys from
 * local + cached remote state (used by `snippetEdgeReplay` to avoid coalescing
 * or capping records for actively debugged devices).
 */
export async function getActiveAppLogDebugDeviceKeys(
  env: AppLogDebugLeaseEnv | undefined,
  nowMs = Date.now(),
): Promise<Set<string>> {
  const active = new Set<string>()
  for (const [key, expiresAtMs] of localDebugDevices) {
    if (expiresAtMs > nowMs)
      active.add(key)
    else
      localDebugDevices.delete(key)
  }
  const remoteLeases = await loadRemoteLeasesCached(env, nowMs)
  for (const [key, expiresAtMs] of remoteLeases) {
    if (expiresAtMs > nowMs)
      active.add(key)
  }
  return active
}

/** Clear in-isolate debug lease state (unit tests only). */
export function resetAppLogDebugLeaseForTests() {
  localDebugDevices.clear()
  lastRemoteRefreshAt.clear()
  remoteSnapshot = null
  remoteFetchInFlight = null
  remoteWriteChain = Promise.resolve()
}
