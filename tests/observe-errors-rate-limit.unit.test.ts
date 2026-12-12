// @vitest-environment happy-dom
import type { App } from 'vue'
import { createPinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createApp, defineComponent, h, nextTick, reactive, ref } from 'vue'
import { createI18n } from 'vue-i18n'
import messages from '../messages/en.json'
import { FunctionsHttpError } from '../src/services/consoleClient'

const mocks = vi.hoisted(() => ({
  invokeCapgoApi: vi.fn(),
  toastError: vi.fn(),
  routerPush: vi.fn(),
  routerReplace: vi.fn(),
}))

const route = reactive<{ path: string, params: Record<string, string>, query: Record<string, string | undefined> }>({
  path: '/app/com.demo.app/observe/errors',
  params: { app: 'com.demo.app' },
  query: {},
})

vi.mock('vue-router', () => ({
  useRoute: () => route,
  useRouter: () => ({
    push: mocks.routerPush,
    replace: mocks.routerReplace,
  }),
}))

vi.mock('vue-sonner', () => ({
  toast: {
    error: mocks.toastError,
    success: vi.fn(),
    warning: vi.fn(),
  },
}))

vi.mock('~/services/capgoApi', () => ({
  invokeCapgoApi: mocks.invokeCapgoApi,
}))

vi.mock('~/services/console', () => ({
  useConsole: () => ({
    auth: {
      getSession: async () => ({
        data: { session: { access_token: 'demo-jwt' } },
        error: null,
      }),
    },
    from: (table: string) => ({
      select: () => ({
        eq: () => {
          if (table === 'apps') {
            return {
              single: async () => ({
                data: { app_id: 'com.demo.app', name: 'Demo App', owner_org: 'org-demo' },
                error: null,
              }),
            }
          }
          return {
            eq: () => ({
              order: () => ({
                limit: async () => ({ data: [{ name: '1.0.0' }], error: null }),
              }),
            }),
          }
        },
      }),
    }),
  }),
}))

vi.mock('~/composables/useAppPage', () => ({
  useAppPage: () => ({
    appId: ref('com.demo.app'),
    appData: ref({ app_id: 'com.demo.app', name: 'Demo App', owner_org: 'org-demo' }),
    isLoadingApp: ref(false),
    appNotFound: ref(false),
  }),
}))

vi.mock('~/services/apps', () => ({
  useAppsStore: () => ({
    apps: [{ app_id: 'com.demo.app', name: 'Demo App', owner_org: 'org-demo' }],
  }),
}))

vi.mock('~/services/channels', () => ({
  useChannelsStore: () => ({
    channels: [],
    fetchChannels: vi.fn(async () => {}),
  }),
}))

vi.mock('~/stores/auth', () => ({
  useAuthStore: () => ({
    permissions: [],
    current_org: { id: 'org-demo' },
  }),
}))

vi.mock('~/utils/permissions', () => ({
  checkPermissions: () => true,
  hasOrgAccess: () => true,
}))

vi.mock('~/components/dashboard/AppPageFrame.vue', () => ({
  default: defineComponent({ render() { return h('div', this.$slots.default?.()) } }),
}))
vi.mock('~/components/PageHeader.vue', () => ({
  default: defineComponent({ render() { return h('div', [this.$slots.default?.(), this.$slots.actions?.()]) } }),
}))
vi.mock('~/components/observe/ObserveViewSwitch.vue', () => ({
  default: defineComponent({ render: () => h('div') }),
}))
vi.mock('~/components/dashboard/DeviceDataCollectionGate.vue', () => ({
  default: defineComponent({ render() { return h('div', this.$slots.default?.()) } }),
}))
vi.mock('~/components/dashboard/PeriodDaySelector.vue', () => ({
  default: defineComponent({ render: () => h('div') }),
}))
vi.mock('~/components/dashboard/ReleaseLivePanel.vue', () => ({
  default: defineComponent({ render: () => h('div') }),
}))
vi.mock('~/components/PageLoader.vue', () => ({
  default: defineComponent({ render: () => h('div', { 'data-test': 'page-loader' }) }),
}))
vi.mock('~/components/Spinner.vue', () => ({
  default: defineComponent({ render: () => h('span', { 'data-test': 'spinner' }) }),
}))
vi.mock('~/components/EmptyState.vue', () => ({
  default: defineComponent({ render: () => h('div', { 'data-test': 'empty-state' }) }),
}))
vi.mock('~/components/InfoPopover.vue', () => ({
  default: defineComponent({ render: () => h('span') }),
}))

const { default: ObserveErrorsPage } = await import('../src/pages/app/[app].observe.errors.vue')

let app: App | null = null
let container: HTMLDivElement | null = null

async function flushPromises() {
  for (let i = 0; i < 10; i++) {
    await Promise.resolve()
    await nextTick()
  }
}

function mountPage() {
  container = document.createElement('div')
  document.body.appendChild(container)
  const i18n = createI18n({
    legacy: false,
    locale: 'en',
    messages: { en: messages },
  })
  app = createApp(defineComponent({
    render: () => h(ObserveErrorsPage),
  }))
  app.use(createPinia())
  app.use(i18n)
  app.mount(container)
}

describe('[app].observe.errors.vue rate-limit feedback', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  afterEach(() => {
    vi.restoreAllMocks()
    app?.unmount()
    app = null
    container?.remove()
    container = null
  })

  it('surfaces retry-after guidance when /private/stats/insights returns 429', async () => {
    const response = new Response(JSON.stringify({
      error: 'too_many_requests',
      moreInfo: {
        reason: 'too_many_failed_auth_attempts',
        retryAfterSeconds: 180,
      },
    }), {
      status: 429,
      headers: {
        'content-type': 'application/json',
        'Retry-After': '420',
      },
    })
    mocks.invokeCapgoApi.mockResolvedValue({
      data: null,
      error: new FunctionsHttpError(response),
    })

    mountPage()
    await flushPromises()

    expect(container?.textContent).toContain('Too many requests. Please wait about 3 min and try again.')
    expect(mocks.toastError).toHaveBeenCalledWith('Too many requests. Please wait about 3 min and try again.')
  })

  it.each([
    ['invalid JSON', '45', 'Too many requests. Please wait 45s and try again.'],
    [JSON.stringify({ rateLimitResetAt: new Date(Date.now() + 150_000).toISOString() }), '', 'Too many requests. Please wait about 3 min and try again.'],
    ['{}', '', messages['failed-to-fetch-log-insights-rate-limited']],
  ])('handles 429 body %s and Retry-After %s', async (body, header, expected) => {
    const response = new Response(body, { status: 429, headers: { 'Retry-After': header } })
    mocks.invokeCapgoApi.mockResolvedValue({ data: null, error: new FunctionsHttpError(response) })
    mountPage()
    await flushPromises()
    expect(container?.textContent).toContain(expected)
  })

  it.each([
    ['Wed, 01 Jan 2025 00:01:30 GMT', 'Too many requests. Please wait about 2 min and try again.'],
    ['Tue, 31 Dec 2024 23:59:59 GMT', messages['failed-to-fetch-log-insights-rate-limited']],
    ['90invalid', messages['failed-to-fetch-log-insights-rate-limited']],
  ])('handles a header-only 429 with Retry-After %s', async (header, expected) => {
    vi.spyOn(Date, 'now').mockReturnValue(Date.parse('2025-01-01T00:00:00Z'))
    const response = new Response(null, { status: 429, headers: { 'Retry-After': header } })
    mocks.invokeCapgoApi.mockResolvedValue({ data: null, error: new FunctionsHttpError(response) })
    mountPage()
    await flushPromises()
    expect(container?.textContent).toContain(expected)
  })

  it('falls back to generic error copy for non-429 failures', async () => {
    const response = new Response(JSON.stringify({ error: 'internal_error' }), {
      status: 500,
      headers: { 'content-type': 'application/json' },
    })
    mocks.invokeCapgoApi.mockResolvedValue({
      data: null,
      error: new FunctionsHttpError(response),
    })

    mountPage()
    await flushPromises()

    expect(container?.textContent).toContain(messages['failed-to-fetch-log-insights'])
  })
})
