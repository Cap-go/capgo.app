import { randomUUID } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { sqlRestRequest } from './sql-rest-request'
import {
  createDirectApiKeyWithBindings,
  executeSQL,
  getAuthHeaders,
  getAuthHeadersForCredentials,
  getEndpointUrl,
  getSupabaseClient,
  SUPABASE_ANON_KEY,
  USER_EMAIL_NONMEMBER,
  USER_ID,
  USER_ID_2,
  USER_ID_NONMEMBER,
  USER_PASSWORD,
  USER_PASSWORD_NONMEMBER,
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

async function expectPermissionContainment(response: Response, message = containmentPermissionError) {
  expect(response.status).toBe(403)
  expect(await response.json()).toMatchObject({ error: 'group_member_permission_denied', message })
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
  })

  afterAll(async () => {
    const { error } = await getSupabaseClient().from('orgs').delete().eq('id', containmentOrgId)
    if (error)
      throw error
  })

  it.each([false, true])('lets the former org admin remove transferred app, bundle and channel group bindings (destination canceled: %s)', async (canceled) => {
    const appId = `com.test.transfer.${randomUUID()}`
    const scopedGroup = randomUUID()
    const destination = randomUUID()
    const outsider = await getAuthHeadersForCredentials(USER_EMAIL_NONMEMBER, USER_PASSWORD_NONMEMBER)
    await executeSQL(`INSERT INTO public.orgs (id, name, created_by, management_email)
      VALUES ($1, 'Transfer destination', $2, $3)`, [destination, USER_ID, `${destination}@example.com`])
    try {
      await executeSQL(`INSERT INTO public.role_bindings (principal_type, principal_id, role_id, scope_type, org_id, granted_by, is_direct)
        SELECT 'user', $1, id, 'org', $2, $1, true FROM public.roles WHERE name = 'org_super_admin'
        ON CONFLICT DO NOTHING`, [USER_ID, destination])
      await executeSQL(`INSERT INTO public.apps (app_id, name, icon_url, owner_org)
        VALUES ($1, 'Transfer app', '', $2)`, [appId, containmentOrgId])
      await executeSQL(`INSERT INTO public.groups (id, org_id, name, created_by)
        VALUES ($1, $2, 'Transfer readers ' || $1::uuid::text, $3)`, [scopedGroup, containmentOrgId, USER_ID])
      await executeSQL(`WITH bundle AS (
        INSERT INTO public.app_versions (app_id, name, owner_org, user_id, storage_provider, deleted)
        VALUES ($1, '1.0.0', $2, $3, 'r2', false) RETURNING id
      ), channel AS (
        INSERT INTO public.channels (app_id, name, owner_org, created_by)
        VALUES ($1, 'test', $2, $3) RETURNING rbac_id
      )
      INSERT INTO public.role_bindings (principal_type, principal_id, role_id, scope_type, org_id, app_id, bundle_id, channel_id, granted_by, is_direct)
      SELECT 'group', $4, r.id, r.scope_type, a.owner_org, a.id,
        CASE WHEN r.scope_type = 'bundle' THEN bundle.id END,
        CASE WHEN r.scope_type = 'channel' THEN channel.rbac_id END, $3, true
      FROM bundle CROSS JOIN channel CROSS JOIN public.apps a CROSS JOIN public.roles r
      WHERE a.app_id = $1 AND r.name IN ('app_reader', 'bundle_reader', 'channel_reader')`, [appId, containmentOrgId, USER_ID, scopedGroup])
      const direct = await executeSQL(`INSERT INTO public.role_bindings (principal_type, principal_id, role_id, scope_type, org_id, app_id, channel_id, granted_by, is_direct)
        SELECT 'user', $1, role_id, scope_type, org_id, app_id, channel_id, $2, true
        FROM public.role_bindings WHERE principal_id = $3 AND scope_type IN ('app', 'channel')
        RETURNING id, scope_type`, [USER_ID_NONMEMBER, USER_ID, scopedGroup])
      const staleUrl = getEndpointUrl(`/private/groups/${scopedGroup}/stale-bindings`)
      const staleIds = async () => {
        const response = await fetch(staleUrl, { headers: memberAuthHeaders })
        expect(response.status).toBe(200)
        return await response.json() as string[]
      }
      expect(await staleIds()).toEqual([])
      const [live] = await executeSQL('SELECT id FROM public.role_bindings WHERE principal_id = $1 AND scope_type = \'app\'', [scopedGroup])
      const conditional = (id: string) => getEndpointUrl(`/private/role_bindings/${id}/stale`)
      const notStale = await fetch(conditional(live.id), { method: 'DELETE', headers: memberAuthHeaders })
      expect(notStale.status).toBe(409)
      expect(await notStale.json()).toMatchObject({ error: 'role_binding_not_stale' })
      // transfer_app deletes these bindings. Put them back to cover rows left by
      // transfers that ran before that cleanup existed.
      const [{ leftovers }] = await executeSQL(`SELECT jsonb_agg(to_jsonb(b))::text AS leftovers FROM public.role_bindings b
        JOIN public.apps a ON a.id = b.app_id WHERE a.app_id = $1`, [appId])
      await executeSQL(`WITH caller AS MATERIALIZED (SELECT set_config('request.jwt.claim.sub', $1, true))
        SELECT public.transfer_app($2, $3) FROM caller`, [USER_ID, appId, destination])
      expect(await staleIds()).toEqual([])
      await executeSQL(`INSERT INTO public.role_bindings
        SELECT * FROM jsonb_populate_recordset(NULL::public.role_bindings, $1::text::jsonb)`, [leftovers])
      if (canceled) {
        await executeSQL(`UPDATE public.stripe_info SET status = 'canceled', canceled_at = now(), trial_at = now() - interval '1 day'
          WHERE customer_id = (SELECT customer_id FROM public.orgs WHERE id = $1)`, [destination])
      }
      const list = async () => {
        const response = await fetch(getEndpointUrl(`/private/role_bindings/${containmentOrgId}`), { headers: memberAuthHeaders })
        expect(response.status).toBe(200)
        return (await response.json() as { id: string, principal_id: string, scope_type: string }[]).filter(row => row.principal_id === scopedGroup)
      }
      const bindings = await list()
      expect(bindings.map(row => row.scope_type).sort()).toEqual(['app', 'bundle', 'channel'])
      await executeSQL(`INSERT INTO public.role_bindings (principal_type, principal_id, role_id, scope_type, org_id, granted_by, is_direct)
        SELECT 'user', $1, id, 'org', $2, $3, true FROM public.roles WHERE name = 'org_admin'`, [USER_ID_NONMEMBER, destination, USER_ID])
      expect((await fetch(staleUrl, { headers: outsider })).status).toBe(403)
      expect((await staleIds()).sort()).toEqual(bindings.map(binding => binding.id).sort())
      // Billing errors are only visible to callers who can read the destination app.
      const formerAdmin = canceled ? adminAuthHeaders : memberAuthHeaders
      await executeSQL(`INSERT INTO public.channel_permission_overrides (principal_type, principal_id, channel_id, permission_key, is_allowed)
        SELECT 'user', $1, id, 'channel.promote_bundle', false FROM public.channels WHERE app_id = $2`, [USER_ID_NONMEMBER, appId])
      // Exercise both cleanup paths by alternating which scope is removed last.
      expect(direct.map(row => row.scope_type).sort()).toEqual(['app', 'channel'])
      direct.sort((a, b) => a.scope_type.localeCompare(b.scope_type))
      for (const row of canceled ? direct : direct.reverse())
        expect((await fetch(getEndpointUrl(`/private/role_bindings/${row.id}`), { method: 'DELETE', headers: formerAdmin })).status).toBe(200)
      expect(await executeSQL(`SELECT o.is_allowed FROM public.channel_permission_overrides o JOIN public.channels c ON c.id = o.channel_id
        WHERE c.app_id = $1 AND o.principal_id = $2`, [appId, USER_ID_NONMEMBER])).toEqual([{ is_allowed: false }])
      for (const binding of bindings) {
        const remove = (headers: Record<string, string>) => fetch(conditional(canceled ? binding.id.toUpperCase() : binding.id), { method: 'DELETE', headers })
        expect.soft((await remove(outsider)).status, binding.scope_type).toBe(403)
        expect(await list()).toContainEqual(binding)
        expect((await remove(formerAdmin)).status, binding.scope_type).toBe(200)
        expect(await list()).not.toContainEqual(binding)
      }
      expect(await staleIds()).toEqual([])
    }
    finally {
      await executeSQL('DELETE FROM public.orgs WHERE id = $1', [destination])
    }
  })

  it('requires a bundle binding to resolve under its own app before adding members', async () => {
    const appId = `com.test.bundle.${containmentFixtureId}`
    const scopedGroup = randomUUID()
    await executeSQL(`INSERT INTO public.apps (app_id, name, icon_url, owner_org)
      VALUES ($1, 'Bundle app', '', $3), ($2, 'Other app', '', $3)`, [appId, `${appId}.other`, containmentOrgId])
    await executeSQL(`INSERT INTO public.groups (id, org_id, name, created_by)
      VALUES ($1, $2, 'Bundle readers', $3)`, [scopedGroup, containmentOrgId, USER_ID])
    await executeSQL(`WITH bundle AS (
      INSERT INTO public.app_versions (app_id, name, owner_org, user_id, storage_provider, deleted)
      VALUES ($1, '1.0.0', $2, $3, 'r2', false) RETURNING id
    )
    INSERT INTO public.role_bindings (principal_type, principal_id, role_id, scope_type, org_id, app_id, bundle_id, granted_by, is_direct)
    SELECT 'group', $4, roles.id, 'bundle', apps.owner_org, apps.id, bundle.id, $3, true
    FROM bundle CROSS JOIN public.apps JOIN public.roles ON roles.name = 'bundle_reader'
    WHERE apps.app_id = $5`, [appId, containmentOrgId, USER_ID, scopedGroup, `${appId}.other`])

    const addMember = () => fetch(getEndpointUrl(`/private/groups/${scopedGroup}/members`), {
      method: 'POST',
      headers: { ...adminAuthHeaders, 'Content-Type': 'application/json' },
      body: JSON.stringify({ user_id: USER_ID_2 }),
    })
    const refused = await addMember()
    await expectPermissionContainment(refused, 'This group has a role binding whose scope no longer exists in this organization. Remove the role on the group page before adding members.')
    expect(await executeSQL('SELECT user_id FROM public.group_members WHERE group_id = $1 AND user_id = $2', [scopedGroup, USER_ID_2])).toEqual([])

    await executeSQL(`UPDATE public.role_bindings SET app_id = (SELECT id FROM public.apps WHERE app_id = $1)
      WHERE principal_id = $2`, [appId, scopedGroup])
    expect((await addMember()).status).toBe(200)
  })

  it('checks a channel denial under an app role only for the affected caller', async () => {
    const appId = `com.test.group.${containmentFixtureId}`
    const scopedGroup = randomUUID()
    await executeSQL(`INSERT INTO public.apps (app_id, name, icon_url, owner_org)
      VALUES ($1, 'Group app', '', $2)`, [appId, containmentOrgId])
    await executeSQL(`INSERT INTO public.groups (id, org_id, name, created_by)
      VALUES ($1, $2, 'App developers', $3)`, [scopedGroup, containmentOrgId, USER_ID])
    await executeSQL(`INSERT INTO public.role_bindings (principal_type, principal_id, role_id, scope_type, org_id, app_id, granted_by, is_direct)
      SELECT 'group', $1, roles.id, 'app', apps.owner_org, apps.id, $2, true
      FROM public.apps JOIN public.roles ON roles.name = 'app_developer'
      WHERE apps.app_id = $3`, [scopedGroup, USER_ID, appId])
    await executeSQL(`WITH channel AS (
      INSERT INTO public.channels (app_id, name, owner_org, created_by)
      VALUES ($1, 'group-test', $2, $3) RETURNING id
    )
    INSERT INTO public.channel_permission_overrides (principal_type, principal_id, channel_id, permission_key, is_allowed)
    SELECT 'user', $4, id, 'channel.promote_bundle', false FROM channel`, [appId, containmentOrgId, USER_ID, USER_ID_2])

    const addMember = (headers: Record<string, string>) => fetch(getEndpointUrl(`/private/groups/${scopedGroup}/members`), {
      method: 'POST',
      headers: { ...headers, 'Content-Type': 'application/json' },
      body: JSON.stringify({ user_id: USER_ID }),
    })
    await expectPermissionContainment(await addMember(memberAuthHeaders))
    expect(await executeSQL('SELECT user_id FROM public.group_members WHERE group_id = $1 AND user_id = $2', [scopedGroup, USER_ID])).toEqual([])
    expect((await addMember(adminAuthHeaders)).status).toBe(200)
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

  it('allows a super admin grant, then lets an org_admin retry only the existing membership', async () => {
    const headers = { ...adminAuthHeaders, 'Content-Type': 'application/json' }

    const response = await fetch(getEndpointUrl(`/private/groups/${containmentBillingGroupId}/members`), {
      method: 'POST',
      headers,
      body: JSON.stringify({ user_id: USER_ID }),
    })

    expect(response.status).toBe(200)

    const retry = await fetch(getEndpointUrl(`/private/groups/${containmentBillingGroupId}/members`), {
      method: 'POST',
      headers: { ...memberAuthHeaders, 'Content-Type': 'application/json' },
      body: JSON.stringify({ user_id: USER_ID }),
    })
    expect(retry.status).toBe(200)
    expect(await retry.json()).toEqual({ message: 'User already in group' })

    const addMember = (userId: string) => sqlRestRequest('group_members?on_conflict=group_id,user_id', {
      method: 'POST',
      headers: { ...memberAuthHeaders, Prefer: 'resolution=ignore-duplicates,return=minimal' },
      body: JSON.stringify([{ group_id: containmentBillingGroupId, user_id: userId, added_by: USER_ID_2 }]),
    })
    const duplicate = await addMember(USER_ID)
    expect(duplicate.ok, await duplicate.text()).toBe(true)

    const newGrant = await addMember(USER_ID_2)
    expect(await newGrant.json()).toMatchObject({ code: '42501', message: containmentPermissionError })

    const { data, error } = await getSupabaseClient().from('group_members')
      .select('user_id, added_by')
      .eq('group_id', containmentBillingGroupId)
    expect(error).toBeNull()
    expect(data).toEqual([{ user_id: USER_ID, added_by: USER_ID }])
  })

  it('blocks org_admin from binding a billing role to a group', async () => {
    const headers = { ...memberAuthHeaders, 'Content-Type': 'application/json' }

    const response = await fetch(getEndpointUrl('/private/role_bindings'), {
      method: 'POST',
      headers,
      body: JSON.stringify({
        principal_type: 'group',
        principal_id: containmentMemberGroupId,
        role_name: 'org_billing_admin',
        scope_type: 'org',
        org_id: containmentOrgId,
      }),
    })

    expect(response.status).toBe(403)
    expect(await response.json()).toMatchObject({ error: containmentPermissionError })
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
    expect(await response.json()).toMatchObject({ code: '42501', message: containmentPermissionError })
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
    const { error: seedError } = await getSupabaseClient().from('group_members').upsert({
      group_id: containmentBillingGroupId,
      user_id: USER_ID,
      added_by: USER_ID,
    }, { onConflict: 'group_id,user_id', ignoreDuplicates: true })
    expect(seedError).toBeNull()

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
    expect(await response.json()).toMatchObject({ code: '42501', message: containmentPermissionError })

    const { data, error } = await getSupabaseClient().from('group_members')
      .select('user_id, added_by')
      .eq('group_id', containmentBillingGroupId)
    expect(error).toBeNull()
    expect(data).toEqual([{ user_id: USER_ID, added_by: USER_ID }])
  })
})
