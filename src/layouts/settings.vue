<script setup lang="ts">
import type { Tab } from '~/components/comp_def'
import { useMediaQuery } from '@vueuse/core'
import { watchEffect } from 'vue'
import { useI18n } from 'vue-i18n'
import { useRoute, useRouter } from 'vue-router'
import FailedCard from '~/components/FailedCard.vue'
import RbacPermissionOnlyModal from '~/components/RbacPermissionOnlyModal.vue'
import SectionSubNav from '~/components/SectionSubNav.vue'
import { nativeNavbarSegmentsSupported, useNativeNavbarSegments } from '~/composables/useNativeChrome'
import { useSettingsNav } from '~/composables/useSettingsNav'
import { stripeEnabled } from '~/services/console'

const { t } = useI18n()
const router = useRouter()
const route = useRoute()
const isDesktop = useMediaQuery('(min-width: 1024px)')

const {
  hideExternalPurchaseFlows,
  shouldBlockContent,
  settingsGroups,
  activeSettingsKey,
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

function segmentItems(tabs: Tab[]) {
  return tabs.map((tab) => {
    const label = t(tab.label)
    return { id: tab.key, title: label.charAt(0).toUpperCase() + label.slice(1) }
  })
}

useNativeNavbarSegments({
  groups: () => {
    const items = segmentItems(nativeScopeTabs.value)
    if (items.length === 0)
      return []
    const style = items.length >= 4 || items.some(item => item.title.length > 12) ? 'scroll' as const : 'segmented' as const
    return [{ id: 'primary', style, items, selectedId: activeNativeTab.value }]
  },
  select: (_groupId, id) => {
    handleSettingsSelect(id)
  },
})
</script>

<template>
  <div class="flex flex-col flex-1 h-full min-h-0 overflow-hidden">
    <div
      class="flex flex-1 flex-col md:flex-row w-full min-h-0 overflow-hidden bg-slate-50 dark:bg-slate-800/40"
      :class="{ 'border-t border-slate-200 dark:border-slate-700/80 lg:border-t-0': !nativeNavbarSegmentsSupported }"
    >
      <SectionSubNav
        v-if="!isDesktop && !nativeNavbarSegmentsSupported"
        :groups="settingsGroups"
        :active-key="activeSettingsKey"
        :label="t('settings')"
        width-class="md:w-48"
        data-test="settings-navigation"
        @select="handleSettingsSelect"
      />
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
