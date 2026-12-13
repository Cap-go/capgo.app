import type { Tab } from '~/components/comp_def'
import IconError from '~/icons/alert-triangle.svg?component'
import IconCompatibility from '~/icons/check-circle.svg?component'
import IconHistory from '~/icons/clock.svg?component'
import IconPuzzle from '~/icons/puzzle.svg?component'
import IconRocket from '~/icons/rocket.svg?component'
import IconShield from '~/icons/shield-check.svg?component'
import IconDevice from '~/icons/smartphone.svg?component'
import IconTable from '~/icons/table.svg?component'

// Keys are relative to the app root: Live release is the Observe landing page.
// Grouped by the question each tab answers: did my OTA release land, what is
// failing, how healthy is the native app, are native dependencies in sync.
export const observeTabs: Tab[] = [
  { label: 'dashboard-tab-live-release', icon: IconRocket, key: '' },
  { label: 'observe-tab-errors', icon: IconError, key: '/observe/errors' },
  { label: 'native', icon: IconDevice, key: '/observe/native', badge: 'beta' },
  { label: 'compatibility', icon: IconCompatibility, key: '/observe/compatibility' },
  { label: 'logs', icon: IconHistory, key: '/observe/logs' },
  { label: 'security-updates-tab', icon: IconShield, key: '/observe/security' },
]

// Views inside an Observe page, picked with ObserveViewSwitch (?view=<key>). The
// first entry is the default view.
export const observeViewTabs: Record<string, Tab[]> = {
  native: [
    { label: 'native-observe-version-health', icon: IconTable, key: 'versions' },
    { label: 'native-observe-action-breakdown', icon: IconError, key: 'actions' },
    { label: 'native-release-stats-title', icon: IconDevice, key: 'releases' },
  ],
  compatibility: [
    { label: 'compatibility-events', icon: IconCompatibility, key: 'events' },
    { label: 'plugins', icon: IconPuzzle, key: 'plugins' },
  ],
}
