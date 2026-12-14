import type { Context } from 'hono'
import type Stripe from 'stripe'
import type { InvoiceEmailPreferences } from '../../shared/invoice-email.ts'
import type { BillingAccount } from './stripe.ts'
import type { InAppBillingContext } from './stripe_in_app.ts'
import { invoiceEmailPreferencesSchema } from '../../shared/invoice-email.ts'
import {
  enqueueInvoiceEmailDelivery,
  getInvoiceEmailPreferences as getInvoiceEmailPreferencesQuery,
  insertInvoiceEmailDelivery,
  upsertInvoiceEmailPreferences,
} from './billing_queries.generated.ts'
import { simpleError } from './hono.ts'
import { closeClient, getPgClient, withPgTransaction } from './pg.ts'

export async function getInvoiceEmailPreferences(c: Context, orgId: string, ctx: InAppBillingContext): Promise<InvoiceEmailPreferences> {
  // The displayed default is optional; do not hold a DB connection during this lookup.
  const customer = await ctx.stripe.customers.retrieve(ctx.customerId, {}, { timeout: 3_000, maxNetworkRetries: 0 }).catch(() => null)
  const pool = await getPgClient(c)
  try {
    const row = await getInvoiceEmailPreferencesQuery.run(pool, { orgId })
    return { enabled: row?.enabled ?? true, recipients: row?.recipients ?? [], defaultEmail: (customer && !customer.deleted && customer.email?.trim()) || row?.management_email || '' }
  }
  finally {
    closeClient(c, pool)
  }
}

export async function updateInvoiceEmailPreferences(c: Context, orgId: string, input: unknown) {
  const parsed = invoiceEmailPreferencesSchema.safeParse(input)
  if (!parsed.success)
    throw simpleError('invalid_invoice_email_preferences', 'Choose up to five valid invoice email addresses')
  const pool = await getPgClient(c)
  try {
    await upsertInvoiceEmailPreferences.run(pool, {
      orgId,
      enabled: parsed.data.enabled,
      recipients: parsed.data.recipients,
    })
    return parsed.data
  }
  finally {
    closeClient(c, pool)
  }
}

export function paidInvoiceForEmail(event: Stripe.Event): Stripe.Invoice | null {
  if (event.type !== 'invoice.paid' && event.type !== 'invoice.payment_succeeded')
    return null
  const invoice = event.data.object
  return invoice.status === 'paid' && invoice.amount_paid > 0 && invoice.number ? invoice : null
}

export async function queueInvoiceEmail(c: Context, orgId: string, billingAccount: BillingAccount, event: Stripe.Event) {
  const invoice = paidInvoiceForEmail(event)
  if (!invoice)
    return
  const customerId = typeof invoice.customer === 'string' ? invoice.customer : invoice.customer?.id
  const pool = await getPgClient(c)
  try {
    await withPgTransaction(pool, async (client) => {
      // Check ownership and snapshot recipients in the same write, including empty decisions.
      // Replay cannot pick up new recipients after an opt-out or missing mailbox.
      const delivery = await insertInvoiceEmailDelivery.run(client, {
        orgId,
        billingAccount,
        customerId: customerId ?? null,
        invoiceId: invoice.id,
        customerEmail: invoice.customer_email ?? null,
      })
      if (!delivery?.recipients.length)
        return
      await enqueueInvoiceEmailDelivery.run(client, {
        payload: {
          function_name: 'send_email',
          function_type: 'cloudflare',
          payload: { invoice_delivery_id: delivery.id },
        },
      })
    })
  }
  finally {
    closeClient(c, pool)
  }
}
