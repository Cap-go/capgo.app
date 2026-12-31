import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createConsoleAuthClient, decodeJwtPayload, SESSION_STORAGE_KEY } from '../src/services/consoleAuth'
import { fakeJwt, memoryStorage } from './console-auth-fixtures'

describe('decodeJwtPayload', () => {
  function token(bytes: Buffer) {
    return `header.${bytes.toString('base64url')}.signature`
  }

  it('decodes multilingual claims with unpadded base64url', () => {
    const claims = { name: '测试✨🌍 عربي 日本語 👋🏿' }
    expect(decodeJwtPayload(token(Buffer.from(JSON.stringify(claims))))).toEqual(claims)
  })

  it('rejects invalid UTF-8 without affecting the next decode', () => {
    const malformed = Buffer.concat([Buffer.from('{"name":"'), Buffer.from([0xC0, 0xAF]), Buffer.from('"}')])
    expect(decodeJwtPayload(token(malformed))).toBeNull()
    expect(decodeJwtPayload(token(Buffer.from('{"exp":42}')))).toEqual({ exp: 42 })
  })

  it('rejects a leading UTF-8 BOM, invalid JSON and invalid base64', () => {
    expect(decodeJwtPayload(token(Buffer.from('\uFEFF{}')))).toBeNull()
    expect(decodeJwtPayload(token(Buffer.from('{')))).toBeNull()
    expect(decodeJwtPayload('header.!.signature')).toBeNull()
    expect(decodeJwtPayload('header..signature')).toBeNull()
  })
})

const fetchMock = vi.fn()
const BASE = 'https://api.example.com'

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })
}

function session(overrides: Record<string, unknown> = {}, expiresInSeconds = 3600) {
  return {
    access_token: fakeJwt({ sub: 'user-1', email: 'user@example.com' }, expiresInSeconds),
    refresh_token: 'refresh-1',
    expires_in: expiresInSeconds,
    expires_at: Math.floor(Date.now() / 1000) + expiresInSeconds,
    token_type: 'bearer',
    user: { id: 'user-1', email: 'user@example.com', factors: [] },
    ...overrides,
  }
}

function userSession(id: string, expiresInSeconds = 3600) {
  return session({
    access_token: fakeJwt({ sub: id, email: `${id}@example.com` }, expiresInSeconds),
    refresh_token: `refresh-${id}`,
    user: { id, email: `${id}@example.com`, factors: [] },
  }, expiresInSeconds)
}

function lastCall() {
  const [url, init] = fetchMock.mock.calls.at(-1)!
  return { url: String(url), init, body: init?.body ? JSON.parse(init.body) : undefined, headers: new Headers(init?.headers) }
}

// Lets every pending microtask (and the fetch dispatch that follows it) settle.
function flush() {
  return new Promise<void>((resolve) => {
    setTimeout(resolve, 0)
  })
}

function deferred<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((res) => {
    resolve = res
  })
  return { promise, resolve }
}

let storage: Storage
beforeEach(() => {
  storage = memoryStorage()
  vi.stubGlobal('localStorage', storage)
  vi.stubGlobal('fetch', fetchMock)
  fetchMock.mockReset()
})
afterEach(() => vi.unstubAllGlobals())

describe('console auth client', () => {
  it('signs in through the API auth relay and persists the session', async () => {
    fetchMock.mockResolvedValueOnce(json(session()))
    const auth = createConsoleAuthClient({ baseURL: BASE })
    const events: string[] = []
    auth.onAuthStateChange(event => events.push(event))

    const result = await auth.signInWithPassword({ email: 'user@example.com', password: 'pw', options: { captchaToken: 'cap' } })
    expect(result.error).toBeNull()
    expect(result.data.session?.user.id).toBe('user-1')
    const { url, body, headers } = lastCall()
    expect(url).toBe(`${BASE}/private/console/auth/token?grant_type=password`)
    expect(body).toEqual({ email: 'user@example.com', password: 'pw', gotrue_meta_security: { captcha_token: 'cap' } })
    expect(headers.has('Authorization')).toBe(false)
    expect(JSON.parse(storage.getItem(SESSION_STORAGE_KEY)!).user.id).toBe('user-1')
    await Promise.resolve()
    expect(events).toEqual(['INITIAL_SESSION', 'SIGNED_IN'])
    // A token just issued by the provider is already confirmed; no extra /user round trip.
    expect((await auth.getClaims()).data?.claims.sub).toBe('user-1')
    expect(fetchMock).toHaveBeenCalledTimes(1)
    auth.dispose()
  })

  it('maps auth provider errors to the codes the console matches on', async () => {
    fetchMock.mockResolvedValueOnce(json({ code: 400, error_code: 'invalid_credentials', msg: 'Invalid login credentials' }, 400))
    const auth = createConsoleAuthClient({ baseURL: BASE })
    const result = await auth.signInWithPassword({ email: 'a', password: 'b' })
    expect(result.data).toEqual({ user: null, session: null })
    expect(result.error).toMatchObject({ name: 'AuthApiError', status: 400, code: 'invalid_credentials', message: 'Invalid login credentials' })
    auth.dispose()
  })

  it('refreshes an expiring session before handing it out and signs out when the refresh token is dead', async () => {
    storage.setItem(SESSION_STORAGE_KEY, JSON.stringify(session({}, 5)))
    fetchMock.mockResolvedValueOnce(json(session({ refresh_token: 'refresh-2' })))
    const auth = createConsoleAuthClient({ baseURL: BASE })
    const events: string[] = []
    auth.onAuthStateChange(event => events.push(event))

    const first = await auth.getSession()
    expect(first.data.session?.refresh_token).toBe('refresh-2')
    const { url, body } = lastCall()
    expect(url).toBe(`${BASE}/private/console/auth/token?grant_type=refresh_token`)
    expect(body).toEqual({ refresh_token: 'refresh-1' })
    expect(fetchMock).toHaveBeenCalledTimes(1)
    await auth.getSession()
    expect(fetchMock).toHaveBeenCalledTimes(1)

    storage.setItem(SESSION_STORAGE_KEY, JSON.stringify(session({}, 5)))
    const stale = createConsoleAuthClient({ baseURL: BASE })
    fetchMock.mockResolvedValueOnce(json({ error_code: 'refresh_token_not_found', msg: 'Invalid Refresh Token' }, 400))
    const dead = await stale.getSession()
    expect(dead.data.session).toBeNull()
    expect(storage.getItem(SESSION_STORAGE_KEY)).toBeNull()

    fetchMock.mockRejectedValueOnce(new TypeError('Failed to fetch'))
    storage.setItem(SESSION_STORAGE_KEY, JSON.stringify(session({}, 5)))
    const offline = createConsoleAuthClient({ baseURL: BASE })
    // A network drop keeps the current session instead of logging the user out.
    expect((await offline.getSession()).data.session?.refresh_token).toBe('refresh-1')
    auth.dispose()
    stale.dispose()
    offline.dispose()
  })

  it('adopts a session persisted by the previous SDK client once', async () => {
    storage.setItem('sb-sb-auth-token', JSON.stringify(session()))
    storage.setItem('sb-sb-auth-token-code-verifier', 'verifier')
    const auth = createConsoleAuthClient({ baseURL: BASE })
    expect((await auth.getSession()).data.session?.user.id).toBe('user-1')
    expect(storage.getItem('sb-sb-auth-token')).toBeNull()
    expect(storage.getItem('sb-sb-auth-token-code-verifier')).toBeNull()
    expect(storage.getItem(SESSION_STORAGE_KEY)).not.toBeNull()
    auth.dispose()
  })

  it('signs out through the relay and clears local state even when the server already forgot the session', async () => {
    storage.setItem(SESSION_STORAGE_KEY, JSON.stringify(session()))
    fetchMock.mockResolvedValueOnce(json({ msg: 'invalid JWT' }, 401))
    const auth = createConsoleAuthClient({ baseURL: BASE })
    const events: string[] = []
    auth.onAuthStateChange(event => events.push(event))
    expect((await auth.signOut()).error).toBeNull()
    const { url, headers } = lastCall()
    expect(url).toBe(`${BASE}/private/console/auth/logout?scope=global`)
    expect(headers.get('Authorization')).toMatch(/^Bearer /)
    expect(storage.getItem(SESSION_STORAGE_KEY)).toBeNull()
    expect(events).toContain('SIGNED_OUT')
    auth.dispose()
  })

  it('clears the local session on sign-out even when the provider is unreachable', async () => {
    storage.setItem(SESSION_STORAGE_KEY, JSON.stringify(session()))
    const offline = createConsoleAuthClient({ baseURL: BASE })
    fetchMock.mockRejectedValueOnce(new TypeError('Failed to fetch'))
    expect((await offline.signOut()).error?.name).toBe('AuthRetryableFetchError')
    expect(storage.getItem(SESSION_STORAGE_KEY)).toBeNull()
    offline.dispose()
  })

  it('keeps claims during a transient /user outage and rejects only AuthApiError', async () => {
    storage.setItem(SESSION_STORAGE_KEY, JSON.stringify(session()))
    const auth = createConsoleAuthClient({ baseURL: BASE })
    fetchMock.mockRejectedValueOnce(new TypeError('Failed to fetch'))
    expect((await auth.getClaims()).data?.claims.sub).toBe('user-1')
    fetchMock.mockResolvedValueOnce(json({ msg: 'invalid JWT' }, 401))
    const rejected = await auth.getClaims()
    expect(rejected.data).toBeNull()
    expect(rejected.error?.name).toBe('AuthApiError')
    auth.dispose()
  })

  it('does not re-verify a token after sign-out clears the in-flight check', async () => {
    storage.setItem(SESSION_STORAGE_KEY, JSON.stringify(session()))
    const auth = createConsoleAuthClient({ baseURL: BASE })
    let resolveUser!: (value: Response) => void
    fetchMock
      .mockImplementationOnce(() => new Promise<Response>((resolve) => { resolveUser = resolve }))
      .mockResolvedValueOnce(json({}))
    const claimsPromise = auth.getClaims()
    expect((await auth.signOut()).error).toBeNull()
    resolveUser(json({ id: 'user-1' }))
    const late = await claimsPromise
    expect(late.data).toBeNull()
    expect(late.error?.name).toBe('AuthSessionMissingError')
    auth.dispose()
  })

  it('installs a session from tokens by loading the user, like the previous client', async () => {
    const tokens = session()
    fetchMock.mockResolvedValueOnce(json(tokens.user))
    const auth = createConsoleAuthClient({ baseURL: BASE })
    const result = await auth.setSession({ access_token: tokens.access_token, refresh_token: 'handoff-refresh' })
    expect(result.error).toBeNull()
    expect(result.data.session?.refresh_token).toBe('handoff-refresh')
    expect(result.data.session?.expires_at).toBeGreaterThan(Date.now() / 1000)
    const { url, headers } = lastCall()
    expect(url).toBe(`${BASE}/private/console/auth/user`)
    expect(headers.get('Authorization')).toBe(`Bearer ${tokens.access_token}`)
    auth.dispose()
  })

  it('drives MFA through the factor endpoints and reports assurance from the token', async () => {
    storage.setItem(SESSION_STORAGE_KEY, JSON.stringify(session()))
    const auth = createConsoleAuthClient({ baseURL: BASE })

    fetchMock.mockResolvedValueOnce(json({ id: 'factor-1', type: 'totp', totp: { qr_code: '<svg/>', secret: 's', uri: 'otpauth://x' } }))
    const enrolled = await auth.mfa.enroll({ factorType: 'totp', friendlyName: 'phone' })
    expect(lastCall().url).toBe(`${BASE}/private/console/auth/factors`)
    expect(lastCall().body).toEqual({ factor_type: 'totp', friendly_name: 'phone' })
    expect(enrolled.data?.totp.qr_code).toBe('data:image/svg+xml;utf-8,%3Csvg%2F%3E')

    fetchMock.mockResolvedValueOnce(json({ id: 'challenge-1', type: 'totp', expires_at: 1 }))
    await auth.mfa.challenge({ factorId: 'factor-1' })
    expect(lastCall().url).toBe(`${BASE}/private/console/auth/factors/factor-1/challenge`)

    const verified = session({ access_token: fakeJwt({ sub: 'user-1', aal: 'aal2' }), user: { id: 'user-1', factors: [{ id: 'factor-1', factor_type: 'totp', status: 'verified' }] } })
    fetchMock.mockResolvedValueOnce(json(verified))
    const result = await auth.mfa.verify({ factorId: 'factor-1', challengeId: 'challenge-1', code: '123456' })
    expect(result.error).toBeNull()
    expect(lastCall().body).toEqual({ challenge_id: 'challenge-1', code: '123456' })
    const assurance = await auth.mfa.getAuthenticatorAssuranceLevel()
    expect(assurance.data).toMatchObject({ currentLevel: 'aal2', nextLevel: 'aal2' })

    fetchMock.mockResolvedValueOnce(json(verified.user))
    const factors = await auth.mfa.listFactors()
    expect(factors.data?.totp.map(factor => factor.id)).toEqual(['factor-1'])

    fetchMock.mockResolvedValueOnce(json({ id: 'factor-1' }))
    await auth.mfa.unenroll({ factorId: 'factor-1' })
    expect(lastCall().init.method).toBe('DELETE')
    auth.dispose()
  })

  it('sends recovery, resend, OTP and SSO requests with redirects and captcha like the previous client', async () => {
    const auth = createConsoleAuthClient({ baseURL: BASE })
    fetchMock.mockImplementation(async () => json({}))
    await auth.resetPasswordForEmail('user@example.com', { redirectTo: 'https://console.example/reset', captchaToken: 'cap' })
    expect(lastCall().url).toBe(`${BASE}/private/console/auth/recover?redirect_to=https%3A%2F%2Fconsole.example%2Freset`)
    expect(lastCall().body).toEqual({ email: 'user@example.com', gotrue_meta_security: { captcha_token: 'cap' } })

    await auth.resend({ type: 'signup', email: 'user@example.com' })
    expect(lastCall().url).toBe(`${BASE}/private/console/auth/resend`)
    expect(lastCall().body).toEqual({ email: 'user@example.com', type: 'signup' })

    await auth.signInWithOtp({ email: 'user@example.com', options: { shouldCreateUser: false } })
    expect(lastCall().body).toEqual({ email: 'user@example.com', data: {}, create_user: false })

    fetchMock.mockResolvedValueOnce(json({ url: 'https://idp.example/saml' }))
    const sso = await auth.signInWithSSO({ domain: 'example.com', options: { redirectTo: 'https://console.example/sso-callback', skipBrowserRedirect: true } })
    expect(sso.data?.url).toBe('https://idp.example/saml')
    expect(lastCall().body).toEqual({ domain: 'example.com', redirect_to: 'https://console.example/sso-callback', skip_http_redirect: true })
    auth.dispose()
  })

  it('does not store an in-flight profile update over a newer sign-in', async () => {
    const u1 = userSession('user-1')
    const u2 = userSession('user-2')
    const profileUpdate = deferred<Response>()
    const secondSignIn = deferred<Response>()
    fetchMock.mockImplementation((url, init) => {
      const path = String(url)
      const body = init?.body ? JSON.parse(init.body) : undefined
      if (path.includes('grant_type=password') && body.email === 'user-2@example.com')
        return secondSignIn.promise
      if (path.includes('grant_type=password'))
        return Promise.resolve(json(u1))
      if (init?.method === 'PUT')
        return profileUpdate.promise
      throw new Error(`unexpected auth request ${path}`)
    })
    const auth = createConsoleAuthClient({ baseURL: BASE })
    const events: string[] = []
    auth.onAuthStateChange(event => events.push(event))

    await auth.signInWithPassword({ email: 'user-1@example.com', password: 'pw' })
    const updating = auth.updateUser({ email: 'user-1@example.com' })
    await flush()
    // The update went out with user 1's token and is still waiting for its answer.
    expect(lastCall().init.method).toBe('PUT')
    expect(lastCall().headers.get('Authorization')).toBe(`Bearer ${u1.access_token}`)

    const signingIn = auth.signInWithPassword({ email: 'user-2@example.com', password: 'pw' })
    secondSignIn.resolve(json(u2))
    await signingIn
    profileUpdate.resolve(json({ id: 'user-1', email: 'user-1@example.com', factors: [] }))
    const updated = await updating

    // The result is still returned, but it belongs to a session that is gone.
    expect(updated.error).toBeNull()
    expect(updated.data.user?.id).toBe('user-1')
    const stored = JSON.parse(storage.getItem(SESSION_STORAGE_KEY)!)
    expect(stored.access_token).toBe(u2.access_token)
    expect(stored.user.id).toBe('user-2')
    expect(events).not.toContain('USER_UPDATED')
    auth.dispose()
  })

  it('does not resurrect a signed-out session when a refresh resolves late', async () => {
    storage.setItem(SESSION_STORAGE_KEY, JSON.stringify(userSession('user-1')))
    const refresh = deferred<Response>()
    const logout = deferred<Response>()
    fetchMock.mockImplementation(url => String(url).includes('grant_type=refresh_token') ? refresh.promise : logout.promise)
    const auth = createConsoleAuthClient({ baseURL: BASE })
    const events: string[] = []
    auth.onAuthStateChange(event => events.push(event))

    const refreshing = auth.refreshSession()
    await flush()
    const signingOut = auth.signOut()
    await flush()
    logout.resolve(json({}))
    expect((await signingOut).error).toBeNull()
    expect(storage.getItem(SESSION_STORAGE_KEY)).toBeNull()

    // The refresh answer lands after the session was cleared and must be dropped.
    refresh.resolve(json(userSession('user-1')))
    const late = await refreshing
    expect(late.data.session).toBeNull()
    expect(storage.getItem(SESSION_STORAGE_KEY)).toBeNull()
    expect(events).not.toContain('TOKEN_REFRESHED')
    auth.dispose()
  })

  it('does not reuse another session refresh for an explicit refresh token', async () => {
    storage.setItem(SESSION_STORAGE_KEY, JSON.stringify(userSession('user-1', 5)))
    const first = deferred<Response>()
    const second = deferred<Response>()
    fetchMock.mockImplementation((_url, init) => {
      const body = JSON.parse(init.body)
      return body.refresh_token === 'refresh-user-1' ? first.promise : second.promise
    })
    const auth = createConsoleAuthClient({ baseURL: BASE })

    // An expiring user 1 session starts a background refresh...
    const u1Refresh = auth.getSession()
    await flush()
    // ...and an explicit refresh token for user 2 must not join it.
    const u2Refresh = auth.refreshSession({ refresh_token: 'refresh-user-2' })
    await flush()
    expect(fetchMock).toHaveBeenCalledTimes(2)
    expect(lastCall().body).toEqual({ refresh_token: 'refresh-user-2' })

    second.resolve(json(userSession('user-2')))
    const u2 = await u2Refresh
    expect(u2.data.session?.user.id).toBe('user-2')
    expect(JSON.parse(storage.getItem(SESSION_STORAGE_KEY)!).user.id).toBe('user-2')

    // The older user 1 refresh loses the race and must not replace it.
    first.resolve(json(userSession('user-1')))
    const u1 = await u1Refresh
    expect(u1.data.session?.user.id).toBe('user-2')
    expect(JSON.parse(storage.getItem(SESSION_STORAGE_KEY)!).user.id).toBe('user-2')
    auth.dispose()
  })

  it('keeps a newly signed-in session when an older refresh resolves late', async () => {
    const u1 = userSession('user-1')
    const u2 = userSession('user-2', 5)
    storage.setItem(SESSION_STORAGE_KEY, JSON.stringify(u2))
    const refresh = deferred<Response>()
    const signIn = deferred<Response>()
    fetchMock.mockImplementation((url, init) => {
      if (String(url).includes('grant_type=refresh_token'))
        return refresh.promise
      if (init?.body && JSON.parse(init.body).email === 'user-1@example.com')
        return signIn.promise
      throw new Error('unexpected auth request')
    })
    const auth = createConsoleAuthClient({ baseURL: BASE })

    // The expiring user 2 session triggers a refresh on read...
    const sessionPromise = auth.getSession()
    await flush()
    // ...while user 1 signs in and finishes first.
    const signingIn = auth.signInWithPassword({ email: 'user-1@example.com', password: 'pw' })
    await flush()
    signIn.resolve(json(u1))
    await signingIn

    refresh.resolve(json(userSession('user-2')))
    const stale = await sessionPromise
    // getSession answers with the session installed now, never the stale refresh.
    expect(stale.data.session?.user.id).toBe('user-1')
    expect(stale.data.session?.access_token).toBe(u1.access_token)
    const stored = JSON.parse(storage.getItem(SESSION_STORAGE_KEY)!)
    expect(stored.user.id).toBe('user-1')
    expect(stored.access_token).toBe(u1.access_token)
    auth.dispose()
  })

  it('keeps a refresh that races a profile read of the same session', async () => {
    const u1 = userSession('user-1')
    storage.setItem(SESSION_STORAGE_KEY, JSON.stringify(u1))
    const rotated = session({
      access_token: fakeJwt({ sub: 'user-1', email: 'user-1@example.com', rotated: true }, 3600),
      refresh_token: 'refresh-user-1-rotated',
      user: { id: 'user-1', email: 'user-1@example.com', factors: [] },
    })
    const refresh = deferred<Response>()
    const profile = deferred<Response>()
    fetchMock.mockImplementation(url => String(url).includes('grant_type=refresh_token') ? refresh.promise : profile.promise)
    const auth = createConsoleAuthClient({ baseURL: BASE })

    const refreshing = auth.refreshSession()
    await flush()
    const reading = auth.getUser()
    await flush()
    // The profile of the same user lands first; it must not invalidate the refresh.
    profile.resolve(json({ id: 'user-1', email: 'user-1@example.com', factors: [], user_metadata: { name: 'One' } }))
    expect((await reading).data.user?.id).toBe('user-1')

    refresh.resolve(json(rotated))
    const refreshed = await refreshing
    expect(refreshed.error).toBeNull()
    expect(refreshed.data.session?.refresh_token).toBe('refresh-user-1-rotated')
    const stored = JSON.parse(storage.getItem(SESSION_STORAGE_KEY)!)
    // The provider rotated the refresh token: keeping the old one would sign the user out later.
    expect(stored.refresh_token).toBe('refresh-user-1-rotated')
    auth.dispose()
  })

  it('answers a refresh superseded by the same user signing in again with the new session', async () => {
    const stale = userSession('user-1', 5)
    storage.setItem(SESSION_STORAGE_KEY, JSON.stringify(stale))
    const fresh = session({
      access_token: fakeJwt({ sub: 'user-1', email: 'user-1@example.com', fresh: true }, 3600),
      refresh_token: 'refresh-user-1-fresh',
      user: { id: 'user-1', email: 'user-1@example.com', factors: [] },
    })
    const refresh = deferred<Response>()
    fetchMock.mockImplementation(url => String(url).includes('grant_type=refresh_token') ? refresh.promise : Promise.resolve(json(fresh)))
    const auth = createConsoleAuthClient({ baseURL: BASE })

    const refreshing = auth.refreshSession()
    await flush()
    await auth.signInWithPassword({ email: 'user-1@example.com', password: 'pw' })

    refresh.resolve(json(userSession('user-1')))
    const refreshed = await refreshing
    expect(refreshed.error).toBeNull()
    expect(refreshed.data.session?.refresh_token).toBe('refresh-user-1-fresh')
    expect(JSON.parse(storage.getItem(SESSION_STORAGE_KEY)!).refresh_token).toBe('refresh-user-1-fresh')
    auth.dispose()
  })

  it('installs a setSession refresh even when the current session refreshed first', async () => {
    storage.setItem(SESSION_STORAGE_KEY, JSON.stringify(userSession('user-1', 5)))
    const u1Refresh = deferred<Response>()
    const u2Refresh = deferred<Response>()
    fetchMock.mockImplementation((_url, init) => JSON.parse(init.body).refresh_token === 'refresh-user-1' ? u1Refresh.promise : u2Refresh.promise)
    const auth = createConsoleAuthClient({ baseURL: BASE })

    // A background refresh of user 1 is in flight...
    const background = auth.getSession()
    await flush()
    // ...when a recovery link hands in user 2's expiring tokens.
    const expiring = userSession('user-2', 5)
    const installing = auth.setSession({ access_token: expiring.access_token, refresh_token: expiring.refresh_token })
    await flush()

    u1Refresh.resolve(json(userSession('user-1')))
    await background
    u2Refresh.resolve(json(userSession('user-2')))
    const installed = await installing
    expect(installed.error).toBeNull()
    expect(installed.data.session?.user.id).toBe('user-2')
    expect(JSON.parse(storage.getItem(SESSION_STORAGE_KEY)!).user.id).toBe('user-2')
    auth.dispose()
  })

  it('reports an explicit refresh superseded by a newer sign-in as an error', async () => {
    const u3 = userSession('user-3')
    const u2Refresh = deferred<Response>()
    fetchMock.mockImplementation(url => String(url).includes('grant_type=refresh_token') ? u2Refresh.promise : Promise.resolve(json(u3)))
    const auth = createConsoleAuthClient({ baseURL: BASE })

    const refreshing = auth.refreshSession({ refresh_token: 'refresh-user-2' })
    await flush()
    await auth.signInWithPassword({ email: 'user-3@example.com', password: 'pw' })
    u2Refresh.resolve(json(userSession('user-2')))
    const result = await refreshing

    // Callers that only check `error` must not treat the dropped refresh as success.
    expect(result.data.session).toBeNull()
    expect(result.error).toMatchObject({ name: 'AuthSessionSupersededError', code: 'session_superseded' })
    expect(JSON.parse(storage.getItem(SESSION_STORAGE_KEY)!).user.id).toBe('user-3')
    auth.dispose()
  })

  it('keeps the installed session when a caller-supplied refresh token is rejected', async () => {
    storage.setItem(SESSION_STORAGE_KEY, JSON.stringify(userSession('user-1')))
    fetchMock.mockResolvedValueOnce(json({ error_code: 'refresh_token_not_found', msg: 'Invalid Refresh Token' }, 400))
    const auth = createConsoleAuthClient({ baseURL: BASE })
    const events: string[] = []
    auth.onAuthStateChange(event => events.push(event))

    const result = await auth.refreshSession({ refresh_token: 'refresh-unknown' })
    expect(result.error).toMatchObject({ name: 'AuthApiError', status: 400 })
    expect(JSON.parse(storage.getItem(SESSION_STORAGE_KEY)!).user.id).toBe('user-1')
    expect(events).not.toContain('SIGNED_OUT')
    auth.dispose()
  })

  it('keeps sharing the in-flight refresh while another token refreshes', async () => {
    storage.setItem(SESSION_STORAGE_KEY, JSON.stringify(userSession('user-1', 5)))
    const u1Refresh = deferred<Response>()
    const u2Refresh = deferred<Response>()
    fetchMock.mockImplementation((_url, init) => JSON.parse(init.body).refresh_token === 'refresh-user-1' ? u1Refresh.promise : u2Refresh.promise)
    const auth = createConsoleAuthClient({ baseURL: BASE })

    const first = auth.getSession()
    await flush()
    const other = auth.refreshSession({ refresh_token: 'refresh-user-2' })
    await flush()
    const second = auth.getSession()
    await flush()
    // Two distinct tokens, two round trips: the second getSession joined user 1's refresh.
    expect(fetchMock).toHaveBeenCalledTimes(2)

    u1Refresh.resolve(json(userSession('user-1')))
    u2Refresh.resolve(json(userSession('user-2')))
    await Promise.all([first, other, second])
    expect(fetchMock).toHaveBeenCalledTimes(2)
    auth.dispose()
  })

  it('does not sign out a user who signed in while the logout was in flight', async () => {
    storage.setItem(SESSION_STORAGE_KEY, JSON.stringify(userSession('user-1')))
    const u2 = userSession('user-2')
    const logout = deferred<Response>()
    fetchMock.mockImplementation(url => String(url).includes('logout') ? logout.promise : Promise.resolve(json(u2)))
    const auth = createConsoleAuthClient({ baseURL: BASE })

    const signingOut = auth.signOut()
    await flush()
    await auth.signInWithPassword({ email: 'user-2@example.com', password: 'pw' })
    logout.resolve(json({}))
    await signingOut

    expect(JSON.parse(storage.getItem(SESSION_STORAGE_KEY)!).user.id).toBe('user-2')
    auth.dispose()
  })

  it('lets a setSession finish after the in-place refresh of the old session is rejected', async () => {
    storage.setItem(SESSION_STORAGE_KEY, JSON.stringify(userSession('user-1', 5)))
    const u1Refresh = deferred<Response>()
    const u2Refresh = deferred<Response>()
    fetchMock.mockImplementation((_url, init) => JSON.parse(init.body).refresh_token === 'refresh-user-1' ? u1Refresh.promise : u2Refresh.promise)
    const auth = createConsoleAuthClient({ baseURL: BASE })

    const background = auth.getSession()
    await flush()
    const expiring = userSession('user-2', 5)
    const installing = auth.setSession({ access_token: expiring.access_token, refresh_token: expiring.refresh_token })
    await flush()

    // User 1's token was revoked: that session ends, but the newer install goes ahead.
    u1Refresh.resolve(json({ error_code: 'refresh_token_not_found', msg: 'Invalid Refresh Token' }, 400))
    await background
    u2Refresh.resolve(json(userSession('user-2')))
    const installed = await installing
    expect(installed.error).toBeNull()
    expect(JSON.parse(storage.getItem(SESSION_STORAGE_KEY)!).user.id).toBe('user-2')
    auth.dispose()
  })

  it('logs out with its own token when another user signs in during the refresh', async () => {
    const u1 = userSession('user-1', 5)
    storage.setItem(SESSION_STORAGE_KEY, JSON.stringify(u1))
    const u2 = userSession('user-2')
    const u1Refresh = deferred<Response>()
    fetchMock.mockImplementation((url) => {
      const path = String(url)
      if (path.includes('grant_type=refresh_token'))
        return u1Refresh.promise
      if (path.includes('logout'))
        return Promise.resolve(json({}))
      return Promise.resolve(json(u2))
    })
    const auth = createConsoleAuthClient({ baseURL: BASE })

    // signOut needs a fresh token for user 1 first...
    const signingOut = auth.signOut()
    await flush()
    // ...and user 2 signs in before that refresh lands.
    await auth.signInWithPassword({ email: 'user-2@example.com', password: 'pw' })
    u1Refresh.resolve(json(userSession('user-1')))
    await signingOut

    const logout = fetchMock.mock.calls.find(([url]) => String(url).includes('logout'))!
    expect(new Headers(logout[1].headers).get('Authorization')).toBe(`Bearer ${u1.access_token}`)
    expect(JSON.parse(storage.getItem(SESSION_STORAGE_KEY)!).user.id).toBe('user-2')
    auth.dispose()
  })

  it('keeps the same user signed in when they sign in again during a logout', async () => {
    storage.setItem(SESSION_STORAGE_KEY, JSON.stringify(userSession('user-1')))
    const fresh = session({
      access_token: fakeJwt({ sub: 'user-1', email: 'user-1@example.com', fresh: true }, 3600),
      refresh_token: 'refresh-user-1-fresh',
      user: { id: 'user-1', email: 'user-1@example.com', factors: [] },
    })
    const logout = deferred<Response>()
    fetchMock.mockImplementation(url => String(url).includes('logout') ? logout.promise : Promise.resolve(json(fresh)))
    const auth = createConsoleAuthClient({ baseURL: BASE })

    const signingOut = auth.signOut()
    await flush()
    await auth.signInWithPassword({ email: 'user-1@example.com', password: 'pw' })
    logout.resolve(json({}))
    await signingOut
    expect(JSON.parse(storage.getItem(SESSION_STORAGE_KEY)!).refresh_token).toBe('refresh-user-1-fresh')
    auth.dispose()
  })

  it('installs a setSession that shares an in-place refresh exchange after a newer sign-in', async () => {
    storage.setItem(SESSION_STORAGE_KEY, JSON.stringify(userSession('user-1')))
    const u2 = userSession('user-2')
    const u1Refresh = deferred<Response>()
    fetchMock.mockImplementation(url => String(url).includes('grant_type=refresh_token') ? u1Refresh.promise : Promise.resolve(json(u2)))
    const auth = createConsoleAuthClient({ baseURL: BASE })

    const refreshing = auth.refreshSession()
    await flush()
    await auth.signInWithPassword({ email: 'user-2@example.com', password: 'pw' })
    // User 1's tokens, handed in while their in-place refresh is still in flight.
    const old = userSession('user-1', 5)
    const installing = auth.setSession({ access_token: old.access_token, refresh_token: old.refresh_token })
    await flush()
    u1Refresh.resolve(json(userSession('user-1')))
    await refreshing

    // The setSession started after user 2 signed in: it is the newest intent and shares
    // the single token exchange instead of sending the refresh token twice.
    const installed = await installing
    expect(installed.error).toBeNull()
    expect(installed.data.session?.user.id).toBe('user-1')
    expect(fetchMock.mock.calls.filter(([url]) => String(url).includes('grant_type=refresh_token'))).toHaveLength(1)
    expect(JSON.parse(storage.getItem(SESSION_STORAGE_KEY)!).user.id).toBe('user-1')
    auth.dispose()
  })

  it('does not resurrect a session from a setSession that resolves after signOut', async () => {
    const u2 = userSession('user-2')
    const profile = deferred<Response>()
    fetchMock.mockImplementation(url => String(url).includes('logout') ? Promise.resolve(json({})) : profile.promise)
    const auth = createConsoleAuthClient({ baseURL: BASE })

    const installing = auth.setSession({ access_token: u2.access_token, refresh_token: u2.refresh_token })
    await flush()
    await auth.signOut()
    profile.resolve(json(u2.user))

    const installed = await installing
    expect(installed.error).toMatchObject({ name: 'AuthSessionSupersededError' })
    expect(storage.getItem(SESSION_STORAGE_KEY)).toBeNull()
    auth.dispose()
  })

  it('still clears the session when a newer install fails during the logout', async () => {
    storage.setItem(SESSION_STORAGE_KEY, JSON.stringify(userSession('user-1')))
    const logout = deferred<Response>()
    fetchMock.mockImplementation((url) => {
      if (String(url).includes('logout'))
        return logout.promise
      return Promise.resolve(json({ error_code: 'refresh_token_not_found', msg: 'Invalid Refresh Token' }, 400))
    })
    const auth = createConsoleAuthClient({ baseURL: BASE })

    const signingOut = auth.signOut()
    await flush()
    // A newer install starts and fails: it must not cancel the sign-out.
    const failed = await auth.refreshSession({ refresh_token: 'refresh-user-2' })
    expect(failed.error).toMatchObject({ name: 'AuthApiError' })
    logout.resolve(json({}))

    expect((await signingOut).error).toBeNull()
    expect(storage.getItem(SESSION_STORAGE_KEY)).toBeNull()
    expect((await auth.getSession()).data.session).toBeNull()
    auth.dispose()
  })

  it('installs an older setSession when a newer one fails, and the newest success wins', async () => {
    const u2 = userSession('user-2', 5)
    const u3 = userSession('user-3', 5)
    const refreshes = new Map([['refresh-user-2', deferred<Response>()], ['refresh-user-3', deferred<Response>()]])
    fetchMock.mockImplementation((_url, init) => refreshes.get(JSON.parse(init.body).refresh_token)!.promise)
    const auth = createConsoleAuthClient({ baseURL: BASE })

    const older = auth.setSession({ access_token: u2.access_token, refresh_token: u2.refresh_token })
    await flush()
    const newer = auth.setSession({ access_token: u3.access_token, refresh_token: u3.refresh_token })
    await flush()
    refreshes.get('refresh-user-3')!.resolve(json({ error_code: 'refresh_token_not_found', msg: 'Invalid Refresh Token' }, 400))
    expect((await newer).error).toMatchObject({ name: 'AuthApiError' })
    refreshes.get('refresh-user-2')!.resolve(json(userSession('user-2')))
    expect((await older).error).toBeNull()
    expect(JSON.parse(storage.getItem(SESSION_STORAGE_KEY)!).user.id).toBe('user-2')

    // Once a newer attempt has applied, an older one that lands later is superseded.
    refreshes.set('refresh-user-2-b', deferred<Response>())
    refreshes.set('refresh-user-3', deferred<Response>())
    const again = userSession('user-2', 5)
    const olderAgain = auth.setSession({ access_token: again.access_token, refresh_token: 'refresh-user-2-b' })
    await flush()
    const newerAgain = auth.setSession({ access_token: u3.access_token, refresh_token: 'refresh-user-3' })
    await flush()
    refreshes.get('refresh-user-3')!.resolve(json(userSession('user-3')))
    expect((await newerAgain).error).toBeNull()
    refreshes.get('refresh-user-2-b')!.resolve(json(userSession('user-2')))
    expect((await olderAgain).error).toMatchObject({ name: 'AuthSessionSupersededError' })
    expect(JSON.parse(storage.getItem(SESSION_STORAGE_KEY)!).user.id).toBe('user-3')
    auth.dispose()
  })

  it('installs the newer of two overlapping setSession calls when the older finishes first', async () => {
    const u2 = userSession('user-2')
    const u3 = userSession('user-3')
    const profiles = [deferred<Response>(), deferred<Response>()]
    let call = 0
    fetchMock.mockImplementation(() => profiles[call++].promise)
    const auth = createConsoleAuthClient({ baseURL: BASE })

    const older = auth.setSession({ access_token: u2.access_token, refresh_token: u2.refresh_token })
    await flush()
    const newer = auth.setSession({ access_token: u3.access_token, refresh_token: u3.refresh_token })
    await flush()
    profiles[0].resolve(json(u2.user))
    expect((await older).error).toBeNull()
    profiles[1].resolve(json(u3.user))
    expect((await newer).error).toBeNull()
    expect(JSON.parse(storage.getItem(SESSION_STORAGE_KEY)!).user.id).toBe('user-3')
    auth.dispose()
  })

  it('reports a setSession of the installed tokens superseded by a newer sign-in as an error', async () => {
    const u1 = userSession('user-1', 5)
    storage.setItem(SESSION_STORAGE_KEY, JSON.stringify(u1))
    const u2 = userSession('user-2')
    const refresh = deferred<Response>()
    fetchMock.mockImplementation(url => String(url).includes('grant_type=refresh_token') ? refresh.promise : Promise.resolve(json(u2)))
    const auth = createConsoleAuthClient({ baseURL: BASE })

    // A recovery link hands in the very tokens that are already installed...
    const installing = auth.setSession({ access_token: u1.access_token, refresh_token: u1.refresh_token })
    await flush()
    // ...and another user signs in before the exchange lands.
    await auth.signInWithPassword({ email: 'user-2@example.com', password: 'pw' })
    refresh.resolve(json(userSession('user-1')))

    const installed = await installing
    expect(installed.data.session).toBeNull()
    expect(installed.error).toMatchObject({ name: 'AuthSessionSupersededError' })
    expect(JSON.parse(storage.getItem(SESSION_STORAGE_KEY)!).user.id).toBe('user-2')
    auth.dispose()
  })

  it('applies the newest setSession that shares an exchange with a superseded one', async () => {
    const a = userSession('user-a', 5)
    const b = userSession('user-b')
    const refresh = deferred<Response>()
    fetchMock.mockImplementation(url => String(url).includes('grant_type=refresh_token') ? refresh.promise : Promise.resolve(json(b)))
    const auth = createConsoleAuthClient({ baseURL: BASE })

    const first = auth.setSession({ access_token: a.access_token, refresh_token: a.refresh_token })
    await flush()
    await auth.signInWithPassword({ email: 'user-b@example.com', password: 'pw' })
    const second = auth.setSession({ access_token: a.access_token, refresh_token: a.refresh_token })
    await flush()
    refresh.resolve(json(userSession('user-a')))

    expect((await first).error).toMatchObject({ name: 'AuthSessionSupersededError' })
    const latest = await second
    expect(latest.error).toBeNull()
    expect(latest.data.session?.user.id).toBe('user-a')
    expect(JSON.parse(storage.getItem(SESSION_STORAGE_KEY)!).user.id).toBe('user-a')
    expect(fetchMock.mock.calls.filter(([url]) => String(url).includes('grant_type=refresh_token'))).toHaveLength(1)
    auth.dispose()
  })

  it('stores a rotated refresh token even when the access token is unchanged', async () => {
    const u1 = userSession('user-1')
    storage.setItem(SESSION_STORAGE_KEY, JSON.stringify(u1))
    fetchMock.mockResolvedValueOnce(json({ ...u1, refresh_token: 'refresh-user-1-rotated' }))
    const auth = createConsoleAuthClient({ baseURL: BASE })

    const refreshed = await auth.refreshSession()
    expect(refreshed.data.session?.refresh_token).toBe('refresh-user-1-rotated')
    expect(JSON.parse(storage.getItem(SESSION_STORAGE_KEY)!).refresh_token).toBe('refresh-user-1-rotated')
    auth.dispose()
  })

  it('does not resurrect a session from a sign-in that resolves after signOut', async () => {
    const u1 = userSession('user-1')
    const signIn = deferred<Response>()
    fetchMock.mockImplementation(url => String(url).includes('grant_type=password') ? signIn.promise : Promise.resolve(json({})))
    const auth = createConsoleAuthClient({ baseURL: BASE })
    const events: string[] = []
    auth.onAuthStateChange(event => events.push(event))

    const signingIn = auth.signInWithPassword({ email: 'user-1@example.com', password: 'pw' })
    await flush()
    await auth.signOut()
    signIn.resolve(json(u1))

    const result = await signingIn
    expect(result.data.session).toBeNull()
    expect(result.error).toMatchObject({ name: 'AuthSessionSupersededError' })
    expect(storage.getItem(SESSION_STORAGE_KEY)).toBeNull()
    expect(events).not.toContain('SIGNED_IN')
    auth.dispose()
  })

  it('still clears the session when an older sign-in lands during the logout', async () => {
    storage.setItem(SESSION_STORAGE_KEY, JSON.stringify(userSession('user-1')))
    const u2 = userSession('user-2')
    const signIn = deferred<Response>()
    const logout = deferred<Response>()
    fetchMock.mockImplementation(url => String(url).includes('logout') ? logout.promise : signIn.promise)
    const auth = createConsoleAuthClient({ baseURL: BASE })

    // The sign-in started first, then the user signed out.
    const signingIn = auth.signInWithPassword({ email: 'user-2@example.com', password: 'pw' })
    await flush()
    const signingOut = auth.signOut()
    await flush()
    signIn.resolve(json(u2))
    await signingIn
    logout.resolve(json({}))
    await signingOut

    expect(storage.getItem(SESSION_STORAGE_KEY)).toBeNull()
    auth.dispose()
  })

  it('does not let an older code exchange overwrite a newer setSession', async () => {
    const u1 = userSession('user-1')
    const u2 = userSession('user-2')
    const exchange = deferred<Response>()
    fetchMock.mockImplementation(url => String(url).includes('grant_type=pkce') ? exchange.promise : Promise.resolve(json(u2.user)))
    const auth = createConsoleAuthClient({ baseURL: BASE })

    const exchanging = auth.exchangeCodeForSession('code')
    await flush()
    expect((await auth.setSession({ access_token: u2.access_token, refresh_token: u2.refresh_token })).error).toBeNull()
    exchange.resolve(json(u1))

    expect((await exchanging).error).toMatchObject({ name: 'AuthSessionSupersededError' })
    expect(JSON.parse(storage.getItem(SESSION_STORAGE_KEY)!).user.id).toBe('user-2')
    auth.dispose()
  })

  it('does not update another account when it replaces the session during the token refresh', async () => {
    storage.setItem(SESSION_STORAGE_KEY, JSON.stringify(userSession('user-1', 5)))
    const u2 = userSession('user-2')
    const refresh = deferred<Response>()
    fetchMock.mockImplementation((url) => {
      const path = String(url)
      if (path.includes('grant_type=refresh_token'))
        return refresh.promise
      if (path.includes('grant_type=password'))
        return Promise.resolve(json(u2))
      throw new Error(`unexpected auth request ${path}`)
    })
    const auth = createConsoleAuthClient({ baseURL: BASE })

    // User 1 changes their password while their expiring token refreshes...
    const updating = auth.updateUser({ password: 'new-password' })
    await flush()
    // ...and user 2 signs in before the refresh lands.
    await auth.signInWithPassword({ email: 'user-2@example.com', password: 'pw' })
    refresh.resolve(json(userSession('user-1')))

    const updated = await updating
    expect(updated.error).toMatchObject({ name: 'AuthSessionSupersededError' })
    // No PUT /user went out with user 2's token.
    expect(fetchMock.mock.calls.some(([, init]) => init?.method === 'PUT')).toBe(false)
    expect(JSON.parse(storage.getItem(SESSION_STORAGE_KEY)!).user.id).toBe('user-2')
    auth.dispose()
  })

  it('does not enroll or verify MFA once another account replaced the session during the token refresh', async () => {
    storage.setItem(SESSION_STORAGE_KEY, JSON.stringify(userSession('user-1', 5)))
    const u2 = userSession('user-2')
    const refresh = deferred<Response>()
    fetchMock.mockImplementation((url) => {
      const path = String(url)
      if (path.includes('grant_type=refresh_token'))
        return refresh.promise
      if (path.includes('grant_type=password'))
        return Promise.resolve(json(u2))
      throw new Error(`unexpected auth request ${path}`)
    })
    const auth = createConsoleAuthClient({ baseURL: BASE })

    const enrolling = auth.mfa.enroll({ factorType: 'totp' })
    const verifying = auth.mfa.verify({ factorId: 'factor-1', challengeId: 'challenge-1', code: '123456' })
    await flush()
    await auth.signInWithPassword({ email: 'user-2@example.com', password: 'pw' })
    refresh.resolve(json(userSession('user-1')))

    expect((await enrolling).error).toMatchObject({ name: 'AuthSessionSupersededError' })
    expect((await verifying).error).toMatchObject({ name: 'AuthSessionSupersededError' })
    expect(fetchMock.mock.calls.some(([url]) => String(url).includes('factors'))).toBe(false)
    auth.dispose()
  })

  it('logs out with the original account token when an older sign-in lands during the refresh', async () => {
    const a = userSession('user-a', 5)
    storage.setItem(SESSION_STORAGE_KEY, JSON.stringify(a))
    const b = userSession('user-b')
    const signIn = deferred<Response>()
    const refresh = deferred<Response>()
    fetchMock.mockImplementation((url) => {
      const path = String(url)
      if (path.includes('grant_type=password'))
        return signIn.promise
      if (path.includes('grant_type=refresh_token'))
        return refresh.promise
      return Promise.resolve(json({}))
    })
    const auth = createConsoleAuthClient({ baseURL: BASE })

    // User B's sign-in starts first, then user A signs out with an expiring token.
    const signingIn = auth.signInWithPassword({ email: 'user-b@example.com', password: 'pw' })
    await flush()
    const signingOut = auth.signOut()
    await flush()
    // B lands while A's refresh is in flight, then the refresh lands.
    signIn.resolve(json(b))
    await signingIn
    refresh.resolve(json(userSession('user-a')))
    await signingOut

    const logout = fetchMock.mock.calls.find(([url]) => String(url).includes('logout'))!
    expect(new Headers(logout[1].headers).get('Authorization')).toBe(`Bearer ${a.access_token}`)
    // Signing out is the newest intent: nothing stays signed in locally.
    expect(storage.getItem(SESSION_STORAGE_KEY)).toBeNull()
    auth.dispose()
  })

  it('does not verify MFA when accessToken is missing after refresh fails during verify', async () => {
    storage.setItem(SESSION_STORAGE_KEY, JSON.stringify(userSession('user-1', 5)))
    const refresh = deferred<Response>()
    fetchMock.mockImplementation(url => String(url).includes('grant_type=refresh_token') ? refresh.promise : Promise.reject(new Error('unexpected')))
    const auth = createConsoleAuthClient({ baseURL: BASE })

    const verifying = auth.mfa.verify({ factorId: 'factor-1', challengeId: 'challenge-1', code: '123456' })
    await flush()
    refresh.resolve(json({ error_code: 'refresh_token_not_found', msg: 'Invalid Refresh Token' }, 400))

    // The session ended on its own: that is a missing session, not a superseded one.
    const result = await verifying
    expect(result.error).toMatchObject({ name: 'AuthSessionMissingError' })
    expect(fetchMock.mock.calls.some(([url]) => String(url).includes('/verify'))).toBe(false)
    auth.dispose()
  })

  it('does not verify MFA when a newer sign-in applies during accessToken refresh', async () => {
    const u1 = userSession('user-1', 5)
    const fresh = session({
      access_token: fakeJwt({ sub: 'user-1', email: 'user-1@example.com', fresh: true }, 3600),
      refresh_token: 'refresh-user-1-fresh',
      user: { id: 'user-1', email: 'user-1@example.com', factors: [] },
    })
    storage.setItem(SESSION_STORAGE_KEY, JSON.stringify(u1))
    const refresh = deferred<Response>()
    fetchMock.mockImplementation(url => String(url).includes('grant_type=refresh_token') ? refresh.promise : Promise.resolve(json(fresh)))
    const auth = createConsoleAuthClient({ baseURL: BASE })

    const verifying = auth.mfa.verify({ factorId: 'factor-1', challengeId: 'challenge-1', code: '123456' })
    await flush()
    await auth.signInWithPassword({ email: 'user-1@example.com', password: 'pw' })
    refresh.resolve(json(userSession('user-1')))

    const result = await verifying
    expect(result.error).toMatchObject({ name: 'AuthSessionSupersededError' })
    expect(fetchMock.mock.calls.some(([url]) => String(url).includes('/verify'))).toBe(false)
    auth.dispose()
  })

  it('signs out without a logout request when the session already ended during the refresh', async () => {
    storage.setItem(SESSION_STORAGE_KEY, JSON.stringify(userSession('user-1', 5)))
    fetchMock.mockImplementation(url => String(url).includes('grant_type=refresh_token')
      ? Promise.resolve(json({ error_code: 'refresh_token_not_found', msg: 'Invalid Refresh Token' }, 400))
      : Promise.reject(new Error('unexpected')))
    const auth = createConsoleAuthClient({ baseURL: BASE })

    const updated = await auth.updateUser({ password: 'new-password' })
    expect(updated.error).toMatchObject({ name: 'AuthSessionMissingError' })

    storage.setItem(SESSION_STORAGE_KEY, JSON.stringify(userSession('user-1', 5)))
    const other = createConsoleAuthClient({ baseURL: BASE })
    expect((await other.signOut()).error).toBeNull()
    expect(fetchMock.mock.calls.some(([url]) => String(url).includes('logout'))).toBe(false)
    expect(storage.getItem(SESSION_STORAGE_KEY)).toBeNull()
    auth.dispose()
    other.dispose()
  })
})
