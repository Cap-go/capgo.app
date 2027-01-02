import { beforeEach, describe, expect, it, vi } from 'vitest'
import { mockPgExecutor } from './support/reylo-mock-client.ts'

const {
  closeClientMock,
  cloudlogErrMock,
  cloudlogMock,
  getPgClientMock,
} = vi.hoisted(() => ({
  closeClientMock: vi.fn(),
  cloudlogErrMock: vi.fn(),
  cloudlogMock: vi.fn(),
  getPgClientMock: vi.fn(),
}))

vi.mock('../backend/functions/_backend/utils/logging.ts', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../backend/functions/_backend/utils/logging.ts')>()
  return {
    ...actual,
    cloudlog: cloudlogMock,
    cloudlogErr: cloudlogErrMock,
  }
})

vi.mock('../backend/functions/_backend/utils/pg.ts', () => ({
  closeClient: closeClientMock,
  getPgClient: getPgClientMock,
  getPgExecutor: vi.fn((client: unknown) => client),
}))

const {
  createRoleBindingsForPrincipalBatch,
} = await import('../backend/functions/_backend/private/role_bindings.ts')

const ORG_1 = '00000000-0000-4000-8000-000000000001'
const ORG_2 = '00000000-0000-4000-8000-000000000002'
const USER_ID = '00000000-0000-4000-8000-000000000101'
const APIKEY_RBAC_ID = '00000000-0000-4000-8000-000000000201'
const ROLE_ORG_ADMIN = '00000000-0000-4000-8000-000000000301'
const ROLE_APP_ADMIN = '00000000-0000-4000-8000-000000000302'
const ROLE_CHANNEL_UPLOADER = '00000000-0000-4000-8000-000000000303'
const ROLE_UNASSIGNABLE = '00000000-0000-4000-8000-000000000304'
const APP_1_UUID = '00000000-0000-4000-8000-000000000401'
const APP_2_UUID = '00000000-0000-4000-8000-000000000402'
const APP_OTHER_ORG_UUID = '00000000-0000-4000-8000-000000000403'
const CHANNEL_1_RBAC_ID = '00000000-0000-4000-8000-000000000501'
const CHANNEL_2_RBAC_ID = '00000000-0000-4000-8000-000000000502'
const CHANNEL_OTHER_APP_RBAC_ID = '00000000-0000-4000-8000-000000000503'

function makeRoleRow(id: string, name: string, scopeType: string, priorityRank: number, isAssignable = true) {
  return {
    id,
    name,
    display_name: name,
    description: null,
    scope_type: scopeType,
    priority_rank: priorityRank,
    is_system: true,
    is_assignable: isAssignable,
    created_at: '2026-01-01T00:00:00.000Z',
  }
}

function makeBindingRow(entry: Record<string, unknown>, idx: number) {
  return {
    id: `00000000-0000-4000-8000-${String(9000 + idx).padStart(12, '0')}`,
    principal_type: entry.principal_type,
    principal_id: entry.principal_id,
    role_id: entry.role_id,
    scope_type: entry.scope_type,
    org_id: entry.org_id,
    app_id: entry.app_id ?? null,
    bundle_id: entry.bundle_id ?? null,
    channel_id: entry.channel_id ?? null,
    granted_by: entry.granted_by,
    granted_at: '2026-01-01T00:00:00.000Z',
    expires_at: null,
    reason: entry.reason ?? null,
    is_direct: true,
    parent_binding_id: null,
  }
}

function parsePgArray(value: unknown): string[] {
  if (Array.isArray(value))
    return value.map(String)
  if (typeof value === 'string' && value.startsWith('{') && value.endsWith('}')) {
    const inner = value.slice(1, -1)
    return inner ? inner.split(',').map(item => item.replace(/^"|"$/g, '')) : []
  }
  return value == null ? [] : [String(value)]
}

function createRoleBindingSqlHandler(options: {
  missingPermissionIndexes?: Set<number>
  maxRanks?: Record<string, number>
  apiKeyOwnerActive?: boolean
} = {}) {
  const queries: Array<{ sql: string, params: readonly unknown[] }> = []
  const maxRanks = options.maxRanks ?? { [ORG_1]: 90, [ORG_2]: 90 }
  const roles = [
    makeRoleRow(ROLE_ORG_ADMIN, 'org_admin', 'org', 80),
    makeRoleRow(ROLE_APP_ADMIN, 'app_admin', 'app', 60),
    makeRoleRow(ROLE_CHANNEL_UPLOADER, 'channel_uploader', 'channel', 40),
    makeRoleRow(ROLE_UNASSIGNABLE, 'system_internal', 'org', 100, false),
  ]
  const apps = [
    { id: APP_1_UUID, app_id: 'com.example.one', owner_org: ORG_1 },
    { id: APP_2_UUID, app_id: 'com.example.two', owner_org: ORG_2 },
    { id: APP_OTHER_ORG_UUID, app_id: 'com.example.other', owner_org: ORG_2 },
  ]
  const channels = [
    { id: 101n, rbac_id: CHANNEL_1_RBAC_ID, app_id: 'com.example.one', owner_org: ORG_1 },
    { id: 102n, rbac_id: CHANNEL_2_RBAC_ID, app_id: 'com.example.two', owner_org: ORG_2 },
    { id: 103n, rbac_id: CHANNEL_OTHER_APP_RBAC_ID, app_id: 'com.example.other', owner_org: ORG_2 },
  ]

  const handler = async (sql: string, params: readonly unknown[] = []) => {
    queries.push({ sql, params })

    if (sql.includes('FROM public.roles') && sql.includes('reylo_query')) {
      const names = Array.isArray(params[0]) ? params[0] as string[] : [params[0] as string]
      return { rows: roles.filter(r => names.includes(r.name)) }
    }

    if (sql.includes('FROM public.apps') && sql.includes('reylo_query')) {
      if (Array.isArray(params[0])) {
        const ids = (params[0] as string[]).map(id => id.toLowerCase())
        return { rows: apps.filter(a => ids.includes(a.id.toLowerCase())) }
      }
      const id = String(params[0]).toLowerCase()
      const org = String(params[1]).toLowerCase()
      return { rows: apps.filter(a => a.id.toLowerCase() === id && a.owner_org.toLowerCase() === org) }
    }

    if (sql.includes('FROM public.channels') && sql.includes('reylo_query')) {
      if (sql.includes('"id" = ANY')) {
        const ids = (params[0] as number[]).map(Number)
        return { rows: channels.filter(c => ids.includes(Number(c.id))) }
      }
      if (sql.includes('"rbac_id" = ANY')) {
        const ids = (params[0] as string[]).map(id => id.toLowerCase())
        return { rows: channels.filter(c => ids.includes(c.rbac_id.toLowerCase())) }
      }
      return { rows: [] }
    }

    if (sql.includes('GROUP BY active_caller_bindings.org_id')) {
      const orgIds = parsePgArray(params[1])
      return {
        rows: orgIds
          .filter(orgId => maxRanks[orgId] !== undefined)
          .map(orgId => ({ org_id: orgId, max_rank: maxRanks[orgId] })),
      }
    }

    if (sql.includes('SELECT MAX(roles.priority_rank) AS max_rank')) {
      const orgId = String(params[1])
      return { rows: [{ max_rank: maxRanks[orgId] ?? 0 }] }
    }

    if (sql.includes('jsonb_to_recordset') && sql.includes('missing_permission')) {
      const checks = JSON.parse(String(params[0])) as Array<{ idx: number }>
      return {
        rows: checks.map(check => ({
          idx: check.idx,
          missing_permission: options.missingPermissionIndexes?.has(check.idx) === true,
        })),
      }
    }

    if (sql.includes('AS missing_permission')) {
      return { rows: [{ missing_permission: options.missingPermissionIndexes?.has(0) === true }] }
    }

    if (sql.includes('FROM public.apikeys') && sql.includes('rbac_id')) {
      return { rows: [{ user_id: USER_ID }] }
    }

    if (sql.includes('FROM public.role_bindings') && sql.includes('reylo_query')) {
      return { rows: options.apiKeyOwnerActive === false ? [] : [{ id: 'active-membership' }] }
    }

    if (sql.includes('FROM public.org_users')) {
      return { rows: [] }
    }

    if (sql.includes('INSERT INTO public.role_bindings') && sql.includes('jsonb_to_recordset')) {
      const rows = JSON.parse(String(params[0])) as Array<Record<string, unknown>>
      return { rows: rows.map((entry, idx) => makeBindingRow(entry, idx)) }
    }

    if (sql.includes('INSERT INTO public.role_bindings')) {
      return {
        rows: [makeBindingRow({
          principal_type: params[0],
          principal_id: params[1],
          role_id: params[2],
          scope_type: params[3],
          org_id: params[4],
          app_id: params[5],
          bundle_id: params[6],
          channel_id: params[7],
          granted_by: params[8],
          reason: params[9],
        }, 0)],
      }
    }

    return { rows: [] }
  }

  return { pgSession: mockPgExecutor(handler) as any, queries }
}

beforeEach(() => {
  vi.clearAllMocks()
})

describe('createRoleBindingsForPrincipalBatch & RoleBindingBatchCache', () => {
  it('rejects cross-org app bindings without extra per-binding queries and preserves first-error order', async () => {
    const { pgSession, queries } = createRoleBindingSqlHandler()

    const result = await createRoleBindingsForPrincipalBatch(
      pgSession,
      [
        { principal_type: 'apikey', principal_id: APIKEY_RBAC_ID, role_name: 'app_admin', scope_type: 'app', org_id: ORG_1, app_id: APP_OTHER_ORG_UUID },
        { principal_type: 'apikey', principal_id: APIKEY_RBAC_ID, role_name: 'unknown_role', scope_type: 'org', org_id: ORG_1 },
      ],
      USER_ID,
      'jwt',
      USER_ID,
      { skipOrgLock: true, skipPrincipalValidation: true },
    )

    expect(result).toEqual({
      ok: false,
      status: 404,
      error: 'App not found in this org',
      failedBinding: expect.objectContaining({ app_id: APP_OTHER_ORG_UUID }),
    })
    // Only the batched appsByUuids query ran (no fallback single-row appByUuidInOrg query).
    expect(queries.filter(q => q.sql.includes('FROM public.apps'))).toHaveLength(1)
    expect(queries.filter(q => q.sql.includes('INSERT INTO public.role_bindings'))).toHaveLength(0)
  })

  it('rejects cross-app channel bindings from prefetched channel cache without extra queries', async () => {
    const { pgSession, queries } = createRoleBindingSqlHandler()

    const result = await createRoleBindingsForPrincipalBatch(
      pgSession,
      [
        { principal_type: 'apikey', principal_id: APIKEY_RBAC_ID, role_name: 'channel_uploader', scope_type: 'channel', org_id: ORG_1, app_id: APP_1_UUID, channel_id: 103 },
      ],
      USER_ID,
      'jwt',
      USER_ID,
      { skipOrgLock: true, skipPrincipalValidation: true },
    )

    expect(result).toEqual({
      ok: false,
      status: 404,
      error: 'Channel not found in this app/org',
      failedBinding: expect.objectContaining({ channel_id: 103 }),
    })
    expect(queries.filter(q => q.sql.includes('FROM public.channels'))).toHaveLength(1)
    expect(queries.filter(q => q.sql.includes('INSERT INTO public.role_bindings'))).toHaveLength(0)
  })

  it('rejects caller missing role permission on binding #0 even when binding #1 has an unknown role', async () => {
    const { pgSession, queries } = createRoleBindingSqlHandler({
      missingPermissionIndexes: new Set([0]),
    })

    const result = await createRoleBindingsForPrincipalBatch(
      pgSession,
      [
        { principal_type: 'apikey', principal_id: APIKEY_RBAC_ID, role_name: 'app_admin', scope_type: 'app', org_id: ORG_1, app_id: APP_1_UUID },
        { principal_type: 'apikey', principal_id: APIKEY_RBAC_ID, role_name: 'nonexistent_role', scope_type: 'org', org_id: ORG_1 },
      ],
      USER_ID,
      'jwt',
      USER_ID,
      { skipOrgLock: true, skipPrincipalValidation: true },
    )

    expect(result).toEqual({
      ok: false,
      status: 403,
      error: 'Cannot assign a role whose permissions exceed your own',
      failedBinding: expect.objectContaining({ role_name: 'app_admin' }),
    })
    expect(queries.filter(q => q.sql.includes('INSERT INTO public.role_bindings'))).toHaveLength(0)
  })
})
