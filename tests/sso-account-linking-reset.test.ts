import { randomUUID } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { Pool } from '../backend/functions/_backend/plugin_runtime/utils/pg_driver.ts'
import { fetchTestRequest, getAuthHeaders, getAuthHeadersForCredentials, getEndpointUrl, getSupabaseClient, POSTGRES_URL, USER_ID } from './test-utils.ts'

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
    product_id: 'prod_LQIregjtNduh4q',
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
  const response = await fetchTestRequest(getEndpointUrl('/apikey'), {
    method: 'POST',
    headers,
    body: JSON.stringify({ name: 'ci key', bindings: [{ role_name: 'org_member', scope_type: 'org', org_id: orgId }] }),
  })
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

async function expectEverythingReset(account: Awaited<ReturnType<typeof preparePasswordAccount>>, unusedHeaders: Headers) {
  expect(await jwtStatus(unusedHeaders)).toBe(401)
  expect(await apikeyStatus(account.apikey.key)).toBe(401)
  const { rows: [state] } = await pool.query<Record<string, unknown>>(
    `select u.encrypted_password, u.is_sso_user, u.recovery_token, u.email_change, u.email_change_token_new,
            (select count(*)::int from public.apikeys k where k.user_id = u.id) as apikeys,
            (select count(*)::int from public.role_bindings b where b.principal_id = $2::uuid) as key_bindings,
            (select count(*)::int from auth.one_time_tokens t where t.user_id = u.id) as one_time_tokens,
            (select count(*)::int from auth.sessions s where s.user_id = u.id) as sessions
     from auth.users u where u.id = $1`,
    [account.userId, account.apikey.rbac_id],
  )
  expect(state).toEqual({
    encrypted_password: null,
    is_sso_user: true,
    recovery_token: '',
    email_change: '',
    email_change_token_new: '',
    apikeys: 0,
    key_bindings: 0,
    one_time_tokens: 0,
    sessions: 0,
  })
}

describe('first SSO login for an email with an existing account', () => {
  it.each([
    ['a verified account', true],
    ['a pre-signup whose mailbox was never checked', false],
  ])('links %s and resets its sessions and credentials', async (_name, verified) => {
    const email = `linked-${randomUUID()}@${randomUUID()}.sso.test`
    const account = await preparePasswordAccount(email)
    if (verified)
      await must(getSupabaseClient().from('user_security').upsert({ user_id: account.userId, email_otp_verified_at: new Date().toISOString() }))
    // Never sent before the merge, so no Worker has its claims cached.
    const unusedHeaders = await getAuthHeadersForCredentials(email, PASSWORD)
    expect(await jwtStatus(account.headers)).toBe(200)
    expect(await apikeyStatus(account.apikey.key)).toBe(200)

    const provider = await connectSso(email)
    const sso = await ssoLogin(email, provider)
    expect(await provision(sso.headers)).toMatchObject({ success: true, merged: true })

    await expectEverythingReset(account, unusedHeaders)
    // The account itself is kept: same id, own organization and the SSO organization.
    expect(await roleOf(account.userId)).toBe('org_member')
    const { data: ownOrg } = await getSupabaseClient().from('orgs').select('created_by').eq('id', account.orgId).single()
    expect(ownOrg?.created_by).toBe(account.userId)
    const { rows: identities } = await pool.query('select provider from auth.identities where user_id = $1', [account.userId])
    expect(identities).toEqual([{ provider }])

    // A sign-in after the reset works. iat has second precision.
    await new Promise(resolve => setTimeout(resolve, 1100))
    await pool.query(
      'update auth.users set is_sso_user = false, encrypted_password = extensions.crypt($1, extensions.gen_salt(\'bf\')) where id = $2',
      [PASSWORD, account.userId],
    )
    expect(await jwtStatus(await getAuthHeadersForCredentials(email, PASSWORD))).toBe(200)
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
})

describe('email-change verification state', () => {
  async function requestEmailChange() {
    const email = `change-${randomUUID()}@example.com`
    const newEmail = `changed-${randomUUID()}@example.com`
    const userId = await signUp(email)
    await must(getSupabaseClient().from('user_security').upsert({ user_id: userId, email_otp_verified_at: new Date().toISOString() }))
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

  it('completes from the link of the new address and clears the earlier verification', async () => {
    const { userId, newEmail, tokens } = await requestEmailChange()
    await openLink(tokens.current)
    expect((await openLink(tokens.next)).status).toBe(303)
    expect(await readState(userId)).toEqual({ email: newEmail, verified: false })
  })
})
