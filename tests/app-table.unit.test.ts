// @vitest-environment happy-dom

import type { Database } from '../src/types/database.types'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createApp, defineComponent, h, nextTick, ref } from 'vue'
import { createI18n } from 'vue-i18n'
import en from '../messages/en.json'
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
