import { describe, expect, it } from 'vitest'
import * as pluginRuntimeRollout from '../supabase/functions/_backend/plugin_runtime/utils/rollout.ts'
import { __rolloutAutoPauseTestUtils__ } from '../supabase/functions/_backend/triggers/cron_rollout_auto_pause.ts'
import { evaluateAutoPausePolicy, getRolloutBucketBps, resolveRolloutDecision, stableHash32 } from '../supabase/functions/_backend/utils/rollout.ts'
import { mockPgClient } from './support/reylo-mock-client.ts'

const baseDecision = {
  appId: 'com.test.rollout',
  channelId: 1,
  currentVersionName: '1.0.0',
  deviceId: 'device-a',
  rolloutEnabled: true,
  rolloutId: '11111111-1111-4111-8111-111111111111',
  rolloutPausedAt: null,
  rolloutPercentageBps: 0,
  rolloutVersionId: 10,
  rolloutVersionName: '1.1.0',
}

const SAMPLE_SIZE = 10_000

function syntheticDeviceId(index: number) {
  // UUID-shaped ids that only differ in their trailing counter, the worst case
  // for weak hashes.
  return `00000000-0000-4000-8000-${index.toString(16).padStart(12, '0')}`
}

function selectedDevices(percentageBps: number, overrides: Partial<typeof baseDecision> = {}) {
  const selected = new Set<string>()
  for (let index = 0; index < SAMPLE_SIZE; index++) {
    const deviceId = syntheticDeviceId(index)
    const decision = resolveRolloutDecision({ ...baseDecision, ...overrides, deviceId, rolloutPercentageBps: percentageBps })
    if (decision.selected)
      selected.add(deviceId)
  }
  return selected
}

describe('rollout deterministic assignment', () => {
  it.concurrent('keeps utils and plugin_runtime copies identical', () => {
    for (let index = 0; index < 200; index++) {
      const input = { ...baseDecision, deviceId: syntheticDeviceId(index), rolloutPercentageBps: 3300 }
      expect(pluginRuntimeRollout.resolveRolloutDecision(input)).toEqual(resolveRolloutDecision(input))
    }
  })

  it.concurrent('pins hash and bucket values so an algorithm change reshuffling cohorts fails', () => {
    // Changing these values moves devices between rollout cohorts in production.
    expect(stableHash32('device-a')).toBe(3786085048)
    expect(stableHash32('')).toBe(2872998923)
    expect(stableHash32('device-b')).not.toBe(3786085048)
    expect(getRolloutBucketBps(baseDecision)).toBe(9295)
    expect(pluginRuntimeRollout.stableHash32('device-a')).toBe(3786085048)
    expect(pluginRuntimeRollout.getRolloutBucketBps(baseDecision)).toBe(9295)
  })

  it.concurrent('returns the same decision for the same device on every call', () => {
    for (let index = 0; index < 500; index++) {
      const input = { ...baseDecision, deviceId: syntheticDeviceId(index), rolloutPercentageBps: 2500 }
      const first = resolveRolloutDecision(input)
      for (let repeat = 0; repeat < 3; repeat++)
        expect(resolveRolloutDecision(input)).toEqual(first)
    }
  })

  it.concurrent('buckets are in [0, 10000) and ignore device id casing', () => {
    for (let index = 0; index < 1000; index++) {
      const bucket = getRolloutBucketBps({ ...baseDecision, deviceId: syntheticDeviceId(index) })
      expect(bucket).toBeGreaterThanOrEqual(0)
      expect(bucket).toBeLessThan(10000)
      expect(Number.isInteger(bucket)).toBe(true)
    }
    expect(getRolloutBucketBps({ ...baseDecision, deviceId: 'ABC-DEF' })).toBe(getRolloutBucketBps({ ...baseDecision, deviceId: 'abc-def' }))
  })

  it.concurrent('distributes devices uniformly (within 2 points of the target)', () => {
    for (const percentageBps of [100, 1000, 2500, 5000, 9000]) {
      const ratio = selectedDevices(percentageBps).size / SAMPLE_SIZE
      expect(Math.abs(ratio - percentageBps / 10000)).toBeLessThanOrEqual(0.02)
    }

    // Every decile of the bucket space gets about 10% of devices.
    const deciles: number[] = Array.from({ length: 10 }).fill(0) as number[]
    for (let index = 0; index < SAMPLE_SIZE; index++)
      deciles[Math.floor(getRolloutBucketBps({ ...baseDecision, deviceId: syntheticDeviceId(index) }) / 1000)]++
    for (const count of deciles)
      expect(Math.abs(count / SAMPLE_SIZE - 0.1)).toBeLessThanOrEqual(0.02)
  })

  it.concurrent('raising the percentage only adds devices (monotonic)', () => {
    let previous = new Set<string>()
    for (const percentageBps of [0, 1, 500, 1000, 2500, 5000, 7500, 10000]) {
      const current = selectedDevices(percentageBps)
      for (const deviceId of previous)
        expect(current.has(deviceId)).toBe(true)
      expect(current.size).toBeGreaterThanOrEqual(previous.size)
      previous = current
    }
    expect(previous.size).toBe(SAMPLE_SIZE)
  })

  it.concurrent('lowering the percentage only removes devices', () => {
    const wide = selectedDevices(5000)
    const narrow = selectedDevices(2000)
    for (const deviceId of narrow)
      expect(wide.has(deviceId)).toBe(true)
  })

  it.concurrent('reshuffles the cohort for a new rollout', () => {
    const current = selectedDevices(5000)
    const nextRollout = selectedDevices(5000, { rolloutId: '22222222-2222-4222-8222-222222222222' })
    const nextVersion = selectedDevices(5000, { rolloutVersionId: 11 })
    const otherChannel = selectedDevices(5000, { channelId: 2 })
    for (const other of [nextRollout, nextVersion, otherChannel]) {
      const overlap = [...current].filter(deviceId => other.has(deviceId)).length / current.size
      // Independent 50% cohorts overlap by ~50%; identical cohorts would be 100%.
      expect(overlap).toBeGreaterThan(0.45)
      expect(overlap).toBeLessThan(0.55)
    }
  })

  it.concurrent('returns stable at 0 percent and rollout at 100 percent', () => {
    expect(resolveRolloutDecision({ ...baseDecision, rolloutPercentageBps: 0 })).toMatchObject({ selected: false, reason: 'percentage_zero' })
    expect(resolveRolloutDecision({ ...baseDecision, rolloutPercentageBps: 10000 })).toMatchObject({ selected: true, reason: 'bucket_selected' })
    expect(resolveRolloutDecision({ ...baseDecision, rolloutPercentageBps: 25000 })).toMatchObject({ selected: true, percentageBps: 10000 })
  })

  it.concurrent('keeps devices already on the rollout bundle selected, even when paused or at 0 percent', () => {
    const deviceOutsideCohort = Array.from({ length: 1000 }, (_, index) => syntheticDeviceId(index))
      .find(deviceId => getRolloutBucketBps({ ...baseDecision, deviceId }) >= 1000)!

    for (const extra of [
      { rolloutPercentageBps: 0 },
      { rolloutPercentageBps: 1000 },
      { rolloutPercentageBps: 1000, rolloutPausedAt: '2026-05-06T11:30:00.000Z' },
    ]) {
      expect(resolveRolloutDecision({
        ...baseDecision,
        ...extra,
        deviceId: deviceOutsideCohort,
        currentVersionName: baseDecision.rolloutVersionName,
      })).toMatchObject({ selected: true, reason: 'already_on_rollout' })
    }
  })

  it.concurrent('does not expose new devices while paused', () => {
    expect(resolveRolloutDecision({
      ...baseDecision,
      rolloutPausedAt: '2026-05-06T11:30:00.000Z',
      rolloutPercentageBps: 10000,
    })).toMatchObject({ selected: false, reason: 'paused' })
  })

  it.concurrent('moves devices back to stable when rollout is disabled', () => {
    expect(resolveRolloutDecision({
      ...baseDecision,
      currentVersionName: '1.1.0',
      rolloutEnabled: false,
      rolloutPercentageBps: 10000,
    })).toMatchObject({ selected: false, reason: 'disabled' })
  })
})

describe('rollout auto-pause policy', () => {
  it.concurrent('respects disabled state', () => {
    const result = evaluateAutoPausePolicy({
      action: 'pause',
      confidence: 0.95,
      cooldownMinutes: 60,
      enabled: false,
      failureRateBps: 100,
      failures: 100,
      installs: 0,
    })

    expect(result.shouldTrigger).toBe(false)
    expect(result.reason).toBe('disabled')
  })

  it.concurrent('respects configurable minimums and cooldown', () => {
    const lowAttempts = evaluateAutoPausePolicy({
      action: 'pause',
      confidence: 0.95,
      cooldownMinutes: 60,
      enabled: true,
      failureRateBps: 100,
      failures: 2,
      installs: 3,
      minAttempts: 10,
    })

    const coolingDown = evaluateAutoPausePolicy({
      action: 'rollback',
      confidence: 0.95,
      cooldownMinutes: 60,
      enabled: true,
      failureRateBps: 100,
      failures: 100,
      installs: 0,
      lastTriggeredAt: '2026-05-06T11:30:00.000Z',
      now: new Date('2026-05-06T12:00:00.000Z'),
    })

    expect(lowAttempts.reason).toBe('insufficient_attempts')
    expect(coolingDown.reason).toBe('cooldown')
  })

  it.concurrent('does not trigger a zero bps threshold when there are no failures', () => {
    const result = evaluateAutoPausePolicy({
      action: 'pause',
      confidence: 0.95,
      cooldownMinutes: 0,
      enabled: true,
      failureRateBps: 0,
      failures: 0,
      installs: 100,
    })

    expect(result.shouldTrigger).toBe(false)
    expect(result.reason).toBe('below_threshold')
  })

  it.concurrent('uses confidence lower bound before triggering configured action', () => {
    const result = evaluateAutoPausePolicy({
      action: 'rollback',
      confidence: 0.8,
      cooldownMinutes: 0,
      enabled: true,
      failureRateBps: 5000,
      failures: 95,
      installs: 5,
      minAttempts: 10,
      minFailures: 10,
    })

    expect(result.shouldTrigger).toBe(true)
    expect(result.action).toBe('rollback')
    expect(result.reason).toBe('triggered')
  })
})

describe('rollout auto-pause channel loading', () => {
  it.concurrent('loads a bounded batch, oldest-checked channels first', async () => {
    const queries: Array<{ text: string, values: unknown[] }> = []
    const pg = mockPgClient(async (text: string, values?: readonly unknown[]) => {
      queries.push({ text, values: values ? [...values] : [] })
      return {
        rows: [
          { id: 1, name: 'prod', app_id: 'app.1', owner_org: '00000000-0000-4000-8000-000000000001', rollout_version: 10, rollout_version_info: { name: '1.0.0' }, auto_pause_enabled: true, auto_pause_action: 'pause', auto_pause_confidence: 0.95, auto_pause_cooldown_minutes: 60, auto_pause_failure_rate_bps: 500, auto_pause_last_triggered_at: null, auto_pause_min_attempts: 10, auto_pause_min_failures: 5, auto_pause_window_minutes: 60, rollout_paused_at: null },
          { id: 2, name: 'beta', app_id: 'app.2', owner_org: '00000000-0000-4000-8000-000000000001', rollout_version: 20, rollout_version_info: { name: '2.0.0' }, auto_pause_enabled: true, auto_pause_action: 'pause', auto_pause_confidence: 0.95, auto_pause_cooldown_minutes: 60, auto_pause_failure_rate_bps: 500, auto_pause_last_triggered_at: null, auto_pause_min_attempts: 10, auto_pause_min_failures: 5, auto_pause_window_minutes: 60, rollout_paused_at: null },
        ],
      }
    })

    const result = await __rolloutAutoPauseTestUtils__.loadAutoPauseChannels(pg as any)

    expect(result.error).toBeNull()
    expect(result.data?.map(row => row.id)).toEqual([1, 2])
    expect(queries).toHaveLength(1)
    expect(queries[0]!.text).toContain('ch.rollout_percentage_bps > 0')
    expect(queries[0]!.text).toContain('ORDER BY GREATEST(ch.auto_pause_last_checked_at, attempt.failed_at) ASC NULLS FIRST, ch.id ASC')
    expect(queries[0]!.values).toEqual([500])
  })
})
