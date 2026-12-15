import type { Ref } from 'vue'
import { onClickOutside, onKeyStroke } from '@vueuse/core'
import { nextTick, ref } from 'vue'
import { useAnchorPlacement } from '~/composables/useAnchorPopover'

interface Focusable {
  focus: () => void
}

export interface UseDropdownMenuOptions {
  triggerRef: Readonly<Ref<HTMLElement | null>>
  panelRef: Readonly<Ref<HTMLElement | null>>
  searchRef?: Readonly<Ref<Focusable | null>>
  showSearch?: () => boolean
  activeItemSelector?: string
  defaultWidth?: number
  margin?: number
  maxHeight?: () => number
  onOpen?: () => void
  onClose?: () => void
}

function isCoarsePointer() {
  return typeof window !== 'undefined' && window.matchMedia?.('(pointer: coarse)').matches === true
}

/**
 * Shared interaction logic for teleported dropdown menus (BreadcrumbDropdown,
 * DropdownOrganization): anchored placement, open-time focus (skipping search
 * auto-focus on touch devices), ArrowUp/ArrowDown menuitem cycling, Escape
 * focus restoration, and outside-click dismissal.
 */
export function useDropdownMenu(options: UseDropdownMenuOptions) {
  const isOpen = ref(false)
  const activeSelector = options.activeItemSelector ?? '[role="menuitem"][aria-current="page"]'

  const { style: menuStyle, update: updatePosition } = useAnchorPlacement({
    anchor: () => options.triggerRef.value,
    panelRef: options.panelRef,
    active: () => isOpen.value,
    defaultWidth: options.defaultWidth ?? 248,
    margin: options.margin ?? 12,
    maxHeight: options.maxHeight ?? (() => 400),
  })

  function close(restoreFocus = false) {
    if (!isOpen.value)
      return
    isOpen.value = false
    options.onClose?.()
    if (restoreFocus)
      options.triggerRef.value?.focus()
  }

  async function open() {
    options.onOpen?.()
    isOpen.value = true
    updatePosition()
    await nextTick()
    if (!isOpen.value)
      return
    updatePosition()
    if (options.showSearch?.() && !isCoarsePointer()) {
      options.searchRef?.value?.focus()
    }
    else {
      const target = options.panelRef.value?.querySelector<HTMLElement>(activeSelector)
        ?? options.panelRef.value?.querySelector<HTMLElement>('[role="menuitem"]')
      target?.focus()
    }
  }

  function toggle() {
    if (isOpen.value)
      close(false)
    else
      void open()
  }

  function onMenuKeydown(event: KeyboardEvent) {
    if (event.key === ' ' || event.key === 'Spacebar') {
      if (event.repeat)
        return
      const active = document.activeElement
      if (
        active instanceof HTMLAnchorElement
        && active.getAttribute('role') === 'menuitem'
        && options.panelRef.value?.contains(active)
      ) {
        event.preventDefault()
        active.click()
      }
      return
    }
    if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp')
      return
    const items = Array.from(options.panelRef.value?.querySelectorAll<HTMLElement>('[role="menuitem"]') ?? [])
    if (items.length === 0)
      return
    event.preventDefault()
    const activeElement = document.activeElement as HTMLElement | null
    const currentIndex = items.indexOf(activeElement as HTMLElement)
    const delta = event.key === 'ArrowDown' ? 1 : -1
    const nextIndex = currentIndex === -1
      ? (delta > 0 ? 0 : items.length - 1)
      : (currentIndex + delta + items.length) % items.length
    items[nextIndex]?.focus()
  }

  onClickOutside(options.panelRef, (event) => {
    const target = event.target as Node | null
    if (target && options.triggerRef.value?.contains(target))
      return
    close(false)
  })

  onKeyStroke('Escape', (event) => {
    if (!isOpen.value)
      return
    event.preventDefault()
    close(true)
  })

  return {
    isOpen,
    menuStyle,
    open,
    close,
    toggle,
    onMenuKeydown,
  }
}
