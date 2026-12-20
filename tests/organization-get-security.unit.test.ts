import { beforeEach, describe, expect, it, vi } from 'vitest'
import { mockPgClient } from './support/reylo-mock-client.ts'

const mocks = vi.hoisted(() => ({
  checkPermission: vi.fn(),
  apikeyHasOrgRightWithPolicy: vi.fn(),
  createSignedImageUrl: vi.fn(),
  query: vi.fn(),
}))

vi.mock('../supabase/functions/_backend/utils/rbac.ts', () => ({
  checkPermission: (...args: unknown[]) => mocks.checkPermission(...args),
}))

vi.mock('../supabase/functions/_backend/utils/supabase.ts', () => ({
  apikeyHasOrgRightWithPolicy: (...args: unknown[]) => mocks.apikeyHasOrgRightWithPolicy(...args),
}))

vi.mock('../supabase/functions/_backend/utils/pg_rls.ts', () => ({
  apikeyPrincipal: (_c: unknown, apikey: string) => ({ kind: 'apikey', apikey }),
  withRlsContext: async (_c: unknown, _principal: unknown, run: (client: unknown) => unknown) =>
    run(mockPgClient((text, values) => mocks.query(text, values))),
}))

vi.mock('../supabase/functions/_backend/utils/storage.ts', () => ({
  createSignedImageUrl: (...args: unknown[]) => mocks.createSignedImageUrl(...args),
}))

const { get } = await import('../supabase/functions/_backend/public/organization/get.ts')

const orgRow = {
  id: '22222222-2222-4222-8222-222222222222',
  created_by: '11111111-1111-4111-8111-111111111111',
  created_at: '2026-01-01T00:00:00.000Z',
  updated_at: '2026-01-01T00:00:00.000Z',
  logo: null,
  name: 'Example Org',
  management_email: 'admin@example.com',
  customer_id: null,
  website: 'https://example.com',
  enforcing_2fa: true,
  password_policy_config: {
    enabled: true,
    min_length: 12,
    require_uppercase: true,
    require_number: true,
    require_special: false,
  },
  require_apikey_expiration: true,
  max_apikey_expiration_days: 90,
  enforce_hashed_api_keys: false,
}

function createContext() {
  return {
    json: (body: unknown) => Response.json(body),
  } as any
}

function mockOrgSelect(data: unknown) {
  mocks.query.mockResolvedValue({ rows: [data] })
}

describe('organization get security fields', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.checkPermission.mockResolvedValue(true)
    mocks.apikeyHasOrgRightWithPolicy.mockResolvedValue({ valid: true })
    mocks.createSignedImageUrl.mockImplementation(async (value: string) => value)
  })

  it('returns enforcing_2fa and API key policy fields for a single org', async () => {
    mockOrgSelect(orgRow)
    const response = await get(createContext(), { orgId: orgRow.id }, { key: 'test-key' } as any)
    expect(response.status).toBe(200)
    const body = await response.json() as Record<string, unknown>
    expect(body.enforcing_2fa).toBe(true)
    expect(body.require_apikey_expiration).toBe(true)
    expect(body.max_apikey_expiration_days).toBe(90)
    expect(body.enforce_hashed_api_keys).toBe(false)
    expect(body.password_policy_config).toEqual(orgRow.password_policy_config)
    expect(mocks.query).toHaveBeenCalledWith(expect.stringMatching(/SELECT \*\s+FROM public\.orgs\s+\) reylo_query where \(reylo_query\."id" = \$1\) limit \$2/), [orgRow.id, 1])
    expect(mocks.apikeyHasOrgRightWithPolicy).toHaveBeenCalledWith(expect.anything(), { key: 'test-key' }, orgRow.id, { kind: 'apikey', apikey: 'test-key' })
  })

  it('reports an org hidden by RLS as not found', async () => {
    mocks.query.mockResolvedValue({ rows: [] })
    await expect(get(createContext(), { orgId: orgRow.id }, { key: 'test-key' } as any)).rejects.toMatchObject({ status: 400 })
  })

  it('accepts a stored partial password policy', async () => {
    mockOrgSelect({ ...orgRow, password_policy_config: { enabled: true, min_length: 10 } })
    const response = await get(createContext(), { orgId: orgRow.id }, { key: 'test-key' } as any)
    expect(response.status).toBe(200)
    const body = await response.json() as Record<string, unknown>
    expect(body.password_policy_config).toEqual({ enabled: true, min_length: 10 })
  })
})
