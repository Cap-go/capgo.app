import { sign } from 'hono/jwt'
import { Hono } from 'hono/tiny'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { middlewareAuth } from '../backend/functions/_backend/utils/hono_middleware.ts'
import { onError } from '../backend/functions/_backend/utils/on_error.ts'
import { mockPgClient } from './support/reylo-mock-client.ts'

const mocks = vi.hoisted(() => ({
  getClaimsFromJWT: vi.fn(),
  isIPRateLimited: vi.fn(),
  recordFailedAuth: vi.fn(),
  getPgClient: vi.fn(),
  gotrueFetch: vi.fn(),
}))

vi.mock('../backend/functions/_backend/utils/hono_jwt.ts', async original => ({
  ...await original<typeof import('../backend/functions/_backend/utils/hono_jwt.ts')>(),
  getClaimsFromJWT: mocks.getClaimsFromJWT,
}))

vi.mock('../backend/functions/_backend/utils/rate_limit.ts', async original => ({
  ...await original<typeof import('../backend/functions/_backend/utils/rate_limit.ts')>(),
  isIPRateLimited: mocks.isIPRateLimited,
  recordFailedAuth: mocks.recordFailedAuth,
}))

vi.mock('../backend/functions/_backend/utils/gotrue_admin.ts', async original => ({
  ...await original<typeof import('../backend/functions/_backend/utils/gotrue_admin.ts')>(),
  gotrueFetch: mocks.gotrueFetch,
}))

vi.mock('../backend/functions/_backend/utils/pg.ts', async original => ({
  ...await original<typeof import('../backend/functions/_backend/utils/pg.ts')>(),
  getPgClient: mocks.getPgClient,
  closeClient: async () => {},
}))

vi.mock('../backend/functions/_backend/utils/utils.ts', async original => ({
  ...await original<typeof import('../backend/functions/_backend/utils/utils.ts')>(),
  backgroundTask: async () => {},
}))

const VALID_JWT = 'eyJhbGciOiJFUzI1NiJ9.eyJzdWIiOiJ1c2VyLWp3dC0xIn0.valid-sig'
const INVALID_JWT = 'eyJhbGciOiJFUzI1NiJ9.eyJzdWIiOiJ1c2VyLWp3dC0xIn0.bad-sig'

function createApp() {
  const app = new Hono()
  app.onError(onError('api'))
  app.get('/private/stats/insights', middlewareAuth(), c => c.json({ userId: c.get('auth')?.userId }))
  return app
}

describe('middlewareAuth JWT vs IP failed-auth rate limit', () => {
  const resetAt = Date.now() + 120_000

  beforeEach(() => {
    vi.clearAllMocks()
    mocks.isIPRateLimited.mockResolvedValue({ limited: true, resetAt })
    mocks.getPgClient.mockRejectedValue(new Error('Unexpected PostgreSQL lookup'))
  })

  it('allows a valid JWT session even when the caller IP is rate-limited for failed API key auth', async () => {
    mocks.getClaimsFromJWT.mockResolvedValue({
      sub: 'user-jwt-1',
      email: 'demo@example.com',
    })

    const response = await createApp().fetch(new Request('http://localhost/private/stats/insights', {
      headers: {
        'authorization': `Bearer ${VALID_JWT}`,
        'cf-connecting-ip': '203.0.113.10',
      },
    }))

    expect(response.status).toBe(200)
    await expect(response.json()).resolves.toEqual({ userId: 'user-jwt-1' })
    expect(mocks.isIPRateLimited).not.toHaveBeenCalled()
    expect(mocks.recordFailedAuth).not.toHaveBeenCalled()
  })

  it('returns 429 when an invalid JWT arrives from an IP already at the failed-auth limit', async () => {
    mocks.getClaimsFromJWT.mockResolvedValue(null)

    const response = await createApp().fetch(new Request('http://localhost/private/stats/insights', {
      headers: {
        'authorization': `Bearer ${INVALID_JWT}`,
        'cf-connecting-ip': '203.0.113.10',
      },
    }))

    expect(response.status).toBe(429)
    expect(response.headers.get('Retry-After')).toBeTruthy()
    await expect(response.json()).resolves.toMatchObject({
      error: 'too_many_requests',
      moreInfo: {
        reason: 'too_many_failed_auth_attempts',
      },
    })
    expect(mocks.isIPRateLimited).toHaveBeenCalledTimes(1)
    expect(mocks.recordFailedAuth).not.toHaveBeenCalled()
  })

  it('still blocks API key and non-JWT requests from a rate-limited IP before verification or DB lookup', async () => {
    const headerCases: Record<string, string>[] = [
      { 'capgkey': '11111111-2222-4333-8444-555555555555', 'cf-connecting-ip': '203.0.113.10' },
      { 'authorization': 'some-non-jwt-token', 'cf-connecting-ip': '203.0.113.10' },
    ]
    for (const headers of headerCases) {
      vi.clearAllMocks()
      mocks.isIPRateLimited.mockResolvedValue({ limited: true, resetAt })

      const response = await createApp().fetch(new Request('http://localhost/private/stats/insights', { headers }))

      expect(response.status).toBe(429)
      expect(mocks.isIPRateLimited).toHaveBeenCalledTimes(1)
      expect(mocks.getClaimsFromJWT).not.toHaveBeenCalled()
      expect(mocks.getPgClient).not.toHaveBeenCalled()
    }
  })

  it('bounds remote calls on a limited IP while cached sessions still work', async ({ onTestFinished }) => {
    vi.useFakeTimers({ toFake: ['Date'] })
    onTestFinished(() => { vi.useRealTimers() })
    const start = Date.now()
    vi.setSystemTime(start)
    const real = await vi.importActual<typeof import('../backend/functions/_backend/utils/hono_jwt.ts')>('../backend/functions/_backend/utils/hono_jwt.ts')
    mocks.getClaimsFromJWT.mockImplementation(real.getClaimsFromJWT)
    // The session reset lookup of a verified token: no reset recorded.
    mocks.getPgClient.mockResolvedValue(mockPgClient(async () => ({ rows: [] })))
    mocks.gotrueFetch.mockResolvedValueOnce(new Response('{}')).mockResolvedValue(new Response(null, { status: 401 }))
    const app = createApp()
    const token = (sub: string) => sign({ sub, exp: Math.floor(Date.now() / 1000) + 3600 }, 'fixture', 'HS256')
    const request = (jwt: string) => app.request('/private/stats/insights', {
      headers: { 'authorization': `Bearer ${jwt}`, 'cf-connecting-ip': '203.0.113.11' },
    })
    const session = await token('verified')
    const rejected = await token('unverified')
    expect((await request(session)).status).toBe(200)
    const responses = await Promise.all(Array.from({ length: 10 }, () => request(rejected)))
    expect(responses.every(response => response.status === 429)).toBe(true)
    expect((await request(session)).status).toBe(200)
    expect(mocks.gotrueFetch).toHaveBeenCalledTimes(5)

    vi.setSystemTime(start + 3000)
    const coldSession = await token('cold')
    const blocked = await request(coldSession)
    expect(blocked.status).toBe(429)
    expect(blocked.headers.get('Retry-After')).toBe('7')
    expect(await blocked.json()).toMatchObject({ moreInfo: { retryAfterSeconds: 7, rateLimitResetAt: start + 10_000 } })

    vi.setSystemTime(start + 10_000)
    mocks.gotrueFetch.mockResolvedValueOnce(new Response('{}'))
    expect((await request(coldSession)).status).toBe(200)
    expect(mocks.gotrueFetch).toHaveBeenCalledTimes(6)
    expect((await request(rejected)).status).toBe(429)
  })

  it('still blocks unauthenticated requests from a rate-limited IP', async () => {
    const response = await createApp().fetch(new Request('http://localhost/private/stats/insights', {
      headers: {
        'cf-connecting-ip': '203.0.113.10',
      },
    }))

    expect(response.status).toBe(429)
    expect(mocks.isIPRateLimited).toHaveBeenCalledTimes(1)
  })
})
