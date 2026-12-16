import { randomUUID } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import {
  BASE_URL,
  executeSQL,
  getAuthHeadersForCredentials,
  getSupabaseClient,
  USER_PASSWORD,
} from './test-utils.ts'

const TEST_ID = randomUUID()
const ORG_ID = randomUUID()
const APP_UUID = randomUUID()
const PUBLIC_APP_ID = `com.apikey.escalation.${TEST_ID}`
const APIKEY_MANAGER_EMAIL = `apikey-manager-only-${TEST_ID}@capgo.app`
const DEPLOY_MANAGER_EMAIL = `apikey-deploy-manager-${TEST_ID}@capgo.app`
const ORG_ADMIN_EMAIL = `apikey-org-admin-${TEST_ID}@capgo.app`
const BOOTSTRAP_EMAIL = `apikey-escalation-bootstrap-${TEST_ID}@capgo.app`
const CHANNEL_NAME = `escalation-channel-${TEST_ID.slice(0, 8)}`

let apikeyManagerUserId: string
let deployManagerUserId: string
let bootstrapUserId: string
let orgAdminUserId: string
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

beforeAll(async () => {
  const supabase = getSupabaseClient()

  bootstrapUserId = await createConfirmedAuthUser(BOOTSTRAP_EMAIL)
  apikeyManagerUserId = await createConfirmedAuthUser(APIKEY_MANAGER_EMAIL)
  deployManagerUserId = await createConfirmedAuthUser(DEPLOY_MANAGER_EMAIL)
  orgAdminUserId = await createConfirmedAuthUser(ORG_ADMIN_EMAIL)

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
        ($4::uuid, public.rbac_role_org_admin())
    ) AS principal(user_id, role_name)
    JOIN public.roles roles
      ON roles.name = principal.role_name
      AND roles.scope_type = public.rbac_scope_org()
  `, [ORG_ID, apikeyManagerUserId, deployManagerUserId, orgAdminUserId])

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

  for (const userId of [apikeyManagerUserId, deployManagerUserId, orgAdminUserId, bootstrapUserId]) {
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

    await fetch(`${BASE_URL}/apikey/${body.id}`, {
      method: 'DELETE',
      headers: orgAdminHeaders,
    })
  })

  describe('PATCH /private/role_bindings/:id on an API key binding', () => {
    async function createOrgMemberKeyBinding(name: string) {
      const response = await createApiKeyWithBindings(orgAdminHeaders, name, [{
        role_name: 'org_member',
        scope_type: 'org',
        org_id: ORG_ID,
      }])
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
        await fetch(`${BASE_URL}/apikey/${apikeyId}`, { method: 'DELETE', headers: orgAdminHeaders })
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
        await fetch(`${BASE_URL}/apikey/${apikeyId}`, { method: 'DELETE', headers: orgAdminHeaders })
      }
    })
  })
})
