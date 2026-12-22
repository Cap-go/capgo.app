import { describe, expect, it, vi } from 'vitest'
import { mockPgClient } from './support/reylo-mock-client.ts'

vi.mock('../supabase/functions/_backend/utils/utils.ts', async () => ({
  ...(await vi.importActual<typeof import('../supabase/functions/_backend/utils/utils.ts')>('../supabase/functions/_backend/utils/utils.ts')),
  isStripeConfigured: () => true,
}))

const billingGate = vi.hoisted(() => ({
  requireOrgBillingActive: vi.fn(async () => undefined),
  listUserOrgBillingRows: vi.fn(async () => [] as Array<Record<string, unknown>>),
  throwOrgBillingRequired: vi.fn(async (_c: unknown, row: { org_id: string }) => {
    throw Object.assign(new Error('Payment required'), { status: 402, orgId: row.org_id })
  }),
}))
vi.mock('../supabase/functions/_backend/utils/org_billing_gate.ts', async importOriginal => ({
  ...(await importOriginal<typeof import('../supabase/functions/_backend/utils/org_billing_gate.ts')>()),
  requireOrgBillingActive: billingGate.requireOrgBillingActive,
  listUserOrgBillingRows: billingGate.listUserOrgBillingRows,
  throwOrgBillingRequired: billingGate.throwOrgBillingRequired,
}))

const { statisticsTestUtils } = await import('../supabase/functions/_backend/public/statistics/index.ts')

const ORG_1 = '00000000-0000-4000-8000-000000000001'
const ORG_2 = '00000000-0000-4000-8000-000000000002'
const ORG_3 = '00000000-0000-4000-8000-000000000003'

function parsePgTextArray(raw: unknown): string[] {
  if (Array.isArray(raw))
    return raw as string[]
  if (typeof raw === 'string')
    return raw.replace(/^\{|\}$/g, '').split(',').filter(Boolean).map(s => s.replace(/^"|"$/g, ''))
  return []
}

function fakeDb(status: Record<string, boolean | null> | Error) {
  const calls: unknown[][] = []
  const client = mockPgClient(async (_text, values) => {
    const orgIds = parsePgTextArray(values?.[0])
    calls.push([orgIds])
    if (status instanceof Error)
      throw status
    // Like PostgreSQL: WITH ORDINALITY yields a bigint (string from pg), uuids come back lowercased.
    return {
      rows: orgIds.map((orgId, index) => ({
        ord: String(index + 1),
        is_paying_and_good_plan_org: status[orgId.toLowerCase()] ?? null,
      })),
    }
  })
  const db = async <T>(runQuery: (c: any) => Promise<T>) => runQuery(client)
  return { db: db as any, calls }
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

describe('statistics organization access batch', () => {
  const c = { get: () => undefined } as any

  it.concurrent('checks every organization in one read', async () => {
    const { db, calls } = fakeDb({ [ORG_1]: true, [ORG_2]: true, [ORG_3]: true })
    await expect(statisticsTestUtils.checkOrganizationsAccess(c, [ORG_1, ORG_2, ORG_3], db)).resolves.toBeUndefined()
    expect(calls).toEqual([[[ORG_1, ORG_2, ORG_3]]])
  })

  it.concurrent('fails with 402 on the first organization that is not paying, in order', async () => {
    const { db } = fakeDb({ [ORG_1]: true, [ORG_2]: false, [ORG_3]: null })
    expect(await errorOf(statisticsTestUtils.checkOrganizationsAccess(c, [ORG_1, ORG_2, ORG_3], db))).toMatchObject({
      status: 402,
      code: 'subscription_required',
      moreInfo: { orgId: ORG_2, isPayingAndGoodPlan: false },
    })

    const { db: nullDb } = fakeDb({ [ORG_1]: true, [ORG_3]: null })
    expect(await errorOf(statisticsTestUtils.checkOrganizationsAccess(c, [ORG_3, ORG_1], nullDb))).toMatchObject({
      status: 402,
      moreInfo: { orgId: ORG_3, isPayingAndGoodPlan: null },
    })
  })

  it.concurrent('accepts an uppercase organization id', async () => {
    const upper = 'ABCDEF00-0000-4000-8000-000000000001'
    const { db } = fakeDb({ [upper.toLowerCase()]: true })
    await expect(statisticsTestUtils.checkOrganizationsAccess(c, [upper], db)).resolves.toBeUndefined()
  })

  it.concurrent('fails with 404 when the status read fails', async () => {
    const { db } = fakeDb(new Error('boom'))
    expect(await errorOf(statisticsTestUtils.checkOrganizationsAccess(c, [ORG_1, ORG_2], db))).toMatchObject({
      status: 404,
      code: 'organization_not_found',
    })
  })

  it.concurrent('skips the read when there is no organization', async () => {
    const { db, calls } = fakeDb({})
    await statisticsTestUtils.checkOrganizationsAccess(c, [], db)
    expect(calls).toHaveLength(0)
  })
})

describe('statistics console session paywall', () => {
  const c = { get: () => undefined } as any

  it('checks the app org billing for console sessions instead of skipping it', async () => {
    billingGate.requireOrgBillingActive.mockClear()
    let reads = 0
    const db = (async () => {
      reads++
      return [{ owner_org: ORG_1 }]
    }) as any
    const jwtAuth = { userId: 'user', authType: 'jwt', apikey: null, jwt: 'token' } as any
    await expect(statisticsTestUtils.getStatsAppOwnerOrgOrThrow(c, jwtAuth, 'com.example.app', db)).resolves.toBe(ORG_1)
    expect(billingGate.requireOrgBillingActive).toHaveBeenCalledWith(c, { orgId: ORG_1 }, { code: 'subscription_required', callerAuthorized: true })
    // Only the owner lookup: the API key paying/good-plan read is not used for console sessions.
    expect(reads).toBe(1)
  })

  it('propagates the 402 of an unpaid org', async () => {
    billingGate.requireOrgBillingActive.mockRejectedValueOnce(Object.assign(new Error('Payment required'), { status: 402 }))
    const db = (async () => [{ owner_org: ORG_1 }]) as any
    const jwtAuth = { userId: 'user', authType: 'jwt', apikey: null, jwt: 'token' } as any
    await expect(statisticsTestUtils.getStatsAppOwnerOrgOrThrow(c, jwtAuth, 'com.example.app', db)).rejects.toMatchObject({ status: 402 })
  })

  it('keeps org usage reads open for console JWT sessions while gating API keys', async () => {
    billingGate.requireOrgBillingActive.mockClear()
    const { db, calls } = fakeDb({ [ORG_1]: false })
    const jwtAuth = { userId: 'user', authType: 'jwt', apikey: null, jwt: 'token' } as any
    const apikeyAuth = { userId: 'user', authType: 'apikey', apikey: { id: 1 }, jwt: null } as any

    await expect(statisticsTestUtils.checkOrganizationStatsAccess(c, jwtAuth, ORG_1, db)).resolves.toBeUndefined()
    expect(billingGate.requireOrgBillingActive).not.toHaveBeenCalled()
    expect(calls).toHaveLength(0)

    expect(await errorOf(statisticsTestUtils.checkOrganizationStatsAccess(c, apikeyAuth, ORG_1, db))).toMatchObject({
      status: 402,
      code: 'subscription_required',
      moreInfo: { orgId: ORG_1, isPayingAndGoodPlan: false },
    })
  })

  it('ignores pending invitations when filtering console /user stats orgs by billing', async () => {
    const rowFor = (orgId: string, stripe_status: string) => ({
      org_id: orgId,
      org_created_at: '2026-01-01T00:00:00.000Z',
      created_by: 'owner',
      has_usage_credits: false,
      stripe_status,
      is_good_plan: stripe_status === 'succeeded',
      trial_at: null,
      paid_at: stripe_status === 'succeeded' ? '2026-01-01T00:00:00.000Z' : null,
      provisioned_at: '2026-01-01T00:00:00.000Z',
      canceled_at: stripe_status === 'canceled' ? '2026-02-01T00:00:00.000Z' : null,
      subscription_id: 'sub_123',
    })

    // Only a pending invite (not returned by listUserOrgBillingRows): no 402 billing oracle.
    billingGate.listUserOrgBillingRows.mockResolvedValueOnce([])
    billingGate.throwOrgBillingRequired.mockClear()
    const inviteOnly = [ORG_1]
    await expect(statisticsTestUtils.filterUserStatsOrgIdsByBilling(c, 'user-1', inviteOnly)).resolves.toBeUndefined()
    expect(billingGate.throwOrgBillingRequired).not.toHaveBeenCalled()

    // Mixed live unpaid org + pending invite: only the live unpaid org can trigger 402.
    billingGate.listUserOrgBillingRows.mockResolvedValueOnce([rowFor(ORG_2, 'canceled')])
    await expect(statisticsTestUtils.filterUserStatsOrgIdsByBilling(c, 'user-1', [ORG_1, ORG_2])).rejects.toMatchObject({ status: 402, orgId: ORG_2 })
    expect(billingGate.throwOrgBillingRequired).toHaveBeenCalledWith(c, expect.objectContaining({ org_id: ORG_2 }), { code: 'subscription_required' })

    // Mixed live paid org + live unpaid org + pending invite: keeps only the live paid org.
    billingGate.listUserOrgBillingRows.mockResolvedValueOnce([rowFor(ORG_2, 'canceled'), rowFor(ORG_3, 'succeeded')])
    const mixed = [ORG_1, ORG_2, ORG_3]
    await expect(statisticsTestUtils.filterUserStatsOrgIdsByBilling(c, 'user-1', mixed)).resolves.toBeUndefined()
    expect(mixed).toEqual([ORG_3])
  })
})
