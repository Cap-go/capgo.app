import { beforeEach, describe, expect, it, vi } from 'vitest'

const {
  createCustomerMock,
  getDefaultPlanMock,
  getStripeCustomerMock,
  supabaseAdminMock,
} = vi.hoisted(() => ({
  createCustomerMock: vi.fn(),
  getDefaultPlanMock: vi.fn(),
  getStripeCustomerMock: vi.fn(),
  supabaseAdminMock: vi.fn(),
}))

vi.mock('../supabase/functions/_backend/utils/stripe.ts', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../supabase/functions/_backend/utils/stripe.ts')>()
  return {
    ...actual,
    createCustomer: createCustomerMock,
  }
})

vi.mock('../supabase/functions/_backend/utils/supabase.ts', () => ({
  getDefaultPlan: getDefaultPlanMock,
  getStripeCustomer: getStripeCustomerMock,
}))

// The creator lookup goes through gotrueAdmin; serve it from the same fake client.
vi.mock('../supabase/functions/_backend/utils/gotrue_admin.ts', () => ({
  gotrueAdmin: () => supabaseAdminMock().auth.admin,
}))

// stripe_org now runs SQL directly; replay each statement against the supabase-js style mock
// below so the cases keep describing the same reads and writes.
function unwrap({ data, error }: { data?: unknown, error?: unknown }) {
  if (error)
    throw error
  return data
}

async function replayOnSupabaseMock(text: string, values: unknown[] = []) {
  const admin = supabaseAdminMock()
  if (text.includes('UPDATE public.orgs SET customer_id')) {
    const [orgId, customerId, observedCustomerId] = values
    const query = admin.from('orgs').update({ customer_id: customerId }).eq('id', orgId)
    const filtered = observedCustomerId == null ? query.is('customer_id', null) : query.eq('customer_id', observedCustomerId)
    const row = unwrap(await filtered.select('customer_id').maybeSingle())
    return { rows: row ? [row] : [] }
  }
  if (text.includes('FROM public.orgs'))
    return { rows: [unwrap(await admin.from('orgs').select('*').eq('id', values[0]).single())] }
  if (text.includes('INSERT INTO public.stripe_info')) {
    const [product_id, customer_id, trial_at, billing_account] = values
    unwrap(await admin.from('stripe_info').insert({ product_id, customer_id, trial_at, billing_account }))
    return { rows: [] }
  }
  if (text.includes('DELETE FROM public.stripe_info')) {
    unwrap(await admin.from('stripe_info').delete().eq('customer_id', values[0]))
    return { rows: [] }
  }
  if (text.includes('FROM public.plans')) {
    const row = unwrap(await admin.from('plans').select('*').or(`stripe_id.eq.${values[0]},stripe_id_us.eq.${values[0]}`).maybeSingle())
    return { rows: row ? [row] : [] }
  }
  throw new Error(`unexpected query ${text}`)
}

vi.mock('../supabase/functions/_backend/utils/pg_rls.ts', () => ({
  servicePrincipal: { kind: 'service' },
  withRlsContext: async (_c: unknown, _principal: unknown, run: (client: unknown) => Promise<unknown>) => run({ query: replayOnSupabaseMock }),
  queryJson: async (client: { query: typeof replayOnSupabaseMock }, text: string, values?: unknown[]) => (await client.query(text, values)).rows,
}))

const {
  createStripeCustomer,
  ensureOrgStripeCustomerId,
  finalizePendingStripeCustomer,
  isLocalStripeCustomerId,
  isPendingStripeCustomerId,
  isProvisionedStripeCustomerId,
  resolveTrialPlanNameForCustomer,
} = await import('../supabase/functions/_backend/utils/stripe_org.ts')

const ORG_ID = 'b0dfb856-7ed2-4420-bfca-64d67fe65a4e'
const USER_ID = 'a1bb59b7-34b3-4e06-a0f1-2cc696f043dc'
const PENDING_ID = `pending_${ORG_ID}`
const LOCAL_ID = `cus_local_${ORG_ID.replaceAll('-', '')}`
const CUSTOMER_ID = 'cus_example_customer'
const SOLO_PLAN = {
  name: 'Solo',
  stripe_id: 'prod_solo',
  stripe_id_us: 'prod_solo_us',
  price_m_id_us: 'price_solo_m_us',
  price_y_id_us: 'price_solo_y_us',
  credit_id_us: 'prod_credits_us',
}

function createContext() {
  return {
    get: (key: string) => key === 'requestId' ? 'stripe-org-customer-test' : undefined,
  } as any
}

function createOrg(customerId: string | null) {
  return {
    id: ORG_ID,
    created_by: USER_ID,
    customer_id: customerId,
    management_email: 'org-owner@example.com',
    name: 'Example Organization',
  } as any
}

function orgUpdateQuery(
  payload: { customer_id: string },
  orgUpdate: (payload: { customer_id: string }, filters: Record<string, unknown>) => Promise<{ data: unknown, error: unknown }>,
) {
  const filters: Record<string, unknown> = {}
  const thenable: any = {
    eq(col: string, val: unknown) {
      filters[col] = val
      return thenable
    },
    is(col: string, val: unknown) {
      filters[col] = val
      return thenable
    },
    select() {
      return thenable
    },
    maybeSingle: async () => await orgUpdate(payload, filters),
  }
  return thenable
}

function mockSupabase(options: {
  orgCustomerId: string | null
  createdAt?: string
  insertError?: { code?: string, message?: string } | null
  updateError?: { message?: string } | null
  deleteError?: { message?: string } | null
  appMetadata?: Record<string, unknown>
  userLookupError?: Error
  country?: string | null
}) {
  const orgState = { customer_id: options.orgCustomerId }
  const stripeInfoInsert = vi.fn(async () => ({ error: options.insertError ?? null }))
  const stripeInfoDeleteEq = vi.fn(async () => ({ error: options.deleteError ?? null }))
  const orgUpdate = vi.fn(async (payload: { customer_id: string }, filters: Record<string, unknown> = {}) => {
    if (options.updateError)
      return { data: null, error: options.updateError }
    if ('customer_id' in filters && orgState.customer_id !== filters.customer_id)
      return { data: null, error: null }
    orgState.customer_id = payload.customer_id
    return { data: createOrg(payload.customer_id), error: null }
  })

  supabaseAdminMock.mockImplementation(() => ({
    auth: {
      admin: {
        getUserById: async () => options.userLookupError
          ? { data: { user: null }, error: options.userLookupError }
          : { data: { user: { app_metadata: options.appMetadata ?? {} } }, error: null },
      },
    },
    from: (table: string) => {
      if (table === 'orgs') {
        return {
          select: () => ({
            eq: () => ({
              single: async () => ({
                data: { ...createOrg(orgState.customer_id), created_at: options.createdAt, creator_country: options.country ?? null },
                error: null,
              }),
            }),
          }),
          update: (payload: { customer_id: string }) => orgUpdateQuery(payload, orgUpdate),
        }
      }
      if (table === 'stripe_info') {
        return {
          insert: stripeInfoInsert,
          delete: () => ({
            eq: stripeInfoDeleteEq,
          }),
        }
      }
      if (table === 'plans') {
        const planQueryResult = {
          single: async () => ({ data: SOLO_PLAN, error: null }),
          maybeSingle: async () => ({ data: SOLO_PLAN, error: null }),
        }
        return {
          select: () => ({
            eq: () => planQueryResult,
            or: () => planQueryResult,
          }),
        }
      }
      throw new Error(`unexpected table ${table}`)
    },
  }))

  return { orgState, stripeInfoInsert, stripeInfoDeleteEq, orgUpdate }
}

describe('stripe org customer helpers', () => {
  it.concurrent('treats pending_ ids as unprovisioned', () => {
    expect(isPendingStripeCustomerId(PENDING_ID)).toBe(true)
    expect(isProvisionedStripeCustomerId(PENDING_ID)).toBe(false)
    expect(isProvisionedStripeCustomerId(CUSTOMER_ID)).toBe(true)
    expect(isProvisionedStripeCustomerId(null)).toBe(false)
  })

  it.concurrent('treats local fake ids as unprovisioned', () => {
    const intermediateLocalId = `cus_${ORG_ID.replaceAll('-', '')}`
    // Match the production generator this PR replaced:
    // `cus_${randomUUID().replaceAll('-', '').slice(0, 24)}`
    const legacy24HexLocalId = `cus_${crypto.randomUUID().replaceAll('-', '').slice(0, 24)}`
    expect(legacy24HexLocalId).toMatch(/^cus_[0-9a-f]{24}$/)
    expect(isLocalStripeCustomerId(LOCAL_ID)).toBe(true)
    expect(isProvisionedStripeCustomerId(LOCAL_ID)).toBe(false)
    expect(isLocalStripeCustomerId(intermediateLocalId)).toBe(true)
    expect(isProvisionedStripeCustomerId(intermediateLocalId)).toBe(false)
    expect(isLocalStripeCustomerId(legacy24HexLocalId)).toBe(true)
    expect(isProvisionedStripeCustomerId(legacy24HexLocalId)).toBe(false)
    expect(isLocalStripeCustomerId(CUSTOMER_ID)).toBe(false)
    expect(isProvisionedStripeCustomerId(CUSTOMER_ID)).toBe(true)
  })
})

describe('createStripeCustomer', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    getDefaultPlanMock.mockResolvedValue(SOLO_PLAN)
    getStripeCustomerMock.mockResolvedValue({
      product_id: SOLO_PLAN.stripe_id,
      billing_account: 'ee',
    })
    createCustomerMock.mockResolvedValue({ id: CUSTOMER_ID })
  })

  it('skips Stripe create when the org already has a real customer', async () => {
    mockSupabase({ orgCustomerId: CUSTOMER_ID })

    const planName = await createStripeCustomer(createContext(), createOrg(PENDING_ID))

    expect(planName).toBe('Solo')
    expect(createCustomerMock).not.toHaveBeenCalled()
  })

  it('gives direct-offer creators a zero-length trial', async () => {
    const { stripeInfoInsert } = mockSupabase({ orgCustomerId: LOCAL_ID, appMetadata: { offer: 'direct' } })
    const before = Date.now()

    await createStripeCustomer(createContext(), createOrg(LOCAL_ID))

    const inserted = (stripeInfoInsert.mock.calls[0] as unknown as [{ trial_at: string }])[0]
    const trialAt = Date.parse(inserted.trial_at)
    expect(trialAt).toBeGreaterThanOrEqual(before)
    expect(trialAt).toBeLessThanOrEqual(Date.now())
  })

  it.each(['direct', 'trial_card'])('preserves %s eligibility when pending provisioning is delayed by two days', async (offer) => {
    const createdAt = new Date(Date.now() - 48 * 60 * 60 * 1000).toISOString()
    const { stripeInfoInsert } = mockSupabase({ orgCustomerId: PENDING_ID, appMetadata: { offer }, createdAt })

    await createStripeCustomer(createContext(), createOrg(PENDING_ID))

    expect(stripeInfoInsert).toHaveBeenCalledWith(expect.objectContaining({ trial_at: createdAt }))
  })

  it('fails before creating a Stripe customer when the direct-offer lookup fails', async () => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      const { stripeInfoInsert } = mockSupabase({ orgCustomerId: LOCAL_ID, userLookupError: new Error('auth unavailable') })

      await expect(createStripeCustomer(createContext(), createOrg(LOCAL_ID))).rejects.toThrow('auth unavailable')

      expect(createCustomerMock).not.toHaveBeenCalled()
      expect(stripeInfoInsert).not.toHaveBeenCalled()
    }
    finally {
      consoleError.mockRestore()
    }
  })

  it('keeps the 15-day trial for creators without the direct offer', async () => {
    const { stripeInfoInsert } = mockSupabase({ orgCustomerId: LOCAL_ID, appMetadata: { offer: 'other' } })

    await createStripeCustomer(createContext(), createOrg(LOCAL_ID))

    const inserted = (stripeInfoInsert.mock.calls[0] as unknown as [{ trial_at: string }])[0]
    const days = (Date.parse(inserted.trial_at) - Date.now()) / (24 * 60 * 60 * 1000)
    expect(days).toBeGreaterThan(14.9)
    expect(days).toBeLessThan(15.1)
  })

  it('creates a real customer when the org only has a local fake id', async () => {
    const { orgUpdate } = mockSupabase({ orgCustomerId: LOCAL_ID })

    const planName = await createStripeCustomer(createContext(), createOrg(LOCAL_ID))

    expect(planName).toBe('Solo')
    expect(createCustomerMock).toHaveBeenCalledTimes(1)
    expect(createCustomerMock).toHaveBeenCalledWith(
      expect.anything(),
      expect.anything(),
      expect.anything(),
      expect.anything(),
      expect.anything(),
      'ee',
      null,
    )
    expect(orgUpdate).toHaveBeenCalledWith({ customer_id: CUSTOMER_ID }, expect.objectContaining({
      id: ORG_ID,
      customer_id: LOCAL_ID,
    }))
  })

  it.each(['ee', 'us'] as const)('uses the stored creator country for queued creation on %s', async (account) => {
    mockSupabase({ orgCustomerId: PENDING_ID, country: 'IN' })
    getStripeCustomerMock.mockResolvedValue({ product_id: 'prod_solo', billing_account: account })
    const context = createContext()
    context.req = { raw: { cf: { country: 'US' } } }
    await createStripeCustomer(context, createOrg(PENDING_ID))
    expect(createCustomerMock).toHaveBeenCalledWith(context, 'org-owner@example.com', USER_ID, ORG_ID, 'Example Organization', account, 'IN')
  })

  it('uses pending stripe_info billing_account when finalizing a pending org', async () => {
    getStripeCustomerMock.mockResolvedValue({
      product_id: 'prod_solo_us',
      billing_account: 'us',
    })
    const { stripeInfoInsert } = mockSupabase({ orgCustomerId: PENDING_ID })

    await createStripeCustomer(createContext(), createOrg(PENDING_ID))

    expect(createCustomerMock).toHaveBeenCalledWith(
      expect.anything(),
      expect.anything(),
      expect.anything(),
      expect.anything(),
      expect.anything(),
      'us',
      null,
    )
    expect(stripeInfoInsert).toHaveBeenCalledWith(expect.objectContaining({
      billing_account: 'us',
      product_id: SOLO_PLAN.stripe_id_us,
    }))
  })

  it('uses local stripe_info billing_account when replacing a fake customer id', async () => {
    getStripeCustomerMock.mockResolvedValue({
      product_id: 'prod_solo_us',
      billing_account: 'us',
    })
    mockSupabase({ orgCustomerId: LOCAL_ID })

    await createStripeCustomer(createContext(), createOrg(LOCAL_ID))

    expect(createCustomerMock).toHaveBeenCalledWith(
      expect.anything(),
      expect.anything(),
      expect.anything(),
      expect.anything(),
      expect.anything(),
      'us',
      null,
    )
  })

  it('creates a real customer when the org has a pre-PR 24-hex fake id', async () => {
    const legacy24HexLocalId = `cus_${crypto.randomUUID().replaceAll('-', '').slice(0, 24)}`
    const { orgUpdate } = mockSupabase({ orgCustomerId: legacy24HexLocalId })

    const planName = await createStripeCustomer(createContext(), createOrg(legacy24HexLocalId))

    expect(planName).toBe('Solo')
    expect(createCustomerMock).toHaveBeenCalledTimes(1)
    expect(orgUpdate).toHaveBeenCalledWith({ customer_id: CUSTOMER_ID }, expect.objectContaining({
      id: ORG_ID,
      customer_id: legacy24HexLocalId,
    }))
  })

  it('throws when stored plan lookup fails so the queue can retry', async () => {
    getStripeCustomerMock.mockResolvedValue({
      product_id: SOLO_PLAN.stripe_id,
      billing_account: 'ee',
    })
    const planLookupError = { message: 'timeout' }
    supabaseAdminMock.mockImplementation(() => ({
      from: (table: string) => {
        if (table === 'orgs') {
          return {
            select: () => ({
              eq: () => ({
                single: async () => ({
                  data: createOrg(PENDING_ID),
                  error: null,
                }),
              }),
            }),
            update: (payload: { customer_id: string }) => orgUpdateQuery(payload, vi.fn()),
          }
        }
        if (table === 'stripe_info') {
          return {
            insert: vi.fn(async () => ({ error: null })),
            delete: () => ({
              eq: vi.fn(async () => ({ error: null })),
            }),
          }
        }
        if (table === 'plans') {
          return {
            select: () => ({
              or: () => ({
                maybeSingle: async () => ({ data: null, error: planLookupError }),
              }),
            }),
          }
        }
        throw new Error(`unexpected table ${table}`)
      },
    }))

    await expect(createStripeCustomer(createContext(), createOrg(PENDING_ID)))
      .rejects
      .toMatchObject(planLookupError)
    expect(createCustomerMock).not.toHaveBeenCalled()
  })

  it('throws when org reload fails so the queue can retry', async () => {
    supabaseAdminMock.mockImplementation(() => ({
      from: (table: string) => {
        if (table === 'orgs') {
          return {
            select: () => ({
              eq: () => ({
                single: async () => ({ data: null, error: { message: 'timeout' } }),
              }),
            }),
          }
        }
        throw new Error(`unexpected table ${table}`)
      },
    }))

    await expect(createStripeCustomer(createContext(), createOrg(PENDING_ID)))
      .rejects
      .toThrow('createStripeCustomer org reload failed')
    expect(createCustomerMock).not.toHaveBeenCalled()
  })

  it('reuses the Stripe customer when stripe_info insert hits a unique violation', async () => {
    const { orgUpdate, stripeInfoInsert } = mockSupabase({
      orgCustomerId: PENDING_ID,
      insertError: { code: '23505', message: 'duplicate key value violates unique constraint' },
    })

    const planName = await createStripeCustomer(createContext(), createOrg(PENDING_ID))

    expect(planName).toBe('Solo')
    expect(createCustomerMock).toHaveBeenCalledTimes(1)
    expect(stripeInfoInsert).toHaveBeenCalled()
    expect(orgUpdate).toHaveBeenCalledWith({ customer_id: CUSTOMER_ID }, expect.objectContaining({
      id: ORG_ID,
      customer_id: PENDING_ID,
    }))
  })

  it('does not overwrite a different already-provisioned customer id', async () => {
    const existingId = 'cus_existing_org'
    createCustomerMock.mockResolvedValue({ id: CUSTOMER_ID })
    getStripeCustomerMock.mockResolvedValue({ product_id: SOLO_PLAN.stripe_id })

    const orgState = { customer_id: PENDING_ID as string | null }
    const stripeInfoDeleteEq = vi.fn(async () => ({ error: null }))
    const orgUpdate = vi.fn(async (payload: { customer_id: string }, filters: Record<string, unknown> = {}) => {
      if ('customer_id' in filters && orgState.customer_id !== filters.customer_id)
        return { data: null, error: null }
      orgState.customer_id = payload.customer_id
      return { data: createOrg(payload.customer_id), error: null }
    })

    supabaseAdminMock.mockImplementation(() => ({
      auth: { admin: { getUserById: async () => ({ data: { user: { app_metadata: {} } }, error: null }) } },
      from: (table: string) => {
        if (table === 'orgs') {
          return {
            select: () => ({
              eq: () => ({
                single: async () => ({
                  data: createOrg(orgState.customer_id),
                  error: null,
                }),
              }),
            }),
            update: (payload: { customer_id: string }) => {
              orgState.customer_id = existingId
              return orgUpdateQuery(payload, orgUpdate)
            },
          }
        }
        if (table === 'stripe_info') {
          return {
            insert: async () => ({ error: null }),
            delete: () => ({
              eq: stripeInfoDeleteEq,
            }),
          }
        }
        if (table === 'plans') {
          const planQueryResult = {
            single: async () => ({ data: SOLO_PLAN, error: null }),
            maybeSingle: async () => ({ data: { name: SOLO_PLAN.name }, error: null }),
          }
          return {
            select: () => ({
              eq: () => planQueryResult,
              or: () => planQueryResult,
            }),
          }
        }
        throw new Error(`unexpected table ${table}`)
      },
    }))

    const planName = await createStripeCustomer(createContext(), createOrg(PENDING_ID))

    expect(planName).toBe('Solo')
    expect(createCustomerMock).toHaveBeenCalledTimes(1)
    expect(orgState.customer_id).toBe(existingId)
    expect(stripeInfoDeleteEq).toHaveBeenCalledWith('customer_id', CUSTOMER_ID)
  })
})

describe('finalizePendingStripeCustomer', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    getDefaultPlanMock.mockResolvedValue(SOLO_PLAN)
    getStripeCustomerMock.mockResolvedValue({
      product_id: SOLO_PLAN.stripe_id,
      billing_account: 'ee',
    })
    createCustomerMock.mockResolvedValue({ id: CUSTOMER_ID })
  })

  it('does not create another Stripe customer on retry after the org is linked', async () => {
    const { stripeInfoDeleteEq } = mockSupabase({ orgCustomerId: CUSTOMER_ID })

    const planName = await finalizePendingStripeCustomer(createContext(), createOrg(PENDING_ID))

    expect(planName).toBe('Solo')
    expect(createCustomerMock).not.toHaveBeenCalled()
    expect(stripeInfoDeleteEq).toHaveBeenCalledWith('customer_id', PENDING_ID)
  })

  it('cleans up the pending stripe_info row when only a local customer id is linked', async () => {
    createCustomerMock.mockResolvedValue({ id: LOCAL_ID })
    const { stripeInfoDeleteEq } = mockSupabase({ orgCustomerId: PENDING_ID })

    const planName = await finalizePendingStripeCustomer(createContext(), createOrg(PENDING_ID))

    expect(planName).toBe('Solo')
    expect(createCustomerMock).toHaveBeenCalledTimes(1)
    expect(stripeInfoDeleteEq).toHaveBeenCalledWith('customer_id', PENDING_ID)
  })
})

describe('ensureOrgStripeCustomerId', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    getDefaultPlanMock.mockResolvedValue(SOLO_PLAN)
    getStripeCustomerMock.mockResolvedValue({
      product_id: SOLO_PLAN.stripe_id,
      billing_account: 'ee',
    })
    createCustomerMock.mockResolvedValue({ id: CUSTOMER_ID })
  })

  it('returns null when customer_id is missing without querying Stripe or DB', async () => {
    expect(await ensureOrgStripeCustomerId(createContext(), ORG_ID, null)).toBeNull()
    expect(await ensureOrgStripeCustomerId(createContext(), ORG_ID, undefined)).toBeNull()
    expect(await ensureOrgStripeCustomerId(createContext(), ORG_ID, '')).toBeNull()
    expect(createCustomerMock).not.toHaveBeenCalled()
    expect(supabaseAdminMock).not.toHaveBeenCalled()
  })

  it('returns provisioned or local customer IDs directly without querying Stripe or DB', async () => {
    expect(await ensureOrgStripeCustomerId(createContext(), ORG_ID, CUSTOMER_ID)).toBe(CUSTOMER_ID)
    expect(await ensureOrgStripeCustomerId(createContext(), ORG_ID, LOCAL_ID)).toBe(LOCAL_ID)
    expect(createCustomerMock).not.toHaveBeenCalled()
    expect(supabaseAdminMock).not.toHaveBeenCalled()
  })

  it('finalizes a pending customer id on demand and returns the provisioned Stripe customer id', async () => {
    const { orgState, stripeInfoDeleteEq } = mockSupabase({ orgCustomerId: PENDING_ID })

    const resolved = await ensureOrgStripeCustomerId(createContext(), ORG_ID, PENDING_ID)

    expect(resolved).toBe(CUSTOMER_ID)
    expect(orgState.customer_id).toBe(CUSTOMER_ID)
    expect(createCustomerMock).toHaveBeenCalledTimes(1)
    expect(stripeInfoDeleteEq).toHaveBeenCalledWith('customer_id', PENDING_ID)
  })

  it('returns the existing Stripe customer id if another worker finalized the pending org concurrently', async () => {
    const { stripeInfoDeleteEq } = mockSupabase({ orgCustomerId: CUSTOMER_ID })

    const resolved = await ensureOrgStripeCustomerId(createContext(), ORG_ID, PENDING_ID)

    expect(resolved).toBe(CUSTOMER_ID)
    expect(createCustomerMock).not.toHaveBeenCalled()
    expect(stripeInfoDeleteEq).toHaveBeenCalledWith('customer_id', PENDING_ID)
  })

  it('returns null instead of a pending id when finalization cannot update orgs.customer_id', async () => {
    const { orgState, stripeInfoDeleteEq } = mockSupabase({
      orgCustomerId: PENDING_ID,
      updateError: { message: 'database unavailable' },
    })

    const resolved = await ensureOrgStripeCustomerId(createContext(), ORG_ID, PENDING_ID)

    expect(resolved).toBeNull()
    expect(orgState.customer_id).toBe(PENDING_ID)
    expect(stripeInfoDeleteEq).not.toHaveBeenCalledWith('customer_id', PENDING_ID)
  })
})

describe('resolveTrialPlanNameForCustomer', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    getDefaultPlanMock.mockResolvedValue(SOLO_PLAN)
    getStripeCustomerMock.mockResolvedValue({
      product_id: SOLO_PLAN.stripe_id,
      billing_account: 'ee',
      status: null,
      paid_at: null,
    })
  })

  it('resolves the trial plan name for an already-provisioned org still in trial', async () => {
    mockSupabase({ orgCustomerId: CUSTOMER_ID })

    expect(await resolveTrialPlanNameForCustomer(createContext(), CUSTOMER_ID)).toBe('Solo')
  })

  it('returns null when the customer already has a settled subscription status or paid_at', async () => {
    getStripeCustomerMock.mockResolvedValueOnce({
      product_id: SOLO_PLAN.stripe_id,
      billing_account: 'ee',
      status: 'succeeded',
      paid_at: '2026-12-05T00:00:00.000Z',
    })
    expect(await resolveTrialPlanNameForCustomer(createContext(), CUSTOMER_ID)).toBeNull()

    getStripeCustomerMock.mockResolvedValueOnce({
      product_id: SOLO_PLAN.stripe_id,
      billing_account: 'ee',
      status: null,
      paid_at: '2026-12-05T00:00:00.000Z',
    })
    expect(await resolveTrialPlanNameForCustomer(createContext(), CUSTOMER_ID)).toBeNull()
  })
})
