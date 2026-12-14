import { Hono } from 'hono'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { mockPgExecutor } from './support/reylo-mock-client.ts'

const {
  backgroundTaskMock,
  capturePosthogExceptionMock,
  checkPermissionMock,
  checkPermissionsBatchMock,
  closeClientMock,
  cloudlogErrMock,
  cloudlogMock,
  getPgExecutorMock,
  getPgClientMock,
  releasePgClientMock,
  sendDiscordAlert500Mock,
  waitAuthPgRetryJitterMock,
} = vi.hoisted(() => ({
  backgroundTaskMock: vi.fn(),
  capturePosthogExceptionMock: vi.fn(),
  checkPermissionMock: vi.fn(),
  checkPermissionsBatchMock: vi.fn(),
  closeClientMock: vi.fn(),
  cloudlogErrMock: vi.fn(),
  cloudlogMock: vi.fn(),
  getPgExecutorMock: vi.fn(),
  getPgClientMock: vi.fn(),
  releasePgClientMock: vi.fn(),
  sendDiscordAlert500Mock: vi.fn(),
  waitAuthPgRetryJitterMock: vi.fn(),
}))

vi.mock('../supabase/functions/_backend/utils/discord.ts', () => ({
  sendDiscordAlert500: sendDiscordAlert500Mock,
}))

vi.mock('../supabase/functions/_backend/utils/posthog.ts', () => ({
  capturePosthogException: capturePosthogExceptionMock,
}))

vi.mock('../supabase/functions/_backend/utils/logging.ts', () => ({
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

vi.mock('../supabase/functions/_backend/utils/hono_jwt.ts', () => ({
  middlewareAuth: async (c: { set: (key: string, value: unknown) => void }, next: () => Promise<void>) => {
    c.set('auth', {
      apikey: null,
      authType: 'jwt',
      jwt: 'Bearer jwt-test',
      userId: 'user-test',
    })
    await next()
  },
}))

vi.mock('../supabase/functions/_backend/utils/rbac.ts', () => ({
  checkPermission: checkPermissionMock,
  checkPermissionsBatch: checkPermissionsBatchMock,
}))

vi.mock('../supabase/functions/_backend/utils/pg.ts', () => ({
  closeClient: closeClientMock,
  getPgExecutor: getPgExecutorMock,
  getPgClient: getPgClientMock,
  releasePgClient: releasePgClientMock,
}))

vi.mock('../supabase/functions/_backend/utils/pg_auth_retry.ts', () => ({
  waitAuthPgRetryJitter: waitAuthPgRetryJitterMock,
}))

vi.mock('../supabase/functions/_backend/utils/utils.ts', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../supabase/functions/_backend/utils/utils.ts')>()
  return {
    ...actual,
    backgroundTask: backgroundTaskMock,
  }
})

const ORG_ID = '00000000-0000-4000-8000-000000000001'

async function postLegacyChannelSelf() {
  const { app: legacyChannelSelfApp } = await import('../supabase/functions/_backend/private/legacy_channel_self.ts')
  const { onError } = await import('../supabase/functions/_backend/utils/on_error.ts')
  const root = new Hono()
  root.route('/private/legacy_channel_self', legacyChannelSelfApp)
  root.onError(onError('api'))

  return root.fetch(new Request('https://api.capgo.app/private/legacy_channel_self', {
    body: JSON.stringify({ org_id: ORG_ID }),
    headers: { 'Content-Type': 'application/json' },
    method: 'POST',
  }))
}

describe('POST /private/legacy_channel_self error handling and retries', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    backgroundTaskMock.mockImplementation((_c: unknown, promise: Promise<unknown>) => promise)
    capturePosthogExceptionMock.mockResolvedValue(true)
    sendDiscordAlert500Mock.mockResolvedValue(true)
    waitAuthPgRetryJitterMock.mockResolvedValue(undefined)
    checkPermissionMock.mockResolvedValue(true)
    checkPermissionsBatchMock.mockResolvedValue([true, true])
  })

  it('evicts dead pg client and retries once on transient channel lookup failure', async () => {
    const deadClientError = new Error('Client has encountered a connection error and is not queryable')
    const pg1 = { id: 'pg-1' }
    const pg2 = { id: 'pg-2' }
    const pg3 = { id: 'pg-3' }
    getPgClientMock
      .mockResolvedValueOnce(pg1)
      .mockResolvedValueOnce(pg2)
      .mockResolvedValueOnce(pg3)

    const execute1 = vi.fn().mockRejectedValueOnce(deadClientError)
    const execute2 = vi.fn().mockResolvedValueOnce({
      rows: [{ app_id: 'com.example.legacy', name: 'Legacy App', channel_id: 1, channel_name: 'production' }],
    })
    const execute3 = vi.fn().mockResolvedValueOnce({
      rows: [{ app_id: 'com.example.legacy', plugin_version: '5.9.5' }],
    })
    getPgExecutorMock
      .mockReturnValueOnce(mockPgExecutor(execute1))
      .mockReturnValueOnce(mockPgExecutor(execute2))
      .mockReturnValueOnce(mockPgExecutor(execute3))

    const response = await postLegacyChannelSelf()

    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({
      apps: [{
        app_id: 'com.example.legacy',
        name: 'Legacy App',
        channels: ['production'],
        plugin_versions: ['5.9.5'],
      }],
    })
    expect(releasePgClientMock).toHaveBeenCalledOnce()
    expect(releasePgClientMock).toHaveBeenCalledWith(pg1, pg1, deadClientError)
    expect(closeClientMock).toHaveBeenCalledTimes(3)
    expect(waitAuthPgRetryJitterMock).toHaveBeenCalledOnce()
    expect(sendDiscordAlert500Mock).not.toHaveBeenCalled()
    expect(capturePosthogExceptionMock).not.toHaveBeenCalled()
  })

  it('evicts broken pg client and retries once on transient device version lookup failure', async () => {
    const transientError = Object.assign(new Error('Connection terminated unexpectedly'), { code: '57P01' })
    const pg1 = { id: 'pg-1' }
    const pg2 = { id: 'pg-2' }
    const pg3 = { id: 'pg-3' }
    getPgClientMock
      .mockResolvedValueOnce(pg1)
      .mockResolvedValueOnce(pg2)
      .mockResolvedValueOnce(pg3)

    const execute1 = vi.fn().mockResolvedValueOnce({
      rows: [{ app_id: 'com.example.legacy', name: 'Legacy App', channel_id: 1, channel_name: 'production' }],
    })
    const execute2 = vi.fn().mockRejectedValueOnce(transientError)
    const execute3 = vi.fn().mockResolvedValueOnce({
      rows: [{ app_id: 'com.example.legacy', plugin_version: '6.10.0' }],
    })
    getPgExecutorMock
      .mockReturnValueOnce(mockPgExecutor(execute1))
      .mockReturnValueOnce(mockPgExecutor(execute2))
      .mockReturnValueOnce(mockPgExecutor(execute3))

    const response = await postLegacyChannelSelf()

    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({
      apps: [{
        app_id: 'com.example.legacy',
        name: 'Legacy App',
        channels: ['production'],
        plugin_versions: ['6.10.0'],
      }],
    })
    expect(releasePgClientMock).toHaveBeenCalledOnce()
    expect(releasePgClientMock).toHaveBeenCalledWith(pg2, pg2, transientError)
    expect(waitAuthPgRetryJitterMock).toHaveBeenCalledOnce()
    expect(sendDiscordAlert500Mock).not.toHaveBeenCalled()
    expect(capturePosthogExceptionMock).not.toHaveBeenCalled()
  })

  it('maps exhausted transient database errors to 503 upstream_unavailable without firing alerts', async () => {
    const transientError = Object.assign(new Error('Connection terminated unexpectedly'), { code: '57P01' })
    const pg1 = { id: 'pg-1' }
    const pg2 = { id: 'pg-2' }
    getPgClientMock
      .mockResolvedValueOnce(pg1)
      .mockResolvedValueOnce(pg2)

    getPgExecutorMock
      .mockReturnValueOnce(mockPgExecutor(vi.fn().mockRejectedValueOnce(transientError)))
      .mockReturnValueOnce(mockPgExecutor(vi.fn().mockRejectedValueOnce(transientError)))

    const response = await postLegacyChannelSelf()

    expect(response.status).toBe(503)
    expect(await response.json()).toEqual({
      error: 'upstream_unavailable',
      message: 'Database temporarily unavailable',
      moreInfo: {},
    })
    expect(releasePgClientMock).toHaveBeenCalledTimes(2)
    expect(waitAuthPgRetryJitterMock).toHaveBeenCalledOnce()
    expect(sendDiscordAlert500Mock).not.toHaveBeenCalled()
    expect(capturePosthogExceptionMock).not.toHaveBeenCalled()
  })

  it('preserves quiet 503 HTTPException from checkPermissionsBatch without converting it into an alert', async () => {
    const { quickError } = await import('../supabase/functions/_backend/utils/hono.ts')
    getPgClientMock.mockResolvedValueOnce({ id: 'pg-1' })
    getPgExecutorMock.mockReturnValueOnce(mockPgExecutor(
      vi.fn().mockResolvedValueOnce({
        rows: [{ app_id: 'com.example.legacy', name: 'Legacy App', channel_id: 1, channel_name: 'production' }],
      }),
    ))
    checkPermissionsBatchMock.mockImplementationOnce(() => {
      quickError(
        503,
        'database_unavailable',
        'Database temporarily unavailable',
        { retryAfterSeconds: 2 },
        undefined,
        { alert: false },
      )
    })

    const response = await postLegacyChannelSelf()

    expect(response.status).toBe(503)
    expect(response.headers.get('Retry-After')).toBe('2')
    expect(await response.json()).toEqual({
      error: 'database_unavailable',
      message: 'Database temporarily unavailable',
      moreInfo: { retryAfterSeconds: 2 },
    })
    expect(waitAuthPgRetryJitterMock).not.toHaveBeenCalled()
    expect(sendDiscordAlert500Mock).not.toHaveBeenCalled()
    expect(capturePosthogExceptionMock).not.toHaveBeenCalled()
  })

  it('alerts with preserved cause on non-transient database errors without retrying', async () => {
    const sqlError = Object.assign(new Error('permission denied for table devices'), { code: '42501' })
    getPgClientMock.mockResolvedValueOnce({ id: 'pg-1' })
    getPgExecutorMock.mockReturnValueOnce(mockPgExecutor(
      vi.fn().mockRejectedValueOnce(sqlError),
    ))

    const response = await postLegacyChannelSelf()

    expect(response.status).toBe(503)
    expect(await response.json()).toEqual({
      error: 'legacy_channel_self_unavailable',
      message: 'Failed to check channel override versions',
      moreInfo: {},
    })
    expect(releasePgClientMock).not.toHaveBeenCalled()
    expect(waitAuthPgRetryJitterMock).not.toHaveBeenCalled()
    expect(sendDiscordAlert500Mock).toHaveBeenCalledOnce()
    expect(capturePosthogExceptionMock).toHaveBeenCalledOnce()

    const alertedError = sendDiscordAlert500Mock.mock.calls[0]?.[3] as { cause?: { originalCause?: unknown } }
    expect(alertedError?.cause?.originalCause).toBe(sqlError)
  })

  it('retries once when getPgClient fails with a transient connect error', async () => {
    const connectError = Object.assign(new Error('timeout exceeded when trying to connect'), { code: '08006' })
    const pg1 = { id: 'pg-1' }
    const pg2 = { id: 'pg-2' }
    getPgClientMock
      .mockRejectedValueOnce(connectError)
      .mockResolvedValueOnce(pg1)
      .mockResolvedValueOnce(pg2)

    getPgExecutorMock
      .mockReturnValueOnce(mockPgExecutor(
        vi.fn().mockResolvedValueOnce({
          rows: [{ app_id: 'com.example.legacy', name: 'Legacy App', channel_id: 1, channel_name: 'production' }],
        }),
      ))
      .mockReturnValueOnce(mockPgExecutor(
        vi.fn().mockResolvedValueOnce({
          rows: [{ app_id: 'com.example.legacy', plugin_version: '5.9.5' }],
        }),
      ))

    const response = await postLegacyChannelSelf()

    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({
      apps: [{
        app_id: 'com.example.legacy',
        name: 'Legacy App',
        channels: ['production'],
        plugin_versions: ['5.9.5'],
      }],
    })
    expect(releasePgClientMock).not.toHaveBeenCalled()
    expect(closeClientMock).toHaveBeenCalledTimes(2)
    expect(waitAuthPgRetryJitterMock).toHaveBeenCalledOnce()
    expect(sendDiscordAlert500Mock).not.toHaveBeenCalled()
  })

  it('short-circuits when an org has no self-set channels', async () => {
    getPgClientMock.mockResolvedValueOnce({ id: 'pg-1' })
    getPgExecutorMock.mockReturnValueOnce(mockPgExecutor(
      vi.fn().mockResolvedValueOnce({ rows: [] }),
    ))

    const response = await postLegacyChannelSelf()

    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ apps: [] })
    expect(checkPermissionsBatchMock).not.toHaveBeenCalled()
    expect(getPgClientMock).toHaveBeenCalledOnce()
  })
})
