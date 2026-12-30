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
    vi.useFakeTimers()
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

  it('reads an already cancelled build without completed_at only once', async () => {
    read.mockResolvedValue(result('cancelled'))
    app.mount(container)
    await vi.advanceTimersByTimeAsync(63_000)
    expect(container.querySelector('[data-test="build-live-failure"]')).not.toBeNull()
    expect(finished.mock.calls).toEqual([['failure']])
    expect(invoke).not.toHaveBeenCalled()
    expect(read).toHaveBeenCalledTimes(1)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('stops a running poll after a delayed cancellation, even if a stream token arrives later', async () => {
    const pending = Promise.withResolvers<ReturnType<typeof result>>()
    const token = Promise.withResolvers<unknown>()
    invoke.mockReturnValue(token.promise)
    const socket = vi.fn()
    vi.stubGlobal('WebSocket', socket)
    read.mockResolvedValueOnce(result('running')).mockReturnValueOnce(pending.promise).mockResolvedValue(result('running'))
    app.mount(container)
    await vi.advanceTimersByTimeAsync(12_000)
    expect(read).toHaveBeenCalledTimes(2)
    pending.resolve(result('cancelled'))
    await vi.advanceTimersByTimeAsync(0)
    token.resolve({ data: { logs_url: 'https://example.com', logs_token: 'demo' } })
    await vi.advanceTimersByTimeAsync(63_000)
    expect(read).toHaveBeenCalledTimes(2)
    expect(finished.mock.calls).toEqual([['failure']])
    expect(invoke).toHaveBeenCalledTimes(1)
    expect(socket).not.toHaveBeenCalled()
    expect(vi.getTimerCount()).toBe(0)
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
    expect(read).toHaveBeenCalledTimes(4)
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
    read.mockResolvedValueOnce(result('running')).mockResolvedValueOnce(result('running'))
      .mockResolvedValue(status === 'cancelled'
        ? result(status, null, 'Saved cancellation reason')
        : result(status, '2026-01-01T00:01:00Z'))
    app.mount(container)
    await vi.advanceTimersByTimeAsync(0)
    socket.dispatchEvent(new MessageEvent('message', { data: JSON.stringify({ type: 'status', status }) }))
    await vi.advanceTimersByTimeAsync(0)
    expect(close).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(63_000)
    expect(read).toHaveBeenCalledTimes(3)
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
