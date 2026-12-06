import type { Ref, ShallowRef } from 'vue'
import { onClickOutside, onKeyStroke } from '@vueuse/core'
import { nextTick, onMounted, onUnmounted, ref } from 'vue'
import { OVERLAY_INSETS_CHANGE, overlayBounds } from '~/utils/overlayBounds'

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
 * Shared floating-panel behavior for table-cell popovers (positioning,
 * hover/click open, outside click, Escape, viewport reposition).
 */
export function useAnchorPopover(options: UseAnchorPopoverOptions) {
  const defaultWidth = options.defaultWidth ?? 280
  const align = options.align ?? 'start'
  const { triggerRef, popoverRef } = options

  const isOpen = ref(false)
  const popoverStyle = ref<Record<string, string>>({})
  const finePointer = ref(false)
  let closeTimer: ReturnType<typeof setTimeout> | undefined

  function updatePopoverPosition() {
    const anchor = triggerRef.value
    if (!anchor)
      return
    const rect = anchor.getBoundingClientRect()
    const margin = 12
    const gap = 8
    const viewportW = window.innerWidth
    const bounds = overlayBounds()
    const minTop = bounds.top + margin
    const maxBottom = bounds.bottom - margin
    // Hard cap: the band between the native bars. Set it on the element before
    // measuring so a cap that just grew (keyboard closed) is the one measured.
    const maxHeight = Math.max(0, Math.min(maxBottom - minTop, options.maxHeight?.() ?? Number.POSITIVE_INFINITY))
    const panel = popoverRef.value
    if (panel)
      panel.style.maxHeight = `${Math.round(maxHeight)}px`
    const panelWidth = Math.min(panel?.offsetWidth || defaultWidth, viewportW - margin * 2)
    const panelHeight = Math.min(panel?.offsetHeight || 0, maxHeight)

    let left = align === 'end' ? rect.right - panelWidth : rect.left
    left = Math.min(left, viewportW - margin - panelWidth)
    left = Math.max(margin, left)

    let top = rect.bottom + gap
    if (panelHeight && top + panelHeight > maxBottom)
      top = rect.top - panelHeight - gap
    top = Math.max(minTop, Math.min(top, maxBottom - (panelHeight || 0)))

    popoverStyle.value = {
      top: `${Math.round(top)}px`,
      left: `${Math.round(left)}px`,
      maxHeight: `${Math.round(maxHeight)}px`,
    }
  }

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
      popoverRef.value?.querySelector<HTMLButtonElement>('button')?.focus()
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

  function onViewportChange() {
    if (isOpen.value)
      updatePopoverPosition()
  }

  onClickOutside(popoverRef as Ref<HTMLElement | null>, (event) => {
    const target = event.target as Node | null
    if (target && triggerRef.value?.contains(target))
      return
    closePanel()
  })

  onKeyStroke('Escape', (event) => {
    if (!isOpen.value)
      return
    event.preventDefault()
    closePanel()
    triggerRef.value?.focus()
  })

  onMounted(() => {
    finePointer.value = window.matchMedia('(hover: hover) and (pointer: fine)').matches
    window.addEventListener('resize', onViewportChange)
    window.addEventListener(OVERLAY_INSETS_CHANGE, onViewportChange)
    window.addEventListener('scroll', onViewportChange, true)
  })

  onUnmounted(() => {
    cancelClose()
    window.removeEventListener('resize', onViewportChange)
    window.removeEventListener(OVERLAY_INSETS_CHANGE, onViewportChange)
    window.removeEventListener('scroll', onViewportChange, true)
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
