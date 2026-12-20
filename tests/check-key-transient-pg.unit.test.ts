import { HTTPException } from 'hono/http-exception'
import { Hono } from 'hono/tiny'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { mockPgClient } from './support/reylo-mock-client.ts'

const {
  capturePosthogExceptionMock,
  closeClientMock,
  cloudlogErrMock,
  cloudlogMock,
  getPgClientMock,
  recordFailedAuthMock,
  releasePgClientMock,
  sendDiscordAlert500Mock,
  waitAuthPgRetryJitterMock,
} = vi.hoisted(() => ({
  capturePosthogExceptionMock: vi.fn(async () => undefined),
  closeClientMock: vi.fn(),
  cloudlogErrMock: vi.fn(),
  cloudlogMock: vi.fn(),
  getPgClientMock: vi.fn(),
  recordFailedAuthMock: vi.fn(async () => undefined),
  releasePgClientMock: vi.fn(),
  sendDiscordAlert500Mock: vi.fn(async () => undefined),
  waitAuthPgRetryJitterMock: vi.fn(async () => undefined),
}))

vi.mock('../supabase/functions/_backend/utils/discord.ts', () => ({
  sendDiscordAlert500: sendDiscordAlert500Mock,
}))

vi.mock('../supabase/functions/_backend/utils/posthog.ts', () => ({
  capturePosthogException: capturePosthogExceptionMock,
  trackPosthogEvent: vi.fn(async () => undefined),
  trackPosthogEventBatch: vi.fn(async () => undefined),
}))

vi.mock('../supabase/functions/_backend/utils/logging.ts', async importOriginal => ({
  ...await importOriginal<typeof import('../supabase/functions/_backend/utils/logging.ts')>(),
  cloudlog: cloudlogMock,
  cloudlogErr: cloudlogErrMock,
}))

vi.mock('../supabase/functions/_backend/utils/pg.ts', () => ({
  beginWriteTransaction: vi.fn(),
  checkoutPgClient: vi.fn(),
  closeClient: closeClientMock,
  getPgClient: getPgClientMock,
  releasePgClient: releasePgClientMock,
  withPgTransaction: vi.fn(),
}))

vi.mock('../supabase/functions/_backend/utils/pg_auth_retry.ts', () => ({
  waitAuthPgRetryJitter: waitAuthPgRetryJitterMock,
}))

vi.mock('../supabase/functions/_backend/utils/rate_limit.ts', () => ({
  isIPRateLimited: vi.fn(async () => ({ limited: false })),
  recordFailedAuth: recordFailedAuthMock,
}))

const { checkKey, checkKeyById } = await import('../supabase/functions/_backend/utils/supabase.ts')
const { onError } = await import('../supabase/functions/_backend/utils/on_error.ts')
const { createMcpApp } = await import('../supabase/functions/_backend/mcp/index.ts')

const sampleApiKeyRow = {
  id: 42,
  created_at: '2026-01-01T00:00:00.000Z',
  user_id: '00000000-0000-0000-0000-000000000001',
  key: null,
  updated_at: '2026-01-01T00:00:00.000Z',
  name: 'test-key',
  key_hash: 'hashed-value',
  expires_at: null,
  rbac_id: '00000000-0000-0000-0000-000000000002',
}

function createContext() {
  return {
    get: (key: string) => key === 'requestId' ? 'req-check-key-test' : undefined,
  } as any
}

function createMcpTestApp() {
  const app = new Hono()
  app.onError(onError('api'))
  app.route('/', createMcpApp(() => new Response('{}', { status: 200 })))
  return app
}

describe('checkKey and checkKeyById transient Postgres resilience', () => {
  beforeEach(() => {
    vi.clearAllMocks()
  })

  it('retries checkKey once on a fresh pg client after a dead Hyperdrive connection', async () => {
    const deadConnectionError = new Error('Client has encountered a connection error and is not queryable')
    const deadClient = mockPgClient(vi.fn(async () => {
      throw deadConnectionError
    }))
    const freshClient = mockPgClient(vi.fn(async () => ({ rows: [{ ...sampleApiKeyRow, id: BigInt(sampleApiKeyRow.id) }] })))
    getPgClientMock
      .mockResolvedValueOnce(deadClient)
      .mockResolvedValueOnce(freshClient)

    const result = await checkKey(createContext(), 'capgo_test_key_value')

    expect(result).toEqual(sampleApiKeyRow)
    expect(getPgClientMock).toHaveBeenCalledTimes(2)
    expect(waitAuthPgRetryJitterMock).toHaveBeenCalledTimes(1)
    expect(releasePgClientMock).toHaveBeenCalledWith(deadClient, deadClient, deadConnectionError)
    expect(closeClientMock).toHaveBeenCalledTimes(2)
    expect(closeClientMock).toHaveBeenNthCalledWith(1, expect.anything(), deadClient)
    expect(closeClientMock).toHaveBeenNthCalledWith(2, expect.anything(), freshClient)
  })

  it('retries checkKey when getPgClient throws a transient connect timeout', async () => {
    const freshClient = mockPgClient(vi.fn(async () => ({ rows: [{ ...sampleApiKeyRow, id: BigInt(sampleApiKeyRow.id) }] })))
    getPgClientMock
      .mockRejectedValueOnce(new Error('timeout exceeded when trying to connect'))
      .mockResolvedValueOnce(freshClient)

    const result = await checkKey(createContext(), 'capgo_test_key_value')

    expect(result).toEqual(sampleApiKeyRow)
    expect(getPgClientMock).toHaveBeenCalledTimes(2)
    expect(waitAuthPgRetryJitterMock).toHaveBeenCalledTimes(1)
  })

  it('returns quiet retryable 503 on POST /mcp without firing 5xx alerts or recording failed auth', async () => {
    const transientError = new Error('Timed out while waiting for an open slot in the pool.')
    const failingClient = mockPgClient(vi.fn(async () => {
      throw transientError
    }))
    getPgClientMock.mockResolvedValue(failingClient)

    const response = await createMcpTestApp().fetch(new Request('https://api.capgo.app/mcp', {
      method: 'POST',
      headers: {
        'Authorization': 'Bearer capgo_test_key_value',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping' }),
    }))

    expect(response.status).toBe(503)
    expect(response.headers.get('Retry-After')).toBe('2')
    const body = await response.json() as { error: string, message: string, moreInfo: Record<string, unknown> }
    expect(body).toEqual({
      error: 'database_unavailable',
      message: 'Database temporarily unavailable',
      moreInfo: { retryAfterSeconds: 2 },
    })
    expect(JSON.stringify(body)).not.toContain('open slot')
    expect(getPgClientMock).toHaveBeenCalledTimes(2)
    expect(waitAuthPgRetryJitterMock).toHaveBeenCalledTimes(1)
    expect(recordFailedAuthMock).not.toHaveBeenCalled()
    expect(sendDiscordAlert500Mock).not.toHaveBeenCalled()
    expect(capturePosthogExceptionMock).not.toHaveBeenCalled()
  })

  it('returns 401 and records failed auth on POST /mcp for non-transient SQL errors', async () => {
    const badInputError = Object.assign(new Error('invalid byte sequence for encoding "UTF8": 0x00'), { code: '22021' })
    const client = mockPgClient(vi.fn(async () => {
      throw badInputError
    }))
    getPgClientMock.mockResolvedValue(client)

    const response = await createMcpTestApp().fetch(new Request('https://api.capgo.app/mcp', {
      method: 'POST',
      headers: {
        'Authorization': 'Bearer bad_key',
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping' }),
    }))

    expect(response.status).toBe(401)
    expect(getPgClientMock).toHaveBeenCalledTimes(1)
    expect(waitAuthPgRetryJitterMock).not.toHaveBeenCalled()
    expect(recordFailedAuthMock).toHaveBeenCalledTimes(1)
  })

  it('retries checkKeyById once on transient PG errors and throws quiet 503 if retries are exhausted', async () => {
    const transientError = new Error('Connection terminated unexpectedly')
    const firstClient = mockPgClient(vi.fn(async () => {
      throw transientError
    }))
    const freshClient = mockPgClient(vi.fn(async () => ({ rows: [{ ...sampleApiKeyRow, id: BigInt(sampleApiKeyRow.id) }] })))
    getPgClientMock
      .mockResolvedValueOnce(firstClient)
      .mockResolvedValueOnce(freshClient)

    const recovered = await checkKeyById(createContext(), 42, sampleApiKeyRow.user_id)
    expect(recovered).toEqual(sampleApiKeyRow)
    expect(waitAuthPgRetryJitterMock).toHaveBeenCalledTimes(1)

    vi.clearAllMocks()
    getPgClientMock.mockResolvedValue(firstClient)

    try {
      await checkKeyById(createContext(), 42, sampleApiKeyRow.user_id)
      expect.unreachable('expected checkKeyById to throw HTTPException(503)')
    }
    catch (error) {
      expect(error).toBeInstanceOf(HTTPException)
      const httpError = error as HTTPException
      expect(httpError.status).toBe(503)
      expect(httpError.cause).toMatchObject({
        error: 'database_unavailable',
        suppressDiscordAlert: true,
        moreInfo: { retryAfterSeconds: 2 },
      })
    }
    expect(getPgClientMock).toHaveBeenCalledTimes(2)
    expect(waitAuthPgRetryJitterMock).toHaveBeenCalledTimes(1)
  })
})
