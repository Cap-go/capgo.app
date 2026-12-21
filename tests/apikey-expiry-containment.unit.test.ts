import { describe, expect, it } from 'vitest'
import { isApikeyExpiryWidened } from '../supabase/functions/_backend/private/role_bindings.ts'

describe('isApikeyExpiryWidened', () => {
  const day = 24 * 3600 * 1000
  const now = Date.now()

  it('returns false when expires_at is not part of the update', () => {
    expect(isApikeyExpiryWidened(new Date(now + 7 * day).toISOString(), undefined, false)).toBe(false)
  })

  it('treats clearing expiry as widening', () => {
    expect(isApikeyExpiryWidened(new Date(now + 7 * day).toISOString(), null, true)).toBe(true)
  })

  it('treats a later expiry as widening', () => {
    const prev = new Date(now + 7 * day).toISOString()
    const next = new Date(now + 30 * day).toISOString()
    expect(isApikeyExpiryWidened(prev, next, true)).toBe(true)
  })

  it('treats a shorter expiry as not widening', () => {
    const prev = new Date(now + 30 * day).toISOString()
    const next = new Date(now + 7 * day).toISOString()
    expect(isApikeyExpiryWidened(prev, next, true)).toBe(false)
  })

  it('treats adding expiry to an unlimited key as narrowing', () => {
    const next = new Date(now + 7 * day).toISOString()
    expect(isApikeyExpiryWidened(null, next, true)).toBe(false)
  })
})