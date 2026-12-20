// Native on-screen keyboard tracking for the Capacitor app.
//
// In the app shell the keyboard is drawn over the WebView instead of shrinking
// it (the native navigation container keeps the WebView full height), so CSS
// sees no viewport change and modals or fields near the bottom end up hidden.
// We publish the covered height as --keyboard-inset and scroll the focused
// field above the keyboard.

import { OVERLAY_INSETS_CHANGE } from '../utils/overlayBounds'

const FIELD_SELECTOR = 'input:not([type="hidden"]):not([type="checkbox"]):not([type="radio"]):not([type="button"]):not([type="submit"]), textarea, select, [contenteditable=""], [contenteditable="true"]'
// Gap kept between a revealed field and the keyboard.
const REVEAL_MARGIN = 16

/**
 * Height of the WebView the keyboard still covers. When the WebView shrinks
 * for the keyboard (Android adjustResize, iOS resize modes) the part it
 * shrank by is no longer covered.
 */
export function keyboardOverlap(keyboardHeight: number, baselineViewportHeight: number, viewportHeight: number) {
  if (!(keyboardHeight > 0))
    return 0
  const resizedBy = Math.max(0, baselineViewportHeight - viewportHeight)
  return Math.max(0, Math.round(keyboardHeight - resizedBy))
}

/** How far a field must move up so its bottom clears the keyboard. Positive means it is covered. */
export function coveredBy(fieldBottom: number, viewportHeight: number, overlap: number, margin = REVEAL_MARGIN) {
  return Math.ceil(fieldBottom - (viewportHeight - overlap - margin))
}

function isScrollable(el: HTMLElement) {
  if (el.scrollHeight <= el.clientHeight)
    return false
  const overflowY = getComputedStyle(el).overflowY
  return overflowY === 'auto' || overflowY === 'scroll'
}

function revealField(field: HTMLElement, overlap: number) {
  // Bring the field into view inside its own scroll areas (a modal body) first.
  field.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  if (overlap <= 0)
    return
  // Containers that run under the keyboard still report the field as visible: scroll them by hand.
  let remaining = coveredBy(field.getBoundingClientRect().bottom, window.innerHeight, overlap)
  for (let el = field.parentElement; el && remaining > 0; el = el.parentElement) {
    if (!isScrollable(el))
      continue
    const before = el.scrollTop
    el.scrollTop = before + remaining
    remaining -= el.scrollTop - before
  }
}

export interface KeyboardInsetEvents {
  onShow: (listener: (keyboardHeight: number) => void) => void
  onHide: (listener: () => void) => void
}

/** Wires keyboard show/hide events to --keyboard-inset and focused-field reveal. */
export function trackKeyboardInset(events: KeyboardInsetEvents) {
  const root = document.documentElement
  let keyboardHeight = 0
  let baselineHeight = window.innerHeight
  let baselineWidth = window.innerWidth
  let overlap = 0
  let revealFrame = 0

  function scheduleReveal() {
    cancelAnimationFrame(revealFrame)
    // Wait one frame so layouts sized from --keyboard-inset settle first.
    revealFrame = requestAnimationFrame(() => {
      const field = document.activeElement
      if (keyboardHeight > 0 && field instanceof HTMLElement && field.matches(FIELD_SELECTOR))
        revealField(field, overlap)
    })
  }

  function apply() {
    const previous = overlap
    overlap = keyboardOverlap(keyboardHeight, baselineHeight, window.innerHeight)
    root.style.setProperty('--keyboard-inset', `${overlap}px`)
    if (overlap !== previous)
      window.dispatchEvent(new Event(OVERLAY_INSETS_CHANGE))
  }

  events.onShow((height) => {
    keyboardHeight = height
    apply()
    scheduleReveal()
  })
  events.onHide(() => {
    keyboardHeight = 0
    apply()
  })
  window.addEventListener('resize', () => {
    // A width change is a rotation, not the keyboard: the old baseline no longer applies.
    // If the WebView is also shrunk for the keyboard at that moment, the overlap overshoots
    // until the keyboard closes, which leaves extra space rather than hiding fields.
    if (keyboardHeight === 0 || window.innerWidth !== baselineWidth) {
      baselineHeight = window.innerHeight
      baselineWidth = window.innerWidth
    }
    apply()
    scheduleReveal()
  })
  // Moving to another field while the keyboard stays up fires no keyboard event.
  document.addEventListener('focusin', scheduleReveal)
}
