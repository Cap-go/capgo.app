import { beforeEach, describe, expect, it, vi } from 'vitest'
import { mockPgClient } from './support/reylo-mock-client.ts'

const {
  getEnvMock,
  getClientIPMock,
  rpcMock,
  signUpMock,
  gotrueAuthMock,
  usersUpsertMock,
  deleteUserMock,
  updateUserByIdMock,
  usersDeleteMock,
  trackDatafastSignupMock,
} = vi.hoisted(() => ({
  getEnvMock: vi.fn((_c: unknown, key: string) => {
    if (key === 'CAPTCHA_SECRET_KEY')
      return 'turnstile-secret'
    if (key === 'SUPABASE_URL')
      return 'https://example.supabase.co'
    if (key === 'SUPABASE_ANON_KEY')
      return 'anon-key'
    return ''
  }),
  getClientIPMock: vi.fn(() => '203.0.113.10'),
  rpcMock: vi.fn(async () => ({ data: true, error: null })),
  signUpMock: vi.fn(async () => ({
    data: {
      user: { id: '11111111-1111-1111-1111-111111111111', email_confirmed_at: '2026-01-01T00:00:00.000Z' },
      session: {
        access_token: 'access-token',
        refresh_token: 'refresh-token',
      },
    },
    error: null,
  })),
  gotrueAuthMock: vi.fn((_c: unknown, _options?: { forwardClientIp?: boolean }) => ({ signUp: signUpMock })),
  usersUpsertMock: vi.fn(async (_row: unknown) => ({ error: null })),
  deleteUserMock: vi.fn(async () => ({ error: null })),
  updateUserByIdMock: vi.fn<(id: string, attributes: unknown) => Promise<{ error: Error | null }>>(async () => ({ error: null })),
  usersDeleteMock: vi.fn(async (_id: unknown) => ({ error: null })),
  trackDatafastSignupMock: vi.fn(async (_c: unknown, _visitorId: unknown, _email: string) => false),
}))

vi.mock('../supabase/functions/_backend/utils/datafast.ts', () => ({
  trackDatafastSignup: trackDatafastSignupMock,
}))

vi.mock('../supabase/functions/_backend/utils/utils.ts', () => ({
  getEnv: getEnvMock,
}))

vi.mock('../supabase/functions/_backend/utils/rate_limit.ts', () => ({
  getClientIP: getClientIPMock,
}))

vi.mock('../supabase/functions/_backend/utils/gotrue_auth.ts', () => ({
  gotrueAuth: gotrueAuthMock,
}))

vi.mock('../supabase/functions/_backend/utils/gotrue_admin.ts', () => ({
  gotrueAdmin: () => ({
    deleteUser: deleteUserMock,
    updateUserById: updateUserByIdMock,
  }),
}))

// Route the direct-Postgres statements back to the same mocks the supabase-js calls used.
async function unwrap(result: Promise<{ data?: unknown, error: unknown }>) {
  const { data, error } = await result
  if (error)
    throw error
  return data
}

vi.mock('../supabase/functions/_backend/utils/pg.ts', () => ({
  getPgClient: async () => mockPgClient(async (text: string, values: readonly unknown[] = []) => {
    if (text.includes('public.is_not_deleted')) {
      const data = await unwrap(rpcMock())
      return { rows: [{ not_deleted: data }] }
    }
    if (text.includes('INSERT INTO public.users')) {
      expect(text).toContain('ON CONFLICT (id) DO UPDATE')
      expect(text.split('ON CONFLICT')[1]).not.toContain('country')
      const [id, email, first_name, last_name, opt_for_newsletters, country] = values
      await unwrap(usersUpsertMock({ id, email, first_name, last_name, enable_notifications: true, opt_for_newsletters, country }))
      return { rows: [] }
    }
    if (text.includes('DELETE FROM public.users')) {
      await unwrap(usersDeleteMock(values[0]))
      return { rows: [] }
    }
    throw new Error(`unexpected query ${text}`)
  }),
  closeClient: () => {},
}))

const { app, generatePasswordlessInternalPassword } = await import('../supabase/functions/_backend/auth/register.ts')

function postRegister(body: Record<string, unknown>, country?: string) {
  return app.request('/', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...(country ? { 'cf-ipcountry': country } : {}) },
    body: JSON.stringify(body),
  })
}

const validBody = {
  email: 'new-user@example.com',
  password: 'Password123!',
  first_name: 'Jane',
  last_name: 'Doe',
  captcha_token: 'captcha-token',
}

describe('pOST /auth/register unit', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it.each([
    ['in', 'IN'],
    ['BR', 'BR'],
    ['XX', null],
    ['T1', null],
    [undefined, null],
  ])('stores request country %s on the new profile as %s', async (country, expected) => {
    const response = await postRegister({ ...validBody, country: 'US' }, country ?? undefined)
    expect(response.status).toBe(200)
    expect(usersUpsertMock).toHaveBeenCalledWith(expect.objectContaining({ country: expected }))
  })

  it.each([
    { label: 'names supplied', names: {} },
    { label: 'both names omitted', names: { first_name: undefined, last_name: undefined } },
  ])('requires captcha when CAPTCHA_SECRET_KEY is configured ($label)', async ({ names }) => {
    const response = await postRegister({
      ...validBody,
      ...names,
      captcha_token: undefined,
    })
    expect(response.status).toBe(422)
    expect(await response.json()).toMatchObject({ error: 'captcha_failed' })
    expect(rpcMock).not.toHaveBeenCalled()
    expect(signUpMock).not.toHaveBeenCalled()
  })

  it('forwards captcha_token to GoTrue signUp without local siteverify', async () => {
    const response = await postRegister(validBody)
    expect(response.status).toBe(200)
    expect(gotrueAuthMock).toHaveBeenCalledWith(expect.anything(), { forwardClientIp: true })
    expect(signUpMock).toHaveBeenCalledWith({
      email: validBody.email,
      password: validBody.password,
      options: {
        captchaToken: validBody.captcha_token,
        data: {
          first_name: validBody.first_name,
          last_name: validBody.last_name,
        },
      },
    })
  })

  it('stores normalized offer=trial_card in server-only app metadata for trial_card and legacy direct', async () => {
    for (const offer of ['trial_card', 'direct']) {
      vi.clearAllMocks()
      const response = await postRegister({ ...validBody, offer })
      expect(response.status).toBe(200)
      expect(updateUserByIdMock).toHaveBeenCalledWith('11111111-1111-1111-1111-111111111111', { app_metadata: { offer: 'trial_card' } })
      expect(updateUserByIdMock.mock.invocationCallOrder[0]).toBeLessThan(usersUpsertMock.mock.invocationCallOrder[0])
      const signUpOptions = (signUpMock.mock.calls[0] as unknown as [{ options: { data: Record<string, unknown> } }])[0].options
      expect(signUpOptions.data).not.toHaveProperty('offer')
    }
  })

  it('records the DataFast signup server-side and tells the website', async () => {
    trackDatafastSignupMock.mockResolvedValueOnce(true)
    const response = await postRegister({ ...validBody, email: 'New-User@Example.com', datafast_visitor_id: 'a3ab2331-989f-4cfa-91c6-2461c9e3c6bd' })
    expect(response.status).toBe(200)
    expect(trackDatafastSignupMock).toHaveBeenCalledWith(expect.anything(), 'a3ab2331-989f-4cfa-91c6-2461c9e3c6bd', 'new-user@example.com')
    expect(await response.json()).toMatchObject({ datafast_signup_tracked: true })
  })

  it('leaves the DataFast signup to the website when the API did not record it', async () => {
    const response = await postRegister({ ...validBody, datafast_visitor_id: 'a3ab2331-989f-4cfa-91c6-2461c9e3c6bd' })
    expect(response.status).toBe(200)
    expect(await response.json()).not.toHaveProperty('datafast_signup_tracked')
  })

  it('never blocks a signup on a malformed DataFast visitor id', async () => {
    const response = await postRegister({ ...validBody, datafast_visitor_id: 42 })
    expect(response.status).toBe(200)
    expect(trackDatafastSignupMock).toHaveBeenCalledWith(expect.anything(), undefined, validBody.email)
  })

  it('ignores any other offer value', async () => {
    const response = await postRegister({ ...validBody, offer: 'Direct' })
    expect(response.status).toBe(200)
    expect(updateUserByIdMock).not.toHaveBeenCalled()
  })

  it('rolls back the signup when the direct offer cannot be stored', async () => {
    updateUserByIdMock.mockResolvedValueOnce({ error: new Error('auth unavailable') })
    const response = await postRegister({ ...validBody, offer: 'direct' })
    expect(response.status).toBe(500)
    expect(await response.json()).toMatchObject({ error: 'registration_failed' })
    expect(usersUpsertMock).not.toHaveBeenCalled()
    expect(deleteUserMock).toHaveBeenCalledWith('11111111-1111-1111-1111-111111111111')
  })

  it.each([
    { label: 'both names omitted', firstName: undefined, lastName: undefined },
    { label: 'first name omitted', firstName: undefined, lastName: 'Doe' },
    { label: 'last name omitted', firstName: 'Jane', lastName: undefined },
  ])('creates a profile with $label', async ({ firstName, lastName }) => {
    const response = await postRegister({
      ...validBody,
      first_name: firstName,
      last_name: lastName,
    })
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({
      user: { id: '11111111-1111-1111-1111-111111111111' },
      session: { access_token: 'access-token', refresh_token: 'refresh-token' },
    })
    expect(signUpMock).toHaveBeenCalledWith({
      email: validBody.email,
      password: validBody.password,
      options: {
        captchaToken: validBody.captcha_token,
        data: {
          ...(firstName ? { first_name: firstName } : {}),
          ...(lastName ? { last_name: lastName } : {}),
        },
      },
    })
    expect(usersUpsertMock).toHaveBeenCalledWith({
      id: '11111111-1111-1111-1111-111111111111',
      email: validBody.email,
      first_name: firstName ?? '',
      last_name: lastName ?? '',
      enable_notifications: true,
      opt_for_newsletters: false,
      country: null,
    })
  })

  it.each([
    { first_name: '' },
    { first_name: '   ' },
    { first_name: null },
    { first_name: 123 },
    { last_name: '' },
    { last_name: '   ' },
    { last_name: null },
    { last_name: false },
  ])('rejects invalid supplied names: %j', async (names) => {
    const response = await postRegister({ ...validBody, ...names })
    expect(response.status).toBe(400)
    expect(await response.json()).toMatchObject({ error: 'invalid_request' })
    expect(rpcMock).not.toHaveBeenCalled()
    expect(signUpMock).not.toHaveBeenCalled()
    expect(usersUpsertMock).not.toHaveBeenCalled()
  })

  it.each(['password', 'Password!', 'Password123', 'PASSWORD123!', ''])('still rejects weak passwords without names: %j', async (password) => {
    const response = await postRegister({
      ...validBody,
      first_name: undefined,
      last_name: undefined,
      password,
    })
    expect(response.status).toBe(400)
    expect(await response.json()).toMatchObject({ error: 'invalid_request' })
    expect(rpcMock).not.toHaveBeenCalled()
    expect(signUpMock).not.toHaveBeenCalled()
  })

  it.each([true, false])('preserves signup attribution and explicit newsletter preference %s without forcing an onboarding version', async (newsletter) => {
    const attribution = {
      ref: 'readme-example',
      signup_source: 'plugin_example',
      signup_plugin: 'example',
      first_touch_type: 'plugin',
      first_touch_path: '/plugins/example/',
      utm_source: 'example-source',
      utm_medium: 'readme',
      utm_campaign: 'example-campaign',
      utm_content: 'creative-a',
      utm_term: 'capacitor-security',
      oppref: 'opaque-Example_click+/==',
    }
    const response = await postRegister({
      ...validBody,
      ...attribution,
      first_name: undefined,
      last_name: undefined,
      opt_for_newsletters: newsletter,
    })
    expect(response.status).toBe(200)
    expect(signUpMock).toHaveBeenCalledWith({
      email: validBody.email,
      password: validBody.password,
      options: { captchaToken: validBody.captcha_token, data: attribution },
    })
    expect(usersUpsertMock).toHaveBeenCalledWith({
      id: '11111111-1111-1111-1111-111111111111',
      email: validBody.email,
      first_name: '',
      last_name: '',
      enable_notifications: true,
      opt_for_newsletters: newsletter,
      country: null,
    })
  })


  it.each([42, {}, '', 'x'.repeat(1025), 'bad\nreference'])('ignores malformed optional click references without blocking signup: %s', async (oppref) => {
    const response = await postRegister({ ...validBody, oppref })
    expect(response.status).toBe(200)
    const request = signUpMock.mock.calls[0] as unknown as [{ options: { data: Record<string, unknown> } }]
    expect(request[0].options.data).not.toHaveProperty('oppref')
  })

  it('rejects non-boolean newsletter preferences before signup', async () => {
    const response = await postRegister({ ...validBody, opt_for_newsletters: 'true' })
    expect(response.status).toBe(400)
    expect(signUpMock).not.toHaveBeenCalled()
  })

  it('returns captcha_failed when GoTrue rejects the captcha token', async () => {
    signUpMock.mockResolvedValueOnce({
      data: { user: null, session: null },
      error: { code: 'captcha_failed', message: 'Captcha verification failed' },
    } as unknown as Awaited<ReturnType<typeof signUpMock>>)
    const response = await postRegister(validBody)
    expect(response.status).toBe(422)
    const body = await response.json() as { error: string }
    expect(body.error).toBe('captcha_failed')
  })

  it('returns weak_password with the GoTrue reason instead of a generic 500', async () => {
    signUpMock.mockResolvedValueOnce({
      data: { user: null, session: null },
      error: { code: 'weak_password', message: 'Password is too weak', status: 422 },
    } as unknown as Awaited<ReturnType<typeof signUpMock>>)
    const response = await postRegister(validBody)
    expect(response.status).toBe(422)
    const body = await response.json() as { error: string, message: string }
    expect(body.error).toBe('weak_password')
    expect(body.message).toBe('Password is too weak')
  })

  it('tells the user to pick another password when GoTrue finds it in a breach list', async () => {
    signUpMock.mockResolvedValueOnce({
      data: { user: null, session: null },
      error: { code: 'weak_password', message: 'Password is known to be weak and easy to guess, please choose a different one.', status: 422, reasons: ['pwned'] },
    } as unknown as Awaited<ReturnType<typeof signUpMock>>)
    const response = await postRegister(validBody)
    expect(response.status).toBe(422)
    const body = await response.json() as { error: string, message: string }
    expect(body.error).toBe('weak_password')
    expect(body.message).toBe('This password appeared in a data breach. Choose a different one.')
  })

  it('returns 429 when GoTrue reports a rate limit', async () => {
    signUpMock.mockResolvedValueOnce({
      data: { user: null, session: null },
      error: { code: 'over_request_rate_limit', message: 'Request rate limit reached', status: 429 },
    } as unknown as Awaited<ReturnType<typeof signUpMock>>)
    const response = await postRegister(validBody)
    expect(response.status).toBe(429)
    const body = await response.json() as { error: string }
    expect(body.error).toBe('too_many_requests')
  })

  it('does not rollback when signup succeeded but email confirmation is pending', async () => {
    signUpMock.mockResolvedValueOnce({
      data: {
        user: { id: '22222222-2222-2222-2222-222222222222', email_confirmed_at: undefined },
        session: null,
      },
      error: null,
    } as unknown as Awaited<ReturnType<typeof signUpMock>>)
    const response = await postRegister(validBody)
    expect(response.status).toBe(500)
    expect(usersDeleteMock).not.toHaveBeenCalled()
    expect(deleteUserMock).not.toHaveBeenCalled()
  })

  it('returns account_deleted when is_not_deleted is false', async () => {
    rpcMock.mockResolvedValueOnce({ data: false, error: null })
    const response = await postRegister(validBody)
    expect(response.status).toBe(403)
    const body = await response.json() as { error: string }
    expect(body.error).toBe('account_deleted')
    expect(signUpMock).not.toHaveBeenCalled()
  })

  describe('passwordless-first registration', () => {
    it('generates a high-entropy policy-compliant internal password', () => {
      const first = generatePasswordlessInternalPassword()
      const second = generatePasswordlessInternalPassword()
      expect(first).not.toBe(second)
      expect(first.length).toBeGreaterThanOrEqual(32)
      expect(new TextEncoder().encode(first).length).toBeLessThanOrEqual(72)
      expect(/[a-z]/.test(first)).toBe(true)
      expect(/[A-Z]/.test(first)).toBe(true)
      expect(/\d/.test(first)).toBe(true)
      expect(/[!@#$%^&*()_+\-=[\]{};':"\\|,.<>/?]/.test(first)).toBe(true)
    })

    it('creates an immediate session with email-only payload and records signup_auth_method=passwordless', async () => {
      const response = await postRegister({
        email: 'passwordless-user@example.com',
        passwordless: true,
        captcha_token: 'captcha-token',
        utm_source: 'google',
        utm_campaign: 'appflow-sunset',
        offer: 'direct',
      })
      expect(response.status).toBe(200)
      expect(await response.json()).toEqual({
        user: { id: '11111111-1111-1111-1111-111111111111' },
        session: { access_token: 'access-token', refresh_token: 'refresh-token' },
        passwordless: true,
      })

      expect(signUpMock).toHaveBeenCalledTimes(1)
      const signUpCall = (signUpMock.mock.calls[0] as unknown as [{ email: string, password: string, options: { captchaToken: string, data: Record<string, unknown> } }])[0]
      expect(signUpCall.email).toBe('passwordless-user@example.com')
      expect(signUpCall.password.length).toBeGreaterThanOrEqual(32)
      expect(signUpCall.options.captchaToken).toBe('captcha-token')
      expect(signUpCall.options.data).toEqual({
        utm_source: 'google',
        utm_campaign: 'appflow-sunset',
        signup_auth_method: 'passwordless',
      })
      expect(updateUserByIdMock).toHaveBeenCalledWith('11111111-1111-1111-1111-111111111111', { app_metadata: { offer: 'trial_card' } })
      expect(usersUpsertMock).toHaveBeenCalledWith(expect.objectContaining({
        id: '11111111-1111-1111-1111-111111111111',
        email: 'passwordless-user@example.com',
      }))
    })

    it('still requires Turnstile captcha on passwordless signup', async () => {
      const response = await postRegister({
        email: 'passwordless-user@example.com',
        passwordless: true,
      })
      expect(response.status).toBe(422)
      expect(await response.json()).toMatchObject({ error: 'captcha_failed' })
      expect(signUpMock).not.toHaveBeenCalled()
    })

    it('returns 409 email_exists on passwordless signup for an existing account', async () => {
      signUpMock.mockResolvedValueOnce({
        data: { user: null, session: null },
        error: { code: 'user_already_exists', message: 'User already registered', status: 422 },
      } as unknown as Awaited<ReturnType<typeof signUpMock>>)
      const response = await postRegister({
        email: 'existing-user@example.com',
        passwordless: true,
        captcha_token: 'captcha-token',
      })
      expect(response.status).toBe(409)
      expect(await response.json()).toMatchObject({ error: 'email_exists' })
    })

    it('rejects contradictory passwordless flag and password combinations with 400 invalid_request', async () => {
      const withPassword = await postRegister({
        email: 'contradict-1@example.com',
        passwordless: true,
        password: 'StrongPassword1!',
        captcha_token: 'captcha-token',
      })
      expect(withPassword.status).toBe(400)
      expect(await withPassword.json()).toMatchObject({ error: 'invalid_request' })

      const withoutPassword = await postRegister({
        email: 'contradict-2@example.com',
        passwordless: false,
        captcha_token: 'captcha-token',
      })
      expect(withoutPassword.status).toBe(400)
      expect(await withoutPassword.json()).toMatchObject({ error: 'invalid_request' })
      expect(signUpMock).not.toHaveBeenCalled()
    })
  })
})
