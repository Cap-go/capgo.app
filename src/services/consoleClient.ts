import type { ConsoleDataClient, ConsoleQuery, FunctionInvokeOptions, RealtimeChannel, RealtimeChannelStatus } from '../../backend/functions/_backend/utils/console_contract'
import type { Database } from '~/types/database.types'
import { getConsoleApiHost } from '~/services/consoleApiHost'
import { createConsoleAuthClient, resolveConsoleApiBase } from '~/services/consoleAuth'
import { invalidateImageCache } from '~/services/imageCache'

export type { AuthChangeEvent, AuthError, Factor, RealtimeChannel, Session, User } from '../../backend/functions/_backend/utils/console_contract'

/**
 * Console transport to the Capgo API (VITE_API_HOST).
 *
 * Data (`from`/`rpc`), storage, realtime and function calls are sent to
 * `/private/console/*` and executed server-side with the caller's session;
 * auth goes through `/private/console/auth/*` (see consoleAuth.ts). The
 * browser never holds an auth-provider host, key or SDK.
 */
export type ConsoleInvokeOptions = FunctionInvokeOptions & { signal?: AbortSignal }

export type ConsoleInvokeResult<T> = { data: T | null, error: null } | { data: null, error: FunctionsHttpError | FunctionsFetchError }

export class FunctionsHttpError extends Error {
  code?: string
  constructor(public context: Response) {
    super('Capgo API returned an error')
    this.name = 'FunctionsHttpError'
  }
}

export class FunctionsFetchError extends Error {
  code?: string
  constructor(public context: unknown) {
    super('Failed to send a request to the Capgo API', { cause: context })
    this.name = 'FunctionsFetchError'
  }
}

function resolveBaseURL() {
  return resolveConsoleApiBase(getConsoleApiHost())
}

const EVENTS_MAX_BACKOFF_MS = 30_000
const QUERY_RETRIES = 2
const MUTATIONS = new Set(['insert', 'update', 'upsert', 'delete'])
// RPCs are replayed on transient failures only when their name says they read.
const READ_RPC = /^(?:get|is|check|count|find|verify|rbac_check)_/

// A request that never reached the API (network drop) or hit a booting/overloaded
// edge (503) can be replayed safely for reads; mutations are never replayed.
function isTransientQueryFailure(error: Error): boolean {
  if (error instanceof FunctionsFetchError)
    return true
  return error instanceof FunctionsHttpError && error.context instanceof Response && error.context.status === 503
}

function sleep(ms: number) {
  return new Promise(resolve => setTimeout(resolve, ms))
}

// Must match CONSOLE_EVENTS_PROTOCOL in the API worker.
const EVENTS_PROTOCOL = 'capgo-console-events'
// Answered by the Durable Object runtime without waking it; keeps intermediaries from idling the socket out.
const EVENTS_PING_MS = 30_000
// Must match SESSION_EXPIRED_CODE in the ConsoleEvents Durable Object.
const EVENTS_EXPIRED_CODE = 4001

function waitForEventRetry(ms: number, signal: AbortSignal, wakeOnOnline: boolean) {
  return new Promise<boolean>((resolve) => {
    const target = wakeOnOnline && typeof window !== 'undefined' ? window : undefined
    let timer: ReturnType<typeof setTimeout>
    const finish = (event?: Event) => {
      clearTimeout(timer)
      signal.removeEventListener('abort', finish)
      target?.removeEventListener('online', finish)
      resolve(event?.type === 'online')
    }
    timer = setTimeout(finish, ms)
    signal.addEventListener('abort', finish)
    target?.addEventListener('online', finish)
  })
}

function eventsSocketURL(baseURL: string, orgId: string) {
  const url = new URL(`${baseURL}/private/console/events`, globalThis.location?.href)
  url.protocol = url.protocol === 'http:' ? 'ws:' : 'wss:'
  url.searchParams.set('org_id', orgId)
  return url.toString()
}

// Resolves when the socket closes: 'ok' after a healthy subscription (the server
// closes each one after a few minutes so the session is re-checked), 'retry' when
// it never opened or closed abnormally.
function readEventSocket(url: string, token: string | null, signal: AbortSignal, onOpen: () => void, onEvent: (payload: unknown) => void): Promise<'ok' | 'retry'> {
  return new Promise((resolve) => {
    // Browsers cannot send headers on a WebSocket; the token rides as a subprotocol instead.
    const socket = new WebSocket(url, token ? [EVENTS_PROTOCOL, `bearer.${token}`] : [EVENTS_PROTOCOL])
    let opened = false
    let ping: ReturnType<typeof setInterval> | undefined
    const abort = () => socket.close(1000)
    signal.addEventListener('abort', abort, { once: true })
    socket.addEventListener('open', () => {
      opened = true
      ping = setInterval(() => socket.readyState === WebSocket.OPEN && socket.send('ping'), EVENTS_PING_MS)
      onOpen()
    })
    socket.addEventListener('message', (event) => {
      if (event.data === 'pong' || typeof event.data !== 'string')
        return
      try {
        onEvent(JSON.parse(event.data))
      }
      catch {
        // Ignore malformed events instead of dropping the subscription.
      }
    })
    socket.addEventListener('close', (event) => {
      clearInterval(ping)
      signal.removeEventListener('abort', abort)
      // Only a planned close (expiry, abort) reconnects at once; anything else backs off.
      resolve(opened && (event.code === 1000 || event.code === EVENTS_EXPIRED_CODE) ? 'ok' : 'retry')
    })
  })
}

export function createConsoleClient(options: { persistSession?: boolean } = {}) {
  const baseURL = resolveBaseURL()
  // Dev only: VITE_AUTH_API_HOST sends auth to another API (e.g. a local relay to our GoTrue).
  const authBaseURL = resolveConsoleApiBase((import.meta.env.VITE_AUTH_API_HOST as string | undefined) || baseURL)
  const auth = createConsoleAuthClient({ baseURL: authBaseURL, persistSession: options.persistSession })

  async function bearer(): Promise<string | null> {
    const { data } = await auth.getSession()
    return data.session?.access_token ?? null
  }

  async function invoke<T = any>(path: string, opts: ConsoleInvokeOptions = {}): Promise<ConsoleInvokeResult<T>> {
    try {
      const headers = new Headers(opts.headers)
      const token = await bearer()
      if (token && !headers.has('Authorization'))
        headers.set('Authorization', `Bearer ${token}`)
      const binary = opts.body instanceof Blob || opts.body instanceof FormData || opts.body instanceof ArrayBuffer
      let body: BodyInit | undefined
      if (opts.body != null)
        body = binary || typeof opts.body === 'string' ? opts.body as BodyInit : JSON.stringify(opts.body)
      if (opts.body != null && !binary && !headers.has('Content-Type'))
        headers.set('Content-Type', 'application/json')
      const response = await fetch(`${baseURL}/${path.replace(/^\//, '')}`, {
        method: opts.method ?? 'POST',
        headers,
        signal: opts.signal,
        body,
      })
      if (!response.ok)
        return { data: null, error: new FunctionsHttpError(response) }
      const contentType = response.headers.get('content-type') ?? ''
      const data = contentType.includes('application/json') ? await response.json() : await response.text()
      return { data: data as T, error: null }
    }
    catch (error) {
      return { data: null, error: new FunctionsFetchError(error) }
    }
  }

  // Records the PostgREST builder chain and sends it in one request when awaited.
  function query(kind: ConsoleQuery['kind'], name: string, args: unknown[]) {
    const request: ConsoleQuery = { kind, name, args, operations: [] }
    let execution: Promise<unknown> | undefined
    let signal: AbortSignal | undefined
    const builder: any = new Proxy({}, {
      get(_target, method: string) {
        if (method === 'then') {
          execution ??= (async () => {
            const mutates = request.kind === 'rpc' ? !READ_RPC.test(request.name) : request.operations.some(operation => MUTATIONS.has(operation.method))
            const retries = mutates ? 0 : QUERY_RETRIES
            let result = await invoke<any>('private/console/query', { body: request, signal })
            for (let attempt = 0; attempt < retries; attempt++) {
              if (!result.error || !isTransientQueryFailure(result.error) || signal?.aborted)
                break
              await sleep(300 * 2 ** attempt)
              result = await invoke<any>('private/console/query', { body: request, signal })
            }
            return result
          })().then((result) => {
            const throws = request.operations.some(operation => operation.method === 'throwOnError')
            if (result.error) {
              if (throws)
                throw result.error
              return { data: null, error: result.error, count: null, status: result.error instanceof FunctionsHttpError ? result.error.context.status : 0 }
            }
            const value = result.data as { data: unknown, error: { message: string } | null, count: number | null, status: number }
            const error = value.error ? Object.assign(new Error(value.error.message), value.error) : null
            if (error && throws)
              throw error
            return { ...value, error }
          })
          return execution.then.bind(execution)
        }
        if (method === 'abortSignal') {
          return (value: AbortSignal) => {
            signal = value
            return builder
          }
        }
        return (...operationArgs: unknown[]) => {
          // JSON turns undefined into null, which would defeat SDK default parameters on the server.
          const args = [...operationArgs]
          // Index access on purpose: older native WebViews lack Array.prototype.at.
          while (args.length && args[args.length - 1] === undefined)
            args.pop()
          request.operations.push({ method, args })
          return builder
        }
      },
    })
    return builder
  }

  // One subscription attempt: 'ok' when a healthy socket closed, 'retry' on a
  // transient failure, 'stop' when no events backend exists.
  async function connectEvents(orgId: string, signal: AbortSignal, callback: (status: RealtimeChannelStatus) => void, onEvent: (payload: unknown) => void): Promise<'ok' | 'retry' | 'stop'> {
    if (typeof WebSocket === 'undefined') {
      callback('CHANNEL_ERROR')
      return 'stop'
    }
    try {
      const token = await bearer()
      if (signal.aborted)
        return 'ok'
      const outcome = await readEventSocket(eventsSocketURL(baseURL, orgId), token, signal, () => callback('SUBSCRIBED'), onEvent)
      if (outcome === 'retry' && !signal.aborted)
        callback('CHANNEL_ERROR')
      return outcome
    }
    catch {
      if (!signal.aborted)
        callback('CHANNEL_ERROR')
      return 'retry'
    }
  }

  async function pumpEvents(orgId: string, controller: AbortController, callback: (status: RealtimeChannelStatus) => void, onEvent: (payload: unknown) => void) {
    const { signal } = controller
    let failures = 0
    let retryAt = 0
    while (!signal.aborted) {
      const outcome = await connectEvents(orgId, signal, (status) => {
        if (status === 'SUBSCRIBED')
          retryAt = 0
        callback(status)
      }, onEvent)
      if (outcome === 'stop')
        return
      if (signal.aborted)
        break
      // Allow one early attempt per backoff. If its handshake fails, keep
      // the original deadline and ignore further online hints until then.
      if (retryAt) {
        const remaining = retryAt - performance.now()
        retryAt = 0
        if (remaining > 0)
          await waitForEventRetry(remaining, signal, false)
        continue
      }
      failures = outcome === 'ok' ? 0 : failures + 1
      const delay = Math.min(EVENTS_MAX_BACKOFF_MS, 1000 * 2 ** failures)
      const deadline = performance.now() + delay
      const early = await waitForEventRetry(delay, signal, outcome === 'retry')
      retryAt = early ? deadline : 0
    }
    callback('CLOSED')
  }

  // Org-scoped CLI activity as server-sent events, exposing the realtime channel shape the console uses.
  function channel(name: string): RealtimeChannel {
    const orgId = name.replace(/^cli-events:org:/, '')
    let handler: (message: { payload: unknown }) => void = () => {}
    const controller = new AbortController()
    const subscription: RealtimeChannel = {
      on(_kind, _filter, callback) {
        handler = callback
        return subscription
      },
      subscribe(callback) {
        void pumpEvents(orgId, controller, callback, payload => handler({ payload }))
        return subscription
      },
      track: async () => 'ok',
      unsubscribe: async () => {
        controller.abort()
        return 'ok'
      },
    }
    return subscription
  }

  async function storageResult<T>(path: string, options: ConsoleInvokeOptions): Promise<{ data: T | null, error: Error | null }> {
    const result = await invoke<{ data: T | null, error: Error | null }>(path, options)
    if (result.error)
      return { data: null, error: result.error }
    return result.data ?? { data: null, error: new Error('Empty storage response') }
  }

  return {
    auth,
    from: ((name: string) => query('table', name, [])) as ConsoleDataClient['from'],
    rpc: ((name: string, ...args: unknown[]) => query('rpc', name, args)) as ConsoleDataClient['rpc'],
    functions: { invoke },
    channel,
    removeChannel: async (subscription: RealtimeChannel) => subscription.unsubscribe(),
    storage: {
      from(bucket: string) {
        if (bucket !== 'images')
          throw new Error('Unsupported console storage bucket')
        return {
          createSignedUrl: (path: string, expiresIn: number) => storageResult<{ signedUrl: string }>('private/console/images/sign', { body: { path, expiresIn } }),
          remove: async (paths: string[]) => {
            const result = await storageResult<unknown>('private/console/images/remove', { body: { paths } })
            if (!result.error) {
              for (const path of paths)
                invalidateImageCache(path)
            }
            return result
          },
          upload: async (path: string, file: Blob | ArrayBuffer, options?: { contentType?: string, upsert?: boolean }) => {
            const result = await storageResult<{ path: string }>('private/console/images/upload', {
              body: file,
              headers: { 'x-image-path': path, 'x-image-upsert': String(options?.upsert ?? false), 'Content-Type': options?.contentType ?? 'application/octet-stream' },
            })
            if (!result.error)
              invalidateImageCache(path)
            return result
          },
        }
      },
    },
  }
}

export type ConsoleClient<T = Database> = ConsoleDataClient<T> & Pick<ReturnType<typeof createConsoleClient>, 'auth' | 'functions' | 'storage' | 'channel' | 'removeChannel'>
