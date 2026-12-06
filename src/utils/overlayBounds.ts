let probe: HTMLDivElement | null = null

/** Fired on window when --keyboard-inset changes, so open panels can re-fit the band. */
export const OVERLAY_INSETS_CHANGE = 'capgo:overlay-insets-change'

/**
 * Vertical band a floating panel may use: the viewport minus the native
 * navbar/tabbar, notch, home indicator and keyboard (--overlay-inset-top and
 * --overlay-inset-bottom). On the web both insets are 0, so this is the window.
 * The insets are CSS max() expressions, so a hidden fixed probe resolves them.
 */
export function overlayBounds(): { top: number, bottom: number } {
  if (typeof document === 'undefined')
    return { top: 0, bottom: 0 }
  if (!probe?.isConnected) {
    probe = document.createElement('div')
    probe.setAttribute('aria-hidden', 'true')
    probe.style.cssText = 'position:fixed;left:0;width:0;top:var(--overlay-inset-top,0px);bottom:var(--overlay-inset-bottom,0px);visibility:hidden;pointer-events:none'
    document.body.appendChild(probe)
  }
  const rect = probe.getBoundingClientRect()
  if (rect.bottom <= rect.top)
    return { top: 0, bottom: window.innerHeight }
  return { top: rect.top, bottom: rect.bottom }
}
