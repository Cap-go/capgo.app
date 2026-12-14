import { HTTPException } from 'hono/http-exception'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { mockPgExecutor } from './support/reylo-mock-client.ts'

const executeMock = vi.fn()
let pgClientSerial = 0
const getPgClientMock = vi.fn(() => ({ clientId: ++pgClientSerial }))
const pgPgClientsSeen: { clientId: number }[] = []
const getPgExecutorMock = vi.fn((pgClient?: { clientId: number }) => {
  if (pgClient)
    pgPgClientsSeen.push(pgClient)
  return mockPgExecutor(executeMock)
})
const closeClientMock = vi.fn()

vi.mock('../supabase/functions/_backend/utils/logging.ts', () => ({
  cloudlog: vi.fn(),
  cloudlogErr: vi.fn(),
}))

vi.mock('../supabase/functions/_backend/utils/pg.ts', () => ({
  closeClient: closeClientMock,
  getPgExecutor: getPgExecutorMock,
  getPgClient: getPgClientMock,
}))

const waitAuthPgRetryJitterMock = vi.hoisted(() => vi.fn().mockResolvedValue(undefined))

vi.mock('../supabase/functions/_backend/utils/pg_auth_retry.ts', () => ({
  waitAuthPgRetryJitter: waitAuthPgRetryJitterMock,
}))

const { checkPermission, checkPermissionPg, checkPermissionPgFreshRetry } = await import('../supabase/functions/_backend/utils/rbac.ts')

function makeContext(auth: Record<string, unknown> | undefined = {
  userId: '00000000-0000-4000-8000-000000000001',
  authType: 'apikey',
  apikey: {
    key: 'capgo_test_key',
    rbac_id: 42,
  },
}) {
  return {
    get: (key: string) => {
      if (key === 'auth')
        return auth
      if (key === 'requestId')
        return 'req-test'
      if (key === 'capgkey')
        return 'capgo_test_key'
      return undefined
    },
  } as any
}

const USER_ID = '00000000-0000-4000-8000-000000000001'
const JWT_AUTH = { userId: USER_ID, authType: 'jwt', apikey: null }
type Scope = Parameters<typeof checkPermissionPg>[2]

function runPg(permission: Parameters<typeof checkPermissionPg>[1], scope: Scope) {
  return checkPermissionPg(makeContext(), permission, scope, getPgExecutorMock() as any, USER_ID, 'capgo_test_key')
}

function runFreshRetry(permission: Parameters<typeof checkPermissionPg>[1], scope: Scope) {
  return checkPermissionPgFreshRetry(makeContext(), permission, scope, USER_ID, 'capgo_test_key', false)
}

describe('rbac permission infra errors', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    executeMock.mockReset()
    pgClientSerial = 0
    pgPgClientsSeen.length = 0
    getPgClientMock.mockImplementation(() => ({ clientId: ++pgClientSerial }))
  })

  it('checkPermission returns false for real ACL denials', async () => {
    executeMock.mockResolvedValueOnce({ rows: [{ allowed: false }] })

    await expect(checkPermission(makeContext(), 'app.upload_bundle', { appId: 'ai.offthetools.app' }))
      .resolves
      .toBe(false)
  })

  it('checkPermission surfaces connection failures as 503 database_unavailable', async () => {
    executeMock.mockRejectedValueOnce(Object.assign(new Error('Connection terminated unexpectedly'), {
      code: 'ECONNRESET',
    }))

    await expect(checkPermission(makeContext(), 'app.upload_bundle', { appId: 'ai.offthetools.app' }))
      .rejects
      .toMatchObject({
        status: 503,
        cause: {
          error: 'database_unavailable',
          message: 'Database temporarily unavailable',
        },
      })

    expect(closeClientMock).toHaveBeenCalled()
  })

  it('checkPermissionPg surfaces Hyperdrive connect timeouts as 503', async () => {
    executeMock.mockRejectedValueOnce(new Error('timeout exceeded when trying to connect'))

    await expect(runPg('app.upload_bundle', { appId: 'ai.offthetools.app' })).rejects.toMatchObject({
      status: 503,
      cause: {
        error: 'database_unavailable',
      },
    })
  })

  it('checkPermissionPgFreshRetry retries transient failures on a fresh connection', async () => {
    executeMock
      .mockRejectedValueOnce(new Error('timeout exceeded when trying to connect'))
      .mockResolvedValueOnce({ rows: [{ allowed: true }] })

    await expect(runFreshRetry('app.upload_bundle', { appId: 'ai.offthetools.app' })).resolves.toBe(true)

    expect(getPgClientMock).toHaveBeenCalledTimes(2)
    expect(closeClientMock).toHaveBeenCalledTimes(2)
    expect(waitAuthPgRetryJitterMock).toHaveBeenCalledTimes(1)
    expect(pgPgClientsSeen).toHaveLength(2)
    expect(pgPgClientsSeen[0].clientId).not.toBe(pgPgClientsSeen[1].clientId)
  })

  it('checkPermissionPgFreshRetry retries transient pool acquisition failures', async () => {
    getPgClientMock
      .mockImplementationOnce(() => {
        throw new Error('timeout exceeded when trying to connect')
      })
      .mockImplementationOnce(() => ({ clientId: ++pgClientSerial }))
    executeMock.mockResolvedValueOnce({ rows: [{ allowed: true }] })

    await expect(runFreshRetry('app.upload_bundle', { appId: 'ai.offthetools.app' })).resolves.toBe(true)

    expect(getPgClientMock).toHaveBeenCalledTimes(2)
    expect(waitAuthPgRetryJitterMock).toHaveBeenCalledTimes(1)
    expect(closeClientMock).toHaveBeenCalledTimes(1)
  })

  it('checkPermissionPgFreshRetry rethrows non-transient pool acquisition failures', async () => {
    const configError = new Error('Missing DATABASE_URL environment variable')
    getPgClientMock.mockImplementationOnce(() => {
      throw configError
    })

    await expect(runFreshRetry('app.upload_bundle', { appId: 'ai.offthetools.app' })).rejects.toBe(configError)

    expect(getPgClientMock).toHaveBeenCalledTimes(1)
    expect(waitAuthPgRetryJitterMock).not.toHaveBeenCalled()
  })

  it('checkPermissionPgFreshRetry does not retry non-transient permission failures', async () => {
    const invalidUuidError = Object.assign(new Error('invalid input syntax for type uuid: "bad"'), {
      code: '22P02',
    })
    executeMock.mockRejectedValueOnce(invalidUuidError)

    await expect(runFreshRetry('org.read', { orgId: '00000000-0000-4000-8000-000000000099' })).resolves.toBe(false)

    expect(getPgClientMock).toHaveBeenCalledTimes(1)
    expect(waitAuthPgRetryJitterMock).not.toHaveBeenCalled()
  })

  it('checkPermissionPg treats invalid UUID cast errors as ACL deny, not 503', async () => {
    const invalidUuidError = Object.assign(new Error('invalid input syntax for type uuid: "non-user-org-id"'), {
      code: '22P02',
    })
    executeMock.mockRejectedValueOnce(invalidUuidError)

    await expect(runPg('org.read', { orgId: '00000000-0000-4000-8000-000000000099' })).resolves.toBe(false)
    await expect(runPg('org.read', { orgId: 'non-user-org-id' })).resolves.toBe(false)
  })

  it('checkPermission treats Drizzle-wrapped invalid UUID cast as ACL deny', async () => {
    const drizzleWrapped = Object.assign(new Error('Failed query: SELECT ...'), {
      name: 'DrizzleQueryError',
      cause: Object.assign(new Error('invalid input syntax for type uuid: "046a...-missing"'), {
        code: '22P02',
      }),
    })
    executeMock.mockRejectedValueOnce(drizzleWrapped)

    await expect(checkPermission(makeContext(), 'org.invite_user', { orgId: '046a36ac-e03c-4590-9257-bd6c9dba9ee8' }))
      .resolves
      .toBe(false)
  })

  it('checkPermissionPg unwraps Drizzle cause for transient PG connection codes', async () => {
    const drizzleWrapped = Object.assign(new Error('Failed query: SELECT ...'), {
      name: 'DrizzleQueryError',
      cause: Object.assign(new Error('terminating connection due to administrator command'), {
        code: '57P01',
      }),
    })
    executeMock.mockRejectedValueOnce(drizzleWrapped)

    await expect(runPg('app.upload_bundle', { appId: 'ai.offthetools.app' })).rejects.toMatchObject({
      status: 503,
      cause: { error: 'database_unavailable' },
    })
  })

  it('checkPermissionPg rethrows existing HTTPException without remapping', async () => {
    const httpError = new HTTPException(409, { message: 'conflict' })
    executeMock.mockRejectedValueOnce(httpError)

    await expect(runPg('app.upload_bundle', { appId: 'ai.offthetools.app' })).rejects.toBe(httpError)
  })

  it('checkPermissionPg returns false for real ACL denials', async () => {
    executeMock.mockResolvedValueOnce({ rows: [{ allowed: false }] })

    await expect(runPg('app.upload_bundle', { appId: 'ai.offthetools.app' })).resolves.toBe(false)
  })

  it('checkPermission allows JWT auth through the non-rbac_id query path', async () => {
    executeMock.mockResolvedValueOnce({ rows: [{ allowed: true }] })

    await expect(checkPermission(
      makeContext(JWT_AUTH),
      'app.upload_bundle',
      { appId: 'ai.offthetools.app' },
    )).resolves.toBe(true)
  })

  it('checkPermission surfaces statement timeouts on the JWT path as 503', async () => {
    executeMock.mockRejectedValueOnce(Object.assign(
      new Error('canceling statement due to statement timeout'),
      { code: '57014' },
    ))

    await expect(checkPermission(
      makeContext(JWT_AUTH),
      'org.invite_user',
      { orgId: '00000000-0000-4000-8000-000000000099' },
    )).rejects.toMatchObject({
      status: 503,
      cause: { error: 'database_unavailable' },
    })
  })

  it('checkPermissionPg surfaces statement timeouts as 503 on the non-rbac_id path', async () => {
    executeMock.mockRejectedValueOnce(Object.assign(
      new Error('canceling statement due to statement timeout'),
      { code: '57014' },
    ))

    await expect(checkPermissionPg(
      makeContext(JWT_AUTH),
      'app.upload_bundle',
      { appId: 'ai.offthetools.app' },
      getPgExecutorMock() as any,
      '00000000-0000-4000-8000-000000000001',
      null,
    )).rejects.toMatchObject({
      status: 503,
      cause: { error: 'database_unavailable' },
    })
  })
})
