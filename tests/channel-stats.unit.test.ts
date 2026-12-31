import dayjs from 'dayjs'
import utc from 'dayjs/plugin/utc.js'
import { describe, expect, it } from 'vitest'
import { channelStatsTestUtils } from '../backend/functions/_backend/private/channel_stats.ts'

dayjs.extend(utc)

// Reference implementations preserved verbatim from pre-optimization baseline
// to assert bit-for-bit deep-equal parity across edge cases and large inputs.
function refGenerateDateLabels(from: Date, to: Date) {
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

function refBuildDailyReportedCountsByName(
  usage: Array<{ date: string, version_name: string, get: number | null | undefined }>,
  dates: string[],
  versions: string[],
) {
  const counts: Record<string, Record<string, number>> = {}
  dates.forEach((date) => {
    counts[date] = {}
    versions.forEach((version) => {
      counts[date][version] = 0
    })
  })
  usage.forEach((entry) => {
    const date = entry.date
    const version = entry.version_name
    if (!version || counts[date]?.[version] === undefined)
      return
    counts[date][version] += Math.max(0, Math.round(entry.get ?? 0))
  })
  return counts
}

function refFillMissingDailyCounts(
  counts: Record<string, Record<string, number>>,
  dates: string[],
  versions: string[],
  todayLabel: string,
) {
  if (dates.length === 0 || versions.length === 0)
    return counts
  const filled: Record<string, Record<string, number>> = {}
  dates.forEach((date) => {
    filled[date] = {}
    versions.forEach((version) => {
      filled[date][version] = Math.max(0, Math.round(counts[date]?.[version] ?? 0))
    })
  })
  for (let index = 1; index < dates.length; index++) {
    const date = dates[index]
    if (date === todayLabel)
      continue
    const previousDate = dates[index - 1]
    const dayTotal = versions.reduce((sum, version) => sum + (filled[date]?.[version] ?? 0), 0)
    const previousTotal = versions.reduce((sum, version) => sum + (filled[previousDate]?.[version] ?? 0), 0)
    if (dayTotal === 0 && previousTotal > 0) {
      versions.forEach((version) => {
        filled[date][version] = filled[previousDate]?.[version] ?? 0
      })
    }
  }
  return filled
}

function refConvertCountsToPercentagesByName(
  counts: Record<string, Record<string, number>>,
  dates: string[],
  versions: string[],
) {
  const percentages: Record<string, Record<string, number>> = {}
  dates.forEach((date) => {
    const dayData = counts[date] ?? {}
    const total = versions.reduce((sum, version) => sum + (dayData[version] ?? 0), 0)
    percentages[date] = {}
    if (total <= 0) {
      versions.forEach((version) => {
        percentages[date][version] = 0
      })
      return
    }
    const preciseShares = versions.map(version => ((dayData[version] ?? 0) / total) * 100)
    const flooredShares = preciseShares.map(share => Math.floor(share * 10) / 10)
    const flooredSum = flooredShares.reduce((sum, share) => sum + share, 0)
    let unitsToDistribute = Math.max(0, Math.round((100 - flooredSum) * 10))
    const remainderOrder = preciseShares
      .map((share, index) => ({ index, remainder: share - flooredShares[index] }))
      .sort((a, b) => {
        if (b.remainder === a.remainder)
          return a.index - b.index
        return b.remainder - a.remainder
      })
    const roundedShares = [...flooredShares]
    for (let i = 0; i < remainderOrder.length && unitsToDistribute > 0; i++, unitsToDistribute--) {
      const target = remainderOrder[i].index
      roundedShares[target] = Number((roundedShares[target] + 0.1).toFixed(1))
    }
    versions.forEach((version, index) => {
      percentages[date][version] = roundedShares[index] ?? 0
    })
  })
  return percentages
}

function refSelectRecentChannelVersions(
  deploymentHistory: Array<{ version_name: string, deployed_at: string }>,
  currentVersionName: string,
  currentCounts: Record<string, number>,
  limit: number = 10,
) {
  const sortedByRecency = [...deploymentHistory]
    .sort((a, b) => dayjs(b.deployed_at).valueOf() - dayjs(a.deployed_at).valueOf())
    .map(entry => entry.version_name)
  const uniqueRecentDeployed: string[] = []
  for (const versionName of sortedByRecency) {
    if (!versionName || uniqueRecentDeployed.includes(versionName))
      continue
    uniqueRecentDeployed.push(versionName)
    if (uniqueRecentDeployed.length >= limit)
      break
  }
  if (currentVersionName && !uniqueRecentDeployed.includes(currentVersionName)) {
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

function refChannelStatsPipeline(params: {
  deployHistory: Array<{ version_id: number | null | undefined, deployed_at: string | null | undefined, app_versions: { name?: string | null } | null | undefined }>
  usageRows: Array<{ date: string, app_id: string, version_name: string, get: number | null, install: number | null, uninstall: number | null }>
  days: 1 | 3 | 7 | 30
  endDate: Date
  currentVersionName: string
  currentVersionCreatedAt: string | null
  currentCounts: Record<string, number>
  todayLabel: string
}) {
  const { deployHistory, usageRows, days, endDate, currentVersionName, currentVersionCreatedAt, currentCounts, todayLabel } = params
  const deploymentHistory = (deployHistory || [])
    .map((deploy) => {
      const versionName = deploy.app_versions?.name
      if (!versionName || !deploy.deployed_at)
        return null
      return {
        version_name: versionName,
        deployed_at: dayjs(deploy.deployed_at).utc().toISOString(),
      }
    })
    .filter(Boolean) as Array<{ version_name: string, deployed_at: string }>

  const versionIdToName: Record<string, string> = {}
  for (const deploy of (deployHistory || [])) {
    const versionName = deploy.app_versions?.name
    const versionId = deploy.version_id
    if (versionName && versionId !== null && versionId !== undefined)
      versionIdToName[String(versionId)] = versionName
  }
  const knownVersionNames = new Set(Object.values(versionIdToName))
  if (currentVersionName)
    knownVersionNames.add(currentVersionName)

  const currentVersionRelease = deploymentHistory
    .filter(entry => entry.version_name === currentVersionName)
    .sort((a, b) => dayjs(b.deployed_at).valueOf() - dayjs(a.deployed_at).valueOf())[0]
  const currentVersionReleasedAt = currentVersionRelease?.deployed_at
    ?? (currentVersionCreatedAt ? dayjs(currentVersionCreatedAt).utc().toISOString() : null)
  const period = channelStatsTestUtils.getStatsPeriod(days, endDate, currentVersionReleasedAt)

  const dailyVersion = usageRows
    .map((row) => {
      const mapped = knownVersionNames.has(row.version_name) ? undefined : versionIdToName[row.version_name]
      return {
        ...row,
        version_name: mapped ?? row.version_name,
        date: dayjs(row.date).utc().format('YYYY-MM-DD'),
      }
    })
    .filter(row => row.version_name)

  const versionSet = new Set<string>()
  if (currentVersionName)
    versionSet.add(currentVersionName)
  dailyVersion.forEach((row) => {
    if (row.version_name)
      versionSet.add(row.version_name)
  })
  const allVersionNames = [...versionSet]

  const rawAllCountsByDate = refBuildDailyReportedCountsByName(dailyVersion, period.labels, allVersionNames)
  let labels = period.labels
  if (labels.length > 1) {
    for (let index = labels.length - 1; index >= 0; index--) {
      const label = labels[index]
      const total = Object.values(rawAllCountsByDate[label] ?? {}).reduce((sum, value) => sum + Math.round(value ?? 0), 0)
      if (total > 0) {
        labels = labels.slice(0, index + 1)
        break
      }
    }
  }
  const allCountsByDate = refFillMissingDailyCounts(rawAllCountsByDate, labels, allVersionNames, todayLabel)
  const selectedVersions = refSelectRecentChannelVersions(deploymentHistory, currentVersionName, currentCounts, 10)

  const otherVersionsLabel = 'Other versions'
  const visibleVersions = selectedVersions.filter((version, index, versions) => version && versions.indexOf(version) === index)
  const hiddenVersions = allVersionNames.filter(version => !visibleVersions.includes(version))
  const hasOtherVersions = hiddenVersions.some(version => labels.some(label => (allCountsByDate[label]?.[version] ?? 0) > 0))
  const chartVersions = hasOtherVersions ? [...visibleVersions, otherVersionsLabel] : visibleVersions
  const chartCountsByDate: Record<string, Record<string, number>> = {}
  labels.forEach((label) => {
    chartCountsByDate[label] = {}
    visibleVersions.forEach((version) => {
      chartCountsByDate[label][version] = Math.max(0, Math.round(allCountsByDate[label]?.[version] ?? 0))
    })
    if (hasOtherVersions) {
      chartCountsByDate[label][otherVersionsLabel] = hiddenVersions.reduce((sum, version) => {
        return sum + Math.max(0, Math.round(allCountsByDate[label]?.[version] ?? 0))
      }, 0)
    }
  })

  const activeVersions = chartVersions.filter((version) => {
    if (version === currentVersionName)
      return true
    return labels.some(label => (chartCountsByDate[label]?.[version] ?? 0) > 0)
  })
  const percentagesByDate = refConvertCountsToPercentagesByName(chartCountsByDate, labels, activeVersions)
  const datasets = activeVersions.map(version => ({
    label: version,
    data: labels.map(date => percentagesByDate[date]?.[version] ?? 0),
    metaCounts: labels.map(date => Math.round(chartCountsByDate[date]?.[version] ?? 0)),
  }))
  const dailyTotals = labels.map(label => Object.values(allCountsByDate[label] ?? {}).reduce((sum, value) => sum + Math.round(value ?? 0), 0))

  let latestDailyCounts: Record<string, number> = {}
  if (labels.length > 0) {
    let found = false
    for (let index = labels.length - 1; index >= 0; index--) {
      const counts = allCountsByDate[labels[index]] ?? {}
      const total = Object.values(counts).reduce((sum, value) => sum + value, 0)
      if (total > 0) {
        latestDailyCounts = counts
        found = true
        break
      }
    }
    if (!found)
      latestDailyCounts = allCountsByDate[labels[labels.length - 1]] ?? {}
  }

  const totalDevices = Object.values(latestDailyCounts).reduce((sum, value) => sum + Math.round(value ?? 0), 0)
  const devicesOnCurrent = currentVersionName ? Math.round(latestDailyCounts[currentVersionName] ?? 0) : 0
  const percentOnCurrent = totalDevices > 0 ? Math.round((devicesOnCurrent / totalDevices) * 1000) / 10 : 0
  const deploymentHistorySorted = [...deploymentHistory].sort((a, b) => dayjs(b.deployed_at).valueOf() - dayjs(a.deployed_at).valueOf())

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

function sparseToDense(
  sparse: Map<string, ReadonlyMap<string, number>>,
  dates: string[],
  versions: string[],
): Record<string, Record<string, number>> {
  const out: Record<string, Record<string, number>> = {}
  for (const date of dates) {
    out[date] = {}
    const day = sparse.get(date)
    for (const version of versions) {
      out[date][version] = day?.get(version) ?? 0
    }
  }
  return out
}

describe('channel stats helpers', () => {
  it('generateDateLabels builds an inclusive range', () => {
    const labels = channelStatsTestUtils.generateDateLabels(
      new Date('2024-12-01T10:00:00Z'),
      new Date('2024-12-03T22:00:00Z'),
    )

    expect(labels).toEqual([
      '2024-12-01',
      '2024-12-02',
      '2024-12-03',
    ])
  })

  it('getStatsPeriod starts at the current release when it is inside the 30-day window', () => {
    const period = channelStatsTestUtils.getStatsPeriod(
      30,
      new Date('2024-12-30T22:00:00Z'),
      '2024-12-25T10:00:00Z',
    )

    expect(period.startReason).toBe('current_version_release')
    expect(period.labels[0]).toBe('2024-12-25')
    expect(period.actualDays).toBe(6)
  })

  it('getStatsPeriod keeps the requested window when the current release is older than 30 days', () => {
    const period = channelStatsTestUtils.getStatsPeriod(
      30,
      new Date('2024-12-30T22:00:00Z'),
      '2024-10-01T10:00:00Z',
    )

    expect(period.startReason).toBe('requested_days')
    expect(period.labels[0]).toBe('2024-12-01')
    expect(period.actualDays).toBe(30)
  })

  it.concurrent('normalizeStatsPeriodDays only accepts supported presets', () => {
    expect(channelStatsTestUtils.normalizeStatsPeriodDays(undefined)).toBe(30)
    expect(channelStatsTestUtils.normalizeStatsPeriodDays(1)).toBe(1)
    expect(channelStatsTestUtils.normalizeStatsPeriodDays(3)).toBe(3)
    expect(channelStatsTestUtils.normalizeStatsPeriodDays(7)).toBe(7)
    expect(channelStatsTestUtils.normalizeStatsPeriodDays(30)).toBe(30)
    expect(channelStatsTestUtils.normalizeStatsPeriodDays(29)).toBeNull()
    expect(channelStatsTestUtils.normalizeStatsPeriodDays(1.5)).toBeNull()
  })

  it.concurrent('trimTrailingEmptyLabels removes trailing empty days from multi-day periods', () => {
    const labels = ['2024-12-01', '2024-12-02', '2024-12-03']
    const countsByDate = {
      '2024-12-01': { '1.0.0': 2 },
      '2024-12-02': { '1.0.0': 5 },
      '2024-12-03': { '1.0.0': 0 },
    }

    expect(channelStatsTestUtils.trimTrailingEmptyLabels(labels, countsByDate)).toEqual(['2024-12-01', '2024-12-02'])
  })

  it.concurrent('trimTrailingEmptyLabels keeps a one-day period even when it is empty', () => {
    const labels = ['2024-12-03']
    const countsByDate = {
      '2024-12-03': { '1.0.0': 0 },
    }

    expect(channelStatsTestUtils.trimTrailingEmptyLabels(labels, countsByDate)).toEqual(labels)
  })

  it('fillMissingDailyCounts carries forward historical zero days', () => {
    const versions = ['1.0.0', '1.1.0']
    const labels = ['2024-12-01', '2024-12-02', '2024-12-03']
    const source = {
      '2024-12-01': { '1.0.0': 4, '1.1.0': 6 },
      '2024-12-02': { '1.0.0': 0, '1.1.0': 0 },
      '2024-12-03': { '1.0.0': 5, '1.1.0': 5 },
    }

    const result = channelStatsTestUtils.fillMissingDailyCounts(source, labels, versions, '2024-12-10')
    expect(result['2024-12-02']).toEqual({ '1.0.0': 4, '1.1.0': 6 })
  })

  it('getLatestCounts returns the last label snapshot', () => {
    const labels = ['2024-12-01', '2024-12-02', '2024-12-03']
    const countsByDate = {
      '2024-12-01': { '1.0.0': 2, '1.1.0': 1 },
      '2024-12-02': { '1.0.0': 3, '1.1.0': 2 },
      '2024-12-03': { '1.0.0': 5, '1.1.0': 4 },
    }

    const result = channelStatsTestUtils.getLatestCounts(labels, countsByDate)
    expect(result).toEqual({ '1.0.0': 5, '1.1.0': 4 })
  })

  it('getLatestCounts falls back to latest non-zero snapshot when trailing day is empty', () => {
    const labels = ['2024-12-01', '2024-12-02', '2024-12-03']
    const countsByDate = {
      '2024-12-01': { '1.0.0': 2, '1.1.0': 1 },
      '2024-12-02': { '1.0.0': 5, '1.1.0': 4 },
      '2024-12-03': { '1.0.0': 0, '1.1.0': 0 },
    }

    const result = channelStatsTestUtils.getLatestCounts(labels, countsByDate)
    expect(result).toEqual({ '1.0.0': 5, '1.1.0': 4 })
  })

  it('convertCountsToPercentagesByName keeps rounded totals at exactly 100', () => {
    const counts = {
      '2024-12-01': { '1.0.0': 1, '1.1.0': 1, '1.2.0': 1 },
    }
    const dates = ['2024-12-01']
    const versions = ['1.0.0', '1.1.0', '1.2.0']

    const percentages = channelStatsTestUtils.convertCountsToPercentagesByName(counts as any, dates, versions)
    const total = versions.reduce((sum, version) => sum + percentages['2024-12-01'][version], 0)

    expect(total).toBeCloseTo(100, 5)
  })

  it('selectRecentChannelVersions returns at most 10 latest deployed versions', () => {
    const deploymentHistory = Array.from({ length: 12 }, (_, index) => ({
      version_name: `1.${index}.0`,
      deployed_at: new Date(`2024-12-${String(index + 1).padStart(2, '0')}T00:00:00Z`).toISOString(),
    }))

    const versions = channelStatsTestUtils.selectRecentChannelVersions(deploymentHistory, '1.11.0', {}, 10)

    expect(versions).toHaveLength(10)
    expect(versions[0]).toBe('1.11.0')
    expect(versions[9]).toBe('1.2.0')
  })
})

describe('channel stats sparse & precomputed-timestamp parity', () => {
  it('generateDateLabels matches reference across invalid, reversed, leap-year, and 365-day ranges', () => {
    const cases: Array<[Date, Date]> = [
      [new Date('2024-12-03T00:00:00Z'), new Date('2024-12-01T00:00:00Z')],
      [new Date('2024-02-27T18:00:00Z'), new Date('2024-03-02T02:00:00Z')],
      [new Date('2024-12-30T23:59:59Z'), new Date('2025-01-02T00:00:01Z')],
      [new Date('2024-01-01T00:00:00Z'), new Date('2024-12-31T23:59:59Z')],
      [new Date('invalid'), new Date('2024-12-01T00:00:00Z')],
      [new Date('2024-12-01T00:00:00Z'), new Date('invalid')],
    ]
    for (const [from, to] of cases) {
      expect(channelStatsTestUtils.generateDateLabels(from, to)).toEqual(refGenerateDateLabels(from, to))
    }
  })

  it('dense and sparse count/fill/percentage helpers match reference across empty, sparse, dense, and duplicate-version inputs', () => {
    const scenarios = [
      {
        name: 'empty',
        dates: [] as string[],
        versions: [] as string[],
        usage: [] as Array<{ date: string, version_name: string, get: number | null | undefined }>,
        todayLabel: '2024-12-10',
      },
      {
        name: 'sparse with gaps, today skip, negative/null/fractional gets, and unknown dates/versions',
        dates: ['2024-12-01', '2024-12-02', '2024-12-03', '2024-12-04', '2024-12-05', '2024-12-06'],
        versions: ['1.0.0', '1.1.0', '1.2.0', '1.3.0', '1.4.0'],
        usage: [
          { date: '2024-12-01', version_name: '1.0.0', get: 0 },
          { date: '2024-12-02', version_name: '1.0.0', get: 1 },
          { date: '2024-12-02', version_name: '1.1.0', get: 1 },
          { date: '2024-12-02', version_name: '1.2.0', get: 1 },
          { date: '2024-12-02', version_name: '1.0.0', get: 0.4 },
          { date: '2024-12-02', version_name: '1.3.0', get: -5 },
          { date: '2024-12-02', version_name: '1.4.0', get: null },
          { date: '2024-12-02', version_name: '', get: 50 },
          { date: '2024-12-02', version_name: 'unlisted', get: 50 },
          { date: '2024-11-30', version_name: '1.0.0', get: 50 },
          // 2024-12-03 is missing -> carried forward from 2024-12-02
          // 2024-12-04 is todayLabel and empty -> stays 0
          // 2024-12-05 is after empty todayLabel -> stays 0
          { date: '2024-12-06', version_name: '1.1.0', get: 29 },
          { date: '2024-12-06', version_name: '1.2.0', get: 71 },
        ],
        todayLabel: '2024-12-04',
      },
      {
        name: 'duplicate version names and tied remainders',
        dates: ['2024-12-01', '2024-12-02'],
        versions: ['1.0.0', '1.1.0', '1.0.0', '1.2.0'],
        usage: [
          { date: '2024-12-01', version_name: '1.0.0', get: 2 },
          { date: '2024-12-01', version_name: '1.1.0', get: 3 },
          { date: '2024-12-01', version_name: '1.2.0', get: 3 },
        ],
        todayLabel: '2024-12-10',
      },
      {
        name: 'large sparse version list (60 versions, 3 active per day) triggering sparse percentage fast path',
        dates: channelStatsTestUtils.generateDateLabels(new Date('2024-10-01T00:00:00Z'), new Date('2024-10-30T00:00:00Z')),
        versions: Array.from({ length: 60 }, (_, i) => `2.${i}.0`),
        usage: [
          { date: '2024-10-02', version_name: '2.0.0', get: 1 },
          { date: '2024-10-02', version_name: '2.19.0', get: 1 },
          { date: '2024-10-02', version_name: '2.59.0', get: 1 },
          { date: '2024-10-05', version_name: '2.7.0', get: 17 },
          { date: '2024-10-05', version_name: '2.23.0', get: 29 },
          { date: '2024-10-05', version_name: '2.41.0', get: 13 },
          { date: '2024-10-05', version_name: '2.55.0', get: 11 },
        ],
        todayLabel: '2024-10-30',
      },
    ]

    for (const scenario of scenarios) {
      const refRaw = refBuildDailyReportedCountsByName(scenario.usage, scenario.dates, scenario.versions)
      const optDenseRaw = channelStatsTestUtils.buildDailyReportedCountsByName(scenario.usage, scenario.dates, scenario.versions)
      const optSparseRaw = channelStatsTestUtils.buildSparseDailyReportedCountsByName(scenario.usage, scenario.dates, scenario.versions)

      expect(optDenseRaw, `${scenario.name}: dense raw`).toEqual(refRaw)
      expect(sparseToDense(optSparseRaw, scenario.dates, scenario.versions), `${scenario.name}: sparse raw`).toEqual(refRaw)

      const refFilled = refFillMissingDailyCounts(refRaw, scenario.dates, scenario.versions, scenario.todayLabel)
      const optDenseFilled = channelStatsTestUtils.fillMissingDailyCounts(optDenseRaw, scenario.dates, scenario.versions, scenario.todayLabel)
      const optSparseFilled = channelStatsTestUtils.fillMissingSparseDailyCounts(optSparseRaw, scenario.dates, scenario.versions, scenario.todayLabel)

      expect(optDenseFilled, `${scenario.name}: dense filled`).toEqual(refFilled)
      expect(sparseToDense(optSparseFilled, scenario.dates, scenario.versions), `${scenario.name}: sparse filled`).toEqual(refFilled)

      const refPct = refConvertCountsToPercentagesByName(refFilled, scenario.dates, scenario.versions)
      const optDensePct = channelStatsTestUtils.convertCountsToPercentagesByName(optDenseFilled, scenario.dates, scenario.versions)
      const optSparsePct = channelStatsTestUtils.convertSparseCountsToPercentagesByName(optSparseFilled, scenario.dates, scenario.versions)

      expect(optDensePct, `${scenario.name}: dense pct`).toEqual(refPct)
      expect(sparseToDense(optSparsePct, scenario.dates, scenario.versions), `${scenario.name}: sparse pct`).toEqual(refPct)
    }
  })

  it('selectRecentChannelVersions matches reference on equal timestamps, invalid timestamps, duplicates, and currentCounts fallback', () => {
    const tiedHistory = [
      { version_name: '1.0.0', deployed_at: '2024-12-01T12:00:00.000Z' },
      { version_name: '1.1.0', deployed_at: '2024-12-01T12:00:00.000Z' },
      { version_name: '1.2.0', deployed_at: '2024-12-01T12:00:00.000Z' },
      { version_name: '1.1.0', deployed_at: '2024-12-05T08:00:00.000Z' },
      { version_name: '', deployed_at: '2024-12-06T08:00:00.000Z' },
      { version_name: '1.3.0', deployed_at: 'not-a-valid-date' },
      { version_name: '1.4.0', deployed_at: '' },
      { version_name: '1.5.0', deployed_at: '2024-12-04' },
    ]
    expect(channelStatsTestUtils.selectRecentChannelVersions(tiedHistory, '1.9.0', {}, 4)).toEqual(
      refSelectRecentChannelVersions(tiedHistory, '1.9.0', {}, 4),
    )
    expect(channelStatsTestUtils.selectRecentChannelVersions(tiedHistory, '1.1.0', {}, 4)).toEqual(
      refSelectRecentChannelVersions(tiedHistory, '1.1.0', {}, 4),
    )
    // Empty history falls back to currentCounts sorted descending
    const currentCounts = { '1.0.0': 10, '2.0.0': 50, '1.5.0': 50, '3.0.0': 5 }
    expect(channelStatsTestUtils.selectRecentChannelVersions([], '', currentCounts, 3)).toEqual(
      refSelectRecentChannelVersions([], '', currentCounts, 3),
    )
    // Empty history + currentVersionName prepends currentVersionName
    expect(channelStatsTestUtils.selectRecentChannelVersions([], '9.9.9', currentCounts, 3)).toEqual(
      refSelectRecentChannelVersions([], '9.9.9', currentCounts, 3),
    )
  })

  it('full channel stats pipeline produces bit-for-bit identical JSON across empty, legacy-id, tied-history, and large realistic inputs', () => {
    const endDate = new Date('2025-03-31T23:59:59.999Z')
    const todayLabel = '2025-03-31'

    const makeLargeScenario = () => {
      const deployHistory: Array<{ version_id: number | null, deployed_at: string | null, app_versions: { name?: string | null } | null }> = []
      for (let i = 0; i < 250; i++) {
        // Ascending deploy order matching SQL ORDER BY deployed_at ASC, with duplicate version names and ties
        const dayOffset = Math.floor(i / 4)
        const deployedAt = new Date(Date.UTC(2024, 9, 1 + dayOffset, i % 6, 0, 0)).toISOString()
        deployHistory.push({
          version_id: i + 1,
          deployed_at: deployedAt,
          app_versions: { name: `1.${i % 180}.0` },
        })
      }
      // Include a real numeric bundle name ("42") AND a legacy id ("12") AND null entries
      deployHistory.push({ version_id: 999, deployed_at: '2025-03-10T10:00:00.000Z', app_versions: { name: '42' } })
      deployHistory.push({ version_id: 1000, deployed_at: null, app_versions: { name: 'null-date' } })
      deployHistory.push({ version_id: 1001, deployed_at: '2025-03-11T10:00:00.000Z', app_versions: null })

      const usageRows: Array<{ date: string, app_id: string, version_name: string, get: number | null, install: number | null, uninstall: number | null }> = []
      const allDays = channelStatsTestUtils.generateDateLabels(new Date('2025-03-01T00:00:00Z'), new Date('2025-03-31T00:00:00Z'))
      for (let d = 0; d < allDays.length; d++) {
        // Leave day 10-12 empty to test gap carry-forward and last 2 days empty to test trailing trim
        if ((d >= 10 && d <= 12) || d >= allDays.length - 2)
          continue
        const dateIso = `${allDays[d]}T00:00:00.000Z`
        for (let v = 0; v < 40; v++) {
          const versionIdx = (d * 3 + v) % 180
          usageRows.push({
            date: dateIso,
            app_id: 'com.example.large',
            version_name: v === 0 ? '12' : v === 1 ? '42' : `1.${versionIdx}.0`,
            get: ((d + 1) * (v + 3)) % 17,
            install: 0,
            uninstall: 0,
          })
        }
      }

      return {
        name: 'large realistic 250-deploy 180-version channel',
        deployHistory,
        usageRows,
        days: 30 as const,
        endDate,
        currentVersionName: '1.179.0',
        currentVersionCreatedAt: '2025-03-01T00:00:00.000Z',
        currentCounts: { '1.179.0': 420, '1.178.0': 110, '1.177.0': 45 },
        todayLabel,
      }
    }

    const scenarios: Array<Parameters<typeof refChannelStatsPipeline>[0] & { name: string }> = [
      {
        name: 'completely empty channel',
        deployHistory: [],
        usageRows: [],
        days: 7 as const,
        endDate,
        currentVersionName: '',
        currentVersionCreatedAt: null,
        currentCounts: {},
        todayLabel,
      },
      {
        name: 'created_at fallback when current version missing from deploy history + single day period',
        deployHistory: [
          { version_id: 1, deployed_at: '2025-03-20T00:00:00Z', app_versions: { name: '1.0.0' } },
        ],
        usageRows: [
          { date: '2025-03-31T12:00:00Z', app_id: 'com.example.app', version_name: '1', get: 15, install: 0, uninstall: 0 },
          { date: '2025-03-31T12:00:00Z', app_id: 'com.example.app', version_name: '2.0.0', get: 0, install: 0, uninstall: 0 },
        ],
        days: 1 as const,
        endDate,
        currentVersionName: '2.0.0',
        currentVersionCreatedAt: '2025-03-28T05:00:00Z',
        currentCounts: { '1.0.0': 15 },
        todayLabel,
      },
      {
        name: 'version literally named Other versions alongside hidden versions',
        deployHistory: [
          { version_id: 1, deployed_at: '2025-03-25T00:00:00Z', app_versions: { name: 'Other versions' } },
          ...Array.from({ length: 12 }, (_, i) => ({
            version_id: i + 2,
            deployed_at: `2025-03-${String(10 + i).padStart(2, '0')}T00:00:00Z`,
            app_versions: { name: `v${i}` },
          })),
        ],
        usageRows: [
          { date: '2025-03-29', app_id: 'com.example.edge', version_name: 'Other versions', get: 10, install: 0, uninstall: 0 },
          { date: '2025-03-29', app_id: 'com.example.edge', version_name: 'v0', get: 5, install: 0, uninstall: 0 },
          { date: '2025-03-29', app_id: 'com.example.edge', version_name: 'v11', get: 15, install: 0, uninstall: 0 },
          { date: '2025-03-30', app_id: 'com.example.edge', version_name: 'v11', get: 20, install: 0, uninstall: 0 },
        ],
        days: 7 as const,
        endDate,
        currentVersionName: 'v11',
        currentVersionCreatedAt: null,
        currentCounts: {},
        todayLabel,
      },
      makeLargeScenario(),
    ]

    for (const scenario of scenarios) {
      const refResult = refChannelStatsPipeline(scenario)

      const prepared = channelStatsTestUtils.prepareChannelDeployHistory(
        scenario.deployHistory,
        scenario.currentVersionName,
        scenario.currentVersionCreatedAt,
      )
      const period = channelStatsTestUtils.getStatsPeriod(
        scenario.days,
        scenario.endDate,
        prepared.currentVersionReleasedAt,
      )
      const optResult = channelStatsTestUtils.buildChannelStatsResponse({
        usageRows: scenario.usageRows,
        period,
        currentVersionName: scenario.currentVersionName,
        currentVersionReleasedAt: prepared.currentVersionReleasedAt,
        deploymentHistorySorted: prepared.deploymentHistorySorted,
        versionIdToName: prepared.versionIdToName,
        knownVersionNames: prepared.knownVersionNames,
        currentCounts: scenario.currentCounts,
        todayLabel: scenario.todayLabel,
      })

      expect(optResult, scenario.name).toEqual(refResult)
      // Verify exact JSON shape and key ordering
      expect(JSON.stringify(optResult), `${scenario.name} JSON order`).toBe(JSON.stringify(refResult))
    }
  })
})
