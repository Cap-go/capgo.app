import type { ChannelImpactResponse, ChannelImpactResult } from '../src/services/channelImpact'
import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const query: any = new Proxy(() => query, {
  get: (_, key) => key === 'then'
    ? (resolve: (value: unknown) => void) => resolve({ data: [{ id: 1 }], error: null })
    : key === 'single' ? async () => ({ data: { name: 'production', version: 10, current: { name: '1.1.0' } }, error: null }) : query,
})
vi.mock('~/services/console', () => ({
  getConsoleApiHost: () => 'http://localhost',
  useConsole: () => ({ from: query, auth: { getSession: async () => ({ data: { session: { access_token: 'token', user: { id: 'user' } } } }) } }),
}))
vi.mock('~/modules/i18n', () => ({ i18n: { global: { t: (key: string) => key } } }))
vi.mock('vue-sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }))
vi.mock('~/services/nativePackageCompatibility', () => ({
  readBundleChannelCompatibility: async () => { throw new Error('check failed') },
}))

const { invalidateChannelImpact, isNativeChangeGatedByStrategy, nativeChangeReachesCurrentStoreBuilds } = await import('../src/services/channelImpact')
const { confirmChannelChange, setRevertChoice, useChannelChangeState } = await import('../src/composables/useChannelChangeConfirm')
const { confirmAndRollbackChannel } = await import('../src/services/channelRollback')
const { useDialogV2Store } = await import('../src/stores/dialogv2')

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

describe('failed impact and compatibility checks', () => {
  const previous = { id: 9, name: '1.0.0' }
  const dialog = useChannelChangeState()
  const fetchMock = vi.fn()
  const settle = () => new Promise(resolve => setTimeout(resolve))
  const confirmButton = () => useDialogV2Store().dialogOptions.buttons!.find(button => button.id === 'channel-change-confirm')!
  const openRevert = async (previousCompatibility = async (): Promise<any> => null) => {
    const result = confirmChannelChange({ appId: 'com.test.app', channelId: 1, channelName: 'production', action: 'revert', previousCompatibility })
    await settle()
    return { result }
  }

  beforeEach(() => {
    setActivePinia(createPinia())
    invalidateChannelImpact()
    fetchMock.mockReset()
    vi.stubGlobal('fetch', fetchMock)
    vi.spyOn(console, 'error').mockImplementation(() => {})
  })
  afterEach(async () => {
    await useDialogV2Store().closeDialog()
    await settle()
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  it('only treats no_previous_bundle as missing history', async () => {
    fetchMock.mockResolvedValueOnce(Response.json({ error: 'no_previous_bundle' }, { status: 400 }))
    fetchMock.mockResolvedValueOnce(Response.json(response('major', '1.1.0')))
    await openRevert()
    expect(fetchMock).toHaveBeenCalledTimes(2)
    expect(dialog.state.failed).toBe(false)
  })

  it('keeps the missing history answer when only the device counts fail', async () => {
    fetchMock.mockResolvedValueOnce(Response.json({ error: 'no_previous_bundle' }, { status: 400 }))
    fetchMock.mockResolvedValueOnce(Response.json({ ...response('major', '1.1.0'), population_unavailable: true }))
    await openRevert()
    expect(dialog.state.failed).toBe(true)
    expect(dialog.state.response?.previous_bundle).toBeNull()
  })

  it('reports any other error as a failed preview', async () => {
    fetchMock.mockImplementation(async () => Response.json({ error: 'fetch_error' }, { status: 400 }))
    await openRevert()
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(dialog.state.failed).toBe(true)
  })

  it('allows the rollback when the device counts and the compatibility check fail', async () => {
    fetchMock.mockResolvedValueOnce(Response.json({ ...response('major', '1.1.0'), previous_bundle: previous, population_unavailable: true }))
    const { result } = await openRevert(async () => { throw new Error('check failed') })
    setRevertChoice('previous')
    await settle()
    expect(dialog.state.failed).toBe(true)
    expect(dialog.compatibilityFailed.value).toBe(true)
    await useDialogV2Store().closeDialog(confirmButton())
    expect(await result).toEqual({ confirmed: true, choice: 'previous', previousBundle: previous })
  })

  it('still warns about a reported incompatibility without device counts', async () => {
    fetchMock.mockResolvedValueOnce(Response.json({ ...response('major', '1.1.0'), population_unavailable: true }))
    const compatibility = { packages: ['@capacitor/camera'], dependenciesPath: '/deps' }
    void confirmChannelChange({ appId: 'com.test.app', channelId: 1, channelName: 'production', action: 'set', bundle: { id: 20, name: '2.0.0' }, compatibility })
    await settle()
    expect(dialog.compatibility.value).toEqual(compatibility)
    expect(confirmButton()).toMatchObject({ text: 'channel-impact-accept-and-continue', role: 'danger' })
  })

  it('opens the history rollback confirm with a warning when the compatibility check fails', async () => {
    fetchMock.mockResolvedValueOnce(Response.json(response('major', '1.1.0')))
    const rolledBack = confirmAndRollbackChannel({ appId: 'com.test.app', channelId: 1, bundle: previous, stillSameChannel: () => true, viewDependencies: () => {} })
    await settle()
    expect(dialog.compatibilityFailed.value).toBe(true)
    await useDialogV2Store().closeDialog(confirmButton())
    expect(await rolledBack).toBe(true)
  })
})
