import type { Context } from 'hono'
import type { OrgBillingRow } from '../backend/functions/_backend/utils/org_billing_gate.ts'
import { readFileSync } from 'node:fs'
import { Hono } from 'hono'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { mockPgClient } from './support/reylo-mock-client.ts'

const ORG_ID = '00000000-0000-4000-8000-000000000001'
const OTHER_ORG_ID = '00000000-0000-4000-8000-000000000002'
const USER_ID = '00000000-0000-4000-8000-000000000010'
const APP_ID = 'com.example.app'
const NOW = new Date('2026-06-15T12:00:00.000Z')
const PAST = '2026-06-01T00:00:00.000Z'
const FUTURE = '2026-07-01T00:00:00.000Z'

const state = vi.hoisted(() => ({
  stripe: true,
  canRead: true,
  allowedPerms: null as Set<string> | null,
  allowedOrgIds: null as Set<string> | null,
  allowedAppIds: null as Set<string> | null,
  allowedChannelPerms: null as Set<string> | null,
  allowedChannelIds: new Set<number>(),
  channelBindings: [] as Array<{ channel_id: number, expires_at: string | null }>,
  rows: new Map<string, object | null>(),
  userRows: [] as object[],
  queries: [] as string[],
  pgClientCount: 0,
  releaseCount: 0,
  pgError: null as Error | null,
  cardTrial: vi.fn(async () => false),
  dbEmail: null as string | null,
}))

vi.mock('../backend/functions/_backend/utils/utils.ts', async importOriginal => ({
  ...(await importOriginal<typeof import('../backend/functions/_backend/utils/utils.ts')>()),
  isStripeConfigured: () => state.stripe,
}))
vi.mock('../backend/functions/_backend/utils/logging.ts', async importOriginal => ({
  ...(await importOriginal<typeof import('../backend/functions/_backend/utils/logging.ts')>()),
  cloudlog: vi.fn(),
  cloudlogErr: vi.fn(),
}))
vi.mock('../backend/functions/_backend/utils/rbac.ts', () => ({
  checkPermission: vi.fn(async (_c: unknown, permission: string, scope?: { channelId?: number }) => {
    if (scope?.channelId !== undefined)
      return state.allowedChannelIds.has(scope.channelId) && (state.allowedChannelPerms ? state.allowedChannelPerms.has(permission) : state.canRead)
    return state.allowedPerms ? state.allowedPerms.has(permission) : state.canRead
  }),
  checkPermissionsBatch: vi.fn(async (_c: unknown, checks: Array<{ permission: string, scope?: { orgId?: string, appId?: string, channelId?: number } }>) => checks.map((ch) => {
    if (ch.scope?.channelId !== undefined)
      return state.allowedChannelIds.has(ch.scope.channelId) && (state.allowedChannelPerms ? state.allowedChannelPerms.has(ch.permission) : false)
    if (ch.scope?.appId !== undefined && state.allowedAppIds !== null)
      return state.allowedAppIds.has(ch.scope.appId) && (state.allowedPerms ? state.allowedPerms.has(ch.permission) : true)
    if (ch.scope?.appId === undefined && ch.scope?.orgId !== undefined && state.allowedOrgIds !== null)
      return state.allowedOrgIds.has(ch.scope.orgId) && (state.allowedPerms ? state.allowedPerms.has(ch.permission) : true)
    return state.allowedPerms ? state.allowedPerms.has(ch.permission) : state.canRead
  })),
}))
vi.mock('../backend/functions/_backend/utils/direct_offer.ts', () => ({
  resolveCardTrialEligibility: state.cardTrial,
}))
vi.mock('../backend/functions/_backend/utils/shared_queries/lookups.ts', async importOriginal => ({
  ...(await importOriginal<typeof import('../backend/functions/_backend/utils/shared_queries/lookups.ts')>()),
  getUserEmailById: vi.fn(async () => state.dbEmail),
}))
vi.mock('../backend/functions/_backend/utils/pg.ts', async importOriginal => ({
  ...(await importOriginal<typeof import('../backend/functions/_backend/utils/pg.ts')>()),
  getPgClient: async () => {
    state.pgClientCount += 1
    return mockPgClient(async (text: string, values?: readonly unknown[]) => {
      state.queries.push(text)
      if (state.pgError)
        throw state.pgError
      if (text.includes('member_orgs'))
        return { rows: state.userRows as Record<string, unknown>[] }
      if (text.includes('FROM public.app_versions AS av')) {
        const row = state.rows.get(`version:${String(values?.[0])}`)
        return { rows: row ? [row as Record<string, unknown>] : [] }
      }
      if (text.includes('FROM public.apps AS a') && text.includes('INNER JOIN public.channels AS c'))
        return { rows: state.channelBindings as Record<string, unknown>[] }
      if (text.includes('FROM public.apps AS a')) {
        const row = state.rows.get(`app:${String(values?.[0])}`)
        return { rows: row ? [row as Record<string, unknown>] : [] }
      }
      if (text.includes('ANY(')) {
        const ids = String(values?.[0] ?? '').replace(/^\{|\}$/g, '').split(',').map(id => id.replaceAll('"', '')).filter(Boolean)
        return { rows: ids.map(id => state.rows.get(`org:${id}`)).filter(Boolean) as Record<string, unknown>[] }
      }
      if (text.includes('FROM public.orgs AS o')) {
        const row = state.rows.get(`org:${String(values?.[0])}`)
        return { rows: row ? [row as Record<string, unknown>] : [] }
      }
      return { rows: [] }
    })
  },
  closeClient: vi.fn(),
  releasePgClient: vi.fn(() => {
    state.releaseCount += 1
  }),
}))

// Route tests: authentication is faked, handlers are stubs answering 200.
vi.mock('../backend/functions/_backend/utils/hono_middleware.ts', () => {
  const fakeAuth = () => async (c: Context, next: () => Promise<void>) => {
    c.set('auth', { userId: USER_ID, authType: 'jwt', jwt: 'token', apikey: null, claims: { sub: USER_ID, email: 'customer@example.com' } })
    await next()
  }
  return { middlewareAuth: fakeAuth, middlewareKey: fakeAuth }
})
const ok = (route: string) => async (c: Context) => c.json({ route })
vi.mock('../backend/functions/_backend/public/app/delete.ts', () => ({ deleteApp: ok('delete') }))
vi.mock('../backend/functions/_backend/public/app/demo.ts', () => ({ createDemoApp: ok('demo') }))
vi.mock('../backend/functions/_backend/public/app/enable_onboarding.ts', () => ({ enableAppOnboarding: ok('onboarding'), getBuilderOnboardingAccess: ok('onboarding') }))
vi.mock('../backend/functions/_backend/public/app/get.ts', () => ({ get: ok('get'), getAll: ok('list') }))
vi.mock('../backend/functions/_backend/public/app/ota_key_vault.ts', () => ({ deleteOtaKeyVault: ok('vault'), getOtaKeyVault: ok('vault'), putOtaKeyVault: ok('vault') }))
vi.mock('../backend/functions/_backend/public/app/post.ts', () => ({ post: ok('create') }))
vi.mock('../backend/functions/_backend/public/app/prewarm.ts', () => ({ prewarm: ok('prewarm') }))
vi.mock('../backend/functions/_backend/public/app/put.ts', () => ({ put: ok('update') }))
vi.mock('../backend/functions/_backend/public/app/store_listing_lookup.ts', () => ({ getStoreListings: ok('listings'), saveStoreListings: ok('listings') }))
vi.mock('../backend/functions/_backend/public/app/store_metadata.ts', () => ({ fetchStoreMetadata: ok('metadata') }))
vi.mock('../backend/functions/_backend/public/organization/audit.ts', () => ({ getAuditLogs: ok('audit') }))
vi.mock('../backend/functions/_backend/public/organization/delete.ts', () => ({ deleteOrg: ok('delete') }))
vi.mock('../backend/functions/_backend/public/organization/get.ts', () => ({ get: ok('get') }))
vi.mock('../backend/functions/_backend/public/organization/post.ts', () => ({ post: ok('create') }))
vi.mock('../backend/functions/_backend/public/organization/put.ts', () => ({ put: ok('update') }))
vi.mock('../backend/functions/_backend/public/organization/members/delete.ts', () => ({ deleteMember: ok('remove-member') }))
vi.mock('../backend/functions/_backend/public/organization/members/get.ts', () => ({ get: ok('members') }))
vi.mock('../backend/functions/_backend/public/organization/members/post.ts', () => ({ post: ok('invite') }))
vi.mock('../backend/functions/_backend/public/organization/members/put.ts', () => ({ updateMemberRole: ok('role') }))

vi.mock('../backend/functions/_backend/private/identity_queries.ts', async importOriginal => ({
  ...(await importOriginal<typeof import('../backend/functions/_backend/private/identity_queries.ts')>()),
  roleBindingById: (id: string) => ({ run: async () => [state.rows.get(`binding:${id}`)] }),
  appByUuid: (id: string) => ({ run: async () => [state.rows.get(`uuid:${id}`)] }),
}))

const gate = await import('../backend/functions/_backend/utils/org_billing_gate.ts')
const { app: appRouter } = await import('../backend/functions/_backend/public/app/index.ts')
const { app: organizationRouter } = await import('../backend/functions/_backend/public/organization/index.ts')

function billingRow(overrides: Partial<OrgBillingRow> = {}): OrgBillingRow {
  return {
    org_id: ORG_ID,
    org_created_at: '2026-01-01T00:00:00.000Z',
    created_by: USER_ID,
    has_usage_credits: false,
    stripe_status: 'succeeded',
    is_good_plan: true,
    trial_at: '2026-01-15T00:00:00.000Z',
    paid_at: '2026-01-10T00:00:00.000Z',
    provisioned_at: '2026-01-01T00:00:00.000Z',
    canceled_at: null,
    subscription_id: 'sub_test',
    ...overrides,
  }
}

const canceledRow = billingRow({ stripe_status: 'canceled', canceled_at: PAST })

function context(auth: Record<string, unknown> | undefined = { userId: USER_ID, authType: 'jwt', jwt: 'token', apikey: null }) {
  const values = new Map<string, unknown>([['requestId', 'request-id'], ['auth', auth]])
  return {
    get: (key: string) => values.get(key),
    set: (key: string, value: unknown) => values.set(key, value),
    env: {},
  } as unknown as Context
}

async function errorOf(promise: Promise<unknown>) {
  try {
    await promise
  }
  catch (error) {
    const httpError = error as { status: number, cause?: { error?: string, moreInfo?: Record<string, unknown> } }
    return { status: httpError.status, code: httpError.cause?.error, moreInfo: httpError.cause?.moreInfo }
  }
  return null
}

beforeEach(() => {
  state.stripe = true
  state.canRead = true
  state.allowedPerms = null
  state.allowedOrgIds = null
  state.allowedAppIds = null
  state.allowedChannelPerms = null
  state.allowedChannelIds = new Set()
  state.channelBindings = []
  state.rows.clear()
  state.userRows = []
  state.queries = []
  state.pgClientCount = 0
  state.releaseCount = 0
  state.pgError = null
  state.cardTrial.mockReset()
  state.cardTrial.mockResolvedValue(false)
  state.dbEmail = 'customer@example.com'
})

describe('evaluateOrgBillingAccess', () => {
  const evaluate = (row: OrgBillingRow, mode?: 'active' | 'good_plan') => gate.evaluateOrgBillingAccess(row, { mode, now: NOW })

  it('allows a paid org', () => {
    expect(evaluate(billingRow())).toMatchObject({ allowed: true, billingState: null })
  })

  it('allows an active trial without payment', () => {
    expect(evaluate(billingRow({ stripe_status: 'created', paid_at: null, subscription_id: null, trial_at: FUTURE }))).toMatchObject({ allowed: true, trialActive: true })
  })

  it('allows an org holding usage credits, even unpaid and over its plan', () => {
    const row = billingRow({ stripe_status: 'canceled', is_good_plan: false, has_usage_credits: true })
    expect(evaluate(row).allowed).toBe(true)
    expect(evaluate(row, 'good_plan').allowed).toBe(true)
  })

  it('lets a paying org over its plan through `active` but not `good_plan`', () => {
    const row = billingRow({ is_good_plan: false })
    expect(evaluate(row)).toMatchObject({ allowed: true })
    expect(evaluate(row, 'good_plan')).toMatchObject({ allowed: false, billingState: 'plan_over_limit' })
  })

  it('classifies canceled, deleted and failed payments', () => {
    expect(evaluate(canceledRow)).toMatchObject({ allowed: false, billingState: 'canceled' })
    expect(evaluate(billingRow({ stripe_status: 'deleted' }))).toMatchObject({ allowed: false, billingState: 'canceled' })
    expect(evaluate(billingRow({ stripe_status: 'failed' }))).toMatchObject({ allowed: false, billingState: 'payment_failed' })
  })

  it('classifies an expired trial and a never-paid org', () => {
    expect(evaluate(billingRow({ stripe_status: 'created', paid_at: null, subscription_id: null, trial_at: PAST }))).toMatchObject({ allowed: false, billingState: 'trial_expired' })
    expect(evaluate(billingRow({ stripe_status: null, paid_at: null, subscription_id: null, trial_at: null }))).toMatchObject({ allowed: false, billingState: 'unpaid' })
  })

  it('classifies a direct-offer trial that needs a card', () => {
    const row = billingRow({ stripe_status: 'created', paid_at: null, subscription_id: null, trial_at: '2026-01-01T00:00:00.000Z' })
    expect(gate.evaluateOrgBillingAccess(row, { now: NOW, requiresCardForTrial: true })).toMatchObject({ allowed: false, billingState: 'trial_card_required' })
  })
})

describe('requireOrgBillingActive', () => {
  it('is a no-op without Stripe and reads nothing', async () => {
    state.stripe = false
    state.rows.set(`org:${ORG_ID}`, canceledRow)
    await expect(gate.requireOrgBillingActive(context(), { orgId: ORG_ID })).resolves.toBeUndefined()
    expect(state.queries).toHaveLength(0)
  })

  it('passes a paid org without any GoTrue lookup', async () => {
    state.rows.set(`org:${ORG_ID}`, billingRow())
    await expect(gate.requireOrgBillingActive(context(), { orgId: ORG_ID })).resolves.toBeUndefined()
    expect(state.cardTrial).not.toHaveBeenCalled()
  })

  it('answers 402 with the billing details for a canceled org', async () => {
    state.rows.set(`org:${ORG_ID}`, canceledRow)
    expect(await errorOf(gate.requireOrgBillingActive(context(), { orgId: ORG_ID }))).toEqual({
      status: 402,
      code: 'payment_required',
      moreInfo: {
        org_id: ORG_ID,
        plans_url: `https://console.capgo.app/settings/organization/plans?oid=${ORG_ID}`,
        billing_state: 'canceled',
        requires_card_for_trial: false,
      },
    })
  })

  it('resolves an app to its org and honors a custom code', async () => {
    state.rows.set(`app:${APP_ID}`, billingRow({ stripe_status: 'failed' }))
    expect(await errorOf(gate.requireOrgBillingActive(context(), { appId: APP_ID }, { code: 'subscription_required' }))).toMatchObject({
      status: 402,
      code: 'subscription_required',
      moreInfo: { billing_state: 'payment_failed' },
    })
  })

  it('points a card-required trial to the billing page', async () => {
    state.rows.set(`org:${ORG_ID}`, billingRow({ stripe_status: 'created', paid_at: null, subscription_id: null, trial_at: '2026-01-01T00:00:00.000Z' }))
    state.cardTrial.mockResolvedValue(true)
    expect(await errorOf(gate.requireOrgBillingActive(context(), { orgId: ORG_ID }))).toMatchObject({
      status: 402,
      moreInfo: {
        billing_state: 'trial_card_required',
        requires_card_for_trial: true,
        billing_url: `https://console.capgo.app/settings/organization/billing?oid=${ORG_ID}&trial_card=1`,
      },
    })
  })

  it('keeps the 402 when the card-trial lookup fails', async () => {
    state.rows.set(`org:${ORG_ID}`, canceledRow)
    state.cardTrial.mockRejectedValue(new Error('auth unavailable'))
    expect(await errorOf(gate.requireOrgBillingActive(context(), { orgId: ORG_ID }))).toMatchObject({ status: 402 })
  })

  it('applies good_plan to paying orgs over their plan', async () => {
    state.rows.set(`app:${APP_ID}`, billingRow({ is_good_plan: false }))
    await expect(gate.requireOrgBillingActive(context(), { appId: APP_ID })).resolves.toBeUndefined()
    expect(await errorOf(gate.requireOrgBillingActive(context(), { appId: APP_ID }, { mode: 'good_plan' }))).toMatchObject({ status: 402, moreInfo: { billing_state: 'plan_over_limit' } })
  })

  it('reveals nothing to a caller who cannot read the org', async () => {
    state.rows.set(`org:${ORG_ID}`, canceledRow)
    state.canRead = false
    await expect(gate.requireOrgBillingActive(context(), { orgId: ORG_ID })).resolves.toBeUndefined()
    await expect(gate.requireOrgBillingActive(context(undefined), { orgId: ORG_ID })).resolves.toBeUndefined()
  })

  it('leaves unknown orgs and invalid ids to the route', async () => {
    await expect(gate.requireOrgBillingActive(context(), { orgId: ORG_ID })).resolves.toBeUndefined()
    await expect(gate.requireOrgBillingActive(context(), { orgId: 'not-a-uuid' })).resolves.toBeUndefined()
  })
})

describe('requireOrgsBillingActive', () => {
  function orgIdAt(index: number) {
    return `00000000-0000-4000-8000-${String(index).padStart(12, '0')}`
  }

  it('batches 100 distinct orgs into a single listOrgsBillingGate query and 1 PG client', async () => {
    const ids: string[] = []
    for (let i = 1; i <= 100; i++) {
      const id = orgIdAt(i)
      ids.push(id)
      state.rows.set(`org:${id}`, billingRow({ org_id: id }))
    }
    await expect(gate.requireOrgsBillingActive(context(), ids, USER_ID)).resolves.toBeUndefined()
    expect(state.queries).toHaveLength(1)
    expect(state.queries[0]).toContain('ANY(')
    expect(state.pgClientCount).toBe(1)
  })

  it('deduplicates repeated org IDs across mixed UUID spellings into one query', async () => {
    state.rows.set(`org:${ORG_ID}`, billingRow({ org_id: ORG_ID }))
    await expect(gate.requireOrgsBillingActive(
      context(),
      [ORG_ID, ORG_ID.toUpperCase(), `{${ORG_ID}}`, ORG_ID.replaceAll('-', '')],
      USER_ID,
    )).resolves.toBeUndefined()
    expect(state.queries).toHaveLength(1)
    expect(state.pgClientCount).toBe(1)
  })

  it('detects 1 canceled org among 100 active orgs in a single DB query', async () => {
    const ids: string[] = []
    for (let i = 1; i <= 100; i++) {
      const id = orgIdAt(i)
      ids.push(id)
      state.rows.set(`org:${id}`, billingRow({ org_id: id, ...(i === 100 ? { stripe_status: 'canceled', canceled_at: PAST } : {}) }))
    }
    expect(await errorOf(gate.requireOrgsBillingActive(context(), ids, USER_ID))).toMatchObject({
      status: 402,
      code: 'payment_required',
      moreInfo: { org_id: orgIdAt(100), billing_state: 'canceled' },
    })
    expect(state.queries).toHaveLength(1)
    expect(state.pgClientCount).toBe(1)
  })

  it('preserves deterministic input order when multiple orgs are denied', async () => {
    const orgA = orgIdAt(1)
    const orgB = orgIdAt(2)
    state.rows.set(`org:${orgA}`, billingRow({ org_id: orgA, stripe_status: 'failed' }))
    state.rows.set(`org:${orgB}`, billingRow({ org_id: orgB, stripe_status: 'canceled', canceled_at: PAST }))
    // Pass orgB before orgA: even though SQL queries sorted IDs, orgB must trigger first.
    expect(await errorOf(gate.requireOrgsBillingActive(context(), [orgB, orgA], USER_ID))).toMatchObject({
      status: 402,
      moreInfo: { org_id: orgB, billing_state: 'canceled' },
    })
  })

  it('preserves non-oracle semantics for unauthorized callers and skips unreadable denied orgs', async () => {
    const orgA = orgIdAt(1)
    const orgB = orgIdAt(2)
    state.rows.set(`org:${orgA}`, billingRow({ org_id: orgA, stripe_status: 'canceled', canceled_at: PAST }))
    state.rows.set(`org:${orgB}`, billingRow({ org_id: orgB, stripe_status: 'failed' }))

    // Caller cannot read either org -> falls through without 402 oracle.
    state.canRead = false
    await expect(gate.requireOrgsBillingActive(context(), [orgA, orgB], USER_ID)).resolves.toBeUndefined()
    await expect(gate.requireOrgsBillingActive(context(undefined), [orgA, orgB], USER_ID)).resolves.toBeUndefined()

    // Caller can only read orgB -> orgA is skipped without leaking, orgB triggers 402.
    state.canRead = true
    state.allowedOrgIds = new Set([orgB])
    expect(await errorOf(gate.requireOrgsBillingActive(context(), [orgA, orgB], USER_ID))).toMatchObject({
      status: 402,
      moreInfo: { org_id: orgB, billing_state: 'payment_failed' },
    })

    // callerAuthorized skips read checks and denies the first denied org directly.
    state.canRead = false
    state.allowedOrgIds = new Set()
    expect(await errorOf(gate.requireOrgsBillingActive(context(), [orgA, orgB], USER_ID, { callerAuthorized: true }))).toMatchObject({
      status: 402,
      moreInfo: { org_id: orgA, billing_state: 'canceled' },
    })
  })

  it('handles empty orgIds, invalid UUIDs, missing orgs, and Stripe disabled', async () => {
    // Empty orgIds falls back to user orgs when userId is provided.
    state.userRows = [{ ...canceledRow, membership_expires_at: null }]
    expect(await errorOf(gate.requireOrgsBillingActive(context(), [], USER_ID))).toMatchObject({ status: 402 })

    // Empty orgIds without userId is a no-op with 0 DB queries.
    state.queries = []
    await expect(gate.requireOrgsBillingActive(context(), [], null)).resolves.toBeUndefined()
    expect(state.queries).toHaveLength(0)

    // Invalid non-UUID orgIds neither query Postgres nor fall back to user orgs.
    state.queries = []
    await expect(gate.requireOrgsBillingActive(context(), ['not-a-uuid'], USER_ID)).resolves.toBeUndefined()
    expect(state.queries).toHaveLength(0)

    // Missing org rows in DB fall through cleanly.
    await expect(gate.requireOrgsBillingActive(context(), [ORG_ID, OTHER_ORG_ID], USER_ID)).resolves.toBeUndefined()
    expect(state.queries).toHaveLength(1)

    // Stripe disabled is a no-op with 0 queries.
    state.queries = []
    state.stripe = false
    state.rows.set(`org:${ORG_ID}`, canceledRow)
    await expect(gate.requireOrgsBillingActive(context(), [ORG_ID], USER_ID)).resolves.toBeUndefined()
    expect(state.queries).toHaveLength(0)
  })

  it('batches pre-resolved appTargets with orgIds in 1 query and enforces app-only admin and non-oracle rules', async () => {
    const app1 = 'com.example.app-one'
    const app2 = 'com.example.app-two'
    state.rows.set(`org:${ORG_ID}`, canceledRow)
    state.rows.set(`org:${OTHER_ORG_ID}`, billingRow({ org_id: OTHER_ORG_ID }))

    // App-only admin (no org permissions, only app2 permission) still hits 402 on app2's canceled org.
    state.allowedOrgIds = new Set()
    state.allowedAppIds = new Set([app2])
    expect(await errorOf(gate.requireOrgsBillingActive(
      context(),
      [ORG_ID, OTHER_ORG_ID],
      USER_ID,
      {
        appTargets: [
          { appId: app1, orgId: ORG_ID },
          { appId: app2, orgId: ORG_ID },
          { appId: 'com.example.other', orgId: OTHER_ORG_ID },
          { appId: 'com.example.invalid-org', orgId: 'not-a-uuid' },
        ],
      },
    ))).toMatchObject({ status: 402, moreInfo: { org_id: ORG_ID, billing_state: 'canceled' } })
    // 1 batched listOrgsBillingGate query (plus 1 channel-binding check on app1 before app2 matched).
    expect(state.queries.filter(q => q.includes('ANY('))).toHaveLength(1)
    expect(state.queries.filter(q => q.includes('INNER JOIN public.channels AS c'))).toHaveLength(1)

    // Former member with neither org nor app permissions gets no 402 oracle.
    state.queries = []
    state.allowedAppIds = new Set()
    await expect(gate.requireOrgsBillingActive(
      context(),
      [ORG_ID, OTHER_ORG_ID],
      USER_ID,
      { appTargets: [{ appId: app1, orgId: ORG_ID }] },
    )).resolves.toBeUndefined()
    expect(state.queries.filter(q => q.includes('ANY('))).toHaveLength(1)
  })

  it('chunks >500 orgs into batches of 500 on a single PG client and catches a denied org in the final chunk', async () => {
    const ids: string[] = []
    for (let i = 1; i <= 1050; i++) {
      const id = orgIdAt(i)
      ids.push(id)
      state.rows.set(`org:${id}`, billingRow({ org_id: id, ...(i === 1050 ? { stripe_status: 'canceled', canceled_at: PAST } : {}) }))
    }
    expect(await errorOf(gate.requireOrgsBillingActive(context(), ids, USER_ID))).toMatchObject({
      status: 402,
      moreInfo: { org_id: orgIdAt(1050), billing_state: 'canceled' },
    })
    expect(state.queries.filter(q => q.includes('ANY('))).toHaveLength(3)
    expect(state.pgClientCount).toBe(1)
  })

  it('propagates dropped DB connection errors and releases the client instead of swallowing them', async () => {
    const err = Object.assign(new Error('Connection terminated unexpectedly'), { code: '08006' })
    state.pgError = err
    await expect(gate.requireOrgsBillingActive(context(), [ORG_ID, OTHER_ORG_ID], USER_ID)).rejects.toThrow('Connection terminated unexpectedly')
    expect(state.releaseCount).toBe(1)
  })
})

describe('requireUserHasActiveBillingOrg', () => {
  it('passes with one org in good standing among unpaid ones', async () => {
    state.userRows = [{ ...canceledRow, membership_expires_at: null }, { ...billingRow({ org_id: OTHER_ORG_ID }), membership_expires_at: null }]
    await expect(gate.requireUserHasActiveBillingOrg(context(), USER_ID)).resolves.toBeUndefined()
  })

  it('answers 402 when every org is unpaid, ignoring expired memberships', async () => {
    state.userRows = [{ ...canceledRow, membership_expires_at: null }, { ...billingRow({ org_id: OTHER_ORG_ID }), membership_expires_at: PAST }]
    expect(await errorOf(gate.requireUserHasActiveBillingOrg(context(), USER_ID))).toMatchObject({ status: 402, moreInfo: { org_id: ORG_ID } })
  })

  it('passes a user without any org and is a no-op without Stripe', async () => {
    await expect(gate.requireUserHasActiveBillingOrg(context(), USER_ID)).resolves.toBeUndefined()
    state.stripe = false
    state.userRows = [{ ...canceledRow, membership_expires_at: null }]
    await expect(gate.requireUserHasActiveBillingOrg(context(), USER_ID)).resolves.toBeUndefined()
  })

  it('denies a user without any org when requireAtLeastOneOrg is enabled', async () => {
    expect(await errorOf(gate.requireUserHasActiveBillingOrg(context(), USER_ID, { requireAtLeastOneOrg: true }))).toMatchObject({
      status: 402,
      moreInfo: { org_id: null, billing_state: 'unpaid', requires_card_for_trial: false },
    })
    state.userRows = [{ ...billingRow({ org_id: OTHER_ORG_ID }), membership_expires_at: null }]
    await expect(gate.requireUserHasActiveBillingOrg(context(), USER_ID, { requireAtLeastOneOrg: true })).resolves.toBeUndefined()
    state.userRows = []
    state.stripe = false
    await expect(gate.requireUserHasActiveBillingOrg(context(), USER_ID, { requireAtLeastOneOrg: true })).resolves.toBeUndefined()
  })
})

describe('partitionOrgIdsByBilling', () => {
  it('splits orgs by standing and keeps every org without Stripe', async () => {
    state.rows.set(`org:${ORG_ID}`, canceledRow)
    state.rows.set(`org:${OTHER_ORG_ID}`, billingRow({ org_id: OTHER_ORG_ID }))
    const { active, denied } = await gate.partitionOrgIdsByBilling(context(), [ORG_ID, OTHER_ORG_ID])
    expect(active).toEqual([OTHER_ORG_ID])
    expect(denied.map(row => row.org_id)).toEqual([ORG_ID])
    state.stripe = false
    expect(await gate.partitionOrgIdsByBilling(context(), [ORG_ID, OTHER_ORG_ID])).toEqual({ active: [ORG_ID, OTHER_ORG_ID], denied: [] })
  })
})

describe('route gating', () => {
  async function call(router: Hono<any>, method: string, path: string, body?: unknown) {
    return router.request(path, {
      method,
      headers: body === undefined ? {} : { 'content-type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    })
  }

  beforeEach(() => {
    state.rows.set(`app:${APP_ID}`, canceledRow)
    state.rows.set(`org:${ORG_ID}`, canceledRow)
  })

  it.each([
    ['DELETE', OTHER_ORG_ID, { orgId: ORG_ID }],
    ['DELETE', ORG_ID, { appId: APP_ID }],
    ['PATCH', OTHER_ORG_ID, { appId: APP_ID }],
  ] as const)('resolves %s billing for a binding with app owner %s', async (method, owner, expected) => {
    const { roleBindingBillingTarget } = await import('../backend/functions/_backend/private/role_bindings.ts')
    const bindingId = '00000000-0000-4000-8000-000000000020'
    const appUuid = '00000000-0000-4000-8000-000000000021'
    state.rows.set(`binding:${bindingId}`, { org_id: ORG_ID, app_id: appUuid })
    state.rows.set(`uuid:${appUuid}`, { owner_org: owner, app_id: APP_ID })
    const resolve = vi.fn(roleBindingBillingTarget)
    const router = new Hono<any>()
    router.on(method, '/:binding_id', gate.orgBillingGate({ resolve }), ok('binding'))
    await call(router, method, `/${bindingId}`)
    expect(resolve).toHaveResolvedWith([expected])
  })

  it.each([
    ['PUT', `/${APP_ID}`, { name: 'Renamed' }],
    ['POST', '/', { owner_org: ORG_ID, app_id: APP_ID, name: 'App' }],
    ['POST', `/${APP_ID}/onboarding/builder`, undefined],
    ['POST', `/${APP_ID}/onboarding/ota`, undefined],
    ['GET', `/${APP_ID}/onboarding/builder`, undefined],
    ['GET', `/${APP_ID}/store-listings`, undefined],
    ['POST', `/${APP_ID}/store-listings`, { platform: 'ios' }],
    ['POST', `/${APP_ID}/prewarm`, undefined],
    ['GET', `/${APP_ID}/ota-key-vault`, undefined],
    ['PUT', `/${APP_ID}/ota-key-vault`, { public_key: 'test' }],
    ['DELETE', `/${APP_ID}/ota-key-vault`, undefined],
    ['POST', '/demo', { owner_org: ORG_ID }],
  ])('blocks %s /app%s for an unpaid org', async (method, path, body) => {
    expect((await call(appRouter, method, path, body)).status).toBe(402)
  })

  it('blocks POST /app/store-metadata when all user orgs are unpaid', async () => {
    state.userRows = [{ ...canceledRow, membership_expires_at: null }]
    expect((await call(appRouter, 'POST', '/store-metadata', { url: 'https://apps.apple.com/app/id123' })).status).toBe(402)
  })

  it('blocks callers holding only a narrow permission such as app.upload_bundle without app.read', async () => {
    state.allowedPerms = new Set(['app.upload_bundle'])
    expect((await call(appRouter, 'PUT', `/${APP_ID}`, { name: 'Renamed' })).status).toBe(402)
  })

  it('blocks >512-character app_id values instead of skipping the paywall', async () => {
    const longAppId = `com.example.${'a'.repeat(520)}`
    state.rows.set(`app:${longAppId}`, canceledRow)
    await expect(errorOf(gate.requireOrgBillingActive(context(), { appId: longAppId }))).resolves.toMatchObject({ status: 402 })
  })

  it('peeks JSON bodies regardless of Content-Type and bails out on binary/multipart non-JSON streams', async () => {
    const dualScopeApp = new Hono<any>()
    dualScopeApp.use('*', async (c, next) => {
      c.set('auth', { userId: USER_ID, authType: 'jwt', jwt: 'token', apikey: null })
      await next()
    })
    dualScopeApp.post('/channel', gate.orgBillingGate(), c => c.json({ ok: true }))

    for (const contentType of ['text/plain', 'application/octet-stream', 'multipart/form-data; boundary=fake']) {
      const res = await dualScopeApp.request('/channel', {
        method: 'POST',
        headers: { 'content-type': contentType },
        body: JSON.stringify({ app_id: APP_ID }),
      })
      expect(res.status, `Expected 402 for Content-Type ${contentType}`).toBe(402)
    }

    const realMultipart = {
      req: {
        method: 'POST',
        param: () => undefined,
        query: () => ({}),
        header: () => 'multipart/form-data; boundary=abc',
        raw: new Request('https://api.capgo.app/bundle', {
          method: 'POST',
          headers: { 'content-type': 'multipart/form-data; boundary=abc' },
          body: '--abc\r\nContent-Disposition: form-data; name="file"\r\n\r\nhello\r\n--abc--',
        }),
      },
    } as unknown as Context
    expect(await gate.peekJsonBody(realMultipart)).toBeNull()

    const pngReq = {
      req: {
        method: 'POST',
        param: () => undefined,
        query: () => ({}),
        header: () => 'image/png',
        raw: new Request('https://api.capgo.app/icon', {
          method: 'POST',
          headers: { 'content-type': 'image/png' },
          body: new Uint8Array([0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A]),
        }),
      },
    } as unknown as Context
    expect(await gate.peekJsonBody(pngReq)).toBeNull()
  })

  it('blocks channel-scoped principals on unpaid apps and lets unauthorized or expired bindings fall through', async () => {
    const futureExpiry = new Date(Date.now() + 86_400_000).toISOString()
    const pastExpiry = new Date(Date.now() - 86_400_000).toISOString()
    state.canRead = false
    state.allowedPerms = new Set()
    state.allowedChannelPerms = new Set(['channel.manage_forced_devices'])
    state.channelBindings = [{ channel_id: 42, expires_at: futureExpiry }]
    state.allowedChannelIds = new Set([42])
    expect((await call(appRouter, 'PUT', `/${APP_ID}`, { name: 'Renamed' })).status).toBe(402)

    state.channelBindings = [{ channel_id: 42, expires_at: pastExpiry }]
    expect((await call(appRouter, 'PUT', `/${APP_ID}`, { name: 'Renamed' })).status).toBe(200)

    state.channelBindings = [{ channel_id: 42, expires_at: futureExpiry }]
    state.allowedChannelIds = new Set()
    expect((await call(appRouter, 'PUT', `/${APP_ID}`, { name: 'Renamed' })).status).toBe(200)
  })

  it('resolves non-decimal numeric app_version_id spellings accepted by z.coerce.number', async () => {
    state.rows.set('version:10', { app_id: APP_ID })
    await expect(gate.billingTargetFromVersionId(context(), '1e1')).resolves.toEqual({ appId: APP_ID })
    await expect(gate.billingTargetFromVersionId(context(), '+10')).resolves.toEqual({ appId: APP_ID })
    await expect(gate.billingTargetFromVersionId(context(), '10.0')).resolves.toEqual({ appId: APP_ID })
    await expect(gate.billingTargetFromVersionId(context(), '0')).resolves.toBeNull()
    await expect(gate.billingTargetFromVersionId(context(), '-5')).resolves.toBeNull()
    await expect(gate.billingTargetFromVersionId(context(), '10.5')).resolves.toBeNull()
  })

  it('batches partitionOrgIdsByBilling queries in chunks of 500 without dropping orgs', async () => {
    const ids: string[] = []
    for (let i = 1; i <= 1050; i++) {
      const id = `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`
      ids.push(id)
      state.rows.set(`org:${id}`, i % 2 === 0 ? billingRow({ org_id: id }) : billingRow({ org_id: id, stripe_status: 'canceled' }))
    }
    const { active, denied } = await gate.partitionOrgIdsByBilling(context(), ids)
    expect(active).toHaveLength(525)
    expect(denied).toHaveLength(525)
    expect(state.queries.filter(q => q.includes('ANY('))).toHaveLength(3)
  })

  it.each([
    ['GET', '/'],
    ['GET', `/${APP_ID}`],
    ['DELETE', `/${APP_ID}`],
  ])('keeps %s /app%s open so unpaid orgs can list, inspect, and delete apps', async (method, path) => {
    expect((await call(appRouter, method, path)).status).toBe(200)
  })

  it.each([
    ['PUT', '/', { orgId: ORG_ID, name: 'Renamed' }],
    ['GET', `/members?orgId=${ORG_ID}`, undefined],
    ['POST', '/members', { orgId: ORG_ID, email: 'teammate@example.com', invite_type: 'org_member' }],
    ['DELETE', '/members', { orgId: ORG_ID, email: 'teammate@example.com' }],
    ['GET', `/audit?orgId=${ORG_ID}`, undefined],
  ])('blocks %s /organization%s for an unpaid org', async (method, path, body) => {
    expect((await call(organizationRouter, method, path, body)).status).toBe(402)
  })

  it.each([
    ['GET', `/?orgId=${ORG_ID}`, undefined],
    ['POST', '/', { name: 'New org' }],
    ['DELETE', '/', { orgId: ORG_ID }],
    ['DELETE', '/members', { orgId: ORG_ID, email: 'Customer@Example.com' }],
  ])('keeps %s /organization%s open (read, create, delete, self-leave)', async (method, path, body) => {
    expect((await call(organizationRouter, method, path, body)).status).toBe(200)
  })

  it('allows self-leave on DELETE /organization/members when JWT email is stale but DB email matches', async () => {
    state.dbEmail = 'updated@example.com'
    expect((await call(organizationRouter, 'DELETE', '/members', { orgId: ORG_ID, email: 'Updated@Example.com' })).status).toBe(200)
    expect((await call(organizationRouter, 'DELETE', '/members', { orgId: ORG_ID, email: 'customer@example.com' })).status).toBe(402)
    state.dbEmail = 'other@example.com'
    expect((await call(organizationRouter, 'DELETE', '/members', { orgId: ORG_ID, email: 'Updated@Example.com' })).status).toBe(402)
  })

  it('lets a paid org through and gates nothing without Stripe', async () => {
    state.rows.set(`app:${APP_ID}`, billingRow())
    expect((await call(appRouter, 'PUT', `/${APP_ID}`, { name: 'Renamed' })).status).toBe(200)
    state.rows.set(`app:${APP_ID}`, canceledRow)
    state.stripe = false
    expect((await call(appRouter, 'PUT', `/${APP_ID}`, { name: 'Renamed' })).status).toBe(200)
  })

  it('falls through to the route for callers without read access', async () => {
    state.canRead = false
    expect((await call(appRouter, 'PUT', `/${APP_ID}`, { name: 'Renamed' })).status).toBe(200)
  })

  it('blocks POST /app even when the new app_id does not exist yet or query passes a bogus app_id', async () => {
    expect((await call(appRouter, 'POST', '/?app_id=does.not.exist', { owner_org: ORG_ID, app_id: 'com.example.brand-new', name: 'New App' })).status).toBe(402)
  })

  it('normalizes noncanonical PostgreSQL UUID spellings on POST /app and helper parsers', async () => {
    expect(gate.normalizePgUuid(ORG_ID)).toBe(ORG_ID)
    expect(gate.normalizePgUuid(ORG_ID.replaceAll('-', '').toUpperCase())).toBe(ORG_ID)
    expect(gate.normalizePgUuid(`{${ORG_ID}}`)).toBe(ORG_ID)
    expect(gate.normalizePgUuid('0000-0000-0000-4000-8000-0000-0000-0001')).toBe(ORG_ID)
    expect(gate.normalizePgUuid(`  ${ORG_ID}  `)).toBe(ORG_ID)
    expect(gate.normalizePgUuid('00-00-00-00-00-00-40-00-80-00-00-00-00-00-00-01')).toBeNull()
    expect(gate.normalizePgUuid('00000000--0000-4000-8000-000000000001')).toBeNull()
    expect(gate.normalizePgUuid(`{${ORG_ID}`)).toBeNull()
    expect(gate.normalizePgUuid(`urn:uuid:${ORG_ID}`)).toBeNull()
    expect(gate.normalizePgUuid('not-a-uuid')).toBeNull()

    expect(gate.normalizePgPositiveBigInt('42')).toBe(42n)
    expect(gate.normalizePgPositiveBigInt('+42')).toBe(42n)
    expect(gate.normalizePgPositiveBigInt('000000000000000000042')).toBe(42n)
    expect(gate.normalizePgPositiveBigInt('1_000')).toBe(1000n)
    expect(gate.normalizePgPositiveBigInt('+4_2')).toBe(42n)
    expect(gate.normalizePgPositiveBigInt('0x2a')).toBe(42n)
    expect(gate.normalizePgPositiveBigInt('+0x2a')).toBe(42n)
    expect(gate.normalizePgPositiveBigInt('0X2A')).toBe(42n)
    expect(gate.normalizePgPositiveBigInt('0x_2a')).toBe(42n)
    expect(gate.normalizePgPositiveBigInt('0x2_a')).toBe(42n)
    expect(gate.normalizePgPositiveBigInt(`0x${'0'.repeat(300)}2a`)).toBe(42n)
    expect(gate.normalizePgPositiveBigInt('0o52')).toBe(42n)
    expect(gate.normalizePgPositiveBigInt('+0o_5_2')).toBe(42n)
    expect(gate.normalizePgPositiveBigInt('0b101010')).toBe(42n)
    expect(gate.normalizePgPositiveBigInt('+0b_101_010')).toBe(42n)
    expect(gate.normalizePgPositiveBigInt('9223372036854775807')).toBe(9223372036854775807n)
    expect(gate.normalizePgPositiveBigInt('0x7fffffffffffffff')).toBe(9223372036854775807n)
    expect(gate.normalizePgPositiveBigInt('0o777777777777777777777')).toBe(9223372036854775807n)
    expect(gate.normalizePgPositiveBigInt('0b0111111111111111111111111111111111111111111111111111111111111111')).toBe(9223372036854775807n)
    expect(gate.normalizePgPositiveBigInt('0')).toBeNull()
    expect(gate.normalizePgPositiveBigInt('-1')).toBeNull()
    expect(gate.normalizePgPositiveBigInt('9223372036854775808')).toBeNull()
    expect(gate.normalizePgPositiveBigInt('1__000')).toBeNull()
    expect(gate.normalizePgPositiveBigInt('_42')).toBeNull()
    expect(gate.normalizePgPositiveBigInt('42_')).toBeNull()
    expect(gate.normalizePgPositiveBigInt('0x')).toBeNull()
    expect(gate.normalizePgPositiveBigInt('0x2a_')).toBeNull()
    expect(gate.normalizePgPositiveBigInt('0x__2a')).toBeNull()
    expect(gate.normalizePgPositiveBigInt('0x8000000000000000')).toBeNull()
    expect(gate.normalizePgPositiveBigInt('0o8')).toBeNull()
    expect(gate.normalizePgPositiveBigInt('0o1000000000000000000000')).toBeNull()
    expect(gate.normalizePgPositiveBigInt('0b2')).toBeNull()
    expect(gate.normalizePgPositiveBigInt('0x0')).toBeNull()
    expect(gate.normalizePgPositiveBigInt('0o0')).toBeNull()
    expect(gate.normalizePgPositiveBigInt('0b0')).toBeNull()
    expect(gate.normalizePgPositiveBigInt('+0_0')).toBeNull()
    expect(gate.normalizePgPositiveBigInt('1e5')).toBeNull()

    for (const ownerOrg of [
      ORG_ID.replaceAll('-', ''),
      `{${ORG_ID}}`,
      '0000-0000-0000-4000-8000-0000-0000-0001',
    ]) {
      expect((await call(appRouter, 'POST', '/', { owner_org: ownerOrg, app_id: 'com.example.brand-new', name: 'New App' })).status).toBe(402)
    }
  })

  it('blocks multi-target smuggling when query passes a bogus app_id and body holds an unpaid app_id', async () => {
    const appTargets = await gate.billingTargetsFromRequest({
      req: {
        method: 'POST',
        param: () => undefined,
        query: () => ({ app_id: 'does.not.exist' }),
        header: () => 'application/json',
        raw: new Request('https://api.capgo.app/channel?app_id=does.not.exist', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ app_id: APP_ID }),
        }),
      },
    } as unknown as Context)
    expect(appTargets).toEqual([{ appId: APP_ID }, { appId: 'does.not.exist' }])
  })

  it('denies dual-scope CLI requests with 402 when org_id is unpaid even if app_id does not exist yet', async () => {
    const dualScopeRouter = new Hono<any>()
    dualScopeRouter.use('*', async (c, next) => {
      c.set('auth', { userId: USER_ID, authType: 'jwt', jwt: 'token', apikey: null })
      await next()
    })
    dualScopeRouter.post('/private/cli/storage/icon', gate.orgBillingGate(), c => c.json({ ok: true }))
    const res = await dualScopeRouter.request('/private/cli/storage/icon', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ app_id: 'com.example.new-app', org_id: ORG_ID }),
    })
    expect(res.status).toBe(402)
  })

  it('classifies expiry-job-canceled zero-length direct-offer trials as trial_card_required', () => {
    expect(gate.evaluateOrgBillingAccess(billingRow({
      stripe_status: 'canceled',
      paid_at: null,
      trial_at: PAST,
      canceled_at: PAST,
    }), { now: NOW, requiresCardForTrial: true })).toMatchObject({ allowed: false, billingState: 'trial_card_required' })
  })

  it('matches SQL UTC calendar-day trial expiry boundary (same-day trial is expired)', () => {
    expect(gate.evaluateOrgBillingAccess(billingRow({
      stripe_status: 'created',
      paid_at: null,
      trial_at: '2026-06-15T23:59:59.000Z',
    }), { now: new Date('2026-06-15T00:00:01.000Z') })).toMatchObject({ allowed: false, trialActive: false, billingState: 'trial_expired' })
  })

  it('blocks 0-org callers when orgBillingGate sets requireAtLeastOneOrg', async () => {
    const strictRouter = new Hono<any>()
    strictRouter.use('*', async (c, next) => {
      c.set('auth', { userId: USER_ID, authType: 'jwt', jwt: 'token', apikey: null })
      await next()
    })
    strictRouter.get('/models', gate.orgBillingGate({ resolve: () => null, userFallback: true, requireAtLeastOneOrg: true }), c => c.json({ ok: true }))
    expect((await call(strictRouter, 'GET', '/models')).status).toBe(402)
    state.userRows = [{ ...billingRow({ org_id: OTHER_ORG_ID }), membership_expires_at: null }]
    expect((await call(strictRouter, 'GET', '/models')).status).toBe(200)
  })

  it('keeps API key listing and revocation free of the paywall', () => {
    const source = (file: string) => readFileSync(new URL(`../backend/functions/_backend/public/apikey/${file}`, import.meta.url), 'utf8')
    expect(source('get.ts')).not.toContain('org_billing_gate')
    expect(source('delete.ts')).not.toContain('org_billing_gate')
    expect(source('post.ts')).toContain('partitionOrgIdsByBilling')
    expect(source('put.ts')).toContain('requireOrgsBillingActive')
  })

  it('keeps global roles catalog and webhook deletion open while enforcing strict assistant and post-auth billing gates', () => {
    const read = (path: string) => readFileSync(new URL(`../backend/functions/_backend/${path}`, import.meta.url), 'utf8')
    expect(read('private/roles.ts')).not.toContain('org_billing_gate')
    expect(read('public/webhooks/index.ts')).toContain('app.delete(\'/\', middlewareAuth(), async')
    expect(read('private/assistant.ts')).toContain('requireAtLeastOneOrg: true')
    const customDomains = read('private/custom_domains.ts')
    expect(customDomains.indexOf('await authorize(c)')).toBeGreaterThan(-1)
    expect(customDomains.indexOf('requireOrgBillingActive(c, { orgId }, { callerAuthorized: true })')).toBeGreaterThan(customDomains.indexOf('const orgId = await authorize(c)'))
    const notificationStats = read('private/org_notification_stats.ts')
    expect(notificationStats.indexOf('checkPermission(c, \'org.read\'')).toBeGreaterThan(-1)
    expect(notificationStats.indexOf('requireOrgBillingActive(c, { orgId }, { callerAuthorized: true })')).toBeGreaterThan(notificationStats.indexOf('checkPermission(c, \'org.read\''))
  })
})
