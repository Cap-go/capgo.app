import type { Tab } from '~/components/comp_def'
import IconChartBar from '~/icons/chart-bar.svg?component'
import IconCode from '~/icons/code.svg?component'
import IconMegaphone from '~/icons/megaphone.svg?component'

// Sub-tabs of Notifications: provider setup & overview first, then broadcasts
// and single-recipient API sends.
export const notificationTabs: Tab[] = [
  { label: 'notification-dashboard', icon: IconChartBar, key: '' },
  { label: 'notification-broadcasts', icon: IconMegaphone, key: '/broadcasts' },
  { label: 'notification-api-sends', icon: IconCode, key: '/api' },
]
