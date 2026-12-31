import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { fakeJwt, memoryStorage } from './console-auth-fixtures'

// Once the password is accepted, the login page sends the reads of the first page beside its
// /user check. Only the navigation of that same sign-in may use them, and only after its guards.
// The auth client, both guards and the stores are the real ones: only the network is fake.

const setUser = vi.fn()

vi.mock('~/services/loader', () => ({ hideLoader: vi.fn(async () => {}) }))
vi.mock('~/services/posthog', () => ({ setUser, reset: vi.fn() }))
vi.mock('~/services/tracking', () => ({ sendEvent: vi.fn(async () => null) }))
vi.mock('~/services/affonso', () => ({ sendAffonsoSignup: vi.fn(async () => {}) }))
vi.mock('~/services/signupAttribution', () => ({ applySignupAttributionToPostHog: vi.fn() }))

const SESSION_KEY = 'capgo.console.auth'
const SSO_MARK = 'sso_enforcement_checked_v2'
const GUARD_READS = ['get_orgs_v7', 'is_account_disabled', 'is_platform_admin', 'plans', 'users']
const FIRST_PAGE = ['check-enforcement', ...GUARD_READS]
const DASHBOARD = { path: '/dashboard', fullPath: '/dashboard', meta: { middleware: 'auth' }, query: {} }

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })
}
const row = (data: unknown) => () => json({ data, error: null, count: null, status: 200 })
const offline = () => Promise.reject(new TypeError('Failed to fetch'))

function tokenAnswer(id = 'user-1', user: Record<string, unknown> = {}) {
  return {
    access_token: fakeJwt({ sub: id }),
    refresh_token: `refresh-${id}`,
    token_type: 'bearer',
    expires_in: 3600,
    user: {
      id,
      email: `${id}@example.com`,
      email_confirmed_at: '2026-01-01T00:00:00.000Z',
      created_at: '2026-01-01T00:00:00.000Z',
      app_metadata: { provider: 'email', providers: ['email'] },
      user_metadata: {},
      ...user,
    },
  }
}

describe('reads sent beside the /user check of a password sign-in', () => {
  const unhandled = vi.fn()
  let answers: Record<string, () => Response | Promise<Response>>
  let requests: string[]
  let local: Storage
  let session: Storage

  const sent = (...names: string[]) => requests.filter(name => names.length === 0 || names.includes(name)).sort()
  const settle = () => new Promise<void>((resolve) => {
    setTimeout(resolve, 5)
  })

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

  beforeEach(() => {
    vi.resetModules()
    vi.clearAllMocks()
    vi.spyOn(console, 'error').mockImplementation(() => {})
    process.on('unhandledRejection', unhandled)
    local = memoryStorage()
    session = memoryStorage()
    requests = []
    answers = {
      'token': () => json(tokenAnswer()),
      'user': () => json(tokenAnswer().user),
      'logout': () => json({}),
      'check-enforcement': () => json({ allowed: true }),
      'is_account_disabled': row(false),
      'users': row({ id: 'user-1', email: 'user-1@example.com', first_name: 'Example', last_name: 'User', image_url: null, onboarding: { profile_completed_at: '2026-01-01T00:00:00.000Z' } }),
      'plans': () => json([{ name: 'Solo' }]),
      'get_orgs_v7': row([{ gid: 'org-1', name: 'Example org', role: 'org_super_admin', app_count: 1, paying: true, logo: null }]),
      'is_platform_admin': row(false),
      'apps': row([]),
    }
    vi.stubGlobal('localStorage', local)
    vi.stubGlobal('sessionStorage', session)
    vi.stubGlobal('fetch', vi.fn(async (input: unknown, init?: RequestInit) => {
      const path = new URL(String(input), 'https://api.example.com').pathname
      const name = path.endsWith('/console/query') ? JSON.parse(String(init?.body)).name : path.split('/').pop()
      requests.push(name)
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

  /** The console, with the guards in the order main.ts runs them. */
  async function openConsole() {
    const { createPinia, setActivePinia } = await import('pinia')
    setActivePinia(createPinia())
    const auth = await import('../src/modules/auth.ts')
    const sso = await import('../src/modules/sso-enforcement.ts')
    const { useMainStore } = await import('../src/stores/main.ts')
    const { useOrganizationStore } = await import('../src/stores/organization.ts')
    const { useConsole } = await import('../src/services/console.ts')
    const client = useConsole()
    const guards: ((to: object, from: object, next: (target?: unknown) => void) => Promise<void>)[] = []
    const router = { beforeEach: (guard: never) => void guards.push(guard) }
    auth.install({ router } as never)
    sso.install({ router } as never)

    /** Where the guards send this navigation; '/dashboard' when they let it through. */
    async function navigate(to: typeof DASHBOARD = DASHBOARD) {
      sso.prefetchSsoEnforcement(to.path)
      for (const guard of guards) {
        let target: unknown
        await guard(to, { path: '/login' }, (value) => {
          target = value
        })
        if (target !== undefined)
          return target
      }
      return to.path
    }

    /** What login.vue does: password, then /user (checkMfa), then the navigation. */
    async function signIn(afterUserCheck: () => Promise<unknown> = navigate, background = false) {
      await client.auth.signInWithPassword({ email: 'user-1@example.com', password: 'secret' })
      let result: unknown = 'stayed on /login'
      await auth.withSignInReads(async () => {
        const factors = await client.auth.mfa.listFactors()
        if (!factors.error && !factors.data.all.length)
          result = await afterUserCheck()
      }, background)
      return result
    }
    return { client, navigate, signIn, main: useMainStore(), organizations: useOrganizationStore() }
  }

  function expectNothingUsed({ main, organizations }: Awaited<ReturnType<typeof openConsole>>) {
    expect(main.auth).toBeUndefined()
    expect(main.user).toBeUndefined()
    expect(main.plans).toEqual([])
    expect(organizations.organizations).toEqual([])
    expect(setUser).not.toHaveBeenCalled()
    expect(session.length).toBe(0)
    expect(Array.from({ length: local.length }, (_, index) => local.key(index)).filter(key => key !== SESSION_KEY)).toEqual([])
  }

  it('sends every read beside /user, uses nothing before the navigation, and asks nothing twice', async () => {
    const releaseUser = hold('user')
    const page = await openConsole()
    const done = page.signIn()
    await settle()
    expect(sent()).toEqual([...FIRST_PAGE, 'token', 'user'].sort())
    expectNothingUsed(page)

    releaseUser()
    expect(await done).toBe('/dashboard')
    expect(sent('user', ...FIRST_PAGE)).toEqual([...FIRST_PAGE, 'user'].sort())
    expect(page.main.user?.id).toBe('user-1')
    expect(page.organizations.currentOrganization?.gid).toBe('org-1')
    expect(JSON.parse(session.getItem(SSO_MARK)!).cachedUserId).toBe('user-1')
  })

  it.each([
    ['the apps list', { ...DASHBOARD, name: '/apps', path: '/apps', fullPath: '/apps' }, true],
    ['another page', DASHBOARD, false],
  ])('bounds the plans read only for %s', async (_name, to, bounded) => {
    const page = await openConsole()
    expect(await page.signIn(() => page.navigate(to), bounded)).toBe(to.path)
    await settle()
    const plans = vi.mocked(fetch).mock.calls.filter(([input]) => String(input).endsWith('/private/plans'))
    expect(plans).toHaveLength(1)
    expect(plans[0]![1]?.signal instanceof AbortSignal).toBe(bounded)
    expect(page.main.plans).toHaveLength(1)
  })

  it.each([
    ['answers an error', () => json({ msg: 'unavailable' }, 500)],
    ['refuses the token', () => json({ error_code: 'session_not_found', msg: 'gone' }, 403)],
    ['is cut off', offline],
  ])('keeps nothing when /user %s, not even the SSO mark, and the next sign-in asks again', async (_name, answer) => {
    const good = answers.user!
    answers.user = answer
    const page = await openConsole()
    expect(await page.signIn()).toBe('stayed on /login')
    await settle()
    expect(sent('check-enforcement')).toHaveLength(1)
    expectNothingUsed(page)

    answers.user = good
    requests = []
    expect(await page.signIn()).toBe('/dashboard')
    expect(sent(...FIRST_PAGE)).toEqual(FIRST_PAGE)
  })

  it('surfaces nothing when every connection drops', async () => {
    for (const name of ['user', ...FIRST_PAGE])
      answers[name] = offline
    const page = await openConsole()
    expect(await page.signIn()).toBe('stayed on /login')
    // The console client asks a dropped query twice more: wait for the last answer.
    await vi.waitFor(() => expect(sent('users', 'get_orgs_v7')).toHaveLength(6), { timeout: 3000 })
    await settle()
    expectNothingUsed(page)
    expect(vi.mocked(console.error).mock.calls.flat().join(' ')).not.toContain('SSO')
  })

  it.each(['verified', 'unverified'])('sends nothing early for an account with a %s second factor', async (status) => {
    const factors = [{ id: 'factor-1', factor_type: 'totp', status }]
    answers.token = () => json(tokenAnswer('user-1', { factors }))
    answers.user = () => json(tokenAnswer('user-1', { factors }).user)
    const page = await openConsole()
    expect(await page.signIn()).toBe('stayed on /login')
    await settle()
    expect(sent()).toEqual(['token', 'user'])
  })

  it('drops the reads when /user reveals a second factor the token answer did not list', async () => {
    answers.user = () => json(tokenAnswer('user-1', { factors: [{ id: 'factor-1', factor_type: 'totp', status: 'verified' }] }).user)
    const page = await openConsole()
    expect(await page.signIn()).toBe('stayed on /login')
    await settle()
    expectNothingUsed(page)
    // Someone who then opens the dashboard without the code is still sent back, with nothing used.
    requests = []
    expect(await page.navigate()).toEqual({ path: '/login', query: { to: '/dashboard' } })
    expect(sent('check-enforcement')).toHaveLength(1)
    expect(page.main.user).toBeUndefined()
  })

  it.each([
    ['disabled account', 'is_account_disabled', row(true), { path: '/accountDisabled', query: { to: '/dashboard' } }],
    ['SSO required', 'check-enforcement', () => json({ allowed: false }), '/login?sso_required=true'],
    ['SSO check failing', 'check-enforcement', () => json({}, 500), '/login?sso_error=enforcement_check_failed'],
    ['SSO check cut off', 'check-enforcement', offline, '/login?sso_error=enforcement_check_failed'],
    ['profile cut off', 'users', offline, { path: '/login', query: { profile_unavailable: '1', to: '/dashboard' } }],
  ])('%s: the guards decide as before', async (_name, read, answer, target) => {
    answers[read] = answer
    const page = await openConsole()
    expect(await page.signIn()).toEqual(target)
    // One question; the console client itself repeats a dropped query twice.
    expect(sent(read)).toHaveLength(read === 'users' ? 3 : 1)
    if (read === 'check-enforcement') {
      expect(session.getItem(SSO_MARK)).toBeNull()
      expect(local.getItem(SESSION_KEY)).toBeNull()
    }
  })

  it('gives nothing of the first person to a second one who signs in during the check', async () => {
    const page = await openConsole()
    const target = await page.signIn(async () => {
      answers.token = () => json(tokenAnswer('user-2'))
      answers.users = row({ id: 'user-2', email: 'user-2@example.com', first_name: 'Second', last_name: 'User', image_url: null, onboarding: { profile_completed_at: '2026-01-01T00:00:00.000Z' } })
      answers.get_orgs_v7 = row([{ gid: 'org-2', name: 'Second org', role: 'org_super_admin', app_count: 1, paying: true, logo: null }])
      requests = []
      await page.client.auth.signOut()
      await page.client.auth.signInWithPassword({ email: 'user-2@example.com', password: 'secret' })
      return page.navigate()
    })
    expect(target).toBe('/dashboard')
    expect(sent(...FIRST_PAGE)).toEqual(FIRST_PAGE)
    expect(page.main.user?.id).toBe('user-2')
    expect(page.organizations.organizations.map(org => org.gid)).toEqual(['org-2'])
    expect(JSON.parse(session.getItem(SSO_MARK)!).cachedUserId).toBe('user-2')
  })

  it('asks again when the same person got a new token during the check', async () => {
    const page = await openConsole()
    const target = await page.signIn(async () => {
      requests = []
      answers.token = () => json({ ...tokenAnswer(), access_token: fakeJwt({ sub: 'user-1', session_id: 'other' }) })
      await page.client.auth.refreshSession()
      return page.navigate()
    })
    expect(target).toBe('/dashboard')
    expect(sent(...FIRST_PAGE)).toEqual(FIRST_PAGE)
  })

  it('uses nothing after a sign-out during the check', async () => {
    const page = await openConsole()
    const target = await page.signIn(async () => {
      await page.client.auth.signOut()
      return page.navigate()
    })
    expect(target).toEqual({ path: '/login', query: { to: '/dashboard' } })
    await settle()
    expectNothingUsed(page)
  })

  it('asks again when /user took more than 30 seconds', async () => {
    const page = await openConsole()
    const target = await page.signIn(async () => {
      requests = []
      const now = Date.now()
      vi.spyOn(Date, 'now').mockImplementation(() => now + 31_000)
      return page.navigate()
    })
    expect(target).toBe('/dashboard')
    expect(sent(...FIRST_PAGE)).toEqual(FIRST_PAGE)
  })
})
