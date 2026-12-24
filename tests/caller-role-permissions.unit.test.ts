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

const { callerHoldsAllGroupRolePermissions, callerHoldsAllRolePermissions } = await import('../backend/functions/_backend/utils/rbac.ts')

it.each([
  { scope: 'channel', appId: 'com.example.app' },
  { scope: 'app', appId: null },
])('denies group membership when the $scope binding cannot be resolved', async ({ scope, appId }) => {
  const orgId = '00000000-0000-4000-8000-000000000333'
  const execute = vi.fn().mockResolvedValueOnce({
    rows: [{
      role_id: '00000000-0000-4000-8000-000000000444',
      org_id: orgId,
      scope_type: scope,
      public_app_id: appId,
      legacy_channel_id: null,
      has_channel_denial: false,
    }],
  })

  await expect(callerHoldsAllGroupRolePermissions(
    mockPgExecutor(execute) as any,
    '00000000-0000-4000-8000-000000000111',
    '00000000-0000-4000-8000-000000000222',
    orgId,
  )).resolves.toBe(false)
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
})
