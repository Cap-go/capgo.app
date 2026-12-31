// @vitest-environment happy-dom

import type { App } from 'vue'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createApp, defineComponent, h, ref, shallowRef, watch } from 'vue'
import { useAnchorPlacement, useAnchorPopover } from '../src/composables/useAnchorPopover'

let mounted: App | undefined
let host: HTMLDivElement | undefined

afterEach(() => {
  mounted?.unmount()
  mounted = undefined
  host?.remove()
  host = undefined
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

function measurePlacement(anchorTop: number, anchorBottom: number, panelHeight = 460) {
  vi.stubGlobal('innerWidth', 1280)
  vi.stubGlobal('innerHeight', 720)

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

  const onPlacement = vi.fn()
  let placement!: ReturnType<typeof useAnchorPlacement>
  host = document.createElement('div')
  document.body.appendChild(host)
  mounted = createApp(defineComponent({
    setup() {
      const panelRef = ref<HTMLElement | null>(panel)
      placement = useAnchorPlacement({
        anchor: () => anchor,
        panelRef,
        active: () => true,
        align: 'end',
      })
      placement.update()
      watch(placement.style, onPlacement, { flush: 'sync' })
      return () => null
    },
  }))
  mounted.mount(host)

  return {
    anchor,
    panel,
    placement,
    onPlacement,
    top: Number.parseInt(placement.style.value.top, 10),
    maxHeight: Number.parseInt(placement.style.value.maxHeight, 10),
  }
}

describe('useAnchorPlacement', () => {
  it('keeps an unchanged placement stable and restores the measured height cap', () => {
    const { anchor, panel, placement, onPlacement } = measurePlacement(240, 260, 500)
    const rect = anchor.getBoundingClientRect()
    anchor.getBoundingClientRect = () => ({ ...rect, right: rect.right + 0.25 })
    window.dispatchEvent(new Event('scroll'))
    window.dispatchEvent(new Event('resize'))
    window.dispatchEvent(new Event('capgo:overlay-insets-change'))
    placement.update()
    expect(onPlacement).not.toHaveBeenCalled()
    expect(panel.style.maxHeight).toBe('440px')
  })

  it('publishes changes to each placement field independently', () => {
    const { anchor, placement, onPlacement } = measurePlacement(100, 120, 100)
    const rect = anchor.getBoundingClientRect()
    anchor.getBoundingClientRect = () => ({ ...rect, top: 110, bottom: 130 })
    window.dispatchEvent(new Event('scroll'))
    expect(placement.style.value.top).toBe('138px')

    vi.stubGlobal('innerWidth', 600)
    window.dispatchEvent(new Event('resize'))
    expect(placement.style.value.left).toBe('68px')

    vi.stubGlobal('innerHeight', 500)
    window.dispatchEvent(new Event('capgo:overlay-insets-change'))
    expect(placement.style.value.maxHeight).toBe('476px')
    expect(onPlacement).toHaveBeenCalledTimes(3)
  })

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
