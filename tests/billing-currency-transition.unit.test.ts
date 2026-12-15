import { beforeEach, describe, expect, it, vi } from 'vitest'
import { completeCurrencyTransition, previewCurrencyTransition } from '../supabase/functions/_backend/utils/billing_currency_transition'
import { mockPgClient } from './support/reylo-mock-client.ts'

const mocks = vi.hoisted(() => ({ fullPrice: vi.fn(), query: vi.fn() }))
vi.mock('../supabase/functions/_backend/utils/stripe.ts', () => ({ getCheckoutPlanPrice: mocks.fullPrice }))
vi.mock('../supabase/functions/_backend/utils/pg_rls.ts', () => ({
  servicePrincipal: {},
  withRlsContext: (_c: unknown, _p: unknown, run: (client: unknown) => unknown) => run(mockPgClient(async (sql: string, values?: readonly unknown[]) => {
    await mocks.query(sql, values)
    if (sql.includes('pg_advisory_xact_lock'))
      return { rows: [{ pg_advisory_xact_lock: '' }] }
    if (sql.trim().startsWith('SELECT 1'))
      return { rows: [{ ok: 1 }] }
    return { rows: [] }
  })),
}))
const stripe = {
  checkout: { sessions: { list: vi.fn(), expire: vi.fn() } },
  subscriptionSchedules: { list: vi.fn(), create: vi.fn() },
  coupons: { retrieve: vi.fn(), create: vi.fn() },
  customers: { retrieve: vi.fn(), update: vi.fn() }, prices: { retrieve: vi.fn() }, paymentMethods: { retrieve: vi.fn() },
  subscriptions: { retrieve: vi.fn(), list: vi.fn(), create: vi.fn() }, invoices: { createPreview: vi.fn() },
}
const ctx = { currentSubscriptionId: 'sub_old', customerId: 'cus_example', stripe, billingAccount: 'us', publishableKey: '' } as any
let sub: any
beforeEach(() => {
  vi.resetAllMocks()
  sub = {
    id: 'sub_old', customer: 'cus_example', status: 'canceled', currency: 'eur', ended_at: 1893456000,
    metadata: { capgo_currency_transition: 'usd', capgo_currency_transition_end: '1893456000', org_id: 'org_example' },
    collection_method: 'charge_automatically', default_payment_method: 'pm_example', automatic_tax: { enabled: true },
    discounts: [{ id: 'di_example', end: null, subscription: null, subscription_item: null }], default_tax_rates: [],
    items: { data: [{ price: { id: 'price_main', recurring: { interval: 'year' } }, quantity: 2, current_period_end: 1893456000, tax_rates: [] }] },
  }
  stripe.checkout.sessions.list.mockResolvedValue({ data: [], has_more: false })
  stripe.subscriptionSchedules.list.mockImplementation(() => ({ async *[Symbol.asyncIterator]() {} }))
  stripe.subscriptions.retrieve.mockResolvedValue(sub)
  stripe.subscriptions.list.mockResolvedValue({ data: [sub], has_more: false })
  stripe.subscriptions.create.mockResolvedValue({ id: 'sub_new' })
  stripe.prices.retrieve.mockResolvedValue({ id: 'price_main', active: true, currency: 'usd', currency_options: { eur: {} }, metadata: {}, recurring: { interval: 'year' } })
  stripe.customers.retrieve.mockResolvedValue({ id: 'cus_example', metadata: { capgo_billing_currency: 'usd' }, address: { country: 'AR' }, invoice_settings: {} })
  stripe.paymentMethods.retrieve.mockResolvedValue({ card: { country: 'AR' } })
  stripe.invoices.createPreview.mockResolvedValue({ total: 28000 })
})
describe('automatic currency replacement', () => {
  it('automatically creates the replacement with the selected currency, existing quantities, interval, discounts and saved payment method', async () => {
    expect(await completeCurrencyTransition({} as any, ctx, sub)).toBe(true)
    expect(stripe.subscriptions.create).toHaveBeenCalledWith(expect.objectContaining({
      customer: 'cus_example', currency: 'usd', items: [{ price: 'price_main', quantity: 2, discounts: [] }],
      payment_behavior: 'allow_incomplete', off_session: true, default_payment_method: 'pm_example', discounts: [{ discount: 'di_example' }],
      metadata: { org_id: 'org_example', capgo_currency_replaces: 'sub_old' }, proration_behavior: 'none',
    }), expect.objectContaining({ idempotencyKey: 'currency-replacement:sub_old' }))
  })
  it('does not charge again when a replacement exists, including after the idempotency window', async () => {
    stripe.subscriptions.list.mockResolvedValue({ data: [{ id: 'sub_new', status: 'canceled', metadata: { capgo_currency_replaces: sub.id } }] })
    expect(await completeCurrencyTransition({} as any, ctx, sub)).toBe(true)
    expect(stripe.subscriptions.create).not.toHaveBeenCalled()
  })
  it('survives a lost create response and retries without another charge', async () => {
    stripe.subscriptions.create.mockImplementationOnce(async () => {
      stripe.subscriptions.list.mockResolvedValue({ data: [{ id: 'sub_new', metadata: { capgo_currency_replaces: sub.id } }] })
      throw new Error('response lost')
    })
    await expect(completeCurrencyTransition({} as any, ctx, sub)).rejects.toThrow('response lost')
    expect(await completeCurrencyTransition({} as any, ctx, sub)).toBe(true)
    expect(stripe.subscriptions.create).toHaveBeenCalledTimes(1)
  })
  it.each(['payment_failed', 'payment_disputed'])('never restarts a subscription canceled for %s', async (reason) => {
    sub.cancellation_details = { reason }
    expect(await completeCurrencyTransition({} as any, ctx, sub)).toBe(false)
    expect(stripe.subscriptions.create).not.toHaveBeenCalled()
  })
  it('never restarts an early cancellation or a deleted customer', async () => {
    sub.ended_at--
    expect(await completeCurrencyTransition({} as any, ctx, sub)).toBe(false)
    sub.ended_at++
    stripe.customers.retrieve.mockResolvedValue({ deleted: true })
    expect(await completeCurrencyTransition({} as any, ctx, sub)).toBe(false)
    expect(stripe.subscriptions.create).not.toHaveBeenCalled()
  })
  it('uses live metadata so a stale deletion event cannot revive an abandoned transition', async () => {
    stripe.subscriptions.retrieve.mockResolvedValue({ ...sub, metadata: {} })
    expect(await completeCurrencyTransition({} as any, ctx, sub)).toBe(false)
    expect(stripe.subscriptions.create).not.toHaveBeenCalled()
  })
  it('does not add a second subscription after another checkout', async () => {
    stripe.subscriptions.list.mockResolvedValue({ data: [sub, { id: 'sub_other', status: 'active', metadata: {} }] })
    expect(await completeCurrencyTransition({} as any, ctx, sub)).toBe(false)
    expect(stripe.subscriptions.create).not.toHaveBeenCalled()
  })
  it('previews the future renewal and detects changed prices in its confirmation token', async () => {
    const first = await previewCurrencyTransition({} as any, ctx, sub, 'usd')
    expect(first).toMatchObject({ currency: 'usd', amount: 28000, interval: 'year', subscriptionId: sub.id })
    expect(stripe.invoices.createPreview).toHaveBeenCalledWith(expect.objectContaining({ subscription_details: expect.objectContaining({ start_date: 1893456000 }) }))
    stripe.invoices.createPreview.mockResolvedValue({ total: 29000 })
    expect((await previewCurrencyTransition({} as any, ctx, sub, 'usd')).quoteId).not.toBe(first.quoteId)
    expect(stripe.subscriptions.create).not.toHaveBeenCalled()
  })
  it('falls back to standard pricing when the card country does not match the billing country', async () => {
    stripe.prices.retrieve.mockResolvedValue({ id: 'price_regional', product: 'prod_example', active: true, currency: 'ars', currency_options: {}, recurring: { interval: 'year' }, metadata: { capgo_tier: 'p50' } })
    stripe.paymentMethods.retrieve.mockResolvedValue({ card: { country: 'US' } })
    mocks.fullPrice.mockResolvedValue({ id: 'price_standard', active: true, currency: 'ars' })
    await previewCurrencyTransition({} as any, ctx, sub, 'ars')
    expect(mocks.fullPrice).toHaveBeenCalled()
    expect(stripe.invoices.createPreview).toHaveBeenCalledWith(expect.objectContaining({ subscription_details: expect.objectContaining({ items: [{ price: 'price_standard', quantity: 2, discounts: [] }] }) }))
  })
})

it('treats authentication-required payments as the existing replacement, not a reason to charge again', async () => {
  stripe.subscriptions.create.mockImplementationOnce(async () => {
    const replacement = { id: 'sub_new', status: 'incomplete', metadata: { capgo_currency_replaces: sub.id } }
    stripe.subscriptions.list.mockResolvedValue({ data: [replacement] })
    return replacement
  })
  expect(await completeCurrencyTransition({} as any, ctx, sub)).toBe(true)
  expect(await completeCurrencyTransition({} as any, ctx, sub)).toBe(true)
  expect(stripe.subscriptions.create).toHaveBeenCalledTimes(1)
})

it('does not restart an obsolete subscription after Capgo has moved to a different one', async () => {
  expect(await completeCurrencyTransition({} as any, { ...ctx, currentSubscriptionId: 'sub_later' }, sub)).toBe(false)
  expect(stripe.subscriptions.create).not.toHaveBeenCalled()
})

it('completes the confirmed transition even if saving the customer preference previously failed', async () => {
  stripe.customers.retrieve.mockResolvedValue({ metadata: {}, invoice_settings: {} })
  expect(await completeCurrencyTransition({} as any, ctx, sub)).toBe(true)
  expect(stripe.customers.update).toHaveBeenCalledWith('cus_example', { metadata: { capgo_billing_currency: 'usd' } }, expect.anything())
})

it('expires open checkout sessions before scanning subscriptions and aborts if checkout completed concurrently', async () => {
  stripe.checkout.sessions.list.mockResolvedValue({ data: [{ id: 'cs_pending' }], has_more: false })
  stripe.checkout.sessions.expire.mockRejectedValue(new Error('already completed'))
  await expect(completeCurrencyTransition({} as any, ctx, sub)).rejects.toThrow('already completed')
  expect(stripe.subscriptions.list).not.toHaveBeenCalled()
  expect(stripe.subscriptions.create).not.toHaveBeenCalled()
})

it('recreates scoped discounts and automatically removes them at their original expiry', async () => {
  const end = 1896134400
  sub.discounts = [{ id: 'di_scoped', subscription: sub.id, end, source: { coupon: { id: 'coupon_original', duration: 'repeating', percent_off: 25, name: 'Existing offer' } } }]
  sub.items.data[0].discounts = [{ id: 'di_item', subscription_item: 'si_old', end: null, source: { coupon: { id: 'coupon_item', duration: 'forever', percent_off: 5 } } }]
  stripe.coupons.retrieve.mockImplementation(async (id) => {
    const coupon = [sub.discounts[0].source.coupon, sub.items.data[0].discounts[0].source.coupon].find(coupon => coupon.id === id)
    if (!coupon)
      throw Object.assign(new Error('No such coupon'), { code: 'resource_missing' })
    return coupon
  })
  stripe.coupons.create.mockImplementation(async params => params)
  await previewCurrencyTransition({} as any, ctx, sub, 'usd')
  expect(stripe.invoices.createPreview).toHaveBeenCalledWith(expect.objectContaining({
    discounts: [{ coupon: 'currency_di_scoped_usd' }],
    subscription_details: expect.objectContaining({ items: [expect.objectContaining({ discounts: [{ coupon: 'currency_di_item_usd' }] })] }),
  }))
  expect(await completeCurrencyTransition({} as any, ctx, sub)).toBe(true)
  const schedule = stripe.subscriptionSchedules.create.mock.calls[0][0]
  expect(schedule).toMatchObject({ start_date: 'now', end_behavior: 'release', metadata: { capgo_currency_replaces: sub.id } })
  expect(schedule.phases).toHaveLength(2)
  expect(schedule.phases[0]).toMatchObject({ end_date: end, discounts: [{ coupon: 'currency_di_scoped_usd' }], proration_behavior: 'none', billing_cycle_anchor: 'automatic' })
  expect(schedule.phases[1]).toMatchObject({ discounts: [], items: [expect.objectContaining({ discounts: [{ coupon: 'currency_di_item_usd' }] })] })
  expect(stripe.subscriptions.create).not.toHaveBeenCalled()
})

it('does not renew consumed once-only discounts or discounts expired before the renewal', async () => {
  sub.discounts = [
    { id: 'di_once', subscription: sub.id, end: null, source: { coupon: { duration: 'once', percent_off: 25 } } },
    { id: 'di_expired', subscription: sub.id, end: sub.ended_at, source: { coupon: { duration: 'repeating', percent_off: 25 } } },
  ]
  await previewCurrencyTransition({} as any, ctx, sub, 'usd')
  expect(stripe.invoices.createPreview).toHaveBeenCalledWith(expect.objectContaining({ discounts: [] }))
  expect(stripe.coupons.create).not.toHaveBeenCalled()
})

it('does not create again after a schedule response was lost before its subscription appears', async () => {
  stripe.subscriptionSchedules.list.mockImplementation(() => ({ async *[Symbol.asyncIterator]() { yield { metadata: { capgo_currency_replaces: sub.id } } } }))
  expect(await completeCurrencyTransition({} as any, ctx, sub)).toBe(true)
  expect(stripe.subscriptions.create).not.toHaveBeenCalled()
  expect(stripe.subscriptionSchedules.create).not.toHaveBeenCalled()
})

it('keeps the original expiry when a customer changes currency again', async () => {
  sub.discounts = [{ id: 'di_second', subscription: sub.id, end: null, source: { coupon: { id: 'currency_di_first_usd', duration: 'forever', percent_off: 25, metadata: { capgo_discount_end: '1896134400' } } } }]
  stripe.coupons.retrieve.mockImplementation(async (id) => {
    if (id !== sub.discounts[0].source.coupon.id)
      throw Object.assign(new Error('No such coupon'), { code: 'resource_missing' })
    return sub.discounts[0].source.coupon
  })
  stripe.coupons.create.mockImplementation(async params => params)
  await completeCurrencyTransition({} as any, ctx, sub)
  expect(stripe.subscriptionSchedules.create.mock.calls[0][0].phases[0].end_date).toBe(1896134400)
})

it('keeps a subscription-specific legacy source ahead of the customer default card', async () => {
  sub.default_payment_method = null
  sub.default_source = 'card_original'
  stripe.customers.retrieve.mockResolvedValue({ invoice_settings: { default_payment_method: 'pm_other' } })
  await completeCurrencyTransition({} as any, ctx, sub)
  const params = stripe.subscriptions.create.mock.calls[0][0]
  expect(params.default_source).toBe('card_original')
  expect(params.default_payment_method).toBeUndefined()
})

it('rejects a phased legacy-source replacement in the preview before canceling or charging', async () => {
  sub.default_payment_method = null
  sub.default_source = 'card_original'
  sub.discounts = [{ id: 'di_finite', subscription: null, subscription_item: null, end: 1896134400 }]
  stripe.customers.retrieve.mockResolvedValue({ invoice_settings: { default_payment_method: 'pm_other' } })
  await expect(previewCurrencyTransition({} as any, ctx, sub, 'usd')).rejects.toMatchObject({ cause: { error: 'billing_currency_payment_method_required' } })
  await expect(completeCurrencyTransition({} as any, ctx, sub)).rejects.toMatchObject({ cause: { error: 'billing_currency_payment_method_required' } })
  expect(stripe.subscriptionSchedules.create).not.toHaveBeenCalled()
  expect(stripe.subscriptions.create).not.toHaveBeenCalled()
  expect(stripe.customers.update).not.toHaveBeenCalled()
})

it('binds the confirmation token to the exact renewal boundary', async () => {
  const original = await previewCurrencyTransition({} as any, ctx, sub, 'usd')
  sub.items.data[0].current_period_end += 86400
  expect((await previewCurrencyTransition({} as any, ctx, sub, 'usd')).quoteId).not.toBe(original.quoteId)
})

it.each([
  { country: 'DE', carriedTier: 'p50', fallback: true },
  { country: 'DE', carriedTier: 'p85', fallback: true },
  { country: 'AX', carriedTier: 'p85', fallback: false },
  { country: 'RE', carriedTier: 'p70', fallback: false },
  { country: 'RE', carriedTier: 'p85', fallback: false },
  { country: 'DE', carriedTier: 'p100', fallback: false },
])('checks the carried tier against the buyer in both preview and phased replacement: %j', async ({ country, carriedTier, fallback }) => {
  sub.currency = 'usd'
  sub.metadata.capgo_currency_transition = 'eur'
  sub.discounts = [{ id: 'di_finite', subscription: null, subscription_item: null, end: 1896134400 }]
  stripe.customers.retrieve.mockResolvedValue({ id: ctx.customerId, address: { country }, invoice_settings: {} })
  stripe.paymentMethods.retrieve.mockResolvedValue({ card: { country } })
  stripe.prices.retrieve.mockResolvedValue({ id: 'price_carried', product: 'prod_example', active: true, currency: 'eur', recurring: { interval: 'year' }, metadata: { capgo_tier: carriedTier } })
  mocks.fullPrice.mockResolvedValue({ id: 'price_standard', active: true, currency: 'eur' })
  const expected = fallback ? 'price_standard' : 'price_carried'
  await previewCurrencyTransition({} as any, ctx, sub, 'eur')
  expect(stripe.invoices.createPreview).toHaveBeenCalledWith(expect.objectContaining({
    subscription_details: expect.objectContaining({ items: [expect.objectContaining({ price: expected })] }),
  }))
  expect(await completeCurrencyTransition({} as any, ctx, sub)).toBe(true)
  for (const phase of stripe.subscriptionSchedules.create.mock.calls[0][0].phases)
    expect(phase.items[0].price).toBe(expected)
  if (fallback)
    expect(mocks.fullPrice).toHaveBeenCalledWith(expect.anything(), 'prod_example', 'year', 'us', 'p100')
  else
    expect(mocks.fullPrice).not.toHaveBeenCalled()
})

it('omits customer on invoice preview and forwards customer_details and coupon discounts to avoid Stripe currency lock', async () => {
  sub.currency = 'usd'
  sub.discounts = [{ id: 'di_customer', subscription: null, subscription_item: null, end: null, source: { coupon: { id: 'coupon_customer', duration: 'forever', percent_off: 15 } } }]
  stripe.customers.retrieve.mockResolvedValue({
    id: ctx.customerId,
    address: { line1: '10 Rue de Rivoli', line2: null, city: 'Paris', state: null, postal_code: '75004', country: 'FR' },
    shipping: { name: 'Acme SAS', phone: null, address: { line1: '10 Rue de Rivoli', country: 'FR', postal_code: '75004' } },
    tax: { ip_address: '198.51.100.10', location: { country: 'FR', state: null, source: 'billing_address' } },
    tax_exempt: 'reverse',
    tax_ids: {
      data: [
        { type: 'eu_vat', value: 'FR12345678901' },
        { type: 'unknown', value: 'IGNORED' },
      ],
    },
    invoice_settings: {},
  })
  await previewCurrencyTransition({} as any, ctx, sub, 'eur')
  const previewArgs = stripe.invoices.createPreview.mock.calls[0][0]
  expect(previewArgs.customer).toBeUndefined()
  expect(previewArgs.currency).toBe('eur')
  expect(previewArgs.discounts).toEqual([{ coupon: 'coupon_customer' }])
  expect(previewArgs.customer_details).toEqual({
    address: { line1: '10 Rue de Rivoli', city: 'Paris', postal_code: '75004', country: 'FR' },
    shipping: { name: 'Acme SAS', address: { line1: '10 Rue de Rivoli', country: 'FR', postal_code: '75004' } },
    tax: { ip_address: '198.51.100.10' },
    tax_exempt: 'reverse',
    tax_ids: [{ type: 'eu_vat', value: 'FR12345678901' }],
  })
})

it('forwards inherited customer-level discounts as coupon IDs on preview and rejects incompatible fixed-amount ones', async () => {
  sub.discounts = []
  stripe.customers.retrieve.mockResolvedValue({
    id: ctx.customerId,
    address: { country: 'DE' },
    discount: { id: 'di_inherited', subscription: null, subscription_item: null, end: null, source: { coupon: { id: 'coupon_inherited', duration: 'forever', percent_off: 10 } } },
    invoice_settings: {},
  })
  await previewCurrencyTransition({} as any, ctx, sub, 'eur')
  expect(stripe.invoices.createPreview).toHaveBeenCalledWith(expect.objectContaining({
    discounts: [{ coupon: 'coupon_inherited' }],
  }))

  stripe.customers.retrieve.mockResolvedValue({
    id: ctx.customerId,
    address: { country: 'DE' },
    discount: { id: 'di_fixed_usd', subscription: null, subscription_item: null, end: null, source: { coupon: { id: 'coupon_fixed_usd', duration: 'forever', amount_off: 1000, currency: 'usd', currency_options: {} } } },
    invoice_settings: {},
  })
  await expect(previewCurrencyTransition({} as any, ctx, sub, 'eur')).rejects.toMatchObject({ cause: { error: 'billing_discount_currency' } })
})

it('uses payment method address or inferred non-US location for automatic tax preview and handles missing/invalid tax locations cleanly', async () => {
  stripe.customers.retrieve.mockResolvedValue({ id: ctx.customerId, address: null, tax: { ip_address: null, location: null }, invoice_settings: {} })
  stripe.paymentMethods.retrieve.mockResolvedValue({ billing_details: { address: { country: 'US', postal_code: '94107' } } })
  await previewCurrencyTransition({} as any, ctx, sub, 'usd')
  expect(stripe.invoices.createPreview.mock.calls[0][0].customer_details).toEqual({
    address: { country: 'US', postal_code: '94107' },
  })

  stripe.invoices.createPreview.mockClear()
  stripe.customers.retrieve.mockResolvedValue({ id: ctx.customerId, address: null, tax: { ip_address: '198.51.100.1', location: { country: 'US', state: 'CA', source: 'ip_address' } }, invoice_settings: {} })
  stripe.paymentMethods.retrieve.mockResolvedValue({ billing_details: { address: { country: 'US', postal_code: null } } })
  await previewCurrencyTransition({} as any, ctx, sub, 'usd')
  expect(stripe.invoices.createPreview.mock.calls[0][0].customer_details).toEqual({
    tax: { ip_address: '198.51.100.1' },
  })

  stripe.invoices.createPreview.mockClear()
  stripe.customers.retrieve.mockResolvedValue({ id: ctx.customerId, address: null, tax: { ip_address: null, location: null }, invoice_settings: {} })
  stripe.paymentMethods.retrieve.mockResolvedValue({ billing_details: { address: null } })
  await expect(previewCurrencyTransition({} as any, ctx, sub, 'usd')).rejects.toMatchObject({ cause: { error: 'billing_currency_tax_location_invalid' } })
  expect(stripe.invoices.createPreview).not.toHaveBeenCalled()

  sub.automatic_tax = { enabled: false }
  await previewCurrencyTransition({} as any, ctx, sub, 'usd')
  expect(stripe.invoices.createPreview).toHaveBeenCalledTimes(1)
  expect(stripe.invoices.createPreview.mock.calls[0][0].customer_details).toBeUndefined()

  sub.automatic_tax = { enabled: true }
  stripe.customers.retrieve.mockResolvedValue({ id: ctx.customerId, address: { country: 'US' }, invoice_settings: {} })
  stripe.invoices.createPreview.mockRejectedValueOnce(Object.assign(new Error('Invalid tax location'), { code: 'customer_tax_location_invalid' }))
  await expect(previewCurrencyTransition({} as any, ctx, sub, 'usd')).rejects.toMatchObject({ cause: { error: 'billing_currency_tax_location_invalid' } })

  // Stripe can also return a preview invoice with automatic_tax.status === 'requires_location_inputs'
  // instead of throwing when customer_details lacks required tax location inputs.
  stripe.invoices.createPreview.mockResolvedValueOnce({ total: 1000, automatic_tax: { enabled: true, status: 'requires_location_inputs' } })
  await expect(previewCurrencyTransition({} as any, ctx, sub, 'usd')).rejects.toMatchObject({ cause: { error: 'billing_currency_tax_location_invalid' } })

  stripe.invoices.createPreview.mockResolvedValueOnce({ total: 1200, automatic_tax: { enabled: true, status: 'complete' } })
  await expect(previewCurrencyTransition({} as any, ctx, sub, 'usd')).resolves.toMatchObject({ amount: 1200 })

  sub.automatic_tax = { enabled: false }
  stripe.invoices.createPreview.mockResolvedValueOnce({ total: 1000, automatic_tax: { enabled: false, status: 'requires_location_inputs' } })
  await expect(previewCurrencyTransition({} as any, ctx, sub, 'usd')).resolves.toMatchObject({ amount: 1000 })
})

it('preserves Stripe card-country and billing postal_code fallback for automatic tax preview when billing country is absent', async () => {
  stripe.customers.retrieve.mockResolvedValue({ id: ctx.customerId, address: null, tax: { ip_address: null, location: null }, invoice_settings: {} })
  stripe.paymentMethods.retrieve.mockResolvedValue({ card: { country: 'US' }, billing_details: { address: { postal_code: '94107' } } })
  await previewCurrencyTransition({} as any, ctx, sub, 'usd')
  expect(stripe.invoices.createPreview.mock.calls[0][0].customer_details).toEqual({
    address: { country: 'US', postal_code: '94107' },
  })
  expect(stripe.customers.retrieve).toHaveBeenCalledWith(ctx.customerId, expect.objectContaining({
    expand: expect.arrayContaining(['discount.source.coupon.currency_options', 'discount.source.coupon.applies_to']),
  }))

  stripe.invoices.createPreview.mockClear()
  stripe.paymentMethods.retrieve.mockResolvedValue({ card: { country: 'US' }, billing_details: { address: { country: 'CA', state: 'ON' } } })
  await previewCurrencyTransition({} as any, ctx, sub, 'usd')
  expect(stripe.invoices.createPreview.mock.calls[0][0].customer_details).toEqual({
    address: { country: 'CA', state: 'ON' },
  })

  stripe.invoices.createPreview.mockClear()
  stripe.paymentMethods.retrieve.mockResolvedValue({ card: { country: 'US' }, billing_details: { address: null } })
  await expect(previewCurrencyTransition({} as any, ctx, sub, 'usd')).rejects.toMatchObject({ cause: { error: 'billing_currency_tax_location_invalid' } })
  expect(stripe.invoices.createPreview).not.toHaveBeenCalled()

  // Never replace an explicit billing country with a different card issuer country.
  stripe.invoices.createPreview.mockClear()
  stripe.paymentMethods.retrieve.mockResolvedValue({ card: { country: 'GB' }, billing_details: { address: { country: 'US' } } })
  await expect(previewCurrencyTransition({} as any, ctx, sub, 'usd')).rejects.toMatchObject({ cause: { error: 'billing_currency_tax_location_invalid' } })
  expect(stripe.invoices.createPreview).not.toHaveBeenCalled()

  // Incomplete CA/IN payment addresses must not override a usable tax IP address.
  for (const country of ['CA', 'IN']) {
    stripe.invoices.createPreview.mockClear()
    stripe.customers.retrieve.mockResolvedValue({ id: ctx.customerId, address: null, tax: { ip_address: '198.51.100.1', location: null }, invoice_settings: {} })
    stripe.paymentMethods.retrieve.mockResolvedValue({ billing_details: { address: { country } } })
    await previewCurrencyTransition({} as any, ctx, sub, 'usd')
    expect(stripe.invoices.createPreview.mock.calls[0][0].customer_details).toEqual({
      tax: { ip_address: '198.51.100.1' },
    })
  }
})
