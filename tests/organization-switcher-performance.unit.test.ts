// @vitest-environment happy-dom

import type { App } from 'vue'
import { createPinia, defineStore } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { computed, createApp, nextTick, useTemplateRef, watch } from 'vue'
import { createI18n } from 'vue-i18n'
import DropdownOrganization from '../src/components/dashboard/DropdownOrganization.vue'
import { clearImageCache } from '../src/services/imageCache'

const mocks = vi.hoisted(() => ({
  push: vi.fn(),
  replace: vi.fn(),
  rpc: vi.fn(async () => ({ data: 'OK', error: null })),
  openDialog: vi.fn(),
  onDialogDismiss: vi.fn(async () => undefined),
  fetchOrganizations: vi.fn(async () => undefined),
  route: { path: '/app/com.example.app', params: {}, query: {} },
  organizations: Array.from({ length: 12 }, (_, index) => ({
    gid: `org-${index}`,
    name: index === 9 ? 'Target Org' : `Org ${index}`,
    role: 'org_super_admin',
    is_invite: false,
    logo: `https://api.capgo.app/private/console/images/read?path=org-logo-${index}.png&t=test-token`,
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
      fetchOrganizations: mocks.fetchOrganizations,
      setCurrentOrganization(orgId: string) {
        this.currentOrganization = mocks.organizations.find(org => org.gid === orgId)!
      },
    },
  }),
}))
vi.mock('~/stores/main', () => ({ useMainStore: () => ({}) }))
vi.mock('~/stores/dialogv2', () => ({
  useDialogV2Store: () => ({
    openDialog: mocks.openDialog,
    onDialogDismiss: mocks.onDialogDismiss,
  }),
}))
vi.mock('~/services/console', () => ({
  useConsole: () => ({
    rpc: mocks.rpc,
  }),
}))
vi.mock('~/services/nativeCompliance', () => ({ isNativeAppStoreContext: () => false }))
vi.mock('~/services/storage', () => ({
  resolveImagePath: () => ({ normalized: '' }),
}))

let mountedApp: App | undefined
let container: HTMLDivElement
const fetchMock = vi.fn()

beforeEach(() => {
  vi.clearAllMocks()
  clearImageCache()
  fetchMock.mockReset().mockResolvedValue({
    ok: true,
    blob: async () => new Blob(['png-bytes'], { type: 'image/png' }),
  })
  vi.stubGlobal('fetch', fetchMock)
  vi.spyOn(URL, 'createObjectURL').mockImplementation(() => `blob:org-logo-${Math.random()}`)
  vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {})
  mocks.route.path = '/app/com.example.app'
  vi.stubGlobal('computed', computed)
  vi.stubGlobal('watch', watch)
  vi.stubGlobal('nextTick', nextTick)
  vi.stubGlobal('useTemplateRef', useTemplateRef)
  vi.stubGlobal('useRoute', () => mocks.route)
  vi.stubGlobal('useRouter', () => ({ push: mocks.push, replace: mocks.replace, currentRoute: { value: mocks.route } }))
  vi.stubGlobal('onClickOutside', vi.fn())
  vi.stubGlobal('onKeyStroke', vi.fn())
  container = document.createElement('div')
  document.body.appendChild(container)
})

afterEach(() => {
  mountedApp?.unmount()
  mountedApp = undefined
  container.remove()
  clearImageCache()
  vi.restoreAllMocks()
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
  it('does not mount the closed menu or preload other organization logos until pointer entry', async () => {
    const { trigger } = await mountSwitcher()

    expect(document.querySelector('[data-test="org-switcher-menu"]')).toBeNull()
    expect(document.querySelectorAll('img')).toHaveLength(1)
    // Only the active organization's trigger logo is fetched on mount.
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(fetchMock).toHaveBeenCalledWith(mocks.organizations[0].logo)

    // Hovering preloads the rest once, and repeated hovers reuse the cached blobs.
    trigger.dispatchEvent(new Event('pointerenter'))
    await vi.waitFor(() => {
      expect(fetchMock).toHaveBeenCalledTimes(12)
    })

    trigger.dispatchEvent(new Event('pointerenter'))
    await nextTick()
    expect(fetchMock).toHaveBeenCalledTimes(12)
  })

  it('filters organizations via search and navigates to /apps when switching from an app route', async () => {
    const { trigger, pinia } = await mountSwitcher()
    trigger.click()
    await nextTick()
    await nextTick()

    const menu = document.querySelector<HTMLElement>('[data-test="org-switcher-menu"]')
    expect(menu).not.toBeNull()
    expect(menu?.querySelectorAll('[role="menuitem"]')).toHaveLength(14) // 12 orgs + View all organizations + Add organization
    expect(menu?.querySelector<HTMLAnchorElement>('a[data-test="org-switcher-all"]')?.getAttribute('href')).toBe('/organizations')
    expect(menu?.querySelector<HTMLAnchorElement>('a[data-test="org-switcher-add"]')?.getAttribute('href')).toBe('/onboarding/app?new_org=1')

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

  it('leaves organization-owned detail routes when switching organizations', async () => {
    mocks.route.path = '/settings/organization/groups/11111111-1111-4111-8111-111111111111'
    const { trigger } = await mountSwitcher()
    trigger.click()
    await nextTick()
    await nextTick()

    const orgItems = Array.from(document.querySelectorAll<HTMLButtonElement>('[data-test="org-switcher-menu"] ul button[role="menuitem"]'))
    orgItems[1].click()
    await nextTick()

    expect(mocks.push).toHaveBeenCalledWith('/settings/organization/groups')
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

  it('returns focus to the search input after clearing the filter', async () => {
    const { trigger } = await mountSwitcher()
    trigger.click()
    await nextTick()
    await nextTick()

    const search = document.querySelector<HTMLInputElement>('[data-test="org-switcher-search"]')!
    search.value = 'Target'
    search.dispatchEvent(new Event('input', { bubbles: true }))
    await nextTick()

    const clearBtn = document.querySelector<HTMLButtonElement>('[data-org-switcher-search] button')!
    expect(clearBtn).not.toBeNull()
    clearBtn.focus()
    clearBtn.click()
    await nextTick()

    expect(search.value).toBe('')
    expect(document.activeElement).toBe(search)
  })

  it('leaves organization-owned detail routes when accepting an organization invitation', async () => {
    mocks.route.path = '/settings/organization/groups/11111111-1111-4111-8111-111111111111'
    mocks.organizations[1].is_invite = true
    try {
      const { trigger } = await mountSwitcher()
      trigger.click()
      await nextTick()
      await nextTick()

      const orgItems = Array.from(document.querySelectorAll<HTMLButtonElement>('[data-test="org-switcher-menu"] ul button[role="menuitem"]'))
      orgItems[1].click()
      await nextTick()

      expect(mocks.openDialog).toHaveBeenCalledTimes(1)
      const dialogConfig = mocks.openDialog.mock.calls[0][0] as {
        buttons: Array<{ id: string, handler: () => Promise<void> }>
      }
      const confirmButton = dialogConfig.buttons.find(btn => btn.id === 'confirm-button')!
      await confirmButton.handler()

      expect(mocks.rpc).toHaveBeenCalledWith('accept_invitation_to_org', { org_id: 'org-1' })
      expect(mocks.push).toHaveBeenCalledWith('/settings/organization/groups')
    }
    finally {
      mocks.organizations[1].is_invite = false
    }
  })

  it('shows View all organizations with count and navigates to /organizations', async () => {
    const { trigger } = await mountSwitcher()
    trigger.click()
    await nextTick()
    await nextTick()

    const viewAllBtn = document.querySelector<HTMLAnchorElement>('[data-test="org-switcher-all"]')!
    expect(viewAllBtn.tagName).toBe('A')
    expect(viewAllBtn.getAttribute('href')).toBe('/organizations')
    expect(viewAllBtn.textContent).toContain('12')
    viewAllBtn.click()
    await nextTick()

    expect(mocks.push).toHaveBeenCalledWith('/organizations')
    expect(document.querySelector('[data-test="org-switcher-menu"]')).toBeNull()
  })
})
