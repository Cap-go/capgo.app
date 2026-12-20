<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { useRoute, useRouter } from 'vue-router'
import { toast } from 'vue-sonner'
import IconKey from '~/icons/key.svg?component'
import IconShieldCheck from '~/icons/shield-check.svg?component'
import IconXCircle from '~/icons/x-circle.svg?component'
import { isNativeAppStoreContext } from '~/services/nativeCompliance'
import { useOrganizationStore } from '~/stores/organization'
import { handleNavigationClick, resolveRouterHref } from '~/utils/navigationLink'

const { t } = useI18n()
const router = useRouter()
const route = useRoute()
const organizationStore = useOrganizationStore()
const hideExternalPurchaseFlows = isNativeAppStoreContext()
const plansHref = resolveRouterHref(router, '/settings/organization/plans')
const changePasswordHref = resolveRouterHref(router, '/settings/account/change-password')
const accountSetup2faHref = resolveRouterHref(router, '/settings/account?setup2fa=true')

// 2FA enforcement comes first: the password check only accepts members who
// already meet the org's 2FA requirement.
const needs2FASetup = computed(() => {
  const org = organizationStore.currentOrganization
  return org?.enforcing_2fa === true && org?.['2fa_has_access'] === false
})

// Password policy comes after 2FA and before subscription
const needsPasswordUpdate = computed(() => {
  const org = organizationStore.currentOrganization
  return !needs2FASetup.value && org?.password_policy_config?.enabled && org?.password_has_access === false
})

// Show copy org ID button when in organization settings
const showCopyOrgId = computed(() => {
  return route.path.startsWith('/settings/organization')
})

function goToPlans() {
  router.push('/settings/organization/plans')
}

function goToChangePassword() {
  router.push('/settings/account/change-password')
}

function goToAccountSettings() {
  router.push('/settings/account?setup2fa=true')
}

async function copyOrgId() {
  const orgId = organizationStore.currentOrganization?.gid
  if (!orgId)
    return

  try {
    await navigator.clipboard.writeText(orgId)
    toast.success(t('copied-to-clipboard'))
  }
  catch (err) {
    console.error('Failed to copy:', err)
    toast.error(t('cannot-copy'))
  }
}
</script>

<template>
  <!-- 2FA Setup Required Card -->
  <div v-if="needs2FASetup" class="p-8 mx-auto mt-6 mb-6 max-w-2xl bg-amber-50 rounded-xl border border-orange-200 dark:bg-amber-900/20 dark:border-amber-800">
    <div class="flex items-start">
      <div class="shrink-0">
        <IconShieldCheck class="w-8 h-8 text-amber-500 dark:text-amber-400" />
      </div>
      <div class="flex-1 ml-4">
        <h3 class="text-lg font-semibold text-amber-800 dark:text-amber-100">
          {{ t('2fa-setup-required') }}
        </h3>
        <div class="mt-3 text-base text-amber-700 dark:text-amber-300">
          <p>{{ t('2fa-setup-org-access') }}</p>
        </div>
        <div class="flex flex-wrap gap-3 mt-6">
          <a
            :href="accountSetup2faHref"
            class="d-btn d-btn-warning"
            @click="handleNavigationClick($event, goToAccountSettings)"
          >
            {{ t('setup-2fa-now') }}
          </a>
          <button
            v-if="showCopyOrgId"
            type="button"
            class="d-btn d-btn-outline d-btn-warning"
            @click="copyOrgId"
          >
            {{ t('copy-organization-id') }}
          </button>
        </div>
      </div>
    </div>
  </div>

  <!-- Password Update Required Card -->
  <div v-else-if="needsPasswordUpdate" class="p-8 mx-auto mt-6 mb-6 max-w-2xl bg-amber-50 rounded-xl border border-orange-200 dark:bg-amber-900/20 dark:border-amber-800">
    <div class="flex items-start">
      <div class="shrink-0">
        <IconKey class="w-8 h-8 text-amber-500 dark:text-amber-400" />
      </div>
      <div class="flex-1 ml-4">
        <h3 class="text-lg font-semibold text-amber-800 dark:text-amber-100">
          {{ t('password-policy-required') }}
        </h3>
        <div class="mt-3 text-base text-amber-700 dark:text-amber-300">
          <p>{{ t('password-update-org-access') }}</p>
        </div>
        <div class="flex flex-wrap gap-3 mt-6">
          <a
            :href="changePasswordHref"
            class="d-btn d-btn-warning"
            @click="handleNavigationClick($event, goToChangePassword)"
          >
            {{ t('update-password-now') }}
          </a>
          <button
            v-if="showCopyOrgId"
            type="button"
            class="d-btn d-btn-outline d-btn-warning"
            @click="copyOrgId"
          >
            {{ t('copy-organization-id') }}
          </button>
        </div>
      </div>
    </div>
  </div>

  <!-- Error Alert for Non-paying Users (only show if no password issue or 2FA issue) -->
  <div v-else-if="organizationStore.currentOrganizationFailed" class="p-8 mx-auto mt-6 mb-6 max-w-2xl bg-red-50 rounded-xl border border-red-200 dark:bg-red-900/20 dark:border-red-900/60">
    <div class="flex items-start">
      <div class="shrink-0">
        <IconXCircle class="w-8 h-8 text-red-400" />
      </div>
      <div class="flex-1 ml-4">
        <h3 class="text-lg font-semibold text-red-800 dark:text-red-200">
          {{ t('subscription-required') }}
        </h3>
        <div class="mt-3 text-base text-red-700 dark:text-red-300">
          <p>{{ t(hideExternalPurchaseFlows ? 'plan-failed-native-description' : 'plan-failed-description') }}</p>
        </div>
        <div v-if="!hideExternalPurchaseFlows" class="mt-6">
          <a
            :href="plansHref"
            class="d-btn d-btn-error"
            @click="handleNavigationClick($event, goToPlans)"
          >
            {{ t('plan-upgrade-v2') }}
          </a>
        </div>
      </div>
    </div>
  </div>
</template>
