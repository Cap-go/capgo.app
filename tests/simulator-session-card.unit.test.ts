// @vitest-environment happy-dom
import { Capacitor } from '@capacitor/core'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createApp, defineComponent, h } from 'vue'
import SimulatorLayer from '../src/components/dashboard/SimulatorLayer.vue'
import SimulatorSessionCard from '../src/components/dashboard/SimulatorSessionCard.vue'
import { clearSimulatorSessions, rememberSimulator, runningSimulators, simulatorConfigured } from '../src/services/simulatorSessions'
import { openNativeSimulator, simulatorVisible } from '../src/services/simulatorViewer'

vi.mock('~/services/consoleApiHost', () => ({ getConsoleApiHost: () => 'https://api.example.test' }))
vi.mock('vue-i18n', () => ({ useI18n: () => ({ t: (key: string) => key }) }))
vi.mock('~/icons/play.svg?component', () => ({ default: { name: 'IconPlay', setup: () => () => null } }))
vi.mock('~/services/date', () => ({ formatLocalDateTime: (value: string | null) => value ?? '' }))
// The DataTable is covered elsewhere: this stub shows toolbar actions and each row the card hands it, plus a stop button for running ones.
vi.mock('../src/components/dashboard/SimulatorSessionTable.vue', () => ({
  default: defineComponent({
    props: { rows: { type: Array, default: () => [] }, isLoading: Boolean, busy: Boolean, stoppingId: { type: String, default: '' }, search: { type: String, default: '' } },
    emits: ['stop', 'reload', 'update:search'],
    setup(props, { emit, slots }) {
      return () => h('div', [
        props.isLoading ? h('span', 'loading') : null,
        h('button', { 'data-reload': true, 'onClick': () => emit('reload') }, 'reload'),
        slots['toolbar-actions'] ? h('div', { 'data-toolbar-actions': true }, slots['toolbar-actions']()) : null,
        ...(props.rows as Array<{ id: string, running: boolean, build_time_seconds: number | null }>).map(row => h('div', { 'data-row': row.id }, [
          `row:${row.id}`,
          row.build_time_seconds != null ? ` ran:${row.build_time_seconds}` : '',
          row.running ? h('button', { onClick: () => emit('stop', row.id) }, 'stop-simulator') : null,
        ])),
      ])
    },
  }),
}))
vi.mock('~/services/console', () => ({
  getConsoleApiHost: () => 'https://api.example.test',
  useConsole: () => ({
    auth: {
      getSession: async () => ({ data: { session: { access_token: 'token' } } }),
    },
  }),
}))

const appId = 'ee.forgr.refresh'
const gone = '6a0d9c2e-1b4f-4e8a-9c33-0b7e5d2a11c4'
const missing = '7b1e0d3f-2c50-4f9b-8d44-1c8f6e3b22d5'
const stopped = '8c2f1e40-3d61-40ac-9e55-2d907f4c33e6'
const offline = '9d302f51-4e72-41bd-af66-3ea1805d44f7'

describe('simulator card refresh', () => {
  afterEach(() => {
    clearSimulatorSessions()
    simulatorConfigured.value = null
    vi.unstubAllGlobals()
    vi.useRealTimers()
  })

  it('lets the mounted viewer reconcile a new session omitted by the replica', async () => {
    vi.useFakeTimers()
    const native = vi.spyOn(Capacitor, 'isNativePlatform').mockReturnValue(true)
    const url = 'https://ios-emulator.capgo.app/s/fresh/'
    const detail = vi.fn()
      .mockResolvedValueOnce(Response.json({}, { status: 404 }))
      .mockResolvedValueOnce(Response.json({ data: { status: 'starting' } }))
      .mockResolvedValueOnce(Response.json({ data: { status: 'stopped' } }))
    vi.stubGlobal('fetch', vi.fn(async (path: string) => path.includes(gone) ? detail() : Response.json({ data: [] })))
    rememberSimulator(appId, { id: gone, url })
    openNativeSimulator(appId, gone, url)
    const app = createApp({ render: () => [h(SimulatorSessionCard, { appId }), h(SimulatorLayer, { url })] })
    app.mount(document.createElement('div'))
    try {
      await vi.advanceTimersByTimeAsync(30_000)
      expect(detail).toHaveBeenCalledTimes(2)
      expect(simulatorVisible.value).toBe(true)
      expect(runningSimulators(appId)).toHaveLength(1)
      await vi.advanceTimersByTimeAsync(30_000)
      expect(simulatorVisible.value).toBe(false)
      expect(runningSimulators(appId)).toHaveLength(0)
    }
    finally {
      app.unmount()
      native.mockRestore()
    }
  })

  it('removes a missing or stopped session and keeps one whose lookup fails', async () => {
    rememberSimulator(appId, { id: gone, url: 'https://ios-emulator.capgo.app/s/gone/' })
    rememberSimulator(appId, { id: missing, url: 'https://ios-emulator.capgo.app/s/missing/' })
    rememberSimulator(appId, { id: stopped, url: 'https://ios-emulator.capgo.app/s/stopped/' })
    rememberSimulator(appId, { id: offline, url: 'https://ios-emulator.capgo.app/s/offline/' })
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      if (url.includes(gone))
        return new Response(JSON.stringify({ error: 'not_found' }), { status: 400 })
      if (url.includes(missing))
        return new Response('{}', { status: 404 })
      if (url.includes(stopped))
        return new Response(JSON.stringify({ data: { status: 'stopped' } }), { status: 200 })
      throw new Error('offline')
    }))
    const container = document.createElement('div')
    const app = createApp(SimulatorSessionCard, { appId })
    app.mount(container)
    await vi.waitFor(() => {
      expect(runningSimulators(appId).map(session => session.id)).toEqual([offline])
    })
    app.unmount()
  })

  it('lists simulators in the table with the build time they counted and drops one that stopped by itself', async () => {
    const idle = 'ae413062-5f83-42ce-b077-4fb2916e5508'
    rememberSimulator(appId, { id: idle, url: 'https://ios-emulator.capgo.app/s/idle/' })
    const fetchMock = vi.fn(async (url: string) => {
      if (url.includes('/private/simulator/?app_id='))
        return new Response(JSON.stringify({
          data: [{ id: idle, platform: 'ios', status: 'stopped', url: null, started_at: '2026-11-09T12:00:00.000Z', finished_at: '2026-11-09T12:07:00.000Z', build_time_seconds: 420, billable_seconds: 840 }],
          idle_minutes: 5,
          max_minutes: 40,
        }), { status: 200 })
      throw new Error(`unexpected ${url}`)
    })
    vi.stubGlobal('fetch', fetchMock)
    const container = document.createElement('div')
    const app = createApp(SimulatorSessionCard, { appId })
    app.mount(container)
    await vi.waitFor(() => {
      expect(container.textContent).toContain(`row:${idle} ran:420`)
    })
    expect(runningSimulators(appId)).toHaveLength(0)
    expect(container.textContent).toContain('simulator-auto-stop')
    expect(fetchMock).toHaveBeenCalledTimes(1)
    app.unmount()
  })

  it('explains instead of offering start buttons when the server has no simulator host', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ data: [], idle_minutes: 5, max_minutes: 40, configured: false }), { status: 200 })))
    const container = document.createElement('div')
    const app = createApp(SimulatorSessionCard, { appId })
    app.mount(container)
    await vi.waitFor(() => {
      expect(container.querySelector('[data-test="simulator-not-configured"]')).not.toBeNull()
    })
    expect(container.textContent).not.toContain('start-ios-simulator')
    app.unmount()
  })

  it('shows only the explanation when a start is refused for a missing simulator host', async () => {
    vi.stubGlobal('fetch', vi.fn(async (_url: string, init?: RequestInit) => init?.method === 'POST'
      ? new Response(JSON.stringify({ error: 'simulator_not_configured', message: 'Simulator host missing' }), { status: 503 })
      : new Response(JSON.stringify({ data: [], idle_minutes: 5, max_minutes: 40, configured: true }), { status: 200 })))
    const container = document.createElement('div')
    const app = createApp(SimulatorSessionCard, { appId })
    app.mount(container)
    await vi.waitFor(() => {
      expect(container.textContent).toContain('start-ios-simulator')
    })
    ;(Array.from(container.querySelectorAll('button')).find(button => button.textContent?.includes('start-ios-simulator')) as HTMLButtonElement).click()
    await vi.waitFor(() => {
      expect(container.querySelector('[data-test="simulator-not-configured"]')).not.toBeNull()
    })
    expect(container.textContent).not.toContain('Simulator host missing')
    app.unmount()
  })

  it('keeps the explanation when an older list answer arrives after the refusal', async () => {
    let answerFirstList: (() => void) | undefined
    let lists = 0
    vi.stubGlobal('fetch', vi.fn(async (_url: string, init?: RequestInit) => {
      if (init?.method === 'POST')
        return new Response(JSON.stringify({ error: 'simulator_not_configured', message: 'Simulator host missing' }), { status: 503 })
      const list = new Response(JSON.stringify({ data: [], idle_minutes: 5, max_minutes: 40, configured: true }), { status: 200 })
      if (++lists > 1)
        return list
      // The first list answers only after the start was refused.
      await new Promise<void>((resolve) => {
        answerFirstList = resolve
      })
      return list
    }))
    const container = document.createElement('div')
    const app = createApp(SimulatorSessionCard, { appId })
    app.mount(container)
    await vi.waitFor(() => expect(answerFirstList).toBeDefined())
    ;(Array.from(container.querySelectorAll('button')).find(button => button.textContent?.includes('start-ios-simulator')) as HTMLButtonElement).click()
    await vi.waitFor(() => {
      expect(container.querySelector('[data-test="simulator-not-configured"]')).not.toBeNull()
    })
    answerFirstList?.()
    await new Promise(resolve => setTimeout(resolve, 0))
    await new Promise(resolve => setTimeout(resolve, 0))
    expect(container.querySelector('[data-test="simulator-not-configured"]')).not.toBeNull()
    app.unmount()
  })

  it('keeps checking after the last stop until the list shows its build time', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
    const last = 'bf524173-6094-4d3f-8188-50a3027f6619'
    rememberSimulator(appId, { id: last, url: 'https://ios-emulator.capgo.app/s/last/' })
    const running = { id: last, platform: 'ios', status: 'in-progress', url: 'https://ios-emulator.capgo.app/s/last/', started_at: '2026-11-09T12:00:00.000Z', finished_at: null, build_time_seconds: null, billable_seconds: null }
    const settled = { ...running, status: 'stopped', url: null, finished_at: '2026-11-09T12:07:00.000Z', build_time_seconds: 420, billable_seconds: 840 }
    let lists = 0
    vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
      if (init?.method === 'POST' && url.endsWith(`/private/simulator/${last}/stop`))
        return new Response(JSON.stringify({ data: { id: last, status: 'stopped' } }), { status: 200 })
      if (url.includes('/private/simulator/?app_id=')) {
        lists++
        // The first two answers come from the cache: the session still shows running.
        return new Response(JSON.stringify({ data: [lists <= 2 ? running : settled] }), { status: 200 })
      }
      throw new Error(`unexpected ${url}`)
    }))
    const container = document.createElement('div')
    const app = createApp(SimulatorSessionCard, { appId })
    app.mount(container)
    await vi.waitFor(() => expect(lists).toBe(1))
    const stop = [...container.querySelectorAll('button')].find(button => button.textContent?.includes('stop-simulator'))
    stop?.click()
    await vi.waitFor(() => expect(lists).toBe(2))
    expect(runningSimulators(appId)).toHaveLength(0)
    expect(container.textContent).not.toContain('ran:420')
    vi.advanceTimersByTime(30_000)
    await vi.waitFor(() => expect(container.textContent).toContain('ran:420'))
    expect(runningSimulators(appId)).toHaveLength(0)
    app.unmount()
  })

  it('retries at once when the first list fails with a network or abort error', async () => {
    vi.useFakeTimers()
    const fetchMock = vi.fn()
      .mockRejectedValueOnce(new TypeError('Failed to fetch'))
      .mockResolvedValueOnce(Response.json({ data: [{ id: gone, status: 'in-progress' }] }))
    vi.stubGlobal('fetch', fetchMock)
    const app = createApp(SimulatorSessionCard, { appId })
    app.mount(document.createElement('div'))
    try {
      await vi.advanceTimersByTimeAsync(0)
      expect(fetchMock).toHaveBeenCalledTimes(2)
      expect(runningSimulators(appId).map(session => session.id)).toEqual([gone])
    }
    finally {
      app.unmount()
    }
  })

  it('retries at once when the first list is aborted while the card still owns the read', async () => {
    vi.useFakeTimers()
    const fetchMock = vi.fn()
      .mockRejectedValueOnce(new DOMException('The operation was aborted.', 'AbortError'))
      .mockResolvedValueOnce(Response.json({ data: [{ id: gone, status: 'in-progress' }] }))
    vi.stubGlobal('fetch', fetchMock)
    const app = createApp(SimulatorSessionCard, { appId })
    app.mount(document.createElement('div'))
    try {
      await vi.advanceTimersByTimeAsync(0)
      expect(fetchMock).toHaveBeenCalledTimes(2)
      expect(runningSimulators(appId).map(session => session.id)).toEqual([gone])
    }
    finally {
      app.unmount()
    }
  })

  it('keeps a slow original eligible when the backup list fails immediately', async () => {
    vi.useFakeTimers()
    const answers: Array<(response: Response) => void> = []
    const fetchMock = vi.fn()
      .mockImplementationOnce(() => new Promise<Response>(resolve => answers.push(resolve)))
      .mockRejectedValueOnce(new TypeError('Failed to fetch'))
    vi.stubGlobal('fetch', fetchMock)
    const app = createApp(SimulatorSessionCard, { appId })
    app.mount(document.createElement('div'))
    try {
      await vi.advanceTimersByTimeAsync(0)
      document.dispatchEvent(new Event('visibilitychange'))
      await vi.advanceTimersByTimeAsync(4_000)
      expect(fetchMock).toHaveBeenCalledTimes(2)
      expect(fetchMock.mock.calls[0]![1].signal?.aborted).toBe(false)
      answers[0]!(Response.json({ data: [{ id: gone, status: 'in-progress' }] }))
      await vi.advanceTimersByTimeAsync(0)
      expect(runningSimulators(appId).map(session => session.id)).toEqual([gone])
    }
    finally {
      app.unmount()
    }
  })

  it('recovers a stalled initial list even before a session is known', async () => {
    vi.useFakeTimers()
    const fetchMock = vi.fn()
      .mockImplementationOnce(() => new Promise(() => {}))
      .mockResolvedValueOnce(Response.json({ data: [{ id: gone, status: 'in-progress' }] }))
    vi.stubGlobal('fetch', fetchMock)
    const app = createApp(SimulatorSessionCard, { appId })
    app.mount(document.createElement('div'))
    await vi.advanceTimersByTimeAsync(0)
    document.dispatchEvent(new Event('visibilitychange'))
    await vi.advanceTimersByTimeAsync(4_000)
    expect(fetchMock).toHaveBeenCalledTimes(2)
    expect(runningSimulators(appId).map(session => session.id)).toEqual([gone])
    app.unmount()
  })

  it('shares a pending list across foreground events and the poll, then retries a stalled read once', async () => {
    vi.useFakeTimers()
    rememberSimulator(appId, { id: gone, url: '' })
    const answers: Array<(response: Response) => void> = []
    const fetchMock = vi.fn((_url: string, _init: RequestInit) => new Promise<Response>(resolve => answers.push(resolve)))
    vi.stubGlobal('fetch', fetchMock)
    const app = createApp(SimulatorSessionCard, { appId })
    app.mount(document.createElement('div'))
    await vi.advanceTimersByTimeAsync(0)
    answers[0]!(Response.json({ data: [{ id: gone, status: 'in-progress' }] }))
    await vi.advanceTimersByTimeAsync(29_800)
    document.dispatchEvent(new Event('visibilitychange'))
    await vi.advanceTimersByTimeAsync(150)
    document.dispatchEvent(new Event('visibilitychange'))
    await vi.advanceTimersByTimeAsync(650)
    expect(fetchMock).toHaveBeenCalledTimes(2)
    await vi.advanceTimersByTimeAsync(4_000)
    expect(fetchMock).toHaveBeenCalledTimes(3)
    expect(fetchMock.mock.calls[1]![1].signal?.aborted).toBe(false)
    answers[1]!(new Response('{}', { status: 500 }))
    await vi.advanceTimersByTimeAsync(0)
    expect(fetchMock).toHaveBeenCalledTimes(3)
    answers[2]!(Response.json({ data: [{ id: gone, status: 'stopped' }] }))
    await vi.advanceTimersByTimeAsync(0)
    expect(runningSimulators(appId)).toHaveLength(0)
    app.unmount()
  })

  it('accepts a slow first list despite a stalled backup and repeated foreground events', async () => {
    vi.useFakeTimers()
    rememberSimulator(appId, { id: gone, url: '' })
    const answers: Array<(response: Response) => void> = []
    vi.stubGlobal('fetch', () => new Promise<Response>(resolve => answers.push(resolve)))
    const app = createApp(SimulatorSessionCard, { appId })
    app.mount(document.createElement('div'))
    for (let i = 0; i < 24; i++) {
      await vi.advanceTimersByTimeAsync(400)
      document.dispatchEvent(new Event('visibilitychange'))
    }
    expect(answers).toHaveLength(2)
    answers[0]!(Response.json({ data: [{ id: gone, status: 'stopped' }] }))
    await vi.advanceTimersByTimeAsync(0)
    expect(runningSimulators(appId)).toHaveLength(0)
    answers[1]!(Response.json({ data: [{ id: gone, status: 'in-progress' }] }))
    await vi.advanceTimersByTimeAsync(0)
    expect(runningSimulators(appId)).toHaveLength(0)
    app.unmount()
  })

  it('keeps the original list through the poll when foreground schedules a backup just before it', async () => {
    vi.useFakeTimers()
    const fetchMock = vi.fn(() => new Promise<Response>((resolve) => {
      setTimeout(() => resolve(Response.json({ data: [{ id: gone, status: 'in-progress' }] })), 31_000)
    }))
    vi.stubGlobal('fetch', fetchMock)
    const app = createApp(SimulatorSessionCard, { appId })
    app.mount(document.createElement('div'))
    try {
      await vi.advanceTimersByTimeAsync(29_000)
      document.dispatchEvent(new Event('visibilitychange'))
      await vi.advanceTimersByTimeAsync(1_000)
      expect(fetchMock).toHaveBeenCalledTimes(1)
      await vi.advanceTimersByTimeAsync(1_000)
      expect(runningSimulators(appId).map(session => session.id)).toEqual([gone])
      await vi.advanceTimersByTimeAsync(2_000)
      expect(fetchMock).toHaveBeenCalledTimes(1)
    }
    finally {
      app.unmount()
    }
  })

  it('bounds a hung pair at the poll plus grace despite repeated foreground events', async () => {
    vi.useFakeTimers()
    const fetchMock = vi.fn()
      .mockImplementationOnce(() => new Promise(() => {}))
      .mockImplementationOnce(() => new Promise(() => {}))
      .mockResolvedValueOnce(Response.json({ data: [{ id: gone, status: 'in-progress' }] }))
    vi.stubGlobal('fetch', fetchMock)
    const app = createApp(SimulatorSessionCard, { appId })
    app.mount(document.createElement('div'))
    document.dispatchEvent(new Event('visibilitychange'))
    for (let second = 1; second <= 33; second++) {
      await vi.advanceTimersByTimeAsync(1_000)
      document.dispatchEvent(new Event('visibilitychange'))
    }
    expect(fetchMock).toHaveBeenCalledTimes(2)
    await vi.advanceTimersByTimeAsync(1_000)
    expect(fetchMock).toHaveBeenCalledTimes(3)
    expect(runningSimulators(appId).map(session => session.id)).toEqual([gone])
    app.unmount()
  })

  it('lets reload supersede a list without a fallback lookup and cancels pending work on unmount', async () => {
    vi.useFakeTimers()
    rememberSimulator(appId, { id: gone, url: '' })
    const answers: Array<(response: Response) => void> = []
    vi.stubGlobal('fetch', () => new Promise<Response>(resolve => answers.push(resolve)))
    const container = document.createElement('div')
    const app = createApp(SimulatorSessionCard, { appId })
    app.mount(container)
    await vi.advanceTimersByTimeAsync(0)
    container.querySelector<HTMLButtonElement>('[data-reload]')!.click()
    await vi.advanceTimersByTimeAsync(0)
    expect(answers).toHaveLength(2)
    answers[0]!(Response.json({ data: [] }))
    document.dispatchEvent(new Event('visibilitychange'))
    await vi.advanceTimersByTimeAsync(800)
    expect(answers).toHaveLength(2)
    app.unmount()
    answers[1]!(Response.json({ data: [{ id: gone, status: 'stopped' }] }))
    await vi.advanceTimersByTimeAsync(30_000)
    expect(answers).toHaveLength(2)
    expect(runningSimulators(appId)).toHaveLength(1)
  })

  it.each([0, 29_000])('allows a 31s terminal detail after a %ims list, independent of list timers', async (delay) => {
    vi.useFakeTimers()
    rememberSimulator(appId, { id: gone, url: '' })
    const fetchMock = vi.fn(async (url: string) => {
      const detail = url.includes(gone)
      await new Promise(resolve => setTimeout(resolve, detail ? 31_000 : delay))
      return Response.json({ data: detail ? { status: 'stopped' } : [] })
    })
    vi.stubGlobal('fetch', fetchMock)
    const container = document.createElement('div')
    const app = createApp(SimulatorSessionCard, { appId })
    app.mount(container)
    try {
      await vi.advanceTimersByTimeAsync(1_000)
      document.dispatchEvent(new Event('visibilitychange'))
      await vi.advanceTimersByTimeAsync(delay + 30_000)
      expect(runningSimulators(appId)).toHaveLength(0)
      expect(container.textContent).not.toContain('loading')
      expect(fetchMock).toHaveBeenCalledTimes(delay ? 3 : 2)
    }
    finally {
      app.unmount()
    }
  })

  it('replaces a hung detail after its own deadline and clears the next timer on unmount', async () => {
    vi.useFakeTimers()
    rememberSimulator(appId, { id: gone, url: '' })
    const fetchMock = vi.fn(async (url: string) => url.includes(gone)
      ? new Promise<Response>(() => {})
      : Response.json({ data: [] }))
    vi.stubGlobal('fetch', fetchMock)
    const app = createApp(SimulatorSessionCard, { appId })
    const timers = vi.getTimerCount()
    app.mount(document.createElement('div'))
    await vi.advanceTimersByTimeAsync(33_999)
    expect(fetchMock).toHaveBeenCalledTimes(2)
    await vi.advanceTimersByTimeAsync(1)
    expect(fetchMock).toHaveBeenCalledTimes(4)
    app.unmount()
    expect(vi.getTimerCount()).toBe(timers)
  })

  it('ends loading when an invalidated mount settles and polls again without remembered sessions', async () => {
    vi.useFakeTimers()
    const answers: Array<(response: Response) => void> = []
    vi.stubGlobal('fetch', () => new Promise<Response>(resolve => answers.push(resolve)))
    const container = document.createElement('div')
    const app = createApp(SimulatorSessionCard, { appId })
    app.mount(container)
    try {
      await vi.advanceTimersByTimeAsync(0)
      expect(container.textContent).toContain('loading')
      clearSimulatorSessions()
      answers[0]!(Response.json({ data: [{ id: gone, status: 'in-progress' }] }))
      await vi.advanceTimersByTimeAsync(0)
      expect(container.textContent).not.toContain('loading')
      expect(runningSimulators(appId)).toHaveLength(0)
      await vi.advanceTimersByTimeAsync(30_000)
      expect(answers).toHaveLength(2)
      answers[1]!(Response.json({ data: [] }))
      await vi.advanceTimersByTimeAsync(30_000)
      expect(answers).toHaveLength(2)
    }
    finally {
      app.unmount()
    }
  })

  it('ignores a late detail response after the session epoch changes', async () => {
    let finish!: (response: Response) => void
    rememberSimulator(appId, { id: gone, url: '' })
    vi.stubGlobal('fetch', vi.fn()
      .mockResolvedValueOnce(Response.json({ data: [] }))
      .mockImplementationOnce(() => new Promise<Response>((resolve) => {
        finish = resolve
      })))
    const app = createApp(SimulatorSessionCard, { appId })
    app.mount(document.createElement('div'))
    await vi.waitFor(() => expect(finish).toBeDefined())
    clearSimulatorSessions()
    rememberSimulator(appId, { id: gone, url: '' })
    finish(new Response('{}', { status: 404 }))
    await new Promise(resolve => setTimeout(resolve, 0))
    expect(runningSimulators(appId)).toHaveLength(1)
    app.unmount()
  })

  it('ignores a list answer that a newer request superseded', async () => {
    const other = 'c0635284-7105-4e4e-9299-61b4138f772a'
    const running = { id: other, platform: 'ios', status: 'in-progress', url: 'https://ios-emulator.capgo.app/s/other/', started_at: '2026-11-09T12:00:00.000Z', finished_at: null, build_time_seconds: null, billable_seconds: null }
    const settled = { ...running, status: 'stopped', url: null, finished_at: '2026-11-09T12:07:00.000Z', build_time_seconds: 420, billable_seconds: 840 }
    const answers: Array<(response: Response) => void> = []
    vi.stubGlobal('fetch', vi.fn(async (url: string) => {
      if (url.includes('/private/simulator/?app_id='))
        return new Promise<Response>(resolve => answers.push(resolve))
      throw new Error(`unexpected ${url}`)
    }))
    const container = document.createElement('div')
    const app = createApp(SimulatorSessionCard, { appId })
    app.mount(container)
    await vi.waitFor(() => expect(answers).toHaveLength(1))
    document.dispatchEvent(new Event('visibilitychange'))
    rememberSimulator(appId, { id: other, url: running.url })
    document.dispatchEvent(new Event('visibilitychange'))
    await vi.waitFor(() => expect(answers).toHaveLength(2))
    // The newer request answers first: the session stopped. The older one still says running.
    answers[1]!(new Response(JSON.stringify({ data: [settled] }), { status: 200 }))
    await vi.waitFor(() => expect(container.textContent).toContain('ran:420'))
    answers[0]!(new Response(JSON.stringify({ data: [running] }), { status: 200 }))
    await new Promise(resolve => setTimeout(resolve, 20))
    expect(runningSimulators(appId)).toHaveLength(0)
    expect(container.textContent).toContain('ran:420')
    app.unmount()
  })
})
