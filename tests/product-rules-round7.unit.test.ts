// @vitest-environment happy-dom
import type { App } from 'vue'
import { createPinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createApp, defineComponent, h, nextTick, reactive, ref } from 'vue'
import { createI18n } from 'vue-i18n'
import messages from '../messages/en.json'

const routeState = reactive({
  name: '/app/[app].device.[device].deployments',
  path: '/app/com.example.first/device/dev-1/deployments',
  params: { app: 'com.example.first', device: 'dev-1' } as Record<string, string>,
  query: {} as Record<string, string>,
})

const orgState = reactive<{
  organizations: Array<{
    gid: string
    name: string
    role: string
    logo?: string | null
    logo_is_loading?: boolean
    app_count?: number
    subscription_start?: string
  }>
  currentOrganization: {
    gid: string
    subscription_start?: string
  } | null
}>({
  organizations: [],
  currentOrganization: { gid: 'org-1', subscription_start: '2026-01-01T00:00:00.000Z' },
})

const mocks = vi.hoisted(() => ({
  routerPush: vi.fn(),
  routerReplace: vi.fn(),
  from: vi.fn(),
  rpc: vi.fn(),
  channel: vi.fn(),
  removeChannel: vi.fn(),
  getSession: vi.fn(),
  setSession: vi.fn(),
  exchangeCodeForSession: vi.fn(),
  signOut: vi.fn(async () => ({ error: null })),
  awaitInitialLoad: vi.fn(async () => undefined),
  dedupFetchOrganizations: vi.fn(async () => undefined),
  refreshOrganizationLogos: vi.fn(async () => undefined),
  getOrgByAppId: vi.fn(() => undefined),
  getAppsByOrgId: vi.fn(() => []),
  toastError: vi.fn(),
  toastSuccess: vi.fn(),
  createAiApiKey: vi.fn(),
  prepareCliLoginKey: vi.fn(),
  isMatchingCliLoginEvent: vi.fn(() => true),
  isValidCliLoginSession: vi.fn(() => true),
  isCliAiQuery: vi.fn(() => false),
  getCliLoginDestination: vi.fn(() => '/dashboard'),
  provisionUser: vi.fn(async () => ({ merged: false, alreadyMember: true })),
  provisionError: { value: '' },
}))

vi.mock('vue-router', () => ({
  useRoute: () => routeState,
  useRouter: () => ({
    push: mocks.routerPush,
    replace: mocks.routerReplace,
  }),
  RouterLink: defineComponent({
    props: { to: { type: String, default: '' } },
    setup(props, { slots }) {
      return () => h('a', { href: props.to }, slots.default?.())
    },
  }),
}))

vi.mock('vue-sonner', () => ({
  toast: {
    error: mocks.toastError,
    success: mocks.toastSuccess,
    info: vi.fn(),
  },
}))

vi.mock('~/services/console', () => ({
  getConsoleApiHost: () => 'https://api.example.test',
  useConsole: () => ({
    from: mocks.from,
    rpc: mocks.rpc,
    channel: mocks.channel,
    removeChannel: mocks.removeChannel,
    auth: {
      getSession: mocks.getSession,
      setSession: mocks.setSession,
      exchangeCodeForSession: mocks.exchangeCodeForSession,
      signOut: mocks.signOut,
    },
  }),
}))

vi.mock('~/stores/organization', () => ({
  isAdminRole: (role: string) => role === 'owner' || role === 'org_admin' || role === 'org_super_admin' || role === 'admin',
  isPendingOrganizationInvite: () => false,
  useOrganizationStore: () => ({
    get organizations() { return orgState.organizations },
    get currentOrganization() { return orgState.currentOrganization },
    awaitInitialLoad: mocks.awaitInitialLoad,
    dedupFetchOrganizations: mocks.dedupFetchOrganizations,
    refreshOrganizationLogos: mocks.refreshOrganizationLogos,
    getOrgByAppId: mocks.getOrgByAppId,
    getAppsByOrgId: mocks.getAppsByOrgId,
  }),
}))

vi.mock('~/stores/main', () => ({
  useMainStore: () => ({
    user: { id: 'user-1' },
    auth: { id: 'user-1' },
  }),
}))

vi.mock('~/services/apikeys', () => ({
  createAiApiKey: mocks.createAiApiKey,
}))

vi.mock('~/services/storage', () => ({
  resolveImagePath: () => ({ normalized: '', shouldSign: false }),
  createSignedImageUrl: vi.fn(async () => ''),
}))

vi.mock('~/services/cliLogin', () => ({
  createCliLoginKeyDependencies: () => ({}),
  getCliLoginDestination: mocks.getCliLoginDestination,
  isCliAiQuery: mocks.isCliAiQuery,
  isMatchingCliLoginEvent: mocks.isMatchingCliLoginEvent,
  isValidCliLoginSession: mocks.isValidCliLoginSession,
  prepareCliLoginKey: mocks.prepareCliLoginKey,
}))

vi.mock('~/services/support', () => ({
  openSupport: vi.fn(),
}))

vi.mock('~/composables/useSSOProvisioning', () => ({
  useSSOProvisioning: () => ({
    provisionUser: mocks.provisionUser,
    error: mocks.provisionError,
  }),
}))

vi.mock('~/icons/alert-circle.svg?component', () => ({ default: { name: 'IconAlertCircle', setup: () => () => null } }))
vi.mock('~/icons/alert-triangle.svg?component', () => ({ default: { name: 'IconTriangleAlert', setup: () => () => null } }))
vi.mock('~/icons/arrow-left.svg?component', () => ({ default: { setup: () => () => null } }))
vi.mock('~/icons/check.svg?component', () => ({ default: { setup: () => () => null } }))
vi.mock('~/icons/check-circle.svg?component', () => ({ default: { setup: () => () => null } }))
vi.mock('~/icons/clipboard.svg?component', () => ({ default: { setup: () => () => null } }))
vi.mock('~/icons/eye.svg?component', () => ({ default: { setup: () => () => null } }))
vi.mock('~/icons/eye-off.svg?component', () => ({ default: { setup: () => () => null } }))
vi.mock('~/icons/info.svg?component', () => ({ default: { setup: () => () => null } }))
vi.mock('~/icons/key.svg?component', () => ({ default: { setup: () => () => null } }))
vi.mock('~/icons/lock.svg?component', () => ({ default: { setup: () => () => null } }))
vi.mock('~/icons/search.svg?component', () => ({ default: { setup: () => () => null } }))
vi.mock('~/icons/sparkles.svg?component', () => ({ default: { setup: () => () => null } }))

vi.mock('~/components/PageHeader.vue', () => ({
  default: defineComponent({
    props: { title: String },
    setup: props => () => h('div', { 'data-test': 'page-header' }, props.title),
  }),
}))

vi.mock('~/components/EmptyState.vue', () => ({
  default: defineComponent({
    props: { title: String, description: String },
    setup(props, { slots }) {
      return () => h('div', { 'data-test': 'empty-state', 'data-title': props.title }, [
        h('span', { 'data-test': 'empty-title' }, props.title),
        slots.action?.(),
      ])
    },
  }),
}))

vi.mock('~/components/dashboard/BuildStatsChart.vue', () => ({
  default: defineComponent({ setup: () => () => h('div', { 'data-test': 'build-stats-chart' }) }),
}))
vi.mock('~/components/dashboard/BuildTimeChart.vue', () => ({
  default: defineComponent({
    props: { data: Array },
    setup: props => () => h('div', { 'data-test': 'build-time-chart' }, JSON.stringify(props.data)),
  }),
}))
vi.mock('~/components/dashboard/BuildSuccessRateChart.vue', () => ({
  default: defineComponent({ setup: () => () => h('div', { 'data-test': 'build-success-rate-chart' }) }),
}))

vi.mock('~/components/dashboard/ChartCard.vue', () => ({
  default: defineComponent({
    props: {
      title: String,
      isLoading: Boolean,
      hasData: Boolean,
      errorMessage: String,
      total: Number,
      lastDayEvolution: Number,
    },
    setup: (props, { slots }) => () => h('div', {
      'data-test': 'chart-card',
      'data-total': props.total,
      'data-evolution': props.lastDayEvolution,
      'data-loading': String(props.isLoading),
      'data-has-data': String(props.hasData),
      'data-error': props.errorMessage ?? '',
    }, props.errorMessage ?? slots.default?.()),
  }),
}))

const { default: DeviceDeploymentsPage } = await import('../src/pages/app/[app].device.[device].deployments.vue')
const { default: DeviceLogsPage } = await import('../src/pages/app/[app].device.[device].logs.vue')
const { provideBuildChartRequests } = await import('../src/services/buildChartRequests')
const { useBuildCardStats } = await import('../src/composables/useBuildCardStats')
const { default: BuildStatsCard } = await import('../src/components/dashboard/BuildStatsCard.vue')
const { default: BuildTimeCard } = await import('../src/components/dashboard/BuildTimeCard.vue')
const { default: BuildSuccessRateCard } = await import('../src/components/dashboard/BuildSuccessRateCard.vue')
const { default: ConnectPage } = await import('../src/pages/connect.vue')
const { default: LoginCliPage } = await import('../src/pages/login-cli.vue')
const { default: SsoCallbackPage } = await import('../src/pages/sso-callback.vue')
const { useAppDetailStore } = await import('../src/stores/appDetail')

let mountedApps: Array<{ app: App, container: HTMLElement }> = []

function mountComponent(component: Parameters<typeof createApp>[0], props: Record<string, unknown> = {}, pinia = createPinia()) {
  const container = document.createElement('div')
  document.body.appendChild(container)
  const app = createApp(component, props)
  app.use(pinia)
  app.use(createI18n({ legacy: false, locale: 'en', messages: { en: messages } }))
  app.component('PageLoader', defineComponent({ setup: () => () => h('div', { 'data-test': 'page-loader' }, 'loading') }))
  app.component('DeploymentTable', defineComponent({ props: ['appId', 'deviceId'], setup: p => () => h('div', { 'data-test': 'deployment-table', 'data-app': p.appId, 'data-device': p.deviceId }) }))
  app.component('LogTable', defineComponent({ props: ['appId', 'deviceId'], setup: p => () => h('div', { 'data-test': 'log-table', 'data-app': p.appId, 'data-device': p.deviceId }) }))
  app.component('AuthPageShell', defineComponent({ setup: (_, { slots }) => () => h('div', { 'data-test': 'auth-shell' }, [slots.default?.(), slots.footer?.()]) }))
  app.component('LangSelector', defineComponent({ setup: () => () => h('div') }))
  app.component('RouterLink', defineComponent({ props: ['to'], setup: (p, { slots }) => () => h('a', { href: p.to }, slots.default?.()) }))
  app.mount(container)
  mountedApps.push({ app, container })
  return { app, container, pinia }
}

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

async function flushAsync() {
  await Promise.resolve()
  await new Promise(resolve => setTimeout(resolve, 0))
  await nextTick()
}

beforeEach(() => {
  vi.clearAllMocks()
  orgState.organizations = []
  orgState.currentOrganization = { gid: 'org-1', subscription_start: '2026-01-01T00:00:00.000Z' }
  routeState.query = {}
  mocks.provisionError.value = ''
  mocks.getSession.mockResolvedValue({ data: { session: { access_token: 'jwt-1' } } })
  mocks.dedupFetchOrganizations.mockResolvedValue(undefined)
  mocks.refreshOrganizationLogos.mockResolvedValue(undefined)
  mocks.awaitInitialLoad.mockResolvedValue(undefined)
  globalThis.history.replaceState({}, '', '/')
})

afterEach(() => {
  for (const entry of mountedApps) {
    entry.app.unmount()
    entry.container.remove()
  }
  mountedApps = []
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

describe('product rules round 7 frontend guards', () => {
  describe('device deployments and logs subpages', () => {
    it.each([
      {
        name: 'deployments',
        component: DeviceDeploymentsPage,
        routeName: '/app/[app].device.[device].deployments',
        pathFor: (app: string, dev: string) => `/app/${app}/device/${dev}/deployments`,
        tableSelector: '[data-test="deployment-table"]',
      },
      {
        name: 'logs',
        component: DeviceLogsPage,
        routeName: '/app/[app].device.[device].logs',
        pathFor: (app: string, dev: string) => `/app/${app}/device/${dev}/logs`,
        tableSelector: '[data-test="log-table"]',
      },
    ])('validates cached app_id, handles load errors with retry, and ignores stale responses on $name', async ({ component, routeName, pathFor, tableSelector }) => {
      const firstFetch = deferred<Response>()
      const secondFetch = deferred<Response>()
      let callCount = 0
      const fetchMock = vi.fn(() => {
        callCount += 1
        if (callCount === 1)
          return Promise.resolve(new Response('server error', { status: 500 }))
        if (callCount === 2)
          return firstFetch.promise
        return secondFetch.promise
      })
      vi.stubGlobal('fetch', fetchMock)

      const pinia = createPinia()
      const appDetailStore = useAppDetailStore(pinia)
      // Cached device belongs to a DIFFERENT app and must NOT be trusted.
      appDetailStore.setDevice('dev-1', { device_id: 'dev-1', app_id: 'com.other.app' } as any)

      routeState.name = routeName
      routeState.path = pathFor('com.example.first', 'dev-1')
      routeState.params = { app: 'com.example.first', device: 'dev-1' }

      const { container } = mountComponent(component, {}, pinia)

      // Initial 500 must render retryable error state instead of "Device not found".
      await vi.waitFor(() => {
        const empty = container.querySelector('[data-test="empty-state"]')
        expect(empty?.getAttribute('data-title')).toBe(messages['error-loading-data'])
      })
      expect(fetchMock).toHaveBeenCalledTimes(1)

      // Click Retry -> starts call 2 (for dev-1), then navigate to dev-2 (call 3) before call 2 finishes.
      const retryBtn = Array.from(container.querySelectorAll('button')).find(b => b.textContent?.includes(messages.retry))
      expect(retryBtn).toBeDefined()
      retryBtn!.click()
      await nextTick()

      routeState.path = pathFor('com.example.first', 'dev-2')
      routeState.params = { app: 'com.example.first', device: 'dev-2' }
      await nextTick()

      secondFetch.resolve(new Response(JSON.stringify({ data: [{ device_id: 'dev-2', app_id: 'com.example.first' }] }), { status: 200 }))
      await vi.waitFor(() => {
        expect(container.querySelector(tableSelector)?.getAttribute('data-device')).toBe('dev-2')
      })

      // Late resolution of dev-1 must not overwrite dev-2.
      firstFetch.resolve(new Response(JSON.stringify({ data: [{ device_id: 'dev-1', app_id: 'com.example.first' }] }), { status: 200 }))
      await flushAsync()
      expect(container.querySelector(tableSelector)?.getAttribute('data-device')).toBe('dev-2')
    })

    it('renders retryable error state when session is missing instead of device not found', async () => {
      mocks.getSession.mockResolvedValueOnce({ data: { session: null } })
      routeState.name = '/app/[app].device.[device].logs'
      routeState.path = '/app/com.example.first/device/dev-missing-session/logs'
      routeState.params = { app: 'com.example.first', device: 'dev-missing-session' }

      const { container } = mountComponent(DeviceLogsPage)
      await vi.waitFor(() => {
        expect(container.querySelector('[data-test="empty-state"]')?.getAttribute('data-title')).toBe(messages['error-loading-data'])
      })
    })
  })

  describe('build chart stats composable and cards', () => {
    it('skips empty targets, ignores stale loads and shows the latest result without a timer', async () => {
      vi.useFakeTimers()

      const props = reactive({
        appId: '',
        orgId: '',
        useBillingPeriod: false,
        reloadTrigger: 0,
      })
      const loadSpy = vi.fn()
      const firstLoad = deferred<number>()
      const secondLoad = deferred<number>()
      let state!: { isLoading: ReturnType<typeof ref<boolean>>, result: ReturnType<typeof ref<number>>, error: ReturnType<typeof ref<boolean>> }

      const Harness = defineComponent({
        setup() {
          state = useBuildCardStats<number>(props, () => {}, {
            empty: () => 0,
            load: () => {
              loadSpy()
              return loadSpy.mock.calls.length === 1 ? firstLoad.promise : secondLoad.promise
            },
          })
          return () => h('div')
        },
      })

      mountComponent(Harness)
      await Promise.resolve()
      expect(loadSpy).not.toHaveBeenCalled()
      expect(state.isLoading.value).toBe(false)

      props.appId = 'com.example.one'
      await nextTick()
      props.appId = 'com.example.two'
      await nextTick()
      expect(loadSpy).toHaveBeenCalledTimes(2)
      firstLoad.resolve(5)
      await nextTick()
      expect(state.result.value).toBe(0)
      expect(state.isLoading.value).toBe(true)

      secondLoad.resolve(9)
      await nextTick()
      expect(state.isLoading.value).toBe(false)
      expect(state.result.value).toBe(9)
    })

    it('shares all pages across sibling cards but reads again on refresh and org changes', async () => {
      let denied = false
      const range = vi.fn(async (from: number, _to: number) => denied ? { data: null, error: { code: '42501' } } : ({
        data: from === 0 ? Array.from({ length: 1000 }, () => ({ status: 'pending' })) : [
          { created_at: new Date().toISOString(), status: 'succeeded', platform: 'ios' },
        ],
        error: null,
      }))
      const eq = vi.fn().mockReturnThis()
      mocks.from.mockImplementation(() => ({
        select: vi.fn().mockReturnThis(),
        eq,
        gte: vi.fn().mockReturnThis(),
        lte: vi.fn().mockReturnThis(),
        order: vi.fn().mockReturnThis(),
        range,
      }))
      const reload = ref(0)
      const Harness = defineComponent({
        setup() {
          provideBuildChartRequests()
          return () => [
            h(BuildStatsCard, { appId: 'com.example.demo', reloadTrigger: reload.value }),
            h(BuildSuccessRateCard, { appId: 'com.example.demo', reloadTrigger: reload.value }),
          ]
        },
      })
      const { container } = mountComponent(Harness)
      await flushAsync()
      expect(range.mock.calls).toEqual([[0, 999], [1000, 1999]])
      expect(eq).toHaveBeenCalledWith('app_id', 'com.example.demo')
      expect(container.querySelectorAll('[data-has-data="true"]')).toHaveLength(2)

      reload.value++
      await flushAsync()
      expect(range).toHaveBeenCalledTimes(4)
      orgState.currentOrganization = { gid: 'org-2' }
      await flushAsync()
      expect(range).toHaveBeenCalledTimes(6)

      const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
      try {
        denied = true
        reload.value++
        await flushAsync()
        expect(range).toHaveBeenCalledTimes(7)
        expect(container.querySelectorAll('[data-has-data="false"]')).toHaveLength(2)
        expect(container.querySelectorAll('[data-error]:not([data-error=""])')).toHaveLength(2)

        denied = false
        reload.value++
        await flushAsync()
        expect(range).toHaveBeenCalledTimes(9)
        expect(container.querySelectorAll('[data-has-data="true"]')).toHaveLength(2)
      }
      finally {
        errorSpy.mockRestore()
      }
    })

    it.each([
      [{ appId: 'com.example.app' }, { p_app_id: 'com.example.app' }],
      [{ orgId: 'org-1', appId: 'com.example.app' }, { p_org_id: 'org-1' }],
    ])('loads one scoped series for %o and rounds the total from raw seconds', async (props, scope) => {
      vi.useFakeTimers()
      vi.setSystemTime(new Date('2026-03-30T12:34:56Z'))
      mocks.rpc.mockResolvedValueOnce({
        data: [{ day_index: 29, billable_seconds: 16 }, { day_index: 0, billable_seconds: 70 }],
        error: null,
      })
      const { container } = mountComponent(BuildTimeCard, props)
      await vi.advanceTimersByTimeAsync(301)
      expect(mocks.rpc).toHaveBeenCalledExactlyOnceWith('get_build_time_daily_seconds', {
        ...scope,
        p_start: '2026-03-01T00:00:00.000Z',
        p_end: '2026-03-30T12:34:56.000Z',
      })
      const card = container.querySelector('[data-test="chart-card"]')
      expect(card?.getAttribute('data-total')).toBe('1')
      expect(Number(card?.getAttribute('data-evolution'))).toBeCloseTo(-75)
      expect(JSON.parse(container.querySelector('[data-test="build-time-chart"]')!.textContent!)).toEqual([1.2, ...Array.from({ length: 28 }).fill(0), 0.3])
    })

    it.each([
      ['BuildStatsCard', BuildStatsCard],
      ['BuildTimeCard', BuildTimeCard],
      ['BuildSuccessRateCard', BuildSuccessRateCard],
    ])('passes error-message to ChartCard when %s fails to load', async (_label, CardComponent) => {
      const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
      try {
        mocks.rpc.mockResolvedValue({ data: null, error: { message: 'query failed' } })
        mocks.from.mockImplementation(() => ({
          select: () => ({
            eq: () => ({
              gte: () => ({
                lte: () => ({
                  order: () => ({
                    range: async () => ({ data: null, error: { message: 'query failed' } }),
                  }),
                }),
              }),
            }),
          }),
        }))

        const { container } = mountComponent(CardComponent, { appId: 'com.example.app' })
        await vi.waitFor(() => {
          const card = container.querySelector('[data-test="chart-card"]')
          expect(card?.getAttribute('data-loading')).toBe('false')
          expect(card?.getAttribute('data-error')).toBe(messages['error-loading-data'])
        })
      }
      finally {
        errorSpy.mockRestore()
      }
    })
  })

  describe('/connect AI API key generator', () => {
    it('shows loading and retryable org error states instead of flashing connect-no-org', async () => {
      const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
      try {
        const orgFetch = deferred<undefined>()
        mocks.dedupFetchOrganizations
          .mockReturnValueOnce(orgFetch.promise)
          .mockImplementationOnce(async () => {
            orgState.organizations = [{ gid: 'org-1', name: 'Acme Org', role: 'owner' }]
          })

        const { container } = mountComponent(ConnectPage)
        await nextTick()
        expect(container.querySelector('output')).not.toBeNull()
        expect(container.textContent).not.toContain(messages['connect-no-org'])

        orgFetch.reject(new Error('network error'))
        await vi.waitFor(() => {
          expect(container.textContent).toContain(messages['error-loading-data'])
          expect(container.textContent).not.toContain(messages['connect-no-org'])
        })
        expect(mocks.toastError).toHaveBeenCalledWith(messages['error-loading-data'])

        // Retry recovers and lists the org.
        const retryBtn = Array.from(container.querySelectorAll('button')).find(b => b.textContent?.includes(messages.retry))
        expect(retryBtn).toBeDefined()
        retryBtn!.click()
        await vi.waitFor(() => {
          expect(container.textContent).toContain('Acme Org')
        })
      }
      finally {
        errorSpy.mockRestore()
      }
    })

    it('clears isLoadingApps on empty orgIds during an in-flight load and handles app load errors without connect-generate-error', async () => {
      const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
      try {
        orgState.organizations = [{ gid: 'org-1', name: 'Acme Org', role: 'owner' }]
        const inFlightApps = deferred<{ data: unknown[] | null, error: unknown }>()
        let appCalls = 0
        mocks.from.mockImplementation(() => ({
          select: () => ({
            in: () => ({
              order: () => {
                appCalls += 1
                if (appCalls === 1)
                  return inFlightApps.promise
                if (appCalls === 2)
                  return Promise.resolve({ data: null, error: { message: 'apps failed' } })
                return Promise.resolve({ data: [{ id: 'app-uuid-1', app_id: 'com.acme.app', name: 'Acme App', owner_org: 'org-1', icon_url: null }], error: null })
              },
            }),
          }),
        }))

        const { container } = mountComponent(ConnectPage)
        await vi.waitFor(() => {
          expect(container.textContent).toContain('Acme Org')
        })

        const orgBtn = Array.from(container.querySelectorAll('button')).find(b => b.textContent?.includes('Acme Org'))!
        // Select org -> starts in-flight loadApps call 1
        orgBtn.click()
        await nextTick()
        expect(container.querySelector('output')).not.toBeNull()

        // Immediately deselect org -> orgIds becomes empty while call 1 is still pending.
        // isLoadingApps must reset to false (spinner disappears).
        orgBtn.click()
        await vi.waitFor(() => {
          expect(container.querySelector('output')).toBeNull()
        })

        // Select org again -> call 2 fails -> shows EmptyState retry + error-loading-data toast, NOT connect-generate-error.
        orgBtn.click()
        await vi.waitFor(() => {
          expect(container.textContent).toContain(messages['error-loading-data'])
        })
        expect(mocks.toastError).toHaveBeenCalledWith(messages['error-loading-data'])
        expect(mocks.toastError).not.toHaveBeenCalledWith(messages['connect-generate-error'])

        // Retry apps load -> succeeds.
        const retryBtn = Array.from(container.querySelectorAll('button')).find(b => b.textContent?.includes(messages.retry))!
        retryBtn.click()
        await vi.waitFor(() => {
          expect(container.textContent).toContain('Acme App')
        })
      }
      finally {
        errorSpy.mockRestore()
      }
    })
  })

  describe('/login-cli and /sso-callback guards', () => {
    it('does not write secret or leak Realtime channels when /login-cli unmounts during prepare', async () => {
      routeState.query = { session: 'AbCdEfGhIjKlMnOpQrStUv' }
      const pendingKey = deferred<any>()
      mocks.prepareCliLoginKey.mockReturnValueOnce(pendingKey.promise)

      const { app } = mountComponent(LoginCliPage)
      await nextTick()

      // Unmount before prepareCliLoginKey resolves.
      app.unmount()
      mountedApps = mountedApps.filter(entry => entry.app !== app)

      pendingKey.resolve({
        status: 'ready',
        keyName: 'Capgo CLI',
        secret: 'capgo_late_secret',
        eligibleOrgIds: ['org-1'],
        skippedOrganizations: [],
        policy: { hashed: false, expiresAt: null },
        reused: false,
      })
      await flushAsync()

      expect(mocks.channel).not.toHaveBeenCalled()
    })

    it('guards complete() against concurrent duplicate broadcast events on /login-cli', async () => {
      routeState.query = { session: 'AbCdEfGhIjKlMnOpQrStUv' }
      orgState.organizations = [{ gid: 'org-1', name: 'Acme', role: 'owner', app_count: 1 }]
      const appsLookup = deferred<{ data: unknown[], error: null }>()
      const appsQuerySpy = vi.fn(() => appsLookup.promise)
      mocks.from.mockImplementation(() => ({
        select: () => ({
          eq: () => ({
            limit: appsQuerySpy,
          }),
        }),
      }))
      mocks.prepareCliLoginKey.mockResolvedValueOnce({
        status: 'ready',
        keyName: 'Capgo CLI',
        secret: 'capgo_secret_1',
        eligibleOrgIds: ['org-1'],
        skippedOrganizations: [],
        policy: { hashed: false, expiresAt: null },
        reused: false,
      })

      let broadcastHandler: ((msg: { payload: unknown }) => void) | undefined
      const channelObj = {
        on: vi.fn((_type: string, _filter: unknown, cb: (msg: { payload: unknown }) => void) => {
          broadcastHandler = cb
          return channelObj
        }),
        subscribe: vi.fn((cb: (status: string) => void) => {
          cb('SUBSCRIBED')
          return channelObj
        }),
      }
      mocks.channel.mockReturnValue(channelObj)

      const { container } = mountComponent(LoginCliPage)
      await vi.waitFor(() => {
        expect(broadcastHandler).toBeDefined()
      })

      // Fire two matching broadcast events back to back while resolveDestination is pending.
      broadcastHandler!({ payload: { session: 'AbCdEfGhIjKlMnOpQrStUv' } })
      broadcastHandler!({ payload: { session: 'AbCdEfGhIjKlMnOpQrStUv' } })
      expect(appsQuerySpy).toHaveBeenCalledTimes(1)

      appsLookup.resolve({ data: [], error: null })
      await vi.waitFor(() => {
        expect(container.textContent).toContain(messages['cli-login-success-title'])
      })
      expect(mocks.removeChannel).toHaveBeenCalledWith(channelObj)
    })

    it('treats null session with null error on /sso-callback as an explicit error instead of redirecting', async () => {
      globalThis.history.replaceState({}, '', '/sso-callback?code=oauth-code-123')
      mocks.exchangeCodeForSession.mockResolvedValueOnce({ data: { session: null }, error: null })

      const { container } = mountComponent(SsoCallbackPage)
      await vi.waitFor(() => {
        expect(container.textContent).toContain('Failed to authenticate with SSO')
      })
      expect(mocks.routerReplace).not.toHaveBeenCalled()
      expect(mocks.provisionUser).not.toHaveBeenCalled()
      expect(mocks.toastError).toHaveBeenCalledWith('Failed to authenticate with SSO')
    })
  })
})
