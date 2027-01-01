import type { Context } from 'hono'
import type { DeviceDataCollection } from './deviceDataCollection.ts'
import type { Database } from './supabase.types.ts'
import type { DeviceWithoutCreatedAt, StatsActions, StatsMetadata, VersionUsageChannel } from './types.ts'
import { getRuntimeKey } from 'hono/adapter'
import { isAppLogDebugDevice } from './appLogDebugLease.ts'
import type { ExternalStatsLogAction } from './cloudflare.ts'
import { createIfNotExistStoreInfo, DOWNLOAD_PROGRESS_SAMPLE_RATE, isIntermediateDownloadProgress, trackBandwidthUsageCF, trackDevicesCF, trackDeviceUsageCF, trackLogsCF, trackLogsCFExternal, trackLogsCFExternalBatch, trackVersionUsageCF, updateStoreApp } from './cloudflare.ts'
import { normalizeDeviceCountryCode } from './deviceComparison.ts'
import { applyDeviceDataCollectionToDevice, applyDeviceDataCollectionToLogDimensions, DEFAULT_DEVICE_DATA_COLLECTION } from './deviceDataCollection.ts'
import { simpleError200 } from './hono.ts'
import { cloudlog, cloudlogErr, serializeError } from './logging.ts'
import { onPremiseAppResponse } from './rateLimitInfo.ts'
import { isStaleSnippetEdgeReplay } from './snippetEdgeAnswer.ts'
import { isAnswerOnly, logSkippedSupabaseWrite, shouldSkipSupabaseStatsFallback } from './supabase_write_guard.ts'
import { backgroundTask, isInternalVersionName } from './utils.ts'

/**
 * Plugin hot-path stats writers (CF Analytics Engine first).
 *
 * Never statically imports supabase-js. The self-hosted plugin worker entry
 * call `registerPluginStatsSupabaseFallbacks()` once at boot so missing AE
 * bindings can fall back to Postgres writers without pulling those deps into
 * the Cloudflare plugin isolate.
 */

export type VersionAction = 'get' | 'fail' | 'install' | 'uninstall'

export interface StatsLogDimensions {
  platform?: string | null
  country_code?: string | null
  plugin_version?: string | null
  channel?: VersionUsageChannel | null
  uncounted_failure?: boolean
}

export interface PluginStatsSupabaseFallbacks {
  trackLogsSB: (
    c: Context,
    app_id: string,
    device_id: string,
    action: Database['public']['Enums']['stats_action'],
    version_name: string,
    metadata?: StatsMetadata,
  ) => unknown
  trackDevicesSB: (c: Context, device: DeviceWithoutCreatedAt) => unknown
  trackDeviceUsageSB: (
    c: Context,
    device_id: string,
    app_id: string,
    org_id: string,
    platform: string,
    version_build?: string | null,
  ) => unknown
  trackBandwidthUsageSB: (c: Context, device_id: string, app_id: string, file_size: number) => unknown
  trackVersionUsageSB: (
    c: Context,
    version_name: string,
    app_id: string,
    action: VersionAction,
    channel?: VersionUsageChannel | string | null,
  ) => unknown
}

let supabaseFallbacks: PluginStatsSupabaseFallbacks | null = null

/** Self-host boot only: must not be called from the CF plugin worker entry. */
export function registerPluginStatsSupabaseFallbacks(fallbacks: PluginStatsSupabaseFallbacks) {
  supabaseFallbacks = fallbacks
}

function canUseSupabaseFallback(c: Context) {
  return Boolean(supabaseFallbacks) && !shouldSkipSupabaseStatsFallback(c)
}

// Keep every milestone for the same sample. Older clients have no attempt ID,
// so retries for the same device and target version share a sampling decision.
export function isDroppedStatsLogAction(action: string, appId: string, deviceId: string, version?: string, attemptId?: string) {
  if (!isIntermediateDownloadProgress(action))
    return false
  const key = JSON.stringify([appId, deviceId.toLowerCase(), version || 'unknown', attemptId])
  let hash = 2166136261
  for (const character of key)
    hash = Math.imul(hash ^ character.codePointAt(0)!, 16777619)
  return (hash >>> 0) % DOWNLOAD_PROGRESS_SAMPLE_RATE !== 0
}

export function normalizeStatsMetadata(metadata?: StatsMetadata): StatsMetadata | undefined {
  if (!metadata)
    return undefined

  const normalized: StatsMetadata = {}
  for (const [key, value] of Object.entries(metadata)) {
    const normalizedKey = key.slice(0, 64)
    if (!normalizedKey || typeof value !== 'string')
      continue
    normalized[normalizedKey] = value.slice(0, 2048)
    if (Object.keys(normalized).length >= 30)
      break
  }

  return Object.keys(normalized).length > 0 ? normalized : undefined
}

function getStatsLogDimensions(c: Context, device: DeviceWithoutCreatedAt, collection: DeviceDataCollection = DEFAULT_DEVICE_DATA_COLLECTION): StatsLogDimensions {
  const requestCountry = collection.country ? c.req.raw?.cf?.country : undefined
  const countryCode = collection.country
    ? normalizeDeviceCountryCode(typeof requestCountry === 'string' ? requestCountry : device.country_code)
    : null
  return applyDeviceDataCollectionToLogDimensions({
    platform: device.platform,
    country_code: countryCode,
    plugin_version: device.plugin_version,
  }, collection)
}

export function createStatsMau(c: Context, device_id: string, app_id: string, org_id: string, platform: string, version_build?: string | null): Promise<void> {
  if (isAnswerOnly(c))
    return Promise.resolve()
  const lowerDeviceId = device_id
  if (c.env?.DEVICE_USAGE)
    return Promise.resolve(trackDeviceUsageCF(c, lowerDeviceId, app_id, org_id, platform, version_build)).then(() => undefined)

  if (!canUseSupabaseFallback(c)) {
    logSkippedSupabaseWrite(c, 'trackDeviceUsageSB')
    return Promise.resolve()
  }

  return Promise.resolve(supabaseFallbacks!.trackDeviceUsageSB(c, lowerDeviceId, app_id, org_id, platform, version_build)).then(() => undefined)
}

export interface ExternalStatsFallbackEvent {
  device_id: string
  action: ExternalStatsLogAction
  versionName?: string
  metadata?: StatsMetadata
}

export interface OnPremStatsOptions {
  /**
   * Coalesced batch mode for `/stats` batches: records all valid on-prem events
   * in one weighted `APP_LOG_EXTERNAL` point per action kind (`doubles: [0, count]`)
   * and one `cloudlog` entry, without allocating a 429 `Response` or mutating 429
   * headers on `c` (and without adding D1 writes beyond single-event behavior).
   * When `APP_LOG_EXTERNAL` is not bound (self-hosted Postgres fallback),
   * `fallbackEvents` preserves per-event device, version, and metadata fields.
   */
  batch?: {
    statsCount: number
    getCount: number
    fallbackEvents?: ExternalStatsFallbackEvent[]
  }
}

export function onPremStats(c: Context, app_id: string, action: string, device: DeviceWithoutCreatedAt, metadata?: StatsMetadata): Promise<Response>
export function onPremStats(c: Context, app_id: string, action: string, device: DeviceWithoutCreatedAt, metadata: StatsMetadata | undefined, options: OnPremStatsOptions): Promise<Response | undefined>
export async function onPremStats(c: Context, app_id: string, action: string, device: DeviceWithoutCreatedAt, metadata?: StatsMetadata, options?: OnPremStatsOptions): Promise<Response | undefined> {
  if (options?.batch) {
    const statsCount = Math.max(0, Math.trunc(options.batch.statsCount))
    const getCount = Math.max(0, Math.trunc(options.batch.getCount))
    const totalCount = statsCount + getCount
    if (!app_id || totalCount <= 0)
      return undefined

    const dimensions = getStatsLogDimensions(c, device, c.get('deviceDataCollection') ?? DEFAULT_DEVICE_DATA_COLLECTION)
    if (c.env?.APP_LOG_EXTERNAL || !options.batch.fallbackEvents?.length) {
      if (statsCount > 0)
        await createStatsLogsExternalBatch(c, device.app_id, device.device_id, 'stats', statsCount, device.version_name, dimensions)
      if (getCount > 0)
        await createStatsLogsExternalBatch(c, device.app_id, device.device_id, 'get', getCount, device.version_name, dimensions)
    }
    else if (canUseSupabaseFallback(c)) {
      const fallbackEvents = options.batch.fallbackEvents
      await backgroundTask(c, (async () => {
        for (const ev of fallbackEvents) {
          const finalVersionName = ev.versionName && ev.versionName !== '' ? ev.versionName : 'unknown'
          const finalMetadata = normalizeStatsMetadata(ev.metadata)
          const supabaseAction: Database['public']['Enums']['stats_action'] = ev.action === 'stats' ? 'get' : ev.action
          await supabaseFallbacks!.trackLogsSB(c, device.app_id, ev.device_id, supabaseAction, finalVersionName, finalMetadata)
        }
      })())
    }
    else {
      logSkippedSupabaseWrite(c, 'trackLogsSB(external)')
    }

    cloudlog({
      requestId: c.get('requestId'),
      message: 'App is external (onPremise), returning batch on_premise_app',
      app_id: device.app_id,
      count: totalCount,
      country: c.req.raw.cf?.country,
      user_agent: c.req.raw.headers.get('user-agent'),
    })
    return undefined
  }

  if (!app_id) {
    cloudlog({ requestId: c.get('requestId'), message: 'App ID is missing in onPremStats', country: c.req.raw?.cf?.country })
    return simpleError200(c, 'app_not_found', 'App not found')
  }
  await backgroundTask(c, async () => {
    const res = await createIfNotExistStoreInfo(c, {
      app_id,
      updates: 1,
      onprem: true,
      capacitor: true,
      capgo: true,
    })
    if (!res && action === 'get')
      await updateStoreApp(c, app_id, 1)
  })

  // Count both /updates ('get') and /stats ('stats') for open-source/on-prem apps:
  // many OSS users disable auto-updates while keeping /stats pointed at Capgo.
  // Cached edge hits are aggregated separately per Logpush file without hitting the worker.
  const externalAction: ExternalStatsLogAction = action === 'get' ? 'get' : 'stats'
  await createStatsLogsExternal(
    c,
    device.app_id,
    device.device_id,
    externalAction,
    device.version_name,
    metadata,
    getStatsLogDimensions(c, device, c.get('deviceDataCollection') ?? DEFAULT_DEVICE_DATA_COLLECTION),
  )
  cloudlog({ requestId: c.get('requestId'), message: 'App is external (onPremise), returning 429', app_id: device.app_id, country: c.req.raw.cf?.country, user_agent: c.req.raw.headers.get('user-agent') })
  return onPremiseAppResponse(c)
}

export function createStatsBandwidth(c: Context, device_id: string, app_id: string, file_size: number) {
  const lowerDeviceId = device_id
  cloudlog({ requestId: c.get('requestId'), message: 'createStatsBandwidth', device_id: lowerDeviceId, app_id, file_size })
  if (file_size === 0)
    return
  if (c.env?.BANDWIDTH_USAGE)
    return trackBandwidthUsageCF(c, lowerDeviceId, app_id, file_size)

  if (!canUseSupabaseFallback(c)) {
    logSkippedSupabaseWrite(c, 'trackBandwidthUsageSB')
    return Promise.resolve()
  }

  return backgroundTask(c, Promise.resolve(supabaseFallbacks!.trackBandwidthUsageSB(c, lowerDeviceId, app_id, file_size)))
}

export function createStatsVersion(c: Context, version_name: string, app_id: string, action: VersionAction, channel?: VersionUsageChannel | string | null) {
  if (isAnswerOnly(c) || isInternalVersionName(version_name))
    return Promise.resolve()
  if (c.env?.VERSION_USAGE)
    return trackVersionUsageCF(c, version_name, app_id, action, channel)

  if (!canUseSupabaseFallback(c)) {
    logSkippedSupabaseWrite(c, 'trackVersionUsageSB')
    return Promise.resolve()
  }

  return backgroundTask(c, Promise.resolve(supabaseFallbacks!.trackVersionUsageSB(c, version_name, app_id, action, channel)))
}

export function createStatsLogsExternal(c: Context, app_id: string, device_id: string, action: ExternalStatsLogAction, versionName?: string, metadata?: StatsMetadata, dimensions?: StatsLogDimensions) {
  const lowerDeviceId = device_id
  const finalVersionName = versionName && versionName !== '' ? versionName : 'unknown'
  const finalMetadata = normalizeStatsMetadata(metadata)
  if (c.env?.APP_LOG_EXTERNAL)
    return trackLogsCFExternal(c, app_id, lowerDeviceId, action, finalVersionName, finalMetadata, dimensions)

  if (!canUseSupabaseFallback(c)) {
    logSkippedSupabaseWrite(c, 'trackLogsSB(external)')
    return Promise.resolve()
  }

  const supabaseAction: Database['public']['Enums']['stats_action'] = action === 'stats' ? 'get' : action
  return backgroundTask(c, Promise.resolve(supabaseFallbacks!.trackLogsSB(c, app_id, lowerDeviceId, supabaseAction, finalVersionName, finalMetadata)))
}

export function createStatsLogsExternalBatch(
  c: Context,
  app_id: string,
  device_id: string,
  action: ExternalStatsLogAction,
  count: number,
  versionName?: string,
  dimensions?: StatsLogDimensions,
) {
  if (count <= 0)
    return Promise.resolve()
  const lowerDeviceId = device_id
  const finalVersionName = versionName && versionName !== '' ? versionName : 'unknown'
  if (c.env?.APP_LOG_EXTERNAL)
    return trackLogsCFExternalBatch(c, app_id, lowerDeviceId, action, count, finalVersionName, dimensions)

  if (!canUseSupabaseFallback(c)) {
    logSkippedSupabaseWrite(c, 'trackLogsSB(external)')
    return Promise.resolve()
  }

  const supabaseAction: Database['public']['Enums']['stats_action'] = action === 'stats' ? 'get' : action
  return backgroundTask(c, (async () => {
    for (let i = 0; i < count; i += 1)
      await supabaseFallbacks!.trackLogsSB(c, app_id, lowerDeviceId, supabaseAction, finalVersionName, undefined)
  })())
}

export function createStatsLogs(c: Context, app_id: string, device_id: string, action: Database['public']['Enums']['stats_action'], versionName?: string, metadata?: StatsMetadata, dimensions?: StatsLogDimensions) {
  const run = async () => {
    try {
      let forceUnsampled = false
      if (isDroppedStatsLogAction(action, app_id, device_id, versionName, metadata?.attempt_id)) {
        if (!(await isAppLogDebugDevice(c, app_id, device_id)))
          return
        forceUnsampled = true
      }
      const lowerDeviceId = device_id
      const finalVersionName = versionName && versionName !== '' ? versionName : 'unknown'
      const finalMetadata = normalizeStatsMetadata(metadata)
      if (c.env?.APP_LOG) {
        const logDimensions = forceUnsampled ? { ...dimensions, force_unsampled: true } : dimensions
        await trackLogsCF(c, app_id, lowerDeviceId, action, finalVersionName, finalMetadata, logDimensions)
        return
      }

      if (!canUseSupabaseFallback(c)) {
        logSkippedSupabaseWrite(c, 'trackLogsSB')
        return
      }

      await supabaseFallbacks!.trackLogsSB(c, app_id, lowerDeviceId, action, finalVersionName, finalMetadata)
    }
    catch (error) {
      cloudlogErr({ requestId: c.get?.('requestId'), message: 'createStatsLogs failed', app_id, action, error: serializeError(error) })
    }
  }

  return backgroundTask(c, run())
}

export function createStatsDevices(c: Context, device: DeviceWithoutCreatedAt, collection: DeviceDataCollection = DEFAULT_DEVICE_DATA_COLLECTION) {
  // A late replay would stamp an old device state as the newest one.
  if (isStaleSnippetEdgeReplay(c))
    return Promise.resolve()
  const requestCountry = collection.country ? c.req.raw?.cf?.country : undefined
  const countryCode = collection.country
    ? normalizeDeviceCountryCode(typeof requestCountry === 'string' ? requestCountry : undefined)
    : null
  const deviceWithCountry = countryCode ? { ...device, country_code: countryCode } : { ...device, country_code: collection.country ? device.country_code : null }

  if (getRuntimeKey() === 'workerd' && c.env?.DEVICE_INFO)
    return backgroundTask(c, trackDevicesCF(c, deviceWithCountry))

  if (!canUseSupabaseFallback(c)) {
    logSkippedSupabaseWrite(c, 'trackDevicesSB')
    return Promise.resolve()
  }

  return backgroundTask(c, Promise.resolve(supabaseFallbacks!.trackDevicesSB(c, deviceWithCountry)))
}

export function sendStatsAndDevice(c: Context, device: DeviceWithoutCreatedAt, statsActions: StatsActions[], isFailedStat = false, collection?: DeviceDataCollection) {
  if (isAnswerOnly(c))
    return Promise.resolve([])
  const flags = collection ?? c.get('deviceDataCollection') ?? DEFAULT_DEVICE_DATA_COLLECTION
  const storedDevice = applyDeviceDataCollectionToDevice(device, flags) as DeviceWithoutCreatedAt
  const dimensions = getStatsLogDimensions(c, storedDevice, flags)
  const jobs = []
  statsActions.forEach(({ action, versionName, metadata, channel, uncountedFailure }) => {
    const actionDimensions = channel || uncountedFailure ? { ...dimensions, ...(channel ? { channel } : {}), ...(uncountedFailure ? { uncounted_failure: true } : {}) } : dimensions
    jobs.push(createStatsLogs(c, storedDevice.app_id, storedDevice.device_id, action, versionName ?? storedDevice.version_name, metadata, actionDimensions))
  })

  if (!isFailedStat)
    jobs.push(createStatsDevices(c, storedDevice, flags))

  return Promise.all(jobs)
}
