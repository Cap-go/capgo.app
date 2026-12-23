import type { Context } from 'hono'
import type { BillingAccount } from './stripe.ts'
import type { Database } from './supabase.types.ts'
import {
  getOrgWithCreatorCountry,
  insertStripeInfo,
  linkOrgCustomerCas,
} from './billing_queries.generated.ts'
import { resolveNewOrgTrialEnd } from './direct_offer.ts'
import { findOrgBillingRow } from './billing_rows.ts'
import { gotrueAdmin } from './gotrue_admin.ts'
import type { PgQueryClient } from './pg.ts'
import { cloudlog, cloudlogErr } from './logging.ts'
import { servicePrincipal, withRlsContext } from './pg_rls.ts'
import { createCustomer, getPlanProductId, normalizeBillingAccount, planProductIdOrFilter } from './stripe.ts'
import { deleteStripeInfoByCustomerId } from './shared_queries/billing.generated.ts'
import { queryPlanByProductId } from './stripe_billing.ts'
import { getDefaultPlan, getStripeCustomer } from './supabase.ts'

type OrgRow = Database['public']['Tables']['orgs']['Row']
type OrgWithCreatorCountry = OrgRow & { creator_country: string | null }

function adminQuery<T>(c: Context, run: (client: PgQueryClient) => Promise<T>) {
  return withRlsContext(c, servicePrincipal, run)
}

/**
 * Org Stripe customer provisioning lives outside supabase.ts on purpose.
 * The plugin worker reaches supabase helpers via stats fallbacks; keeping
 * Stripe customer creation here prevents any Stripe SDK edge from entering
 * the plugin isolate graph.
 */
export function isPendingStripeCustomerId(customerId: string | null | undefined) {
  return Boolean(customerId?.startsWith('pending_'))
}

// Production (pre-this-PR) generateFakeCustomerId used
// `cus_${randomUUID().replaceAll('-', '').slice(0, 24)}` — 24 lowercase hex.
// This PR briefly used the full 32-hex uuid without dashes.
// Real Stripe ids are mixed-case ~14 chars (e.g. cus_VAgMn1agG4iQSC), not 24/32 hex.
const LEGACY_FAKE_STRIPE_CUSTOMER_ID_RE = /^cus_[0-9a-f]{24}$/
const INTERMEDIATE_FAKE_STRIPE_CUSTOMER_ID_RE = /^cus_[0-9a-f]{32}$/

export function isLocalStripeCustomerId(customerId: string | null | undefined) {
  if (!customerId)
    return false
  return customerId.startsWith('cus_local_')
    || LEGACY_FAKE_STRIPE_CUSTOMER_ID_RE.test(customerId)
    || INTERMEDIATE_FAKE_STRIPE_CUSTOMER_ID_RE.test(customerId)
}

export function isProvisionedStripeCustomerId(customerId: string | null | undefined) {
  return Boolean(customerId) && !isPendingStripeCustomerId(customerId) && !isLocalStripeCustomerId(customerId)
}

function isUniqueViolation(error: { code?: string, message?: string } | null | undefined) {
  if (!error)
    return false
  return error.code === '23505' || Boolean(error.message?.toLowerCase().includes('duplicate'))
}

function toOrgWithCreatorCountry(row: getOrgWithCreatorCountry.Row): OrgWithCreatorCountry {
  return {
    ...row,
    auto_top_up_threshold: Number(row.auto_top_up_threshold),
    auto_top_up_monthly_limit: Number(row.auto_top_up_monthly_limit),
  } as unknown as OrgWithCreatorCountry
}

async function requireOrg(c: Context, orgId: string) {
  let data: OrgWithCreatorCountry | null = null
  let errorMessage: string | undefined
  try {
    const row = await adminQuery(c, client => getOrgWithCreatorCountry.run(client, { orgId }))
    data = row ? toOrgWithCreatorCountry(row) : null
  }
  catch (error) {
    errorMessage = error instanceof Error ? error.message : String(error)
  }
  if (!data) {
    cloudlogErr({
      requestId: c.get('requestId'),
      message: 'createStripeCustomer org reload failed',
      orgId,
      error: errorMessage,
    })
    throw new Error('createStripeCustomer org reload failed')
  }
  return data
}

// Compare-and-set on the customer_id we read, so a concurrent link wins cleanly.
async function linkOrgCustomer(c: Context, orgId: string, observedCustomerId: string | null, customerId: string): Promise<{ data: { customer_id: string | null } | null, error: unknown }> {
  try {
    const row = await adminQuery(c, client => linkOrgCustomerCas.run(client, {
      orgId,
      customerId,
      observedCustomerId: observedCustomerId ?? null,
    }))
    return { data: row, error: null }
  }
  catch (error) {
    return { data: null, error }
  }
}

async function deleteStripeInfo(c: Context, customerId: string) {
  try {
    await adminQuery(c, client => deleteStripeInfoByCustomerId.run(client, { customerId }))
    return null
  }
  catch (error) {
    return error
  }
}

async function deleteUnusedStripeInfo(c: Context, customerId: string) {
  const error = await deleteStripeInfo(c, customerId)
  if (error) {
    cloudlogErr({
      requestId: c.get('requestId'),
      message: 'createStripeCustomer unused stripe_info delete failed',
      customerId,
      error,
    })
  }
}

async function resolveTrialPlan(c: Context, org: OrgRow, billingAccount: BillingAccount) {
  const existingStripeInfoPlan = org.customer_id && !isProvisionedStripeCustomerId(org.customer_id)
    ? await getStripeCustomer(c, org.customer_id).then(async (stripeInfo) => {
        if (!stripeInfo?.product_id)
          return null
        const productId = stripeInfo.product_id
        return await adminQuery(c, client => queryPlanByProductId(client, productId))
      })
    : null
  const plan = existingStripeInfoPlan ?? await getDefaultPlan(c)
  if (!plan)
    return null
  return {
    ...plan,
    stripe_id: getPlanProductId(plan, billingAccount),
  }
}

async function resolveBillingAccountForCreate(c: Context, org: OrgRow): Promise<BillingAccount> {
  if (org.customer_id && !isProvisionedStripeCustomerId(org.customer_id)) {
    const stripeInfo = await getStripeCustomer(c, org.customer_id)
    if (stripeInfo?.billing_account)
      return normalizeBillingAccount(stripeInfo.billing_account)
  }
  return 'ee'
}

async function resolvePlanNameFromStripeInfo(
  c: Context,
  stripeInfo: Awaited<ReturnType<typeof getStripeCustomer>>,
  fallbackPlanName?: string | null,
) {
  if (stripeInfo?.product_id) {
    const productId = stripeInfo.product_id
    // An invalid product id threw before; only lookup errors fall through to the fallback.
    planProductIdOrFilter(productId)
    const data = await adminQuery(c, client => queryPlanByProductId(client, productId)).catch(() => null)
    if (data?.name)
      return data.name
  }
  if (fallbackPlanName)
    return fallbackPlanName
  const plan = await getDefaultPlan(c)
  return plan?.name ?? null
}

async function trialPlanNameForCustomer(c: Context, customerId: string, fallbackPlanName?: string | null) {
  const stripeInfo = await getStripeCustomer(c, customerId)
  return await resolvePlanNameFromStripeInfo(c, stripeInfo, fallbackPlanName)
}

/**
 * Resolves the initial trial plan name when an org's Stripe customer was already
 * provisioned before `on_organization_create` ran (for example via on-demand
 * provisioning on a billing route). Returns `null` if the customer has already
 * moved past initial trial state so delayed events never apply stale trial tags.
 */
export async function resolveTrialPlanNameForCustomer(c: Context, customerId: string) {
  const stripeInfo = await getStripeCustomer(c, customerId)
  if (stripeInfo?.paid_at || stripeInfo?.status)
    return null
  return await resolvePlanNameFromStripeInfo(c, stripeInfo)
}

export async function createStripeCustomer(c: Context, org: Pick<OrgRow, 'id'>) {
  const current = await requireOrg(c, org.id)

  if (isProvisionedStripeCustomerId(current.customer_id)) {
    cloudlog({
      requestId: c.get('requestId'),
      message: 'createStripeCustomer already provisioned',
      orgId: current.id,
      customer_id: current.customer_id,
    })
    return await trialPlanNameForCustomer(c, current.customer_id!)
  }

  const billingAccount = await resolveBillingAccountForCreate(c, current)
  const selectedPlan = await resolveTrialPlan(c, current, billingAccount)
  if (!selectedPlan) {
    cloudlog({ requestId: c.get('requestId'), message: 'no default plan' })
    throw new Error('no default plan')
  }

  // Paid-ad signups keep their zero-length trial until card activation.
  // Resolve before creating the Stripe customer so a failed lookup retries cleanly.
  const trial_at = await resolveNewOrgTrialEnd(c, gotrueAdmin(c), current.created_by, current.created_at)
  // This runs in a queue: its request location belongs to the worker, not the user.
  const customer = await createCustomer(c, current.management_email, current.created_by, current.id, current.name, billingAccount, current.creator_country ?? null)
  cloudlog({ requestId: c.get('requestId'), message: 'createInfo', plan: selectedPlan, customer, billingAccount })

  let createInfoError: { code?: string, message?: string } | null = null
  try {
    await adminQuery(c, client => insertStripeInfo.run(client, {
      productId: selectedPlan.stripe_id,
      customerId: customer.id,
      trialAt: trial_at.toISOString(),
      billingAccount,
    }))
  }
  catch (error) {
    createInfoError = error as { code?: string, message?: string }
  }
  if (createInfoError && !isUniqueViolation(createInfoError)) {
    cloudlog({ requestId: c.get('requestId'), message: 'createInfoError', createInfoError })
    return null
  }

  const { data: linked, error: updateUserError } = await linkOrgCustomer(
    c,
    current.id,
    current.customer_id,
    customer.id,
  )
  if (updateUserError) {
    cloudlog({ requestId: c.get('requestId'), message: 'updateUserError', updateUserError })
    return null
  }
  if (linked?.customer_id === customer.id) {
    if (current.customer_id && current.customer_id !== customer.id)
      await deleteUnusedStripeInfo(c, current.customer_id)
    cloudlog({ requestId: c.get('requestId'), message: 'stripe_info done' })
    return selectedPlan.name
  }

  const latest = await requireOrg(c, current.id)
  if (isProvisionedStripeCustomerId(latest.customer_id)) {
    if (latest.customer_id !== customer.id)
      await deleteUnusedStripeInfo(c, customer.id)
    cloudlog({
      requestId: c.get('requestId'),
      message: 'createStripeCustomer keeping existing customer_id',
      orgId: latest.id,
      customer_id: latest.customer_id,
      created_customer_id: customer.id,
    })
    return await trialPlanNameForCustomer(c, latest.customer_id!, selectedPlan.name)
  }

  throw new Error('createStripeCustomer customer_id link raced')
}

async function finalizePendingStripeCustomerInternal(
  c: Context,
  org: Pick<OrgRow, 'id' | 'customer_id'>,
): Promise<{ trialPlanName: string | null | undefined, customerId: string | null }> {
  const pendingCustomerId = org.customer_id
  if (!pendingCustomerId || !isPendingStripeCustomerId(pendingCustomerId)) {
    cloudlog({ requestId: c.get('requestId'), message: 'finalizePendingStripeCustomer: not a pending customer_id', pendingCustomerId })
    return { trialPlanName: undefined, customerId: pendingCustomerId ?? null }
  }

  const trialPlanName = await createStripeCustomer(c, org)

  const updatedOrg = await adminQuery(c, client => findOrgBillingRow(client, org.id))
    .catch(() => null)

  const linkedCustomerId = updatedOrg?.customer_id ?? null
  if (!isProvisionedStripeCustomerId(linkedCustomerId) && !isLocalStripeCustomerId(linkedCustomerId)) {
    cloudlogErr({
      requestId: c.get('requestId'),
      message: 'finalizePendingStripeCustomer: org customer_id not finalized, skipping delete',
      linkedCustomerId,
    })
    return { trialPlanName: undefined, customerId: null }
  }

  const deleteError = await deleteStripeInfo(c, pendingCustomerId)
  if (deleteError)
    cloudlogErr({ requestId: c.get('requestId'), message: 'finalizePendingStripeCustomer: orphan pending stripe_info', deleteError })

  return { trialPlanName, customerId: linkedCustomerId }
}

export async function finalizePendingStripeCustomer(c: Context, org: OrgRow) {
  const { trialPlanName } = await finalizePendingStripeCustomerInternal(c, org)
  return trialPlanName
}

/**
 * Ensures an already-authorized organization has a usable Stripe customer ID.
 * If `orgs.customer_id` is still a `pending_<orgId>` placeholder (async org
 * creation queue has not finished or failed earlier), finalizes it on demand
 * via the idempotent Stripe customer provisioning path so callers never pass
 * `pending_*` IDs to Stripe.
 */
export async function ensureOrgStripeCustomerId(
  c: Context,
  orgId: string,
  customerId: string | null | undefined,
): Promise<string | null> {
  if (!customerId)
    return null
  if (!isPendingStripeCustomerId(customerId))
    return customerId
  const { customerId: finalizedCustomerId } = await finalizePendingStripeCustomerInternal(c, {
    id: orgId,
    customer_id: customerId,
  })
  return finalizedCustomerId
}
