// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createApp, nextTick, ref } from 'vue'
import DashboardLayout from '../src/layouts/default.vue'
import { dismissSimulatorViewer, openNativeSimulator, simulatorViewer, simulatorVisible, toggleSimulatorViewer } from '../src/services/simulatorViewer'

const state = vi.hoisted(() => ({
  native: false,
  organizations: [] as { gid: string, app_count: number }[],
  indexedApps: [] as { app_id: string }[],
  freshApps: undefined as { app_id: string, need_onboarding: boolean, onboarding?: unknown }[] | undefined,
  route: { path: '/app/com.example.pending', params: { app: 'com.example.pending' } },
  app: { app_id: 'com.example.pending', need_onboarding: true },
  from: vi.fn(),
  eq: vi.fn(),
}))

vi.mock('@capacitor/core', () => ({ Capacitor: { isNativePlatform: () => state.native, getPlatform: () => state.native ? 'ios' : 'web' } }))
vi.mock('~/components/dashboard/SimulatorLayer.vue', () => ({ __esModule: true, default: { render: () => null } }))
vi.mock('vue-router', () => ({ useRoute: () => state.route }))
vi.mock('~/services/console', () => ({
  useConsole: () => ({ from: state.from }),
}))
vi.mock('~/stores/main', () => ({ useMainStore: () => ({ user: { id: 'example-user' } }) }))
vi.mock('~/stores/organization', () => ({
  isPendingOrganizationInvite: () => false,
  useOrganizationStore: () => ({
    get organizations() { return state.organizations },
    awaitInitialLoad: async () => undefined,
    getAppsByOrgId: () => state.indexedApps,
    getFreshOrgApps: () => state.freshApps,
  }),
}))
vi.mock('~/composables/useNativeChrome', () => ({
  get isNativeChromeEnabled() { return state.native },
  useNativeChrome: () => ({ goBack: vi.fn(), canGoBack: false, showBack: ref(false), isWebTabbarActive: ref(false) }),
}))
vi.mock('~/composables/useEdgeSwipeBack', () => ({ useEdgeSwipeBack: vi.fn() }))
vi.mock('~/composables/useRealtimeCLIFeed', () => ({ useRealtimeCLIFeed: vi.fn() }))
// The layout loads these with defineAsyncComponent, which reads `__esModule` on the module.
vi.mock('~/components/dashboard/OnboardingExploreBanner.vue', () => ({
  __esModule: true,
  default: { props: ['appId'], template: '<div data-test="explore-banner">{{ appId }}</div>' },
}))
vi.mock('~/components/dashboard/OnboardingExploreReminder.vue', () => ({ __esModule: true, default: { render: () => null } }))
vi.mock('~/components/dashboard/PastDueBanner.vue', () => ({ __esModule: true, default: { render: () => null } }))
vi.mock('~/components/dashboard/TrialCardPrompt.vue', () => ({ __esModule: true, default: { render: () => null } }))
vi.mock('~/components/dashboard/LegacyChannelSelfModal.vue', () => ({ __esModule: true, default: { render: () => null } }))
vi.mock('~/components/assistant/AssistantChat.vue', () => ({ __esModule: true, default: { render: () => null } }))
vi.mock('~/components/LogAsDialogField.vue', () => ({ default: { render: () => null } }))
vi.mock('~/components/Navbar.vue', () => ({ default: { render: () => null } }))
vi.mock('~/components/Sidebar.vue', () => ({ default: { render: () => null } }))

let mountedApp: ReturnType<typeof createApp> | undefined

afterEach(() => {
  mountedApp?.unmount()
  mountedApp = undefined
  document.body.innerHTML = ''
  localStorage.clear()
  state.native = false
  dismissSimulatorViewer()
  state.freshApps = undefined
  vi.clearAllMocks()
})

describe('dashboard exploration banner eligibility', () => {
  it.each([
    { scenario: 'first app created in this session', orgCount: 1, cachedCount: 0, indexedCount: 1, liveCount: 1, show: true },
    { scenario: 'one pending app after reload', orgCount: 1, cachedCount: 1, indexedCount: 1, liveCount: 1, show: true },
    { scenario: 'sole org app differs from the route app', orgCount: 1, cachedCount: 1, indexedCount: 1, liveCount: 1, routeAppId: 'com.example.different', show: false },
    { scenario: 'one remaining app after deletion with a stale index', orgCount: 1, cachedCount: 1, indexedCount: 2, liveCount: 1, show: true },
    { scenario: 'second app created in this session', orgCount: 1, cachedCount: 1, indexedCount: 2, liveCount: 2, show: false },
    { scenario: 'second app before the index refreshes', orgCount: 1, cachedCount: 1, indexedCount: 1, liveCount: 2, show: false },
    { scenario: 'no apps after deletion', orgCount: 1, cachedCount: 0, indexedCount: 1, liveCount: 0, show: false },
    { scenario: 'multiple organizations with a route app', orgCount: 2, cachedCount: 1, indexedCount: 1, liveCount: 1, show: false },
    { scenario: 'multiple apps with a route app', orgCount: 1, cachedCount: 2, indexedCount: 2, liveCount: 2, show: false },
    { scenario: 'org count includes an app absent from the index', orgCount: 1, cachedCount: 2, indexedCount: 1, liveCount: 2, show: false },
  ])('$scenario', async ({ orgCount, cachedCount, indexedCount, liveCount, routeAppId = state.app.app_id, show }) => {
    state.route = { path: `/app/${routeAppId}`, params: { app: routeAppId } }
    state.organizations = Array.from({ length: orgCount }, (_, i) => ({ gid: `example-org-${i}`, app_count: cachedCount }))
    state.indexedApps = Array.from({ length: indexedCount }, (_, i) => ({ app_id: `com.example.app${i}` }))
    const limit = vi.fn(async () => ({
      data: Array.from({ length: liveCount }, (_, i) => ({ ...state.app, app_id: i === 0 ? state.app.app_id : `com.example.other${i}` })),
      error: null,
    }))
    const query = {
      select: () => query,
      eq: state.eq.mockImplementation(() => query),
      limit,
    }
    state.from.mockReturnValue(query)

    const container = document.createElement('div')
    document.body.appendChild(container)
    mountedApp = createApp(DashboardLayout)
    mountedApp.component('RouterView', { render: () => null })
    mountedApp.mount(container)
    await new Promise(resolve => setTimeout(resolve, 0))
    await nextTick()

    expect(container.querySelector('[data-test="explore-banner"]')?.textContent ?? null).toBe(show ? state.app.app_id : null)
    const lookupExpected = orgCount === 1 && cachedCount <= 1
    expect(state.from).toHaveBeenCalledTimes(lookupExpected ? 1 : 0)
    if (lookupExpected) {
      expect(state.eq).toHaveBeenCalledWith('owner_org', 'example-org-0')
      expect(limit).toHaveBeenCalledWith(2)
    }
  })

  it('uses the organization store apps instead of querying the apps table', async () => {
    state.route = { path: `/app/${state.app.app_id}`, params: { app: state.app.app_id } }
    state.organizations = [{ gid: 'example-org-0', app_count: 1 }]
    state.freshApps = [{ ...state.app, onboarding: {} }]

    const container = document.createElement('div')
    document.body.appendChild(container)
    mountedApp = createApp(DashboardLayout)
    mountedApp.component('RouterView', { render: () => null })
    mountedApp.mount(container)
    await new Promise(resolve => setTimeout(resolve, 0))
    await nextTick()

    expect(container.querySelector('[data-test="explore-banner"]')?.textContent ?? null).toBe(state.app.app_id)
    expect(state.from).not.toHaveBeenCalled()
  })
})

it('releases native navigation when the dashboard unmounts for a preview and keeps the simulator available', async () => {
  state.native = true
  state.organizations = []
  mountedApp = createApp(DashboardLayout)
  mountedApp.component('RouterView', { render: () => null })
  mountedApp.mount(document.createElement('div'))
  openNativeSimulator('app', 'first', 'https://viewer.example.com/s/first/')
  await nextTick()
  openNativeSimulator('app', 'second', 'https://viewer.example.com/s/second/')
  await nextTick()
  expect(simulatorVisible.value).toBe(true)

  mountedApp.unmount()
  mountedApp = undefined
  expect(simulatorVisible.value).toBe(false)
  expect(simulatorViewer.value?.id).toBe('second')
  toggleSimulatorViewer()
  expect(simulatorVisible.value).toBe(true)
})
