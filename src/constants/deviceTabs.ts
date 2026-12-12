import type { Tab } from '~/components/comp_def'
import IconHistory from '~icons/capgo/clock'
import IconInfo from '~icons/capgo/info'
import IconCube from '~icons/capgo/package'

export const deviceTabs: Tab[] = [
  { label: 'info', icon: IconInfo, key: '' },
  { label: 'deployments', icon: IconCube, key: '/deployments' },
  { label: 'logs', icon: IconHistory, key: '/logs' },
]
