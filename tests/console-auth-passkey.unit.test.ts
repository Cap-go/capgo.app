import { startAuthentication, startRegistration } from '@simplewebauthn/browser'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createConsoleAuthClient, SESSION_STORAGE_KEY, webAuthnFailure } from '../src/services/consoleAuth'
import { fakeJwt, memoryStorage } from './console-auth-fixtures'

vi.mock('@simplewebauthn/browser', () => ({
  startRegistration: vi.fn(),
  startAuthentication: vi.fn(),
}))

const fetchMock = vi.fn()
const BASE = 'https://api.example.com'
const AUTH = `${BASE}/private/console/auth`

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })
}

function session(overrides: Record<string, unknown> = {}) {
  return {
    access_token: fakeJwt({ sub: 'user-1' }),
    refresh_token: 'refresh-1',
    expires_in: 3600,
    expires_at: Math.floor(Date.now() / 1000) + 3600,
    token_type: 'bearer',
    user: { id: 'user-1', email: 'user@example.com', factors: [] },
    ...overrides,
  }
}

function call(index: number) {
  const [url, init] = fetchMock.mock.calls.at(index)!
  return { url: String(url), method: init?.method, body: init?.body ? JSON.parse(init.body) : undefined, headers: new Headers(init?.headers) }
}

function namedError(name: string, code?: string) {
  return Object.assign(new Error(name), { name, ...(code ? { code } : {}) })
}

const creationOptions = { challenge: 'Y2hhbGxlbmdl', rp: { id: 'localhost', name: 'Capgo' }, user: { id: 'dXNlcg', name: 'user@example.com', displayName: '' }, pubKeyCredParams: [{ type: 'public-key', alg: -7 }] }
const requestOptions = { challenge: 'Y2hhbGxlbmdl', rpId: 'localhost', allowCredentials: [], userVerification: 'preferred' }
const registration = { id: 'cred-1', rawId: 'cred-1', type: 'public-key', response: { clientDataJSON: 'a', attestationObject: 'b' }, clientExtensionResults: {} }
const assertion = { id: 'cred-1', rawId: 'cred-1', type: 'public-key', response: { clientDataJSON: 'a', authenticatorData: 'b', signature: 'c', userHandle: 'dXNlcg' }, clientExtensionResults: {} }

let storage: Storage
beforeEach(() => {
  storage = memoryStorage()
  vi.stubGlobal('localStorage', storage)
  vi.stubGlobal('fetch', fetchMock)
  fetchMock.mockReset()
  vi.mocked(startRegistration).mockReset()
  vi.mocked(startAuthentication).mockReset()
})
afterEach(() => vi.unstubAllGlobals())

describe('console auth client: passkeys', () => {
  it('registers a passkey: options, browser ceremony, verify, all with the user token', async () => {
    const current = session()
    storage.setItem(SESSION_STORAGE_KEY, JSON.stringify(current))
    const auth = createConsoleAuthClient({ baseURL: BASE })
    fetchMock
      .mockResolvedValueOnce(json({ challenge_id: 'challenge-1', options: creationOptions, expires_at: 1 }))
      .mockResolvedValueOnce(json({ id: 'passkey-1', friendly_name: 'iCloud Keychain', created_at: '2026-12-02T10:00:00Z' }))
    vi.mocked(startRegistration).mockResolvedValueOnce(registration as any)

    const result = await auth.passkey.register()

    expect(result).toEqual({ data: { id: 'passkey-1', friendly_name: 'iCloud Keychain', created_at: '2026-12-02T10:00:00Z' }, error: null })
    expect(call(0)).toMatchObject({ url: `${AUTH}/passkeys/registration/options`, method: 'POST', body: {} })
    expect(startRegistration).toHaveBeenCalledWith({ optionsJSON: creationOptions })
    expect(call(1)).toMatchObject({ url: `${AUTH}/passkeys/registration/verify`, method: 'POST', body: { challenge_id: 'challenge-1', credential: registration } })
    for (const index of [0, 1])
      expect(call(index).headers.get('Authorization')).toBe(`Bearer ${current.access_token}`)
    auth.dispose()
  })

  it('stops registration without calling verify when the prompt is cancelled or the provider refuses', async () => {
    storage.setItem(SESSION_STORAGE_KEY, JSON.stringify(session()))
    const auth = createConsoleAuthClient({ baseURL: BASE })

    fetchMock.mockResolvedValueOnce(json({ challenge_id: 'challenge-1', options: creationOptions, expires_at: 1 }))
    vi.mocked(startRegistration).mockRejectedValueOnce(namedError('NotAllowedError'))
    const cancelled = await auth.passkey.register()
    expect(cancelled.data).toBeNull()
    expect(cancelled.error).toMatchObject({ name: 'AuthWebAuthnError', code: 'webauthn_cancelled' })
    expect(fetchMock).toHaveBeenCalledTimes(1)

    fetchMock.mockResolvedValueOnce(json({ code: 422, error_code: 'too_many_passkeys', msg: 'Maximum number of passkeys reached' }, 422))
    const refused = await auth.passkey.register()
    expect(refused.error).toMatchObject({ name: 'AuthApiError', status: 422, code: 'too_many_passkeys' })
    expect(startRegistration).toHaveBeenCalledTimes(1)
    auth.dispose()
  })

  it('needs a session to manage passkeys', async () => {
    const auth = createConsoleAuthClient({ baseURL: BASE })
    expect((await auth.passkey.register()).error?.name).toBe('AuthSessionMissingError')
    expect((await auth.passkey.list())).toMatchObject({ data: [], error: { name: 'AuthSessionMissingError' } })
    expect((await auth.passkey.rename('passkey-1', 'Laptop')).error?.name).toBe('AuthSessionMissingError')
    expect((await auth.passkey.delete('passkey-1')).error?.name).toBe('AuthSessionMissingError')
    expect(fetchMock).not.toHaveBeenCalled()
    auth.dispose()
  })

  it('lists, renames and deletes passkeys through the relay', async () => {
    storage.setItem(SESSION_STORAGE_KEY, JSON.stringify(session()))
    const auth = createConsoleAuthClient({ baseURL: BASE })
    const listed = [{ id: 'passkey-1', friendly_name: 'iCloud Keychain', created_at: '2026-12-01T10:00:00Z', last_used_at: '2026-12-02T10:00:00Z' }]

    fetchMock.mockResolvedValueOnce(json(listed))
    expect(await auth.passkey.list()).toEqual({ data: listed, error: null })
    expect(call(-1)).toMatchObject({ url: `${AUTH}/passkeys`, method: 'GET', body: undefined })

    fetchMock.mockResolvedValueOnce(json({ ...listed[0], friendly_name: 'Work laptop' }))
    const renamed = await auth.passkey.rename('passkey-1', 'Work laptop')
    expect(renamed.data?.friendly_name).toBe('Work laptop')
    expect(call(-1)).toMatchObject({ url: `${AUTH}/passkeys/passkey-1`, method: 'PATCH', body: { friendly_name: 'Work laptop' } })

    fetchMock.mockResolvedValueOnce(new Response(null, { status: 204 }))
    expect(await auth.passkey.delete('passkey-1')).toEqual({ error: null })
    expect(call(-1)).toMatchObject({ url: `${AUTH}/passkeys/passkey-1`, method: 'DELETE' })

    fetchMock.mockResolvedValueOnce(json({ code: 403, error_code: 'insufficient_aal', msg: 'AAL2 required' }, 403))
    expect((await auth.passkey.delete('passkey-1')).error).toMatchObject({ status: 403, code: 'insufficient_aal' })
    auth.dispose()
  })

  it('signs in with a passkey: captcha on the options call, then installs the session', async () => {
    const auth = createConsoleAuthClient({ baseURL: BASE })
    const events: string[] = []
    auth.onAuthStateChange(event => events.push(event))
    fetchMock
      .mockResolvedValueOnce(json({ challenge_id: 'challenge-2', options: requestOptions, expires_at: 1 }))
      .mockResolvedValueOnce(json(session({ access_token: fakeJwt({ sub: 'user-1', amr: [{ method: 'passkey', timestamp: 1 }] }) })))
    vi.mocked(startAuthentication).mockResolvedValueOnce(assertion as any)

    const result = await auth.signInWithPasskey({ captchaToken: 'cap' })

    expect(result.error).toBeNull()
    expect(result.data.session?.user.id).toBe('user-1')
    expect(call(0)).toMatchObject({ url: `${AUTH}/passkeys/authentication/options`, method: 'POST', body: { gotrue_meta_security: { captcha_token: 'cap' } } })
    expect(call(0).headers.has('Authorization')).toBe(false)
    expect(startAuthentication).toHaveBeenCalledWith({ optionsJSON: requestOptions })
    expect(call(1)).toMatchObject({ url: `${AUTH}/passkeys/authentication/verify`, body: { challenge_id: 'challenge-2', credential: assertion } })
    expect(JSON.parse(storage.getItem(SESSION_STORAGE_KEY)!).user.id).toBe('user-1')
    await Promise.resolve()
    expect(events).toEqual(['INITIAL_SESSION', 'SIGNED_IN'])
    auth.dispose()
  })

  it('keeps the user signed out when passkey sign-in fails', async () => {
    const auth = createConsoleAuthClient({ baseURL: BASE })

    fetchMock.mockResolvedValueOnce(json({ code: 400, error_code: 'captcha_failed', msg: 'captcha protection: request disallowed' }, 400))
    const captcha = await auth.signInWithPasskey({ captchaToken: 'stale' })
    expect(captcha).toMatchObject({ data: { user: null, session: null }, error: { code: 'captcha_failed' } })
    expect(startAuthentication).not.toHaveBeenCalled()

    fetchMock
      .mockResolvedValueOnce(json({ challenge_id: 'challenge-3', options: requestOptions, expires_at: 1 }))
      .mockResolvedValueOnce(json({ code: 400, error_code: 'webauthn_verification_failed', msg: 'Credential verification failed' }, 400))
    vi.mocked(startAuthentication).mockResolvedValueOnce(assertion as any)
    const rejected = await auth.signInWithPasskey({ captchaToken: 'cap' })
    expect(rejected.error).toMatchObject({ code: 'webauthn_verification_failed' })
    expect(storage.getItem(SESSION_STORAGE_KEY)).toBeNull()
    auth.dispose()
  })

  it('reads passkeys_enabled from the public settings', async () => {
    const auth = createConsoleAuthClient({ baseURL: BASE })
    fetchMock.mockResolvedValueOnce(json({ passkeys_enabled: true, external: {} }))
    const settings = await auth.getSettings()
    expect(settings.data?.passkeys_enabled).toBe(true)
    expect(call(-1)).toMatchObject({ url: `${AUTH}/settings`, method: 'GET' })
    auth.dispose()
  })

  it('maps browser WebAuthn failures to stable codes', () => {
    expect(webAuthnFailure(namedError('NotAllowedError')).code).toBe('webauthn_cancelled')
    expect(webAuthnFailure(namedError('AbortError', 'ERROR_CEREMONY_ABORTED')).code).toBe('webauthn_cancelled')
    expect(webAuthnFailure(namedError('InvalidStateError', 'ERROR_AUTHENTICATOR_PREVIOUSLY_REGISTERED')).code).toBe('webauthn_credential_exists')
    expect(webAuthnFailure(namedError('SecurityError', 'ERROR_INVALID_DOMAIN'))).toMatchObject({ code: 'webauthn_failed', message: 'SecurityError' })
    expect(webAuthnFailure('boom').code).toBe('webauthn_failed')
  })
})
