<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import BuildTimeChart from '~/components/dashboard/BuildTimeChart.vue'
import ChartCard from '~/components/dashboard/ChartCard.vue'
import { buildCardProps, useBuildCardStats } from '~/composables/useBuildCardStats'
import { computeLastDayEvolution, dayIndexInWindow, fetchAllRows } from '~/services/buildCharts'

const props = defineProps(buildCardProps)

const emit = defineEmits<{ 'update:loading': [value: boolean] }>()

const { t } = useI18n()

interface BuildLogRow { created_at: string | null, billable_seconds: number | null }
interface BuildTimeResult { minutesPerDay: number[], total: number, evolution: number }

const { isLoading, result, error: loadError } = useBuildCardStats<BuildTimeResult>(props, emit, {
  empty: () => ({ minutesPerDay: [], total: 0, evolution: 0 }),
  load: async (window, { capgo }) => {
    const rows = await fetchAllRows<BuildLogRow>((from, to) => capgo
      .from('build_logs')
      .select('created_at, billable_seconds')
      .eq(props.orgId ? 'org_id' : 'app_id', props.orgId || props.appId)
      .gte('created_at', window.startISO)
      .lte('created_at', window.endISO)
      .order('created_at')
      .range(from, to))

    // Accumulate real build seconds per day, then convert to minutes for display.
    const secondsPerDay = Array.from({ length: window.dayCount }).fill(0) as number[]
    for (const row of rows) {
      if (!row.created_at || row.billable_seconds == null)
        continue
      const dayIndex = dayIndexInWindow(new Date(row.created_at), window.windowStart)
      if (dayIndex < 0 || dayIndex >= window.dayCount)
        continue
      secondsPerDay[dayIndex] += row.billable_seconds
    }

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
