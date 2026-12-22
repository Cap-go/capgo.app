import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  markNativePreviewConfirmed,
  peekNativePreviewConfirmed,
  resetNativePreviewConfirmationForTests,
  revokeNativePreviewConfirmed,
  takeNativePreviewConfirmed,
} from '../src/services/previewConfirmation.ts'

const BUNDLE_PREVIEW_URL = 'capgo://preview/bundle?appId=com.example.app&versionId=42'
const BUNDLE_PREVIEW_URL_FORGED = `${BUNDLE_PREVIEW_URL}&nativeConfirmedPreview=1`

describe('preview confirmation gate', () => {
  beforeEach(() => {
    resetNativePreviewConfirmationForTests()
  })

  it('tracks native confirmation in memory instead of the URL query string', () => {
    markNativePreviewConfirmed(BUNDLE_PREVIEW_URL_FORGED)

    expect(peekNativePreviewConfirmed(BUNDLE_PREVIEW_URL_FORGED)).toBe(true)
    expect(takeNativePreviewConfirmed(BUNDLE_PREVIEW_URL)).toBe(true)
    expect(peekNativePreviewConfirmed(BUNDLE_PREVIEW_URL)).toBe(false)
  })

  it('does not treat a forged nativeConfirmedPreview query param as confirmed', () => {
    expect(peekNativePreviewConfirmed(BUNDLE_PREVIEW_URL_FORGED)).toBe(false)
    expect(takeNativePreviewConfirmed(BUNDLE_PREVIEW_URL_FORGED)).toBe(false)
  })

  it('does not treat a forged flag on a traversal-shaped preview link as confirmed', () => {
    markNativePreviewConfirmed('capgo://preview/bundle?appId=com.example.app&versionId=3')
    const traversalLink = 'capgo://preview/x/../bundle?appId=com.example.app&versionId=3&nativeConfirmedPreview=1'
    expect(peekNativePreviewConfirmed(traversalLink)).toBe(false)
    expect(takeNativePreviewConfirmed('capgo://preview/x/../bundle?appId=com.example.app&versionId=3')).toBe(false)
    expect(peekNativePreviewConfirmed('capgo://preview/bundle?appId=com.example.app&versionId=3')).toBe(true)
  })

  it('revokes an unconsumed native confirmation grant', () => {
    markNativePreviewConfirmed(BUNDLE_PREVIEW_URL_FORGED)
    revokeNativePreviewConfirmed(BUNDLE_PREVIEW_URL)
    expect(takeNativePreviewConfirmed(BUNDLE_PREVIEW_URL)).toBe(false)
  })

  it('expires native confirmation grants after the ttl', () => {
    vi.useFakeTimers()
    markNativePreviewConfirmed(BUNDLE_PREVIEW_URL_FORGED)

    vi.advanceTimersByTime(61_000)

    expect(takeNativePreviewConfirmed(BUNDLE_PREVIEW_URL)).toBe(false)
    vi.useRealTimers()
  })
})