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

function measurePlacement(anchorTop: number, anchorBottom: number, panelHeight = 460) {
  Object.defineProperty(window, 'innerWidth', { configurable: true, value: 1280 })
  Object.defineProperty(window, 'innerHeight', { configurable: true, value: 720 })

  const anchor = document.createElement('button')
  anchor.getBoundingClientRect = () => ({
    top: anchorTop,
    bottom: anchorBottom,
    left: 500,
    right: 640,
    width: 140,
    height: anchorBottom - anchorTop,
    x: 500,
    y: anchorTop,
    toJSON: () => ({}),
  })

  const panel = document.createElement('div')
  Object.defineProperty(panel, 'offsetWidth', { configurable: true, value: 520 })
  Object.defineProperty(panel, 'offsetHeight', { configurable: true, value: panelHeight })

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

  return {
    top: Number.parseInt(placementStyle.top, 10),
    maxHeight: Number.parseInt(placementStyle.maxHeight, 10),
  }
}

describe('useAnchorPlacement', () => {
  it('places below and caps height within viewport when below has more space', () => {
    // Above: 240 - 12 - 8 = 220px; Below: 708 - 260 - 8 = 440px.
    const { top, maxHeight } = measurePlacement(240, 260, 500)
    expect(top).toBe(268)
    expect(top + maxHeight).toBeLessThanOrEqual(708)
    expect(maxHeight).toBe(440)
  })

  it('places above and caps height above anchor when above has more space', () => {
    // Above: 460 - 12 - 8 = 440px; Below: 708 - 480 - 8 = 220px.
    const { top, maxHeight } = measurePlacement(460, 480, 500)
    expect(top).toBeGreaterThanOrEqual(12)
    expect(top + maxHeight).toBeLessThanOrEqual(452)
    expect(maxHeight).toBe(440)
  })
})
