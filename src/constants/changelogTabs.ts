import type { LocationQuery } from 'vue-router'
import type { Tab } from '~/components/comp_def'
import IconLayoutDashboard from '~/icons/layout-dashboard.svg?component'
import IconPackage from '~/icons/package.svg?component'
import IconPuzzle from '~/icons/puzzle.svg?component'
import IconRefreshCw from '~/icons/refresh.svg?component'
import IconTerminal from '~/icons/terminal.svg?component'

export const changelogTabs: Tab[] = [
  { label: 'changelog-product-console', icon: IconLayoutDashboard, key: 'console' },
  { label: 'changelog-product-cli', icon: IconTerminal, key: 'cli' },
  { label: 'changelog-product-updater', icon: IconRefreshCw, key: 'updater' },
  { label: 'changelog-product-plugins', icon: IconPuzzle, key: 'plugin' },
  { label: 'changelog-product-dependency', icon: IconPackage, key: 'dependency' },
  { label: 'changelog-product-capacitor', icon: IconPackage, key: 'capacitor' },
]

/**
 * Builds the query object when switching changelog products: keeps shared
 * filters (such as `q`) while dropping product-specific filters (`repo`,
 * `since`, `to`, `features`, `platforms`).
 */
export function buildChangelogProductQuery(currentQuery: LocationQuery, product: string): Record<string, string> {
  const query = { ...currentQuery } as Record<string, string>
  query.product = product
  delete query.repo
  delete query.since
  delete query.to
  delete query.features
  delete query.platforms
  return query
}
