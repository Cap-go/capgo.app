import type { Tab } from '~/components/comp_def'
import IconBell from '~icons/capgo/bell'
import IconChart from '~icons/capgo/chart-bar'
import IconAudit from '~icons/capgo/clipboard-list'
import IconPlan from '~icons/capgo/credit-card'
import IconCredits from '~icons/capgo/currency-dollar'
import IconWebhook from '~icons/capgo/globe'
import IconUserGroup from '~icons/capgo/groups'
import IconInfo from '~icons/capgo/info'
import IconSecurity from '~icons/capgo/shield-check'
import IconUsers from '~icons/capgo/users'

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
