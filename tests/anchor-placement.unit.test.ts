// @vitest-environment happy-dom

import type { App } from 'vue'
import { afterEach, describe, expect, it } from 'vitest'
import { createApp, defineComponent, ref } from 'vue'
import { useAnchorPlacement } from '../src/composables/useAnchorPopover'

let mounted: App | undefined
let host: HTMLDivElement | undefined

afterEach(() => {
  mounted?.unmount()
  mounted = undefined
  host?.remove()
  host = undefined
})

describe('useAnchorPlacement', () => {
  it('clamps to the roomier side instead of covering a mid-viewport anchor', () => {
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: 1280 })
    Object.defineProperty(window, 'innerHeight', { configurable: true, value: 720 })

    const anchor = document.createElement('button')
    anchor.getBoundingClientRect = () => ({
      top: 350,
      bottom: 370,
      left: 500,
      right: 640,
      width: 140,
      height: 20,
      x: 500,
      y: 350,
      toJSON: () => ({}),
    })

    const panel = document.createElement('div')
    Object.defineProperty(panel, 'offsetWidth', { configurable: true, value: 520 })
    Object.defineProperty(panel, 'offsetHeight', { configurable: true, value: 420 })

    let placementStyle: Record<string, string> = {}
    host = document.createElement('div')
    document.body.appendChild(host)
    mounted = createApp(defineComponent({
      setup() {
        const panelRef = ref<HTMLElement | null>(panel)
        const { style, update } = useAnchorPlacement({
          anchor: () => anchor,
          panelRef,
          active: () => true,
          align: 'end',
        })
        update()
        placementStyle = style.value
        return () => null
      },
    }))
    mounted.mount(host)

    const top = Number.parseInt(placementStyle.top, 10)
    const maxHeight = Number.parseInt(placementStyle.maxHeight, 10)
    // Placed cleanly above (top..top+maxHeight <= 342) or below (top >= 378), never overlapping 350..370.
    const overlapsAnchor = top < 370 && (top + maxHeight) > 350
    expect(overlapsAnchor).toBe(false)
    expect(maxHeight).toBeGreaterThanOrEqual(300)
  })
})
