export interface DeferredPromise<T> {
  promise: Promise<T>
  resolve: (value: T | PromiseLike<T>) => void
  reject: (reason?: unknown) => void
}

export interface ResettableDeferred<T> {
  readonly state: 'pending' | 'resolved' | 'rejected'
  awaitCurrent: () => Promise<T>
  reset: () => void
  resetIfRejected: () => void
  resolve: (value: T | PromiseLike<T>) => void
  reject: (reason?: unknown) => void
}

export function createDeferredPromise<T>(): DeferredPromise<T> {
  let resolve!: DeferredPromise<T>['resolve']
  let reject!: DeferredPromise<T>['reject']

  const promise = new Promise<T>((promiseResolve, promiseReject) => {
    resolve = promiseResolve
    reject = promiseReject
  })

  return {
    promise,
    resolve,
    reject,
  }
}

export function createResettableDeferred<T>(): ResettableDeferred<T> {
  let current = createDeferredPromise<T>()
  let state: 'pending' | 'resolved' | 'rejected' = 'pending'
  let pendingWaiters: Array<DeferredPromise<T>> = []

  const drainWaiters = (settle: (waiter: DeferredPromise<T>) => void) => {
    const waiters = pendingWaiters
    pendingWaiters = []
    for (const waiter of waiters)
      settle(waiter)
  }

  return {
    get state() {
      return state
    },
    awaitCurrent: () => current.promise,
    reset: () => {
      if (state === 'pending')
        pendingWaiters.push(current)
      current = createDeferredPromise<T>()
      state = 'pending'
    },
    resetIfRejected: () => {
      if (state !== 'rejected')
        return
      current = createDeferredPromise<T>()
      state = 'pending'
    },
    resolve: (value: T | PromiseLike<T>) => {
      if (state === 'pending') {
        state = 'resolved'
        current.resolve(value)
      }
      drainWaiters(waiter => waiter.resolve(value))
    },
    reject: (reason?: unknown) => {
      if (state === 'pending') {
        state = 'rejected'
        current.promise.catch(() => {})
        current.reject(reason)
      }
      drainWaiters((waiter) => {
        waiter.promise.catch(() => {})
        waiter.reject(reason)
      })
    },
  }
}

export async function mapWithConcurrency<T, R>(
  items: readonly T[],
  concurrency: number,
  mapper: (item: T, index: number) => Promise<R>,
  signal?: AbortSignal,
): Promise<Array<R | undefined>> {
  const results: Array<R | undefined> = Array.from({ length: items.length })
  if (items.length === 0 || signal?.aborted)
    return results

  const workerCount = Math.max(1, Math.min(Math.trunc(concurrency), items.length))
  let nextIndex = 0

  const runWorker = async () => {
    while (nextIndex < items.length) {
      if (signal?.aborted)
        return
      const currentIndex = nextIndex++
      results[currentIndex] = await mapper(items[currentIndex], currentIndex)
    }
  }

  await Promise.all(Array.from({ length: workerCount }, () => runWorker()))
  return results
}
