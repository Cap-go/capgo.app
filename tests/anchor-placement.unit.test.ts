// @vitest-environment happy-dom

import type { App } from 'vue'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createApp, defineComponent, h, ref, shallowRef } from 'vue'
import { useAnchorPlacement, useAnchorPopover } from '../src/composables/useAnchorPopover'

let mounted: App | undefined
let host: HTMLDivElement | undefined

afterEach(() => {
  mounted?.unmount()
  mounted = undefined
  host?.remove()
  host = undefined
  vi.restoreAllMocks()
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

describe('useAnchorPopover', () => {
  it('only listens while open and cleans up across immediate close, dismissal and unmount', async () => {
    const added = vi.spyOn(window, 'addEventListener')
    const removed = vi.spyOn(window, 'removeEventListener')
    const events = ['scroll', 'resize', 'capgo:overlay-insets-change', 'keydown', 'click', 'pointerdown']
    function expectListeners(count: number) {
      for (const event of events) {
        const adds = added.mock.calls.filter(([name]) => name === event)
        const removes = removed.mock.calls.filter(([name]) => name === event)
        expect(adds.length - removes.length, event).toBe(count)
      }
    }

    const triggerRef = shallowRef<HTMLButtonElement | null>(null)
    const popoverRef = shallowRef<HTMLElement | null>(null)
    let panel!: ReturnType<typeof useAnchorPopover>
    host = document.createElement('div')
    document.body.appendChild(host)
    mounted = createApp(defineComponent({
      setup() {
        panel = useAnchorPopover({ triggerRef, popoverRef })
        return () => [
          h('button', { ref: triggerRef }),
          panel.isOpen.value ? h('div', { ref: popoverRef }) : null,
        ]
      },
    }))
    mounted.mount(host)
    expectListeners(0)

    const opening = panel.openPanel()
    panel.closePanel()
    await opening
    expectListeners(0)

    await panel.openPanel()
    expectListeners(1)
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
    expect(document.activeElement).toBe(triggerRef.value)
    expectListeners(0)

    await panel.openPanel()
    document.body.click()
    expect(panel.isOpen.value).toBe(false)
    expectListeners(0)

    await panel.openPanel()
    expectListeners(1)
    mounted.unmount()
    mounted = undefined
    expectListeners(0)
  })
})
