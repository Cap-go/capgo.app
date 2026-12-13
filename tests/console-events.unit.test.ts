import type { DurableObjectNamespace } from '@cloudflare/workers-types'
import { Hono } from 'hono'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ConsoleEvents, MAX_EVENT_BYTES, MAX_SUBSCRIBERS, MAX_SUBSCRIPTION_MS, SESSION_EXPIRED_CODE } from '../cloudflare_workers/api/console_events'
import { app as consoleDataApp, consoleEventsAuthorization, fetchConsoleEventsSubscription, isTransientConsoleEventsError } from '../supabase/functions/_backend/private/console_data'
import { onError } from '../supabase/functions/_backend/utils/on_error'

class FakeSocket {
  attachment: unknown = null
  sent: string[] = []
  closed: { code: number, reason: string } | null = null
  failSend = false
  serializeAttachment(value: unknown) {
    this.attachment = structuredClone(value)
  }

  deserializeAttachment() {
    return this.attachment
  }

  send(message: string) {
    if (this.failSend)
      throw new Error('closed')
    this.sent.push(message)
  }

  close(code: number, reason: string) {
    this.closed ??= { code, reason }
  }
}

function state() {
  const sockets: FakeSocket[] = []
  let alarm: number | null = null
  const ctx = {
    acceptWebSocket: (ws: WebSocket) => sockets.push(ws as unknown as FakeSocket),
    getWebSockets: () => sockets.filter(socket => !socket.closed) as unknown as WebSocket[],
    setWebSocketAutoResponse: vi.fn(),
    storage: {
      getAlarm: async () => alarm,
      setAlarm: async (time: number) => {
        alarm = time
      },
      deleteAlarm: async () => {
        alarm = null
      },
    },
  }
  return { ctx, sockets, alarm: () => alarm }
}

function subscribe(object: ConsoleEvents, sessionExpiresAt?: number) {
  const headers: Record<string, string> = { Upgrade: 'websocket' }
  if (sessionExpiresAt)
    headers['x-session-expires-at'] = String(sessionExpiresAt)
  return object.fetch(new Request('https://console-events/subscribe', { headers }))
}

function publish(object: ConsoleEvents, body: string) {
  return object.fetch(new Request('https://console-events/broadcast', { method: 'POST', body }))
}

beforeEach(() => {
  vi.useFakeTimers({ now: 1_000_000 })
  vi.stubGlobal('WebSocketPair', class {
    0 = new FakeSocket()
    1 = new FakeSocket()
  })
  // Node's Response refuses status 101; keep the upgrade observable for the assertions.
  const NodeResponse = Response
  vi.stubGlobal('Response', class extends NodeResponse {
    upgraded: boolean
    constructor(body?: BodyInit | null, init?: ResponseInit & { webSocket?: unknown }) {
      super(body, init?.status === 101 ? { ...init, status: 200 } : init)
      this.upgraded = init?.status === 101
    }
  })
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('consoleEvents durable object', () => {
  it('accepts hibernatable sockets and fans out each event to all of them', async () => {
    const { ctx, sockets } = state()
    const object = new ConsoleEvents(ctx)
    const first = await subscribe(object) as Response & { upgraded: boolean }
    await subscribe(object)
    expect(first.upgraded).toBe(true)
    expect(first.headers.get('Sec-WebSocket-Protocol')).toBe('capgo-console-events')
    expect(sockets).toHaveLength(2)

    const response = await publish(object, '{"event":"upload"}')
    expect(response.status).toBe(200)
    expect(sockets.map(socket => socket.sent)).toEqual([['{"event":"upload"}'], ['{"event":"upload"}']])
  })

  it('refuses non-upgrade subscriptions and oversized events', async () => {
    const { ctx, sockets } = state()
    const object = new ConsoleEvents(ctx)
    expect((await object.fetch(new Request('https://console-events/subscribe'))).status).toBe(426)
    await subscribe(object)
    expect((await publish(object, 'x'.repeat(MAX_EVENT_BYTES + 1))).status).toBe(413)
    // Byte length, not string length, is what bounds the payload.
    expect((await publish(object, 'é'.repeat(MAX_EVENT_BYTES / 2 + 1))).status).toBe(413)
    expect(sockets[0].sent).toEqual([])
  })

  it('closes subscriptions after the revalidation bound instead of delivering to them', async () => {
    const { ctx, sockets, alarm } = state()
    const object = new ConsoleEvents(ctx)
    await subscribe(object)
    expect(alarm()).toBe(Date.now() + MAX_SUBSCRIPTION_MS)

    vi.setSystemTime(Date.now() + MAX_SUBSCRIPTION_MS)
    await publish(object, '{}')
    expect(sockets[0].sent).toEqual([])
    expect(sockets[0].closed?.code).toBe(SESSION_EXPIRED_CODE)
  })

  it('never outlives the session expiry the worker passed', async () => {
    const { ctx, sockets, alarm } = state()
    const object = new ConsoleEvents(ctx)
    await subscribe(object, Date.now() + 1000)
    expect(alarm()).toBe(Date.now() + 1000)
    vi.setSystemTime(Date.now() + 1000)
    await publish(object, '{}')
    expect(sockets[0].closed?.code).toBe(SESSION_EXPIRED_CODE)
  })

  it('expires idle sockets from an alarm that only runs while sockets exist', async () => {
    const { ctx, sockets, alarm } = state()
    const object = new ConsoleEvents(ctx)
    await subscribe(object)
    vi.setSystemTime(Date.now() + MAX_SUBSCRIPTION_MS - 60_000)
    await subscribe(object)

    vi.setSystemTime(Date.now() + 60_000)
    await object.alarm()
    expect(sockets[0].closed?.code).toBe(SESSION_EXPIRED_CODE)
    expect(sockets[1].closed).toBeNull()
    expect(alarm()).toBe(Date.now() + MAX_SUBSCRIPTION_MS - 60_000)

    vi.setSystemTime(alarm()!)
    await object.alarm()
    expect(sockets[1].closed?.code).toBe(SESSION_EXPIRED_CODE)

    await object.webSocketClose(sockets[1] as unknown as WebSocket, SESSION_EXPIRED_CODE)
    expect(alarm()).toBeNull()
  })

  it('drops sockets that fail to take a message and closes chatty clients', async () => {
    const { ctx, sockets } = state()
    const object = new ConsoleEvents(ctx)
    await subscribe(object)
    await subscribe(object)
    sockets[0].failSend = true
    await publish(object, '{}')
    expect(sockets[0].closed?.code).toBe(1011)
    expect(sockets[1].sent).toEqual(['{}'])

    object.webSocketMessage(sockets[1] as unknown as WebSocket)
    expect(sockets[1].closed?.code).toBe(1008)
  })

  it('caps the subscribers of one organization', async () => {
    const { ctx } = state()
    const object = new ConsoleEvents(ctx)
    for (let index = 0; index < MAX_SUBSCRIBERS; index++)
      await subscribe(object)
    expect((await subscribe(object)).status).toBe(429)
  })
})

describe('console events authorization', () => {
  it('prefers the Authorization header and falls back to the bearer subprotocol', () => {
    expect(consoleEventsAuthorization('Bearer header', 'capgo-console-events, bearer.proto')).toBe('Bearer header')
    expect(consoleEventsAuthorization(undefined, 'capgo-console-events, bearer.a.b.c')).toBe('Bearer a.b.c')
    expect(consoleEventsAuthorization(undefined, 'capgo-console-events')).toBeUndefined()
    expect(consoleEventsAuthorization(undefined, undefined)).toBeUndefined()
  })
})

describe('console events route error alerting', () => {
  afterEach(() => {
    vi.unstubAllEnvs()
  })

  it('returns 503 without triggering a Discord alert when a non-WebSocket client hits /events', async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response(null, { status: 204 }))
    vi.stubGlobal('fetch', fetchMock)
    vi.stubEnv('DISCORD_ALERT', 'https://discord.test/webhook')
    vi.stubEnv('ENV_NAME', 'capgo_api-prod')

    const parent = new Hono()
    parent.onError(onError('api'))
    parent.route('/private/console', consoleDataApp)

    const response = await parent.request('https://api.capgo.app/private/console/events?org_id=00000000-0000-4000-8000-000000000001')
    expect(response.status).toBe(503)
    expect(await response.json()).toMatchObject({
      error: 'events_unavailable',
      message: 'Console events are unavailable',
    })
    expect(fetchMock).not.toHaveBeenCalled()
  })

  it('classifies transient Durable Object connection drops cleanly', () => {
    expect(isTransientConsoleEventsError(Object.assign(new Error('Network connection lost.'), { retryable: true }))).toBe(true)
    expect(isTransientConsoleEventsError(Object.assign(new Error('reset'), { durableObjectReset: true }))).toBe(true)
    expect(isTransientConsoleEventsError(Object.assign(new Error('overloaded'), { overloaded: true }))).toBe(true)
    expect(isTransientConsoleEventsError(new Error('Network connection lost.'))).toBe(true)
    expect(isTransientConsoleEventsError(new Error('Durable Object reset because its code was updated'))).toBe(true)
    expect(isTransientConsoleEventsError(new Error('The Durable Object moved to a different machine'))).toBe(true)
    expect(isTransientConsoleEventsError(new Error('internal error; reference = 0123abcd4567ef890123abcd'))).toBe(true)
    expect(isTransientConsoleEventsError(new Error('Unexpected database syntax error'))).toBe(false)
    expect(isTransientConsoleEventsError(null)).toBe(false)
  })

  it('retries a transient Durable Object internal error once with a fresh stub', async () => {
    const okResponse = new Response(null, { status: 200 })
    const firstFetch = vi.fn().mockRejectedValueOnce(new Error('internal error; reference = fake1234567890abcdef1234'))
    const secondFetch = vi.fn().mockResolvedValueOnce(okResponse)
    const get = vi.fn()
      .mockReturnValueOnce({ fetch: firstFetch })
      .mockReturnValueOnce({ fetch: secondFetch })
    const idFromName = vi.fn((name: string) => ({ name }))
    const namespace = { idFromName, get } as unknown as DurableObjectNamespace

    const response = await fetchConsoleEventsSubscription(namespace, '00000000-0000-4000-8000-000000000001', { Upgrade: 'websocket' })
    expect(response).toBe(okResponse)
    expect(idFromName).toHaveBeenCalledTimes(2)
    expect(get).toHaveBeenCalledTimes(2)
    expect(firstFetch).toHaveBeenCalledTimes(1)
    expect(secondFetch).toHaveBeenCalledTimes(1)
  })

  it('does not retry non-transient Durable Object subscription errors', async () => {
    const fetch = vi.fn().mockRejectedValueOnce(new Error('Unexpected database syntax error'))
    const get = vi.fn().mockReturnValue({ fetch })
    const idFromName = vi.fn((name: string) => ({ name }))
    const namespace = { idFromName, get } as unknown as DurableObjectNamespace

    await expect(fetchConsoleEventsSubscription(namespace, '00000000-0000-4000-8000-000000000001', { Upgrade: 'websocket' }))
      .rejects
      .toThrow('Unexpected database syntax error')
    expect(get).toHaveBeenCalledTimes(1)
    expect(fetch).toHaveBeenCalledTimes(1)
  })
})
