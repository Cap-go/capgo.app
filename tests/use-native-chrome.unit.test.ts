// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { computed, createApp, defineComponent, nextTick, reactive, ref } from 'vue'

const mocks = vi.hoisted(() => ({
  android: false,
  isMobileViewport: false,
  isDark: false,
  route: { path: '/apps' },
  routerPush: vi.fn(async (path: string) => {
    mocks.route.path = path
  }),
  routerReplace: vi.fn(async (path: string) => {
    mocks.route.path = path
  }),
  openTab: vi.fn(async (tab: { key: string }) => {
    mocks.route.path = tab.key
  }),
  cancelPendingNavigation: vi.fn(),
  configure: vi.fn(async () => ({ insets: { top: 0, bottom: 72, left: 0, right: 0, navbarHeight: 0, tabbarHeight: 72 } })),
  setNavbar: vi.fn(async () => ({ insets: { top: 0, bottom: 0, left: 0, right: 0, navbarHeight: 0, tabbarHeight: 0 } })),
  setTabbar: vi.fn(async () => ({ insets: { top: 0, bottom: 72, left: 0, right: 0, navbarHeight: 0, tabbarHeight: 72 } })),
  listeners: new Map<string, (event: any) => void>(),
  removeListener: vi.fn(async (_eventName: string) => {}),
  statusBarSetStyle: vi.fn(async () => {}),
  navigationBarHide: vi.fn(async () => {}),
  navigationBarShow: vi.fn(async () => {}),
}))

const mobileRef = ref(false)
const darkRef = ref(false)

vi.mock('@capacitor/core', () => ({
  Capacitor: {
    isNativePlatform: () => mocks.android,
    getPlatform: () => mocks.android ? 'android' : 'web',
  },
}))

vi.mock('@capgo/capacitor-native-navigation', () => ({
  NativeNavigation: {
    configure: mocks.configure,
    setNavbar: mocks.setNavbar,
    setTabbar: mocks.setTabbar,
    addListener: vi.fn(async (eventName: string, handler: (event: any) => void) => {
      mocks.listeners.set(eventName, handler)
      return {
        remove: async () => {
          mocks.listeners.delete(eventName)
          await mocks.removeListener(eventName)
        },
      }
    }),
  },
}))

vi.mock('@capacitor/status-bar', () => ({
  StatusBar: { setStyle: mocks.statusBarSetStyle },
  Style: { Dark: 'DARK', Light: 'LIGHT' },
}))

vi.mock('@capgo/capacitor-navigation-bar', () => ({
  NavigationBar: {
    hide: mocks.navigationBarHide,
    show: mocks.navigationBarShow,
  },
}))

vi.mock('@capacitor/app', () => ({
  App: {
    addListener: vi.fn(async (name: string, handler: () => void) => {
      mocks.listeners.set(name, handler)
      return { remove: vi.fn() }
    }),
    minimizeApp: vi.fn(),
  },
}))

vi.mock('@capacitor/action-sheet', () => ({
  ActionSheet: { showActions: vi.fn() },
  ActionSheetButtonStyle: { Cancel: 'CANCEL' },
}))

vi.mock('@vueuse/core', () => ({
  useMediaQuery: (query: string) => (query.includes('prefers-color-scheme') ? darkRef : mobileRef),
}))

vi.mock('vue-i18n', () => ({
  useI18n: () => ({ t: (key: string) => key }),
}))

const reactiveRoute = reactive(mocks.route)

vi.mock('vue-router', () => ({
  useRoute: () => reactiveRoute,
  useRouter: () => ({
    push: mocks.routerPush,
    replace: mocks.routerReplace,
    back: vi.fn(),
    afterEach: () => () => {},
    options: { history: { state: {} } },
  }),
}))

vi.mock('~/composables/useAppNavigation', () => ({
  useAppNavigation: () => ({
    tabs: computed(() => [
      { key: '/apps', label: 'apps' },
      { key: '/dashboard', label: 'dashboard' },
      { key: '/apikeys', label: 'api-keys' },
    ]),
    openTab: mocks.openTab,
    cancelPendingNavigation: mocks.cancelPendingNavigation,
    tabLabel: (tab: { label: string }) => tab.label,
  }),
}))

vi.mock('~/stores/display', () => ({
  useDisplayStore: () => ({ NavTitle: '', pathTitle: [] }),
}))

vi.mock('~/stores/organization', () => ({
  isPendingOrganizationInvite: () => false,
  useOrganizationStore: () => ({ organizations: [], currentOrganization: null, setCurrentOrganization: vi.fn() }),
}))

vi.mock('~/stores/dialogv2', () => ({
  useDialogV2Store: () => ({ showDialog: false }),
}))

async function flushPromises() {
  await nextTick()
  await Promise.resolve()
  await Promise.resolve()
  await nextTick()
}

// `useNativeChrome` imports `useAppNavigation` (which imports SVG components), so load dynamically for backend typecheck.
const nativeChromeModule = '../src/composables/useNativeChrome.ts'
interface NativeChromeApi {
  useNativeChrome: (options?: { navbar?: boolean, enabled?: { value: boolean }, darkSurface?: boolean, webTabbar?: boolean }) => {
    goBack: () => Promise<void>
    canGoBack: () => boolean
    showBack: { value: boolean }
    isWebTabbarActive: { value: boolean }
  }
}

describe('useNativeChrome web tabbar integration', () => {
  let mountedApp: ReturnType<typeof createApp> | undefined

  beforeEach(() => {
    mobileRef.value = false
    darkRef.value = false
    reactiveRoute.path = '/apps'
    mocks.listeners.clear()
    vi.clearAllMocks()
  })

  afterEach(() => {
    mountedApp?.unmount()
    mountedApp = undefined
    document.body.innerHTML = ''
  })

  it('enables webChrome tabbar only on mobile viewports (< 1024px) and cleans up on desktop resize', async () => {
    const { useNativeChrome } = await import(/* @vite-ignore */ nativeChromeModule) as NativeChromeApi
    let activeRef: { value: boolean } | undefined

    const Host = defineComponent({
      setup() {
        const chrome = useNativeChrome({ webTabbar: true })
        activeRef = chrome.isWebTabbarActive
        return () => null
      },
    })

    const container = document.createElement('div')
    document.body.appendChild(container)

    // Starts on desktop: web tabbar must remain inactive
    mountedApp = createApp(Host)
    mountedApp.mount(container)
    await flushPromises()

    expect(activeRef?.value).toBe(false)
    expect(document.documentElement.classList.contains('cap-web-tabbar')).toBe(false)
    expect(mocks.configure).not.toHaveBeenCalled()
    expect(mocks.setTabbar).not.toHaveBeenCalled()

    // Resize to mobile viewport (< 1024px)
    mobileRef.value = true
    await flushPromises()

    expect(activeRef?.value).toBe(true)
    expect(document.documentElement.classList.contains('cap-web-tabbar')).toBe(true)
    expect(mocks.configure).toHaveBeenCalledWith({
      enabled: true,
      contentInsetMode: 'css',
      webChrome: { navbar: false, tabbar: true },
    })
    expect(mocks.setNavbar).not.toHaveBeenCalled()
    expect(mocks.statusBarSetStyle).not.toHaveBeenCalled()
    expect(mocks.navigationBarHide).not.toHaveBeenCalled()
    expect(mocks.setTabbar).toHaveBeenCalledWith(expect.objectContaining({
      selectedId: '/apps',
      labelVisibilityMode: 'labeled',
      style: { shape: 'floating', height: 60, bottomGap: 16 },
      minimizeBehavior: 'onScrollDown',
      tabs: expect.arrayContaining([
        expect.objectContaining({ id: '/apps', title: 'apps', icon: { svg: expect.stringMatching(/^<svg(?![\s\S]*var\()/) } }),
        expect.objectContaining({ id: '/dashboard', title: 'dashboard' }),
        expect.objectContaining({ id: 'more', title: 'more-menu' }),
      ]),
    }))

    // Tapping Dashboard navigates with replace: false on web (preserving browser back history)
    const tabSelect = mocks.listeners.get('tabSelect')
    expect(tabSelect).toBeTypeOf('function')
    tabSelect?.({ id: '/dashboard' })
    await flushPromises()
    expect(mocks.openTab).toHaveBeenCalledWith(
      expect.objectContaining({ key: '/dashboard' }),
      { replace: false },
    )

    // Tapping More pushes /more on web
    tabSelect?.({ id: 'more' })
    await flushPromises()
    expect(mocks.routerPush).toHaveBeenCalledWith('/more')

    // Resize back to desktop (>= 1024px): tabbar hides and webChrome disables
    mobileRef.value = false
    await flushPromises()

    expect(activeRef?.value).toBe(false)
    expect(document.documentElement.classList.contains('cap-web-tabbar')).toBe(false)
    expect(mocks.setTabbar).toHaveBeenLastCalledWith({ hidden: true })
    expect(mocks.configure).toHaveBeenLastCalledWith({ enabled: false, webChrome: false })
    expect(mocks.removeListener).toHaveBeenCalledWith('tabSelect')
  })

  it('removes the cap-web-tabbar root class on unmount', async () => {
    const { useNativeChrome } = await import(/* @vite-ignore */ nativeChromeModule) as NativeChromeApi
    mobileRef.value = true

    const Host = defineComponent({
      setup() {
        useNativeChrome({ webTabbar: true })
        return () => null
      },
    })

    const container = document.createElement('div')
    document.body.appendChild(container)
    mountedApp = createApp(Host)
    mountedApp.mount(container)
    await flushPromises()

    expect(document.documentElement.classList.contains('cap-web-tabbar')).toBe(true)

    mountedApp.unmount()
    mountedApp = undefined
    await flushPromises()

    expect(document.documentElement.classList.contains('cap-web-tabbar')).toBe(false)
  })

  it('tracks reactive showBack below root tabs', async () => {
    const { useNativeChrome } = await import(/* @vite-ignore */ nativeChromeModule) as NativeChromeApi
    let showBackRef: { value: boolean } | undefined

    const Host = defineComponent({
      setup() {
        const chrome = useNativeChrome({ navbar: false, webTabbar: true })
        showBackRef = chrome.showBack
        return () => null
      },
    })

    const container = document.createElement('div')
    document.body.appendChild(container)
    mountedApp = createApp(Host)
    mountedApp.mount(container)
    await flushPromises()

    expect(showBackRef?.value).toBe(false)

    reactiveRoute.path = '/app/com.example.app'
    await flushPromises()
    expect(showBackRef?.value).toBe(true)

    reactiveRoute.path = '/more'
    await flushPromises()
    expect(showBackRef?.value).toBe(false)
  })

  it('stays disabled on web when webTabbar is not opted in', async () => {
    const { useNativeChrome } = await import(/* @vite-ignore */ nativeChromeModule) as NativeChromeApi
    mobileRef.value = true

    const Host = defineComponent({
      setup() {
        useNativeChrome()
        return () => null
      },
    })

    const container = document.createElement('div')
    document.body.appendChild(container)
    mountedApp = createApp(Host)
    mountedApp.mount(container)
    await flushPromises()

    expect(document.documentElement.classList.contains('cap-web-tabbar')).toBe(false)
    expect(mocks.configure).not.toHaveBeenCalled()
    expect(mocks.setTabbar).not.toHaveBeenCalled()
  })
})

it('hides the native tabs while viewing and handles Android back before dashboard navigation', async () => {
  vi.resetModules()
  mocks.android = true
  const { useNativeChrome } = await import(/* @vite-ignore */ nativeChromeModule) as NativeChromeApi
  const { openNativeSimulator, simulatorCompact, simulatorVisible, dismissSimulatorViewer } = await import('../src/services/simulatorViewer')
  const app = createApp(defineComponent({
    setup() {
      useNativeChrome({ navbar: false })
      return () => null
    },
  }))
  try {
    app.mount(document.createElement('div'))
    await vi.waitFor(() => expect(mocks.listeners.has('backButton')).toBe(true))
    await flushPromises()
    openNativeSimulator('app', 'a', 'https://viewer.example.com/s/a/')
    await nextTick()
    expect(mocks.setTabbar).toHaveBeenLastCalledWith({ hidden: true })
    mocks.listeners.get('backButton')?.({})
    expect(simulatorVisible.value).toBe(false)
    openNativeSimulator('app', 'a', 'https://viewer.example.com/s/a/')
    simulatorCompact.value = true
    await nextTick()
    expect(mocks.setTabbar).toHaveBeenLastCalledWith(expect.objectContaining({ tabs: expect.any(Array) }))
    const modal = document.createElement('dialog')
    const panel = document.createElement('dialog')
    panel.setAttribute('aria-modal', 'false')
    for (const element of [modal, panel]) {
      element.open = true
      vi.spyOn(element, 'getClientRects').mockReturnValue([new DOMRect()] as unknown as DOMRectList)
      document.body.appendChild(element)
    }
    const escape = vi.fn()
    modal.addEventListener('keydown', escape)
    try {
      mocks.listeners.get('backButton')?.({})
      expect(escape).toHaveBeenCalledOnce()
      expect(simulatorVisible.value).toBe(true)
      modal.remove()
      mocks.listeners.get('backButton')?.({})
    }
    finally {
      modal.remove()
      panel.remove()
    }
    await nextTick()
    expect(simulatorVisible.value).toBe(false)
    expect(mocks.setTabbar).toHaveBeenLastCalledWith(expect.objectContaining({ tabs: expect.any(Array) }))
  }
  finally {
    dismissSimulatorViewer()
    app.unmount()
    mocks.android = false
    vi.resetModules()
  }
})
