import type { Tab } from '~/components/comp_def'
import IconBell from '~icons/heroicons/bell'
import IconInfo from '~icons/heroicons/information-circle'
import IconShieldCheck from '~icons/heroicons/shield-check'

export const accountTabs: Tab[] = [
  { label: 'general', key: '/settings/account', icon: IconInfo },
  { label: 'notifications', key: '/settings/account/notifications', icon: IconBell },
  // Change password and verify password open from the Security page.
  { label: 'security', key: '/settings/account/security', aliases: ['/settings/account/change-password', '/settings/account/verify-password'], icon: IconShieldCheck },
]
