// @vitest-environment happy-dom

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createApp, nextTick } from 'vue'
import { createMemoryHistory, createRouter, RouterView } from 'vue-router'
import AppNewPage from '../src/pages/app/new.vue'
import OnboardingAppPage from '../src/pages/onboarding/app.vue'
import {
  hasOnboardingConflictResumeQuery,
  withOnboardingConflictResumeParam,
} from '../src/utils/onboardingRedirect'

const mocks = vi.hoisted(() => ({
  dialog: {
    lastButtonRole: null as string | null,
    onDialogDismiss: vi.fn(async () => undefined),
    openDialog: vi.fn(),
  },
  display: {
    NavTitle: '',
    defaultBack: '',
  },
  loadApp: vi.fn(async () => ({ data: null, error: null })),
  main: {
    auth: { id: 'user-conflict-reload' },
    authGeneration: 1,
    awaitInitialLoad: vi.fn(async () => undefined),
    isAdmin: false,
    logout: vi.fn(async () => undefined),
    plans: [],
    user: {
      id: 'user-conflict-reload',
      image_url: 'avatar.png',
      first_name: 'Example',
      last_name: 'User',
      onboarding: {} as Record<string, unknown>,
    },
  },
  organization: {
    awaitInitialLoad: vi.fn(async () => undefined),
    currentOrganization: null as { gid: string, name: string } | null,
    fetchOrganizations: vi.fn(async () => undefined),
    getOrgByAppId: vi.fn(),
    hasOrganizations: false,
    organizations: [] as Array<{ gid: string, name: string }>,
    setCurrentOrganization: vi.fn(),
    updateAppOnboarding: vi.fn(),
    upsertOrganizationApp: vi.fn(),
  },
  refreshUser: vi.fn(async () => ({ data: null, error: null })),
  replaceUserOnboardingIfUnchanged: vi.fn(async (_userId: string, _expected: unknown, onboarding: unknown) => ({
    data: { ...mocks.main.user, onboarding },
    error: null,
  })),
  sendOnboardingEvent: vi.fn(),
  storageUpload: vi.fn(async (..._args: unknown[]) => ({ error: null })),
}))

vi.mock('vue-i18n', () => ({
  useI18n: () => ({ t: (key: string) => key }),
}))
vi.mock('vue-sonner', () => ({ toast: { error: vi.fn(), success: vi.fn() } }))
vi.mock('~/components/Banner.vue', () => ({ default: { template: '<div />' } }))
vi.mock('~/components/dashboard/AddAppSetupChoice.vue', () => ({ default: { template: '<div data-test="add-app-setup-choice" />' } }))
vi.mock('~/components/dashboard/AppOnboardingPageFrame.vue', () => ({
  default: {
    props: ['canCancel', 'isLoggingOut'],
    emits: ['cancel', 'logout'],
    template: '<div><button v-if="canCancel" type="button" data-test="onboarding-frame-cancel" @click="$emit(\'cancel\')" /><button type="button" data-test="onboarding-frame-logout" @click="$emit(\'logout\')" /><slot /></div>',
  },
}))
vi.mock('~/components/dashboard/ChannelCreateOnboarding.vue', () => ({ default: { template: '<div />' } }))
vi.mock('~/components/dashboard/OnboardingMobilePathChoice.vue', () => ({ default: { template: '<div data-test="mobile-path-choice" />' } }))
vi.mock('~/components/dashboard/OnboardingSetupModeChoice.vue', () => ({ default: { template: '<div data-test="setup-mode-choice" />' } }))
vi.mock('~/services/aiAgentKey', () => ({
  checkAgentKeyAvailability: vi.fn(async () => 'denied'),
}))
vi.mock('~/services/apikeys', () => ({
  createDefaultApiKey: vi.fn(),
  findUsablePlainApiKey: vi.fn(async () => 'test-api-key'),
  shareInFlightApiKeyLoad: vi.fn(async (_key: unknown, load: () => Promise<unknown>) => load()),
}))
vi.mock('~/services/capgoApi', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/services/capgoApi')>()
  return {
    ...actual,
    invokeCapgoApi: vi.fn(async () => ({ data: {}, error: null })),
  }
})
vi.mock('~/services/console', () => ({
  getLocalConfig: () => ({ apiHost: 'https://api.capgo.app' }),
  isLocal: () => false,
  PROD_API_URL: 'https://api.capgo.app',
  useConsole: () => ({
    from: (table: string) => {
      const query = {
        update: (payload: Record<string, unknown>) => ({
          eq: (columnOrUserId: string) => table === 'apps'
            ? Promise.resolve({ data: null, error: null })
            : ({
                filter: (_column: string, _operator: string, expected: string) => ({
                  select: () => ({
                    maybeSingle: () => mocks.replaceUserOnboardingIfUnchanged(columnOrUserId, JSON.parse(expected), payload.onboarding),
                  }),
                }),
              }),
        }),
        eq: () => query,
        limit: () => Promise.resolve({ data: [], error: null }),
        maybeSingle: mocks.refreshUser,
        select: () => query,
        single: table === 'apps' ? mocks.loadApp : vi.fn(),
      }
      return query
    },
    rpc: vi.fn(async () => ({ data: null, error: null })),
    storage: {
      from: () => ({ upload: (...args: unknown[]) => mocks.storageUpload(...args) }),
    },
  }),
}))
vi.mock('~/services/onboardingTracking', () => ({
  APP_ONBOARDING_READY_EVENT: 'app:onboarding_ready',
  sendOnboardingEvent: mocks.sendOnboardingEvent,
}))
vi.mock('~/services/userOnboardingWriteQueue', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/services/userOnboardingWriteQueue')>()
  return {
    ...actual,
    replaceUserOnboardingIfUnchanged: mocks.replaceUserOnboardingIfUnchanged,
  }
})
vi.mock('~/stores/dashboardApps', () => ({ useDashboardAppsStore: () => ({ upsertApp: vi.fn() }) }))
vi.mock('~/stores/dialogv2', () => ({ useDialogV2Store: () => mocks.dialog }))
vi.mock('~/stores/display', () => ({ useDisplayStore: () => mocks.display }))
vi.mock('~/stores/main', () => ({ useMainStore: () => mocks.main }))
vi.mock('~/stores/organization', () => ({
  isPendingOrganizationInvite: () => false,
  useOrganizationStore: () => mocks.organization,
}))

async function mountRouteWithNoOrgGuard(initialFullPath: string) {
  const router = createRouter({
    history: createMemoryHistory(),
    routes: [
      { path: '/onboarding/app', component: OnboardingAppPage },
      { path: '/app/new', component: AppNewPage },
      { path: '/apps', component: { template: '<div data-test="apps-page" />' } },
      { path: '/login', component: { template: '<div data-test="login-page" />' } },
      { path: '/app/:appId/getting-started', component: { template: '<div data-test="getting-started-page" />' } },
    ],
  })
  // Mirror auth.ts: users without a selectable organization are redirected to /onboarding/app?to=<fullPath>.
  router.beforeEach((to) => {
    if (!mocks.organization.hasOrganizations && !mocks.main.isAdmin && !to.path.startsWith('/onboarding/app') && to.path !== '/login') {
      return {
        path: '/onboarding/app',
        query: { to: to.fullPath },
      }
    }
    return true
  })

  await router.push(initialFullPath)
  await router.isReady()

  const container = document.createElement('div')
  document.body.appendChild(container)
  const app = createApp({ template: '<RouterView />' })
  app.config.warnHandler = () => undefined
  app.component('RouterView', RouterView)
  app.component('PageLoader', { template: '<div class="animate-spin" data-test="page-loader" />' })
  app.component('Spinner', { template: '<div class="animate-spin" data-test="spinner" />' })
  app.use(router)
  app.mount(container)
  await nextTick()

  return {
    app,
    container,
    router,
    cleanup() {
      app.unmount()
      container.remove()
    },
  }
}

describe('onboarding conflict reload protection', () => {
  let matchMediaDescriptor: PropertyDescriptor | undefined

  beforeEach(() => {
    matchMediaDescriptor = Object.getOwnPropertyDescriptor(window, 'matchMedia')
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
    mocks.organization.hasOrganizations = false
    mocks.organization.organizations = []
    mocks.organization.currentOrganization = null
    mocks.organization.fetchOrganizations.mockClear()
    mocks.replaceUserOnboardingIfUnchanged.mockClear()
    mocks.main.logout.mockClear()
    mocks.dialog.openDialog.mockClear()
    mocks.refreshUser.mockClear()
  })

  afterEach(() => {
    if (matchMediaDescriptor)
      Object.defineProperty(window, 'matchMedia', matchMediaDescriptor)
    else
      Reflect.deleteProperty(window, 'matchMedia')
  })

  it('appends and detects conflictResume=1 across nested redirect queries and hashes', () => {
    expect(withOnboardingConflictResumeParam('/apps')).toBe('/apps?conflictResume=1')
    expect(withOnboardingConflictResumeParam('/app/com.demo.app/getting-started?tab=cli#top'))
      .toBe('/app/com.demo.app/getting-started?tab=cli&conflictResume=1#top')
    expect(hasOnboardingConflictResumeQuery({ conflictResume: '1' })).toBe(true)
    expect(hasOnboardingConflictResumeQuery({ conflictResume: ['1'] })).toBe(true)
    expect(hasOnboardingConflictResumeQuery({ to: '/app/new?mode=manual&conflictResume=1' })).toBe(true)
    expect(hasOnboardingConflictResumeQuery({ to: '/onboarding/app?to=%2Fapps%3FconflictResume%3D1#frag' })).toBe(true)
    expect(hasOnboardingConflictResumeQuery({ to: '/app/new?mode=manual' })).toBe(false)
    expect(hasOnboardingConflictResumeQuery({})).toBe(false)
    expect(hasOnboardingConflictResumeQuery(null)).toBe(false)
  })

  it.each([
    ['details with app_name', {
      version: 6,
      profile_completed_at: '2026-12-14T12:00:00Z',
      flow: 'existing_org',
      status: 'in_progress',
      step: 'details',
      app_name: 'Saved App',
      updated_at: '2026-12-14T12:01:00Z',
    }],
    ['install with app_id', {
      version: 6,
      profile_completed_at: '2026-12-14T12:00:00Z',
      flow: 'existing_org',
      status: 'in_progress',
      step: 'install',
      final_step: 'install',
      setup_stage: 'cli',
      app_id: 'com.saved.app',
      updated_at: '2026-12-14T12:01:00Z',
    }],
    ['choice with app_id', {
      version: 6,
      profile_completed_at: '2026-12-14T12:00:00Z',
      flow: 'existing_org',
      status: 'in_progress',
      step: 'choice',
      app_id: 'com.saved.app',
      updated_at: '2026-12-14T12:01:00Z',
    }],
    ['choice without app_id', {
      version: 6,
      profile_completed_at: '2026-12-14T12:00:00Z',
      flow: 'existing_org',
      status: 'in_progress',
      step: 'choice',
      updated_at: '2026-12-14T12:01:00Z',
    }],
  ] as const)('keeps conflict recovery intact across no-org redirect and reload for existing_org %s', async (_label, savedRecord) => {
    mocks.main.user = {
      ...mocks.main.user,
      onboarding: savedRecord,
    }

    const first = await mountRouteWithNoOrgGuard('/app/new?mode=manual&conflictResume=1')
    let firstCleaned = false
    try {
      await vi.waitFor(() => expect(first.container.querySelector('[data-test="onboarding-conflict-recovery"]')).not.toBeNull())
      expect(first.container.querySelector('.animate-spin')).toBeNull()
      expect(first.container.querySelector('[data-test="setup-mode-choice"]')).toBeNull()
      expect(mocks.replaceUserOnboardingIfUnchanged).not.toHaveBeenCalled()
      const redirectedUrl = first.router.currentRoute.value.fullPath
      expect(redirectedUrl).toContain('/onboarding/app?to=')
      first.cleanup()
      firstCleaned = true

      const reloaded = await mountRouteWithNoOrgGuard(redirectedUrl)
      try {
        await vi.waitFor(() => expect(reloaded.container.querySelector('[data-test="onboarding-conflict-recovery"]')).not.toBeNull())
        expect(reloaded.container.querySelector('.animate-spin')).toBeNull()
        expect(reloaded.container.querySelector('[data-test="setup-mode-choice"]')).toBeNull()
        expect(mocks.replaceUserOnboardingIfUnchanged).not.toHaveBeenCalled()
        expect(mocks.main.user.onboarding).toEqual(savedRecord)
      }
      finally {
        reloaded.cleanup()
      }
    }
    finally {
      if (!firstCleaned)
        first.cleanup()
    }
  })

  it.each([
    '/onboarding/app?to=%2Fapp%2Fcom.blocked.app%2Fgetting-started%3FconflictResume%3D1',
    '/onboarding/app?to=%2Fapp%2Fcom.blocked.app%2Fgetting-started',
  ])('renders recovery instead of a spinner when reloading bounced pre_org setup at %s', async (reloadPath) => {
    const setupRecord = {
      version: 6,
      profile_completed_at: '2026-12-14T12:00:00Z',
      flow: 'pre_org',
      status: 'in_progress',
      step: 'setup',
      final_step: 'setup',
      setup_stage: 'cli',
      app_id: 'com.blocked.app',
      updated_at: '2026-12-14T12:01:00Z',
    }
    mocks.main.user = {
      ...mocks.main.user,
      onboarding: setupRecord,
    }

    const view = await mountRouteWithNoOrgGuard(reloadPath)
    try {
      await vi.waitFor(() => expect(view.container.querySelector('[data-test="onboarding-conflict-recovery"]')).not.toBeNull())
      expect(view.container.querySelector('[data-test="onboarding-conflict-recovery-retry"]')).not.toBeNull()
      expect(view.container.querySelector('.animate-spin')).toBeNull()
      expect(mocks.replaceUserOnboardingIfUnchanged).not.toHaveBeenCalled()
      expect(mocks.main.user.onboarding).toEqual(setupRecord)

      // Once an organization is available, Retry leaves onboarding without writing.
      mocks.organization.hasOrganizations = true
      mocks.organization.organizations = [{ gid: 'org-1', name: 'Demo Org' }]
      mocks.organization.currentOrganization = { gid: 'org-1', name: 'Demo Org' }
      const retryButton = view.container.querySelector('[data-test="onboarding-conflict-recovery-retry"]') as HTMLButtonElement
      retryButton.click()
      await vi.waitFor(() => expect(view.router.currentRoute.value.path).toBe('/app/com.blocked.app/getting-started'))
      expect(mocks.replaceUserOnboardingIfUnchanged).not.toHaveBeenCalled()
      expect(mocks.main.user.onboarding).toEqual(setupRecord)
    }
    finally {
      view.cleanup()
    }
  })

  it.each(['completed', 'abandoned'] as const)(
    'keeps recovery intact on reloaded bounced /apps conflict URL for %s onboarding',
    async (status) => {
      const terminalRecord = {
        version: 6,
        profile_completed_at: '2026-12-14T12:00:00Z',
        flow: 'pre_org',
        status,
        step: 'setup',
        final_step: 'setup',
        setup_stage: 'cli',
        app_id: 'com.terminal.app',
        ...(status === 'completed' ? { completed_at: '2026-12-14T12:02:00Z' } : {}),
        updated_at: '2026-12-14T12:02:00Z',
      }
      mocks.main.user = {
        ...mocks.main.user,
        onboarding: terminalRecord,
      }

      const view = await mountRouteWithNoOrgGuard('/onboarding/app?to=%2Fapps%3FconflictResume%3D1')
      try {
        await vi.waitFor(() => expect(view.container.querySelector('[data-test="onboarding-conflict-recovery"]')).not.toBeNull())
        expect(view.container.querySelector('.animate-spin')).toBeNull()
        expect(mocks.replaceUserOnboardingIfUnchanged).not.toHaveBeenCalled()
        expect(mocks.main.user.onboarding).toEqual(terminalRecord)
      }
      finally {
        view.cleanup()
      }
    },
  )

  it('allows users with no selectable organization to create a new organization from conflict recovery without overwriting the saved draft', async () => {
    const savedDetails = {
      version: 6,
      profile_completed_at: '2026-12-14T12:00:00Z',
      flow: 'existing_org',
      status: 'in_progress',
      step: 'details',
      app_name: 'Saved App',
      updated_at: '2026-12-14T12:01:00Z',
    }
    mocks.main.user = {
      ...mocks.main.user,
      onboarding: savedDetails,
    }

    const view = await mountRouteWithNoOrgGuard('/apps')
    try {
      await vi.waitFor(() => expect(view.container.querySelector('[data-test="onboarding-conflict-recovery"]')).not.toBeNull())
      expect(view.container.querySelector('.animate-spin')).toBeNull()
      const retryButton = view.container.querySelector('[data-test="onboarding-conflict-recovery-retry"]') as HTMLButtonElement
      const continueButton = view.container.querySelector('[data-test="onboarding-conflict-recovery-apps"]') as HTMLButtonElement
      const newOrgButton = view.container.querySelector('[data-test="onboarding-conflict-recovery-new-org"]') as HTMLButtonElement | null
      expect(newOrgButton).not.toBeNull()
      expect(mocks.replaceUserOnboardingIfUnchanged).not.toHaveBeenCalled()

      // While membership stays empty, Retry and Continue remain safely on recovery with zero writes.
      retryButton.click()
      await vi.waitFor(() => expect(view.router.currentRoute.value.fullPath).toContain('/app/new'))
      await vi.waitFor(() => expect(newOrgButton!.disabled).toBe(false))
      expect(view.container.querySelector('[data-test="onboarding-conflict-recovery"]')).not.toBeNull()
      continueButton.click()
      await vi.waitFor(() => expect(view.router.currentRoute.value.fullPath).toContain('/apps'))
      await vi.waitFor(() => expect(newOrgButton!.disabled).toBe(false))
      expect(view.container.querySelector('[data-test="onboarding-conflict-recovery"]')).not.toBeNull()
      expect(mocks.replaceUserOnboardingIfUnchanged).not.toHaveBeenCalled()

      // Query-only navigation reuses the mounted page and switches cleanly to the interactive wizard with zero passive writes.
      newOrgButton!.click()
      await vi.waitFor(() => expect(view.router.currentRoute.value.fullPath).toBe('/onboarding/app?new_org=1&mode=manual'))
      await vi.waitFor(() => expect(view.container.querySelector('[data-test="onboarding-intent-ota"]')).not.toBeNull())
      expect(view.container.querySelector('[data-test="onboarding-intent-builder"]')).not.toBeNull()
      expect(view.container.querySelector('[data-test="onboarding-conflict-recovery"]')).toBeNull()
      await new Promise(resolve => setTimeout(resolve, 600))
      expect(mocks.replaceUserOnboardingIfUnchanged).not.toHaveBeenCalled()
      expect(mocks.main.user.onboarding).toEqual(savedDetails)
    }
    finally {
      view.cleanup()
    }

    // Reloading /onboarding/app?new_org=1&mode=manual stays interactive with zero passive writes and saves explicit selection.
    const reloaded = await mountRouteWithNoOrgGuard('/onboarding/app?new_org=1&mode=manual')
    try {
      const builderOption = await vi.waitFor(() => {
        const el = reloaded.container.querySelector('[data-test="onboarding-intent-builder"]') as HTMLButtonElement | null
        expect(el).not.toBeNull()
        return el!
      })
      expect(mocks.replaceUserOnboardingIfUnchanged).not.toHaveBeenCalled()
      builderOption.click()
      await vi.waitFor(() => expect(mocks.replaceUserOnboardingIfUnchanged).toHaveBeenCalledTimes(1))
      expect(mocks.main.user.onboarding).toMatchObject({ flow: 'pre_org', step: 'intent', intent: 'builder' })
    }
    finally {
      reloaded.cleanup()
    }

    // When an organization IS selectable, recovery must not offer the create-new-organization escape button.
    mocks.organization.hasOrganizations = true
    mocks.organization.organizations = [{ gid: 'org-1', name: 'Demo Org' }]
    mocks.organization.currentOrganization = { gid: 'org-1', name: 'Demo Org' }
    mocks.replaceUserOnboardingIfUnchanged.mockClear()
    const setupRecord = {
      version: 6,
      profile_completed_at: '2026-12-14T12:00:00Z',
      flow: 'pre_org',
      status: 'in_progress',
      step: 'setup',
      final_step: 'setup',
      setup_stage: 'cli',
      app_id: 'com.blocked.app',
      updated_at: '2026-12-14T12:01:00Z',
    }
    mocks.main.user = { ...mocks.main.user, onboarding: setupRecord }
    const router = createRouter({
      history: createMemoryHistory(),
      routes: [
        { path: '/onboarding/app', component: OnboardingAppPage },
        { path: '/app/:appId/getting-started', component: { template: '<div data-test="getting-started-page" />' } },
      ],
    })
    router.beforeEach(to => to.path.startsWith('/app/') ? false : true)
    await router.push('/onboarding/app?conflictResume=1')
    await router.isReady()
    const container = document.createElement('div')
    document.body.appendChild(container)
    const app = createApp({ template: '<RouterView />' })
    app.config.warnHandler = () => undefined
    app.component('RouterView', RouterView)
    app.component('PageLoader', { template: '<div class="animate-spin" data-test="page-loader" />' })
    app.component('Spinner', { template: '<div class="animate-spin" data-test="spinner" />' })
    app.use(router)
    app.mount(container)
    try {
      await vi.waitFor(() => expect(container.querySelector('[data-test="onboarding-conflict-recovery"]')).not.toBeNull())
      expect(container.querySelector('[data-test="onboarding-conflict-recovery-new-org"]')).toBeNull()
      expect(mocks.replaceUserOnboardingIfUnchanged).not.toHaveBeenCalled()
    }
    finally {
      app.unmount()
      container.remove()
    }
  })

  it('preserves the untouched draft when logging out of the recovery-launched new-org wizard', async () => {
    const savedDetails = {
      version: 6,
      profile_completed_at: '2026-12-14T12:00:00Z',
      flow: 'existing_org',
      status: 'in_progress',
      step: 'details',
      app_name: 'Saved App',
      updated_at: '2026-12-14T12:01:00Z',
    }
    mocks.main.user = {
      ...mocks.main.user,
      onboarding: savedDetails,
    }

    const view = await mountRouteWithNoOrgGuard('/apps')
    try {
      const newOrgButton = await vi.waitFor(() => {
        const el = view.container.querySelector('[data-test="onboarding-conflict-recovery-new-org"]') as HTMLButtonElement | null
        expect(el).not.toBeNull()
        return el!
      })
      newOrgButton.click()
      await vi.waitFor(() => expect(view.container.querySelector('[data-test="onboarding-intent-builder"]')).not.toBeNull())
      await nextTick()
      expect(view.container.querySelector('[data-test="onboarding-frame-cancel"]')).toBeNull()

      const logoutButton = view.container.querySelector('[data-test="onboarding-frame-logout"]') as HTMLButtonElement
      logoutButton.click()
      await vi.waitFor(() => expect(view.router.currentRoute.value.path).toBe('/login'))
      expect(mocks.main.logout).toHaveBeenCalledTimes(1)
      expect(mocks.replaceUserOnboardingIfUnchanged).not.toHaveBeenCalled()
      expect(mocks.main.user.onboarding).toEqual(savedDetails)
    }
    finally {
      view.cleanup()
    }
  })

  it('flushes an explicitly selected intent when logging out before debounce completes', async () => {
    const savedDetails = {
      version: 6,
      profile_completed_at: '2026-12-14T12:00:00Z',
      flow: 'existing_org',
      status: 'in_progress',
      step: 'details',
      app_name: 'Saved App',
      updated_at: '2026-12-14T12:01:00Z',
    }
    mocks.main.user = {
      ...mocks.main.user,
      onboarding: savedDetails,
    }

    const view = await mountRouteWithNoOrgGuard('/apps')
    try {
      const newOrgButton = await vi.waitFor(() => {
        const el = view.container.querySelector('[data-test="onboarding-conflict-recovery-new-org"]') as HTMLButtonElement | null
        expect(el).not.toBeNull()
        return el!
      })
      newOrgButton.click()
      const builderOption = await vi.waitFor(() => {
        const el = view.container.querySelector('[data-test="onboarding-intent-builder"]') as HTMLButtonElement | null
        expect(el).not.toBeNull()
        return el!
      })
      builderOption.click()
      await nextTick()

      const logoutButton = view.container.querySelector('[data-test="onboarding-frame-logout"]') as HTMLButtonElement
      logoutButton.click()
      await vi.waitFor(() => expect(view.router.currentRoute.value.path).toBe('/login'))
      expect(mocks.main.logout).toHaveBeenCalledTimes(1)
      expect(mocks.replaceUserOnboardingIfUnchanged).toHaveBeenCalledTimes(1)
      expect(mocks.main.user.onboarding).toMatchObject({ flow: 'pre_org', step: 'intent', intent: 'builder' })
    }
    finally {
      view.cleanup()
    }
  })
})
