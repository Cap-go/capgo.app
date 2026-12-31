import type { HttpDispatchRow } from '../backend/functions/_backend/utils/http_dispatch.ts'
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { failedClaimDelayMs, QueueDispatcher } from '../cloudflare_workers/api/queue_dispatcher.ts'
import {
  buildHttpDispatchRequests,
  dispatchAllowedOrigins,
  HTTP_DISPATCH_CLAIM_LIMIT,
  HTTP_DISPATCH_MAX_CALLS_PER_ROW,
  isAllowedDispatchUrl,
  selfTriggerUrl,
  splitQueueDoRows,
} from '../backend/functions/_backend/utils/http_dispatch.ts'

const { queryMock, closeClientMock } = vi.hoisted(() => ({
  queryMock: vi.fn(),
  closeClientMock: vi.fn(),
}))

vi.mock('../backend/functions/_backend/utils/pg.ts', () => ({
  getPgClient: vi.fn(async () => ({ query: queryMock })),
  closeClient: closeClientMock,
}))

const ORIGIN = 'https://project.supabase.co'
const CONSUMER_URL = `${ORIGIN}/functions/v1/triggers/queue_consumer/sync`
const PURGE_URL = `${ORIGIN}/functions/v1/triggers/updates_cache_purge`
const PLUGIN_STATE_URL = `${ORIGIN}/functions/v1/triggers/plugin_state_sync`

function row(overrides: Partial<HttpDispatchRow> = {}): HttpDispatchRow {
  return {
    id: '1',
    target: 'on_app_update',
    url: CONSUMER_URL,
    body: { queue_name: 'on_app_update', batch_size: 100, wait_for_completion: false },
    timeout_ms: 8000,
    calls: 1,
    ...overrides,
  }
}

// A wakeup that is not a pgmq queue: the dispatcher sends it over HTTP.
function httpRow(overrides: Partial<HttpDispatchRow> = {}): HttpDispatchRow {
  return row({ target: 'updates_cache_purge', url: PURGE_URL, body: { wake: 'updates_cache_purge' }, ...overrides })
}

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
  vi.clearAllMocks()
})

describe('http dispatch requests', () => {
  it.concurrent('sends one POST per call with the API secret and the stored body', () => {
    const { requests, rejected } = buildHttpDispatchRequests([row({ calls: 3 })], 'secret', [ORIGIN])

    expect(rejected).toEqual([])
    expect(requests).toHaveLength(3)
    expect(requests[0]).toEqual({
      target: 'on_app_update',
      url: CONSUMER_URL,
      timeoutMs: 8000,
      init: {
        method: 'POST',
        redirect: 'manual',
        headers: { 'Content-Type': 'application/json', 'apisecret': 'secret' },
        body: JSON.stringify({ queue_name: 'on_app_update', batch_size: 100, wait_for_completion: false }),
      },
    })
  })

  it.concurrent('coalesces identical claimed rows to the largest call count and timeout', () => {
    const { requests } = buildHttpDispatchRequests([
      row({ id: '1', calls: 1, timeout_ms: 8000 }),
      row({ id: '2', calls: 3, timeout_ms: 5000 }),
      row({ id: '3', target: 'updates_cache_purge', body: { wake: true }, calls: 1, timeout_ms: 5000 }),
      row({ id: '4', target: 'updates_cache_purge', body: { wake: true }, calls: 1, timeout_ms: 5000 }),
    ], 'secret', [ORIGIN])

    expect(requests.map(request => [request.target, request.timeoutMs])).toEqual([
      ['on_app_update', 8000],
      ['on_app_update', 8000],
      ['on_app_update', 8000],
      ['updates_cache_purge', 5000],
    ])
  })

  it.concurrent('caps calls per row like process_function_queue', () => {
    const { requests } = buildHttpDispatchRequests([row({ calls: 50 })], 'secret', [ORIGIN])
    expect(requests).toHaveLength(HTTP_DISPATCH_MAX_CALLS_PER_ROW)
  })

  it.concurrent('never sends the API secret to an origin that is not allowed', () => {
    const foreign = row({ id: '2', url: 'https://attacker.example/functions/v1/triggers/queue_consumer/sync' })
    const { requests, rejected } = buildHttpDispatchRequests([row(), foreign, row({ id: '3', url: 'not a url' })], 'secret', [ORIGIN])

    expect(requests.map(request => request.url)).toEqual([CONSUMER_URL])
    expect(rejected.map(rejectedRow => rejectedRow.id)).toEqual(['2', '3'])
  })

  it.concurrent('builds the allowlist from configured origins', () => {
    expect(dispatchAllowedOrigins(['https://example.supabase.co', undefined, ' ', `${ORIGIN}/rest/v1`, ORIGIN, 'bad'])).toEqual(['https://example.supabase.co', ORIGIN])
    expect(isAllowedDispatchUrl(`${ORIGIN}.evil.example/x`, [ORIGIN])).toBe(false)
  })
})

// Tracks the dispatcher's own timers (claim 10 s, row timeout_ms 8 s) so vitest's
// waitFor timers don't count.
function dispatcherTimers() {
  const delays = new Set([10_000, 8000])
  const started = new Set<unknown>()
  const cleared = new Set<unknown>()
  const realSetTimeout = globalThis.setTimeout
  const realClearTimeout = globalThis.clearTimeout
  const setSpy = vi.spyOn(globalThis, 'setTimeout').mockImplementation(((handler: () => void, ms?: number) => {
    const timer = realSetTimeout(handler, ms)
    if (ms !== undefined && delays.has(ms))
      started.add(timer)
    return timer
  }) as typeof setTimeout)
  const clearSpy = vi.spyOn(globalThis, 'clearTimeout').mockImplementation(((timer?: ReturnType<typeof setTimeout>) => {
    if (started.has(timer))
      cleared.add(timer)
    realClearTimeout(timer)
  }) as typeof clearTimeout)
  onTestFinished(() => {
    setSpy.mockRestore()
    clearSpy.mockRestore()
  })
  return {
    started: () => [...started],
    live: () => [...started].filter(timer => !cleared.has(timer)),
  }
}

function createDispatcher(claimResponse: () => Promise<Response>, env: Record<string, unknown> = {}, stored = new Map<string, unknown>()) {
  const alarms: number[] = []
  const storage = {
    get: vi.fn(async (key: string) => stored.get(key)),
    put: vi.fn(async (key: string, value: unknown) => {
      stored.set(key, value)
    }),
    delete: vi.fn(async (key: string) => stored.delete(key)),
    getAlarm: vi.fn(async () => alarms.at(-1) ?? null),
    setAlarm: vi.fn(async (time: number) => {
      alarms.push(time)
    }),    deleteAlarm: vi.fn(async () => {
      alarms.length = 0
    }),
  }
  const apiSelf = { fetch: vi.fn(claimResponse) }
  const dispatcher = new QueueDispatcher(
    { storage } as never,
    { API_SECRET: 'secret', SUPABASE_URL: 'https://example.supabase.co', HTTP_DISPATCH_ALLOWED_ORIGINS: ORIGIN, API_SELF: apiSelf, QUEUE_DISPATCHER: {}, ...env } as never,
  )
  return { dispatcher, storage, apiSelf, alarms, stored }
}

// Fires each armed alarm at its time, as the runtime does, for `durationMs`.
async function runAlarms(dispatcher: QueueDispatcher, alarms: number[], durationMs: number) {
  const end = Date.now() + durationMs
  await dispatcher.alarm()
  while (alarms.at(-1)! <= end) {
    vi.setSystemTime(alarms.at(-1)!)
    await dispatcher.alarm()
  }
}

describe('QueueDispatcher', () => {
  it('claims through the self binding and sends every claimed call', async () => {
    const fetchMock = vi.fn(async () => new Response('{}'))
    vi.stubGlobal('fetch', fetchMock)
    const { dispatcher, apiSelf, alarms } = createDispatcher(async () => Response.json({ rows: [httpRow({ calls: 2 })] }))

    await dispatcher.alarm()
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2))

    expect(alarms).toHaveLength(1)
    const [claimUrl, claimInit] = apiSelf.fetch.mock.calls[0] as unknown as [string, RequestInit]
    expect(claimUrl).toContain('/triggers/http_dispatch/claim')
    expect(claimInit.headers).toEqual({ apisecret: 'secret' })
    const [url, init] = fetchMock.mock.calls[0] as unknown as [string, RequestInit]
    expect(url).toBe(PURGE_URL)
    expect((init.headers as Record<string, string>).apisecret).toBe('secret')
    expect(init.signal).toBeInstanceOf(AbortSignal)
  })

  it('does not wait for slow consumer calls before finishing the tick', async () => {
    vi.stubGlobal('fetch', vi.fn(() => new Promise<Response>(() => {})))
    const { dispatcher } = createDispatcher(async () => Response.json({ rows: [httpRow({ timeout_ms: 100000 })] }))

    await expect(dispatcher.alarm()).resolves.toBeUndefined()
    const status = await (await dispatcher.fetch(new Request('https://queue-dispatcher.capgo.internal/ensure'))).json()
    expect(status).toEqual({ status: 'ok', active: 1, activeSlow: 1, pending: 0 })
  })

  it('keeps a connection free for ordinary wakeups while slow calls hold the rest', async () => {
    const started: string[] = []
    const releases: (() => void)[] = []
    vi.stubGlobal('fetch', vi.fn((_url: string, init: RequestInit) => {
      started.push(JSON.parse(init.body as string).wake)
      return new Promise<Response>(resolve => releases.push(() => resolve(new Response('{}'))))
    }))
    const slow = httpRow({ id: '1', target: 'plugin_state_sync', url: PLUGIN_STATE_URL, body: { wake: 'plugin_state_sync' }, timeout_ms: 60000, calls: 10 })
    const fast = httpRow({ id: '2', calls: 3 })
    const { dispatcher } = createDispatcher(async () => Response.json({ rows: [slow, fast] }))

    await dispatcher.alarm()
    await vi.waitFor(() => expect(started).toHaveLength(6))

    // Six open connections at most, four of them slow, so all fast calls start
    // immediately instead of waiting (with a running timeout) behind slow ones.
    expect(started.filter(name => name === 'plugin_state_sync')).toHaveLength(4)
    expect(started.filter(name => name === 'updates_cache_purge')).toHaveLength(2)
    const status = await (await dispatcher.fetch(new Request('https://queue-dispatcher.capgo.internal/ensure'))).json()
    expect(status).toEqual({ status: 'ok', active: 6, activeSlow: 4, pending: 7 })

    // A finished call frees its slot for the next waiting call.
    releases[4]()
    await vi.waitFor(() => expect(started).toHaveLength(7))
    expect(started[6]).toBe('updates_cache_purge')
  })

  it('starts each timeout only when its request is sent', async () => {
    const timers = dispatcherTimers()
    vi.stubGlobal('fetch', vi.fn(() => new Promise<Response>(() => {})))
    const { dispatcher } = createDispatcher(async () => Response.json({ rows: [httpRow({ calls: 8 })] }))

    await dispatcher.alarm()
    // One for the claim plus one per started call; the two waiting calls have
    // no timer yet.
    await vi.waitFor(() => expect(timers.started()).toHaveLength(7))
    // The claim is done, so its timer is cleared; the hanging calls keep theirs.
    expect(timers.live()).toHaveLength(6)
  })

  it('leaves no timer behind once the claim and its calls finish', async () => {
    const timers = dispatcherTimers()
    const fetchMock = vi.fn(async () => new Response('{}'))
    vi.stubGlobal('fetch', fetchMock)
    const { dispatcher } = createDispatcher(async () => Response.json({ rows: [httpRow({ calls: 2 })] }))

    await dispatcher.alarm()
    await vi.waitFor(() => expect(timers.started()).toHaveLength(3))
    await vi.waitFor(() => expect(timers.live()).toHaveLength(0))
  })

  it('clears the claim timer when the claim fails', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const timers = dispatcherTimers()
    const { dispatcher } = createDispatcher(async () => new Response('boom', { status: 500 }))

    await dispatcher.alarm()
    expect(timers.started()).toHaveLength(1)
    expect(timers.live()).toHaveLength(0)
  })

  it('does not queue more unsent calls per target than one dispatch can use', async () => {
    vi.stubGlobal('fetch', vi.fn(() => new Promise<Response>(() => {})))
    const slowRow = httpRow({ timeout_ms: 60000, calls: 10 })
    const { dispatcher } = createDispatcher(async () => Response.json({ rows: [slowRow] }))

    await dispatcher.alarm()
    await dispatcher.alarm()
    await dispatcher.alarm()
    const status = await (await dispatcher.fetch(new Request('https://queue-dispatcher.capgo.internal/ensure'))).json()
    expect(status).toEqual({ status: 'ok', active: 4, activeSlow: 4, pending: 10 })
  })

  it('keeps ticking when the claim fails', async () => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {})
    const { dispatcher, alarms } = createDispatcher(async () => new Response('boom', { status: 500 }))

    await expect(dispatcher.alarm()).resolves.toBeUndefined()
    expect(alarms).toHaveLength(1)
    expect(consoleError).toHaveBeenCalledWith(expect.stringContaining('queue_dispatcher_claim_failed'))
  })

  it('waits longer between ticks while claims keep failing, up to 15 s', () => {
    expect([1, 2, 3, 4, 5, 6, 7, 8, 5000].map(failedClaimDelayMs)).toEqual([1000, 1000, 1000, 2000, 4000, 8000, 15000, 15000, 15000])
  })

  it('sends over 10x fewer claims during an hour-long database outage', async () => {
    vi.useFakeTimers()
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const { dispatcher, apiSelf, alarms } = createDispatcher(async () => new Response('boom', { status: 500 }))

    await runAlarms(dispatcher, alarms, 3_600_000)

    // One claim per second was 3,601.
    expect(apiSelf.fetch.mock.calls.length).toBeLessThan(260)
    expect(alarms.at(-1)! - Date.now()).toBe(15_000)
  })

  it('goes back to the 1 s tick on the first claim that works, and still sends its rows', async () => {
    vi.useFakeTimers()
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const fetchMock = vi.fn(async () => new Response('{}'))
    vi.stubGlobal('fetch', fetchMock)
    let up = false
    const { dispatcher, alarms, stored } = createDispatcher(async () => up ? Response.json({ rows: [httpRow()] }) : new Response('boom', { status: 500 }))
    for (let i = 0; i < 8; i++)
      await dispatcher.alarm()
    expect(alarms.at(-1)! - Date.now()).toBe(15_000)

    up = true
    await dispatcher.alarm()
    expect(alarms.at(-1)! - Date.now()).toBe(1000)
    expect(fetchMock).toHaveBeenCalledTimes(1)
    expect(stored.size).toBe(0)

    // A later blip starts from 1 s again.
    up = false
    await dispatcher.alarm()
    expect(alarms.at(-1)! - Date.now()).toBe(1000)
  })

  it('keeps the longer wait when the object restarts during the outage', async () => {
    vi.useFakeTimers()
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const stored = new Map<string, unknown>()
    const down = async () => new Response('boom', { status: 500 })
    const first = createDispatcher(down, {}, stored)
    for (let i = 0; i < 8; i++)
      await first.dispatcher.alarm()

    const second = createDispatcher(down, {}, stored)
    await second.dispatcher.alarm()
    expect(second.alarms.at(-1)! - Date.now()).toBe(15_000)
  })

  it('adds no storage writes to healthy ticks and reads the count once', async () => {
    const { dispatcher, storage } = createDispatcher(async () => Response.json({ rows: [] }))
    for (let i = 0; i < 5; i++)
      await dispatcher.alarm()

    expect(storage.get).toHaveBeenCalledTimes(1)
    expect(storage.put).not.toHaveBeenCalled()
    expect(storage.delete).not.toHaveBeenCalled()
    expect(storage.setAlarm).toHaveBeenCalledTimes(5)
  })

  it('stops its own loop once the environment no longer binds it', async () => {
    const fetchMock = vi.fn()
    vi.stubGlobal('fetch', fetchMock)
    const { dispatcher, storage, apiSelf } = createDispatcher(async () => Response.json({ rows: [row()] }), { QUEUE_DISPATCHER: undefined })

    await dispatcher.alarm()
    await dispatcher.fetch(new Request('https://queue-dispatcher.capgo.internal/ensure'))

    expect(storage.deleteAlarm).toHaveBeenCalledTimes(2)
    expect(storage.setAlarm).not.toHaveBeenCalled()
    expect(apiSelf.fetch).not.toHaveBeenCalled()
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('only arms an alarm when none is scheduled', async () => {
    const { dispatcher, storage } = createDispatcher(async () => Response.json({ rows: [] }))

    await dispatcher.fetch(new Request('https://queue-dispatcher.capgo.internal/ensure'))
    await dispatcher.fetch(new Request('https://queue-dispatcher.capgo.internal/ensure'))
    expect(storage.setAlarm).toHaveBeenCalledTimes(1)
  })
})

describe('queue Durable Object rows', () => {
  it.concurrent('turns every queue wakeup into one run per call', () => {
    const { runs, http } = splitQueueDoRows([row({ calls: 3 })])
    expect(http).toEqual([])
    expect(runs).toEqual(Array.from({ length: 3 }, () => ({ queueName: 'on_app_update', batchSize: 100 })))
  })

  it.concurrent('caps runs per row and coalesces identical wakeups like HTTP calls', () => {
    const { runs } = splitQueueDoRows([row({ id: '1', calls: 50 }), row({ id: '2', calls: 2 })])
    expect(runs).toHaveLength(HTTP_DISPATCH_MAX_CALLS_PER_ROW)
  })

  it.concurrent('leaves batch size to the Queue DO when the wakeup has none', () => {
    const { runs } = splitQueueDoRows([row({ body: { queue_name: 'on_app_update' } })])
    expect(runs).toEqual([{ queueName: 'on_app_update' }])
  })

  it.concurrent('keeps every row that is not a wakeup for its own queue an HTTP wakeup', () => {
    const otherQueue = row({ id: '1', target: 'cron_stat_app', body: { queue_name: 'cron_email' } })
    const notAQueue = httpRow({ id: '2' })
    const noBody = row({ id: '3', target: 'cron_sync_sub', body: null })
    const { runs, http } = splitQueueDoRows([otherQueue, notAQueue, noBody])
    expect(runs).toEqual([])
    expect(http.map(httpWakeup => httpWakeup.id)).toEqual(['1', '2', '3'])
  })
})

function queueConsumerNamespace(respond: (name: string) => Promise<Response> = async () => Response.json({ ok: true })) {
  const calls: { name: string, url: string, init: RequestInit }[] = []
  const namespace = {
    idFromName: vi.fn((name: string) => ({ name })),
    get: vi.fn((id: { name: string }) => ({
      fetch: vi.fn(async (url: string, init: RequestInit) => {
        calls.push({ name: id.name, url, init })
        return respond(id.name)
      }),
    })),
  }
  return { namespace, calls }
}

function deferredQueueDoNamespace() {
  const calls: { name: string, url: string, init: RequestInit }[] = []
  const resolvers: (() => void)[] = []
  const namespace = {
    idFromName: vi.fn((name: string) => ({ name })),
    get: vi.fn((id: { name: string }) => ({
      fetch: vi.fn((url: string, init: RequestInit) => {
        calls.push({ name: id.name, url, init })
        return new Promise<Response>((resolve) => {
          resolvers.push(() => resolve(Response.json({ ok: true })))
        })
      }),
    })),
  }
  return { namespace, calls, resolvers }
}

describe('QueueDispatcher queue Durable Object routing', () => {
  it('sends a queue wakeup to its Queue DO and other wakeups over HTTP', async () => {
    const fetchMock = vi.fn(async () => new Response('{}'))
    vi.stubGlobal('fetch', fetchMock)
    const { namespace, calls } = queueConsumerNamespace()
    const routed = row({ id: '1', target: 'cron_email', body: { queue_name: 'cron_email', batch_size: 50 }, calls: 2 })
    const { dispatcher } = createDispatcher(async () => Response.json({ rows: [routed, httpRow({ id: '2' })] }), { QUEUE_CONSUMER: namespace })

    await dispatcher.alarm()
    await vi.waitFor(() => expect(calls).toHaveLength(2))
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1))
    await vi.waitFor(async () => {
      const status = await (await dispatcher.fetch(new Request('https://queue-dispatcher.capgo.internal/ensure'))).json() as { active: number, pending: number }
      expect(status).toMatchObject({ active: 0, pending: 0 })
    })

    expect(namespace.idFromName).toHaveBeenCalledWith('cron_email')
    for (const call of calls) {
      expect(call.name).toBe('cron_email')
      expect(new URL(call.url).pathname).toBe('/run')
      expect(call.init.method).toBe('POST')
      expect(JSON.parse(call.init.body as string)).toEqual({ queueName: 'cron_email', batchSize: 50 })
      expect(call.init.signal).toBeUndefined()
    }
    // Only the wakeup that is not a queue goes over HTTP.
    const [url] = fetchMock.mock.calls[0] as unknown as [string, RequestInit]
    expect(url).toBe(PURGE_URL)
  })

  it('never sends a queue wakeup over HTTP when the worker has no Queue DO binding', async () => {
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {})
    const fetchMock = vi.fn(async () => new Response('{}'))
    vi.stubGlobal('fetch', fetchMock)
    const queueWakeups = [row({ id: '1', calls: 2 }), row({ id: '2', target: 'cron_email', body: { queue_name: 'cron_email' } })]
    const { dispatcher, alarms } = createDispatcher(async () => Response.json({ rows: [...queueWakeups, httpRow({ id: '3' })] }))

    await expect(dispatcher.alarm()).resolves.toBeUndefined()
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1))
    expect((fetchMock.mock.calls[0] as unknown as [string])[0]).toBe(PURGE_URL)
    const unavailable = consoleError.mock.calls.map(([line]) => JSON.parse(String(line))).filter(entry => entry.event === 'queue_dispatcher_queue_do_unavailable')
    expect(unavailable.map(entry => entry.target).sort()).toEqual(['cron_email', 'on_app_update'])
    expect(alarms).toHaveLength(1)
  })

  it('does not attach an AbortSignal or abort a slow Queue DO batch when outbox timeout_ms elapses', async () => {
    vi.useFakeTimers()
    const consoleLog = vi.spyOn(console, 'log').mockImplementation(() => {})
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {})
    const { namespace, calls, resolvers } = deferredQueueDoNamespace()
    const routed = row({
      target: 'cron_email',
      body: { queue_name: 'cron_email' },
      timeout_ms: 8000,
      calls: 1,
    })
    const { dispatcher } = createDispatcher(
      async () => Response.json({ rows: [routed] }),
      { QUEUE_CONSUMER: namespace },
    )

    await dispatcher.alarm()
    expect(calls).toHaveLength(1)
    expect(calls[0]!.init.signal).toBeUndefined()

    // QueueConsumer runs batches awaited and bounds messages itself; advancing
    // far past the 8s HTTP /sync handshake timeout must not disconnect it.
    await vi.advanceTimersByTimeAsync(60_000)
    expect(consoleError).not.toHaveBeenCalled()

    resolvers[0]!()
    await vi.advanceTimersByTimeAsync(0)
    expect(consoleLog).not.toHaveBeenCalled()
    expect(consoleError).not.toHaveBeenCalled()
  })

  it('logs a failed or rejected Queue DO run and keeps ticking', async () => {
    const consoleLog = vi.spyOn(console, 'log').mockImplementation(() => {})
    const consoleError = vi.spyOn(console, 'error').mockImplementation(() => {})
    const { namespace } = queueConsumerNamespace(async (name) => {
      if (name === 'cron_email')
        return new Response('boom', { status: 500 })
      throw new Error('object reset')
    })
    const failing = row({ id: '1', target: 'cron_email', body: { queue_name: 'cron_email' } })
    const throwing = row({ id: '2', target: 'cron_stat_app', body: { queue_name: 'cron_stat_app' } })
    const { dispatcher, alarms } = createDispatcher(async () => Response.json({ rows: [failing, throwing] }), { QUEUE_CONSUMER: namespace })

    await expect(dispatcher.alarm()).resolves.toBeUndefined()
    await vi.waitFor(() => expect(consoleLog).toHaveBeenCalledWith(expect.stringContaining('queue_dispatcher_queue_do_failed')))
    await vi.waitFor(() => expect(consoleError).toHaveBeenCalledWith(expect.stringContaining('queue_dispatcher_queue_do_error')))
    expect(alarms).toHaveLength(1)
  })
})

describe('http_dispatch claim route', () => {
  it('requires the API secret and returns the claimed rows', async () => {
    const { app } = await import('../backend/functions/_backend/triggers/http_dispatch.ts')
    // Hono reads process.env in Node, so the bindings argument is not enough.
    vi.stubEnv('API_SECRET', 'secret')
    const env = { API_SECRET: 'secret' }

    const denied = await app.request('/claim', { method: 'POST' }, env)
    expect(denied.ok).toBe(false)
    expect(queryMock).not.toHaveBeenCalled()

    queryMock.mockResolvedValueOnce({ rows: [row()] })
    const response = await app.request('/claim', { method: 'POST', headers: { apisecret: 'secret' } }, env)

    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ rows: [row()] })
    const [sql, params] = queryMock.mock.calls[0]
    expect(sql).toMatch(/DELETE FROM public\.http_dispatch_outbox/)
    expect(sql).toMatch(/FOR UPDATE SKIP LOCKED/)
    expect(sql).not.toMatch(/queue_do_targets/)
    expect(params).toEqual([HTTP_DISPATCH_CLAIM_LIMIT])
    expect(closeClientMock).toHaveBeenCalledTimes(1)
  })
})

describe('self-handled trigger wakeups', () => {
  const purge = row({ id: '1', target: 'updates_cache_purge', url: PURGE_URL, body: { wake: true }, timeout_ms: 5000 })
  const sync = row({ id: '2', target: 'plugin_state_sync', url: PLUGIN_STATE_URL, body: { wake: true }, timeout_ms: 5000 })

  it.concurrent('maps only the cache purge and plugin state sync paths to the API worker', () => {
    expect(selfTriggerUrl(PURGE_URL)).toBe('https://api-self.capgo.internal/triggers/updates_cache_purge')
    expect(selfTriggerUrl(PLUGIN_STATE_URL)).toBe('https://api-self.capgo.internal/triggers/plugin_state_sync')
    expect(selfTriggerUrl(CONSUMER_URL)).toBeNull()
    expect(selfTriggerUrl(`${ORIGIN}/functions/v1/triggers/updates_cache_purge/prewarm`)).toBeNull()
    expect(selfTriggerUrl(`${ORIGIN}/triggers/updates_cache_purge`)).toBeNull()
    expect(selfTriggerUrl('not a url')).toBeNull()
  })

  it('sends them through API_SELF with the same body and headers where routing is on', async () => {
    const fetchMock = vi.fn(async () => new Response('{}'))
    vi.stubGlobal('fetch', fetchMock)
    const responses = [Response.json({ rows: [purge, sync, row({ id: '3', target: 'cron_sync_sub', body: null })] })]
    const { dispatcher, apiSelf } = createDispatcher(async () => responses.shift() ?? new Response('{}'), { QUEUE_DO_ROUTING: 'on' })

    await dispatcher.alarm()
    await vi.waitFor(() => expect(apiSelf.fetch).toHaveBeenCalledTimes(3))
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1))

    const selfCalls = (apiSelf.fetch.mock.calls as unknown as [string, RequestInit][]).slice(1)
    expect(selfCalls.map(([url]) => url)).toEqual([
      'https://api-self.capgo.internal/triggers/updates_cache_purge',
      'https://api-self.capgo.internal/triggers/plugin_state_sync',
    ])
    for (const [, init] of selfCalls) {
      expect(init.method).toBe('POST')
      expect(init.headers).toEqual({ 'Content-Type': 'application/json', 'apisecret': 'secret' })
      expect(JSON.parse(init.body as string)).toEqual({ wake: true })
      expect(init.signal).toBeInstanceOf(AbortSignal)
    }
    // Every other wakeup keeps its outbox URL.
    expect((fetchMock.mock.calls[0] as unknown as [string])[0]).toBe(CONSUMER_URL)
  })

  it.each([
    ['routing is not on in this worker (preprod, self-host)', {}],
    ['routing has another value', { QUEUE_DO_ROUTING: 'true' }],
  ])('keeps the outbox URL when %s', async (_case, env) => {
    const fetchMock = vi.fn(async () => new Response('{}'))
    vi.stubGlobal('fetch', fetchMock)
    const responses = [Response.json({ rows: [purge, sync] })]
    const { dispatcher, apiSelf } = createDispatcher(async () => responses.shift() ?? new Response('{}'), env)

    await dispatcher.alarm()
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2))

    expect(fetchMock.mock.calls.map(call => (call as unknown as [string])[0])).toEqual([PURGE_URL, PLUGIN_STATE_URL])
    expect(apiSelf.fetch).toHaveBeenCalledTimes(1)
  })

  it('routes them to API_SELF even when the outbox origin is not in the allowlist', async () => {
    const fetchMock = vi.fn(async () => new Response('{}'))
    vi.stubGlobal('fetch', fetchMock)
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    const retiredHost = 'https://retired-project.supabase.co'
    const rows = [{ ...purge, url: `${retiredHost}/functions/v1/triggers/updates_cache_purge` }, { ...sync, url: `${retiredHost}/functions/v1/triggers/plugin_state_sync` }]
    const responses = [Response.json({ rows })]
    const { dispatcher, apiSelf } = createDispatcher(async () => responses.shift() ?? new Response('{}'), { QUEUE_DO_ROUTING: 'on', HTTP_DISPATCH_ALLOWED_ORIGINS: undefined })

    await dispatcher.alarm()
    await vi.waitFor(() => expect(apiSelf.fetch).toHaveBeenCalledTimes(3))

    expect((apiSelf.fetch.mock.calls as unknown as [string][]).slice(1).map(([url]) => url)).toEqual([
      'https://api-self.capgo.internal/triggers/updates_cache_purge',
      'https://api-self.capgo.internal/triggers/plugin_state_sync',
    ])
    expect(fetchMock).not.toHaveBeenCalled()
    expect(errorSpy).not.toHaveBeenCalledWith(expect.stringContaining('queue_dispatcher_url_rejected'))
    errorSpy.mockRestore()
  })

  it('still rejects a matching path on an origin that is not allowed when routing is off', async () => {
    const fetchMock = vi.fn(async () => new Response('{}'))
    vi.stubGlobal('fetch', fetchMock)
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    const foreign = { ...purge, url: 'https://attacker.example/functions/v1/triggers/updates_cache_purge' }
    const { dispatcher, apiSelf } = createDispatcher(async () => Response.json({ rows: [foreign] }))

    await dispatcher.alarm()

    expect(apiSelf.fetch).toHaveBeenCalledTimes(1)
    expect(fetchMock).not.toHaveBeenCalled()
    expect(errorSpy).toHaveBeenCalledWith(expect.stringContaining('queue_dispatcher_url_rejected'))
    errorSpy.mockRestore()
  })

  it('still rejects other wakeups on an origin that is not allowed when routing is on', async () => {
    const fetchMock = vi.fn(async () => new Response('{}'))
    vi.stubGlobal('fetch', fetchMock)
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    const foreign = row({ target: 'cron_sync_sub', body: null, url: 'https://attacker.example/functions/v1/triggers/queue_consumer/sync' })
    const { dispatcher, apiSelf } = createDispatcher(async () => Response.json({ rows: [foreign] }), { QUEUE_DO_ROUTING: 'on' })

    await dispatcher.alarm()

    expect(apiSelf.fetch).toHaveBeenCalledTimes(1)
    expect(fetchMock).not.toHaveBeenCalled()
    expect(errorSpy).toHaveBeenCalledWith(expect.stringContaining('queue_dispatcher_url_rejected'))
    errorSpy.mockRestore()
  })
})
