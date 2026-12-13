import type { Tab } from '~/components/comp_def'
import IconChart from '~/icons/chart-bar.svg?component'
import IconAudit from '~/icons/clipboard-list.svg?component'
import IconPlan from '~/icons/credit-card.svg?component'
import IconCredits from '~/icons/currency-dollar.svg?component'
import IconWebhook from '~/icons/globe.svg?component'
import IconUserGroup from '~/icons/groups.svg?component'
import IconInfo from '~/icons/info.svg?component'
import IconBell from '~/icons/notifications.svg?component'
import IconSecurity from '~/icons/shield-check.svg?component'
import IconUsers from '~/icons/users.svg?component'

// One row, no sub-tabs: every organization page is one click away. Dividers
// between groups keep it readable. Billing comes first because Plans is the
// most visited organization page.
export const organizationTabs: Tab[] = [
  { label: 'general', key: '/settings/organization', icon: IconInfo, group: 'organization' },
  { label: 'plans', key: '/settings/organization/plans', icon: IconPlan, group: 'billing' },
  { label: 'usage', key: '/settings/organization/usage', icon: IconChart, group: 'billing' },
  { label: 'credits', key: '/settings/organization/credits', icon: IconCredits, group: 'billing' },
  { label: 'members', key: '/settings/organization/members', icon: IconUsers, group: 'team' },
  { label: 'groups', key: '/settings/organization/groups', icon: IconUserGroup, group: 'team' },
  { label: 'security', key: '/settings/organization/security', icon: IconSecurity, group: 'team' },
  { label: 'notifications', key: '/settings/organization/notifications', icon: IconBell, group: 'activity' },
  { label: 'audit-logs', key: '/settings/organization/auditlogs', icon: IconAudit, group: 'activity' },
  { label: 'webhooks', key: '/settings/organization/webhooks', icon: IconWebhook, group: 'activity' },
]
