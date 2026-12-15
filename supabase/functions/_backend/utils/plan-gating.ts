import type { Context } from 'hono'
import type { PgQueryClient } from './pg.ts'
import { findPlanNameByProductIdPair } from './billing_queries.generated.ts'
import { quickError } from './hono.ts'
import { cloudlog, cloudlogErr } from './logging.ts'
import { servicePrincipal, withRlsContext } from './pg_rls.ts'
import { limit, where } from './reylo_clauses.ts'
import { orgsBilling, stripeInfoRef } from './shared_queries/billing.generated.ts'
import { getInvoiceSubscriptionId } from './stripe_event.ts'
import { findLatestOpenSubscriptionInvoice, getStripe, isOpenSubscriptionInvoicePaymentProcessing, getSubscriptionData, planProductIdOrFilter } from './stripe.ts'
import { isStripeConfiguredForAccount, normalizeBillingAccount } from './stripe_billing.ts'
import { getCurrentPlanNameOrg } from './supabase.ts'

function isActivePlanStatus(status: string | null | undefined): boolean {
  return status === 'succeeded'
}

const SINGLE_ROW_ERROR = { code: 'PGRST116', message: 'JSON object requested, multiple (or no) rows returned' }

// supabase-js `.single()`: `{ data, error }`, with an error unless exactly one row matched.
async function selectSingle<T>(c: Context, run: (client: PgQueryClient) => Promise<T | T[] | null>): Promise<{ data: T | null, error: unknown }> {
  try {
    const result = await withRlsContext(c, servicePrincipal, run)
    if (Array.isArray(result)) {
      if (result.length !== 1)
        return { data: null, error: SINGLE_ROW_ERROR }
      return { data: result[0], error: null }
    }
    if (result === null)
      return { data: null, error: SINGLE_ROW_ERROR }
    return { data: result, error: null }
  }
  catch (error) {
    return { data: null, error }
  }
}

async function getActivePlanNameOrg(c: Context, orgId: string, requirePaid = false): Promise<string | null> {
  const { data: org, error: orgError } = await selectSingle(c, client => orgsBilling.extend(where`${orgsBilling.$id} = ${orgId}`, limit(2)).run(client))
  if (orgError || !org?.customer_id) {
    cloudlogErr({
      requestId: c.get('requestId'),
      message: 'Unable to load org customer for active plan check',
      orgId,
      error: orgError,
    })
    return null
  }

  const { data: stripeInfo, error: stripeError } = await selectSingle(
    c,
    client => stripeInfoRef.extend(where`${stripeInfoRef.$customer_id} = ${org.customer_id!}`, limit(2)).run(client),
  )
  if (stripeError || !stripeInfo?.product_id) {
    cloudlogErr({
      requestId: c.get('requestId'),
      message: 'Unable to load stripe info for active plan check',
      orgId,
      customerId: org.customer_id,
      error: stripeError,
    })
    return null
  }

  if (!isActivePlanStatus(stripeInfo.status) || stripeInfo.is_good_plan !== true)
    return null

  if (requirePaid) {
    const subscriptionResult = await getSubscriptionData(c, org.customer_id, stripeInfo.subscription_id)
    const subscription = subscriptionResult.ok ? subscriptionResult.data : null
    let renewalPaymentProcessing = false
    if (stripeInfo.past_due_at) {
      const billingAccount = normalizeBillingAccount(stripeInfo.billing_account)
      if (isStripeConfiguredForAccount(c, billingAccount)) {
        try {
          const openInvoice = await findLatestOpenSubscriptionInvoice(c, org.customer_id, billingAccount)
          const invoiceSubscriptionId = openInvoice ? getInvoiceSubscriptionId(openInvoice) : undefined
          const invoiceMatchesSubscription = !!stripeInfo.subscription_id
            && invoiceSubscriptionId === stripeInfo.subscription_id
          renewalPaymentProcessing = openInvoice?.id && invoiceMatchesSubscription
            ? await isOpenSubscriptionInvoicePaymentProcessing(getStripe(c, billingAccount), openInvoice.id)
            : false
        }
        catch (error) {
          cloudlogErr({
            requestId: c.get('requestId'),
            message: 'Unable to check renewal payment processing for active plan check',
            orgId,
            customerId: org.customer_id,
            error,
          })
        }
      }
    }
    const subscriptionBlocking = subscription?.status !== 'active'
      && !(renewalPaymentProcessing && subscription?.status === 'past_due')
    if ((stripeInfo.past_due_at && !renewalPaymentProcessing) || subscriptionBlocking || subscription?.productId !== stripeInfo.product_id)
      return null
  }

  planProductIdOrFilter(stripeInfo.product_id)
  const { data: plan, error: planError } = await selectSingle(
    c,
    client => findPlanNameByProductIdPair.run(client, { productId: stripeInfo.product_id! }),
  )
  if (planError || !plan?.name) {
    cloudlogErr({
      requestId: c.get('requestId'),
      message: 'Unable to load active plan name',
      orgId,
      productId: stripeInfo.product_id,
      error: planError,
    })
    return null
  }

  return plan.name
}

/**
 * Validates that an organization has an Enterprise plan.
 * Throws a 403 error if the org is not on Enterprise plan.
 *
 * @param c - Hono context
 * @param orgId - Organization ID to validate
 * @param feature Feature name for the permission error
 * @param requirePaid Also verify the live Stripe subscription matches the billed product; past-due is allowed only while that subscription’s renewal payment is processing.
 * @throws {HTTPException} 403 if org is not on Enterprise plan
 */
export async function requireEnterprisePlan(c: Context, orgId: string, feature = 'SSO', requirePaid = false): Promise<void> {
  try {
    const planName = await getActivePlanNameOrg(c, orgId, requirePaid)

    if (planName !== 'Enterprise') {
      cloudlog({
        requestId: c.get('requestId'),
        message: 'Active Enterprise plan required',
        orgId,
        activePlan: planName,
      })
      return quickError(403, 'enterprise_plan_required', `${feature} requires an active Enterprise plan`, {
        activePlan: planName,
      })
    }

    cloudlog({
      requestId: c.get('requestId'),
      message: 'Enterprise plan verified',
      orgId,
    })
  }
  catch (error) {
    cloudlogErr({
      requestId: c.get('requestId'),
      message: 'Error checking Enterprise plan',
      orgId,
      error,
    })
    throw error
  }
}

/**
 * Checks if an organization has a specific feature enabled.
 * Currently only supports 'sso' feature for Enterprise plan.
 * Extensible for future feature flags.
 *
 * @param c - Hono context
 * @param orgId - Organization ID
 * @param feature - Feature name to check (e.g., 'sso')
 * @returns true if org has the feature, false otherwise
 */
export async function hasFeature(c: Context, orgId: string, feature: string): Promise<boolean> {
  try {
    const currentPlanName = await getCurrentPlanNameOrg(c, orgId)

    // Map features to required plans
    const featureRequirements: Record<string, string[]> = {
      sso: ['Enterprise'],
    }

    const requiredPlans = featureRequirements[feature]
    if (!requiredPlans) {
      cloudlog({
        requestId: c.get('requestId'),
        message: 'Unknown feature',
        orgId,
        feature,
      })
      return false
    }

    const activePlanName = await getActivePlanNameOrg(c, orgId)
    const hasFeature = requiredPlans.includes(activePlanName ?? '')

    cloudlog({
      requestId: c.get('requestId'),
      message: 'Feature check',
      orgId,
      feature,
      currentPlan: currentPlanName,
      activePlan: activePlanName,
      hasFeature,
    })

    return hasFeature
  }
  catch (error) {
    cloudlogErr({
      requestId: c.get('requestId'),
      message: 'Error checking feature',
      orgId,
      feature,
      error,
    })
    return false
  }
}

/** Paid AI features exclude trials, overdue and cancelled subscriptions. */
export async function requirePaidPlan(c: Context, orgId: string, feature: string): Promise<void> {
  if (!await getActivePlanNameOrg(c, orgId, true))
    throw quickError(403, 'paid_plan_required', `${feature} requires an active paid subscription`)
}
