// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createApp, nextTick } from 'vue'
import BuildLiveProgress from '../src/components/dashboard/BuildLiveProgress.vue'

vi.mock('~/services/console', () => ({
  useConsole: () => ({
    from() { return this },
    select() { return this },
    eq() { return this },
    async maybeSingle() {
      return { data: { status: 'running', created_at: new Date().toISOString(), builder_job_id: 'job-1' } }
    },
  }),
}))
vi.mock('~/services/capgoApi', () => ({
  invokeCapgoApi: async () => ({ data: { logs_url: 'https://example.com/logs', logs_token: 'test' } }),
}))
vi.mock('~/stores/organization', () => ({ useOrganizationStore: () => ({}) }))
vi.mock('~/services/tracking', () => ({ sendEvent: vi.fn() }))
vi.mock('vue-i18n', () => ({ useI18n: () => ({ t: (key: string) => key }) }))

describe('BuildLiveProgress stream rendering', () => {
  let app: ReturnType<typeof createApp>

  afterEach(() => {
    app.unmount()
    vi.unstubAllGlobals()
    vi.useRealTimers()
  })

  it.each(['failed', 'succeeded'])('skips log renders, deduplicates replay and renders a mixed %s batch', async (status) => {
    vi.useFakeTimers()
    const socket = Object.assign(new EventTarget(), { close: vi.fn() })
    vi.stubGlobal('WebSocket', vi.fn(function () { return socket }))
    const updated = vi.fn()
    const container = document.createElement('div')
    app = createApp(BuildLiveProgress, {
      appId: 'com.example.app',
      buildId: 'build-1',
      platform: 'android',
      onVnodeUpdated: () => updated(),
    })
    app.component('Spinner', { render: () => null })
    app.mount(container)
    await vi.advanceTimersByTimeAsync(0)
    updated.mockClear()

    async function receive(message: unknown) {
      socket.dispatchEvent(new MessageEvent('message', { data: JSON.stringify(message) }))
      await nextTick()
    }

    await receive({ type: 'log', id: 1 })
    await receive({ type: 'batch_messages', messages: [{ type: 'log', id: 2 }, { type: 'log', id: 3 }] })
    await receive({ type: 'status', id: 3, status: 'failed', message: 'stale' })
    expect(updated).not.toHaveBeenCalled()

    await receive({
      type: 'batch_messages',
      messages: [
        { type: 'log', id: 4 },
        { type: 'batch_messages', messages: [
          { type: 'custom_msg', id: 5, kind: 'step', data: { action: 'android_aab_build', status: 'started' } },
          { type: 'log', id: 6 },
        ] },
      ],
    })
    expect(updated).toHaveBeenCalledTimes(1)
    expect(container.textContent).toContain('build-live-step-android-build')
    await receive({ type: 'status', id: 6, status: 'failed', message: 'stale' })
    expect(updated).toHaveBeenCalledTimes(1)

    const url = 'https://example.com/app.apk'
    await receive({
      type: 'batch_messages',
      messages: [
        { type: 'custom_msg', id: 7, kind: 'qr_download_link', data: { url } },
        { type: 'status', id: 8, status, message: status === 'failed' ? 'Gradle failed' : 'Done' },
        { type: 'log', id: 9 },
      ],
    })
    if (status === 'failed')
      expect(container.querySelector('[data-test="build-live-failure"] pre')?.textContent).toBe('Gradle failed')
    else
      expect(container.querySelector('[data-test="build-live-download"]')?.getAttribute('href')).toBe(url)
  })
})
