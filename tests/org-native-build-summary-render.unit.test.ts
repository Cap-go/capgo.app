// @vitest-environment happy-dom
import type { BuildSummaryRow } from '../src/services/buildCharts'
import { createPinia } from 'pinia'
import { expect, it, vi } from 'vitest'
import { createApp, h, nextTick, reactive } from 'vue'
import { createI18n } from 'vue-i18n'
import messages from '../messages/en.json'
import OrgNativeBuildStatsPanel from '../src/components/dashboard/OrgNativeBuildStatsPanel.vue'
import RefreshButton from '../src/components/RefreshButton.vue'
import { fetchAllRows } from '../src/services/buildCharts'
import { formatLocalDateTime } from '../src/services/date'

vi.mock('~/services/console', () => ({ useConsole: () => ({}) }))
vi.mock('~/stores/organization', () => ({ useOrganizationStore: () => ({ organizations: [] }) }))
vi.mock('~/components/dashboard/BuildStatsCard.vue', () => ({ default: () => null }))
vi.mock('~/components/dashboard/BuildTimeCard.vue', () => ({ default: () => null }))
vi.mock('~/services/buildCharts', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/services/buildCharts')>()
  return { ...actual, fetchAllRows: vi.fn() }
})
vi.mock('~/services/date', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/services/date')>()
  return { ...actual, formatLocalDateTime: vi.fn(actual.formatLocalDateTime) }
})

it('skips unchanged build cells while reloading and updates names, dates and new results', async () => {
  const row: BuildSummaryRow = {
    app_id: 'com.example.test', status: 'succeeded', created_at: '2026-01-01T10:00:00Z',
    started_at: null, completed_at: null, runner_wait_seconds: null,
  }
  const apps = reactive([{ app_id: row.app_id, name: 'Test' }])
  const pending = Promise.withResolvers<BuildSummaryRow[]>()
  vi.mocked(fetchAllRows).mockResolvedValueOnce([row]).mockReturnValueOnce(pending.promise)
  const host = document.createElement('div')
  const app = createApp(OrgNativeBuildStatsPanel, { orgId: 'org-1', apps })
  app.use(createPinia())
  app.component('RefreshButton', RefreshButton)
  app.use(createI18n({ legacy: false, locale: 'en', messages: { en: messages } }))
  app.component('RouterLink', (_, { slots }) => h('a', slots.default?.()))
  app.mount(host)
  try {
    await Promise.resolve()
    await nextTick()
    const link = host.querySelector('tbody a')
    expect(link?.textContent).toBe('Test')
    expect(formatLocalDateTime).toHaveBeenCalledWith(row.created_at)
    vi.mocked(formatLocalDateTime).mockClear()

    const reload = host.querySelector<HTMLButtonElement>('button[aria-label="Reload"]')!
    reload.click()
    await nextTick()
    expect(reload.disabled).toBe(true)
    expect(formatLocalDateTime).not.toHaveBeenCalled()

    apps[0].name = 'Renamed'
    await nextTick()
    expect(link?.textContent).toBe('Renamed')

    const later = { ...row, created_at: '2026-01-02T10:00:00Z' }
    pending.resolve([row, later])
    await pending.promise
    await nextTick()
    expect(reload.disabled).toBe(false)
    expect(host.querySelector('tbody td:nth-child(2)')?.textContent).toBe('2')
    expect(formatLocalDateTime).toHaveBeenLastCalledWith(later.created_at)

    // A resumed device can have a different zone before the next response.
    const options = Intl.DateTimeFormat().resolvedOptions()
    const timeZone = options.timeZone === 'Asia/Tokyo' ? 'UTC' : 'Asia/Tokyo'
    vi.spyOn(Intl.DateTimeFormat.prototype, 'resolvedOptions').mockReturnValue({ ...options, timeZone })
    vi.mocked(formatLocalDateTime).mockReturnValueOnce('New local time')
    const refresh = Promise.withResolvers<BuildSummaryRow[]>()
    vi.mocked(fetchAllRows).mockReturnValueOnce(refresh.promise)
    reload.click()
    await nextTick()
    expect(host.querySelector('tbody td:last-child')?.textContent).toBe('New local time')
    expect(host.querySelector('tbody a')).toBe(link)
    refresh.resolve([])
    await refresh.promise
    await nextTick()
    expect(host.querySelector('table')).toBeNull()
  }
  finally {
    vi.restoreAllMocks()
    app.unmount()
  }
})
