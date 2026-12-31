// @vitest-environment happy-dom

import type { App } from 'vue'
import { createPinia, defineStore } from 'pinia'
import { afterEach, assert, beforeEach, describe, expect, it, vi } from 'vitest'
import { createApp, nextTick } from 'vue'
import { createI18n } from 'vue-i18n'
import Usage from '../src/components/dashboard/Usage.vue'
import { useDashboardAppsStore } from '../src/stores/dashboardApps'
import { useMainStore } from '../src/stores/main'
import { useOrganizationStore } from '../src/stores/organization'

const mocks = vi.hoisted(() => {
  const query: Record<string, string> = {}
  return { refresh: vi.fn(), fetchOrgState: vi.fn(), requestAppRefresh: vi.fn(), fetchAppState: vi.fn(), plans: vi.fn(), updateDashboard: vi.fn(), replace: vi.fn(), fetchApps: vi.fn(), query }
})
vi.mock('~/stores/main', () => ({
  useMainStore: defineStore('usage-loading-main', {
    state: () => ({
      dashboardFetched: true,
      dashboardOrgId: 'org-first' as string | null,
      dashboardPlanOrgId: 'org-first' as string | null,
      dashboard: [
        { date: '2026-10-29', mau: 5, storage: 0, storage_byte_hours: 0, bandwidth: 0 },
        { date: '2026-09-29', mau: 99, storage: 0, storage_byte_hours: 0, bandwidth: 0 },
      ],
      dashboardByapp: [],
      plans: [],
    }),
    actions: { updateDashboard: () => mocks.updateDashboard(), filterDashboard() { return this.dashboard } },
  }),
}))
vi.mock('~/stores/organization', () => ({
  useOrganizationStore: defineStore('usage-loading-org', {
    state: () => ({ currentOrganization: {
      gid: 'org-first',
      subscription_start: '2026-10-01T00:00:00Z',
      subscription_end: '2026-11-01T00:00:00Z',
      stats_updated_at: '2026-10-29T12:00:00Z',
    } }),
    actions: { getOrgByAppId: () => undefined },
  }),
}))
vi.mock('~/stores/dashboardApps', () => ({
  useDashboardAppsStore: defineStore('usage-loading-apps', {
    state: () => ({ currentOrgId: 'org-first', isLoaded: true, apps: [{ app_id: 'com.example.app' }], appIds: ['com.example.app'], appNames: {} }),
    actions: { fetchApps: (force?: boolean) => mocks.fetchApps(force) },
  }),
}))
vi.mock('~/stores/dialogv2', () => ({ useDialogV2Store: () => ({}) }))
vi.mock('~/services/dashboardRefresh', async (importOriginal) => ({
  ...await importOriginal<typeof import('../src/services/dashboardRefresh')>(),
  fetchAppChartRefreshState: (appId: string) => mocks.fetchAppState(appId),
  fetchOrgChartRefreshState: (orgId: string) => mocks.fetchOrgState(orgId),
  requestAppChartRefresh: (appId: string) => mocks.requestAppRefresh(appId),
  requestOrgChartRefresh: (orgId: string) => mocks.refresh(orgId),
}))
vi.mock('~/services/console', () => ({ getPlans: () => mocks.plans() }))
vi.mock('~/services/capgoApi', () => ({ invokeCapgoApi: vi.fn() }))
vi.mock('vue-router', () => ({ useRoute: () => ({ query: mocks.query }), useRouter: () => ({ replace: mocks.replace }) }))
vi.mock('../src/components/dashboard/UsageCard.vue', async () => {
  const { defineComponent, h } = await import('vue')
  return { default: defineComponent({
    props: ['isLoading', 'isRefreshing', 'errorMessage', 'data'],
    setup: (props, { slots }) => () => h('section', {
      'data-test': 'usage-card',
      'data-loading': String(props.isLoading),
      'data-error': String(!!props.errorMessage),
    }, [h('span', JSON.stringify(props.data)), slots.header?.()]),
  }) }
})
vi.mock('../src/components/dashboard/UpdateStatsCard.vue', () => ({ default: { props: ['reloadTrigger'], template: '<div data-test="independent-updates" :data-reload="reloadTrigger" />' } }))
vi.mock('../src/components/dashboard/DeploymentStatsCard.vue', () => ({ default: { props: ['reloadTrigger'], template: '<div data-test="independent-deployments" :data-reload="reloadTrigger" />' } }))

let mounted: App | undefined
let container: HTMLDivElement

async function flush() {
  for (let turn = 0; turn < 12; turn++) {
    await Promise.resolve()
    await nextTick()
  }
}

beforeEach(() => {
  vi.resetAllMocks()
  vi.useFakeTimers()
  vi.setSystemTime(new Date('2026-10-29T12:00:00Z'))
  mocks.plans.mockImplementation(() => new Promise(() => {}))
  mocks.updateDashboard.mockResolvedValue(undefined)
  mocks.fetchApps.mockResolvedValue(undefined)
  mocks.query = {}
  container = document.createElement('div')
  window.history.replaceState({}, '', '/')
})
afterEach(() => {
  mounted?.unmount()
  mounted = undefined
  vi.useRealTimers()
})

function mountUsage(ready = true, planReady = true, appId?: string, appStatsRefreshRequestedAt: string | null = null) {
  const pinia = createPinia()
  const main = useMainStore(pinia)
  if (!planReady)
    main.dashboardPlanOrgId = null
  if (!ready) {
    main.dashboardFetched = false
    main.dashboardOrgId = null
    main.dashboard = []
  }
  mounted = createApp(Usage, {
    appId,
    appStatsRefreshRequestedAt,
    appStatsUpdatedAt: appId ? '2026-10-29T12:00:00Z' : null,
  })
  mounted.use(pinia)
  mounted.use(createI18n({ legacy: false, locale: 'en', missingWarn: false, fallbackWarn: false, messages: { en: {} } }))
  mounted.component('BundleUploadsCard', { props: ['reloadTrigger'], template: '<div data-test="independent-uploads" :data-reload="reloadTrigger" />' })
  mounted.mount(container)
  return pinia
}

describe('independent global usage loading', () => {
  it('excludes aggregate rows before the UTC window', async () => {
    mountUsage()
    await flush()
    expect(container.querySelector('[data-test="usage-card"] span')?.textContent).not.toContain('99')
  })

  it('keeps yesterday in its UTC slot when changing periods across midnight', async () => {
    mountUsage()
    await flush()
    const values = () => JSON.parse(container.querySelector('[data-test="usage-card"] span')!.textContent!)
    expect(values().at(-1)).toBe(5)
    vi.setSystemTime(new Date('2026-10-30T00:01:00Z'))
    container.querySelector<HTMLButtonElement>('[aria-label="billing-period"]')!.click()
    await flush()
    expect(values().slice(-2)).toEqual([5, null])
  })

  it('caps automatic refresh backoff and stops retrying after success', async () => {
    const errorLog = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      mocks.refresh.mockRejectedValue(new TypeError('Failed to fetch'))
      vi.setSystemTime(new Date('2026-10-29T12:15:00Z'))
      mountUsage()
      await flush()
      // The first five attempts happen at minutes 0, 1, 3, 7 and 15.
      await vi.advanceTimersByTimeAsync(22 * 60_000)
      expect(mocks.refresh).toHaveBeenCalledTimes(5)
      mocks.refresh.mockResolvedValue({ requested_at: null })
      await vi.advanceTimersByTimeAsync(60_000)
      expect(mocks.refresh).toHaveBeenCalledTimes(6)
      await vi.advanceTimersByTimeAsync(10 * 60_000)
      expect(mocks.refresh).toHaveBeenCalledTimes(6)
    }
    finally {
      errorLog.mockRestore()
    }
  })

  it.each([false, true])('ignores a pending refresh after switching organizations (switch back: %s)', async (switchBack) => {
    let finish!: (result: { requested_at: string }) => void
    mocks.refresh.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve }))
      .mockResolvedValue({ requested_at: null })
    vi.setSystemTime(new Date('2026-10-29T12:15:00Z'))
    const org = useOrganizationStore(mountUsage())
    await flush()
    expect(mocks.refresh).toHaveBeenCalledWith('org-first')
    const organization = org.currentOrganization
    assert(organization)
    organization.gid = 'org-second'
    await flush()
    expect(mocks.refresh).toHaveBeenLastCalledWith('org-second')

    if (switchBack) {
      organization.gid = 'org-first'
      await flush()
      expect(mocks.refresh).toHaveBeenLastCalledWith('org-first')
    }

    finish({ requested_at: new Date().toISOString() })
    await flush()
    expect(organization.stats_refresh_requested_at ?? null).toBeNull()
  })

  it('backs off failed automatic refreshes without delaying another organization', async () => {
    const errorLog = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      mocks.refresh.mockRejectedValue(new TypeError('Failed to fetch'))
      vi.setSystemTime(new Date('2026-10-29T12:15:00Z'))
      const org = useOrganizationStore(mountUsage())
      await flush()
      expect(mocks.refresh).toHaveBeenCalledOnce()
      await vi.advanceTimersByTimeAsync(50_000)
      expect(mocks.refresh).toHaveBeenCalledOnce()
      await vi.advanceTimersByTimeAsync(10_000)
      expect(mocks.refresh).toHaveBeenCalledTimes(2)
      await vi.advanceTimersByTimeAsync(110_000)
      expect(mocks.refresh).toHaveBeenCalledTimes(2)

      assert.isDefined(org.currentOrganization)
      org.currentOrganization.gid = 'org-second'
      await flush()
      expect(mocks.refresh).toHaveBeenLastCalledWith('org-second')
      expect(mocks.refresh).toHaveBeenCalledTimes(3)
    }
    finally {
      errorLog.mockRestore()
    }
  })

  it('leaves activity charts to the app page without mounting organization-wide copies', async () => {
    mountUsage(true, true, 'com.example.app')
    await flush()

    expect(container.querySelectorAll('[data-test="usage-card"]')).toHaveLength(3)
    expect(container.querySelectorAll('[data-test^="independent-"]')).toHaveLength(0)
  })

  it('renders available usage without waiting for the plan request or an artificial delay', async () => {
    mountUsage()
    await flush()

    expect(container.querySelector('[data-test="usage-card"]')?.getAttribute('data-loading')).toBe('false')
    expect(container.querySelector('[data-test="usage-card"]')?.textContent).toContain('5')
    expect(container.querySelector('[data-test="independent-uploads"]')).not.toBeNull()
    expect(container.querySelector('[data-test="independent-updates"]')).not.toBeNull()
    expect(container.querySelector('[data-test="independent-deployments"]')).not.toBeNull()
  })

  it('retries an incomplete recommendation without hiding available metrics', async () => {
    mocks.updateDashboard.mockImplementationOnce(() => new Promise(() => {}))
    mountUsage(true, false)
    await flush()

    expect(mocks.updateDashboard).toHaveBeenCalledOnce()
    expect(container.querySelector('[data-test="usage-card"]')?.getAttribute('data-loading')).toBe('false')
    expect(container.querySelector('[data-test="usage-card"]')?.textContent).toContain('5')
  })

  it('refreshes dependent charts after the catalog while fetching metrics in parallel', async () => {
    let resolveCatalog!: () => void
    mocks.fetchApps.mockImplementationOnce(() => new Promise<void>((resolve) => { resolveCatalog = resolve }))
    mocks.query.refresh = 'true'
    const pinia = mountUsage()
    await flush()

    expect(mocks.fetchApps).toHaveBeenCalledWith(true)
    expect(mocks.updateDashboard).toHaveBeenCalledOnce()
    for (const chart of ['uploads', 'updates', 'deployments'])
      expect(container.querySelector(`[data-test="independent-${chart}"]`)?.getAttribute('data-reload')).toBe('0')
    expect(container.querySelector('[data-test="usage-card"]')?.getAttribute('data-loading')).toBe('false')

    const catalog = useDashboardAppsStore(pinia)
    catalog.apps.push({ app_id: 'com.example.new', name: 'New app' })
    catalog.appIds.push('com.example.new')
    resolveCatalog()
    await flush()

    for (const chart of ['uploads', 'updates', 'deployments'])
      expect(container.querySelector(`[data-test="independent-${chart}"]`)?.getAttribute('data-reload')).toBe('1')
    expect(catalog.appIds).toContain('com.example.new')
  })

  it('does not turn a recommendation failure into a usage failure when metrics are ready', async () => {
    const errorLog = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      mocks.updateDashboard.mockRejectedValueOnce(new Error('Recommendation unavailable'))
      mountUsage(true, false)
      await flush()

      expect(mocks.updateDashboard).toHaveBeenCalledOnce()
      expect(container.querySelector('[data-test="usage-card"]')?.getAttribute('data-loading')).toBe('false')
      expect(container.querySelector('[data-test="usage-card"]')?.getAttribute('data-error')).toBe('false')
      expect(container.querySelector('[data-test="usage-card"]')?.textContent).toContain('5')
    }
    finally {
      errorLog.mockRestore()
    }
  })

  it('hides the previous organization snapshot while the next organization loads', async () => {
    const pinia = mountUsage()
    await flush()
    expect(container.querySelector('[data-test="usage-card"]')?.textContent).toContain('5')
    mocks.updateDashboard.mockImplementationOnce(() => new Promise(() => {}))
    const organization = useOrganizationStore(pinia).currentOrganization
    assert(organization)
    organization.gid = 'org-next'
    await flush()

    expect(container.querySelector('[data-test="usage-card"]')?.getAttribute('data-loading')).toBe('true')
    expect(container.querySelector('[data-test="usage-card"]')?.textContent).not.toContain('5')
    expect(container.querySelector('[data-test="independent-updates"]')).not.toBeNull()
  })

  it('clears the local spinner after a metrics failure without blocking other cards or controls', async () => {
    const errorLog = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      mocks.updateDashboard.mockRejectedValue(new Error('Metrics unavailable'))
      mountUsage(false)
      await flush()

      expect(container.querySelector('[data-test="usage-card"]')?.getAttribute('data-loading')).toBe('false')
      expect(container.querySelector('[data-test="usage-card"]')?.getAttribute('data-error')).toBe('true')
      expect(container.querySelector('[data-test="independent-updates"]')).not.toBeNull()
      const billing = container.querySelector<HTMLButtonElement>('[aria-label="billing-period"]')!
      expect(billing.disabled).toBe(false)
      billing.click()
      await flush()
      expect(new URLSearchParams(window.location.search).get('billingPeriod')).toBe('true')
      expect(container.querySelector('[data-test="usage-card"]')?.getAttribute('data-loading')).toBe('false')
      expect(container.querySelector('[data-test="usage-card"]')?.getAttribute('data-error')).toBe('true')
    }
    finally {
      errorLog.mockRestore()
    }
  })

  it('handles a metrics failure even after the billing selector changes during the request', async () => {
    const errorLog = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      let rejectRequest!: (error: Error) => void
      mocks.updateDashboard.mockImplementationOnce(() => new Promise((_resolve, reject) => { rejectRequest = reject }))
      mountUsage(false)
      await flush()
      container.querySelector<HTMLButtonElement>('[aria-label="billing-period"]')!.click()
      await flush()
      rejectRequest(new Error('Metrics unavailable'))
      await flush()

      expect(container.querySelector('[data-test="usage-card"]')?.getAttribute('data-loading')).toBe('false')
      expect(container.querySelector('[data-test="usage-card"]')?.getAttribute('data-error')).toBe('true')
    }
    finally {
      errorLog.mockRestore()
    }
  })

  it('keeps polling past 310s for a 100-app org and reloads when the staggered refresh finishes', async () => {
    const requestedAt = '2026-10-29T12:15:00Z'
    mocks.refresh.mockResolvedValue({ requested_at: requestedAt })
    mocks.fetchOrgState.mockImplementation(async () => ({
      stats_refresh_requested_at: requestedAt,
      stats_updated_at: Date.now() >= Date.parse('2026-10-29T12:25:00Z')
        ? '2026-10-29T12:25:00Z'
        : '2026-10-29T12:00:00Z',
    }))

    vi.setSystemTime(new Date('2026-10-29T12:15:00Z'))
    const pinia = mountUsage()
    const org = useOrganizationStore(pinia)
    assert(org.currentOrganization)
    Object.assign(org.currentOrganization, { app_count: 100 })
    await flush()

    expect(mocks.refresh).toHaveBeenCalledTimes(1)
    mocks.updateDashboard.mockClear()

    // Past the old 310s limit: still polling, not yet reloaded.
    await vi.advanceTimersByTimeAsync(6 * 60_000)
    expect(mocks.refresh).toHaveBeenCalledTimes(1)
    expect(mocks.updateDashboard).not.toHaveBeenCalled()

    // Completes at minute 10: reloads charts once.
    await vi.advanceTimersByTimeAsync(4 * 60_000)
    await flush()
    expect(mocks.updateDashboard).toHaveBeenCalled()
  })

  it('reloads charts when the extended staggered polling deadline expires', async () => {
    const requestedAt = '2026-10-29T12:15:00Z'
    mocks.refresh.mockResolvedValue({ requested_at: requestedAt })
    mocks.fetchOrgState.mockResolvedValue({
      stats_refresh_requested_at: requestedAt,
      stats_updated_at: '2026-10-29T12:00:00Z',
    })

    vi.setSystemTime(new Date('2026-10-29T12:15:00Z'))
    const pinia = mountUsage()
    const org = useOrganizationStore(pinia)
    assert(org.currentOrganization)
    Object.assign(org.currentOrganization, { app_count: 100 })
    await flush()

    mocks.updateDashboard.mockClear()
    await vi.advanceTimersByTimeAsync(14 * 60_000 + 20_000)
    await flush()
    expect(mocks.updateDashboard).toHaveBeenCalled()
  })

  it('ignores an in-flight poll that resolves after switching organizations', async () => {
    const requestedAt = '2026-10-29T12:15:00Z'
    let resolveFirstPoll!: (state: { stats_refresh_requested_at: string, stats_updated_at: string }) => void
    mocks.refresh
      .mockResolvedValueOnce({ requested_at: requestedAt })
      .mockResolvedValue({ requested_at: null })
    mocks.fetchOrgState.mockImplementationOnce(() => new Promise((resolve) => { resolveFirstPoll = resolve }))

    vi.setSystemTime(new Date('2026-10-29T12:15:00Z'))
    const pinia = mountUsage()
    const org = useOrganizationStore(pinia)
    assert(org.currentOrganization)
    Object.assign(org.currentOrganization, { app_count: 100 })
    await flush()

    await vi.advanceTimersByTimeAsync(10_000)
    expect(mocks.fetchOrgState).toHaveBeenCalledTimes(1)

    // Switch to another org while the first org's poll request is still in flight.
    org.currentOrganization.gid = 'org-second'
    await flush()
    mocks.updateDashboard.mockClear()

    resolveFirstPoll({
      stats_refresh_requested_at: requestedAt,
      stats_updated_at: '2026-10-29T12:16:00Z',
    })
    await flush()

    expect(mocks.updateDashboard).not.toHaveBeenCalled()
  })

  it('checks 3, 6 and 10 seconds after a refresh, then every 10 seconds', async () => {
    const requestedAt = '2026-10-29T12:15:00Z'
    mocks.refresh.mockResolvedValue({ requested_at: requestedAt })
    mocks.fetchOrgState.mockResolvedValue({
      stats_refresh_requested_at: requestedAt,
      stats_updated_at: '2026-10-29T12:00:00Z',
    })

    vi.setSystemTime(new Date(requestedAt))
    mountUsage()
    await flush()

    const checkedAt: number[] = []
    for (let second = 1; second <= 60; second++) {
      const before = mocks.fetchOrgState.mock.calls.length
      await vi.advanceTimersByTimeAsync(1000)
      if (mocks.fetchOrgState.mock.calls.length > before)
        checkedAt.push(second)
    }
    expect(checkedAt).toEqual([3, 6, 10, 20, 30, 40, 50, 60])
    expect(mocks.refresh).toHaveBeenCalledTimes(1)
  })

  it('refetches the app catalog when a manual reload settles through polling', async () => {
    const requestedAt = '2026-10-29T12:15:00Z'
    mocks.refresh.mockResolvedValueOnce({ requested_at: null })
      .mockResolvedValueOnce({ requested_at: requestedAt })
    mocks.fetchOrgState.mockResolvedValue({
      stats_refresh_requested_at: requestedAt,
      stats_updated_at: '2026-10-29T12:15:05Z',
    })

    vi.setSystemTime(new Date(requestedAt))
    mountUsage()
    await flush()

    // Initial auto-refresh returned no active request, so scope is stale and idle.
    mocks.refresh.mockClear()
    mocks.fetchApps.mockClear()
    const reloadButton = container.querySelector<HTMLButtonElement>('button[aria-label="reload"], button[title="reload"]')
    assert(reloadButton)
    reloadButton.click()
    await flush()

    expect(mocks.refresh).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(10_000)
    await flush()

    expect(mocks.fetchApps).toHaveBeenCalledWith(true)
  })

  it('keeps polling past 310s for a 1-app org using scheduled_until returned by requestOrgChartRefresh', async () => {
    const requestedAt = '2026-10-29T12:15:00Z'
    const scheduledUntil = '2026-10-29T12:30:00Z'
    mocks.refresh.mockResolvedValue({ requested_at: requestedAt, scheduled_until: scheduledUntil })
    mocks.fetchOrgState.mockImplementation(async () => ({
      stats_refresh_requested_at: requestedAt,
      stats_refresh_scheduled_until: scheduledUntil,
      stats_updated_at: Date.now() >= Date.parse(scheduledUntil)
        ? scheduledUntil
        : '2026-10-29T12:00:00Z',
    }))

    vi.setSystemTime(new Date(requestedAt))
    mountUsage()
    await flush()

    expect(mocks.refresh).toHaveBeenCalledTimes(1)
    mocks.updateDashboard.mockClear()

    // Past the old 310s limit: still polling because scheduled_until is 15m out.
    await vi.advanceTimersByTimeAsync(6 * 60_000)
    expect(mocks.refresh).toHaveBeenCalledTimes(1)
    expect(mocks.updateDashboard).not.toHaveBeenCalled()

    // Completes at minute 15: reloads charts.
    await vi.advanceTimersByTimeAsync(9 * 60_000 + 10_000)
    await flush()
    expect(mocks.updateDashboard).toHaveBeenCalled()
  })

  it('extends polling when fetchOrgChartRefreshState reports a future stats_refresh_scheduled_until', async () => {
    const requestedAt = '2026-10-29T12:15:00Z'
    const scheduledUntil = '2026-10-29T12:30:00Z'
    mocks.refresh.mockResolvedValue({ requested_at: requestedAt, scheduled_until: null })
    mocks.fetchOrgState.mockImplementation(async () => ({
      stats_refresh_requested_at: requestedAt,
      stats_refresh_scheduled_until: scheduledUntil,
      stats_updated_at: Date.now() >= Date.parse(scheduledUntil)
        ? scheduledUntil
        : '2026-10-29T12:00:00Z',
    }))

    vi.setSystemTime(new Date(requestedAt))
    mountUsage()
    await flush()

    expect(mocks.refresh).toHaveBeenCalledTimes(1)
    mocks.updateDashboard.mockClear()

    // First poll learns scheduled_until = 12:30:00Z and extends the deadline past 310s.
    await vi.advanceTimersByTimeAsync(6 * 60_000)
    expect(mocks.refresh).toHaveBeenCalledTimes(1)
    expect(mocks.updateDashboard).not.toHaveBeenCalled()

    await vi.advanceTimersByTimeAsync(9 * 60_000 + 10_000)
    await flush()
    expect(mocks.updateDashboard).toHaveBeenCalled()
  })

  it('does not double-count elapsed wait time when opening mid-wait for a job that never finishes', async () => {
    const requestedAt = '2026-10-29T12:15:00Z'
    const scheduledUntil = '2026-10-29T12:45:00Z'
    mocks.refresh.mockResolvedValue({
      requested_at: requestedAt,
      scheduled_until: scheduledUntil,
    })
    mocks.fetchOrgState.mockResolvedValue({
      stats_refresh_requested_at: requestedAt,
      stats_refresh_scheduled_until: scheduledUntil,
      stats_updated_at: '2026-10-29T12:00:00Z',
    })

    // Page opens at 12:35, 20 minutes into a 30-minute wait.
    vi.setSystemTime(new Date('2026-10-29T12:35:00Z'))
    const pinia = mountUsage()
    const org = useOrganizationStore(pinia)
    assert(org.currentOrganization)
    Object.assign(org.currentOrganization, {
      stats_refresh_requested_at: requestedAt,
      stats_updated_at: '2026-10-29T12:00:00Z',
    })
    await flush()
    mocks.updateDashboard.mockClear()

    // Deadline is requestedAt + 30m + 310s = 12:50:10Z (15m10s after mount), not 13:10:10Z.
    await vi.advanceTimersByTimeAsync(14 * 60_000 + 50_000)
    expect(mocks.updateDashboard).not.toHaveBeenCalled()

    await vi.advanceTimersByTimeAsync(30_000)
    await flush()
    expect(mocks.updateDashboard).toHaveBeenCalled()
  })

  it('keeps app pages polling until org stats catch up when opened mid-wait', async () => {
    const requestedAt = '2026-10-29T12:15:00Z'
    mocks.fetchAppState.mockResolvedValue({
      owner_org: 'org-first',
      stats_refresh_requested_at: requestedAt,
      stats_updated_at: '2026-10-29T12:20:00Z',
    })
    mocks.fetchOrgState.mockImplementation(async () => ({
      stats_refresh_requested_at: requestedAt,
      stats_updated_at: Date.now() >= Date.parse('2026-10-29T12:20:30Z')
        ? '2026-10-29T12:20:30Z'
        : '2026-10-29T12:00:00Z',
    }))

    // Open app page 3 minutes after request; org cache catches up at 12:20:30Z (past requestedAt + 310s).
    vi.setSystemTime(new Date('2026-10-29T12:18:00Z'))
    mountUsage(true, true, 'com.example.app', requestedAt)
    await flush()
    mocks.updateDashboard.mockClear()

    await vi.advanceTimersByTimeAsync(2 * 60_000 + 10_000)
    await flush()
    expect(mocks.updateDashboard).not.toHaveBeenCalled()

    await vi.advanceTimersByTimeAsync(20_000)
    await flush()
    expect(mocks.updateDashboard).toHaveBeenCalled()
  })

  it('keeps app pages polling past 310s when an org stagger schedules the refresh further out', async () => {
    const requestedAt = '2026-10-29T12:15:00Z'
    const scheduledUntil = '2026-10-29T12:30:00Z'
    mocks.fetchAppState.mockImplementation(async () => ({
      owner_org: 'org-first',
      stats_refresh_requested_at: requestedAt,
      stats_updated_at: Date.now() >= Date.parse(scheduledUntil)
        ? scheduledUntil
        : '2026-10-29T12:00:00Z',
    }))
    mocks.fetchOrgState.mockImplementation(async () => ({
      stats_refresh_requested_at: requestedAt,
      stats_refresh_scheduled_until: scheduledUntil,
      stats_updated_at: Date.now() >= Date.parse(scheduledUntil)
        ? scheduledUntil
        : '2026-10-29T12:00:00Z',
    }))

    vi.setSystemTime(new Date(requestedAt))
    mountUsage(true, true, 'com.example.app', requestedAt)
    await flush()
    mocks.updateDashboard.mockClear()
    mocks.requestAppRefresh.mockClear()

    // Past 310s: still polling without reloading stale charts or re-requesting.
    await vi.advanceTimersByTimeAsync(6 * 60_000)
    await flush()
    expect(mocks.requestAppRefresh).not.toHaveBeenCalled()
    expect(mocks.updateDashboard).not.toHaveBeenCalled()

    // Settles at minute 15 and reloads charts once.
    await vi.advanceTimersByTimeAsync(9 * 60_000 + 10_000)
    await flush()
    expect(mocks.updateDashboard).toHaveBeenCalled()
  })

  it('stops extending app-page polling once the app itself finishes during an org stagger', async () => {
    const requestedAt = '2026-10-29T12:15:00Z'
    const scheduledUntil = '2026-10-29T12:30:00Z'
    mocks.fetchAppState.mockImplementation(async () => ({
      owner_org: 'org-first',
      stats_refresh_requested_at: requestedAt,
      stats_updated_at: Date.now() >= Date.parse('2026-10-29T12:16:00Z')
        ? '2026-10-29T12:16:00Z'
        : '2026-10-29T12:00:00Z',
    }))
    mocks.fetchOrgState.mockImplementation(async () => ({
      stats_refresh_requested_at: requestedAt,
      stats_refresh_scheduled_until: scheduledUntil,
      stats_updated_at: Date.now() >= Date.parse(scheduledUntil)
        ? scheduledUntil
        : '2026-10-29T12:00:00Z',
    }))

    vi.setSystemTime(new Date(requestedAt))
    mountUsage(true, true, 'com.example.app', requestedAt)
    await flush()
    mocks.updateDashboard.mockClear()

    await vi.advanceTimersByTimeAsync(5 * 60_000)
    await flush()
    expect(mocks.updateDashboard).not.toHaveBeenCalled()

    // App settled at minute 1, so polling ends at the normal 5m10s limit rather than waiting until minute 15.
    await vi.advanceTimersByTimeAsync(10_000)
    await flush()
    expect(mocks.updateDashboard).toHaveBeenCalled()
  })

  it('keeps an unfinished staggered app page anchored to requestedAt after the extended window expires', async () => {
    const requestedAt = '2026-10-29T12:15:00Z'
    const scheduledUntil = '2026-10-29T12:17:00Z'
    mocks.fetchAppState.mockResolvedValue({
      owner_org: 'org-first',
      stats_refresh_requested_at: requestedAt,
      stats_updated_at: '2026-10-29T12:00:00Z',
    })
    mocks.fetchOrgState.mockResolvedValue({
      stats_refresh_requested_at: requestedAt,
      stats_refresh_scheduled_until: scheduledUntil,
      stats_updated_at: '2026-10-29T12:00:00Z',
    })

    // Page opens at 12:20 (5m after request) with a 2m org stagger (deadline 12:22:10, not 12:25:10).
    vi.setSystemTime(new Date('2026-10-29T12:20:00Z'))
    mountUsage(true, true, 'com.example.app', requestedAt)
    await flush()
    mocks.updateDashboard.mockClear()

    await vi.advanceTimersByTimeAsync(2 * 60_000)
    await flush()
    expect(mocks.updateDashboard).not.toHaveBeenCalled()

    await vi.advanceTimersByTimeAsync(10_000)
    await flush()
    expect(mocks.updateDashboard).toHaveBeenCalled()
  })
})
