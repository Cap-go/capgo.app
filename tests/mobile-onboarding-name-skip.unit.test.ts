import { afterEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  getClaims: vi.fn(),
  getSession: vi.fn(),
  getAuthenticatorAssuranceLevel: vi.fn(),
  from: vi.fn(),
  fetchOrganizations: vi.fn(),
  dedupFetchOrganizations: vi.fn(),
  mainStore: {
    auth: undefined as any,
    user: undefined as any,
    plans: [] as any[],
    isAdmin: false,
    updatePlans: vi.fn(),
    resolvePlatformAdminStatus: vi.fn(async () => false),
  },
  organizationStore: {
    organizations: [] as any[],
    hasOrganizations: false,
    fetchOrganizations: vi.fn(),
    dedupFetchOrganizations: vi.fn(),
  },
}))

vi.mock('~/services/console', () => ({
  useConsole: () => ({
    auth: {
      getClaims: mocks.getClaims,
      getSession: mocks.getSession,
      mfa: { getAuthenticatorAssuranceLevel: mocks.getAuthenticatorAssuranceLevel },
      onAuthStateChange: vi.fn(),
    },
    from: mocks.from,
    rpc: vi.fn(async () => ({ data: false, error: null })),
  }),
  getLocalConfig: () => ({ apiHost: 'https://api.capgo.test' }),
  updateUser: vi.fn(async () => {}),
  clearWebsitePaidUserCookie: vi.fn(),
}))

vi.mock('~/stores/main', () => ({
  useMainStore: () => mocks.mainStore,
}))

vi.mock('~/stores/organization', () => ({
  useOrganizationStore: () => mocks.organizationStore,
  isPendingOrganizationInvite: () => false,
}))

vi.mock('~/services/loader', () => ({
  hideLoader: vi.fn(async () => {}),
  showLoader: vi.fn(async () => {}),
}))

vi.mock('~/services/posthog', () => ({
  sendEvent: vi.fn(async () => {}),
}))

vi.mock('~/services/signupAttribution', () => ({
  applySignupAttributionToPostHog: vi.fn(),
}))

vi.mock('~/utils/nativeAppStore', () => ({
  isNativeAppStoreContext: () => false,
}))

vi.mock('~/services/accountDisabled', () => ({
  getAccountDisabledRedirect: () => '/accountDisabled',
  getPostRestorePath: () => '/dashboard',
  isDisabledAccount: vi.fn(async () => false),
}))

vi.mock('~/services/platformAdmin', () => ({
  fetchPlatformAdminStatus: vi.fn(async () => false),
}))

vi.mock('~/utils/pendingInviteSkip', () => ({
  hasPendingInviteSkip: () => false,
}))

vi.mock('~/utils/sso', () => ({
  isSsoUser: () => false,
}))

async function loadGuard() {
  vi.resetModules()
  const { install } = await import('../src/modules/auth')
  let guard: ((to: any, from: any, next: any) => Promise<void>) | undefined
  install({
    router: {
      beforeEach: (fn: any) => {
        guard = fn
      },
    },
  } as any)
  return guard!
}

function setupNewSignup() {
  const user = { id: 'user-mobile-1', first_name: '', last_name: '', onboarding: {} }
  mocks.mainStore.auth = undefined
  mocks.mainStore.user = user
  mocks.mainStore.plans = [{ id: 'free' }]
  mocks.mainStore.isAdmin = false
  mocks.organizationStore.organizations = []
  mocks.organizationStore.hasOrganizations = false
  mocks.organizationStore.fetchOrganizations.mockResolvedValue(undefined)
  mocks.organizationStore.dedupFetchOrganizations.mockResolvedValue(undefined)
  mocks.getClaims.mockResolvedValue({
    data: { claims: { sub: 'user-mobile-1' } },
    error: null,
  })
  mocks.getSession.mockResolvedValue({
    data: { session: { access_token: 'tok', user: { id: 'user-mobile-1', created_at: '2026-12-14T12:00:00Z' } } },
    error: null,
  })
  mocks.getAuthenticatorAssuranceLevel.mockResolvedValue({
    data: { currentLevel: 'aal1', nextLevel: 'aal1' },
    error: null,
  })
  mocks.from.mockReturnValue({
    select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: user, error: null }) }) }),
  })
}

afterEach(() => {
  vi.clearAllMocks()
  vi.unstubAllGlobals()
})

describe('mobile phone auth guard name skip', () => {
  it('skips /onboarding/name on phones and lands new signups straight on /onboarding/app', async () => {
    vi.stubGlobal('window', { location: { search: '' }, matchMedia: () => ({ matches: false }), screen: { width: 390, height: 844 } })
    vi.stubGlobal('navigator', { userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) Mobile/15E148' })
    setupNewSignup()
    const guard = await loadGuard()

    const dashboardNext = vi.fn()
    await guard({ path: '/dashboard', fullPath: '/dashboard', meta: { middleware: 'auth' }, query: {} }, { path: '/login', meta: {}, query: {} }, dashboardNext)
    expect(dashboardNext).toHaveBeenCalledWith({ path: '/onboarding/app', query: { to: '/dashboard' } })

    const appNext = vi.fn()
    await guard({ path: '/onboarding/app', fullPath: '/onboarding/app', meta: { middleware: 'auth' }, query: {} }, { path: '/login', meta: {}, query: {} }, appNext)
    expect(appNext).toHaveBeenCalledWith()

    // Already-authenticated navigation also skips /onboarding/name on phones.
    mocks.mainStore.auth = { id: 'user-mobile-1' }
    const authedDashboardNext = vi.fn()
    await guard({ path: '/dashboard', fullPath: '/dashboard', meta: { middleware: 'auth' }, query: {} }, { path: '/onboarding/app', meta: {}, query: {} }, authedDashboardNext)
    expect(authedDashboardNext).toHaveBeenCalledWith({ path: '/onboarding/app', query: { to: '/dashboard' } })
  })

  it('sends phone signups with an org but missing names to /onboarding/name on desktop', async () => {
    vi.stubGlobal('window', { location: { search: '' }, matchMedia: () => ({ matches: false }), screen: { width: 1440, height: 900 } })
    vi.stubGlobal('navigator', { userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/130.0.0.0 Safari/537.36' })
    setupNewSignup()
    mocks.organizationStore.organizations = [{ gid: 'org-1', name: 'Workspace' }]
    mocks.organizationStore.hasOrganizations = true
    const guard = await loadGuard()

    const dashboardNext = vi.fn()
    await guard({ path: '/dashboard', fullPath: '/dashboard', meta: { middleware: 'auth' }, query: {} }, { path: '/onboarding/app', meta: {}, query: {} }, dashboardNext)
    expect(dashboardNext).toHaveBeenCalledWith({ path: '/onboarding/name', query: { to: '/dashboard' } })
  })

  it('keeps the /onboarding/name gate on desktop browsers', async () => {
    vi.stubGlobal('window', { location: { search: '' }, matchMedia: () => ({ matches: false }), screen: { width: 1440, height: 900 } })
    vi.stubGlobal('navigator', { userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 Chrome/130.0.0.0 Safari/537.36' })
    setupNewSignup()
    const guard = await loadGuard()

    const appNext = vi.fn()
    await guard({ path: '/onboarding/app', fullPath: '/onboarding/app', meta: { middleware: 'auth' }, query: {} }, { path: '/login', meta: {}, query: {} }, appNext)
    expect(appNext).toHaveBeenCalledWith({ path: '/onboarding/name', query: { to: '/onboarding/app' } })
  })
})
