export const MAX_EVENT_BYTES = 16 * 1024
/** Longest a subscription lives before the client must reconnect through the worker, which re-checks the session and org access. */
export const MAX_SUBSCRIPTION_MS = 5 * 60 * 1000
/** Sockets this close to expiry are closed together, so one alarm wake serves several of them. */
const EXPIRY_BATCH_MS = 30 * 1000
/** A tenant can open many tabs, but one org object never fans out to an unbounded socket set. */
export const MAX_SUBSCRIBERS = 500
export const CONSOLE_EVENTS_PROTOCOL = 'capgo-console-events'
export const SESSION_EXPIRED_CODE = 4001

interface Attachment { expiresAt: number }

interface ConsoleEventsState {
  acceptWebSocket: (ws: WebSocket) => void
  getWebSockets: () => WebSocket[]
  setWebSocketAutoResponse?: (pair: unknown) => void
  storage: {
    getAlarm: () => Promise<number | null>
    setAlarm: (time: number) => Promise<void>
    deleteAlarm: () => Promise<void>
  }
}

type HibernatableSocket = WebSocket & { serializeAttachment: (value: unknown) => void, deserializeAttachment: () => unknown }

/**
 * Ephemeral org-scoped CLI events fanned out over hibernatable WebSockets; nothing is persisted.
 *
 * Idle subscribers cost nothing: the object hibernates between events, and client
 * pings are answered by the runtime (setWebSocketAutoResponse) without waking it.
 * Each socket expires MAX_SUBSCRIPTION_MS after it was opened (or earlier, at the
 * session expiry the worker passed), so a revoked session or lost org access stops
 * receiving events within that bound. Expiry is enforced on every publish and by an
 * alarm that only exists while sockets do.
 *
 * A plain class (not DurableObject from cloudflare:workers) so Node unit tests can import it.
 */
export class ConsoleEvents {
  constructor(private readonly ctx: ConsoleEventsState, _env?: unknown) {
    const Pair = (globalThis as { WebSocketRequestResponsePair?: new (request: string, response: string) => unknown }).WebSocketRequestResponsePair
    if (Pair)
      ctx.setWebSocketAutoResponse?.(new Pair('ping', 'pong'))
  }

  async fetch(request: Request): Promise<Response> {
    if (request.method === 'POST')
      return this.publish(request)
    if (request.headers.get('Upgrade')?.toLowerCase() !== 'websocket')
      return Response.json({ error: 'websocket_required' }, { status: 426 })

    const now = Date.now()
    const live = this.closeExpired(now)
    if (live.length >= MAX_SUBSCRIBERS)
      return Response.json({ error: 'too_many_subscribers' }, { status: 429 })
    const sessionExpiresAt = Number(request.headers.get('x-session-expires-at'))
    const expiresAt = Math.min(now + MAX_SUBSCRIPTION_MS, Number.isFinite(sessionExpiresAt) && sessionExpiresAt > 0 ? sessionExpiresAt : Infinity)

    const pair = new WebSocketPair()
    const [client, server] = Object.values(pair) as [WebSocket, HibernatableSocket]
    this.ctx.acceptWebSocket(server)
    server.serializeAttachment({ expiresAt } satisfies Attachment)
    await this.scheduleExpiry(expiresAt)
    return new Response(null, { status: 101, webSocket: client, headers: { 'Sec-WebSocket-Protocol': CONSOLE_EVENTS_PROTOCOL } } as ResponseInit)
  }

  private async publish(request: Request) {
    // Events are small notifications; refuse anything that could bloat every subscriber queue.
    if (Number(request.headers.get('content-length') ?? 0) > MAX_EVENT_BYTES)
      return Response.json({ error: 'event_too_large' }, { status: 413 })
    const body = await request.text()
    if (new TextEncoder().encode(body).byteLength > MAX_EVENT_BYTES)
      return Response.json({ error: 'event_too_large' }, { status: 413 })
    for (const socket of this.closeExpired(Date.now())) {
      try {
        socket.send(body)
      }
      catch {
        // A socket that cannot take a message (closing, broken peer) is dropped, never retried.
        safeClose(socket, 1011, 'send_failed')
      }
    }
    return Response.json({ status: 'ok' })
  }

  async alarm() {
    const live = this.closeExpired(Date.now() + EXPIRY_BATCH_MS)
    const next = Math.min(...live.map(expiryOf))
    if (Number.isFinite(next))
      await this.ctx.storage.setAlarm(next)
  }

  // Subscribers only listen; any message besides the auto-answered ping is a misbehaving client.
  async webSocketMessage(ws: WebSocket) {
    safeClose(ws, 1008, 'unexpected_message')
  }

  async webSocketClose(ws: WebSocket, code: number) {
    safeClose(ws, code === 1005 || code === 1006 ? 1000 : code, 'closed')
    await this.clearAlarmWhenIdle()
  }

  async webSocketError(ws: WebSocket) {
    safeClose(ws, 1011, 'error')
    await this.clearAlarmWhenIdle()
  }

  /** Closes sockets expiring at or before `cutoff`, returning the rest. */
  private closeExpired(cutoff: number): WebSocket[] {
    const live: WebSocket[] = []
    for (const socket of this.ctx.getWebSockets()) {
      if (expiryOf(socket) <= cutoff)
        safeClose(socket, SESSION_EXPIRED_CODE, 'session_expired')
      else
        live.push(socket)
    }
    return live
  }

  private async scheduleExpiry(expiresAt: number) {
    const current = await this.ctx.storage.getAlarm()
    if (current === null || current > expiresAt)
      await this.ctx.storage.setAlarm(expiresAt)
  }

  private async clearAlarmWhenIdle() {
    if (this.ctx.getWebSockets().length === 0)
      await this.ctx.storage.deleteAlarm()
  }
}

function expiryOf(socket: WebSocket): number {
  const attachment = (socket as HibernatableSocket).deserializeAttachment?.() as Attachment | null | undefined
  // A socket without a recorded expiry is treated as expired rather than living forever.
  return typeof attachment?.expiresAt === 'number' ? attachment.expiresAt : 0
}

function safeClose(socket: WebSocket, code: number, reason: string) {
  try {
    socket.close(code, reason)
  }
  catch {
    // Already closed.
  }
}
