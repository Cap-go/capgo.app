import { describe, expect, it } from 'vitest'
import {
  calculateModularAddonsQuote,
  getModularAddonByKey,
  MODULAR_ADDON_BUNDLES,
  MODULAR_ADDONS,
} from '../src/utils/modularAddonsCatalog.ts'

describe('modularAddonsCatalog', () => {
  it('defines the exact 8 infra-driven optional modules with 2 months free yearly pricing', () => {
    expect(MODULAR_ADDONS.map(addon => addon.key)).toEqual([
      'custom_domain',
      'channel_self',
      'serving_regions',
      'build_speed',
      'sso_rbac',
      'compliance_legal',
      'managed_byoc',
      'sla_selfhost',
    ])

    expect(MODULAR_ADDONS.map(addon => [addon.key, addon.monthlyUsd, addon.yearlyUsd])).toEqual([
      ['custom_domain', 19, 190],
      ['channel_self', 19, 190],
      ['serving_regions', 29, 290],
      ['build_speed', 29, 290],
      ['sso_rbac', 99, 990],
      ['compliance_legal', 99, 990],
      ['managed_byoc', 149, 1490],
      ['sla_selfhost', 249, 2490],
    ])
  })

  it('defines both auto-bundles with accurate coverage and prices', () => {
    expect(MODULAR_ADDON_BUNDLES.security_delivery_bundle).toMatchObject({
      key: 'security_delivery_bundle',
      monthlyUsd: 149,
      yearlyUsd: 1490,
      coveredKeys: ['custom_domain', 'channel_self', 'serving_regions', 'sso_rbac', 'compliance_legal'],
    })
    expect(MODULAR_ADDON_BUNDLES.enterprise_all_in_bundle).toMatchObject({
      key: 'enterprise_all_in_bundle',
      monthlyUsd: 399,
      yearlyUsd: 3990,
      coveredKeys: MODULAR_ADDONS.map(addon => addon.key),
    })
  })

  it('returns zeroed quote for empty selection', () => {
    expect(calculateModularAddonsQuote([], 'month')).toEqual({
      rawMonthlyUsd: 0,
      finalMonthlyUsd: 0,
      rawYearlyUsd: 0,
      finalYearlyUsd: 0,
      appliedBundle: null,
      savingsMonthlyUsd: 0,
      savingsYearlyUsd: 0,
    })
  })

  it('does not apply a bundle when a-la-carte is cheaper or equal', () => {
    // 19 + 19 + 29 = 67 (< 149)
    expect(calculateModularAddonsQuote(['custom_domain', 'channel_self', 'serving_regions'], 'month')).toEqual({
      rawMonthlyUsd: 67,
      finalMonthlyUsd: 67,
      rawYearlyUsd: 670,
      finalYearlyUsd: 670,
      appliedBundle: null,
      savingsMonthlyUsd: 0,
      savingsYearlyUsd: 0,
    })

    // 99 + 29 + 19 = 147 (< 149)
    expect(calculateModularAddonsQuote(['sso_rbac', 'serving_regions', 'custom_domain'], 'year')).toEqual({
      rawMonthlyUsd: 147,
      finalMonthlyUsd: 147,
      rawYearlyUsd: 1470,
      finalYearlyUsd: 1470,
      appliedBundle: null,
      savingsMonthlyUsd: 0,
      savingsYearlyUsd: 0,
    })
  })

  it('auto-applies security_delivery_bundle when covered items exceed $149/mo', () => {
    // 99 + 99 = 198 -> 149 (save 49/mo, 490/yr)
    expect(calculateModularAddonsQuote(['sso_rbac', 'compliance_legal'], 'month')).toEqual({
      rawMonthlyUsd: 198,
      finalMonthlyUsd: 149,
      rawYearlyUsd: 1980,
      finalYearlyUsd: 1490,
      appliedBundle: 'security_delivery_bundle',
      savingsMonthlyUsd: 49,
      savingsYearlyUsd: 490,
    })

    // 99 + 29 + 19 + 19 = 166 -> 149 (save 17/mo, 170/yr)
    expect(calculateModularAddonsQuote(['sso_rbac', 'serving_regions', 'custom_domain', 'channel_self'], 'year')).toEqual({
      rawMonthlyUsd: 166,
      finalMonthlyUsd: 149,
      rawYearlyUsd: 1660,
      finalYearlyUsd: 1490,
      appliedBundle: 'security_delivery_bundle',
      savingsMonthlyUsd: 17,
      savingsYearlyUsd: 170,
    })
  })

  it('combines security_delivery_bundle with uncovered extras when still cheaper than enterprise_all_in_bundle', () => {
    // Covered: 99 + 99 = 198 -> 149. Uncovered: 249. Total: 398 (< 399 enterprise all-in!)
    expect(calculateModularAddonsQuote(['sso_rbac', 'compliance_legal', 'sla_selfhost'], 'month')).toEqual({
      rawMonthlyUsd: 447,
      finalMonthlyUsd: 398,
      rawYearlyUsd: 4470,
      finalYearlyUsd: 3980,
      appliedBundle: 'security_delivery_bundle',
      savingsMonthlyUsd: 49,
      savingsYearlyUsd: 490,
    })

    // Covered: 99 + 99 = 198 -> 149. Uncovered: 29 + 149 = 178. Total: 327 (< 399)
    expect(calculateModularAddonsQuote(['sso_rbac', 'compliance_legal', 'build_speed', 'managed_byoc'], 'year')).toEqual({
      rawMonthlyUsd: 376,
      finalMonthlyUsd: 327,
      rawYearlyUsd: 3760,
      finalYearlyUsd: 3270,
      appliedBundle: 'security_delivery_bundle',
      savingsMonthlyUsd: 49,
      savingsYearlyUsd: 490,
    })
  })

  it('auto-applies enterprise_all_in_bundle when cheaper than a-la-carte or security bundle + extras', () => {
    // Security bundle + extras would be 149 + 29 + 249 = 427 > 399 -> enterprise_all_in_bundle ($399)
    expect(calculateModularAddonsQuote(['sso_rbac', 'compliance_legal', 'build_speed', 'sla_selfhost'], 'month')).toEqual({
      rawMonthlyUsd: 476,
      finalMonthlyUsd: 399,
      rawYearlyUsd: 4760,
      finalYearlyUsd: 3990,
      appliedBundle: 'enterprise_all_in_bundle',
      savingsMonthlyUsd: 77,
      savingsYearlyUsd: 770,
    })

    // Pure uncovered a-la-carte: 29 + 149 + 249 = 427 > 399 -> enterprise_all_in_bundle ($399)
    expect(calculateModularAddonsQuote(['build_speed', 'managed_byoc', 'sla_selfhost'], 'year')).toEqual({
      rawMonthlyUsd: 427,
      finalMonthlyUsd: 399,
      rawYearlyUsd: 4270,
      finalYearlyUsd: 3990,
      appliedBundle: 'enterprise_all_in_bundle',
      savingsMonthlyUsd: 28,
      savingsYearlyUsd: 280,
    })

    // All 8 modules: 692/mo -> 399/mo
    expect(calculateModularAddonsQuote(MODULAR_ADDONS.map(addon => addon.key), 'month')).toEqual({
      rawMonthlyUsd: 692,
      finalMonthlyUsd: 399,
      rawYearlyUsd: 6920,
      finalYearlyUsd: 3990,
      appliedBundle: 'enterprise_all_in_bundle',
      savingsMonthlyUsd: 293,
      savingsYearlyUsd: 2930,
    })
  })

  it('deduplicates repeated keys and looks up known keys safely', () => {
    expect(calculateModularAddonsQuote(['custom_domain', 'custom_domain', 'sso_rbac'], 'month')).toEqual({
      rawMonthlyUsd: 118,
      finalMonthlyUsd: 118,
      rawYearlyUsd: 1180,
      finalYearlyUsd: 1180,
      appliedBundle: null,
      savingsMonthlyUsd: 0,
      savingsYearlyUsd: 0,
    })

    expect(getModularAddonByKey('sso_rbac').monthlyUsd).toBe(99)
    expect(() => getModularAddonByKey('unknown_addon' as any)).toThrow('Unknown modular add-on key')
  })
})
