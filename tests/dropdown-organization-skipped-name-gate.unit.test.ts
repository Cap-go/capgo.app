// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { computed, createApp, nextTick, shallowReactive, toRef, useTemplateRef, watch } from 'vue'
import { createI18n } from 'vue-i18n'
import DropdownOrganization from '../src/components/dashboard/DropdownOrganization.vue'

const mocks = vi.hoisted(() => ({
  openDialog: vi.fn(),
  rpc: vi.fn(async () => ({ data: 'OK', error: null })),
  replaceUserOnboardingWithRetry: vi.fn(async (_id: string, current: unknown, build: (c: unknown) => unknown) => ({
    status: 'persisted',
    onboarding: build(current),
  })),
  toastError: vi.fn(),
  organizations: [
    { gid: 'org-invite', name: 'Invited Org', role: 'org_read', is_invite: true, logo: '' },
  ],
}))

const mainStore = shallowReactive({
  user: {
    id: 'user-invite',
    first_name: '',
    last_name: '',
    onboarding: {},
  },
})

vi.mock('pinia', () => ({ storeToRefs: (store: { currentOrganization: unknown }) => ({ currentOrganization: toRef(store, 'currentOrganization') }) }))
vi.mock('~/stores/main', () => ({ useMainStore: () => mainStore }))
vi.mock('~/stores/dialogv2', () => ({
  useDialogV2Store: () => ({
    openDialog: mocks.openDialog,
    onDialogDismiss: vi.fn(async () => undefined),
  }),
}))
vi.mock('~/services/userOnboardingWriteQueue', () => ({
  replaceUserOnboardingWithRetry: mocks.replaceUserOnboardingWithRetry,
  serializeUserOnboardingWrite: (_id: string, write: () => unknown) => write(),
}))
vi.mock('~/services/console', () => ({
  useConsole: () => ({ rpc: mocks.rpc }),
}))
vi.mock('vue-sonner', () => ({ toast: { error: mocks.toastError, success: vi.fn() } }))
vi.mock('~/services/nativeCompliance', () => ({ isNativeAppStoreContext: () => false }))
vi.mock('~/services/storage', () => ({ resolveImagePath: () => ({ normalized: '' }) }))
vi.mock('~/stores/organization', () => ({
  isPendingOrganizationInvite: (org: { is_invite: boolean }) => org.is_invite,
  useOrganizationStore: () => {
    const store = {
      organizations: mocks.organizations,
      currentOrganization: mocks.organizations[0],
      dedupFetchOrganizations: vi.fn(async () => undefined),
      fetchOrganizations: vi.fn(async () => undefined),
      setCurrentOrganization: vi.fn(),
    }
    return store
  },
}))

beforeEach(() => {
  vi.clearAllMocks()
  mainStore.user = { id: 'user-invite', first_name: '', last_name: '', onboarding: {} }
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
  vi.stubGlobal('useRoute', () => ({ path: '/apps', params: {}, query: { invite_org: 'org-invite' } }))
  vi.stubGlobal('useRouter', () => ({
    push: vi.fn(),
    replace: vi.fn(async () => undefined),
    currentRoute: { value: { path: '/apps', query: { invite_org: 'org-invite' } } },
  }))
  vi.stubGlobal('onClickOutside', vi.fn())
  vi.stubGlobal('onKeyStroke', vi.fn())
  vi.stubGlobal('computed', computed)
  vi.stubGlobal('watch', watch)
  vi.stubGlobal('nextTick', nextTick)
  vi.stubGlobal('useTemplateRef', useTemplateRef)
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('DropdownOrganization invitation acceptance', () => {
  it('blocks accept when profile_skipped_name_gate persistence fails on phones', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    mocks.replaceUserOnboardingWithRetry.mockResolvedValueOnce({ status: 'error', onboarding: {} })

    const container = document.createElement('div')
    const app = createApp(DropdownOrganization)
    app.use(createI18n({ legacy: false, locale: 'en', messages: { en: {} }, missingWarn: false, fallbackWarn: false }))
    app.mount(container)
    await vi.waitFor(() => expect(mocks.openDialog).toHaveBeenCalled())

    const dialogArgs = mocks.openDialog.mock.calls[0]?.[0] as { buttons?: Array<{ id?: string, handler?: () => Promise<void> }> }
    const joinButton = dialogArgs.buttons?.find(button => button.id === 'confirm-button')
    expect(joinButton?.handler).toBeTypeOf('function')
    await joinButton!.handler!()

    expect(mocks.rpc).not.toHaveBeenCalled()
    expect(mocks.toastError).toHaveBeenCalledWith('alert-unknown-error')
    app.unmount()
  })
})