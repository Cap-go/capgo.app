// @vitest-environment happy-dom

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createApp, h, nextTick, reactive } from 'vue'
import { createI18n } from 'vue-i18n'
import DevicesStats from '../src/components/dashboard/DevicesStats.vue'

const mocks = vi.hoisted(() => ({ chart: vi.fn(), organizations: vi.fn(), days: 7 }))
vi.mock('~/services/chartDataService', () => ({ useChartData: mocks.chart }))
vi.mock('~/services/console', () => ({ useConsole: () => ({}) }))
vi.mock('~/stores/organization', () => ({
  useOrganizationStore: () => ({
    dedupFetchOrganizations: mocks.organizations,
    awaitInitialLoad: async () => {},
    getOrgByAppId: () => undefined,
  }),
}))
vi.mock('~/stores/dashboardApps', () => ({ useDashboardAppsStore: () => ({ apps: [], isLoaded: true }) }))
vi.mock('vue-router', () => ({ useRoute: () => ({ params: {} }), useRouter: () => ({}) }))
vi.mock('~/composables/usePeriodDaysQuery', () => ({ usePeriodDaysQuery: () => ({ days: reactive({ value: mocks.days }) }) }))

let mounted: ReturnType<typeof createApp>
async function flush() {
  for (let i = 0; i < 10; i++)
    await nextTick()
}

async function mountStats(useBillingPeriod: boolean, variant: 'full' | 'chart', onSummary?: (data: unknown) => void) {
  const props = reactive({ appId: 'com.example.test', usageKind: 'native', useBillingPeriod, variant, reloadTrigger: 0, onNativeUsage: vi.fn() })
  // Exercise the real load watchers without rendering Chart.js.
  const component = { ...DevicesStats, render: (_ctx: unknown, _cache: unknown, _props: unknown, setup: { rawThirtyDayChartData: unknown }) => {
    onSummary?.(setup.rawThirtyDayChartData)
    return null
  } }
  mounted = createApp({ render: () => h(component, props) })
  mounted.use(createI18n({ legacy: false, locale: 'en', missingWarn: false, fallbackWarn: false }))
  mounted.mount(document.createElement('div'))
  await flush()
  return props
}

beforeEach(() => {
  vi.resetAllMocks()
  mocks.days = 7
  mocks.chart.mockResolvedValue({ labels: [], datasets: [] })
})
afterEach(() => mounted?.unmount())

describe('native chart loading', () => {
  it('only loads the alternate summary when the KPI tiles are shown', async () => {
    const props = await mountStats(false, 'chart')
    expect(mocks.chart).toHaveBeenCalledTimes(1)
    props.variant = 'full'
    await flush()
    expect(mocks.chart).toHaveBeenCalledTimes(2)
  })

  it.each(['success', 'failure'])('keeps the newer KPI summary after a late %s', async (outcome) => {
    const rendered = vi.fn()
    const props = await mountStats(false, 'chart', rendered)
    const older = Promise.withResolvers<unknown>()
    const newer = { labels: ['new'], datasets: [] }
    mocks.chart.mockReturnValueOnce(older.promise).mockResolvedValueOnce(newer)
    for (const variant of ['full', 'chart', 'full'] as const) {
      props.variant = variant
      await flush()
    }
    expect(rendered).toHaveBeenLastCalledWith(newer)
    if (outcome === 'failure')
      older.reject(new Error('stale summary'))
    else
      older.resolve({ labels: ['old'], datasets: [] })
    await flush()
    expect(rendered).toHaveBeenLastCalledWith(newer)
  })

  it('forces a deferred summary refresh once when the KPI tiles return', async () => {
    const props = await mountStats(false, 'full')
    props.variant = 'chart'
    await flush()
    props.reloadTrigger++
    await flush()
    expect(mocks.chart).toHaveBeenCalledTimes(3)
    props.variant = 'full'
    await flush()
    expect(mocks.chart).toHaveBeenCalledTimes(4)
    expect(mocks.chart.mock.calls.at(-1)?.[5]).toEqual({ forceRefetch: true })
    props.variant = 'chart'
    await flush()
    props.variant = 'full'
    await flush()
    expect(mocks.chart).toHaveBeenCalledTimes(4)
  })

  it('refreshes the fixed 30-day chart after a forced billing reload with hidden KPIs', async () => {
    mocks.days = 30
    const props = await mountStats(false, 'full')
    expect(mocks.chart).toHaveBeenCalledTimes(1)
    props.variant = 'chart'
    props.useBillingPeriod = true
    await flush()
    props.reloadTrigger++
    await flush()
    expect(mocks.chart).toHaveBeenCalledTimes(3)
    const refreshed = { labels: ['fresh'], datasets: [] }
    mocks.chart.mockResolvedValueOnce(refreshed)
    props.useBillingPeriod = false
    await flush()
    props.variant = 'full'
    await flush()
    expect(mocks.chart).toHaveBeenCalledTimes(4)
    expect(props.onNativeUsage).toHaveBeenLastCalledWith({ data: refreshed, isLoading: false })
    expect(mocks.chart.mock.calls.at(-1)?.[5]).toEqual({ forceRefetch: true })
    props.useBillingPeriod = true
    await flush()
    props.useBillingPeriod = false
    await flush()
    expect(mocks.chart).toHaveBeenCalledTimes(4)
  })

  it('retries a failed deferred refresh when returning to a cached chart', async () => {
    const props = await mountStats(false, 'full')
    props.variant = 'chart'
    props.useBillingPeriod = true
    await flush()
    props.reloadTrigger++
    await flush()
    mocks.chart.mockResolvedValueOnce(null)
    props.variant = 'full'
    await flush()
    expect(mocks.chart).toHaveBeenCalledTimes(5)
    props.useBillingPeriod = false
    await flush()
    expect(mocks.chart).toHaveBeenCalledTimes(6)
    expect(mocks.chart.mock.calls.at(-1)?.[5]).toEqual({ forceRefetch: true })
  })

  it('requests the independent summary after a failed chart-only request', async () => {
    mocks.chart.mockResolvedValueOnce(null)
    const props = await mountStats(false, 'chart')
    expect(mocks.chart).toHaveBeenCalledTimes(1)
    props.variant = 'full'
    await flush()
    expect(mocks.chart).toHaveBeenCalledTimes(2)
    const [, , startDate, endDate] = mocks.chart.mock.calls[1]
    expect(endDate.getTime() - startDate.getTime()).toBe(29 * 86400000)
  })

  it('loads the selected period and the summary in a full view', async () => {
    await mountStats(false, 'full')
    expect(mocks.chart).toHaveBeenCalledTimes(2)
  })

  it('starts fixed ranges without waiting on organization data', async () => {
    mocks.organizations.mockReturnValue(new Promise(() => {}))
    await mountStats(false, 'chart')
    expect(mocks.organizations).not.toHaveBeenCalled()
    expect(mocks.chart).toHaveBeenCalledTimes(1)
  })

  it('ignores a late billing load after switching to a fixed range', async () => {
    let finish!: () => void
    mocks.organizations.mockReturnValue(new Promise<void>((resolve) => { finish = resolve }))
    const props = await mountStats(true, 'chart')
    props.useBillingPeriod = false
    await flush()
    expect(mocks.chart).toHaveBeenCalledTimes(1)
    finish()
    await flush()
    expect(mocks.chart).toHaveBeenCalledTimes(1)
  })

  it('waits for organization data for a billing range', async () => {
    mocks.organizations.mockReturnValue(new Promise(() => {}))
    await mountStats(true, 'chart')
    expect(mocks.organizations).toHaveBeenCalledTimes(1)
    expect(mocks.chart).not.toHaveBeenCalled()
  })
})
