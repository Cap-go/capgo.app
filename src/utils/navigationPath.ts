// Which navigation entry is active for a route. Pure, so web and native chrome share it.

function normalizeNavigationPath(path: string) {
  let normalizedPath = path

  while (normalizedPath.length > 1 && normalizedPath.endsWith('/'))
    normalizedPath = normalizedPath.slice(0, -1)

  return normalizedPath || '/'
}

const SETTINGS_KEYS = new Set(['/settings/organization', '/settings/account'])

export function isNavigationPathActive(tabKey: string, path: string) {
  if (tabKey === '#' || tabKey.startsWith('#'))
    return false

  const currentPath = normalizeNavigationPath(path)
  const activePaths = tabKey === '/apps'
    ? ['/apps', '/app']
    // The single Settings entry covers organization, account and billing pages.
    : SETTINGS_KEYS.has(tabKey) ? ['/settings', '/billing'] : [tabKey]

  return activePaths.some((activePath) => {
    const tabPath = normalizeNavigationPath(activePath)

    return currentPath === tabPath || currentPath.startsWith(`${tabPath}/`)
  })
}
