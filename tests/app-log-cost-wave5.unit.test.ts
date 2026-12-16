import { afterEach, describe, expect, it, vi } from 'vitest'

const runtimeKey = vi.hoisted(() => ({ value: 'node' as string }))

vi.mock('hono/adapter', async (importOriginal) => {
  const actual = await importOriginal<typeof import('hono/adapter')>()
  return {
    ...actual,
    env: (c: any, runtime?: Parameters<typeof actual.env>[1]) => (runtimeKey.value === 'workerd' ? c?.env ?? {} : actual.env(c, runtime)),
    getRuntimeKey: () => runtimeKey.value,
  }
})

import {
  allowAppLogDownloadStart,
  allowAppLogGet,
  resetAnalyticsWriteDedupForTests,
} from '../supabase/functions/_backend/plugin_runtime/utils/analyticsWriteDedup.ts'
import {
  APP_LOG_DEBUG_CACHE_TTL_SECONDS,
  APP_LOG_DEBUG_CACHE_URL,
  APP_LOG_DEBUG_FETCH_CLAIM_MS,
  APP_LOG_DEBUG_LEASE_TTL_MS,
  APP_LOG_DEBUG_POLL_INTERVAL_MS,
  APP_LOG_DEBUG_REFRESH_INTERVAL_MS,
  APP_LOG_DEBUG_REMOTE_LEASE_TTL_MS,
  APP_LOG_DEBUG_STORAGE_KEY,
  APP_LOG_DEBUG_STORE_TIMEOUT_MS,
  appLogDebugCacheUrl,
  appLogDebugDeviceKey,
  getActiveAppLogDebugDeviceKeys,
  isAppLogDebugDevice,
  markAppLogDebugDevice,
  resetAppLogDebugLeaseForTests,
  resolveAppLogDebugCacheEnv,
  resolveSingleDebugDeviceId,
} from '../supabase/functions/_backend/plugin_runtime/utils/appLogDebugLease.ts'
import {
  APP_LOG_ACTION_SAMPLE_RATES,
  APP_LOG_DOWNLOAD_START_ACTIONS,
  APP_LOG_DROPPED_ACTIONS,
  APP_LOG_HIGH_VOLUME_SAMPLE_RATE,
  APP_LOG_TELEMETRY_SAMPLE_RATE,
  APP_LOG_ULTRA_VOLUME_SAMPLE_RATE,
  APP_LOG_VOLUME_SAMPLE_RATE,
  appLogDeviceKept,
  writeVersionUsageDataPoint,
} from '../supabase/functions/_backend/plugin_runtime/utils/appLogSampling.ts'
import { trackLogsCF as trackPluginLogsCF } from '../supabase/functions/_backend/plugin_runtime/utils/cloudflare.ts'
import {
  createStatsLogs as createPluginStatsLogs,
  isDroppedStatsLogAction,
  sendStatsAndDevice as sendPluginStatsAndDevice,
} from '../supabase/functions/_backend/plugin_runtime/utils/plugin_stats.ts'
import {
  coalesceSnippetEdgeLogpushRecords,
  estimateSnippetEdgeRecordPoints,
} from '../supabase/functions/_backend/plugin_runtime/utils/snippetEdgeReplay.ts'
import { trackLogsCF as trackApiLogsCF } from '../supabase/functions/_backend/utils/cloudflare.ts'
import { createStatsLogs as createApiStatsLogs } from '../supabase/functions/_backend/utils/plugin_stats.ts'
import { readStats } from '../supabase/functions/_backend/utils/stats.ts'

function createLogContext(writeDataPoint: ReturnType<typeof vi.fn>, extraEnv: Record<string, unknown> = {}) {
  return {
    env: { APP_LOG: { writeDataPoint }, ...extraEnv },
    req: { header: () => undefined },
    get: () => undefined,
  } as any
}

function createMemoryR2Bucket() {
  const store = new Map<string, { value: string, etag: string }>()
  let seq = 0
  const get = vi.fn(async (key: string) => {
    const entry = store.get(key)
    if (!entry)
      return null
    return {
      etag: entry.etag,
      text: async () => entry.value,
      json: async () => JSON.parse(entry.value),
    }
  })
  const put = vi.fn(async (key: string, value: string, options?: { onlyIf?: { etagMatches?: string, etagDoesNotMatch?: string } }) => {
    const current = store.get(key)
    if (options?.onlyIf?.etagDoesNotMatch === '*' && current)
      return null
    if (options?.onlyIf?.etagMatches !== undefined && current?.etag !== options.onlyIf.etagMatches)
      return null
    const etag = `etag-${++seq}`
    store.set(key, { value, etag })
    return { etag }
  })
  return { store, bucket: { get, put } as any, get, put }
}

function createMemoryKvNamespace() {
  const store = new Map<string, { value: string, expirationTtl?: number }>()
  const get = vi.fn(async (key: string) => store.get(key)?.value ?? null)
  const put = vi.fn(async (key: string, value: string, options?: { expirationTtl?: number }) => {
    store.set(key, { value, expirationTtl: options?.expirationTtl })
  })
  return { store, kv: { get, put } as any, get, put }
}

function findDeviceOutsideCohort(sampleRate: number, exclude?: string): string {
  for (let i = 0; i < 10_000; i++) {
    const id = `11111111-2222-4333-8444-${String(i).padStart(12, '0')}`
    if (id !== exclude && !appLogDeviceKept(id, sampleRate))
      return id
  }
  throw new Error('Could not find device outside cohort')
}

function findDroppedProgressAttempt(appId: string, deviceId: string, version: string): string {
  for (let i = 0; i < 100; i++) {
    const attempt = `attempt-${i}`
    if (isDroppedStatsLogAction('download_50', appId, deviceId, version, attempt))
      return attempt
  }
  throw new Error('Could not find dropped progress attempt')
}

describe('wave 5 app_log cost optimizations', () => {
  afterEach(() => {
    runtimeKey.value = 'node'
    resetAnalyticsWriteDedupForTests()
    resetAppLogDebugLeaseForTests()
    vi.useRealTimers()
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  it('cohort-samples set_next at 1-in-5 and ultra-volume telemetry at 1-in-50 while keeping download-start actions out of cohort sampling', () => {
    expect(APP_LOG_ACTION_SAMPLE_RATES.set_next).toBe(APP_LOG_VOLUME_SAMPLE_RATE)
    for (const action of APP_LOG_DOWNLOAD_START_ACTIONS)
      expect(action in APP_LOG_ACTION_SAMPLE_RATES).toBe(false)

    for (const action of [
      'app_launch_ready',
      'app_launch_start',
      'disableAutoUpdateUnderNative',
      'webview_dom_content_loaded',
      'webview_page_loaded',
      'webview_unclean_restart',
    ] as const) {
      expect(APP_LOG_ACTION_SAMPLE_RATES[action]).toBe(APP_LOG_ULTRA_VOLUME_SAMPLE_RATE)
    }

    // Strict nested subset invariant: 1-in-50 ⊂ 1-in-20 ⊂ 1-in-10 ⊂ 1-in-5.
    let kept50 = 0
    for (let i = 0; i < 3000; i++) {
      const id = `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`
      const in50 = appLogDeviceKept(id, APP_LOG_ULTRA_VOLUME_SAMPLE_RATE)
      const in20 = appLogDeviceKept(id, APP_LOG_HIGH_VOLUME_SAMPLE_RATE)
      const in10 = appLogDeviceKept(id, APP_LOG_TELEMETRY_SAMPLE_RATE)
      const in5 = appLogDeviceKept(id, APP_LOG_VOLUME_SAMPLE_RATE)
      if (in50) {
        kept50++
        expect(in20).toBe(true)
        expect(in10).toBe(true)
        expect(in5).toBe(true)
      }
      if (in20)
        expect(in10).toBe(true)
      if (in10)
        expect(in5).toBe(true)
    }
    expect(kept50).toBeGreaterThan(30)
    expect(kept50).toBeLessThan(100)
  })

  it('drops uninstall from app_log while keeping version_usage uninstall 100% unsampled', async () => {
    expect(APP_LOG_DROPPED_ACTIONS).toContain('uninstall')

    const appLogWrite = vi.fn()
    await trackPluginLogsCF(createLogContext(appLogWrite), 'com.example.app', '00000000-0000-4000-8000-000000000001', 'uninstall', '1.0.0')
    expect(appLogWrite).not.toHaveBeenCalled()

    const versionPoints: Array<{ blobs: string[], doubles?: number[], indexes: string[] }> = []
    await writeVersionUsageDataPoint({ writeDataPoint: point => versionPoints.push(point) }, '1.0.0', 'com.example.app', 'uninstall', 'prod')
    expect(versionPoints).toHaveLength(1)
    expect(versionPoints[0]?.blobs[2]).toBe('uninstall')
    expect(versionPoints[0]?.doubles).toBeUndefined()
  })

  it('dedupes app_log get offers per (app_id, device_id, version_name, UTC hour) so hourly and daily metrics keep offer evidence', async () => {
    const hour1End = Date.UTC(2026, 11, 9, 10, 59, 50)
    const hour2Start = Date.UTC(2026, 11, 9, 11, 0, 10)

    expect(allowAppLogGet('com.example.app', 'DEV-1', '1.2.3', hour1End)).toBe(true)
    // Same device (case-insensitive) + same bundle + same UTC hour -> suppressed.
    expect(allowAppLogGet('com.example.app', 'dev-1', '1.2.3', hour1End + 5_000)).toBe(false)
    // Different bundle in same UTC hour -> kept.
    expect(allowAppLogGet('com.example.app', 'dev-1', '1.2.4', hour1End + 5_000)).toBe(true)
    // Next UTC hour -> kept again so platformsHourly retains offer evidence.
    expect(allowAppLogGet('com.example.app', 'dev-1', '1.2.3', hour2Start)).toBe(true)
    expect(allowAppLogGet('com.example.app', 'dev-1', '1.2.3', hour2Start + 5_000)).toBe(false)

    resetAnalyticsWriteDedupForTests()
    const pluginWrite = vi.fn()
    const apiWrite = vi.fn()
    await trackPluginLogsCF(createLogContext(pluginWrite), 'com.example.app', 'dev-a', 'get', '2.0.0')
    await trackPluginLogsCF(createLogContext(pluginWrite), 'com.example.app', 'dev-a', 'get', '2.0.0')
    await trackApiLogsCF(createLogContext(apiWrite), 'com.example.app', 'dev-a', 'get', '2.0.0')
    await trackApiLogsCF(createLogContext(apiWrite), 'com.example.app', 'dev-a', 'get', '2.0.1')
    expect(pluginWrite).toHaveBeenCalledTimes(1)
    expect(apiWrite).toHaveBeenCalledTimes(1)
  })

  it('dedupes redundant download-start markers within the same attempt while preserving distinct retry attempts and legacy events without attempt_id', async () => {
    const beforeMidnight = Date.UTC(2026, 11, 9, 23, 59, 50)
    const afterMidnight = Date.UTC(2026, 11, 10, 0, 0, 10)

    expect(allowAppLogDownloadStart('com.example.app', 'DEV-1', '1.2.3', 'attempt-1', beforeMidnight)).toBe(true)
    // Redundant second start event (e.g. download_manifest_start right after download_0) in the same attempt -> suppressed.
    expect(allowAppLogDownloadStart('com.example.app', 'dev-1', '1.2.3', 'attempt-1', beforeMidnight + 5_000)).toBe(false)
    // Distinct retry attempt in the same hour -> kept so update_delivery_stats / bundle_install_stats keep exact retry start time.
    expect(allowAppLogDownloadStart('com.example.app', 'dev-1', '1.2.3', 'attempt-2', beforeMidnight + 5_000)).toBe(true)
    // Same attempt crossing midnight (next UTC hour/day) -> kept so cross-midnight failures keep offer evidence.
    expect(allowAppLogDownloadStart('com.example.app', 'dev-1', '1.2.3', 'attempt-1', afterMidnight)).toBe(true)
    // Legacy plugin without attempt_id -> never suppressed.
    expect(allowAppLogDownloadStart('com.example.app', 'dev-1', '1.2.3', undefined, beforeMidnight)).toBe(true)
    expect(allowAppLogDownloadStart('com.example.app', 'dev-1', '1.2.3', undefined, beforeMidnight + 5_000)).toBe(true)

    resetAnalyticsWriteDedupForTests()
    const outOfCohortDevice = findDeviceOutsideCohort(APP_LOG_VOLUME_SAMPLE_RATE)
    const pluginWrite = vi.fn()
    const context = createLogContext(pluginWrite)

    // Even for a device outside the 1-in-5 cohort, the first start action per attempt is kept unsampled (no double2),
    // redundant start markers for the same attempt are suppressed, and retries with a new attempt_id are kept.
    await trackPluginLogsCF(context, 'com.example.app', outOfCohortDevice, 'download_0', '2.0.0', { attempt_id: 'a-1' })
    await trackPluginLogsCF(context, 'com.example.app', outOfCohortDevice, 'download_manifest_start', '2.0.0', { attempt_id: 'a-1' })
    await trackPluginLogsCF(context, 'com.example.app', outOfCohortDevice, 'download_zip_start', '2.0.0', { attempt_id: 'a-1' })
    await trackPluginLogsCF(context, 'com.example.app', outOfCohortDevice, 'download_0', '2.0.0', { attempt_id: 'a-2' })
    expect(pluginWrite).toHaveBeenCalledTimes(2)
    expect(pluginWrite.mock.calls[0]?.[0]?.blobs[1]).toBe('download_0')
    expect(pluginWrite.mock.calls[0]?.[0]?.doubles).toBeUndefined()
    expect(pluginWrite.mock.calls[1]?.[0]?.blobs[1]).toBe('download_0')
    expect(pluginWrite.mock.calls[1]?.[0]?.doubles).toBeUndefined()
  })
})

describe('single-device 5-minute sliding unsampled debug lease', () => {
  afterEach(() => {
    runtimeKey.value = 'node'
    resetAnalyticsWriteDedupForTests()
    resetAppLogDebugLeaseForTests()
    vi.useRealTimers()
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  it('resolves only single-device queries from deviceIds or UUID search', () => {
    const uuid = '550e8400-e29b-41d4-a716-446655440000'
    expect(resolveSingleDebugDeviceId({ deviceIds: [uuid] })).toBe(uuid)
    expect(resolveSingleDebugDeviceId({ deviceIds: [uuid.toUpperCase(), ` ${uuid} `] })).toBe(uuid.toUpperCase())
    expect(resolveSingleDebugDeviceId({ deviceIds: ['custom-dev-1'] })).toBe('custom-dev-1')
    expect(resolveSingleDebugDeviceId({ deviceIds: ['dev-1', 'dev-2'] })).toBeNull()
    expect(resolveSingleDebugDeviceId({ search: uuid })).toBe(uuid)
    expect(resolveSingleDebugDeviceId({ search: '1.2.3' })).toBeNull()
    expect(resolveSingleDebugDeviceId({})).toBeNull()
  })

  it('sets a 5-minute lease in R2, throttles writes within 30s, slides while queries keep coming, and expires after 5m idle', async () => {
    const r2 = createMemoryR2Bucket()
    const apiContext = createLogContext(vi.fn(), { PLUGIN_STATE_POINTERS: r2.bucket })
    const deviceId = '550e8400-e29b-41d4-a716-446655440000'
    const t0 = 1_700_000_000_000

    await markAppLogDebugDevice(apiContext, 'com.example.app', deviceId, t0)
    expect(r2.put).toHaveBeenCalledTimes(1)
    expect(r2.store.has(APP_LOG_DEBUG_STORAGE_KEY)).toBe(true)

    // Repeated polls inside the 30s refresh throttle do not hammer R2, yet the remote lease headroom guarantees full 5m coverage from the throttled query.
    const t29s = t0 + APP_LOG_DEBUG_REFRESH_INTERVAL_MS - 1_000
    await markAppLogDebugDevice(apiContext, 'com.example.app', deviceId, t29s)
    expect(r2.put).toHaveBeenCalledTimes(1)
    resetAppLogDebugLeaseForTests()
    expect(await isAppLogDebugDevice(createLogContext(vi.fn(), { PLUGIN_STATE_POINTERS: r2.bucket }), 'com.example.app', deviceId, t29s + APP_LOG_DEBUG_LEASE_TTL_MS - 1_000)).toBe(true)

    // Continuing to query at t + 4m slides the window forward in R2.
    const t4m = t0 + 4 * 60 * 1000
    await markAppLogDebugDevice(apiContext, 'com.example.app', deviceId, t4m)
    expect(r2.put).toHaveBeenCalledTimes(2)

    // Simulate a separate regional plugin isolate reading only from R2.
    resetAppLogDebugLeaseForTests()
    const pluginContext = createLogContext(vi.fn(), { PLUGIN_STATE_POINTERS: r2.bucket })

    // Still active at t4m + remote TTL - 1s (case-insensitive deviceId match).
    expect(await isAppLogDebugDevice(pluginContext, 'com.example.app', deviceId.toUpperCase(), t4m + APP_LOG_DEBUG_REMOTE_LEASE_TTL_MS - 1_000)).toBe(true)
    // Cached inside the 10s poll window — no extra R2 read on hot-path check.
    expect(r2.get).toHaveBeenCalledTimes(4) // 2 reads during writes + 1 read for t29s check + 1 read in plugin isolate
    expect(await isAppLogDebugDevice(pluginContext, 'com.example.app', deviceId, t4m + APP_LOG_DEBUG_REMOTE_LEASE_TTL_MS - 500)).toBe(true)
    expect(r2.get).toHaveBeenCalledTimes(4)

    // Once the remote lease TTL elapses after the last query, the lease expires cleanly.
    expect(await isAppLogDebugDevice(pluginContext, 'com.example.app', deviceId, t4m + APP_LOG_DEBUG_REMOTE_LEASE_TTL_MS + 1)).toBe(false)
    // After the poll window elapses, a fresh R2 check also returns false.
    expect(await isAppLogDebugDevice(pluginContext, 'com.example.app', deviceId, t4m + APP_LOG_DEBUG_REMOTE_LEASE_TTL_MS + APP_LOG_DEBUG_POLL_INTERVAL_MS + 1)).toBe(false)
    expect(r2.get).toHaveBeenCalledTimes(5)
  })

  it('retries conditional R2 writes on concurrent cross-isolate updates so both devices keep their leases', async () => {
    const r2 = createMemoryR2Bucket()
    const t0 = 1_700_000_000_000
    const deviceA = '550e8400-e29b-41d4-a716-446655440001'
    const deviceB = '550e8400-e29b-41d4-a716-446655440002'

    // Seed initial object from Isolate A.
    await markAppLogDebugDevice(createLogContext(vi.fn(), { PLUGIN_STATE_POINTERS: r2.bucket }), 'com.example.app', deviceA, t0)

    // Simulate Isolate B reading the current ETag while another isolate concurrently writes a third device (deviceC) before Isolate B's put lands.
    resetAppLogDebugLeaseForTests()
    const deviceC = '550e8400-e29b-41d4-a716-446655440003'
    let injectedRace = false
    const racingBucket = {
      get: r2.get,
      put: vi.fn(async (key: string, value: string, options?: { onlyIf?: { etagMatches?: string, etagDoesNotMatch?: string } }) => {
        if (!injectedRace) {
          injectedRace = true
          // Another API isolate commits deviceC first, advancing the ETag before Isolate B's conditional put runs.
          const current = JSON.parse(r2.store.get(key)!.value) as { v: 1, leases: Record<string, number> }
          current.leases[appLogDebugDeviceKey('com.example.app', deviceC)!] = t0 + APP_LOG_DEBUG_LEASE_TTL_MS
          await r2.put(key, JSON.stringify(current), { onlyIf: { etagMatches: r2.store.get(key)!.etag } })
        }
        return r2.put(key, value, options)
      }),
    } as any

    await markAppLogDebugDevice(createLogContext(vi.fn(), { PLUGIN_STATE_POINTERS: racingBucket }), 'com.example.app', deviceB, t0 + 1_000)

    // Isolate B saw the ETag mismatch (null return), re-read the updated object, merged deviceB with deviceA + deviceC, and committed atomically.
    expect(racingBucket.put).toHaveBeenCalledTimes(2)
    resetAppLogDebugLeaseForTests()
    const pluginContext = createLogContext(vi.fn(), { PLUGIN_STATE_POINTERS: r2.bucket })
    expect(await isAppLogDebugDevice(pluginContext, 'com.example.app', deviceA, t0 + 2_000)).toBe(true)
    expect(await isAppLogDebugDevice(pluginContext, 'com.example.app', deviceB, t0 + 2_000)).toBe(true)
    expect(await isAppLogDebugDevice(pluginContext, 'com.example.app', deviceC, t0 + 2_000)).toBe(true)
  })

  it('uses in-isolate memory when R2 is absent without reading or writing PLUGIN_STATE KV', async () => {
    const kv = createMemoryKvNamespace()
    const t0 = 1_700_000_000_000
    const context = createLogContext(vi.fn(), { PLUGIN_STATE: kv.kv })

    await markAppLogDebugDevice(context, 'com.example.app', 'dev-local-1', t0)
    expect(kv.get).not.toHaveBeenCalled()
    expect(kv.put).not.toHaveBeenCalled()
    expect(await isAppLogDebugDevice(context, 'com.example.app', 'DEV-LOCAL-1', t0 + 1_000)).toBe(true)
    expect(await isAppLogDebugDevice(context, 'com.example.app', 'other-device', t0 + 1_000)).toBe(false)
    expect(kv.get).not.toHaveBeenCalled()
  })

  it('bypasses all app_log sampling, drops, and dedup for a leased device without double2 inflation, and resumes sampling after expiry', async () => {
    vi.useFakeTimers()
    const baseTime = new Date('2026-12-09T12:00:00.000Z')
    vi.setSystemTime(baseTime)

    const r2 = createMemoryR2Bucket()
    const appId = 'com.example.app'
    const debugDevice = findDeviceOutsideCohort(APP_LOG_VOLUME_SAMPLE_RATE)
    const normalDevice = findDeviceOutsideCohort(APP_LOG_VOLUME_SAMPLE_RATE, debugDevice)
    const droppedAttempt = findDroppedProgressAttempt(appId, debugDevice, '1.0.0')

    // API worker records the 5-minute lease on a single-device log query.
    await markAppLogDebugDevice(createLogContext(vi.fn(), { PLUGIN_STATE_POINTERS: r2.bucket }), appId, debugDevice, baseTime.getTime())

    // Simulate a separate plugin worker isolate with empty in-memory state.
    resetAppLogDebugLeaseForTests()
    const writeDataPoint = vi.fn()
    const pluginContext = createLogContext(writeDataPoint, { PLUGIN_STATE_POINTERS: r2.bucket })

    // 1) Dropped actions (noNew, uninstall) are written with weight 1.0 (no double2).
    await createPluginStatsLogs(pluginContext, appId, debugDevice, 'noNew', '1.0.0')
    await createPluginStatsLogs(pluginContext, appId, debugDevice, 'uninstall', '1.0.0')
    // 2) Cohort-sampled actions (1-in-5 set_next, 1-in-50 app_launch_ready) are written WITHOUT sample-rate inflation.
    await createPluginStatsLogs(pluginContext, appId, debugDevice, 'set_next', '1.0.0')
    await createPluginStatsLogs(pluginContext, appId, debugDevice, 'app_launch_ready', '1.0.0', { duration_ms: '320' })
    // 3) Intermediate download progress (1-in-1000) is written WITHOUT 1000x double2 inflation.
    await createPluginStatsLogs(pluginContext, appId, debugDevice, 'download_50', '1.0.0', { attempt_id: droppedAttempt })
    // 4) Duplicate download-start markers for the same attempt, repeated `get` offers, and 4th+ `download_manifest_file_fail` are NOT suppressed.
    await createPluginStatsLogs(pluginContext, appId, debugDevice, 'download_0', '1.0.0', { attempt_id: 'debug-attempt-1' })
    await createPluginStatsLogs(pluginContext, appId, debugDevice, 'download_manifest_start', '1.0.0', { attempt_id: 'debug-attempt-1' })
    await createPluginStatsLogs(pluginContext, appId, debugDevice, 'get', '1.0.0')
    await createPluginStatsLogs(pluginContext, appId, debugDevice, 'get', '1.0.0')
    for (let i = 0; i < 4; i++)
      await createPluginStatsLogs(pluginContext, appId, debugDevice, 'download_manifest_file_fail', `1.0.0:file-${i}.js`)

    expect(writeDataPoint).toHaveBeenCalledTimes(13)
    for (const [point] of writeDataPoint.mock.calls) {
      // Every debug-bypassed row must keep weight 1.0 (no double2 sample rate).
      expect(point.doubles?.[1]).toBeUndefined()
    }
    const launchPoint = writeDataPoint.mock.calls.find(([p]) => p.blobs[1] === 'app_launch_ready')?.[0]
    expect(launchPoint?.doubles).toEqual([320])

    // Non-debugged device outside the cohort remains suppressed on the exact same isolate.
    expect(normalDevice).not.toBe(debugDevice)
    const before = writeDataPoint.mock.calls.length
    await createPluginStatsLogs(pluginContext, appId, normalDevice, 'noNew', '1.0.0')
    await createPluginStatsLogs(pluginContext, appId, normalDevice, 'app_launch_ready', '1.0.0')
    expect(writeDataPoint.mock.calls.length).toBe(before)

    // Advance past the remote lease TTL -> normal sampling/dropping automatically resumes.
    vi.setSystemTime(new Date(baseTime.getTime() + APP_LOG_DEBUG_REMOTE_LEASE_TTL_MS + 1_000))
    const beforeExpired = writeDataPoint.mock.calls.length
    await createPluginStatsLogs(pluginContext, appId, debugDevice, 'noNew', '1.0.0')
    await createPluginStatsLogs(pluginContext, appId, debugDevice, 'app_launch_ready', '1.0.0')
    await createPluginStatsLogs(pluginContext, appId, debugDevice, 'download_50', '1.0.0', { attempt_id: droppedAttempt })
    expect(writeDataPoint.mock.calls.length).toBe(beforeExpired)
  })

  it('preserves edge-replayed records and adds APP_LOG headroom for leased devices in snippetEdgeReplay', async () => {
    const r2 = createMemoryR2Bucket()
    const t0 = 1_700_000_000_000
    const appId = 'com.example.app'
    const debugDevice = '550e8400-e29b-41d4-a716-446655440000'
    await markAppLogDebugDevice(createLogContext(vi.fn(), { PLUGIN_STATE_POINTERS: r2.bucket }), appId, debugDevice, t0)

    resetAppLogDebugLeaseForTests()
    const activeKeys = await getActiveAppLogDebugDeviceKeys({ PLUGIN_STATE_POINTERS: r2.bucket }, t0 + 1_000)
    const key = appLogDebugDeviceKey(appId, debugDevice)!
    expect(activeKeys.has(key)).toBe(true)

    const isDebug = (deviceKey: string) => activeKeys.has(deviceKey)
    const repeatedNoNew = {
      e: 'updates' as const,
      n: '1.0.0',
      t: t0 + 1_000,
      b: JSON.stringify({
        app_id: appId,
        device_id: debugDevice,
        version_name: '1.0.0',
        version_build: '1',
        version_os: '17.0',
        plugin_version: '7.0.0',
        platform: 'ios',
        is_prod: true,
        is_emulator: false,
      }),
    }
    const repeatedChannelSelf = {
      e: 'channel_self' as const,
      t: t0 + 1_000,
      b: JSON.stringify({
        app_id: appId,
        device_id: debugDevice,
        version_name: '1.0.0',
        version_build: '1',
        version_os: '17.0',
        plugin_version: '7.0.0',
        platform: 'ios',
        is_prod: true,
        is_emulator: false,
      }),
    }

    // Without debug lease, duplicate noNew / getChannel records coalesce to 1 each.
    expect(coalesceSnippetEdgeLogpushRecords([repeatedNoNew, repeatedNoNew], t0 + 2_000)).toHaveLength(1)
    expect(coalesceSnippetEdgeLogpushRecords([repeatedChannelSelf, repeatedChannelSelf], t0 + 2_000)).toHaveLength(1)
    // With active debug lease, every event is preserved and point estimation accounts for the APP_LOG write.
    expect(coalesceSnippetEdgeLogpushRecords([repeatedNoNew, repeatedNoNew], t0 + 2_000, isDebug)).toHaveLength(2)
    expect(coalesceSnippetEdgeLogpushRecords([repeatedChannelSelf, repeatedChannelSelf], t0 + 2_000, isDebug)).toHaveLength(2)
    expect(estimateSnippetEdgeRecordPoints(repeatedNoNew)).toBe(2)
    expect(estimateSnippetEdgeRecordPoints(repeatedNoNew, isDebug)).toBe(3)
    expect(estimateSnippetEdgeRecordPoints(repeatedChannelSelf)).toBe(1)
    expect(estimateSnippetEdgeRecordPoints(repeatedChannelSelf, isDebug)).toBe(2)
  })

  it('activates the debug lease from readStats on single-device queries and skips multi-device/app-wide queries', async () => {
    const r2 = createMemoryR2Bucket()
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async () =>
      new Response(JSON.stringify({ data: [], meta: [], rows: 0, rows_before_limit_at_least: 0 }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      }),
    )
    const context = {
      env: {
        APP_LOG: { writeDataPoint: vi.fn() },
        PLUGIN_STATE_POINTERS: r2.bucket,
        CF_ANALYTICS_TOKEN: 'test-token',
        CF_ACCOUNT_ANALYTICS_ID: 'test-account',
        CAPGO_PREVENT_BACKGROUND_FUNCTIONS: 'true',
      },
      req: { header: () => undefined },
      get: () => undefined,
    } as any

    // App-wide query -> does not write a debug lease.
    await readStats(context, { app_id: 'com.example.app', limit: 20 }, false)
    expect(r2.put).not.toHaveBeenCalled()

    // Multi-device query -> does not write a debug lease.
    await readStats(context, { app_id: 'com.example.app', deviceIds: ['dev-1', 'dev-2'], limit: 20 }, false)
    expect(r2.put).not.toHaveBeenCalled()

    // Single-device query -> writes a 5-minute debug lease in R2.
    await readStats(context, { app_id: 'com.example.app', deviceIds: ['550e8400-e29b-41d4-a716-446655440000'], limit: 20 }, false)
    expect(r2.put).toHaveBeenCalledTimes(1)
    expect(await isAppLogDebugDevice(context, 'com.example.app', '550e8400-e29b-41d4-a716-446655440000')).toBe(true)
    expect(fetchMock).toHaveBeenCalledTimes(3)
  })

  it('never shares R2 fetch promises across concurrent requests while still coalescing within one request', async () => {
    const r2 = createMemoryR2Bucket()
    const appId = 'com.example.app'
    const deviceA = '550e8400-e29b-41d4-a716-446655440010'
    const deviceB = '550e8400-e29b-41d4-a716-446655440011'
    const t0 = 1_700_000_000_000

    // Seed initial remote lease for deviceA and warm the isolate snapshot.
    await markAppLogDebugDevice(createLogContext(vi.fn(), { PLUGIN_STATE_POINTERS: r2.bucket }), appId, deviceA, t0)
    resetAppLogDebugLeaseForTests()

    const reqWarm = createLogContext(vi.fn(), { PLUGIN_STATE_POINTERS: r2.bucket })
    reqWarm.req.raw = new Request('https://plugin.eu.capgo.app/updates', { method: 'POST' })
    expect(await isAppLogDebugDevice(reqWarm, appId, deviceA, t0 + 1_000)).toBe(true)

    // Write deviceB directly to R2 so the next refresh will pick it up.
    const stored = JSON.parse(r2.store.get(APP_LOG_DEBUG_STORAGE_KEY)!.value) as { v: 1, leases: Record<string, number> }
    stored.leases[appLogDebugDeviceKey(appId, deviceB)!] = t0 + APP_LOG_DEBUG_REMOTE_LEASE_TTL_MS
    r2.store.set(APP_LOG_DEBUG_STORAGE_KEY, { value: JSON.stringify(stored), etag: 'etag-device-b' })

    // Advance past the 10s poll interval and stall Request A's R2 fetch (simulating
    // a request that ends before its promise settles under workerd's
    // handle_cross_request_promise_resolution flag).
    const tStale = t0 + APP_LOG_DEBUG_POLL_INTERVAL_MS + 2_000
    let resolveStalledGet!: (value: unknown) => void
    const stalledGet = vi.fn(() => new Promise(resolve => { resolveStalledGet = resolve }))
    const reqA = createLogContext(vi.fn(), { PLUGIN_STATE_POINTERS: { get: stalledGet, put: r2.put } })
    reqA.req.raw = new Request('https://plugin.eu.capgo.app/updates', { method: 'POST' })

    const reqB = createLogContext(vi.fn(), { PLUGIN_STATE_POINTERS: r2.bucket })
    reqB.req.raw = new Request('https://plugin.eu.capgo.app/updates', { method: 'POST' })

    const getCallsBefore = r2.get.mock.calls.length
    const reqAPromise = isAppLogDebugDevice(reqA, appId, deviceA, tStale)

    // Request B must resolve immediately from the cached snapshot without
    // awaiting Request A's promise or triggering a duplicate R2 GET.
    expect(await isAppLogDebugDevice(reqB, appId, deviceA, tStale + 10)).toBe(true)
    expect(stalledGet).toHaveBeenCalledTimes(1)
    expect(r2.get.mock.calls.length).toBe(getCallsBefore)

    // Once the claim window expires (even if Request A's fetch never settled),
    // Request C reclaims the refresh and loads deviceB from R2, coalescing
    // concurrent checks inside Request C itself to a single R2 GET.
    const reqC = createLogContext(vi.fn(), { PLUGIN_STATE_POINTERS: r2.bucket })
    reqC.req.raw = new Request('https://plugin.eu.capgo.app/updates', { method: 'POST' })
    const tAfterClaim = tStale + APP_LOG_DEBUG_FETCH_CLAIM_MS + 1
    const [reqCDeviceB, reqCUnknown] = await Promise.all([
      isAppLogDebugDevice(reqC, appId, deviceB, tAfterClaim),
      isAppLogDebugDevice(reqC, appId, '550e8400-e29b-41d4-a716-446655440099', tAfterClaim),
    ])
    expect(reqCDeviceB).toBe(true)
    expect(reqCUnknown).toBe(false)
    expect(r2.get.mock.calls.length).toBe(getCallsBefore + 1)

    // Unblock Request A's deferred promise late and verify it cannot clobber Request C's newer snapshot.
    resolveStalledGet(null)
    await reqAPromise
    const reqD = createLogContext(vi.fn(), { PLUGIN_STATE_POINTERS: r2.bucket })
    reqD.req.raw = new Request('https://plugin.eu.capgo.app/updates', { method: 'POST' })
    expect(await isAppLogDebugDevice(reqD, appId, deviceB, tAfterClaim + 100)).toBe(true)
    expect(r2.get.mock.calls.length).toBe(getCallsBefore + 1)
  })

  it('does not chain markAppLogDebugDevice writes across independent requests', async () => {
    const r2 = createMemoryR2Bucket()
    const appId = 'com.example.app'
    const deviceA = '550e8400-e29b-41d4-a716-446655440020'
    const deviceB = '550e8400-e29b-41d4-a716-446655440021'
    const t0 = 1_700_000_000_000

    let resolveStalledWriteRead!: (value: unknown) => void
    const stalledBucket = {
      get: vi.fn(() => new Promise(resolve => { resolveStalledWriteRead = resolve })),
      put: vi.fn(),
    } as any

    const reqA = createLogContext(vi.fn(), { PLUGIN_STATE_POINTERS: stalledBucket })
    const reqB = createLogContext(vi.fn(), { PLUGIN_STATE_POINTERS: r2.bucket })

    const writeAPromise = markAppLogDebugDevice(reqA, appId, deviceA, t0)

    // Request B must commit independently without awaiting Request A's pending write.
    await markAppLogDebugDevice(reqB, appId, deviceB, t0 + 10)
    expect(r2.put).toHaveBeenCalledTimes(1)

    resetAppLogDebugLeaseForTests()
    const pluginContext = createLogContext(vi.fn(), { PLUGIN_STATE_POINTERS: r2.bucket })
    expect(await isAppLogDebugDevice(pluginContext, appId, deviceB, t0 + 1_000)).toBe(true)

    resolveStalledWriteRead(null)
    await writeAPromise
  })

  it('runs createStatsLogs and sendStatsAndDevice in backgroundTask under workerd without blocking on stalled R2 reads', async () => {
    runtimeKey.value = 'workerd'
    const appId = 'com.example.app'
    const debugDevice = findDeviceOutsideCohort(APP_LOG_VOLUME_SAMPLE_RATE)
    const droppedAttempt = findDroppedProgressAttempt(appId, debugDevice, '1.0.0')
    const leasePayload = JSON.stringify({
      v: 1,
      leases: { [appLogDebugDeviceKey(appId, debugDevice)!]: Date.now() + APP_LOG_DEBUG_LEASE_TTL_MS },
    })

    const createR2Object = () => ({
      etag: 'etag-lease',
      text: async () => leasePayload,
      json: async () => JSON.parse(leasePayload),
    })

    // 1) createStatsLogs (plugin_runtime) schedules via waitUntil and returns before stalled R2 resolves.
    let resolveGet1!: (value: unknown) => void
    const stalledBucket1 = {
      get: vi.fn(() => new Promise(resolve => { resolveGet1 = resolve })),
      put: vi.fn(),
    }
    const waitUntilPromises1: Promise<unknown>[] = []
    const writeDataPoint1 = vi.fn()
    const ctx1 = {
      ...createLogContext(writeDataPoint1, { PLUGIN_STATE_POINTERS: stalledBucket1 }),
      executionCtx: { waitUntil: vi.fn((promise: Promise<unknown>) => waitUntilPromises1.push(promise)) },
    } as any

    await createPluginStatsLogs(ctx1, appId, debugDevice, 'download_50', '1.0.0', { attempt_id: droppedAttempt })
    expect(ctx1.executionCtx.waitUntil).toHaveBeenCalledTimes(1)
    expect(stalledBucket1.get).toHaveBeenCalledTimes(1)
    expect(writeDataPoint1).not.toHaveBeenCalled()

    resolveGet1(createR2Object())
    await Promise.all(waitUntilPromises1)
    expect(writeDataPoint1).toHaveBeenCalledTimes(1)
    expect(writeDataPoint1.mock.calls[0]?.[0]?.blobs[1]).toBe('download_50')
    expect(writeDataPoint1.mock.calls[0]?.[0]?.doubles).toBeUndefined()

    // 2) sendStatsAndDevice (plugin_runtime) also resolves immediately without awaiting R2.
    resetAppLogDebugLeaseForTests()
    let resolveGet2!: (value: unknown) => void
    const stalledBucket2 = {
      get: vi.fn(() => new Promise(resolve => { resolveGet2 = resolve })),
      put: vi.fn(),
    }
    const waitUntilPromises2: Promise<unknown>[] = []
    const writeDataPoint2 = vi.fn()
    const ctx2 = {
      ...createLogContext(writeDataPoint2, { PLUGIN_STATE_POINTERS: stalledBucket2 }),
      executionCtx: { waitUntil: vi.fn((promise: Promise<unknown>) => waitUntilPromises2.push(promise)) },
    } as any

    await sendPluginStatsAndDevice(
      ctx2,
      {
        app_id: appId,
        device_id: debugDevice,
        version_name: '1.0.0',
        version_build: '1',
        os_version: '18.0',
        platform: 'ios',
        plugin_version: '8.0.0',
        custom_id: '',
        is_prod: true,
        is_emulator: false,
        default_channel: null,
        updated_at: new Date().toISOString(),
      } as any,
      [{ action: 'noNew' }],
      true,
    )
    expect(ctx2.executionCtx.waitUntil).toHaveBeenCalledTimes(1)
    expect(writeDataPoint2).not.toHaveBeenCalled()

    resolveGet2(createR2Object())
    await Promise.all(waitUntilPromises2)
    expect(writeDataPoint2).toHaveBeenCalledTimes(1)
    expect(writeDataPoint2.mock.calls[0]?.[0]?.blobs[1]).toBe('noNew')

    // 3) backend utils/plugin_stats createStatsLogs follows the same backgroundTask behavior.
    resetAppLogDebugLeaseForTests()
    let resolveGet3!: (value: unknown) => void
    const stalledBucket3 = {
      get: vi.fn(() => new Promise(resolve => { resolveGet3 = resolve })),
      put: vi.fn(),
    }
    const waitUntilPromises3: Promise<unknown>[] = []
    const writeDataPoint3 = vi.fn()
    const ctx3 = {
      ...createLogContext(writeDataPoint3, { PLUGIN_STATE_POINTERS: stalledBucket3 }),
      executionCtx: { waitUntil: vi.fn((promise: Promise<unknown>) => waitUntilPromises3.push(promise)) },
    } as any

    await createApiStatsLogs(ctx3, appId, debugDevice, 'noNew', '1.0.0')
    expect(ctx3.executionCtx.waitUntil).toHaveBeenCalledTimes(1)
    expect(writeDataPoint3).not.toHaveBeenCalled()

    resolveGet3(createR2Object())
    await Promise.all(waitUntilPromises3)
    expect(writeDataPoint3).toHaveBeenCalledTimes(1)

    // 4) Missing executionCtx under workerd (e.g. Durable Object router or mock context) safely falls back inline.
    resetAppLogDebugLeaseForTests()
    const writeDataPoint4 = vi.fn()
    const ctxNoExec = {
      ...createLogContext(writeDataPoint4, {
        PLUGIN_STATE_POINTERS: { get: vi.fn(async () => createR2Object()), put: vi.fn() },
      }),
      get executionCtx() {
        throw new Error('This context has no ExecutionContext')
      },
    } as any

    await createPluginStatsLogs(ctxNoExec, appId, debugDevice, 'noNew', '1.0.0')
    expect(writeDataPoint4).toHaveBeenCalledTimes(1)
  })

  it('reads debug leases from caches.default across isolate resets with zero extra R2 GETs and never caches R2 errors', async () => {
    const cacheStore = new Map<string, Response>()
    const cacheKeyUrl = (request: RequestInfo | URL) => (typeof request === 'string' ? request : request instanceof URL ? request.toString() : request.url)
    const cacheMatch = vi.fn(async (request: RequestInfo | URL) => cacheStore.get(cacheKeyUrl(request))?.clone())
    const cachePut = vi.fn(async (request: RequestInfo | URL, response: Response) => {
      cacheStore.set(cacheKeyUrl(request), response.clone())
    })
    vi.stubGlobal('caches', { default: { match: cacheMatch, put: cachePut } })

    const r2 = createMemoryR2Bucket()
    const appId = 'com.example.app'
    const debugDevice = '550e8400-e29b-41d4-a716-446655440030'
    const t0 = 1_700_000_000_000
    r2.store.set(APP_LOG_DEBUG_STORAGE_KEY, {
      value: JSON.stringify({
        v: 1,
        leases: { [appLogDebugDeviceKey(appId, debugDevice)!]: t0 + APP_LOG_DEBUG_REMOTE_LEASE_TTL_MS },
      }),
      etag: 'etag-cache-seed',
    })

    const ctx = createLogContext(vi.fn(), { PLUGIN_STATE_POINTERS: r2.bucket })
    expect(await isAppLogDebugDevice(ctx, appId, debugDevice, t0 + 1_000)).toBe(true)
    expect(r2.get).toHaveBeenCalledTimes(1)
    expect(cacheMatch).toHaveBeenCalledTimes(1)
    expect(cachePut).toHaveBeenCalledTimes(1)
    const [putRequest, putResponse] = cachePut.mock.calls[0]!
    expect(cacheKeyUrl(putRequest)).toBe(APP_LOG_DEBUG_CACHE_URL)
    expect(putResponse.headers.get('cache-control')).toBe(`public, max-age=${APP_LOG_DEBUG_CACHE_TTL_SECONDS}`)
    expect(APP_LOG_DEBUG_CACHE_TTL_SECONDS).toBe(5)

    // Cold isolate reset in the same colo reads from caches.default without hitting R2.
    resetAppLogDebugLeaseForTests()
    expect(await isAppLogDebugDevice(ctx, appId, debugDevice, t0 + 2_000)).toBe(true)
    expect(r2.get).toHaveBeenCalledTimes(1)
    expect(cacheMatch).toHaveBeenCalledTimes(2)

    // Transient R2 errors must not populate caches.default.
    cacheStore.clear()
    cachePut.mockClear()
    resetAppLogDebugLeaseForTests()
    const failingBucket = {
      get: vi.fn(async () => {
        throw new Error('transient R2 failure')
      }),
      put: vi.fn(),
    } as any
    expect(await isAppLogDebugDevice(createLogContext(vi.fn(), { PLUGIN_STATE_POINTERS: failingBucket }), appId, debugDevice, t0 + 3_000)).toBe(false)
    expect(cachePut).not.toHaveBeenCalled()
  })

  it('isolates prod, preprod, and alpha debug lease cache keys while sharing keys across API and plugin workers of one environment', async () => {
    expect(resolveAppLogDebugCacheEnv(undefined)).toBe('default')
    expect(resolveAppLogDebugCacheEnv({ ENV_NAME: 'capgo_api-prod' })).toBe('prod')
    expect(resolveAppLogDebugCacheEnv({ ENV_NAME: 'capgo_plugin-eu-prod' })).toBe('prod')
    expect(resolveAppLogDebugCacheEnv({ ENV_NAME: 'capgo_api-preprod' })).toBe('preprod')
    expect(resolveAppLogDebugCacheEnv({ ENV_NAME: 'capgo_plugin-eu-preprod' })).toBe('preprod')
    expect(resolveAppLogDebugCacheEnv({ ENV_NAME: 'capgo_plugin-alpha' })).toBe('alpha')
    expect(appLogDebugCacheUrl({ ENV_NAME: 'capgo_api-prod' })).toBe(appLogDebugCacheUrl({ ENV_NAME: 'capgo_plugin-eu-prod' }))
    expect(appLogDebugCacheUrl({ ENV_NAME: 'capgo_plugin-eu-prod' })).not.toBe(appLogDebugCacheUrl({ ENV_NAME: 'capgo_plugin-eu-preprod' }))

    const cacheStore = new Map<string, Response>()
    const cacheKeyUrl = (request: RequestInfo | URL) => (typeof request === 'string' ? request : request instanceof URL ? request.toString() : request.url)
    vi.stubGlobal('caches', {
      default: {
        match: vi.fn(async (request: RequestInfo | URL) => cacheStore.get(cacheKeyUrl(request))?.clone()),
        put: vi.fn(async (request: RequestInfo | URL, response: Response) => {
          cacheStore.set(cacheKeyUrl(request), response.clone())
        }),
      },
    })

    const prodR2 = createMemoryR2Bucket()
    const preprodR2 = createMemoryR2Bucket()
    const appId = 'com.example.app'
    const prodDevice = '550e8400-e29b-41d4-a716-446655440031'
    const preprodDevice = '550e8400-e29b-41d4-a716-446655440032'
    const t0 = 1_700_000_000_000

    prodR2.store.set(APP_LOG_DEBUG_STORAGE_KEY, {
      value: JSON.stringify({ v: 1, leases: { [appLogDebugDeviceKey(appId, prodDevice)!]: t0 + APP_LOG_DEBUG_REMOTE_LEASE_TTL_MS } }),
      etag: 'etag-prod',
    })
    preprodR2.store.set(APP_LOG_DEBUG_STORAGE_KEY, {
      value: JSON.stringify({ v: 1, leases: { [appLogDebugDeviceKey(appId, preprodDevice)!]: t0 + APP_LOG_DEBUG_REMOTE_LEASE_TTL_MS } }),
      etag: 'etag-preprod',
    })

    const prodPluginCtx = createLogContext(vi.fn(), { ENV_NAME: 'capgo_plugin-eu-prod', PLUGIN_STATE_POINTERS: prodR2.bucket })
    const preprodPluginCtx = createLogContext(vi.fn(), { ENV_NAME: 'capgo_plugin-eu-preprod', PLUGIN_STATE_POINTERS: preprodR2.bucket })

    // Warm prod into the shared colo Cache API, then verify preprod does not see prod's lease.
    expect(await isAppLogDebugDevice(prodPluginCtx, appId, prodDevice, t0 + 1_000)).toBe(true)
    resetAppLogDebugLeaseForTests()
    expect(await isAppLogDebugDevice(preprodPluginCtx, appId, prodDevice, t0 + 2_000)).toBe(false)
    resetAppLogDebugLeaseForTests()
    expect(await isAppLogDebugDevice(preprodPluginCtx, appId, preprodDevice, t0 + 2_500)).toBe(true)

    // Preprod warming must not overwrite or hide prod's active lease on subsequent isolate resets.
    resetAppLogDebugLeaseForTests()
    expect(await isAppLogDebugDevice(prodPluginCtx, appId, prodDevice, t0 + 3_000)).toBe(true)
    expect(await isAppLogDebugDevice(prodPluginCtx, appId, preprodDevice, t0 + 3_000)).toBe(false)
  })

  it('cancels timed-out R2ObjectBody and Cache API ReadableStreams via reader.cancel()', async () => {
    vi.useFakeTimers()
    const appId = 'com.example.app'
    const debugDevice = '550e8400-e29b-41d4-a716-446655440040'
    const t0 = 1_700_000_000_000

    // 1) bucket.get resolves after timeout -> returned R2ObjectBody stream is cancelled before reading.
    let resolveLateGet!: (value: unknown) => void
    const lateCancel = vi.fn(async () => undefined)
    const lateBucket = {
      get: vi.fn(() => new Promise(resolve => { resolveLateGet = resolve })),
      put: vi.fn(),
    } as any
    const p1 = isAppLogDebugDevice(createLogContext(vi.fn(), { PLUGIN_STATE_POINTERS: lateBucket }), appId, debugDevice, t0)
    await vi.advanceTimersByTimeAsync(APP_LOG_DEBUG_STORE_TIMEOUT_MS + 1)
    expect(await p1).toBe(false)

    resolveLateGet({
      etag: 'etag-late',
      body: { cancel: lateCancel },
      text: async () => '{}',
    })
    await Promise.resolve()
    expect(lateCancel).toHaveBeenCalledTimes(1)

    // 2) bucket.get returns a real ReadableStream that stalls while locked to getReader() -> reader.cancel() aborts it cleanly.
    resetAppLogDebugLeaseForTests()
    let r2StreamCancelled = false
    const slowR2Stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode('{"v":1'))
      },
      cancel() {
        r2StreamCancelled = true
      },
    })
    const slowBodyBucket = {
      get: vi.fn(async () => ({
        etag: 'etag-slow-stream',
        body: slowR2Stream,
        text: () => Promise.reject(new Error('should read via getReader() instead of text()')),
      })),
      put: vi.fn(),
    } as any
    const p2 = isAppLogDebugDevice(createLogContext(vi.fn(), { PLUGIN_STATE_POINTERS: slowBodyBucket }), appId, debugDevice, t0 + 1)
    await Promise.resolve()
    await vi.advanceTimersByTimeAsync(APP_LOG_DEBUG_STORE_TIMEOUT_MS + 1)
    expect(await p2).toBe(false)
    expect(r2StreamCancelled).toBe(true)

    // 3) Cache API response ReadableStream that stalls while reading also cancels cleanly via reader.cancel().
    resetAppLogDebugLeaseForTests()
    let cacheStreamCancelled = false
    const slowCacheStream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(new TextEncoder().encode('{"v":1'))
      },
      cancel() {
        cacheStreamCancelled = true
      },
    })
    vi.stubGlobal('caches', {
      default: {
        match: vi.fn(async () => new Response(slowCacheStream, { status: 200 })),
        put: vi.fn(async () => undefined),
      },
    })
    const r2Fallback = createMemoryR2Bucket()
    const p3 = isAppLogDebugDevice(createLogContext(vi.fn(), { PLUGIN_STATE_POINTERS: r2Fallback.bucket }), appId, debugDevice, t0 + 2)
    await Promise.resolve()
    await vi.advanceTimersByTimeAsync(60)
    expect(await p3).toBe(false)
    expect(cacheStreamCancelled).toBe(true)
    expect(r2Fallback.get).toHaveBeenCalledTimes(1)
  })

  it('allows >100 ms cross-region R2 reads to succeed instead of timing out at 100 ms', async () => {
    vi.useFakeTimers()
    expect(APP_LOG_DEBUG_STORE_TIMEOUT_MS).toBeGreaterThanOrEqual(1000)

    const appId = 'com.example.app'
    const debugDevice = '550e8400-e29b-41d4-a716-446655440050'
    const t0 = 1_700_000_000_000
    const leasePayload = JSON.stringify({
      v: 1,
      leases: { [appLogDebugDeviceKey(appId, debugDevice)!]: t0 + APP_LOG_DEBUG_REMOTE_LEASE_TTL_MS },
    })

    const slowGet = vi.fn(() => new Promise(resolve => {
      setTimeout(() => {
        resolve({
          etag: 'etag-150ms',
          text: async () => leasePayload,
        })
      }, 150)
    }))

    const promise = isAppLogDebugDevice(
      createLogContext(vi.fn(), { PLUGIN_STATE_POINTERS: { get: slowGet, put: vi.fn() } }),
      appId,
      debugDevice,
      t0 + 1_000,
    )
    await vi.advanceTimersByTimeAsync(150)
    expect(await promise).toBe(true)
  })
})
