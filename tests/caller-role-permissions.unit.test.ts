import { describe, expect, it, vi } from 'vitest'
import { mockPgExecutor } from './support/reylo-mock-client.ts'

const { executeMock } = vi.hoisted(() => ({
  executeMock: vi.fn(),
}))

vi.mock('../backend/functions/_backend/utils/pg.ts', () => ({
  closeClient: vi.fn(),
  getPgClient: vi.fn(),
  getPgExecutor: vi.fn(() => mockPgExecutor(executeMock)),
}))

const { callerHoldsAllRolePermissions, callerHoldsAllRolePermissionsBatch, getGroupRolePermissionError } = await import('../backend/functions/_backend/utils/rbac.ts')

it.each([
  { scope: 'channel', appId: 'com.example.app' },
  { scope: 'app', appId: null },
  { scope: 'bundle', appId: null },
  { scope: 'bundle', appId: 'com.example.app' },
])('denies group membership when the $scope binding cannot be resolved with app $appId', async ({ scope, appId }) => {
  const orgId = '00000000-0000-4000-8000-000000000333'
  const execute = vi.fn().mockResolvedValueOnce({
    rows: [{
      role_id: '00000000-0000-4000-8000-000000000444',
      org_id: orgId,
      scope_type: scope,
      public_app_id: appId,
      legacy_channel_id: null,
      resolved_bundle_id: null,
      has_channel_denial: false,
    }],
  }).mockResolvedValueOnce({ rows: [{ missing_permission: false }] })

  await expect(getGroupRolePermissionError(
    mockPgExecutor(execute) as any,
    '00000000-0000-4000-8000-000000000111',
    '00000000-0000-4000-8000-000000000222',
    orgId,
  )).resolves.toBe('This group has a role binding whose scope no longer exists in this organization. Remove the role on the group page before adding members.')
  expect(execute).toHaveBeenCalledTimes(1)
})

describe('callerHoldsAllRolePermissions', () => {
  it('returns false when any target role permission is missing', async () => {
    executeMock.mockResolvedValueOnce({ rows: [{ missing_permission: true }] })

    await expect(callerHoldsAllRolePermissions(
      mockPgExecutor(executeMock) as any,
      '00000000-0000-4000-8000-000000000111',
      '00000000-0000-4000-8000-000000000222',
      {
        orgId: '00000000-0000-4000-8000-000000000333',
        publicAppId: 'com.example.app',
        channelId: 42,
      },
    )).resolves.toBe(false)
  })

  it('returns true when the caller holds every target role permission', async () => {
    executeMock.mockResolvedValueOnce({ rows: [{ missing_permission: false }] })

    await expect(callerHoldsAllRolePermissions(
      mockPgExecutor(executeMock) as any,
      '00000000-0000-4000-8000-000000000111',
      '00000000-0000-4000-8000-000000000222',
      {
        orgId: '00000000-0000-4000-8000-000000000333',
      },
    )).resolves.toBe(true)
  })

  it('evaluates multiple role-permission checks in one batched query and fails closed on missing rows', async () => {
    executeMock.mockClear()
    await expect(callerHoldsAllRolePermissionsBatch(
      mockPgExecutor(executeMock) as any,
      '00000000-0000-4000-8000-000000000111',
      [],
    )).resolves.toEqual([])
    expect(executeMock).not.toHaveBeenCalled()

    executeMock.mockResolvedValueOnce({
      rows: [
        { idx: 2, missing_permission: false },
        { idx: 0, missing_permission: false },
        { idx: 1, missing_permission: true },
        // idx 3 intentionally omitted -> must fail closed (false)
      ],
    })

    const results = await callerHoldsAllRolePermissionsBatch(
      mockPgExecutor(executeMock) as any,
      '00000000-0000-4000-8000-000000000111',
      [
        { roleId: '00000000-0000-4000-8000-000000000221', scope: { orgId: '00000000-0000-4000-8000-000000000333' } },
        { roleId: '00000000-0000-4000-8000-000000000222', scope: { orgId: '00000000-0000-4000-8000-000000000333', publicAppId: 'com.example.app' } },
        { roleId: '00000000-0000-4000-8000-000000000223', scope: { orgId: '00000000-0000-4000-8000-000000000333', publicAppId: 'com.example.app', channelId: 7 } },
        { roleId: '00000000-0000-4000-8000-000000000224', scope: { orgId: '00000000-0000-4000-8000-000000000333' } },
      ],
    )
    expect(executeMock).toHaveBeenCalledTimes(1)
    expect(results).toEqual([true, false, true, false])
  })
})
