// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createApp, nextTick, shallowReactive } from 'vue'
import DropdownProfile from '../src/components/dashboard/DropdownProfile.vue'
import OnboardingSetupModeChoice from '../src/components/dashboard/OnboardingSetupModeChoice.vue'
import AiOnboardingPage from '../src/pages/onboarding/ai.vue'

const mocks = vi.hoisted(() => ({
  router: {
    push: vi.fn(async () => undefined),
    replace: vi.fn(async () => undefined),
  },
  route: { query: {} as Record<string, string> },
  invokeCapgoApi: vi.fn(async () => ({ data: { id: 'org-ai-created' }, error: null })),
  sendOnboardingEvent: vi.fn(),
  from: vi.fn(),
  replaceUserOnboardingWithRetry: vi.fn(async (_id: string, current: unknown, build: (c: unknown) => unknown) => ({
    status: 'persisted',
    onboarding: build(current),
  })),
  toastError: vi.fn(),
}))

const mainState = shallowReactive({
  auth: { id: 'user-stepper-1', email: 'demo@example.com', app_metadata: {} } as any,
  user: {
    id: 'user-stepper-1',
    email: 'demo@example.com',
    first_name: '',
    last_name: '',
    onboarding: {} as Record<string, unknown>,
  } as any,
  plans: [] as any[],
  awaitInitialLoad: vi.fn(async () => undefined),
  logout: vi.fn(async () => undefined),
})

const orgState = shallowReactive({
  currentOrganization: { gid: 'org-1', name: 'Workspace' } as any,
  organizations: [{ gid: 'org-1', name: 'Workspace', role: 'admin' }] as any[],
  awaitInitialLoad: vi.fn(async () => undefined),
  fetchOrganizations: vi.fn(async () => undefined),
  setCurrentOrganization: vi.fn(),
})

vi.mock('vue-i18n', () => ({ useI18n: () => ({ t: (key: string) => key }) }))
vi.mock('vue-router', () => ({
  useRoute: () => mocks.route,
  useRouter: () => mocks.router,
}))
vi.mock('vue-sonner', () => ({ toast: { error: mocks.toastError, success: vi.fn() } }))
vi.mock('~/stores/main', () => ({ useMainStore: () => mainState }))
vi.mock('~/stores/organization', () => ({
  useOrganizationStore: () => orgState,
  isPendingOrganizationInvite: () => false,
}))
vi.mock('~/services/capgoApi', () => ({
  getCapgoApiErrorCode: () => null,
  invokeCapgoApi: mocks.invokeCapgoApi,
}))
vi.mock('~/services/onboardingTracking', () => ({
  sendOnboardingEvent: mocks.sendOnboardingEvent,
}))
vi.mock('~/services/userOnboardingWriteQueue', () => ({
  replaceUserOnboardingWithRetry: mocks.replaceUserOnboardingWithRetry,
  serializeUserOnboardingWrite: (_id: string, write: () => unknown) => write(),
}))
vi.mock('~/services/apikeys', () => ({
  createDefaultApiKey: vi.fn(async () => 'capgo_key'),
  findUsablePlainApiKey: vi.fn(async () => 'capgo_key'),
  shareInFlightApiKeyLoad: vi.fn(async (_k: unknown, load: () => Promise<unknown>) => load()),
}))
vi.mock('~/services/console', () => ({
  useConsole: () => ({ from: mocks.from }),
  isSpoofed: () => false,
  getLocalConfig: () => ({ apiHost: 'https://api.capgo.test' }),
}))
vi.mock('~/composables/useSetupMethodPreference', () => ({
  useSetupMethodPreference: () => ({ manualFirst: { value: false }, rememberSetupMethod: vi.fn() }),
}))
vi.mock('~/composables/useAppNavigation', () => ({
  useAppNavigation: () => ({
    canSpoofUsers: { value: false },
    spoofed: { value: false },
    spoofLoading: { value: false },
    showLogAsDialog: vi.fn(),
    leaveSpoofSession: vi.fn(),
  }),
}))

let mountedApp: ReturnType<typeof createApp> | undefined
let mountedContainer: HTMLElement | undefined

function unmount() {
  mountedApp?.unmount()
  mountedApp = undefined
  mountedContainer?.remove()
  mountedContainer = undefined
}

async function mountComponent(component: any, props: Record<string, unknown> = {}) {
  unmount()
  mountedContainer = document.createElement('div')
  document.body.appendChild(mountedContainer)
  mountedApp = createApp(component, props)
  mountedApp.config.warnHandler = () => undefined
  mountedApp.mount(mountedContainer)
  await nextTick()
  await Promise.resolve()
  await nextTick()
  return mountedContainer
}

beforeEach(() => {
  vi.clearAllMocks()
  mainState.user = {
    id: 'user-stepper-1',
    email: 'demo@example.com',
    first_name: '',
    last_name: '',
    onboarding: {},
  }
  orgState.organizations = [{ gid: 'org-1', name: 'Workspace', role: 'admin' }]
  orgState.currentOrganization = { gid: 'org-1', name: 'Workspace' }
  mocks.from.mockImplementation((table: string) => {
    if (table === 'apps') {
      return {
        select: () => ({
          eq: () => ({
            order: () => ({
              limit: async () => ({ data: [], error: null }),
            }),
            limit: async () => ({ data: [], error: null }),
          }),
        }),
      }
    }
    return {
      select: () => ({
        eq: () => ({
          maybeSingle: async () => ({ data: { onboarding: mainState.user.onboarding }, error: null }),
        }),
      }),
    }
  })
})

afterEach(() => {
  unmount()
  vi.unstubAllGlobals()
})

describe('mobile onboarding stepper omits skipped About you step on setup-mode and AI screens', () => {
  it('omits About you in OnboardingSetupModeChoice on phones that skipped /onboarding/name and keeps it on desktop or completed profiles', async () => {
    vi.stubGlobal('navigator', { userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) Mobile/15E148' })
    const phoneContainer = await mountComponent(OnboardingSetupModeChoice, { initialScreen: 'choice' })
    const phoneSteps = [...phoneContainer.querySelectorAll('nav[aria-label="app-onboarding-progress-label"] li')].map(el => el.textContent ?? '')
    expect(phoneSteps).toHaveLength(3)
    expect(phoneSteps.some(text => text.includes('unified-onboarding-step-about-you'))).toBe(false)
    expect(phoneSteps[0]).toContain('ai-onboarding-step-mode')

    mainState.user = { ...mainState.user, onboarding: { profile_completed_at: '2026-12-14T12:00:00Z' } }
    const completedPhoneContainer = await mountComponent(OnboardingSetupModeChoice, { initialScreen: 'choice' })
    const completedPhoneSteps = [...completedPhoneContainer.querySelectorAll('nav[aria-label="app-onboarding-progress-label"] li')].map(el => el.textContent ?? '')
    expect(completedPhoneSteps).toHaveLength(4)
    expect(completedPhoneSteps[0]).toContain('unified-onboarding-step-about-you')

    vi.unstubAllGlobals()
    mainState.user = { ...mainState.user, onboarding: {} }
    const desktopContainer = await mountComponent(OnboardingSetupModeChoice, { initialScreen: 'choice' })
    const desktopSteps = [...desktopContainer.querySelectorAll('nav[aria-label="app-onboarding-progress-label"] li')].map(el => el.textContent ?? '')
    expect(desktopSteps).toHaveLength(4)
    expect(desktopSteps[0]).toContain('unified-onboarding-step-about-you')
  })

  it('omits About you in /onboarding/ai on phones that skipped /onboarding/name and keeps it on desktop', async () => {
    vi.stubGlobal('navigator', { userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) Mobile/15E148' })
    const phoneContainer = await mountComponent(AiOnboardingPage)
    await vi.waitFor(() => {
      const items = phoneContainer.querySelectorAll('nav[aria-label="app-onboarding-progress-label"] li')
      expect(items.length).toBeGreaterThan(0)
    })
    const phoneSteps = [...phoneContainer.querySelectorAll('nav[aria-label="app-onboarding-progress-label"] li')].map(el => el.textContent ?? '')
    expect(phoneSteps).toHaveLength(3)
    expect(phoneSteps.some(text => text.includes('unified-onboarding-step-about-you'))).toBe(false)
    expect(phoneSteps[0]).toContain('ai-onboarding-step-mode')

    vi.unstubAllGlobals()
    const desktopContainer = await mountComponent(AiOnboardingPage)
    await vi.waitFor(() => {
      const items = desktopContainer.querySelectorAll('nav[aria-label="app-onboarding-progress-label"] li')
      expect(items.length).toBeGreaterThan(0)
    })
    const desktopSteps = [...desktopContainer.querySelectorAll('nav[aria-label="app-onboarding-progress-label"] li')].map(el => el.textContent ?? '')
    expect(desktopSteps).toHaveLength(4)
    expect(desktopSteps[0]).toContain('unified-onboarding-step-about-you')
  })

  it('blocks AI org creation when profile_skipped_name_gate persistence fails on phones', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    vi.stubGlobal('navigator', { userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) Mobile/15E148' })
    vi.spyOn(window, 'matchMedia').mockImplementation((query: string) => ({
      matches: query.includes('pointer: coarse'),
      media: query,
      onchange: null,
      addListener: () => {},
      removeListener: () => {},
      addEventListener: () => {},
      removeEventListener: () => {},
      dispatchEvent: () => false,
    }))
    orgState.organizations = []
    orgState.currentOrganization = null
    mainState.user = { ...mainState.user, onboarding: { intent: 'ota' } }
    mocks.replaceUserOnboardingWithRetry.mockResolvedValueOnce({ status: 'error', onboarding: {} })
    mocks.invokeCapgoApi.mockClear()

    const container = await mountComponent(OnboardingSetupModeChoice, { initialScreen: 'ai' })
    await vi.waitFor(() => expect(container.querySelector('[data-test="onboarding-ai-plan"]')).not.toBeNull())
    container.querySelector<HTMLInputElement>('[data-test="onboarding-ai-goal-ota"] input')!.dispatchEvent(new Event('change', { bubbles: true }))
    await nextTick()
    container.querySelector<HTMLInputElement>('[data-test="onboarding-ai-plan-option"] input')!.dispatchEvent(new Event('change', { bubbles: true }))
    await nextTick()
    const orgInput = container.querySelector<HTMLInputElement>('[data-test="onboarding-ai-org-name"]')!
    orgInput.value = 'Example Org'
    orgInput.dispatchEvent(new Event('input', { bubbles: true }))
    await nextTick()
    container.querySelector<HTMLFormElement>('[data-test="onboarding-ai-plan"]')!.dispatchEvent(new Event('submit', { cancelable: true, bubbles: true }))
    await vi.waitFor(() => expect(mocks.toastError).toHaveBeenCalled())

    expect(mocks.invokeCapgoApi).not.toHaveBeenCalledWith('organization', expect.objectContaining({ method: 'POST' }))
    vi.unstubAllGlobals()
  })

  it('shows email once with an email-derived avatar initial in DropdownProfile when names are empty', async () => {
    mainState.user = {
      id: 'user-nameless',
      email: 'alex@example.com',
      first_name: '',
      last_name: '',
      image_url: null,
      onboarding: { profile_skipped_name_gate: true },
    }
    const container = await mountComponent(DropdownProfile)
    const trigger = container.querySelector<HTMLButtonElement>('[data-test="sidebar-account"]')!
    expect(trigger.getAttribute('aria-label')).toBe('alex@example.com')
    expect(trigger.textContent?.match(/alex@example\.com/g)).toHaveLength(1)
    expect(trigger.textContent).toContain('A')
    expect(trigger.textContent).not.toContain('MD')
  })
})
