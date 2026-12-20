import type { Tab } from '~/components/comp_def'
import IconChartBar from '~/icons/chart-bar.svg?component'
import IconHistory from '~/icons/clock.svg?component'
import IconEye from '~/icons/eye.svg?component'
import IconCog from '~/icons/settings.svg?component'
import IconDevice from '~/icons/smartphone.svg?component'

export const channelTabs: Tab[] = [
  // The first tab holds every channel setting, so name it for what users come to change.
  { label: 'settings', icon: IconCog, key: '' },
  { label: 'statistics', icon: IconChartBar, key: '/statistics' },
  { label: 'devices', icon: IconDevice, key: '/devices' },
  { label: 'history', icon: IconHistory, key: '/history' },
  { label: 'preview-tab', icon: IconEye, key: '/preview' },
]
