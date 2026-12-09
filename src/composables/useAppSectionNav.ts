import type { RouteLocationRaw } from 'vue-router'
import type { Tab } from '~/components/comp_def'
import type { SectionSubNavGroup } from '~/utils/sectionSubNav'
import { computed } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { isNativeChromeEnabled } from '~/composables/useNativeChrome'
import { appSettingsTabs } from '~/constants/appSettingsTabs'
import { appTabs as baseAppTabs } from '~/constants/appTabs'
import { buildTabs } from '~/constants/buildTabs'
import { bundleTabs } from '~/constants/bundleTabs'
import { channelTabs } from '~/constants/channelTabs'
import { deviceTabs } from '~/constants/deviceTabs'
import { notificationTabs } from '~/constants/notificationTabs'
import { observeTabs } from '~/constants/observeTabs'
import { useDisplayStore } from '~/stores/display'
import { useOrganizationStore } from '~/stores/organization'

// Fixed routes under /app/ that are not a specific app workspace.
const NON_APP_SEGMENTS = new Set(['new', 'plugins', 'modules', 'modules_test'])

const SECTION_SUB_TABS: Record<string, { baseSuffix: string, tabs: Tab[] }> = {
  observe: { baseSuffix: '', tabs: observeTabs },
  builds: { baseSuffix: '/builds', tabs: buildTabs },
  notifications: { baseSuffix: '/notifications', tabs: notificationTabs },
  settings: { baseSuffix: '/settings', tabs: appSettingsTabs },
}

const RESOURCE_TABS: Record<'bundle' | 'channel' | 'device', Tab[]> = {
  bundle: bundleTabs,
  channel: channelTabs,
  device: deviceTabs,
}

const RESOURCE_PARENT_TAB: Record<'bundle' | 'channel' | 'device', string> = {
  bundle: 'bundles',
  channel: 'channels',
  device: 'devices',
}

// Maps each primary app tab's relative suffix to its section id (when it has sub-tabs).
export const APP_TAB_SECTION_ID: Record<string, 'observe' | 'builds' | 'notifications' | 'settings'> = {
  '': 'observe',
  '/builds': 'builds',
  '/notifications': 'notifications',
  '/settings': 'settings',
}

/**
 * Shared navigation model for `/app/:app/...` workspaces, consumed by
 * Sidebar (inline expandable app tree), Navbar (breadcrumb dropdowns), and
 * layouts/app.vue (mobile tabs/picker + payment/org gating).
 */
export function useAppSectionNav() {
  const route = useRoute()
  const router = useRouter()
  const organizationStore = useOrganizationStore()
  const displayStore = useDisplayStore()

  const appRouteSegment = computed(() => {
    const match = route.path.match(/^\/app\/([^/]+)/)
    if (!match || NON_APP_SEGMENTS.has(match[1]))
      return ''
    return match[1]
  })

  const appId = computed(() => {
    if (!appRouteSegment.value)
      return ''
    if ('app' in route.params) {
      const param = route.params.app
      const raw = Array.isArray(param) ? param[0] : param
      if (typeof raw === 'string' && raw)
        return raw
    }
    try {
      return decodeURIComponent(appRouteSegment.value)
    }
    catch {
      return appRouteSegment.value
    }
  })

  const isGettingStarted = computed(() => /^\/app\/[^/]+\/getting-started(?:\/|$)/.test(route.path))
  const isCiCdGuide = computed(() => /^\/app\/[^/]+\/ci-cd(?:\/|$)/.test(route.path))
  const isInApp = computed(() => !!appRouteSegment.value && !isGettingStarted.value && !isCiCdGuide.value)

  const appName = computed(() => {
    if (!appId.value)
      return ''
    const fromStore = organizationStore.getAppByAppId(appId.value)?.name
    if (fromStore)
      return fromStore
    const crumb = displayStore.pathTitle[1]
    if (crumb && crumb.path === `/app/${appRouteSegment.value}`)
      return crumb.name
    return appId.value
  })

  const isOrgUnpaid = computed(() => organizationStore.currentOrganizationFailed)

  const resourceType = computed<'channel' | 'device' | 'bundle' | null>(() => {
    if (!isInApp.value)
      return null
    if (route.path.includes('/channel/'))
      return 'channel'
    if (route.path.includes('/device/'))
      return 'device'
    if (route.path.includes('/bundle/'))
      return 'bundle'
    return null
  })

  const resourceId = computed(() => {
    if (!resourceType.value)
      return ''
    const match = route.path.match(new RegExp(String.raw`\/${resourceType.value}\/([^/]+)`))
    return match ? match[1] : ''
  })

  const isAppOverviewPath = computed(() => {
    const match = route.path.match(/^\/app\/([^/]+)\/?$/)
    return !!match && !NON_APP_SEGMENTS.has(match[1])
  })

  const appSectionType = computed<'observe' | 'settings' | 'builds' | 'notifications' | null>(() => {
    if (!isInApp.value)
      return null
    if (/^\/app\/[^/]+\/observe(?:\/|$)/.test(route.path) || isAppOverviewPath.value)
      return 'observe'
    if (/^\/app\/[^/]+\/settings(?:\/|$)/.test(route.path))
      return 'settings'
    if (/^\/app\/[^/]+\/builds(?:\/|$)/.test(route.path))
      return 'builds'
    if (/^\/app\/[^/]+\/notifications(?:\/|$)/.test(route.path))
      return 'notifications'
    return null
  })

  const tabs = computed<Tab[]>(() => {
    if (!appRouteSegment.value)
      return baseAppTabs
    const availableTabs = isOrgUnpaid.value
      ? baseAppTabs.filter(tab => tab.key === '/settings')
      : baseAppTabs
    return availableTabs.map(tab => ({
      ...tab,
      key: tab.key ? `/app/${appRouteSegment.value}${tab.key}` : `/app/${appRouteSegment.value}`,
    }))
  })

  const secondaryTabType = computed(() => resourceType.value ?? appSectionType.value)

  const secondaryTabBasePath = computed(() => {
    if (!appRouteSegment.value || !secondaryTabType.value)
      return ''
    if (resourceType.value && resourceId.value)
      return `/app/${appRouteSegment.value}/${resourceType.value}/${resourceId.value}`
    const config = SECTION_SUB_TABS[secondaryTabType.value]
    if (!config)
      return ''
    return `/app/${appRouteSegment.value}${config.baseSuffix}`
  })

  function getSubTabsForSection(sectionId: 'observe' | 'builds' | 'notifications' | 'settings'): Tab[] {
    if (!appRouteSegment.value)
      return []
    const config = SECTION_SUB_TABS[sectionId]
    const base = `/app/${appRouteSegment.value}${config.baseSuffix}`
    return config.tabs.map(tab => ({
      ...tab,
      key: tab.key ? `${base}${tab.key}` : base,
    }))
  }

  function getSubTabsForAppTab(tabFullKey: string): Tab[] {
    if (!appRouteSegment.value)
      return []
    const prefix = `/app/${appRouteSegment.value}`
    const suffix = tabFullKey.startsWith(prefix) ? tabFullKey.slice(prefix.length) : tabFullKey
    const sectionId = APP_TAB_SECTION_ID[suffix]
    if (sectionId)
      return getSubTabsForSection(sectionId)
    // When inspecting a specific bundle/channel/device, expose its detail tabs under its parent section.
    if (resourceType.value && resourceId.value && suffix === `/${RESOURCE_PARENT_TAB[resourceType.value]}`) {
      const base = `${prefix}/${resourceType.value}/${resourceId.value}`
      return RESOURCE_TABS[resourceType.value].map(tab => ({
        ...tab,
        key: tab.key ? `${base}${tab.key}` : base,
      }))
    }
    return []
  }

  const secondaryTabs = computed<Tab[]>(() => {
    if (!secondaryTabBasePath.value || !secondaryTabType.value)
      return []
    const baseTabs = resourceType.value
      ? RESOURCE_TABS[resourceType.value]
      : (SECTION_SUB_TABS[secondaryTabType.value]?.tabs ?? [])
    return baseTabs.map(tab => ({
      ...tab,
      key: tab.key ? `${secondaryTabBasePath.value}${tab.key}` : secondaryTabBasePath.value,
    }))
  })

  const activeTab = computed(() => {
    const path = route.path.replace(/\/$/, '')
    if (!appRouteSegment.value)
      return tabs.value[0]?.key ?? ''
    if (appSectionType.value === 'observe')
      return `/app/${appRouteSegment.value}`
    if (appSectionType.value === 'settings')
      return `/app/${appRouteSegment.value}/settings`
    if (resourceType.value)
      return `/app/${appRouteSegment.value}/${RESOURCE_PARENT_TAB[resourceType.value]}`

    const exactTab = tabs.value.find(tab => path === tab.key.replace(/\/$/, ''))
    if (exactTab)
      return exactTab.key

    const prefixMatch = tabs.value
      .map(tab => ({ tab, tabKey: tab.key.replace(/\/$/, '') }))
      .filter(({ tabKey }) => path.startsWith(`${tabKey}/`))
      .sort((a, b) => b.tabKey.length - a.tabKey.length)[0]

    return prefixMatch?.tab.key ?? `/app/${appRouteSegment.value}`
  })

  const activeSecondaryTab = computed(() => {
    const path = route.path.replace(/\/$/, '')
    const match = secondaryTabs.value.find(tab => path === tab.key.replace(/\/$/, ''))
    return match?.key ?? secondaryTabBasePath.value
  })

  const secondaryGroups = computed<SectionSubNavGroup[]>(() => {
    if (secondaryTabs.value.length === 0 || !secondaryTabType.value)
      return []
    return [{
      id: secondaryTabType.value,
      label: secondaryTabType.value,
      items: secondaryTabs.value,
    }]
  })

  function navigateSibling(location: RouteLocationRaw) {
    void (isNativeChromeEnabled ? router.replace(location) : router.push(location))
  }

  function handleTab(key: string) {
    navigateSibling(key)
  }

  function handleSecondaryTab(key: string) {
    if (appSectionType.value === 'observe' && route.query.days)
      navigateSibling({ path: key, query: { days: route.query.days } })
    else
      navigateSibling(key)
  }

  // Switch to another app while keeping the current app section (e.g. /observe/errors or /bundles).
  // Resource-specific detail routes (/bundle/123, /channel/42, /device/uuid) fall back to the parent list.
  function switchToApp(targetAppId: string) {
    const encoded = encodeURIComponent(targetAppId)
    if (resourceType.value) {
      navigateSibling(`/app/${encoded}/${RESOURCE_PARENT_TAB[resourceType.value]}`)
      return
    }
    const prefix = `/app/${appRouteSegment.value}`
    const rest = route.path.startsWith(prefix) ? route.path.slice(prefix.length) : ''
    const query = appSectionType.value === 'observe' && route.query.days ? { days: route.query.days } : undefined
    navigateSibling(query ? { path: `/app/${encoded}${rest}`, query } : `/app/${encoded}${rest}`)
  }

  return {
    appId,
    appRouteSegment,
    appName,
    isInApp,
    isOrgUnpaid,
    resourceType,
    resourceId,
    appSectionType,
    tabs,
    secondaryTabType,
    secondaryTabBasePath,
    secondaryTabs,
    secondaryGroups,
    activeTab,
    activeSecondaryTab,
    getSubTabsForSection,
    getSubTabsForAppTab,
    handleTab,
    handleSecondaryTab,
    switchToApp,
  }
}
