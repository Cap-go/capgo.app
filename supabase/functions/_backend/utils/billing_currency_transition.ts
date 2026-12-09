import type { Context } from 'hono'
import type Stripe from 'stripe'
import type { BillingCurrencyPreview } from '../../shared/billing-profile.ts'
import type { InAppBillingContext } from './stripe_in_app.ts'
import { BILLING_CURRENCY_KEY } from './billing_currency.ts'
import { currencyForCountry } from './country_currency.ts'
import { FULL_PRICE_TIER, isCheaperTier } from './country_price_tier.ts'
import { simpleError } from './hono.ts'
import { billingRequestOptions, expireBillingCheckouts, withBillingProfileLock } from './billing_profile_lock.ts'
import { replacementDiscounts } from './billing_currency_discounts.ts'
import { getPriceTier, paymentMethodCountry, priceTierForCurrency } from './regional_price.ts'
import { getCheckoutPlanPrice } from './stripe.ts'

export const CURRENCY_TRANSITION_KEY = 'capgo_currency_transition'
export const CURRENCY_TRANSITION_END_KEY = 'capgo_currency_transition_end'
export const CURRENCY_REPLACES_KEY = 'capgo_currency_replaces'
export const clearCurrencyTransition = { [CURRENCY_TRANSITION_KEY]: '', [CURRENCY_TRANSITION_END_KEY]: '' }

const id = (value: { id: string } | string | null | undefined) => typeof value === 'string' ? value : value?.id

function cleanAddress(address?: Stripe.Address | null): Stripe.AddressParam | undefined {
  if (!address)
    return undefined
  const cleaned: Stripe.AddressParam = {
    ...(address.line1 ? { line1: address.line1 } : {}),
    ...(address.line2 ? { line2: address.line2 } : {}),
    ...(address.city ? { city: address.city } : {}),
    ...(address.state ? { state: address.state } : {}),
    ...(address.postal_code ? { postal_code: address.postal_code } : {}),
    ...(address.country ? { country: address.country } : {}),
  }
  return Object.keys(cleaned).length ? cleaned : undefined
}

function isUsableTaxAddress(address?: Stripe.AddressParam): address is Stripe.AddressParam & { country: string } {
  if (!address?.country)
    return false
  // Stripe Tax requires a postal code for US, and a state/province or postal code for CA and IN.
  if (address.country === 'US')
    return Boolean(address.postal_code)
  if (address.country === 'CA' || address.country === 'IN')
    return Boolean(address.postal_code || address.state)
  return true
}

function inferredTaxAddress(customer: Stripe.Customer, issuerCountry: string | null): Stripe.AddressParam | undefined {
  if (customer.tax?.ip_address)
    return undefined
  const location = customer.tax?.location
  const locationAddress = location?.country
    ? { country: location.country, ...(location.state ? { state: location.state } : {}) }
    : undefined
  if (isUsableTaxAddress(locationAddress))
    return locationAddress
  const bareIssuerAddress = issuerCountry ? { country: issuerCountry } : undefined
  return isUsableTaxAddress(bareIssuerAddress) ? bareIssuerAddress : undefined
}

function previewAddress(customer: Stripe.Customer, paymentMethod: Stripe.PaymentMethod | null): Stripe.AddressParam | undefined {
  const billingAddress = cleanAddress(customer.address)
  if (billingAddress?.country)
    return billingAddress
  const paymentAddress = cleanAddress(paymentMethod?.billing_details?.address)
  if (isUsableTaxAddress(paymentAddress))
    return paymentAddress
  // Only fall back to the payment method issuer country when no explicit billing country was provided.
  const issuerCountry = !paymentAddress?.country ? paymentMethodCountry(paymentMethod) : null
  const issuerAddress = issuerCountry && (paymentAddress?.postal_code || paymentAddress?.state)
    ? { ...paymentAddress, country: issuerCountry }
    : undefined
  if (isUsableTaxAddress(issuerAddress))
    return issuerAddress
  return inferredTaxAddress(customer, issuerCountry)
}

function previewTaxIds(customer: Stripe.Customer): Stripe.InvoiceCreatePreviewParams.CustomerDetails.TaxId[] {
  return (customer.tax_ids?.data ?? [])
    .filter((taxId): taxId is Stripe.TaxId & { type: Stripe.InvoiceCreatePreviewParams.CustomerDetails.TaxId.Type } =>
      taxId.type !== 'unknown' && !!taxId.value)
    .slice(0, 5)
    .map(taxId => ({ type: taxId.type, value: taxId.value }))
}

function previewCustomerDetails(customer: Stripe.Customer, paymentMethod: Stripe.PaymentMethod | null): { details?: Stripe.InvoiceCreatePreviewParams.CustomerDetails, hasTaxLocation: boolean } {
  const address = previewAddress(customer, paymentMethod)
  const shippingAddress = cleanAddress(customer.shipping?.address)
  const shipping = customer.shipping?.name && shippingAddress?.country
    ? { name: customer.shipping.name, address: shippingAddress, ...(customer.shipping.phone ? { phone: customer.shipping.phone } : {}) }
    : undefined
  const tax = customer.tax?.ip_address ? { ip_address: customer.tax.ip_address } : undefined
  const taxIds = previewTaxIds(customer)
  const details: Stripe.InvoiceCreatePreviewParams.CustomerDetails = {
    ...(address ? { address } : {}),
    ...(shipping ? { shipping } : {}),
    ...(tax ? { tax } : {}),
    ...(customer.tax_exempt ? { tax_exempt: customer.tax_exempt } : {}),
    ...(taxIds.length ? { tax_ids: taxIds } : {}),
  }
  return {
    details: Object.keys(details).length ? details : undefined,
    hasTaxLocation: Boolean(address?.country || shipping?.address?.country || tax?.ip_address),
  }
}

function previewCouponParams(discounts: Array<{ previewParams: { coupon: string } | null }>): Array<{ coupon: string }> {
  return discounts
    .map(discount => discount.previewParams)
    .filter((discount): discount is { coupon: string } => discount !== null)
}

function buildDiscountPhases(options: {
  currency: string
  startsAt: number
  ends: number[]
  items: Stripe.SubscriptionCreateParams.Item[]
  discounts: Array<{ params: { discount: string } | { coupon: string }, end: number | null }>
  itemDiscounts: Array<Array<{ params: { discount: string } | { coupon: string }, end: number | null }>>
  metadata: Record<string, string>
  defaultTaxRates: Stripe.SubscriptionCreateParams['default_tax_rates']
}): Stripe.SubscriptionScheduleCreateParams.Phase[] {
  const { currency, startsAt, ends, items, discounts, itemDiscounts, metadata, defaultTaxRates } = options
  return [...ends, null].map((end, index) => {
    const start = index ? ends[index - 1] : startsAt
    const active = (discount: { end: number | null }) => !discount.end || discount.end > start
    return {
      currency,
      items: items.map((item, itemIndex) => ({ ...item, discounts: itemDiscounts[itemIndex].filter(active).map(discount => discount.params) })),
      discounts: discounts.filter(active).map(discount => discount.params),
      ...(end ? { end_date: end } : { duration: { interval: 'month', interval_count: 1 } }),
      proration_behavior: 'none', billing_cycle_anchor: 'automatic', metadata,
      default_tax_rates: defaultTaxRates,
    }
  })
}

function buildSubscriptionParams(options: {
  customerId: string
  currency: string
  items: Stripe.SubscriptionCreateParams.Item[]
  subscription: Stripe.Subscription
  paymentMethodId?: string
  discounts: Array<{ params: { discount: string } | { coupon: string } }>
  metadata: Record<string, string>
}): Stripe.SubscriptionCreateParams {
  const { customerId, currency, items, subscription, paymentMethodId, discounts, metadata } = options
  return {
    customer: customerId,
    currency,
    items,
    collection_method: subscription.collection_method,
    ...(subscription.collection_method === 'send_invoice' ? { days_until_due: subscription.days_until_due ?? 30 } : { payment_behavior: 'allow_incomplete', off_session: true }),
    ...(paymentMethodId ? { default_payment_method: paymentMethodId } : {}),
    ...(subscription.default_source ? { default_source: id(subscription.default_source) } : {}),
    automatic_tax: { enabled: subscription.automatic_tax.enabled },
    ...(subscription.default_tax_rates?.length ? { default_tax_rates: subscription.default_tax_rates.map(rate => rate.id) } : {}),
    discounts: discounts.map(discount => discount.params),
    proration_behavior: 'none',
    metadata,
  }
}

async function replacementParams(c: Context, ctx: InAppBillingContext, subscription: Stripe.Subscription, currency: string, now?: number) {
  const customer = await ctx.stripe.customers.retrieve(ctx.customerId, {
    expand: ['invoice_settings.default_payment_method', 'tax', 'tax_ids', 'discount.source.coupon.currency_options', 'discount.source.coupon.applies_to'],
  })
  if (customer.deleted)
    throw simpleError('no_customer', 'No customer')
  const paymentMethodId = id(subscription.default_payment_method) ?? (subscription.default_source ? undefined : id(customer.invoice_settings.default_payment_method))
  const paymentMethod = paymentMethodId ? await ctx.stripe.paymentMethods.retrieve(paymentMethodId) : null
  const country = customer.address?.country
  const eligible = !!country && paymentMethodCountry(paymentMethod) === country && currencyForCountry(country) === currency
  const requiredTier = eligible ? priceTierForCurrency([country], currency, null) : FULL_PRICE_TIER
  const periodEnd = Math.max(...subscription.items.data.map(item => item.current_period_end))
  const startsAt = Math.max(periodEnd, now ?? 0)
  const wasTrial = !!subscription.trial_end && subscription.trial_end >= periodEnd
  const discounts = await replacementDiscounts(ctx.stripe, subscription.discounts, currency, startsAt, wasTrial)
  const inheritedCustomerDiscounts = !discounts.length && customer.discount
    ? await replacementDiscounts(ctx.stripe, [customer.discount], currency, startsAt, wasTrial)
    : []
  const itemDiscounts = await Promise.all(subscription.items.data.map(item => replacementDiscounts(ctx.stripe, item.discounts ?? [], currency, startsAt, wasTrial)))
  const items = await Promise.all(subscription.items.data.map(async (item, index) => {
    let price: Stripe.Price = await ctx.stripe.prices.retrieve(item.price.id, { expand: ['currency_options'] })
    if (isCheaperTier(getPriceTier(price), requiredTier)) {
      const productId = id(price.product)!
      const full = await getCheckoutPlanPrice(c, productId, price.recurring?.interval === 'year' ? 'year' : 'month', ctx.billingAccount, FULL_PRICE_TIER)
      if (!full)
        throw simpleError('invalid_currency', 'Could not load this plan in the selected currency')
      price = full
    }
    if (!price.active || (price.currency !== currency && !price.currency_options?.[currency]))
      throw simpleError('invalid_currency', 'This plan is not sold in the selected currency')
    return { price: price.id, ...(item.quantity == null ? {} : { quantity: item.quantity }), ...(item.tax_rates?.length ? { tax_rates: item.tax_rates.map(rate => rate.id) } : {}), discounts: itemDiscounts[index].map(discount => discount.params) }
  }))
  const metadata = Object.fromEntries(Object.entries(subscription.metadata).filter(([key]) => !key.startsWith('capgo_currency_') && !key.startsWith('capgo_trial_')))
  const replacementMetadata = { ...metadata, [CURRENCY_REPLACES_KEY]: subscription.id }
  const params = buildSubscriptionParams({
    customerId: ctx.customerId,
    currency,
    items,
    subscription,
    paymentMethodId,
    discounts,
    metadata: replacementMetadata,
  })
  const ends = [...new Set([...discounts, ...itemDiscounts.flat()].flatMap(discount => discount.end ? [discount.end] : []))].sort((a, b) => a - b)
  // Schedules cannot pin a legacy default_source. Refuse in the preview before
  // canceling the current plan, rather than silently charging another saved card.
  if (ends.length && subscription.default_source && !paymentMethodId)
    throw simpleError('billing_currency_payment_method_required', 'Update your saved card in Payment method before changing currency.')
  if (ends.length > 9)
    throw simpleError('billing_discount_unavailable', 'Too many discount expiration dates to schedule this change.')
  const phases = ends.length
    ? buildDiscountPhases({ currency, startsAt, ends, items, discounts, itemDiscounts, metadata: replacementMetadata, defaultTaxRates: params.default_tax_rates })
    : null
  const previewDiscounts = previewCouponParams([...discounts, ...inheritedCustomerDiscounts])
  const previewItems = items.map((item, index) => ({
    ...item,
    discounts: previewCouponParams(itemDiscounts[index]),
  }))
  return {
    params,
    phases,
    previewCustomer: previewCustomerDetails(customer, paymentMethod),
    previewDiscounts,
    previewItems,
  }
}

// Use the caller's expanded snapshot so the quote and saved renewal date agree.
export async function previewCurrencyTransition(c: Context, ctx: InAppBillingContext, subscription: Stripe.Subscription, currency: string): Promise<BillingCurrencyPreview> {
  const { params, phases, previewCustomer, previewDiscounts, previewItems } = await replacementParams(c, ctx, subscription, currency)
  if (params.automatic_tax?.enabled && !previewCustomer.hasTaxLocation)
    throw simpleError('billing_currency_tax_location_invalid', 'Update your billing address before changing currency.')
  const endsAt = Math.max(...subscription.items.data.map(item => item.current_period_end))
  // Omit `customer` so Stripe does not reject the preview against the active subscription's
  // existing currency; pass `customer_details` instead to preserve tax and exemption calculation.
  let invoice: Stripe.Invoice
  try {
    invoice = await ctx.stripe.invoices.createPreview({
      ...(previewCustomer.details ? { customer_details: previewCustomer.details } : {}),
      currency,
      automatic_tax: params.automatic_tax,
      discounts: previewDiscounts,
      subscription_details: { start_date: endsAt, items: previewItems, default_tax_rates: params.default_tax_rates, proration_behavior: 'none' },
    })
  }
  catch (error) {
    if ((error as { code?: string }).code === 'customer_tax_location_invalid')
      throw simpleError('billing_currency_tax_location_invalid', 'Update your billing address before changing currency.')
    throw error
  }
  if (params.automatic_tax?.enabled && invoice.automatic_tax?.status === 'requires_location_inputs')
    throw simpleError('billing_currency_tax_location_invalid', 'Update your billing address before changing currency.')
  const payload = JSON.stringify({ subscription: subscription.id, params, phases, amount: invoice.total, endsAt })
  const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(payload))
  return {
    currency, amount: invoice.total, subscriptionId: subscription.id,
    interval: subscription.items.data[0].price.recurring?.interval === 'year' ? 'year' : 'month',
    quoteId: Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, '0')).join(''),
  }
}

// Called only after webhook signature, customer ownership and billing-account validation.
// Run before cancellation event deduplication: a failed replacement must remain retryable.
export async function completeCurrencyTransition(c: Context, ctx: InAppBillingContext & { currentSubscriptionId: string | null }, eventSubscription: Stripe.Subscription): Promise<boolean> {
  if (!eventSubscription.metadata?.[CURRENCY_TRANSITION_KEY])
    return false
  return withBillingProfileLock(c, ctx.billingAccount, ctx.customerId, async (assertHeld) => {
    const subscription = await ctx.stripe.subscriptions.retrieve(eventSubscription.id, { expand: ['discounts.source.coupon.currency_options', 'discounts.source.coupon.applies_to', 'items.data.discounts'] }, billingRequestOptions)
    const currency = subscription.metadata[CURRENCY_TRANSITION_KEY]
    const end = Number(subscription.metadata[CURRENCY_TRANSITION_END_KEY])
    if (id(subscription.customer) !== ctx.customerId || subscription.status !== 'canceled' || !/^[a-z]{3}$/.test(currency ?? '') || !end || !subscription.ended_at || subscription.ended_at < end || ['payment_failed', 'payment_disputed'].includes(subscription.cancellation_details?.reason ?? ''))
      return false
    await expireBillingCheckouts(ctx.stripe, ctx.customerId, assertHeld)
    // Durable deduplication survives Stripe's 24-hour idempotency-key retention and lost responses.
    let cursor: string | undefined
    let existing: Stripe.Subscription | undefined
    let anotherLive = false
    do {
      const page = await ctx.stripe.subscriptions.list({ customer: ctx.customerId, status: 'all', limit: 100, ...(cursor ? { starting_after: cursor } : {}) })
      existing ??= page.data.find(item => item.metadata[CURRENCY_REPLACES_KEY] === subscription.id)
      anotherLive ||= page.data.some(item => item.id !== subscription.id && !['canceled', 'incomplete_expired'].includes(item.status))
      cursor = page.has_more ? page.data.at(-1)?.id : undefined
    } while (cursor && !existing)
    if (existing)
      return true
    // Never add a second paid subscription if a different checkout already replaced the old one.
    if (anotherLive || ctx.currentSubscriptionId !== subscription.id)
      return false
    const customer = await ctx.stripe.customers.retrieve(ctx.customerId)
    if (customer.deleted)
      return false
    // A schedule can exist before its subscription becomes visible.
    for await (const schedule of ctx.stripe.subscriptionSchedules.list({ customer: ctx.customerId, limit: 100 }, billingRequestOptions)) {
      if (schedule.metadata?.[CURRENCY_REPLACES_KEY] === subscription.id)
        return true
    }
    const { params, phases } = await replacementParams(c, ctx, subscription, currency, Math.floor(Date.now() / 1000))
    // The subscription marker is the confirmed intent; a failed preference sync must not lose it.
    await assertHeld()
    await ctx.stripe.customers.update(ctx.customerId, { metadata: { [BILLING_CURRENCY_KEY]: currency } }, billingRequestOptions)
    await assertHeld()
    if (phases) {
      await ctx.stripe.subscriptionSchedules.create({
        customer: ctx.customerId, start_date: 'now', end_behavior: 'release', phases,
        metadata: { [CURRENCY_REPLACES_KEY]: subscription.id },
        default_settings: {
          collection_method: params.collection_method,
          default_payment_method: params.default_payment_method,
          automatic_tax: params.automatic_tax,
          ...(params.days_until_due ? { invoice_settings: { days_until_due: params.days_until_due } } : {}),
        },
      }, { ...billingRequestOptions, idempotencyKey: `currency-replacement-schedule:${subscription.id}` })
    }
    else {
      await ctx.stripe.subscriptions.create(params, { ...billingRequestOptions, idempotencyKey: `currency-replacement:${subscription.id}` })
    }
    // The replacement's normal created/invoice webhooks synchronize Capgo and handle failed payments.
    // Do not emit churn or overwrite that new subscription with the old cancellation snapshot.
    return true
  })
}
