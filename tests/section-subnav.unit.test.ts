import { describe, expect, it } from 'vitest'
import { groupTabsBySection } from '../src/utils/sectionSubNav'

const organizationTabs = [
  { label: 'general', key: '/settings/organization', group: 'organization' },
  { label: 'plans', key: '/settings/organization/plans', group: 'billing' },
  { label: 'usage', key: '/settings/organization/usage', group: 'billing' },
  { label: 'members', key: '/settings/organization/members', group: 'team' },
  { label: 'groups', key: '/settings/organization/groups', group: 'team' },
  { label: 'webhooks', key: '/settings/organization/webhooks', group: 'activity' },
]

describe('sectionSubNav helpers', () => {
  it('groups flat tabs by group key in first-appearance order', () => {
    const groups = groupTabsBySection(organizationTabs)
    expect(groups.map(group => ({ id: group.id, label: group.label, keys: group.items.map(item => item.key) }))).toEqual([
      { id: 'organization', label: 'organization', keys: ['/settings/organization'] },
      { id: 'billing', label: 'billing', keys: ['/settings/organization/plans', '/settings/organization/usage'] },
      { id: 'team', label: 'team', keys: ['/settings/organization/members', '/settings/organization/groups'] },
      { id: 'activity', label: 'activity', keys: ['/settings/organization/webhooks'] },
    ])
  })

  it('uses the fallback group for ungrouped tabs', () => {
    const groups = groupTabsBySection([
      { label: 'live', key: '/app/demo' },
      { label: 'errors', key: '/app/demo/observe/errors' },
    ], { fallbackGroupId: 'observe', fallbackLabel: 'observe' })

    expect(groups).toEqual([
      {
        id: 'observe',
        label: 'observe',
        items: [
          { label: 'live', key: '/app/demo' },
          { label: 'errors', key: '/app/demo/observe/errors' },
        ],
      },
    ])
  })
})
