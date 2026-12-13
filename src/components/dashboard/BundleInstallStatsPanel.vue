<script setup lang="ts">
import type { ChartData, ChartOptions } from 'chart.js'
import type { PeriodDayOption } from '~/utils/periodDays'
import { useDark } from '@vueuse/core'
import { computed, ref, useId, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { useRouter } from 'vue-router'
import { Bar } from '~/components/dashboard/lazyCharts'
import PeriodDaySelector from '~/components/dashboard/PeriodDaySelector.vue'
import Spinner from '~/components/Spinner.vue'
import { buildDemoBundleInstallStats, useBundleInstallStats } from '~/composables/useBundleInstallStats'
import { usePeriodDaysQuery } from '~/composables/usePeriodDaysQuery'
import { formatLegacyPluginVersions } from '~/composables/useReleaseLive'
import IconAlertCircle from '~/icons/alert-circle.svg?component'
import IconCheckCircle from '~/icons/check-circle.svg?component'
import IconInfo from '~/icons/info.svg?component'
import { changelogLocation } from '~/services/changelog'
import { createChartScales, createLegendConfig } from '~/services/chartConfig'
import { useConsole } from '~/services/console'
import { formatLocalDateShort } from '~/services/date'
import { formatNumberValue } from '~/services/formatLocale'

const props = withDefaults(defineProps<{
  appId: string
  channelId?: number
  versionName?: string
  forceDemo?: boolean
  days?: number
  hidePeriodSelector?: boolean
  compact?: boolean
  // One card with a chart / per-bundle table switch, for dense pages such as
  // Observe > Live release.
  dense?: boolean
}>(), {
  channelId: undefined,
  versionName: '',
  forceDemo: false,
  hidePeriodSelector: false,
  compact: false,
  dense: false,
})

type DenseView = 'chart' | 'table'
const DENSE_VIEWS: readonly DenseView[] = ['chart', 'table']
const denseView = ref<DenseView>('chart')
const denseViewId = useId()

const maxChartBundles = 10

const { t } = useI18n()
const isDark = useDark()
const router = useRouter()
const capgo = useConsole()
const { days: queryDays } = usePeriodDaysQuery()
const days = computed(() => props.days ?? queryDays.value)
const bundleIdCache = ref<Record<string, number>>({})

const { stats, statsLoading, statsError, fetchStats } = useBundleInstallStats(() => ({
  app_id: props.appId,
  days: days.value,
  channel_id: props.channelId,
  version_name: props.versionName || undefined,
}))

const demoStats = computed(() => buildDemoBundleInstallStats(days.value))
const effectiveStats = computed(() => props.forceDemo ? demoStats.value : stats.value)

const bundles = computed(() => effectiveStats.value?.bundles ?? [])
// Failed update checks from old updater plugins, already left out of the
// failure counts: say so, and how to get exact data.
const legacyNoticeId = `${useId()}-legacy-notice`
const legacyChangelog = computed(() => changelogLocation('updater', {
  since: effectiveStats.value?.legacy_check_failures?.plugin_versions[0],
  to: effectiveStats.value?.legacy_check_failures?.fixed_in,
}))
const legacyCheckFailures = computed(() => {
  const value = effectiveStats.value?.legacy_check_failures
  if (!value || value.excluded <= 0)
    return null
  return t('bundle-install-legacy-plugin-help', {
    count: formatCount(value.excluded),
    versions: formatLegacyPluginVersions(value.plugin_versions),
    version: value.fixed_in,
  })
})
const hasData = computed(() => bundles.value.some(bundle => bundle.install + bundle.fail > 0 || bundle.timing.samples > 0))
const chartBundles = computed(() => bundles.value.filter(bundle => bundle.install + bundle.fail > 0 || bundle.timing.samples > 0).slice(0, maxChartBundles))
// Dense mode charts install duration when timing samples exist in the charted
// bundles, and falls back to installs vs failures per bundle otherwise so the
// Chart tab always plots available data instead of staying locked on the table.
const hasTimingChartData = computed(() => chartBundles.value.some(bundle => bundle.timing.samples > 0))
const denseChartKind = computed<'timing' | 'installs'>(() => hasTimingChartData.value ? 'timing' : 'installs')
const denseTitle = computed(() => {
  if (denseView.value === 'table')
    return t('bundle-install-stats-title')
  return denseChartKind.value === 'timing'
    ? t('bundle-install-chart-timing-title')
    : t('bundle-install-chart-installs-title')
})

function selectDenseView(view: DenseView, focus = false) {
  denseView.value = view
  if (focus)
    document.getElementById(`${denseViewId}-tab-${view}`)?.focus()
}

function onDenseViewKeydown(event: KeyboardEvent) {
  const index = DENSE_VIEWS.indexOf(denseView.value)
  let next: number | null = null
  if (event.key === 'ArrowRight')
    next = (index + 1) % DENSE_VIEWS.length
  else if (event.key === 'ArrowLeft')
    next = (index - 1 + DENSE_VIEWS.length) % DENSE_VIEWS.length
  else if (event.key === 'Home')
    next = 0
  else if (event.key === 'End')
    next = DENSE_VIEWS.length - 1
  if (next === null)
    return
  event.preventDefault()
  selectDenseView(DENSE_VIEWS[next], true)
}

const installChartData = computed<ChartData<'bar'>>(() => ({
  labels: chartBundles.value.map(bundle => bundle.version_name),
  datasets: [
    {
      label: t('bundle-install-chart-installed'),
      data: chartBundles.value.map(bundle => bundle.install),
      backgroundColor: 'rgba(16, 185, 129, 0.75)',
      borderColor: 'rgb(16, 185, 129)',
      borderWidth: 1,
      stack: 'installs',
    },
    {
      label: t('bundle-install-chart-failed'),
      data: chartBundles.value.map(bundle => bundle.fail),
      backgroundColor: 'rgba(244, 63, 94, 0.75)',
      borderColor: 'rgb(244, 63, 94)',
      borderWidth: 1,
      stack: 'installs',
    },
  ],
}))

const timingChartData = computed<ChartData<'bar'>>(() => ({
  labels: chartBundles.value.map(bundle => bundle.version_name),
  datasets: [
    {
      label: t('bundle-install-p50'),
      data: chartBundles.value.map(bundle => bundle.timing.p50_ms),
      backgroundColor: 'rgba(14, 165, 233, 0.75)',
      borderColor: 'rgb(14, 165, 233)',
      borderWidth: 1,
    },
    {
      label: t('bundle-install-p90'),
      data: chartBundles.value.map(bundle => bundle.timing.p90_ms),
      backgroundColor: 'rgba(245, 158, 11, 0.75)',
      borderColor: 'rgb(245, 158, 11)',
      borderWidth: 1,
    },
    {
      label: t('bundle-install-p95'),
      data: chartBundles.value.map(bundle => bundle.timing.p95_ms),
      backgroundColor: 'rgba(139, 92, 246, 0.75)',
      borderColor: 'rgb(139, 92, 246)',
      borderWidth: 1,
    },
  ],
}))

function baseBarOptions(stacked: boolean, tickFormatter: (value: number) => string, yPrecision?: number): ChartOptions<'bar'> {
  return {
    responsive: true,
    maintainAspectRatio: false,
    interaction: { mode: 'index', intersect: false },
    plugins: {
      legend: createLegendConfig(isDark.value, true, { position: 'bottom' }) as NonNullable<ChartOptions<'bar'>['plugins']>['legend'],
    },
    scales: createChartScales(isDark.value, {
      xStacked: stacked,
      yStacked: stacked,
      yPrecision,
      yTickCallback: (value) => {
        const numeric = typeof value === 'number' ? value : Number(value)
        return Number.isFinite(numeric) ? tickFormatter(numeric) : String(value)
      },
    }) as ChartOptions<'bar'>['scales'],
  }
}

const installChartOptions = computed<ChartOptions<'bar'>>(() => {
  const options = baseBarOptions(true, value => formatNumberValue(value), 0)
  options.plugins!.tooltip = {
    enabled: true,
    callbacks: {
      label: context => `${context.dataset.label}: ${formatCount(Number(context.parsed.y) || 0)}`,
      footer: (items) => {
        const bundle = chartBundles.value[items[0]?.dataIndex ?? -1]
        return bundle ? `${t('bundle-install-success-rate')}: ${formatPercent(bundle.success_rate)}` : ''
      },
    },
  }
  return options
})

const timingChartOptions = computed<ChartOptions<'bar'>>(() => {
  const options = baseBarOptions(false, value => formatDuration(value))
  options.plugins!.tooltip = {
    enabled: true,
    callbacks: {
      label: context => `${context.dataset.label}: ${formatDuration(context.parsed.y)}`,
    },
  }
  return options
})

const periodLabel = computed(() => {
  if (days.value === 1)
    return t('last-one-day')
  return t('last-n-days', { days: days.value })
})

const periodRangeLabel = computed(() => {
  const period = effectiveStats.value?.period
  if (!period)
    return '-'
  return `${formatLocalDateShort(period.start) || '-'} - ${formatLocalDateShort(period.end) || '-'}`
})

function formatPercent(value: number | null | undefined) {
  if (value === null || value === undefined || !Number.isFinite(value))
    return '-'
  return `${formatNumberValue(value, { minimumFractionDigits: 1, maximumFractionDigits: 1 })}%`
}

function formatCount(value: number | null | undefined) {
  return formatNumberValue(value ?? 0)
}

function formatDuration(value: number | null | undefined) {
  if (value === null || value === undefined || !Number.isFinite(value))
    return '-'
  if (value >= 1000)
    return `${formatNumberValue(value / 1000, { minimumFractionDigits: 1, maximumFractionDigits: 1 })} s`
  return `${formatNumberValue(value)} ms`
}

function successRateClass(rate: number | null) {
  if (rate === null)
    return 'text-slate-500 dark:text-slate-400'
  if (rate >= 95)
    return 'text-emerald-600 dark:text-emerald-400'
  if (rate >= 85)
    return 'text-amber-600 dark:text-amber-400'
  return 'text-rose-600 dark:text-rose-400'
}

async function navigateToBundle(versionName: string) {
  if (!props.appId)
    return
  if (bundleIdCache.value[versionName]) {
    router.push(`/app/${props.appId}/bundle/${bundleIdCache.value[versionName]}`)
    return
  }
  const { data } = await capgo
    .from('app_versions')
    .select('id')
    .eq('app_id', props.appId)
    .eq('name', versionName)
    .limit(1)
    .single()
  if (data?.id) {
    bundleIdCache.value[versionName] = data.id
    router.push(`/app/${props.appId}/bundle/${data.id}`)
  }
}

function selectPeriod(option: PeriodDayOption) {
  if (props.days !== undefined)
    return
  queryDays.value = option
}

watch(
  () => [props.appId, props.channelId, props.versionName, props.forceDemo, days.value] as const,
  async () => {
    if (props.forceDemo)
      return
    await fetchStats()
  },
  { immediate: true },
)
</script>

<template>
  <section class="flex flex-col gap-4" data-testid="bundle-install-stats">
    <div v-if="!dense" class="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
      <div class="min-w-0">
        <div class="flex flex-wrap items-center gap-2">
          <h2 class="text-base font-semibold text-slate-950 dark:text-white sm:text-lg">
            {{ t('bundle-install-stats-title') }}
          </h2>
          <span
            v-if="forceDemo"
            class="px-2 py-0.5 text-[10px] font-semibold uppercase rounded border border-slate-300 bg-slate-100 text-slate-600 dark:border-slate-600 dark:bg-slate-800 dark:text-slate-300"
          >
            {{ t('demo') }}
          </span>
        </div>
        <p class="mt-1 text-sm text-slate-500 dark:text-slate-400">
          {{ t('bundle-install-stats-help') }}
        </p>
        <p class="mt-1 text-xs text-slate-500 dark:text-slate-400">
          {{ periodLabel }} · {{ periodRangeLabel }}
        </p>
      </div>
      <PeriodDaySelector
        v-if="!hidePeriodSelector && props.days === undefined"
        :model-value="queryDays"
        :labels="{ 30: 'max-period' }"
        @update:model-value="selectPeriod"
      />
    </div>

    <div
      v-if="effectiveStats?.totals && hasData && !compact && !dense"
      class="grid grid-cols-1 gap-3 sm:grid-cols-2"
    >
      <div class="p-4 bg-white border rounded-xl shadow-sm dark:bg-slate-800/60 border-slate-200 dark:border-white/10">
        <div class="flex items-center gap-2 text-sm text-slate-600 dark:text-slate-400">
          <IconCheckCircle class="w-4 h-4" />
          {{ t('bundle-install-success-rate') }}
        </div>
        <div class="mt-2 text-2xl font-semibold" :class="successRateClass(effectiveStats.totals.success_rate)">
          {{ formatPercent(effectiveStats.totals.success_rate) }}
        </div>
        <p class="mt-1 text-xs text-slate-500 dark:text-slate-400">
          {{ t('bundle-install-success-rate-help') }}
        </p>
      </div>
      <div class="p-4 bg-white border rounded-xl shadow-sm dark:bg-slate-800/60 border-slate-200 dark:border-white/10">
        <div class="text-sm text-slate-600 dark:text-slate-400">
          {{ t('installed') }} / {{ t('failed') }}
        </div>
        <div class="mt-2 text-2xl font-semibold text-slate-900 dark:text-white">
          {{ formatCount(effectiveStats.totals.install) }} / {{ formatCount(effectiveStats.totals.fail) }}
        </div>
      </div>
    </div>

    <p
      v-if="legacyCheckFailures && !dense"
      class="flex gap-2 px-4 py-3 text-xs border rounded-xl border-blue-200 bg-blue-50 text-slate-600 dark:border-blue-800 dark:bg-blue-900/20 dark:text-slate-300"
      data-testid="bundle-install-legacy-plugin"
    >
      <IconInfo class="w-4 h-4 shrink-0 text-blue-600 dark:text-blue-400" aria-hidden="true" />
      <span>
        {{ legacyCheckFailures }}
        <router-link :to="legacyChangelog" class="ml-1 text-azure-600 hover:underline dark:text-azure-300">{{ t('changelog-whats-new') }}</router-link>
      </span>
    </p>

    <div v-if="statsLoading && !forceDemo && !stats && !statsError" class="flex items-center justify-center bg-white border rounded-xl shadow-sm dark:bg-slate-800/60 border-slate-200 dark:border-white/10" :class="dense ? 'h-[256px]' : 'h-48'">
      <Spinner size="w-10 h-10" />
    </div>

    <div
      v-else-if="statsError && !forceDemo"
      :class="dense ? 'h-[256px]' : 'h-48'"
      class="flex flex-col items-center justify-center gap-3 bg-white border rounded-xl shadow-sm dark:bg-slate-800/60 border-slate-200 dark:border-white/10 text-slate-500 dark:text-slate-400"
    >
      <IconAlertCircle class="w-10 h-10" />
      <p class="text-sm">
        {{ t('bundle-install-stats-fetch-error') }}
      </p>
      <button type="button" class="d-btn d-btn-sm d-btn-primary" @click="fetchStats">
        {{ t('update-delivery-retry') }}
      </button>
    </div>

    <div
      v-else-if="!hasData"
      :class="dense ? 'h-[256px]' : 'h-48'"
      class="flex flex-col items-center justify-center gap-2 bg-white border rounded-xl shadow-sm dark:bg-slate-800/60 border-slate-200 dark:border-white/10 text-slate-500 dark:text-slate-400"
    >
      <IconAlertCircle class="w-10 h-10" />
      <p>{{ t('bundle-install-stats-no-data') }}</p>
      <p class="text-sm text-center max-w-lg">
        {{ t('bundle-install-stats-no-data-help') }}
      </p>
      <!-- The dense header icon is not shown without data: explain here instead. -->
      <p v-if="legacyCheckFailures && dense" class="max-w-lg px-4 text-xs text-center" data-testid="bundle-install-legacy-plugin">
        {{ legacyCheckFailures }}
        <router-link :to="legacyChangelog" class="ml-1 text-azure-600 hover:underline dark:text-azure-300">
          {{ t('changelog-whats-new') }}
        </router-link>
      </p>
    </div>

    <template v-else>
      <div
        v-if="dense"
        class="flex flex-col h-[256px] p-4 bg-white border rounded-xl shadow-sm dark:bg-slate-800/60 border-slate-200 dark:border-white/10"
        data-testid="bundle-install-charts"
      >
        <div class="flex items-center justify-between gap-3 mb-3" :title="t('bundle-install-stats-help')">
          <h3 class="text-base font-semibold truncate text-slate-950 dark:text-white" :title="denseTitle">
            {{ denseTitle }}
          </h3>
          <span v-if="legacyCheckFailures" class="relative flex group shrink-0" data-testid="bundle-install-legacy-plugin">
            <!-- A focusable trigger so keyboard users can read the notice, not only mouse users. -->
            <button
              type="button"
              class="flex rounded text-blue-600 dark:text-blue-400 focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-500"
              :aria-label="t('release-live-legacy-plugin-title')"
              :aria-describedby="legacyNoticeId"
            >
              <IconInfo class="w-4 h-4" aria-hidden="true" />
            </button>
            <span
              :id="legacyNoticeId"
              role="tooltip"
              class="absolute right-0 z-20 hidden p-3 mt-2 text-xs font-normal bg-white border rounded-lg shadow-lg top-full w-72 border-blue-200 text-slate-600 group-hover:block group-focus-within:block dark:border-blue-800 dark:bg-slate-800 dark:text-slate-300"
            >
              {{ legacyCheckFailures }}
            </span>
          </span>
          <router-link v-if="legacyCheckFailures" :to="legacyChangelog" class="shrink-0 text-xs text-azure-600 hover:underline dark:text-azure-300">
            {{ t('changelog-whats-new') }}
          </router-link>
          <span
            v-if="forceDemo"
            class="px-2 py-0.5 text-[10px] font-semibold uppercase rounded border border-slate-300 bg-slate-100 text-slate-600 dark:border-slate-600 dark:bg-slate-800 dark:text-slate-300"
          >{{ t('demo') }}</span>
          <div role="tablist" class="inline-flex p-0.5 ml-auto rounded-md shrink-0 bg-slate-100 dark:bg-slate-700/60" data-testid="bundle-install-dense-view" @keydown="onDenseViewKeydown">
            <button
              v-for="view in DENSE_VIEWS"
              :id="`${denseViewId}-tab-${view}`"
              :key="view"
              type="button"
              role="tab"
              :aria-selected="denseView === view"
              :aria-controls="`${denseViewId}-panel-${view}`"
              :tabindex="denseView === view ? 0 : -1"
              class="px-2 py-0.5 text-xs font-medium rounded"
              :class="denseView === view ? 'bg-white text-slate-900 shadow-sm dark:bg-slate-600 dark:text-white' : 'text-slate-500 hover:text-slate-900 dark:text-slate-400 dark:hover:text-white'"
              @click="selectDenseView(view)"
            >
              {{ view === 'chart' ? t('bundle-install-view-chart') : t('bundle-install-view-table') }}
            </button>
          </div>
        </div>
        <div
          v-if="denseView === 'chart'"
          :id="`${denseViewId}-panel-chart`"
          role="tabpanel"
          :aria-labelledby="`${denseViewId}-tab-chart`"
          class="relative flex-1 min-h-0"
          data-testid="bundle-install-dense-chart"
          :data-chart-kind="denseChartKind"
        >
          <Bar
            :key="denseChartKind"
            :data="denseChartKind === 'timing' ? timingChartData : installChartData"
            :options="denseChartKind === 'timing' ? timingChartOptions : installChartOptions"
          />
        </div>
        <!-- Per-bundle success rate and install time, e.g. rollout target vs fallback. -->
        <div
          v-else
          :id="`${denseViewId}-panel-table`"
          role="tabpanel"
          :aria-labelledby="`${denseViewId}-tab-table`"
          class="flex-1 min-h-0 overflow-auto"
          data-testid="bundle-install-dense-table"
        >
          <table class="min-w-full text-xs">
            <thead class="sticky top-0 font-semibold tracking-wider uppercase text-[10px] text-slate-500 bg-white dark:bg-slate-800 dark:text-slate-400">
              <tr class="text-left">
                <th scope="col" class="py-1.5 pr-3 font-semibold">
                  {{ t('bundle') }}
                </th>
                <th scope="col" class="py-1.5 pr-3 font-semibold">
                  {{ t('bundle-install-success-rate') }}
                </th>
                <th scope="col" class="py-1.5 pr-3 font-semibold">
                  {{ t('installed') }} / {{ t('failed') }}
                </th>
                <th scope="col" class="py-1.5 pr-3 font-semibold">
                  {{ t('bundle-install-p50') }}
                </th>
                <th scope="col" class="py-1.5 font-semibold">
                  {{ t('bundle-install-p90') }}
                </th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="bundle in bundles" :key="bundle.version_name" class="border-t border-slate-100 dark:border-slate-700/70">
                <td class="py-1.5 pr-3">
                  <button type="button" class="font-medium text-left text-azure-600 hover:underline dark:text-azure-400" @click="navigateToBundle(bundle.version_name)">
                    {{ bundle.version_name }}
                  </button>
                </td>
                <td class="py-1.5 pr-3 font-semibold" :class="successRateClass(bundle.success_rate)">
                  {{ formatPercent(bundle.success_rate) }}
                </td>
                <td class="py-1.5 pr-3 text-slate-700 dark:text-slate-200">
                  {{ formatCount(bundle.install) }} / {{ formatCount(bundle.fail) }}
                </td>
                <td class="py-1.5 pr-3 text-slate-700 dark:text-slate-200">
                  {{ formatDuration(bundle.timing.p50_ms) }}
                </td>
                <td class="py-1.5 text-slate-700 dark:text-slate-200">
                  {{ formatDuration(bundle.timing.p90_ms) }}
                </td>
              </tr>
            </tbody>
          </table>
        </div>
      </div>
      <div
        v-else-if="!compact"
        class="grid grid-cols-1 gap-4 lg:grid-cols-2"
        data-testid="bundle-install-charts"
      >
        <div class="p-4 bg-white border rounded-xl shadow-sm dark:bg-slate-800/60 border-slate-200 dark:border-white/10">
          <h3 class="text-sm font-semibold text-slate-700 dark:text-slate-200">
            {{ t('bundle-install-chart-installs-title') }}
          </h3>
          <div class="h-72 mt-3">
            <Bar :data="installChartData" :options="installChartOptions" />
          </div>
        </div>
        <div class="p-4 bg-white border rounded-xl shadow-sm dark:bg-slate-800/60 border-slate-200 dark:border-white/10">
          <h3 class="text-sm font-semibold text-slate-700 dark:text-slate-200">
            {{ t('bundle-install-chart-timing-title') }}
          </h3>
          <div class="h-72 mt-3">
            <Bar :data="timingChartData" :options="timingChartOptions" />
          </div>
        </div>
      </div>

      <div
        v-if="!dense"
        class="overflow-x-auto bg-white border rounded-xl shadow-sm dark:bg-slate-800/60 border-slate-200 dark:border-white/10"
      >
        <table class="min-w-full text-sm">
          <thead class="text-[11px] font-semibold tracking-wider uppercase border-y border-slate-200 text-slate-500 bg-slate-50 dark:border-white/10 dark:text-slate-400 dark:bg-white/[0.03]">
            <tr class="text-left">
              <th scope="col" class="px-4 py-3 font-semibold">
                {{ t('bundle') }}
              </th>
              <th scope="col" class="px-4 py-3 font-semibold">
                {{ t('bundle-install-success-rate') }}
              </th>
              <th scope="col" class="px-4 py-3 font-semibold">
                {{ t('installed') }} / {{ t('failed') }}
              </th>
              <th scope="col" class="px-4 py-3 font-semibold">
                {{ t('bundle-install-p50') }}
              </th>
              <th scope="col" class="px-4 py-3 font-semibold">
                {{ t('bundle-install-p70') }}
              </th>
              <th scope="col" class="px-4 py-3 font-semibold">
                {{ t('bundle-install-p90') }}
              </th>
              <th scope="col" class="px-4 py-3 font-semibold">
                {{ t('bundle-install-p95') }}
              </th>
            </tr>
          </thead>
          <tbody>
            <tr
              v-for="bundle in bundles"
              :key="bundle.version_name"
              class="border-b border-slate-100 dark:border-slate-700/70 last:border-b-0"
            >
              <td class="px-4 py-3">
                <button
                  type="button"
                  class="font-medium text-left text-azure-600 hover:underline dark:text-azure-400"
                  @click="navigateToBundle(bundle.version_name)"
                >
                  {{ bundle.version_name }}
                </button>
              </td>
              <td class="px-4 py-3 font-semibold" :class="successRateClass(bundle.success_rate)">
                {{ formatPercent(bundle.success_rate) }}
              </td>
              <td class="px-4 py-3 text-slate-700 dark:text-slate-200">
                {{ formatCount(bundle.install) }} / {{ formatCount(bundle.fail) }}
              </td>
              <td class="px-4 py-3 text-slate-700 dark:text-slate-200">
                {{ formatDuration(bundle.timing.p50_ms) }}
              </td>
              <td class="px-4 py-3 text-slate-700 dark:text-slate-200">
                {{ formatDuration(bundle.timing.p70_ms) }}
              </td>
              <td class="px-4 py-3 text-slate-700 dark:text-slate-200">
                {{ formatDuration(bundle.timing.p90_ms) }}
              </td>
              <td class="px-4 py-3 text-slate-700 dark:text-slate-200">
                {{ formatDuration(bundle.timing.p95_ms) }}
              </td>
            </tr>
          </tbody>
        </table>
      </div>
    </template>
  </section>
</template>
