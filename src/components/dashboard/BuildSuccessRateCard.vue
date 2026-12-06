<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import BuildSuccessRateChart from '~/components/dashboard/BuildSuccessRateChart.vue'
import ChartCard from '~/components/dashboard/ChartCard.vue'
import { buildCardProps, fetchBuildRequestRows, useBuildCardStats } from '~/composables/useBuildCardStats'
import { aggregateBuildOutcomes, overallSuccessRate, successAndFinishedPerDay } from '~/services/buildCharts'
import { useConsole } from '~/services/console'

const props = defineProps(buildCardProps)

const emit = defineEmits<{ 'update:loading': [value: boolean] }>()

const { t } = useI18n()
const capgo = useConsole()

interface PlatformCounts { succeeded: number[], finished: number[] }
interface BuildSuccessResult { ios: PlatformCounts, android: PlatformCounts, rate: number | null }

const { isLoading, result } = useBuildCardStats<BuildSuccessResult>(props, emit, {
  empty: () => ({ ios: { succeeded: [], finished: [] }, android: { succeeded: [], finished: [] }, rate: null }),
  load: async (window) => {
    const rows = await fetchBuildRequestRows(capgo, props, window)

    const { ios, android, succeeded, finished } = successAndFinishedPerDay(aggregateBuildOutcomes(rows, window).series)
    return { ios, android, rate: overallSuccessRate(succeeded, finished) }
  },
})

const rate = computed(() => result.value.rate)
const hasData = computed(() => rate.value !== null)
</script>

<template>
  <ChartCard
    :title="t('build-success-rate')"
    :total="rate === null ? undefined : Math.round(rate)"
    :unit="t('build-success-rate-unit')"
    :is-loading="isLoading"
    :has-data="hasData"
  >
    <BuildSuccessRateChart
      :key="`${orgId || appId}:${JSON.stringify(result.ios)}:${JSON.stringify(result.android)}`"
      :ios="result.ios"
      :android="result.android"
      :use-billing-period="useBillingPeriod"
      :accumulated="accumulated"
      :app-id="appId"
    />
  </ChartCard>
</template>
