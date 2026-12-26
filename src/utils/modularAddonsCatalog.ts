export type ModularAddonKey
  = | 'custom_domain'
    | 'channel_self'
    | 'serving_regions'
    | 'build_speed'
    | 'sso_rbac'
    | 'compliance_legal'
    | 'managed_byoc'
    | 'sla_selfhost'

export type ModularAddonBundleKey = 'security_delivery_bundle' | 'enterprise_all_in_bundle'

export type ModularAddonBillingInterval = 'month' | 'year'

export interface ModularAddonDefinition {
  key: ModularAddonKey
  nameKey: string
  descriptionKey: string
  monthlyUsd: number
  yearlyUsd: number
}

export interface ModularAddonBundleDefinition {
  key: ModularAddonBundleKey
  nameKey: string
  monthlyUsd: number
  yearlyUsd: number
  coveredKeys: readonly ModularAddonKey[]
}

export interface ModularAddonsQuote {
  rawMonthlyUsd: number
  finalMonthlyUsd: number
  rawYearlyUsd: number
  finalYearlyUsd: number
  appliedBundle: ModularAddonBundleKey | null
  savingsMonthlyUsd: number
  savingsYearlyUsd: number
}

export const MODULAR_ADDONS: readonly ModularAddonDefinition[] = [
  {
    key: 'custom_domain',
    nameKey: 'modular-addon-custom-domain-name',
    descriptionKey: 'modular-addon-custom-domain-desc',
    monthlyUsd: 19,
    yearlyUsd: 190,
  },
  {
    key: 'channel_self',
    nameKey: 'modular-addon-channel-self-name',
    descriptionKey: 'modular-addon-channel-self-desc',
    monthlyUsd: 19,
    yearlyUsd: 190,
  },
  {
    key: 'serving_regions',
    nameKey: 'modular-addon-serving-regions-name',
    descriptionKey: 'modular-addon-serving-regions-desc',
    monthlyUsd: 29,
    yearlyUsd: 290,
  },
  {
    key: 'build_speed',
    nameKey: 'modular-addon-build-speed-name',
    descriptionKey: 'modular-addon-build-speed-desc',
    monthlyUsd: 29,
    yearlyUsd: 290,
  },
  {
    key: 'sso_rbac',
    nameKey: 'modular-addon-sso-rbac-name',
    descriptionKey: 'modular-addon-sso-rbac-desc',
    monthlyUsd: 99,
    yearlyUsd: 990,
  },
  {
    key: 'compliance_legal',
    nameKey: 'modular-addon-compliance-legal-name',
    descriptionKey: 'modular-addon-compliance-legal-desc',
    monthlyUsd: 99,
    yearlyUsd: 990,
  },
  {
    key: 'managed_byoc',
    nameKey: 'modular-addon-managed-byoc-name',
    descriptionKey: 'modular-addon-managed-byoc-desc',
    monthlyUsd: 149,
    yearlyUsd: 1490,
  },
  {
    key: 'sla_selfhost',
    nameKey: 'modular-addon-sla-selfhost-name',
    descriptionKey: 'modular-addon-sla-selfhost-desc',
    monthlyUsd: 249,
    yearlyUsd: 2490,
  },
] as const

const SECURITY_DELIVERY_COVERED_KEYS: readonly ModularAddonKey[] = [
  'custom_domain',
  'channel_self',
  'serving_regions',
  'sso_rbac',
  'compliance_legal',
] as const

const ALL_ADDON_KEYS: readonly ModularAddonKey[] = MODULAR_ADDONS.map(addon => addon.key)

export const MODULAR_ADDON_BUNDLES: Readonly<Record<ModularAddonBundleKey, ModularAddonBundleDefinition>> = {
  security_delivery_bundle: {
    key: 'security_delivery_bundle',
    nameKey: 'modular-addon-bundle-security-delivery',
    monthlyUsd: 149,
    yearlyUsd: 1490,
    coveredKeys: SECURITY_DELIVERY_COVERED_KEYS,
  },
  enterprise_all_in_bundle: {
    key: 'enterprise_all_in_bundle',
    nameKey: 'modular-addon-bundle-enterprise-all-in',
    monthlyUsd: 399,
    yearlyUsd: 3990,
    coveredKeys: ALL_ADDON_KEYS,
  },
}

const ADDON_MAP = new Map<ModularAddonKey, ModularAddonDefinition>(
  MODULAR_ADDONS.map(addon => [addon.key, addon]),
)

const SECURITY_DELIVERY_KEY_SET = new Set<ModularAddonKey>(SECURITY_DELIVERY_COVERED_KEYS)

export function getModularAddonByKey(key: ModularAddonKey): ModularAddonDefinition {
  const addon = ADDON_MAP.get(key)
  if (!addon)
    throw new Error(`Unknown modular add-on key: ${key}`)
  return addon
}

export function calculateModularAddonsQuote(
  selectedKeys: readonly ModularAddonKey[],
  interval: ModularAddonBillingInterval = 'month',
): ModularAddonsQuote {
  const uniqueAddons: ModularAddonDefinition[] = []
  const seen = new Set<ModularAddonKey>()

  for (const key of selectedKeys) {
    if (seen.has(key))
      continue
    const addon = ADDON_MAP.get(key)
    if (!addon)
      continue
    seen.add(key)
    uniqueAddons.push(addon)
  }

  let rawMonthlyUsd = 0
  let rawYearlyUsd = 0
  let securityCoveredMonthly = 0
  let securityCoveredYearly = 0
  let securityUncoveredMonthly = 0
  let securityUncoveredYearly = 0

  for (const addon of uniqueAddons) {
    rawMonthlyUsd += addon.monthlyUsd
    rawYearlyUsd += addon.yearlyUsd
    if (SECURITY_DELIVERY_KEY_SET.has(addon.key)) {
      securityCoveredMonthly += addon.monthlyUsd
      securityCoveredYearly += addon.yearlyUsd
    }
    else {
      securityUncoveredMonthly += addon.monthlyUsd
      securityUncoveredYearly += addon.yearlyUsd
    }
  }

  if (uniqueAddons.length === 0) {
    return {
      rawMonthlyUsd: 0,
      finalMonthlyUsd: 0,
      rawYearlyUsd: 0,
      finalYearlyUsd: 0,
      appliedBundle: null,
      savingsMonthlyUsd: 0,
      savingsYearlyUsd: 0,
    }
  }

  let finalMonthlyUsd = rawMonthlyUsd
  let finalYearlyUsd = rawYearlyUsd
  let appliedBundle: ModularAddonBundleKey | null = null

  const securityBundle = MODULAR_ADDON_BUNDLES.security_delivery_bundle
  const securityCheaper = interval === 'year'
    ? securityBundle.yearlyUsd < securityCoveredYearly
    : securityBundle.monthlyUsd < securityCoveredMonthly

  if (securityCheaper) {
    finalMonthlyUsd = securityBundle.monthlyUsd + securityUncoveredMonthly
    finalYearlyUsd = securityBundle.yearlyUsd + securityUncoveredYearly
    appliedBundle = 'security_delivery_bundle'
  }

  const allInBundle = MODULAR_ADDON_BUNDLES.enterprise_all_in_bundle
  const allInCheaper = interval === 'year'
    ? allInBundle.yearlyUsd < finalYearlyUsd
    : allInBundle.monthlyUsd < finalMonthlyUsd

  if (allInCheaper) {
    finalMonthlyUsd = allInBundle.monthlyUsd
    finalYearlyUsd = allInBundle.yearlyUsd
    appliedBundle = 'enterprise_all_in_bundle'
  }

  return {
    rawMonthlyUsd,
    finalMonthlyUsd,
    rawYearlyUsd,
    finalYearlyUsd,
    appliedBundle,
    savingsMonthlyUsd: Math.max(0, rawMonthlyUsd - finalMonthlyUsd),
    savingsYearlyUsd: Math.max(0, rawYearlyUsd - finalYearlyUsd),
  }
}
