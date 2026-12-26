<script setup lang="ts">
import type { Plan } from '~/services/console'
import type { CreditPricingStep } from '~/services/creditPricing'
import { storeToRefs } from 'pinia'
import { computed, onBeforeUnmount, ref, watch, watchEffect } from 'vue'
import { useI18n } from 'vue-i18n'
import { useRoute, useRouter } from 'vue-router'
import { toast } from 'vue-sonner'
import CancelPlanModal from '~/components/billing/CancelPlanModal.vue'
import CardFormModal from '~/components/billing/CardFormModal.vue'
import EmbeddedCheckoutModal from '~/components/billing/EmbeddedCheckoutModal.vue'
import ModularAddonsCard from '~/components/billing/ModularAddonsCard.vue'
import CreditsCta from '~/components/CreditsCta.vue'
import CreditsOnlyTip from '~/components/CreditsOnlyTip.vue'
import PageHeader from '~/components/PageHeader.vue'
import RbacPermissionOnlyModal from '~/components/RbacPermissionOnlyModal.vue'
import { invalidateBillingPaidAtCache, useBillingPaidAt } from '~/composables/useBillingPaidAt'
import { activateTrialOnce, confirmTrialQuote, usePlanCheckout } from '~/composables/usePlanCheckout'
import { usePricingModularExperiment } from '~/composables/usePricingModularExperiment'
import IconArrowRight from '~/icons/arrow-right.svg?component'
import IconCheckCircle from '~/icons/check-circle.svg?component'
import IconCheck from '~/icons/check.svg?component'
import { bankTransferBillingCurrency, bankTransferStillAllowed, confirmBankTransfer } from '~/services/bankTransferConfirm'
import { findBillableFallbackOrg as findBillableFallbackOrgFromCandidates } from '~/services/billableFallbackOrg'
import { getCreditPricingSteps, getCurrentPlanNameOrg } from '~/services/console'
import { formatLocalDate } from '~/services/date'
import { ENTERPRISE_MAU_STOPS, formatMau, getOrgExtraMau, quoteEnterpriseScale } from '~/services/enterpriseScale'
import { formatNumberValue, getFormatLocale } from '~/services/formatLocale'
import { isNativeAppStoreContext } from '~/services/nativeCompliance'
import { observeEventsForPlan } from '~/services/observePlanAllowance'
import { organizationBillingKey } from '~/services/organizationWatchKeys'
import { canOfferTrialBankTransfer, requireTrialEligibility, shouldShowExpiredTrialPlansState, shouldShowPlanFailureBanner } from '~/services/paymentRequired'
import { checkPermissions } from '~/services/permissions'
import { formatPlanAmount, usePlanPrices } from '~/services/planPrices'
import { createPlansVisitTracker } from '~/services/plansVisitTracking'
import { getSignupAttributionEventTags } from '~/services/signupAttribution'
import { BankTransferCheckoutError, CheckoutAmountLimitError, formatStripeAmount, getTrialPlan, startSubscriptionCheckout, startTrialWithCard } from '~/services/stripe'
import { openSupport } from '~/services/support'
import { sendEvent } from '~/services/tracking'
import { useDialogV2Store } from '~/stores/dialogv2'
import { useMainStore } from '~/stores/main'
import { useOrganizationStore } from '~/stores/organization'
import { PLAN_CHECKOUT_PARAM, readPlanCheckoutParam } from '~/utils/billingDeepLinks'
import { isCreditsOnlyOrg } from '~/utils/organizationBilling'
import { BANK_TRANSFER_DAYS_UNTIL_DUE, isBankTransferCurrency } from '../../../../backend/functions/shared/bank-transfer'

const { t } = useI18n()
const mainStore = useMainStore()
const displayStore = useDisplayStore()
displayStore.NavTitle = t('plans')

// const isUsageLoading = ref(false)
const initialLoad = ref(false)
const thankYouPage = ref(false)
const route = useRoute()
const router = useRouter()
const plansVisitTracker = createPlansVisitTracker()
const main = useMainStore()
const organizationStore = useOrganizationStore()
const dialogStore = useDialogV2Store()
const isMobile = isNativeAppStoreContext()
const {
  canShowModularAddons,
  flagsReady: modularFlagsReady,
  variant: modularVariant,
  variantSource: modularVariantSource,
  trackExposure: trackModularExposure,
} = usePricingModularExperiment()

// Modal state for non-admin access
const showAdminModal = ref(false)
const showCancelModal = ref(false)
const embeddedCheckout = ref<{ clientSecret: string, publishableKey: string, planName: string } | null>(null)
const trialCardCheckout = ref<{
  orgId: string
  planName: string
  productId: string
  interval: 'month' | 'year'
  currency: string
  standardPrice: boolean
  priceLabel: string
} | null>(null)

const { checkoutIndex, checkoutBusy, runCheckout } = usePlanCheckout(() => !!trialCardCheckout.value)
const { currentOrganization } = storeToRefs(organizationStore)
// The org can already be loaded before this page mounts. Honor its interval when paying;
// non-paying orgs default to yearly globally (matching capgo.app/pricing) while keeping 1-click monthly switch.
const segmentVal = ref<'m' | 'y'>('y')
const isYearly = computed(() => segmentVal.value === 'y')
watch(
  [
    () => currentOrganization.value?.gid,
    () => currentOrganization.value?.is_yearly,
    () => currentOrganization.value?.paying,
  ],
  () => {
    if (currentOrganization.value?.paying) {
      segmentVal.value = currentOrganization.value.is_yearly ? 'y' : 'm'
      return
    }
    segmentVal.value = 'y'
  },
  { immediate: true },
)

function trackPaygStripClick() {
  const orgId = currentOrganization.value?.gid
  if (!orgId)
    return
  void sendEvent({
    channel: 'usage',
    event: 'plans_payg_strip_clicked',
    org_id: orgId,
    tracking_version: 2,
  })
}
const billingOrgId = computed(() => currentOrganization.value?.gid)
const { paidAt, billingLookupFailed, trialSkipped } = useBillingPaidAt(billingOrgId, isMobile)
const showExpiredTrialState = computed(() => {
  return shouldShowExpiredTrialPlansState(organizationStore.currentOrganizationFailed, isMobile, paidAt.value)
})
// Paid-ads orgs start with 0 trial days until they add a card to unlock their 14-day free trial.
const showNoTrialState = computed(() => showExpiredTrialState.value && trialSkipped.value)
const showPlanFailureBanner = computed(() => {
  return shouldShowPlanFailureBanner(organizationStore.currentOrganizationFailed, isMobile, paidAt.value, billingLookupFailed.value)
})

const SCHEDULABLE_TRIAL_PLAN_NAMES = new Set(['Solo', 'Maker', 'Team'])

function isSchedulableTrialPlan(plan: Plan) {
  return SCHEDULABLE_TRIAL_PLAN_NAMES.has(plan.name)
}

interface PlanFeature {
  label: string
  showCreditPricingLink?: boolean
}

function planFeature(label: string, showCreditPricingLink = false): PlanFeature {
  return { label, showCreditPricingLink }
}

const planFeatureLabelKeysByPlan: Record<string, string[]> = {
  solo: ['plan-feature-priority-plugin-bug-fixes', 'plan-feature-community-support-discord'],
  maker: ['plan-feature-priority-plugin-bug-fixes', 'plan-feature-discord-email-support'],
  team: ['plan-feature-priority-plugin-bug-fixes', 'plan-feature-priority-email-discord-support'],
  enterprise: [
    'plan-feature-priority-plugin-bug-fixes',
    'plan-feature-dedicated-slack-teams-support',
    'plan-feature-service-sla',
    'plan-feature-custom-domain',
    'plan-feature-soc2-certified',
  ],
}

function planFeatures(plan: Plan) {
  // Convert build time from seconds to hours or minutes for display
  const buildTimeSeconds = plan.build_time_unit || 0
  const buildTimeHours = Math.floor(buildTimeSeconds / 3600)
  const buildTimeMinutes = Math.floor(buildTimeSeconds / 60)

  let buildTimeDisplay = ''
  if (buildTimeSeconds > 0) {
    if (buildTimeHours >= 1) {
      buildTimeDisplay = t('build-hours', { count: formatNumberValue(buildTimeHours) }, buildTimeHours)
    }
    else {
      buildTimeDisplay = t('build-minutes', { count: formatNumberValue(buildTimeMinutes) }, buildTimeMinutes)
    }
  }

  const mauFeature = t('plan-mau', { count: formatNumberValue(displayedPlanMau(plan)) }, displayedPlanMau(plan))
  const storageFeature = t('plan-storage', { count: formatNumberValue(plan.storage) })
  // Bandwidth is unlimited on every plan.
  const bandwidthFeature = t('plan-bandwidth-unlimited')
  const observeEvents = observeEventsForPlan(plan)
  const observeFeature = observeEvents > 0
    ? planFeature(t('plan-observe-events', { count: formatNumberValue(observeEvents) }))
    : null

  const buildTimeFeature = buildTimeDisplay ? planFeature(buildTimeDisplay, true) : null
  const nativeBuildConcurrencyFeature = plan.native_build_concurrency
    ? planFeature(t('plan-native-build-concurrency', { count: formatNumberValue(plan.native_build_concurrency) }))
    : null
  const terminalMinutes = Math.floor((plan.terminal_time_unit || 0) / 60)
  const terminalFeature = terminalMinutes > 0
    ? planFeature(t('plan-terminal-minutes', {
        count: formatNumberValue(terminalMinutes),
        sessions: formatNumberValue(plan.terminal_concurrency || 1),
      }, terminalMinutes), true)
    : null
  const nativeBuildQueuePriorityFeature = plan.native_build_queue_priority
    ? planFeature(t('plan-native-build-queue-priority', { tier: formatNativeBuildQueueTierLabel(plan.native_build_queue_priority) }))
    : null

  const planName = plan.name?.toLowerCase() ?? ''
  const extraFeatures = (planFeatureLabelKeysByPlan[planName] ?? [])
    .map(key => planFeature(t(key)))

  return [
    planFeature(mauFeature),
    planFeature(storageFeature),
    planFeature(bandwidthFeature),
    observeFeature,
    buildTimeFeature,
    nativeBuildConcurrencyFeature,
    nativeBuildQueuePriorityFeature,
    terminalFeature,
    ...extraFeatures,
  ].filter((feature): feature is PlanFeature => !!feature)
}

function formatNativeBuildQueueTierLabel(priority: number): string {
  if (priority >= 100)
    return t('plan-native-build-queue-tier-highest')
  if (priority >= 40)
    return t('plan-native-build-queue-tier-high')
  if (priority >= 20)
    return t('plan-native-build-queue-tier-elevated')
  return t('plan-native-build-queue-tier-standard')
}

function convertKey(key: string) {
  const keySplit = key.split('.')
  if (keySplit.length === 3)
    return `plan-${keySplit[1]}`
  return key
}

const currentPlan = ref<Plan | undefined>(undefined)
// Organization currentPlan was loaded for: after a switch it lags behind currentOrganization.
const currentPlanOrgId = ref<string>()
// A plan missing from the loaded catalog stays unknown: it could be Enterprise.
const isCurrentPlanLoaded = computed(() => !!currentPlan.value && currentPlanOrgId.value === currentOrganization.value?.gid)
// Computed, not a watcher: the dashboard often sizes the plan before this page
// mounts, and a watcher without `immediate` never saw that value.
const currentPlanSuggest = computed(() => mainStore.plans.find(plan => plan.name === main.bestPlan))

const isTrial = computed(() => currentOrganization?.value ? (!currentOrganization?.value.paying && (currentOrganization?.value.trial_left ?? 0) > 0) : false)

// Credits-only org: has credits but no active subscription and no trial remaining.
// These orgs use pay-as-you-go credits as their primary payment method.
const isCreditsOnly = computed(() => isCreditsOnlyOrg(currentOrganization?.value))

// Enterprise MAU slider: Enterprise base + MAU above its allowance paid by
// recurring monthly credits. See ~/services/enterpriseScale.
const ENTERPRISE_PLAN_NAME = 'Enterprise'
const showModularAddonsCard = computed(() => {
  return canShowModularAddons.value
    && !isMobile
    && isCurrentPlanLoaded.value
    && currentPlan.value?.name !== ENTERPRISE_PLAN_NAME
})
watch(
  [
    () => currentOrganization.value?.gid,
    () => currentPlan.value?.name,
    isCurrentPlanLoaded,
    modularFlagsReady,
    modularVariant,
    modularVariantSource,
  ],
  ([orgId, planName, loaded, flagsReady]) => {
    if (isMobile || !loaded || !flagsReady || !orgId || planName === ENTERPRISE_PLAN_NAME)
      return
    trackModularExposure({
      orgId,
      currentPlan: planName ?? 'none',
      surface: 'plans_page',
    })
  },
  { immediate: true },
)
const pricingSteps = ref<CreditPricingStep[]>([])
const enterpriseMauIndex = ref(0)
// MAU the org currently runs on Enterprise (allowance + recurring credits), null when not on Enterprise.
const currentEnterpriseMau = ref<number | null>(null)
let enterpriseScaleLoadSeq = 0

function isEnterprisePlan(plan: Plan) {
  return plan.name === ENTERPRISE_PLAN_NAME
}

const enterprisePlan = computed(() => mainStore.plans.find(isEnterprisePlan))
const enterpriseQuote = computed(() => {
  const plan = enterprisePlan.value
  // No MAU ladder (still loading or fetch failed): never quote 0 credits for a bigger tier.
  if (!plan || !pricingSteps.value.some(step => step.type === 'mau'))
    return null
  return quoteEnterpriseScale(pricingSteps.value, plan.mau, plan.price_m, ENTERPRISE_MAU_STOPS[enterpriseMauIndex.value])
})

// Real Stripe amounts per currency (price currency_options); USD from the plans table until they load.
const { amountsFor, currencies: priceCurrencies, currency: priceCurrency, discount: regionalDiscount, failed: pricesFailed, hasPricesFor, hasRegionalPrice, lockedCurrency, lockedCurrencyUnavailable, ready: pricesReady, regionalDiscount: offeredRegionalDiscount, regularAmountsFor, reload: reloadPrices, setCurrency, setStandardPrice, showsStandardPrice, standardPrice, usdRatioFor } = usePlanPrices(billingOrgId)

function planAmounts(plan: Plan) {
  const stripeAmounts = amountsFor(plan.stripe_id)
  return stripeAmounts && priceCurrency.value
    ? { ...stripeAmounts, currency: priceCurrency.value }
    : { month: plan.price_m, year: plan.price_y, currency: 'usd' }
}

// Enterprise extra MAU: USD tiers converted with the plan's own currency ratio for the billed interval,
// matching the extra MAU price Checkout creates.
function localExtraMauMonthly(plan: Plan) {
  const usd = enterpriseQuote.value?.extraMauPriceMonthly ?? 0
  if (!amountsFor(plan.stripe_id))
    return usd
  return usd * (usdRatioFor(plan.stripe_id, isCheckoutYearly(plan) ? 'year' : 'month') ?? 1)
}

// Whole amounts drop the decimals; fractional Stripe prices (19.99) keep the currency's digits.
function formatPlanPrice(plan: Plan, value: number) {
  return formatPlanAmount(value, planAmounts(plan).currency, Number.isInteger(value) ? { minimumFractionDigits: 0, maximumFractionDigits: 0 } : {})
}

function currencyLabel(code: string) {
  try {
    const name = new Intl.DisplayNames([getFormatLocale()], { type: 'currency' }).of(code.toUpperCase())
    return name ? `${code.toUpperCase()} - ${name}` : code.toUpperCase()
  }
  catch {
    return code.toUpperCase()
  }
}

// Enterprise card lists the MAU picked on the slider, other plans their allowance.
function displayedPlanMau(plan: Plan) {
  return isEnterprisePlan(plan) && enterpriseQuote.value ? enterpriseQuote.value.targetMau : plan.mau
}

const enterpriseSliderPercent = computed(() => (enterpriseMauIndex.value / (ENTERPRISE_MAU_STOPS.length - 1)) * 100)

const currentPlanLabel = computed(() => {
  if (!currentPlan.value || isCreditsOnly.value || !currentOrganization.value?.paying)
    return null
  if (isEnterprisePlan(currentPlan.value) && currentEnterpriseMau.value && currentEnterpriseMau.value > currentPlan.value.mau)
    return t('enterprise-scale-plan-name', { mau: formatMau(currentEnterpriseMau.value) })
  return currentPlan.value.name
})

async function loadEnterpriseScale(orgId: string) {
  const loadSeq = ++enterpriseScaleLoadSeq
  const [steps, extraMau] = await Promise.all([
    // Global tiers: checkout prices the extra MAU item from them too.
    getCreditPricingSteps(),
    getOrgExtraMau(orgId).catch(() => 0),
  ])
  // An org switch during the fetch must not leave the previous org's rates behind.
  if (loadSeq !== enterpriseScaleLoadSeq || currentOrganization.value?.gid !== orgId)
    return
  pricingSteps.value = steps
  const plan = enterprisePlan.value
  currentEnterpriseMau.value = plan && currentPlan.value?.name === plan.name
    ? plan.mau + extraMau
    : null
  const index = ENTERPRISE_MAU_STOPS.indexOf(currentEnterpriseMau.value as typeof ENTERPRISE_MAU_STOPS[number])
  if (index >= 0)
    enterpriseMauIndex.value = index
}

const checkoutAmountLimit = ref<{ canSwitchToUsd: boolean } | null>(null)

function showUsdPrices() {
  setStandardPrice(true)
  setCurrency('usd')
  checkoutAmountLimit.value = null
}

async function startPlanCheckout(plan: Plan, isYear: boolean, paymentMethod: 'card' | 'bank_transfer' = 'card') {
  if (!plan.stripe_id)
    return null
  // Strip a previous ?success/?cancel so Stripe returns to a clean plans URL.
  const returnUrl = `${globalThis.location.origin}${route.path}`
  checkoutAmountLimit.value = null
  try {
    return await startSubscriptionCheckout({
      priceId: plan.stripe_id,
      successUrl: `${returnUrl}?success=1`,
      cancelUrl: `${returnUrl}?cancel=1`,
      isYear,
      orgId: currentOrganization.value?.gid ?? '',
      // Enterprise only: MAU added to the plan quota, billed on the same subscription.
      extraMau: isEnterprisePlan(plan) ? enterpriseQuote.value?.extraMau : undefined,
      // Only a currency Stripe sells this plan in; otherwise Checkout uses the price default.
      currency: amountsFor(plan.stripe_id) ? priceCurrency.value ?? undefined : undefined,
      // The page shows the full price (opt-out, or a currency the discount is not sold in): checkout sells it.
      standardPrice: showsStandardPrice(plan.stripe_id),
      paymentMethod,
    })
  }
  catch (error) {
    if (!(error instanceof CheckoutAmountLimitError))
      throw error
    checkoutAmountLimit.value = { canSwitchToUsd: error.canSwitchToUsd }
    return null
  }
}

function trackPlanCheckoutStarted(plan: Plan, isYear: boolean, checkoutSource: string) {
  const orgId = currentOrganization.value?.gid
  if (!orgId || !plan.stripe_id)
    return

  sendEvent({
    channel: 'usage',
    event: 'Checkout Started',
    org_id: orgId,
    tracking_version: 2,
    tags: {
      product_id: plan.stripe_id,
      plan_name: plan.name,
      recurrence: isYear ? 'year' : 'month',
      checkout_source: checkoutSource,
      current_plan_name: currentPlan.value?.name ?? '',
      plan_price: isYear ? plan.price_y : plan.price_m,
      plan_price_monthly: plan.price_m,
      plan_price_yearly: plan.price_y,
      ...getSignupAttributionEventTags(mainStore.auth),
    },
  }).catch()
}

const canCancelPlan = computed(() => !!currentOrganization.value?.paying && !isCreditsOnly.value)

async function openCancelPlan() {
  const orgId = currentOrganization.value?.gid
  if (!orgId || !(await checkPermissions('org.update_billing', { orgId }))) {
    showAdminModal.value = true
    return
  }
  showCancelModal.value = true
}

async function onPlanCanceled() {
  showCancelModal.value = false
  const orgId = currentOrganization.value?.gid
  await organizationStore.fetchOrganizations()
  if (orgId)
    organizationStore.setCurrentOrganization(orgId)
}

async function onCheckoutComplete() {
  embeddedCheckout.value = null
  thankYouPage.value = true
  const orgId = currentOrganization.value?.gid
  await organizationStore.fetchOrganizations()
  if (orgId)
    organizationStore.setCurrentOrganization(orgId)
}

function handlePlanCheckoutSession(
  plan: Plan,
  checkoutIsYearly: boolean,
  session: Awaited<ReturnType<typeof startPlanCheckout>>,
) {
  if (!session) {
    if (!checkoutAmountLimit.value)
      toast.error(t('billing-checkout-error'))
    return
  }
  if (session.kind === 'embedded') {
    embeddedCheckout.value = { ...session, planName: plan.name }
    trackPlanCheckoutStarted(plan, checkoutIsYearly, 'embedded')
    return
  }
  if (session.kind === 'hosted') {
    // Local Stripe emulator only serves hosted pages.
    trackPlanCheckoutStarted(plan, checkoutIsYearly, 'hosted')
    globalThis.location.href = session.url
  }
}

async function showActivatedTrial(orgId: string, plan: string, startsAt: string) {
  invalidateBillingPaidAtCache(orgId)
  toast.success(t('trial-card-started-toast', { plan, date: formatLocalDate(startsAt) }))
  try {
    await organizationStore.fetchOrganizations()
  }
  catch (error) {
    console.error('Failed to refresh organizations after trial activation', error)
  }
}

let trialScope = new AbortController()
onBeforeUnmount(() => trialScope.abort())

async function confirmCardTrial(target: NonNullable<typeof trialCardCheckout.value>) {
  const { orgId, productId, interval, currency, standardPrice } = target
  const { signal } = trialScope
  const state = await getTrialPlan(orgId, currency, standardPrice)
  if (signal.aborted || currentOrganization.value?.gid !== orgId)
    return
  const requiresCard = requireTrialEligibility(state)
  if (state.plan?.scheduled) {
    if (state.cardTrialActive && !requiresCard)
      return showActivatedTrial(orgId, state.plan.planName, state.plan.startsAt)
    toast.error(t('trial-card-status-unknown'))
    return
  }
  const option = state.plans.find(item => item.productId === productId)
  const amount = interval === 'year' ? option?.yearlyAmount : option?.amount
  if (!requiresCard || !state.card || !amount || option?.currency !== currency)
    throw new Error('Trial quote unavailable')

  // Card country can change regional pricing. Confirm the final quote before scheduling.
  const confirmed = await confirmTrialQuote(dialogStore, {
    title: t('trial-card-modal-title', { plan: option.planName }),
    description: t('trial-card-modal-desc', {
      plan: option.planName,
      price: formatStripeAmount(amount, currency),
      period: t(interval === 'year' ? 'trial-card-period-year' : 'trial-card-period-month'),
    }),
    cancel: t('cancel'),
    confirm: t('trial-card-start-cta'),
  }, signal)
  if (!confirmed || signal.aborted || currentOrganization.value?.gid !== orgId)
    return
  const result = await activateTrialOnce(
    () => startTrialWithCard(orgId, productId, interval, { currency, amount, standardPrice }),
    () => getTrialPlan(orgId, currency, standardPrice),
  )
  if (signal.aborted || currentOrganization.value?.gid !== orgId) {
    invalidateBillingPaidAtCache(orgId)
    return
  }
  if (typeof result === 'string') {
    invalidateBillingPaidAtCache(orgId)
    toast.error(t(result === 'price_changed' ? 'trial-card-price-changed' : 'trial-plan-schedule-error'))
    return
  }
  if (!result) {
    invalidateBillingPaidAtCache(orgId)
    toast.error(t('trial-card-status-unknown'))
    return
  }
  await showActivatedTrial(orgId, result.plan.planName, result.trialEndsAt)
}

async function onTrialCardSaved() {
  const target = trialCardCheckout.value
  if (!target || currentOrganization.value?.gid !== target.orgId)
    return
  trialCardCheckout.value = null
  try {
    await runCheckout('saved', () => confirmCardTrial(target))
  }
  catch (error) {
    console.error('Failed to start card-required trial after saving card', error)
    toast.error(t('trial-card-start-error'))
  }
}

async function handleCardTrial(orgId: string, plan: Plan, stripeId: string, yearly: boolean): Promise<boolean> {
  const currency = planAmounts(plan).currency
  const useStandardPrice = showsStandardPrice(stripeId)
  const trialState = await getTrialPlan(orgId, currency, useStandardPrice)
  if (currentOrganization.value?.gid !== orgId)
    return true
  const requiresCard = requireTrialEligibility(trialState)
  if (trialState.plan?.scheduled) {
    if (trialState.cardTrialActive && !requiresCard)
      await showActivatedTrial(orgId, trialState.plan.planName, trialState.plan.startsAt)
    else
      toast.error(t('trial-card-status-unknown'))
    return true
  }
  if (!requiresCard) {
    if (showNoTrialState.value)
      throw new Error('Unable to verify trial eligibility')
    return false
  }

  const option = trialState.plans.find(item => item.planName === plan.name)
  const amount = yearly ? option?.yearlyAmount : option?.amount
  if (!amount || option?.currency !== currency)
    throw new Error('Trial quote unavailable')
  const target: NonNullable<typeof trialCardCheckout.value> = {
    orgId,
    planName: plan.name,
    productId: option.productId,
    interval: yearly ? 'year' : 'month',
    currency,
    standardPrice: useStandardPrice,
    priceLabel: formatStripeAmount(amount, currency),
  }
  if (trialState.card)
    await confirmCardTrial(target)
  else
    trialCardCheckout.value = target
  return true
}

async function openChangePlan(plan: Plan, index: number) {
  // Above the allowance the quote must be loaded, or checkout would skip the credits.
  if (isEnterprisePlan(plan) && enterpriseMauIndex.value > 0 && !enterpriseQuote.value)
    return

  await runCheckout(index, async () => {
    try {
      // Show the permission modal instead of blocking when the user can't manage billing.
      const orgId = currentOrganization.value?.gid
      if (!orgId || !(await checkPermissions('org.update_billing', { orgId }))) {
        showAdminModal.value = true
        return
      }
      if (currentOrganization.value?.gid !== orgId || !plan.stripe_id)
        return

      const checkoutIsYearly = isCheckoutYearly(plan)
      // Resolve eligibility before any immediate charge, even if billing history is still loading.
      if (needsTrialCheck(plan)) {
        if (await handleCardTrial(orgId, plan, plan.stripe_id, checkoutIsYearly) || currentOrganization.value?.gid !== orgId)
          return
      }

      const session = await startPlanCheckout(plan, checkoutIsYearly)
      handlePlanCheckoutSession(plan, checkoutIsYearly, session)
    }
    catch (error) {
      // Card checkout refuses when an unpaid bank-transfer plan was just settled from account credit.
      if (error instanceof BankTransferCheckoutError) {
        toast.error(bankTransferErrorMessage(error.code))
      }
      else if (!(error instanceof CheckoutAmountLimitError)) {
        console.error('Failed to start plan checkout', error)
        toast.error(t('billing-checkout-error'))
      }
    }
  })
}

function needsTrialCheck(plan: Plan) {
  const org = currentOrganization.value
  return !org?.paying && (org?.trial_left ?? 0) <= 0 && isSchedulableTrialPlan(plan)
}

function showBankTransfer(plan: Plan) {
  return isCheckoutYearly(plan) && !isMobile && (!needsTrialCheck(plan) || canOfferTrialBankTransfer(paidAt.value, trialSkipped.value))
}

// Same currency list as the server: Stripe only offers bank transfers in a few currencies.
function bankTransferCurrencyUnavailable(plan: Plan) {
  return pricesReady.value && !isBankTransferCurrency(bankTransferBillingCurrency(lockedCurrency.value, planAmounts(plan).currency))
}

function isBankTransferDisabled(plan: Plan) {
  if (isEnterprisePlan(plan) && enterpriseMauIndex.value > 0 && !enterpriseQuote.value)
    return true
  return !pricesReady.value || lockedCurrencyUnavailable.value || !hasPricesFor(plan.stripe_id) || bankTransferCurrencyUnavailable(plan)
}

function bankTransferErrorMessage(code: string) {
  switch (code) {
    case 'billing_email_required':
      return t('billing-bank-transfer-email-required')
    case 'billing_address_required':
      return t('billing-bank-transfer-address-required')
    case 'bank_transfer_unavailable':
      return t('billing-bank-transfer-unavailable')
    case 'bank_transfer_yearly_only':
      return t('billing-bank-transfer-yearly-only')
    case 'bank_transfer_schedule':
      return t('billing-bank-transfer-schedule')
    case 'bank_transfer_already_paid':
      return t('billing-bank-transfer-already-paid')
    default:
      return t('billing-checkout-error')
  }
}

async function canStartBankTransfer(orgId: string, plan: Plan) {
  if (currentOrganization.value?.gid !== orgId || !showBankTransfer(plan))
    return false
  if (!needsTrialCheck(plan))
    return true
  const trial = await getTrialPlan(orgId)
  if (currentOrganization.value?.gid !== orgId)
    return false
  if (trial.requiresCardForTrial === false && !trial.plan?.scheduled)
    return true
  invalidateBillingPaidAtCache(orgId)
  toast.error(t('billing-checkout-error'))
  return false
}

async function openBankTransfer(plan: Plan, index: number) {
  if (!showBankTransfer(plan) || isBankTransferDisabled(plan))
    return

  await runCheckout(index, async () => {
    try {
      const orgId = currentOrganization.value?.gid
      if (!orgId || !(await checkPermissions('org.update_billing', { orgId }))) {
        showAdminModal.value = true
        return
      }
      if (!await canStartBankTransfer(orgId, plan) || currentOrganization.value?.gid !== orgId)
        return

      const confirmed = await confirmBankTransfer(dialogStore, {
        title: t('billing-bank-transfer-confirm-title', { plan: plan.name }),
        description: t('billing-bank-transfer-confirm-description', { plan: plan.name, days: BANK_TRANSFER_DAYS_UNTIL_DUE }),
        confirmText: t('billing-bank-transfer-confirm'),
        cancelText: t('button-cancel'),
      })
      // The organization can also change while the dialog is open.
      if (!bankTransferStillAllowed({ confirmed, startOrgId: orgId, currentOrgId: currentOrganization.value?.gid, offered: showBankTransfer(plan), disabled: isBankTransferDisabled(plan) }))
        return

      const session = await startPlanCheckout(plan, true, 'bank_transfer')
      if (!session) {
        if (!checkoutAmountLimit.value)
          toast.error(t('billing-checkout-error'))
        return
      }
      if (session.kind === 'bank_transfer_renewal') {
        toast.success(t('billing-bank-transfer-renewal'))
        await organizationStore.fetchOrganizations()
        if (orgId)
          organizationStore.setCurrentOrganization(orgId)
        return
      }
      trackPlanCheckoutStarted(plan, true, 'bank_transfer')
      if (session.kind === 'hosted') {
        globalThis.location.href = session.url
        return
      }
      toast.error(t('billing-checkout-error'))
    }
    catch (error) {
      if (error instanceof BankTransferCheckoutError)
        toast.error(bankTransferErrorMessage(error.code))
      else if (!(error instanceof CheckoutAmountLimitError))
        toast.error(t('billing-checkout-error'))
    }
  })
}

// Like the card buttons, a deep-linked checkout waits for the billing currency; a failed lookup keeps it
// pending until Retry loads the prices.
const pendingPlanCheckout = ref<{ planName: string, linkedOrgId: unknown } | null>(null)

// `?plan=<solo|maker|team>` starts that plan's checkout right away when the trial is over or was skipped.
function startPlanCheckoutFromQuery() {
  const planName = readPlanCheckoutParam(route.query)
  if (!planName || route.path !== '/settings/organization/plans')
    return
  const linkedOrgId = route.query.oid
  void router.replace({ query: { ...route.query, [PLAN_CHECKOUT_PARAM]: undefined } })
  pendingPlanCheckout.value = { planName, linkedOrgId }
}

watch(billingOrgId, () => {
  trialScope.abort()
  trialScope = new AbortController()
  pendingPlanCheckout.value = null
  trialCardCheckout.value = null
}, { flush: 'sync' })
watch([pendingPlanCheckout, pricesReady], async ([pending, ready]) => {
  if (!pending || !ready)
    return
  const index = mainStore.plans.findIndex(plan => plan.name === pending.planName)
  // Kept until the plan's prices load, so a successful Retry still opens the linked checkout.
  if (index >= 0 && !hasPricesFor(mainStore.plans[index].stripe_id))
    return
  pendingPlanCheckout.value = null
  const org = currentOrganization.value
  // Never start a checkout for another org than the one the link named.
  if (org && (!pending.linkedOrgId || pending.linkedOrgId === org.gid) && !org.paying && !isTrial.value && !lockedCurrencyUnavailable.value && index >= 0)
    await openChangePlan(mainStore.plans[index], index)
})

function hasYearlyDiscount(plan: Plan): boolean {
  const { month, year } = planAmounts(plan)
  return year > 0 && Math.round(year / 12) < month
}

// Yearly only when this currency's price is actually discounted; drives checkout and current-plan state.
// The toggle only promises free months when some plan is actually discounted in this currency.
const anyYearlyDiscount = computed(() => mainStore.plans.some(hasYearlyDiscount))

function isCheckoutYearly(plan: Plan) {
  return isYearly.value && hasYearlyDiscount(plan)
}

function isCurrentSubscription(plan: Plan) {
  return !!currentOrganization.value?.paying && currentOrganization.value?.is_yearly === isCheckoutYearly(plan)
}

function getPrice(plan: Plan, t: 'm' | 'y'): number {
  const { month, year } = planAmounts(plan)
  if (t === 'm' || !hasYearlyDiscount(plan))
    return month
  return Math.round(year / 12)
}

// Full monthly figure behind a regional discount, on the same monthly/yearly basis as getPrice.
function getRegularPrice(plan: Plan, t: 'm' | 'y'): number | null {
  const regular = regularAmountsFor(plan.stripe_id)
  if (!regular)
    return null
  const value = t === 'm' || !hasYearlyDiscount(plan) ? regular.month : Math.round(regular.year / 12)
  return value > getPrice(plan, t) ? value : null
}

function regionalCountryName(code: string | null) {
  if (!code)
    return ''
  try {
    return new Intl.DisplayNames([getFormatLocale()], { type: 'region' }).of(code) ?? code
  }
  catch {
    return code
  }
}

function isYearlyPlan(plan: Plan, t: 'm' | 'y'): boolean {
  return t === 'y'
}

// When no organization can be resolved (e.g. an `?oid=` pointing at an org the
// user isn't a member of), bail out gracefully instead of throwing: surface the
// same dialog the no-permission path uses and route back to /apps. Guarded so
// the watchEffect, the currentOrganization watcher and loadData don't stack
// multiple dialogs or redirects for the same missing org.
let redirectingNoOrg = false
async function redirectWhenNoOrg() {
  if (redirectingNoOrg)
    return
  redirectingNoOrg = true
  dialogStore.openDialog({
    title: t('cannot-view-plans'),
    description: `${t('plans-super-only')}`,
    buttons: [
      {
        text: t('ok'),
        role: 'primary',
      },
    ],
  })
  await dialogStore.onDialogDismiss()
  router.push('/apps')
}

let startedPlanLoads = 0
let settledPlanLoad = 0

async function loadData(initial: boolean) {
  if (!initialLoad.value && !initial)
    return

  await organizationStore.awaitInitialLoad()

  const orgToLoad = currentOrganization.value
  const orgId = orgToLoad?.gid
  if (!orgId) {
    // No current org even after the store finished loading. Throwing here used to
    // escape as an unhandled rejection on the billing page and leave the user on a
    // broken render, so bail out gracefully and give them a way off the page.
    await redirectWhenNoOrg()
    return
  }

  const load = ++startedPlanLoads
  const lookup = await getCurrentPlanNameOrg(orgId).then(
    planName => ({ ok: true as const, planName }),
    (error: unknown) => ({ ok: false as const, error }),
  )
  if (currentOrganization.value?.gid !== orgId) {
    // Another organization was selected meanwhile: its own load applies, except
    // that the organization watcher skips loading until a first load completed.
    if (!initialLoad.value)
      await loadData(true)
    return
  }
  // A newer load of this organization already answered (A -> B -> A, billing change).
  if (load < settledPlanLoad)
    return
  settledPlanLoad = load
  if (!lookup.ok) {
    // The plan on screen may have just changed: stop treating it as this organization's.
    currentPlanOrgId.value = undefined
    throw lookup.error
  }
  console.log('getCurrentPlanNameOrg', lookup.planName)
  currentPlan.value = main.plans.find(plan => plan.name === lookup.planName)
  currentPlanOrgId.value = orgId
  initialLoad.value = true
  loadEnterpriseScale(orgId).catch(error => console.error('Failed to load Enterprise scale', error))
}

// Pick the org with the most apps where the user can view billing.
// Used as a fallback when the current org's billing is not readable.
function findBillableFallbackOrg() {
  return findBillableFallbackOrgFromCandidates(organizationStore.getAllOrgs().values())
}
// Rerun on organization switch or billing change, not when the store swaps in a
// refreshed copy of the same organization (logo load, unrelated settings save).
watch(() => organizationBillingKey(currentOrganization.value), async (_key, previousKey) => {
  const newOrg = currentOrganization.value
  const prevOrgId = previousKey ? (JSON.parse(previousKey) as string[])[0] : undefined
  if (newOrg) {
    // Viewing plans requires read_billing; update_billing is only for checkout actions.
    const hasReadBillingPermission = await checkPermissions('org.read_billing', { orgId: newOrg.gid })

    if (!hasReadBillingPermission) {
      if (!initialLoad.value) {
        const fallbackOrg = await findBillableFallbackOrg()
        if (fallbackOrg) {
          organizationStore.setCurrentOrganization(fallbackOrg.gid)
          return
        }
      }

      dialogStore.openDialog({
        title: t('cannot-view-plans'),
        description: `${t('plans-super-only')}`,
        buttons: [
          {
            text: t('ok'),
            role: 'primary',
          },
        ],
      })
      await dialogStore.onDialogDismiss()
      if (!prevOrgId)
        router.push('/apps')
      else
        organizationStore.setCurrentOrganization(prevOrgId)
      return
    }
  }

  await loadData(false).catch(error => console.error('Failed to load plans data', error))
})

watchEffect(async (onCleanup) => {
  let isCurrentActivation = true
  onCleanup(() => {
    isCurrentActivation = false
  })

  if (route.path === '/settings/organization/plans') {
    if (isMobile) {
      router.replace('/settings/organization/usage')
      return
    }

    // if success is in url params show modal success plan setup
    if (route.query.success) {
      // toast.success(t('usage-success'))
      thankYouPage.value = true
    }
    else if (main.user?.id) {
      if (route.query.oid && typeof route.query.oid === 'string') {
        await organizationStore.awaitInitialLoad()
        organizationStore.setCurrentOrganization(route.query.oid)
      }

      const orgId = currentOrganization.value?.gid
      const isCurrentTrackingContext = () => isCurrentActivation
        && route.path === '/settings/organization/plans'
        && currentOrganization.value?.gid === orgId

      // Viewing requires org.read_billing; checkout still checks org.update_billing.
      if (orgId) {
        const hasReadBillingPermission = await checkPermissions('org.read_billing', { orgId })

        if (!isCurrentTrackingContext())
          return

        if (!hasReadBillingPermission) {
          const fallbackOrg = await findBillableFallbackOrg()
          if (fallbackOrg) {
            organizationStore.setCurrentOrganization(fallbackOrg.gid)
            return
          }

          dialogStore.openDialog({
            title: t('cannot-view-plans'),
            description: `${t('plans-super-only')}`,
            buttons: [
              {
                text: t('ok'),
                role: 'primary',
              },
            ],
          })
          await dialogStore.onDialogDismiss()
          router.push('/apps')
          return
        }
      }

      loadData(true).then(startPlanCheckoutFromQuery).catch((error) => {
        // Never let a load failure escape as an unhandled rejection on the
        // billing page — the graceful no-org path is handled inside loadData.
        console.error('Failed to load plans data', error)
      })
      if (isCurrentTrackingContext())
        plansVisitTracker.track(orgId)
    }
  }
})
// create function to check button status
function isCurrentEnterpriseScale(p: Plan) {
  return isEnterprisePlan(p) && currentEnterpriseMau.value === enterpriseQuote.value?.targetMau
}

function enterpriseButtonName(plan: Plan, targetMau: number) {
  if (isCurrentEnterpriseScale(plan) && isCurrentSubscription(plan))
    return t('Current')
  if (currentEnterpriseMau.value)
    return t('enterprise-scale-change', { mau: formatMau(targetMau) })
  return t('enterprise-scale-get', { mau: formatMau(targetMau) })
}

function buttonName(p: Plan) {
  if (isMobile)
    return t('check-on-web')
  if (isEnterprisePlan(p) && enterpriseQuote.value)
    return enterpriseButtonName(p, enterpriseQuote.value.targetMau)
  if (currentPlan.value?.name === p.name && isCurrentSubscription(p)) {
    return t('Current')
  }
  if (showNoTrialState.value) {
    return isSchedulableTrialPlan(p) ? t('trial-card-start-cta') : t('choose-plan-name', { plan: p.name })
  }
  if (showExpiredTrialState.value)
    return t('choose-plan-name', { plan: p.name })
  if (isTrial.value || organizationStore.currentOrganizationFailed) {
    return t('plan-upgrade')
  }
  // Not subscribed (credits-only, canceled, unpaid): nothing to upgrade/downgrade from.
  // Keyed on the org, not currentPlan, so paying orgs keep Upgrade/Downgrade while the plan loads.
  if (isCreditsOnly.value || !currentOrganization.value?.paying)
    return t('choose-plan-name', { plan: p.name })
  return p.price_m >= (currentPlan.value?.price_m ?? 0) ? (t('plan-upgrade-v2')) : (t('downgrade'))
}

function isDisabled(plan: Plan) {
  // Disabled if: current plan (already subscribed) or mobile
  // Above the allowance, checkout needs the MAU price to add the extra MAU item.
  if (isEnterprisePlan(plan) && enterpriseMauIndex.value > 0 && !enterpriseQuote.value)
    return true
  // Wait for the billing currency and the plan's Stripe prices; never start a checkout Stripe would reject for currency.
  if (!pricesReady.value || lockedCurrencyUnavailable.value || !hasPricesFor(plan.stripe_id))
    return true
  if (isEnterprisePlan(plan) && !isCurrentEnterpriseScale(plan))
    return isMobile
  return (currentPlan.value?.name === plan.name && isCurrentSubscription(plan)) || isMobile
}

// One full border per card, never an edge stripe: blue marks the plan to pick,
// a neutral strong border marks the plan the org is on (or trials).
function planCardBorderClass(p: Plan) {
  if (isRecommended(p))
    return 'border-2 border-blue-500 shadow-sm'
  // Don't highlight the plan card for credits-only orgs — they are not actually
  // on any plan, and highlighting Solo (the fallback) would be misleading.
  if (p.name === currentPlan.value?.name && !isCreditsOnly.value && !showExpiredTrialState.value)
    return 'border-2 border-gray-900 dark:border-gray-200 shadow-sm'
  return 'border-gray-200 dark:border-gray-700 hover:border-gray-400 dark:hover:border-gray-500 shadow-sm'
}

function isRecommended(p: Plan) {
  if (showExpiredTrialState.value)
    return false
  return currentPlanSuggest.value?.name === p.name && (currentPlanSuggest.value?.price_m ?? 0) > (currentPlan.value?.price_m ?? 0)
}
function buttonStyle(p: Plan) {
  if (isDisabled(p)) {
    return 'cursor-not-allowed bg-gray-500 dark:bg-gray-400 text-white'
  }
  if (isRecommended(p)) {
    return 'cursor-pointer bg-blue-600 hover:bg-blue-700 focus:ring-blue-700 text-white'
  }
  return 'cursor-pointer bg-black dark:bg-white dark:text-black hover:bg-gray-800 dark:hover:bg-gray-200 text-white dark:text-black'
}
</script>

<template>
  <div class="flex flex-col px-4 pt-4 sm:px-0 md:pt-0" :class="thankYouPage ? 'pb-0' : 'pb-8'">
    <div v-if="!thankYouPage" class="flex flex-col w-full h-full">
      <!-- Header Section -->
      <PageHeader
        class="mb-6 shrink-0"
        :title="t(showNoTrialState ? 'no-trial-choose-plan-title' : showExpiredTrialState ? 'trial-ended-title' : 'plan-pricing-plans')"
        :description="showNoTrialState ? t('no-trial-choose-plan-description') : showExpiredTrialState ? t('trial-ended-plans-description') : undefined"
        :help="!showNoTrialState && !showExpiredTrialState ? t(isCreditsOnly ? 'credits-only-plan-page-desc' : 'plan-desc') : undefined"
        :docs-url="!isMobile ? 'https://capgo.app/pricing/#compare-plans' : undefined"
      >
        <template #badges>
          <span
            v-if="isCreditsOnly"
            class="inline-flex items-center px-2.5 py-1 text-xs font-semibold text-blue-700 rounded-full bg-blue-50 dark:text-blue-300 dark:bg-blue-900/30"
          >
            {{ t('credits-only-badge') }}
          </span>
          <span
            v-if="currentPlanLabel"
            data-test="current-plan-label"
            class="inline-flex items-center px-2.5 py-1 text-xs font-semibold text-emerald-700 rounded-full bg-emerald-50 dark:text-emerald-300 dark:bg-emerald-900/30"
          >
            {{ t('current-plan-label', { plan: currentPlanLabel }) }}
          </span>
          <!-- Custom Plan Trigger -->
          <button
            v-if="!isMobile"
            type="button"
            class="d-btn d-btn-sm inline-flex h-auto min-h-0 w-fit max-w-full shrink-0 items-center whitespace-nowrap rounded-full border-none bg-blue-50 px-3 py-1 text-xs font-medium text-blue-700 transition-colors hover:bg-blue-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 focus-visible:ring-offset-2 dark:bg-blue-900/40 dark:text-blue-100 dark:hover:bg-blue-800 dark:hover:text-white dark:focus-visible:ring-offset-gray-800"
            @click="openSupport()"
          >
            {{ t('need-more-contact-us') }}
          </button>
        </template>
        <p v-if="showNoTrialState" class="mt-1 text-sm font-medium text-gray-700 dark:text-gray-300" data-test="trial-card-required-note">
          {{ t('trial-card-required-description') }}
        </p>
        <p v-if="!isMobile" class="mt-2 text-sm">
          <a class="font-medium text-blue-600 hover:underline dark:text-blue-300" href="https://capgo.app/pricing/#compare-plans">
            {{ t('plan-full-comparison-link') }}
          </a>
        </p>

        <template #actions>
          <div class="flex flex-col items-start gap-2 sm:items-end">
            <!-- Toggle -->
            <div class="flex items-center p-1 bg-gray-200 rounded-lg dark:bg-base-200">
              <button
                type="button"
                class="py-1.5 px-4 text-sm font-medium rounded-md transition-[color,background-color,box-shadow] duration-200"
                :class="segmentVal === 'm' ? 'bg-white dark:bg-base-100 text-gray-900 dark:text-white shadow-sm' : 'text-gray-500 dark:text-gray-400 hover:text-gray-900 dark:hover:text-white'"
                :aria-pressed="segmentVal === 'm'"
                data-test="billing-monthly"
                @click="segmentVal = 'm'"
              >
                {{ t('monthly-plan') }}
              </button>
              <button
                type="button"
                class="flex gap-2 items-center py-1.5 px-4 text-sm font-medium rounded-md transition-[color,background-color,box-shadow] duration-200"
                :class="segmentVal === 'y' ? 'bg-white dark:bg-base-100 text-gray-900 dark:text-white shadow-sm' : 'text-gray-500 dark:text-gray-400 hover:text-gray-900 dark:hover:text-white'"
                :aria-pressed="segmentVal === 'y'"
                data-test="billing-yearly"
                @click="segmentVal = 'y'"
              >
                {{ t('yearly') }}
                <span v-if="anyYearlyDiscount" class="py-0.5 px-1.5 text-xs font-bold text-green-600 bg-green-100 rounded-full dark:text-green-400 dark:bg-green-900/30">{{ t('yearly-two-months-free') }}</span>
              </button>
            </div>
            <div v-if="checkoutAmountLimit" role="alert" class="mb-4 rounded-lg border border-amber-300 bg-amber-50 p-4 text-sm text-amber-950 dark:border-amber-700 dark:bg-amber-950 dark:text-amber-100" data-test="checkout-amount-limit">
              <p>{{ t(checkoutAmountLimit.canSwitchToUsd ? 'checkout-limit-usd-help' : 'checkout-limit-contact-help') }}</p>
              <button v-if="checkoutAmountLimit.canSwitchToUsd" type="button" class="d-btn d-btn-sm d-btn-primary mt-3" @click="showUsdPrices">
                {{ t('checkout-limit-show-usd') }}
              </button>
            </div>
            <!-- Billing currency: only currencies set on the Stripe prices -->
            <label v-if="priceCurrencies.length > 1 && !lockedCurrency" class="flex items-center gap-2 text-xs text-gray-500 dark:text-gray-400">
              {{ t('plans-display-currency') }}
              <select
                data-test="plans-currency-select"
                class="d-select d-select-xs d-select-bordered"
                :value="priceCurrency"
                @change="setCurrency(($event.target as HTMLSelectElement).value)"
              >
                <option v-for="code in priceCurrencies" :key="code" :value="code">
                  {{ currencyLabel(code) }}
                </option>
              </select>
            </label>
            <p v-if="pricesFailed" data-test="plans-prices-failed" class="flex items-center gap-2 text-xs text-red-600 dark:text-red-400">
              {{ t('plans-prices-load-failed') }}
              <button type="button" class="d-btn d-btn-xs" @click="reloadPrices()">
                {{ t('retry') }}
              </button>
            </p>
            <p v-if="lockedCurrency" data-test="plans-currency-locked" class="text-xs text-gray-500 dark:text-gray-400">
              {{ t(lockedCurrencyUnavailable ? 'plans-currency-unavailable' : 'plans-currency-locked', { currency: lockedCurrency.toUpperCase() }) }}
              <RouterLink class="ml-2 underline" to="/settings/organization/billing">
                {{ t('billing-change-currency') }}
              </RouterLink>
            </p>
          </div>
        </template>
      </PageHeader>

      <!-- Error Message -->
      <div v-if="showPlanFailureBanner" class="px-4 py-2 mb-4 font-medium text-center text-white bg-red-500 rounded-lg shrink-0">
        {{ t('plan-failed') }}
      </div>

      <!-- Above-the-fold Pay-As-You-Go escape hatch for hesitant non-paying visitors -->
      <div
        v-if="!currentOrganization?.paying && !isCreditsOnly && !isMobile"
        data-test="plans-payg-fast-strip"
        class="mb-4 flex shrink-0 flex-col gap-3 rounded-xl border border-slate-200 bg-white px-4 py-3 shadow-sm dark:border-white/10 dark:bg-white/[0.03] sm:flex-row sm:items-center sm:justify-between"
      >
        <div class="min-w-0 flex-1">
          <p class="text-sm font-semibold text-slate-900 dark:text-white">
            {{ t('plans-payg-fast-strip-title') }}
          </p>
          <p class="mt-0.5 text-xs leading-5 text-slate-600 dark:text-slate-300">
            {{ t('plans-payg-fast-strip-desc') }}
          </p>
        </div>
        <router-link
          to="/settings/organization/credits"
          data-test="plans-payg-fast-strip-cta"
          class="d-btn d-btn-sm d-btn-primary h-auto min-h-9 w-full shrink-0 justify-center gap-2 whitespace-nowrap rounded-lg px-4 text-xs font-semibold sm:w-auto"
          @click="trackPaygStripClick"
        >
          {{ t('plans-payg-fast-strip-cta') }}
          <IconArrowRight class="h-3.5 w-3.5" aria-hidden="true" />
        </router-link>
      </div>

      <!-- Plans Grid -->
      <div class="grid content-start min-h-0 grid-cols-1 gap-4 p-1 overflow-y-auto md:grid-cols-2 xl:grid-cols-4 grow">
        <div
          v-for="(p, index) in mainStore.plans"
          :key="p.price_m"
          data-test="plan-card"
          :data-plan-name="p.name"
          class="relative flex flex-col p-5 overflow-hidden transition-colors duration-200 bg-white border rounded-2xl group dark:bg-slate-800/60"
          :class="planCardBorderClass(p)"
        >
          <!-- Plan Header: badges flow with the name and wrap instead of overlapping it -->
          <div class="mb-4 shrink-0">
            <div class="flex flex-wrap items-center gap-2">
              <h3 class="text-lg font-bold text-gray-900 dark:text-white">
                {{ p.name }}
              </h3>
              <span v-if="isRecommended(p)" data-test="plan-recommended-badge" class="inline-flex items-center py-0.5 px-2.5 text-xs font-medium text-blue-800 bg-blue-100 rounded-full whitespace-nowrap dark:text-blue-200 dark:bg-blue-900/50">
                {{ t('recommended') }}
              </span>
              <!-- The trial runs on its own plan (picked at signup, or with the card for a card-required trial), not on the recommended one. -->
              <span v-if="isTrial && currentPlan?.name === p.name" data-test="plan-trial-badge" class="py-0.5 px-2 text-xs font-medium text-white bg-blue-600 rounded-full whitespace-nowrap">
                {{ t('free-trial') }}
              </span>
            </div>
            <p class="h-8 mt-1 text-xs text-gray-500 dark:text-gray-400 line-clamp-2">
              {{ t(convertKey(p.description)) }}
            </p>
          </div>

          <!-- Enterprise: price follows the MAU slider (base plan + recurring credits) -->
          <div v-if="isEnterprisePlan(p) && enterpriseQuote" class="mb-6 shrink-0" data-test="enterprise-scale">
            <div class="flex items-baseline">
              <span class="text-3xl font-extrabold tracking-tight text-gray-900 dark:text-white">
                {{ formatPlanPrice(p, getPrice(p, segmentVal) + localExtraMauMonthly(p)) }}
              </span>
              <span class="ml-1 text-sm font-medium text-gray-500 dark:text-gray-400">/{{ t('mo') }}</span>
            </div>
            <p class="mt-1 text-xs text-gray-500 dark:text-gray-400">
              <template v-if="enterpriseQuote.extraMau > 0">
                <template v-if="isYearlyPlan(p, segmentVal) && hasYearlyDiscount(p)">
                  {{ t('enterprise-scale-breakdown-yearly', { base: formatPlanPrice(p, planAmounts(p).year), extra: formatPlanPrice(p, localExtraMauMonthly(p) * 12), mau: formatMau(enterpriseQuote.extraMau) }) }}
                </template>
                <template v-else>
                  {{ t('enterprise-scale-breakdown', { base: formatPlanPrice(p, getPrice(p, segmentVal)), extra: formatPlanPrice(p, localExtraMauMonthly(p)), mau: formatMau(enterpriseQuote.extraMau) }) }}
                </template>
              </template>
              <template v-else-if="isYearlyPlan(p, segmentVal)">
                {{ hasYearlyDiscount(p) ? t('billed-annually-at') : t('billed-monthly-at') }} {{ formatPlanPrice(p, hasYearlyDiscount(p) ? planAmounts(p).year : planAmounts(p).month) }}
              </template>
            </p>

            <div class="p-3 mt-4 bg-white border border-gray-200 rounded-xl dark:bg-base-100 dark:border-gray-700">
              <div class="flex items-center justify-between mb-2">
                <label for="enterprise-mau-slider" class="text-xs font-medium text-gray-600 dark:text-gray-300">
                  {{ t('enterprise-scale-slider-label') }}
                </label>
                <span class="text-sm font-bold text-blue-600 dark:text-blue-300" data-test="enterprise-scale-mau">
                  {{ formatMau(enterpriseQuote.targetMau) }} {{ t('enterprise-scale-mau-short') }}
                </span>
              </div>
              <input
                id="enterprise-mau-slider"
                v-model.number="enterpriseMauIndex"
                type="range"
                min="0"
                :max="ENTERPRISE_MAU_STOPS.length - 1"
                step="1"
                class="w-full h-2 rounded-full appearance-none cursor-pointer accent-blue-600"
                :style="{ background: `linear-gradient(to right, rgb(37 99 235) ${enterpriseSliderPercent}%, rgb(209 213 219) ${enterpriseSliderPercent}%)` }"
                :aria-valuetext="t('plan-mau', { count: formatMau(enterpriseQuote.targetMau) }, enterpriseQuote.targetMau)"
                :disabled="isMobile"
              >
              <div class="flex justify-between mt-1 text-[10px] text-gray-400">
                <span>{{ formatMau(ENTERPRISE_MAU_STOPS[0]) }}</span>
                <span>{{ formatMau(ENTERPRISE_MAU_STOPS[ENTERPRISE_MAU_STOPS.length - 1]) }}+</span>
              </div>
              <p class="mt-2 text-[11px] leading-4 text-gray-500 dark:text-gray-400">
                {{ enterpriseQuote.extraMau > 0
                  ? t('enterprise-scale-extra-note', { mau: formatMau(enterpriseQuote.targetMau), extra: formatMau(enterpriseQuote.extraMau) })
                  : t('enterprise-scale-included-note') }}
              </p>
            </div>
          </div>

          <!-- Price -->
          <div v-else class="mb-6 shrink-0">
            <div class="flex flex-wrap items-baseline gap-x-2">
              <span v-if="getRegularPrice(p, segmentVal) !== null" data-test="plan-regular-price" class="text-lg font-semibold text-gray-400 line-through dark:text-gray-500">
                {{ formatPlanPrice(p, getRegularPrice(p, segmentVal)!) }}
              </span>
              <span class="text-3xl font-extrabold tracking-tight text-gray-900 dark:text-white">
                {{ formatPlanPrice(p, getPrice(p, segmentVal)) }}
              </span>
              <span class="text-sm font-medium text-gray-500 dark:text-gray-400">/{{ t('mo') }}</span>
            </div>
            <template v-if="getRegularPrice(p, segmentVal) !== null && regionalDiscount">
              <span data-test="plan-regional-discount" class="inline-block py-0.5 px-2 mt-2 text-xs font-bold text-green-600 bg-green-100 rounded-full dark:text-green-400 dark:bg-green-900/30">
                {{ t('plans-regional-discount', { percent: regionalDiscount.percent }) }}
              </span>
              <p class="mt-1 text-xs text-gray-500 dark:text-gray-400">
                {{ regionalDiscount.country ? t('plans-regional-discount-requirement', { country: regionalCountryName(regionalDiscount.country) }) : t('plans-regional-discount-requirement-generic') }}
              </p>
              <button type="button" data-test="plan-standard-price" class="mt-1 text-xs font-medium text-blue-600 underline dark:text-blue-400 hover:text-blue-500" @click="setStandardPrice(true)">
                {{ regionalDiscount.country ? t('plans-regional-discount-opt-out', { country: regionalCountryName(regionalDiscount.country) }) : t('plans-regional-discount-opt-out-generic') }}
              </button>
            </template>
            <button v-else-if="standardPrice && offeredRegionalDiscount && hasRegionalPrice(p.stripe_id)" type="button" data-test="plan-regional-price" class="block mt-2 text-xs font-medium text-blue-600 underline dark:text-blue-400 hover:text-blue-500" @click="setStandardPrice(false)">
              {{ t('plans-regional-discount-opt-in', { percent: offeredRegionalDiscount.percent }) }}
            </button>
            <p v-if="isYearlyPlan(p, segmentVal)" class="mt-1 text-xs text-gray-500 dark:text-gray-400">
              {{ hasYearlyDiscount(p) ? t('billed-annually-at') : t('billed-monthly-at') }} {{ formatPlanPrice(p, hasYearlyDiscount(p) ? planAmounts(p).year : planAmounts(p).month) }}
            </p>
            <p v-else class="mt-1 text-xs text-gray-500 dark:text-gray-400">
              {{ t('billed-monthly-at') }} {{ formatPlanPrice(p, planAmounts(p).month) }}
            </p>
          </div>

          <!-- Action Button -->
          <button
            type="button"
            data-test="plan-action-button"
            :class="[buttonStyle(p), showBankTransfer(p) ? 'mb-2' : 'mb-6']"
            class="flex items-center justify-center w-full gap-2 px-4 py-2 text-sm font-semibold transition-colors duration-200 rounded-lg shadow-sm shrink-0"
            :disabled="isDisabled(p) || checkoutBusy"
            @click="openChangePlan(p, index)"
          >
            <Spinner v-if="checkoutIndex === index" inline class="w-4 h-4" />
            {{ buttonName(p) }}
          </button>
          <button
            v-if="showBankTransfer(p)"
            type="button"
            data-test="plan-bank-transfer"
            class="d-btn d-btn-outline d-btn-sm mb-2 w-full"
            :disabled="isBankTransferDisabled(p) || checkoutBusy"
            @click="openBankTransfer(p, index)"
          >
            {{ t('billing-bank-transfer') }}
          </button>
          <p v-if="showBankTransfer(p)" data-test="plan-bank-transfer-note" class="mb-6 text-xs text-gray-500 dark:text-gray-400">
            {{ bankTransferCurrencyUnavailable(p) ? t('billing-bank-transfer-currency-unavailable', { currency: planAmounts(p).currency.toUpperCase() }) : t('billing-bank-transfer-note') }}
          </p>

          <!-- Features -->
          <div class="px-2 -mx-2 overflow-y-auto grow custom-scrollbar">
            <ul class="space-y-3">
              <li v-for="(f, indexx) in planFeatures(p)" :key="indexx" class="flex items-start gap-3 text-sm">
                <IconCheck class="w-5 h-5 text-green-500 shrink-0" />
                <span class="leading-tight text-gray-600 dark:text-gray-300">
                  {{ f.label }}
                  <router-link
                    v-if="f.showCreditPricingLink"
                    class="ml-1 font-medium text-blue-600 hover:underline dark:text-blue-300"
                    to="/settings/organization/credits#credit-pricing"
                  >
                    {{ t('credits-pricing-after-included-link') }}
                  </router-link>
                </span>
              </li>
            </ul>
          </div>
        </div>
      </div>

      <!-- Org billing scope: keep next to plan cards, before later CTAs -->
      <div v-if="!isMobile" class="mt-4 text-xs text-center text-gray-500 dark:text-gray-400 shrink-0">
        {{ t('plan-page-warn').replace('%ORG_NAME%', currentOrganization?.name ?? '') }}
        <a class="text-blue-600 hover:underline dark:text-blue-300" href="https://capgo.app/docs/docs/webapp/payment/">{{ t('plan-page-warn-2') }}</a>
      </div>

      <div v-if="!isMobile && canCancelPlan" class="flex flex-wrap items-center justify-center gap-3 mt-3 text-sm text-gray-600 shrink-0 dark:text-gray-300">
        <span>{{ t('cancel-plan-prompt') }}</span>
        <button
          type="button"
          data-test="cancel-plan-button"
          class="px-3 py-1.5 text-sm font-medium text-gray-700 bg-white border border-gray-300 rounded-lg transition-colors hover:text-red-600 hover:border-red-300 hover:bg-red-50 dark:text-gray-200 dark:bg-transparent dark:border-gray-600 dark:hover:text-red-400 dark:hover:border-red-500/50 dark:hover:bg-red-500/10"
          @click="openCancelPlan"
        >
          {{ t('cancel-plan') }}
        </button>
      </div>

      <!-- Modular Add-ons Experiment: flag-gated for non-Enterprise orgs -->
      <ModularAddonsCard
        v-if="showModularAddonsCard && currentOrganization?.gid"
        class="mt-6 shrink-0"
        :org-id="currentOrganization.gid"
        :current-plan-name="currentPlan?.name ?? null"
        :initial-interval="isYearly ? 'year' : 'month'"
        surface="plans_page"
        @billing-access-required="showAdminModal = true"
      />

      <!-- Credits CTA: under prices so plan cards stay visible without scrolling -->
      <CreditsCta v-if="!isMobile" class="mt-6 shrink-0" :credits-only="isCreditsOnly" />

      <!-- Secondary tip: credits work without any plan. Dismissible so it never competes with the plans. -->
      <CreditsOnlyTip v-if="!isMobile && !isCreditsOnly" class="mt-3 shrink-0" show-link />

      <!-- Expert as a Service CTA -->
      <div v-if="!isMobile" class="mt-4 shrink-0">
        <div class="flex flex-col gap-4 rounded-xl border border-slate-200 bg-white p-4 shadow-sm dark:border-white/10 dark:bg-white/[0.03] sm:flex-row sm:items-center sm:justify-between">
          <div class="min-w-0 flex-1">
            <p class="text-sm font-semibold text-slate-900 dark:text-white">
              {{ t('expert-service-title') }}
            </p>
            <p class="mt-1 max-w-3xl text-xs leading-5 text-slate-600 dark:text-slate-300">
              {{ t('expert-service-desc') }}
            </p>
          </div>
          <a
            class="d-btn d-btn-sm h-auto min-h-10 w-full shrink-0 justify-center gap-2 whitespace-nowrap rounded-lg px-4 text-xs font-semibold d-btn-primary sm:w-auto"
            href="https://capgo.app/premium-support/"
            rel="noopener noreferrer"
            target="_blank"
          >
            {{ t('expert-service-cta') }}
            <IconArrowRight class="h-3.5 w-3.5" aria-hidden="true" />
          </a>
        </div>
      </div>
    </div>

    <!-- Thank You Page -->
    <div v-else class="flex w-full min-h-[calc(100dvh-10rem)] items-center justify-center overflow-hidden rounded-lg bg-linear-to-br from-slate-50 via-white to-blue-50 px-4 py-8 dark:from-base-300 dark:via-gray-900 dark:to-slate-950 sm:min-h-[560px] sm:px-6 md:px-8">
      <section aria-live="polite" class="mx-auto flex w-full max-w-2xl flex-col items-center text-center">
        <div class="mb-6 flex h-20 w-20 items-center justify-center rounded-full bg-blue-100 text-blue-600 ring-8 ring-blue-50 dark:bg-blue-500/15 dark:text-blue-300 dark:ring-blue-500/10 sm:h-24 sm:w-24">
          <IconCheckCircle class="h-11 w-11 sm:h-12 sm:w-12" aria-hidden="true" />
        </div>

        <h2 class="max-w-xl text-2xl font-bold leading-tight text-gray-900 dark:text-white sm:text-3xl">
          {{ t('thank-you-for-sub') }}
        </h2>

        <p class="mt-4 max-w-xl text-base leading-7 text-gray-600 dark:text-gray-300">
          {{ t('usage-success') }}
        </p>

        <div class="mt-8 flex w-full flex-col items-stretch gap-3 sm:w-auto sm:flex-row sm:items-center sm:justify-center">
          <router-link to="/apps" class="d-btn d-btn-primary min-h-12 w-full rounded-lg px-5 text-base font-semibold sm:w-auto">
            <span>{{ t('use-capgo') }}</span>
            <IconArrowRight class="h-4 w-4" aria-hidden="true" />
          </router-link>

          <router-link to="/settings/organization/usage" class="d-btn d-btn-ghost min-h-12 w-full rounded-lg px-5 text-base font-semibold text-gray-700 dark:text-gray-200 sm:w-auto">
            {{ t('usage') }}
          </router-link>
        </div>
      </section>
    </div>

    <CardFormModal
      v-if="trialCardCheckout"
      :org-id="trialCardCheckout.orgId"
      mode="setup"
      :custom-title="t('trial-card-setup-title', { plan: trialCardCheckout.planName })"
      :custom-description="t('trial-card-setup-desc', { plan: trialCardCheckout.planName, price: trialCardCheckout.priceLabel, period: t(trialCardCheckout.interval === 'year' ? 'trial-card-period-year' : 'trial-card-period-month') })"
      :custom-submit-label="t('trial-card-setup-cta')"
      @close="trialCardCheckout = null"
      @saved="onTrialCardSaved"
    />
    <EmbeddedCheckoutModal
      v-if="embeddedCheckout"
      :title="t('billing-checkout-title', { plan: embeddedCheckout.planName })"
      :client-secret="embeddedCheckout.clientSecret"
      :publishable-key="embeddedCheckout.publishableKey"
      @close="embeddedCheckout = null"
      @complete="onCheckoutComplete"
    />
    <CancelPlanModal
      v-if="showCancelModal && currentOrganization?.gid"
      :org-id="currentOrganization.gid"
      :plan-name="currentPlan?.name"
      @close="showCancelModal = false"
      @canceled="onPlanCanceled"
      @saved="onPlanCanceled"
    />
    <!-- Permission modal shown when the user can't manage billing -->
    <RbacPermissionOnlyModal
      v-if="showAdminModal"
      :title="t('billing-access-required')"
      permission="org.update_billing"
      @close="showAdminModal = false"
    />
  </div>
</template>

<route lang="yaml">
meta:
  layout: settings
        </route>
