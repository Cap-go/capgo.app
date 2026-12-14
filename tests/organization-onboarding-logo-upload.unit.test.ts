// @vitest-environment happy-dom

import { afterEach, describe, expect, it, vi } from 'vitest'
import { createApp, nextTick, reactive, ref, toRef } from 'vue'
import OrganizationOnboarding from '../src/pages/onboarding/organization.vue'

const mocks = vi.hoisted(() => ({
  clearOnboardingAppDraft: vi.fn(),
  createOnboardingAppFromDraft: vi.fn(),
  invokeCapgoApi: vi.fn(async (path: string) => path === 'private/website_preview'
    ? { data: { hostname: 'example.com', name: 'Example', icon: 'data:image/png;base64,AA==', website: 'https://example.com' }, error: null }
    : { data: { id: 'org-created' }, error: null }),
  organizationStore: null as { organizations: Array<{ gid: string, name: string, role: string }> } | null,
  push: vi.fn(async () => undefined),
  toastError: vi.fn(),
  uploadOrgLogoFile: vi.fn().mockRejectedValue(new Error('storage failed')),
  replace: vi.fn(async () => undefined),
  replaceUserOnboardingWithRetry: vi.fn(async (_id: string, current: unknown, build: (c: unknown) => unknown) => ({
    status: 'persisted',
    onboarding: build(current),
  })),
  mainStore: {
    auth: { id: 'user-1', email: 'user@example.com' },
    user: { id: 'user-1', first_name: 'Example', last_name: 'User', onboarding: {} as Record<string, unknown> },
    plans: [],
  },
}))

vi.mock('pinia', () => ({ storeToRefs: (store: any) => ({ currentOrganization: toRef(store, 'currentOrganization') }) }))
vi.mock('vue-i18n', () => ({ useI18n: () => ({ t: (key: string) => key }) }))
vi.mock('vue-sonner', () => ({ toast: { error: mocks.toastError, info: vi.fn(), success: vi.fn() } }))
vi.mock('~/components/dashboard/InviteTeammateModal.vue', () => ({ default: { template: '<div />' } }))
vi.mock('~/components/dashboard/OnboardingSupportUsernames.vue', () => ({ default: { template: '<div />' } }))
vi.mock('~/services/capgoApi', () => ({ getCapgoApiErrorCode: vi.fn(), invokeCapgoApi: mocks.invokeCapgoApi }))
vi.mock('~/services/formatLocale', () => ({ formatNumberValue: (value: number) => String(value) }))
vi.mock('~/services/onboardingAppCreate', () => ({ createOnboardingAppFromDraft: mocks.createOnboardingAppFromDraft }))
vi.mock('~/services/photos', () => ({ uploadOrgLogoFile: mocks.uploadOrgLogoFile }))
vi.mock('~/services/posthog', () => ({ pushEvent: vi.fn() }))
vi.mock('~/services/console', () => ({
  getLocalConfig: () => ({ apiHost: 'https://api.capgo.app' }),
  isLocal: () => false,
  useConsole: () => ({}),
}))
vi.mock('~/stores/display', () => ({ useDisplayStore: () => ({ NavTitle: '', defaultBack: '' }) }))
vi.mock('~/services/userOnboardingWriteQueue', () => ({
  replaceUserOnboardingWithRetry: mocks.replaceUserOnboardingWithRetry,
  serializeUserOnboardingWrite: (_id: string, write: () => unknown) => write(),
}))
vi.mock('~/stores/main', () => ({
  useMainStore: () => mocks.mainStore,
}))
vi.mock('~/stores/organization', () => {
  const store = reactive({ currentOrganization: null as { gid: string, name: string, role: string } | null, organizations: [] as Array<{ gid: string, name: string, role: string }>, fetchOrganizations: vi.fn(), setCurrentOrganization: vi.fn() })
  mocks.organizationStore = store
  return { useOrganizationStore: () => store }
})
vi.mock('~/utils/onboardingAppDraft', () => ({
  clearOnboardingAppDraft: mocks.clearOnboardingAppDraft,
  loadOnboardingAppDraft: () => ({ appName: 'Example App', appId: 'com.example.app', existingApp: true, existingAppSetup: 'manual', storeUrl: '', importedStoreAppId: '' }),
}))

afterEach(() => vi.unstubAllGlobals())

async function flushPromises() {
  for (let index = 0; index < 8; index++)
    await Promise.resolve()
  await nextTick()
}

describe('organization onboarding logo import', () => {
  it('blocks organization creation when profile_skipped_name_gate persistence fails on phones', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    vi.stubGlobal('navigator', { userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) Mobile/15E148' })
    vi.spyOn(window, 'matchMedia').mockImplementation((query: string) => ({
      matches: query.includes('pointer: coarse'),
      media: query,
      onchange: null,
      addListener: () => {},
      removeListener: () => {},
      addEventListener: () => {},
      removeEventListener: () => {},
      dispatchEvent: () => false,
    }))
    mocks.mainStore.user = { id: 'user-1', first_name: '', last_name: '', onboarding: {} as Record<string, unknown> }
    mocks.replaceUserOnboardingWithRetry.mockResolvedValueOnce({ status: 'error', onboarding: {} })
    mocks.invokeCapgoApi.mockClear()

    vi.stubGlobal('useRoute', () => ({ query: {} }))
    vi.stubGlobal('useRouter', () => ({ back: vi.fn(), push: vi.fn(), replace: mocks.replace }))
    vi.stubGlobal('useTemplateRef', () => ref(null))
    const container = document.createElement('div')
    const app = createApp(OrganizationOnboarding)
    app.config.warnHandler = () => undefined
    app.mount(container)
    await flushPromises()

    container.querySelector<HTMLElement>('[data-test="onboarding-intent-ota"]')!.click()
    await nextTick()
    container.querySelector<HTMLElement>('[data-test="onboarding-mode-website"]')!.click()
    await nextTick()
    const website = container.querySelector<HTMLInputElement>('[data-test="onboarding-website"]')!
    website.value = 'https://example.com'
    website.dispatchEvent(new Event('input', { bubbles: true }))
    await nextTick()
    container.querySelector<HTMLElement>('[data-test="onboarding-import-website"]')!.click()
    await flushPromises()
    container.querySelector<HTMLInputElement>('[data-test="onboarding-estimated-users-option"] input')!
      .dispatchEvent(new Event('change', { bubbles: true }))
    await nextTick()
    container.querySelector<HTMLElement>('[data-test="onboarding-create-org"]')!.click()
    await flushPromises()

    expect(mocks.invokeCapgoApi.mock.calls.filter(([path]) => path === 'organization')).toHaveLength(0)
    expect(mocks.toastError).toHaveBeenCalledWith('cannot-create-org')
    app.unmount()
    vi.unstubAllGlobals()
  })

  it('keeps the created organization and opens manual logo setup when upload fails', async () => {
    mocks.mainStore.user = { id: 'user-1', first_name: 'Example', last_name: 'User', onboarding: {} as Record<string, unknown> }
    vi.stubGlobal('useRoute', () => ({ query: {} }))
    vi.stubGlobal('useRouter', () => ({ back: vi.fn(), push: vi.fn(), replace: mocks.replace }))
    vi.stubGlobal('useTemplateRef', () => ref(null))
    const container = document.createElement('div')
    const app = createApp(OrganizationOnboarding)
    app.config.warnHandler = () => undefined
    app.mount(container)
    await flushPromises()

    container.querySelector<HTMLElement>('[data-test="onboarding-intent-ota"]')!.click()
    await nextTick()
    container.querySelector<HTMLElement>('[data-test="onboarding-mode-website"]')!.click()
    await nextTick()
    const website = container.querySelector<HTMLInputElement>('[data-test="onboarding-website"]')!
    website.value = 'https://example.com'
    website.dispatchEvent(new Event('input', { bubbles: true }))
    await nextTick()
    container.querySelector<HTMLElement>('[data-test="onboarding-import-website"]')!.click()
    await flushPromises()
    container.querySelector<HTMLInputElement>('[data-test="onboarding-estimated-users-option"] input')!
      .dispatchEvent(new Event('change', { bubbles: true }))
    await nextTick()
    container.querySelector<HTMLElement>('[data-test="onboarding-create-org"]')!.click()
    await flushPromises()

    expect(mocks.invokeCapgoApi.mock.calls.filter(([path]) => path === 'organization')).toHaveLength(1)
    expect(mocks.uploadOrgLogoFile).toHaveBeenCalledOnce()
    expect(mocks.replace).toHaveBeenCalledWith(expect.objectContaining({ query: expect.objectContaining({ org: 'org-created', step: 'logo' }) }))
    expect(container.querySelector('[data-test="onboarding-upload-logo"]')).not.toBeNull()
    app.unmount()
  })

  it('redirects back to manual app creation with draft intact when draft app ID conflicts', async () => {
    mocks.clearOnboardingAppDraft.mockClear()
    mocks.push.mockClear()
    mocks.toastError.mockClear()
    const conflictError = new Error('App ID com.example.app is already used.')
    conflictError.name = 'OnboardingAppIdConflictError'
    mocks.createOnboardingAppFromDraft.mockRejectedValueOnce(conflictError)
    mocks.organizationStore!.organizations = [{ gid: 'org-created', name: 'Example Org', role: 'owner' }]

    vi.stubGlobal('useRoute', () => ({ query: { org: 'org-created', step: 'invite' } }))
    vi.stubGlobal('useRouter', () => ({ back: vi.fn(), push: mocks.push, replace: mocks.replace }))
    vi.stubGlobal('useTemplateRef', () => ref(null))
    const container = document.createElement('div')
    const app = createApp(OrganizationOnboarding)
    app.config.warnHandler = () => undefined
    app.mount(container)
    await flushPromises()

    container.querySelector<HTMLElement>('[data-test="onboarding-finish"]')!.click()
    await flushPromises()

    expect(mocks.toastError).toHaveBeenCalledWith('app-onboarding-appid-taken-pick-another')
    expect(mocks.clearOnboardingAppDraft).not.toHaveBeenCalled()
    expect(mocks.push).toHaveBeenCalledWith({
      path: '/app/new',
      query: { mode: 'manual', appIdConflict: '1' },
    })
    app.unmount()
  })
})
