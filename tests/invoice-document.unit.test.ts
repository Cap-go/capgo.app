import type Stripe from 'stripe'
import type { InAppBillingContext } from '../backend/functions/_backend/utils/stripe_in_app'
import { describe, expect, it, vi } from 'vitest'
import { applySavedInvoiceDetails, buildInvoiceDocument, getInvoiceDocument } from '../backend/functions/_backend/utils/invoice_document'
import { exampleAccount, exampleInvoice, exampleLines, exampleRate, invoiceScenario, invoiceScenarios } from './fixtures/invoices/example'

function document(overrides: Partial<Stripe.Invoice> = {}) {
  return buildInvoiceDocument({ ...exampleInvoice, ...overrides }, exampleAccount, exampleLines, [], new Map([[exampleRate.id, exampleRate]]))
}
function context(invoice = exampleInvoice, lines = exampleLines) {
  const stripe = {
    invoices: { retrieve: vi.fn().mockResolvedValue(invoice), listLineItems: vi.fn().mockImplementation(async function* () { yield* lines }) },
    customers: { retrieve: vi.fn().mockResolvedValue({ id: 'cus_example', name: 'Updated Example Company', address: { line1: '456 Example Avenue', line2: null, city: 'Rome', state: null, postal_code: '00100', country: 'IT' } }), listTaxIds: vi.fn().mockImplementation(async function* () { yield { type: 'eu_vat', value: 'IT00000000001' } }), update: vi.fn() },
    accounts: { retrieve: vi.fn().mockResolvedValue(exampleAccount) },
    taxIds: { retrieve: vi.fn() },
    taxRates: { retrieve: vi.fn().mockResolvedValue(exampleRate) },
  }
  return { stripe, ctx: { stripe, customerId: 'cus_example', billingAccount: 'ee' } as unknown as InAppBillingContext }
}

describe('owned invoice documents', () => {
  it.concurrent.each(invoiceScenarios)('downloads a $name with its issued period, quantity and paid total', async (scenario) => {
    const { invoice, lines } = invoiceScenario(scenario)
    const { ctx } = context(invoice, lines)
    const result = await getInvoiceDocument(ctx, invoice.id)
    expect(result.number).toBe(invoice.number)
    expect(result.lines).toEqual([expect.objectContaining({ description: scenario.description, period: scenario.period, quantity: String(scenario.quantity), unitPrice: scenario.price })])
    expect(result.totals).toContainEqual({ label: 'Total', amount: scenario.amount })
    expect(result.totals).toContainEqual({ label: 'Amount paid', amount: scenario.amount })
    expect(result.summary).toBe(`${scenario.amount} paid`)
  })
  it.concurrent('prints the applied zero tax rate instead of the statutory rate', () => {
    const taxes = [{ ...exampleInvoice.total_taxes![0], amount: 0 }]
    const result = buildInvoiceDocument({ ...exampleInvoice, total_taxes: taxes, total: 1200, amount_due: 1200, amount_remaining: 1200 }, exampleAccount, [{ ...exampleLines[0], taxes }], [], new Map([[exampleRate.id, { ...exampleRate, effective_percentage: 0 }]]))
    expect(result.lines[0].tax).toBe('0%')
    expect(result.totals).toContainEqual({ label: 'VAT - Italy (0% on €12.00)', amount: '€0.00' })
    expect(result.totals).toContainEqual({ label: 'Total', amount: '€12.00' })
  })
  it.concurrent('retains the finalized number and customer snapshot without exposing Stripe payment links', () => {
    const result = document()
    expect(result.number).toBe('EXAMPLE1-00042')
    expect(result.customer).toContain('billing@example.com')
    expect(result.totals).toContainEqual({ label: 'VAT - Italy (22% on €12.00)', amount: '€2.64' })
    expect(result.totals).toContainEqual({ label: 'Total', amount: '€14.64' })
    expect(JSON.stringify(result)).not.toMatch(/cus_|in_example|stripe.com/)
  })
  it.concurrent.each(['ABC12345-0001', 'EXAMPLE1-00042'])('preserves each account numbering format %s exactly', (number) => {
    expect(document({ number }).number).toBe(number)
  })
  it.concurrent('does not infer reverse charge from a tax ID alone', () => {
    expect(document({ customer_tax_ids: [{ type: 'eu_vat', value: 'EXAMPLE' }] }).notes).toEqual([])
    expect(document({ customer_tax_exempt: 'reverse' }).notes).toContain('Tax to be paid on reverse charge basis.')
  })
  it.concurrent.each([['jpy', '¥1,464'], ['kwd', 'KWD 1.464'], ['isk', 'ISK 14.64']])('formats Stripe units for %s', (currency, expected) => {
    expect(document({ currency }).totals.find(row => row.label === 'Total')?.amount).toBe(expected)
  })
  it.concurrent('shows discounts, credits, and partial payment separately without recalculating totals', () => {
    const result = document({ total_discount_amounts: [{ amount: 200, discount: 'di_example' }], starting_balance: -100, post_payment_credit_notes_amount: 50, amount_paid: 400, amount_remaining: 914 })
    expect(result.totals).toEqual(expect.arrayContaining([
      { label: 'Discount', amount: '-€2.00' },
      { label: 'Credit notes', amount: '-€0.50' },
      { label: 'Amount paid', amount: '€4.00' },
      { label: 'Amount remaining', amount: '€9.14', strong: true },
    ]))
  })
  it.concurrent('shows line tax and compact totals for an unpaid invoice, retaining partial payment details', () => {
    const result = document()
    expect(result.lines[0].tax).toBe('22%')
    expect(result.lines[0].period).toBe('Nov 1–Dec 1, 2026')
    expect(result.totals.map(row => row.label)).toEqual(['Subtotal', 'Total excluding tax', 'VAT - Italy (22% on €12.00)', 'Total', 'Amount due'])
    expect(document({ status: 'paid', amount_paid: 1464, amount_remaining: 0 }).totals).toEqual(expect.arrayContaining([
      { label: 'Amount paid', amount: '€14.64' },
      { label: 'Amount remaining', amount: '€0.00', strong: true },
    ]))
  })
  it.concurrent('resolves line-specific tax rates even when absent from aggregate taxes', async () => {
    const { ctx, stripe } = context({ ...exampleInvoice, total_taxes: [] })
    const result = await getInvoiceDocument(ctx, 'in_example')
    expect(stripe.taxRates.retrieve).toHaveBeenCalledWith('txr_example')
    expect(result.lines[0].tax).toBe('22%')
  })
  it.concurrent('automatically uses same-country billing corrections on every download without changing financial data', async () => {
    const invoice = { ...exampleInvoice, customer_tax_ids: [{ type: 'eu_vat' as const, value: 'IT00000000000' }] }
    const { ctx, stripe } = context(invoice)
    const issued = buildInvoiceDocument(invoice, exampleAccount, exampleLines, [], new Map([[exampleRate.id, exampleRate]]))
    const current = await getInvoiceDocument(ctx, 'in_example')
    expect(current.customer).toEqual(['Updated Example Company', '456 Example Avenue', '00100 Rome', 'Italy', 'billing@example.com', 'IT VAT IT00000000001'])
    expect(stripe.customers.listTaxIds).toHaveBeenCalledWith('cus_example', { limit: 100 })
    expect(invoice.customer_tax_ids).toEqual([{ type: 'eu_vat', value: 'IT00000000000' }])
    expect({ ...current, customer: [] }).toEqual({ ...issued, customer: [] })
    expect(stripe.customers.update).not.toHaveBeenCalled()
    stripe.customers.listTaxIds.mockImplementation(async function* () { yield { type: 'eu_vat', value: 'IT00000000002' } })
    expect((await getInvoiceDocument(ctx, 'in_example')).customer).toContain('IT VAT IT00000000002')
  })
  it.concurrent('checks invoice ownership before reading current customer details', async () => {
    const { ctx, stripe } = context({ ...exampleInvoice, customer: 'cus_other' })
    await expect(getInvoiceDocument(ctx, 'in_example')).rejects.toThrow()
    expect(stripe.customers.retrieve).not.toHaveBeenCalled()
    expect(stripe.customers.listTaxIds).not.toHaveBeenCalled()
  })
  it.concurrent('keeps an invoice downloadable with its issued details after the customer is deleted', async () => {
    const { ctx, stripe } = context()
    stripe.customers.retrieve.mockResolvedValue({ deleted: true })
    expect((await getInvoiceDocument(ctx, 'in_example')).customer).toContain('123 Example Street')
    expect(stripe.customers.listTaxIds).not.toHaveBeenCalled()
  })
  it.concurrent('reads all saved tax IDs and refuses an oversized list rather than truncating it', async () => {
    const { ctx, stripe } = context()
    stripe.customers.listTaxIds.mockImplementation(async function* () {
      yield { type: 'gb_vat', value: 'GB000000000' }
      yield { type: 'eu_vat', value: 'IT00000000001' }
    })
    const current = await getInvoiceDocument(ctx, 'in_example')
    expect(current.customer).toContain('IT VAT IT00000000001')
    expect(current.customer).not.toContain('GB VAT GB000000000')
    stripe.customers.listTaxIds.mockImplementation(async function* () {
      for (let i = 0; i < 101; i++)
        yield { type: 'eu_vat', value: `EXAMPLE${i}` }
    })
    await expect(getInvoiceDocument(ctx, 'in_example')).rejects.toThrow()
  })
  it.concurrent('does not silently fall back to stale data on a Stripe read failure', async () => {
    const { ctx, stripe } = context()
    stripe.customers.listTaxIds.mockImplementation(() => { throw new Error('Stripe unavailable') })
    await expect(getInvoiceDocument(ctx, 'in_example')).rejects.toThrow('Stripe unavailable')
  })
  it.concurrent('fetches every line rather than the first embedded Stripe page', async () => {
    const lines = Array.from({ length: 101 }, (_, i) => ({ ...exampleLines[0], id: `il_${i}` }))
    const { ctx, stripe } = context(exampleInvoice, lines)
    expect((await getInvoiceDocument(ctx, 'in_example')).lines).toHaveLength(101)
    expect(stripe.invoices.listLineItems).toHaveBeenCalledWith('in_example', { limit: 100 })
  })
  it.concurrent('checks ownership before fetching line items or seller information', async () => {
    const { ctx, stripe } = context({ ...exampleInvoice, customer: 'cus_other' })
    await expect(getInvoiceDocument(ctx, 'in_example')).rejects.toThrow()
    expect(stripe.accounts.retrieve).not.toHaveBeenCalled()
    expect(stripe.invoices.listLineItems).not.toHaveBeenCalled()
  })
  it.concurrent.each([{ status: 'draft' as const }, { number: null }])('rejects unnumbered and draft documents', async (overrides) => {
    const { ctx } = context({ ...exampleInvoice, ...overrides })
    await expect(getInvoiceDocument(ctx, 'in_example')).rejects.toThrow()
  })
  it.concurrent('bounds unexpectedly large invoices instead of returning a truncated PDF', async () => {
    const { ctx } = context(exampleInvoice, Array.from({ length: 1001 }, () => exampleLines[0]))
    await expect(getInvoiceDocument(ctx, 'in_example')).rejects.toThrow()
  })
})

describe('issued invoice country boundaries', () => {
  type TaxId = NonNullable<Stripe.Invoice['customer_tax_ids']>[number]
  const id = (value: string, type: TaxId['type'] = 'eu_vat'): TaxId => ({ type, value })
  function corrected(issued: TaxId[], saved: TaxId[], country: string | null = 'IT', currentCountry = 'IT') {
    const invoice = { ...exampleInvoice, customer_address: country ? { ...exampleInvoice.customer_address!, country } : null, customer_tax_ids: issued, customer_tax_exempt: 'reverse' as const }
    const customer = { name: 'Updated Example', address: { ...exampleInvoice.customer_address!, country: currentCountry, line1: '456 Example Avenue' } } as Stripe.Customer
    const result = applySavedInvoiceDetails(invoice, customer, saved)
    expect({ ...result, customer_name: null, customer_address: null, customer_tax_ids: [] }).toEqual({ ...invoice, customer_name: null, customer_address: null, customer_tax_ids: [] })
    return result
  }
  it.concurrent('keeps both the issued address country and VAT country when a customer moves countries', () => {
    const result = corrected([id('IT00000000000')], [id('FR00000000000')], 'IT', 'FR')
    expect(result.customer_name).toEqual(exampleInvoice.customer_name)
    expect(result.customer_address).toEqual(exampleInvoice.customer_address)
    expect(result.customer_tax_ids).toEqual([id('IT00000000000')])
  })
  it.concurrent('corrects a VAT number only within its issued tax type and country', () => {
    expect(corrected([id('IT00000000000')], [id('IT00000000001')]).customer_tax_ids).toEqual([id('IT00000000001')])
    expect(corrected([id('GB000000000', 'gb_vat')], [id('XI000000000')], 'GB', 'GB').customer_tax_ids).toEqual([id('GB000000000', 'gb_vat')])
  })
  it.concurrent('adds a missing tax ID only from the issued billing country', () => {
    expect(corrected([], [id('IT00000000001'), id('FR00000000000')]).customer_tax_ids).toEqual([id('IT00000000001')])
    expect(corrected([], [id('IT00000000001')], null).customer_tax_ids).toEqual([])
  })
  it.concurrent('does not erase an issued tax ID when the profile removes it', () => {
    expect(corrected([id('IT00000000000')], []).customer_tax_ids).toEqual([id('IT00000000000')])
  })
  it.concurrent('keeps issued details when replacement IDs are ambiguous or the jurisdiction is unknown', () => {
    const issued = [id('IT00000000000')]
    expect(corrected(issued, [id('IT00000000000'), id('IT00000000001')]).customer_tax_ids).toEqual(issued)
    expect(corrected(issued, [id('IT00000000001'), id('IT00000000002')]).customer_tax_ids).toEqual(issued)
    expect(corrected([id('UNKNOWN', 'unknown')], [id('IT00000000001')]).customer_tax_ids).toEqual([id('UNKNOWN', 'unknown')])
  })
  it.concurrent.each([
    ['was removed', [id('GB000000001', 'gb_vat')], []],
    ['has two possible replacements', [id('GB000000001', 'gb_vat')], [id('GB000000002', 'gb_vat'), id('GB000000003', 'gb_vat')]],
    ['has only a replacement of another type', [id('GB000000001', 'gb_vat')], [id('XI000000001')]],
    ['is one of two and only the other is still saved', [id('GB000000001', 'gb_vat'), id('GB000000002', 'gb_vat')], [id('GB000000002', 'gb_vat')]],
  ])('keeps the issued name and address too when an issued tax ID %s', (_, issued, saved) => {
    const result = corrected(issued, saved, 'GB', 'GB')
    expect(result.customer_name).toBe(exampleInvoice.customer_name)
    expect(result.customer_address).toEqual({ ...exampleInvoice.customer_address, country: 'GB' })
    expect(result.customer_tax_ids).toEqual(issued)
  })
  it.concurrent.each([['known', id('IT00000000000')], ['unknown', id('UNKNOWN', 'unknown')]])('corrects the name and address when a tax ID of %s jurisdiction is still saved unchanged', (_, taxId) => {
    const result = corrected([taxId], [id('IT00000000009'), taxId])
    expect(result.customer_name).toBe('Updated Example')
    expect(result.customer_address?.line1).toBe('456 Example Avenue')
    expect(result.customer_tax_ids).toEqual([taxId])
  })
  it.concurrent('keeps the issued address when the saved name is blank', () => {
    const customer = { name: ' ', address: { ...exampleInvoice.customer_address!, line1: '456 Example Avenue' } } as Stripe.Customer
    expect(applySavedInvoiceDetails(exampleInvoice, customer, [])).toEqual(exampleInvoice)
  })
  it.concurrent.each([['GR', 'EL000000000', 'EL000000001'], ['GB', 'XI000000000', 'XI000000001']])('handles the VAT prefix for %s without switching jurisdiction', (country, oldValue, newValue) => {
    expect(corrected([id(oldValue)], [id(newValue)], country, country).customer_tax_ids).toEqual([id(newValue)])
    expect(corrected([], [id(newValue)], country, country).customer_tax_ids).toEqual([id(newValue)])
  })
  it.concurrent('keeps the historical address if a saved address is incomplete', () => {
    const customer = { address: null } as Stripe.Customer
    expect(applySavedInvoiceDetails(exampleInvoice, customer, []).customer_address).toEqual(exampleInvoice.customer_address)
  })
})

describe('past invoices after a customer moves from the UK to Italy', () => {
  const ukInvoice = {
    ...exampleInvoice,
    number: 'EXAMPLE1-11177',
    status: 'paid',
    amount_paid: 1464,
    amount_remaining: 0,
    metadata: {},
    customer_name: 'Example Studio Ltd',
    customer_address: { line1: '1 Example Road', line2: null, city: 'London', state: null, postal_code: 'E1 1AA', country: 'GB' },
    customer_tax_ids: [{ type: 'gb_vat', value: 'GB000000000' }],
  } as unknown as Stripe.Invoice
  const original = ['Example Studio Ltd', '1 Example Road', 'E1 1AA London', 'United Kingdom', 'billing@example.com', 'GB VAT GB000000000']
  const corrected = ['Updated Example Company', '456 Example Avenue', '00100 Rome', 'Italy', 'billing@example.com', 'IT VAT IT00000000001']
  const italianAddress = { line1: '456 Example Avenue', line2: null, city: 'Rome', state: null, postal_code: '00100', country: 'IT' }
  const approved = (country: string) => ({ ...ukInvoice, metadata: { capgo_approved_billing_country: country } })
  const issued = (invoice: Stripe.Invoice) => buildInvoiceDocument(invoice, exampleAccount, exampleLines, [], new Map([[exampleRate.id, exampleRate]]))

  it.concurrent.each([['with an issued VAT number', ukInvoice.customer_tax_ids], ['without an issued VAT number', []]])('applies the approved name, address and VAT number together %s and keeps every other field', async (_, customer_tax_ids) => {
    const invoice = { ...approved('IT'), customer_tax_ids }
    const { ctx } = context(invoice)
    const result = await getInvoiceDocument(ctx, invoice.id)
    expect(result.customer).toEqual(corrected)
    expect(result.number).toBe('EXAMPLE1-11177')
    expect({ ...result, customer: [] }).toEqual({ ...issued(invoice), customer: [] })
  })
  it.concurrent.each([['no approval', ukInvoice], ['approval for another country', approved('FR')], ['a value that is not a country', approved('true')]])('renders entirely original details with %s', async (_, invoice) => {
    const { ctx } = context(invoice)
    const result = await getInvoiceDocument(ctx, invoice.id)
    expect(result.customer).toEqual(original)
    expect(result).toEqual(issued(invoice))
  })
  it.concurrent('does not add the new VAT number to an unapproved invoice issued without one', async () => {
    const invoice = { ...ukInvoice, customer_tax_ids: [] }
    const { ctx } = context(invoice)
    expect((await getInvoiceDocument(ctx, invoice.id)).customer).toEqual(original.slice(0, -1))
  })
  it.concurrent.each([
    ['name', { name: ' ', address: italianAddress }],
    ['street', { name: 'Updated Example Company', address: { ...italianAddress, line1: '' } }],
    ['address', { name: 'Updated Example Company', address: null }],
  ])('renders entirely original details when the approved profile has no %s', (_, customer) => {
    expect(applySavedInvoiceDetails(approved('IT'), customer as Stripe.Customer, [{ type: 'eu_vat', value: 'IT00000000001' }])).toEqual(approved('IT'))
  })
  it.concurrent('never prints a VAT number from the old country beside the approved new address', () => {
    const customer = { name: 'Updated Example Company', address: italianAddress } as Stripe.Customer
    const saved = [{ type: 'gb_vat' as const, value: 'GB000000000' }, { type: 'eu_vat' as const, value: 'IT00000000001' }]
    expect(applySavedInvoiceDetails(approved('it'), customer, saved).customer_tax_ids).toEqual([saved[1]])
  })
  it.concurrent.each([
    ['the profile has no tax ID', ukInvoice.customer_tax_ids, []],
    ['the profile only has the old tax ID', ukInvoice.customer_tax_ids, [{ type: 'gb_vat' as const, value: 'GB000000000' }]],
    ['the only saved tax ID is not recognized for the new country', [], [{ type: 'eu_vat' as const, value: 'FR00000000001' }]],
  ])('stays entirely original after approval when %s', (_, customer_tax_ids, saved) => {
    const invoice = { ...approved('IT'), customer_tax_ids, customer_tax_exempt: 'reverse' as const }
    const customer = { name: 'Updated Example Company', address: italianAddress } as Stripe.Customer
    expect(applySavedInvoiceDetails(invoice, customer, saved)).toEqual(invoice)
  })
  describe('approved tax ID replacements', () => {
    type TaxId = NonNullable<Stripe.Invoice['customer_tax_ids']>[number]
    const gbVat: TaxId = { type: 'gb_vat', value: 'GB000000000' }
    const deVat: TaxId = { type: 'eu_vat', value: 'DE000000000' }
    const itVat: TaxId = { type: 'eu_vat', value: 'IT00000000001' }
    const itVat2: TaxId = { type: 'eu_vat', value: 'IT00000000002' }
    const itFiscalCode: TaxId = { type: 'it_cf', value: 'EXAMPLE' }
    const customer = { name: 'Updated Example Company', address: italianAddress } as Stripe.Customer

    it.concurrent.each<[string, TaxId[], TaxId[]]>([
      ['a UK VAT number by an Italian one', [gbVat], [itVat]],
      ['a German VAT number by an Italian one', [deVat], [itVat]],
      ['a VAT number while the old one is still saved', [gbVat], [gbVat, itVat]],
      ['only the VAT number when another type of ID is also saved', [gbVat], [itFiscalCode, itVat]],
    ])('replaces %s', (_, customer_tax_ids, saved) => {
      expect(applySavedInvoiceDetails({ ...approved('IT'), customer_tax_ids }, customer, saved)).toMatchObject({ customer_name: 'Updated Example Company', customer_address: italianAddress, customer_tax_ids: [itVat] })
    })
    it.concurrent.each<[string, TaxId[], TaxId[]]>([
      ['two issued IDs have one replacement', [gbVat, deVat], [itVat]],
      ['two issued IDs have two replacements of the same kind', [gbVat, deVat], [itVat, itVat2]],
      ['one issued ID is already the new one and the other has no replacement', [itVat, gbVat], [itVat]],
      ['one issued ID is already the new one and another ID of the same kind is saved', [itVat, gbVat], [itVat, itVat2]],
      ['one issued ID has two possible replacements', [gbVat], [itVat, itVat2]],
      ['the only new ID is of a different kind', [gbVat], [itFiscalCode]],
      ['one of two issued IDs has no replacement of its kind', [gbVat, { type: 'de_stn', value: 'EXAMPLE' }], [itVat]],
    ])('stays entirely original when %s', (_, customer_tax_ids, saved) => {
      const invoice = { ...approved('IT'), customer_tax_ids }
      expect(applySavedInvoiceDetails(invoice, customer, saved)).toEqual(invoice)
    })
  })
  it.concurrent.each([['an approved move', approved('IT')], ['a same-country correction', exampleInvoice]])('treats a whitespace-only saved street as missing for %s', (_, invoice) => {
    const customer = { name: 'Updated Example Company', address: { ...italianAddress, line1: '   ' } } as Stripe.Customer
    expect(applySavedInvoiceDetails(invoice, customer, [{ type: 'eu_vat', value: 'IT00000000001' }])).toEqual(invoice)
  })
  it.concurrent.each([['an approved move', approved('IT')], ['a same-country correction', exampleInvoice]])('prints a trimmed street for %s', (_, invoice) => {
    const customer = { name: 'Updated Example Company', address: { ...italianAddress, line1: ' 456 Example Avenue ' } } as Stripe.Customer
    expect(applySavedInvoiceDetails(invoice, customer, [{ type: 'eu_vat', value: 'IT00000000001' }]).customer_address).toEqual(italianAddress)
  })
  it.concurrent.each([['no country', { ...ukInvoice.customer_address!, country: null }], ['no address', null]])('stays entirely original after approval when it was issued with %s', (_, customer_address) => {
    const invoice = { ...approved('IT'), customer_address }
    const customer = { name: 'Updated Example Company', address: italianAddress } as Stripe.Customer
    expect(applySavedInvoiceDetails(invoice, customer, [{ type: 'eu_vat', value: 'IT00000000001' }])).toEqual(invoice)
  })
  it.concurrent('applies an approved move for a customer who never had a tax ID', () => {
    const customer = { name: 'Updated Example Company', address: italianAddress } as Stripe.Customer
    expect(applySavedInvoiceDetails({ ...approved('IT'), customer_tax_ids: [] }, customer, [])).toMatchObject({ customer_name: 'Updated Example Company', customer_address: italianAddress, customer_tax_ids: [] })
  })
  it.concurrent('does not mix a new name or VAT number with an issued address in the same country', () => {
    const customer = { name: 'Updated Example Company', address: { ...italianAddress, line1: '' } } as Stripe.Customer
    expect(applySavedInvoiceDetails(exampleInvoice, customer, [{ type: 'eu_vat', value: 'IT00000000001' }])).toEqual(exampleInvoice)
  })
  it.concurrent('still corrects a same-country invoice that was issued without a street', () => {
    const address = { ...italianAddress, line1: null }
    const customer = { name: 'Updated Example Company', address } as Stripe.Customer
    const result = applySavedInvoiceDetails({ ...exampleInvoice, customer_address: address }, customer, [{ type: 'eu_vat', value: 'IT00000000001' }])
    expect(result).toMatchObject({ customer_name: 'Updated Example Company', customer_address: address, customer_tax_ids: [{ type: 'eu_vat', value: 'IT00000000001' }] })
  })
})

const ISO_CURRENCIES_FOR_EVICTION = [
  'AED', 'AFN', 'ALL', 'AMD', 'ANG', 'AOA', 'ARS', 'AUD', 'AWG', 'AZN',
  'BAM', 'BBD', 'BDT', 'BGN', 'BHD', 'BIF', 'BMD', 'BND', 'BOB', 'BRL',
  'BSD', 'BTN', 'BWP', 'BYN', 'BZD', 'CAD', 'CDF', 'CHF', 'CLP', 'CNY',
  'COP', 'CRC', 'CUP', 'CVE', 'CZK', 'DJF', 'DKK', 'DOP', 'DZD', 'EGP',
  'ERN', 'ETB', 'EUR', 'FJD', 'FKP', 'GBP', 'GEL', 'GHS', 'GIP', 'GMD',
  'GNF', 'GTQ', 'GYD', 'HKD', 'HNL', 'HTG', 'HUF', 'IDR', 'ILS', 'INR',
  'IQD', 'IRR', 'ISK', 'JMD', 'JOD', 'JPY', 'KES', 'KGS', 'KHR', 'KMF',
] as const

describe('invoice formatter caching and parallel Stripe reads', () => {
  it('matches fresh Intl formatters character-for-character across currencies, dates, and countries', () => {
    const cases = [
      { currency: 'usd', country: 'US', amount: 1464 },
      { currency: 'eur', country: 'IT', amount: 1464 },
      { currency: 'gbp', country: 'GB', amount: 1464 },
      { currency: 'jpy', country: 'JP', amount: 1464 },
      { currency: 'kwd', country: 'KW', amount: 1464 },
      { currency: 'isk', country: 'IS', amount: 1464 },
      { currency: 'brl', country: 'BR', amount: 1464 },
      { currency: 'inr', country: 'IN', amount: 1464 },
    ]
    const expectedDate = new Date((exampleInvoice.effective_at ?? exampleInvoice.created) * 1000)
      .toLocaleDateString('en-US', { timeZone: 'UTC', year: 'numeric', month: 'long', day: 'numeric' })
    const expectedPeriod = new Intl.DateTimeFormat('en-US', { timeZone: 'UTC', year: 'numeric', month: 'short', day: 'numeric' })
      .formatRange(new Date(exampleLines[0].period.start * 1000), new Date(exampleLines[0].period.end * 1000))
      .split('–')
      .map(part => part.trim())
      .join('–')
    const expectedRegion = new Intl.DisplayNames(['en'], { type: 'region' })

    for (const { currency, country, amount } of cases) {
      const result = document({
        currency,
        total: amount,
        customer_address: { ...exampleInvoice.customer_address!, country },
      })
      const zeroDecimal = currency === 'jpy'
      const threeDecimal = currency === 'kwd'
      const major = zeroDecimal ? amount : threeDecimal ? amount / 1000 : amount / 100
      const expectedTotal = new Intl.NumberFormat('en-US', {
        style: 'currency',
        currency: currency.toUpperCase(),
        currencyDisplay: 'symbol',
        maximumFractionDigits: 8,
      }).format(major)

      expect(result.issued).toBe(expectedDate)
      expect(result.lines[0].period).toBe(expectedPeriod)
      expect(result.totals.find(row => row.label === 'Total')?.amount).toBe(expectedTotal)
      expect(result.customer).toContain(expectedRegion.of(country))
    }
  })

  it('memoizes Intl formatters and evicts oldest currency entries past the bounded cache cap', () => {
    const OrigNumberFormat = Intl.NumberFormat
    const OrigDateTimeFormat = Intl.DateTimeFormat
    const OrigDisplayNames = Intl.DisplayNames
    let numberCalls = 0
    let dateCalls = 0
    let displayCalls = 0
    const numberSpy = vi.spyOn(Intl, 'NumberFormat').mockImplementation(function (...args: ConstructorParameters<typeof Intl.NumberFormat>) {
      numberCalls++
      return new OrigNumberFormat(...args)
    } as unknown as typeof Intl.NumberFormat)
    const dateSpy = vi.spyOn(Intl, 'DateTimeFormat').mockImplementation(function (...args: ConstructorParameters<typeof Intl.DateTimeFormat>) {
      dateCalls++
      return new OrigDateTimeFormat(...args)
    } as unknown as typeof Intl.DateTimeFormat)
    const displaySpy = vi.spyOn(Intl, 'DisplayNames').mockImplementation(function (...args: ConstructorParameters<typeof Intl.DisplayNames>) {
      displayCalls++
      return new OrigDisplayNames(...args)
    } as unknown as typeof Intl.DisplayNames)
    try {
      // Warm shared date/display formatters and a target currency
      document({ currency: 'AED' })
      numberCalls = 0
      dateCalls = 0
      displayCalls = 0

      // Repeated call reuses cached NumberFormat, DateTimeFormat, and DisplayNames
      document({ currency: 'AED' })
      expect(numberCalls).toBe(0)
      expect(dateCalls).toBe(0)
      expect(displayCalls).toBe(0)

      // Touch 64 other distinct valid currencies (evicting 'AED' from the 64-entry LRU cache)
      for (const currency of ISO_CURRENCIES_FOR_EVICTION.slice(1, 65))
        document({ currency })
      const callsBeforeReload = numberCalls
      expect(callsBeforeReload).toBeGreaterThan(0)

      // 'AED' was evicted, so it must be reconstructed once, then cached again
      document({ currency: 'AED' })
      expect(numberCalls).toBe(callsBeforeReload + 1)
      document({ currency: 'AED' })
      expect(numberCalls).toBe(callsBeforeReload + 1)
    }
    finally {
      numberSpy.mockRestore()
      dateSpy.mockRestore()
      displaySpy.mockRestore()
    }
  })

  it('parallelizes independent Stripe reads after ownership validation and deduplicates tax rates', async () => {
    function deferred<T>() {
      let resolve!: (value: T) => void
      let reject!: (reason?: unknown) => void
      const promise = new Promise<T>((res, rej) => {
        resolve = res
        reject = rej
      })
      return { promise, resolve, reject }
    }

    const customerDef = deferred<Stripe.Customer>()
    const linesDef = deferred<Stripe.InvoiceLineItem[]>()
    const accountDef = deferred<Stripe.Account>()
    const sellerTaxIdDef = deferred<Stripe.TaxId>()
    const invoiceTaxRateDef = deferred<Stripe.TaxRate>()
    const lineOnlyRate: Stripe.TaxRate = { ...exampleRate, id: 'txr_line_only', percentage: 10, effective_percentage: 10 }

    const invoiceWithSellerTax: Stripe.Invoice = {
      ...exampleInvoice,
      account_tax_ids: ['txi_seller'],
    }
    const linesWithSharedAndExtraTax: Stripe.InvoiceLineItem[] = [
      {
        ...exampleLines[0],
        taxes: [
          ...exampleLines[0].taxes!,
          { ...exampleLines[0].taxes![0], amount: 120, tax_rate_details: { tax_rate: 'txr_line_only' } },
        ],
      },
    ]

    const stripe = {
      invoices: {
        retrieve: vi.fn().mockResolvedValue(invoiceWithSellerTax),
        listLineItems: vi.fn().mockImplementation(async function* () {
          const items = await linesDef.promise
          yield* items
        }),
      },
      customers: {
        retrieve: vi.fn().mockReturnValue(customerDef.promise),
        listTaxIds: vi.fn().mockImplementation(async function* () {
          yield { type: 'eu_vat', value: 'IT00000000001' }
        }),
      },
      accounts: { retrieve: vi.fn().mockReturnValue(accountDef.promise) },
      taxIds: { retrieve: vi.fn().mockReturnValue(sellerTaxIdDef.promise) },
      taxRates: {
        retrieve: vi.fn().mockImplementation((id: string) =>
          id === 'txr_example' ? invoiceTaxRateDef.promise : Promise.resolve(lineOnlyRate),
        ),
      },
    }
    const ctx = { stripe, customerId: 'cus_example', billingAccount: 'ee' } as unknown as InAppBillingContext

    const pending = getInvoiceDocument(ctx, 'in_example')
    // Wait for invoices.retrieve to resolve and kick off parallel branches
    await Promise.resolve()
    await Promise.resolve()

    // All independent branches must have started concurrently before any resolves
    expect(stripe.customers.retrieve).toHaveBeenCalledTimes(1)
    expect(stripe.invoices.listLineItems).toHaveBeenCalledTimes(1)
    expect(stripe.accounts.retrieve).toHaveBeenCalledTimes(1)
    expect(stripe.taxIds.retrieve).toHaveBeenCalledWith('txi_seller')
    expect(stripe.taxRates.retrieve).toHaveBeenCalledWith('txr_example')
    // Customer tax IDs must wait until customers.retrieve confirms customer is not deleted
    expect(stripe.customers.listTaxIds).not.toHaveBeenCalled()

    customerDef.resolve({ id: 'cus_example', name: 'Updated Example Company', address: exampleInvoice.customer_address } as Stripe.Customer)
    linesDef.resolve(linesWithSharedAndExtraTax)
    accountDef.resolve(exampleAccount)
    sellerTaxIdDef.resolve({ id: 'txi_seller', type: 'eu_vat', value: 'EE000000000' } as Stripe.TaxId)
    invoiceTaxRateDef.resolve(exampleRate)

    const result = await pending
    // txr_example was shared between invoice.total_taxes and line.taxes; must only be retrieved once
    expect(stripe.taxRates.retrieve).toHaveBeenCalledTimes(2)
    expect(stripe.taxRates.retrieve).toHaveBeenCalledWith('txr_example')
    expect(stripe.taxRates.retrieve).toHaveBeenCalledWith('txr_line_only')
    expect(result.seller).toContain('EE VAT EE000000000')
    expect(result.lines[0].tax).toBe('22%\n10%')
  })

  it('propagates failures from any parallel Stripe lookup', async () => {
    const { ctx, stripe } = context()
    stripe.accounts.retrieve.mockRejectedValue(new Error('Account lookup failed'))
    await expect(getInvoiceDocument(ctx, 'in_example')).rejects.toThrow('Account lookup failed')
  })
})
