import { describe, expect, it, vi } from 'vitest'

function createTestContext() {
  return {
    mainStore: {
      auth: undefined,
      user: undefined,
      isAdmin: false,
      plans: [],
    },
    organizationStore: {
      organizations: [],
      hasOrganizations: false,
      fetchOrganizations: vi.fn(async () => {}),
      dedupFetchOrganizations: vi.fn(async () => {}),
    },
    mockGetClaims: vi.fn().mockResolvedValue({ data: { claims: null } }),
    mockGetSession: vi.fn().mockResolvedValue({ data: { session: null } }),
    mockGetAuthenticatorAssuranceLevel: vi.fn().mockResolvedValue({
      data: { currentLevel: 'aal1', nextLevel: 'aal1' },
      error: null,
    }),
    mockRpc: vi.fn(),
    mockHideLoader: vi.fn(),
  }
}

const context = createTestContext()

vi.mock('~/services/loader', () => ({
  hideLoader: () => context.mockHideLoader(),
}))

vi.mock('~/services/posthog', () => ({ setUser: vi.fn() }))

vi.mock('~/services/storage', () => ({
  createSignedImageUrl: vi.fn(async (value: string) => value),
  getImmediateImageUrl: vi.fn((value: string | null) => value),
}))

vi.mock('~/services/tracking', () => ({ sendEvent: vi.fn() }))
vi.mock('~/services/affonso', () => ({ sendAffonsoSignup: vi.fn() }))
vi.mock('~/services/signupAttribution', () => ({ applySignupAttributionToPostHog: vi.fn() }))
vi.mock('~/services/websiteAuthCookie', () => ({ clearWebsitePaidUserCookie: vi.fn() }))
vi.mock('~/services/chartDataCache', () => ({ clearChartDataCache: vi.fn() }))

vi.mock('~/services/console', () => ({
  getLocalConfig: () => ({ apiHost: 'https://api.capgo.test' }),
  getPlans: vi.fn(async () => []),
  useConsole: () => ({
    auth: {
      getClaims: context.mockGetClaims,
      getSession: context.mockGetSession,
      mfa: { getAuthenticatorAssuranceLevel: context.mockGetAuthenticatorAssuranceLevel },
    },
    from: vi.fn(),
    rpc: context.mockRpc,
  }),
}))

vi.mock('~/stores/main', () => ({ useMainStore: () => context.mainStore }))
vi.mock('~/stores/organization', () => ({
  isPendingOrganizationInvite: () => false,
  useOrganizationStore: () => context.organizationStore,
}))

async function getGuard() {
  const router = { beforeEach: vi.fn() }
  const { install } = await import('../src/modules/auth.ts')
  install({ router } as never)
  return router.beforeEach.mock.calls[0]?.[0]
}

describe('desktop handoff auth guard', () => {
  it('strips auth hash tokens from ?to= when redirecting to login', async () => {
    const guard = await getGuard()
    const next = vi.fn()
    await guard(
      {
        path: '/onboarding/app',
        fullPath: '/onboarding/app#access_token=fake-token&refresh_token=fake-refresh',
        meta: { middleware: 'auth' },
        query: {},
      },
      { path: '/', fullPath: '/', meta: {}, query: {} },
      next,
    )
    expect(next).toHaveBeenCalledWith({ path: '/login', query: { to: '/onboarding/app' } })
  })

  it('preserves non-auth deep-link hash anchors in ?to= when redirecting to login', async () => {
    const guard = await getGuard()
    const next = vi.fn()
    await guard(
      {
        path: '/settings/organization/plans',
        fullPath: '/settings/organization/plans#credit-pricing',
        meta: { middleware: 'auth' },
        query: {},
      },
      { path: '/', fullPath: '/', meta: {}, query: {} },
      next,
    )
    expect(next).toHaveBeenCalledWith({ path: '/login', query: { to: '/settings/organization/plans#credit-pricing' } })
  })
})