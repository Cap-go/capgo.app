import type { Tab } from '~/components/comp_def'
import type { SectionSubNavGroup, SectionSubNavItem } from '~/utils/sectionSubNav'
import { computed, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { useRoute, useRouter } from 'vue-router'
import { isNativeChromeEnabled } from '~/composables/useNativeChrome'
import { accountTabs } from '~/constants/accountTabs'
import { organizationTabs as baseOrgTabs } from '~/constants/organizationTabs'
import IconBuilding from '~/icons/building.svg?component'
import IconBilling from '~/icons/receipt.svg?component'
import IconUserCircle from '~/icons/user-circle.svg?component'
import { stripeEnabled } from '~/services/console'
import { isNativeAppStoreContext } from '~/services/nativeCompliance'
import { useOrganizationStore } from '~/stores/organization'
import { useSettingsPermissionsStore } from '~/stores/settingsPermissions'
import { findActiveTabKey } from '~/utils/organizationTabs'
import { groupTabsBySection } from '~/utils/sectionSubNav'

type SettingsScopeId = 'organization' | 'account'

interface SettingsScopeSection {
  id: SettingsScopeId
  label: string
  key: string
  icon: Tab['icon']
  groups: SectionSubNavGroup[]
  switchTestId?: string
}

const RESTRICTED_PURCHASE_KEYS = new Set([
  '/billing',
  '/settings/organization/billing',
  '/settings/organization/credits',
  '/settings/organization/plans',
])

function withoutRestrictedPurchaseTabs(tabs: Tab[], hideExternalPurchaseFlows: boolean): Tab[] {
  return hideExternalPurchaseFlows ? tabs.filter(tab => !RESTRICTED_PURCHASE_KEYS.has(tab.key)) : tabs
}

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

  const permissionsReadyForOrg = computed(() => {
    const orgId = organizationStore.currentOrganization?.gid
    return Boolean(orgId) && permissionsStore.resolvedOrgId === orgId
  })

  const organizationTabs = computed<Tab[]>(() => {
    const canSeeBilling = stripeEnabled.value && permissionsReadyForOrg.value && permissionsStore.canReadBilling
    const canManageSecurity = permissionsReadyForOrg.value && permissionsStore.canManageSecurity
    const canReadAuditLogs = permissionsReadyForOrg.value && permissionsStore.canReadAuditLogs
    const hidden = new Set<string>()
    if (!organizationStore.currentOrganization?.gid)
      hidden.add('/settings/organization/groups')
    if (!canManageSecurity)
      hidden.add('/settings/organization/security')
    if (!canSeeBilling) {
      hidden.add('/settings/organization/plans')
      hidden.add('/settings/organization/credits')
      hidden.add('/settings/organization/usage')
    }
    if (!canReadAuditLogs)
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

  watch(isInSettings, (inSettings, wasInSettings) => {
    if (inSettings && !wasInSettings)
      void permissionsStore.refreshForOrg(organizationStore.currentOrganization?.gid)
  })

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

  const activeSettingsScope = computed<SettingsScopeId | null>(() => {
    if (isOrganizationSettings.value)
      return 'organization'
    if (isAccountSettings.value)
      return 'account'
    return null
  })

  const settingsScopes = computed<SettingsScopeSection[]>(() => {
    const scopes: SettingsScopeSection[] = []

    if (canShowOrgSettingsNav.value) {
      const orgGroups = groupTabsBySection(organizationTabs.value, { fallbackGroupId: 'organization', fallbackLabel: 'organization' })
        .map(group => group.id === 'organization' ? { ...group, label: undefined } : group)
      scopes.push({
        id: 'organization',
        label: 'organization',
        key: '/settings/organization',
        icon: IconBuilding,
        switchTestId: isAccountSettings.value ? 'settings-switch-section' : undefined,
        groups: orgGroups,
      })
    }

    scopes.push({
      id: 'account',
      label: 'account',
      key: '/settings/account',
      icon: IconUserCircle,
      switchTestId: isOrganizationSettings.value && canShowOrgSettingsNav.value ? 'settings-switch-section' : undefined,
      groups: [{ id: 'account', items: accountTabs }],
    })

    return scopes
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
        hasAccess: permissionsReadyForOrg.value && permissionsStore.canManageSecurity,
        evaluating: permissionsStore.evaluating && !permissionsReadyForOrg.value,
      }
    }
    if (path === '/settings/organization/audit-logs' || path === '/settings/organization/auditlogs') {
      return {
        permission: 'org.read_audit' as const,
        title: t('audit-access-required'),
        hasAccess: permissionsReadyForOrg.value && permissionsStore.canReadAuditLogs,
        evaluating: permissionsStore.evaluating && !permissionsReadyForOrg.value,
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
    activeSettingsScope,
    settingsScopes,
    allVisibleSettingsTabs,
    activeSettingsKey,
    nativeScopeTabs,
    activeNativeTab,
    adminOnlyRouteGate,
    showAdminOnlyModal,
    handleSettingsSelect,
  }
}
