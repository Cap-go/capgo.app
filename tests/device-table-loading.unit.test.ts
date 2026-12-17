// @vitest-environment happy-dom
import type { App } from 'vue'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createApp } from 'vue'
import { createI18n } from 'vue-i18n'
import messages from '../messages/en.json'
import DataTable from '../src/components/DataTable.vue'
import DeviceTable from '../src/components/tables/DeviceTable.vue'

vi.mock('~/services/console', () => ({
  getConsoleApiHost: () => 'https://api.example.test',
  useConsole: () => ({ auth: { getSession: async () => ({ data: { session: {} } }) } }),
}))
vi.mock('vue-router', () => ({ useRouter: () => ({}) }))
vi.mock('~/components/DateRangePicker.vue', () => ({ default: () => null }))

let app: App
const host = document.createElement('div')
const pages: Array<Record<string, unknown>> = []
let counts = 0

beforeEach(() => {
  vi.useFakeTimers()
  counts = 0
  pages.length = 0
  vi.stubGlobal('fetch', vi.fn(async (_url: string, options: RequestInit) => {
    const body = JSON.parse(String(options.body))
    if (body.limit)
      pages.push(body)
    else
      counts++
    await new Promise(resolve => setTimeout(resolve, 40))
    const row = { device_id: body.cursor || body.offset ? 'second-device' : 'first-device', version_name: '1.0.0' }
    return { ok: true, json: async () => body.limit ? { data: [row], nextCursor: 'next', hasMore: true } : { count: 15 } }
  }))
  app = createApp(DeviceTable, { appId: 'com.example.test' })
  app.component('DataTable', DataTable)
  app.use(createI18n({ legacy: false, locale: 'en', messages: { en: messages } }))
})

afterEach(() => {
  app.unmount()
  history.replaceState({}, '', '/')
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

it('loads devices and cursor pages immediately without delayed duplicate reads', async () => {
  app.mount(host)
  await vi.advanceTimersByTimeAsync(40)
  expect(host.textContent).toContain('first-device')
  const button = (label: string) => Array.from(host.querySelectorAll('button')).find(b => b.textContent.trim() === label)!
  button('Next').click()
  await vi.advanceTimersByTimeAsync(40)
  expect(host.textContent).toContain('second-device')
  await vi.advanceTimersByTimeAsync(2100)
  expect(pages).toHaveLength(2)
  expect(pages[1].cursor).toBe('next')
  expect(counts).toBe(2)
  button('Reload').click()
  await vi.advanceTimersByTimeAsync(2100)
  expect(pages).toHaveLength(3)
  expect(counts).toBe(4)
  expect(host.textContent).toContain('first-device')
})

it('restores table controls before the first read and keeps typing debounced', async () => {
  history.replaceState({}, '', '/?search=old&filter=Override&sort_updated_at=asc&page=2')
  app.mount(host)
  await vi.advanceTimersByTimeAsync(80)
  expect(pages).toHaveLength(1)
  expect(pages[0]).toMatchObject({ search: 'old', offset: 10, overrides: true, order: [{ key: 'updated_at', sortable: 'asc' }] })
  const input = host.querySelector<HTMLInputElement>('input[placeholder]')!
  input.value = 'new'
  input.dispatchEvent(new Event('input', { bubbles: true }))
  await vi.advanceTimersByTimeAsync(900)
  expect(pages).toHaveLength(1)
  await vi.advanceTimersByTimeAsync(1200)
  expect(pages).toHaveLength(2)
  expect(pages[1].search).toBe('new')
  expect(pages[1].offset).toBeUndefined()
  expect(host.textContent).toContain('first-device')
})

it('clamps a restored page past the end without a second page read', async () => {
  history.replaceState({}, '', '/?page=99')
  app.mount(host)
  await vi.advanceTimersByTimeAsync(2100)
  expect(pages).toHaveLength(1)
  expect(pages[0].offset).toBe(10)
  expect(counts).toBe(2)
  expect(host.textContent).toContain('second-device')
})
