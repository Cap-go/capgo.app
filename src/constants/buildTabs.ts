import type { Tab } from '~/components/comp_def'
import IconChart from '~/icons/chart-bar.svg?component'
import IconHistory from '~/icons/clipboard-list.svg?component'
import IconKey from '~/icons/key.svg?component'
import IconSimulator from '~/icons/smartphone.svg?component'

// Sub-tabs of Builds: the overview charts first, then the build history table,
// cloud simulators, and the signing and OTA keys builds use.
export const buildTabs: Tab[] = [
  { label: 'build-overview-tab', icon: IconChart, key: '' },
  { label: 'build-history-tab', icon: IconHistory, key: '/history' },
  { label: 'simulators-tab', icon: IconSimulator, key: '/simulators', badge: 'beta' },
  { label: 'build-credentials-tab', icon: IconKey, key: '/credentials' },
]
