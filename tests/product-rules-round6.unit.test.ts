// @vitest-environment happy-dom
import type { App } from 'vue'
import { createPinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createApp, defineComponent, h, nextTick, reactive, ref } from 'vue'
import { createI18n } from 'vue-i18n'
import messages from '../messages/en.json'
import { createConsoleClient } from '../src/services/consoleClient'

const routeState = reactive({
  name: '/app/[app].builds',
  path: '/app/com.example.first/builds',
  params: { app: 'com.example.first', bundle: '1', channel: '10' } as Record<string, string>,
  query: {} as Record<string, string>,
})

const orgState = reactive<{
  currentOrganization: {
    gid: string
    enforcing_2fa?: boolean
    '2fa_has_access'?: boolean
    password_policy_config?: { enabled?: boolean }
    password_has_access?: boolean
  } | null
}>({
  currentOrganization: { gid: 'org-1' },
})

const mocks = vi.hoisted(() => ({
  from: vi.fn(),
  routerPush: vi.fn(),
  awaitInitialLoad: vi.fn(async () => undefined),
  canPrepareAgentKey: vi.fn(async () => false),
  checkAgentKeyAvailability: vi.fn(async () => 'denied' as 'available' | 'denied' | 'error'),
  fetchSecurityUpdatesFeed: vi.fn(),
}))

vi.mock('vue-router', () => ({
  useRoute: () => routeState,
  useRouter: () => ({
    push: mocks.routerPush,
  }),
  RouterLink: defineComponent({
    props: { to: { type: String, default: '' } },
    setup(props, { slots }) {
      return () => h('a', { href: props.to }, slots.default?.())
    },
  }),
}))

vi.mock('~/services/console', () => ({
  useConsole: () => ({
    from: mocks.from,
  }),
}))

vi.mock('~/services/aiAgentKey', () => ({
  canPrepareAgentKey: mocks.canPrepareAgentKey,
  checkAgentKeyAvailability: mocks.checkAgentKeyAvailability,
}))

vi.mock('~/services/securityUpdates', () => ({
  fetchSecurityUpdatesFeed: mocks.fetchSecurityUpdatesFeed,
}))

vi.mock('~/services/date', () => ({
  formatLocalDateTime: (value: string) => value,
}))

vi.mock('~/stores/organization', () => ({
  useOrganizationStore: () => ({
    currentOrganization: orgState.currentOrganization,
    awaitInitialLoad: mocks.awaitInitialLoad,
  }),
}))

vi.mock('~/stores/main', () => ({
  useMainStore: () => ({
    user: { id: 'user-1' },
    auth: { id: 'user-1' },
  }),
}))

vi.mock('pinia', async (importOriginal) => {
  const actual = await importOriginal<typeof import('pinia')>()
  return {
    ...actual,
    storeToRefs: (store: Record<string, unknown>) => ({
      currentOrganization: ref(store.currentOrganization),
    }),
  }
})

vi.mock('~/icons/alert-circle.svg?component', () => ({ default: { name: 'IconAlertCircle', setup: () => () => null } }))
vi.mock('~/icons/settings.svg?component', () => ({ default: { name: 'IconSettings', setup: () => () => null } }))
vi.mock('~/icons/mail.svg?component', () => ({ default: { name: 'IconMail', setup: () => () => null } }))

vi.mock('~/components/dashboard/AppPageNotFound.vue', () => ({
  default: defineComponent({
    name: 'AppPageNotFound',
    setup: () => () => h('div', { 'data-test': 'app-not-found' }, 'app-not-found'),
  }),
}))

vi.mock('~/components/dashboard/AppPageFrame.vue', () => ({
  default: defineComponent({
    name: 'AppPageFrame',
    props: { found: Boolean, loading: Boolean, card: Boolean },
    setup(props, { slots }) {
      return () => h('div', {
        'data-test': 'app-page-frame',
        'data-found': String(props.found),
        'data-loading': String(props.loading),
      }, props.found ? slots.default?.() : undefined)
    },
  }),
}))

vi.mock('~/components/EmptyState.vue', () => ({
  default: defineComponent({
    name: 'EmptyState',
    props: { title: String, description: String },
    setup(props, { slots }) {
      return () => h('div', { 'data-test': 'empty-state', 'data-title': props.title }, [props.title, slots.action?.()])
    },
  }),
}))

const loadBuildTable = vi.hoisted(() => vi.fn())
vi.mock('~/components/tables/BuildTable.vue', async () => {
  await loadBuildTable()
  return {
    __esModule: true,
    default: defineComponent({ props: ['appId'], setup: props => () => h('div', { 'data-test': 'build-table', 'data-app': props.appId }) }),
  }
})
vi.mock('~/components/dashboard/BuildChartControls.vue', () => ({ default: defineComponent({ setup: () => () => h('div') }) }))
vi.mock('~/components/dashboard/BuildStatsCard.vue', () => ({ default: defineComponent({ props: ['appId'], setup: props => () => h('div', { 'data-test': 'build-stats', 'data-app': props.appId }) }) }))
vi.mock('~/components/dashboard/BuildSuccessRateCard.vue', () => ({ default: defineComponent({ setup: () => () => h('div') }) }))
vi.mock('~/components/dashboard/BuildTimeCard.vue', () => ({ default: defineComponent({ setup: () => () => h('div') }) }))
vi.mock('~/components/dashboard/StepsBundle.vue', () => ({
  default: defineComponent({
    props: { onboarding: Boolean, appId: String },
    setup: props => () => h('div', { 'data-test': 'steps-bundle', 'data-onboarding': String(props.onboarding), 'data-app': props.appId }),
  }),
}))
vi.mock('~/components/dashboard/AddAppSetupChoice.vue', () => ({
  default: defineComponent({ setup: () => () => h('div', { 'data-test': 'add-app-ai' }) }),
}))
vi.mock('~/components/dashboard/AppOnboardingFlow.vue', () => ({
  default: defineComponent({
    props: {
      onboarding: Boolean,
      orgApiKeyAccess: String,
    },
    setup: props => () => h('div', {
      'data-test': 'app-onboarding',
      'data-onboarding': String(props.onboarding),
      'data-org-api-key-access': props.orgApiKeyAccess ?? '',
    }),
  }),
}))
vi.mock('~/components/security/SecurityAdvisoryMatchCard.vue', () => ({
  default: defineComponent({ setup: () => () => h('div', { 'data-test': 'advisory-card' }) }),
}))

const { default: BuildsPage } = await import('../src/pages/app/[app].builds.vue')
const { default: BundlePreviewPage } = await import('../src/pages/app/[app].bundle.[bundle].preview.vue')
const { default: ChannelPreviewPage } = await import('../src/pages/app/[app].channel.[channel].preview.vue')
const { default: BundleHistoryPage } = await import('../src/pages/app/[app].bundle.[bundle].history.vue')
const { default: BundlesNewPage } = await import('../src/pages/app/[app].bundles.new.vue')
const { default: AppNewPage } = await import('../src/pages/app/new.vue')
const { default: ObserveSecurityPage } = await import('../src/pages/app/[app].observe.security.vue')
const { default: SecurityUpdatesFeedPanel } = await import('../src/components/security/SecurityUpdatesFeedPanel.vue')
const { useChannelSubpage } = await import('../src/composables/useChannelRecord')
const { useDisplayStore } = await import('../src/stores/display')

let mountedApps: Array<{ app: App, container: HTMLElement }> = []

function mountComponent(component: Parameters<typeof createApp>[0], props: Record<string, unknown> = {}) {
  const container = document.createElement('div')
  document.body.appendChild(container)
  const app = createApp(component, props)
  const pinia = createPinia()
  app.use(pinia)
  app.use(createI18n({ legacy: false, locale: 'en', messages: { en: messages } }))
  app.component('PageLoader', defineComponent({ setup: () => () => h('div', { 'data-test': 'page-loader' }, 'loading') }))
  app.component('FailedCard', defineComponent({ setup: () => () => h('div', { 'data-test': 'failed-card' }) }))
  app.component('SectionIntro', defineComponent({ setup: (_, { slots }) => () => h('div', slots.actions?.()) }))
  app.component('BundlePreviewFrame', defineComponent({ props: ['appId', 'versionId', 'channelId', 'channelName'], setup: props => () => h('div', { 'data-test': 'preview-frame', 'data-app': props.appId, 'data-version': String(props.versionId ?? ''), 'data-channel': String(props.channelId ?? ''), 'data-channel-name': String(props.channelName ?? '') }) }))
  app.component('HistoryTable', defineComponent({ props: ['appId', 'bundleId'], setup: props => () => h('div', { 'data-test': 'history-table', 'data-app': props.appId, 'data-bundle': String(props.bundleId) }) }))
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
  await new Promise(resolve => setTimeout(resolve, 0))
  await nextTick()
}

beforeEach(() => {
  vi.clearAllMocks()
  orgState.currentOrganization = { gid: 'org-1' }
  routeState.query = {}
})

afterEach(() => {
  for (const entry of mountedApps) {
    entry.app.unmount()
    entry.container.remove()
  }
  mountedApps = []
})

it('offers a reload if the build setup chunk cannot load', async () => {
  const { asyncBuildComponent } = await import('../src/components/dashboard/asyncBuildComponent')
  const chunk = deferred<{ default: ReturnType<typeof defineComponent> }>()
  const { app, container } = mountComponent(asyncBuildComponent(() => chunk.promise))
  app.config.errorHandler = vi.fn()
  chunk.reject(new Error('Chunk unavailable'))
  await vi.waitFor(() => expect(container.querySelector('button')?.textContent).toBe('Reload'))
  expect(container.querySelector('output')).toBeNull()
})

it('loads build setup only for an empty app and discards a late import after navigation', async () => {
  const { createConsoleClient } = await import('../src/services/consoleClient')
  const chunk = deferred<void>()
  loadBuildTable.mockReturnValueOnce(chunk.promise)
  vi.stubGlobal('fetch', (_url: string, init: RequestInit) => {
    const query = JSON.parse(String(init.body))
    const appId = query.operations[1].args[1]
    if (query.name === 'apps')
      return Response.json({ data: { app_id: appId }, error: null })
    const rows = appId === 'com.example.empty' ? [] : [{ app_id: appId }]
    return Response.json({ data: rows, count: rows.length, error: null })
  })
  function visit(app: string) {
    routeState.path = `/app/${app}/builds`
    routeState.params = { app }
  }
  try {
    mocks.from.mockImplementation(createConsoleClient({ persistSession: false }).from)
    visit('com.example.built')
    const { container } = mountComponent(BuildsPage)
    await flushAsync()
    expect(container.querySelector('[data-test="build-stats"]')?.getAttribute('data-app')).toBe('com.example.built')
    expect(loadBuildTable).not.toHaveBeenCalled()

    visit('com.example.empty')
    await vi.waitFor(() => expect(loadBuildTable).toHaveBeenCalledOnce())
    expect(container.querySelector('output')?.textContent).toContain('Loading')
    expect(container.querySelector('[data-test="build-stats"]')).toBeNull()

    visit('com.example.other')
    await flushAsync()
    chunk.resolve()
    await vi.dynamicImportSettled()
    expect(container.querySelector('[data-test="build-table"]')).toBeNull()
    expect(container.querySelector('[data-test="build-stats"]')?.getAttribute('data-app')).toBe('com.example.other')

    visit('com.example.empty')
    await vi.waitFor(() => expect(container.querySelector('[data-test="build-table"]')?.getAttribute('data-app')).toBe('com.example.empty'))
  }
  finally {
    chunk.resolve()
    vi.unstubAllGlobals()
  }
})

describe('product rules round 6 frontend guards', () => {
  it('clears stale app state on [app].builds when switching to a missing app', async () => {
    const firstApp = deferred<{ data: { app_id: string } | null, error: unknown }>()
    const firstBuilds = deferred<{ data: { app_id: string }[], error: unknown }>()
    const secondApp = deferred<{ data: { app_id: string } | null, error: unknown }>()
    const secondBuilds = deferred<{ data: { app_id: string }[], error: unknown }>()

    mocks.from.mockImplementation((table: string) => ({
      select: () => ({
        eq: (_col: string, value: string) => {
          if (table === 'apps') {
            return { single: () => value === 'com.example.first' ? firstApp.promise : secondApp.promise }
          }
          return { order: () => ({ limit: () => value === 'com.example.first' ? firstBuilds.promise : secondBuilds.promise }) }
        },
      }),
    }))

    routeState.name = '/app/[app].builds'
    routeState.path = '/app/com.example.first/builds'
    routeState.params = { app: 'com.example.first' }

    const { container } = mountComponent(BuildsPage)
    firstApp.resolve({ data: { app_id: 'com.example.first' }, error: null })
    firstBuilds.resolve({ data: [{ app_id: 'com.example.first' }], error: null })
    await vi.waitFor(() => {
      expect(container.querySelector('[data-test="build-stats"]')?.getAttribute('data-app')).toBe('com.example.first')
    })

    // Navigate to a missing app: stale first app must be cleared instead of remaining on screen.
    routeState.path = '/app/com.example.missing/builds'
    routeState.params = { app: 'com.example.missing' }
    await nextTick()
    secondApp.resolve({ data: null, error: { code: 'PGRST116' } })
    secondBuilds.resolve({ data: [], error: null })

    await vi.waitFor(() => {
      expect(container.querySelector('[data-test="app-not-found"]')).not.toBeNull()
    })
  })

  it('checks one build, ignoring a delayed retry after switching to an empty app', async () => {
    const delayed = deferred<Response>()
    const readBuilds = vi.fn()
      .mockRejectedValueOnce(new TypeError('Network dropped'))
      .mockReturnValueOnce(delayed.promise)
      .mockResolvedValueOnce(Response.json({ data: [], error: null }))
      .mockResolvedValueOnce(Response.json({ data: [{ app_id: 'com.example.built' }], error: null }))
      .mockRejectedValue(new TypeError('Offline'))
    vi.useFakeTimers()
    vi.stubGlobal('fetch', (_url: string, init: RequestInit) => {
      const query = JSON.parse(String(init.body))
      if (query.name === 'apps')
        return Response.json({ data: { app_id: query.operations[1].args[1] }, error: null })
      return readBuilds(query)
    })
    try {
      mocks.from.mockImplementation(createConsoleClient({ persistSession: false }).from)
      routeState.path = '/app/com.example.slow/builds'
      routeState.params = { app: 'com.example.slow' }
      const { container } = mountComponent(BuildsPage)
      await vi.runAllTimersAsync()
      expect(readBuilds).toHaveBeenCalledTimes(2)
      for (const [query] of readBuilds.mock.calls) {
        expect(query).toMatchObject({
          name: 'build_requests',
          operations: [
            { method: 'select', args: ['app_id'] },
            { method: 'eq', args: ['app_id', 'com.example.slow'] },
            { method: 'order', args: ['created_at', { ascending: false }] },
            { method: 'limit', args: [1] },
          ],
        })
      }
      expect(container.querySelector('[data-test="build-table"]')).toBeNull()

      routeState.path = '/app/com.example.empty/builds'
      routeState.params = { app: 'com.example.empty' }
      await vi.runAllTimersAsync()
      expect(container.querySelector('[data-test="build-table"]')?.getAttribute('data-app')).toBe('com.example.empty')
      delayed.resolve(Response.json({ data: [{ app_id: 'com.example.slow' }], error: null }))
      await vi.runAllTimersAsync()
      expect(container.querySelector('[data-test="build-table"]')?.getAttribute('data-app')).toBe('com.example.empty')

      routeState.path = '/app/com.example.built/builds'
      routeState.params = { app: 'com.example.built' }
      await vi.runAllTimersAsync()
      expect(container.querySelector('[data-test="build-stats"]')?.getAttribute('data-app')).toBe('com.example.built')

      routeState.path = '/app/com.example.offline/builds'
      routeState.params = { app: 'com.example.offline' }
      await vi.runAllTimersAsync()
      expect(readBuilds).toHaveBeenCalledTimes(7)
      expect(container.querySelector('[data-test="build-stats"]')?.getAttribute('data-app')).toBe('com.example.offline')
    }
    finally {
      vi.useRealTimers()
      vi.unstubAllGlobals()
    }
  })

  it('ignores stale out-of-order responses and clears old bundle on [app].bundle.[bundle].preview', async () => {
    const firstBundle = deferred<{ data: Record<string, unknown> | null, error: unknown }>()
    const secondBundle = deferred<{ data: Record<string, unknown> | null, error: unknown }>()

    mocks.from.mockImplementation((table: string) => {
      if (table === 'apps') {
        return {
          select: () => ({
            eq: () => ({
              single: async () => ({ data: { app_id: 'com.example.app', allow_preview: true }, error: null }),
            }),
          }),
        }
      }
      return {
        select: () => ({
          eq: () => ({
            eq: (_col: string, bundleId: number) => ({
              single: () => bundleId === 1 ? firstBundle.promise : secondBundle.promise,
            }),
          }),
        }),
      }
    })

    routeState.name = '/app/[app].bundle.[bundle].preview'
    routeState.path = '/app/com.example.app/bundle/1/preview'
    routeState.params = { app: 'com.example.app', bundle: '1' }

    const { container, pinia } = mountComponent(BundlePreviewPage)
    const displayStore = useDisplayStore(pinia)
    await nextTick()

    // Navigate to bundle 2 before bundle 1 resolves.
    routeState.path = '/app/com.example.app/bundle/2/preview'
    routeState.params = { app: 'com.example.app', bundle: '2' }
    await nextTick()

    secondBundle.resolve({ data: { id: 2, app_id: 'com.example.app', name: '2.0.0', manifest_count: 10, session_key: null }, error: null })
    await vi.waitFor(() => {
      expect(container.querySelector('[data-test="preview-frame"]')?.getAttribute('data-version')).toBe('2')
      expect(displayStore.NavTitle).toBe('2.0.0')
    })

    // Late resolution of bundle 1 must not clobber bundle 2.
    firstBundle.resolve({ data: { id: 1, app_id: 'com.example.app', name: '1.0.0', manifest_count: 10, session_key: null }, error: null })
    await flushAsync()
    expect(container.querySelector('[data-test="preview-frame"]')?.getAttribute('data-version')).toBe('2')
    expect(displayStore.NavTitle).toBe('2.0.0')

    // Navigating to an invalid bundle id must clear stale bundle and show not-found.
    routeState.path = '/app/com.example.app/bundle/not-a-number/preview'
    routeState.params = { app: 'com.example.app', bundle: 'not-a-number' }
    await vi.waitFor(() => {
      expect(container.querySelector('[data-test="empty-state"]')).not.toBeNull()
    })
  })

  it('guards [app].channel.[channel].preview against stale responses and off-route triggers', async () => {
    const firstChannel = deferred<{ data: Record<string, unknown> | null, error: unknown }>()
    const secondChannel = deferred<{ data: Record<string, unknown> | null, error: unknown }>()

    mocks.from.mockImplementation((table: string) => {
      if (table === 'apps') {
        return {
          select: () => ({
            eq: () => ({
              single: async () => ({ data: { app_id: 'com.example.app', allow_preview: true }, error: null }),
            }),
          }),
        }
      }
      return {
        select: () => ({
          eq: () => ({
            eq: (_col: string, channelId: number) => ({
              single: () => channelId === 10 ? firstChannel.promise : secondChannel.promise,
            }),
          }),
        }),
      }
    })

    routeState.name = '/app/[app].channel.[channel].preview'
    routeState.path = '/app/com.example.app/channel/10/preview'
    routeState.params = { app: 'com.example.app', channel: '10' }

    const { container, pinia } = mountComponent(ChannelPreviewPage)
    const displayStore = useDisplayStore(pinia)
    await nextTick()

    routeState.path = '/app/com.example.app/channel/20/preview'
    routeState.params = { app: 'com.example.app', channel: '20' }
    await nextTick()

    secondChannel.resolve({ data: { id: 20, app_id: 'com.example.app', name: 'beta', version: { id: 2, name: '2.0.0', manifest_count: 5, session_key: null } }, error: null })
    await vi.waitFor(() => {
      expect(container.querySelector('[data-test="preview-frame"]')?.getAttribute('data-channel')).toBe('20')
      expect(container.querySelector('[data-test="preview-frame"]')?.getAttribute('data-channel-name')).toBe('beta')
      expect(displayStore.NavTitle).toBe('beta')
    })

    firstChannel.resolve({ data: { id: 10, app_id: 'com.example.app', name: 'prod', version: { id: 1, name: '1.0.0', manifest_count: 5, session_key: null } }, error: null })
    await flushAsync()
    expect(container.querySelector('[data-test="preview-frame"]')?.getAttribute('data-channel')).toBe('20')
    expect(container.querySelector('[data-test="preview-frame"]')?.getAttribute('data-channel-name')).toBe('beta')
    expect(displayStore.NavTitle).toBe('beta')
  })

  it('clears stale version on [app].bundle.[bundle].history when navigating to a missing bundle', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      mocks.from.mockImplementation(() => ({
        select: () => ({
          eq: () => ({
            eq: (_col: string, bundleId: number) => ({
              single: async () => bundleId === 1
                ? { data: { id: 1, app_id: 'com.example.app', name: '1.0.0' }, error: null }
                : { data: null, error: { code: 'PGRST116' } },
            }),
          }),
        }),
      }))

      routeState.name = '/app/[app].bundle.[bundle].history'
      routeState.path = '/app/com.example.app/bundle/1/history'
      routeState.params = { app: 'com.example.app', bundle: '1' }

      const { container } = mountComponent(BundleHistoryPage)
      await vi.waitFor(() => {
        expect(container.querySelector('[data-test="history-table"]')?.getAttribute('data-bundle')).toBe('1')
      })

      routeState.path = '/app/com.example.app/bundle/999/history'
      routeState.params = { app: 'com.example.app', bundle: '999' }
      await vi.waitFor(() => {
        expect(container.querySelector('[data-test="empty-state"]')).not.toBeNull()
      })
    }
    finally {
      errorSpy.mockRestore()
    }
  })

  it('does not treat a failed count query as onboarding=true on bundles.new or app/new', async () => {
    mocks.from.mockImplementation((table: string) => {
      if (table === 'app_versions') {
        return {
          select: () => ({
            eq: () => ({
              eq: () => ({
                eq: () => ({
                  neq: async () => ({ count: null, error: { message: 'timeout' } }),
                }),
              }),
            }),
          }),
        }
      }
      return {
        select: () => ({
          eq: async () => ({ count: null, error: { message: 'timeout' } }),
        }),
      }
    })

    routeState.name = '/app/[app].bundles.new'
    routeState.path = '/app/com.example.app/bundles/new'
    routeState.params = { app: 'com.example.app' }
    const { container: bundlesContainer } = mountComponent(BundlesNewPage)
    await vi.waitFor(() => {
      expect(bundlesContainer.querySelector('[data-test="steps-bundle"]')?.getAttribute('data-onboarding')).toBe('false')
    })

    routeState.name = '/app/new'
    routeState.path = '/app/new'
    routeState.params = {}
    mocks.checkAgentKeyAvailability.mockResolvedValueOnce('error')
    const { container: appNewContainer } = mountComponent(AppNewPage)
    await vi.waitFor(() => {
      const el = appNewContainer.querySelector('[data-test="app-onboarding"]')
      expect(el?.getAttribute('data-onboarding')).toBe('false')
      expect(el?.getAttribute('data-org-api-key-access')).toBe('error')
    })

    mocks.checkAgentKeyAvailability.mockResolvedValueOnce('denied')
    const { container: deniedAppNewContainer } = mountComponent(AppNewPage)
    await vi.waitFor(() => {
      const el = deniedAppNewContainer.querySelector('[data-test="app-onboarding"]')
      expect(el?.getAttribute('data-org-api-key-access')).toBe('denied')
    })
  })

  it('clears loading state when observe.security app query or security feed fetch rejects', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      mocks.from.mockImplementation(() => ({
        select: () => ({
          eq: () => ({
            single: async () => {
              throw new Error('network down')
            },
          }),
        }),
      }))
      mocks.fetchSecurityUpdatesFeed.mockRejectedValueOnce(new Error('advisory feed unreachable'))

      routeState.name = '/app/[app].observe.security'
      routeState.path = '/app/com.example.app/observe/security'
      routeState.params = { app: 'com.example.app' }

      const { container: pageContainer } = mountComponent(ObserveSecurityPage)
      await vi.waitFor(() => {
        const frame = pageContainer.querySelector('[data-test="app-page-frame"]')
        expect(frame?.getAttribute('data-loading')).toBe('false')
        expect(frame?.getAttribute('data-found')).toBe('false')
      })

      const { container: panelContainer } = mountComponent(SecurityUpdatesFeedPanel, { appId: 'com.example.app' })
      await vi.waitFor(() => {
        expect(panelContainer.querySelector('[role="alert"]')).not.toBeNull()
        expect(panelContainer.querySelector('[role="status"]')).toBeNull()
      })
    }
    finally {
      errorSpy.mockRestore()
    }
  })

  it('renders AppPageNotFound on [app].bundle.[bundle].preview when app lookup fails', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      mocks.from.mockImplementation((table: string) => {
        if (table === 'apps') {
          return {
            select: () => ({
              eq: () => ({
                single: async () => ({ data: null, error: { code: 'PGRST116' } }),
              }),
            }),
          }
        }
        return {
          select: () => ({
            eq: () => ({
              eq: () => ({
                single: async () => ({ data: { id: 2, app_id: 'com.example.app', name: '2.0.0', manifest_count: 5, session_key: null }, error: null }),
              }),
            }),
          }),
        }
      })

      routeState.name = '/app/[app].bundle.[bundle].preview'
      routeState.path = '/app/com.example.app/bundle/2/preview'
      routeState.params = { app: 'com.example.app', bundle: '2' }

      const { container } = mountComponent(BundlePreviewPage)
      await vi.waitFor(() => {
        expect(container.querySelector('[data-test="app-not-found"]')).not.toBeNull()
      })
    }
    finally {
      errorSpy.mockRestore()
    }
  })

  it('clears stale channel and invalidates in-flight reads when navigating to an invalid channel id', async () => {
    const channel10 = deferred<{ data: Record<string, unknown> | null, error: unknown }>()
    mocks.from.mockImplementation(() => ({
      select: () => ({
        eq: () => ({
          single: () => channel10.promise,
        }),
      }),
    }))

    routeState.name = '/app/[app].channel.[channel].history'
    routeState.path = '/app/com.example.app/channel/10/history'
    routeState.params = { app: 'com.example.app', channel: '10' }

    const Harness = defineComponent({
      setup() {
        const state = useChannelSubpage<{ id: number, name: string }>(routeState, '/history')
        return () => h('div', {
          'data-test': 'channel-subpage',
          'data-loading': String(state.loading.value),
          'data-channel': state.channel.value ? String(state.channel.value.id) : 'none',
        })
      },
    })

    const { container } = mountComponent(Harness)
    await nextTick()

    // Navigate to invalid channel id while channel 10 read is still in flight.
    routeState.path = '/app/com.example.app/channel/-1/history'
    routeState.params = { app: 'com.example.app', channel: '-1' }
    await vi.waitFor(() => {
      const el = container.querySelector('[data-test="channel-subpage"]')
      expect(el?.getAttribute('data-loading')).toBe('false')
      expect(el?.getAttribute('data-channel')).toBe('none')
    })

    // Late resolution of channel 10 must not restore stale channel state.
    channel10.resolve({ data: { id: 10, name: 'prod' }, error: null })
    await flushAsync()
    expect(container.querySelector('[data-test="channel-subpage"]')?.getAttribute('data-channel')).toBe('none')
  })
})
