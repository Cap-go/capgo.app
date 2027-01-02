import { HTTPException } from 'hono/http-exception'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { mockPgClient, mockPgExecutor } from './support/reylo-mock-client.ts'

const {
  assertApiKeyManagerCanAssignBindingsMock,
  assertCanKeepOrgCreateMock,
  assertExpirationMatchesOrgPoliciesMock,
  checkPermissionMock,
  checkPermissionPgMock,
  closeClientMock,
  createRoleBindingForPrincipalMock,
  createRoleBindingsForPrincipalBatchMock,
  ensureApiKeyCanManageTargetOrgIdsMock,
  ensureApiKeyManagementAllowedMock,
  getPgExecutorMock,
  getPgClientMock,
  lockRbacApikeyPrincipalMock,
  lockRbacOrgsMock,
  parseApiKeyGlobalPermissionsMock,
  partitionOrgIdsByBillingMock,
  replaceApiKeyGlobalPermissionsMock,
  requireApiKeyManagementAuthMock,
  requireJwtMfaForPrivilegedActionMock,
  requireOrgBillingActiveMock,
  requireOrgsBillingActiveMock,
  sanitizeClientBindingsMock,
  selectOwnedApiKeyByIdentifierMock,
  stripeConfiguredMock,
  throwOrgBillingRequiredMock,
} = vi.hoisted(() => ({
  assertApiKeyManagerCanAssignBindingsMock: vi.fn(),
  assertCanKeepOrgCreateMock: vi.fn(),
  assertExpirationMatchesOrgPoliciesMock: vi.fn(),
  checkPermissionMock: vi.fn(),
  checkPermissionPgMock: vi.fn(),
  closeClientMock: vi.fn(),
  createRoleBindingForPrincipalMock: vi.fn(),
  createRoleBindingsForPrincipalBatchMock: vi.fn(),
  ensureApiKeyCanManageTargetOrgIdsMock: vi.fn(),
  ensureApiKeyManagementAllowedMock: vi.fn(),
  getPgExecutorMock: vi.fn(),
  getPgClientMock: vi.fn(),
  lockRbacApikeyPrincipalMock: vi.fn(),
  lockRbacOrgsMock: vi.fn(),
  parseApiKeyGlobalPermissionsMock: vi.fn(),
  partitionOrgIdsByBillingMock: vi.fn(),
  replaceApiKeyGlobalPermissionsMock: vi.fn(),
  requireApiKeyManagementAuthMock: vi.fn(),
  requireJwtMfaForPrivilegedActionMock: vi.fn(),
  requireOrgBillingActiveMock: vi.fn(),
  requireOrgsBillingActiveMock: vi.fn(),
  sanitizeClientBindingsMock: vi.fn(),
  selectOwnedApiKeyByIdentifierMock: vi.fn(),
  stripeConfiguredMock: vi.fn(() => false),
  throwOrgBillingRequiredMock: vi.fn(),
}))

const ORG_ID = '00000000-0000-4000-8000-000000000111'
const USER_ID = '00000000-0000-4000-8000-000000000222'
const APIKEY_RBAC_ID = '00000000-0000-4000-8000-000000000333'

interface RenewalScopeFixture { current: string[], bootstrap: string[], created: string[] }
// What the reads before the transaction see, and what the reads under the principal lock see.
let preflightScope: RenewalScopeFixture = { current: [], bootstrap: [], created: [] }
let lockedScope: RenewalScopeFixture = { current: [], bootstrap: [], created: [] }

function renewalScopeRows(sql: string, scope: RenewalScopeFixture): Record<string, unknown>[] | null {
  if (sql.includes('Auto-granted to API key on org creation'))
    return scope.bootstrap.map(id => ({ id }))
  if (sql.includes('WHERE o.created_via_apikey_rbac_id'))
    return scope.created.map(id => ({ id }))
  if (sql.includes('SELECT DISTINCT principal_id::text'))
    return scope.current.map(org_id => ({ principal_id: APIKEY_RBAC_ID, org_id }))
  return null
}

vi.mock('../backend/functions/_backend/utils/hono_middleware.ts', () => ({
  middlewareAuth: () => async (c: { set: (key: string, value: unknown) => void }, next: () => Promise<void>) => {
    c.set('auth', {
      authType: 'jwt',
      userId: USER_ID,
    })
    await next()
  },
}))

vi.mock('../backend/functions/_backend/utils/logging.ts', () => ({
  cloudlog: vi.fn(),
  cloudlogErr: vi.fn(),
}))

vi.mock('../backend/functions/_backend/utils/rbac.ts', () => ({
  getRequestApikeyString: () => null,
  checkPermission: checkPermissionMock,
  checkPermissionPg: checkPermissionPgMock,
  checkPermissionsBatch: (c: unknown, checks: Array<{ permission: string, scope: unknown }>) =>
    Promise.all(checks.map(check => checkPermissionMock(c, check.permission, check.scope))),
  checkPermissionsBatchPg: (c: unknown, checks: Array<{ permission: string, scope: unknown }>, ...rest: unknown[]) =>
    Promise.all(checks.map(check => checkPermissionPgMock(c, check.permission, check.scope, ...rest))),
}))

vi.mock('../backend/functions/_backend/utils/pg.ts', () => ({
  closeClient: closeClientMock,
  getPgExecutor: getPgExecutorMock,
  getPgClient: getPgClientMock,
  releasePgClient: vi.fn(),
  withPgTransaction: async (pg: unknown, run: (tx: unknown) => Promise<unknown>) => run(pg),
}))

vi.mock('../backend/functions/_backend/private/role_bindings.ts', () => ({
  createRoleBindingForPrincipal: createRoleBindingForPrincipalMock,
  createRoleBindingsForPrincipalBatch: createRoleBindingsForPrincipalBatchMock,
  createRoleBindingBatchCache: () => ({ roles: new Map(), callerMaxRank: new Map() }),
  prefetchRolesForBindings: async () => {},
  isApikeyExpiryWidened: () => false,
  lockRbacOrgs: lockRbacOrgsMock,
  roleBindingGrantKey: (...parts: unknown[]) => parts.join('|'),
}))

vi.mock('../backend/functions/_backend/public/apikey/global_permissions.ts', () => ({
  apiKeyBindingsAllowOrgCreate: vi.fn(),
  assertApiKeyCanKeepOrgCreate: assertCanKeepOrgCreateMock,
  assertApiKeyCanKeepOrgCreateGrant: assertCanKeepOrgCreateMock,
  parseApiKeyGlobalPermissions: parseApiKeyGlobalPermissionsMock,
  replaceApiKeyGlobalPermissions: replaceApiKeyGlobalPermissionsMock,
  validateApiKeyGlobalPermissionsForBindings: vi.fn(),
}))

vi.mock('../backend/functions/_backend/public/apikey/scope.ts', () => ({
  apiKeyManagerPrincipal: vi.fn(() => ({ kind: 'service' })),
  assertApiKeyManagerCanAssignBindings: assertApiKeyManagerCanAssignBindingsMock,
  assertApiKeyManagerCanRotateTarget: vi.fn(async () => undefined),
  ensureApiKeyCanManageTargetOrgIds: ensureApiKeyCanManageTargetOrgIdsMock,
  ensureApiKeyManagementAllowed: ensureApiKeyManagementAllowedMock,
  isValidApiKeyIdFormat: () => true,
  requireApiKeyManagementAuth: requireApiKeyManagementAuthMock,
  requireJwtMfaForPrivilegedAction: requireJwtMfaForPrivilegedActionMock,
  sanitizeClientBindings: sanitizeClientBindingsMock,
  selectOwnedApiKeyByIdentifier: selectOwnedApiKeyByIdentifierMock,
}))

vi.mock('../backend/functions/_backend/public/queries.generated.ts', async importOriginal => ({
  ...(await importOriginal<typeof import('../backend/functions/_backend/public/queries.generated.ts')>()),
  lockRbacApikeyPrincipal: { run: lockRbacApikeyPrincipalMock },
}))

vi.mock('../backend/functions/_backend/utils/supabase.ts', () => ({
  assertExpirationMatchesOrgPolicies: assertExpirationMatchesOrgPoliciesMock,
  validateExpirationAgainstOrgPolicies: vi.fn(),
  validateExpirationDate: vi.fn(),
}))

vi.mock('../backend/functions/_backend/utils/utils.ts', async importOriginal => ({
  ...(await importOriginal<typeof import('../backend/functions/_backend/utils/utils.ts')>()),
  isStripeConfigured: stripeConfiguredMock,
}))

vi.mock('../backend/functions/_backend/utils/org_billing_gate.ts', async importOriginal => ({
  ...(await importOriginal<typeof import('../backend/functions/_backend/utils/org_billing_gate.ts')>()),
  partitionOrgIdsByBilling: partitionOrgIdsByBillingMock,
  requireOrgBillingActive: requireOrgBillingActiveMock,
  requireOrgsBillingActive: requireOrgsBillingActiveMock,
  throwOrgBillingRequired: throwOrgBillingRequiredMock,
  withServicePg: async (_c: unknown, run: (pg: unknown) => Promise<unknown>) => {
    const pg = mockPgClient(async (sql, params): Promise<{ rows: Record<string, unknown>[] } | void> => {
      const scopeRows = renewalScopeRows(sql, preflightScope)
      if (scopeRows) {
        return { rows: scopeRows }
      }
      const client = await Promise.resolve(getPgClientMock())
      if (client && typeof (client as { query?: (text: string, values?: readonly unknown[]) => unknown }).query === 'function') {
        const result = await (client as { query: (text: string, values?: readonly unknown[]) => Promise<{ rows?: Record<string, unknown>[] } | void> }).query(sql, params)
        return { rows: result?.rows ?? [] }
      }
      return { rows: [] }
    })
    return run(pg)
  },
}))

beforeEach(() => {
  vi.clearAllMocks()
  vi.resetModules()

  requireApiKeyManagementAuthMock.mockReturnValue({ authType: 'jwt', userId: USER_ID })
  requireJwtMfaForPrivilegedActionMock.mockResolvedValue(undefined)
  ensureApiKeyManagementAllowedMock.mockResolvedValue(undefined)
  assertApiKeyManagerCanAssignBindingsMock.mockResolvedValue(undefined)
  sanitizeClientBindingsMock.mockImplementation((bindings: unknown[]) => bindings)
  checkPermissionMock.mockResolvedValue(true)
  closeClientMock.mockResolvedValue(undefined)
  getPgClientMock.mockReturnValue({ id: 'pg-client' })
  lockRbacOrgsMock.mockResolvedValue(undefined)
  stripeConfiguredMock.mockReturnValue(false)
  partitionOrgIdsByBillingMock.mockResolvedValue({ active: [], denied: [] })
  throwOrgBillingRequiredMock.mockResolvedValue(undefined)
  requireOrgBillingActiveMock.mockResolvedValue(undefined)
  requireOrgsBillingActiveMock.mockResolvedValue(undefined)
})

describe('api key create postgres round trips', () => {
  // Before this change, POST /apikey opened extra Postgres pools via
  // checkPermission() and ran a PostgREST org-policy lookup before the
  // transaction, then repeated the same RBAC checks after lockRbacOrgs().
  // Measured on this mocked handler: checkPermission x1, assertApiKeyManagerCanAssignBindings x2,
  // validateExpirationAgainstOrgPolicies x1, createRoleBindingForPrincipal without skip flags.
  // After: one getPgClient, in-transaction RBAC only, assertExpirationMatchesOrgPolicies x1,
  // no PostgREST, skipOrgLock + skipPrincipalValidation.
  // The JWT MFA gate is mocked here; production POST /apikey also calls
  // requireJwtMfaForPrivilegedAction before this handler body.
  beforeEach(() => {
    parseApiKeyGlobalPermissionsMock.mockReturnValue([])
    checkPermissionPgMock.mockResolvedValue(true)
    assertExpirationMatchesOrgPoliciesMock.mockReturnValue(undefined)
    createRoleBindingForPrincipalMock.mockResolvedValue({ ok: true, data: { id: 'binding-1' } })
    createRoleBindingsForPrincipalBatchMock.mockResolvedValue({ ok: true, data: [{ id: 'binding-1' }] })
    replaceApiKeyGlobalPermissionsMock.mockResolvedValue(undefined)
    getPgExecutorMock.mockReturnValue(mockPgExecutor(async (sql) => {
      if (sql.includes('FROM public.orgs')) {
        return {
          rows: [{
            require_apikey_expiration: false,
            max_apikey_expiration_days: null,
          }],
        }
      }
      return {
        rows: [{
          id: 99,
          rbac_id: APIKEY_RBAC_ID,
          user_id: USER_ID,
          name: 'fast-key',
          key: null,
          key_hash: null,
          expires_at: null,
          created_at: null,
          updated_at: null,
        }],
      }
    }))
  })

  it('creates an org-scoped key without extra postgres pools or pre-transaction RBAC lookups', async () => {
    const { default: app } = await import('../backend/functions/_backend/public/apikey/post.ts')
    const bindings = [{
      role_name: 'org_admin',
      scope_type: 'org',
      org_id: ORG_ID,
    }]

    const response = await app.request(new Request('http://local/', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'fast-key',
        bindings,
      }),
    }))

    expect(response.status).toBe(200)
    expect(requireJwtMfaForPrivilegedActionMock).toHaveBeenCalledTimes(1)
    expect(getPgClientMock).toHaveBeenCalledTimes(1)
    expect(checkPermissionMock).not.toHaveBeenCalled()
    expect(assertExpirationMatchesOrgPoliciesMock).toHaveBeenCalledTimes(1)
    expect(assertExpirationMatchesOrgPoliciesMock).toHaveBeenCalledWith(
      expect.arrayContaining([expect.objectContaining({
        require_apikey_expiration: false,
        max_apikey_expiration_days: null,
      })]),
      null,
    )
    expect(assertApiKeyManagerCanAssignBindingsMock).toHaveBeenCalledTimes(1)
    expect(assertApiKeyManagerCanAssignBindingsMock).toHaveBeenCalledWith(
      expect.anything(),
      { authType: 'jwt', userId: USER_ID },
      bindings,
      expect.anything(),
    )
    expect(checkPermissionPgMock).toHaveBeenCalledTimes(1)
    expect(checkPermissionPgMock).toHaveBeenCalledWith(
      expect.anything(),
      'org.manage_apikeys',
      { orgId: ORG_ID },
      expect.anything(),
      USER_ID,
      null,
    )
    expect(createRoleBindingsForPrincipalBatchMock).toHaveBeenCalledWith(
      expect.anything(),
      [expect.objectContaining({
        principal_type: 'apikey',
        principal_id: APIKEY_RBAC_ID,
        role_name: 'org_admin',
        org_id: ORG_ID,
      })],
      USER_ID,
      'jwt',
      USER_ID,
      expect.objectContaining({
        skipOrgLock: true,
        skipPrincipalValidation: true,
      }),
    )
    expect(replaceApiKeyGlobalPermissionsMock).not.toHaveBeenCalled()
  })

  it('rejects whitespace-only API key names before opening Postgres', async () => {
    const { default: app } = await import('../backend/functions/_backend/public/apikey/post.ts')

    const response = await app.request(new Request('http://local/', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: '   ',
        bindings: [{
          role_name: 'org_admin',
          scope_type: 'org',
          org_id: ORG_ID,
        }],
      }),
    }))

    expect(response.status).toBe(400)
    expect(getPgClientMock).not.toHaveBeenCalled()
  })

  it('normalizes date-only expires_at to ISO-8601 UTC before calling Reylo insertApikey', async () => {
    const capturedParams: (readonly unknown[])[] = []
    getPgExecutorMock.mockReturnValue(mockPgExecutor(async (sql, params) => {
      if (sql.includes('FROM public.orgs')) {
        return {
          rows: [{
            require_apikey_expiration: false,
            max_apikey_expiration_days: null,
          }],
        }
      }
      if (sql.includes('INSERT INTO public.apikeys')) {
        capturedParams.push(params ?? [])
      }
      return {
        rows: [{
          id: 99,
          rbac_id: APIKEY_RBAC_ID,
          user_id: USER_ID,
          name: 'date-only-key',
          key: null,
          key_hash: null,
          expires_at: '2030-01-01T00:00:00.000Z',
          created_at: null,
          updated_at: null,
        }],
      }
    }))

    const { default: app } = await import('../backend/functions/_backend/public/apikey/post.ts')
    const response = await app.request(new Request('http://local/', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'date-only-key',
        expires_at: '2030-01-01',
        bindings: [{
          role_name: 'org_admin',
          scope_type: 'org',
          org_id: ORG_ID,
        }],
      }),
    }))

    expect(response.status).toBe(200)
    expect(capturedParams).toHaveLength(1)
    expect(capturedParams[0]).toContain('2030-01-01T00:00:00.000Z')
  })

  it('batches org billing on POST /apikey after authorizing bindings and keeps unauthorized callers at 403', async () => {
    const APP_UUID_1 = '00000000-0000-4000-8000-000000000444'
    const APP_UUID_2 = '00000000-0000-4000-8000-000000000445'
    const APP_ID_1 = 'com.example.unpaid-one'
    const APP_ID_2 = 'com.example.unpaid-two'
    stripeConfiguredMock.mockReturnValue(true)
    const appsHandler = async (sql: string) => {
      if (sql.includes('FROM public.apps')) {
        return {
          rows: [
            { id: APP_UUID_1, owner_org: ORG_ID, app_id: APP_ID_1 },
            { id: APP_UUID_2, owner_org: ORG_ID, app_id: APP_ID_2 },
          ],
        }
      }
      return { rows: [] }
    }
    getPgClientMock.mockReturnValue(mockPgClient(appsHandler))
    getPgExecutorMock.mockReturnValue(mockPgExecutor(appsHandler))
    checkPermissionPgMock.mockImplementation(async (_c: unknown, permission: string) => permission === 'app.manage_apikeys')
    const deniedRow = { org_id: ORG_ID }
    partitionOrgIdsByBillingMock.mockResolvedValueOnce({ active: [], denied: [deniedRow] })
    throwOrgBillingRequiredMock.mockRejectedValueOnce(new HTTPException(402, {
      message: 'Payment required',
      cause: { error: 'payment_required', moreInfo: { org_id: ORG_ID } },
    }))
    const { default: app } = await import('../backend/functions/_backend/public/apikey/post.ts')
    const denied = await app.request(new Request('http://local/', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'app-key',
        bindings: [
          { role_name: 'app_viewer', scope_type: 'app', org_id: ORG_ID, app_id: APP_UUID_1 },
          { role_name: 'app_viewer', scope_type: 'app', org_id: ORG_ID, app_id: APP_UUID_2 },
        ],
      }),
    }))
    expect(denied.status).toBe(402)
    expect(partitionOrgIdsByBillingMock).toHaveBeenCalledTimes(1)
    expect(partitionOrgIdsByBillingMock).toHaveBeenCalledWith(expect.anything(), [ORG_ID])
    expect(throwOrgBillingRequiredMock).toHaveBeenCalledWith(expect.anything(), deniedRow)
    expect(requireOrgBillingActiveMock).not.toHaveBeenCalled()

    partitionOrgIdsByBillingMock.mockClear()
    throwOrgBillingRequiredMock.mockClear()
    checkPermissionPgMock.mockResolvedValue(false)
    const forbidden = await app.request(new Request('http://local/', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        name: 'app-key',
        bindings: [{ role_name: 'app_viewer', scope_type: 'app', org_id: ORG_ID, app_id: APP_UUID_1 }],
      }),
    }))
    expect(forbidden.status).toBe(403)
    expect(partitionOrgIdsByBillingMock).not.toHaveBeenCalled()
    expect(throwOrgBillingRequiredMock).not.toHaveBeenCalled()
  })
})

describe('api key update authorization recheck', () => {
  beforeEach(() => {
    preflightScope = { current: [ORG_ID], bootstrap: [], created: [] }
    lockedScope = { current: [ORG_ID], bootstrap: [], created: [] }
    selectOwnedApiKeyByIdentifierMock.mockResolvedValue({
      data: {
        id: 41,
        rbac_id: APIKEY_RBAC_ID,
        expires_at: null,
        key: null,
        key_hash: null,
      },
      error: null,
    })
    parseApiKeyGlobalPermissionsMock.mockReturnValue(['org.create'])
    checkPermissionPgMock.mockResolvedValue(false)
    getPgExecutorMock.mockReturnValue(mockPgExecutor(async sql => ({ rows: renewalScopeRows(sql, lockedScope) ?? [] })))
  })

  it('rejects JWT updates when MFA assurance fails', async () => {
    requireJwtMfaForPrivilegedActionMock.mockRejectedValue(new HTTPException(403, {
      cause: { error: 'mfa_required' },
    }))

    const { default: app } = await import('../backend/functions/_backend/public/apikey/put.ts')

    const response = await app.request(new Request('http://local/', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        id: 41,
        global_permissions: ['org.create'],
      }),
    }))

    expect(response.status).toBe(403)
    expect(requireJwtMfaForPrivilegedActionMock).toHaveBeenCalledTimes(1)
    expect(checkPermissionMock).not.toHaveBeenCalled()
    expect(replaceApiKeyGlobalPermissionsMock).not.toHaveBeenCalled()
  })

  it('rejects a global-permissions-only update when the locked permission recheck loses access', async () => {
    const { default: app } = await import('../backend/functions/_backend/public/apikey/put.ts')

    const response = await app.request(new Request('http://local/', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        id: 41,
        global_permissions: ['org.create'],
      }),
    }))

    expect(response.status).toBe(403)
    expect(requireJwtMfaForPrivilegedActionMock).toHaveBeenCalledTimes(1)
    await expect(response.text()).resolves.toContain('Forbidden - Admin rights required')
    expect(checkPermissionMock).toHaveBeenCalledWith(expect.anything(), 'org.update_user_roles', { orgId: ORG_ID })
    expect(lockRbacOrgsMock).toHaveBeenCalledWith(expect.anything(), [ORG_ID])
    expect(checkPermissionPgMock).toHaveBeenCalledWith(
      expect.anything(),
      'org.update_user_roles',
      { orgId: ORG_ID },
      expect.anything(),
      USER_ID,
    )
    expect(assertCanKeepOrgCreateMock).not.toHaveBeenCalled()
    expect(replaceApiKeyGlobalPermissionsMock).not.toHaveBeenCalled()
  })

  it('runs the binding role guard before the update-role precheck', async () => {
    const { default: app } = await import('../backend/functions/_backend/public/apikey/put.ts')
    const bindings = [{
      role_name: 'app_preview',
      scope_type: 'app',
      org_id: ORG_ID,
      app_id: '00000000-0000-4000-8000-000000000444',
    }]

    const response = await app.request(new Request('http://local/', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        id: 41,
        bindings,
      }),
    }))

    expect(response.status).toBe(403)
    expect(requireJwtMfaForPrivilegedActionMock).toHaveBeenCalledTimes(1)
    expect(assertApiKeyManagerCanAssignBindingsMock).toHaveBeenCalledWith(
      expect.anything(),
      { authType: 'jwt', userId: USER_ID },
      bindings,
    )
    expect(checkPermissionMock).toHaveBeenCalledWith(
      expect.anything(),
      'org.update_user_roles',
      { orgId: ORG_ID },
    )
    expect(assertApiKeyManagerCanAssignBindingsMock.mock.invocationCallOrder[0])
      .toBeLessThan(checkPermissionMock.mock.invocationCallOrder[0])
  })

  it.each(['', '   '])('rejects empty or whitespace-only name %j on PUT /apikey', async (invalidName) => {
    const { default: app } = await import('../backend/functions/_backend/public/apikey/put.ts')

    const response = await app.request(new Request('http://local/', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        id: 41,
        name: invalidName,
      }),
    }))

    expect(response.status).toBe(400)
    expect(selectOwnedApiKeyByIdentifierMock).not.toHaveBeenCalled()
    expect(getPgClientMock).not.toHaveBeenCalled()
  })

  it('trims name on PUT /apikey and awaits closeClient in runServiceQuery', async () => {
    let closeResolved = false
    const queryMock = vi.fn(async () => ({
      rows: [{
        row: {
          created_at: '2026-01-01T00:00:00.000Z',
          expires_at: null,
          id: 41,
          key_hash: null,
          name: 'Renamed Key',
          rbac_id: APIKEY_RBAC_ID,
          updated_at: '2026-01-02T00:00:00.000Z',
          user_id: USER_ID,
        },
      }],
    }))
    getPgClientMock.mockResolvedValue({ query: queryMock })
    closeClientMock.mockImplementation(async () => {
      await new Promise(resolve => setTimeout(resolve, 10))
      closeResolved = true
    })
    parseApiKeyGlobalPermissionsMock.mockReturnValue(undefined)

    const { default: app } = await import('../backend/functions/_backend/public/apikey/put.ts')

    const response = await app.request(new Request('http://local/', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        id: 41,
        name: '  Renamed Key  ',
      }),
    }))

    expect(response.status).toBe(200)
    expect(closeResolved).toBe(true)
    expect(queryMock).toHaveBeenCalledWith(
      expect.stringContaining('UPDATE public.apikeys SET "name" = $3'),
      [41, USER_ID, 'Renamed Key'],
    )
  })

  it('normalizes date-only expires_at to ISO-8601 UTC on PUT /apikey with global_permissions', async () => {
    const capturedParams: (readonly unknown[])[] = []
    checkPermissionMock.mockResolvedValue(true)
    checkPermissionPgMock.mockResolvedValue(true)
    assertCanKeepOrgCreateMock.mockResolvedValue(undefined)
    replaceApiKeyGlobalPermissionsMock.mockResolvedValue(undefined)
    getPgExecutorMock.mockReturnValue(mockPgExecutor(async (sql, params) => {
      if (sql.includes('UPDATE public.apikeys')) {
        capturedParams.push(params ?? [])
        return { rows: [{ id: 41 }] }
      }
      return { rows: renewalScopeRows(sql, lockedScope) ?? [] }
    }))
    getPgClientMock.mockResolvedValue(mockPgClient(async () => ({
      rows: [{
        created_at: '2026-01-01T00:00:00.000Z',
        expires_at: '2030-01-01T00:00:00.000Z',
        id: 41,
        key_hash: null,
        name: 'Updated Key',
        rbac_id: APIKEY_RBAC_ID,
        updated_at: '2026-01-02T00:00:00.000Z',
        user_id: USER_ID,
      }],
    })))

    const { default: app } = await import('../backend/functions/_backend/public/apikey/put.ts')
    const response = await app.request(new Request('http://local/', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        id: 41,
        expires_at: '2030-01-01',
        global_permissions: ['org.create'],
      }),
    }))

    expect(response.status).toBe(200)
    expect(capturedParams).toHaveLength(1)
    expect(capturedParams[0]).toContain('2030-01-01T00:00:00.000Z')
  })

  it('checks live app and org billing on PUT /apikey without callerAuthorized and asserts 403 for unauthorized callers', async () => {
    const ADDED_ORG_ID = '00000000-0000-4000-8000-000000000555'
    const APP_UUID = '00000000-0000-4000-8000-000000000444'
    const APP_ID = 'com.example.unpaid'
    const ADDED_APP_UUID = '00000000-0000-4000-8000-000000000888'
    const ADDED_APP_ID = 'com.example.added-app'
    stripeConfiguredMock.mockReturnValue(true)
    getPgClientMock.mockReturnValue(mockPgClient(async (sql) => {
      if (sql.includes('FROM public.role_bindings'))
        return { rows: [{ id: '00000000-0000-4000-8000-000000000666', principal_type: 'apikey', principal_id: APIKEY_RBAC_ID, role_id: '00000000-0000-4000-8000-000000000777', scope_type: 'app', org_id: ORG_ID, app_id: APP_UUID, bundle_id: null, channel_id: null, granted_by: USER_ID, granted_at: '2026-01-01T00:00:00.000Z', expires_at: null, reason: null, is_direct: true, parent_binding_id: null }] }
      if (sql.includes('FROM public.apps')) {
        return {
          rows: [
            { id: APP_UUID, owner_org: ORG_ID, app_id: APP_ID },
            { id: ADDED_APP_UUID, owner_org: ADDED_ORG_ID, app_id: ADDED_APP_ID },
          ],
        }
      }
      return { rows: [] }
    }))
    requireOrgsBillingActiveMock.mockRejectedValueOnce(new HTTPException(402, {
      message: 'Payment required',
      cause: { error: 'payment_required', moreInfo: { org_id: ORG_ID } },
    }))
    const { default: app } = await import('../backend/functions/_backend/public/apikey/put.ts')
    const denied = await app.request(new Request('http://local/', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: 41, name: 'Renamed' }),
    }))
    expect(denied.status).toBe(402)
    expect(requireOrgBillingActiveMock).not.toHaveBeenCalled()
    expect(requireOrgsBillingActiveMock).toHaveBeenCalledTimes(1)
    expect(requireOrgsBillingActiveMock).toHaveBeenCalledWith(
      expect.anything(),
      [ORG_ID],
      USER_ID,
      { appTargets: [{ appId: APP_ID, orgId: ORG_ID }] },
    )

    requireOrgBillingActiveMock.mockReset()
    requireOrgBillingActiveMock.mockResolvedValue(undefined)
    requireOrgsBillingActiveMock.mockReset()
    requireOrgsBillingActiveMock.mockResolvedValue(undefined)
    checkPermissionMock.mockResolvedValue(false)
    const forbidden = await app.request(new Request('http://local/', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        id: 41,
        bindings: [
          { role_name: 'org_admin', scope_type: 'org', org_id: ORG_ID },
          { role_name: 'org_admin', scope_type: 'org', org_id: ADDED_ORG_ID },
          { role_name: 'app_admin', scope_type: 'app', org_id: ADDED_ORG_ID.replaceAll('-', ''), app_id: ADDED_APP_UUID.replaceAll('-', '') },
        ],
      }),
    }))
    expect(forbidden.status).toBe(403)
    expect(requireOrgBillingActiveMock).not.toHaveBeenCalled()
    expect(requireOrgsBillingActiveMock).toHaveBeenCalledTimes(1)
    expect(requireOrgsBillingActiveMock).toHaveBeenCalledWith(
      expect.anything(),
      [ORG_ID, ADDED_ORG_ID],
      USER_ID,
      {
        appTargets: [
          { appId: APP_ID, orgId: ORG_ID },
          { appId: ADDED_APP_ID, orgId: ADDED_ORG_ID },
        ],
      },
    )
  })

  it('batches 100 app-scoped bindings into one requireOrgsBillingActive call and skips missing or ownerless apps', async () => {
    stripeConfiguredMock.mockReturnValue(true)
    parseApiKeyGlobalPermissionsMock.mockReturnValue(undefined)
    const MISSING_APP_UUID = '00000000-0000-4000-8000-000000009991'
    const OWNERLESS_APP_UUID = '00000000-0000-4000-8000-000000009992'
    const MISMATCHED_APP_UUID = '00000000-0000-4000-8000-000000009993'
    const OTHER_ORG_ID = '00000000-0000-4000-8000-000000009999'

    const appRows: Array<{ id: string, owner_org: string | null, app_id: string }> = []
    const roleBindingRows: Record<string, unknown>[] = []
    const orgIds: string[] = []
    const expectedAppTargets: Array<{ appId: string, orgId: string }> = []

    for (let i = 1; i <= 100; i++) {
      const orgId = `00000000-0000-4000-8001-${String(i).padStart(12, '0')}`
      const appUuid = `00000000-0000-4000-8002-${String(i).padStart(12, '0')}`
      const appId = `com.example.batch-${i}`
      orgIds.push(orgId)
      appRows.push({ id: appUuid, owner_org: orgId, app_id: appId })
      expectedAppTargets.push({ appId, orgId })
      roleBindingRows.push({
        id: `00000000-0000-4000-8003-${String(i).padStart(12, '0')}`,
        principal_type: 'apikey',
        principal_id: APIKEY_RBAC_ID,
        role_id: '00000000-0000-4000-8000-000000000777',
        scope_type: 'app',
        org_id: orgId,
        app_id: appUuid,
        bundle_id: null,
        channel_id: null,
        granted_by: USER_ID,
        granted_at: '2026-01-01T00:00:00.000Z',
        expires_at: null,
        reason: null,
        is_direct: true,
        parent_binding_id: null,
      })
    }

    // Add bindings pointing to an unknown app, an app without owner_org, and a cross-org mismatched app.
    for (const badAppUuid of [MISSING_APP_UUID, OWNERLESS_APP_UUID, MISMATCHED_APP_UUID]) {
      roleBindingRows.push({
        id: badAppUuid,
        principal_type: 'apikey',
        principal_id: APIKEY_RBAC_ID,
        role_id: '00000000-0000-4000-8000-000000000777',
        scope_type: 'app',
        org_id: ORG_ID,
        app_id: badAppUuid,
        bundle_id: null,
        channel_id: null,
        granted_by: USER_ID,
        granted_at: '2026-01-01T00:00:00.000Z',
        expires_at: null,
        reason: null,
        is_direct: true,
        parent_binding_id: null,
      })
    }
    appRows.push(
      { id: OWNERLESS_APP_UUID, owner_org: null, app_id: 'com.example.ownerless' },
      { id: MISMATCHED_APP_UUID, owner_org: OTHER_ORG_ID, app_id: 'com.example.mismatched' },
    )

    preflightScope = { ...preflightScope, current: [...orgIds, ORG_ID] }
    getPgClientMock.mockReturnValue(mockPgClient(async (sql) => {
      if (sql.includes('FROM public.role_bindings'))
        return { rows: roleBindingRows }
      if (sql.includes('FROM public.apps'))
        return { rows: appRows }
      if (sql.includes('UPDATE public.apikeys')) {
        return {
          rows: [{
            row: {
              created_at: '2026-01-01T00:00:00.000Z',
              expires_at: null,
              id: 41,
              key_hash: null,
              name: 'Batch Key',
              rbac_id: APIKEY_RBAC_ID,
              updated_at: '2026-01-02T00:00:00.000Z',
              user_id: USER_ID,
            },
          }],
        }
      }
      return { rows: [] }
    }))

    const { default: app } = await import('../backend/functions/_backend/public/apikey/put.ts')
    const response = await app.request(new Request('http://local/', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: 41, name: 'Batch Key' }),
    }))

    expect(response.status).toBe(200)
    expect(requireOrgBillingActiveMock).not.toHaveBeenCalled()
    expect(requireOrgsBillingActiveMock).toHaveBeenCalledTimes(1)
    expect(requireOrgsBillingActiveMock).toHaveBeenCalledWith(
      expect.anything(),
      [...orgIds, ORG_ID],
      USER_ID,
      { appTargets: expectedAppTargets },
    )
  })
})

describe('api key renewal scope', () => {
  const BOOTSTRAP_ORG_ID = '00000000-0000-4000-8000-000000000a01'
  const CREATED_ORG_ID = '00000000-0000-4000-8000-000000000a02'
  const LATE_ORG_ID = '00000000-0000-4000-8000-000000000a03'
  const EXPIRES_AT = '2030-01-01T00:00:00.000Z'
  const APIKEY_AUTH = { authType: 'apikey', userId: USER_ID, apikey: { id: 7, key: 'manager-key' } }
  let events: string[]
  let writes: string[]

  const denyOrg = (orgId: string) => async (_c: unknown, _permission: string, scope: { orgId?: string }) => scope.orgId !== orgId

  async function put(body: Record<string, unknown>) {
    const { default: app } = await import('../backend/functions/_backend/public/apikey/put.ts')
    return await app.request(new Request('http://local/', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: 41, ...body }),
    }))
  }

  beforeEach(() => {
    events = []
    writes = []
    // The bootstrap binding already expired, so it is not a current binding.
    preflightScope = { current: [ORG_ID], bootstrap: [BOOTSTRAP_ORG_ID], created: [BOOTSTRAP_ORG_ID, CREATED_ORG_ID] }
    lockedScope = structuredClone(preflightScope)
    selectOwnedApiKeyByIdentifierMock.mockResolvedValue({
      data: { id: 41, rbac_id: APIKEY_RBAC_ID, expires_at: null, key: null, key_hash: null },
      error: null,
    })
    parseApiKeyGlobalPermissionsMock.mockImplementation((value: unknown) => value)
    checkPermissionPgMock.mockResolvedValue(true)
    ensureApiKeyCanManageTargetOrgIdsMock.mockResolvedValue(undefined)
    assertExpirationMatchesOrgPoliciesMock.mockReturnValue(undefined)
    assertCanKeepOrgCreateMock.mockResolvedValue(undefined)
    replaceApiKeyGlobalPermissionsMock.mockResolvedValue(undefined)
    lockRbacApikeyPrincipalMock.mockImplementation(async () => { events.push('lock principal') })
    lockRbacOrgsMock.mockImplementation(async () => { events.push('lock orgs') })
    const query = async (sql: string) => {
      const scopeRows = renewalScopeRows(sql, lockedScope)
      if (scopeRows) {
        events.push('read scope')
        return { rows: scopeRows }
      }
      if (sql.includes('FROM public.orgs'))
        return { rows: [{ require_apikey_expiration: false, max_apikey_expiration_days: null }] }
      if (sql.includes('FOR UPDATE'))
        return { rows: [{ expires_at: null }] }
      if (sql.includes('UPDATE public.apikeys')) {
        events.push('write')
        writes.push(sql)
        if (!sql.includes('RETURNING *') && !sql.includes('key_hash'))
          return { rows: [{ id: 41 }] }
      }
      return {
        rows: [{
          id: 41,
          created_at: '2026-01-01T00:00:00.000Z',
          updated_at: '2026-01-02T00:00:00.000Z',
          user_id: USER_ID,
          key: null,
          key_hash: null,
          name: 'Key',
          rbac_id: APIKEY_RBAC_ID,
          expires_at: EXPIRES_AT,
        }],
      }
    }
    getPgClientMock.mockResolvedValue(mockPgClient(query))
    getPgExecutorMock.mockReturnValue(mockPgExecutor(query))
  })

  function expectLockOrder() {
    expect(events[0]).toBe('lock principal')
    expect(events.lastIndexOf('read scope')).toBeLessThan(events.indexOf('lock orgs'))
    expect(events.indexOf('lock orgs')).toBeLessThan(events.indexOf('write'))
  }

  it('lets a JWT caller renew a key and locks the principal, then the orgs', async () => {
    const response = await put({ expires_at: EXPIRES_AT })

    expect(response.status).toBe(200)
    expect(writes).toHaveLength(1)
    expectLockOrder()
    expect(lockRbacApikeyPrincipalMock).toHaveBeenCalledWith(expect.anything(), { rbacId: APIKEY_RBAC_ID })
    expect(lockRbacOrgsMock).toHaveBeenCalledWith(expect.anything(), [ORG_ID, BOOTSTRAP_ORG_ID, CREATED_ORG_ID])
    expect(checkPermissionPgMock.mock.calls.map(call => [call[1], call[2]])).toEqual([
      ['org.update_user_roles', { orgId: BOOTSTRAP_ORG_ID }],
    ])
  })

  it('refuses a JWT renewal without role rights in an expired bootstrap org', async () => {
    checkPermissionMock.mockImplementation(denyOrg(BOOTSTRAP_ORG_ID))

    const response = await put({ expires_at: EXPIRES_AT })

    expect(response.status).toBe(403)
    expect(writes).toEqual([])
  })

  it('refuses a JWT renewal for a bootstrap org that appears before the principal lock', async () => {
    lockedScope.bootstrap.push(LATE_ORG_ID)
    checkPermissionPgMock.mockImplementation(denyOrg(LATE_ORG_ID))

    const response = await put({ expires_at: EXPIRES_AT })

    expect(response.status).toBe(403)
    expect(checkPermissionMock).not.toHaveBeenCalledWith(expect.anything(), expect.anything(), { orgId: LATE_ORG_ID })
    expect(lockRbacOrgsMock).toHaveBeenCalledWith(expect.anything(), expect.arrayContaining([LATE_ORG_ID]))
    expect(writes).toEqual([])
  })

  it('lets an API-key caller renew a key it manages in every renewed org', async () => {
    requireApiKeyManagementAuthMock.mockReturnValue(APIKEY_AUTH)

    const response = await put({ expires_at: EXPIRES_AT })

    expect(response.status).toBe(200)
    expect(writes).toHaveLength(1)
    expectLockOrder()
    expect(ensureApiKeyCanManageTargetOrgIdsMock.mock.calls[0][3]).toEqual([ORG_ID, BOOTSTRAP_ORG_ID])
    expect(checkPermissionPgMock.mock.calls.map(call => [call[1], call[2]])).toEqual([
      ['org.manage_apikeys', { orgId: ORG_ID }],
      ['org.manage_apikeys', { orgId: BOOTSTRAP_ORG_ID }],
    ])
  })

  it('refuses an API-key renewal when it cannot manage an expired bootstrap org', async () => {
    requireApiKeyManagementAuthMock.mockReturnValue(APIKEY_AUTH)
    checkPermissionPgMock.mockImplementation(denyOrg(BOOTSTRAP_ORG_ID))

    const response = await put({ expires_at: EXPIRES_AT })

    expect(response.status).toBe(401)
    expect(writes).toEqual([])
  })

  it('refuses an API-key renewal when the locked key has no binding left', async () => {
    requireApiKeyManagementAuthMock.mockReturnValue(APIKEY_AUTH)
    lockedScope = { current: [], bootstrap: [], created: [] }

    const response = await put({ expires_at: EXPIRES_AT })

    expect(response.status).toBe(401)
    expect(writes).toEqual([])
  })

  it.each([
    ['allows', true, 200],
    ['refuses', false, 403],
  ])('%s regenerating a key with an expired bootstrap binding when role rights are %s', async (_label, allowed, status) => {
    if (!allowed)
      checkPermissionMock.mockImplementation(denyOrg(BOOTSTRAP_ORG_ID))

    const response = await put({ regenerate: true })

    expect(response.status).toBe(status)
    expect(checkPermissionMock).toHaveBeenCalledWith(expect.anything(), 'org.update_user_roles', { orgId: BOOTSTRAP_ORG_ID })
    expect(writes).toHaveLength(allowed ? 1 : 0)
  })

  it('locks and rechecks current and bootstrap orgs when expires_at and global_permissions change together', async () => {
    const response = await put({ expires_at: EXPIRES_AT, global_permissions: ['org.create'] })

    expect(response.status).toBe(200)
    expectLockOrder()
    expect(lockRbacOrgsMock).toHaveBeenCalledWith(expect.anything(), [ORG_ID, BOOTSTRAP_ORG_ID])
    expect(checkPermissionPgMock.mock.calls.map(call => call[2])).toEqual([{ orgId: ORG_ID }, { orgId: BOOTSTRAP_ORG_ID }])
    expect(replaceApiKeyGlobalPermissionsMock).toHaveBeenCalledTimes(1)
  })

  it('refuses the combined update when the locked recheck loses a bootstrap org', async () => {
    checkPermissionPgMock.mockImplementation(denyOrg(BOOTSTRAP_ORG_ID))

    const response = await put({ expires_at: EXPIRES_AT, global_permissions: ['org.create'] })

    expect(response.status).toBe(403)
    expect(writes).toEqual([])
    expect(replaceApiKeyGlobalPermissionsMock).not.toHaveBeenCalled()
  })

  it.each([
    ['expires_at', {}],
    ['expires_at and global_permissions', { global_permissions: ['org.create'] }],
  ])('checks the org expiry policies again under the locks when %s changes', async (_label, extra) => {
    // The policy got stricter after the check that runs before the transaction.
    assertExpirationMatchesOrgPoliciesMock.mockImplementation(() => {
      if (events.includes('lock orgs'))
        throw new HTTPException(400, { message: 'expiration_exceeds_max' })
    })

    const response = await put({ expires_at: EXPIRES_AT, ...extra })

    expect(events).toContain('lock orgs')
    expect(response.status).toBe(400)
    expect(writes).toEqual([])
  })

  it('keeps a permissions-only update on the current orgs', async () => {
    const response = await put({ global_permissions: ['org.create'] })

    expect(response.status).toBe(200)
    expect(lockRbacOrgsMock).toHaveBeenCalledWith(expect.anything(), [ORG_ID])
  })

  it('locks the principal before the orgs when bindings and expires_at are replaced', async () => {
    createRoleBindingForPrincipalMock.mockResolvedValue({ ok: true, data: { id: 'binding-1' } })

    const response = await put({ expires_at: EXPIRES_AT, bindings: [{ role_name: 'org_admin', scope_type: 'org', org_id: CREATED_ORG_ID }] })

    expect(response.status).toBe(200)
    expectLockOrder()
    expect(lockRbacOrgsMock).toHaveBeenCalledWith(expect.anything(), [ORG_ID, BOOTSTRAP_ORG_ID, CREATED_ORG_ID])
  })
})
