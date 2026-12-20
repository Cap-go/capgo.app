import type Stripe from 'stripe'
import { readFileSync } from 'node:fs'
import { mkdir, writeFile } from 'node:fs/promises'
import pdfMake from 'pdfmake/build/pdfmake'
import { invoiceAssetFiles, invoiceFonts, invoicePdfDefinition } from '../src/services/invoicePdf'
import { buildInvoiceDocument } from '../supabase/functions/_backend/utils/invoice_document'
import { exampleAccount, exampleInvoice, exampleLines, exampleRate } from '../tests/fixtures/invoices/example'

const assets = Object.fromEntries(invoiceAssetFiles.map(name => [name, readFileSync(`public/invoice/${name}`).toString('base64')]))

const document = buildInvoiceDocument(exampleInvoice, exampleAccount, exampleLines, [{ type: 'eu_vat', value: 'EE000000000' } as Stripe.TaxId], new Map([[exampleRate.id, exampleRate]]))
document.notes.push('Illustrative comparison - fictional customer, number and amounts')
const definition = invoicePdfDefinition(document)
const pdf = pdfMake.createPdf(definition, undefined, invoiceFonts, assets)
const buffer = await new Promise<Uint8Array>(resolve => pdf.getBuffer(resolve))
await mkdir('.context/pr-screenshots/owned-invoices', { recursive: true })
await writeFile('.context/pr-screenshots/owned-invoices/after.pdf', buffer)
console.log('Generated fictional invoice example')
