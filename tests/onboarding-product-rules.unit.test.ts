// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { computed, createApp, defineComponent, h, nextTick, ref } from 'vue'
import AppOnboardingBuilderChecklist from '../src/components/dashboard/AppOnboardingBuilderChecklist.vue'
import AppOnboardingSetupChecklist from '../src/components/dashboard/AppOnboardingSetupChecklist.vue'
import AppOnboardingSkipStep from '../src/components/dashboard/AppOnboardingSkipStep.vue'
import CiCdSetupGuide from '../src/components/dashboard/CiCdSetupGuide.vue'
import StepsBuild from '../src/components/dashboard/StepsBuild.vue'
import StepsBundle from '../src/components/dashboard/StepsBundle.vue'

const mocks = vi.hoisted(() => ({
  findUsablePlainApiKey: vi.fn(),
  createDefaultApiKey: vi.fn(),
  invokeCapgoApi: vi.fn(),
  toastSuccess: vi.fn(),
  toastError: vi.fn(),
  sendEvent: vi.fn(),
  sendOnboardingEvent: vi.fn(),
  rememberSetupMethod: vi.fn(),
  skipOnboardingStep: vi.fn(),
  progressState: {
    onboarding: {
      todo_list_version: 4,
      ota_todo_list_version: '1',
      steps: {
        login_cli_mcp: { status: 'pending' },
        add_channel: { status: 'pending' },
        add_updater: { status: 'pending' },
        add_code: { status: 'pending' },
        run_device: { status: 'pending' },
        upload_bundle: { status: 'pending' },
        test_update: { status: 'pending' },
      },
    } as any,
    rawOnboarding: {} as any,
    hasChannel: false as boolean | null,
    defaultChannels: false,
    refreshError: false,
    refreshOnboarding: vi.fn(),
    applyOnboarding: vi.fn(),
  },
  builderRefreshShouldReject: false,
  awaitInitialLoad: vi.fn(),
  setupQuery: vi.fn(),
  versionsCount: 0,
  versionsCountError: false,
  encryptionPolicyError: false,
  latestVersionId: 'ver-1',
  writeText: vi.fn(),
}))

vi.mock('vue-i18n', () => ({
  useI18n: () => ({ t: (key: string) => key }),
  createI18n: () => ({ global: { t: (key: string) => key }, install: () => {} }),
}))
vi.mock('vue-router', () => ({
  useRoute: () => ({ query: {} }),
  useRouter: () => ({ push: vi.fn() }),
  RouterLink: defineComponent({
    props: ['to'],
    setup: (props, { slots }) => () => h('a', { href: String(props.to) }, slots.default?.()),
  }),
}))
vi.mock('vue-sonner', () => ({ toast: { success: mocks.toastSuccess, error: mocks.toastError } }))
vi.mock('../src/services/apikeys', () => ({
  findUsablePlainApiKey: mocks.findUsablePlainApiKey,
  createDefaultApiKey: mocks.createDefaultApiKey,
}))
vi.mock('../src/services/capgoApi', () => ({ invokeCapgoApi: mocks.invokeCapgoApi }))
vi.mock('../src/services/consoleApiHost', () => ({ buildChinaConsoleCliApiHostArg: () => '' }))
vi.mock('../src/services/tracking', () => ({ sendEvent: mocks.sendEvent }))
vi.mock('../src/services/onboardingTracking', () => ({ sendOnboardingEvent: mocks.sendOnboardingEvent }))
vi.mock('../src/utils/onboardingSkipStep', () => ({ skipOnboardingStep: mocks.skipOnboardingStep }))
vi.mock('../src/composables/useSetupMethodPreference', () => ({
  useSetupMethodPreference: () => ({
    manualFirst: ref(false),
    rememberSetupMethod: mocks.rememberSetupMethod,
  }),
}))
vi.mock('../src/composables/useAppOnboardingCliProgress', () => ({
  useAppOnboardingCliProgress: () => ({
    onboarding: computed(() => mocks.progressState.onboarding),
    rawOnboarding: computed(() => mocks.progressState.rawOnboarding),
    hasChannel: computed(() => mocks.progressState.hasChannel),
    defaultChannels: computed(() => mocks.progressState.defaultChannels),
    refreshError: computed(() => mocks.progressState.refreshError),
    refreshOnboarding: mocks.progressState.refreshOnboarding,
    applyOnboarding: mocks.progressState.applyOnboarding,
  }),
}))
vi.mock('../src/stores/main', () => ({ useMainStore: () => ({ user: { id: 'user-1' } }) }))
vi.mock('../src/stores/display', () => ({ useDisplayStore: () => ({ messageToast: '' }) }))
vi.mock('../src/stores/dialogv2', () => ({
  useDialogV2Store: () => ({ openDialog: vi.fn(), onDialogDismiss: async () => {} }),
}))
vi.mock('../src/stores/organization', () => ({
  useOrganizationStore: () => ({
    currentOrganization: { gid: 'org-1' },
    awaitInitialLoad: mocks.awaitInitialLoad,
    getAppByAppId: () => undefined,
    updateAppOnboarding: vi.fn(),
  }),
}))
vi.mock('../src/services/console', () => ({
  useConsole: () => ({
    auth: { getClaims: async () => ({ data: { claims: { sub: 'user-1' } } }) },
    rpc: () => ({
      single: async () => mocks.encryptionPolicyError
        ? { data: null, error: { message: 'policy unavailable' } }
        : { data: { owner_org: 'org-1', enforce_encrypted_bundles: true }, error: null },
    }),
    from: (table: string) => {
      const chain: any = {
        abortSignal: () => chain,
        select: () => chain,
        eq: () => chain,
        order: () => chain,
        limit: () => chain,
        maybeSingle: async () => {
          if (table === 'apps' && mocks.builderRefreshShouldReject)
            throw new Error('Network offline')
          return { data: null, error: null }
        },
        then: (resolve: (value: unknown) => void, reject: (error: unknown) => void) => {
          if (table === 'app_versions' || table === 'build_requests')
            return mocks.setupQuery(table).then(resolve, reject)
          if (table === 'channels')
            return Promise.resolve({ data: [{ name: 'production', public: true, ios: true, android: true, electron: false, current_version: null, rollout_bundle: null }], error: null }).then(resolve, reject)
          return Promise.resolve({ count: 0, data: [], error: null }).then(resolve, reject)
        },
      }
      return chain
    },
  }),
}))
vi.mock('../src/components/dashboard/AiAgentTaskCard.vue', () => ({ default: { render: () => h('div') } }))
vi.mock('../src/components/dashboard/InviteTeammateModal.vue', () => ({ default: { render: () => h('div') } }))
vi.mock('../src/components/dashboard/TechnicalTeammateInviteCard.vue', () => ({ default: { render: () => h('div') } }))
vi.mock('../src/components/dashboard/ChannelSetupOnboardingDialog.vue', () => ({ default: { render: () => h('div') } }))
vi.mock('../src/components/dashboard/AppOnboardingBuilderAiSetup.vue', () => ({ default: { render: () => h('div') } }))
vi.mock('../src/components/dashboard/BuildLiveProgress.vue', () => ({ default: { render: () => h('div') } }))

const cleanups: Array<() => void> = []
function mount(component: any, props: Record<string, unknown> = {}) {
  const host = document.createElement('div')
  document.body.appendChild(host)
  const app = createApp(component, props)
  app.component('RouterLink', defineComponent({
    props: ['to'],
    setup: (linkProps, { slots }) => () => h('a', { href: String(linkProps.to) }, slots.default?.()),
  }))
  app.mount(host)
  cleanups.push(() => {
    app.unmount()
    host.remove()
  })
  return host
}

beforeEach(() => {
  vi.resetAllMocks()
  mocks.awaitInitialLoad.mockResolvedValue(undefined)
  mocks.setupQuery.mockImplementation(async (table: string) => {
    if (table === 'build_requests')
      return { count: 0, data: [], error: null }
    return mocks.versionsCountError
      ? { count: null, data: null, error: { message: 'temporary timeout' } }
      : { count: mocks.versionsCount, data: [{ id: mocks.latestVersionId }], error: null }
  })
  mocks.builderRefreshShouldReject = false
  mocks.versionsCount = 0
  mocks.versionsCountError = false
  mocks.encryptionPolicyError = false
  mocks.latestVersionId = 'ver-1'
  mocks.sendEvent.mockResolvedValue(undefined)
  mocks.invokeCapgoApi.mockResolvedValue({ data: { variants: [] }, error: null })
  mocks.writeText.mockResolvedValue(undefined)
  Object.defineProperty(navigator, 'clipboard', {
    value: { writeText: mocks.writeText },
    configurable: true,
  })
  mocks.progressState.onboarding = {
    todo_list_version: 4,
    ota_todo_list_version: '1',
    steps: {
      login_cli_mcp: { status: 'pending' },
      add_channel: { status: 'pending' },
      add_updater: { status: 'pending' },
      add_code: { status: 'pending' },
      run_device: { status: 'pending' },
      upload_bundle: { status: 'pending' },
      test_update: { status: 'pending' },
    },
  }
})

function unmountAll() {
  cleanups.splice(0).forEach(cleanup => cleanup())
}

afterEach(() => {
  unmountAll()
  vi.useRealTimers()
})

describe('AppOnboardingSkipStep presets', () => {
  it('fills a structured preset reason in one click and enables confirmation', async () => {
    const onSkip = vi.fn()
    const host = mount(AppOnboardingSkipStep, { skipping: false, testId: 'setup-checklist', onSkip })
    ;(host.querySelector('[data-test="setup-checklist-skip-step"]') as HTMLButtonElement).click()
    await nextTick()

    const confirm = host.querySelector('[data-test="setup-checklist-skip-confirm"]') as HTMLButtonElement
    expect(confirm.disabled).toBe(true)

    ;(host.querySelector('[data-test="setup-checklist-skip-preset-ai-ci"]') as HTMLButtonElement).click()
    await nextTick()
    expect(confirm.disabled).toBe(false)

    confirm.closest('form')!.dispatchEvent(new Event('submit', { cancelable: true }))
    expect(onSkip).toHaveBeenCalledExactlyOnceWith('setup-checklist-skip-preset-ai-ci')
  })
})

describe('AppOnboardingSetupChecklist resilience and troubleshooting', () => {
  it('shows an inline API key error with a Retry button instead of infinite loading', async () => {
    const onRetryCommand = vi.fn()
    const host = mount(AppOnboardingSetupChecklist, {
      appId: 'com.example.ota',
      command: '',
      commandError: true,
      hiding: false,
      leaving: false,
      onRetryCommand,
    })

    expect(host.querySelector('[data-test="setup-checklist-command-error"]')).not.toBeNull()
    ;(host.querySelector('[data-test="setup-checklist-command-retry"]') as HTMLButtonElement).click()
    expect(onRetryCommand).toHaveBeenCalledOnce()
  })

  it('opens undelivered-update troubleshooting when a device connected but test_update is still pending', async () => {
    mocks.progressState.onboarding = {
      todo_list_version: 4,
      ota_todo_list_version: '1',
      steps: {
        login_cli_mcp: { status: 'done' },
        add_channel: { status: 'done' },
        add_updater: { status: 'done' },
        add_code: { status: 'done' },
        run_device: { status: 'done' },
        upload_bundle: { status: 'done' },
        test_update: { status: 'pending' },
      },
    }
    const host = mount(AppOnboardingSetupChecklist, {
      appId: 'com.example.ota',
      command: 'npx @capgo/cli@latest i capgo_test',
      hiding: false,
      leaving: false,
    })

    const help = host.querySelector('[data-test="setup-checklist-test-update-help"]') as HTMLDetailsElement
    expect(help).not.toBeNull()
    expect(help.open).toBe(true)
    expect(host.querySelector('[data-test="setup-checklist-open-bundles"]')?.getAttribute('href')).toBe('/app/com.example.ota/bundles')
    expect(host.querySelector('[data-test="setup-checklist-open-channels"]')?.getAttribute('href')).toBe('/app/com.example.ota/channels')
  })
})

describe('AppOnboardingBuilderChecklist error recovery', () => {
  it('shows refresh errors and a Retry button in the waiting state when polling throws', async () => {
    mocks.builderRefreshShouldReject = true
    const host = mount(AppOnboardingBuilderChecklist, {
      appId: 'com.example.builder',
      command: 'npx @capgo/cli@latest build init -a capgo_test',
      hiding: false,
      leaving: false,
    })

    await vi.waitFor(() => {
      expect(host.querySelector('[data-test="builder-checklist-waiting-retry"]')).not.toBeNull()
    })
    expect(host.querySelector('[data-test="builder-checklist-waiting"]')?.textContent).toContain('setup-checklist-refresh-error')
  })

  it('shows an inline API key error with Retry in terminal mode when commandError is true', async () => {
    const onRetryCommand = vi.fn()
    const host = mount(AppOnboardingBuilderChecklist, {
      appId: 'com.example.builder',
      command: '',
      commandError: true,
      hiding: false,
      leaving: false,
      onRetryCommand,
    })
    ;(host.querySelector('[data-test="builder-method-terminal"]') as HTMLButtonElement).click()
    await nextTick()

    expect(host.querySelector('[data-test="builder-checklist-command-error"]')).not.toBeNull()
    ;(host.querySelector('[data-test="builder-checklist-command-retry"]') as HTMLButtonElement).click()
    expect(onRetryCommand).toHaveBeenCalledOnce()
  })
})

describe.each([
  { name: 'bundle', component: StepsBundle, props: {} },
  { name: 'build', component: StepsBuild, props: { platformBuildCounts: { ios: 1, android: 0 } } },
])('$name setup polling', ({ name, component, props }) => {
  it.each([
    { pending: 'organization load', queries: 0 },
    { pending: 'initial count', queries: 1 },
    { pending: 'poll count', queries: 2 },
    { pending: 'latest ID', queries: 3 },
  ])('ignores a late $pending after unmount', async ({ pending, queries }) => {
    vi.useFakeTimers()
    mocks.findUsablePlainApiKey.mockResolvedValue('capgo_test')
    const late = Promise.withResolvers<unknown>()
    if (pending === 'organization load') {
      mocks.awaitInitialLoad.mockReturnValueOnce(late.promise)
    }
    else {
      if (pending !== 'initial count')
        mocks.setupQuery.mockResolvedValueOnce({ count: 0 })
      if (pending === 'latest ID')
        mocks.setupQuery.mockResolvedValueOnce({ count: 1 })
      mocks.setupQuery.mockReturnValueOnce(late.promise)
    }

    const host = mount(component, {
      onboarding: true,
      appId: 'com.example.setup',
      ...props,
    })
    await vi.advanceTimersByTimeAsync(0)
    host.querySelector<HTMLButtonElement>(`[data-test="steps-${name}-copy-0"]`)!.click()
    const waitingForPoll = pending === 'poll count' || pending === 'latest ID'
    await vi.advanceTimersByTimeAsync(waitingForPoll ? 2100 : 130)
    expect(mocks.awaitInitialLoad).toHaveBeenCalledOnce()
    expect(mocks.setupQuery).toHaveBeenCalledTimes(queries)
    unmountAll()
    mocks.sendOnboardingEvent.mockClear()

    late.resolve({ count: 1, data: [{ id: 'new-id' }] })
    await vi.advanceTimersByTimeAsync(6000)
    expect(mocks.setupQuery).toHaveBeenCalledTimes(queries)
    expect(mocks.sendOnboardingEvent).not.toHaveBeenCalled()
  })
})

describe('StepsBundle dead-end and error fixes', () => {
  it('shows API key error with Retry instead of copying a literal [APIKEY] placeholder', async () => {
    mocks.findUsablePlainApiKey.mockRejectedValue(new Error('DB offline'))
    const host = mount(StepsBundle, { onboarding: true, appId: 'com.example.bundle' })

    await vi.waitFor(() => {
      expect(host.querySelector('[data-test="steps-bundle-apikey-error"]')).not.toBeNull()
    })
    expect(host.querySelector('[data-test="steps-bundle-copy-0"]')).toBeNull()

    mocks.findUsablePlainApiKey.mockResolvedValue('capgo_real_key')
    ;(host.querySelector('[data-test="steps-bundle-apikey-retry"]') as HTMLButtonElement).click()
    await vi.waitFor(() => {
      expect(host.querySelector('[data-test="steps-bundle-copy-0"]')?.textContent).toContain('capgo_real_key')
    })
  })

  it('allows re-copying step 0 after advancing and emits done when polling sees a new bundle', async () => {
    vi.useFakeTimers()
    mocks.findUsablePlainApiKey.mockResolvedValue('capgo_real_key')
    const onDone = vi.fn()
    const host = mount(StepsBundle, { onboarding: true, appId: 'com.example.bundle', onDone })

    await vi.waitFor(() => {
      expect(host.querySelector('[data-test="steps-bundle-copy-0"]')).not.toBeNull()
    })

    const copyBtn = host.querySelector('[data-test="steps-bundle-copy-0"]') as HTMLButtonElement
    copyBtn.click()
    await Promise.resolve()
    await nextTick()
    expect(mocks.writeText).toHaveBeenCalledTimes(1)

    // Re-copying step 0 while on step 1 still works instead of dead-clicking.
    expect(copyBtn.disabled).toBe(false)
    copyBtn.click()
    await Promise.resolve()
    await nextTick()
    expect(mocks.writeText).toHaveBeenCalledTimes(2)

    // Simulate a new bundle arriving while polling on step 1.
    mocks.versionsCount = 1
    await vi.advanceTimersByTimeAsync(2100)
    expect(onDone).toHaveBeenCalledOnce()
  })

  it('requires a verified baseline before emitting done after an initial count failure', async () => {
    vi.useFakeTimers()
    mocks.findUsablePlainApiKey.mockResolvedValue('capgo_real_key')
    mocks.versionsCountError = true
    mocks.versionsCount = 5
    const onDone = vi.fn()
    const host = mount(StepsBundle, { onboarding: true, appId: 'com.example.bundle', onDone })

    await vi.waitFor(() => {
      expect(host.querySelector('[data-test="steps-bundle-copy-0"]')).not.toBeNull()
    })

    ;(host.querySelector('[data-test="steps-bundle-copy-0"]') as HTMLButtonElement).click()
    await Promise.resolve()
    await nextTick()

    // First successful poll after an initial failure establishes baseline=5 without emitting done.
    mocks.versionsCountError = false
    await vi.advanceTimersByTimeAsync(2100)
    expect(onDone).not.toHaveBeenCalled()

    // Only a genuine upload above the verified baseline emits done.
    mocks.versionsCount = 6
    await vi.advanceTimersByTimeAsync(2100)
    expect(onDone).toHaveBeenCalledOnce()
  })
})

describe('StepsBuild error recovery and re-copying', () => {
  it('shows API key error with Retry and allows re-copying completed steps without skipping ahead', async () => {
    mocks.findUsablePlainApiKey.mockRejectedValueOnce(new Error('offline'))
    const host = mount(StepsBuild, { onboarding: true, appId: 'com.example.build' })

    await vi.waitFor(() => {
      expect(host.querySelector('[data-test="steps-build-apikey-error"]')).not.toBeNull()
    })

    mocks.findUsablePlainApiKey.mockResolvedValue('capgo_build_key')
    ;(host.querySelector('[data-test="steps-build-apikey-retry"]') as HTMLButtonElement).click()
    await vi.waitFor(() => {
      expect(host.querySelector('[data-test="steps-build-copy-0"]')?.textContent).toContain('capgo_build_key')
    })

    const step0 = host.querySelector('[data-test="steps-build-copy-0"]') as HTMLButtonElement
    const step1 = host.querySelector('[data-test="steps-build-copy-1"]') as HTMLButtonElement
    expect(step1.disabled).toBe(true)

    step0.click()
    await vi.waitFor(() => expect(step1.disabled).toBe(false))

    // Step 0 remains clickable for re-copying while step 1 stays active.
    expect(step0.disabled).toBe(false)
    step0.click()
    await Promise.resolve()
    expect(mocks.writeText).toHaveBeenCalledTimes(2)
    expect(step1.disabled).toBe(false)
  })
})

describe('CiCdSetupGuide product-rule improvements', () => {
  it('places provider selection before strategy, marks locked encryption label not-allowed, trims preprodChannel whitespace, and catches refresh errors', async () => {
    mocks.builderRefreshShouldReject = true
    const host = mount(CiCdSetupGuide, {
      appId: 'com.example.cicd',
      ownerOrgId: 'org-1',
      initialProduct: 'ota',
    })

    await vi.waitFor(() => {
      const checkbox = host.querySelector('[data-test="cicd-encrypted"]') as HTMLInputElement | null
      expect(checkbox?.disabled).toBe(true)
    })

    // Provider picker appears before strategy so visitors see recognizable CI logos above the fold.
    const headings = Array.from(host.querySelectorAll('h2')).map(node => node.id)
    expect(headings.indexOf('cicd-question-provider')).toBeLessThan(headings.indexOf('cicd-question-strategy'))

    // Locked encryption label must not pretend to be clickable.
    const encLabel = host.querySelector('[data-test="cicd-encryption"] label')!
    expect(encLabel.className).toContain('cursor-not-allowed')
    expect(encLabel.className).not.toContain('cursor-pointer')

    // Select provider and main_preprod strategy, then enter whitespace around tester channel.
    ;(host.querySelector('[data-test="cicd-provider-github"]') as HTMLButtonElement).click()
    ;(host.querySelector('[data-test="cicd-strategy-main_preprod"]') as HTMLButtonElement).click()
    await nextTick()

    const preprodInput = host.querySelector('[data-test="cicd-preprod-channel"]') as HTMLInputElement
    preprodInput.value = '  ci-testers  '
    preprodInput.dispatchEvent(new Event('input'))
    await nextTick()

    expect(preprodInput.getAttribute('aria-invalid')).toBe('false')
    const aiCopy = host.querySelector('[data-test="cicd-copy-ai"]') as HTMLButtonElement
    expect(aiCopy.disabled).toBe(false)

    // Switch to manual setup, copy the pipeline, and verify switching strategy clears stale feedback immediately.
    ;(host.querySelector('[data-test="cicd-setup-manual"]') as HTMLButtonElement).click()
    await nextTick()
    const copyPipeline = host.querySelector('[data-test="cicd-copy-pipeline"]') as HTMLButtonElement
    copyPipeline.click()
    await Promise.resolve()
    await nextTick()
    expect(copyPipeline.textContent).toContain('cicd-guide-copied')

    ;(host.querySelector('[data-test="cicd-strategy-pull_request"]') as HTMLButtonElement).click()
    await nextTick()
    expect(copyPipeline.textContent).not.toContain('cicd-guide-copied')
  })

  it('uses an error title on the disabled encryption checkbox when the policy request fails', async () => {
    mocks.encryptionPolicyError = true
    const host = mount(CiCdSetupGuide, {
      appId: 'com.example.cicd',
      ownerOrgId: 'org-1',
      initialProduct: 'ota',
    })

    await vi.waitFor(() => {
      const label = host.querySelector('[data-test="cicd-encryption"] label')
      expect(label?.getAttribute('title')).toBe('cicd-guide-encryption-error')
    })
  })
})
