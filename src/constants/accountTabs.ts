import type { Tab } from '~/components/comp_def'
import IconInfo from '~/icons/info.svg?component'
import IconLock from '~/icons/lock.svg?component'
import IconBell from '~/icons/notifications.svg?component'
import IconShieldCheck from '~/icons/shield-check.svg?component'

export const accountTabs: Tab[] = [
  { label: 'general', key: '/settings/account', icon: IconInfo },
  { label: 'notifications', key: '/settings/account/notifications', icon: IconBell },
  { label: 'change-password', key: '/settings/account/change-password', icon: IconLock },
  { label: 'manage-2fa', key: '/settings/account/manage-2fa', icon: IconShieldCheck },
]
