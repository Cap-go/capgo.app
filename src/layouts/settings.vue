<script setup lang="ts">
import { watchEffect } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import FailedCard from '~/components/FailedCard.vue'
import RbacPermissionOnlyModal from '~/components/RbacPermissionOnlyModal.vue'
import Tabs from '~/components/Tabs.vue'
import { isNativeChromeEnabled } from '~/composables/useNativeChrome'
import { useSettingsNav } from '~/composables/useSettingsNav'
import { stripeEnabled } from '~/services/console'

const router = useRouter()
const route = useRoute()

const {
  hideExternalPurchaseFlows,
  shouldBlockContent,
  nativeScopeTabs,
  activeNativeTab,
  adminOnlyRouteGate,
  showAdminOnlyModal,
  handleSettingsSelect,
} = useSettingsNav()

watchEffect(() => {
  if (!stripeEnabled.value || hideExternalPurchaseFlows) {
    const path = route.path.replace(/\/$/, '')
    const billingPaths = [
      ...(hideExternalPurchaseFlows ? [] : ['/settings/organization/usage']),
      '/settings/organization/billing',
      '/settings/organization/credits',
      '/settings/organization/plans',
      '/billing',
    ]
    if (billingPaths.some(p => path === p || path.startsWith(`${p}/`)))
      void router.replace(hideExternalPurchaseFlows ? '/settings/organization/usage' : '/settings/organization')
  }
})
</script>

<template>
  <div class="flex flex-col flex-1 h-full min-h-0 overflow-hidden">
    <!-- Native Capacitor chrome uses Tabs for both native navbar segments and older-binary fallbacks; web uses breadcrumbs + sidebar. -->
    <Tabs
      v-if="isNativeChromeEnabled && nativeScopeTabs.length > 0"
      :tabs="nativeScopeTabs"
      :active-tab="activeNativeTab"
      no-wrap
      @update:active-tab="handleSettingsSelect"
    />
    <div class="flex flex-1 flex-col md:flex-row w-full min-h-0 overflow-hidden bg-slate-50 dark:bg-slate-800/40">
      <main class="flex relative flex-1 min-w-0 min-h-0 mt-0 overflow-hidden">
        <div
          data-native-scroll
          class="flex-1 w-full min-h-0 px-0 pt-2 mx-auto mb-8 overflow-y-auto sm:px-6 md:pt-4 lg:px-8 max-w-9xl"
          :class="{ 'blur-sm pointer-events-none select-none': showAdminOnlyModal }"
        >
          <!-- Show FailedCard instead of normal content when security compliance is required -->
          <FailedCard v-if="shouldBlockContent" />
          <RouterView v-else class="w-full" />
        </div>
        <!-- Permission modal for security-sensitive org routes reached without access -->
        <RbacPermissionOnlyModal
          v-if="showAdminOnlyModal && adminOnlyRouteGate"
          :title="adminOnlyRouteGate.title"
          :permission="adminOnlyRouteGate.permission"
        />
      </main>
    </div>
  </div>
</template>
