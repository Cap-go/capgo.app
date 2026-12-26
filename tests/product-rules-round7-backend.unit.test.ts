import { beforeEach, describe, expect, it, vi } from 'vitest'
import { mockPgClient, mockPgExecutor } from './support/reylo-mock-client.ts'

const mocks = vi.hoisted(() => ({
  checkWebhookPermissionV2: vi.fn(async () => undefined),
  checkPermission: vi.fn(async () => true),
  checkPermissionPg: vi.fn(async () => true),
  pgQuery: vi.fn(),
  closeClient: vi.fn(async () => undefined),
  checkoutPgClient: vi.fn(),
  releasePgClient: vi.fn(),
  beginWriteTransaction: vi.fn(async () => undefined),
  getPgExecutor: vi.fn(),
  queryJson: vi.fn(),
  queryJsonOne: vi.fn(),
  updateRoleBindingRole: vi.fn(async () => true),
}))

vi.mock('../backend/functions/_backend/public/webhooks/index.ts', () => ({
  checkWebhookPermissionV2: mocks.checkWebhookPermissionV2,
}))

vi.mock('../backend/functions/_backend/utils/pg.ts', () => ({
  getPgClient: vi.fn(async () => mockPgClient(mocks.pgQuery)),
  closeClient: mocks.closeClient,
  checkoutPgClient: mocks.checkoutPgClient,
  releasePgClient: mocks.releasePgClient,
  beginWriteTransaction: mocks.beginWriteTransaction,
  getPgExecutor: mocks.getPgExecutor,
}))

vi.mock('../backend/functions/_backend/utils/pg_rls.ts', () => ({
  queryJson: mocks.queryJson,
  queryJsonOne: mocks.queryJsonOne,
}))

vi.mock('../backend/functions/_backend/utils/rbac.ts', () => ({
  getRequestApikeyString: () => null,
  checkPermission: mocks.checkPermission,
  checkPermissionPg: mocks.checkPermissionPg,
}))

vi.mock('../backend/functions/_backend/utils/logging.ts', () => ({
  cloudlog: vi.fn(),
  cloudlogErr: vi.fn(),
}))

vi.mock('../backend/functions/_backend/private/role_bindings.ts', () => ({
  getCallerMaxPriorityRank: vi.fn(async () => 100),
  isLastSuperAdminDemotionError: vi.fn(() => false),
  lockRbacOrgs: vi.fn(async () => undefined),
  updateRoleBindingRole: mocks.updateRoleBindingRole,
}))

const { deleteWebhook } = await import('../backend/functions/_backend/public/webhooks/delete.ts')
const { get: getWebhooks } = await import('../backend/functions/_backend/public/webhooks/get.ts')
const { deleteMember } = await import('../backend/functions/_backend/public/organization/members/delete.ts')
const { updateMemberRole } = await import('../backend/functions/_backend/public/organization/members/put.ts')

const ORG_UUID = '00000000-0000-4000-8000-000000000101'
const USER_UUID = '00000000-0000-4000-8000-000000000202'
const TARGET_UUID = '00000000-0000-4000-8000-000000000303'
const WH_UUID = '00000000-0000-4000-8000-000000000404'
const WH_MISSING_UUID = '00000000-0000-4000-8000-000000000405'
const ROLE_UUID = '00000000-0000-4000-8000-000000000506'
const BINDING_UUID = '00000000-0000-4000-8000-000000000607'

function makeContext(authOverrides: Record<string, unknown> = {}) {
  return {
    get: vi.fn((key: string) => {
      if (key === 'requestId')
        return 'req-round7'
      if (key === 'auth')
        return { userId: USER_UUID, authType: 'jwt', apikey: null, jwt: 'token', ...authOverrides }
      return undefined
    }),
    json: vi.fn((body: unknown, status = 200) => new Response(JSON.stringify(body), { status })),
  }
}

beforeEach(() => {
  vi.clearAllMocks()
  mocks.checkWebhookPermissionV2.mockResolvedValue(undefined)
  mocks.checkPermission.mockResolvedValue(true)
  mocks.closeClient.mockResolvedValue(undefined)
})

describe('product rules round 7 backend guards', () => {
  describe('webhooks DELETE', () => {
    const auth = { userId: USER_UUID, authType: 'jwt', apikey: null, jwt: 'token' } as any

    it('rejects empty or whitespace-only orgId and webhookId', async () => {
      await expect(deleteWebhook(makeContext() as any, { orgId: '   ', webhookId: WH_UUID }, auth))
        .rejects.toMatchObject({ status: 400, cause: { error: 'invalid_body' } })
      await expect(deleteWebhook(makeContext() as any, { orgId: ORG_UUID, webhookId: '   ' }, auth))
        .rejects.toMatchObject({ status: 400, cause: { error: 'invalid_body' } })
      expect(mocks.checkWebhookPermissionV2).not.toHaveBeenCalled()
    })

    it('trims identifiers, checks RBAC first, and performs atomic scoped DELETE RETURNING id', async () => {
      mocks.pgQuery.mockResolvedValueOnce({ rows: [{ id: WH_UUID }] })
      const res = await deleteWebhook(makeContext() as any, {
        orgId: `  ${ORG_UUID}  `,
        webhookId: `  ${WH_UUID}  `,
      }, auth)

      expect(res.status).toBe(200)
      expect(mocks.checkWebhookPermissionV2).toHaveBeenCalledWith(expect.anything(), ORG_UUID, auth)
      expect(mocks.pgQuery).toHaveBeenCalledTimes(1)
      expect(mocks.pgQuery).toHaveBeenCalledWith(
        expect.stringMatching(/DELETE FROM public\.webhooks\s+WHERE id = \$1 AND org_id = \$2\s+RETURNING id/),
        [WH_UUID, ORG_UUID],
      )
      await expect(res.json()).resolves.toEqual({ status: 'Webhook deleted', webhookId: WH_UUID })
    })

    it('returns 400 webhook_not_found when atomic delete matches no row', async () => {
      mocks.pgQuery.mockResolvedValueOnce({ rows: [] })
      await expect(deleteWebhook(makeContext() as any, { orgId: ORG_UUID, webhookId: WH_MISSING_UUID }, auth))
        .rejects.toMatchObject({ status: 400, cause: { error: 'webhook_not_found' } })
    })

    it('propagates transient Postgres errors as 500 instead of masking as webhook_not_found', async () => {
      mocks.pgQuery.mockRejectedValueOnce(new Error('connection terminated unexpectedly'))
      await expect(deleteWebhook(makeContext() as any, { orgId: ORG_UUID, webhookId: WH_UUID }, auth))
        .rejects.toMatchObject({ status: 500, cause: { error: 'cannot_delete_webhook' } })
    })
  })

  describe('webhooks GET', () => {
    const auth = { userId: USER_UUID, authType: 'jwt', apikey: null, jwt: 'token' } as any

    it('trims orgId/webhookId and rejects whitespace-only values or negative/non-integer pages', async () => {
      await expect(getWebhooks(makeContext() as any, { orgId: '   ' }, auth))
        .rejects.toMatchObject({ status: 400, cause: { error: 'invalid_body' } })
      await expect(getWebhooks(makeContext() as any, { orgId: ORG_UUID, webhookId: '   ' }, auth))
        .rejects.toMatchObject({ status: 400, cause: { error: 'invalid_body' } })
      await expect(getWebhooks(makeContext() as any, { orgId: ORG_UUID, page: -1 }, auth))
        .rejects.toMatchObject({ status: 400, cause: { error: 'invalid_body' } })
      await expect(getWebhooks(makeContext() as any, { orgId: ORG_UUID, page: 1.5 }, auth))
        .rejects.toMatchObject({ status: 400, cause: { error: 'invalid_body' } })

      mocks.pgQuery.mockResolvedValueOnce({ rows: [] })
      const res = await getWebhooks(makeContext() as any, { orgId: `  ${ORG_UUID}  `, page: '2' }, auth)
      expect(res.status).toBe(200)
      expect(mocks.checkWebhookPermissionV2).toHaveBeenCalledWith(expect.anything(), ORG_UUID, auth)
      expect(mocks.pgQuery).toHaveBeenCalledWith(
        expect.stringMatching(/FROM public\.webhooks\s+WHERE org_id = \$1/),
        [ORG_UUID, expect.any(Number), expect.any(Number)],
      )
    })
  })

  describe('organization members DELETE', () => {
    it('rejects malformed non-UUID orgId with 400 invalid_body before membership queries', async () => {
      await expect(deleteMember(makeContext() as any, {
        orgId: 'not-a-uuid',
        email: 'member@example.com',
      }, {} as any)).rejects.toMatchObject({ status: 400, cause: { error: 'invalid_body' } })
      expect(mocks.pgQuery).not.toHaveBeenCalled()
    })

    it('propagates transient Postgres errors on user lookup as 500 instead of 404 user_not_found', async () => {
      mocks.checkPermission.mockResolvedValueOnce(true)
      mocks.pgQuery.mockRejectedValueOnce(new Error('db timeout'))

      await expect(deleteMember(makeContext() as any, {
        orgId: ORG_UUID,
        email: 'member@example.com',
      }, {} as any)).rejects.toMatchObject({ status: 500, cause: { error: 'error_deleting_user_from_organization' } })
    })

    it('still returns 404 user_not_found when the query succeeds with zero rows', async () => {
      mocks.checkPermission.mockResolvedValueOnce(true)
      mocks.pgQuery.mockResolvedValueOnce({ rows: [] })

      await expect(deleteMember(makeContext() as any, {
        orgId: ORG_UUID,
        email: 'missing@example.com',
      }, {} as any)).rejects.toMatchObject({ status: 404, cause: { error: 'user_not_found' } })
    })

    it('propagates transient Postgres errors on self-removal caller lookup as 500', async () => {
      mocks.checkPermission.mockResolvedValueOnce(false)
      mocks.pgQuery.mockRejectedValueOnce(new Error('db reset'))

      await expect(deleteMember(makeContext() as any, {
        orgId: ORG_UUID,
        email: 'self@example.com',
      }, {} as any)).rejects.toMatchObject({ status: 500, cause: { error: 'error_deleting_user_from_organization' } })
    })
  })

  describe('organization members PUT', () => {
    it('propagates transient Postgres errors on user lookup as 500 instead of 404 user_not_found', async () => {
      mocks.getPgExecutor.mockReturnValue(mockPgExecutor(
        vi.fn().mockRejectedValue(new Error('pg unavailable')),
      ))

      await expect(updateMemberRole(makeContext() as any, {
        orgId: ORG_UUID,
        email: 'member@example.com',
        role: 'admin',
      })).rejects.toMatchObject({ status: 500, cause: { error: 'cannot_update_member_role' } })
    })

    it('propagates transient Postgres errors on org lookup as 500 instead of 404 organization_not_found', async () => {
      mocks.getPgExecutor.mockReturnValue(mockPgExecutor(
        vi.fn().mockResolvedValueOnce({ rows: [{ id: TARGET_UUID }] }).mockRejectedValueOnce(new Error('org query timeout')),
      ))

      await expect(updateMemberRole(makeContext() as any, {
        orgId: ORG_UUID,
        email: 'member@example.com',
        role: 'admin',
      })).rejects.toMatchObject({ status: 500, cause: { error: 'cannot_update_member_role' } })
    })

    it('still returns 404 organization_not_found when org query succeeds with zero rows', async () => {
      mocks.getPgExecutor.mockReturnValue(mockPgExecutor(
        vi.fn().mockResolvedValueOnce({ rows: [{ id: TARGET_UUID }] }).mockResolvedValueOnce({ rows: [] }),
      ))

      await expect(updateMemberRole(makeContext() as any, {
        orgId: ORG_UUID,
        email: 'member@example.com',
        role: 'admin',
      })).rejects.toMatchObject({ status: 404, cause: { error: 'organization_not_found' } })
    })

    it.each([
      ['Pending invitation'],
      ['Invited via invite_user_to_org_rbac'],
    ])('rejects a %s binding with 400 before any write', async (reason) => {
      mocks.getPgExecutor.mockReturnValue(mockPgExecutor(
        vi.fn()
          .mockResolvedValueOnce({ rows: [{ id: TARGET_UUID }] })
          .mockResolvedValueOnce({ rows: [{ id: ORG_UUID, created_by: USER_UUID }] })
          // No session reset recorded.
          .mockResolvedValueOnce({ rows: [] })
          .mockResolvedValueOnce({ rows: [{ id: ROLE_UUID, name: 'org_admin', scope_type: 'org', priority_rank: 50, is_assignable: true }] })
          .mockResolvedValueOnce({ rows: [{ id: BINDING_UUID, principal_id: TARGET_UUID, org_id: ORG_UUID, reason }] }),
      ))

      await expect(updateMemberRole(makeContext() as any, {
        orgId: ORG_UUID,
        email: 'member@example.com',
        role: 'admin',
      })).rejects.toMatchObject({ status: 400, cause: { error: 'pending_invitation' } })
      expect(mocks.updateRoleBindingRole).not.toHaveBeenCalled()
    })
  })
})
