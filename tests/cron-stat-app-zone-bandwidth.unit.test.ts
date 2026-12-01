import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const stats = vi.hoisted(() => ({
  readStatsMau: vi.fn(async () => [{ app_id: 'com.a.app', date: '2026-11-01', mau: 3 }]),
  readStatsBandwidth: vi.fn(async () => [{ app_id: 'com.a.app', date: '2026-11-01', bandwidth: 100 }]),
  readStatsVersion: vi.fn(async () => []),
}))

vi.mock('../supabase/functions/_backend/utils/stats.ts', () => stats)

const { readCycleUsage } = await import('../supabase/functions/_backend/triggers/cron_stat_app.ts')

describe('cron_stat_app bandwidth source', () => {
  const c = { env: {} } as any

  beforeEach(() => vi.clearAllMocks())
  afterEach(() => vi.unstubAllEnvs())

  it('reads and writes Analytics Engine bandwidth when zone bandwidth is off (self-hosted)', async () => {
    vi.stubEnv('FILES_BANDWIDTH_ZONE_TAGS', '')
    const usage = await readCycleUsage(c, 'com.a.app', '2026-11-01', '2026-12-01')
    expect(usage.writesBandwidth).toBe(true)
    expect(usage.bandwidth).toEqual([{ app_id: 'com.a.app', date: '2026-11-01', bandwidth: 100 }])
    expect(stats.readStatsBandwidth).toHaveBeenCalledTimes(1)
    expect(stats.readStatsBandwidth).toHaveBeenCalledWith(c, 'com.a.app', '2026-11-01', '2026-12-01')
  })

  it('leaves bandwidth to cron_bandwidth_zone when FILES_BANDWIDTH_ZONE_TAGS is set, MAU unchanged', async () => {
    vi.stubEnv('FILES_BANDWIDTH_ZONE_TAGS', '7fe39404d772c5a0b4444f5a0475a586,df17bdd2be16ca09f5232058ce5790ce')
    const usage = await readCycleUsage(c, 'com.a.app', '2026-11-01', '2026-12-01')
    expect(usage.writesBandwidth).toBe(false)
    expect(usage.bandwidth).toEqual([])
    expect(stats.readStatsBandwidth).not.toHaveBeenCalled()
    expect(usage.mau).toEqual([{ app_id: 'com.a.app', date: '2026-11-01', mau: 3 }])
    expect(stats.readStatsVersion).toHaveBeenCalledTimes(1)
  })
})
