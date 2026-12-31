import type { AnalyticsEngineDataset, D1Database, Hyperdrive, KVNamespace, Queue, R2Bucket } from '@cloudflare/workers-types'
import type { Context } from 'hono'
import type { DeviceInfoWriteCachePayload } from './deviceComparison.ts'
import type { StatsInsightRawAction, StatsInsightRawDaily, StatsInsightRawDevice, StatsInsightRawSummary, StatsInsightRawVersion } from './statsInsights.ts'
import type { SnippetEdgeStatsEnv } from './snippetEdgeReplay.ts'
import type { Database } from './supabase.types.ts'
import type { ChannelDeviceOverrideIds, ChannelDevicePlatform, DeviceRes, DeviceWithoutCreatedAt, NativeVersionUsage, ReadDevicesParams, ReadStatsInsightsParams, ReadStatsParams, StatsInsightsResult, StatsMetadata, VersionUsage, VersionUsageChannel } from './types.ts'
import {
  buildAnalyticsEngineSqlContainsLower,
  buildAnalyticsEngineSqlEquals,
  buildAnalyticsEngineSqlGt,
  buildAnalyticsEngineSqlIn,
  buildStatsPaginationOrderBy,
  collectExactAnalyticsEngineSearchPage,
  countExactAnalyticsEngineSearchMatches,
  MAX_EXACT_DEVICES_CANDIDATE_PAGE_SIZE,
  MAX_EXACT_STATS_CANDIDATE_PAGE_SIZE,
  needsAnalyticsEngineSearchPostFilter,
  normalizeAnalyticsEngineCursorTime,
} from './analyticsEngineSqlString.ts'
import { restoreAnalyticsEngineAppId, toAnalyticsEngineIndex, writeAnalyticsDataPoint, writeAnalyticsDataPointRetryOnce } from './analyticsEngineWrite.ts'
import { allowAppLogDownloadStart, allowAppLogGet, allowManifestFileFailLog, ANALYTICS_CACHE_TIMEOUT_MS, dedupeDeviceInfoWrite, dedupeDeviceUsageWrite } from './analyticsWriteDedup.ts'
import { isAppLogDebugDevice } from './appLogDebugLease.ts'
import {
  buildStatsInsightsCFQueries,
  isAppLogDownloadStartAction,
  keepAppLogVolumeSample,
  mergeStatsInsightsDeviceCounts,
  resolveAppLogSampleRate,
  VERSION_USAGE_GET_COUNT_SQL,
  writeVersionUsageDataPoint,
} from './appLogSampling.ts'
import { CacheHelper } from './cache.ts'
import { canSkipDeviceInfoWrite, DEVICE_INFO_REFRESH_TTL_SECONDS, toComparableDevice } from './deviceComparison.ts'
import { cloudlog, cloudlogErr, serializeError } from './logging.ts'
import { getSnippetEdgeReplay } from './snippetEdgeAnswer.ts'
import { emptyStatsInsights, normalizeStatsInsightsResult } from './statsInsights.ts'
import { DEFAULT_LIMIT } from './types.ts'
import { getEnv } from './utils.ts'

/** Escape a value for safe interpolation into an Analytics Engine SQL string. */
export function escapeSqlString(value: string): string {
  return value.replace(/'/g, '\'\'').replace(/\\/g, '\\\\')
}

function pad2(value: number): string {
  return String(value).padStart(2, '0')
}

/** Local calendar day, matching prior dayjs().format('YYYY-MM-DD') behavior. */
function formatLocalYmd(date = new Date()): string {
  return `${date.getFullYear()}-${pad2(date.getMonth() + 1)}-${pad2(date.getDate())}`
}

/** Local date-time, matching prior dayjs(...).format('YYYY-MM-DD HH:mm:ss') for "now". */
function formatLocalDateTime(date = new Date()): string {
  return `${formatLocalYmd(date)} ${pad2(date.getHours())}:${pad2(date.getMinutes())}:${pad2(date.getSeconds())}`
}

const MAX_ANALYTICS_QUERY_LIMIT = 50_000
const INSTALL_SOURCE_COUNT_CACHE_TTL_SECONDS = 60 * 60 * 24 * 30

export function normalizeAnalyticsLimit(limit: unknown, fallback = DEFAULT_LIMIT): number {
  if (typeof limit !== 'number' || !Number.isFinite(limit))
    return fallback

  const integerLimit = Math.trunc(limit)
  if (integerLimit < 1)
    return fallback

  return Math.min(integerLimit, MAX_ANALYTICS_QUERY_LIMIT)
}

// type is require for the bindings no interface
// eslint-disable-next-line ts/consistent-type-definitions
type AiBinding = {
  run: (model: string, input: unknown) => Promise<unknown>
}

// eslint-disable-next-line ts/consistent-type-definitions
/** Snippet edge stats bindings (snippetEdgeReplay.ts) included: the EU worker consumes its queues. */
export type Bindings = SnippetEdgeStatsEnv & {
  SERVING_REGION_SIGNING_KEY?: string
  DEVICE_USAGE: AnalyticsEngineDataset
  BANDWIDTH_USAGE: AnalyticsEngineDataset
  VERSION_USAGE: AnalyticsEngineDataset
  APP_LOG: AnalyticsEngineDataset
  APP_LOG_EXTERNAL?: AnalyticsEngineDataset
  DEVICE_INFO: AnalyticsEngineDataset
  NOTIFICATION_REGISTRY?: AnalyticsEngineDataset
  NOTIFICATION_EVENTS?: AnalyticsEngineDataset
  NOTIFICATION_QUEUE?: Queue
  DB_STOREAPPS: D1Database
  CHANNEL_SELF_STORE?: KVNamespace
  PLUGIN_NOTIFICATION_QUEUE?: KVNamespace
  /** KV plugin state (pluginState.ts), written by triggers/plugin_state_sync. */
  PLUGIN_STATE?: KVNamespace
  PLUGIN_STATE_POINTERS?: R2Bucket
  LOCAL_READ_REPLICA_SUPABASE_DB_URL?: string
  HYPERDRIVE_CAPGO_DIRECT_EU?: Hyperdrive
  HYPERDRIVE_CAPGO_READ_EU: Hyperdrive
  ATTACHMENT_UPLOAD_HANDLER: DurableObjectNamespace
  ATTACHMENT_BUCKET: R2Bucket
  AI?: AiBinding
}

const TRACK_DEVICE_USAGE_CACHE_PATH = '/.track-device-usage-cache'
// Cache per device per day to ensure rolling windows still see active devices.
const TRACK_DEVICE_USAGE_CACHE_MAX_AGE_SECONDS = 2 * 24 * 60 * 60

function normalizeUsagePlatform(platform?: string | null) {
  return platform?.trim().toLowerCase() || 'unknown'
}

function getUsagePlatformValue(platform?: string | null) {
  const normalized = normalizeUsagePlatform(platform)
  if (normalized === 'ios')
    return 1
  if (normalized === 'electron')
    return 2
  if (normalized === 'android')
    return 0

  return -1
}

/**
 * Track device usage (MAU) in Cloudflare Analytics Engine
 *
 * This function sends MAU statistics to Cloudflare Analytics Engine with both app_id and org_id
 * for organization-level analytics and activity detection. The org_id allows for:
 * - Organization-level MAU queries and filtering
 * - Activity detection for organizations with recent MAU stats
 * - Better analytics segmentation by organization
 *
 * Uses caching to only write once per device per day to reduce Analytics Engine costs
 * while maintaining accurate rolling-window MAU counts.
 *
 * @param c - Hono context
 * @param device_id - Unique device identifier
 * @param app_id - Application identifier
 * @param org_id - Organization identifier (optional, defaults to empty string)
 * @param platform - Device platform ('ios' or 'android')
 */
export async function trackDeviceUsageCF(c: Context, device_id: string, app_id: string, org_id: string, platform: string, version_build?: string | null) {
  if (!c.env.DEVICE_USAGE)
    return

  const normalizedPlatform = normalizeUsagePlatform(platform)
  const normalizedVersionBuild = version_build || 'unknown'

  try {
    const usageCache = new CacheHelper(c)
    const usageCacheRequest = usageCache.buildRequest(TRACK_DEVICE_USAGE_CACHE_PATH, {
      app_id,
      device_id,
      day: formatLocalYmd(),
      platform: normalizedPlatform,
      version_build: normalizedVersionBuild,
    })

    await dedupeDeviceUsageWrite(usageCacheRequest.url, async (rememberWritten) => {
      // Always await matchJson (resolves Cache API); .available is sync-racy.
      const cachedUsage = await usageCache.matchJson<{ t: number }>(usageCacheRequest, { timeoutMs: ANALYTICS_CACHE_TIMEOUT_MS })
      if (cachedUsage) {
        // Device/version already tracked for this day, skip write
        rememberWritten()
        return
      }

      const platformValue = getUsagePlatformValue(normalizedPlatform)

      const wroteUsage = writeAnalyticsDataPointRetryOnce(c.env.DEVICE_USAGE, {
        blobs: [device_id, org_id, normalizedVersionBuild, normalizedPlatform],
        doubles: [platformValue],
        indexes: [app_id],
      }, { requestId: c.get?.('requestId'), source: 'DEVICE_USAGE' })
      if (!wroteUsage)
        return

      rememberWritten()

      // Cache the write for this native version during the current day (put timed out).
      await usageCache.putJson(usageCacheRequest, { t: Date.now() }, TRACK_DEVICE_USAGE_CACHE_MAX_AGE_SECONDS, { timeoutMs: ANALYTICS_CACHE_TIMEOUT_MS })
    })
  }
  catch {
    const platformValue = getUsagePlatformValue(normalizedPlatform)
    // On error, still try to write to Analytics Engine without caching
    writeAnalyticsDataPoint(c.env.DEVICE_USAGE, {
      blobs: [device_id, org_id, normalizedVersionBuild, normalizedPlatform],
      doubles: [platformValue],
      indexes: [app_id],
    }, { requestId: c.get?.('requestId'), source: 'DEVICE_USAGE_fallback' })
  }
}

export function trackBandwidthUsageCF(c: Context, device_id: string, app_id: string, file_size: number) {
  if (!c.env.BANDWIDTH_USAGE)
    return Promise.resolve()

  writeAnalyticsDataPoint(c.env.BANDWIDTH_USAGE, {
    blobs: [device_id],
    doubles: [file_size],
    indexes: [app_id],
  }, { requestId: c.get?.('requestId'), source: 'BANDWIDTH_USAGE' })

  return Promise.resolve()
}

export function trackVersionUsageCF(c: Context, version_name: string, app_id: string, action: string, channel?: VersionUsageChannel | string | null) {
  return writeVersionUsageDataPoint(c.env.VERSION_USAGE, version_name, app_id, action, channel)
}

const MAX_STATS_DURATION_MS = 7_200_000

function parseStatsDurationMs(metadata?: StatsMetadata | Record<string, unknown> | null): number | null {
  if (!metadata)
    return null
  for (const key of ['duration_ms', 'duration'] as const) {
    const raw = metadata[key]
    if (typeof raw === 'number') {
      if (Number.isFinite(raw) && raw >= 0 && raw <= MAX_STATS_DURATION_MS)
        return raw
      continue
    }
    if (typeof raw !== 'string' || raw.length === 0 || raw.length > 15)
      continue
    if (!/^\d+(?:\.\d+)?$/.test(raw))
      continue
    const value = Number(raw)
    if (!Number.isFinite(value) || value < 0 || value > MAX_STATS_DURATION_MS)
      continue
    return value
  }
  return null
}

function serializeStatsMetadata(metadata?: StatsMetadata): string {
  return metadata && Object.keys(metadata).length > 0 ? JSON.stringify(metadata) : ''
}

function parseStatsMetadata(metadata: unknown): StatsMetadata | null {
  if (typeof metadata !== 'string' || metadata === '')
    return null

  try {
    const parsed = JSON.parse(metadata)
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed))
      return null
    return parsed as StatsMetadata
  }
  catch {
    return null
  }
}

export interface AppLogDimensions {
  platform?: string | null
  country_code?: string | null
  plugin_version?: string | null
  channel?: VersionUsageChannel | null
  uncounted_failure?: boolean
  force_unsampled?: boolean
}

function normalizeAppLogDimension(value: string | null | undefined, maxLength: number) {
  if (!value)
    return ''
  const normalized = value.trim()
  if (!normalized)
    return ''
  return normalized.slice(0, maxLength)
}

function appLogDimensionBlobs(dimensions?: AppLogDimensions) {
  // blob5=platform, blob6=country_code, blob7=plugin_version (denormalized for public /data breakdowns)
  // blob8=channel name, blob9=channel id: only set on failure logs, so the live
  // release view can break failures down per channel.
  // blob10='1': failure log not counted as a version_usage fail (legacy download_fail).
  const channelId = dimensions?.channel?.id
  return [
    normalizeAppLogDimension(dimensions?.platform, 16),
    normalizeAppLogDimension(dimensions?.country_code, 2).toUpperCase(),
    normalizeAppLogDimension(dimensions?.plugin_version, 32),
    normalizeAppLogDimension(dimensions?.channel?.name, 128),
    channelId ? String(channelId) : '',
    ...(dimensions?.uncounted_failure ? ['1'] : []),
  ]
}

export {
  APP_LOG_ACTION_SAMPLE_RATES,
  APP_LOG_DROPPED_ACTIONS,
  APP_LOG_HIGH_VOLUME_SAMPLE_RATE,
  APP_LOG_TELEMETRY_SAMPLE_RATE,
  APP_LOG_ULTRA_VOLUME_SAMPLE_RATE,
  APP_LOG_VOLUME_SAMPLE_RATE,
  APP_LOG_VOLUME_SAMPLED_ACTIONS,
  appLogDeviceKept,
  appLogVolumeSampleRate,
  DOWNLOAD_PROGRESS_SAMPLE_RATE,
  isIntermediateDownloadProgress,
  VERSION_USAGE_GET_COUNT_SQL,
  VERSION_USAGE_GET_SAMPLE_RATE,
} from './appLogSampling.ts'

function isAppLogSuppressed(action: string, appId: string, deviceId: string, versionName: string, attemptId?: string): boolean {
  if (!keepAppLogVolumeSample(action, deviceId))
    return true
  if (action === 'download_manifest_file_fail')
    return !allowManifestFileFailLog(appId, deviceId, versionName)
  if (action === 'get')
    return !allowAppLogGet(appId, deviceId, versionName)
  if (isAppLogDownloadStartAction(action))
    return !allowAppLogDownloadStart(appId, deviceId, versionName, attemptId)
  return false
}

export async function trackLogsCF(
  c: Context,
  app_id: string,
  device_id: string,
  action: string,
  version_name: string,
  metadata?: StatsMetadata,
  dimensions?: AppLogDimensions,
) {
  if (!c.env.APP_LOG)
    return

  let bypassedForDebug = Boolean(dimensions?.force_unsampled)
  if (isAppLogSuppressed(action, app_id, device_id, version_name, metadata?.attempt_id)) {
    if (!bypassedForDebug && !(await isAppLogDebugDevice(c, app_id, device_id)))
      return
    bypassedForDebug = true
  }

  const durationMs = parseStatsDurationMs(metadata)
  // Only drop double2 scaling for rows that were bypassed by a debug lease:
  // in-cohort devices keep their Horvitz-Thompson weight so APP_LOG_DEVICE_WEIGHT_SQL
  // (min(double2) per device) does not undercount the cohort across the query window.
  const sampleRate = bypassedForDebug ? 0 : resolveAppLogSampleRate(action)
  let doubles: number[] | null = null
  if (sampleRate > 0)
    doubles = [durationMs ?? 0, sampleRate]
  else if (durationMs !== null)
    doubles = [durationMs]
  writeAnalyticsDataPoint(c.env.APP_LOG, {
    blobs: [device_id, action, version_name, serializeStatsMetadata(metadata), ...appLogDimensionBlobs(dimensions)],
    ...(doubles ? { doubles } : {}),
    indexes: [app_id],
  }, { requestId: c.get?.('requestId'), source: 'APP_LOG' })
}

// app_log_external feeds the global on-prem /updates ('get') and /stats ('stats')
// totals and per-app OSS usage. Single-event worker misses are sampled 1-in-10
// via double2; cached edge hits and coalesced /stats batches write exact counts
// via double2 = count.
export const APP_LOG_EXTERNAL_SAMPLE_RATE = 10
const APP_LOG_EXTERNAL_SAMPLE_THRESHOLD = Math.floor(0x100000000 / APP_LOG_EXTERNAL_SAMPLE_RATE)
export type ExternalStatsLogAction = Database['public']['Enums']['stats_action'] | 'stats'

export function trackLogsCFExternal(c: Context, app_id: string, device_id: string, action: ExternalStatsLogAction, version_name: string, metadata?: StatsMetadata, dimensions?: AppLogDimensions) {
  if (!c.env.APP_LOG_EXTERNAL)
    return Promise.resolve()
  // Compare against a 32-bit threshold instead of modulo so sampling avoids
  // biased-random modulo patterns while keeping an exact ~1-in-N rate.
  if (crypto.getRandomValues(new Uint32Array(1))[0]! >= APP_LOG_EXTERNAL_SAMPLE_THRESHOLD)
    return Promise.resolve()

  const durationMs = parseStatsDurationMs(metadata)
  writeAnalyticsDataPoint(c.env.APP_LOG_EXTERNAL, {
    blobs: [device_id, action, version_name, serializeStatsMetadata(metadata), ...appLogDimensionBlobs(dimensions)],
    doubles: [durationMs ?? 0, APP_LOG_EXTERNAL_SAMPLE_RATE],
    indexes: [app_id],
  }, { requestId: c.get?.('requestId'), source: 'APP_LOG_EXTERNAL' })

  return Promise.resolve()
}

/**
 * Writes one weighted Analytics Engine data point for a coalesced batch of
 * on-prem events using the same `doubles: [0, count]` schema as Logpush
 * edge-hit aggregation (`snippetEdgeReplay.ts`), keeping per-batch writes well
 * below Cloudflare's 250 data points per invocation limit.
 */
export function trackLogsCFExternalBatch(
  c: Context,
  app_id: string,
  device_id: string,
  action: ExternalStatsLogAction,
  count: number,
  version_name: string,
  dimensions?: AppLogDimensions,
) {
  if (!c.env.APP_LOG_EXTERNAL || count <= 0)
    return Promise.resolve()

  writeAnalyticsDataPoint(c.env.APP_LOG_EXTERNAL, {
    blobs: [device_id, action, version_name, '', ...appLogDimensionBlobs(dimensions)],
    doubles: [0, count],
    indexes: [app_id],
  }, { requestId: c.get?.('requestId'), source: 'APP_LOG_EXTERNAL' })

  return Promise.resolve()
}

function getReplicaWriteStoreAppSession(c: Context) {
  return c.env.DB_STOREAPPS
}

function getReplicaReadStoreAppSession(c: Context) {
  return c.env.DB_STOREAPPS.withSession('first-unconstrained')
}

const TRACK_DEVICE_CACHE_PATH = '/.track-device-cache'
// Cache entries expire with the refresh TTL; canSkipDeviceInfoWrite also checks
// cached_at so an entry kept past its max-age by the colo still forces a write.
const TRACK_DEVICE_CACHE_MAX_AGE_SECONDS = DEVICE_INFO_REFRESH_TTL_SECONDS

export async function trackDevicesCF(c: Context, device: DeviceWithoutCreatedAt) {
  // Runs under waitUntil — Cache I/O here stretches Workers Wall Time charts.
  const start = performance.now()
  let outcome: 'cache_hit' | 'wrote' | 'error' = 'wrote'

  // Analytics Engine DEVICE_INFO is required for tracking devices
  if (!c.env.DEVICE_INFO) {
    cloudlog({ requestId: c.get('requestId'), message: 'DEVICE_INFO not available, skipping trackDevicesCF' })
    return
  }

  try {
    const trackDeviceCache = new CacheHelper(c)
    const trackDeviceCacheRequest = trackDeviceCache.buildRequest(TRACK_DEVICE_CACHE_PATH, {
      app_id: device.app_id,
      device_id: device.device_id,
    })

    outcome = await dedupeDeviceInfoWrite(trackDeviceCacheRequest.url, device, async () => {
      // Do not gate on helper.available — it is sync-racy before ensureCache resolves.
      const cachedDevice = await trackDeviceCache.matchJson<DeviceInfoWriteCachePayload>(trackDeviceCacheRequest, { timeoutMs: ANALYTICS_CACHE_TIMEOUT_MS })
      const replayEventTime = getSnippetEdgeReplay(c)?.eventTime
      if (canSkipDeviceInfoWrite(cachedDevice, device, Date.now(), DEVICE_INFO_REFRESH_TTL_SECONDS, replayEventTime)) {
        cloudlog({
          requestId: c.get('requestId'),
          message: 'Cache hit – device unchanged, skipping write',
          context: {
            device_id: device.device_id,
            app_id: device.app_id,
          },
        })
        return 'cache_hit'
      }

      const comparableDevice = toComparableDevice(device)

      // Write to Analytics Engine - this is the primary store now (sync; needs no waitUntil)
      cloudlog({ requestId: c.get('requestId'), message: 'Writing to Analytics Engine DEVICE_INFO' })
      // Platform: 0 = android, 1 = ios, 2 = electron
      const platformLower = comparableDevice.platform?.toLowerCase()
      const platformValue = platformLower === 'ios' ? 1 : platformLower === 'electron' ? 2 : platformLower === 'android' ? 0 : -1
      const wroteDevice = writeAnalyticsDataPoint(c.env.DEVICE_INFO, {
        blobs: [
          device.device_id,
          comparableDevice.version_name ?? '',
          comparableDevice.plugin_version ?? '',
          comparableDevice.os_version ?? '',
          comparableDevice.custom_id ?? '',
          comparableDevice.version_build ?? '',
          comparableDevice.default_channel ?? '',
          comparableDevice.key_id ?? '',
          comparableDevice.install_source ?? '',
          comparableDevice.country_code ?? '',
        ],
        doubles: [
          platformValue,
          comparableDevice.is_prod == null ? -1 : comparableDevice.is_prod ? 1 : 0,
          comparableDevice.is_emulator == null ? -1 : comparableDevice.is_emulator ? 1 : 0,
        ],
        indexes: [device.app_id],
      }, { requestId: c.get?.('requestId'), source: 'DEVICE_INFO' })
      if (!wroteDevice)
        return 'error'

      const writtenAtMs = Date.now()
      const cachePayload: DeviceInfoWriteCachePayload = {
        ...comparableDevice,
        app_id: device.app_id,
        device_id: device.device_id,
        cached_at: new Date(writtenAtMs).toISOString(),
        event_time_ms: typeof replayEventTime === 'number' && Number.isFinite(replayEventTime) ? replayEventTime : writtenAtMs,
      }
      await trackDeviceCache.putJson(trackDeviceCacheRequest, cachePayload, TRACK_DEVICE_CACHE_MAX_AGE_SECONDS, { timeoutMs: ANALYTICS_CACHE_TIMEOUT_MS })
      return 'wrote'
    })
  }
  catch (e) {
    outcome = 'error'
    cloudlogErr({ requestId: c.get('requestId'), message: 'Error tracking device', error: serializeError(e), device })
  }
  finally {
    const ms = Math.round(performance.now() - start)
    if (ms >= 20) {
      cloudlog({
        requestId: c.get('requestId'),
        message: 'trackDevicesCF_timing',
        ms,
        outcome,
        app_id: device.app_id,
      })
    }
  }
}

export function formatDateCF(date: string | Date | undefined | null) {
  // Preserve prior dayjs edge-case behavior:
  // - undefined formats as "now" in local time (dayjs(undefined))
  // - null / '' / unparseable values format as the literal "Invalid Date"
  if (date === undefined)
    return formatLocalDateTime()
  if (date === null || date === '')
    return 'Invalid Date'

  const normalizedDate = date instanceof Date ? date : new Date(date)
  if (Number.isNaN(normalizedDate.getTime()))
    return 'Invalid Date'

  const year = normalizedDate.getUTCFullYear()
  const month = pad2(normalizedDate.getUTCMonth() + 1)
  const day = pad2(normalizedDate.getUTCDate())
  const hours = pad2(normalizedDate.getUTCHours())
  const minutes = pad2(normalizedDate.getUTCMinutes())
  const seconds = pad2(normalizedDate.getUTCSeconds())

  return `${year}-${month}-${day} ${hours}:${minutes}:${seconds}`
}

interface AnalyticsApiResponse {
  data: { [key: string]: string }[]
  meta: { name: string, type: string }[]
  rows: number
  rows_before_limit_at_least: number
}

function convertDataToJsTypes<T>(apiResponse: AnalyticsApiResponse) {
  const { meta, data } = apiResponse

  // cloudlog(c.get('requestId'), 'meta', meta)
  const toNumber = Number
  const converters: Record<string, (value: string) => unknown> = {
    String,
    // Analytics Engine returns aggregate sums as Float64 string values.
    // Without conversion, callers that do `sum + row.install` string-concatenate.
    Float64: toNumber,
    Float32: toNumber,
    Int64: toNumber,
    Int32: toNumber,
    UInt64: toNumber,
    UInt32: toNumber,
    DateTime: (value: string) => new Date(value),
  }

  return data.map((row) => {
    const convertedRow = {} as any
    meta.forEach((column) => {
      const { name, type } = column
      convertedRow[name] = converters[type] ? converters[type](row[name]) : row[name]
    })
    return convertedRow as T
  })
}

export async function runQueryToCFA<T>(c: Context, query: string) {
  const CF_ANALYTICS_TOKEN = getEnv(c, 'CF_ANALYTICS_TOKEN')
  const CF_ACCOUNT_ID = getEnv(c, 'CF_ACCOUNT_ANALYTICS_ID')

  const headers = {
    'Authorization': `Bearer ${CF_ANALYTICS_TOKEN}`,
    'Content-Type': 'text/plain; charset=utf-8',
    'Accept-Encoding': 'gzip, zlib, deflate, zstd, br',
    'User-Agent': 'Capgo/1.0',
  }
  const requestId = c.get('requestId')
  cloudlog({
    requestId,
    message: 'runQueryToCFA payload',
    queryLength: query.length,
    headerNames: Object.keys(headers),
  })

  try {
    const response = await fetch(`https://api.cloudflare.com/client/v4/accounts/${CF_ACCOUNT_ID}/analytics_engine/sql`, {
      method: 'POST',
      headers,
      body: query,
    })

    if (!response.ok) {
      const errorText = await response.text()
      let errorForLog: unknown = errorText
      try {
        errorForLog = JSON.parse(errorText)
      }
      catch {
        // Keep the raw text body when Cloudflare returns HTML or plain text.
      }
      const errorPreview = (errorText || response.statusText).replace(/\s+/g, ' ').trim().slice(0, 500)
      cloudlogErr({ requestId: c.get('requestId'), message: 'runQueryToCFA HTTPError', status: response.status, error: errorForLog })
      throw new Error(`runQueryToCFA HTTP ${response.status}: ${errorPreview}`)
    }

    const res = await response.json() as AnalyticsApiResponse & { data: T[] }
    return convertDataToJsTypes<T>(res)
  }
  catch (e) {
    cloudlogErr({ requestId: c.get('requestId'), message: 'runQueryToCFA error', error: serializeError(e) })
    if (e instanceof Error && e.message.startsWith('runQueryToCFA HTTP '))
      throw e
    const errorMessage = e instanceof Error ? e.message : String(e)
    throw new Error(`runQueryToCFA encountered an error: ${errorMessage}`, { cause: e })
  }
}
export interface DeviceUsageCF {
  date: string
  mau: number
  app_id: string
  org_id?: string
}

export interface DeviceUsageAllCF {
  date: string
  device_id: string
  app_id: string
  org_id: string
}

export async function readDeviceUsageCF(c: Context, app_id: string, period_start: string, period_end: string, options: { throwOnError?: boolean } = {}) {
  if (!c.env.DEVICE_USAGE)
    return [] as DeviceUsageCF[]
  const query = `SELECT
    formatDateTime(toStartOfInterval(min(timestamp), INTERVAL '1' DAY), '%Y-%m-%d') AS date,
    blob1 AS device_id,
    index1 AS app_id,
    blob2 AS org_id
  FROM device_usage
  WHERE
    app_id = '${escapeSqlString(toAnalyticsEngineIndex(app_id))}'
    AND timestamp >= toDateTime('${formatDateCF(period_start)}')
    AND timestamp < toDateTime('${formatDateCF(period_end)}')
  GROUP BY device_id, app_id, org_id
  ORDER BY date`

  cloudlog({ requestId: c.get('requestId'), message: 'readDeviceUsageCF query', query })
  try {
    const res = await runQueryToCFA<DeviceUsageAllCF>(c, query)
    // Rows carry the Analytics Engine index of app_id; report the real app id.
    const groupedByDay = res.reduce((acc, curr) => {
      const { date, org_id } = curr
      if (!acc[date]) {
        acc[date] = {
          date,
          mau: 0,
          app_id,
          org_id,
        }
      }
      acc[date].mau++
      return acc
    }, {} as Record<string, DeviceUsageCF>)
    return Object.values(groupedByDay).sort((a, b) => a.date > b.date ? 1 : -1)
  }
  catch (e) {
    cloudlogErr({ requestId: c.get('requestId'), message: 'Error reading device usage', error: serializeError(e), query })
    if (options.throwOnError)
      throw e
  }
  return [] as DeviceUsageCF[]
}

interface BandwidthUsageCF {
  date: string
  bandwidth: number
  app_id: string
}

export async function rawAnalyticsQuery(c: Context, query: string) {
  if (!c.env.BANDWIDTH_USAGE)
    return []

  cloudlog({ requestId: c.get('requestId'), message: 'rawAnalyticsQuery query', query })
  try {
    return await runQueryToCFA<any>(c, query)
  }
  catch (e) {
    cloudlogErr({ requestId: c.get('requestId'), message: 'Error reading rawAnalyticsQuery', error: serializeError(e) })
  }
  return []
}

/**
 * Event time of a bandwidth point: double2 (unix seconds) on points written
 * between 2026-11-30 and the move to zone analytics, which stamped it; else
 * the write time (double2 = 0).
 */
// Both IF() branches must share a type in Analytics Engine (Double vs Integer is rejected): checked against the production SQL API.
export const BANDWIDTH_EVENT_TIME_SQL = 'toDateTime(if(double2 > 0, toUInt32(double2), toUInt32(toUnixTimestamp(timestamp))))'

export function buildReadBandwidthUsageQuery(app_id: string, period_start: string, period_end: string) {
  return `SELECT
  formatDateTime(toStartOfInterval(${BANDWIDTH_EVENT_TIME_SQL}, INTERVAL '1' DAY), '%Y-%m-%d') AS date,
  sum(double1 * _sample_interval) AS bandwidth,
  index1 AS app_id
FROM bandwidth_usage
WHERE
  ${BANDWIDTH_EVENT_TIME_SQL} >= toDateTime('${formatDateCF(period_start)}')
  AND ${BANDWIDTH_EVENT_TIME_SQL} < toDateTime('${formatDateCF(period_end)}')
  AND app_id = '${escapeSqlString(toAnalyticsEngineIndex(app_id))}'
GROUP BY date, app_id
ORDER BY date, app_id`
}

export async function readBandwidthUsageCF(c: Context, app_id: string, period_start: string, period_end: string, options: { throwOnError?: boolean } = {}) {
  if (!c.env.BANDWIDTH_USAGE)
    return [] as BandwidthUsageCF[]
  const query = buildReadBandwidthUsageQuery(app_id, period_start, period_end)

  cloudlog({ requestId: c.get('requestId'), message: 'readBandwidthUsageCF query', query })
  try {
    return restoreAnalyticsEngineAppId(await runQueryToCFA<BandwidthUsageCF>(c, query), app_id)
  }
  catch (e) {
    cloudlogErr({ requestId: c.get('requestId'), message: 'Error reading bandwidth usage', error: serializeError(e), query })
    if (options.throwOnError)
      throw e
  }
  return [] as BandwidthUsageCF[]
}

interface StoreApp {
  created_at: string // Assuming ISO string format for datetime
  app_id: string
  url: string
  title: string
  summary: string
  icon: string
  free: boolean
  category: string
  capacitor: boolean
  developer_email: string
  installs: number
  developer: string
  score: number
  to_get_framework: boolean
  onprem: boolean
  updates: number
  to_get_info: boolean
  to_get_similar: boolean
  updated_at: string // Assuming ISO string format for datetime
  cordova: boolean
  react_native: boolean
  capgo: boolean
  kotlin: boolean
  flutter: boolean
  native_script: boolean
  lang?: string // Optional as it's not NOT NULL
  developer_id?: string // Optional as it's not NOT NULL
}

export interface VersionUsageChannelFilterOptions {
  /**
   * Also match `get` rows written without any channel. /updates only started
   * recording the serving channel on `get` rows recently, so dashboards that
   * chart `get` keep older history visible while those rows age out of the
   * retention window. Never set this for install/fail based decisions.
   */
  includeUnattributedGets?: boolean
}

/**
 * version_usage channel filter. blob4 holds the channel name and blob5 the channel
 * id; blob5 only exists on newer rows. With both id and name, rows are matched by
 * id and legacy rows without an id fall back to the name.
 */
export function buildVersionUsageChannelFilterCF(channel?: VersionUsageChannel | string | null, options: VersionUsageChannelFilterOptions = {}): string {
  if (!channel)
    return ''
  const channelId = typeof channel === 'object' && channel.id ? String(channel.id) : ''
  const channelName = typeof channel === 'string' ? channel : (channel.name ?? '')
  const safeChannelId = channelId ? escapeSqlString(channelId) : ''
  const safeChannelName = channelName ? escapeSqlString(channelName) : ''
  let match = ''
  if (safeChannelId && safeChannelName)
    match = `(blob5 = '${safeChannelId}' OR (blob5 = '' AND blob4 = '${safeChannelName}'))`
  else if (safeChannelId)
    match = `blob5 = '${safeChannelId}'`
  else if (safeChannelName)
    match = `blob4 = '${safeChannelName}'`
  if (!match)
    return ''
  if (options.includeUnattributedGets)
    return `AND (${match} OR (blob3 = 'get' AND blob4 = '' AND blob5 = ''))`
  return `AND ${match}`
}

export async function readStatsVersionCF(c: Context, app_id: string, period_start: string, period_end: string, channel?: VersionUsageChannel | string, options: VersionUsageChannelFilterOptions = {}): Promise<VersionUsage[]> {
  if (!c.env.VERSION_USAGE)
    return []
  // Note: blob2 contains version_name for new data and version_id (numeric) for old data.
  const channelFilter = buildVersionUsageChannelFilterCF(channel, options)
  const query = `SELECT
  blob1 as app_id,
  blob2 as version_name,
  formatDateTime(toStartOfInterval(timestamp, INTERVAL '1' DAY), '%Y-%m-%d') AS date,
  ${VERSION_USAGE_GET_COUNT_SQL} AS get,
  sum(if(blob3 = 'fail', _sample_interval, 0)) AS fail,
  sum(if(blob3 = 'install', _sample_interval, 0)) AS install,
  sum(if(blob3 = 'uninstall', _sample_interval, 0)) AS uninstall
FROM version_usage
WHERE
  index1 = '${escapeSqlString(toAnalyticsEngineIndex(app_id))}'
  AND timestamp >= toDateTime('${formatDateCF(period_start)}')
  AND timestamp < toDateTime('${formatDateCF(period_end)}')
  ${channelFilter}
GROUP BY date, app_id, version_name
ORDER BY date`

  cloudlog({ requestId: c.get('requestId'), message: 'readStatsVersionCF query', query })
  try {
    return await runQueryToCFA<VersionUsage>(c, query)
  }
  catch (e) {
    cloudlogErr({ requestId: c.get('requestId'), message: 'Error reading version usage', error: serializeError(e), query })
  }
  return []
}

export async function readNativeVersionUsageCF(c: Context, app_id: string, period_start: string, period_end: string): Promise<NativeVersionUsage[]> {
  if (!c.env.DEVICE_USAGE)
    return []

  const query = `SELECT
  formatDateTime(toStartOfInterval(timestamp, INTERVAL '1' DAY), '%Y-%m-%d') AS date,
  if(blob4 != '', blob4, if(double1 = 1, 'ios', if(double1 = 2, 'electron', if(double1 = 0, 'android', 'unknown')))) AS platform,
  if(blob3 = '', 'unknown', blob3) AS version_build,
  COUNT(DISTINCT blob1) AS devices
FROM device_usage
WHERE
  index1 = '${escapeSqlString(toAnalyticsEngineIndex(app_id))}'
  AND timestamp >= toDateTime('${formatDateCF(period_start)}')
  AND timestamp < toDateTime('${formatDateCF(period_end)}')
GROUP BY date, platform, version_build
ORDER BY date, platform, version_build`

  cloudlog({ requestId: c.get('requestId'), message: 'readNativeVersionUsageCF query', query })
  try {
    return await runQueryToCFA<NativeVersionUsage>(c, query)
  }
  catch (e) {
    cloudlogErr({ requestId: c.get('requestId'), message: 'Error reading native version usage', error: serializeError(e), query })
  }
  return []
}

function buildDeviceIdListCF(deviceIds: string[]) {
  return deviceIds.map(id => `'${escapeSqlString(id)}'`).join(', ')
}

// device_info double1: 0 = android, 1 = ios, 2 = electron
const DEVICE_INFO_PLATFORM_VALUES: Record<ChannelDevicePlatform, number> = { android: 0, ios: 1, electron: 2 }

/**
 * Channel scope for device_info rows by effective channel: the device-reported
 * default_channel (or no reported channel on platforms where this channel is the
 * public default), minus devices forced to another channel, plus devices forced
 * into this channel through channel_devices. Override ids are lowercased by
 * partitionChannelDeviceOverrides, so device ids are compared lowercased too.
 */
export function buildDeviceChannelScopeCF(channelName: string, overrides?: ChannelDeviceOverrideIds): string {
  const reportedMatch = `default_channel = '${escapeSqlString(channelName)}'`
  const defaultPlatforms = (overrides?.defaultForPlatforms ?? []).map(platform => DEVICE_INFO_PLATFORM_VALUES[platform])
  // platform is a Double column: Analytics Engine rejects an IN list of Integer literals.
  const defaultChannelMatch = defaultPlatforms.length
    ? `(${reportedMatch} OR (default_channel = '' AND platform IN (${defaultPlatforms.map(value => value.toFixed(1)).join(', ')})))`
    : reportedMatch
  const elsewhere = overrides?.elsewhere ?? []
  const into = overrides?.into ?? []
  const byDefaultChannel = elsewhere.length
    ? `(${defaultChannelMatch} AND lower(device_id) NOT IN (${buildDeviceIdListCF(elsewhere)}))`
    : defaultChannelMatch
  if (!into.length)
    return byDefaultChannel
  return `(${byDefaultChannel} OR lower(device_id) IN (${buildDeviceIdListCF(into)}))`
}

export function buildDeviceVersionCountsCFQuery(app_id: string, channelName?: string, overrides?: ChannelDeviceOverrideIds) {
  const channelFilter = channelName ? `AND ${buildDeviceChannelScopeCF(channelName, overrides)}` : ''

  return `SELECT
  version_name,
  count() AS device_count
FROM (
  SELECT
    argMax(blob2, timestamp) AS version_name,
    argMax(blob7, timestamp) AS default_channel,
    argMax(double1, timestamp) AS platform,
    blob1 AS device_id
  FROM device_info
  WHERE index1 = '${escapeSqlString(toAnalyticsEngineIndex(app_id))}'
  GROUP BY blob1
)
WHERE version_name != '' ${channelFilter}
GROUP BY version_name`
}

export async function readDeviceVersionCountsCF(c: Context, app_id: string, channelName?: string, overrides?: ChannelDeviceOverrideIds): Promise<Record<string, number>> {
  if (!c.env.DEVICE_INFO)
    return {}

  const query = buildDeviceVersionCountsCFQuery(app_id, channelName, overrides)

  cloudlog({ requestId: c.get('requestId'), message: 'readDeviceVersionCountsCF query', query })
  try {
    const result = await runQueryToCFA<{ version_name: string, device_count: number }>(c, query)
    return result.reduce<Record<string, number>>((acc, row) => {
      acc[row.version_name] = row.device_count
      return acc
    }, {})
  }
  catch (e) {
    cloudlogErr({ requestId: c.get('requestId'), message: 'Error reading device version counts from Analytics Engine', error: serializeError(e), query })
  }
  return {}
}

export function buildDeviceIdsByInstallSourcesQuery(app_id: string, installSources: string[]) {
  return `SELECT blob1 AS device_id
FROM (
  SELECT
    blob1,
    argMax(blob9, timestamp) AS install_source
  FROM device_info
  WHERE index1 = '${escapeSqlString(toAnalyticsEngineIndex(app_id))}' AND blob9 != ''
  GROUP BY blob1
)
WHERE ${buildAnalyticsEngineSqlIn('install_source', installSources)}`
}

async function readDeviceIdsByInstallSourcesCF(c: Context, app_id: string, installSources: string[]): Promise<string[]> {
  const query = buildDeviceIdsByInstallSourcesQuery(app_id, installSources)
  cloudlog({ requestId: c.get('requestId'), message: 'readDeviceIdsByInstallSourcesCF query', query })
  const res = await runQueryToCFA<{ device_id: string }>(c, query)
  return res.map(row => row.device_id)
}

export async function countInstallSourcesCF(c: Context, app_id: string): Promise<Record<string, number>> {
  const cache = new CacheHelper(c)
  const cacheKey = cache.buildRequest('/internal/install-source-counts', { app_id })
  const cached = await cache.matchJson<Record<string, number>>(cacheKey)
  if (cached)
    return cached

  const query = `SELECT
  install_source,
  COUNT() AS total
FROM (
  SELECT
    blob1 AS device_id,
    argMax(blob9, timestamp) AS install_source
  FROM device_info
  WHERE index1 = '${escapeSqlString(toAnalyticsEngineIndex(app_id))}'
  GROUP BY blob1
)
WHERE install_source != ''
GROUP BY install_source`

  cloudlog({ requestId: c.get('requestId'), message: 'countInstallSourcesCF query', query })
  const res = await runQueryToCFA<{ install_source: string, total: number }>(c, query)
  const counts = res.reduce<Record<string, number>>((acc, row) => {
    acc[row.install_source] = row.total
    return acc
  }, {})
  await cache.putJson(cacheKey, counts, INSTALL_SOURCE_COUNT_CACHE_TTL_SECONDS)
  return counts
}

export async function countDevicesCF(
  c: Context,
  app_id: string,
  customIdMode: boolean,
  deviceIds: string[] = [],
  versionName?: string,
  search?: string,
) {
  // Use Analytics Engine DEVICE_INFO for counting devices
  const conditions = [`index1 = '${escapeSqlString(toAnalyticsEngineIndex(app_id))}'`]

  if (customIdMode)
    conditions.push(`blob5 != ''`)

  if (deviceIds.length)
    conditions.push(buildAnalyticsEngineSqlIn('blob1', deviceIds))

  if (versionName)
    conditions.push(buildAnalyticsEngineSqlEquals('blob2', versionName))

  const needsExactSearchFilter = needsAnalyticsEngineSearchPostFilter(search)
  const searchOuterCondition = buildReadDevicesCFSearchCondition(search, deviceIds)
  const candidatePageSize = MAX_EXACT_DEVICES_CANDIDATE_PAGE_SIZE
  const buildCountQuery = (cursorDeviceId?: string) => {
    if (!search) {
      return `SELECT COUNT(DISTINCT blob1) AS total\nFROM device_info\nWHERE ${conditions.join(' AND ')}`
    }
    const outerConditions = [searchOuterCondition]
    if (cursorDeviceId)
      outerConditions.push(buildAnalyticsEngineSqlGt('device_id', cursorDeviceId))
    const selectClause = needsExactSearchFilter ? 'SELECT device_id, version_name, custom_id' : 'SELECT COUNT() AS total'
    const tailClause = needsExactSearchFilter ? `\nORDER BY device_id ASC\nLIMIT ${candidatePageSize}` : ''
    return `${selectClause}
FROM (
  SELECT
    argMax(blob1, timestamp) AS device_id,
    argMax(blob2, timestamp) AS version_name,
    argMax(blob5, timestamp) AS custom_id
  FROM device_info
  WHERE ${conditions.join(' AND ')}
  GROUP BY blob1
)
WHERE ${outerConditions.join(' AND ')}${tailClause}`
  }

  let lastQuery = buildCountQuery()
  cloudlog({ requestId: c.get('requestId'), message: 'countDevicesCF query', query: lastQuery })
  try {
    if (needsExactSearchFilter) {
      return await countExactAnalyticsEngineSearchMatches<{ device_id: string, version_name: string, custom_id: string }>({
        search: search!,
        getFields: row => (deviceIds.length ? [row.custom_id] : [row.device_id, row.custom_id, row.version_name]),
        candidatePageSize,
        getCursor: row => row.device_id,
        fetchPage: async (cursorDeviceId) => {
          lastQuery = buildCountQuery(cursorDeviceId)
          return await runQueryToCFA<{ device_id: string, version_name: string, custom_id: string }>(c, lastQuery)
        },
      })
    }
    const res = await runQueryToCFA<{ total: number }>(c, lastQuery)
    return res[0]?.total ?? 0
  }
  catch (e) {
    cloudlogErr({ requestId: c.get('requestId'), message: 'Error reading device count from Analytics Engine', error: serializeError(e), query: lastQuery })
    if (needsExactSearchFilter)
      throw e
  }
  return 0
}

interface DeviceInfoCF {
  device_id: string
  version_name: string
  plugin_version: string
  os_version: string
  custom_id: string
  version_build: string
  default_channel: string
  key_id: string
  install_source: string
  country_code?: string
  platform: number // 0 = android, 1 = ios
  is_prod: number // 0 or 1
  is_emulator: number // 0 or 1
  updated_at: string
}

interface DevicesOrderCF {
  ascending: boolean
}

function getReadDevicesCFOrder(params: ReadDevicesParams): DevicesOrderCF | null {
  const activeOrder = params.order?.find(
    col => col.key === 'updated_at' && typeof col.sortable === 'string',
  )

  return activeOrder ? { ascending: activeOrder.sortable === 'asc' } : null
}

function buildReadDevicesCFCursorCondition(cursor: string | undefined, devicesOrder: DevicesOrderCF | null) {
  if (!cursor)
    return ''

  const [cursorTime, cursorDeviceId] = cursor.split('|')
  if (!(cursorTime && cursorDeviceId))
    return ''

  const deviceCondition = buildAnalyticsEngineSqlGt('device_id', cursorDeviceId)
  if (!devicesOrder)
    return deviceCondition

  const safeCursorTime = normalizeAnalyticsEngineCursorTime(cursorTime)
  if (!safeCursorTime)
    return ''
  const comparison = devicesOrder.ascending ? '>' : '<'

  return `(updated_at ${comparison} toDateTime('${safeCursorTime}') OR (updated_at = toDateTime('${safeCursorTime}') AND ${deviceCondition}))`
}

function buildReadDevicesCFUpdatedAtGtCondition(updatedAtGt: string | undefined) {
  if (!updatedAtGt)
    return ''

  const safeUpdatedAtGt = escapeSqlString(formatDateCF(updatedAtGt))
  return `updated_at > toDateTime('${safeUpdatedAtGt}')`
}

function buildReadDevicesCFCustomIdsCondition(customIds: string[] | undefined) {
  if (!customIds?.length)
    return ''

  return buildAnalyticsEngineSqlIn('custom_id', customIds)
}

function buildReadDevicesCFVersionNameCondition(versionName: ReadDevicesParams['version_name']) {
  if (!versionName)
    return ''

  const names = [...new Set(
    (Array.isArray(versionName) ? versionName : [versionName])
      .map(name => name.trim())
      .filter(Boolean),
  )]

  if (!names.length)
    return ''
  return buildAnalyticsEngineSqlIn('blob2', names)
}

function buildReadDevicesCFSearchCondition(search: string | undefined, deviceIds: string[] | undefined) {
  if (!search)
    return ''
  const searchLower = search.toLowerCase()
  if (deviceIds?.length)
    return buildAnalyticsEngineSqlContainsLower('custom_id', searchLower)
  return `(${buildAnalyticsEngineSqlContainsLower('device_id', searchLower)} OR ${buildAnalyticsEngineSqlContainsLower('custom_id', searchLower)} OR ${buildAnalyticsEngineSqlContainsLower('version_name', searchLower)})`
}

function buildReadDevicesCFOuterConditions(params: ReadDevicesParams, devicesOrder: DevicesOrderCF | null) {
  const conditions = [
    buildReadDevicesCFCursorCondition(params.cursor, devicesOrder),
    buildReadDevicesCFUpdatedAtGtCondition(params.updated_at_gt),
    // Match the latest aggregated custom_id and search fields, not historical event rows.
    buildReadDevicesCFCustomIdsCondition(params.customIds),
    buildReadDevicesCFSearchCondition(params.search, params.deviceIds),
  ]
  return conditions.filter(Boolean)
}

export function buildReadDevicesCFQuery(params: ReadDevicesParams, customIdMode: boolean) {
  const limit = normalizeAnalyticsLimit(params.limit)
  const conditions: string[] = [`index1 = '${escapeSqlString(toAnalyticsEngineIndex(params.app_id))}'`]

  if (customIdMode) {
    conditions.push(`blob5 != ''`)
  }

  if (params.deviceIds?.length)
    conditions.push(buildAnalyticsEngineSqlIn('blob1', params.deviceIds))

  const versionNameCondition = buildReadDevicesCFVersionNameCondition(params.version_name)
  if (versionNameCondition)
    conditions.push(versionNameCondition)

  if (params.updated_at_gt) {
    const safeUpdatedAtGt = escapeSqlString(formatDateCF(params.updated_at_gt))
    conditions.push(`timestamp > toDateTime('${safeUpdatedAtGt}')`)
  }

  const devicesOrder = getReadDevicesCFOrder(params)
  const outerConditions = buildReadDevicesCFOuterConditions(params, devicesOrder)
  const includeCountryCode = !!params.deviceIds?.length
  const outerFilter = outerConditions.length ? `WHERE ${outerConditions.join(' AND ')}` : ''
  let orderBy = 'device_id ASC'
  if (devicesOrder) {
    const updatedAtDirection = devicesOrder.ascending ? 'ASC' : 'DESC'
    orderBy = `updated_at ${updatedAtDirection}, device_id ASC`
  }

  return [
    'SELECT *',
    'FROM (',
    '  SELECT',
    '    argMax(blob1, timestamp) AS device_id,',
    '    argMax(blob2, timestamp) AS version_name,',
    '    argMax(blob3, timestamp) AS plugin_version,',
    '    argMax(blob4, timestamp) AS os_version,',
    '    argMax(blob5, timestamp) AS custom_id,',
    '    argMax(blob6, timestamp) AS version_build,',
    '    argMax(blob7, timestamp) AS default_channel,',
    '    argMax(blob8, timestamp) AS key_id,',
    '    argMax(blob9, if(blob9 != \'\', timestamp, toDateTime(\'1970-01-01 00:00:00\'))) AS install_source,',
    ...(includeCountryCode ? ['    argMax(blob10, if(blob10 != \'\', timestamp, toDateTime(\'1970-01-01 00:00:00\'))) AS country_code,'] : []),
    '    argMax(double1, timestamp) AS platform,',
    '    argMax(double2, timestamp) AS is_prod,',
    '    argMax(double3, timestamp) AS is_emulator,',
    '    max(timestamp) AS updated_at',
    '  FROM device_info',
    `  WHERE ${conditions.join(' AND ')}`,
    '  GROUP BY blob1',
    ')',
    outerFilter,
    `ORDER BY ${orderBy}`,
    `LIMIT ${limit + 1}`,
  ].filter(Boolean).join('\n')
}

/**
 * Read device metadata from the Analytics Engine, respecting search, version, custom ID, and cursor filters.
 */
export async function readDevicesCF(c: Context, params: ReadDevicesParams, customIdMode: boolean): Promise<DeviceRes[]> {
  // Use Analytics Engine DEVICE_INFO for reading devices
  // Schema: blob1=device_id, blob2=version_name, blob3=plugin_version, blob4=os_version,
  //         blob5=custom_id, blob6=version_build, blob7=default_channel, blob8=key_id, blob9=install_source, blob10=country_code
  //         double1=platform (0=android, 1=ios), double2=is_prod, double3=is_emulator
  //         index1=app_id, timestamp=updated_at

  if (params.deviceIds?.length) {
    cloudlog({ requestId: c.get('requestId'), message: 'deviceIds', deviceIdsCount: params.deviceIds.length })
  }

  if (params.search) {
    cloudlog({ requestId: c.get('requestId'), message: 'search', searchLength: params.search.length })
  }

  let readParams = params
  if (params.installSources?.length) {
    const sourceDeviceIds = await readDeviceIdsByInstallSourcesCF(c, params.app_id, params.installSources)
    if (!sourceDeviceIds.length)
      return [] as DeviceRes[]

    const sourceDeviceIdSet = new Set(sourceDeviceIds)
    const deviceIds = params.deviceIds?.length
      ? params.deviceIds.filter(deviceId => sourceDeviceIdSet.has(deviceId))
      : sourceDeviceIds
    if (!deviceIds.length)
      return [] as DeviceRes[]

    readParams = {
      ...params,
      deviceIds,
      installSources: undefined,
    }
  }

  const needsExactSearchFilter = needsAnalyticsEngineSearchPostFilter(readParams.search)
  const requestedLimit = normalizeAnalyticsLimit(readParams.limit)
  const candidatePageSize = Math.min(MAX_EXACT_DEVICES_CANDIDATE_PAGE_SIZE, Math.max((requestedLimit + 1) * 4, 500))
  const buildPageQuery = (cursor?: string) => buildReadDevicesCFQuery(
    needsExactSearchFilter ? { ...readParams, cursor, limit: candidatePageSize - 1 } : readParams,
    customIdMode,
  )
  let lastQuery = buildPageQuery(readParams.cursor)

  cloudlog({ requestId: c.get('requestId'), message: 'readDevicesCF query', query: lastQuery })
  try {
    const hasDeviceIds = Boolean(readParams.deviceIds?.length)
    const res = needsExactSearchFilter
      ? await collectExactAnalyticsEngineSearchPage<DeviceInfoCF>({
          search: readParams.search!,
          getFields: row => (hasDeviceIds ? [row.custom_id] : [row.device_id, row.custom_id, row.version_name]),
          initialCursor: readParams.cursor,
          limit: requestedLimit + 1,
          candidatePageSize,
          getCursor: row => `${formatDateCF(row.updated_at)}|${row.device_id}`,
          fetchPage: async (cursor) => {
            lastQuery = buildPageQuery(cursor)
            return await runQueryToCFA<DeviceInfoCF>(c, lastQuery)
          },
        })
      : await runQueryToCFA<DeviceInfoCF>(c, lastQuery)
    cloudlog({ requestId: c.get('requestId'), message: 'readDevicesCF res', resLength: res.length })

    // Convert Analytics Engine results to Database device format
    const results = res.map(row => ({
      app_id: params.app_id,
      device_id: row.device_id,
      version: null, // version ID not stored in Analytics Engine
      version_name: row.version_name || null,
      platform: row.platform === 1 ? 'ios' : row.platform === 2 ? 'electron' : row.platform === 0 ? 'android' : null,
      plugin_version: row.plugin_version,
      os_version: row.os_version,
      version_build: row.version_build,
      is_prod: row.is_prod < 0 ? null : Boolean(row.is_prod),
      is_emulator: row.is_emulator < 0 ? null : Boolean(row.is_emulator),
      country_code: row.country_code || null,
      install_source: row.install_source || null,
      custom_id: row.custom_id,
      updated_at: formatDateCF(row.updated_at),
      default_channel: row.default_channel || null,
      created_at: null, // Not stored in Analytics Engine
      key_id: row.key_id || null,
    })) as DeviceRes[]

    return results
  }
  catch (e) {
    cloudlogErr({ requestId: c.get('requestId'), message: 'Error reading device list from Analytics Engine', error: serializeError(e), query: lastQuery })
    if (needsExactSearchFilter)
      throw e
  }
  return [] as DeviceRes[]
}

interface StatRowCF {
  app_id: string
  device_id: string
  action: string
  version_name: string
  metadata: string | null
  created_at: string
}

export async function readStatsCF(c: Context, params: ReadStatsParams) {
  if (!c.env.APP_LOG)
    return [] as StatRowCF[]

  const limit = normalizeAnalyticsLimit(params.limit)

  let deviceFilter = ''

  if (params.deviceIds?.length) {
    cloudlog({ requestId: c.get('requestId'), message: 'deviceIds', deviceIds: params.deviceIds })
    deviceFilter = `AND ${buildAnalyticsEngineSqlIn('device_id', params.deviceIds)}`
  }

  let actionsFilter = ''
  if (params.actions?.length) {
    cloudlog({ requestId: c.get('requestId'), message: 'actions filter', actions: params.actions })
    actionsFilter = `AND ${buildAnalyticsEngineSqlIn('action', params.actions)}`
  }

  let searchFilter = ''
  if (params.search) {
    const searchLower = params.search.toLowerCase()
    if (params.deviceIds?.length)
      searchFilter = `AND (${buildAnalyticsEngineSqlContainsLower('action', searchLower)} OR ${buildAnalyticsEngineSqlContainsLower('blob3', searchLower)} OR ${buildAnalyticsEngineSqlContainsLower('blob4', searchLower)})`
    else
      searchFilter = `AND (${buildAnalyticsEngineSqlContainsLower('device_id', searchLower)} OR ${buildAnalyticsEngineSqlContainsLower('action', searchLower)} OR ${buildAnalyticsEngineSqlContainsLower('blob3', searchLower)} OR ${buildAnalyticsEngineSqlContainsLower('blob4', searchLower)})`
  }
  const orderFilters: string[] = []
  const allowedOrderKeys = new Set(['created_at', 'app_id', 'device_id', 'action', 'version_name'])
  if (params.order?.length) {
    params.order.forEach((col) => {
      if (col.sortable && typeof col.sortable === 'string') {
        if (!allowedOrderKeys.has(col.key))
          return
        cloudlog({ requestId: c.get('requestId'), message: 'order', colKey: col.key, colSortable: col.sortable })
        orderFilters.push(`${col.key} ${col.sortable.toUpperCase()}`)
      }
    })
  }
  const orderFilter = orderFilters.length ? `ORDER BY ${orderFilters.join(', ')}` : ''
  const startFilter = params.start_date ? `AND created_at >= toDateTime('${formatDateCF(params.start_date)}')` : ''
  const endFilter = params.end_date ? `AND created_at < toDateTime('${formatDateCF(params.end_date)}')` : ''
  const needsExactSearchFilter = needsAnalyticsEngineSearchPostFilter(params.search)
  const candidatePageSize = Math.min(MAX_EXACT_STATS_CANDIDATE_PAGE_SIZE, Math.max(limit * 4, 250))
  const effectiveOrderFilter = needsExactSearchFilter ? buildStatsPaginationOrderBy(orderFilters) : orderFilter
  const buildStatsQuery = (pageOffset = 0) => {
    const queryLimit = needsExactSearchFilter ? candidatePageSize : limit
    const offsetClause = pageOffset > 0 ? `\nOFFSET ${pageOffset}` : ''
    return `SELECT
  index1 as app_id,
  blob1 as device_id,
  blob2 as action,
  blob3 as version_name,
  blob4 as metadata,
  timestamp as created_at
FROM app_log
WHERE
  app_id = '${escapeSqlString(toAnalyticsEngineIndex(params.app_id))}' ${deviceFilter} ${actionsFilter} ${searchFilter} ${startFilter} ${endFilter}
GROUP BY app_id, created_at, action, device_id, version_name, metadata
${effectiveOrderFilter}
LIMIT ${queryLimit}${offsetClause}`
  }

  let lastQuery = buildStatsQuery()
  cloudlog({ requestId: c.get('requestId'), message: 'readStatsCF query', query: lastQuery })
  try {
    const hasDeviceIds = Boolean(params.deviceIds?.length)
    const rows = needsExactSearchFilter
      ? await collectExactAnalyticsEngineSearchPage<StatRowCF>({
          search: params.search!,
          getFields: row => (hasDeviceIds ? [row.action, row.version_name, row.metadata] : [row.device_id, row.action, row.version_name, row.metadata]),
          getRowKey: row => JSON.stringify([row.app_id, formatDateCF(row.created_at), row.action, row.device_id, row.version_name, row.metadata]),
          limit,
          candidatePageSize,
          getCursor: (_row, page) => String((page + 1) * candidatePageSize),
          fetchPage: async (_cursor, page) => {
            lastQuery = buildStatsQuery(page * candidatePageSize)
            return await runQueryToCFA<StatRowCF>(c, lastQuery)
          },
        })
      : await runQueryToCFA<StatRowCF>(c, lastQuery)
    return restoreAnalyticsEngineAppId(rows, params.app_id).map(row => ({
      ...row,
      metadata: parseStatsMetadata(row.metadata),
    }))
  }
  catch (e) {
    cloudlogErr({ requestId: c.get('requestId'), message: 'Error reading stats list', error: serializeError(e), query: lastQuery })
    if (needsExactSearchFilter)
      throw e
  }
  return [] as StatRowCF[]
}

function buildStatsInsightsActionFilter(actions?: string[]) {
  if (!actions?.length)
    return ''

  if (actions.length === 1)
    return `AND blob2 = '${escapeSqlString(actions[0])}'`

  const actionList = actions.map(action => `'${escapeSqlString(action)}'`).join(',')
  return `AND blob2 IN (${actionList})`
}

export async function readStatsInsightsCF(c: Context, params: ReadStatsInsightsParams): Promise<StatsInsightsResult> {
  const emptyResult = emptyStatsInsights()
  if (!c.env.APP_LOG)
    return emptyResult

  const actionFilter = buildStatsInsightsActionFilter(params.actions)
  const periodStart = formatDateCF(params.start_date)
  const periodEnd = formatDateCF(params.end_date)
  const baseWhere = `index1 = '${escapeSqlString(toAnalyticsEngineIndex(params.app_id))}'
    AND timestamp >= toDateTime('${periodStart}')
    AND timestamp < toDateTime('${periodEnd}')
    ${actionFilter}`

  const queries = buildStatsInsightsCFQueries(baseWhere)

  cloudlog({ requestId: c.get('requestId'), message: 'readStatsInsightsCF queries', appId: params.app_id, start: params.start_date, end: params.end_date, actions: params.actions })

  try {
    const [summaryRows, summaryDeviceRows, actionRows, actionDeviceRows, dailyRows, versionRows, deviceRows] = await Promise.all([
      runQueryToCFA<StatsInsightRawSummary>(c, queries.summaryQuery),
      runQueryToCFA<{ device_count?: number | string }>(c, queries.summaryDevicesQuery),
      runQueryToCFA<StatsInsightRawAction>(c, queries.actionsQuery),
      runQueryToCFA<{ action: string, device_count?: number | string }>(c, queries.actionDevicesQuery),
      runQueryToCFA<StatsInsightRawDaily>(c, queries.dailyQuery),
      runQueryToCFA<StatsInsightRawVersion>(c, queries.versionsQuery),
      runQueryToCFA<StatsInsightRawDevice>(c, queries.devicesQuery),
    ])

    const summary = mergeStatsInsightsDeviceCounts(summaryRows, summaryDeviceRows, actionRows, actionDeviceRows)

    return normalizeStatsInsightsResult({
      summary,
      actions: actionRows,
      daily: dailyRows,
      versions: versionRows,
      devices: deviceRows,
    })
  }
  catch (e) {
    cloudlogErr({ requestId: c.get('requestId'), message: 'Error reading stats insights', error: serializeError(e), queries })
    return emptyResult
  }
}

export async function getAppsFromCF(c: Context, referenceDate?: Date): Promise<{ app_id: string }[]> {
  if (!c.env.DB_STOREAPPS)
    return Promise.resolve([])

  const createdBeforeFilter = referenceDate ? ` AND created_at < '${formatDateCF(referenceDate)}'` : ''
  const query = `SELECT app_id FROM store_apps WHERE (onprem = 1 OR capgo = 1) AND url != ''${createdBeforeFilter}`
  cloudlog({ requestId: c.get('requestId'), message: 'getAppsFromCF query', query })
  // use c.env.DB_STORE_APPS and table store_apps
  try {
    const storeAppSession = getReplicaReadStoreAppSession(c)
      .prepare(query)
      .all()
    const res = await storeAppSession
    if (res.error || !res.results || !res.success)
      cloudlogErr({ requestId: c.get('requestId'), message: 'getAppsFromCF error', error: res.error })
    return res.results as { app_id: string }[]
  }
  catch (e) {
    cloudlogErr({ requestId: c.get('requestId'), message: 'Error reading app list', error: serializeError(e), query })
  }
  return []
}

export async function countUpdatesFromLogsCF(c: Context, referenceDate?: Date): Promise<number> {
  const endFilter = referenceDate ? ` AND timestamp < toDateTime('${formatDateCF(referenceDate)}')` : ''
  const query = `SELECT SUM(_sample_interval * if(double2 > 0, double2, 1.0)) AS count FROM app_log WHERE blob2 = 'get'${endFilter}`

  cloudlog({ requestId: c.get('requestId'), message: 'countUpdatesFromLogsCF query', query })
  try {
    const readAnalytics = await runQueryToCFA<{ count: number }>(c, query)
    return Math.round(Number(readAnalytics[0].count))
  }
  catch (e) {
    cloudlogErr({ requestId: c.get('requestId'), message: 'Error counting updates from logs', error: serializeError(e) })
  }
  return 0
}

export async function countUpdatesFromLogsExternalCF(c: Context, referenceDate?: Date): Promise<number> {
  const endFilter = referenceDate ? ` AND timestamp < toDateTime('${formatDateCF(referenceDate)}')` : ''
  // double2 holds the client-side sample rate or pre-aggregated Logpush count; legacy rows have 0.
  const query = `SELECT SUM(_sample_interval * if(double2 > 0, double2, 1.0)) AS count FROM app_log_external WHERE blob2 IN ('get', 'stats')${endFilter}`

  cloudlog({ requestId: c.get('requestId'), message: 'countUpdatesFromLogsExternalCF query', query })
  try {
    const readAnalytics = await runQueryToCFA<{ count: number }>(c, query)
    return Math.round(Number(readAnalytics[0].count))
  }
  catch (e) {
    cloudlogErr({ requestId: c.get('requestId'), message: 'Error counting updates from external logs', error: serializeError(e) })
  }
  return 0
}

interface TopApp {
  url: string
  title: string
  icon: string
  summary: string
  installs: number
  category: string
}
export async function getTopAppsCF(c: Context, mode: string, limit: number): Promise<TopApp[]> {
  if (!c.env.DB_STOREAPPS)
    return Promise.resolve([] as StoreApp[])
  let modeQuery = ''
  if (mode === 'cordova')
    modeQuery = 'cordova = 1 AND capacitor = 0'

  else if (mode === 'flutter')
    modeQuery = 'flutter = 1'

  else if (mode === 'reactNative')
    modeQuery = 'react_native = 1'

  else if (mode === 'nativeScript')
    modeQuery = 'native_script = 1'

  else if (mode === 'capgo')
    modeQuery = 'capgo = 1'
  else
    modeQuery = 'capacitor = 1'

  const query = `SELECT url, title, icon, summary, installs, category FROM store_apps WHERE ${modeQuery} ORDER BY installs DESC LIMIT ${limit}`

  cloudlog({ requestId: c.get('requestId'), message: 'getTopAppsCF query', query })
  try {
    const storeAppSession = getReplicaReadStoreAppSession(c)
      .prepare(query)
      .all()
    const res = await storeAppSession
    return res.results as StoreApp[]
  }
  catch (e) {
    cloudlogErr({ requestId: c.get('requestId'), message: 'Error getting top apps', error: serializeError(e) })
  }
  return [] as StoreApp[]
}

export async function getTotalAppsByModeCF(c: Context, mode: string) {
  if (!c.env.DB_STOREAPPS)
    return Promise.resolve(0)
  let modeQuery = ''
  if (mode === 'cordova')
    modeQuery = 'cordova = 1 AND capacitor = 0'

  else if (mode === 'flutter')
    modeQuery = 'flutter = 1'

  else if (mode === 'reactNative')
    modeQuery = 'react_native = 1'

  else if (mode === 'nativeScript')
    modeQuery = 'native_script = 1'

  else if (mode === 'capgo')
    modeQuery = 'capgo = 1'
  else
    modeQuery = 'capacitor = 1'

  const query = `SELECT COUNT(*) AS total FROM store_apps WHERE ${modeQuery}`

  cloudlog({ requestId: c.get('requestId'), message: 'getTotalAppsByModeCF query', query })
  try {
    const storeAppSession = getReplicaReadStoreAppSession(c)
      .prepare(query)
      .first('total')
    const res = await storeAppSession
    return res
  }
  catch (e) {
    cloudlogErr({ requestId: c.get('requestId'), message: 'Error getting total apps by mode', error: serializeError(e) })
  }
  return 0
}

// add function createIfNotExistStoreInfo

export async function createIfNotExistStoreInfo(c: Context, app: Partial<StoreApp>) {
  if (!c.env.DB_STOREAPPS || !app.app_id)
    return Promise.resolve()

  try {
    // Check if app exists
    const existingApp = await getReplicaReadStoreAppSession(c)
      .prepare('SELECT app_id FROM store_apps WHERE app_id = ?')
      .bind(app.app_id)
      .first()

    if (existingApp) {
      return false
    }
    const columns = Object.keys(app)
    const placeholders = columns.map(() => '?').join(', ')
    const values = columns.map(column => app[column as keyof StoreApp])

    const query = `INSERT INTO store_apps (${columns.join(', ')}) VALUES (${placeholders})`
    cloudlog({ requestId: c.get('requestId'), message: 'createIfNotExistStoreInfo query', query, placeholders, values })
    const res = await getReplicaWriteStoreAppSession(c)
      .prepare(query)
      .bind(...values)
      .run()

    cloudlog({ requestId: c.get('requestId'), message: 'createIfNotExistStoreInfo result', res })
    return true
  }
  catch (e) {
    cloudlogErr({ requestId: c.get('requestId'), message: 'Error creating store info', error: serializeError(e) })
  }

  return Promise.resolve()
}

export async function updateStoreApp(c: Context, appId: string, updates: number) {
  if (!c.env.DB_STOREAPPS)
    return Promise.resolve()

  const query = `INSERT INTO store_apps (app_id, updates, updated_at) VALUES (?, ?, datetime('now')) ON CONFLICT(app_id) DO UPDATE SET updates = updates + ?, updated_at = datetime('now')`

  try {
    const res = await getReplicaWriteStoreAppSession(c)
      .prepare(query)
      .bind(appId, updates, updates)
      .run()
    cloudlog({ requestId: c.get('requestId'), message: 'updateStoreApp result', res })
  }
  catch (e) {
    cloudlogErr({ requestId: c.get('requestId'), message: 'Error updating StoreApp', error: serializeError(e) })
  }

  return Promise.resolve()
}

// Note: Device cleanup is no longer needed as Analytics Engine handles data retention automatically
