<script setup lang="ts">
import { useMediaQuery } from '@vueuse/core'
import { computed, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { useRoute } from 'vue-router'
import PaymentRequiredModal from '~/components/PaymentRequiredModal.vue'
import SectionSubNav from '~/components/SectionSubNav.vue'
import Tabs from '~/components/Tabs.vue'
import UnpaidState from '~/components/UnpaidState.vue'
import { useAppSectionNav } from '~/composables/useAppSectionNav'
import { nativeNavbarSegmentsSupported } from '~/composables/useNativeChrome'
import { useOrganizationStore } from '~/stores/organization'

const { t } = useI18n()
const route = useRoute()
const organizationStore = useOrganizationStore()
const isDesktop = useMediaQuery('(min-width: 1024px)')
const isResolvingAppOrganization = ref(false)
const appOrganizationError = ref<string | null>(null)
const resolvedAppId = ref('')
let appOrganizationResolveRun = 0

const {
  appId,
  isOrgUnpaid,
  tabs,
  secondaryTabType,
  secondaryTabs,
  secondaryGroups,
  activeTab,
  activeSecondaryTab,
  handleTab,
  handleSecondaryTab,
} = useAppSectionNav()

async function resolveAppOrganization(targetAppId: string) {
  const run = ++appOrganizationResolveRun
  if (!targetAppId) {
    isResolvingAppOrganization.value = false
    appOrganizationError.value = null
    resolvedAppId.value = ''
    return
  }

  if (organizationStore.appsCatalogError) {
    resolvedAppId.value = ''
    appOrganizationError.value = t('error-loading-data')
    isResolvingAppOrganization.value = false
    return
  }

  if (organizationStore.appsCatalogLoading) {
    resolvedAppId.value = ''
    appOrganizationError.value = null
    isResolvingAppOrganization.value = true
    return
  }

  isResolvingAppOrganization.value = true
  appOrganizationError.value = null
  try {
    await organizationStore.awaitInitialLoad()
    if (run !== appOrganizationResolveRun || appId.value !== targetAppId)
      return

    if (organizationStore.appsCatalogError) {
      resolvedAppId.value = ''
      appOrganizationError.value = t('error-loading-data')
      return
    }
    if (organizationStore.appsCatalogLoading) {
      resolvedAppId.value = ''
      return
    }

    const appOrganization = organizationStore.getOrgByAppId(targetAppId)
    if (appOrganization && organizationStore.currentOrganization?.gid !== appOrganization.gid)
      organizationStore.setCurrentOrganization(appOrganization.gid)
    resolvedAppId.value = targetAppId
  }
  catch {
    if (run !== appOrganizationResolveRun || appId.value !== targetAppId)
      return
    resolvedAppId.value = ''
    appOrganizationError.value = t('error-loading-data')
  }
  finally {
    if (run === appOrganizationResolveRun && appId.value === targetAppId && !organizationStore.appsCatalogLoading)
      isResolvingAppOrganization.value = false
  }
}

async function retryAppOrganizationResolution() {
  const targetAppId = appId.value
  if (!targetAppId || isResolvingAppOrganization.value || organizationStore.appsCatalogLoading)
    return
  appOrganizationError.value = null
  isResolvingAppOrganization.value = true
  try {
    await organizationStore.retryAppsCatalogLoad()
  }
  catch {
    if (appId.value === targetAppId) {
      resolvedAppId.value = ''
      appOrganizationError.value = t('error-loading-data')
      isResolvingAppOrganization.value = false
    }
    return
  }
  if (appId.value !== targetAppId)
    return
  await resolveAppOrganization(targetAppId)
}

watch(
  [
    appId,
    () => organizationStore.appsCatalogVersion,
    () => organizationStore.appsCatalogError,
    () => organizationStore.appsCatalogLoading,
  ],
  ([targetAppId]) => {
    void resolveAppOrganization(targetAppId)
  },
  { immediate: true },
)

// Check if we're on a settings page (which should not show the payment modal)
const isOnSettingsPage = computed(() => {
  // Only the settings root is payment-exempt. Access stays gated like before.
  return /^\/app\/[^/]+\/settings\/?$/.test(route.path)
})

// These list pages only ever show a blurred empty table behind the modal when
// the org is unpaid, which never explains why. On those routes the layout shows
// a clear unpaid state instead: it names the reason and links to the plans page.
const isUnpaidStateRoute = computed(() => {
  return /^\/app\/[^/]+\/(?:bundles|channels|devices|builds|notifications(?:\/(?:broadcasts|api))?)\/?$/.test(route.path)
})

// Replace the page with the unpaid state when the org is unpaid and the route
// supports it. The RouterView is not rendered, so the page loads no data.
const canEvaluatePaymentGate = computed(() => {
  return !isResolvingAppOrganization.value
    && !organizationStore.appsCatalogLoading
    && !organizationStore.appsCatalogError
    && !appOrganizationError.value
    && (!appId.value || resolvedAppId.value === appId.value)
})

const showUnpaidState = computed(() => {
  return canEvaluatePaymentGate.value && isOrgUnpaid.value && isUnpaidStateRoute.value
})

// Show payment overlay only when org is unpaid, not on a settings page, and the
// page is not already replaced by the unpaid state above.
const showPaymentOverlay = computed(() => {
  return canEvaluatePaymentGate.value && isOrgUnpaid.value && !isOnSettingsPage.value && !isUnpaidStateRoute.value
})
</script>

<template>
  <div class="flex flex-col flex-1 h-full min-h-0 overflow-hidden">
    <!-- Desktop web navigates app sections from Sidebar + Navbar breadcrumbs; keep Tabs on < lg and native Capacitor chrome. -->
    <Tabs
      v-if="nativeNavbarSegmentsSupported || !isDesktop"
      :tabs="tabs"
      :active-tab="activeTab"
      :secondary-tabs="secondaryTabs"
      :secondary-active-tab="activeSecondaryTab"
      no-wrap
      @update:active-tab="handleTab"
      @update:secondary-active-tab="handleSecondaryTab"
    />
    <div class="flex flex-1 flex-col md:flex-row w-full min-h-0 mt-0 overflow-hidden bg-slate-50 dark:bg-slate-800/40">
      <SectionSubNav
        v-if="secondaryGroups.length > 0 && !isDesktop && !nativeNavbarSegmentsSupported && !appOrganizationError && !showUnpaidState"
        :groups="secondaryGroups"
        :active-key="activeSecondaryTab"
        :label="secondaryTabType ? t(secondaryTabType) : t('pages')"
        width-class="md:w-44"
        data-test="app-section-subnav"
        @select="handleSecondaryTab"
      />
      <main class="relative flex flex-1 min-w-0 min-h-0 overflow-hidden">
        <div v-if="appOrganizationError" data-test="app-org-resolve-error" role="alert" class="flex flex-col items-center justify-center flex-1 gap-3 px-6 py-12 text-center">
          <p class="text-sm text-rose-700 dark:text-rose-300">
            {{ appOrganizationError }}
          </p>
          <button
            type="button"
            data-test="app-org-resolve-retry"
            class="px-4 py-2 text-sm font-medium text-white bg-indigo-600 rounded-md hover:bg-indigo-700"
            @click="retryAppOrganizationResolution"
          >
            {{ t('retry') }}
          </button>
        </div>
        <div v-else-if="showUnpaidState" data-native-scroll class="flex-1 w-full min-h-0 mx-auto overflow-y-auto">
          <UnpaidState />
        </div>
        <template v-else>
          <div
            data-native-scroll
            class="flex-1 w-full min-h-0 mx-auto"
            :class="showPaymentOverlay ? 'overflow-hidden blur-sm pointer-events-none select-none' : 'overflow-y-auto'"
          >
            <RouterView class="w-full" />
          </div>
          <PaymentRequiredModal v-if="showPaymentOverlay" />
        </template>
      </main>
    </div>
  </div>
</template>
