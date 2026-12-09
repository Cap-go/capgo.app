// @vitest-environment happy-dom

import type { App } from 'vue'
import { createPinia, defineStore } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { computed, createApp, nextTick, useTemplateRef, watch } from 'vue'
import { createI18n } from 'vue-i18n'
import DropdownOrganization from '../src/components/dashboard/DropdownOrganization.vue'

const mocks = vi.hoisted(() => ({
  push: vi.fn(),
  route: { path: '/app/com.example.app', params: {}, query: {} },
  organizations: Array.from({ length: 12 }, (_, index) => ({
    gid: `org-${index}`,
    name: index === 9 ? 'Target Org' : `Org ${index}`,
    role: 'org_super_admin',
    is_invite: false,
    logo: `https://api.capgo.app/private/console/images/read?path=org-logo-${index}.png`,
  })),
}))

vi.mock('~/stores/organization', () => ({
  isPendingOrganizationInvite: (org: { is_invite: boolean }) => org.is_invite,
  useOrganizationStore: defineStore('switcher-test-organization', {
    state: () => ({
      organizations: mocks.organizations,
      currentOrganization: mocks.organizations[0],
    }),
    actions: {
      dedupFetchOrganizations: vi.fn(async () => undefined),
      setCurrentOrganization(orgId: string) {
        this.currentOrganization = mocks.organizations.find(org => org.gid === orgId)!
      },
    },
  }),
}))
vi.mock('~/stores/main', () => ({ useMainStore: () => ({}) }))
vi.mock('~/stores/dialogv2', () => ({ useDialogV2Store: () => ({}) }))
vi.mock('~/services/console', () => ({ useConsole: () => ({}) }))
vi.mock('~/services/nativeCompliance', () => ({ isNativeAppStoreContext: () => false }))
vi.mock('~/services/storage', () => ({
  isConsoleImageUrl: () => false,
  resolveImagePath: () => ({ normalized: '' }),
}))

let mountedApp: App | undefined
let container: HTMLDivElement

beforeEach(() => {
  vi.clearAllMocks()
  mocks.route.path = '/app/com.example.app'
  vi.stubGlobal('computed', computed)
  vi.stubGlobal('watch', watch)
  vi.stubGlobal('nextTick', nextTick)
  vi.stubGlobal('useTemplateRef', useTemplateRef)
  vi.stubGlobal('useRoute', () => mocks.route)
  vi.stubGlobal('useRouter', () => ({ push: mocks.push, currentRoute: { value: mocks.route } }))
  vi.stubGlobal('onClickOutside', vi.fn())
  vi.stubGlobal('onKeyStroke', vi.fn())
  container = document.createElement('div')
  document.body.appendChild(container)
})

afterEach(() => {
  mountedApp?.unmount()
  mountedApp = undefined
  container.remove()
  vi.unstubAllGlobals()
})

async function mountSwitcher() {
  mountedApp = createApp(DropdownOrganization)
  const pinia = createPinia()
  mountedApp.use(pinia)
  mountedApp.use(createI18n({
    legacy: false,
    locale: 'en',
    missingWarn: false,
    fallbackWarn: false,
    messages: {
      en: {
        'breadcrumb-switch-label': 'Switch {label}',
        'search-organizations': 'Search organizations',
        'organizations': 'Organizations',
        'settings': 'Settings',
        'add-organization': 'Add organization',
        'no-matching-results': 'No matching results',
      },
    },
  }))
  mountedApp.mount(container)
  await nextTick()
  const trigger = container.querySelector<HTMLButtonElement>('[data-test="org-switcher"]')!
  return { trigger, pinia }
}

describe('organization breadcrumb switcher', () => {
  it('does not mount the closed menu or other organization logos', async () => {
    await mountSwitcher()

    expect(document.querySelector('[data-test="org-switcher-menu"]')).toBeNull()
    expect(document.querySelectorAll('img')).toHaveLength(1)
  })

  it('filters organizations via search and navigates to /apps when switching from an app route', async () => {
    const { trigger, pinia } = await mountSwitcher()
    trigger.click()
    await nextTick()
    await nextTick()

    const menu = document.querySelector<HTMLElement>('[data-test="org-switcher-menu"]')
    expect(menu).not.toBeNull()
    expect(menu?.querySelectorAll('button[role="menuitem"]')).toHaveLength(13) // 12 orgs + Add organization

    const search = document.querySelector<HTMLInputElement>('[data-test="org-switcher-search"]')!
    search.value = 'Target'
    search.dispatchEvent(new Event('input', { bubbles: true }))
    await nextTick()

    const orgItems = Array.from(menu!.querySelectorAll<HTMLButtonElement>('ul button[role="menuitem"]'))
    expect(orgItems).toHaveLength(1)
    expect(orgItems[0].textContent).toContain('Target Org')
    orgItems[0].click()
    await nextTick()

    expect(pinia.state.value['switcher-test-organization'].currentOrganization.gid).toBe('org-9')
    expect(mocks.push).toHaveBeenCalledWith('/apps')
    expect(document.querySelector('[data-test="org-switcher-menu"]')).toBeNull()
  })

  it('clears search when closed and reopened', async () => {
    const { trigger } = await mountSwitcher()
    trigger.click()
    await nextTick()
    await nextTick()

    const search = document.querySelector<HTMLInputElement>('[data-test="org-switcher-search"]')!
    search.value = 'Target'
    search.dispatchEvent(new Event('input', { bubbles: true }))
    await nextTick()

    trigger.click()
    await nextTick()
    expect(document.querySelector('[data-test="org-switcher-menu"]')).toBeNull()

    trigger.click()
    await nextTick()
    await nextTick()
    expect(document.querySelector<HTMLInputElement>('[data-test="org-switcher-search"]')?.value).toBe('')
    expect(document.querySelectorAll('[data-test="org-switcher-menu"] ul button[role="menuitem"]')).toHaveLength(12)
  })

  it('opens organization settings directly via the quick settings gear button', async () => {
    const { trigger, pinia } = await mountSwitcher()
    trigger.click()
    await nextTick()
    await nextTick()

    const settingsBtn = document.querySelector<HTMLButtonElement>('[data-test="org-switcher-menu"] button[aria-label="Target Org Settings"]')!
    expect(settingsBtn).not.toBeNull()
    settingsBtn.click()
    await nextTick()

    expect(pinia.state.value['switcher-test-organization'].currentOrganization.gid).toBe('org-9')
    expect(mocks.push).toHaveBeenCalledWith('/settings/organization')
    expect(document.querySelector('[data-test="org-switcher-menu"]')).toBeNull()
  })
})
