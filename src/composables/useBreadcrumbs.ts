import type { BreadcrumbFooterAction, BreadcrumbOption, BreadcrumbSegment } from '~/components/comp_def'
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { useRoute, useRouter } from 'vue-router'
import { useAppSectionNav } from '~/composables/useAppSectionNav'
import { useSettingsNav } from '~/composables/useSettingsNav'
import { buildChangelogProductQuery, changelogTabs } from '~/constants/changelogTabs'
import { dashboardTabLocation, dashboardTabs, getDashboardTabFromRoute } from '~/constants/dashboardTabs'
import IconLayoutGrid from '~/icons/layout-grid.svg?component'
import IconPlus from '~/icons/plus.svg?component'
import IconSettings from '~/icons/settings.svg?component'
import { isChangelogProduct } from '~/services/changelog'
import { useDisplayStore } from '~/stores/display'
import { useOrganizationStore } from '~/stores/organization'
import { useSettingsPermissionsStore } from '~/stores/settingsPermissions'

export type { BreadcrumbFooterAction, BreadcrumbOption, BreadcrumbSegment }

function formatLabel(raw: string): string {
  if (!raw)
    return ''
  return raw.charAt(0).toUpperCase() + raw.slice(1)
}

function formatResourceFallback(id: string): string {
  if (id.length > 16 && /^[0-9a-f-]+$/i.test(id))
    return `${id.slice(0, 8)}…`
  return id
}

function safeDecodeSegment(raw: string): string {
  try {
    return decodeURIComponent(raw)
  }
  catch {
    return raw
  }
}

function appAcronym(name: string): string {
  const trimmed = name.trim()
  if (!trimmed)
    return '?'
  const parts = trimmed.split(/\s+/)
  const first = parts[0]?.[0] ?? ''
  const second = parts.length > 1 ? (parts[1]?.[0] ?? '') : (parts[0]?.[1] ?? '')
  return (first + second).toUpperCase()
}

/**
 * Builds PlanetScale-style interactive breadcrumb segments for Navbar.vue.
 * Every hierarchy level with siblings exposes a dropdown switcher (`options`).
 * Flat top-level pages return an empty list so the navbar stays clean.
 */
export function useBreadcrumbs() {
  const { t } = useI18n()
  const route = useRoute()
  const router = useRouter()
  const displayStore = useDisplayStore()
  const organizationStore = useOrganizationStore()
  const settingsPermissionsStore = useSettingsPermissionsStore()
  const appSectionNav = useAppSectionNav()
  const settingsNav = useSettingsNav()

  const canCreateApp = computed(() => {
    const orgId = organizationStore.currentOrganization?.gid
    return Boolean(orgId && settingsPermissionsStore.resolvedOrgId === orgId && settingsPermissionsStore.canCreateApp)
  })

  const currentOrgApps = computed(() => {
    const orgId = organizationStore.currentOrganization?.gid
    if (!orgId)
      return []
    return organizationStore.getAppsByOrgId(orgId)
  })

  const appOptions = computed<BreadcrumbOption[]>(() => {
    if (!appSectionNav.isInApp.value)
      return []
    const settingsLabel = t('settings')
    return currentOrgApps.value.map((app) => {
      const displayName = app.name?.trim() || app.app_id
      const settingsPath = `/app/${encodeURIComponent(app.app_id)}/settings`
      return {
        id: app.app_id,
        label: displayName,
        subtitle: app.name?.trim() && app.name.trim() !== app.app_id ? app.app_id : undefined,
        // Read icon, active, and switch target lazily so loading icons or navigating
        // between app sub-tabs does not re-map all N org apps on every update.
        get iconUrl() {
          return app.icon_url ?? null
        },
        get iconLoading() {
          return Boolean(app.icon_url_loading)
        },
        iconFallback: appAcronym(displayName),
        get active() {
          return app.app_id === appSectionNav.appId.value
        },
        get to() {
          return appSectionNav.getSwitchAppLocation(app.app_id)
        },
        onSelect: () => {
          if (app.app_id !== appSectionNav.appId.value)
            appSectionNav.switchToApp(app.app_id)
        },
        action: {
          label: `${displayName} ${settingsLabel}`,
          title: settingsLabel,
          icon: IconSettings,
          to: settingsPath,
          onClick: () => {
            void router.push(settingsPath)
          },
        },
      }
    })
  })

  const segments = computed<BreadcrumbSegment[]>(() => {
    const path = route.path

    // 1. App workspace routes: <App> ⌄ > <Section> ⌄ > [<Sub-page> ⌄ | <Resource> > <Resource Tab> ⌄]
    if (appSectionNav.isInApp.value) {
      const crumbs: BreadcrumbSegment[] = []

      const orgApps = currentOrgApps.value
      const currentApp = organizationStore.getAppByAppId(appSectionNav.appId.value)
        ?? orgApps.find(app => app.app_id === appSectionNav.appId.value)
      const currentAppDisplayName = appSectionNav.appName.value || appSectionNav.appId.value
      const options = appOptions.value

      const appFooterActions: BreadcrumbFooterAction[] = [
        {
          id: 'all-apps',
          label: t('view-all-apps'),
          count: orgApps.length,
          icon: IconLayoutGrid,
          testId: 'breadcrumb-all-apps',
          to: '/apps',
          onSelect: () => {
            void router.push('/apps')
          },
        },
      ]
      if (canCreateApp.value) {
        appFooterActions.push({
          id: 'add-app',
          label: t('add-app'),
          icon: IconPlus,
          testId: 'breadcrumb-add-app',
          to: '/app/new',
          onSelect: () => {
            void router.push('/app/new')
          },
        })
      }

      crumbs.push({
        id: `app:${appSectionNav.appId.value}`,
        label: currentAppDisplayName,
        get iconUrl() {
          return currentApp?.icon_url ?? null
        },
        get iconLoading() {
          return Boolean(currentApp?.icon_url_loading)
        },
        iconFallback: appAcronym(currentAppDisplayName),
        to: `/app/${appSectionNav.appRouteSegment.value}`,
        options,
        searchable: orgApps.length > 1,
        footerActions: appFooterActions,
        testId: 'breadcrumb-app',
      })

      const activeSectionTab = appSectionNav.tabs.value.find(tab => tab.key === appSectionNav.activeTab.value)
      if (activeSectionTab) {
        const sectionOptions: BreadcrumbOption[] = appSectionNav.tabs.value.map((tab, index, list) => ({
          id: tab.key,
          label: formatLabel(t(tab.label)),
          icon: tab.icon,
          badge: tab.badge ? t(tab.badge) : undefined,
          active: tab.key === appSectionNav.activeTab.value,
          dividerBefore: index > 0 && !!tab.group && tab.group !== list[index - 1]?.group,
          to: tab.key,
          onSelect: () => {
            appSectionNav.handleTab(tab.key)
          },
        }))

        crumbs.push({
          id: `section:${activeSectionTab.key}`,
          label: formatLabel(t(activeSectionTab.label)),
          to: activeSectionTab.key,
          options: sectionOptions.length > 1 ? sectionOptions : undefined,
          testId: 'breadcrumb-app-section',
        })
      }

      // Resource detail: <Resource Name> > <Resource Tab> ⌄
      if (appSectionNav.resourceType.value && appSectionNav.resourceId.value) {
        const resourcePath = appSectionNav.secondaryTabBasePath.value
        const pathCrumb = displayStore.pathTitle.find(item => item.path === resourcePath)
        const resourceLabel = pathCrumb
          ? (pathCrumb.translate === false ? pathCrumb.name : formatLabel(t(pathCrumb.name)))
          : formatResourceFallback(appSectionNav.resourceId.value)

        crumbs.push({
          id: `resource:${appSectionNav.resourceType.value}:${appSectionNav.resourceId.value}`,
          label: resourceLabel,
          to: resourcePath,
          testId: 'breadcrumb-resource',
        })

        const activeResourceTab = appSectionNav.secondaryTabs.value.find(
          tab => tab.key === appSectionNav.activeSecondaryTab.value,
        )
        if (activeResourceTab && appSectionNav.secondaryTabs.value.length > 1) {
          crumbs.push({
            id: `resource-tab:${activeResourceTab.key}`,
            label: formatLabel(t(activeResourceTab.label)),
            options: appSectionNav.secondaryTabs.value.map(tab => ({
              id: tab.key,
              label: formatLabel(t(tab.label)),
              icon: tab.icon,
              badge: tab.badge ? t(tab.badge) : undefined,
              active: tab.key === appSectionNav.activeSecondaryTab.value,
              to: appSectionNav.getSecondaryTabLocation(tab.key),
              onSelect: () => {
                appSectionNav.handleSecondaryTab(tab.key)
              },
            })),
            testId: 'breadcrumb-resource-tab',
          })
        }
      }
      // Section sub-page: <Sub-page> ⌄ (Observe, Builds, Notifications, Settings)
      else if (appSectionNav.appSectionType.value && appSectionNav.secondaryTabs.value.length > 1) {
        const activeSubTab = appSectionNav.secondaryTabs.value.find(
          tab => tab.key === appSectionNav.activeSecondaryTab.value,
        )
        if (activeSubTab) {
          crumbs.push({
            id: `sub:${activeSubTab.key}`,
            label: formatLabel(t(activeSubTab.label)),
            options: appSectionNav.secondaryTabs.value.map(tab => ({
              id: tab.key,
              label: formatLabel(t(tab.label)),
              icon: tab.icon,
              badge: tab.badge ? t(tab.badge) : undefined,
              active: tab.key === appSectionNav.activeSecondaryTab.value,
              to: appSectionNav.getSecondaryTabLocation(tab.key),
              onSelect: () => {
                appSectionNav.handleSecondaryTab(tab.key)
              },
            })),
            testId: 'breadcrumb-app-subpage',
          })
        }
      }

      return crumbs
    }

    // 2. Settings routes: <Organization | Account> ⌄ > <Page> ⌄ [> <Group Name>]
    if (settingsNav.isInSettings.value) {
      const crumbs: BreadcrumbSegment[] = []
      const isOrgScope = settingsNav.isOrganizationSettings.value
      const scopeLabel = formatLabel(t(isOrgScope ? 'organization' : 'account'))
      const scopeOptions: BreadcrumbOption[] = settingsNav.canShowOrgSettingsNav.value
        ? [
            {
              id: 'organization',
              label: formatLabel(t('organization')),
              active: isOrgScope,
              to: '/settings/organization',
              onSelect: () => {
                if (!isOrgScope)
                  void router.push('/settings/organization')
              },
            },
            {
              id: 'account',
              label: formatLabel(t('account')),
              active: !isOrgScope,
              to: '/settings/account',
              onSelect: () => {
                if (isOrgScope)
                  void router.push('/settings/account')
              },
            },
          ]
        : []

      crumbs.push({
        id: 'settings-scope',
        label: scopeLabel,
        to: isOrgScope ? '/settings/organization' : '/settings/account',
        options: scopeOptions.length > 1 ? scopeOptions : undefined,
        testId: 'breadcrumb-settings-scope',
      })

      const scopeGroups = settingsNav.settingsGroups.value.filter(group =>
        isOrgScope ? group.id !== 'account' : group.id === 'account',
      )
      const scopeItems = scopeGroups.flatMap(group => group.items)
      const activeItem = scopeItems.find(item => item.key === settingsNav.activeSettingsKey.value)

      if (activeItem) {
        const pageOptions: BreadcrumbOption[] = []
        for (const [groupIndex, group] of scopeGroups.entries()) {
          for (const [itemIndex, item] of group.items.entries()) {
            pageOptions.push({
              id: item.key,
              label: formatLabel(t(item.label)),
              icon: item.icon,
              badge: item.badge ? t(item.badge) : undefined,
              active: item.key === settingsNav.activeSettingsKey.value,
              groupLabel: scopeGroups.length > 1 && itemIndex === 0 && group.label && group.id !== 'organization' ? formatLabel(t(group.label)) : undefined,
              dividerBefore: groupIndex > 0 && itemIndex === 0,
              to: item.key,
              onSelect: () => {
                settingsNav.handleSettingsSelect(item.key)
              },
            })
          }
        }

        crumbs.push({
          id: `settings-page:${activeItem.key}`,
          label: formatLabel(t(activeItem.label)),
          to: activeItem.key,
          options: pageOptions.length > 1 ? pageOptions : undefined,
          testId: 'breadcrumb-settings-page',
        })
      }

      // Nested group detail: /settings/organization/groups/:id
      const groupMatch = path.match(/^\/settings\/organization\/groups\/([^/]+)/)
      if (groupMatch) {
        const decodedGroupId = safeDecodeSegment(groupMatch[1])
        const groupLabel = decodedGroupId === 'new'
          ? t('create-group')
          : (displayStore.groupNameCache.get(decodedGroupId) ?? formatResourceFallback(decodedGroupId))
        crumbs.push({
          id: `settings-group:${groupMatch[1]}`,
          label: groupLabel,
          testId: 'breadcrumb-settings-group',
        })
      }

      return crumbs
    }

    // 3. Dashboard route: Dashboard > <Tab> ⌄
    if (path === '/dashboard' || path === '/dashboard/') {
      const org = organizationStore.currentOrganization
      const lacksSecurityAccess = (org?.enforcing_2fa === true && org?.['2fa_has_access'] === false)
        || (org?.password_policy_config?.enabled && org?.password_has_access === false)
      if (lacksSecurityAccess)
        return []

      const activeDashboardTab = getDashboardTabFromRoute(route)
      const activeEntry = dashboardTabs.find(tab => tab.key === activeDashboardTab) ?? dashboardTabs[0]
      return [
        {
          id: 'dashboard',
          label: formatLabel(t('dashboard')),
          to: '/dashboard',
          testId: 'breadcrumb-dashboard',
        },
        {
          id: `dashboard-tab:${activeEntry.key}`,
          label: formatLabel(t(activeEntry.label)),
          options: dashboardTabs.map(tab => ({
            id: tab.key,
            label: formatLabel(t(tab.label)),
            icon: tab.icon,
            badge: tab.badge ? t(tab.badge) : undefined,
            active: tab.key === activeDashboardTab,
            to: dashboardTabLocation(tab.key),
            onSelect: () => {
              void router.push(dashboardTabLocation(tab.key))
            },
          })),
          testId: 'breadcrumb-dashboard-tab',
        },
      ]
    }

    // 4. Changelog route: Changelog > <Product> ⌄
    if (path === '/changelog' || path === '/changelog/') {
      const rawProduct = Array.isArray(route.query?.product) ? route.query.product[0] : route.query?.product
      const activeProduct = typeof rawProduct === 'string' && isChangelogProduct(rawProduct) ? rawProduct : 'console'
      const activeEntry = changelogTabs.find(tab => tab.key === activeProduct) ?? changelogTabs[0]
      return [
        {
          id: 'changelog',
          label: formatLabel(t('changelog')),
          to: '/changelog',
          testId: 'breadcrumb-changelog',
        },
        {
          id: `changelog-product:${activeEntry.key}`,
          label: formatLabel(t(activeEntry.label)),
          options: changelogTabs.map(tab => ({
            id: tab.key,
            label: formatLabel(t(tab.label)),
            icon: tab.icon,
            active: tab.key === activeProduct,
            to: { path: '/changelog', query: buildChangelogProductQuery(route.query, tab.key) },
            onSelect: () => {
              if (tab.key === activeProduct)
                return
              void router.replace({ path: '/changelog', query: buildChangelogProductQuery(route.query, tab.key) })
            },
          })),
          testId: 'breadcrumb-changelog-product',
        },
      ]
    }

    // 5. Fallback for any other nested route that populates displayStore.pathTitle (2+ crumbs).
    if (displayStore.pathTitle.length > 1) {
      return displayStore.pathTitle.map((crumb, index) => ({
        id: `path:${index}:${crumb.path}`,
        label: crumb.translate === false ? crumb.name : formatLabel(t(crumb.name)),
        to: index < displayStore.pathTitle.length - 1 ? crumb.path : undefined,
      }))
    }

    return []
  })

  return {
    segments,
  }
}
