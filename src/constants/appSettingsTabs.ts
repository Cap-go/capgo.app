import type { Tab } from '~/components/comp_def'
import IconChart from '~/icons/chart-bar.svg?component'
import IconInfo from '~/icons/info.svg?component'
import IconShield from '~/icons/shield-check.svg?component'

export const appSettingsTabs: Tab[] = [
  { label: 'general', icon: IconInfo, key: '' },
  { label: 'usage', icon: IconChart, key: '/usage' },
  { label: 'access', icon: IconShield, key: '/access' },
]
