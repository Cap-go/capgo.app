import type { Context } from 'hono'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { mockPgClient } from './support/reylo-mock-client.ts'

function parsePgIntArray(value: unknown): number[] {
  if (Array.isArray(value))
    return value.map(Number)
  if (typeof value === 'string' && value.startsWith('{') && value.endsWith('}')) {
    const inner = value.slice(1, -1)
    if (!inner)
      return []
    return inner.split(',').map(part => Number(part.replace(/^"|"$/g, '')))
  }
  return []
}

const mocks = vi.hoisted(() => ({
  readRolloutVersionTotalsCF: vi.fn(),
  readStatsVersion: vi.fn(),
  getPgClient: vi.fn(),
  closeClient: vi.fn(),
  releasePgClient: vi.fn(),
  sendEventToTracking: vi.fn(),
}))

vi.mock('../backend/functions/_backend/utils/pg.ts', async importOriginal => ({
  ...await importOriginal<typeof import('../backend/functions/_backend/utils/pg.ts')>(),
  getPgClient: mocks.getPgClient,
  closeClient: mocks.closeClient,
  releasePgClient: mocks.releasePgClient,
}))

vi.mock('../backend/functions/_backend/utils/stats.ts', () => ({
  readStatsVersion: mocks.readStatsVersion,
}))

vi.mock('../backend/functions/_backend/utils/cloudflare_rollout_stats.ts', async importOriginal => ({
  ...await importOriginal<typeof import('../backend/functions/_backend/utils/cloudflare_rollout_stats.ts')>(),
  readRolloutVersionTotalsCF: mocks.readRolloutVersionTotalsCF,
}))

vi.mock('../backend/functions/_backend/utils/tracking.ts', () => ({
  sendEventToTracking: mocks.sendEventToTracking,
}))

const { __rolloutAutoPauseTestUtils__ } = await import('../backend/functions/_backend/triggers/cron_rollout_auto_pause.ts')

const NOW = new Date('2026-11-17T12:00:00.000Z')

function context() {
  return {
    env: { VERSION_USAGE: {}, APP_LOG: {} },
    get: vi.fn((key: string) => key === 'requestId' ? 'test-request' : undefined),
  } as unknown as Context
}

function channel(id: number, overrides: Record<string, unknown> = {}) {
  return {
    id,
    name: `channel-${id}`,
    app_id: `app.${id % 3}`,
    can_batch_stats: true,
    owner_org: 'org-1',
    rollout_version: 1000 + id,
    rollout_version_info: { name: `1.0.${id}` },
    auto_pause_enabled: true,
    auto_pause_action: 'pause',
    auto_pause_confidence: 0.95,
    auto_pause_cooldown_minutes: 60,
    auto_pause_failure_rate_bps: 500,
    auto_pause_last_triggered_at: null,
    auto_pause_min_attempts: 10,
    auto_pause_min_failures: 5,
    auto_pause_window_minutes: 60,
    rollout_paused_at: null,
    ...overrides,
  }
}

function fakePg() {
  const queries: Array<{ text: string, values: unknown[] }> = []
  return {
    queries,
    pg: mockPgClient(async (text: string, rawValues?: readonly unknown[]) => {
      const values = rawValues ? [...rawValues] : []
      queries.push({ text, values })
      if (text.includes('pg_catalog.unnest($2::bigint[])')) {
        const ids = parsePgIntArray(values[1])
        return { rows: ids.map(id => ({ id })), rowCount: ids.length }
      }
      return { rows: [{ id: values[0] }], rowCount: 1 }
    }),
  }
}

const healthy = { installs: 1000, failures: 1 }
const failing = { installs: 100, failures: 90 }

beforeEach(() => {
  mocks.readRolloutVersionTotalsCF.mockReset()
  mocks.readStatsVersion.mockReset()
  mocks.getPgClient.mockReset()
  mocks.closeClient.mockReset()
  mocks.releasePgClient.mockReset()
  mocks.sendEventToTracking.mockReset()
})

describe('rollout auto-pause batched evaluation', () => {
  it('reads one query pair per app (20 channels at most) and stamps untriggered ones in one update', async () => {
    // 45 channels: app.0 has 25 (split 20 + 5), app.1 and app.2 have 10 each.
    const channels = Array.from({ length: 45 }, (_, index) => channel(index + 1, { app_id: index < 25 ? 'app.0' : index < 35 ? 'app.1' : 'app.2', can_batch_stats: false }))
    mocks.readRolloutVersionTotalsCF.mockImplementation(async (_c: Context, windows: Array<{ channel: { id: number } }>) =>
      windows.map(window => window.channel.id === 7 ? failing : healthy))
    const { pg, queries } = fakePg()

    const result = await __rolloutAutoPauseTestUtils__.evaluateChannels(context(), pg as any, channels as any, NOW)

    expect(result).toEqual({ checked: 45, triggered: 1, deferred: 0 })
    expect(mocks.readStatsVersion).not.toHaveBeenCalled()
    expect(mocks.getPgClient).not.toHaveBeenCalled()
    const calls = mocks.readRolloutVersionTotalsCF.mock.calls.map(call => call[1] as Array<{ appId: string }>)
    expect(calls.map(windows => windows.length).sort((a, b) => a - b)).toEqual([5, 10, 10, 20])
    for (const windows of calls)
      expect(new Set(windows.map(window => window.appId)).size).toBe(1)
    const firstWindow = calls.find(windows => windows.length === 20)![0]
    expect(firstWindow).toEqual({ appId: 'app.0', channel: { id: 1, name: 'channel-1' }, versionName: '1.0.1', start: '2026-11-17T11:00:00.000Z' })

    const stamps = queries.filter(query => query.text.includes('pg_catalog.unnest($2::bigint[])'))
    expect(stamps).toHaveLength(4)
    const stampedIds = stamps.flatMap(query => parsePgIntArray(query.values[1]))
    expect(stampedIds).toHaveLength(44)
    expect(stampedIds).not.toContain(7)
    const firstStamp = stamps.find(query => parsePgIntArray(query.values[1]).includes(1))!
    expect(parsePgIntArray(firstStamp.values[2])).toEqual(channels.slice(0, 20).filter(ch => ch.id !== 7).map(ch => ch.rollout_version))

    // The triggered channel is paused through the guarded single-channel update.
    const pause = queries.find(query => query.text.includes('"rollout_paused_at" = $'))
    expect(pause?.values.slice(0, 2)).toEqual([7, 1007])
    expect(pause?.text).toContain('AND rollout_version = $2')
  })

  it('stops starting chunks once the time budget is spent and leaves the rest unstamped', async () => {
    const channels = Array.from({ length: 50 }, (_, index) => channel(index + 1, { app_id: 'app.0' }))
    const { pg, queries } = fakePg()
    let now = 0
    const clock = () => now
    mocks.readRolloutVersionTotalsCF.mockImplementation(async (_c: Context, windows: unknown[]) => {
      now += 6_000
      return windows.map(() => healthy)
    })

    const result = await __rolloutAutoPauseTestUtils__.evaluateChannels(context(), pg as any, channels as any, NOW, { chunkSize: 10, concurrency: 1, timeBudgetMs: 9_000, clock })

    expect(mocks.readRolloutVersionTotalsCF).toHaveBeenCalledTimes(2)
    expect(result).toEqual({ checked: 20, triggered: 0, deferred: 30 })
    const stampedIds = queries.flatMap(query => parsePgIntArray(query.values[1]))
    expect(stampedIds).toEqual(channels.slice(0, 20).map(ch => ch.id))
  })

  it('does not stamp channels whose stats could not be read, and records the attempt', async () => {
    mocks.readRolloutVersionTotalsCF.mockResolvedValue(null)
    const { pg, queries } = fakePg()

    const result = await __rolloutAutoPauseTestUtils__.evaluateChannels(context(), pg as any, [channel(1, { app_id: 'app.x' }), channel(2, { app_id: 'app.x' })] as any, NOW)

    expect(result).toEqual({ checked: 0, triggered: 0, deferred: 0 })
    expect(queries).toHaveLength(1)
    expect(queries[0]!.text).toContain('INSERT INTO public.channel_auto_pause_attempts')
    expect(queries[0]!.text).not.toContain('UPDATE public.channels')
    expect([queries[0]!.values[0], parsePgIntArray(queries[0]!.values[1])]).toEqual([NOW.toISOString(), [1, 2]])
  })

  it('batches Postgres reads by app and maps ordered results back to channels', async () => {
    const pgContext = { ...context(), env: {} } as unknown as Context
    const channels = Array.from({ length: 25 }, (_, i) => channel(25 - i, {
      app_id: i < 20 ? 'app.x' : 'app.y',
      auto_pause_window_minutes: i + 1,
    }))
    const reads: unknown[][] = []
    const stats = mockPgClient((_, values) => {
      reads.push([...(values ?? [])])
      const ids = parsePgIntArray(values?.[0])
      return { rows: ids.map(id => ({ install: 100, fail: id === 23 ? 90 : 0 })) }
    })
    mocks.getPgClient.mockResolvedValue(stats)
    const { pg, queries } = fakePg()
    const result = await __rolloutAutoPauseTestUtils__.evaluateChannels(pgContext, pg as any, channels as any, NOW)

    expect(result).toEqual({ checked: 25, triggered: 1, deferred: 0 })
    expect(reads).toHaveLength(2)
    for (const [ids, starts, versions, names, appId, end] of reads) {
      const expected = channels.filter(ch => ch.app_id === appId)
      expect(parsePgIntArray(ids)).toEqual(expected.map(ch => ch.id))
      expect(String(starts)).toContain(new Date(NOW.getTime() - expected[0]!.auto_pause_window_minutes * 60_000).toISOString())
      expect(String(versions)).toContain(expected[0]!.rollout_version_info.name)
      expect(String(names)).toContain(expected[0]!.name)
      expect(end).toBe(NOW.toISOString())
    }
    expect(queries.find(q => q.text.includes('"rollout_paused_at" = $'))?.values.slice(0, 2)).toEqual([23, 1023])
    expect(mocks.closeClient).toHaveBeenCalledTimes(2)
    expect(mocks.readStatsVersion).not.toHaveBeenCalled()
    expect(mocks.readRolloutVersionTotalsCF).not.toHaveBeenCalled()
  })

  it.each(['unavailable', 'disconnect', 'incomplete'])('defers the whole Postgres chunk on %s', async (failure) => {
    const pgContext = { ...context(), env: {} } as unknown as Context
    const stats = mockPgClient(() => {
      if (failure === 'incomplete')
        return { rows: [{ install: 100, fail: 90 }] }
      throw new Error(failure === 'disconnect' ? 'Connection terminated unexpectedly' : 'database unavailable')
    })
    mocks.getPgClient.mockResolvedValue(stats)
    const { pg, queries } = fakePg()
    const channels = [channel(1, { app_id: 'app.x' }), channel(2, { app_id: 'app.x' })]
    const result = await __rolloutAutoPauseTestUtils__.evaluateChannels(pgContext, pg as any, channels as any, NOW)

    expect(result).toEqual({ checked: 0, triggered: 0, deferred: 0 })
    expect(mocks.getPgClient).toHaveBeenCalledTimes(1)
    expect(mocks.closeClient).toHaveBeenCalledWith(pgContext, stats)
    if (failure === 'disconnect')
      expect(mocks.releasePgClient).toHaveBeenCalledTimes(1)
    expect(queries).toHaveLength(1)
    expect(queries[0]!.text).toContain('INSERT INTO public.channel_auto_pause_attempts')
    expect(parsePgIntArray(queries[0]!.values[1])).toEqual([1, 2])
  })

  it('keeps individual statement budgets under a configured timeout and defers on a later failure', async () => {
    const pgContext = { ...context(), env: {} } as unknown as Context
    const channels = [1, 2, 3].map(id => channel(id, { app_id: 'app.x', can_batch_stats: false }))
    mocks.readStatsVersion.mockResolvedValueOnce([]).mockRejectedValueOnce(new Error('statement timeout'))
    const { pg, queries } = fakePg()

    const result = await __rolloutAutoPauseTestUtils__.evaluateChannels(pgContext, pg as any, channels as any, NOW)

    expect(mocks.getPgClient).not.toHaveBeenCalled()
    expect(mocks.readStatsVersion.mock.calls.map(call => call[4].id)).toEqual([1, 2])
    expect(mocks.readStatsVersion.mock.calls[0]![5]).toEqual({ throwOnError: true })
    expect(result).toEqual({ checked: 0, triggered: 0, deferred: 0 })
    expect(queries.map(query => query.text).join('\n')).not.toContain('UPDATE public.channels')
    expect(queries[0]!.text).toContain('INSERT INTO public.channel_auto_pause_attempts')
    expect(parsePgIntArray(queries[0]!.values[1])).toEqual([1, 2, 3])
  })

  it('evaluates through the Postgres fallback when Analytics Engine is not configured', async () => {
    const pgContext = { ...context(), env: {} } as unknown as Context
    mocks.readStatsVersion.mockResolvedValue([
      { app_id: 'app.1', version_name: '1.0.1', date: '2026-11-17', get: 0, fail: 1, install: 1000, uninstall: 0 },
      { app_id: 'app.1', version_name: '0.9.0', date: '2026-11-17', get: 0, fail: 900, install: 1000, uninstall: 0 },
    ])
    const { pg, queries } = fakePg()

    const result = await __rolloutAutoPauseTestUtils__.evaluateChannels(pgContext, pg as any, [channel(1)] as any, NOW)

    expect(result).toEqual({ checked: 1, triggered: 0, deferred: 0 })
    expect(queries[0]!.text).toContain('UPDATE public.channels ch')
  })

  it('keeps notify and rollback actions', async () => {
    mocks.readRolloutVersionTotalsCF.mockImplementation(async (_c: Context, windows: unknown[]) => windows.map(() => failing))
    const { pg, queries } = fakePg()

    const result = await __rolloutAutoPauseTestUtils__.evaluateChannels(context(), pg as any, [
      channel(1, { auto_pause_action: 'notify' }),
      channel(2, { auto_pause_action: 'rollback' }),
    ] as any, NOW)

    expect(result).toEqual({ checked: 2, triggered: 2, deferred: 0 })
    expect(mocks.sendEventToTracking).toHaveBeenCalledTimes(1)
    expect(mocks.sendEventToTracking.mock.calls[0]![1]).toMatchObject({ event: 'Rollout Auto-Pause Notification', tags: { channel_id: 1 } })
    const rollback = queries.find(query => query.values[0] === 2)
    expect(rollback?.text).toContain('"rollout_enabled" =')
    expect(rollback?.text).toContain('"rollout_version" =')
    expect(queries.some(query => query.text.includes('pg_catalog.unnest($2::bigint[])'))).toBe(false)
  })
})
