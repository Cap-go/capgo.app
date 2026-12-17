import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { forwardToLocalGoTrue } from '../scripts/lib/local-gotrue.ts'

const BASE = 'http://127.0.0.1:54329/auth/v1'
const fetchMock = vi.fn()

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
    }), { GOTRUE_LOCAL_URL: `${BASE}/` })
    const { request, init } = forwarded()
    expect(request.url).toBe(`${BASE}/token?grant_type=password`)
    expect(request.method).toBe('POST')
    expect(request.headers.get('x-forwarded-for')).toBe('203.0.113.9')
    expect(await request.text()).toBe('{"email":"a"}')
    // GoTrue's redirects (email verification, SSO) go back to the caller.
    expect(init.redirect).toBe('manual')
  })

  it('passes credentials through unchanged: the local GoTrue accepts the HS256 service key', async () => {
    await forwardToLocalGoTrue(new Request('https://gotrue/admin/users', { headers: { apikey: 'service-key', authorization: 'Bearer service-key' } }), { GOTRUE_LOCAL_URL: BASE })
    const { request } = forwarded()
    expect(request.headers.get('apikey')).toBe('service-key')
    expect(request.headers.get('authorization')).toBe('Bearer service-key')
  })

  it('answers 503 without GOTRUE_LOCAL_URL', async () => {
    const response = await forwardToLocalGoTrue(new Request('https://gotrue/health'), {})
    expect(response.status).toBe(503)
    expect(fetchMock).not.toHaveBeenCalled()
  })
})
