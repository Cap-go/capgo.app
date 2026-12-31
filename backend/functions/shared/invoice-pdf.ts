import type { Content, TableCell, TDocumentDefinitions } from 'pdfmake/interfaces'
import type { InvoiceDocument } from './invoice-document'

export const invoiceAssetFiles = ['Inter-Regular.ttf', 'Inter-Medium.ttf', 'Inter-SemiBold.ttf', 'capgo.png']
export const invoiceCjkFontFile = 'NotoSansCJKsc-Regular-subset.otf'
export const invoiceFonts = {
  Inter: { normal: 'Inter-Regular.ttf', bold: 'Inter-SemiBold.ttf', italics: 'Inter-Regular.ttf', bolditalics: 'Inter-SemiBold.ttf' },
  InterMedium: { normal: 'Inter-Medium.ttf', bold: 'Inter-SemiBold.ttf', italics: 'Inter-Medium.ttf', bolditalics: 'Inter-SemiBold.ttf' },
  // One weight: bold CJK text also uses Regular, to keep the download small.
  NotoSansCJK: { normal: invoiceCjkFontFile, bold: invoiceCjkFontFile, italics: invoiceCjkFontFile, bolditalics: invoiceCjkFontFile },
}

// CJK scripts, plus the symbols of common CJK character sets that Inter does not draw.
// It must match every character of the font built by scripts/build-invoice-cjk-font.py
// and none that Inter draws, so Latin output stays identical. The script blocks also hold
// rare ideographs the font lacks (most of U+20000 and up): those still print as boxes.
const CJK_SCRIPTS = String.raw`\u1100-\u11FF\u2E80-\u9FFF\uA960-\uA97F\uAC00-\uD7FF\uF900-\uFAFF\uFE30-\uFE4F\uFF00-\uFFEF\u{20000}-\u{3FFFF}`
const CJK_SYMBOLS = String.raw`\u2200\u2203\u2207-\u220B\u2213\u2215\u221D\u221F-\u2220\u2223\u2225-\u222A\u222C-\u222E\u2234-\u2235\u2237\u223D\u2243\u2245\u224C\u2261-\u2262\u2266-\u2267\u226A-\u226B\u226E-\u226F\u2272-\u2273\u2276-\u2277\u2282-\u2287\u228A-\u228B\u2299\u22A0\u22A5\u22BF\u22DA-\u22DB\u22EF\u2312\u2469-\u24B5\u24D0-\u24E9\u24EB-\u259F\u25A3-\u25A9\u25AB\u25B1\u25C9\u25CC\u25CE\u25D0-\u25D3\u25E2-\u25E5\u2601-\u2603\u2609\u260E-\u260F\u2616-\u2617\u261C-\u261F\u262F\u2640-\u2642\u2660\u2662-\u2664\u2666-\u2669\u266C-\u266F\u2672-\u267D\u26BD-\u26BE\u2776-\u277F\u2789-\u2793\uFE10-\uFE19\uFE50-\uFE52\uFE54-\uFE66\uFE68-\uFE6B`
const CJK_TEXT = new RegExp(`[${CJK_SCRIPTS}${CJK_SYMBOLS}]+`, 'u')
const CJK_RUNS = new RegExp(`(${CJK_TEXT.source})`, 'u')
const VARIATION_SELECTORS = /[\uFE00-\uFE0F\u{E0100}-\u{E01EF}]/gu
// The compatibility ideographs that the font draws. They can be part of a legal name, and
// NFC would replace them with the ordinary form. It still replaces those the font lacks.
const NOT_DRAWN_COMPATIBILITY_IDEOGRAPHS = /[^\uF900-\uFA6D\u{2F804}\u{2F80F}\u{2F815}\u{2F818}\u{2F81A}\u{2F822}\u{2F825}\u{2F828}\u{2F82C}\u{2F833}\u{2F83B}\u{2F83F}\u{2F840}\u{2F846}\u{2F852}\u{2F862}\u{2F86D}\u{2F873}\u{2F877}\u{2F878}\u{2F884}\u{2F894}\u{2F899}\u{2F89A}\u{2F8A6}\u{2F8AC}\u{2F8B2}\u{2F8B6}\u{2F8CD}\u{2F8D3}\u{2F8DB}\u{2F8DC}\u{2F8E1}\u{2F8E5}\u{2F8EA}\u{2F8ED}\u{2F8FC}\u{2F903}\u{2F90B}\u{2F90F}\u{2F91A}\u{2F920}\u{2F921}\u{2F945}\u{2F947}\u{2F96C}\u{2F994}\u{2F995}\u{2F9B2}\u{2F9BC}\u{2F9D0}\u{2F9D4}\u{2F9DE}\u{2F9DF}\u{2F9F4}]+/gu

// The CJK font is several MB, so only invoices that contain CJK text load it.
export function invoiceAssetFilesFor(invoice: InvoiceDocument) {
  return CJK_TEXT.test(JSON.stringify(invoice)) ? [...invoiceAssetFiles, invoiceCjkFontFile] : invoiceAssetFiles
}

// Whether the CJK font really loaded: a console without the file answers with its HTML page
// and status 200. OpenType CFF files start with "OTTO", which is T1RUT in base64.
export function hasInvoiceCjkFont(assets: Record<string, string>) {
  return !!assets[invoiceCjkFontFile]?.startsWith('T1RUT')
}

// Without the CJK font, Inter draws boxes for CJK text but the invoice still renders.
export function invoiceFontsFor(assets: Record<string, string>) {
  return hasInvoiceCjkFont(assets) ? invoiceFonts : { ...invoiceFonts, NotoSansCJK: invoiceFonts.Inter }
}

// Draws the CJK runs of a text in the CJK font. Any other text is returned
// unchanged, so its PDF output stays identical.
function scriptText(text: string): string | Content[] {
  if (!CJK_TEXT.test(text))
    return text
  // Compose split Hangul and kana, and drop glyph variant selectors: the font has no glyphs for them.
  return text.replace(NOT_DRAWN_COMPATIBILITY_IDEOGRAPHS, part => part.normalize('NFC')).replace(VARIATION_SELECTORS, '').split(CJK_RUNS).filter(Boolean)
    .map(run => CJK_TEXT.test(run) ? { text: run, font: 'NotoSansCJK' } : { text: run })
}

// Match the issued Stripe document's Letter page, Inter typography and table grid.
// All variable content still flows, including long identities and multi-page invoices.
export function invoicePdfDefinition(invoice: InvoiceDocument, billingUrl = 'https://console.capgo.app/settings/organization/billing'): TDocumentDefinitions {
  const textLines = (lines: string[]): Content => ({ stack: lines.map(text => ({ text: scriptText(text) })), lineHeight: 1.24 })
  const hasTax = invoice.lines.some(line => line.tax)
  const noteText = invoice.notes.join('\n')
  const compactNotes = invoice.notes.length <= 1 && noteText.length <= 65 && !/[\r\n\u2028\u2029]/.test(noteText)
  const bottomMargin = compactNotes && invoice.notes.length ? 82 : 60
  const details = [
    ['Invoice number', invoice.number],
    ['Date of issue', invoice.issued],
    ...(invoice.due ? [['Date due', invoice.due]] : []),
    ...invoice.fields.map(field => [field.name, field.value]),
  ]
  const lineRows = invoice.lines.map((line) => {
    const description: Content[] = [{ text: scriptText(line.description) }]
    if (line.period)
      description.push({ text: line.period, fontSize: 8.25, margin: [0, 3, 0, 0] })
    const cells: TableCell[] = [
      { stack: description },
      { text: line.quantity, alignment: 'right' },
      { text: line.unitPrice, alignment: 'right' },
    ]
    if (hasTax)
      cells.push({ text: line.tax ?? '', alignment: 'right' })
    cells.push({ text: line.amount, alignment: 'right' })
    return cells
  })
  return {
    pageSize: 'LETTER',
    pageMargins: [30, 30.56, 30, bottomMargin],
    info: { title: `Invoice ${invoice.number}`, author: 'Capgo', subject: 'Invoice' },
    defaultStyle: { font: 'Inter', fontSize: 9, color: '#000000', lineHeight: 1 },
    background: () => ({ canvas: [{ type: 'rect', x: 0, y: 0, w: 612, h: 4, color: '#121826' }] }),
    content: [
      { image: 'capgo.png', width: 40.5, height: 40.5, absolutePosition: { x: 541.5, y: 30 } },
      { text: 'Invoice', fontSize: 18, bold: true, margin: [0, 0, 0, 19.19] },
      {
        table: { widths: [73.5, '*'], body: details.map(([label, value], index) => [{ text: scriptText(label), font: 'InterMedium', bold: index === 0 }, { text: scriptText(value), font: 'InterMedium', bold: index === 0 }]) },
        layout: { hLineWidth: () => 0, vLineWidth: () => 0, paddingLeft: () => 0, paddingRight: () => 0, paddingTop: () => 0, paddingBottom: () => 2.61 },
      },
      {
        columns: [
          { width: 220.8, stack: [
            { columns: [
              { text: scriptText(invoice.seller[0] ?? ''), width: 'auto', bold: true, margin: [0, 1.5, 0, 0] },
              ...(invoice.seller[0] === 'Capgo'
                ? [{ width: 44, stack: [
                    { canvas: [{ type: 'rect' as const, x: 0, y: 0, w: 44, h: 16.5, r: 8.25, color: '#f4f5f8' }] },
                    { text: '@capgo', relativePosition: { x: 5, y: -14 }, lineHeight: 0 },
                  ] }]
                : []),
            ], columnGap: 4, margin: [0, 0, 0, 3] },
            textLines(invoice.seller.slice(1)),
          ] },
          { stack: [{ text: 'Bill to', bold: true, margin: [0, 0, 0, 9] }, textLines(invoice.customer)] },
        ],
        margin: [0, 15, 0, 26.55],
      },
      { text: invoice.summary, bold: true, fontSize: 14, margin: [0, 0, 0, 7.5] },
      ...(invoice.status === 'open' ? [{ text: 'Pay online', link: billingUrl, color: '#635bff', bold: true, decoration: 'underline', margin: [0, 0, 0, 30.3] } as Content] : [{ text: '', margin: [0, 0, 0, 30.3] } as Content]),
      ...(invoice.description ? [{ text: scriptText(invoice.description), margin: [0, 0, 0, 16] } as Content] : []),
      {
        table: {
          headerRows: 1,
          widths: hasTax ? ['*', 36, 64.5, 48.75, 60.75] : ['*', 36, 64.5, 60.75],
          body: [
            ['Description', 'Qty', 'Unit price', ...(hasTax ? ['Tax'] : []), 'Amount'].map<TableCell>((text, i) => ({ text, fontSize: 7.5, alignment: i > 0 ? 'right' : 'left' })),
            ...lineRows,
          ],
        },
        layout: {
          hLineWidth: i => i === 1 ? 0.75 : 0,
          vLineWidth: () => 0,
          hLineColor: () => '#000000',
          paddingLeft: () => 0,
          paddingRight: () => 0,
          paddingTop: i => i === 0 ? 0 : 6,
          paddingBottom: () => 6,
        },
      },
      {
        columns: [{ text: '', width: '*' }, {
          width: 276,
          table: { widths: ['*', 65], body: invoice.totals.map(row => [{ text: scriptText(row.label), bold: row.strong }, { text: row.amount, bold: row.strong, alignment: 'right' }]) },
          layout: {
            hLineWidth: i => i < invoice.totals.length ? 0.5 : 0,
            vLineWidth: () => 0,
            hLineColor: () => '#dddddd',
            paddingLeft: () => 0,
            paddingRight: () => 0,
            paddingTop: () => 1.5,
            paddingBottom: () => 1.36,
          },
        }],
        margin: [0, 9.36, 0, 20],
      },
      ...(!compactNotes ? invoice.notes.map(text => ({ text: scriptText(text), fontSize: 8, margin: [0, 0, 0, 6] } as Content)) : []),
    ],
    footer: (page, pages) => ({
      stack: [
        ...(compactNotes && page === pages && invoice.notes.length ? [{ text: scriptText(noteText), fontSize: 8, color: '#666666', absolutePosition: { x: 30, y: bottomMargin - 78 } } as Content] : []),
        { canvas: [{ type: 'line', x1: 0, x2: 552, y1: 0, y2: 0, lineWidth: 0.5, lineColor: '#dddddd' }] },
        { columns: [{ text: `${invoice.number} - ${invoice.summary}` }, { text: `Page ${page} of ${pages}`, width: 'auto', alignment: 'right' }], columnGap: 12, margin: [0, 14, 0, 0] },
      ],
      margin: [30, bottomMargin - 60, 30, 0],
      fontSize: 7.5,
    }),
  }
}

