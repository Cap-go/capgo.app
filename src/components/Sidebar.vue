<script setup lang="ts">
import type { Tab } from '~/components/comp_def'
import type { NavigationTarget } from '~/utils/navigationLink'
import { onClickOutside, useMediaQuery } from '@vueuse/core'
import { computed, reactive, useTemplateRef, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { useRoute, useRouter } from 'vue-router'
import { isSpoofTab, useAppNavigation } from '~/composables/useAppNavigation'
import { useAppSectionNav } from '~/composables/useAppSectionNav'
import { useSettingsNav } from '~/composables/useSettingsNav'
import { dashboardTabLocation, dashboardTabs, getDashboardTabFromRoute } from '~/constants/dashboardTabs'
import IconChevronDown from '~/icons/chevron-down.svg?component'
import { useMainStore } from '~/stores/main'
import { useOrganizationStore } from '~/stores/organization'
import { handleNavigationClick, isRoutePath, resolveRouterHref } from '~/utils/navigationLink'
import CapgoWordtype from './CapgoWordtype.vue'
import DropdownProfile from './dashboard/DropdownProfile.vue'
import GettingStartedNav from './dashboard/GettingStartedNav.vue'
import LogAsDialogField from './LogAsDialogField.vue'
import Spinner from './Spinner.vue'

const props = defineProps<{
  sidebarOpen: boolean
  sidebarCollapsed?: boolean
}>()

const emit = defineEmits(['closeSidebar'])
const main = useMainStore()
const organizationStore = useOrganizationStore()
const route = useRoute()
const router = useRouter()
const isRail = computed(() => !!props.sidebarCollapsed)
const isDesktop = useMediaQuery('(min-width: 1024px)')
const showInlineSections = computed(() => !isRail.value && (isDesktop.value || props.sidebarOpen))
const { t } = useI18n()
const sidebar = useTemplateRef('sidebar')
// Help, community and staff links live in the account menu at the bottom.
const {
  tabs,
  openTab,
  isTabActive,
  tabLabel,
  spoofLoading,
} = useAppNavigation({ onNavigate: () => emit('closeSidebar') })

const appSectionNav = useAppSectionNav()
const settingsNav = useSettingsNav()

const isDashboardRoute = computed(() => route.path === '/dashboard' || route.path === '/dashboard/')
const activeDashboardTab = computed(() => getDashboardTabFromRoute(route))
const dashboardLacksSecurityAccess = computed(() => {
  const org = organizationStore.currentOrganization
  const lacks2FA = org?.enforcing_2fa === true && org?.['2fa_has_access'] === false
  const lacksPassword = org?.password_policy_config?.enabled && org?.password_has_access === false
  return lacks2FA || lacksPassword
})

type TopExpandableId = 'apps' | 'dashboard' | 'settings'
type SettingsScopeId = 'organization' | 'account'

// Explicit user toggles override auto-expand; navigating into a section clears its override so it opens cleanly.
const topOverrides = reactive<Partial<Record<TopExpandableId, boolean>>>({})
const appSectionOverrides = reactive<Record<string, boolean>>({})
const settingsScopeOverrides = reactive<Partial<Record<SettingsScopeId, boolean>>>({})

const LEVEL2_ROW_SHELL_CLASS = 'group/item relative flex w-full items-center rounded-md transition-colors duration-150 ease-out has-[>[data-sidebar-main]:focus-visible]:ring-2 has-[>[data-sidebar-main]:focus-visible]:ring-inset has-[>[data-sidebar-main]:focus-visible]:ring-azure-500'
const LEVEL2_CHEVRON_CLASS = 'flex w-7 shrink-0 self-stretch items-center justify-center rounded-r-md bg-transparent p-0 transition-colors duration-150 cursor-pointer select-none focus:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-azure-500'
const LEVEL3_ITEM_CLASS = 'group/sub relative flex min-h-7 w-full items-center justify-start gap-2 rounded-md px-2 py-1 text-left text-xs transition-colors duration-150 cursor-pointer select-none focus:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-azure-500'

watch(() => appSectionNav.isInApp.value, (inApp) => {
  if (inApp)
    delete topOverrides.apps
})

watch(isDashboardRoute, (inDashboard) => {
  if (inDashboard)
    delete topOverrides.dashboard
})

watch(() => settingsNav.isInSettings.value, (inSettings) => {
  if (inSettings)
    delete topOverrides.settings
})

watch(() => appSectionNav.activeTab.value, (activeKey) => {
  if (activeKey)
    delete appSectionOverrides[activeKey]
})

watch(() => settingsNav.activeSettingsScope.value, (activeScope) => {
  if (activeScope)
    delete settingsScopeOverrides[activeScope]
})

function topExpandableId(tab: Tab): TopExpandableId | null {
  if (!showInlineSections.value)
    return null
  if (tab.key === '/apps' && appSectionNav.isInApp.value)
    return 'apps'
  if (tab.key === '/dashboard' && !dashboardLacksSecurityAccess.value)
    return 'dashboard'
  if (tab.key.startsWith('/settings/'))
    return 'settings'
  return null
}

function isTopSectionExpanded(id: TopExpandableId | null): boolean {
  if (!id || !showInlineSections.value)
    return false
  const override = topOverrides[id]
  if (override !== undefined)
    return override
  if (id === 'apps')
    return appSectionNav.isInApp.value
  if (id === 'dashboard')
    return isDashboardRoute.value
  if (id === 'settings')
    return settingsNav.isInSettings.value
  return false
}

function toggleTopSection(id: TopExpandableId) {
  topOverrides[id] = !isTopSectionExpanded(id)
}

function selectTopTab(tab: Tab) {
  const expandId = topExpandableId(tab)
  if (expandId && isTabActive(tab.key))
    delete topOverrides[expandId]
  void openTab(tab)
}

function isAppSubSectionExpanded(appTabKey: string): boolean {
  const override = appSectionOverrides[appTabKey]
  if (override !== undefined)
    return override
  return appSectionNav.activeTab.value === appTabKey
}

function isAppTabActiveLeaf(appTabKey: string): boolean {
  const hasSubTabs = appSectionNav.getSubTabsForAppTab(appTabKey).length > 1
  return appSectionNav.activeTab.value === appTabKey && !(hasSubTabs && isAppSubSectionExpanded(appTabKey))
}

function toggleAppSubSection(appTabKey: string) {
  appSectionOverrides[appTabKey] = !isAppSubSectionExpanded(appTabKey)
}

function isSettingsScopeExpanded(scopeId: SettingsScopeId): boolean {
  const override = settingsScopeOverrides[scopeId]
  if (override !== undefined)
    return override
  return settingsNav.activeSettingsScope.value === scopeId
}

function isSettingsScopeActiveLeaf(scopeId: SettingsScopeId): boolean {
  return settingsNav.activeSettingsScope.value === scopeId && !isSettingsScopeExpanded(scopeId)
}

function toggleSettingsScope(scopeId: SettingsScopeId) {
  settingsScopeOverrides[scopeId] = !isSettingsScopeExpanded(scopeId)
}

function selectDashboardTab(key: (typeof dashboardTabs)[number]['key']) {
  const dashboardTab = tabs.value.find(tab => tab.key === '/dashboard')
  if (dashboardTab) {
    void openTab(dashboardTab, { target: dashboardTabLocation(key) })
    return
  }
  void router.push(dashboardTabLocation(key))
  emit('closeSidebar')
}

function selectSettingsItem(key: string) {
  settingsNav.handleSettingsSelect(key)
  emit('closeSidebar')
}

function selectSettingsScope(scope: { id: SettingsScopeId, key: string }) {
  delete settingsScopeOverrides[scope.id]
  selectSettingsItem(scope.key)
}

function selectAppTab(key: string) {
  delete appSectionOverrides[key]
  appSectionNav.handleTab(key)
  emit('closeSidebar')
}

function selectAppSubTab(key: string) {
  appSectionNav.handleSecondaryTab(key)
  emit('closeSidebar')
}

function isTopRowExpandedActive(tab: Tab): boolean {
  const expandId = topExpandableId(tab)
  return isTabActive(tab.key) && isTopSectionExpanded(expandId)
}

function isSettingsItemActive(key: string): boolean {
  return settingsNav.isInSettings.value && settingsNav.activeSettingsKey.value === key
}

function resolveHref(to: NavigationTarget): string {
  return resolveRouterHref(router, to)
}

// The account menu is teleported to the body, so clicks inside it are not outside the drawer.
onClickOutside(sidebar, () => emit('closeSidebar'), { ignore: ['[data-test="sidebar-account-menu"]'] })
</script>

<template>
  <div>
    <!-- Sidebar backdrop (mobile only) -->
    <div
      class="fixed inset-0 transition-opacity duration-200 lg:hidden z-60"
      :class="{
        'bg-slate-900/50 cursor-pointer': props.sidebarOpen,
        'bg-slate-900/0 pointer-events-none': !props.sidebarOpen,
      }"
      aria-hidden="true"
      @click="emit('closeSidebar')"
    />

    <!-- Sidebar -->
    <div
      id="sidebar"
      ref="sidebar"
      class="fixed z-60 left-4 top-16 h-[calc(100%-4rem)] w-64 flex shrink-0 flex-col overflow-x-hidden bg-slate-800 rounded-xl shadow-lg transition-transform duration-200 ease-out motion-reduce:!transition-none lg:static lg:left-0 lg:top-0 lg:h-full lg:overflow-hidden lg:bg-slate-800 lg:rounded-none lg:shadow-none lg:translate-x-0 lg:transition-[width] lg:duration-500 lg:ease-in-out"
      :class="{
        'translate-x-0': props.sidebarOpen,
        '-translate-x-[120%]': !props.sidebarOpen,
        'lg:w-64': !isRail,
        'lg:w-12': isRail,
      }"
    >
      <div class="flex h-full w-64 min-w-64 flex-col">
        <!-- Sidebar header (mobile drawer only; desktop shows Capgo brand in the global full-width top bar) -->
        <div class="mx-3 flex border-b shrink-0 border-slate-700 py-4 lg:hidden">
          <router-link
            class="group flex items-center rounded-lg cursor-pointer focus:outline-none focus-visible:ring-2 focus-visible:ring-blue-500 focus-visible:ring-offset-2 focus-visible:ring-offset-slate-800"
            to="/apps"
            aria-label="Capgo - Go to dashboard"
          >
            <span class="flex w-12 h-11 shrink-0 items-center justify-center">
              <img src="/capgo.webp" alt="Capgo logo" class="w-8 h-8 shrink-0">
            </span>
            <!-- The rail is 48px wide: hide the wordmark so its first letter does not peek past the logo. -->
            <CapgoWordtype
              class="-ml-1 h-6 w-auto shrink-0 text-slate-200 transition-[opacity,translate,color] duration-300 ease-in-out group-hover:text-white motion-reduce:transition-none"
              :class="isRail ? 'pointer-events-none -translate-x-3 opacity-0' : 'translate-x-0 opacity-100'"
              :aria-hidden="isRail"
            />
          </router-link>
        </div>

        <!-- Navigation: horizontal padding lives inside the scroll container so the thin scrollbar stays in its own right gutter -->
        <nav
          class="sidebar-nav-scroll flex-1 overflow-y-auto overflow-x-hidden py-3 transition-[padding-inline] duration-500 ease-in-out motion-reduce:!transition-none"
          :class="isRail ? 'px-0' : 'pl-3 pr-3.5'"
          :aria-label="t('pages')"
        >
          <ul class="space-y-1" data-test="sidebar-nav">
            <li v-for="tab in tabs" :key="tab.key">
              <div
                class="group relative flex w-full items-center rounded-md transition-colors duration-150 ease-out lg:rounded-lg has-[>[data-sidebar-main]:focus-visible]:ring-2 has-[>[data-sidebar-main]:focus-visible]:ring-inset has-[>[data-sidebar-main]:focus-visible]:ring-azure-500"
                :class="isTabActive(tab.key) && !isTopRowExpandedActive(tab)
                  ? 'bg-slate-700 text-white'
                  : 'hover:bg-slate-700/50'"
              >
                <span
                  v-if="isTabActive(tab.key) && !isTopRowExpandedActive(tab)"
                  class="pointer-events-none absolute left-1 top-1/2 h-5 w-1 -translate-y-1/2 rounded-full bg-azure-sidebar"
                  aria-hidden="true"
                />
                <a
                  v-if="isRoutePath(tab.key)"
                  :href="resolveHref(tab.key)"
                  data-sidebar-main
                  class="flex min-h-10 flex-1 min-w-0 items-center justify-start bg-transparent p-0 text-left text-slate-200 transition-colors duration-150 ease-out cursor-pointer select-none focus:outline-none"
                  :title="isRail ? tabLabel(tab) : undefined"
                  :aria-label="tabLabel(tab)"
                  :aria-current="isTabActive(tab.key) && !isTopRowExpandedActive(tab) ? 'page' : undefined"
                  @click="handleNavigationClick($event, () => selectTopTab(tab))"
                >
                  <span class="flex w-12 h-10 shrink-0 items-center justify-center">
                    <component
                      :is="tab.icon"
                      class="w-5 h-5 transition-colors duration-150 shrink-0"
                      :class="isTabActive(tab.key) ? 'text-white [--nav-icon-accent:var(--color-azure-sidebar)]' : 'text-slate-400 group-hover:text-slate-300'"
                    />
                  </span>
                  <span
                    class="flex items-center truncate pr-2 capitalize whitespace-nowrap text-sm"
                    :class="isTabActive(tab.key) ? 'font-semibold text-white' : 'font-medium text-slate-300 group-hover:text-white'"
                  >
                    {{ tabLabel(tab) }}
                  </span>
                </a>
                <button
                  v-else
                  type="button"
                  data-sidebar-main
                  class="flex min-h-10 flex-1 min-w-0 items-center justify-start bg-transparent p-0 text-left text-slate-200 transition-colors duration-150 ease-out cursor-pointer select-none focus:outline-none"
                  :class="{
                    'opacity-50 cursor-not-allowed': isSpoofTab(tab) && spoofLoading,
                  }"
                  :disabled="isSpoofTab(tab) && spoofLoading"
                  :title="isRail ? tabLabel(tab) : undefined"
                  :aria-label="tabLabel(tab)"
                  :aria-current="isTabActive(tab.key) && !isTopRowExpandedActive(tab) ? 'page' : undefined"
                  @click="selectTopTab(tab)"
                >
                  <span class="flex w-12 h-10 shrink-0 items-center justify-center">
                    <Spinner v-if="isSpoofTab(tab) && spoofLoading" size="w-5 h-5" />
                    <component
                      :is="tab.icon"
                      v-else
                      class="w-5 h-5 transition-colors duration-150 shrink-0"
                      :class="isTabActive(tab.key) ? 'text-white [--nav-icon-accent:var(--color-azure-sidebar)]' : 'text-slate-400 group-hover:text-slate-300'"
                    />
                  </span>
                  <span
                    class="flex items-center truncate pr-2 capitalize whitespace-nowrap text-sm"
                    :class="isTabActive(tab.key) ? 'font-semibold text-white' : 'font-medium text-slate-300 group-hover:text-white'"
                  >
                    {{ isSpoofTab(tab) && spoofLoading ? t('loading') : tabLabel(tab) }}
                  </span>
                </button>
                <button
                  v-if="topExpandableId(tab)"
                  type="button"
                  class="flex w-9 shrink-0 self-stretch items-center justify-center rounded-r-md bg-transparent p-0 transition-colors duration-150 cursor-pointer select-none focus:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-azure-500 lg:rounded-r-lg"
                  :class="isTabActive(tab.key) && !isTopRowExpandedActive(tab) ? 'text-slate-300 hover:text-white' : 'text-slate-400 hover:text-white'"
                  :data-test="`sidebar-toggle-${topExpandableId(tab)}`"
                  :aria-expanded="isTopSectionExpanded(topExpandableId(tab))"
                  :aria-label="isTopSectionExpanded(topExpandableId(tab))
                    ? t('nav-collapse-section', { section: tabLabel(tab) })
                    : t('nav-expand-section', { section: tabLabel(tab) })"
                  @click.stop="toggleTopSection(topExpandableId(tab)!)"
                >
                  <IconChevronDown
                    class="h-3.5 w-3.5 transition-transform duration-150"
                    :class="{ '-rotate-90': !isTopSectionExpanded(topExpandableId(tab)) }"
                    aria-hidden="true"
                  />
                </button>
              </div>

              <!-- Inline active App section tree (desktop expanded sidebar only) -->
              <div
                v-if="topExpandableId(tab) === 'apps' && isTopSectionExpanded('apps')"
                data-test="app-sidebar-nav"
                class="ml-5 mt-1 space-y-0.5 border-l border-slate-700/80 pl-2.5 pb-1"
              >
                <ul class="space-y-0.5">
                  <li v-for="appTab in appSectionNav.tabs.value" :key="appTab.key">
                    <div
                      :class="[
                        LEVEL2_ROW_SHELL_CLASS,
                        isAppTabActiveLeaf(appTab.key) ? 'bg-slate-700 text-white' : 'hover:bg-slate-700/50',
                      ]"
                    >
                      <span
                        v-if="isAppTabActiveLeaf(appTab.key)"
                        class="pointer-events-none absolute left-0.5 top-1/2 h-4 w-0.5 -translate-y-1/2 rounded-full bg-azure-sidebar"
                        aria-hidden="true"
                      />
                      <a
                        :href="resolveHref(appTab.key)"
                        data-sidebar-main
                        :aria-current="isAppTabActiveLeaf(appTab.key) ? 'page' : undefined"
                        :aria-label="t(appTab.label)"
                        class="flex min-h-8 flex-1 min-w-0 items-center justify-start gap-2 bg-transparent py-1 text-left text-[13px] transition-colors duration-150 cursor-pointer select-none focus:outline-none"
                        :class="[
                          appSectionNav.getSubTabsForAppTab(appTab.key).length > 1 ? 'pl-2 pr-1' : 'px-2',
                          appSectionNav.activeTab.value === appTab.key
                            ? 'font-medium text-white'
                            : 'font-normal text-slate-300 group-hover/item:text-white',
                        ]"
                        @click="handleNavigationClick($event, () => selectAppTab(appTab.key))"
                      >
                        <component
                          :is="appTab.icon"
                          v-if="appTab.icon"
                          class="h-3.5 w-3.5 shrink-0 transition-colors duration-150"
                          :class="appSectionNav.activeTab.value === appTab.key ? 'text-white [--nav-icon-accent:var(--color-azure-sidebar)]' : 'text-slate-400 group-hover/item:text-slate-300'"
                          aria-hidden="true"
                        />
                        <span class="min-w-0 flex-1 truncate first-letter:uppercase">{{ t(appTab.label) }}</span>
                        <span
                          v-if="appTab.badge"
                          class="d-badge d-badge-xs shrink-0 border-0 bg-white/10 text-[10px] font-medium text-slate-300"
                        >
                          {{ t(appTab.badge) }}
                        </span>
                      </a>
                      <button
                        v-if="appSectionNav.getSubTabsForAppTab(appTab.key).length > 1"
                        type="button"
                        :class="[
                          LEVEL2_CHEVRON_CLASS,
                          isAppTabActiveLeaf(appTab.key) ? 'text-slate-300 hover:text-white' : 'text-slate-400 hover:text-white',
                        ]"
                        :aria-expanded="isAppSubSectionExpanded(appTab.key)"
                        :aria-label="isAppSubSectionExpanded(appTab.key)
                          ? t('nav-collapse-section', { section: t(appTab.label) })
                          : t('nav-expand-section', { section: t(appTab.label) })"
                        @click.stop="toggleAppSubSection(appTab.key)"
                      >
                        <IconChevronDown
                          class="h-3 w-3 transition-transform duration-150"
                          :class="{ '-rotate-90': !isAppSubSectionExpanded(appTab.key) }"
                          aria-hidden="true"
                        />
                      </button>
                    </div>

                    <!-- Nested sub-pages (Observe, Builds, Notifications, Settings, or active resource tabs) -->
                    <ul
                      v-if="appSectionNav.getSubTabsForAppTab(appTab.key).length > 1 && isAppSubSectionExpanded(appTab.key)"
                      :data-test="appSectionNav.activeTab.value === appTab.key ? 'app-section-subnav' : undefined"
                      class="ml-3.5 mt-0.5 space-y-0.5 border-l border-slate-700/70 pl-2 pb-1"
                    >
                      <li v-for="subTab in appSectionNav.getSubTabsForAppTab(appTab.key)" :key="subTab.key">
                        <a
                          :href="resolveHref(appSectionNav.getSecondaryTabLocation(subTab.key))"
                          :aria-current="appSectionNav.activeSecondaryTab.value === subTab.key ? 'page' : undefined"
                          :aria-label="t(subTab.label)"
                          :class="[
                            LEVEL3_ITEM_CLASS,
                            appSectionNav.activeSecondaryTab.value === subTab.key
                              ? 'bg-slate-700 font-medium text-white'
                              : 'font-normal text-slate-300 hover:bg-slate-700/50 hover:text-white',
                          ]"
                          @click="handleNavigationClick($event, () => selectAppSubTab(subTab.key))"
                        >
                          <span
                            v-if="appSectionNav.activeSecondaryTab.value === subTab.key"
                            class="pointer-events-none absolute left-0.5 top-1/2 h-3.5 w-0.5 -translate-y-1/2 rounded-full bg-azure-sidebar"
                            aria-hidden="true"
                          />
                          <component
                            :is="subTab.icon"
                            v-if="subTab.icon"
                            class="h-3.5 w-3.5 shrink-0 transition-colors duration-150"
                            :class="appSectionNav.activeSecondaryTab.value === subTab.key ? 'text-white [--nav-icon-accent:var(--color-azure-sidebar)]' : 'text-slate-400 group-hover/sub:text-slate-300'"
                            aria-hidden="true"
                          />
                          <span class="min-w-0 flex-1 truncate first-letter:uppercase">{{ t(subTab.label) }}</span>
                          <span
                            v-if="subTab.badge"
                            class="d-badge d-badge-xs shrink-0 border-0 bg-white/10 text-[10px] font-medium text-slate-300"
                          >
                            {{ t(subTab.badge) }}
                          </span>
                        </a>
                      </li>
                    </ul>
                  </li>
                </ul>
              </div>

              <!-- Inline Dashboard sub-sections (desktop expanded sidebar only) -->
              <ul
                v-if="topExpandableId(tab) === 'dashboard' && isTopSectionExpanded('dashboard')"
                data-test="dashboard-navigation"
                class="ml-5 mt-1 space-y-0.5 border-l border-slate-700/80 pl-2.5 pb-1"
              >
                <li v-for="dashTab in dashboardTabs" :key="dashTab.key">
                  <a
                    :href="resolveHref(dashboardTabLocation(dashTab.key))"
                    :aria-current="isDashboardRoute && activeDashboardTab === dashTab.key ? 'page' : undefined"
                    :aria-label="t(dashTab.label)"
                    class="group/item relative flex min-h-8 w-full items-center justify-start gap-2 rounded-md px-2 py-1 text-left text-[13px] transition-colors duration-150 cursor-pointer select-none focus:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-azure-500"
                    :class="isDashboardRoute && activeDashboardTab === dashTab.key
                      ? 'bg-slate-700 font-medium text-white'
                      : 'font-normal text-slate-300 hover:bg-slate-700/50 hover:text-white'"
                    @click="handleNavigationClick($event, () => selectDashboardTab(dashTab.key))"
                  >
                    <span
                      v-if="isDashboardRoute && activeDashboardTab === dashTab.key"
                      class="pointer-events-none absolute left-0.5 top-1/2 h-4 w-0.5 -translate-y-1/2 rounded-full bg-azure-sidebar"
                      aria-hidden="true"
                    />
                    <component
                      :is="dashTab.icon"
                      v-if="dashTab.icon"
                      class="h-3.5 w-3.5 shrink-0 transition-colors duration-150"
                      :class="isDashboardRoute && activeDashboardTab === dashTab.key ? 'text-white [--nav-icon-accent:var(--color-azure-sidebar)]' : 'text-slate-400 group-hover/item:text-slate-300'"
                      aria-hidden="true"
                    />
                    <span class="min-w-0 flex-1 truncate first-letter:uppercase">{{ t(dashTab.label) }}</span>
                    <span
                      v-if="dashTab.badge"
                      class="d-badge d-badge-xs shrink-0 border-0 bg-white/10 text-[10px] font-medium text-slate-300"
                    >
                      {{ t(dashTab.badge) }}
                    </span>
                  </a>
                </li>
              </ul>

              <!-- Inline Organization & Account Settings tree (mirrors Apps's collapsible Level 2 -> Level 3 hierarchy) -->
              <div
                v-if="topExpandableId(tab) === 'settings' && isTopSectionExpanded('settings')"
                data-test="settings-navigation"
                class="ml-5 mt-1 space-y-0.5 border-l border-slate-700/80 pl-2.5 pb-1"
              >
                <ul class="space-y-0.5">
                  <li v-for="scope in settingsNav.settingsScopes.value" :key="scope.id">
                    <div
                      :class="[
                        LEVEL2_ROW_SHELL_CLASS,
                        isSettingsScopeActiveLeaf(scope.id) ? 'bg-slate-700 text-white' : 'hover:bg-slate-700/50',
                      ]"
                    >
                      <span
                        v-if="isSettingsScopeActiveLeaf(scope.id)"
                        class="pointer-events-none absolute left-0.5 top-1/2 h-4 w-0.5 -translate-y-1/2 rounded-full bg-azure-sidebar"
                        aria-hidden="true"
                      />
                      <a
                        :href="resolveHref(scope.key)"
                        data-sidebar-main
                        :aria-current="isSettingsScopeActiveLeaf(scope.id) ? 'page' : undefined"
                        :aria-label="t(scope.label)"
                        :data-test="scope.switchTestId"
                        class="flex min-h-8 flex-1 min-w-0 items-center justify-start gap-2 bg-transparent py-1 pl-2 pr-1 text-left text-[13px] transition-colors duration-150 cursor-pointer select-none focus:outline-none"
                        :class="settingsNav.activeSettingsScope.value === scope.id
                          ? 'font-medium text-white'
                          : 'font-normal text-slate-300 group-hover/item:text-white'"
                        @click="handleNavigationClick($event, () => selectSettingsScope(scope))"
                      >
                        <component
                          :is="scope.icon"
                          v-if="scope.icon"
                          class="h-3.5 w-3.5 shrink-0 transition-colors duration-150"
                          :class="settingsNav.activeSettingsScope.value === scope.id ? 'text-white [--nav-icon-accent:var(--color-azure-sidebar)]' : 'text-slate-400 group-hover/item:text-slate-300'"
                          aria-hidden="true"
                        />
                        <span class="min-w-0 flex-1 truncate first-letter:uppercase">{{ t(scope.label) }}</span>
                      </a>
                      <button
                        type="button"
                        :class="[
                          LEVEL2_CHEVRON_CLASS,
                          isSettingsScopeActiveLeaf(scope.id) ? 'text-slate-300 hover:text-white' : 'text-slate-400 hover:text-white',
                        ]"
                        :data-test="`sidebar-toggle-settings-${scope.id}`"
                        :aria-expanded="isSettingsScopeExpanded(scope.id)"
                        :aria-label="isSettingsScopeExpanded(scope.id)
                          ? t('nav-collapse-section', { section: t(scope.label) })
                          : t('nav-expand-section', { section: t(scope.label) })"
                        @click.stop="toggleSettingsScope(scope.id)"
                      >
                        <IconChevronDown
                          class="h-3 w-3 transition-transform duration-150"
                          :class="{ '-rotate-90': !isSettingsScopeExpanded(scope.id) }"
                          aria-hidden="true"
                        />
                      </button>
                    </div>

                    <div
                      v-if="isSettingsScopeExpanded(scope.id)"
                      class="ml-3.5 mt-0.5 space-y-0.5 border-l border-slate-700/70 pl-2 pb-1"
                    >
                      <div v-for="(group, groupIndex) in scope.groups" :key="group.id">
                        <div
                          v-if="group.label"
                          class="select-none px-2 pb-0.5 text-[10px] font-semibold uppercase tracking-wider text-slate-400/80"
                          :class="groupIndex > 0 ? 'pt-2' : 'pt-1'"
                        >
                          {{ t(group.label) }}
                        </div>
                        <ul class="space-y-0.5">
                          <li v-for="item in group.items" :key="item.key">
                            <a
                              :href="resolveHref(item.key)"
                              :aria-current="isSettingsItemActive(item.key) ? 'page' : undefined"
                              :aria-label="t(item.label)"
                              :class="[
                                LEVEL3_ITEM_CLASS,
                                isSettingsItemActive(item.key)
                                  ? 'bg-slate-700 font-medium text-white'
                                  : 'font-normal text-slate-300 hover:bg-slate-700/50 hover:text-white',
                              ]"
                              @click="handleNavigationClick($event, () => selectSettingsItem(item.key))"
                            >
                              <span
                                v-if="isSettingsItemActive(item.key)"
                                class="pointer-events-none absolute left-0.5 top-1/2 h-3.5 w-0.5 -translate-y-1/2 rounded-full bg-azure-sidebar"
                                aria-hidden="true"
                              />
                              <component
                                :is="item.icon"
                                v-if="item.icon"
                                class="h-3.5 w-3.5 shrink-0 transition-colors duration-150"
                                :class="isSettingsItemActive(item.key) ? 'text-white [--nav-icon-accent:var(--color-azure-sidebar)]' : 'text-slate-400 group-hover/sub:text-slate-300'"
                                aria-hidden="true"
                              />
                              <span class="min-w-0 flex-1 truncate first-letter:uppercase">{{ t(item.label) }}</span>
                              <span
                                v-if="item.badge"
                                class="d-badge d-badge-xs shrink-0 border-0 bg-white/10 text-[10px] font-medium text-slate-300"
                              >
                                {{ t(item.badge) }}
                              </span>
                            </a>
                          </li>
                        </ul>
                      </div>
                    </div>
                  </li>
                </ul>
              </div>
            </li>
          </ul>
        </nav>

        <!-- Getting started & CI/CD setup reminders docked at the bottom so they never shift primary navigation -->
        <GettingStartedNav
          :compact="isRail"
          class="shrink-0 transition-[padding-inline] duration-500 ease-in-out motion-reduce:!transition-none"
          :class="isRail ? 'px-0' : 'px-3'"
        />

        <!-- User menu -->
        <div
          class="shrink-0 transition-[padding-inline] duration-500 ease-in-out motion-reduce:!transition-none"
          :class="isRail ? 'px-0' : 'px-3'"
        >
          <div class="pt-2 border-t border-slate-700">
            <div v-if="main.user" class="flex items-center">
              <DropdownProfile class="w-full" :compact="isRail" @navigate="emit('closeSidebar')" />
            </div>
          </div>
        </div>
      </div>
    </div>
    <LogAsDialogField />
  </div>
</template>

<style scoped>
.sidebar-nav-scroll {
  scrollbar-width: thin;
  scrollbar-color: rgb(100 116 139 / 0.45) transparent;
}
</style>
