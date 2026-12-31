import type { InvoiceDocument } from '../backend/functions/shared/invoice-document'
import { createHash } from 'node:crypto'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { getDocument, OPS } from 'pdfjs-dist/legacy/build/pdf.mjs'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { invoiceAssetFilesFor, invoicePdfDefinition } from '../backend/functions/shared/invoice-pdf'
import { renderInvoiceAttachment } from '../cloudflare_workers/api/email_templates/invoice_pdf'
import wranglerConfig from '../cloudflare_workers/api/wrangler.config'
import { readWorkerConfigs } from '../scripts/lib/cloudflare-config'
import { downloadInvoicePdf } from '../src/services/invoicePdf'

const saved = vi.hoisted(() => ({ blob: undefined as Blob | undefined }))
vi.mock('../src/utils/downloadBlob', () => ({ downloadBlob: (blob: Blob) => { saved.blob = blob } }))

const CONSOLE = 'https://console.example.com'
const API = 'https://api.example.com'
const CJK_FONT = '/invoice/NotoSansCJKsc-Regular-subset.otf'
const API_ASSETS = 'cloudflare_workers/api/assets'
const latin: InvoiceDocument = {
  number: 'EXAMPLE1-00042',
  issued: 'November 1, 2026',
  due: null,
  status: 'paid',
  summary: '€14.64 paid November 1, 2026',
  seller: ['Capgo', 'Digital shift OU', 'sepapaja tn 6', '15551 Tallinn', 'Estonia'],
  customer: ['Société Example', 'Łódź 1', 'Αθήνα', 'Москва', 'Italy', 'billing@example.com', 'IT VAT IT00000000000'],
  fields: [{ name: 'PO number', value: 'PO-1' }],
  description: 'Example description',
  lines: [{ description: 'Solo (monthly)', period: 'Nov 1, 2026', quantity: '1', unitPrice: '€12.00', amount: '€12.00', tax: '22%' }],
  totals: [{ label: 'Total', amount: '€14.64' }, { label: 'Amount paid', amount: '€14.64', strong: true }],
  notes: ['Thank you'],
}
const requested: string[] = []
// Like Cloudflare: the console and the API worker each serve only their own files.
async function serve(origin: string, directory: string, url: URL) {
  requested.push(`${origin}${url.pathname}`)
  if (url.pathname === CJK_FONT && cjkFontResponse)
    return await cjkFontResponse()
  const file = `${directory}${url.pathname}`
  return existsSync(file) ? new Response(readFileSync(file)) : new Response('', { status: 404 })
}
const workerAssets = { fetch: async (url: URL) => await serve('ASSETS', API_ASSETS, url) }
let cjkFontResponse: (() => Promise<Response>) | undefined

const renderers = {
  'console download': async (invoice: InvoiceDocument) => {
    await downloadInvoicePdf(invoice, 'org_example')
    return new Uint8Array(await saved.blob!.arrayBuffer())
  },
  'email attachment': async (invoice: InvoiceDocument) =>
    new Uint8Array(Buffer.from(await renderInvoiceAttachment(invoice, `${CONSOLE}/settings/organization/billing?oid=org_example`, CONSOLE, { workerAssets }), 'base64')),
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
  vi.stubEnv('VITE_API_HOST', API)
  vi.stubGlobal('window', { location: { origin: CONSOLE, hostname: 'console.example.com' } })
  vi.stubGlobal('fetch', vi.fn(async (url: URL) => await serve(url.origin, url.origin === API ? API_ASSETS : 'public', url)))
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
})

describe.each(Object.entries(renderers))('invoice fonts in the %s', (name, render) => {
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
    expect(requested.filter(url => url.endsWith(CJK_FONT))).toEqual([`${name === 'console download' ? API : 'ASSETS'}${CJK_FONT}`])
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
    expect(createHash('sha256').update(pdf).digest('hex')).toBe('f3a4f7a09453646a7cabd434444a1cf209374a33cb26dcd379368bc1a68f19cc')
    expect(requested).toHaveLength(4)
    expect(requested.every(url => url.startsWith(`${CONSOLE}/invoice/`) && !url.endsWith(CJK_FONT))).toBe(true)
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
    const attachment = (invoice: InvoiceDocument, onMissing: () => void) => renderInvoiceAttachment(invoice, CONSOLE, CONSOLE, { workerAssets, onMissing })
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

describe('where the CJK font is deployed', () => {
  // public/ is copied into dist, which is also the mobile app and its live update bundle.
  it('is not part of the console build or the mobile apps', () => {
    expect(readdirSync('public', { recursive: true }).filter(file => /CJK|\.otf$/i.test(String(file)))).toEqual([])
  })
  it('ships with each API worker version on Cloudflare, readable from the console origin', async () => {
    const configs = await readWorkerConfigs('api')
    const assetsDirectory = (mode: string) => (wranglerConfig as (ctx: { mode: string }) => { assetsDirectory?: string })({ mode }).assetsDirectory
    for (const mode of ['prod', 'preprod']) {
      expect(configs[mode].assets).toEqual({ binding: 'ASSETS', not_found_handling: 'none' })
      expect(assetsDirectory(mode)).toBe('./assets')
    }
    for (const mode of ['local', 'selfhost', 'local_gotrue']) {
      expect(configs[mode].assets).toBeUndefined()
      expect(assetsDirectory(mode)).toBeUndefined()
    }
    expect(existsSync(`${API_ASSETS}${CJK_FONT}`)).toBe(true)
    expect(readFileSync(`${API_ASSETS}/_headers`, 'utf8')).toBe('/invoice/*\n  Access-Control-Allow-Origin: *\n')
  })
  it('comes from the console origin when the worker has no static files (self-host)', async () => {
    await renderInvoiceAttachment({ ...latin, customer: ['示例'] }, CONSOLE, CONSOLE)
    expect(requested).toContain(`${CONSOLE}${CJK_FONT}`)
  })
})

// Code points of a font, from the 32-bit (format 12) subtable of its cmap.
function fontCharacters(path: string) {
  const data = readFileSync(path)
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
  const cjk = fontCharacters(`${API_ASSETS}${CJK_FONT}`)
  const inter = ['Regular', 'Medium', 'SemiBold'].map(weight => fontCharacters(`public/invoice/Inter-${weight}.ttf`))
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
