import type { InvoiceDocument } from '../backend/functions/shared/invoice-document'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { getDocument, OPS } from 'pdfjs-dist/legacy/build/pdf.mjs'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { renderInvoiceAttachment } from '../cloudflare_workers/api/email_templates/invoice_pdf'
import { downloadInvoicePdf } from '../src/services/invoicePdf'

const saved = vi.hoisted(() => ({ blob: undefined as Blob | undefined }))
vi.mock('../src/utils/downloadBlob', () => ({ downloadBlob: (blob: Blob) => { saved.blob = blob } }))

const CJK_FONT = '/invoice/NotoSansCJKsc-Regular-subset.otf'
const latin: InvoiceDocument = {
  number: 'EXAMPLE1-00042',
  issued: 'November 1, 2026',
  due: null,
  status: 'paid',
  summary: '€14.64 paid November 1, 2026',
  seller: ['Capgo', 'Digital shift OU', 'sepapaja tn 6', '15551 Tallinn', 'Estonia'],
  customer: ['Société Exemple', 'Łódź 1', 'Αθήνα', 'Москва', 'Italy', 'billing@example.com', 'IT VAT IT00000000000'],
  fields: [{ name: 'PO number', value: 'PO-1' }],
  description: 'Example description',
  lines: [{ description: 'Solo (monthly)', period: 'Nov 1, 2026', quantity: '1', unitPrice: '€12.00', amount: '€12.00', tax: '22%' }],
  totals: [{ label: 'Total', amount: '€14.64' }, { label: 'Amount paid', amount: '€14.64', strong: true }],
  notes: ['Thank you'],
}
const requested: string[] = []

const renderers = {
  'console download': async (invoice: InvoiceDocument) => {
    await downloadInvoicePdf(invoice, 'org_example')
    return new Uint8Array(await saved.blob!.arrayBuffer())
  },
  'email attachment': async (invoice: InvoiceDocument) =>
    new Uint8Array(Buffer.from(await renderInvoiceAttachment(invoice, 'https://console.example.com/settings/organization/billing?oid=org_example', 'https://console.example.com'), 'base64')),
}

// Every glyph drawn on every page: its text, its glyph ID in the embedded font and that font's name.
async function drawnGlyphs(data: Uint8Array) {
  const task = getDocument({ data, fontExtraProperties: true })
  const pdf = await task.promise
  try {
    const glyphs: { text: string, id: number, font: string }[] = []
    for (let number = 1; number <= pdf.numPages; number++) {
      const page = await pdf.getPage(number)
      const operators = await page.getOperatorList()
      let font = ''
      operators.fnArray.forEach((operator, i) => {
        if (operator === OPS.setFont)
          font = page.commonObjs.get(operators.argsArray[i][0]).name
        if (operator === OPS.showText) {
          for (const glyph of operators.argsArray[i][0]) {
            if (typeof glyph === 'object' && glyph)
              glyphs.push({ text: glyph.unicode, id: glyph.originalCharCode, font })
          }
        }
      })
    }
    return glyphs
  }
  finally {
    await task.destroy()
  }
}

beforeEach(() => {
  requested.length = 0
  vi.useFakeTimers({ toFake: ['Date'], now: Date.UTC(2026, 10, 1) })
  vi.stubGlobal('window', { location: { origin: 'https://console.example.com' } })
  vi.stubGlobal('fetch', vi.fn(async (url: URL) => {
    requested.push(url.pathname)
    return new Response(readFileSync(`public${url.pathname}`))
  }))
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe.each(Object.entries(renderers))('invoice fonts in the %s', (_, render) => {
  it('draws Chinese, Japanese and Korean customer text with real glyphs', async () => {
    const values = {
      customer: ['示例科技有限公司 (Example Tech)', '範例科技股份有限公司', '株式会社サンプル', '예시 주식회사', '100000 北京市朝阳区示例路1号'],
      field: ['采购订单', '编号一'],
      description: '发票说明',
      line: '订阅服务（每月）',
      note: '备注：谢谢惠顾。',
    }
    const glyphs = await drawnGlyphs(await render({
      ...latin,
      customer: values.customer,
      fields: [{ name: values.field[0], value: values.field[1] }],
      description: values.description,
      lines: [{ ...latin.lines[0], description: values.line }],
      notes: [values.note],
    }))
    // Glyph 0 is .notdef, the square box.
    expect(glyphs.filter(glyph => glyph.id === 0)).toEqual([])
    const text = glyphs.map(glyph => glyph.text).join('')
    for (const value of [...values.customer, ...values.field, values.description, values.line, values.note])
      expect(text.replaceAll(' ', '')).toContain(value.replaceAll(' ', ''))
    expect(new Set(glyphs.filter(glyph => /[\u3000-\u9FFF\uAC00-\uD7AF\uFF00-\uFFEF]/.test(glyph.text)).map(glyph => glyph.font.replace(/^[A-Z]+\+/, '')))).toEqual(new Set(['NotoSansCJKsc-Regular']))
    // Latin text beside CJK text keeps Inter.
    expect(glyphs.filter(glyph => /[a-z]/i.test(glyph.text)).every(glyph => glyph.font.includes('Inter-'))).toBe(true)
    expect(requested.filter(path => path === CJK_FONT)).toHaveLength(1)
  })

  it('draws decomposed, rare and variation-selector characters without boxes', async () => {
    const glyphs = await drawnGlyphs(await render({ ...latin, customer: ['예시'.normalize('NFD'), '𠮷野', '葛\u{E0100}城'] }))
    expect(glyphs.filter(glyph => glyph.id === 0)).toEqual([])
    const text = glyphs.map(glyph => glyph.text).join('')
    for (const value of ['예시', '𠮷野', '葛城'])
      expect(text).toContain(value)
  })

  // The hash was recorded before the CJK font existed. Update it only for an
  // intended layout, Inter or pdfmake change.
  it('keeps Latin, Greek and Cyrillic invoices byte-for-byte unchanged and does not load the CJK font', async () => {
    const pdf = await render(latin)
    expect(createHash('sha256').update(pdf).digest('hex')).toBe('34c340a4f5202efec365069e70dd7e0f150f241541c799a0e8fbd007481d1976')
    expect(requested).not.toContain(CJK_FONT)
    expect(requested).toHaveLength(4)
  })
})
