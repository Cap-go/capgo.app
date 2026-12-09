// Which navigation entry is active for a route. Pure, so web and native chrome share it.

function normalizeNavigationPath(path: string) {
  let normalizedPath = path

  while (normalizedPath.length > 1 && normalizedPath.endsWith('/'))
    normalizedPath = normalizedPath.slice(0, -1)

  return normalizedPath || '/'
}

const SETTINGS_KEYS = new Set(['/settings/organization', '/settings/account'])

function activePathsFor(tabKey: string) {
  if (tabKey === '/apps')
    return ['/apps', '/app']
  // The single Settings entry covers organization, account and billing pages.
  if (SETTINGS_KEYS.has(tabKey))
    return ['/settings', '/billing']
  return [tabKey]
}

export function isNavigationPathActive(tabKey: string, path: string) {
  if (tabKey === '#' || tabKey.startsWith('#'))
    return false

  const currentPath = normalizeNavigationPath(path)
  return activePathsFor(tabKey).some((activePath) => {
    const tabPath = normalizeNavigationPath(activePath)

    return currentPath === tabPath || currentPath.startsWith(`${tabPath}/`)
  })
}
