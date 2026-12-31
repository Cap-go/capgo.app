<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import BuildTimeChart from '~/components/dashboard/BuildTimeChart.vue'
import ChartCard from '~/components/dashboard/ChartCard.vue'
import { buildCardProps, useBuildCardStats } from '~/composables/useBuildCardStats'
import { computeLastDayEvolution } from '~/services/buildCharts'
import { fetchBuildTimeSeconds } from '~/services/buildTime'

const props = defineProps(buildCardProps)

const emit = defineEmits<{ 'update:loading': [value: boolean] }>()

const { t } = useI18n()

interface BuildTimeResult { minutesPerDay: number[], total: number, evolution: number }

const { isLoading, result, error: loadError } = useBuildCardStats<BuildTimeResult>(props, emit, {
  empty: () => ({ minutesPerDay: [], total: 0, evolution: 0 }),
  load: async (window, { capgo }) => {
    const secondsPerDay = await fetchBuildTimeSeconds(capgo, window, {
      orgId: props.orgId.trim(),
      appId: props.appId.trim(),
    })

    // Round the total independently of the daily points.
    const minutesPerDay = secondsPerDay.map(seconds => Math.round((seconds / 60) * 10) / 10)
    return {
      minutesPerDay,
      total: Math.round(secondsPerDay.reduce((sum, seconds) => sum + seconds, 0) / 60),
      evolution: computeLastDayEvolution(minutesPerDay),
    }
  },
})

const minutesPerDay = computed(() => result.value.minutesPerDay)
const totalMinutes = computed(() => result.value.total)
const lastDayEvolution = computed(() => result.value.evolution)
const hasData = computed(() => totalMinutes.value > 0)
</script>

<template>
  <ChartCard
    :title="t('build-time')"
    :total="totalMinutes"
    :unit="t('minutes-unit')"
    :last-day-evolution="lastDayEvolution"
    :is-loading="isLoading"
    :error-message="loadError ? t('error-loading-data') : undefined"
    :has-data="hasData"
  >
    <BuildTimeChart
      :key="`${orgId || appId}:${JSON.stringify(minutesPerDay)}`"
      :data="minutesPerDay"
      :use-billing-period="useBillingPeriod"
      :accumulated="accumulated"
      :app-id="appId"
    />
  </ChartCard>
</template>
