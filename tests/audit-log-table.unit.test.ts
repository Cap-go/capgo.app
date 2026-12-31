// @vitest-environment happy-dom
import type { App } from 'vue'
import { createPinia, setActivePinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createApp, nextTick } from 'vue'
import { createI18n } from 'vue-i18n'
import messages from '../messages/en.json'
import AuditLogTable from '../src/components/tables/AuditLogTable.vue'
import { useDialogV2Store } from '../src/stores/dialogv2'

const mocks = vi.hoisted(() => ({
  from: vi.fn(),
  getMembers: vi.fn(),
  toastError: vi.fn(),
}))

vi.mock('vue-sonner', () => ({
  toast: {
    error: mocks.toastError,
    success: vi.fn(),
    info: vi.fn(),
  },
}))

vi.mock('~/services/console', () => ({
  getConsoleApiHost: () => 'https://api.example.test',
  useConsole: () => ({
    from: mocks.from,
  }),
}))

vi.mock('~/stores/organization', () => ({
  useOrganizationStore: () => ({
    getMembers: mocks.getMembers,
  }),
}))

const LIST_SELECT = 'id, created_at, table_name, record_id, operation, user_id, org_id, changed_fields, actor_type, actor_user_id, actor_user_email, actor_apikey_id, actor_apikey_name'
const DETAIL_SELECT = 'old_record, new_record'

const listRow = {
  id: 42,
  created_at: '2026-12-07T00:00:00Z',
  table_name: 'apps',
  record_id: 'com.example.app',
  operation: 'INSERT',
  user_id: null,
  org_id: 'org-1',
  changed_fields: null,
  actor_type: 'system',
  actor_user_id: null,
  actor_user_email: null,
  actor_apikey_id: null,
  actor_apikey_name: null,
}

interface QueryCall {
  table: string
  select?: string
  eqs: Array<[string, unknown]>
  maybeSingle: boolean
}

let mounted: Array<{ app: App, host: HTMLElement }> = []
let queryCalls: QueryCall[] = []
let detailResult: { data: unknown, error: unknown } | (() => Promise<{ data: unknown, error: unknown }>) = {
  data: { old_record: null, new_record: { name: 'Example App', owner_org: 'org-1' } },
  error: null,
}

function mountTable() {
  const host = document.createElement('div')
  document.body.appendChild(host)
  const teleportTarget = document.createElement('div')
  teleportTarget.id = 'dialog-v2-content'
  document.body.appendChild(teleportTarget)
  const pinia = createPinia()
  setActivePinia(pinia)
  const i18n = createI18n({
    legacy: false,
    locale: 'en',
    messages: { en: messages },
  })
  const app = createApp(AuditLogTable, { orgId: 'org-1' })
  app.use(pinia)
  app.use(i18n)
  app.component('Spinner', { template: '<span data-testid="spinner" />' })
  app.mount(host)
  mounted.push({ app, host })
  return { host, pinia, teleportTarget }
}

async function flushPromises(ticks = 8) {
  for (let i = 0; i < ticks; i++) {
    await Promise.resolve()
    await nextTick()
  }
}

beforeEach(() => {
  vi.clearAllMocks()
  queryCalls = []
  detailResult = {
    data: { old_record: null, new_record: { name: 'Example App', owner_org: 'org-1' } },
    error: null,
  }
  mocks.getMembers.mockResolvedValue([])
  mocks.from.mockImplementation((table: string) => {
    const call: QueryCall = { table, eqs: [], maybeSingle: false }
    queryCalls.push(call)
    const builder: any = {
      select: (columns: string) => {
        call.select = columns
        return builder
      },
      eq: (col: string, val: unknown) => {
        call.eqs.push([col, val])
        return builder
      },
      order: () => builder,
      or: () => builder,
      ilike: () => builder,
      range: async () => ({ data: [listRow], error: null, count: 1 }),
      maybeSingle: async () => {
        call.maybeSingle = true
        if (typeof detailResult === 'function')
          return detailResult()
        return detailResult
      },
    }
    return builder
  })
})

afterEach(() => {
  for (const { app, host } of mounted) {
    app.unmount()
    host.remove()
  }
  mounted = []
  document.querySelectorAll('#dialog-v2-content').forEach(el => el.remove())
})

describe('AuditLogTable list and detail payloads', () => {
  it('lists only rendered columns and omits old_record/new_record', async () => {
    const { host } = mountTable()
    await flushPromises()

    expect(queryCalls).toHaveLength(1)
    expect(queryCalls[0].table).toBe('audit_logs')
    expect(queryCalls[0].select).toBe(LIST_SELECT)
    expect(queryCalls[0].select).not.toContain('*')
    expect(queryCalls[0].select).not.toContain('old_record')
    expect(queryCalls[0].select).not.toContain('new_record')
    expect(queryCalls[0].eqs).toContainEqual(['org_id', 'org-1'])
    expect(host.textContent).toContain(messages.view)
    expect(host.querySelectorAll('tbody tr')).toHaveLength(1)
  })

  it('fetches old_record and new_record for the opened row scoped to the org', async () => {
    const { teleportTarget, pinia } = mountTable()
    await flushPromises()

    const viewCell = Array.from(document.querySelectorAll('td')).find(cell => cell.textContent?.trim() === messages.view)
    expect(viewCell).toBeTruthy()
    viewCell!.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    await flushPromises()

    expect(queryCalls).toHaveLength(2)
    expect(queryCalls[1].select).toBe(DETAIL_SELECT)
    expect(queryCalls[1].eqs).toEqual([['id', 42], ['org_id', 'org-1']])
    expect(queryCalls[1].maybeSingle).toBe(true)
    expect(teleportTarget.textContent).toContain('Example App')
    expect(teleportTarget.textContent).toContain(messages['new-record'])

    useDialogV2Store(pinia).closeDialog()
    await flushPromises()
  })

  it('shows an error in the modal when the detail fetch drops', async () => {
    detailResult = async () => {
      throw new Error('Failed to fetch')
    }
    const { teleportTarget } = mountTable()
    await flushPromises()

    const viewCell = Array.from(document.querySelectorAll('td')).find(cell => cell.textContent?.trim() === messages.view)
    viewCell!.dispatchEvent(new MouseEvent('click', { bubbles: true }))
    await flushPromises()

    expect(mocks.toastError).toHaveBeenCalledWith(messages['error-fetching-audit-logs'])
    expect(teleportTarget.textContent).toContain(messages['error-fetching-audit-logs'])
    expect(teleportTarget.textContent).not.toContain(messages['new-record'])
  })
})
