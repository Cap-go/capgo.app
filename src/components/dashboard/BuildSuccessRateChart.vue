<script setup lang="ts">
import type { ChartData, ChartOptions, Plugin } from 'chart.js'
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { Line } from '~/components/dashboard/lazyCharts'
import { useBuildChartConfig } from '~/composables/useBuildChartConfig'
import { computeSuccessRateSeries } from '~/services/buildCharts'
import { todayLinePlugin, verticalLinePlugin } from '~/services/chartTooltip'

const props = defineProps({
  // Succeeded and finished (succeeded + failed) builds per day.
  succeeded: { type: Array, default: () => [] },
  finished: { type: Array, default: () => [] },
  useBillingPeriod: { type: Boolean, default: true },
  accumulated: { type: Boolean, default: false },
  appId: { type: String, default: '' },
})

const { t } = useI18n()

const { monthdays, todayLimit, chartOptions } = useBuildChartConfig(props, { stacked: false, hasLegend: false, percent: true })

const chartData = computed<ChartData<'line'>>(() => {
  const labels = monthdays()
  const { rates, counts } = computeSuccessRateSeries(
    props.succeeded as number[],
    props.finished as number[],
    props.accumulated,
    labels.length,
    todayLimit(labels.length),
  )

  return {
    labels,
    datasets: [
      {
        label: t('build-success-rate'),
        data: rates,
        backgroundColor: 'hsla(145, 63%, 42%, 0.18)',
        borderColor: 'hsl(145, 63%, 40%)',
        borderWidth: 2,
        fill: 'origin',
        // Monotone keeps the curve inside 0-100% between points.
        cubicInterpolationMode: 'monotone',
        spanGaps: true,
        pointRadius: 3,
        pointBorderWidth: 0,
        pointBackgroundColor: 'hsl(145, 63%, 40%)',
        // The tooltip shows "rate% (finished builds)".
        metaBaseValues: rates,
        metaCountValues: counts,
      } as any,
    ],
  }
})

const lineChartOptions = computed(() => chartOptions.value as unknown as ChartOptions<'line'>)
const linePlugins = [verticalLinePlugin, todayLinePlugin] as unknown as Plugin<'line'>[]
</script>

<template>
  <div class="w-full h-full">
    <Line :data="chartData" :options="lineChartOptions" :plugins="linePlugins" />
  </div>
</template>
