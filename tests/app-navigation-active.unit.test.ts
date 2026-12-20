import { describe, expect, it } from 'vitest'
import { isNavigationPathActive } from '../src/utils/navigationPath'

describe('isNavigationPathActive', () => {
  it('keeps Apps active inside an app', () => {
    expect(isNavigationPathActive('/apps', '/apps')).toBe(true)
    expect(isNavigationPathActive('/apps', '/app/com.demo.app/bundles')).toBe(true)
    expect(isNavigationPathActive('/apps', '/apikeys')).toBe(false)
  })

  it('keeps the single Settings entry active on organization, account and billing pages', () => {
    for (const key of ['/settings/organization', '/settings/account']) {
      expect(isNavigationPathActive(key, '/settings/organization/members')).toBe(true)
      expect(isNavigationPathActive(key, '/settings/account/notifications')).toBe(true)
      expect(isNavigationPathActive(key, '/billing')).toBe(true)
      expect(isNavigationPathActive(key, '/dashboard')).toBe(false)
    }
  })

  it('never marks hash actions as active', () => {
    expect(isNavigationPathActive('#documentation', '/dashboard')).toBe(false)
  })
})
