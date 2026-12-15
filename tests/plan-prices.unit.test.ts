import { describe, expect, it, vi } from 'vitest'
import { getCommonCurrencies, getRegularPrices, pickCurrency, pickPriceCurrencies, planPricesVersion, tierDiscountPercent } from '../supabase/functions/_backend/private/plan_prices.ts'
import { currencyForCountry } from '../supabase/functions/_backend/utils/country_currency.ts'
import { isCheaperTier, PRICE_TIERS, priceTierForCountries, priceTierForCountry } from '../supabase/functions/_backend/utils/country_price_tier.ts'
import { getPlanPriceInterval } from '../supabase/functions/_backend/utils/plan_price_interval.ts'
import { getPriceAmount, getRegionalPlanPriceId, getRegionalPriceTier } from '../supabase/functions/_backend/utils/stripe_billing.ts'
import { getCurrencyRatios, getPriceCurrencyAmounts, scaleTiersToCurrency } from '../supabase/functions/_backend/utils/stripe.ts'
import { getPlanAmounts, getUsdRatio } from '../src/services/planPrices'

vi.mock('~/services/capgoApi', () => ({
  invokeCapgoApi: vi.fn(),
}))

describe('plan prices', () => {
  it.concurrent('reads every currency configured on a Stripe price', () => {
    expect(getPriceCurrencyAmounts({
      currency: 'usd',
      unit_amount: 1400,
      currency_options: {
        usd: { unit_amount: 1400 },
        eur: { unit_amount: 1400 },
        gbp: { unit_amount: null },
      },
    } as any)).toEqual({ usd: 1400, eur: 1400 })
    expect(getPriceCurrencyAmounts({ currency: 'usd', unit_amount: 3900, currency_options: undefined } as any)).toEqual({ usd: 3900 })
    expect(getPriceCurrencyAmounts({
      currency: 'usd',
      unit_amount: null,
      unit_amount_decimal: '1400.5',
      currency_options: { eur: { unit_amount: null, unit_amount_decimal: '1400' } },
    } as any)).toEqual({ usd: 1400.5, eur: 1400 })
  })

  it.concurrent('keeps only currencies every plan is sold in', () => {
    expect(getCommonCurrencies({
      solo: { month: { usd: 1400, eur: 1400, gbp: 1400 }, year: { usd: 14600, eur: 14600, gbp: 14600 } },
      team: { month: { usd: 9900, eur: 9900 }, year: { usd: 99800, eur: 99800 } },
    })).toEqual(['eur', 'usd'])
    // A plan whose Stripe price failed to load disables every currency.
    expect(getCommonCurrencies({
      solo: { month: { usd: 1400, eur: 1400 }, year: { usd: 14600, eur: 14600 } },
      team: { month: {}, year: {} },
    })).toEqual([])
    expect(getCommonCurrencies({})).toEqual([])
  })

  it.concurrent('picks the locked, local, then USD currency', () => {
    expect(pickCurrency(['eur', 'gbp', 'usd'], 'usd', ['FR'])).toBe('usd')
    expect(pickCurrency(['eur', 'gbp', 'usd'], null, ['FR'])).toBe('eur')
    expect(pickCurrency(['eur', 'gbp', 'usd'], null, ['GB'])).toBe('gbp')
    expect(pickCurrency(['eur', 'usd'], null, ['GB'])).toBe('usd')
    expect(pickCurrency(['eur', 'usd'], null, [null])).toBe('usd')
    expect(pickCurrency(['usd'], 'eur', ['FR'])).toBeNull()
    expect(pickCurrency([], null, ['FR'])).toBeNull()
    // Any local currency Stripe sells is picked; unsold ones fall back to USD.
    expect(pickCurrency(['eur', 'jpy', 'usd'], null, ['JP'])).toBe('jpy')
    expect(pickCurrency(['eur', 'usd'], null, ['JP'])).toBe('usd')
    // No IP country (or one without a sold currency): the billing address or card country decides.
    expect(pickCurrency(['eur', 'usd'], null, [null, 'FR'])).toBe('eur')
    expect(pickCurrency(['eur', 'usd'], null, ['JP', 'FR'])).toBe('eur')
    expect(pickCurrency(['eur', 'gbp', 'usd'], null, ['GB', 'FR'])).toBe('gbp')
  })

  it.concurrent('returns Stripe amounts in major units, or null when not sold in that currency', () => {
    const prices = { prod_solo: { month: { usd: 1400, eur: 1400 }, year: { usd: 14600, eur: 14600 } } }
    expect(getPlanAmounts(prices, 'prod_solo', 'eur')).toEqual({ month: 14, year: 146 })
    expect(getPlanAmounts(prices, 'prod_solo', 'gbp')).toBeNull()
    expect(getPlanAmounts(prices, 'prod_missing', 'usd')).toBeNull()
  })

  it.concurrent('prices extra-MAU tiers with the plan\'s own currency ratio', () => {
    const tiers = [{ up_to: 10, unit_amount: 60 }, { up_to: 'inf' as const, unit_amount: 45 }]
    // INR plan at 5000 vs USD 249: 500000 paise / 24900 cents.
    const ratios = getCurrencyRatios({ usd: 24900, inr: 500000, jpy: 24000 })
    expect(ratios.usd).toBe(1)
    expect(scaleTiersToCurrency(tiers, ratios.usd)).toEqual(tiers)
    expect(scaleTiersToCurrency(tiers, ratios.inr).map(tier => [tier.up_to, tier.unit_amount ?? String(tier.unit_amount_decimal)])).toEqual([[10, '1204.8193'], ['inf', '903.6145']])
    expect(scaleTiersToCurrency(tiers, 2)).toEqual([{ up_to: 10, unit_amount: 120 }, { up_to: 'inf', unit_amount: 90 }])
    expect(getCurrencyRatios({ eur: 1400 })).toEqual({})
  })

  it.concurrent('maps every country to its local currency', () => {
    expect(currencyForCountry('fr')).toBe('eur')
    expect(currencyForCountry('BG')).toBe('eur')
    expect(currencyForCountry('GB')).toBe('gbp')
    expect(currencyForCountry('JP')).toBe('jpy')
    expect(currencyForCountry('BR')).toBe('brl')
    expect(currencyForCountry('CH')).toBe('chf')
    expect(currencyForCountry('SN')).toBe('xof')
    expect(currencyForCountry('EC')).toBe('usd')
    expect(currencyForCountry('ZZ')).toBeNull()
    expect(currencyForCountry(null)).toBeNull()
  })

  it.concurrent('keeps only the requested currencies', () => {
    const prices = { solo: { month: { usd: 1400, eur: 900, inr: 28000 }, year: { usd: 14600, eur: 9600, inr: 290000 } } }
    expect(pickPriceCurrencies(prices, new Set(['inr', 'usd']))).toEqual({ solo: { month: { usd: 1400, inr: 28000 }, year: { usd: 14600, inr: 290000 } } })
  })

  it.concurrent('converts USD figures with the plan\'s own ratio', () => {
    const prices = { ent: { month: { usd: 24900, jpy: 24000 }, year: { usd: 249000, jpy: 240000 } } }
    expect(getUsdRatio(prices, 'ent', 'jpy', 'month')).toBeCloseTo(24000 / 249)
    expect(getUsdRatio(prices, 'ent', 'eur', 'month')).toBeNull()
  })

  it.concurrent('recognises current and replaced plan prices', () => {
    const plan = { price_m_id: 'price_m_new', price_y_id: 'price_y_new', price_m_id_us: 'price_m_us', price_y_id_us: null, alt_price_m_ids: ['price_m_old'], alt_price_y_ids: ['price_y_old'] }
    expect(getPlanPriceInterval(plan, 'price_m_new')).toBe('monthly')
    expect(getPlanPriceInterval(plan, 'price_m_us')).toBe('monthly')
    expect(getPlanPriceInterval(plan, 'price_m_old')).toBe('monthly')
    expect(getPlanPriceInterval(plan, 'price_y_old')).toBe('yearly')
    expect(getPlanPriceInterval(plan, 'price_other')).toBeUndefined()
    expect(getPlanPriceInterval(plan, null)).toBeUndefined()
  })

  it.concurrent('changes the catalog cache version when a plan switches price', () => {
    const plan = { stripe_id: 'prod_solo', stripe_id_us: 'prod_solo_us', price_m_id: 'price_m_old', price_y_id: 'price_y_old', price_m_id_us: null, price_y_id_us: null, regional_price_ids: {} }
    const other = { ...plan, stripe_id: 'prod_team', stripe_id_us: 'prod_team_us', price_m_id: 'price_team' }
    expect(planPricesVersion([{ ...plan, stripe_id_us: null }])).not.toBe(planPricesVersion([plan]))
    const version = planPricesVersion([plan, other])
    expect(planPricesVersion([other, plan])).toBe(version)
    expect(planPricesVersion([{ ...plan, price_m_id: other.price_m_id }, { ...other, price_m_id: plan.price_m_id }])).not.toBe(version)
    expect(planPricesVersion([{ ...plan, price_m_id: plan.price_y_id, price_y_id: plan.price_m_id }])).not.toBe(planPricesVersion([plan]))
    expect(planPricesVersion([plan])).toBe(planPricesVersion([{ ...plan }]))
    expect(planPricesVersion([{ ...plan, price_m_id: 'price_m_new' }])).not.toBe(planPricesVersion([plan]))
    expect(planPricesVersion([{ ...plan, regional_price_ids: { p50: { price_m_id: 'price_m_p50' } } }])).not.toBe(planPricesVersion([plan]))
  })

  it.concurrent('charges full price for Tier-1 developed markets and keeps PPP for emerging markets', () => {
    // Tier-1 developed markets always pay full price (p100).
    for (const country of ['US', 'LU', 'CH', 'DE', 'de', 'GB', 'FR', 'CA', 'AU', 'JP', 'SG', 'KR', 'AE', 'AT', 'BE', 'DK', 'FI', 'IE', 'NL', 'NO', 'NZ', 'SE', 'IT', 'ES', 'PT', 'HK', 'EE', 'CY', 'MT', 'QA', 'KW', 'BH', 'BN', 'SA', 'TW', 'AD', 'MC', 'SM', 'VA', 'GG', 'GI', 'IM', 'JE'])
      expect(priceTierForCountry(country)).toBe('p100')
    // Lower-cost territories and emerging markets keep their PPP tiers.
    expect(priceTierForCountry('AX')).toBe('p85')
    expect(priceTierForCountry('RE')).toBe('p70')
    expect(priceTierForCountry('GR')).toBe('p60')
    for (const country of ['IN', 'BR', 'ID', 'PH', 'NG', 'PK', 'VN', 'MX', 'CO', 'BG'])
      expect(priceTierForCountry(country)).toBe('p50')
    // Unknown or missing countries pay the full price.
    expect(priceTierForCountry('ZZ')).toBe('p100')
    expect(priceTierForCountry(null)).toBe('p100')
  })

  it.concurrent('lists the full price only for plans the tier discounts', () => {
    const sold = { solo: { month: { usd: 700, eur: 600 }, year: { usd: 7300, eur: 6300 } }, team: { month: { usd: 9900 }, year: { usd: 99800 } } }
    const full = { solo: { month: { usd: 1400, eur: 1200 }, year: { usd: 14600, eur: 13000 } }, team: { month: { usd: 9900 }, year: { usd: 99800 } } }
    expect(getRegularPrices(sold, full)).toEqual({ solo: full.solo })
    // A failed full-price lookup keeps the plan, without amounts, so the full price is never guessed.
    expect(getRegularPrices(sold, { ...full, solo: { month: {}, year: {} } })).toEqual({ solo: { month: {}, year: {} } })
    expect(tierDiscountPercent('p50')).toBe(50)
    expect(tierDiscountPercent('p85')).toBe(15)
  })

  it.concurrent('grants the smallest discount among the buyer countries', () => {
    expect(priceTierForCountries(['IN'])).toBe('p50')
    // Indian IP with a German card or address pays full price.
    expect(priceTierForCountries(['IN', 'DE'])).toBe('p100')
    // Indian IP with a p85 territory pays p85.
    expect(priceTierForCountries(['IN', 'AX'])).toBe('p85')
    expect(priceTierForCountries(['IN', null, 'US'])).toBe('p100')
    expect(priceTierForCountries([null, undefined])).toBe('p100')
    expect(isCheaperTier('p50', 'p85')).toBe(true)
    expect(isCheaperTier('p100', 'p85')).toBe(false)
    expect(isCheaperTier('p85', 'p85')).toBe(false)
  })

  it.concurrent('puts every country with a currency in a tier', () => {
    for (const country of ['US', 'GB', 'JP', 'BR', 'MC', 'RE', 'JE', 'LI', 'TW'])
      expect(PRICE_TIERS).toContain(priceTierForCountry(country))
  })

  it.concurrent('reads the regional price for the tier, account and interval', () => {
    const regional = { p50: { price_m_id: 'price_m_ee', price_y_id: 'price_y_ee', price_m_id_us: 'price_m_us', price_y_id_us: ' ' } }
    expect(getRegionalPlanPriceId(regional, 'p50', 'ee', 'month')).toBe('price_m_ee')
    expect(getRegionalPlanPriceId(regional, 'p50', 'ee', 'year')).toBe('price_y_ee')
    expect(getRegionalPlanPriceId(regional, 'p50', 'us', 'month')).toBe('price_m_us')
    expect(getRegionalPlanPriceId(regional, 'p50', 'us', 'year')).toBeNull()
    expect(getRegionalPlanPriceId(regional, 'p85', 'ee', 'month')).toBeNull()
    expect(getRegionalPlanPriceId(null, 'p50', 'ee', 'month')).toBeNull()
    expect(getRegionalPlanPriceId({ p50: 'price_x' }, 'p50', 'ee', 'month')).toBeNull()
  })

  it.concurrent('finds the tier of a regional price', () => {
    const regional = { p85: { price_m_id: 'price_m_p85' }, p50: { price_m_id: 'price_m_ee', price_y_id_us: 'price_y_us' } }
    expect(getRegionalPriceTier(regional, 'price_y_us')).toBe('p50')
    expect(getRegionalPriceTier(regional, 'price_m_p85')).toBe('p85')
    expect(getRegionalPriceTier(regional, 'price_full')).toBeNull()
    expect(getRegionalPriceTier({ p999: { price_m_id: 'price_full' } }, 'price_full')).toBeNull()
    expect(getRegionalPriceTier(null, 'price_full')).toBeNull()
  })

  it.concurrent('reads what a price bills, in USD', () => {
    const amounts = { price_y_old: 14600, price_y_p50_old: 7300, price_bad: 'x', price_negative: -1 }
    expect(getPriceAmount(amounts, 'price_y_old')).toBe(146)
    expect(getPriceAmount(amounts, 'price_y_p50_old')).toBe(73)
    expect(getPriceAmount(amounts, 'price_current')).toBeNull()
    expect(getPriceAmount(amounts, 'price_bad')).toBeNull()
    expect(getPriceAmount(amounts, 'price_negative')).toBeNull()
    expect(getPriceAmount(null, 'price_y_old')).toBeNull()
    expect(getPriceAmount(['price_y_old'], 'price_y_old')).toBeNull()
  })
})
