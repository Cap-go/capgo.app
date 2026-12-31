// @vitest-environment happy-dom
import type { App } from 'vue'
import { createPinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createApp, defineComponent, h, nextTick } from 'vue'
import { createI18n } from 'vue-i18n'
import messages from '../messages/en.json'

const mocks = vi.hoisted(() => ({
  getSession: vi.fn(),
  fetch: vi.fn(),
  toastError: vi.fn(),
}))

vi.mock('vue-router', () => ({
  useRoute: () => ({
    path: '/app/com.demo.app/observe/errors',
    params: { app: 'com.demo.app' },
    query: {},
  }),
  useRouter: () => ({
    push: vi.fn(),
    replace: vi.fn(),
  }),
}))

vi.mock('vue-sonner', () => ({
  toast: {
    error: mocks.toastError,
    success: vi.fn(),
    warning: vi.fn(),
  },
}))

vi.mock('~/services/console', () => ({
  getConsoleApiHost: () => 'https://api.example.test',
  useConsole: () => ({
    auth: {
      getSession: mocks.getSession,
    },
  }),
}))

vi.mock('~/utils/consoleApiHost', () => ({
  getConsoleApiHost: () => 'https://api.example.test',
}))

vi.mock('~/utils/permissions', () => ({
  checkPermissions: () => true,
  hasOrgAccess: () => true,
}))

vi.mock('~/stores/auth', () => ({
  useAuthStore: () => ({
    permissions: [],
    current_org: { id: 'org-demo' },
  }),
}))

vi.mock('~/components/Spinner.vue', () => ({
  default: defineComponent({
    name: 'Spinner',
    render: () => h('span', { 'data-test': 'spinner' }),
  }),
}))

vi.mock('~/components/InfoPopover.vue', () => ({
  default: defineComponent({
    name: 'InfoPopover',
    render: () => h('span'),
  }),
}))

vi.mock('~/components/dashboard/ReleaseLiveCard.vue', () => ({
  default: defineComponent({
    name: 'ReleaseLiveCard',
    props: ['eyebrow', 'headline', 'detail'],
    render() {
      return h('div', { 'data-test': 'live-card' }, [this.eyebrow, this.headline, this.detail])
    },
  }),
}))

vi.mock('~/components/dashboard/ReleaseLiveChart.vue', () => ({
  default: defineComponent({
    name: 'ReleaseLiveChart',
    render: () => h('div', { 'data-test': 'live-chart' }),
  }),
}))

const { default: ReleaseLivePanel } = await import('../src/components/dashboard/ReleaseLivePanel.vue')

let app: App | null = null
let container: HTMLDivElement | null = null

async function flushPromises() {
  for (let i = 0; i < 8; i++) {
    await Promise.resolve()
    await nextTick()
  }
}

function makeLivePayload(deployedAt: string, truncated = false) {
  return {
    channels: [{ id: 1, name: 'production', is_default: true }],
    recent_deployments: [],
    release: {
      version: '2.0.0',
      channel_id: 1,
      channel_name: 'production',
      deployed_at: deployedAt,
      previous_version: '1.0.0',
    },
    window: {
      start: new Date(Date.now() - 3600_000).toISOString(),
      end: new Date().toISOString(),
      bucket_minutes: 5,
      truncated,
    },
    totals: { get: 0, install: 0, fail: 0 },
    series: [],
    adoption: { devices_on_release: 0, total_devices: 10, percent: 0 },
    success_rate: null,
    failed_devices: { total: 0, recovered: 0, stuck: 0 },
    failures: [],
    source: 'analytics_engine',
  }
}

function mountPanel(dense = false) {
  const actions = vi.fn(() => h('button', 'Action'))
  container = document.createElement('div')
  document.body.appendChild(container)
  const i18n = createI18n({
    legacy: false,
    locale: 'en',
    messages: { en: messages },
  })
  app = createApp(defineComponent({
    render: () => h(ReleaseLivePanel, {
      appId: 'com.demo.app',
      orgId: 'org-demo',
      version: '2.0.0',
      channelId: 1,
      dense,
    }, { actions }),
  }))
  const linkStub = defineComponent({
    render() { return h('a', this.$slots.default?.()) },
  })
  app.component('RouterLink', linkStub)
  app.component('router-link', linkStub)
  app.use(createPinia())
  app.use(i18n)
  app.mount(container)
  return actions
}

describe('ReleaseLivePanel zero-activity states', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.getSession.mockResolvedValue({
      data: { session: { access_token: 'demo-jwt' } },
      error: null,
    })
    vi.stubGlobal('fetch', mocks.fetch)
  })

  afterEach(() => {
    vi.unstubAllGlobals()
    app?.unmount()
    vi.useRealTimers()
    app = null
    container?.remove()
    container = null
  })

  it.each([true, false])('ticks without rendering header actions and settles at ten minutes (dense=%s)', async (dense) => {
    vi.useFakeTimers()
    const deployedAt = new Date(Date.now() - 598_000).toISOString()
    mocks.fetch.mockResolvedValue(new Response(JSON.stringify(makeLivePayload(deployedAt))))
    const actions = mountPanel(dense)
    await flushPromises()
    const label = () => container?.querySelector('header .tabular-nums')?.textContent
    expect(label()).toBe('Updated 0s ago')
    actions.mockClear()

    await vi.advanceTimersByTimeAsync(1000)
    expect(label()).toBe('Updated 1s ago')
    expect(actions).not.toHaveBeenCalled()
    expect(container?.textContent).toContain(messages['release-live-waiting'])

    await vi.advanceTimersByTimeAsync(1000)
    expect(label()).toBe('Updated 2s ago')
    expect(container?.textContent).toContain(messages['release-live-no-activity'])
    expect(mocks.fetch).toHaveBeenCalledTimes(1)
  })

  it('shows the waiting spinner for a newly deployed release (< 10 minutes old)', async () => {
    const deployedAt = new Date(Date.now() - 2 * 60_000).toISOString()
    mocks.fetch.mockResolvedValue(new Response(JSON.stringify(makeLivePayload(deployedAt, false)), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    }))

    mountPanel()
    await flushPromises()

    expect(container?.querySelector('[data-test="spinner"]')).not.toBeNull()
    expect(container?.textContent).toContain(messages['release-live-waiting'])
  })

  it('shows a settled empty state without a spinner for an older release with no activity', async () => {
    const deployedAt = new Date(Date.now() - 45 * 60_000).toISOString()
    mocks.fetch.mockResolvedValue(new Response(JSON.stringify(makeLivePayload(deployedAt, false)), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    }))

    mountPanel()
    await flushPromises()

    expect(container?.querySelector('[data-test="spinner"]')).toBeNull()
    expect(container?.textContent).toContain(messages['release-live-no-activity'])
    expect(container?.textContent).toContain(messages['release-live-no-activity-help'])
    expect(container?.textContent).not.toContain(messages['release-live-waiting'])
  })

  it('mentions the 72-hour window when an older release window is truncated', async () => {
    const deployedAt = new Date(Date.now() - 96 * 60 * 60_000).toISOString()
    mocks.fetch.mockResolvedValue(new Response(JSON.stringify(makeLivePayload(deployedAt, true)), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    }))

    mountPanel()
    await flushPromises()

    expect(container?.querySelector('[data-test="spinner"]')).toBeNull()
    expect(container?.textContent).toContain(messages['release-live-no-activity-window'])
  })
})
