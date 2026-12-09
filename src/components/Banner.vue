<script setup lang="ts">
import { Capacitor } from '@capacitor/core'
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { useBillingPaidAt } from '~/composables/useBillingPaidAt'
import { useOrgPlanUsage } from '~/composables/useOrgPlanUsage'

import { stripeEnabled } from '~/services/console'
import { useOrganizationStore } from '~/stores/organization'
import { orgBillingStatusLabelKey, resolveOrgBillingStatus } from '~/utils/organizationBilling'

const props = defineProps({
  text: { type: String, default: '' },
  color: { type: String, default: '' },
  desktop: { type: Boolean, default: false },
  darkSurface: { type: Boolean, default: false },
})

const { t } = useI18n()
const organizationStore = useOrganizationStore()
const isMobile = Capacitor.isNativePlatform()
const lacksSecurityAccess = computed(() => {
  const org = organizationStore.currentOrganization
  const lacks2FA = org?.enforcing_2fa === true && org?.['2fa_has_access'] === false
  const lacksPassword = org?.password_policy_config?.enabled === true && org?.password_has_access === false
  return lacks2FA || lacksPassword
})
const statusOptions = computed(() => ({
  stripeEnabled: !!stripeEnabled.value,
  lacksSecurityAccess: lacksSecurityAccess.value,
  organizationFailed: !!organizationStore.currentOrganizationFailed,
}))
// Usage can only turn a running trial or an active plan into the near-limit
// warning, so other states skip the lookup.
const usageOrgId = computed(() => {
  const org = organizationStore.currentOrganization
  const kind = resolveOrgBillingStatus(org, statusOptions.value).kind
  if ((kind !== 'trial' && kind !== 'plan_active') || Number(org?.credit_available ?? 0) > 0)
    return undefined
  return org?.gid
})
const statsUpdatedAt = computed(() => organizationStore.currentOrganization?.stats_updated_at)
const { usage } = useOrgPlanUsage(usageOrgId, statsUpdatedAt)
const status = computed(() => resolveOrgBillingStatus(organizationStore.currentOrganization, {
  ...statusOptions.value,
  usage: usage.value,
}))
// Only look up trial history once the trial is over: direct-offer orgs never
// had a trial, so they see "Choose a plan" instead of "Trial over".
const trialOverOrgId = computed(() => status.value.kind === 'trial_over' ? organizationStore.currentOrganization?.gid : undefined)
const { trialSkipped } = useBillingPaidAt(trialOverOrgId, isMobile)
const showNoTrialStatus = computed(() => status.value.kind === 'trial_over' && trialSkipped.value)
const billingCtaHref = computed(() => {
  if (isMobile)
    return '/settings/organization/usage'
  if (status.value.cta === 'go_credits')
    return '/settings/organization/credits'
  return '/settings/organization/plans'
})
const billingCtaLabel = computed(() => {
  if (isMobile)
    return t('see-usage')
  if (status.value.cta === 'go_credits')
    return t('manage')
  return t('upgrade')
})

const showBanner = computed(() => status.value.kind !== 'hidden')
const showCta = computed(() => status.value.cta !== 'none')

const statusLabel = computed(() => {
  if (showNoTrialStatus.value)
    return t('choose-a-plan')
  const key = orgBillingStatusLabelKey(status.value.kind, status.value.inTrial)
  return key ? t(key) : ''
})

const statusDetail = computed(() => {
  if (showNoTrialStatus.value)
    return t('no-trial-money-back-guarantee-description')
  if (status.value.kind === 'near_limit') {
    const metric = t(`plan-usage-metric-${status.value.usageMetric}`)
    const percent = status.value.usagePercent ?? 0
    if (!status.value.inTrial)
      return t('plan-near-limit-detail', { percent, metric })
    if (status.value.trialDaysLeft === 1)
      return t('trial-near-limit-detail-one-day', { percent, metric })
    return t('trial-near-limit-detail', { percent, metric, count: status.value.trialDaysLeft })
  }
  if (status.value.kind === 'limit_reached' && status.value.inTrial)
    return t('trial-limit-reached-detail')
  if (status.value.kind !== 'trial')
    return null
  if (status.value.trialDaysLeft === 1)
    return t('one-day-left')
  return t('trial-days-left', { count: status.value.trialDaysLeft })
})

// Narrow screens fit only the badge and the button for the usage warning;
// the full sentence stays in the title and aria label.
const statusDetailCompact = computed(() => status.value.kind === 'near_limit' ? null : statusDetail.value)

const statusAriaLabel = computed(() => {
  if (statusDetail.value)
    return `${statusLabel.value}, ${statusDetail.value}`
  return statusLabel.value
})

// Trials use the warning style for their whole length: conversion during the
// trial was highest while the navbar showed a yellow status and Upgrade button.
const badgeClass = computed(() => {
  switch (status.value.tone) {
    case 'critical':
      return 'd-badge-error text-white'
    case 'trial':
    case 'warning':
      return 'd-badge-warning text-black'
    case 'success':
      return 'd-badge-success text-black'
    default:
      return 'd-badge-ghost'
  }
})

const detailColor = computed(() => {
  if (status.value.tone === 'critical')
    return props.darkSurface ? 'text-red-700 dark:text-red-300 lg:text-red-300' : 'text-red-700 dark:text-red-300'
  return props.darkSurface ? 'text-amber-700 dark:text-amber-300 lg:text-amber-300' : 'text-amber-700 dark:text-amber-300'
})

const bannerColor = computed(() => {
  if (status.value.tone === 'critical')
    return 'd-btn-error text-white'
  if (status.value.tone === 'warning' || status.value.kind === 'trial')
    return 'd-btn-warning text-black'
  if (status.value.cta === 'none')
    return ''
  return 'd-btn-success text-black'
})
</script>

<template>
  <!-- Desktop inline version -->
  <div
    v-if="props.desktop && showBanner"
    class="flex items-center ml-auto space-x-2 sm:space-x-3 min-w-0 max-w-[50vw] lg:max-w-full overflow-hidden"
    data-test="org-billing-banner"
  >
    <component
      :is="showCta ? 'div' : 'a'"
      v-bind="showCta ? {} : { href: billingCtaHref }"
      :role="showCta ? 'status' : undefined"
      class="flex items-center gap-2 min-w-0 flex-1 overflow-hidden"
      :class="showCta ? '' : 'rounded-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-azure-500'"
      :aria-label="statusAriaLabel"
      :title="statusAriaLabel"
    >
      <span
        class="d-badge d-badge-sm font-semibold shrink-0 max-w-full truncate"
        :class="badgeClass"
        data-test="org-billing-status"
        :title="statusLabel"
      >
        {{ statusLabel }}
      </span>
      <span
        v-if="statusDetail"
        :class="[statusDetailCompact ? '' : 'hidden sm:inline', detailColor]"
        class="text-xs font-semibold truncate min-w-0 sm:text-sm"
        data-test="org-billing-detail"
        :title="statusDetail"
      >
        <span v-if="statusDetailCompact" class="sm:hidden">{{ statusDetailCompact }}</span>
        <span class="hidden sm:inline">{{ statusDetail }}</span>
      </span>
    </component>
    <a
      v-if="showCta"
      :href="billingCtaHref"
      class="shrink-0 whitespace-nowrap border-none d-btn d-btn-xs sm:d-btn-sm"
      :class="bannerColor"
      data-test="org-billing-cta"
    >
      {{ billingCtaLabel }}
    </a>
  </div>

  <!-- Mobile/original version -->
  <div
    v-else-if="!props.desktop && showBanner"
    class="flex gap-2 justify-end items-center px-2 bg-gray-200 sm:px-4 min-h-12 sm:min-h-16 dark:bg-gray-800/90 min-w-0 w-full overflow-hidden"
    data-test="org-billing-banner"
  >
    <component
      :is="showCta ? 'div' : 'a'"
      v-bind="showCta ? {} : { href: billingCtaHref }"
      :role="showCta ? 'status' : undefined"
      class="flex items-center gap-2 min-w-0 flex-1 overflow-hidden"
      :class="showCta ? '' : 'rounded-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-azure-500'"
      :aria-label="statusAriaLabel"
      :title="statusAriaLabel"
    >
      <span
        class="d-badge d-badge-sm font-semibold shrink-0 max-w-full truncate"
        :class="badgeClass"
        data-test="org-billing-status"
        :title="statusLabel"
      >
        {{ statusLabel }}
      </span>
      <span
        v-if="statusDetail"
        :class="[statusDetailCompact ? '' : 'hidden sm:inline', detailColor]"
        class="text-xs font-medium truncate min-w-0 sm:text-base"
        data-test="org-billing-detail"
        :title="statusDetail"
      >
        <span v-if="statusDetailCompact" class="sm:hidden">{{ statusDetailCompact }}</span>
        <span class="hidden sm:inline">{{ statusDetail }}</span>
      </span>
    </component>
    <a
      v-if="showCta"
      :href="billingCtaHref"
      class="ml-2 shrink-0 whitespace-nowrap border-none d-btn d-btn-xs sm:d-btn-sm"
      :class="bannerColor"
      data-test="org-billing-cta"
    >
      {{ billingCtaLabel }}
    </a>
  </div>
</template>
