import type { Tab } from '~/components/comp_def'
import IconChartBar from '~icons/heroicons/chart-bar'
import IconHistory from '~icons/heroicons/clock'
import IconCog from '~icons/heroicons/cog-6-tooth'
import IconDevice from '~icons/heroicons/device-phone-mobile'
import IconEye from '~icons/heroicons/eye'

export const channelTabs: Tab[] = [
  // The first tab holds every channel setting, so name it for what users come to change.
  { label: 'settings', icon: IconCog, key: '' },
  { label: 'statistics', icon: IconChartBar, key: '/statistics' },
  { label: 'devices', icon: IconDevice, key: '/devices' },
  { label: 'history', icon: IconHistory, key: '/history' },
  { label: 'preview-tab', icon: IconEye, key: '/preview' },
]
