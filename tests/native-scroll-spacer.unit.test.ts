// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest'
import { scrollerNeedsSpacer } from '../src/services/nativeScrollSpacer.ts'

// Usable band ends at 800px: below it is the native tabbar.
const USABLE_BOTTOM = 800

describe('scrollerNeedsSpacer', () => {
  it('marks a page scroller that runs under the native tabbar', () => {
    expect(scrollerNeedsSpacer({ overflowY: 'auto', scrollHeight: 3000, clientHeight: 700, bottom: 874 }, USABLE_BOTTOM)).toBe(true)
    expect(scrollerNeedsSpacer({ overflowY: 'scroll', scrollHeight: 3000, clientHeight: 700, bottom: 874 }, USABLE_BOTTOM)).toBe(true)
  })

  it('leaves a small scroller that ends above the tabbar alone', () => {
    expect(scrollerNeedsSpacer({ overflowY: 'auto', scrollHeight: 600, clientHeight: 192, bottom: 520 }, USABLE_BOTTOM)).toBe(false)
  })

  it('ignores elements that do not scroll vertically', () => {
    expect(scrollerNeedsSpacer({ overflowY: 'visible', scrollHeight: 3000, clientHeight: 700, bottom: 874 }, USABLE_BOTTOM)).toBe(false)
    expect(scrollerNeedsSpacer({ overflowY: 'hidden', scrollHeight: 3000, clientHeight: 700, bottom: 874 }, USABLE_BOTTOM)).toBe(false)
    // Horizontal-only scroller: no vertical overflow.
    expect(scrollerNeedsSpacer({ overflowY: 'auto', scrollHeight: 700, clientHeight: 700, bottom: 874 }, USABLE_BOTTOM)).toBe(false)
  })
})
