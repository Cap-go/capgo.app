// @vitest-environment happy-dom

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { clearImageCache, getCachedImageSrc, invalidateImageCache, preloadImage, registerImageUrlRefresher } from '../src/services/imageCache'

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
    registerImageUrlRefresher(null)
  })

  afterEach(() => {
    registerImageUrlRefresher(null)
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

  it('ignores stale in-flight completions after path invalidation or logout clear', async () => {
    let resolveStale!: (value: unknown) => void
    fetchMock
      .mockImplementationOnce(() => new Promise((resolve) => { resolveStale = resolve }))
      .mockResolvedValueOnce({
        ok: true,
        blob: async () => new Blob(['fresh-bytes'], { type: 'image/png' }),
      })

    preloadImage(CONSOLE_IMAGE_URL)
    invalidateImageCache('org-1/logo.png')

    // Start a fresh read after invalidation and complete the stale read afterwards.
    preloadImage(CONSOLE_IMAGE_URL)
    await vi.waitFor(() => {
      expect(getCachedImageSrc(CONSOLE_IMAGE_URL)).toBe('blob:cached-1')
    })

    resolveStale({
      ok: true,
      blob: async () => new Blob(['stale-bytes'], { type: 'image/png' }),
    })
    await Promise.resolve()
    await Promise.resolve()
    expect(getCachedImageSrc(CONSOLE_IMAGE_URL)).toBe('blob:cached-1')

    // Logout clear also discards pending completions.
    let resolveLogoutStale!: (value: unknown) => void
    fetchMock.mockImplementationOnce(() => new Promise((resolve) => { resolveLogoutStale = resolve }))
    clearImageCache()
    preloadImage(CONSOLE_IMAGE_URL)
    clearImageCache()
    resolveLogoutStale({
      ok: true,
      blob: async () => new Blob(['post-logout-bytes'], { type: 'image/png' }),
    })
    await Promise.resolve()
    await Promise.resolve()
    expect(createObjectURLMock).toHaveBeenCalledTimes(1)
  })

  it('retries failed preloads after the failure cooldown expires', async () => {
    let now = 1_000_000
    vi.spyOn(Date, 'now').mockImplementation(() => now)
    fetchMock
      .mockResolvedValueOnce({ ok: false })
      .mockResolvedValueOnce({
        ok: true,
        blob: async () => new Blob(['recovered'], { type: 'image/png' }),
      })

    preloadImage(CONSOLE_IMAGE_URL)
    await vi.waitFor(() => {
      expect(fetchMock).toHaveBeenCalledTimes(1)
    })

    // Within 30s cooldown, preload does not retry immediately.
    preloadImage(CONSOLE_IMAGE_URL)
    expect(fetchMock).toHaveBeenCalledTimes(1)

    // After 30s cooldown, preload retries and caches cleanly.
    now += 31_000
    preloadImage(CONSOLE_IMAGE_URL)
    await vi.waitFor(() => {
      expect(getCachedImageSrc(CONSOLE_IMAGE_URL)).toBe('blob:cached-1')
    })
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })

  it('renews expired image tokens on 401 during background revalidation without dropping the cached blob', async () => {
    let now = 2_000_000
    vi.spyOn(Date, 'now').mockImplementation(() => now)
    const renewedUrl = 'https://api.example.com/private/console/images/read?path=org-1%2Flogo.png&t=renewed-token'
    let resolveRenewal!: (url: string) => void
    const refresher = vi.fn(() => new Promise<string>((resolve) => {
      resolveRenewal = resolve
    }))
    registerImageUrlRefresher(refresher)

    fetchMock
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        blob: async () => new Blob(['initial-bytes'], { type: 'image/png' }),
      })
      .mockResolvedValueOnce({
        ok: false,
        status: 401,
      })
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        blob: async () => new Blob(['refreshed-bytes'], { type: 'image/png' }),
      })
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        blob: async () => new Blob(['third-bytes'], { type: 'image/png' }),
      })

    // Initial load caches blob:cached-1.
    preloadImage(CONSOLE_IMAGE_URL)
    await vi.waitFor(() => {
      expect(getCachedImageSrc(CONSOLE_IMAGE_URL)).toBe('blob:cached-1')
    })

    // Advance past TTL: revalidation hits 401 and requests a renewed URL while keeping blob:cached-1 live.
    now += 6 * 60 * 1000
    expect(getCachedImageSrc(CONSOLE_IMAGE_URL)).toBe('blob:cached-1')
    await vi.waitFor(() => {
      expect(refresher).toHaveBeenCalledWith(CONSOLE_IMAGE_URL)
    })
    expect(getCachedImageSrc(CONSOLE_IMAGE_URL)).toBe('blob:cached-1')

    // Complete token renewal -> fetches renewedUrl and swaps in blob:cached-2 while revoking blob:cached-1.
    resolveRenewal(renewedUrl)
    await vi.waitFor(() => {
      expect(getCachedImageSrc(CONSOLE_IMAGE_URL)).toBe('blob:cached-2')
    })
    expect(fetchMock).toHaveBeenNthCalledWith(3, renewedUrl)
    expect(revokeObjectURLMock).toHaveBeenCalledWith('blob:cached-1')

    // Subsequent TTL revalidation uses the renewed URL directly instead of hitting 401 again.
    now += 6 * 60 * 1000
    expect(getCachedImageSrc(CONSOLE_IMAGE_URL)).toBe('blob:cached-2')
    await vi.waitFor(() => {
      expect(getCachedImageSrc(CONSOLE_IMAGE_URL)).toBe('blob:cached-3')
    })
    expect(fetchMock).toHaveBeenNthCalledWith(4, renewedUrl)
    expect(refresher).toHaveBeenCalledTimes(1)
  })
})
