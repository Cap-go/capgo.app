// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createApp, defineComponent, h, nextTick, ref } from 'vue'
import AppOnboardingBuilderChecklist from '../src/components/dashboard/AppOnboardingBuilderChecklist.vue'
import { BUILDER_STEP_IDS } from '../src/services/builderOnboardingChecklist'

const mocks = vi.hoisted(() => ({
  manualFirst: null as unknown as { value: boolean },
  rememberSetupMethod: vi.fn(),
  onboarding: null as unknown,
  progress: vi.fn(),
  build: vi.fn(),
}))

vi.mock('vue-i18n', () => ({ useI18n: () => ({ t: (key: string, values?: Record<string, string>) => values ? `${key}:${Object.values(values).join(',')}` : key }) }))
vi.mock('~/utils/onboardingSkipStep', () => ({ skipOnboardingStep: vi.fn() }))
vi.mock('~/modules/i18n', () => ({ i18n: { global: { t: (key: string) => key, locale: { value: 'en' } } } }))
vi.mock('vue-router', () => ({ useRoute: () => ({ query: {} }) }))
vi.mock('~/composables/useSetupMethodPreference', () => ({
  useSetupMethodPreference: () => ({ manualFirst: mocks.manualFirst, rememberSetupMethod: mocks.rememberSetupMethod }),
}))
vi.mock('~/services/console', () => {
  let signal: AbortSignal
  const query: any = {
    abortSignal: (value: AbortSignal) => {
      signal = value
      return query
    },
    select: () => query,
    eq: () => query,
    order: () => query,
    limit: () => mocks.build(signal),
    maybeSingle: () => mocks.progress(signal),
  }
  return { useConsole: () => ({ from: () => query }) }
})

const command = 'npx @capgo/cli@latest build init -a ak_1234567890abcdef3f9a'
const cleanups: Array<() => void> = []

function onboarding(started: Partial<Record<'ios' | 'android', string>> = {}, completed: Array<'ios' | 'android'> = []) {
  return { setup: {
    todo_list_version: 4,
    builder_todo_list_version: '1',
    paths: ['builder'],
    selected_path: 'builder',
    steps: { builder: Object.fromEntries((['ios', 'android'] as const).map(platform => [platform, Object.fromEntries(BUILDER_STEP_IDS[platform].map(id => [id, { status: completed.includes(platform) || started[platform] === id ? 'done' : 'pending' }]))])) },
  } }
}

function mount(value = onboarding(), appId = ref('com.example.builder'), active = ref(true)) {
  mocks.onboarding = value
  const events: Record<string, unknown[][]> = {}
  const record = (name: string) => (...args: unknown[]) => (events[name] ??= []).push(args)
  const host = document.createElement('div')
  const app = createApp(defineComponent({
    setup: () => () => h(AppOnboardingBuilderChecklist, {
      appId: appId.value,
      active: active.value,
      onSnapshot: record('snapshot'),
      initialOnboarding: value,
      command,
      hiding: false,
      leaving: false,
      onCopyCommand: record('copyCommand'),
      onMethodSelected: record('methodSelected'),
      onPlatformChanged: record('platformChanged'),
    }),
  }))
  app.component('RouterLink', defineComponent({ setup: (_, { slots }) => () => h('a', slots.default?.()) }))
  app.mount(host)
  cleanups.push(() => app.unmount())
  return { host, events, find: (test: string) => host.querySelector<HTMLElement>(`[data-test="${test}"]`) }
}

beforeEach(() => {
  vi.stubGlobal('matchMedia', () => ({ matches: true }))
  mocks.manualFirst = ref(false)
  mocks.rememberSetupMethod.mockReset()
  mocks.build.mockReset().mockResolvedValue({ data: [], error: null })
  mocks.progress.mockReset().mockImplementation(async () => ({ data: { onboarding: mocks.onboarding }, error: null }))
})

afterEach(() => {
  cleanups.splice(0).forEach(cleanup => cleanup())
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

describe('Builder setup method choice', () => {
  it('opens on the AI assistant and waits for setup without asking for a platform', () => {
    const { find } = mount()
    expect(find('builder-method-ai')?.getAttribute('aria-pressed')).toBe('true')
    expect(find('builder-checklist-ai-setup')).not.toBeNull()
    expect(find('builder-checklist-terminal')).toBeNull()
    expect(find('builder-checklist-waiting')?.textContent).toContain('builder-checklist-waiting-ai')
    expect(find('builder-platform-ios')).toBeNull()
    expect(find('builder-platform-android')).toBeNull()
  })

  it('switches to the terminal command without --platform and keeps the key hidden until revealed', async () => {
    const { find, events } = mount()
    find('builder-method-terminal')!.click()
    await nextTick()
    expect(events.methodSelected).toEqual([['terminal']])
    expect(mocks.rememberSetupMethod).toHaveBeenCalledWith('manual')
    expect(find('builder-checklist-ai-setup')).toBeNull()
    expect(find('builder-checklist-command')?.textContent).toBe('npx @capgo/cli@latest build init -a ak_••••••••3f9a')
    expect(find('builder-checklist-waiting')?.textContent).toContain('builder-checklist-waiting-terminal')
    find('builder-checklist-command-reveal')!.click()
    await nextTick()
    expect(find('builder-checklist-command')?.textContent).toBe(command)
    find('builder-checklist-command-copy')!.click()
    expect(events.copyCommand).toEqual([[]])
  })

  it('opens on the terminal when the user last picked the manual way', () => {
    mocks.manualFirst.value = true
    const { find } = mount()
    expect(find('builder-method-terminal')?.getAttribute('aria-pressed')).toBe('true')
    expect(find('builder-checklist-terminal')).not.toBeNull()
  })

  it('follows the saved method once the user loads, until the user picks one', async () => {
    const { find } = mount()
    mocks.manualFirst.value = true
    await nextTick()
    expect(find('builder-method-terminal')?.getAttribute('aria-pressed')).toBe('true')
    find('builder-method-ai')!.click()
    mocks.manualFirst.value = false
    mocks.manualFirst.value = true
    await nextTick()
    expect(find('builder-method-ai')?.getAttribute('aria-pressed')).toBe('true')
  })

  it('keeps a click on the already selected AI card over a manual preference loaded later', async () => {
    const { find } = mount()
    find('builder-method-ai')!.click()
    mocks.manualFirst.value = true
    await nextTick()
    expect(find('builder-method-ai')?.getAttribute('aria-pressed')).toBe('true')
  })

  it('still adds the second platform after the first one completed', async () => {
    vi.useFakeTimers()
    const { find } = mount(onboarding({}, ['ios']))
    await vi.advanceTimersByTimeAsync(0)
    expect(find('builder-platform-android')).toBeNull()
    mocks.onboarding = onboarding({ android: 'start_setup' }, ['ios'])
    await vi.advanceTimersByTimeAsync(5000)
    expect(find('builder-platform-android')).not.toBeNull()
    expect(find('builder-platform-ios')?.getAttribute('aria-pressed')).toBe('true')
  })

  it('shows the steps of the platform the CLI or assistant started', async () => {
    const { find, events } = mount(onboarding({ android: 'start_setup' }))
    await nextTick()
    expect(find('builder-checklist-waiting')).toBeNull()
    expect(find('builder-platform-android')?.getAttribute('aria-pressed')).toBe('true')
    expect(find('builder-platform-ios')).toBeNull()
    expect(find('builder-step-prepare_keystore')).not.toBeNull()
    expect(events.platformChanged).toEqual([['android']])
  })

  it('folds the setup instructions once a platform has started so progress stays in view', async () => {
    const { find, host } = mount(onboarding({ ios: 'start_setup' }))
    await nextTick()
    expect(find('builder-checklist-methods')).toBeNull()
    expect(find('builder-checklist-ai-setup')).toBeNull()
    // The card pick is not what started the setup, so the summary does not name a method.
    expect(find('builder-checklist-setup-summary')?.textContent).not.toContain('builder-checklist-method-ai')
    const toggle = find('builder-checklist-setup-toggle')!
    expect(toggle.getAttribute('aria-expanded')).toBe('false')
    expect(toggle.hasAttribute('aria-controls')).toBe(false)
    toggle.click()
    await nextTick()
    expect(toggle.getAttribute('aria-expanded')).toBe('true')
    expect(host.querySelector(`[id="${toggle.getAttribute('aria-controls')}"]`)).not.toBeNull()
    expect(find('builder-checklist-methods')).not.toBeNull()
    expect(find('builder-checklist-ai-setup')).not.toBeNull()
  })

  it('keeps the setup instructions open while waiting for the first platform', () => {
    const { find } = mount()
    expect(find('builder-checklist-setup-summary')).toBeNull()
    expect(find('builder-checklist-methods')).not.toBeNull()
  })

  it('adds a tab for the second platform only once it has started', async () => {
    const { find } = mount(onboarding({ ios: 'start_setup', android: 'start_setup' }))
    await nextTick()
    expect(find('builder-platform-ios')?.getAttribute('aria-pressed')).toBe('true')
    find('builder-platform-android')!.click()
    await nextTick()
    expect(find('builder-step-prepare_keystore')).not.toBeNull()
  })
})

describe('Builder checklist polling', () => {
  it('lets Retry replace a pending poll and cancels the replacement on unmount', async () => {
    vi.useFakeTimers()
    mocks.progress.mockResolvedValueOnce({ error: new Error('offline') }).mockImplementation(() => new Promise(() => {}))
    const { find } = mount()
    await vi.advanceTimersByTimeAsync(5000)
    find('builder-checklist-waiting-retry')!.click()
    expect(mocks.progress).toHaveBeenCalledTimes(3)
    expect(mocks.progress.mock.calls[1][0].aborted).toBe(true)
    cleanups.pop()!()
    expect(mocks.progress.mock.calls[2][0].aborted).toBe(true)
    await vi.advanceTimersByTimeAsync(35_000)
    expect(mocks.progress).toHaveBeenCalledTimes(3)
  })

  it('keeps build polling independent and replaces a hung progress read', async () => {
    vi.useFakeTimers()
    mocks.progress.mockImplementationOnce(() => new Promise(() => {}))
    const { events } = mount(onboarding({ android: 'start_setup' }))
    await vi.advanceTimersByTimeAsync(25_000)
    expect(mocks.progress).toHaveBeenCalledTimes(1)
    expect(mocks.build).toHaveBeenCalledTimes(6)
    await vi.advanceTimersByTimeAsync(10_000)
    expect(mocks.progress.mock.calls[0][0].aborted).toBe(true)
    expect(events.snapshot).toBeDefined()
  })

  it('ignores late responses after returning to the same app, switching platforms and deactivating', async () => {
    vi.useFakeTimers()
    const first = Promise.withResolvers<unknown>()
    mocks.progress.mockReturnValueOnce(first.promise).mockImplementation(() => new Promise(() => {}))
    mocks.build.mockImplementation(() => new Promise(() => {}))
    const appId = ref('com.example.a')
    const active = ref(true)
    const { events, find } = mount(onboarding({ ios: 'start_setup', android: 'start_setup' }), appId, active)
    appId.value = 'com.example.b'
    await nextTick()
    appId.value = 'com.example.a'
    await nextTick()
    first.resolve({ data: { onboarding: onboarding() }, error: null })
    await vi.advanceTimersByTimeAsync(5000)
    expect(events.snapshot).toBeUndefined()
    expect(mocks.progress).toHaveBeenCalledTimes(3)
    expect(mocks.build).toHaveBeenCalledTimes(3)
    find('builder-platform-android')!.click()
    await nextTick()
    find('builder-platform-ios')!.click()
    await nextTick()
    expect(mocks.build).toHaveBeenCalledTimes(5)
    active.value = false
    await vi.advanceTimersByTimeAsync(5000)
    expect(mocks.build.mock.calls.every(([signal]) => signal.aborted)).toBe(true)
    expect(mocks.progress.mock.calls.every(([signal]) => signal.aborted)).toBe(true)
    active.value = true
    await nextTick()
    expect(mocks.progress).toHaveBeenCalledTimes(4)
    expect(mocks.build).toHaveBeenCalledTimes(6)
  })
})
