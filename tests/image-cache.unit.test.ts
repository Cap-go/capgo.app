// @vitest-environment happy-dom

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { clearImageCache, getCachedImageSrc, invalidateImageCache, preloadImage } from '../src/services/imageCache'

const CONSOLE_IMAGE_URL = 'https://api.example.com/private/console/images/read?path=org-1%2Flogo.png&t=test-token'
const EXTERNAL_IMAGE_URL = 'https://cdn.example.com/avatar.png'

describe('imageCache', () => {
  const fetchMock = vi.fn()
  const createObjectURLMock = vi.fn()
  const revokeObjectURLMock = vi.fn()
  let blobCounter = 0

  beforeEach(() => {
    blobCounter = 0
    fetchMock.mockReset()
    createObjectURLMock.mockReset()
    revokeObjectURLMock.mockReset()

    fetchMock.mockResolvedValue({
      ok: true,
      blob: async () => new Blob(['png-bytes'], { type: 'image/png' }),
    })
    createObjectURLMock.mockImplementation(() => `blob:cached-${++blobCounter}`)

    vi.stubGlobal('fetch', fetchMock)
    vi.spyOn(URL, 'createObjectURL').mockImplementation(createObjectURLMock)
    vi.spyOn(URL, 'revokeObjectURL').mockImplementation(revokeObjectURLMock)
    clearImageCache()
  })

  afterEach(() => {
    clearImageCache()
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  it('caches console image URLs in memory as blob ObjectURLs and deduplicates concurrent fetches', async () => {
    expect(getCachedImageSrc(CONSOLE_IMAGE_URL)).toBe(CONSOLE_IMAGE_URL)
    preloadImage(CONSOLE_IMAGE_URL)

    await vi.waitFor(() => {
      expect(getCachedImageSrc(CONSOLE_IMAGE_URL)).toBe('blob:cached-1')
    })

    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(fetchMock).toHaveBeenCalledWith(CONSOLE_IMAGE_URL)
  })

  it('ignores non-console URLs and already-inlined URLs', () => {
    expect(getCachedImageSrc(EXTERNAL_IMAGE_URL)).toBe(EXTERNAL_IMAGE_URL)
    expect(getCachedImageSrc('blob:existing')).toBe('blob:existing')
    expect(getCachedImageSrc('data:image/png;base64,AAAA')).toBe('data:image/png;base64,AAAA')
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('invalidates cached entries by normalized storage path and revokes their ObjectURLs', async () => {
    preloadImage(CONSOLE_IMAGE_URL)
    await vi.waitFor(() => {
      expect(getCachedImageSrc(CONSOLE_IMAGE_URL)).toBe('blob:cached-1')
    })

    invalidateImageCache('images/org-1/logo.png')
    expect(revokeObjectURLMock).toHaveBeenCalledWith('blob:cached-1')
    expect(getCachedImageSrc(CONSOLE_IMAGE_URL)).toBe(CONSOLE_IMAGE_URL)

    await vi.waitFor(() => {
      expect(getCachedImageSrc(CONSOLE_IMAGE_URL)).toBe('blob:cached-2')
    })
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })

  it('clears all cached ObjectURLs on logout', async () => {
    preloadImage(CONSOLE_IMAGE_URL)
    await vi.waitFor(() => {
      expect(getCachedImageSrc(CONSOLE_IMAGE_URL)).toBe('blob:cached-1')
    })

    clearImageCache()
    expect(revokeObjectURLMock).toHaveBeenCalledWith('blob:cached-1')
  })

  it('caps admitted entries at 250 without evicting mounted blobs or refetching in a loop', async () => {
    const urls = Array.from({ length: 260 }, (_, index) =>
      `https://api.example.com/private/console/images/read?path=app-${index}%2Ficon.png&t=test-token`)

    for (const url of urls)
      getCachedImageSrc(url)

    await vi.waitFor(() => {
      expect(getCachedImageSrc(urls[249])).toMatch(/^blob:cached-/)
    })

    // Re-reading all 260 URLs (simulating a reactive rerender) must not evict or trigger extra fetches.
    const callsAfterInitialFill = fetchMock.mock.calls.length
    for (const url of urls)
      getCachedImageSrc(url)

    expect(callsAfterInitialFill).toBe(250)
    expect(fetchMock.mock.calls.length).toBe(250)
    expect(revokeObjectURLMock).not.toHaveBeenCalled()
    expect(getCachedImageSrc(urls[0])).toMatch(/^blob:cached-/)
    expect(getCachedImageSrc(urls[255])).toBe(urls[255])
  })
})
