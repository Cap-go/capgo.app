import type { InvoiceDocument } from '../../../backend/functions/shared/invoice-document.ts'
import { Buffer } from 'node:buffer'
import pdfMake from 'pdfmake/build/pdfmake'
import { hasInvoiceCjkFont, invoiceAssetFilesFor, invoiceCjkFontFile, invoiceFontsFor, invoicePdfDefinition } from '../../../backend/functions/shared/invoice-pdf.ts'
import { cloudlogErr } from '../../../backend/functions/_backend/utils/logging.ts'

export async function renderInvoiceAttachment(document: InvoiceDocument, billingUrl: string, assetOrigin: string) {
  const loadAsset = async (name: string) => {
    const response = await fetch(new URL(`/invoice/${name}`, assetOrigin), { signal: AbortSignal.timeout(8000) })
    if (!response.ok)
      throw new Error('Invoice asset unavailable')
    return [name, Buffer.from(await response.arrayBuffer()).toString('base64')]
  }
  const files = invoiceAssetFilesFor(document)
  const assets = Object.fromEntries(await Promise.all(files.map(name =>
    name === invoiceCjkFontFile ? loadAsset(name).catch(() => [name, '']) : loadAsset(name))))
  // Send the invoice with boxes instead of CJK text rather than lose the email when the
  // queue runs out of retries. The console download draws the text once the font is live.
  if (files.includes(invoiceCjkFontFile) && !hasInvoiceCjkFont(assets))
    cloudlogErr({ message: 'invoice email rendered without the CJK font', assetOrigin })
  const stream = pdfMake.createPdf(invoicePdfDefinition(document, billingUrl), undefined, invoiceFontsFor(assets), assets).getStream()
  return await new Promise<string>((resolve, reject) => {
    const chunks: Uint8Array[] = []
    const timer = setTimeout(() => {
      reject(new Error('Invoice PDF rendering timed out'))
      stream.destroy()
    }, 10000)
    stream.on('data', (chunk: Uint8Array) => chunks.push(chunk))
    stream.on('error', (error: Error) => {
      clearTimeout(timer)
      reject(error)
    })
    stream.on('end', () => {
      clearTimeout(timer)
      resolve(Buffer.concat(chunks).toString('base64'))
    })
    stream.end()
  })
}

