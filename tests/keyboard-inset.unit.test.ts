import { describe, expect, it } from 'vitest'
import { coveredBy, keyboardOverlap } from '../src/services/keyboardInset.ts'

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
