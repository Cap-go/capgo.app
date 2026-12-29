<script setup lang="ts">
/**
 * PastDueBanner Component
 *
 * Shown in the dashboard shell when the current organization's subscription
 * renewal failed, so access gating never happens without an explanation.
 *
 * Visibility conditions:
 * - Stripe billing is enabled and external purchase flows are allowed
 * - The user can manage org billing (org.update_billing)
 * - The backend reports the org as past due
 */

import type { PastDueStatus } from '~/services/stripe'
import { computed, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { toast } from 'vue-sonner'
import CardFormModal from '~/components/billing/CardFormModal.vue'
import IconExclamationTriangle from '~/icons/alert-triangle.svg?component'
import { getLocalConfig, stripeEnabled } from '~/services/console'
import { isNativeAppStoreContext } from '~/services/nativeCompliance'
import { checkPermissions } from '~/services/permissions'
import { pushEvent } from '~/services/posthog'
import { formatStripeAmount, getPastDueStatus, payOpenInvoice } from '~/services/stripe'
import { isPendingOrganizationInvite, useOrganizationStore } from '~/stores/organization'

const { t } = useI18n()
const organizationStore = useOrganizationStore()
const config = getLocalConfig()
const hideExternalPurchaseFlows = isNativeAppStoreContext()

const pastDue = ref<PastDueStatus | null>(null)
const isPaying = ref(false)
// setup: save a new card then retry. invoice: pay the invoice with a new card directly.
const cardModalMode = ref<'setup' | 'invoice' | null>(null)
let lookupRun = 0

const currentOrg = computed(() => organizationStore.currentOrganization)
const orgId = computed(() => {
  const org = currentOrg.value
  if (!org || isPendingOrganizationInvite(org))
    return ''
  return org.gid
})

watch([orgId, () => !!stripeEnabled.value], async ([id, enabled]) => {
  const run = ++lookupRun
  pastDue.value = null
  if (!id || !enabled || hideExternalPurchaseFlows)
    return
  if (!await checkPermissions('org.update_billing', { orgId: id }) || run !== lookupRun)
    return
  const status = await getPastDueStatus(id)
  if (run !== lookupRun)
    return
  pastDue.value = status
  if (status?.past_due) {
    pushEvent('past_due_banner_shown', config.apiHost, {
      org_id: id,
      attempt_count: status.invoice?.attempt_count ?? 0,
    })
  }
}, { immediate: true })

const invoice = computed(() => pastDue.value?.invoice ?? null)
const showProcessingBanner = computed(() => !!pastDue.value?.payment_processing)
const showBanner = computed(() => !!pastDue.value?.past_due)

const formattedAmount = computed(() => invoice.value ? formatStripeAmount(invoice.value.amount_due, invoice.value.currency) : '')

const message = computed(() => formattedAmount.value
  ? t('past-due-banner-message-amount', { amount: formattedAmount.value })
  : t('past-due-banner-message'))

async function onPaid() {
  pastDue.value = null
  const id = orgId.value
  await organizationStore.fetchOrganizations()
  if (id)
    organizationStore.setCurrentOrganization(id)
}

// Retry with the saved card first; fall back to entering a new card in place.
async function retryPayment() {
  const requestOrgId = orgId.value
  isPaying.value = true
  try {
    const result = await payOpenInvoice(requestOrgId)
    if (requestOrgId !== orgId.value)
      return
    if (result.status === 'paid') {
      toast.success(t('billing-invoice-paid'))
      await onPaid()
      return
    }
    if (result.status === 'processing') {
      pastDue.value = {
        past_due: false,
        invoice: invoice.value,
        payment_processing: true,
      }
      toast.info(result.message || t('billing-invoice-payment-processing'))
      return
    }
    toast.error(result.message || t('billing-payment-failed'))
    // A card setup form opened during the retry already owns a Stripe SetupIntent.
    cardModalMode.value ??= 'invoice'
  }
  catch (error) {
    console.error('Cannot pay past-due invoice', error)
    toast.error(t('billing-payment-failed'))
  }
  finally {
    isPaying.value = false
  }
}

async function payNow() {
  if (isPaying.value)
    return
  pushEvent('past_due_banner_pay_clicked', config.apiHost, { org_id: orgId.value })
  await retryPayment()
}

function updateCard() {
  pushEvent('past_due_banner_update_card_clicked', config.apiHost, { org_id: orgId.value })
  cardModalMode.value ??= 'setup'
}

async function onCardSaved() {
  const mode = cardModalMode.value
  cardModalMode.value = null
  if (mode === 'invoice')
    await onPaid()
  else if (invoice.value)
    await retryPayment()
}
</script>

<template>
  <aside
    v-if="showProcessingBanner"
    class="relative z-20 flex w-full shrink-0 border-b border-sky-300 bg-sky-50 px-4 py-2.5 text-sky-950 sm:px-6 dark:border-sky-700/60 dark:bg-sky-950/60 dark:text-sky-100"
    role="status"
    data-test="past-due-banner-processing"
  >
    <div class="flex min-w-0 items-center gap-3">
      <IconExclamationTriangle class="h-5 w-5 shrink-0 text-sky-600 dark:text-sky-400" aria-hidden="true" />
      <div class="min-w-0">
        <p class="text-sm font-semibold">
          {{ t('past-due-banner-processing-message') }}
        </p>
        <p class="text-xs text-sky-900/80 dark:text-sky-200/80">
          {{ t('past-due-banner-processing-detail') }}
        </p>
      </div>
    </div>
  </aside>
  <aside
    v-else-if="showBanner"
    class="relative z-20 flex w-full shrink-0 flex-col gap-2 border-b border-amber-300 bg-amber-50 px-4 py-2.5 text-amber-950 sm:flex-row sm:items-center sm:justify-between sm:px-6 dark:border-amber-700/60 dark:bg-amber-950/60 dark:text-amber-100"
    role="alert"
    data-test="past-due-banner"
  >
    <div class="flex min-w-0 items-center gap-3">
      <IconExclamationTriangle class="h-5 w-5 shrink-0 text-amber-600 dark:text-amber-400" aria-hidden="true" />
      <div class="min-w-0">
        <p class="text-sm font-semibold">
          {{ message }}
        </p>
        <p class="text-xs text-amber-900/80 dark:text-amber-200/80">
          {{ t('past-due-banner-detail') }}
        </p>
      </div>
    </div>
    <div class="flex shrink-0 items-center gap-2">
      <button
        type="button"
        class="d-btn d-btn-sm d-btn-ghost text-amber-950 dark:text-amber-100"
        data-test="past-due-update-card"
        @click="updateCard"
      >
        {{ t('past-due-banner-update-card') }}
      </button>
      <button
        v-if="invoice"
        type="button"
        class="d-btn d-btn-sm d-btn-warning text-black"
        :disabled="isPaying"
        data-test="past-due-pay-now"
        @click="payNow"
      >
        <Spinner v-if="isPaying" inline class="size-4" />
        {{ t('past-due-banner-pay-now') }}
      </button>
    </div>
    <CardFormModal
      v-if="cardModalMode"
      :org-id="orgId"
      :mode="cardModalMode"
      :amount-label="formattedAmount"
      @close="cardModalMode = null"
      @saved="onCardSaved"
    />
  </aside>
</template>
