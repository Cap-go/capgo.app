import { randomUUID } from 'node:crypto'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import {
  fetchTestRequest,
  getAuthHeaders,
  getAuthHeadersForCredentials,
  getEndpointUrl,
  getSupabaseClient,
  USER_ID,
  USER_ID_2,
  USER_PASSWORD,
  warmEdgeEndpoint,
} from './test-utils.ts'

let ownerHeaders: Record<string, string>
let secondUserHeaders: Record<string, string>

interface BillingOrgFixture {
  orgId: string
  cleanup: () => Promise<void>
}

async function createUserOrgBinding(orgId: string, userId: string, roleName: string, grantedBy: string) {
  const supabase = getSupabaseClient()
  const { data: role, error: roleError } = await supabase
    .from('roles')
    .select('id')
    .eq('name', roleName)
    .eq('scope_type', 'org')
    .single()
  if (roleError)
    throw roleError

  const { error: bindingError } = await supabase.from('role_bindings').insert({
    principal_type: 'user',
    principal_id: userId,
    role_id: role!.id,
    scope_type: 'org',
    org_id: orgId,
    granted_by: grantedBy,
    reason: 'Stripe billing RBAC test binding',
    is_direct: true,
  })
  if (bindingError && bindingError.code !== '23505')
    throw bindingError
}

async function createBillingOrgFixture(withReadOnlyMember: boolean): Promise<BillingOrgFixture> {
  const id = randomUUID()
  const orgId = randomUUID()
  const supabase = getSupabaseClient()

  const { error: orgError } = await supabase.from('orgs').insert({
    id: orgId,
    created_by: USER_ID,
    name: `Stripe Billing API Test Org ${id}`,
    management_email: `stripe-billing-api-${id}@example.com`,
    customer_id: null,
  })
  if (orgError)
    throw orgError

  // Clear any auto-provisioned customer_id from org insert triggers so RBAC
  // checks deterministically reach `no_customer` without touching Stripe.
  const { error: clearCustomerError } = await supabase
    .from('orgs')
    .update({ customer_id: null })
    .eq('id', orgId)
  if (clearCustomerError)
    throw clearCustomerError

  const { error: ownerMemberError } = await supabase.from('org_users').insert({
    org_id: orgId,
    user_id: USER_ID,
    rbac_role_name: 'org_super_admin',
  })
  if (ownerMemberError)
    throw ownerMemberError
  await createUserOrgBinding(orgId, USER_ID, 'org_super_admin', USER_ID)

  if (withReadOnlyMember) {
    const { error: memberError } = await supabase.from('org_users').insert({
      org_id: orgId,
      user_id: USER_ID_2,
      rbac_role_name: 'org_member',
    })
    if (memberError)
      throw memberError
    await createUserOrgBinding(orgId, USER_ID_2, 'org_member', USER_ID)
  }

  return {
    orgId,
    async cleanup() {
      await supabase.from('role_bindings').delete().eq('org_id', orgId)
      await supabase.from('org_users').delete().eq('org_id', orgId)
      await supabase.from('orgs').delete().eq('id', orgId)
    },
  }
}

async function postBilling(path: string, body: Record<string, unknown>, headers: Record<string, string>) {
  return fetchTestRequest(`${getEndpointUrl('/private')}/stripe_billing${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: JSON.stringify(body),
  })
}

describe('private/stripe_billing HTTP authentication, RLS, and RBAC enforcement', () => {
  let privateOrg: BillingOrgFixture
  let sharedOrg: BillingOrgFixture

  beforeAll(async () => {
    ownerHeaders = await getAuthHeaders()
    secondUserHeaders = await getAuthHeadersForCredentials('test2@capgo.app', USER_PASSWORD)
    await warmEdgeEndpoint(getEndpointUrl('/private/stripe_billing/overview'), {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...ownerHeaders },
      body: '{}',
    })
    privateOrg = await createBillingOrgFixture(false)
    sharedOrg = await createBillingOrgFixture(true)
  })

  afterAll(async () => {
    await privateOrg?.cleanup()
    await sharedOrg?.cleanup()
  })

  it('rejects unauthenticated requests to billing endpoints', async () => {
    const res = await postBilling('/overview', { orgId: privateOrg.orgId }, {})
    expect(res.status).toBe(401)
  })

  it('validates required orgId and payload fields before loading billing context', async () => {
    const missingOrg = await postBilling('/overview', {}, ownerHeaders)
    expect(missingOrg.status).toBe(400)
    expect((await missingOrg.json() as { error: string }).error).toBe('invalid_body')

    const invalidPm = await postBilling('/remove-backup-card', { orgId: privateOrg.orgId, paymentMethodId: 'bad' }, ownerHeaders)
    expect(invalidPm.status).toBe(400)
    expect((await invalidPm.json() as { error: string }).error).toBe('invalid_payment_method')

    const missingAttempt = await postBilling('/cancel-offer/founder-click', { orgId: privateOrg.orgId }, ownerHeaders)
    expect(missingAttempt.status).toBe(400)
    expect((await missingAttempt.json() as { error: string }).error).toBe('invalid_attempt_id')

    const missingOffer = await postBilling('/cancel-offer/accept', { orgId: privateOrg.orgId }, ownerHeaders)
    expect(missingOffer.status).toBe(400)
    expect((await missingOffer.json() as { error: string }).error).toBe('invalid_offer_id')

    const missingCancelReason = await postBilling('/cancel', { orgId: privateOrg.orgId }, ownerHeaders)
    expect(missingCancelReason.status).toBe(400)
    expect((await missingCancelReason.json() as { error: string }).error).toBe('invalid_cancel_reason')
  })

  it('blocks non-members across read and write billing endpoints via RLS', async () => {
    for (const path of ['/overview', '/profile', '/profile/update', '/discounts', '/currency', '/cancel']) {
      const body = path === '/cancel'
        ? { orgId: privateOrg.orgId, reason: 'other' }
        : { orgId: privateOrg.orgId }
      const res = await postBilling(path, body, secondUserHeaders)
      expect(res.status, `${path} should reject non-member`).toBe(400)
      expect((await res.json() as { error: string }).error, `${path} error code`).toBe('not_authorized')
    }
  })

  it('allows org_member read billing routes to pass RBAC while blocking org.update_billing routes', async () => {
    // org_member holds org.read_billing by default: reaches customer check (no_customer) instead of not_authorized.
    for (const readPath of ['/overview', '/profile', '/discounts', '/currency']) {
      const res = await postBilling(readPath, { orgId: sharedOrg.orgId }, secondUserHeaders)
      expect(res.status, `${readPath} should pass read RBAC`).toBe(400)
      expect((await res.json() as { error: string }).error, `${readPath} should reach no_customer`).toBe('no_customer')
    }

    // org_member lacks org.update_billing: must be blocked with not_authorized BEFORE customer check.
    for (const writePath of ['/profile/update', '/tax-id/add', '/trial-plan', '/cancel', '/resume', '/currency/update']) {
      const body = writePath === '/cancel'
        ? { orgId: sharedOrg.orgId, reason: 'other' }
        : { orgId: sharedOrg.orgId }
      const res = await postBilling(writePath, body, secondUserHeaders)
      expect(res.status, `${writePath} should reject org_member`).toBe(400)
      expect((await res.json() as { error: string }).error, `${writePath} should fail RBAC`).toBe('not_authorized')
    }
  })

  it('allows org_super_admin to pass org.update_billing RBAC and reach customer resolution', async () => {
    for (const writePath of ['/profile/update', '/trial-plan', '/cancel']) {
      const body = writePath === '/cancel'
        ? { orgId: sharedOrg.orgId, reason: 'other' }
        : { orgId: sharedOrg.orgId }
      const res = await postBilling(writePath, body, ownerHeaders)
      expect(res.status, `${writePath} should pass RBAC for owner`).toBe(400)
      expect((await res.json() as { error: string }).error, `${writePath} should reach no_customer`).toBe('no_customer')
    }
  })
})
