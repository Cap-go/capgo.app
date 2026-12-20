<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { useRouter } from 'vue-router'
import { useBillingPaidAt } from '~/composables/useBillingPaidAt'
import IconAlertTriangle from '~/icons/alert-triangle.svg?component'
import IconCreditCard from '~/icons/credit-card.svg?component'
import { isNativeAppStoreContext } from '~/services/nativeCompliance'
import { resolveUnpaidCopyVariant } from '~/services/paymentRequired'
import { useOrganizationStore } from '~/stores/organization'
import { handleNavigationClick, resolveRouterHref } from '~/utils/navigationLink'

const { t } = useI18n()
const router = useRouter()
const hideExternalPurchaseFlows = isNativeAppStoreContext()
const organizationStore = useOrganizationStore()
const billingOrgId = computed(() => organizationStore.currentOrganization?.gid)
const { paidAt, trialSkipped } = useBillingPaidAt(billingOrgId, hideExternalPurchaseFlows)
const copyVariant = computed(() => resolveUnpaidCopyVariant({
  isNative: hideExternalPurchaseFlows,
  paidAt: paidAt.value,
  trialSkipped: trialSkipped.value,
}))
// Direct-offer orgs never had a trial: invite them to start instead of saying it ended.
const showNoTrialCopy = computed(() => copyVariant.value === 'no_trial')
const showExpiredTrialCopy = computed(() => copyVariant.value === 'expired_trial')
const plansHref = resolveRouterHref(router, '/settings/organization/plans')

function goToPlans() {
  router.push('/settings/organization/plans')
}
</script>

<template>
  <div class="flex absolute inset-0 z-10 flex-col justify-center items-center bg-white/60 dark:bg-gray-900/60">
    <div class="p-8 text-center bg-white rounded-xl border shadow-xl dark:bg-gray-800 border-amber-200 dark:border-amber-700">
      <div class="flex justify-center mb-4">
        <div class="flex justify-center items-center w-16 h-16 bg-amber-100 rounded-full dark:bg-amber-900/30">
          <IconAlertTriangle class="w-8 h-8 text-amber-500" />
        </div>
      </div>
      <h2 class="mb-2 text-2xl font-bold text-gray-900 dark:text-white">
        {{ t(showNoTrialCopy ? 'no-trial-choose-plan-title' : showExpiredTrialCopy ? 'trial-ended-title' : 'subscription-required') }}
      </h2>
      <div v-if="showNoTrialCopy" class="mb-6 max-w-sm text-gray-600 dark:text-gray-400">
        <p>{{ t('no-trial-choose-plan-description') }}</p>
        <p class="mt-2 text-sm font-medium text-gray-700 dark:text-gray-300" data-test="trial-card-required-note">
          {{ t('trial-card-required-description') }}
        </p>
      </div>
      <i18n-t v-else-if="showExpiredTrialCopy" keypath="trial-ended-description" tag="p" class="mb-6 max-w-sm text-gray-600 dark:text-gray-400">
        <template #supportEmail>
          <a href="mailto:support@capgo.app" class="d-link font-medium text-amber-700 underline dark:text-amber-400">support@capgo.app</a>
        </template>
      </i18n-t>
      <p v-else class="mb-6 max-w-sm text-gray-600 dark:text-gray-400">
        {{ t(hideExternalPurchaseFlows ? 'plan-failed-native-description' : 'plan-failed-description') }}
      </p>
      <a
        v-if="!hideExternalPurchaseFlows"
        :href="plansHref"
        class="d-btn d-btn-warning"
        @click="handleNavigationClick($event, goToPlans)"
      >
        <IconCreditCard class="w-5 h-5" />
        {{ t(showNoTrialCopy || showExpiredTrialCopy ? 'choose-a-plan' : 'plan-upgrade-v2') }}
      </a>
    </div>
  </div>
</template>
