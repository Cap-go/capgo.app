import { createPinia, setActivePinia } from 'pinia'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { nextTick, reactive, ref, watch } from 'vue'

const mockDeleteSelect = vi.fn()
const mockEq = vi.fn(() => ({ select: mockDeleteSelect }))
const mockDelete = vi.fn(() => ({ eq: mockEq }))
const mockIn = vi.fn()
// The app catalog is read in pages (.in().order().range()); other app reads
// (onboarding refresh) call .in() directly. Both go through mockIn.
const APP_CATALOG_COLUMNS = 'app_id, name, owner_org, need_onboarding, icon_url, onboarding'
const mockSelect = vi.fn((columns?: string) => columns === APP_CATALOG_COLUMNS
  ? { in: (...args: unknown[]) => ({ order: () => ({ range: () => mockIn(...args) }) }) }
  : { in: mockIn })
const mockFrom = vi.fn((table: string) => {
  if (table === 'apps') {
    return {
      select: mockSelect,
    }
  }

  return {
    delete: mockDelete,
  }
})
const mockRpc = vi.fn()
const mockIsPlatformAdmin = vi.fn(async () => false)
const mockCreateSignedImageUrl = vi.fn()
const mockResolveImagePath = vi.fn((raw?: string | null) => ({
  normalized: raw?.trim().replace(/^\/+/, '').replace(/^images\//, '') ?? '',
  shouldSign: Boolean(raw?.trim()),
}))
const mockUpdateDashboard = vi.fn()
const mockResetDashboardApps = vi.fn()
const mainStore: any = reactive({
  auth: { id: 'auth-user-123' } as { id: string } | undefined,
  user: { id: 'user-123' } as { id: string } | undefined,
  isAdmin: false,
  invalidatePlatformAdminStatus: vi.fn(() => {
    mainStore.isAdmin = false
  }),
  resolvePlatformAdminStatus: vi.fn(async () => {
    const isAdmin = await mockIsPlatformAdmin()
    mainStore.isAdmin = isAdmin
    return isAdmin
  }),
  updateDashboard: mockUpdateDashboard,
})

vi.mock('~/services/console', () => ({
  isPlatformAdmin: mockIsPlatformAdmin,
  stripeEnabled: ref(true),
  useConsole: () => ({
    auth: {
      onAuthStateChange: vi.fn(() => ({
        data: {
          subscription: {
            unsubscribe: vi.fn(),
          },
        },
      })),
    },
    from: mockFrom,
    rpc: mockRpc,
  }),
}))

vi.mock('~/services/storage', () => ({
  createSignedImageUrl: mockCreateSignedImageUrl,
  getImmediateImageUrl: (value?: string | null) => {
    const { normalized, shouldSign } = mockResolveImagePath(value)
    return shouldSign ? '' : normalized
  },
  resolveImagePath: mockResolveImagePath,
}))

vi.mock('../src/stores/main.ts', () => ({
  useMainStore: () => mainStore,
}))

vi.mock('../src/stores/display.ts', () => ({
  useDisplayStore: () => ({
    clearCachesForOrg: vi.fn(),
  }),
}))

vi.mock('../src/stores/dashboardApps.ts', () => ({
  useDashboardAppsStore: () => ({
    reset: mockResetDashboardApps,
    fetchApps: vi.fn(),
  }),
}))

describe('organization store deleteOrganization', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    setActivePinia(createPinia())
    mainStore.auth = { id: 'auth-user-123' }
    mainStore.user = { id: 'user-123' }
    mainStore.isAdmin = false
    mockEq.mockReturnValue({ select: mockDeleteSelect })
    mockDeleteSelect.mockResolvedValue({ data: [{ id: 'org-rbac-super-admin' }], error: null })
    mockIn.mockResolvedValue({ data: [], error: null })
    vi.stubGlobal('localStorage', {
      getItem: vi.fn(),
      setItem: vi.fn(),
      removeItem: vi.fn(),
    })
  })

  it('allows org deletion for org_super_admin roles', async () => {
    const { useOrganizationStore } = await import('../src/stores/organization.ts')
    const store = useOrganizationStore()
    const orgId = 'org-rbac-super-admin'

    store.getAllOrgs().set(orgId, {
      gid: orgId,
      role: 'org_super_admin',
    } as any)

    const result = await store.deleteOrganization(orgId)

    expect(result.error).toBeNull()
    expect(mockFrom).toHaveBeenCalledWith('orgs')
    expect(mockEq).toHaveBeenCalledWith('id', orgId)
    expect(mockDeleteSelect).toHaveBeenCalledWith('id')
    expect(store.getAllOrgs().has(orgId)).toBe(false)
  })

  it('fails and keeps local org state when deletion affects zero rows', async () => {
    mockDeleteSelect.mockResolvedValueOnce({ data: [], error: null })
    const { useOrganizationStore } = await import('../src/stores/organization.ts')
    const store = useOrganizationStore()
    const orgId = 'org-rls-blocked'

    store.getAllOrgs().set(orgId, {
      gid: orgId,
      role: 'org_super_admin',
    } as any)

    const result = await store.deleteOrganization(orgId)

    expect(result.error).toBeInstanceOf(Error)
    expect(store.getAllOrgs().has(orgId)).toBe(true)
  })

  it('rejects org deletion for lower org roles', async () => {
    const { useOrganizationStore } = await import('../src/stores/organization.ts')
    const store = useOrganizationStore()
    const orgId = 'org-admin-only'

    store.getAllOrgs().set(orgId, {
      gid: orgId,
      role: 'org_admin',
    } as any)

    const result = await store.deleteOrganization(orgId)

    expect(result.error).toBeInstanceOf(Error)
    expect(result.error?.message).toBe('Insufficient permissions')
    expect(mockFrom).not.toHaveBeenCalled()
  })
})

describe('organization role helpers', () => {
  it('checks RBAC org role hierarchy', async () => {
    const { isAdminRole, isSuperAdminRole, roleHasOrgRank } = await import('../src/stores/organization.ts')

    expect(isAdminRole('org_admin')).toBe(true)
    expect(isAdminRole('org_super_admin')).toBe(true)
    expect(isAdminRole('org_member')).toBe(false)

    expect(isSuperAdminRole('org_super_admin')).toBe(true)
    expect(isSuperAdminRole('owner')).toBe(true)
    expect(isSuperAdminRole('org_admin')).toBe(false)

    expect(roleHasOrgRank('org_super_admin', 'org_admin')).toBe(true)
    expect(roleHasOrgRank('org_billing_admin', 'org_admin')).toBe(false)
  })

  it.concurrent('detects pending invites from is_invite before role text', async () => {
    const { isPendingOrganizationInvite } = await import('../src/stores/organization.ts')

    expect(isPendingOrganizationInvite({ role: 'org_member', is_invite: true } as any)).toBe(true)
    expect(isPendingOrganizationInvite({ role: 'invite_admin', is_invite: false } as any)).toBe(false)
    expect(isPendingOrganizationInvite({ role: 'invite_admin' } as any)).toBe(true)
    expect(isPendingOrganizationInvite({ role: 'org_admin' } as any)).toBe(false)
  })
})

describe('organization store refreshOrganizationLogos', () => {
  it('updates the current org logo without retriggering the dashboard refresh watcher', async () => {
    mockCreateSignedImageUrl.mockResolvedValueOnce('https://signed.example.com/org-logo.png')

    const { useOrganizationStore } = await import('../src/stores/organization.ts')
    const store = useOrganizationStore()
    const currentOrganization = {
      'gid': 'org-refresh',
      'created_by': 'owner-123',
      'role': 'org_super_admin',
      'logo': 'https://signed.example.com/old-org-logo.png',
      'logo_storage_path': 'org/org-refresh/logo/current.png',
      'name': 'Refresh Org',
      'password_policy_config': null,
      'enforcing_2fa': false,
      '2fa_has_access': true,
      'password_has_access': true,
      'paying': true,
      'trial_left': 0,
      'can_use_more': true,
    } as any

    store.getAllOrgs().set(currentOrganization.gid, { ...currentOrganization })
    store.currentOrganization = currentOrganization
    await Promise.resolve()
    await Promise.resolve()
    mockUpdateDashboard.mockClear()

    const currentOrganizationRef = store.currentOrganization
    await store.refreshOrganizationLogos()

    expect(store.currentOrganization).toBe(currentOrganizationRef)
    expect(store.currentOrganization?.logo).toBe('https://signed.example.com/org-logo.png')
    expect(store.currentOrganization?.logo_storage_path).toBe('org/org-refresh/logo/current.png')
    expect(mockUpdateDashboard).not.toHaveBeenCalled()
  })
})

describe('organization store request fan-out', () => {
  const orgId = 'org-fanout'
  const baseOrganization = {
    'gid': orgId,
    'created_by': 'owner-fanout',
    'role': 'org_super_admin',
    'is_invite': false,
    'app_count': 2,
    'logo': null,
    'name': 'Fan-out organization',
    'password_policy_config': null,
    'enforcing_2fa': false,
    '2fa_has_access': true,
    'password_has_access': true,
    'paying': true,
    'trial_left': 0,
    'can_use_more': true,
  }
  const appRows = [
    { app_id: 'com.example.fanout-a', name: 'A', owner_org: orgId, need_onboarding: false, icon_url: null, onboarding: {} },
    { app_id: 'com.example.fanout-b', name: 'B', owner_org: orgId, need_onboarding: true, icon_url: null, onboarding: {} },
  ]

  beforeEach(() => {
    vi.clearAllMocks()
    mockIn.mockReset().mockResolvedValue({ data: [], error: null })
    mockRpc.mockReset()
    mainStore.auth = { id: 'auth-user-123' }
    mainStore.user = { id: 'user-123' }
    vi.stubGlobal('localStorage', { getItem: vi.fn(), setItem: vi.fn(), removeItem: vi.fn() })
  })

  async function flushWatchers() {
    for (let turn = 0; turn < 6; turn++) {
      await Promise.resolve()
      await nextTick()
    }
  }

  it('only counts confirmed memberships from the latest list for this session, before apps arrive', async () => {
    const { useOrganizationStore } = await import('../src/stores/organization.ts')
    const store = useOrganizationStore(createPinia())
    mainStore.user = mainStore.auth
    mainStore.authGeneration = 1
    const second = { ...baseOrganization, gid: 'org-second' }
    const both = { data: [baseOrganization, second], error: null }
    mockRpc.mockResolvedValue(both)
    mockIn.mockReturnValue(new Promise(() => {}))
    expect(store.hasMultipleCurrentMemberships()).toBe(false)
    await store.fetchOrganizations()
    expect(store.appsCatalogLoading).toBe(true)
    expect(store.hasMultipleCurrentMemberships()).toBe(true)

    mockRpc.mockResolvedValueOnce({ data: [baseOrganization, { ...second, is_invite: true }], error: null })
    const refresh = store.fetchOrganizations()
    expect(store.hasMultipleCurrentMemberships()).toBe(false)
    await refresh
    expect(store.hasMultipleCurrentMemberships()).toBe(false)

    const oldSession = store.fetchOrganizations()
    // A replacement session can have the same user ID.
    mainStore.authGeneration++
    await oldSession
    expect(store.hasMultipleCurrentMemberships()).toBe(false)
    await store.fetchOrganizations()
    expect(store.hasMultipleCurrentMemberships()).toBe(true)
    mainStore.user = { id: 'previous-user' }
    expect(store.hasMultipleCurrentMemberships()).toBe(false)
    mainStore.user = mainStore.auth
    store.evictOrganization(second.gid)
    expect(store.hasMultipleCurrentMemberships()).toBe(false)
  })

  it('refreshes the dashboard on an organization switch, not when a refetch replaces the same organization', async () => {
    mockRpc.mockResolvedValue({ data: [{ ...baseOrganization }], error: null })
    mockIn.mockResolvedValueOnce({ data: appRows, error: null })
    const { useOrganizationStore } = await import('../src/stores/organization.ts')
    const store = useOrganizationStore(createPinia())
    await store.fetchOrganizations({ loadImages: false })
    await flushWatchers()
    expect(mockUpdateDashboard).toHaveBeenCalledOnce()

    // A settings save refetches the list: a new object for the same organization.
    mockRpc.mockResolvedValue({ data: [{ ...baseOrganization, name: 'Renamed' }], error: null })
    await store.fetchOrganizations({ loadImages: false })
    await flushWatchers()
    expect(store.currentOrganization?.name).toBe('Renamed')
    expect(mockUpdateDashboard).toHaveBeenCalledOnce()
    // Derived state still follows the replaced object.
    mockRpc.mockResolvedValue({ data: [{ ...baseOrganization, paying: false, can_use_more: false }], error: null })
    await store.fetchOrganizations({ loadImages: false })
    await flushWatchers()
    expect(store.currentOrganizationFailed).toBe(true)
    expect(mockUpdateDashboard).toHaveBeenCalledOnce()
  })

  it('serves the app catalog from the store until the organization list reports another app count', async () => {
    mockRpc.mockResolvedValue({ data: [{ ...baseOrganization }], error: null })
    mockIn.mockResolvedValueOnce({ data: appRows, error: null })
    const { useOrganizationStore } = await import('../src/stores/organization.ts')
    const store = useOrganizationStore(createPinia())
    await store.fetchOrganizations({ loadImages: false })
    await store.awaitInitialLoad()
    await vi.waitFor(() => expect(store.getFreshOrgApps(orgId)?.map(app => app.app_id)).toEqual(['com.example.fanout-a', 'com.example.fanout-b']))
    expect(store.getFreshOrgApps(orgId, -1)).toBeUndefined()
    expect(mockIn).toHaveBeenCalledTimes(1)

    // Same count: the catalog is not reloaded.
    await store.fetchOrganizations({ loadImages: false })
    expect(mockIn).toHaveBeenCalledTimes(1)

    // An app was deleted elsewhere: the store stops vouching and reloads once.
    mockRpc.mockResolvedValue({ data: [{ ...baseOrganization, app_count: 1 }], error: null })
    mockIn.mockResolvedValueOnce({ data: [appRows[0]], error: null })
    await store.fetchOrganizations({ loadImages: false })
    await vi.waitFor(() => expect(store.getFreshOrgApps(orgId)?.map(app => app.app_id)).toEqual(['com.example.fanout-a']))
    expect(mockIn).toHaveBeenCalledTimes(2)
  })
})

describe('organization store fetchOrganizations', () => {
  it('loads many app icons without invalidating the entire app catalog for every icon', async () => {
    vi.stubGlobal('localStorage', {
      getItem: vi.fn(),
      setItem: vi.fn(),
      removeItem: vi.fn(),
    })
    const orgId = 'org-many-app-icons'
    const organization = {
      'gid': orgId,
      'role': 'org_super_admin',
      'is_invite': false,
      'app_count': 1000,
      'created_by': 'owner-many-app-icons',
      'name': 'Many app icons',
      'logo': null,
      'password_policy_config': null,
      'enforcing_2fa': false,
      '2fa_has_access': true,
      'password_has_access': true,
      'paying': true,
    }
    mockRpc.mockResolvedValueOnce({ data: [organization], error: null })
    mockIn.mockResolvedValueOnce({
      data: Array.from({ length: 1000 }, (_, index) => ({
        app_id: `com.example.icons${index}`,
        name: `Icon app ${index}`,
        owner_org: orgId,
        need_onboarding: false,
        icon_url: `icon-${index}.png`,
      })),
      error: null,
    })
    let releaseIcons!: () => void
    const pendingIcons = new Promise<void>((resolve) => {
      releaseIcons = resolve
    })
    mockCreateSignedImageUrl.mockImplementation(async (path: string) => {
      await pendingIcons
      return `https://example.com/${path}`
    })

    const { useOrganizationStore } = await import('../src/stores/organization.ts')
    const store = useOrganizationStore(createPinia())
    await store.fetchOrganizations()
    await store.awaitInitialLoad()
    const catalog = store.getAppsByOrgId(orgId)
    const onCatalogChange = vi.fn()
    const stopWatching = watch(() => store.getAppsByOrgId(orgId), onCatalogChange)
    releaseIcons()
    await vi.waitFor(() => {
      expect(store.getAppByAppId('com.example.icons999')?.icon_url).toBe('https://example.com/icon-999.png')
    })
    await nextTick()
    stopWatching()
    mockCreateSignedImageUrl.mockReset()

    expect(store.getAppsByOrgId(orgId) === catalog).toBe(true)
    expect(onCatalogChange).not.toHaveBeenCalled()
    expect(catalog.every(app => app.icon_url_loading === false)).toBe(true)
    expect(catalog.find(app => app.app_id === 'com.example.icons999')?.icon_url).toBe('https://example.com/icon-999.png')

    mockResetDashboardApps.mockClear()
    store.currentOrganization = undefined
    await nextTick()
    expect(mockResetDashboardApps).toHaveBeenCalledOnce()
  })

  it.concurrent('fetches organizations with the auth session when the public profile is unavailable', async () => {
    mainStore.user = undefined
    mockCreateSignedImageUrl.mockResolvedValueOnce('')
    mockRpc.mockResolvedValueOnce({
      data: [{
        'gid': 'org-auth-fallback',
        'role': 'org_super_admin',
        'app_count': 0,
        'created_by': 'owner-123',
        'name': 'Auth Fallback Org',
        'logo': null,
        'password_policy_config': null,
        'enforcing_2fa': false,
        '2fa_has_access': true,
        'password_has_access': true,
        'paying': true,
        'trial_left': 0,
        'can_use_more': true,
      }],
      error: null,
    })

    const { useOrganizationStore } = await import('../src/stores/organization.ts')
    const store = useOrganizationStore(createPinia())

    await store.fetchOrganizations()

    expect(mockRpc).toHaveBeenCalledWith('get_orgs_v7')
    expect(store.organizations).toHaveLength(1)
    expect(store.currentOrganization?.gid).toBe('org-auth-fallback')
  })

  it('falls back when the selected organization disappears during refresh', async () => {
    const organizationA = {
      'gid': 'org-a',
      'role': 'org_super_admin',
      'app_count': 1,
      'created_by': 'owner-123',
      'name': 'Organization A',
      'logo': null,
      'password_policy_config': null,
      'enforcing_2fa': false,
      '2fa_has_access': true,
      'password_has_access': true,
      'paying': true,
      'trial_left': 0,
      'can_use_more': true,
    }
    const organizationB = {
      ...organizationA,
      gid: 'org-b',
      name: 'Organization B',
    }
    mockRpc
      .mockResolvedValueOnce({ data: [organizationA], error: null })
      .mockResolvedValueOnce({ data: [organizationB], error: null })

    const { useOrganizationStore } = await import('../src/stores/organization.ts')
    const store = useOrganizationStore(createPinia())

    await store.fetchOrganizations()
    expect(store.currentOrganization?.gid).toBe('org-a')

    await store.fetchOrganizations()

    expect(store.organizations.map(org => org.gid)).toEqual(['org-b'])
    expect(store.currentOrganization?.gid).toBe('org-b')
  })
})

describe('organization store onboarding refresh', () => {
  const orgId = 'org-onboarding-refresh'
  const mockAppIn = vi.fn()

  beforeEach(() => {
    vi.clearAllMocks()
    mockIn.mockReset().mockResolvedValue({ data: [], error: null })
    mockRpc.mockReset()
    mockAppIn.mockReset()
    mainStore.auth = { id: 'auth-user-123' }
    mainStore.user = { id: 'user-123' }
    vi.stubGlobal('localStorage', {
      getItem: vi.fn(), setItem: vi.fn(), removeItem: vi.fn(),
    })
  })

  async function loadStore(count = 4) {
    const rows = Array.from({ length: count }, (_, index) => ({
      app_id: `com.example.refresh-${index}`,
      owner_org: orgId,
      name: `Refresh app ${index}`,
      icon_url: null,
      need_onboarding: false,
      onboarding: { features: { ota: { succeeded_at: '2026-10-01T00:00:00.000Z' } } },
    }))
    mockRpc.mockResolvedValueOnce({ data: [{ gid: orgId, role: 'org_super_admin', is_invite: false, app_count: count, name: 'Refresh organization', logo: null }], error: null })
    mockIn.mockResolvedValueOnce({ data: rows, error: null })
    const { useOrganizationStore } = await import('../src/stores/organization.ts')
    const store = useOrganizationStore(createPinia())
    await store.fetchOrganizations({ loadImages: false })
    await store.awaitInitialLoad()
    mockIn.mockClear()
    return { store, rows }
  }

  it('narrows periodic reads and does not republish unchanged app data', async () => {
    const { store, rows } = await loadStore()
    const firstId = 'com.example.refresh-0'
    const other = store.getAppByAppId('com.example.refresh-1')
    const row = { ...rows[0], app_id: firstId, onboarding: { cicd: { marked_done_at: '2026-11-06T12:00:00.000Z' } } }
    mockIn.mockReturnValue({ in: mockAppIn })
    mockAppIn.mockResolvedValue({ data: [row], error: null })
    await store.refreshAppsOnboarding(orgId, { appIds: [firstId] })
    expect(mockAppIn).toHaveBeenCalledWith('app_id', [firstId])
    expect(store.getAppByAppId(firstId)?.onboarding).toEqual(row.onboarding)
    expect(store.getAppByAppId('com.example.refresh-1')).toBe(other)
    const catalog = store.getAppsByOrgId(orgId)
    const current = store.getAppByAppId(firstId)
    await store.refreshAppsOnboarding(orgId, { appIds: [firstId] })
    expect(store.getAppsByOrgId(orgId)).toBe(catalog)
    expect(store.getAppByAppId(firstId)).toBe(current)
  })

  it('keeps unscoped refreshes complete and publishes a large batch once', async () => {
    const { store, rows } = await loadStore(1000)
    mockIn.mockResolvedValueOnce({ data: rows.map(row => ({ ...row, need_onboarding: true })), error: null })
    const onCatalogChange = vi.fn()
    const stop = watch(() => store.getAppsByOrgId(orgId), onCatalogChange, { flush: 'sync' })
    await store.refreshAppsOnboarding(orgId)
    stop()
    expect(mockIn).toHaveBeenCalledWith('owner_org', [orgId])
    expect(mockAppIn).not.toHaveBeenCalled()
    expect(store.getAppsByOrgId(orgId).every(app => app.need_onboarding)).toBe(true)
    expect(onCatalogChange).toHaveBeenCalledOnce()
  })

  it('preserves newer narrow reads and local writes without discarding other app results', async () => {
    const { store, rows } = await loadStore()
    const { createDeferredPromise } = await import('../src/utils/promise.ts')
    const fullRows = rows.map(row => ({ ...row, onboarding: { cicd: { marked_done_at: 'older-response' } } }))
    const full = createDeferredPromise<{ data: typeof fullRows, error: null }>()
    mockIn.mockReturnValueOnce(full.promise)
    const pending = store.refreshAppsOnboarding(orgId)
    mockIn.mockReturnValueOnce({ in: mockAppIn })
    const firstId = 'com.example.refresh-0'
    mockAppIn.mockResolvedValueOnce({ data: [{ ...rows[0], app_id: firstId, onboarding: { cicd: { marked_done_at: 'newer-response' } } }], error: null })
    await store.refreshAppsOnboarding(orgId, { appIds: [firstId] })
    store.updateAppOnboarding('com.example.refresh-2', { cicd: { marked_done_at: 'local-write' } })
    full.resolve({ data: fullRows, error: null })
    await pending
    expect(store.getAppByAppId(firstId)?.onboarding).toEqual({ cicd: { marked_done_at: 'newer-response' } })
    expect(store.getAppByAppId('com.example.refresh-1')?.onboarding).toEqual({ cicd: { marked_done_at: 'older-response' } })
    expect(store.getAppByAppId('com.example.refresh-2')?.onboarding).toEqual({ cicd: { marked_done_at: 'local-write' } })
  })
})

describe('organization store eviction and fallback selection', () => {
  it('clears evicted organization app indexes while preserving other organizations', async () => {
    const evictedOrgId = 'org-evicted'
    const keptOrgId = 'org-kept'
    mockRpc.mockResolvedValueOnce({
      data: [
        { gid: evictedOrgId, created_by: 'owner-evicted', role: 'org_super_admin', is_invite: false, app_count: 1, name: 'Evicted Org', logo: null },
        { gid: keptOrgId, created_by: 'owner-kept', role: 'org_member', is_invite: false, app_count: 1, name: 'Kept Org', logo: null },
      ],
      error: null,
    })
    mockIn.mockResolvedValueOnce({
      data: [
        { app_id: 'com.example.evicted', name: 'Evicted App', owner_org: evictedOrgId, need_onboarding: false, icon_url: null, onboarding: {} },
        { app_id: 'com.example.kept', name: 'Kept App', owner_org: keptOrgId, need_onboarding: false, icon_url: null, onboarding: {} },
      ],
      error: null,
    })

    const { useOrganizationStore } = await import('../src/stores/organization.ts')
    const store = useOrganizationStore(createPinia())
    await store.fetchOrganizations({ loadImages: false })
    await store.awaitInitialLoad()

    expect(store.getOrgByAppId('com.example.evicted')?.gid).toBe(evictedOrgId)
    expect(store.hasPermissionsInRole('org_super_admin', [], undefined, 'com.example.evicted')).toBe(true)

    store.evictOrganization(evictedOrgId)
    await nextTick()

    expect(store.getAllOrgs().has(evictedOrgId)).toBe(false)
    expect(store.getOrgByAppId('com.example.evicted')).toBeUndefined()
    expect(store.getAppByAppId('com.example.evicted')).toBeUndefined()
    expect(store.getAppsByOrgId(evictedOrgId)).toEqual([])
    expect(store.hasPermissionsInRole('org_super_admin', [], undefined, 'com.example.evicted')).toBe(false)

    expect(store.getOrgByAppId('com.example.kept')?.gid).toBe(keptOrgId)
    expect(store.getAppByAppId('com.example.kept')?.app_id).toBe('com.example.kept')
    expect(store.getAppsByOrgId(keptOrgId).map(app => app.app_id)).toEqual(['com.example.kept'])
    expect(store.currentOrganization?.gid).toBe(keptOrgId)
  })

  it('skips pending invitations in setCurrentOrganizationToFirst and clears currentOrganization when none are selectable', async () => {
    const { useOrganizationStore } = await import('../src/stores/organization.ts')
    const store = useOrganizationStore(createPinia())
    const pendingInvite = {
      gid: 'org-invite',
      created_by: 'owner-invite',
      role: 'invite_admin',
      is_invite: true,
      name: 'Pending Invite',
    } as any
    const joinedOrg = {
      gid: 'org-joined',
      created_by: 'owner-joined',
      role: 'org_member',
      is_invite: false,
      name: 'Joined Org',
    } as any

    store.getAllOrgs().set(pendingInvite.gid, pendingInvite)
    store.getAllOrgs().set(joinedOrg.gid, joinedOrg)

    store.setCurrentOrganizationToFirst()
    expect(store.currentOrganization?.gid).toBe(joinedOrg.gid)

    store.evictOrganization(joinedOrg.gid)
    expect(store.currentOrganization).toBeUndefined()
    expect(store.getAllOrgs().has(pendingInvite.gid)).toBe(true)
  })

  it('does not restore an evicted organization when an in-flight app catalog load resolves later', async () => {
    const evictedOrgId = 'org-evicted-inflight'
    const keptOrgId = 'org-kept-inflight'
    const { createDeferredPromise } = await import('../src/utils/promise.ts')
    const catalogLoad = createDeferredPromise<{ data: Array<Record<string, unknown>>, error: null }>()

    mockRpc.mockResolvedValueOnce({
      data: [
        { gid: evictedOrgId, created_by: 'owner-evicted', role: 'org_super_admin', is_invite: false, app_count: 1, name: 'Evicted Org', logo: null },
        { gid: keptOrgId, created_by: 'owner-kept', role: 'org_member', is_invite: false, app_count: 1, name: 'Kept Org', logo: null },
      ],
      error: null,
    })
    mockIn.mockReturnValueOnce(catalogLoad.promise)

    const { useOrganizationStore } = await import('../src/stores/organization.ts')
    const store = useOrganizationStore(createPinia())
    await store.fetchOrganizations({ loadImages: false })

    // Evict while the initial app catalog query is still pending.
    store.evictOrganization(evictedOrgId)

    catalogLoad.resolve({
      data: [
        { app_id: 'com.example.evicted-inflight', name: 'Evicted App', owner_org: evictedOrgId, need_onboarding: false, icon_url: null, onboarding: {} },
        { app_id: 'com.example.kept-inflight', name: 'Kept App', owner_org: keptOrgId, need_onboarding: false, icon_url: null, onboarding: {} },
      ],
      error: null,
    })
    await store.awaitInitialLoad()

    expect(store.getOrgByAppId('com.example.evicted-inflight')).toBeUndefined()
    expect(store.getAppByAppId('com.example.evicted-inflight')).toBeUndefined()
    expect(store.getAppsByOrgId(evictedOrgId)).toEqual([])
    expect(store.getFreshOrgApps(evictedOrgId)).toBeUndefined()

    expect(store.getOrgByAppId('com.example.kept-inflight')?.gid).toBe(keptOrgId)
    expect(store.getAppByAppId('com.example.kept-inflight')?.app_id).toBe('com.example.kept-inflight')
    expect(store.getAppsByOrgId(keptOrgId).map(app => app.app_id)).toEqual(['com.example.kept-inflight'])
  })

  it('discards an in-flight fetchOrganizations response started before eviction', async () => {
    const evictedOrgId = 'org-evicted-during-fetch'
    const keptOrgId = 'org-kept-during-fetch'
    const { createDeferredPromise } = await import('../src/utils/promise.ts')
    const staleListFetch = createDeferredPromise<{ data: Array<Record<string, unknown>>, error: null }>()

    mockRpc.mockResolvedValueOnce({
      data: [
        { gid: evictedOrgId, created_by: 'owner-evicted', role: 'org_super_admin', is_invite: false, app_count: 1, name: 'Evicted Org', logo: null },
        { gid: keptOrgId, created_by: 'owner-kept', role: 'org_member', is_invite: false, app_count: 1, name: 'Kept Org', logo: null },
      ],
      error: null,
    })
    mockIn.mockResolvedValueOnce({
      data: [
        { app_id: 'com.example.evicted-list', name: 'Evicted App', owner_org: evictedOrgId, need_onboarding: false, icon_url: null, onboarding: {} },
        { app_id: 'com.example.kept-list', name: 'Kept App', owner_org: keptOrgId, need_onboarding: false, icon_url: null, onboarding: {} },
      ],
      error: null,
    })

    const { useOrganizationStore } = await import('../src/stores/organization.ts')
    const store = useOrganizationStore(createPinia())
    await store.fetchOrganizations({ loadImages: false })
    await store.awaitInitialLoad()
    mockIn.mockClear()

    // Start a slower organization-list refresh, then evict while it is still pending.
    mockRpc.mockReturnValueOnce(staleListFetch.promise)
    const pendingRefresh = store.fetchOrganizations({ loadImages: false })
    store.evictOrganization(evictedOrgId)

    // The slow response still includes the evicted organization.
    staleListFetch.resolve({
      data: [
        { gid: evictedOrgId, created_by: 'owner-evicted', role: 'org_super_admin', is_invite: false, app_count: 1, name: 'Evicted Org', logo: null },
        { gid: keptOrgId, created_by: 'owner-kept', role: 'org_member', is_invite: false, app_count: 1, name: 'Kept Org', logo: null },
      ],
      error: null,
    })
    await pendingRefresh

    expect(store.getAllOrgs().has(evictedOrgId)).toBe(false)
    expect(store.getOrgByAppId('com.example.evicted-list')).toBeUndefined()
    expect(store.getAllOrgs().has(keptOrgId)).toBe(true)
    expect(store.currentOrganization?.gid).toBe(keptOrgId)
    expect(mockIn).not.toHaveBeenCalled()
  })

  it('tracks explicit org switches separately from automatic fallback selection', async () => {
    const { useOrganizationStore } = await import('../src/stores/organization.ts')
    const store = useOrganizationStore(createPinia())
    const orgA = { gid: 'org-a', created_by: 'owner-a', role: 'owner', is_invite: false, name: 'Org A' } as any
    const orgB = { gid: 'org-b', created_by: 'owner-b', role: 'org_member', is_invite: false, name: 'Org B' } as any

    store.getAllOrgs().set(orgA.gid, orgA)
    store.getAllOrgs().set(orgB.gid, orgB)

    const initialVersion = store.selectionVersion
    store.setCurrentOrganizationToFirst()
    expect(store.currentOrganization?.gid).toBe(orgA.gid)
    expect(store.selectionVersion).toBe(initialVersion)

    store.setCurrentOrganization(orgB.gid)
    expect(store.currentOrganization?.gid).toBe(orgB.gid)
    expect(store.selectionVersion).toBe(initialVersion + 1)
    expect(store.lastSelectedOrgId).toBe(orgB.gid)

    store.setCurrentOrganizationToMain()
    expect(store.currentOrganization?.gid).toBe(orgA.gid)
    expect(store.selectionVersion).toBe(initialVersion + 1)
  })

  it('applies the first concurrent fetchOrganizations response while a second is pending and ignores out-of-order older responses', async () => {
    const { createDeferredPromise } = await import('../src/utils/promise.ts')
    const firstFetch = createDeferredPromise<{ data: Array<Record<string, unknown>>, error: null }>()
    const secondFetch = createDeferredPromise<{ data: Array<Record<string, unknown>> | null, error: Error | null }>()

    mockRpc
      .mockReturnValueOnce(firstFetch.promise)
      .mockReturnValueOnce(secondFetch.promise)
    mockIn.mockResolvedValue({ data: [], error: null })

    const { useOrganizationStore } = await import('../src/stores/organization.ts')
    const store = useOrganizationStore(createPinia())

    const firstPending = store.fetchOrganizations({ loadImages: false })
    const secondPending = store.fetchOrganizations({ loadImages: false })

    // First response arrives while the second is still in flight -> must populate store immediately.
    firstFetch.resolve({
      data: [{ gid: 'org-first', created_by: 'owner-first', role: 'org_admin', is_invite: false, app_count: 0, name: 'First Org', logo: null }],
      error: null,
    })
    await firstPending
    expect(store.getAllOrgs().has('org-first')).toBe(true)

    // Even if the second request fails, the initialized state from the first response remains intact.
    secondFetch.resolve({ data: null, error: new Error('network failed') })
    await expect(secondPending).rejects.toThrow('network failed')
    expect(store.getAllOrgs().has('org-first')).toBe(true)

    // Out-of-order: a slower older request resolving after a newer request must not overwrite newer data.
    const olderFetch = createDeferredPromise<{ data: Array<Record<string, unknown>>, error: null }>()
    const newerFetch = createDeferredPromise<{ data: Array<Record<string, unknown>>, error: null }>()
    mockRpc
      .mockReturnValueOnce(olderFetch.promise)
      .mockReturnValueOnce(newerFetch.promise)

    const olderPending = store.fetchOrganizations({ loadImages: false })
    const newerPending = store.fetchOrganizations({ loadImages: false })

    newerFetch.resolve({
      data: [{ gid: 'org-newer', created_by: 'owner-newer', role: 'org_super_admin', is_invite: false, app_count: 0, name: 'Newer Org', logo: null }],
      error: null,
    })
    await newerPending
    expect(store.getAllOrgs().has('org-newer')).toBe(true)

    olderFetch.resolve({
      data: [{ gid: 'org-older', created_by: 'owner-older', role: 'org_member', is_invite: false, app_count: 0, name: 'Older Org', logo: null }],
      error: null,
    })
    await olderPending
    expect(store.getAllOrgs().has('org-newer')).toBe(true)
    expect(store.getAllOrgs().has('org-older')).toBe(false)
  })

  it('does not restore an evicted organization when refreshOrganizationLogos finishes after eviction', async () => {
    const { createDeferredPromise } = await import('../src/utils/promise.ts')
    const logoSign = createDeferredPromise<string>()
    mockCreateSignedImageUrl.mockReturnValueOnce(logoSign.promise)

    const { useOrganizationStore } = await import('../src/stores/organization.ts')
    const store = useOrganizationStore(createPinia())
    const evictedOrg = {
      gid: 'org-logo-evicted',
      created_by: 'owner-evicted',
      role: 'org_super_admin',
      is_invite: false,
      logo: 'https://signed.example.com/old.png',
      logo_storage_path: 'org/org-logo-evicted/logo/current.png',
      name: 'Evicted Logo Org',
    } as any
    const keptOrg = {
      gid: 'org-logo-kept',
      created_by: 'owner-kept',
      role: 'org_member',
      is_invite: false,
      logo: null,
      logo_storage_path: null,
      name: 'Kept Logo Org',
    } as any

    store.getAllOrgs().set(evictedOrg.gid, evictedOrg)
    store.getAllOrgs().set(keptOrg.gid, keptOrg)
    store.currentOrganization = evictedOrg

    const pendingRefresh = store.refreshOrganizationLogos()
    store.evictOrganization(evictedOrg.gid)

    logoSign.resolve('https://signed.example.com/refreshed.png')
    await pendingRefresh

    expect(store.getAllOrgs().has(evictedOrg.gid)).toBe(false)
    expect(store.getAllOrgs().has(keptOrg.gid)).toBe(true)
    expect(store.currentOrganization?.gid).toBe(keptOrg.gid)
  })

  it('restarts dashboard load on auth identity change even when selected org ID is unchanged', async () => {
    const { useOrganizationStore } = await import('../src/stores/organization.ts')
    const store = useOrganizationStore(createPinia())
    const org = {
      gid: 'org-shared',
      created_by: 'owner-1',
      role: 'org_member',
      is_invite: false,
      name: 'Shared Org',
    } as any

    const countSharedCalls = () => mockUpdateDashboard.mock.calls.filter(([orgId]) => orgId === 'org-shared').length

    try {
      // Setting auth before an organization is selected must not wipe the persisted org ID.
      mainStore.auth = undefined
      await nextTick()
      mainStore.auth = { id: 'auth-user-initial' }
      await nextTick()
      expect(localStorage.removeItem).not.toHaveBeenCalled()

      store.getAllOrgs().set(org.gid, org)
      store.currentOrganization = org
      await nextTick()
      expect(countSharedCalls()).toBe(1)

      // Switch authenticated user without changing the selected organization ID.
      mainStore.auth = { id: 'auth-user-456' }
      await nextTick()
      expect(countSharedCalls()).toBe(2)

      // Clearing auth (logout) must not fire an unauthenticated dashboard request.
      mainStore.auth = undefined
      await nextTick()
      expect(countSharedCalls()).toBe(2)
    }
    finally {
      store.$dispose()
    }
  })

  it('recovers awaitInitialLoad and increments appsCatalogVersion via retryAppsCatalogLoad after catalog failure', async () => {
    mockRpc.mockResolvedValueOnce({
      data: [{
        gid: 'org-retry',
        name: 'Retry Org',
        created_by: 'owner-1',
        role: 'owner',
        is_invite: false,
        app_count: 1,
      }],
      error: null,
    })
    mockIn
      .mockRejectedValueOnce(new Error('catalog timeout'))
      .mockResolvedValueOnce({
        data: [{ app_id: 'com.retry.app', name: 'Retry App', owner_org: 'org-retry', need_onboarding: false, icon_url: null, onboarding: {} }],
        error: null,
      })

    const { useOrganizationStore } = await import('../src/stores/organization.ts')
    const store = useOrganizationStore(createPinia())
    let initialWaitSettled = false
    const initialWait = store.awaitInitialLoad().then(() => {
      initialWaitSettled = true
    })
    await store.fetchOrganizations()

    await Promise.resolve()
    expect(initialWaitSettled).toBe(false)
    expect(store.appsCatalogError).toBe('catalog timeout')
    expect(store.appsCatalogLoading).toBe(false)
    expect(store.appsCatalogVersion).toBe(0)

    await store.retryAppsCatalogLoad()
    await initialWait
    expect(initialWaitSettled).toBe(true)
    expect(store.appsCatalogError).toBeNull()
    expect(store.appsCatalogLoading).toBe(false)
    expect(store.appsCatalogVersion).toBe(1)
    expect(store.getOrgByAppId('com.retry.app')?.gid).toBe('org-retry')
  })

  it('derives currentRole from the selected organization even when two orgs share created_by', async () => {
    const orgA: any = {
      gid: 'org-shared-creator-a',
      name: 'Org A',
      created_by: 'same-creator-uid',
      role: 'org_member',
      is_invite: false,
      paying: true,
      trial_left: 0,
      can_use_more: true,
      enforcing_2fa: false,
      password_policy_config: null,
    }
    const orgB: any = {
      gid: 'org-shared-creator-b',
      name: 'Org B',
      created_by: 'same-creator-uid',
      role: 'org_admin',
      is_invite: false,
      paying: true,
      trial_left: 0,
      can_use_more: true,
      enforcing_2fa: false,
      password_policy_config: null,
    }

    vi.stubGlobal('localStorage', { getItem: vi.fn(), setItem: vi.fn(), removeItem: vi.fn() })
    const { useOrganizationStore } = await import('../src/stores/organization.ts')
    const store = useOrganizationStore(createPinia())
    try {
      store.getAllOrgs().set(orgA.gid, orgA)
      store.getAllOrgs().set(orgB.gid, orgB)

      store.currentOrganization = orgA
      await nextTick()
      expect(store.currentRole).toBe('org_member')

      store.currentOrganization = orgB
      await nextTick()
      expect(store.currentRole).toBe('org_admin')
    }
    finally {
      store.$dispose()
      vi.unstubAllGlobals()
    }
  })

  it('preserves an app upserted while an earlier catalog fetch is still in flight', async () => {
    let resolveCatalog!: (value: { data: any[], error: null }) => void
    const catalogPromise = new Promise<{ data: any[], error: null }>((resolve) => {
      resolveCatalog = resolve
    })
    mockIn.mockReturnValueOnce(catalogPromise)
    mockRpc.mockResolvedValueOnce({
      data: [{
        gid: 'org-fresh-1',
        name: 'Fresh Org',
        role: 'org_super_admin',
        is_invite: false,
        app_count: 1,
        paying: false,
        trial_left: 14,
        can_use_more: true,
        enforcing_2fa: false,
        password_policy_config: null,
      }],
      error: null,
    })

    vi.stubGlobal('localStorage', { getItem: vi.fn(), setItem: vi.fn(), removeItem: vi.fn() })
    const { useOrganizationStore } = await import('../src/stores/organization.ts')
    const store = useOrganizationStore(createPinia())
    try {
      await store.fetchOrganizations({ loadImages: false })

      // App POST finishes and indexes the app before the in-flight catalog snapshot resolves.
      store.upsertOrganizationApp({
        app_id: 'com.acme.newapp',
        owner_org: 'org-fresh-1',
        name: 'New App',
        icon_url: null,
        need_onboarding: true,
        onboarding: undefined,
      })
      expect(store.getAppByAppId('com.acme.newapp')?.name).toBe('New App')

      // Refreshed onboarding fields while the catalog request is in flight must survive the merge.
      mockIn.mockResolvedValueOnce({
        data: [{
          app_id: 'com.acme.newapp',
          need_onboarding: false,
          onboarding: { completed: true },
        }],
        error: null,
      })
      await store.refreshAppsOnboarding('org-fresh-1')
      expect(store.getAppByAppId('com.acme.newapp')?.need_onboarding).toBe(false)

      // An unrelated external app_count increase on the live org must not be certified by the older snapshot.
      const liveOrg = store.getAllOrgs().get('org-fresh-1')!
      store.getAllOrgs().set('org-fresh-1', { ...liveOrg, app_count: 3 })

      // Stale catalog response arrives containing an older app without the newly created one.
      resolveCatalog({
        data: [{
          app_id: 'com.acme.older',
          owner_org: 'org-fresh-1',
          name: 'Older App',
          icon_url: null,
          need_onboarding: false,
          onboarding: null,
        }],
        error: null,
      })
      await store.awaitInitialLoad()

      expect(store.getAppByAppId('com.acme.older')?.name).toBe('Older App')
      expect(store.getAppByAppId('com.acme.newapp')?.name).toBe('New App')
      expect(store.getAppByAppId('com.acme.newapp')?.need_onboarding).toBe(false)
      expect(store.getAppByAppId('com.acme.newapp')?.onboarding).toEqual({ completed: true })
      expect(store.getOrgByAppId('com.acme.newapp')?.gid).toBe('org-fresh-1')
      expect(store.getAppsByOrgId('org-fresh-1').map(a => a.app_id)).toEqual(['com.acme.newapp', 'com.acme.older'])
      // Catalog recorded 1 (request-time) + 1 (locally merged) = 2, so live app_count 3 invalidates cache freshness.
      expect(store.getFreshOrgApps('org-fresh-1')).toBeUndefined()
    }
    finally {
      store.$dispose()
      vi.unstubAllGlobals()
    }
  })
})
