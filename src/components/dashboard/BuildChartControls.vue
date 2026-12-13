<script setup lang="ts">
import { useI18n } from 'vue-i18n'
import RefreshButton from '~/components/RefreshButton.vue'
import BanknotesIcon from '~/icons/banknotes.svg?component'
import CalendarDaysIcon from '~/icons/calendar.svg?component'
import ChartBarIcon from '~/icons/chart-bar.svg?component'

const props = defineProps({
  useBillingPeriod: { type: Boolean, default: false },
  showCumulative: { type: Boolean, default: false },
  isRefreshing: { type: Boolean, default: false },
})

const emit = defineEmits<{
  'update:useBillingPeriod': [value: boolean]
  'update:showCumulative': [value: boolean]
  'reload': []
}>()

const { t } = useI18n()

function setDaily() {
  emit('update:showCumulative', false)
}

// Cumulative only makes sense over the billing period, so enable both together.
function setCumulative() {
  emit('update:useBillingPeriod', true)
  emit('update:showCumulative', true)
}

function setBillingPeriod() {
  emit('update:useBillingPeriod', true)
}

function setLast30Days() {
  emit('update:useBillingPeriod', false)
  // Cumulative is billing-period-only, so disable it when leaving billing period.
  emit('update:showCumulative', false)
}
</script>

<template>
  <div class="flex items-center justify-end gap-2 flex-nowrap sm:gap-4">
    <!-- Daily vs Cumulative -->
    <div class="flex items-center p-1 space-x-1 bg-gray-200 rounded-lg dark:bg-gray-800">
      <button
        type="button"
        class="flex gap-0.5 justify-center items-center h-9 min-h-9 py-1 px-2 text-xs font-medium text-center whitespace-nowrap rounded-md transition-colors cursor-pointer sm:gap-1.5 sm:px-3"
        :class="[!props.showCumulative || !props.useBillingPeriod ? 'bg-white dark:bg-gray-700 text-gray-900 dark:text-white shadow-sm' : 'text-gray-600 dark:text-gray-400 hover:text-gray-900 dark:hover:text-white']"
        :aria-label="t('daily')"
        @click="setDaily"
      >
        <CalendarDaysIcon class="w-4 h-4" />
        <span class="hidden sm:inline">{{ t('daily') }}</span>
      </button>
      <button
        type="button"
        class="flex gap-0.5 justify-center items-center h-9 min-h-9 py-1 px-2 text-xs font-medium text-center whitespace-nowrap rounded-md transition-colors cursor-pointer sm:gap-1.5 sm:px-3"
        :class="[props.showCumulative && props.useBillingPeriod ? 'bg-white dark:bg-gray-700 text-gray-900 dark:text-white shadow-sm' : 'text-gray-600 dark:text-gray-400 hover:text-gray-900 dark:hover:text-white']"
        :aria-label="t('cumulative')"
        @click="setCumulative"
      >
        <ChartBarIcon class="w-4 h-4" />
        <span class="hidden sm:inline">{{ t('cumulative') }}</span>
      </button>
    </div>

    <!-- Billing Period vs Last 30 Days -->
    <div class="flex items-center p-1 space-x-1 bg-gray-200 rounded-lg dark:bg-gray-800">
      <button
        type="button"
        class="flex gap-0.5 justify-center items-center h-9 min-h-9 py-1 px-2 text-xs font-medium text-center whitespace-nowrap rounded-md transition-colors cursor-pointer sm:gap-1.5 sm:px-3"
        :class="[props.useBillingPeriod ? 'bg-white dark:bg-gray-700 text-gray-900 dark:text-white shadow-sm' : 'text-gray-600 dark:text-gray-400 hover:text-gray-900 dark:hover:text-white']"
        :aria-label="t('billing-period')"
        @click="setBillingPeriod"
      >
        <BanknotesIcon class="w-4 h-4" />
        <span class="hidden sm:inline">{{ t('billing-period') }}</span>
      </button>
      <button
        type="button"
        class="flex gap-0.5 justify-center items-center h-9 min-h-9 py-1 px-2 text-xs font-medium text-center whitespace-nowrap rounded-md transition-colors cursor-pointer sm:gap-1.5 sm:px-3"
        :class="[!props.useBillingPeriod ? 'bg-white dark:bg-gray-700 text-gray-900 dark:text-white shadow-sm' : 'text-gray-600 dark:text-gray-400 hover:text-gray-900 dark:hover:text-white']"
        :aria-label="t('last-30-days')"
        @click="setLast30Days"
      >
        <CalendarDaysIcon class="w-4 h-4" />
        <span class="hidden sm:inline">{{ t('last-30-days') }}</span>
      </button>
    </div>

    <!-- Reload -->
    <RefreshButton
      size="md"
      variant="surface"
      icon-only
      :label="t('reload')"
      :loading="props.isRefreshing"
      @click="emit('reload')"
    />
  </div>
</template>
