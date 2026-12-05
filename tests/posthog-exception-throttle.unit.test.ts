import { describe, expect, it } from 'vitest'
import { takePosthogExceptionSlot } from '../supabase/functions/_backend/utils/posthog_exception_throttle.ts'

describe('takePosthogExceptionSlot', () => {
  it('caps a repeating exception per window, keeps distinct ones, and reports suppressed count', () => {
    const key = 'backend:prod:plugin:TypeError:Decompression failed.'
    const t0 = 1_000_000

    const first = Array.from({ length: 1000 }, (_, i) => takePosthogExceptionSlot(key, t0 + i))
    expect(first.filter(r => r !== null)).toHaveLength(5)
    expect(first.slice(5).every(r => r === null)).toBe(true)

    // A different error is not affected by the storm.
    expect(takePosthogExceptionSlot('other-error', t0 + 10)).toBe(0)

    // Next window: sent again, carrying the number of dropped events.
    expect(takePosthogExceptionSlot(key, t0 + 60_000)).toBe(995)
    expect(takePosthogExceptionSlot(key, t0 + 60_001)).toBe(0)
  })
})
