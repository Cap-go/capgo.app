// @vitest-environment happy-dom
import type { App } from 'vue'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createApp, defineComponent, nextTick, reactive, ref } from 'vue'
import { createI18n } from 'vue-i18n'
import messages from '../messages/en.json'

const mocks = vi.hoisted(() => ({
  getSession: vi.fn(),
  toastError: vi.fn(),
  routerPush: vi.fn(),
}))

const route = reactive<{ path: string, params: Record<string, string>, query: Record<string, string | undefined> }>({
  path: '/app/com.example.a/observe/native',
  params: { app: 'com.example.a' },
  query: {},
})

vi.mock('vue-router', () => ({
  useRoute: () => route,
  useRouter: () => ({
    push: mocks.routerPush,
    replace: vi.fn(),
  }),
}))

vi.mock('vue-sonner', () => ({
  toast: {
    error: mocks.toastError,
  },
}))

vi.mock('~/services/console', () => ({
  getConsoleApiHost: () => 'https://api.capgo.test',
  useConsole: () => ({
    auth: {
      getSession: mocks.getSession,
    },
  }),
}))

vi.mock('~/composables/useDeviceDataCollection', () => ({
  useDeviceDataCollection: () => ({ collection: ref({}) }),
}))

vi.mock('~/composables/usePeriodDaysQuery', () => ({
  usePeriodDaysQuery: () => ({ days: ref(7) }),
}))

vi.mock('~/stores/display', () => ({
  useDisplayStore: () => ({ NavTitle: '', defaultBack: '' }),
}))

vi.mock('~/components/dashboard/DevicesStats.vue', () => ({ default: defineComponent({ template: '<div data-stub="DevicesStats" />' }) }))
vi.mock('~/components/dashboard/DeviceDataCollectionGate.vue', () => ({ default: defineComponent({ template: '<div><slot /></div>' }) }))
vi.mock('~/components/dashboard/NativeReleaseStatsPanel.vue', () => ({ default: defineComponent({ template: '<div data-stub="NativeReleaseStatsPanel" />' }) }))
vi.mock('~/components/dashboard/PeriodDaySelector.vue', () => ({ default: defineComponent({ template: '<div />' }) }))
vi.mock('~/components/dashboard/VersionGroupSelector.vue', () => ({ default: defineComponent({ template: '<div />' }) }))
vi.mock('~/components/dashboard/lazyCharts', () => ({
  Bar: defineComponent({ template: '<div data-stub="Bar" />' }),
  Line: defineComponent({ template: '<div data-stub="Line" />' }),
}))
vi.mock('~/components/InfoPopover.vue', () => ({ default: defineComponent({ template: '<div />' }) }))
vi.mock('~/components/observe/ObserveViewSwitch.vue', () => ({ default: defineComponent({ template: '<div />' }) }))

const { useNativeObserveStats } = await import('../src/composables/useNativeObserveStats.ts')
const { default: ObserveNativePage } = await import('../src/pages/app/[app].observe.native.vue')

let app: App | undefined

async function settle() {
  for (let i = 0; i < 12; i++) {
    await Promise.resolve()
    await nextTick()
  }
}

function makeStatsPayload(totalEvents = 12) {
  return {
    labels: ['2026-06-01'],
    period: { requested_days: 7, actual_days: 1, start: '2026-06-01', end: '2026-06-01' },
    overview: {
      total_events: totalEvents,
      total_devices: 5,
      issue_count: 0,
      affected_devices: 0,
      issue_free_rate: 100,
      launch_timeout_count: 0,
      launch_p50_ms: 200,
      launch_p90_ms: 350,
      webview_load_p50_ms: 150,
      webview_load_p90_ms: 250,
    },
    daily: {
      total_events: [totalEvents],
      issue_events: [0],
      launches: [5],
      webview_loads: [5],
      launch_p50_ms: [200],
      launch_p90_ms: [350],
      webview_load_p50_ms: [150],
      webview_load_p90_ms: [250],
    },
    actionBreakdown: [],
    version_group: 'version',
    versions: [],
    releaseMarkers: [],
  }
}

describe('useNativeObserveStats and native observe page error state', () => {
  const fetchMock = vi.fn()

  beforeEach(() => {
    vi.clearAllMocks()
    route.path = '/app/com.example.a/observe/native'
    route.params = { app: 'com.example.a' }
    route.query = {}
    mocks.getSession.mockResolvedValue({ data: { session: { access_token: 'tok-1' } } })
    vi.stubGlobal('fetch', fetchMock)
  })

  afterEach(() => {
    app?.unmount()
    app = undefined
    document.body.innerHTML = ''
    vi.unstubAllGlobals()
  })

  it('clears previous app stats on app switch and sets statsError when fetch fails', async () => {
    const appId = ref('com.example.a')
    let composable!: ReturnType<typeof useNativeObserveStats<{ total: number }>>

    const Host = defineComponent({
      setup() {
        composable = useNativeObserveStats<{ total: number }>(appId, () => ({ days: 7 }), 'test')
        return () => null
      },
    })
    document.body.innerHTML = '<div id="app"></div>'
    app = createApp(Host)
    app.use(createI18n({ legacy: false, locale: 'en', messages: { en: messages } }))
    app.mount('#app')

    fetchMock.mockResolvedValueOnce({
      ok: true,
      json: async () => ({ total: 42 }),
    })
    await composable.fetchStats()
    expect(composable.stats.value).toEqual({ total: 42 })
    expect(composable.statsError.value).toBeNull()

    // Switch to App B where fetch fails -> App A's stats must be cleared immediately and statsError set.
    appId.value = 'com.example.b'
    fetchMock.mockResolvedValueOnce({
      ok: false,
      json: async () => ({ error: 'server error' }),
    })
    await composable.fetchStats()
    expect(composable.stats.value).toBeNull()
    expect(composable.statsError.value).toBe(messages['failed-to-fetch-native-observe-stats'])

    // Missing session also records statsError.
    mocks.getSession.mockResolvedValueOnce({ data: { session: null } })
    await composable.fetchStats()
    expect(composable.statsError.value).toBe(messages['not-authenticated'])

    // A stale error response whose response.json() resolves after a newer request succeeds must be dropped.
    let resolveStaleErrorBody!: (value: unknown) => void
    fetchMock.mockResolvedValueOnce({
      ok: false,
      json: () => new Promise((resolve) => {
        resolveStaleErrorBody = resolve
      }),
    })
    fetchMock.mockResolvedValueOnce({
      ok: true,
      json: async () => ({ total: 99 }),
    })
    mocks.toastError.mockClear()

    const staleRequest = composable.fetchStats()
    await Promise.resolve()
    await Promise.resolve()
    const newerRequest = composable.fetchStats()
    await newerRequest

    expect(composable.stats.value).toEqual({ total: 99 })
    expect(composable.statsError.value).toBeNull()

    resolveStaleErrorBody({ error: 'late failure body' })
    await staleRequest

    expect(composable.stats.value).toEqual({ total: 99 })
    expect(composable.statsError.value).toBeNull()
    expect(mocks.toastError).not.toHaveBeenCalled()
  })

  it('asks again without the view when an older API rejects it, and only then', async () => {
    let composable!: ReturnType<typeof useNativeObserveStats<{ total: number }>>
    const Host = defineComponent({
      setup() {
        composable = useNativeObserveStats<{ total: number }>('com.example.a', () => ({ days: 7, view: 'issues' }), 'test', () => ({ days: 7, version_group: 'version' }))
        return () => null
      },
    })
    document.body.innerHTML = '<div id="app"></div>'
    app = createApp(Host)
    app.use(createI18n({ legacy: false, locale: 'en', messages: { en: messages } }))
    app.mount('#app')
    const sentBodies = () => fetchMock.mock.calls.map(([, init]) => JSON.parse(init.body))

    fetchMock.mockResolvedValueOnce({ ok: false, json: async () => ({ error: 'invalid_view' }) })
    fetchMock.mockResolvedValueOnce({ ok: true, json: async () => ({ total: 42 }) })
    await composable.fetchStats()
    expect(sentBodies()).toEqual([
      { app_id: 'com.example.a', days: 7, view: 'issues' },
      { app_id: 'com.example.a', days: 7, version_group: 'version' },
    ])
    expect(composable.stats.value).toEqual({ total: 42 })
    expect(composable.statsError.value).toBeNull()
    expect(mocks.toastError).not.toHaveBeenCalled()

    // Any other error is reported once, without a second request.
    fetchMock.mockClear()
    fetchMock.mockResolvedValueOnce({ ok: false, json: async () => ({ error: 'fetch_error' }) })
    await composable.fetchStats()
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(composable.statsError.value).toBe(messages['failed-to-fetch-native-observe-stats'])
    expect(mocks.toastError).toHaveBeenCalledTimes(1)
  })

  it('renders inline error alert with Retry instead of fake no-data empty state in [app].observe.native.vue', async () => {
    fetchMock.mockResolvedValueOnce({
      ok: false,
      json: async () => ({ error: 'backend unavailable' }),
    })

    document.body.innerHTML = '<div id="app"></div>'
    app = createApp(ObserveNativePage)
    app.use(createI18n({ legacy: false, locale: 'en', messages: { en: messages } }))
    app.component('Spinner', defineComponent({ template: '<div data-test="spinner" />' }))
    app.mount('#app')
    await settle()

    const alert = document.querySelector('[data-test="native-observe-stats-error"]')
    expect(alert?.getAttribute('role')).toBe('alert')
    expect(alert?.textContent).toContain(messages['failed-to-fetch-native-observe-stats'])
    expect(document.body.textContent).not.toContain(messages['native-observe-no-data'])

    // Clicking Retry recovers and renders charts.
    fetchMock.mockResolvedValueOnce({
      ok: true,
      json: async () => makeStatsPayload(15),
    })
    document.querySelector<HTMLButtonElement>('[data-test="native-observe-stats-retry"]')!.click()
    await settle()

    expect(document.querySelector('[data-test="native-observe-stats-error"]')).toBeNull()
    expect(document.querySelector('[data-stub="Line"]')).not.toBeNull()
    expect(document.querySelector('[data-stub="Bar"]')).not.toBeNull()
  })
})
