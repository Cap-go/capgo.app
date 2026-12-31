import type { Dayjs } from 'dayjs'
import type { Context } from 'hono'
import type { UpdateDeliveryTimingEventCF } from '../utils/cloudflare.ts'
import type { MiddlewareKeyVariables } from '../utils/hono.ts'
import dayjs from 'dayjs'
import utc from 'dayjs/plugin/utc.js'
import { HTTPException } from 'hono/http-exception'
import { Hono } from 'hono/tiny'
import { parseStatsDurationMs, readDevicePlatformChannelByIdsCF, readNativeObserveIssueSummaryCF, readNativeObservePluginVersionsCF, readUpdateDeliveryTimingEventsCF, resolveUpdateDeliveryTimingDurationMs } from '../utils/cloudflare.ts'
import { parseBody, simpleError, useCors } from '../utils/hono.ts'
import { middlewareAuth } from '../utils/hono_jwt.ts'
import { cloudlog } from '../utils/logging.ts'
import { closeClient, getPgClient, logPgError } from '../utils/pg.ts'
import { checkPermission, getDeniedChannelIdsForPermission } from '../utils/rbac.ts'
import { getRollingStatsPeriod } from '../utils/statsPeriod.ts'
import {
  getNativeObserveActionStats,
  getNativeObserveDailyStats,
  getNativeObserveOverviewStats,
  getNativeObservePluginVersions,
  getNativeObserveVersionPlatformChannelStats,
  getNativeObserveVersionPlatformStats,
  getNativeObserveVersionStats,
  listNativeObserveReleaseMarkers,
} from './queries.generated.ts'
import { orgBillingGate } from '../utils/org_billing_gate.ts'

dayjs.extend(utc)

const supportedPeriodDays = [1, 3, 7, 30] as const
type NativeObservePeriodDays = typeof supportedPeriodDays[number]
type NativeObserveView = 'global' | 'plugins' | 'issues'
type NativeObserveVersionGroup = 'version' | 'version_platform' | 'version_platform_channel'

interface NativeObserveStatsRequest {
  app_id: string
  days?: number
  view?: NativeObserveView
  version_group?: NativeObserveVersionGroup
}

interface NativeObserveMetricRow {
  day?: string | null
  action: string
  events: number | string
  devices: number | string
  p50_ms: number | string | null
  p90_ms: number | string | null
  p99_ms: number | string | null
}

interface NativeObserveVersionRow {
  version_name: string
  platform?: string | null
  channel_name?: string | null
  events: number | string
  devices: number | string
  issue_count: number | string
  affected_devices: number | string
  launch_p90_ms: number | string | null
  webview_load_p90_ms: number | string | null
}

interface NativeObservePluginVersionRow {
  plugin_version: string
  devices: number | string
  total_devices: number | string
}

interface NativeObserveOverviewRow {
  events: number | string
  devices: number | string
  issue_count: number | string
  affected_devices: number | string
  launch_timeout_count: number | string
  launch_p50_ms: number | string | null
  launch_p90_ms: number | string | null
  webview_load_p50_ms: number | string | null
  webview_load_p90_ms: number | string | null
}

interface NativeObserveReleaseMarker {
  version_name: string
  channel_name: string
  deployed_at: string
}

interface NativeObserveEventSample {
  day: string
  action: string
  version_name: string
  device_id: string
  duration_ms: number | null
  /** How many original events this stored point stands for. Unsampled rows are 1. */
  weight?: number
  platform?: string
  channel_name?: string
}

type NativeObserveNumericValue = number | string | null | undefined

interface BuildNativeObserveResponseInput {
  labels: string[]
  days: NativeObservePeriodDays
  start: string
  end: string
  versionGroup: NativeObserveVersionGroup
  dailyRows: NativeObserveMetricRow[]
  actionRows: NativeObserveMetricRow[]
  versionRows: NativeObserveVersionRow[]
  overviewRow: NativeObserveOverviewRow | undefined
  releaseMarkers: NativeObserveReleaseMarker[]
}

export const nativeObserveActions = [
  'app_crash',
  'app_crash_native',
  'app_anr',
  'app_killed_low_memory',
  'app_killed_excessive_resource_usage',
  'app_initialization_failure',
  'app_memory_warning',
  'app_launch_start',
  'app_launch_ready',
  'app_launch_timeout',
  'webview_javascript_error',
  'webview_unhandled_rejection',
  'webview_resource_error',
  'webview_security_policy_violation',
  'webview_unclean_restart',
  'webview_render_process_gone',
  'webview_content_process_terminated',
  'webview_dom_content_loaded',
  'webview_page_loaded',
  'app_nav',
  'os_version_changed',
  'native_app_version_changed',
] as const

export const issueActions = [
  'app_crash',
  'app_crash_native',
  'app_anr',
  'app_killed_low_memory',
  'app_killed_excessive_resource_usage',
  'app_initialization_failure',
  'app_memory_warning',
  'app_launch_timeout',
  'webview_javascript_error',
  'webview_unhandled_rejection',
  'webview_resource_error',
  'webview_security_policy_violation',
  'webview_unclean_restart',
  'webview_render_process_gone',
  'webview_content_process_terminated',
] as const

const issueActionSet = new Set<string>(issueActions)
const launchReadyAction = 'app_launch_ready'
const webviewPageLoadedAction = 'webview_page_loaded'

function normalizeNativeObservePeriodDays(days: number | undefined = 7): NativeObservePeriodDays | null {
  if (!Number.isInteger(days) || !supportedPeriodDays.includes(days as NativeObservePeriodDays))
    return null

  return days as NativeObservePeriodDays
}

function normalizeNativeObserveView(value: unknown): NativeObserveView | null {
  if (value === undefined || value === 'global')
    return 'global'
  if (value === 'plugins' || value === 'issues')
    return value
  return null
}

function normalizeNativeObserveVersionGroup(value: unknown): NativeObserveVersionGroup | null {
  if (value === undefined || value === 'version')
    return 'version'
  if (value === 'version_platform' || value === 'version_platform_channel')
    return value
  return null
}

function needsVersionDeviceDimensions(versionGroup: NativeObserveVersionGroup) {
  return versionGroup !== 'version'
}

function versionGroupBucketKey(
  versionGroup: NativeObserveVersionGroup,
  versionName: string,
  platform = 'unknown',
  channelName = 'unknown',
) {
  if (versionGroup === 'version')
    return versionName
  if (versionGroup === 'version_platform')
    return `${versionName}\0${platform}`
  return `${versionName}\0${platform}\0${channelName}`
}
function generateDateLabels(from: Date, to: Date) {
  const start = dayjs(from).utc().startOf('day')
  const end = dayjs(to).utc().startOf('day')
  if (start.isAfter(end))
    return [] as string[]

  const labels: string[] = []
  let cursor = start
  while (cursor.isBefore(end) || cursor.isSame(end)) {
    labels.push(cursor.format('YYYY-MM-DD'))
    cursor = cursor.add(1, 'day')
  }

  return labels
}

function toCount(value: NativeObserveNumericValue) {
  const numeric = Number(value ?? 0)
  return Number.isFinite(numeric) ? Math.max(0, Math.round(numeric)) : 0
}

function toMetric(value: NativeObserveNumericValue, decimals = 0) {
  const numeric = Number(value)
  if (!Number.isFinite(numeric))
    return null

  const factor = 10 ** decimals
  return Math.round(numeric * factor) / factor
}

function createSeries(length: number): number[] {
  return Array.from<number>({ length }).fill(0)
}

function setMetric(series: Array<number | null>, index: number, value: NativeObserveNumericValue) {
  const metric = toMetric(value)
  if (metric !== null)
    series[index] = metric
}

function parseMetaDurationMs(metadata: Record<string, string> | null | undefined): number | null {
  return parseStatsDurationMs(metadata)
}

interface WeightedDuration {
  value: number
  weight: number
}

function durationAt(sorted: WeightedDuration[], index: number) {
  let cursor = 0
  for (const sample of sorted) {
    const end = cursor + sample.weight
    if (index < end)
      return sample.value
    cursor = end
  }
  return sorted[sorted.length - 1]!.value
}

// Same interpolation as percentile_cont, with each stored row repeated by its sample weight.
function percentileContWeighted(samples: WeightedDuration[], q: number): number | null {
  if (!samples.length)
    return null
  const sorted = [...samples].sort((a, b) => a.value - b.value)
  const total = sorted.reduce((sum, sample) => sum + sample.weight, 0)
  if (total <= 0)
    return null
  if (total === 1)
    return sorted[0]!.value
  const index = (total - 1) * q
  const lower = Math.floor(index)
  const upper = Math.ceil(index)
  const lowerValue = durationAt(sorted, lower)
  if (lower === upper)
    return lowerValue
  const fraction = index - lower
  return lowerValue * (1 - fraction) + durationAt(sorted, upper) * fraction
}

// Cap duration samples kept for percentiles so one busy app cannot pin unbounded arrays.
const MAX_DURATION_SAMPLES = 10_000

function pushDurationSample(target: WeightedDuration[], value: number, weight = 1) {
  // Keep the first N stored rows. The weight stays on the row so a sampled
  // point still counts as several original loads next to unsampled history.
  if (target.length < MAX_DURATION_SAMPLES)
    target.push({ value, weight: weight >= 1 ? weight : 1 })
}

function metricFromDurations(durations: WeightedDuration[]): Pick<NativeObserveMetricRow, 'p50_ms' | 'p90_ms' | 'p99_ms'> {
  return {
    p50_ms: percentileContWeighted(durations, 0.5),
    p90_ms: percentileContWeighted(durations, 0.9),
    p99_ms: percentileContWeighted(durations, 0.99),
  }
}

function observeSampleWeight(sample: NativeObserveEventSample) {
  const weight = sample.weight
  if (typeof weight !== 'number' || !Number.isFinite(weight) || weight < 1)
    return 1
  return Math.round(weight)
}

function toNativeObserveEventSamples(events: UpdateDeliveryTimingEventCF[]): NativeObserveEventSample[] {
  const samples: NativeObserveEventSample[] = []
  for (const event of events) {
    const createdAtMs = Date.parse(event.created_at)
    if (!Number.isFinite(createdAtMs))
      continue
    const rawWeight = event.sample_weight
    samples.push({
      day: new Date(createdAtMs).toISOString().slice(0, 10),
      action: event.action,
      version_name: event.version_name || 'unknown',
      device_id: event.device_id,
      duration_ms: resolveUpdateDeliveryTimingDurationMs(event),
      weight: typeof rawWeight === 'number' && rawWeight >= 1 ? rawWeight : 1,
    })
  }
  return samples
}

type CohortDevices = Map<string, number>

function emptyCohort(): CohortDevices {
  return new Map()
}

/**
 * Record a device in a cohort bucket using its smallest observed sample weight.
 * Because higher-rate cohorts (`1-in-10`) are strict hash-prefix subsets of
 * lower-rate cohorts (`1-in-5`) and unsampled rows (`1`), taking `min` per
 * device gives an unbiased population estimate across mixed 1x/5x/10x actions.
 */
function noteCohortDevice(cohort: CohortDevices, deviceId: string, weight: number) {
  const normalized = Math.max(weight, 1)
  const existing = cohort.get(deviceId)
  if (existing === undefined || normalized < existing)
    cohort.set(deviceId, normalized)
}

function cohortDeviceCount(cohort: CohortDevices) {
  let estimated = 0
  for (const weight of cohort.values())
    estimated += weight
  return estimated
}

interface NativeObserveVersionBucket {
  version_name: string
  platform: string | null
  channel_name: string | null
  devices: CohortDevices
  issueDevices: CohortDevices
  events: number
  issueCount: number
  launchDurations: WeightedDuration[]
  webviewDurations: WeightedDuration[]
}

interface NativeObserveAggregateState {
  dailyMap: Map<string, NativeObserveMetricBucket>
  actionMap: Map<string, NativeObserveMetricBucket>
  versionMap: Map<string, NativeObserveVersionBucket>
  versionGroup: NativeObserveVersionGroup
  allDevices: CohortDevices
  issueDevices: CohortDevices
  issueCount: number
  launchTimeoutCount: number
  launchDurations: WeightedDuration[]
  webviewDurations: WeightedDuration[]
  /** Stored rows read. The 100k cap counts these, not the weighted event total. */
  rowsRead: number
  /** Event total after multiplying each stored point by its sample weight. */
  events: number
}

function createNativeObserveAggregateState(
  versionGroup: NativeObserveVersionGroup = 'version',
): NativeObserveAggregateState {
  return {
    dailyMap: new Map(),
    actionMap: new Map(),
    versionMap: new Map(),
    versionGroup,
    allDevices: emptyCohort(),
    issueDevices: emptyCohort(),
    issueCount: 0,
    launchTimeoutCount: 0,
    launchDurations: [],
    webviewDurations: [],
    rowsRead: 0,
    events: 0,
  }
}

interface NativeObserveMetricBucket { events: number, devices: CohortDevices, durations: WeightedDuration[] }
function bumpMetricBucket(
  map: Map<string, NativeObserveMetricBucket>,
  key: string,
  deviceId: string,
  durationMs: number | null,
  weight: number,
) {
  const bucket = map.get(key) ?? { events: 0, devices: emptyCohort(), durations: [] }
  bucket.events += weight
  noteCohortDevice(bucket.devices, deviceId, weight)
  if (durationMs !== null)
    pushDurationSample(bucket.durations, durationMs, weight)
  map.set(key, bucket)
}

function pushTimedActionDuration(action: string, durationMs: number | null, weight: number, launch: WeightedDuration[], webview: WeightedDuration[]) {
  if (durationMs === null)
    return
  if (action === launchReadyAction)
    pushDurationSample(launch, durationMs, weight)
  else if (action === webviewPageLoadedAction)
    pushDurationSample(webview, durationMs, weight)
}

function foldOverviewCounters(state: NativeObserveAggregateState, sample: NativeObserveEventSample) {
  const weight = observeSampleWeight(sample)
  state.rowsRead += 1
  state.events += weight
  noteCohortDevice(state.allDevices, sample.device_id, weight)
  if (issueActionSet.has(sample.action)) {
    state.issueCount += weight
    noteCohortDevice(state.issueDevices, sample.device_id, weight)
  }
  if (sample.action === 'app_launch_timeout')
    state.launchTimeoutCount += weight
  pushTimedActionDuration(sample.action, sample.duration_ms, weight, state.launchDurations, state.webviewDurations)
}

function foldVersionBucket(state: NativeObserveAggregateState, sample: NativeObserveEventSample) {
  const platform = needsVersionDeviceDimensions(state.versionGroup)
    ? (sample.platform || 'unknown')
    : null
  const channelName = state.versionGroup === 'version_platform_channel'
    ? (sample.channel_name || 'unknown')
    : null
  const key = versionGroupBucketKey(
    state.versionGroup,
    sample.version_name,
    platform ?? 'unknown',
    channelName ?? 'unknown',
  )
  const version = state.versionMap.get(key) ?? {
    version_name: sample.version_name,
    platform,
    channel_name: channelName,
    devices: emptyCohort(),
    issueDevices: emptyCohort(),
    events: 0,
    issueCount: 0,
    launchDurations: [],
    webviewDurations: [],
  }
  const weight = observeSampleWeight(sample)
  version.events += weight
  noteCohortDevice(version.devices, sample.device_id, weight)
  if (issueActionSet.has(sample.action)) {
    version.issueCount += weight
    noteCohortDevice(version.issueDevices, sample.device_id, weight)
  }
  pushTimedActionDuration(sample.action, sample.duration_ms, weight, version.launchDurations, version.webviewDurations)
  state.versionMap.set(key, version)
}

function foldNativeObserveSamples(state: NativeObserveAggregateState, samples: NativeObserveEventSample[]) {
  for (const sample of samples) {
    const weight = observeSampleWeight(sample)
    foldOverviewCounters(state, sample)
    bumpMetricBucket(state.dailyMap, `${sample.day}\0${sample.action}`, sample.device_id, sample.duration_ms, weight)
    bumpMetricBucket(state.actionMap, sample.action, sample.device_id, sample.duration_ms, weight)
    foldVersionBucket(state, sample)
  }
}

function finalizeNativeObserveAggregate(state: NativeObserveAggregateState): {
  dailyRows: NativeObserveMetricRow[]
  actionRows: NativeObserveMetricRow[]
  versionRows: NativeObserveVersionRow[]
  overviewRow: NativeObserveOverviewRow
} {
  const dailyRows: NativeObserveMetricRow[] = [...state.dailyMap.entries()]
    .map(([key, value]) => {
      const [day, action] = key.split('\0')
      return {
        day,
        action: action!,
        events: value.events,
        devices: cohortDeviceCount(value.devices),
        ...metricFromDurations(value.durations),
      }
    })
    .sort((a, b) => {
      const dayCmp = (a.day ?? '').localeCompare(b.day ?? '')
      return dayCmp !== 0 ? dayCmp : a.action.localeCompare(b.action)
    })

  const actionRows: NativeObserveMetricRow[] = [...state.actionMap.entries()]
    .map(([action, value]) => ({
      action,
      events: value.events,
      devices: cohortDeviceCount(value.devices),
      ...metricFromDurations(value.durations),
    }))
    .sort((a, b) => {
      const eventCmp = toCount(b.events) - toCount(a.events)
      return eventCmp !== 0 ? eventCmp : a.action.localeCompare(b.action)
    })

  const versionLimit = state.versionGroup === 'version' ? 12 : 36
  const versionRows: NativeObserveVersionRow[] = [...state.versionMap.values()]
    .map((value) => {
      const launchMetrics = metricFromDurations(value.launchDurations)
      const webviewMetrics = metricFromDurations(value.webviewDurations)
      return {
        version_name: value.version_name,
        platform: value.platform,
        channel_name: value.channel_name,
        events: value.events,
        devices: cohortDeviceCount(value.devices),
        issue_count: value.issueCount,
        affected_devices: cohortDeviceCount(value.issueDevices),
        launch_p90_ms: launchMetrics.p90_ms,
        webview_load_p90_ms: webviewMetrics.p90_ms,
      }
    })
    .sort((a, b) => {
      const eventCmp = toCount(b.events) - toCount(a.events)
      if (eventCmp !== 0)
        return eventCmp
      const versionCmp = a.version_name.localeCompare(b.version_name)
      if (versionCmp !== 0)
        return versionCmp
      const platformCmp = (a.platform ?? '').localeCompare(b.platform ?? '')
      if (platformCmp !== 0)
        return platformCmp
      return (a.channel_name ?? '').localeCompare(b.channel_name ?? '')
    })
    .slice(0, versionLimit)

  const launchMetrics = metricFromDurations(state.launchDurations)
  const webviewMetrics = metricFromDurations(state.webviewDurations)

  return {
    dailyRows,
    actionRows,
    versionRows,
    overviewRow: {
      events: state.events,
      devices: cohortDeviceCount(state.allDevices),
      issue_count: state.issueCount,
      affected_devices: cohortDeviceCount(state.issueDevices),
      launch_timeout_count: state.launchTimeoutCount,
      launch_p50_ms: launchMetrics.p50_ms,
      launch_p90_ms: launchMetrics.p90_ms,
      webview_load_p50_ms: webviewMetrics.p50_ms,
      webview_load_p90_ms: webviewMetrics.p90_ms,
    },
  }
}

function aggregateNativeObserveSamples(
  samples: NativeObserveEventSample[],
  versionGroup: NativeObserveVersionGroup = 'version',
) {
  const state = createNativeObserveAggregateState(versionGroup)
  foldNativeObserveSamples(state, samples)
  return finalizeNativeObserveAggregate(state)
}

function buildNativeObserveResponse(input: BuildNativeObserveResponseInput) {
  const labelIndex = new Map(input.labels.map((label, index) => [label, index]))
  const totalEvents = createSeries(input.labels.length)
  const issueEvents = createSeries(input.labels.length)
  const launches = createSeries(input.labels.length)
  const webviewLoads = createSeries(input.labels.length)
  const launchP50 = Array.from<number | null>({ length: input.labels.length }).fill(null)
  const launchP90 = Array.from<number | null>({ length: input.labels.length }).fill(null)
  const webviewLoadP50 = Array.from<number | null>({ length: input.labels.length }).fill(null)
  const webviewLoadP90 = Array.from<number | null>({ length: input.labels.length }).fill(null)

  for (const row of input.dailyRows) {
    if (!row.day)
      continue

    const index = labelIndex.get(row.day)
    if (index === undefined)
      continue

    const events = toCount(row.events)
    totalEvents[index] += events

    if (issueActionSet.has(row.action))
      issueEvents[index] += events

    if (row.action === launchReadyAction) {
      launches[index] += events
      setMetric(launchP50, index, row.p50_ms)
      setMetric(launchP90, index, row.p90_ms)
    }

    if (row.action === webviewPageLoadedAction) {
      webviewLoads[index] += events
      setMetric(webviewLoadP50, index, row.p50_ms)
      setMetric(webviewLoadP90, index, row.p90_ms)
    }
  }

  const overview = input.overviewRow ?? {
    events: 0,
    devices: 0,
    issue_count: 0,
    affected_devices: 0,
    launch_timeout_count: 0,
    launch_p50_ms: null,
    launch_p90_ms: null,
    webview_load_p50_ms: null,
    webview_load_p90_ms: null,
  }
  const totalDevices = toCount(overview.devices)
  const affectedDevices = Math.min(toCount(overview.affected_devices), totalDevices)
  const issueFreeRate = totalDevices > 0
    ? toMetric(((totalDevices - affectedDevices) / totalDevices) * 100, 1) ?? 0
    : null

  return {
    labels: input.labels,
    period: {
      requested_days: input.days,
      actual_days: input.labels.length,
      start: input.start,
      end: input.end,
    },
    version_group: input.versionGroup,
    overview: {
      total_events: toCount(overview.events),
      total_devices: totalDevices,
      issue_count: toCount(overview.issue_count),
      affected_devices: affectedDevices,
      issue_free_rate: issueFreeRate,
      launch_timeout_count: toCount(overview.launch_timeout_count),
      launch_p50_ms: toMetric(overview.launch_p50_ms),
      launch_p90_ms: toMetric(overview.launch_p90_ms),
      webview_load_p50_ms: toMetric(overview.webview_load_p50_ms),
      webview_load_p90_ms: toMetric(overview.webview_load_p90_ms),
    },
    daily: {
      total_events: totalEvents,
      issue_events: issueEvents,
      launches,
      webview_loads: webviewLoads,
      launch_p50_ms: launchP50,
      launch_p90_ms: launchP90,
      webview_load_p50_ms: webviewLoadP50,
      webview_load_p90_ms: webviewLoadP90,
    },
    actionBreakdown: input.actionRows.map(row => ({
      action: row.action,
      events: toCount(row.events),
      devices: toCount(row.devices),
      p50_ms: toMetric(row.p50_ms),
      p90_ms: toMetric(row.p90_ms),
      p99_ms: toMetric(row.p99_ms),
      is_issue: issueActionSet.has(row.action),
    })),
    versions: input.versionRows.map((row) => {
      const devices = toCount(row.devices)
      const affected = Math.min(toCount(row.affected_devices), devices)
      return {
        version_name: row.version_name,
        platform: row.platform ?? null,
        channel_name: row.channel_name ?? null,
        events: toCount(row.events),
        devices,
        issue_count: toCount(row.issue_count),
        affected_devices: affected,
        issue_free_rate: devices > 0
          ? toMetric(((devices - affected) / devices) * 100, 1) ?? 0
          : null,
        launch_p90_ms: toMetric(row.launch_p90_ms),
        webview_load_p90_ms: toMetric(row.webview_load_p90_ms),
      }
    }),
    releaseMarkers: input.releaseMarkers,
  }
}

function buildNativeObservePluginResponse(pluginVersionRows: NativeObservePluginVersionRow[]) {
  return {
    pluginVersions: pluginVersionRows.map(row => ({
      plugin_version: row.plugin_version,
      devices: toCount(row.devices),
      total_devices: toCount(row.total_devices),
    })),
  }
}

async function readReleaseMarkers(
  c: Context<MiddlewareKeyVariables>,
  appId: string,
  start: Dayjs,
  endExclusive: Dayjs,
  deniedHistoryChannelIds: number[],
) {
  const db = await getPgClient(c, true)
  try {
    return await listNativeObserveReleaseMarkers.run(db, {
      appId,
      startAt: start.toISOString(),
      endExclusive: endExclusive.toISOString(),
      deniedChannelIds: deniedHistoryChannelIds,
    })
  }
  catch (error) {
    logPgError(c, 'readNativeObserveReleaseMarkers', error)
    throw error
  }
  finally {
    await closeClient(c, db)
  }
}

const MAX_NATIVE_OBSERVE_EVENTS = 100_000
const NATIVE_OBSERVE_CHUNK_CONCURRENCY = 4
// The raw read asks for at least (MAX - rows read) / CONCURRENCY rows per day, so up to
// MAX / (CONCURRENCY + 1) events it can never cut a day short, wherever they fall.
const MAX_UNCAPPED_NATIVE_OBSERVE_EVENTS = MAX_NATIVE_OBSERVE_EVENTS / (NATIVE_OBSERVE_CHUNK_CONCURRENCY + 1)

async function enrichNativeObserveSamplesWithDeviceMeta(
  c: Context<MiddlewareKeyVariables>,
  appId: string,
  samples: NativeObserveEventSample[],
  versionGroup: NativeObserveVersionGroup,
  deviceMetaCache: Map<string, { platform: string, channel_name: string }>,
) {
  if (!needsVersionDeviceDimensions(versionGroup) || !samples.length)
    return samples

  const missingDeviceIds = [...new Set(samples.map(sample => sample.device_id).filter(id => !deviceMetaCache.has(id)))]
  if (missingDeviceIds.length) {
    const fetchedMeta = await readDevicePlatformChannelByIdsCF(c, appId, missingDeviceIds)
    for (const [deviceId, meta] of fetchedMeta)
      deviceMetaCache.set(deviceId, meta)
  }

  return samples.map((sample) => {
    const meta = deviceMetaCache.get(sample.device_id)
    return {
      ...sample,
      platform: meta?.platform ?? 'unknown',
      channel_name: meta?.channel_name ?? 'unknown',
    }
  })
}

async function foldNativeObserveTimingEventsCFChunked(
  c: Context<MiddlewareKeyVariables>,
  appId: string,
  start: Dayjs,
  endExclusive: Dayjs,
  state: NativeObserveAggregateState,
) {
  // Build UTC day windows newest-first so an event cap truncates older days, not recent ones.
  const windows: Array<{ start: string, end: string }> = []
  let cursor = start.utc()
  const end = endExclusive.utc()
  while (cursor.isBefore(end)) {
    const nextMidnight = cursor.add(1, 'day').startOf('day')
    const chunkEnd = nextMidnight.isAfter(cursor) && nextMidnight.isBefore(end) ? nextMidnight : end
    windows.push({ start: cursor.toISOString(), end: chunkEnd.toISOString() })
    cursor = chunkEnd
  }
  windows.reverse()

  const deviceMetaCache = new Map<string, { platform: string, channel_name: string }>()

  for (let i = 0; i < windows.length && state.rowsRead < MAX_NATIVE_OBSERVE_EVENTS; i += NATIVE_OBSERVE_CHUNK_CONCURRENCY) {
    const batch = windows.slice(i, i + NATIVE_OBSERVE_CHUNK_CONCURRENCY)
    const remaining = MAX_NATIVE_OBSERVE_EVENTS - state.rowsRead
    const perChunkLimit = Math.max(1, Math.min(50_000, Math.ceil(remaining / batch.length)))
    const chunks = await Promise.all(batch.map(window => readUpdateDeliveryTimingEventsCF(c, {
      start_date: window.start,
      end_date: window.end,
      actions: [...nativeObserveActions],
      app_ids: [appId],
      limit: perChunkLimit,
    })))
    for (const chunk of chunks) {
      if (state.rowsRead >= MAX_NATIVE_OBSERVE_EVENTS)
        break
      const samples = await enrichNativeObserveSamplesWithDeviceMeta(
        c,
        appId,
        toNativeObserveEventSamples(chunk),
        state.versionGroup,
        deviceMetaCache,
      )
      foldNativeObserveSamples(state, samples)
    }
  }
}

interface ReadNativeObserveStatsParams {
  appId: string
  days: NativeObservePeriodDays
  labels: string[]
  start: Dayjs
  endExclusive: Dayjs
  endInclusive: Dayjs
  versionGroup: NativeObserveVersionGroup
  // Channels whose deploy history the caller may not read (channel.read_history).
  deniedHistoryChannelIds: number[]
}

async function readNativeObserveStatsSB(
  c: Context<MiddlewareKeyVariables>,
  input: ReadNativeObserveStatsParams,
) {
  const { appId, days, labels, start, endExclusive, endInclusive, versionGroup, deniedHistoryChannelIds } = input
  const baseParams = {
    appId,
    startAt: start.toISOString(),
    endExclusive: endExclusive.toISOString(),
    actions: [...nativeObserveActions],
  }
  const paramsWithIssues = {
    ...baseParams,
    issueActions: [...issueActions],
  }
  const db = await getPgClient(c, true)

  try {
    const dailyRows = await getNativeObserveDailyStats.run(db, baseParams)
    const actionRows = await getNativeObserveActionStats.run(db, baseParams)
    const overviewRow = await getNativeObserveOverviewStats.run(db, paramsWithIssues)
    const versionRows = versionGroup === 'version'
      ? await getNativeObserveVersionStats.run(db, paramsWithIssues)
      : versionGroup === 'version_platform'
        ? await getNativeObserveVersionPlatformStats.run(db, paramsWithIssues)
        : await getNativeObserveVersionPlatformChannelStats.run(db, paramsWithIssues)
    const releaseMarkers = await listNativeObserveReleaseMarkers.run(db, {
      appId,
      startAt: start.toISOString(),
      endExclusive: endExclusive.toISOString(),
      deniedChannelIds: deniedHistoryChannelIds,
    })

    return buildNativeObserveResponse({
      labels,
      days,
      start: start.toISOString(),
      end: endInclusive.toISOString(),
      versionGroup,
      dailyRows,
      actionRows,
      versionRows,
      overviewRow,
      releaseMarkers,
    })
  }
  catch (error) {
    logPgError(c, 'readNativeObserveStatsSB', error)
    throw error
  }
  finally {
    await closeClient(c, db)
  }
}

async function readNativeObserveStatsCF(
  c: Context<MiddlewareKeyVariables>,
  input: ReadNativeObserveStatsParams,
) {
  const { appId, days, labels, start, endExclusive, endInclusive, versionGroup, deniedHistoryChannelIds } = input
  const state = createNativeObserveAggregateState(versionGroup)
  await foldNativeObserveTimingEventsCFChunked(c, appId, start, endExclusive, state)
  const aggregates = finalizeNativeObserveAggregate(state)
  const releaseMarkers = await readReleaseMarkers(c, appId, start, endExclusive, deniedHistoryChannelIds)

  return buildNativeObserveResponse({
    labels,
    days,
    start: start.toISOString(),
    end: endInclusive.toISOString(),
    versionGroup,
    dailyRows: aggregates.dailyRows,
    actionRows: aggregates.actionRows,
    versionRows: aggregates.versionRows,
    overviewRow: aggregates.overviewRow,
    releaseMarkers,
  })
}

export async function readNativeObserveStats(
  c: Context<MiddlewareKeyVariables>,
  appId: string,
  days: NativeObservePeriodDays,
  versionGroup: NativeObserveVersionGroup,
) {
  const period = getRollingStatsPeriod(days)
  const start = dayjs(period.start)
  const endExclusive = dayjs(period.endExclusive)
  const endInclusive = dayjs(period.endInclusive)
  const labels = period.labels
  const deniedHistoryChannelIds = await getDeniedChannelIdsForPermission(c, 'channel.read_history', appId)
  const input: ReadNativeObserveStatsParams = {
    appId,
    days,
    labels,
    start,
    endExclusive,
    endInclusive,
    versionGroup,
    deniedHistoryChannelIds: [...deniedHistoryChannelIds],
  }

  // Cloudflare timing events need APP_LOG; platform/channel grouping also needs DEVICE_INFO.
  const canUseCfPath = c.env.APP_LOG
    && (!needsVersionDeviceDimensions(versionGroup) || c.env.DEVICE_INFO)
  if (canUseCfPath)
    return readNativeObserveStatsCF(c, input)

  return readNativeObserveStatsSB(c, input)
}

async function readNativeObservePluginStatsSB(c: Context<MiddlewareKeyVariables>, appId: string) {
  const db = await getPgClient(c, true)

  try {
    const pluginVersionRows = await getNativeObservePluginVersions.run(db, { appId })
    return buildNativeObservePluginResponse(pluginVersionRows)
  }
  catch (error) {
    logPgError(c, 'readNativeObservePluginStatsSB', error)
    throw error
  }
  finally {
    await closeClient(c, db)
  }
}

async function readNativeObservePluginStatsCF(c: Context<MiddlewareKeyVariables>, appId: string) {
  const { rows, total_devices } = await readNativeObservePluginVersionsCF(c, appId)
  return buildNativeObservePluginResponse(rows.map(row => ({
    plugin_version: row.plugin_version,
    devices: row.devices,
    total_devices,
  })))
}

async function readNativeObservePluginStats(c: Context<MiddlewareKeyVariables>, appId: string) {
  if (c.env.DEVICE_INFO)
    return readNativeObservePluginStatsCF(c, appId)
  return readNativeObservePluginStatsSB(c, appId)
}

/** The two numbers of the app overview tile, without downloading raw events. */
async function readNativeObserveIssueSummary(
  c: Context<MiddlewareKeyVariables>,
  appId: string,
  days: NativeObservePeriodDays,
) {
  if (c.env.APP_LOG) {
    const period = getRollingStatsPeriod(days)
    const summary = await readNativeObserveIssueSummaryCF(c, {
      app_id: appId,
      start_date: period.start,
      end_date: period.endExclusive,
      actions: nativeObserveActions,
      issue_actions: issueActions,
    }).catch(() => null) // Already logged; the raw read below still answers.
    // Sampled rows can differ between one query and the per-day raw reads, and the raw
    // read stops at an event cap: keep its numbers there, so the tile matches the page.
    if (summary && !summary.sampled && summary.event_count <= MAX_UNCAPPED_NATIVE_OBSERVE_EVENTS) {
      return {
        overview: {
          issue_count: toCount(summary.issue_count),
          affected_devices: Math.min(toCount(summary.affected_devices), toCount(summary.total_devices)),
        },
      }
    }
  }

  const { overview } = await readNativeObserveStats(c, appId, days, 'version')
  return { overview: { issue_count: overview.issue_count, affected_devices: overview.affected_devices } }
}

export const app = new Hono<MiddlewareKeyVariables>()

// Paywall (no-op without Stripe).
const billingGate = orgBillingGate()

app.use('/', useCors)

app.post('/', middlewareAuth, billingGate, async (c) => {
  const body = await parseBody<NativeObserveStatsRequest>(c)
  cloudlog({ requestId: c.get('requestId'), message: 'post native_observe_stats body', body })

  if (!body.app_id)
    throw simpleError('missing_params', 'app_id is required')

  const view = normalizeNativeObserveView(body.view)
  if (!view)
    throw simpleError('invalid_view', 'view must be global, plugins, or issues')

  const days = normalizeNativeObservePeriodDays(body.days)
  if (view !== 'plugins' && !days)
    throw simpleError('invalid_days', 'days must be one of 1, 3, 7, or 30')

  const versionGroup = normalizeNativeObserveVersionGroup(body.version_group)
  if (!versionGroup)
    throw simpleError('invalid_version_group', 'version_group must be version, version_platform, or version_platform_channel')

  if (!(await checkPermission(c, 'app.read', { appId: body.app_id })))
    throw simpleError('app_access_denied', 'You can\'t access this app', { app_id: body.app_id })

  try {
    if (view === 'plugins')
      return c.json(await readNativeObservePluginStats(c, body.app_id))
    if (view === 'issues')
      return c.json(await readNativeObserveIssueSummary(c, body.app_id, days as NativeObservePeriodDays))

    return c.json(await readNativeObserveStats(
      c,
      body.app_id,
      days as NativeObservePeriodDays,
      versionGroup,
    ))
  }
  catch (error) {
    if (error instanceof HTTPException)
      throw error
    cloudlog({ requestId: c.get('requestId'), message: 'Error fetching native observe stats', error })
    throw simpleError('fetch_error', 'Failed to fetch native observe statistics', { error: String(error) })
  }
})

export const nativeObserveStatsTestUtils = {
  aggregateNativeObserveSamples,
  buildNativeObservePluginResponse,
  buildNativeObserveResponse,
  generateDateLabels,
  normalizeNativeObservePeriodDays,
  normalizeNativeObserveVersionGroup,
  normalizeNativeObserveView,
  parseMetaDurationMs,
  percentileCont: (sorted: number[], q: number) => percentileContWeighted(sorted.map(value => ({ value, weight: 1 })), q),
  toNativeObserveEventSamples,
  versionGroupBucketKey,
}
