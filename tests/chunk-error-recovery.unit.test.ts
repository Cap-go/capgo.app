import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  CHUNK_FAILED_TOAST_KEY,
  CHUNK_RELOAD_COOLDOWN_MS,
  CHUNK_RELOAD_TIMESTAMP_KEY,
  CHUNK_RELOAD_TOAST_KEY,
  createChunkErrorRecovery,
  createToasterMountWaiter,
  showToastSafely,
} from '../src/services/chunkErrorRecovery'

const CHUNK_ERROR = 'Failed to fetch dynamically imported module: https://console.capgo.app/assets/settings-BrJDYl1d.js'

function memoryStorage(initial: Record<string, string> = {}) {
  const values = new Map(Object.entries(initial))
  return {
    values,
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => { values.set(key, value) },
    removeItem: (key: string) => { values.delete(key) },
  }
}

function setup({
  now = 1_000_000,
  mounted = true,
  storage = memoryStorage(),
  locationHref = (): string => 'https://console.capgo.app/dashboard',
}: {
  now?: number
  mounted?: boolean
  storage?: ReturnType<typeof memoryStorage>
  locationHref?: () => string
} = {}) {
  const deps = {
    storage: () => storage,
    now: () => now,
    locationHref,
    assign: vi.fn(),
    reload: vi.fn(),
    isDocumentNavigationPending: () => false,
    isAppMounted: () => mounted,
    notifyRepeatedFailure: vi.fn(),
    leaveBrokenPage: vi.fn(),
    warn: vi.fn(),
  }
  return { deps, storage, recovery: createChunkErrorRecovery(deps) }
}

describe('chunk error recovery', () => {
  it('reloads instead of assigning when the recovery target matches the document except for the hash', () => {
    const { deps, recovery } = setup({
      locationHref: () => 'https://console.capgo.app/settings/account#section',
    })
    recovery.setPendingNavigationTarget('/settings/account#section')

    recovery.handleChunkError(CHUNK_ERROR)

    expect(deps.reload).toHaveBeenCalledTimes(1)
    expect(deps.assign).not.toHaveBeenCalled()
  })

  it('reloads into the route being navigated to when the preload error carries no target', () => {
    const { deps, recovery, storage } = setup()
    recovery.setPendingNavigationTarget('/settings/account')

    // vite:preloadError only knows the failing chunk, not the route.
    recovery.handleChunkError(CHUNK_ERROR)

    expect(deps.assign).toHaveBeenCalledWith('/settings/account')
    expect(deps.reload).not.toHaveBeenCalled()
    expect(storage.values.get(CHUNK_RELOAD_TIMESTAMP_KEY)).toBe('1000000')
    expect(storage.values.get(CHUNK_RELOAD_TOAST_KEY)).toBe('true')
  })

  it('prefers the explicit router target and reloads in place when no navigation is pending', () => {
    const first = setup()
    first.recovery.setPendingNavigationTarget('/settings/account')
    first.recovery.handleChunkError(CHUNK_ERROR, '/settings/organization')
    expect(first.deps.assign).toHaveBeenCalledWith('/settings/organization')

    const second = setup()
    second.recovery.setPendingNavigationTarget('/settings/account')
    second.recovery.setPendingNavigationTarget(undefined)
    second.recovery.handleChunkError(CHUNK_ERROR)
    expect(second.deps.assign).not.toHaveBeenCalled()
    expect(second.deps.reload).toHaveBeenCalledTimes(1)
  })

  it('starts one navigation per page even when the same failure is reported twice', () => {
    const { deps, recovery } = setup()
    recovery.setPendingNavigationTarget('/settings/account')

    recovery.handleChunkError(CHUNK_ERROR)
    recovery.handleChunkError(CHUNK_ERROR, '/settings/account')

    expect(deps.assign).toHaveBeenCalledTimes(1)
    expect(deps.notifyRepeatedFailure).not.toHaveBeenCalled()
  })

  it('tells the user to clear cached files when the chunk fails again inside the cooldown', () => {
    const now = 2_000_000
    const storage = memoryStorage({ [CHUNK_RELOAD_TIMESTAMP_KEY]: String(now - 5_000) })
    const { deps, recovery } = setup({ now, storage })
    recovery.setPendingNavigationTarget('/settings/account')

    recovery.handleChunkError(CHUNK_ERROR)

    expect(deps.notifyRepeatedFailure).toHaveBeenCalledWith(CHUNK_ERROR)
    expect(deps.assign).not.toHaveBeenCalled()
    expect(deps.reload).not.toHaveBeenCalled()
  })

  it('reloads again once the cooldown has passed', () => {
    const now = 2_000_000
    const storage = memoryStorage({ [CHUNK_RELOAD_TIMESTAMP_KEY]: String(now - CHUNK_RELOAD_COOLDOWN_MS - 1) })
    const { deps, recovery } = setup({ now, storage })
    recovery.setPendingNavigationTarget('/settings/account')

    recovery.handleChunkError(CHUNK_ERROR)

    expect(deps.assign).toHaveBeenCalledWith('/settings/account')
    expect(deps.notifyRepeatedFailure).not.toHaveBeenCalled()
  })

  it('leaves a page that cannot render and shows the toast once on the next mounted page', () => {
    const now = 3_000_000
    const storage = memoryStorage({ [CHUNK_RELOAD_TIMESTAMP_KEY]: String(now - 2_000), [CHUNK_RELOAD_TOAST_KEY]: 'true' })
    const broken = setup({ now, mounted: false, storage })

    broken.recovery.handleChunkError(CHUNK_ERROR, '/settings/account')

    expect(broken.deps.leaveBrokenPage).toHaveBeenCalledTimes(1)
    expect(broken.deps.notifyRepeatedFailure).not.toHaveBeenCalled()
    expect(storage.values.has(CHUNK_RELOAD_TOAST_KEY)).toBe(false)

    const next = setup({ now: now + 1_000, storage })
    expect(next.recovery.consumeFailedToastPending()).toBe(true)
    expect(next.recovery.consumeFailedToastPending()).toBe(false)
  })

  it('does not bounce between pages when the page it went back to is broken too', () => {
    const now = 4_000_000
    const storage = memoryStorage({ [CHUNK_RELOAD_TIMESTAMP_KEY]: String(now - 2_000), [CHUNK_FAILED_TOAST_KEY]: String(now - 1_000) })
    const { deps, recovery } = setup({ now, mounted: false, storage })

    recovery.handleChunkError(CHUNK_ERROR)

    expect(deps.leaveBrokenPage).not.toHaveBeenCalled()
    expect(deps.assign).not.toHaveBeenCalled()
    expect(deps.reload).not.toHaveBeenCalled()
  })

  it('ignores a stale failed toast flag left from an earlier session', () => {
    const now = 5_000_000
    const storage = memoryStorage({ [CHUNK_FAILED_TOAST_KEY]: String(now - CHUNK_RELOAD_COOLDOWN_MS - 1) })
    const { recovery } = setup({ now, storage })

    expect(recovery.consumeFailedToastPending()).toBe(false)
    expect(storage.values.has(CHUNK_FAILED_TOAST_KEY)).toBe(false)
  })

  it('does nothing while a document navigation is already under way', () => {
    const { deps, recovery } = setup()
    const pending = createChunkErrorRecovery({ ...deps, isDocumentNavigationPending: () => true })
    recovery.setPendingNavigationTarget('/settings/account')

    pending.handleChunkError(CHUNK_ERROR, '/settings/account')

    expect(deps.assign).not.toHaveBeenCalled()
    expect(deps.reload).not.toHaveBeenCalled()
  })
})

describe('chunk error recovery across navigations and page restores', () => {
  it('keeps the newer target when an older cancelled navigation settles later', () => {
    const { deps, recovery } = setup()
    const older = { fullPath: '/settings/account' }
    const newer = { fullPath: '/settings/organization' }
    recovery.setPendingNavigationTarget(older.fullPath, older)
    recovery.setPendingNavigationTarget(newer.fullPath, newer)

    // The cancelled older navigation settles after the newer one started.
    recovery.clearPendingNavigationTarget(older)
    recovery.handleChunkError(CHUNK_ERROR)

    expect(deps.assign).toHaveBeenCalledWith('/settings/organization')
  })

  it('keeps the newer target when both navigations go to the same path', () => {
    const { deps, recovery } = setup()
    const older = { fullPath: '/settings/account' }
    const newer = { fullPath: '/settings/account' }
    recovery.setPendingNavigationTarget(older.fullPath, older)
    recovery.setPendingNavigationTarget(newer.fullPath, newer)

    recovery.clearPendingNavigationTarget(older)
    recovery.handleChunkError(CHUNK_ERROR)

    expect(deps.assign).toHaveBeenCalledWith('/settings/account')
    expect(deps.reload).not.toHaveBeenCalled()
  })

  it('clears the target once its own navigation settles', () => {
    const { deps, recovery } = setup()
    const navigation = { fullPath: '/settings/account' }
    recovery.setPendingNavigationTarget(navigation.fullPath, navigation)
    recovery.clearPendingNavigationTarget(navigation)

    recovery.handleChunkError(CHUNK_ERROR)

    expect(deps.assign).not.toHaveBeenCalled()
    expect(deps.reload).toHaveBeenCalledTimes(1)
  })

  it('forgets the target of a failed navigation so a later untargeted chunk error reloads in place', () => {
    const { deps, recovery } = setup()
    const failed = {}
    recovery.setPendingNavigationTarget('/settings/organization', failed)

    // router.onError clears the failed navigation's target (afterEach does not run).
    recovery.clearPendingNavigationTarget(failed)
    recovery.handleChunkError(CHUNK_ERROR)

    expect(deps.assign).not.toHaveBeenCalled()
    expect(deps.reload).toHaveBeenCalledTimes(1)
  })

  it('keeps a newer navigation target when an older failed navigation is cleared', () => {
    const { deps, recovery } = setup()
    const failed = {}
    const newer = {}
    recovery.setPendingNavigationTarget('/settings/organization', failed)
    recovery.setPendingNavigationTarget('/apps', newer)

    recovery.clearPendingNavigationTarget(failed)
    recovery.handleChunkError(CHUNK_ERROR)

    expect(deps.assign).toHaveBeenCalledWith('/apps')
  })

  it('recovers again after the page is restored from the back/forward cache', () => {
    let now = 6_000_000
    const storage = memoryStorage()
    const deps = {
      storage: () => storage,
      now: () => now,
      assign: vi.fn(),
      reload: vi.fn(),
      isDocumentNavigationPending: () => false,
      isAppMounted: () => true,
      notifyRepeatedFailure: vi.fn(),
      leaveBrokenPage: vi.fn(),
      warn: vi.fn(),
    }
    const recovery = createChunkErrorRecovery(deps)
    recovery.setPendingNavigationTarget('/settings/account')
    recovery.handleChunkError(CHUNK_ERROR)
    expect(deps.assign).toHaveBeenCalledTimes(1)

    // Restored from bfcache inside the cooldown: the repeat failure must reach the user.
    now += 5_000
    recovery.resetAfterPageRestore()
    recovery.handleChunkError(CHUNK_ERROR)
    expect(deps.notifyRepeatedFailure).toHaveBeenCalledWith(CHUNK_ERROR)
  })

  it('drops the target of the navigation left behind when the page is restored', () => {
    const { deps, recovery } = setup()
    recovery.setPendingNavigationTarget('/settings/account', { fullPath: '/settings/account' })

    recovery.resetAfterPageRestore()
    recovery.handleChunkError(CHUNK_ERROR)

    expect(deps.assign).not.toHaveBeenCalled()
    expect(deps.reload).toHaveBeenCalledTimes(1)
  })
})

describe('chunk error recovery without site storage', () => {
  function blockedStorage() {
    return {
      getItem: () => null,
      setItem: () => { throw new Error('SecurityError: storage is disabled') },
      removeItem: () => {},
    }
  }

  it('never navigates when the cooldown timestamp cannot be stored', () => {
    const storage = blockedStorage()
    const { deps, recovery } = setup({ storage: storage as unknown as ReturnType<typeof memoryStorage> })
    recovery.setPendingNavigationTarget('/settings/account', { fullPath: '/settings/account' })

    recovery.handleChunkError(CHUNK_ERROR)

    expect(deps.assign).not.toHaveBeenCalled()
    expect(deps.reload).not.toHaveBeenCalled()
    expect(deps.notifyRepeatedFailure).toHaveBeenCalledWith(CHUNK_ERROR)
  })

  it('never navigates when a write is silently dropped', () => {
    const storage = { getItem: () => null, setItem: () => {}, removeItem: () => {} }
    const { deps, recovery } = setup({ mounted: false, storage: storage as unknown as ReturnType<typeof memoryStorage> })

    recovery.handleChunkError(CHUNK_ERROR, '/settings/account')

    expect(deps.assign).not.toHaveBeenCalled()
    expect(deps.reload).not.toHaveBeenCalled()
    expect(deps.notifyRepeatedFailure).not.toHaveBeenCalled()
  })
})

describe('chunk load toast with a broken toast chunk', () => {
  it('resolves and only warns when the toast chunk fails to load', async () => {
    const warn = vi.fn()

    await expect(showToastSafely(() => Promise.reject(new Error(CHUNK_ERROR)), warn)).resolves.toBeUndefined()

    expect(warn).toHaveBeenCalledTimes(1)
  })

  it('does not feed a failed toast import back into recovery', async () => {
    const storage = memoryStorage({ [CHUNK_RELOAD_TIMESTAMP_KEY]: String(1_000_000 - 1_000) })
    const loadToast = vi.fn(() => Promise.reject(new Error(CHUNK_ERROR)))
    const assign = vi.fn()
    const reload = vi.fn()
    let recovery: ReturnType<typeof createChunkErrorRecovery>
    const notifyRepeatedFailure = vi.fn(() => {
      void recovery.showToastSafely(loadToast)
    })
    recovery = createChunkErrorRecovery({
      storage: () => storage,
      now: () => 1_000_000,
      assign,
      reload,
      isDocumentNavigationPending: () => false,
      isAppMounted: () => true,
      notifyRepeatedFailure,
      leaveBrokenPage: vi.fn(),
      warn: vi.fn(),
    })

    recovery.handleChunkError(CHUNK_ERROR)
    for (let i = 0; i < 5; i++)
      await Promise.resolve()

    expect(notifyRepeatedFailure).toHaveBeenCalledTimes(1)
    expect(loadToast).toHaveBeenCalledTimes(1)
    expect(assign).not.toHaveBeenCalled()
    expect(reload).not.toHaveBeenCalled()
  })

  it('ignores vite:preloadError from the toast chunk while the toast import is in flight', async () => {
    const storage = memoryStorage({ [CHUNK_RELOAD_TIMESTAMP_KEY]: String(1_000_000 - 1_000) })
    let rejectToast!: (error: Error) => void
    const loadToast = vi.fn(() => new Promise<void>((_, reject) => {
      rejectToast = reject
    }))
    const assign = vi.fn()
    const reload = vi.fn()
    let recovery: ReturnType<typeof createChunkErrorRecovery>
    const notifyRepeatedFailure = vi.fn(() => {
      void recovery.showToastSafely(loadToast)
    })
    recovery = createChunkErrorRecovery({
      storage: () => storage,
      now: () => 1_000_000,
      assign,
      reload,
      isDocumentNavigationPending: () => false,
      isAppMounted: () => true,
      notifyRepeatedFailure,
      leaveBrokenPage: vi.fn(),
      warn: vi.fn(),
    })

    recovery.handleChunkError(CHUNK_ERROR)
    await Promise.resolve()

    // Vite dispatches vite:preloadError before the dynamic import promise rejects.
    recovery.handleChunkError(CHUNK_ERROR)
    expect(loadToast).toHaveBeenCalledTimes(1)
    expect(notifyRepeatedFailure).toHaveBeenCalledTimes(1)
    expect(assign).not.toHaveBeenCalled()
    expect(reload).not.toHaveBeenCalled()

    rejectToast(new Error(CHUNK_ERROR))
  })
})

describe('chunk error recovery review follow-ups', () => {
  it('recovers a route chunk error reported while the toast import is in flight once the toast loads', async () => {
    const { deps, recovery } = setup({ mounted: true })
    let resolveToast!: () => void
    const toast = recovery.showToastSafely(() => new Promise<void>((resolve) => {
      resolveToast = resolve
    }))

    recovery.handleChunkError(CHUNK_ERROR, '/settings/account')
    expect(deps.assign).not.toHaveBeenCalled()

    resolveToast()
    await toast

    expect(deps.assign).toHaveBeenCalledWith('/settings/account')
  })

  it('drops chunk errors reported while the toast import is in flight when the toast chunk fails', async () => {
    const { deps, recovery } = setup({ mounted: true })
    let rejectToast!: (error: Error) => void
    const toast = recovery.showToastSafely(() => new Promise<void>((_, reject) => {
      rejectToast = reject
    }))

    recovery.handleChunkError(CHUNK_ERROR, '/settings/account')
    rejectToast(new Error(CHUNK_ERROR))
    await toast

    expect(deps.assign).not.toHaveBeenCalled()
    expect(deps.reload).not.toHaveBeenCalled()
  })

  it('keeps recovery active after a toast fails with an error that is not a chunk load error', async () => {
    const { deps, recovery } = setup({ mounted: true })

    await recovery.showToastSafely(() => Promise.reject(new Error('toast render crashed')))
    recovery.handleChunkError(CHUNK_ERROR, '/settings/account')

    expect(deps.assign).toHaveBeenCalledWith('/settings/account')
  })

  it('suppresses recovery after the toast chunk itself fails to load', async () => {
    const { deps, recovery } = setup({ mounted: true })

    await recovery.showToastSafely(() => Promise.reject(new Error(CHUNK_ERROR)))
    recovery.handleChunkError(CHUNK_ERROR, '/settings/account')

    expect(deps.assign).not.toHaveBeenCalled()
    expect(deps.reload).not.toHaveBeenCalled()
  })

  it('stays on the page when the fallback marker cannot be stored', () => {
    const base = memoryStorage({
      [CHUNK_RELOAD_TIMESTAMP_KEY]: String(1_000_000 - 1_000),
      [CHUNK_RELOAD_TOAST_KEY]: 'true',
    })
    const storage = {
      ...base,
      setItem: (key: string, value: string) => {
        if (key === CHUNK_FAILED_TOAST_KEY)
          throw new Error('QuotaExceededError')
        base.setItem(key, value)
      },
    }
    const { deps } = setup({ mounted: false, storage })
    const recovery = createChunkErrorRecovery(deps)

    recovery.handleChunkError(CHUNK_ERROR, '/settings/account')

    expect(deps.leaveBrokenPage).not.toHaveBeenCalled()
    expect(storage.values.get(CHUNK_RELOAD_TOAST_KEY)).toBe('true')
    expect(storage.values.has(CHUNK_FAILED_TOAST_KEY)).toBe(false)
  })

  it('replays a deferred targetless chunk error to the navigation target captured when it was queued', async () => {
    const { deps, recovery } = setup({ mounted: true })
    const owner = {}
    recovery.setPendingNavigationTarget('/settings/account', owner)
    let resolveToast!: () => void
    const toast = recovery.showToastSafely(() => new Promise<void>((resolve) => {
      resolveToast = resolve
    }))

    recovery.handleChunkError(CHUNK_ERROR)
    recovery.clearPendingNavigationTarget(owner)
    resolveToast()
    await toast

    expect(deps.assign).toHaveBeenCalledWith('/settings/account')
    expect(deps.reload).not.toHaveBeenCalled()
  })

  it('lets the toast chunk latch expire after the reload cooldown', async () => {
    let now = 1_000_000
    const storage = memoryStorage({ [CHUNK_RELOAD_TIMESTAMP_KEY]: String(now - 1_000) })
    const deps = {
      storage: () => storage,
      now: () => now,
      locationHref: () => 'https://console.capgo.app/dashboard',
      assign: vi.fn(),
      reload: vi.fn(),
      isDocumentNavigationPending: () => false,
      isAppMounted: () => true,
      notifyRepeatedFailure: vi.fn(),
      leaveBrokenPage: vi.fn(),
      warn: vi.fn(),
    }
    const recovery = createChunkErrorRecovery(deps)
    await recovery.showToastSafely(() => Promise.reject(new Error(CHUNK_ERROR)))

    // Inside the window a re-entrant toast error neither notifies nor starts a second toast import.
    const loadToast = vi.fn(() => Promise.resolve())
    recovery.handleChunkError(CHUNK_ERROR)
    await recovery.showToastSafely(loadToast)
    expect(deps.notifyRepeatedFailure).not.toHaveBeenCalled()
    expect(loadToast).not.toHaveBeenCalled()

    now += CHUNK_RELOAD_COOLDOWN_MS
    recovery.handleChunkError(CHUNK_ERROR, '/settings/account')
    expect(deps.assign).toHaveBeenCalledWith('/settings/account')
  })
})

describe('toaster mount waiter', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  function setupWaiter({
    mounted = false,
    navigationPending = false,
  }: {
    mounted?: boolean
    navigationPending?: boolean
  } = {}) {
    let toasterMounted = mounted
    let documentNavigationPending = navigationPending
    const emit = vi.fn()
    const waiter = createToasterMountWaiter({
      isToasterMounted: () => toasterMounted,
      isDocumentNavigationPending: () => documentNavigationPending,
      schedule: (fn, ms) => setTimeout(fn, ms),
      cancelSchedule: id => clearTimeout(id),
    })
    return {
      emit,
      waiter,
      mountToaster() {
        toasterMounted = true
      },
      setNavigationPending(pending: boolean) {
        documentNavigationPending = pending
      },
    }
  }

  it('does not emit at 10s while unmounted and emits once when Toaster mounts after 15s+', async () => {
    vi.useFakeTimers()
    const { emit, waiter, mountToaster } = setupWaiter({ mounted: false })

    waiter.queueUntilToasterReady('chunk-load-failed', emit)
    expect(emit).not.toHaveBeenCalled()

    await vi.advanceTimersByTimeAsync(10_000)
    expect(emit).not.toHaveBeenCalled()
    expect(waiter.isPolling()).toBe(true)

    await vi.advanceTimersByTimeAsync(5_500)
    expect(emit).not.toHaveBeenCalled()

    mountToaster()
    await vi.advanceTimersByTimeAsync(100)
    expect(emit).toHaveBeenCalledTimes(1)
    expect(waiter.isPolling()).toBe(false)
    expect(waiter.pendingCount()).toBe(0)
  })

  it('cancels pending emission without emitting when document navigation becomes pending', async () => {
    vi.useFakeTimers()
    const { emit, waiter, setNavigationPending } = setupWaiter({ mounted: false })

    waiter.queueUntilToasterReady('chunk-load-failed', emit)
    await vi.advanceTimersByTimeAsync(500)
    expect(emit).not.toHaveBeenCalled()

    setNavigationPending(true)
    await vi.advanceTimersByTimeAsync(100)

    expect(emit).not.toHaveBeenCalled()
    expect(waiter.isPolling()).toBe(false)
    expect(waiter.pendingCount()).toBe(0)
  })

  it('coalesces repeated queue calls for the same key into one emission on mount', async () => {
    vi.useFakeTimers()
    const first = vi.fn()
    const second = vi.fn()
    const { waiter, mountToaster } = setupWaiter({ mounted: false })

    waiter.queueUntilToasterReady('chunk-load-failed', first)
    waiter.queueUntilToasterReady('chunk-load-failed', second)
    mountToaster()
    await vi.advanceTimersByTimeAsync(100)

    expect(first).not.toHaveBeenCalled()
    expect(second).toHaveBeenCalledTimes(1)
  })

  it('never emits on a timer alone without toaster mount (guards against deadline fallback)', async () => {
    vi.useFakeTimers()
    const { emit, waiter, mountToaster } = setupWaiter({ mounted: false })

    waiter.queueUntilToasterReady('chunk-load-failed', emit)
    await vi.advanceTimersByTimeAsync(60_000)
    expect(emit).not.toHaveBeenCalled()

    mountToaster()
    await vi.advanceTimersByTimeAsync(100)
    expect(emit).toHaveBeenCalledTimes(1)
  })

  it('emits immediately when Toaster is already mounted', async () => {
    const { emit, waiter } = setupWaiter({ mounted: true })
    waiter.queueUntilToasterReady('chunk-load-failed', emit)
    await Promise.resolve()
    expect(emit).toHaveBeenCalledTimes(1)
    expect(waiter.isPolling()).toBe(false)
  })
})
