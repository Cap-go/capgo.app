import type { Tab } from '~/components/comp_def'
import IconChartBar from '~icons/capgo/chart-bar'
import IconHistory from '~icons/capgo/clock'
import IconEye from '~icons/capgo/eye'
import IconCog from '~icons/capgo/settings'
import IconDevice from '~icons/capgo/smartphone'

export const channelTabs: Tab[] = [
  // The first tab holds every channel setting, so name it for what users come to change.
  { label: 'settings', icon: IconCog, key: '' },
  { label: 'statistics', icon: IconChartBar, key: '/statistics' },
  { label: 'devices', icon: IconDevice, key: '/devices' },
  { label: 'history', icon: IconHistory, key: '/history' },
  { label: 'preview-tab', icon: IconEye, key: '/preview' },
]
