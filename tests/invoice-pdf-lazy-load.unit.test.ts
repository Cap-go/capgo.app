import { readFileSync } from 'node:fs'
import { afterEach, expect, it, vi } from 'vitest'
import { renderInvoiceAttachment } from '../cloudflare_workers/api/email_templates/invoice_pdf'
import { buildInvoiceDocument } from '../backend/functions/_backend/utils/invoice_document'
import { exampleAccount, exampleInvoice, exampleLines } from './fixtures/invoices/example'

// pdfmake is imported on first use. If that import fails, the delivery must fail
// (and be retried by the queue), not hang or send an email without the invoice.
vi.mock('pdfmake/build/pdfmake', () => {
  throw new Error('pdfmake failed to load')
})

afterEach(() => vi.unstubAllGlobals())

it('rejects when the PDF library cannot be loaded', async () => {
  vi.stubGlobal('fetch', vi.fn(async (url: URL) => new Response(readFileSync(`public${url.pathname}`))))
  const document = buildInvoiceDocument(exampleInvoice, exampleAccount, exampleLines, [], new Map())
  await expect(renderInvoiceAttachment(document, 'https://console.example.com/settings/organization/billing', 'https://console.example.com'))
    .rejects
    .toThrow()
})
