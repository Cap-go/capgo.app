<script setup lang="ts">
import type { RouteLocationRaw } from 'vue-router'
import type { Tab } from '~/components/comp_def'
import type { SectionSubNavGroup } from '~/utils/sectionSubNav'
import { computed, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { useRoute, useRouter } from 'vue-router'
import PaymentRequiredModal from '~/components/PaymentRequiredModal.vue'
import SectionSubNav from '~/components/SectionSubNav.vue'
import Tabs from '~/components/Tabs.vue'
import UnpaidState from '~/components/UnpaidState.vue'
import { isNativeChromeEnabled, nativeNavbarSegmentsSupported } from '~/composables/useNativeChrome'
import { appSettingsTabs } from '~/constants/appSettingsTabs'
import { appTabs as baseAppTabs } from '~/constants/appTabs'
import { buildTabs } from '~/constants/buildTabs'
import { bundleTabs } from '~/constants/bundleTabs'
import { channelTabs } from '~/constants/channelTabs'
import { deviceTabs } from '~/constants/deviceTabs'
import { notificationTabs } from '~/constants/notificationTabs'
import { observeTabs } from '~/constants/observeTabs'
import { useOrganizationStore } from '~/stores/organization'

const { t } = useI18n()
const router = useRouter()
const route = useRoute()
const organizationStore = useOrganizationStore()
const isResolvingAppOrganization = ref(false)
const appOrganizationError = ref<string | null>(null)
const resolvedAppId = ref('')
let appOrganizationResolveRun = 0

// Decoded app ID from the route. Use this for data lookups.
const appId = computed(() => {
  if (!('app' in route.params))
    return ''

  const appParam = route.params.app
  if (Array.isArray(appParam))
    return appParam[0] ?? ''

  return typeof appParam === 'string' ? appParam : ''
})

// Original encoded app route segment. Use this for URLs so tabs preserve
// app IDs that contain reserved characters such as `/`.
const appRouteSegment = computed(() => {
  const match = route.path.match(/^\/app\/([^/]+)/)
  return match ? match[1] : (appId.value ? encodeURIComponent(appId.value) : '')
})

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

const appTabs = computed<Tab[]>(() => baseAppTabs)

// Check if org payment has failed - only show settings tab in this case
const isOrgUnpaid = computed(() => {
  return organizationStore.currentOrganizationFailed
})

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

// Detect resource type from route (channel, device, or bundle)
const resourceType = computed(() => {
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

// Generate tabs with full paths for the current app
const tabs = computed<Tab[]>(() => {
  if (!appRouteSegment.value)
    return appTabs.value

  // Filter tabs when org is unpaid - only show settings tab
  const availableTabs = isOrgUnpaid.value
    ? appTabs.value.filter(tab => tab.key === '/settings')
    : appTabs.value

  return availableTabs.map(tab => ({
    ...tab,
    key: tab.key ? `/app/${appRouteSegment.value}${tab.key}` : `/app/${appRouteSegment.value}`,
  }))
})
// The app root is the overview, the landing sub-tab of Observe. Some fixed
// pages also live directly under /app/ and are not apps.
const NON_APP_SEGMENTS = new Set(['new', 'plugins', 'modules', 'modules_test'])
const isAppOverviewPath = computed(() => {
  const match = route.path.match(/^\/app\/([^/]+)\/?$/)
  return !!match && !NON_APP_SEGMENTS.has(match[1])
})

const appSectionType = computed(() => {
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

const secondaryTabType = computed(() => resourceType.value ?? appSectionType.value)

const secondaryTabBasePath = computed(() => {
  if (!appRouteSegment.value || !secondaryTabType.value)
    return ''
  if (resourceType.value && resourceId.value)
    return `/app/${appRouteSegment.value}/${resourceType.value}/${resourceId.value}`
  if (secondaryTabType.value === 'observe')
    return `/app/${appRouteSegment.value}`
  if (secondaryTabType.value === 'settings')
    return `/app/${appRouteSegment.value}/settings`
  if (secondaryTabType.value === 'builds')
    return `/app/${appRouteSegment.value}/builds`
  if (secondaryTabType.value === 'notifications')
    return `/app/${appRouteSegment.value}/notifications`
  return ''
})

// Get appropriate secondary tabs based on resource or app section type
const tabsConfig: Record<string, Tab[]> = {
  channel: channelTabs,
  device: deviceTabs,
  bundle: bundleTabs,
  observe: observeTabs,
  settings: appSettingsTabs,
  builds: buildTabs,
  notifications: notificationTabs,
}

// Generate secondary tabs with full paths for the current resource or app section
const secondaryTabs = computed<Tab[]>(() => {
  if (!secondaryTabBasePath.value || !secondaryTabType.value)
    return []

  const baseTabs = tabsConfig[secondaryTabType.value] || []

  return baseTabs.map(tab => ({
    ...tab,
    key: tab.key ? `${secondaryTabBasePath.value}${tab.key}` : secondaryTabBasePath.value,
  }))
})

// Parent tab mapping for each resource type
const parentTabMap: Record<string, string> = {
  channel: 'channels',
  device: 'devices',
  bundle: 'bundles',
}

const activeTab = computed(() => {
  const path = route.path.replace(/\/$/, '')

  if (!appRouteSegment.value)
    return tabs.value[0]?.key ?? ''

  if (appSectionType.value === 'observe')
    return `/app/${appRouteSegment.value}`
  if (appSectionType.value === 'settings')
    return `/app/${appRouteSegment.value}/settings`
  // If on a resource detail page (bundle/channel/device), keep parent tab active
  if (resourceType.value) {
    const parentTab = parentTabMap[resourceType.value]
    return `/app/${appRouteSegment.value}/${parentTab}`
  }

  // Prefer exact match.
  const exactTab = tabs.value.find((t) => {
    const tabKey = t.key.replace(/\/$/, '')
    return path === tabKey
  })

  if (exactTab)
    return exactTab.key

  // Fallback: nested pages under a tab should keep the parent tab active.
  const prefixMatch = tabs.value
    .map(t => ({ t, tabKey: t.key.replace(/\/$/, '') }))
    .filter(({ tabKey }) => path.startsWith(`${tabKey}/`))
    .sort((a, b) => b.tabKey.length - a.tabKey.length)[0]

  return prefixMatch?.t.key ?? `/app/${appRouteSegment.value}`
})

const activeSecondaryTab = computed(() => {
  const path = route.path.replace(/\/$/, '')

  // Match the full path to a secondary tab
  const tab = secondaryTabs.value.find((t) => {
    const tabKey = t.key.replace(/\/$/, '')
    return path === tabKey
  })

  return tab?.key ?? secondaryTabBasePath.value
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

// Native back goes up a level (to Apps), not through each sibling tab visited.
function navigateSibling(location: RouteLocationRaw) {
  void (isNativeChromeEnabled ? router.replace(location) : router.push(location))
}

function handleTab(key: string) {
  navigateSibling(key)
}

// Keep the selected period when moving between Observe tabs.
function handleSecondaryTab(key: string) {
  if (appSectionType.value === 'observe' && route.query.days)
    navigateSibling({ path: key, query: { days: route.query.days } })
  else
    navigateSibling(key)
}
</script>

<template>
  <div class="flex flex-col flex-1 h-full min-h-0 overflow-hidden">
    <Tabs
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
        v-if="secondaryGroups.length > 0 && !nativeNavbarSegmentsSupported && !appOrganizationError && !showUnpaidState"
        :groups="secondaryGroups"
        :active-key="activeSecondaryTab"
        :label="secondaryTabType ? t(secondaryTabType) : t('pages')"
        width-class="md:w-44 lg:w-48"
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
