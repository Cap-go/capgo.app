// @vitest-environment happy-dom

import type { App } from 'vue'
import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createApp, defineComponent, h, nextTick, reactive, ref } from 'vue'
import { createI18n } from 'vue-i18n'

const mocks = vi.hoisted(() => ({
  route: {
    path: '/settings/organization',
    fullPath: '/settings/organization',
    params: {} as Record<string, string>,
    query: {} as Record<string, string>,
  },
  routerPush: vi.fn(),
  routerReplace: vi.fn(),
  openTab: vi.fn(),
}))

const reactiveRoute = reactive(mocks.route)

function applyLocation(location: string | { path?: string, query?: Record<string, string> }) {
  if (typeof location === 'string') {
    const [path, rawQuery] = location.split('?')
    reactiveRoute.path = path
    reactiveRoute.fullPath = location
    reactiveRoute.query = rawQuery ? Object.fromEntries(new URLSearchParams(rawQuery)) : {}
  }
  else {
    reactiveRoute.path = location.path ?? reactiveRoute.path
    reactiveRoute.query = location.query ?? {}
    const qs = new URLSearchParams(reactiveRoute.query).toString()
    reactiveRoute.fullPath = qs ? `${reactiveRoute.path}?${qs}` : reactiveRoute.path
  }
  const appMatch = reactiveRoute.path.match(/^\/app\/([^/]+)/)
  reactiveRoute.params = appMatch ? { app: appMatch[1] } : {}
}

vi.mock('vue-router', () => ({
  useRoute: () => reactiveRoute,
  useRouter: () => ({
    push: (loc: string | { path?: string, query?: Record<string, string> }) => {
      mocks.routerPush(loc)
      applyLocation(loc)
      return Promise.resolve()
    },
    replace: (loc: string | { path?: string, query?: Record<string, string> }) => {
      mocks.routerReplace(loc)
      applyLocation(loc)
      return Promise.resolve()
    },
  }),
}))

vi.mock('@vueuse/core', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@vueuse/core')>()
  return {
    ...actual,
    useMediaQuery: () => ref(true),
    onClickOutside: vi.fn(),
  }
})

vi.mock('~/composables/useNativeChrome', () => ({
  isNativeChromeEnabled: false,
}))

vi.mock('~/services/nativeCompliance', () => ({
  isNativeAppStoreContext: () => false,
}))

vi.mock('~/services/console', () => ({
  stripeEnabled: ref(true),
  isSpoofed: () => false,
  unspoofUser: vi.fn(),
  useConsole: () => ({}),
}))

vi.mock('~/stores/main', () => ({
  useMainStore: () => ({
    user: { id: 'user-1', email: 'demo@example.com', first_name: 'Demo', last_name: 'User' },
    auth: { id: 'user-1', email: 'demo@example.com' },
    isAdmin: false,
  }),
}))

vi.mock('~/stores/organization', () => ({
  isPendingOrganizationInvite: () => false,
  useOrganizationStore: () => ({
    currentOrganization: {
      gid: 'org-1',
      name: 'Acme Mobile',
      role: 'owner',
      enforcing_2fa: false,
      '2fa_has_access': true,
      password_policy_config: null,
      password_has_access: true,
    },
    currentOrganizationFailed: false,
    organizations: [{ gid: 'org-1', name: 'Acme Mobile', role: 'owner', is_invite: false }],
    getAppByAppId: () => ({ app_id: 'com.demo.app', name: 'Demo App', need_onboarding: false }),
    awaitInitialLoad: () => Promise.resolve(true),
  }),
}))

vi.mock('~/stores/display', () => ({
  useDisplayStore: () => ({
    pathTitle: [],
  }),
}))

vi.mock('~/stores/settingsPermissions', () => ({
  useSettingsPermissionsStore: () => ({
    resolvedOrgId: 'org-1',
    canReadBilling: true,
    canReadAuditLogs: true,
    canManageSecurity: true,
    canCreateApp: true,
    evaluating: false,
    refreshForOrg: vi.fn(),
  }),
}))

vi.mock('~/components/CapgoWordtype.vue', () => ({
  default: defineComponent({ name: 'CapgoWordtype', render: () => h('span', 'Capgo') }),
}))
vi.mock('~/components/dashboard/DropdownProfile.vue', () => ({
  default: defineComponent({ name: 'DropdownProfile', render: () => h('div', { 'data-test': 'sidebar-account' }) }),
}))
vi.mock('~/components/dashboard/GettingStartedNav.vue', () => ({
  default: defineComponent({ name: 'GettingStartedNav', render: () => null }),
}))
vi.mock('~/components/LogAsDialogField.vue', () => ({
  default: defineComponent({ name: 'LogAsDialogField', render: () => null }),
}))

const { default: Sidebar } = await import('../src/components/Sidebar.vue')

let mounted: App | undefined
let host: HTMLDivElement | undefined

function mountSidebar(sidebarCollapsed = false) {
  const pinia = createPinia()
  setActivePinia(pinia)
  host = document.createElement('div')
  document.body.appendChild(host)
  mounted = createApp(Sidebar, { sidebarOpen: false, sidebarCollapsed })
  mounted.use(pinia)
  mounted.component('RouterLink', defineComponent({
    props: { to: { type: [String, Object], default: '' } },
    render() {
      return h('a', {}, this.$slots.default?.())
    },
  }))
  mounted.use(createI18n({
    legacy: false,
    locale: 'en',
    missingWarn: false,
    fallbackWarn: false,
    messages: {
      en: {
        'pages': 'Pages',
        'apps': 'Apps',
        'dashboard': 'Dashboard',
        'api-keys': 'API keys',
        'ai-assistant': 'AI assistant',
        'settings': 'Settings',
        'organization': 'Organization',
        'account': 'Account',
        'general': 'General',
        'billing': 'Billing',
        'team': 'Team',
        'activity': 'Activity',
        'plans': 'Plans',
        'usage': 'Usage',
        'credits': 'Credits',
        'billing-portal-tab': 'Invoices & subscription',
        'members': 'Members',
        'groups': 'Groups',
        'security': 'Security',
        'notifications': 'Notifications',
        'audit-logs': 'Audit logs',
        'webhooks': 'Webhooks',
        'change-password': 'Change password',
        'manage-2fa': 'Manage 2FA',
        'observe': 'Observe',
        'bundles': 'Bundles',
        'channels': 'Channels',
        'builds': 'Builds',
        'devices': 'Devices',
        'access': 'Access',
        'beta': 'Beta',
        'nav-collapse-section': 'Collapse {section}',
        'nav-expand-section': 'Expand {section}',
      },
    },
  }))
  mounted.mount(host)
  return host
}

describe('Sidebar selectable zones & settings hierarchy', () => {
  beforeEach(() => {
    mocks.routerPush.mockReset()
    mocks.routerReplace.mockReset()
    mocks.openTab.mockReset()
    applyLocation('/settings/organization')
  })

  afterEach(() => {
    mounted?.unmount()
    mounted = undefined
    host?.remove()
    host = undefined
  })

  it('removes DaisyUI d-btn classes, keeps scroll gutter padding on nav, and stretches chevron toggles', () => {
    const root = mountSidebar(false)
    const nav = root.querySelector('nav')!
    expect(nav.className).toContain('sidebar-nav-scroll')
    expect(nav.className).toContain('pl-3 pr-3.5')

    const navLinks = Array.from(root.querySelectorAll<HTMLAnchorElement>('[data-test="sidebar-nav"] a'))
    expect(navLinks.length).toBeGreaterThan(5)
    for (const link of navLinks) {
      expect(link.getAttribute('href')).toBeTruthy()
      expect(link.className).not.toContain('d-btn')
      expect(link.className).not.toContain('d-btn-ghost')
    }

    const toggles = [
      root.querySelector<HTMLButtonElement>('[data-test="sidebar-toggle-settings"]'),
      root.querySelector<HTMLButtonElement>('[data-test="sidebar-toggle-settings-organization"]'),
      root.querySelector<HTMLButtonElement>('[data-test="sidebar-toggle-settings-account"]'),
    ]
    for (const toggle of toggles) {
      expect(toggle).toBeTruthy()
      expect(toggle!.className).toContain('self-stretch')
      expect(toggle!.className).not.toContain('hover:bg-slate-700')
      expect(toggle!.closest('div')!.className).toContain('has-[>[data-sidebar-main]:focus-visible]:ring-2')
    }
  })

  it('uses px-0 on nav in collapsed icon rail mode', () => {
    const root = mountSidebar(true)
    const nav = root.querySelector('nav')!
    expect(nav.className).toContain('px-0')
    expect(nav.className).not.toContain('pr-3.5')
  })

  it('organizes Settings into collapsible Organization and Account scopes matching Apps hierarchy', async () => {
    const root = mountSidebar(false)
    const settingsNav = root.querySelector('[data-test="settings-navigation"]')!
    expect(settingsNav).toBeTruthy()

    const orgToggle = settingsNav.querySelector<HTMLButtonElement>('[data-test="sidebar-toggle-settings-organization"]')!
    const accountToggle = settingsNav.querySelector<HTMLButtonElement>('[data-test="sidebar-toggle-settings-account"]')!
    expect(orgToggle.getAttribute('aria-expanded')).toBe('true')
    expect(accountToggle.getAttribute('aria-expanded')).toBe('false')

    // On /settings/organization, Account is the switch target and Organization has no redundant "Organization" subheader above General.
    const switchBtn = settingsNav.querySelector<HTMLButtonElement>('[data-test="settings-switch-section"]')!
    expect(switchBtn.textContent?.trim()).toBe('Account')
    expect(settingsNav.textContent).not.toContain('OrganizationBilling')
    expect(settingsNav.textContent).toContain('Billing')
    expect(settingsNav.textContent).toContain('Team')
    expect(settingsNav.textContent).toContain('Activity')
    expect(settingsNav.querySelector('[aria-current="page"]')?.textContent?.trim()).toBe('General')
    expect(settingsNav.querySelectorAll('[aria-current="page"]')).toHaveLength(1)

    // Clicking Account switches to /settings/account, expands Account, and collapses Organization.
    switchBtn.click()
    await nextTick()
    expect(reactiveRoute.path).toBe('/settings/account')
    expect(orgToggle.getAttribute('aria-expanded')).toBe('false')
    expect(accountToggle.getAttribute('aria-expanded')).toBe('true')
    expect(settingsNav.querySelector('[aria-current="page"]')?.textContent?.trim()).toBe('General')
    expect(settingsNav.querySelector('[data-test="settings-switch-section"]')?.textContent?.trim()).toBe('Organization')
  })

  it('highlights the collapsed Level-2 scope row when its active sub-page is hidden', async () => {
    applyLocation('/settings/organization/plans')
    const root = mountSidebar(false)
    const settingsNav = root.querySelector('[data-test="settings-navigation"]')!
    const orgToggle = settingsNav.querySelector<HTMLButtonElement>('[data-test="sidebar-toggle-settings-organization"]')!
    const orgMain = settingsNav.querySelector<HTMLAnchorElement>('a[aria-label="Organization"]')!

    expect(orgMain.getAttribute('href')).toBe('/settings/organization')
    orgToggle.click()
    await nextTick()

    expect(orgToggle.getAttribute('aria-expanded')).toBe('false')
    expect(orgMain.getAttribute('aria-current')).toBe('page')
    expect(orgMain.closest('div')!.className).toContain('bg-slate-700')

    // Clicking the Organization row re-expands it cleanly.
    orgMain.click()
    await nextTick()
    expect(orgToggle.getAttribute('aria-expanded')).toBe('true')
  })

  it('renders Level-3 icons on App Settings matching Organization Settings and unifies Level-2 Builds pill', async () => {
    const root = mountSidebar(false)
    const orgGeneralIconHtml = root.querySelector('[data-test="settings-navigation"] a[aria-label="General"] svg')?.innerHTML
    const orgUsageIconHtml = root.querySelector('[data-test="settings-navigation"] a[aria-label="Usage"] svg')?.innerHTML
    expect(orgGeneralIconHtml).toBeTruthy()
    expect(orgUsageIconHtml).toBeTruthy()

    applyLocation('/app/com.demo.app/settings')
    await nextTick()
    const appNav = root.querySelector('[data-test="app-sidebar-nav"]')!
    const subNav = appNav.querySelector('[data-test="app-section-subnav"]')!

    const subLinks = Array.from(subNav.querySelectorAll<HTMLAnchorElement>('a'))
    expect(subLinks.map(l => l.textContent?.trim())).toEqual(['General', 'Usage', 'Access'])
    expect(subLinks.map(l => l.getAttribute('href'))).toEqual([
      '/app/com.demo.app/settings',
      '/app/com.demo.app/settings/usage',
      '/app/com.demo.app/settings/access',
    ])
    expect(subLinks[0].querySelector('svg')?.innerHTML).toBe(orgGeneralIconHtml)
    expect(subLinks[1].querySelector('svg')?.innerHTML).toBe(orgUsageIconHtml)
    for (const link of subLinks) {
      expect(link.querySelector('svg')).toBeTruthy()
      expect(link.className).toContain('min-h-7')
      expect(link.className).toContain('text-xs')
    }

    // Switching to Builds and collapsing Builds highlights the full outer Level-2 pill cleanly.
    applyLocation('/app/com.demo.app/builds')
    await nextTick()
    const buildsMain = appNav.querySelector<HTMLAnchorElement>('a[aria-label="Builds"]')!
    const buildsToggle = buildsMain.closest('div')!.querySelector<HTMLButtonElement>('button')!
    buildsToggle.click()
    await nextTick()
    expect(buildsMain.getAttribute('aria-current')).toBe('page')
    expect(buildsMain.closest('div')!.className).toContain('bg-slate-700')
  })

  it('renders real href links across sidebar routes and lets modifier or middle clicks open natively', async () => {
    applyLocation('/dashboard')
    const root = mountSidebar(false)

    const appsLink = root.querySelector<HTMLAnchorElement>('[data-test="sidebar-nav"] a[aria-label="Apps"]')!
    const dashboardNotificationsLink = root.querySelector<HTMLAnchorElement>('[data-test="dashboard-navigation"] a[aria-label="Notifications"]')!
    expect(appsLink.getAttribute('href')).toBe('/apps')
    expect(dashboardNotificationsLink.getAttribute('href')).toBe('/dashboard?tab=notifications')

    // Command/Ctrl/Shift/middle clicks must not call preventDefault or SPA push, so the browser can open a new tab.
    for (const init of [
      { metaKey: true, button: 0 },
      { ctrlKey: true, button: 0 },
      { shiftKey: true, button: 0 },
      { button: 1 },
    ]) {
      const event = new MouseEvent('click', { bubbles: true, cancelable: true, ...init })
      appsLink.dispatchEvent(event)
      expect(event.defaultPrevented).toBe(false)
      expect(mocks.routerPush).not.toHaveBeenCalled()
    }

    // Plain left click intercepts native navigation and uses SPA push.
    const plainEvent = new MouseEvent('click', { bubbles: true, cancelable: true, button: 0 })
    appsLink.dispatchEvent(plainEvent)
    expect(plainEvent.defaultPrevented).toBe(true)
    expect(mocks.routerPush).toHaveBeenCalledWith('/apps')
  })
})
