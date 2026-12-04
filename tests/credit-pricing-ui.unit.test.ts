import { createPinia, setActivePinia } from 'pinia'
import { beforeEach, describe, expect, it } from 'vitest'
import { formatCreditPricingPrice, formatCreditPricingTierLabel, getFirstTierCreditUnitPricing } from '../src/services/creditPricing'
import { useMainStore } from '../src/stores/main'

const messages: Record<string, string> = {
  'minutes-short': '{minutes}m',
  'credits-pricing-price': '{price} {unit}',
  'credits-pricing-tier-all': 'Any amount',
  'credits-pricing-tier-first': 'Up to {to}',
  'credits-pricing-tier-range': 'From {from} to {to}',
  'credits-pricing-tier-over': 'Over {from}',
  'credits-pricing-unit-per-gib': 'per GiB',
  'credits-pricing-unit-per-1k-users': 'per 1k users',
  'credits-pricing-unit-per-minute': 'per minute',
}

function t(key: string, values: Record<string, string | number> = {}) {
  const template = messages[key] ?? key
  return template.replaceAll(/\{(\w+)\}/g, (_match, placeholder) => String(values[placeholder] ?? `{${placeholder}}`))
}

function setAccountFormatLocale(formatLocale: string) {
  setActivePinia(createPinia())
  const main = useMainStore()
  main.user = { format_locale: formatLocale } as typeof main.user
}

function formatUsd(locale: string, value: number) {
  return new Intl.NumberFormat(locale, {
    style: 'currency',
    currency: 'USD',
    minimumFractionDigits: 2,
    maximumFractionDigits: 4,
  }).format(value)
}

describe('credit pricing UI helpers', () => {
  beforeEach(() => {
    setAccountFormatLocale('en-GB')
  })

  it('shows MAU rates per 1,000 users without losing small tier prices', () => {
    expect(formatCreditPricingPrice('mau', 0.003, t)).toBe(`${formatUsd('en-GB', 3)} per 1k users`)
    expect(formatCreditPricingPrice('mau', 0.00025, t)).toBe(`${formatUsd('en-GB', 0.25)} per 1k users`)
    expect(formatCreditPricingPrice('bandwidth', 0.06, t)).toBe(`${formatUsd('en-GB', 0.06)} per GiB`)
    expect(formatCreditPricingPrice('storage', 0.09, t)).toBe(`${formatUsd('en-GB', 0.09)} per GiB`)
  })

  it('normalizes custom MAU pricing units while keeping actual user thresholds', () => {
    expect(formatCreditPricingPrice('mau', 3, t, 1000)).toBe(`${formatUsd('en-GB', 3)} per 1k users`)
    expect(formatCreditPricingTierLabel({ type: 'mau', step_min: 0, step_max: 1000000, unit_factor: 1000 }, t)).toBe('Up to 1m')
  })

  it('formats first build_time tiers with generic translated labels', () => {
    expect(formatCreditPricingTierLabel({
      type: 'build_time',
      step_min: 0,
      step_max: 6000,
      unit_factor: 60,
    }, t)).toBe('Up to 100m')

    expect(formatCreditPricingPrice('build_time', 0.08, t)).toBe(`${formatUsd('en-GB', 0.08)} per minute`)
  })

  it('labels a single unbounded tier without printing the bigint ceiling', () => {
    expect(formatCreditPricingTierLabel({
      type: 'terminal_time',
      step_min: 0,
      step_max: 9223372036854775807,
      unit_factor: 60,
    }, t)).toBe('Any amount')
  })

  it('formats prices from the selected account convention', () => {
    setAccountFormatLocale('fr-FR')

    expect(formatCreditPricingPrice('build_time', 0.08, t)).toBe(`${formatUsd('fr-FR', 0.08)} per minute`)
    expect(formatCreditPricingPrice('mau', 0.003, t)).toBe(`${formatUsd('fr-FR', 3)} per 1k users`)
  })

  it('falls back to generic tier copy for custom org-scoped ranges', () => {
    expect(formatCreditPricingTierLabel({
      type: 'build_time',
      step_min: 3000,
      step_max: 9000,
      unit_factor: 60,
    }, t)).toBe('From 50m to 150m')

    expect(formatCreditPricingTierLabel({
      type: 'build_time',
      step_min: 9000,
      step_max: Number.MAX_SAFE_INTEGER,
      unit_factor: 60,
    }, t)).toBe('Over 150m')
  })

  it('formats bounded custom ranges with both dynamic endpoints', () => {
    expect(formatCreditPricingTierLabel({
      type: 'build_time',
      step_min: 5000,
      step_max: 6000,
      unit_factor: 60,
    }, t)).toBe('From 84m to 100m')
  })

  it('derives the visible first-tier pricing from the shared step list', () => {
    expect(getFirstTierCreditUnitPricing([
      {
        type: 'build_time',
        step_min: 6000,
        step_max: 30000,
        price_per_unit: 0.07,
        unit_factor: 60,
      },
      {
        type: 'bandwidth',
        step_min: 0,
        step_max: 1099511627776,
        price_per_unit: 0.06,
        unit_factor: 1073741824,
      },
      {
        type: 'build_time',
        step_min: 0,
        step_max: 6000,
        price_per_unit: 0.08,
        unit_factor: 60,
      },
    ])).toEqual({
      // Bandwidth is unlimited on every plan: never priced, even if a step is present.
      build_time: 0.08,
    })
  })
})
