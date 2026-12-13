import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  checkWebhookPermissionV2: vi.fn(async () => undefined),
  checkPermission: vi.fn(async () => true),
  checkPermissionPg: vi.fn(async () => true),
  pgQuery: vi.fn(),
  closeClient: vi.fn(async () => undefined),
  checkoutPgClient: vi.fn(),
  releasePgClient: vi.fn(),
  beginWriteTransaction: vi.fn(async () => undefined),
  getDrizzleClient: vi.fn(),
  queryJson: vi.fn(),
  queryJsonOne: vi.fn(),
}))

vi.mock('../supabase/functions/_backend/public/webhooks/index.ts', () => ({
  checkWebhookPermissionV2: mocks.checkWebhookPermissionV2,
}))

vi.mock('../supabase/functions/_backend/utils/pg.ts', () => ({
  getPgClient: vi.fn(async () => ({ query: mocks.pgQuery })),
  closeClient: mocks.closeClient,
  checkoutPgClient: mocks.checkoutPgClient,
  releasePgClient: mocks.releasePgClient,
  beginWriteTransaction: mocks.beginWriteTransaction,
  getDrizzleClient: mocks.getDrizzleClient,
}))

vi.mock('../supabase/functions/_backend/utils/pg_rls.ts', () => ({
  queryJson: mocks.queryJson,
  queryJsonOne: mocks.queryJsonOne,
}))

vi.mock('../supabase/functions/_backend/utils/rbac.ts', () => ({
  checkPermission: mocks.checkPermission,
  checkPermissionPg: mocks.checkPermissionPg,
}))

vi.mock('../supabase/functions/_backend/utils/logging.ts', () => ({
  cloudlog: vi.fn(),
  cloudlogErr: vi.fn(),
}))

vi.mock('../supabase/functions/_backend/private/role_bindings.ts', () => ({
  getCallerMaxPriorityRank: vi.fn(async () => 100),
  isLastSuperAdminDemotionError: vi.fn(() => false),
  lockRbacOrgs: vi.fn(async () => undefined),
  updateRoleBindingRole: vi.fn(async () => true),
}))

const { deleteWebhook } = await import('../supabase/functions/_backend/public/webhooks/delete.ts')
const { get: getWebhooks } = await import('../supabase/functions/_backend/public/webhooks/get.ts')
const { deleteMember } = await import('../supabase/functions/_backend/public/organization/members/delete.ts')
const { updateMemberRole } = await import('../supabase/functions/_backend/public/organization/members/put.ts')

const ORG_UUID = '00000000-0000-4000-8000-000000000101'
const USER_UUID = '00000000-0000-4000-8000-000000000202'
const TARGET_UUID = '00000000-0000-4000-8000-000000000303'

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
      await expect(deleteWebhook(makeContext() as any, { orgId: '   ', webhookId: 'wh-1' }, auth))
        .rejects.toMatchObject({ status: 400, cause: { error: 'invalid_body' } })
      await expect(deleteWebhook(makeContext() as any, { orgId: ORG_UUID, webhookId: '   ' }, auth))
        .rejects.toMatchObject({ status: 400, cause: { error: 'invalid_body' } })
      expect(mocks.checkWebhookPermissionV2).not.toHaveBeenCalled()
    })

    it('trims identifiers, checks RBAC first, and performs atomic scoped DELETE RETURNING id', async () => {
      mocks.pgQuery.mockResolvedValueOnce({ rows: [{ id: 'wh-1' }] })
      const res = await deleteWebhook(makeContext() as any, {
        orgId: `  ${ORG_UUID}  `,
        webhookId: '  wh-1  ',
      }, auth)

      expect(res.status).toBe(200)
      expect(mocks.checkWebhookPermissionV2).toHaveBeenCalledWith(expect.anything(), ORG_UUID, auth)
      expect(mocks.pgQuery).toHaveBeenCalledTimes(1)
      expect(mocks.pgQuery).toHaveBeenCalledWith(
        'DELETE FROM public.webhooks WHERE id = $1 AND org_id = $2 RETURNING id',
        ['wh-1', ORG_UUID],
      )
      await expect(res.json()).resolves.toEqual({ status: 'Webhook deleted', webhookId: 'wh-1' })
    })

    it('returns 400 webhook_not_found when atomic delete matches no row', async () => {
      mocks.pgQuery.mockResolvedValueOnce({ rows: [] })
      await expect(deleteWebhook(makeContext() as any, { orgId: ORG_UUID, webhookId: 'wh-missing' }, auth))
        .rejects.toMatchObject({ status: 400, cause: { error: 'webhook_not_found' } })
    })

    it('propagates transient Postgres errors as 500 instead of masking as webhook_not_found', async () => {
      mocks.pgQuery.mockRejectedValueOnce(new Error('connection terminated unexpectedly'))
      await expect(deleteWebhook(makeContext() as any, { orgId: ORG_UUID, webhookId: 'wh-1' }, auth))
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

      mocks.queryJson.mockResolvedValueOnce([])
      const res = await getWebhooks(makeContext() as any, { orgId: `  ${ORG_UUID}  `, page: '2' }, auth)
      expect(res.status).toBe(200)
      expect(mocks.checkWebhookPermissionV2).toHaveBeenCalledWith(expect.anything(), ORG_UUID, auth)
      expect(mocks.queryJson).toHaveBeenCalledWith(
        expect.anything(),
        expect.stringContaining('FROM public.webhooks WHERE org_id = $1'),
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
      mocks.getDrizzleClient.mockReturnValue({
        select: () => ({
          from: () => ({
            where: () => ({
              limit: async () => {
                throw new Error('pg unavailable')
              },
            }),
          }),
        }),
      })

      await expect(updateMemberRole(makeContext() as any, {
        orgId: ORG_UUID,
        email: 'member@example.com',
        role: 'admin',
      })).rejects.toMatchObject({ status: 500, cause: { error: 'cannot_update_member_role' } })
    })

    it('propagates transient Postgres errors on org lookup as 500 instead of 404 organization_not_found', async () => {
      let selectCall = 0
      mocks.getDrizzleClient.mockReturnValue({
        select: () => ({
          from: () => ({
            where: () => {
              selectCall += 1
              if (selectCall === 1) {
                return {
                  limit: async () => [{ id: TARGET_UUID }],
                }
              }
              return Promise.reject(new Error('org query timeout'))
            },
          }),
        }),
      })

      await expect(updateMemberRole(makeContext() as any, {
        orgId: ORG_UUID,
        email: 'member@example.com',
        role: 'admin',
      })).rejects.toMatchObject({ status: 500, cause: { error: 'cannot_update_member_role' } })
    })

    it('still returns 404 organization_not_found when org query succeeds with zero rows', async () => {
      let selectCall = 0
      mocks.getDrizzleClient.mockReturnValue({
        select: () => ({
          from: () => ({
            where: () => {
              selectCall += 1
              if (selectCall === 1) {
                return {
                  limit: async () => [{ id: TARGET_UUID }],
                }
              }
              return Promise.resolve([])
            },
          }),
        }),
      })

      await expect(updateMemberRole(makeContext() as any, {
        orgId: ORG_UUID,
        email: 'member@example.com',
        role: 'admin',
      })).rejects.toMatchObject({ status: 404, cause: { error: 'organization_not_found' } })
    })
  })
})
