// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from 'vitest'
import { createApp } from 'vue'
import BuildLiveProgress from '../src/components/dashboard/BuildLiveProgress.vue'

let jobId = 'job-a'
const token = vi.fn(async () => ({ data: { logs_url: 'https://builder.example.com', logs_token: 'test' } }))
vi.mock('~/services/capgoApi', () => ({ invokeCapgoApi: () => token() }))
vi.mock('~/services/console', () => ({
  useConsole: () => ({
    from: () => ({
      select: () => ({
        eq: () => ({
          maybeSingle: async () => ({ data: { builder_job_id: jobId, status: 'running', created_at: new Date(0).toISOString() } }),
        }),
      }),
    }),
  }),
}))
vi.mock('vue-i18n', () => ({ useI18n: () => ({ t: (key: string) => key }) }))
vi.mock('~/stores/organization', () => ({ useOrganizationStore: () => ({}) }))
vi.mock('~/services/tracking', () => ({ sendEvent: vi.fn() }))
vi.mock('~/services/consoleApiHost', () => ({ buildChinaConsoleCliApiHostArg: () => '' }))

const sockets: Reader[] = []
class Reader extends EventTarget {
  static OPEN = 1
  readyState = Reader.OPEN
  send = vi.fn<(frame: string) => void>()
  constructor() {
    super()
    sockets.push(this)
  }

  open() {
    this.dispatchEvent(new Event('open'))
    return JSON.parse(this.send.mock.calls[0][0]).lastId
  }

  receive(data: unknown) {
    this.dispatchEvent(new MessageEvent('message', { data: JSON.stringify(data) }))
  }

  close() {
    this.dispatchEvent(new Event('close'))
  }
}

let app: ReturnType<typeof createApp>
async function mount() {
  vi.useFakeTimers()
  vi.stubGlobal('WebSocket', Reader)
  app = createApp(BuildLiveProgress, { appId: 'com.example.test', buildId: 'build', platform: 'ios' })
  app.mount(document.createElement('div'))
  await vi.advanceTimersByTimeAsync(0)
}

afterEach(() => {
  app?.unmount()
  vi.useRealTimers()
  vi.unstubAllGlobals()
  sockets.length = 0
  jobId = 'job-a'
  token.mockClear()
})

it('resumes from the last applied batch and isolates replacement jobs', async () => {
  await mount()
  const first = sockets[0]
  expect(first.open()).toBe(0)
  first.receive({ type: 'batch_messages', messages: [{ id: 8, type: 'status', status: 'running' }] })
  first.close()
  await vi.advanceTimersByTimeAsync(2000)
  first.receive({ type: 'status', id: 99, status: 'failed' })
  expect(sockets[1].open()).toBe(8)
  jobId = 'job-b'
  await vi.advanceTimersByTimeAsync(1000)
  expect(sockets[2].open()).toBe(0)
  sockets[2].receive({ id: 1, type: 'status', status: 'running' })
  await vi.advanceTimersByTimeAsync(2000)
  expect(sockets[2].send).toHaveBeenLastCalledWith(JSON.stringify({ type: 'heartbeat', lastId: 1 }))
})

it('ignores a superseded token while the replacement token is pending', async () => {
  const old = Promise.withResolvers<Awaited<ReturnType<typeof token>>>()
  const current = Promise.withResolvers<Awaited<ReturnType<typeof token>>>()
  token.mockReturnValueOnce(old.promise).mockReturnValueOnce(current.promise)
  await mount()
  jobId = 'job-b'
  await vi.advanceTimersByTimeAsync(3000)
  const response = { data: { logs_url: 'https://builder.example.com', logs_token: 'test' } }
  old.resolve(response)
  await vi.advanceTimersByTimeAsync(0)
  expect(sockets).toHaveLength(0)
  current.resolve(response)
  await vi.advanceTimersByTimeAsync(0)
  expect(sockets[0].open()).toBe(0)
})

it('stops retrying after five drops without data', async () => {
  await mount()
  for (let i = 0; i <= 5; i++) {
    expect(sockets[i].open()).toBe(0)
    sockets[i].close()
    await vi.advanceTimersByTimeAsync(2000 * (i + 1))
  }
  expect(token).toHaveBeenCalledTimes(6)
})
