<script setup lang="ts">
import type { ChartData, ChartOptions } from 'chart.js'
import type { UpdateDeliveryScope, UpdateDeliveryStatsResponse } from '~/composables/useUpdateDeliveryStats'
import type { PluginVersionRow } from '~/services/pluginVersionRecommendation'
import { computed, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import ChangelogUpdateBadge from '~/components/changelog/ChangelogUpdateBadge.vue'
import { Line } from '~/components/dashboard/lazyCharts'
import PeriodDaySelector from '~/components/dashboard/PeriodDaySelector.vue'
import PageHeader from '~/components/PageHeader.vue'
import Spinner from '~/components/Spinner.vue'
import { useNativeObserveStats } from '~/composables/useNativeObserveStats'
import { buildDemoUpdateDeliveryStats, useUpdateDeliveryStats } from '~/composables/useUpdateDeliveryStats'
import IconTimer from '~/icons/delivery.svg?component'
import { formatLocalDateShort } from '~/services/date'
import { formatNumberValue } from '~/services/formatLocale'
import { deliveryTimingMinVersion, pluginMajorFromVersion, supportsDeliveryTiming } from '~/services/pluginVersionRecommendation'

type PeriodDayOption = 1 | 3 | 7 | 30

const props = withDefaults(defineProps<{
  scope: UpdateDeliveryScope
  appId?: string
  orgId?: string
  forceDemo?: boolean
  days?: number
  hidePeriodSelector?: boolean
  // Chart-only card for dense pages such as Observe > Releases.
  dense?: boolean
  // False when the app does not store plugin_version/is_prod, so the outdated-plugin hint has no data to use.
  pluginVersionsCollected?: boolean
}>(), {
  appId: '',
  pluginVersionsCollected: true,
  orgId: '',
  forceDemo: false,
  hidePeriodSelector: false,
  dense: false,
})

const { t } = useI18n()
const localDays = ref<PeriodDayOption>(7)
const days = computed(() => props.days ?? localDays.value)

const { stats, statsLoading, statsError, fetchStats } = useUpdateDeliveryStats(() => ({
  scope: props.scope,
  app_id: props.appId || undefined,
  org_id: props.orgId || undefined,
  days: days.value,
}))

const demoStats = computed(() => buildDemoUpdateDeliveryStats(days.value))
const effectiveStats = computed<UpdateDeliveryStatsResponse | null>(() => {
  if (props.forceDemo)
    return demoStats.value
  return stats.value
})

const hasData = computed(() => (effectiveStats.value?.overview.samples ?? 0) > 0)

// App scope only: the plugin versions in the DB tell whether devices can report delivery timing at all.
const pluginCheckAppId = computed(() => props.scope === 'app' && !props.forceDemo && props.pluginVersionsCollected ? props.appId : '')
const { stats: pluginStats, fetchStats: fetchPluginStats } = useNativeObserveStats<{ pluginVersions: PluginVersionRow[] }>(
  pluginCheckAppId,
  () => ({ view: 'plugins' }),
  'delivery latency plugin versions',
)
// Versions are stored with the app that produced them so a stale or failed lookup never advises another app.
const checkedPluginVersions = ref<{ appId: string, versions: PluginVersionRow[] } | null>(null)
const outdatedPlugin = computed(() => {
  const checked = checkedPluginVersions.value
  if (hasData.value || !checked || checked.appId !== pluginCheckAppId.value)
    return null
  const versions = checked.versions
  if (versions.length === 0 || versions.some(row => supportsDeliveryTiming(row.plugin_version)))
    return null
  // Each major has its own minimum, so list one target per major present (rows are sorted by devices).
  const required = [...new Set(versions.map(row => deliveryTimingMinVersion(pluginMajorFromVersion(row.plugin_version))))]
  return { current: versions[0].plugin_version, required: required.join(', '), single: versions.length === 1 }
})
const emptyHelp = computed(() => {
  if (!outdatedPlugin.value)
    return t('update-delivery-no-data-help')
  const { current, required, single } = outdatedPlugin.value
  return single
    ? t('update-delivery-no-data-outdated-plugin', { current, required })
    : t('update-delivery-no-data-outdated-plugins', { required })
})
const chartLabels = computed(() => (effectiveStats.value?.labels ?? []).map(label => formatLocalDateShort(label) || label))

const chartData = computed<ChartData<'line'>>(() => ({
  labels: chartLabels.value,
  datasets: [
    {
      label: t('update-delivery-p50'),
      data: effectiveStats.value?.daily.p50_ms ?? [],
      borderColor: 'rgb(14, 165, 233)',
      backgroundColor: 'rgba(14, 165, 233, 0.16)',
      borderWidth: 2,
      tension: 0.35,
      pointRadius: 2,
      pointHoverRadius: 4,
      spanGaps: false,
    },
    {
      label: t('update-delivery-p75'),
      data: effectiveStats.value?.daily.p75_ms ?? [],
      borderColor: 'rgb(59, 130, 246)',
      backgroundColor: 'rgba(59, 130, 246, 0.14)',
      borderWidth: 2,
      tension: 0.35,
      pointRadius: 2,
      pointHoverRadius: 4,
      spanGaps: false,
    },
    {
      label: t('update-delivery-p95'),
      data: effectiveStats.value?.daily.p95_ms ?? [],
      borderColor: 'rgb(245, 158, 11)',
      backgroundColor: 'rgba(245, 158, 11, 0.14)',
      borderWidth: 2,
      tension: 0.35,
      pointRadius: 2,
      pointHoverRadius: 4,
      spanGaps: false,
    },
    {
      label: t('update-delivery-p99'),
      data: effectiveStats.value?.daily.p99_ms ?? [],
      borderColor: 'rgb(244, 63, 94)',
      backgroundColor: 'rgba(244, 63, 94, 0.14)',
      borderWidth: 2,
      tension: 0.35,
      pointRadius: 2,
      pointHoverRadius: 4,
      spanGaps: false,
    },
  ],
}))

const chartOptions = computed<ChartOptions<'line'>>(() => ({
  responsive: true,
  maintainAspectRatio: false,
  interaction: { mode: 'index', intersect: false },
  plugins: {
    legend: {
      position: 'bottom',
      labels: {
        boxWidth: 12,
        usePointStyle: true,
      },
    },
    tooltip: {
      callbacks: {
        label(context) {
          const value = typeof context.parsed.y === 'number' ? context.parsed.y : null
          return `${context.dataset.label}: ${formatDuration(value)}`
        },
      },
    },
  },
  scales: {
    x: {
      grid: { display: false },
      offset: chartLabels.value.length <= 2,
      ticks: { maxRotation: 0, autoSkipPadding: 12 },
    },
    y: {
      beginAtZero: true,
      ticks: {
        callback(value) {
          return formatDuration(typeof value === 'number' ? value : Number(value))
        },
      },
    },
  },
}))

const percentileCards = computed(() => [
  { key: 'p50', label: t('update-delivery-p50'), value: effectiveStats.value?.overview.p50_ms, color: 'text-sky-600 dark:text-sky-400' },
  { key: 'p75', label: t('update-delivery-p75'), value: effectiveStats.value?.overview.p75_ms, color: 'text-blue-600 dark:text-blue-400' },
  { key: 'p95', label: t('update-delivery-p95'), value: effectiveStats.value?.overview.p95_ms, color: 'text-amber-600 dark:text-amber-400' },
  { key: 'p99', label: t('update-delivery-p99'), value: effectiveStats.value?.overview.p99_ms, color: 'text-rose-600 dark:text-rose-400' },
])

function formatDuration(value: number | null | undefined) {
  if (value === null || value === undefined || Number.isNaN(value))
    return '-'
  if (value >= 1000)
    return `${formatNumberValue(value / 1000, { minimumFractionDigits: 1, maximumFractionDigits: 1 })} s`
  return `${formatNumberValue(value)} ms`
}

function formatCount(value: number | null | undefined) {
  return formatNumberValue(value ?? 0)
}

function selectPeriod(option: PeriodDayOption) {
  if (props.days !== undefined || localDays.value === option)
    return
  localDays.value = option
}

watch(
  () => [pluginCheckAppId.value, stats.value, hasData.value] as const,
  async ([appId, currentStats, withData]) => {
    if (!appId || !currentStats || withData || checkedPluginVersions.value?.appId === appId)
      return
    // Only a successful response for the still-current app counts as checked; failures retry on the next stats refresh.
    pluginStats.value = null
    await fetchPluginStats()
    const fetched = pluginStats.value as { pluginVersions?: PluginVersionRow[] } | null
    if (fetched && pluginCheckAppId.value === appId)
      checkedPluginVersions.value = { appId, versions: fetched.pluginVersions ?? [] }
  },
)

watch(
  () => [props.scope, props.appId, props.orgId, props.forceDemo, days.value] as const,
  async () => {
    if (props.forceDemo)
      return
    await fetchStats()
  },
  { immediate: true },
)
</script>

<template>
  <section class="flex flex-col gap-4" data-testid="update-delivery-latency">
    <PageHeader v-if="!dense" :title="t('update-delivery-latency')" :help="t('update-delivery-latency-help')" docs-url="https://capgo.app/docs/webapp/observe/">
      <template #badges>
        <span class="px-2 py-0.5 text-[10px] font-semibold uppercase rounded border border-azure-500/40 bg-azure-500/10 text-azure-700 dark:text-azure-200">{{ t('beta') }}</span>
        <span
          v-if="forceDemo"
          class="px-2 py-0.5 text-[10px] font-semibold uppercase rounded border border-slate-300 bg-slate-100 text-slate-600 dark:border-slate-600 dark:bg-slate-800 dark:text-slate-300"
        >
          {{ t('demo') }}
        </span>
      </template>
      <template #actions>
        <PeriodDaySelector
          v-if="!hidePeriodSelector && props.days === undefined"
          :model-value="localDays"
          @update:model-value="selectPeriod"
        />
      </template>
    </PageHeader>

    <div
      v-if="statsLoading && !forceDemo && !stats && !statsError"
      class="flex items-center justify-center bg-white border rounded-xl shadow-sm dark:bg-slate-800/60 border-slate-200 dark:border-white/10"
      :class="dense ? 'h-[256px]' : 'h-64'"
    >
      <Spinner size="w-10 h-10" />
    </div>

    <div
      v-else-if="statsError && !forceDemo"
      class="flex flex-col items-center justify-center gap-3 bg-white border rounded-xl shadow-sm dark:bg-slate-800/60 border-slate-200 dark:border-white/10 text-slate-500 dark:text-slate-400"
      :class="dense ? 'h-[256px]' : 'h-64'"
    >
      <IconTimer class="w-12 h-12" />
      <h3 class="text-lg font-semibold text-slate-800 dark:text-slate-100">
        {{ t('update-delivery-fetch-error') }}
      </h3>
      <p class="text-sm text-center max-w-lg">
        {{ t('update-delivery-fetch-error-help') }}
      </p>
      <button type="button" class="d-btn d-btn-sm d-btn-primary" @click="fetchStats">
        {{ t('update-delivery-retry') }}
      </button>
    </div>

    <template v-else>
      <div v-if="!dense" class="grid grid-cols-2 gap-3 xl:grid-cols-6">
        <div
          v-for="card in percentileCards"
          :key="card.key"
          class="p-4 bg-white border rounded-xl shadow-sm dark:bg-slate-800/60 border-slate-200 dark:border-white/10"
        >
          <div class="text-sm truncate text-slate-600 dark:text-slate-400">
            {{ card.label }}
          </div>
          <div class="mt-2 text-2xl font-semibold" :class="card.color">
            {{ formatDuration(card.value) }}
          </div>
        </div>
        <div class="p-4 bg-white border rounded-xl shadow-sm dark:bg-slate-800/60 border-slate-200 dark:border-white/10">
          <div class="text-sm truncate text-slate-600 dark:text-slate-400">
            {{ t('update-delivery-samples') }}
          </div>
          <div class="mt-2 text-2xl font-semibold text-slate-950 dark:text-white">
            {{ formatCount(effectiveStats?.overview.samples) }}
          </div>
        </div>
        <div class="p-4 bg-white border rounded-xl shadow-sm dark:bg-slate-800/60 border-slate-200 dark:border-white/10">
          <div class="text-sm truncate text-slate-600 dark:text-slate-400">
            {{ t('update-delivery-devices') }}
          </div>
          <div class="mt-2 text-2xl font-semibold text-slate-950 dark:text-white">
            {{ effectiveStats?.overview.devices == null ? '-' : formatCount(effectiveStats.overview.devices) }}
          </div>
        </div>
      </div>

      <div class="p-4 bg-white border rounded-xl shadow-sm dark:bg-slate-800/60 border-slate-200 dark:border-white/10" :class="dense ? 'flex flex-col h-[256px]' : ''">
        <div class="flex items-center justify-between gap-3" :class="dense ? 'mb-3' : 'mb-4'">
          <div v-if="dense" class="flex items-center min-w-0 gap-2" :title="`${t('update-delivery-latency-help')} ${t('update-delivery-trend-help')}`">
            <h3 class="text-base font-semibold truncate text-slate-950 dark:text-white">
              {{ t('update-delivery-latency') }}
            </h3>
            <span class="px-2 py-0.5 text-[10px] font-semibold uppercase rounded border border-azure-500/40 bg-azure-500/10 text-azure-700 dark:text-azure-200">{{ t('beta') }}</span>
            <span
              v-if="forceDemo"
              class="px-2 py-0.5 text-[10px] font-semibold uppercase rounded border border-slate-300 bg-slate-100 text-slate-600 dark:border-slate-600 dark:bg-slate-800 dark:text-slate-300"
            >{{ t('demo') }}</span>
          </div>
          <div v-else>
            <h3 class="text-base font-semibold text-slate-950 dark:text-white">
              {{ t('update-delivery-trend') }}
            </h3>
            <p class="mt-1 text-sm text-slate-500 dark:text-slate-400">
              {{ t('update-delivery-trend-help') }}
            </p>
          </div>
          <IconTimer class="w-5 h-5 text-sky-500" />
        </div>

        <div v-if="statsLoading && !forceDemo" class="flex items-center justify-center h-10 mb-3 text-sm text-slate-500 dark:text-slate-400">
          <Spinner size="w-5 h-5" />
        </div>

        <div v-if="!hasData" class="flex flex-col overflow-y-auto text-slate-500 dark:text-slate-400" :class="dense ? 'flex-1 min-h-0' : 'h-72'">
          <div class="flex flex-col items-center m-auto">
            <IconTimer class="shrink-0" :class="dense ? 'w-8 h-8 mb-2' : 'w-12 h-12 mb-3'" />
            <h3 class="font-semibold text-center text-slate-800 dark:text-slate-100" :class="dense ? 'text-base' : 'text-lg'">
              {{ t('update-delivery-no-data') }}
            </h3>
            <p class="mt-1 text-sm text-center text-slate-500 dark:text-slate-400 max-w-lg">
              {{ emptyHelp }}
            </p>
            <ChangelogUpdateBadge
              v-if="outdatedPlugin"
              class="mt-2"
              product="updater"
              :current="outdatedPlugin.current"
              :latest="outdatedPlugin.single ? outdatedPlugin.required : null"
              show-notes
            />
          </div>
        </div>
        <div v-else class="relative" :class="dense ? 'flex-1 min-h-0' : 'h-80'">
          <Line :data="chartData" :options="chartOptions" />
        </div>
      </div>
    </template>
  </section>
</template>
