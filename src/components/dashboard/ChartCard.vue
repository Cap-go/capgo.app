<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { useChartCardCompact, useChartCardDensity } from '~/components/dashboard/chartCardDensity'
import Spinner from '~/components/Spinner.vue'
import { formatNumberValue } from '~/services/formatLocale'

const props = defineProps({
  title: {
    type: String,
    required: true,
  },
  total: {
    type: Number,
    default: undefined,
  },
  unit: {
    type: String,
    default: '',
  },
  lastDayEvolution: {
    type: Number,
    default: undefined,
  },
  isLoading: {
    type: Boolean,
    default: false,
  },
  isRefreshing: {
    type: Boolean,
    default: false,
  },
  hasData: {
    type: Boolean,
    default: true,
  },
  noDataMessage: {
    type: String,
    default: undefined,
  },
  errorMessage: {
    type: String,
    default: undefined,
  },
  isDemoData: {
    type: Boolean,
    default: false,
  },
})

const { t } = useI18n()
const compact = useChartCardCompact()
const density = useChartCardDensity()
const heightClass = computed(() => {
  if (density.value === 'dense')
    return 'h-[256px]'
  return density.value === 'compact' ? 'h-[320px]' : 'min-h-[460px]'
})

const showEvolutionBadge = computed(() => props.lastDayEvolution !== undefined && props.lastDayEvolution !== null)
const displayNoDataMessage = computed(() => props.noDataMessage ?? t('no-data'))
</script>

<template>
  <div
    data-test="chart-card"
    :aria-busy="isLoading || isRefreshing"
    class="relative col-span-full flex flex-col overflow-hidden rounded-xl border border-slate-200 bg-white shadow-sm dark:border-white/10 dark:bg-slate-800/60"
    :class="heightClass"
  >
    <!-- Header with title and stats -->
    <div data-test="chart-card-header" class="relative overflow-hidden px-5" :class="compact ? 'pt-4' : 'pt-5'">
      <!-- Custom header slot or default header -->
      <div class="flex flex-col" :class="compact ? 'gap-2' : 'gap-4'">
        <div data-test="chart-card-header-row" class="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
          <div class="min-w-0 flex-1">
            <slot name="header">
              <div class="min-w-0">
                <h2 class="font-semibold leading-tight text-slate-900 dark:text-white" :class="compact ? 'text-base' : 'text-xl sm:text-2xl'">
                  {{ title }}
                </h2>
              </div>
            </slot>
          </div>

          <div data-test="chart-card-header-actions" class="flex items-center gap-2 sm:justify-end">
            <span v-if="isRefreshing" data-test="chart-refreshing" role="status" class="pointer-events-none">
              <Spinner size="w-4 h-4" aria-hidden="true" />
              <span class="sr-only">{{ t('loading') }}</span>
            </span>
            <div
              v-if="showEvolutionBadge"
              class="inline-flex justify-center items-center rounded-full px-3 py-1 text-xs font-bold text-white shadow-sm"
              :class="{ 'bg-cyan-500': (lastDayEvolution ?? 0) >= 0, 'bg-amber-500': (lastDayEvolution ?? 0) < 0 }"
            >
              {{ (lastDayEvolution ?? 0) < 0 ? '-' : '+' }}{{ formatNumberValue(Math.abs(lastDayEvolution ?? 0), { minimumFractionDigits: 2, maximumFractionDigits: 2 }) }}%
            </div>
            <div v-else class="inline-flex rounded-full px-3 py-1 text-xs font-semibold opacity-0" aria-hidden="true" />
          </div>
        </div>

        <div v-if="total !== undefined" class="flex items-end gap-2">
          <div class="max-w-full font-semibold leading-none tracking-tight break-words text-slate-900 dark:text-white" :class="compact ? 'text-2xl' : 'text-3xl sm:text-4xl'">
            {{ formatNumberValue(total) }}
          </div>
          <span v-if="unit" class="pb-1 text-sm font-semibold tracking-[0.2em] text-slate-400 uppercase dark:text-slate-500">
            {{ unit }}
          </span>
        </div>
      </div>
    </div>

    <!-- Chart content area -->
    <div data-test="chart-card-content" class="relative flex min-h-0 flex-1 flex-col px-5" :class="compact ? 'pb-4 pt-2' : 'pb-5 pt-4'">
      <p v-if="errorMessage && hasData" role="status" class="mb-2 text-sm text-amber-700 dark:text-amber-300">
        {{ errorMessage }}
      </p>
      <!-- Loading state -->
      <div v-if="isLoading" class="flex h-full items-center justify-center">
        <Spinner size="w-24 h-24" />
      </div>

      <!-- Error message -->
      <div
        v-else-if="errorMessage && !hasData"
        class="flex h-full items-center justify-center px-4 text-center text-sm text-slate-500 dark:text-slate-300"
      >
        {{ errorMessage }}
      </div>

      <!-- Chart slot (renders for both real data and demo data) -->
      <div v-else-if="hasData || isDemoData" class="relative min-h-0 flex-1">
        <slot />
        <!-- Demo data overlay indicator -->
        <div
          v-if="isDemoData"
          class="pointer-events-none absolute inset-0 flex flex-col items-center justify-center gap-2"
        >
          <div class="rounded-lg border border-slate-200 bg-white/90 px-4 py-2 text-sm font-medium text-slate-600 shadow-lg backdrop-blur-sm dark:border-slate-700 dark:bg-gray-800/90 dark:text-slate-300">
            {{ t('demo-data-indicator') }}
          </div>
        </div>
      </div>

      <!-- No data message (only when no real data AND not showing demo) -->
      <div
        v-else
        class="flex justify-center items-center h-full text-sm text-slate-500 dark:text-slate-300"
      >
        {{ displayNoDataMessage }}
      </div>
    </div>
  </div>
</template>
