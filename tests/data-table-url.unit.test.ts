// @vitest-environment happy-dom
import { expect, it, vi } from 'vitest'
import { createApp, reactive } from 'vue'
import { createI18n } from 'vue-i18n'
import DataTable from '../src/components/DataTable.vue'

function createTable(columns = reactive([{ key: 'last_upload_at', label: 'Updated', sortable: 'desc' }]), options = {}) {
  const app = createApp(DataTable, {
    columns,
    total: 0,
    currentPage: 1,
    elementList: [],
    autoReload: false,
    ...options,
  })
  app.use(createI18n({ legacy: false, locale: 'en', missingWarn: false }))
  return app
}

it.each([false, true])('preserves history state and restores only its own URL after a write (navigation=%s)', async (navigate) => {
  vi.useFakeTimers()
  const app = createTable()
  const original = '/apps?org=example#list'
  const destination = '/settings/organization/members?tab=active#team'
  const state = { position: 4 }
  try {
    window.history.replaceState(state, '', original)
    app.mount(document.createElement('div'))
    await vi.advanceTimersByTimeAsync(1100)
    expect(new URLSearchParams(window.location.search).get('sort_last_upload_at')).toBe('desc')
    expect(window.history.state).toEqual(state)
    if (navigate)
      window.history.replaceState({ position: 5 }, '', destination)
    app.unmount()
    expect(window.location.pathname + window.location.search + window.location.hash).toBe(navigate ? destination : original)
    expect(window.history.state).toEqual(navigate ? { position: 5 } : state)
  }
  finally {
    vi.useRealTimers()
  }
})

it('does not write the Apps sort to Members after navigation', async () => {
  vi.useFakeTimers()
  const app = createTable()
  try {
    window.history.replaceState({}, '', '/apps')
    app.mount(document.createElement('div'))
    app.unmount()
    window.history.replaceState({}, '', '/settings/organization/members')
    await vi.advanceTimersByTimeAsync(1100)
    expect(window.location.search).toBe('')
  }
  finally {
    vi.useRealTimers()
  }
})

it.each([false, true])('preserves unrelated edits between writes and restores only table values (external page change=%s)', async (changePage) => {
  vi.useFakeTimers()
  const columns = reactive([{ key: 'last_upload_at', label: 'Updated', sortable: 'desc' }])
  const app = createTable(columns)
  try {
    window.history.replaceState({}, '', '/apps?org=example#list')
    app.mount(document.createElement('div'))
    await vi.advanceTimersByTimeAsync(1100)
    const url = new URL(window.location.href)
    expect(url.searchParams.get('sort_last_upload_at')).toBe('desc')
    url.hash = 'details'
    url.searchParams.set('tab', 'recent')
    window.history.replaceState({ position: 6 }, '', url.href)
    columns[0]!.sortable = 'asc'
    await vi.advanceTimersByTimeAsync(1100)
    const latest = new URL(window.location.href)
    expect(latest.searchParams.get('sort_last_upload_at')).toBe('asc')
    if (changePage)
      latest.searchParams.set('page', '7')
    window.history.replaceState(window.history.state, '', latest.href)
    app.unmount()
    expect(window.location.search).toBe(changePage ? '?org=example&page=7&tab=recent' : '?org=example&tab=recent')
    expect(window.location.hash).toBe('#details')
    expect(window.history.state).toEqual({ position: 6 })
  }
  finally {
    vi.useRealTimers()
  }
})

it('keeps a local table search independent of the page query', async () => {
  vi.useFakeTimers()
  const search = vi.fn()
  const app = createTable(undefined, { syncUrl: false, 'onUpdate:search': search })
  const container = document.createElement('div')
  try {
    window.history.replaceState({}, '', '/groups?search=john')
    app.mount(container)
    await vi.advanceTimersByTimeAsync(1100)
    const input = container.querySelector('input')!
    expect(input.value).toBe('')
    input.value = 'reader'
    input.dispatchEvent(new Event('input'))
    await vi.advanceTimersByTimeAsync(1100)
    expect(search).toHaveBeenLastCalledWith('reader')
    expect(window.location.search).toBe('?search=john')
  }
  finally {
    app.unmount()
    vi.useRealTimers()
  }
})
