/** Permission reads must remain eligible for Hyperdrive's bounded query cache. */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { mockPgExecutor } from './support/reylo-mock-client.ts'

const { executeMock } = vi.hoisted(() => ({ executeMock: vi.fn() }))

vi.mock('../backend/functions/_backend/utils/logging.ts', () => ({
  cloudlog: vi.fn(),
  cloudlogErr: vi.fn(),
}))

vi.mock('../backend/functions/_backend/utils/pg.ts', () => ({
  closeClient: vi.fn(async () => undefined),
  getPgExecutor: vi.fn(() => mockPgExecutor(executeMock)),
  getPgClient: vi.fn(async () => ({})),
}))

const { callerHoldsAllRolePermissions, callerHoldsAllRolePermissionsBatch, checkPermission, checkPermissionPg, checkPermissionInMemberOrgs, getDeniedChannelIdsForPermission } = await import('../backend/functions/_backend/utils/rbac.ts')

const USER_ID = '00000000-0000-0000-0000-000000000001'
const ROLE_ID = '00000000-0000-4000-8000-000000000002'
const apikeyAuth = { authType: 'apikey', userId: USER_ID, apikey: { key: 'capgo-key', rbac_id: 'rbac-1' } }
const jwtAuth = { authType: 'jwt', userId: USER_ID }

function context(auth: unknown) {
  return { get: (key: string) => (key === 'auth' ? auth : undefined) } as any
}

function executedSql(): string {
  return executeMock.mock.calls[0][0] as string
}

describe('permission checks preserve Hyperdrive query caching', () => {
  beforeEach(() => {
    executeMock.mockReset()
    executeMock.mockResolvedValue({ rows: [{ allowed: true, idx: 0, missing_permission: false }] })
  })

  it.each([
    ['checkPermission with an RBAC API key', () => checkPermission(context(apikeyAuth), 'app.read', { appId: 'com.example.app' })],
    ['checkPermission with a JWT', () => checkPermission(context(jwtAuth), 'app.read', { appId: 'com.example.app' })],
    ['checkPermissionPg with an RBAC API key', () => checkPermissionPg(context(apikeyAuth), 'app.read', { appId: 'com.example.app' }, mockPgExecutor(executeMock) as any, USER_ID, 'capgo-key')],
    ['checkPermissionPg with a JWT', () => checkPermissionPg(context(jwtAuth), 'app.read', { appId: 'com.example.app' }, mockPgExecutor(executeMock) as any, USER_ID)],
    ['checkPermissionInMemberOrgs', () => checkPermissionInMemberOrgs(context(jwtAuth), 'org.read_members', USER_ID)],
    ['getDeniedChannelIdsForPermission', () => getDeniedChannelIdsForPermission(context(apikeyAuth), 'channel.read_history', 'com.example.app')],
    ['callerHoldsAllRolePermissions', () => callerHoldsAllRolePermissions(mockPgExecutor(executeMock) as any, USER_ID, ROLE_ID, { orgId: USER_ID })],
    ['callerHoldsAllRolePermissionsBatch', () => callerHoldsAllRolePermissionsBatch(mockPgExecutor(executeMock) as any, USER_ID, [{ roleId: ROLE_ID, scope: { orgId: USER_ID } }])],
  ])('%s', async (_label, run) => {
    await run()
    const query = executedSql()
    expect(query).toMatch(/^\s*(?:SELECT|WITH)\b/)
    expect(query).not.toMatch(/capgo_fresh_read|now\(|clock_timestamp\(/)
    expect(query).toContain('public.rbac_check_permission_direct(')
  })
})
