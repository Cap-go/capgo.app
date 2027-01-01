// Runs inside workerd, bundled into the do-leak test worker (tests/do-leak-workerd.unit.test.ts).
//
// Records everything that keeps a Durable Object billed after its call returns
// (docs/durable-objects.md): open sockets, live timers, AbortSignal.timeout
// timers, and subrequests still waiting for a response. Each entry belongs to
// the object whose call created it (AsyncLocalStorage), so the test can ask one
// object what it still holds.
import { AsyncLocalStorage } from 'node:async_hooks'

export type LeakKind = 'socket' | 'timeout' | 'interval' | 'abort-signal-timeout' | 'subrequest'

export interface LeakEntry {
  kind: LeakKind
  detail: string
  stack: string
}

interface LiveEntry extends LeakEntry {
  owner: string
}

const owners = new AsyncLocalStorage<string>()
const live = new Map<number, LiveEntry>()
const opened = new Map<string, number>()
let nextId = 1

// The ledger's own frames: the wrappers, and the socket shim module.
const STACK_SKIP = /\b(?:callerStack|openEntry|trackSubrequest)\b|do-leak-sockets\.mjs|at (?:globalThis\.)?(?:setTimeout|setInterval|fetch|AbortSignal\.timeout) \(worker\.mjs/

function callerStack(): string {
  const lines = (new Error('ledger').stack ?? '').split('\n').slice(1)
  return lines.filter(line => !STACK_SKIP.test(line)).slice(0, 8).map(line => line.trim()).join('\n')
}

/** Run `fn` as `owner`: whatever it opens, directly or later in its callbacks, is attributed to it. */
export function runAs<T>(owner: string, fn: () => T): T {
  return owners.run(owner, fn)
}

export function openEntry(kind: LeakKind, detail: string): number {
  const id = nextId++
  const owner = owners.getStore() ?? 'isolate'
  live.set(id, { kind, detail, owner, stack: callerStack() })
  const openedKey = `${owner}\0${kind}`
  opened.set(openedKey, (opened.get(openedKey) ?? 0) + 1)
  return id
}

/** How many `kind` handles `owner` ever opened (proves a code path went through the ledger at all). */
export function openedCount(owner: string, kind: LeakKind): number {
  return opened.get(`${owner}\0${kind}`) ?? 0
}

export function closeEntry(id: number | undefined): void {
  if (id !== undefined)
    live.delete(id)
}

/** A new instance of `owner` starts: a reset or an eviction ended everything the last one held. */
export function forget(owner: string): void {
  for (const [id, entry] of live) {
    if (entry.owner === owner)
      live.delete(id)
  }
}

const timerSpeed = new Map<string, number>()

/** Timers `owner` starts fire `factor` times sooner, for code that waits a minute. */
export function speedUpTimers(owner: string, factor: number): void {
  timerSpeed.set(owner, factor)
}

/** What `owner` still holds right now. */
export function leaksOf(owner: string): LeakEntry[] {
  return [...live.values()]
    .filter(entry => entry.owner === owner)
    .map(({ kind, detail, stack }) => ({ kind, detail, stack }))
}

/** The same response, whose body keeps entry `id` open until it is read to the end, fails or is canceled. */
function trackBody(response: Response, id: number): Response {
  if (!response.body) {
    closeEntry(id)
    return response
  }
  const reader = response.body.getReader()
  const body = new ReadableStream<Uint8Array>({
    async pull(controller) {
      try {
        const { done, value } = await reader.read()
        if (done) {
          closeEntry(id)
          controller.close()
          return
        }
        controller.enqueue(value)
      }
      catch (error) {
        closeEntry(id)
        controller.error(error)
      }
    },
    cancel(reason) {
      closeEntry(id)
      return reader.cancel(reason)
    },
  })
  return new Response(body, { status: response.status, statusText: response.statusText, headers: response.headers })
}

/**
 * Count a call as an open subrequest until it fails, or until the body of the
 * Response it returns is fully read or canceled: an unread body keeps the
 * connection, and the object, waiting.
 */
export function trackSubrequest<T>(detail: string, call: () => Promise<T>): Promise<T> {
  const id = openEntry('subrequest', detail)
  return call().then(
    value => (value instanceof Response ? trackBody(value, id) : (closeEntry(id), value)) as T,
    (error: unknown) => {
      closeEntry(id)
      throw error
    },
  )
}

type TimerHandler = (...args: unknown[]) => void

function installTimers() {
  const realSetTimeout = globalThis.setTimeout
  const realClearTimeout = globalThis.clearTimeout
  const realSetInterval = globalThis.setInterval
  const realClearInterval = globalThis.clearInterval
  const timeouts = new Map<unknown, number>()
  const intervals = new Map<unknown, number>()

  // A timer handle is a number or a Timeout object, depending on the runtime flags.
  const key = (handle: unknown) => handle

  globalThis.setTimeout = ((handler: TimerHandler, ms?: number, ...args: unknown[]) => {
    const id = openEntry('timeout', `setTimeout(${ms ?? 0} ms)`)
    const handle = realSetTimeout((...callArgs: unknown[]) => {
      closeEntry(id)
      timeouts.delete(key(handle))
      if (typeof handler === 'function')
        handler(...callArgs)
    }, (ms ?? 0) / (timerSpeed.get(owners.getStore() ?? '') ?? 1), ...args)
    timeouts.set(key(handle), id)
    return handle
  }) as typeof setTimeout

  globalThis.clearTimeout = ((handle?: unknown) => {
    closeEntry(timeouts.get(key(handle)))
    timeouts.delete(key(handle))
    realClearTimeout(handle as Parameters<typeof clearTimeout>[0])
  }) as typeof clearTimeout

  globalThis.setInterval = ((handler: TimerHandler, ms?: number, ...args: unknown[]) => {
    const id = openEntry('interval', `setInterval(${ms ?? 0} ms)`)
    const handle = realSetInterval((...callArgs: unknown[]) => {
      if (typeof handler === 'function')
        handler(...callArgs)
    }, ms, ...args)
    intervals.set(key(handle), id)
    return handle
  }) as typeof setInterval

  globalThis.clearInterval = ((handle?: unknown) => {
    closeEntry(intervals.get(key(handle)))
    intervals.delete(key(handle))
    realClearInterval(handle as Parameters<typeof clearInterval>[0])
  }) as typeof clearInterval
}

function installAbortSignalTimeout() {
  const realTimeout = AbortSignal.timeout.bind(AbortSignal)
  // The timer behind AbortSignal.timeout cannot be cleared: it stays live until it fires.
  AbortSignal.timeout = (ms: number) => {
    const signal = realTimeout(ms)
    const id = openEntry('abort-signal-timeout', `AbortSignal.timeout(${ms} ms)`)
    signal.addEventListener('abort', () => closeEntry(id), { once: true })
    return signal
  }
}

function installFetch() {
  const realFetch = globalThis.fetch
  globalThis.fetch = ((input: RequestInfo | URL, init?: RequestInit) => {
    const url = input instanceof Request ? input.url : String(input)
    return trackSubrequest(`fetch ${url}`, () => realFetch(input, init))
  }) as typeof fetch
}

/** How the separately loaded cloudflare:sockets shim (sockets.ts) reaches this ledger. */
export interface SocketLedgerHooks {
  openEntry: typeof openEntry
  closeEntry: typeof closeEntry
}

installTimers()
installAbortSignalTimeout()
installFetch()
;(globalThis as { __doLeakLedger?: SocketLedgerHooks }).__doLeakLedger = { openEntry, closeEntry }
