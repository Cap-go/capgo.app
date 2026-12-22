import type { Context } from 'hono'
import type { ConsoleQueryRequest } from '../supabase/functions/_backend/private/console_query_sql.ts'
import { HTTPException } from 'hono/http-exception'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { CONSOLE_RPCS, CONSOLE_TABLES } from '../supabase/functions/_backend/utils/console_query_allowlist.ts'
import { mockPgClient } from './support/reylo-mock-client.ts'

const ORG_ID = '00000000-0000-4000-8000-000000000001'
const USER_ID = '00000000-0000-4000-8000-000000000010'
const APP_ID = 'com.example.app'

const state = vi.hoisted(() => ({
  stripe: true,
  denied: false,
  requireOrg: vi.fn(),
  requireUser: vi.fn(),
  versionTarget: vi.fn(),
  userRows: [] as object[],
  throwOrg: vi.fn(),
  pgRows: new Map<string, object[]>(),
}))

vi.mock('../supabase/functions/_backend/utils/utils.ts', async importOriginal => ({
  ...(await importOriginal<typeof import('../supabase/functions/_backend/utils/utils.ts')>()),
  isStripeConfigured: () => state.stripe,
}))
vi.mock('../supabase/functions/_backend/utils/org_billing_gate.ts', async importOriginal => ({
  ...(await importOriginal<typeof import('../supabase/functions/_backend/utils/org_billing_gate.ts')>()),
  checkOrgBillingActive: state.requireOrg,
  requireUserHasActiveBillingOrg: state.requireUser,
  billingTargetFromVersionId: state.versionTarget,
  listUserOrgBillingRows: vi.fn(async () => state.userRows),
  throwOrgBillingRequired: state.throwOrg,
  withServicePg: vi.fn(async (_c: unknown, run: (pg: unknown) => Promise<unknown>) => run(mockPgClient(async (sql: string) => {
    for (const [needle, rows] of state.pgRows.entries()) {
      if (sql.includes(needle))
        return { rows: rows as Record<string, unknown>[] }
    }
    return { rows: [] }
  }))),
}))

const { classifyConsoleQueryBilling, consoleQueryBillingDenial, CONSOLE_BILLING_ERROR_CODE } = await import('../supabase/functions/_backend/private/console_query_billing.ts')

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

function paymentRequired() {
  return new HTTPException(402, {
    message: 'This organization\'s subscription is canceled. Choose a plan to keep using Capgo.',
    cause: { error: 'payment_required', moreInfo: { org_id: ORG_ID, billing_state: 'canceled', requires_card_for_trial: false } },
  })
}

const PAID_ORG_ID = '00000000-0000-4000-8000-000000000002'

beforeEach(() => {
  state.stripe = true
  state.requireOrg.mockReset()
  state.requireUser.mockReset()
  state.versionTarget.mockReset()
  state.throwOrg.mockReset()
  state.userRows = []
  state.pgRows.clear()
  state.requireOrg.mockResolvedValue('active')
  state.requireUser.mockResolvedValue(undefined)
  state.versionTarget.mockResolvedValue(null)
  state.throwOrg.mockImplementation(async () => {
    throw paymentRequired()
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

  it('reads the scope from eq, in, match, filter and written rows', () => {
    expect(classifyConsoleQueryBilling(table('channels', [['select', '*'], ['eq', 'app_id', APP_ID]])).targets).toEqual([{ appId: APP_ID }])
    expect(classifyConsoleQueryBilling(table('channels', [['select', '*'], ['in', 'app_id', [APP_ID, 'com.example.other']]])).targets).toEqual([{ appId: APP_ID }, { appId: 'com.example.other' }])
    expect(classifyConsoleQueryBilling(table('app_versions', [['select', '*'], ['match', { owner_org: ORG_ID }]])).targets).toEqual([{ orgId: ORG_ID }])
    expect(classifyConsoleQueryBilling(table('channels', [['select', '*'], ['filter', 'app_id', 'in', `(${APP_ID})`]])).targets).toEqual([{ appId: APP_ID }])
    expect(classifyConsoleQueryBilling(table('apps', [['insert', [{ app_id: APP_ID, owner_org: ORG_ID }]]])).targets).toEqual([{ appId: APP_ID }, { orgId: ORG_ID }])
    expect(classifyConsoleQueryBilling(table('version_manifest', [['select', '*'], ['eq', 'app_version_id', 42]])).versionIds).toEqual(['42'])
    // role_bindings.app_id holds the app uuid: only the org column scopes it.
    expect(classifyConsoleQueryBilling(table('role_bindings', [['select', '*'], ['eq', 'app_id', ORG_ID]])).targets).toEqual([])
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
    expect(classifyConsoleQueryBilling(rpc('acknowledge_compatibility_event', { event_id: 1, note: '' }))).toEqual({ gated: true, targets: [], versionIds: [] })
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
    state.requireOrg.mockRejectedValue(paymentRequired())
    await expect(consoleQueryBillingDenial(context(), table('channels', [['select', '*'], ['eq', 'app_id', APP_ID]]), caller)).resolves.toBeNull()
    expect(state.requireOrg).not.toHaveBeenCalled()
  })

  it('never checks billing for open queries', async () => {
    await expect(consoleQueryBillingDenial(context(), rpc('get_orgs_v7'), caller)).resolves.toBeNull()
    await expect(consoleQueryBillingDenial(context(), table('apps', [['delete'], ['eq', 'app_id', APP_ID]]), caller)).resolves.toBeNull()
    expect(state.requireOrg).not.toHaveBeenCalled()
    expect(state.requireUser).not.toHaveBeenCalled()
  })

  it('returns a PostgREST-shaped 402 for an unpaid org', async () => {
    state.requireOrg.mockRejectedValue(paymentRequired())
    const ctx = context()
    const result = await consoleQueryBillingDenial(ctx, table('channels', [['select', '*'], ['eq', 'app_id', APP_ID]]), caller)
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
    expect(state.requireOrg).toHaveBeenCalledWith(ctx, { appId: APP_ID })
    // The gate checks read access as the console user.
    expect(ctx.get('auth' as never)).toMatchObject({ userId: USER_ID, authType: 'jwt' })
  })

  it('lets a paid org run its query', async () => {
    await expect(consoleQueryBillingDenial(context(), rpc('get_app_stats_refresh_state', { p_app_id: APP_ID }), caller)).resolves.toBeNull()
    expect(state.requireOrg).toHaveBeenCalledTimes(1)
  })

  it('blocks unscoped operational queries when all caller orgs are unpaid', async () => {
    state.userRows = [{ org_id: ORG_ID, stripe_status: 'canceled', has_usage_credits: false, trial_at: null }]
    const result = await consoleQueryBillingDenial(context(), table('group_members', [['select', '*']]), caller)
    expect(result?.status).toBe(402)
    expect(state.throwOrg).toHaveBeenCalledTimes(1)
  })

  it('allows narrowing neq/not/or filters when a positive scope constraint is pinned, and fails closed on unscoped, FK-hint embed, SET-only, roles-embed, and overflow queries for mixed-org callers', async () => {
    state.userRows = [
      { org_id: PAID_ORG_ID, stripe_status: 'succeeded', has_usage_credits: false, trial_at: null },
      { org_id: ORG_ID, stripe_status: 'canceled', has_usage_credits: false, trial_at: null },
    ]
    // Unfiltered / widening without a positive scope constraint fails closed for a mixed-org caller.
    expect((await consoleQueryBillingDenial(context(), table('channels', [['select', '*']]), caller))?.status).toBe(402)
    expect((await consoleQueryBillingDenial(context(), table('app_versions', [['select', '*'], ['or', `app_id.eq.${APP_ID},app_id.eq.other.app`]]), caller))?.status).toBe(402)
    expect((await consoleQueryBillingDenial(context(), table('channels', [['select', '*'], ['neq', 'app_id', 'other.app']]), caller))?.status).toBe(402)

    // Positive scope constraint + neq/or combined with AND only narrows within the verified paid app (e.g. BundleTable.vue).
    expect(await consoleQueryBillingDenial(context(), table('app_versions', [['select', '*'], ['eq', 'app_id', APP_ID], ['neq', 'storage_provider', 'revert_to_builtin']]), caller)).toBeNull()
    expect(await consoleQueryBillingDenial(context(), table('app_versions', [['select', '*'], ['eq', 'app_id', APP_ID], ['or', 'status.eq.a,status.eq.b']]), caller)).toBeNull()

    // Quoted or whitespace-padded filter(..., 'in', ...) values (including parens inside quotes and unbalanced parens) match console_query_sql.ts.
    expect(classifyConsoleQueryBilling(table('audit_logs', [['select', '*'], ['filter', 'org_id', 'in', `("${ORG_ID}")`]])).targets).toEqual([{ orgId: ORG_ID }])
    expect(classifyConsoleQueryBilling(table('audit_logs', [['select', '*'], ['filter', 'org_id', 'in', ` ( ${ORG_ID} ) `]])).targets).toEqual([{ orgId: ORG_ID }])
    expect(classifyConsoleQueryBilling(table('audit_logs', [['select', '*'], ['filter', 'org_id', ' in ', `("${ORG_ID}")`]])).targets).toEqual([{ orgId: ORG_ID }])
    expect(classifyConsoleQueryBilling(table('app_versions', [['select', '*'], ['filter', 'app_id', 'in', '("(","com.example.unpaid")']])).targets).toEqual([
      { appId: '(' },
      { appId: 'com.example.unpaid' },
    ])
    expect(classifyConsoleQueryBilling(table('app_versions', [['select', '*'], ['filter', 'app_id', 'in', '(),(,com.example.unpaid)']])).targets).toEqual([
      { appId: '),(' },
      { appId: 'com.example.unpaid' },
    ])
    state.requireOrg.mockImplementation(async (_c, target: { orgId?: string, appId?: string }) => {
      if (target.appId === 'com.example.unpaid')
        throw paymentRequired()
      return 'active'
    })
    expect((await consoleQueryBillingDenial(context(), table('app_versions', [['select', '*'], ['filter', 'app_id', 'in', '(),(,com.example.unpaid)']]), caller))?.status).toBe(402)
    state.userRows = [{ org_id: ORG_ID, stripe_status: 'canceled', has_usage_credits: false, trial_at: null }]
    expect((await consoleQueryBillingDenial(context(), table('app_versions', [['select', '*'], ['filter', 'app_id', 'in', '(),(,com.example.unpaid)']]), caller))?.status).toBe(402)
    state.userRows = [
      { org_id: PAID_ORG_ID, stripe_status: 'succeeded', has_usage_credits: false, trial_at: null },
      { org_id: ORG_ID, stripe_status: 'canceled', has_usage_credits: false, trial_at: null },
    ]
    state.requireOrg.mockResolvedValue('active')
    // Malformed org_id filter must not grant hasPositiveScopeConstraint.
    expect((await consoleQueryBillingDenial(context(), table('audit_logs', [['select', '*'], ['filter', 'org_id', 'in', 'not-a-uuid']]), caller))?.status).toBe(402)

    // SET-only IDs on group_members or version_manifest do not stand in for WHERE scope on updates.
    const PAID_GROUP_ID = '00000000-0000-4000-8000-000000000099'
    const MISSING_GROUP_ID = '00000000-0000-4000-8000-000000000098'
    state.pgRows.set('FROM public.groups', [{ id: PAID_GROUP_ID, org_id: PAID_ORG_ID }])
    expect((await consoleQueryBillingDenial(context(), table('group_members', [['update', { group_id: PAID_GROUP_ID }], ['eq', 'user_id', USER_ID]]), caller))?.status).toBe(402)
    expect((await consoleQueryBillingDenial(context(), table('version_manifest', [['update', { app_version_id: 42 }]]), caller))?.status).toBe(402)

    // Pure insert/upsert scoped by fully resolved, billing-checked parent IDs succeeds for mixed-org callers (e.g. channel_permission_overrides).
    state.pgRows.set('FROM public.channels', [{ id: 7n, owner_org: PAID_ORG_ID, app_id: APP_ID }])
    expect(await consoleQueryBillingDenial(context(), table('channel_permission_overrides', [['upsert', { channel_id: 7, permission_key: 'channel.read', is_allowed: true }, { onConflict: 'principal_type,principal_id,channel_id,permission_key' }]]), caller)).toBeNull()
    expect(await consoleQueryBillingDenial(context(), table('group_members', [['insert', { group_id: PAID_GROUP_ID, user_id: USER_ID }]]), caller)).toBeNull()
    expect(await consoleQueryBillingDenial(context(), table('group_members', [['upsert', { group_id: PAID_GROUP_ID, user_id: USER_ID }, { onConflict: 'group_id,user_id', ignoreDuplicates: true }]]), caller)).toBeNull()
    // Upsert with onConflict omitting the scoped column (or missing onConflict) fails closed for mixed-org callers.
    expect((await consoleQueryBillingDenial(context(), table('channel_permission_overrides', [['upsert', { id: PAID_GROUP_ID, channel_id: 7, permission_key: 'channel.read', is_allowed: true }, { onConflict: 'id' }]]), caller))?.status).toBe(402)
    expect((await consoleQueryBillingDenial(context(), table('channel_permission_overrides', [['upsert', { id: PAID_GROUP_ID, channel_id: 7, permission_key: 'channel.read', is_allowed: true }, { onConflict: 'id' }], ['eq', 'channel_id', 7]]), caller))?.status).toBe(402)
    expect((await consoleQueryBillingDenial(context(), table('channel_permission_overrides', [['upsert', { channel_id: 7, permission_key: 'channel.read', is_allowed: true }]]), caller))?.status).toBe(402)
    expect((await consoleQueryBillingDenial(context(), table('group_members', [['upsert', { id: PAID_GROUP_ID, group_id: PAID_GROUP_ID, user_id: USER_ID }, { onConflict: 'id' }]]), caller))?.status).toBe(402)
    expect((await consoleQueryBillingDenial(context(), table('audit_logs', [['upsert', { id: PAID_GROUP_ID, org_id: PAID_ORG_ID }, { onConflict: 'id' }]]), caller))?.status).toBe(402)
    expect((await consoleQueryBillingDenial(context(), table('audit_logs', [['upsert', { id: PAID_GROUP_ID, org_id: PAID_ORG_ID }, { onConflict: 'id' }], ['eq', 'org_id', PAID_ORG_ID]]), caller))?.status).toBe(402)
    expect((await consoleQueryBillingDenial(context(), table('channels', [['upsert', { rbac_id: PAID_GROUP_ID, name: 'x', app_id: APP_ID, owner_org: PAID_ORG_ID }, { onConflict: 'rbac_id' }], ['eq', 'app_id', APP_ID]]), caller))?.status).toBe(402)
    // Missing parent ID fails closed for mixed-org callers.
    expect((await consoleQueryBillingDenial(context(), table('group_members', [['insert', { group_id: MISSING_GROUP_ID, user_id: USER_ID }]]), caller))?.status).toBe(402)
    // Unpaid parent ID on upsert returns 402.
    state.requireOrg.mockImplementationOnce(async () => {
      throw paymentRequired()
    })
    expect((await consoleQueryBillingDenial(context(), table('channel_permission_overrides', [['upsert', { channel_id: 7, permission_key: 'channel.read', is_allowed: true }, { onConflict: 'principal_type,principal_id,channel_id,permission_key' }]]), caller))?.status).toBe(402)

    // Merged targets overflow (plan.targets + resolvedWrites.targets > 50) fails closed for mixed-org callers.
    const thirtyApps = Array.from({ length: 30 }, (_, idx) => `com.example.p${idx + 1}`)
    const thirtyChannelIds = Array.from({ length: 30 }, (_, idx) => idx + 100)
    state.pgRows.set('FROM public.channels', thirtyChannelIds.map(id => ({ id: BigInt(id), owner_org: PAID_ORG_ID, app_id: `com.example.c${id}` })))
    expect((await consoleQueryBillingDenial(context(), table('channel_devices', [['upsert', thirtyChannelIds.map((id, idx) => ({ channel_id: id, app_id: thirtyApps[idx] })), { onConflict: 'app_id,device_id' }]]), caller))?.status).toBe(402)
    state.pgRows.set('FROM public.channels', [{ id: 7n, owner_org: ORG_ID, app_id: APP_ID }])

    // Same-scope nested operational embeds stay allowed for mixed-org callers on a paid app (e.g. getChannelOverride), and still return 402 on an unpaid app.
    const channelOverrideSelect = 'device_id, app_id, channel_id ( name, id, version:app_versions!channels_version_fkey( name, id ) ), created_at, updated_at'
    expect(await consoleQueryBillingDenial(context(), table('channel_devices', [['select', channelOverrideSelect], ['eq', 'app_id', APP_ID], ['eq', 'device_id', 'device-1']]), caller)).toBeNull()
    state.requireOrg.mockImplementationOnce(async () => {
      throw paymentRequired()
    })
    expect((await consoleQueryBillingDenial(context(), table('channel_devices', [['select', channelOverrideSelect], ['eq', 'app_id', 'com.example.unpaid'], ['eq', 'device_id', 'device-1']]), caller))?.status).toBe(402)

    // Cross-tenant nested embeds hopping users/roles/permissions/stripe_info fail closed for mixed-org callers and pass for fully-paid callers.
    expect((await consoleQueryBillingDenial(context(), table('org_users', [['select', 'org_id, users(org_users(orgs(channels(*))))'], ['eq', 'org_id', PAID_ORG_ID]]), caller))?.status).toBe(402)
    expect((await consoleQueryBillingDenial(context(), table('role_bindings', [['select', 'id, roles(role_bindings(*))'], ['eq', 'org_id', PAID_ORG_ID]]), caller))?.status).toBe(402)
    expect((await consoleQueryBillingDenial(context(), table('channel_devices', [['select', 'id, channel_id(id, channel_permission_overrides(permissions(channel_permission_overrides(*))))'], ['eq', 'app_id', APP_ID]]), caller))?.status).toBe(402)
    expect((await consoleQueryBillingDenial(context(), table('apps', [['select', 'id, owner_org(id, stripe_info(orgs(channels(*))))'], ['eq', 'app_id', APP_ID]]), caller))?.status).toBe(402)
    state.userRows = [{ org_id: PAID_ORG_ID, stripe_status: 'succeeded', has_usage_credits: false, trial_at: null }]
    expect(await consoleQueryBillingDenial(context(), table('org_users', [['select', 'org_id, users(org_users(orgs(channels(*))))'], ['eq', 'org_id', PAID_ORG_ID]]), caller)).toBeNull()
    state.userRows = [
      { org_id: PAID_ORG_ID, stripe_status: 'succeeded', has_usage_credits: false, trial_at: null },
      { org_id: ORG_ID, stripe_status: 'canceled', has_usage_credits: false, trial_at: null },
    ]

    // Explicit FK constraint hint bypassing OPEN_EMBED_RELATIONS fails closed.
    expect((await consoleQueryBillingDenial(context(), table('orgs', [['select', 'id, x:orgs!channels_app_id_fkey(*)']]), caller))?.status).toBe(402)

    // update() SET-clause values do not count as WHERE scope.
    expect((await consoleQueryBillingDenial(context(), table('apps', [['update', { owner_org: PAID_ORG_ID }]]), caller))?.status).toBe(402)

    // roles with embedded operational relations is not treated as a global read-only catalog.
    expect((await consoleQueryBillingDenial(context(), table('roles', [['select', 'id, role_bindings(*)']]), caller))?.status).toBe(402)

    // Plain read-only global role catalog remains allowed if the caller has an active org.
    expect(await consoleQueryBillingDenial(context(), table('roles', [['select', 'id,name'], ['eq', 'is_assignable', true]]), caller)).toBeNull()
    expect(state.requireUser).toHaveBeenCalledWith(expect.anything(), USER_ID)

    // Overflow (>50 targets) fails closed for mixed-org callers and passes for fully-paid callers.
    const manyApps = Array.from({ length: 51 }, (_, idx) => `com.example.app${idx + 1}`)
    expect((await consoleQueryBillingDenial(context(), table('app_versions', [['select', '*'], ['in', 'app_id', [...manyApps, 'com.example.unpaid']]]), caller))?.status).toBe(402)
    state.userRows = [{ org_id: PAID_ORG_ID, stripe_status: 'succeeded', has_usage_credits: false, trial_at: null }]
    expect(await consoleQueryBillingDenial(context(), table('app_versions', [['select', '*'], ['in', 'app_id', [...manyApps, 'com.example.app52']]]), caller)).toBeNull()

    // Restore mixed-org user and verify ID-only update resolves owning app and returns 402.
    state.userRows = [
      { org_id: PAID_ORG_ID, stripe_status: 'succeeded', has_usage_credits: false, trial_at: null },
      { org_id: ORG_ID, stripe_status: 'canceled', has_usage_credits: false, trial_at: null },
    ]
    state.pgRows.set('FROM public.channels', [{ id: 7n, owner_org: ORG_ID, app_id: APP_ID }])
    state.requireOrg.mockImplementation(async (_c, target: { orgId?: string, appId?: string }) => {
      if (target.appId === APP_ID || target.orgId === ORG_ID)
        throw paymentRequired()
      return 'active'
    })
    const denied = await consoleQueryBillingDenial(context(), table('channels', [['update', { public: false }], ['eq', 'id', 7]]), caller)
    expect(denied?.status).toBe(402)
    expect(state.requireOrg).toHaveBeenCalledWith(expect.anything(), { appId: APP_ID })
  })

  it('distinguishes skipped_unauthorized and not_found outcomes from verified active scope', async () => {
    // Unpaid single-org caller with app-only role (org check skipped) -> fails closed to 402.
    state.requireOrg.mockResolvedValue('skipped_unauthorized')
    state.userRows = [{ org_id: ORG_ID, stripe_status: 'canceled', has_usage_credits: false, trial_at: null }]
    expect((await consoleQueryBillingDenial(context(), table('app_versions', [['select', '*'], ['eq', 'owner_org', ORG_ID]]), caller))?.status).toBe(402)

    // Mixed-org caller with skipped_unauthorized on org check -> fails closed to 402.
    state.userRows = [
      { org_id: PAID_ORG_ID, stripe_status: 'succeeded', has_usage_credits: false, trial_at: null },
      { org_id: ORG_ID, stripe_status: 'canceled', has_usage_credits: false, trial_at: null },
    ]
    expect((await consoleQueryBillingDenial(context(), table('app_versions', [['select', '*'], ['eq', 'owner_org', ORG_ID]]), caller))?.status).toBe(402)

    // Mixed-org caller with skipped_unauthorized on idFilters resolution -> fails closed to 402.
    state.pgRows.set('FROM public.channels', [{ id: 7n, owner_org: ORG_ID, app_id: APP_ID }])
    expect((await consoleQueryBillingDenial(context(), table('channels', [['select', '*'], ['eq', 'id', 7]]), caller))?.status).toBe(402)

    // Paid-only stranger gets null (no billing oracle for another org).
    state.userRows = [{ org_id: PAID_ORG_ID, stripe_status: 'succeeded', has_usage_credits: false, trial_at: null }]
    expect(await consoleQueryBillingDenial(context(), table('app_versions', [['select', '*'], ['eq', 'owner_org', ORG_ID]]), caller)).toBeNull()

    // Target returning only not_found fails closed for unpaid/mixed-org callers.
    state.requireOrg.mockResolvedValue('not_found')
    state.userRows = [
      { org_id: PAID_ORG_ID, stripe_status: 'succeeded', has_usage_credits: false, trial_at: null },
      { org_id: ORG_ID, stripe_status: 'canceled', has_usage_credits: false, trial_at: null },
    ]
    expect((await consoleQueryBillingDenial(context(), table('channels', [['select', '*'], ['eq', 'app_id', 'com.missing.app']]), caller))?.status).toBe(402)

    // Creating a new app under a paid org returns not_found for app_id and active for owner_org -> allowed.
    state.requireOrg.mockImplementation(async (_c, target: { orgId?: string, appId?: string }) => {
      if ('orgId' in target && target.orgId === PAID_ORG_ID)
        return 'active'
      return 'not_found'
    })
    expect(await consoleQueryBillingDenial(context(), table('apps', [['insert', { app_id: 'com.new.app', owner_org: PAID_ORG_ID }]]), caller)).toBeNull()
  })

  it('resolves app_versions_meta IDs and read-only channel audit_logs record_id for mixed-org callers', async () => {
    state.userRows = [
      { org_id: PAID_ORG_ID, stripe_status: 'succeeded', has_usage_credits: false, trial_at: null },
      { org_id: ORG_ID, stripe_status: 'canceled', has_usage_credits: false, trial_at: null },
    ]
    state.pgRows.set('FROM public.app_versions', [{ id: 11n, owner_org: PAID_ORG_ID, app_id: APP_ID }])
    state.requireOrg.mockResolvedValue('active')
    expect(await consoleQueryBillingDenial(context(), table('app_versions_meta', [['select', '*'], ['in', 'id', [11]]]), caller)).toBeNull()
    expect(await consoleQueryBillingDenial(context(), table('app_versions_meta', [['select', '*'], ['eq', 'id', 11]]), caller)).toBeNull()
    state.requireOrg.mockImplementationOnce(async () => {
      throw paymentRequired()
    })
    expect((await consoleQueryBillingDenial(context(), table('app_versions_meta', [['select', '*'], ['in', 'id', [11]]]), caller))?.status).toBe(402)

    state.pgRows.set('FROM public.channels', [{ id: 7n, owner_org: PAID_ORG_ID, app_id: APP_ID }])
    expect(await consoleQueryBillingDenial(context(), table('audit_logs', [['select', '*'], ['eq', 'table_name', 'channels'], ['eq', 'record_id', '7']]), caller)).toBeNull()
    state.requireOrg.mockImplementationOnce(async () => {
      throw paymentRequired()
    })
    expect((await consoleQueryBillingDenial(context(), table('audit_logs', [['select', '*'], ['eq', 'table_name', 'channels'], ['eq', 'record_id', '7']]), caller))?.status).toBe(402)
    // Non-channel audit_logs record_id does not resolve via channels and fails closed.
    expect((await consoleQueryBillingDenial(context(), table('audit_logs', [['select', '*'], ['eq', 'table_name', 'orgs'], ['eq', 'record_id', '7']]), caller))?.status).toBe(402)
  })

  it('resolves manifest rows to their app', async () => {
    state.versionTarget.mockResolvedValue({ appId: APP_ID })
    await consoleQueryBillingDenial(context(), table('version_manifest', [['select', '*'], ['eq', 'app_version_id', 42]]), caller)
    expect(state.versionTarget).toHaveBeenCalledWith(expect.anything(), '42')
    expect(state.requireOrg).toHaveBeenCalledWith(expect.anything(), { appId: APP_ID })
  })

  it('rethrows errors that are not a paywall denial', async () => {
    state.requireOrg.mockRejectedValue(new Error('database unavailable'))
    await expect(consoleQueryBillingDenial(context(), table('channels', [['select', '*'], ['eq', 'app_id', APP_ID]]), caller)).rejects.toThrow('database unavailable')
  })
})
