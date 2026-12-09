import { describe, expect, it } from 'vitest'
import { takePosthogExceptionSlot as pluginTake } from '../supabase/functions/_backend/plugin_runtime/utils/posthog_exception_throttle.ts'
import { takePosthogExceptionSlot as backendTake } from '../supabase/functions/_backend/utils/posthog_exception_throttle.ts'

describe.each([
  ['backend', backendTake],
  ['plugin_runtime', pluginTake],
])('takePosthogExceptionSlot (%s)', (_name, take) => {
  it('caps a repeating exception per window, keeps distinct ones, and reports suppressed count', () => {
    const key = 'backend:prod:plugin:TypeError:Decompression failed.'
    const t0 = 1_000_000

    const first = Array.from({ length: 1000 }, (_, i) => take(key, t0 + i))
    expect(first.filter(r => r !== null)).toHaveLength(5)
    expect(first.slice(5).every(r => r === null)).toBe(true)

    // A different error is not affected by the storm.
    expect(take('other-error', t0 + 10)).toBe(0)

    // Next window: sent again, carrying the number of dropped events.
    expect(take(key, t0 + 60_000)).toBe(995)
    expect(take(key, t0 + 60_001)).toBe(0)
  })

  it('keeps live windows when the key map is full', () => {
    const t0 = 10_000_000
    const key = 'storm-key'
    for (let i = 0; i < 6; i++)
      take(key, t0)
    // Fill the map with live distinct keys (stale entries from the previous test get reclaimed).
    for (let i = 0; i < 1100; i++)
      take(`filler-${i}`, t0 + 1)

    // The storm key keeps its window: still capped and still counting.
    expect(take(key, t0 + 2)).toBeNull()
    // A brand-new key is dropped while every tracked window is live.
    expect(take('new-key', t0 + 3)).toBeNull()

    // Next window: the storm key reports both suppressed events, and expired entries free room.
    expect(take(key, t0 + 60_000)).toBe(2)
    expect(take('new-key', t0 + 60_001)).toBe(0)
  })
})
