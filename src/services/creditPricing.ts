import type { Database } from '~/types/database.types'
import { formatNumber } from '~/services/formatLocale'

export type CreditMetricType = Database['public']['Enums']['credit_metric_type']

export interface CreditPricingStep {
  type: CreditMetricType
  step_min: number
  step_max: number
  price_per_unit: number
  unit_factor: number
  org_id?: string | null
}

type Translate = (key: string, values?: Record<string, string | number>) => string

export const creditPricingMetricOrder: CreditMetricType[] = ['mau', 'bandwidth', 'storage', 'build_time', 'terminal_time']

/** Bandwidth is unlimited on every plan: it is never priced in credits. */
export type CreditPricedMetricType = Exclude<CreditMetricType, 'bandwidth'>

export const creditPricedMetrics: CreditPricedMetricType[] = ['mau', 'storage', 'build_time', 'terminal_time']

export function isCreditPricedMetric(metric: CreditMetricType): metric is CreditPricedMetricType {
  return metric !== 'bandwidth'
}

const creditPricingUnitLabelKeys: Record<CreditMetricType, string> = {
  mau: 'credits-pricing-unit-per-1k-users',
  bandwidth: 'credits-pricing-unit-per-gib',
  storage: 'credits-pricing-unit-per-gib',
  build_time: 'credits-pricing-unit-per-minute',
  terminal_time: 'credits-pricing-unit-per-minute',
}

function getMetricOrder(metric: CreditMetricType) {
  const index = creditPricingMetricOrder.indexOf(metric)
  return index === -1 ? Number.MAX_SAFE_INTEGER : index
}

function isOpenEndedTier(step: Pick<CreditPricingStep, 'step_max'>) {
  return !Number.isFinite(step.step_max) || step.step_max >= Number.MAX_SAFE_INTEGER
}

function toBilledUnits(step: Pick<CreditPricingStep, 'unit_factor'>, rawValue: number) {
  const factor = step.unit_factor || 1
  return Math.ceil(rawValue / factor)
}

function formatCreditTierAmount(metric: CreditMetricType, billedUnits: number, t: Translate) {
  const formattedAmount = formatNumber(billedUnits, {
    maximumFractionDigits: 0,
    notation: metric === 'mau' ? 'compact' : 'standard',
    compactDisplay: 'short',
  })

  if ((metric === 'bandwidth' || metric === 'storage') && billedUnits >= 1024 && billedUnits % 1024 === 0)
    return `${formatNumber(billedUnits / 1024, { maximumFractionDigits: 0 })} TB`

  if (metric === 'bandwidth' || metric === 'storage')
    return `${formattedAmount} GiB`

  if (metric === 'build_time' || metric === 'terminal_time')
    return t('minutes-short', { minutes: formattedAmount })

  return formattedAmount
}

export function sortCreditPricingSteps(steps: CreditPricingStep[]) {
  return [...steps].sort((left, right) => {
    const metricOrderDiff = getMetricOrder(left.type) - getMetricOrder(right.type)
    if (metricOrderDiff !== 0)
      return metricOrderDiff

    if (left.step_min !== right.step_min)
      return left.step_min - right.step_min

    return left.step_max - right.step_max
  })
}

export function getFirstTierCreditUnitPricing(steps: CreditPricingStep[]) {
  return sortCreditPricingSteps(steps).reduce<Partial<Record<CreditPricedMetricType, number>>>((pricing, step) => {
    if (isCreditPricedMetric(step.type))
      pricing[step.type] ??= step.price_per_unit

    return pricing
  }, {})
}

export function formatCreditPriceValue(pricePerUnit: number, currency = 'USD') {
  return formatNumber(pricePerUnit, {
    style: 'currency',
    currency,
    minimumFractionDigits: 2,
    maximumFractionDigits: 4,
  })
}

/** Formats a localized display rate per 1,000 users for MAU, or per billed unit for other metrics. */
export function formatCreditPricingPrice(
  metric: CreditMetricType,
  pricePerUnit: number,
  t: Translate,
  unitFactor = 1,
  currency = 'USD',
) {
  const displayPrice = metric === 'mau' ? (pricePerUnit * 1000) / (unitFactor || 1) : pricePerUnit
  return t('credits-pricing-price', {
    price: formatCreditPriceValue(displayPrice, currency),
    unit: t(creditPricingUnitLabelKeys[metric]),
  })
}

/** Labels actual user thresholds for MAU and billed-unit thresholds for the other metrics. */
export function formatCreditPricingTierLabel(
  step: Pick<CreditPricingStep, 'type' | 'step_min' | 'step_max' | 'unit_factor'>,
  t: Translate,
) {
  const minUnits = step.type === 'mau' ? step.step_min : toBilledUnits(step, step.step_min)
  const maxUnits = step.type === 'mau' ? step.step_max : toBilledUnits(step, step.step_max)
  const openEnded = isOpenEndedTier(step)

  // A single unbounded tier (one flat price) has no upper limit to show.
  if (step.step_min === 0 && openEnded)
    return t('credits-pricing-tier-all')

  if (step.step_min === 0) {
    return t('credits-pricing-tier-first', {
      to: formatCreditTierAmount(step.type, maxUnits, t),
    })
  }

  if (openEnded) {
    return t('credits-pricing-tier-over', {
      from: formatCreditTierAmount(step.type, minUnits, t),
    })
  }

  return t('credits-pricing-tier-range', {
    from: formatCreditTierAmount(step.type, minUnits, t),
    to: formatCreditTierAmount(step.type, maxUnits, t),
  })
}
