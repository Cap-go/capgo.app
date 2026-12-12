import type { Tab } from '~/components/comp_def'
import IconBell from '~icons/capgo/bell'
import IconInfo from '~icons/capgo/info'
import IconLock from '~icons/capgo/lock'
import IconShieldCheck from '~icons/capgo/shield-check'

export const accountTabs: Tab[] = [
  { label: 'general', key: '/settings/account', icon: IconInfo },
  { label: 'notifications', key: '/settings/account/notifications', icon: IconBell },
  { label: 'change-password', key: '/settings/account/change-password', icon: IconLock },
  { label: 'manage-2fa', key: '/settings/account/manage-2fa', icon: IconShieldCheck },
]
