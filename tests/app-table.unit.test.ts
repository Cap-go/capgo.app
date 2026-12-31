// @vitest-environment happy-dom

import type { Database } from '../src/types/database.types'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createApp, defineComponent, h, nextTick, ref } from 'vue'
import { createI18n } from 'vue-i18n'
import en from '../messages/en.json'
import DataTable from '../src/components/DataTable.vue'
import AppTable from '../src/components/tables/AppTable.vue'

type AppRow = Database['public']['Tables']['apps']['Row']

const state = vi.hoisted(() => ({
  dashboardByapp: [{ app_id: 'com.example.acme', mau: 42 }, { app_id: 'com.example.app', mau: 7 }],
}))

vi.mock('vue-router', () => ({ useRouter: () => ({ push: vi.fn() }) }))
vi.mock('@capacitor/core', () => ({ Capacitor: { isNativePlatform: () => false } }))
vi.mock('~/services/date', () => ({ formatDate: (value: string) => value }))
vi.mock('~/stores/main', () => ({
  useMainStore: () => ({
    user: { id: 'user-1' },
    dashboardByapp: state.dashboardByapp,
    awaitInitialLoad: vi.fn(async () => true),
  }),
}))
vi.mock('~/stores/organization', () => ({
  useOrganizationStore: () => ({
    currentOrganization: { gid: 'org-1', name: 'Acme' },
    getOrgByAppId: () => ({ role: 'owner' }),
  }),
  getRbacRoleI18nKey: (role: string) => `role-${role}`,
}))
vi.mock('~/services/console', () => ({
  useConsole: () => ({
    rpc: vi.fn(async () => ({ data: [], error: null })),
  }),
}))

const apps: ReturnType<typeof createApp>[] = []

afterEach(() => {
  apps.splice(0).forEach(app => app.unmount())
  document.body.innerHTML = ''
})

function makeAppRow(appId: string, name: string | null = 'Acme App'): AppRow {
  return {
    app_id: appId,
    name,
    owner_org: 'org-1',
    icon_url: null,
    last_version: null,
    last_upload_at: null,
    need_onboarding: false,
    onboarding: {},
    android_store_url: null,
    ios_store_url: null,
    existing_app: true,
    created_at: '2026-12-01T00:00:00.000Z',
    updated_at: '2026-12-01T00:00:00.000Z',
  } as unknown as AppRow
}

function mountAppTable(initialApps: AppRow[]) {
  const appsProp = ref<AppRow[]>(initialApps)
  const container = document.createElement('div')
  document.body.appendChild(container)
  const app = createApp({
    setup: () => () => h(AppTable, { apps: appsProp.value, deleteButton: true }),
  })
  app.use(createI18n({ legacy: false, locale: 'en', messages: { en }, missingWarn: false, fallbackWarn: false }))
  app.component('DataTable', defineComponent({
    props: ['columns', 'elementList'],
    setup(props) {
      return () => h('div', { 'data-test': 'mock-table' }, (props.elementList as any[]).map((row) => {
        const nameCol = (props.columns as any[]).find(col => col.key === 'name')
        return h('div', { 'data-test': 'app-row', 'data-app-id': row.app_id }, [
          nameCol?.renderFunction ? nameCol.renderFunction(row) : row.name,
        ])
      }))
    },
  }))
  app.mount(container)
  apps.push(app)
  return { container, appsProp }
}

describe('AppTable', () => {
  it('renders app_id under duplicate app names and hides redundant subtitle when name matches app_id', async () => {
    const { container } = mountAppTable([
      makeAppRow('com.example.acme', 'Acme App'),
      makeAppRow('com.example.app', 'Acme App'),
      makeAppRow('com.example.same', 'com.example.same'),
    ])
    await nextTick()

    const subtitles = Array.from(container.querySelectorAll('[data-test="app-table-app-id"]')).map(el => el.textContent)
    expect(subtitles).toEqual(['com.example.acme', 'com.example.app'])
  })

  it('clears rendered rows immediately when props.apps becomes empty after MAU loads', async () => {
    const { container, appsProp } = mountAppTable([makeAppRow('com.example.acme', 'Acme App')])

    await vi.waitFor(() => expect(container.querySelectorAll('[data-test="app-row"]')).toHaveLength(1))
    // Give MAU initial load promise a microtask turn to settle so mauDataLoaded becomes true.
    await new Promise(resolve => setTimeout(resolve, 0))
    await nextTick()

    appsProp.value = []
    await nextTick()

    expect(container.querySelectorAll('[data-test="app-row"]')).toHaveLength(0)
  })
})

describe('AppTable search', () => {
  afterEach(() => {
    vi.useRealTimers()
    history.replaceState({}, '', '/')
  })

  function mountSearch({ form = false, regularTable = false, url = '/apps' } = {}) {
    vi.useFakeTimers()
    history.replaceState({}, '', url)
    const container = document.createElement(form ? 'form' : 'div')
    document.body.appendChild(container)
    const search = vi.fn()
    const app = createApp(() => regularTable
      ? h(DataTable, { 'columns': [], 'currentPage': 1, 'total': 0, 'elementList': [], 'onUpdate:search': search })
      : h(AppTable, { 'apps': [], 'serverSidePagination': true, 'deleteButton': true, 'onUpdate:search': search }))
    app.use(createI18n({ legacy: false, locale: 'en', messages: { en }, missingWarn: false }))
    app.component('DataTable', DataTable)
    app.mount(container)
    apps.push(app)
    const input = container.querySelector<HTMLInputElement>('input[enterkeyhint]')!
    function type(value: string) {
      input.value = value
      input.dispatchEvent(new Event('input', { bubbles: true }))
      return nextTick()
    }
    function enter(options: KeyboardEventInit = {}) {
      return input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true, ...options }))
    }
    return { container, input, search, type, enter }
  }

  it('submits only the latest text once and leaves the next edit its full debounce', async () => {
    const { type, enter, search } = mountSearch()
    await type('a')
    await vi.advanceTimersByTimeAsync(500)
    await type('atlas')
    await vi.advanceTimersByTimeAsync(100)
    expect(search).not.toHaveBeenCalled()
    enter()
    enter()
    expect(search.mock.calls).toEqual([['atlas']])
    await vi.advanceTimersByTimeAsync(100)
    await type('atlas two')
    await vi.advanceTimersByTimeAsync(999)
    expect(search).toHaveBeenCalledTimes(1)
    await vi.advanceTimersByTimeAsync(1)
    enter()
    expect(search.mock.calls).toEqual([['atlas'], ['atlas two']])
    await type('')
    enter()
    await vi.advanceTimersByTimeAsync(1100)
    expect(search.mock.calls).toEqual([['atlas'], ['atlas two'], ['']])
  })

  it('leaves repeated, composing and modified Enter alone', async () => {
    const { type, enter, search } = mountSearch()
    await type('atlas')
    for (const options of [{ repeat: true }, { isComposing: true }, { shiftKey: true }])
      expect(enter(options)).toBe(true)
    expect(search).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1000)
    expect(search.mock.calls).toEqual([['atlas']])
  })

  it.each([true, false])('keeps IME confirmation separate from the next Enter (composition ends first=%s)', async (endsFirst) => {
    const { input, type, enter, search } = mountSearch()
    await type('atlas')
    input.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }))
    await type('atlas東京')
    await vi.advanceTimersByTimeAsync(1100)
    if (endsFirst)
      input.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true }))
    expect(enter({ isComposing: !endsFirst })).toBe(true)
    if (!endsFirst)
      input.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true }))
    input.dispatchEvent(new KeyboardEvent('keyup', { key: 'Enter', bubbles: true }))
    await nextTick()
    expect(search).not.toHaveBeenCalled()
    enter()
    expect(search.mock.calls).toEqual([['atlas東京']])
    await vi.advanceTimersByTimeAsync(1100)
    expect(search).toHaveBeenCalledTimes(1)
  })

  it('debounces committed text when the IME confirms without a keyup', async () => {
    const { input, type, enter, search } = mountSearch()
    input.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }))
    await type('東京')
    input.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true }))
    enter()
    await nextTick()
    await vi.advanceTimersByTimeAsync(999)
    expect(search).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    expect(search.mock.calls).toEqual([['東京']])
  })

  it('resumes a pending search when composition is cancelled on blur', async () => {
    const { input, type, enter, search } = mountSearch()
    await type('atlas')
    input.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }))
    enter()
    await vi.advanceTimersByTimeAsync(1100)
    expect(search).not.toHaveBeenCalled()
    input.dispatchEvent(new FocusEvent('focusout', { bubbles: true }))
    await vi.advanceTimersByTimeAsync(1000)
    expect(search.mock.calls).toEqual([['atlas']])
  })

  it.each([{ form: true }, { regularTable: true }])('keeps native Enter and normal typing debounce for %o', async (options) => {
    const { type, enter, search } = mountSearch(options)
    await type('atlas')
    expect(enter()).toBe(true)
    await vi.advanceTimersByTimeAsync(999)
    expect(search).not.toHaveBeenCalled()
    await vi.advanceTimersByTimeAsync(1)
    expect(search.mock.calls).toEqual([['atlas']])
  })

  it('does not resubmit a restored search or revive text after clearing or leaving', async () => {
    const { type, enter, search, container } = mountSearch({ url: '/apps?search=atlas' })
    await nextTick()
    enter()
    await vi.advanceTimersByTimeAsync(1100)
    expect(search.mock.calls).toEqual([['atlas']])
    await type('pending')
    container.querySelector<HTMLButtonElement>('[data-test="data-table-empty-clear"]')!.click()
    await vi.advanceTimersByTimeAsync(1100)
    expect(search.mock.calls).toEqual([['atlas'], ['']])
    await type('leaving')
    apps.pop()!.unmount()
    history.replaceState({}, '', '/settings')
    await vi.advanceTimersByTimeAsync(1100)
    expect(location.search).toBe('')
    expect(search).toHaveBeenCalledTimes(2)
  })
})
