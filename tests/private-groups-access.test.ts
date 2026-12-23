import { randomUUID } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { sqlRestRequest } from './sql-rest-request'
import {
  createDirectApiKeyWithBindings,
  getAuthHeaders,
  getAuthHeadersForCredentials,
  getEndpointUrl,
  getSupabaseClient,
  SUPABASE_ANON_KEY,
  USER_ID,
  USER_ID_2,
  USER_PASSWORD,
} from './test-utils.ts'

const fixtureId = randomUUID()
const orgId = randomUUID()
const lowRankApiKey = randomUUID()
const highRankApiKey = randomUUID()
const rankGuardError = 'Forbidden - Cannot manage a group with higher privileges than your own'

let adminAuthHeaders: Record<string, string>
let memberAuthHeaders: Record<string, string>
let groupId: string
let lowRankApiKeyId: number | null = null
let highRankApiKeyId: number | null = null

async function getOrgRoleId(roleName: string) {
  const { data: role, error } = await getSupabaseClient()
    .from('roles')
    .select('id')
    .eq('name', roleName)
    .eq('scope_type', 'org')
    .single()

  if (error || !role)
    throw error ?? new Error(`Unable to resolve ${roleName}`)

  return role.id
}

async function createUserOrgBinding(userId: string, roleName: string) {
  const { error } = await getSupabaseClient().from('role_bindings').insert({
    principal_type: 'user',
    principal_id: userId,
    role_id: await getOrgRoleId(roleName),
    scope_type: 'org',
    org_id: orgId,
    granted_by: USER_ID,
    reason: 'Private groups rank regression',
    is_direct: true,
  })

  if (error && error.code !== '23505')
    throw error
}

async function createGroupOrgBinding(groupId: string, roleName: string) {
  const { error } = await getSupabaseClient().from('role_bindings').insert({
    principal_type: 'group',
    principal_id: groupId,
    role_id: await getOrgRoleId(roleName),
    scope_type: 'org',
    org_id: orgId,
    granted_by: USER_ID,
    reason: 'Private groups high-rank regression',
    is_direct: true,
  })

  if (error)
    throw error
}

async function expectRankGuard(response: Response) {
  expect(response.status).toBe(403)
  const body = await response.json() as { error: string }
  expect(body.error).toBe(rankGuardError)
}

async function readGroupRows(headers: Record<string, string>) {
  const [groupsResponse, membersResponse] = await Promise.all([
    sqlRestRequest(`groups?id=eq.${groupId}&select=id`, { headers }),
    sqlRestRequest(`group_members?group_id=eq.${groupId}&select=user_id`, { headers }),
  ])
  const [groupsBody, membersBody] = await Promise.all([
    groupsResponse.text(),
    membersResponse.text(),
  ])

  expect(groupsResponse.status, groupsBody).toBe(200)
  expect(membersResponse.status, membersBody).toBe(200)
  return {
    groupRows: JSON.parse(groupsBody) as Array<{ id: string }>,
    memberRows: JSON.parse(membersBody) as Array<{ user_id: string }>,
  }
}

beforeAll(async () => {
  adminAuthHeaders = await getAuthHeaders()
  memberAuthHeaders = await getAuthHeadersForCredentials('test2@capgo.app', USER_PASSWORD)

  const supabase = getSupabaseClient()

  const { error: orgError } = await supabase.from('orgs').insert({
    id: orgId,
    created_by: USER_ID,
    name: `Private Groups Access Org ${fixtureId}`,
    management_email: `private-groups-${fixtureId}@capgo.app`,
  })
  if (orgError)
    throw orgError

  await createUserOrgBinding(USER_ID, 'org_super_admin')

  const { error: orgUsersError } = await supabase.from('org_users').insert({
    org_id: orgId,
    user_id: USER_ID_2,
    rbac_role_name: 'org_member',
  })
  if (orgUsersError)
    throw orgUsersError

  await createUserOrgBinding(USER_ID_2, 'org_admin')

  const { data: group, error: groupError } = await supabase
    .from('groups')
    .insert({
      org_id: orgId,
      name: `Private Groups Access ${fixtureId}`,
      description: 'Private API authorization regression',
      created_by: USER_ID,
    })
    .select('id')
    .single()
  if (groupError)
    throw groupError

  groupId = group.id

  await createGroupOrgBinding(groupId, 'org_super_admin')

  const { error: groupMemberError } = await supabase.from('group_members').insert({
    group_id: groupId,
    user_id: USER_ID,
    added_by: USER_ID,
  })
  if (groupMemberError)
    throw groupMemberError

  const apiKey = await createDirectApiKeyWithBindings({
    key: lowRankApiKey,
    name: `Private groups rank regression ${fixtureId}`,
    orgId,
    roleName: 'org_admin',
    hashed: true,
  })
  if (!apiKey.id || !apiKey.rbac_id)
    throw new Error('Unable to create private groups rank API key')

  const highRankKey = await createDirectApiKeyWithBindings({
    key: highRankApiKey,
    name: `Private groups super-admin regression ${fixtureId}`,
    orgId,
    roleName: 'org_super_admin',
    hashed: true,
  })
  if (!highRankKey.id || !highRankKey.rbac_id)
    throw new Error('Unable to create private groups super-admin API key')

  lowRankApiKeyId = apiKey.id
  highRankApiKeyId = highRankKey.id
})

afterAll(async () => {
  const supabase = getSupabaseClient()
  if (lowRankApiKeyId !== null)
    await supabase.from('apikeys').delete().eq('id', lowRankApiKeyId)
  if (highRankApiKeyId !== null)
    await supabase.from('apikeys').delete().eq('id', highRankApiKeyId)

  await supabase.from('orgs').delete().eq('id', orgId)
})

describe('/private/groups access', () => {
  it('denies org members from reading group members', async () => {
    const response = await fetch(getEndpointUrl(`/private/groups/${groupId}/members`), {
      headers: memberAuthHeaders,
    })

    expect(response.status).toBe(403)
    const body = await response.json() as { error: string, message: string }
    expect(body.error).toBe('forbidden')
    expect(body.message).toBe('Forbidden')
  })

  it('allows org admins to read group members', async () => {
    const response = await fetch(getEndpointUrl(`/private/groups/${groupId}/members`), {
      headers: adminAuthHeaders,
    })

    expect(response.status).toBe(200)
    const data = await response.json() as Array<{ user_id: string }>
    expect(data.every(row => row.user_id === USER_ID)).toBe(true)
    expect(data).toHaveLength(1)
  })

  it('does not disclose high-rank group data through direct JWT PostgREST reads', async () => {
    const rows = await readGroupRows({
      apikey: SUPABASE_ANON_KEY,
      ...memberAuthHeaders,
    })

    expect(rows.groupRows).toEqual([])
    expect(rows.memberRows).toEqual([])
  })

  it('applies group rank to direct API-key PostgREST reads', async () => {
    const lowRankRows = await readGroupRows({
      apikey: SUPABASE_ANON_KEY,
      Authorization: `Bearer ${SUPABASE_ANON_KEY}`,
      capgkey: lowRankApiKey,
    })
    expect(lowRankRows.groupRows).toEqual([])
    expect(lowRankRows.memberRows).toEqual([])

    const highRankRows = await readGroupRows({
      apikey: SUPABASE_ANON_KEY,
      Authorization: `Bearer ${SUPABASE_ANON_KEY}`,
      capgkey: highRankApiKey,
    })
    expect(highRankRows.groupRows).toEqual([{ id: groupId }])
    expect(highRankRows.memberRows).toEqual([{ user_id: USER_ID }])
  })

  it('blocks lower-rank principals from updating high-role groups, changing membership, or deleting the group', async () => {
    const headers = { ...memberAuthHeaders, 'Content-Type': 'application/json' }

    const addResponse = await fetch(getEndpointUrl(`/private/groups/${groupId}/members`), {
      method: 'POST',
      headers,
      body: JSON.stringify({ user_id: USER_ID }),
    })
    await expectRankGuard(addResponse)

    const removeResponse = await fetch(getEndpointUrl(`/private/groups/${groupId}/members/${USER_ID}`), {
      method: 'DELETE',
      headers,
    })
    await expectRankGuard(removeResponse)

    const updateResponse = await fetch(getEndpointUrl(`/private/groups/${groupId}`), {
      method: 'PUT',
      headers,
      body: JSON.stringify({ description: 'lower-rank update' }),
    })
    await expectRankGuard(updateResponse)

    const deleteResponse = await fetch(getEndpointUrl(`/private/groups/${groupId}`), {
      method: 'DELETE',
      headers,
    })
    await expectRankGuard(deleteResponse)
  })

  it('uses the API key RBAC principal instead of its higher-rank owner', async () => {
    const headers = {
      'Content-Type': 'application/json',
      'capgkey': lowRankApiKey,
    }

    const addResponse = await fetch(getEndpointUrl(`/private/groups/${groupId}/members`), {
      method: 'POST',
      headers,
      body: JSON.stringify({ user_id: USER_ID }),
    })
    await expectRankGuard(addResponse)

    const removeResponse = await fetch(getEndpointUrl(`/private/groups/${groupId}/members/${USER_ID}`), {
      method: 'DELETE',
      headers,
    })
    await expectRankGuard(removeResponse)

    const updateResponse = await fetch(getEndpointUrl(`/private/groups/${groupId}`), {
      method: 'PUT',
      headers,
      body: JSON.stringify({ description: 'API key lower-rank update' }),
    })
    await expectRankGuard(updateResponse)

    const deleteResponse = await fetch(getEndpointUrl(`/private/groups/${groupId}`), {
      method: 'DELETE',
      headers,
    })
    await expectRankGuard(deleteResponse)
  })
})

const containmentFixtureId = randomUUID()
const containmentOrgId = randomUUID()
const containmentPermissionError = 'Cannot assign a role whose permissions exceed your own'

let containmentBillingGroupId: string
let containmentMemberGroupId: string
let containmentAppScopedGroupId: string

async function getAppRoleId(roleName: string) {
  const { data: role, error } = await getSupabaseClient()
    .from('roles')
    .select('id')
    .eq('name', roleName)
    .eq('scope_type', 'app')
    .single()

  if (error || !role)
    throw error ?? new Error(`Unable to resolve app role ${roleName}`)

  return role.id
}

async function expectPermissionContainment(response: Response) {
  expect(response.status).toBe(403)
  const body = await response.json() as { error: string }
  expect(body.error).toBe(containmentPermissionError)
}

describe('/private/groups member permission containment', () => {
  beforeAll(async () => {
    const supabase = getSupabaseClient()

    const { error: orgError } = await supabase.from('orgs').insert({
      id: containmentOrgId,
      created_by: USER_ID,
      name: `Private Groups Containment Org ${containmentFixtureId}`,
      management_email: `private-groups-containment-${containmentFixtureId}@capgo.app`,
    })
    if (orgError)
      throw orgError

    const { error: superAdminBindingError } = await supabase.from('role_bindings').insert({
      principal_type: 'user',
      principal_id: USER_ID,
      role_id: await getOrgRoleId('org_super_admin'),
      scope_type: 'org',
      org_id: containmentOrgId,
      granted_by: USER_ID,
      reason: 'Private groups containment super admin',
      is_direct: true,
    })
    if (superAdminBindingError && superAdminBindingError.code !== '23505')
      throw superAdminBindingError

    const { error: orgUsersError } = await supabase.from('org_users').insert({
      org_id: containmentOrgId,
      user_id: USER_ID_2,
      rbac_role_name: 'org_member',
    })
    if (orgUsersError)
      throw orgUsersError

    const { error: orgAdminBindingError } = await supabase.from('role_bindings').insert({
      principal_type: 'user',
      principal_id: USER_ID_2,
      role_id: await getOrgRoleId('org_admin'),
      scope_type: 'org',
      org_id: containmentOrgId,
      granted_by: USER_ID,
      reason: 'Private groups containment org admin',
      is_direct: true,
    })
    if (orgAdminBindingError && orgAdminBindingError.code !== '23505')
      throw orgAdminBindingError

    const { data: billingGroup, error: billingGroupError } = await supabase
      .from('groups')
      .insert({
        org_id: containmentOrgId,
        name: `Billing admin group ${containmentFixtureId}`,
        created_by: USER_ID,
      })
      .select('id')
      .single()
    if (billingGroupError)
      throw billingGroupError

    containmentBillingGroupId = billingGroup.id

    const { error: billingGroupBindingError } = await supabase.from('role_bindings').insert({
      principal_type: 'group',
      principal_id: containmentBillingGroupId,
      role_id: await getOrgRoleId('org_billing_admin'),
      scope_type: 'org',
      org_id: containmentOrgId,
      granted_by: USER_ID,
      reason: 'Private groups billing containment',
      is_direct: true,
    })
    if (billingGroupBindingError)
      throw billingGroupBindingError

    const { data: memberGroup, error: memberGroupError } = await supabase
      .from('groups')
      .insert({
        org_id: containmentOrgId,
        name: `Member group ${containmentFixtureId}`,
        created_by: USER_ID,
      })
      .select('id')
      .single()
    if (memberGroupError)
      throw memberGroupError

    containmentMemberGroupId = memberGroup.id

    const { error: memberGroupBindingError } = await supabase.from('role_bindings').insert({
      principal_type: 'group',
      principal_id: containmentMemberGroupId,
      role_id: await getOrgRoleId('org_member'),
      scope_type: 'org',
      org_id: containmentOrgId,
      granted_by: USER_ID,
      reason: 'Private groups member containment',
      is_direct: true,
    })
    if (memberGroupBindingError)
      throw memberGroupBindingError

    const containmentAppPublicId = `com.containment.${containmentFixtureId}`
    const { data: containmentApp, error: containmentAppError } = await supabase
      .from('apps')
      .insert({
        app_id: containmentAppPublicId,
        owner_org: containmentOrgId,
        name: 'Containment scoped app',
        user_id: USER_ID,
        icon_url: 'https://example.com/icon.png',
      })
      .select('id')
      .single()
    if (containmentAppError)
      throw containmentAppError

    const { data: appScopedGroup, error: appScopedGroupError } = await supabase
      .from('groups')
      .insert({
        org_id: containmentOrgId,
        name: `App scoped group ${containmentFixtureId}`,
        created_by: USER_ID,
      })
      .select('id')
      .single()
    if (appScopedGroupError)
      throw appScopedGroupError

    containmentAppScopedGroupId = appScopedGroup.id

    const { error: appScopedBindingError } = await supabase.from('role_bindings').insert({
      principal_type: 'group',
      principal_id: containmentAppScopedGroupId,
      role_id: await getAppRoleId('app_admin'),
      scope_type: 'app',
      org_id: containmentOrgId,
      app_id: containmentApp.id,
      granted_by: USER_ID,
      reason: 'Private groups app scope containment',
      is_direct: true,
    })
    if (appScopedBindingError)
      throw appScopedBindingError
  })

  afterAll(async () => {
    const { error } = await getSupabaseClient().from('orgs').delete().eq('id', containmentOrgId)
    if (error)
      throw error
  })

  it('blocks org_admin from joining a billing-admin group or adding someone else to it', async () => {
    const headers = { ...memberAuthHeaders, 'Content-Type': 'application/json' }

    const selfJoin = await fetch(getEndpointUrl(`/private/groups/${containmentBillingGroupId}/members`), {
      method: 'POST',
      headers,
      body: JSON.stringify({ user_id: USER_ID_2 }),
    })
    await expectPermissionContainment(selfJoin)

    const addOther = await fetch(getEndpointUrl(`/private/groups/${containmentBillingGroupId}/members`), {
      method: 'POST',
      headers,
      body: JSON.stringify({ user_id: USER_ID }),
    })
    await expectPermissionContainment(addOther)
  })

  it('allows org_super_admin to add members to a billing-admin group', async () => {
    const headers = { ...adminAuthHeaders, 'Content-Type': 'application/json' }

    const response = await fetch(getEndpointUrl(`/private/groups/${containmentBillingGroupId}/members`), {
      method: 'POST',
      headers,
      body: JSON.stringify({ user_id: USER_ID }),
    })

    expect(response.status).toBe(200)
  })

  it('blocks org_admin from joining a group with an app-scoped role binding', async () => {
    const headers = { ...memberAuthHeaders, 'Content-Type': 'application/json' }

    const response = await fetch(getEndpointUrl(`/private/groups/${containmentAppScopedGroupId}/members`), {
      method: 'POST',
      headers,
      body: JSON.stringify({ user_id: USER_ID_2 }),
    })

    await expectPermissionContainment(response)
  })

  it('allows org_admin to join a group that only grants org_member permissions', async () => {
    const headers = { ...memberAuthHeaders, 'Content-Type': 'application/json' }

    const response = await fetch(getEndpointUrl(`/private/groups/${containmentMemberGroupId}/members`), {
      method: 'POST',
      headers,
      body: JSON.stringify({ user_id: USER_ID_2 }),
    })

    expect(response.status).toBe(200)
  })

  it('denies direct PostgREST group_members insert when caller lacks group permissions', async () => {
    const response = await sqlRestRequest('group_members', {
      method: 'POST',
      headers: {
        ...memberAuthHeaders,
        'Content-Type': 'application/json',
        Prefer: 'return=minimal',
      },
      body: JSON.stringify({
        group_id: containmentBillingGroupId,
        user_id: USER_ID_2,
        added_by: USER_ID_2,
      }),
    })

    expect(response.ok).toBe(false)
  })

  it('allows idempotent private API re-add when the user is already in the group', async () => {
    const headers = { ...adminAuthHeaders, 'Content-Type': 'application/json' }

    const first = await fetch(getEndpointUrl(`/private/groups/${containmentMemberGroupId}/members`), {
      method: 'POST',
      headers,
      body: JSON.stringify({ user_id: USER_ID }),
    })
    expect(first.status).toBe(200)

    const second = await fetch(getEndpointUrl(`/private/groups/${containmentMemberGroupId}/members`), {
      method: 'POST',
      headers,
      body: JSON.stringify({ user_id: USER_ID }),
    })
    expect(second.status).toBe(200)
    const body = await second.json() as { message?: string }
    expect(body.message).toBe('User already in group')
  })

  it('denies PostgREST group_members update when user_id changes and caller lacks group permissions', async () => {
    const response = await sqlRestRequest(
      `group_members?group_id=eq.${containmentBillingGroupId}&user_id=eq.${USER_ID}`,
      {
        method: 'PATCH',
        headers: {
          ...memberAuthHeaders,
          'Content-Type': 'application/json',
          Prefer: 'return=minimal',
        },
        body: JSON.stringify({ user_id: USER_ID_2 }),
      },
    )

    expect(response.ok).toBe(false)
  })
})
