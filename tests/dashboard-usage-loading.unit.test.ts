// @vitest-environment happy-dom

import type { App } from 'vue'
import { createPinia, defineStore } from 'pinia'
import { afterEach, assert, beforeEach, describe, expect, it, vi } from 'vitest'
import { createApp, h, nextTick, ref } from 'vue'
import { createI18n } from 'vue-i18n'
import Usage from '../src/components/dashboard/Usage.vue'
import { useDashboardAppsStore } from '../src/stores/dashboardApps'
import { useMainStore } from '../src/stores/main'
import { useOrganizationStore } from '../src/stores/organization'

const mocks = vi.hoisted(() => {
  const query: Record<string, string> = {}
  return { appStats: vi.fn(), appPoll: vi.fn(), poll: vi.fn(), refresh: vi.fn(), plans: vi.fn(), updateDashboard: vi.fn(), replace: vi.fn(), fetchApps: vi.fn(), query }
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
  fetchAppChartRefreshState: (appId: string, signal?: AbortSignal) => mocks.appPoll(appId, signal),
  requestAppChartRefresh: (appId: string, signal?: AbortSignal) => mocks.refresh(appId, signal),
  fetchOrgChartRefreshState: (orgId: string, signal?: AbortSignal) => mocks.poll(orgId, signal),
  requestOrgChartRefresh: (orgId: string, signal?: AbortSignal) => mocks.refresh(orgId, signal),
}))
vi.mock('~/services/console', () => ({ getPlans: () => mocks.plans() }))
vi.mock('~/services/capgoApi', () => ({ invokeCapgoApi: mocks.appStats }))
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

async function advanceToNextStatusRead() {
  const reads = mocks.poll.mock.calls.length
  for (let tick = 0; tick < 48 && mocks.poll.mock.calls.length === reads; tick++)
    await vi.advanceTimersByTimeAsync(10_000)
  expect(mocks.poll.mock.calls.length).toBeGreaterThan(reads)
}

beforeEach(() => {
  vi.resetAllMocks()
  vi.useFakeTimers()
  vi.setSystemTime(new Date('2026-10-29T12:00:00Z'))
  mocks.plans.mockImplementation(() => new Promise(() => {}))
  mocks.updateDashboard.mockResolvedValue(undefined)
  mocks.fetchApps.mockResolvedValue(true)
  mocks.query = {}
  container = document.createElement('div')
  window.history.replaceState({}, '', '/')
})
afterEach(() => {
  mounted?.unmount()
  mounted = undefined
  vi.useRealTimers()
})

function mountUsage(ready = true, planReady = true, appId?: string, requestedAt?: string, updatedAt: string | null = '2026-10-29T12:00:00Z', pendingStatus?: Promise<{ requestedAt: string, updatedAt: string }>) {
  const pinia = createPinia()
  const main = useMainStore(pinia)
  if (!planReady)
    main.dashboardPlanOrgId = null
  if (!ready) {
    main.dashboardFetched = false
    main.dashboardOrgId = null
    main.dashboard = []
  }
  if (requestedAt && !appId)
    Object.assign(useOrganizationStore(pinia).currentOrganization!, { stats_refresh_requested_at: requestedAt })
  const status = ref({ requestedAt, updatedAt })
  void pendingStatus?.then((value) => { status.value = value })
  mounted = createApp({ render: () => h(Usage, {
    appId,
    appStatsRefreshRequestedAt: status.value.requestedAt,
    appStatsUpdatedAt: appId ? status.value.updatedAt : null,
  }) })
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

  it.each([
    { code: 'CAPGO402', attempts: 1 },
    { code: 'ECONNRESET', attempts: 3 },
  ])('stops polling on billing denial but retries transient errors ($code)', async ({ code, attempts }) => {
    const errorLog = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      vi.setSystemTime(new Date('2026-10-29T12:15:00Z'))
      mocks.refresh.mockResolvedValue({ requested_at: new Date().toISOString() })
      mocks.poll.mockRejectedValue(Object.assign(new Error('Refresh failed'), { code }))
      mountUsage()
      await flush()
      await vi.advanceTimersByTimeAsync(35_000)
      expect(mocks.poll).toHaveBeenCalledTimes(attempts)
    }
    finally {
      errorLog.mockRestore()
    }
  })

  it.each(['app', 'org'])('reconciles an expired %s request already present on mount before submitting', async (scope) => {
    vi.setSystemTime(new Date('2026-10-29T12:30:00Z'))
    const requestedAt = '2026-10-29T12:10:00Z'
    const state = { stats_refresh_requested_at: requestedAt, stats_updated_at: '2026-10-29T12:00:00Z' }
    mocks.appPoll.mockResolvedValue({ ...state, owner_org: 'org-first', stats_updated_at: '2026-10-29T12:12:00Z' })
    mocks.poll.mockImplementation(async () => ({ ...state }))
    mountUsage(true, true, scope === 'app' ? 'com.example.app' : undefined, requestedAt)
    await flush()
    expect(mocks.refresh).not.toHaveBeenCalled()
    expect(mocks.poll).toHaveBeenCalledOnce()
    await vi.advanceTimersByTimeAsync(15 * 60_000)
    expect(mocks.refresh).not.toHaveBeenCalled()
    const reloads = mocks.updateDashboard.mock.calls.length
    state.stats_updated_at = new Date().toISOString()
    await advanceToNextStatusRead()
    expect(mocks.updateDashboard).toHaveBeenCalledTimes(reloads + 1)
    expect(mocks.refresh).not.toHaveBeenCalled()
  })

  it.each(['deferred', 'hydrated'])('checks organization publication on app entry with %s parent status', async (mode) => {
    vi.setSystemTime(new Date('2026-10-29T12:30:00Z'))
    const requestedAt = '2026-10-29T12:10:00Z'
    const updatedAt = '2026-10-29T12:12:00Z'
    const parent = Promise.withResolvers<{ requestedAt: string, updatedAt: string }>()
    const publication = Promise.withResolvers<unknown>()
    mocks.appPoll.mockResolvedValue({ owner_org: 'org-first', stats_refresh_requested_at: requestedAt, stats_updated_at: updatedAt })
    mocks.poll.mockReturnValueOnce(publication.promise).mockResolvedValue({ stats_updated_at: '2026-10-29T12:00:00Z' })
    if (mode === 'deferred')
      mountUsage(true, true, 'com.example.app', undefined, null, parent.promise)
    else
      mountUsage(true, true, 'com.example.app', requestedAt, updatedAt)
    await flush()
    expect(mocks.refresh).not.toHaveBeenCalled()
    parent.resolve({ requestedAt, updatedAt })
    await flush()
    expect(mocks.poll).toHaveBeenCalledOnce()
    publication.resolve({ stats_updated_at: '2026-10-29T12:00:00Z' })
    await vi.advanceTimersByTimeAsync(15 * 60_000)
    expect(mocks.refresh).not.toHaveBeenCalled()
  })

  it.each([null, '2026-10-29T12:10:00Z'])('allows app-only readers to refresh unfinished work without org access (%s)', async (requestedAt) => {
    vi.setSystemTime(new Date('2026-10-29T12:30:00Z'))
    mocks.appPoll.mockResolvedValue({ owner_org: 'org-first', stats_refresh_requested_at: requestedAt, stats_updated_at: '2026-10-29T12:00:00Z' })
    mocks.poll.mockRejectedValue(new Error('Org refresh state not found'))
    mocks.refresh.mockImplementation(async () => ({ requested_at: new Date().toISOString() }))
    mountUsage(true, true, 'com.example.app', requestedAt ?? undefined, null)
    await flush()
    await vi.advanceTimersByTimeAsync(60_000)
    expect(mocks.refresh).toHaveBeenCalledExactlyOnceWith('com.example.app', expect.any(AbortSignal))
    expect(mocks.poll).not.toHaveBeenCalled()
  })

  it('reloads published app charts without reading organization charts or changing org timestamps', async () => {
    vi.setSystemTime(new Date('2026-10-29T12:30:00Z'))
    const requestedAt = '2026-10-29T12:28:00Z'
    const updatedAt = '2026-10-29T12:29:00Z'
    mocks.appStats.mockResolvedValue({ data: [], error: null })
    mocks.appPoll.mockResolvedValue({ owner_org: 'org-first', stats_refresh_requested_at: requestedAt, stats_updated_at: updatedAt })
    mocks.poll.mockResolvedValueOnce({ appOnly: true, stats_updated_at: null })
      .mockResolvedValue({ appOnly: true, stats_updated_at: updatedAt })
    const pinia = mountUsage(true, true, 'com.example.app', requestedAt, updatedAt)
    await flush()
    const reads = mocks.appStats.mock.calls.length
    await vi.advanceTimersByTimeAsync(70_000)
    expect(mocks.appStats).toHaveBeenCalledTimes(reads + 1)
    expect(mocks.updateDashboard).not.toHaveBeenCalled()
    expect(useOrganizationStore(pinia).currentOrganization?.stats_updated_at).toBe('2026-10-29T12:00:00Z')
    expect(mocks.refresh).not.toHaveBeenCalled()
  })

  it('shows a published app result before replacing a newer expired request', async () => {
    vi.setSystemTime(new Date('2026-10-29T12:30:00Z'))
    mocks.appPoll.mockResolvedValue({
      owner_org: 'org-first',
      stats_refresh_requested_at: '2026-10-29T12:15:00Z',
      stats_updated_at: '2026-10-29T12:12:00Z',
    })
    const publication = Promise.withResolvers<unknown>()
    mocks.poll.mockReturnValueOnce(publication.promise)
    mocks.refresh.mockImplementation(async () => ({ requested_at: new Date().toISOString() }))
    mountUsage(true, true, 'com.example.app', '2026-10-29T12:10:00Z', '2026-10-29T12:00:00Z')
    await flush()
    expect(mocks.poll).toHaveBeenCalledOnce()
    expect(mocks.refresh).not.toHaveBeenCalled()
    const reloads = mocks.updateDashboard.mock.calls.length
    publication.resolve({ stats_updated_at: '2026-10-29T12:13:00Z' })
    await flush()
    expect(mocks.updateDashboard).toHaveBeenCalledTimes(reloads + 1)
    expect(mocks.refresh).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(200_000)
    expect(mocks.updateDashboard).toHaveBeenCalledTimes(reloads + 1)
    expect(mocks.refresh).toHaveBeenCalledExactlyOnceWith('com.example.app', expect.any(AbortSignal))
  })

  it('replaces a newer expired calculation while awaiting an older app publication', async () => {
    vi.setSystemTime(new Date('2026-10-29T12:30:00Z'))
    const updatedAt = '2026-10-29T12:12:00Z'
    mocks.appPoll.mockResolvedValue({ owner_org: 'org-first', stats_refresh_requested_at: '2026-10-29T12:15:00Z', stats_updated_at: updatedAt })
    mocks.refresh.mockImplementation(async () => ({ requested_at: new Date().toISOString() }))
    mountUsage(true, true, 'com.example.app', '2026-10-29T12:10:00Z', updatedAt)
    await flush()
    await vi.advanceTimersByTimeAsync(60_000)
    expect(mocks.refresh).toHaveBeenCalledExactlyOnceWith('com.example.app', expect.any(AbortSignal))
  })

  it('observes organization publication before a fresh app calculation goes stale', async () => {
    vi.setSystemTime(new Date('2026-10-29T12:30:00Z'))
    const requestedAt = '2026-10-29T12:28:00Z'
    const updatedAt = '2026-10-29T12:29:00Z'
    mocks.appPoll.mockResolvedValue({ owner_org: 'org-first', stats_refresh_requested_at: requestedAt, stats_updated_at: updatedAt })
    mocks.poll.mockResolvedValueOnce({ stats_updated_at: '2026-10-29T12:28:30Z' })
      .mockResolvedValue({ stats_updated_at: '2026-10-29T12:30:10Z' })
    mountUsage(true, true, 'com.example.app', requestedAt, updatedAt)
    await flush()
    const reloads = mocks.updateDashboard.mock.calls.length
    await vi.advanceTimersByTimeAsync(70_000)
    expect(mocks.updateDashboard).toHaveBeenCalledTimes(reloads + 1)
    expect(mocks.refresh).not.toHaveBeenCalled()
  })

  it('rechecks expired work when returning to the same organization', async () => {
    vi.setSystemTime(new Date('2026-10-29T12:30:00Z'))
    const requestedAt = '2026-10-29T12:10:00Z'
    mocks.poll.mockResolvedValue({ stats_refresh_requested_at: requestedAt, stats_updated_at: '2026-10-29T12:00:00Z' })
    const pinia = mountUsage(true, true, undefined, requestedAt)
    await flush()
    const organization = useOrganizationStore(pinia).currentOrganization!
    organization.gid = 'org-second'
    await flush()
    organization.gid = 'org-first'
    await flush()
    expect(mocks.poll.mock.calls.map(([id]) => id)).toEqual(['org-first', 'org-second', 'org-first'])
    expect(mocks.refresh).not.toHaveBeenCalled()
  })

  it('lets manual reload interrupt a hung automatic status check', async () => {
    vi.setSystemTime(new Date('2026-10-29T12:15:00Z'))
    const status = Promise.withResolvers<unknown>()
    mocks.refresh.mockResolvedValueOnce({ requested_at: null }).mockResolvedValueOnce({ requested_at: new Date().toISOString() })
    mocks.poll.mockReturnValueOnce(status.promise)
    mountUsage()
    await flush()
    const signal = mocks.poll.mock.calls[0][1]
    container.querySelector<HTMLButtonElement>('[aria-label="reload"]')!.click()
    await flush()
    expect(signal.aborted).toBe(true)
    expect(mocks.refresh).toHaveBeenCalledTimes(2)
    status.resolve({ stats_refresh_requested_at: null, stats_updated_at: new Date().toISOString() })
    await flush()
    expect(mocks.fetchApps).not.toHaveBeenCalledWith(true)
  })

  it.each([null, '2026-10-29T12:15:00Z'])('keeps manual polling and reloads the catalog after a late automatic response (%s)', async (requestedAt) => {
    vi.setSystemTime(new Date('2026-10-29T12:15:00Z'))
    const automatic = Promise.withResolvers<unknown>()
    const pending = '2026-10-29T12:15:00Z'
    mocks.refresh.mockReturnValueOnce(automatic.promise).mockResolvedValueOnce({ requested_at: pending })
    mocks.poll.mockResolvedValueOnce({ stats_refresh_requested_at: pending, stats_updated_at: '2026-10-29T12:00:00Z' })
      .mockResolvedValueOnce({ stats_refresh_requested_at: pending, stats_updated_at: '2026-10-29T12:15:20Z' })
    mountUsage()
    await flush()
    container.querySelector<HTMLButtonElement>('[aria-label="reload"]')!.click()
    await flush()
    expect(mocks.refresh).toHaveBeenCalledTimes(2)
    automatic.resolve({ requested_at: requestedAt })
    await flush()
    expect(mocks.poll).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(20_000)
    expect(mocks.poll).toHaveBeenCalledTimes(2)
    expect(mocks.fetchApps).toHaveBeenCalledWith(true)
  })

  it.each(['denial', 'timeout'])('preserves a manual catalog reload once across a polling %s', async (stop) => {
    vi.setSystemTime(new Date('2026-10-29T12:15:00Z'))
    mocks.refresh.mockReturnValueOnce(new Promise(() => {}))
      .mockImplementation(async () => ({ requested_at: new Date().toISOString() }))
    if (stop === 'denial')
      mocks.poll.mockRejectedValueOnce(Object.assign(new Error('Billing required'), { code: 'CAPGO402' }))
    else
      mocks.poll.mockReturnValueOnce(new Promise(() => {}))
    mocks.poll.mockImplementation(async () => ({
      stats_refresh_requested_at: new Date(Date.now() - 10_000).toISOString(),
      stats_updated_at: new Date().toISOString(),
    }))
    mountUsage()
    await flush()
    container.querySelector<HTMLButtonElement>('[aria-label="reload"]')!.click()
    await flush()
    await vi.advanceTimersByTimeAsync(300_000)
    expect(mocks.fetchApps).not.toHaveBeenCalledWith(true)
    await vi.advanceTimersByTimeAsync(30_000)
    expect(mocks.fetchApps).toHaveBeenLastCalledWith(true)
    await vi.advanceTimersByTimeAsync(330_000)
    expect(mocks.fetchApps).toHaveBeenLastCalledWith(false)
  })

  it.each([false, true])('retries a failed manual catalog fetch on the next chart reload (overlap %s)', async (overlap) => {
    mountUsage()
    await flush()
    const reload = container.querySelector<HTMLButtonElement>('[aria-label="reload"]')!
    const older = Promise.withResolvers<boolean>()
    if (overlap) {
      mocks.fetchApps.mockReturnValueOnce(older.promise)
      reload.click()
      await flush()
    }
    const latest = Promise.withResolvers<boolean>()
    mocks.fetchApps.mockReturnValueOnce(latest.promise)
    reload.click()
    await flush()
    older.resolve(true)
    await flush()
    latest.resolve(false)
    await flush()
    expect(mocks.fetchApps).toHaveBeenLastCalledWith(true)
    mocks.refresh.mockImplementation(async () => ({ requested_at: new Date().toISOString() }))
    mocks.poll.mockImplementation(async () => ({ stats_refresh_requested_at: null, stats_updated_at: new Date().toISOString() }))
    await vi.advanceTimersByTimeAsync(340_000)
    expect(mocks.fetchApps.mock.calls.slice(-2)).toEqual([[true], [true]])
    await vi.advanceTimersByTimeAsync(340_000)
    expect(mocks.fetchApps).toHaveBeenLastCalledWith(false)
  })

  it('shares an outstanding manual refresh across repeated Reload clicks', async () => {
    vi.setSystemTime(new Date('2026-10-29T12:15:00Z'))
    const manual = Promise.withResolvers<unknown>()
    mocks.refresh.mockImplementationOnce(() => new Promise(() => {})).mockReturnValueOnce(manual.promise)
    mountUsage()
    await flush()
    const reload = container.querySelector<HTMLButtonElement>('[aria-label="reload"]')!
    reload.click()
    await flush()
    reload.click()
    await flush()
    expect(mocks.refresh).toHaveBeenCalledTimes(2)
    manual.resolve({ requested_at: new Date().toISOString() })
    mocks.poll.mockResolvedValue({ stats_refresh_requested_at: new Date().toISOString(), stats_updated_at: new Date().toISOString() })
    await flush()
    await vi.advanceTimersByTimeAsync(10_000)
    expect(mocks.fetchApps).toHaveBeenCalledWith(true)
  })

  it('recovers accepted automatic work when manual submission stalls and ignores the late reply', async () => {
    vi.setSystemTime(new Date('2026-10-29T12:15:00Z'))
    const automatic = Promise.withResolvers<unknown>()
    const manual = Promise.withResolvers<unknown>()
    mocks.refresh.mockReturnValueOnce(automatic.promise).mockReturnValueOnce(manual.promise)
    mocks.poll.mockImplementation(async () => ({ stats_refresh_requested_at: '2026-10-29T12:15:00Z', stats_updated_at: new Date().toISOString() }))
    mountUsage()
    await flush()
    container.querySelector<HTMLButtonElement>('[aria-label="reload"]')!.click()
    await flush()
    expect(mocks.refresh.mock.calls[0][1].aborted).toBe(true)
    expect(mocks.refresh.mock.calls[1][1].aborted).toBe(false)
    automatic.resolve({ requested_at: '2026-10-29T12:15:00Z' })
    await vi.advanceTimersByTimeAsync(320_000)
    expect(mocks.refresh.mock.calls[1][1].aborted).toBe(true)
    expect(mocks.refresh).toHaveBeenCalledTimes(2)
    expect(mocks.poll).toHaveBeenCalledOnce()
    expect(mocks.fetchApps).toHaveBeenCalledWith(true)
    manual.resolve({ requested_at: new Date(Date.now() + 1000).toISOString() })
    await vi.advanceTimersByTimeAsync(20_000)
    expect(mocks.poll).toHaveBeenCalledOnce()
  })

  it('reads accepted automatic work after a competing manual request fails', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      vi.setSystemTime(new Date('2026-10-29T12:15:00Z'))
      const automatic = Promise.withResolvers<unknown>()
      mocks.refresh.mockReturnValueOnce(automatic.promise).mockRejectedValue(new Error('Unavailable'))
      mocks.poll.mockImplementation(async () => ({ stats_refresh_requested_at: '2026-10-29T12:15:00Z', stats_updated_at: new Date().toISOString() }))
      mountUsage()
      await flush()
      container.querySelector<HTMLButtonElement>('[aria-label="reload"]')!.click()
      await flush()
      automatic.resolve({ requested_at: '2026-10-29T12:15:00Z' })
      await vi.advanceTimersByTimeAsync(80_000)
      expect(mocks.refresh).toHaveBeenCalledTimes(2)
      expect(mocks.poll).toHaveBeenCalledOnce()
      expect(mocks.fetchApps).toHaveBeenCalledWith(true)
    }
    finally {
      log.mockRestore()
    }
  })

  it.each(['offline', 'hung', 'billing'])('handles manual recovery after an unknown submission and %s status', async (reason) => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      vi.setSystemTime(new Date('2026-10-29T12:15:00Z'))
      mocks.refresh.mockRejectedValueOnce(new TypeError('Connection lost'))
        .mockImplementation(async () => ({ requested_at: new Date().toISOString() }))
      if (reason === 'hung')
        mocks.poll.mockImplementation(() => new Promise(() => {}))
      else
        mocks.poll.mockRejectedValue(reason === 'billing' ? Object.assign(new Error('Billing'), { code: 'CAPGO402' }) : new TypeError('Offline'))
      mountUsage()
      await flush()
      container.querySelector<HTMLButtonElement>('[aria-label="reload"]')!.click()
      await flush()
      if (reason === 'hung')
        await vi.advanceTimersByTimeAsync(10_000)
      expect(mocks.poll).toHaveBeenCalledOnce()
      expect(mocks.refresh).toHaveBeenCalledTimes(reason === 'billing' ? 1 : 2)
    }
    finally {
      log.mockRestore()
    }
  })

  it('waits for organization publication without resubmitting completed app work', async () => {
    vi.setSystemTime(new Date('2026-10-29T12:15:00Z'))
    const requested = '2026-10-29T12:15:00Z'
    mocks.refresh.mockResolvedValue({ requested_at: requested })
    mocks.appPoll.mockResolvedValue({ owner_org: 'org-first', stats_refresh_requested_at: requested, stats_updated_at: requested })
    mocks.poll.mockRejectedValueOnce(Object.assign(new Error('Billing required'), { code: 'CAPGO402' }))
      .mockResolvedValueOnce({ stats_updated_at: '2026-10-29T12:00:00Z' })
      .mockResolvedValue({ stats_updated_at: '2026-10-29T12:21:00Z' })
    mountUsage(true, true, 'com.example.app')
    await flush()
    await vi.advanceTimersByTimeAsync(440_000)
    expect(mocks.refresh).toHaveBeenCalledOnce()
    expect(mocks.poll).toHaveBeenCalledTimes(3)
  })

  it.each([
    ['app', 'pending'],
    ['app', 'denied'],
    ['app', 'hung'],
    ['org', 'pending'],
    ['org', 'denied'],
    ['org', 'hung'],
  ])('keeps a manual reload pending while the %s awaits publication (%s)', async (scope, status) => {
    vi.setSystemTime(new Date('2026-10-29T12:15:00Z'))
    const requested = new Date().toISOString()
    const pending = { stats_refresh_requested_at: requested, stats_updated_at: '2026-10-29T12:00:00Z' }
    mocks.refresh.mockResolvedValue({ requested_at: requested, queued_count: 1, skipped_count: 0, queued_app_ids: ['com.example.app'] })
    mocks.appPoll.mockResolvedValue({ owner_org: 'org-first', stats_refresh_requested_at: requested, stats_updated_at: requested })
    if (status === 'denied')
      mocks.poll.mockRejectedValue(Object.assign(new Error('Billing required'), { code: 'CAPGO402' }))
    else if (status === 'hung')
      mocks.poll.mockImplementation(() => new Promise(() => {}))
    else
      mocks.poll.mockResolvedValue(pending)
    mountUsage(true, true, scope === 'app' ? 'com.example.app' : undefined)
    await flush()
    await vi.advanceTimersByTimeAsync(440_000)
    mocks.poll.mockResolvedValue(pending)
    const reads = mocks.poll.mock.calls.length
    const reloads = mocks.updateDashboard.mock.calls.length
    container.querySelector<HTMLButtonElement>('[aria-label="reload"]')!.click()
    await flush()
    expect(mocks.refresh).toHaveBeenCalledOnce()
    expect(mocks.poll).toHaveBeenCalledTimes(reads + 1)
    expect(mocks.updateDashboard).toHaveBeenCalledTimes(reloads)
    mocks.poll.mockResolvedValue({ ...pending, stats_updated_at: new Date().toISOString() })
    await advanceToNextStatusRead()
    expect(mocks.updateDashboard).toHaveBeenCalledTimes(reloads + 1)
    expect(mocks.fetchApps).toHaveBeenLastCalledWith(true)
    expect(mocks.refresh).toHaveBeenCalledOnce()
  })

  it('retries only the selected app after an hour of stalled organization publication', async () => {
    vi.setSystemTime(new Date('2026-10-29T12:15:00Z'))
    const requested = new Date().toISOString()
    mocks.refresh.mockImplementation(async () => ({ requested_at: new Date().toISOString(), queued_count: 1 }))
    mocks.appPoll.mockResolvedValue({ owner_org: 'org-first', stats_refresh_requested_at: requested, stats_updated_at: requested })
    mocks.poll.mockRejectedValueOnce(Object.assign(new Error('Billing required'), { code: 'CAPGO402' }))
      .mockResolvedValue({ stats_updated_at: '2026-10-29T12:00:00Z' })
    mountUsage(true, true, 'com.example.app')
    await flush()
    const reloads = mocks.updateDashboard.mock.calls.length
    await vi.advanceTimersByTimeAsync(60 * 60_000)
    expect(mocks.refresh).toHaveBeenCalledOnce()
    await vi.advanceTimersByTimeAsync(20 * 60_000)
    expect(mocks.refresh).toHaveBeenCalledTimes(2)
    expect(mocks.refresh).toHaveBeenLastCalledWith('com.example.app', expect.any(AbortSignal))
    expect(mocks.updateDashboard).toHaveBeenCalledTimes(reloads)
    mocks.poll.mockImplementation(async () => ({ stats_updated_at: new Date().toISOString() }))
    mocks.appPoll.mockImplementation(async () => ({ owner_org: 'org-first', stats_refresh_requested_at: requested, stats_updated_at: new Date().toISOString() }))
    await advanceToNextStatusRead()
    expect(mocks.updateDashboard).toHaveBeenCalledTimes(reloads + 1)
  })

  it('does not reload an expired app calculation just because the organization published', async () => {
    vi.setSystemTime(new Date('2026-10-29T12:15:00Z'))
    const requested = '2026-10-29T12:15:00Z'
    mocks.refresh.mockImplementation(async () => ({ requested_at: new Date().toISOString() }))
    mocks.appPoll.mockResolvedValue({ owner_org: 'org-first', stats_refresh_requested_at: requested, stats_updated_at: '2026-10-29T12:00:00Z' })
    mocks.poll.mockRejectedValueOnce(Object.assign(new Error('Billing required'), { code: 'CAPGO402' }))
      .mockResolvedValue({ stats_updated_at: '2026-10-29T12:19:00Z' })
    mountUsage(true, true, 'com.example.app')
    await flush()
    const reloads = mocks.updateDashboard.mock.calls.length
    await vi.advanceTimersByTimeAsync(320_000)
    expect(mocks.updateDashboard).toHaveBeenCalledTimes(reloads)
    await vi.advanceTimersByTimeAsync(110_000)
    expect(mocks.refresh).toHaveBeenCalledTimes(2)
  })

  it('reloads completed work before requesting another refresh when recovered data is already stale', async () => {
    vi.setSystemTime(new Date('2026-10-29T12:15:00Z'))
    mocks.refresh.mockImplementation(async () => ({ requested_at: new Date().toISOString() }))
    mocks.poll.mockRejectedValueOnce(Object.assign(new Error('Billing required'), { code: 'CAPGO402' }))
      .mockResolvedValue({ stats_refresh_requested_at: '2026-10-29T12:15:00Z', stats_updated_at: '2026-10-29T12:15:01Z' })
    mountUsage()
    await flush()
    const reloads = mocks.updateDashboard.mock.calls.length
    await vi.advanceTimersByTimeAsync(320_000)
    expect(mocks.refresh).toHaveBeenCalledOnce()
    expect(mocks.updateDashboard).toHaveBeenCalledTimes(reloads + 1)
    await vi.advanceTimersByTimeAsync(110_000)
    expect(mocks.refresh).toHaveBeenCalledTimes(2)
  })

  it('resumes automatic refresh after a denied poll expires without remounting', async () => {
    vi.setSystemTime(new Date('2026-10-29T12:15:00Z'))
    mocks.refresh.mockImplementation(async () => ({ requested_at: new Date().toISOString() }))
    mocks.poll.mockRejectedValueOnce(Object.assign(new Error('Billing required'), { code: 'CAPGO402' }))
      .mockImplementation(async () => ({
        stats_refresh_requested_at: new Date(Date.now() - 10_000).toISOString(),
        stats_updated_at: new Date().toISOString(),
      }))
    mountUsage()
    await flush()
    await vi.advanceTimersByTimeAsync(300_000)
    expect(mocks.refresh).toHaveBeenCalledOnce()
    expect(mocks.poll).toHaveBeenCalledOnce()
    const reloads = mocks.updateDashboard.mock.calls.length
    await vi.advanceTimersByTimeAsync(40_000)
    expect(mocks.refresh).toHaveBeenCalledOnce()
    expect(mocks.poll).toHaveBeenCalledTimes(2)
    expect(mocks.updateDashboard).toHaveBeenCalledTimes(reloads + 1)
  })

  it('resumes automatic refresh after a network outage outlasts the poll timeout', async () => {
    const errorLog = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      vi.setSystemTime(new Date('2026-10-29T12:15:00Z'))
      mocks.refresh.mockImplementation(async () => ({ requested_at: new Date().toISOString() }))
      mocks.poll.mockRejectedValue(new TypeError('Failed to fetch'))
      mountUsage()
      await flush()
      await vi.advanceTimersByTimeAsync(310_000)
      expect(mocks.refresh).toHaveBeenCalledOnce()
      // The deadline cancels the next tick at exactly 310 seconds.
      expect(mocks.poll).toHaveBeenCalledTimes(30)
      const reloads = mocks.updateDashboard.mock.calls.length
      mocks.poll.mockImplementation(async () => ({
        stats_refresh_requested_at: new Date(Date.now() - 10_000).toISOString(),
        stats_updated_at: new Date().toISOString(),
      }))
      await vi.advanceTimersByTimeAsync(50_000)
      expect(mocks.refresh).toHaveBeenCalledOnce()
      await vi.advanceTimersByTimeAsync(30_000)
      expect(mocks.refresh).toHaveBeenCalledOnce()
      expect(mocks.poll).toHaveBeenCalledTimes(31)
      expect(mocks.updateDashboard).toHaveBeenCalledTimes(reloads + 1)
    }
    finally {
      errorLog.mockRestore()
    }
  })

  it.each([
    { scope: 'organization', stop: 'denial', appId: undefined },
    { scope: 'organization', stop: 'timeout', appId: undefined },
    { scope: 'app', stop: 'denial', appId: 'com.example.app' },
    { scope: 'app', stop: 'timeout', appId: 'com.example.app' },
  ])('loads a refresh that finished after polling stopped ($scope, $stop)', async ({ stop, appId }) => {
    const errorLog = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      const start = Date.parse('2026-10-29T12:15:00Z')
      vi.setSystemTime(start)
      const requestedAt = new Date(start).toISOString()
      // A denial is retried when the request expires, a timeout one backoff later.
      const retryMs = stop === 'denial' ? 310_000 : 370_000
      const updatedAt = new Date(start + retryMs - 270_000).toISOString()
      const state = { owner_org: 'org-first', stats_refresh_requested_at: requestedAt, stats_updated_at: updatedAt }
      const failure = stop === 'denial'
        ? Object.assign(new Error('Billing required'), { code: 'CAPGO402' })
        : new TypeError('Failed to fetch')
      const read = appId ? mocks.appPoll : mocks.poll
      // The server skips apps updated in the last five minutes and returns the original request.
      mocks.refresh.mockResolvedValue({ requested_at: requestedAt })
      mocks.poll.mockResolvedValue(state)
      read.mockRejectedValue(failure)
      const org = useOrganizationStore(mountUsage(true, true, appId))
      await flush()
      await vi.advanceTimersByTimeAsync(retryMs - 10_000)
      expect(mocks.refresh).toHaveBeenCalledOnce()
      const reads = read.mock.calls.length
      const reloads = mocks.updateDashboard.mock.calls.length
      read.mockResolvedValue(state)

      await vi.advanceTimersByTimeAsync(20_000)
      expect(mocks.refresh).toHaveBeenCalledOnce()
      expect(read).toHaveBeenCalledTimes(reads + 1)
      expect(mocks.updateDashboard).toHaveBeenCalledTimes(reloads + 1)
      expect(org.currentOrganization?.stats_updated_at).toBe(updatedAt)

      // The committed timestamp becomes stale again and starts a normal refresh.
      await vi.advanceTimersByTimeAsync(40_000)
      expect(mocks.refresh).toHaveBeenCalledTimes(2)
    }
    finally {
      errorLog.mockRestore()
    }
  })

  it.each(['pending', 'denied', 'failed', 'stalled'])('keeps retrying when the read after an expired request is %s', async (outcome) => {
    const errorLog = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      vi.setSystemTime(new Date('2026-10-29T12:15:00Z'))
      const requestedAt = '2026-10-29T12:15:00.000Z'
      const denial = Object.assign(new Error('Billing required'), { code: 'CAPGO402' })
      mocks.refresh.mockResolvedValue({ requested_at: requestedAt })
      mocks.poll.mockRejectedValueOnce(denial)
      if (outcome === 'pending')
        mocks.poll.mockResolvedValueOnce({ stats_refresh_requested_at: requestedAt, stats_updated_at: '2026-10-29T12:00:00Z' })
      else if (outcome === 'stalled')
        mocks.poll.mockReturnValueOnce(new Promise(() => {}))
      else
        mocks.poll.mockRejectedValueOnce(outcome === 'denied' ? denial : new TypeError('Failed to fetch'))
      mountUsage()
      await flush()
      await vi.advanceTimersByTimeAsync(320_000)
      expect(mocks.refresh).toHaveBeenCalledOnce()
      expect(mocks.poll).toHaveBeenCalledTimes(2)
      const reloads = mocks.updateDashboard.mock.calls.length
      mocks.poll.mockImplementation(async () => ({ stats_refresh_requested_at: requestedAt, stats_updated_at: new Date().toISOString() }))

      // The second attempt backs off for two minutes, after the read deadline when it stalls.
      await vi.advanceTimersByTimeAsync(outcome === 'stalled' ? 430_000 : 120_000)
      expect(mocks.refresh).toHaveBeenCalledOnce()
      expect(mocks.poll).toHaveBeenCalledTimes(3)
      expect(mocks.updateDashboard).toHaveBeenCalledTimes(reloads + 1)
    }
    finally {
      errorLog.mockRestore()
    }
  })

  it.each(['calculated', 'unfinished', 'multiple', 'mixed', 'published'])('checks queued work before repeating an organization refresh (%s)', async (outcome) => {
    const requestedAt = '2026-10-29T12:15:00Z'
    vi.setSystemTime(new Date(requestedAt))
    const state = { stats_refresh_requested_at: requestedAt, stats_updated_at: '2026-10-29T12:00:00Z' }
    const ids = outcome === 'multiple' ? ['com.example.first', 'com.example.second'] : ['com.example.first']
    mocks.refresh.mockResolvedValue({ requested_at: requestedAt, queued_count: ids.length, queued_app_ids: ids, skipped_count: outcome === 'mixed' ? 1 : 0 })
    mocks.poll.mockRejectedValueOnce(Object.assign(new Error('Billing required'), { code: 'CAPGO402' }))
      .mockImplementation(async () => ({ ...state }))
    mocks.appPoll.mockResolvedValue({
      ...state,
      owner_org: 'org-first',
      stats_updated_at: outcome === 'unfinished' ? state.stats_updated_at : '2026-10-29T12:17:00Z',
    })
    mountUsage()
    await flush()
    await vi.advanceTimersByTimeAsync(680_000)
    expect(mocks.refresh).toHaveBeenCalledTimes(outcome === 'unfinished' ? 2 : 1)
    expect(mocks.appPoll).toHaveBeenCalledTimes(['multiple', 'mixed'].includes(outcome) ? 0 : 1)
    if (outcome === 'unfinished')
      return
    if (outcome === 'published') {
      const reloads = mocks.updateDashboard.mock.calls.length
      state.stats_updated_at = new Date().toISOString()
      await advanceToNextStatusRead()
      expect(mocks.updateDashboard).toHaveBeenCalledTimes(reloads + 1)
      expect(mocks.refresh).toHaveBeenCalledOnce()
      return
    }
    await vi.advanceTimersByTimeAsync(40 * 60_000)
    expect(mocks.refresh).toHaveBeenCalledOnce()
    await vi.advanceTimersByTimeAsync(35 * 60_000)
    expect(mocks.refresh).toHaveBeenCalledTimes(2)
  })

  it.each(['unchanged', 'accepted replacement', 'failed publication', 'late advance', 'intermediate result', 'later request', 'older status', 'new request', 'publication progress', 'published'])('bounds replacement work for an expired organization refresh (%s)', async (outcome) => {
    vi.setSystemTime(new Date('2026-10-29T12:15:00Z'))
    const requestedAt = '2026-10-29T12:15:00Z'
    const state = { stats_refresh_requested_at: requestedAt, stats_updated_at: '2026-10-29T12:00:00Z' }
    mocks.refresh.mockResolvedValue({ requested_at: requestedAt, queued_count: 1 })
    mocks.poll.mockRejectedValueOnce(Object.assign(new Error('Billing required'), { code: 'CAPGO402' }))
      .mockImplementation(async () => ({ ...state }))
    mountUsage()
    await flush()
    await vi.advanceTimersByTimeAsync(440_000)
    expect(mocks.refresh).toHaveBeenCalledOnce()
    expect(mocks.poll).toHaveBeenCalledTimes(3)
    const reloads = mocks.updateDashboard.mock.calls.length
    const accepted = ['accepted replacement', 'failed publication', 'late advance', 'intermediate result', 'later request', 'older status'].includes(outcome)
    if (accepted) {
      mocks.refresh.mockImplementationOnce(async () => {
        const acceptedAt = new Date().toISOString()
        if (outcome === 'older status')
          state.stats_updated_at = requestedAt
        else
          state.stats_refresh_requested_at = acceptedAt
        return { requested_at: acceptedAt, queued_count: 1 }
      })
    }
    if (outcome === 'new request')
      state.stats_refresh_requested_at = '2026-10-29T12:16:00Z'
    if (outcome === 'publication progress')
      state.stats_updated_at = '2026-10-29T12:14:00Z'
    if (outcome === 'published')
      state.stats_updated_at = '2026-10-29T12:26:00Z'
    await vi.advanceTimersByTimeAsync(240_000)
    const replaced = outcome === 'unchanged' || accepted
    expect(mocks.refresh).toHaveBeenCalledTimes(replaced ? 2 : 1)
    if (outcome === 'published')
      expect(mocks.updateDashboard).toHaveBeenCalledTimes(reloads + 1)
    if (replaced) {
      const replacementAt = state.stats_refresh_requested_at
      if (outcome === 'later request') {
        await vi.advanceTimersByTimeAsync(60_000)
        state.stats_refresh_requested_at = new Date().toISOString()
      }
      await vi.advanceTimersByTimeAsync(40 * 60_000)
      expect(mocks.refresh).toHaveBeenCalledTimes(2)
      expect(mocks.updateDashboard).toHaveBeenCalledTimes(reloads)
      if (outcome === 'late advance') {
        state.stats_refresh_requested_at = new Date().toISOString()
        await vi.advanceTimersByTimeAsync(50 * 60_000)
        expect(mocks.refresh).toHaveBeenCalledTimes(2)
        await vi.advanceTimersByTimeAsync(40 * 60_000)
        expect(mocks.refresh).toHaveBeenCalledTimes(3)
        return
      }
      if (outcome === 'intermediate result') {
        state.stats_updated_at = '2026-10-29T12:19:00Z'
        await advanceToNextStatusRead()
        expect(mocks.updateDashboard).toHaveBeenCalledTimes(reloads + 1)
        await advanceToNextStatusRead()
        expect(mocks.updateDashboard).toHaveBeenCalledTimes(reloads + 1)
        expect(mocks.refresh).toHaveBeenCalledTimes(2)
        return
      }
      if (outcome === 'failed publication') {
        const reads = mocks.poll.mock.calls.length
        await vi.advanceTimersByTimeAsync(20 * 60_000)
        expect(mocks.refresh).toHaveBeenCalledTimes(2)
        await vi.advanceTimersByTimeAsync(20 * 60_000)
        expect(mocks.poll.mock.calls.length).toBeGreaterThan(reads + 1)
        expect(mocks.refresh).toHaveBeenCalledTimes(3)
        expect(mocks.updateDashboard).toHaveBeenCalledTimes(reloads)
        return
      }
      if (outcome === 'later request') {
        state.stats_updated_at = replacementAt
        await vi.advanceTimersByTimeAsync(480_000)
        expect(mocks.updateDashboard).toHaveBeenCalledTimes(reloads + 1)
        expect(mocks.refresh).toHaveBeenCalledTimes(2)
      }
      mocks.poll.mockImplementation(async () => ({ ...state, stats_updated_at: new Date().toISOString() }))
      await vi.advanceTimersByTimeAsync(480_000)
      expect(mocks.updateDashboard).toHaveBeenCalledTimes(reloads + (outcome === 'later request' ? 2 : 1))
    }
  })

  it('gives an active organization request observed on mount time to publish after denial', async () => {
    vi.setSystemTime(new Date('2026-10-29T12:15:00Z'))
    const requestedAt = new Date().toISOString()
    mocks.poll.mockRejectedValueOnce(Object.assign(new Error('Billing required'), { code: 'CAPGO402' }))
      .mockResolvedValue({ stats_refresh_requested_at: requestedAt, stats_updated_at: '2026-10-29T12:00:00Z' })
    mountUsage(true, true, undefined, requestedAt)
    await flush()
    await vi.advanceTimersByTimeAsync(50 * 60_000)
    expect(mocks.poll.mock.calls.length).toBeGreaterThan(1)
    expect(mocks.refresh).not.toHaveBeenCalled()
  })

  it.each(['rejected', 'stalled', 'published', 'no-op', 'lost response', 'lost timeout', 'scheduled request', 'advanced no-op', 'intermediate publication'])('rechecks status after an ambiguous replacement submission (%s)', async (outcome) => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      vi.setSystemTime(new Date('2026-10-29T12:15:00Z'))
      const requestedAt = '2026-10-29T12:15:00Z'
      const state = { stats_refresh_requested_at: requestedAt, stats_updated_at: '2026-10-29T12:00:00Z' }
      mocks.refresh.mockResolvedValue({ requested_at: requestedAt, queued_count: 1 })
      mocks.poll.mockRejectedValueOnce(Object.assign(new Error('Billing required'), { code: 'CAPGO402' }))
        .mockImplementation(async () => ({ ...state }))
      mountUsage()
      await flush()
      if (outcome === 'stalled' || outcome === 'lost timeout')
        mocks.refresh.mockReturnValueOnce(new Promise(() => {}))
      else if (outcome === 'advanced no-op') {
        mocks.refresh.mockImplementationOnce(async () => {
          state.stats_refresh_requested_at = '2026-10-29T12:26:20Z'
          return { requested_at: state.stats_refresh_requested_at, queued_count: 0 }
        })
      }
      else if (outcome === 'no-op')
        mocks.refresh.mockResolvedValueOnce({ requested_at: requestedAt, queued_count: 0 })
      else
        mocks.refresh.mockRejectedValueOnce(new TypeError('Connection lost'))
      await vi.advanceTimersByTimeAsync(680_000)
      expect(mocks.refresh).toHaveBeenCalledTimes(2)
      const reads = mocks.poll.mock.calls.length
      const reloads = mocks.updateDashboard.mock.calls.length
      await vi.advanceTimersByTimeAsync(310_000)
      expect(mocks.refresh).toHaveBeenCalledTimes(2)
      if (outcome === 'intermediate publication') {
        state.stats_refresh_requested_at = '2026-10-29T12:30:00Z'
        state.stats_updated_at = '2026-10-29T12:27:00Z'
        await vi.advanceTimersByTimeAsync(480_000)
        expect(mocks.updateDashboard).toHaveBeenCalledTimes(reloads + 1)
        await vi.advanceTimersByTimeAsync(480_000)
        expect(mocks.updateDashboard).toHaveBeenCalledTimes(reloads + 1)
        mocks.poll.mockImplementation(async () => ({ ...state, stats_updated_at: new Date().toISOString() }))
        // Stop at the next read, before its fresh data can become stale again.
        await advanceToNextStatusRead()
        expect(mocks.updateDashboard).toHaveBeenCalledTimes(reloads + 2)
        expect(mocks.refresh).toHaveBeenCalledTimes(2)
        return
      }
      if (['lost response', 'lost timeout', 'scheduled request', 'advanced no-op', 'no-op'].includes(outcome)) {
        if (outcome !== 'no-op')
          state.stats_refresh_requested_at = '2026-10-29T12:26:20Z'
        await vi.advanceTimersByTimeAsync(40 * 60_000)
        expect(mocks.poll.mock.calls.length).toBeGreaterThan(reads)
        expect(mocks.refresh).toHaveBeenCalledTimes(2)
        if (outcome === 'scheduled request' || outcome === 'advanced no-op' || outcome === 'no-op') {
          mocks.refresh.mockResolvedValue({ requested_at: new Date().toISOString(), queued_count: 1 })
          await vi.advanceTimersByTimeAsync(50 * 60_000)
          expect(mocks.refresh).toHaveBeenCalledTimes(3)
        }
        return
      }
      if (outcome === 'published') {
        state.stats_updated_at = new Date().toISOString()
        await vi.advanceTimersByTimeAsync(180_000)
        expect(mocks.updateDashboard).toHaveBeenCalledTimes(reloads + 1)
        expect(mocks.refresh).toHaveBeenCalledTimes(2)
        return
      }
      await vi.advanceTimersByTimeAsync(720_000)
      expect(mocks.poll.mock.calls.length).toBeGreaterThan(reads)
      expect(mocks.refresh).toHaveBeenCalledTimes(3)
      await vi.advanceTimersByTimeAsync(960_000)
      expect(mocks.refresh).toHaveBeenCalledTimes(3)
    }
    finally {
      log.mockRestore()
    }
  })

  it.each(['response', 'rejection'])('ignores a late status %s after switching organizations', async (late) => {
    const errorLog = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      vi.setSystemTime(new Date('2026-10-29T12:15:00Z'))
      const read = Promise.withResolvers<unknown>()
      mocks.refresh.mockImplementation(async () => ({ requested_at: new Date().toISOString() }))
      mocks.poll.mockImplementation((orgId: string) => orgId === 'org-first'
        ? read.promise
        : Promise.resolve({ stats_refresh_requested_at: new Date().toISOString(), stats_updated_at: '2026-10-29T12:00:00Z' }))
      const org = useOrganizationStore(mountUsage())
      await flush()
      await vi.advanceTimersByTimeAsync(10_000)
      expect(mocks.poll).toHaveBeenCalledOnce()
      const organization = org.currentOrganization
      assert(organization)
      organization.gid = 'org-second'
      await flush()
      expect(mocks.poll.mock.calls[0][1]?.aborted).toBe(true)
      const reloads = mocks.updateDashboard.mock.calls.length
      const updatedAt = organization.stats_updated_at

      if (late === 'response')
        read.resolve({ stats_refresh_requested_at: null, stats_updated_at: new Date().toISOString() })
      else
        read.reject(Object.assign(new Error('Billing required'), { code: 'CAPGO402' }))
      await flush()
      expect(organization.stats_updated_at).toBe(updatedAt)
      expect(mocks.updateDashboard).toHaveBeenCalledTimes(reloads)

      // The new organization keeps its own polling.
      await vi.advanceTimersByTimeAsync(20_000)
      expect(mocks.poll.mock.calls.map(([orgId]) => orgId)).toEqual(['org-first', 'org-second', 'org-second'])
      expect(errorLog).not.toHaveBeenCalled()
    }
    finally {
      errorLog.mockRestore()
    }
  })

  it.each(['response', 'rejection'])('ignores a late status %s after unmounting', async (late) => {
    const errorLog = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      vi.setSystemTime(new Date('2026-10-29T12:15:00Z'))
      const read = Promise.withResolvers<unknown>()
      mocks.refresh.mockImplementation(async () => ({ requested_at: new Date().toISOString() }))
      mocks.poll.mockReturnValue(read.promise)
      const org = useOrganizationStore(mountUsage())
      await flush()
      await vi.advanceTimersByTimeAsync(10_000)
      expect(mocks.poll).toHaveBeenCalledOnce()
      const reloads = mocks.updateDashboard.mock.calls.length
      const updatedAt = org.currentOrganization?.stats_updated_at
      mounted?.unmount()
      mounted = undefined
      expect(mocks.poll.mock.calls[0][1]?.aborted).toBe(true)
      expect(vi.getTimerCount()).toBe(0)

      if (late === 'response')
        read.resolve({ stats_refresh_requested_at: null, stats_updated_at: new Date().toISOString() })
      else
        read.reject(new TypeError('Failed to fetch'))
      await flush()
      expect(vi.getTimerCount()).toBe(0)
      expect(org.currentOrganization?.stats_updated_at).toBe(updatedAt)
      expect(mocks.poll).toHaveBeenCalledOnce()
      expect(mocks.updateDashboard).toHaveBeenCalledTimes(reloads)
      expect(errorLog).not.toHaveBeenCalled()
    }
    finally {
      errorLog.mockRestore()
    }
  })

  it('retries app charts when the app read succeeds but the organization denies access', async () => {
    vi.setSystemTime(new Date('2026-10-29T12:15:00Z'))
    mocks.refresh.mockImplementation(async () => ({ requested_at: new Date().toISOString() }))
    const state = () => ({
      owner_org: 'org-first',
      stats_refresh_requested_at: new Date(Date.now() - 10_000).toISOString(),
      stats_updated_at: new Date().toISOString(),
    })
    const appRead = Promise.withResolvers<ReturnType<typeof state>>()
    mocks.appPoll.mockReturnValueOnce(appRead.promise).mockImplementation(async () => state())
    mocks.poll.mockRejectedValueOnce(Object.assign(new Error('Billing required'), { code: 'CAPGO402' }))
      .mockImplementation(async () => state())
    mountUsage(true, true, 'com.example.app')
    await flush()
    await vi.advanceTimersByTimeAsync(90_000)
    appRead.resolve({ ...state(), stats_refresh_requested_at: '2026-10-29T12:15:00Z' })
    await flush()
    await vi.advanceTimersByTimeAsync(210_000)
    expect(mocks.poll).toHaveBeenCalledOnce()
    const reloads = mocks.updateDashboard.mock.calls.length
    await vi.advanceTimersByTimeAsync(30_000)
    expect(mocks.appPoll).toHaveBeenCalledTimes(2)
    expect(mocks.poll).toHaveBeenCalledTimes(2)
    expect(mocks.updateDashboard).toHaveBeenCalledTimes(reloads + 1)
  })

  it('aborts a hung read at the poll deadline and ignores its late response', async () => {
    vi.setSystemTime(new Date('2026-10-29T12:15:00Z'))
    const hung = Promise.withResolvers<unknown>()
    mocks.refresh.mockImplementation(async () => ({ requested_at: new Date().toISOString() }))
    mocks.poll.mockReturnValueOnce(hung.promise).mockImplementation(async () => ({
      stats_refresh_requested_at: new Date(Date.now() - 10_000).toISOString(),
      stats_updated_at: new Date().toISOString(),
    }))
    mountUsage()
    await flush()
    await vi.advanceTimersByTimeAsync(310_000)
    expect(mocks.poll.mock.calls[0][1]?.aborted).toBe(true)
    const reloads = mocks.updateDashboard.mock.calls.length
    await vi.advanceTimersByTimeAsync(80_000)
    expect(mocks.refresh).toHaveBeenCalledOnce()
    expect(mocks.updateDashboard).toHaveBeenCalledTimes(reloads + 1)
    hung.resolve({ stats_refresh_requested_at: null, stats_updated_at: new Date().toISOString() })
    await flush()
    expect(mocks.updateDashboard).toHaveBeenCalledTimes(reloads + 1)
  })

  it.each([
    { scope: 'org', laterRequest: false, manual: true },
    { scope: 'org', laterRequest: false },
    { scope: 'org', laterRequest: true },
    { scope: 'app', laterRequest: false },
    { scope: 'app', laterRequest: true },
  ])('reloads a lost initial $scope submission before retrying (later request: $laterRequest, manual: $manual)', async ({ scope, laterRequest, manual = false }) => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      vi.setSystemTime(new Date('2026-10-29T12:15:00Z'))
      mocks.refresh.mockRejectedValue(new TypeError('Connection lost'))
      const state = { stats_refresh_requested_at: new Date().toISOString(), stats_updated_at: '2026-10-29T12:00:00Z' }
      mocks.poll.mockImplementation(async () => ({ ...state }))
      mocks.appPoll.mockImplementation(async () => ({ ...state, owner_org: 'org-first' }))
      mountUsage(true, true, scope === 'app' ? 'com.example.app' : undefined)
      await flush()
      const reloads = mocks.updateDashboard.mock.calls.length
      if (laterRequest) {
        state.stats_updated_at = '2026-10-29T12:15:20Z'
        state.stats_refresh_requested_at = '2026-10-29T12:15:40Z'
      }
      if (manual) {
        container.querySelector<HTMLButtonElement>('[aria-label="reload"]')!.click()
        await flush()
      }
      else {
        await vi.advanceTimersByTimeAsync(60_000)
      }
      expect(mocks.poll).toHaveBeenCalledOnce()
      expect(mocks.refresh).toHaveBeenCalledOnce()
      if (laterRequest) {
        expect(mocks.updateDashboard).toHaveBeenCalledTimes(reloads + 1)
        await vi.advanceTimersByTimeAsync(60_000)
        expect(mocks.updateDashboard).toHaveBeenCalledTimes(reloads + 1)
      }
      state.stats_updated_at = new Date().toISOString()
      await vi.advanceTimersByTimeAsync(laterRequest ? 240_000 : 120_000)
      expect(mocks.updateDashboard).toHaveBeenCalledTimes(reloads + (laterRequest ? 2 : 1))
      if (manual)
        expect(mocks.fetchApps).toHaveBeenLastCalledWith(true)
      expect(mocks.refresh).toHaveBeenCalledOnce()
    }
    finally {
      log.mockRestore()
    }
  })

  it('waits for organization publication before showing an intermediate app calculation', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      vi.setSystemTime(new Date('2026-10-29T12:15:00Z'))
      mocks.refresh.mockRejectedValue(new TypeError('Connection lost'))
      mocks.appPoll.mockResolvedValue({
        owner_org: 'org-first',
        stats_updated_at: '2026-10-29T12:15:20Z',
        stats_refresh_requested_at: '2026-10-29T12:15:40Z',
      })
      mocks.poll.mockResolvedValueOnce({ stats_updated_at: '2026-10-29T12:15:10Z' })
        .mockResolvedValue({ stats_updated_at: '2026-10-29T12:15:30Z' })
      mountUsage(true, true, 'com.example.app')
      await flush()
      const reloads = mocks.updateDashboard.mock.calls.length
      await vi.advanceTimersByTimeAsync(60_000)
      expect(mocks.updateDashboard).toHaveBeenCalledTimes(reloads)
      await vi.advanceTimersByTimeAsync(120_000)
      expect(mocks.updateDashboard).toHaveBeenCalledTimes(reloads + 1)
      expect(mocks.refresh).toHaveBeenCalledOnce()
    }
    finally {
      log.mockRestore()
    }
  })

  it.each([
    ['rejected', 'offline'],
    ['rejected', 'billing'],
    ['rejected', 'hung'],
    ['timed out', 'offline'],
    ['timed out', 'billing'],
    ['timed out', 'hung'],
  ])('bounds status-only outages after a %s submission (%s)', async (submission, reason) => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      vi.setSystemTime(new Date('2026-10-29T12:15:00Z'))
      if (submission === 'timed out')
        mocks.refresh.mockImplementationOnce(() => new Promise(() => {}))
      else
        mocks.refresh.mockRejectedValueOnce(new TypeError('Connection lost'))
      mocks.refresh.mockImplementation(async () => ({ requested_at: new Date().toISOString() }))
      if (reason === 'hung')
        mocks.poll.mockImplementation(() => new Promise(() => {}))
      else
        mocks.poll.mockRejectedValue(reason === 'billing' ? Object.assign(new Error('Billing'), { code: 'CAPGO402' }) : new TypeError('Unavailable'))
      mountUsage()
      await flush()
      await vi.advanceTimersByTimeAsync(50 * 60_000)
      expect(mocks.refresh).toHaveBeenCalledOnce()
      await vi.advanceTimersByTimeAsync(35 * 60_000)
      expect(mocks.refresh).toHaveBeenCalledTimes(reason === 'billing' ? 1 : 2)
    }
    finally {
      log.mockRestore()
    }
  })

  it('caps automatic refresh backoff and stops retrying after success', async () => {
    const errorLog = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      mocks.refresh.mockRejectedValue(new TypeError('Failed to fetch'))
      mocks.poll.mockResolvedValue({ stats_refresh_requested_at: null, stats_updated_at: '2026-10-29T12:00:00Z' })
      vi.setSystemTime(new Date('2026-10-29T12:15:00Z'))
      mountUsage()
      await flush()
      // The first five attempts happen at minutes 0, 1, 3, 7 and 15.
      await vi.advanceTimersByTimeAsync(22 * 60_000)
      expect(mocks.refresh).toHaveBeenCalledTimes(5)
      expect(mocks.poll).toHaveBeenCalledTimes(4)
      mocks.poll.mockResolvedValueOnce({ stats_refresh_requested_at: null, stats_updated_at: '2026-10-29T12:00:00Z' })
      mocks.refresh.mockResolvedValue({ requested_at: null })
      mocks.poll.mockImplementation(async () => ({ stats_refresh_requested_at: null, stats_updated_at: new Date().toISOString() }))
      await vi.advanceTimersByTimeAsync(60_000)
      expect(mocks.refresh).toHaveBeenCalledTimes(6)
      await vi.advanceTimersByTimeAsync(5 * 60_000)
      expect(mocks.refresh).toHaveBeenCalledTimes(6)
      // Fresh data clears the 8 minute backoff, so the next request follows staleness.
      await vi.advanceTimersByTimeAsync(10_000)
      expect(mocks.refresh).toHaveBeenCalledTimes(7)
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
    expect(mocks.refresh).toHaveBeenCalledWith('org-first', expect.any(AbortSignal))
    const organization = org.currentOrganization
    assert(organization)
    organization.gid = 'org-second'
    await flush()
    expect(mocks.refresh).toHaveBeenLastCalledWith('org-second', expect.any(AbortSignal))

    if (switchBack) {
      organization.gid = 'org-first'
      await flush()
      expect(mocks.refresh).toHaveBeenLastCalledWith('org-first', expect.any(AbortSignal))
    }

    finish({ requested_at: new Date().toISOString() })
    await flush()
    expect(organization.stats_refresh_requested_at ?? null).toBeNull()
  })

  it('backs off failed automatic refreshes without delaying another organization', async () => {
    const errorLog = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      mocks.refresh.mockRejectedValue(new TypeError('Failed to fetch'))
      mocks.poll.mockResolvedValue({ stats_refresh_requested_at: null, stats_updated_at: '2026-10-29T12:00:00Z' })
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
      expect(mocks.refresh).toHaveBeenLastCalledWith('org-second', expect.any(AbortSignal))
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
})
