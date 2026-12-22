import type { Database } from '../supabase/functions/_backend/utils/supabase.types.ts'
import { randomUUID } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createClient } from './sql-data-client.ts'
import {
  BASE_URL,
  createDirectApiKeyWithBindings,
  executeSQL,
  getAuthHeadersForCredentials,
  getSupabaseClient,
  SUPABASE_ANON_KEY,
  SUPABASE_BASE_URL,
  USER_PASSWORD,
} from './test-utils.ts'

const TEST_ID = randomUUID()
const ORG_ID = randomUUID()
const APP_UUID = randomUUID()
const PUBLIC_APP_ID = `com.apikey.escalation.${TEST_ID}`
const APIKEY_MANAGER_EMAIL = `apikey-manager-only-${TEST_ID}@capgo.app`
const DEPLOY_MANAGER_EMAIL = `apikey-deploy-manager-${TEST_ID}@capgo.app`
const MEMBER_EMAIL = `apikey-escalation-member-${TEST_ID}@capgo.app`
const SUPER_ADMIN_EMAIL = `apikey-escalation-super-admin-${TEST_ID}@capgo.app`
const ORG_ADMIN_EMAIL = `apikey-org-admin-${TEST_ID}@capgo.app`
const BOOTSTRAP_EMAIL = `apikey-escalation-bootstrap-${TEST_ID}@capgo.app`
// Test-only roles carrying app.transfer, which org_admin does not hold.
const APP_TRANSFER_ROLE = `test_app_transfer_${TEST_ID.slice(0, 8)}`
const CHANNEL_TRANSFER_ROLE = `test_channel_transfer_${TEST_ID.slice(0, 8)}`
const CHANNEL_NAME = `escalation-channel-${TEST_ID.slice(0, 8)}`

let apikeyManagerUserId: string
let deployManagerUserId: string
let bootstrapUserId: string
let orgAdminUserId: string
let memberUserId: string
let superAdminUserId: string
let orgAdminHeaders: Record<string, string>
let apikeyManagerHeaders: Record<string, string>
let deployManagerHeaders: Record<string, string>
let channelLegacyId: number

async function createConfirmedAuthUser(email: string, password = USER_PASSWORD) {
  const supabase = getSupabaseClient()
  const { data, error } = await supabase.auth.admin.createUser({
    email,
    password,
    email_confirm: true,
  })
  if (error || !data.user) {
    throw error ?? new Error(`Failed to create auth user for ${email}`)
  }

  const { error: userError } = await supabase.from('users').insert({
    id: data.user.id,
    email,
  })
  if (userError)
    throw userError

  return data.user.id
}

async function createApiKeyWithBindings(
  headers: Record<string, string>,
  name: string,
  bindings: Array<Record<string, unknown>>,
) {
  return fetch(`${BASE_URL}/apikey`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      ...headers,
    },
    body: JSON.stringify({ name, bindings }),
  })
}

async function deleteApiKeyBestEffort(apikeyId: number, headers: Record<string, string>) {
  try {
    const response = await fetch(`${BASE_URL}/apikey/${apikeyId}`, { method: 'DELETE', headers })
    if (response.ok)
      return
  }
  catch {
    // Fall back to SQL cleanup below.
  }
  try {
    await executeSQL('DELETE FROM public.apikeys WHERE id = $1', [apikeyId])
  }
  catch (error) {
    console.warn(`deleteApiKeyBestEffort: SQL fallback failed for apikey ${apikeyId}`, error)
  }
}

async function deleteApiKeysBestEffort(apikeyIds: number[], headers: Record<string, string>) {
  for (const apikeyId of apikeyIds)
    await deleteApiKeyBestEffort(apikeyId, headers)
}

beforeAll(async () => {
  const supabase = getSupabaseClient()

  bootstrapUserId = await createConfirmedAuthUser(BOOTSTRAP_EMAIL)
  apikeyManagerUserId = await createConfirmedAuthUser(APIKEY_MANAGER_EMAIL)
  deployManagerUserId = await createConfirmedAuthUser(DEPLOY_MANAGER_EMAIL)
  orgAdminUserId = await createConfirmedAuthUser(ORG_ADMIN_EMAIL)
  memberUserId = await createConfirmedAuthUser(MEMBER_EMAIL)
  superAdminUserId = await createConfirmedAuthUser(SUPER_ADMIN_EMAIL)

  const { error: orgError } = await supabase.from('orgs').insert({
    id: ORG_ID,
    created_by: bootstrapUserId,
    name: `API Key Escalation Org ${TEST_ID}`,
    management_email: APIKEY_MANAGER_EMAIL,
  })
  if (orgError)
    throw orgError

  await executeSQL(`
    INSERT INTO public.role_bindings (
      principal_type, principal_id, role_id, scope_type, org_id, granted_by, reason, is_direct
    )
    SELECT public.rbac_principal_user(), principal.user_id::uuid, roles.id, public.rbac_scope_org(), $1::uuid, principal.user_id::uuid, 'apikey escalation test binding', true
    FROM (
      VALUES
        ($2::uuid, public.rbac_role_apikey_manager()),
        ($3::uuid, public.rbac_role_apikey_manager()),
        ($4::uuid, public.rbac_role_org_admin()),
        ($5::uuid, public.rbac_role_org_member()),
        ($6::uuid, public.rbac_role_org_super_admin())
    ) AS principal(user_id, role_name)
    JOIN public.roles roles
      ON roles.name = principal.role_name
      AND roles.scope_type = public.rbac_scope_org()
  `, [ORG_ID, apikeyManagerUserId, deployManagerUserId, orgAdminUserId, memberUserId, superAdminUserId])

  await executeSQL(`
    WITH new_roles AS (
      INSERT INTO public.roles (name, scope_type, description, priority_rank, is_assignable)
      VALUES ($1, public.rbac_scope_app(), 'escalation test only', 0, true),
             ($2, public.rbac_scope_channel(), 'escalation test only', 0, true)
      RETURNING id
    )
    INSERT INTO public.role_permissions (role_id, permission_id)
    SELECT new_roles.id, permissions.id
    FROM new_roles
    JOIN public.permissions ON permissions.key = public.rbac_perm_app_transfer()
  `, [APP_TRANSFER_ROLE, CHANNEL_TRANSFER_ROLE])

  const { error: appError } = await supabase.from('apps').insert({
    id: APP_UUID,
    app_id: PUBLIC_APP_ID,
    owner_org: ORG_ID,
    icon_url: 'apikey-escalation-test-icon',
    name: `Escalation App ${TEST_ID}`,
    user_id: apikeyManagerUserId,
  })
  if (appError)
    throw appError

  const versionName = `escalation-version-${TEST_ID.slice(0, 8)}`
  const { data: version, error: versionError } = await supabase
    .from('app_versions')
    .insert({
      app_id: PUBLIC_APP_ID,
      name: versionName,
      owner_org: ORG_ID,
      user_id: apikeyManagerUserId,
      checksum: `checksum-${TEST_ID}`,
      storage_provider: 'r2',
      r2_path: `orgs/${ORG_ID}/apps/${PUBLIC_APP_ID}/${versionName}.zip`,
      deleted: false,
    })
    .select('id')
    .single()
  if (versionError)
    throw versionError

  const { data: channel, error: channelError } = await supabase
    .from('channels')
    .insert({
      app_id: PUBLIC_APP_ID,
      name: CHANNEL_NAME,
      version: version.id,
      owner_org: ORG_ID,
      created_by: apikeyManagerUserId,
      public: false,
      allow_emulator: false,
    })
    .select('id, rbac_id')
    .single()
  if (channelError)
    throw channelError

  channelLegacyId = channel.id

  await executeSQL(`
    INSERT INTO public.role_bindings (
      principal_type, principal_id, role_id, scope_type, org_id, app_id, granted_by, reason, is_direct
    )
    SELECT public.rbac_principal_user(), $2::uuid, roles.id, public.rbac_scope_app(), $1::uuid, $3::uuid, $2::uuid, 'apikey escalation deploy manager binding', true
    FROM public.roles roles
    WHERE roles.name = public.rbac_role_app_developer()
      AND roles.scope_type = public.rbac_scope_app()
  `, [ORG_ID, deployManagerUserId, APP_UUID])

  apikeyManagerHeaders = await getAuthHeadersForCredentials(APIKEY_MANAGER_EMAIL, USER_PASSWORD)
  deployManagerHeaders = await getAuthHeadersForCredentials(DEPLOY_MANAGER_EMAIL, USER_PASSWORD)
  orgAdminHeaders = await getAuthHeadersForCredentials(ORG_ADMIN_EMAIL, USER_PASSWORD)
})

afterAll(async () => {
  const supabase = getSupabaseClient()
  await supabase.from('channels').delete().eq('app_id', PUBLIC_APP_ID)
  await supabase.from('app_versions').delete().eq('app_id', PUBLIC_APP_ID)
  await supabase.from('apps').delete().eq('app_id', PUBLIC_APP_ID)
  await supabase.from('orgs').delete().eq('id', ORG_ID)
  await executeSQL('DELETE FROM public.role_bindings WHERE role_id IN (SELECT id FROM public.roles WHERE name = ANY($1::text[]))', [[APP_TRANSFER_ROLE, CHANNEL_TRANSFER_ROLE]])
  await executeSQL('DELETE FROM public.roles WHERE name = ANY($1::text[])', [[APP_TRANSFER_ROLE, CHANNEL_TRANSFER_ROLE]])

  for (const userId of [apikeyManagerUserId, deployManagerUserId, orgAdminUserId, memberUserId, superAdminUserId, bootstrapUserId]) {
    if (userId) {
      const { error } = await supabase.auth.admin.deleteUser(userId)
      if (error)
        throw error
    }
  }
})

describe('apikey role binding permission escalation guard', () => {
  const deployAppRoles = ['app_uploader', 'app_developer'] as const
  const deployChannelRoles = ['channel_uploader', 'channel_developer'] as const

  for (const roleName of deployAppRoles) {
    it.concurrent(`apikey_manager cannot mint ${roleName} API keys`, async () => {
      const response = await createApiKeyWithBindings(apikeyManagerHeaders, `blocked-${roleName}-${TEST_ID}`, [{
        role_name: roleName,
        scope_type: 'app',
        org_id: ORG_ID,
        app_id: APP_UUID,
      }])

      expect(response.status).toBe(403)
      await expect(response.json()).resolves.toMatchObject({
        error: 'binding_failed',
        message: 'Cannot assign a role whose permissions exceed your own',
      })
    })
  }

  for (const roleName of deployChannelRoles) {
    it.concurrent(`apikey_manager cannot mint ${roleName} API keys`, async () => {
      const response = await createApiKeyWithBindings(apikeyManagerHeaders, `blocked-${roleName}-${TEST_ID}`, [{
        role_name: roleName,
        scope_type: 'channel',
        org_id: ORG_ID,
        app_id: APP_UUID,
        channel_id: channelLegacyId,
      }])

      expect(response.status).toBe(403)
      await expect(response.json()).resolves.toMatchObject({
        error: 'binding_failed',
        message: 'Cannot assign a role whose permissions exceed your own',
      })
    })
  }

  it.concurrent('deploy-capable caller can still mint app_developer API keys', async () => {
    const response = await createApiKeyWithBindings(deployManagerHeaders, `allowed-app-developer-${TEST_ID}`, [{
      role_name: 'app_developer',
      scope_type: 'app',
      org_id: ORG_ID,
      app_id: APP_UUID,
    }])

    expect(response.status).toBe(200)
    const body = await response.json() as { id: number }
    expect(body.id).toBeGreaterThan(0)

    await fetch(`${BASE_URL}/apikey/${body.id}`, {
      method: 'DELETE',
      headers: deployManagerHeaders,
    })
  })

  it.concurrent('apikey_manager is still blocked from minting app_admin by the deny-list', async () => {
    const response = await createApiKeyWithBindings(apikeyManagerHeaders, `blocked-app-admin-${TEST_ID}`, [{
      role_name: 'app_admin',
      scope_type: 'app',
      org_id: ORG_ID,
      app_id: APP_UUID,
    }])

    expect(response.status).toBe(403)
    await expect(response.json()).resolves.toMatchObject({
      error: 'forbidden_binding',
    })
  })

  it.concurrent('apikey_manager can still mint org_member API keys', async () => {
    const response = await createApiKeyWithBindings(apikeyManagerHeaders, `allowed-org-member-${TEST_ID}`, [{
      role_name: 'org_member',
      scope_type: 'org',
      org_id: ORG_ID,
    }])

    expect(response.status).toBe(200)
    const body = await response.json() as { id: number }
    expect(body.id).toBeGreaterThan(0)

    await fetch(`${BASE_URL}/apikey/${body.id}`, {
      method: 'DELETE',
      headers: apikeyManagerHeaders,
    })
  })

  it.concurrent('org_admin cannot mint org_billing_admin API keys', async () => {
    const response = await createApiKeyWithBindings(orgAdminHeaders, `blocked-org-billing-admin-${TEST_ID}`, [{
      role_name: 'org_billing_admin',
      scope_type: 'org',
      org_id: ORG_ID,
    }])

    expect(response.status).toBe(403)
    await expect(response.json()).resolves.toMatchObject({
      error: 'binding_failed',
      message: 'Cannot assign a role whose permissions exceed your own',
    })
  })

  it.concurrent('org_admin can still mint org_member API keys', async () => {
    const response = await createApiKeyWithBindings(orgAdminHeaders, `allowed-org-admin-member-${TEST_ID}`, [{
      role_name: 'org_member',
      scope_type: 'org',
      org_id: ORG_ID,
    }])

    expect(response.status).toBe(200)
    const body = await response.json() as { id: number }
    expect(body.id).toBeGreaterThan(0)

    await deleteApiKeyBestEffort(body.id, orgAdminHeaders)
  })

  describe('PATCH /private/role_bindings/:id on an API key binding', () => {
    async function createKeyBinding(name: string, binding: Record<string, unknown>) {
      const response = await createApiKeyWithBindings(orgAdminHeaders, name, [binding])
      expect(response.status).toBe(200)
      const body = await response.json() as { id: number }
      const [row] = await executeSQL<{ binding_id: string }>(
        `SELECT rb.id AS binding_id
         FROM public.apikeys ak
         JOIN public.role_bindings rb ON rb.principal_id = ak.rbac_id AND rb.principal_type = public.rbac_principal_apikey()
         WHERE ak.id = $1`,
        [body.id],
      )
      return { apikeyId: body.id, bindingId: row.binding_id }
    }

    function createOrgMemberKeyBinding(name: string) {
      return createKeyBinding(name, { role_name: 'org_member', scope_type: 'org', org_id: ORG_ID })
    }

    async function bindingRoleName(bindingId: string) {
      const [row] = await executeSQL<{ name: string }>(
        'SELECT r.name FROM public.role_bindings rb JOIN public.roles r ON r.id = rb.role_id WHERE rb.id = $1',
        [bindingId],
      )
      return row?.name
    }

    function patchBinding(bindingId: string, roleName: string) {
      return fetch(`${BASE_URL}/private/role_bindings/${bindingId}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json', ...orgAdminHeaders },
        body: JSON.stringify({ role_name: roleName }),
      })
    }

    it.concurrent('org_admin cannot patch a key binding to org_billing_admin', async () => {
      const { apikeyId, bindingId } = await createOrgMemberKeyBinding(`patch-blocked-${TEST_ID}`)
      try {
        const response = await patchBinding(bindingId, 'org_billing_admin')
        expect(response.status).toBe(403)
        await expect(response.json()).resolves.toMatchObject({
          error: 'Cannot assign a role whose permissions exceed your own',
        })

        const [unchanged] = await executeSQL<{ name: string }>(
          'SELECT r.name FROM public.role_bindings rb JOIN public.roles r ON r.id = rb.role_id WHERE rb.id = $1',
          [bindingId],
        )
        expect(unchanged.name).toBe('org_member')
      }
      finally {
        await deleteApiKeyBestEffort(apikeyId, orgAdminHeaders)
      }
    })

    it.concurrent('org_admin can still patch a key binding to a role it fully holds', async () => {
      const { apikeyId, bindingId } = await createOrgMemberKeyBinding(`patch-allowed-${TEST_ID}`)
      try {
        const response = await patchBinding(bindingId, 'org_admin')
        expect(response.status).toBe(200)

        const [updated] = await executeSQL<{ name: string }>(
          'SELECT r.name FROM public.role_bindings rb JOIN public.roles r ON r.id = rb.role_id WHERE rb.id = $1',
          [bindingId],
        )
        expect(updated.name).toBe('org_admin')
      }
      finally {
        await deleteApiKeyBestEffort(apikeyId, orgAdminHeaders)
      }
    })
  
    it.concurrent('org_admin can patch an app-scoped key binding to a role it holds', async () => {
      const { apikeyId, bindingId } = await createKeyBinding(`patch-app-${TEST_ID}`, {
        role_name: 'app_uploader',
        scope_type: 'app',
        org_id: ORG_ID,
        app_id: APP_UUID,
      })
      try {
        const response = await patchBinding(bindingId, 'app_developer')
        expect(response.status).toBe(200)
        expect(await bindingRoleName(bindingId)).toBe('app_developer')
      }
      finally {
        await deleteApiKeyBestEffort(apikeyId, orgAdminHeaders)
      }
    })

    it.concurrent('org_admin can patch a channel-scoped key binding to a role it holds', async () => {
      const { apikeyId, bindingId } = await createKeyBinding(`patch-channel-${TEST_ID}`, {
        role_name: 'channel_uploader',
        scope_type: 'channel',
        org_id: ORG_ID,
        app_id: APP_UUID,
        channel_id: channelLegacyId,
      })
      try {
        const response = await patchBinding(bindingId, 'channel_developer')
        expect(response.status).toBe(200)
        expect(await bindingRoleName(bindingId)).toBe('channel_developer')
      }
      finally {
        await deleteApiKeyBestEffort(apikeyId, orgAdminHeaders)
      }
    })

    it.concurrent('org_admin cannot patch an app-scoped key binding to an app role with a permission it lacks', async () => {
      const { apikeyId, bindingId } = await createKeyBinding(`patch-app-escalation-${TEST_ID}`, {
        role_name: 'app_uploader',
        scope_type: 'app',
        org_id: ORG_ID,
        app_id: APP_UUID,
      })
      try {
        const response = await patchBinding(bindingId, APP_TRANSFER_ROLE)
        expect(response.status).toBe(403)
        await expect(response.json()).resolves.toMatchObject({
          error: 'Cannot assign a role whose permissions exceed your own',
        })
        expect(await bindingRoleName(bindingId)).toBe('app_uploader')
      }
      finally {
        await deleteApiKeyBestEffort(apikeyId, orgAdminHeaders)
      }
    })

    it.concurrent('org_admin cannot patch a channel-scoped key binding to a channel role with a permission it lacks', async () => {
      const { apikeyId, bindingId } = await createKeyBinding(`patch-channel-escalation-${TEST_ID}`, {
        role_name: 'channel_uploader',
        scope_type: 'channel',
        org_id: ORG_ID,
        app_id: APP_UUID,
        channel_id: channelLegacyId,
      })
      try {
        const response = await patchBinding(bindingId, CHANNEL_TRANSFER_ROLE)
        expect(response.status).toBe(403)
        await expect(response.json()).resolves.toMatchObject({
          error: 'Cannot assign a role whose permissions exceed your own',
        })
        expect(await bindingRoleName(bindingId)).toBe('channel_uploader')
      }
      finally {
        await deleteApiKeyBestEffort(apikeyId, orgAdminHeaders)
      }
    })

    it.concurrent('a channel-scoped key binding cannot take an app role', async () => {
      const { apikeyId, bindingId } = await createKeyBinding(`patch-channel-scope-${TEST_ID}`, {
        role_name: 'channel_uploader',
        scope_type: 'channel',
        org_id: ORG_ID,
        app_id: APP_UUID,
        channel_id: channelLegacyId,
      })
      try {
        const response = await patchBinding(bindingId, 'app_developer')
        expect(response.status).toBe(400)
        expect(await bindingRoleName(bindingId)).toBe('channel_uploader')
      }
      finally {
        await deleteApiKeyBestEffort(apikeyId, orgAdminHeaders)
      }
    })

    it('applies the same rule to user bindings', async () => {
      const [row] = await executeSQL<{ binding_id: string }>(
        `SELECT id AS binding_id FROM public.role_bindings
         WHERE principal_type = public.rbac_principal_user() AND principal_id = $1 AND org_id = $2 AND scope_type = public.rbac_scope_org()`,
        [memberUserId, ORG_ID],
      )

      const denied = await patchBinding(row.binding_id, 'org_billing_admin')
      expect(denied.status).toBe(403)
      await expect(denied.json()).resolves.toMatchObject({
        error: 'Cannot assign a role whose permissions exceed your own',
      })
      expect(await bindingRoleName(row.binding_id)).toBe('org_member')

      const allowed = await patchBinding(row.binding_id, 'org_admin')
      expect(allowed.status).toBe(200)
      expect(await bindingRoleName(row.binding_id)).toBe('org_admin')
    })

    it('checks an API key caller of PUT /organization/members against the key bindings', async () => {
      // The owner is org_super_admin (holds org.update_billing), the key is only
      // org_admin. The key passes the rank check for org_billing_admin (90 >= 80)
      // but does not hold org.update_billing, so the request must be refused:
      // the key's own bindings decide, not its owner's.
      const key = await createDirectApiKeyWithBindings({
        userId: superAdminUserId,
        key: randomUUID(),
        name: `members-put-key-${TEST_ID}`,
        orgId: ORG_ID,
        roleName: 'org_admin',
      })
      if (!key?.key || typeof key.id !== 'number')
        throw new Error('Failed to seed API key')
      const keyHeaders = { 'Content-Type': 'application/json', 'capgkey': key.key }
      const [row] = await executeSQL<{ binding_id: string }>(
        `SELECT id AS binding_id FROM public.role_bindings
         WHERE principal_type = public.rbac_principal_user() AND principal_id = $1 AND org_id = $2 AND scope_type = public.rbac_scope_org()`,
        [memberUserId, ORG_ID],
      )
      try {
        const denied = await fetch(`${BASE_URL}/organization/members`, {
          method: 'PUT',
          headers: keyHeaders,
          body: JSON.stringify({ orgId: ORG_ID, email: MEMBER_EMAIL, role: 'org_billing_admin' }),
        })
        expect(denied.status).toBe(403)
        await expect(denied.json()).resolves.toMatchObject({ error: 'cannot_assign_role_permissions' })
        expect(await bindingRoleName(row.binding_id)).not.toBe('org_billing_admin')

        const allowed = await fetch(`${BASE_URL}/organization/members`, {
          method: 'PUT',
          headers: keyHeaders,
          body: JSON.stringify({ orgId: ORG_ID, email: MEMBER_EMAIL, role: 'org_member' }),
        })
        expect(allowed.status).toBe(200)
        expect(await bindingRoleName(row.binding_id)).toBe('org_member')
      }
      finally {
        await deleteApiKeyBestEffort(key.id, orgAdminHeaders)
      }
    })

    it('checks an API key caller of POST /organization/members against the key bindings', async () => {
      // Same setup as the PUT case: an org_admin key passes the rank check for
      // org_billing_admin but does not hold org.update_billing, so it cannot
      // invite someone into that role either.
      const key = await createDirectApiKeyWithBindings({
        userId: superAdminUserId,
        key: randomUUID(),
        name: `members-post-key-${TEST_ID}`,
        orgId: ORG_ID,
        roleName: 'org_admin',
      })
      if (!key?.key || typeof key.id !== 'number')
        throw new Error('Failed to seed API key')
      const inviteEmail = `invite-containment-${TEST_ID}@capgo.app`
      try {
        const denied = await fetch(`${BASE_URL}/organization/members`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'capgkey': key.key },
          body: JSON.stringify({ orgId: ORG_ID, email: inviteEmail, invite_type: 'org_billing_admin' }),
        })
        expect(denied.status).toBe(403)
        await expect(denied.json()).resolves.toMatchObject({ error: 'cannot_assign_role_permissions' })
        const pending = await executeSQL<{ id: number }>('SELECT id FROM public.tmp_users WHERE email = $1 AND org_id = $2', [inviteEmail, ORG_ID])
        expect(pending).toHaveLength(0)
      }
      finally {
        await deleteApiKeyBestEffort(key.id, orgAdminHeaders)
      }
    })
})
})

describe('API key PUT replaces bindings without re-granting unchanged access', () => {
  async function keyBindingRole(apikeyId: number) {
    const [row] = await executeSQL<{ name: string }>(
      `SELECT r.name
       FROM public.apikeys ak
       JOIN public.role_bindings rb ON rb.principal_id = ak.rbac_id AND rb.principal_type = public.rbac_principal_apikey()
       JOIN public.roles r ON r.id = rb.role_id
       WHERE ak.id = $1`,
      [apikeyId],
    )
    return row?.name
  }

  async function keyExpiresAt(apikeyId: number) {
    const [row] = await executeSQL<{ expires_at: string | null }>('SELECT expires_at FROM public.apikeys WHERE id = $1', [apikeyId])
    return row?.expires_at ? new Date(row.expires_at).getTime() : null
  }

  function putKey(apikeyId: number, body: Record<string, unknown>) {
    return fetch(`${BASE_URL}/apikey/${apikeyId}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json', ...orgAdminHeaders },
      body: JSON.stringify(body),
    })
  }

  it('org_admin cannot extend key expiry while resending an org_billing_admin binding it does not hold', async () => {
    const key = await createDirectApiKeyWithBindings({
      userId: orgAdminUserId,
      key: randomUUID(),
      name: `extend-blocked-${TEST_ID}`,
      orgId: ORG_ID,
      roleName: 'org_billing_admin',
      expiresAt: new Date(Date.now() + 7 * 24 * 3600 * 1000).toISOString(),
    })
    if (!key || typeof key.id !== 'number')
      throw new Error('Failed to seed API key')
    try {
      const longer = new Date(Date.now() + 30 * 24 * 3600 * 1000)
      const before = await keyExpiresAt(key.id)
      const response = await putKey(key.id, {
        expires_at: longer.toISOString(),
        bindings: [{ role_name: 'org_billing_admin', scope_type: 'org', org_id: ORG_ID }],
      })
      expect(response.status).toBe(403)
      await expect(response.json()).resolves.toMatchObject({ error: 'binding_failed' })
      expect(await keyExpiresAt(key.id)).toBe(before)
      expect(await keyBindingRole(key.id)).toBe('org_billing_admin')
    }
    finally {
      await deleteApiKeyBestEffort(key.id, orgAdminHeaders)
    }
  })

  it('org_admin can shorten a key expiry while resending an unchanged org_billing_admin binding', async () => {
    const key = await createDirectApiKeyWithBindings({
      userId: orgAdminUserId,
      key: randomUUID(),
      name: `unchanged-binding-${TEST_ID}`,
      orgId: ORG_ID,
      roleName: 'org_billing_admin',
      expiresAt: new Date(Date.now() + 30 * 24 * 3600 * 1000).toISOString(),
    })
    if (!key || typeof key.id !== 'number')
      throw new Error('Failed to seed API key')
    try {
      const shorter = new Date(Date.now() + 7 * 24 * 3600 * 1000)
      const response = await putKey(key.id, {
        expires_at: shorter.toISOString(),
        bindings: [{ role_name: 'org_billing_admin', scope_type: 'org', org_id: ORG_ID }],
      })
      expect(response.status).toBe(200)
      expect(await keyBindingRole(key.id)).toBe('org_billing_admin')
      expect(Math.abs((await keyExpiresAt(key.id))! - shorter.getTime())).toBeLessThan(1000)
    }
    finally {
      await deleteApiKeyBestEffort(key.id, orgAdminHeaders)
    }
  })

  it('a time-limited key binding is not treated as unchanged, because the replacement drops its expiry', async () => {
    const key = await createDirectApiKeyWithBindings({
      userId: orgAdminUserId,
      key: randomUUID(),
      name: `limited-binding-${TEST_ID}`,
      orgId: ORG_ID,
      roleName: 'org_billing_admin',
      expiresAt: new Date(Date.now() + 30 * 24 * 3600 * 1000).toISOString(),
    })
    if (!key || typeof key.id !== 'number')
      throw new Error('Failed to seed API key')
    try {
      await executeSQL(
        `UPDATE public.role_bindings SET expires_at = now() + interval '10 days'
         WHERE principal_type = public.rbac_principal_apikey() AND principal_id = $1::uuid`,
        [key.rbac_id],
      )
      const bindingExpiresAt = async () => {
        const rows = await executeSQL<{ expires_at: string | null }>(
          `SELECT expires_at FROM public.role_bindings WHERE principal_type = public.rbac_principal_apikey() AND principal_id = $1::uuid`,
          [key.rbac_id],
        )
        expect(rows).toHaveLength(1)
        expect(rows[0].expires_at).not.toBeNull()
        return new Date(rows[0].expires_at!).getTime()
      }
      const bindingExpiryBefore = await bindingExpiresAt()
      const keyExpiryBefore = await keyExpiresAt(key.id)
      const response = await putKey(key.id, {
        expires_at: new Date(Date.now() + 7 * 24 * 3600 * 1000).toISOString(),
        bindings: [{ role_name: 'org_billing_admin', scope_type: 'org', org_id: ORG_ID }],
      })
      expect(response.status).toBe(403)
      await expect(response.json()).resolves.toMatchObject({ error: 'binding_failed' })
      // The whole replacement rolled back: same binding, same binding expiry, same key expiry.
      expect(await bindingExpiresAt()).toBe(bindingExpiryBefore)
      expect(await keyExpiresAt(key.id)).toBe(keyExpiryBefore)
      expect(await keyBindingRole(key.id)).toBe('org_billing_admin')
    }
    finally {
      await deleteApiKeyBestEffort(key.id, orgAdminHeaders)
    }
  })

  it('org_admin still cannot add org_billing_admin to a key that did not hold it', async () => {
    const key = await createDirectApiKeyWithBindings({
      userId: orgAdminUserId,
      key: randomUUID(),
      name: `new-binding-${TEST_ID}`,
      orgId: ORG_ID,
      roleName: 'org_member',
      expiresAt: new Date(Date.now() + 30 * 24 * 3600 * 1000).toISOString(),
    })
    if (!key || typeof key.id !== 'number')
      throw new Error('Failed to seed API key')
    try {
      const before = await keyExpiresAt(key.id)
      const response = await putKey(key.id, {
        expires_at: new Date(Date.now() + 7 * 24 * 3600 * 1000).toISOString(),
        bindings: [{ role_name: 'org_billing_admin', scope_type: 'org', org_id: ORG_ID }],
      })
      expect(response.status).toBe(403)
      await expect(response.json()).resolves.toMatchObject({
        error: 'binding_failed',
        message: 'Cannot assign a role whose permissions exceed your own',
      })
      // The whole replacement rolled back: role and expiry are unchanged.
      expect(await keyBindingRole(key.id)).toBe('org_member')
      expect(await keyExpiresAt(key.id)).toBe(before)
    }
    finally {
      await deleteApiKeyBestEffort(key.id, orgAdminHeaders)
    }
  })
})

describe('direct PostgREST writes on role_bindings', () => {
  const PERMISSION_DENIED = '42501'
  const CONTAINMENT_DENIED = 'Cannot assign a role whose permissions exceed your own'

  async function billingRoleId() {
    const [row] = await executeSQL<{ id: string }>(
      `SELECT id FROM public.roles WHERE name = 'org_billing_admin' AND scope_type = 'org'`,
    )
    return row.id
  }

  function orgAdminClient() {
    return createClient<Database>(SUPABASE_BASE_URL, SUPABASE_ANON_KEY, {
      auth: { persistSession: false },
      global: { headers: { Authorization: orgAdminHeaders.Authorization ?? orgAdminHeaders.authorization } },
    })
  }

  function capgkeyClient(capgkey: string) {
    return createClient<Database>(SUPABASE_BASE_URL, SUPABASE_ANON_KEY, {
      auth: { persistSession: false },
      global: { headers: { capgkey } },
    })
  }

  async function seedKey(name: string, userId: string) {
    const key = await createDirectApiKeyWithBindings({
      userId,
      key: randomUUID(),
      name: `${name}-${TEST_ID}`,
      orgId: ORG_ID,
      roleName: 'org_admin',
    })
    if (!key?.key || typeof key.id !== 'number')
      throw new Error('Failed to seed API key')
    return { id: key.id, key: key.key, rbacId: key.rbac_id }
  }

  it('an authenticated org_admin cannot update a member binding to org_billing_admin', async () => {
    const [row] = await executeSQL<{ binding_id: string }>(
      `SELECT id AS binding_id FROM public.role_bindings
       WHERE principal_type = public.rbac_principal_user() AND principal_id = $1 AND org_id = $2 AND scope_type = public.rbac_scope_org()`,
      [memberUserId, ORG_ID],
    )
    const { error } = await orgAdminClient()
      .from('role_bindings')
      .update({ role_id: await billingRoleId() })
      .eq('id', row.binding_id)
    expect(error?.code).toBe(PERMISSION_DENIED)

    const [after] = await executeSQL<{ name: string }>(
      'SELECT r.name FROM public.role_bindings rb JOIN public.roles r ON r.id = rb.role_id WHERE rb.id = $1',
      [row.binding_id],
    )
    expect(after.name).not.toBe('org_billing_admin')
  })

  it('an authenticated org_admin cannot insert an org_billing_admin binding for an API key', async () => {
    const target = await seedKey('postgrest-target', orgAdminUserId)
    try {
      const { error } = await orgAdminClient()
        .from('role_bindings')
        .insert({
          principal_type: 'apikey',
          principal_id: target.rbacId,
          role_id: await billingRoleId(),
          scope_type: 'org',
          org_id: ORG_ID,
          granted_by: orgAdminUserId,
          reason: 'direct write',
          is_direct: true,
        })
      expect(error?.code).toBe(PERMISSION_DENIED)
      expect(error?.message).toContain(CONTAINMENT_DENIED)
    }
    finally {
      await deleteApiKeyBestEffort(target.id, orgAdminHeaders)
    }
  })

  it('an org_admin API key sent in the capgkey header cannot insert an org_billing_admin binding', async () => {
    const caller = await seedKey('postgrest-capgkey-caller', superAdminUserId)
    const target = await seedKey('postgrest-capgkey-target', orgAdminUserId)
    try {
      const { error } = await capgkeyClient(caller.key)
        .from('role_bindings')
        .insert({
          principal_type: 'apikey',
          principal_id: target.rbacId,
          role_id: await billingRoleId(),
          scope_type: 'org',
          org_id: ORG_ID,
          granted_by: superAdminUserId,
          reason: 'direct write',
          is_direct: true,
        })
      // The message tells the containment refusal apart from a row level policy denial (same code).
      expect(error?.code).toBe(PERMISSION_DENIED)
      expect(error?.message).toContain(CONTAINMENT_DENIED)
    }
    finally {
      await deleteApiKeysBestEffort([caller.id, target.id], orgAdminHeaders)
    }
  })
})
