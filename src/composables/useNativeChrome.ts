import type { PluginListenerHandle } from '@capacitor/core'
import type { NativeNavigationNavbarSegmentGroup, NativeNavigationTab } from '@capgo/capacitor-native-navigation'
import type { Ref } from 'vue'
import type { Tab } from '~/components/comp_def'
import { ActionSheet, ActionSheetButtonStyle } from '@capacitor/action-sheet'
import { App } from '@capacitor/app'
import { Capacitor } from '@capacitor/core'
import { StatusBar, Style } from '@capacitor/status-bar'
import { NativeNavigation } from '@capgo/capacitor-native-navigation'
import { NavigationBar } from '@capgo/capacitor-navigation-bar'
import { useMediaQuery } from '@vueuse/core'
import { computed, onBeforeUnmount, onMounted, shallowRef, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { useRoute, useRouter } from 'vue-router'
import { useAppNavigation } from '~/composables/useAppNavigation'
import { useDialogV2Store } from '~/stores/dialogv2'
import { useDisplayStore } from '~/stores/display'
import { isPendingOrganizationInvite, useOrganizationStore } from '~/stores/organization'
import { isNavigationPathActive } from '~/utils/navigationPath'

// Tabbar destinations, picked from the shared navigation model by PostHog usage
// in the native app: Preview is its most used screen. Everything else opens
// from the "More" tab (src/pages/more.vue).
export const TABBAR_KEYS = ['/apps', '/dashboard', '/scan'] as const
type TabbarKey = typeof TABBAR_KEYS[number]
const MORE_ID = 'more'
const MORE_PATH = '/more'

// iOS uses SF Symbols. The plugin prefers any SVG over the SF Symbol, so the
// Lucide SVGs live under android only.
const TAB_ICONS: Record<TabbarKey | typeof MORE_ID, NativeNavigationTab['icon']> = {
  '/dashboard': {
    android: { svg: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 3v18h18"/><path d="M18 17V9"/><path d="M13 17V5"/><path d="M8 17v-3"/></svg>' },
    ios: { sfSymbol: 'chart.bar' },
  },
  '/apps': {
    android: { svg: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="3" width="7" height="7" rx="1"/><rect x="14" y="3" width="7" height="7" rx="1"/><rect x="14" y="14" width="7" height="7" rx="1"/><rect x="3" y="14" width="7" height="7" rx="1"/></svg>' },
    ios: { sfSymbol: 'square.grid.2x2' },
  },
  '/scan': {
    android: { svg: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 7V5a2 2 0 0 1 2-2h2"/><path d="M17 3h2a2 2 0 0 1 2 2v2"/><path d="M21 17v2a2 2 0 0 1-2 2h-2"/><path d="M7 21H5a2 2 0 0 1-2-2v-2"/><rect x="7" y="7" width="10" height="10" rx="1"/></svg>' },
    ios: { sfSymbol: 'qrcode.viewfinder' },
  },
  [MORE_ID]: {
    android: { svg: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="1"/><circle cx="19" cy="12" r="1"/><circle cx="5" cy="12" r="1"/></svg>' },
    ios: { sfSymbol: 'ellipsis.circle' },
  },
}

// Tab roots: no back button, and Android back leaves them for Apps, then the app.
const ROOT_PATHS: readonly string[] = [...TABBAR_KEYS, MORE_PATH]

// Where back goes when a screen was opened without history (deep link, cold start).
function fallbackParent(path: string) {
  if (path.startsWith('/app/'))
    return '/apps'
  return MORE_PATH
}

const BRAND_TINT = '#119EFF'
const DARK_COLORS = { background: '#0F172A', foreground: '#F8FAFC', inactiveTint: '#94A3B8' }
const LIGHT_COLORS = { background: '#F1F5F9', foreground: '#0F172A', inactiveTint: '#64748B' }

export const isNativeChromeEnabled = Capacitor.isNativePlatform()
// The floating tabbar replaces the Android system navigation bar while the dashboard shell is shown.
const hideSystemNavigationBar = Capacitor.getPlatform() === 'android'

interface NavbarSegmentSource {
  groups: () => NativeNavigationNavbarSegmentGroup[]
  select: (groupId: string, id: string) => void
}

// Tab rows registered by mounted pages, drawn as native segment rows under the navbar.
// Setup order keeps outer layouts above nested pages.
const segmentSources = shallowRef<{ prefix: string, source: NavbarSegmentSource }[]>([])
let segmentSourceCount = 0

/**
 * Whether the installed native binary draws navbar segments (plugin 8.13.0+).
 * Live updates can ship this web code to binaries built with an older plugin that
 * ignores `segments`; tab rows stay in the web page until a probe confirms support.
 */
export const nativeNavbarSegmentsSupported = shallowRef(false)
let segmentsProbed = false

// An older plugin ignores `segments`, so the navbar keeps the same height with a row.
async function probeNavbarSegments() {
  if (segmentsProbed)
    return
  segmentsProbed = true
  try {
    const probe = [{ id: 'probe', items: [{ id: 'probe', title: ' ' }] }]
    const withRow = await NativeNavigation.setNavbar({ hidden: false, segments: probe })
    const withoutRow = await NativeNavigation.setNavbar({ hidden: false, segments: [] })
    nativeNavbarSegmentsSupported.value = withRow.insets.navbarHeight > withoutRow.insets.navbarHeight
  }
  catch {
    nativeNavbarSegmentsSupported.value = false
  }
}

/**
 * Moves a web tab row into the native navbar while the component is mounted.
 * Group ids only need to be unique within one source.
 */
export function useNativeNavbarSegments(source: NavbarSegmentSource) {
  if (!isNativeChromeEnabled)
    return
  const entry = { prefix: `s${segmentSourceCount++}:`, source }
  segmentSources.value = [...segmentSources.value, entry]
  onBeforeUnmount(() => {
    segmentSources.value = segmentSources.value.filter(item => item !== entry)
  })
}

// Resolves once the router finishes the next navigation, or after a short delay when none starts.
function nextNavigation(router: ReturnType<typeof useRouter>) {
  return new Promise<void>((resolve) => {
    const stop = router.afterEach(() => {
      stop()
      resolve()
    })
    window.setTimeout(() => {
      stop()
      resolve()
    }, 600)
  })
}

/**
 * Drives the Capacitor navbar and tabbar from the router:
 * - On native iOS/Android, drives both native navbar and native tabbar.
 * - On mobile web (< 1024px) when `webTabbar` is opted in, renders the plugin's
 *   floating web tabbar (`webChrome: { navbar: false, tabbar: true }`) while
 *   keeping the web header and desktop sidebar intact.
 */
export function useNativeChrome(options: { navbar?: boolean, enabled?: Readonly<Ref<boolean>>, darkSurface?: boolean, webTabbar?: boolean } = {}) {
  // A full-screen page (the Preview scanner) keeps the tabbar but draws its own header.
  const showNavbar = isNativeChromeEnabled && (options.navbar ?? true)
  // The Preview scanner is also a guest page: it shows the chrome only once a session is known.
  const enabled = () => options.enabled?.value ?? true
  const router = useRouter()
  const route = useRoute()
  const { t } = useI18n()
  const displayStore = useDisplayStore()
  const organizationStore = useOrganizationStore()
  const dialogStore = useDialogV2Store()
  const isDark = useMediaQuery('(prefers-color-scheme: dark)')
  const isWebTabbarViewport = useMediaQuery('(max-width: 1023px)')
  const isWebTabbarActive = computed(() => !isNativeChromeEnabled && Boolean(options.webTabbar) && isWebTabbarViewport.value && enabled())
  const isChromeActive = computed(() => (isNativeChromeEnabled ? enabled() : isWebTabbarActive.value))
  const { tabs, openTab, cancelPendingNavigation, tabLabel } = useAppNavigation()
  const listeners: PluginListenerHandle[] = []
  let active = false
  let mounted = false
  let lifecycleRun = 0

  const title = computed(() => {
    if (displayStore.NavTitle)
      return displayStore.NavTitle
    // Index access instead of .at(): older native WebViews lack Array.prototype.at.
    const last = displayStore.pathTitle[displayStore.pathTitle.length - 1]
    if (!last)
      return ''
    const name = last.translate === false ? last.name : t(last.name)
    return name.charAt(0).toUpperCase() + name.slice(1)
  })

  const tabbarTabs = computed(() => TABBAR_KEYS
    .map(key => tabs.value.find(tab => tab.key === key))
    .filter((tab): tab is Tab => !!tab))

  const selectedTabId = computed(() => tabbarTabs.value.find(tab => isNavigationPathActive(tab.key, route.path))?.key ?? MORE_ID)

  // Every screen below a tab root gets a back button, even when opened from a deep link
  // without history: back then goes to its parent (see fallbackParent).
  const showBack = computed(() => !ROOT_PATHS.includes(route.path.replace(/\/+$/, '') || '/'))

  // The navbar's trailing button shows the current organization and opens the switcher.
  const organizationLabel = computed(() => {
    const name = organizationStore.currentOrganization?.name ?? ''
    return name.length > 18 ? `${name.slice(0, 17)}…` : name
  })

  const segments = computed(() => segmentSources.value.flatMap(({ prefix, source }) =>
    source.groups().map(group => ({ ...group, id: `${prefix}${group.id}` })),
  ))

  async function selectSegment(groupId: string, id: string) {
    const entry = segmentSources.value.find(item => groupId.startsWith(item.prefix))
    if (!entry)
      return
    cancelPendingNavigation()
    const navigated = nextNavigation(router)
    entry.source.select(groupId.slice(entry.prefix.length), id)
    await navigated
    // A tap that does not navigate (e.g. a permission modal) keeps the real selection.
    await renderNavbar()
  }

  const selectableOrganizations = computed(() => organizationStore.organizations.filter(org => !isPendingOrganizationInvite(org)))

  function palette() {
    return isDark.value ? DARK_COLORS : LIGHT_COLORS
  }

  async function renderNavbar() {
    if (!active || !isNativeChromeEnabled)
      return
    if (!showNavbar) {
      await NativeNavigation.setNavbar({ hidden: true })
      return
    }
    const colors = palette()
    await NativeNavigation.setNavbar({
      title: title.value,
      backButton: { visible: showBack.value },
      rightItems: organizationLabel.value ? [{ id: 'organization', title: organizationLabel.value }] : [],
      segments: nativeNavbarSegmentsSupported.value ? segments.value : [],
      colors: { ...colors, tint: BRAND_TINT },
      animated: true,
    })
  }

  async function renderTabbar() {
    if (!active)
      return
    const colors = palette()
    await NativeNavigation.setTabbar({
      selectedId: selectedTabId.value,
      labelVisibilityMode: 'labeled',
      colors: { ...colors, tint: BRAND_TINT },
      ...(!isNativeChromeEnabled
        ? {
            style: { shape: 'floating', height: 60, bottomGap: 16 },
            minimizeBehavior: 'onScrollDown' as const,
          }
        : {}),
      tabs: [
        ...tabbarTabs.value.map(tab => ({ id: tab.key, title: tabLabel(tab), icon: TAB_ICONS[tab.key as TabbarKey] })),
        { id: MORE_ID, title: t('more-menu'), icon: TAB_ICONS[MORE_ID] },
      ],
    })
  }

  async function hideNavigationBar() {
    if (!active || !hideSystemNavigationBar)
      return
    await NavigationBar.hide().catch(() => {})
  }

  async function renderStatusBar() {
    if (!active || !isNativeChromeEnabled)
      return
    // A dark page (the Preview scanner) needs light status bar text in light mode too.
    await StatusBar.setStyle({ style: options.darkSurface || isDark.value ? Style.Dark : Style.Light }).catch(() => {})
  }

  async function chooseOrganization() {
    const orgs = selectableOrganizations.value
    let index: number
    try {
      ({ index } = await ActionSheet.showActions({
        title: t('switch-organization'),
        // Android otherwise ignores the back button and taps outside the sheet.
        cancelable: true,
        options: [
          ...orgs.map(org => ({ title: org.gid === organizationStore.currentOrganization?.gid ? `✓ ${org.name}` : org.name })),
          { title: t('organization') },
          { title: t('button-cancel'), style: ActionSheetButtonStyle.Cancel },
        ],
      }))
    }
    catch {
      return
    }
    if (index === orgs.length) {
      cancelPendingNavigation()
      await router.push('/settings/organization')
      return
    }
    const org = orgs[index]
    if (!org || org.gid === organizationStore.currentOrganization?.gid)
      return
    cancelPendingNavigation()
    organizationStore.setCurrentOrganization(org.gid)
    // Tab roots reload for the new organization; deeper pages belong to the old one.
    if (!ROOT_PATHS.includes(route.path))
      await router.replace('/apps')
  }

  // Native tabs switch roots in place so hardware back never walks through sibling tabs;
  // web tabs push history entries so browser back works as expected.
  async function openRoot(path: string, tab?: Tab) {
    try {
      if (route.path === path) {
        cancelPendingNavigation()
        return
      }
      if (tab) {
        await openTab(tab, { replace: isNativeChromeEnabled })
      }
      else {
        cancelPendingNavigation()
        await (isNativeChromeEnabled ? router.replace(path) : router.push(path))
      }
    }
    finally {
      // Tapping a tab selects it natively; restore the tab for the real route.
      await renderTabbar()
    }
  }

  async function goBack() {
    if (!showBack.value)
      return
    cancelPendingNavigation()
    if (!router.options.history.state.back) {
      await router.replace(fallbackParent(route.path))
      return
    }
    const navigated = nextNavigation(router)
    router.back()
    await navigated
  }

  // Closes the topmost open modal or navigation menu the way a user would: its
  // backdrop, or Escape (DialogV2, dropdown menus, and AlertsMenu all listen
  // for Escape on window while preserving dialogs that must not close lightly).
  function dismissOpenModal() {
    if (dialogStore.showDialog) {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
      return true
    }
    const modals = Array.from(document.querySelectorAll<HTMLElement>('[role="dialog"][aria-modal="true"], dialog[open]'))
      .filter(modal => modal.getClientRects().length > 0)
    // Index access instead of .at(): older native WebViews lack Array.prototype.at.
    const top = modals[modals.length - 1]
    if (top) {
      const backdrop = top.querySelector<HTMLElement>('.d-modal-backdrop')
      if (backdrop) {
        // Some backdrops are a <form> wrapping the button that owns the close handler.
        const action = backdrop.matches('button, a') ? backdrop : backdrop.querySelector<HTMLElement>('button, a') ?? backdrop
        action.click()
        return true
      }
      // Send Escape from inside the modal so handlers bound on the dialog
      // element (webhook form, delivery log) see it; it still bubbles to window.
      const focused = document.activeElement
      const target = focused instanceof HTMLElement && top.contains(focused) ? focused : top
      const escape = new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })
      target.dispatchEvent(escape)
      // A synthetic Escape does not trigger native <dialog> cancellation, so
      // mirror it: fire `cancel` (dialogs guard it with @cancel.prevent) and close
      // only when nothing handled either event.
      if (!escape.defaultPrevented && top instanceof HTMLDialogElement && top.open) {
        const cancel = new Event('cancel', { cancelable: true })
        if (top.dispatchEvent(cancel))
          top.close()
      }
      return true
    }
    const menus = Array.from(document.querySelectorAll<HTMLElement>('[role="menu"], [data-testid="alerts-menu-panel"]'))
      .filter(menu => menu.getClientRects().length > 0)
    const topMenu = menus[menus.length - 1]
    if (!topMenu)
      return false
    topMenu.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
    return true
  }

  // Android system back: close a modal, then go up, then return to Apps, then leave the app.
  function onHardwareBack() {
    if (dismissOpenModal())
      return
    cancelPendingNavigation()
    if (showBack.value) {
      void goBack()
      return
    }
    if (route.path !== '/apps') {
      void router.replace('/apps')
      return
    }
    void App.minimizeApp()
  }

  async function start() {
    if (active || !mounted || !isChromeActive.value)
      return
    active = true
    const run = ++lifecycleRun
    const isCurrent = () => active && run === lifecycleRun
    // The layout can unmount or resize to desktop while these awaits are pending: drop late handles.
    const register = async (pending: Promise<PluginListenerHandle>) => {
      const handle = await pending
      if (isCurrent())
        listeners.push(handle)
      else
        void handle.remove()
    }
    await NativeNavigation.configure(
      isNativeChromeEnabled
        ? { enabled: true, contentInsetMode: 'css' }
        : { enabled: true, contentInsetMode: 'css', webChrome: { navbar: false, tabbar: true } },
    )
    if (!isCurrent())
      return
    if (showNavbar)
      await probeNavbarSegments()
    if (!isCurrent())
      return
    await Promise.all([
      register(NativeNavigation.addListener('tabSelect', ({ id }) => {
        if (id === MORE_ID) {
          void openRoot(MORE_PATH)
          return
        }
        const tab = tabbarTabs.value.find(item => item.key === id)
        if (tab)
          void openRoot(tab.key, tab)
      })),
      ...(showNavbar
        ? [
            register(NativeNavigation.addListener('navbarBack', () => {
              void goBack()
            })),
            register(NativeNavigation.addListener('navbarSegmentSelect', ({ groupId, id }) => {
              void selectSegment(groupId, id)
            })),
            register(NativeNavigation.addListener('navbarItemTap', ({ id }) => {
              if (id === 'organization')
                void chooseOrganization()
            })),
          ]
        : []),
      // Android shows the system bars again when the app comes back to the foreground.
      ...(hideSystemNavigationBar ? [register(App.addListener('resume', () => void hideNavigationBar()))] : []),
      // A backButton listener replaces Capacitor's default history.back() on Android.
      ...(Capacitor.getPlatform() === 'android' ? [register(App.addListener('backButton', onHardwareBack))] : []),
    ])
    if (!isCurrent())
      return
    await Promise.all([renderNavbar(), renderTabbar(), renderStatusBar(), hideNavigationBar()])
  }

  async function stop() {
    if (!active)
      return
    active = false
    const run = ++lifecycleRun
    listeners.splice(0).forEach(listener => void listener.remove())
    if (isNativeChromeEnabled) {
      void NativeNavigation.setNavbar({ hidden: true })
      void NativeNavigation.setTabbar({ hidden: true })
      if (hideSystemNavigationBar)
        void NavigationBar.show().catch(() => {})
      return
    }
    await NativeNavigation.setTabbar({ hidden: true })
    if (run !== lifecycleRun)
      return
    await NativeNavigation.configure({ enabled: false, webChrome: false })
  }

  onMounted(() => {
    mounted = true
    void start()
  })
  watch(isChromeActive, (next) => {
    if (next)
      void start()
    else
      void stop()
  })

  if (showNavbar) {
    watch([title, showBack, organizationLabel, isDark, segments, nativeNavbarSegmentsSupported], () => {
      void renderNavbar()
    })
  }
  watch([selectedTabId, tabbarTabs, isDark, () => t('more-menu')], () => {
    void renderTabbar()
  })
  watch(isDark, () => {
    void renderStatusBar()
  })

  if (options.webTabbar && typeof document !== 'undefined') {
    watch(isWebTabbarActive, (webActive) => {
      document.documentElement.classList.toggle('cap-web-tabbar', webActive)
    }, { immediate: true })
  }

  onBeforeUnmount(() => {
    mounted = false
    if (options.webTabbar && typeof document !== 'undefined')
      document.documentElement.classList.remove('cap-web-tabbar')
    void stop()
  })

  return { goBack, canGoBack: () => showBack.value, showBack, isWebTabbarActive }
}
