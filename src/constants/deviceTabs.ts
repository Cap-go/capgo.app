import type { Tab } from '~/components/comp_def'
import IconHistory from '~/icons/clock.svg?component'
import IconInfo from '~/icons/info.svg?component'
import IconCube from '~/icons/package.svg?component'

export const deviceTabs: Tab[] = [
  { label: 'info', icon: IconInfo, key: '' },
  { label: 'deployments', icon: IconCube, key: '/deployments' },
  { label: 'logs', icon: IconHistory, key: '/logs' },
]
