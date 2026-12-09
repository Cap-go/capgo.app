import { reactive } from 'vue'

const MAX_CACHED_IMAGES = 250
const CONSOLE_IMAGE_READ_PATH = '/private/console/images/read'

// Maps console image relay URL -> in-memory blob: ObjectURL.
// `/private/console/images/read` intentionally returns `Cache-Control: private, no-cache`
// so replaced icons revalidate, which otherwise forces a 304 round-trip every time a
// dropdown remounts its <img> elements. Caching blobs in memory makes reopening instant
// while still letting uploads/removals invalidate the affected path immediately.
const blobUrlCache = reactive(new Map<string, string>())
const inFlight = new Map<string, Promise<void>>()
const failedUrls = new Set<string>()

function isConsoleImageReadUrl(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl)
    return parsed.pathname.endsWith(CONSOLE_IMAGE_READ_PATH)
      && Boolean(parsed.searchParams.get('path'))
      && Boolean(parsed.searchParams.get('t') || parsed.searchParams.get('token'))
  }
  catch {
    return false
  }
}

function extractConsoleImagePath(rawUrl: string): string {
  try {
    return new URL(rawUrl).searchParams.get('path')?.replace(/^\/+/, '') ?? ''
  }
  catch {
    return ''
  }
}

function normalizeImageKey(rawPath: string): string {
  return rawPath.trim().replace(/^\/+/, '').replace(/^images\//, '').replace(/^\/+/, '')
}

function evictIfNeeded() {
  while (blobUrlCache.size >= MAX_CACHED_IMAGES) {
    const oldestKey = blobUrlCache.keys().next().value
    if (!oldestKey)
      break
    const oldestBlob = blobUrlCache.get(oldestKey)
    blobUrlCache.delete(oldestKey)
    if (oldestBlob)
      URL.revokeObjectURL(oldestBlob)
  }
}

export function preloadImage(url?: string | null) {
  if (!url || typeof window === 'undefined' || typeof fetch !== 'function' || typeof URL.createObjectURL !== 'function')
    return
  if (url.startsWith('blob:') || url.startsWith('data:'))
    return
  if (!isConsoleImageReadUrl(url) || blobUrlCache.has(url) || inFlight.has(url) || failedUrls.has(url))
    return

  const promise = (async () => {
    try {
      const response = await fetch(url)
      if (!response.ok) {
        failedUrls.add(url)
        return
      }
      const blob = await response.blob()
      if (!blob.size) {
        failedUrls.add(url)
        return
      }
      evictIfNeeded()
      const objectUrl = URL.createObjectURL(blob)
      blobUrlCache.set(url, objectUrl)
    }
    catch {
      failedUrls.add(url)
    }
    finally {
      inFlight.delete(url)
    }
  })()

  inFlight.set(url, promise)
}

export function getCachedImageSrc(url?: string | null): string {
  if (!url)
    return ''
  const cached = blobUrlCache.get(url)
  if (cached)
    return cached
  preloadImage(url)
  return url
}

export function invalidateImageCache(pathOrUrl?: string | null) {
  if (!pathOrUrl)
    return
  const normalizedTarget = normalizeImageKey(pathOrUrl)
  if (!normalizedTarget)
    return

  for (const [key, blobUrl] of Array.from(blobUrlCache.entries())) {
    if (key === pathOrUrl || normalizeImageKey(extractConsoleImagePath(key)) === normalizedTarget) {
      blobUrlCache.delete(key)
      URL.revokeObjectURL(blobUrl)
    }
  }
  for (const key of Array.from(failedUrls)) {
    if (key === pathOrUrl || normalizeImageKey(extractConsoleImagePath(key)) === normalizedTarget)
      failedUrls.delete(key)
  }
}

export function clearImageCache() {
  for (const blobUrl of blobUrlCache.values())
    URL.revokeObjectURL(blobUrl)
  blobUrlCache.clear()
  inFlight.clear()
  failedUrls.clear()
}
