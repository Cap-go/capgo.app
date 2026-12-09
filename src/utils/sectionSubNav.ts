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
 * `SectionSubNav`, preserving the order each group first appears.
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

/**
 * Finds the active item and its owning group for the mobile section picker.
 * Falls back to the first item when `activeKey` does not match any visible item.
 */
export function findActiveSubNavItem(
  groups: SectionSubNavGroup[],
  activeKey: string,
): { group: SectionSubNavGroup, item: SectionSubNavItem } | null {
  for (const group of groups) {
    const match = group.items.find(item => item.key === activeKey)
    if (match)
      return { group, item: match }
  }
  for (const group of groups) {
    if (group.items.length > 0)
      return { group, item: group.items[0] }
  }
  return null
}
