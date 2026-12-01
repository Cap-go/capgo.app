import { describe, expect, it, vi } from 'vitest'

// A user who created their own org (with one app still in onboarding) and then
// got a pending invite to a second org. The guard used to send every page to
// /onboarding/invitation and then send /onboarding/invitation back to the
// app's Getting started page, so navigation never settled and login hung.
const USER_ID = '00000000-0000-4000-8000-000000000001'
const OWN_ORG = { gid: 'org-own', role: 'super_admin', is_invite: false, name: 'Own org' }
const INVITE_ORG = { gid: 'org-invite', role: 'invite_super_admin', is_invite: true, name: 'Invite org' }

const state = vi.hoisted(() => ({
  mainStore: {
    auth: undefined as unknown,
    user: undefined as unknown,
    isAdmin: false,
    plans: [] as unknown[],
    resolvePlatformAdminStatus: async () => {},
  },
  organizationStore: {
    organizations: [] as Array<{ gid: string, role: string, is_invite: boolean, name: string }>,
    hasOrganizations: true,
    fetchOrganizations: async () => {},
    dedupFetchOrganizations: async () => {},
  },
}))

vi.mock('~/services/loader', () => ({
  hideLoader: vi.fn(),
}))

vi.mock('~/services/posthog', () => ({
  setUser: vi.fn(),
}))

vi.mock('~/services/storage', () => ({
  createSignedImageUrl: vi.fn(async (value: string) => value),
  getImmediateImageUrl: (value?: string | null) => value ?? '',
}))

vi.mock('~/services/tracking', () => ({
  sendEvent: vi.fn().mockResolvedValue(undefined),
}))

vi.mock('~/services/websiteAuthCookie', () => ({
  clearWebsitePaidUserCookie: vi.fn(),
}))

vi.mock('~/services/console', () => {
  const sessionUser = {
    id: USER_ID,
    email: 'owner@example.com',
    email_confirmed_at: '2026-11-22T21:01:48.177Z',
    created_at: '2026-11-22T21:01:48.164Z',
    app_metadata: { provider: 'email', providers: ['email'] },
  }
  const client = {
    auth: {
      getClaims: async () => ({ data: { claims: { sub: USER_ID } } }),
      getSession: async () => ({ data: { session: { access_token: 'token', user: sessionUser } } }),
      mfa: {
        getAuthenticatorAssuranceLevel: async () => ({ data: { currentLevel: 'aal1', nextLevel: 'aal1' }, error: null }),
      },
      signOut: vi.fn(),
      onAuthStateChange: vi.fn(),
    },
    rpc: async (name: string) => (name === 'is_account_disabled' ? { data: false, error: null } : { data: null, error: null }),
    from: (table: string) => ({
      select: () => ({
        eq: () => ({
          maybeSingle: async () => ({
            data: { id: USER_ID, email: 'owner@example.com', first_name: 'Max', last_name: 'Owner', image_url: null, onboarding: null },
            error: null,
          }),
          limit: async () => ({
            data: table === 'apps'
              ? [{ app_id: 'com.example.app', need_onboarding: true, onboarding: null }]
              : [],
            error: null,
          }),
        }),
      }),
    }),
  }
  return {
    getLocalConfig: () => ({ apiHost: 'https://api.capgo.test' }),
    getPlans: async () => [],
    useConsole: () => client,
  }
})

vi.mock('~/services/nativeCompliance', () => ({
  isNativeAppStoreContext: () => false,
}))

vi.mock('~/stores/main', () => ({
  useMainStore: () => state.mainStore,
}))

vi.mock('~/stores/organization', () => ({
  isPendingOrganizationInvite: (org: { is_invite?: boolean | null, role: string }) => org.is_invite ?? org.role.startsWith('invite'),
  useOrganizationStore: () => state.organizationStore,
}))

interface Location { path: string, fullPath: string, query: Record<string, string>, meta: { middleware: string } }

function toLocation(target: string | { path: string, query?: Record<string, string> }): Location {
  const path = typeof target === 'string' ? target : target.path
  const query = typeof target === 'string' ? {} : (target.query ?? {})
  const search = new URLSearchParams(query).toString()
  return { path, fullPath: search ? `${path}?${search}` : path, query, meta: { middleware: 'auth' } }
}

async function getGuard() {
  const router = { beforeEach: vi.fn() }
  const { install } = await import('../src/modules/auth.ts')
  install({ router } as never)
  return router.beforeEach.mock.calls[0][0]
}

// Follow guard redirects like vue-router does, and stop once a navigation is accepted.
async function navigate(guard: Awaited<ReturnType<typeof getGuard>>, start: string, maxHops = 10) {
  const hops: string[] = []
  let to = toLocation(start)
  let from = toLocation('/login')
  for (let hop = 0; hop < maxHops; hop++) {
    hops.push(to.path)
    let result: unknown = 'pending'
    await guard(to, from, (value?: unknown) => {
      result = value
    })
    if (result === undefined)
      return { hops, settled: true }
    if (result === false)
      return { hops, settled: false }
    from = to
    to = toLocation(result as string | { path: string, query?: Record<string, string> })
  }
  return { hops, settled: false }
}

describe('auth guard with a pending invite and an app still in onboarding', () => {
  it('settles on the invitation page instead of bouncing to Getting started', async () => {
    state.mainStore.auth = undefined
    state.mainStore.user = undefined
    state.organizationStore.organizations = [OWN_ORG, INVITE_ORG]
    state.organizationStore.hasOrganizations = true

    const guard = await getGuard()
    const result = await navigate(guard, '/dashboard')

    expect(result).toEqual({ hops: ['/dashboard', '/onboarding/invitation'], settled: true })
  })

  it('still resumes Getting started once no invite is pending', async () => {
    state.mainStore.auth = undefined
    state.mainStore.user = undefined
    state.organizationStore.organizations = [OWN_ORG]
    state.organizationStore.hasOrganizations = true

    const guard = await getGuard()
    const result = await navigate(guard, '/dashboard')

    expect(result).toEqual({ hops: ['/dashboard', '/app/com.example.app/getting-started'], settled: true })
  })
})
