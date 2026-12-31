// @vitest-environment happy-dom

import type { App } from 'vue'
import { createPinia, defineStore } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createApp, nextTick, ref } from 'vue'
import { createI18n } from 'vue-i18n'
import Spinner from '../src/components/Spinner.vue'
import OrganizationsPage from '../src/pages/organizations.vue'

interface TestOrg {
  gid: string
  name: string
  role: string
  is_invite: boolean
  app_count?: number
}

const mocks = vi.hoisted(() => {
  // 12 orgs so pageSize=10 spans 2 pages; org-11 ("Aardvark", 99 apps, admin) starts on page 2.
  const organizations: TestOrg[] = [
    { gid: 'org-0', name: 'Milo Org', role: 'org_member', is_invite: false },
    { gid: 'org-1', name: 'Nora Org', role: 'org_member', is_invite: false },
    { gid: 'org-2', name: 'Oscar Org', role: 'org_member', is_invite: false },
    { gid: 'org-3', name: 'Paul Org', role: 'org_member', is_invite: false },
    { gid: 'org-4', name: 'Quinn Org', role: 'org_member', is_invite: false },
    { gid: 'org-5', name: 'Rita Org', role: 'org_member', is_invite: false },
    { gid: 'org-6', name: 'Sam Org', role: 'org_member', is_invite: false },
    { gid: 'org-7', name: 'Tina Org', role: 'org_member', is_invite: false },
    { gid: 'org-8', name: 'Uma Org', role: 'org_member', is_invite: false },
    { gid: 'org-9', name: 'Victor Org', role: 'org_member', is_invite: false },
    { gid: 'org-10', name: 'Zebra Org', role: 'org_member', is_invite: false },
    { gid: 'org-11', name: 'Aardvark Org', role: 'org_super_admin', is_invite: false },
  ]
  const appsByOrg: Record<string, { app_id: string }[]> = {
    'org-0': [{ app_id: 'a0' }, { app_id: 'a1' }],
    'org-1': [{ app_id: 'b0' }],
    'org-2': [{ app_id: 'c0' }, { app_id: 'c1' }, { app_id: 'c2' }],
    'org-10': [],
    'org-11': Array.from({ length: 12 }, (_, i) => ({ app_id: `z-${i}` })),
  }
  return {
    push: vi.fn(),
    organizations,
    appsByOrg,
    route: { path: '/organizations', params: {}, query: {} },
  }
})

const orgListState = ref<TestOrg[]>([...mocks.organizations])
const currentOrgState = ref<TestOrg | undefined>(mocks.organizations[0])
const appsCatalogErrorState = ref<string | null>(null)
const appsCatalogLoadingState = ref(false)

vi.mock('vue-router', () => ({
  useRoute: () => mocks.route,
  useRouter: () => ({ push: mocks.push }),
}))

vi.mock('~/stores/organization', () => ({
  getRbacRoleI18nKey: (role: string) => (role === 'org_super_admin' ? 'admin' : 'member'),
  isPendingOrganizationInvite: (org: TestOrg) => org.is_invite,
  useOrganizationStore: defineStore('organizations-page-test', () => ({
    organizations: orgListState,
    currentOrganization: currentOrgState,
    appsCatalogError: appsCatalogErrorState,
    appsCatalogLoading: appsCatalogLoadingState,
    awaitInitialLoad: vi.fn(async () => undefined),
    fetchOrganizations: vi.fn(async () => undefined),
    getAppsByOrgId(gid: string) {
      return mocks.appsByOrg[gid] ?? []
    },
    setCurrentOrganization(gid: string) {
      currentOrgState.value = orgListState.value.find(org => org.gid === gid)
    },
  })),
}))

vi.mock('~/stores/display', () => ({
  useDisplayStore: defineStore('organizations-page-display-test', {
    state: () => ({
      NavTitle: '',
      defaultBack: '',
    }),
  }),
}))

vi.mock('~/services/nativeCompliance', () => ({
  isNativeAppStoreContext: () => false,
}))

vi.mock('~/services/imageCache', () => ({
  getCachedImageSrc: (url: string) => url,
}))

let mountedApp: App | undefined
let container: HTMLDivElement

beforeEach(() => {
  vi.clearAllMocks()
  orgListState.value = [...mocks.organizations]
  currentOrgState.value = mocks.organizations[0]
  appsCatalogErrorState.value = null
  appsCatalogLoadingState.value = false
  window.history.replaceState({}, '', '/organizations')
  container = document.createElement('div')
  document.body.appendChild(container)
})

afterEach(() => {
  mountedApp?.unmount()
  mountedApp = undefined
  container.remove()
  window.history.replaceState({}, '', '/')
  vi.restoreAllMocks()
})

async function mountPage() {
  mountedApp = createApp(OrganizationsPage)
  mountedApp.component('Spinner', Spinner)
  mountedApp.use(createPinia())
  mountedApp.use(createI18n({
    legacy: false,
    locale: 'en',
    missingWarn: false,
    fallbackWarn: false,
    messages: {
      en: {
        'organizations': 'Organizations',
        'organizations-help': 'Switch organizations',
        'search-organizations': 'Search organizations',
        'name': 'Name',
        'role': 'Role',
        'apps': 'Apps',
        'actions': 'Actions',
        'settings': 'Settings',
        'active': 'Active',
        'invitation': 'Invitation',
        'admin': 'Admin',
        'member': 'Member',
        'next': 'Next',
        'previous': 'Previous',
      },
    },
  }))
  mountedApp.mount(container)
  await nextTick()
  await nextTick()
}

function visibleRowNames(): string[] {
  return Array.from(container.querySelectorAll('tbody tr')).map(row =>
    row.querySelector('th span.truncate')?.textContent?.trim() ?? '',
  )
}

function findHeaderByText(label: string): HTMLElement {
  const th = Array.from(container.querySelectorAll<HTMLElement>('thead th')).find(
    el => el.textContent?.trim().includes(label),
  )
  if (!th)
    throw new Error(`Header "${label}" not found`)
  return th
}

describe('organizations page table sorting', () => {
  it('keeps numeric name ties and default ID order ascending, with unavailable counts last', async () => {
    appsCatalogLoadingState.value = true
    orgListState.value = [
      { gid: 'org-2', name: 'Équipe 2', role: 'org_member', is_invite: false, app_count: 3 },
      { gid: 'org-3', name: 'Equipe 10', role: 'org_member', is_invite: false, app_count: 3 },
      { gid: 'org-10', name: 'equipe 2', role: 'org_member', is_invite: false, app_count: 3 },
      { gid: 'org-4', name: 'Beta', role: 'org_super_admin', is_invite: false },
      { gid: 'org-5', name: 'Alpha', role: 'org_super_admin', is_invite: false },
    ]
    await mountPage()

    const members = ['equipe 2', 'Équipe 2', 'Equipe 10']
    const admins = ['Alpha', 'Beta']
    findHeaderByText('Name').click()
    await nextTick()
    expect(visibleRowNames()).toEqual([...admins, ...members])
    findHeaderByText('Name').click()
    await nextTick()
    expect(visibleRowNames()).toEqual(['Equipe 10', 'equipe 2', 'Équipe 2', 'Beta', 'Alpha'])

    for (const column of ['Role', 'Apps']) {
      findHeaderByText(column).click()
      await nextTick()
      expect(visibleRowNames()).toEqual(column === 'Role' ? [...admins, ...members] : [...members, ...admins])
      findHeaderByText(column).click()
      await nextTick()
      expect(visibleRowNames()).toEqual([...members, ...admins])
    }
  })

  it('sorts across all organizations before pagination for Name, Role, and Apps columns', async () => {
    await mountPage()

    // Initial page 1 has first 10 orgs; Aardvark Org (index 11) is on page 2.
    expect(visibleRowNames()).toHaveLength(10)
    expect(visibleRowNames()[0]).toBe('Milo Org')
    expect(visibleRowNames()).not.toContain('Aardvark Org')

    // Click Name header -> ascending: Aardvark Org moves from page 2 to row 0 of page 1.
    findHeaderByText('Name').click()
    await nextTick()
    expect(visibleRowNames()[0]).toBe('Aardvark Org')
    expect(visibleRowNames()).not.toContain('Zebra Org')

    // Click Name header again -> descending: Zebra Org moves from page 2 to row 0 of page 1.
    findHeaderByText('Name').click()
    await nextTick()
    expect(visibleRowNames()[0]).toBe('Zebra Org')
    expect(visibleRowNames()).not.toContain('Aardvark Org')

    // Click Name header a third time -> unsorted: restores original order.
    findHeaderByText('Name').click()
    await nextTick()
    expect(visibleRowNames()[0]).toBe('Milo Org')

    // Click Apps header -> ascending (0 apps first: Zebra Org), then descending (12 apps first: Aardvark Org).
    findHeaderByText('Apps').click()
    await nextTick()
    expect(visibleRowNames()).toContain('Zebra Org')
    expect(visibleRowNames()).not.toContain('Aardvark Org')

    findHeaderByText('Apps').click()
    await nextTick()
    expect(visibleRowNames()[0]).toBe('Aardvark Org')

    // Click Role header -> ascending ("Admin" before "Member": Aardvark Org first).
    findHeaderByText('Role').click()
    await nextTick()
    expect(visibleRowNames()[0]).toBe('Aardvark Org')
  })

  it('resets pagination to page 1 when changing sort order from page 2', async () => {
    await mountPage()

    const nextPageButton = Array.from(
      container.querySelectorAll<HTMLButtonElement>('nav[aria-label="Table navigation"] button'),
    ).find(btn => btn.textContent?.trim().toLowerCase() === 'next')
    expect(nextPageButton).toBeTruthy()
    nextPageButton!.click()
    await nextTick()

    // Page 2 shows the last 2 organizations.
    expect(visibleRowNames()).toEqual(['Zebra Org', 'Aardvark Org'])

    // Sorting by Name ascending jumps back to page 1 with 10 sorted rows.
    findHeaderByText('Name').click()
    await nextTick()
    expect(visibleRowNames()).toHaveLength(10)
    expect(visibleRowNames()[0]).toBe('Aardvark Org')
  })

  it('clamps currentPage when total shrinks and renders unavailable app counts as em-dash instead of 0', async () => {
    await mountPage()

    // Navigate to page 2 (2 rows of 12).
    const nextPageButton = Array.from(
      container.querySelectorAll<HTMLButtonElement>('nav[aria-label="Table navigation"] button'),
    ).find(btn => btn.textContent?.trim().toLowerCase() === 'next')!
    nextPageButton.click()
    await nextTick()
    expect(container.querySelector('nav[aria-label="Table navigation"] [aria-current="page"]')?.textContent?.trim()).toBe('2')

    // Shrink organization list to 10 items so page 2 no longer exists.
    orgListState.value = orgListState.value.slice(0, 10)
    await nextTick()
    await nextTick()
    expect(container.querySelector('nav[aria-label="Table navigation"] [aria-current="page"]')?.textContent?.trim()).toBe('1')
    expect(visibleRowNames()).toHaveLength(10)

    // When catalog fails and org.app_count is unavailable, render "—" instead of 0.
    appsCatalogErrorState.value = 'catalog failed'
    await nextTick()
    const firstRowCells = Array.from(container.querySelectorAll('tbody tr')[0]!.querySelectorAll('td'))
    expect(firstRowCells[1]?.textContent?.trim()).toBe('—')
  })
})
