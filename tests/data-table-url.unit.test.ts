// @vitest-environment happy-dom
import { expect, it, vi } from 'vitest'
import { createApp } from 'vue'
import { createI18n } from 'vue-i18n'
import DataTable from '../src/components/DataTable.vue'

function createTable() {
  const app = createApp(DataTable, {
    columns: [{ key: 'last_upload_at', label: 'Updated', sortable: 'desc' }],
    total: 0,
    currentPage: 1,
    elementList: [],
    autoReload: false,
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
