// @vitest-environment happy-dom

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createApp, h, nextTick, reactive } from 'vue'
import { createI18n } from 'vue-i18n'
import DevicesStats from '../src/components/dashboard/DevicesStats.vue'

const mocks = vi.hoisted(() => ({ chart: vi.fn(), organizations: vi.fn() }))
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
vi.mock('~/composables/usePeriodDaysQuery', () => ({ usePeriodDaysQuery: () => ({ days: reactive({ value: 7 }) }) }))

let mounted: ReturnType<typeof createApp>
async function flush() {
  for (let i = 0; i < 10; i++)
    await nextTick()
}

async function mountStats(useBillingPeriod: boolean, variant: 'full' | 'chart') {
  const props = reactive({ appId: 'com.example.test', usageKind: 'native', useBillingPeriod, variant })
  // Exercise the real load watchers without rendering Chart.js.
  const component = { ...DevicesStats, render: () => null }
  mounted = createApp({ render: () => h(component, props) })
  mounted.use(createI18n({ legacy: false, locale: 'en', missingWarn: false, fallbackWarn: false }))
  mounted.mount(document.createElement('div'))
  await flush()
  return props
}

beforeEach(() => {
  vi.resetAllMocks()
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
