import type { InvoiceDocument } from '../backend/functions/shared/invoice-document'
import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { getDocument, OPS } from 'pdfjs-dist/legacy/build/pdf.mjs'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { invoiceAssetFilesFor, invoicePdfDefinition } from '../backend/functions/shared/invoice-pdf'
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
let cjkFontResponse: (() => Promise<Response>) | undefined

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
  cjkFontResponse = undefined
  vi.useFakeTimers({ toFake: ['Date'], now: Date.UTC(2026, 10, 1) })
  vi.stubGlobal('window', { location: { origin: 'https://console.example.com' } })
  vi.stubGlobal('fetch', vi.fn(async (url: URL) => {
    requested.push(url.pathname)
    if (url.pathname === CJK_FONT && cjkFontResponse)
      return await cjkFontResponse()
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

  it('draws common CJK symbols and keeps compatibility ideographs of legal names', async () => {
    // Compatibility ideographs are escaped: an editor could normalize them.
    const values = ['⑩⑴⒈∥─◎①', '\uFA19\uFA10\u{2F804}', 'か゛', 'が']
    const glyphs = await drawnGlyphs(await render({ ...latin, customer: [...values.slice(0, 3), 'が'.normalize('NFD')] }))
    expect(glyphs.filter(glyph => glyph.id === 0)).toEqual([])
    const text = glyphs.map(glyph => glyph.text).join('')
    for (const value of values)
      expect(text).toContain(value)
  })

  it.each([
    ['is missing', async () => new Response('', { status: 404 })],
    ['is answered with the console page', async () => new Response('<!DOCTYPE html><html></html>', { headers: { 'content-type': 'text/html' } })],
    ['cannot be fetched', async () => { throw new DOMException('Timed out', 'TimeoutError') }],
  ])('still renders the invoice when the CJK font %s', async (_case, response) => {
    cjkFontResponse = response
    const glyphs = await drawnGlyphs(await render({ ...latin, customer: ['示例 Example Tech'] }))
    expect(glyphs.map(glyph => glyph.text).join('')).toContain('Example Tech')
    expect(glyphs.filter(glyph => glyph.id === 0)).toHaveLength(2)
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

describe('missing CJK font reports', () => {
  it('tells the console that characters are missing only when the font did not load', async () => {
    const cjk = { ...latin, customer: ['示例'] }
    expect(await downloadInvoicePdf(latin, 'org_example')).toBe(false)
    expect(await downloadInvoicePdf(cjk, 'org_example')).toBe(false)
    cjkFontResponse = async () => new Response('', { status: 404 })
    expect(await downloadInvoicePdf(cjk, 'org_example')).toBe(true)
  })
  it('tells the email sender, which can refuse to send the invoice', async () => {
    const attachment = (invoice: InvoiceDocument, onMissing: () => void) => renderInvoiceAttachment(invoice, 'https://console.example.com', 'https://console.example.com', onMissing)
    const onMissing = vi.fn()
    const cjk = { ...latin, customer: ['示例'] }
    await attachment(latin, onMissing)
    await attachment(cjk, onMissing)
    expect(onMissing).not.toHaveBeenCalled()
    cjkFontResponse = async () => new Response('', { status: 503 })
    await attachment(cjk, onMissing)
    expect(onMissing).toHaveBeenCalledOnce()
    await expect(attachment(cjk, () => { throw new Error('retry') })).rejects.toThrow('retry')
  })
})

// Code points of a font, from the 32-bit (format 12) subtable of its cmap.
function fontCharacters(file: string) {
  const data = readFileSync(`public/invoice/${file}`)
  const tables = Array.from({ length: data.readUInt16BE(4) }, (_, i) => 12 + i * 16)
  const cmap = data.readUInt32BE(tables.find(at => data.toString('latin1', at, at + 4) === 'cmap')! + 8)
  const subtables = Array.from({ length: data.readUInt16BE(cmap + 2) }, (_, i) => cmap + data.readUInt32BE(cmap + 8 + i * 8))
  const table = subtables.find(at => data.readUInt16BE(at) === 12)!
  const characters = new Set<number>()
  for (let i = 0; i < data.readUInt32BE(table + 12); i++) {
    const group = table + 16 + i * 12
    for (let code = data.readUInt32BE(group); code <= data.readUInt32BE(group + 4); code++)
      characters.add(code)
  }
  return characters
}

describe('CJK font coverage', () => {
  const cjk = fontCharacters('NotoSansCJKsc-Regular-subset.otf')
  const inter = ['Regular', 'Medium', 'SemiBold'].map(weight => fontCharacters(`Inter-${weight}.ttf`))
  // Whether the renderer sends this character to the CJK font.
  const isCjkText = (code: number) => invoiceAssetFilesFor({ ...latin, customer: [String.fromCodePoint(code)] }).length > 4

  it('sends every character of the CJK font to it, and none that Inter draws', () => {
    expect(cjk.size).toBeGreaterThan(43_000)
    expect([...cjk].filter(code => !isCjkText(code))).toEqual([])
    for (const characters of inter)
      expect([...characters].filter(isCjkText)).toEqual([])
  })
  it('keeps the compatibility ideographs the font draws and normalizes the others', () => {
    const ideographs = [...Array.from({ length: 0x200 }, (_, i) => 0xF900 + i), ...Array.from({ length: 0x220 }, (_, i) => 0x2F800 + i)]
      .filter(code => String.fromCodePoint(code).normalize('NFC') !== String.fromCodePoint(code))
    const printed = (code: number) => {
      const definition = JSON.stringify(invoicePdfDefinition({ ...latin, customer: [`<${String.fromCodePoint(code)}>`] }).content)
      return /"<"\},\{"text":"([^"]+)"/.exec(definition)?.[1]
    }
    expect(ideographs.filter(code => code > 0xFFFF && cjk.has(code))).toHaveLength(55)
    for (const code of ideographs) {
      const character = String.fromCodePoint(code)
      expect(printed(code), `U+${code.toString(16)}`).toBe(cjk.has(code) ? character : character.normalize('NFC'))
    }
  })
  it('draws every GB2312 character', () => {
    const decoder = new TextDecoder('gb2312')
    const missing: string[] = []
    // Rows 1 to 9 are symbols, 16 to 87 are ideographs; the rest is unassigned.
    for (let row = 0xA1; row <= 0xF7; row++) {
      for (let cell = 0xA1; cell <= 0xFE; cell++) {
        const character = decoder.decode(Uint8Array.of(row, cell))
        const code = character.codePointAt(0)!
        const assigned = [...character].length === 1 && code !== 0xFFFD && !(code >= 0xE000 && code <= 0xF8FF)
        if (assigned && !cjk.has(code) && !inter[0].has(code))
          missing.push(character)
      }
    }
    expect(missing).toEqual([])
  })
})
