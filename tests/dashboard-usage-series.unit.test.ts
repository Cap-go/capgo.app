import { describe, expect, it } from 'vitest'
import { buildUsageByApp, createBillingProjector } from '../src/services/dashboardUsageSeries'

describe('usage series', () => {
  const today = new Date('2026-03-30T00:00:00Z')
  const row = { app_id: 'a', date: '2026-03-01', mau: 1, storage: 0, bandwidth: 2 ** 30, get: 0, build_time_seconds: 0 }
  const byApp = buildUsageByApp([
    row,
    { ...row, app_id: 'b', mau: 9 },
    { ...row, date: '2026-03-31T00:30:00+01:00', mau: 7, storage_byte_hours: 2 ** 31 },
    { ...row, date: '2026-03-31', mau: 99 },
    { ...row, mau: 2 },
    { ...row, date: '2026-03-02', mau: 4 },
    { ...row, date: '2026-02-28', mau: 99 },
  ], new Date(row.date))
  const full = { mau: byApp.mau.a, bandwidth: byApp.bandwidth.a, storageByteHours: byApp.storageByteHours.a }

  it('keeps sparse UTC buckets, app isolation, unit conversion and last-write order', () => {
    expect(full.mau).toHaveLength(30)
    expect(full.mau[0]).toBe(2)
    expect(full.mau[1]).toBe(4)
    expect(byApp.mau.b[0]).toBe(9)
    expect(byApp.mau.b[29]).toBeUndefined()
    expect(full.mau[29]).toBe(7)
    expect(full.storageByteHours[29]).toBe(2)
    expect(full.bandwidth[29]).toBe(1)
  })

  it('aligns the last UTC day, including gaps and cycles longer than the source', () => {
    expect(createBillingProjector(new Date('2026-03-29'), today)(full).mau).toEqual([undefined, 7])
    expect(createBillingProjector(new Date('2026-02-28'), today)(full).mau).toEqual([undefined, ...full.mau])
    expect(createBillingProjector(today, today)(full).storageByteHours).toEqual([2])
    expect(createBillingProjector(new Date('2026-03-31'), today)(full).mau).toEqual([undefined, undefined])
  })
})
