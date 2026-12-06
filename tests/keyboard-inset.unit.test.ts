// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest'
import { coveredBy, keyboardOverlap, trackKeyboardInset } from '../src/services/keyboardInset.ts'
import { OVERLAY_INSETS_CHANGE } from '../src/utils/overlayBounds.ts'

describe('keyboardOverlap', () => {
  it('is the full keyboard height when the WebView keeps its size (native app shell)', () => {
    expect(keyboardOverlap(336, 874, 874)).toBe(336)
  })

  it('is zero when the WebView shrinks by the keyboard height', () => {
    expect(keyboardOverlap(336, 874, 538)).toBe(0)
  })

  it('keeps the part the WebView did not shrink away from', () => {
    expect(keyboardOverlap(336, 874, 572)).toBe(34)
  })

  it('is zero when the keyboard is hidden', () => {
    expect(keyboardOverlap(0, 874, 874)).toBe(0)
    expect(keyboardOverlap(Number.NaN, 874, 874)).toBe(0)
  })
})

describe('coveredBy', () => {
  it('is positive when the field bottom is under the keyboard', () => {
    // Keyboard top at 874 - 336 = 538, minus the 16px gap.
    expect(coveredBy(600, 874, 336)).toBe(78)
  })

  it('is zero or negative when the field already clears the keyboard', () => {
    expect(coveredBy(522, 874, 336)).toBe(0)
    expect(coveredBy(400, 874, 336)).toBeLessThan(0)
  })
})

describe('trackKeyboardInset', () => {
  const setViewport = (width: number, height: number) => {
    Object.defineProperty(window, 'innerWidth', { configurable: true, value: width })
    Object.defineProperty(window, 'innerHeight', { configurable: true, value: height })
    window.dispatchEvent(new Event('resize'))
  }
  const inset = () => document.documentElement.style.getPropertyValue('--keyboard-inset')

  afterEach(() => {
    document.documentElement.style.removeProperty('--keyboard-inset')
  })

  it('keeps the keyboard inset after rotating with the keyboard open', () => {
    setViewport(402, 874)
    let show: (height: number) => void = () => {}
    let hide: () => void = () => {}
    trackKeyboardInset({ onShow: (l) => { show = l }, onHide: (l) => { hide = l } })

    show(336)
    expect(inset()).toBe('336px')

    // Rotate to landscape: the WebView keeps full height and the keyboard is shorter.
    setViewport(874, 402)
    show(216)
    expect(inset()).toBe('216px')

    hide()
    expect(inset()).toBe('0px')
  })

  it('announces inset changes so open panels can re-fit', () => {
    setViewport(402, 874)
    let show: (height: number) => void = () => {}
    let hide: () => void = () => {}
    trackKeyboardInset({ onShow: (l) => { show = l }, onHide: (l) => { hide = l } })
    let changes = 0
    const count = () => { changes++ }
    window.addEventListener(OVERLAY_INSETS_CHANGE, count)

    show(336)
    expect(changes).toBe(1)
    show(336)
    expect(changes).toBe(1)
    hide()
    expect(changes).toBe(2)

    window.removeEventListener(OVERLAY_INSETS_CHANGE, count)
  })
})
