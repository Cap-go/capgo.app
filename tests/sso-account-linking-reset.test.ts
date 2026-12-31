import { randomUUID } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { Pool } from '../backend/functions/_backend/plugin_runtime/utils/pg_driver.ts'
import { CREATE_DEFAULT_API_KEYS_SQL } from '../backend/functions/_backend/utils/default_apikeys.ts'
import { fetchTestRequest, getAuthHeaders, getAuthHeadersForCredentials, getEndpointUrl, getSupabaseClient, POSTGRES_URL, USER_EMAIL, USER_ID } from './test-utils.ts'

const PASSWORD = 'Password123!'
const ORG_ID = randomUUID()
const CUSTOMER_ID = `cus_sso_reset_${randomUUID()}`
const createdUserIds: string[] = []
const createdOrgIds = [ORG_ID]
let pool: InstanceType<typeof Pool>

type Headers = Record<string, string>

async function must(query: PromiseLike<{ error: unknown }>) {
  const { error } = await query
  if (error)
    throw error
}

beforeAll(async () => {
  pool = new Pool({ connectionString: POSTGRES_URL })
  const admin = getSupabaseClient()
  await must(admin.from('stripe_info').insert({
    customer_id: CUSTOMER_ID,
    status: 'succeeded',
    product_id: 'prod_MH5Jh6ajC9e7ZH',
    subscription_id: `sub_sso_reset_${randomUUID()}`,
    trial_at: new Date(Date.now() + 15 * 24 * 60 * 60 * 1000).toISOString(),
    is_good_plan: true,
  }))
  await must(admin.from('orgs').insert({
    id: ORG_ID,
    name: `SSO reset org ${ORG_ID}`,
    management_email: `sso-reset-${ORG_ID}@example.com`,
    created_by: USER_ID,
    customer_id: CUSTOMER_ID,
  }))
})

afterAll(async () => {
  const admin = getSupabaseClient()
  await (admin.from as any)('sso_providers').delete().eq('org_id', ORG_ID)
  await admin.from('orgs').delete().in('id', createdOrgIds)
  await Promise.allSettled(createdUserIds.map(id => admin.auth.admin.deleteUser(id)))
  await admin.from('stripe_info').delete().eq('customer_id', CUSTOMER_ID)
  await pool.end()
})

/** Connects the domain of the email to SSO. Password signups for it are refused from here on. */
async function connectSso(email: string) {
  const providerId = randomUUID()
  await must((getSupabaseClient().from as any)('sso_providers').insert({
    id: randomUUID(),
    org_id: ORG_ID,
    domain: email.split('@')[1],
    provider_id: providerId,
    status: 'active',
    enforce_sso: false,
    dns_verification_token: `dns-${randomUUID()}`,
  }))
  return `sso:${providerId}`
}

/** Password signup through the public endpoint. Its mailbox is never checked. */
async function signUp(email: string) {
  const response = await fetchTestRequest(getEndpointUrl('/auth/register'), {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email, password: PASSWORD, first_name: 'Jane', last_name: 'Doe' }),
  })
  expect(response.status).toBe(200)
  const { user } = await response.json() as { user: { id: string } }
  createdUserIds.push(user.id)
  return user.id
}

/** An auth user as GoTrue creates it on a first SSO login, with its session. */
async function ssoLogin(email: string, provider: string) {
  const temporaryEmail = `sso-${randomUUID()}@example.com`
  const { data, error } = await getSupabaseClient().auth.admin.createUser({ email: temporaryEmail, password: PASSWORD, email_confirm: true })
  if (error || !data.user)
    throw error ?? new Error('SSO user not created')
  const id = data.user.id
  createdUserIds.push(id)
  const headers = await getAuthHeadersForCredentials(temporaryEmail, PASSWORD)
  await pool.query(
    `update auth.users
     set email = $1, is_sso_user = true, encrypted_password = null,
         raw_app_meta_data = jsonb_build_object('provider', $2::text, 'providers', jsonb_build_array($2::text))
     where id = $3`,
    [email, provider, id],
  )
  await pool.query(
    `update auth.identities
     set provider = $1, provider_id = $2,
         identity_data = jsonb_build_object('sub', $2::text, 'email', $3::text, 'email_verified', true)
     where user_id = $4`,
    [provider, `nameid-${id}`, email, id],
  )
  return { id, headers }
}

async function provision(headers: Headers) {
  const response = await fetchTestRequest(getEndpointUrl('/private/sso/provision-user'), { method: 'POST', headers, body: '{}' })
  expect(response.status).toBe(200)
  return await response.json() as { success: boolean, merged?: boolean }
}

async function jwtStatus(headers: Headers) {
  return (await fetchTestRequest(getEndpointUrl('/apikey'), { headers })).status
}

async function apikeyStatus(key: string) {
  return (await fetchTestRequest(getEndpointUrl('/organization'), { headers: { capgkey: key } })).status
}

async function roleOf(userId: string) {
  const { rows } = await pool.query<{ name: string }>(
    `select r.name from public.role_bindings b join public.roles r on r.id = b.role_id
     where b.principal_type = 'user' and b.principal_id = $1 and b.org_id = $2 and b.scope_type = 'org'`,
    [userId, ORG_ID],
  )
  return rows[0]?.name ?? null
}

/** An account with an organization, an API key and a pending recovery token. */
async function preparePasswordAccount(email: string) {
  const userId = await signUp(email)
  const orgId = randomUUID()
  createdOrgIds.push(orgId)
  await must(getSupabaseClient().from('orgs').insert({ id: orgId, name: `Own org ${orgId}`, management_email: email, created_by: userId }))
  const headers = await getAuthHeadersForCredentials(email, PASSWORD)
  const response = await createApikey(headers, orgId, 'ci key')
  const apikey = await response.json() as { key: string, rbac_id: string }
  expect(response.status).toBe(200)
  await pool.query(
    `insert into auth.one_time_tokens (id, user_id, token_type, token_hash, relates_to, created_at, updated_at)
     values ($1, $2, 'recovery_token', $3, $4, now(), now())`,
    [randomUUID(), userId, `hash-${userId}`, email],
  )
  await pool.query('update auth.users set recovery_token = $1, email_change = $2, email_change_token_new = $3 where id = $4', [`hash-${userId}`, `next-${userId}@example.com`, `new-${userId}`, userId])
  return { userId, orgId, apikey, headers }
}

type Account = Awaited<ReturnType<typeof preparePasswordAccount>>

async function verifyMailbox(userId: string) {
  await must(getSupabaseClient().from('user_security').upsert({ user_id: userId, email_otp_verified_at: new Date().toISOString() }))
}

async function joinSsoOrg(userId: string) {
  await must(getSupabaseClient().from('org_users').insert({ org_id: ORG_ID, user_id: userId, rbac_role_name: 'org_admin' }))
  await pool.query(
    `insert into public.role_bindings (principal_type, principal_id, role_id, scope_type, org_id, granted_by, is_direct)
     select 'user', $1, id, 'org', $2, $3, true from public.roles where name = 'org_admin'`,
    [userId, ORG_ID, USER_ID],
  )
}

/** Enrolling a factor needs a recent mailbox verification, which an email change clears later. */
async function addMfaFactor(userId: string, keepVerified: boolean) {
  await verifyMailbox(userId)
  await pool.query(
    `insert into auth.mfa_factors (id, user_id, friendly_name, factor_type, status, secret, created_at, updated_at)
     values ($1, $2, 'phone', 'totp', 'verified', 'SECRET', now(), now())`,
    [randomUUID(), userId],
  )
  if (!keepVerified)
    await pool.query('update public.user_security set email_otp_verified_at = null where user_id = $1', [userId])
}

function createApikey(headers: Headers, orgId: string, name: string) {
  return fetchTestRequest(getEndpointUrl('/apikey'), {
    method: 'POST',
    headers,
    body: JSON.stringify({ name, bindings: [{ role_name: 'org_member', scope_type: 'org', org_id: orgId }] }),
  })
}

async function countApikeys(userId: string) {
  const { rows: [row] } = await pool.query<{ count: number }>('select count(*)::int as count from public.apikeys where user_id = $1', [userId])
  return row.count
}

async function readAccount(account: Account) {
  const { rows: [state] } = await pool.query<Record<string, unknown>>(
    `select u.encrypted_password is not null as password, u.is_sso_user, u.recovery_token, u.email_change, u.email_change_token_new,
            (select count(*)::int from public.apikeys k where k.user_id = u.id) as apikeys,
            (select count(*)::int from public.role_bindings b where b.principal_id = $2::uuid) as key_bindings,
            (select count(*)::int from auth.one_time_tokens t where t.user_id = u.id) as one_time_tokens,
            (select count(*)::int from auth.sessions s where s.user_id = u.id) as sessions,
            (select count(*)::int from auth.mfa_factors f where f.user_id = u.id) as mfa_factors
     from auth.users u where u.id = $1`,
    [account.userId, account.apikey.rbac_id],
  )
  return state
}

describe('first SSO login for an email with an existing account', () => {
  it.each([
    ['an account with a verified mailbox', true],
    ['a member of the SSO organization without a mailbox verification', false],
  ])('links %s and resets its sessions and credentials', async (_name, verified) => {
    const email = `linked-${randomUUID()}@${randomUUID()}.sso.test`
    const account = await preparePasswordAccount(email)
    // Never sent before the merge, so no Worker has its claims cached.
    const unusedHeaders = await getAuthHeadersForCredentials(email, PASSWORD)
    // Sent just before the merge, so its claims are cached.
    expect(await jwtStatus(account.headers)).toBe(200)
    expect(await apikeyStatus(account.apikey.key)).toBe(200)
    if (!verified)
      await joinSsoOrg(account.userId)
    await addMfaFactor(account.userId, verified)

    const provider = await connectSso(email)
    const sso = await ssoLogin(email, provider)
    expect(await provision(sso.headers)).toMatchObject({ success: true, merged: true })

    expect(await jwtStatus(unusedHeaders)).toBe(401)
    expect(await apikeyStatus(account.apikey.key)).toBe(401)
    expect(await readAccount(account)).toEqual({
      password: false,
      is_sso_user: true,
      recovery_token: '',
      email_change: '',
      email_change_token_new: '',
      apikeys: 0,
      key_bindings: 0,
      one_time_tokens: 0,
      sessions: 0,
      mfa_factors: verified ? 1 : 0,
    })
    // The account itself is kept: same id, own organization and the SSO organization.
    expect(await roleOf(account.userId)).toBe(verified ? 'org_member' : 'org_admin')
    const { data: ownOrg } = await getSupabaseClient().from('orgs').select('created_by').eq('id', account.orgId).single()
    expect(ownOrg?.created_by).toBe(account.userId)
    const { rows: identities } = await pool.query('select provider from auth.identities where user_id = $1', [account.userId])
    expect(identities).toEqual([{ provider }])

    // A sign-in after the reset works. iat has second precision.
    await new Promise(resolve => setTimeout(resolve, 1100))
    await pool.query('delete from auth.mfa_factors where user_id = $1', [account.userId])
    await pool.query(
      'update auth.users set is_sso_user = false, encrypted_password = extensions.crypt($1, extensions.gen_salt(\'bf\')) where id = $2',
      [PASSWORD, account.userId],
    )
    const newHeaders = await getAuthHeadersForCredentials(email, PASSWORD)
    expect(await jwtStatus(newHeaders)).toBe(200)
    expect((await createApikey(newHeaders, account.orgId, 'new key')).status).toBe(200)
  })

  it('refuses new keys and grants from a session cached before the link', async () => {
    const email = `cached-${randomUUID()}@${randomUUID()}.sso.test`
    const account = await preparePasswordAccount(email)
    await verifyMailbox(account.userId)
    const sso = await ssoLogin(email, await connectSso(email))
    expect(await jwtStatus(account.headers)).toBe(200)
    expect(await provision(sso.headers)).toMatchObject({ merged: true })

    const created = await createApikey(account.headers, account.orgId, 'late key')
    expect(created.status).toBe(401)
    expect(await countApikeys(account.userId)).toBe(0)

    const granted = await fetchTestRequest(getEndpointUrl('/private/role_bindings'), {
      method: 'POST',
      headers: account.headers,
      body: JSON.stringify({ principal_type: 'user', principal_id: USER_ID, role_name: 'org_member', scope_type: 'org', org_id: account.orgId }),
    })
    expect(granted.status).toBe(401)
    const invited = await fetchTestRequest(getEndpointUrl('/private/console/query'), {
      method: 'POST',
      headers: account.headers,
      body: JSON.stringify({ kind: 'rpc', name: 'invite_user_to_org_rbac', args: [{ email: USER_EMAIL, org_id: account.orgId, role_name: 'org_member' }], operations: [] }),
    })
    expect(await invited.json()).toMatchObject({ data: null, error: { code: 'PGRST301' }, status: 401 })
    const { rows } = await pool.query('select id from public.org_users where org_id = $1 and user_id = $2', [account.orgId, USER_ID])
    expect(rows).toEqual([])
  })

  it.each([
    ['with', true],
    ['without', false],
  ])('orders a key creation after a reset in progress, %s an existing reset row', async (_name, hasRow) => {
    const account = await preparePasswordAccount(`ordered-${randomUUID()}@example.com`)
    await pool.query('delete from public.user_security where user_id = $1', [account.userId])
    if (hasRow)
      await pool.query('insert into public.user_security (user_id) values ($1)', [account.userId])
    const before = await countApikeys(account.userId)

    const reset = await pool.connect()
    try {
      await reset.query('begin')
      await reset.query(
        `insert into public.user_security (user_id, sessions_valid_after) values ($1, clock_timestamp())
         on conflict (user_id) do update set sessions_valid_after = excluded.sessions_valid_after`,
        [account.userId],
      )
      let settled = false
      const creation = createApikey(account.headers, account.orgId, 'concurrent key').finally(() => {
        settled = true
      })
      await new Promise(resolve => setTimeout(resolve, 1000))
      expect(settled).toBe(false)
      await reset.query('commit')
      expect((await creation).status).toBe(401)
    }
    finally {
      await reset.query('rollback')
      reset.release()
    }
    expect(await countApikeys(account.userId)).toBe(before)
  })

  it('keeps an unverified pre-signup outside the SSO organization separate', async () => {
    const email = `separate-${randomUUID()}@${randomUUID()}.sso.test`
    const account = await preparePasswordAccount(email)
    await addMfaFactor(account.userId, false)
    // An invitation that was never accepted is not a membership.
    await must(getSupabaseClient().from('org_users').insert({ org_id: ORG_ID, user_id: account.userId, rbac_role_name: 'org_member', is_invite: true }))
    const before = await readAccount(account)

    const sso = await ssoLogin(email, await connectSso(email))
    const body = await provision(sso.headers)
    expect(body.success).toBe(true)
    expect(body.merged).toBeUndefined()

    // The SSO user starts without the organizations, factors or keys of the other account.
    expect(await roleOf(sso.id)).toBe('org_member')
    const { rows: orgs } = await pool.query('select org_id from public.org_users where user_id = $1', [sso.id])
    expect(orgs).toEqual([{ org_id: ORG_ID }])
    const { rows: factors } = await pool.query('select id from auth.mfa_factors where user_id = $1', [sso.id])
    expect(factors).toEqual([])
    expect(await jwtStatus(sso.headers)).toBe(200)
    expect(await readAccount(account)).toEqual(before)

    // Verifying the mailbox later links both on the next SSO login. The default
    // keys every new user gets do not count as use of the SSO account.
    await pool.query(CREATE_DEFAULT_API_KEYS_SQL, [sso.id])
    expect(await countApikeys(sso.id)).toBe(3)
    await verifyMailbox(account.userId)
    expect(await provision(sso.headers)).toMatchObject({ success: true, merged: true })
    const { rows: remaining } = await pool.query('select id from auth.users where id = $1', [sso.id])
    expect(remaining).toEqual([])
  })

  it('leaves a fresh SSO user without an existing account signed in', async () => {
    const email = `fresh-${randomUUID()}@${randomUUID()}.sso.test`
    const sso = await ssoLogin(email, await connectSso(email))
    const body = await provision(sso.headers)
    expect(body.success).toBe(true)
    expect(body.merged).toBeUndefined()
    expect(await roleOf(sso.id)).toBe('org_member')
    expect(await jwtStatus(sso.headers)).toBe(200)
    expect((await provision(sso.headers)).merged).toBeUndefined()
  })
})

describe('an SSO account in use when the existing account becomes linkable', () => {
  /** Both accounts of one email: the SSO account is provisioned and separate, the other one is verified afterwards. */
  async function prepareSeparateAccounts(use: (sso: { id: string, headers: Headers }, email: string) => Promise<void>) {
    const email = `in-use-${randomUUID()}@${randomUUID()}.sso.test`
    const account = await preparePasswordAccount(email)
    const provider = await connectSso(email)
    const sso = await ssoLogin(email, provider)
    expect((await provision(sso.headers)).merged).toBeUndefined()
    await use(sso, email)
    await verifyMailbox(account.userId)
    return { account, provider, sso, before: await readAccount(account) }
  }

  async function expectSeparate({ account, provider, sso, before }: Awaited<ReturnType<typeof prepareSeparateAccounts>>) {
    const { rows } = await pool.query('select provider from auth.identities where user_id = $1', [sso.id])
    expect(rows).toEqual([{ provider }])
    expect(await jwtStatus(sso.headers)).toBe(200)
    expect(await readAccount(account)).toEqual(before)
    expect(await roleOf(account.userId)).toBeNull()
  }

  async function insertOrg(userId: string) {
    const orgId = randomUUID()
    createdOrgIds.push(orgId)
    await must(getSupabaseClient().from('orgs').insert({ id: orgId, name: `SSO user org ${orgId}`, management_email: `${orgId}@example.com`, created_by: userId }))
    return orgId
  }

  it('keeps both when the SSO account owns an organization', async () => {
    let orgId = ''
    const accounts = await prepareSeparateAccounts(async (sso) => {
      orgId = await insertOrg(sso.id)
    })
    expect((await provision(accounts.sso.headers)).merged).toBeUndefined()
    await expectSeparate(accounts)
    const { data: org } = await getSupabaseClient().from('orgs').select('created_by').eq('id', orgId).single()
    expect(org?.created_by).toBe(accounts.sso.id)
    expect(await roleOf(accounts.sso.id)).toBe('org_member')
  })

  it('keeps both when the SSO account gained a role in the SSO organization', async () => {
    const accounts = await prepareSeparateAccounts(async (_sso, email) => {
      const response = await fetchTestRequest(getEndpointUrl('/organization/members'), {
        method: 'PUT',
        headers: await getAuthHeaders(),
        body: JSON.stringify({ orgId: ORG_ID, email, role: 'org_admin' }),
      })
      expect(response.status).toBe(200)
    })
    expect((await provision(accounts.sso.headers)).merged).toBeUndefined()
    await expectSeparate(accounts)
    expect(await roleOf(accounts.sso.id)).toBe('org_admin')
  })

  it('keeps both when the SSO account created an API key', async () => {
    const accounts = await prepareSeparateAccounts(async (sso) => {
      await pool.query('insert into public.apikeys (user_id, key, name) values ($1, $2, $3)', [sso.id, randomUUID(), 'own key'])
    })
    expect((await provision(accounts.sso.headers)).merged).toBeUndefined()
    await expectSeparate(accounts)
    expect(await countApikeys(accounts.sso.id)).toBe(1)
  })

  it('keeps both when the SSO account belongs to another organization', async () => {
    const accounts = await prepareSeparateAccounts(async (sso) => {
      await must(getSupabaseClient().from('org_users').insert({ org_id: await insertOrg(USER_ID), user_id: sso.id, rbac_role_name: 'org_member' }))
    })
    expect((await provision(accounts.sso.headers)).merged).toBeUndefined()
    await expectSeparate(accounts)
  })

  it('waits for an organization creation in progress and keeps both', async () => {
    const accounts = await prepareSeparateAccounts(async () => {})
    const orgId = randomUUID()
    createdOrgIds.push(orgId)
    const creation = await pool.connect()
    try {
      await creation.query('begin')
      await creation.query('insert into public.orgs (id, name, management_email, created_by) values ($1, $2, $3, $4)', [orgId, 'Late org', `${orgId}@example.com`, accounts.sso.id])
      let settled = false
      const login = provision(accounts.sso.headers).finally(() => {
        settled = true
      })
      await new Promise(resolve => setTimeout(resolve, 1000))
      expect(settled).toBe(false)
      await creation.query('commit')
      expect((await login).merged).toBeUndefined()
    }
    finally {
      await creation.query('rollback')
      creation.release()
    }
    await expectSeparate(accounts)
    const { data: org } = await getSupabaseClient().from('orgs').select('created_by').eq('id', orgId).single()
    expect(org?.created_by).toBe(accounts.sso.id)
  })
})

describe('an accepted member of an organization linked to the SSO provider', () => {
  it.each([
    ['links an accepted member', false],
    ['keeps an invited member separate', true],
  ])('%s', async (_name, isInvite) => {
    const email = `linked-org-${randomUUID()}@${randomUUID()}.sso.test`
    const account = await preparePasswordAccount(email)
    const linkedOrgId = randomUUID()
    createdOrgIds.push(linkedOrgId)
    const admin = getSupabaseClient()
    await must(admin.from('orgs').insert({ id: linkedOrgId, name: `Linked org ${linkedOrgId}`, management_email: `${linkedOrgId}@example.com`, created_by: USER_ID }))
    await must(admin.from('org_users').insert({ org_id: linkedOrgId, user_id: account.userId, rbac_role_name: 'org_member', is_invite: isInvite }))
    const provider = await connectSso(email)
    await pool.query(
      'insert into public.sso_provider_org_links (sso_provider_id, org_id) select id, $1 from public.sso_providers where provider_id = $2',
      [linkedOrgId, provider.slice('sso:'.length)],
    )

    const sso = await ssoLogin(email, provider)
    expect((await provision(sso.headers)).merged).toBe(isInvite ? undefined : true)
    const { rows } = await pool.query('select user_id from auth.identities where provider = $1', [provider])
    expect(rows).toEqual([{ user_id: isInvite ? sso.id : account.userId }])
  })
})

describe('ending SSO enforcement for an email shared by two accounts', () => {
  const ssoFlags = async (ids: string[]) => {
    const { rows } = await pool.query<{ id: string, is_sso_user: boolean }>('select id, is_sso_user from auth.users where id = any($1::uuid[])', [ids])
    return ids.map(id => rows.find(row => row.id === id)?.is_sso_user)
  }

  it.each([
    ['turning enforcement off', 'PATCH'],
    ['deleting the provider', 'DELETE'],
  ])('gives password sign-in back to one account per email when %s', async (_name, method) => {
    const domain = `${randomUUID()}.sso.test`
    const passwordId = await signUp(`shared@${domain}`)
    const provider = await connectSso(`shared@${domain}`)
    const shared = await ssoLogin(`shared@${domain}`, provider)
    const alone = await ssoLogin(`alone@${domain}`, provider)
    // No SAML provider is registered locally, so the row has none to delete.
    const { rows: [row] } = await pool.query<{ id: string }>(
      'update public.sso_providers set provider_id = null where provider_id = $1 returning id',
      [provider.slice('sso:'.length)],
    )
    const change = async (requestMethod: string, body?: Record<string, unknown>) => (await fetchTestRequest(getEndpointUrl(`/private/sso/providers/${row.id}`), {
      method: requestMethod,
      headers: await getAuthHeaders(),
      body: body && JSON.stringify(body),
    })).status

    const ids = [passwordId, shared.id, alone.id]
    expect(await change('PATCH', { enforce_sso: true })).toBe(200)
    expect(await ssoFlags(ids)).toEqual([true, true, true])

    expect(await change(method, method === 'PATCH' ? { enforce_sso: false } : undefined)).toBe(200)
    expect(await ssoFlags(ids)).toEqual([false, true, false])
    expect(await jwtStatus(await getAuthHeadersForCredentials(`shared@${domain}`, PASSWORD))).toBe(200)
  })
})

describe('an SSO member and a later unverified account with the same email', () => {
  it('keeps the SSO account separate and resolves the email to it', async () => {
    const email = `member-${randomUUID()}@${randomUUID()}.sso.test`
    const sso = await ssoLogin(email, await connectSso(email))
    expect((await provision(sso.headers)).merged).toBeUndefined()
    // Signups are refused for this domain, but a changed address can still land on it.
    const otherId = await signUp(`other-${randomUUID()}@example.com`)
    await pool.query('update auth.users set email = $1 where id = $2', [email, otherId])
    await must(getSupabaseClient().from('users').update({ email }).eq('id', otherId))

    expect((await provision(sso.headers)).merged).toBeUndefined()
    expect(await roleOf(sso.id)).toBe('org_member')
    expect(await roleOf(otherId)).toBeNull()

    const response = await fetchTestRequest(getEndpointUrl('/organization/members'), {
      method: 'PUT',
      headers: await getAuthHeaders(),
      body: JSON.stringify({ orgId: ORG_ID, email, role: 'org_admin' }),
    })
    expect(response.status).toBe(200)
    expect(await roleOf(sso.id)).toBe('org_admin')
    expect(await roleOf(otherId)).toBeNull()
  })

  it('updates the account that is a member when the SSO account is not', async () => {
    const email = `only-member-${randomUUID()}@${randomUUID()}.sso.test`
    const memberId = await signUp(email)
    await joinSsoOrg(memberId)
    const sso = await ssoLogin(email, await connectSso(email))
    await must(getSupabaseClient().from('users').insert({ id: sso.id, email, first_name: 'Jane', last_name: 'Doe' }))

    const response = await fetchTestRequest(getEndpointUrl('/organization/members'), {
      method: 'PUT',
      headers: await getAuthHeaders(),
      body: JSON.stringify({ orgId: ORG_ID, email, role: 'org_member' }),
    })
    expect(response.status).toBe(200)
    expect(await roleOf(memberId)).toBe('org_member')
    expect(await roleOf(sso.id)).toBeNull()
  })
})

describe('email-change verification state', () => {
  async function requestEmailChange() {
    const email = `change-${randomUUID()}@example.com`
    const newEmail = `changed-${randomUUID()}@example.com`
    const userId = await signUp(email)
    await verifyMailbox(userId)
    const response = await fetchTestRequest(getEndpointUrl('/private/console/auth/user'), {
      method: 'PUT',
      headers: await getAuthHeadersForCredentials(email, PASSWORD),
      body: JSON.stringify({ email: newEmail }),
    })
    expect(response.status).toBe(200)
    const { rows: [tokens] } = await pool.query<{ current: string, next: string }>(
      'select email_change_token_current as current, email_change_token_new as next from auth.users where id = $1',
      [userId],
    )
    expect(tokens.current).toBeTruthy()
    expect(tokens.next).toBeTruthy()
    return { userId, email, newEmail, tokens }
  }
  const openLink = (token: string) => fetch(getEndpointUrl(`/private/console/auth/verify?token=${token}&type=email_change`), { redirect: 'manual' })
  async function readState(userId: string) {
    const { rows: [state] } = await pool.query<{ email: string, verified: boolean }>(
      `select u.email, s.email_otp_verified_at is not null as verified
       from auth.users u join public.user_security s on s.user_id = u.id where u.id = $1`,
      [userId],
    )
    return state
  }

  it('does not complete from the link of the current address alone', async () => {
    const { userId, email, tokens } = await requestEmailChange()

    const opened = await openLink(tokens.current)
    expect(opened.status).toBe(303)
    expect(opened.headers.get('location')).toContain('/login#message=')
    const posted = await fetch(getEndpointUrl('/private/console/auth/verify'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ type: 'email_change', token_hash: tokens.current }),
    })
    expect(posted.status).toBe(409)
    expect(await readState(userId)).toEqual({ email, verified: true })
  })

  const EXPIRED = 'error_code=otp_expired'

  it('completes when the current address is opened first, then the new one', async () => {
    const { userId, email, newEmail, tokens } = await requestEmailChange()
    await openLink(tokens.current)
    expect(await readState(userId)).toEqual({ email, verified: true })
    const completed = await openLink(tokens.next)
    expect(completed.status).toBe(303)
    expect(completed.headers.get('location')).not.toContain(EXPIRED)
    expect(await readState(userId)).toEqual({ email: newEmail, verified: false })
  })

  it('completes when the new address is opened first, and the current one changes nothing after it', async () => {
    const { userId, newEmail, tokens } = await requestEmailChange()
    expect((await openLink(tokens.next)).headers.get('location')).not.toContain(EXPIRED)
    expect(await readState(userId)).toEqual({ email: newEmail, verified: false })
    // Auto-confirm completes the change on the new address, which uses up both links.
    expect((await openLink(tokens.current)).headers.get('location')).toContain(EXPIRED)
    expect(await readState(userId)).toEqual({ email: newEmail, verified: false })
  })

  it('completes from the current address once the new one is recorded as confirmed', async () => {
    const { userId, newEmail, tokens } = await requestEmailChange()
    // What GoTrue stores after the new address confirms when auto-confirm is off.
    await pool.query(`update auth.users set email_change_confirm_status = 1, email_change_token_new = '' where id = $1`, [userId])
    await pool.query('delete from auth.one_time_tokens where user_id = $1 and token_hash = $2', [userId, tokens.next])
    const completed = await openLink(tokens.current)
    expect(completed.status).toBe(303)
    expect(completed.headers.get('location')).not.toContain(EXPIRED)
    expect(await readState(userId)).toEqual({ email: newEmail, verified: false })
  })

  it('refuses a token that is not a pending email-change link', async () => {
    const { userId, email, tokens } = await requestEmailChange()
    // A token of another kind, then one that does not exist.
    await pool.query(`update auth.one_time_tokens set token_type = 'recovery_token' where user_id = $1 and token_hash = $2`, [userId, tokens.current])
    for (const token of [tokens.current, `missing-${randomUUID()}`])
      expect((await openLink(token)).headers.get('location')).toContain(EXPIRED)
    expect(await readState(userId)).toEqual({ email, verified: true })
  })
})
