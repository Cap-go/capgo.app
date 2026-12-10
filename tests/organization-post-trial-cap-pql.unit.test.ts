import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  pgQueries: [] as Array<{ text: string, params?: unknown[] }>,
  ownerEmail: 'founder@acme-mobile.example',
  planRow: { name: 'Maker', stripe_id: 'prod_maker', stripe_id_us: 'prod_maker_us', mau: 10_000 },
  trackPosthogEvent: vi.fn(async () => true),
  isBentoConfigured: vi.fn(() => true),
  syncBentoSubscriberTags: vi.fn(async () => undefined),
  trackBentoEvent: vi.fn(async () => undefined),
}))

vi.mock('../supabase/functions/_backend/utils/direct_offer.ts', () => ({
  resolveNewOrgTrialEnd: vi.fn(async () => new Date('2026-12-25T00:00:00.000Z')),
}))

vi.mock('../supabase/functions/_backend/utils/gotrue_admin.ts', () => ({
  gotrueAdmin: vi.fn(() => ({})),
}))

vi.mock('../supabase/functions/_backend/utils/jwt_mfa_assurance.ts', () => ({
  assertJwtMfaAssurance: vi.fn(async () => undefined),
}))

vi.mock('../supabase/functions/_backend/utils/stripe_billing.ts', () => ({
  canChooseUsBillingAccount: vi.fn(() => false),
  resolveNewOrgBillingAccount: vi.fn(() => 'ee'),
}))

vi.mock('../supabase/functions/_backend/utils/stripe.ts', () => ({
  getPlanProductId: vi.fn((plan: { stripe_id: string }) => plan.stripe_id),
}))

vi.mock('../supabase/functions/_backend/utils/posthog.ts', () => ({
  trackPosthogEvent: mocks.trackPosthogEvent,
}))

vi.mock('../supabase/functions/_backend/utils/bento.ts', () => ({
  isBentoConfigured: mocks.isBentoConfigured,
  syncBentoSubscriberTags: mocks.syncBentoSubscriberTags,
  trackBentoEvent: mocks.trackBentoEvent,
}))

vi.mock('../supabase/functions/_backend/utils/utils.ts', () => ({
  backgroundTask: vi.fn(async (_c: unknown, promise: Promise<unknown>) => promise),
}))

vi.mock('../supabase/functions/_backend/utils/pg.ts', () => ({
  getPgClient: vi.fn(async () => ({
    query: vi.fn(async (text: string, params?: unknown[]) => {
      mocks.pgQueries.push({ text, params })
      if (text.includes('FROM public.plans'))
        return { rows: [mocks.planRow] }
      return { rows: [] }
    }),
  })),
  closeClient: vi.fn(),
  beginWriteTransaction: vi.fn(),
  checkoutPgClient: vi.fn(),
  releasePgClient: vi.fn(),
}))

vi.mock('../supabase/functions/_backend/utils/pg_rls.ts', () => ({
  authPrincipal: vi.fn(() => ({ kind: 'jwt' })),
  setRequestApikeyHeader: vi.fn(),
  queryJsonOne: vi.fn(async (client: { query: (text: string, params?: unknown[]) => Promise<{ rows: unknown[] }> }, text: string, params?: unknown[]) => {
    const res = await client.query(text, params)
    return res.rows[0] ?? null
  }),
  withRlsContext: vi.fn(async (_c: unknown, _principal: unknown, run: (client: { query: (text: string, params?: unknown[]) => Promise<{ rows: unknown[] }> }) => Promise<unknown>) => {
    return run({
      query: async (text: string, params?: unknown[]) => {
        mocks.pgQueries.push({ text, params })
        if (text.includes('SELECT email FROM public.users'))
          return { rows: [{ email: mocks.ownerEmail }] }
        return { rows: [] }
      },
    })
  }),
}))

const {
  detectCorporatePql,
  FREE_EMAIL_DOMAINS,
  getTrialCappedEstimatedMau,
  isCorporateEmailDomain,
  MAX_TRIAL_ESTIMATED_MAU,
  post,
} = await import('../supabase/functions/_backend/public/organization/post.ts')

function makeContext(userId = '00000000-0000-4000-8000-000000000001') {
  return {
    get: (key: string) => {
      if (key === 'auth')
        return { authType: 'jwt', userId }
      if (key === 'requestId')
        return 'req-test'
      return undefined
    },
    json: (data: unknown) => new Response(JSON.stringify(data), { status: 200 }),
  } as any
}

beforeEach(() => {
  vi.clearAllMocks()
  mocks.pgQueries.length = 0
  mocks.ownerEmail = 'founder@acme-mobile.example'
  mocks.planRow = { name: 'Maker', stripe_id: 'prod_maker', stripe_id_us: 'prod_maker_us', mau: 10_000 }
  mocks.isBentoConfigured.mockReturnValue(true)
})

describe('trial MAU cap and corporate PQL detection helpers', () => {
  it('caps unverified trial MAU lookups at Maker (10,000 MAU)', () => {
    expect(MAX_TRIAL_ESTIMATED_MAU).toBe(10_000)
    expect(getTrialCappedEstimatedMau(0)).toBe(0)
    expect(getTrialCappedEstimatedMau(2_500)).toBe(2_500)
    expect(getTrialCappedEstimatedMau(10_000)).toBe(10_000)
    expect(getTrialCappedEstimatedMau(50_000)).toBe(10_000)
    expect(getTrialCappedEstimatedMau(1_000_000)).toBe(10_000)
  })

  it('excludes free, personal, and disposable email domains from corporate PQLs', () => {
    for (const domain of ['gmail.com', 'googlemail.com', 'yahoo.com', 'outlook.com', 'hotmail.com', 'icloud.com', 'proton.me', 'qq.com', '163.com', '126.com', 'mailinator.com']) {
      expect(FREE_EMAIL_DOMAINS.has(domain)).toBe(true)
      expect(isCorporateEmailDomain(domain)).toBe(false)
    }
    expect(isCorporateEmailDomain('acme-mobile.example')).toBe(true)
  })

  it('detects PQL only for corporate domains with estimatedMau > 10,000', () => {
    expect(detectCorporatePql({
      email: 'customer-onboarding@example.com',
      estimatedMau: 1_000_000,
      orgId: 'org-1',
      intent: 'both',
      planAssigned: 'Maker',
    })).toEqual({
      org_id: 'org-1',
      estimated_mau: 1_000_000,
      email_domain: 'example.com',
      intent: 'both',
      plan_assigned: 'Maker',
    })

    expect(detectCorporatePql({
      email: 'customer-onboarding@example.com',
      estimatedMau: 10_000,
      orgId: 'org-1',
      intent: 'ota',
      planAssigned: 'Maker',
    })).toBeNull()

    expect(detectCorporatePql({
      email: 'developer@gmail.com',
      estimatedMau: 1_000_000,
      orgId: 'org-1',
      intent: 'builder',
      planAssigned: 'Maker',
    })).toBeNull()
  })
})

describe('POST /organization trial cap & PQL emission', () => {
  it('caps 1M+ onboarding MAU at Maker trial while emitting pql_detected for corporate emails', async () => {
    const res = await post(makeContext(), {
      name: 'Acme Mobile',
      estimatedMau: 1_000_000,
      intent: 'both',
    }, null)
    expect(res.status).toBe(200)
    const { id: orgId } = await res.json() as { id: string }

    const planQuery = mocks.pgQueries.find(q => q.text.includes('FROM public.plans'))
    expect(planQuery?.params).toEqual([10_000])

    expect(mocks.trackPosthogEvent).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({
      event: 'pql_detected',
      channel: 'growth',
      user_id: '00000000-0000-4000-8000-000000000001',
      groups: { organization: orgId },
      tags: {
        org_id: orgId,
        estimated_mau: 1_000_000,
        email_domain: 'acme-mobile.example',
        intent: 'both',
        plan_assigned: 'Maker',
      },
    }))

    expect(mocks.syncBentoSubscriberTags).toHaveBeenCalledWith(expect.anything(), {
      email: 'founder@acme-mobile.example',
      segments: ['pql'],
      deleteSegments: [],
    })
    expect(mocks.trackBentoEvent).toHaveBeenCalledWith(
      expect.anything(),
      'founder@acme-mobile.example',
      {
        org_id: orgId,
        estimated_mau: 1_000_000,
        email_domain: 'acme-mobile.example',
        intent: 'both',
        plan_assigned: 'Maker',
      },
      'org:pql_detected',
    )
  })

  it('caps 1M+ trial at Maker and does NOT emit pql_detected for free email domains', async () => {
    mocks.ownerEmail = 'indie-dev@gmail.com'
    const res = await post(makeContext(), {
      name: 'Indie App',
      estimatedMau: 1_000_000,
      intent: 'ota',
    }, null)
    expect(res.status).toBe(200)

    const planQuery = mocks.pgQueries.find(q => q.text.includes('FROM public.plans'))
    expect(planQuery?.params).toEqual([10_000])
    expect(mocks.trackPosthogEvent).not.toHaveBeenCalled()
    expect(mocks.trackBentoEvent).not.toHaveBeenCalled()
  })
})
