import type { Tab } from '~/components/comp_def'

export interface SectionSubNavItem extends Tab {
  testId?: string
}

export interface SectionSubNavGroup {
  id: string
  /** Optional i18n key for the group heading (e.g. 'billing', 'team', 'account'). */
  label?: string
  /** Draws a horizontal separator above this group. */
  dividerBefore?: boolean
  items: SectionSubNavItem[]
}

/**
 * Groups flat tabs that carry a `group` key into ordered section groups for
 * sidebar trees and settings breadcrumbs, preserving first-appearance order.
 */
export function groupTabsBySection(
  tabs: SectionSubNavItem[],
  options: { fallbackGroupId?: string, fallbackLabel?: string } = {},
): SectionSubNavGroup[] {
  const byId = new Map<string, SectionSubNavGroup>()
  const fallbackId = options.fallbackGroupId ?? 'default'

  for (const tab of tabs) {
    const id = tab.group ?? fallbackId
    let group = byId.get(id)
    if (!group) {
      group = {
        id,
        label: tab.group ?? options.fallbackLabel,
        items: [],
      }
      byId.set(id, group)
    }
    group.items.push(tab)
  }

  return Array.from(byId.values())
}
