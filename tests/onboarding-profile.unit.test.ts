import type { Json } from '../src/types/database.types'
// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createApp, isProxy, nextTick, reactive } from 'vue'
import OnboardingProfile from '../src/components/OnboardingProfile.vue'
import { mergeUserOnboardingProgress, serializeUserOnboardingWrite } from '../src/services/userOnboardingWriteQueue'
import { isCurrentBrowserPhone, isPhoneOnboarding } from '../src/utils/onboardingProfile'
import { createOnboardingDetailsFieldDebouncer } from '../src/utils/onboardingProgressAnalytics'

const mocks = vi.hoisted(() => ({ update: vi.fn(), draftWrite: vi.fn(), latest: vi.fn(), setUser: vi.fn(), toast: vi.fn() }))
const createDeepState = reactive as <T extends object>(value: T) => T
const state = createDeepState({ authGeneration: 0, user: { id: 'profile-user', email: 'profile@example.com', first_name: '', last_name: '', onboarding: { abtests: { new_channel: { branch: 'A', assigned_at: '2026-10-19T11:00:00.000Z' } }, version: 6 } as Json, image_url: null } })
vi.mock('~/stores/main', () => ({ useMainStore: () => state }))
vi.mock('vue-i18n', () => ({ useI18n: () => ({ t: (key: string) => key }) }))
vi.mock('vue-sonner', () => ({ toast: { error: mocks.toast } }))
vi.mock('~/services/posthog', () => ({ setUser: mocks.setUser }))
vi.mock('~/services/console', () => ({
  getLocalConfig: () => ({ apiHost: 'https://example.supabase.co' }),
  isLocal: () => false,
  useConsole: () => ({ from: () => ({
    update: (payload: { first_name?: string, last_name?: string, onboarding?: Json }) => {
      mocks.update(payload)
      return { eq: () => ({
        filter: (_column: string, _operator: string, expected: string) => ({
          select: () => ({ maybeSingle: async () => {
            const { data, error } = await mocks.draftWrite(payload.onboarding, JSON.parse(expected))
            // The database answers with the whole saved row.
            return { data: data && { first_name: payload.first_name ?? state.user.first_name, last_name: payload.last_name ?? state.user.last_name, ...data }, error }
          } }),
        }),
      }) }
    },
    select: () => ({ eq: () => ({ maybeSingle: mocks.latest }) }),
  }) }),
}))

let app: ReturnType<typeof createApp> | undefined
function mount(initial = false, fastMode = false) {
  const container = document.createElement('div')
  const fields = vi.fn()
  app = createApp(OnboardingProfile, { onFieldInput: fields, initial, fastMode })
  const profile = app.mount(container) as unknown as { isFastProfileMode: boolean, isValid: boolean, save: (complete?: (onboarding: Json) => Json) => Promise<boolean>, resetDraft: () => Promise<boolean> }
  return { container, profile, fields }
}
async function enter(container: HTMLElement, field: string, value: string) {
  const input = container.querySelector<HTMLInputElement>(`[data-test="onboarding-${field}"]`)!
  input.value = value
  input.dispatchEvent(new Event('input', { bubbles: true }))
  await nextTick()
}
beforeEach(() => {
  vi.clearAllMocks()
  state.user = { id: 'profile-user', email: 'profile@example.com', first_name: '', last_name: '', onboarding: { abtests: { new_channel: { branch: 'A', assigned_at: '2026-10-19T11:00:00.000Z' } }, version: 6 }, image_url: null }
  mocks.draftWrite.mockImplementation(async (onboarding: Json) => ({ data: { onboarding }, error: null }))
})
afterEach(async () => {
  state.authGeneration++
  app?.unmount()
  app = undefined
  await Promise.resolve()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('profile onboarding', () => {
  it('always requires both names', () => {
    state.user.onboarding = { version: 4 }
    const { container, profile } = mount()
    expect(container.querySelectorAll('input')).toHaveLength(2)
    expect(profile.isValid).toBe(false)
  })

  it('explains why a too-short company name keeps Continue disabled', async () => {
    const { container, profile } = mount(true)
    await enter(container, 'first-name', 'Example')
    await enter(container, 'last-name', 'User')
    expect(container.querySelector('[data-test="onboarding-company-name-hint"]')).toBeNull()
    await enter(container, 'company-name', 'Ab')
    expect(profile.isValid).toBe(false)
    expect(container.querySelector('[data-test="onboarding-company-name-hint"]')?.textContent?.trim()).toBe('onboarding-company-name-min-length')
    expect(container.querySelector('[data-test="onboarding-company-name"]')?.getAttribute('aria-invalid')).toBe('true')
    await enter(container, 'company-name', 'Abc')
    expect(profile.isValid).toBe(true)
    expect(container.querySelector('[data-test="onboarding-company-name-hint"]')).toBeNull()
  })

  it('autosaves both draft fields after 500 ms and restores them after remounting', async () => {
    vi.useFakeTimers()
    state.user.onboarding = { version: 6, intent: 'ota', abtests: { new_channel: { branch: 'A', assigned_at: '2026-10-19T11:00:00.000Z' }, retained: true } }
    const { container } = mount()
    await enter(container, 'first-name', ' Ex ')
    await vi.advanceTimersByTimeAsync(300)
    await enter(container, 'last-name', ' User ')
    await vi.advanceTimersByTimeAsync(499)
    expect(mocks.draftWrite).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    expect(state.user.onboarding).toEqual({
      version: 6,
      intent: 'ota',
      abtests: { new_channel: { branch: 'A', assigned_at: '2026-10-19T11:00:00.000Z' }, retained: true },
      profile_draft: { first_name: ' Ex ', last_name: ' User ' },
    })
    expect(state.user.first_name).toBe('')
    expect(state.user.last_name).toBe('')
    expect(mocks.setUser).not.toHaveBeenCalled()
    app?.unmount()
    const restored = mount().container
    expect(restored.querySelector<HTMLInputElement>('[data-test="onboarding-first-name"]')?.value).toBe(' Ex ')
    expect(restored.querySelector<HTMLInputElement>('[data-test="onboarding-last-name"]')?.value).toBe(' User ')
    expect(mergeUserOnboardingProgress({ step: 'details' }, state.user.onboarding)).toMatchObject({
      profile_draft: { first_name: ' Ex ', last_name: ' User ' },
    })
  })

  it('restores partial drafts and preserves an explicitly cleared prefilled name', async () => {
    vi.useFakeTimers()
    state.user.first_name = 'Existing'
    state.user.onboarding = { abtests: { new_channel: { branch: 'A', assigned_at: '2026-10-19T11:00:00.000Z' } }, version: 6, profile_draft: { last_name: 'Draft' } }
    const { container, profile } = mount()
    expect(container.querySelector<HTMLInputElement>('[data-test="onboarding-first-name"]')?.value).toBe('Existing')
    await enter(container, 'first-name', '')
    await vi.advanceTimersByTimeAsync(500)
    expect(container.querySelector<HTMLInputElement>('[data-test="onboarding-first-name"]')?.value).toBe('')
    expect(profile.isValid).toBe(false)
    app?.unmount()
    const restored = mount().container
    expect(restored.querySelector<HTMLInputElement>('[data-test="onboarding-first-name"]')?.value).toBe('')
    expect(restored.querySelector<HTMLInputElement>('[data-test="onboarding-last-name"]')?.value).toBe('Draft')
  })

  it('retries conflicts against the latest onboarding JSON without overwriting newer typing', async () => {
    vi.useFakeTimers()
    let finishWrite!: (value: unknown) => void
    mocks.draftWrite.mockResolvedValueOnce({ data: null, error: null })
      .mockImplementationOnce(() => new Promise((resolve) => { finishWrite = resolve }))
    const latest = { version: 6, step: 'intent', abtests: { new_channel: { branch: 'A', assigned_at: '2026-10-19T11:00:00.000Z' }, concurrent: true } }
    mocks.latest.mockResolvedValue({ data: { onboarding: latest }, error: null })
    const { container } = mount()
    await enter(container, 'first-name', 'Old')
    await vi.advanceTimersByTimeAsync(500)
    expect(mocks.draftWrite).toHaveBeenNthCalledWith(2, {
      ...latest,
      profile_draft: { first_name: 'Old', last_name: '' },
    }, latest)
    await enter(container, 'first-name', 'New')
    finishWrite({ data: { onboarding: { ...latest, profile_draft: { first_name: 'Old', last_name: '' } } }, error: null })
    await vi.advanceTimersByTimeAsync(0)
    expect(container.querySelector<HTMLInputElement>('[data-test="onboarding-first-name"]')?.value).toBe('New')
    await vi.advanceTimersByTimeAsync(500)
    expect(state.user.onboarding).toMatchObject({ ...latest, profile_draft: { first_name: 'New' } })
  })

  it('retries failed autosaves on the next edit and flushes pending edits on unmount', async () => {
    vi.useFakeTimers()
    mocks.draftWrite.mockResolvedValueOnce({ data: null, error: new Error('offline') })
    const { container } = mount()
    await enter(container, 'first-name', 'Example')
    await vi.advanceTimersByTimeAsync(500)
    expect(state.user.onboarding).toEqual({ abtests: { new_channel: { branch: 'A', assigned_at: '2026-10-19T11:00:00.000Z' } }, version: 6 })
    await enter(container, 'last-name', 'User')
    app?.unmount()
    app = undefined
    await vi.advanceTimersByTimeAsync(0)
    expect(state.user.onboarding).toMatchObject({ profile_draft: { first_name: 'Example', last_name: 'User' } })
    expect(mocks.setUser).not.toHaveBeenCalled()
  })

  it('does not write a queued draft after the authentication generation changes', async () => {
    vi.useFakeTimers()
    let release!: () => void
    const blocked = serializeUserOnboardingWrite(state.user.id, () => new Promise<void>((resolve) => {
      release = resolve
    }))
    const { container } = mount()
    await enter(container, 'first-name', 'Old user')
    await vi.advanceTimersByTimeAsync(500)
    state.authGeneration++
    release()
    await blocked
    await vi.advanceTimersByTimeAsync(0)
    expect(mocks.draftWrite).not.toHaveBeenCalled()
    expect(state.user.onboarding).toEqual({ abtests: { new_channel: { branch: 'A', assigned_at: '2026-10-19T11:00:00.000Z' } }, version: 6 })
  })

  it('updates PostHog person names only after the profile is saved', async () => {
    const { container, profile, fields } = mount()
    await enter(container, 'first-name', '  Example  ')
    await enter(container, 'last-name', '  User  ')
    expect(mocks.setUser).not.toHaveBeenCalled()
    expect(fields.mock.calls).toEqual([['first_name', '  Example  '], ['last_name', '  User  ']])
    expect(await profile.save()).toBe(true)
    expect(mocks.update).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ first_name: 'Example', last_name: 'User' }))
    expect(mocks.setUser).toHaveBeenCalledWith('profile-user', expect.objectContaining({ first_name: 'Example', last_name: 'User', nickname: 'Example User' }), 'https://example.supabase.co')
  })

  it('does not report unsaved names when persistence fails, and allows retry', async () => {
    mocks.draftWrite.mockResolvedValueOnce({ data: null, error: new Error('offline') })
    const { container, profile } = mount()
    await enter(container, 'first-name', 'Example')
    await enter(container, 'last-name', 'User')
    expect(await profile.save()).toBe(false)
    expect(mocks.setUser).not.toHaveBeenCalled()
    expect(state.user.first_name).toBe('')
    expect(await profile.save()).toBe(true)
    expect(mocks.setUser).toHaveBeenCalledOnce()
  })

  it('keeps a successful save successful if analytics throws', async () => {
    mocks.setUser.mockImplementationOnce(() => {
      throw new Error('analytics unavailable')
    })
    const { container, profile } = mount()
    await enter(container, 'first-name', 'Example')
    await enter(container, 'last-name', 'User')
    expect(await profile.save()).toBe(true)
    expect(mocks.toast).not.toHaveBeenCalled()
  })

  it('identifies saved names as PostHog person properties', async () => {
    const identify = vi.fn()
    vi.stubGlobal('posthog', { identify, setPersonProperties: vi.fn() })
    const { setUser } = await vi.importActual<typeof import('../src/services/posthog')>('../src/services/posthog')
    setUser('profile-user', { first_name: 'Example', last_name: 'User', nickname: 'Example User' }, 'https://example.supabase.co')
    expect(identify).toHaveBeenCalledWith('profile-user', expect.objectContaining({ first_name: 'Example', last_name: 'User', name: 'Example User' }))
  })

  it('debounces each name independently for 500 ms and sends lengths without typed names', () => {
    vi.useFakeTimers()
    const capture = vi.fn()
    const tracker = createOnboardingDetailsFieldDebouncer(capture, 500)
    tracker.schedule('onboarding_first_name_entered', 'first_name', 'intent', 'Ex')
    vi.advanceTimersByTime(300)
    tracker.schedule('onboarding_first_name_entered', 'first_name', 'intent', 'Example')
    tracker.schedule('onboarding_last_name_entered', 'last_name', 'intent', 'User')
    vi.advanceTimersByTime(499)
    expect(capture).not.toHaveBeenCalled()
    vi.advanceTimersByTime(1)
    expect(capture.mock.calls).toEqual([
      ['onboarding_first_name_entered', 'intent', { field_length: 7 }],
      ['onboarding_last_name_entered', 'intent', { field_length: 4 }],
    ])
    tracker.dispose()
  })
})

describe('one profile write', () => {
  const complete = (current: Json) => ({ ...current as Record<string, Json>, profile_completed_at: 'now' })
  async function fill(container: HTMLElement) {
    await enter(container, 'first-name', ' Example ')
    await enter(container, 'last-name', 'User')
    await enter(container, 'company-name', 'Example Company')
  }

  it('saves the names, the cleared draft and the completion together, over the latest saved state', async () => {
    state.user.onboarding = { version: 6, profile_draft: { first_name: 'Ex' }, profile_completed_at: 'before' }
    // Another tab or the backend changed the onboarding since it was read.
    mocks.draftWrite.mockResolvedValueOnce({ data: null, error: null })
    mocks.latest.mockResolvedValue({ data: { onboarding: { version: 6, profile_draft: { first_name: 'Exa' }, concurrent: true } }, error: null })
    const { container, profile } = mount(true)
    await fill(container)
    // The database cleans names: keep what it saved, not what was typed.
    mocks.draftWrite.mockImplementationOnce(async (onboarding: Json) => ({ data: { onboarding, first_name: 'Cleaned' }, error: null }))
    expect(await profile.save(complete)).toBe(true)
    expect(mocks.update).toHaveBeenCalledTimes(2)
    expect(mocks.update).toHaveBeenLastCalledWith({
      first_name: 'Example',
      last_name: 'User',
      onboarding: { version: 6, concurrent: true, org_name: 'Example Company', profile_completed_at: 'now' },
    })
    expect(state.user).toMatchObject({ first_name: 'Cleaned', last_name: 'User', email: 'profile@example.com' })
    expect(mocks.setUser).toHaveBeenCalledWith('profile-user', expect.objectContaining({ first_name: 'Cleaned' }), expect.any(String))
  })

  it.each(['error', 'throw'])('saves nothing, says so and keeps the typed answers when the write fails with %s', async (failure) => {
    vi.useFakeTimers()
    if (failure === 'throw')
      mocks.draftWrite.mockRejectedValueOnce(new Error('network unavailable'))
    else
      mocks.draftWrite.mockResolvedValueOnce({ data: null, error: new Error('write rejected') })
    const before = JSON.stringify(state.user)
    const { container, profile } = mount(true)
    await fill(container)
    expect(await profile.save(complete)).toBe(false)
    expect(JSON.stringify(state.user)).toBe(before)
    expect(mocks.toast).toHaveBeenCalledExactlyOnceWith('account-error')
    expect(container.querySelector<HTMLInputElement>('[data-test="onboarding-first-name"]')?.value).toBe(' Example ')
    expect(container.querySelector<HTMLInputElement>('[data-test="onboarding-company-name"]')?.value).toBe('Example Company')
    // The draft autosave still runs, so a reload restores the typed answers too.
    await vi.advanceTimersByTimeAsync(500)
    expect(state.user.onboarding).toMatchObject({ profile_draft: { first_name: ' Example ', company_name: 'Example Company' } })
    expect(await profile.save(complete)).toBe(true)
    expect(state.user.onboarding).not.toHaveProperty('profile_draft')
  })

  it('drops a draft autosave that starts while the profile is saving', async () => {
    vi.useFakeTimers()
    let finishWrite!: () => void
    mocks.draftWrite.mockImplementationOnce((onboarding: Json) => new Promise((resolve) => {
      finishWrite = () => resolve({ data: { onboarding }, error: null })
    }))
    const { container, profile } = mount(true)
    await fill(container)
    const saving = profile.save(complete)
    await vi.advanceTimersByTimeAsync(600)
    finishWrite()
    expect(await saving).toBe(true)
    await vi.advanceTimersByTimeAsync(600)
    expect(mocks.update).toHaveBeenCalledOnce()
    expect(state.user.onboarding).not.toHaveProperty('profile_draft')
  })
})

describe('profile draft reset', () => {
  it('cancels the debounce, clears the stored draft and stays cleared after refresh', async () => {
    vi.useFakeTimers()
    state.user.onboarding = { version: 6, profile_draft: { first_name: 'Old', last_name: 'Draft' }, abtests: { new_channel: { branch: 'A', assigned_at: '2026-10-19T11:00:00.000Z' }, kept: true } }
    const { container, profile } = mount()
    await enter(container, 'first-name', 'Pending')
    expect(await profile.resetDraft()).toBe(true)
    await vi.advanceTimersByTimeAsync(600)
    expect(state.user.onboarding).toEqual({ version: 6, abtests: { new_channel: { branch: 'A', assigned_at: '2026-10-19T11:00:00.000Z' }, kept: true } })
    expect(container.querySelector<HTMLInputElement>('[data-test="onboarding-first-name"]')?.value).toBe('')
    app?.unmount()
    const restored = mount().container
    expect(restored.querySelector<HTMLInputElement>('[data-test="onboarding-first-name"]')?.value).toBe('')
    expect(restored.querySelector<HTMLInputElement>('[data-test="onboarding-last-name"]')?.value).toBe('')
  })
  it('removes unfinished drafts during wizard restart without removing account identity or metadata', () => {
    expect(mergeUserOnboardingProgress({ step: 'intent', status: 'in_progress' }, {
      version: 6,
      app_name: 'Old app',
      app_id: 'com.old',
      intent: 'ota',
      profile_draft: { first_name: 'Draft' },
      profile_completed_at: '2026-10-17T00:00:00Z',
      abtests: { new_channel: { branch: 'A', assigned_at: '2026-10-19T11:00:00.000Z' }, kept: true },
    }, { clearIntent: true, clearProfileDraft: true })).toEqual({
      version: 6,
      step: 'intent',
      status: 'in_progress',
      abtests: { new_channel: { branch: 'A', assigned_at: '2026-10-19T11:00:00.000Z' }, kept: true },
    })
  })
})

it('prefills and confirms complete names in the mandatory initial screen', async () => {
  state.user.first_name = 'Known'
  state.user.last_name = 'User'
  state.user.onboarding = { org_name: 'Example Company' }
  const { container, profile } = mount(true)
  expect(container.querySelector<HTMLInputElement>('[data-test="onboarding-first-name"]')?.value).toBe('Known')
  expect(container.querySelector<HTMLInputElement>('[data-test="onboarding-last-name"]')?.value).toBe('User')
  expect(container.querySelector<HTMLInputElement>('[data-test="onboarding-company-name"]')?.value).toBe('Example Company')
  expect(profile.isValid).toBe(true)
  expect(await profile.save()).toBe(true)
  expect(mocks.update).toHaveBeenCalledWith(expect.objectContaining({ first_name: 'Known', last_name: 'User' }))
})

it('requires a company name on the initial screen and saves it for organization creation', async () => {
  const { container, profile } = mount(true)
  await enter(container, 'first-name', 'Example')
  await enter(container, 'last-name', 'User')
  expect(profile.isValid).toBe(false)
  await enter(container, 'company-name', '   ')
  expect(profile.isValid).toBe(false)
  await enter(container, 'company-name', 'Ex')
  expect(profile.isValid).toBe(false)
  await enter(container, 'company-name', '  Example Company  ')
  expect(profile.isValid).toBe(true)
  expect(await profile.save()).toBe(true)
  expect(state.user.onboarding).toMatchObject({ org_name: 'Example Company' })
  expect(state.user.onboarding).not.toHaveProperty('profile_draft')
})

it.each(['saved company', 'profile draft'])('rejects an overlong company restored from %s', async (source) => {
  const overlongName = 'C'.repeat(81)
  const maxLengthName = 'C'.repeat(80)
  state.user.first_name = 'Example'
  state.user.last_name = 'User'
  state.user.onboarding = source === 'saved company'
    ? { org_name: overlongName }
    : { profile_draft: { company_name: overlongName } }
  const { container, profile } = mount(true)

  expect(container.querySelector<HTMLInputElement>('[data-test="onboarding-company-name"]')?.value).toBe(overlongName)
  expect(profile.isValid).toBe(false)
  expect(await profile.save()).toBe(false)
  expect(mocks.update).not.toHaveBeenCalled()

  await enter(container, 'company-name', `  ${maxLengthName}  `)
  expect(profile.isValid).toBe(true)
  expect(await profile.save()).toBe(true)
  expect(state.user.onboarding).toMatchObject({ org_name: maxLengthName })
})

it('restores company drafts after refresh and preserves a deliberately cleared company', async () => {
  vi.useFakeTimers()
  state.user.onboarding = { org_name: 'Saved Company' }
  const { container } = mount(true)
  await enter(container, 'company-name', 'Draft Company')
  await vi.advanceTimersByTimeAsync(500)
  expect(state.user.onboarding).toMatchObject({ org_name: 'Saved Company', profile_draft: { company_name: 'Draft Company' } })
  app?.unmount()
  const restored = mount(true)
  expect(restored.container.querySelector<HTMLInputElement>('[data-test="onboarding-company-name"]')?.value).toBe('Draft Company')
  await enter(restored.container, 'company-name', '')
  await vi.advanceTimersByTimeAsync(500)
  app?.unmount()
  const cleared = mount(true)
  expect(cleared.container.querySelector<HTMLInputElement>('[data-test="onboarding-company-name"]')?.value).toBe('')
  expect(cleared.profile.isValid).toBe(false)
})

describe('isPhoneOnboarding', () => {
  it('detects phones by user agent or a narrow touch screen, not tablets or desktops', () => {
    expect(isPhoneOnboarding('Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) Mobile/15E148', false)).toBe(true)
    expect(isPhoneOnboarding('Mozilla/5.0 (Linux; Android 15; Pixel 9) Chrome/131.0 Mobile Safari/537.36', false)).toBe(true)
    expect(isPhoneOnboarding('Mozilla/5.0 (Linux; Android 15; SM-X910) Chrome/131.0 Safari/537.36', false)).toBe(false)
    expect(isPhoneOnboarding('Mozilla/5.0 (Linux; Android 15; SM-X910) Chrome/131.0 Safari/537.36', true)).toBe(false)
    expect(isPhoneOnboarding('Mozilla/5.0 (iPad; CPU OS 18_0 like Mac OS X)', false)).toBe(false)
    expect(isPhoneOnboarding('Mozilla/5.0 (iPad; CPU OS 18_0 like Mac OS X)', true)).toBe(false)
    expect(isPhoneOnboarding('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Chrome/131.0', false)).toBe(false)
    // iPadOS in desktop-site mode sends a Macintosh UA; keep split-screen iPads on the normal flow.
    expect(isPhoneOnboarding('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)', true)).toBe(false)
    expect(isPhoneOnboarding('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)', true, { minScreenSide: 768 })).toBe(false)
    // iPhone in desktop-site mode still has a phone-sized physical screen.
    expect(isPhoneOnboarding('Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)', true, { minScreenSide: 390 })).toBe(true)
    // Masked non-Mac phone browser on a narrow touch screen still gets the phone path.
    expect(isPhoneOnboarding('Mozilla/5.0 (X11; Linux x86_64)', true)).toBe(true)
  })

  it('detects phones in the current browser via isCurrentBrowserPhone', () => {
    vi.stubGlobal('navigator', { userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) Mobile/15E148' })
    expect(isCurrentBrowserPhone()).toBe(true)

    vi.stubGlobal('navigator', { userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Chrome/131.0' })
    vi.stubGlobal('matchMedia', vi.fn(() => ({ matches: true })))
    vi.stubGlobal('screen', { width: 768, height: 1024 })
    expect(isCurrentBrowserPhone()).toBe(false)

    vi.stubGlobal('screen', { width: 390, height: 844 })
    expect(isCurrentBrowserPhone()).toBe(true)
  })
})

it('enables single-field fast profile mode when fastMode prop is passed for control users', async () => {
  state.user = {
    id: 'profile-user',
    email: 'alex@gmail.com',
    first_name: '',
    last_name: '',
    onboarding: {
      version: 6,
    } as Json,
    image_url: null,
  }
  const { container, profile } = mount(true, true)
  expect(profile.isFastProfileMode).toBe(true)
  expect(container.querySelector('[data-test="onboarding-last-name"]')).toBeNull()
  expect(profile.isValid).toBe(false)

  await enter(container, 'first-name', 'Alex')
  expect(profile.isValid).toBe(true)

  expect(await profile.save()).toBe(true)
  expect(mocks.update).toHaveBeenCalledWith(expect.objectContaining({ first_name: 'Alex', last_name: '' }))
  expect(state.user.onboarding).toMatchObject({ org_name: 'Alex\'s Workspace', profile_fast_mode: true })
  expect(state.user.onboarding).not.toHaveProperty('profile_draft')

  // Even before name.vue confirms profile_completed_at, switching to desktop keeps fast mode active.
  app?.unmount()
  const desktopRemount = mount(true, false)
  expect(desktopRemount.profile.isFastProfileMode).toBe(true)
  expect(desktopRemount.container.querySelector('[data-test="onboarding-last-name"]')).toBeNull()
  expect(await desktopRemount.profile.resetDraft()).toBe(true)
  expect(state.user.onboarding).not.toHaveProperty('profile_fast_mode')
})

it('clears profile_fast_mode when restarting profile onboarding', () => {
  const merged = mergeUserOnboardingProgress(
    { onboarding_attempt_id: 'new-attempt' },
    { profile_draft: { first_name: 'Alex' }, profile_completed_at: '2026-12-13T10:00:00.000Z', profile_fast_mode: true, version: 6 },
    { clearProfileDraft: true },
  )
  expect(merged).toMatchObject({ onboarding_attempt_id: 'new-attempt', version: 6 })
  expect(merged).not.toHaveProperty('profile_draft')
  expect(merged).not.toHaveProperty('profile_completed_at')
  expect(merged).not.toHaveProperty('profile_fast_mode')
})

it('reconciles resolved fast-profile draft before user update so retry succeeds after reload when that update fails', async () => {
  vi.useFakeTimers()
  state.user = {
    id: 'profile-user',
    email: 'ada@gmail.com',
    first_name: '',
    last_name: '',
    onboarding: {
      version: 6,
    } as Json,
    image_url: null,
  }
  const { container, profile } = mount(true, true)
  await enter(container, 'first-name', 'Ada Lovelace')
  await vi.advanceTimersByTimeAsync(500)
  expect(state.user.onboarding).toMatchObject({
    profile_draft: { first_name: 'Ada Lovelace', last_name: '', company_name: '' },
  })

  mocks.draftWrite
    .mockImplementationOnce(async (onboarding: Json) => ({ data: { onboarding }, error: null }))
    .mockResolvedValueOnce({ data: null, error: new Error('profile update offline') })

  expect(await profile.save()).toBe(false)
  // Nothing is half saved: the names and the rest of the profile are one write.
  expect(state.user.first_name).toBe('')
  expect(state.user.last_name).toBe('')
  expect(state.user.onboarding).toMatchObject({
    profile_draft: { first_name: 'Ada', last_name: 'Lovelace', company_name: 'Ada\'s Workspace' },
  })

  app?.unmount()
  const remounted = mount(true, true)
  // Still the single name field: the split names are not saved yet.
  expect(remounted.container.querySelector<HTMLInputElement>('[data-test="onboarding-first-name"]')?.value).toBe('Ada Lovelace')
  expect(remounted.container.querySelector('[data-test="onboarding-last-name"]')).toBeNull()
  expect(remounted.container.querySelector<HTMLInputElement>('[data-test="onboarding-company-name"]')?.value).toBe('Ada\'s Workspace')
  expect(remounted.profile.isValid).toBe(true)

  expect(await remounted.profile.save()).toBe(true)
  expect(state.user).toMatchObject({ first_name: 'Ada', last_name: 'Lovelace' })
  expect(state.user.onboarding).not.toHaveProperty('profile_draft')
  expect(state.user.onboarding).toMatchObject({ org_name: 'Ada\'s Workspace' })
})

it('preserves full-name fast-mode editing state when user update fails after draft reconciliation', async () => {
  state.user = {
    id: 'profile-user',
    email: 'ada@gmail.com',
    first_name: '',
    last_name: '',
    onboarding: {
      version: 6,
    } as Json,
    image_url: null,
  }
  const { container, profile } = mount(true, true)
  await enter(container, 'first-name', 'Ada Lovelace')

  mocks.draftWrite
    .mockImplementationOnce(async (onboarding: Json) => ({ data: { onboarding }, error: null }))
    .mockResolvedValueOnce({ data: null, error: new Error('users update offline') })

  expect(await profile.save()).toBe(false)
  await nextTick()
  expect(isProxy(state.user.onboarding)).toBe(true)
  expect(state.user.last_name).toBe('')
  expect(container.querySelector<HTMLInputElement>('[data-test="onboarding-first-name"]')?.value).toBe('Ada Lovelace')
  expect(container.querySelector('[data-test="onboarding-last-name"]')).toBeNull()
  expect(container.querySelector<HTMLInputElement>('[data-test="onboarding-company-name"]')?.value).toBe('')

  const reloadContainer = document.createElement('div')
  const reloadApp = createApp(OnboardingProfile, { initial: true, fastMode: true })
  try {
    reloadApp.mount(reloadContainer)
    expect(reloadContainer.querySelector<HTMLInputElement>('[data-test="onboarding-first-name"]')?.value).toBe('Ada Lovelace')
    expect(reloadContainer.querySelector('[data-test="onboarding-last-name"]')).toBeNull()
  }
  finally {
    reloadApp.unmount()
  }

  await enter(container, 'first-name', 'Grace Hopper')
  expect(await profile.save()).toBe(true)
  expect(mocks.update).toHaveBeenCalledWith(expect.objectContaining({ first_name: 'Grace', last_name: 'Hopper' }))
  expect(state.user.onboarding).toMatchObject({ org_name: 'Grace\'s Workspace' })
  expect(state.user.onboarding).not.toHaveProperty('profile_draft')
})
