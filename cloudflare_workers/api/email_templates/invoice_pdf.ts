import type { InvoiceDocument } from '../../../backend/functions/shared/invoice-document.ts'
import { Buffer } from 'node:buffer'
import { hasInvoiceCjkFont, invoiceAssetFilesFor, invoiceCjkFontFile, invoiceFontsFor, invoicePdfDefinition } from '../../../backend/functions/shared/invoice-pdf.ts'

interface CjkFontOptions {
  /** Static files deployed with this worker. Without them (self-host) the font comes from assetOrigin. */
  workerAssets?: { fetch: (url: URL, init: { signal: AbortSignal }) => Promise<Response> }
  /** Without the font the invoice renders with boxes, unless this throws. */
  onMissing?: () => void
}

export async function renderInvoiceAttachment(document: InvoiceDocument, billingUrl: string, assetOrigin: string, { workerAssets, onMissing }: CjkFontOptions = {}) {
  const loadAsset = async (name: string) => {
    const url = new URL(`/invoice/${name}`, assetOrigin)
    const init = { signal: AbortSignal.timeout(8000) }
    const response = await (workerAssets && name === invoiceCjkFontFile ? workerAssets.fetch(url, init) : fetch(url, init))
    if (!response.ok)
      throw new Error('Invoice asset unavailable')
    return [name, Buffer.from(await response.arrayBuffer()).toString('base64')]
  }
  const files = invoiceAssetFilesFor(document)
  const assets = Object.fromEntries(await Promise.all(files.map(name =>
    name === invoiceCjkFontFile ? loadAsset(name).catch(() => [name, '']) : loadAsset(name))))
  if (files.includes(invoiceCjkFontFile) && !hasInvoiceCjkFont(assets))
    onMissing?.()
  // Loaded on first use: at the top it ran at every start of the API Worker.
  const { default: pdfMake } = await import('pdfmake/build/pdfmake')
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
