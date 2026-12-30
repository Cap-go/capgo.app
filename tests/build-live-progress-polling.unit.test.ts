// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createApp } from 'vue'
import BuildLiveProgress from '../src/components/dashboard/BuildLiveProgress.vue'

const read = vi.fn()
const invoke = vi.fn()
vi.mock('~/services/console', () => ({
  useConsole: () => ({
    from: () => ({ select: () => ({ eq: () => ({ maybeSingle: read }) }) }),
  }),
}))
vi.mock('~/services/capgoApi', () => ({ invokeCapgoApi: (...args: unknown[]) => invoke(...args) }))
vi.mock('~/services/previewQrCode', () => ({ buildPreviewQrCodeDataUrl: () => '' }))
vi.mock('~/services/tracking', () => ({ sendEvent: vi.fn() }))
vi.mock('~/stores/organization', () => ({ useOrganizationStore: () => ({}) }))
vi.mock('vue-i18n', () => ({ useI18n: () => ({ t: (key: string, args?: { duration?: string }) => args?.duration ?? key }) }))

function result(status: string, completedAt: string | null = null, lastError: string | null = null) {
  return {
    data: {
      status,
      created_at: '2026-01-01T00:00:00Z',
      started_at: null,
      completed_at: completedAt,
      last_error: lastError,
      builder_job_id: 'job1',
    },
    error: null,
  }
}

describe('BuildLiveProgress status polling', () => {
  let app: ReturnType<typeof createApp>
  let container: HTMLDivElement
  const finished = vi.fn()

  beforeEach(() => {
    vi.useFakeTimers({ now: new Date('2026-01-01T00:00:00Z') })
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
    vi.useRealTimers()
    vi.unstubAllGlobals()
    vi.restoreAllMocks()
    vi.resetAllMocks()
  })

  it('backs off after two quick follow-ups and releases the timer on navigation', async () => {
    read.mockResolvedValue(result('cancelled'))
    app.mount(container)
    await vi.advanceTimersByTimeAsync(63_000)
    const at63s = read.mock.calls.length
    await vi.advanceTimersByTimeAsync(237_000)
    const at5min = read.mock.calls.length
    await vi.advanceTimersByTimeAsync(300_000)
    expect([at63s, at5min, read.mock.calls.length]).toEqual([3, 7, 12])
    expect(container.querySelector('[data-test="build-live-failure"]')).not.toBeNull()
    expect(finished.mock.calls).toEqual([['failure']])
    expect(invoke).not.toHaveBeenCalled()
    app.unmount()
    expect(vi.getTimerCount()).toBe(0)
  })

  it('picks up a final cancellation reason and duration on the next fast poll', async () => {
    read.mockResolvedValueOnce(result('running')).mockResolvedValueOnce(result('cancelled'))
      .mockResolvedValue(result('cancelled', '2026-01-01T00:01:00Z', 'Saved cancellation reason'))
    invoke.mockResolvedValue({ data: null, error: { message: 'unavailable' } })
    app.mount(container)
    await vi.advanceTimersByTimeAsync(3_000)
    expect(finished.mock.calls).toEqual([['failure']])
    await vi.advanceTimersByTimeAsync(3_000)
    expect(container.textContent).toContain('Saved cancellation reason')
    expect(container.textContent).toContain('1:00')
    expect(vi.getTimerCount()).toBe(0)
  })

  it('recovers success and the saved output even minutes after cancellation', async () => {
    read.mockResolvedValueOnce(result('running')).mockResolvedValue(result('cancelled'))
    const url = 'https://example.com/output'
    invoke.mockImplementation((path: string) => path.startsWith('build/logs_token/')
      ? Promise.resolve({ data: null, error: { message: 'unavailable' } })
      : Promise.resolve({ data: { outputs: { job1: { url } } } }))
    app.mount(container)
    await vi.advanceTimersByTimeAsync(310_000)
    expect(finished.mock.calls).toEqual([['failure']])
    const writtenAt = Date.now()
    let delay: number | undefined
    read.mockImplementation(() => {
      delay = Date.now() - writtenAt
      return Promise.resolve(result('succeeded', '2026-01-01T00:01:00Z'))
    })
    await vi.advanceTimersByTimeAsync(59_000)
    expect(finished.mock.calls).toEqual([['failure'], ['success']])
    expect(delay).toBe(59_000)
    expect(container.querySelector('[data-test="build-live-download"]')?.getAttribute('href')).toBe(url)
    expect(container.textContent).toContain('1:00')
    expect(vi.getTimerCount()).toBe(0)
  })

  it('serializes slow reads and ignores a stream token arriving after cancellation', async () => {
    const pending = Promise.withResolvers<ReturnType<typeof result>>()
    const token = Promise.withResolvers<unknown>()
    invoke.mockReturnValue(token.promise)
    const socket = vi.fn()
    vi.stubGlobal('WebSocket', socket)
    read.mockResolvedValueOnce(result('running')).mockReturnValueOnce(pending.promise).mockResolvedValue(result('cancelled'))
    app.mount(container)
    await vi.advanceTimersByTimeAsync(12_000)
    expect(read).toHaveBeenCalledTimes(2)
    pending.resolve(result('cancelled'))
    await vi.advanceTimersByTimeAsync(0)
    token.resolve({ data: { logs_url: 'https://example.com', logs_token: 'demo' } })
    await vi.advanceTimersByTimeAsync(63_000)
    expect(read).toHaveBeenCalledTimes(4)
    expect(finished.mock.calls).toEqual([['failure']])
    expect(invoke).toHaveBeenCalledTimes(1)
    expect(socket).not.toHaveBeenCalled()
    expect(vi.getTimerCount()).toBe(1)
  })

  it('retries dropped, missing and errored reads until cancellation is confirmed', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    read.mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValueOnce({ data: null, error: null })
      .mockResolvedValueOnce({ data: null, error: { message: 'unavailable' } })
      .mockResolvedValue(result('cancelled'))
    app.mount(container)
    await vi.advanceTimersByTimeAsync(6_000)
    expect(container.querySelector('[data-test="build-live-stale"]')).not.toBeNull()
    await vi.advanceTimersByTimeAsync(63_000)
    expect(read).toHaveBeenCalledTimes(6)
    expect(finished.mock.calls).toEqual([['failure']])
  })

  it.each(['cancelled', 'succeeded'])('keeps reconciling a %s stream until the saved row catches up', async (status) => {
    const socket = new EventTarget()
    const close = vi.fn()
    vi.stubGlobal('WebSocket', class {
      addEventListener = socket.addEventListener.bind(socket)
      close = close
    })
    const url = 'https://example.com/stream-output'
    invoke.mockResolvedValueOnce({ data: { logs_url: 'https://example.com', logs_token: 'demo' } })
      .mockResolvedValue({ data: { outputs: { job1: { url } } } })
    read.mockResolvedValue(result('running'))
    const finalResult = status === 'cancelled'
      ? result(status, null, 'Saved cancellation reason')
      : result(status, '2026-01-01T00:01:00Z')
    app.mount(container)
    await vi.advanceTimersByTimeAsync(0)
    socket.dispatchEvent(new MessageEvent('message', { data: JSON.stringify({ type: 'status', status }) }))
    await vi.advanceTimersByTimeAsync(0)
    expect(close).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(30_000)
    expect(read).toHaveBeenCalledTimes(11)
    read.mockResolvedValue(finalResult)
    await vi.advanceTimersByTimeAsync(3_000)
    expect(read).toHaveBeenCalledTimes(12)
    if (status === 'cancelled') {
      expect(container.textContent).toContain('Saved cancellation reason')
      expect(finished.mock.calls).toEqual([['failure']])
    }
    else {
      expect(container.textContent).toContain('1:00')
      expect(container.querySelector('[data-test="build-live-download"]')?.getAttribute('href')).toBe(url)
      expect(finished.mock.calls).toEqual([['success']])
    }
  })

  it('accepts a later success after a provisional failure and recovers the saved output', async () => {
    read.mockResolvedValueOnce(result('failed')).mockResolvedValueOnce(result('succeeded'))
      .mockResolvedValue(result('succeeded', '2026-01-01T00:01:00Z'))
    const url = 'https://example.com/output'
    invoke.mockResolvedValue({ data: { outputs: { job1: { url } } } })
    app.mount(container)
    await vi.advanceTimersByTimeAsync(63_000)
    expect(read).toHaveBeenCalledTimes(3)
    expect(finished.mock.calls).toEqual([['failure'], ['success']])
    expect(container.querySelector('[data-test="build-live-download"]')?.getAttribute('href')).toBe(url)
    expect(container.textContent).toContain('1:00')
  })

  it('returns to fast polling when a backed-off row changes status', async () => {
    read.mockResolvedValue(result('cancelled'))
    app.mount(container)
    await vi.advanceTimersByTimeAsync(63_000)
    read.mockResolvedValueOnce(result('failed')).mockResolvedValue(result('failed', '2026-01-01T00:01:00Z', 'Final reason'))
    await vi.advanceTimersByTimeAsync(6_000)
    expect(container.textContent).toContain('Final reason')
    expect(read).toHaveBeenCalledTimes(5)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('retries promptly after a slow, rejected poll during backoff', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    read.mockResolvedValue(result('cancelled'))
    app.mount(container)
    await vi.advanceTimersByTimeAsync(63_000)
    const pending = Promise.withResolvers<never>()
    read.mockReturnValueOnce(pending.promise).mockResolvedValue(result('cancelled', '2026-01-01T00:01:00Z'))
    await vi.advanceTimersByTimeAsync(123_000)
    expect(read).toHaveBeenCalledTimes(4)
    pending.reject(new Error('offline'))
    await vi.advanceTimersByTimeAsync(3_000)
    expect(read).toHaveBeenCalledTimes(5)
    expect(container.textContent).toContain('1:00')
    expect(vi.getTimerCount()).toBe(0)
  })

  it('ignores a read that settles after navigation', async () => {
    const pending = Promise.withResolvers<ReturnType<typeof result>>()
    read.mockReturnValue(pending.promise)
    app.mount(container)
    app.unmount()
    pending.resolve(result('running'))
    await vi.advanceTimersByTimeAsync(63_000)
    expect(read).toHaveBeenCalledTimes(1)
    expect(invoke).not.toHaveBeenCalled()
    expect(finished).not.toHaveBeenCalled()
  })
})
