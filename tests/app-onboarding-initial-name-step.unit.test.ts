// @vitest-environment happy-dom

import { afterEach, describe, expect, it, vi } from 'vitest'
import { createApp, nextTick } from 'vue'
import OnboardingSetupModeChoice from '../src/components/dashboard/OnboardingSetupModeChoice.vue'
import { canEditInitialOnboardingName, showsInitialNameStep } from '../src/utils/onboardingProfile'
import { createOnboardingProgressTracker, PROFILE_ONBOARDING_ANALYTICS_VERSION } from '../src/utils/onboardingProgressAnalytics'

const writerMocks = vi.hoisted(() => ({
  capture: vi.fn(),
  main: {
    auth: { id: 'user-name-step', app_metadata: {} },
    plans: [{ name: 'Solo', mau: 1000 }],
    user: {
      id: 'user-name-step',
      first_name: '',
      last_name: '',
      onboarding: {},
    },
  },
  organization: {
    organizations: [] as { gid: string, name: string }[],
  },
  router: { push: vi.fn() },
}))

vi.mock('vue-i18n', async (importOriginal) => {
  const actual = await importOriginal<typeof import('vue-i18n')>()
  return {
    ...actual,
    useI18n: () => ({ t: (key: string) => key }),
  }
})
vi.mock('vue-router', () => ({ useRouter: () => writerMocks.router }))
vi.mock('vue-sonner', () => ({ toast: { error: vi.fn(), success: vi.fn() } }))
vi.mock('~/composables/useSetupMethodPreference', () => ({
  useSetupMethodPreference: () => ({ manualFirst: { value: false }, rememberSetupMethod: vi.fn() }),
}))
vi.mock('~/stores/main', () => ({ useMainStore: () => writerMocks.main }))
vi.mock('~/stores/organization', () => ({ useOrganizationStore: () => writerMocks.organization }))
vi.mock('~/components/dashboard/InviteTeammateModal.vue', () => ({ default: { template: '<div />' } }))

function configureViewport(phone: boolean) {
  Object.defineProperty(window, 'matchMedia', {
    configurable: true,
    value: vi.fn((query: string) => ({
      addEventListener: vi.fn(),
      addListener: vi.fn(),
      matches: phone && query.includes('max-width: 639px'),
      removeEventListener: vi.fn(),
      removeListener: vi.fn(),
    })),
  })
  Object.defineProperty(window, 'screen', {
    configurable: true,
    value: { width: phone ? 390 : 1280, height: phone ? 844 : 800 },
  })
  Object.defineProperty(navigator, 'userAgent', {
    configurable: true,
    value: phone
      ? 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) Mobile/15E148'
      : 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36',
  })
}

function mountSetupModeChoice(initialScreen: 'choice' | 'invite') {
  const container = document.createElement('div')
  const app = createApp(OnboardingSetupModeChoice, { initialScreen })
  app.config.warnHandler = () => undefined
  app.mount(container)
  return { app, container }
}

describe('initial About you stepper visibility', () => {
  const matchMediaDescriptor = Object.getOwnPropertyDescriptor(window, 'matchMedia')
  const screenDescriptor = Object.getOwnPropertyDescriptor(window, 'screen')
  const userAgentDescriptor = Object.getOwnPropertyDescriptor(navigator, 'userAgent')

  afterEach(() => {
    if (matchMediaDescriptor)
      Object.defineProperty(window, 'matchMedia', matchMediaDescriptor)
    if (screenDescriptor)
      Object.defineProperty(window, 'screen', screenDescriptor)
    if (userAgentDescriptor)
      Object.defineProperty(navigator, 'userAgent', userAgentDescriptor)
  })

  it('omits About you from setup mode and invite steppers on phones without a saved profile', async () => {
    configureViewport(true)
    writerMocks.main.user = { id: 'user-name-step', first_name: '', last_name: '', onboarding: {} }

    const choice = mountSetupModeChoice('choice')
    await nextTick()
    expect(choice.container.textContent).not.toContain('unified-onboarding-step-about-you')
    choice.app.unmount()

    const invite = mountSetupModeChoice('invite')
    await nextTick()
    expect(invite.container.textContent).not.toContain('unified-onboarding-step-about-you')
    invite.app.unmount()
  })

  it('keeps About you on desktop setup mode choice for first-time signups', async () => {
    configureViewport(false)
    writerMocks.main.user = { id: 'user-name-step', first_name: '', last_name: '', onboarding: {} }

    const { app, container } = mountSetupModeChoice('choice')
    await nextTick()
    expect(container.textContent).toContain('unified-onboarding-step-about-you')
    app.unmount()
  })

  it('hides back to About you in AppOnboardingFlow when phones skip the name step', () => {
    const user = { first_name: '', last_name: '', created_via_invite: false, onboarding: {} }
    expect(showsInitialNameStep(user.onboarding, { isPhone: true })).toBe(false)
    expect(canEditInitialOnboardingName(user, false)).toBe(true)
    const canReturnToProfile = showsInitialNameStep(user.onboarding, { isPhone: true }) && canEditInitialOnboardingName(user, false)
    expect(canReturnToProfile).toBe(false)
  })

  it('reports phone pre-org funnel steps without name at analytics version 7', () => {
    const steps = ['intent', 'app_name', 'app_icon', 'organization', 'setup'] as const
    const tracker = createOnboardingProgressTracker({
      capture: writerMocks.capture,
      flow: 'pre_org',
      onboardingVersion: () => PROFILE_ONBOARDING_ANALYTICS_VERSION,
      resumed: false,
      steps,
      apiHost: 'https://api.capgo.test',
      onboardingAttemptId: 'attempt',
      onboardingRunId: 'run',
    })
    tracker.viewStep('intent')
    expect(writerMocks.capture).toHaveBeenCalledWith('onboarding_step_viewed', 'https://api.capgo.test', expect.objectContaining({
      onboarding_version: 7,
      step: 'intent',
      step_index: 0,
      total_steps: 5,
    }))
  })
})