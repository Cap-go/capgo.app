// @vitest-environment happy-dom

import { createPinia, defineStore, setActivePinia } from 'pinia'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { nextTick, ref } from 'vue'

const permissionCacheVersion = ref(0)
const checkPermissionsMock = vi.fn()
const mockOrgState = ref<{ gid: string, role: string } | undefined>({ gid: 'org-1', role: 'org_member' })
const mockRoleState = ref<string | null>('org_member')
const mockUserState = ref<{ id: string } | null>({ id: 'user-1' })

vi.mock('~/services/permissions', () => ({
  checkPermissions: (...args: unknown[]) => checkPermissionsMock(...args),
  permissionCacheVersion,
}))

vi.mock('~/stores/main', () => ({
  useMainStore: defineStore('settings-nav-test-main', () => ({
    user: mockUserState,
  })),
}))

vi.mock('~/stores/organization', () => ({
  useOrganizationStore: defineStore('settings-nav-test-org', () => ({
    currentOrganization: mockOrgState,
    currentRole: mockRoleState,
  })),
}))

const { useSettingsPermissionsStore } = await import('../src/stores/settingsPermissions')

async function flush() {
  for (let i = 0; i < 6; i++) {
    await Promise.resolve()
    await nextTick()
  }
}

describe('useSettingsPermissionsStore', () => {
  beforeEach(() => {
    checkPermissionsMock.mockReset().mockResolvedValue(false)
    setActivePinia(createPinia())
    permissionCacheVersion.value = 0
    mockOrgState.value = { gid: 'org-1', role: 'org_member' }
    mockRoleState.value = 'org_member'
    mockUserState.value = { id: 'user-1' }
  })

  it('refreshes shared permissions for the same org when the permission cache is invalidated or role changes', async () => {
    checkPermissionsMock.mockResolvedValue(false)
    const store = useSettingsPermissionsStore()
    await flush()

    expect(store.canReadBilling).toBe(false)
    expect(store.canReadAuditLogs).toBe(false)
    expect(store.canManageSecurity).toBe(false)

    // Role / binding change invalidates the permission cache for the same organization.
    checkPermissionsMock.mockResolvedValue(true)
    permissionCacheVersion.value += 1
    await flush()

    expect(store.canReadBilling).toBe(true)
    expect(store.canReadAuditLogs).toBe(true)
    expect(store.canManageSecurity).toBe(true)

    // Subsequent role downgrade on the same org also re-evaluates permissions.
    checkPermissionsMock.mockResolvedValue(false)
    mockOrgState.value = { gid: 'org-1', role: 'org_read_only' }
    mockRoleState.value = 'org_read_only'
    await flush()

    expect(store.canReadBilling).toBe(false)
    expect(store.canReadAuditLogs).toBe(false)
    expect(store.canManageSecurity).toBe(false)
    expect(store.resolvedOrgId).toBe('org-1')
  })

  it('clears previous organization grants immediately when switching to another organization', async () => {
    checkPermissionsMock.mockResolvedValue(true)
    const store = useSettingsPermissionsStore()
    await flush()

    expect(store.resolvedOrgId).toBe('org-1')
    expect(store.canReadAuditLogs).toBe(true)

    const resolvers: Array<(value: boolean) => void> = []
    checkPermissionsMock.mockImplementation(() => new Promise<boolean>((resolve) => { resolvers.push(resolve) }))
    mockOrgState.value = { gid: 'org-2', role: 'org_member' }
    await nextTick()

    expect(store.resolvedOrgId).toBeNull()
    expect(store.canReadAuditLogs).toBe(false)
    expect(store.canManageSecurity).toBe(false)
    expect(store.canReadBilling).toBe(false)

    for (const resolve of resolvers)
      resolve(false)
    await flush()
    expect(store.resolvedOrgId).toBe('org-2')
  })

  it('rechecks permissions when main.user becomes available after organizations load', async () => {
    mockUserState.value = null
    checkPermissionsMock.mockImplementation(async () => Boolean(mockUserState.value?.id))
    const store = useSettingsPermissionsStore()
    await flush()

    expect(store.canCreateApp).toBe(false)
    expect(store.canReadBilling).toBe(false)

    // User profile finishes loading after in-place sign-in.
    mockUserState.value = { id: 'user-2' }
    await flush()

    expect(store.canCreateApp).toBe(true)
    expect(store.canReadBilling).toBe(true)
    expect(store.canReadAuditLogs).toBe(true)
    expect(store.canManageSecurity).toBe(true)
  })
})
