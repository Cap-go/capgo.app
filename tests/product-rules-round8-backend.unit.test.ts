import { beforeEach, describe, expect, it, vi } from 'vitest'
import { mockPgClient } from './support/reylo-mock-client.ts'

const mocks = vi.hoisted(() => ({
  checkPermission: vi.fn(async () => true),
  callerHoldsOrgInviteRolePermissions: vi.fn(async () => true),
  pgQuery: vi.fn(),
  closeClient: vi.fn(async () => undefined),
  checkoutPgClient: vi.fn(),
  releasePgClient: vi.fn(),
  beginWriteTransaction: vi.fn(async () => undefined),
  withRlsContext: vi.fn(),
  queryJson: vi.fn(),
  queryJsonOne: vi.fn(),
  setRequestApikeyHeader: vi.fn(async () => undefined),
  assertJwtMfaAssurance: vi.fn(async () => undefined),
  requireApiKeyManagementAuth: vi.fn(),
  requireJwtMfaForPrivilegedAction: vi.fn(async () => undefined),
  ensureApiKeyManagementAllowed: vi.fn(async () => undefined),
  ensureApiKeyCanManageTargetOrgIds: vi.fn(async () => undefined),
  getApiKeyBindingOrgIds: vi.fn(async () => []),
  selectOwnedApiKeyByIdentifier: vi.fn(),
  deleteOwnedApiKeyByIdentifier: vi.fn(),
  filterApiKeysManageableByAuth: vi.fn(async (_c, _a, _k, keys) => keys),
  attachApiKeyGlobalPermissions: vi.fn((keys) => keys),
  resolveNewOrgTrialEnd: vi.fn(async () => new Date('2026-12-31T00:00:00.000Z')),
  canChooseUsBillingAccount: vi.fn(() => false),
  resolveNewOrgBillingAccount: vi.fn(() => 'ee'),
  getPlanProductId: vi.fn(() => 'prod_1'),
}))

vi.mock('../supabase/functions/_backend/utils/pg.ts', () => ({
  getPgClient: vi.fn(async () => mockPgClient(mocks.pgQuery)),
  closeClient: mocks.closeClient,
  checkoutPgClient: mocks.checkoutPgClient,
  releasePgClient: mocks.releasePgClient,
  beginWriteTransaction: mocks.beginWriteTransaction,
}))

vi.mock('../supabase/functions/_backend/utils/pg_rls.ts', () => ({
  apikeyPrincipal: vi.fn((_c, key) => ({ kind: 'apikey', apikey: key })),
  authPrincipal: vi.fn((_c, auth) => ({ kind: 'jwt', userId: auth.userId })),
  servicePrincipal: { kind: 'service' },
  withRlsContext: mocks.withRlsContext,
  queryJson: mocks.queryJson,
  queryJsonOne: mocks.queryJsonOne,
  setRequestApikeyHeader: mocks.setRequestApikeyHeader,
}))

vi.mock('../supabase/functions/_backend/utils/rbac.ts', () => ({
  callerHoldsOrgInviteRolePermissions: mocks.callerHoldsOrgInviteRolePermissions,
  checkPermission: mocks.checkPermission,
  checkPermissionsBatch: vi.fn(async () => []),
  checkPermissionsBatchPg: vi.fn(async () => []),
}))

vi.mock('../supabase/functions/_backend/utils/logging.ts', () => ({
  cloudlog: vi.fn(),
  cloudlogErr: vi.fn(),
}))

vi.mock('../supabase/functions/_backend/utils/jwt_mfa_assurance.ts', () => ({
  assertJwtMfaAssurance: mocks.assertJwtMfaAssurance,
}))

vi.mock('../supabase/functions/_backend/utils/direct_offer.ts', () => ({
  resolveNewOrgTrialEnd: mocks.resolveNewOrgTrialEnd,
}))

vi.mock('../supabase/functions/_backend/utils/gotrue_admin.ts', () => ({
  gotrueAdmin: vi.fn(() => ({})),
}))

vi.mock('../supabase/functions/_backend/utils/stripe.ts', () => ({
  getPlanProductId: mocks.getPlanProductId,
}))

vi.mock('../supabase/functions/_backend/utils/stripe_billing.ts', () => ({
  canChooseUsBillingAccount: mocks.canChooseUsBillingAccount,
  resolveNewOrgBillingAccount: mocks.resolveNewOrgBillingAccount,
}))

vi.mock('../supabase/functions/_backend/utils/hono_middleware.ts', () => ({
  middlewareAuth: () => async (c: any, next: () => Promise<void>) => {
    c.set('auth', { userId: USER_UUID, authType: 'jwt', apikey: null, jwt: 'tok' })
    await next()
  },
}))

const scopeMod = await import('../supabase/functions/_backend/public/apikey/scope.ts')
const { deleteOrg } = await import('../supabase/functions/_backend/public/organization/delete.ts')
const { post: createOrg } = await import('../supabase/functions/_backend/public/organization/post.ts')
const { post: inviteMember } = await import('../supabase/functions/_backend/public/organization/members/post.ts')
const apikeyGetApp = (await import('../supabase/functions/_backend/public/apikey/get.ts')).default
const apikeyDeleteApp = (await import('../supabase/functions/_backend/public/apikey/delete.ts')).default

const ORG_UUID = '00000000-0000-4000-8000-000000000101'
const USER_UUID = '00000000-0000-4000-8000-000000000202'

function makeContext(authOverrides: Record<string, unknown> = {}) {
  return {
    get: vi.fn((key: string) => {
      if (key === 'requestId')
        return 'req-round8'
      if (key === 'auth')
        return { userId: USER_UUID, authType: 'jwt', apikey: null, jwt: 'token', ...authOverrides }
      if (key === 'capgkey')
        return 'test-api-key'
      return undefined
    }),
    json: vi.fn((body: unknown, status = 200) => new Response(JSON.stringify(body), { status })),
  }
}

beforeEach(() => {
  vi.clearAllMocks()
  mocks.checkPermission.mockResolvedValue(true)
  mocks.callerHoldsOrgInviteRolePermissions.mockResolvedValue(true)
  mocks.closeClient.mockResolvedValue(undefined)
  mocks.pgQuery.mockResolvedValue({ rows: [] })
  mocks.checkoutPgClient.mockResolvedValue(mockPgClient(mocks.pgQuery))
})

describe('product rules round 8 backend guards', () => {
  it('sanitizeClientBindings trims strings, normalizes blank app_id to null, and rejects whitespace-only role_name or org_id', () => {
    const cleaned = scopeMod.sanitizeClientBindings([
      { role_name: '  app_uploader  ', scope_type: ' app ', org_id: `  ${ORG_UUID}  `, app_id: '   ' },
    ])
    expect(cleaned).toEqual([
      {
        role_name: 'app_uploader',
        scope_type: 'app',
        org_id: ORG_UUID,
        app_id: null,
        channel_id: null,
        reason: undefined,
      },
    ])

    expect(() => scopeMod.sanitizeClientBindings([
      { role_name: '   ', scope_type: 'org', org_id: ORG_UUID },
    ])).toThrow(expect.objectContaining({ status: 400 }))

    expect(() => scopeMod.sanitizeClientBindings([
      { role_name: 'org_admin', scope_type: 'org', org_id: '   ' },
    ])).toThrow(expect.objectContaining({ status: 400 }))
  })

  it('apikey GET and DELETE return 500 on DB lookup errors and DELETE returns 404 when atomic delete removes 0 rows', async () => {
    mocks.withRlsContext.mockRejectedValueOnce(new Error('db timeout'))
    const getErrRes = await apikeyGetApp.request('/42', { method: 'GET' })
    expect(getErrRes.status).toBe(500)

    mocks.withRlsContext.mockResolvedValueOnce([])
    const getMissingRes = await apikeyGetApp.request('/42', { method: 'GET' })
    expect(getMissingRes.status).toBe(404)

    mocks.withRlsContext.mockRejectedValueOnce(new Error('db timeout'))
    const delLookupErrRes = await apikeyDeleteApp.request('/42', { method: 'DELETE' })
    expect(delLookupErrRes.status).toBe(500)

    // Lookup succeeds, but concurrent delete removes 0 rows -> 404 instead of vacuous 200
    mocks.withRlsContext
      .mockResolvedValueOnce([{ id: 42, rbac_id: null }])
      .mockResolvedValueOnce(false)
    const delRaceRes = await apikeyDeleteApp.request('/42', { method: 'DELETE' })
    expect(delRaceRes.status).toBe(404)
  })

  it('organization DELETE validates missing, whitespace, and non-UUID orgId before DB access', async () => {
    await expect(deleteOrg(makeContext() as any, { orgId: '   ' }, { key: 'k' } as any))
      .rejects.toMatchObject({ status: 400, cause: { error: 'missing_org_id' } })
    await expect(deleteOrg(makeContext() as any, { orgId: 'not-a-uuid' }, { key: 'k' } as any))
      .rejects.toMatchObject({ status: 400, cause: { error: 'invalid_org_id' } })
    expect(mocks.checkPermission).not.toHaveBeenCalled()

    mocks.withRlsContext.mockResolvedValueOnce({ id: ORG_UUID })
    const okRes = await deleteOrg(makeContext() as any, { orgId: `  ${ORG_UUID}  ` }, { key: 'k' } as any)
    expect(okRes.status).toBe(200)
    expect(mocks.checkPermission).toHaveBeenCalledWith(expect.anything(), 'org.delete', { orgId: ORG_UUID })
  })

  it('organization POST rejects whitespace-only org names', async () => {
    await expect(createOrg(makeContext() as any, { name: '     ' }, null))
      .rejects.toMatchObject({ status: 400, cause: { error: 'invalid_body' } })
  })

  it('organization members POST rejects non-UUID orgId and normalizes trimmed email and invite_type', async () => {
    await expect(inviteMember(makeContext() as any, {
      orgId: 'not-a-uuid',
      email: 'member@example.com',
      invite_type: 'org_member',
    }, { key: 'k' } as any)).rejects.toMatchObject({ status: 400, cause: { error: 'invalid_body' } })

    mocks.pgQuery
      .mockResolvedValueOnce({ rows: [] }) // invite RPC
      .mockResolvedValueOnce({ rows: [] }) // COMMIT
    mocks.pgQuery.mockReset()
    mocks.pgQuery
      .mockResolvedValueOnce({ rows: [{ invite_user_to_org_rbac: 'OK' }] })
      .mockResolvedValueOnce({ rows: [] })

    const res = await inviteMember(makeContext() as any, {
      orgId: `  ${ORG_UUID}  `,
      email: '  Member@Example.COM  ',
      invite_type: '  org_member  ',
    }, { key: 'k' } as any)

    expect(res.status).toBe(200)
    expect(mocks.pgQuery).toHaveBeenCalledWith(
      'SELECT public.invite_user_to_org_rbac($1::varchar, $2::uuid, $3::text) AS invite_user_to_org_rbac',
      ['member@example.com', ORG_UUID, 'org_member'],
    )
    expect(mocks.closeClient).toHaveBeenCalled()
  })
  it('organization members POST refuses an invite role whose permissions the caller does not hold', async () => {
    mocks.callerHoldsOrgInviteRolePermissions.mockResolvedValueOnce(false)
    mocks.pgQuery.mockReset()

    await expect(inviteMember(makeContext() as any, {
      orgId: ORG_UUID,
      email: 'member@example.com',
      invite_type: 'org_billing_admin',
    }, { key: 'k' } as any)).rejects.toMatchObject({ status: 403, cause: { error: 'cannot_assign_role_permissions' } })

    expect(mocks.callerHoldsOrgInviteRolePermissions).toHaveBeenCalledWith(expect.anything(), ORG_UUID, 'org_billing_admin')
    expect(mocks.pgQuery).not.toHaveBeenCalled()
  })

  it('organization members POST maps a database role permissions refusal to 403', async () => {
    mocks.pgQuery.mockReset()
    mocks.pgQuery
      .mockRejectedValueOnce(Object.assign(new Error('Cannot assign a role whose permissions exceed your own'), { code: '42501' }))
      .mockResolvedValue({ rows: [] })

    await expect(inviteMember(makeContext() as any, {
      orgId: ORG_UUID,
      email: 'member@example.com',
      invite_type: 'org_billing_admin',
    }, { key: 'k' } as any)).rejects.toMatchObject({ status: 403, cause: { error: 'cannot_assign_role_permissions' } })
    expect(mocks.pgQuery.mock.calls.some(call => call[0] === 'ROLLBACK')).toBe(true)
  })

  it('organization members POST keeps other database errors on the generic 400 path', async () => {
    mocks.pgQuery.mockReset()
    mocks.pgQuery
      .mockRejectedValueOnce(Object.assign(new Error('permission denied for table users'), { code: '42501' }))
      .mockResolvedValue({ rows: [] })

    await expect(inviteMember(makeContext() as any, {
      orgId: ORG_UUID,
      email: 'member@example.com',
      invite_type: 'org_member',
    }, { key: 'k' } as any)).rejects.toMatchObject({ status: 400, cause: { error: 'error_inviting_user_to_organization' } })
  })
})
