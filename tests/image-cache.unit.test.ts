// @vitest-environment happy-dom

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

vi.mock('../src/services/console', () => ({
  getConsoleApiHost: () => 'https://api.example.com',
  useConsole: () => ({}),
}))

const { clearImageCache, getCachedImageSrc, invalidateImageCache, preloadImage } = await import('../src/services/imageCache')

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
})
