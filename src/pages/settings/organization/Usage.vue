<script setup lang="ts">
import type { Plan } from '~/services/console'
import type { Database } from '~/types/database.types'
import { storeToRefs } from 'pinia'
import { computed, ref, watch, watchEffect } from 'vue'
import { useI18n } from 'vue-i18n'
import { useRoute, useRouter } from 'vue-router'
import { toast } from 'vue-sonner'
import CreditsCta from '~/components/CreditsCta.vue'
import PageHeader from '~/components/PageHeader.vue'
import PageLoader from '~/components/PageLoader.vue'
import IconArrowRight from '~/icons/arrow-right.svg?component'
import { calculateCreditCost, getCreditPricingSteps, getCurrentPlanNameOrg, getOrgStorageUsage, getOrgTerminalTimeUnit, getPlans, getPlanUsagePercent, getUsageCreditDeductions } from '~/services/console'
import { bytesToGb } from '~/services/conversion'
import { formatLocalDate, formatLocalDateTime, formatUtcDateTimeAsLocal } from '~/services/date'
import { formatMau, getOrgExtraMau, quoteEnterpriseScale } from '~/services/enterpriseScale'
import { formatNumber, formatNumberValue } from '~/services/formatLocale'
import { isNativeAppStoreContext } from '~/services/nativeCompliance'
import { observeEventsForPlan } from '~/services/observePlanAllowance'
import { billableStorageBytes, includedStorageGbHours } from '~/services/storageUsage'
import { useDialogV2Store } from '~/stores/dialogv2'
import { useMainStore } from '~/stores/main'
import { addDays, addMonths, endOfLocalDay, startOfLocalDay } from '~/utils/dateMath'
import { handleNavigationClick, resolveRouterHref } from '~/utils/navigationLink'
import { isCreditsOnlyOrg, NEAR_PLAN_LIMIT_PERCENT } from '~/utils/organizationBilling'

type PlanUsageDetailed = Database['public']['Functions']['get_plan_usage_percent_detailed']['Returns'][number]
// tabs handled by settings layout

const { t } = useI18n()

const isLoading = ref(true)
const ready = ref(false)
const route = useRoute()
const main = useMainStore()
const organizationStore = useOrganizationStore()
const router = useRouter()
const dialogStore = useDialogV2Store()
const displayStore = useDisplayStore()
displayStore.NavTitle = t('usage')
const hideExternalPurchaseFlows = isNativeAppStoreContext()

const { currentOrganization } = storeToRefs(organizationStore)

watchEffect(async () => {
  if (route.path === '/settings/organization/plans') {
    // if success is in url params show modal success plan setup
    if (route.query.success) {
      toast.success(t('usage-success'))
    }
  }
})

type UsageTotals = Record<'mau' | 'bandwidth' | 'storage' | 'build_time' | 'terminal_time', number>
type UsageOrganization = typeof organizationStore.currentOrganization

/** A running trial gets at most 1 hour of cloud terminal (terminal_org_limits); credit-only orgs get none. */
const TRIAL_TERMINAL_TIME_SECONDS = 60 * 60

function includedTerminalTime(org: UsageOrganization, plan: Plan) {
  if (isCreditsOnlyOrg(org))
    return 0
  const planSeconds = plan.terminal_time_unit ?? 0
  if (!org?.paying && (org?.trial_left ?? 0) > 0)
    return Math.min(planSeconds, TRIAL_TERMINAL_TIME_SECONDS)
  return planSeconds
}

async function estimateOverageCost(orgId: string, org: UsageOrganization, plan: Plan, usage: UsageTotals) {
  // Credit-only orgs have no plan allowance: billing prices all usage
  // from the bottom of the tier ladder.
  const creditsOnly = isCreditsOnlyOrg(org)
  const included: Omit<UsageTotals, 'bandwidth'> = {
    mau: creditsOnly ? 0 : plan.mau,
    storage: creditsOnly ? 0 : Math.round(plan.storage * 1073741824),
    build_time: creditsOnly ? 0 : plan.build_time_unit,
    terminal_time: includedTerminalTime(org, plan),
  }
  try {
    const overageCost = await calculateCreditCost({
      org_id: orgId,
      mau: Math.max(usage.mau - included.mau, 0),
      // Bandwidth is unlimited on every plan: it never has an overage.
      bandwidth: 0,
      storage: Math.max(usage.storage - included.storage, 0),
      build_time: Math.max(usage.build_time - included.build_time, 0),
      terminal_time: Math.max(usage.terminal_time - included.terminal_time, 0),
      included,
    })
    return roundNumber(overageCost.total_cost)
  }
  catch (err) {
    console.error('Error estimating credit overage cost:', err)
    return null
  }
}

async function loadUsagePlan(orgId: string) {
  const [plans, planCurrent] = await Promise.all([
    getPlans(),
    getCurrentPlanNameOrg(orgId).catch((error) => {
      console.error('Failed to load current plan name', error)
      return ''
    }),
  ])
  const basePlan = plans.find(plan => plan.name === planCurrent)
  // Enterprise extra MAU is part of the plan quota and billed with the plan.
  // null = the extra MAU read failed: shown as unknown, never as 0, and no estimate is built on it.
  const extraMau: number | null = basePlan?.name === 'Enterprise'
    ? await getOrgExtraMau(orgId).catch((error) => {
        console.error('Error loading Enterprise extra MAU:', error)
        return null
      })
    : 0
  const currentPlan = basePlan && extraMau !== null && extraMau > 0
    ? { ...basePlan, mau: basePlan.mau + extraMau }
    : basePlan

  return { basePlan, currentPlan, extraMau }
}

// Capture the organization and cycle before starting independent reads. The
// active organization can change while the page is loading.
async function getUsage(orgId: string, org: UsageOrganization) {
  const usage = main.dashboard
  const billingStart = org?.subscription_start
    ? startOfLocalDay(org.subscription_start)
    : null
  const cycleStart = org?.subscription_start ?? addDays(new Date(), -30).toISOString()
  const cycleEnd = org?.subscription_end ?? addMonths(cycleStart, 1).toISOString()
  const [{ basePlan, currentPlan, extraMau }, percentages, creditDeductions, storageUsage, totalTerminalTime] = await Promise.all([
    loadUsagePlan(orgId),
    getPlanUsagePercent(orgId).catch((error) => {
      console.log('Error getting plan usage percent:', error)
      return { total_percent: 0, mau_percent: 0, bandwidth_percent: 0, storage_percent: 0, build_time_percent: 0 }
    }),
    getUsageCreditDeductions(orgId, billingStart?.toISOString()),
    getOrgStorageUsage(orgId).catch((error) => {
      console.error('Error loading cycle storage usage:', error)
      return null
    }),
    // A failed terminal read must show unknown and prevent an overage estimate.
    getOrgTerminalTimeUnit(orgId, cycleStart, cycleEnd).catch((error) => {
      console.error('Error loading cloud terminal usage:', error)
      return null
    }),
  ])

  let detailPlanUsage = roundUsagePercents(percentages)
  const nowEndOfDay = endOfLocalDay()
  const billingEndRaw = org?.subscription_end
    ? endOfLocalDay(org.subscription_end)
    : null
  const billingEnd = billingEndRaw && billingEndRaw.getTime() < nowEndOfDay.getTime() ? billingEndRaw : nowEndOfDay

  const usageInCycle = usage.filter((entry) => {
    const entryDate = new Date(entry.date).getTime()
    if (billingStart && entryDate < billingStart.getTime())
      return false
    if (entryDate > billingEnd.getTime())
      return false
    return true
  })

  const relevantUsage = usageInCycle.length > 0 ? usageInCycle : usage

  const creditDeductionsInCycle = creditDeductions.filter((entry) => {
    if (entry.amount === null)
      return false

    const entryStart = entry.billing_cycle_start
      ? startOfLocalDay(entry.billing_cycle_start)
      : entry.occurred_at
        ? startOfLocalDay(entry.occurred_at)
        : null

    const entryEnd = entry.billing_cycle_end
      ? endOfLocalDay(entry.billing_cycle_end)
      : entry.occurred_at
        ? endOfLocalDay(entry.occurred_at)
        : null

    if (billingStart && entryEnd && entryEnd.getTime() < billingStart.getTime())
      return false

    if (billingEnd && entryStart && entryStart.getTime() > billingEnd.getTime())
      return false

    return true
  })
  const totalCreditDeductions = creditDeductionsInCycle.reduce((acc, entry) => acc + Math.abs(entry.amount ?? 0), 0)

  const totalMau = relevantUsage.reduce((acc, entry) => acc + (entry.mau ?? 0), 0)
  const totalBandwidthBytes = relevantUsage.reduce((acc, entry) => acc + (entry.bandwidth ?? 0), 0)
  const totalBandwidth = bytesToGb(totalBandwidthBytes)
  // Storage is billed in GB-hours over the cycle. The plan includes its GB x hours-in-cycle,
  // and overage is priced on the average stored (byte-hours / hours), like get_total_metrics.
  // Storage GB-hours of the current billing cycle, read with the same rows and hours as billing:
  // the 30-day chart series misses the first day of a 31-day cycle and holds the previous cycle's
  // part of a boundary day. An empty cycle uses no storage.
  // null = the cycle storage read failed or returned no row: shown as unknown, never as 0,
  // and no estimate is built on it. No fallback to the chart series: its boundary day also
  // holds the previous cycle's hours.
  const totalStorageByteHours: number | null = storageUsage ? storageUsage.storage_byte_hours : null
  const totalStorageBytes: number | null = totalStorageByteHours === null
    ? null
    : billableStorageBytes(totalStorageByteHours, cycleStart, cycleEnd)
  const totalStorage: number | null = totalStorageByteHours === null
    ? null
    : bytesToGb(totalStorageByteHours, 2)
  const includedStorage = currentPlan ? includedStorageGbHours(currentPlan.storage, cycleStart, cycleEnd) : 0
  const totalBuildTime = relevantUsage.reduce((acc, entry) => acc + (entry.build_time_seconds ?? 0), 0)
  const terminalTimeIncluded = currentPlan ? includedTerminalTime(org, currentPlan) : 0

  detailPlanUsage = maybeDeriveMissingUsagePercents({
    detailPlanUsage,
    currentPlan,
    extraMau,
    totalBuildTime,
    totalMau,
    totalStorage,
    includedStorage,
  })

  // Extra MAU is priced on the global MAU tiers, like the Stripe item. null = price unavailable.
  let basePrice: number | null = extraMau === null ? null : (currentPlan?.price_m ?? 0)
  if (basePlan && extraMau !== null && extraMau > 0) {
    const mauSteps = (await getCreditPricingSteps()).filter(step => step.type === 'mau')
    basePrice = mauSteps.length
      ? quoteEnterpriseScale(mauSteps, basePlan.mau, basePlan.price_m, basePlan.mau + extraMau).totalMonthly
      : null
  }

  const estimatedUsagePrice = currentPlan
    && totalStorageBytes !== null
    && totalTerminalTime !== null
    && extraMau !== null
    ? await estimateOverageCost(orgId, org, currentPlan, {
        mau: totalMau,
        bandwidth: totalBandwidthBytes,
        storage: totalStorageBytes,
        build_time: totalBuildTime,
        terminal_time: totalTerminalTime,
      })
    : null

  const totalUsagePrice = creditDeductionsInCycle.length > 0
    ? roundNumber(totalCreditDeductions)
    : estimatedUsagePrice
  const totalPrice = totalUsagePrice !== null && basePrice !== null && currentPlan
    ? roundNumber(basePrice + totalUsagePrice)
    : null

  return {
    currentPlan,
    extraMau,
    basePrice,
    totalPrice,
    totalUsagePrice,
    totalMau,
    mauPercent: extraMau === null ? null : detailPlanUsage.mau_percent,
    totalBandwidth,
    totalStorage,
    storagePercent: totalStorage === null ? null : detailPlanUsage.storage_percent,
    includedStorage,
    totalBuildTime,
    totalTerminalTime,
    terminalTimeIncluded,
    terminalTimePercent: totalTerminalTime === null
      ? null
      : terminalTimeIncluded > 0 ? Math.round((totalTerminalTime / terminalTimeIncluded) * 100) : 0,
    detailPlanUsage,
    cycle: {
      subscription_anchor_start: formatLocalDate(org?.subscription_start) || t('unknown'),
      subscription_anchor_end: formatLocalDate(org?.subscription_end) || t('unknown'),
    },
  }
}

const planUsageMap = ref(new Map<string, Awaited<ReturnType<typeof getUsage>>>())
const planUsage = computed(() => planUsageMap.value?.get(currentOrganization.value?.gid ?? ''))
const observeEventsIncluded = computed(() => observeEventsForPlan(planUsage.value?.currentPlan ?? {}))

// Similar to Plans.vue - current plan and best plan computed properties
const currentPlan = computed(() => main.plans.find(plan => plan.name === planUsage.value?.currentPlan?.name))
const isNearPlanLimit = computed(() => {
  const usage = planUsage.value?.detailPlanUsage
  return !!usage && Math.max(usage.mau_percent ?? 0, usage.storage_percent ?? 0, usage.build_time_percent ?? 0) >= NEAR_PLAN_LIMIT_PERCENT
})
const currentPlanSuggest = computed(() => {
  const bestPlan = main.plans.find(plan => plan.name === main.bestPlan)
  const current = currentPlan.value
  // The plan that fits today's usage can be the current one: near its limit,
  // recommend the next plan up so the org can upgrade before being blocked.
  if (!isNearPlanLimit.value || !current || (bestPlan && bestPlan.price_m > current.price_m))
    return bestPlan
  return main.plans
    .filter(plan => plan.price_m > current.price_m)
    .sort((a, b) => a.price_m - b.price_m)[0] ?? bestPlan
})
const isCreditsOnly = computed(() => isCreditsOnlyOrg(currentOrganization.value))
const currentPlanLabel = computed(() => {
  if (isCreditsOnly.value)
    return t('credits')
  if (planUsage.value?.extraMau === null)
    return t('unknown')
  if (currentPlan.value && planUsage.value?.extraMau)
    return t('enterprise-scale-plan-name', { mau: formatMau(currentPlan.value.mau + planUsage.value.extraMau) })
  return currentPlan.value?.name || t('loading')
})

function roundNumber(number: number) {
  return Math.round(number * 100) / 100
}

function formatCurrency(value?: number | null) {
  if (typeof value !== 'number' || !Number.isFinite(value))
    return t('unknown')

  return formatNumber(value, { style: 'currency', currency: 'USD' })
}

function formatMonthlyPrice(value?: number | null) {
  if (typeof value !== 'number' || !Number.isFinite(value))
    return t('unknown')

  return `${formatCurrency(value)}/${t('mo')}`
}

// Amber from the near-limit threshold, as in the navbar warning; red once over the plan.
function usageTextClass(value?: number | null) {
  const usage = value ?? 0
  if (usage >= 100)
    return 'text-red-600'
  if (usage >= NEAR_PLAN_LIMIT_PERCENT)
    return 'text-amber-600 dark:text-amber-400'
  return 'text-gray-900 dark:text-white'
}

function usageBarClass(value: number | null | undefined, normalClass: string) {
  const usage = value ?? 0
  if (usage >= 100)
    return 'bg-red-500'
  if (usage >= NEAR_PLAN_LIMIT_PERCENT)
    return 'bg-amber-500'
  return normalClass
}

function formatPercentValue(value?: number | null) {
  return formatNumberValue(value ?? 0, { maximumFractionDigits: 0 })
}

function percent(usage: number, limit: number) {
  if (!Number.isFinite(usage) || !Number.isFinite(limit) || limit <= 0)
    return 0
  return Math.round((usage / limit) * 100)
}

function roundUsagePercents(usage: PlanUsageDetailed) {
  return {
    ...usage,
    total_percent: Math.round(usage.total_percent ?? 0),
    mau_percent: Math.round(usage.mau_percent ?? 0),
    bandwidth_percent: Math.round(usage.bandwidth_percent ?? 0),
    storage_percent: Math.round(usage.storage_percent ?? 0),
    build_time_percent: Math.round(usage.build_time_percent ?? 0),
  }
}

function maybeDeriveMissingUsagePercents(params: {
  detailPlanUsage: PlanUsageDetailed
  currentPlan: Plan | undefined
  extraMau: number | null
  totalMau: number
  /** GB-hours used in the cycle. */
  totalStorage: number | null
  /** GB-hours the plan includes for the cycle. */
  includedStorage: number
  totalBuildTime: number
}) {
  const {
    detailPlanUsage,
    currentPlan,
    extraMau,
    totalBuildTime,
    totalMau,
    totalStorage,
    includedStorage,
  } = params

  const hasKnownMau = extraMau !== null && totalMau > 0
  const hasKnownStorage = totalStorage !== null && totalStorage > 0

  if (!currentPlan || (
    detailPlanUsage.mau_percent !== 0
    || detailPlanUsage.storage_percent !== 0
    || detailPlanUsage.build_time_percent !== 0
    || (!hasKnownMau && !hasKnownStorage && totalBuildTime <= 0)
  )) {
    return detailPlanUsage
  }

  const fallback = {
    mau_percent: extraMau === null ? 0 : percent(totalMau, currentPlan.mau),
    storage_percent: totalStorage === null ? 0 : percent(totalStorage, includedStorage),
    build_time_percent: percent(totalBuildTime, currentPlan.build_time_unit),
  }

  return {
    ...detailPlanUsage,
    mau_percent: fallback.mau_percent,
    // Bandwidth is unlimited on every plan.
    bandwidth_percent: 0,
    storage_percent: fallback.storage_percent,
    build_time_percent: fallback.build_time_percent,
    total_percent: Math.max(
      fallback.mau_percent,
      fallback.storage_percent,
      fallback.build_time_percent,
    ),
  }
}

function formatBuildTime(seconds: number): string {
  if (seconds === 0)
    return '0m'
  const hours = Math.floor(seconds / 3600)
  const minutes = Math.floor((seconds % 3600) / 60)
  if (hours > 0)
    return `${formatNumberValue(hours)}h ${formatNumberValue(minutes)}m`
  return `${formatNumberValue(minutes)}m`
}

const shouldShowUpgrade = computed(() => {
  if (hideExternalPurchaseFlows)
    return false

  if (!currentPlanSuggest.value || !currentPlan.value) {
    return false
  }

  // Compare based on price - if suggested plan is better (higher features) and price makes sense
  return currentPlanSuggest.value.price_m > currentPlan.value.price_m
})

function goToPlans() {
  router.push('/settings/organization/plans')
}

onMounted(async () => {
  try {
    await organizationStore.awaitInitialLoad()
  }
  catch (error) {
    console.error('Failed to initialize organization usage', error)
    toast.error(t('error-loading-data'))
  }
  finally {
    // A failed initial read must not block a later organization switch.
    ready.value = true
  }
})

// The initial load can belong to a previous organization. The store publishes
// the dashboard ID and rows together, and shares in-flight reads by scope.
watch([ready, () => currentOrganization.value?.gid, () => main.dashboardOrgId], async ([initialized, gid, dashboardId], _, onCleanup) => {
  if (!initialized)
    return

  let stale = false
  onCleanup(() => {
    stale = true
  })
  isLoading.value = Boolean(gid)
  if (!gid)
    return

  try {
    if (dashboardId !== gid) {
      await main.updateDashboard(gid)
      // The matching dashboard ID triggers this watcher again.
      return
    }

    const usageDetails = await getUsage(gid, currentOrganization.value)
    if (!stale)
      planUsageMap.value.set(gid, usageDetails)
  }
  catch (error) {
    if (!stale) {
      console.error('Failed to load organization usage', error)
      toast.error(t('error-loading-data'))
    }
  }
  finally {
    if (!stale)
      isLoading.value = false
  }
})

function lastRunDate() {
  const source = currentOrganization.value?.stats_updated_at
  if (!source)
    return `${t('last-run')}: ${t('unknown')}`

  const lastRun = formatUtcDateTimeAsLocal(source) || t('unknown')
  return `${t('last-run')}: ${lastRun}`
}
function nextRunDate() {
  const source = currentOrganization.value?.next_stats_update_at
  if (!source)
    return `${t('next-run')}: ${t('unknown')}`

  const nextRun = formatLocalDateTime(source) || t('unknown')
  return `${t('next-run')}: ${nextRun}`
}
</script>

<template>
  <div class="flex flex-col px-4 pt-4 pb-8 sm:px-0 md:pt-0">
    <div v-if="!isLoading" class="flex flex-col w-full space-y-6">
      <!-- Header -->
      <PageHeader
        :title="t('usage')"
        :help="t('usage-page-description')"
        :help-label="t('section-intro-question-usage')"
        docs-url="https://capgo.app/docs/webapp/payment/"
      >
        <div class="flex flex-wrap items-center gap-x-3 gap-y-1 mt-1 text-xs text-slate-500 dark:text-slate-400">
          <div class="flex gap-1.5 items-center">
            <span class="w-1.5 h-1.5 bg-emerald-500 rounded-full" aria-hidden="true" />
            {{ lastRunDate() }}
          </div>
          <span class="text-slate-300 dark:text-slate-600" aria-hidden="true">·</span>
          <div class="flex gap-1.5 items-center">
            <span class="w-1.5 h-1.5 bg-azure-500 rounded-full" aria-hidden="true" />
            {{ nextRunDate() }}
          </div>
        </div>
        <template #actions>
          <div class="flex gap-2 items-center py-2 px-3 text-xs bg-white rounded-lg border border-slate-200 shadow-xs dark:bg-slate-800/60 dark:border-white/10">
            <span class="text-slate-500 dark:text-slate-400">{{ t('billing-cycle') }}:</span>
            <span class="font-medium tabular-nums text-slate-900 dark:text-white">{{ planUsage?.cycle.subscription_anchor_start }}</span>
            <IconArrowRight class="size-4 text-slate-400" />
            <span class="font-medium tabular-nums text-slate-900 dark:text-white">{{ planUsage?.cycle.subscription_anchor_end }}</span>
          </div>
        </template>
      </PageHeader>

      <!-- Plan & Cost KPI Row -->
      <div
        class="grid gap-4"
        :class="hideExternalPurchaseFlows ? 'grid-cols-1 sm:grid-cols-2' : 'grid-cols-2 xl:grid-cols-4'"
      >
        <div class="p-4 bg-white border rounded-xl shadow-sm border-slate-200 dark:bg-slate-800/60 dark:border-white/10">
          <div class="text-sm text-slate-600 dark:text-slate-400">
            {{ t('plan') }}
          </div>
          <div class="mt-2 text-2xl font-semibold text-slate-900 dark:text-white">
            {{ currentPlanLabel }}
          </div>
          <p v-if="isCreditsOnly" class="mt-1 text-xs font-medium text-azure-600 dark:text-azure-400">
            {{ t('credits-only-banner') }}
          </p>
        </div>

        <div v-if="!hideExternalPurchaseFlows && !isCreditsOnly" class="p-4 bg-white border rounded-xl shadow-sm border-slate-200 dark:bg-slate-800/60 dark:border-white/10">
          <div class="text-sm text-slate-600 dark:text-slate-400">
            {{ t('base') }}
          </div>
          <div class="mt-2 text-2xl font-semibold tabular-nums text-slate-900 dark:text-white">
            {{ formatMonthlyPrice(planUsage ? planUsage.basePrice : currentPlan?.price_m) }}
          </div>
        </div>

        <div v-if="!hideExternalPurchaseFlows && isCreditsOnly" class="p-4 bg-white border rounded-xl shadow-sm border-slate-200 dark:bg-slate-800/60 dark:border-white/10">
          <div class="text-sm text-slate-600 dark:text-slate-400">
            {{ t('credits') }}
          </div>
          <div class="mt-2 text-2xl font-semibold tabular-nums text-slate-900 dark:text-white">
            {{ formatNumberValue(Number(currentOrganization?.credit_available ?? 0), { maximumFractionDigits: 0 }) }}
          </div>
        </div>

        <div v-if="!hideExternalPurchaseFlows" class="p-4 bg-white border rounded-xl shadow-sm border-slate-200 dark:bg-slate-800/60 dark:border-white/10">
          <div class="text-sm text-slate-600 dark:text-slate-400">
            {{ t('credits-used-in-period') }}
          </div>
          <div class="mt-2 text-2xl font-semibold tabular-nums text-slate-900 dark:text-white">
            {{ formatCurrency(planUsage?.totalUsagePrice) }}
          </div>
        </div>

        <div v-if="!hideExternalPurchaseFlows" class="p-4 bg-white border rounded-xl shadow-sm border-slate-200 dark:bg-slate-800/60 dark:border-white/10">
          <div class="text-sm text-slate-600 dark:text-slate-400">
            {{ t('total') }}
          </div>
          <div class="mt-2 text-2xl font-semibold tabular-nums text-slate-900 dark:text-white">
            {{ formatCurrency(isCreditsOnly ? planUsage?.totalUsagePrice : planUsage?.totalPrice) }}
          </div>
        </div>
      </div>

      <!-- Recommended Upgrade Banner (only when needed) -->
      <div
        v-if="shouldShowUpgrade"
        class="flex flex-col gap-4 p-4 border rounded-xl border-azure-500/30 bg-azure-500/5 sm:flex-row sm:items-center sm:justify-between dark:bg-azure-500/10"
      >
        <div class="min-w-0">
          <div class="flex flex-wrap items-center gap-2">
            <span class="px-2 py-0.5 text-[10px] font-semibold uppercase rounded border border-azure-500/40 bg-azure-500/10 text-azure-700 dark:text-azure-200">
              {{ t('recommended') }}
            </span>
            <span class="text-base font-semibold text-slate-900 dark:text-white">
              {{ currentPlanSuggest?.name }}
            </span>
            <span class="text-sm tabular-nums text-slate-600 dark:text-slate-300">
              {{ formatMonthlyPrice(currentPlanSuggest?.price_m) }}
            </span>
          </div>
        </div>
        <a
          :href="resolveRouterHref(router, '/settings/organization/plans')"
          class="d-btn d-btn-primary d-btn-sm shrink-0"
          @click="handleNavigationClick($event, goToPlans)"
        >
          {{ t('plan-upgrade-v2') }}
        </a>
      </div>

      <!-- Credits CTA -->
      <CreditsCta v-if="!hideExternalPurchaseFlows" :credits-only="isCreditsOnly" />

      <!-- Usage Metrics Grid -->
      <div class="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-3">
        <!-- MAU -->
        <div class="flex flex-col justify-between p-5 bg-white border rounded-xl shadow-sm border-slate-200 dark:bg-slate-800/60 dark:border-white/10">
          <div>
            <div class="flex items-baseline justify-between gap-2">
              <div class="text-sm font-medium text-slate-600 dark:text-slate-400">
                {{ t('monthly-active-users') }}
              </div>
              <div class="text-lg font-semibold tabular-nums" :class="usageTextClass(planUsage?.mauPercent)">
                <template v-if="planUsage?.extraMau === null">
                  {{ t('unknown') }}
                </template>
                <template v-else>
                  {{ formatPercentValue(planUsage?.mauPercent) }}%
                </template>
              </div>
            </div>
            <div class="w-full h-1.5 mt-3 overflow-hidden rounded-full bg-slate-100 dark:bg-white/10">
              <div class="h-full transition-[width] duration-300 ease-out rounded-full" :class="usageBarClass(planUsage?.mauPercent, 'bg-azure-500')" :style="{ width: `${Math.min(planUsage?.mauPercent || 0, 100)}%` }" />
            </div>
          </div>
          <div class="mt-4 pt-3 space-y-1.5 text-sm border-t border-slate-100 dark:border-white/5">
            <div class="flex justify-between text-slate-600 dark:text-slate-400">
              <span>{{ t('used-in-period') }}</span>
              <span class="font-medium tabular-nums text-slate-900 dark:text-white">{{ formatNumberValue(planUsage?.totalMau) }}</span>
            </div>
            <div class="flex justify-between text-slate-600 dark:text-slate-400">
              <span>{{ t('included-in-plan') }}</span>
              <span class="tabular-nums">{{ planUsage?.extraMau === null ? t('unknown') : formatNumberValue(planUsage?.currentPlan?.mau) }}</span>
            </div>
          </div>
        </div>

        <!-- Storage -->
        <div class="flex flex-col justify-between p-5 bg-white border rounded-xl shadow-sm border-slate-200 dark:bg-slate-800/60 dark:border-white/10">
          <div>
            <div class="flex items-baseline justify-between gap-2">
              <div class="text-sm font-medium text-slate-600 dark:text-slate-400">
                {{ t('Storage') }}
              </div>
              <div class="text-lg font-semibold tabular-nums" :class="usageTextClass(planUsage?.storagePercent)">
                <template v-if="planUsage?.totalStorage === null">
                  {{ t('unknown') }}
                </template>
                <template v-else>
                  {{ formatPercentValue(planUsage?.storagePercent) }}%
                </template>
              </div>
            </div>
            <div class="w-full h-1.5 mt-3 overflow-hidden rounded-full bg-slate-100 dark:bg-white/10">
              <div class="h-full transition-[width] duration-300 ease-out rounded-full" :class="usageBarClass(planUsage?.storagePercent, 'bg-purple-500')" :style="{ width: `${Math.min(planUsage?.storagePercent || 0, 100)}%` }" />
            </div>
          </div>
          <div class="mt-4 pt-3 space-y-1.5 text-sm border-t border-slate-100 dark:border-white/5">
            <div class="flex justify-between text-slate-600 dark:text-slate-400">
              <span>{{ t('used-in-period') }}</span>
              <span class="font-medium tabular-nums text-slate-900 dark:text-white">{{ planUsage?.totalStorage === null ? t('unknown') : `${formatNumberValue(planUsage?.totalStorage)} ${t('units-gb-hours')}` }}</span>
            </div>
            <div class="flex justify-between text-slate-600 dark:text-slate-400">
              <span>{{ t('included-in-plan') }}</span>
              <span class="tabular-nums">{{ formatNumberValue(planUsage?.includedStorage, { maximumFractionDigits: 0 }) }} {{ t('units-gb-hours') }}</span>
            </div>
          </div>
        </div>

        <!-- Bandwidth: unlimited on every plan, usage stays visible -->
        <div class="flex flex-col justify-between p-5 bg-white border rounded-xl shadow-sm border-slate-200 dark:bg-slate-800/60 dark:border-white/10">
          <div class="flex items-baseline justify-between gap-2">
            <div class="text-sm font-medium text-slate-600 dark:text-slate-400">
              {{ t('Bandwidth') }}
            </div>
            <div class="text-lg font-semibold text-slate-900 dark:text-white">
              {{ t('unlimited') }}
            </div>
          </div>
          <div class="mt-4 pt-3 space-y-1.5 text-sm border-t border-slate-100 dark:border-white/5">
            <div class="flex justify-between text-slate-600 dark:text-slate-400">
              <span>{{ t('used-in-period') }}</span>
              <span class="font-medium tabular-nums text-slate-900 dark:text-white">{{ formatNumberValue(planUsage?.totalBandwidth) }} GB</span>
            </div>
            <div class="flex justify-between text-slate-600 dark:text-slate-400">
              <span>{{ t('included-in-plan') }}</span>
              <span>{{ t('unlimited') }}</span>
            </div>
          </div>
        </div>

        <!-- Build Time -->
        <div class="flex flex-col justify-between p-5 bg-white border rounded-xl shadow-sm border-slate-200 dark:bg-slate-800/60 dark:border-white/10">
          <div>
            <div class="flex items-baseline justify-between gap-2">
              <div class="text-sm font-medium text-slate-600 dark:text-slate-400">
                {{ t('build-time') }}
              </div>
              <div class="text-lg font-semibold tabular-nums" :class="usageTextClass(planUsage?.detailPlanUsage?.build_time_percent)">
                {{ formatPercentValue(planUsage?.detailPlanUsage?.build_time_percent) }}%
              </div>
            </div>
            <div class="w-full h-1.5 mt-3 overflow-hidden rounded-full bg-slate-100 dark:bg-white/10">
              <div class="h-full transition-[width] duration-300 ease-out rounded-full" :class="usageBarClass(planUsage?.detailPlanUsage?.build_time_percent, 'bg-orange-500')" :style="{ width: `${Math.min(planUsage?.detailPlanUsage?.build_time_percent || 0, 100)}%` }" />
            </div>
          </div>
          <div class="mt-4 pt-3 space-y-1.5 text-sm border-t border-slate-100 dark:border-white/5">
            <div class="flex justify-between text-slate-600 dark:text-slate-400">
              <span>{{ t('used-in-period') }}</span>
              <span class="font-medium tabular-nums text-slate-900 dark:text-white">{{ formatBuildTime(planUsage?.totalBuildTime || 0) }}</span>
            </div>
            <div class="flex justify-between text-slate-600 dark:text-slate-400">
              <span>{{ t('included-in-plan') }}</span>
              <span class="tabular-nums">{{ formatBuildTime(planUsage?.currentPlan?.build_time_unit || 0) }}</span>
            </div>
            <p class="pt-1 text-xs text-slate-500 dark:text-slate-400">
              {{ t('build-time-includes-simulators') }}
            </p>
          </div>
        </div>

        <!-- Cloud terminal -->
        <div class="flex flex-col justify-between p-5 bg-white border rounded-xl shadow-sm border-slate-200 dark:bg-slate-800/60 dark:border-white/10">
          <div>
            <div class="flex items-baseline justify-between gap-2">
              <div class="text-sm font-medium text-slate-600 dark:text-slate-400">
                {{ t('terminal-time') }}
              </div>
              <div class="text-lg font-semibold tabular-nums" :class="usageTextClass(planUsage?.terminalTimePercent)">
                <template v-if="planUsage?.totalTerminalTime === null">
                  {{ t('unknown') }}
                </template>
                <template v-else>
                  {{ formatPercentValue(planUsage?.terminalTimePercent) }}%
                </template>
              </div>
            </div>
            <div class="w-full h-1.5 mt-3 overflow-hidden rounded-full bg-slate-100 dark:bg-white/10">
              <div class="h-full transition-[width] duration-300 ease-out rounded-full" :class="usageBarClass(planUsage?.terminalTimePercent, 'bg-teal-500')" :style="{ width: `${Math.min(planUsage?.terminalTimePercent || 0, 100)}%` }" />
            </div>
          </div>
          <div class="mt-4 pt-3 space-y-1.5 text-sm border-t border-slate-100 dark:border-white/5">
            <div class="flex justify-between text-slate-600 dark:text-slate-400">
              <span>{{ t('used-in-period') }}</span>
              <span class="font-medium tabular-nums text-slate-900 dark:text-white">{{ planUsage?.totalTerminalTime === null ? t('unknown') : formatBuildTime(planUsage?.totalTerminalTime || 0) }}</span>
            </div>
            <div class="flex justify-between text-slate-600 dark:text-slate-400">
              <span>{{ t('included-in-plan') }}</span>
              <span class="tabular-nums">{{ formatBuildTime(planUsage?.terminalTimeIncluded || 0) }}</span>
            </div>
            <p class="pt-1 text-xs text-slate-500 dark:text-slate-400">
              {{ t('terminal-time-note') }}
            </p>
          </div>
        </div>

        <!-- Observe events -->
        <div v-if="observeEventsIncluded > 0" class="flex flex-col justify-between p-5 bg-white border rounded-xl shadow-sm border-slate-200 dark:bg-slate-800/60 dark:border-white/10">
          <div class="flex items-baseline justify-between gap-2">
            <div class="text-sm font-medium text-slate-600 dark:text-slate-400">
              {{ t('observe-events') }}
            </div>
            <div class="text-lg font-semibold tabular-nums text-slate-900 dark:text-white">
              {{ formatNumberValue(observeEventsIncluded) }}
            </div>
          </div>
          <div class="mt-4 pt-3 space-y-1.5 text-sm border-t border-slate-100 dark:border-white/5">
            <div class="flex justify-between text-slate-600 dark:text-slate-400">
              <span>{{ t('included-in-plan') }}</span>
              <span class="tabular-nums">{{ formatNumberValue(observeEventsIncluded) }}</span>
            </div>
            <p class="pt-1 text-xs text-slate-500 dark:text-slate-400">
              {{ t('observe-events-counted-daily') }}
            </p>
          </div>
        </div>
      </div>
    </div>

    <!-- Loading State -->
    <PageLoader v-else :label="t('loading')" />

    <!-- Teleport for Detailed Usage Plan Dialog -->
    <Teleport v-if="dialogStore.showDialog && dialogStore.dialogOptions?.title === t('detailed-usage-plan')" defer to="#dialog-v2-content">
      <div class="space-y-4">
        <div class="text-sm">
          <div class="mb-2 font-medium text-gray-900 dark:text-white">
            {{ t('billing-cycle') }} {{ planUsage?.cycle.subscription_anchor_start }} {{ t('to') }} {{ planUsage?.cycle.subscription_anchor_end }}
          </div>

          <div class="mb-3 font-medium text-gray-900 dark:text-white">
            {{ t('your-usage') }}
          </div>

          <div class="space-y-2 text-gray-600 dark:text-gray-400">
            <div class="flex justify-between">
              <span>{{ t('mau-usage') }}</span>
              <span class="font-medium">{{ planUsage?.extraMau === null ? t('unknown') : `${formatPercentValue(planUsage?.mauPercent)}%` }}</span>
            </div>
            <div class="flex justify-between">
              <span>{{ t('bandwidth-usage') }}</span>
              <span class="font-medium">{{ t('unlimited') }}</span>
            </div>
            <div class="flex justify-between">
              <span>{{ t('storage-usage') }}</span>
              <span class="font-medium">{{ planUsage?.totalStorage === null ? t('unknown') : `${formatPercentValue(planUsage?.storagePercent)}%` }}</span>
            </div>
            <div class="flex justify-between">
              <span>{{ t('build-time-usage') }}</span>
              <span class="font-medium">{{ formatPercentValue(planUsage?.detailPlanUsage?.build_time_percent) }}%</span>
            </div>
          </div>

          <div class="pt-3 mt-4 text-xs text-gray-500 whitespace-pre-line border-t border-gray-200 dark:text-gray-400 dark:border-gray-600">
            {{ lastRunDate() }} {{ nextRunDate() }}
          </div>
        </div>
      </div>
    </Teleport>
  </div>
</template>

<route lang="yaml">
meta:
  layout: settings
        </route>
