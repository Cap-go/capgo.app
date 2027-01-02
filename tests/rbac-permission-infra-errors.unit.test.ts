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

vi.mock('../backend/functions/_backend/utils/logging.ts', () => ({
  cloudlog: vi.fn(),
  cloudlogErr: vi.fn(),
}))

vi.mock('../backend/functions/_backend/utils/pg.ts', () => ({
  closeClient: closeClientMock,
  getPgExecutor: getPgExecutorMock,
  getPgClient: getPgClientMock,
}))

const waitAuthPgRetryJitterMock = vi.hoisted(() => vi.fn().mockResolvedValue(undefined))

vi.mock('../backend/functions/_backend/utils/pg_auth_retry.ts', () => ({
  waitAuthPgRetryJitter: waitAuthPgRetryJitterMock,
}))

const { checkPermission, checkPermissionPg } = await import('../backend/functions/_backend/utils/rbac.ts')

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

  it('checkPermissionPg treats invalid UUID cast errors as ACL deny, not 503', async () => {
    const invalidUuidError = Object.assign(new Error('invalid input syntax for type uuid: "non-user-org-id"'), {
      code: '22P02',
    })
    executeMock.mockRejectedValueOnce(invalidUuidError)

    await expect(runPg('org.read', { orgId: '00000000-0000-4000-8000-000000000099' })).resolves.toBe(false)
    await expect(runPg('org.read', { orgId: 'non-user-org-id' })).resolves.toBe(false)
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
})
