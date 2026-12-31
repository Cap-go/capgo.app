import type { MiddlewareKeyVariables } from '../utils/hono.ts'
import type { DailyVersionMap, SparseDailyVersionMap, VersionUsageLike } from '../utils/version_stats_helpers.ts'
import dayjs from 'dayjs'
import utc from 'dayjs/plugin/utc.js'
import { Hono } from 'hono/tiny'
import { parseBody, quickError, simpleError, useCors } from '../utils/hono.ts'
import { middlewareAuth } from '../utils/hono_jwt.ts'
import { cloudlog } from '../utils/logging.ts'
import { orgBillingGate } from '../utils/org_billing_gate.ts'
import { authPrincipal, withRlsContext } from '../utils/pg_rls.ts'
import { checkPermission } from '../utils/rbac.ts'
import { readDeviceVersionCounts, readStatsVersion } from '../utils/stats.ts'
import {
  buildDailyReportedCountsByName,
  buildSparseDailyReportedCountsByName,
  convertCountsToPercentagesByName,
  convertSparseCountsToPercentagesByName,
  fillMissingDailyCounts,
  fillMissingSparseDailyCounts,
} from '../utils/version_stats_helpers.ts'
import { getChannelStatsChannel, listChannelDeployHistory } from './queries.generated.ts'

dayjs.extend(utc)

interface ChannelStatsRequest {
  channel_id: number
  app_id: string
  days?: number
}

interface AppUsageByVersion {
  date: string
  app_id: string
  version_name: string
  get: number | null
  install: number | null
  uninstall: number | null
}

interface RawDeployHistoryEntry {
  version_id: number | null | undefined
  deployed_at: string | null | undefined
  app_versions: { name?: string | null } | null | undefined
}

interface DeploymentHistoryEntry {
  version_name: string
  deployed_at: string
}

type StatsPeriodStartReason = 'requested_days' | 'current_version_release'
const supportedPeriodDays = [1, 3, 7, 30] as const
type StatsPeriodDays = typeof supportedPeriodDays[number]

const MS_PER_DAY = 86_400_000
const ISO_DATE_ONLY_RE = /^\d{4}-\d{2}-\d{2}$/
const otherVersionsLabel = 'Other versions'

function normalizeStatsPeriodDays(days: number | undefined): StatsPeriodDays | null {
  const requestedDays = days ?? 30
  if (!Number.isInteger(requestedDays) || !supportedPeriodDays.includes(requestedDays as StatsPeriodDays))
    return null

  return requestedDays as StatsPeriodDays
}

function formatUtcDateLabel(date: Date): string {
  const year = date.getUTCFullYear()
  const month = date.getUTCMonth() + 1
  const day = date.getUTCDate()
  const yearStr = year >= 0 && year < 10000
    ? String(year).padStart(4, '0')
    : year < 0
      ? `-${String(-year).padStart(4, '0')}`
      : String(year)
  return `${yearStr}-${month < 10 ? `0${month}` : month}-${day < 10 ? `0${day}` : day}`
}

function parseDeploymentTimestamp(deployedAt: string): number {
  if (!deployedAt)
    return Number.NaN
  if (ISO_DATE_ONLY_RE.test(deployedAt)) {
    return new Date(
      Number(deployedAt.slice(0, 4)),
      Number(deployedAt.slice(5, 7)) - 1,
      Number(deployedAt.slice(8, 10)),
    ).getTime()
  }
  const parsed = Date.parse(deployedAt)
  if (!Number.isNaN(parsed))
    return parsed
  return dayjs(deployedAt).valueOf()
}

function normalizeDeployedAt(deployedAt: string): { iso: string, timestamp: number } {
  const timestamp = parseDeploymentTimestamp(deployedAt)
  if (!Number.isNaN(timestamp))
    return { iso: new Date(timestamp).toISOString(), timestamp }
  return { iso: dayjs(deployedAt).utc().toISOString(), timestamp: Number.NaN }
}

function formatUtcDateFromString(value: string): string {
  const timestamp = parseDeploymentTimestamp(value)
  if (!Number.isNaN(timestamp))
    return formatUtcDateLabel(new Date(timestamp))
  return dayjs(value).utc().format('YYYY-MM-DD')
}

function sortDeploymentHistoryDescending(deploymentHistory: DeploymentHistoryEntry[]): DeploymentHistoryEntry[] {
  if (deploymentHistory.length <= 1)
    return [...deploymentHistory]

  const indexed = deploymentHistory.map(entry => ({
    entry,
    timestamp: parseDeploymentTimestamp(entry.deployed_at),
  }))
  indexed.sort((a, b) => b.timestamp - a.timestamp)
  return indexed.map(item => item.entry)
}

function getStatsPeriod(requestedDays: StatsPeriodDays, endDate: Date, currentVersionReleasedAt: string | null | undefined) {
  const end = dayjs(endDate).utc().startOf('day')
  const requestedStart = end.subtract(requestedDays - 1, 'day')
  let start = requestedStart
  let startReason: StatsPeriodStartReason = 'requested_days'

  if (requestedDays >= 30 && currentVersionReleasedAt) {
    const releaseStart = dayjs(currentVersionReleasedAt).utc().startOf('day')
    if (releaseStart.isValid() && releaseStart.isAfter(requestedStart) && !releaseStart.isAfter(end)) {
      start = releaseStart
      startReason = 'current_version_release'
    }
  }

  const labels = generateDateLabels(start.toDate(), end.toDate())

  return {
    startDate: start.toDate(),
    endDate,
    labels,
    requestedDays,
    actualDays: labels.length,
    startReason,
  }
}

function generateDateLabels(from: Date, to: Date) {
  const fromMs = from.getTime()
  const toMs = to.getTime()
  if (Number.isNaN(fromMs) || Number.isNaN(toMs))
    return [] as string[]

  const startMs = fromMs - ((fromMs % MS_PER_DAY + MS_PER_DAY) % MS_PER_DAY)
  const endMs = toMs - ((toMs % MS_PER_DAY + MS_PER_DAY) % MS_PER_DAY)

  if (startMs > endMs)
    return [] as string[]

  const dayCount = Math.floor((endMs - startMs) / MS_PER_DAY) + 1
  const labels = Array.from<string>({ length: dayCount })
  const cursor = new Date(startMs)
  for (let i = 0; i < dayCount; i++) {
    cursor.setTime(startMs + i * MS_PER_DAY)
    labels[i] = formatUtcDateLabel(cursor)
  }

  return labels
}

function isReadonlyMap<K, V>(value: Record<string, V> | ReadonlyMap<K, V>): value is ReadonlyMap<K, V> {
  return value instanceof Map
}

function getDailyTotal(counts: Record<string, number> | ReadonlyMap<string, number> | undefined): number {
  if (!counts)
    return 0
  let total = 0
  if (isReadonlyMap(counts)) {
    for (const value of counts.values()) {
      total += Math.round(value ?? 0)
    }
    return total
  }
  for (const key in counts) {
    if (Object.prototype.hasOwnProperty.call(counts, key))
      total += Math.round(counts[key] ?? 0)
  }
  return total
}

function trimTrailingEmptyLabels(
  labels: string[],
  countsByDate: DailyVersionMap | SparseDailyVersionMap,
) {
  if (labels.length <= 1)
    return labels

  const isMap = countsByDate instanceof Map
  for (let index = labels.length - 1; index >= 0; index--) {
    const label = labels[index]
    const dayCounts = isMap ? countsByDate.get(label) : countsByDate[label]
    if (getDailyTotal(dayCounts) > 0)
      return labels.slice(0, index + 1)
  }

  return labels
}

function createPercentageDatasetsByName(
  versions: string[],
  dates: string[],
  percentagesByDate: SparseDailyVersionMap,
  countsByDate: SparseDailyVersionMap,
) {
  const dateLen = dates.length
  return versions.map((version) => {
    const percentageData = Array.from<number>({ length: dateLen })
    const countData = Array.from<number>({ length: dateLen })
    for (let i = 0; i < dateLen; i++) {
      const date = dates[i]
      percentageData[i] = percentagesByDate.get(date)?.get(version) ?? 0
      countData[i] = Math.round(countsByDate.get(date)?.get(version) ?? 0)
    }

    return {
      label: version,
      data: percentageData,
      metaCounts: countData,
    }
  })
}

function selectRecentChannelVersionsFromSorted(
  sortedDeploymentHistory: DeploymentHistoryEntry[],
  currentVersionName: string,
  currentCounts: Record<string, number>,
  limit: number = 10,
) {
  const uniqueRecentDeployed: string[] = []
  const seen = new Set<string>()
  for (let i = 0; i < sortedDeploymentHistory.length; i++) {
    const versionName = sortedDeploymentHistory[i].version_name
    if (!versionName || seen.has(versionName))
      continue
    seen.add(versionName)
    uniqueRecentDeployed.push(versionName)
    if (uniqueRecentDeployed.length >= limit)
      break
  }

  if (currentVersionName && !seen.has(currentVersionName)) {
    uniqueRecentDeployed.unshift(currentVersionName)
    if (uniqueRecentDeployed.length > limit)
      uniqueRecentDeployed.length = limit
  }

  if (uniqueRecentDeployed.length > 0)
    return uniqueRecentDeployed

  return Object.entries(currentCounts)
    .sort((a, b) => b[1] - a[1])
    .slice(0, limit)
    .map(([versionName]) => versionName)
}

function selectRecentChannelVersions(
  deploymentHistory: DeploymentHistoryEntry[],
  currentVersionName: string,
  currentCounts: Record<string, number>,
  limit: number = 10,
) {
  return selectRecentChannelVersionsFromSorted(
    sortDeploymentHistoryDescending(deploymentHistory),
    currentVersionName,
    currentCounts,
    limit,
  )
}

function createChartCountsByDateSparse(
  labels: string[],
  countsByDate: SparseDailyVersionMap,
  selectedVersions: string[],
  allVersionSet: ReadonlySet<string>,
) {
  const visibleVersions: string[] = []
  const visibleSet = new Set<string>()
  for (let i = 0; i < selectedVersions.length; i++) {
    const version = selectedVersions[i]
    if (!version || visibleSet.has(version))
      continue
    visibleSet.add(version)
    visibleVersions.push(version)
  }

  const labelCount = labels.length
  const chartCountsByDate = new Map<string, Map<string, number>>()
  const otherTotals = Array.from<number>({ length: labelCount })
  const activeVersionSet = new Set<string>()
  let hasOtherVersions = false

  for (let i = 0; i < labelCount; i++) {
    const label = labels[i]
    const dayCounts = countsByDate.get(label)
    if (!dayCounts || dayCounts.size === 0) {
      otherTotals[i] = 0
      continue
    }

    const dayChart = new Map<string, number>()
    let otherTotal = 0

    for (const [version, raw] of dayCounts) {
      if (visibleSet.has(version)) {
        const value = Math.max(0, Math.round(raw))
        if (value > 0) {
          dayChart.set(version, value)
          activeVersionSet.add(version)
        }
      }
      else if (allVersionSet.has(version)) {
        if (raw > 0)
          hasOtherVersions = true
        otherTotal += Math.max(0, Math.round(raw))
      }
    }

    otherTotals[i] = otherTotal
    if (dayChart.size > 0 || otherTotal > 0)
      chartCountsByDate.set(label, dayChart)
  }

  if (hasOtherVersions) {
    const otherOverwritesVisible = visibleSet.has(otherVersionsLabel)
    let otherHasPositive = false
    for (let i = 0; i < labelCount; i++) {
      const otherTotal = otherTotals[i]
      const label = labels[i]
      if (otherTotal > 0) {
        otherHasPositive = true
        let dayChart = chartCountsByDate.get(label)
        if (!dayChart) {
          dayChart = new Map<string, number>()
          chartCountsByDate.set(label, dayChart)
        }
        dayChart.set(otherVersionsLabel, otherTotal)
      }
      else if (otherOverwritesVisible) {
        chartCountsByDate.get(label)?.delete(otherVersionsLabel)
      }
    }
    if (otherHasPositive)
      activeVersionSet.add(otherVersionsLabel)
    else if (otherOverwritesVisible)
      activeVersionSet.delete(otherVersionsLabel)
  }

  const chartVersions = hasOtherVersions ? [...visibleVersions, otherVersionsLabel] : visibleVersions
  return {
    versions: chartVersions,
    countsByDate: chartCountsByDate as SparseDailyVersionMap,
    activeVersionSet,
  }
}

function getLatestCounts(labels: string[], countsByDate: DailyVersionMap) {
  if (labels.length === 0)
    return {} as Record<string, number>

  // Prefer the latest non-zero snapshot to avoid false "no devices" when
  // the most recent day is temporarily empty due ingestion lag.
  for (let index = labels.length - 1; index >= 0; index--) {
    const label = labels[index]
    const counts = countsByDate[label]
    if (!counts)
      continue
    let total = 0
    for (const key in counts) {
      if (Object.prototype.hasOwnProperty.call(counts, key))
        total += counts[key]
    }
    if (total > 0)
      return counts
  }

  const latestLabel = labels[labels.length - 1]
  return countsByDate[latestLabel] ?? {}
}

function getLatestSparseCounts(
  labels: string[],
  countsByDate: SparseDailyVersionMap,
): ReadonlyMap<string, number> | undefined {
  if (labels.length === 0)
    return undefined

  // Prefer the latest non-zero snapshot to avoid false "no devices" when
  // the most recent day is temporarily empty due ingestion lag.
  for (let index = labels.length - 1; index >= 0; index--) {
    const counts = countsByDate.get(labels[index])
    if (!counts || counts.size === 0)
      continue
    let total = 0
    for (const value of counts.values()) {
      total += value
    }
    if (total > 0)
      return counts
  }

  return countsByDate.get(labels[labels.length - 1])
}

function prepareChannelDeployHistory(
  deployHistory: readonly RawDeployHistoryEntry[] | null | undefined,
  currentVersionName: string,
  currentVersionCreatedAt: string | null | undefined,
) {
  const indexedHistory: Array<{ entry: DeploymentHistoryEntry, timestamp: number }> = []
  const versionIdToName = new Map<string, string>()

  if (deployHistory) {
    for (let i = 0; i < deployHistory.length; i++) {
      const deploy = deployHistory[i]
      const versionName = deploy.app_versions?.name
      if (!versionName)
        continue
      const versionId = deploy.version_id
      if (versionId !== null && versionId !== undefined)
        versionIdToName.set(String(versionId), versionName)
      if (deploy.deployed_at) {
        const normalized = normalizeDeployedAt(deploy.deployed_at)
        indexedHistory.push({
          entry: {
            version_name: versionName,
            deployed_at: normalized.iso,
          },
          timestamp: normalized.timestamp,
        })
      }
    }
  }

  const knownVersionNames = new Set(versionIdToName.values())
  if (currentVersionName)
    knownVersionNames.add(currentVersionName)

  if (indexedHistory.length > 1)
    indexedHistory.sort((a, b) => b.timestamp - a.timestamp)

  const deploymentHistorySorted = indexedHistory.map(item => item.entry)
  let currentVersionRelease: DeploymentHistoryEntry | undefined
  if (currentVersionName) {
    for (let i = 0; i < deploymentHistorySorted.length; i++) {
      if (deploymentHistorySorted[i].version_name === currentVersionName) {
        currentVersionRelease = deploymentHistorySorted[i]
        break
      }
    }
  }

  const currentVersionReleasedAt = currentVersionRelease?.deployed_at
    ?? (currentVersionCreatedAt ? normalizeDeployedAt(currentVersionCreatedAt).iso : null)

  return {
    deploymentHistorySorted,
    versionIdToName,
    knownVersionNames,
    currentVersionReleasedAt,
  }
}

function buildChannelStatsResponse(params: {
  usageRows: readonly AppUsageByVersion[]
  period: ReturnType<typeof getStatsPeriod>
  currentVersionName: string
  currentVersionReleasedAt: string | null
  deploymentHistorySorted: DeploymentHistoryEntry[]
  versionIdToName: ReadonlyMap<string, string>
  knownVersionNames: ReadonlySet<string>
  currentCounts: Record<string, number>
  todayLabel?: string
}) {
  const {
    usageRows,
    period,
    currentVersionName,
    currentVersionReleasedAt,
    deploymentHistorySorted,
    versionIdToName,
    knownVersionNames,
    currentCounts,
    todayLabel,
  } = params

  const allVersionSet = new Set<string>()
  if (currentVersionName)
    allVersionSet.add(currentVersionName)

  const dateLabelCache = new Map<string, string>()
  const normalizedUsage: VersionUsageLike[] = []

  for (let i = 0; i < usageRows.length; i++) {
    const row = usageRows[i]
    const rawVersionName = row.version_name
    // Legacy rows stored the numeric version id; never remap a real bundle name like "123".
    const versionName = knownVersionNames.has(rawVersionName)
      ? rawVersionName
      : (versionIdToName.get(rawVersionName) ?? rawVersionName)
    if (!versionName)
      continue

    allVersionSet.add(versionName)
    const rounded = Math.max(0, Math.round(row.get ?? 0))
    if (rounded === 0)
      continue

    let dateLabel = dateLabelCache.get(row.date)
    if (dateLabel === undefined) {
      dateLabel = formatUtcDateFromString(row.date)
      dateLabelCache.set(row.date, dateLabel)
    }

    normalizedUsage.push({
      date: dateLabel,
      version_name: versionName,
      get: rounded,
    })
  }

  const rawAllCountsByDate = buildSparseDailyReportedCountsByName(normalizedUsage, period.labels, allVersionSet)
  const labels = trimTrailingEmptyLabels(period.labels, rawAllCountsByDate)
  const allCountsByDate = fillMissingSparseDailyCounts(rawAllCountsByDate, labels, allVersionSet, todayLabel)

  const selectedVersions = selectRecentChannelVersionsFromSorted(deploymentHistorySorted, currentVersionName, currentCounts, 10)
  const chartCounts = createChartCountsByDateSparse(labels, allCountsByDate, selectedVersions, allVersionSet)

  const activeVersions = chartCounts.versions.filter((version) => {
    if (version === currentVersionName)
      return true
    return chartCounts.activeVersionSet.has(version)
  })

  const percentagesByDate = convertSparseCountsToPercentagesByName(chartCounts.countsByDate, labels, activeVersions)
  const datasets = createPercentageDatasetsByName(activeVersions, labels, percentagesByDate, chartCounts.countsByDate)

  const dailyTotals = Array.from<number>({ length: labels.length })
  let prevDayMap: ReadonlyMap<string, number> | undefined
  let prevDayTotal = 0
  for (let i = 0; i < labels.length; i++) {
    const dayMap = allCountsByDate.get(labels[i])
    if (dayMap === prevDayMap) {
      dailyTotals[i] = prevDayTotal
    }
    else {
      prevDayMap = dayMap
      prevDayTotal = getDailyTotal(dayMap)
      dailyTotals[i] = prevDayTotal
    }
  }

  const latestDailyCounts = getLatestSparseCounts(labels, allCountsByDate)
  const totalDevices = getDailyTotal(latestDailyCounts)
  const devicesOnCurrent = currentVersionName ? Math.round(latestDailyCounts?.get(currentVersionName) ?? 0) : 0
  const percentOnCurrent = totalDevices > 0 ? Math.round((devicesOnCurrent / totalDevices) * 1000) / 10 : 0

  return {
    labels,
    datasets,
    dailyTotals,
    latestVersion: {
      name: currentVersionName,
      percentage: percentOnCurrent.toFixed(1),
    },
    currentVersion: currentVersionName,
    currentVersionReleasedAt,
    deploymentHistory: deploymentHistorySorted.slice(0, 10),
    lastDeploymentAt: deploymentHistorySorted[0]?.deployed_at ?? null,
    totalDeployments: deploymentHistorySorted.length,
    period: {
      requested_days: period.requestedDays,
      actual_days: labels.length,
      start: dayjs.utc(labels[0] ?? period.startDate).startOf('day').toISOString(),
      end: dayjs.utc(labels.at(-1) ?? period.endDate).endOf('day').toISOString(),
      start_reason: period.startReason,
    },
    totals: {
      total_devices: totalDevices,
      devices_on_current: devicesOnCurrent,
      devices_on_other: Math.max(0, totalDevices - devicesOnCurrent),
      percent_on_current: percentOnCurrent,
    },
  }
}

export const app = new Hono<MiddlewareKeyVariables>()

// Paywall (no-op without Stripe).
const billingGate = orgBillingGate()

app.use('/', useCors)

app.post('/', middlewareAuth, billingGate, async (c) => {
  const body = await parseBody<ChannelStatsRequest>(c)
  cloudlog({ requestId: c.get('requestId'), message: 'post channel_stats body', body })

  if (!body.channel_id || !body.app_id) {
    throw simpleError('missing_params', 'channel_id and app_id are required')
  }
  const days = normalizeStatsPeriodDays(body.days)
  if (!days)
    throw simpleError('invalid_days', 'days must be one of 1, 3, 7, or 30')

  if (!(await checkPermission(c, 'app.read', { appId: body.app_id }))) {
    throw simpleError('app_access_denied', 'You can\'t access this app', { app_id: body.app_id })
  }

  // The response is the channel's deploy history and rollout stats, so the
  // channel-scoped history permission (and its per-channel overrides) applies.
  if (!(await checkPermission(c, 'channel.read_history', { appId: body.app_id, channelId: body.channel_id }))) {
    throw quickError(403, 'channel_access_denied', 'You can\'t access this channel history', { app_id: body.app_id, channel_id: body.channel_id })
  }

  try {
    const auth = c.get('auth')
    if (!auth) {
      throw simpleError('not_authenticated', 'Authentication required')
    }

    // Both reads run as the caller; a failed deploy history read is only logged.
    const { channelData, channelError, deployHistory, deployError } = await withRlsContext(c, authPrincipal(c, auth), async (client) => {
      let channelData: { id: number, name: string, version: { name: string, created_at: string | null } | null } | null = null
      try {
        const row = await getChannelStatsChannel.run(client, {
          channelId: body.channel_id,
          appId: body.app_id,
        })
        channelData = row ? { ...row, id: Number(row.id) } : null
      }
      catch (error) {
        return { channelData: null, channelError: error, deployHistory: null, deployError: null }
      }
      if (!channelData)
        return { channelData: null, channelError: null, deployHistory: null, deployError: null }
      try {
        // PostgREST capped this read at max_rows (1000).
        const rows = await listChannelDeployHistory.run(client, {
          channelId: body.channel_id,
          appId: body.app_id,
        })
        const deployHistory = rows.map(row => ({
          ...row,
          version_id: Number(row.version_id),
        }))
        return { channelData, channelError: null, deployHistory, deployError: null }
      }
      catch (error) {
        return { channelData, channelError: null, deployHistory: null, deployError: error }
      }
    })

    if (channelError || !channelData) {
      throw simpleError('channel_not_found', 'Channel not found')
    }

    const currentVersionName = (channelData.version as any)?.name ?? ''

    const endDate = dayjs().utc().endOf('day').toDate()

    if (deployError) {
      cloudlog({ requestId: c.get('requestId'), message: 'Error fetching deploy history', error: deployError })
    }

    const currentVersionCreatedAt = (channelData.version as any)?.created_at
    const {
      deploymentHistorySorted,
      versionIdToName,
      knownVersionNames,
      currentVersionReleasedAt,
    } = prepareChannelDeployHistory(deployHistory, currentVersionName, currentVersionCreatedAt)

    const period = getStatsPeriod(days, endDate, currentVersionReleasedAt)
    const { startDate } = period
    // Only count usage attributed to this channel (blob5 id, legacy blob4 name).
    // `get` rows recorded before /updates attributed them to a channel have no
    // channel at all; keep them until they age out so history stays visible.
    const channelScope = { id: channelData.id, name: channelData.name }
    const usageRows = await readStatsVersion(
      c,
      body.app_id,
      dayjs(startDate).utc().startOf('day').toISOString(),
      dayjs(endDate).utc().add(1, 'day').startOf('day').toISOString(),
      channelScope,
      { includeUnattributedGets: true },
    )

    const currentCounts = await readDeviceVersionCounts(c, body.app_id, channelScope)

    return c.json(buildChannelStatsResponse({
      usageRows: usageRows as unknown as AppUsageByVersion[],
      period,
      currentVersionName,
      currentVersionReleasedAt,
      deploymentHistorySorted,
      versionIdToName,
      knownVersionNames,
      currentCounts,
    }))
  }
  catch (error) {
    cloudlog({ requestId: c.get('requestId'), message: 'Error fetching channel stats', error })
    throw simpleError('fetch_error', 'Failed to fetch channel statistics', { error: String(error) })
  }
})

export const channelStatsTestUtils = {
  generateDateLabels,
  buildDailyReportedCountsByName,
  buildSparseDailyReportedCountsByName,
  fillMissingDailyCounts,
  fillMissingSparseDailyCounts,
  convertCountsToPercentagesByName,
  convertSparseCountsToPercentagesByName,
  selectRecentChannelVersions,
  getLatestCounts,
  getStatsPeriod,
  normalizeStatsPeriodDays,
  trimTrailingEmptyLabels,
  prepareChannelDeployHistory,
  buildChannelStatsResponse,
}
