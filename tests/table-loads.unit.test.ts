// @vitest-environment happy-dom
import type { App, Component } from 'vue'
import { createPinia } from 'pinia'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createApp, defineComponent, h, nextTick, onMounted, ref } from 'vue'
import { createI18n } from 'vue-i18n'
import messages from '../messages/en.json'
import DataTable from '../src/components/DataTable.vue'
import TableLog from '../src/components/TableLog.vue'
import BundleTable from '../src/components/tables/BundleTable.vue'
import DeploymentTable from '../src/components/tables/DeploymentTable.vue'
import DeviceTable from '../src/components/tables/DeviceTable.vue'
import LogTable from '../src/components/tables/LogTable.vue'
import * as date from '../src/services/date'

const from = vi.hoisted(() => vi.fn())
vi.mock('~/services/console', () => ({
  getConsoleApiHost: () => 'https://api.example.test',
  useConsole: () => ({ from, auth: { getSession: async () => ({ data: { session: {} } }) } }),
}))
vi.mock('vue-router', () => ({
  useRoute: () => ({ query: Object.fromEntries(new URLSearchParams(location.search)) }),
  useRouter: () => ({}),
}))
vi.mock('~/services/permissions', () => ({ checkPermissions: async () => false }))
vi.mock('~/stores/dialogv2', () => ({ useDialogV2Store: () => ({}) }))
vi.mock('~/components/DateRangePicker.vue', () => ({ default: () => null }))

let app: App
const host = document.createElement('div')
const opened = ref(false)
const appId = ref('com.example.test')
const requests: string[] = []
const bundleQueries: { start: number, deleted: boolean, ascending: boolean, search: string }[] = []
let pageCount: number | null
let anyCount: number | null
const delay = () => new Promise(resolve => setTimeout(resolve, 50))
const table = defineComponent({
  inheritAttrs: false,
  props: ['elementList'],
  emits: ['reload', 'update:filters'],
  setup(props, { slots, emit }) {
    onMounted(() => emit('reload'))
    return () => h('div', [
      h('output', String(props.elementList.length)),
      h('button', { onClick: () => {
        emit('update:filters', { deleted: true })
        emit('reload')
      } }, 'deleted'),
      opened.value ? slots['filter-extras']?.() : null,
    ])
  },
})

function mount(component: Component, dataTable: Component = table) {
  app = createApp(() => h(component, { appId: appId.value, ...(component === DeviceTable ? { versionName: 'selected' } : {}) }))
  app.component('DataTable', dataTable)
  app.component('TableLog', TableLog)
  app.component('Spinner', () => null)
  app.use(createPinia())
  app.use(createI18n({ legacy: false, locale: 'en', messages: { en: messages } }))
  app.mount(host)
}

beforeEach(() => {
  vi.useFakeTimers()
  opened.value = false
  appId.value = 'com.example.test'
  requests.length = 0
  bundleQueries.length = 0
  pageCount = anyCount = 1
  from.mockImplementation((name: string) => {
    const source = appId.value
    let head = false
    let channelSearch = false
    let deleted = false
    let start = 0
    let ascending = false
    let search = ''
    const query = {
      select(_: string, options?: { head: boolean }) { head = !!options?.head; return query },
      eq(key: string, value: boolean) { if (key === 'deleted') deleted = value; return query },
      neq: () => query,
      in: () => query,
      range(value: number) { start = value; return query },
      order(_: string, options: { ascending: boolean }) { ascending = options.ascending; return query },
      ilike() { channelSearch = true; return query },
      like(_: string, value: string) { search = value; return query },
      limit: () => query,
      async then(resolve: (result: unknown) => void) {
        if (!head && name === 'app_versions')
          bundleQueries.push({ start, deleted, ascending, search })
        requests.push(head ? 'count' : name)
        const count = head ? anyCount : pageCount
        await delay()
        if (source === 'com.example.slow')
          await delay()
        if (channelSearch)
          resolve({ data: [] })
        else if (count === null)
          resolve({ count, data: null, error: 'failed' })
        else
          resolve({ count, data: count ? [{ id: 1, name: source, deleted }] : [] })
      },
    }
    return query
  })
  vi.stubGlobal('fetch', vi.fn(async (_url: string, options: RequestInit) => {
    const { limit } = JSON.parse(String(options.body))
    await delay()
    return { ok: true, json: async () => limit ? { data: [{ version_name: 'one' }] } : { count: 1 } }
  }))
})

afterEach(() => {
  app?.unmount()
  history.replaceState({}, '', '/')
  vi.restoreAllMocks()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

it.each(['', '?action=ping&search=test&sort_created_at=asc&start=2025-01-01&end=2025-01-02'])('loads logs once after URL restoration %s', async (query) => {
  history.replaceState({}, '', `/${query}`)
  vi.mocked(fetch).mockResolvedValue({ ok: true, json: async () => [] } as Response)
  mount(LogTable)
  await vi.advanceTimersByTimeAsync(1000)
  expect(fetch).toHaveBeenCalledTimes(1)
  if (query)
    expect(JSON.parse(String(vi.mocked(fetch).mock.calls[0][1]?.body))).toMatchObject({ actions: ['ping'], search: 'test', order: [{ key: 'created_at', sortable: 'asc' }] })
})

it('skips unchanged log cells during filtering and reloads but tracks row edits and appends', async () => {
  const rows = ref([{ value: 'first' }])
  const displayFunction = vi.fn((row: { value: string }) => row.value)
  const columns = [{ key: 'value', label: 'Value', displayFunction, to: (row: { value: string }) => `/device/${row.value}` }]
  const loading = ref(false)
  const filters = ref<Record<string, boolean>>({ 'action-get': false })
  mount(() => h(TableLog, {
    'appId': appId.value,
    'currentPage': 1,
    columns,
    'elementList': rows.value,
    'isLoading': loading.value,
    'filterText': 'filter-actions',
    'filters': filters.value,
    'onUpdate:filters': (value: Record<string, boolean>) => { filters.value = value },
  }))
  await nextTick()
  expect(displayFunction).toHaveBeenCalled()
  displayFunction.mockClear()
  const button = host.querySelector<HTMLButtonElement>('[data-test="log-table-filters-open"]')!
  button.click()
  await nextTick()
  document.querySelector<HTMLInputElement>('#log-filter-option-action-get')!.click()
  await nextTick()
  expect(button.textContent).toContain('(1)')
  window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
  await nextTick()
  expect(document.querySelector('[data-test="log-table-filters-modal"]')).toBeNull()
  loading.value = true
  await nextTick()
  expect(host.querySelector('button[aria-busy="true"]')).toBeTruthy()
  loading.value = false
  await nextTick()
  expect(displayFunction).not.toHaveBeenCalled()

  rows.value[0]!.value = 'changed'
  await nextTick()
  expect(host.querySelector('tbody a')?.textContent).toBe('changed')
  rows.value.push({ value: 'older' })
  await nextTick()
  expect([...host.querySelectorAll('tbody a')].map(a => a.getAttribute('href'))).toEqual(['/device/changed', '/device/older'])

  rows.value = []
  await nextTick()
  expect(host.querySelector('tbody')?.textContent).toContain(messages.no_elements_found)
  loading.value = true
  await nextTick()
  expect(host.querySelectorAll('tbody tr.animate-pulse')).toHaveLength(10)
})

it.each([
  { name: 'logs', component: LogTable },
  { name: 'deployments', component: DeploymentTable },
])('refreshes dates in $name only when the system time zone changes', async ({ component }) => {
  let timeZone = 'UTC'
  const { DateTimeFormat } = Intl
  vi.spyOn(Intl, 'DateTimeFormat').mockImplementation(function (locales, options) {
    return new DateTimeFormat(locales, { timeZone, ...options })
  })
  const formatDate = vi.spyOn(date, 'formatDate')
  const row = { action: 'set', device_id: 'device', version: 1, version_name: 'v1', created_at: '2026-01-01T12:00:00Z' }
  vi.mocked(fetch).mockResolvedValue({ ok: true, json: async () => [row] } as Response)
  mount(component)
  await vi.advanceTimersByTimeAsync(1)
  const cell = host.querySelector('tbody td')!
  expect(cell.textContent).toContain('12:00')
  formatDate.mockClear()
  await vi.advanceTimersByTimeAsync(60_000)
  expect(formatDate).not.toHaveBeenCalled()

  timeZone = 'Asia/Tokyo'
  await vi.advanceTimersByTimeAsync(60_000)
  expect(host.querySelector('tbody td')).toBe(cell)
  expect(cell.textContent).toContain('21:00')
  await vi.advanceTimersByTimeAsync(60_000)
  expect(formatDate).toHaveBeenCalledOnce()
  expect(fetch).toHaveBeenCalledOnce()
})

it('shows deployment skeletons and replaces linked rows when the sort changes', async () => {
  vi.mocked(fetch).mockImplementation(async () => {
    const version = vi.mocked(fetch).mock.calls.length
    await delay()
    return { ok: true, json: async () => [{ action: 'set', version, version_name: `v${version}` }] } as Response
  })
  mount(DeploymentTable)
  await vi.advanceTimersByTimeAsync(1)
  expect(host.querySelectorAll('tbody tr.animate-pulse')).toHaveLength(10)
  expect(host.querySelector('table')?.classList.contains('table-fixed')).toBe(false)
  await vi.advanceTimersByTimeAsync(50)
  expect(host.querySelector('tbody a')?.textContent).toBe('v1')
  host.querySelector<HTMLElement>('thead th:nth-child(2)')!.click()
  await vi.advanceTimersByTimeAsync(51)
  expect(JSON.parse(String(vi.mocked(fetch).mock.calls[1][1]?.body)).order).toEqual([{ key: 'action', sortable: 'asc' }])
  expect(host.querySelector('tbody a')?.getAttribute('href')).toBe(`/app/${appId.value}/bundle/2`)
})

it('loads devices alongside counts and only requests filter choices on first open', async () => {
  mount(DeviceTable)
  await vi.advanceTimersByTimeAsync(50)
  expect(host.querySelector('output')?.textContent).toBe('1')
  expect(requests).toEqual([])
  opened.value = true
  await vi.advanceTimersByTimeAsync(50)
  expect(requests).toEqual(['app_versions', 'channels'])
  expect(host.textContent).toContain('selected')
  opened.value = false
  await vi.advanceTimersByTimeAsync(1)
  opened.value = true
  await vi.advanceTimersByTimeAsync(50)
  expect(requests).toHaveLength(2)
})

it('loads restored bundle controls immediately and pages without a delayed second request', async () => {
  history.replaceState({}, '', '/?page=2&sort_created_at=asc&filter=deleted&search=beta')
  pageCount = anyCount = 21
  mount(BundleTable, DataTable)
  await vi.advanceTimersByTimeAsync(150)
  expect(host.textContent).toContain(appId.value)
  expect(bundleQueries).toEqual([{ start: 10, deleted: true, ascending: true, search: '%beta%' }])
  const button = (label: string) => [...host.querySelectorAll('button')].find(b => b.textContent?.trim() === label)!
  button('Next').click()
  await vi.advanceTimersByTimeAsync(150)
  expect(bundleQueries.map(q => q.start)).toEqual([10, 20])
  button('Reload').click()
  await vi.advanceTimersByTimeAsync(2100)
  expect(bundleQueries.map(q => q.start)).toEqual([10, 20, 0])

  const input = host.querySelector<HTMLInputElement>('input[type="text"]')!
  input.value = 'release'
  input.dispatchEvent(new Event('input', { bubbles: true }))
  await vi.advanceTimersByTimeAsync(950)
  expect(bundleQueries).toHaveLength(3)
  await vi.advanceTimersByTimeAsync(1200)
  expect(bundleQueries).toHaveLength(4)
  expect(bundleQueries.at(-1)?.search).toBe('%release%')

  const heading = [...host.querySelectorAll<HTMLElement>('thead th')].find(cell => cell.textContent?.trim() === messages['created-at'])!
  heading.click()
  await vi.advanceTimersByTimeAsync(150)
  expect(bundleQueries).toHaveLength(5)
  expect(bundleQueries.at(-1)?.ascending).toBe(false)
})

it('clamps a stale bundle page with just one follow-up query', async () => {
  history.replaceState({}, '', '/?page=4')
  mount(BundleTable, DataTable)
  await vi.advanceTimersByTimeAsync(2100)
  expect(bundleQueries.map(q => q.start)).toEqual([30, 0])
})

it('shares the active bundle count and fetches metadata alongside channel links', async () => {
  mount(BundleTable)
  await vi.advanceTimersByTimeAsync(100)
  expect(host.querySelector('output')?.textContent).toBe('1')
  const initial = requests.splice(0)
  host.querySelector('button')!.click()
  await vi.advanceTimersByTimeAsync(150)
  expect(initial.filter(name => name === 'count')).toHaveLength(1)
  expect(initial.filter(name => name === 'channels')).toHaveLength(2)
  expect(requests.filter(name => name === 'count')).toHaveLength(2)
  expect(requests).not.toContain('channels')
})

it.each([
  [0, 0, true, true],
  [0, 1, true, false],
  [null, 0, false, false],
] as const)('handles active count %s and overall count %s', async (active, any, empty, hidden) => {
  pageCount = active
  anyCount = any
  mount(BundleTable)
  await vi.advanceTimersByTimeAsync(150)
  expect(Boolean(host.querySelector('[data-test="bundles-empty-state"]'))).toBe(empty)
  expect(Boolean(host.querySelector('output'))).toBe(!hidden)
  expect(requests).not.toContain('app_versions_meta')
  expect(requests).not.toContain('channels')
})

it('retries failed filter choices on reopen and ignores a late previous app', async () => {
  pageCount = null
  opened.value = true
  mount(DeviceTable)
  await vi.advanceTimersByTimeAsync(50)
  expect(requests).toHaveLength(2)
  opened.value = false
  await vi.advanceTimersByTimeAsync(1)
  pageCount = 1
  opened.value = true
  await vi.advanceTimersByTimeAsync(50)
  expect(requests).toHaveLength(4)
  expect(host.querySelector('select')?.textContent).toContain(appId.value)
  appId.value = 'com.example.slow'
  await vi.advanceTimersByTimeAsync(1)
  appId.value = 'com.example.next'
  await vi.advanceTimersByTimeAsync(110)
  expect(host.querySelector('select')?.textContent).toContain(appId.value)
  expect(host.textContent).not.toContain('com.example.slow')
})

it('preserves the log metadata preview, original message, expanded text and copy output', async () => {
  const metadata = { message: '  timeout  ', stack: 'trace\n'.repeat(100) }
  const pretty = JSON.stringify({ ...metadata, filename: 'main.js' }, null, 2)
  const writeText = vi.spyOn(navigator.clipboard, 'writeText').mockResolvedValue()
  vi.mocked(fetch).mockResolvedValue({
    ok: true,
    json: async () => [{ action: 'ping', version_name: '1:main.js', metadata: JSON.stringify(metadata) }],
  } as Response)
  mount(LogTable)
  await vi.advanceTimersByTimeAsync(1)
  expect(host.querySelector('[data-test="log-row-original-error"]')?.textContent).toBe('timeout')
  const trigger = host.querySelector<HTMLButtonElement>('[data-test="log-row-metadata"]')!
  expect(trigger.getAttribute('aria-label')).toContain(pretty.replace(/\s+/g, ' ').slice(0, 80))
  trigger.click()
  await vi.advanceTimersByTimeAsync(1)
  expect(document.querySelector('[data-test="log-row-metadata-popover"] code')?.textContent).toBe(pretty)
  document.querySelector<HTMLButtonElement>('[data-test="log-row-metadata-copy"]')!.click()
  expect(writeText).toHaveBeenCalledWith(pretty)
  writeText.mockRestore()
})
