// @vitest-environment happy-dom
import type { App } from 'vue'
import { createPinia, setActivePinia } from 'pinia'
import { afterEach, assert, beforeEach, describe, expect, it, vi } from 'vitest'
import { createApp, h, nextTick, reactive } from 'vue'
import { createI18n } from 'vue-i18n'
import messages from '../messages/en.json'
import SsoConfiguration from '../src/components/organizations/SsoConfiguration.vue'
import { useDialogV2Store } from '../src/stores/dialogv2'

interface MockOrg {
  gid: string
  name: string
  role: string
}

interface MockProvider {
  id: string
  org_id: string
  domain: string
  provider_id: string | null
  status: 'pending_verification' | 'verified' | 'active' | 'disabled'
  enforce_sso: boolean
  metadata_url: string | null
  dns_verification_token: string | null
  role_mapping: Record<string, unknown> | null
  created_at: string
  updated_at: string
}

interface MockSharedLink {
  provider_id: string
  org_id: string
  org_name: string
  has_role_mapping: boolean
  created_at: string
}

interface MockLinkedProvider {
  provider_id: string
  domain: string
  status: MockProvider['status']
  owner_org_id: string
  owner_org_name: string
  role_mapping: Record<string, unknown> | null
  created_at: string
}

const mocks = vi.hoisted(() => ({
  organizationStore: {
    organizations: [] as MockOrg[],
  },
  fetchResponse: {
    providers: [] as MockProvider[],
    shared: [] as MockSharedLink[],
    linked: [] as MockLinkedProvider[],
  },
}))

vi.mock('~/stores/organization', () => ({
  useOrganizationStore: () => mocks.organizationStore,
  isSuperAdminRole: (role?: string | null) => role === 'org_super_admin' || role === 'owner',
}))

vi.mock('~/services/console', () => ({
  getConsoleApiHost: () => 'https://api.example.test',
  useConsole: () => ({
    auth: {
      getSession: async () => ({ data: { session: { access_token: 'test-token' } } }),
    },
  }),
}))

vi.mock('vue-sonner', () => ({
  toast: {
    success: vi.fn(),
    error: vi.fn(),
  },
}))

vi.mock('~/components/organizations/SsoRoleMappingDialog.vue', () => ({
  default: {
    name: 'SsoRoleMappingDialog',
    props: ['orgId'],
    emits: ['saved'],
    render: () => null,
  },
}))

let mountedApp: App | undefined

async function settle() {
  for (let i = 0; i < 8; i++) {
    await Promise.resolve()
    await nextTick()
  }
}

async function mountSsoConfiguration(orgId: string) {
  const pinia = createPinia()
  setActivePinia(pinia)
  document.body.innerHTML = '<div id="sso-root"></div><div id="dialog-v2-content"></div>'
  mountedApp = createApp(SsoConfiguration, { orgId })
  mountedApp.use(pinia)
  mountedApp.use(createI18n({ legacy: false, locale: 'en', messages: { en: messages } }))
  mountedApp.component('Spinner', { render: () => h('span') })
  const instance = mountedApp.mount('#sso-root')
  await settle()
  const setupState = Reflect.get(instance.$, 'setupState') as Record<string, any>
  assert(setupState && typeof setupState === 'object')
  return { setupState, dialogStore: useDialogV2Store(pinia) }
}

beforeEach(() => {
  vi.clearAllMocks()
  mocks.organizationStore = reactive({ organizations: [] as MockOrg[] })
  mocks.fetchResponse = { providers: [], shared: [], linked: [] }

  vi.stubGlobal('fetch', vi.fn(async (input: string | URL, init?: RequestInit) => {
    const url = String(input)
    if (url.endsWith('/sp-metadata')) {
      return new Response(JSON.stringify({
        acs_url: 'https://api.example.test/acs',
        entity_id: 'https://api.example.test/entity',
        nameid_format: 'urn:oasis:names:tc:SAML:1.1:nameid-format:emailAddress',
      }), { status: 200, headers: { 'Content-Type': 'application/json' } })
    }
    if (url.endsWith('/links') && init?.method === 'POST') {
      return new Response(JSON.stringify({ created_at: '2026-01-02T00:00:00Z' }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })
    }
    if (url.endsWith('/links')) {
      return new Response(JSON.stringify({
        shared: mocks.fetchResponse.shared,
        linked: mocks.fetchResponse.linked,
      }), { status: 200, headers: { 'Content-Type': 'application/json' } })
    }
    return new Response(JSON.stringify(mocks.fetchResponse.providers), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    })
  }))
})

afterEach(() => {
  mountedApp?.unmount()
  mountedApp = undefined
  document.body.innerHTML = ''
  vi.unstubAllGlobals()
})

describe('SsoConfiguration indexed lookups', () => {
  it('matches linear lookup parity across large org and shared link datasets', async () => {
    const orgCount = 250
    const providerCount = 20
    const currentOrgId = 'org-0'

    const organizations: MockOrg[] = Array.from({ length: orgCount }, (_, i) => ({
      gid: `org-${i}`,
      name: `Organization ${i}`,
      role: i % 3 === 0 ? 'org_super_admin' : i % 3 === 1 ? 'owner' : 'org_member',
    }))
    // Include a duplicate gid with a different role to confirm first-match parity with Array.prototype.find.
    organizations.push({ gid: 'org-2', name: 'Duplicate Org 2', role: 'org_super_admin' })
    mocks.organizationStore.organizations = organizations

    const providers: MockProvider[] = Array.from({ length: providerCount }, (_, i) => ({
      id: `provider-${i}`,
      org_id: currentOrgId,
      domain: `sso-${i}.example.com`,
      provider_id: `idp-${i}`,
      status: i === 0 ? 'pending_verification' : 'active',
      enforce_sso: false,
      metadata_url: `https://idp.example.com/${i}/metadata`,
      dns_verification_token: i === 0 ? 'verify-token-0' : null,
      role_mapping: null,
      created_at: '2026-01-01T00:00:00Z',
      updated_at: '2026-01-01T00:00:00Z',
    }))

    const shared: MockSharedLink[] = []
    for (let p = 0; p < providerCount; p++) {
      for (let o = 1; o < orgCount; o += 4) {
        if ((p + o) % 3 === 0) {
          shared.push({
            provider_id: `provider-${p}`,
            org_id: `org-${o}`,
            org_name: `Organization ${o}`,
            has_role_mapping: o % 2 === 0,
            created_at: '2026-01-01T00:00:00Z',
          })
        }
      }
    }

    const linked: MockLinkedProvider[] = Array.from({ length: 15 }, (_, i) => ({
      provider_id: `linked-provider-${i}`,
      domain: `linked-${i}.example.com`,
      status: 'active',
      owner_org_id: `org-${i + 1}`,
      owner_org_name: `Organization ${i + 1}`,
      role_mapping: null,
      created_at: '2026-01-01T00:00:00Z',
    }))

    mocks.fetchResponse = { providers, shared, linked }
    const { setupState } = await mountSsoConfiguration(currentOrgId)

    const isSuper = (role?: string | null) => role === 'org_super_admin' || role === 'owner'
    const linearIsOrgSuperAdmin = isSuper(organizations.find(o => o.gid === currentOrgId)?.role)
    expect(setupState.isOrgSuperAdmin).toBe(linearIsOrgSuperAdmin)

    for (const provider of providers) {
      const expectedShared = shared.filter(link => link.provider_id === provider.id)
      expect(setupState.sharedWith(provider.id)).toEqual(expectedShared)

      const expectedCandidates = organizations.filter(org =>
        org.gid !== currentOrgId
        && isSuper(org.role)
        && !expectedShared.some(link => link.org_id === org.gid),
      )
      expect(setupState.shareCandidates(provider.id)).toEqual(expectedCandidates)
    }

    // Check non-super-admin current org so canStopSharing exercises the per-org lookup path too.
    mocks.organizationStore.organizations[0] = { gid: currentOrgId, name: 'Organization 0', role: 'org_member' }
    await nextTick()
    expect(setupState.isOrgSuperAdmin).toBe(false)
    for (let i = 0; i < 20; i++) {
      const orgId = `org-${i}`
      const expected = isSuper(mocks.organizationStore.organizations.find(o => o.gid === orgId)?.role)
      expect(setupState.canStopSharing(orgId)).toBe(expected)
    }
    // Duplicate gid `org-2`: first entry is org_member, second is org_super_admin -> must match first entry (false).
    expect(setupState.canStopSharing('org-2')).toBe(false)
  })

  it('keeps indexed lookups reactive when sharing a provider and updating role mappings', async () => {
    mocks.organizationStore.organizations = [
      { gid: 'org-owner', name: 'Owner Org', role: 'org_super_admin' },
      { gid: 'org-target-1', name: 'Target One', role: 'org_super_admin' },
      { gid: 'org-target-2', name: 'Target Two', role: 'owner' },
      { gid: 'org-member', name: 'Member Org', role: 'org_member' },
    ]
    mocks.fetchResponse = {
      providers: [{
        id: 'prov-1',
        org_id: 'org-owner',
        domain: 'example.com',
        provider_id: 'idp-1',
        status: 'active',
        enforce_sso: false,
        metadata_url: 'https://idp.example.com/meta',
        dns_verification_token: null,
        role_mapping: null,
        created_at: '2026-01-01T00:00:00Z',
        updated_at: '2026-01-01T00:00:00Z',
      }],
      shared: [],
      linked: [{
        provider_id: 'linked-1',
        domain: 'partner.example.com',
        status: 'active',
        owner_org_id: 'org-target-1',
        owner_org_name: 'Target One',
        role_mapping: null,
        created_at: '2026-01-01T00:00:00Z',
      }],
    }

    const { setupState } = await mountSsoConfiguration('org-owner')

    expect(setupState.shareCandidates('prov-1').map((org: MockOrg) => org.gid)).toEqual(['org-target-1', 'org-target-2'])
    setupState.openShareDialog(setupState.providers[0])
    await nextTick()
    expect(setupState.shareOrgId).toBe('org-target-1')
    expect(setupState.activeShareCandidates.map((org: MockOrg) => org.gid)).toEqual(['org-target-1', 'org-target-2'])

    const sharedOk = await setupState.shareProvider()
    await nextTick()
    expect(sharedOk).toBe(true)
    expect(setupState.sharedWith('prov-1')).toHaveLength(1)
    expect(setupState.sharedWith('prov-1')[0].org_id).toBe('org-target-1')
    expect(setupState.shareCandidates('prov-1').map((org: MockOrg) => org.gid)).toEqual(['org-target-2'])
    expect(setupState.activeShareCandidates.map((org: MockOrg) => org.gid)).toEqual(['org-target-2'])

    const mapping = { default_role: 'org_member', rules: [] }
    setupState.onRoleMappingSaved('prov-1', mapping, false)
    setupState.onRoleMappingSaved('linked-1', mapping, true)
    expect(setupState.providers[0].role_mapping).toEqual(mapping)
    expect(setupState.linkedProviders[0].role_mapping).toEqual(mapping)
  })
})
