import type { Context } from 'hono'
import type Stripe from 'stripe'
import type { InAppBillingContext } from '../backend/functions/_backend/utils/stripe_in_app'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { invoiceEmailPreferencesSchema } from '../backend/functions/shared/invoice-email'
import { mockPgClient } from './support/reylo-mock-client.ts'

const mocks = vi.hoisted(() => ({ pool: vi.fn(), close: vi.fn(), retrieve: vi.fn(), query: vi.fn(), send: vi.fn(), document: vi.fn(), pdf: vi.fn() }))
vi.mock('../backend/functions/_backend/utils/pg.ts', () => ({
  getPgClient: mocks.pool, closeClient: mocks.close,
  withPgTransaction: async (_pool: unknown, run: (client: unknown) => Promise<void>) => run(mockPgClient(mocks.query)),
}))
vi.mock('../backend/functions/_backend/utils/utils.ts', () => ({ getEnv: () => 'https://console.example.com' }))
vi.mock('../backend/functions/_backend/utils/stripe.ts', () => ({ getStripe: vi.fn() }))
vi.mock('../backend/functions/_backend/utils/invoice_document.ts', () => ({ getInvoiceDocument: mocks.document }))
vi.mock('../cloudflare_workers/api/email_templates/send.ts', async () => ({
  ...await vi.importActual('../cloudflare_workers/api/email_templates/send.ts'),
  sendCloudflareEmail: mocks.send,
}))
vi.mock('../cloudflare_workers/api/email_templates/invoice_pdf.ts', () => ({ renderInvoiceAttachment: mocks.pdf }))
const { getInvoiceEmailPreferences, paidInvoiceForEmail, queueInvoiceEmail, updateInvoiceEmailPreferences } = await import('../backend/functions/_backend/utils/invoice_email')
const { sendInvoiceEmail } = await import('../cloudflare_workers/api/triggers/invoice_email')
const c = { env: { WEBAPP_URL: 'https://console.example.com' }, get: () => 'test' } as unknown as Context
const billing = { customerId: 'cus_example', stripe: { customers: { retrieve: mocks.retrieve } } } as unknown as InAppBillingContext
function event(type = 'invoice.paid', changes = {}) {
  return { type, data: { object: { id: 'in_example', customer: 'cus_example', number: 'EXAMPLE-01', status: 'paid', amount_paid: 1400, customer_email: 'billing@example.com', ...changes } } } as Stripe.Event
}
const ORG_ID = '22222222-2222-4222-8222-222222222222'
const delivery = { id: '11111111-1111-4111-8111-111111111111', org_id: ORG_ID, customer_id: 'cus_example', billing_account: 'ee', invoice_id: 'in_example', recipients: ['one@example.com', 'two@example.com'], accepted_recipients: [] as string[], completed_at: null as string | null, enabled: true }
beforeEach(() => {
  vi.resetAllMocks()
  mocks.pool.mockResolvedValue(mockPgClient(mocks.query))
  mocks.retrieve.mockResolvedValue({ email: 'stripe-billing@example.com' })
  mocks.query.mockResolvedValue({ rows: [] })
  mocks.send.mockResolvedValue('accepted')
  mocks.document.mockResolvedValue({ status: 'paid', number: 'EXAMPLE-01', summary: '€14.00 paid' })
  mocks.pdf.mockResolvedValue('JVBERi0=')
})

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

describe('invoice email preferences', () => {
  it('returns stored preferences after a Stripe failure without holding a DB client during the lookup', async () => {
    let rejectLookup!: (error: Error) => void
    mocks.retrieve.mockImplementation(() => new Promise((_resolve, reject) => { rejectLookup = reject }))
    mocks.query.mockResolvedValue({ rows: [{ enabled: false, recipients: ['invoices@example.com'], management_email: 'management@example.com' }] })
    const loading = getInvoiceEmailPreferences(c, ORG_ID, billing)
    expect.soft(mocks.pool).not.toHaveBeenCalled()
    rejectLookup(new Error('Stripe request timed out'))
    await expect(loading).resolves.toEqual({ enabled: false, recipients: ['invoices@example.com'], defaultEmail: 'management@example.com' })
    expect(mocks.retrieve).toHaveBeenCalledWith('cus_example', {}, { timeout: 3000, maxNetworkRetries: 0 })
    expect(mocks.close).toHaveBeenCalledOnce()
  })
  it.each([{ deleted: true }, { email: null }, { email: '' }, { email: '   ' }])('uses the management mailbox when Stripe has no usable email (%j)', async (customer) => {
    mocks.retrieve.mockResolvedValue(customer)
    mocks.query.mockResolvedValue({ rows: [{ enabled: true, recipients: [], management_email: 'management@example.com' }] })
    await expect(getInvoiceEmailPreferences(c, ORG_ID, billing)).resolves.toEqual({ enabled: true, recipients: [], defaultEmail: 'management@example.com' })
  })
  it('prefers the Stripe billing email when available', async () => {
    mocks.retrieve.mockResolvedValue({ email: ' stripe-billing@example.com ' })
    mocks.query.mockResolvedValue({ rows: [{ enabled: true, recipients: [], management_email: 'management@example.com' }] })
    expect((await getInvoiceEmailPreferences(c, ORG_ID, billing)).defaultEmail).toBe('stripe-billing@example.com')
  })
  it('still rejects a preferences database failure and releases the client', async () => {
    mocks.query.mockRejectedValue(new Error('Preferences database unavailable'))
    await expect(getInvoiceEmailPreferences(c, ORG_ID, billing)).rejects.toThrow('Preferences database unavailable')
    expect(mocks.close).toHaveBeenCalledOnce()
  })
  it('accepts up to five mailboxes without verification and normalizes duplicates', () => {
    expect(invoiceEmailPreferencesSchema.parse({ enabled: true, recipients: [' BILLING@example.com ', 'billing@example.com'] }).recipients).toEqual(['billing@example.com'])
    expect(invoiceEmailPreferencesSchema.safeParse({ enabled: true, recipients: Array.from({ length: 5 }, (_, i) => `account${i}@example.com`) }).success).toBe(true)
  })
  it.each([['bad'], ['bad@example.com\nBcc: other@example.com'], Array.from({ length: 6 }, (_, i) => `account${i}@example.com`)])('rejects invalid or excessive recipients %j', async (...recipients) => {
    await expect(updateInvoiceEmailPreferences(c, ORG_ID, { enabled: true, recipients })).rejects.toThrow()
    expect(mocks.query).not.toHaveBeenCalled()
  })
  it('allows opt out and empty default recipients', () => {
    expect(invoiceEmailPreferencesSchema.parse({ enabled: false, recipients: [] })).toEqual({ enabled: false, recipients: [] })
  })
  it('rejects unknown keys, overly long emails, and more than 5 entries even with duplicates', () => {
    expect(invoiceEmailPreferencesSchema.safeParse({ enabled: true, recipients: [], extra: true }).success).toBe(false)
    expect(invoiceEmailPreferencesSchema.safeParse({ enabled: true, recipients: [`${'a'.repeat(245)}@example.com`] }).success).toBe(false)
    expect(invoiceEmailPreferencesSchema.safeParse({ enabled: true, recipients: Array.from({ length: 6 }, () => 'dup@example.com') }).success).toBe(false)
  })
})
describe('paid invoice dispatch', () => {
  it.each(['invoice.paid', 'invoice.payment_succeeded'])('accepts %s for subscriptions and one-off credits', (type) => {
    expect(paidInvoiceForEmail(event(type))).not.toBeNull()
  })
  it.each([event('invoice.created'), event('invoice.paid', { status: 'open' }), event('invoice.paid', { amount_paid: 0 }), event('invoice.paid', { number: null })])('ignores unpaid and trial invoices', async (e) => {
    await queueInvoiceEmail(c, ORG_ID, 'ee', e)
    expect(mocks.query).not.toHaveBeenCalled()
  })
  it('does not enqueue repeated or opted-out invoices', async () => {
    await queueInvoiceEmail(c, ORG_ID, 'ee', event())
    expect(mocks.query).toHaveBeenCalledTimes(1)
    mocks.query.mockResolvedValue({ rows: [{ id: 'delivery', recipients: [] }] })
    await queueInvoiceEmail(c, ORG_ID, 'ee', event())
    expect(mocks.query).toHaveBeenCalledTimes(2)
  })
  it('enqueues a durable delivery on the existing email queue', async () => {
    mocks.query.mockResolvedValueOnce({ rows: [{ id: 'delivery', recipients: ['billing@example.com'] }] })
    await queueInvoiceEmail(c, ORG_ID, 'us', event())
    expect(mocks.query.mock.calls[1][1]).toEqual([JSON.stringify({ function_name: 'send_email', function_type: 'cloudflare', payload: { invoice_delivery_id: 'delivery' } })])
  })
})
describe('invoice delivery retries', () => {
  function returnDelivery(row = delivery) {
    mocks.query.mockImplementation(async (sql: string) => ({ rows: sql.includes('FOR UPDATE OF d') ? [row] : [] }))
  }
  it('attaches the PDF and sends separately to each mailbox', async () => {
    returnDelivery()
    await sendInvoiceEmail(c, delivery.id)
    expect(mocks.send).toHaveBeenCalledTimes(2)
    expect(mocks.send).toHaveBeenCalledWith(c, 'one@example.com', expect.objectContaining({ attachments: [{ filename: 'invoice-EXAMPLE-01.pdf', content: 'JVBERi0=', type: 'application/pdf', disposition: 'attachment' }] }), expect.anything())
  })
  it('persists partial acceptance before failing so retries skip successful recipients', async () => {
    returnDelivery()
    mocks.send.mockRejectedValueOnce(new Error('temporary')).mockResolvedValueOnce('accepted')
    await expect(sendInvoiceEmail(c, delivery.id)).rejects.toThrow('one or more recipients')
    expect(mocks.query.mock.calls.at(-1)?.[1]).toEqual(['{"two@example.com"}', true, delivery.id])
    returnDelivery({ ...delivery, accepted_recipients: ['two@example.com'] } as typeof delivery)
    mocks.send.mockClear()
    await sendInvoiceEmail(c, delivery.id)
    expect(mocks.send).toHaveBeenCalledTimes(1)
    expect(mocks.send.mock.calls[0][1]).toBe('one@example.com')
  })
  it('does not send a late PDF after preparation times out', async () => {
    vi.useFakeTimers()
    returnDelivery()
    let finish!: (value: string) => void
    mocks.pdf.mockImplementation(() => new Promise<string>((resolve) => { finish = resolve }))
    const operation = sendInvoiceEmail(c, delivery.id)
    const assertion = expect(operation).rejects.toThrow('timed out')
    await vi.advanceTimersByTimeAsync(20001)
    await assertion
    finish('JVBERi0=')
    await Promise.resolve()
    expect(mocks.send).not.toHaveBeenCalled()
  })
  it('renders with the static files deployed with this worker', async () => {
    returnDelivery()
    const ASSETS = { fetch: vi.fn() }
    await sendInvoiceEmail({ ...c, env: { ...c.env, ASSETS } } as unknown as Context, delivery.id)
    expect(mocks.pdf.mock.lastCall?.[2]).toBe('https://console.example.com')
    expect(mocks.pdf.mock.lastCall?.[3]).toMatchObject({ workerAssets: ASSETS })
  })
  describe('when the CJK font did not load', () => {
    const queued = (headers: Record<string, string>) => ({ ...c, req: { header: (name: string) => headers[name] } }) as unknown as Context
    beforeEach(() => {
      returnDelivery()
      mocks.pdf.mockImplementation(async (_document, _billingUrl, _origin, { onMissing }: { onMissing: () => void }) => {
        onMissing()
        return 'JVBERi0='
      })
    })
    it.each(['1', '4'])('leaves the email to a queue retry on read %s of 5', async (readCount) => {
      await expect(sendInvoiceEmail(queued({ 'x-capgo-queue-read-count': readCount, 'x-capgo-queue-max-reads': '5' }), delivery.id)).rejects.toThrow('Invoice CJK font unavailable')
      expect(mocks.send).not.toHaveBeenCalled()
      // Nothing is written after the delivery is read, so the retry sees it as not sent.
      expect(mocks.query.mock.calls.at(-1)?.[0]).toContain('FOR UPDATE OF d')
    })
    it.each([['on the last queue read', { 'x-capgo-queue-read-count': '5', 'x-capgo-queue-max-reads': '5' }], ['outside the queue', {}]])('sends the email and logs its delivery %s', async (_case, headers) => {
      const error = vi.spyOn(console, 'error').mockImplementation(() => {})
      await sendInvoiceEmail(queued(headers as Record<string, string>), delivery.id)
      expect(mocks.send).toHaveBeenCalledTimes(2)
      expect(error.mock.calls.flat()).toEqual(['requestId', 'test', 'message', 'invoice email rendered without the CJK font', 'invoiceDeliveryId', delivery.id])
    })
  })
  it('skips completed deliveries and honors an opt-out while queued', async () => {
    returnDelivery({ ...delivery, completed_at: '2026-01-01T00:00:00.000Z' } as typeof delivery)
    await sendInvoiceEmail(c, delivery.id)
    returnDelivery({ ...delivery, enabled: false })
    await sendInvoiceEmail(c, delivery.id)
    expect(mocks.send).not.toHaveBeenCalled()
    expect(mocks.document).not.toHaveBeenCalled()
  })
  it('completes invoice delivery without retrying when a recipient is suppressed', async () => {
    returnDelivery()
    mocks.send
      .mockRejectedValueOnce(new Error('[pg:E_RECIPIENT_SUPPRESSED] Cannot send emails to this recipient.'))
      .mockResolvedValueOnce('accepted')
    await expect(sendInvoiceEmail(c, delivery.id)).resolves.toBeUndefined()
    expect(mocks.query.mock.calls.at(-1)?.[1]).toEqual(['{"two@example.com"}', false, delivery.id])
  })
  it('still retries when one invoice recipient is suppressed and another hits a transient error', async () => {
    returnDelivery()
    mocks.send
      .mockRejectedValueOnce(Object.assign(new Error('suppressed'), { code: 'E_RECIPIENT_SUPPRESSED' }))
      .mockRejectedValueOnce(new Error('temporary'))
    await expect(sendInvoiceEmail(c, delivery.id)).rejects.toThrow('one or more recipients')
    expect(mocks.query.mock.calls.at(-1)?.[1]).toEqual(['{}', true, delivery.id])
  })
})
