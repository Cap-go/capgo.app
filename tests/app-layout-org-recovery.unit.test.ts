// @vitest-environment happy-dom
import type { App } from 'vue'
import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createApp, defineComponent, nextTick, onMounted, reactive, ref } from 'vue'
import { createI18n } from 'vue-i18n'
import messages from '../messages/en.json'

const mocks = vi.hoisted(() => ({
  awaitInitialLoad: vi.fn(),
  retryAppsCatalogLoad: vi.fn(),
  getOrgByAppId: vi.fn(),
  setCurrentOrganization: vi.fn(),
  routerPush: vi.fn(),
  routerReplace: vi.fn(),
}))

const route = reactive<{ path: string, params: Record<string, string>, query: Record<string, string | undefined> }>({
  path: '/app/com.paid.app/bundles',
  params: { app: 'com.paid.app' },
  query: {},
})

const orgState = reactive({
  currentOrganization: { gid: 'org-unpaid' } as { gid: string } | undefined,
  currentOrganizationFailed: true,
  appsCatalogVersion: 0,
  appsCatalogError: null as string | null,
  appsCatalogLoading: false,
})

vi.mock('vue-router', () => ({
  useRoute: () => route,
  useRouter: () => ({
    push: mocks.routerPush,
    replace: mocks.routerReplace,
  }),
}))

vi.mock('~/stores/organization', () => ({
  useOrganizationStore: () => ({
    get currentOrganization() {
      return orgState.currentOrganization
    },
    get currentOrganizationFailed() {
      return orgState.currentOrganizationFailed
    },
    get appsCatalogVersion() {
      return orgState.appsCatalogVersion
    },
    get appsCatalogError() {
      return orgState.appsCatalogError
    },
    get appsCatalogLoading() {
      return orgState.appsCatalogLoading
    },
    awaitInitialLoad: mocks.awaitInitialLoad,
    retryAppsCatalogLoad: mocks.retryAppsCatalogLoad,
    getOrgByAppId: mocks.getOrgByAppId,
    setCurrentOrganization: mocks.setCurrentOrganization,
  }),
}))

vi.mock('~/stores/main', () => ({
  useMainStore: () => ({ user: { id: 'user-1', onboarding: null } }),
}))

vi.mock('~/composables/useAppPage', () => ({
  useAppPage: () => ({
    id: ref('com.paid.app'),
    app: ref({ app_id: 'com.paid.app' }),
    isLoading: ref(false),
  }),
}))

vi.mock('~/composables/useBillingPaidAt', () => ({
  useBillingPaidAt: () => ({ trialSkipped: ref(false) }),
}))

vi.mock('~/services/nativeCompliance', () => ({
  isNativeAppStoreContext: () => false,
}))

vi.mock('~/components/Tabs.vue', () => ({ default: defineComponent({ template: '<nav />' }) }))
vi.mock('~/components/UnpaidState.vue', () => ({ default: defineComponent({ template: '<div data-test="unpaid-state" />' }) }))
vi.mock('~/components/PaymentRequiredModal.vue', () => ({ default: defineComponent({ template: '<div data-test="payment-modal" />' }) }))
vi.mock('~/components/dashboard/AppPageFrame.vue', () => ({ default: defineComponent({ template: '<div><slot /></div>' }) }))
vi.mock('~/components/dashboard/AppOnboardingFlow.vue', () => ({ default: defineComponent({ template: '<div data-test="onboarding-flow" />' }) }))
vi.mock('~/components/dashboard/OnboardingChoosePlanStep.vue', () => ({ default: defineComponent({ template: '<div data-test="choose-plan" />' }) }))

const { default: AppLayout } = await import('../src/layouts/app.vue')
const { default: GettingStartedPage } = await import('../src/pages/app/[app].getting-started.vue')

let app: App | undefined

async function settle() {
  for (let i = 0; i < 10; i++) {
    await Promise.resolve()
    await nextTick()
  }
}

describe('app layout and getting-started recovery after catalog load error', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    setActivePinia(createPinia())
    route.path = '/app/com.paid.app/bundles'
    route.params = { app: 'com.paid.app' }
    route.query = {}
    orgState.currentOrganization = { gid: 'org-unpaid' }
    orgState.currentOrganizationFailed = true
    orgState.appsCatalogVersion = 0
    orgState.appsCatalogError = null
    orgState.appsCatalogLoading = false
    mocks.getOrgByAppId.mockReturnValue({ gid: 'org-paid' })
    mocks.setCurrentOrganization.mockImplementation((gid: string) => {
      orgState.currentOrganization = { gid }
      orgState.currentOrganizationFailed = gid !== 'org-paid'
    })
  })

  afterEach(() => {
    app?.unmount()
    app = undefined
    document.body.innerHTML = ''
  })

  it('blocks false unpaid gating on both initial and later catalog failures and resolves the app org on Retry in app.vue', async () => {
    // Even if awaitInitialLoad() already resolved from an earlier load, a failed refresh sets appsCatalogError
    // and must keep payment gating closed until Retry succeeds.
    mocks.awaitInitialLoad.mockResolvedValue(true)
    orgState.appsCatalogError = 'catalog refresh failed'

    document.body.innerHTML = '<div id="app"></div>'
    app = createApp(AppLayout)
    app.use(createI18n({ legacy: false, locale: 'en', messages: { en: messages } }))
    app.component('RouterView', defineComponent({ template: '<div data-test="router-view" />' }))
    app.mount('#app')
    await settle()

    // Must NOT show UnpaidState or PaymentRequiredModal from previously selected unpaid org.
    expect(document.querySelector('[data-test="unpaid-state"]')).toBeNull()
    expect(document.querySelector('[data-test="payment-modal"]')).toBeNull()
    const errorEl = document.querySelector('[data-test="app-org-resolve-error"]')
    expect(errorEl?.getAttribute('role')).toBe('alert')

    // Clicking Retry reloads catalog, clears appsCatalogError, and switches to org-paid cleanly.
    mocks.retryAppsCatalogLoad.mockImplementationOnce(async () => {
      orgState.appsCatalogError = null
      orgState.appsCatalogVersion += 1
    })

    document.querySelector<HTMLButtonElement>('[data-test="app-org-resolve-retry"]')!.click()
    await settle()

    expect(mocks.retryAppsCatalogLoad).toHaveBeenCalledTimes(1)
    expect(mocks.setCurrentOrganization).toHaveBeenCalledWith('org-paid')
    expect(document.querySelector('[data-test="app-org-resolve-error"]')).toBeNull()
    expect(document.querySelector('[data-test="unpaid-state"]')).toBeNull()
    expect(document.querySelector('[data-test="router-view"]')).not.toBeNull()
  })

  it('recovers app-organization selection in getting-started.vue when catalog retry succeeds', async () => {
    route.path = '/app/com.paid.app/getting-started'
    mocks.awaitInitialLoad.mockRejectedValueOnce(new Error('catalog down'))

    document.body.innerHTML = '<div id="app"></div>'
    app = createApp(GettingStartedPage)
    app.use(createI18n({ legacy: false, locale: 'en', messages: { en: messages } }))
    app.mount('#app')
    await settle()

    expect(mocks.setCurrentOrganization).not.toHaveBeenCalled()

    // When catalog retry succeeds and bumps appsCatalogVersion, getting-started re-resolves org-paid.
    mocks.awaitInitialLoad.mockResolvedValue(true)
    orgState.appsCatalogVersion += 1
    await settle()

    expect(mocks.setCurrentOrganization).toHaveBeenCalledWith('org-paid')
  })

  it('remounts RouterView when switching between apps in place', async () => {
    mocks.awaitInitialLoad.mockResolvedValue(true)
    orgState.currentOrganization = { gid: 'org-paid' }
    orgState.currentOrganizationFailed = false
    route.path = '/app/com.paid.app/settings'
    route.params = { app: 'com.paid.app' }

    const mountedApps: string[] = []
    document.body.innerHTML = '<div id="app"></div>'
    app = createApp(AppLayout)
    app.use(createI18n({ legacy: false, locale: 'en', messages: { en: messages } }))
    app.component('RouterView', defineComponent({
      setup() {
        onMounted(() => {
          mountedApps.push(String(route.params.app))
        })
        return () => null
      },
    }))
    app.mount('#app')
    await settle()

    expect(mountedApps).toEqual(['com.paid.app'])

    route.path = '/app/com.other.app/settings'
    route.params = { app: 'com.other.app' }
    await settle()

    expect(mountedApps).toEqual(['com.paid.app', 'com.other.app'])
  })
})
