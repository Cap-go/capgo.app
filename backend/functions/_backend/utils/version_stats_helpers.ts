export interface VersionUsageLike {
  date: string
  version_name: string
  get: number | null | undefined
}

export type DailyVersionMap = Record<string, Record<string, number>>
export type SparseDailyVersionMap = Map<string, ReadonlyMap<string, number>>

interface RemainderEntry {
  index: number
  remainder: number
}

function compareRemainderDescending(a: RemainderEntry, b: RemainderEntry): number {
  if (b.remainder === a.remainder)
    return a.index - b.index
  return b.remainder - a.remainder
}

function distributeRoundedPercentages(
  rawCounts: number[],
  total: number,
): number[] {
  const len = rawCounts.length
  const roundedShares = Array.from<number>({ length: len })
  const positiveRemainders: RemainderEntry[] = []
  let flooredSum = 0

  for (let i = 0; i < len; i++) {
    const count = rawCounts[i]
    if (count === 0) {
      roundedShares[i] = 0
      continue
    }
    const share = (count / total) * 100
    const floored = Math.floor(share * 10) / 10
    roundedShares[i] = floored
    flooredSum += floored
    const remainder = share - floored
    if (remainder > 0)
      positiveRemainders.push({ index: i, remainder })
  }

  let unitsToDistribute = Math.max(0, Math.round((100 - flooredSum) * 10))
  if (unitsToDistribute === 0)
    return roundedShares

  let remainderOrder: RemainderEntry[]
  if (unitsToDistribute <= positiveRemainders.length) {
    remainderOrder = positiveRemainders
  }
  else {
    // Fallback only reachable with negative counts or non-finite values.
    remainderOrder = Array.from<RemainderEntry>({ length: len })
    for (let i = 0; i < len; i++) {
      const count = rawCounts[i]
      const share = count === 0 ? 0 : (count / total) * 100
      remainderOrder[i] = { index: i, remainder: share - roundedShares[i] }
    }
  }

  remainderOrder.sort(compareRemainderDescending)
  const limit = Math.min(unitsToDistribute, remainderOrder.length)
  for (let i = 0; i < limit; i++) {
    const target = remainderOrder[i].index
    roundedShares[target] = Number((roundedShares[target] + 0.1).toFixed(1))
  }

  return roundedShares
}

function isReadonlySet(value: readonly string[] | ReadonlySet<string>): value is ReadonlySet<string> {
  return value instanceof Set
}

export function buildSparseDailyReportedCountsByName(
  usage: VersionUsageLike[],
  dates: readonly string[],
  versions: readonly string[] | ReadonlySet<string>,
): SparseDailyVersionMap {
  const counts = new Map<string, Map<string, number>>()
  if (dates.length === 0 || usage.length === 0)
    return counts

  const validDates = new Set(dates)
  const validVersions = isReadonlySet(versions) ? versions : new Set(versions)
  if (validDates.size === 0 || validVersions.size === 0)
    return counts

  for (let i = 0; i < usage.length; i++) {
    const entry = usage[i]
    const version = entry.version_name
    if (!version || !validVersions.has(version))
      continue
    const date = entry.date
    if (!validDates.has(date))
      continue
    const rounded = Math.max(0, Math.round(entry.get ?? 0))
    if (rounded === 0)
      continue
    let dayCounts = counts.get(date)
    if (!dayCounts) {
      dayCounts = new Map<string, number>()
      counts.set(date, dayCounts)
    }
    dayCounts.set(version, (dayCounts.get(version) ?? 0) + rounded)
  }

  return counts
}

export function fillMissingSparseDailyCounts(
  counts: SparseDailyVersionMap,
  dates: readonly string[],
  versions: readonly string[] | ReadonlySet<string>,
  todayLabel: string = new Date().toISOString().slice(0, 10),
): SparseDailyVersionMap {
  const versionCount = isReadonlySet(versions) ? versions.size : versions.length
  if (dates.length === 0 || versionCount === 0)
    return counts

  const validVersions = isReadonlySet(versions) ? versions : new Set(versions)
  const filled = new Map<string, ReadonlyMap<string, number>>()
  const dayTotals = new Map<string, number>()
  const visitedDates = new Set<string>()

  for (let i = 0; i < dates.length; i++) {
    const date = dates[i]
    if (visitedDates.has(date))
      continue
    visitedDates.add(date)

    const sourceDay = counts.get(date)
    if (!sourceDay || sourceDay.size === 0)
      continue

    const sanitized = new Map<string, number>()
    let total = 0
    for (const [version, raw] of sourceDay) {
      if (!validVersions.has(version))
        continue
      const value = Math.max(0, Math.round(raw ?? 0))
      if (value !== 0) {
        sanitized.set(version, value)
        total += value
      }
    }
    if (sanitized.size > 0) {
      filled.set(date, sanitized)
      dayTotals.set(date, total)
    }
  }

  for (let index = 1; index < dates.length; index++) {
    const date = dates[index]
    if (date === todayLabel)
      continue

    const dayTotal = dayTotals.get(date) ?? 0
    if (dayTotal !== 0)
      continue

    const previousDate = dates[index - 1]
    const previousTotal = dayTotals.get(previousDate) ?? 0
    if (previousTotal > 0) {
      const previousDay = filled.get(previousDate)
      if (previousDay) {
        filled.set(date, previousDay)
        dayTotals.set(date, previousTotal)
      }
    }
  }

  return filled
}

export function convertSparseCountsToPercentagesByName(
  counts: SparseDailyVersionMap,
  dates: readonly string[],
  versions: readonly string[],
): SparseDailyVersionMap {
  const percentages = new Map<string, Map<string, number>>()
  const versionCount = versions.length
  if (dates.length === 0 || versionCount === 0)
    return percentages

  const versionIndex = new Map<string, number>()
  let hasDuplicateVersions = false
  for (let i = 0; i < versionCount; i++) {
    const version = versions[i]
    if (versionIndex.has(version)) {
      hasDuplicateVersions = true
      break
    }
    versionIndex.set(version, i)
  }

  const denseCounts = Array.from<number>({ length: versionCount })

  for (let d = 0; d < dates.length; d++) {
    const date = dates[d]
    const dayCounts = counts.get(date)
    if (!dayCounts || dayCounts.size === 0)
      continue

    // Sparse path for large unique version lists when few versions are active on this day.
    if (!hasDuplicateVersions && versionCount > 16 && dayCounts.size * 2 < versionCount) {
      const activeIndices: number[] = []
      const activeVersions: string[] = []
      const activeCounts: number[] = []
      let total = 0

      for (const [version, raw] of dayCounts) {
        const index = versionIndex.get(version)
        if (index === undefined || raw === 0)
          continue
        activeIndices.push(index)
        activeVersions.push(version)
        activeCounts.push(raw)
        total += raw
      }

      if (total <= 0)
        continue

      const activeLen = activeCounts.length
      const roundedShares = Array.from<number>({ length: activeLen })
      const positiveRemainders: RemainderEntry[] = []
      let flooredSum = 0

      for (let i = 0; i < activeLen; i++) {
        const share = (activeCounts[i] / total) * 100
        const floored = Math.floor(share * 10) / 10
        roundedShares[i] = floored
        flooredSum += floored
        const remainder = share - floored
        if (remainder > 0)
          positiveRemainders.push({ index: i, remainder })
      }

      const unitsToDistribute = Math.max(0, Math.round((100 - flooredSum) * 10))
      if (unitsToDistribute > 0 && unitsToDistribute <= positiveRemainders.length) {
        positiveRemainders.sort((a, b) => {
          if (b.remainder === a.remainder)
            return activeIndices[a.index] - activeIndices[b.index]
          return b.remainder - a.remainder
        })
        for (let i = 0; i < unitsToDistribute; i++) {
          const target = positiveRemainders[i].index
          roundedShares[target] = Number((roundedShares[target] + 0.1).toFixed(1))
        }
      }
      else if (unitsToDistribute > 0) {
        // Rare fallback (e.g. negative counts): run exact full distribution.
        for (let i = 0; i < versionCount; i++) {
          denseCounts[i] = dayCounts.get(versions[i]) ?? 0
        }
        const fullShares = distributeRoundedPercentages(denseCounts, total)
        const dayPercentages = new Map<string, number>()
        for (let i = 0; i < versionCount; i++) {
          if (fullShares[i] !== 0)
            dayPercentages.set(versions[i], fullShares[i])
        }
        if (dayPercentages.size > 0)
          percentages.set(date, dayPercentages)
        continue
      }

      const dayPercentages = new Map<string, number>()
      for (let i = 0; i < activeLen; i++) {
        if (roundedShares[i] !== 0)
          dayPercentages.set(activeVersions[i], roundedShares[i])
      }
      if (dayPercentages.size > 0)
        percentages.set(date, dayPercentages)
      continue
    }

    let total = 0
    for (let i = 0; i < versionCount; i++) {
      const value = dayCounts.get(versions[i]) ?? 0
      denseCounts[i] = value
      total += value
    }

    if (total <= 0)
      continue

    const roundedShares = distributeRoundedPercentages(denseCounts, total)
    const dayPercentages = new Map<string, number>()
    for (let i = 0; i < versionCount; i++) {
      const share = roundedShares[i]
      if (share !== 0)
        dayPercentages.set(versions[i], share)
      else if (hasDuplicateVersions)
        dayPercentages.delete(versions[i])
    }
    if (dayPercentages.size > 0)
      percentages.set(date, dayPercentages)
  }

  return percentages
}

function createDailyVersionMap(dates: string[], versions: string[]) {
  const counts: DailyVersionMap = {}
  const dateLen = dates.length
  const versionLen = versions.length

  for (let d = 0; d < dateLen; d++) {
    const dayCounts: Record<string, number> = {}
    for (let v = 0; v < versionLen; v++) {
      dayCounts[versions[v]] = 0
    }
    counts[dates[d]] = dayCounts
  }

  return counts
}

export function buildDailyReportedCountsByName(
  usage: VersionUsageLike[],
  dates: string[],
  versions: string[],
) {
  const counts = createDailyVersionMap(dates, versions)
  const validDates = new Set(dates)
  const validVersions = new Set(versions)

  for (let i = 0; i < usage.length; i++) {
    const entry = usage[i]
    const version = entry.version_name
    if (!version || !validVersions.has(version))
      continue
    const date = entry.date
    if (!validDates.has(date))
      continue
    counts[date][version] += Math.max(0, Math.round(entry.get ?? 0))
  }

  return counts
}

export function fillMissingDailyCounts(
  counts: DailyVersionMap,
  dates: string[],
  versions: string[],
  todayLabel: string = new Date().toISOString().slice(0, 10),
) {
  const dateLen = dates.length
  const versionLen = versions.length
  if (dateLen === 0 || versionLen === 0)
    return counts

  const filled: DailyVersionMap = {}
  const dayTotals = new Map<string, number>()

  for (let d = 0; d < dateLen; d++) {
    const date = dates[d]
    const sourceDay = counts[date]
    const dayFilled: Record<string, number> = {}
    let total = 0
    for (let v = 0; v < versionLen; v++) {
      const version = versions[v]
      const value = Math.max(0, Math.round(sourceDay?.[version] ?? 0))
      dayFilled[version] = value
      total += value
    }
    filled[date] = dayFilled
    dayTotals.set(date, total)
  }

  for (let index = 1; index < dateLen; index++) {
    const date = dates[index]
    if (date === todayLabel)
      continue

    const dayTotal = dayTotals.get(date) ?? 0
    if (dayTotal !== 0)
      continue

    const previousDate = dates[index - 1]
    const previousTotal = dayTotals.get(previousDate) ?? 0
    if (previousTotal > 0) {
      const currentDay = filled[date]
      const previousDay = filled[previousDate]
      for (let v = 0; v < versionLen; v++) {
        const version = versions[v]
        currentDay[version] = previousDay?.[version] ?? 0
      }
      dayTotals.set(date, previousTotal)
    }
  }

  return filled
}

export function convertCountsToPercentagesByName(
  counts: DailyVersionMap,
  dates: string[],
  versions: string[],
) {
  const percentages: DailyVersionMap = {}
  const dateLen = dates.length
  const versionLen = versions.length
  const rawCounts = Array.from<number>({ length: versionLen })

  for (let d = 0; d < dateLen; d++) {
    const date = dates[d]
    const dayData = counts[date]
    let total = 0

    for (let v = 0; v < versionLen; v++) {
      const value = dayData?.[versions[v]] ?? 0
      rawCounts[v] = value
      total += value
    }

    const dayPercentages: Record<string, number> = {}
    if (total <= 0) {
      for (let v = 0; v < versionLen; v++) {
        dayPercentages[versions[v]] = 0
      }
      percentages[date] = dayPercentages
      continue
    }

    const roundedShares = distributeRoundedPercentages(rawCounts, total)
    for (let v = 0; v < versionLen; v++) {
      dayPercentages[versions[v]] = roundedShares[v] ?? 0
    }
    percentages[date] = dayPercentages
  }

  return percentages
}
