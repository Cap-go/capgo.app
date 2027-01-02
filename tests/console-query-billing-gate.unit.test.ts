import type { Context } from 'hono'
import type { ConsoleQueryRequest } from '../backend/functions/_backend/private/console_query_sql.ts'
import { HTTPException } from 'hono/http-exception'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { CONSOLE_RPCS, CONSOLE_TABLES } from '../backend/functions/_backend/utils/console_query_allowlist.ts'
import { mockPgClient } from './support/reylo-mock-client.ts'

const ORG_ID = '00000000-0000-4000-8000-000000000001'
const PAID_ORG_ID = '00000000-0000-4000-8000-000000000002'
const STRANGER_ORG_ID = '00000000-0000-4000-8000-000000000003'
const USER_ID = '00000000-0000-4000-8000-000000000010'
const APP_ID = 'com.example.app'
const UNPAID_APP_ID = 'com.example.unpaid'
const STRANGER_APP_ID = 'com.stranger.paid'

const state = vi.hoisted(() => ({
  stripe: true,
  userRows: [] as object[],
  throwOrg: vi.fn(),
  pgRows: new Map<string, object[]>(),
  pgQueries: [] as string[],
}))

vi.mock('../backend/functions/_backend/utils/utils.ts', async importOriginal => ({
  ...(await importOriginal<typeof import('../backend/functions/_backend/utils/utils.ts')>()),
  isStripeConfigured: () => state.stripe,
}))
vi.mock('../backend/functions/_backend/utils/org_billing_gate.ts', async importOriginal => ({
  ...(await importOriginal<typeof import('../backend/functions/_backend/utils/org_billing_gate.ts')>()),
  listUserOrgBillingRows: vi.fn(async () => state.userRows),
  throwOrgBillingRequired: state.throwOrg,
  withServicePg: vi.fn(async (_c: unknown, run: (pg: unknown) => Promise<unknown>) => run(mockPgClient(async (sql: string, params?: readonly unknown[]) => {
    state.pgQueries.push(sql)
    for (const [needle, rows] of state.pgRows.entries()) {
      if (!sql.includes(needle))
        continue
      const typed = rows as Record<string, unknown>[]
      const firstParam = Array.isArray(params?.[0]) ? params[0] : null
      if (!firstParam)
        return { rows: typed }
      if (/"?app_id"?\s*=\s*ANY\(/.test(sql))
        return { rows: typed.filter(row => firstParam.includes(row.app_id)) }
      if (/"?id"?\s*=\s*ANY\(/.test(sql)) {
        const wanted = new Set(firstParam.map(v => String(v).toLowerCase()))
        return { rows: typed.filter(row => wanted.has(String(row.id).toLowerCase())) }
      }
      return { rows: typed }
    }
    return { rows: [] }
  }))),
}))

const { classifyConsoleQueryBilling, consoleQueryBillingDenial, CONSOLE_BILLING_ERROR_CODE } = await import('../backend/functions/_backend/private/console_query_billing.ts')

function table(name: string, operations: Array<[string, ...unknown[]]>): ConsoleQueryRequest {
  return { kind: 'table', name, args: [], operations: operations.map(([method, ...args]) => ({ method, args })) }
}

function rpc(name: string, args: Record<string, unknown> = {}): ConsoleQueryRequest {
  return { kind: 'rpc', name, args: [args], operations: [] }
}

function context() {
  const values = new Map<string, unknown>([['requestId', 'request-id']])
  return { get: (key: string) => values.get(key), set: (key: string, value: unknown) => values.set(key, value), env: {} } as unknown as Context
}

const caller = { userId: USER_ID, jwt: 'token', claims: { sub: USER_ID, role: 'authenticated' } }

function paidRow(orgId = PAID_ORG_ID) {
  return { org_id: orgId, stripe_status: 'succeeded', has_usage_credits: false, trial_at: null }
}

function unpaidRow(orgId = ORG_ID) {
  return { org_id: orgId, stripe_status: 'canceled', has_usage_credits: false, trial_at: null }
}

function paymentRequiredFor(orgId: string) {
  return new HTTPException(402, {
    message: 'This organization\'s subscription is canceled. Choose a plan to keep using Capgo.',
    cause: { error: 'payment_required', moreInfo: { org_id: orgId, billing_state: 'canceled', requires_card_for_trial: false } },
  })
}

beforeEach(() => {
  state.stripe = true
  state.throwOrg.mockReset()
  state.userRows = []
  state.pgRows.clear()
  state.pgQueries = []
  state.pgRows.set('FROM public.apps', [{ id: '00000000-0000-4000-8000-0000000000aa', app_id: APP_ID, owner_org: PAID_ORG_ID }])
  state.throwOrg.mockImplementation(async (_c: unknown, row: { org_id: string }) => {
    throw paymentRequiredFor(row.org_id)
  })
})

describe('classifyConsoleQueryBilling', () => {
  it.each([
    ['app_versions', [['select', '*'], ['eq', 'app_id', APP_ID]]],
    ['channels', [['select', '*'], ['eq', 'app_id', APP_ID]]],
    ['deploy_history', [['select', '*'], ['eq', 'app_id', APP_ID]]],
    ['build_requests', [['select', '*'], ['eq', 'app_id', APP_ID]]],
    ['audit_logs', [['select', '*'], ['eq', 'org_id', ORG_ID]]],
    ['groups', [['select', '*'], ['eq', 'org_id', ORG_ID]]],
    ['role_bindings', [['select', '*'], ['eq', 'org_id', ORG_ID]]],
  ] as Array<[string, Array<[string, ...unknown[]]>]>)('gates every read of %s', (name, operations) => {
    expect(classifyConsoleQueryBilling(table(name, operations)).gated).toBe(true)
  })

  it('keeps read-only apikey role_bindings scope-label queries open while gating user/group reads, mutations, and operational embeds', () => {
    expect(classifyConsoleQueryBilling(table('role_bindings', [
      ['select', 'principal_id, scope_type, org_id, app_id, roles(name), apps(id, app_id, name)'],
      ['eq', 'principal_type', 'apikey'],
      ['in', 'principal_id', [USER_ID]],
    ]))).toEqual({ gated: false, targets: [], versionIds: [] })
    expect(classifyConsoleQueryBilling(table('role_bindings', [
      ['select', 'id, principal_type, principal_id, scope_type, org_id, app_id, role_id, roles(name), apps(id, app_id, name)'],
      ['eq', 'principal_type', 'apikey'],
      ['in', 'principal_id', [USER_ID]],
    ]))).toEqual({ gated: false, targets: [], versionIds: [] })
    expect(classifyConsoleQueryBilling(table('role_bindings', [['select', '*'], ['eq', 'principal_type', 'user']])).gated).toBe(true)
    expect(classifyConsoleQueryBilling(table('role_bindings', [['select', 'id, roles(role_bindings(*))'], ['eq', 'principal_type', 'apikey']])).gated).toBe(true)
    expect(classifyConsoleQueryBilling(table('role_bindings', [['select', 'id, apps(channels(*))'], ['eq', 'principal_type', 'apikey']])).gated).toBe(true)
    expect(classifyConsoleQueryBilling(table('role_bindings', [['delete'], ['eq', 'principal_type', 'apikey']])).gated).toBe(true)
  })

  it.each(['orgs', 'users', 'user_security', 'usage_credit_ledger', 'org_users'])('keeps %s open', (name) => {
    expect(classifyConsoleQueryBilling(table(name, [['select', '*']]))).toEqual({ gated: false, targets: [], versionIds: [] })
    expect(classifyConsoleQueryBilling(table(name, [['delete'], ['eq', 'id', 1]])).gated).toBe(false)
  })

  it('keeps apps and apikeys reads and deletes open but gates their writes', () => {
    for (const name of ['apps', 'apikeys']) {
      expect(classifyConsoleQueryBilling(table(name, [['select', '*']])).gated).toBe(false)
      expect(classifyConsoleQueryBilling(table(name, [['delete'], ['eq', 'id', 1]])).gated).toBe(false)
      expect(classifyConsoleQueryBilling(table(name, [['insert', { name: 'x' }]])).gated).toBe(true)
      expect(classifyConsoleQueryBilling(table(name, [['update', { name: 'x' }], ['eq', 'id', 1]])).gated).toBe(true)
      expect(classifyConsoleQueryBilling(table(name, [['upsert', { name: 'x' }]])).gated).toBe(true)
    }
  })

  it('reads the scope from eq, in, match, filter and written rows, excluding WHERE filters on insert/upsert', () => {
    expect(classifyConsoleQueryBilling(table('channels', [['select', '*'], ['eq', 'app_id', APP_ID]])).targets).toEqual([{ appId: APP_ID }])
    expect(classifyConsoleQueryBilling(table('channels', [['select', '*'], ['in', 'app_id', [APP_ID, 'com.example.other']]])).targets).toEqual([{ appId: APP_ID }, { appId: 'com.example.other' }])
    expect(classifyConsoleQueryBilling(table('app_versions', [['select', '*'], ['match', { owner_org: ORG_ID }]])).targets).toEqual([{ orgId: ORG_ID }])
    expect(classifyConsoleQueryBilling(table('channels', [['select', '*'], ['filter', 'app_id', 'in', `(${APP_ID})`]])).targets).toEqual([{ appId: APP_ID }])
    expect(classifyConsoleQueryBilling(table('apps', [['insert', [{ app_id: APP_ID, owner_org: ORG_ID }]]])).targets).toEqual([{ appId: APP_ID }, { orgId: ORG_ID }])
    expect(classifyConsoleQueryBilling(table('version_manifest', [['select', '*'], ['eq', 'app_version_id', 42]])).versionIds).toEqual(['42'])
    expect(classifyConsoleQueryBilling(table('role_bindings', [['select', '*'], ['eq', 'app_id', ORG_ID]])).targets).toEqual([])

    const upsertPlan = classifyConsoleQueryBilling(table('channels', [
      ['upsert', { rbac_id: '00000000-0000-4000-8000-000000000099', name: 'x' }, { onConflict: 'rbac_id' }],
      ['eq', 'app_id', APP_ID],
    ]))
    expect(upsertPlan.targets).toEqual([])
    expect(upsertPlan.hasPositiveScopeConstraint).toBeUndefined()

    const insertManifestPlan = classifyConsoleQueryBilling(table('version_manifest', [
      ['insert', { file_name: 'index.html' }],
      ['eq', 'app_version_id', 42],
    ]))
    expect(insertManifestPlan.versionIds).toEqual([])
  })

  it('gates embeds of operational relations on open tables while keeping billing/org embeds open', () => {
    expect(classifyConsoleQueryBilling(table('apps', [['select', '*, owner_org(name, id)']])).gated).toBe(false)
    expect(classifyConsoleQueryBilling(table('orgs', [['select', 'created_at, stripe_info(paid_at, status)']])).gated).toBe(false)
    const appChannels = classifyConsoleQueryBilling(table('apps', [['select', 'app_id, channels(name)'], ['eq', 'app_id', APP_ID]]))
    expect(appChannels.gated).toBe(true)
    expect(appChannels.targets).toEqual([{ appId: APP_ID }])
    const orgAudit = classifyConsoleQueryBilling(table('orgs', [['select', 'id, nested:audit_logs!audit_logs_org_id_fkey(id)'], ['eq', 'id', ORG_ID]]))
    expect(orgAudit.gated).toBe(true)
    expect(orgAudit.targets).toEqual([{ orgId: ORG_ID }])
  })

  it('gates operational RPCs and reads their scope arguments', () => {
    expect(classifyConsoleQueryBilling(rpc('get_app_stats_refresh_state', { p_app_id: APP_ID }))).toEqual({
      gated: true,
      targets: [{ appId: APP_ID }],
      versionIds: [],
      hasPositiveScopeConstraint: true,
    })
    expect(classifyConsoleQueryBilling(rpc('get_update_daily_counts', { p_app_ids: [APP_ID], p_start: '2026-01-01', p_end: '2026-01-31' })).targets).toEqual([{ appId: APP_ID }])
    expect(classifyConsoleQueryBilling(rpc('invite_user_to_org_rbac', { org_id: ORG_ID, email: 'teammate@example.com', role_name: 'org_member' })).targets).toEqual([{ orgId: ORG_ID }])
    expect(classifyConsoleQueryBilling(rpc('transfer_app', { p_app_id: APP_ID, p_new_org_id: ORG_ID })).targets).toEqual([{ appId: APP_ID }, { orgId: ORG_ID }])
    expect(classifyConsoleQueryBilling(rpc('acknowledge_compatibility_event', { event_id: 1, note: '' }))).toEqual({
      gated: true,
      targets: [],
      versionIds: [],
      compatibilityEventIds: ['1'],
      hasPositiveScopeConstraint: true,
    })
  })

  it.each([
    'get_orgs_v7',
    'get_org_apps_with_last_upload',
    'is_paying_org',
    'find_best_plan_v3',
    'get_current_plan_name_org',
    'get_plan_usage_percent_detailed',
    'get_org_storage_usage',
    'get_account_removal_date',
    'delete_user',
    'restore_deleted_account',
    'is_account_disabled',
    'is_not_deleted',
    'is_platform_admin',
    'verify_mfa',
    'dismiss_getting_started',
    'verify_getting_started',
    'accept_invitation_to_org',
    'rbac_check_permission',
    'rbac_check_permission_direct',
    'rbac_check_permissions',
    'get_org_user_access_rbac',
    'get_app_access_rbac',
    'get_org_members',
    'get_org_members_rbac',
  ])('keeps the %s RPC open', (name) => {
    expect(classifyConsoleQueryBilling(rpc(name)).gated).toBe(false)
  })

  it('gates the channel override state like the overrides table', () => {
    expect(classifyConsoleQueryBilling(rpc('get_channel_permission_override_state', { p_app_id: APP_ID }))).toMatchObject({
      gated: true,
      targets: [{ appId: APP_ID }],
    })
  })

  it('covers tables and RPCs the console can reach', () => {
    for (const name of ['app_versions', 'channels', 'version_manifest', 'apps', 'apikeys'])
      expect(CONSOLE_TABLES.has(name)).toBe(true)
    for (const name of ['get_update_daily_counts', 'transfer_app', 'request_org_chart_refresh', 'update_org_member_role'])
      expect(CONSOLE_RPCS.has(name)).toBe(true)
  })
})

describe('consoleQueryBillingDenial', () => {
  it('is a no-op without Stripe', async () => {
    state.stripe = false
    state.userRows = [unpaidRow()]
    await expect(consoleQueryBillingDenial(context(), table('channels', [['select', '*'], ['eq', 'app_id', APP_ID]]), caller)).resolves.toBeNull()
    expect(state.throwOrg).not.toHaveBeenCalled()
  })

  it('never checks billing for open queries', async () => {
    state.userRows = [unpaidRow()]
    await expect(consoleQueryBillingDenial(context(), rpc('get_orgs_v7'), caller)).resolves.toBeNull()
    await expect(consoleQueryBillingDenial(context(), table('apps', [['delete'], ['eq', 'app_id', APP_ID]]), caller)).resolves.toBeNull()
    expect(state.throwOrg).not.toHaveBeenCalled()
  })

  it('returns a PostgREST-shaped 402 for an unpaid org', async () => {
    state.userRows = [unpaidRow()]
    const result = await consoleQueryBillingDenial(context(), table('channels', [['select', '*'], ['eq', 'app_id', APP_ID]]), caller)
    expect(result).toEqual({
      data: null,
      error: {
        message: 'This organization\'s subscription is canceled. Choose a plan to keep using Capgo.',
        code: CONSOLE_BILLING_ERROR_CODE,
        details: JSON.stringify({ org_id: ORG_ID, billing_state: 'canceled', requires_card_for_trial: false }),
      },
      count: null,
      status: 402,
    })
    expect(state.pgQueries).toHaveLength(0)
  })

  it('applies the build log paywall to both daily build time scopes', async () => {
    state.userRows = [paidRow(), unpaidRow()]
    state.pgRows.set('FROM public.apps', [
      { app_id: APP_ID, owner_org: PAID_ORG_ID },
      { app_id: UNPAID_APP_ID, owner_org: ORG_ID },
    ])
    const denial = (args: Record<string, string>) => consoleQueryBillingDenial(context(), rpc('get_build_time_daily_seconds', args), caller)
    expect(await denial({ p_app_id: APP_ID })).toBeNull()
    expect(await denial({ p_org_id: PAID_ORG_ID })).toBeNull()
    expect((await denial({ p_app_id: UNPAID_APP_ID }))?.status).toBe(402)
    expect((await denial({ p_org_id: ORG_ID }))?.status).toBe(402)
    expect((await denial({}))?.status).toBe(402)
  })

  it('lets a fully paid caller run gated queries without extra target lookups', async () => {
    state.userRows = [paidRow()]
    await expect(consoleQueryBillingDenial(context(), rpc('get_app_stats_refresh_state', { p_app_id: APP_ID }), caller)).resolves.toBeNull()
    expect(state.pgQueries).toHaveLength(0)
  })

  it('blocks unscoped operational queries when all caller orgs are unpaid', async () => {
    state.userRows = [unpaidRow()]
    const result = await consoleQueryBillingDenial(context(), table('group_members', [['select', '*']]), caller)
    expect(result?.status).toBe(402)
    expect(state.throwOrg).toHaveBeenCalledTimes(1)
  })

  it('prevents cross-tenant existence and billing oracles against strangers\' paid or unpaid targets', async () => {
    state.pgRows.set('FROM public.apps', [
      { id: '00000000-0000-4000-8000-0000000000aa', app_id: APP_ID, owner_org: PAID_ORG_ID },
      { id: '00000000-0000-4000-8000-0000000000bb', app_id: STRANGER_APP_ID, owner_org: STRANGER_ORG_ID },
    ])
    state.pgRows.set('FROM public.channels', [{ id: 99n, owner_org: STRANGER_ORG_ID, app_id: STRANGER_APP_ID }])

    for (const rows of [[unpaidRow()], [paidRow(), unpaidRow()]]) {
      state.userRows = rows
      const orgRes = await consoleQueryBillingDenial(context(), table('app_versions', [['select', '*'], ['eq', 'owner_org', STRANGER_ORG_ID]]), caller)
      const appRes = await consoleQueryBillingDenial(context(), table('channels', [['select', '*'], ['eq', 'app_id', STRANGER_APP_ID]]), caller)
      const chRes = await consoleQueryBillingDenial(context(), table('channels', [['select', '*'], ['eq', 'id', 99]]), caller)
      const missingRes = await consoleQueryBillingDenial(context(), table('channels', [['select', '*'], ['eq', 'app_id', 'com.missing.app']]), caller)
      for (const res of [orgRes, appRes, chRes, missingRes]) {
        expect(res?.status).toBe(402)
        expect(JSON.parse(res!.error!.details!)).toMatchObject({ org_id: ORG_ID })
      }
    }

    // Paid-only stranger querying another org gets null (no billing oracle).
    state.userRows = [paidRow()]
    expect(await consoleQueryBillingDenial(context(), table('app_versions', [['select', '*'], ['eq', 'owner_org', ORG_ID]]), caller)).toBeNull()
  })

  it('enforces all mixed-org scope, embed, upsert onConflict, and overflow guards', async () => {
    state.userRows = [paidRow(), unpaidRow()]
    state.pgRows.set('FROM public.apps', [
      { id: '00000000-0000-4000-8000-0000000000aa', app_id: APP_ID, owner_org: PAID_ORG_ID },
      { id: '00000000-0000-4000-8000-0000000000cc', app_id: UNPAID_APP_ID, owner_org: ORG_ID },
    ])

    // Unfiltered / widening without a positive scope constraint fails closed.
    expect((await consoleQueryBillingDenial(context(), table('channels', [['select', '*']]), caller))?.status).toBe(402)
    expect((await consoleQueryBillingDenial(context(), table('app_versions', [['select', '*'], ['or', `app_id.eq.${APP_ID},app_id.eq.other.app`]]), caller))?.status).toBe(402)
    expect((await consoleQueryBillingDenial(context(), table('channels', [['select', '*'], ['neq', 'app_id', 'other.app']]), caller))?.status).toBe(402)

    // Positive scope constraint + neq/or combined with AND only narrows within the verified paid app.
    expect(await consoleQueryBillingDenial(context(), table('app_versions', [['select', '*'], ['eq', 'app_id', APP_ID], ['neq', 'storage_provider', 'revert_to_builtin']]), caller)).toBeNull()
    expect(await consoleQueryBillingDenial(context(), table('app_versions', [['select', '*'], ['eq', 'app_id', APP_ID], ['or', 'status.eq.a,status.eq.b']]), caller)).toBeNull()

    // App-only unpaid org caller querying owner_org returns 402.
    expect((await consoleQueryBillingDenial(context(), table('app_versions', [['select', '*'], ['eq', 'owner_org', ORG_ID]]), caller))?.status).toBe(402)

    // Quoted/whitespace/unbalanced filter(..., 'in', ...) parity.
    expect(classifyConsoleQueryBilling(table('audit_logs', [['select', '*'], ['filter', 'org_id', 'in', `("${ORG_ID}")`]])).targets).toEqual([{ orgId: ORG_ID }])
    expect(classifyConsoleQueryBilling(table('audit_logs', [['select', '*'], ['filter', 'org_id', 'in', ` ( ${ORG_ID} ) `]])).targets).toEqual([{ orgId: ORG_ID }])
    expect(classifyConsoleQueryBilling(table('audit_logs', [['select', '*'], ['filter', 'org_id', ' in ', `("${ORG_ID}")`]])).targets).toEqual([{ orgId: ORG_ID }])
    expect(classifyConsoleQueryBilling(table('app_versions', [['select', '*'], ['filter', 'app_id', 'in', '("(","com.example.unpaid")']])).targets).toEqual([
      { appId: '(' },
      { appId: UNPAID_APP_ID },
    ])
    expect(classifyConsoleQueryBilling(table('app_versions', [['select', '*'], ['filter', 'app_id', 'in', '(),(,com.example.unpaid)']])).targets).toEqual([
      { appId: '),(' },
      { appId: UNPAID_APP_ID },
    ])
    expect((await consoleQueryBillingDenial(context(), table('app_versions', [['select', '*'], ['filter', 'app_id', 'in', '(),(,com.example.unpaid)']]), caller))?.status).toBe(402)
    expect((await consoleQueryBillingDenial(context(), table('audit_logs', [['select', '*'], ['filter', 'org_id', 'in', 'not-a-uuid']]), caller))?.status).toBe(402)

    // SET-only IDs on group_members or version_manifest do not stand in for WHERE scope on updates.
    const PAID_GROUP_ID = '00000000-0000-4000-8000-000000000099'
    const MISSING_GROUP_ID = '00000000-0000-4000-8000-000000000098'
    state.pgRows.set('FROM public.groups', [{ id: PAID_GROUP_ID, org_id: PAID_ORG_ID }])
    expect((await consoleQueryBillingDenial(context(), table('group_members', [['update', { group_id: PAID_GROUP_ID }], ['eq', 'user_id', USER_ID]]), caller))?.status).toBe(402)
    expect((await consoleQueryBillingDenial(context(), table('version_manifest', [['update', { app_version_id: 42 }]]), caller))?.status).toBe(402)

    // Pure insert/upsert scoped by resolved parent IDs with scoped onConflict succeeds on paid orgs.
    state.pgRows.set('FROM public.channels', [{ id: 7n, owner_org: PAID_ORG_ID, app_id: APP_ID }])
    expect(await consoleQueryBillingDenial(context(), table('channel_permission_overrides', [['upsert', { channel_id: 7, permission_key: 'channel.read', is_allowed: true }, { onConflict: 'principal_type,principal_id,channel_id,permission_key' }]]), caller)).toBeNull()
    expect(await consoleQueryBillingDenial(context(), table('group_members', [['insert', { group_id: PAID_GROUP_ID, user_id: USER_ID }]]), caller)).toBeNull()
    expect(await consoleQueryBillingDenial(context(), table('group_members', [['upsert', { group_id: PAID_GROUP_ID, user_id: USER_ID }, { onConflict: 'group_id,user_id', ignoreDuplicates: true }]]), caller)).toBeNull()
    // New app insert under paid org succeeds even though app_id does not exist yet.
    expect(await consoleQueryBillingDenial(context(), table('apps', [['insert', { app_id: 'com.new.app', owner_org: PAID_ORG_ID }]]), caller)).toBeNull()

    // Upsert with onConflict omitting scoped column or paired with ignored WHERE filter fails closed.
    expect((await consoleQueryBillingDenial(context(), table('channel_permission_overrides', [['upsert', { id: PAID_GROUP_ID, channel_id: 7, permission_key: 'channel.read', is_allowed: true }, { onConflict: 'id' }]]), caller))?.status).toBe(402)
    expect((await consoleQueryBillingDenial(context(), table('channel_permission_overrides', [['upsert', { id: PAID_GROUP_ID, channel_id: 7, permission_key: 'channel.read', is_allowed: true }, { onConflict: 'id' }], ['eq', 'channel_id', 7]]), caller))?.status).toBe(402)
    expect((await consoleQueryBillingDenial(context(), table('channel_permission_overrides', [['upsert', { channel_id: 7, permission_key: 'channel.read', is_allowed: true }]]), caller))?.status).toBe(402)
    expect((await consoleQueryBillingDenial(context(), table('group_members', [['upsert', { id: PAID_GROUP_ID, group_id: PAID_GROUP_ID, user_id: USER_ID }, { onConflict: 'id' }]]), caller))?.status).toBe(402)
    expect((await consoleQueryBillingDenial(context(), table('audit_logs', [['upsert', { id: PAID_GROUP_ID, org_id: PAID_ORG_ID }, { onConflict: 'id' }]]), caller))?.status).toBe(402)
    expect((await consoleQueryBillingDenial(context(), table('audit_logs', [['upsert', { id: PAID_GROUP_ID, org_id: PAID_ORG_ID }, { onConflict: 'id' }], ['eq', 'org_id', PAID_ORG_ID]]), caller))?.status).toBe(402)
    expect((await consoleQueryBillingDenial(context(), table('channels', [['upsert', { rbac_id: PAID_GROUP_ID, name: 'x', app_id: APP_ID, owner_org: PAID_ORG_ID }, { onConflict: 'rbac_id' }], ['eq', 'app_id', APP_ID]]), caller))?.status).toBe(402)
    expect((await consoleQueryBillingDenial(context(), table('group_members', [['insert', { group_id: MISSING_GROUP_ID, user_id: USER_ID }]]), caller))?.status).toBe(402)

    // Unpaid parent ID on upsert returns 402.
    state.pgRows.set('FROM public.channels', [{ id: 7n, owner_org: ORG_ID, app_id: UNPAID_APP_ID }])
    expect((await consoleQueryBillingDenial(context(), table('channel_permission_overrides', [['upsert', { channel_id: 7, permission_key: 'channel.read', is_allowed: true }, { onConflict: 'principal_type,principal_id,channel_id,permission_key' }]]), caller))?.status).toBe(402)

    // Same-scope nested operational embeds stay allowed for paid apps and fail on unpaid apps.
    const channelOverrideSelect = 'device_id, app_id, channel_id ( name, id, version:app_versions!channels_version_fkey( name, id ) ), created_at, updated_at'
    expect(await consoleQueryBillingDenial(context(), table('channel_devices', [['select', channelOverrideSelect], ['eq', 'app_id', APP_ID], ['eq', 'device_id', 'device-1']]), caller)).toBeNull()
    expect((await consoleQueryBillingDenial(context(), table('channel_devices', [['select', channelOverrideSelect], ['eq', 'app_id', UNPAID_APP_ID], ['eq', 'device_id', 'device-1']]), caller))?.status).toBe(402)

    // Cross-tenant nested embeds and FK constraint hints fail closed for mixed-org callers.
    expect((await consoleQueryBillingDenial(context(), table('org_users', [['select', 'org_id, users(org_users(orgs(channels(*))))'], ['eq', 'org_id', PAID_ORG_ID]]), caller))?.status).toBe(402)
    expect((await consoleQueryBillingDenial(context(), table('role_bindings', [['select', 'id, roles(role_bindings(*))'], ['eq', 'org_id', PAID_ORG_ID]]), caller))?.status).toBe(402)
    expect((await consoleQueryBillingDenial(context(), table('channel_devices', [['select', 'id, channel_id(id, channel_permission_overrides(permissions(channel_permission_overrides(*))))'], ['eq', 'app_id', APP_ID]]), caller))?.status).toBe(402)
    expect((await consoleQueryBillingDenial(context(), table('apps', [['select', 'id, owner_org(id, stripe_info(orgs(channels(*))))'], ['eq', 'app_id', APP_ID]]), caller))?.status).toBe(402)
    expect((await consoleQueryBillingDenial(context(), table('orgs', [['select', 'id, x:orgs!channels_app_id_fkey(*)']]), caller))?.status).toBe(402)
    expect((await consoleQueryBillingDenial(context(), table('apps', [['update', { owner_org: PAID_ORG_ID }]]), caller))?.status).toBe(402)
    expect((await consoleQueryBillingDenial(context(), table('roles', [['select', 'id, role_bindings(*)']]), caller))?.status).toBe(402)
    // Unlisted depth-0 edges (parent_binding_id, channel child tables) and nesting under terminal edges fail closed.
    expect((await consoleQueryBillingDenial(context(), table('role_bindings', [['select', 'parent_binding_id(orgs(channels(*)))'], ['eq', 'org_id', PAID_ORG_ID]]), caller))?.status).toBe(402)
    expect((await consoleQueryBillingDenial(context(), table('role_bindings', [['select', 'parent_binding_id(*)'], ['eq', 'org_id', PAID_ORG_ID]]), caller))?.status).toBe(402)
    expect((await consoleQueryBillingDenial(context(), table('role_bindings', [['select', 'parent:role_bindings!role_bindings_parent_binding_id_fkey(*)'], ['eq', 'org_id', PAID_ORG_ID]]), caller))?.status).toBe(402)
    expect((await consoleQueryBillingDenial(context(), table('channels', [['select', 'id, channel_devices(*)'], ['eq', 'app_id', APP_ID]]), caller))?.status).toBe(402)
    expect((await consoleQueryBillingDenial(context(), table('channels', [['select', 'id, channel_permission_overrides(*)'], ['eq', 'app_id', APP_ID]]), caller))?.status).toBe(402)
    expect((await consoleQueryBillingDenial(context(), table('channels', [['select', 'id, deploy_history(*)'], ['eq', 'app_id', APP_ID]]), caller))?.status).toBe(402)
    expect((await consoleQueryBillingDenial(context(), table('channels', [['select', 'id, version:app_versions!channels_version_fkey(id, orgs(id))'], ['eq', 'app_id', APP_ID]]), caller))?.status).toBe(402)
    // Allowed terminal channel version/rollout embeds stay open for paid apps.
    expect(await consoleQueryBillingDenial(context(), table('channels', [['select', 'id, version:app_versions!channels_version_fkey(name), rollout:app_versions!channels_rollout_version_fkey(name)'], ['eq', 'app_id', APP_ID]]), caller)).toBeNull()
    // HistoryTable.vue forward deploy_history embeds stay open for paid apps, block unpaid apps, and stay terminal.
    const channelHistorySelect = '*, version:version_id ( id, name, app_id, created_at, deleted )'
    const bundleHistorySelect = '*, version:version_id ( id, name, app_id, created_at, deleted ), channel:channel_id!inner ( id, name )'
    expect(await consoleQueryBillingDenial(context(), table('deploy_history', [['select', channelHistorySelect], ['eq', 'app_id', APP_ID]]), caller)).toBeNull()
    expect((await consoleQueryBillingDenial(context(), table('deploy_history', [['select', channelHistorySelect], ['eq', 'app_id', UNPAID_APP_ID]]), caller))?.status).toBe(402)
    expect(await consoleQueryBillingDenial(context(), table('deploy_history', [['select', bundleHistorySelect], ['eq', 'app_id', APP_ID]]), caller)).toBeNull()
    expect((await consoleQueryBillingDenial(context(), table('deploy_history', [['select', bundleHistorySelect], ['eq', 'app_id', UNPAID_APP_ID]]), caller))?.status).toBe(402)
    expect((await consoleQueryBillingDenial(context(), table('deploy_history', [['select', 'id, version:version_id(id, orgs(id))'], ['eq', 'app_id', APP_ID]]), caller))?.status).toBe(402)
    expect((await consoleQueryBillingDenial(context(), table('deploy_history', [['select', 'id, channel:channel_id!inner(id, orgs(id))'], ['eq', 'app_id', APP_ID]]), caller))?.status).toBe(402)
    expect(classifyConsoleQueryBilling(table('roles', [['select', 'id,name'], ['eq', 'is_assignable', true]]))).toEqual({ gated: false, targets: [], versionIds: [] })
    expect(await consoleQueryBillingDenial(context(), table('roles', [['select', 'id,name'], ['eq', 'is_assignable', true]]), caller)).toBeNull()
    // Plain read-only global roles catalog stays open even when all caller orgs are unpaid.
    state.userRows = [unpaidRow()]
    expect(await consoleQueryBillingDenial(context(), table('roles', [['select', 'id,name'], ['eq', 'is_assignable', true]]), caller)).toBeNull()
    state.userRows = [paidRow(), unpaidRow()]

    // 30 apps + 30 channel_ids are all resolved directly to org_ids without post-merge truncation.
    const thirtyApps = Array.from({ length: 30 }, (_, idx) => `com.example.p${idx + 1}`)
    const thirtyChannelIds = Array.from({ length: 30 }, (_, idx) => idx + 100)
    state.pgRows.set('FROM public.channels', thirtyChannelIds.map((id, idx) => ({ id: BigInt(id), owner_org: idx === 29 ? ORG_ID : PAID_ORG_ID, app_id: `com.example.c${id}` })))
    expect((await consoleQueryBillingDenial(context(), table('channel_devices', [['upsert', thirtyChannelIds.map((id, idx) => ({ channel_id: id, app_id: thirtyApps[idx] })), { onConflict: 'app_id,device_id' }]]), caller))?.status).toBe(402)
    state.pgRows.set('FROM public.channels', thirtyChannelIds.map(id => ({ id: BigInt(id), owner_org: PAID_ORG_ID, app_id: `com.example.c${id}` })))
    expect(await consoleQueryBillingDenial(context(), table('channel_devices', [['upsert', thirtyChannelIds.map((id, idx) => ({ channel_id: id, app_id: thirtyApps[idx] })), { onConflict: 'app_id,device_id' }]]), caller)).toBeNull()
    // Overflow (>50 writeIdFilters) and mixed unpaid app lists fail closed for mixed-org callers, while fully paid callers pass.
    const fiftyOneChannelIds = Array.from({ length: 51 }, (_, idx) => idx + 100)
    state.pgRows.set('FROM public.channels', fiftyOneChannelIds.map(id => ({ id: BigInt(id), owner_org: PAID_ORG_ID, app_id: `com.example.c${id}` })))
    expect((await consoleQueryBillingDenial(context(), table('channel_permission_overrides', [['upsert', fiftyOneChannelIds.map(id => ({ channel_id: id, permission_key: 'channel.read', is_allowed: true })), { onConflict: 'principal_type,principal_id,channel_id,permission_key' }]]), caller))?.status).toBe(402)
    const manyApps = Array.from({ length: 51 }, (_, idx) => `com.example.app${idx + 1}`)
    expect((await consoleQueryBillingDenial(context(), table('app_versions', [['select', '*'], ['in', 'app_id', [...manyApps, UNPAID_APP_ID]]]), caller))?.status).toBe(402)
    state.userRows = [paidRow()]
    expect(await consoleQueryBillingDenial(context(), table('app_versions', [['select', '*'], ['in', 'app_id', [...manyApps, 'com.example.app52']]]), caller)).toBeNull()
    expect(await consoleQueryBillingDenial(context(), table('org_users', [['select', 'org_id, users(org_users(orgs(channels(*))))'], ['eq', 'org_id', PAID_ORG_ID]]), caller)).toBeNull()

    // ID-only update on an unpaid channel returns 402.
    state.userRows = [paidRow(), unpaidRow()]
    state.pgRows.set('FROM public.channels', [{ id: 7n, owner_org: ORG_ID, app_id: UNPAID_APP_ID }])
    expect((await consoleQueryBillingDenial(context(), table('channels', [['update', { public: false }], ['eq', 'id', 7]]), caller))?.status).toBe(402)
  })

  it('resolves app_versions_meta, compatibility events, and enforces allMatched on audit_logs and role_bindings', async () => {
    state.userRows = [paidRow(), unpaidRow()]
    state.pgRows.set('FROM public.app_versions', [{ id: 11n, owner_org: PAID_ORG_ID, app_id: APP_ID }])
    expect(await consoleQueryBillingDenial(context(), table('app_versions_meta', [['select', '*'], ['in', 'id', [11]]]), caller)).toBeNull()
    expect(await consoleQueryBillingDenial(context(), table('app_versions_meta', [['select', '*'], ['eq', 'id', 11]]), caller)).toBeNull()
    state.pgRows.set('FROM public.app_versions', [{ id: 11n, owner_org: ORG_ID, app_id: UNPAID_APP_ID }])
    expect((await consoleQueryBillingDenial(context(), table('app_versions_meta', [['select', '*'], ['in', 'id', [11]]]), caller))?.status).toBe(402)

    // Channel audit_logs requires allMatched AND every resolved org in allowedOrgIds (no existence oracle).
    state.pgRows.set('FROM public.channels', [
      { id: 7n, owner_org: PAID_ORG_ID, app_id: APP_ID },
      { id: 99n, owner_org: STRANGER_ORG_ID, app_id: STRANGER_APP_ID },
    ])
    expect(await consoleQueryBillingDenial(context(), table('audit_logs', [['select', '*'], ['eq', 'table_name', 'channels'], ['eq', 'record_id', '7']]), caller)).toBeNull()
    const deletedChannelAuditRes = await consoleQueryBillingDenial(context(), table('audit_logs', [['select', '*'], ['eq', 'table_name', 'channels'], ['in', 'record_id', ['7', '999']]]), caller)
    const strangerChannelAuditRes = await consoleQueryBillingDenial(context(), table('audit_logs', [['select', '*'], ['eq', 'table_name', 'channels'], ['in', 'record_id', ['7', '99']]]), caller)
    expect(deletedChannelAuditRes?.status).toBe(402)
    expect(strangerChannelAuditRes?.status).toBe(402)
    expect(JSON.parse(deletedChannelAuditRes!.error!.details!)).toMatchObject({ org_id: ORG_ID })
    expect(JSON.parse(strangerChannelAuditRes!.error!.details!)).toMatchObject({ org_id: ORG_ID })
    expect((await consoleQueryBillingDenial(context(), table('audit_logs', [['select', '*'], ['eq', 'table_name', 'orgs'], ['eq', 'record_id', '7']]), caller))?.status).toBe(402)

    // Paired insertParentIdScoped write with own paid channel + stranger/missing channel returns identical 402.
    const missingParentWrite = await consoleQueryBillingDenial(context(), table('channel_permission_overrides', [['upsert', [
      { channel_id: 7, permission_key: 'channel.read', is_allowed: true },
      { channel_id: 999, permission_key: 'channel.read', is_allowed: true },
    ], { onConflict: 'principal_type,principal_id,channel_id,permission_key' }]]), caller)
    const strangerParentWrite = await consoleQueryBillingDenial(context(), table('channel_permission_overrides', [['upsert', [
      { channel_id: 7, permission_key: 'channel.read', is_allowed: true },
      { channel_id: 99, permission_key: 'channel.read', is_allowed: true },
    ], { onConflict: 'principal_type,principal_id,channel_id,permission_key' }]]), caller)
    expect(missingParentWrite?.status).toBe(402)
    expect(strangerParentWrite?.status).toBe(402)
    expect(JSON.parse(missingParentWrite!.error!.details!)).toMatchObject({ org_id: ORG_ID })
    expect(JSON.parse(strangerParentWrite!.error!.details!)).toMatchObject({ org_id: ORG_ID })

    // role_bindings requires allMatched AND every resolved org in allowedOrgIds.
    const PAID_RB_ID = '00000000-0000-4000-8000-0000000000d1'
    const NULL_ORG_RB_ID = '00000000-0000-4000-8000-0000000000d2'
    const STRANGER_RB_ID = '00000000-0000-4000-8000-0000000000d3'
    const MISSING_RB_ID = '00000000-0000-4000-8000-0000000000d4'
    state.pgRows.set('FROM public.role_bindings', [
      { id: PAID_RB_ID, org_id: PAID_ORG_ID },
      { id: NULL_ORG_RB_ID, org_id: null },
      { id: STRANGER_RB_ID, org_id: STRANGER_ORG_ID },
    ])
    expect(await consoleQueryBillingDenial(context(), table('role_bindings', [['select', '*'], ['eq', 'id', PAID_RB_ID]]), caller)).toBeNull()
    expect((await consoleQueryBillingDenial(context(), table('role_bindings', [['select', '*'], ['in', 'id', [PAID_RB_ID, NULL_ORG_RB_ID]]]), caller))?.status).toBe(402)
    const missingRbRes = await consoleQueryBillingDenial(context(), table('role_bindings', [['select', '*'], ['in', 'id', [PAID_RB_ID, MISSING_RB_ID]]]), caller)
    const strangerRbRes = await consoleQueryBillingDenial(context(), table('role_bindings', [['select', '*'], ['in', 'id', [PAID_RB_ID, STRANGER_RB_ID]]]), caller)
    expect(missingRbRes?.status).toBe(402)
    expect(strangerRbRes?.status).toBe(402)
    expect(JSON.parse(missingRbRes!.error!.details!)).toMatchObject({ org_id: ORG_ID })
    expect(JSON.parse(strangerRbRes!.error!.details!)).toMatchObject({ org_id: ORG_ID })

    // compatibility_events RPC and table scoping (paid ok, unpaid/mixed/stranger 402).
    state.pgRows.set('FROM public.compatibility_events', [{ id: 101n, org_id: PAID_ORG_ID }])
    expect(await consoleQueryBillingDenial(context(), rpc('acknowledge_compatibility_event', { event_id: 101, note: '' }), caller)).toBeNull()
    expect(await consoleQueryBillingDenial(context(), rpc('acknowledge_compatibility_events', { event_ids: [101], note: '' }), caller)).toBeNull()
    expect(await consoleQueryBillingDenial(context(), table('compatibility_events', [['select', '*'], ['eq', 'id', 101]]), caller)).toBeNull()

    state.pgRows.set('FROM public.compatibility_events', [
      { id: 101n, org_id: PAID_ORG_ID },
      { id: 102n, org_id: ORG_ID },
    ])
    expect((await consoleQueryBillingDenial(context(), rpc('acknowledge_compatibility_events', { event_ids: [101, 102], note: '' }), caller))?.status).toBe(402)
    expect((await consoleQueryBillingDenial(context(), table('compatibility_events', [['select', '*'], ['in', 'id', [101, 102]]]), caller))?.status).toBe(402)

    state.pgRows.set('FROM public.compatibility_events', [{ id: 103n, org_id: STRANGER_ORG_ID }])
    const strangerRes = await consoleQueryBillingDenial(context(), rpc('acknowledge_compatibility_event', { event_id: 103, note: '' }), caller)
    expect(strangerRes?.status).toBe(402)
    expect(JSON.parse(strangerRes!.error!.details!)).toMatchObject({ org_id: ORG_ID })
  })

  it('resolves manifest rows to their app', async () => {
    state.userRows = [paidRow(), unpaidRow()]
    state.pgRows.set('FROM public.app_versions', [{ id: 42n, owner_org: ORG_ID, app_id: UNPAID_APP_ID }])
    expect((await consoleQueryBillingDenial(context(), table('version_manifest', [['select', '*'], ['eq', 'app_version_id', 42]]), caller))?.status).toBe(402)
  })

  it('normalizes noncanonical PostgreSQL UUID and positive int8 spellings for mixed-org callers', async () => {
    state.userRows = [paidRow(), unpaidRow()]
    const PAID_APP_UUID = '00000000-0000-4000-8000-0000000000e0'
    const UNPAID_APP_UUID = '00000000-0000-4000-8000-0000000000e1'
    const PAID_RB_ID = '00000000-0000-4000-8000-0000000000e2'
    const UNPAID_RB_ID = '00000000-0000-4000-8000-0000000000e3'
    state.pgRows.set('FROM public.apps', [
      { id: PAID_APP_UUID, app_id: APP_ID, owner_org: PAID_ORG_ID },
      { id: UNPAID_APP_UUID, app_id: UNPAID_APP_ID, owner_org: ORG_ID },
    ])
    state.pgRows.set('FROM public.role_bindings', [
      { id: PAID_RB_ID, org_id: PAID_ORG_ID },
      { id: UNPAID_RB_ID, org_id: ORG_ID },
    ])
    state.pgRows.set('FROM public.app_versions', [
      { id: 41n, owner_org: PAID_ORG_ID, app_id: APP_ID },
      { id: 42n, owner_org: ORG_ID, app_id: UNPAID_APP_ID },
    ])
    state.pgRows.set('FROM public.channels', [
      { id: 7n, owner_org: PAID_ORG_ID, app_id: APP_ID },
      { id: 8n, owner_org: ORG_ID, app_id: UNPAID_APP_ID },
    ])

    // Paid-row counterparts prove spellings are normalized rather than merely rejected.
    expect(await consoleQueryBillingDenial(context(), table('apps', [['insert', { app_id: 'com.example.new', owner_org: PAID_ORG_ID.replaceAll('-', '') }]]), caller)).toBeNull()
    expect(await consoleQueryBillingDenial(context(), table('apps', [['update', { name: 'Renamed' }], ['eq', 'id', `{${PAID_APP_UUID}}`]]), caller)).toBeNull()
    expect(await consoleQueryBillingDenial(context(), table('role_bindings', [['select', '*'], ['eq', 'id', PAID_RB_ID.replaceAll('-', '')]]), caller)).toBeNull()
    for (const paidVersion of ['+41', '0x29', '0o51', '0b101001', '4_1'])
      expect(await consoleQueryBillingDenial(context(), table('version_manifest', [['select', '*'], ['eq', 'app_version_id', paidVersion]]), caller)).toBeNull()
    for (const paidChannel of ['+7', '0x7', '0o7', '0b111'])
      expect(await consoleQueryBillingDenial(context(), table('channels', [['select', '*'], ['eq', 'id', paidChannel]]), caller)).toBeNull()

    // Unpaid-row counterparts return 402 across all UUID and PostgreSQL 16+ int8 spellings.
    expect((await consoleQueryBillingDenial(context(), table('apps', [['insert', { app_id: 'com.example.new', owner_org: ORG_ID.replaceAll('-', '') }]]), caller))?.status).toBe(402)
    expect((await consoleQueryBillingDenial(context(), table('apps', [['update', { name: 'Renamed' }], ['eq', 'id', `{${UNPAID_APP_UUID}}`]]), caller))?.status).toBe(402)
    expect((await consoleQueryBillingDenial(context(), table('role_bindings', [['select', '*'], ['eq', 'id', UNPAID_RB_ID.replaceAll('-', '')]]), caller))?.status).toBe(402)
    for (const unpaidVersion of ['+42', '0x2a', '0o52', '0b101010', '4_2'])
      expect((await consoleQueryBillingDenial(context(), table('version_manifest', [['select', '*'], ['eq', 'app_version_id', unpaidVersion]]), caller))?.status).toBe(402)
    for (const unpaidChannel of ['+8', '0x8', '0o10', '0b1000'])
      expect((await consoleQueryBillingDenial(context(), table('channels', [['select', '*'], ['eq', 'id', unpaidChannel]]), caller))?.status).toBe(402)

    // Mixed-org write paths fail closed on unpaid radix literals and unparseable IDs while allowing paid radix writes.
    expect(await consoleQueryBillingDenial(context(), table('channel_devices', [['insert', { app_id: APP_ID, channel_id: '0x7' }]]), caller)).toBeNull()
    for (const blockedChannel of ['0x8', '0o10', '0b1000', 'not-a-bigint'])
      expect((await consoleQueryBillingDenial(context(), table('channel_devices', [['insert', { app_id: APP_ID, channel_id: blockedChannel }]]), caller))?.status).toBe(402)

    expect(await consoleQueryBillingDenial(context(), table('version_manifest', [['update', { app_version_id: '0x29' }], ['eq', 'app_version_id', 41]]), caller)).toBeNull()
    for (const blockedVersion of ['0x2a', 'not-a-bigint'])
      expect((await consoleQueryBillingDenial(context(), table('version_manifest', [['update', { app_version_id: blockedVersion }], ['eq', 'app_version_id', 41]]), caller))?.status).toBe(402)
  })

  it('applies the distinct-org billing cap after resolving bulk compatibility events, apps, and ID filters', async () => {
    state.userRows = [paidRow(), unpaidRow()]
    const paidOrgIds = Array.from({ length: 51 }, (_, idx) => `00000000-0000-4000-8000-1000${String(idx).padStart(8, '0')}`)
    const strangerOrgIds = Array.from({ length: 50 }, (_, idx) => `00000000-0000-4000-8000-2000${String(idx).padStart(8, '0')}`)

    // 1. acknowledge_compatibility_events: up to 500 events resolve before capping distinct caller orgs at 50.
    const fiveHundredEventIds = Array.from({ length: 500 }, (_, idx) => idx + 1)
    state.pgRows.set('FROM public.compatibility_events', fiveHundredEventIds.map(id => ({ id: BigInt(id), org_id: PAID_ORG_ID })))
    expect(await consoleQueryBillingDenial(context(), rpc('acknowledge_compatibility_events', { event_ids: fiveHundredEventIds, note: 'ok' }), caller)).toBeNull()

    state.pgRows.set('FROM public.compatibility_events', fiveHundredEventIds.map((id, idx) => ({ id: BigInt(id), org_id: idx === 499 ? ORG_ID : PAID_ORG_ID })))
    const unpaidLastEventRes = await consoleQueryBillingDenial(context(), rpc('acknowledge_compatibility_events', { event_ids: fiveHundredEventIds, note: 'mixed' }), caller)
    expect(unpaidLastEventRes?.status).toBe(402)
    expect(JSON.parse(unpaidLastEventRes!.error!.details!)).toMatchObject({ org_id: ORG_ID })

    const fiveHundredOneEventIds = Array.from({ length: 501 }, (_, idx) => idx + 1)
    state.pgRows.set('FROM public.compatibility_events', fiveHundredOneEventIds.map(id => ({ id: BigInt(id), org_id: PAID_ORG_ID })))
    expect((await consoleQueryBillingDenial(context(), rpc('acknowledge_compatibility_events', { event_ids: fiveHundredOneEventIds, note: 'too many' }), caller))?.status).toBe(402)

    state.userRows = [...paidOrgIds.map(orgId => paidRow(orgId)), unpaidRow()]
    state.pgRows.set('FROM public.compatibility_events', paidOrgIds.map((orgId, idx) => ({ id: BigInt(idx + 1), org_id: orgId })))
    expect((await consoleQueryBillingDenial(context(), rpc('acknowledge_compatibility_events', { event_ids: paidOrgIds.map((_, idx) => idx + 1), note: 'many orgs' }), caller))?.status).toBe(402)

    // 1 paid event + 50 stranger events vs 1 paid event + 50 missing events behave identically (no existence oracle).
    state.userRows = [paidRow(), unpaidRow()]
    const fiftyOneMixedIds = Array.from({ length: 51 }, (_, idx) => idx + 1)
    state.pgRows.set('FROM public.compatibility_events', [
      { id: 1n, org_id: PAID_ORG_ID },
      ...strangerOrgIds.map((orgId, idx) => ({ id: BigInt(idx + 2), org_id: orgId })),
    ])
    expect(await consoleQueryBillingDenial(context(), rpc('acknowledge_compatibility_events', { event_ids: fiftyOneMixedIds, note: 'strangers' }), caller)).toBeNull()
    state.pgRows.set('FROM public.compatibility_events', [{ id: 1n, org_id: PAID_ORG_ID }])
    expect(await consoleQueryBillingDenial(context(), rpc('acknowledge_compatibility_events', { event_ids: fiftyOneMixedIds, note: 'missing' }), caller)).toBeNull()

    // 2. Bulk app_id RPC queries (get_update_daily_counts): up to 1000 apps, 50 distinct caller orgs.
    const thousandApps = Array.from({ length: 1000 }, (_, idx) => `com.example.bulk${idx + 1}`)
    state.pgRows.set('FROM public.apps', thousandApps.map((appId, idx) => ({ id: `00000000-0000-4000-8000-3000${String(idx).padStart(8, '0')}`, app_id: appId, owner_org: PAID_ORG_ID })))
    expect(await consoleQueryBillingDenial(context(), rpc('get_update_daily_counts', { p_app_ids: thousandApps, p_start: '2026-01-01', p_end: '2026-01-31' }), caller)).toBeNull()

    const nineHundredNinetyNinePlusUnpaid = [...thousandApps.slice(0, 999), UNPAID_APP_ID]
    state.pgRows.set('FROM public.apps', [
      ...thousandApps.slice(0, 999).map((appId, idx) => ({ id: `00000000-0000-4000-8000-3000${String(idx).padStart(8, '0')}`, app_id: appId, owner_org: PAID_ORG_ID })),
      { id: '00000000-0000-4000-8000-300099999999', app_id: UNPAID_APP_ID, owner_org: ORG_ID },
    ])
    const unpaidLastAppRes = await consoleQueryBillingDenial(context(), rpc('get_update_daily_counts', { p_app_ids: nineHundredNinetyNinePlusUnpaid, p_start: '2026-01-01', p_end: '2026-01-31' }), caller)
    expect(unpaidLastAppRes?.status).toBe(402)
    expect(JSON.parse(unpaidLastAppRes!.error!.details!)).toMatchObject({ org_id: ORG_ID })

    const thousandOneApps = Array.from({ length: 1001 }, (_, idx) => `com.example.k${idx + 1}`)
    state.pgRows.set('FROM public.apps', thousandOneApps.map((appId, idx) => ({ id: `00000000-0000-4000-8000-4000${String(idx).padStart(8, '0')}`, app_id: appId, owner_org: PAID_ORG_ID })))
    expect((await consoleQueryBillingDenial(context(), rpc('get_update_daily_counts', { p_app_ids: thousandOneApps, p_start: '2026-01-01', p_end: '2026-01-31' }), caller))?.status).toBe(402)

    state.userRows = [...paidOrgIds.map(orgId => paidRow(orgId)), unpaidRow()]
    const fiftyOneOrgApps = paidOrgIds.map((_, idx) => `com.example.org${idx + 1}`)
    state.pgRows.set('FROM public.apps', fiftyOneOrgApps.map((appId, idx) => ({ id: `00000000-0000-4000-8000-5000${String(idx).padStart(8, '0')}`, app_id: appId, owner_org: paidOrgIds[idx]! })))
    expect(await consoleQueryBillingDenial(context(), rpc('get_update_daily_counts', { p_app_ids: fiftyOneOrgApps.slice(0, 50), p_start: '2026-01-01', p_end: '2026-01-31' }), caller)).toBeNull()
    expect((await consoleQueryBillingDenial(context(), rpc('get_update_daily_counts', { p_app_ids: fiftyOneOrgApps, p_start: '2026-01-01', p_end: '2026-01-31' }), caller))?.status).toBe(402)

    // 3. Bulk WHERE idFilters (channels/app_versions.in('id', ...)): up to 500 IDs, 50 distinct caller orgs.
    state.userRows = [paidRow(), unpaidRow()]
    const fiveHundredChannelIds = Array.from({ length: 500 }, (_, idx) => idx + 1)
    state.pgRows.set('FROM public.channels', fiveHundredChannelIds.map(id => ({ id: BigInt(id), owner_org: PAID_ORG_ID, app_id: APP_ID })))
    expect(await consoleQueryBillingDenial(context(), table('channels', [['select', 'id, disable_auto_update'], ['in', 'id', fiveHundredChannelIds]]), caller)).toBeNull()
    state.pgRows.set('FROM public.app_versions', fiveHundredChannelIds.map(id => ({ id: BigInt(id), owner_org: PAID_ORG_ID, app_id: APP_ID })))
    expect(await consoleQueryBillingDenial(context(), table('app_versions', [['select', 'id, min_update_version'], ['in', 'id', fiveHundredChannelIds]]), caller)).toBeNull()

    state.pgRows.set('FROM public.channels', fiveHundredChannelIds.map((id, idx) => ({ id: BigInt(id), owner_org: idx === 499 ? ORG_ID : PAID_ORG_ID, app_id: idx === 499 ? UNPAID_APP_ID : APP_ID })))
    expect((await consoleQueryBillingDenial(context(), table('channels', [['select', 'id, disable_auto_update'], ['in', 'id', fiveHundredChannelIds]]), caller))?.status).toBe(402)

    state.userRows = [...paidOrgIds.map(orgId => paidRow(orgId)), unpaidRow()]
    state.pgRows.set('FROM public.channels', paidOrgIds.map((orgId, idx) => ({ id: BigInt(idx + 1), owner_org: orgId, app_id: `com.example.c${idx + 1}` })))
    expect((await consoleQueryBillingDenial(context(), table('channels', [['select', 'id, disable_auto_update'], ['in', 'id', paidOrgIds.map((_, idx) => idx + 1)]]), caller))?.status).toBe(402)
  })

  it('preserves verified app/org scope when narrowing WHERE ID filters exceed MAX_ID_FILTER_VALUES', async () => {
    state.userRows = [paidRow(), unpaidRow()]
    const fiveHundredOneIds = Array.from({ length: 501 }, (_, idx) => idx + 1)
    state.pgRows.set('FROM public.apps', [
      { id: '00000000-0000-4000-8000-0000000000f0', app_id: APP_ID, owner_org: PAID_ORG_ID },
      { id: '00000000-0000-4000-8000-0000000000f1', app_id: UNPAID_APP_ID, owner_org: ORG_ID },
    ])
    state.pgRows.set('FROM public.app_versions', fiveHundredOneIds.map(id => ({ id: BigInt(id), owner_org: PAID_ORG_ID, app_id: APP_ID })))
    state.pgRows.set('FROM public.channels', fiveHundredOneIds.map(id => ({ id: BigInt(id), owner_org: PAID_ORG_ID, app_id: APP_ID })))

    expect(await consoleQueryBillingDenial(context(), table('app_versions', [['select', '*'], ['eq', 'app_id', APP_ID], ['in', 'id', fiveHundredOneIds]]), caller)).toBeNull()
    expect((await consoleQueryBillingDenial(context(), table('app_versions', [['select', '*'], ['eq', 'app_id', UNPAID_APP_ID], ['in', 'id', fiveHundredOneIds]]), caller))?.status).toBe(402)
    expect((await consoleQueryBillingDenial(context(), table('app_versions', [['select', '*'], ['in', 'id', fiveHundredOneIds]]), caller))?.status).toBe(402)

    expect(await consoleQueryBillingDenial(context(), table('audit_logs', [['select', '*'], ['eq', 'org_id', PAID_ORG_ID], ['eq', 'table_name', 'channels'], ['in', 'record_id', fiveHundredOneIds]]), caller)).toBeNull()
    expect((await consoleQueryBillingDenial(context(), table('audit_logs', [['select', '*'], ['eq', 'table_name', 'channels'], ['in', 'record_id', fiveHundredOneIds]]), caller))?.status).toBe(402)
  })

  it('rethrows errors that are not a paywall denial', async () => {
    state.userRows = [unpaidRow()]
    state.throwOrg.mockRejectedValue(new Error('database unavailable'))
    await expect(consoleQueryBillingDenial(context(), table('channels', [['select', '*'], ['eq', 'app_id', APP_ID]]), caller)).rejects.toThrow('database unavailable')
  })
})
