<script setup lang="ts">
import type { Ref } from 'vue'
import type { Tab } from '~/components/comp_def'
import type { SectionSubNavGroup, SectionSubNavItem } from '~/utils/sectionSubNav'
import { computedAsync } from '@vueuse/core'
import { computed, ref, watchEffect } from 'vue'
import { useI18n } from 'vue-i18n'
import { useRoute, useRouter } from 'vue-router'
import IconBilling from '~icons/mingcute/bill-fill'
import FailedCard from '~/components/FailedCard.vue'
import RbacPermissionOnlyModal from '~/components/RbacPermissionOnlyModal.vue'
import SectionSubNav from '~/components/SectionSubNav.vue'
import { isNativeChromeEnabled, nativeNavbarSegmentsSupported, useNativeNavbarSegments } from '~/composables/useNativeChrome'
import { accountTabs } from '~/constants/accountTabs'
import { organizationTabs as baseOrgTabs } from '~/constants/organizationTabs'
import { stripeEnabled } from '~/services/console'
import { isNativeAppStoreContext } from '~/services/nativeCompliance'
import { checkPermissions } from '~/services/permissions'
import { useOrganizationStore } from '~/stores/organization'
import { findActiveTabKey } from '~/utils/organizationTabs'
import { groupTabsBySection } from '~/utils/sectionSubNav'

const { t } = useI18n()
const organizationStore = useOrganizationStore()
const router = useRouter()
const route = useRoute()
const hideExternalPurchaseFlows = isNativeAppStoreContext()

const restrictedPurchaseKeys = new Set([
  '/billing',
  '/settings/organization/billing',
  '/settings/organization/credits',
  '/settings/organization/plans',
])

// Check if user needs to setup 2FA or update password for organization access
const needsSecurityCompliance = computed(() => {
  const org = organizationStore.currentOrganization
  const needs2FA = org?.enforcing_2fa === true && org?.['2fa_has_access'] === false
  const needsPassword = org?.password_policy_config?.enabled && org?.password_has_access === false
  return needs2FA || needsPassword
})

// Only block organization settings, not account settings (user needs access to account to fix the issue)
const shouldBlockContent = computed(() => {
  return needsSecurityCompliance.value && route.path.startsWith('/settings/organization')
})

function withoutRestrictedPurchaseTabs(tabs: Tab[]): Tab[] {
  return hideExternalPurchaseFlows ? tabs.filter(tab => !restrictedPurchaseKeys.has(tab.key)) : tabs
}

const organizationTabs = ref<Tab[]>(withoutRestrictedPurchaseTabs([...baseOrgTabs])) as Ref<Tab[]>

const canReadBilling = computedAsync(async () => {
  const orgId = organizationStore.currentOrganization?.gid
  if (!orgId)
    return false
  return await checkPermissions('org.read_billing', { orgId })
}, false)

const auditLogsAccessEvaluating = ref(false)
const canReadAuditLogs = computedAsync(async () => {
  const orgId = organizationStore.currentOrganization?.gid
  if (!orgId)
    return false
  return await checkPermissions('org.read_audit', { orgId })
}, false, { evaluating: auditLogsAccessEvaluating })

const securityAccessEvaluating = ref(false)
const canManageSecurity = computedAsync(async () => {
  const orgId = organizationStore.currentOrganization?.gid
  if (!orgId)
    return false
  return await checkPermissions('org.update_settings', { orgId })
}, false, { evaluating: securityAccessEvaluating })

// Security-sensitive org routes are gated by their own RBAC permission. When the
// current user lacks it (e.g. reached the route via a direct link), show a modal
// explaining what access is needed and who can grant it.
const adminOnlyRouteGate = computed(() => {
  const path = route.path.replace(/\/$/, '')
  if (path === '/settings/organization/security') {
    return { permission: 'org.update_settings' as const, title: t('security-access-required'), hasAccess: canManageSecurity.value, evaluating: securityAccessEvaluating.value }
  }
  if (path === '/settings/organization/audit-logs' || path === '/settings/organization/auditlogs') {
    return { permission: 'org.read_audit' as const, title: t('audit-access-required'), hasAccess: canReadAuditLogs.value, evaluating: auditLogsAccessEvaluating.value }
  }
  return null
})

// Don't flash the modal while the permission check is still resolving.
const showAdminOnlyModal = computed(() => {
  const gate = adminOnlyRouteGate.value
  return !!gate && !gate.evaluating && !gate.hasAccess
})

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
      router.replace(hideExternalPurchaseFlows ? '/settings/organization/usage' : '/settings/organization')
  }
})

watchEffect(() => {
  const canSeeBilling = stripeEnabled.value && canReadBilling.value
  const hidden = new Set<string>()
  if (!organizationStore.currentOrganization?.gid)
    hidden.add('/settings/organization/groups')
  if (!canManageSecurity.value)
    hidden.add('/settings/organization/security')
  if (!canSeeBilling) {
    hidden.add('/settings/organization/plans')
    hidden.add('/settings/organization/credits')
    hidden.add('/settings/organization/usage')
  }
  if (!canReadAuditLogs.value)
    hidden.add('/settings/organization/auditlogs')

  const tabs = withoutRestrictedPurchaseTabs(baseOrgTabs.filter(tab => !hidden.has(tab.key)))
  // The Stripe portal sits right after Credits, with the other billing pages.
  if (canSeeBilling && !hideExternalPurchaseFlows) {
    const creditsIndex = tabs.findIndex(tab => tab.key === '/settings/organization/credits')
    tabs.splice(creditsIndex + 1, 0, { label: 'billing-portal-tab', icon: IconBilling, key: '/settings/organization/billing', group: 'billing' })
  }
  organizationTabs.value = tabs
})

const isOrganizationSettings = computed(() => {
  const path = route.path
  return path.startsWith('/settings/organization') || path === '/billing' || path.startsWith('/billing/')
})

const canShowOrgSettingsNav = computed(() => !shouldBlockContent.value && !!organizationStore.currentOrganization)

// Standard DevTools settings nav: all Organization groups and Account pages
// live together in one grouped vertical sidebar (and a grouped section picker
// on mobile), so every setting is visible and one click away.
const settingsGroups = computed<SectionSubNavGroup[]>(() => {
  const groups: SectionSubNavGroup[] = []

  if (canShowOrgSettingsNav.value) {
    const orgItems: SectionSubNavItem[] = organizationTabs.value.map(tab => ({
      ...tab,
      testId: !isOrganizationSettings.value && tab.key === '/settings/organization' ? 'settings-switch-section' : undefined,
    }))
    groups.push(...groupTabsBySection(orgItems, { fallbackGroupId: 'organization', fallbackLabel: 'organization' }))
  }

  const accountItems: SectionSubNavItem[] = accountTabs.map(tab => ({
    ...tab,
    testId: isOrganizationSettings.value && tab.key === '/settings/account' ? 'settings-switch-section' : undefined,
  }))
  groups.push({
    id: 'account',
    label: 'account',
    dividerBefore: groups.length > 0,
    items: accountItems,
  })

  return groups
})

const allVisibleSettingsTabs = computed(() => settingsGroups.value.flatMap(group => group.items))

const activeSettingsKey = computed(() => {
  return findActiveTabKey(allVisibleSettingsTabs.value, route.path) ?? allVisibleSettingsTabs.value[0]?.key ?? ''
})

// Native Capacitor chrome reaches Account and Organization from More, so the
// native navbar only needs the current scope's tabs as one scrollable row.
const nativeScopeTabs = computed(() => {
  if (isOrganizationSettings.value)
    return shouldBlockContent.value ? [] : organizationTabs.value
  return accountTabs
})

const activeNativeTab = computed(() => {
  return findActiveTabKey(nativeScopeTabs.value, route.path) ?? nativeScopeTabs.value[0]?.key ?? ''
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
    handleSelect(id)
  },
})

function activateTab(tab: Tab | undefined) {
  if (!tab)
    return
  if (tab.onClick) {
    tab.onClick(tab.key)
    return
  }
  // Native back goes up a level, not through each sibling tab visited.
  void (isNativeChromeEnabled ? router.replace(tab.key) : router.push(tab.key))
}

function handleSelect(val: string) {
  activateTab(allVisibleSettingsTabs.value.find(t => t.key === val) ?? nativeScopeTabs.value.find(t => t.key === val))
}
</script>

<template>
  <div class="flex flex-col flex-1 h-full min-h-0 overflow-hidden">
    <div
      class="flex flex-1 flex-col md:flex-row w-full min-h-0 overflow-hidden bg-slate-50 dark:bg-slate-800/40"
      :class="{ 'border-t border-slate-200 dark:border-slate-700/80': !nativeNavbarSegmentsSupported }"
    >
      <SectionSubNav
        v-if="!nativeNavbarSegmentsSupported"
        :groups="settingsGroups"
        :active-key="activeSettingsKey"
        :label="t('settings')"
        width-class="md:w-48 lg:w-52"
        data-test="settings-navigation"
        @select="handleSelect"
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
