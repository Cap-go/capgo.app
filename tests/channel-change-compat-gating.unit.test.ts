import type { ChannelImpactResponse, ChannelImpactResult } from '../src/services/channelImpact'
import { describe, expect, it, vi } from 'vitest'

vi.mock('~/services/console', () => ({
  getConsoleApiHost: () => 'http://localhost',
  useConsole: () => ({}),
}))

const { isNativeChangeGatedByStrategy, nativeChangeReachesCurrentStoreBuilds } = await import('../src/services/channelImpact')

function response(strategy: ChannelImpactResponse['channel']['strategy'], currentName: string | null): ChannelImpactResponse {
  return {
    app_id: 'com.test.app',
    channel: {
      id: 1,
      name: 'production',
      public: true,
      paused: false,
      strategy,
      under_native_guard: true,
      current_bundle: currentName ? { id: 10, name: currentName } : null,
      rollout: { bundle: null, enabled: false, percentage_bps: 0, paused: false },
    },
    previous_bundle: null,
    window_days: 30,
    total_devices: 0,
    truncated: false,
    overrides_truncated: false,
    legacy_self_assignment_devices: 0,
    samples_included: false,
    impacts: [],
    generated_at: '2026-12-01T00:00:00.000Z',
  } as ChannelImpactResponse
}

function impact(name: string, requirement: ChannelImpactResult['requirement'] = null, kind: 'bundle' | 'builtin' = 'bundle'): ChannelImpactResult {
  return {
    target: { kind, id: 20, name },
    total_devices: 0,
    receive: 0,
    rollout_receive: null,
    outcomes: {} as ChannelImpactResult['outcomes'],
    requirement,
    native_versions: [],
    samples: [],
  }
}

describe('isNativeChangeGatedByStrategy', () => {
  it('is gated when a major strategy meets a major bump', () => {
    expect(isNativeChangeGatedByStrategy(response('major', '8.0.54'), impact('9.0.0', { strategy: 'major', native: '9.0.0' }))).toBe(true)
  })

  it('is not gated when a major strategy meets a same-major bump', () => {
    expect(isNativeChangeGatedByStrategy(response('major', '8.0.54-example.26.1'), impact('8.0.55-example.27.1', { strategy: 'major', native: '8.0.0' }))).toBe(false)
  })

  it('follows the minor and patch strategies', () => {
    expect(isNativeChangeGatedByStrategy(response('minor', '8.0.54'), impact('8.1.0'))).toBe(true)
    expect(isNativeChangeGatedByStrategy(response('minor', '8.0.54'), impact('8.0.55'))).toBe(false)
    expect(isNativeChangeGatedByStrategy(response('patch', '8.0.54'), impact('8.0.55'))).toBe(true)
  })

  it('reads the minimum update version from the metadata requirement', () => {
    expect(isNativeChangeGatedByStrategy(response('version_number', '8.0.54'), impact('8.0.55', { strategy: 'metadata', native: '8.0.55' }))).toBe(true)
    expect(isNativeChangeGatedByStrategy(response('version_number', '8.0.54'), impact('8.0.55', { strategy: 'metadata', native: '8.0.0' }))).toBe(false)
    expect(isNativeChangeGatedByStrategy(response('version_number', '8.0.54'), impact('8.0.55'))).toBe(false)
  })

  it('keeps the warning without a strategy, an impact, a current bundle or a bundle target', () => {
    expect(isNativeChangeGatedByStrategy(response('none', '8.0.54'), impact('9.0.0'))).toBe(false)
    expect(isNativeChangeGatedByStrategy(null, impact('9.0.0'))).toBe(false)
    expect(isNativeChangeGatedByStrategy(response('major', '8.0.54'), null)).toBe(false)
    expect(isNativeChangeGatedByStrategy(response('major', null), impact('9.0.0'))).toBe(false)
    expect(isNativeChangeGatedByStrategy(response('major', '8.0.54'), impact('builtin', null, 'builtin'))).toBe(false)
  })
})

describe('nativeChangeReachesCurrentStoreBuilds', () => {
  const guarded = (current: string | null) => {
    const value = response('version_number', current)
    return { ...value, channel: { ...value.channel, under_native_guard: true } }
  }

  it('is false for a rollback the downgrade guard keeps off the current store builds', () => {
    expect(nativeChangeReachesCurrentStoreBuilds(guarded('8.0.55'), impact('8.0.54', { strategy: 'metadata', native: '8.0.0' }))).toBe(false)
  })

  it('is true for a newer bundle, without the guard, or when versions are unknown', () => {
    expect(nativeChangeReachesCurrentStoreBuilds(guarded('8.0.54'), impact('8.0.55'))).toBe(true)
    const unguarded = response('version_number', '8.0.55')
    expect(nativeChangeReachesCurrentStoreBuilds({ ...unguarded, channel: { ...unguarded.channel, under_native_guard: false } }, impact('8.0.54'))).toBe(true)
    expect(nativeChangeReachesCurrentStoreBuilds(guarded(null), impact('8.0.54'))).toBe(true)
    expect(nativeChangeReachesCurrentStoreBuilds(guarded('release-b'), impact('release-a'))).toBe(true)
  })
})
