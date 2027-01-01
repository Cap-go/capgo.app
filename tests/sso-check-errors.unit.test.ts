import { beforeEach, describe, expect, it, vi } from 'vitest'
import { mockPgClient } from './support/reylo-mock-client.ts'

const {
  backgroundTaskMock,
  cacheMatchJsonMock,
  cachePutJsonMock,
  capturePosthogExceptionMock,
  cloudlogErrMock,
  cloudlogMock,
  getClaimsFromJwtMock,
  sendDiscordAlert500Mock,
  waitAuthPgRetryJitterMock,
  withRlsContextMock,
} = vi.hoisted(() => ({
  backgroundTaskMock: vi.fn(),
  cacheMatchJsonMock: vi.fn(),
  cachePutJsonMock: vi.fn(),
  capturePosthogExceptionMock: vi.fn(),
  cloudlogErrMock: vi.fn(),
  cloudlogMock: vi.fn(),
  getClaimsFromJwtMock: vi.fn(),
  sendDiscordAlert500Mock: vi.fn(),
  waitAuthPgRetryJitterMock: vi.fn(),
  withRlsContextMock: vi.fn(),
}))

vi.mock('../backend/functions/_backend/utils/cache.ts', () => ({
  CacheHelper: class {
    buildRequest(path: string, params: Record<string, string>) {
      return new Request(`https://cache.capgo.test${path}?${new URLSearchParams(params).toString()}`)
    }

    matchJson = cacheMatchJsonMock
    putJson = cachePutJsonMock
  },
}))

vi.mock('../backend/functions/_backend/utils/discord.ts', () => ({
  sendDiscordAlert500: sendDiscordAlert500Mock,
}))

vi.mock('../backend/functions/_backend/utils/posthog.ts', () => ({
  capturePosthogException: capturePosthogExceptionMock,
}))

vi.mock('../backend/functions/_backend/utils/logging.ts', () => ({
  accessLog: vi.fn(),
  cloudlog: cloudlogMock,
  cloudlogErr: cloudlogErrMock,
  serializeError: (error: unknown) => ({
    cause: error instanceof Error ? error.cause : undefined,
    message: error instanceof Error ? error.message : String(error),
    name: error instanceof Error ? error.name : 'Error',
    stack: error instanceof Error ? error.stack ?? 'N/A' : 'N/A',
  }),
}))

vi.mock('../backend/functions/_backend/utils/hono_jwt.ts', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../backend/functions/_backend/utils/hono_jwt.ts')>()
  return {
    ...actual,
    getClaimsFromJWT: getClaimsFromJwtMock,
    middlewareAuth: async (c: any, next: () => Promise<void>) => {
      const authorization = c.req.header('authorization')
      c.set('authorization', authorization)
      const claims = await getClaimsFromJwtMock(c, authorization)
      c.set('auth', {
        userId: claims.sub,
        authType: 'jwt',
        apikey: null,
        jwt: authorization,
        claims,
      })
      await next()
    },
  }
})

vi.mock('../backend/functions/_backend/utils/pg_auth_retry.ts', () => ({
  waitAuthPgRetryJitter: waitAuthPgRetryJitterMock,
}))

vi.mock('../backend/functions/_backend/utils/pg_rls.ts', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../backend/functions/_backend/utils/pg_rls.ts')>()
  return {
    ...actual,
    withRlsContext: withRlsContextMock,
  }
})

vi.mock('../backend/functions/_backend/utils/utils.ts', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../backend/functions/_backend/utils/utils.ts')>()
  return {
    ...actual,
    backgroundTask: backgroundTaskMock,
  }
})

import { app as checkDomainApp } from '../backend/functions/_backend/private/sso/check-domain.ts'
import { app as checkEnforcementApp } from '../backend/functions/_backend/private/sso/check-enforcement.ts'
import { onError } from '../backend/functions/_backend/utils/on_error.ts'

checkEnforcementApp.onError(onError('api'))
checkDomainApp.onError(onError('api'))

function mockQueryRows(rows: Record<string, unknown>[]) {
  return async (_c: unknown, _principal: unknown, run: (client: unknown) => unknown) => run(
    mockPgClient(vi.fn(async () => ({ rows }))),
  )
}

function postCheckEnforcement() {
  return checkEnforcementApp.request('https://api.capgo.app/', {
    method: 'POST',
    headers: {
      'authorization': 'Bearer test-jwt',
      'content-type': 'application/json',
    },
    body: JSON.stringify({ email: 'user@example.com', auth_type: 'password' }),
  })
}

function postCheckDomain() {
  return checkDomainApp.request('https://api.capgo.app/', {
    method: 'POST',
    headers: {
      'cf-connecting-ip': '203.0.113.10',
      'content-type': 'application/json',
    },
    body: JSON.stringify({ email: 'user@example.com' }),
  })
}

describe('SSO check endpoints error handling and transient pg retries', () => {
  beforeEach(() => {
    vi.resetAllMocks()
    backgroundTaskMock.mockImplementation((_c: unknown, promise: Promise<unknown>) => promise)
    cacheMatchJsonMock.mockResolvedValue(null)
    cachePutJsonMock.mockResolvedValue(undefined)
    capturePosthogExceptionMock.mockResolvedValue(true)
    sendDiscordAlert500Mock.mockResolvedValue(true)
    waitAuthPgRetryJitterMock.mockResolvedValue(undefined)
    getClaimsFromJwtMock.mockResolvedValue({
      sub: '00000000-0000-4000-8000-000000000001',
      email: 'user@example.com',
      app_metadata: { provider: 'email', providers: ['email'] },
    })
  })

  it('retries once on a transient/dead pg client and returns 200 for /private/sso/check-enforcement', async () => {
    const deadClientError = new Error('Client has encountered a connection error and is not queryable')
    withRlsContextMock
      .mockRejectedValueOnce(deadClientError)
      .mockImplementationOnce(mockQueryRows([]))

    const response = await postCheckEnforcement()

    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ allowed: true })
    expect(waitAuthPgRetryJitterMock).toHaveBeenCalledOnce()
    expect(withRlsContextMock).toHaveBeenCalledTimes(2)
    expect(sendDiscordAlert500Mock).not.toHaveBeenCalled()
  })

  it('maps exhausted transient DB errors on provider lookup in /private/sso/check-enforcement to 503 without 500 alerts', async () => {
    const transientError = Object.assign(new Error('Connection terminated unexpectedly'), { code: '57P01' })
    withRlsContextMock
      .mockRejectedValueOnce(transientError)
      .mockRejectedValueOnce(transientError)

    const response = await postCheckEnforcement()

    expect(response.status).toBe(503)
    expect(await response.json()).toEqual({
      error: 'upstream_unavailable',
      message: 'Database temporarily unavailable',
      moreInfo: {},
    })
    expect(waitAuthPgRetryJitterMock).toHaveBeenCalledOnce()
    expect(sendDiscordAlert500Mock).not.toHaveBeenCalled()
    expect(capturePosthogExceptionMock).not.toHaveBeenCalled()
  })

  it('maps exhausted transient DB errors on role lookup in /private/sso/check-enforcement to 503 without swallowing into internal_error', async () => {
    const transientError = Object.assign(new Error('canceling statement due to statement timeout'), { code: '57014' })
    withRlsContextMock
      .mockImplementationOnce(mockQueryRows([{ has_sso: true, provider_id: 'sso-1', org_id: '00000000-0000-4000-8000-000000000002' }]))
      .mockImplementationOnce(mockQueryRows([{ org_id: '00000000-0000-4000-8000-000000000002', enforce_sso: true }]))
      .mockRejectedValueOnce(transientError)
      .mockRejectedValueOnce(transientError)

    const response = await postCheckEnforcement()

    expect(response.status).toBe(503)
    expect(await response.json()).toMatchObject({ error: 'upstream_unavailable' })
    expect(waitAuthPgRetryJitterMock).toHaveBeenCalledOnce()
    expect(sendDiscordAlert500Mock).not.toHaveBeenCalled()
  })

  it('preserves 500 query_error and alerts on non-transient DB failures in /private/sso/check-enforcement instead of replacing with internal_error', async () => {
    const sqlError = Object.assign(new Error('permission denied for function check_domain_sso'), { code: '42501' })
    withRlsContextMock.mockRejectedValueOnce(sqlError)

    const response = await postCheckEnforcement()

    expect(response.status).toBe(500)
    expect(await response.json()).toEqual({
      error: 'query_error',
      message: 'Failed to check SSO enforcement',
      moreInfo: {},
    })
    expect(waitAuthPgRetryJitterMock).not.toHaveBeenCalled()
    expect(sendDiscordAlert500Mock).toHaveBeenCalledOnce()
    expect(capturePosthogExceptionMock).toHaveBeenCalledOnce()
  })

  it('retries transient errors once and maps exhausted transient DB errors in /private/sso/check-domain to 503', async () => {
    const transientError = Object.assign(new Error('Connection terminated unexpectedly'), { code: '57P01' })
    withRlsContextMock
      .mockRejectedValueOnce(transientError)
      .mockImplementationOnce(mockQueryRows([]))
      .mockImplementationOnce(mockQueryRows([]))

    const okResponse = await postCheckDomain()
    expect(okResponse.status).toBe(200)
    expect(await okResponse.json()).toEqual({ has_sso: false })
    expect(waitAuthPgRetryJitterMock).toHaveBeenCalledOnce()

    vi.resetAllMocks()
    backgroundTaskMock.mockImplementation((_c: unknown, promise: Promise<unknown>) => promise)
    cacheMatchJsonMock.mockResolvedValue(null)
    cachePutJsonMock.mockResolvedValue(undefined)
    capturePosthogExceptionMock.mockResolvedValue(true)
    sendDiscordAlert500Mock.mockResolvedValue(true)
    waitAuthPgRetryJitterMock.mockResolvedValue(undefined)

    withRlsContextMock.mockRejectedValue(transientError)

    const unavailableResponse = await postCheckDomain()
    expect(unavailableResponse.status).toBe(503)
    expect(await unavailableResponse.json()).toMatchObject({ error: 'upstream_unavailable' })
    expect(sendDiscordAlert500Mock).not.toHaveBeenCalled()
  })

  it('does not mask a non-transient error behind a concurrent transient error in /private/sso/check-domain', async () => {
    const transientError = Object.assign(new Error('Connection terminated unexpectedly'), { code: '57P01' })
    const nonTransientError = Object.assign(new Error('permission denied for function check_domain_sso'), { code: '42501' })

    withRlsContextMock.mockImplementation(async (_c: unknown, _principal: unknown, run: (client: unknown) => unknown) => {
      return run(mockPgClient(vi.fn(async (sqlText: string) => {
        if (sqlText.includes('check_domain_sso'))
          throw nonTransientError
        throw transientError
      })))
    })

    const response = await postCheckDomain()

    expect(response.status).toBe(500)
    expect(await response.json()).toEqual({
      error: 'query_error',
      message: 'Failed to check domain',
      moreInfo: {},
    })
    expect(sendDiscordAlert500Mock).toHaveBeenCalledOnce()
  })

  it('enforces a 60/min fixed window in /private/sso/check-domain without rewriting cache once limited', async () => {
    const now = Date.now()
    cacheMatchJsonMock.mockResolvedValue({ count: 60, resetAt: now + 30_000 })

    const response = await postCheckDomain()

    expect(response.status).toBe(429)
    expect(await response.json()).toMatchObject({ error: 'rate_limited' })
    expect(cachePutJsonMock).not.toHaveBeenCalled()
  })
})
