import type { Tab } from '~/components/comp_def'

function pathMatchesKey(path: string, key: string): boolean {
  const normalizedPath = path.replace(/\/$/, '').toLowerCase()
  const normalizedKey = key.replace(/\/$/, '').toLowerCase()
  return normalizedPath === normalizedKey || normalizedPath.startsWith(`${normalizedKey}/`)
}

// The longest matching key wins, so /settings/organization/groups/abc selects
// Groups rather than General.
export function findActiveTabKey(tabs: Tab[], path: string): string | undefined {
  const match = [...tabs]
    .sort((a, b) => b.key.length - a.key.length)
    .find(tab => pathMatchesKey(path, tab.key))
  return match?.key ?? tabs[0]?.key
}
