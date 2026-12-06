import type { Tab } from '~/components/comp_def'
import { Browser } from '@capacitor/browser'
import { Capacitor } from '@capacitor/core'
import { computed, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { useRoute, useRouter } from 'vue-router'
import { toast } from 'vue-sonner'
import IconDoc from '~icons/gg/loadbar-doc'
import IconChart from '~icons/heroicons/chart-bar'
import IconShield from '~icons/heroicons/shield-check'
import IconDiscord from '~icons/ic/round-discord'
import IconBot from '~icons/lucide/bot'
import IconGift from '~icons/lucide/gift'
import IconHeadset from '~icons/lucide/headset'
import IconScanQrCode from '~icons/lucide/scan-qr-code'
import IconSettings from '~icons/lucide/settings'
import IconSparkles from '~icons/lucide/sparkles'
import IconVenetianMask from '~icons/lucide/venetian-mask'
import IconApiKey from '~icons/mdi/shield-key'
import IconAppStore from '~icons/simple-icons/appstore'
import { ADMIN_DASHBOARD_URL } from '~/constants/adminDashboard'
import { isSpoofed, unspoofUser } from '~/services/console'
import { logAsUser } from '~/services/logAs'
import { useDialogV2Store } from '~/stores/dialogv2'
import { useMainStore } from '~/stores/main'
import { useOrganizationStore } from '~/stores/organization'
import {
  allowOnboardingDashboardExploration,
  getAppGettingStartedPath,
  getOnboardingResumeAppId,
  ONBOARDING_DASHBOARD_EXPLORED_EVENT,
  shouldConfirmOnboardingDashboardExploration,
} from '~/utils/onboardingRedirect'

// Shared across every consumer (web sidebar and native chrome) so the log-as
// dialog input and spoof state stay in sync whichever surface opened them.
const spoofed = ref(isSpoofed())
const spoofLoading = ref(false)
const logAsInput = ref('')

export function normalizeNavigationPath(path: string) {
  let normalizedPath = path

  while (normalizedPath.length > 1 && normalizedPath.endsWith('/'))
    normalizedPath = normalizedPath.slice(0, -1)

  return normalizedPath || '/'
}

const SETTINGS_KEYS = new Set(['/settings/organization', '/settings/account'])

export function isNavigationPathActive(tabKey: string, path: string) {
  if (tabKey === '#' || tabKey.startsWith('#'))
    return false

  const currentPath = normalizeNavigationPath(path)
  const activePaths = tabKey === '/apps'
    ? ['/apps', '/app']
    // The single Settings entry covers organization, account and billing pages.
    : SETTINGS_KEYS.has(tabKey) ? ['/settings', '/billing'] : [tabKey]

  return activePaths.some((activePath) => {
    const tabPath = normalizeNavigationPath(activePath)

    return currentPath === tabPath || currentPath.startsWith(`${tabPath}/`)
  })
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

  async function openTab(tab: Tab) {
    if (isSpoofTab(tab) && spoofLoading.value)
      return

    const onboardingUserId = main.user?.id ?? main.auth?.id
    const gettingStartedAppId = route.name === '/app/[app].getting-started' && typeof route.params.app === 'string'
      ? route.params.app
      : null
    const isPendingOnboardingResume = !!gettingStartedAppId
      && organizationStore.getAppByAppId(gettingStartedAppId)?.need_onboarding === true
    const onboardingResumeAppId = isPendingOnboardingResume
      ? gettingStartedAppId
      : getOnboardingResumeAppId(onboardingUserId)
    const requiresOnboardingExplorationConfirmation = shouldConfirmOnboardingDashboardExploration({
      destination: tab.key,
      resumeAppId: onboardingResumeAppId,
      userId: onboardingUserId,
    })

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

    if (tab.onClick)
      tab.onClick(tab.key)
    else
      await router.push(tab.key)
    options.onNavigate?.()
  }

  // One navigation model for every surface: the web sidebar and the native
  // tabbar show `tabs`, the account menu and the native "More" sheet show
  // `menuTabs`. Order follows PostHog usage (console, Dec 2026): Apps is the
  // most clicked destination, then Dashboard, API keys, Settings and the AI
  // assistant. Help, community and staff links are rare, so they share one menu.
  const tabs = computed<Tab[]>(() => [
    { label: 'apps', icon: IconAppStore, key: '/apps' },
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
    { label: 'documentation', icon: IconDoc, key: '#documentation', group: 'help', onClick: () => openExternalUrl('https://capgo.app/docs'), redirect: true },
    { label: 'discord', icon: IconDiscord, key: '#discord', group: 'help', onClick: () => openExternalUrl('https://discord.capgo.app'), redirect: true },
    { label: 'support', icon: IconHeadset, key: '#support', group: 'help', onClick: () => openExternalUrl('https://support.capgo.app'), redirect: true },
    // Referral program is web only: no affiliate links in the store app.
    ...(isNativePlatform
      ? []
      : [{ label: 'refer-and-earn', icon: IconGift, key: '#refer-and-earn', group: 'help', onClick: () => openExternalUrl('https://capgo.affonso.io'), redirect: true }]),
    ...(main.isAdmin
      ? [{ label: 'admin-dashboard', icon: IconShield, key: '#admin-dashboard', group: 'admin', onClick: () => openExternalUrl(ADMIN_DASHBOARD_URL), redirect: true }]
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
    isTabActive,
    tabLabel,
    spoofLoading,
    logAsInput,
    submitLogAsDialog,
  }
}
