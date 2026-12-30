import type { Mock } from 'vitest'
import type { Database } from '../backend/functions/_backend/utils/supabase.types.ts'
import { HTTPException } from 'hono/http-exception'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { DRIZZLE_CONNECTION_SYMBOL, encodeMockQueryResult } from './support/reylo-mock-client.ts'

const ORG_ID = '00000000-0000-4000-8000-000000000123'
const USER_ID = '00000000-0000-4000-8000-000000000101'

const {
  checkPermissionMock,
  supabaseClientMock,
  supabaseApikeyMock,
  apikeyHasOrgRightWithPolicyMock,
  supabaseAdminMock,
  updateCustomerOrganizationNameMock,
  getStripeCustomerNameMock,
  isDeterministicStripeCustomerUpdateErrorMock,
  getPgClientMock,
  closeClientMock,
} = vi.hoisted(() => ({
  checkPermissionMock: vi.fn(),
  supabaseClientMock: vi.fn(),
  supabaseApikeyMock: vi.fn(),
  apikeyHasOrgRightWithPolicyMock: vi.fn(),
  supabaseAdminMock: vi.fn(),
  updateCustomerOrganizationNameMock: vi.fn(),
  getStripeCustomerNameMock: vi.fn(),
  isDeterministicStripeCustomerUpdateErrorMock: vi.fn(),
  getPgClientMock: vi.fn(),
  closeClientMock: vi.fn(),
}))

vi.mock('../backend/functions/_backend/utils/rbac.ts', () => ({
  checkPermission: (...args: unknown[]) => checkPermissionMock(...args),
}))

vi.mock('../backend/functions/_backend/utils/stripe.ts', () => ({
  updateCustomerOrganizationName: (...args: unknown[]) => updateCustomerOrganizationNameMock(...args),
  getStripeCustomerName: (...args: unknown[]) => getStripeCustomerNameMock(...args),
  isDeterministicStripeCustomerUpdateError: (...args: unknown[]) => isDeterministicStripeCustomerUpdateErrorMock(...args),
}))

vi.mock('../backend/functions/_backend/utils/supabase.ts', () => ({
  supabaseClient: (...args: unknown[]) => supabaseClientMock(...args),
  supabaseApikey: (...args: unknown[]) => supabaseApikeyMock(...args),
  apikeyHasOrgRightWithPolicy: (...args: unknown[]) => apikeyHasOrgRightWithPolicyMock(...args),
  supabaseAdmin: (...args: unknown[]) => supabaseAdminMock(...args),
}))

vi.mock('../backend/functions/_backend/utils/pg.ts', async () => ({
  ...(await import('./helpers/pg-checkout-release-mocks.ts')),
  getPgClient: (...args: unknown[]) => getPgClientMock(...args),
  closeClient: (...args: unknown[]) => closeClientMock(...args),
}))

const { put } = await import('../backend/functions/_backend/public/organization/put.ts')
type OrgRow = Database['public']['Tables']['orgs']['Row']

function createContext(options?: {
  auth?: {
    userId: string
    authType: 'apikey' | 'jwt'
    apikey: Database['public']['Tables']['apikeys']['Row'] | null
    jwt: string | null
  }
  capgkey?: string
}) {
  return {
    get: (key: string) => {
      if (key === 'auth') {
        return options?.auth ?? {
          userId: USER_ID,
          authType: 'jwt',
          apikey: null,
          jwt: 'jwt-token',
          claims: { sub: USER_ID, role: 'authenticated', aal: 'aal2', amr: [{ method: 'totp' }] },
        }
      }
      if (key === 'capgkey')
        return options?.capgkey
      return undefined
    },
    json: (data: unknown, status = 200) => new Response(JSON.stringify(data), {
      status,
      headers: { 'Content-Type': 'application/json' },
    }),
  } as any
}

function createOrgRow(overrides: Partial<OrgRow> = {}): OrgRow {
  // The optional key lets this compile against the committed types and the production-generated
  // ones, which have the column. Without it the schema sync defers: its types don't compile.
  const baseOrgRow: OrgRow & { default_channels_enabled?: boolean } = {
    created_at: null,
    default_channels_enabled: false,
    created_by: USER_ID,
    created_via_apikey_rbac_id: null,
    customer_id: 'cus_123',
    email_preferences: {},
    enforce_encrypted_bundles: false,
    enforce_hashed_api_keys: false,
    enforcing_2fa: false,
    auto_top_up_enabled: false,
    auto_top_up_last_attempt_at: null,
    auto_top_up_threshold: 10,
    auto_top_up_monthly_limit: 0,
    has_usage_credits: false,
    id: ORG_ID,
    last_stats_updated_at: null,
    logo: null,
    management_email: 'billing@capgo.app',
    max_apikey_expiration_days: null,
    name: 'Old Name',
    onboarding: { intent: 'unknown' },
    password_policy_config: null,
    require_apikey_expiration: false,
    required_encryption_key: null,
    stats_refresh_requested_at: null,
    stats_updated_at: null,
    signup_plugin: null,
    support_channel_set_at: null,
    support_channel_type: null,
    support_channel_url: null,
    updated_at: null,
    website: 'https://old.example',
  }

  return {
    ...baseOrgRow,
    ...overrides,
  }
}

const pendingOrganizationSelects: Array<{
  data: OrgRow
  maybeSingle: () => Promise<{ data: OrgRow | null, error: { message: string } | null }>
}> = []

function createOrgSelectBuilder(data: OrgRow) {
  const builder = {
    data,
    select: vi.fn().mockReturnThis(),
    eq: vi.fn().mockReturnThis(),
    is: vi.fn().mockReturnThis(),
    single: vi.fn().mockResolvedValue({ data, error: null }),
    maybeSingle: vi.fn().mockResolvedValue({ data, error: null }),
  }
  pendingOrganizationSelects.push(builder)
  return builder
}

interface OrganizationUpdateBuilder {
  data: Partial<OrgRow> | null
  error: { message: string } | null
  update: Mock<(fields: Record<string, unknown>) => OrganizationUpdateBuilder>
  eq: Mock<(field: string, value: unknown) => OrganizationUpdateBuilder>
  is: Mock<(field: string, value: unknown) => OrganizationUpdateBuilder>
  select: Mock<() => OrganizationUpdateBuilder>
  maybeSingle: Mock<() => Promise<{ data: Partial<OrgRow> | null, error: { message: string } | null }>>
}

const pendingOrganizationUpdates: OrganizationUpdateBuilder[] = []
let organizationUpdateQueryMock: ReturnType<typeof vi.fn>

function createOrgUpdateBuilder(data: Partial<OrgRow> | null, error: { message: string } | null = null) {
  const builder: OrganizationUpdateBuilder = {
    data,
    error,
    update: vi.fn().mockReturnThis(),
    eq: vi.fn().mockReturnThis(),
    is: vi.fn().mockReturnThis(),
    select: vi.fn().mockReturnThis(),
    maybeSingle: vi.fn().mockResolvedValue({ data, error }),
  }
  pendingOrganizationUpdates.push(builder)
  return builder
}

function recordDirectOrganizationUpdate(builder: OrganizationUpdateBuilder, text: string, params: unknown[] = []) {
  const assignmentText = text.match(/^UPDATE public\.orgs SET (.+) WHERE /)?.[1]
  if (assignmentText) {
    const updateFields = Object.fromEntries(assignmentText.split(', ').map((assignment) => {
      const [, field, parameter] = assignment.match(/^(\w+) = \$(\d+)$/) ?? []
      return [field, params[Number(parameter) - 1]]
    }))
    builder.update(updateFields)
  }

  for (const match of text.matchAll(/(?:^| AND )(\w+) = \$(\d+)/g)) {
    const [, field, parameter] = match
    if (field !== 'id')
      builder.eq(field, params[Number(parameter) - 1])
  }
}

function mockOrganizationUpdates() {
  const query = vi.fn(async (text: string, params?: unknown[], options?: { mode?: 'buffer' | 'object' }) => {
    const respond = (result: { rows: Record<string, unknown>[] }) => encodeMockQueryResult(result, options as any)
    if (text.includes('set_config')) {
      return respond({ rows: [{ ok: '' }] })
    }
    if (text.includes('strip_html')) {
      const raw = String(params?.[0] ?? '')
      // Fixture map only — avoid regex "sanitization" that CodeQL flags.
      const fixtures: Record<string, string> = {
        '  <b>New Name</b>  ': '  New Name  ',
        'New Name': 'New Name',
        '<b></b>': '',
      }
      return respond({ rows: [{ strip_html: fixtures[raw] ?? raw }] })
    }
    if (/^select\b/i.test(text) && text.includes('FROM public.orgs')) {
      const builder = pendingOrganizationSelects.shift()
      if (!builder)
        return respond({ rows: [] })
      const { data, error } = await builder.maybeSingle()
      if (error)
        throw new Error(error.message)
      return respond({ rows: data ? [data as Record<string, unknown>] : [] })
    }
    if (text.startsWith('UPDATE public.orgs')) {
      const builder = pendingOrganizationUpdates.shift()
      if (!builder)
        return respond({ rows: [] })
      recordDirectOrganizationUpdate(builder, text, params)
      const { data, error } = await builder.maybeSingle()
      if (error)
        throw new Error(error.message)
      return respond({ rows: data ? [data as Record<string, unknown>] : [] })
    }
    return respond({ rows: [] })
  })
  organizationUpdateQueryMock = query
  const client = {
    [DRIZZLE_CONNECTION_SYMBOL]: true,
    isPooled: false,
    query,
    release: vi.fn(),
  }
  const pool = {
    connect: vi.fn().mockResolvedValue(client),
  }
  getPgClientMock.mockReturnValue(pool)
  return { client, pool }
}

function getOrganizationUpdateCalls() {
  return organizationUpdateQueryMock.mock.calls.filter(([text]) => typeof text === 'string' && text.startsWith('UPDATE public.orgs'))
}

function createSupabaseClientStub(
  from: ReturnType<typeof vi.fn>,
  sanitizedName = 'New Name',
) {
  return {
    from,
    rpc: vi.fn().mockResolvedValue({ data: sanitizedName, error: null }),
  }
}

function mockJwtClient(...builders: unknown[]) {
  const from = vi.fn()
  for (const builder of builders)
    from.mockReturnValueOnce(builder)
  supabaseClientMock.mockReturnValue(createSupabaseClientStub(from))
}

function putRename(body: Record<string, unknown> = {}) {
  return put(createContext(), { orgId: ORG_ID, name: 'New Name', ...body }, undefined)
}

describe('organization put Stripe sync', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    pendingOrganizationUpdates.length = 0
    pendingOrganizationSelects.length = 0
    closeClientMock.mockResolvedValue(undefined)
    mockOrganizationUpdates()
    checkPermissionMock.mockResolvedValue(true)
    updateCustomerOrganizationNameMock.mockResolvedValue(undefined)
    getStripeCustomerNameMock.mockResolvedValue(undefined)
    isDeterministicStripeCustomerUpdateErrorMock.mockReturnValue(false)
    apikeyHasOrgRightWithPolicyMock.mockResolvedValue({ valid: true })
  })

  it('uses the raw request key for hashed API key org updates', async () => {
    const rawKey = 'ck_test_raw_hashed_org_update_key'
    const hashedApikey = {
      created_at: '2026-06-05T00:00:00Z',
      expires_at: null,
      id: 123,
      key: null,
      key_hash: 'stored-hash',
      name: 'hashed org update key',
      rbac_id: 'rbac-apikey-123',
      updated_at: null,
      user_id: USER_ID,
      check_apikey_hashed_key_enforcement: null,
    } satisfies Database['public']['Tables']['apikeys']['Row']
    const updateBuilder = createOrgUpdateBuilder(createOrgRow({
      enforce_hashed_api_keys: true,
    }))
    const rlsSupabase = createSupabaseClientStub(
      vi.fn().mockReturnValueOnce(updateBuilder),
    )

    supabaseApikeyMock.mockReturnValue(rlsSupabase)

    const response = await put(createContext({
      auth: {
        userId: USER_ID,
        authType: 'apikey',
        apikey: hashedApikey,
        jwt: null,
      },
      capgkey: rawKey,
    }), {
      orgId: ORG_ID,
      enforce_hashed_api_keys: true,
    }, hashedApikey)

    expect(response.status).toBe(200)
    expect(apikeyHasOrgRightWithPolicyMock).toHaveBeenCalledWith(expect.anything(), hashedApikey, ORG_ID, { kind: 'apikey', apikey: rawKey })
    expect(supabaseAdminMock).not.toHaveBeenCalled()
    expect(updateBuilder.update).toHaveBeenCalledWith({ enforce_hashed_api_keys: true })
  })

  it('updates the org row before syncing Stripe customer name', async () => {
    const selectBuilder = createOrgSelectBuilder(createOrgRow())
    const updateBuilder = createOrgUpdateBuilder({
      id: ORG_ID,
      name: 'New Name',
      customer_id: 'cus_123',
      logo: null,
    })

    mockJwtClient(selectBuilder, updateBuilder)

    const response = await put(createContext(), {
      orgId: ORG_ID,
      name: '  <b>New Name</b>  ',
    }, undefined)

    expect(response.status).toBe(200)
    expect(updateCustomerOrganizationNameMock).toHaveBeenCalledTimes(1)
    expect(updateCustomerOrganizationNameMock).toHaveBeenCalledWith(expect.anything(), 'cus_123', 'New Name')
    expect(updateBuilder.update).toHaveBeenCalledWith({ name: 'New Name' })
    expect(updateBuilder.eq).toHaveBeenCalledWith('name', 'Old Name')
    expect(updateBuilder.maybeSingle.mock.invocationCallOrder[0]).toBeLessThan(updateCustomerOrganizationNameMock.mock.invocationCallOrder[0])
    // One pg_rls applyRlsContext round trip: claims, sub, claim role, request.headers, then the role switch.
    const roleCallIndex = organizationUpdateQueryMock.mock.calls.findIndex(([text]) => typeof text === 'string' && text.includes('request.jwt.claims') && text.includes('set_config(\'role\''))
    expect(organizationUpdateQueryMock.mock.calls[roleCallIndex]?.[1]).toEqual([
      JSON.stringify({ sub: USER_ID, role: 'authenticated', aal: 'aal2', amr: [{ method: 'totp' }] }),
      USER_ID,
      'authenticated',
      '{}',
      'authenticated',
    ])
    const updateCallIndex = organizationUpdateQueryMock.mock.calls.findIndex(([text]) => typeof text === 'string' && text.startsWith('UPDATE public.orgs'))
    expect(roleCallIndex).toBeGreaterThanOrEqual(0)
    expect(roleCallIndex).toBeLessThan(updateCallIndex)
  })

  it('syncs Stripe using the committed customer id when it becomes available during the rename', async () => {
    const selectBuilder = createOrgSelectBuilder(createOrgRow({
      customer_id: 'pending_org-123',
    }))
    const updateBuilder = createOrgUpdateBuilder(createOrgRow({
      name: 'New Name',
    }))

    mockJwtClient(selectBuilder, updateBuilder)

    const response = await putRename()

    expect(response.status).toBe(200)
    expect(updateCustomerOrganizationNameMock).toHaveBeenCalledWith(expect.anything(), 'cus_123', 'New Name')
  })

  it('does not touch Stripe when a competing rename wins the database write', async () => {
    const selectBuilder = createOrgSelectBuilder(createOrgRow())
    const updateBuilder = createOrgUpdateBuilder(null)

    mockJwtClient(selectBuilder, updateBuilder)

    const error = await putRename().catch(caught => caught)

    expect(error).toBeInstanceOf(HTTPException)
    expect(updateCustomerOrganizationNameMock).not.toHaveBeenCalled()
    expect(error.cause.moreInfo).toMatchObject({
      error: 'org_name_changed',
      orgId: ORG_ID,
    })
  })

  it('does not touch Stripe when the database update fails before commit', async () => {
    const selectBuilder = createOrgSelectBuilder(createOrgRow())
    const updateBuilder = createOrgUpdateBuilder(null, { message: 'db write failed' })

    mockJwtClient(selectBuilder, updateBuilder)

    const error = await putRename().catch(caught => caught)

    expect(error).toBeInstanceOf(HTTPException)
    expect(updateCustomerOrganizationNameMock).not.toHaveBeenCalled()
    expect(error.cause.moreInfo).toMatchObject({
      error: 'db write failed',
    })
  })

  it('rolls the org row back when syncing Stripe fails', async () => {
    const selectBuilder = createOrgSelectBuilder(createOrgRow({
      website: 'https://old.example',
    }))
    const updateBuilder = createOrgUpdateBuilder({
      ...createOrgRow({
        name: 'New Name',
        updated_at: '2026-04-15T13:00:00Z',
        website: 'https://new.example',
      }),
    })
    const rollbackBuilder = createOrgUpdateBuilder(createOrgRow({
      website: 'https://old.example',
    }))

    mockJwtClient(selectBuilder, updateBuilder, rollbackBuilder)

    updateCustomerOrganizationNameMock
      .mockRejectedValueOnce(new Error('Stripe update failed'))
    getStripeCustomerNameMock.mockResolvedValueOnce('Old Name')

    const error = await put(createContext(), {
      orgId: ORG_ID,
      name: 'New Name',
      website: 'https://new.example',
    }, undefined).catch(caught => caught)

    expect(error).toBeInstanceOf(HTTPException)
    expect(updateCustomerOrganizationNameMock).toHaveBeenCalledWith(expect.anything(), 'cus_123', 'New Name')
    expect(rollbackBuilder.update).toHaveBeenCalledWith({
      name: 'Old Name',
      website: 'https://old.example',
    })
    expect(rollbackBuilder.eq).toHaveBeenCalledWith('name', 'New Name')
    expect(rollbackBuilder.eq).toHaveBeenCalledWith('website', 'https://new.example')
    expect(error.cause.moreInfo).toMatchObject({
      error: 'Stripe update failed',
    })
  })

  it('keeps the org row when Stripe already persisted the renamed customer name', async () => {
    const selectBuilder = createOrgSelectBuilder(createOrgRow())
    const updateBuilder = createOrgUpdateBuilder(createOrgRow({
      name: 'New Name',
      updated_at: '2026-04-15T13:00:00Z',
    }))

    mockJwtClient(selectBuilder, updateBuilder)

    updateCustomerOrganizationNameMock
      .mockRejectedValueOnce(new Error('connection reset'))
    getStripeCustomerNameMock.mockResolvedValueOnce('New Name')

    const response = await putRename()

    expect(response.status).toBe(200)
    expect(getStripeCustomerNameMock).toHaveBeenCalledWith(expect.anything(), 'cus_123')
    expect(getOrganizationUpdateCalls()).toHaveLength(1)
  })

  it('includes both errors when the database rollback fails after Stripe sync error', async () => {
    const selectBuilder = createOrgSelectBuilder(createOrgRow())
    const updateBuilder = createOrgUpdateBuilder({
      ...createOrgRow({
        name: 'New Name',
        updated_at: '2026-04-15T13:00:00Z',
      }),
    })
    const rollbackBuilder = createOrgUpdateBuilder(null, { message: 'rollback failed' })

    mockJwtClient(selectBuilder, updateBuilder, rollbackBuilder)

    updateCustomerOrganizationNameMock
      .mockRejectedValueOnce(new Error('Stripe update failed'))
    getStripeCustomerNameMock.mockResolvedValueOnce('Old Name')

    const error = await putRename().catch(caught => caught)

    expect(error).toBeInstanceOf(HTTPException)
    expect(error.cause.moreInfo).toMatchObject({
      error: 'Stripe update failed',
      rollbackError: 'rollback failed',
    })
  })

  it('does not roll back the org row when Stripe state is unknown after a transport failure', async () => {
    const selectBuilder = createOrgSelectBuilder(createOrgRow())
    const updateBuilder = createOrgUpdateBuilder(createOrgRow({
      name: 'New Name',
      updated_at: '2026-04-15T13:00:00Z',
    }))

    mockJwtClient(selectBuilder, updateBuilder)

    updateCustomerOrganizationNameMock
      .mockRejectedValueOnce(new Error('connection reset'))
    getStripeCustomerNameMock.mockResolvedValueOnce(undefined)
    isDeterministicStripeCustomerUpdateErrorMock.mockReturnValueOnce(false)

    const error = await putRename().catch(caught => caught)

    expect(error).toBeInstanceOf(HTTPException)
    expect(error.cause.moreInfo).toMatchObject({
      error: 'connection reset',
      stripeSyncState: 'unknown',
    })
    expect(getOrganizationUpdateCalls()).toHaveLength(1)
  })

  it('retries Stripe sync when the requested name already matches the committed org row', async () => {
    const selectBuilder = createOrgSelectBuilder(createOrgRow({
      name: 'New Name',
    }))
    const updateBuilder = createOrgUpdateBuilder(createOrgRow({
      name: 'New Name',
      updated_at: '2026-04-15T13:00:00Z',
    }))

    mockJwtClient(selectBuilder, updateBuilder)

    const response = await putRename()

    expect(response.status).toBe(200)
    expect(updateCustomerOrganizationNameMock).toHaveBeenCalledTimes(1)
    expect(updateCustomerOrganizationNameMock).toHaveBeenCalledWith(expect.anything(), 'cus_123', 'New Name')
  })

  it('rejects blank names after HTML stripping', async () => {
    const from = vi.fn()
    const rpc = vi.fn().mockResolvedValue({ data: '   ', error: null })

    supabaseClientMock.mockReturnValue({ from, rpc })

    const error = await put(createContext(), {
      orgId: ORG_ID,
      name: '<b></b>',
    }, undefined).catch(caught => caught)

    expect(error).toBeInstanceOf(HTTPException)
    expect(error.cause.moreInfo).toMatchObject({
      error: 'sanitized_name_empty',
    })
    expect(from).not.toHaveBeenCalled()
    expect(updateCustomerOrganizationNameMock).not.toHaveBeenCalled()
  })

  it('skips Stripe sync for pending customer ids', async () => {
    const selectBuilder = createOrgSelectBuilder(createOrgRow({
      customer_id: 'pending_org-123',
    }))
    const updateBuilder = createOrgUpdateBuilder({
      ...createOrgRow({
        name: 'New Name',
        customer_id: 'pending_org-123',
      }),
      id: ORG_ID,
      logo: null,
    })

    mockJwtClient(selectBuilder, updateBuilder)

    const response = await putRename()

    expect(response.status).toBe(200)
    expect(updateCustomerOrganizationNameMock).not.toHaveBeenCalled()
    expect(updateBuilder.update).toHaveBeenCalledWith({ name: 'New Name' })
  })
})
