import type { MaybeRefOrGetter, Ref, ShallowRef } from 'vue'
import { onClickOutside, onKeyStroke } from '@vueuse/core'
import { nextTick, onMounted, onUnmounted, ref, toValue, watch } from 'vue'
import { OVERLAY_INSETS_CHANGE, overlayBounds } from '~/utils/overlayBounds'

export interface UseAnchorPlacementOptions {
  /** Element the panel is placed against. */
  anchor: () => HTMLElement | null | undefined
  panelRef: Readonly<Ref<HTMLElement | null>>
  /** Whether the panel is shown; listeners only reposition while it is. */
  active: () => boolean
  /** Fallback panel width before first layout measure. */
  defaultWidth?: number
  /** `below`: under the anchor (flips above when it does not fit). `end`: beside its right edge. Read on every update. */
  side?: MaybeRefOrGetter<'below' | 'end'>
  /** Horizontal alignment for `below` placement. */
  align?: 'start' | 'end'
  /** Element whose right edge `end` placement starts from (defaults to the anchor). */
  sideAnchor?: () => HTMLElement | null | undefined
  /** Distance kept from the viewport and native-bar edges. */
  margin?: number
  /** Extra height cap in px (e.g. a design max); the band between the native bars always applies. */
  maxHeight?: () => number
}

/**
 * Shared placement for teleported, viewport-fixed panels: keeps them between
 * the native navbar/tabbar and the keyboard (overlayBounds), hard-caps their
 * height to that band, and repositions on scroll, resize and keyboard changes.
 */
export function useAnchorPlacement(options: UseAnchorPlacementOptions) {
  const defaultWidth = options.defaultWidth ?? 280
  const align = options.align ?? 'start'
  const margin = options.margin ?? 12
  const gap = 8
  const style = ref<Record<string, string>>({})

  function update() {
    const anchor = options.anchor()
    if (!anchor)
      return
    const rect = anchor.getBoundingClientRect()
    const viewportW = window.innerWidth
    const bounds = overlayBounds()
    const minTop = bounds.top + margin
    const maxBottom = bounds.bottom - margin
    // Hard cap: the band between the native bars. Set it on the element before
    // measuring so a cap that just grew (keyboard closed) is the one measured.
    const maxHeight = Math.max(0, Math.min(maxBottom - minTop, options.maxHeight?.() ?? Number.POSITIVE_INFINITY))
    const panel = options.panelRef.value
    if (panel)
      panel.style.maxHeight = `${Math.round(maxHeight)}px`
    const panelWidth = Math.min(panel?.offsetWidth || defaultWidth, viewportW - margin * 2)
    const panelHeight = Math.min(panel?.offsetHeight || 0, maxHeight)

    let effectiveMaxHeight = maxHeight
    let effectivePanelHeight = panelHeight
    let left: number
    let top: number
    if ((toValue(options.side) ?? 'below') === 'end') {
      const sideRect = (options.sideAnchor?.() ?? anchor).getBoundingClientRect()
      left = sideRect.right + gap
      top = rect.top
    }
    else {
      left = align === 'end' ? rect.right - panelWidth : rect.left
      const spaceBelow = Math.max(0, maxBottom - (rect.bottom + gap))
      const spaceAbove = Math.max(0, (rect.top - gap) - minTop)
      if (!panelHeight || panelHeight <= spaceBelow) {
        top = rect.bottom + gap
      }
      else if (panelHeight <= spaceAbove) {
        top = rect.top - panelHeight - gap
      }
      else {
        // Neither side fits at full height: clamp to the roomier side so the
        // panel scrolls inside itself instead of covering its own trigger.
        const placeBelow = spaceBelow >= spaceAbove
        const availableSpace = placeBelow ? spaceBelow : spaceAbove
        if (availableSpace >= 180) {
          effectiveMaxHeight = Math.min(maxHeight, availableSpace)
          effectivePanelHeight = Math.min(panelHeight, effectiveMaxHeight)
          top = placeBelow ? rect.bottom + gap : rect.top - effectivePanelHeight - gap
        }
        else {
          top = rect.top - panelHeight - gap
        }
      }
    }
    left = Math.max(margin, Math.min(left, viewportW - margin - panelWidth))
    top = Math.max(minTop, Math.min(top, maxBottom - (effectivePanelHeight || 0)))
    const nextTop = `${Math.round(top)}px`
    const nextLeft = `${Math.round(left)}px`
    const nextMaxHeight = `${Math.round(effectiveMaxHeight)}px`
    if (panel)
      panel.style.maxHeight = nextMaxHeight

    // Background scrolling can leave the anchor fixed. Keep the style stable
    // so Vue doesn't re-render the entire menu for the same placement.
    const current = style.value
    if (current.top === nextTop && current.left === nextLeft && current.maxHeight === nextMaxHeight)
      return
    style.value = { top: nextTop, left: nextLeft, maxHeight: nextMaxHeight }
  }

  function onViewportChange(event?: Event) {
    if (!options.active())
      return
    // Scrolling inside the panel itself does not move it.
    const target = event?.target
    if (event?.type === 'scroll' && target instanceof Node && options.panelRef.value?.contains(target))
      return
    update()
  }

  onMounted(() => {
    watch(options.active, (active, _, onCleanup) => {
      if (!active)
        return
      window.addEventListener('resize', onViewportChange)
      window.addEventListener(OVERLAY_INSETS_CHANGE, onViewportChange)
      window.addEventListener('scroll', onViewportChange, true)
      onCleanup(() => {
        window.removeEventListener('resize', onViewportChange)
        window.removeEventListener(OVERLAY_INSETS_CHANGE, onViewportChange)
        window.removeEventListener('scroll', onViewportChange, true)
      })
    }, { immediate: true, flush: 'sync' })
  })

  return { style, update }
}

export interface UseAnchorPopoverOptions {
  triggerRef: Readonly<ShallowRef<HTMLButtonElement | null>>
  popoverRef: Readonly<ShallowRef<HTMLElement | null>>
  /** Fallback panel width before first layout measure. */
  defaultWidth?: number
  /** Horizontal alignment of the panel relative to the trigger. */
  align?: 'start' | 'end'
  /** Extra height cap in px (e.g. a design max); the band between the native bars always applies. */
  maxHeight?: () => number
}

/**
 * Shared floating-panel behavior for table-cell popovers (positioning via
 * useAnchorPlacement, hover/click open, outside click, Escape).
 */
export function useAnchorPopover(options: UseAnchorPopoverOptions) {
  const { triggerRef, popoverRef } = options

  const isOpen = ref(false)
  const finePointer = ref(false)
  let closeTimer: ReturnType<typeof setTimeout> | undefined

  const { style: popoverStyle, update: updatePopoverPosition } = useAnchorPlacement({
    anchor: () => triggerRef.value,
    panelRef: popoverRef,
    active: () => isOpen.value,
    defaultWidth: options.defaultWidth,
    align: options.align,
    maxHeight: options.maxHeight,
  })

  function cancelClose() {
    if (closeTimer !== undefined) {
      clearTimeout(closeTimer)
      closeTimer = undefined
    }
  }

  function closePanel() {
    cancelClose()
    isOpen.value = false
  }

  async function openPanel(focusFirstButton = false) {
    cancelClose()
    updatePopoverPosition()
    isOpen.value = true
    await nextTick()
    updatePopoverPosition()
    if (focusFirstButton)
      popoverRef.value?.querySelector<HTMLElement>('button:not(:disabled), a[href]')?.focus()
  }

  function togglePanel(focusFirstButton = false) {
    if (isOpen.value)
      closePanel()
    else
      void openPanel(focusFirstButton)
  }

  function onTriggerLeave() {
    if (!finePointer.value)
      return
    cancelClose()
    closeTimer = setTimeout(() => {
      closePanel()
    }, 150)
  }

  watch(isOpen, (open, _, onCleanup) => {
    if (!open)
      return
    const stopOutside = onClickOutside(popoverRef as Ref<HTMLElement | null>, (event) => {
      const target = event.target as Node | null
      if (target && triggerRef.value?.contains(target))
        return
      closePanel()
    })
    const stopEscape = onKeyStroke('Escape', (event) => {
      event.preventDefault()
      closePanel()
      triggerRef.value?.focus()
    })
    onCleanup(() => {
      stopOutside()
      stopEscape()
    })
  }, { flush: 'sync' })

  onMounted(() => {
    finePointer.value = window.matchMedia('(hover: hover) and (pointer: fine)').matches
  })

  onUnmounted(() => {
    cancelClose()
  })

  return {
    isOpen,
    popoverStyle,
    finePointer,
    cancelClose,
    closePanel,
    openPanel,
    togglePanel,
    onTriggerLeave,
    updatePopoverPosition,
  }
}
