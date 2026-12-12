// @vitest-environment happy-dom
import { expect, it, vi } from 'vitest'
import { createApp } from 'vue'
import { createI18n } from 'vue-i18n'
import DataTable from '../src/components/DataTable.vue'

it('does not write the Apps sort to Members after navigation', async () => {
  vi.useFakeTimers()
  const app = createApp(DataTable, {
    columns: [{ key: 'last_upload_at', label: 'Updated', sortable: 'desc' }],
    total: 0,
    currentPage: 1,
    elementList: [],
    autoReload: false,
  })
  app.use(createI18n({ legacy: false, locale: 'en', missingWarn: false }))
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
