<script setup lang="ts">
/**
 * Org billing cancel flow: pick a reason, see what the plan includes, then load an optional
 * save offer before confirming cancellation. The offer depends on the reason: a discount
 * keeps the subscription; credits replace it (the plan ends at period end, the credits
 * keep updates running on pay-as-you-go).
 */

import type { BillingSubscription, CancelReason, CancelSaveOffer, DowngradePlanOption } from '~/services/stripe'
import { computed, nextTick, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import { toast } from 'vue-sonner'
import BillingModal from '~/components/billing/BillingModal.vue'
import { acceptCancelSaveOffer, CANCEL_REASONS, cancelSubscriptionWithReason, downgradeSubscription, formatStripeAmount, FOUNDER_CALL_URL, getCancelSaveOffer, pauseSubscription, recordFounderCallClick } from '~/services/stripe'

const props = defineProps<{
  orgId: string
  planName?: string
}>()

const emit = defineEmits<{
  close: []
  canceled: [subscription: BillingSubscription | null]
  // The customer took the offer: kept the plan with a discount, or switched to credits.
  saved: [subscription: BillingSubscription | null]
}>()

const { t } = useI18n()
const reason = ref<CancelReason | ''>('')
const comment = ref('')
const isSubmitting = ref(false)
const isAccepting = ref(false)
const isPausing = ref(false)
const isDowngrading = ref(false)
// undefined until checked; null when the customer is not eligible.
const offer = ref<CancelSaveOffer | null | undefined>(undefined)
const pauseAvailable = ref(false)
const pauseMonths = ref<1 | 2 | 3>(1)
const downgradeOption = ref<DowngradePlanOption | null>(null)
const showLossReminder = ref(false)
// Set once the offer was checked and the reason calls for a talk with the founder.
const showFounderCall = ref(false)
// The recorded cancel attempt, for the admin report.
const attemptId = ref<string | null>(null)
const lossHeading = ref<HTMLElement | null>(null)
const MAX_COMMENT = 1000
const lossItems = ['ota', 'channels', 'builds', 'support'] as const
const PAUSE_MONTH_OPTIONS = [1, 2, 3] as const

// "Other" asks for a short explanation so the reason stays actionable.
const needsComment = computed(() => reason.value === 'other')
const busy = computed(() => isSubmitting.value || isAccepting.value || isPausing.value || isDowngrading.value)
const canSubmit = computed(() => !!reason.value && (!needsComment.value || comment.value.trim().length > 0) && !busy.value)
const discountOffer = computed(() => offer.value?.type === 'discount' ? offer.value : null)
const creditsOffer = computed(() => offer.value?.type === 'credits' ? offer.value : null)
const isYearlyDiscountOffer = computed(() => discountOffer.value?.interval === 'year')
const monthlyPrice = computed(() => offer.value ? formatStripeAmount(offer.value.monthlyAmount, offer.value.currency) : '')
const discountedPrice = computed(() => discountOffer.value ? formatStripeAmount(discountOffer.value.discountedAmount, discountOffer.value.currency) : '')
const downgradePrice = computed(() => downgradeOption.value ? formatStripeAmount(downgradeOption.value.amount, downgradeOption.value.currency) : '')
const hasSaveStep = computed(() => !!offer.value || showFounderCall.value || pauseAvailable.value || !!downgradeOption.value)

async function cancelPlan(selected: CancelReason) {
  const { subscription } = await cancelSubscriptionWithReason(props.orgId, selected, comment.value.trim(), offer.value?.id, attemptId.value ?? undefined)
  toast.success(t('billing-cancel-success'))
  emit('canceled', subscription)
}

async function submitReason() {
  if (!canSubmit.value || !reason.value)
    return
  showLossReminder.value = true
  await nextTick()
  lossHeading.value?.focus()
}

async function loadOfferOrCancel() {
  if (!reason.value || busy.value)
    return
  isSubmitting.value = true
  try {
    if (offer.value === undefined) {
      // The offer is optional: if it cannot be loaded, cancel as asked.
      const res = await getCancelSaveOffer(props.orgId, reason.value).catch((error) => {
        console.error('Cannot load cancel offer', error)
        return null
      })
      offer.value = res?.offer ?? null
      attemptId.value = res?.attemptId ?? null
      pauseAvailable.value = !!res?.pauseAvailable
      downgradeOption.value = res?.downgradeOption ?? null
      showLossReminder.value = false
      showFounderCall.value = !!res?.founderCall
      if (hasSaveStep.value)
        return
    }
    await cancelPlan(reason.value)
  }
  catch (error) {
    console.error('Cannot cancel subscription', error)
    toast.error(t('billing-cancel-error'))
  }
  finally {
    isSubmitting.value = false
  }
}

async function submit() {
  if (!reason.value || busy.value)
    return
  isSubmitting.value = true
  try {
    await cancelPlan(reason.value)
  }
  catch (error) {
    console.error('Cannot cancel subscription', error)
    toast.error(t('billing-cancel-error'))
  }
  finally {
    isSubmitting.value = false
  }
}

// Measured only: the link opens whatever happens to the request.
function trackFounderClick() {
  if (attemptId.value)
    recordFounderCallClick(props.orgId, attemptId.value).catch(error => console.error('Cannot record founder call click', error))
}

async function acceptOffer() {
  if (!offer.value || busy.value)
    return
  isAccepting.value = true
  try {
    const current = offer.value
    const { subscription } = await acceptCancelSaveOffer(props.orgId, current.id, comment.value.trim(), attemptId.value ?? undefined)
    if (current.type === 'credits')
      toast.success(t('billing-cancel-credits-accepted', { credits: current.credits }))
    else if (current.interval === 'year')
      toast.success(t('billing-cancel-offer-yearly-accepted', { percent: current.percentOff }))
    else
      toast.success(t('billing-cancel-offer-accepted', { percent: current.percentOff, months: current.durationMonths }))
    emit('saved', subscription)
  }
  catch (error) {
    console.error('Cannot apply cancel offer', error)
    toast.error(t(offer.value.type === 'credits' ? 'billing-cancel-credits-error' : 'billing-cancel-offer-error'))
  }
  finally {
    isAccepting.value = false
  }
}

async function acceptPause() {
  if (!pauseAvailable.value || busy.value)
    return
  isPausing.value = true
  try {
    const months = pauseMonths.value
    const { subscription } = await pauseSubscription(props.orgId, months)
    toast.success(t('billing-cancel-pause-accepted', { count: months }, months))
    emit('saved', subscription)
  }
  catch (error) {
    console.error('Cannot pause subscription', error)
    toast.error(t('billing-cancel-pause-error'))
  }
  finally {
    isPausing.value = false
  }
}

async function acceptDowngrade() {
  const target = downgradeOption.value
  if (!target || busy.value)
    return
  isDowngrading.value = true
  try {
    const { subscription, planName } = await downgradeSubscription(props.orgId, target.productId)
    toast.success(t('billing-cancel-downgrade-accepted', { plan: planName || target.planName }))
    emit('saved', subscription)
  }
  catch (error) {
    console.error('Cannot downgrade subscription', error)
    toast.error(t('billing-cancel-downgrade-error'))
  }
  finally {
    isDowngrading.value = false
  }
}
</script>

<template>
  <BillingModal
    :title="t('billing-cancel-title')"
    :description="props.planName ? t('billing-cancel-desc-plan', { plan: props.planName }) : t('billing-cancel-desc')"
    :busy="busy"
    @close="emit('close')"
  >
    <div v-if="showLossReminder" data-test="cancel-loss-reminder">
      <p ref="lossHeading" tabindex="-1" class="text-base font-semibold text-slate-900 outline-none dark:text-white">
        {{ t('billing-cancel-loss-title') }}
      </p>
      <p class="mt-2 text-sm text-slate-600 dark:text-slate-300">
        {{ t('billing-cancel-loss-desc') }}
      </p>
      <ul class="mt-4 list-disc space-y-2 pl-5 text-sm text-slate-700 dark:text-slate-200">
        <li v-for="item in lossItems" :key="item">
          {{ t(`billing-cancel-loss-item-${item}`) }}
        </li>
      </ul>
      <div class="mt-6 flex flex-wrap justify-end gap-2">
        <button type="button" class="d-btn d-btn-ghost" :disabled="busy" data-test="cancel-loss-keep-plan" @click="emit('close')">
          {{ t('billing-cancel-keep-plan') }}
        </button>
        <button type="button" class="d-btn d-btn-error text-white" :disabled="busy" data-test="cancel-loss-continue" @click="loadOfferOrCancel">
          <span v-if="isSubmitting" class="d-loading d-loading-spinner d-loading-sm" />
          {{ t('billing-cancel-loss-continue') }}
        </button>
      </div>
    </div>
    <div v-else-if="hasSaveStep" data-test="cancel-save-offer" :data-offer-type="offer?.type ?? (showFounderCall ? 'founder_call' : 'alternatives')">
      <div v-if="creditsOffer" class="rounded-lg border border-blue-200 bg-blue-50 p-4 dark:border-blue-500/30 dark:bg-blue-500/10">
        <p class="text-base font-semibold text-blue-900 dark:text-blue-100">
          {{ t('billing-cancel-credits-title') }}
        </p>
        <p class="mt-2 text-sm text-blue-900 dark:text-blue-200">
          {{ t('billing-cancel-credits-desc', { credits: creditsOffer.credits, full: monthlyPrice }) }}
        </p>
        <ul class="mt-3 list-disc space-y-1 pl-5 text-sm text-blue-900 dark:text-blue-200">
          <li>{{ t('billing-cancel-credits-point-no-monthly') }}</li>
          <li>{{ t('billing-cancel-credits-point-apps') }}</li>
          <li>{{ t('billing-cancel-credits-point-expiry') }}</li>
        </ul>
      </div>
      <div v-else-if="discountOffer" class="rounded-lg border border-blue-200 bg-blue-50 p-4 dark:border-blue-500/30 dark:bg-blue-500/10">
        <p class="text-base font-semibold text-blue-900 dark:text-blue-100">
          {{ isYearlyDiscountOffer
            ? t('billing-cancel-offer-yearly-title', { percent: discountOffer.percentOff })
            : t('billing-cancel-offer-title', { percent: discountOffer.percentOff, months: discountOffer.durationMonths }) }}
        </p>
        <p class="mt-2 text-sm text-blue-900 dark:text-blue-200">
          {{ isYearlyDiscountOffer
            ? t('billing-cancel-offer-yearly-desc', { percent: discountOffer.percentOff })
            : t('billing-cancel-offer-desc', { discounted: discountedPrice, full: monthlyPrice, months: discountOffer.durationMonths }) }}
        </p>
      </div>
      <div v-if="downgradeOption" class="rounded-lg border border-slate-200 p-4 dark:border-slate-700" :class="{ 'mt-4': offer }" data-test="cancel-downgrade-option">
        <p class="text-base font-semibold text-slate-900 dark:text-white">
          {{ t('billing-cancel-downgrade-title', { plan: downgradeOption.planName }) }}
        </p>
        <p class="mt-2 text-sm text-slate-600 dark:text-slate-300">
          {{ t('billing-cancel-downgrade-desc', {
            plan: downgradeOption.planName,
            price: downgradePrice,
            period: downgradeOption.interval === 'year' ? t('yr') : t('mo'),
          }) }}
        </p>
        <button type="button" class="d-btn d-btn-sm d-btn-outline mt-3" :disabled="busy" data-test="cancel-downgrade-accept" @click="acceptDowngrade">
          <span v-if="isDowngrading" class="d-loading d-loading-spinner d-loading-xs" />
          {{ t('billing-cancel-downgrade-accept', { plan: downgradeOption.planName }) }}
        </button>
      </div>
      <div v-if="pauseAvailable" class="rounded-lg border border-slate-200 p-4 dark:border-slate-700" :class="{ 'mt-4': offer || downgradeOption }" data-test="cancel-pause-option">
        <p class="text-base font-semibold text-slate-900 dark:text-white">
          {{ t('billing-cancel-pause-title') }}
        </p>
        <p class="mt-2 text-sm text-slate-600 dark:text-slate-300">
          {{ t('billing-cancel-pause-desc') }}
        </p>
        <div class="mt-3 flex flex-wrap items-center gap-2">
          <div class="flex items-center rounded-lg bg-slate-100 p-0.5 dark:bg-slate-800">
            <button
              v-for="months in PAUSE_MONTH_OPTIONS"
              :key="months"
              type="button"
              class="rounded-md px-2.5 py-1 text-xs font-medium transition-colors"
              :class="pauseMonths === months
                ? 'bg-white text-slate-900 shadow-sm dark:bg-slate-700 dark:text-white'
                : 'text-slate-600 hover:text-slate-900 dark:text-slate-300 dark:hover:text-white'"
              :disabled="busy"
              :data-test="`cancel-pause-months-${months}`"
              @click="pauseMonths = months"
            >
              {{ t('billing-cancel-pause-months', { count: months }, months) }}
            </button>
          </div>
          <button type="button" class="d-btn d-btn-sm d-btn-outline" :disabled="busy" data-test="cancel-pause-accept" @click="acceptPause">
            <span v-if="isPausing" class="d-loading d-loading-spinner d-loading-xs" />
            {{ t('billing-cancel-pause-accept', { count: pauseMonths }, pauseMonths) }}
          </button>
        </div>
      </div>
      <div v-if="showFounderCall" class="rounded-lg border border-slate-200 p-4 dark:border-slate-700" :class="{ 'mt-4': offer || downgradeOption || pauseAvailable }" data-test="cancel-founder-call">
        <p class="text-base font-semibold text-slate-900 dark:text-white">
          {{ t('billing-cancel-founder-title') }}
        </p>
        <p class="mt-2 text-sm text-slate-600 dark:text-slate-300">
          {{ t('billing-cancel-founder-desc') }}
        </p>
        <a :href="FOUNDER_CALL_URL" target="_blank" rel="noopener" class="d-btn d-btn-sm d-btn-outline mt-3" data-test="cancel-founder-book" @click="trackFounderClick">
          {{ t('billing-cancel-founder-book') }}
        </a>
      </div>
      <div class="mt-6 flex flex-wrap justify-end gap-2">
        <button type="button" class="d-btn d-btn-ghost" :disabled="busy" data-test="cancel-offer-decline" @click="submit">
          <span v-if="isSubmitting" class="d-loading d-loading-spinner d-loading-sm" />
          {{ t('billing-cancel-offer-decline') }}
        </button>
        <button v-if="offer" type="button" class="d-btn d-btn-primary" :disabled="busy" data-test="cancel-offer-accept" @click="acceptOffer">
          <span v-if="isAccepting" class="d-loading d-loading-spinner d-loading-sm" />
          {{ creditsOffer ? t('billing-cancel-credits-accept', { credits: creditsOffer.credits }) : t('billing-cancel-offer-accept', { percent: discountOffer?.percentOff }) }}
        </button>
      </div>
    </div>
    <form v-else data-test="cancel-plan-form" @submit.prevent="submitReason">
      <fieldset>
        <legend class="mb-3 text-sm font-medium text-slate-900 dark:text-white">
          {{ t('billing-cancel-reason-label') }}
        </legend>
        <div class="grid gap-2 sm:grid-cols-2">
          <label
            v-for="value in CANCEL_REASONS"
            :key="value"
            class="flex cursor-pointer items-center gap-3 rounded-lg border px-3 py-2.5 text-sm transition-colors"
            :class="reason === value
              ? 'border-blue-500 bg-blue-50 text-blue-900 dark:border-blue-400 dark:bg-blue-500/10 dark:text-blue-100'
              : 'border-slate-200 text-slate-700 hover:border-slate-300 dark:border-slate-700 dark:text-slate-200 dark:hover:border-slate-600'"
            :data-test="`cancel-reason-${value}`"
          >
            <input v-model="reason" type="radio" name="cancel-reason" :value="value" class="d-radio d-radio-sm d-radio-primary">
            <span>{{ t(`billing-cancel-reason-${value}`) }}</span>
          </label>
        </div>
      </fieldset>

      <label class="mt-5 block">
        <span class="text-sm font-medium text-slate-900 dark:text-white">
          {{ needsComment ? t('billing-cancel-comment-required') : t('billing-cancel-comment-label') }}
        </span>
        <textarea
          v-model="comment"
          class="d-textarea d-textarea-bordered mt-2 w-full text-sm"
          rows="3"
          :maxlength="MAX_COMMENT"
          :placeholder="t('billing-cancel-comment-placeholder')"
          data-test="cancel-comment"
        />
      </label>

      <p class="mt-4 rounded-lg bg-amber-50 p-3 text-sm text-amber-900 dark:bg-amber-500/10 dark:text-amber-200">
        {{ t('billing-cancel-period-end-note') }}
      </p>

      <div class="mt-6 flex flex-wrap justify-end gap-2">
        <button type="button" class="d-btn d-btn-ghost" :disabled="busy" @click="emit('close')">
          {{ t('billing-cancel-keep-plan') }}
        </button>
        <button type="submit" class="d-btn d-btn-error text-white" :disabled="!canSubmit" data-test="cancel-plan-confirm">
          <span v-if="isSubmitting" class="d-loading d-loading-spinner d-loading-sm" />
          {{ t('billing-cancel-confirm') }}
        </button>
      </div>
    </form>
  </BillingModal>
</template>
