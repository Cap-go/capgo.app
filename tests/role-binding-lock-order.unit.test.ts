import { beforeEach, describe, expect, it, vi } from 'vitest'
import { mockPgClient, mockPgExecutor } from './support/reylo-mock-client.ts'

const { checkPermissionPgMock, getPgClientMock, getPgExecutorMock } = vi.hoisted(() => ({
  checkPermissionPgMock: vi.fn(),
  getPgClientMock: vi.fn(),
  getPgExecutorMock: vi.fn(),
}))

const USER_ID = '00000000-0000-4000-8000-000000000222'
const ORG_ID = '00000000-0000-4000-8000-000000000111'
const PRINCIPAL_ID = '00000000-0000-4000-8000-000000000333'
const BINDING_ID = '00000000-0000-4000-8000-000000000444'

vi.mock('../backend/functions/_backend/utils/hono_middleware.ts', () => ({
  middlewareAuth: () => async (c: { set: (key: string, value: unknown) => void }, next: () => Promise<void>) => {
    c.set('auth', { authType: 'jwt', userId: USER_ID })
    await next()
  },
}))

vi.mock('../backend/functions/_backend/utils/jwt_mfa_assurance.ts', () => ({
  assertJwtMfaAssurance: vi.fn(async () => undefined),
}))

vi.mock('../backend/functions/_backend/utils/org_billing_gate.ts', async importOriginal => ({
  ...(await importOriginal<typeof import('../backend/functions/_backend/utils/org_billing_gate.ts')>()),
  orgBillingGate: () => async (_c: unknown, next: () => Promise<void>) => await next(),
}))

vi.mock('../backend/functions/_backend/utils/rbac.ts', async importOriginal => ({
  ...(await importOriginal<typeof import('../backend/functions/_backend/utils/rbac.ts')>()),
  checkPermissionPg: checkPermissionPgMock,
}))

vi.mock('../backend/functions/_backend/utils/pg.ts', async importOriginal => ({
  ...(await importOriginal<typeof import('../backend/functions/_backend/utils/pg.ts')>()),
  closeClient: vi.fn(async () => undefined),
  getPgClient: getPgClientMock,
  getPgExecutor: getPgExecutorMock,
}))

describe('role binding handlers lock order', () => {
  let locks: Array<[string, unknown]>
  let principalType: string

  beforeEach(() => {
    locks = []
    const query = async (sql: string, params?: readonly unknown[]) => {
      if (sql.includes('lock_rbac_apikey_principal')) {
        locks.push(['principal', params?.[0]])
        return { rows: [{ lock_rbac_apikey_principal: '' }] }
      }
      if (sql.includes('lock_rbac_orgs')) {
        locks.push(['org', params?.[0]])
        return { rows: [{ lock_rbac_orgs: '' }] }
      }
      if (sql.includes('FROM public.role_bindings'))
        return { rows: [{ id: BINDING_ID, principal_type: principalType, principal_id: PRINCIPAL_ID, role_id: '00000000-0000-4000-8000-000000000777', scope_type: 'org', org_id: ORG_ID, app_id: null, bundle_id: null, channel_id: null, granted_by: USER_ID, granted_at: '2026-01-01T00:00:00.000Z', expires_at: null, reason: null, is_direct: true, parent_binding_id: null }] }
      return { rows: [] }
    }
    getPgClientMock.mockResolvedValue(mockPgClient(query))
    getPgExecutorMock.mockReturnValue(mockPgExecutor(query))
    // Stop right after the locks: the order is all that matters here.
    checkPermissionPgMock.mockResolvedValue(false)
  })

  const requests: Array<[string, () => Request]> = [
    ['POST', () => new Request('http://local/', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ principal_type: principalType, principal_id: PRINCIPAL_ID, role_name: 'org_member', scope_type: 'org', org_id: ORG_ID }),
    })],
    ['PATCH', () => new Request(`http://local/${BINDING_ID}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ role_name: 'org_member' }),
    })],
    ['DELETE', () => new Request(`http://local/${BINDING_ID}`, { method: 'DELETE' })],
  ]

  it.each(requests)('%s locks an API-key principal before the org', async (_method, request) => {
    principalType = 'apikey'
    const { app } = await import('../backend/functions/_backend/private/role_bindings.ts')

    const response = await app.request(request())

    expect(response.status).toBe(403)
    expect(locks).toEqual([['principal', PRINCIPAL_ID], ['org', ORG_ID]])
  })

  it.each(requests)('%s locks only the org for a user principal', async (_method, request) => {
    principalType = 'user'
    const { app } = await import('../backend/functions/_backend/private/role_bindings.ts')

    const response = await app.request(request())

    expect(response.status).toBe(403)
    expect(locks).toEqual([['org', ORG_ID]])
  })
})
