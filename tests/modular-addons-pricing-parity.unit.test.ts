import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import {
  calculateModularAddonsQuote,
  MODULAR_ADDON_BUNDLES,
  MODULAR_ADDONS,
  type ModularAddonBundleKey,
  type ModularAddonKey,
} from '../src/utils/modularAddonsCatalog.ts'

interface ContractAddon {
  canonicalId: string
  consoleKey: ModularAddonKey
  websiteId: string
  monthlyUsd: number
  yearlyUsd: number
  inSecurityDeliveryBundle: boolean
}

interface ContractBundle {
  consoleKey: ModularAddonBundleKey
  websiteId: string
  monthlyUsd: number
  yearlyUsd: number
  coveredCanonicalIds: string[]
}

interface ContractSpotCheck {
  addons: string[]
  rawMonthlyUsd: number
  finalMonthlyUsd: number
  rawYearlyUsd: number
  finalYearlyUsd: number
  appliedBundle: 'security_delivery' | 'enterprise_all_in' | null
  savingsMonthlyUsd: number
  savingsYearlyUsd: number
  standaloneAddons: string[]
  bonusIncludedAddons: string[]
}

interface PricingContract {
  version: number
  yearlyMultiplier: number
  addons: ContractAddon[]
  bundles: Record<'security_delivery' | 'enterprise_all_in', ContractBundle>
  expectedQuotesSha256: string
  spotChecks: ContractSpotCheck[]
}

const contract = JSON.parse(
  readFileSync(new URL('./fixtures/modular-addons-pricing-contract.json', import.meta.url), 'utf8'),
) as PricingContract

const consoleToCanonical = new Map(contract.addons.map(addon => [addon.consoleKey, addon.canonicalId]))
const canonicalToConsole = new Map(contract.addons.map(addon => [addon.canonicalId, addon.consoleKey]))
const bundleConsoleToCanonical = new Map(
  Object.entries(contract.bundles).map(([canonicalId, bundle]) => [bundle.consoleKey, canonicalId as 'security_delivery' | 'enterprise_all_in']),
)

function deriveBundleMembership(
  selectedKeys: readonly ModularAddonKey[],
  appliedBundle: ModularAddonBundleKey | null,
): { standaloneAddons: string[], bonusIncludedAddons: string[] } {
  const selectedSet = new Set(selectedKeys)
  if (!appliedBundle) {
    return {
      standaloneAddons: selectedKeys.map(key => consoleToCanonical.get(key)!),
      bonusIncludedAddons: [],
    }
  }
  const coveredKeys = MODULAR_ADDON_BUNDLES[appliedBundle].coveredKeys
  const coveredSet = new Set(coveredKeys)
  return {
    standaloneAddons: selectedKeys.filter(key => !coveredSet.has(key)).map(key => consoleToCanonical.get(key)!),
    bonusIncludedAddons: coveredKeys.filter(key => !selectedSet.has(key)).map(key => consoleToCanonical.get(key)!),
  }
}

describe('modular-addons-pricing-contract parity', () => {
  it('catalog and bundle definitions match the shared contract', () => {
    expect(contract.version).toBe(1)
    expect(MODULAR_ADDONS).toHaveLength(contract.addons.length)
    expect(
      MODULAR_ADDONS.map(addon => ({
        consoleKey: addon.key,
        monthlyUsd: addon.monthlyUsd,
        yearlyUsd: addon.yearlyUsd,
      })),
    ).toEqual(
      contract.addons.map(addon => ({
        consoleKey: addon.consoleKey,
        monthlyUsd: addon.monthlyUsd,
        yearlyUsd: addon.yearlyUsd,
      })),
    )

    const securityBundle = MODULAR_ADDON_BUNDLES.security_delivery_bundle
    expect(securityBundle.key).toBe(contract.bundles.security_delivery.consoleKey)
    expect(securityBundle.monthlyUsd).toBe(contract.bundles.security_delivery.monthlyUsd)
    expect(securityBundle.yearlyUsd).toBe(contract.bundles.security_delivery.yearlyUsd)
    expect(securityBundle.coveredKeys.map(key => consoleToCanonical.get(key))).toEqual(
      contract.bundles.security_delivery.coveredCanonicalIds,
    )
    expect(securityBundle.coveredKeys).not.toContain('build_speed')

    const allInBundle = MODULAR_ADDON_BUNDLES.enterprise_all_in_bundle
    expect(allInBundle.key).toBe(contract.bundles.enterprise_all_in.consoleKey)
    expect(allInBundle.monthlyUsd).toBe(contract.bundles.enterprise_all_in.monthlyUsd)
    expect(allInBundle.yearlyUsd).toBe(contract.bundles.enterprise_all_in.yearlyUsd)
    expect(allInBundle.coveredKeys.map(key => consoleToCanonical.get(key))).toEqual(
      contract.bundles.enterprise_all_in.coveredCanonicalIds,
    )
  })

  it('matches the canonical SHA-256 digest across all 256 add-on combinations (month & year)', () => {
    const rows: string[] = []
    const totalMasks = 1 << contract.addons.length
    expect(totalMasks).toBe(256)

    for (let mask = 0; mask < totalMasks; mask++) {
      const selectedKeys = contract.addons.filter((_, index) => (mask & (1 << index)) !== 0).map(addon => addon.consoleKey)
      const monthQuote = calculateModularAddonsQuote(selectedKeys, 'month')
      const yearQuote = calculateModularAddonsQuote(selectedKeys, 'year')

      expect(yearQuote).toEqual(monthQuote)
      expect(monthQuote.rawYearlyUsd).toBe(monthQuote.rawMonthlyUsd * contract.yearlyMultiplier)
      expect(monthQuote.finalYearlyUsd).toBe(monthQuote.finalMonthlyUsd * contract.yearlyMultiplier)
      expect(monthQuote.savingsYearlyUsd).toBe(monthQuote.savingsMonthlyUsd * contract.yearlyMultiplier)

      const appliedBundle = monthQuote.appliedBundle ? (bundleConsoleToCanonical.get(monthQuote.appliedBundle) ?? null) : null
      const { standaloneAddons, bonusIncludedAddons } = deriveBundleMembership(selectedKeys, monthQuote.appliedBundle)

      rows.push(
        `${mask}|${monthQuote.rawMonthlyUsd}|${monthQuote.finalMonthlyUsd}|${monthQuote.rawYearlyUsd}|${monthQuote.finalYearlyUsd}|${appliedBundle ?? 'none'}|${monthQuote.savingsMonthlyUsd}|${monthQuote.savingsYearlyUsd}|${standaloneAddons.join(',')}|${bonusIncludedAddons.join(',')}`,
      )
    }

    const digest = createHash('sha256').update(rows.join('\n')).digest('hex')
    expect(digest).toBe(contract.expectedQuotesSha256)
  })

  it('matches every explicit spot-check scenario in the contract', () => {
    for (const check of contract.spotChecks) {
      const orderedKeys = contract.addons
        .filter(addon => check.addons.includes(addon.canonicalId))
        .map(addon => addon.consoleKey)
      const unsortedInput = check.addons.map(id => canonicalToConsole.get(id)!)
      const monthQuote = calculateModularAddonsQuote(unsortedInput, 'month')
      const yearQuote = calculateModularAddonsQuote(unsortedInput, 'year')
      const { standaloneAddons, bonusIncludedAddons } = deriveBundleMembership(orderedKeys, monthQuote.appliedBundle)

      expect(yearQuote).toEqual(monthQuote)
      expect({
        addons: check.addons,
        rawMonthlyUsd: monthQuote.rawMonthlyUsd,
        finalMonthlyUsd: monthQuote.finalMonthlyUsd,
        rawYearlyUsd: monthQuote.rawYearlyUsd,
        finalYearlyUsd: monthQuote.finalYearlyUsd,
        appliedBundle: monthQuote.appliedBundle ? (bundleConsoleToCanonical.get(monthQuote.appliedBundle) ?? null) : null,
        savingsMonthlyUsd: monthQuote.savingsMonthlyUsd,
        savingsYearlyUsd: monthQuote.savingsYearlyUsd,
        standaloneAddons,
        bonusIncludedAddons,
      }).toEqual(check)
    }
  })
})
