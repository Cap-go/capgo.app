// @vitest-environment happy-dom

import type { App } from 'vue'
import { PiniaColada, useQueryCache } from '@pinia/colada'
import { createPinia } from 'pinia'
import { afterEach, assert, beforeEach, describe, expect, it, vi } from 'vitest'
import { computed, createApp, nextTick, reactive, ref, watch } from 'vue'
import { createI18n } from 'vue-i18n'
import AppSetting from '../src/components/dashboard/AppSetting.vue'
import { invokeCapgoApi } from '../src/services/capgoApi'
import { useDashboardAppsStore } from '../src/stores/dashboardApps'

const mocks = vi.hoisted(() => ({
  deleteApp: vi.fn(),
  openDialog: vi.fn(),
  rpc: vi.fn(),
  push: vi.fn(),
  fetchOrganizations: vi.fn(),
  apps: [{ app_id: 'com.example.deleting', name: 'Example' }],
}))
vi.mock('~/services/console', () => ({
  useConsole: () => ({
    rpc: (...args: unknown[]) => mocks.rpc(...args),
    storage: { from: () => ({ remove: async () => ({ error: null }) }) },
    from: () => ({
      delete: () => ({ eq: () => mocks.deleteApp() }),
      select: () => ({ eq: () => ({ order: () => ({ range: async () => ({ data: mocks.apps, error: null }) }) }) }),
    }),
  }),
}))
vi.mock('~/stores/organization', () => ({ useOrganizationStore: () => ({
  currentOrganization: { gid: 'org-example' },
  dedupFetchOrganizations: async () => undefined,
  fetchOrganizations: mocks.fetchOrganizations,
  getOrgByAppId: () => ({ gid: 'org-example' }),
  getFreshOrgApps: () => undefined,
}) }))
vi.mock('~/stores/display', () => ({ useDisplayStore: () => ({ setAppNameResolver: vi.fn() }) }))
vi.mock('~/stores/dialogv2', () => ({ useDialogV2Store: () => ({ closeDialog: vi.fn(), openDialog: mocks.openDialog }) }))
vi.mock('~/services/onboardingTracking', () => ({ sendOnboardingEvent: vi.fn() }))
vi.mock('~/services/permissions', () => ({
  checkPermissions: async () => true,
  checkPermissionsBatch: async (requests: unknown[]) => requests.map(() => true),
}))
vi.mock('~/services/capgoApi', () => ({ invokeCapgoApi: vi.fn() }))
vi.mock('~/services/storage', () => ({ createSignedImageUrl: vi.fn(), getImmediateImageUrl: vi.fn() }))

let mounted: App | undefined

beforeEach(() => {
  vi.clearAllMocks()
  mocks.apps = [{ app_id: 'com.example.deleting', name: 'Example' }]
  mocks.deleteApp.mockImplementation(async () => {
    mocks.apps = []
    return { error: null }
  })
  for (const [name, value] of Object.entries({ computed, ref, reactive, watch }))
    vi.stubGlobal(name, value)
  vi.stubGlobal('onMounted', vi.fn())
  vi.stubGlobal('useRouter', () => ({ push: mocks.push }))
  vi.stubGlobal('useRoute', () => ({ hash: '' }))
  vi.stubGlobal('useOrganizationStore', () => ({
    getOrgByAppId: () => ({ gid: 'org-example' }),
    fetchOrganizations: mocks.fetchOrganizations,
  }))
})

afterEach(() => {
  mounted?.unmount()
  mounted = undefined
  vi.unstubAllGlobals()
})

async function mountSettings() {
  const pinia = createPinia()
  const catalog = useDashboardAppsStore(pinia)
  await catalog.fetchApps()
  mounted = createApp({ ...AppSetting, render: () => null }, { appId: 'com.example.deleting' })
  mounted.use(pinia)
  mounted.use(PiniaColada)
  const queryCache = useQueryCache(pinia)
  const appsPageEntry = queryCache.ensure({
    key: ['apps-page', 'user-1', 'org-example', 1, ''],
    query: async () => ({ rows: mocks.apps, total: mocks.apps.length, canCreateApp: true }),
  })
  queryCache.setEntryState(appsPageEntry, {
    status: 'success',
    data: { rows: mocks.apps, total: mocks.apps.length, canCreateApp: true },
    error: null,
  })
  mounted.use(createI18n({ legacy: false, locale: 'en', missingWarn: false, fallbackWarn: false, messages: { en: {} } }))
  const instance = mounted.mount(document.createElement('div'))
  await nextTick()
  const settings: unknown = Reflect.get(instance.$, 'setupState')
  assert(settings && typeof settings === 'object')
  assert('deletionConfirmation' in settings && 'deleteApp' in settings && typeof settings.deleteApp === 'function')
  settings.deletionConfirmation = 'com.example.deleting'
  return { catalog, deleteApp: settings.deleteApp, queryCache, settings }
}

describe('app settings catalog invalidation', () => {
  it('revalidates the shared dashboard catalog and removes apps-page cache after deleting the last app', async () => {
    const { catalog, deleteApp, queryCache } = await mountSettings()
    expect(queryCache.getEntries({ key: ['apps-page'] })).toHaveLength(1)
    await deleteApp()
    await catalog.fetchApps()

    expect(queryCache.getEntries({ key: ['apps-page'] })).toHaveLength(0)
    expect(catalog.apps).toEqual([])
    expect(catalog.isLoaded).toBe(true)
    expect(mocks.push).toHaveBeenCalledWith('/apps')
    // Simulators whose device stopped are settled before the deletion settles the rest.
    expect(invokeCapgoApi).toHaveBeenCalledWith(expect.stringMatching(/^private\/simulator\/\?app_id=/), expect.objectContaining({ method: 'GET' }))
    expect(vi.mocked(invokeCapgoApi).mock.invocationCallOrder[0]).toBeLessThan(mocks.deleteApp.mock.invocationCallOrder[0]!)
  })

  it('keeps the shared catalog and apps-page cache if the app deletion fails', async () => {
    const { catalog, deleteApp, queryCache } = await mountSettings()
    mocks.deleteApp.mockResolvedValueOnce({ error: { message: 'Deletion failed' } })
    await deleteApp()

    expect(queryCache.getEntries({ key: ['apps-page'] })).toHaveLength(1)
    expect(catalog.appIds).toEqual(['com.example.deleting'])
    expect(catalog.isLoaded).toBe(true)
    expect(mocks.deleteApp).toHaveBeenCalledOnce()
    expect(mocks.fetchOrganizations).not.toHaveBeenCalled()
  })

  it('settles the app\'s simulators before transferring it', async () => {
    mocks.rpc.mockResolvedValue({ error: null })
    const { settings } = await mountSettings()
    assert('confirmTransferAppOwnership' in settings && typeof settings.confirmTransferAppOwnership === 'function')
    assert('transferAppIdInput' in settings)
    settings.confirmTransferAppOwnership({ gid: 'org-target', name: 'Target' })
    settings.transferAppIdInput = 'com.example.deleting'
    const dialog = mocks.openDialog.mock.calls[0]?.[0] as { buttons: Array<{ role?: string, handler?: () => Promise<unknown> }> }
    await dialog.buttons.find(button => button.role === 'danger')?.handler?.()

    expect(mocks.rpc).toHaveBeenCalledWith('transfer_app', { p_app_id: 'com.example.deleting', p_new_org_id: 'org-target' })
    expect(invokeCapgoApi).toHaveBeenCalledWith(expect.stringMatching(/^private\/simulator\/\?app_id=/), expect.objectContaining({ method: 'GET' }))
    expect(vi.mocked(invokeCapgoApi).mock.invocationCallOrder[0]).toBeLessThan(mocks.rpc.mock.invocationCallOrder[0]!)
  })
})
