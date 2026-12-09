import type { Tab } from '~/components/comp_def'
import IconLayoutDashboard from '~icons/lucide/layout-dashboard'
import IconPackage from '~icons/lucide/package'
import IconPuzzle from '~icons/lucide/puzzle'
import IconRefreshCw from '~icons/lucide/refresh-cw'
import IconTerminal from '~icons/lucide/terminal'

export const changelogTabs: Tab[] = [
  { label: 'changelog-product-console', icon: IconLayoutDashboard, key: 'console' },
  { label: 'changelog-product-cli', icon: IconTerminal, key: 'cli' },
  { label: 'changelog-product-updater', icon: IconRefreshCw, key: 'updater' },
  { label: 'changelog-product-plugins', icon: IconPuzzle, key: 'plugin' },
  { label: 'changelog-product-dependency', icon: IconPackage, key: 'dependency' },
  { label: 'changelog-product-capacitor', icon: IconPackage, key: 'capacitor' },
]
