import { beforeEach, describe, expect, it, vi } from 'vitest'

const getCapgoSharedCookieDomain = vi.fn()
const clearCapgoSharedCookie = vi.fn()

vi.mock('~/services/websiteAuthCookie', () => ({
  getCapgoSharedCookieDomain,
  clearCapgoSharedCookie,
}))

describe('clearAffonsoReferral', () => {
  const cookieStoreDelete = vi.fn()

  beforeEach(() => {
    cookieStoreDelete.mockReset()
    clearCapgoSharedCookie.mockReset()
    getCapgoSharedCookieDomain.mockReturnValue('.capgo.app')
    vi.stubGlobal('cookieStore', { delete: cookieStoreDelete })
    vi.resetModules()
  })

  it('strips the leading dot for Cookie Store deletion', async () => {
    const { clearAffonsoReferral } = await import('../src/services/attributionCookies.ts')

    await clearAffonsoReferral()

    expect(cookieStoreDelete).toHaveBeenCalledWith({ name: 'affonso_referral', path: '/', domain: 'capgo.app' })
    expect(cookieStoreDelete).toHaveBeenCalledWith({ name: 'affonso_referral', path: '/' })
    expect(clearCapgoSharedCookie).not.toHaveBeenCalled()
  })
})