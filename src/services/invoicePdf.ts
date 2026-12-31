import type { InvoiceDocument } from '../../backend/functions/shared/invoice-document'
import { getConsoleApiHost } from '~/services/consoleApiHost'
import { downloadBlob } from '~/utils/downloadBlob'
import { hasInvoiceCjkFont, invoiceAssetFilesFor, invoiceCjkFontFile, invoiceFontsFor, invoicePdfDefinition } from '../../backend/functions/shared/invoice-pdf'

export { invoiceAssetFiles, invoiceFonts, invoicePdfDefinition } from '../../backend/functions/shared/invoice-pdf'

// The API serves the CJK font, so that the console build and the mobile apps do not carry it. It is
// about 7 MB compressed, so a slow connection gets more time for it. An empty answer stands for a
// font that did not load: the invoice is still worth downloading.
async function fetchCjkFont() {
  try {
    const url = new URL(`${getConsoleApiHost().replace(/\/$/, '')}/invoice/${invoiceCjkFontFile}`, window.location.origin)
    const response = await fetch(url, { signal: AbortSignal.timeout(180_000) })
    if (response.ok)
      return new Response(await response.arrayBuffer())
  }
  catch {}
  return new Response()
}

// Resolves to true when the PDF was saved with boxes for its CJK text, because the font did not load.
export async function downloadInvoicePdf(invoice: InvoiceDocument, orgId: string, canDownload: () => boolean = () => true) {
  if (!canDownload())
    return
  const files = invoiceAssetFilesFor(invoice)
  const [{ default: pdfMake }, loaded] = await Promise.all([
    import('pdfmake/build/pdfmake'),
    Promise.all(files.map(async (name) => {
      const url = new URL(`/invoice/${name}`, window.location.origin)
      const response = await (name === invoiceCjkFontFile ? fetchCjkFont() : fetch(url, { signal: AbortSignal.timeout(30_000) }))
      if (!response.ok)
        throw new Error(`Failed to load invoice asset: ${name}`)
      const bytes = new Uint8Array(await response.arrayBuffer())
      if (typeof bytes.toBase64 === 'function')
        return [name, bytes.toBase64()]
      let binary = ''
      for (const byte of bytes)
        binary += String.fromCodePoint(byte)
      return [name, btoa(binary)]
    })),
  ])
  if (!canDownload())
    return
  const assets = Object.fromEntries(loaded)
  const billingUrl = new URL('/settings/organization/billing', window.location.origin)
  billingUrl.searchParams.set('oid', orgId)
  // Assets are already local. The synchronous stream API exposes font/layout
  // failures that pdfmake's callback-only download API otherwise swallows.
  const stream = pdfMake.createPdf(invoicePdfDefinition(invoice, billingUrl.toString()), undefined, invoiceFontsFor(assets), assets).getStream()
  let timeout: ReturnType<typeof setTimeout> | undefined
  let blob: Blob
  try {
    blob = await new Promise<Blob>((resolve, reject) => {
      const chunks: Uint8Array<ArrayBuffer>[] = []
      stream.on('data', (chunk: Uint8Array) => chunks.push(new Uint8Array(chunk)))
      stream.on('error', reject)
      stream.on('end', () => resolve(new Blob(chunks, { type: 'application/pdf' })))
      timeout = setTimeout(() => {
        reject(new Error('Invoice PDF rendering timed out'))
        stream.destroy()
      }, 60_000)
      stream.end()
    })
  }
  finally {
    clearTimeout(timeout)
  }
  if (!canDownload())
    return
  downloadBlob(blob, `invoice-${invoice.number.replace(/[^\w-]/g, '_')}.pdf`)
  return files.includes(invoiceCjkFontFile) && !hasInvoiceCjkFont(assets)
}
