// @vitest-environment happy-dom
import type { App } from 'vue'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createApp, h, ref } from 'vue'
import { createI18n } from 'vue-i18n'
import messages from '../messages/en.json'
import TableLog from '../src/components/TableLog.vue'
import LogTable from '../src/components/tables/LogTable.vue'

const { getSession, error } = vi.hoisted(() => ({ getSession: vi.fn(), error: vi.fn() }))
vi.mock('~/services/console', () => ({
  getConsoleApiHost: () => 'https://api.example.test',
  useConsole: () => ({ auth: { getSession } }),
}))
vi.mock('vue-router', () => ({
  useRoute: () => ({ query: {} }),
  useRouter: () => ({}),
}))
vi.mock('vue-sonner', () => ({ toast: { error } }))
vi.mock('~/components/DateRangePicker.vue', () => ({ default: () => null }))

const session = { data: { session: {} } }
const host = document.createElement('div')
const appId = ref('')
const visible = ref(true)
let app: App

function mount() {
  app = createApp(() => visible.value ? h(LogTable, { appId: appId.value }) : null)
  app.component('TableLog', TableLog)
  app.component('Spinner', () => null)
  app.use(createI18n({ legacy: false, locale: 'en', messages: { en: messages } }))
  app.mount(host)
}

beforeEach(() => {
  vi.useFakeTimers()
  visible.value = true
  appId.value = 'com.example.first'
  error.mockClear()
  getSession.mockReset().mockResolvedValue(session)
  vi.stubGlobal('fetch', vi.fn())
})

afterEach(() => {
  app.unmount()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

it('aborts an obsolete log body and ignores its late result even if the transport ignores cancellation', async () => {
  const stale = Promise.withResolvers<unknown[]>()
  vi.mocked(fetch)
    .mockResolvedValueOnce({ ok: true, json: () => stale.promise } as Response)
    .mockResolvedValueOnce(Response.json([{ action: 'ping', version_name: 'latest' }]))
  mount()
  await vi.advanceTimersByTimeAsync(1)
  appId.value = 'com.example.next'
  await vi.advanceTimersByTimeAsync(1)
  expect(vi.mocked(fetch).mock.calls[0][1]?.signal?.aborted).toBe(true)
  stale.resolve([{ action: 'ping', version_name: 'stale' }])
  await vi.advanceTimersByTimeAsync(1)
  expect(host.querySelector('[data-test="log-row-version"]')?.textContent).toBe('latest')
  expect(error).not.toHaveBeenCalled()
})

it.each([true, false])('skips obsolete reads during session lookup (leave page = %s)', async (leave) => {
  const pending = Promise.withResolvers<typeof session>()
  getSession.mockReturnValue(pending.promise)
  vi.mocked(fetch).mockResolvedValue(Response.json([]))
  mount()
  appId.value = 'com.example.next'
  await vi.advanceTimersByTimeAsync(1)
  expect(getSession).toHaveBeenCalledTimes(2)
  visible.value = !leave
  await vi.advanceTimersByTimeAsync(1)
  pending.resolve(session)
  await vi.advanceTimersByTimeAsync(1)
  expect(fetch).toHaveBeenCalledTimes(leave ? 0 : 1)
  expect(error).not.toHaveBeenCalled()
})

async function openFilters() {
  host.querySelector<HTMLButtonElement>('[data-test="log-table-filters-open"]')!.click()
  await vi.advanceTimersByTimeAsync(1)
  return document.querySelectorAll<HTMLButtonElement>('[data-test="log-table-filter-shortcut"]')
}

it('debounces filter changes and requests only the final selection', async () => {
  vi.mocked(fetch).mockImplementation(async () => Response.json([]))
  mount()
  await vi.advanceTimersByTimeAsync(1)
  const shortcuts = await openFilters()
  shortcuts[0].click()
  await vi.advanceTimersByTimeAsync(400)
  shortcuts[2].click()
  await vi.advanceTimersByTimeAsync(699)
  expect(fetch).toHaveBeenCalledTimes(1)
  await vi.advanceTimersByTimeAsync(1)
  expect(fetch).toHaveBeenCalledTimes(2)
  const { actions } = JSON.parse(String(vi.mocked(fetch).mock.calls[1][1]?.body))
  expect(actions).toContain('app_launch_ready')
  expect(actions).not.toContain('download_fail')
})

it('stops the current read and a queued action filter on departure without an error toast', async () => {
  vi.mocked(fetch).mockImplementation((_url, init) => new Promise((_resolve, reject) => {
    init?.signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')))
  }))
  mount()
  await vi.advanceTimersByTimeAsync(1)
  const shortcuts = await openFilters()
  shortcuts[0].click()
  await vi.advanceTimersByTimeAsync(100)
  visible.value = false
  await vi.advanceTimersByTimeAsync(1000)
  expect(getSession).toHaveBeenCalledTimes(1)
  expect(vi.mocked(fetch).mock.calls[0][1]?.signal?.aborted).toBe(true)
  expect(error).not.toHaveBeenCalled()
})

it('reports a dropped connection on the active read and allows a retry', async () => {
  vi.mocked(fetch).mockRejectedValueOnce(new TypeError('Network failure')).mockResolvedValueOnce(Response.json([]))
  mount()
  await vi.advanceTimersByTimeAsync(1)
  expect(error).toHaveBeenCalledTimes(1)
  host.querySelector<HTMLButtonElement>('button[aria-label="Reload"]')!.click()
  await vi.advanceTimersByTimeAsync(1)
  expect(fetch).toHaveBeenCalledTimes(2)
  expect(error).toHaveBeenCalledTimes(1)
})
