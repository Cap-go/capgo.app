// @vitest-environment happy-dom

import type { App, FunctionalComponent } from 'vue'
import type { Router } from 'vue-router'
import type { Tab, TableColumn } from '../src/components/comp_def'
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { computed, createApp, defineComponent, h, nextTick, ref, shallowRef } from 'vue'
import { createI18n } from 'vue-i18n'
import DropdownProfile from '../src/components/dashboard/DropdownProfile.vue'
import DataTable from '../src/components/DataTable.vue'
import InfoRow from '../src/components/package/InfoRow.vue'
import TableLog from '../src/components/TableLog.vue'
import Tabs from '../src/components/Tabs.vue'
import { useAnchorPopover } from '../src/composables/useAnchorPopover'
import { useDropdownMenu } from '../src/composables/useDropdownMenu'
import {
  handleNavigationAuxClick,
  handleNavigationClick,
  isPlainNavigationClick,
  isRoutePath,
  resolveRouterHref,
} from '../src/utils/navigationLink'

const mocks = vi.hoisted(() => ({
  push: vi.fn(),
  replace: vi.fn(),
  openTab: vi.fn(),
  route: { path: '/apps', fullPath: '/apps', params: {}, query: {} },
}))

const IconStub: FunctionalComponent = () => h('svg', { viewBox: '0 0 16 16' })

vi.mock('vue-router', () => ({
  useRoute: () => mocks.route,
  useRouter: () => ({
    push: mocks.push,
    replace: mocks.replace,
    resolve: (to: unknown) => ({ href: typeof to === 'string' ? to : '/resolved' }),
  }),
}))

vi.mock('~/composables/useAppNavigation', () => ({
  useAppNavigation: () => ({
    menuTabs: computed<Tab[]>(() => [
      { key: '/whats-new', label: 'whats-new', group: 'help', icon: IconStub },
      {
        key: 'documentation',
        label: 'documentation',
        group: 'help',
        href: 'https://capgo.app/docs/',
        redirect: true,
        icon: IconStub,
      },
      { key: '#log-as', label: 'log-as', group: 'admin', icon: IconStub },
    ]),
    openTab: mocks.openTab,
    tabLabel: (tab: Tab) => tab.label,
  }),
}))

vi.mock('~/composables/useNativeChrome', () => ({
  nativeNavbarSegmentsSupported: ref(false),
  useNativeNavbarSegments: vi.fn(),
}))

vi.mock('~/stores/main', () => ({
  useMainStore: () => ({
    auth: {
      email: 'demo@example.com',
      user_metadata: { full_name: 'Demo User' },
    },
    user: { id: 'user-1', name: 'Demo User', email: 'demo@example.com', onboarding: null },
    isAdmin: false,
    logOut: vi.fn(),
  }),
}))

vi.mock('~/utils/onboardingRedirect', () => ({
  allowOnboardingDashboardExploration: vi.fn(),
}))

let mounted: App | undefined
let host: HTMLDivElement | undefined

function createTestI18n() {
  return createI18n({
    legacy: false,
    locale: 'en',
    missingWarn: false,
    fallbackWarn: false,
    messages: {
      en: {
        'whats-new': 'What\'s new',
        'documentation': 'Documentation',
        'log-as': 'Log in as user',
        'sign-out': 'Sign out',
        'account-settings': 'Account settings',
        'add-one': 'Add',
      },
    },
  })
}

function mountComponent(component: any, props: Record<string, unknown>, withRouter = true) {
  host = document.createElement('div')
  document.body.appendChild(host)
  mounted = createApp(component, props)
  mounted.use(createTestI18n())
  mounted.component('Spinner', defineComponent({
    name: 'Spinner',
    setup() {
      return () => h('span')
    },
  }))
  if (withRouter) {
    mounted.config.globalProperties.$router = {
      push: mocks.push,
      replace: mocks.replace,
      resolve: (to: unknown) => {
        if (typeof to === 'string')
          return { href: to }
        if (to && typeof to === 'object' && 'path' in to) {
          const path = (to as { path: string }).path
          const query = (to as { query?: Record<string, string> }).query
          const qs = query ? new URLSearchParams(query).toString() : ''
          return { href: qs ? `${path}?${qs}` : path }
        }
        return { href: '#' }
      },
    } as unknown as Router
  }
  mounted.mount(host)
  return host
}

beforeEach(() => {
  vi.clearAllMocks()
})

afterEach(() => {
  mounted?.unmount()
  mounted = undefined
  host?.remove()
  host = undefined
})

describe('navigationLink utilities', () => {
  it('identifies plain primary clicks versus modified or secondary clicks', () => {
    expect(isPlainNavigationClick(new MouseEvent('click', { button: 0 }))).toBe(true)
    expect(isPlainNavigationClick(new MouseEvent('click', { button: 0, metaKey: true }))).toBe(false)
    expect(isPlainNavigationClick(new MouseEvent('click', { button: 0, ctrlKey: true }))).toBe(false)
    expect(isPlainNavigationClick(new MouseEvent('click', { button: 0, shiftKey: true }))).toBe(false)
    expect(isPlainNavigationClick(new MouseEvent('click', { button: 0, altKey: true }))).toBe(false)
    expect(isPlainNavigationClick(new MouseEvent('click', { button: 1 }))).toBe(false)
    expect(isPlainNavigationClick(new MouseEvent('click', { button: 2 }))).toBe(false)

    const prevented = new MouseEvent('click', { button: 0, cancelable: true })
    prevented.preventDefault()
    expect(isPlainNavigationClick(prevented)).toBe(false)
  })

  it('detects route paths and resolves hrefs with router or fallback serialization', () => {
    expect(isRoutePath('/apps')).toBe(true)
    expect(isRoutePath('#log-as')).toBe(false)
    expect(isRoutePath(null)).toBe(false)

    const router = {
      resolve: vi.fn(() => ({ href: '/resolved/path?x=1' })),
    }
    expect(resolveRouterHref(router, '/any')).toBe('/resolved/path?x=1')

    expect(resolveRouterHref({
      resolve: () => {
        throw new Error('broken')
      },
    }, {
      path: '/app/com.demo.app/observe/logs',
      query: { action: ['get', 'set'], days: '7', empty: undefined },
      hash: 'section',
    })).toBe('/app/com.demo.app/observe/logs?action=get&action=set&days=7#section')

    expect(resolveRouterHref(undefined, '/apps')).toBe('/apps')
  })

  it('intercepts plain clicks and allows modifier/middle clicks to pass through natively', () => {
    const navigate = vi.fn()
    const onIntent = vi.fn()

    const modified = new MouseEvent('click', { button: 0, metaKey: true, cancelable: true })
    handleNavigationClick(modified, navigate, onIntent)
    expect(modified.defaultPrevented).toBe(false)
    expect(navigate).not.toHaveBeenCalled()
    expect(onIntent).toHaveBeenCalledTimes(1)

    onIntent.mockClear()
    const middle = new MouseEvent('click', { button: 1, cancelable: true })
    handleNavigationClick(middle, navigate, onIntent)
    expect(middle.defaultPrevented).toBe(false)
    expect(navigate).not.toHaveBeenCalled()
    expect(onIntent).toHaveBeenCalledTimes(1)

    const plain = new MouseEvent('click', { button: 0, cancelable: true })
    handleNavigationClick(plain, navigate)
    expect(plain.defaultPrevented).toBe(true)
    expect(navigate).toHaveBeenCalledTimes(1)
  })

  it('dedupes navigation intent between auxclick and click for middle-button opens', () => {
    const onIntent = vi.fn()
    const stamp = 4242
    const aux = new MouseEvent('auxclick', { button: 1, cancelable: true })
    Object.defineProperty(aux, 'timeStamp', { value: stamp })
    handleNavigationAuxClick(aux, onIntent)
    const click = new MouseEvent('click', { button: 1, cancelable: true })
    Object.defineProperty(click, 'timeStamp', { value: stamp })
    handleNavigationClick(click, vi.fn(), onIntent)
    expect(onIntent).toHaveBeenCalledTimes(1)
  })
})

describe('router navigation anchor rendering', () => {
  it('renders route and external items as links and actions as buttons in DropdownProfile', async () => {
    const root = mountComponent(DropdownProfile, { collapsed: false })
    root.querySelector<HTMLButtonElement>('[data-test="sidebar-account"]')?.click()
    await nextTick()
    await nextTick()

    const menu = document.body.querySelector<HTMLElement>('[data-test="sidebar-account-menu"]')!
    expect(menu).toBeTruthy()

    const accountSettings = menu.querySelector<HTMLAnchorElement>('[data-test="sidebar-account-settings"]')!
    expect(accountSettings.tagName).toBe('A')
    expect(accountSettings.getAttribute('href')).toBe('/settings/account')

    const whatsNew = menu.querySelector<HTMLAnchorElement>('[data-test="sidebar-menu-whats-new"]')!
    expect(whatsNew.tagName).toBe('A')
    expect(whatsNew.getAttribute('href')).toBe('/whats-new')

    const docs = menu.querySelector<HTMLAnchorElement>('[data-test="sidebar-menu-documentation"]')!
    expect(docs.tagName).toBe('A')
    expect(docs.getAttribute('href')).toBe('https://capgo.app/docs/')
    expect(docs.getAttribute('target')).toBe('_blank')
    expect(docs.getAttribute('rel')).toContain('noopener')

    const logAs = menu.querySelector<HTMLButtonElement>('[data-test="sidebar-menu-log-as"]')!
    expect(logAs.tagName).toBe('BUTTON')

    const cmdClick = new MouseEvent('click', { bubbles: true, cancelable: true, metaKey: true })
    whatsNew.dispatchEvent(cmdClick)
    expect(cmdClick.defaultPrevented).toBe(false)
    expect(mocks.openTab).not.toHaveBeenCalled()
  })

  it('renders Tabs with `to` as links and keeps stateful or disabled tabs as buttons', async () => {
    const onSelect = vi.fn()
    const tabs: Tab[] = [
      { key: 'events', label: 'Events', to: '/app/com.demo.app/observe/compatibility' },
      { key: 'plugins', label: 'Plugins', to: '/app/com.demo.app/observe/compatibility?view=plugins' },
      { key: 'stateful', label: 'Stateful' },
    ]
    const root = mountComponent(Tabs, {
      'tabs': tabs,
      'activeTab': 'events',
      'inline': true,
      'onUpdate:activeTab': onSelect,
    })

    const link = root.querySelector<HTMLAnchorElement>('a[data-tab="events"]')!
    const inactiveLink = root.querySelector<HTMLAnchorElement>('a[data-tab="plugins"]')!
    const button = root.querySelector<HTMLButtonElement>('button[data-tab="stateful"]')!
    expect(link.tagName).toBe('A')
    expect(link.getAttribute('href')).toBe('/app/com.demo.app/observe/compatibility')
    expect(link.getAttribute('aria-current')).toBe('page')
    expect(link.getAttribute('aria-pressed')).toBeNull()
    expect(button.tagName).toBe('BUTTON')
    expect(button.getAttribute('aria-pressed')).toBe('false')

    const middleClick = new MouseEvent('click', { bubbles: true, cancelable: true, button: 1 })
    inactiveLink.dispatchEvent(middleClick)
    expect(middleClick.defaultPrevented).toBe(false)
    expect(onSelect).not.toHaveBeenCalled()

    const plainClick = new MouseEvent('click', { bubbles: true, cancelable: true, button: 0 })
    inactiveLink.dispatchEvent(plainClick)
    expect(plainClick.defaultPrevented).toBe(true)
    expect(onSelect).toHaveBeenCalledWith('plugins')

    mounted?.unmount()
    const disabledRoot = mountComponent(Tabs, { tabs, activeTab: 'events', disabled: true })
    const disabledTab = disabledRoot.querySelector<HTMLButtonElement>('button[aria-label="Events"]')!
    expect(disabledTab.tagName).toBe('BUTTON')
    expect(disabledTab.disabled).toBe(true)

    mounted?.unmount()
    const badgeTabs: Tab[] = [
      { key: 'month', label: 'Monthly' },
      { key: 'year', label: 'Yearly', badge: '2 months free' },
    ]
    const defaultBadgeRoot = mountComponent(Tabs, {
      tabs: badgeTabs,
      activeTab: 'year',
      inline: true,
    })
    expect(defaultBadgeRoot.querySelector('button[data-tab="year"]')?.textContent).toContain('2 months free')
    expect(defaultBadgeRoot.querySelector('button[data-tab="month"]')?.textContent).not.toContain('2 months free')

    mounted?.unmount()
    const CustomBadgeWrapper = defineComponent({
      render() {
        return h(Tabs, {
          tabs: badgeTabs,
          activeTab: 'year',
          inline: true,
        }, {
          'tab-badge': ({ tab }: { tab: Tab }) => tab.badge
            ? h('span', { 'data-test': 'custom-tab-badge' }, `promo:${tab.badge}`)
            : null,
        })
      },
    })
    const customBadgeRoot = mountComponent(CustomBadgeWrapper, {})
    expect(customBadgeRoot.querySelector('[data-test="custom-tab-badge"]')?.textContent).toBe('promo:2 months free')
  })

  it('renders InfoRow with `to` as an anchor preserving row layout', () => {
    const root = mountComponent(InfoRow, {
      label: 'Manifest',
      value: 'Open',
      isLink: true,
      to: '/app/com.demo.app/bundle/1/manifest',
    })

    const link = root.querySelector<HTMLAnchorElement>('a')!
    expect(link).toBeTruthy()
    expect(link.getAttribute('href')).toBe('/app/com.demo.app/bundle/1/manifest')
    expect(link.closest('.w-full')).toBeTruthy()
    expect(root.querySelector('dd > div > div[style*="margin-left: auto"]')).toBeTruthy()

    const cmdClick = new MouseEvent('click', { bubbles: true, cancelable: true, metaKey: true })
    link.dispatchEvent(cmdClick)
    expect(cmdClick.defaultPrevented).toBe(false)
    expect(mocks.push).not.toHaveBeenCalled()

    const plainClick = new MouseEvent('click', { bubbles: true, cancelable: true, button: 0 })
    link.dispatchEvent(plainClick)
    expect(plainClick.defaultPrevented).toBe(true)
    expect(mocks.push).toHaveBeenCalledWith('/app/com.demo.app/bundle/1/manifest')

    const SlotWrapper = defineComponent({
      render() {
        return h(InfoRow, {
          label: 'Version',
          isLink: true,
          to: '/app/com.demo.app/bundle/2',
        }, {
          start: () => h('button', { type: 'button', 'data-test': 'start-btn' }, 'Copy'),
          default: () => '1.2.3',
        })
      },
    })
    mounted?.unmount()
    mounted = undefined
    host?.remove()
    host = undefined
    const slotRoot = mountComponent(SlotWrapper, {})
    const slotLink = slotRoot.querySelector<HTMLAnchorElement>('a')!
    expect(slotLink.getAttribute('href')).toBe('/app/com.demo.app/bundle/2')
    expect(slotLink.parentElement?.getAttribute('style')).toContain('margin-left: auto')
    expect(slotLink.querySelector('[data-test="start-btn"]')).toBeNull()
  })

  it.each([{ name: 'DataTable', component: DataTable }, { name: 'TableLog', component: TableLog }])('keeps search edits independent of cell rendering in $name', async ({ component }) => {
    const originalUrl = window.location.href
    vi.useFakeTimers()
    onTestFinished(() => {
      vi.useRealTimers()
      window.history.replaceState(window.history.state, '', originalUrl)
    })
    const onSearch = vi.fn()
    const displayFunction = vi.fn((row: { value: string }) => row.value)
    const rows = ref([{ value: 'before' }])
    const root = mountComponent(component, {
      appId: 'com.demo.app',
      currentPage: 1,
      total: 1,
      autoReload: false,
      searchPlaceholder: 'Find rows',
      'onUpdate:search': onSearch,
      columns: [{ label: 'Value', key: 'value', mobile: true, displayFunction }],
      elementList: rows.value,
    })
    await nextTick()
    expect(root.querySelector('tbody')?.textContent).toContain('before')
    expect(displayFunction).toHaveBeenCalled()
    displayFunction.mockClear()
    const input = root.querySelector<HTMLInputElement>('input[placeholder="Find rows"]')!
    input.value = 'query'
    input.dispatchEvent(new Event('input', { bubbles: true }))
    await nextTick()
    expect(displayFunction).not.toHaveBeenCalled()

    rows.value[0]!.value = 'after'
    await nextTick()
    expect(root.querySelector('tbody')?.textContent).toContain('after')
    expect(input.value).toBe('query')
    expect(onSearch).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1100)
    expect(onSearch).toHaveBeenCalledExactlyOnceWith('query')
  })

  it('renders DataTable addTo, column.to, and action.to as native links', () => {
    const onCellClick = vi.fn()
    const onActionClick = vi.fn()
    const columns: TableColumn[] = [
      {
        key: 'name',
        label: 'Name',
        head: true,
        mobile: true,
        to: (elem: { id: number }) => `/app/com.demo.app/bundle/${elem.id}`,
        onClick: onCellClick,
      },
      {
        key: 'actions',
        label: 'Actions',
        mobile: true,
        actions: [
          {
            icon: IconStub,
            title: 'Settings',
            testId: 'row-settings',
            to: (elem: { id: number }) => `/app/com.demo.app/bundle/${elem.id}`,
            onClick: onActionClick,
          },
          {
            icon: IconStub,
            title: 'Disabled settings',
            testId: 'row-disabled',
            disabled: () => true,
            to: (elem: { id: number }) => `/app/com.demo.app/bundle/${elem.id}`,
            onClick: onActionClick,
          },
        ],
      },
    ]

    const root = mountComponent(DataTable, {
      columns,
      elementList: [{ id: 42, name: '1.2.3' }],
      total: 1,
      currentPage: 1,
      autoReload: false,
      showAdd: true,
      addTo: '/app/com.demo.app/bundles/new',
      addButtonTestId: 'table-add',
    })

    const addLink = root.querySelector<HTMLAnchorElement>('a[data-test="table-add"]')!
    expect(addLink.getAttribute('href')).toBe('/app/com.demo.app/bundles/new')

    const cellLink = root.querySelector<HTMLAnchorElement>('tbody th a')!
    expect(cellLink.getAttribute('href')).toBe('/app/com.demo.app/bundle/42')

    const actionLink = root.querySelector<HTMLAnchorElement>('a[data-test="row-settings"]')!
    expect(actionLink.getAttribute('href')).toBe('/app/com.demo.app/bundle/42')

    const disabledBtn = root.querySelector<HTMLButtonElement>('button[data-test="row-disabled"]')!
    expect(disabledBtn.disabled).toBe(true)

    const ctrlClick = new MouseEvent('click', { bubbles: true, cancelable: true, ctrlKey: true })
    cellLink.dispatchEvent(ctrlClick)
    actionLink.dispatchEvent(ctrlClick)
    expect(ctrlClick.defaultPrevented).toBe(false)
    expect(onCellClick).not.toHaveBeenCalled()
    expect(onActionClick).not.toHaveBeenCalled()

    const plainClick = new MouseEvent('click', { bubbles: true, cancelable: true, button: 0 })
    cellLink.dispatchEvent(plainClick)
    expect(plainClick.defaultPrevented).toBe(true)
    expect(onCellClick).toHaveBeenCalledTimes(1)
  })

  it('renders TableLog columns with `to` as native links and falls back to onClick when `to` returns null', () => {
    const onVersionClick = vi.fn()
    const onDeviceClick = vi.fn()
    const columns: TableColumn[] = [
      {
        key: 'version_name',
        label: 'Version',
        head: true,
        mobile: true,
        to: (elem: { version?: number | null }) => (elem.version ? `/app/com.demo.app/bundle/${elem.version}` : null),
        onClick: onVersionClick,
      },
      {
        key: 'device_id',
        label: 'Device',
        mobile: true,
        to: (elem: { device_id?: string | null }) => (elem.device_id ? `/app/com.demo.app/device/${elem.device_id}` : null),
        onClick: onDeviceClick,
      },
      {
        key: 'action',
        label: 'Action',
        mobile: true,
      },
    ]

    const root = mountComponent(TableLog, {
      appId: 'com.demo.app',
      currentPage: 1,
      autoReload: false,
      columns,
      elementList: [
        { id: 1, version: 42, version_name: '1.2.3', device_id: 'dev-1', action: 'update' },
        { id: 2, version: null, version_name: '1.2.4', device_id: null, action: 'update' },
      ],
    })

    const rows = Array.from(root.querySelectorAll('tbody tr'))
    const linkedHead = rows[0]?.querySelector<HTMLTableCellElement>('th')
    const versionLink = rows[0]?.querySelector<HTMLAnchorElement>('th a')
    const deviceLink = rows[0]?.querySelector<HTMLAnchorElement>('td a')
    const staticCell = rows[0]?.querySelectorAll<HTMLTableCellElement>('td')[1]
    expect(linkedHead?.getAttribute('tabindex')).toBeNull()
    expect(versionLink?.getAttribute('href')).toBe('/app/com.demo.app/bundle/42')
    expect(deviceLink?.getAttribute('href')).toBe('/app/com.demo.app/device/dev-1')
    expect(staticCell?.querySelector('a')).toBeNull()
    expect(staticCell?.getAttribute('tabindex')).toBeNull()
    expect(staticCell?.className).not.toContain('clickable-cell')

    expect(rows[1]?.querySelector('th a')).toBeNull()
    expect(rows[1]?.querySelector('td a')).toBeNull()

    const ctrlClick = new MouseEvent('click', { bubbles: true, cancelable: true, ctrlKey: true })
    versionLink?.dispatchEvent(ctrlClick)
    expect(ctrlClick.defaultPrevented).toBe(false)
    expect(onVersionClick).not.toHaveBeenCalled()

    const plainClick = new MouseEvent('click', { bubbles: true, cancelable: true, button: 0 })
    versionLink?.dispatchEvent(plainClick)
    expect(plainClick.defaultPrevented).toBe(true)
    expect(onVersionClick).toHaveBeenCalledTimes(1)

    const fallbackHead = rows[1]?.querySelector<HTMLTableCellElement>('th')
    expect(fallbackHead?.getAttribute('tabindex')).toBe('0')
    fallbackHead?.click()
    expect(onVersionClick).toHaveBeenCalledTimes(2)

    const enterOnFallback = new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true })
    fallbackHead?.dispatchEvent(enterOnFallback)
    expect(enterOnFallback.defaultPrevented).toBe(true)
    expect(onVersionClick).toHaveBeenCalledTimes(3)

    const spaceOnFallback = new KeyboardEvent('keydown', { key: ' ', bubbles: true, cancelable: true })
    fallbackHead?.dispatchEvent(spaceOnFallback)
    expect(spaceOnFallback.defaultPrevented).toBe(true)
    expect(onVersionClick).toHaveBeenCalledTimes(4)

    const onWindowKeydown = vi.fn()
    window.addEventListener('keydown', onWindowKeydown)
    try {
      versionLink?.dispatchEvent(new KeyboardEvent('keydown', { key: 'j', metaKey: true, bubbles: true }))
      expect(onWindowKeydown).toHaveBeenCalledTimes(1)
    }
    finally {
      window.removeEventListener('keydown', onWindowKeydown)
    }
  })

  it('activates focused menuitem links on Space in DropdownProfile without double-activating buttons', async () => {
    const root = mountComponent(DropdownProfile, { collapsed: false })
    root.querySelector<HTMLButtonElement>('[data-test="sidebar-account"]')?.click()
    await nextTick()
    await nextTick()

    const menu = document.body.querySelector<HTMLElement>('[data-test="sidebar-account-menu"]')!
    const whatsNew = menu.querySelector<HTMLAnchorElement>('[data-test="sidebar-menu-whats-new"]')!
    const logAs = menu.querySelector<HTMLButtonElement>('[data-test="sidebar-menu-log-as"]')!

    whatsNew.focus()
    expect(document.activeElement).toBe(whatsNew)

    const spaceOnLink = new KeyboardEvent('keydown', { key: ' ', bubbles: true, cancelable: true })
    whatsNew.dispatchEvent(spaceOnLink)
    expect(spaceOnLink.defaultPrevented).toBe(true)
    expect(mocks.openTab).toHaveBeenCalledTimes(1)

    logAs.focus()
    expect(document.activeElement).toBe(logAs)

    const spaceOnButton = new KeyboardEvent('keydown', { key: ' ', bubbles: true, cancelable: true })
    logAs.dispatchEvent(spaceOnButton)
    expect(spaceOnButton.defaultPrevented).toBe(false)
  })

  it('activates focused menuitem links on Space in useDropdownMenu without affecting inputs or buttons', () => {
    const onLinkClick = vi.fn((event: MouseEvent) => event.preventDefault())
    const onBtnClick = vi.fn()

    const MenuHarness = defineComponent({
      setup() {
        const triggerRef = ref<HTMLElement | null>(null)
        const panelRef = ref<HTMLElement | null>(null)
        const { open, onMenuKeydown } = useDropdownMenu({ triggerRef, panelRef })
        return { triggerRef, panelRef, open, onMenuKeydown }
      },
      render() {
        return h('div', [
          h('button', { ref: 'triggerRef', type: 'button', onClick: () => void this.open() }, 'Open'),
          h('div', { ref: 'panelRef', role: 'menu', onKeydown: this.onMenuKeydown }, [
            h('input', { type: 'text', 'data-test': 'menu-search' }),
            h('a', { role: 'menuitem', href: '/organizations', 'data-test': 'menu-link', onClick: onLinkClick }, 'All orgs'),
            h('button', { type: 'button', role: 'menuitem', 'data-test': 'menu-button', onClick: onBtnClick }, 'Org item'),
          ]),
        ])
      },
    })

    const root = mountComponent(MenuHarness, {})
    const link = root.querySelector<HTMLAnchorElement>('[data-test="menu-link"]')!
    const input = root.querySelector<HTMLInputElement>('[data-test="menu-search"]')!
    const btn = root.querySelector<HTMLButtonElement>('[data-test="menu-button"]')!

    link.focus()
    const spaceOnLink = new KeyboardEvent('keydown', { key: ' ', bubbles: true, cancelable: true })
    link.dispatchEvent(spaceOnLink)
    expect(spaceOnLink.defaultPrevented).toBe(true)
    expect(onLinkClick).toHaveBeenCalledTimes(1)

    input.focus()
    const spaceInInput = new KeyboardEvent('keydown', { key: ' ', bubbles: true, cancelable: true })
    input.dispatchEvent(spaceInInput)
    expect(spaceInInput.defaultPrevented).toBe(false)

    btn.focus()
    const spaceOnBtn = new KeyboardEvent('keydown', { key: ' ', bubbles: true, cancelable: true })
    btn.dispatchEvent(spaceOnBtn)
    expect(spaceOnBtn.defaultPrevented).toBe(false)
    expect(onBtnClick).not.toHaveBeenCalled()
  })

  it('focuses an anchor link inside useAnchorPopover when opened by keyboard', async () => {
    const PopoverHarness = defineComponent({
      setup() {
        const triggerRef = shallowRef<HTMLButtonElement | null>(null)
        const popoverRef = shallowRef<HTMLElement | null>(null)
        const { isOpen, togglePanel } = useAnchorPopover({ triggerRef, popoverRef })
        return { triggerRef, popoverRef, isOpen, togglePanel }
      },
      render() {
        return h('div', [
          h('button', {
            'ref': 'triggerRef',
            'type': 'button',
            'data-test': 'popover-trigger',
            'onClick': () => this.togglePanel(true),
          }, '+2'),
          this.isOpen
            ? h('div', { ref: 'popoverRef' }, [
                h('a', { href: '/app/com.demo.app/channel/prod', 'data-test': 'popover-link' }, 'prod'),
              ])
            : null,
        ])
      },
    })

    const root = mountComponent(PopoverHarness, {})
    root.querySelector<HTMLButtonElement>('[data-test="popover-trigger"]')?.click()
    await nextTick()
    await nextTick()

    const link = root.querySelector<HTMLAnchorElement>('[data-test="popover-link"]')
    expect(link).toBeTruthy()
    expect(document.activeElement).toBe(link)
  })
})
