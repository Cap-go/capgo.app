import type { Tab } from '../src/components/comp_def'
import { describe, expect, it } from 'vitest'
import { findActiveTabKey } from '../src/utils/organizationTabs'

// Mirrors src/constants/organizationTabs.ts without its icon imports, which
// only resolve in the Vite build.
const organizationTabs: Tab[] = [
  { label: 'general', key: '/settings/organization' },
  { label: 'plans', key: '/settings/organization/plans' },
  { label: 'usage', key: '/settings/organization/usage' },
  { label: 'credits', key: '/settings/organization/credits' },
  { label: 'members', key: '/settings/organization/members' },
  { label: 'groups', key: '/settings/organization/groups' },
  { label: 'security', key: '/settings/organization/security' },
  { label: 'webhooks', key: '/settings/organization/webhooks' },
]

describe('organization settings tabs', () => {
  it.concurrent('selects the tab for a route, including nested and mixed-case paths', () => {
    expect(findActiveTabKey(organizationTabs, '/settings/organization')).toBe('/settings/organization')
    expect(findActiveTabKey(organizationTabs, '/settings/organization/')).toBe('/settings/organization')
    expect(findActiveTabKey(organizationTabs, '/settings/organization/plans')).toBe('/settings/organization/plans')
    expect(findActiveTabKey(organizationTabs, '/settings/organization/Credits')).toBe('/settings/organization/credits')
    expect(findActiveTabKey(organizationTabs, '/settings/organization/groups/abc')).toBe('/settings/organization/groups')
    expect(findActiveTabKey(organizationTabs, '/settings/organization/Members')).toBe('/settings/organization/members')
    expect(findActiveTabKey(organizationTabs, '/settings/organization/webhooks')).toBe('/settings/organization/webhooks')
  })

  it.concurrent('falls back to the first tab for an unknown path', () => {
    expect(findActiveTabKey(organizationTabs, '/billing')).toBe('/settings/organization')
  })
})
