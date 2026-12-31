import { getEventListeners } from 'node:events'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { SESSION_STORAGE_KEY } from '../src/services/consoleAuth'
import { createConsoleClient, FunctionsFetchError, FunctionsHttpError } from '../src/services/consoleClient'
import { fakeJwt, memoryStorage } from './console-auth-fixtures'

const fetchMock = vi.fn()

function client(token: string | null = fakeJwt({ sub: 'user-1' })) {
  const storage = memoryStorage()
  if (token)
    storage.setItem(SESSION_STORAGE_KEY, JSON.stringify({ access_token: token, refresh_token: 'refresh', expires_at: Math.floor(Date.now() / 1000) + 3600, user: { id: 'user-1' } }))
  vi.stubGlobal('localStorage', storage)
  return createConsoleClient()
}

function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })
}

beforeEach(() => {
  vi.stubEnv('VITE_API_HOST', 'https://api.example.com')
  vi.stubGlobal('fetch', fetchMock)
  fetchMock.mockReset()
})
afterEach(() => {
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
})

describe('console client transport', () => {
  it('replays a recorded table query through the Capgo API with the session bearer', async () => {
    fetchMock.mockResolvedValue(jsonResponse({ data: [{ id: 'app-1' }], error: null, count: 1, status: 200 }))
    const token = fakeJwt({ sub: 'user-1' })
    const result = await client(token).from('apps').select('id', { count: 'exact' }).eq('owner_org', 'org-1').order('name').limit(10)

    expect(result).toEqual({ data: [{ id: 'app-1' }], error: null, count: 1, status: 200 })
    const [url, init] = fetchMock.mock.calls[0]
    expect(url).toBe('https://api.example.com/private/console/query')
    expect(new Headers(init.headers).get('Authorization')).toBe(`Bearer ${token}`)
    expect(JSON.parse(init.body)).toEqual({
      kind: 'table',
      name: 'apps',
      args: [],
      operations: [
        { method: 'select', args: ['id', { count: 'exact' }] },
        { method: 'eq', args: ['owner_org', 'org-1'] },
        { method: 'order', args: ['name'] },
        { method: 'limit', args: [10] },
      ],
    })
  })

  it('drops trailing undefined arguments so server defaults still apply', async () => {
    fetchMock.mockResolvedValue(jsonResponse({ data: [], error: null, count: null, status: 200 }))
    await client().from('apps').select('id', undefined as any).order('name', undefined as any).range(0, 9)
    const [, init] = fetchMock.mock.calls[0]
    expect(JSON.parse(init.body).operations).toEqual([
      { method: 'select', args: ['id'] },
      { method: 'order', args: ['name'] },
      { method: 'range', args: [0, 9] },
    ])
  })

  it('sends rpc arguments and forwards the abort signal', async () => {
    fetchMock.mockResolvedValue(jsonResponse({ data: true, error: null, count: null, status: 200 }))
    const controller = new AbortController()
    const result = await client().rpc('is_paying_org', { orgid: 'org-1' }).abortSignal(controller.signal)

    expect(result.data).toBe(true)
    const [, init] = fetchMock.mock.calls[0]
    expect(init.signal).toBe(controller.signal)
    expect(JSON.parse(init.body)).toMatchObject({ kind: 'rpc', name: 'is_paying_org', args: [{ orgid: 'org-1' }] })
  })

  it('keeps PostgREST error details so callers can match codes', async () => {
    fetchMock.mockResolvedValue(jsonResponse({ data: null, error: { message: 'duplicate key', code: '23505', details: null, hint: null }, count: null, status: 409 }))
    const result = await client().from('apps').insert({ app_id: 'dup' } as any)
    expect(result.data).toBeNull()
    expect(result.error).toBeInstanceOf(Error)
    expect(result.error).toMatchObject({ message: 'duplicate key', code: '23505' })
  })

  it('throws on throwOnError like the SDK', async () => {
    fetchMock.mockResolvedValue(jsonResponse({ data: null, error: { message: 'denied', code: '42501' }, count: null, status: 403 }))
    await expect(client().from('apps').select('id').throwOnError()).rejects.toMatchObject({ code: '42501' })
  })

  it('surfaces API failures as FunctionsHttpError and network failures as FunctionsFetchError', async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse({ error: 'unsupported_query' }, 403))
    const denied = await client().from('secret_table' as any).select('*')
    expect(denied.error).toBeInstanceOf(FunctionsHttpError)
    expect(denied.status).toBe(403)

    fetchMock.mockRejectedValueOnce(new TypeError('Failed to fetch'))
    const offline = await client().functions.invoke('private/anything', { body: { a: 1 } })
    expect(offline.error).toBeInstanceOf(FunctionsFetchError)
  })

  it('retries read queries after a network drop or a 503, never mutations', async () => {
    fetchMock
      .mockRejectedValueOnce(new TypeError('Failed to fetch'))
      .mockResolvedValueOnce(jsonResponse({ error: 'booting' }, 503))
      .mockResolvedValueOnce(jsonResponse({ data: [{ id: 'org-1' }], error: null, count: null, status: 200 }))
    const read = await client().rpc('get_orgs_v7')
    expect(read.data).toEqual([{ id: 'org-1' }])
    expect(fetchMock).toHaveBeenCalledTimes(3)

    fetchMock.mockReset()
    fetchMock.mockResolvedValueOnce(jsonResponse({ error: 'booting' }, 503))
    const write = await client().from('apps').update({ name: 'x' } as any).eq('id', 'app-1')
    expect(write.error).toBeInstanceOf(FunctionsHttpError)
    expect(fetchMock).toHaveBeenCalledTimes(1)

    // An RPC that mutates is never replayed either, whatever its arguments.
    fetchMock.mockReset()
    fetchMock.mockResolvedValueOnce(jsonResponse({ error: 'booting' }, 503))
    const rpcWrite = await client().rpc('transfer_app', { p_app_id: 'app-1' } as any)
    expect(rpcWrite.error).toBeInstanceOf(FunctionsHttpError)
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('omits the bearer when there is no session', async () => {
    fetchMock.mockResolvedValue(jsonResponse({ data: true, error: null, count: null, status: 200 }))
    await client(null).rpc('is_not_deleted', { email_check: 'a@b.c' })
    const [, init] = fetchMock.mock.calls[0]
    expect(new Headers(init.headers).has('Authorization')).toBe(false)
  })

  it('routes storage calls to the image endpoints with raw bytes for uploads', async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse({ data: { signedUrl: 'https://api.example.com/private/console/images/read?path=a&token=t' }, error: null }))
    const signed = await client().storage.from('images').createSignedUrl('org/logo.png', 60)
    expect(signed.data?.signedUrl).toContain('/private/console/images/read')
    expect(fetchMock.mock.calls[0][0]).toBe('https://api.example.com/private/console/images/sign')

    fetchMock.mockResolvedValueOnce(jsonResponse({ data: { path: 'org/logo.png' }, error: null }))
    const blob = new Blob(['png-bytes'], { type: 'image/png' })
    await client().storage.from('images').upload('org/logo.png', blob, { contentType: 'image/png', upsert: true })
    const [url, init] = fetchMock.mock.calls[1]
    expect(url).toBe('https://api.example.com/private/console/images/upload')
    expect(init.body).toBe(blob)
    const headers = new Headers(init.headers)
    expect(headers.get('x-image-path')).toBe('org/logo.png')
    expect(headers.get('x-image-upsert')).toBe('true')
    expect(headers.get('Content-Type')).toBe('image/png')

    expect(() => client().storage.from('other')).toThrow('Unsupported console storage bucket')
  })
})

describe('console client events', () => {
  class FakeWebSocket extends EventTarget {
    static OPEN = 1
    static instances: FakeWebSocket[] = []
    readyState = 0
    sent: string[] = []
    constructor(public url: string, public protocols: string[]) {
      super()
      FakeWebSocket.instances.push(this)
    }

    send(message: string) {
      this.sent.push(message)
    }

    open() {
      this.readyState = FakeWebSocket.OPEN
      this.dispatchEvent(new Event('open'))
    }

    message(data: string) {
      this.dispatchEvent(Object.assign(new Event('message'), { data }))
    }

    close(code = 1000) {
      this.readyState = 3
      this.dispatchEvent(Object.assign(new Event('close'), { code }))
    }
  }

  describe('event reconnects', () => {
    beforeEach(() => {
      vi.useFakeTimers()
      FakeWebSocket.instances = []
      vi.stubGlobal('WebSocket', FakeWebSocket)
      vi.stubGlobal('window', Object.assign(new EventTarget(), { location: new URL('https://example.com') }))
    })

    afterEach(() => {
      vi.useRealTimers()
    })

    const advance = (ms = 0) => vi.advanceTimersByTimeAsync(ms)
    const online = () => window.dispatchEvent(new Event('online'))

    it('wakes once during backoff and ignores online while connecting or open', async () => {
      const status = vi.fn()
      const channel = createConsoleClient({ persistSession: false }).channel('cli-events:org:a').subscribe(status)
      await advance()
      const sockets = FakeWebSocket.instances
      sockets[0].open()
      sockets[0].close(1006)
      await advance(100)
      expect(getEventListeners(window, 'online')).toHaveLength(1)
      online()
      online()
      await advance()
      expect(getEventListeners(window, 'online')).toHaveLength(0)
      expect(vi.getTimerCount()).toBe(0)
      expect(sockets).toHaveLength(2)
      online()
      await advance(2500)
      sockets[1].open()
      online()
      await advance()
      expect(sockets).toHaveLength(2)
      expect(status.mock.calls.flat()).toEqual(['SUBSCRIBED', 'CHANNEL_ERROR', 'SUBSCRIBED'])
      await channel.unsubscribe()
      await advance()
      expect(vi.getTimerCount()).toBe(0)
    })

    it('keeps the original retry after a false online hint and backs off on server failures', async () => {
      const channel = createConsoleClient({ persistSession: false }).channel('cli-events:org:a').subscribe(vi.fn())
      await advance()
      const sockets = FakeWebSocket.instances
      sockets[0].close(1006)
      await advance(500)
      online()
      await advance(100)
      sockets[1].close(1006)
      await advance()
      online()
      await advance(1399)
      expect(sockets).toHaveLength(2)
      await advance(1)
      expect(sockets).toHaveLength(3)
      for (const delay of [4000, 8000, 16000, 30000, 30000]) {
        const count = sockets.length
        sockets[count - 1].close(1011)
        await advance(delay - 1)
        expect(sockets).toHaveLength(count)
        await advance(1)
        expect(sockets).toHaveLength(count + 1)
        expect(getEventListeners(window, 'online')).toHaveLength(0)
      }
      await channel.unsubscribe()
      await advance()
      expect(vi.getTimerCount()).toBe(0)
    })

    it('retries by timer without a browser window', async () => {
      vi.stubGlobal('window', undefined)
      const channel = createConsoleClient({ persistSession: false }).channel('cli-events:org:a').subscribe(vi.fn())
      await advance()
      FakeWebSocket.instances[0].close(1006)
      await advance(2000)
      expect(FakeWebSocket.instances).toHaveLength(2)
      await channel.unsubscribe()
    })

    it.each([1000, 4001])('preserves the one-second wait after a planned close (%i)', async (code) => {
      const channel = createConsoleClient({ persistSession: false }).channel('cli-events:org:a').subscribe(vi.fn())
      await advance()
      const sockets = FakeWebSocket.instances
      sockets[0].open()
      sockets[0].close(code)
      await advance()
      online()
      await advance(999)
      expect(sockets).toHaveLength(1)
      await advance(1)
      expect(sockets).toHaveLength(2)
      await channel.unsubscribe()
    })

    it('cancels the old org wait and reports CLOSED before the replacement subscribes', async () => {
      const api = createConsoleClient({ persistSession: false })
      const statuses: string[] = []
      const old = api.channel('cli-events:org:a').subscribe(status => statuses.push(status))
      await advance()
      const sockets = FakeWebSocket.instances
      sockets[0].close(1006)
      await advance()
      void api.removeChannel(old)
      const next = api.channel('cli-events:org:b').subscribe(status => statuses.push(status))
      await advance()
      expect(getEventListeners(window, 'online')).toHaveLength(0)
      expect(vi.getTimerCount()).toBe(0)
      expect(sockets[1].url).toContain('org_id=b')
      sockets[1].open()
      online()
      await advance(30000)
      expect(sockets).toHaveLength(2)
      expect(statuses).toEqual(['CHANNEL_ERROR', 'CLOSED', 'SUBSCRIBED'])
      await next.unsubscribe()
    })
  })

  it('subscribes over a WebSocket carrying the session as a subprotocol and delivers events', async () => {
    FakeWebSocket.instances = []
    vi.stubGlobal('WebSocket', FakeWebSocket)
    const token = fakeJwt({ sub: 'user-1' })
    const statuses: string[] = []
    const payloads: unknown[] = []
    const channel = client(token).channel('cli-events:org:00000000-0000-4000-8000-000000000001')
    channel.on('broadcast', { event: 'cli-activity' }, message => payloads.push(message.payload)).subscribe(status => statuses.push(status))

    await vi.waitFor(() => expect(FakeWebSocket.instances).toHaveLength(1))
    const socket = FakeWebSocket.instances[0]
    expect(socket.url).toBe('wss://api.example.com/private/console/events?org_id=00000000-0000-4000-8000-000000000001')
    expect(socket.protocols).toEqual(['capgo-console-events', `bearer.${token}`])
    expect(fetchMock).not.toHaveBeenCalled()

    socket.open()
    socket.message('pong')
    socket.message('{"event":"upload"}')
    expect(statuses).toEqual(['SUBSCRIBED'])
    expect(payloads).toEqual([{ event: 'upload' }])

    await channel.unsubscribe()
    await vi.waitFor(() => expect(statuses).toContain('CLOSED'))
    expect(FakeWebSocket.instances).toHaveLength(1)
  })
})
