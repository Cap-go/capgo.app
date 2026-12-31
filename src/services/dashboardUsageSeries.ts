import type { AppUsageByApp } from './console'
import { bytesToGb, getDaysBetweenDates } from './conversion'

type UsageSeries = Record<'mau' | 'storageByteHours' | 'bandwidth', number[]>

function emptySeries(length: number): UsageSeries {
  return {
    mau: Array.from({ length }).fill(undefined) as number[],
    storageByteHours: Array.from({ length }).fill(undefined) as number[],
    bandwidth: Array.from({ length }).fill(undefined) as number[],
  }
}

// All three series end today. Compute their shared UTC offset once, including
// the leading gap when a billing cycle extends beyond the available 30 days.
export function createBillingProjector(billingStart: Date, todayUtc: Date) {
  const length = getDaysBetweenDates(billingStart, todayUtc) + 1
  const offset = length - 30
  const first = billingStart > todayUtc ? 30 : Math.max(0, -offset)

  return (full: UsageSeries) => {
    const result = emptySeries(length)
    for (let i = first; i < 30; i++) {
      result.mau[i + offset] = full.mau[i]
      result.storageByteHours[i + offset] = full.storageByteHours[i]
      result.bandwidth[i + offset] = full.bandwidth[i]
    }
    return result
  }
}

export function createUsageDayIndex(start: Date) {
  const dayMs = 24 * 60 * 60 * 1000
  const startDay = Math.floor(start.getTime() / dayMs)
  return (date: string | Date) => Math.floor((typeof date === 'string' ? Date.parse(date) : date.getTime()) / dayMs) - startDay
}

export function buildUsageByApp(rows: readonly Readonly<AppUsageByApp>[], last30DaysStart: Date) {
  const mau: Record<string, number[]> = {}
  const storageByteHours: Record<string, number[]> = {}
  const bandwidth: Record<string, number[]> = {}
  const dayIndex = createUsageDayIndex(last30DaysStart)
  const indices = new Map<string, number>()
  for (const item of rows) {
    const { app_id: appId, date } = item
    if (!Object.hasOwn(mau, appId)) {
      const series = emptySeries(30)
      mau[appId] = series.mau
      storageByteHours[appId] = series.storageByteHours
      bandwidth[appId] = series.bandwidth
    }
    let index = indices.get(date)
    if (index === undefined) {
      index = dayIndex(date)
      indices.set(date, index)
    }
    if (index >= 0 && index < 30) {
      mau[appId][index] = item.mau
      storageByteHours[appId][index] = bytesToGb(item.storage_byte_hours ?? 0, 2)
      bandwidth[appId][index] = bytesToGb(item.bandwidth ?? 0, 2)
    }
  }
  return { mau, storageByteHours, bandwidth }
}
