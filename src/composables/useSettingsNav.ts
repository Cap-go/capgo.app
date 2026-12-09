import type { Tab } from '~/components/comp_def'
import type { SectionSubNavGroup, SectionSubNavItem } from '~/utils/sectionSubNav'
import { defineStore } from 'pinia'
import { computed, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { useRoute, useRouter } from 'vue-router'
import IconBilling from '~icons/mingcute/bill-fill'
import { isNativeChromeEnabled } from '~/composables/useNativeChrome'
import { accountTabs } from '~/constants/accountTabs'
import { organizationTabs as baseOrgTabs } from '~/constants/organizationTabs'
import { stripeEnabled } from '~/services/console'
import { isNativeAppStoreContext } from '~/services/nativeCompliance'
import { checkPermissions } from '~/services/permissions'
import { useOrganizationStore } from '~/stores/organization'
import { findActiveTabKey } from '~/utils/organizationTabs'
import { groupTabsBySection } from '~/utils/sectionSubNav'

const RESTRICTED_PURCHASE_KEYS = new Set([
  '/billing',
  '/settings/organization/billing',
  '/settings/organization/credits',
  '/settings/organization/plans',
])

function withoutRestrictedPurchaseTabs(tabs: Tab[], hideExternalPurchaseFlows: boolean): Tab[] {
  return hideExternalPurchaseFlows ? tabs.filter(tab => !RESTRICTED_PURCHASE_KEYS.has(tab.key)) : tabs
}

// Shared across Sidebar, Navbar breadcrumbs, and settings.vue so RBAC checks
// run once per organization instead of once per mounted navigation surface.
export const useSettingsPermissionsStore = defineStore('settingsPermissions', () => {
  const organizationStore = useOrganizationStore()
  const loadedOrgId = ref<string | null>(null)
  const canReadBilling = ref(false)
  const canReadAuditLogs = ref(false)
  const canManageSecurity = ref(false)
  const evaluating = ref(false)
  let runSeq = 0

  async function refreshForOrg(orgId: string | undefined) {
    const seq = ++runSeq
    if (!orgId) {
      loadedOrgId.value = null
      canReadBilling.value = false
      canReadAuditLogs.value = false
      canManageSecurity.value = false
      evaluating.value = false
      return
    }
    if (loadedOrgId.value === orgId && !evaluating.value)
      return

    evaluating.value = true
    try {
      const [billing, audit, security] = await Promise.all([
        checkPermissions('org.read_billing', { orgId }).catch(() => false),
        checkPermissions('org.read_audit', { orgId }).catch(() => false),
        checkPermissions('org.update_settings', { orgId }).catch(() => false),
      ])
      if (seq !== runSeq)
        return
      canReadBilling.value = billing
      canReadAuditLogs.value = audit
      canManageSecurity.value = security
      loadedOrgId.value = orgId
    }
    finally {
      if (seq === runSeq)
        evaluating.value = false
    }
  }

  watch(
    () => organizationStore.currentOrganization?.gid,
    (orgId) => {
      void refreshForOrg(orgId)
    },
    { immediate: true },
  )

  return {
    canReadBilling,
    canReadAuditLogs,
    canManageSecurity,
    evaluating,
    refreshForOrg,
  }
})

/**
 * Shared navigation model for Organization & Account settings, consumed by
 * Sidebar (inline expandable tree), Navbar (breadcrumb dropdowns), and
 * settings.vue (mobile section picker + RBAC route gates).
 */
export function useSettingsNav() {
  const { t } = useI18n()
  const organizationStore = useOrganizationStore()
  const permissionsStore = useSettingsPermissionsStore()
  const router = useRouter()
  const route = useRoute()
  const hideExternalPurchaseFlows = isNativeAppStoreContext()

  const needsSecurityCompliance = computed(() => {
    const org = organizationStore.currentOrganization
    const needs2FA = org?.enforcing_2fa === true && org?.['2fa_has_access'] === false
    const needsPassword = org?.password_policy_config?.enabled && org?.password_has_access === false
    return needs2FA || needsPassword
  })

  const shouldBlockContent = computed(() => {
    return needsSecurityCompliance.value && route.path.startsWith('/settings/organization')
  })

  const organizationTabs = computed<Tab[]>(() => {
    const canSeeBilling = stripeEnabled.value && permissionsStore.canReadBilling
    const hidden = new Set<string>()
    if (!organizationStore.currentOrganization?.gid)
      hidden.add('/settings/organization/groups')
    if (!permissionsStore.canManageSecurity)
      hidden.add('/settings/organization/security')
    if (!canSeeBilling) {
      hidden.add('/settings/organization/plans')
      hidden.add('/settings/organization/credits')
      hidden.add('/settings/organization/usage')
    }
    if (!permissionsStore.canReadAuditLogs)
      hidden.add('/settings/organization/auditlogs')

    const tabs = withoutRestrictedPurchaseTabs(
      baseOrgTabs.filter(tab => !hidden.has(tab.key)),
      hideExternalPurchaseFlows,
    )
    if (canSeeBilling && !hideExternalPurchaseFlows) {
      const creditsIndex = tabs.findIndex(tab => tab.key === '/settings/organization/credits')
      tabs.splice(creditsIndex + 1, 0, { label: 'billing-portal-tab', icon: IconBilling, key: '/settings/organization/billing', group: 'billing' })
    }
    return tabs
  })

  const isOrganizationSettings = computed(() => {
    const path = route.path
    return path.startsWith('/settings/organization') || path === '/billing' || path.startsWith('/billing/')
  })

  const isAccountSettings = computed(() => {
    return route.path.startsWith('/settings/account')
      || route.path === '/settings/changepassword'
      || route.path === '/settings/notifications'
  })

  const isInSettings = computed(() => isOrganizationSettings.value || isAccountSettings.value)

  const canShowOrgSettingsNav = computed(() => !shouldBlockContent.value && !!organizationStore.currentOrganization)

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

  const nativeScopeTabs = computed(() => {
    if (isOrganizationSettings.value)
      return shouldBlockContent.value ? [] : organizationTabs.value
    return accountTabs
  })

  const activeNativeTab = computed(() => {
    return findActiveTabKey(nativeScopeTabs.value, route.path) ?? nativeScopeTabs.value[0]?.key ?? ''
  })

  const adminOnlyRouteGate = computed(() => {
    const path = route.path.replace(/\/$/, '')
    if (path === '/settings/organization/security') {
      return {
        permission: 'org.update_settings' as const,
        title: t('security-access-required'),
        hasAccess: permissionsStore.canManageSecurity,
        evaluating: permissionsStore.evaluating,
      }
    }
    if (path === '/settings/organization/audit-logs' || path === '/settings/organization/auditlogs') {
      return {
        permission: 'org.read_audit' as const,
        title: t('audit-access-required'),
        hasAccess: permissionsStore.canReadAuditLogs,
        evaluating: permissionsStore.evaluating,
      }
    }
    return null
  })

  const showAdminOnlyModal = computed(() => {
    const gate = adminOnlyRouteGate.value
    return !!gate && !gate.evaluating && !gate.hasAccess
  })

  function activateSettingsTab(tab: Tab | undefined) {
    if (!tab)
      return
    if (tab.onClick) {
      tab.onClick(tab.key)
      return
    }
    void (isNativeChromeEnabled ? router.replace(tab.key) : router.push(tab.key))
  }

  function handleSettingsSelect(val: string) {
    activateSettingsTab(
      allVisibleSettingsTabs.value.find(item => item.key === val)
      ?? nativeScopeTabs.value.find(item => item.key === val),
    )
  }

  return {
    hideExternalPurchaseFlows,
    needsSecurityCompliance,
    shouldBlockContent,
    organizationTabs,
    accountTabs,
    isOrganizationSettings,
    isAccountSettings,
    isInSettings,
    canShowOrgSettingsNav,
    settingsGroups,
    allVisibleSettingsTabs,
    activeSettingsKey,
    nativeScopeTabs,
    activeNativeTab,
    adminOnlyRouteGate,
    showAdminOnlyModal,
    handleSettingsSelect,
  }
}
