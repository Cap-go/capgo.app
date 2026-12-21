// Recovery for lazy chunks that fail to load (stale chunks after a deploy, or a
// chunk URL the browser has cached broken). One automatic reload per cooldown
// window; a repeat failure inside the window tells the user how to recover
// instead of dropping the navigation without a word.

import { getErrorMessage, isStaleAssetErrorMessage } from './staleAssetErrors'

export const CHUNK_RELOAD_TIMESTAMP_KEY = 'capgo_chunk_reload_timestamp'
export const CHUNK_RELOAD_TOAST_KEY = 'capgo_chunk_reload_toast'
export const CHUNK_FAILED_TOAST_KEY = 'capgo_chunk_failed_toast'
export const CHUNK_RELOAD_COOLDOWN_MS = 30_000

type ChunkRecoveryStorage = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>

export interface ChunkErrorRecoveryDeps {
  storage: () => ChunkRecoveryStorage
  now: () => number
  /** Full page load of the route the user asked for. */
  assign: (path: string) => void
  /** Reload of the URL the browser is on. */
  reload: () => void
  isDocumentNavigationPending: () => boolean
  /** False until the app is mounted: a toast cannot render before that. */
  isAppMounted: () => boolean
  /** Shown when a chunk fails again right after the automatic reload. */
  notifyRepeatedFailure: (message: string) => void
  /**
   * The page being loaded cannot render (its own route chunk fails). Go back to
   * a page that loaded, where the stored failure toast is shown after mount.
   */
  leaveBrokenPage: () => void
  /** Current document URL; used to avoid same-document assign when only the hash differs. */
  locationHref?: () => string
  warn?: (...args: unknown[]) => void
}

export interface ChunkErrorRecovery {
  /**
   * Remember the route being navigated to, so a chunk error can land there.
   * `owner` identifies the navigation (the router passes its `to` object).
   */
  setPendingNavigationTarget: (path: string | undefined, owner?: object) => void
  /** Forget the target once its navigation settled, unless a newer navigation replaced it. */
  clearPendingNavigationTarget: (owner: object) => void
  /**
   * The browser restored this document from the back/forward cache: the
   * navigation it started earlier is gone, so recovery may run again.
   */
  resetAfterPageRestore: () => void
  handleChunkError: (message: string, targetPath?: string) => void
  hasReloadToastPending: () => boolean
  clearReloadToastPending: () => void
  /** True once after a page was left because its chunk kept failing; clears the flag. */
  consumeFailedToastPending: () => boolean
  /**
   * Shows a toast that loads vue-sonner. While the import runs, chunk errors are
   * held back so vite:preloadError from the toast chunk cannot re-enter recovery;
   * once the import settles they are replayed unless the toast chunk itself failed.
   * After the toast chunk itself fails to load, recovery stays suppressed for the
   * reload cooldown window (or until resetAfterPageRestore). Any other toast failure leaves recovery untouched.
   */
  showToastSafely: (show: () => Promise<void>) => Promise<void>
}

export function createChunkErrorRecovery(deps: ChunkErrorRecoveryDeps): ChunkErrorRecovery {
  const warn = deps.warn ?? ((...args: unknown[]) => console.warn(...args))
  let pendingNavigationTarget: string | undefined
  // Compared by identity: two navigations to the same path are still distinct.
  let pendingNavigationOwner: object | undefined
  // One navigation per page lifetime: the error that started it is often
  // reported again (preload event, then router.onError) while the page unloads.
  let navigationStarted = false
  let toastChunkLoadInFlight = false
  let toastChunkRecoverySuppressed = false
  // When the toast chunk latch was set. The latch only has to outlive the
  // re-entry loop, which the reload cooldown already bounds.
  let toastChunkSuppressedAt = 0
  // Chunk errors reported while the toast import runs. They cannot be told apart
  // from the toast chunk yet, so they wait for the import to settle and are
  // replayed unless they match the toast chunk failure.
  let deferredChunkErrors: { message: string, targetPath?: string }[] = []

  const locationHref = deps.locationHref ?? (() => (typeof window !== 'undefined' ? window.location.href : ''))

  function isSameDocumentUrl(target: string): boolean {
    const href = locationHref()
    if (!href || !target)
      return false
    try {
      const current = new URL(href)
      const next = new URL(target, href)
      return current.origin === next.origin
        && current.pathname === next.pathname
        && current.search === next.search
    }
    catch {
      return false
    }
  }

  function navigateToRecoveryTarget(target: string | undefined) {
    if (!target) {
      deps.reload()
      return
    }
    if (isSameDocumentUrl(target))
      deps.reload()
    else
      deps.assign(target)
  }

  function read(key: string): string | null {
    try {
      return deps.storage().getItem(key)
    }
    catch {
      return null
    }
  }

  /** True only when the value can be read back, so callers can rely on it. */
  function write(key: string, value: string): boolean {
    try {
      deps.storage().setItem(key, value)
      return deps.storage().getItem(key) === value
    }
    catch {
      return false
    }
  }

  function lastReloadAt(): number | null {
    const stored = read(CHUNK_RELOAD_TIMESTAMP_KEY)
    if (!stored)
      return null
    const timestamp = Number.parseInt(stored, 10)
    return Number.isFinite(timestamp) ? timestamp : null
  }

  function remove(key: string) {
    try {
      deps.storage().removeItem(key)
    }
    catch {
      // Ignore storage access failures during cleanup.
    }
  }

  // The failed toast flag holds the time the broken page was left, so a flag
  // left behind (the user went elsewhere) does not surface much later.
  function failedToastPending(): boolean {
    const stored = Number.parseInt(read(CHUNK_FAILED_TOAST_KEY) ?? '', 10)
    return Number.isFinite(stored) && deps.now() - stored < CHUNK_RELOAD_COOLDOWN_MS
  }

  // The toast chunk latch expires with the cooldown window, so a stale route
  // chunk reported later in the same document still gets recovery.
  function isToastChunkRecoverySuppressed(): boolean {
    if (!toastChunkRecoverySuppressed)
      return false
    const since = Math.max(lastReloadAt() ?? 0, toastChunkSuppressedAt)
    if (deps.now() - since < CHUNK_RELOAD_COOLDOWN_MS)
      return true
    toastChunkRecoverySuppressed = false
    toastChunkSuppressedAt = 0
    return false
  }

  function handleChunkError(message: string, targetPath?: string) {
    if (isToastChunkRecoverySuppressed())
      return
    if (toastChunkLoadInFlight) {
      // Capture the target now: the owning navigation may clear it before replay.
      deferredChunkErrors.push({ message, targetPath: targetPath || pendingNavigationTarget })
      return
    }
    if (navigationStarted || deps.isDocumentNavigationPending())
      return

    const target = targetPath || pendingNavigationTarget
    const previousReload = lastReloadAt()
    if (previousReload && deps.now() - previousReload < CHUNK_RELOAD_COOLDOWN_MS) {
      warn('Chunk load error detected again after a recent reload, skipping automatic reload.', message)
      if (deps.isAppMounted()) {
        deps.notifyRepeatedFailure(message)
        return
      }
      // Already sent back once in this window: stay rather than loop between pages.
      if (failedToastPending())
        return
      // Without the stored marker the next page cannot tell it was sent back
      // already, and would leave again inside the window. Stay instead.
      if (!write(CHUNK_FAILED_TOAST_KEY, String(deps.now()))) {
        warn('Chunk load error detected but site storage is unavailable, staying on the current page.', message)
        return
      }
      remove(CHUNK_RELOAD_TOAST_KEY)
      navigationStarted = true
      deps.leaveBrokenPage()
      return
    }

    // The stored timestamp is the only thing that stops the next document from
    // navigating again. Without it the cooldown cannot hold, so never navigate.
    if (!write(CHUNK_RELOAD_TIMESTAMP_KEY, String(deps.now()))) {
      warn('Chunk load error detected but site storage is unavailable, skipping automatic reload.', message)
      if (deps.isAppMounted())
        deps.notifyRepeatedFailure(message)
      return
    }

    warn('Chunk load error detected, reloading page...', message)
    navigationStarted = true
    write(CHUNK_RELOAD_TOAST_KEY, 'true')
    // A bare reload restores the URL the browser is still on, the page the user
    // is leaving, and silently throws the navigation away.
    navigateToRecoveryTarget(target)
  }

  async function showToastSafelyForRecovery(show: () => Promise<void>) {
    if (isToastChunkRecoverySuppressed())
      return
    toastChunkLoadInFlight = true
    const error = await captureToastError(show, warn)
    toastChunkLoadInFlight = false
    const deferred = deferredChunkErrors
    deferredChunkErrors = []
    // Only a broken toast chunk would loop back into recovery; latch on that alone.
    if (error !== undefined && isToastChunkLoadError(error)) {
      toastChunkRecoverySuppressed = true
      toastChunkSuppressedAt = deps.now()
      return
    }
    // The toast import did not fail on its chunk, so errors seen meanwhile came
    // from somewhere else (a route chunk): give them the recovery they missed.
    for (const { message, targetPath } of deferred)
      handleChunkError(message, targetPath)
  }

  return {
    setPendingNavigationTarget(path, owner) {
      pendingNavigationTarget = path || undefined
      pendingNavigationOwner = pendingNavigationTarget ? owner : undefined
    },
    clearPendingNavigationTarget(owner) {
      if (pendingNavigationOwner !== owner)
        return
      pendingNavigationTarget = undefined
      pendingNavigationOwner = undefined
    },
    resetAfterPageRestore() {
      navigationStarted = false
      toastChunkLoadInFlight = false
      toastChunkRecoverySuppressed = false
      toastChunkSuppressedAt = 0
      deferredChunkErrors = []
      // The navigation that recorded it was left behind with the page.
      pendingNavigationTarget = undefined
      pendingNavigationOwner = undefined
    },
    handleChunkError,
    hasReloadToastPending: () => read(CHUNK_RELOAD_TOAST_KEY) === 'true',
    clearReloadToastPending: () => remove(CHUNK_RELOAD_TOAST_KEY),
    consumeFailedToastPending() {
      const pending = failedToastPending()
      remove(CHUNK_FAILED_TOAST_KEY)
      return pending
    },
    showToastSafely: showToastSafelyForRecovery,
  }
}

function isToastChunkLoadError(error: unknown): boolean {
  return isStaleAssetErrorMessage(getErrorMessage(error) ?? String(error))
}

/** Runs the toast and returns what it threw, or undefined when it rendered. */
async function captureToastError(show: () => Promise<void>, warn: (...args: unknown[]) => void): Promise<unknown> {
  try {
    await show()
    return undefined
  }
  catch (error) {
    warn('Could not show the chunk load toast', error)
    return error ?? new Error('Toast failed')
  }
}

/**
 * Runs a toast that loads its own chunk (vue-sonner) and never rejects. When the
 * toast chunk itself is broken, a rejection would reach `unhandledrejection`,
 * count as another chunk error inside the cooldown and ask for the same toast
 * again, forever. A failed toast is only logged.
 */
/** @returns true when the toast rendered; false when the toast chunk failed. */
export async function runToastSafely(show: () => Promise<void>, warn: (...args: unknown[]) => void = console.warn): Promise<boolean> {
  return await captureToastError(show, warn) === undefined
}

export async function showToastSafely(show: () => Promise<void>, warn: (...args: unknown[]) => void = console.warn): Promise<void> {
  await runToastSafely(show, warn)
}

export const TOASTER_MOUNT_SELECTOR = '[data-test="toast"], section[aria-label^="Notifications"]'

export function isToasterMountedInDocument(
  query: (selector: string) => Element | null = selector => document.querySelector(selector),
): boolean {
  return Boolean(query(TOASTER_MOUNT_SELECTOR))
}

const TOASTER_POLL_MS = 100

export interface ToasterMountWaiterDeps {
  isToasterMounted: () => boolean
  isDocumentNavigationPending: () => boolean
  schedule?: (fn: () => void, delayMs: number) => ReturnType<typeof setTimeout>
  cancelSchedule?: (id: ReturnType<typeof setTimeout>) => void
}

/**
 * Holds chunk-recovery toasts until vue-sonner's Toaster is in the DOM. No time
 * limit: slow networks must not emit before Toaster subscribes. Cancels and
 * clears pending work when document navigation starts. Coalesces by key.
 */
export function createToasterMountWaiter(deps: ToasterMountWaiterDeps) {
  const schedule = deps.schedule ?? ((fn, delayMs) => setTimeout(fn, delayMs))
  const cancelSchedule = deps.cancelSchedule ?? (id => clearTimeout(id))

  let pollTimer: ReturnType<typeof setTimeout> | undefined
  const pendingEmissions = new Map<string, () => void | Promise<void>>()

  function stopPolling() {
    if (pollTimer !== undefined) {
      cancelSchedule(pollTimer)
      pollTimer = undefined
    }
  }

  function cancelPending() {
    stopPolling()
    pendingEmissions.clear()
  }

  function runPendingEmissions() {
    const emissions = [...pendingEmissions.values()]
    pendingEmissions.clear()
    for (const emit of emissions)
      void Promise.resolve(emit())
  }

  function poll() {
    pollTimer = undefined
    if (deps.isDocumentNavigationPending()) {
      cancelPending()
      return
    }
    if (deps.isToasterMounted()) {
      stopPolling()
      runPendingEmissions()
      return
    }
    pollTimer = schedule(poll, TOASTER_POLL_MS)
  }

  function ensurePolling() {
    if (pollTimer !== undefined)
      return
    pollTimer = schedule(poll, TOASTER_POLL_MS)
  }

  function queueUntilToasterReady(key: string, emit: () => void | Promise<void>) {
    if (deps.isDocumentNavigationPending())
      return
    if (deps.isToasterMounted()) {
      void Promise.resolve(emit())
      return
    }
    pendingEmissions.set(key, emit)
    ensurePolling()
  }

  return {
    queueUntilToasterReady,
    cancelPending,
    /** Test hook: whether a poll timer is active. */
    isPolling: () => pollTimer !== undefined,
    pendingCount: () => pendingEmissions.size,
  }
}
