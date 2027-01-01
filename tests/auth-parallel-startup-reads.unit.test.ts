import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fakeJwt, memoryStorage } from './console-auth-fixtures'

// On a full page load the guard sends its reads next to the /user check of the stored token,
// and applies nothing until that check confirms the token. The auth client, the console client
// and the stores are the real ones: only the network and the side-effect services are fakes.

const setUser = vi.fn()
const sendEvent = vi.fn(async () => null)
const setWebsitePaidUserCookie = vi.fn()

vi.mock('~/services/loader', () => ({ hideLoader: vi.fn(async () => {}) }))
vi.mock('~/services/posthog', () => ({ setUser, reset: vi.fn() }))
vi.mock('~/services/tracking', () => ({ sendEvent }))
vi.mock('~/services/affonso', () => ({ sendAffonsoSignup: vi.fn(async () => {}) }))
vi.mock('~/services/signupAttribution', () => ({ applySignupAttributionToPostHog: vi.fn() }))
vi.mock('~/services/websiteAuthCookie', () => ({
  clearWebsitePaidUserCookie: vi.fn(),
  setWebsitePaidUserCookie,
  syncWebsitePaidUserCookieFromOrganizations: vi.fn(),
}))

const SESSION_KEY = 'capgo.console.auth'
const EARLY_READS = ['get_orgs_v7', 'is_account_disabled', 'is_platform_admin', 'plans', 'users']
const DASHBOARD = { path: '/dashboard', fullPath: '/dashboard', meta: { middleware: 'auth' }, query: {} }
const APPS = { ...DASHBOARD, name: '/apps', path: '/apps', fullPath: '/apps' }
const BILLING = { ...DASHBOARD, path: '/settings/organization/plans', fullPath: '/settings/organization/plans' }
const LOGIN = { path: '/login', query: { to: '/dashboard' } }

function storedSession(id = 'user-1', { expiresIn = 3600, user = {} }: { expiresIn?: number, user?: Record<string, unknown> } = {}) {
  return {
    access_token: fakeJwt({ sub: id }, expiresIn),
    refresh_token: `refresh-${id}`,
    token_type: 'bearer',
    expires_in: expiresIn,
    expires_at: Math.floor(Date.now() / 1000) + expiresIn,
    user: {
      aud: 'authenticated',
      id,
      email: `${id}@example.com`,
      email_confirmed_at: '2026-01-01T00:00:00.000Z',
      created_at: '2026-01-01T00:00:00.000Z',
      app_metadata: { provider: 'email', providers: ['email'] },
      user_metadata: {},
      factors: [],
      ...user,
    },
  }
}

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })
}

const row = (data: unknown) => () => json({ data, error: null, count: null, status: 200 })
const refused = () => json({ error_code: 'bad_jwt', msg: 'invalid JWT' }, 401)

type Answer = () => Response | Promise<Response>
let answers: Record<string, Answer>
let requests: { name: string, path: string, token: string | null }[]
let storage: Storage

/** Answers `name` only when released, to choose the order the network answers in. */
function hold(name: string) {
  const answer = answers[name]!
  let release!: () => void
  const gate = new Promise<void>((resolve) => {
    release = resolve
  })
  answers[name] = async () => {
    await gate
    return answer()
  }
  return () => release()
}

function sent(...names: string[]) {
  return requests.map(request => request.name).filter(name => names.length === 0 || names.includes(name)).sort()
}

function settle() {
  return new Promise<void>((resolve) => {
    setTimeout(resolve, 5)
  })
}

async function load(session: ReturnType<typeof storedSession> | null) {
  if (session)
    storage.setItem(SESSION_KEY, JSON.stringify(session))
  const { createPinia, setActivePinia } = await import('pinia')
  setActivePinia(createPinia())
  const router = { beforeEach: vi.fn() }
  const { install } = await import('../src/modules/auth.ts')
  const { useMainStore } = await import('../src/stores/main.ts')
  const { useOrganizationStore } = await import('../src/stores/organization.ts')
  install({ router } as never)
  const guard = router.beforeEach.mock.calls[0]![0]
  const next = vi.fn()
  return {
    main: useMainStore(),
    organizations: useOrganizationStore(),
    next,
    navigate: (to: object = DASHBOARD, callback = next) => guard(to, { path: '/', fullPath: '/', meta: {}, query: {} }, callback) as Promise<void>,
  }
}

function expectNothingApplied({ main, organizations }: Awaited<ReturnType<typeof load>>) {
  expect(main.user).toBeUndefined()
  expect(main.plans).toEqual([])
  expect(main.isAdmin).toBe(false)
  expect(organizations.organizations).toEqual([])
  expect(organizations.currentOrganization).toBeUndefined()
  expect(setUser).not.toHaveBeenCalled()
  expect(sendEvent).not.toHaveBeenCalled()
  expect(setWebsitePaidUserCookie).not.toHaveBeenCalled()
  expect(Array.from({ length: storage.length }, (_, index) => storage.key(index)).filter(key => key !== SESSION_KEY)).toEqual([])
}

describe('auth guard startup reads on a full page load', () => {
  const unhandled = vi.fn()

  beforeEach(() => {
    vi.resetModules()
    vi.clearAllMocks()
    vi.spyOn(console, 'error').mockImplementation(() => {})
    process.on('unhandledRejection', unhandled)
    storage = memoryStorage()
    requests = []
    answers = {
      'user': () => json({ id: 'user-1' }),
      'is_account_disabled': row(false),
      'users': row({ id: 'user-1', email: 'user-1@example.com', first_name: 'Example', last_name: 'User', image_url: null, onboarding: { profile_completed_at: '2026-01-01T00:00:00.000Z' } }),
      'plans': () => json([{ name: 'Solo' }]),
      'get_orgs_v7': row([{ gid: 'org-1', name: 'Example org', role: 'org_super_admin', app_count: 1, paying: true, logo: null }]),
      'is_platform_admin': row(true),
      'verify_mfa': row(false),
      'apps': row([]),
      'provision-user': () => json({ success: true }),
    }
    vi.stubGlobal('localStorage', storage)
    vi.stubGlobal('fetch', vi.fn(async (input: unknown, init?: RequestInit) => {
      const path = new URL(String(input), 'https://api.example.com').pathname
      const name = path.endsWith('/console/query') ? JSON.parse(String(init?.body)).name : path.split('/').pop()
      requests.push({ name, path, token: new Headers(init?.headers).get('Authorization')?.replace('Bearer ', '') ?? null })
      return (answers[name] ?? row(null))()
    }))
  })

  afterEach(async () => {
    await settle()
    process.off('unhandledRejection', unhandled)
    expect(unhandled).not.toHaveBeenCalled()
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  it('opens the trailing-slash Apps route while pricing is pending', async () => {
    const { createMemoryHistory, createRouter } = await import('vue-router')
    const router = createRouter({
      history: createMemoryHistory(),
      routes: [{ path: '/apps', name: '/apps', component: {}, meta: APPS.meta }],
    })
    const release = hold('plans')
    const page = await load(storedSession())
    const navigation = page.navigate(router.resolve('/apps/'))
    try {
      await settle()
      expect(page.next).toHaveBeenCalledTimes(1)
      expect(page.main.pendingPlans?.background).toBe(true)
    }
    finally {
      release()
      await navigation
    }
  })

  it('opens apps while pricing is pending but makes billing wait for the same read', async () => {
    const release = hold('plans')
    const page = await load(storedSession())
    await page.navigate(APPS)
    await page.navigate(APPS)
    expect(page.next.mock.calls).toEqual([[], []])
    expect(page.main.plans).toEqual([])

    const billing = page.navigate(BILLING)
    await settle()
    expect(page.next).toHaveBeenCalledTimes(2)
    release()
    await billing
    expect(page.next.mock.calls).toEqual([[], [], []])
    expect(page.main.plans).toEqual([{ name: 'Solo' }])
    expect(sent('plans')).toEqual(['plans'])
  })

  it.each([true, false])('retries stalled foreground pricing before billing (via apps: %s)', async (viaApps) => {
    const release = hold('plans')
    const page = await load(storedSession())
    const first = page.navigate(DASHBOARD)
    await settle()
    expect(sent('plans')).toHaveLength(1)
    expect(page.next).not.toHaveBeenCalled()

    answers.plans = () => json([{ name: 'Team' }])
    if (viaApps)
      await page.navigate(APPS)
    const billing = page.navigate(BILLING)
    try {
      await vi.waitFor(() => expect(page.next).toHaveBeenCalledTimes(viaApps ? 2 : 1))
      expect(sent('plans')).toHaveLength(2)
      expect(page.main.plans).toEqual([{ name: 'Team' }])
    }
    finally {
      release()
      await Promise.all([first, billing])
    }
    expect(page.main.plans).toEqual([{ name: 'Team' }])
  })

  it.each([false, true])('retries a failed Apps read for waiting billing only in the same session (logout: %s)', async (logout) => {
    answers.plans = () => Promise.reject(new Error('offline'))
    const release = hold('plans')
    const page = await load(storedSession())
    await page.navigate(APPS)
    answers.plans = () => json([{ name: 'Team' }])
    const billing = page.navigate(BILLING)
    await settle()
    expect(page.next).toHaveBeenCalledTimes(1)
    expect(sent('plans')).toHaveLength(1)
    if (logout)
      await page.main.logout()
    release()
    await billing
    expect(sent('plans')).toHaveLength(logout ? 1 : 2)
    expect(page.main.plans).toEqual(logout ? [] : [{ name: 'Team' }])
  })

  it('discards a foreground retry that completes after logout', async () => {
    answers.plans = () => json([], 503)
    const fail = hold('plans')
    const page = await load(storedSession())
    await page.navigate(APPS)
    answers.plans = () => json([{ name: 'Team' }])
    const release = hold('plans')
    const billing = page.navigate(BILLING)
    await settle()
    fail()
    await vi.waitFor(() => expect(sent('plans')).toHaveLength(2))
    expect(page.next).toHaveBeenCalledTimes(1)
    await page.main.logout()
    release()
    await billing
    expect(page.main.plans).toEqual([])
    expect(page.main.pendingPlans).toBeUndefined()
  })

  it('retries a dropped pricing request on the next route', async () => {
    answers.plans = () => Promise.reject(new Error('offline'))
    const page = await load(storedSession())
    await page.navigate(APPS)
    expect(page.main.plans).toEqual([])
    answers.plans = () => json([{ name: 'Team' }])
    await page.navigate(BILLING)
    expect(page.main.plans).toEqual([{ name: 'Team' }])
    expect(sent('plans')).toHaveLength(2)
  })

  it.each([false, true])('retries timed-out Apps pricing for billing (already waiting: %s)', async (waiting) => {
    const page = await load(storedSession())
    const fetch = globalThis.fetch
    vi.stubGlobal('fetch', (input: RequestInfo | URL, init?: RequestInit) => {
      if (!String(input).endsWith('/private/plans') || !init?.signal)
        return fetch(input, init)
      return new Promise<Response>((_, reject) => {
        init?.signal?.addEventListener('abort', () => reject(new Error('aborted')))
      })
    })
    vi.useFakeTimers()
    try {
      await page.navigate(APPS)
      expect(page.main.pendingPlans).toBeDefined()
      const billing = waiting ? page.navigate(BILLING) : undefined
      await vi.advanceTimersByTimeAsync(14_999)
      expect(page.next).toHaveBeenCalledTimes(1)
      expect(sent('plans')).toHaveLength(0)
      await vi.advanceTimersByTimeAsync(1)
      if (!waiting) {
        expect(page.main.pendingPlans).toBeUndefined()
        expect(page.main.plans).toEqual([])
      }
      await (billing ?? page.navigate(BILLING))
      expect(page.main.pendingPlans).toBeUndefined()
      expect(sent('plans')).toHaveLength(1)
      expect(page.main.plans).toEqual([{ name: 'Solo' }])
    }
    finally {
      vi.useRealTimers()
      vi.stubGlobal('fetch', fetch)
    }
  })

  it.each(['logout', 'cross-tab logout', 'cross-tab switch', 'same user signs back in', 'metadata change'])('drops early pricing across MFA on %s', async (change) => {
    const tab = Object.assign(new EventTarget(), { location: new URL('https://console.example.com/apps') })
    if (change.startsWith('cross-tab'))
      vi.stubGlobal('window', tab)
    answers.verify_mfa = row(true)
    const release = hold('verify_mfa')
    const page = await load(storedSession('user-1', { user: { factors: [{ id: 'factor-1', factor_type: 'totp', status: 'verified' }] } }))
    const navigation = page.navigate(APPS)
    await vi.waitFor(() => expect(sent('verify_mfa')).toHaveLength(1))
    expect(page.main.pendingPlans).toBeUndefined()
    const user = page.main.auth!
    if (change.startsWith('cross-tab')) {
      if (change === 'cross-tab switch')
        storage.setItem(SESSION_KEY, JSON.stringify(storedSession('user-2')))
      else
        storage.removeItem(SESSION_KEY)
      tab.dispatchEvent(Object.assign(new Event('storage'), { key: SESSION_KEY }))
    }
    else if (change === 'metadata change') {
      page.main.auth = { ...user, email_confirmed_at: undefined }
    }
    else {
      await page.main.logout()
      if (change === 'same user signs back in')
        page.main.auth = { ...user }
    }
    release()
    await navigation
    expect(page.main.plans).toEqual([])
    expect(page.main.pendingPlans).toBeUndefined()
  })

  it.each(['is_account_disabled', 'users'])('does not start returning-user pricing after logout during %s', async (name) => {
    const session = storedSession()
    const page = await load(session)
    page.main.auth = session.user
    const release = hold(name)
    const navigation = page.navigate(BILLING)
    await vi.waitFor(() => expect(sent(name)).toHaveLength(1))
    await page.main.logout()
    release()
    await navigation
    expect(sent('plans')).toEqual([])
    expect(page.main.plans).toEqual([])
  })

  it('does not let a stale billing guard join the new session’s Apps request', async () => {
    const session = storedSession()
    const page = await load(session)
    page.main.auth = session.user
    const release = hold('users')
    const billing = page.navigate(BILLING)
    await vi.waitFor(() => expect(sent('users')).toHaveLength(1))
    page.main.auth = undefined
    page.main.auth = { ...session.user }
    const pending = { promise: Promise.resolve([]), background: true, retryOnEmpty: false }
    page.main.pendingPlans = pending
    release()
    await billing
    expect(pending.retryOnEmpty).toBe(false)
    expect(page.main.pendingPlans).toBe(pending)
  })

  it('detaches pending Apps pricing on a same-user metadata change', async () => {
    const release = hold('plans')
    const page = await load(storedSession())
    await page.navigate(APPS)
    const request = page.main.pendingPlans?.promise
    page.main.auth = { ...page.main.auth!, email_confirmed_at: undefined }
    expect(page.main.pendingPlans).toBeUndefined()
    release()
    await request
    expect(page.main.plans).toEqual([])
  })

  it('discards pending pricing when another tab replaces the signed-in account', async () => {
    const tab = Object.assign(new EventTarget(), { location: new URL('https://console.example.com/apps') })
    vi.stubGlobal('window', tab)
    const release = hold('plans')
    const page = await load(storedSession())
    await page.navigate(APPS)
    const request = page.main.pendingPlans?.promise
    expect(request).toBeDefined()
    storage.setItem(SESSION_KEY, JSON.stringify(storedSession('user-2')))
    tab.dispatchEvent(Object.assign(new Event('storage'), { key: SESSION_KEY }))
    release()
    await request
    expect(page.main.plans).toEqual([])
    expect(page.main.pendingPlans).toBeUndefined()
  })

  it('ignores a pricing response after logout', async () => {
    const release = hold('plans')
    const page = await load(storedSession())
    await page.navigate(APPS)
    const request = page.main.pendingPlans?.promise
    expect(request).toBeDefined()
    await page.main.logout()
    expect(page.main.pendingPlans).toBeUndefined()
    release()
    await request
    expect(page.main.plans).toEqual([])
  })

  it('still waits for the disabled account check on apps', async () => {
    answers.is_account_disabled = row(true)
    const release = hold('is_account_disabled')
    const page = await load(storedSession())
    const navigation = page.navigate(APPS)
    await settle()
    expect(page.next).not.toHaveBeenCalled()
    release()
    await navigation
    expect(page.next).toHaveBeenCalledWith(expect.objectContaining({ path: '/accountDisabled' }))
  })

  it('sends every read while the /user check is still pending', async () => {
    const confirm = hold('user')
    const page = await load(storedSession())
    const navigation = page.navigate()
    await settle()

    expect(sent()).toEqual([...EARLY_READS, 'user'].sort())

    confirm()
    await navigation
  })

  it('applies nothing until the token is confirmed, then uses the answers without asking again', async () => {
    const confirm = hold('user')
    const page = await load(storedSession())
    const navigation = page.navigate()
    await settle()

    expectNothingApplied(page)
    expect(page.main.auth).toBeUndefined()
    expect(page.next).not.toHaveBeenCalled()

    confirm()
    await navigation

    expect(page.next.mock.calls).toEqual([[]])
    expect(page.main.auth?.id).toBe('user-1')
    expect(page.main.user?.id).toBe('user-1')
    expect(page.main.plans).toEqual([{ name: 'Solo' }])
    expect(page.main.isAdmin).toBe(true)
    expect(page.organizations.currentOrganization?.gid).toBe('org-1')
    expect(setUser).toHaveBeenCalledTimes(1)
    expect(sent('user', ...EARLY_READS)).toEqual([...EARLY_READS, 'user'].sort())
  })

  it('drops the answers when the token is refused, whether they come before or after', async () => {
    const releaseOrganizations = hold('get_orgs_v7')
    answers.user = refused
    // A dropped read may fail too: it must not surface anywhere.
    answers.is_platform_admin = refused
    const page = await load(storedSession())
    await page.navigate()

    expect(page.next.mock.calls).toEqual([[LOGIN]])
    releaseOrganizations()
    await settle()
    expectNothingApplied(page)
    expect(page.next).toHaveBeenCalledTimes(1)
  })

  it('sends nothing when signed out', async () => {
    const page = await load(null)
    await page.navigate()

    expect(requests).toEqual([])
    expect(page.next.mock.calls).toEqual([[LOGIN]])
  })

  it('refreshes an expired token first and never sends a read with the old one', async () => {
    const fresh = storedSession()
    answers.token = () => json(fresh)
    const page = await load(storedSession('user-1', { expiresIn: -60 }))
    await page.navigate()

    expect(page.next.mock.calls).toEqual([[]])
    // A token the provider just issued needs no /user check.
    expect(sent('token', 'user', ...EARLY_READS)).toEqual([...EARLY_READS, 'token'].sort())
    expect(requests.filter(request => EARLY_READS.includes(request.name) && request.name !== 'plans').map(request => request.token)).toEqual(Array.from({ length: 4 }).fill(fresh.access_token))
  })

  it.each([
    ['refused', () => json({ error_code: 'refresh_token_not_found', msg: 'Invalid Refresh Token' }, 400)],
    ['unreachable', () => Promise.reject(new TypeError('Failed to fetch'))],
  ])('sends no read when the refresh of an expired token is %s', async (_name, answer) => {
    answers.token = answer
    const page = await load(storedSession('user-1', { expiresIn: -60 }))
    await page.navigate()

    expect(sent(...EARLY_READS)).toEqual([])
    expect(page.next.mock.calls).toEqual([[LOGIN]])
    expectNothingApplied(page)
  })

  it('lets a transient /user failure through with one request per read', async () => {
    answers.user = () => json({ msg: 'unavailable' }, 500)
    const page = await load(storedSession())
    await page.navigate()

    expect(page.next.mock.calls).toEqual([[]])
    expect(sent(...EARLY_READS)).toEqual(EARLY_READS)
  })

  it.each([
    ['users', { path: '/login', query: { profile_unavailable: '1', to: '/dashboard' } }],
    ['get_orgs_v7', undefined],
    ['is_account_disabled', undefined],
    ['is_platform_admin', undefined],
    ['plans', undefined],
  ])('keeps the session when only %s answers 401', async (name, target) => {
    answers[name] = refused
    const page = await load(storedSession())
    await page.navigate()

    expect(page.next.mock.calls).toEqual([target ? [target] : []])
    expect(storage.getItem(SESSION_KEY)).not.toBeNull()
    expect(page.main.auth?.id).toBe('user-1')
  })

  it('drops the answers when another tab signs in as someone else during the check', async () => {
    const tab = Object.assign(new EventTarget(), { location: new URL('https://console.example.com/dashboard') })
    vi.stubGlobal('window', tab)
    const confirm = hold('user')
    const page = await load(storedSession())
    const navigation = page.navigate()
    await settle()

    storage.setItem(SESSION_KEY, JSON.stringify(storedSession('user-2')))
    tab.dispatchEvent(Object.assign(new Event('storage'), { key: SESSION_KEY }))
    confirm()
    await navigation

    expect(page.next.mock.calls).toEqual([[LOGIN]])
    expectNothingApplied(page)
  })

  it('drops the answers when MFA is still required', async () => {
    const page = await load(storedSession('user-1', { user: { factors: [{ id: 'factor-1', factor_type: 'totp', status: 'verified' }] } }))
    await page.navigate()

    expect(page.next.mock.calls).toEqual([[LOGIN]])
    expectNothingApplied(page)
  })

  it('sends a disabled account to its page', async () => {
    answers.is_account_disabled = row(true)
    const page = await load(storedSession())
    await page.navigate()

    expect(page.next.mock.calls).toEqual([[{ path: '/accountDisabled', query: { to: '/dashboard' } }]])
    expect(sent('is_account_disabled')).toHaveLength(1)
  })

  it('lists the organizations of an SSO user only after provisioning', async () => {
    const confirm = hold('user')
    const page = await load(storedSession('user-1', { user: { app_metadata: { provider: 'sso:example', providers: ['sso:example'] } } }))
    const navigation = page.navigate()
    await settle()
    expect(sent()).toEqual([...EARLY_READS.filter(name => name !== 'get_orgs_v7'), 'user'].sort())

    confirm()
    await navigation
    const names = requests.map(request => request.name)
    expect(names.indexOf('get_orgs_v7')).toBeGreaterThan(names.indexOf('provision-user'))
    expect(names.indexOf('provision-user')).toBeGreaterThan(-1)
    expect(sent(...EARLY_READS)).toEqual(EARLY_READS)
  })

  it('does not send the early reads twice when a second navigation starts during the check', async () => {
    const confirm = hold('user')
    const page = await load(storedSession())
    const first = page.navigate()
    const second = page.navigate({ ...DASHBOARD, path: '/apps', fullPath: '/apps' }, vi.fn())
    await settle()
    expect(sent()).toEqual([...EARLY_READS, 'user'].sort())

    confirm()
    await Promise.all([first, second])
    expect(page.main.user?.id).toBe('user-1')
  })

  describe('a user without organization', () => {
    // Signed up just now: no names yet, so every page leads to About you.
    const NEW_USER = { id: 'user-1', email: 'user-1@example.com', first_name: '', last_name: '', image_url: null, onboarding: {} }
    const NAMED_USER = { ...NEW_USER, first_name: 'Example', last_name: 'User', onboarding: { profile_completed_at: '2026-01-01T00:00:00.000Z' } }
    const PENDING_INVITE = { gid: 'org-2', name: 'Inviting org', role: 'invite_org_member', is_invite: true, app_count: 0, paying: true, logo: null }

    // The real router: what it hands to the guard on a redirect is what this relies on.
    async function openRouter(session = storedSession()) {
      const { createMemoryHistory, createRouter } = await import('vue-router')
      const router = createRouter({
        history: createMemoryHistory(),
        routes: ['/dashboard', '/apps', '/onboarding/name', '/onboarding/app', '/onboarding/invitation', '/app/:app/getting-started'].map(path => ({ path, component: {}, meta: { middleware: 'auth' } })).concat({ path: '/login', component: {}, meta: {} as never }),
      })
      storage.setItem(SESSION_KEY, JSON.stringify(session))
      const { createPinia, setActivePinia } = await import('pinia')
      setActivePinia(createPinia())
      const { install } = await import('../src/modules/auth.ts')
      install({ router } as never)
      const { useMainStore } = await import('../src/stores/main.ts')
      return { main: useMainStore(), router }
    }

    beforeEach(() => {
      answers.is_platform_admin = row(false)
      answers.get_orgs_v7 = row([])
      answers.users = row(NEW_USER)
    })

    it('reads the empty list once per navigation, redirects included, and again on the next one', async () => {
      const { main, router } = await openRouter()
      await router.push('/dashboard')
      expect(router.currentRoute.value.fullPath).toBe('/onboarding/name?to=/dashboard')
      expect(sent('get_orgs_v7', 'is_platform_admin')).toEqual(['get_orgs_v7', 'is_platform_admin'])

      requests = []
      main.user = NAMED_USER as never
      await router.replace('/dashboard')
      expect(router.currentRoute.value.fullPath).toBe('/onboarding/app?to=/dashboard')
      expect(sent('get_orgs_v7')).toHaveLength(1)

      requests = []
      await router.push('/apps')
      expect(sent('get_orgs_v7')).toHaveLength(1)
    })

    it('shows an invitation that arrives right after the empty list was read', async () => {
      answers.users = row(NAMED_USER)
      const { router } = await openRouter()
      await router.push('/dashboard')
      expect(router.currentRoute.value.path).toBe('/onboarding/app')
      answers.get_orgs_v7 = row([PENDING_INVITE])
      await router.push('/dashboard')
      expect(router.currentRoute.value.path).toBe('/onboarding/invitation')
    })

    it('reads the list again on the next navigation when the read failed', async () => {
      answers.users = row(NAMED_USER)
      answers.get_orgs_v7 = () => json({ data: null, error: { message: 'unavailable' }, count: null, status: 500 }, 500)
      const { router } = await openRouter()
      await router.push('/dashboard')
      expect(router.currentRoute.value.path).toBe('/dashboard')
      answers.get_orgs_v7 = row([PENDING_INVITE])
      await router.push('/apps')
      expect(router.currentRoute.value.path).toBe('/onboarding/invitation')
    })

    it('shares the empty read with one redirect only', async () => {
      const { router } = await openRouter()
      // A second navigation of the same kind right behind the first one.
      const first = router.push('/dashboard')
      await first
      requests = []
      await router.push('/dashboard?again=1')
      expect(router.currentRoute.value.path).toBe('/onboarding/name')
      expect(sent('get_orgs_v7')).toHaveLength(1)
    })

    it('ignores the empty read after a sign-out during the redirect', async () => {
      answers.users = row(NAMED_USER)
      const release = hold('is_platform_admin')
      const { main, router } = await openRouter()
      const navigation = router.push('/dashboard')
      await settle()
      expect(sent('get_orgs_v7')).toHaveLength(1)
      await main.logout()
      release()
      await navigation
      expect(router.currentRoute.value.path).toBe('/login')
      expect(sent('get_orgs_v7')).toHaveLength(1)
    })

    it('reads the list of the new user when the user changes during the redirect', async () => {
      const tab = Object.assign(new EventTarget(), { location: new URL('https://console.example.com/dashboard') })
      vi.stubGlobal('window', tab)
      answers.users = row(NAMED_USER)
      const release = hold('is_platform_admin')
      const { main, router } = await openRouter()
      const navigation = router.push('/dashboard')
      await settle()
      const other = storedSession('user-2')
      answers.user = () => json({ id: 'user-2' })
      storage.setItem(SESSION_KEY, JSON.stringify(other))
      tab.dispatchEvent(Object.assign(new Event('storage'), { key: SESSION_KEY }))
      release()
      await navigation
      expect(main.auth?.id).toBe('user-2')
      expect(requests.filter(request => request.name === 'get_orgs_v7').map(request => request.token)).toEqual([expect.any(String), other.access_token])
    })

    it.each([['/onboarding/name', () => row(NEW_USER)], ['/dashboard', () => row(NAMED_USER)]])('keeps an admin without organization on %s', async (path, user) => {
      answers.users = user()
      answers.is_platform_admin = row(true)
      const { main, router } = await openRouter()
      await router.push('/dashboard')
      expect(router.currentRoute.value.path).toBe(path)
      expect(main.isAdmin).toBe(true)
    })

    it('asks for the admin status again after the redirect when it failed', async () => {
      answers.is_platform_admin = () => {
        answers.is_platform_admin = row(true)
        return refused()
      }
      const { main, router } = await openRouter()
      await router.push('/dashboard')
      expect(router.currentRoute.value.path).toBe('/onboarding/name')
      expect(main.isAdmin).toBe(true)
    })

    it('always reads the list on a forced reload', async () => {
      const { router } = await openRouter()
      await router.push('/dashboard')
      answers.get_orgs_v7 = row([PENDING_INVITE])
      const { useOrganizationStore } = await import('../src/stores/organization.ts')
      await useOrganizationStore().fetchOrganizations()
      expect(useOrganizationStore().organizations).toHaveLength(1)
      await router.push('/apps')
      expect(router.currentRoute.value.path).toBe('/onboarding/name')
      expect(router.currentRoute.value.query.to).toBe('/onboarding/invitation?to=/apps')
    })

    it.each([
      ['an organization', { gid: 'org-1', name: 'Example org', role: 'org_super_admin', app_count: 1, paying: true, logo: null }, '/app/com.example.app/getting-started'],
      ['an invitation only', PENDING_INVITE, '/onboarding/invitation'],
    ])('never applies to a user with %s who is redirected', async (_name, organization, target) => {
      answers.users = row(NAMED_USER)
      answers.get_orgs_v7 = row([organization])
      answers.apps = row([{ app_id: 'com.example.app', need_onboarding: true, onboarding: null }])
      const { router } = await openRouter(storedSession('user-1', { user: { created_at: new Date().toISOString() } }))
      await router.push('/dashboard')
      expect(router.currentRoute.value.path).toBe(target)
      expect(sent('get_orgs_v7')).toHaveLength(1)
      requests = []
      await router.push('/apps')
      expect(sent('get_orgs_v7')).toHaveLength(0)
    })

    it('still provisions an SSO user again after the redirect and lists their organization', async () => {
      const organization = { ...PENDING_INVITE, role: 'org_member', is_invite: false, app_count: 1 }
      let provisioned = 0
      answers['provision-user'] = () => {
        if (++provisioned === 2)
          answers.get_orgs_v7 = row([organization])
        return json({ success: true })
      }
      const { router } = await openRouter(storedSession('user-1', { user: { app_metadata: { provider: 'sso:example', providers: ['sso:example'] } } }))
      await router.push('/dashboard')
      const { useOrganizationStore } = await import('../src/stores/organization.ts')
      expect(provisioned).toBe(2)
      expect(useOrganizationStore().currentOrganization?.gid).toBe('org-2')
    })
  })
})

// The usage of the organization selected last time is asked next to the /user check too.
describe('usage of the stored organization on a full page load', () => {
  const STORED_ORG_KEY = 'capgo_current_org_id'
  const unhandled = vi.fn()
  const usage = (mau: number) => () => json({ global: [{ date: '2026-01-01', mau, storage: 0, bandwidth: 0, build_time_seconds: 0, get: 0 }], byApp: [] })
  const usageRequests = () => requests.filter(request => request.path.includes('/statistics/org/')).map(request => request.path.split('/').pop())
  const errors = () => vi.mocked(console.error).mock.calls.map(call => call[0])

  beforeEach(() => {
    vi.resetModules()
    vi.clearAllMocks()
    vi.spyOn(console, 'error').mockImplementation(() => {})
    process.on('unhandledRejection', unhandled)
    storage = memoryStorage()
    storage.setItem(STORED_ORG_KEY, 'org-1')
    requests = []
    const org = (gid: string, extra = {}) => ({ gid, name: gid, role: 'org_super_admin', app_count: 1, paying: true, logo: null, ...extra })
    answers = {
      'user': () => json({ id: 'user-1' }),
      'is_account_disabled': row(false),
      'users': row({ id: 'user-1', email: 'user-1@example.com', first_name: 'Example', last_name: 'User', image_url: null, onboarding: { profile_completed_at: '2026-01-01T00:00:00.000Z' } }),
      'plans': () => json([{ name: 'Solo' }]),
      'get_orgs_v7': row([org('org-1'), org('org-2', { app_count: 0 })]),
      'is_platform_admin': row(false),
      'apps': row([]),
      'org-1': usage(1),
      'org-2': usage(2),
      'org-left': () => json({ error: 'no_access_to_organization' }, 401),
    }
    vi.stubGlobal('localStorage', storage)
    vi.stubGlobal('fetch', vi.fn(async (input: unknown, init?: RequestInit) => {
      const path = new URL(String(input), 'https://api.example.com').pathname
      const name = path.endsWith('/console/query') ? JSON.parse(String(init?.body)).name : path.split('/').pop()
      requests.push({ name, path, token: new Headers(init?.headers).get('Authorization')?.replace('Bearer ', '') ?? null })
      return (answers[name] ?? row(null))()
    }))
  })

  afterEach(async () => {
    await settle()
    process.off('unhandledRejection', unhandled)
    expect(unhandled).not.toHaveBeenCalled()
    vi.useRealTimers()
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
  })

  function expectNoUsage({ main }: Awaited<ReturnType<typeof load>>) {
    expect(main.dashboardOrgId).toBeNull()
    expect(main.dashboard).toEqual([])
    expect(main.dashboardByapp).toEqual([])
  }

  it('is sent before the token is confirmed, shown only after, and asked once', async () => {
    const confirm = hold('user')
    const page = await load(storedSession())
    const navigation = page.navigate()
    await settle()
    expect(usageRequests()).toEqual(['org-1'])
    expectNoUsage(page)

    confirm()
    await navigation
    await vi.waitFor(() => expect(page.main.dashboard[0]?.mau).toBe(1))
    expect(page.main.dashboardOrgId).toBe('org-1')
    expect(usageRequests()).toEqual(['org-1'])
  })

  it('is not sent while a second factor is missing', async () => {
    const page = await load(storedSession('user-1', { user: { factors: [{ id: 'factor-1', factor_type: 'totp', status: 'verified' }] } }))
    await page.navigate()
    expect(page.next.mock.calls).toEqual([[LOGIN]])
    expect(usageRequests()).toEqual([])
    expectNoUsage(page)
  })

  it('is never shown nor reported when the session is revoked', async () => {
    answers.user = refused
    const release = hold('org-1')
    const page = await load(storedSession())
    await page.navigate()
    release()
    await settle()

    expect(page.next.mock.calls).toEqual([[LOGIN]])
    expect(usageRequests()).toEqual(['org-1'])
    expectNoUsage(page)
    expect(errors()).toEqual([])
  })

  it.each([
    ['refused', () => json({ error: 'no_access_to_organization' }, 401)],
    ['answered with a server error', () => json({}, 500)],
    ['cut', () => Promise.reject(new TypeError('Failed to fetch'))],
    ['answered with usage', usage(99)],
  ])('is dropped in silence when another organization is selected and it is %s', async (_name, answer) => {
    storage.setItem(STORED_ORG_KEY, 'org-left')
    answers['org-left'] = answer
    const page = await load(storedSession())
    await page.navigate()
    await vi.waitFor(() => expect(page.main.dashboard[0]?.mau).toBe(1))

    expect(page.main.dashboardOrgId).toBe('org-1')
    expect(usageRequests()).toEqual(['org-left', 'org-1'])
    expect(errors()).toEqual([])
  })

  it('leaves a failure to the normal request, which reports it as before', async () => {
    answers['org-1'] = () => json({ error: 'no_access_to_organization' }, 401)
    const page = await load(storedSession())
    await page.navigate()
    await vi.waitFor(() => expect(errors()).toContain('Failed to update dashboard:'))

    expect(usageRequests()).toEqual(['org-1', 'org-1'])
    expect(errors()).toEqual(['Error in getAllDashboard:', 'Failed to update dashboard:'])
    expectNoUsage(page)
  })

  it('recovers when only the early request is cut', async () => {
    let calls = 0
    answers['org-1'] = () => calls++ ? usage(1)() : Promise.reject(new TypeError('Failed to fetch'))
    const page = await load(storedSession())
    await page.navigate()
    await vi.waitFor(() => expect(page.main.dashboard[0]?.mau).toBe(1))
    expect(errors()).toEqual([])
  })

  it('is used once: coming back to the organization asks again', async () => {
    const page = await load(storedSession())
    await page.navigate()
    await vi.waitFor(() => expect(page.main.dashboard[0]?.mau).toBe(1))
    answers['org-1'] = usage(10)

    page.organizations.setCurrentOrganization('org-2')
    await vi.waitFor(() => expect(page.main.dashboard[0]?.mau).toBe(2))
    page.organizations.setCurrentOrganization('org-1')
    await vi.waitFor(() => expect(page.main.dashboard[0]?.mau).toBe(10))
    expect(usageRequests()).toEqual(['org-1', 'org-2', 'org-1'])
  })

  it('does not replace the usage of an organization chosen while it was loading', async () => {
    const release = hold('org-1')
    const page = await load(storedSession())
    await page.navigate()
    page.organizations.setCurrentOrganization('org-2')
    await vi.waitFor(() => expect(page.main.dashboard[0]?.mau).toBe(2))
    release()
    await settle()
    expect(page.main.dashboardOrgId).toBe('org-2')
    expect(page.main.dashboard[0]?.mau).toBe(2)
    expect(usageRequests()).toEqual(['org-1', 'org-2'])
  })

  it('is asked again when the UTC day changes before it is used', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-01-10T23:59:59.000Z') })
    const confirm = hold('user')
    const page = await load(storedSession())
    const navigation = page.navigate()
    await settle()
    vi.setSystemTime(new Date('2026-01-11T00:00:01.000Z'))
    confirm()
    await navigation
    await vi.waitFor(() => expect(page.main.dashboardOrgId).toBe('org-1'))
    expect(usageRequests()).toEqual(['org-1', 'org-1'])
  })

  it('is not sent without a stored organization', async () => {
    storage.removeItem(STORED_ORG_KEY)
    const confirm = hold('user')
    const page = await load(storedSession())
    const navigation = page.navigate()
    await settle()
    expect(usageRequests()).toEqual([])
    confirm()
    await navigation
    await vi.waitFor(() => expect(page.main.dashboardOrgId).toBe('org-1'))
    expect(usageRequests()).toEqual(['org-1'])
  })
})
