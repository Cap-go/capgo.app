import type { Tab } from '~/components/comp_def'
import IconChart from '~icons/capgo/chart-bar'
import IconHistory from '~icons/capgo/clipboard-list'
import IconKey from '~icons/capgo/key'
import IconSimulator from '~icons/capgo/smartphone'

// Sub-tabs of Builds: the overview charts first, then the build history table,
// cloud simulators, and the signing and OTA keys builds use.
export const buildTabs: Tab[] = [
  { label: 'build-overview-tab', icon: IconChart, key: '' },
  { label: 'build-history-tab', icon: IconHistory, key: '/history' },
  { label: 'simulators-tab', icon: IconSimulator, key: '/simulators', badge: 'beta' },
  { label: 'build-credentials-tab', icon: IconKey, key: '/credentials' },
]
