// @vitest-environment happy-dom

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createApp, nextTick, reactive } from 'vue'
import AppOnboardingFlow from '../src/components/dashboard/AppOnboardingFlow.vue'
import { maskBuilderCommand } from '../src/services/builderOnboardingChecklist'
import { clearOnboardingAppDraft } from '../src/utils/onboardingAppDraft'
import { buildInitCliCommand } from '../src/utils/onboardingSetupMode'

const runtimeMocks = vi.hoisted(() => {
  const app = {
    app_id: 'com.test.runtime-onboarding',
    name: 'Runtime onboarding app',
    owner_org: 'org-runtime-onboarding',
    existing_app: false,
    icon_url: null,
    ios_store_url: null,
    android_store_url: null,
    onboarding: {
      setup: {
        todo_list_version: 4,
        builder_todo_list_version: '1',
        paths: ['builder'],
        selected_path: 'builder',
        selected_builder_platform: 'ios',
      },
    },
  }

  return {
    app,
    createApp: vi.fn(async () => ({
      ok: true as const,
      app,
      usedAppId: app.app_id,
      originalAppId: app.app_id,
      wasRetried: false,
    })),
    createDefaultApiKey: vi.fn(),
    dialog: {
      lastButtonRole: null as string | null,
      onDialogDismiss: vi.fn(async () => undefined),
      openDialog: vi.fn(),
    },
    findUsablePlainApiKey: vi.fn(async (): Promise<string | null> => 'runtime-api-key'),
    invokeCapgoApi: vi.fn(async () => ({ data: { id: 'org-preorg-created' }, error: null })),
    main: {
      auth: { id: 'user-runtime-onboarding', email: 'dev@example.com' },
      awaitInitialLoad: vi.fn(async () => undefined),
      isAdmin: false,
      plans: [],
      user: {
        id: 'user-runtime-onboarding',
        onboarding: {},
      } as { id: string, first_name?: string, last_name?: string, onboarding: Record<string, unknown> } | null,
    },
    organizationStore: {
      fetchOrganizations: vi.fn(async () => undefined),
      getOrgByAppId: vi.fn(() => ({ gid: 'org-runtime-onboarding', name: 'Runtime organization' })),
      setCurrentOrganization: vi.fn(),
      awaitInitialLoad: vi.fn(async () => undefined),
      currentOrganization: { gid: 'org-runtime-onboarding', name: 'Runtime organization' },
      organizations: [] as Array<{ gid: string, name: string }>,
      updateAppOnboarding: vi.fn(),
      upsertOrganizationApp: vi.fn(),
    },
    sendOnboardingEvent: vi.fn(),
    query: {} as Record<string, string>,
    router: {
      push: vi.fn(),
      replace: vi.fn(async () => undefined),
    },
  }
})

vi.mock('vue-i18n', async (importOriginal) => {
  const actual = await importOriginal<typeof import('vue-i18n')>()
  return {
    ...actual,
    useI18n: () => ({ t: (key: string) => key }),
  }
})
vi.mock('vue-router', () => ({
  useRoute: () => ({ query: runtimeMocks.query }),
  useRouter: () => runtimeMocks.router,
}))
vi.mock('vue-sonner', () => ({ toast: { error: vi.fn(), info: vi.fn(), success: vi.fn() } }))
vi.mock('~/services/apikeys', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/services/apikeys')>()
  return {
    ...actual,
    createDefaultApiKey: runtimeMocks.createDefaultApiKey,
    findUsablePlainApiKey: runtimeMocks.findUsablePlainApiKey,
  }
})
vi.mock('~/services/capgoApi', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/services/capgoApi')>()
  return {
    ...actual,
    invokeCapgoApi: runtimeMocks.invokeCapgoApi,
  }
})
vi.mock('~/services/onboardingTracking', () => ({ sendOnboardingEvent: runtimeMocks.sendOnboardingEvent }))
const setupMethodMocks = vi.hoisted(() => ({ manualFirst: { value: false } }))
vi.mock('~/composables/useSetupMethodPreference', () => ({
  useSetupMethodPreference: () => ({
    manualFirst: setupMethodMocks.manualFirst,
    rememberSetupMethod: vi.fn(),
  }),
}))
function chinaConsoleWebHost() {
  return typeof window !== 'undefined' && window.location.hostname.endsWith('.capgo.com.cn')
}

vi.mock('~/services/console', () => ({
  getLocalConfig: () => ({
    apiHost: chinaConsoleWebHost() ? 'https://api.capgo.com.cn' : 'https://api.capgo.app',
    host: typeof window !== 'undefined' ? window.location.origin : 'https://console.capgo.app',
    hostWeb: '',
    stripeEnabled: true,
  }),
  getConsoleApiHost: () => (chinaConsoleWebHost() ? 'https://api.capgo.com.cn' : 'https://api.capgo.app'),
  PROD_API_URL: 'https://api.capgo.app',
  isLocal: () => false,
  useConsole: () => {
    const query = {
      eq: () => query,
      limit: () => Promise.resolve({ data: [], error: null }),
      maybeSingle: async () => ({ data: runtimeMocks.app, error: null }),
      order: () => query,
      select: () => query,
      single: async () => ({ data: runtimeMocks.app, error: null }),
    }
    return {
      auth: { getClaims: async () => ({ data: { claims: { sub: runtimeMocks.main.auth.id } } }) },
      from: () => query,
      rpc: async () => ({ data: null, error: null }),
    }
  },
}))
vi.mock('~/stores/dashboardApps', () => ({ useDashboardAppsStore: () => ({ upsertApp: vi.fn() }) }))
vi.mock('~/stores/dialogv2', () => ({
  useDialogV2Store: () => runtimeMocks.dialog,
}))
vi.mock('~/stores/main', () => ({ useMainStore: () => runtimeMocks.main }))
vi.mock('~/stores/organization', () => {
  const store = reactive(runtimeMocks.organizationStore)
  runtimeMocks.organizationStore = store
  return { useOrganizationStore: () => store }
})
vi.mock('~/utils/onboardingAppCreateHelpers', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/utils/onboardingAppCreateHelpers')>()
  return { ...actual, createOnboardingAppWithFallbackIds: runtimeMocks.createApp }
})
vi.mock('~/utils/onboardingProgressPersistence', () => ({
  createOnboardingProgressPersistence: () => ({
    abort: vi.fn(),
    isAborted: () => false,
    isBlocked: () => false,
    persist: async () => 'persisted',
  }),
  shouldInitializeOnboardingProgressTracking: () => true,
}))

interface MountedFlow {
  app: ReturnType<typeof createApp>
  container: HTMLDivElement
}

const mountedFlows: MountedFlow[] = []

async function mountFlow(
  query: Record<string, string> = {},
  props: {
    onboarding?: boolean
    preOrg?: boolean
    setupAppId?: string
    showChecklist?: boolean
    initialChecklistPath?: 'ota' | 'builder'
  } = {},
) {
  runtimeMocks.query = query
  const container = document.createElement('div')
  document.body.appendChild(container)
  const app = createApp(AppOnboardingFlow, { onboarding: false, ...props })
  app.config.warnHandler = () => undefined
  app.mount(container)
  const mounted = { app, container }
  mountedFlows.push(mounted)
  return mounted
}

function element<T extends Element>(container: Element, selector: string) {
  const value = container.querySelector<T>(selector)
  if (!value)
    throw new Error(`Missing onboarding element: ${selector}`)
  return value
}

async function click(container: Element, selector: string) {
  element<HTMLButtonElement>(container, selector).click()
  await nextTick()
}

async function reachIconStep(container: Element) {
  await vi.waitFor(() => expect(container.querySelector('[data-test="app-onboarding-name"]')).not.toBeNull())

  const nameInput = element<HTMLInputElement>(container, '[data-test="app-onboarding-name"]')
  nameInput.value = 'Runtime onboarding app'
  nameInput.dispatchEvent(new Event('input', { bubbles: true }))
  await nextTick()

  await click(container, '[data-test="app-onboarding-continue"]')
  await vi.waitFor(() => expect(container.textContent).toContain('app-onboarding-icon-step-title'))
}

beforeEach(() => {
  runtimeMocks.query = {}
  runtimeMocks.dialog.lastButtonRole = null
  runtimeMocks.dialog.openDialog.mockClear()
  runtimeMocks.createApp.mockClear()
  runtimeMocks.invokeCapgoApi.mockClear()
  runtimeMocks.sendOnboardingEvent.mockClear()
  runtimeMocks.router.push.mockClear()
  runtimeMocks.router.replace.mockClear()
  runtimeMocks.createDefaultApiKey.mockReset()
  runtimeMocks.createDefaultApiKey.mockResolvedValue({ data: { key: 'runtime-created-api-key' }, error: null })
  runtimeMocks.findUsablePlainApiKey.mockReset()
  runtimeMocks.findUsablePlainApiKey.mockResolvedValue('runtime-api-key')
  runtimeMocks.main.awaitInitialLoad.mockClear()
  runtimeMocks.main.user = { id: runtimeMocks.main.auth.id, onboarding: {} }
  runtimeMocks.organizationStore.currentOrganization = { gid: 'org-runtime-onboarding', name: 'Runtime organization' }
  runtimeMocks.organizationStore.fetchOrganizations.mockClear()
  runtimeMocks.organizationStore.setCurrentOrganization.mockReset()
  runtimeMocks.organizationStore.awaitInitialLoad.mockClear()
  runtimeMocks.organizationStore.updateAppOnboarding.mockClear()
  Object.defineProperty(window, 'matchMedia', {
    configurable: true,
    value: vi.fn(() => ({
      addEventListener: vi.fn(),
      addListener: vi.fn(),
      matches: false,
      removeEventListener: vi.fn(),
      removeListener: vi.fn(),
    })),
  })
})

afterEach(() => {
  for (const mounted of mountedFlows.splice(0)) {
    mounted.app.unmount()
    mounted.container.remove()
  }
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
})

describe('app onboarding API key runtime loading', () => {
  it('reuses a key when a fresh existing-org wizard is opened', async () => {
    const { container } = await mountFlow()

    await vi.waitFor(() => expect(container.querySelector('[data-test="app-onboarding-name"]')).not.toBeNull())
    await vi.waitFor(() => expect(runtimeMocks.findUsablePlainApiKey).toHaveBeenCalledTimes(1))

    expect(runtimeMocks.findUsablePlainApiKey).toHaveBeenCalledWith(
      expect.anything(),
      runtimeMocks.main.auth.id,
      runtimeMocks.organizationStore.currentOrganization.gid,
      undefined,
    )
    expect(runtimeMocks.createDefaultApiKey).not.toHaveBeenCalled()
  })

  it('uses the authenticated user ID while the public profile is still loading', async () => {
    runtimeMocks.main.user = null

    await mountFlow()

    await vi.waitFor(() => expect(runtimeMocks.findUsablePlainApiKey).toHaveBeenCalledTimes(1))
    expect(runtimeMocks.findUsablePlainApiKey).toHaveBeenCalledWith(
      expect.anything(),
      runtimeMocks.main.auth.id,
      runtimeMocks.organizationStore.currentOrganization.gid,
      undefined,
    )
  })

  it('retries a settled failed load when setup continues on Getting started', async () => {
    const loadError = new Error('transient API-key failure')
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    runtimeMocks.findUsablePlainApiKey
      .mockRejectedValueOnce(loadError)
      .mockResolvedValueOnce('runtime-retried-api-key')

    try {
      const { container } = await mountFlow()
      await vi.waitFor(() => expect(consoleError).toHaveBeenCalledWith('Cannot ensure API key', loadError))
      await reachIconStep(container)
      await click(container, '[data-test="app-onboarding-continue"]')
      await vi.waitFor(() => expect(runtimeMocks.createApp).toHaveBeenCalledTimes(1))
      await vi.waitFor(() => expect(runtimeMocks.router.replace).toHaveBeenCalledWith({
        path: `/app/${runtimeMocks.app.app_id}/getting-started`,
        state: {
          capgoOnboardingSetupHandoff: expect.objectContaining({
            appId: runtimeMocks.app.app_id,
            flow: 'existing_org',
            previousStep: 'app_icon',
          }),
        },
      }))
      expect(runtimeMocks.findUsablePlainApiKey).toHaveBeenCalledTimes(1)

      // Getting started mounts the setup flow for the created app.
      await mountFlow({}, { setupAppId: runtimeMocks.app.app_id })

      await vi.waitFor(() => expect(runtimeMocks.findUsablePlainApiKey).toHaveBeenCalledTimes(2))
      expect(runtimeMocks.findUsablePlainApiKey).toHaveBeenLastCalledWith(
        expect.anything(),
        runtimeMocks.main.auth.id,
        runtimeMocks.organizationStore.currentOrganization.gid,
        runtimeMocks.app.app_id,
      )
    }
    finally {
      consoleError.mockRestore()
    }
  })

  it('shows China build init on the builder checklist when hosted on console.capgo.com.cn', async () => {
    const locationDescriptor = Object.getOwnPropertyDescriptor(window, 'location')
    try {
      setupMethodMocks.manualFirst.value = true
      vi.stubEnv('VITE_API_HOST', 'https://api.capgo.app')
      vi.stubEnv('VITE_APP_URL', 'https://console.capgo.com.cn')
      Object.defineProperty(window, 'location', {
        configurable: true,
        value: {
          hostname: 'console.capgo.com.cn',
          origin: 'https://console.capgo.com.cn',
          href: 'https://console.capgo.com.cn/',
          search: '',
        },
      })
      const chinaSuffix = ' --api-host https://api.capgo.com.cn'
      const expectedBase = buildInitCliCommand('runtime-api-key', chinaSuffix)
      const { container } = await mountFlow(
        {},
        {
          onboarding: true,
          setupAppId: runtimeMocks.app.app_id,
          showChecklist: true,
          initialChecklistPath: 'builder',
        },
      )
      await vi.waitFor(() => expect(container.querySelector('[data-test="builder-checklist-command"]')).not.toBeNull())
      const command = container.querySelector('[data-test="builder-checklist-command"]')?.textContent ?? ''
      expect(command).toBe(maskBuilderCommand(expectedBase))
      expect(command).not.toContain('api.capgo.app')
    }
    finally {
      setupMethodMocks.manualFirst.value = false
      vi.unstubAllEnvs()
      if (locationDescriptor)
        Object.defineProperty(window, 'location', locationDescriptor)
    }
  })

  it('shares an in-flight key load across concurrent onboarding component instances', async () => {
    let finishLookup: ((key: string | null) => void) | undefined
    runtimeMocks.findUsablePlainApiKey.mockImplementation(() => new Promise((resolve) => {
      finishLookup = resolve
    }))

    await Promise.all([
      mountFlow(),
      mountFlow(),
    ])

    await vi.waitFor(() => expect(runtimeMocks.findUsablePlainApiKey).toHaveBeenCalled())
    expect(runtimeMocks.findUsablePlainApiKey).toHaveBeenCalledTimes(1)

    finishLookup?.(null)
    await vi.waitFor(() => expect(runtimeMocks.createDefaultApiKey).toHaveBeenCalledTimes(1))
  })

  it('shows app ID immediately on the first details step, avoids com.x.x defaults, and returns with suggestions on conflict', async () => {
    const previousOrg = runtimeMocks.organizationStore.currentOrganization
    runtimeMocks.organizationStore.currentOrganization = { gid: 'org-acme', name: 'Acme' }
    runtimeMocks.createApp.mockResolvedValueOnce({
      ok: false as const,
      reason: 'conflict' as const,
      originalAppId: 'com.acme.app',
      suggestions: ['com.acme.app.mobile', 'com.acme.app.capgo'],
    } as any)

    try {
      const { container } = await mountFlow()
      await vi.waitFor(() => expect(container.querySelector('[data-test="app-onboarding-name"]')).not.toBeNull())

      const idInput = element<HTMLInputElement>(container, '#app-onboarding-app-id')
      expect(container.querySelector('[data-test="app-onboarding-toggle-app-id-advanced"]')).toBeNull()

      const nameInput = element<HTMLInputElement>(container, '[data-test="app-onboarding-name"]')
      nameInput.value = 'Acme'
      nameInput.dispatchEvent(new Event('input', { bubbles: true }))
      await nextTick()
      expect(idInput.placeholder).toBe('com.acme.app')

      await click(container, '[data-test="app-onboarding-continue"]')
      await vi.waitFor(() => expect(container.textContent).toContain('app-onboarding-icon-step-title'))
      expect(container.querySelector('#app-onboarding-app-id')).toBeNull()

      await click(container, '[data-test="app-onboarding-continue"]')
      await vi.waitFor(() => expect(runtimeMocks.createApp).toHaveBeenCalledTimes(1))
      await vi.waitFor(() => expect(container.querySelector('output[for="app-onboarding-app-id"]')).not.toBeNull())

      expect(container.querySelector('output[for="app-onboarding-app-id"]')?.textContent).toContain('app-onboarding-appid-taken-pick-another')
      expect(container.textContent).toContain('com.acme.app.mobile')
      expect(container.textContent).toContain('com.acme.app.capgo')
    }
    finally {
      runtimeMocks.organizationStore.currentOrganization = previousOrg
      runtimeMocks.createApp.mockReset()
    }
  })

  it('restores the saved onboarding draft with conflict suggestions when redirected with appIdConflict=1', async () => {
    window.sessionStorage.setItem(`capgo:onboarding-app-draft:${runtimeMocks.main.auth.id}`, JSON.stringify({
      appName: 'Draft App',
      appId: 'com.acme.taken',
      existingApp: true,
      existingAppSetup: 'manual',
      storeUrl: '',
      importedStoreAppId: '',
      iosStoreUrl: null,
      androidStoreUrl: null,
      iconDataUrl: null,
      storeIconDataUrl: null,
      storeScreenshotUrl: null,
    }))

    try {
      const { container } = await mountFlow({ mode: 'manual', appIdConflict: '1' })
      await vi.waitFor(() => expect(container.querySelector('output[for="app-onboarding-app-id"]')).not.toBeNull())

      expect(element<HTMLInputElement>(container, '[data-test="app-onboarding-name"]').value).toBe('Draft App')
      expect(element<HTMLInputElement>(container, '#app-onboarding-app-id').value).toBe('com.acme.taken')
      expect(container.querySelector('output[for="app-onboarding-app-id"]')?.textContent).toContain('app-onboarding-appid-taken-pick-another')
      expect(container.textContent).toContain('com.acme.taken.app')
    }
    finally {
      clearOnboardingAppDraft(runtimeMocks.main.auth.id)
    }
  })

  it('keeps the confirmed generated App ID in preOrg onboarding even when the organization name changes afterward', async () => {
    const previousOrg = runtimeMocks.organizationStore.currentOrganization
    runtimeMocks.main.user = {
      id: runtimeMocks.main.auth.id,
      first_name: 'Example',
      last_name: 'User',
      onboarding: { profile_completed_at: '2026-10-20T10:00:00.000Z' },
    }
    ;(runtimeMocks.organizationStore as { currentOrganization: { gid: string, name: string } | null }).currentOrganization = null
    runtimeMocks.organizationStore.setCurrentOrganization.mockImplementation((gid: string) => {
      runtimeMocks.organizationStore.currentOrganization = { gid, name: 'Other' }
    })

    try {
      const { container } = await mountFlow({}, { onboarding: true, preOrg: true })
      await vi.waitFor(() => expect(container.querySelector('[data-test="onboarding-intent-ota"]')).not.toBeNull())

      await click(container, '[data-test="onboarding-intent-ota"]')
      await click(container, '[data-test="app-onboarding-continue-intent"]')

      await vi.waitFor(() => expect(container.querySelector('[data-test="app-onboarding-name"]')).not.toBeNull())
      const nameInput = element<HTMLInputElement>(container, '[data-test="app-onboarding-name"]')
      nameInput.value = 'Acme'
      nameInput.dispatchEvent(new Event('input', { bubbles: true }))
      await nextTick()
      expect(element<HTMLInputElement>(container, '#app-onboarding-app-id').placeholder).toBe('com.acme.app')

      await click(container, '[data-test="app-onboarding-continue"]')
      await vi.waitFor(() => expect(container.textContent).toContain('app-onboarding-icon-step-title'))
      await click(container, '[data-test="app-onboarding-continue"]')

      await vi.waitFor(() => expect(container.querySelector('[data-test="onboarding-org-name"]')).not.toBeNull())
      const orgInput = element<HTMLInputElement>(container, '[data-test="onboarding-org-name"]')
      orgInput.value = 'Other'
      orgInput.dispatchEvent(new Event('input', { bubbles: true }))
      await nextTick()

      element<HTMLInputElement>(container, '[data-test="onboarding-estimated-users-option"] input')
        .dispatchEvent(new Event('change', { bubbles: true }))
      await nextTick()

      await click(container, '[data-test="onboarding-create-org"]')
      await vi.waitFor(() => expect(runtimeMocks.createApp).toHaveBeenCalledTimes(1))

      expect(runtimeMocks.createApp).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({
          baseAppId: 'com.acme.app',
          fallbackBaseId: 'com.acme.app',
        }),
        expect.anything(),
      )
      expect(runtimeMocks.sendOnboardingEvent).toHaveBeenCalledWith(
        'onboarding_app_creation_succeeded',
        expect.objectContaining({
          app_id_source: 'generated',
        }),
      )
    }
    finally {
      runtimeMocks.organizationStore.currentOrganization = previousOrg
    }
  })

  it('keeps the confirmed generated App ID when navigating back through name after editing organization name or resuming onboarding', async () => {
    const previousOrg = runtimeMocks.organizationStore.currentOrganization
    runtimeMocks.main.user = {
      id: runtimeMocks.main.auth.id,
      first_name: 'Example',
      last_name: 'User',
      onboarding: { profile_completed_at: '2026-10-20T10:00:00.000Z' },
    }
    ;(runtimeMocks.organizationStore as { currentOrganization: { gid: string, name: string } | null }).currentOrganization = null
    runtimeMocks.organizationStore.setCurrentOrganization.mockImplementation((gid: string) => {
      runtimeMocks.organizationStore.currentOrganization = { gid, name: 'Other' }
    })

    try {
      // Path 1: Change organization name, navigate back through the name step, and continue without editing App ID.
      const { container } = await mountFlow({}, { onboarding: true, preOrg: true })
      await vi.waitFor(() => expect(container.querySelector('[data-test="onboarding-intent-ota"]')).not.toBeNull())
      await click(container, '[data-test="onboarding-intent-ota"]')
      await click(container, '[data-test="app-onboarding-continue-intent"]')

      await vi.waitFor(() => expect(container.querySelector('[data-test="app-onboarding-name"]')).not.toBeNull())
      const nameInput = element<HTMLInputElement>(container, '[data-test="app-onboarding-name"]')
      nameInput.value = 'Acme'
      nameInput.dispatchEvent(new Event('input', { bubbles: true }))
      await nextTick()
      await click(container, '[data-test="app-onboarding-continue"]')
      await vi.waitFor(() => expect(container.textContent).toContain('app-onboarding-icon-step-title'))
      await click(container, '[data-test="app-onboarding-continue"]')

      await vi.waitFor(() => expect(container.querySelector('[data-test="onboarding-org-name"]')).not.toBeNull())
      const orgInput = element<HTMLInputElement>(container, '[data-test="onboarding-org-name"]')
      orgInput.value = 'Other'
      orgInput.dispatchEvent(new Event('input', { bubbles: true }))
      await nextTick()

      // Return from organization -> icon -> name -> icon -> organization.
      const orgBackButton = Array.from(container.querySelectorAll('button')).find(btn => btn.textContent?.includes('button-back'))
      orgBackButton!.click()
      await nextTick()
      await vi.waitFor(() => expect(container.textContent).toContain('app-onboarding-icon-step-title'))
      const iconBackButton = Array.from(container.querySelectorAll('button')).find(btn => btn.textContent?.includes('button-back'))
      iconBackButton!.click()
      await nextTick()
      await vi.waitFor(() => expect(container.querySelector('#app-onboarding-app-id')).not.toBeNull())
      expect(element<HTMLInputElement>(container, '#app-onboarding-app-id').placeholder).toBe('com.acme.app')

      await click(container, '[data-test="app-onboarding-continue"]')
      await vi.waitFor(() => expect(container.textContent).toContain('app-onboarding-icon-step-title'))
      await click(container, '[data-test="app-onboarding-continue"]')
      await vi.waitFor(() => expect(container.querySelector('[data-test="onboarding-org-name"]')).not.toBeNull())

      element<HTMLInputElement>(container, '[data-test="onboarding-estimated-users-option"] input')
        .dispatchEvent(new Event('change', { bubbles: true }))
      await nextTick()
      await click(container, '[data-test="onboarding-create-org"]')
      await vi.waitFor(() => expect(runtimeMocks.createApp).toHaveBeenCalledTimes(1))
      expect(runtimeMocks.createApp).toHaveBeenLastCalledWith(
        expect.anything(),
        expect.objectContaining({ baseAppId: 'com.acme.app', fallbackBaseId: 'com.acme.app' }),
        expect.anything(),
      )

      // Path 2: Resume saved preOrg onboarding on the organization step after org_name was persisted.
      runtimeMocks.createApp.mockClear()
      runtimeMocks.sendOnboardingEvent.mockClear()
      ;(runtimeMocks.organizationStore as { currentOrganization: { gid: string, name: string } | null }).currentOrganization = null
      runtimeMocks.dialog.lastButtonRole = 'onboarding-resume-continue'
      runtimeMocks.main.user = {
        id: runtimeMocks.main.auth.id,
        first_name: 'Example',
        last_name: 'User',
        onboarding: {
          profile_completed_at: '2026-10-20T10:00:00.000Z',
          status: 'in_progress',
          flow: 'pre_org',
          step: 'organization',
          intent: 'ota',
          details_step: 'icon',
          existing_app: true,
          app_name: 'Acme',
          generated_app_id: 'com.acme.app',
          org_name: 'Other',
        },
      }
      const resumed = await mountFlow({}, { onboarding: true, preOrg: true })
      await vi.waitFor(() => expect(resumed.container.querySelector('[data-test="onboarding-company-name-summary"]')).not.toBeNull())
      resumed.container.querySelector<HTMLInputElement>('[data-test="onboarding-estimated-users-option"] input')!
        .dispatchEvent(new Event('change', { bubbles: true }))
      await nextTick()
      await click(resumed.container, '[data-test="onboarding-create-org"]')
      await vi.waitFor(() => expect(runtimeMocks.createApp).toHaveBeenCalledTimes(1))
      expect(runtimeMocks.createApp).toHaveBeenLastCalledWith(
        expect.anything(),
        expect.objectContaining({ baseAppId: 'com.acme.app', fallbackBaseId: 'com.acme.app' }),
        expect.anything(),
      )
      expect(runtimeMocks.sendOnboardingEvent).toHaveBeenCalledWith(
        'onboarding_app_creation_succeeded',
        expect.objectContaining({ app_id_source: 'generated' }),
      )
    }
    finally {
      runtimeMocks.organizationStore.currentOrganization = previousOrg
    }
  })
})
