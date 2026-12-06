<script setup lang="ts">
import type { ChartData, ChartOptions, Plugin } from 'chart.js'
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { Line } from '~/components/dashboard/lazyCharts'
import { useBuildChartConfig } from '~/composables/useBuildChartConfig'
import { computeSuccessRateSeries, successRateAxisMin } from '~/services/buildCharts'
import { todayLinePlugin, verticalLinePlugin } from '~/services/chartTooltip'

interface PlatformCounts { succeeded: number[], finished: number[] }

const props = defineProps({
  // Succeeded and finished (succeeded + failed) builds per day, per platform.
  ios: { type: Object as () => PlatformCounts, default: () => ({ succeeded: [], finished: [] }) },
  android: { type: Object as () => PlatformCounts, default: () => ({ succeeded: [], finished: [] }) },
  useBillingPeriod: { type: Boolean, default: true },
  accumulated: { type: Boolean, default: false },
  appId: { type: String, default: '' },
})

const { t } = useI18n()

const { monthdays, todayLimit, chartOptions } = useBuildChartConfig(props, {
  stacked: false,
  hasLegend: true,
  percent: true,
  totalCountLabel: t('build-finished-builds'),
})

// iOS and Android success as two lines, like the public builder-data chart.
const PLATFORMS = [
  { key: 'ios', labelKey: 'platform-ios', color: 'hsl(217, 91%, 65%)' },
  { key: 'android', labelKey: 'platform-android', color: 'hsl(158, 64%, 52%)' },
] as const

const series = computed(() => {
  const labels = monthdays()
  const limit = todayLimit(labels.length)
  return {
    labels,
    platforms: PLATFORMS.map((platform) => {
      const counts = props[platform.key]
      return { ...platform, ...computeSuccessRateSeries(counts.succeeded, counts.finished, props.accumulated, labels.length, limit) }
    }),
  }
})

const chartData = computed<ChartData<'line'>>(() => ({
  labels: series.value.labels,
  datasets: series.value.platforms.map(platform => ({
    label: t(platform.labelKey),
    data: platform.rates,
    borderColor: platform.color,
    backgroundColor: platform.color,
    borderWidth: 2,
    fill: false,
    tension: 0,
    spanGaps: true,
    pointRadius: 2,
    pointHoverRadius: 4,
    pointBorderWidth: 0,
    // The tooltip shows "rate% (finished builds) - platform".
    metaBaseValues: platform.rates,
    metaCountValues: platform.counts,
  }) as any),
}))

const lineChartOptions = computed(() => {
  const options = chartOptions.value as any
  const min = successRateAxisMin(series.value.platforms.flatMap(platform => platform.rates))
  return { ...options, scales: { ...options.scales, y: { ...options.scales.y, beginAtZero: min === 0, min } } } as ChartOptions<'line'>
})
const linePlugins = [verticalLinePlugin, todayLinePlugin] as unknown as Plugin<'line'>[]
</script>

<template>
  <div class="w-full h-full">
    <Line :data="chartData" :options="lineChartOptions" :plugins="linePlugins" />
  </div>
</template>
