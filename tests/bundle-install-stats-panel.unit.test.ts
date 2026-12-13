// @vitest-environment happy-dom

import type { App } from 'vue'
import type { BundleInstallStatsItem, BundleInstallStatsResponse } from '~/composables/useBundleInstallStats'
import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createApp, defineComponent, h, nextTick, onMounted, onUnmounted, ref } from 'vue'
import { createI18n } from 'vue-i18n'
import BundleInstallStatsPanel from '../src/components/dashboard/BundleInstallStatsPanel.vue'

const mocks = vi.hoisted(() => ({
  stats: null as ReturnType<typeof ref<BundleInstallStatsResponse | null>> | null,
  statsLoading: null as ReturnType<typeof ref<boolean>> | null,
  statsError: null as ReturnType<typeof ref<boolean>> | null,
  fetchStats: vi.fn(async () => {}),
  routerPush: vi.fn(),
  lastChartProps: null as { data: any, options: any } | null,
  barEvents: [] as Array<'mount' | 'unmount'>,
}))

vi.mock('vue-router', () => ({
  useRouter: () => ({ push: mocks.routerPush }),
  useRoute: () => ({ query: {} }),
}))

vi.mock('~/composables/usePeriodDaysQuery', () => ({
  usePeriodDaysQuery: () => ({ days: ref(7) }),
}))

vi.mock('~/services/console', () => ({
  useConsole: () => ({
    from: () => {
      const chain: Record<string, any> = {}
      for (const method of ['select', 'eq', 'limit'])
        chain[method] = () => chain
      chain.single = async () => ({ data: { id: 1 }, error: null })
      return chain
    },
  }),
}))

vi.mock('~/composables/useBundleInstallStats', async (importOriginal) => {
  const actual = await importOriginal<typeof import('~/composables/useBundleInstallStats')>()
  return {
    ...actual,
    useBundleInstallStats: () => ({
      stats: mocks.stats!,
      statsLoading: mocks.statsLoading!,
      statsError: mocks.statsError!,
      fetchStats: mocks.fetchStats,
    }),
  }
})

vi.mock('~/components/dashboard/lazyCharts', () => ({
  Bar: defineComponent({
    name: 'BarStub',
    props: {
      data: { type: Object, required: true },
      options: { type: Object, required: true },
    },
    setup(props) {
      onMounted(() => {
        mocks.barEvents.push('mount')
      })
      onUnmounted(() => {
        mocks.barEvents.push('unmount')
      })
      return () => {
        mocks.lastChartProps = { data: props.data, options: props.options }
        return h('div', { 'data-testid': 'bar-chart-stub' }, JSON.stringify(props.data.labels))
      }
    },
  }),
}))

function makeBundle(
  versionName: string,
  install: number,
  fail: number,
  timing?: Partial<BundleInstallStatsItem['timing']>,
): BundleInstallStatsItem {
  const total = install + fail
  return {
    version_name: versionName,
    install,
    fail,
    success_rate: total > 0 ? Math.round((install / total) * 1000) / 10 : null,
    timing: {
      samples: timing?.samples ?? 0,
      p50_ms: timing?.p50_ms ?? null,
      p70_ms: timing?.p70_ms ?? null,
      p90_ms: timing?.p90_ms ?? null,
      p95_ms: timing?.p95_ms ?? null,
    },
  }
}

function makeStats(bundles: BundleInstallStatsItem[]): BundleInstallStatsResponse {
  const install = bundles.reduce((sum, bundle) => sum + bundle.install, 0)
  const fail = bundles.reduce((sum, bundle) => sum + bundle.fail, 0)
  const total = install + fail
  return {
    period: {
      requested_days: 7,
      actual_days: 7,
      start: '2026-12-07T00:00:00.000Z',
      end: '2026-12-13T23:59:59.999Z',
    },
    bundles,
    totals: {
      install,
      fail,
      success_rate: total > 0 ? Math.round((install / total) * 1000) / 10 : null,
    },
  }
}

let mountedApp: App | undefined
let container: HTMLDivElement

beforeEach(() => {
  vi.clearAllMocks()
  setActivePinia(createPinia())
  mocks.stats = ref<BundleInstallStatsResponse | null>(null)
  mocks.statsLoading = ref(false)
  mocks.statsError = ref(false)
  mocks.lastChartProps = null
  mocks.barEvents = []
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

async function mountPanel(bundles: BundleInstallStatsItem[]) {
  mocks.stats!.value = makeStats(bundles)
  const pinia = createPinia()
  setActivePinia(pinia)
  mountedApp = createApp(BundleInstallStatsPanel, {
    appId: 'com.example.demo',
    channelId: 101,
    days: 7,
    hidePeriodSelector: true,
    dense: true,
  })
  mountedApp.use(pinia)
  mountedApp.component('RouterLink', defineComponent({
    name: 'RouterLinkStub',
    props: { to: { type: [String, Object], required: true } },
    setup(_props, { slots }) {
      return () => h('a', {}, slots.default?.())
    },
  }))
  mountedApp.use(createI18n({
    legacy: false,
    locale: 'en',
    missingWarn: false,
    fallbackWarn: false,
    messages: {
      en: {
        'bundle-install-stats-title': 'Bundle install performance',
        'bundle-install-stats-help': 'Success rate and install duration percentiles per bundle.',
        'bundle-install-chart-installs-title': 'Installs and failures per bundle',
        'bundle-install-chart-timing-title': 'Install time per bundle',
        'bundle-install-chart-installed': 'Installed',
        'bundle-install-chart-failed': 'Failed',
        'bundle-install-p50': 'P50 install time',
        'bundle-install-p90': 'P90 install time',
        'bundle-install-p95': 'P95 install time',
        'bundle-install-success-rate': 'Success rate',
        'bundle-install-view-chart': 'Chart',
        'bundle-install-view-table': 'By bundle',
        'bundle': 'Bundle',
        'installed': 'Installed',
        'failed': 'Failed',
      },
    },
  }))
  mountedApp.mount(container)
  await nextTick()
  await Promise.resolve()
  await nextTick()
}

function getTabs() {
  const tablist = container.querySelector<HTMLElement>('[data-testid="bundle-install-dense-view"]')!
  const chartTab = tablist.querySelector<HTMLButtonElement>('[id$="-tab-chart"]')!
  const tableTab = tablist.querySelector<HTMLButtonElement>('[id$="-tab-table"]')!
  return { tablist, chartTab, tableTab }
}

function getHeading() {
  return container.querySelector<HTMLHeadingElement>('[data-testid="bundle-install-charts"] h3')
}

function getHeadingText() {
  return getHeading()?.textContent?.trim()
}

describe('BundleInstallStatsPanel dense view', () => {
  it('opens on installs/failures chart when timing samples are absent and switches cleanly with By bundle', async () => {
    await mountPanel([
      makeBundle('2.4.0', 12480, 42),
      makeBundle('2.3.1', 3120, 9),
      makeBundle('2.2.0', 840, 6),
    ])

    const { tablist, chartTab, tableTab } = getTabs()
    expect(chartTab.getAttribute('aria-selected')).toBe('true')
    expect(tableTab.getAttribute('aria-selected')).toBe('false')
    expect(getHeadingText()).toBe('Installs and failures per bundle')
    expect(getHeading()?.getAttribute('title')).toBe('Installs and failures per bundle')

    const denseChart = container.querySelector<HTMLElement>('[data-testid="bundle-install-dense-chart"]')!
    expect(denseChart).toBeTruthy()
    expect(denseChart.dataset.chartKind).toBe('installs')
    expect(mocks.lastChartProps?.data.labels).toEqual(['2.4.0', '2.3.1', '2.2.0'])
    expect(mocks.lastChartProps?.data.datasets.map((d: any) => d.label)).toEqual(['Installed', 'Failed'])
    expect(mocks.lastChartProps?.data.datasets[0].data).toEqual([12480, 3120, 840])
    expect(mocks.lastChartProps?.data.datasets[1].data).toEqual([42, 9, 6])
    expect(mocks.lastChartProps?.options.scales.y.ticks.precision).toBe(0)

    // Switch to By bundle table
    tableTab.click()
    await nextTick()
    expect(tableTab.getAttribute('aria-selected')).toBe('true')
    expect(chartTab.getAttribute('aria-selected')).toBe('false')
    expect(getHeadingText()).toBe('Bundle install performance')
    expect(getHeading()?.getAttribute('title')).toBe('Bundle install performance')
    const table = container.querySelector<HTMLElement>('[data-testid="bundle-install-dense-table"]')!
    expect(table).toBeTruthy()
    expect(table.textContent).toContain('2.4.0')
    expect(table.textContent).toContain('-')

    // Click Chart again -> switches back to installs/failures chart
    chartTab.click()
    await nextTick()
    expect(chartTab.getAttribute('aria-selected')).toBe('true')
    expect(tableTab.getAttribute('aria-selected')).toBe('false')
    expect(getHeadingText()).toBe('Installs and failures per bundle')
    expect(container.querySelector('[data-testid="bundle-install-dense-chart"]')?.getAttribute('data-chart-kind')).toBe('installs')

    // Keyboard navigation between Chart and By bundle tabs
    tablist.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }))
    await nextTick()
    expect(tableTab.getAttribute('aria-selected')).toBe('true')

    tablist.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true }))
    await nextTick()
    expect(chartTab.getAttribute('aria-selected')).toBe('true')

    tablist.dispatchEvent(new KeyboardEvent('keydown', { key: 'End', bubbles: true }))
    await nextTick()
    expect(tableTab.getAttribute('aria-selected')).toBe('true')

    tablist.dispatchEvent(new KeyboardEvent('keydown', { key: 'Home', bubbles: true }))
    await nextTick()
    expect(chartTab.getAttribute('aria-selected')).toBe('true')
  })

  it('plots timing percentiles when timing samples exist and toggles with By bundle', async () => {
    await mountPanel([
      makeBundle('2.4.0', 900, 10, { samples: 400, p50_ms: 3200, p70_ms: 4800, p90_ms: 7500, p95_ms: 9100 }),
      makeBundle('2.3.1', 300, 5, { samples: 120, p50_ms: 4100, p70_ms: 5900, p90_ms: 8800, p95_ms: 10200 }),
    ])

    const { chartTab, tableTab } = getTabs()
    expect(chartTab.getAttribute('aria-selected')).toBe('true')
    expect(getHeadingText()).toBe('Install time per bundle')

    const denseChart = container.querySelector<HTMLElement>('[data-testid="bundle-install-dense-chart"]')!
    expect(denseChart.dataset.chartKind).toBe('timing')
    expect(mocks.lastChartProps?.data.datasets.map((d: any) => d.label)).toEqual([
      'P50 install time',
      'P90 install time',
      'P95 install time',
    ])

    tableTab.click()
    await nextTick()
    expect(tableTab.getAttribute('aria-selected')).toBe('true')
    expect(container.querySelector('[data-testid="bundle-install-dense-table"]')).toBeTruthy()

    chartTab.click()
    await nextTick()
    expect(chartTab.getAttribute('aria-selected')).toBe('true')
    expect(container.querySelector('[data-testid="bundle-install-dense-chart"]')?.getAttribute('data-chart-kind')).toBe('timing')
  })

  it('falls back to installs/failures when timing samples only exist outside the top-10 charted slice', async () => {
    const topTen = Array.from({ length: 10 }, (_, idx) => makeBundle(`2.${10 - idx}.0`, 1000 - idx * 50, 5))
    const eleventh = makeBundle('1.0.0', 1, 0, { samples: 5, p50_ms: 1200, p70_ms: 1500, p90_ms: 2000, p95_ms: 2400 })
    await mountPanel([...topTen, eleventh])

    const denseChart = container.querySelector<HTMLElement>('[data-testid="bundle-install-dense-chart"]')!
    expect(denseChart.dataset.chartKind).toBe('installs')
    expect(getHeadingText()).toBe('Installs and failures per bundle')
    expect(mocks.lastChartProps?.data.labels).toHaveLength(10)
    expect(mocks.lastChartProps?.data.labels).not.toContain('1.0.0')
  })

  it('re-mounts Bar and switches datasets and stacked options when chart kind changes on a mounted panel', async () => {
    await mountPanel([
      makeBundle('2.4.0', 500, 10),
    ])

    expect(mocks.barEvents).toEqual(['mount'])
    expect(container.querySelector('[data-testid="bundle-install-dense-chart"]')?.getAttribute('data-chart-kind')).toBe('installs')
    expect(mocks.lastChartProps?.data.datasets.map((d: any) => d.label)).toEqual(['Installed', 'Failed'])
    expect(mocks.lastChartProps?.data.datasets.map((d: any) => d.data)).toEqual([[500], [10]])
    expect(mocks.lastChartProps?.options.scales.x.stacked).toBe(true)
    expect(mocks.lastChartProps?.options.scales.y.stacked).toBe(true)
    expect(mocks.lastChartProps?.options.scales.y.ticks.precision).toBe(0)

    // Switch live data on the same mounted panel from installs-only to timing data.
    mocks.stats!.value = makeStats([
      makeBundle('2.4.0', 500, 10, { samples: 200, p50_ms: 3100, p70_ms: 4500, p90_ms: 7200, p95_ms: 8800 }),
    ])
    await nextTick()

    expect(mocks.barEvents.filter(event => event === 'mount')).toHaveLength(2)
    expect(mocks.barEvents.filter(event => event === 'unmount')).toHaveLength(1)
    expect(container.querySelector('[data-testid="bundle-install-dense-chart"]')?.getAttribute('data-chart-kind')).toBe('timing')
    expect(getHeadingText()).toBe('Install time per bundle')
    expect(getHeading()?.getAttribute('title')).toBe('Install time per bundle')
    expect(mocks.lastChartProps?.data.datasets.map((d: any) => d.label)).toEqual([
      'P50 install time',
      'P90 install time',
      'P95 install time',
    ])
    expect(mocks.lastChartProps?.data.datasets.map((d: any) => d.data)).toEqual([[3100], [7200], [8800]])
    expect(mocks.lastChartProps?.options.scales.x.stacked).toBe(false)
    expect(mocks.lastChartProps?.options.scales.y.stacked).toBe(false)
    expect(mocks.lastChartProps?.options.scales.y.ticks.precision).toBeUndefined()

    // Switch back from timing data to installs-only data.
    mocks.stats!.value = makeStats([
      makeBundle('2.4.0', 620, 12),
    ])
    await nextTick()

    expect(mocks.barEvents.filter(event => event === 'mount')).toHaveLength(3)
    expect(mocks.barEvents.filter(event => event === 'unmount')).toHaveLength(2)
    expect(container.querySelector('[data-testid="bundle-install-dense-chart"]')?.getAttribute('data-chart-kind')).toBe('installs')
    expect(getHeadingText()).toBe('Installs and failures per bundle')
    expect(getHeading()?.getAttribute('title')).toBe('Installs and failures per bundle')
    expect(mocks.lastChartProps?.data.datasets.map((d: any) => d.label)).toEqual(['Installed', 'Failed'])
    expect(mocks.lastChartProps?.data.datasets.map((d: any) => d.data)).toEqual([[620], [12]])
    expect(mocks.lastChartProps?.options.scales.x.stacked).toBe(true)
    expect(mocks.lastChartProps?.options.scales.y.stacked).toBe(true)
    expect(mocks.lastChartProps?.options.scales.y.ticks.precision).toBe(0)
  })
})
