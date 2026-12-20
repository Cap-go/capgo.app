import type { RouteLocationNormalizedLoaded } from 'vue-router'
import type { Tab } from '~/components/comp_def'
import type { NavigationTarget } from '~/utils/navigationLink'
import IconHammer from '~/icons/build.svg?component'
import IconTimer from '~/icons/delivery.svg?component'
import IconBell from '~/icons/notifications.svg?component'
import IconUsage from '~/icons/usage.svg?component'

export type DashboardTab = 'usage' | 'builds' | 'delivery' | 'notifications'

export const DASHBOARD_TAB_KEYS: readonly DashboardTab[] = ['usage', 'builds', 'delivery', 'notifications'] as const

export type DashboardTabItem = Tab & { key: DashboardTab }

export const dashboardTabs: DashboardTabItem[] = [
  { label: 'dashboard-tab-usage', icon: IconUsage, key: 'usage' },
  { label: 'native-builds', icon: IconHammer, key: 'builds' },
  { label: 'update-delivery-latency', icon: IconTimer, key: 'delivery', badge: 'beta' },
  { label: 'notifications', icon: IconBell, key: 'notifications', badge: 'beta' },
]

export function isDashboardTab(value: unknown): value is DashboardTab {
  return typeof value === 'string' && (DASHBOARD_TAB_KEYS as readonly string[]).includes(value)
}

export function getDashboardTabFromRoute(route: Pick<RouteLocationNormalizedLoaded, 'query'>): DashboardTab {
  const raw = route.query?.tab
  const value = Array.isArray(raw) ? raw[0] : raw
  return isDashboardTab(value) ? value : 'usage'
}

export function dashboardTabLocation(tab: DashboardTab): NavigationTarget {
  return tab === 'usage' ? '/dashboard' : { path: '/dashboard', query: { tab } }
}
