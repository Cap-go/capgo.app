import type { Tab } from '~/components/comp_def'
import IconChartBar from '~icons/capgo/chart-bar'
import IconCode from '~icons/capgo/code'
import IconMegaphone from '~icons/capgo/megaphone'

// Sub-tabs of Notifications: provider setup & overview first, then broadcasts
// and single-recipient API sends.
export const notificationTabs: Tab[] = [
  { label: 'notification-dashboard', icon: IconChartBar, key: '' },
  { label: 'notification-broadcasts', icon: IconMegaphone, key: '/broadcasts' },
  { label: 'notification-api-sends', icon: IconCode, key: '/api' },
]
