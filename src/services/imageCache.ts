import { reactive, toRaw } from 'vue'

const MAX_CACHED_IMAGES = 250
const CACHE_TTL_MS = 5 * 60 * 1000
const FAILED_RETRY_COOLDOWN_MS = 30 * 1000
const CONSOLE_IMAGE_READ_PATH = '/private/console/images/read'
const BROADCAST_CHANNEL_NAME = 'capgo.image-cache'

interface CachedImageEntry {
  blobUrl: string
  cachedAt: number
  /** Latest signed URL used for background revalidation (updated after a 401 token renewal). */
  fetchUrl?: string
}

type ImageUrlRefresher = (expiredUrl: string) => Promise<string>
let imageUrlRefresher: ImageUrlRefresher | null = null

export function registerImageUrlRefresher(refresher: ImageUrlRefresher | null) {
  imageUrlRefresher = refresher
}

// Maps console image relay URL -> in-memory blob: ObjectURL + timestamp.
// `/private/console/images/read` intentionally returns `Cache-Control: private, no-cache`
// so replaced icons revalidate, which otherwise forces a 304 round-trip every time a
// dropdown remounts its <img> elements. Caching blobs in memory makes reopening instant,
// while TTL revalidation + BroadcastChannel cross-tab invalidation keep icons fresh.
// Once at MAX_CACHED_IMAGES we stop admitting new entries instead of evicting mounted
// blob URLs (which would trigger reactive rerender/refetch loops on >250-item lists).
interface PendingCommitEntry {
  entry: CachedImageEntry
  normalizedPath: string
  pathGen: number
  clearGen: number
}

const blobUrlCache = reactive(new Map<string, CachedImageEntry>())
const rawBlobUrlCache = toRaw(blobUrlCache)
const pendingCommits = new Map<string, PendingCommitEntry>()
// Pending replacements already occupy a slot in the committed cache.
let pendingAdditions = 0
const inFlight = new Map<string, Promise<void>>()
const failedUrls = new Map<string, number>()
const pathGenerations = reactive(new Map<string, number>())
let clearGeneration = 0
let pendingFlushRafId: number | null = null
let pendingFlushTimeoutId: ReturnType<typeof setTimeout> | null = null

function cancelScheduledCommitFlush() {
  if (pendingFlushRafId !== null) {
    if (typeof cancelAnimationFrame === 'function')
      cancelAnimationFrame(pendingFlushRafId)
    pendingFlushRafId = null
  }
  if (pendingFlushTimeoutId !== null) {
    clearTimeout(pendingFlushTimeoutId)
    pendingFlushTimeoutId = null
  }
}

function flushPendingCommits() {
  cancelScheduledCommitFlush()
  if (pendingCommits.size === 0)
    return
  const batch = Array.from(pendingCommits.entries())
  pendingCommits.clear()
  pendingAdditions = 0
  for (const [key, pending] of batch) {
    if (pending.clearGen !== clearGeneration || getPathGeneration(pending.normalizedPath) !== pending.pathGen) {
      URL.revokeObjectURL(pending.entry.blobUrl)
      continue
    }
    const prev = rawBlobUrlCache.get(key)
    if (!prev && rawBlobUrlCache.size >= MAX_CACHED_IMAGES) {
      URL.revokeObjectURL(pending.entry.blobUrl)
      continue
    }
    blobUrlCache.set(key, pending.entry)
    if (prev && prev.blobUrl !== pending.entry.blobUrl)
      URL.revokeObjectURL(prev.blobUrl)
  }
}

function schedulePendingCommitFlush() {
  if (pendingFlushRafId !== null || pendingFlushTimeoutId !== null)
    return
  if (typeof requestAnimationFrame === 'function') {
    pendingFlushRafId = requestAnimationFrame(() => {
      pendingFlushRafId = null
      flushPendingCommits()
    })
  }
  else {
    pendingFlushTimeoutId = setTimeout(() => {
      pendingFlushTimeoutId = null
      flushPendingCommits()
    }, 16)
  }
}

function getCommittedAndPendingCount(): number {
  return rawBlobUrlCache.size + pendingAdditions
}

function isConsoleImageReadUrl(rawUrl: string): boolean {
  if (!rawUrl.includes(CONSOLE_IMAGE_READ_PATH))
    return false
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

function getPathGeneration(normalizedPath: string): number {
  return normalizedPath ? (pathGenerations.get(normalizedPath) ?? 0) : 0
}

let channel: BroadcastChannel | null = null

function getBroadcastChannel(): BroadcastChannel | null {
  if (channel)
    return channel
  if (typeof BroadcastChannel === 'undefined')
    return null
  try {
    channel = new BroadcastChannel(BROADCAST_CHANNEL_NAME)
    channel.addEventListener('message', (event: MessageEvent) => {
      const payload = event.data as { type?: string, path?: string } | null
      if (payload?.type === 'invalidate' && typeof payload.path === 'string')
        invalidateImageCacheLocal(payload.path)
      else if (payload?.type === 'clear')
        clearImageCacheLocal()
    })
  }
  catch {
    channel = null
  }
  return channel
}

// Initialize cross-tab listener in browser environments so uploads in another tab invalidate here.
if (typeof window !== 'undefined')
  getBroadcastChannel()

export function preloadImage(url?: string | null, options: { revalidate?: boolean } = {}) {
  if (!url || typeof window === 'undefined' || typeof fetch !== 'function' || typeof URL.createObjectURL !== 'function')
    return
  if (url.startsWith('blob:') || url.startsWith('data:'))
    return
  if (!isConsoleImageReadUrl(url))
    return
  // Track path invalidation on a cache miss, even if another consumer
  // already started the fetch or staged a blob for the next frame.
  const normalizedPath = normalizeImageKey(extractConsoleImagePath(url))
  const startPathGen = getPathGeneration(normalizedPath)
  if (inFlight.has(url))
    return

  const pending = pendingCommits.get(url)?.entry
  const existing = pending ?? rawBlobUrlCache.get(url)
  const isRevalidating = Boolean(existing && options.revalidate)
  if (existing && !isRevalidating)
    return
  if (isRevalidating && pending && Date.now() - pending.cachedAt < CACHE_TTL_MS)
    return
  if (!isRevalidating && getCommittedAndPendingCount() + inFlight.size >= MAX_CACHED_IMAGES)
    return

  const failedAt = failedUrls.get(url)
  if (failedAt !== undefined) {
    if (Date.now() - failedAt < FAILED_RETRY_COOLDOWN_MS)
      return
    failedUrls.delete(url)
  }

  const startClearGen = clearGeneration
  const initialFetchUrl = existing?.fetchUrl ?? url

  const promise = (async () => {
    try {
      let activeFetchUrl = initialFetchUrl
      let response = await fetch(activeFetchUrl)
      if (clearGeneration !== startClearGen || getPathGeneration(normalizedPath) !== startPathGen)
        return
      if (response.status === 401 && imageUrlRefresher) {
        const refreshedUrl = await imageUrlRefresher(activeFetchUrl).catch(() => '')
        if (clearGeneration !== startClearGen || getPathGeneration(normalizedPath) !== startPathGen)
          return
        if (refreshedUrl && refreshedUrl !== activeFetchUrl && isConsoleImageReadUrl(refreshedUrl)) {
          activeFetchUrl = refreshedUrl
          response = await fetch(activeFetchUrl)
          if (clearGeneration !== startClearGen || getPathGeneration(normalizedPath) !== startPathGen)
            return
        }
      }
      if (!response.ok) {
        failedUrls.set(url, Date.now())
        return
      }
      const blob = await response.blob()
      if (clearGeneration !== startClearGen || getPathGeneration(normalizedPath) !== startPathGen)
        return
      if (!blob.size) {
        failedUrls.set(url, Date.now())
        return
      }
      const prevPending = pendingCommits.get(url)?.entry
      const prevCommitted = rawBlobUrlCache.get(url)
      if (!prevPending && !prevCommitted && getCommittedAndPendingCount() >= MAX_CACHED_IMAGES)
        return
      const objectUrl = URL.createObjectURL(blob)
      if (prevPending && prevPending.blobUrl !== objectUrl)
        URL.revokeObjectURL(prevPending.blobUrl)
      if (!prevPending && !prevCommitted)
        pendingAdditions += 1
      pendingCommits.set(url, {
        entry: {
          blobUrl: objectUrl,
          cachedAt: Date.now(),
          fetchUrl: activeFetchUrl !== url ? activeFetchUrl : undefined,
        },
        normalizedPath,
        pathGen: startPathGen,
        clearGen: startClearGen,
      })
      schedulePendingCommitFlush()
    }
    catch {
      if (clearGeneration === startClearGen && getPathGeneration(normalizedPath) === startPathGen)
        failedUrls.set(url, Date.now())
    }
  })()

  inFlight.set(url, promise)
  void promise.finally(() => {
    if (inFlight.get(url) === promise)
      inFlight.delete(url)
  })
}

export function getCachedImageSrc(url?: string | null): string {
  if (!url)
    return ''
  if (url.startsWith('blob:') || url.startsWith('data:') || !url.includes(CONSOLE_IMAGE_READ_PATH))
    return url
  const cached = blobUrlCache.get(url)
  if (cached) {
    if (Date.now() - cached.cachedAt >= CACHE_TTL_MS)
      preloadImage(url, { revalidate: true })
    return cached.blobUrl
  }
  preloadImage(url)
  return url
}

function invalidateImageCacheLocal(pathOrUrl?: string | null) {
  if (!pathOrUrl)
    return
  const normalizedTarget = normalizeImageKey(pathOrUrl)
  if (!normalizedTarget)
    return

  for (const [key, pending] of Array.from(pendingCommits.entries())) {
    if (key === pathOrUrl || normalizeImageKey(extractConsoleImagePath(key)) === normalizedTarget) {
      if (!rawBlobUrlCache.has(key))
        pendingAdditions -= 1
      pendingCommits.delete(key)
      URL.revokeObjectURL(pending.entry.blobUrl)
    }
  }
  if (pendingCommits.size === 0)
    cancelScheduledCommitFlush()

  for (const key of Array.from(inFlight.keys())) {
    if (key === pathOrUrl || normalizeImageKey(extractConsoleImagePath(key)) === normalizedTarget)
      inFlight.delete(key)
  }
  for (const key of Array.from(failedUrls.keys())) {
    if (key === pathOrUrl || normalizeImageKey(extractConsoleImagePath(key)) === normalizedTarget)
      failedUrls.delete(key)
  }
  pathGenerations.set(normalizedTarget, getPathGeneration(normalizedTarget) + 1)
  for (const [key, entry] of Array.from(rawBlobUrlCache.entries())) {
    if (key === pathOrUrl || normalizeImageKey(extractConsoleImagePath(key)) === normalizedTarget) {
      blobUrlCache.delete(key)
      URL.revokeObjectURL(entry.blobUrl)
    }
  }
}

export function invalidateImageCache(pathOrUrl?: string | null) {
  if (!pathOrUrl)
    return
  invalidateImageCacheLocal(pathOrUrl)
  try {
    getBroadcastChannel()?.postMessage({ type: 'invalidate', path: pathOrUrl })
  }
  catch {
    // Ignore broadcast failures on closed/unsupported channels.
  }
}

function clearImageCacheLocal() {
  clearGeneration += 1
  cancelScheduledCommitFlush()
  for (const pending of pendingCommits.values())
    URL.revokeObjectURL(pending.entry.blobUrl)
  pendingCommits.clear()
  pendingAdditions = 0
  for (const entry of rawBlobUrlCache.values())
    URL.revokeObjectURL(entry.blobUrl)
  blobUrlCache.clear()
  inFlight.clear()
  failedUrls.clear()
  pathGenerations.clear()
}

export function clearImageCache() {
  clearImageCacheLocal()
  try {
    getBroadcastChannel()?.postMessage({ type: 'clear' })
  }
  catch {
    // Ignore broadcast failures on closed/unsupported channels.
  }
}
