<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import BuildSuccessRateChart from '~/components/dashboard/BuildSuccessRateChart.vue'
import ChartCard from '~/components/dashboard/ChartCard.vue'
import { useBuildCardStats } from '~/composables/useBuildCardStats'
import { aggregateBuildOutcomes, fetchAllRows, overallSuccessRate, successAndFinishedPerDay } from '~/services/buildCharts'
import { useConsole } from '~/services/console'

const props = defineProps({
  appId: { type: String, default: '' },
  // When set, aggregate builds across every app of the organization instead of one app.
  orgId: { type: String, default: '' },
  useBillingPeriod: { type: Boolean, default: false },
  accumulated: { type: Boolean, default: false },
  reloadTrigger: { type: Number, default: 0 },
})

const emit = defineEmits<{ 'update:loading': [value: boolean] }>()

const { t } = useI18n()
const capgo = useConsole()

interface BuildRow { created_at: string | null, platform: string | null, status: string | null }
interface PlatformCounts { succeeded: number[], finished: number[] }
interface BuildSuccessResult { ios: PlatformCounts, android: PlatformCounts, rate: number | null }

const { isLoading, result } = useBuildCardStats<BuildSuccessResult>(props, emit, {
  empty: () => ({ ios: { succeeded: [], finished: [] }, android: { succeeded: [], finished: [] }, rate: null }),
  load: async (window) => {
    const rows = await fetchAllRows<BuildRow>((from, to) => capgo
      .from('build_requests')
      .select('created_at, platform, status')
      .eq(props.orgId ? 'owner_org' : 'app_id', props.orgId || props.appId)
      .gte('created_at', window.startISO)
      .lte('created_at', window.endISO)
      .order('created_at')
      .range(from, to))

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
