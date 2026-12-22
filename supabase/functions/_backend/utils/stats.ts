import type { Context } from 'hono'
import type { ExternalStatsLogAction, VersionUsageChannelFilterOptions } from './cloudflare.ts'
import type { DeviceDataCollection } from './deviceDataCollection.ts'
import type { MiddlewareKeyVariables } from './hono.ts'
import type { RlsPrincipal } from './pg_rls.ts'
import type { StatsLogDimensions, VersionAction } from './plugin_stats.ts'
import type { Database } from './supabase.types.ts'
import type { ChannelDevicePopulation } from './channel_impact_population.ts'
import type { ChannelDeviceOverrideIds, DeviceRes, DeviceWithoutCreatedAt, NativeActiveDevicesByPlatformRow, NativeVersionUsage, ReadDevicesParams, ReadDevicesResponse, ReadStatsInsightsParams, ReadStatsParams, StatsActions, StatsInsightAction, StatsInsightDaily, StatsInsightDevice, StatsInsightsResult, StatsInsightVersion, StatsMetadata, VersionCompareFilter, VersionUsage, VersionUsageChannel } from './types.ts'
import { getRuntimeKey } from 'hono/adapter'
import { isAppLogDebugDevice, markAppLogDebugDevice, resolveSingleDebugDeviceId } from '../plugin_runtime/utils/appLogDebugLease.ts'
import { readChannelDevicePopulationCF, readChannelDevicePopulationSB } from './channel_impact_population.ts'
import { analyticsEngineErrorPreview, CloudflareAnalyticsHttpError, countDevicesCF, countInstallSourcesCF, countUpdatesFromLogsCF, countUpdatesFromLogsExternalCF, getAppsFromCF, readBandwidthUsageCF, readDevicesCF, ReadDevicesIncompleteScanError, readDeviceUsageCF, readDeviceVersionCountsCF, readNativeActiveDevicesSummaryCF, readNativeDailyPlatformActiveCF, readNativeVersionUsageCF, readStatsCF, readStatsInsightsCF, readStatsVersionCF, trackDevicesCF } from './cloudflare.ts'
import { isDemoApp } from './demo.ts'
import { normalizeDeviceCountryCode } from './deviceComparison.ts'
import { applyDeviceDataCollectionToDevice, applyDeviceDataCollectionToLogDimensions, DEFAULT_DEVICE_DATA_COLLECTION } from './deviceDataCollection.ts'
import { quickError, simpleError } from './hono.ts'
import { cloudlog } from './logging.ts'
import { authPrincipal, withRlsContext } from './pg_rls.ts'
import { listDemoLogDevices } from './queries.generated.ts'
import {
  createStatsBandwidth as createStatsBandwidthCF,
  createStatsLogs as createStatsLogsCF,
  createStatsLogsExternal as createStatsLogsExternalCF,
  createStatsMau as createStatsMauCF,
  createStatsVersion as createStatsVersionCF,
  isDroppedStatsLogAction,
  normalizeStatsMetadata,
  onPremStats,
} from './plugin_stats.ts'
import { normalizeStatsInsightDate, normalizeStatsInsightNumber, sortStatsInsightTotals } from './statsInsights.ts'
import { countDevicesSB, countInstallSourcesSB, getAppsFromSB, readBandwidthUsageSB, readChannelDefaultPlatformsSB, readChannelDeviceOverrideIdsSB, readDevicesSB, readDeviceUsageSB, readDeviceVersionCountsSB, readNativeActiveDevicesSummarySB, readNativeDailyPlatformActiveSB, readNativeVersionUsageSB, readStatsInsightsSB, readStatsSB, readStatsVersionSB, trackBandwidthUsageSB, trackDevicesSB, trackDeviceUsageSB, trackLogsSB, trackMetaSB, trackVersionUsageSB } from './supabase.ts'
import { logSkippedSupabaseWrite, shouldSkipSupabaseStatsFallback } from './supabase_write_guard.ts'
import { DEFAULT_LIMIT } from './types.ts'
import { backgroundTask, getEnv, isInternalVersionName } from './utils.ts'

export type { StatsLogDimensions, VersionAction }
export { normalizeStatsMetadata, onPremStats }

export function createStatsMau(c: Context, device_id: string, app_id: string, org_id: string, platform: string, version_build?: string | null): Promise<void> {
  if (c.env.DEVICE_USAGE)
    return createStatsMauCF(c, device_id, app_id, org_id, platform, version_build)

  if (shouldSkipSupabaseStatsFallback(c)) {
    logSkippedSupabaseWrite(c, 'trackDeviceUsageSB')
    return Promise.resolve()
  }

  return Promise.resolve(trackDeviceUsageSB(c, device_id, app_id, org_id, platform, version_build)).then(() => undefined)
}

export function createStatsBandwidth(c: Context, device_id: string, app_id: string, file_size: number) {
  if (c.env.BANDWIDTH_USAGE)
    return createStatsBandwidthCF(c, device_id, app_id, file_size)

  cloudlog({ requestId: c.get('requestId'), message: 'createStatsBandwidth', device_id, app_id, file_size })
  if (file_size === 0)
    return
  if (shouldSkipSupabaseStatsFallback(c)) {
    logSkippedSupabaseWrite(c, 'trackBandwidthUsageSB')
    return Promise.resolve()
  }

  return backgroundTask(c, trackBandwidthUsageSB(c, device_id, app_id, file_size))
}

export function createStatsVersion(c: Context, version_name: string, app_id: string, action: VersionAction, channel?: VersionUsageChannel | string | null) {
  if (isInternalVersionName(version_name))
    return Promise.resolve()
  if (c.env.VERSION_USAGE)
    return createStatsVersionCF(c, version_name, app_id, action, channel)

  if (shouldSkipSupabaseStatsFallback(c)) {
    logSkippedSupabaseWrite(c, 'trackVersionUsageSB')
    return Promise.resolve()
  }

  return backgroundTask(c, trackVersionUsageSB(c, version_name, app_id, action, channel))
}

export function createStatsLogsExternal(c: Context, app_id: string, device_id: string, action: ExternalStatsLogAction, versionName?: string, metadata?: StatsMetadata, dimensions?: StatsLogDimensions) {
  if (c.env.APP_LOG_EXTERNAL)
    return createStatsLogsExternalCF(c, app_id, device_id, action, versionName, metadata, dimensions)

  const lowerDeviceId = device_id
  const finalVersionName = versionName && versionName !== '' ? versionName : 'unknown'
  const finalMetadata = normalizeStatsMetadata(metadata)
  if (shouldSkipSupabaseStatsFallback(c)) {
    logSkippedSupabaseWrite(c, 'trackLogsSB(external)')
    return Promise.resolve()
  }
  const supabaseAction: Database['public']['Enums']['stats_action'] = action === 'stats' ? 'get' : action
  return backgroundTask(c, trackLogsSB(c, app_id, lowerDeviceId, supabaseAction, finalVersionName, finalMetadata))
}

export async function createStatsLogs(c: Context, app_id: string, device_id: string, action: Database['public']['Enums']['stats_action'], versionName?: string, metadata?: StatsMetadata, dimensions?: StatsLogDimensions) {
  if (c.env.APP_LOG)
    return createStatsLogsCF(c, app_id, device_id, action, versionName, metadata, dimensions)

  if (isDroppedStatsLogAction(action, app_id, device_id, versionName, metadata?.attempt_id) && !(await isAppLogDebugDevice(c, app_id, device_id)))
    return

  const lowerDeviceId = device_id
  const finalVersionName = versionName && versionName !== '' ? versionName : 'unknown'
  const finalMetadata = normalizeStatsMetadata(metadata)
  if (shouldSkipSupabaseStatsFallback(c)) {
    logSkippedSupabaseWrite(c, 'trackLogsSB')
    return
  }
  return backgroundTask(c, trackLogsSB(c, app_id, lowerDeviceId, action, finalVersionName, finalMetadata))
}

interface CreateStatsDevicesOptions {
  includeRequestCountry?: boolean
  collection?: DeviceDataCollection
}

export function createStatsDevices(c: Context, device: DeviceWithoutCreatedAt, options: CreateStatsDevicesOptions = {}) {
  const collection = options.collection ?? DEFAULT_DEVICE_DATA_COLLECTION
  const requestCountry = options.includeRequestCountry === false || !collection.country ? undefined : c.req.raw?.cf?.country
  const countryCode = collection.country
    ? normalizeDeviceCountryCode(typeof requestCountry === 'string' ? requestCountry : undefined)
    : null
  const deviceWithCountry = countryCode ? { ...device, country_code: countryCode } : { ...device, country_code: collection.country ? device.country_code : null }

  // In Cloudflare Workers (workerd), prefer Analytics Engine when available.
  // For local Cloudflare testing, these bindings are typically absent, so we
  // must fall back to the Postgres/Supabase path or device state won't be
  // recorded and downstream APIs/tests will break.
  if (getRuntimeKey() === 'workerd' && c.env.DEVICE_INFO)
    return backgroundTask(c, trackDevicesCF(c, deviceWithCountry))

  if (shouldSkipSupabaseStatsFallback(c)) {
    logSkippedSupabaseWrite(c, 'trackDevicesSB')
    return Promise.resolve()
  }

  return backgroundTask(c, trackDevicesSB(c, deviceWithCountry))
}

export function sendStatsAndDevice(c: Context, device: DeviceWithoutCreatedAt, statsActions: StatsActions[], isFailedStat = false, collection?: DeviceDataCollection) {
  const flags = collection ?? c.get('deviceDataCollection') ?? DEFAULT_DEVICE_DATA_COLLECTION
  const storedDevice = applyDeviceDataCollectionToDevice(device, flags) as DeviceWithoutCreatedAt
  const requestCountry = flags.country ? c.req.raw?.cf?.country : undefined
  const countryCode = flags.country
    ? normalizeDeviceCountryCode(typeof requestCountry === 'string' ? requestCountry : storedDevice.country_code)
    : null
  const dimensions: StatsLogDimensions = applyDeviceDataCollectionToLogDimensions({
    platform: storedDevice.platform,
    country_code: countryCode,
    plugin_version: storedDevice.plugin_version,
  }, flags)
  const jobs = []
  statsActions.forEach(({ action, versionName, metadata }) => {
    jobs.push(createStatsLogs(c, storedDevice.app_id, storedDevice.device_id, action, versionName ?? storedDevice.version_name, metadata, dimensions))
  })

  if (!isFailedStat)
    jobs.push(createStatsDevices(c, storedDevice, { collection: flags }))

  return Promise.all(jobs)
}

/** Records a bundle storage event; `at` is when it happened (defaults to now, capped at now). */
export function createStatsMeta(c: Context, app_id: string, version_id: number, size: number, at?: string | null) {
  if (size === 0)
    return { error: 'size is 0' }
  cloudlog({ requestId: c.get('requestId'), message: 'createStatsMeta', app_id, version_id, size, at })
  if (shouldSkipSupabaseStatsFallback(c)) {
    logSkippedSupabaseWrite(c, 'trackMetaSB')
    return { error: 'supabase_write_forbidden' }
  }
  return trackMetaSB(c, app_id, version_id, size, at)
}

export function readStatsMau(c: Context, app_id: string, start_date: string, end_date: string) {
  if (!c.env.DEVICE_USAGE)
    return readDeviceUsageSB(c, app_id, start_date, end_date)
  assertAnalyticsEngineReadConfig(c, 'device usage')
  // Throw on read errors like bandwidth: an empty result would upsert nothing and
  // leave billed MAU silently stale instead of letting the cron retry.
  return readDeviceUsageCF(c, app_id, start_date, end_date, { throwOnError: true }).then(res => res.map(({ org_id: _org_id, ...rest }) => rest))
}

export function readStatsBandwidth(c: Context, app_id: string, start_date: string, end_date: string) {
  if (!c.env.BANDWIDTH_USAGE)
    return readBandwidthUsageSB(c, app_id, start_date, end_date)
  assertAnalyticsEngineReadConfig(c, 'bandwidth usage')
  return readBandwidthUsageCF(c, app_id, start_date, end_date, { throwOnError: true })
}

export function readStatsVersion(c: Context, app_id: string, start_date: string, end_date: string, channel?: VersionUsageChannel | string, options: VersionUsageChannelFilterOptions = {}): Promise<VersionUsage[]> {
  // The Postgres fallback (on-prem/local) only matches rows recorded with the channel.
  if (!c.env.VERSION_USAGE)
    return readStatsVersionSB(c, app_id, start_date, end_date, channel, options)
  if (options.throwOnError)
    assertAnalyticsEngineReadConfig(c, 'version usage')
  return readStatsVersionCF(c, app_id, start_date, end_date, channel, options)
}

export function readNativeVersionUsage(c: Context, app_id: string, start_date: string, end_date: string, principal: RlsPrincipal): Promise<NativeVersionUsage[]> {
  if (!c.env.DEVICE_USAGE)
    return readNativeVersionUsageSB(c, app_id, start_date, end_date, principal)
  return readNativeVersionUsageCF(c, app_id, start_date, end_date)
}

export function readNativeActiveDevicesSummary(
  c: Context,
  app_id: string,
  start_date: string,
  end_date: string,
  principal: RlsPrincipal,
): Promise<NativeActiveDevicesByPlatformRow[]> {
  if (!c.env.DEVICE_USAGE)
    return readNativeActiveDevicesSummarySB(c, app_id, start_date, end_date, principal)
  return readNativeActiveDevicesSummaryCF(c, app_id, start_date, end_date)
}

export function readNativeDailyPlatformActive(
  c: Context,
  app_id: string,
  start_date: string,
  end_date: string,
  principal: RlsPrincipal,
): Promise<Array<{ date: string, platform: string, devices: number }>> {
  if (!c.env.DEVICE_USAGE)
    return readNativeDailyPlatformActiveSB(c, app_id, start_date, end_date, principal)
  return readNativeDailyPlatformActiveCF(c, app_id, start_date, end_date)
}
function hasAnalyticsEngineReadConfig(c: Context): boolean {
  const token = getEnv(c, 'CF_ANALYTICS_TOKEN')
  const accountId = getEnv(c, 'CF_ACCOUNT_ANALYTICS_ID')
  return Boolean(token && accountId)
}

function shouldUseAnalyticsEngine(c: Context): boolean {
  if (getRuntimeKey() !== 'workerd' || !c.env.DEVICE_INFO)
    return false
  // Analytics reads require API access; fall back to Supabase when tokens are missing.
  return hasAnalyticsEngineReadConfig(c)
}

function assertAnalyticsEngineReadConfig(c: Context, metricName: string): void {
  if (!hasAnalyticsEngineReadConfig(c)) {
    throw simpleError('analytics_engine_unavailable', `Cannot read ${metricName} without Analytics Engine read configuration`)
  }
}

/**
 * Device counts per version. With a channel, devices are scoped by effective
 * channel: the reported default_channel (devices reporting none count on the
 * public default channel of their platform), adjusted by channel_devices
 * overrides (forced into this channel are added, forced elsewhere are removed).
 */
export async function readDeviceVersionCounts(c: Context, app_id: string, channel?: VersionUsageChannel | string): Promise<Record<string, number>> {
  const channelName = (typeof channel === 'string' ? channel : channel?.name) || undefined
  let overrides: ChannelDeviceOverrideIds | undefined
  if (channel && channelName) {
    const [deviceOverrides, defaultForPlatforms] = await Promise.all([
      readChannelDeviceOverrideIdsSB(c, app_id, channel),
      readChannelDefaultPlatformsSB(c, app_id, channel),
    ])
    overrides = { into: deviceOverrides?.into ?? [], elsewhere: deviceOverrides?.elsewhere ?? [], defaultForPlatforms }
  }
  if (!shouldUseAnalyticsEngine(c))
    return readDeviceVersionCountsSB(c, app_id, channelName, overrides)
  return readDeviceVersionCountsCF(c, app_id, channelName, overrides)
}

/**
 * Device setups of the effective channel (same scope as readDeviceVersionCounts),
 * active in the last CHANNEL_IMPACT_WINDOW_DAYS days. Used by the channel impact preview.
 */
export async function readChannelDevicePopulation(c: Context, app_id: string, channel: VersionUsageChannel & { name: string }): Promise<ChannelDevicePopulation> {
  const [deviceOverrides, defaultForPlatforms] = await Promise.all([
    readChannelDeviceOverrideIdsSB(c, app_id, channel),
    // A failed lookup must not read as "default for no platform": devices that
    // report no channel would be dropped and the smaller population cached.
    readChannelDefaultPlatformsSB(c, app_id, channel, { throwOnError: true }),
  ])
  // A failed override lookup must not read as "no overrides": forced devices
  // would be missed and the wrong population cached.
  if (!deviceOverrides)
    throw new Error('channel_devices overrides unavailable')
  const overrides: ChannelDeviceOverrideIds = { into: deviceOverrides.into, elsewhere: deviceOverrides.elsewhere, defaultForPlatforms }
  const population = shouldUseAnalyticsEngine(c)
    ? await readChannelDevicePopulationCF(c, app_id, channel.name, overrides)
    : await readChannelDevicePopulationSB(c, app_id, channel.name, overrides)
  return { ...population, overrides_truncated: !!deviceOverrides.truncated }
}

/**
 * Demo log entry type matching both Cloudflare and Supabase response formats.
 */
interface DemoLogEntry {
  app_id: string
  device_id: string
  action: string
  version_name: string
  created_at: string
}

/**
 * Parse a date value that may be in milliseconds (number) or ISO string format.
 * @param value - Date value as string (ms timestamp or ISO format)
 * @returns Parsed timestamp in milliseconds, or undefined if invalid
 */
function parseDateMs(value?: string): number | undefined {
  if (!value)
    return undefined
  const asNumber = Number(value)
  if (Number.isFinite(asNumber))
    return asNumber
  const parsed = Date.parse(value)
  return Number.isNaN(parsed) ? undefined : parsed
}

/**
 * Generate fake log entries for demo apps.
 * Creates realistic-looking logs within the requested time range.
 * @param c - Hono context
 * @param params - Stats query parameters
 * @returns Array of demo log entries
 */
async function generateDemoLogs(c: Context, params: ReadStatsParams): Promise<DemoLogEntry[]> {
  // Use authenticated client to respect RLS policies
  const auth = c.get('auth')
  if (!auth)
    return []
  const principal = authPrincipal(c, auth)

  // Get the demo devices for this app
  const devices = await withRlsContext(c, principal, client => listDemoLogDevices.run(client, { appId: params.app_id })).catch(() => null)

  if (!devices || devices.length === 0) {
    return []
  }

  // Demo version progression over time
  const demoVersions = ['1.0.0', '1.0.1', '1.1.0', '1.1.1', '1.2.0']

  // Demo action sequences that simulate realistic app behavior
  const actionSequences = [
    // Normal update flow
    ['get', 'download_10', 'download_50', 'download_complete', 'set'],
    // Quick update
    ['get', 'download_complete', 'set'],
    // App lifecycle events
    ['app_moved_to_background', 'app_moved_to_foreground', 'get'],
    // No update needed
    ['get', 'noNew'],
    // Channel check
    ['getChannel', 'get', 'download_complete', 'set'],
    // Ping
    ['ping'],
  ]

  // Parse time range - supports both millisecond timestamps and ISO strings
  const parsedEnd = parseDateMs(params.end_date) ?? Date.now()
  const parsedStart = parseDateMs(params.start_date) ?? parsedEnd - 60 * 60 * 1000 // Default 1 hour
  // Normalize range in case start/end are reversed
  const rangeStart = Math.min(parsedStart, parsedEnd)
  const rangeEnd = Math.max(parsedStart, parsedEnd)

  // Generate logs within the time range
  const logs: DemoLogEntry[] = []
  const timeSpan = Math.max(0, rangeEnd - rangeStart)
  const numSequences = Math.min(20, Math.max(5, Math.floor(timeSpan / (5 * 60 * 1000)))) // One sequence every ~5 minutes

  for (let i = 0; i < numSequences; i++) {
    const device = devices[i % devices.length]
    const sequence = actionSequences[i % actionSequences.length]
    // Use the device's current version or pick from demo versions
    const versionName = (device.version as any)?.name || demoVersions[i % demoVersions.length]

    // Calculate base time for this sequence
    const sequenceStartTime = rangeStart + (timeSpan * i / numSequences)

    // Add logs for each action in the sequence
    for (let j = 0; j < sequence.length; j++) {
      const action = sequence[j]

      // Apply action filter if provided
      if (params.actions && params.actions.length > 0 && !params.actions.includes(action)) {
        continue
      }

      // Apply device filter if provided
      if (params.deviceIds && params.deviceIds.length > 0 && !params.deviceIds.includes(device.device_id)) {
        continue
      }

      // Apply search filter if provided
      if (params.search) {
        const searchLower = params.search.toLowerCase()
        if (!device.device_id.toLowerCase().includes(searchLower) && !versionName.toLowerCase().includes(searchLower)) {
          continue
        }
      }

      if (params.version_name && versionName !== params.version_name)
        continue

      const logTime = new Date(sequenceStartTime + (j * 1000)) // 1 second between actions in sequence

      logs.push({
        app_id: params.app_id,
        device_id: device.device_id,
        action,
        version_name: versionName,
        created_at: logTime.toISOString(),
      })
    }
  }

  // Sort by created_at descending (most recent first)
  logs.sort((a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime())

  // Apply limit (use ?? to respect explicit 0)
  const limit = params.limit ?? 50
  return logs.slice(0, limit)
}

export async function readStats(c: Context<MiddlewareKeyVariables>, params: ReadStatsParams, includeDemoLogs = true) {
  // For demo apps, generate fake logs instead of querying real data
  if (includeDemoLogs && await isDemoApp(c, params.app_id)) {
    return generateDemoLogs(c, params)
  }

  const debugDeviceId = resolveSingleDebugDeviceId(params)
  if (debugDeviceId)
    await backgroundTask(c, markAppLogDebugDevice(c, params.app_id, debugDeviceId))

  if (!c.env.APP_LOG)
    return readStatsSB(c, params)
  return readStatsCF(c, params)
}

interface StatsInsightSourceRow {
  action: string
  device_id: string
  version_name: string
  created_at: string
}

export function buildStatsInsightsFromRows(rows: StatsInsightSourceRow[]): StatsInsightsResult {
  const actionMap = new Map<string, StatsInsightAction & { devices: Set<string>, versions: Set<string> }>()
  const dailyMap = new Map<string, StatsInsightDaily>()
  const versionMap = new Map<string, StatsInsightVersion>()
  const deviceMap = new Map<string, StatsInsightDevice>()
  const allDevices = new Set<string>()

  rows.forEach((row) => {
    const action = row.action || 'unknown'
    const deviceId = row.device_id || ''
    const versionName = row.version_name || 'unknown'
    const createdAt = normalizeStatsInsightDate(row.created_at)
    allDevices.add(deviceId)

    const actionEntry = actionMap.get(action) ?? {
      action,
      total: 0,
      device_count: 0,
      version_count: 0,
      first_seen: createdAt,
      last_seen: createdAt,
      latest_version_name: versionName,
      latest_device_id: deviceId,
      devices: new Set<string>(),
      versions: new Set<string>(),
    }
    actionEntry.total += 1
    actionEntry.devices.add(deviceId)
    actionEntry.versions.add(versionName)
    if (createdAt && (!actionEntry.first_seen || createdAt < actionEntry.first_seen))
      actionEntry.first_seen = createdAt
    if (createdAt && (!actionEntry.last_seen || createdAt > actionEntry.last_seen)) {
      actionEntry.last_seen = createdAt
      actionEntry.latest_version_name = versionName
      actionEntry.latest_device_id = deviceId
    }
    actionMap.set(action, actionEntry)

    if (createdAt) {
      const date = createdAt.slice(0, 10)
      const dailyKey = `${date}:${action}`
      const dailyEntry = dailyMap.get(dailyKey) ?? { date, action, total: 0 }
      dailyEntry.total += 1
      dailyMap.set(dailyKey, dailyEntry)
    }

    const versionKey = `${action}:${versionName}`
    const versionEntry = versionMap.get(versionKey) ?? { action, version_name: versionName, total: 0, device_count: 0, last_seen: createdAt }
    versionEntry.total += 1
    if (createdAt && (!versionEntry.last_seen || createdAt > versionEntry.last_seen))
      versionEntry.last_seen = createdAt
    versionMap.set(versionKey, versionEntry)

    const deviceKey = `${action}:${deviceId}`
    const deviceEntry = deviceMap.get(deviceKey) ?? { action, device_id: deviceId, total: 0, version_name: versionName, last_seen: createdAt }
    deviceEntry.total += 1
    if (createdAt && (!deviceEntry.last_seen || createdAt > deviceEntry.last_seen)) {
      deviceEntry.last_seen = createdAt
      deviceEntry.version_name = versionName
    }
    deviceMap.set(deviceKey, deviceEntry)
  })

  const versionDeviceSets = new Map<string, Set<string>>()
  rows.forEach((row) => {
    const key = `${row.action || 'unknown'}:${row.version_name || 'unknown'}`
    const devices = versionDeviceSets.get(key) ?? new Set<string>()
    devices.add(row.device_id || '')
    versionDeviceSets.set(key, devices)
  })

  const actions = sortStatsInsightTotals([...actionMap.values()].map(({ devices, versions, ...entry }) => ({
    ...entry,
    total: normalizeStatsInsightNumber(entry.total),
    device_count: devices.size,
    version_count: versions.size,
  })), 20)

  const versions = sortStatsInsightTotals([...versionMap.entries()].map(([key, entry]) => ({
    ...entry,
    total: normalizeStatsInsightNumber(entry.total),
    device_count: versionDeviceSets.get(key)?.size ?? 0,
  })), 30)

  const devices = sortStatsInsightTotals([...deviceMap.values()].map(entry => ({
    ...entry,
    total: normalizeStatsInsightNumber(entry.total),
  })), 30)

  return {
    summary: {
      total: rows.length,
      device_count: allDevices.size,
      action_count: actionMap.size,
    },
    actions,
    daily: [...dailyMap.values()].sort((left, right) => left.date.localeCompare(right.date) || right.total - left.total),
    versions,
    devices,
  }
}

export async function readStatsInsights(c: Context<MiddlewareKeyVariables>, params: ReadStatsInsightsParams) {
  if (await isDemoApp(c, params.app_id)) {
    const demoLogs = await generateDemoLogs(c, { ...params, limit: 10_000 })
    return buildStatsInsightsFromRows(demoLogs)
  }

  if (!c.env.APP_LOG)
    return readStatsInsightsSB(c, params)
  return readStatsInsightsCF(c, params)
}

function devicesAnalyticsMoreInfo(error: unknown, app_id: string): Record<string, unknown> {
  const moreInfo: Record<string, unknown> = { app_id }
  // Only Analytics Engine failures expose upstream details to the client. Other errors (for
  // example Postgres fallback failures) stay in backend telemetry via the error cause.
  if (error instanceof CloudflareAnalyticsHttpError) {
    moreInfo.upstreamStatus = error.status
    moreInfo.upstreamErrorName = error.name
    moreInfo.upstreamError = analyticsEngineErrorPreview(error)
    if (error.status === 429)
      moreInfo.retryAfterSeconds = Math.max(1, error.retryAfterSeconds ?? 1)
  }
  return moreInfo
}

// Upstream credential, configuration or timeout failures are server-side problems, not a bad client query.
const DEVICES_ANALYTICS_SERVER_SIDE_4XX = new Set([401, 403, 408])

function throwDevicesAnalyticsError(error: unknown, kind: 'load' | 'count', app_id: string): never {
  const errorCode = kind === 'load' ? 'cannot_load_devices' : 'cannot_count_devices'
  const message = kind === 'load' ? 'Cannot load devices' : 'Cannot count devices'
  const moreInfo = devicesAnalyticsMoreInfo(error, app_id)
  if (error instanceof CloudflareAnalyticsHttpError) {
    if (error.status === 429)
      throw quickError(429, errorCode, message, moreInfo, error)
    if (error.status >= 400 && error.status < 500 && !DEVICES_ANALYTICS_SERVER_SIDE_4XX.has(error.status))
      throw quickError(400, 'invalid_devices_query', 'Invalid devices query', moreInfo, error)
  }
  throw quickError(503, errorCode, message, moreInfo, error)
}

export async function countDevices(
  c: Context,
  app_id: string,
  customIdMode: boolean,
  deviceIds: string[] = [],
  versionName?: string | string[],
  search?: string,
  options?: {
    platform?: Database['public']['Enums']['platform_os']
    defaultChannel?: string
    updatedAt?: { gt?: string, lte?: string }
    osVersionCompare?: VersionCompareFilter
    versionNameCompare?: VersionCompareFilter
  },
) {
  const trimmedSearch = search?.trim()
  if (!shouldUseAnalyticsEngine(c))
    return countDevicesSB(c, app_id, customIdMode, deviceIds, versionName, trimmedSearch, options)
  try {
    return await countDevicesCF(c, app_id, customIdMode, deviceIds, versionName, trimmedSearch, options)
  }
  catch (error) {
    throwDevicesAnalyticsError(error, 'count', app_id)
  }
}

export function countInstallSources(c: Context, app_id: string) {
  if (getRuntimeKey() === 'workerd' && c.env.DEVICE_INFO && !shouldUseAnalyticsEngine(c)) {
    throw simpleError('analytics_engine_unavailable', 'Cannot count install sources without Analytics Engine read configuration')
  }

  if (shouldUseAnalyticsEngine(c))
    return countInstallSourcesCF(c, app_id)
  return countInstallSourcesSB(c, app_id)
}

export async function readDevices(c: Context, params: ReadDevicesParams, customIdMode: boolean, options?: { requireCompletePage?: boolean }): Promise<ReadDevicesResponse> {
  let results: DeviceRes[]
  // Use Analytics Engine DEVICE_INFO when available in Cloudflare Workers.
  // In local Cloudflare testing these bindings are often absent, so fall back
  // to the Postgres/Supabase path.
  try {
    if (shouldUseAnalyticsEngine(c))
      results = await readDevicesCF(c, params, customIdMode)
    else
      results = await readDevicesSB(c, params, customIdMode)
  }
  catch (error) {
    // Exports discard cursors, and a raw scan cursor cannot encode an unfinished offset.
    if (!options?.requireCompletePage && !params.offset && error instanceof ReadDevicesIncompleteScanError) {
      const limit = params.limit ?? DEFAULT_LIMIT
      const data = error.devices.slice(0, limit)
      return {
        data,
        nextCursor: error.scanCursor,
        hasMore: true,
      }
    }
    throwDevicesAnalyticsError(error, 'load', params.app_id)
  }

  const limit = params.limit ?? DEFAULT_LIMIT
  const hasMore = results.length > limit
  const data = hasMore ? results.slice(0, limit) : results

  // Build next cursor from last item
  let nextCursor: string | undefined
  if (hasMore && data.length > 0) {
    const lastItem = data.at(-1)!
    nextCursor = `${lastItem.updated_at}|${lastItem.device_id}`
  }

  return { data, nextCursor, hasMore }
}

export async function countAllApps(c: Context, referenceDate?: Date): Promise<number> {
  const [cloudflareApps, supabaseApps] = await Promise.all([
    getAppsFromCF(c, referenceDate),
    getAppsFromSB(c, referenceDate),
  ])

  const allApps = [...new Set([...cloudflareApps, ...supabaseApps])]
  return allApps.length
}

export async function countAllUpdates(c: Context, referenceDate?: Date): Promise<number> {
  const logsCount = await countUpdatesFromLogsCF(c, referenceDate)

  return logsCount
}

export async function countAllUpdatesExternal(c: Context, referenceDate?: Date): Promise<number> {
  const externalCount = await countUpdatesFromLogsExternalCF(c, referenceDate)
  return externalCount
}
