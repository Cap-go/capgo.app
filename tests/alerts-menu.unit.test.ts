// @vitest-environment happy-dom

import type { App } from 'vue'
import { createPinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createApp, defineComponent, h, nextTick, reactive } from 'vue'
import { createI18n } from 'vue-i18n'
import AlertsMenu from '../src/components/dashboard/AlertsMenu.vue'
import { useDismissedAlertsStore } from '../src/stores/dismissedAlerts'

const mocks = vi.hoisted(() => ({
  refreshDeployment: vi.fn(),
  refreshCompatibility: vi.fn(),
  dismissDeployment: vi.fn(),
  dismissCompatibility: vi.fn(),
  dismissRelease: vi.fn(),
  loadOrgProblemOccurrences: vi.fn<typeof import('~/services/compatibilityEvents').loadOrgProblemOccurrences>(async () => []),
  realLoadOrgProblemOccurrences: undefined as undefined | typeof import('~/services/compatibilityEvents').loadOrgProblemOccurrences,
  realClearOrgProblemOccurrencesCache: undefined as undefined | typeof import('~/services/compatibilityEvents').clearOrgProblemOccurrencesCache,
  realAcknowledgeCompatibilityEvents: undefined as undefined | typeof import('~/services/compatibilityEvents').acknowledgeCompatibilityEvents,
  consoleClient: {} as any,
  routerPush: vi.fn(),
  route: { path: '/app/com.example.app/bundles/new', fullPath: '/app/com.example.app/bundles/new' },
}))

const reactiveRoute = reactive(mocks.route)
const mainStore = reactive({
  auth: { id: 'user-1' } as { id: string } | undefined,
  authGeneration: 1,
  user: undefined,
})

vi.mock('vue-router', () => ({
  useRoute: () => reactiveRoute,
  useRouter: () => ({ push: mocks.routerPush }),
}))

vi.mock('~/stores/main', () => ({
  useMainStore: () => mainStore,
}))

vi.mock('~/services/console', () => ({
  useConsole: () => mocks.consoleClient,
}))

vi.mock('~/services/compatibilityEvents', async (importOriginal) => {
  const actual = await importOriginal<typeof import('~/services/compatibilityEvents')>()
  mocks.realLoadOrgProblemOccurrences = actual.loadOrgProblemOccurrences
  mocks.realClearOrgProblemOccurrencesCache = actual.clearOrgProblemOccurrencesCache
  mocks.realAcknowledgeCompatibilityEvents = actual.acknowledgeCompatibilityEvents
  return {
    isSameOccurrence: actual.isSameOccurrence,
    loadOrgProblemOccurrences: mocks.loadOrgProblemOccurrences,
  }
})

vi.mock('~/components/dashboard/DeploymentBanner.vue', () => ({
  default: defineComponent({
    name: 'DeploymentBanner',
    props: { appId: { type: String, required: true } },
    emits: ['openDialog', 'deployed'],
    setup(_props, { emit, expose }) {
      expose({ refresh: mocks.refreshDeployment, dismiss: mocks.dismissDeployment })
      return () => h('button', {
        'type': 'button',
        'data-test': 'stub-deployment-banner',
        'onClick': () => emit('openDialog'),
      }, 'Deploy alert')
    },
  }),
}))

vi.mock('~/components/dashboard/CompatibilityBanner.vue', () => ({
  default: defineComponent({
    name: 'CompatibilityBanner',
    props: {
      appId: { type: String, required: true },
      preloadedCount: { type: Number, default: undefined },
      preloadedOccurrenceIds: { type: Array, default: undefined },
      appName: { type: String, default: undefined },
      appIconUrl: { type: String, default: null },
      appAcronym: { type: String, default: undefined },
    },
    emits: ['navigate'],
    setup(props, { emit, expose }) {
      expose({ refresh: mocks.refreshCompatibility, dismiss: mocks.dismissCompatibility })
      return () => h('button', {
        'type': 'button',
        'data-test': 'stub-compatibility-banner',
        'data-app-id': props.appId,
        'data-preloaded-count': props.preloadedCount,
        'onClick': () => {
          emit('navigate')
          mocks.routerPush(`/app/${encodeURIComponent(props.appId)}/observe/compatibility`)
        },
      }, props.appName ? `${props.appName} (${props.preloadedCount})` : 'Compat alert')
    },
  }),
}))

vi.mock('~/components/dashboard/ReleaseBanner.vue', () => ({
  default: defineComponent({
    name: 'ReleaseBanner',
    props: {
      appId: { type: String, required: true },
      release: { type: Object, default: null },
      adoptionPercent: { type: Number, default: null },
      rollout: { type: Object, default: null },
    },
    setup(_props, { expose }) {
      expose({ dismiss: mocks.dismissRelease })
      return () => null
    },
  }),
}))

vi.mock('~/services/imageCache', () => ({
  getCachedImageSrc: (url: string) => url,
}))

let mountedApp: App | undefined
let container: HTMLDivElement

beforeEach(() => {
  vi.clearAllMocks()
  mocks.loadOrgProblemOccurrences.mockReset()
  mocks.loadOrgProblemOccurrences.mockResolvedValue([])
  mocks.realClearOrgProblemOccurrencesCache?.()
  mocks.consoleClient = {}
  mainStore.auth = { id: 'user-1' }
  mainStore.authGeneration = 1
  localStorage.clear()
  reactiveRoute.path = '/app/com.example.app/bundles/new'
  reactiveRoute.fullPath = '/app/com.example.app/bundles/new'
  container = document.createElement('div')
  document.body.appendChild(container)
})

afterEach(() => {
  mountedApp?.unmount()
  mountedApp = undefined
  container.remove()
  document.body.innerHTML = ''
  vi.restoreAllMocks()
})

function unmountAlertsMenu() {
  mountedApp?.unmount()
  mountedApp = undefined
}

async function mountAlertsMenu(props: Record<string, unknown> = {}) {
  mountedApp = createApp(AlertsMenu, {
    appId: 'com.example.app',
    appName: 'Example App',
    release: null,
    adoptionPercent: null,
    ...props,
  })
  mountedApp.use(createPinia())
  mountedApp.use(createI18n({
    legacy: false,
    locale: 'en',
    missingWarn: false,
    fallbackWarn: false,
    messages: {
      en: {
        'notifications': 'Notifications',
        'no-notifications': 'No notifications',
        'loading': 'Loading',
        'retry': 'Retry',
        'clear-all-notifications': 'Clear all',
        'error-loading-data': 'Error loading data',
        'compatibility-unresolved-banner': 'You have {count} unresolved compatibility event(s).',
        'compatibility-view-details': 'View details',
      },
    },
  }))
  mountedApp.mount(container)
  await nextTick()
}

describe('AlertsMenu refresh behavior', () => {
  it('refreshes deployment and compatibility alerts on same-app navigation and when opening the menu', async () => {
    await mountAlertsMenu()

    expect(mocks.refreshDeployment).not.toHaveBeenCalled()
    expect(mocks.refreshCompatibility).not.toHaveBeenCalled()

    // Navigate from upload page back to app overview for the same app.
    reactiveRoute.path = '/app/com.example.app'
    reactiveRoute.fullPath = '/app/com.example.app'
    await nextTick()

    expect(mocks.refreshDeployment).toHaveBeenCalledTimes(1)
    expect(mocks.refreshCompatibility).toHaveBeenCalledTimes(1)

    // Opening the menu triggers another background refresh.
    const toggle = container.querySelector<HTMLButtonElement>('[data-testid="alerts-menu-toggle"]')!
    toggle.click()
    await nextTick()

    expect(mocks.refreshDeployment).toHaveBeenCalledTimes(2)
    expect(mocks.refreshCompatibility).toHaveBeenCalledTimes(2)

    // Panel stays below DialogV2 (z-50) and closes when DeploymentBanner opens a dialog.
    const panel = document.body.querySelector<HTMLElement>('[data-testid="alerts-menu-panel"]')!
    expect(panel.className).toContain('z-40')
    expect(panel.style.display).not.toBe('none')

    const deployStub = document.body.querySelector<HTMLButtonElement>('[data-test="stub-deployment-banner"]')!
    deployStub.focus()
    deployStub.click()
    await nextTick()
    expect(panel.style.display).toBe('none')
    expect(document.activeElement).toBe(toggle)
  })

  it('stays visible on org-wide pages and renders org alerts or empty state', async () => {
    reactiveRoute.path = '/apps'
    reactiveRoute.fullPath = '/apps'
    mocks.loadOrgProblemOccurrences.mockResolvedValueOnce([
      { appId: 'com.example.alpha', count: 2, latestAt: '2026-12-10T10:00:00Z', occurrenceIds: ['1', '2'] },
    ])

    await mountAlertsMenu({
      appId: '',
      appName: '',
      organizationName: 'Acme Studio',
      organizationApps: [
        { app_id: 'com.example.alpha', name: 'Alpha Wallet', icon_url: null },
        { app_id: 'com.example.beta', name: 'Beta Maps', icon_url: null },
      ],
    })
    await Promise.resolve()
    await nextTick()

    const toggle = container.querySelector<HTMLButtonElement>('[data-testid="alerts-menu-toggle"]')!
    expect(toggle).toBeTruthy()
    expect(toggle.style.display).not.toBe('none')
    expect(container.querySelector('[data-testid="alerts-menu-badge"]')?.textContent?.trim()).toBe('1')

    mocks.loadOrgProblemOccurrences.mockResolvedValueOnce([
      { appId: 'com.example.alpha', count: 2, latestAt: '2026-12-10T10:00:00Z', occurrenceIds: ['1', '2'] },
    ])
    toggle.click()
    await Promise.resolve()
    await nextTick()

    const alertRow = document.body.querySelector<HTMLButtonElement>('[data-testid="alerts-menu-org-list"] [data-test="stub-compatibility-banner"]')!
    expect(alertRow).toBeTruthy()
    expect(alertRow.textContent).toContain('Alpha Wallet (2)')
    expect(alertRow.dataset.appId).toBe('com.example.alpha')
    expect(alertRow.dataset.preloadedCount).toBe('2')
    alertRow.click()
    await nextTick()
    expect(mocks.routerPush).toHaveBeenCalledWith('/app/com.example.alpha/observe/compatibility')
    expect(document.body.querySelector<HTMLElement>('[data-testid="alerts-menu-panel"]')?.style.display).toBe('none')
  })

  it('shows empty state when there are no org-wide notifications', async () => {
    reactiveRoute.path = '/apps'
    reactiveRoute.fullPath = '/apps'
    mocks.loadOrgProblemOccurrences.mockResolvedValue([])

    await mountAlertsMenu({
      appId: '',
      appName: '',
      organizationName: 'Acme Studio',
      organizationApps: [{ app_id: 'com.example.alpha', name: 'Alpha Wallet', icon_url: null }],
    })
    await Promise.resolve()
    await nextTick()

    const toggle = container.querySelector<HTMLButtonElement>('[data-testid="alerts-menu-toggle"]')!
    expect(toggle.style.display).not.toBe('none')
    expect(container.querySelector('[data-testid="alerts-menu-badge"]')).toBeNull()

    toggle.click()
    await Promise.resolve()
    await nextTick()

    const empty = document.body.querySelector('[data-testid="alerts-menu-empty"]')
    expect(empty?.textContent).toContain('No notifications')
  })

  it('shows loading state while pending and separates lookup errors with retry from empty results', async () => {
    reactiveRoute.path = '/apps'
    reactiveRoute.fullPath = '/apps'
    let resolvePending: (value: { appId: string, count: number, latestAt: string, occurrenceIds: string[] }[]) => void = () => {}
    mocks.loadOrgProblemOccurrences.mockImplementationOnce(() => new Promise((resolve) => {
      resolvePending = resolve
    }))

    await mountAlertsMenu({
      appId: '',
      appName: '',
      organizationName: 'Acme Studio',
      organizationApps: [{ app_id: 'com.example.alpha', name: 'Alpha Wallet', icon_url: null }],
    })
    await nextTick()

    const toggle = container.querySelector<HTMLButtonElement>('[data-testid="alerts-menu-toggle"]')!
    // Opening while initial load is in flight shows loading state, not "No notifications".
    mocks.loadOrgProblemOccurrences.mockImplementationOnce(() => new Promise((resolve) => {
      resolvePending = resolve
    }))
    toggle.click()
    await nextTick()
    expect(document.body.querySelector('[data-testid="alerts-menu-loading"]')).toBeTruthy()
    expect(document.body.querySelector('[data-testid="alerts-menu-empty"]')).toBeNull()

    // Resolve with one alert.
    resolvePending([{ appId: 'com.example.alpha', count: 1, latestAt: '2026-12-10T10:00:00Z', occurrenceIds: ['1'] }])
    await Promise.resolve()
    await nextTick()
    expect(document.body.querySelector('[data-testid="alerts-menu-org-list"]')).toBeTruthy()

    // Close and reopen when lookup fails: preserves existing alerts and shows retry error state.
    toggle.click()
    await nextTick()
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    mocks.loadOrgProblemOccurrences.mockRejectedValueOnce(new Error('network error'))
    toggle.click()
    await Promise.resolve()
    await nextTick()
    await Promise.resolve()
    await nextTick()

    expect(document.body.querySelector('[data-testid="alerts-menu-org-list"]')).toBeTruthy()
    expect(document.body.querySelector('[data-testid="alerts-menu-error"]')).toBeTruthy()
    expect(document.body.querySelector('[data-testid="alerts-menu-empty"]')).toBeNull()

    // Clicking retry clears the error immediately while pending and reloads.
    let resolveRetry: (value: { appId: string, count: number, latestAt: string, occurrenceIds: string[] }[]) => void = () => {}
    mocks.loadOrgProblemOccurrences.mockImplementationOnce(() => new Promise((resolve) => {
      resolveRetry = resolve
    }))
    document.body.querySelector<HTMLButtonElement>('[data-testid="alerts-menu-retry"]')!.click()
    await nextTick()
    expect(document.body.querySelector('[data-testid="alerts-menu-error"]')).toBeNull()
    expect(document.body.querySelector('[data-testid="alerts-menu-org-list"]')).toBeTruthy()
    expect(document.body.querySelector('[data-testid="alerts-menu-loading"]')).toBeTruthy()

    resolveRetry([])
    await Promise.resolve()
    await nextTick()
    await Promise.resolve()
    await nextTick()

    expect(document.body.querySelector('[data-testid="alerts-menu-error"]')).toBeNull()
    expect(document.body.querySelector('[data-testid="alerts-menu-empty"]')).toBeTruthy()
    errorSpy.mockRestore()
  })

  it('persists all app banner dismissals from one snapshot when clearing from the header', async () => {
    await mountAlertsMenu()

    container.querySelector<HTMLButtonElement>('[data-testid="alerts-menu-toggle"]')!.click()
    await nextTick()

    const store = useDismissedAlertsStore()
    const key = 'capgo-dismissed-alerts-v3'
    const app = 'com.example.app'
    const deployed = '2026-12-10T10:00:00Z'
    // Another tab cleared an older occurrence after this menu mounted.
    localStorage.setItem(key, JSON.stringify({ 'user-1': { 'compat:com.example.app': '["old"]', 'deploy:other': deployed } }))
    mocks.dismissCompatibility.mockImplementationOnce(() => store.dismissCompat(app, ['new']))
    mocks.dismissDeployment.mockImplementationOnce(() => store.dismiss(store.deployKey(app), deployed))
    mocks.dismissRelease.mockImplementationOnce(() => store.dismiss(store.releaseKey(app, '1', '1.0'), `1.0|1|${deployed}`))

    const clearAll = document.body.querySelector<HTMLButtonElement>('[data-testid="alerts-menu-clear-all"]')!
    expect(clearAll.textContent?.trim()).toBe('Clear all')
    clearAll.click()
    await nextTick()

    expect(mocks.dismissCompatibility).toHaveBeenCalledTimes(1)
    expect(mocks.dismissDeployment).toHaveBeenCalledTimes(1)
    expect(mocks.dismissRelease).toHaveBeenCalledTimes(1)
    expect(JSON.parse(localStorage.getItem(key)!)['user-1']).toEqual({
      'compat:com.example.app': '["new","old"]',
      'deploy:com.example.app': deployed,
      'release:com.example.app:1:1.0': `1.0|1|${deployed}`,
      'deploy:other': deployed,
    })
  })

  async function mountOrgMenu() {
    reactiveRoute.path = '/apps'
    reactiveRoute.fullPath = '/apps'
    await mountAlertsMenu({
      appId: '',
      appName: '',
      organizationName: 'Acme Studio',
      organizationApps: [{ app_id: 'com.example.alpha', name: 'Alpha Wallet', icon_url: null }],
    })
    await Promise.resolve()
    await nextTick()
    return container.querySelector<HTMLButtonElement>('[data-testid="alerts-menu-toggle"]')!
  }

  async function reopen(toggle: HTMLButtonElement) {
    toggle.click()
    await nextTick()
    toggle.click()
    await Promise.resolve()
    await nextTick()
  }

  it('persists every org alert on Clear all when the user already has a marker', async () => {
    const key = 'capgo-dismissed-alerts-v3'
    const existing = { 'deploy:com.example.other': '2026-12-01T10:00:00Z' }
    localStorage.setItem(key, JSON.stringify({ 'user-1': existing }))
    const alerts = [
      { appId: 'com.example.alpha', count: 1, latestAt: '2026-12-10T10:00:00Z', occurrenceIds: ['a@10000000'] },
      { appId: 'com.example.beta', count: 1, latestAt: '2026-12-10T09:00:00Z', occurrenceIds: ['b@20000000'] },
    ]
    mocks.loadOrgProblemOccurrences.mockResolvedValue(alerts)
    reactiveRoute.path = '/apps'
    reactiveRoute.fullPath = '/apps'
    await mountAlertsMenu({ appId: '', organizationApps: alerts.map(alert => ({ app_id: alert.appId })) })

    container.querySelector<HTMLButtonElement>('[data-testid="alerts-menu-toggle"]')!.click()
    await Promise.resolve()
    await nextTick()
    expect(document.body.querySelectorAll('[data-test="stub-compatibility-banner"]')).toHaveLength(2)

    document.body.querySelector<HTMLButtonElement>('[data-testid="alerts-menu-clear-all"]')!.click()
    await nextTick()

    expect(JSON.parse(localStorage.getItem(key)!)['user-1']).toEqual({
      ...existing,
      'compat:com.example.alpha': '["a@10000000"]',
      'compat:com.example.beta': '["b@20000000"]',
    })
    expect(document.body.querySelector('[data-testid="alerts-menu-empty"]')).toBeTruthy()
  })

  it('clears org-wide alerts until a newer event arrives', async () => {
    const alert = { appId: 'com.example.alpha', count: 2, latestAt: '2026-12-10T10:00:00Z', occurrenceIds: ['t@10000000', 't@11000000'] }
    mocks.loadOrgProblemOccurrences.mockResolvedValue([alert])
    const toggle = await mountOrgMenu()

    toggle.click()
    await Promise.resolve()
    await nextTick()
    expect(document.body.querySelector('[data-testid="alerts-menu-org-list"]')).toBeTruthy()

    document.body.querySelector<HTMLButtonElement>('[data-testid="alerts-menu-clear-all"]')!.click()
    await nextTick()

    expect(document.body.querySelector('[data-testid="alerts-menu-org-list"]')).toBeNull()
    expect(document.body.querySelector('[data-testid="alerts-menu-empty"]')).toBeTruthy()
    expect(document.body.querySelector('[data-testid="alerts-menu-clear-all"]')).toBeNull()
    expect(container.querySelector('[data-testid="alerts-menu-badge"]')).toBeNull()

    // Resolving a cleared occurrence does not bring back the other cleared one.
    mocks.loadOrgProblemOccurrences.mockResolvedValue([{ ...alert, count: 1, occurrenceIds: ['t@10000000'] }])
    await reopen(toggle)
    expect(document.body.querySelector('[data-testid="alerts-menu-org-list"]')).toBeNull()

    // A newer event shows the alert again.
    mocks.loadOrgProblemOccurrences.mockResolvedValue([{ ...alert, count: 3, latestAt: '2026-12-11T10:00:00Z', occurrenceIds: ['t@10000000', 't@11000000', 't@12000000'] }])
    await reopen(toggle)
    expect(document.body.querySelector('[data-testid="alerts-menu-org-list"]')?.textContent).toContain('Alpha Wallet (3)')
  })

  it('keeps a cleared occurrence hidden when some of its platform rows resolve', async () => {
    const alert = { appId: 'com.example.alpha', count: 1, latestAt: '2026-12-10T10:00:00Z', occurrenceIds: ['t@40000000'] }
    mocks.loadOrgProblemOccurrences.mockResolvedValue([alert])
    const toggle = await mountOrgMenu()

    toggle.click()
    await Promise.resolve()
    await nextTick()
    document.body.querySelector<HTMLButtonElement>('[data-testid="alerts-menu-clear-all"]')!.click()
    await nextTick()

    mocks.loadOrgProblemOccurrences.mockResolvedValue([{ ...alert, occurrenceIds: ['t@40001000'] }])
    await reopen(toggle)
    expect(document.body.querySelector('[data-testid="alerts-menu-org-list"]')).toBeNull()
  })

  it('keeps a cleared occurrence hidden when a refresh only sees a later platform row', async () => {
    const alert = { appId: 'com.example.alpha', count: 1, latestAt: '2026-12-10T10:00:00Z', occurrenceIds: ['t@40000000'] }
    mocks.loadOrgProblemOccurrences.mockResolvedValue([alert])
    const toggle = await mountOrgMenu()

    toggle.click()
    await Promise.resolve()
    await nextTick()
    document.body.querySelector<HTMLButtonElement>('[data-testid="alerts-menu-clear-all"]')!.click()
    await nextTick()

    mocks.loadOrgProblemOccurrences.mockResolvedValue([{ ...alert, occurrenceIds: ['t@40000000'] }])
    await reopen(toggle)
    expect(document.body.querySelector('[data-testid="alerts-menu-org-list"]')).toBeNull()

    mocks.loadOrgProblemOccurrences.mockResolvedValue([{ ...alert, occurrenceIds: ['t@40001000'] }])
    await reopen(toggle)
    expect(document.body.querySelector('[data-testid="alerts-menu-org-list"]')).toBeNull()
  })

  it('remembers earlier cleared occurrences after clearing a new one', async () => {
    const alert = { appId: 'com.example.alpha', count: 1, latestAt: '2026-12-10T10:00:00Z', occurrenceIds: ['t@10000000'] }
    mocks.loadOrgProblemOccurrences.mockResolvedValue([alert])
    const toggle = await mountOrgMenu()

    toggle.click()
    await Promise.resolve()
    await nextTick()
    document.body.querySelector<HTMLButtonElement>('[data-testid="alerts-menu-clear-all"]')!.click()
    await nextTick()

    mocks.loadOrgProblemOccurrences.mockResolvedValue([{ ...alert, occurrenceIds: ['t@20000000'] }])
    await reopen(toggle)
    document.body.querySelector<HTMLButtonElement>('[data-testid="alerts-menu-clear-all"]')!.click()
    await nextTick()

    mocks.loadOrgProblemOccurrences.mockResolvedValue([{ ...alert, occurrenceIds: ['t@10000000'] }])
    await reopen(toggle)
    expect(document.body.querySelector('[data-testid="alerts-menu-org-list"]')).toBeNull()
  })

  // Regression (found by model checking): clearing remembered only the newest
  // event time, so a problem older than it stayed hidden. That happens when a
  // channel strategy change turns an old expected event into a problem, or when
  // an event's transaction (created_at = start time) commits after the clear.
  it('shows a problem the user never cleared even when it is older than the cleared ones', async () => {
    const alert = { appId: 'com.example.alpha', count: 1, latestAt: '2026-12-10T10:00:00Z', occurrenceIds: ['t@20000000'] }
    mocks.loadOrgProblemOccurrences.mockResolvedValue([alert])
    const toggle = await mountOrgMenu()

    toggle.click()
    await Promise.resolve()
    await nextTick()
    document.body.querySelector<HTMLButtonElement>('[data-testid="alerts-menu-clear-all"]')!.click()
    await nextTick()
    expect(document.body.querySelector('[data-testid="alerts-menu-org-list"]')).toBeNull()

    // Occurrence 5 is older (created 2026-12-09) and was not a problem when cleared;
    // the newest event time is unchanged.
    mocks.loadOrgProblemOccurrences.mockResolvedValue([{ ...alert, count: 2, occurrenceIds: ['t@20000000', 't@5000000'] }])
    await reopen(toggle)
    expect(document.body.querySelector('[data-testid="alerts-menu-org-list"]')?.textContent).toContain('Alpha Wallet (2)')
  })

  it('passes authGeneration on passive loads and forces refresh on explicit open and retry', async () => {
    mainStore.authGeneration = 3
    mocks.loadOrgProblemOccurrences.mockResolvedValue([])
    const toggle = await mountOrgMenu()

    expect(mocks.loadOrgProblemOccurrences).toHaveBeenNthCalledWith(
      1,
      mocks.consoleClient,
      ['com.example.alpha'],
      { authGeneration: 3, force: false },
    )

    // Explicit menu open forces a refresh.
    toggle.click()
    await Promise.resolve()
    await nextTick()
    expect(mocks.loadOrgProblemOccurrences).toHaveBeenNthCalledWith(
      2,
      mocks.consoleClient,
      ['com.example.alpha'],
      { authGeneration: 3, force: true },
    )

    // Close and reopen with an error, then click retry -> also forces a refresh.
    toggle.click()
    await nextTick()
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    mocks.loadOrgProblemOccurrences.mockRejectedValueOnce(new Error('network'))
    toggle.click()
    await Promise.resolve()
    await nextTick()
    await Promise.resolve()
    await nextTick()

    mocks.loadOrgProblemOccurrences.mockResolvedValueOnce([])
    document.body.querySelector<HTMLButtonElement>('[data-testid="alerts-menu-retry"]')!.click()
    await Promise.resolve()
    await nextTick()
    expect(mocks.loadOrgProblemOccurrences).toHaveBeenLastCalledWith(
      mocks.consoleClient,
      ['com.example.alpha'],
      { authGeneration: 3, force: true },
    )
    errorSpy.mockRestore()
  })

  it('resets load sequence and displayed org alerts when authGeneration changes', async () => {
    let resolveStale!: (value: { appId: string, count: number, latestAt: string, occurrenceIds: string[] }[]) => void
    mocks.loadOrgProblemOccurrences
      .mockResolvedValueOnce([
        { appId: 'com.example.alpha', count: 2, latestAt: '2026-12-10T10:00:00Z', occurrenceIds: ['t@100'] },
      ])
      .mockImplementationOnce(() => new Promise((resolve) => {
        resolveStale = resolve
      }))
      .mockResolvedValueOnce([])

    const toggle = await mountOrgMenu()
    expect(container.querySelector('[data-testid="alerts-menu-badge"]')?.textContent?.trim()).toBe('1')

    // Start a pending gen-1 refresh on open.
    toggle.click()
    await nextTick()

    // Account switch increments authGeneration with the same app IDs.
    mainStore.authGeneration = 2
    await nextTick()

    // Displayed gen-1 alerts cleared immediately and gen-2 load started.
    expect(container.querySelector('[data-testid="alerts-menu-badge"]')).toBeNull()
    expect(document.body.querySelector('[data-testid="alerts-menu-org-list"]')).toBeNull()
    expect(mocks.loadOrgProblemOccurrences).toHaveBeenLastCalledWith(
      mocks.consoleClient,
      ['com.example.alpha'],
      { authGeneration: 2, force: false },
    )

    // Resolving the stale gen-1 request after the auth switch must not restore old alerts.
    resolveStale([
      { appId: 'com.example.alpha', count: 2, latestAt: '2026-12-10T10:00:00Z', occurrenceIds: ['t@100'] },
    ])
    await Promise.resolve()
    await nextTick()
    expect(container.querySelector('[data-testid="alerts-menu-badge"]')).toBeNull()
    expect(document.body.querySelector('[data-testid="alerts-menu-org-list"]')).toBeNull()
  })

  function makeSyntheticOrgClient(getRows: () => Record<string, unknown>[]) {
    let eventQueries = 0
    const rpc = vi.fn().mockResolvedValue({ data: null, error: null })
    const client = {
      rpc,
      from(table: string) {
        const query: any = {
          select: () => query,
          in: () => query,
          is: () => query,
          order: () => query,
          lt: () => query,
          limit: () => query,
          then: (resolve: (value: unknown) => unknown, reject: (reason: unknown) => unknown) => {
            if (table === 'compatibility_events') {
              eventQueries += 1
              return Promise.resolve({ data: getRows(), error: null }).then(resolve, reject)
            }
            if (table === 'channels')
              return Promise.resolve({ data: [{ id: 10, disable_auto_update: 'none' }], error: null }).then(resolve, reject)
            if (table === 'app_versions')
              return Promise.resolve({ data: [{ id: 200, min_update_version: null }], error: null }).then(resolve, reject)
            return Promise.resolve({ data: [], error: null }).then(resolve, reject)
          },
        }
        return query
      },
    }
    return { client, rpc, getEventQueries: () => eventQueries }
  }

  function makeOpenEventRow(id: number, appId = 'com.example.alpha') {
    return {
      id,
      app_id: appId,
      platform: 'ios',
      channel_id: 10,
      current_version_id: 200,
      current_version_name: '2.0.0',
      previous_version_id: 100,
      previous_version_name: '1.2.2',
      source: 'default_channel_version_changed',
      change_occurred_at: '2026-12-10T10:00:00.000Z',
      created_at: '2026-12-10T10:00:00.000Z',
      resolved_at: null,
    }
  }

  async function flushAsync() {
    await new Promise(resolve => setTimeout(resolve, 0))
    await nextTick()
  }

  it('uses 60s TTL for passive loads, forces refresh on explicit open, and invalidates on acknowledge with the real loader', async () => {
    let now = 5_000_000
    vi.spyOn(Date, 'now').mockImplementation(() => now)

    let rows = [makeOpenEventRow(1)]
    const { client, getEventQueries } = makeSyntheticOrgClient(() => rows)
    mocks.consoleClient = client
    mocks.loadOrgProblemOccurrences.mockImplementation((...args: Parameters<NonNullable<typeof mocks.realLoadOrgProblemOccurrences>>) =>
      mocks.realLoadOrgProblemOccurrences!(...args),
    )

    // Initial passive load queries once and renders badge count 1.
    await mountOrgMenu()
    await flushAsync()
    expect(getEventQueries()).toBe(1)
    expect(container.querySelector('[data-testid="alerts-menu-badge"]')?.textContent?.trim()).toBe('1')

    // Backend resolves the only event, and a passive remount happens within the 60s TTL -> uses cache (no extra query).
    rows = []
    now += 20_000
    unmountAlertsMenu()
    const toggle = await mountOrgMenu()
    await flushAsync()
    expect(getEventQueries()).toBe(1)
    expect(container.querySelector('[data-testid="alerts-menu-badge"]')?.textContent?.trim()).toBe('1')

    // Explicit menu open bypasses the 60s TTL and sees updated count 0.
    toggle.click()
    await flushAsync()
    expect(getEventQueries()).toBe(2)
    expect(container.querySelector('[data-testid="alerts-menu-badge"]')).toBeNull()
    expect(document.body.querySelector('[data-testid="alerts-menu-empty"]')).toBeTruthy()

    // Re-populate cache with a new event, then acknowledge it -> cache is invalidated so even a passive load sees 0.
    rows = [makeOpenEventRow(2)]
    toggle.click()
    await nextTick()
    toggle.click()
    await flushAsync()
    expect(getEventQueries()).toBe(3)
    expect(container.querySelector('[data-testid="alerts-menu-badge"]')?.textContent?.trim()).toBe('1')

    rows = []
    await mocks.realAcknowledgeCompatibilityEvents!(client as any, [2], 'Accepted native release')
    unmountAlertsMenu()
    await mountOrgMenu()
    await flushAsync()
    expect(getEventQueries()).toBe(4)
    expect(container.querySelector('[data-testid="alerts-menu-badge"]')).toBeNull()
  })

  it('isolates cached org alerts across authGeneration changes on the same singleton client and app IDs', async () => {
    let rows = [makeOpenEventRow(10)]
    const { client, getEventQueries } = makeSyntheticOrgClient(() => rows)
    mocks.consoleClient = client
    mocks.loadOrgProblemOccurrences.mockImplementation((...args: Parameters<NonNullable<typeof mocks.realLoadOrgProblemOccurrences>>) =>
      mocks.realLoadOrgProblemOccurrences!(...args),
    )

    // Account 1 loads and warms cache for com.example.alpha.
    mainStore.authGeneration = 1
    await mountOrgMenu()
    await flushAsync()
    expect(getEventQueries()).toBe(1)
    expect(container.querySelector('[data-testid="alerts-menu-badge"]')?.textContent?.trim()).toBe('1')

    // Account 2 signs in with the same singleton client and same app IDs; backend returns no alerts.
    rows = []
    mainStore.authGeneration = 2
    await flushAsync()
    expect(getEventQueries()).toBe(2)
    expect(container.querySelector('[data-testid="alerts-menu-badge"]')).toBeNull()
  })
})
