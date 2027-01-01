// @vitest-environment happy-dom

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createApp, defineComponent, h, nextTick, reactive } from 'vue'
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
    permission: vi.fn(async (_permission: string, _scope: unknown): Promise<string> => 'allowed'),
    conflictLookup: vi.fn(),
    checkAgentKeyAvailability: vi.fn(async (): Promise<'available' | 'denied' | 'error'> => 'available'),
    createApp: vi.fn(async () => ({
      ok: true as const,
      app,
      usedAppId: app.app_id,
      originalAppId: app.app_id,
      wasRetried: false,
    })),
    createDefaultApiKey: vi.fn(),
    toast: {
      error: vi.fn(),
      info: vi.fn(),
      success: vi.fn(),
    },
    appsQuery: vi.fn(async (_state: { ascending: boolean, hasGtFilter: boolean, gtValue?: unknown }): Promise<{
      data: Array<{
        app_id?: string
        name?: string | null
        icon_url?: string | null
        need_onboarding?: boolean | null
        onboarding?: Record<string, unknown> | null
        owner_org?: string | null
        created_at?: string
      }>
      error: null
    }> => ({ data: [], error: null })),
    upsertDashboardApp: vi.fn(),
    dialog: {
      lastButtonRole: null as string | null,
      onDialogDismiss: vi.fn(async () => undefined),
      openDialog: vi.fn(),
    },
    findUsablePlainApiKey: vi.fn(async (): Promise<string | null> => 'runtime-api-key'),
    invokeCapgoApi: vi.fn(async () => ({ data: { id: 'org-preorg-created' }, error: null })),
    replaceUserOnboardingWithRetry: vi.fn(async (_id: string, current: unknown, build: (c: unknown) => unknown) => ({
      status: 'persisted',
      onboarding: typeof build === 'function' ? build(current) : current,
    })),
    persistence: {
      abort: vi.fn(),
      persist: vi.fn(async (..._args: unknown[]) => 'persisted' as const),
      resume: vi.fn(),
      suspend: vi.fn(),
    },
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
    useI18n: () => ({
      t: (key: string, params?: Record<string, unknown>) => key === 'app-onboarding-use-id' ? `Use ${params?.appId}` : (params && 'app' in params ? `${key}:${String(params.app)}` : key),
    }),
  }
})
vi.mock('vue-router', () => ({
  useRoute: () => ({ query: runtimeMocks.query }),
  useRouter: () => runtimeMocks.router,
}))
vi.mock('vue-sonner', () => ({ toast: runtimeMocks.toast }))
vi.mock('~/services/apikeys', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/services/apikeys')>()
  return {
    ...actual,
    createDefaultApiKey: runtimeMocks.createDefaultApiKey,
    findUsablePlainApiKey: runtimeMocks.findUsablePlainApiKey,
  }
})
vi.mock('~/services/aiAgentKey', () => ({
  checkAgentKeyAvailability: runtimeMocks.checkAgentKeyAvailability,
}))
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

vi.mock('~/services/permissions', () => ({
  checkPermissionsWithStatus: runtimeMocks.permission,
}))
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
    const state = {
      table: '',
      ascending: true,
      hasGtFilter: false,
      gtValue: null as unknown,
    }
    const query = {
      abortSignal: () => query,
      eq: () => query,
      gt: (_col: string, value: unknown) => {
        state.hasGtFilter = true
        state.gtValue = value
        return query
      },
      limit: () => {
        if (state.table === 'apps')
          return runtimeMocks.appsQuery(state)
        return Promise.resolve({ data: [], error: null })
      },
      maybeSingle: async () => runtimeMocks.conflictLookup() ?? { data: runtimeMocks.app, error: null },
      order: (_col: string, opts?: { ascending?: boolean }) => {
        state.ascending = opts?.ascending ?? true
        return query
      },
      select: () => query,
      single: async () => ({ data: runtimeMocks.app, error: null }),
    }
    return {
      auth: { getClaims: async () => ({ data: { claims: { sub: runtimeMocks.main.auth.id } } }) },
      from: (table: string) => {
        state.table = table
        state.ascending = true
        state.hasGtFilter = false
        state.gtValue = null
        return query
      },
      rpc: async () => ({ data: null, error: null }),
    }
  },
}))
vi.mock('~/stores/dashboardApps', () => ({ useDashboardAppsStore: () => ({ upsertApp: runtimeMocks.upsertDashboardApp }) }))
vi.mock('~/stores/dialogv2', () => ({
  useDialogV2Store: () => runtimeMocks.dialog,
}))
vi.mock('~/stores/main', () => ({ useMainStore: () => runtimeMocks.main }))
vi.mock('~/stores/organization', () => {
  const store = reactive(runtimeMocks.organizationStore)
  runtimeMocks.organizationStore = store
  return { useOrganizationStore: () => store, isPendingOrganizationInvite: () => false }
})
vi.mock('~/utils/onboardingAppCreateHelpers', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/utils/onboardingAppCreateHelpers')>()
  return { ...actual, createOnboardingAppWithFallbackIds: runtimeMocks.createApp }
})
vi.mock('~/services/userOnboardingWriteQueue', () => ({
  replaceUserOnboardingWithRetry: runtimeMocks.replaceUserOnboardingWithRetry,
  serializeUserOnboardingWrite: (_id: string, write: () => unknown) => write(),
}))
vi.mock('~/utils/onboardingProgressPersistence', () => ({
  createOnboardingProgressPersistence: () => {
    let aborted = false
    let suspended = false
    return {
      abort: () => {
        aborted = true
        suspended = false
        runtimeMocks.persistence.abort()
      },
      isAborted: () => aborted,
      isBlocked: () => false,
      isSuspended: () => !aborted && suspended,
      persist: (...args: unknown[]) => {
        if (aborted || suspended)
          return Promise.resolve('skipped')
        return runtimeMocks.persistence.persist(...args)
      },
      resume: () => {
        suspended = false
        runtimeMocks.persistence.resume()
      },
      suspend: () => {
        if (!aborted)
          suspended = true
        runtimeMocks.persistence.suspend()
      },
    }
  },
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
    orgApiKeyAccess?: 'available' | 'denied' | 'error'
  } = {},
) {
  runtimeMocks.query = query
  const container = document.createElement('div')
  document.body.appendChild(container)
  const app = createApp(AppOnboardingFlow, { onboarding: false, ...props })
  app.component('I18nT', defineComponent({
    name: 'I18nT',
    props: {
      keypath: { type: String, default: '' },
      tag: { type: String, default: 'span' },
    },
    setup(slotProps, { slots }) {
      return () => h(slotProps.tag, [slotProps.keypath, ' ', slots.appId?.()])
    },
  }))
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
  runtimeMocks.conflictLookup.mockReset()
  runtimeMocks.permission.mockReset()
  runtimeMocks.organizationStore.organizations = []
  runtimeMocks.toast.error.mockClear()
  runtimeMocks.toast.info.mockClear()
  runtimeMocks.toast.success.mockClear()
  runtimeMocks.appsQuery.mockReset()
  runtimeMocks.appsQuery.mockResolvedValue({ data: [], error: null })
  runtimeMocks.checkAgentKeyAvailability.mockReset()
  runtimeMocks.checkAgentKeyAvailability.mockResolvedValue('available')
  runtimeMocks.query = {}
  runtimeMocks.dialog.lastButtonRole = null
  runtimeMocks.dialog.openDialog.mockClear()
  runtimeMocks.dialog.onDialogDismiss.mockReset()
  runtimeMocks.dialog.onDialogDismiss.mockResolvedValue(undefined)
  runtimeMocks.persistence.abort.mockClear()
  runtimeMocks.persistence.suspend.mockClear()
  runtimeMocks.persistence.resume.mockClear()
  runtimeMocks.persistence.persist.mockReset()
  runtimeMocks.persistence.persist.mockResolvedValue('persisted')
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
  runtimeMocks.organizationStore.upsertOrganizationApp.mockClear()
  runtimeMocks.upsertDashboardApp.mockClear()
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
  vi.useRealTimers()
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
      await vi.waitFor(() => expect(container.textContent).toContain('app-id-conflict-access'))
      expect(container.querySelector('[data-test="open-existing-app"]')).toBeNull()
    }
    finally {
      clearOnboardingAppDraft(runtimeMocks.main.auth.id)
    }
  })

  async function submitTakenId() {
    runtimeMocks.createApp.mockResolvedValueOnce({
      ok: false,
      reason: 'conflict',
      originalAppId: runtimeMocks.app.app_id,
      suggestions: ['com.example.alternate'],
    } as any)
    const { container } = await mountFlow()
    await vi.waitFor(() => expect(container.querySelector('#app-onboarding-app-id')).not.toBeNull())
    const input = element<HTMLInputElement>(container, '#app-onboarding-app-id')
    input.value = runtimeMocks.app.app_id
    input.dispatchEvent(new Event('input', { bubbles: true }))
    await reachIconStep(container)
    await click(container, '[data-test="app-onboarding-continue"]')
    await vi.waitFor(() => expect(container.textContent).toContain('com.example.alternate'))
    return container
  }

  it('opens an accessible app in the same organization without suggesting a transfer', async () => {
    runtimeMocks.organizationStore.organizations = [runtimeMocks.organizationStore.currentOrganization]
    const container = await submitTakenId()
    await vi.waitFor(() => expect(container.textContent).toContain('app-id-conflict-owner'))
    expect(runtimeMocks.permission).toHaveBeenCalledTimes(1)
    expect(runtimeMocks.permission).toHaveBeenCalledWith('app.read', { appId: runtimeMocks.app.app_id })
    expect(container.textContent).not.toContain('app-id-conflict-transfer')
    await click(container, '[data-test="open-existing-app"]')
    expect(runtimeMocks.router.push).toHaveBeenCalledWith(`/app/${runtimeMocks.app.app_id}`)
    expect(runtimeMocks.createApp).toHaveBeenCalledTimes(1)
  })

  it('shows both transfer blockers for a readable app and clears them on edit', async () => {
    runtimeMocks.organizationStore.organizations = [{ gid: 'source', name: 'Source team' }]
    runtimeMocks.conflictLookup.mockResolvedValue({
      data: { ...runtimeMocks.app, owner_org: 'source', transfer_history: [{ transferred_at: new Date().toISOString() }] },
      error: null,
    })
    runtimeMocks.permission.mockResolvedValueOnce('allowed').mockResolvedValueOnce('allowed').mockResolvedValueOnce('denied')
    const container = await submitTakenId()
    await vi.waitFor(() => expect(container.textContent).toContain('app-id-conflict-permission'))
    expect(runtimeMocks.permission).toHaveBeenCalledWith('app.transfer', { orgId: runtimeMocks.organizationStore.currentOrganization.gid })
    expect(runtimeMocks.permission).toHaveBeenCalledWith('app.transfer', { appId: runtimeMocks.app.app_id })
    expect(container.textContent).toContain('app-id-conflict-cooldown')
    const input = element<HTMLInputElement>(container, '#app-onboarding-app-id')
    input.value = 'com.example.changed'
    input.dispatchEvent(new Event('input', { bubbles: true }))
    await nextTick()
    expect(container.textContent).not.toContain('app-id-conflict-owner')
    expect(container.querySelector('[data-test="open-existing-app"]')).toBeNull()
  })

  it.each(['denied', 'error'])('keeps ownership private if app.read is %s', async (result) => {
    runtimeMocks.organizationStore.organizations = [runtimeMocks.organizationStore.currentOrganization]
    runtimeMocks.permission.mockResolvedValueOnce(result)
    const container = await submitTakenId()
    await vi.waitFor(() => expect(runtimeMocks.permission).toHaveBeenCalledTimes(1))
    await vi.waitFor(() => expect(container.textContent).toContain(result === 'denied' ? 'app-id-conflict-access' : 'app-id-conflict-lookup-error'))
    expect(container.textContent).not.toContain('app-id-conflict-owner')
    expect(container.querySelector('[data-test="open-existing-app"]')).toBeNull()
  })

  it('waits for the lookup and retries a failure without resubmitting the app', async () => {
    runtimeMocks.organizationStore.organizations = [runtimeMocks.organizationStore.currentOrganization]
    let finish!: () => void
    runtimeMocks.conflictLookup.mockReturnValueOnce(new Promise((resolve) => {
      finish = () => resolve({ data: null, error: new Error('Temporary error') })
    }))
    const container = await submitTakenId()
    expect(container.textContent).not.toContain('app-id-conflict-access')
    expect(container.textContent).not.toContain('app-id-conflict-lookup-error')
    finish()
    await vi.waitFor(() => expect(container.textContent).toContain('app-id-conflict-lookup-error'))
    expect(container.textContent).not.toContain('app-id-conflict-access')
    let succeed!: () => void
    runtimeMocks.conflictLookup.mockReturnValueOnce(new Promise((resolve) => {
      succeed = () => resolve({ data: runtimeMocks.app, error: null })
    }))
    const retry = element<HTMLButtonElement>(container, '[data-test="retry-app-access"]')
    retry.focus()
    const guidance = retry.closest('fieldset[aria-labelledby="app-onboarding-app-id-feedback"]')
    expect(guidance).not.toBeNull()
    await click(container, '[data-test="retry-app-access"]')
    expect(document.activeElement).toBe(guidance)
    expect(container.textContent).toContain('app-id-conflict-checking')
    expect(container.textContent).not.toContain('app-id-conflict-access')
    succeed()
    await vi.waitFor(() => expect(container.textContent).toContain('app-id-conflict-owner'))
    expect(document.activeElement).toBe(guidance)
    expect(container.textContent).not.toContain('app-id-conflict-checking')
    expect(runtimeMocks.createApp).toHaveBeenCalledTimes(1)
    expect(container.textContent).not.toContain('app-id-conflict-lookup-error')
  })

  it('keeps ownership private when the app query returns no visible row', async () => {
    runtimeMocks.organizationStore.organizations = [runtimeMocks.organizationStore.currentOrganization]
    runtimeMocks.conflictLookup.mockResolvedValue({ data: null, error: null })
    const container = await submitTakenId()
    expect(runtimeMocks.permission).not.toHaveBeenCalled()
    await vi.waitFor(() => expect(container.textContent).toContain('app-id-conflict-access'))
    expect(container.querySelector('[data-test="open-existing-app"]')).toBeNull()
  })

  it.each(['allowed', 'error'])('handles a cross-organization transfer check returning %s', async (result) => {
    runtimeMocks.organizationStore.organizations = [{ gid: 'source', name: 'Source team' }]
    runtimeMocks.conflictLookup.mockResolvedValue({
      data: { ...runtimeMocks.app, owner_org: 'source', transfer_history: [{ transferred_at: '2020-01-01T00:00:00Z' }] },
      error: null,
    })
    runtimeMocks.permission.mockResolvedValueOnce('allowed').mockResolvedValueOnce(result)
    const container = await submitTakenId()
    await vi.waitFor(() => expect(container.textContent).toContain(result === 'allowed' ? 'app-id-conflict-transfer' : 'app-id-conflict-check-transfer'))
    expect(container.textContent).not.toContain('app-id-conflict-cooldown')
    expect(container.textContent).not.toContain('app-id-conflict-permission')
  })

  it('counts a late creation conflict without showing it in a different organization', async () => {
    runtimeMocks.createApp.mockImplementationOnce(async () => {
      runtimeMocks.organizationStore.currentOrganization = { gid: 'another', name: 'Another' }
      return {
        ok: false,
        reason: 'conflict',
        originalAppId: runtimeMocks.app.app_id,
        suggestions: ['com.example.alternate'],
      } as any
    })
    const { container } = await mountFlow()
    await reachIconStep(container)
    await click(container, '[data-test="app-onboarding-continue"]')
    await vi.waitFor(() => expect(runtimeMocks.sendOnboardingEvent).toHaveBeenCalledWith(
      'onboarding_app_creation_failed',
      expect.objectContaining({ failure_reason: 'conflict' }),
    ))
    await nextTick()
    expect(runtimeMocks.conflictLookup).not.toHaveBeenCalled()
    expect(runtimeMocks.toast.error).not.toHaveBeenCalled()
    expect(container.textContent).not.toContain('com.example.alternate')
  })

  it('ignores a late permission result after switching organizations', async () => {
    runtimeMocks.organizationStore.organizations = [runtimeMocks.organizationStore.currentOrganization]
    let resolve!: (result: string) => void
    runtimeMocks.permission.mockReturnValueOnce(new Promise<string>((done) => { resolve = done }))
    const container = await submitTakenId()
    await vi.waitFor(() => expect(runtimeMocks.permission).toHaveBeenCalledTimes(1))
    runtimeMocks.organizationStore.currentOrganization = { gid: 'another', name: 'Another' }
    resolve('allowed')
    await nextTick()
    await nextTick()
    expect(container.textContent).not.toContain('app-id-conflict-owner')
    expect(container.querySelector('[data-test="open-existing-app"]')).toBeNull()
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

  it('places the manual form above the CLI card, labels App ID optional, supports clicking the suggested ID, recovers invalid App IDs, and submits on Enter', async () => {
    const previousOrg = runtimeMocks.organizationStore.currentOrganization
    runtimeMocks.organizationStore.currentOrganization = { gid: 'org-acme', name: 'Acme' }
    try {
      const { container } = await mountFlow()
      await vi.waitFor(() => expect(container.querySelector('[data-test="app-onboarding-name"]')).not.toBeNull())
      await vi.waitFor(() => expect(container.querySelector('[data-test="app-onboarding-manual-cli"]')).not.toBeNull())

      const detailsCard = element(container, '.onboarding-details-card')
      const cliCard = element(container, '[data-test="app-onboarding-manual-cli"]')
      expect(Boolean(detailsCard.compareDocumentPosition(cliCard) & Node.DOCUMENT_POSITION_FOLLOWING)).toBe(true)

      const appIdLabel = element<HTMLLabelElement>(container, 'label[for="app-onboarding-app-id"]')
      expect(appIdLabel.textContent).toContain('optional')

      // Pressing Enter with an empty app name must not advance.
      const nameInput = element<HTMLInputElement>(container, '[data-test="app-onboarding-name"]')
      nameInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
      await nextTick()
      expect(container.querySelector('[data-test="app-onboarding-name"]')).not.toBeNull()

      nameInput.value = 'Acme'
      nameInput.dispatchEvent(new Event('input', { bubbles: true }))
      await nextTick()

      // Clicking the suggested App ID pill inside the helper fills the App ID field.
      const suggestedPill = element<HTMLButtonElement>(container, '[data-test="app-onboarding-use-suggested-appid"]')
      expect(suggestedPill.textContent?.trim()).toBe('com.acme.app')
      suggestedPill.click()
      await nextTick()
      const idInput = element<HTMLInputElement>(container, '#app-onboarding-app-id')
      expect(idInput.value).toBe('com.acme.app')

      // Invalid App ID shows validation feedback, marks aria-invalid, and offers a valid 1-click recovery pill.
      idInput.value = 'invalid app id'
      idInput.dispatchEvent(new Event('input', { bubbles: true }))
      await nextTick()
      await click(container, '[data-test="app-onboarding-continue"]')
      expect(idInput.getAttribute('aria-invalid')).toBe('true')
      expect(container.querySelector('#app-onboarding-app-id-feedback')?.textContent).toContain('app-onboarding-appid-invalid-format')
      const recoveryPill = element<HTMLButtonElement>(container, '[data-test="app-id-recovery"]')
      expect(recoveryPill.textContent?.trim()).toBe('Use com.acme.app')
      recoveryPill.click()
      await nextTick()
      expect(idInput.value).toBe('com.acme.app')
      expect(idInput.getAttribute('aria-invalid')).toBe('false')

      // Pressing Enter advances to the icon step and hides the step-1 CLI card.
      nameInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
      await vi.waitFor(() => expect(container.textContent).toContain('app-onboarding-icon-step-title'))
      expect(container.querySelector('[data-test="app-onboarding-manual-cli"]')).toBeNull()
    }
    finally {
      runtimeMocks.organizationStore.currentOrganization = previousOrg
    }
  })

  it('skips API key loading when orgApiKeyAccess is denied and stays silent on step-1 key errors', async () => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    try {
      const noPerm = await mountFlow({}, { orgApiKeyAccess: 'denied' })
      await vi.waitFor(() => expect(noPerm.container.querySelector('[data-test="app-onboarding-name"]')).not.toBeNull())
      expect(runtimeMocks.findUsablePlainApiKey).not.toHaveBeenCalled()
      expect(runtimeMocks.createDefaultApiKey).not.toHaveBeenCalled()
      expect(runtimeMocks.toast.error).not.toHaveBeenCalled()
      expect(noPerm.container.querySelector('[data-test="app-onboarding-manual-cli"]')).toBeNull()

      runtimeMocks.findUsablePlainApiKey.mockRejectedValueOnce(new Error('403 forbidden'))
      const failedSilent = await mountFlow({}, { orgApiKeyAccess: 'available' })
      await vi.waitFor(() => expect(consoleError).toHaveBeenCalledWith('Cannot ensure API key', expect.any(Error)))
      expect(runtimeMocks.toast.error).not.toHaveBeenCalled()
      expect(failedSilent.container.querySelector('[data-test="app-onboarding-manual-cli"]')).toBeNull()
    }
    finally {
      consoleError.mockRestore()
    }
  })

  it('retries failed API key eligibility check on step 1 without losing typed inputs and hides silently if denied', async () => {
    runtimeMocks.main.user = { id: runtimeMocks.main.auth.id, onboarding: { intent: 'ota' } }
    let resolveAvailability: ((value: 'available' | 'denied' | 'error') => void) | null = null
    runtimeMocks.checkAgentKeyAvailability.mockImplementation(() => new Promise((resolve) => {
      resolveAvailability = resolve
    }))

    const recovered = await mountFlow({}, { orgApiKeyAccess: 'error' })
    await vi.waitFor(() => expect(recovered.container.querySelector('[data-test="app-onboarding-manual-cli-access-error"]')).not.toBeNull())
    expect(runtimeMocks.findUsablePlainApiKey).not.toHaveBeenCalled()

    const nameInput = element<HTMLInputElement>(recovered.container, '[data-test="app-onboarding-name"]')
    nameInput.value = 'Typed App Before Retry'
    nameInput.dispatchEvent(new Event('input', { bubbles: true }))
    await nextTick()

    await click(recovered.container, '[data-test="app-onboarding-manual-cli-access-retry"]')
    await vi.waitFor(() => expect(resolveAvailability).not.toBeNull())
    const accessRetryButton = element<HTMLButtonElement>(recovered.container, '[data-test="app-onboarding-manual-cli-access-retry"]')
    expect(accessRetryButton.disabled).toBe(true)
    expect(accessRetryButton.getAttribute('aria-busy')).toBe('true')
    expect(recovered.container.querySelector('[data-test="app-onboarding-manual-cli-copy"]')).toBeNull()

    // Still transiently failing on retry: surfaces toast and keeps retry mounted.
    resolveAvailability!('error')
    await vi.waitFor(() => expect(runtimeMocks.toast.error).toHaveBeenCalledWith('app-onboarding-manual-cli-access-error'))
    expect(element<HTMLButtonElement>(recovered.container, '[data-test="app-onboarding-manual-cli-access-retry"]').disabled).toBe(false)

    // Succeeding on retry preserves typed inputs, loads API key, preloads OTA baseline, and exposes copy button.
    resolveAvailability = null
    await click(recovered.container, '[data-test="app-onboarding-manual-cli-access-retry"]')
    await vi.waitFor(() => expect(resolveAvailability).not.toBeNull())
    resolveAvailability!('available')
    await vi.waitFor(() => expect(recovered.container.querySelector('[data-test="app-onboarding-manual-cli-copy"]')).not.toBeNull())
    expect(element<HTMLInputElement>(recovered.container, '[data-test="app-onboarding-name"]').value).toBe('Typed App Before Retry')
    expect(runtimeMocks.findUsablePlainApiKey).toHaveBeenCalledTimes(1)

    // Confirmed denial on retry hides the CLI shortcut silently without toast noise.
    runtimeMocks.toast.error.mockClear()
    runtimeMocks.checkAgentKeyAvailability.mockResolvedValueOnce('denied')
    const deniedOnRetry = await mountFlow({}, { orgApiKeyAccess: 'error' })
    await vi.waitFor(() => expect(deniedOnRetry.container.querySelector('[data-test="app-onboarding-manual-cli-access-error"]')).not.toBeNull())
    await click(deniedOnRetry.container, '[data-test="app-onboarding-manual-cli-access-retry"]')
    await vi.waitFor(() => expect(deniedOnRetry.container.querySelector('[data-test="app-onboarding-manual-cli"]')).toBeNull())
    expect(runtimeMocks.toast.error).not.toHaveBeenCalled()
  })

  it('preloads OTA CLI baseline before copy, confirms detected apps with handoff telemetry, allows dismissing other apps, and stops polling on step leave', async () => {
    vi.useFakeTimers()
    const writeText = vi.fn(async () => undefined)
    vi.stubGlobal('navigator', { ...navigator, clipboard: { writeText } })

    // 1. Builder intent: copies command and shows checkmark, without preloading OTA baseline or polling.
    runtimeMocks.main.user = { id: runtimeMocks.main.auth.id, onboarding: { intent: 'builder' } }
    const builderFlow = await mountFlow()
    await vi.waitFor(() => expect(builderFlow.container.querySelector('[data-test="app-onboarding-manual-cli-copy"]')).not.toBeNull())
    expect(builderFlow.container.querySelector('[data-test="app-onboarding-manual-cli-copy-icon"]')).not.toBeNull()
    expect(runtimeMocks.appsQuery).not.toHaveBeenCalled()

    await click(builderFlow.container, '[data-test="app-onboarding-manual-cli-copy"]')
    await vi.waitFor(() => expect(writeText).toHaveBeenCalledWith('npx @capgo/cli@latest build init -a runtime-api-key'))
    expect(builderFlow.container.querySelector('[data-test="app-onboarding-manual-cli-copied-icon"]')).not.toBeNull()
    expect(builderFlow.container.querySelector('[data-test="app-onboarding-manual-cli-waiting"]')).toBeNull()

    // 2. OTA intent: preloads baseline before showing the copy card, requires user confirmation before leaving,
    // lets users dismiss another org member's app, and passes full onboarding handoff state on confirmation.
    runtimeMocks.main.user = { id: runtimeMocks.main.auth.id, onboarding: { intent: 'ota' } }
    let resolveBaseline: ((value: { data: Array<{ app_id?: string, name?: string | null, created_at?: string }>, error: null }) => void) | null = null
    let detectTeammateApp = false
    let detectOwnCliApp = false
    runtimeMocks.appsQuery.mockImplementation((state) => {
      if (!state.ascending && !state.hasGtFilter) {
        return new Promise((resolve) => {
          resolveBaseline = resolve
        })
      }
      if (state.hasGtFilter) {
        const rows: Array<{
          app_id: string
          name: string | null
          icon_url?: string | null
          need_onboarding?: boolean | null
          onboarding?: Record<string, unknown> | null
          owner_org?: string | null
        }> = []
        if (detectTeammateApp)
          rows.push({ app_id: 'com.example.other-teammate', name: 'Teammate App' })
        if (detectOwnCliApp) {
          rows.push({
            app_id: 'com.example.cli-detected',
            name: 'CLI App',
            icon_url: null,
            need_onboarding: true,
            onboarding: { setup: { todo_list_version: 4 } },
            owner_org: runtimeMocks.organizationStore.currentOrganization.gid,
          })
        }
        return Promise.resolve({ data: rows, error: null })
      }
      return Promise.resolve({ data: [], error: null })
    })

    const otaFlow = await mountFlow()
    await vi.waitFor(() => expect(otaFlow.container.querySelector('[data-test="app-onboarding-name"]')).not.toBeNull())
    await vi.waitFor(() => expect(resolveBaseline).not.toBeNull())
    expect(otaFlow.container.querySelector('[data-test="app-onboarding-manual-cli"]')).toBeNull()

    resolveBaseline!({ data: [{ created_at: '2026-12-10T00:00:00.000Z' }], error: null })
    await vi.waitFor(() => expect(otaFlow.container.querySelector('[data-test="app-onboarding-manual-cli-copy"]')).not.toBeNull())

    await click(otaFlow.container, '[data-test="app-onboarding-manual-cli-copy"]')
    await vi.waitFor(() => expect(otaFlow.container.querySelector('[data-test="app-onboarding-manual-cli-waiting"]')).not.toBeNull())
    const waitingEl = element(otaFlow.container, '[data-test="app-onboarding-manual-cli-waiting"]')
    expect(waitingEl.tagName).toBe('OUTPUT')
    expect(waitingEl.getAttribute('role')).toBeNull()
    expect(otaFlow.container.querySelector('[data-test="app-onboarding-manual-cli-copied-icon"]')).not.toBeNull()

    vi.advanceTimersByTime(2000)
    await nextTick()
    expect(otaFlow.container.querySelector('[data-test="app-onboarding-manual-cli-copy-icon"]')).not.toBeNull()

    // Teammate app appears first: prompts confirmation instead of leaving the form.
    detectTeammateApp = true
    vi.advanceTimersByTime(3000)
    await vi.waitFor(() => expect(otaFlow.container.querySelector('[data-test="app-onboarding-manual-cli-detected"]')).not.toBeNull())
    expect(runtimeMocks.router.push).not.toHaveBeenCalled()
    expect(element(otaFlow.container, '[data-test="app-onboarding-manual-cli-detected"]').textContent).toContain('Teammate App (com.example.other-teammate)')

    // Dismiss teammate app: resumes polling and detects user's own CLI app on next tick.
    await click(otaFlow.container, '[data-test="app-onboarding-manual-cli-dismiss"]')
    await vi.waitFor(() => expect(otaFlow.container.querySelector('[data-test="app-onboarding-manual-cli-waiting"]')).not.toBeNull())
    expect(otaFlow.container.querySelector('[data-test="app-onboarding-manual-cli-detected"]')).toBeNull()

    detectOwnCliApp = true
    vi.advanceTimersByTime(3000)
    await vi.waitFor(() => expect(otaFlow.container.querySelector('[data-test="app-onboarding-manual-cli-detected"]')).not.toBeNull())
    expect(element(otaFlow.container, '[data-test="app-onboarding-manual-cli-detected"]').textContent).toContain('CLI App (com.example.cli-detected)')
    expect(runtimeMocks.router.push).not.toHaveBeenCalled()

    await click(otaFlow.container, '[data-test="app-onboarding-manual-cli-open"]')
    await vi.waitFor(() => expect(runtimeMocks.router.push).toHaveBeenCalledWith({
      path: '/app/com.example.cli-detected/getting-started',
      state: {
        capgoOnboardingSetupHandoff: expect.objectContaining({
          appId: 'com.example.cli-detected',
          flow: 'existing_org',
          previousStep: 'app_name',
          attemptId: expect.any(String),
          runId: expect.any(String),
        }),
      },
    }))
    expect(runtimeMocks.organizationStore.upsertOrganizationApp).toHaveBeenCalledWith({
      app_id: 'com.example.cli-detected',
      icon_url: null,
      name: 'CLI App',
      need_onboarding: true,
      onboarding: { setup: { todo_list_version: 4 } },
      owner_org: runtimeMocks.organizationStore.currentOrganization.gid,
    })
    expect(runtimeMocks.upsertDashboardApp).toHaveBeenCalledWith({
      app_id: 'com.example.cli-detected',
      name: 'CLI App',
      ownerOrgId: runtimeMocks.organizationStore.currentOrganization.gid,
    })
    expect(runtimeMocks.organizationStore.upsertOrganizationApp.mock.invocationCallOrder[0]).toBeLessThan(runtimeMocks.router.push.mock.invocationCallOrder[0]!)
    expect(runtimeMocks.upsertDashboardApp.mock.invocationCallOrder[0]).toBeLessThan(runtimeMocks.router.push.mock.invocationCallOrder[0]!)
    expect(runtimeMocks.sendOnboardingEvent).toHaveBeenCalledWith(
      'onboarding_step_completed',
      expect.objectContaining({
        step: 'app_name',
        flow: 'existing_org',
        app_id: 'com.example.cli-detected',
        next_step: 'setup',
      }),
    )
    expect(runtimeMocks.sendOnboardingEvent).toHaveBeenCalledWith(
      'onboarding_manual_cli_app_detected',
      expect.objectContaining({
        org_id: runtimeMocks.organizationStore.currentOrganization.gid,
        app_id: 'com.example.cli-detected',
      }),
    )
    expect(otaFlow.container.querySelector('[data-test="app-onboarding-manual-cli-waiting"]')).toBeNull()

    // 3. Advancing to the icon step while waiting stops polling so subsequent ticks never prompt or navigate.
    detectTeammateApp = false
    detectOwnCliApp = false
    runtimeMocks.appsQuery.mockImplementation(async (state) => {
      if (!state.ascending && !state.hasGtFilter)
        return { data: [{ created_at: '2026-12-10T00:00:00.000Z' }], error: null }
      if (state.hasGtFilter && detectOwnCliApp)
        return { data: [{ app_id: 'com.example.cli-detected', name: 'CLI App' }], error: null }
      return { data: [], error: null }
    })
    runtimeMocks.router.push.mockClear()
    const stepLeaveFlow = await mountFlow()
    await vi.waitFor(() => expect(stepLeaveFlow.container.querySelector('[data-test="app-onboarding-manual-cli-copy"]')).not.toBeNull())
    await click(stepLeaveFlow.container, '[data-test="app-onboarding-manual-cli-copy"]')
    await vi.waitFor(() => expect(stepLeaveFlow.container.querySelector('[data-test="app-onboarding-manual-cli-waiting"]')).not.toBeNull())

    const stepLeaveNameInput = element<HTMLInputElement>(stepLeaveFlow.container, '[data-test="app-onboarding-name"]')
    stepLeaveNameInput.value = 'Moved To Icon'
    stepLeaveNameInput.dispatchEvent(new Event('input', { bubbles: true }))
    await nextTick()
    await click(stepLeaveFlow.container, '[data-test="app-onboarding-continue"]')
    await vi.waitFor(() => expect(stepLeaveFlow.container.textContent).toContain('app-onboarding-icon-step-title'))
    expect(stepLeaveFlow.container.querySelector('[data-test="app-onboarding-manual-cli-waiting"]')).toBeNull()

    const appsQueryCountAfterLeave = runtimeMocks.appsQuery.mock.calls.length
    detectOwnCliApp = true
    vi.advanceTimersByTime(6000)
    await nextTick()
    expect(runtimeMocks.appsQuery).toHaveBeenCalledTimes(appsQueryCountAfterLeave)
    expect(runtimeMocks.router.push).not.toHaveBeenCalled()
    expect(stepLeaveFlow.container.querySelector('[data-test="app-onboarding-manual-cli-detected"]')).toBeNull()
  })

  it('withholds the OTA CLI command until baseline succeeds, offers retry on failure, and discards stale baseline responses', async () => {
    vi.useFakeTimers()
    vi.stubGlobal('navigator', { ...navigator, clipboard: { writeText: vi.fn(async () => undefined) } })
    const consoleWarn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    try {
      runtimeMocks.main.user = { id: runtimeMocks.main.auth.id, onboarding: { intent: 'ota' } }

      let baselineCallCount = 0
      let resolveBaselineA: ((value: { data: Array<{ created_at?: string }>, error: null }) => void) | null = null
      let resolveBaselineB: ((value: { data: Array<{ created_at?: string }>, error: null }) => void) | null = null
      let observedPollGtValue: unknown = null

      runtimeMocks.appsQuery.mockImplementation((state) => {
        if (!state.ascending && !state.hasGtFilter) {
          baselineCallCount += 1
          if (baselineCallCount === 1)
            return Promise.reject(new Error('temporary network error'))
          if (baselineCallCount === 2) {
            return new Promise((resolve) => {
              resolveBaselineA = resolve
            })
          }
          if (baselineCallCount === 3) {
            return new Promise((resolve) => {
              resolveBaselineB = resolve
            })
          }
        }
        if (state.hasGtFilter) {
          observedPollGtValue = state.gtValue
          if (state.gtValue === '2026-12-10T01:00:00.000Z')
            return Promise.resolve({ data: [{ app_id: 'com.example.session-b', name: 'Session B App' }], error: null })
        }
        return Promise.resolve({ data: [], error: null })
      })

      const { container } = await mountFlow()
      // Initial baseline failure withholds the CLI command and surfaces shared error feedback + Retry control.
      await vi.waitFor(() => expect(container.querySelector('[data-test="app-onboarding-manual-cli-error"]')).not.toBeNull())
      expect(runtimeMocks.toast.error).toHaveBeenCalledWith('app-onboarding-manual-cli-poll-error')
      expect(container.querySelector('[data-test="app-onboarding-manual-cli-copy"]')).toBeNull()
      expect(container.querySelector('[data-test="app-onboarding-manual-cli-waiting"]')).toBeNull()

      // Clicking Retry starts baseline A; Retry stays mounted and busy while pending, and leaving to icon cancels A's in-flight state.
      await click(container, '[data-test="app-onboarding-manual-cli-retry"]')
      await vi.waitFor(() => expect(resolveBaselineA).not.toBeNull())
      expect(container.querySelector('[data-test="app-onboarding-manual-cli-error"]')).not.toBeNull()
      const pendingBaselineRetry = element<HTMLButtonElement>(container, '[data-test="app-onboarding-manual-cli-retry"]')
      expect(pendingBaselineRetry.disabled).toBe(true)
      expect(pendingBaselineRetry.getAttribute('aria-busy')).toBe('true')
      expect(container.querySelector('[data-test="app-onboarding-manual-cli-copy"]')).toBeNull()

      const nameInput = element<HTMLInputElement>(container, '[data-test="app-onboarding-name"]')
      nameInput.value = 'Race Check App'
      nameInput.dispatchEvent(new Event('input', { bubbles: true }))
      await nextTick()
      await click(container, '[data-test="app-onboarding-continue"]')
      await vi.waitFor(() => expect(container.textContent).toContain('app-onboarding-icon-step-title'))

      const backButton = Array.from(container.querySelectorAll('button')).find(btn => btn.textContent?.includes('button-back'))
      backButton!.click()
      await vi.waitFor(() => expect(container.querySelector('[data-test="app-onboarding-manual-cli-retry"]')).not.toBeNull())
      expect(container.querySelector('[data-test="app-onboarding-manual-cli-copy"]')).toBeNull()

      // Clicking Retry starts baseline B; resolving B first exposes copy, and late baseline A must not overwrite B's cursor.
      await click(container, '[data-test="app-onboarding-manual-cli-retry"]')
      await vi.waitFor(() => expect(resolveBaselineB).not.toBeNull())

      resolveBaselineB!({ data: [{ created_at: '2026-12-10T01:00:00.000Z' }], error: null })
      await vi.waitFor(() => expect(container.querySelector('[data-test="app-onboarding-manual-cli-copy"]')).not.toBeNull())
      expect(container.querySelector('[data-test="app-onboarding-manual-cli-error"]')).toBeNull()

      resolveBaselineA!({ data: [{ created_at: '2026-12-10T99:00:00.000Z' }], error: null })
      await nextTick()

      await click(container, '[data-test="app-onboarding-manual-cli-copy"]')
      await vi.waitFor(() => expect(container.querySelector('[data-test="app-onboarding-manual-cli-waiting"]')).not.toBeNull())

      vi.advanceTimersByTime(3000)
      await vi.waitFor(() => expect(container.querySelector('[data-test="app-onboarding-manual-cli-detected"]')).not.toBeNull())
      expect(observedPollGtValue).toBe('2026-12-10T01:00:00.000Z')
      expect(element(container, '[data-test="app-onboarding-manual-cli-detected"]').textContent).toContain('Session B App (com.example.session-b)')
    }
    finally {
      consoleWarn.mockRestore()
    }
  })

  it('tracks step-1 field and App ID details telemetry on existing-org /app/new flows', async () => {
    vi.useFakeTimers()
    const { container } = await mountFlow()
    await vi.waitFor(() => expect(container.querySelector('[data-test="app-onboarding-name"]')).not.toBeNull())

    const nameInput = element<HTMLInputElement>(container, '[data-test="app-onboarding-name"]')
    nameInput.value = 'Telemetry App'
    nameInput.dispatchEvent(new Event('input', { bubbles: true }))
    await nextTick()

    const idInput = element<HTMLInputElement>(container, '#app-onboarding-app-id')
    idInput.value = 'com.example.telemetry'
    idInput.dispatchEvent(new Event('input', { bubbles: true }))
    await nextTick()

    vi.advanceTimersByTime(1000)
    await nextTick()

    element<HTMLButtonElement>(container, '[data-test="app-onboarding-use-suggested-appid"]').click()
    await nextTick()

    const trackedNames = runtimeMocks.sendOnboardingEvent.mock.calls.map(call => call[0])
    expect(trackedNames).toContain('onboarding_app_name_entered')
    expect(trackedNames).toContain('onboarding_app_id_entered')
    expect(trackedNames).toContain('onboarding_app_id_suggestion_selected')
  })

  it('disables Continue while CLI confirmation handoff is pending and restores persistence if navigation fails', async () => {
    vi.useFakeTimers()
    vi.stubGlobal('navigator', { ...navigator, clipboard: { writeText: vi.fn(async () => undefined) } })
    runtimeMocks.main.user = { id: runtimeMocks.main.auth.id, onboarding: { intent: 'ota' } }
    runtimeMocks.appsQuery.mockImplementation(async (state) => {
      if (!state.ascending && !state.hasGtFilter)
        return { data: [{ created_at: '2026-12-10T00:00:00.000Z' }], error: null }
      if (state.hasGtFilter)
        return { data: [{ app_id: 'com.example.cli-handoff', name: 'CLI Handoff' }], error: null }
      return { data: [], error: null }
    })

    let resolveNavigation: ((value: unknown) => void) | null = null
    runtimeMocks.router.push.mockImplementationOnce(() => new Promise((resolve) => {
      resolveNavigation = resolve
    }))

    const flow1 = await mountFlow()
    await vi.waitFor(() => expect(flow1.container.querySelector('[data-test="app-onboarding-manual-cli-copy"]')).not.toBeNull())
    const nameInput = element<HTMLInputElement>(flow1.container, '[data-test="app-onboarding-name"]')
    nameInput.value = 'Draft Before Handoff'
    nameInput.dispatchEvent(new Event('input', { bubbles: true }))
    await nextTick()

    await click(flow1.container, '[data-test="app-onboarding-manual-cli-copy"]')
    await vi.waitFor(() => expect(flow1.container.querySelector('[data-test="app-onboarding-manual-cli-waiting"]')).not.toBeNull())
    vi.advanceTimersByTime(3000)
    await vi.waitFor(() => expect(flow1.container.querySelector('[data-test="app-onboarding-manual-cli-open"]')).not.toBeNull())

    // Edit within the 500ms autosave debounce immediately before confirming handoff.
    nameInput.value = 'Edited Right Before Confirm'
    nameInput.dispatchEvent(new Event('input', { bubbles: true }))
    await nextTick()
    runtimeMocks.persistence.persist.mockClear()

    await click(flow1.container, '[data-test="app-onboarding-manual-cli-open"]')
    await vi.waitFor(() => expect(resolveNavigation).not.toBeNull())

    // During pending CLI navigation: Continue + Enter + copy are disabled and persistence is suspended (not aborted).
    expect(element<HTMLButtonElement>(flow1.container, '[data-test="app-onboarding-continue"]').disabled).toBe(true)
    expect(element<HTMLButtonElement>(flow1.container, '[data-test="app-onboarding-manual-cli-copy"]').disabled).toBe(true)
    nameInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }))
    await nextTick()
    expect(flow1.container.textContent).not.toContain('app-onboarding-icon-step-title')
    expect(runtimeMocks.persistence.suspend).toHaveBeenCalledTimes(1)
    expect(runtimeMocks.persistence.abort).not.toHaveBeenCalled()

    // Failed navigation restores confirmation UI, re-enables Continue, and reschedules draft persistence without another edit.
    resolveNavigation!({ type: 4 })
    await vi.waitFor(() => expect(element<HTMLButtonElement>(flow1.container, '[data-test="app-onboarding-continue"]').disabled).toBe(false))
    expect(runtimeMocks.persistence.resume).toHaveBeenCalledTimes(1)
    expect(runtimeMocks.persistence.abort).not.toHaveBeenCalled()
    vi.advanceTimersByTime(600)
    await vi.waitFor(() => expect(runtimeMocks.persistence.persist).toHaveBeenCalledTimes(1))

    // Navigation exception also resumes and reschedules draft persistence without another edit.
    const caughtErrors: unknown[] = []
    flow1.app.config.errorHandler = (err) => {
      caughtErrors.push(err)
    }
    runtimeMocks.persistence.persist.mockClear()
    runtimeMocks.router.push.mockRejectedValueOnce(new Error('navigation crashed'))
    await click(flow1.container, '[data-test="app-onboarding-manual-cli-open"]')
    await vi.waitFor(() => expect(caughtErrors).toHaveLength(1))
    await vi.waitFor(() => expect(element<HTMLButtonElement>(flow1.container, '[data-test="app-onboarding-continue"]').disabled).toBe(false))
    expect(runtimeMocks.persistence.resume).toHaveBeenCalledTimes(2)
    expect(runtimeMocks.persistence.abort).not.toHaveBeenCalled()
    vi.advanceTimersByTime(600)
    await vi.waitFor(() => expect(runtimeMocks.persistence.persist).toHaveBeenCalledTimes(1))
    flow1.app.config.errorHandler = undefined

    runtimeMocks.persistence.persist.mockClear()
    await click(flow1.container, '[data-test="app-onboarding-manual-cli-dismiss"]')
    nameInput.value = 'Edited After Failed Handoff'
    nameInput.dispatchEvent(new Event('input', { bubbles: true }))
    await nextTick()
    vi.advanceTimersByTime(600)
    await vi.waitFor(() => expect(runtimeMocks.persistence.persist).toHaveBeenCalled())

    runtimeMocks.persistence.persist.mockClear()
    flow1.app.unmount()
    flow1.container.remove()
    mountedFlows.splice(mountedFlows.indexOf(flow1), 1)
    expect(runtimeMocks.persistence.persist).toHaveBeenCalledWith('in_progress', { allowDisposed: true, onlyIfUnsaved: true })

    // Successful navigation permanently aborts persistence without flushing stale in_progress on unmount.
    runtimeMocks.router.push.mockResolvedValueOnce(undefined)
    const flow2 = await mountFlow()
    await vi.waitFor(() => expect(flow2.container.querySelector('[data-test="app-onboarding-manual-cli-copy"]')).not.toBeNull())
    await click(flow2.container, '[data-test="app-onboarding-manual-cli-copy"]')
    await vi.waitFor(() => expect(flow2.container.querySelector('[data-test="app-onboarding-manual-cli-waiting"]')).not.toBeNull())
    vi.advanceTimersByTime(3000)
    await vi.waitFor(() => expect(flow2.container.querySelector('[data-test="app-onboarding-manual-cli-open"]')).not.toBeNull())
    await click(flow2.container, '[data-test="app-onboarding-manual-cli-open"]')
    await vi.waitFor(() => expect(runtimeMocks.persistence.abort).toHaveBeenCalledTimes(1))

    runtimeMocks.persistence.persist.mockClear()
    flow2.app.unmount()
    flow2.container.remove()
    mountedFlows.splice(mountedFlows.indexOf(flow2), 1)
    expect(runtimeMocks.persistence.persist).not.toHaveBeenCalled()
  })

  it('starts OTA watch on manual copy fallback without fake copy telemetry, and discards stale clipboard writes after leaving step 1', async () => {
    vi.useFakeTimers()
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    try {
      runtimeMocks.main.user = { id: runtimeMocks.main.auth.id, onboarding: { intent: 'ota' } }
      let detectFallbackApp = false
      runtimeMocks.appsQuery.mockImplementation(async (state) => {
        if (!state.ascending && !state.hasGtFilter)
          return { data: [{ created_at: '2026-12-10T00:00:00.000Z' }], error: null }
        if (state.hasGtFilter && detectFallbackApp)
          return { data: [{ app_id: 'com.example.fallback-cli', name: 'Fallback CLI App' }], error: null }
        return { data: [], error: null }
      })

      // 1. Clipboard rejected -> primary action in fallback modal starts OTA watch without checkmark or copy telemetry.
      vi.stubGlobal('navigator', { ...navigator, clipboard: { writeText: vi.fn(async () => { throw new Error('clipboard denied') }) } })
      let resolveDismiss: (() => void) | null = null
      runtimeMocks.dialog.onDialogDismiss.mockImplementationOnce(() => new Promise<undefined>((resolve) => {
        resolveDismiss = () => resolve(undefined)
      }))

      const fallbackFlow = await mountFlow()
      await vi.waitFor(() => expect(fallbackFlow.container.querySelector('[data-test="app-onboarding-manual-cli-copy"]')).not.toBeNull())
      await click(fallbackFlow.container, '[data-test="app-onboarding-manual-cli-copy"]')
      await vi.waitFor(() => expect(runtimeMocks.dialog.openDialog).toHaveBeenCalledWith(expect.objectContaining({
        title: 'cannot-copy',
        buttons: expect.arrayContaining([
          expect.objectContaining({ role: 'cancel' }),
          expect.objectContaining({ id: 'manual-cli-watch', text: 'app-onboarding-manual-cli-watch-action', role: 'primary' }),
        ]),
      })))

      runtimeMocks.dialog.lastButtonRole = 'manual-cli-watch'
      resolveDismiss!()
      await vi.waitFor(() => expect(fallbackFlow.container.querySelector('[data-test="app-onboarding-manual-cli-waiting"]')).not.toBeNull())
      expect(fallbackFlow.container.querySelector('[data-test="app-onboarding-manual-cli-copied-icon"]')).toBeNull()
      expect(runtimeMocks.sendOnboardingEvent).not.toHaveBeenCalledWith('onboarding_cli_command_copied', expect.anything())

      detectFallbackApp = true
      vi.advanceTimersByTime(3000)
      await vi.waitFor(() => expect(fallbackFlow.container.querySelector('[data-test="app-onboarding-manual-cli-detected"]')).not.toBeNull())
      expect(element(fallbackFlow.container, '[data-test="app-onboarding-manual-cli-detected"]').textContent).toContain('Fallback CLI App (com.example.fallback-cli)')

      fallbackFlow.app.unmount()
      fallbackFlow.container.remove()
      mountedFlows.splice(mountedFlows.indexOf(fallbackFlow), 1)
      detectFallbackApp = false

      // Cancelling the fallback modal leaves detection stopped.
      const cancelFlow = await mountFlow()
      await vi.waitFor(() => expect(cancelFlow.container.querySelector('[data-test="app-onboarding-manual-cli-copy"]')).not.toBeNull())
      runtimeMocks.dialog.lastButtonRole = 'cancel'
      await click(cancelFlow.container, '[data-test="app-onboarding-manual-cli-copy"]')
      await vi.waitFor(() => expect(runtimeMocks.dialog.openDialog).toHaveBeenCalledTimes(2))
      expect(cancelFlow.container.querySelector('[data-test="app-onboarding-manual-cli-waiting"]')).toBeNull()
      cancelFlow.app.unmount()
      cancelFlow.container.remove()
      mountedFlows.splice(mountedFlows.indexOf(cancelFlow), 1)

      // 2. Pending clipboard write that resolves after leaving name step must not start polling.
      let resolvePendingCopy: (() => void) | null = null
      vi.stubGlobal('navigator', {
        ...navigator,
        clipboard: {
          writeText: vi.fn(() => new Promise<void>((resolve) => {
            resolvePendingCopy = resolve
          })),
        },
      })
      const staleCopyFlow = await mountFlow()
      await vi.waitFor(() => expect(staleCopyFlow.container.querySelector('[data-test="app-onboarding-manual-cli-copy"]')).not.toBeNull())
      await click(staleCopyFlow.container, '[data-test="app-onboarding-manual-cli-copy"]')
      await vi.waitFor(() => expect(resolvePendingCopy).not.toBeNull())

      const nameInput = element<HTMLInputElement>(staleCopyFlow.container, '[data-test="app-onboarding-name"]')
      nameInput.value = 'Left During Copy'
      nameInput.dispatchEvent(new Event('input', { bubbles: true }))
      await nextTick()
      await click(staleCopyFlow.container, '[data-test="app-onboarding-continue"]')
      await vi.waitFor(() => expect(staleCopyFlow.container.textContent).toContain('app-onboarding-icon-step-title'))

      resolvePendingCopy!()
      await nextTick()
      const queryCountAfterLeave = runtimeMocks.appsQuery.mock.calls.length
      vi.advanceTimersByTime(6000)
      await nextTick()
      expect(runtimeMocks.appsQuery).toHaveBeenCalledTimes(queryCountAfterLeave)
      expect(staleCopyFlow.container.querySelector('[data-test="app-onboarding-manual-cli-waiting"]')).toBeNull()
    }
    finally {
      consoleError.mockRestore()
    }
  })

  it('blocks pre-org organization creation when profile_skipped_name_gate persistence fails on phones', async () => {
    const previousUser = runtimeMocks.main.user
    const previousOrg = runtimeMocks.organizationStore.currentOrganization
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
    runtimeMocks.main.user = {
      id: runtimeMocks.main.auth.id,
      first_name: '',
      last_name: '',
      onboarding: {},
    }
    ;(runtimeMocks.organizationStore as { currentOrganization: { gid: string, name: string } | null }).currentOrganization = null
    runtimeMocks.organizationStore.organizations = []
    runtimeMocks.replaceUserOnboardingWithRetry.mockImplementation(async (_id, current, build) => {
      const next = typeof build === 'function' ? build(current) : current
      if (next && typeof next === 'object' && (next as Record<string, unknown>).profile_skipped_name_gate === true)
        return { status: 'error', onboarding: next }
      return { status: 'persisted', onboarding: next }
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
      await click(container, '[data-test="app-onboarding-continue"]')
      await vi.waitFor(() => expect(container.textContent).toContain('app-onboarding-icon-step-title'))
      await click(container, '[data-test="app-onboarding-continue"]')
      await vi.waitFor(() => expect(container.querySelector('[data-test="onboarding-org-name"]')).not.toBeNull())
      const orgInput = element<HTMLInputElement>(container, '[data-test="onboarding-org-name"]')
      orgInput.value = 'Acme Org'
      orgInput.dispatchEvent(new Event('input', { bubbles: true }))
      await nextTick()
      element<HTMLInputElement>(container, '[data-test="onboarding-estimated-users-option"] input')
        .dispatchEvent(new Event('change', { bubbles: true }))
      await nextTick()
      runtimeMocks.invokeCapgoApi.mockClear()
      await click(container, '[data-test="onboarding-create-org"]')
      await vi.waitFor(() => expect(runtimeMocks.toast.error).toHaveBeenCalled())
      expect(runtimeMocks.invokeCapgoApi).not.toHaveBeenCalledWith('organization', expect.objectContaining({ method: 'POST' }))
    }
    finally {
      runtimeMocks.main.user = previousUser
      runtimeMocks.organizationStore.currentOrganization = previousOrg
      vi.unstubAllGlobals()
    }
  })
})
