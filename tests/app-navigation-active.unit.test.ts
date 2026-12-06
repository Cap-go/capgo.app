import { describe, expect, it, vi } from 'vitest'

vi.mock('@capacitor/browser', () => ({ Browser: { open: vi.fn() } }))
vi.mock('@capacitor/core', () => ({ Capacitor: { isNativePlatform: () => false, getPlatform: () => 'web' } }))
vi.mock('~/services/console', () => ({ isSpoofed: () => false, unspoofUser: vi.fn() }))
vi.mock('~/services/logAs', () => ({ logAsUser: vi.fn() }))
vi.mock('~/stores/dialogv2', () => ({ useDialogV2Store: vi.fn() }))
vi.mock('~/stores/main', () => ({ useMainStore: vi.fn() }))
vi.mock('~/stores/organization', () => ({ useOrganizationStore: vi.fn() }))

const { isNavigationPathActive } = await import('../src/composables/useAppNavigation')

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
