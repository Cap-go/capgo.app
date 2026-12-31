import type { Context } from 'hono'
import type { BillingAccount } from '../../../backend/functions/_backend/utils/stripe.ts'
import { getInvoiceDocument } from '../../../backend/functions/_backend/utils/invoice_document.ts'
import { cloudlog, cloudlogErr } from '../../../backend/functions/_backend/utils/logging.ts'
import { closeClient, getPgClient, withPgTransaction } from '../../../backend/functions/_backend/utils/pg.ts'
import { getStripe } from '../../../backend/functions/_backend/utils/stripe.ts'
import { getEnv } from '../../../backend/functions/_backend/utils/utils.ts'
import { renderInvoiceAttachment } from '../email_templates/invoice_pdf.ts'
import { escapeHtml } from '../email_templates/render.ts'
import { isRecipientSuppressedError, sendCloudflareEmail } from '../email_templates/send.ts'
import {
  completeInvoiceEmailDelivery,
  selectInvoiceEmailDeliveryForUpdate,
  updateInvoiceEmailDeliveryProgress,
} from '../queries.generated.ts'

interface Delivery {
  id: string
  org_id: string
  customer_id: string
  billing_account: BillingAccount
  invoice_id: string
  recipients: string[]
  accepted_recipients: string[]
  completed_at: string | null
  enabled: boolean
}

async function bounded<T>(operation: Promise<T>, timeoutMs: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    return await Promise.race([operation, new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => reject(new Error('Invoice email operation timed out')), timeoutMs)
    })])
  }
  finally {
    clearTimeout(timer)
  }
}

// Boxes in a sent invoice are permanent, so let the queue retry while it can. On its last
// read, send the invoice with boxes rather than lose the email.
function handleMissingCjkFont(c: Context, delivery: Delivery) {
  const queueReadCount = Number(c.req.header('x-capgo-queue-read-count'))
  if (queueReadCount < Number(c.req.header('x-capgo-queue-max-reads')))
    throw new Error('Invoice CJK font unavailable')
  cloudlogErr({
    requestId: c.get('requestId'),
    message: 'invoice email rendered without the CJK font',
    invoiceDeliveryId: delivery.id,
  })
}

async function prepareEmail(c: Context, delivery: Delivery) {
  const document = await getInvoiceDocument({ stripe: getStripe(c, delivery.billing_account), customerId: delivery.customer_id, billingAccount: delivery.billing_account, publishableKey: '' }, delivery.invoice_id)
  if (document.status !== 'paid')
    throw new Error('Invoice is not paid')
  const billingUrl = new URL('/settings/organization/billing', getEnv(c, 'WEBAPP_URL'))
  billingUrl.searchParams.set('oid', delivery.org_id)
  const content = await renderInvoiceAttachment(document, billingUrl.toString(), billingUrl.origin, {
    workerAssets: c.env.ASSETS,
    onMissing: () => handleMissingCjkFont(c, delivery),
  })
  return { document, billingUrl, content }
}

export async function sendInvoiceEmail(c: Context, deliveryId: string) {
  const pool = await getPgClient(c)
  let failed = false
  try {
    await withPgTransaction(pool, async (client) => {
      await client.query('SET LOCAL idle_in_transaction_session_timeout = 60000')
      const deliveryRow = await selectInvoiceEmailDeliveryForUpdate.run(client, { deliveryId })
      if (!deliveryRow || deliveryRow.completed_at)
        return
      const delivery: Delivery = {
        ...deliveryRow,
        recipients: deliveryRow.recipients.filter((email): email is string => email !== null),
        accepted_recipients: deliveryRow.accepted_recipients.filter((email): email is string => email !== null),
      }
      if (!delivery.enabled || !delivery.recipients.length) {
        await completeInvoiceEmailDelivery.run(client, { deliveryId })
        return
      }
      const pending = delivery.recipients.filter(email => !delivery.accepted_recipients.includes(email))
      if (!pending.length)
        return
      // Preparation has no email side effects. A timed-out read/render cannot send later.
      const { document, billingUrl, content } = await bounded(prepareEmail(c, delivery), 20000)
      const subject = `Your Capgo invoice ${document.number.replace(/[\r\n]/g, ' ')}`
      const results = await Promise.allSettled(pending.map(email => bounded(sendCloudflareEmail(c, email, {
        subject,
        text: `${document.summary}. Your invoice is attached.\n\nManage billing and invoice emails: ${billingUrl}`,
        html: `<p>${escapeHtml(document.summary)}. Your invoice is attached.</p><p><a href="${escapeHtml(billingUrl.toString())}">Manage billing and invoice emails</a></p>`,
        attachments: [{ filename: `invoice-${document.number.replace(/[^\w-]/g, '_')}.pdf`, content, type: 'application/pdf', disposition: 'attachment' }],
      }, { invoiceDeliveryId: deliveryId }), 8000)))
      const suppressedCount = results.filter(result => result.status === 'rejected' && isRecipientSuppressedError(result.reason)).length
      if (suppressedCount > 0) {
        cloudlog({
          requestId: c.get('requestId'),
          message: 'invoice email skipped: recipient suppressed by Cloudflare',
          invoiceDeliveryId: deliveryId,
          suppressedCount,
        })
      }
      const accepted = [...delivery.accepted_recipients, ...pending.filter((_, i) => results[i].status === 'fulfilled')]
      failed = results.some(result => result.status === 'rejected' && !isRecipientSuppressedError(result.reason))
      // Commit partial successes before requesting a retry: already accepted recipients are skipped.
      await updateInvoiceEmailDeliveryProgress.run(client, {
        acceptedRecipients: accepted,
        failed,
        deliveryId,
      })
    }, { appendSql: 'SET LOCAL statement_timeout = 2000; SET LOCAL lock_timeout = 2000' })
  }
  finally {
    closeClient(c, pool)
  }
  if (failed)
    throw new Error('Invoice email delivery failed for one or more recipients')
}
