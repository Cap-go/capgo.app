// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createApp, nextTick } from 'vue'
import BuildLiveProgress from '../src/components/dashboard/BuildLiveProgress.vue'

const read = vi.fn()
const invoke = vi.fn()
vi.mock('~/services/console', () => ({
  useConsole: () => ({
    from: () => ({ select: () => ({ eq: () => ({ maybeSingle: read }) }) }),
  }),
}))
vi.mock('~/services/capgoApi', () => ({ invokeCapgoApi: (...args: unknown[]) => invoke(...args) }))
vi.mock('~/stores/organization', () => ({ useOrganizationStore: () => ({}) }))
vi.mock('vue-i18n', () => ({ useI18n: () => ({ t: (key: string) => key }) }))
vi.mock('~/services/tracking', () => ({ sendEvent: vi.fn() }))

const sockets: Stream[] = []

class Stream extends EventTarget {
  static CONNECTING = 0
  static OPEN = 1
  static CLOSING = 2
  static CLOSED = 3
  readyState = 0
  sent: unknown[] = []

  constructor() {
    super()
    sockets.push(this)
  }

  open() {
    this.readyState = Stream.OPEN
    this.dispatchEvent(new Event('open'))
  }

  send(data: string) {
    this.sent.push(JSON.parse(data))
  }

  receive(data: unknown) {
    this.dispatchEvent(new MessageEvent('message', { data: JSON.stringify(data) }))
  }

  close() {
    this.readyState = 3
    this.dispatchEvent(new Event('close'))
  }
}

const token = { data: { logs_url: 'https://example.com/build_logs_direct/job-1', logs_token: 'test' } }
const running = { status: 'running', created_at: '2026-01-01T00:00:00Z', builder_job_id: 'job-1' }
const replay = { type: 'heartbeat', lastId: 0 }

describe('BuildLiveProgress stream', () => {
  const finished = vi.fn()
  let app: ReturnType<typeof createApp>
  let container: HTMLDivElement

  beforeEach(() => {
    vi.useFakeTimers()
    vi.stubGlobal('WebSocket', Stream)
    read.mockResolvedValue({ data: running })
    invoke.mockResolvedValue(token)
    container = document.createElement('div')
    app = createApp(BuildLiveProgress, {
      appId: 'com.example.app',
      buildId: 'build-1',
      platform: 'ios',
      onFinished: finished,
    })
    app.component('Spinner', { render: () => null })
  })

  afterEach(() => {
    if (container.hasChildNodes())
      app.unmount()
    sockets.length = 0
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'visible' })
    vi.unstubAllGlobals()
    vi.useRealTimers()
    vi.restoreAllMocks()
    vi.resetAllMocks()
  })

  async function mount() {
    app.mount(container)
    await vi.advanceTimersByTimeAsync(0)
  }

  it('syncs on open, then sends the latest cursor every 25s while status polls stay at 3s', async () => {
    await mount()
    const ws = sockets[0]
    await vi.advanceTimersByTimeAsync(30_000)
    expect(ws.sent).toEqual([])
    expect(read).toHaveBeenCalledTimes(11)

    ws.open()
    expect(ws.sent).toEqual([replay])
    ws.receive({ type: 'status', id: 7, status: 'running' })
    await vi.advanceTimersByTimeAsync(24_999)
    expect(ws.sent).toEqual([replay])
    await vi.advanceTimersByTimeAsync(1)
    expect(ws.sent).toEqual([replay, { type: 'heartbeat', lastId: 7 }])
    ws.receive({ type: 'status', id: 8, status: 'running' })
    await vi.advanceTimersByTimeAsync(25_000)
    expect(ws.sent).toHaveLength(3)
    expect(ws.sent[2]).toEqual({ type: 'heartbeat', lastId: 8 })
    app.unmount()
    expect(ws.readyState).toBe(3)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('replays on reconnect and applies a pushed outcome before the next heartbeat', async () => {
    await mount()
    const first = sockets[0]
    first.open()
    first.receive({ type: 'status', id: 2, status: 'running' })
    first.close()
    await vi.advanceTimersByTimeAsync(1999)
    expect(sockets).toHaveLength(1)
    await vi.advanceTimersByTimeAsync(1)
    const second = sockets[1]
    second.open()
    expect(second.sent).toEqual([{ type: 'heartbeat', lastId: 2 }])
    second.receive({ type: 'batch_messages', messages: [{ type: 'status', id: 1, status: 'failed' }] })
    await nextTick()
    expect(finished).not.toHaveBeenCalled()
    second.receive({ type: 'status', id: 3, status: 'succeeded' })
    await nextTick()
    expect(finished.mock.calls).toEqual([['success']])
    expect(second.readyState).toBe(3)
    read.mockResolvedValue({ data: { ...running, status: 'succeeded', completed_at: new Date().toISOString() } })
    await vi.advanceTimersByTimeAsync(30_000)
    expect(read).toHaveBeenCalledTimes(2)
    expect(sockets).toHaveLength(2)
    expect(vi.getTimerCount()).toBe(0)
  })

  it.each([10, 15, 20, 30])('stays connected after at most one reconnect with a %is idle cutoff', async (seconds) => {
    vi.stubGlobal('WebSocket', class extends Stream {
      idleTimer?: ReturnType<typeof setTimeout>

      constructor() {
        super()
        queueMicrotask(() => this.open())
      }

      send(data: string) {
        super.send(data)
        this.receive({ type: 'heartbeat_response', status: 'ok' })
        clearTimeout(this.idleTimer)
        this.idleTimer = setTimeout(() => this.close(), seconds * 1000)
      }

      close() {
        clearTimeout(this.idleTimer)
        super.close()
      }
    })
    await mount()
    await vi.advanceTimersByTimeAsync(120_000)
    expect(sockets).toHaveLength(seconds < 25 ? 2 : 1)
    expect(sockets.at(-1)?.readyState).toBe(Stream.OPEN)
    expect(sockets.at(-1)?.sent[0]).toEqual(replay)
    if (seconds < 25) {
      // The replacement opens after the 2s backoff and uses 2s keepalives.
      const connectedSeconds = 120 - seconds - 2
      expect(sockets[1].sent).toHaveLength(1 + Math.floor(connectedSeconds / 2))
    }
    expect(read).toHaveBeenCalledTimes(41)
    app.unmount()
    expect(vi.getTimerCount()).toBe(0)
  })

  it('finishes from polling when a silent connection delivers neither messages nor a close event', async () => {
    await mount()
    const ws = sockets[0]
    ws.open()
    await vi.advanceTimersByTimeAsync(31_000)
    expect(sockets).toHaveLength(1)
    read.mockResolvedValue({ data: { ...running, status: 'failed', completed_at: new Date().toISOString() } })
    await vi.advanceTimersByTimeAsync(2000)
    expect(finished.mock.calls).toEqual([['failure']])
    expect(ws.readyState).toBe(3)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('still receives pushes when a suspended tab runs intervals only once a minute', async () => {
    const interval = setInterval
    vi.stubGlobal('setInterval', (callback: () => void, delay: number) => interval(callback, Math.max(delay, 60_000)))
    await mount()
    const ws = sockets[0]
    ws.open()
    ws.receive({ type: 'status', id: 4, status: 'running' })
    await vi.advanceTimersByTimeAsync(60_000)
    expect(ws.sent).toEqual([replay, { type: 'heartbeat', lastId: 4 }])
    ws.receive({ type: 'status', id: 5, status: 'failed' })
    await nextTick()
    expect(finished.mock.calls).toEqual([['failure']])
    expect(ws.readyState).toBe(3)
  })

  it('keeps bounded reconnect delays through token failures and sockets that deliver no data', async () => {
    vi.spyOn(console, 'info').mockImplementation(() => {})
    invoke.mockRejectedValueOnce(new Error('offline'))
    await mount()
    for (const [index, delay] of [2000, 4000, 6000, 8000, 10_000].entries()) {
      await vi.advanceTimersByTimeAsync(delay - 1)
      expect(sockets).toHaveLength(index)
      await vi.advanceTimersByTimeAsync(1)
      const ws = sockets[index]
      ws.open()
      expect(ws.sent).toEqual([replay])
      ws.close()
    }
    await vi.advanceTimersByTimeAsync(30_000)
    expect(invoke).toHaveBeenCalledTimes(6)
    expect(read).toHaveBeenCalledTimes(21)
    window.dispatchEvent(new Event('online'))
    await vi.advanceTimersByTimeAsync(0)
    expect(invoke).toHaveBeenCalledTimes(7)
    expect(sockets).toHaveLength(6)
    app.unmount()
    expect(vi.getTimerCount()).toBe(0)
  })

  it('still sends 49 keepalives over 20 stable minutes when no recovery event fires', async () => {
    await mount()
    const ws = sockets[0]
    ws.open()
    ws.receive({ type: 'status', id: 1, status: 'running' })
    await vi.advanceTimersByTimeAsync(1_200_000)
    expect(ws.sent).toHaveLength(49)
    app.unmount()
    expect(vi.getTimerCount()).toBe(0)
  })

  it('probes the open socket on foreground and network recovery without changing the 25s cadence', async () => {
    await mount()
    const ws = sockets[0]
    ws.open()
    ws.receive({ type: 'status', id: 7, status: 'running' })
    await vi.advanceTimersByTimeAsync(10_000)
    expect(ws.sent).toEqual([replay])

    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' })
    document.dispatchEvent(new Event('visibilitychange'))
    expect(ws.sent).toEqual([replay])

    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'visible' })
    document.dispatchEvent(new Event('visibilitychange'))
    expect(ws.sent).toEqual([replay, { type: 'heartbeat', lastId: 7 }])

    window.dispatchEvent(new Event('online'))
    expect(ws.sent).toHaveLength(3)
    const ignored = new Event('pageshow') as PageTransitionEvent
    Object.defineProperty(ignored, 'persisted', { value: false })
    window.dispatchEvent(ignored)
    expect(ws.sent).toHaveLength(3)
    const restored = new Event('pageshow') as PageTransitionEvent
    Object.defineProperty(restored, 'persisted', { value: true })
    window.dispatchEvent(restored)
    expect(ws.sent).toHaveLength(4)

    await vi.advanceTimersByTimeAsync(25_000)
    expect(ws.sent).toHaveLength(5)
    expect(ws.sent[4]).toEqual({ type: 'heartbeat', lastId: 7 })
    const removeWindow = vi.spyOn(window, 'removeEventListener')
    const removeDocument = vi.spyOn(document, 'removeEventListener')
    app.unmount()
    expect(removeWindow).toHaveBeenCalledWith('online', expect.any(Function))
    expect(removeWindow).toHaveBeenCalledWith('pageshow', expect.any(Function))
    expect(removeDocument).toHaveBeenCalledWith('visibilitychange', expect.any(Function))
    window.dispatchEvent(new Event('online'))
    document.dispatchEvent(new Event('visibilitychange'))
    expect(ws.sent).toHaveLength(5)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('reconnects at once when recovery finds a silent drop that never fired close', async () => {
    await mount()
    const first = sockets[0]
    first.open()
    first.receive({ type: 'status', id: 2, status: 'running' })
    first.readyState = 3
    window.dispatchEvent(new Event('online'))
    await vi.advanceTimersByTimeAsync(1999)
    expect(sockets).toHaveLength(1)
    await vi.advanceTimersByTimeAsync(1)
    const second = sockets[1]
    second.open()
    expect(second.sent).toEqual([{ type: 'heartbeat', lastId: 2 }])
    await vi.advanceTimersByTimeAsync(2000)
    expect(second.sent).toEqual([{ type: 'heartbeat', lastId: 2 }, { type: 'heartbeat', lastId: 2 }])
    app.unmount()
    expect(vi.getTimerCount()).toBe(0)
  })

  it('retries after token failures spend the reconnect budget and the network returns', async () => {
    vi.spyOn(console, 'info').mockImplementation(() => {})
    invoke.mockRejectedValue(new Error('offline'))
    await mount()
    for (const delay of [2000, 4000, 6000, 8000, 10_000])
      await vi.advanceTimersByTimeAsync(delay)
    expect(invoke).toHaveBeenCalledTimes(6)
    expect(sockets).toHaveLength(0)
    invoke.mockResolvedValue(token)
    window.dispatchEvent(new Event('online'))
    await vi.advanceTimersByTimeAsync(0)
    expect(invoke).toHaveBeenCalledTimes(7)
    expect(sockets).toHaveLength(1)
    app.unmount()
    expect(vi.getTimerCount()).toBe(0)
  })

  it('does not start keepalives when the first open heartbeat throws', async () => {
    await mount()
    const first = sockets[0]
    first.send = () => {
      throw new Error('socket closed')
    }
    first.open()
    expect(first.readyState).toBe(3)
    await vi.advanceTimersByTimeAsync(2000)
    expect(sockets).toHaveLength(2)
    sockets[1].open()
    expect(sockets[1].sent).toEqual([replay])
    app.unmount()
    expect(vi.getTimerCount()).toBe(0)
  })

  it('reconnects when a recovery probe send throws on a half-open socket', async () => {
    await mount()
    const first = sockets[0]
    first.open()
    first.send = () => {
      throw new Error('socket closed')
    }
    document.dispatchEvent(new Event('visibilitychange'))
    expect(first.readyState).toBe(3)
    await vi.advanceTimersByTimeAsync(2000)
    expect(sockets).toHaveLength(2)
    sockets[1].open()
    expect(sockets[1].sent).toEqual([replay])
    app.unmount()
    expect(vi.getTimerCount()).toBe(0)
  })

  it('ignores a slow token response after the status poll reports failure', async () => {
    const pending = Promise.withResolvers<typeof token>()
    invoke.mockReturnValueOnce(pending.promise)
    await mount()
    read.mockResolvedValue({ data: { ...running, status: 'failed', completed_at: new Date().toISOString() } })
    await vi.advanceTimersByTimeAsync(3000)
    expect(finished.mock.calls).toEqual([['failure']])
    pending.resolve(token)
    await vi.advanceTimersByTimeAsync(30_000)
    expect(sockets).toHaveLength(0)
    expect(vi.getTimerCount()).toBe(0)
  })
})
