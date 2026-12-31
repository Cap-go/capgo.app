// @vitest-environment happy-dom
import type { App } from 'vue'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createApp, defineComponent, reactive } from 'vue'
import { createI18n } from 'vue-i18n'
import messages from '../messages/en.json'

const mocks = vi.hoisted(() => ({
  push: vi.fn(),
  replace: vi.fn(),
  openDialog: vi.fn(),
  onDialogDismiss: vi.fn(),
  lastButtonRole: '' as string,
  fallbackAppsQuery: vi.fn(),
  awaitInitialLoad: vi.fn<() => Promise<boolean>>(),
}))

const route = reactive<{ path: string, name: string, params: Record<string, string> }>({ path: '/more', name: '/more', params: {} })
const main = reactive<{ user: { id: string, created_at: string } | undefined, auth: { id: string, created_at: string } | undefined }>({ user: undefined, auth: undefined })
const org = { gid: 'org-1', role: 'super_admin', is_invite: false }
const apps: { app_id: string, need_onboarding: boolean, onboarding?: unknown }[] = []
const orgState = reactive({
  organizations: [org],
  currentList: true,
  appsCatalogLoading: false,
  appsCatalogError: null as string | null,
  appsCatalogVersion: 1,
})

vi.mock('vue-router', () => ({
  useRoute: () => route,
  useRouter: () => ({ push: mocks.push, replace: mocks.replace }),
}))
vi.mock('vue-sonner', () => ({ toast: { error: vi.fn(), success: vi.fn() } }))
vi.mock('@capacitor/core', () => ({ Capacitor: { isNativePlatform: () => true, getPlatform: () => 'ios' } }))
vi.mock('@capacitor/browser', () => ({ Browser: { open: vi.fn() } }))
vi.mock('~/services/console', () => ({
  isSpoofed: () => false,
  unspoofUser: vi.fn(),
  useConsole: () => ({
    from: () => ({
      select: () => ({
        eq: () => ({
          limit: () => mocks.fallbackAppsQuery(),
        }),
      }),
    }),
  }),
}))
vi.mock('~/services/logAs', () => ({ logAsUser: vi.fn() }))
vi.mock('~/stores/main', () => ({ useMainStore: () => main }))
vi.mock('~/stores/dialogv2', () => ({
  useDialogV2Store: () => ({
    openDialog: mocks.openDialog,
    onDialogDismiss: mocks.onDialogDismiss,
    get lastButtonRole() {
      return mocks.lastButtonRole
    },
  }),
}))
vi.mock('~/stores/organization', () => ({
  isPendingOrganizationInvite: (o: { is_invite?: boolean }) => !!o.is_invite,
  useOrganizationStore: () => ({
    get organizations() {
      return orgState.organizations
    },
    hasMultipleCurrentMemberships: () => orgState.currentList && orgState.organizations.filter(o => !o.is_invite).length > 1,
    currentOrganization: org,
    get appsCatalogLoading() {
      return orgState.appsCatalogLoading
    },
    get appsCatalogError() {
      return orgState.appsCatalogError
    },
    get appsCatalogVersion() {
      return orgState.appsCatalogVersion
    },
    awaitInitialLoad: mocks.awaitInitialLoad,
    getFreshOrgApps: () => (orgState.appsCatalogLoading ? undefined : apps),
    getAppByAppId: (id: string) => apps.find(app => app.app_id === id),
    getAppsByOrgId: () => apps,
  }),
}))

interface AppNavigation {
  openTab: (tab: { label: string, key: string }, options?: { replace: boolean }) => Promise<unknown>
  cancelPendingNavigation: () => void
}
// The composable imports SVG components, which the backend typecheck (it covers tests/) cannot resolve.
const appNavigationModule = '../src/composables/useAppNavigation.ts'
const { useAppNavigation } = await import(/* @vite-ignore */ appNavigationModule) as { useAppNavigation: () => AppNavigation }
const { canExploreOnboardingDashboard } = await import('../src/utils/onboardingRedirect.ts')

let app: App | undefined
function setup() {
  let nav!: AppNavigation
  app = createApp(defineComponent({
    setup() {
      nav = useAppNavigation()
      return () => null
    },
  }))
  app.use(createI18n({ legacy: false, locale: 'en', messages: { en: messages } }))
  app.mount(document.createElement('div'))
  return nav
}

describe('openTab during app setup', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    localStorage.clear()
    sessionStorage.clear()
    route.path = '/more'
    route.name = '/more'
    route.params = {}
    const newUser = { id: `user-${Math.random()}`, created_at: '2026-11-01T00:00:00.000Z' }
    main.user = newUser
    main.auth = newUser
    apps.splice(0, apps.length, { app_id: 'com.example.app', need_onboarding: true })
    orgState.appsCatalogLoading = false
    orgState.appsCatalogError = null
    orgState.appsCatalogVersion = 1
    orgState.organizations = [org]
    orgState.currentList = true
    mocks.awaitInitialLoad.mockResolvedValue(true)
    mocks.fallbackAppsQuery.mockResolvedValue({ data: [], error: null })
    mocks.onDialogDismiss.mockResolvedValue(false)
    mocks.lastButtonRole = 'secondary'
  })

  afterEach(() => {
    app?.unmount()
    app = undefined
  })

  it('opens API keys from More without granting dashboard exploration', async () => {
    const nav = setup()
    await nav.openTab({ label: 'api-keys', key: '/apikeys' })
    expect(mocks.push).toHaveBeenCalledWith('/apikeys')
    expect(mocks.openDialog).not.toHaveBeenCalled()
    expect(canExploreOnboardingDashboard(main.auth!.id)).toBe(false)
  })

  it('asks before leaving setup for Dashboard from API keys, and resumes setup on "Continue setup"', async () => {
    const nav = setup()
    await nav.openTab({ label: 'api-keys', key: '/apikeys' })
    route.path = '/apikeys'
    route.name = '/apikeys'

    await nav.openTab({ label: 'dashboard', key: '/dashboard' })

    expect(mocks.openDialog).toHaveBeenCalledTimes(1)
    expect(mocks.push).toHaveBeenLastCalledWith('/app/com.example.app/getting-started')
    expect(canExploreOnboardingDashboard(main.auth!.id)).toBe(false)
  })

  it('grants exploration only when the user picks "Explore dashboard"', async () => {
    mocks.lastButtonRole = 'primary'
    const nav = setup()
    await nav.openTab({ label: 'dashboard', key: '/dashboard' })

    expect(mocks.openDialog).toHaveBeenCalledTimes(1)
    expect(mocks.push).toHaveBeenLastCalledWith('/dashboard')
    expect(canExploreOnboardingDashboard(main.auth!.id)).toBe(true)
  })

  it('does not ask users the setup redirect does not apply to', async () => {
    main.user = { id: 'old-user', created_at: '2024-01-01T00:00:00.000Z' }
    main.auth = main.user
    const nav = setup()
    await nav.openTab({ label: 'dashboard', key: '/dashboard' })

    expect(mocks.openDialog).not.toHaveBeenCalled()
    expect(mocks.push).toHaveBeenLastCalledWith('/dashboard')
  })

  it.each([false, true])('skips a stalled catalog for two current memberships (replace: %s)', async (replace) => {
    orgState.organizations.push({ ...org, gid: 'org-2' })
    orgState.appsCatalogLoading = true
    const nav = setup()
    const pending = nav.openTab({ label: 'dashboard', key: '/dashboard' }, { replace })
    expect(mocks.awaitInitialLoad).not.toHaveBeenCalled()
    await pending
    expect(replace ? mocks.replace : mocks.push).toHaveBeenCalledWith('/dashboard')
    expect(mocks.openDialog).not.toHaveBeenCalled()
    expect(mocks.fallbackAppsQuery).not.toHaveBeenCalled()
    expect(canExploreOnboardingDashboard(main.auth!.id)).toBe(false)
  })

  it('still asks before leaving an active setup in a second organization', async () => {
    route.name = '/app/[app].getting-started'
    route.params = { app: 'com.example.app' }
    orgState.organizations.push({ ...org, gid: 'org-2' })
    orgState.appsCatalogLoading = true
    await setup().openTab({ label: 'dashboard', key: '/dashboard' })
    expect(mocks.openDialog).toHaveBeenCalledOnce()
    expect(mocks.push).toHaveBeenCalledWith('/app/com.example.app/getting-started')
  })

  it.each(['unknown', 'invite', 'refresh'])('checks memberships again after the catalog settles (%s)', async (state) => {
    orgState.organizations = state === 'unknown' ? [] : [org, { ...org, gid: 'org-2', is_invite: state === 'invite' }]
    orgState.currentList = state !== 'refresh'
    orgState.appsCatalogLoading = true
    const pending = setup().openTab({ label: 'dashboard', key: '/dashboard' })
    expect(mocks.awaitInitialLoad).toHaveBeenCalledOnce()
    orgState.organizations = [org]
    orgState.appsCatalogLoading = false
    await pending
    expect(mocks.openDialog).toHaveBeenCalledOnce()
    expect(mocks.push).toHaveBeenCalledWith('/app/com.example.app/getting-started')
  })

  it('lets a newer tab selection supersede a multi-org Dashboard click', async () => {
    orgState.organizations.push({ ...org, gid: 'org-2' })
    orgState.appsCatalogLoading = true
    const nav = setup()
    const pending = nav.openTab({ label: 'dashboard', key: '/dashboard' })
    await nav.openTab({ label: 'api-keys', key: '/apikeys' })
    await pending
    expect(mocks.push).toHaveBeenCalledOnce()
    expect(mocks.push).toHaveBeenCalledWith('/apikeys')
  })

  it('waits for an in-flight app catalog before deciding Dashboard confirmation, while API keys does not wait', async () => {
    apps.splice(0, apps.length)
    orgState.appsCatalogLoading = true
    const nav = setup()

    // API keys navigates immediately without waiting for the app catalog.
    await nav.openTab({ label: 'api-keys', key: '/apikeys' })
    expect(mocks.push).toHaveBeenCalledWith('/apikeys')
    expect(mocks.openDialog).not.toHaveBeenCalled()

    // Dashboard waits for the catalog to finish loading before deciding confirmation.
    const pendingDashboard = nav.openTab({ label: 'dashboard', key: '/dashboard' })
    await Promise.resolve()
    expect(mocks.openDialog).not.toHaveBeenCalled()
    expect(mocks.push).toHaveBeenCalledTimes(1)

    apps.push({ app_id: 'com.example.app', need_onboarding: true })
    orgState.appsCatalogLoading = false
    orgState.appsCatalogVersion += 1
    await pendingDashboard

    expect(mocks.openDialog).toHaveBeenCalledTimes(1)
    expect(mocks.push).toHaveBeenLastCalledWith('/app/com.example.app/getting-started')
    expect(canExploreOnboardingDashboard(main.auth!.id)).toBe(false)
  })

  it('discards a pending Dashboard confirmation when another destination is selected before the catalog resolves', async () => {
    apps.splice(0, apps.length)
    orgState.appsCatalogLoading = true
    const nav = setup()

    const pendingDashboard = nav.openTab({ label: 'dashboard', key: '/dashboard' })
    await Promise.resolve()

    // User switches to API keys while Dashboard is still waiting for the app catalog.
    await nav.openTab({ label: 'api-keys', key: '/apikeys' })
    expect(mocks.push).toHaveBeenCalledTimes(1)
    expect(mocks.push).toHaveBeenLastCalledWith('/apikeys')

    // Catalog later resolves with a pending onboarding app; stale Dashboard must not open its dialog or navigate.
    apps.push({ app_id: 'com.example.app', need_onboarding: true })
    orgState.appsCatalogLoading = false
    orgState.appsCatalogVersion += 1
    await pendingDashboard

    expect(mocks.openDialog).not.toHaveBeenCalled()
    expect(mocks.push).toHaveBeenCalledTimes(1)
    expect(mocks.push).toHaveBeenLastCalledWith('/apikeys')
  })

  it('discards a pending Dashboard confirmation when cancelPendingNavigation is called (e.g. native Back)', async () => {
    apps.splice(0, apps.length)
    orgState.appsCatalogLoading = true
    const nav = setup()

    const pendingDashboard = nav.openTab({ label: 'dashboard', key: '/dashboard' })
    await Promise.resolve()

    nav.cancelPendingNavigation()

    apps.push({ app_id: 'com.example.app', need_onboarding: true })
    orgState.appsCatalogLoading = false
    orgState.appsCatalogVersion += 1
    await pendingDashboard

    expect(mocks.openDialog).not.toHaveBeenCalled()
    expect(mocks.push).not.toHaveBeenCalled()
  })

  it('keeps Dashboard active when an earlier navigation finishes during the Dashboard catalog wait', async () => {
    apps.splice(0, apps.length)
    orgState.appsCatalogLoading = true
    let resolveApiKeysPush!: () => void
    mocks.push.mockImplementationOnce(() => new Promise<void>((resolve) => {
      resolveApiKeysPush = () => {
        route.path = '/apikeys'
        route.name = '/apikeys'
        resolve()
      }
    }))
    const nav = setup()

    // Select API keys first, then Dashboard before API keys commits its route change.
    const earlierApiKeys = nav.openTab({ label: 'api-keys', key: '/apikeys' })
    const pendingDashboard = nav.openTab({ label: 'dashboard', key: '/dashboard' })
    await Promise.resolve()

    // Earlier API keys navigation completes while Dashboard is still awaiting the catalog.
    resolveApiKeysPush()
    await earlierApiKeys

    // Catalog resolves with a pending onboarding app; Dashboard is still the latest intent.
    apps.push({ app_id: 'com.example.app', need_onboarding: true })
    orgState.appsCatalogLoading = false
    orgState.appsCatalogVersion += 1
    await pendingDashboard

    expect(mocks.openDialog).toHaveBeenCalledTimes(1)
    expect(mocks.push).toHaveBeenLastCalledWith('/app/com.example.app/getting-started')
    expect(canExploreOnboardingDashboard(main.auth!.id)).toBe(false)
  })

  it('does not hang when a cold catalog failure leaves awaitInitialLoad unsettled, and falls back to querying apps', async () => {
    apps.splice(0, apps.length)
    orgState.appsCatalogLoading = true
    mocks.awaitInitialLoad.mockReturnValue(new Promise<boolean>(() => {}))
    mocks.fallbackAppsQuery.mockResolvedValue({
      data: [{ app_id: 'com.example.app', need_onboarding: true, onboarding: null }],
      error: null,
    })
    const nav = setup()

    const pendingDashboard = nav.openTab({ label: 'dashboard', key: '/dashboard' })
    await Promise.resolve()
    // Simulate a failed cold catalog load that sets appsCatalogError without settling initialLoad.
    orgState.appsCatalogError = 'Failed to load organization apps'
    orgState.appsCatalogLoading = false
    await pendingDashboard

    expect(mocks.fallbackAppsQuery).toHaveBeenCalledTimes(1)
    expect(mocks.openDialog).toHaveBeenCalledTimes(1)
    expect(mocks.push).toHaveBeenLastCalledWith('/app/com.example.app/getting-started')
    expect(canExploreOnboardingDashboard(main.auth!.id)).toBe(false)
  })

  it('bounds a stalled fallback apps query so Dashboard navigation never hangs indefinitely', async () => {
    vi.useFakeTimers()
    try {
      apps.splice(0, apps.length)
      orgState.appsCatalogLoading = false
      orgState.appsCatalogError = 'Failed to load organization apps'
      mocks.fallbackAppsQuery.mockReturnValue(new Promise(() => {}))
      const nav = setup()

      const pendingDashboard = nav.openTab({ label: 'dashboard', key: '/dashboard' })
      await vi.advanceTimersByTimeAsync(5000)
      await pendingDashboard

      expect(mocks.fallbackAppsQuery).toHaveBeenCalledTimes(1)
      expect(mocks.openDialog).not.toHaveBeenCalled()
      expect(mocks.push).toHaveBeenLastCalledWith('/dashboard')
    }
    finally {
      vi.useRealTimers()
    }
  })
})
