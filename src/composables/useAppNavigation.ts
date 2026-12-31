import type { RouteLocationRaw } from 'vue-router'
import type { Tab } from '~/components/comp_def'
import { Browser } from '@capacitor/browser'
import { Capacitor } from '@capacitor/core'
import { computed, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { useRoute, useRouter } from 'vue-router'
import { toast } from 'vue-sonner'
import { ADMIN_DASHBOARD_URL } from '~/constants/adminDashboard'
import IconApps from '~/icons/apps.svg?component'
import IconBot from '~/icons/assistant.svg?component'
import IconDiscord from '~/icons/brands/discord.svg?component'
import IconChart from '~/icons/dashboard.svg?component'
import IconDoc from '~/icons/file-text.svg?component'
import IconGift from '~/icons/gift.svg?component'
import IconHeadset from '~/icons/headset.svg?component'
import IconScanQrCode from '~/icons/qr-code.svg?component'
import IconSettings from '~/icons/settings.svg?component'
import IconShield from '~/icons/shield-check.svg?component'
import IconApiKey from '~/icons/shield-key.svg?component'
import IconSparkles from '~/icons/sparkles.svg?component'
import IconVenetianMask from '~/icons/venetian-mask.svg?component'
import { isSpoofed, unspoofUser, useConsole } from '~/services/console'
import { logAsUser } from '~/services/logAs'
import { useDialogV2Store } from '~/stores/dialogv2'
import { useMainStore } from '~/stores/main'
import { isPendingOrganizationInvite, useOrganizationStore } from '~/stores/organization'
import { isNavigationPathActive } from '~/utils/navigationPath'
import {
  allowOnboardingDashboardExploration,
  canExploreOnboardingDashboard,
  getAppGettingStartedPath,
  getOnboardingExploreBannerAppId,
  getOnboardingResumeAppId,
  isNewOnboardingUser,
  ONBOARDING_DASHBOARD_EXPLORED_EVENT,
  shouldConfirmOnboardingDashboardExploration,
} from '~/utils/onboardingRedirect'

// Shared across every consumer (web sidebar and native chrome) so the log-as
// dialog input and spoof state stay in sync whichever surface opened them.
const spoofed = ref(isSpoofed())
const spoofLoading = ref(false)
const logAsInput = ref('')
// Monotonic token shared across navigation surfaces so an older async
// Dashboard catalog check cannot open a dialog after a newer selection.
let navigationRequestId = 0

function cancelPendingNavigation() {
  navigationRequestId += 1
}

// Capacitor WebViews do not reliably hand window.open to the system browser.
function openExternalUrl(url: string) {
  if (Capacitor.isNativePlatform()) {
    void Browser.open({ url })
    return
  }
  window.open(url, '_blank', 'noopener,noreferrer')
}

export function isSpoofTab(tab: Tab) {
  return tab.key === '#log-as' || tab.key === '#unspoof'
}

/**
 * Console destinations shared by the web sidebar and the native Capacitor
 * tabbar/menu, plus the navigation side effects (onboarding confirmation,
 * log-as, unspoof) that must behave the same on both surfaces.
 */
export function useAppNavigation(options: { onNavigate?: () => void } = {}) {
  const main = useMainStore()
  const organizationStore = useOrganizationStore()
  const dialogStore = useDialogV2Store()
  const router = useRouter()
  const route = useRoute()
  const { t } = useI18n()
  const isNativePlatform = Capacitor.isNativePlatform()

  // Logout and login change the persisted spoof session outside this module.
  watch(() => main.auth?.id, () => {
    spoofed.value = isSpoofed()
  })

  async function openLogAsDialog() {
    let identifier = ''
    logAsInput.value = ''

    dialogStore.openDialog({
      title: t('log-as'),
      buttons: [
        {
          text: t('button-cancel'),
          role: 'cancel',
        },
        {
          text: t('log-as'),
          role: 'primary',
          handler: () => {
            identifier = logAsInput.value
          },
        },
      ],
    })
    await dialogStore.onDialogDismiss()

    if (identifier) {
      spoofLoading.value = true
      try {
        await logAsUser(identifier, router)
      }
      catch {
        // logAsUser already shows an error toast
      }
      finally {
        spoofLoading.value = false
      }
    }
  }

  function submitLogAsDialog() {
    const logAsButton = dialogStore.dialogOptions?.buttons?.find(button => button.text === t('log-as') && button.role !== 'cancel')
    if (logAsButton)
      void dialogStore.closeDialog(logAsButton)
  }

  async function resetSpoofedUser() {
    spoofLoading.value = true
    try {
      const restored = await unspoofUser()
      spoofed.value = isSpoofed()

      if (!restored) {
        if (!spoofed.value)
          toast.error(t('spoof-session-cleared'))
        return
      }

      toast.success(t('spoof-stopped-reload'))
      setTimeout(() => {
        router.replace('/dashboard').then(() => {
          globalThis.location.reload()
        })
      }, 1000)
    }
    finally {
      spoofLoading.value = false
    }
  }

  function isTabActive(tab: string) {
    return isNavigationPathActive(tab, route.path)
  }

  // Wait for an in-flight initial load or apps catalog refresh to settle, bounded
  // by timeoutMs and also ending immediately if appsCatalogError is set (since a
  // failed catalog query leaves organizationStore.awaitInitialLoad() unsettled).
  function awaitBoundedCatalogReady(timeoutMs = 5000) {
    return new Promise<boolean>((resolve) => {
      let settled = false
      let timer: ReturnType<typeof setTimeout> | undefined
      let stop: (() => void) | undefined
      const finish = (ready: boolean) => {
        if (settled)
          return
        settled = true
        if (timer !== undefined)
          clearTimeout(timer)
        stop?.()
        resolve(ready)
      }

      const initialPromise = organizationStore.awaitInitialLoad?.()
      let initialDone = !initialPromise
      const maybeFinish = () => {
        if (organizationStore.appsCatalogError) {
          finish(false)
          return
        }
        if (initialDone && !organizationStore.appsCatalogLoading)
          finish(true)
      }

      stop = watch(
        () => [organizationStore.appsCatalogLoading, organizationStore.appsCatalogError, organizationStore.appsCatalogVersion] as const,
        () => maybeFinish(),
        { immediate: true },
      )

      if (initialPromise && !settled) {
        void initialPromise.then(
          () => {
            initialDone = true
            maybeFinish()
          },
          () => finish(false),
        )
      }

      if (!settled)
        timer = setTimeout(() => finish(false), timeoutMs)
    })
  }

  // Memberships load before apps. Only a single membership can require setup.
  function canSkipSetupCatalogWait() {
    return organizationStore.appsCatalogLoading && organizationStore.hasMultipleCurrentMemberships()
  }

  // The app still in setup, under the same conditions as the setup redirect (new
  // user, one organization, one app). Used only to ask before leaving setup, never
  // to grant dashboard exploration.
  async function resolvePendingSetupAppId() {
    if (!isNewOnboardingUser(main.auth?.created_at ?? main.user?.created_at))
      return null

    if (canSkipSetupCatalogWait())
      return null

    const catalogReady = await awaitBoundedCatalogReady()
    const orgs = organizationStore.organizations.filter(org => !isPendingOrganizationInvite(org))
    if (orgs.length !== 1)
      return null

    const orgId = orgs[0].gid
    let apps: Array<{ app_id: string, need_onboarding: boolean, onboarding?: unknown }> | undefined = catalogReady && !organizationStore.appsCatalogError
      ? (organizationStore.getFreshOrgApps ? organizationStore.getFreshOrgApps(orgId) : organizationStore.getAppsByOrgId(orgId))
      : undefined

    // Never treat an unresolved/failed/timed-out catalog as an empty app list:
    // fall back to a bounded 2-row query (matching default.vue) so Dashboard
    // still asks before leaving setup without hanging if the request stalls.
    if (apps === undefined) {
      let fallbackTimer: ReturnType<typeof setTimeout> | undefined
      try {
        const consoleClient = useConsole()
        const query = consoleClient
          .from('apps')
          .select('app_id, need_onboarding, onboarding')
          .eq('owner_org', orgId)
          .limit(2)
        const result = await Promise.race([
          query,
          new Promise<null>((resolve) => {
            fallbackTimer = setTimeout(() => resolve(null), 5000)
          }),
        ])
        if (!result || result.error || !result.data)
          return null
        apps = result.data
      }
      catch {
        return null
      }
      finally {
        if (fallbackTimer !== undefined)
          clearTimeout(fallbackTimer)
      }
    }

    if (!apps)
      return null
    return getOnboardingExploreBannerAppId({ app: apps[0] ?? null, organizationAppCount: apps.length, organizationCount: orgs.length })
  }

  // `replace` is for native tab roots, which switch in place instead of stacking history.
  // `target` overrides the final destination while keeping `tab.key` for onboarding confirmation.
  async function openTab(tab: Tab, navigation: { replace?: boolean, target?: RouteLocationRaw } = {}) {
    if (isSpoofTab(tab) && spoofLoading.value)
      return

    const requestId = ++navigationRequestId
    const onboardingUserId = main.user?.id ?? main.auth?.id
    const gettingStartedAppId = route.name === '/app/[app].getting-started' && typeof route.params.app === 'string'
      ? route.params.app
      : null
    const isPendingOnboardingResume = !!gettingStartedAppId
      && organizationStore.getAppByAppId(gettingStartedAppId)?.need_onboarding === true
    let onboardingResumeAppId = isPendingOnboardingResume
      ? gettingStartedAppId
      : getOnboardingResumeAppId(onboardingUserId)
    // Only Dashboard triggers the setup confirmation; keep API keys and other
    // destinations independent of the app catalog lookup.
    if (!onboardingResumeAppId && tab.key === '/dashboard' && !canExploreOnboardingDashboard(onboardingUserId)) {
      onboardingResumeAppId = await resolvePendingSetupAppId()
      if (requestId !== navigationRequestId)
        return
    }
    const requiresOnboardingExplorationConfirmation = shouldConfirmOnboardingDashboardExploration({
      destination: tab.key,
      resumeAppId: onboardingResumeAppId,
      userId: onboardingUserId,
    })

    // API keys is always reachable during setup (see the onboarding redirect
    // exemptions). Getting started's own shortcut also records the resume app.
    if (tab.key === '/apikeys' && isPendingOnboardingResume)
      allowOnboardingDashboardExploration(onboardingUserId, onboardingResumeAppId)

    if (requiresOnboardingExplorationConfirmation) {
      options.onNavigate?.()
      dialogStore.openDialog({
        title: t('app-onboarding-explore-dashboard-confirm-title'),
        description: t('app-onboarding-explore-dashboard-confirm-description'),
        buttons: [
          { text: t('app-onboarding-continue-setup'), role: 'secondary' },
          { text: t('app-onboarding-explore-dashboard'), role: 'primary' },
        ],
      })
      const wasCanceled = await dialogStore.onDialogDismiss()
      if (wasCanceled)
        return
      if (dialogStore.lastButtonRole === 'secondary' && onboardingResumeAppId) {
        return router.push(getAppGettingStartedPath(onboardingResumeAppId))
      }
      if (dialogStore.lastButtonRole !== 'primary')
        return

      window.dispatchEvent(new Event(ONBOARDING_DASHBOARD_EXPLORED_EVENT))
      allowOnboardingDashboardExploration(onboardingUserId, onboardingResumeAppId)
    }

    const destination = navigation.target ?? tab.key
    if (tab.onClick && !navigation.target)
      tab.onClick(tab.key)
    else if (navigation.replace)
      await router.replace(destination)
    else
      await router.push(destination)
    options.onNavigate?.()
  }

  // One navigation model for every surface: the web sidebar and the native
  // tabbar show `tabs`, the account menu and the native "More" sheet show
  // `menuTabs`. Order follows PostHog usage (console, Dec 2026): Apps is the
  // most clicked destination, then Dashboard, API keys, Settings and the AI
  // assistant. Help, community and staff links are rare, so they share one menu.
  const tabs = computed<Tab[]>(() => [
    { label: 'apps', icon: IconApps, key: '/apps' },
    { label: 'dashboard', icon: IconChart, key: '/dashboard' },
    // Previewing a bundle on a phone is the main reason to open the native app.
    ...(isNativePlatform ? [{ label: 'test-preview', icon: IconScanQrCode, key: '/scan' }] : []),
    { label: 'api-keys', icon: IconApiKey, key: '/apikeys' },
    { label: 'ai-assistant', icon: IconBot, key: '/mcp' },
    // Organization and account settings share one entry; the settings page switches between them.
    ...(main.user
      ? [{ label: 'settings', icon: IconSettings, key: organizationStore.currentOrganization ? '/settings/organization' : '/settings/account' }]
      : []),
    // A spoofed session must stay obvious, so its exit stays in the main navigation.
    ...(spoofed.value
      ? [{ label: 'reset-spoofed-user', icon: IconVenetianMask, key: '#unspoof', onClick: () => void resetSpoofedUser() }]
      : []),
  ])

  const menuTabs = computed<Tab[]>(() => [
    // In-console page: release notes of the console, CLI, updater and plugins.
    { label: 'changelog-whats-new', icon: IconSparkles, key: '/changelog', group: 'help' },
    { label: 'documentation', icon: IconDoc, key: '#documentation', href: 'https://capgo.app/docs', group: 'help', onClick: () => openExternalUrl('https://capgo.app/docs'), redirect: true },
    { label: 'discord', icon: IconDiscord, key: '#discord', href: 'https://discord.capgo.app', group: 'help', onClick: () => openExternalUrl('https://discord.capgo.app'), redirect: true },
    { label: 'support', icon: IconHeadset, key: '#support', href: 'https://support.capgo.app', group: 'help', onClick: () => openExternalUrl('https://support.capgo.app'), redirect: true },
    // Referral program is web only: no affiliate links in the store app.
    ...(isNativePlatform
      ? []
      : [{ label: 'refer-and-earn', icon: IconGift, key: '#refer-and-earn', href: 'https://capgo.affonso.io', group: 'help', onClick: () => openExternalUrl('https://capgo.affonso.io'), redirect: true }]),
    ...(main.isAdmin
      ? [{ label: 'admin-dashboard', icon: IconShield, key: '#admin-dashboard', href: ADMIN_DASHBOARD_URL, group: 'admin', onClick: () => openExternalUrl(ADMIN_DASHBOARD_URL), redirect: true }]
      : []),
    ...(main.isAdmin && !spoofed.value
      ? [{ label: 'log-as', icon: IconVenetianMask, key: '#log-as', group: 'admin', onClick: () => void openLogAsDialog() }]
      : []),
  ])

  function tabLabel(tab: Tab) {
    return t(tab.label)
  }

  return {
    tabs,
    menuTabs,
    openTab,
    cancelPendingNavigation,
    isTabActive,
    tabLabel,
    spoofLoading,
    logAsInput,
    submitLogAsDialog,
  }
}
