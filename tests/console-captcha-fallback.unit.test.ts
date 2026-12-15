import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { HTTPException } from 'hono/http-exception'
import * as rateLimitModule from '../supabase/functions/_backend/utils/rate_limit.ts'
import * as domainEnforcementModule from '../supabase/functions/_backend/private/sso/domain-enforcement.ts'
import { app, isCaptchaFallbackUnknownUserUpstream } from '../supabase/functions/_backend/private/console_captcha_fallback'

const fetchMock = vi.fn()
const goTrueFetch = vi.fn()
let env: Record<string, string> = {}
const goTrueBindings = { GOTRUE: { fetch: goTrueFetch } }
const originHeaders = { 'content-type': 'application/json', origin: 'https://console.capgo.app' }

vi.mock('../supabase/functions/_backend/utils/hono.ts', async importOriginal => {
  const original = await importOriginal<typeof import('../supabase/functions/_backend/utils/hono.ts')>()
  return { ...original }
})
vi.mock('../supabase/functions/_backend/utils/utils.ts', () => ({
  getEnv: (_c: unknown, key: string) => env[key] ?? '',
}))

app.onError((err, c) => {
  if (err instanceof HTTPException) {
    const cause = err.cause as { error?: string, message?: string, moreInfo?: Record<string, unknown> } | undefined
    return c.json({
      error: cause?.error ?? 'error',
      message: cause?.message ?? err.message,
      moreInfo: cause?.moreInfo ?? {},
    }, err.status)
  }
  throw err
})

beforeEach(() => {
  env = {
    CAPTCHA_SECRET_KEY: 'turnstile-secret',
    SUPABASE_SERVICE_ROLE_KEY: 'sb_secret_test',
    SUPABASE_URL: 'https://auth.example.co/',
    WEBAPP_URL: 'https://console.capgo.app/',
  }
  vi.stubGlobal('fetch', fetchMock)
  fetchMock.mockReset()
  fetchMock.mockResolvedValue(new Response('{}', { status: 200 }))
  goTrueFetch.mockReset()
  goTrueFetch.mockResolvedValue(new Response('{}', { status: 200 }))
  vi.spyOn(domainEnforcementModule, 'isEmailDomainSsoEnforced').mockResolvedValue(false)
  vi.spyOn(rateLimitModule, 'reserveCaptchaFallbackQuota').mockResolvedValue({ limited: false })
})

function postCaptchaFallback(body: unknown, init: { headers?: Record<string, string>, bindings?: typeof goTrueBindings } = {}) {
  return app.request('http://localhost/', {
    method: 'POST',
    headers: { ...originHeaders, ...init.headers },
    body: JSON.stringify(body),
  }, init.bindings)
}

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('console captcha fallback', () => {
  it('rejects without captcha secret configured', async () => {
    env = { ...env, CAPTCHA_SECRET_KEY: '' }
    const response = await app.request('http://localhost/', {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: 'https://console.capgo.app' },
      body: JSON.stringify({ email: 'user@example.com', purpose: 'magic_link' }),
    })
    expect(response.status).toBe(503)
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('rejects requests with a missing Origin header', async () => {
    const response = await app.request('http://localhost/', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email: 'user@example.com', purpose: 'magic_link' }),
    })
    expect(response.status).toBe(403)
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('rejects requests with a disallowed Origin header', async () => {
    const response = await app.request('http://localhost/', {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: 'https://evil.example' },
      body: JSON.stringify({ email: 'user@example.com', purpose: 'magic_link' }),
    })
    expect(response.status).toBe(403)
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('sends magic link otp without password and without captcha token', async () => {
    const response = await app.request('http://localhost/', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        origin: 'https://console.capgo.app',
        'cf-connecting-ip': '203.0.113.50',
      },
      body: JSON.stringify({ email: 'user@example.com', purpose: 'magic_link' }),
    })
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ status: 'ok' })

    const [url, init] = fetchMock.mock.calls[0]
    expect(String(url)).toBe('https://auth.example.co/auth/v1/otp')
    expect(init.method).toBe('POST')
    const headers = new Headers(init.headers)
    expect(headers.get('apikey')).toBe('sb_secret_test')
    expect(headers.get('sb-forwarded-for')).toBe('203.0.113.50')
    expect(JSON.parse(String(init.body))).toEqual({ email: 'user@example.com', create_user: false, data: {} })
  })

  it('forwards allowlisted redirect_to on magic_link and drops disallowed origins', async () => {
    const allowed = await app.request('http://localhost/', {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: 'https://console.capgo.app' },
      body: JSON.stringify({
        email: 'user@example.com',
        purpose: 'magic_link',
        redirect_to: 'https://console.capgo.app/login?to=%2Fonboarding%2Fapp',
      }),
    })
    expect(allowed.status).toBe(200)
    expect(String(fetchMock.mock.calls[0][0])).toBe('https://auth.example.co/auth/v1/otp?redirect_to=https%3A%2F%2Fconsole.capgo.app%2Flogin%3Fto%3D%252Fonboarding%252Fapp')

    const disallowed = await app.request('http://localhost/', {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: 'https://console.capgo.app' },
      body: JSON.stringify({
        email: 'user@example.com',
        purpose: 'magic_link',
        redirect_to: 'https://evil.example/steal',
      }),
    })
    expect(disallowed.status).toBe(200)
    expect(String(fetchMock.mock.calls[1][0])).toBe('https://auth.example.co/auth/v1/otp')
  })

  it('refuses magic link when SSO is enforced for the email domain', async () => {
    vi.mocked(domainEnforcementModule.isEmailDomainSsoEnforced).mockResolvedValueOnce(true)

    const response = await app.request('http://localhost/', {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: 'https://console.capgo.app' },
      body: JSON.stringify({ email: 'user@sso-org.com', purpose: 'magic_link' }),
    })

    expect(response.status).toBe(403)
    const payload = await response.json() as { error?: string }
    expect(payload.error).toBe('sso_enforced')
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('relays the submitted email to auth while rate limits use normalized quota keys', async () => {
    const recordSpy = vi.spyOn(rateLimitModule, 'reserveCaptchaFallbackQuota')
    const submitted = 'John.Doe+promo@gmail.com'

    const response = await app.request('http://localhost/', {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: 'https://console.capgo.app' },
      body: JSON.stringify({ email: submitted, purpose: 'magic_link' }),
    })
    expect(response.status).toBe(200)

    expect(JSON.parse(String(fetchMock.mock.calls[0][1].body)).email).toBe(submitted)
    expect(recordSpy).toHaveBeenCalledWith(expect.anything(), 'johndoe@gmail.com')
  })

  it('reserves quota before relaying to auth', async () => {
    const reserveSpy = vi.spyOn(rateLimitModule, 'reserveCaptchaFallbackQuota')
    const recordOrder: string[] = []
    reserveSpy.mockImplementation(async () => {
      recordOrder.push('reserve')
      return { limited: false }
    })
    fetchMock.mockImplementation(async () => {
      recordOrder.push('fetch')
      return new Response('{}', { status: 200 })
    })

    await app.request('http://localhost/', {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: 'https://console.capgo.app' },
      body: JSON.stringify({ email: 'user@example.com', purpose: 'magic_link' }),
    })

    expect(recordOrder).toEqual(['reserve', 'fetch'])
  })

  it('replaces recover redirect_to when origin is not the console webapp', async () => {
    const response = await app.request('http://localhost/', {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: 'https://console.capgo.app' },
      body: JSON.stringify({
        email: 'user@example.com',
        purpose: 'recover',
        redirect_to: 'https://evil.example/steal',
      }),
    })
    expect(response.status).toBe(200)

    const [url] = fetchMock.mock.calls[0]
    expect(String(url)).toContain('redirect_to=')
    expect(decodeURIComponent(String(url))).toContain('https://console.capgo.app/forgot_password?step=2')
    expect(decodeURIComponent(String(url))).not.toContain('evil.example')
  })

  it('allows console.capgo.com.cn Origin for magic link', async () => {
    const response = await app.request('http://localhost/', {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: 'https://console.capgo.com.cn' },
      body: JSON.stringify({ email: 'user@example.com', purpose: 'magic_link' }),
    })
    expect(response.status).toBe(200)
    expect(fetchMock).toHaveBeenCalled()
  })

  it('keeps recover redirect_to when origin is console.capgo.com.cn', async () => {
    const allowed = 'https://console.capgo.com.cn/forgot_password?step=2'
    const response = await app.request('http://localhost/', {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: 'https://console.capgo.com.cn' },
      body: JSON.stringify({
        email: 'user@example.com',
        purpose: 'recover',
        redirect_to: allowed,
      }),
    })
    expect(response.status).toBe(200)
    const [url] = fetchMock.mock.calls[0]
    expect(decodeURIComponent(String(url))).toContain(allowed)
  })

  it('keeps recover redirect_to when origin matches the console webapp', async () => {
    const allowed = 'https://console.capgo.app/forgot_password?step=2&foo=bar'
    const response = await app.request('http://localhost/', {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: 'https://console.capgo.app' },
      body: JSON.stringify({
        email: 'user@example.com',
        purpose: 'recover',
        redirect_to: allowed,
      }),
    })
    expect(response.status).toBe(200)

    const [url] = fetchMock.mock.calls[0]
    expect(decodeURIComponent(String(url))).toContain(allowed)
  })

  it('returns operational failure for invalid relay credentials', async () => {
    fetchMock.mockResolvedValueOnce(new Response('{}', { status: 401 }))
    const response = await app.request('http://localhost/', {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: 'https://console.capgo.app' },
      body: JSON.stringify({ email: 'user@example.com', purpose: 'magic_link' }),
    })
    expect(response.status).toBe(503)
    const payload = await response.json() as { error?: string }
    expect(payload.error).toBe('captcha_fallback_failed')
  })

  it('returns ok for unknown-user upstream errors', async () => {
    goTrueFetch.mockResolvedValueOnce(new Response(JSON.stringify({ error_code: 'user_not_found' }), {
      status: 404,
      headers: { 'x-sb-error-code': 'user_not_found' },
    }))
    const response = await postCaptchaFallback(
      { email: 'unknown@example.com', purpose: 'magic_link' },
      { bindings: goTrueBindings },
    )
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ status: 'ok' })
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('returns ok for GoTrue otp_disabled when magic link targets a missing user', async () => {
    goTrueFetch.mockResolvedValueOnce(new Response(JSON.stringify({
      code: 422,
      error_code: 'otp_disabled',
      msg: 'Signups not allowed for otp',
    }), {
      status: 422,
      headers: { 'x-sb-error-code': 'otp_disabled' },
    }))
    const response = await postCaptchaFallback(
      { email: 'unknown@example.com', purpose: 'magic_link' },
      { bindings: goTrueBindings },
    )
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ status: 'ok' })
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('returns 502 for email_provider_disabled instead of faking ok', async () => {
    goTrueFetch.mockResolvedValueOnce(new Response(JSON.stringify({
      code: 400,
      error_code: 'email_provider_disabled',
      msg: 'Email logins are disabled',
    }), {
      status: 400,
      headers: { 'x-sb-error-code': 'email_provider_disabled' },
    }))
    const response = await postCaptchaFallback(
      { email: 'user@example.com', purpose: 'recover' },
      { bindings: goTrueBindings },
    )
    expect(response.status).toBe(502)
    const payload = await response.json() as { error?: string }
    expect(payload.error).toBe('captcha_fallback_failed')
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('returns 502 for other upstream client errors that are not unknown-user anti-enumeration', async () => {
    goTrueFetch.mockResolvedValueOnce(new Response(JSON.stringify({ error_code: 'captcha_failed' }), { status: 400 }))
    const response = await postCaptchaFallback(
      { email: 'user@example.com', purpose: 'magic_link' },
      { bindings: goTrueBindings },
    )
    expect(response.status).toBe(502)
  })

  it('surfaces upstream rate limits instead of a generic ok', async () => {
    fetchMock.mockResolvedValueOnce(new Response('{}', { status: 429 }))
    const response = await app.request('http://localhost/', {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: 'https://console.capgo.app' },
      body: JSON.stringify({ email: 'user@example.com', purpose: 'magic_link' }),
    })
    expect(response.status).toBe(429)
    expect(await response.text()).toContain('Too many requests')
  })

  it('classifies unknown-user upstream error codes for anti-enumeration', () => {
    expect(isCaptchaFallbackUnknownUserUpstream(404, 'user_not_found')).toBe(true)
    expect(isCaptchaFallbackUnknownUserUpstream(422, 'signup_disabled')).toBe(true)
    expect(isCaptchaFallbackUnknownUserUpstream(422, 'otp_disabled')).toBe(true)
    expect(isCaptchaFallbackUnknownUserUpstream(400, 'email_provider_disabled')).toBe(false)
    expect(isCaptchaFallbackUnknownUserUpstream(422, undefined)).toBe(false)
  })

  it('never exposes a password grant path on this endpoint', async () => {
    const response = await app.request('http://localhost/', {
      method: 'POST',
      headers: { 'content-type': 'application/json', origin: 'https://console.capgo.app' },
      body: JSON.stringify({ email: 'user@example.com', purpose: 'magic_link' }),
    })
    expect(response.status).toBe(200)
    const upstreamBody = JSON.parse(String(fetchMock.mock.calls[0][1].body))
    expect(upstreamBody).not.toHaveProperty('password')
    expect(upstreamBody).not.toHaveProperty('grant_type')
  })
})

describe('console captcha fallback GoTrue relay (GOTRUE binding)', () => {
  it('relays recover, otp and resend through GOTRUE with trusted service headers', async () => {
    for (const purpose of ['magic_link', 'recover', 'resend_signup'] as const) {
      goTrueFetch.mockClear()
      const email = 'user@example.com'
      const body: Record<string, unknown> = { email, purpose }
      if (purpose === 'recover')
        body.redirect_to = 'https://console.capgo.app/forgot_password?step=2'
      if (purpose === 'magic_link')
        body.redirect_to = 'https://console.capgo.app/login'

      const response = await postCaptchaFallback(body, {
        bindings: goTrueBindings,
        headers: { 'cf-connecting-ip': '203.0.113.50' },
      })
      expect(response.status).toBe(200)
      expect(goTrueFetch).toHaveBeenCalledTimes(1)
      expect(fetchMock).not.toHaveBeenCalled()

      const [url, init] = goTrueFetch.mock.calls[0]
      const path = purpose === 'magic_link' ? 'otp' : purpose === 'recover' ? 'recover' : 'resend'
      expect(String(url)).toMatch(`https://gotrue/${path}`)
      const headers = new Headers(init.headers)
      expect(headers.get('apikey')).toBe('sb_secret_test')
      expect(headers.get('x-forwarded-for')).toBe('203.0.113.50')
      expect(headers.get('sb-forwarded-for')).toBeNull()
      const parsedBody = JSON.parse(String(init.body))
      expect(parsedBody.gotrue_meta_security).toBeUndefined()
    }
  })

  it('falls back to hosted Supabase Auth when the GOTRUE binding is absent', async () => {
    const response = await postCaptchaFallback({ email: 'user@example.com', purpose: 'magic_link' })
    expect(response.status).toBe(200)
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(goTrueFetch).not.toHaveBeenCalled()
    expect(String(fetchMock.mock.calls[0][0])).toBe('https://auth.example.co/auth/v1/otp')
  })
})
