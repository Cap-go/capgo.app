<script setup lang="ts">
import type { Tab } from '~/components/comp_def'
import type { PricingModularSurface } from '~/composables/usePricingModularExperiment'
import type {
  ModularAddonBillingInterval,
  ModularAddonKey,
  ModularAddonsQuote,
} from '~/utils/modularAddonsCatalog'
import { computed, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { toast } from 'vue-sonner'
import PageHeader from '~/components/PageHeader.vue'
import Spinner from '~/components/Spinner.vue'
import Tabs from '~/components/Tabs.vue'
import { usePricingModularExperiment } from '~/composables/usePricingModularExperiment'
import IconWarning from '~/icons/alert-triangle.svg?component'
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

const emit = defineEmits<{
  /** The user cannot manage billing: the page shows who can. */
  billingAccessRequired: []
}>()

const { t } = useI18n()
const { trackAddonToggled, trackEnableRequested } = usePricingModularExperiment()

const billingInterval = ref<ModularAddonBillingInterval>(props.initialInterval)
const selectedKeys = ref<ModularAddonKey[]>([])
const submitting = ref(false)
/** Exactly what the API acknowledged, so the confirmation never drifts from the recorded request. */
const acknowledgedRequest = ref<{
  addons: ModularAddonKey[]
  quote: ModularAddonsQuote
  billingInterval: ModularAddonBillingInterval
} | null>(null)
const submitError = ref(false)
const billingIntervalTabs: Tab[] = [
  { key: 'month', label: 'monthly-plan' },
  { key: 'year', label: 'yearly', badge: 'yearly-two-months-free' },
]

watch(() => props.initialInterval, (nextInterval) => {
  billingInterval.value = nextInterval
})

// Covers the selector and the initialInterval prop: a new interval is a new request.
watch(billingInterval, () => {
  acknowledgedRequest.value = null
  submitError.value = false
})

watch(() => props.orgId, () => {
  selectedKeys.value = []
  submitting.value = false
  acknowledgedRequest.value = null
  submitError.value = false
})

function selectBillingInterval(value: string) {
  if (value === 'month' || value === 'year')
    billingInterval.value = value
}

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

function finalTotal(requestQuote: ModularAddonsQuote, interval: ModularAddonBillingInterval): string {
  if (interval === 'year')
    return t('modular-addons-price-yearly', { amount: formatUsd(requestQuote.finalYearlyUsd) })
  return t('modular-addons-price-monthly', { amount: formatUsd(requestQuote.finalMonthlyUsd) })
}

const finalTotalLabel = computed(() => finalTotal(quote.value, billingInterval.value))

const savingsLabel = computed(() => {
  if (billingInterval.value === 'year')
    return t('modular-addons-savings-yearly', { amount: formatUsd(quote.value.savingsYearlyUsd) })
  return t('modular-addons-savings-monthly', { amount: formatUsd(quote.value.savingsMonthlyUsd) })
})

const acknowledgedSummary = computed(() => {
  const request = acknowledgedRequest.value
  if (!request)
    return ''
  return t('modular-addons-selected-summary', {
    addons: request.addons.map(key => t(getModularAddonByKey(key).nameKey)).join(', '),
    total: finalTotal(request.quote, request.billingInterval),
  })
})

function isSelected(key: ModularAddonKey): boolean {
  return selectedKeySet.value.has(key)
}

function toggleAddon(key: ModularAddonKey) {
  if (submitting.value)
    return

  const addon = getModularAddonByKey(key)
  const currentlySelected = selectedKeySet.value.has(key)
  const nextSelected = !currentlySelected

  if (nextSelected) {
    selectedKeys.value = [...selectedKeys.value, key]
  }
  else {
    selectedKeys.value = selectedKeys.value.filter(item => item !== key)
  }

  acknowledgedRequest.value = null
  submitError.value = false

  trackAddonToggled({
    orgId: props.orgId,
    addonKey: key,
    selected: nextSelected,
    priceUsd: billingInterval.value === 'year' ? addon.yearlyUsd : addon.monthlyUsd,
    currentPlan: currentPlanTag.value,
    surface: props.surface,
  })
}

async function requestEnableAddons() {
  if (selectedKeys.value.length === 0 || submitting.value)
    return

  const requestOrgId = props.orgId
  const requestedAddons = [...selectedKeys.value]
  const requestedInterval = billingInterval.value
  const requestedQuote = quote.value

  submitting.value = true
  submitError.value = false

  try {
    const result = await trackEnableRequested({
      orgId: requestOrgId,
      addons: requestedAddons,
      quote: requestedQuote,
      billingInterval: requestedInterval,
      currentPlan: currentPlanTag.value,
      surface: props.surface,
    })

    if (props.orgId !== requestOrgId)
      return

    if (result === 'delivered') {
      acknowledgedRequest.value = {
        addons: requestedAddons,
        quote: requestedQuote,
        billingInterval: requestedInterval,
      }
      toast.success(t('modular-addons-request-toast'))
    }
    else if (result === 'denied') {
      emit('billingAccessRequired')
    }
    else {
      submitError.value = true
      toast.error(t('modular-addons-request-error-toast'))
    }
  }
  finally {
    if (props.orgId === requestOrgId)
      submitting.value = false
  }
}
</script>

<template>
  <section
    data-test="modular-addons-card"
    class="rounded-xl border border-slate-200 bg-white p-5 shadow-sm dark:border-white/10 dark:bg-slate-800/60"
  >
    <PageHeader
      size="section"
      :title="t('modular-addons-title')"
      :help="t('modular-addons-subtitle')"
      help-test-prefix="modular-addons"
    >
      <template #badges>
        <span class="inline-flex items-center rounded-full bg-blue-50 px-2.5 py-0.5 text-xs font-semibold text-blue-700 dark:bg-blue-900/40 dark:text-blue-200">
          {{ t('modular-addons-early-access-badge') }}
        </span>
      </template>
      <p class="mt-1 text-xs font-medium text-emerald-700 dark:text-emerald-300">
        {{ t('modular-addons-free-forever-note') }}
      </p>
      <template #actions>
        <Tabs
          inline
          :label="t('billing-cycle')"
          :tabs="billingIntervalTabs"
          :active-tab="billingInterval"
          :disabled="submitting"
          data-test="modular-addons-interval-toggle"
          @update:active-tab="selectBillingInterval"
        >
          <template #tab-badge="{ tab }">
            <span
              v-if="tab.badge"
              class="rounded-full bg-emerald-100 px-1.5 py-0.5 text-[11px] font-semibold text-emerald-700 dark:bg-emerald-900/40 dark:text-emerald-300"
            >
              {{ t(tab.badge) }}
            </span>
          </template>
        </Tabs>
      </template>
    </PageHeader>

    <!-- Add-on Grid -->
    <div class="mt-5 grid grid-cols-1 gap-3 md:grid-cols-2">
      <label
        v-for="addon in MODULAR_ADDONS"
        :key="addon.key"
        :data-test="`modular-addon-item-${addon.key}`"
        class="flex items-start gap-3 rounded-xl border p-3.5 transition-colors duration-150"
        :class="[
          submitting ? 'cursor-not-allowed opacity-70' : 'cursor-pointer',
          isSelected(addon.key)
            ? 'border-blue-500 bg-blue-50/50 dark:border-blue-400/70 dark:bg-blue-950/30'
            : 'border-slate-200 bg-white hover:border-slate-300 dark:border-white/10 dark:bg-slate-900/40 dark:hover:border-white/20',
        ]"
      >
        <input
          type="checkbox"
          class="d-checkbox d-checkbox-sm d-checkbox-primary mt-0.5 shrink-0"
          :checked="isSelected(addon.key)"
          :disabled="submitting"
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
      v-if="acknowledgedRequest"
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
            {{ acknowledgedSummary }}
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
          @click="acknowledgedRequest = null"
        >
          {{ t('modular-addons-edit-selection') }}
        </button>
      </div>
    </div>

    <!-- Error & Live Summary / CTA Bar -->
    <div v-else class="mt-5 space-y-3">
      <div
        v-if="submitError"
        data-test="modular-addons-error"
        role="alert"
        class="flex flex-col gap-3 rounded-xl border border-red-200 bg-red-50/80 p-4 dark:border-red-800/60 dark:bg-red-950/30 sm:flex-row sm:items-center sm:justify-between"
      >
        <div class="flex items-start gap-3 min-w-0">
          <IconWarning class="mt-0.5 h-5 w-5 shrink-0 text-red-600 dark:text-red-400" aria-hidden="true" />
          <div class="min-w-0">
            <p class="text-sm font-semibold text-red-950 dark:text-red-100">
              {{ t('modular-addons-request-error-toast') }}
            </p>
            <p class="mt-1 text-xs text-red-800 dark:text-red-200">
              {{ t('modular-addons-request-error-detail') }}
            </p>
          </div>
        </div>
        <div class="flex shrink-0 flex-wrap items-center gap-2">
          <button
            type="button"
            data-test="modular-addons-retry"
            class="d-btn d-btn-sm d-btn-primary"
            :disabled="submitting"
            @click="requestEnableAddons"
          >
            <Spinner v-if="submitting" inline class="size-4" />
            {{ t('retry') }}
          </button>
          <button
            type="button"
            data-test="modular-addons-error-support"
            class="d-btn d-btn-sm d-btn-outline"
            @click="openSupport()"
          >
            {{ t('contact-support') }}
          </button>
        </div>
      </div>

      <div
        data-test="modular-addons-summary"
        class="flex flex-col gap-4 rounded-xl border border-slate-200 bg-slate-50 p-4 dark:border-white/10 dark:bg-slate-900/50 sm:flex-row sm:items-center sm:justify-between"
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
          class="d-btn d-btn-primary d-btn-sm h-auto min-h-10 w-full shrink-0 gap-2 px-4 text-xs font-semibold sm:w-auto"
          :disabled="selectedKeys.length === 0 || submitting"
          @click="requestEnableAddons"
        >
          <Spinner v-if="submitting" inline class="size-4" />
          {{ t('modular-addons-enable-cta') }}
        </button>
      </div>
    </div>
  </section>
</template>
