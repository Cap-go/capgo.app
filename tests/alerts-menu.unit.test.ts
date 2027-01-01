// @vitest-environment happy-dom

import type { App } from 'vue'
import { createPinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createApp, defineComponent, h, nextTick, reactive } from 'vue'
import { createI18n } from 'vue-i18n'
import AlertsMenu from '../src/components/dashboard/AlertsMenu.vue'
import { SESSION_STORAGE_KEY } from '../src/services/consoleAuth'
import { createConsoleClient } from '../src/services/consoleClient'
import { useDismissedAlertsStore } from '../src/stores/dismissedAlerts'
import { fakeJwt } from './console-auth-fixtures'

const mocks = vi.hoisted(() => ({
  refreshDeployment: vi.fn(),
  refreshCompatibility: vi.fn(),
  dismissDeployment: vi.fn(),
  dismissCompatibility: vi.fn(),
  dismissRelease: vi.fn(),
  loadOrgProblemOccurrences: vi.fn<typeof import('~/services/compatibilityEvents').loadOrgProblemOccurrences>(async () => []),
  realLoadOrgProblemOccurrences: undefined as undefined | typeof import('~/services/compatibilityEvents').loadOrgProblemOccurrences,
  realClearOrgProblemOccurrencesCache: undefined as undefined | typeof import('~/services/compatibilityEvents').clearOrgProblemOccurrencesCache,
  consoleClient: {} as any,
  routerPush: vi.fn(),
  route: { path: '/app/com.example.app/bundles/new', fullPath: '/app/com.example.app/bundles/new' },
}))

const reactiveRoute = reactive(mocks.route)

vi.mock('vue-router', () => ({
  useRoute: () => reactiveRoute,
  useRouter: () => ({ push: mocks.routerPush }),
}))

vi.mock('~/stores/main', () => ({
  useMainStore: () => ({ auth: { id: 'user-1' }, user: undefined }),
}))

vi.mock('~/services/console', () => ({
  useConsole: () => mocks.consoleClient,
}))

vi.mock('~/services/compatibilityEvents', async (importOriginal) => {
  const actual = await importOriginal<typeof import('~/services/compatibilityEvents')>()
  mocks.realLoadOrgProblemOccurrences = actual.loadOrgProblemOccurrences
  mocks.realClearOrgProblemOccurrencesCache = actual.clearOrgProblemOccurrencesCache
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

  function makeSyntheticOrgClient(
    getRows: (call: number) => Record<string, unknown>[],
    options: { gate?: (call: number) => Promise<void> } = {},
  ) {
    let eventQueries = 0
    const client = {
      from(table: string) {
        const query: any = {
          select: () => query,
          in: () => query,
          is: () => query,
          order: () => query,
          lt: () => query,
          limit: () => query,
          then: (resolve: (value: unknown) => unknown, reject: (reason: unknown) => unknown) => {
            const run = async () => {
              if (table === 'compatibility_events') {
                const call = ++eventQueries
                if (options.gate)
                  await options.gate(call)
                return { data: getRows(call), error: null }
              }
              if (table === 'channels')
                return { data: [{ id: 10, disable_auto_update: 'none' }], error: null }
              if (table === 'app_versions')
                return { data: [{ id: 200, min_update_version: null }], error: null }
              return { data: [], error: null }
            }
            return run().then(resolve, reject)
          },
        }
        return query
      },
    }
    return { client, getEventQueries: () => eventQueries }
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

  it('deduplicates concurrent in-flight org loads and fetches fresh data on subsequent menu open with the real loader', async () => {
    let releaseInitial!: () => void
    const initialGate = new Promise<void>((resolve) => {
      releaseInitial = resolve
    })
    let rows = [makeOpenEventRow(1)]
    const { client, getEventQueries } = makeSyntheticOrgClient(() => rows, {
      gate: call => (call === 1 ? initialGate : Promise.resolve()),
    })
    mocks.consoleClient = client
    mocks.loadOrgProblemOccurrences.mockImplementation((...args: Parameters<NonNullable<typeof mocks.realLoadOrgProblemOccurrences>>) =>
      mocks.realLoadOrgProblemOccurrences!(...args),
    )

    // Initial mount starts an in-flight lookup; opening the menu before it finishes shares that single DB query.
    const toggle = await mountOrgMenu()
    expect(getEventQueries()).toBe(1)

    toggle.click()
    await nextTick()
    expect(getEventQueries()).toBe(1)

    releaseInitial()
    await flushAsync()
    expect(container.querySelector('[data-testid="alerts-menu-badge"]')?.textContent?.trim()).toBe('1')
    expect(document.body.querySelector('[data-testid="alerts-menu-org-list"]')).toBeTruthy()

    // Once resolved on the backend, closing and reopening the menu immediately fetches fresh data (no stale TTL).
    rows = []
    toggle.click()
    await nextTick()
    toggle.click()
    await flushAsync()
    expect(getEventQueries()).toBe(2)
    expect(container.querySelector('[data-testid="alerts-menu-badge"]')).toBeNull()
    expect(document.body.querySelector('[data-testid="alerts-menu-empty"]')).toBeTruthy()
  })

  it('isolates in-flight org alerts after clearOrgProblemOccurrencesCache (logout / auth change) on the same client', async () => {
    let releaseAccount1!: () => void
    const account1Gate = new Promise<void>((resolve) => {
      releaseAccount1 = resolve
    })
    const { client, getEventQueries } = makeSyntheticOrgClient(
      call => (call === 1 ? [makeOpenEventRow(10)] : []),
      { gate: call => (call === 1 ? account1Gate : Promise.resolve()) },
    )
    mocks.consoleClient = client
    mocks.loadOrgProblemOccurrences.mockImplementation((...args: Parameters<NonNullable<typeof mocks.realLoadOrgProblemOccurrences>>) =>
      mocks.realLoadOrgProblemOccurrences!(...args),
    )

    // Account 1 starts an in-flight org alerts lookup.
    await mountOrgMenu()
    expect(getEventQueries()).toBe(1)

    // Logout / auth change clears in-flight deduplication and remounts for account 2 on the same client and app IDs.
    mocks.realClearOrgProblemOccurrencesCache!()
    unmountAlertsMenu()
    await mountOrgMenu()
    await flushAsync()
    expect(getEventQueries()).toBe(2)
    expect(container.querySelector('[data-testid="alerts-menu-badge"]')).toBeNull()

    // Releasing account 1's stale request does not leak alerts into account 2.
    releaseAccount1()
    await flushAsync()
    expect(container.querySelector('[data-testid="alerts-menu-badge"]')).toBeNull()
  })

  it('re-fetches and discards stale alerts on cross-tab account switch without manual cache clear or remount', async () => {
    const makeSession = (userId: string) => ({
      access_token: fakeJwt({ sub: userId, email: `${userId}@example.com` }),
      refresh_token: `refresh-${userId}`,
      expires_in: 3600,
      expires_at: Math.floor(Date.now() / 1000) + 3600,
      token_type: 'bearer',
      user: { id: userId, email: `${userId}@example.com`, factors: [] },
    })
    const user1Session = makeSession('user-1')
    const user2Session = makeSession('user-2')
    localStorage.setItem(SESSION_STORAGE_KEY, JSON.stringify(user1Session))
    vi.stubEnv('VITE_API_HOST', 'https://api.example.com')

    let releaseUser1!: (value: Response) => void
    const user1EventsResponse = new Promise<Response>((resolve) => {
      releaseUser1 = resolve
    })
    const eventAuthHeaders: Array<string | null> = []
    const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body ?? '{}')) as { name?: string }
      const authHeader = new Headers(init?.headers).get('Authorization')
      if (body.name === 'compatibility_events') {
        eventAuthHeaders.push(authHeader)
        if (authHeader === `Bearer ${user1Session.access_token}`)
          return user1EventsResponse
        return new Response(JSON.stringify({ data: [], error: null, count: null, status: 200 }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        })
      }
      return new Response(JSON.stringify({ data: [], error: null, count: null, status: 200 }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })
    })
    vi.stubGlobal('fetch', fetchMock)

    const client = createConsoleClient()
    mocks.consoleClient = client
    mocks.loadOrgProblemOccurrences.mockImplementation((...args: Parameters<NonNullable<typeof mocks.realLoadOrgProblemOccurrences>>) =>
      mocks.realLoadOrgProblemOccurrences!(...args),
    )

    try {
      // Initial mount under user 1 starts an in-flight org alerts HTTP query.
      const toggle = await mountOrgMenu()
      await vi.waitFor(() => expect(eventAuthHeaders).toEqual([`Bearer ${user1Session.access_token}`]))

      // Another tab switches accounts; do NOT manually clear the cache or remount the menu.
      localStorage.setItem(SESSION_STORAGE_KEY, JSON.stringify(user2Session))
      window.dispatchEvent(new StorageEvent('storage', { key: SESSION_STORAGE_KEY }))

      // Reopening the menu before navigation starts a fresh query for user 2 instead of joining user 1's request.
      toggle.click()
      await flushAsync()
      expect(eventAuthHeaders).toEqual([
        `Bearer ${user1Session.access_token}`,
        `Bearer ${user2Session.access_token}`,
      ])
      expect(container.querySelector('[data-testid="alerts-menu-badge"]')).toBeNull()
      expect(document.body.querySelector('[data-testid="alerts-menu-empty"]')).toBeTruthy()

      // Releasing user 1's late alert does not leak into the mounted menu.
      releaseUser1(new Response(JSON.stringify({
        data: [makeOpenEventRow(99)],
        error: null,
        count: null,
        status: 200,
      }), { status: 200, headers: { 'Content-Type': 'application/json' } }))
      await flushAsync()
      expect(container.querySelector('[data-testid="alerts-menu-badge"]')).toBeNull()
      expect(document.body.querySelector('[data-testid="alerts-menu-empty"]')).toBeTruthy()
    }
    finally {
      client.auth.dispose()
      localStorage.removeItem(SESSION_STORAGE_KEY)
      vi.unstubAllEnvs()
      vi.unstubAllGlobals()
    }
  })

  it('discards user 1 pending alerts on cross-tab account switch even if the menu is not reopened', async () => {
    const makeSession = (userId: string) => ({
      access_token: fakeJwt({ sub: userId, email: `${userId}@example.com` }),
      refresh_token: `refresh-${userId}`,
      expires_in: 3600,
      expires_at: Math.floor(Date.now() / 1000) + 3600,
      token_type: 'bearer',
      user: { id: userId, email: `${userId}@example.com`, factors: [] },
    })
    const user1Session = makeSession('user-1')
    const user2Session = makeSession('user-2')
    localStorage.setItem(SESSION_STORAGE_KEY, JSON.stringify(user1Session))
    vi.stubEnv('VITE_API_HOST', 'https://api.example.com')

    let releaseUser1!: (value: Response) => void
    const user1EventsResponse = new Promise<Response>((resolve) => {
      releaseUser1 = resolve
    })
    let eventQueries = 0
    vi.stubGlobal('fetch', vi.fn(async (_url: string, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body ?? '{}')) as { name?: string }
      if (body.name === 'compatibility_events') {
        eventQueries += 1
        return user1EventsResponse
      }
      return new Response(JSON.stringify({ data: [], error: null, count: null, status: 200 }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })
    }))

    const client = createConsoleClient()
    mocks.consoleClient = client
    mocks.loadOrgProblemOccurrences.mockImplementation((...args: Parameters<NonNullable<typeof mocks.realLoadOrgProblemOccurrences>>) =>
      mocks.realLoadOrgProblemOccurrences!(...args),
    )

    try {
      await mountOrgMenu()
      await vi.waitFor(() => expect(eventQueries).toBe(1))

      // Another tab switches accounts before user 1's initial lookup resolves.
      localStorage.setItem(SESSION_STORAGE_KEY, JSON.stringify(user2Session))
      window.dispatchEvent(new StorageEvent('storage', { key: SESSION_STORAGE_KEY }))

      // User 1's response lands without the menu being reopened or remounted; stale alerts are discarded.
      releaseUser1(new Response(JSON.stringify({
        data: [makeOpenEventRow(101)],
        error: null,
        count: null,
        status: 200,
      }), { status: 200, headers: { 'Content-Type': 'application/json' } }))
      await flushAsync()
      expect(container.querySelector('[data-testid="alerts-menu-badge"]')).toBeNull()
    }
    finally {
      client.auth.dispose()
      localStorage.removeItem(SESSION_STORAGE_KEY)
      vi.unstubAllEnvs()
      vi.unstubAllGlobals()
    }
  })
})
