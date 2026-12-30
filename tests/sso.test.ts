import type { Database } from '../src/types/database.types'
import { randomUUID } from 'node:crypto'
import { createClient } from './sql-data-client'
import { Pool } from '../backend/functions/_backend/plugin_runtime/utils/pg_driver.ts'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { ssoAttributeClaimKey } from '../backend/functions/_backend/private/sso/role-mapping.ts'
import { fetchTestRequest, getAuthHeaders, getAuthHeadersForCredentials, getEndpointUrl, getSupabaseClient, POSTGRES_URL, SUPABASE_ANON_KEY, SUPABASE_BASE_URL, USER_ADMIN_EMAIL, USER_EMAIL, USER_EMAIL_NONMEMBER, USER_ID, USER_PASSWORD, USER_PASSWORD_NONMEMBER } from './test-utils.ts'

const SSO_TEST_ORG_ID = randomUUID()
const SSO_TEST_CUSTOMER_ID = `cus_sso_test_${randomUUID()}`
const ENTERPRISE_PRODUCT_ID = 'prod_MH5Jh6ajC9e7ZH'

let authHeaders: Record<string, string>

beforeAll(async () => {
  authHeaders = await getAuthHeaders()

  const { error: stripeError } = await getSupabaseClient().from('stripe_info').insert({
    customer_id: SSO_TEST_CUSTOMER_ID,
    status: 'succeeded',
    product_id: ENTERPRISE_PRODUCT_ID,
    subscription_id: `sub_sso_${randomUUID()}`,
    trial_at: new Date(Date.now() + 15 * 24 * 60 * 60 * 1000).toISOString(),
    is_good_plan: true,
  })
  if (stripeError)
    throw stripeError

  const { error: orgError } = await getSupabaseClient().from('orgs').insert({
    id: SSO_TEST_ORG_ID,
    name: `SSO Test Org ${SSO_TEST_ORG_ID}`,
    management_email: `sso-test-${SSO_TEST_ORG_ID}@capgo.app`,
    created_by: USER_ID,
    customer_id: SSO_TEST_CUSTOMER_ID,
  })
  if (orgError)
    throw orgError

  const { error: orgUserError } = await getSupabaseClient().from('org_users').insert({
    org_id: SSO_TEST_ORG_ID,
    user_id: USER_ID,
    rbac_role_name: 'org_super_admin' as const,
  })
  if (orgUserError)
    throw orgUserError
})

function postCheckEnforcement(headers: Record<string, string>) {
  return fetchTestRequest(getEndpointUrl('/private/sso/check-enforcement'), {
    method: 'POST',
    headers,
    body: JSON.stringify({
      email: 'ignored@example.com',
      auth_type: 'password',
    }),
  })
}

async function withEnforcedSsoPasswordUser(callback: (context: { targetAuthHeaders: Record<string, string>, email: string }) => Promise<void>, enforceSso = true) {
  const enforcementOrgId = randomUUID()
  const enforcementCustomerId = `cus_sso_impersonation_${randomUUID()}`
  const providerId = randomUUID()
  const externalProviderId = randomUUID()
  const domain = `${randomUUID()}.sso.test`
  const email = `impersonated-user@${domain}`
  const password = 'testtest'

  const { data: createdUser, error: createUserError } = await getSupabaseClient().auth.admin.createUser({
    email,
    password,
    email_confirm: true,
  })
  if (createUserError || !createdUser.user)
    throw createUserError ?? new Error('Failed to create dedicated SSO impersonation auth user')

  try {
    const { error: stripeError } = await getSupabaseClient().from('stripe_info').insert({
      customer_id: enforcementCustomerId,
      status: 'succeeded',
      product_id: 'prod_LQIregjtNduh4q',
      subscription_id: `sub_sso_impersonation_${randomUUID()}`,
      trial_at: new Date(Date.now() + 15 * 24 * 60 * 60 * 1000).toISOString(),
      is_good_plan: true,
    })
    if (stripeError)
      throw stripeError

    const { error: orgError } = await getSupabaseClient().from('orgs').insert({
      id: enforcementOrgId,
      name: `SSO Impersonation Org ${enforcementOrgId}`,
      management_email: `sso-impersonation-${enforcementOrgId}@capgo.app`,
      created_by: USER_ID,
      customer_id: enforcementCustomerId,
    })
    if (orgError)
      throw orgError

    const { error: providerError } = await (getSupabaseClient().from as any)('sso_providers').insert({
      id: providerId,
      org_id: enforcementOrgId,
      domain,
      provider_id: externalProviderId,
      status: 'active',
      enforce_sso: enforceSso,
      dns_verification_token: `dns-${randomUUID()}`,
    })
    if (providerError)
      throw providerError

    const targetAuthHeaders = await getAuthHeadersForCredentials(email, password)
    await callback({ targetAuthHeaders, email })
  }
  finally {
    await Promise.allSettled([
      (getSupabaseClient().from as any)('sso_providers').delete().eq('id', providerId),
      getSupabaseClient().from('orgs').delete().eq('id', enforcementOrgId),
      getSupabaseClient().from('stripe_info').delete().eq('customer_id', enforcementCustomerId),
      getSupabaseClient().auth.admin.deleteUser(createdUser.user.id),
    ])
  }
}

// Keep shared SSO suite fixture cleanup separate from per-test random SSO fixtures.
afterAll(async () => {
  await getSupabaseClient().from('org_users').delete().eq('org_id', SSO_TEST_ORG_ID)
  await getSupabaseClient().from('orgs').delete().eq('id', SSO_TEST_ORG_ID)
  await getSupabaseClient().from('stripe_info').delete().eq('customer_id', SSO_TEST_CUSTOMER_ID)
})

describe('[POST] /private/sso/check-domain', () => {
  it('should return has_sso=false for non-SSO domain', async () => {
    const response = await fetchTestRequest(getEndpointUrl('/private/sso/check-domain'), {
      method: 'POST',
      retryUnsafe: true,
      headers: authHeaders,
      body: JSON.stringify({ email: 'user@no-sso-configured-domain.com' }),
    })

    expect(response.status).toBe(200)
    const data = await response.json() as { has_sso: boolean }
    expect(data.has_sso).toBe(false)
  })

  it('should return 400 for invalid email', async () => {
    const response = await fetchTestRequest(getEndpointUrl('/private/sso/check-domain'), {
      method: 'POST',
      retryUnsafe: true,
      headers: authHeaders,
      body: JSON.stringify({ email: 'not-a-valid-email' }),
    })

    expect(response.status).toBe(400)
    const data = await response.json() as { error: string }
    expect(data.error).toBeDefined()
  })

  it('normalizes domain casing and whitespace for existing providers and lookups', async () => {
    const providerId = randomUUID()
    const externalProviderId = randomUUID()
    const providerDomainInput = `  ${randomUUID().slice(0, 8)}.SSO.Test  `
    const expectedDomain = providerDomainInput.trim().toLowerCase()

    await getSupabaseClient().from('sso_providers').insert({
      id: providerId,
      org_id: SSO_TEST_ORG_ID,
      domain: providerDomainInput,
      provider_id: externalProviderId,
      status: 'active',
      enforce_sso: false,
      dns_verification_token: `dns-${randomUUID()}`,
    } as any)

    try {
      const response = await fetchTestRequest(getEndpointUrl('/private/sso/check-domain'), {
        method: 'POST',
        retryUnsafe: true,
        headers: authHeaders,
        body: JSON.stringify({ email: `user@${expectedDomain.toUpperCase()}` }),
      })

      expect(response.status).toBe(200)
      const data = await response.json() as {
        has_sso: boolean
        enforce_sso?: boolean
        provider_id?: string
        org_id?: string
      }
      expect(data.has_sso).toBe(true)
      expect(data.enforce_sso).toBe(false)
      expect(data.provider_id).toBeUndefined()
      expect(data.org_id).toBeUndefined()

      const { data: rpcData, error: rpcError } = await (getSupabaseClient().rpc as any)('check_domain_sso', { p_domain: `  ${expectedDomain.toUpperCase()}  ` })
      expect(rpcError).toBeNull()
      expect(Array.isArray(rpcData)).toBe(true)
      expect(rpcData?.length).toBeGreaterThan(0)
      expect(rpcData?.[0].has_sso).toBe(true)
      expect(rpcData?.[0].org_id).toBe(SSO_TEST_ORG_ID)

      const { data: normalizedRow, error: normalizedRowError } = await getSupabaseClient()
        .from('sso_providers')
        .select('domain')
        .eq('id', providerId)
        .single()

      expect(normalizedRowError).toBeNull()
      expect(normalizedRow?.domain).toBe(expectedDomain)
    }
    finally {
      await getSupabaseClient().from('sso_providers').delete().eq('id', providerId)
    }
  })
})

describe('[POST] /private/sso/check-enforcement', () => {
  it.concurrent('should return allowed=true when a matching SSO provider exists but enforcement is disabled', async () => {
    await withEnforcedSsoPasswordUser(async ({ targetAuthHeaders }) => {
      const response = await postCheckEnforcement(targetAuthHeaders)

      expect(response.status).toBe(200)
      const data = await response.json() as { allowed: boolean }
      expect(data.allowed).toBe(true)
    }, false)
  })

  it('should return allowed=true for password auth when no SSO is configured', async () => {
    const response = await fetchTestRequest(getEndpointUrl('/private/sso/check-enforcement'), {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({
        email: 'user@no-sso-enforcement-domain.com',
        auth_type: 'password',
      }),
    })

    expect(response.status).toBe(200)
    const data = await response.json() as { allowed: boolean }
    expect(data.allowed).toBe(true)
  })

  it.concurrent('should allow platform admin impersonation when SSO is enforced', async () => {
    await withEnforcedSsoPasswordUser(async ({ targetAuthHeaders }) => {
      const adminHeaders = await getAuthHeadersForCredentials(USER_ADMIN_EMAIL, 'adminadmin')

      const response = await postCheckEnforcement({
        ...targetAuthHeaders,
        'X-Capgo-Spoof-Admin-Authorization': adminHeaders.Authorization,
      })

      expect(response.status).toBe(200)
      const data = await response.json() as { allowed: boolean }
      expect(data.allowed).toBe(true)
    })
  })

  it.concurrent('should not allow a user token to bypass SSO enforcement as spoof proof', async () => {
    await withEnforcedSsoPasswordUser(async ({ targetAuthHeaders }) => {
      const response = await postCheckEnforcement({
        ...targetAuthHeaders,
        'X-Capgo-Spoof-Admin-Authorization': targetAuthHeaders.Authorization,
      })

      expect(response.status).toBe(200)
      const data = await response.json() as { allowed: boolean, reason?: string }
      expect(data).toEqual({ allowed: false, reason: 'sso_enforced' })
    })
  })

  it.concurrent('should not allow a different non-admin token to bypass SSO enforcement as spoof proof', async () => {
    await withEnforcedSsoPasswordUser(async ({ targetAuthHeaders }) => {
      const nonAdminHeaders = await getAuthHeadersForCredentials(USER_EMAIL_NONMEMBER, USER_PASSWORD_NONMEMBER)

      const response = await postCheckEnforcement({
        ...targetAuthHeaders,
        'X-Capgo-Spoof-Admin-Authorization': nonAdminHeaders.Authorization,
      })

      expect(response.status).toBe(200)
      const data = await response.json() as { allowed: boolean, reason?: string }
      expect(data).toEqual({ allowed: false, reason: 'sso_enforced' })
    })
  })

  it.concurrent('should ignore malformed provider entries in JWT app metadata', async () => {
    const email = `${randomUUID()}@no-sso-enforcement-domain.com`
    const password = 'testtest'

    const { data: createdUser, error: createUserError } = await getSupabaseClient().auth.admin.createUser({
      email,
      password,
      email_confirm: true,
      app_metadata: {
        provider: 'email',
        providers: [{}],
      } as any,
    })
    if (createUserError || !createdUser.user) {
      throw createUserError ?? new Error('Failed to create dedicated malformed provider auth user')
    }

    try {
      const isolatedAuthHeaders = await getAuthHeadersForCredentials(email, password)

      const response = await postCheckEnforcement(isolatedAuthHeaders)

      expect(response.status).toBe(200)
      const data = await response.json() as { allowed: boolean }
      expect(data.allowed).toBe(true)
    }
    finally {
      await getSupabaseClient().auth.admin.deleteUser(createdUser.user.id)
    }
  })
})

describe('[GET] /private/sso/sp-metadata', () => {
  it('returns SP metadata derived from the backend runtime URL', async () => {
    const response = await fetchTestRequest(getEndpointUrl('/private/sso/sp-metadata'), {
      method: 'GET',
      headers: authHeaders,
    })

    expect(response.status).toBe(200)

    const data = await response.json() as {
      acs_url: string
      entity_id: string
      sp_metadata_url: string
      nameid_format: string
    }

    const expectedBaseUrl = new URL(getEndpointUrl('/private/sso/sp-metadata')).origin

    expect(data).toEqual({
      acs_url: `${expectedBaseUrl}/auth/v1/sso/saml/acs`,
      entity_id: `${expectedBaseUrl}/auth/v1/sso/saml/metadata`,
      sp_metadata_url: `${expectedBaseUrl}/auth/v1/sso/saml/metadata`,
      nameid_format: 'urn:oasis:names:tc:SAML:1.1:nameid-format:emailAddress',
    })
  })
})

describe('[POST] /private/sso/providers', () => {
  it.concurrent('rejects pending Enterprise onboarding plans for SSO provider creation', async () => {
    const orgId = randomUUID()
    const pendingCustomerId = `pending_${orgId}`

    try {
      const { error: stripeError } = await getSupabaseClient().from('stripe_info').insert({
        customer_id: pendingCustomerId,
        status: null,
        product_id: ENTERPRISE_PRODUCT_ID,
        subscription_id: null,
        trial_at: new Date(Date.now() + 15 * 24 * 60 * 60 * 1000).toISOString(),
        is_good_plan: true,
      })
      if (stripeError)
        throw stripeError

      const { error: orgError } = await getSupabaseClient().from('orgs').insert({
        id: orgId,
        name: `Pending Enterprise SSO ${orgId}`,
        management_email: `pending-enterprise-${orgId}@capgo.app`,
        created_by: USER_ID,
        customer_id: pendingCustomerId,
      })
      if (orgError)
        throw orgError

      const { error: orgUserError } = await getSupabaseClient().from('org_users').insert({
        org_id: orgId,
        user_id: USER_ID,
        rbac_role_name: 'org_super_admin' as const,
      })
      if (orgUserError)
        throw orgUserError

      const response = await fetchTestRequest(getEndpointUrl('/private/sso/providers'), {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({
          org_id: orgId,
          domain: `${randomUUID()}.sso.test`,
          metadata_url: 'https://idp.example.com/metadata.xml',
        }),
      })

      expect(response.status).toBe(403)
      const data = await response.json() as { error: string }
      expect(data.error).toBe('enterprise_plan_required')
    }
    finally {
      await getSupabaseClient().from('org_users').delete().eq('org_id', orgId)
      await getSupabaseClient().from('orgs').delete().eq('id', orgId)
      await getSupabaseClient().from('stripe_info').delete().eq('customer_id', pendingCustomerId)
    }
  })
})

describe('[POST] /private/sso/prelink-users', () => {
  it.concurrent('only unlinks password identities for members of the provider org', async () => {
    const prelinkOrgId = randomUUID()
    const prelinkCustomerId = `cus_sso_prelink_${randomUUID()}`
    const foreignOrgId = randomUUID()
    const foreignCustomerId = `cus_sso_prelink_foreign_${randomUUID()}`
    const providerId = randomUUID()
    const domain = `${randomUUID()}.sso.test`
    const memberEmail = `member-${randomUUID()}@${domain}`
    const outsiderEmail = `outsider-${randomUUID()}@${domain}`
    const pool = new Pool({ connectionString: POSTGRES_URL })

    let memberUserId: string | null = null
    let outsiderUserId: string | null = null

    try {
      const { error: prelinkStripeError } = await getSupabaseClient().from('stripe_info').insert({
        customer_id: prelinkCustomerId,
        status: 'succeeded',
        product_id: ENTERPRISE_PRODUCT_ID,
        subscription_id: `sub_sso_prelink_${randomUUID()}`,
        trial_at: new Date(Date.now() + 15 * 24 * 60 * 60 * 1000).toISOString(),
        is_good_plan: true,
      })
      if (prelinkStripeError)
        throw prelinkStripeError

      const { error: prelinkOrgError } = await getSupabaseClient().from('orgs').insert({
        id: prelinkOrgId,
        name: `SSO Prelink Org ${prelinkOrgId}`,
        management_email: `sso-prelink-${prelinkOrgId}@capgo.app`,
        created_by: USER_ID,
        customer_id: prelinkCustomerId,
      })
      if (prelinkOrgError)
        throw prelinkOrgError

      const { error: prelinkAdminError } = await getSupabaseClient().from('org_users').insert({
        org_id: prelinkOrgId,
        user_id: USER_ID,
        rbac_role_name: 'org_super_admin' as const,
      })
      if (prelinkAdminError)
        throw prelinkAdminError

      const { error: foreignStripeError } = await getSupabaseClient().from('stripe_info').insert({
        customer_id: foreignCustomerId,
        status: 'succeeded',
        product_id: ENTERPRISE_PRODUCT_ID,
        subscription_id: `sub_sso_prelink_foreign_${randomUUID()}`,
        trial_at: new Date(Date.now() + 15 * 24 * 60 * 60 * 1000).toISOString(),
        is_good_plan: true,
      })
      if (foreignStripeError)
        throw foreignStripeError

      const { error: foreignOrgError } = await getSupabaseClient().from('orgs').insert({
        id: foreignOrgId,
        name: `SSO Foreign Org ${foreignOrgId}`,
        management_email: `sso-foreign-${foreignOrgId}@capgo.app`,
        created_by: USER_ID,
        customer_id: foreignCustomerId,
      })
      if (foreignOrgError)
        throw foreignOrgError

      const { data: memberUserData, error: memberUserError } = await getSupabaseClient().auth.admin.createUser({
        email: memberEmail,
        password: 'testtest',
        email_confirm: true,
      })
      if (memberUserError || !memberUserData.user) {
        throw memberUserError ?? new Error('Failed to create prelink org member user')
      }
      memberUserId = memberUserData.user.id

      const { data: outsiderUserData, error: outsiderUserError } = await getSupabaseClient().auth.admin.createUser({
        email: outsiderEmail,
        password: 'testtest',
        email_confirm: true,
      })
      if (outsiderUserError || !outsiderUserData.user) {
        throw outsiderUserError ?? new Error('Failed to create foreign org user for prelink test')
      }
      outsiderUserId = outsiderUserData.user.id

      const { error: publicUsersError } = await getSupabaseClient().from('users').insert([
        {
          id: memberUserId,
          email: memberEmail,
          first_name: 'Prelink',
          last_name: 'Member',
          country: null,
          enable_notifications: true,
          opt_for_newsletters: true,
        },
        {
          id: outsiderUserId,
          email: outsiderEmail,
          first_name: 'Prelink',
          last_name: 'Outsider',
          country: null,
          enable_notifications: true,
          opt_for_newsletters: true,
        },
      ])
      if (publicUsersError)
        throw publicUsersError

      const { error: providerError } = await (getSupabaseClient().from as any)('sso_providers').insert({
        id: providerId,
        org_id: prelinkOrgId,
        domain,
        provider_id: randomUUID(),
        status: 'active',
        enforce_sso: false,
        dns_verification_token: `dns-${randomUUID()}`,
      })
      if (providerError)
        throw providerError

      const { error: orgUsersError } = await getSupabaseClient().from('org_users').insert([
        {
          org_id: prelinkOrgId,
          user_id: memberUserId,
          rbac_role_name: 'org_member' as const,
        },
        {
          org_id: foreignOrgId,
          user_id: outsiderUserId,
          rbac_role_name: 'org_member' as const,
        },
      ])
      if (orgUsersError)
        throw orgUsersError

      const beforeMemberIdentities = await pool.query<{ provider: string }>(
        'select provider from auth.identities where user_id = $1 order by provider',
        [memberUserId],
      )
      const beforeOutsiderIdentities = await pool.query<{ provider: string }>(
        'select provider from auth.identities where user_id = $1 order by provider',
        [outsiderUserId],
      )

      expect(beforeMemberIdentities.rows.some(row => row.provider === 'email')).toBe(true)
      expect(beforeOutsiderIdentities.rows.some(row => row.provider === 'email')).toBe(true)

      const response = await fetchTestRequest(getEndpointUrl('/private/sso/prelink-users'), {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({ provider_id: providerId }),
      })

      expect(response.status).toBe(200)
      const responseBody = await response.json() as {
        processed: number
        linked: number
        error_count: number
      }
      expect(responseBody).toEqual({
        processed: 1,
        linked: 1,
        error_count: 0,
      })

      const memberIdentities = await pool.query<{ provider: string }>(
        'select provider from auth.identities where user_id = $1 order by provider',
        [memberUserId],
      )
      const outsiderIdentities = await pool.query<{ provider: string }>(
        'select provider from auth.identities where user_id = $1 order by provider',
        [outsiderUserId],
      )

      expect(memberIdentities.rows.some(row => row.provider === 'email')).toBe(false)
      expect(outsiderIdentities.rows.some(row => row.provider === 'email')).toBe(true)
    }
    finally {
      await pool.end()

      await Promise.allSettled([
        (getSupabaseClient().from as any)('sso_providers').delete().eq('id', providerId),
        getSupabaseClient().from('org_users').delete().eq('org_id', prelinkOrgId),
        getSupabaseClient().from('org_users').delete().eq('org_id', foreignOrgId),
        memberUserId ? getSupabaseClient().from('users').delete().eq('id', memberUserId) : Promise.resolve(null),
        outsiderUserId ? getSupabaseClient().from('users').delete().eq('id', outsiderUserId) : Promise.resolve(null),
      ])

      await Promise.allSettled([
        getSupabaseClient().from('orgs').delete().eq('id', prelinkOrgId),
        getSupabaseClient().from('orgs').delete().eq('id', foreignOrgId),
        getSupabaseClient().from('stripe_info').delete().eq('customer_id', prelinkCustomerId),
        getSupabaseClient().from('stripe_info').delete().eq('customer_id', foreignCustomerId),
        memberUserId ? getSupabaseClient().auth.admin.deleteUser(memberUserId) : Promise.resolve(null),
        outsiderUserId ? getSupabaseClient().auth.admin.deleteUser(outsiderUserId) : Promise.resolve(null),
      ])
    }
  })
})

describe('generate_org_on_user_create', () => {
  it('skips personal org creation for SSO-authenticated users on managed domains', async () => {
    const managedOrgId = randomUUID()
    const managedCustomerId = `cus_sso_managed_${randomUUID()}`
    const providerId = randomUUID()
    const domain = `${randomUUID()}.sso.test`
    const email = `managed-user@${domain}`

    const { data: createdUser, error: createUserError } = await getSupabaseClient().auth.admin.createUser({
      email,
      email_confirm: true,
      app_metadata: {
        provider: `sso:${providerId}`,
      },
      user_metadata: {
        first_name: 'Managed',
        last_name: 'SSO',
      },
    })
    if (createUserError || !createdUser.user) {
      throw createUserError ?? new Error('Failed to create SSO auth user for trigger test')
    }

    try {
      const { error: stripeError } = await getSupabaseClient().from('stripe_info').insert({
        customer_id: managedCustomerId,
        status: 'succeeded',
        product_id: 'prod_LQIregjtNduh4q',
        subscription_id: `sub_sso_managed_${randomUUID()}`,
        trial_at: new Date(Date.now() + 15 * 24 * 60 * 60 * 1000).toISOString(),
        is_good_plan: true,
      })
      if (stripeError)
        throw stripeError

      const { error: orgError } = await getSupabaseClient().from('orgs').insert({
        id: managedOrgId,
        name: `Managed SSO Org ${managedOrgId}`,
        management_email: `managed-sso-${managedOrgId}@capgo.app`,
        created_by: USER_ID,
        customer_id: managedCustomerId,
      })
      if (orgError)
        throw orgError

      const { error: providerError } = await (getSupabaseClient().from as any)('sso_providers').insert({
        id: providerId,
        org_id: managedOrgId,
        domain,
        provider_id: randomUUID(),
        status: 'active',
        enforce_sso: false,
        dns_verification_token: `dns-${randomUUID()}`,
      })
      if (providerError)
        throw providerError

      const { error: publicUserError } = await getSupabaseClient().from('users').insert({
        id: createdUser.user.id,
        email,
        first_name: 'Managed',
        last_name: 'SSO',
        country: null,
        enable_notifications: true,
        opt_for_newsletters: true,
      })
      if (publicUserError)
        throw publicUserError

      const { data: createdOrgs, error: createdOrgsError } = await getSupabaseClient()
        .from('orgs')
        .select('id')
        .eq('created_by', createdUser.user.id)

      expect(createdOrgsError).toBeNull()
      expect(createdOrgs ?? []).toHaveLength(0)
    }
    finally {
      await Promise.allSettled([
        getSupabaseClient().auth.admin.deleteUser(createdUser.user.id),
        (getSupabaseClient().from as any)('sso_providers').delete().eq('id', providerId),
        getSupabaseClient().from('orgs').delete().eq('id', managedOrgId),
        getSupabaseClient().from('stripe_info').delete().eq('customer_id', managedCustomerId),
      ])
    }
  })

  it('does not create a personal org for email-auth users on managed domains', async () => {
    const managedOrgId = randomUUID()
    const managedCustomerId = `cus_email_managed_${randomUUID()}`
    const providerId = randomUUID()
    const domain = `${randomUUID()}.sso.test`
    const email = `email-user@${domain}`

    const { data: createdUser, error: createUserError } = await getSupabaseClient().auth.admin.createUser({
      email,
      email_confirm: true,
      app_metadata: {
        provider: 'email',
      },
      user_metadata: {
        first_name: 'Email',
        last_name: 'User',
      },
    })
    if (createUserError || !createdUser.user) {
      throw createUserError ?? new Error('Failed to create email auth user for trigger test')
    }

    try {
      const { error: stripeError } = await getSupabaseClient().from('stripe_info').insert({
        customer_id: managedCustomerId,
        status: 'succeeded',
        product_id: 'prod_LQIregjtNduh4q',
        subscription_id: `sub_email_managed_${randomUUID()}`,
        trial_at: new Date(Date.now() + 15 * 24 * 60 * 60 * 1000).toISOString(),
        is_good_plan: true,
      })
      if (stripeError)
        throw stripeError

      const { error: orgError } = await getSupabaseClient().from('orgs').insert({
        id: managedOrgId,
        name: `Email Managed Org ${managedOrgId}`,
        management_email: `email-managed-${managedOrgId}@capgo.app`,
        created_by: USER_ID,
        customer_id: managedCustomerId,
      })
      if (orgError)
        throw orgError

      const { error: providerError } = await (getSupabaseClient().from as any)('sso_providers').insert({
        id: providerId,
        org_id: managedOrgId,
        domain,
        provider_id: randomUUID(),
        status: 'active',
        enforce_sso: false,
        dns_verification_token: `dns-${randomUUID()}`,
      })
      if (providerError)
        throw providerError

      const { error: publicUserError } = await getSupabaseClient().from('users').insert({
        id: createdUser.user.id,
        email,
        first_name: 'Email',
        last_name: 'User',
        country: null,
        enable_notifications: true,
        opt_for_newsletters: true,
      })
      if (publicUserError)
        throw publicUserError

      const { data: createdOrgs, error: createdOrgsError } = await getSupabaseClient()
        .from('orgs')
        .select('id, management_email')
        .eq('created_by', createdUser.user.id)

      expect(createdOrgsError).toBeNull()
      expect(createdOrgs ?? []).toHaveLength(0)
    }
    finally {
      await Promise.allSettled([
        getSupabaseClient().auth.admin.deleteUser(createdUser.user.id),
        (getSupabaseClient().from as any)('sso_providers').delete().eq('id', providerId),
        getSupabaseClient().from('orgs').delete().eq('id', managedOrgId),
        getSupabaseClient().from('stripe_info').delete().eq('customer_id', managedCustomerId),
      ])
    }
  })
})

describe('[POST] /private/sso/provision-user', () => {
  it('rejects non-SAML providers even when they are non-email identities', async () => {
    const email = `oauth-user-${randomUUID()}@capgo.app`
    const password = 'testtest'
    const oauthProviderId = `google-${randomUUID()}`
    const pool = new Pool({ connectionString: POSTGRES_URL })

    const { data: createdUser, error: createUserError } = await getSupabaseClient().auth.admin.createUser({
      email,
      password,
      email_confirm: true,
      user_metadata: {
        first_name: 'OAuth',
        last_name: 'User',
      },
    })
    if (createUserError || !createdUser.user) {
      await pool.end()
      throw createUserError ?? new Error('Failed to create OAuth-like auth user for SSO provider validation test')
    }

    try {
      const oauthAuthHeaders = await getAuthHeadersForCredentials(email, password)

      const { error: appMetadataError } = await getSupabaseClient().auth.admin.updateUserById(createdUser.user.id, {
        app_metadata: {
          provider: 'google',
        },
      })
      if (appMetadataError)
        throw appMetadataError

      await pool.query(
        `
          update auth.identities
          set provider = 'google',
              provider_id = $1,
              identity_data = jsonb_build_object($$sub$$, $1::text, $$email$$, $2::text, $$email_verified$$, true)
          where user_id = $3
        `,
        [oauthProviderId, email, createdUser.user.id],
      )

      const response = await fetchTestRequest(getEndpointUrl('/private/sso/provision-user'), {
        method: 'POST',
        headers: oauthAuthHeaders,
        body: JSON.stringify({}),
      })

      expect(response.status).toBe(403)
      const responseBody = await response.json() as { error: string }
      expect(responseBody.error).toBe('sso_auth_required')
    }
    finally {
      await Promise.allSettled([
        getSupabaseClient().auth.admin.deleteUser(createdUser.user.id),
        pool.end(),
      ])
    }
  })

  it('creates missing public.users profile before assigning org membership', async () => {
    const managedOrgId = randomUUID()
    const managedCustomerId = `cus_sso_missing_profile_${randomUUID()}`
    const providerId = randomUUID()
    const externalProviderId = randomUUID()
    const domain = `${randomUUID()}.sso.test`
    const email = `missing-profile-${randomUUID()}@${domain}`
    const password = 'testtest'
    const identityProvider = `sso:${externalProviderId}`
    const identityProviderId = `nameid-${randomUUID()}`
    const pool = new Pool({ connectionString: POSTGRES_URL })

    const { data: createdUser, error: createUserError } = await getSupabaseClient().auth.admin.createUser({
      email,
      password,
      email_confirm: true,
      user_metadata: {
        first_name: 'Missing',
        last_name: 'Profile',
      },
    })
    if (createUserError || !createdUser.user) {
      await pool.end()
      throw createUserError ?? new Error('Failed to create SSO auth user for missing profile provisioning test')
    }

    try {
      const ssoAuthHeaders = await getAuthHeadersForCredentials(email, password)

      const { error: stripeError } = await getSupabaseClient().from('stripe_info').insert({
        customer_id: managedCustomerId,
        status: 'succeeded',
        product_id: 'prod_LQIregjtNduh4q',
        subscription_id: `sub_sso_missing_profile_${randomUUID()}`,
        trial_at: new Date(Date.now() + 15 * 24 * 60 * 60 * 1000).toISOString(),
        is_good_plan: true,
      })
      if (stripeError)
        throw stripeError

      const { error: orgError } = await getSupabaseClient().from('orgs').insert({
        id: managedOrgId,
        name: `SSO Missing Profile Org ${managedOrgId}`,
        management_email: `sso-missing-profile-${managedOrgId}@capgo.app`,
        created_by: USER_ID,
        customer_id: managedCustomerId,
      })
      if (orgError)
        throw orgError

      const { error: providerError } = await (getSupabaseClient().from as any)('sso_providers').insert({
        id: providerId,
        org_id: managedOrgId,
        domain,
        provider_id: externalProviderId,
        status: 'active',
        enforce_sso: false,
        dns_verification_token: `dns-${randomUUID()}`,
      })
      if (providerError)
        throw providerError

      const { error: providerMetadataError } = await getSupabaseClient().auth.admin.updateUserById(createdUser.user.id, {
        app_metadata: {
          provider: identityProvider,
        },
      })
      if (providerMetadataError)
        throw providerMetadataError

      await pool.query(
        'update auth.identities set provider = $1, provider_id = $2, identity_data = jsonb_build_object($$sub$$, $2::text, $$email$$, $3::text, $$email_verified$$, true) where user_id = $4',
        [identityProvider, identityProviderId, email, createdUser.user.id],
      )

      // Ensure the test really covers the missing-profile path.
      await getSupabaseClient().from('users').delete().eq('id', createdUser.user.id)

      const response = await fetchTestRequest(getEndpointUrl('/private/sso/provision-user'), {
        method: 'POST',
        headers: { ...ssoAuthHeaders, 'cf-ipcountry': 'IN' },
        body: JSON.stringify({}),
      })

      expect(response.status).toBe(200)
      const responseBody = await response.json() as {
        success: boolean
        already_member?: boolean
      }
      expect(responseBody).toMatchObject({ success: true })

      const { data: publicUser, error: publicUserError } = await getSupabaseClient()
        .from('users')
        .select('id, email, country')
        .eq('id', createdUser.user.id)
        .maybeSingle()

      expect(publicUserError).toBeNull()
      expect(publicUser?.id).toBe(createdUser.user.id)
      expect(publicUser?.email).toBe(email)
      expect(publicUser?.country).toEqual(expect.stringMatching(/^[A-Z]{2}$/))

      const repeated = await fetchTestRequest(getEndpointUrl('/private/sso/provision-user'), {
        method: 'POST',
        headers: { ...ssoAuthHeaders, 'cf-ipcountry': 'US' },
        body: JSON.stringify({}),
      })
      expect(repeated.status).toBe(200)
      const { data: preserved } = await getSupabaseClient().from('users').select('country').eq('id', createdUser.user.id).single()
      expect(preserved?.country).toBe(publicUser?.country)

      const { data: membership, error: membershipError } = await getSupabaseClient()
        .from('org_users')
        .select('id, org_id, user_id')
        .eq('org_id', managedOrgId)
        .eq('user_id', createdUser.user.id)
        .maybeSingle()

      expect(membershipError).toBeNull()
      expect(membership?.org_id).toBe(managedOrgId)
      expect(membership?.user_id).toBe(createdUser.user.id)

      const roleBinding = await pool.query<{ role_name: string }>(
        `
          select roles.name as role_name
          from public.role_bindings
          join public.roles
            on roles.id = role_bindings.role_id
            and roles.scope_type = role_bindings.scope_type
          where role_bindings.principal_type = public.rbac_principal_user()
            and role_bindings.principal_id = $1
            and role_bindings.scope_type = public.rbac_scope_org()
            and role_bindings.org_id = $2
          limit 1
        `,
        [createdUser.user.id, managedOrgId],
      )

      expect(roleBinding.rows[0]?.role_name).toBe('org_member')
    }
    finally {
      await Promise.allSettled([
        getSupabaseClient().auth.admin.deleteUser(createdUser.user.id),
        (getSupabaseClient().from as any)('sso_providers').delete().eq('id', providerId),
        getSupabaseClient().from('orgs').delete().eq('id', managedOrgId),
        getSupabaseClient().from('stripe_info').delete().eq('customer_id', managedCustomerId),
        pool.end(),
      ])
    }
  })

  it('rejects first-time SSO provisioning when the authenticating provider does not own the email domain', async () => {
    const managedOrgId = randomUUID()
    const managedCustomerId = `cus_sso_provider_mismatch_${randomUUID()}`
    const providerId = randomUUID()
    const externalProviderId = randomUUID()
    const attackerExternalProviderId = randomUUID()
    const domain = `${randomUUID()}.sso.test`
    const email = `provider-mismatch-${randomUUID()}@${domain}`
    const password = 'testtest'
    const attackerIdentityProvider = `sso:${attackerExternalProviderId}`
    const attackerIdentityProviderId = `nameid-${randomUUID()}`
    const pool = new Pool({ connectionString: POSTGRES_URL })

    let createdUserId: string | null = null

    try {
      const { error: stripeError } = await getSupabaseClient().from('stripe_info').insert({
        customer_id: managedCustomerId,
        status: 'succeeded',
        product_id: 'prod_LQIregjtNduh4q',
        subscription_id: `sub_sso_provider_mismatch_${randomUUID()}`,
        trial_at: new Date(Date.now() + 15 * 24 * 60 * 60 * 1000).toISOString(),
        is_good_plan: true,
      })
      if (stripeError)
        throw stripeError

      await pool.query(
        `
          insert into public.orgs (id, name, management_email, created_by, customer_id)
          values ($1, $2, $3, $4, $5)
        `,
        [
          managedOrgId,
          `SSO Provider Mismatch Org ${managedOrgId}`,
          `sso-provider-mismatch-${managedOrgId}@capgo.app`,
          USER_ID,
          managedCustomerId,
        ],
      )

      const { data: createdUser, error: createUserError } = await getSupabaseClient().auth.admin.createUser({
        email,
        password,
        email_confirm: true,
        app_metadata: {
          provider: attackerIdentityProvider,
        },
        user_metadata: {
          first_name: 'Provider',
          last_name: 'Mismatch',
        },
      })
      if (createUserError || !createdUser.user) {
        throw createUserError ?? new Error('Failed to create mismatched SSO auth user')
      }
      createdUserId = createdUser.user.id

      const { error: providerError } = await (getSupabaseClient().from as any)('sso_providers').insert({
        id: providerId,
        org_id: managedOrgId,
        domain,
        provider_id: externalProviderId,
        status: 'active',
        enforce_sso: false,
        dns_verification_token: `dns-${randomUUID()}`,
      })
      if (providerError)
        throw providerError

      await pool.query(
        'update auth.identities set provider = $1, provider_id = $2, identity_data = jsonb_build_object($$sub$$, $2::text, $$email$$, $3::text, $$email_verified$$, true) where user_id = $4',
        [attackerIdentityProvider, attackerIdentityProviderId, email, createdUserId],
      )

      const ssoAuthHeaders = await getAuthHeadersForCredentials(email, password)
      const response = await fetchTestRequest(getEndpointUrl('/private/sso/provision-user'), {
        method: 'POST',
        headers: ssoAuthHeaders,
        body: JSON.stringify({}),
      })

      expect(response.status).toBe(403)
      const responseBody = await response.json() as { error: string }
      expect(responseBody.error).toBe('provider_mismatch')

      const { data: membership, error: membershipError } = await getSupabaseClient()
        .from('org_users')
        .select('id')
        .eq('org_id', managedOrgId)
        .eq('user_id', createdUserId)
        .maybeSingle()

      expect(membershipError).toBeNull()
      expect(membership).toBeNull()
    }
    finally {
      await Promise.allSettled([
        createdUserId ? getSupabaseClient().auth.admin.deleteUser(createdUserId) : Promise.resolve(null),
        (getSupabaseClient().from as any)('sso_providers').delete().eq('id', providerId),
        getSupabaseClient().from('orgs').delete().eq('id', managedOrgId),
        getSupabaseClient().from('stripe_info').delete().eq('customer_id', managedCustomerId),
        pool.end(),
      ])
    }
  })

  it('promotes invite-only org memberships during SSO provisioning instead of treating them as completed membership', async () => {
    const managedOrgId = randomUUID()
    const managedCustomerId = `cus_sso_invite_promotion_${randomUUID()}`
    const providerId = randomUUID()
    const externalProviderId = randomUUID()
    const domain = `${randomUUID()}.sso.test`
    const email = `invite-only-user@${domain}`
    const password = 'testtest'
    const identityProvider = `sso:${externalProviderId}`
    const identityProviderId = `nameid-${randomUUID()}`
    const pool = new Pool({ connectionString: POSTGRES_URL })

    const { data: createdUser, error: createUserError } = await getSupabaseClient().auth.admin.createUser({
      email,
      password,
      email_confirm: true,
      app_metadata: {
        provider: identityProvider,
      },
      user_metadata: {
        first_name: 'Invite',
        last_name: 'Promotion',
      },
    })
    if (createUserError || !createdUser.user) {
      await pool.end()
      throw createUserError ?? new Error('Failed to create SSO auth user for invite promotion test')
    }

    try {
      const { error: stripeError } = await getSupabaseClient().from('stripe_info').insert({
        customer_id: managedCustomerId,
        status: 'succeeded',
        product_id: 'prod_LQIregjtNduh4q',
        subscription_id: `sub_sso_invite_promotion_${randomUUID()}`,
        trial_at: new Date(Date.now() + 15 * 24 * 60 * 60 * 1000).toISOString(),
        is_good_plan: true,
      })
      if (stripeError)
        throw stripeError

      const { error: orgError } = await getSupabaseClient().from('orgs').insert({
        id: managedOrgId,
        name: `SSO Invite Promotion Org ${managedOrgId}`,
        management_email: `sso-invite-promotion-${managedOrgId}@capgo.app`,
        created_by: USER_ID,
        customer_id: managedCustomerId,
      })
      if (orgError)
        throw orgError

      const { error: providerError } = await (getSupabaseClient().from as any)('sso_providers').insert({
        id: providerId,
        org_id: managedOrgId,
        domain,
        provider_id: externalProviderId,
        status: 'active',
        enforce_sso: false,
        dns_verification_token: `dns-${randomUUID()}`,
      })
      if (providerError)
        throw providerError

      const { error: publicUserError } = await getSupabaseClient().from('users').insert({
        id: createdUser.user.id,
        email,
        first_name: 'Invite',
        last_name: 'Promotion',
        country: null,
        enable_notifications: true,
        opt_for_newsletters: true,
      })
      if (publicUserError)
        throw publicUserError

      const { error: inviteMembershipError } = await getSupabaseClient().from('org_users').insert({
        org_id: managedOrgId,
        user_id: createdUser.user.id,
        rbac_role_name: 'org_member' as const,
        is_invite: true,
      })
      if (inviteMembershipError)
        throw inviteMembershipError

      await pool.query(
        'update auth.identities set provider = $1, provider_id = $2, identity_data = jsonb_build_object($$sub$$, $2::text, $$email$$, $3::text, $$email_verified$$, true) where user_id = $4',
        [identityProvider, identityProviderId, email, createdUser.user.id],
      )

      const ssoAuthHeaders = await getAuthHeadersForCredentials(email, password)
      const response = await fetchTestRequest(getEndpointUrl('/private/sso/provision-user'), {
        method: 'POST',
        headers: ssoAuthHeaders,
        body: JSON.stringify({}),
      })

      const responseBody = await response.json() as {
        success: boolean
        already_member?: boolean
      }
      expect(response.status).toBe(200)
      expect(responseBody).toMatchObject({ success: true })
      expect(responseBody.already_member).toBeUndefined()

      const { data: membership, error: membershipError } = await getSupabaseClient()
        .from('org_users')
        .select('rbac_role_name')
        .eq('org_id', managedOrgId)
        .eq('user_id', createdUser.user.id)
        .single()

      expect(membershipError).toBeNull()
      expect(membership?.rbac_role_name).toBe('org_member')
    }
    finally {
      await Promise.allSettled([
        getSupabaseClient().auth.admin.deleteUser(createdUser.user.id),
        (getSupabaseClient().from as any)('sso_providers').delete().eq('id', providerId),
        getSupabaseClient().from('orgs').delete().eq('id', managedOrgId),
        getSupabaseClient().from('stripe_info').delete().eq('customer_id', managedCustomerId),
      ])
      await pool.end()
    }
  })

  it('merges an existing password account when a new SSO auth user arrives with the same email', async () => {
    const managedOrgId = randomUUID()
    const managedCustomerId = `cus_sso_merge_${randomUUID()}`
    const providerId = randomUUID()
    const externalProviderId = randomUUID()
    const domain = `${randomUUID()}.sso.test`
    const targetEmail = `merge-user@${domain}`
    const tempSsoEmail = `temp-sso-${randomUUID()}@${domain}`
    const password = 'testtest'
    const identityProvider = `sso:${externalProviderId}`
    const identityProviderId = `nameid-${randomUUID()}`
    const unrelatedSsoProvider = `sso:${randomUUID()}`
    const unrelatedSsoProviderId = `nameid-${randomUUID()}`
    const unrelatedProviderId = `github-${randomUUID()}`
    const pool = new Pool({ connectionString: POSTGRES_URL })

    const { data: originalUser, error: originalUserError } = await getSupabaseClient().auth.admin.createUser({
      email: targetEmail,
      password,
      email_confirm: true,
      user_metadata: {
        first_name: 'Merge',
        last_name: 'Original',
      },
    })
    if (originalUserError || !originalUser.user) {
      throw originalUserError ?? new Error('Failed to create original password auth user')
    }

    const { data: duplicateUser, error: duplicateUserError } = await getSupabaseClient().auth.admin.createUser({
      email: tempSsoEmail,
      password,
      email_confirm: true,
      user_metadata: {
        first_name: 'Merge',
        last_name: 'Duplicate',
      },
    })
    if (duplicateUserError || !duplicateUser.user) {
      await pool.end()
      throw duplicateUserError ?? new Error('Failed to create duplicate auth user for SSO merge test')
    }

    try {
      const { error: stripeError } = await getSupabaseClient().from('stripe_info').insert({
        customer_id: managedCustomerId,
        status: 'succeeded',
        product_id: 'prod_LQIregjtNduh4q',
        subscription_id: `sub_sso_merge_${randomUUID()}`,
        trial_at: new Date(Date.now() + 15 * 24 * 60 * 60 * 1000).toISOString(),
        is_good_plan: true,
      })
      if (stripeError)
        throw stripeError

      const { error: orgError } = await getSupabaseClient().from('orgs').insert({
        id: managedOrgId,
        name: `SSO Merge Org ${managedOrgId}`,
        management_email: `sso-merge-${managedOrgId}@capgo.app`,
        created_by: USER_ID,
        customer_id: managedCustomerId,
      })
      if (orgError)
        throw orgError

      const { error: providerError } = await (getSupabaseClient().from as any)('sso_providers').insert({
        id: providerId,
        org_id: managedOrgId,
        domain,
        provider_id: externalProviderId,
        status: 'active',
        enforce_sso: false,
        dns_verification_token: `dns-${randomUUID()}`,
      })
      if (providerError)
        throw providerError

      const { error: originalPublicUserError } = await getSupabaseClient().from('users').insert({
        id: originalUser.user.id,
        email: targetEmail,
        first_name: 'Merge',
        last_name: 'Original',
        country: null,
        enable_notifications: true,
        opt_for_newsletters: true,
      })
      if (originalPublicUserError)
        throw originalPublicUserError

      await getAuthHeadersForCredentials(targetEmail, password)
      const originalSessionsBeforeMerge = await pool.query<{ count: string }>(
        'select count(*) from auth.sessions where user_id = $1',
        [originalUser.user.id],
      )
      expect(Number(originalSessionsBeforeMerge.rows[0]?.count ?? 0)).toBeGreaterThan(0)

      const duplicateAuthHeaders = await getAuthHeadersForCredentials(tempSsoEmail, password)

      // Local Supabase Auth's admin API enforces unique emails before considering the
      // SSO-only flag. Update auth.users directly so this test can mimic the production
      // SSO duplicate-user shape while keeping the canonical merge key in auth.users.email.
      await pool.query(
        `
          update auth.users
          set email = $1,
              email_confirmed_at = coalesce(email_confirmed_at, now()),
              is_sso_user = true,
              raw_app_meta_data = coalesce(raw_app_meta_data, '{}'::jsonb)
                || jsonb_build_object('provider', $2::text, 'providers', jsonb_build_array($2::text)),
              updated_at = now()
          where id = $3
        `,
        [targetEmail, identityProvider, duplicateUser.user.id],
      )

      await pool.query(
        'update auth.identities set provider = $1, provider_id = $2, identity_data = jsonb_build_object($$sub$$, $2::text, $$email$$, $3::text, $$email_verified$$, true) where user_id = $4',
        [identityProvider, identityProviderId, targetEmail, duplicateUser.user.id],
      )
      await pool.query(
        `
          insert into auth.identities (id, user_id, identity_data, provider, provider_id, created_at, updated_at, last_sign_in_at)
          values ($1, $2, jsonb_build_object($$sub$$, $3::text, $$email$$, $4::text, $$email_verified$$, true), $5, $3, now(), now(), now())
        `,
        [randomUUID(), duplicateUser.user.id, unrelatedSsoProviderId, targetEmail, unrelatedSsoProvider],
      )
      await pool.query(
        `
          insert into auth.identities (id, user_id, identity_data, provider, provider_id, created_at, updated_at, last_sign_in_at)
          values ($1, $2, jsonb_build_object($$sub$$, $3::text, $$email$$, $4::text, $$email_verified$$, true), 'github', $3, now(), now(), now())
        `,
        [randomUUID(), duplicateUser.user.id, unrelatedProviderId, targetEmail],
      )

      const response = await fetchTestRequest(getEndpointUrl('/private/sso/provision-user'), {
        method: 'POST',
        headers: duplicateAuthHeaders,
        body: JSON.stringify({}),
      })

      const responseBody = await response.json() as {
        success: boolean
        merged?: boolean
      }
      expect(response.status).toBe(200)
      expect(responseBody).toMatchObject({ success: true, merged: true })

      const { data: originalPublicUser, error: originalPublicUserLookupError } = await getSupabaseClient()
        .from('users')
        .select('id, email')
        .eq('id', originalUser.user.id)
        .single()

      expect(originalPublicUserLookupError).toBeNull()
      expect(originalPublicUser?.email).toBe(targetEmail)

      const { data: duplicateAuthLookup } = await getSupabaseClient().auth.admin.getUserById(duplicateUser.user.id)
      expect(duplicateAuthLookup.user).toBeNull()

      const { data: mergedMembership, error: mergedMembershipError } = await getSupabaseClient()
        .from('org_users')
        .select('org_id, user_id, rbac_role_name')
        .eq('org_id', managedOrgId)
        .eq('user_id', originalUser.user.id)
        .maybeSingle()

      expect(mergedMembershipError).toBeNull()
      expect(mergedMembership).toMatchObject({
        org_id: managedOrgId,
        user_id: originalUser.user.id,
        rbac_role_name: 'org_member',
      })

      const identitiesAfterMerge = await pool.query(
        'select provider, provider_id, user_id, email from auth.identities where user_id = $1 order by provider, provider_id',
        [originalUser.user.id],
      )

      expect(identitiesAfterMerge.rows.some(row =>
        row.provider === identityProvider
        && row.provider_id === identityProviderId
        && row.user_id === originalUser.user.id
        && row.email === targetEmail,
      )).toBe(true)
      expect(identitiesAfterMerge.rows.every(row => row.provider === identityProvider)).toBe(true)
      expect(identitiesAfterMerge.rows.some(row => row.provider === 'email')).toBe(false)
      expect(identitiesAfterMerge.rows.some(row =>
        row.provider === 'github'
        && row.provider_id === unrelatedProviderId,
      )).toBe(false)
      expect(identitiesAfterMerge.rows.some(row =>
        row.provider === unrelatedSsoProvider
        && row.provider_id === unrelatedSsoProviderId,
      )).toBe(false)

      const mergedAuthUser = await pool.query<{ encrypted_password: string | null, is_sso_user: boolean }>(
        'select encrypted_password, is_sso_user from auth.users where id = $1',
        [originalUser.user.id],
      )

      expect(mergedAuthUser.rows[0]).toMatchObject({
        encrypted_password: null,
        is_sso_user: true,
      })

      const originalSessionsAfterMerge = await pool.query<{ count: string }>(
        'select count(*) from auth.sessions where user_id = $1',
        [originalUser.user.id],
      )
      expect(Number(originalSessionsAfterMerge.rows[0]?.count ?? 0)).toBe(0)
    }
    finally {
      await Promise.allSettled([
        getSupabaseClient().auth.admin.deleteUser(duplicateUser.user.id),
        getSupabaseClient().auth.admin.deleteUser(originalUser.user.id),
        (getSupabaseClient().from as any)('sso_providers').delete().eq('id', providerId),
        getSupabaseClient().from('orgs').delete().eq('id', managedOrgId),
        getSupabaseClient().from('stripe_info').delete().eq('customer_id', managedCustomerId),
      ])
      await pool.end()
    }
  })

  it.concurrent('does not merge SSO login into an unconfirmed auth.users row with the same email', async () => {
    const managedOrgId = randomUUID()
    const managedCustomerId = `cus_sso_unconfirmed_merge_${randomUUID()}`
    const providerId = randomUUID()
    const externalProviderId = randomUUID()
    const domain = `${randomUUID()}.sso.test`
    const targetEmail = `unconfirmed-merge-user@${domain}`
    const tempSsoEmail = `temp-sso-unconfirmed-${randomUUID()}@${domain}`
    const password = 'testtest'
    const identityProvider = `sso:${externalProviderId}`
    const identityProviderId = `nameid-${randomUUID()}`
    const pool = new Pool({ connectionString: POSTGRES_URL })

    const { data: unconfirmedUser, error: unconfirmedUserError } = await getSupabaseClient().auth.admin.createUser({
      email: targetEmail,
      password,
      email_confirm: false,
      user_metadata: {
        first_name: 'Unconfirmed',
        last_name: 'Attacker',
      },
    })
    if (unconfirmedUserError || !unconfirmedUser.user) {
      await pool.end()
      throw unconfirmedUserError ?? new Error('Failed to create unconfirmed auth user for SSO merge regression')
    }

    const { data: ssoUser, error: ssoUserError } = await getSupabaseClient().auth.admin.createUser({
      email: tempSsoEmail,
      password,
      email_confirm: true,
      user_metadata: {
        first_name: 'SSO',
        last_name: 'Victim',
      },
    })
    if (ssoUserError || !ssoUser.user) {
      await Promise.allSettled([
        getSupabaseClient().auth.admin.deleteUser(unconfirmedUser.user.id),
        pool.end(),
      ])
      throw ssoUserError ?? new Error('Failed to create SSO auth user for unconfirmed merge regression')
    }

    try {
      const { error: stripeError } = await getSupabaseClient().from('stripe_info').insert({
        customer_id: managedCustomerId,
        status: 'succeeded',
        product_id: 'prod_LQIregjtNduh4q',
        subscription_id: `sub_sso_unconfirmed_merge_${randomUUID()}`,
        trial_at: new Date(Date.now() + 15 * 24 * 60 * 60 * 1000).toISOString(),
        is_good_plan: true,
      })
      if (stripeError)
        throw stripeError

      const { error: orgError } = await getSupabaseClient().from('orgs').insert({
        id: managedOrgId,
        name: `SSO Unconfirmed Merge Org ${managedOrgId}`,
        management_email: `sso-unconfirmed-merge-${managedOrgId}@capgo.app`,
        created_by: USER_ID,
        customer_id: managedCustomerId,
      })
      if (orgError)
        throw orgError

      const { error: providerError } = await (getSupabaseClient().from as any)('sso_providers').insert({
        id: providerId,
        org_id: managedOrgId,
        domain,
        provider_id: externalProviderId,
        status: 'active',
        enforce_sso: false,
        dns_verification_token: `dns-${randomUUID()}`,
      })
      if (providerError)
        throw providerError

      const { error: unconfirmedPublicUserError } = await getSupabaseClient().from('users').insert({
        id: unconfirmedUser.user.id,
        email: targetEmail,
        first_name: 'Unconfirmed',
        last_name: 'Attacker',
        country: null,
        enable_notifications: true,
        opt_for_newsletters: true,
      })
      if (unconfirmedPublicUserError)
        throw unconfirmedPublicUserError

      await pool.query(
        'update auth.users set email_confirmed_at = null where id = $1',
        [unconfirmedUser.user.id],
      )

      const unconfirmedBeforeProvision = await pool.query<{ email_confirmed_at: string | null }>(
        'select email_confirmed_at from auth.users where id = $1',
        [unconfirmedUser.user.id],
      )
      expect(unconfirmedBeforeProvision.rows[0]?.email_confirmed_at).toBeNull()

      const ssoAuthHeaders = await getAuthHeadersForCredentials(tempSsoEmail, password)

      await pool.query(
        `
          update auth.users
          set email = $1,
              email_confirmed_at = coalesce(email_confirmed_at, now()),
              is_sso_user = true,
              raw_app_meta_data = coalesce(raw_app_meta_data, '{}'::jsonb)
                || jsonb_build_object('provider', $2::text, 'providers', jsonb_build_array($2::text)),
              updated_at = now()
          where id = $3
        `,
        [targetEmail, identityProvider, ssoUser.user.id],
      )

      await pool.query(
        'update auth.identities set provider = $1, provider_id = $2, identity_data = jsonb_build_object($$sub$$, $2::text, $$email$$, $3::text, $$email_verified$$, true) where user_id = $4',
        [identityProvider, identityProviderId, targetEmail, ssoUser.user.id],
      )

      const response = await fetchTestRequest(getEndpointUrl('/private/sso/provision-user'), {
        method: 'POST',
        headers: ssoAuthHeaders,
        body: JSON.stringify({}),
      })

      const responseBody = await response.json() as {
        success: boolean
        merged?: boolean
      }
      expect(response.status).toBe(200)
      expect(responseBody).toMatchObject({ success: true })
      expect(responseBody.merged).toBeUndefined()

      const { data: unconfirmedLookup } = await getSupabaseClient().auth.admin.getUserById(unconfirmedUser.user.id)
      expect(unconfirmedLookup.user?.id).toBe(unconfirmedUser.user.id)

      const { data: ssoLookup } = await getSupabaseClient().auth.admin.getUserById(ssoUser.user.id)
      expect(ssoLookup.user?.id).toBe(ssoUser.user.id)

      const { data: unconfirmedMembership, error: unconfirmedMembershipError } = await getSupabaseClient()
        .from('org_users')
        .select('id')
        .eq('org_id', managedOrgId)
        .eq('user_id', unconfirmedUser.user.id)
        .maybeSingle()

      expect(unconfirmedMembershipError).toBeNull()
      expect(unconfirmedMembership).toBeNull()

      const { data: ssoMembership, error: ssoMembershipError } = await getSupabaseClient()
        .from('org_users')
        .select('org_id, user_id, rbac_role_name')
        .eq('org_id', managedOrgId)
        .eq('user_id', ssoUser.user.id)
        .maybeSingle()

      expect(ssoMembershipError).toBeNull()
      expect(ssoMembership).toMatchObject({
        org_id: managedOrgId,
        user_id: ssoUser.user.id,
        rbac_role_name: 'org_member',
      })
    }
    finally {
      await Promise.allSettled([
        getSupabaseClient().auth.admin.deleteUser(ssoUser.user.id),
        getSupabaseClient().auth.admin.deleteUser(unconfirmedUser.user.id),
        (getSupabaseClient().from as any)('sso_providers').delete().eq('id', providerId),
        getSupabaseClient().from('orgs').delete().eq('id', managedOrgId),
        getSupabaseClient().from('stripe_info').delete().eq('customer_id', managedCustomerId),
      ])
      await pool.end()
    }
  })

  it('does not merge SSO login into an account that only matches mutable public profile email', async () => {
    const managedOrgId = randomUUID()
    const managedCustomerId = `cus_sso_profile_poison_${randomUUID()}`
    const providerId = randomUUID()
    const externalProviderId = randomUUID()
    const domain = `${randomUUID()}.sso.test`
    const attackerEmail = `profile-poison-attacker-${randomUUID()}@capgo.app`
    const targetEmail = `profile-poison-victim@${domain}`
    const password = 'testtest'
    const identityProvider = `sso:${externalProviderId}`
    const identityProviderId = `nameid-${randomUUID()}`
    const pool = new Pool({ connectionString: POSTGRES_URL })

    const { data: attackerUser, error: attackerUserError } = await getSupabaseClient().auth.admin.createUser({
      email: attackerEmail,
      password,
      email_confirm: true,
      user_metadata: {
        first_name: 'Profile',
        last_name: 'Poison',
      },
    })
    if (attackerUserError || !attackerUser.user) {
      await pool.end()
      throw attackerUserError ?? new Error('Failed to create profile poisoning user')
    }

    const { data: ssoUser, error: ssoUserError } = await getSupabaseClient().auth.admin.createUser({
      email: targetEmail,
      password,
      email_confirm: true,
      app_metadata: {
        provider: identityProvider,
      },
      user_metadata: {
        first_name: 'SSO',
        last_name: 'Victim',
      },
    })
    if (ssoUserError || !ssoUser.user) {
      await pool.end()
      throw ssoUserError ?? new Error('Failed to create SSO user for profile poisoning regression test')
    }

    try {
      const { error: stripeError } = await getSupabaseClient().from('stripe_info').insert({
        customer_id: managedCustomerId,
        status: 'succeeded',
        product_id: 'prod_LQIregjtNduh4q',
        subscription_id: `sub_sso_profile_poison_${randomUUID()}`,
        trial_at: new Date(Date.now() + 15 * 24 * 60 * 60 * 1000).toISOString(),
        is_good_plan: true,
      })
      if (stripeError)
        throw stripeError

      const { error: orgError } = await getSupabaseClient().from('orgs').insert({
        id: managedOrgId,
        name: `SSO Profile Poison Org ${managedOrgId}`,
        management_email: `sso-profile-poison-${managedOrgId}@capgo.app`,
        created_by: USER_ID,
        customer_id: managedCustomerId,
      })
      if (orgError)
        throw orgError

      const { error: providerError } = await (getSupabaseClient().from as any)('sso_providers').insert({
        id: providerId,
        org_id: managedOrgId,
        domain,
        provider_id: externalProviderId,
        status: 'active',
        enforce_sso: false,
        dns_verification_token: `dns-${randomUUID()}`,
      })
      if (providerError)
        throw providerError

      const { error: poisonedPublicUserError } = await getSupabaseClient().from('users').upsert({
        id: attackerUser.user.id,
        email: targetEmail,
        first_name: 'Profile',
        last_name: 'Poison',
        country: null,
        enable_notifications: true,
        opt_for_newsletters: true,
      }, { onConflict: 'id' })
      if (poisonedPublicUserError)
        throw poisonedPublicUserError

      await pool.query(
        'update auth.identities set provider = $1, provider_id = $2, identity_data = jsonb_build_object($$sub$$, $2::text, $$email$$, $3::text, $$email_verified$$, true) where user_id = $4',
        [identityProvider, identityProviderId, targetEmail, ssoUser.user.id],
      )

      const ssoAuthHeaders = await getAuthHeadersForCredentials(targetEmail, password)
      const response = await fetchTestRequest(getEndpointUrl('/private/sso/provision-user'), {
        method: 'POST',
        headers: ssoAuthHeaders,
        body: JSON.stringify({}),
      })

      const responseBody = await response.json() as {
        success: boolean
        merged?: boolean
      }
      expect(response.status).toBe(200)
      expect(responseBody).toMatchObject({ success: true })
      expect(responseBody.merged).toBeUndefined()

      const { data: attackerMembership, error: attackerMembershipError } = await getSupabaseClient()
        .from('org_users')
        .select('id')
        .eq('org_id', managedOrgId)
        .eq('user_id', attackerUser.user.id)
        .maybeSingle()

      expect(attackerMembershipError).toBeNull()
      expect(attackerMembership).toBeNull()

      const { data: ssoMembership, error: ssoMembershipError } = await getSupabaseClient()
        .from('org_users')
        .select('org_id, user_id, rbac_role_name')
        .eq('org_id', managedOrgId)
        .eq('user_id', ssoUser.user.id)
        .maybeSingle()

      expect(ssoMembershipError).toBeNull()
      expect(ssoMembership).toMatchObject({
        org_id: managedOrgId,
        user_id: ssoUser.user.id,
        rbac_role_name: 'org_member',
      })

      const identitiesAfterProvision = await pool.query(
        'select provider, provider_id, user_id from auth.identities where provider = $1 and provider_id = $2',
        [identityProvider, identityProviderId],
      )

      expect(identitiesAfterProvision.rows).toEqual([
        {
          provider: identityProvider,
          provider_id: identityProviderId,
          user_id: ssoUser.user.id,
        },
      ])
    }
    finally {
      await Promise.allSettled([
        getSupabaseClient().auth.admin.deleteUser(ssoUser.user.id),
        getSupabaseClient().auth.admin.deleteUser(attackerUser.user.id),
        (getSupabaseClient().from as any)('sso_providers').delete().eq('id', providerId),
        getSupabaseClient().from('orgs').delete().eq('id', managedOrgId),
        getSupabaseClient().from('stripe_info').delete().eq('customer_id', managedCustomerId),
      ])
      await pool.end()
    }
  })

  it('rejects account merge when the authenticating SSO provider does not match the email domain provider', async () => {
    const managedOrgId = randomUUID()
    const managedCustomerId = `cus_sso_merge_mismatch_${randomUUID()}`
    const providerId = randomUUID()
    const externalProviderId = randomUUID()
    const attackerExternalProviderId = randomUUID()
    const domain = `${randomUUID()}.sso.test`
    const targetEmail = `merge-mismatch-user@${domain}`
    const tempSsoEmail = `temp-sso-mismatch-${randomUUID()}@${domain}`
    const password = 'testtest'
    const attackerIdentityProvider = `sso:${attackerExternalProviderId}`
    const attackerIdentityProviderId = `nameid-${randomUUID()}`
    const pool = new Pool({ connectionString: POSTGRES_URL })

    const { data: originalUser, error: originalUserError } = await getSupabaseClient().auth.admin.createUser({
      email: targetEmail,
      password,
      email_confirm: true,
      user_metadata: {
        first_name: 'Merge',
        last_name: 'MismatchOriginal',
      },
    })
    if (originalUserError || !originalUser.user) {
      await pool.end()
      throw originalUserError ?? new Error('Failed to create original password auth user for provider mismatch test')
    }

    const { data: duplicateUser, error: duplicateUserError } = await getSupabaseClient().auth.admin.createUser({
      email: tempSsoEmail,
      password,
      email_confirm: true,
      user_metadata: {
        first_name: 'Merge',
        last_name: 'MismatchDuplicate',
      },
    })
    if (duplicateUserError || !duplicateUser.user) {
      await pool.end()
      throw duplicateUserError ?? new Error('Failed to create duplicate auth user for provider mismatch test')
    }

    try {
      const { error: stripeError } = await getSupabaseClient().from('stripe_info').insert({
        customer_id: managedCustomerId,
        status: 'succeeded',
        product_id: 'prod_LQIregjtNduh4q',
        subscription_id: `sub_sso_merge_mismatch_${randomUUID()}`,
        trial_at: new Date(Date.now() + 15 * 24 * 60 * 60 * 1000).toISOString(),
        is_good_plan: true,
      })
      if (stripeError)
        throw stripeError

      await pool.query(
        `
          insert into public.orgs (id, name, management_email, created_by, customer_id)
          values ($1, $2, $3, $4, $5)
        `,
        [
          managedOrgId,
          `SSO Merge Mismatch Org ${managedOrgId}`,
          `sso-merge-mismatch-${managedOrgId}@capgo.app`,
          USER_ID,
          managedCustomerId,
        ],
      )

      const { error: providerError } = await (getSupabaseClient().from as any)('sso_providers').insert({
        id: providerId,
        org_id: managedOrgId,
        domain,
        provider_id: externalProviderId,
        status: 'active',
        enforce_sso: false,
        dns_verification_token: `dns-${randomUUID()}`,
      })
      if (providerError)
        throw providerError

      const { error: originalPublicUserError } = await getSupabaseClient().from('users').insert({
        id: originalUser.user.id,
        email: targetEmail,
        first_name: 'Merge',
        last_name: 'MismatchOriginal',
        country: null,
        enable_notifications: true,
        opt_for_newsletters: true,
      })
      if (originalPublicUserError)
        throw originalPublicUserError

      const duplicateAuthHeaders = await getAuthHeadersForCredentials(tempSsoEmail, password)

      await pool.query(
        `
          update auth.users
          set email = $1,
              email_confirmed_at = coalesce(email_confirmed_at, now()),
              is_sso_user = true,
              raw_app_meta_data = coalesce(raw_app_meta_data, '{}'::jsonb)
                || jsonb_build_object('provider', $2::text, 'providers', jsonb_build_array($2::text)),
              updated_at = now()
          where id = $3
        `,
        [targetEmail, attackerIdentityProvider, duplicateUser.user.id],
      )

      await pool.query(
        'update auth.identities set provider = $1, provider_id = $2, identity_data = jsonb_build_object($$sub$$, $2::text, $$email$$, $3::text, $$email_verified$$, true) where user_id = $4',
        [attackerIdentityProvider, attackerIdentityProviderId, targetEmail, duplicateUser.user.id],
      )

      const response = await fetchTestRequest(getEndpointUrl('/private/sso/provision-user'), {
        method: 'POST',
        headers: duplicateAuthHeaders,
        body: JSON.stringify({}),
      })

      expect(response.status).toBe(403)
      const responseBody = await response.json() as { error: string }
      expect(responseBody.error).toBe('provider_mismatch')

      const { data: duplicateAuthLookup } = await getSupabaseClient().auth.admin.getUserById(duplicateUser.user.id)
      expect(duplicateAuthLookup.user?.id).toBe(duplicateUser.user.id)

      const { data: mergedMembership, error: mergedMembershipError } = await getSupabaseClient()
        .from('org_users')
        .select('id')
        .eq('org_id', managedOrgId)
        .eq('user_id', originalUser.user.id)
        .maybeSingle()

      expect(mergedMembershipError).toBeNull()
      expect(mergedMembership).toBeNull()

      const identitiesAfterRejectedMerge = await pool.query(
        'select provider, user_id from auth.identities where provider = $1 and user_id in ($2, $3) order by user_id',
        [attackerIdentityProvider, originalUser.user.id, duplicateUser.user.id],
      )

      expect(identitiesAfterRejectedMerge.rows).toEqual([
        {
          provider: attackerIdentityProvider,
          user_id: duplicateUser.user.id,
        },
      ])
    }
    finally {
      await Promise.allSettled([
        getSupabaseClient().auth.admin.deleteUser(duplicateUser.user.id),
        getSupabaseClient().auth.admin.deleteUser(originalUser.user.id),
        (getSupabaseClient().from as any)('sso_providers').delete().eq('id', providerId),
        getSupabaseClient().from('orgs').delete().eq('id', managedOrgId),
        getSupabaseClient().from('stripe_info').delete().eq('customer_id', managedCustomerId),
      ])
      await pool.end()
    }
  })

  it('creates the public.users row before linking a first-time SSO user to the org', async () => {
    const managedOrgId = randomUUID()
    const managedCustomerId = `cus_sso_first_login_${randomUUID()}`
    const providerId = randomUUID()
    const externalProviderId = randomUUID()
    const domain = `${randomUUID()}.sso.test`
    const email = `first-login-user@${domain}`
    const password = 'testtest'
    const identityProvider = `sso:${externalProviderId}`
    const identityProviderId = `nameid-${randomUUID()}`
    const pool = new Pool({ connectionString: POSTGRES_URL })

    const { data: createdUser, error: createUserError } = await getSupabaseClient().auth.admin.createUser({
      email,
      password,
      email_confirm: true,
      app_metadata: {
        provider: identityProvider,
      },
      user_metadata: {
        first_name: 'First',
        last_name: 'Login',
      },
    })
    if (createUserError || !createdUser.user) {
      await pool.end()
      throw createUserError ?? new Error('Failed to create first-login SSO auth user')
    }

    try {
      const { error: stripeError } = await getSupabaseClient().from('stripe_info').insert({
        customer_id: managedCustomerId,
        status: 'succeeded',
        product_id: 'prod_LQIregjtNduh4q',
        subscription_id: `sub_sso_first_login_${randomUUID()}`,
        trial_at: new Date(Date.now() + 15 * 24 * 60 * 60 * 1000).toISOString(),
        is_good_plan: true,
      })
      if (stripeError)
        throw stripeError

      const { error: orgError } = await getSupabaseClient().from('orgs').insert({
        id: managedOrgId,
        name: `SSO First Login Org ${managedOrgId}`,
        management_email: `sso-first-login-${managedOrgId}@capgo.app`,
        created_by: USER_ID,
        customer_id: managedCustomerId,
      })
      if (orgError)
        throw orgError

      const { error: providerError } = await (getSupabaseClient().from as any)('sso_providers').insert({
        id: providerId,
        org_id: managedOrgId,
        domain,
        provider_id: externalProviderId,
        status: 'active',
        enforce_sso: false,
        dns_verification_token: `dns-${randomUUID()}`,
      })
      if (providerError)
        throw providerError

      await pool.query(
        'update auth.identities set provider = $1, provider_id = $2, identity_data = jsonb_build_object($$sub$$, $2::text, $$email$$, $3::text, $$email_verified$$, true) where user_id = $4',
        [identityProvider, identityProviderId, email, createdUser.user.id],
      )

      const ssoAuthHeaders = await getAuthHeadersForCredentials(email, password)
      const capgo = getSupabaseClient()
      const { data: existingPublicUser, error: existingPublicUserError } = await capgo
        .from('users')
        .select('id')
        .eq('id', createdUser.user.id)
        .maybeSingle()

      expect(existingPublicUserError).toBeNull()

      if (existingPublicUser) {
        const { error: deletePublicUserError } = await capgo
          .from('users')
          .delete()
          .eq('id', createdUser.user.id)

        expect(deletePublicUserError).toBeNull()
      }

      const { data: missingPublicUser, error: missingPublicUserError } = await capgo
        .from('users')
        .select('id')
        .eq('id', createdUser.user.id)
        .maybeSingle()

      expect(missingPublicUserError).toBeNull()
      expect(missingPublicUser).toBeNull()

      const response = await fetchTestRequest(getEndpointUrl('/private/sso/provision-user'), {
        method: 'POST',
        headers: ssoAuthHeaders,
        body: JSON.stringify({}),
      })

      const responseBody = await response.json() as {
        success: boolean
      }
      expect(response.status).toBe(200)
      expect(responseBody).toMatchObject({ success: true })

      const { data: publicUser, error: publicUserError } = await getSupabaseClient()
        .from('users')
        .select('id, email, first_name, last_name')
        .eq('id', createdUser.user.id)
        .single()

      expect(publicUserError).toBeNull()
      expect(publicUser).toMatchObject({
        id: createdUser.user.id,
        email,
        first_name: 'First',
        last_name: 'Login',
      })

      const { data: membership, error: membershipError } = await getSupabaseClient()
        .from('org_users')
        .select('id, org_id, user_id, rbac_role_name')
        .eq('org_id', managedOrgId)
        .eq('user_id', createdUser.user.id)
        .maybeSingle()

      expect(membershipError).toBeNull()
      expect(membership).toMatchObject({
        org_id: managedOrgId,
        user_id: createdUser.user.id,
        rbac_role_name: 'org_member',
      })
    }
    finally {
      await Promise.allSettled([
        getSupabaseClient().auth.admin.deleteUser(createdUser.user.id),
        (getSupabaseClient().from as any)('sso_providers').delete().eq('id', providerId),
        getSupabaseClient().from('orgs').delete().eq('id', managedOrgId),
        getSupabaseClient().from('stripe_info').delete().eq('customer_id', managedCustomerId),
      ])
      await pool.end()
    }
  })
})

describe('sSO role mapping', () => {
  it('re-evaluates role and groups from the SAML attribute on every login, down to no access', async () => {
    const managedOrgId = randomUUID()
    const managedCustomerId = `cus_sso_role_mapping_${randomUUID()}`
    const providerId = randomUUID()
    const externalProviderId = randomUUID()
    const groupId = randomUUID()
    const appUuid = randomUUID()
    const domain = `${randomUUID()}.sso.test`
    const email = `role-mapping-${randomUUID()}@${domain}`
    const password = 'testtest'
    const identityProvider = `sso:${externalProviderId}`
    const pool = new Pool({ connectionString: POSTGRES_URL })

    const { data: createdUser, error: createUserError } = await getSupabaseClient().auth.admin.createUser({
      email,
      password,
      email_confirm: true,
    })
    if (createUserError || !createdUser.user) {
      await pool.end()
      throw createUserError ?? new Error('Failed to create SSO auth user for role mapping test')
    }
    const userId = createdUser.user.id

    const setClaims = (values: string[]) => pool.query(
      `update auth.identities
       set provider = $1,
           provider_id = $2,
           identity_data = jsonb_build_object('sub', $2::text, 'email', $3::text, 'custom_claims', jsonb_build_object($6::text, $4::jsonb))
       where user_id = $5`,
      [identityProvider, `nameid-${userId}`, email, JSON.stringify(values), userId, ssoAttributeClaimKey('groups')],
    )
    const orgRole = async () => (await pool.query<{ name: string }>(
      `select r.name from public.role_bindings rb join public.roles r on r.id = rb.role_id
       where rb.principal_id = $1 and rb.org_id = $2 and rb.scope_type = public.rbac_scope_org()`,
      [userId, managedOrgId],
    )).rows.map(row => row.name)
    const appRole = async () => (await pool.query<{ name: string }>(
      `select r.name from public.role_bindings rb join public.roles r on r.id = rb.role_id
       where rb.principal_id = $1 and rb.app_id = $2 and rb.scope_type = public.rbac_scope_app()`,
      [userId, appUuid],
    )).rows.map(row => row.name)
    const inGroup = async () => ((await pool.query('select 1 from public.group_members where group_id = $1 and user_id = $2', [groupId, userId])).rowCount ?? 0) > 0

    try {
      const ssoAuthHeaders = await getAuthHeadersForCredentials(email, password)
      const provision = () => fetchTestRequest(getEndpointUrl('/private/sso/provision-user'), {
        method: 'POST',
        headers: ssoAuthHeaders,
        body: JSON.stringify({}),
      })

      const { error: stripeError } = await getSupabaseClient().from('stripe_info').insert({
        customer_id: managedCustomerId,
        status: 'succeeded',
        product_id: ENTERPRISE_PRODUCT_ID,
        subscription_id: `sub_sso_role_mapping_${randomUUID()}`,
        trial_at: new Date(Date.now() + 15 * 24 * 60 * 60 * 1000).toISOString(),
        is_good_plan: true,
      })
      if (stripeError)
        throw stripeError
      const { error: orgError } = await getSupabaseClient().from('orgs').insert({
        id: managedOrgId,
        name: `SSO Role Mapping Org ${managedOrgId}`,
        management_email: `sso-role-mapping-${managedOrgId}@capgo.app`,
        created_by: USER_ID,
        customer_id: managedCustomerId,
      })
      if (orgError)
        throw orgError
      const { error: orgUserError } = await getSupabaseClient().from('org_users').insert({
        org_id: managedOrgId,
        user_id: USER_ID,
        rbac_role_name: 'org_super_admin' as const,
      })
      if (orgUserError)
        throw orgUserError
      await pool.query('insert into public.groups (id, org_id, name) values ($1, $2, $3)', [groupId, managedOrgId, 'SSO admins'])
      const { error: appError } = await getSupabaseClient().from('apps').insert({
        id: appUuid,
        owner_org: managedOrgId,
        name: 'SSO role mapping app',
        app_id: `com.test.sso.rolemapping.${randomUUID().slice(0, 8)}`,
        icon_url: 'https://example.com/icon.png',
      })
      if (appError)
        throw appError
      const { error: providerError } = await (getSupabaseClient().from as any)('sso_providers').insert({
        id: providerId,
        org_id: managedOrgId,
        domain,
        status: 'active',
        enforce_sso: false,
        dns_verification_token: `dns-${randomUUID()}`,
      })
      if (providerError)
        throw providerError

      // Configure the mapping through the API (no Supabase Auth provider bound,
      // so no Management API call).
      const patchMapping = (roleMapping: unknown) => fetchTestRequest(getEndpointUrl(`/private/sso/providers/${providerId}`), {
        method: 'PATCH',
        headers: authHeaders,
        body: JSON.stringify({ role_mapping: roleMapping }),
      })
      const foreignGroupResponse = await patchMapping({ rules: [{ attribute: 'groups', value: 'x', org_role: 'org_admin', group_id: randomUUID() }], default_role: null })
      expect(foreignGroupResponse.status).toBe(400)
      const foreignAppResponse = await patchMapping({ rules: [{ attribute: 'groups', value: 'x', apps: [{ app_id: randomUUID(), role: 'app_admin' }] }], default_role: null })
      expect(foreignAppResponse.status).toBe(400)
      const mappingResponse = await patchMapping({
        rules: [
          { attribute: 'groups', value: 'capgo-admins', org_role: 'org_admin', group_id: groupId },
          { attribute: 'groups', value: 'capgo-devs', org_role: 'org_member', apps: [{ app_id: appUuid, role: 'app_developer' }] },
        ],
        default_role: null,
      })
      expect(mappingResponse.status).toBe(200)

      // Bind the provider only now: the PATCH above must not call Supabase Auth.
      await pool.query('update public.sso_providers set provider_id = $1 where id = $2', [externalProviderId, providerId])
      const { error: providerMetadataError } = await getSupabaseClient().auth.admin.updateUserById(userId, {
        app_metadata: { provider: identityProvider },
      })
      if (providerMetadataError)
        throw providerMetadataError

      await setClaims(['capgo-admins'])
      expect((await provision()).status).toBe(200)
      expect(await orgRole()).toEqual(['org_admin'])
      expect(await inGroup()).toBe(true)

      await setClaims(['capgo-devs'])
      expect((await provision()).status).toBe(200)
      expect(await orgRole()).toEqual(['org_member'])
      expect(await appRole()).toEqual(['app_developer'])
      expect(await inGroup()).toBe(false)

      // The console locks what the mapping rewrites on login: the SSO member,
      // the mapped app and the mapped group. The org owner (no SSO identity)
      // stays editable.
      const managedResponse = await fetchTestRequest(getEndpointUrl(`/private/sso/providers/${managedOrgId}/managed`), { headers: authHeaders })
      expect(managedResponse.status).toBe(200)
      expect(await managedResponse.json()).toEqual({ users: { [userId]: { app_ids: [appUuid], group_ids: [groupId] } } })

      // Removing the app from the mapping revokes the SSO-granted binding right
      // away, since the app is no longer re-evaluated on login. The provider is
      // detached from Supabase Auth while saving (no Management API locally).
      await pool.query('update public.sso_providers set provider_id = null where id = $1', [providerId])
      const withoutApp = await patchMapping({
        rules: [
          { attribute: 'groups', value: 'capgo-admins', org_role: 'org_admin', group_id: groupId },
          { attribute: 'groups', value: 'capgo-devs', org_role: 'org_member' },
        ],
        default_role: null,
      })
      expect(withoutApp.status).toBe(200)
      expect(await appRole()).toEqual([])

      await patchMapping({
        rules: [
          { attribute: 'groups', value: 'capgo-admins', org_role: 'org_admin', group_id: groupId },
          { attribute: 'groups', value: 'capgo-devs', org_role: 'org_member', apps: [{ app_id: appUuid, role: 'app_developer' }] },
        ],
        default_role: null,
      })
      await pool.query('update public.sso_providers set provider_id = $1 where id = $2', [externalProviderId, providerId])
      expect((await provision()).status).toBe(200)
      expect(await appRole()).toEqual(['app_developer'])

      await setClaims(['capgo-admins'])
      expect((await provision()).status).toBe(200)
      expect(await appRole()).toEqual([])

      // A group the mapping does not manage must not keep access alive either.
      const unmappedGroupId = randomUUID()
      await pool.query('insert into public.groups (id, org_id, name) values ($1, $2, $3)', [unmappedGroupId, managedOrgId, 'Unmapped'])
      await pool.query('insert into public.group_members (group_id, user_id, added_by) values ($1, $2, $3)', [unmappedGroupId, userId, USER_ID])

      await setClaims(['someone-else'])
      const denied = await provision()
      expect(denied.status).toBe(403)
      expect((await denied.json() as { error: string }).error).toBe('sso_no_access')
      expect(await orgRole()).toEqual([])
      expect(await appRole()).toEqual([])
      const unmappedMembership = await pool.query('select 1 from public.group_members where group_id = $1 and user_id = $2', [unmappedGroupId, userId])
      expect(unmappedMembership.rowCount).toBe(0)
      const membership = await pool.query('select 1 from public.org_users where org_id = $1 and user_id = $2', [managedOrgId, userId])
      expect(membership.rowCount).toBe(0)
    }
    finally {
      await Promise.allSettled([
        getSupabaseClient().auth.admin.deleteUser(userId),
        (getSupabaseClient().from as any)('sso_providers').delete().eq('id', providerId),
        getSupabaseClient().from('apps').delete().eq('id', appUuid),
        getSupabaseClient().from('orgs').delete().eq('id', managedOrgId),
        getSupabaseClient().from('stripe_info').delete().eq('customer_id', managedCustomerId),
        pool.end(),
      ])
    }
  })

  it('keeps the app role granted by the new owner when the former org mapping still lists a transferred app', async () => {
    const formerOrgId = randomUUID()
    const newOrgId = SSO_TEST_ORG_ID
    const customerId = `cus_sso_transferred_app_${randomUUID()}`
    const providerId = randomUUID()
    const externalProviderId = randomUUID()
    const appUuid = randomUUID()
    const appId = `com.test.sso.transferred.${randomUUID().slice(0, 8)}`
    const domain = `${randomUUID()}.sso.test`
    const email = `transferred-app-${randomUUID()}@${domain}`
    const password = 'testtest'
    const identityProvider = `sso:${externalProviderId}`
    const pool = new Pool({ connectionString: POSTGRES_URL })
    let userId: string | undefined

    const setClaims = (values: string[]) => pool.query(
      `update auth.identities
       set provider = $1,
           provider_id = $2,
           identity_data = jsonb_build_object('sub', $2::text, 'email', $3::text, 'custom_claims', jsonb_build_object($6::text, $4::jsonb))
       where user_id = $5`,
      [identityProvider, `nameid-${userId}`, email, JSON.stringify(values), userId, ssoAttributeClaimKey('groups')],
    )
    const appBindings = async () => (await pool.query<{ org_id: string, name: string }>(
      `select rb.org_id, r.name from public.role_bindings rb join public.roles r on r.id = rb.role_id
       where rb.principal_id = $1 and rb.app_id = $2 and rb.scope_type = public.rbac_scope_app()`,
      [userId, appUuid],
    )).rows

    try {
      const { data: createdUser, error: createUserError } = await getSupabaseClient().auth.admin.createUser({
        email,
        password,
        email_confirm: true,
      })
      if (createUserError || !createdUser.user)
        throw createUserError ?? new Error('Failed to create SSO auth user for transferred app test')
      userId = createdUser.user.id

      const ssoAuthHeaders = await getAuthHeadersForCredentials(email, password)
      const provision = () => fetchTestRequest(getEndpointUrl('/private/sso/provision-user'), {
        method: 'POST',
        headers: ssoAuthHeaders,
        body: JSON.stringify({}),
      })

      const { error: stripeError } = await getSupabaseClient().from('stripe_info').insert({
        customer_id: customerId,
        status: 'succeeded',
        product_id: ENTERPRISE_PRODUCT_ID,
        subscription_id: `sub_sso_transferred_app_${randomUUID()}`,
        trial_at: new Date(Date.now() + 15 * 24 * 60 * 60 * 1000).toISOString(),
        is_good_plan: true,
      })
      if (stripeError)
        throw stripeError
      const { error: orgError } = await getSupabaseClient().from('orgs').insert({
        id: formerOrgId,
        name: `SSO Transferred App Org ${formerOrgId}`,
        management_email: `sso-transferred-app-${formerOrgId}@capgo.app`,
        created_by: USER_ID,
        customer_id: customerId,
      })
      if (orgError)
        throw orgError
      const { error: orgUserError } = await getSupabaseClient().from('org_users').insert({
        org_id: formerOrgId,
        user_id: USER_ID,
        rbac_role_name: 'org_super_admin' as const,
      })
      if (orgUserError)
        throw orgUserError
      const { error: appError } = await getSupabaseClient().from('apps').insert({
        id: appUuid,
        owner_org: formerOrgId,
        name: 'SSO transferred app',
        app_id: appId,
        icon_url: 'https://example.com/icon.png',
      })
      if (appError)
        throw appError
      const { error: providerError } = await (getSupabaseClient().from as any)('sso_providers').insert({
        id: providerId,
        org_id: formerOrgId,
        domain,
        provider_id: externalProviderId,
        status: 'active',
        enforce_sso: false,
        dns_verification_token: `dns-${randomUUID()}`,
        role_mapping: {
          rules: [
            { attribute: 'groups', value: 'capgo-devs', org_role: 'org_member', apps: [{ app_id: appUuid, role: 'app_developer' }] },
            { attribute: 'groups', value: 'capgo-staff', org_role: 'org_member' },
          ],
          default_role: null,
        },
      })
      if (providerError)
        throw providerError
      const { error: providerMetadataError } = await getSupabaseClient().auth.admin.updateUserById(userId, {
        app_metadata: { provider: identityProvider },
      })
      if (providerMetadataError)
        throw providerMetadataError

      // The mapping covers the app while the former org owns it.
      await setClaims(['capgo-devs'])
      expect((await provision()).status).toBe(200)
      expect(await appBindings()).toEqual([{ org_id: formerOrgId, name: 'app_developer' }])

      const transfer = await fetchTestRequest(getEndpointUrl('/private/console/query'), {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({ kind: 'rpc', name: 'transfer_app', args: [{ p_app_id: appId, p_new_org_id: newOrgId }], operations: [] }),
      })
      expect(await transfer.json()).toMatchObject({ error: null })
      expect(await appBindings()).toEqual([])

      const { error: newOrgUserError } = await getSupabaseClient().from('org_users').insert({
        org_id: newOrgId,
        user_id: userId,
        rbac_role_name: 'org_member' as const,
      })
      if (newOrgUserError)
        throw newOrgUserError
      await pool.query(
        `insert into public.role_bindings (principal_type, principal_id, role_id, scope_type, org_id, app_id, granted_by, reason, is_direct)
         select public.rbac_principal_user(), $1, r.id, r.scope_type, $2, $3, $4, 'Granted by the new owner', true
         from public.roles r where r.name = 'app_reader' and r.scope_type = public.rbac_scope_app()`,
        [userId, newOrgId, appUuid, USER_ID],
      )

      // The former org's mapping gives another role, then no role, on the app.
      for (const group of ['capgo-devs', 'capgo-staff']) {
        await setClaims([group])
        expect((await provision()).status).toBe(200)
        expect(await appBindings()).toEqual([{ org_id: newOrgId, name: 'app_reader' }])
      }
    }
    finally {
      await Promise.allSettled([
        userId && getSupabaseClient().auth.admin.deleteUser(userId),
        (getSupabaseClient().from as any)('sso_providers').delete().eq('id', providerId),
        getSupabaseClient().from('apps').delete().eq('id', appUuid),
        getSupabaseClient().from('orgs').delete().eq('id', formerOrgId),
        getSupabaseClient().from('stripe_info').delete().eq('customer_id', customerId),
        pool.end(),
      ])
    }
  })
})

describe('sSO provider shared with another org', () => {
  it('provisions linked orgs through their own role mapping only', async () => {
    // The owner org sorts last: provisioning handles it first but must lock it last.
    const [linkedOrgId, ownerOrgId] = [randomUUID(), randomUUID()].sort() as [string, string]
    const foreignOrgId = randomUUID()
    const ownerCustomerId = `cus_sso_link_owner_${randomUUID()}`
    const linkedCustomerId = `cus_sso_link_linked_${randomUUID()}`
    const providerId = randomUUID()
    const externalProviderId = randomUUID()
    const linkedAppUuid = randomUUID()
    const ownerAppUuid = randomUUID()
    const domain = `${randomUUID()}.sso.test`
    const email = `shared-provider-${randomUUID()}@${domain}`
    const password = 'testtest'
    const identityProvider = `sso:${externalProviderId}`
    const pool = new Pool({ connectionString: POSTGRES_URL })

    const { data: createdUser, error: createUserError } = await getSupabaseClient().auth.admin.createUser({ email, password, email_confirm: true })
    if (createUserError || !createdUser.user) {
      await pool.end()
      throw createUserError ?? new Error('Failed to create SSO auth user for shared provider test')
    }
    const userId = createdUser.user.id

    const setClaims = (values: string[]) => pool.query(
      `update auth.identities
       set provider = $1,
           provider_id = $2,
           identity_data = jsonb_build_object('sub', $2::text, 'email', $3::text, 'custom_claims', jsonb_build_object($6::text, $4::jsonb))
       where user_id = $5`,
      [identityProvider, `nameid-${userId}`, email, JSON.stringify(values), userId, ssoAttributeClaimKey('groups')],
    )
    const orgRole = async (orgId: string) => (await pool.query<{ name: string }>(
      `select r.name from public.role_bindings rb join public.roles r on r.id = rb.role_id
       where rb.principal_id = $1 and rb.org_id = $2 and rb.scope_type = public.rbac_scope_org()`,
      [userId, orgId],
    )).rows.map(row => row.name)
    const appRole = async () => (await pool.query<{ name: string }>(
      `select r.name from public.role_bindings rb join public.roles r on r.id = rb.role_id
       where rb.principal_id = $1 and rb.app_id = $2 and rb.scope_type = public.rbac_scope_app()`,
      [userId, linkedAppUuid],
    )).rows.map(row => row.name)
    const bindProvider = (bound: boolean) => pool.query('update public.sso_providers set provider_id = $1 where id = $2', [bound ? externalProviderId : null, providerId])
    const api = (path: string, method: string, body?: unknown, headers = authHeaders) => fetchTestRequest(getEndpointUrl(`/private/sso/providers${path}`), {
      method,
      headers,
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    })
    // Super admin of a single org: USER_ID is super admin of both.
    const adminIds: string[] = []
    const createSuperAdmin = async (orgId: string) => {
      const adminEmail = `sso-shared-admin-${randomUUID()}@capgo.app`
      const { data: created, error } = await getSupabaseClient().auth.admin.createUser({ email: adminEmail, password, email_confirm: true })
      if (error || !created.user)
        throw error ?? new Error('Failed to create super admin for shared provider test')
      adminIds.push(created.user.id)
      await getSupabaseClient().from('users').upsert({ id: created.user.id, email: adminEmail })
      const { error: memberError } = await getSupabaseClient().from('org_users').insert({ org_id: orgId, user_id: created.user.id, rbac_role_name: 'org_super_admin' as const })
      if (memberError)
        throw memberError
      await pool.query(
        `insert into public.role_bindings (principal_type, principal_id, role_id, scope_type, org_id, granted_by)
         select public.rbac_principal_user(), $1, r.id, public.rbac_scope_org(), $2, $3 from public.roles r
         where r.name = 'org_super_admin'
           and not exists (select 1 from public.role_bindings rb where rb.principal_id = $1 and rb.org_id = $2 and rb.scope_type = public.rbac_scope_org())`,
        [created.user.id, orgId, USER_ID],
      )
      return getAuthHeadersForCredentials(adminEmail, password)
    }

    try {
      for (const [customerId, orgId] of [[ownerCustomerId, ownerOrgId], [linkedCustomerId, linkedOrgId]]) {
        const { error: stripeError } = await getSupabaseClient().from('stripe_info').insert({
          customer_id: customerId,
          status: 'succeeded',
          product_id: ENTERPRISE_PRODUCT_ID,
          subscription_id: `sub_sso_link_${randomUUID()}`,
          trial_at: new Date(Date.now() + 15 * 24 * 60 * 60 * 1000).toISOString(),
          is_good_plan: true,
        })
        if (stripeError)
          throw stripeError
        const { error: orgError } = await getSupabaseClient().from('orgs').insert({
          id: orgId,
          name: `SSO Shared Provider Org ${orgId}`,
          management_email: `sso-shared-${orgId}@capgo.app`,
          created_by: USER_ID,
          customer_id: customerId,
        })
        if (orgError)
          throw orgError
        const { error: orgUserError } = await getSupabaseClient().from('org_users').insert({ org_id: orgId, user_id: USER_ID, rbac_role_name: 'org_super_admin' as const })
        if (orgUserError)
          throw orgUserError
      }
      // The caller is not a member of this one.
      const { error: foreignOrgError } = await getSupabaseClient().from('orgs').insert({
        id: foreignOrgId,
        name: `SSO Shared Provider Foreign Org ${foreignOrgId}`,
        management_email: `sso-shared-foreign-${foreignOrgId}@capgo.app`,
        created_by: USER_ID,
      })
      if (foreignOrgError)
        throw foreignOrgError
      await pool.query('delete from public.org_users where org_id = $1', [foreignOrgId])
      await pool.query('delete from public.role_bindings where org_id = $1', [foreignOrgId])

      for (const [appUuid, orgId] of [[linkedAppUuid, linkedOrgId], [ownerAppUuid, ownerOrgId]]) {
        const { error: appError } = await getSupabaseClient().from('apps').insert({
          id: appUuid,
          owner_org: orgId,
          name: 'SSO shared provider app',
          app_id: `com.test.sso.shared.${randomUUID().slice(0, 8)}`,
          icon_url: 'https://example.com/icon.png',
        })
        if (appError)
          throw appError
      }
      const { error: providerError } = await (getSupabaseClient().from as any)('sso_providers').insert({
        id: providerId,
        org_id: ownerOrgId,
        domain,
        status: 'active',
        enforce_sso: false,
        dns_verification_token: `dns-${randomUUID()}`,
      })
      if (providerError)
        throw providerError

      // Sharing needs super admin rights on both orgs.
      const notSuperAdmin = await api(`/${providerId}/links`, 'POST', { org_id: foreignOrgId })
      expect(notSuperAdmin.status).toBe(403)
      expect((await notSuperAdmin.json() as { error: string }).error).toBe('link_requires_super_admin')
      expect((await api(`/${providerId}/links`, 'POST', { org_id: ownerOrgId })).status).toBe(400)
      expect((await api(`/${providerId}/links`, 'POST', { org_id: linkedOrgId })).status).toBe(200)
      expect((await api(`/${providerId}/links`, 'POST', { org_id: linkedOrgId })).status).toBe(409)

      const ownerAdminHeaders = await createSuperAdmin(ownerOrgId)
      const linkedAdminHeaders = await createSuperAdmin(linkedOrgId)
      // Neither side alone can share the provider.
      for (const headers of [ownerAdminHeaders, linkedAdminHeaders]) {
        const response = await api(`/${providerId}/links`, 'POST', { org_id: linkedOrgId }, headers)
        expect(response.status).toBe(403)
        expect((await response.json() as { error: string }).error).toBe('link_requires_super_admin')
      }

      const ownerLinks = await (await api(`/${ownerOrgId}/links`, 'GET')).json() as { shared: Array<{ provider_id: string, org_id: string }>, linked: unknown[] }
      expect(ownerLinks.shared).toEqual([expect.objectContaining({ provider_id: providerId, org_id: linkedOrgId })])
      expect(ownerLinks.linked).toEqual([])
      const linkedLinks = await (await api(`/${linkedOrgId}/links`, 'GET')).json() as { shared: unknown[], linked: Array<{ provider_id: string, domain: string, owner_org_id: string }> }
      expect(linkedLinks.linked).toEqual([expect.objectContaining({ provider_id: providerId, domain, owner_org_id: ownerOrgId })])

      expect((await api(`/${providerId}`, 'PATCH', {
        role_mapping: { rules: [{ attribute: 'groups', value: 'owner-team', org_role: 'org_member' }], default_role: null },
      })).status).toBe(200)

      const { error: providerMetadataError } = await getSupabaseClient().auth.admin.updateUserById(userId, { app_metadata: { provider: identityProvider } })
      if (providerMetadataError)
        throw providerMetadataError
      const ssoAuthHeaders = await getAuthHeadersForCredentials(email, password)
      const provision = () => fetchTestRequest(getEndpointUrl('/private/sso/provision-user'), {
        method: 'POST',
        headers: ssoAuthHeaders,
        body: JSON.stringify({}),
      })

      // A link without a mapping grants nothing.
      await setClaims(['linked-team'])
      await bindProvider(true)
      expect((await provision()).status).toBe(403)
      expect(await orgRole(linkedOrgId)).toEqual([])
      await bindProvider(false)

      // The linked org's mapping belongs to the linked org's super admins, and
      // may only target the linked org's apps.
      const linkedMapping = { rules: [{ attribute: 'groups', value: 'linked-team', org_role: 'org_member', apps: [{ app_id: linkedAppUuid, role: 'app_admin' }] }], default_role: null }
      expect((await api(`/${providerId}/links/${linkedOrgId}`, 'PUT', { role_mapping: linkedMapping }, ownerAdminHeaders)).status).toBe(403)
      expect((await api(`/${providerId}/links/${linkedOrgId}`, 'PUT', {
        role_mapping: { rules: [{ attribute: 'groups', value: 'linked-team', org_role: 'org_member', apps: [{ app_id: ownerAppUuid, role: 'app_admin' }] }], default_role: null },
      }, linkedAdminHeaders)).status).toBe(400)
      expect((await api(`/${providerId}/links/${linkedOrgId}`, 'PUT', { role_mapping: linkedMapping }, linkedAdminHeaders)).status).toBe(200)
      await bindProvider(true)

      expect((await provision()).status).toBe(200)
      expect(await orgRole(linkedOrgId)).toEqual(['org_member'])
      expect(await appRole()).toEqual(['app_admin'])
      expect(await orgRole(ownerOrgId)).toEqual([])

      // While a login waits for the linked org's lock, it must not hold the owner org's.
      await setClaims(['owner-team', 'linked-team'])
      const holder = await pool.connect()
      try {
        await holder.query('begin')
        const { rows: [{ pid }] } = await holder.query<{ pid: number }>('select pg_backend_pid() as pid, public.lock_rbac_orgs($1::uuid)', [linkedOrgId])
        const login = provision()
        await vi.waitFor(async () => {
          const { rows } = await pool.query('select 1 from pg_stat_activity where $1::int = any(pg_blocking_pids(pid))', [pid])
          expect(rows).not.toHaveLength(0)
        }, { timeout: 10_000, interval: 50 })
        const { rows: [ownerLock] } = await holder.query<{ free: boolean }>('select pg_try_advisory_xact_lock(hashtext($1)) as free', [ownerOrgId])
        await holder.query('rollback')
        expect((await login).status).toBe(200)
        expect(ownerLock?.free).toBe(true)
      }
      finally {
        await holder.query('rollback')
        holder.release()
      }
      expect(await orgRole(ownerOrgId)).toEqual(['org_member'])
      expect(await orgRole(linkedOrgId)).toEqual(['org_member'])

      // A login that revokes access waits for the user's API-key principals before it holds an org.
      const keyRbacId = randomUUID()
      await pool.query('INSERT INTO public.apikeys (user_id, key, name, rbac_id) VALUES ($1, $2, $3, $4)', [userId, randomUUID(), 'sso lock order', keyRbacId])
      await pool.query(
        `INSERT INTO public.role_bindings (principal_type, principal_id, role_id, scope_type, org_id, granted_by, reason, is_direct)
         SELECT 'apikey', $1::uuid, id, 'org', $2::uuid, $3::uuid, 'sso lock order', true FROM public.roles WHERE name = 'org_member'`,
        [keyRbacId, linkedOrgId, userId],
      )
      await setClaims(['owner-team'])
      const keyHolder = await pool.connect()
      try {
        await keyHolder.query('begin')
        const { rows: [{ pid }] } = await keyHolder.query<{ pid: number }>('select pg_backend_pid() as pid, public.lock_rbac_apikey_principal($1::uuid)', [keyRbacId])
        const login = provision()
        await vi.waitFor(async () => {
          const { rows } = await pool.query('select 1 from pg_stat_activity where $1::int = any(pg_blocking_pids(pid))', [pid])
          expect(rows).not.toHaveLength(0)
        }, { timeout: 10_000, interval: 50 })
        const { rows: [linkedLock] } = await keyHolder.query<{ free: boolean }>('select pg_try_advisory_xact_lock(hashtext($1)) as free', [linkedOrgId])
        await keyHolder.query('rollback')
        expect((await login).status).toBe(200)
        expect(linkedLock?.free).toBe(true)
      }
      finally {
        await keyHolder.query('rollback')
        keyHolder.release()
      }
      expect(await orgRole(ownerOrgId)).toEqual(['org_member'])
      expect(await orgRole(linkedOrgId)).toEqual([])
      expect((await pool.query('select 1 from public.role_bindings where principal_id = $1', [keyRbacId])).rows).toEqual([])
      expect(await appRole()).toEqual([])

      await setClaims(['nobody'])
      const denied = await provision()
      expect(denied.status).toBe(403)
      expect((await denied.json() as { error: string }).error).toBe('sso_no_access')
      expect(await orgRole(ownerOrgId)).toEqual([])

      // Once unlinked, SSO logins no longer touch the linked org: access it
      // granted stays as it is.
      await setClaims(['linked-team'])
      expect((await provision()).status).toBe(200)
      expect(await orgRole(linkedOrgId)).toEqual(['org_member'])
      expect((await api(`/${providerId}/links/${linkedOrgId}`, 'DELETE', undefined, linkedAdminHeaders)).status).toBe(200)
      expect((await api(`/${providerId}/links/${linkedOrgId}`, 'DELETE')).status).toBe(404)
      await setClaims(['nobody'])
      expect((await provision()).status).toBe(403)
      expect(await orgRole(linkedOrgId)).toEqual(['org_member'])
      expect(await appRole()).toEqual(['app_admin'])
    }
    finally {
      await Promise.allSettled([
        getSupabaseClient().auth.admin.deleteUser(userId),
        ...adminIds.map(adminId => getSupabaseClient().auth.admin.deleteUser(adminId)),
        (getSupabaseClient().from as any)('sso_providers').delete().eq('id', providerId),
        getSupabaseClient().from('apps').delete().in('id', [linkedAppUuid, ownerAppUuid]),
        getSupabaseClient().from('orgs').delete().in('id', [ownerOrgId, linkedOrgId, foreignOrgId]),
        getSupabaseClient().from('stripe_info').delete().in('customer_id', [ownerCustomerId, linkedCustomerId]),
        pool.end(),
      ])
    }
  })
})

describe('sSO role mapping rank guard', () => {
  it('only lets org super admins change the role mapping', async () => {
    const providerId = randomUUID()
    const email = `mapping-org-admin-${randomUUID()}@capgo.app`
    const password = 'testtest'
    const pool = new Pool({ connectionString: POSTGRES_URL })
    const { data: created, error: createError } = await getSupabaseClient().auth.admin.createUser({ email, password, email_confirm: true })
    if (createError || !created.user) {
      await pool.end()
      throw createError ?? new Error('Failed to create org admin for rank guard test')
    }
    const adminId = created.user.id

    try {
      await getSupabaseClient().from('users').upsert({ id: adminId, email })
      const { error: memberError } = await getSupabaseClient().from('org_users').insert({ org_id: SSO_TEST_ORG_ID, user_id: adminId, rbac_role_name: 'org_admin' as const })
      if (memberError)
        throw memberError
      await pool.query(
        `insert into public.role_bindings (principal_type, principal_id, role_id, scope_type, org_id, granted_by)
         select public.rbac_principal_user(), $1, r.id, public.rbac_scope_org(), $2, $3 from public.roles r where r.name = 'org_admin'`,
        [adminId, SSO_TEST_ORG_ID, USER_ID],
      )
      const { error: providerError } = await (getSupabaseClient().from as any)('sso_providers').insert({
        id: providerId,
        org_id: SSO_TEST_ORG_ID,
        domain: `${randomUUID()}.sso.test`,
        status: 'active',
        enforce_sso: false,
        dns_verification_token: `dns-${randomUUID()}`,
      })
      if (providerError)
        throw providerError

      const orgAdminHeaders = await getAuthHeadersForCredentials(email, password)
      const patchMapping = (roleMapping: unknown) => fetchTestRequest(getEndpointUrl(`/private/sso/providers/${providerId}`), {
        method: 'PATCH',
        headers: orgAdminHeaders,
        body: JSON.stringify({ role_mapping: roleMapping }),
      })

      // An org_admin can neither grant a higher role nor demote super admins
      // through a mapping, whatever it contains.
      for (const roleMapping of [{ rules: [], default_role: 'org_super_admin' }, { rules: [], default_role: 'org_member' }, null]) {
        const response = await patchMapping(roleMapping)
        expect(response.status).toBe(403)
        expect((await response.json() as { error: string }).error).toBe('role_mapping_requires_super_admin')
      }

      const asSuperAdmin = await fetchTestRequest(getEndpointUrl(`/private/sso/providers/${providerId}`), {
        method: 'PATCH',
        headers: authHeaders,
        body: JSON.stringify({ role_mapping: { rules: [], default_role: 'org_member' } }),
      })
      expect(asSuperAdmin.status).toBe(200)
    }
    finally {
      await Promise.allSettled([
        (getSupabaseClient().from as any)('sso_providers').delete().eq('id', providerId),
        getSupabaseClient().from('role_bindings').delete().eq('principal_id', adminId),
        getSupabaseClient().from('org_users').delete().eq('user_id', adminId),
        getSupabaseClient().auth.admin.deleteUser(adminId),
        pool.end(),
      ])
    }
  })
})

describe('[GET] /private/sso/providers/:orgId', () => {
  it('should return empty array for org with no SSO providers', async () => {
    const response = await fetchTestRequest(getEndpointUrl(`/private/sso/providers/${SSO_TEST_ORG_ID}`), {
      method: 'GET',
      headers: authHeaders,
    })

    expect(response.status).toBe(200)
    const data = await response.json() as unknown[]
    expect(Array.isArray(data)).toBe(true)
    expect(data).toHaveLength(0)
  })

  it('should return 401 without authentication', async () => {
    const response = await fetchTestRequest(getEndpointUrl(`/private/sso/providers/${SSO_TEST_ORG_ID}`), {
      method: 'GET',
      headers: {
        'Content-Type': 'application/json',
        // No Authorization header
      },
    })

    expect(response.status).toBe(401)
    const data = await response.json() as { error: string }
    expect(data.error).toBe('no_jwt_apikey_or_subkey')
  })
})

describe('[POST] /private/sso/verify-dns', () => {
  it('should return 404 for non-existent provider', async () => {
    const response = await fetchTestRequest(getEndpointUrl('/private/sso/verify-dns'), {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ provider_id: randomUUID() }),
    })

    expect(response.status).toBe(404)
    const data = await response.json() as { error: string }
    expect(data.error).toBe('provider_not_found')
  })

  it('should return 401 without authentication', async () => {
    const response = await fetchTestRequest(getEndpointUrl('/private/sso/verify-dns'), {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ provider_id: randomUUID() }),
    })

    expect(response.status).toBe(401)
    const data = await response.json() as { error: string }
    expect(data.error).toBe('no_jwt_apikey_or_subkey')
  })
})

describe('[PATCH] /private/sso/providers/:id', () => {
  it('syncs auth.users.is_sso_user when enforce_sso is toggled', async () => {
    const providerId = randomUUID()
    const domain = `${randomUUID()}.sso.test`
    const email = `toggle-user-${randomUUID()}@${domain}`
    const password = 'testtest'
    const pool = new Pool({ connectionString: POSTGRES_URL })

    const { data: createdUser, error: createUserError } = await getSupabaseClient().auth.admin.createUser({
      email,
      password,
      email_confirm: true,
    })
    if (createUserError || !createdUser.user) {
      await pool.end()
      throw createUserError ?? new Error('Failed to create auth user for provider enforcement sync test')
    }

    try {
      const { error: providerError } = await (getSupabaseClient().from as any)('sso_providers').insert({
        id: providerId,
        org_id: SSO_TEST_ORG_ID,
        domain,
        provider_id: randomUUID(),
        status: 'active',
        enforce_sso: false,
        dns_verification_token: `dns-${randomUUID()}`,
      })
      if (providerError)
        throw providerError

      const initialUser = await pool.query<{ is_sso_user: boolean }>(
        'select is_sso_user from auth.users where id = $1',
        [createdUser.user.id],
      )
      expect(initialUser.rows[0]?.is_sso_user).toBe(false)

      const enableResponse = await fetchTestRequest(getEndpointUrl(`/private/sso/providers/${providerId}`), {
        method: 'PATCH',
        headers: authHeaders,
        body: JSON.stringify({ enforce_sso: true }),
      })

      expect(enableResponse.status).toBe(200)
      const enabledProvider = await enableResponse.json() as { enforce_sso: boolean }
      expect(enabledProvider.enforce_sso).toBe(true)

      const enabledUser = await pool.query<{ is_sso_user: boolean }>(
        'select is_sso_user from auth.users where id = $1',
        [createdUser.user.id],
      )
      expect(enabledUser.rows[0]?.is_sso_user).toBe(true)

      const disableResponse = await fetchTestRequest(getEndpointUrl(`/private/sso/providers/${providerId}`), {
        method: 'PATCH',
        headers: authHeaders,
        body: JSON.stringify({ enforce_sso: false }),
      })

      expect(disableResponse.status).toBe(200)
      const disabledProvider = await disableResponse.json() as { enforce_sso: boolean }
      expect(disabledProvider.enforce_sso).toBe(false)

      const disabledUser = await pool.query<{ is_sso_user: boolean }>(
        'select is_sso_user from auth.users where id = $1',
        [createdUser.user.id],
      )
      expect(disabledUser.rows[0]?.is_sso_user).toBe(false)
    }
    finally {
      await Promise.allSettled([
        (getSupabaseClient().from as any)('sso_providers').delete().eq('id', providerId),
        getSupabaseClient().auth.admin.deleteUser(createdUser.user.id),
        pool.end(),
      ])
    }
  })
})

describe('[POST] /private/sso/providers validation', () => {
  it.concurrent.each([
    [{ domain: 'not a domain', metadata_url: 'https://idp.example.com/metadata' }, 'invalid_domain'],
    [{ domain: 'gmail.com', metadata_url: 'https://idp.example.com/metadata' }, 'public_email_domain'],
    [{ domain: 'example.com' }, 'invalid_body'],
    [{ domain: 'example.com', metadata_url: 'https://idp.example.com/metadata', metadata_xml: '<EntityDescriptor/>' }, 'invalid_body'],
  ])('rejects %o with %s', async (payload, expectedError) => {
    const response = await fetchTestRequest(getEndpointUrl('/private/sso/providers'), {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ org_id: SSO_TEST_ORG_ID, ...payload }),
    })

    expect(response.status).toBe(400)
    const body = await response.json() as { error: string }
    expect(body.error).toBe(expectedError)
  })
})

describe('[POST] /private/sso/providers creation', () => {
  it('only stores a pending provider: nothing is registered in Supabase Auth before activation', async () => {
    const domain = `${randomUUID()}.sso.test`
    const response = await fetchTestRequest(getEndpointUrl('/private/sso/providers'), {
      method: 'POST',
      headers: authHeaders,
      body: JSON.stringify({ org_id: SSO_TEST_ORG_ID, domain, metadata_xml: '<EntityDescriptor/>' }),
    })
    const body = await response.json() as { id: string, status: string, provider_id: string | null, metadata_xml: string | null, dns_verification_token: string }
    try {
      expect(response.status).toBe(200)
      expect(body).toMatchObject({ status: 'pending_verification', provider_id: null, metadata_xml: '<EntityDescriptor/>' })
      expect(body.dns_verification_token).toBeTruthy()

      const duplicate = await fetchTestRequest(getEndpointUrl('/private/sso/providers'), {
        method: 'POST',
        headers: authHeaders,
        body: JSON.stringify({ org_id: SSO_TEST_ORG_ID, domain, metadata_url: 'https://idp.example.com/metadata' }),
      })
      expect(duplicate.status).toBe(409)
    }
    finally {
      await (getSupabaseClient().from as any)('sso_providers').delete().eq('domain', domain)
    }
  })
})

describe('/private/sso/providers lifecycle without Supabase Auth provider', () => {
  async function insertProvider(overrides: Record<string, unknown>) {
    const id = randomUUID()
    const domain = (overrides.domain as string | undefined) ?? `${randomUUID()}.sso.test`
    const { error } = await (getSupabaseClient().from as any)('sso_providers').insert({
      id,
      org_id: SSO_TEST_ORG_ID,
      domain,
      status: 'pending_verification',
      enforce_sso: false,
      dns_verification_token: `dns-${randomUUID()}`,
      ...overrides,
    })
    if (error)
      throw error
    return { id, domain }
  }

  it('keeps the DNS token only for pending providers in the list', async () => {
    const pending = await insertProvider({})
    const active = await insertProvider({ status: 'active', dns_verified_at: new Date().toISOString() })
    try {
      const response = await fetchTestRequest(getEndpointUrl(`/private/sso/providers/${SSO_TEST_ORG_ID}`), {
        method: 'GET',
        headers: authHeaders,
      })
      expect(response.status).toBe(200)
      const providers = await response.json() as Array<{ id: string, dns_verification_token?: string }>
      expect(providers.find(p => p.id === pending.id)?.dns_verification_token).toMatch(/^dns-/)
      expect(providers.find(p => p.id === active.id)).not.toHaveProperty('dns_verification_token')
    }
    finally {
      await (getSupabaseClient().from as any)('sso_providers').delete().in('id', [pending.id, active.id])
    }
  })

  it('only allows verified -> active -> disabled -> active transitions', async () => {
    const provider = await insertProvider({ metadata_url: 'https://idp.example.com/metadata' })
    const patch = (body: Record<string, unknown>) => fetchTestRequest(getEndpointUrl(`/private/sso/providers/${provider.id}`), {
      method: 'PATCH',
      headers: authHeaders,
      body: JSON.stringify(body),
    })
    const currentStatus = async () => ((await (getSupabaseClient().from as any)('sso_providers').select('status').eq('id', provider.id).single()).data as { status: string }).status
    try {
      expect((await patch({ status: 'active' })).status).toBe(400)

      await (getSupabaseClient().from as any)('sso_providers')
        .update({ status: 'verified', dns_verified_at: new Date().toISOString() })
        .eq('id', provider.id)

      // Activation creates the SAML provider in Supabase Auth. The Management
      // API is not reachable locally: the failure must leave the row verified.
      const activate = await patch({ status: 'active' })
      expect(activate.status).toBeGreaterThanOrEqual(500)
      expect(await currentStatus()).toBe('verified')

      // Without a Supabase Auth provider bound, disabling is database-only.
      await (getSupabaseClient().from as any)('sso_providers').update({ status: 'active' }).eq('id', provider.id)
      expect((await patch({ enforce_sso: true })).status).toBe(200)
      const disable = await patch({ status: 'disabled' })
      expect(disable.status).toBe(200)
      const disabled = await disable.json() as { status: string, enforce_sso: boolean }
      expect(disabled).toMatchObject({ status: 'disabled', enforce_sso: false })
    }
    finally {
      await (getSupabaseClient().from as any)('sso_providers').delete().eq('id', provider.id)
    }
  })

  it('deletes the row and gives password login back when the provider was enforced', async () => {
    // Password signups are blocked once a domain has an active provider, so
    // create the user first.
    const domain = `${randomUUID()}.sso.test`
    const email = `delete-user-${randomUUID()}@${domain}`
    const pool = new Pool({ connectionString: POSTGRES_URL })
    const { data: createdUser, error: createUserError } = await getSupabaseClient().auth.admin.createUser({
      email,
      password: 'testtest',
      email_confirm: true,
    })
    if (createUserError || !createdUser.user) {
      await pool.end()
      throw createUserError ?? new Error('Failed to create auth user for provider delete test')
    }
    const provider = await insertProvider({ domain, status: 'active', enforce_sso: true, dns_verified_at: new Date().toISOString() })

    try {
      await pool.query('update auth.users set is_sso_user = true where id = $1', [createdUser.user.id])

      const response = await fetchTestRequest(getEndpointUrl(`/private/sso/providers/${provider.id}`), {
        method: 'DELETE',
        headers: authHeaders,
      })
      expect(response.status).toBe(200)

      const remaining = await pool.query('select 1 from public.sso_providers where id = $1', [provider.id])
      expect(remaining.rowCount).toBe(0)

      const user = await pool.query<{ is_sso_user: boolean }>('select is_sso_user from auth.users where id = $1', [createdUser.user.id])
      expect(user.rows[0]?.is_sso_user).toBe(false)
    }
    finally {
      await Promise.allSettled([
        (getSupabaseClient().from as any)('sso_providers').delete().eq('id', provider.id),
        getSupabaseClient().auth.admin.deleteUser(createdUser.user.id),
        pool.end(),
      ])
    }
  })
})

describe('sso_providers PostgREST write guards', () => {
  // All writes go through /private/sso/*; PostgREST clients are read-only.
  async function getOrgAdminSupabaseClient() {
    if (!SUPABASE_BASE_URL || !SUPABASE_ANON_KEY)
      throw new Error('SUPABASE_URL or SUPABASE_ANON_KEY is missing for SSO provider_id guard tests')

    const client = createClient<Database>(SUPABASE_BASE_URL, SUPABASE_ANON_KEY, {
      auth: {
        persistSession: false,
        autoRefreshToken: false,
      },
    })

    const { error } = await client.auth.signInWithPassword({
      email: USER_EMAIL,
      password: USER_PASSWORD,
    })
    if (error)
      throw error

    return client
  }

  it('rejects org-admin insert with provider_id', async () => {
    const client = await getOrgAdminSupabaseClient()
    const providerId = randomUUID()
    const domain = `${randomUUID()}.sso.test`

    const { error } = await client.from('sso_providers').insert({
      id: providerId,
      org_id: SSO_TEST_ORG_ID,
      domain,
      provider_id: `prov_${randomUUID()}`,
      status: 'pending_verification',
      enforce_sso: false,
      dns_verification_token: `dns-${randomUUID()}`,
    })

    expect(error).not.toBeNull()
    expect(error?.code).toBe('42501')
    expect(error?.message).toContain('SSO_PROVIDER_PROVIDER_ID_CLIENT_WRITE_DENIED')
  })

  it('rejects org-admin insert without provider_id (domain squatting)', async () => {
    const client = await getOrgAdminSupabaseClient()
    const providerId = randomUUID()
    const domain = `${randomUUID()}.sso.test`

    const { error } = await client.from('sso_providers').insert({
      id: providerId,
      org_id: SSO_TEST_ORG_ID,
      domain,
      status: 'pending_verification',
      enforce_sso: false,
      dns_verification_token: `dns-${randomUUID()}`,
    })

    expect(error).not.toBeNull()
    expect(error?.code).toBe('42501')
  })

  it('rejects org-admin update of provider_id', async () => {
    const providerId = randomUUID()
    const domain = `${randomUUID()}.sso.test`

    const { error: seedError } = await getSupabaseClient().from('sso_providers').insert({
      id: providerId,
      org_id: SSO_TEST_ORG_ID,
      domain,
      status: 'pending_verification',
      enforce_sso: false,
      dns_verification_token: `dns-${randomUUID()}`,
    })
    if (seedError)
      throw seedError

    try {
      const client = await getOrgAdminSupabaseClient()
      const { data: updatedRows, error } = await client.from('sso_providers')
        .update({ provider_id: `prov_${randomUUID()}` })
        .eq('id', providerId)
        .select('id')

      expect(error).toBeNull()
      expect(updatedRows).toEqual([])

      const { data: provider } = await getSupabaseClient().from('sso_providers').select('provider_id').eq('id', providerId).single()
      expect(provider?.provider_id).toBeNull()
    }
    finally {
      await getSupabaseClient().from('sso_providers').delete().eq('id', providerId)
    }
  })

  it('still rejects org-admin active insert after provider_id hardening', async () => {
    const client = await getOrgAdminSupabaseClient()

    const { error } = await client.from('sso_providers').insert({
      org_id: SSO_TEST_ORG_ID,
      domain: `${randomUUID()}.sso.test`,
      status: 'active',
      enforce_sso: true,
      dns_verification_token: `dns-${randomUUID()}`,
    })

    expect(error).not.toBeNull()
    expect(error?.code).toBe('42501')
  })
})

function getAnonAuthClient() {
  if (!SUPABASE_BASE_URL || !SUPABASE_ANON_KEY)
    throw new Error('SUPABASE_URL or SUPABASE_ANON_KEY is missing for signup tests')

  return createClient(SUPABASE_BASE_URL, SUPABASE_ANON_KEY, {
    auth: {
      persistSession: false,
      autoRefreshToken: false,
    },
  })
}

describe('password signup vs SSO email', () => {
  it('returns the same error as an existing account for SSO emails', async () => {
    const duplicateEmail = `dup-password-${randomUUID()}@signup-block.test`
    const ssoEmail = `existing-sso-${randomUUID()}@signup-block.test`
    const ssoDomain = `${randomUUID()}.sso.test`
    const domainSignupEmail = `new-user@${ssoDomain}`
    const password = 'testtest'
    const providerId = randomUUID()
    const createdUserIds: string[] = []
    const pool = new Pool({ connectionString: POSTGRES_URL })
    const anon = getAnonAuthClient()

    const { data: duplicateUser, error: duplicateUserError } = await getSupabaseClient().auth.admin.createUser({
      email: duplicateEmail,
      password,
      email_confirm: true,
    })
    if (duplicateUserError || !duplicateUser.user)
      throw duplicateUserError ?? new Error('Failed to create duplicate password user for signup comparison')
    createdUserIds.push(duplicateUser.user.id)

    const { data: ssoUser, error: ssoUserError } = await getSupabaseClient().auth.admin.createUser({
      email: ssoEmail,
      password,
      email_confirm: true,
    })
    if (ssoUserError || !ssoUser.user)
      throw ssoUserError ?? new Error('Failed to create SSO auth user for signup comparison')
    createdUserIds.push(ssoUser.user.id)

    try {
      await pool.query('update auth.users set is_sso_user = true where id = $1', [ssoUser.user.id])

      const { error: providerError } = await (getSupabaseClient().from as any)('sso_providers').insert({
        id: providerId,
        org_id: SSO_TEST_ORG_ID,
        domain: ssoDomain,
        provider_id: randomUUID(),
        status: 'active',
        enforce_sso: false,
        dns_verification_token: `dns-${randomUUID()}`,
      })
      if (providerError)
        throw providerError

      const { error: duplicateSignupError } = await anon.auth.signUp({
        email: duplicateEmail,
        password,
      })
      const { error: ssoEmailSignupError } = await anon.auth.signUp({
        email: ssoEmail,
        password,
      })
      const { error: ssoDomainSignupError } = await anon.auth.signUp({
        email: domainSignupEmail,
        password,
      })

      const duplicateShape = {
        status: duplicateSignupError?.status,
        message: duplicateSignupError?.message,
      }
      expect(duplicateShape).toEqual({
        status: 422,
        message: 'User already registered',
      })
      expect({
        status: ssoEmailSignupError?.status,
        message: ssoEmailSignupError?.message,
      }).toEqual(duplicateShape)
      expect({
        status: ssoDomainSignupError?.status,
        message: ssoDomainSignupError?.message,
      }).toEqual(duplicateShape)
      expect(ssoEmailSignupError?.message.toLowerCase()).not.toContain('sso')
      expect(ssoDomainSignupError?.message.toLowerCase()).not.toContain('sso')

      const allowedEmail = `allowed-${randomUUID()}@signup-block.test`
      const { data: allowedSignup, error: allowedSignupError } = await anon.auth.signUp({
        email: allowedEmail,
        password,
      })
      expect(allowedSignupError).toBeNull()
      if (!allowedSignup.user)
        throw new Error('Expected password signup to succeed on a non-SSO domain')
      createdUserIds.push(allowedSignup.user.id)
    }
    finally {
      await Promise.allSettled([
        (getSupabaseClient().from as any)('sso_providers').delete().eq('id', providerId),
        ...createdUserIds.map(id => getSupabaseClient().auth.admin.deleteUser(id)),
        pool.end(),
      ])
    }
  })
})
