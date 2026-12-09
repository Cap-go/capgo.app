<script setup lang="ts">
import type { CreditPricedMetricType, CreditPricingStep } from '~/services/creditPricing'
import type { Database } from '~/types/database.types'
import { storeToRefs } from 'pinia'
import { computed, nextTick, onMounted, onUnmounted, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { useRoute, useRouter } from 'vue-router'
import { toast } from 'vue-sonner'
import ArchiveBoxIcon from '~icons/heroicons/archive-box'
import BanknotesIcon from '~icons/heroicons/banknotes'
import ChevronDownIcon from '~icons/heroicons/chevron-down'
import CommandLineIcon from '~icons/heroicons/command-line'
import ScaleIcon from '~icons/heroicons/scale'
import UserGroupIcon from '~icons/heroicons/user-group'
import CardFormModal from '~/components/billing/CardFormModal.vue'
import EmbeddedCheckoutModal from '~/components/billing/EmbeddedCheckoutModal.vue'
import TrialPlanOfferModal from '~/components/billing/TrialPlanOfferModal.vue'
import CreditsOnlyTip from '~/components/CreditsOnlyTip.vue'
import FormField from '~/components/forms/FormField.vue'
import PageHeader from '~/components/PageHeader.vue'
import RbacPermissionOnlyModal from '~/components/RbacPermissionOnlyModal.vue'
import { getCreditPricingSteps, useConsole } from '~/services/console'
import { creditPricedMetrics, creditPricingMetricOrder, formatCreditPricingPrice, formatCreditPricingTierLabel } from '~/services/creditPricing'
import { formatLocalDate } from '~/services/date'
import { formatNumber, formatNumberValue } from '~/services/formatLocale'
import { isNativeAppStoreContext } from '~/services/nativeCompliance'
import { checkPermissions } from '~/services/permissions'
import { completeCreditTopUp, getCreditAutoTopUp, getCreditQuote, saveCreditAutoTopUp, startCreditTopUp } from '~/services/stripe'
import { useDisplayStore } from '~/stores/display'
import { useOrganizationStore } from '~/stores/organization'
import { rules, validateField } from '~/utils/formValidation'
import { isCreditsOnlyOrg } from '~/utils/organizationBilling'

interface UsageCreditLedgerRow {
  id: number
  org_id: string
  transaction_type: Database['public']['Enums']['credit_transaction_type']
  amount: number
  balance_after: number | null
  occurred_at: string
  description: string | null
  source_ref: Record<string, any> | null
  overage_event_id: string | null
  metric: Database['public']['Enums']['credit_metric_type'] | null
  overage_amount: number | null
  billing_cycle_start: string | null
  billing_cycle_end: string | null
  grant_allocations: any | null
  details: any | null
}

interface DailyLedgerRow {
  dateKey: string
  dateLabel: string
  transactionCount: number
  amountTotal: number
  positiveTotal: number
  negativeTotal: number
  latestBalance: number | null
  typeCounts: Record<Database['public']['Enums']['credit_transaction_type'], number>
  grantsTotal: number
  grantsCount: number
  deductionsTotal: number
  deductionsCount: number
  deductionsByMetric: Partial<Record<Database['public']['Enums']['credit_metric_type'], { total: number, count: number }>>
}

const router = useRouter()
const route = useRoute()
const { t } = useI18n()
const capgo = useConsole()
const organizationStore = useOrganizationStore()
const { currentOrganization } = storeToRefs(organizationStore)
const isCreditsOnly = computed(() => isCreditsOnlyOrg(currentOrganization.value))
const displayStore = useDisplayStore()
const isMobile = isNativeAppStoreContext()

// Modal state for insufficient billing access
const showAdminModal = ref(false)
const adminModalPermission = ref<'org.read_billing' | 'org.update_billing'>('org.update_billing')
const hasReadBillingAccess = ref(false)
let updateBillingFocusEl: HTMLElement | null = null

const transactions = ref<UsageCreditLedgerRow[]>([])
const pricingSteps = ref<CreditPricingStep[]>([])
const isLoadingTransactions = ref(false)
const loadError = ref<string | null>(null)
const creditQuote = ref<{ currency: string, unitPrice: number } | null>(null)
const creditQuoteFailed = ref(false)
const isStartingCheckout = ref(false)
const embeddedCheckout = ref<{ clientSecret: string, publishableKey: string, sessionId: string } | null>(null)
const showCardModal = ref(false)
const showTrialPlanOffer = ref(false)
const isCompletingTopUp = ref(false)
const isProcessingCheckout = computed(() => isStartingCheckout.value || isCompletingTopUp.value)
const currentPage = ref(1)
const pageSize = 5
// The ledger loads newest-first in batches of whole days instead of the full history.
const LEDGER_BATCH_ROWS = 500
const hasMoreTransactions = ref(false)
const isLoadingMoreTransactions = ref(false)
const CREDIT_PRICING_HASH = '#credit-pricing'
const isCreditPricingOpen = ref(route.hash === CREDIT_PRICING_HASH)
const DEFAULT_TOP_UP_QUANTITY = 100
const QUICK_TOP_UP_OPTIONS = [50, 500, 5000] as const
// `type="number"` v-model yields numbers (or '' when empty), so keep both shapes.
const topUpQuantityInput = ref<string | number>(String(DEFAULT_TOP_UP_QUANTITY))
const topUpQuantity = computed(() => {
  const parsed = Number.parseInt(String(topUpQuantityInput.value), 10)
  if (Number.isNaN(parsed) || parsed <= 0)
    return null
  return parsed
})
const isTopUpQuantityValid = computed(() => topUpQuantity.value !== null)
const topUpQuantityValue = computed(() => topUpQuantity.value ?? 0)

const MIN_AUTO_TOP_UP = 10
const autoTopUpEnabled = ref(false)
const autoTopUpThresholdInput = ref<string | number>(String(MIN_AUTO_TOP_UP))
const autoTopUpHasCard = ref(false)
const isLoadingAutoTopUp = ref(false)
const isSavingAutoTopUp = ref(false)
const autoTopUpLoadFailed = ref(false)
let autoTopUpPersistQueue = Promise.resolve()
let autoTopUpLoadSeq = 0
let confirmedAutoTopUpThreshold = MIN_AUTO_TOP_UP
const autoTopUpMonthlyLimitInput = ref<string | number>('0')
const autoTopUpMonthlyTotal = ref<number | null>(null)
const confirmedAutoTopUpMonthlyLimit = ref(0)
const isAutoTopUpBusy = computed(() => isLoadingAutoTopUp.value || isSavingAutoTopUp.value || autoTopUpLoadFailed.value)
const isAutoTopUpControlsDisabled = computed(() => isAutoTopUpBusy.value || !creditQuote.value)
const isAutoTopUpToggleDisabled = computed(() => isAutoTopUpBusy.value || (!creditQuote.value && !autoTopUpEnabled.value))
const autoTopUpThreshold = computed(() => {
  const parsed = Number.parseInt(String(autoTopUpThresholdInput.value), 10)
  if (Number.isNaN(parsed))
    return null
  return parsed
})
const isAutoTopUpThresholdValid = computed(() => autoTopUpThreshold.value !== null && autoTopUpThreshold.value >= MIN_AUTO_TOP_UP)
const autoTopUpMonthlyLimit = computed(() => {
  const parsed = Number.parseInt(String(autoTopUpMonthlyLimitInput.value), 10)
  if (Number.isNaN(parsed))
    return null
  return parsed
})
const topUpQuantityErrors = computed(() => validateField(topUpQuantityInput.value, [
  rules.required(t('credits-top-up-quantity-label')),
  rules.min(t('credits-top-up-quantity-label'), 1),
]))
const autoTopUpThresholdErrors = computed(() => validateField(autoTopUpThresholdInput.value, [
  rules.required(t('credits-auto-top-up-threshold-label')),
  rules.min(t('credits-auto-top-up-threshold-label'), MIN_AUTO_TOP_UP),
]))
const autoTopUpMonthlyLimitErrors = computed(() => validateField(autoTopUpMonthlyLimitInput.value, [
  rules.required(t('credits-auto-top-up-monthly-limit-label')),
  rules.min(t('credits-auto-top-up-monthly-limit-label'), 0),
]))
// 0 means no limit; otherwise the limit must allow at least one top-up.
const isAutoTopUpMonthlyLimitValid = computed(() => {
  const limit = autoTopUpMonthlyLimit.value
  if (limit === null || limit < 0)
    return false
  return limit === 0 || (autoTopUpThreshold.value !== null && limit >= autoTopUpThreshold.value)
})
const isAutoTopUpMonthlyLimitReached = computed(() => {
  const limit = confirmedAutoTopUpMonthlyLimit.value
  const total = autoTopUpMonthlyTotal.value
  return !isLoadingAutoTopUp.value && autoTopUpEnabled.value && limit > 0 && total !== null && total + confirmedAutoTopUpThreshold > limit
})

const creditTotal = computed(() => Number(currentOrganization.value?.credit_total ?? 0))
const creditAvailable = computed(() => Number(currentOrganization.value?.credit_available ?? 0))
const creditUsed = computed(() => Math.max(creditTotal.value - creditAvailable.value, 0))
const creditUsagePercent = computed(() => {
  if (creditTotal.value <= 0)
    return 0
  return Math.min(100, Math.round((creditUsed.value / creditTotal.value) * 100))
})
const creditNextExpiration = computed(() => {
  const expiresAt = currentOrganization.value?.credit_next_expiration
  return expiresAt ? formatLocalDate(expiresAt) || null : null
})
const hasCreditSummary = computed(() => creditTotal.value > 0 || creditAvailable.value > 0)

const creditUsedValue = computed(() => creditUsed.value)
const creditsAvailableValue = computed(() => creditAvailable.value)

// Bandwidth is unlimited on every plan, so it has no pricing section.
const creditPricingSectionsMeta: Record<CreditPricedMetricType, {
  icon: typeof UserGroupIcon
  titleKey: string
  subtitleKey: string
  accentClass: string
}> = {
  mau: {
    icon: UserGroupIcon,
    titleKey: 'credits-pricing-mau-title',
    subtitleKey: 'credits-pricing-mau-subtitle',
    accentClass: 'bg-blue-100 text-blue-600 dark:bg-blue-900/40 dark:text-blue-300',
  },
  storage: {
    icon: ArchiveBoxIcon,
    titleKey: 'credits-pricing-storage-title',
    subtitleKey: 'credits-pricing-storage-subtitle',
    accentClass: 'bg-purple-100 text-purple-600 dark:bg-purple-900/40 dark:text-purple-300',
  },
  build_time: {
    icon: ScaleIcon,
    titleKey: 'credits-pricing-build-title',
    subtitleKey: 'credits-pricing-build-subtitle',
    accentClass: 'bg-sky-100 text-sky-600 dark:bg-sky-900/40 dark:text-sky-300',
  },
  terminal_time: {
    icon: CommandLineIcon,
    titleKey: 'credits-pricing-terminal-title',
    subtitleKey: 'credits-pricing-terminal-subtitle',
    accentClass: 'bg-teal-100 text-teal-600 dark:bg-teal-900/40 dark:text-teal-300',
  },
}

const creditPricingSections = computed(() =>
  creditPricedMetrics.flatMap((metric) => {
    const meta = creditPricingSectionsMeta[metric]
    const tiers = pricingSteps.value
      .filter(step => step.type === metric)
      .map(step => ({
        label: formatCreditPricingTierLabel(step, t),
        price: creditQuote.value ? formatCreditPricingPrice(metric, step.price_per_unit * creditQuote.value.unitPrice, t, step.unit_factor, creditQuote.value.currency) : '—',
      }))

    if (!tiers.length)
      return []

    return [{
      icon: meta.icon,
      accentClass: meta.accentClass,
      title: t(meta.titleKey),
      subtitle: t(meta.subtitleKey),
      tiers,
    }]
  }),
)

const creditPricingFootnote = computed(() => t('credits-pricing-footnote'))
const creditPricingDisclaimer = computed(() => t('credits-pricing-disclaimer'))

function formatCredits(value: number) {
  return formatNumberValue(value, { minimumFractionDigits: 2, maximumFractionDigits: 2 })
}

function formatCurrency(value: number) {
  return creditQuote.value ? formatNumber(value * creditQuote.value.unitPrice, { style: 'currency', currency: creditQuote.value.currency.toUpperCase() }) : '—'
}

function formatMetricAmount(metric: Database['public']['Enums']['credit_metric_type'], value: number) {
  // Apply ceil to round up the metric value
  const ceiledValue = Math.ceil(value)
  switch (metric) {
    case 'mau':
      return `${formatNumberValue(ceiledValue, { maximumFractionDigits: 0 })} ${t('users')}`
    case 'bandwidth':
    case 'storage': {
      // Convert bytes to GiB (1 GiB = 1073741824 bytes) and round up to match pricing
      const gib = Math.ceil(ceiledValue / 1073741824)
      return `${formatNumberValue(gib, { maximumFractionDigits: 0 })} GiB`
    }
    case 'build_time':
    case 'terminal_time': {
      // ceiledValue is in seconds: computeUsageFromCredits inverts the SQL pricing
      // formula (credits = ceil(seconds / unit_factor) * price_per_unit) where
      // unit_factor = 60, so the inverse hands back raw seconds. Convert to hours
      // when >= 1h, otherwise show whole minutes (rounded up to match billing).
      if (ceiledValue >= 3600) {
        const hours = formatNumberValue(ceiledValue / 3600, { minimumFractionDigits: 1, maximumFractionDigits: 1 })
        return t('x-hours-short', { hours })
      }
      const minutes = formatNumberValue(Math.ceil(ceiledValue / 60), { maximumFractionDigits: 0 })
      return t('minutes-short', { minutes })
    }
    default:
      return formatNumberValue(ceiledValue, { maximumFractionDigits: 2 })
  }
}

function selectTopUpQuantity(amount: number) {
  topUpQuantityInput.value = String(amount)
}

function transactionLabel(type: Database['public']['Enums']['credit_transaction_type']) {
  switch (type) {
    case 'grant':
      return t('credit-transaction-grant')
    case 'purchase':
      return t('credit-transaction-purchase')
    case 'manual_grant':
      return t('credit-transaction-manual_grant')
    case 'deduction':
      return t('credit-transaction-deduction')
    case 'expiry':
      return t('credit-transaction-expiry')
    case 'refund':
      return t('credit-transaction-refund')
    default:
      return type
  }
}

function metricLabel(metric: Database['public']['Enums']['credit_metric_type']) {
  switch (metric) {
    case 'mau':
      return 'MAU'
    case 'bandwidth':
      return t('Bandwidth') || 'Bandwidth'
    case 'storage':
      return t('Storage') || 'Storage'
    case 'build_time':
      return t('build-time') || 'Build time'
    case 'terminal_time':
      return t('terminal-time') || 'Cloud terminal'
    default:
      return metric
  }
}

function summarizeTypes(typeCounts: Record<Database['public']['Enums']['credit_transaction_type'], number>) {
  const entries = Object.entries(typeCounts)
    .filter(([, count]) => count > 0)
    .sort((a, b) => b[1] - a[1])
    .map(([type, count]) => `${transactionLabel(type as Database['public']['Enums']['credit_transaction_type'])} ×${formatNumberValue(count)}`)
  return entries.join(' • ') || '—'
}

const dailyTransactions = computed<DailyLedgerRow[]>(() => {
  const groups = new Map<string, DailyLedgerRow>()
  for (const tx of transactions.value) {
    const dateKey = tx.occurred_at.slice(0, 10)
    const dateLabel = formatLocalDate(tx.occurred_at) || dateKey
    const existing = groups.get(dateKey)
    if (!existing) {
      const initial: DailyLedgerRow = {
        dateKey,
        dateLabel,
        transactionCount: 1,
        amountTotal: tx.amount ?? 0,
        positiveTotal: Math.max(tx.amount, 0),
        negativeTotal: Math.min(tx.amount, 0),
        latestBalance: tx.balance_after,
        typeCounts: {
          grant: 0,
          purchase: 0,
          manual_grant: 0,
          deduction: 0,
          expiry: 0,
          refund: 0,
        },
        grantsTotal: Math.max(tx.amount, 0),
        grantsCount: tx.amount >= 0 ? 1 : 0,
        deductionsTotal: Math.min(tx.amount, 0),
        deductionsCount: tx.amount < 0 ? 1 : 0,
        deductionsByMetric: {},
      }

      initial.typeCounts[tx.transaction_type as Database['public']['Enums']['credit_transaction_type']] = (initial.typeCounts[tx.transaction_type as Database['public']['Enums']['credit_transaction_type']] ?? 0) + 1
      if (tx.transaction_type === 'deduction' && tx.metric) {
        initial.deductionsByMetric[tx.metric as Database['public']['Enums']['credit_metric_type']] = {
          total: tx.amount,
          count: 1,
        }
      }
      groups.set(dateKey, initial)
    }
    else {
      existing.transactionCount += 1
      existing.amountTotal += tx.amount ?? 0
      if (tx.amount >= 0) {
        existing.positiveTotal += tx.amount
        existing.grantsTotal += tx.amount
        existing.grantsCount += 1
      }
      else {
        existing.negativeTotal += tx.amount
        existing.deductionsTotal += tx.amount
        existing.deductionsCount += 1
        if (tx.transaction_type === 'deduction' && tx.metric) {
          const metricEntry = existing.deductionsByMetric[tx.metric as Database['public']['Enums']['credit_metric_type']] ?? { total: 0, count: 0 }
          metricEntry.total += tx.amount
          metricEntry.count += 1
          existing.deductionsByMetric[tx.metric as Database['public']['Enums']['credit_metric_type']] = metricEntry
        }
      }
      if (existing.latestBalance === null)
        existing.latestBalance = tx.balance_after
      existing.typeCounts[tx.transaction_type as Database['public']['Enums']['credit_transaction_type']] = (existing.typeCounts[tx.transaction_type as Database['public']['Enums']['credit_transaction_type']] ?? 0) + 1
    }
  }
  return Array.from(groups.values()).sort((a, b) => b.dateKey.localeCompare(a.dateKey))
})

const totalPages = computed(() => Math.max(1, Math.ceil(dailyTransactions.value.length / pageSize)))

const paginatedDailyTransactions = computed(() => {
  const start = (currentPage.value - 1) * pageSize
  const end = start + pageSize
  return dailyTransactions.value.slice(start, end)
})

// Compute estimated usage from credits consumed using first-tier pricing
// This is an approximation since actual pricing is tiered, but gives a reasonable estimate
function computeUsageFromCredits(metric: Database['public']['Enums']['credit_metric_type'], credits: number): number {
  // Find first-tier pricing for this metric (lowest step_min)
  const step = pricingSteps.value.find(s => s.type === metric)
  if (!step || step.price_per_unit <= 0)
    return 0

  // credits is negative for deductions, so we use Math.abs
  // Formula: usage = (credits / price_per_unit) * unit_factor
  return (Math.abs(credits) / step.price_per_unit) * step.unit_factor
}

function metricsWithData(day: DailyLedgerRow) {
  const entries = Object.entries(day.deductionsByMetric || {})
    .filter(([, info]) => info && info.count > 0)
    .map(([metric, info]) => ({
      metric: metric as Database['public']['Enums']['credit_metric_type'],
      data: info!,
    }))

  // Keep preferred order, then fall back to original
  return entries.sort((a, b) => {
    const aIdx = creditPricingMetricOrder.indexOf(a.metric)
    const bIdx = creditPricingMetricOrder.indexOf(b.metric)
    if (aIdx === -1 && bIdx === -1)
      return a.metric.localeCompare(b.metric)
    if (aIdx === -1)
      return 1
    if (bIdx === -1)
      return -1
    return aIdx - bIdx
  })
}

/**
 * One newest-first batch of ledger rows older than `before`. When more rows exist,
 * the oldest (possibly partial) day is held back so every shown day is complete;
 * the next batch starts below the oldest kept row and fetches that day in full.
 */
async function fetchLedgerBatch(orgId: string, before?: string) {
  let query = capgo
    .from('usage_credit_ledger')
    .select('*')
    .eq('org_id', orgId)
    .order('occurred_at', { ascending: false })
    .limit(LEDGER_BATCH_ROWS + 1)
  if (before)
    query = query.lt('occurred_at', before)
  const { data, error } = await query
  if (error)
    return { rows: [] as UsageCreditLedgerRow[], hasMore: false, error }
  const rows = (data ?? []) as UsageCreditLedgerRow[]
  if (rows.length <= LEDGER_BATCH_ROWS)
    return { rows, hasMore: false, error: null }
  const batch = rows.slice(0, LEDGER_BATCH_ROWS)
  const oldestDay = batch[batch.length - 1].occurred_at.slice(0, 10)
  const completeDays = batch.filter(row => row.occurred_at.slice(0, 10) !== oldestDay)
  // A single day larger than a batch is shown as loaded rather than never progressing.
  return { rows: completeDays.length ? completeDays : batch, hasMore: true, error: null }
}

async function loadTransactions() {
  const orgId = currentOrganization.value?.gid
  if (!orgId) {
    transactions.value = []
    hasMoreTransactions.value = false
    return
  }

  isLoadingTransactions.value = true
  loadError.value = null

  const { rows, hasMore, error } = await fetchLedgerBatch(orgId)

  if (error) {
    console.error('Failed to load usage credit ledger entries', error)
    loadError.value = error.message
    transactions.value = []
    hasMoreTransactions.value = false
  }
  else {
    transactions.value = rows
    hasMoreTransactions.value = hasMore
    currentPage.value = 1
  }

  isLoadingTransactions.value = false
}

async function loadMoreTransactions() {
  const orgId = currentOrganization.value?.gid
  const oldest = transactions.value[transactions.value.length - 1]?.occurred_at
  if (!orgId || !oldest || isLoadingMoreTransactions.value)
    return
  isLoadingMoreTransactions.value = true
  const { rows, hasMore, error } = await fetchLedgerBatch(orgId, oldest)
  isLoadingMoreTransactions.value = false
  if (error) {
    console.error('Failed to load older usage credit ledger entries', error)
    toast.error(error.message)
    return
  }
  transactions.value = [...transactions.value, ...rows]
  hasMoreTransactions.value = hasMore
}

async function goToNextLedgerPage() {
  if (currentPage.value >= totalPages.value && hasMoreTransactions.value)
    await loadMoreTransactions()
  currentPage.value = Math.min(totalPages.value, currentPage.value + 1)
}

async function loadCreditQuote() {
  const orgId = currentOrganization.value?.gid
  creditQuote.value = null
  creditQuoteFailed.value = false
  if (!orgId)
    return
  try {
    const quote = await getCreditQuote(orgId)
    if (currentOrganization.value?.gid === orgId)
      creditQuote.value = quote
  }
  catch {
    if (currentOrganization.value?.gid === orgId)
      creditQuoteFailed.value = true
  }
}

async function loadPricingSteps() {
  pricingSteps.value = await getCreditPricingSteps(currentOrganization.value?.gid)
}

function applyAutoTopUpSettings(settings: { enabled?: boolean | null, threshold?: number | null, hasPaymentMethod?: boolean | null, monthlyLimit?: number | null, monthlyTotal?: number | null }) {
  const threshold = Math.max(MIN_AUTO_TOP_UP, Math.floor(Number(settings?.threshold ?? MIN_AUTO_TOP_UP)))
  const monthlyLimit = Math.max(0, Math.floor(Number(settings?.monthlyLimit ?? 0)))
  confirmedAutoTopUpThreshold = threshold
  confirmedAutoTopUpMonthlyLimit.value = monthlyLimit
  autoTopUpMonthlyLimitInput.value = String(monthlyLimit)
  autoTopUpMonthlyTotal.value = settings?.monthlyTotal == null ? null : Number(settings.monthlyTotal)
  autoTopUpEnabled.value = Boolean(settings?.enabled)
  autoTopUpThresholdInput.value = String(threshold)
  autoTopUpHasCard.value = Boolean(settings?.hasPaymentMethod)
}

function resolveAutoTopUpThresholdForSave(useInput: boolean): number | null {
  if (useInput) {
    if (!isAutoTopUpThresholdValid.value || autoTopUpThreshold.value === null)
      return null
    return autoTopUpThreshold.value
  }
  return confirmedAutoTopUpThreshold
}

function resolveAutoTopUpMonthlyLimitForSave(useInput: boolean): number | null {
  if (useInput) {
    if (!isAutoTopUpMonthlyLimitValid.value || autoTopUpMonthlyLimit.value === null)
      return null
    return autoTopUpMonthlyLimit.value
  }
  return confirmedAutoTopUpMonthlyLimit.value
}

async function loadAutoTopUpSettings() {
  const orgId = currentOrganization.value?.gid
  // Never show the previous organization's monthly usage while the new one loads.
  autoTopUpMonthlyTotal.value = null
  if (!orgId) {
    autoTopUpEnabled.value = false
    autoTopUpHasCard.value = false
    autoTopUpLoadFailed.value = false
    return
  }
  isLoadingAutoTopUp.value = true
  autoTopUpLoadFailed.value = false
  autoTopUpLoadSeq += 1
  const loadSeq = autoTopUpLoadSeq
  try {
    const settings = await getCreditAutoTopUp(orgId)
    if (currentOrganization.value?.gid !== orgId || loadSeq !== autoTopUpLoadSeq)
      return
    applyAutoTopUpSettings(settings ?? {})
    autoTopUpLoadFailed.value = false
  }
  catch (error) {
    console.error('Failed to load auto top-up settings', error)
    if (currentOrganization.value?.gid === orgId && loadSeq === autoTopUpLoadSeq) {
      autoTopUpLoadFailed.value = true
      autoTopUpEnabled.value = false
      autoTopUpHasCard.value = false
      autoTopUpThresholdInput.value = String(MIN_AUTO_TOP_UP)
      confirmedAutoTopUpThreshold = MIN_AUTO_TOP_UP
      autoTopUpMonthlyLimitInput.value = '0'
      confirmedAutoTopUpMonthlyLimit.value = 0
      autoTopUpMonthlyTotal.value = null
    }
  }
  finally {
    if (loadSeq === autoTopUpLoadSeq)
      isLoadingAutoTopUp.value = false
  }
}

async function persistAutoTopUpSettings(enabled: boolean, revertEnabledTo: boolean = !enabled, useInputs: boolean = enabled) {
  const orgId = currentOrganization.value?.gid
  if (!orgId)
    return
  const run = () => persistAutoTopUpSettingsNow(orgId, enabled, revertEnabledTo, useInputs)
  const pending = autoTopUpPersistQueue.then(run, run)
  autoTopUpPersistQueue = pending.then(() => undefined, () => undefined)
  await pending
}

async function persistAutoTopUpSettingsNow(orgId: string, enabled: boolean, revertEnabledTo: boolean, useInputs: boolean) {
  if (currentOrganization.value?.gid !== orgId)
    return
  if (!(await ensureUpdateBillingAccess())) {
    if (currentOrganization.value?.gid === orgId)
      autoTopUpEnabled.value = revertEnabledTo
    return
  }
  if (currentOrganization.value?.gid !== orgId)
    return
  const thresholdToSave = resolveAutoTopUpThresholdForSave(useInputs)
  if (thresholdToSave === null) {
    toast.error(t('credits-auto-top-up-threshold-invalid'))
    autoTopUpEnabled.value = revertEnabledTo
    return
  }
  const monthlyLimitToSave = resolveAutoTopUpMonthlyLimitForSave(useInputs)
  if (monthlyLimitToSave === null) {
    toast.error(t('credits-auto-top-up-monthly-limit-invalid'))
    autoTopUpEnabled.value = revertEnabledTo
    return
  }
  if (enabled && !autoTopUpHasCard.value) {
    toast.error(t('credits-auto-top-up-no-card'))
    autoTopUpEnabled.value = false
    return
  }
  isSavingAutoTopUp.value = true
  autoTopUpLoadSeq += 1
  const saveSeq = autoTopUpLoadSeq
  try {
    const settings = await saveCreditAutoTopUp(orgId, enabled, thresholdToSave, monthlyLimitToSave)
    if (currentOrganization.value?.gid !== orgId || saveSeq !== autoTopUpLoadSeq)
      return
    applyAutoTopUpSettings(settings ?? { enabled, threshold: thresholdToSave, hasPaymentMethod: autoTopUpHasCard.value, monthlyLimit: monthlyLimitToSave, monthlyTotal: autoTopUpMonthlyTotal.value })
    toast.success(t('credits-auto-top-up-saved'))
  }
  catch (error) {
    console.error('Failed to save auto top-up settings', error)
    if (currentOrganization.value?.gid === orgId && saveSeq === autoTopUpLoadSeq)
      autoTopUpEnabled.value = revertEnabledTo
    toast.error(t('credits-auto-top-up-save-error'))
  }
  finally {
    isSavingAutoTopUp.value = false
  }
}

async function onAutoTopUpToggle(event: Event) {
  const checked = (event.target as HTMLInputElement).checked
  autoTopUpEnabled.value = checked
  await persistAutoTopUpSettings(checked)
}

async function onAutoTopUpFieldBlur() {
  if (autoTopUpEnabled.value) {
    await persistAutoTopUpSettings(true, true)
    return
  }
  // While disabled, save edited values so they survive a reload. Never save over an in-flight load or save.
  if (isAutoTopUpControlsDisabled.value)
    return
  const unchanged = autoTopUpThreshold.value === confirmedAutoTopUpThreshold
    && autoTopUpMonthlyLimit.value === confirmedAutoTopUpMonthlyLimit.value
  if (unchanged)
    return
  if (!isAutoTopUpThresholdValid.value) {
    toast.error(t('credits-auto-top-up-threshold-invalid'))
    return
  }
  if (!isAutoTopUpMonthlyLimitValid.value) {
    toast.error(t('credits-auto-top-up-monthly-limit-invalid'))
    return
  }
  await persistAutoTopUpSettings(false, false, true)
}

async function openCardForm() {
  const orgId = currentOrganization.value?.gid
  if (!orgId)
    return
  if (!(await ensureUpdateBillingAccess()))
    return
  showCardModal.value = true
}

async function onCardSaved() {
  showCardModal.value = false
  // Trial orgs that add a card here are offered to start their plan when the trial ends.
  showTrialPlanOffer.value = !!currentOrganization.value && !currentOrganization.value.paying && (currentOrganization.value.trial_left ?? 0) > 0
  await loadAutoTopUpSettings()
}

// Embedded checkout finished in place: reuse the same completion path as a Stripe redirect.
async function onCreditCheckoutComplete() {
  const session = embeddedCheckout.value
  embeddedCheckout.value = null
  if (!session)
    return
  await router.replace({ query: { ...route.query, creditCheckout: 'success', session_id: session.sessionId } })
  await handleCreditCheckoutReturn()
}

// Page view requires org.read_billing; buy/checkout still requires org.update_billing.
async function ensureReadBillingAccess(expectedOrgId?: string) {
  const orgId = expectedOrgId ?? currentOrganization.value?.gid
  // Hide previous org data immediately while the async permission check runs.
  hasReadBillingAccess.value = false
  if (!orgId)
    return false

  const allowed = await checkPermissions('org.read_billing', { orgId })
  // Ignore stale results if the user switched orgs mid-check.
  if (currentOrganization.value?.gid !== orgId)
    return false

  if (allowed) {
    hasReadBillingAccess.value = true
    if (adminModalPermission.value === 'org.read_billing')
      showAdminModal.value = false
    return true
  }

  adminModalPermission.value = 'org.read_billing'
  showAdminModal.value = true
  return false
}

function dismissUpdateBillingModal() {
  if (adminModalPermission.value !== 'org.update_billing')
    return
  showAdminModal.value = false
  const el = updateBillingFocusEl
  updateBillingFocusEl = null
  void nextTick(() => el?.focus?.())
}

function onEscapeDismiss(event: KeyboardEvent) {
  if (event.key !== 'Escape')
    return
  dismissUpdateBillingModal()
}

async function ensureUpdateBillingAccess() {
  const orgId = currentOrganization.value?.gid
  if (orgId && await checkPermissions('org.update_billing', { orgId }))
    return true
  updateBillingFocusEl = document.activeElement instanceof HTMLElement
    ? document.activeElement
    : null
  adminModalPermission.value = 'org.update_billing'
  showAdminModal.value = true
  return false
}

async function handleBuyCredits() {
  if (isStartingCheckout.value)
    return
  const quantity = topUpQuantity.value
  if (!isTopUpQuantityValid.value || quantity === null) {
    toast.error(t('credits-top-up-quantity-invalid'))
    return
  }
  isStartingCheckout.value = true
  try {
    if (!(await ensureUpdateBillingAccess()))
      return
    const orgId = currentOrganization.value?.gid
    if (!orgId)
      return
    const session = await startCreditTopUp(orgId, quantity)
    if (session.kind === 'embedded')
      embeddedCheckout.value = session
    else if (session.kind === 'hosted')
      globalThis.location.href = session.url
  }
  catch (error) {
    console.error('Failed to initiate credit checkout', error)
    toast.error(t('billing-checkout-error'))
  }
  finally {
    isStartingCheckout.value = false
  }
}

function handleCreditPricingToggle(event: Event) {
  isCreditPricingOpen.value = (event.currentTarget as HTMLDetailsElement).open
}

async function handleCreditCheckoutReturn() {
  if (isCompletingTopUp.value)
    return
  const checkoutStatusRaw = route.query.creditCheckout
  const checkoutStatus = Array.isArray(checkoutStatusRaw) ? checkoutStatusRaw[0] : checkoutStatusRaw
  if (!checkoutStatus) {
    return
  }

  const newQuery = { ...route.query }
  if (checkoutStatus !== 'success') {
    delete newQuery.creditCheckout
    delete newQuery.session_id
    await router.replace({ query: newQuery })
    return
  }
  const sessionIdRaw = route.query.session_id
  const sessionIdParam = Array.isArray(sessionIdRaw) ? sessionIdRaw[0] : sessionIdRaw
  // Stripe may append unexpected query fragments after the session id; keep only the valid prefix.
  const sessionId = typeof sessionIdParam === 'string'
    ? (sessionIdParam.match(/^cs_[\w-]+/)?.[0] ?? null)
    : null
  if (!currentOrganization.value?.gid)
    return

  // Lock before any await so mount + org-switch cannot double-complete the same session.
  isCompletingTopUp.value = true
  try {
    // Completing a Stripe top-up is a billing mutation; require update access.
    if (!(await ensureUpdateBillingAccess())) {
      delete newQuery.creditCheckout
      delete newQuery.session_id
      await router.replace({ query: newQuery })
      return
    }

    await completeCreditTopUp(currentOrganization.value.gid, sessionId)
    toast.success(t('credits-top-up-success'))
    const orgId = currentOrganization.value?.gid
    await organizationStore.fetchOrganizations()
    if (orgId)
      organizationStore.setCurrentOrganization(orgId)
    // Do not load the ledger here: callers with org.update_billing but without
    // org.read_billing must still finalize checkout, then the read gate loads
    // transactions only when allowed.
  }
  catch (error) {
    console.error('Failed to finalize credit top-up', error)
  }
  finally {
    isCompletingTopUp.value = false
    delete newQuery.creditCheckout
    delete newQuery.session_id
    await router.replace({ query: newQuery })
  }
}

watch(() => route.hash, (hash) => {
  if (hash === CREDIT_PRICING_HASH)
    isCreditPricingOpen.value = true
})

function onWindowFocus() {
  if (!hasReadBillingAccess.value || isSavingAutoTopUp.value)
    return
  void loadAutoTopUpSettings()
}

onMounted(async () => {
  if (isMobile) {
    await router.replace('/settings/organization/usage')
    return
  }

  window.addEventListener('keydown', onEscapeDismiss)
  window.addEventListener('focus', onWindowFocus)
  displayStore.NavTitle = t('credits')
  await organizationStore.awaitInitialLoad()
  // Finalize Stripe return before the read gate so update-billing holders can
  // complete a top-up even when they temporarily lack org.read_billing.
  await handleCreditCheckoutReturn()
  if (!(await ensureReadBillingAccess()))
    return
  await Promise.allSettled([loadTransactions(), loadPricingSteps(), loadAutoTopUpSettings(), loadCreditQuote()])
})

onUnmounted(() => {
  window.removeEventListener('keydown', onEscapeDismiss)
  window.removeEventListener('focus', onWindowFocus)
})

watch(() => currentOrganization.value?.gid, async (newOrgId: string | undefined, oldOrgId: string | undefined) => {
  if (isMobile)
    return

  if (!newOrgId || newOrgId === oldOrgId)
    return
  await handleCreditCheckoutReturn()
  if (!(await ensureReadBillingAccess(newOrgId)))
    return
  await Promise.allSettled([loadTransactions(), loadPricingSteps(), loadAutoTopUpSettings(), loadCreditQuote()])
})
</script>

<template>
  <div class="relative space-y-6 px-4 pt-4 pb-8 sm:px-0 md:pt-0">
    <PageHeader :title="t('credits')" />
    <div
      v-if="hasReadBillingAccess"
      class="space-y-8"
      :inert="showAdminModal && adminModalPermission === 'org.update_billing'"
      :class="{ 'blur-sm pointer-events-none select-none': showAdminModal && adminModalPermission === 'org.update_billing' }"
    >
      <div class="grid grid-cols-1 gap-6 xl:grid-cols-2">
        <div class="flex h-full flex-col justify-between rounded-2xl border border-slate-200 bg-white p-6 shadow-sm dark:border-white/10 dark:bg-slate-800/60">
          <div class="flex items-start justify-between gap-4">
            <div>
              <div class="flex items-center gap-2 text-xs font-semibold uppercase tracking-wide text-gray-500 dark:text-gray-400">
                <ScaleIcon class="h-4 w-4" />
                {{ t('credits-balance') }}
              </div>
              <div class="mt-2 text-2xl font-semibold text-gray-900 dark:text-white">
                {{ formatCredits(creditAvailable) }} <span class="font-medium text-gray-900 dark:text-white">/ {{ formatCredits(creditTotal) }}</span>
              </div>
              <p class="text-sm text-gray-500 dark:text-gray-400">
                {{ t('credits-available') }}
              </p>
            </div>
            <div v-if="creditNextExpiration" class="text-right">
              <div class="text-xs font-semibold uppercase tracking-wide text-gray-500 dark:text-gray-400">
                {{ t('credits-next-expiration') }}
              </div>
              <div class="mt-1 text-sm font-medium text-gray-900 dark:text-white">
                {{ creditNextExpiration }}
              </div>
            </div>
          </div>
          <div class="mt-6">
            <div class="mb-2 flex items-center justify-between text-xs text-gray-500 dark:text-gray-400">
              <span>{{ t('credits-used-in-period') }}</span>
              <span class="font-medium text-gray-900 dark:text-white">{{ formatCredits(creditUsed) }}</span>
            </div>
            <div class="h-2 w-full overflow-hidden rounded-full bg-gray-200 dark:bg-gray-700">
              <div
                class="h-full rounded-full bg-gradient-to-r from-emerald-500 to-emerald-600 transition-[width] duration-300 ease-out"
                :style="{ width: `${creditUsagePercent}%` }"
              />
            </div>
            <p v-if="!hasCreditSummary" class="mt-4 text-sm text-gray-500 dark:text-gray-400">
              {{ t('no-credits-available') }}
            </p>
          </div>
        </div>

        <div class="flex h-full flex-col justify-between rounded-2xl border border-slate-200 bg-white p-6 shadow-sm dark:border-white/10 dark:bg-slate-800/60">
          <div>
            <div class="flex items-center gap-2 text-xs font-semibold uppercase tracking-wide text-gray-500 dark:text-gray-400">
              <BanknotesIcon class="h-4 w-4" />
              {{ t('credits-used-dollars') }}
            </div>
            <div class="mt-3 text-3xl font-semibold text-gray-900 dark:text-white">
              {{ formatCurrency(creditUsedValue) }}
            </div>
            <p class="mt-2 text-sm text-gray-500 dark:text-gray-400">
              {{ t('credits-used-dollars-description') }}
            </p>
          </div>
          <div class="mt-6">
            <div class="flex items-center justify-between text-xs text-gray-500 dark:text-gray-400">
              <span>{{ t('credits-available') }}</span>
              <span class="font-medium text-gray-900 dark:text-white">
                {{ formatCurrency(creditsAvailableValue) }}
              </span>
            </div>
          </div>
        </div>
      </div>

      <div class="rounded-3xl border border-blue-500 p-6 text-white shadow-lg">
        <div class="flex flex-col items-start justify-between gap-6 sm:flex-col sm:items-start">
          <div class="max-w-xl">
            <h3 class="text-2xl font-semibold text-gray-900 dark:text-white">
              {{ t('credits-cta-title') }}
            </h3>
            <p class="mt-2 max-w-xl text-sm opacity-90 font-medium text-gray-900 dark:text-white">
              {{ t('credits-cta-description') }}
            </p>
            <CreditsOnlyTip v-if="!isCreditsOnly" class="mt-4" />
          </div>
          <form class="flex w-full flex-col p-3 sm:flex-row sm:items-center sm:justify-between" @submit.prevent="handleBuyCredits">
            <div class="flex w-full flex-col gap-3 sm:max-w-md">
              <div class="flex flex-col gap-3 sm:flex-row sm:items-end">
                <div class="relative w-full sm:flex-1">
                  <FormField
                    v-model="topUpQuantityInput"
                    type="number"
                    name="creditsTopUpQuantity"
                    data-test="credits-top-up-quantity"
                    inputmode="numeric"
                    min="1"
                    step="1"
                    :placeholder="`${DEFAULT_TOP_UP_QUANTITY}`"
                    :label="t('credits-top-up-quantity-label')"
                    :errors="topUpQuantityErrors"
                    validation-visibility="live"
                    outer-class="w-full !mb-0"
                    label-class="text-xs font-semibold uppercase tracking-wide"
                    message-class="text-xs text-rose-200 mt-1"
                  >
                    <template #suffix>
                      {{ t('credits-unit') }}
                    </template>
                  </FormField>
                </div>
                <div class="grid grid-cols-3 gap-2 sm:flex sm:shrink-0 sm:items-end">
                  <button
                    v-for="amount in QUICK_TOP_UP_OPTIONS"
                    :key="amount"
                    type="button"
                    class="d-btn d-btn-sm h-11 min-w-0 sm:min-w-[4.25rem]"
                    :class="topUpQuantity === amount
                      ? 'border border-blue-600 bg-blue-600 text-white hover:border-blue-700 hover:bg-blue-700 dark:border-blue-500 dark:bg-blue-500 dark:hover:border-blue-400 dark:hover:bg-blue-500/90'
                      : 'border border-blue-200 bg-white text-blue-700 hover:border-blue-400 hover:bg-blue-50 dark:border-blue-500/60 dark:bg-gray-900 dark:text-blue-200 dark:hover:border-blue-400 dark:hover:bg-blue-900/40'"
                    @click="selectTopUpQuantity(amount)"
                  >
                    {{ formatCurrency(amount) }}
                  </button>
                </div>
              </div>
              <button
                type="submit"
                data-test="credits-top-up-submit"
                :disabled="isProcessingCheckout || !isTopUpQuantityValid || !creditQuote"
                :class="{ 'opacity-75 pointer-events-none': isProcessingCheckout || !isTopUpQuantityValid || !creditQuote }"
                class="inline-flex w-full justify-center items-center py-2 px-3 bg-gradient-to-r from-blue-600 to-blue-700 hover:from-blue-700 hover:to-blue-800 text-white text-sm font-semibold rounded-lg transition-[box-shadow,translate] duration-200 ease-out shadow-md hover:shadow-lg hover:-translate-y-0.5 active:translate-y-0 disabled:opacity-60 disabled:cursor-not-allowed sm:w-auto"
              >
                <Spinner v-if="isProcessingCheckout" size="w-4 h-4" class="mr-2" color="white" />
                <span>{{ t('buy-credits') }}</span>
              </button>
              <div class="text-xs opacity-90 space-y-1 font-medium text-gray-900 dark:text-white">
                <p v-if="creditQuoteFailed" role="alert">
                  {{ t('credits-currency-error') }} <button type="button" class="underline" @click="loadCreditQuote">
                    {{ t('retry') }}
                  </button>
                </p>
                <p>
                  {{ t('credits-top-up-quantity-help') }}
                  <span v-if="creditQuote">{{ t('credits-billing-currency', { currency: creditQuote.currency.toUpperCase(), price: formatCurrency(1) }) }}</span>
                </p>
                <p v-if="creditQuote" class="font-medium">
                  {{ t('credits-top-up-total-estimate', { amount: formatCurrency(topUpQuantityValue) }) }}
                </p>
              </div>
            </div>
          </form>
        </div>
      </div>

      <div class="rounded-3xl border border-slate-200 bg-white p-6 shadow-sm dark:border-white/10 dark:bg-slate-800/60" data-test="credits-auto-top-up">
        <div class="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
          <div class="max-w-xl">
            <h3 class="text-lg font-semibold text-gray-900 dark:text-white">
              {{ t('credits-auto-top-up-title') }}
            </h3>
            <p class="mt-2 text-sm text-gray-600 dark:text-gray-300">
              {{ t('credits-auto-top-up-description') }}
            </p>
          </div>
          <div class="flex items-center gap-3">
            <label for="credits-auto-top-up-enabled" class="text-sm font-medium text-gray-900 dark:text-white">
              {{ t('credits-auto-top-up-label') }}
            </label>
            <input
              id="credits-auto-top-up-enabled"
              type="checkbox"
              class="d-toggle"
              :checked="autoTopUpEnabled"
              :disabled="isAutoTopUpToggleDisabled"
              :aria-label="t('credits-auto-top-up-label')"
              @change="onAutoTopUpToggle"
            >
          </div>
        </div>
        <div
          v-if="autoTopUpLoadFailed"
          class="mt-4 rounded-lg border border-red-200 bg-red-50 p-4 text-sm text-red-700 dark:border-red-800 dark:bg-red-900/30 dark:text-red-200"
          data-test="credits-auto-top-up-load-error"
        >
          <p>{{ t('credits-auto-top-up-load-error') }}</p>
          <button
            type="button"
            class="d-btn d-btn-sm d-btn-outline mt-3"
            :disabled="isLoadingAutoTopUp"
            @click="loadAutoTopUpSettings"
          >
            {{ t('retry') }}
          </button>
        </div>
        <div class="mt-6 max-w-md">
          <FormField
            id="credits-auto-top-up-threshold"
            v-model="autoTopUpThresholdInput"
            type="number"
            name="creditsAutoTopUpThreshold"
            data-test="credits-auto-top-up-threshold"
            inputmode="numeric"
            min="10"
            step="1"
            :label="t('credits-auto-top-up-threshold-label')"
            :errors="autoTopUpThresholdErrors"
            validation-visibility="live"
            outer-class="w-full !mb-0"
            :disabled="isAutoTopUpControlsDisabled"
            @blur="onAutoTopUpFieldBlur"
          >
            <template #suffix>
              {{ t('credits-unit') }}
            </template>
          </FormField>
          <p class="mt-2 text-xs text-gray-500 dark:text-gray-400">
            {{ t('credits-auto-top-up-min') }}
          </p>
          <FormField
            id="credits-auto-top-up-monthly-limit"
            v-model="autoTopUpMonthlyLimitInput"
            type="number"
            name="creditsAutoTopUpMonthlyLimit"
            data-test="credits-auto-top-up-monthly-limit"
            inputmode="numeric"
            min="0"
            step="1"
            :label="t('credits-auto-top-up-monthly-limit-label')"
            :errors="autoTopUpMonthlyLimitErrors"
            validation-visibility="live"
            outer-class="w-full !mb-0 mt-4"
            :disabled="isAutoTopUpControlsDisabled"
            @blur="onAutoTopUpFieldBlur"
          >
            <template #suffix>
              {{ t('credits-unit') }}
            </template>
          </FormField>
          <p class="mt-2 text-xs text-gray-500 dark:text-gray-400">
            {{ t('credits-auto-top-up-monthly-limit-help') }}
          </p>
          <p
            v-if="!isLoadingAutoTopUp && confirmedAutoTopUpMonthlyLimit > 0 && autoTopUpMonthlyTotal !== null"
            class="mt-1 text-xs text-gray-500 dark:text-gray-400"
            data-test="credits-auto-top-up-monthly-usage"
          >
            {{ t('credits-auto-top-up-monthly-usage', { used: formatCurrency(autoTopUpMonthlyTotal ?? 0), limit: formatCurrency(confirmedAutoTopUpMonthlyLimit) }) }}
          </p>
          <p
            v-if="!isLoadingAutoTopUp && !autoTopUpLoadFailed && confirmedAutoTopUpMonthlyLimit > 0 && autoTopUpMonthlyTotal === null"
            class="mt-1 text-xs text-gray-500 dark:text-gray-400"
            data-test="credits-auto-top-up-monthly-usage-unavailable"
          >
            {{ t('credits-auto-top-up-monthly-usage-unavailable') }}
          </p>
          <p
            v-if="isAutoTopUpMonthlyLimitReached"
            class="mt-2 text-xs font-medium text-amber-700 dark:text-amber-300"
            data-test="credits-auto-top-up-monthly-limit-reached"
          >
            {{ t('credits-auto-top-up-monthly-limit-reached') }}
          </p>
          <button
            v-if="!autoTopUpHasCard"
            type="button"
            class="d-btn d-btn-sm d-btn-outline mt-4"
            @click="openCardForm"
          >
            {{ t('credits-auto-top-up-add-card') }}
          </button>
        </div>
      </div>

      <details id="credit-pricing" class="group rounded-3xl border border-slate-200 bg-white shadow-sm dark:border-white/10 dark:bg-slate-800/60" :open="isCreditPricingOpen" @toggle="handleCreditPricingToggle">
        <summary class="flex w-full cursor-pointer items-center justify-between gap-4 p-6 text-left [&::-webkit-details-marker]:hidden">
          <div>
            <h2 class="text-2xl font-semibold text-gray-900 dark:text-white">
              {{ t('credits-pricing-title') }}
            </h2>
            <p class="mt-2 text-sm text-gray-600 dark:text-gray-300">
              {{ t('credits-pricing-description') }}
            </p>
          </div>
          <div class="flex h-10 w-10 items-center justify-center rounded-full bg-blue-50 text-blue-700 transition-transform duration-200 dark:bg-blue-900/40 dark:text-blue-200">
            <ChevronDownIcon class="h-5 w-5 transition-transform duration-200 group-open:rotate-180" />
          </div>
        </summary>
        <div class="space-y-8 border-t border-gray-200 p-6 lg:p-8 dark:border-gray-700">
          <div class="grid gap-6 md:grid-cols-2 xl:grid-cols-3">
            <div
              v-for="section in creditPricingSections"
              :key="section.title"
              class="flex h-full flex-col rounded-2xl border border-gray-200 bg-gray-50 p-6 shadow-sm dark:border-white/10 dark:bg-white/[0.03]"
            >
              <div class="flex items-start gap-3">
                <div class="flex h-10 w-20 items-center justify-center rounded-full" :class="section.accentClass">
                  <component :is="section.icon" class="h-5 w-5" />
                </div>
                <div>
                  <h3 class="text-lg font-semibold text-gray-900 dark:text-white">
                    {{ section.title }}
                  </h3>
                  <p class="text-sm text-gray-500 dark:text-gray-400">
                    {{ section.subtitle }}
                  </p>
                </div>
              </div>
              <dl class="mt-6 flex-1 space-y-3">
                <div
                  v-for="tier in section.tiers"
                  :key="tier.label"
                  class="flex items-baseline justify-between gap-3 rounded-lg bg-white px-4 py-3 text-sm text-gray-600 shadow-sm dark:bg-gray-900/60 dark:text-gray-300"
                >
                  <dt class="font-medium text-gray-700 dark:text-gray-200">
                    {{ tier.label }}
                  </dt>
                  <dd class="shrink-0 text-right font-semibold text-gray-900 dark:text-white">
                    {{ tier.price }}
                  </dd>
                </div>
              </dl>
            </div>
          </div>
          <div class="space-y-2 text-center text-xs text-gray-500 dark:text-gray-400">
            <p>
              {{ t('credits-pricing-mau-unit-note') }}
            </p>
            <p>
              {{ creditPricingFootnote }}
            </p>
            <p>
              {{ creditPricingDisclaimer }}
            </p>
          </div>
        </div>
      </details>
      <div class="overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm dark:border-white/10 dark:bg-slate-800/60">
        <div class="flex items-center justify-between border-b border-gray-200 px-6 py-4 dark:border-gray-700">
          <h2 class="text-lg font-semibold text-gray-900 dark:text-white">
            {{ t('credits-transactions') }}
          </h2>
        </div>
        <div>
          <div v-if="loadError" class="rounded-lg border border-red-200 bg-red-50 p-4 m-8 text-sm text-red-700 dark:border-red-800 dark:bg-red-900/30 dark:text-red-200">
            {{ t('credits-load-error') }}
          </div>
          <div v-else-if="isLoadingTransactions" class="flex items-center justify-center py-12">
            <Spinner size="w-6 h-6" class="text-blue-500" />
          </div>
          <div v-else-if="transactions.length === 0" class="py-12 text-center text-sm text-gray-500 dark:text-gray-400">
            {{ t('credits-empty-state') }}
          </div>
          <div v-else class="-mx-4 overflow-x-auto sm:mx-0">
            <table class="min-w-full text-sm">
              <thead class="text-[11px] font-semibold tracking-wider uppercase border-y border-slate-200 text-slate-500 bg-slate-50 dark:border-white/10 dark:text-slate-400 dark:bg-white/[0.03]">
                <tr>
                  <th scope="col" class="px-4 py-3">
                    {{ t('credit-transaction-occurred-at') }}
                  </th>
                  <th scope="col" class="px-4 py-3">
                    {{ t('credit-transaction-description') }}
                  </th>
                  <th scope="col" class="px-4 py-3 text-right">
                    {{ t('credit-transaction-amount') }}
                  </th>
                </tr>
              </thead>
              <tbody class="divide-y divide-slate-100 dark:divide-white/5">
                <template v-for="day in paginatedDailyTransactions" :key="day.dateKey">
                  <tr class="bg-slate-50 text-slate-900 dark:bg-white/[0.02] dark:text-white">
                    <td class="px-4 py-3 font-semibold">
                      {{ day.dateLabel }}
                    </td>
                    <td class="px-4 py-3 text-xs text-gray-700 dark:text-gray-200">
                      {{ t('credits-daily-transaction-count', { count: day.transactionCount }) }} • {{ summarizeTypes(day.typeCounts) }}
                    </td>
                    <td class="px-4 py-3 text-right font-semibold text-gray-900 dark:text-white">
                      <div class="text-xs uppercase tracking-wide text-gray-500 dark:text-gray-400">
                        {{ t('credits-daily-balance-label') }}
                      </div>
                      <div>
                        {{ day.latestBalance !== null ? formatCredits(day.latestBalance) : '—' }}
                      </div>
                    </td>
                  </tr>
                  <tr
                    v-if="day.grantsCount > 0"
                    :key="`${day.dateKey}-grants`"
                    class="transition hover:bg-gray-50 dark:hover:bg-gray-700/60"
                  >
                    <td class="whitespace-nowrap px-4 py-3 text-gray-700 dark:text-gray-200">
                      {{ day.dateLabel }}
                    </td>
                    <td class="px-4 py-3 text-gray-700 dark:text-gray-200">
                      <div class="font-semibold text-gray-900 dark:text-white">
                        {{ t('credits-daily-grants-purchases') }}
                      </div>
                    </td>
                    <td
                      class="whitespace-nowrap px-4 py-3 text-right font-semibold text-emerald-600 dark:text-emerald-400"
                    >
                      +{{ formatCredits(day.grantsTotal) }}
                    </td>
                  </tr>
                  <tr
                    v-for="(entry) in metricsWithData(day)"
                    :key="`${day.dateKey}-${entry.metric}`"
                    class="transition hover:bg-gray-50 dark:hover:bg-gray-700/60"
                  >
                    <td class="whitespace-nowrap px-4 py-3 text-gray-700 dark:text-gray-200">
                      {{ day.dateLabel }}
                    </td>
                    <td class="px-4 py-3 text-gray-700 dark:text-gray-200">
                      <div class="font-semibold text-gray-900 dark:text-white">
                        {{ t('credits-daily-deduction-title', { metric: metricLabel(entry.metric) }) }}
                      </div>
                      <div class="text-xs text-gray-500 dark:text-gray-400">
                        {{ t('credits-daily-deduction-count', { count: entry.data?.count ?? 0 }) }}
                        <span v-if="entry.data?.total && pricingSteps.length > 0" class="ml-2 inline-flex items-center rounded-full bg-orange-100 px-2 py-0.5 text-xs font-medium text-orange-700 dark:bg-orange-900/40 dark:text-orange-300">
                          ~{{ formatMetricAmount(entry.metric, computeUsageFromCredits(entry.metric, entry.data.total)) }}
                        </span>
                      </div>
                    </td>
                    <td
                      class="whitespace-nowrap px-4 py-3 text-right font-semibold text-rose-500 dark:text-rose-400"
                    >
                      -{{ formatCredits(Math.abs(entry.data?.total ?? 0)) }}
                    </td>
                  </tr>
                  <tr
                    v-if="day.grantsCount === 0 && metricsWithData(day).length === 0"
                    :key="`${day.dateKey}-empty`"
                    class="transition hover:bg-gray-50 dark:hover:bg-gray-700/60"
                  >
                    <td class="whitespace-nowrap px-4 py-3 text-gray-700 dark:text-gray-200">
                      {{ day.dateLabel }}
                    </td>
                    <td class="px-4 py-3 text-gray-700 dark:text-gray-200">
                      <div class="text-sm text-gray-600 dark:text-gray-300">
                        {{ t('credits-daily-no-activity') }}
                      </div>
                    </td>
                    <td class="whitespace-nowrap px-4 py-3 text-right font-semibold text-gray-700 dark:text-gray-200">
                      0.00
                    </td>
                  </tr>
                </template>
              </tbody>
            </table>
            <div class="mt-4 flex items-center justify-between px-6 py-4 text-sm">
              <span>
                {{ t('credits-pagination-label', { current: currentPage, total: hasMoreTransactions ? `${totalPages}+` : totalPages }) }}
              </span>
              <div class="flex items-center gap-2">
                <button
                  type="button"
                  class="d-btn d-btn-sm"
                  :disabled="currentPage === 1"
                  @click="currentPage = Math.max(1, currentPage - 1)"
                >
                  {{ t('previous') }}
                </button>
                <button
                  type="button"
                  class="d-btn d-btn-sm"
                  :disabled="(currentPage >= totalPages && !hasMoreTransactions) || isLoadingMoreTransactions"
                  @click="goToNextLedgerPage"
                >
                  {{ t('next') }}
                </button>
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
    <!-- Permission modal: read denial is not dismissible; update denial can be closed -->
    <EmbeddedCheckoutModal
      v-if="embeddedCheckout"
      :title="t('billing-credits-checkout-title')"
      :client-secret="embeddedCheckout.clientSecret"
      :publishable-key="embeddedCheckout.publishableKey"
      @close="embeddedCheckout = null"
      @complete="onCreditCheckoutComplete"
    />
    <CardFormModal
      v-if="showCardModal && currentOrganization?.gid"
      :org-id="currentOrganization.gid"
      mode="setup"
      @close="showCardModal = false"
      @saved="onCardSaved"
    />
    <TrialPlanOfferModal
      v-if="showTrialPlanOffer && currentOrganization?.gid"
      :org-id="currentOrganization.gid"
      source="credits"
      @close="showTrialPlanOffer = false"
      @scheduled="showTrialPlanOffer = false"
    />
    <RbacPermissionOnlyModal
      v-if="showAdminModal"
      :title="t('billing-access-required')"
      :permission="adminModalPermission"
      @close="dismissUpdateBillingModal"
    />
  </div>
</template>

<route lang="yaml">
meta:
  layout: settings
</route>
