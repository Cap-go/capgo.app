import { HTTPException } from 'hono/http-exception'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { app, consoleAuthPath } from '../backend/functions/_backend/private/console_auth_proxy'

// Every environment reaches GoTrue through the GOTRUE binding; a plain fetch would mean a URL path.
const fetchMock = vi.fn()
const goTrueFetch = vi.fn()
const bindings = { GOTRUE: { fetch: goTrueFetch } }
const ENV: Record<string, string> = { SUPABASE_URL: 'https://auth.example.co/', SUPABASE_ANON_KEY: 'anon-key', SUPABASE_SERVICE_ROLE_KEY: 'sb_secret_test', ENV_NAME: 'capgo_api-local', WEBAPP_URL: 'https://console.example/' }
const USER_JWT = 'Bearer eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiJ1In0.sig'
let env = ENV
const { checkTokens, TX } = vi.hoisted(() => ({ checkTokens: vi.fn(), TX: { transaction: true } }))
vi.mock('../backend/functions/_backend/utils/pg.ts', () => ({
  getPgClient: async () => ({}),
  closeClient: async () => {},
  withPgTransaction: async (_client: unknown, run: (tx: unknown) => unknown) => run(TX),
}))
vi.mock('../backend/functions/_backend/private/auth_queries.generated.ts', () => ({ checkEmailChangeTokens: { run: checkTokens } }))
vi.mock('../backend/functions/_backend/utils/pg_auth_lookup.ts', () => ({
  throwDatabaseLookupError: () => {
    throw new HTTPException(503)
  },
}))
vi.mock('../backend/functions/_backend/utils/hono.ts', () => ({
  quickError: (status: number, error: string) => Response.json({ error }, { status }),
}))
vi.mock('../backend/functions/_backend/utils/utils.ts', () => ({
  getEnv: (_c: unknown, key: string) => env[key] ?? '',
}))

beforeEach(() => {
  env = ENV
  vi.stubGlobal('fetch', fetchMock)
  fetchMock.mockReset()
  goTrueFetch.mockReset()
  checkTokens.mockReset().mockResolvedValue({ awaits_new_address: false, confirmable_tokens: 1 })
  goTrueFetch.mockResolvedValue(new Response('{"access_token":"t"}', { status: 200, headers: { 'content-type': 'application/json', 'set-cookie': 'leak=1' } }))
})
afterEach(() => {
  expect(fetchMock).not.toHaveBeenCalled()
  vi.unstubAllGlobals()
})

async function relay(path: string, init: RequestInit = {}) {
  const response = await app.request(`https://api.example.com/private/console/auth/${path}`, init, bindings)
  const call = goTrueFetch.mock.calls[0]
  return { response, url: call ? String(call[0]) : null, init: call?.[1] as RequestInit | undefined, headers: call ? new Headers(call[1].headers) : null }
}

describe('console auth relay', () => {
  it('relays allowed endpoints through the binding with the Cloudflare address and no API key', async () => {
    const { response, url, init, headers } = await relay('token?grant_type=password', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'cf-connecting-ip': '203.0.113.9', 'x-forwarded-for': '198.51.100.4', 'cookie': 'session=secret', 'x-client-info': 'capgo-console', 'authorization': 'Bearer sb_publishable_x' },
      body: JSON.stringify({ email: 'a', password: 'b' }),
    })
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ access_token: 't' })
    expect(response.headers.get('set-cookie')).toBeNull()
    expect(response.headers.get('cache-control')).toBe('no-store')

    expect(url).toBe('https://gotrue/token?grant_type=password')
    expect(init?.method).toBe('POST')
    expect(init?.redirect).toBe('manual')
    expect(headers?.get('x-forwarded-for')).toBe('203.0.113.9')
    expect(headers?.get('x-client-info')).toBe('capgo-console')
    expect(headers?.has('cookie')).toBe(false)
    expect(headers?.has('apikey')).toBe(false)
    // A client-chosen non-JWT bearer is dropped, never relayed.
    expect(headers?.has('authorization')).toBe(false)
    expect(headers?.has('sb-forwarded-for')).toBe(false)
    expect(Buffer.from(init?.body as ArrayBuffer).toString()).toBe('{"email":"a","password":"b"}')
  })

  it('only forwards cf-connecting-ip to GoTrue, never client x-forwarded-for', async () => {
    const spoofed = await relay('user', { headers: { 'x-forwarded-for': '198.51.100.4' } })
    expect(spoofed.headers?.has('x-forwarded-for')).toBe(false)
    goTrueFetch.mockClear()
    const trusted = await relay('user', { headers: { 'cf-connecting-ip': '203.0.113.9', 'x-forwarded-for': '198.51.100.4' } })
    expect(trusted.headers?.get('x-forwarded-for')).toBe('203.0.113.9')
  })

  it('relays only a user session and leaves the CAPTCHA to GoTrue', async () => {
    const { headers, init } = await relay('signup', { method: 'POST', headers: { 'cf-connecting-ip': '203.0.113.9', 'authorization': USER_JWT }, body: '{}' })
    expect(headers?.get('authorization')).toBe(USER_JWT)
    expect(Buffer.from(init?.body as ArrayBuffer).toString()).toBe('{}')
  })

  it('passes GoTrue redirects back to the browser so email links and SSO complete', async () => {
    goTrueFetch.mockResolvedValueOnce(new Response(null, { status: 303, headers: { location: 'https://console.example/login#access_token=x' } }))
    const { response, url } = await relay('verify?token=abc&type=signup')
    expect(response.status).toBe(303)
    expect(response.headers.get('location')).toBe('https://console.example/login#access_token=x')
    expect(url).toBe('https://gotrue/verify?token=abc&type=signup')
  })

  it('never relays admin or unknown endpoints', async () => {
    for (const path of ['admin/users', 'admin/generate_link', 'invite', '../rest/v1/users', 'factors/x/y/z', '']) {
      const response = await app.request(`https://api.example.com/private/console/auth/${path}`, { method: 'POST' }, bindings)
      expect(response.status, path).toBe(404)
    }
    expect(goTrueFetch).not.toHaveBeenCalled()
    expect(consoleAuthPath('/private/console/auth/factors/abc-123/verify')).toBe('factors/abc-123/verify')
    expect(consoleAuthPath('/private/console/auth/admin/users')).toBeNull()
  })

  it('rejects passkey and settings endpoints', () => {
    for (const path of [
      'settings',
      'passkeys',
      'passkeys/authentication/options',
      'passkeys/authentication/verify',
      'passkeys/registration/options',
      'passkeys/registration/verify',
      'passkeys/0b0c6a5e-6f5c-4a4e-9d43-2a1f0c3b9e11',
      'admin/users/u/passkeys',
      'admin/users/u/passkeys/p',
    ])
      expect(consoleAuthPath(`/private/console/auth/${path}`), path).toBeNull()
  })

  it('relays SAML, JWKS and health endpoints, and accepts large SAML assertions only on the ACS', async () => {
    for (const path of ['sso/saml/metadata', '.well-known/jwks.json', 'health']) {
      goTrueFetch.mockClear()
      const { url } = await relay(path)
      expect(url, path).toBe(`https://gotrue/${path}`)
    }
    const assertion = `SAMLResponse=${'x'.repeat(200 * 1024)}`
    goTrueFetch.mockClear()
    const acs = await relay('sso/saml/acs', { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: assertion })
    expect(acs.response.status).toBe(200)
    const tooLarge = await app.request('https://api.example.com/private/console/auth/signup', { method: 'POST', body: assertion }, bindings)
    expect(tooLarge.status).toBe(413)
  })

  it('rejects oversized bodies before contacting GoTrue', async () => {
    const response = await app.request('https://api.example.com/private/console/auth/signup', { method: 'POST', body: 'x'.repeat(70 * 1024) }, bindings)
    expect(response.status).toBe(413)
    const declared = await app.request('https://api.example.com/private/console/auth/signup', { method: 'POST', headers: { 'content-length': String(80 * 1024) }, body: '{}' }, bindings)
    expect(declared.status).toBe(413)
    expect(goTrueFetch).not.toHaveBeenCalled()
  })

  it('answers 503 without the GOTRUE binding in every environment, the local stack included', async () => {
    for (const envName of ['capgo_api-local', 'capgo_api-prod', 'capgo_api-preprod', '']) {
      env = { ...ENV, ENV_NAME: envName }
      const response = await app.request('https://api.example.com/private/console/auth/token?grant_type=password', {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'cf-connecting-ip': '203.0.113.9' },
        body: JSON.stringify({ email: 'a', password: 'b' }),
      })
      expect(response.status, envName).toBe(503)
      expect(await response.json(), envName).toEqual({ error: 'gotrue_unavailable' })
    }
  })
})

describe('email-change verification order', () => {
  const post = (body: string) => relay('verify', { method: 'POST', headers: { 'content-type': 'application/json' }, body })

  it('holds the link of the current address until the new address is confirmed', async () => {
    checkTokens.mockResolvedValue({ awaits_new_address: true, confirmable_tokens: 0 })
    const { response } = await relay('verify?token=current-hash&type=email_change&redirect_to=https%3A%2F%2Felsewhere.example')
    expect(response.status).toBe(303)
    const location = response.headers.get('location') ?? ''
    expect(location).toMatch(/^https:\/\/console\.example\/login#message=/)
    expect(checkTokens).toHaveBeenCalledWith(TX, { tokenHashes: ['current-hash'] })

    const posted = await post(JSON.stringify({ type: 'email_change', token_hash: 'current-hash' }))
    expect(posted.response.status).toBe(409)
    expect(goTrueFetch).not.toHaveBeenCalled()
  })

  it('relays the link of the new address, and the current one after it', async () => {
    const { response, url } = await relay('verify?token=new-hash&type=email_change&redirect_to=https%3A%2F%2Fconsole.example%2Flogin')
    expect(response.status).toBe(200)
    expect(url).toBe('https://gotrue/verify?token=new-hash&type=email_change&redirect_to=https%3A%2F%2Fconsole.example%2Flogin')
  })

  it('forwards exactly the type and token it checked', async () => {
    const query = await relay('verify?token=first&token=second&type=email_change&Type=signup&other=1')
    expect(query.url).toBe('https://gotrue/verify?token=first&type=email_change')
    expect(checkTokens).toHaveBeenLastCalledWith(TX, { tokenHashes: ['first'] })

    goTrueFetch.mockClear()
    const body = await post('{"type":"signup","token_hash":"a","Type":"email_change","TOKEN_HASH":"b"}')
    expect(JSON.parse(Buffer.from(body.init?.body as ArrayBuffer).toString())).toEqual({ type: 'signup', token_hash: 'a' })
  })

  it('accepts only the link, not a code, for an email change', async () => {
    const { response } = await post(JSON.stringify({ type: 'email_change', email: 'a@example.com', token: '123456' }))
    expect(response.status).toBe(400)
    expect((await post('not json')).response.status).toBe(400)
    expect(goTrueFetch).not.toHaveBeenCalled()
  })

  it('keeps other verifications free of the lookup', async () => {
    const { init } = await post(JSON.stringify({ type: 'email', email: 'a@example.com', token: '123456' }))
    expect(JSON.parse(Buffer.from(init?.body as ArrayBuffer).toString())).toEqual({ type: 'email', token: '123456', email: 'a@example.com' })
    expect(checkTokens).not.toHaveBeenCalled()
  })

  it('refuses a token the lookup does not find', async () => {
    checkTokens.mockResolvedValue({ awaits_new_address: false, confirmable_tokens: 0 })
    const { response } = await relay('verify?token=missing-hash&type=email_change')
    expect(response.status).toBe(303)
    expect(response.headers.get('location')).toBe('https://console.example/login#error=access_denied&error_code=otp_expired&error_description=Email+link+is+invalid+or+has+expired')
    expect((await post(JSON.stringify({ type: 'email_change', token_hash: 'missing-hash' }))).response.status).toBe(403)
    expect(goTrueFetch).not.toHaveBeenCalled()
  })

  it('refuses a request where only one of two tokens is known, or without a token', async () => {
    expect((await relay('verify?token=new-hash&token_hash=missing-hash&type=email_change')).response.status).toBe(303)
    checkTokens.mockResolvedValue({ awaits_new_address: false, confirmable_tokens: 0 })
    expect((await relay('verify?type=email_change')).response.status).toBe(303)
    expect(goTrueFetch).not.toHaveBeenCalled()
  })

  it('does not relay when the lookup fails', async () => {
    checkTokens.mockRejectedValue(new Error('Connection terminated unexpectedly'))
    const { response } = await relay('verify?token=new-hash&type=email_change')
    expect(response.status).toBe(503)
    expect((await post(JSON.stringify({ type: 'email_change', token_hash: 'new-hash' }))).response.status).toBe(503)
    expect(goTrueFetch).not.toHaveBeenCalled()
  })
})
