import type { Tab } from '~/components/comp_def'
import IconChart from '~icons/capgo/chart-bar'
import IconCog from '~icons/capgo/settings'
import IconShield from '~icons/capgo/shield-check'

export const appSettingsTabs: Tab[] = [
  { label: 'general', icon: IconCog, key: '' },
  { label: 'usage', icon: IconChart, key: '/usage' },
  { label: 'access', icon: IconShield, key: '/access' },
]
