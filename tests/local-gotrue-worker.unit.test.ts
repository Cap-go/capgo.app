import { decode } from 'hono/jwt'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { forwardToLocalGoTrue } from '../scripts/lib/local-gotrue.ts'

const BASE = 'http://127.0.0.1:54329/auth/v1'
const SERVICE_KEY = 'local-service-key'
const fetchMock = vi.fn()
let signingKeys: string

beforeAll(async () => {
  const pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify'])
  const jwk = await crypto.subtle.exportKey('jwk', pair.privateKey)
  signingKeys = JSON.stringify([{ ...jwk, kid: 'local-kid', use: 'sig', key_ops: ['sign', 'verify'], alg: 'ES256' }])
})

beforeEach(() => {
  vi.stubGlobal('fetch', fetchMock)
  fetchMock.mockReset()
  fetchMock.mockResolvedValue(new Response('{}', { status: 200 }))
})
afterEach(() => vi.unstubAllGlobals())

function forwarded() {
  const [request, init] = fetchMock.mock.calls[0] as [Request, RequestInit]
  return { request, init }
}

describe('local GoTrue Worker', () => {
  it('forwards the binding request to the local GoTrue with its path, query, method and body', async () => {
    await forwardToLocalGoTrue(new Request('https://gotrue/token?grant_type=password', {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-forwarded-for': '203.0.113.9' },
      body: '{"email":"a"}',
    }), { GOTRUE_LOCAL_URL: `${BASE}/`, SUPABASE_SERVICE_ROLE_KEY: SERVICE_KEY })
    const { request, init } = forwarded()
    expect(request.url).toBe(`${BASE}/token?grant_type=password`)
    expect(request.method).toBe('POST')
    expect(request.headers.get('x-forwarded-for')).toBe('203.0.113.9')
    expect(await request.text()).toBe('{"email":"a"}')
    // GoTrue's redirects (email verification, SSO) go back to the caller.
    expect(init.redirect).toBe('manual')
  })

  it('swaps the service key for an ES256 service_role token signed with GoTrue\'s key, as production does', async () => {
    await forwardToLocalGoTrue(new Request('https://gotrue/admin/users', {
      headers: { apikey: SERVICE_KEY, authorization: `Bearer ${SERVICE_KEY}` },
    }), { GOTRUE_LOCAL_URL: BASE, SUPABASE_SERVICE_ROLE_KEY: SERVICE_KEY, GOTRUE_JWT_KEYS: signingKeys })
    const { request } = forwarded()
    expect(request.headers.has('apikey')).toBe(false)
    const token = request.headers.get('authorization')?.replace(/^Bearer /, '') ?? ''
    const { header, payload } = decode(token)
    expect(header).toMatchObject({ alg: 'ES256', kid: 'local-kid' })
    expect(payload).toMatchObject({ role: 'service_role', iss: BASE })
  })

  it('passes the service key through unchanged without GoTrue\'s signing key, and never touches a user session', async () => {
    await forwardToLocalGoTrue(new Request('https://gotrue/admin/users', { headers: { authorization: `Bearer ${SERVICE_KEY}` } }), { GOTRUE_LOCAL_URL: BASE, SUPABASE_SERVICE_ROLE_KEY: SERVICE_KEY })
    expect(forwarded().request.headers.get('authorization')).toBe(`Bearer ${SERVICE_KEY}`)
    fetchMock.mockClear()
    await forwardToLocalGoTrue(new Request('https://gotrue/user', { headers: { authorization: 'Bearer user.session.jwt' } }), { GOTRUE_LOCAL_URL: BASE, SUPABASE_SERVICE_ROLE_KEY: SERVICE_KEY, GOTRUE_JWT_KEYS: signingKeys })
    expect(forwarded().request.headers.get('authorization')).toBe('Bearer user.session.jwt')
  })

  it('answers 503 without GOTRUE_LOCAL_URL', async () => {
    const response = await forwardToLocalGoTrue(new Request('https://gotrue/health'), {})
    expect(response.status).toBe(503)
    expect(fetchMock).not.toHaveBeenCalled()
  })
})
