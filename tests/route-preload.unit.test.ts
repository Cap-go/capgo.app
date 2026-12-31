// @vitest-environment happy-dom

import { runInNewContext } from 'node:vm'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { GUEST_ROUTE_PATHS } from '../src/constants/guestRoutes'
import { SESSION_STORAGE_KEY } from '../src/services/consoleAuth'
import { shouldDeferRoutePreload } from '../src/utils/routePreload'

const builds = '/app/org.example.mobile/builds'

describe('initial route preload', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
    localStorage.clear()
  })

  it.each([builds, '/APP/new/', '/apps', '/dashboard/', '/settings/organization/billing'])('defers %s without a session hint', (path) => {
    localStorage.setItem('theme', 'light')
    expect(shouldDeferRoutePreload(path, '')).toBe(true)
  })

  it.each([
    ...GUEST_ROUTE_PATHS,
    '/preview',
    '/preview/channel',
    '/onboarding/set_password',
    '/login-cli',
    '/oauth/authorize',
    '/agent/claim',
    '/connect',
    '/application',
    '/settings-public',
    '/unknown',
  ])('keeps preloading %s', (path) => {
    expect(shouldDeferRoutePreload(path, '')).toBe(false)
  })

  it.each([SESSION_STORAGE_KEY, 'sb-old_project-1-auth-token'])('respects %s without reading its value', (key) => {
    localStorage.setItem(key, '')
    const read = vi.spyOn(Storage.prototype, 'getItem')
    try {
      expect(shouldDeferRoutePreload(builds, '')).toBe(false)
      expect(read).not.toHaveBeenCalled()
    }
    finally {
      read.mockRestore()
    }
  })

  it('keeps hash restoration and unavailable storage on the usual preload path', () => {
    expect(shouldDeferRoutePreload(builds, '#section')).toBe(false)
    vi.stubGlobal('localStorage', {
      get length() {
        throw new Error('denied')
      },
    })
    expect(shouldDeferRoutePreload(builds, '')).toBe(false)
  })

  it('also works standalone in the classic script, without module bindings', () => {
    const source = `(${shouldDeferRoutePreload.toString()})(path, '')`
    expect(runInNewContext(source, { path: builds, localStorage })).toBe(true)
    localStorage.setItem(SESSION_STORAGE_KEY, 'hint')
    expect(runInNewContext(source, { path: builds, localStorage })).toBe(false)
  })
})
