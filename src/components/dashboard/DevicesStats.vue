<script setup lang="ts">
import type { ChartData, ChartOptions, Plugin } from 'chart.js'
import type { PropType } from 'vue'
import type { TooltipClickHandler } from '~/services/chartTooltip'
import type { DeviceDataCollection, DeviceDataCollectionKey } from '~/services/deviceDataCollection'
import type { NativeActiveDevicesSummary, NativeDailyPlatformActive } from '~/services/nativeDeviceStats'
import type { Organization } from '~/stores/organization'
import { useDark } from '@vueuse/core'
import { computed, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { useRoute, useRouter } from 'vue-router'
import { Line } from '~/components/dashboard/lazyCharts'
import { usePeriodDaysQuery } from '~/composables/usePeriodDaysQuery'
import { createChartScales } from '~/services/chartConfig'
import { useChartData } from '~/services/chartDataService'
import { createTooltipConfig, todayLinePlugin, verticalLinePlugin } from '~/services/chartTooltip'
import { useConsole } from '~/services/console'
import { formatUtcDateParam, generateChartDayLabels, getChartDateRange, getLastNUtcDaysRange, normalizeToUtcStartOfDay } from '~/services/date'
import { DEFAULT_DEVICE_DATA_COLLECTION } from '~/services/deviceDataCollection'
import { formatNumberValue } from '~/services/formatLocale'
import {
  calculateSummaryEvolutionPercent,
  generateDemoDailyPlatformActive,
  generateDemoNativeActiveSummary,
  generateDemoPreviousNativeActiveSummary,
  normalizeNativeActiveDevicesSummary,
} from '~/services/nativeDeviceStats'
import { useDashboardAppsStore } from '~/stores/dashboardApps'
import { useOrganizationStore } from '~/stores/organization'
import { shouldShowDashboardDemoData } from '~/utils/dashboardDemoMode'
import ChartCard from './ChartCard.vue'
import DeviceDataCollectionGate from './DeviceDataCollectionGate.vue'
import NativeDeviceMetricCard from './NativeDeviceMetricCard.vue'
import NativePlatformTrendChart from './NativePlatformTrendChart.vue'
import PeriodDaySelector from './PeriodDaySelector.vue'

const props = defineProps({
  appId: {
    type: String,
    default: '',
  },
  useBillingPeriod: {
    type: Boolean,
    default: true,
  },
  accumulated: {
    type: Boolean,
    default: true,
  },
  reloadTrigger: {
    type: Number,
    default: 0,
  },
  forceDemo: {
    type: Boolean,
    default: false,
  },
  usageKind: {
    type: String,
    default: 'bundle',
  },
  deviceDataCollection: {
    type: Object as () => DeviceDataCollection,
    default: () => ({ ...DEFAULT_DEVICE_DATA_COLLECTION }),
  },
  // 'chart' renders only the version chart: the page owns the title, the
  // shared period selector and the KPI tiles.
  variant: {
    type: String as PropType<'full' | 'chart'>,
    default: 'full',
  },
})

const emit = defineEmits<{
  nativeUsage: [payload: { data: ChartApiData | null, isLoading: boolean }]
}>()

// Demo data generator for devices stats when forceDemo is true
function generateDemoDevicesData(days: number, usageKind: string = 'bundle'): { labels: string[], datasets: { label: string, data: number[] }[] } {
  const labels: string[] = []
  const today = normalizeToUtcStartOfDay()

  for (let i = days - 1; i >= 0; i--) {
    const date = new Date(today)
    date.setUTCDate(date.getUTCDate() - i)
    labels.push(date.toISOString().slice(0, 10))
  }

  // Generate realistic version adoption data
  // Simulate gradual migration from old version to new version
  const oldVersionData: number[] = []
  const newVersionData: number[] = []

  for (let i = 0; i < days; i++) {
    // Old version starts at ~85% and decreases
    const oldBase = 85 - (i * 2.5)
    const oldValue = Math.max(15, oldBase + (Math.random() * 5 - 2.5))

    // New version starts at ~15% and increases
    const newBase = 15 + (i * 2.5)
    const newValue = Math.min(85, newBase + (Math.random() * 5 - 2.5))

    // Normalize to ensure they roughly add up to 100%
    const total = oldValue + newValue
    oldVersionData.push(Math.round((oldValue / total) * 100 * 10) / 10)
    newVersionData.push(Math.round((newValue / total) * 100 * 10) / 10)
  }

  const labelsByKind = usageKind === 'native'
    ? ['iOS 1.0.0', 'Android 1.1.0']
    : ['2.0.5', '2.1.0']

  return {
    labels,
    datasets: [
      { label: labelsByKind[0], data: oldVersionData },
      { label: labelsByKind[1], data: newVersionData },
    ],
  }
}

interface ChartDataset {
  label: string
  data: Array<number | undefined>
  metaCountValues?: Array<number | undefined>
}

interface ChartApiData {
  labels: string[]
  datasets: ChartDataset[]
  activeDevices?: NativeActiveDevicesSummary
  previousPeriodActiveDevices?: NativeActiveDevicesSummary
  dailyPlatformActive?: NativeDailyPlatformActive
}

const isDark = useDark()
const { t } = useI18n()
const route = useRoute('/app/[app]')
const router = useRouter()
const organizationStore = useOrganizationStore()
const capgo = useConsole()
const rawChartData = ref<ChartApiData | null>(null)
const rawThirtyDayChartData = ref<ChartApiData | null>(null)

const detectedAppId = ref('')
const activeAppId = computed(() => props.appId || detectedAppId.value)
const isNativeUsage = computed(() => props.usageKind === 'native')
// Bundle shares come from daily_version `get`: update offers to devices that are
// not on the offered bundle yet, not the bundles devices run. Label them as such.
const titleKey = computed(() => isNativeUsage.value ? 'active_users_by_native_version' : 'bundle-offers-by-version')
const countUnitLabel = computed(() => isNativeUsage.value ? t('devices') : t('bundle-offers-unit'))

// Cache for bundle ID lookups (version name -> bundle ID)
const bundleIdCache = ref<Record<string, number>>({})

// Create a mapping from version label to itself for tooltip clicks
// Version names are the labels (e.g., "1.0.0")
const versionByLabel = computed(() => {
  const mapping: Record<string, string> = {}
  const datasets = rawChartData.value?.datasets ?? []
  datasets.forEach((dataset) => {
    // The label is the version name, we use it as both key and value
    mapping[dataset.label] = dataset.label
  })
  return mapping
})

// Look up bundle ID and navigate directly to bundle page
async function navigateToBundle(versionName: string) {
  // Check cache first
  if (bundleIdCache.value[versionName]) {
    router.push(`/app/${activeAppId.value}/bundle/${bundleIdCache.value[versionName]}`)
    return
  }

  // Query the database to get the bundle ID from version name
  const { data } = await capgo
    .from('app_versions')
    .select('id')
    .eq('app_id', activeAppId.value)
    .eq('name', versionName)
    .limit(1)
    .single()

  if (data?.id) {
    // Cache the result
    bundleIdCache.value[versionName] = data.id
    router.push(`/app/${activeAppId.value}/bundle/${data.id}`)
  }
}

// Click handler for tooltip items - navigates directly to bundle page
// Disabled in demo mode to prevent navigation to non-existent bundles
const tooltipClickHandler = computed<TooltipClickHandler | undefined>(() => {
  if (props.forceDemo || isNativeUsage.value)
    return undefined
  return {
    onAppClick: navigateToBundle,
    appIdByLabel: versionByLabel.value,
  }
})
const isLoading = ref(true)

// Native release table reuses this native_usage response instead of
// requesting the same period a second time. isLoading also covers the 30-day
// summary request, so the table only waits while the period data is missing.
watch([rawChartData, isLoading], ([data, loading]) => {
  if (isNativeUsage.value)
    emit('nativeUsage', { data, isLoading: loading && data === null })
}, { immediate: true })
const { days: periodDays } = usePeriodDaysQuery()
const currentRange = ref<{ startDate: Date, endDate: Date } | null>(null)
let requestToken = 0

// Cache for both billing period and last 30 days data
const cachedBillingData = ref<{ data: ChartApiData, range: { startDate: Date, endDate: Date } } | null>(null)
const cachedFixedData = ref<{ data: ChartApiData, range: { startDate: Date, endDate: Date } } | null>(null)
const cachedThirtyDaySummaryData = ref<{ data: ChartApiData, range: { startDate: Date, endDate: Date } } | null>(null)
const isFetchingThirtyDaySummary = ref(false)
let thirtyDaySummaryRequestToken = 0
let summaryRefreshPending = false

const latestVersion = computed(() => {
  const chartData = rawChartData.value
  const datasets = chartData?.datasets ?? []

  if (!datasets.length)
    return null

  const lastIndexWithData = datasets.reduce((maxIndex, dataset) => {
    const values = dataset.data ?? []

    for (let index = values.length - 1; index >= 0; index--) {
      const value = values[index]
      if (typeof value === 'number' && !Number.isNaN(value))
        return Math.max(maxIndex, index)
    }

    return maxIndex
  }, -1)

  if (lastIndexWithData < 0)
    return null

  const totalCountAtLastDay = datasets.reduce((sum, dataset) => {
    const countValues = (dataset as any)?.metaCountValues as Array<number | undefined> | undefined
    const countAtIndex = countValues?.[lastIndexWithData]
    const numericCount = typeof countAtIndex === 'number' && !Number.isNaN(countAtIndex) ? countAtIndex : 0
    return sum + Math.max(0, numericCount)
  }, 0)
  const hasCountMetadata = totalCountAtLastDay > 0

  const datasetAtLastDay = datasets.reduce<{ name: string, count: number, share: number } | null>((current, dataset) => {
    const value = dataset.data?.[lastIndexWithData]
    const numericValue = typeof value === 'number' && !Number.isNaN(value) ? value : null

    if (numericValue === null)
      return current

    const countValues = (dataset as any)?.metaCountValues as Array<number | undefined> | undefined
    const countAtIndex = countValues?.[lastIndexWithData]
    const count = typeof countAtIndex === 'number' && !Number.isNaN(countAtIndex)
      ? Math.max(0, countAtIndex)
      : 0
    const share = totalCountAtLastDay > 0
      ? (count / totalCountAtLastDay) * 100
      : Math.max(0, numericValue)
    if (!current)
      return { name: dataset.label, count, share }

    if (hasCountMetadata) {
      if (count > current.count || (count === current.count && share > current.share))
        return { name: dataset.label, count, share }
      return current
    }

    if (share > current.share)
      return { name: dataset.label, count, share }

    return current
  }, null)

  if (datasetAtLastDay)
    return datasetAtLastDay

  const fallbackDataset = datasets.reduce<{ label: string, value: number } | null>((current, dataset) => {
    const value = dataset.data?.[lastIndexWithData]
    const numericValue = typeof value === 'number' && !Number.isNaN(value) ? value : null
    if (numericValue === null)
      return current
    if (!current || numericValue > current.value)
      return { label: dataset.label, value: numericValue }
    return current
  }, null)
  if (fallbackDataset) {
    return {
      name: fallbackDataset.label,
      count: 0,
      share: Math.max(0, fallbackDataset.value),
    }
  }

  return null
})
const latestVersionPercentageDisplay = computed(() => {
  const rawPercentage = latestVersion.value?.share
  if (rawPercentage === null || rawPercentage === undefined)
    return ''

  const numeric = Number(rawPercentage)
  if (!Number.isFinite(numeric))
    return ''

  return `${formatNumberValue(numeric, { minimumFractionDigits: 1, maximumFractionDigits: 1 })}%`
})
const latestVersionCountDisplay = computed(() => {
  const count = latestVersion.value?.count ?? 0
  return formatNumberValue(count)
})

function resolveOrganizationForCurrentContext(): Organization | undefined {
  if (activeAppId.value) {
    const org = organizationStore.getOrgByAppId(activeAppId.value)
    if (org)
      return org
  }
  return organizationStore.currentOrganization
}

function getDateRange() {
  if (!props.useBillingPeriod)
    return getLastNUtcDaysRange(periodDays.value)

  const activeOrganization = resolveOrganizationForCurrentContext()
  return getChartDateRange(
    true,
    activeOrganization?.subscription_start,
    activeOrganization?.subscription_end,
  )
}

const totalDays = computed(() => {
  if (!currentRange.value) {
    return rawChartData.value?.labels.length ?? 0
  }

  // Both modes: show full date range (billing cycle or last 30 days)
  const { startDate, endDate } = currentRange.value
  return Math.floor((endDate.getTime() - startDate.getTime()) / (1000 * 60 * 60 * 24)) + 1
})

function generateDayLabels(_totalLength: number) {
  if (!currentRange.value)
    return []

  // Both modes: generate labels for the full date range
  const { startDate, endDate } = currentRange.value
  return generateChartDayLabels(startDate, endDate)
}

const processedChartData = computed<ChartData<'line'> | null>(() => {
  if (!rawChartData.value)
    return null

  const targetLength = totalDays.value

  // Calculate offset for padding in both modes
  // If API data starts later than our range start, we need padding
  let dataOffset = 0
  if (currentRange.value && rawChartData.value.labels.length > 0) {
    const firstApiDate = new Date(rawChartData.value.labels[0])
    const rangeStart = currentRange.value.startDate
    dataOffset = Math.floor((firstApiDate.getTime() - rangeStart.getTime()) / (1000 * 60 * 60 * 24))
    if (dataOffset < 0)
      dataOffset = 0
  }

  let globalLastDataIndex = -1
  const normalizedDatasets = rawChartData.value.datasets.map((dataset) => {
    const rawValues = dataset.data ?? []
    const rawCountValues = Array.isArray((dataset as any).metaCountValues)
      ? ((dataset as any).metaCountValues as Array<number | undefined>)
      : []
    const limitIndex = (() => {
      if (!props.useBillingPeriod)
        return rawValues.length - 1

      if (!currentRange.value)
        return rawValues.length - 1

      const today = normalizeToUtcStartOfDay(new Date())
      const diff = Math.floor((today.getTime() - currentRange.value.startDate.getTime()) / (24 * 60 * 60 * 1000))

      if (Number.isNaN(diff))
        return -1

      if (diff < 0)
        return -1

      return Math.min(diff, rawValues.length - 1)
    })()
    const normalizedValues = rawValues.map((value) => {
      if (typeof value === 'number')
        return value
      if (value === null || value === undefined)
        return undefined
      const parsed = Number(value)
      return Number.isNaN(parsed) ? undefined : parsed
    }).map((value, index) => {
      if (limitIndex < 0)
        return undefined
      if (index > limitIndex)
        return undefined
      return value
    })
    const normalizedCountValues = rawCountValues.map((value) => {
      if (typeof value === 'number')
        return Math.max(0, Math.round(value))
      if (value === null || value === undefined)
        return undefined
      const parsed = Number(value)
      return Number.isNaN(parsed) ? undefined : Math.max(0, Math.round(parsed))
    }).map((value, index) => {
      if (limitIndex < 0)
        return undefined
      if (index > limitIndex)
        return undefined
      return value
    })

    for (let index = normalizedValues.length - 1; index >= 0; index--) {
      const candidate = normalizedValues[index]
      if (typeof candidate === 'number' && Number.isFinite(candidate)) {
        // Account for offset when tracking last data index
        globalLastDataIndex = Math.max(globalLastDataIndex, index + dataOffset)
        break
      }
    }

    return { dataset, normalizedValues, normalizedCountValues }
  })
  const formattedLabels = generateDayLabels(targetLength)
  const datasets: ChartData<'line'>['datasets'] = []

  normalizedDatasets.forEach(({ dataset, normalizedValues, normalizedCountValues }, datasetIndex) => {
    // Pad with nulls at the start if needed (when billing period starts before API data)
    const paddedValues = Array.from({ length: targetLength }, (_val, index) => {
      const dataIndex = index - dataOffset
      return dataIndex >= 0 && dataIndex < normalizedValues.length ? normalizedValues[dataIndex] : undefined
    })
    const paddedCountValues = Array.from({ length: targetLength }, (_val, index) => {
      const dataIndex = index - dataOffset
      return dataIndex >= 0 && dataIndex < normalizedCountValues.length ? normalizedCountValues[dataIndex] : undefined
    })
    const previousDataset = datasetIndex > 0 ? datasets[datasetIndex - 1] : null
    const previousDatasetData = previousDataset && Array.isArray(previousDataset.data)
      ? previousDataset.data as Array<number | null | undefined>
      : undefined
    let lastKnownBaseValue = 0
    let hasSeenValue = false
    const tooltipBaseValues: Array<number | null> = []
    const processedData = props.accumulated
      ? paddedValues.map((value, pointIndex) => {
          if (globalLastDataIndex < 0) {
            tooltipBaseValues.push(null)
            return null
          }
          if (globalLastDataIndex >= 0 && pointIndex > globalLastDataIndex) {
            tooltipBaseValues.push(null)
            return null
          }
          if (typeof value === 'number' && Number.isFinite(value)) {
            lastKnownBaseValue = value
            hasSeenValue = true
          }

          const hasValidValue = typeof value === 'number' && Number.isFinite(value)
          const baseValue = hasValidValue
            ? value
            : hasSeenValue
              ? lastKnownBaseValue
              : null
          tooltipBaseValues.push(baseValue)
          const previousValueRaw = previousDatasetData?.[pointIndex]
          const hasPreviousValue = typeof previousValueRaw === 'number' && Number.isFinite(previousValueRaw)
          const previousValue = hasPreviousValue ? previousValueRaw : 0
          if (baseValue === null)
            return null

          const stackedValue = datasetIndex === 0 ? baseValue : baseValue + previousValue

          if (!Number.isFinite(stackedValue))
            return datasetIndex > 0 && hasPreviousValue ? previousValue : null

          return stackedValue
        })
      : paddedValues.map((val, pointIndex) => {
          if (globalLastDataIndex >= 0 && pointIndex > globalLastDataIndex) {
            tooltipBaseValues.push(null)
            paddedCountValues[pointIndex] = undefined
            return null
          }
          const numericValue = typeof val === 'number' && Number.isFinite(val) ? val : null
          tooltipBaseValues.push(numericValue)
          return numericValue
        })

    const chartDataset = {
      ...dataset,
      data: processedData,
      fill: props.accumulated ? (datasetIndex === 0 ? 'origin' : '-1') : false,
      tension: 0.3,
      pointRadius: props.accumulated ? 0 : 2,
      pointBorderWidth: 0,
      borderWidth: 2,
    } as ChartData<'line'>['datasets'][number]
    Object.assign(chartDataset, {
      metaBaseValues: tooltipBaseValues,
      metaCountValues: paddedCountValues,
    })
    datasets.push(chartDataset)
  })

  return {
    labels: formattedLabels,
    datasets,
  }
})

// Demo mode: payment-failed overlay, or org dashboard with zero apps.
// A real app page never uses sample data just because the org store is stale.
const dashboardAppsStore = useDashboardAppsStore()
const isDemoMode = computed(() => shouldShowDashboardDemoData({
  forceDemo: props.forceDemo,
  appId: activeAppId.value,
  appsCount: dashboardAppsStore.apps.length,
  appsLoaded: dashboardAppsStore.isLoaded,
}))

const hasData = computed(() => !!(processedChartData.value && processedChartData.value.datasets.length > 0) || isDemoMode.value)

// Compact card (variant "chart"): a readable bundle mix even with dozens of
// bundles. Each day is normalized from device counts so it always adds up to
// 100%, a day without data keeps the previous mix instead of dropping to 0,
// and only the top bundles get a color; the rest are grouped as "Other".
const COMPACT_TOP_BUNDLES = 4
const COMPACT_PALETTE = ['#119eff', '#22c55e', '#f59e0b', '#a855f7']
const COMPACT_OTHER_COLOR = '#94a3b8'
const compactChart = computed(() => {
  const source = processedChartData.value
  const empty = { data: { labels: [], datasets: [] } as ChartData<'line'>, legend: [] as Array<{ name: string, color: string, share: string, devices: string }>, counts: [] as number[] }
  if (!source || props.variant !== 'chart')
    return empty
  const labels = (source.labels ?? []) as string[]
  const series = source.datasets.map((dataset) => {
    const base = (dataset as { metaBaseValues?: Array<number | null> }).metaBaseValues ?? []
    const counts = (dataset as { metaCountValues?: Array<number | undefined> }).metaCountValues ?? []
    return { name: String(dataset.label ?? ''), base, counts }
  })
  const hasCounts = series.some(entry => entry.counts.some(value => (value ?? 0) > 0))
  // Raw weight per bundle and day: device counts when known, else the share.
  const weight = (entry: typeof series[number], index: number) => Math.max(0, Number(hasCounts ? entry.counts[index] ?? 0 : entry.base[index] ?? 0) || 0)

  const days = labels.length
  const shares: number[][] = series.map(() => Array.from<number>({ length: days }).fill(0))
  const devicesPerDay: number[] = Array.from<number>({ length: days }).fill(0)
  let lastKnown: number[] | null = null
  const hasDay: boolean[] = []
  for (let day = 0; day < days; day++) {
    const weights = series.map(entry => weight(entry, day))
    const total = weights.reduce((sum, value) => sum + value, 0)
    if (total > 0) {
      lastKnown = weights.map(value => (value / total) * 100)
      devicesPerDay[day] = hasCounts ? total : 0
    }
    hasDay[day] = !!lastKnown
    if (lastKnown) {
      for (let entry = 0; entry < series.length; entry++)
        shares[entry][day] = lastKnown[entry]
    }
  }
  const lastDay = hasDay.lastIndexOf(true)
  if (lastDay < 0)
    return empty

  const ranked = series
    .map((entry, index) => ({ ...entry, index, latest: shares[index][lastDay] }))
    .filter(entry => shares[entry.index].some(value => value > 0))
    .sort((a, b) => b.latest - a.latest)
  const top = ranked.slice(0, COMPACT_TOP_BUNDLES)
  const rest = ranked.slice(COMPACT_TOP_BUNDLES)
  const valuesFor = (indexes: number[]) => Array.from({ length: days }, (_value, day) => hasDay[day]
    ? indexes.reduce((sum, index) => sum + shares[index][day], 0)
    : null)
  const countsFor = (indexes: number[]) => Array.from({ length: days }, (_value, day) => indexes.reduce((sum, index) => sum + Math.max(0, Number(series[index].counts[day] ?? 0) || 0), 0))

  const groups = [
    ...top.map((entry, rank) => ({ name: entry.name, color: COMPACT_PALETTE[rank], indexes: [entry.index] })),
    ...(rest.length ? [{ name: t('version-chart-other'), color: COMPACT_OTHER_COLOR, indexes: rest.map(entry => entry.index) }] : []),
  ]
  // Bottom to top: Other, then the top bundles from smallest to largest, so a
  // new bundle grows from the baseline and the dominant one fills the top.
  const stackOrder = [...groups].reverse()
  const datasets = stackOrder.map((group, position) => ({
    label: group.name,
    data: valuesFor(group.indexes),
    borderColor: group.color,
    backgroundColor: `${group.color}66`,
    borderWidth: 1.5,
    fill: position === 0 ? 'origin' : '-1',
    pointRadius: 0,
    pointHoverRadius: 3,
    tension: 0.25,
    cubicInterpolationMode: 'monotone' as const,
    metaCounts: countsFor(group.indexes),
  }))
  return {
    data: { labels, datasets } as ChartData<'line'>,
    legend: groups.map(group => ({
      name: group.name,
      color: group.color,
      share: `${formatNumberValue(valuesFor(group.indexes)[lastDay] ?? 0, { maximumFractionDigits: 1 })}%`,
      devices: formatNumberValue(countsFor(group.indexes)[lastDay] ?? 0),
    })),
    counts: devicesPerDay,
  }
})

const compactChartOptions = computed<ChartOptions<'line'>>(() => {
  const tickColor = isDark.value ? '#94a3b8' : '#64748b'
  const gridColor = isDark.value ? 'rgba(148, 163, 184, 0.12)' : 'rgba(100, 116, 139, 0.12)'
  return {
    responsive: true,
    maintainAspectRatio: false,
    animation: false,
    // Filled areas have no points to hit, so hover by x position.
    interaction: { mode: 'index', intersect: false },
    plugins: {
      legend: { display: false },
      tooltip: {
        enabled: true,
        itemSort: (a, b) => Number(b.raw ?? 0) - Number(a.raw ?? 0),
        callbacks: {
          label: (item) => {
            const counts = (item.dataset as { metaCounts?: number[] }).metaCounts ?? []
            const devices = counts[item.dataIndex] ?? 0
            const share = `${formatNumberValue(Number(item.raw ?? 0), { maximumFractionDigits: 1 })}%`
            return devices > 0 ? `${item.dataset.label}: ${share} (${formatNumberValue(devices)} ${countUnitLabel.value})` : `${item.dataset.label}: ${share}`
          },
        },
      },
    },
    scales: {
      x: { grid: { display: false }, ticks: { color: tickColor, maxRotation: 0, autoSkip: true, maxTicksLimit: 6 } },
      y: {
        stacked: true,
        min: 0,
        max: 100,
        grid: { color: gridColor },
        ticks: { color: tickColor, stepSize: 25, callback: value => `${value}%` },
      },
    },
  }
})

const selectedPeriodActiveDevices = computed((): NativeActiveDevicesSummary | null => {
  if (isDemoMode.value)
    return generateDemoNativeActiveSummary(periodDays.value)

  if (rawChartData.value?.activeDevices)
    return normalizeNativeActiveDevicesSummary(rawChartData.value.activeDevices)

  return null
})

const selectedPeriodPreviousActiveDevices = computed((): NativeActiveDevicesSummary | null => {
  if (isDemoMode.value)
    return generateDemoPreviousNativeActiveSummary(periodDays.value)

  if (rawChartData.value?.previousPeriodActiveDevices)
    return normalizeNativeActiveDevicesSummary(rawChartData.value.previousPeriodActiveDevices)

  return null
})

const thirtyDayActiveDevices = computed(() => {
  if (isDemoMode.value)
    return generateDemoNativeActiveSummary(30)

  if (!props.useBillingPeriod && periodDays.value === 30 && rawChartData.value?.activeDevices)
    return normalizeNativeActiveDevicesSummary(rawChartData.value.activeDevices)

  if (rawThirtyDayChartData.value?.activeDevices)
    return normalizeNativeActiveDevicesSummary(rawThirtyDayChartData.value.activeDevices)

  return normalizeNativeActiveDevicesSummary(null)
})

const selectedPeriodDailyPlatformActive = computed<NativeDailyPlatformActive | null>(() => {
  if (isDemoMode.value) {
    const labels = rawChartData.value?.labels ?? []
    return labels.length ? generateDemoDailyPlatformActive(labels) : null
  }

  if (rawChartData.value?.dailyPlatformActive)
    return rawChartData.value.dailyPlatformActive

  return null
})

const selectedPeriodLabel = computed(() => {
  if (periodDays.value === 1)
    return t('one-day')
  if (periodDays.value === 3)
    return t('three-days')
  if (periodDays.value === 7)
    return t('seven-days')
  return t('max-period')
})

const totalActiveEvolution = computed(() => calculateSummaryEvolutionPercent(
  selectedPeriodActiveDevices.value?.total,
  selectedPeriodPreviousActiveDevices.value?.total,
))
const androidActiveEvolution = computed(() => calculateSummaryEvolutionPercent(
  selectedPeriodActiveDevices.value?.android,
  selectedPeriodPreviousActiveDevices.value?.android,
))
const iosActiveEvolution = computed(() => calculateSummaryEvolutionPercent(
  selectedPeriodActiveDevices.value?.ios,
  selectedPeriodPreviousActiveDevices.value?.ios,
))
const showNativeKpis = computed(() => isNativeUsage.value && props.variant === 'full')
const versionChartRequirements = computed<DeviceDataCollectionKey[]>(() => isNativeUsage.value ? ['version_build'] : [])
const isThirtyDaySummaryLoading = computed(() => isFetchingThirtyDaySummary.value || (isLoading.value && isNativeUsage.value && (props.useBillingPeriod || periodDays.value !== 30)))

const todayLineOptions = computed(() => {
  if (!props.useBillingPeriod || !currentRange.value)
    return { enabled: false }

  const today = normalizeToUtcStartOfDay(new Date())
  const { startDate, endDate } = currentRange.value

  if (today < startDate || today > endDate)
    return { enabled: false }

  const index = Math.floor((today.getTime() - startDate.getTime()) / (24 * 60 * 60 * 1000))
  const labels = Array.isArray(processedChartData.value?.labels) ? processedChartData.value!.labels : []

  if (index < 0 || index >= labels.length)
    return { enabled: false }

  const strokeColor = isDark.value ? 'rgba(165, 180, 252, 0.75)' : 'rgba(99, 102, 241, 0.7)'
  const glowColor = isDark.value ? 'rgba(129, 140, 248, 0.35)' : 'rgba(165, 180, 252, 0.35)'
  const badgeFill = isDark.value ? 'rgba(67, 56, 202, 0.45)' : 'rgba(199, 210, 254, 0.85)'
  const textColor = isDark.value ? '#e0e7ff' : '#312e81'

  return {
    enabled: true,
    xIndex: index,
    label: t('today'),
    color: strokeColor,
    glowColor,
    badgeFill,
    textColor,
  }
})

const chartOptions = computed<ChartOptions<'line'>>(() => {
  const hasMultipleDatasets = (processedChartData.value?.datasets.length ?? 0) > 1
  // Dates come from the range actually shown (billing period or the 1-30 day
  // window); the tooltip's fallback assumes a 30-day window.
  const tooltipOptions = createTooltipConfig(hasMultipleDatasets, props.accumulated, currentRange.value?.startDate ?? false, hasMultipleDatasets ? tooltipClickHandler.value : undefined, isNativeUsage.value ? undefined : t('bundle-offers-total'))

  const pluginOptions = {
    legend: {
      display: false,
    },
    title: { display: false },
    tooltip: tooltipOptions,
    filler: {
      propagate: false,
    },
    todayLine: todayLineOptions.value,
  } as const

  return {
    maintainAspectRatio: false,
    scales: (() => {
      const scales = createChartScales(isDark.value, {
        max: props.accumulated ? 110 : 100,
        xStacked: props.accumulated,
        yStacked: props.accumulated,
        yTickCallback: (tickValue: string | number) => {
          const numericValue = typeof tickValue === 'number' ? tickValue : Number(tickValue)
          if (props.accumulated && numericValue > 100)
            return ''
          const display = Number.isFinite(numericValue)
            ? formatNumberValue(numericValue, { minimumFractionDigits: 1, maximumFractionDigits: 1 })
            : tickValue
          return `${display}%`
        },
      })
      const labelCount = processedChartData.value?.labels?.length ?? 0
      if (labelCount <= 2)
        Object.assign(scales.x, { offset: true })
      return scales
    })(),
    plugins: pluginOptions as unknown as NonNullable<ChartOptions<'line'>['plugins']>,
  }
})

const chartPlugins = [verticalLinePlugin, todayLinePlugin] as unknown as Plugin<'line'>[]

async function loadThirtyDaySummary(loadToken: number, loadAppId?: string) {
  if (!isNativeUsage.value || !activeAppId.value || props.forceDemo) {
    rawThirtyDayChartData.value = null
    return
  }

  const expectedAppId = loadAppId ?? activeAppId.value
  const forceRefetch = summaryRefreshPending

  if (!props.useBillingPeriod && periodDays.value === 30) {
    rawThirtyDayChartData.value = rawChartData.value
    return
  }

  const { startDate, endDate } = getLastNUtcDaysRange(30)
  const cacheIsValid = cachedThirtyDaySummaryData.value
    && cachedThirtyDaySummaryData.value.range.startDate.getTime() === startDate.getTime()
    && cachedThirtyDaySummaryData.value.range.endDate.getTime() === endDate.getTime()

  if (cacheIsValid && !forceRefetch && cachedThirtyDaySummaryData.value) {
    rawThirtyDayChartData.value = cachedThirtyDaySummaryData.value.data
    return
  }

  const summaryToken = ++thirtyDaySummaryRequestToken
  isFetchingThirtyDaySummary.value = true
  try {
    const data = await useChartData(capgo, expectedAppId, startDate, endDate, 'native', { forceRefetch })
    if (loadToken !== requestToken)
      return
    if (expectedAppId !== activeAppId.value)
      return
    rawThirtyDayChartData.value = data
    if (data) {
      summaryRefreshPending = false
      cachedThirtyDaySummaryData.value = { data, range: { startDate, endDate } }
    }
  }
  catch (error) {
    console.error('[DevicesStats] Error fetching 30-day native summary:', error)
    if (loadToken !== requestToken)
      return
    if (expectedAppId !== activeAppId.value)
      return
    rawThirtyDayChartData.value = null
  }
  finally {
    if (summaryToken === thirtyDaySummaryRequestToken)
      isFetchingThirtyDaySummary.value = false
  }
}

// The fixed 30-day native chart and the KPI summary represent the same data.
// Share one cache so refreshing either cannot leave stale counts in the other.
function selectedChartCache() {
  if (props.useBillingPeriod)
    return { cache: cachedBillingData, isSummary: false }
  if (isNativeUsage.value && periodDays.value === 30)
    return { cache: cachedThirtyDaySummaryData, isSummary: true }
  return { cache: cachedFixedData, isSummary: false }
}

async function loadData(forceRefetch = false) {
  if (!activeAppId.value) {
    rawChartData.value = null
    rawThirtyDayChartData.value = null
    return
  }

  // If forceDemo is true (payment failed), use demo data instead of fetching
  if (props.forceDemo) {
    requestToken++
    const { startDate, endDate } = getDateRange()
    const days = Math.floor((endDate.getTime() - startDate.getTime()) / (1000 * 60 * 60 * 24)) + 1
    const demoData = generateDemoDevicesData(days, props.usageKind)
    rawChartData.value = demoData
    currentRange.value = { startDate, endDate }
    if (isNativeUsage.value) {
      const thirtyDayRange = getLastNUtcDaysRange(30)
      rawThirtyDayChartData.value = {
        labels: generateChartDayLabels(thirtyDayRange.startDate, thirtyDayRange.endDate),
        datasets: demoData.datasets,
      }
    }
    isLoading.value = false
    return
  }

  // A chart-only reload must also bypass both summary caches when KPIs return.
  if (forceRefetch && isNativeUsage.value)
    summaryRefreshPending = true

  const currentToken = ++requestToken
  const requestedAppId = activeAppId.value
  if (props.useBillingPeriod) {
    try {
      await organizationStore.dedupFetchOrganizations()
      await organizationStore.awaitInitialLoad()
    }
    catch (error) {
      console.error('[DevicesStats] Error preparing organization data for mobile stats:', error)
    }
    if (currentToken !== requestToken || requestedAppId !== activeAppId.value)
      return
  }

  const { startDate, endDate } = getDateRange()
  const { cache, isSummary } = selectedChartCache()
  const refreshChart = forceRefetch || (isSummary && summaryRefreshPending)
  const cachedData = cache.value

  // Validate cache: dates must match (comparing timestamps to avoid reference issues)
  const cacheIsValid = cachedData
    && cachedData.range.startDate.getTime() === startDate.getTime()
    && cachedData.range.endDate.getTime() === endDate.getTime()

  if (cacheIsValid && !refreshChart) {
    rawChartData.value = cachedData.data
    currentRange.value = cachedData.range
    isLoading.value = false
    if (showNativeKpis.value)
      await loadThirtyDaySummary(currentToken, requestedAppId)
    return
  }

  cache.value = null
  isLoading.value = true
  rawChartData.value = null
  currentRange.value = { startDate, endDate }

  try {
    const data = await useChartData(capgo, requestedAppId, startDate, endDate, props.usageKind === 'native' ? 'native' : 'bundle', { forceRefetch: refreshChart })

    if (currentToken !== requestToken || requestedAppId !== activeAppId.value)
      return

    rawChartData.value = data

    if (data) {
      cache.value = { data, range: { startDate, endDate } }
      if (isSummary)
        summaryRefreshPending = false
    }

    if (showNativeKpis.value)
      await loadThirtyDaySummary(currentToken, requestedAppId)
  }
  catch (error) {
    console.error('[DevicesStats] Error fetching chart data:', error)
    if (currentToken !== requestToken || requestedAppId !== activeAppId.value)
      return
    rawChartData.value = null
  }
  finally {
    if (currentToken === requestToken && requestedAppId === activeAppId.value) {
      isLoading.value = false
    }
  }
}

watch(activeAppId, (appId, previousAppId) => {
  if (isNativeUsage.value && previousAppId && appId !== previousAppId)
    emit('nativeUsage', { data: null, isLoading: true })
})

defineExpose({ reload: () => loadData(true) })

watch(() => props.variant, async () => {
  if (showNativeKpis.value && !isLoading.value && !props.forceDemo)
    await loadThirtyDaySummary(requestToken, activeAppId.value)
})

watch(periodDays, async () => {
  if (activeAppId.value)
    await loadData(true)
})

// Watch billing period changes - use cached data if available
watch(() => props.useBillingPeriod, async () => {
  if (activeAppId.value)
    await loadData(false) // Use cache if available
})

// Watch forceDemo changes - reload with demo data or real data
watch(() => props.forceDemo, async () => {
  if (activeAppId.value)
    await loadData(true) // Force reload to switch between demo/real data
})

// Watch for reload trigger - force refetch
watch(() => props.reloadTrigger, async () => {
  if (activeAppId.value)
    await loadData(true) // Force refetch
})

watch(
  () => [route.path, route.params.app as string | undefined] as const,
  async ([path, packageId], old) => {
    if (props.appId)
      return
    const oldPackageId = old?.[1]
    // Check for app route pattern
    if (path.includes('/app/') && packageId) {
      const packageChanged = packageId !== oldPackageId
      detectedAppId.value = packageId
      if (packageChanged) {
        // Clear cache when switching apps
        cachedBillingData.value = null
        cachedFixedData.value = null
        cachedThirtyDaySummaryData.value = null
        await loadData(true) // Force refetch for new app
      }
      else if (!rawChartData.value) {
        // Initial load - no data yet
        await loadData(true)
      }
    }
    else {
      detectedAppId.value = ''
      requestToken++
      rawChartData.value = null
      isLoading.value = true
    }
  },
  { immediate: true },
)

watch(
  () => [props.appId, props.usageKind] as const,
  async ([packageId, usageKind], old) => {
    const oldPackageId = old?.[0]
    const oldUsageKind = old?.[1]
    const usageKindChanged = oldUsageKind !== undefined && usageKind !== oldUsageKind

    if (!packageId && !usageKindChanged)
      return

    if (packageId)
      detectedAppId.value = packageId

    if (!activeAppId.value)
      return

    const packageChanged = !!packageId && packageId !== oldPackageId

    if (packageChanged || usageKindChanged) {
      cachedBillingData.value = null
      cachedFixedData.value = null
      cachedThirtyDaySummaryData.value = null
      await loadData(true)
    }
    else if (!rawChartData.value) {
      await loadData(true)
    }
  },
  { immediate: true },
)
</script>

<template>
  <section class="flex flex-col gap-4">
    <div v-if="props.variant === 'full'" class="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
      <div class="min-w-0">
        <h2 class="text-base font-semibold text-slate-950 dark:text-white sm:text-lg">
          {{ t(titleKey) }}
        </h2>
      </div>
      <PeriodDaySelector
        v-model="periodDays"
        :labels="{ 30: 'max-period' }"
      />
    </div>

    <DeviceDataCollectionGate
      v-if="showNativeKpis"
      :app-id="activeAppId"
      :collection="props.deviceDataCollection"
      :requires="['platform']"
    >
      <div class="flex flex-col gap-6">
        <div>
          <div class="mb-3">
            <h3 class="text-sm font-semibold uppercase tracking-[0.18em] text-slate-500 dark:text-slate-400">
              {{ t('native-active-devices-last-30-days') }}
            </h3>
            <p class="mt-1 text-sm text-slate-600 dark:text-slate-300">
              {{ t('native-active-devices-help') }}
            </p>
          </div>
          <div class="grid grid-cols-1 gap-4 sm:grid-cols-3">
            <NativeDeviceMetricCard
              :title="t('native-active-devices-android')"
              :value="thirtyDayActiveDevices.android"
              :subtitle="t('native-active-devices-last-30-days')"
              :is-loading="isLoading || isThirtyDaySummaryLoading"
              accent-class="text-emerald-600 dark:text-emerald-400"
            />
            <NativeDeviceMetricCard
              :title="t('native-active-devices-ios')"
              :value="thirtyDayActiveDevices.ios"
              :subtitle="t('native-active-devices-last-30-days')"
              :is-loading="isLoading || isThirtyDaySummaryLoading"
              accent-class="text-[#119eff]"
            />
            <NativeDeviceMetricCard
              :title="t('native-active-devices-total')"
              :value="thirtyDayActiveDevices.total"
              :subtitle="t('native-active-devices-last-30-days')"
              :is-loading="isLoading || isThirtyDaySummaryLoading"
            />
          </div>
        </div>

        <div>
          <div class="mb-3">
            <h3 class="text-sm font-semibold uppercase tracking-[0.18em] text-slate-500 dark:text-slate-400">
              {{ t('native-active-devices-selected-period') }}
            </h3>
            <p class="mt-1 text-sm text-slate-600 dark:text-slate-300">
              {{ t('native-platform-active-trend-help') }} ({{ selectedPeriodLabel }})
            </p>
          </div>
          <div class="grid grid-cols-1 gap-4 sm:grid-cols-3">
            <NativeDeviceMetricCard
              :title="t('native-active-devices-android')"
              :value="selectedPeriodActiveDevices?.android"
              :subtitle="selectedPeriodLabel"
              :evolution="androidActiveEvolution"
              :is-loading="isLoading"
              accent-class="text-emerald-600 dark:text-emerald-400"
            />
            <NativeDeviceMetricCard
              :title="t('native-active-devices-ios')"
              :value="selectedPeriodActiveDevices?.ios"
              :subtitle="selectedPeriodLabel"
              :evolution="iosActiveEvolution"
              :is-loading="isLoading"
              accent-class="text-[#119eff]"
            />
            <NativeDeviceMetricCard
              :title="t('native-active-devices-total')"
              :value="selectedPeriodActiveDevices?.total"
              :subtitle="selectedPeriodLabel"
              :evolution="totalActiveEvolution"
              :is-loading="isLoading"
            />
          </div>
        </div>

        <NativePlatformTrendChart
          :daily-platform-active="selectedPeriodDailyPlatformActive"
          :is-loading="isLoading"
          :has-data="!!selectedPeriodDailyPlatformActive"
          :is-demo-data="isDemoMode"
        />
      </div>
    </DeviceDataCollectionGate>

    <DeviceDataCollectionGate
      :app-id="activeAppId"
      :collection="props.deviceDataCollection"
      :requires="versionChartRequirements"
    >
      <div
        data-testid="version-chart-range"
        :data-from="currentRange ? formatUtcDateParam(currentRange.startDate) : undefined"
        :data-to="currentRange ? formatUtcDateParam(currentRange.endDate) : undefined"
      >
        <ChartCard
          :title="t(titleKey)"
          :is-loading="isLoading"
          :has-data="hasData"
          :is-demo-data="isDemoMode"
        >
          <template #header>
            <div v-if="props.variant === 'chart'" class="flex items-start justify-between w-full gap-3">
              <div class="min-w-0">
                <h2 class="text-base font-semibold leading-tight text-slate-900 dark:text-white">
                  {{ t(titleKey) }}
                </h2>
                <p v-if="!isNativeUsage" class="mt-0.5 text-xs leading-snug text-slate-500 dark:text-slate-400" data-testid="bundle-offers-help">
                  {{ t('bundle-offers-help') }}
                  <RouterLink v-if="activeAppId" :to="`/app/${activeAppId}/devices`" class="font-medium text-blue-600 hover:underline dark:text-blue-400">
                    {{ t('bundle-offers-devices-link') }}
                  </RouterLink>
                </p>
              </div>
            </div>
            <div v-else class="flex w-full items-start justify-end">
              <div class="flex max-w-[11rem] flex-col items-end text-right shrink-0">
                <div
                  class="inline-flex items-center justify-center px-2 py-1 text-xs font-bold text-white rounded-full shadow-lg whitespace-nowrap bg-cyan-500"
                >
                  {{ latestVersionPercentageDisplay }}
                </div>
                <div
                  v-if="latestVersion"
                  class="font-bold leading-tight break-words dark:text-white text-slate-600"
                  :class="isNativeUsage ? 'text-xl sm:text-2xl' : 'text-3xl'"
                >
                  {{ latestVersion.name }}
                </div>
                <div v-if="latestVersion" class="text-xs text-slate-500 dark:text-slate-400">
                  {{ latestVersionCountDisplay }} {{ countUnitLabel }}
                </div>
              </div>
            </div>
          </template>

          <div v-if="props.variant === 'chart'" class="flex flex-col w-full h-full gap-2">
            <div class="relative flex-1 min-h-0">
              <Line class="w-full h-full" :data="compactChart.data" :options="compactChartOptions" />
            </div>
            <!-- Legend under the chart so the chart keeps its height. -->
            <ul class="flex flex-wrap justify-center text-xs gap-x-3 gap-y-1" data-testid="version-chart-legend">
              <li v-for="item in compactChart.legend" :key="item.name" class="flex items-center gap-1.5" :title="`${item.devices} ${countUnitLabel}`">
                <span class="inline-block w-2 h-2 rounded-full" :style="{ backgroundColor: item.color }" />
                <span class="font-medium text-slate-700 dark:text-slate-200">{{ item.name }}</span>
                <span class="tabular-nums text-slate-500 dark:text-slate-400">{{ item.share }}</span>
              </li>
            </ul>
          </div>
          <Line v-else class="h-full w-full" :data="processedChartData!" :options="chartOptions" :plugins="chartPlugins" />
        </ChartCard>
      </div>
    </DeviceDataCollectionGate>
  </section>
</template>
