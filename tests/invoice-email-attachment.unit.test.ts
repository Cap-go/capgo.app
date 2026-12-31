import type { Context } from 'hono'
import { readFileSync } from 'node:fs'
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs'
import { afterEach, expect, it, vi } from 'vitest'
import { renderInvoiceAttachment } from '../cloudflare_workers/api/email_templates/invoice_pdf'
import { buildInvoiceDocument } from '../backend/functions/_backend/utils/invoice_document'
import { sendInvoiceEmail } from '../cloudflare_workers/api/triggers/invoice_email'
import { exampleAccount, exampleInvoice, exampleLines, exampleRate } from './fixtures/invoices/example'
import { mockPgClient } from './support/reylo-mock-client.ts'

const mocks = vi.hoisted(() => ({ query: vi.fn(), send: vi.fn(), stripe: vi.fn() }))
vi.mock('../backend/functions/_backend/utils/pg.ts', () => ({
  getPgClient: vi.fn(),
  closeClient: vi.fn(),
  withPgTransaction: async (_pool: unknown, run: (client: unknown) => Promise<void>) => run(mockPgClient(mocks.query)),
}))
vi.mock('../backend/functions/_backend/utils/utils.ts', async importOriginal => ({ ...await importOriginal<object>(), getEnv: () => 'https://console.example.com' }))
vi.mock('../backend/functions/_backend/utils/stripe.ts', () => ({ getStripe: mocks.stripe }))
vi.mock('../cloudflare_workers/api/email_templates/send.ts', async importOriginal => ({ ...await importOriginal<object>(), sendCloudflareEmail: mocks.send }))

async function pdfText(content: string) {
  const task = getDocument({ data: Uint8Array.from(Buffer.from(content, 'base64')) })
  const pdf = await task.promise
  try {
    const page = await pdf.getPage(1)
    return (await page.getTextContent()).items.filter(item => 'str' in item).map(item => item.str).join(' ')
  }
  finally {
    await task.destroy()
  }
}

afterEach(() => vi.unstubAllGlobals())
// pdfmake sets this global when it runs. Keep this test first: the others load it.
it('does not run pdfmake before an invoice is rendered', () => {
  expect(renderInvoiceAttachment).toBeTypeOf('function')
  expect('pdfMake' in globalThis).toBe(false)
})
it('attaches a readable PDF with the same invoice number and content as console downloads', async () => {
  vi.stubGlobal('fetch', vi.fn(async (url: URL) => new Response(readFileSync(`public${url.pathname}`))))
  const document = buildInvoiceDocument(exampleInvoice, exampleAccount, exampleLines, [], new Map())
  const content = await renderInvoiceAttachment(document, 'https://example.com/billing', 'https://example.com')
  const text = await pdfText(content)
  expect(text).toContain(document.number)
  expect(text).toContain(document.summary)
})
it('fails delivery when a required PDF asset cannot be loaded', async () => {
  vi.stubGlobal('fetch', vi.fn(async () => new Response('', { status: 503 })))
  const document = buildInvoiceDocument(exampleInvoice, exampleAccount, exampleLines, [], new Map())
  await expect(renderInvoiceAttachment(document, 'https://example.com/billing', 'https://example.com')).rejects.toThrow('Invoice asset unavailable')
})
it.each([
  ['approved', { capgo_approved_billing_country: 'IT' }, ['Updated Example Company', '456 Example Avenue', 'IT VAT IT00000000001'], ['Example Studio Ltd', '1 Example Road', 'GB VAT GB000000000']],
  ['unapproved', {}, ['Example Studio Ltd', '1 Example Road', 'GB VAT GB000000000'], ['Updated Example Company', '456 Example Avenue', 'IT VAT IT00000000001']],
])('emails one consistent customer identity after an %s move from the UK to Italy', async (_, metadata, present, absent) => {
  vi.stubGlobal('fetch', vi.fn(async (url: URL) => new Response(readFileSync(`public${url.pathname}`))))
  mocks.send.mockReset().mockResolvedValue('accepted')
  mocks.query.mockReset().mockResolvedValue({ rows: [] })
  const delivery = { id: '11111111-1111-4111-8111-111111111111', org_id: '22222222-2222-4222-8222-222222222222', customer_id: 'cus_example', billing_account: 'ee', invoice_id: 'in_example', recipients: ['one@example.com'], accepted_recipients: [], completed_at: null, enabled: true }
  mocks.query.mockImplementation(async (sql: unknown) => ({ rows: JSON.stringify(sql).includes('FOR UPDATE') ? [delivery] : [] }))
  mocks.stripe.mockReturnValue({
    invoices: {
      retrieve: async () => ({ ...exampleInvoice, status: 'paid', amount_paid: 1464, amount_remaining: 0, metadata, customer_name: 'Example Studio Ltd', customer_address: { line1: '1 Example Road', city: 'London', postal_code: 'E1 1AA', country: 'GB' }, customer_tax_ids: [{ type: 'gb_vat', value: 'GB000000000' }] }),
      listLineItems: async function* () { yield* exampleLines },
    },
    customers: {
      retrieve: async () => ({ id: 'cus_example', name: 'Updated Example Company', address: { line1: '456 Example Avenue', city: 'Rome', postal_code: '00100', country: 'IT' } }),
      listTaxIds: async function* () { yield { type: 'eu_vat', value: 'IT00000000001' } },
    },
    accounts: { retrieve: async () => exampleAccount },
    taxRates: { retrieve: async () => exampleRate },
  })
  await sendInvoiceEmail({ env: {}, get: () => 'test' } as unknown as Context, delivery.id)
  expect(mocks.send).toHaveBeenCalledOnce()
  const text = await pdfText(mocks.send.mock.calls[0][2].attachments[0].content)
  for (const value of [...present, exampleInvoice.number!])
    expect(text).toContain(value)
  for (const value of absent)
    expect(text).not.toContain(value)
})
