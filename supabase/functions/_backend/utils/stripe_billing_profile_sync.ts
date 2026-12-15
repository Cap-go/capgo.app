import type { Context } from 'hono'
import type { JsonInput } from 'reylo'
import type { InAppBillingContext } from './stripe_in_app.ts'
import { BILLING_CURRENCY_KEY, effectiveBillingCurrency } from './billing_currency.ts'
import { updateStripeInfoBillingProfile } from './billing_queries.generated.ts'
import { simpleError } from './hono.ts'
import { servicePrincipal, withRlsContext } from './pg_rls.ts'
import { advisoryXactLockByKey } from './shared_queries/ops.generated.ts'

// Call only after billing authorization or verified Stripe webhook account validation.
// Serialize fetch + write so delayed webhooks cannot overwrite a newer profile.
export async function syncBillingProfile(c: Context, ctx: Pick<InAppBillingContext, 'customerId' | 'stripe' | 'billingAccount'>) {
  return withRlsContext(c, servicePrincipal, async (client) => {
    await advisoryXactLockByKey.run(client, { lockKey: `billing-profile:${ctx.billingAccount}:${ctx.customerId}` })
    const customer = await ctx.stripe.customers.retrieve(ctx.customerId)
    if (customer.deleted)
      throw simpleError('no_customer', 'No customer')
    const billingCurrency = /^[a-z]{3}$/.test(customer.metadata?.[BILLING_CURRENCY_KEY] ?? '')
      ? customer.metadata[BILLING_CURRENCY_KEY]
      : await effectiveBillingCurrency(ctx.stripe, customer)
    const updated = await updateStripeInfoBillingProfile.run(client, {
      customerId: ctx.customerId,
      customerCountry: customer.address?.country ?? null,
      billingAddress: (customer.address ?? null) as unknown as JsonInput | null,
      billingCurrency: billingCurrency ?? null,
      billingAccount: ctx.billingAccount,
    })
    if (!updated)
      throw simpleError('billing_profile_sync_failed', 'Could not synchronize billing details. Please retry.')
  })
}
