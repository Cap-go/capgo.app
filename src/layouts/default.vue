<script setup lang="ts">
import type { OrganizationApp } from '~/stores/organization'
import { Capacitor } from '@capacitor/core'
import { useLocalStorage, useMediaQuery } from '@vueuse/core'
import { computed, defineAsyncComponent, onBeforeUnmount, ref, useTemplateRef, watch } from 'vue'
import { useRoute } from 'vue-router'
import LogAsDialogField from '~/components/LogAsDialogField.vue'
import { useEdgeSwipeBack } from '~/composables/useEdgeSwipeBack'
import { isNativeChromeEnabled, useNativeChrome } from '~/composables/useNativeChrome'
import { useRealtimeCLIFeed } from '~/composables/useRealtimeCLIFeed'
import { useConsole } from '~/services/console'
import { collapseSimulatorViewer, simulatorViewer } from '~/services/simulatorViewer'
import { useMainStore } from '~/stores/main'
import { isPendingOrganizationInvite, useOrganizationStore } from '~/stores/organization'
import { shouldSkipOnboardingResume } from '~/utils/appOnboardingProgress'
import { getOnboardingExploreBannerAppId, getOnboardingResumeAppId } from '~/utils/onboardingRedirect'
import Navbar from '../components/Navbar.vue'
import Sidebar from '../components/Sidebar.vue'

// Overlays and prompts that wait on their own data load after the page instead of blocking it.
const SimulatorLayer = defineAsyncComponent(() => import('~/components/dashboard/SimulatorLayer.vue'))
const AssistantChat = defineAsyncComponent(() => import('~/components/assistant/AssistantChat.vue'))
const OnboardingExploreBanner = defineAsyncComponent(() => import('~/components/dashboard/OnboardingExploreBanner.vue'))
const OnboardingExploreReminder = defineAsyncComponent(() => import('~/components/dashboard/OnboardingExploreReminder.vue'))
const PastDueBanner = defineAsyncComponent(() => import('~/components/dashboard/PastDueBanner.vue'))
const TrialCardPrompt = defineAsyncComponent(() => import('~/components/dashboard/TrialCardPrompt.vue'))
const ConsoleUpdatePrompt = defineAsyncComponent(() => import('~/components/changelog/ConsoleUpdatePrompt.vue'))
const LegacyChannelSelfModal = defineAsyncComponent(() => import('~/components/dashboard/LegacyChannelSelfModal.vue'))

const sidebarOpen = ref(false)
const sidebarCollapsedPreference = useLocalStorage('capgo-sidebar-collapsed', false)
const isDesktop = useMediaQuery('(min-width: 1024px)')
const sidebarCollapsed = computed(() => isDesktop.value && sidebarCollapsedPreference.value)

function toggleSidebarCollapse() {
  sidebarCollapsedPreference.value = !sidebarCollapsedPreference.value
}

const pendingOnboardingAppId = ref('')
const route = useRoute()
const capgo = useConsole()
const organizationStore = useOrganizationStore()
const main = useMainStore()
let onboardingLookupRun = 0
const ONBOARDING_APPS_MAX_AGE_MS = 60_000

const selectableOrganizations = computed(() => organizationStore.organizations.filter(org => !isPendingOrganizationInvite(org)))
const selectableOrganizationIds = computed(() => selectableOrganizations.value.map(org => org.gid).sort().join(','))

async function refreshPendingOnboardingApp() {
  const lookupRun = ++onboardingLookupRun
  pendingOnboardingAppId.value = ''

  if (/^\/app\/new\/?$/.test(route.path) || /^\/app\/[^/]+\/getting-started\/?$/.test(route.path) || /^\/app\/[^/]+\/ci-cd\/?$/.test(route.path) || route.path === '/onboarding' || route.path.startsWith('/onboarding/'))
    return

  try {
    await organizationStore.awaitInitialLoad()
  }
  catch {
    return
  }
  // A newer lookup (route change) started while this one waited.
  if (lookupRun !== onboardingLookupRun)
    return

  const singleOrganization = selectableOrganizations.value.length === 1
    ? selectableOrganizations.value[0]
    : undefined
  if (!singleOrganization || singleOrganization.app_count > 1)
    return

  const routeAppId = 'app' in route.params && typeof route.params.app === 'string' ? route.params.app : null
  const candidateAppId = routeAppId ?? getOnboardingResumeAppId(main.user?.id ?? main.auth?.id)

  // Reuse the organization store's apps when it loaded them recently, instead
  // of querying the apps table on every route change. An app registered
  // outside this session (CLI or AI agent) shows up within that window.
  const storeApps = organizationStore.getFreshOrgApps(singleOrganization.gid, ONBOARDING_APPS_MAX_AGE_MS)
  let data: Pick<OrganizationApp, 'app_id' | 'need_onboarding' | 'onboarding'>[] | null
  if (storeApps) {
    data = storeApps.slice(0, 2)
  }
  else {
    const result = await capgo.from('apps')
      .select('app_id, need_onboarding, onboarding')
      .eq('owner_org', singleOrganization.gid)
      .limit(2)

    if (lookupRun !== onboardingLookupRun)
      return

    if (result.error) {
      console.error('Cannot resolve pending onboarding app', result.error)
      return
    }
    data = result.data
  }

  if (!data || data.length !== 1)
    return

  const app = data[0]
  if (candidateAppId && app.app_id !== candidateAppId)
    return

  if (shouldSkipOnboardingResume(app.onboarding))
    return

  pendingOnboardingAppId.value = getOnboardingExploreBannerAppId({
    app,
    organizationAppCount: data.length,
    organizationCount: selectableOrganizations.value.length,
  }) ?? ''
}

watch([
  () => route.path,
  selectableOrganizationIds,
  () => organizationStore.appsCatalogVersion,
  () => main.user?.id ?? main.auth?.id,
  // Onboarding state the store refreshed (getting started, CLI progress).
  () => {
    const orgs = selectableOrganizations.value
    return orgs.length === 1 ? JSON.stringify(organizationStore.getFreshOrgApps(orgs[0].gid, ONBOARDING_APPS_MAX_AGE_MS)?.slice(0, 2).map(app => [app.app_id, app.need_onboarding, app.onboarding]) ?? null) : ''
  },
], refreshPendingOnboardingApp, { immediate: true })

// Initialize realtime CLI activity feed (toasts for CLI actions)
useRealtimeCLIFeed()

// In the Capacitor app, the native floating tabbar stays native while the web
// Navbar renders interactive breadcrumbs + alerts (replacing the old native
// navbar and stacked horizontal segment rows).
const nativeChrome = isNativeChromeEnabled
// Other layouts (including the scanner) share native navigation but have no viewer.
onBeforeUnmount(collapseSimulatorViewer)
const contentShell = useTemplateRef<HTMLElement>('contentShell')
const { goBack, canGoBack, showBack, isWebTabbarActive } = useNativeChrome({ navbar: false, webTabbar: true })
watch(isWebTabbarActive, (active) => {
  if (active)
    sidebarOpen.value = false
}, { immediate: true })
useEdgeSwipeBack(contentShell, {
  enabled: nativeChrome && Capacitor.getPlatform() === 'ios',
  canGoBack,
  onBack: goBack,
})
</script>

<template>
  <div
    v-if="nativeChrome"
    data-test="dashboard-shell"
    class="native-chrome-shell flex flex-col h-full overflow-hidden bg-slate-100 dark:bg-slate-900"
  >
    <Navbar
      native-shell
      :show-mobile-menu="false"
      :show-back-button="showBack"
      @back="goBack"
    />
    <div ref="contentShell" class="native-chrome-content flex flex-col flex-1 min-h-0 overflow-hidden bg-slate-100 dark:bg-slate-900">
      <PastDueBanner />
      <OnboardingExploreBanner v-if="pendingOnboardingAppId" :app-id="pendingOnboardingAppId" />
      <OnboardingExploreReminder v-if="pendingOnboardingAppId" :app-id="pendingOnboardingAppId" />
      <main class="w-full flex-1 min-h-0 overflow-hidden">
        <RouterView class="native-route-scroll h-full overflow-y-auto grow" />
      </main>
    </div>
    <SimulatorLayer v-if="simulatorViewer" :key="simulatorViewer.id" :url="simulatorViewer.url" />
    <LogAsDialogField />
    <TrialCardPrompt />
    <LegacyChannelSelfModal />
  </div>
  <!-- Below lg the sidebar is an overlay drawer, so the safe areas take the content color instead of the sidebar color.
       When the mobile web floating tabbar is active, document scrolling replaces the fixed shell so iOS Safari can minimize
       its bottom toolbar, and safe-area bottom padding is omitted here so there is no double bottom margin. -->
  <div
    v-else
    class="flex flex-col h-full overflow-hidden bg-slate-100 dark:bg-slate-900 lg:bg-slate-800 lg:dark:bg-slate-800"
    :class="isWebTabbarActive ? 'web-tabbar-shell px-safe' : 'pt-safe safe-areas'"
  >
    <!-- Global full-width header -->
    <Navbar
      :sidebar-open="sidebarOpen"
      :sidebar-collapsed="sidebarCollapsed"
      :show-mobile-menu="!isWebTabbarActive"
      :sticky-mobile="isWebTabbarActive"
      @toggle-sidebar="sidebarOpen = !sidebarOpen"
      @toggle-sidebar-collapse="toggleSidebarCollapse"
    />
    <!-- Below header: Sidebar + rounded Content card -->
    <div class="flex flex-1 min-h-0 overflow-hidden" :class="{ 'web-tabbar-body': isWebTabbarActive }">
      <!-- Sidebar (desktop only when mobile web floating tabbar is active) -->
      <Sidebar
        v-if="!isWebTabbarActive"
        :sidebar-open="sidebarOpen"
        :sidebar-collapsed="sidebarCollapsed"
        @close-sidebar="sidebarOpen = false"
      />
      <!-- Content area -->
      <div
        data-test="dashboard-shell"
        class="flex flex-col flex-1 min-w-0 h-full overflow-hidden transition-[padding-inline,padding-block] duration-500 ease-in-out motion-reduce:!transition-none"
        :class="sidebarCollapsed ? 'lg:pt-0 lg:pr-0 lg:pb-0' : 'lg:pt-3 lg:pr-3 lg:pb-3'"
      >
        <div
          class="flex flex-col h-full overflow-hidden lg:border border-gray-200 dark:border-gray-700 bg-slate-100 dark:bg-slate-900 transition-[border-radius,box-shadow,border-color] duration-500 ease-in-out motion-reduce:!transition-none"
          :class="[
            sidebarCollapsed ? 'lg:rounded-none lg:border-transparent lg:dark:border-transparent lg:shadow-none' : 'lg:rounded-xl lg:shadow-sm',
            { 'web-tabbar-content': isWebTabbarActive },
          ]"
        >
          <!-- App and settings layouts are nested inside this shared dashboard shell. -->
          <PastDueBanner />
          <OnboardingExploreBanner v-if="pendingOnboardingAppId" :app-id="pendingOnboardingAppId" />
          <OnboardingExploreReminder v-if="pendingOnboardingAppId" :app-id="pendingOnboardingAppId" />
          <main class="w-full h-full overflow-hidden">
            <RouterView class="native-route-scroll h-full overflow-y-auto grow" />
          </main>
        </div>
      </div>
    </div>
    <LogAsDialogField v-if="isWebTabbarActive" />
    <AssistantChat />
    <TrialCardPrompt />
    <LegacyChannelSelfModal />
    <!-- Web only: the native app receives console updates through Capgo live updates. -->
    <ConsoleUpdatePrompt />
  </div>
</template>
