// @vitest-environment happy-dom
import type { App } from 'vue'
import { PiniaColada } from '@pinia/colada'
import { createPinia } from 'pinia'
import { afterEach, assert, beforeEach, describe, expect, it, vi } from 'vitest'
import { computed, createApp, nextTick, reactive, ref, watch } from 'vue'
import { createI18n } from 'vue-i18n'
import messages from '../messages/en.json'
import AppSetting from '../src/components/dashboard/AppSetting.vue'
import { DEFAULT_DEVICE_DATA_COLLECTION } from '../src/services/deviceDataCollection'

const mocks = vi.hoisted(() => ({
  update: vi.fn(),
  updateEq: vi.fn(),
  select: vi.fn(),
  toastSuccess: vi.fn(),
  toastError: vi.fn(),
  canUpdateSettings: true,
}))

vi.mock('@capacitor/camera', () => ({ Camera: { pickImages: vi.fn() } }))
vi.mock('vue-sonner', () => ({
  toast: {
    success: (...args: unknown[]) => mocks.toastSuccess(...args),
    error: (...args: unknown[]) => mocks.toastError(...args),
  },
}))
vi.mock('~/services/console', () => ({
  useConsole: () => ({
    rpc: vi.fn(),
    storage: { from: () => ({ upload: vi.fn(), remove: vi.fn() }) },
    from: () => ({
      update: (...args: unknown[]) => {
        mocks.update(...args)
        return { eq: (...eqArgs: unknown[]) => mocks.updateEq(...eqArgs) }
      },
      select: (...args: unknown[]) => {
        mocks.select(...args)
        return { eq: () => ({ single: async () => ({ data: null, error: null }) }) }
      },
    }),
  }),
}))
vi.mock('~/stores/organization', () => ({
  useOrganizationStore: () => ({
    organizations: [],
    awaitInitialLoad: async () => true,
    getOrgByAppId: () => ({ gid: 'org-example' }),
    fetchOrganizations: vi.fn(),
  }),
}))
vi.mock('~/stores/display', () => ({ useDisplayStore: () => ({ setAppNameResolver: vi.fn() }) }))
vi.mock('~/stores/dialogv2', () => ({ useDialogV2Store: () => ({ closeDialog: vi.fn(), openDialog: vi.fn() }) }))
vi.mock('~/services/onboardingTracking', () => ({ sendOnboardingEvent: vi.fn() }))
vi.mock('~/services/permissions', () => ({
  checkPermissions: async () => mocks.canUpdateSettings,
  checkPermissionsBatch: async (requests: unknown[]) => requests.map(() => true),
}))
vi.mock('~/services/capgoApi', () => ({ invokeCapgoApi: vi.fn() }))
vi.mock('~/services/storage', () => ({ createSignedImageUrl: vi.fn(), getImmediateImageUrl: vi.fn() }))

let mounted: App | undefined

function baseAppRow() {
  return {
    app_id: 'com.example.coalesce',
    name: 'Initial App',
    icon_url: '',
    ios_store_url: null as string | null,
    android_store_url: null as string | null,
    retention: 2592000,
    build_timeout_seconds: 900,
    expose_metadata: false,
    allow_preview: false,
    allow_device_custom_id: false,
    block_provider_infra_requests: false,
    bundle_incompatible_alert: 'default',
    serving_regions: ['EU', 'NA'],
    serving_region_mode: 'route',
    device_data_collection: { ...DEFAULT_DEVICE_DATA_COLLECTION },
    owner_org: { id: 'org-example', name: 'Example Org' },
  }
}

beforeEach(() => {
  vi.clearAllMocks()
  mocks.canUpdateSettings = true
  mocks.updateEq.mockResolvedValue({ error: null })
  for (const [name, value] of Object.entries({ computed, ref, reactive, watch }))
    vi.stubGlobal(name, value)
  vi.stubGlobal('onMounted', vi.fn())
  vi.stubGlobal('useRouter', () => ({ push: vi.fn() }))
  vi.stubGlobal('useRoute', () => ({ hash: '' }))
  vi.stubGlobal('useOrganizationStore', () => ({
    organizations: [],
    awaitInitialLoad: async () => true,
    getOrgByAppId: () => ({ gid: 'org-example' }),
    fetchOrganizations: vi.fn(),
  }))
})

afterEach(() => {
  mounted?.unmount()
  mounted = undefined
  vi.unstubAllGlobals()
})

async function mountAppSetting(initialApp = baseAppRow()) {
  const pinia = createPinia()
  mounted = createApp({ ...AppSetting, render: () => null }, { appId: initialApp.app_id })
  mounted.use(pinia)
  mounted.use(PiniaColada)
  mounted.use(createI18n({ legacy: false, locale: 'en', messages: { en: messages } }))
  const instance = mounted.mount(document.createElement('div'))
  await nextTick()
  const settings = Reflect.get(instance.$, 'setupState') as Record<string, any>
  assert(settings && typeof settings === 'object')
  settings.appRef = initialApp
  settings.isFirstLoading = false
  settings.isLoading = false
  settings.initializeRetentionPreset()
  settings.seedAppForm()
  await nextTick()
  if (mocks.canUpdateSettings)
    await vi.waitFor(() => expect(settings.canUpdateSettings).toBe(true))
  return settings
}

describe('AppSetting coalesced PATCH /apps save', () => {
  it('coalesces all changed general settings into a single apps update request with zero extra selects when serving policy is unchanged', async () => {
    const settings = await mountAppSetting()

    settings.appNameInput = 'Renamed App'
    settings.iosStoreUrlInput = 'https://apps.apple.com/us/app/demo/id123456'
    settings.androidStoreUrlInput = 'https://play.google.com/store/apps/details?id=com.example.coalesce'
    settings.selectedRetentionPreset = 604800
    settings.buildTimeoutMinutesInput = 30
    settings.exposeMetadataInput = true
    settings.allowPreviewInput = true
    settings.allowDeviceCustomIdInput = true
    settings.blockProviderInfraRequestsInput = true
    settings.bundleIncompatibleAlertInput = 'all'
    settings.collectInputs.country = false
    settings.collectInputs.os_version = false

    await settings.onSubmit()

    expect(mocks.select).not.toHaveBeenCalled()
    expect(mocks.update).toHaveBeenCalledTimes(1)
    expect(mocks.update).toHaveBeenCalledWith({
      name: 'Renamed App',
      ios_store_url: 'https://apps.apple.com/us/app/demo/id123456',
      android_store_url: 'https://play.google.com/store/apps/details?id=com.example.coalesce',
      retention: 604800,
      build_timeout_seconds: 1800,
      expose_metadata: true,
      allow_preview: true,
      allow_device_custom_id: true,
      block_provider_infra_requests: true,
      bundle_incompatible_alert: 'all',
      device_data_collection: {
        ...DEFAULT_DEVICE_DATA_COLLECTION,
        country: false,
        os_version: false,
      },
    })
    expect(mocks.updateEq).toHaveBeenCalledWith('app_id', 'com.example.coalesce')
    expect(settings.appRef).toMatchObject({
      name: 'Renamed App',
      ios_store_url: 'https://apps.apple.com/us/app/demo/id123456',
      android_store_url: 'https://play.google.com/store/apps/details?id=com.example.coalesce',
      retention: 604800,
      build_timeout_seconds: 1800,
      expose_metadata: true,
      allow_preview: true,
      allow_device_custom_id: true,
      block_provider_infra_requests: true,
      bundle_incompatible_alert: 'all',
      serving_regions: ['EU', 'NA'],
      serving_region_mode: 'route',
    })
    expect(settings.appRef.device_data_collection).toEqual({
      ...DEFAULT_DEVICE_DATA_COLLECTION,
      country: false,
      os_version: false,
    })
    expect(mocks.toastError).not.toHaveBeenCalled()
    expect(mocks.toastSuccess).toHaveBeenCalledTimes(10)
    expect(settings.isLoading).toBe(false)
  })

  it('sends serving-policy separately from coalesced general settings (2 requests when both change)', async () => {
    const settings = await mountAppSetting()

    settings.servingRegionsInput = ['EU', 'NA', 'AS_JAPAN']
    settings.servingRegionModeInput = 'block'
    settings.appNameInput = 'Renamed With Policy'
    settings.allowPreviewInput = true
    settings.collectInputs.country = false

    await settings.onSubmit()

    expect(mocks.select).not.toHaveBeenCalled()
    expect(mocks.update).toHaveBeenCalledTimes(2)
    expect(mocks.update).toHaveBeenNthCalledWith(1, {
      serving_regions: ['EU', 'NA', 'AS_JAPAN'],
      serving_region_mode: 'block',
    })
    expect(mocks.update).toHaveBeenNthCalledWith(2, {
      name: 'Renamed With Policy',
      allow_preview: true,
      device_data_collection: {
        ...DEFAULT_DEVICE_DATA_COLLECTION,
        country: false,
      },
    })
    expect(settings.appRef).toMatchObject({
      serving_regions: ['EU', 'NA', 'AS_JAPAN'],
      serving_region_mode: 'block',
      name: 'Renamed With Policy',
      allow_preview: true,
    })
    expect(mocks.toastError).not.toHaveBeenCalled()
    expect(mocks.toastSuccess).toHaveBeenCalledTimes(3)
    expect(settings.isLoading).toBe(false)
  })

  it('still saves name and allow_preview when a serving-policy edit is rejected', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    const settings = await mountAppSetting()

    mocks.updateEq
      .mockResolvedValueOnce({ error: { code: '42501', message: 'Policy update unavailable' } })
      .mockResolvedValueOnce({ error: null })

    settings.servingRegionsInput = ['NA']
    settings.appNameInput = 'Saved despite policy failure'
    settings.allowPreviewInput = true

    await settings.onSubmit()

    expect(mocks.update).toHaveBeenCalledTimes(2)
    expect(mocks.update).toHaveBeenNthCalledWith(1, {
      serving_regions: ['NA'],
      serving_region_mode: 'route',
    })
    expect(mocks.update).toHaveBeenNthCalledWith(2, {
      name: 'Saved despite policy failure',
      allow_preview: true,
    })
    expect(settings.appRef).toMatchObject({
      serving_regions: ['EU', 'NA'],
      serving_region_mode: 'route',
      name: 'Saved despite policy failure',
      allow_preview: true,
    })
    expect(mocks.toastError).toHaveBeenCalledTimes(1)
    expect(mocks.toastError).toHaveBeenCalledWith(messages['serving-region-save-error'])
    expect(mocks.toastSuccess).toHaveBeenCalledWith(messages['changed-app-name'])
    expect(mocks.toastSuccess).toHaveBeenCalledWith(messages['changed-allow-preview'])
    expect(settings.isLoading).toBe(false)
    errorSpy.mockRestore()
  })

  it('keeps serving-policy saved if general settings update fails', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    const settings = await mountAppSetting()

    mocks.updateEq
      .mockResolvedValueOnce({ error: null })
      .mockResolvedValueOnce({ error: { message: 'db write failed' } })

    settings.servingRegionsInput = ['EU']
    settings.appNameInput = 'Should Not Apply'

    await settings.onSubmit()

    expect(mocks.update).toHaveBeenCalledTimes(2)
    expect(settings.appRef).toMatchObject({
      serving_regions: ['EU'],
      serving_region_mode: 'route',
      name: 'Initial App',
    })
    expect(mocks.toastError).toHaveBeenCalledTimes(1)
    expect(mocks.toastError).toHaveBeenCalledWith(messages['cannot-change-name'])
    expect(mocks.toastSuccess).not.toHaveBeenCalled()
    expect(settings.isLoading).toBe(false)
    errorSpy.mockRestore()
  })

  it('makes zero network requests when no settings changed', async () => {
    const settings = await mountAppSetting()
    await settings.onSubmit()

    expect(mocks.select).not.toHaveBeenCalled()
    expect(mocks.update).not.toHaveBeenCalled()
    expect(mocks.toastSuccess).not.toHaveBeenCalled()
    expect(mocks.toastError).not.toHaveBeenCalled()
    expect(settings.isLoading).toBe(false)
  })

  it('omits fields failing client validation while still saving valid changes in one update', async () => {
    const settings = await mountAppSetting()

    settings.appNameInput = 'A'.repeat(40)
    settings.iosStoreUrlInput = 'https://not-apple.example.com/app'
    settings.exposeMetadataInput = true
    settings.allowPreviewInput = true

    await settings.onSubmit()

    expect(mocks.update).toHaveBeenCalledTimes(1)
    expect(mocks.update).toHaveBeenCalledWith({
      expose_metadata: true,
      allow_preview: true,
    })
    expect(mocks.toastError).toHaveBeenCalledWith(messages['new-name-to-long'])
    expect(mocks.toastError).toHaveBeenCalledWith('Please use a valid App Store link')
    expect(settings.appRef.name).toBe('Initial App')
    expect(settings.appRef.ios_store_url).toBeNull()
    expect(settings.appRef.expose_metadata).toBe(true)
    expect(settings.appRef.allow_preview).toBe(true)
  })

  it('does not mutate appRef and reports errors when the coalesced update returns an error or rejects', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    const settings = await mountAppSetting()

    mocks.updateEq.mockResolvedValueOnce({ error: { message: 'db write failed' } })
    settings.appNameInput = 'Should Not Apply'
    settings.allowPreviewInput = true

    await settings.onSubmit()

    expect(mocks.update).toHaveBeenCalledTimes(1)
    expect(settings.appRef.name).toBe('Initial App')
    expect(settings.appRef.allow_preview).toBe(false)
    expect(mocks.toastError).toHaveBeenCalledWith(messages['cannot-change-name'])
    expect(mocks.toastError).toHaveBeenCalledWith(messages['cannot-change-allow-preview'])
    expect(mocks.toastSuccess).not.toHaveBeenCalled()
    expect(settings.isLoading).toBe(false)

    mocks.toastError.mockClear()
    mocks.updateEq.mockRejectedValueOnce(new Error('network timeout'))
    settings.appNameInput = 'Retry Failure'
    await settings.onSubmit()

    expect(settings.appRef.name).toBe('Initial App')
    expect(mocks.toastError).toHaveBeenCalledWith(messages['cannot-change-name'])
    expect(settings.isLoading).toBe(false)
    errorSpy.mockRestore()
  })

  it('rejects saving when the user lacks app.update_settings permission', async () => {
    mocks.canUpdateSettings = false
    const settings = await mountAppSetting()
    settings.appNameInput = 'No Permission'

    await settings.onSubmit()

    expect(mocks.update).not.toHaveBeenCalled()
    expect(mocks.toastError).toHaveBeenCalledWith(messages['no-permission'])
    expect(settings.isLoading).toBe(false)
  })
})
