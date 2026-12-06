import { overlayBounds } from '~/utils/overlayBounds'

export interface ScrollerBox {
  overflowY: string
  scrollHeight: number
  clientHeight: number
  /** Bottom edge of the scroller in viewport pixels. */
  bottom: number
}

/**
 * A vertical scroller whose bottom edge runs under the native tabbar (or the
 * home indicator) needs the end-of-scroll spacer, or its last rows can never
 * scroll clear of the bar. Small scrollers inside the page (lists, code blocks)
 * end above the bar and are left alone.
 */
export function scrollerNeedsSpacer(box: ScrollerBox, usableBottom: number): boolean {
  if (box.overflowY !== 'auto' && box.overflowY !== 'scroll')
    return false
  if (box.scrollHeight <= box.clientHeight + 1)
    return false
  return box.bottom > usableBottom + 1
}

/**
 * Pages mark their scroll container with [data-native-scroll] so CSS adds the
 * spacer. This catches the ones that were not marked: the first time an
 * element inside the native shell scrolls, mark it when it runs under the bar.
 */
export function trackNativeScrollSpacers(doc: Document = document) {
  const checked = new WeakSet<Element>()
  const onScroll = (event: Event) => {
    const el = event.target
    if (!(el instanceof HTMLElement) || checked.has(el))
      return
    checked.add(el)
    if (el.hasAttribute('data-native-scroll') || !el.closest('.native-chrome-content'))
      return
    const style = getComputedStyle(el)
    const box: ScrollerBox = {
      overflowY: style.overflowY,
      scrollHeight: el.scrollHeight,
      clientHeight: el.clientHeight,
      bottom: el.getBoundingClientRect().bottom,
    }
    if (scrollerNeedsSpacer(box, overlayBounds().bottom))
      el.setAttribute('data-native-scroll', '')
  }
  doc.addEventListener('scroll', onScroll, { capture: true, passive: true })
  return () => doc.removeEventListener('scroll', onScroll, { capture: true })
}
