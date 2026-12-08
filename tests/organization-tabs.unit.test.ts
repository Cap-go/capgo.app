import { describe, expect, it } from 'vitest'
import { organizationTabs } from '../src/constants/organizationTabs'
import { findActiveTabKey } from '../src/utils/organizationTabs'

describe('organization settings tabs', () => {
  it.concurrent('is one flat row with no sub-tabs', () => {
    expect(organizationTabs.every(tab => !tab.children?.length)).toBe(true)
    expect(organizationTabs.map(tab => tab.key)).toContain('/settings/organization/plans')
    expect(organizationTabs.map(tab => tab.key)).toContain('/settings/organization/members')
  })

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
