<script setup lang="ts">
import type { PricingModularSurface } from '~/composables/usePricingModularExperiment'
import type {
  ModularAddonBillingInterval,
  ModularAddonKey,
} from '~/utils/modularAddonsCatalog'
import { computed, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { toast } from 'vue-sonner'
import { usePricingModularExperiment } from '~/composables/usePricingModularExperiment'
import IconCheckCircle from '~/icons/check-circle.svg?component'
import { openSupport } from '~/services/support'
import {
  calculateModularAddonsQuote,
  getModularAddonByKey,
  MODULAR_ADDON_BUNDLES,
  MODULAR_ADDONS,
} from '~/utils/modularAddonsCatalog'

const props = withDefaults(defineProps<{
  orgId: string
  currentPlanName?: string | null
  surface: PricingModularSurface
  initialInterval?: ModularAddonBillingInterval
}>(), {
  currentPlanName: null,
  initialInterval: 'year',
})

const { t } = useI18n()
const { trackAddonToggled, trackEnableRequested } = usePricingModularExperiment()

const billingInterval = ref<ModularAddonBillingInterval>(props.initialInterval)
const selectedKeys = ref<ModularAddonKey[]>([])
const submitted = ref(false)

watch(() => props.initialInterval, (nextInterval) => {
  billingInterval.value = nextInterval
})

watch(() => props.orgId, () => {
  selectedKeys.value = []
  submitted.value = false
})

const selectedKeySet = computed(() => new Set<ModularAddonKey>(selectedKeys.value))

const quote = computed(() => calculateModularAddonsQuote(selectedKeys.value, billingInterval.value))

const appliedBundleDefinition = computed(() => {
  return quote.value.appliedBundle ? MODULAR_ADDON_BUNDLES[quote.value.appliedBundle] : null
})

const appliedBundleCoveredSet = computed(() => {
  if (!appliedBundleDefinition.value)
    return new Set<ModularAddonKey>()
  return new Set<ModularAddonKey>(appliedBundleDefinition.value.coveredKeys)
})

const currentPlanTag = computed(() => props.currentPlanName || 'none')

function formatUsd(amount: number): string {
  return `$${amount.toLocaleString('en-US')}`
}

function addonPriceLabel(monthlyUsd: number, yearlyUsd: number): string {
  if (billingInterval.value === 'year')
    return t('modular-addons-price-yearly', { amount: formatUsd(yearlyUsd) })
  return t('modular-addons-price-monthly', { amount: formatUsd(monthlyUsd) })
}

const rawTotalLabel = computed(() => {
  if (billingInterval.value === 'year')
    return t('modular-addons-price-yearly', { amount: formatUsd(quote.value.rawYearlyUsd) })
  return t('modular-addons-price-monthly', { amount: formatUsd(quote.value.rawMonthlyUsd) })
})

const finalTotalLabel = computed(() => {
  if (billingInterval.value === 'year')
    return t('modular-addons-price-yearly', { amount: formatUsd(quote.value.finalYearlyUsd) })
  return t('modular-addons-price-monthly', { amount: formatUsd(quote.value.finalMonthlyUsd) })
})

const savingsLabel = computed(() => {
  if (billingInterval.value === 'year')
    return t('modular-addons-savings-yearly', { amount: formatUsd(quote.value.savingsYearlyUsd) })
  return t('modular-addons-savings-monthly', { amount: formatUsd(quote.value.savingsMonthlyUsd) })
})

const selectedAddonNames = computed(() => {
  return selectedKeys.value.map(key => t(getModularAddonByKey(key).nameKey))
})

function isSelected(key: ModularAddonKey): boolean {
  return selectedKeySet.value.has(key)
}

function toggleAddon(key: ModularAddonKey) {
  const addon = getModularAddonByKey(key)
  const currentlySelected = selectedKeySet.value.has(key)
  const nextSelected = !currentlySelected

  if (nextSelected) {
    selectedKeys.value = [...selectedKeys.value, key]
  }
  else {
    selectedKeys.value = selectedKeys.value.filter(item => item !== key)
  }

  submitted.value = false

  trackAddonToggled({
    orgId: props.orgId,
    addonKey: key,
    selected: nextSelected,
    priceUsd: billingInterval.value === 'year' ? addon.yearlyUsd : addon.monthlyUsd,
    currentPlan: currentPlanTag.value,
    surface: props.surface,
  })
}

function requestEnableAddons() {
  if (selectedKeys.value.length === 0)
    return

  trackEnableRequested({
    orgId: props.orgId,
    addons: selectedKeys.value,
    quote: quote.value,
    billingInterval: billingInterval.value,
    currentPlan: currentPlanTag.value,
    surface: props.surface,
  })

  submitted.value = true
  toast.success(t('modular-addons-request-toast'))
}
</script>

<template>
  <section
    data-test="modular-addons-card"
    class="rounded-xl border border-slate-200 bg-white p-5 shadow-sm dark:border-white/10 dark:bg-slate-800/60"
  >
    <!-- Header -->
    <div class="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
      <div class="min-w-0 flex-1">
        <div class="flex flex-wrap items-center gap-2">
          <h2 class="text-base font-bold text-slate-900 dark:text-white">
            {{ t('modular-addons-title') }}
          </h2>
          <span class="inline-flex items-center rounded-full bg-blue-50 px-2.5 py-0.5 text-xs font-semibold text-blue-700 dark:bg-blue-900/40 dark:text-blue-200">
            {{ t('modular-addons-early-access-badge') }}
          </span>
        </div>
        <p class="mt-1 max-w-3xl text-sm text-slate-600 dark:text-slate-300">
          {{ t('modular-addons-subtitle') }}
        </p>
        <p class="mt-1 text-xs font-medium text-emerald-700 dark:text-emerald-300">
          {{ t('modular-addons-free-forever-note') }}
        </p>
      </div>

      <!-- Billing Interval Toggle -->
      <div class="flex shrink-0 items-center self-start rounded-lg bg-slate-100 p-1 dark:bg-base-200">
        <button
          type="button"
          data-test="modular-addons-interval-month"
          class="rounded-md px-3 py-1 text-xs font-medium transition-[color,background-color,box-shadow] duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500"
          :class="billingInterval === 'month' ? 'bg-white text-slate-900 shadow-xs dark:bg-base-100 dark:text-white' : 'text-slate-500 hover:text-slate-900 dark:text-slate-400 dark:hover:text-white'"
          :aria-pressed="billingInterval === 'month'"
          @click="billingInterval = 'month'"
        >
          {{ t('monthly-plan') }}
        </button>
        <button
          type="button"
          data-test="modular-addons-interval-year"
          class="flex items-center gap-1.5 rounded-md px-3 py-1 text-xs font-medium transition-[color,background-color,box-shadow] duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500"
          :class="billingInterval === 'year' ? 'bg-white text-slate-900 shadow-xs dark:bg-base-100 dark:text-white' : 'text-slate-500 hover:text-slate-900 dark:text-slate-400 dark:hover:text-white'"
          :aria-pressed="billingInterval === 'year'"
          @click="billingInterval = 'year'"
        >
          <span>{{ t('yearly') }}</span>
          <span class="rounded-full bg-emerald-100 px-1.5 py-0.5 text-[11px] font-semibold text-emerald-700 dark:bg-emerald-900/40 dark:text-emerald-300">
            {{ t('yearly-two-months-free') }}
          </span>
        </button>
      </div>
    </div>

    <!-- Add-on Grid -->
    <div class="mt-5 grid grid-cols-1 gap-3 md:grid-cols-2">
      <label
        v-for="addon in MODULAR_ADDONS"
        :key="addon.key"
        :data-test="`modular-addon-item-${addon.key}`"
        class="flex cursor-pointer items-start gap-3 rounded-xl border p-3.5 transition-colors duration-150"
        :class="isSelected(addon.key)
          ? 'border-blue-500 bg-blue-50/50 dark:border-blue-400/70 dark:bg-blue-950/30'
          : 'border-slate-200 bg-white hover:border-slate-300 dark:border-white/10 dark:bg-slate-900/40 dark:hover:border-white/20'"
      >
        <input
          type="checkbox"
          class="d-checkbox d-checkbox-sm d-checkbox-primary mt-0.5 shrink-0"
          :checked="isSelected(addon.key)"
          :aria-label="t(addon.nameKey)"
          @change="toggleAddon(addon.key)"
        >
        <div class="min-w-0 flex-1">
          <div class="flex flex-wrap items-baseline justify-between gap-x-2 gap-y-1">
            <span class="text-sm font-semibold text-slate-900 dark:text-white">
              {{ t(addon.nameKey) }}
            </span>
            <span class="shrink-0 text-sm font-semibold tabular-nums text-slate-900 dark:text-white">
              {{ addonPriceLabel(addon.monthlyUsd, addon.yearlyUsd) }}
            </span>
          </div>
          <p class="mt-1 text-xs leading-5 text-slate-600 dark:text-slate-300">
            {{ t(addon.descriptionKey) }}
          </p>
          <span
            v-if="isSelected(addon.key) && appliedBundleCoveredSet.has(addon.key)"
            class="mt-1.5 inline-flex items-center rounded-full bg-emerald-100 px-2 py-0.5 text-[11px] font-medium text-emerald-700 dark:bg-emerald-900/40 dark:text-emerald-300"
          >
            {{ t('modular-addons-covered-by-bundle') }}
          </span>
        </div>
      </label>
    </div>

    <!-- Confirmation State -->
    <div
      v-if="submitted"
      data-test="modular-addons-confirmation"
      role="status"
      aria-live="polite"
      class="mt-5 flex flex-col gap-4 rounded-xl border border-emerald-200 bg-emerald-50/80 p-4 dark:border-emerald-800/60 dark:bg-emerald-950/30 sm:flex-row sm:items-center sm:justify-between"
    >
      <div class="flex items-start gap-3 min-w-0">
        <IconCheckCircle class="mt-0.5 h-5 w-5 shrink-0 text-emerald-600 dark:text-emerald-400" aria-hidden="true" />
        <div class="min-w-0">
          <p class="text-sm font-semibold text-emerald-950 dark:text-emerald-100">
            {{ t('modular-addons-request-toast') }}
          </p>
          <p class="mt-1 text-xs text-emerald-800 dark:text-emerald-200">
            {{ t('modular-addons-selected-summary', { addons: selectedAddonNames.join(', '), total: finalTotalLabel }) }}
          </p>
        </div>
      </div>
      <div class="flex shrink-0 flex-wrap items-center gap-2">
        <button
          type="button"
          data-test="modular-addons-chat-support"
          class="d-btn d-btn-sm d-btn-outline"
          @click="openSupport()"
        >
          {{ t('modular-addons-chat-support') }}
        </button>
        <button
          type="button"
          class="d-btn d-btn-sm d-btn-ghost"
          @click="submitted = false"
        >
          {{ t('modular-addons-edit-selection') }}
        </button>
      </div>
    </div>

    <!-- Live Summary & CTA Bar -->
    <div
      v-else
      data-test="modular-addons-summary"
      class="mt-5 flex flex-col gap-4 rounded-xl border border-slate-200 bg-slate-50 p-4 dark:border-white/10 dark:bg-slate-900/50 sm:flex-row sm:items-center sm:justify-between"
    >
      <div class="min-w-0">
        <p v-if="selectedKeys.length === 0" class="text-sm text-slate-600 dark:text-slate-300">
          {{ t('modular-addons-empty-prompt') }}
        </p>
        <template v-else>
          <div class="flex flex-wrap items-baseline gap-2">
            <span class="text-xs font-medium text-slate-500 dark:text-slate-400">
              {{ t('modular-addons-total-label', { count: selectedKeys.length }) }}
            </span>
            <span
              v-if="appliedBundleDefinition"
              data-test="modular-addons-raw-total"
              class="text-sm font-medium text-slate-400 line-through tabular-nums dark:text-slate-500"
            >
              {{ rawTotalLabel }}
            </span>
            <span
              data-test="modular-addons-final-total"
              class="text-lg font-bold tabular-nums text-slate-900 dark:text-white"
            >
              {{ finalTotalLabel }}
            </span>
          </div>
          <div v-if="appliedBundleDefinition" class="mt-1.5 flex flex-wrap items-center gap-2">
            <span
              data-test="modular-addons-bundle-badge"
              class="inline-flex items-center rounded-full bg-emerald-100 px-2.5 py-0.5 text-xs font-semibold text-emerald-700 dark:bg-emerald-900/40 dark:text-emerald-300"
            >
              {{ t('modular-addons-bundle-applied-badge', { bundle: t(appliedBundleDefinition.nameKey), savings: savingsLabel }) }}
            </span>
          </div>
        </template>
      </div>

      <button
        type="button"
        data-test="modular-addons-submit"
        class="d-btn d-btn-primary d-btn-sm h-auto min-h-10 w-full shrink-0 px-4 text-xs font-semibold sm:w-auto"
        :disabled="selectedKeys.length === 0"
        @click="requestEnableAddons"
      >
        {{ t('modular-addons-enable-cta') }}
      </button>
    </div>
  </section>
</template>
