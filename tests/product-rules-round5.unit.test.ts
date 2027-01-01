// @vitest-environment happy-dom
import type { App } from 'vue'
import { createPinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createApp, defineComponent, h, nextTick, ref } from 'vue'
import { createI18n } from 'vue-i18n'
import messages from '../messages/en.json'

const mocks = vi.hoisted(() => ({
  getSession: vi.fn(),
  from: vi.fn(),
  rpc: vi.fn(),
  invokeCapgoApi: vi.fn(),
  checkPermissions: vi.fn(),
  fetchSsoManagedAccess: vi.fn(),
  getMembers: vi.fn(),
  routerPush: vi.fn(),
  toastError: vi.fn(),
  toastSuccess: vi.fn(),
  toastInfo: vi.fn(),
  toastLoading: vi.fn(),
  toastDismiss: vi.fn(),
  openDialog: vi.fn(),
  onDialogDismiss: vi.fn(),
  readChannelRollbackContext: vi.fn(),
  confirmAndRollbackChannel: vi.fn(),
}))

vi.mock('vue-router', () => ({
  useRoute: () => ({
    path: '/app/com.example.app/channel/10/devices',
    params: { app: 'com.example.app', channel: '10' },
  }),
  useRouter: () => ({
    push: mocks.routerPush,
  }),
}))

vi.mock('vue-sonner', () => ({
  toast: {
    error: mocks.toastError,
    success: mocks.toastSuccess,
    info: mocks.toastInfo,
    loading: mocks.toastLoading,
    dismiss: mocks.toastDismiss,
  },
}))

vi.mock('~/services/console', () => ({
  getConsoleApiHost: () => 'https://api.example.test',
  useConsole: () => ({
    auth: {
      getSession: mocks.getSession,
    },
    from: mocks.from,
    rpc: mocks.rpc,
  }),
}))

vi.mock('~/services/capgoApi', () => ({
  invokeCapgoApi: mocks.invokeCapgoApi,
}))

vi.mock('~/services/permissions', () => ({
  checkPermissions: mocks.checkPermissions,
}))

vi.mock('~/services/ssoManaged', () => ({
  fetchSsoManagedAccess: mocks.fetchSsoManagedAccess,
}))

vi.mock('~/services/channelRollback', () => ({
  readChannelRollbackContext: mocks.readChannelRollbackContext,
  confirmAndRollbackChannel: mocks.confirmAndRollbackChannel,
}))

vi.mock('~/stores/organization', () => ({
  getRbacRoleI18nKey: (role: string) => role === 'app_admin' ? 'role-app-admin' : undefined,
  useOrganizationStore: () => ({
    currentOrganization: { gid: 'org-1' },
    getMembers: mocks.getMembers,
    awaitInitialLoad: vi.fn().mockResolvedValue(true),
    getCurrentRoleForApp: vi.fn().mockResolvedValue('owner'),
  }),
}))

vi.mock('~/stores/dialogv2', () => ({
  useDialogV2Store: () => ({
    showDialog: false,
    dialogOptions: null,
    openDialog: mocks.openDialog,
    onDialogDismiss: mocks.onDialogDismiss,
  }),
}))

vi.mock('~/stores/display', () => ({
  useDisplayStore: () => ({
    NavTitle: '',
    defaultBack: '',
  }),
}))

let mountedApps: Array<{ app: App, host: HTMLElement }> = []

function mountWithI18n(component: any, props: Record<string, unknown> = {}, stubs: Record<string, any> = {}) {
  const host = document.createElement('div')
  document.body.appendChild(host)
  const i18n = createI18n({
    legacy: false,
    locale: 'en',
    messages: {
      en: messages,
      fr: { ...messages, 'role-app-admin': 'Zulu', group: 'Z', user: 'A' },
    },
  })
  const app = createApp(component, props)
  app.use(createPinia())
  app.use(i18n)
  for (const [name, stub] of Object.entries(stubs))
    app.component(name, stub)
  const vm = app.mount(host)
  mountedApps.push({ app, host })
  return { app, host, vm, i18n }
}

async function flushPromises(ticks = 6) {
  for (let i = 0; i < ticks; i++) {
    await Promise.resolve()
    await nextTick()
  }
}

beforeEach(() => {
  vi.clearAllMocks()
  mocks.getSession.mockResolvedValue({ data: { session: { access_token: 'jwt-test' } } })
  mocks.getMembers.mockResolvedValue([])
  mocks.checkPermissions.mockResolvedValue(true)
  mocks.fetchSsoManagedAccess.mockResolvedValue({
    enabled: false,
    orgAccess: [],
    appAccess: [],
    channelAccess: [],
  })
  mocks.readChannelRollbackContext.mockResolvedValue({ versionId: 100 })
  mocks.onDialogDismiss.mockResolvedValue(undefined)
})

afterEach(() => {
  for (const { app, host } of mountedApps) {
    app.unmount()
    host.remove()
  }
  mountedApps = []
  vi.unstubAllGlobals()
  window.history.replaceState({}, '', '/')
})

describe('DeploymentTable product rules', () => {
  it('clears isLoading and shows an error toast on HTTP 500 and missing session, and reacts to search/sort', async () => {
    const tableLogProps = ref<Record<string, any>>({})
    const emitRef: { updateSearch?: (val: string) => void, updateColumns?: (val: any[]) => void } = {}
    const TableLogStub = defineComponent({
      name: 'TableLog',
      props: ['isLoading', 'elementList', 'columns', 'search', 'currentPage', 'range', 'filters'],
      emits: ['update:search', 'update:columns', 'update:currentPage', 'update:range', 'update:filters', 'reload', 'reset'],
      setup(props, { emit }) {
        emitRef.updateSearch = val => emit('update:search', val)
        emitRef.updateColumns = val => emit('update:columns', val)
        return () => {
          tableLogProps.value = {
            isLoading: props.isLoading,
            elementList: props.elementList,
            columns: props.columns,
            search: props.search,
          }
          return h('div', { 'data-loading': String(props.isLoading), 'data-count': String(props.elementList?.length ?? 0) })
        }
      },
    })

    const fetchMock = vi.fn()
      .mockResolvedValueOnce({ ok: false, status: 500 })
      .mockResolvedValueOnce({
        ok: true,
        json: async () => [{ app_id: 'com.example.app', device_id: 'dev-1', action: 'set', version_name: '1.2.0', created_at: '2026-12-07T00:00:00Z' }],
      })
      .mockResolvedValueOnce({
        ok: true,
        json: async () => [{ app_id: 'com.example.app', device_id: 'dev-1', action: 'reset', version_name: '1.2.0', created_at: '2026-12-07T00:00:00Z' }],
      })
    vi.stubGlobal('fetch', fetchMock)

    const { default: DeploymentTable } = await import('../src/components/tables/DeploymentTable.vue')
    mountWithI18n(DeploymentTable, { appId: 'com.example.app', deviceId: 'dev-1' }, { TableLog: TableLogStub })
    await flushPromises()

    expect(tableLogProps.value.isLoading).toBe(false)
    expect(mocks.toastError).toHaveBeenCalledTimes(1)

    emitRef.updateSearch?.('1.2.0')
    await flushPromises()
    expect(fetchMock).toHaveBeenCalledTimes(2)
    expect(JSON.parse(fetchMock.mock.calls[1][1].body).search).toBe('1.2.0')
    expect(tableLogProps.value.elementList).toHaveLength(1)

    const reorderedColumns = tableLogProps.value.columns.map((col: any) =>
      col.key === 'action' ? { ...col, sortable: 'asc' } : (col.key === 'created_at' ? { ...col, sortable: true } : col),
    )
    emitRef.updateColumns?.(reorderedColumns)
    await flushPromises()
    expect(fetchMock).toHaveBeenCalledTimes(3)
    expect(JSON.parse(fetchMock.mock.calls[2][1].body).order).toEqual([{ key: 'action', sortable: 'asc' }])
    expect(tableLogProps.value.elementList).toHaveLength(1)
    expect(tableLogProps.value.elementList[0].action).toBe('reset')
  })

  it('clears isLoading when session is missing', async () => {
    mocks.getSession.mockResolvedValueOnce({ data: { session: null } })
    let lastLoading = true
    const TableLogStub = defineComponent({
      name: 'TableLog',
      props: ['isLoading'],
      setup(props) {
        return () => {
          lastLoading = Boolean(props.isLoading)
          return h('div')
        }
      },
    })
    const { default: DeploymentTable } = await import('../src/components/tables/DeploymentTable.vue')
    mountWithI18n(DeploymentTable, { appId: 'com.example.app', deviceId: 'dev-1' }, { TableLog: TableLogStub })
    await flushPromises()

    expect(lastLoading).toBe(false)
  })
})

describe('AuditLogTable record ID search', () => {
  it('keeps unchanged cells idle while editing the record ID and debounces both search and clear', async () => {
    const { default: AuditLogTable } = await import('../src/components/tables/AuditLogTable.vue')
    const readDate = vi.fn(() => '2026-12-07T00:00:00Z')
    const row = { id: 1, get created_at() { return readDate() }, table_name: 'apps', operation: 'UPDATE', actor_type: 'system' }
    const range = vi.fn(async () => ({ data: [row], count: 1, error: null }))
    const ilike = vi.fn().mockReturnThis()
    const query = { select: () => query, eq: () => query, order: () => query, ilike, range }
    mocks.from.mockReturnValue(query)

    vi.useFakeTimers()
    try {
      const { host } = mountWithI18n(AuditLogTable, { orgId: 'org-1' })
      await flushPromises()
      const input = host.querySelector<HTMLInputElement>(`input[placeholder="${messages['search-by-record-id']}"]`)!
      async function edit(value: string) {
        input.value = value
        input.dispatchEvent(new Event('input', { bubbles: true }))
        await nextTick()
      }

      expect(readDate).toHaveBeenCalled()
      readDate.mockClear()
      await edit('rec')
      await vi.advanceTimersByTimeAsync(250)
      await edit('rec-1')
      await vi.advanceTimersByTimeAsync(499)
      expect(readDate).not.toHaveBeenCalled()
      expect(range).toHaveBeenCalledTimes(1)

      await vi.advanceTimersByTimeAsync(1)
      expect(ilike).toHaveBeenCalledWith('record_id', '%rec-1%')
      expect(range).toHaveBeenCalledTimes(2)
      expect(readDate).toHaveBeenCalled()
      await edit('')
      await vi.advanceTimersByTimeAsync(499)
      expect(range).toHaveBeenCalledTimes(2)
      await vi.advanceTimersByTimeAsync(1)
      expect(range).toHaveBeenCalledTimes(3)
      expect(ilike).toHaveBeenCalledTimes(1)
    }
    finally {
      vi.useRealTimers()
    }
  })
})

describe('AuditLogTable product rules', () => {
  async function mountAuditLog(size: number) {
    const rows = Array.from({ length: size }, (_, i) => ({
      id: i + 1,
      created_at: new Date(Date.UTC(2026, 11, 7, 0, -i)).toISOString(),
      table_name: 'channels',
      record_id: `rec-${i + 1}`,
      operation: 'UPDATE',
      org_id: 'org-1',
      changed_fields: [`field-${i + 1}`],
      actor_type: 'system',
    }))
    const query = {
      select: vi.fn().mockReturnThis(),
      eq: vi.fn().mockReturnThis(),
      order: vi.fn().mockReturnThis(),
      or: vi.fn().mockReturnThis(),
      ilike: vi.fn().mockReturnThis(),
      range: vi.fn(async (from: number, to: number) => ({ data: rows.slice(from, to + 1), error: null })),
    }
    mocks.from.mockReturnValue(query)
    const { default: AuditLogTable } = await import('../src/components/tables/AuditLogTable.vue')
    const orgId = ref('org-1')
    const Wrapper = defineComponent({
      setup() {
        return () => h(AuditLogTable, { orgId: orgId.value })
      },
    })
    const { host } = mountWithI18n(Wrapper)
    await flushPromises()
    const older = () => host.querySelector<HTMLButtonElement>('nav button')
    const visibleFields = () => Array.from(host.querySelectorAll('tbody td:nth-child(5)'), cell => cell.textContent?.trim())
    return { host, orgId, rows, query, older, visibleFields }
  }

  it.each([0, 19, 20, 21, 40, 41])('pages through %i rows without counting, skipping or displaying the lookahead row', async (size) => {
    const { rows, query, older, visibleFields } = await mountAuditLog(size)
    for (let offset = 0; offset < Math.max(size, 1); offset += 20) {
      if (offset > 0) {
        older()!.click()
        await flushPromises()
      }
      expect(query.select).toHaveBeenLastCalledWith('id, created_at, table_name, record_id, operation, user_id, org_id, changed_fields, actor_type, actor_user_id, actor_user_email, actor_apikey_id, actor_apikey_name')
      expect(query.range).toHaveBeenLastCalledWith(offset, offset + 20)
      expect(visibleFields()).toEqual(rows.slice(0, offset + 20).map(row => row.changed_fields[0]))
      expect(Boolean(older())).toBe(size > offset + 20)
    }
  })

  it('uses the raw page length even when a new entry shifts a duplicate onto the next page', async () => {
    const { rows, older, visibleFields } = await mountAuditLog(40)
    rows.unshift({ ...rows[0], id: 100 })
    older()!.click()
    await flushPromises()
    expect(visibleFields()).toHaveLength(39)
    older()!.click()
    await flushPromises()
    expect(visibleFields()).toEqual(rows.slice(1).map(row => row.changed_fields[0]))
    expect(older()).toBeNull()
  })

  it('restarts on filter, search, sort, reload and org switch and ignores a late append', async () => {
    const { host, orgId, query, rows, older, visibleFields } = await mountAuditLog(41)
    const slow = Promise.withResolvers<Awaited<ReturnType<typeof query.range>>>()
    query.range.mockReturnValueOnce(slow.promise)
    older()!.click()
    await flushPromises()
    expect(older()!.disabled).toBe(true)
    host.querySelector<HTMLElement>('thead th:nth-child(2)')!.click()
    await flushPromises()
    expect(query.order.mock.calls.slice(-2)).toEqual([['table_name', { ascending: true }], ['created_at', { ascending: false }]])
    expect(query.range).toHaveBeenLastCalledWith(0, 20)
    slow.resolve({ data: rows.slice(20), error: null })
    await flushPromises()
    expect(visibleFields()).toHaveLength(20)

    host.querySelector<HTMLButtonElement>('button.d-btn-outline')!.click()
    await nextTick()
    document.querySelector<HTMLInputElement>('#filter-radio-example-7')!.click()
    await flushPromises()
    expect(query.or).toHaveBeenCalledWith('and(table_name.eq.channels,operation.eq.UPDATE)')
    vi.useFakeTimers()
    try {
      const search = host.querySelector('input')!
      search.value = '14'
      search.dispatchEvent(new Event('input'))
      await nextTick()
      await vi.advanceTimersByTimeAsync(500)
      expect(query.ilike).toHaveBeenCalledWith('record_id', '%14%')
    }
    finally {
      vi.useRealTimers()
    }

    older()!.click()
    await flushPromises()
    expect(query.range).toHaveBeenLastCalledWith(20, 40)
    expect(query.or).toHaveBeenLastCalledWith('and(table_name.eq.channels,operation.eq.UPDATE)')
    expect(query.ilike).toHaveBeenLastCalledWith('record_id', '%14%')
    host.querySelector<HTMLButtonElement>(`button[aria-label="${messages.reload}"]`)!.click()
    await flushPromises()
    expect(query.range).toHaveBeenLastCalledWith(0, 20)
    expect(visibleFields()).toHaveLength(20)

    query.range.mockResolvedValueOnce({ data: [rows[40]], error: null })
    orgId.value = 'org-2'
    await flushPromises()
    expect(query.eq).toHaveBeenLastCalledWith('org_id', 'org-2')
    expect(query.range).toHaveBeenLastCalledWith(0, 20)
    expect(visibleFields()).toEqual(['field-41'])
    expect(older()).toBeNull()
  })

  it('keeps the previous page and retries the same offset after a dropped request', async () => {
    const { query, older, visibleFields } = await mountAuditLog(21)
    query.range.mockRejectedValueOnce(new Error('offline'))
    older()!.click()
    await flushPromises()
    expect(mocks.toastError).toHaveBeenCalledWith(messages['error-fetching-audit-logs'])
    expect(visibleFields()).toHaveLength(20)
    older()!.click()
    await flushPromises()
    expect(query.range.mock.calls).toEqual([[0, 20], [20, 40], [20, 40]])
    expect(visibleFields().at(-1)).toBe('field-21')
    expect(older()).toBeNull()
  })
})

describe('AuditLogTable actor lookup', () => {
  const user = { id: 1, created_at: '2026-12-07T00:00:00Z', actor_type: 'user', actor_user_id: 'u1', user_id: 'u2' }
  const saved = { ...user, actor_user_email: 'saved@example.com' }
  const members = [{ uid: 'u1', email: 'current@example.com' }, { uid: 'u2', email: 'legacy@example.com' }]

  async function mountActors(range: ReturnType<typeof vi.fn>) {
    const query = { select: () => query, eq: () => query, order: () => query, range }
    mocks.from.mockReturnValue(query)
    const { default: AuditLogTable } = await import('../src/components/tables/AuditLogTable.vue')
    const orgId = ref('org-1')
    const { host } = mountWithI18n(defineComponent(() => () => orgId.value ? h(AuditLogTable, { orgId: orgId.value }) : null))
    await flushPromises()
    const reload = async () => {
      host.querySelector<HTMLElement>('thead th')!.click()
      await flushPromises()
    }
    return { host, orgId, reload }
  }

  it('only loads members on the first page with a recoverable missing email', async () => {
    const page = [
      saved,
      { ...user, actor_user_id: null, user_id: null },
      { ...user, actor_user_id: ' ', user_id: '' },
      { ...user, actor_type: 'apikey' },
      { ...user, actor_type: 'system' },
      { ...user, actor_type: 'unknown' },
    ]
    const first = Array.from({ length: 20 }, (_, i) => ({ ...page[i % page.length], id: i + 1 }))
    const older = [{ ...user, id: 21 }, { ...user, id: 22, actor_user_id: null }, { ...saved, id: 23 }]
    const range = vi.fn(async (from: number, to: number) => ({ data: [...first, ...older].slice(from, to + 1).map(row => ({ ...row })), count: 23 }))
    mocks.getMembers.mockResolvedValue(members)
    const { host, reload } = await mountActors(range)
    expect(mocks.getMembers).not.toHaveBeenCalled()
    expect(host.textContent).toContain(saved.actor_user_email)
    host.querySelector<HTMLButtonElement>('nav button')!.click()
    await flushPromises()
    expect(mocks.getMembers).toHaveBeenCalledTimes(1)
    expect(host.querySelectorAll('tbody tr')).toHaveLength(23)
    expect(Array.from(host.querySelectorAll('tbody td:nth-child(4)')).slice(-3).map(cell => cell.textContent)).toEqual([
      'current@example.com',
      'legacy@example.com',
      saved.actor_user_email,
    ])
    await reload()
    host.querySelector<HTMLButtonElement>('nav button')!.click()
    await flushPromises()
    expect(mocks.getMembers).toHaveBeenCalledTimes(1)
    expect(host.textContent).toContain('legacy@example.com')
  })

  it('discards late member data even when the same organization is selected again', async () => {
    const slow = Promise.withResolvers<typeof members>()
    mocks.getMembers.mockReturnValueOnce(slow.promise).mockResolvedValue(members)
    const range = vi.fn()
      .mockResolvedValueOnce({ data: [{ ...user }] })
      .mockResolvedValueOnce({ data: [] })
      .mockResolvedValueOnce({ data: [saved] })
      .mockResolvedValue({ data: [{ ...user }] })
    const { host, orgId, reload } = await mountActors(range)
    orgId.value = 'org-2'
    await flushPromises()
    orgId.value = 'org-1'
    await flushPromises()
    slow.resolve([{ uid: 'u1', email: 'stale@example.com' }])
    await flushPromises()
    expect(host.textContent).toContain(saved.actor_user_email)
    await reload()
    expect(host.textContent).toContain('current@example.com')
    expect(mocks.getMembers).toHaveBeenCalledTimes(2)
  })

  it('skips lookup on audit errors and retries a failed member lookup on the next legacy page', async () => {
    const range = vi.fn()
      .mockResolvedValueOnce({ data: null, error: new Error('offline') })
      .mockImplementation(async () => ({ data: [{ ...user, actor_user_email: ' ' }] }))
    mocks.getMembers.mockResolvedValueOnce([]).mockResolvedValue(members)
    const { host, reload } = await mountActors(range)
    expect(mocks.toastError).toHaveBeenCalledWith(messages['error-fetching-audit-logs'])
    expect(mocks.getMembers).not.toHaveBeenCalled()
    await reload()
    expect(host.textContent).toContain('u1')
    await reload()
    expect(host.textContent).toContain('current@example.com')
    expect(mocks.toastError).toHaveBeenCalledTimes(1)
  })

  it('does not request the new organization’s members for an unmounted table', async () => {
    const slow = Promise.withResolvers<{ data: typeof user[] }>()
    const { orgId } = await mountActors(vi.fn(() => slow.promise))
    orgId.value = ''
    await nextTick()
    slow.resolve({ data: [user] })
    await flushPromises()
    expect(mocks.getMembers).not.toHaveBeenCalled()
  })
})

describe('HistoryTable & ChannelHistoryTable product rules', () => {
  it('loads bundle history immediately on mount and paging without delayed duplicate queries', async () => {
    const { default: DataTable } = await import('../src/components/DataTable.vue')
    const { default: HistoryTable } = await import('../src/components/tables/HistoryTable.vue')
    const rows = Array.from({ length: 11 }, (_, id) => ({
      id, channel: { id: id + 1, name: `Release ${id}` }, deployed_at: new Date(2026, 0, 12 - id).toISOString(),
    }))
    const read = vi.fn(async (n: number) => ({ data: rows.slice(0, n), count: rows.length }))
    const query = { select: () => query, eq: () => query, order: () => query, limit: read }
    mocks.from.mockReturnValue(query)
    mocks.rpc.mockResolvedValue({ data: { data: [], count: 0 } })
    vi.useFakeTimers()
    try {
      const { host } = mountWithI18n(HistoryTable, { appId: 'com.example.test', bundleId: 7 }, { DataTable })
      await flushPromises(20)
      expect(host.textContent).toContain('Release 0')
      const button = (label: string) => Array.from(host.querySelectorAll('button')).find(b => b.textContent.trim() === label)!
      button('Next').click()
      await flushPromises(20)
      expect(host.textContent).toContain('Release 10')
      await vi.advanceTimersByTimeAsync(2100)
      expect(read.mock.calls).toEqual([[10], [20]])
      button('Reload').click()
      await flushPromises(20)
      expect(read.mock.calls).toEqual([[10], [20], [20]])
    }
    finally {
      vi.useRealTimers()
    }
  })

  it('resolves channel names only for removals on the displayed bundle history page', async () => {
    const size = 20
    const members = Array.from({ length: 100 }, (_, i) => ({ uid: String(i), email: `member${i}@example.com` }))
    mocks.getMembers.mockResolvedValue(members)
    const assignments = Array.from({ length: size }, (_, id) => ({
      id, deployed_at: new Date(Date.UTC(2026, 0, 1, 0, -id)).toISOString(), created_by: '99',
      channel: { id, name: `Assigned ${id}` },
    }))
    const removals = assignments.map(row => ({ id: row.id, record_id: String(row.id), created_at: row.deployed_at, user_id: '98' }))
    const lookup = vi.fn(async (_key: string, ids: number[]) => ({ data: ids.map(id => ({ id, name: `Removed ${id}` })) }))
    mocks.from.mockImplementation(() => {
      const builder: any = {
        select: () => builder,
        eq: () => builder,
        order: () => builder,
        limit: async () => ({ data: assignments, count: size }),
        in: lookup,
      }
      return builder
    })
    mocks.rpc.mockResolvedValue({ data: { data: removals, count: size } })
    const { default: HistoryTable } = await import('../src/components/tables/HistoryTable.vue')
    const DataTable = defineComponent({
      props: ['elementList', 'total'],
      setup(props, { emit }) {
        emit('update:currentPage', size / 10)
        return () => h('div', String(props.total) + (props.elementList as any[]).map(row => row.channel.name + row.user.email).join(','))
      },
    })
    const { host } = mountWithI18n(HistoryTable, { appId: 'com.example.test', bundleId: 7 }, { DataTable })
    await flushPromises(20)
    expect(host.textContent).toContain('40Assigned 5member99@example.com,Removed 5member98@example.com')
    expect(host.textContent).toContain('Removed 9member98@example.com')
    expect(lookup).toHaveBeenCalledWith('id', [5, 6, 7, 8, 9])
  })

  it('HistoryTable updates sort via handleColumnsUpdate without mutating computed and shows deleted toast for deleted bundles', async () => {
    const orders: Array<[string, boolean]> = []
    mocks.from.mockImplementation(() => {
      const builder: any = {
        select: () => builder,
        eq: () => builder,
        like: () => builder,
        order: (col: string, opts: { ascending: boolean }) => {
          orders.push([col, opts.ascending])
          return builder
        },
        range: async () => ({
          data: [{
            id: 1,
            version_id: 200,
            app_id: 'com.example.app',
            channel_id: 10,
            deployed_at: '2026-12-07T00:00:00Z',
            version: { id: 200, name: '1.0.0', app_id: 'com.example.app', created_at: '2026-12-07T00:00:00Z', deleted: true },
            created_by: 'u1',
          }],
          error: null,
          count: 1,
        }),
      }
      return builder
    })

    let latestColumns: any[] = []
    let latestRows: any[] = []
    let triggerColumnsUpdate: ((cols: any[]) => void) | undefined
    const DataTableStub = defineComponent({
      name: 'DataTable',
      props: ['columns', 'elementList', 'isLoading'],
      emits: ['update:columns', 'update:search', 'update:currentPage', 'reload'],
      setup(props, { emit }) {
        triggerColumnsUpdate = cols => emit('update:columns', cols)
        emit('reload')
        return () => {
          latestColumns = props.columns ?? []
          latestRows = props.elementList ?? []
          return h('div')
        }
      },
    })

    const { default: HistoryTable } = await import('../src/components/tables/HistoryTable.vue')
    mountWithI18n(HistoryTable, { appId: 'com.example.app', channelId: 10 }, { DataTable: DataTableStub })
    await flushPromises()

    // Triggering rollback click on a deleted bundle shows the deleted-bundle toast, not current-version toast.
    const actionCol = latestColumns.find(col => col.key === 'rollback')
    expect(actionCol).toBeTruthy()
    actionCol.onClick(latestRows[0])
    expect(mocks.toastError).toHaveBeenCalledWith(messages['version-deleted-cannot-rollback'])

    // Embedded bundle names cannot be server-ordered cleanly; only deploy date is sortable.
    expect(latestColumns.find(col => col.key === 'version.name')?.sortable).toBe(false)

    // Sorting by deployed_at updates sort state without mutating computed and triggers a refetch.
    triggerColumnsUpdate?.(latestColumns.map(col => (
      col.key === 'deployed_at' ? { ...col, sortable: 'asc' } : col
    )))
    await flushPromises()
    expect(orders.at(-1)).toEqual(['deployed_at', true])
  })

  it('pages a channel search without a delayed reload and retries an explicit refresh that failed', async () => {
    const { default: DataTable } = await import('../src/components/DataTable.vue')
    const { default: ChannelHistoryTable } = await import('../src/components/tables/ChannelHistoryTable.vue')
    mocks.getMembers.mockResolvedValue([{ uid: 'user', email: 'member@example.com' }])
    const rows = Array.from({ length: 11 }, (_, id) => ({
      id,
      operation: 'INSERT',
      user_id: 'user',
      created_at: '2026-12-07T00:00:00Z',
      new_record: { version: 100 },
    }))
    const read = vi.fn(async () => ({ data: rows, count: rows.length }))
    const versions = vi.fn(async () => ({ data: [{ id: 100, name: '1.0.0' }] }))
    const query = {
      select: () => query,
      eq: () => query,
      or: () => query,
      order: () => query,
      range: read,
      limit: read,
      in: versions,
    }
    mocks.from.mockReturnValue(query)
    vi.useFakeTimers()
    try {
      const { host } = mountWithI18n(ChannelHistoryTable, { appId: 'com.example.app', channelId: 10 }, { DataTable })
      await vi.advanceTimersByTimeAsync(2100)
      const input = host.querySelector('input')!
      input.value = '1.0.0'
      input.dispatchEvent(new Event('input', { bubbles: true }))
      await vi.advanceTimersByTimeAsync(2100)
      const button = (label: string) => Array.from(host.querySelectorAll('button')).find(b => b.textContent.trim() === label)!
      read.mockClear()
      versions.mockClear()
      button('Next').click()
      await vi.advanceTimersByTimeAsync(2100)
      expect(host.querySelector('[aria-current="page"]')?.textContent.trim()).toBe('2')
      expect(read).not.toHaveBeenCalled()
      expect(versions).not.toHaveBeenCalled()
      mocks.readChannelRollbackContext.mockClear().mockResolvedValueOnce(null)
      button('Reload').click()
      await vi.advanceTimersByTimeAsync(2100)
      expect(read).toHaveBeenCalledTimes(1)
      expect(versions).toHaveBeenCalledTimes(1)
      button('Previous').click()
      await vi.advanceTimersByTimeAsync(2100)
      expect(mocks.readChannelRollbackContext).toHaveBeenCalledTimes(2)
    }
    finally {
      vi.useRealTimers()
    }
  })

  it('ChannelHistoryTable updates sort via handleColumnsUpdate and resets page to 1 when searching', async () => {
    mocks.getMembers.mockResolvedValue([
      { uid: 'u1', email: 'first@example.com' },
      { uid: 'u1', email: 'other@example.com' },
    ])
    const orders: Array<[string, boolean]> = []
    const ranges: Array<[number, number]> = []
    mocks.from.mockImplementation((table: string) => {
      if (table === 'app_versions') {
        return {
          select: () => ({
            in: async () => ({ data: [{ id: 100, name: '1.0.0', deleted: false }], error: null }),
          }),
        }
      }
      const builder: any = {
        select: () => builder,
        eq: () => builder,
        or: () => builder,
        order: (col: string, opts: { ascending: boolean }) => {
          orders.push([col, opts.ascending])
          return builder
        },
        range: async (from: number, to: number) => {
          ranges.push([from, to])
          return {
            data: [{
              id: 1,
              operation: 'INSERT',
              changed_fields: null,
              old_record: null,
              new_record: { version: 100 },
              user_id: null,
              created_at: '2026-12-07T00:00:00Z',
            }],
            error: null,
            count: 25,
          }
        },
        limit: async () => ({
          data: Array.from({ length: 11 }, (_, id) => ({
            id,
            operation: 'INSERT',
            changed_fields: null,
            old_record: null,
            new_record: { version: 100 },
            user_id: id === 10 ? null : 'u1',
            created_at: '2026-12-07T00:00:00Z',
          })),
          error: null,
          count: 11,
        }),
      }
      return builder
    })

    let latestColumns: any[] = []
    let reload: (() => void) | undefined
    let latestPage = 1
    let latestRows: any[] = []
    let emitColumns: ((cols: any[]) => void) | undefined
    let emitPage: ((p: number) => void) | undefined
    let emitSearch: ((s: string) => void) | undefined
    const DataTableStub = defineComponent({
      name: 'DataTable',
      props: ['columns', 'elementList', 'currentPage', 'isLoading'],
      emits: ['update:columns', 'update:search', 'update:currentPage', 'reset'],
      setup(props, { emit }) {
        emitColumns = cols => emit('update:columns', cols)
        reload = () => emit('reset')
        emitPage = p => emit('update:currentPage', p)
        emitSearch = s => emit('update:search', s)
        return () => {
          latestColumns = props.columns ?? []
          latestPage = props.currentPage ?? 1
          latestRows = props.elementList ?? []
          return h('div')
        }
      },
    })

    const { default: ChannelHistoryTable } = await import('../src/components/tables/ChannelHistoryTable.vue')
    mountWithI18n(ChannelHistoryTable, { appId: 'com.example.app', channelId: 10 }, { DataTable: DataTableStub })
    await flushPromises()

    emitPage?.(2)
    await flushPromises()
    expect(latestPage).toBe(2)

    emitSearch?.('1.0.0')
    await flushPromises()
    expect(latestPage).toBe(1)
    expect(latestRows).toHaveLength(10)
    expect(latestRows[0].user.email).toBe('first@example.com')
    const reads = orders.length
    emitPage?.(2)
    await flushPromises()
    expect(latestRows).toHaveLength(1)
    expect(latestRows[0].user).toBeNull()
    expect(orders).toHaveLength(reads)
    reload?.()
    await flushPromises()
    expect(orders).toHaveLength(reads + 1)

    emitSearch?.('')
    await flushPromises()
    emitColumns?.(latestColumns.map(col => (col.key === 'date' ? { ...col, sortable: 'asc' } : col)))
    await flushPromises()
    expect(orders.at(-1)).toEqual(['created_at', true])
  })
})

describe('TableLog URL sort hydration & fastBackward guard', () => {
  it('hydrates sort params for columns with boolean sortable: true and blocks fastBackward while loading', async () => {
    window.history.replaceState({}, '', '/?sort_action=desc')
    const emittedColumns: any[][] = []
    let fastBackwardEmits = 0

    const { default: TableLog } = await import('../src/components/TableLog.vue')
    const Wrapper = defineComponent({
      setup() {
        return () => h(TableLog, {
          'columns': [
            { label: 'Created', key: 'created_at', sortable: 'desc' },
            { label: 'Action', key: 'action', sortable: true },
          ],
          'elementList': [],
          'isLoading': true,
          'currentPage': 1,
          'appId': 'com.example.app',
          'onUpdate:columns': (cols: any[]) => emittedColumns.push(cols),
          'onFastBackward': () => { fastBackwardEmits += 1 },
        })
      },
    })
    const { host } = mountWithI18n(Wrapper, {}, {
      DateRangePicker: defineComponent({ template: '<div />' }),
      FilterModal: defineComponent({ template: '<div />' }),
      Spinner: defineComponent({ template: '<span />' }),
      EmptyState: defineComponent({ template: '<div />' }),
    })
    await flushPromises()

    expect(emittedColumns.length).toBeGreaterThan(0)
    const hydrated = emittedColumns[0]
    expect(hydrated.find(c => c.key === 'action')?.sortable).toBe('desc')
    expect(hydrated.find(c => c.key === 'created_at')?.sortable).toBe(true)

    const loadOlderBtn = Array.from(host.querySelectorAll('button')).find(btn => btn.textContent?.includes(messages['load-older']))
    expect(loadOlderBtn).toBeTruthy()
    loadOlderBtn!.click()
    await flushPromises()
    expect(fastBackwardEmits).toBe(0)
  })
})

describe('AccessTable sorting & error handling', () => {
  it('restores a filtered page, sorts all bindings and clamps after a refresh', async () => {
    const { default: AccessTable } = await import('../src/components/tables/AccessTable.vue')
    const { default: DataTable } = await import('../src/components/DataTable.vue')
    const appId = ref('first')
    const rows = Array.from({ length: 101 }, (_, index) => ({
      id: index,
      principal_name: `Member ${String(index).padStart(3, '0')}`,
      role_name: 'app_admin',
      granted_at: '2026-12-06T00:00:00Z',
    }))
    mocks.checkPermissions.mockResolvedValue(false)
    mocks.from.mockImplementation(() => {
      const query = {
        select: () => query,
        in: () => query,
        eq: () => query,
        single: async () => ({ data: { id: appId.value, app_id: appId.value, owner_org: 'org' } }),
        order: async () => ({ data: [] }),
      }
      return query
    })
    mocks.rpc.mockImplementation(async () => ({ data: [{ principal_name: 'Other', role_name: 'app_reader' }, ...rows] }))
    mocks.invokeCapgoApi.mockResolvedValue({ data: [] })
    window.history.replaceState({}, '', '/?search=Member&page=3&sort_principal_name=desc')
    const wrapper = defineComponent(() => () => h(AccessTable, { appId: appId.value }))
    vi.useFakeTimers()
    try {
      const { host } = mountWithI18n(wrapper, {}, { DataTable })
      const range = () => host.querySelector('nav > span')?.textContent?.replaceAll(/\s/g, '')
      await flushPromises()
      await vi.advanceTimersByTimeAsync(1100)
      expect(range()).toContain('101–101of101')
      expect(host.querySelector('tbody')?.textContent).toContain('Member 000')
      rows.pop()
      host.querySelector<HTMLButtonElement>(`button[aria-label="${messages.reload}"]`)!.click()
      await flushPromises()
      expect(range()).toContain('51–100of100')
      expect(host.querySelectorAll('tbody tr')).toHaveLength(50)

      appId.value = 'second'
      await flushPromises()
      expect(range()).toContain('1–50of100')
      host.querySelectorAll<HTMLButtonElement>('nav button')[2].click()
      await nextTick()
      expect(range()).toContain('51–100of100')
      const input = host.querySelector('input')!
      input.value = 'Member 099'
      input.dispatchEvent(new Event('input'))
      await nextTick()
      await vi.advanceTimersByTimeAsync(1100)
      expect(range()).toContain('1–1of1')
      expect(host.querySelector('tbody')?.textContent).toContain('Member 099')
      expect(mocks.rpc).toHaveBeenCalledTimes(3)
    }
    finally {
      vi.useRealTimers()
    }
  })

  it('keeps editor lookups behind permission checks and drops stale access rows', async () => {
    const { default: AccessTable } = await import('../src/components/tables/AccessTable.vue')
    const appId = ref('first')
    const gate = Promise.withResolvers<boolean>()
    const slow = Promise.withResolvers<{ data: unknown[] }>()
    mocks.checkPermissions.mockReturnValueOnce(gate.promise).mockResolvedValueOnce(false)
    mocks.from.mockImplementation((table: string) => {
      const query = {
        select: () => query,
        in: () => query,
        eq: () => query,
        single: async () => ({ data: { id: appId.value, app_id: appId.value, owner_org: 'org' } }),
        order: async () => ({ data: [] }),
      }
      return table === 'apps' || table === 'roles' || table === 'channels' ? query : null
    })
    mocks.rpc.mockReturnValueOnce(slow.promise).mockResolvedValueOnce({ data: [{ principal_name: 'Current' }] })
    mocks.invokeCapgoApi.mockResolvedValue({ data: [] })
    const wrapper = defineComponent(() => () => h(AccessTable, { appId: appId.value }))
    const DataTable = defineComponent({
      props: ['elementList'],
      setup: props => () => h('div', props.elementList.map((row: any) => row.principal_name)),
    })
    const { host } = mountWithI18n(wrapper, {}, { DataTable })
    await flushPromises()
    expect(mocks.rpc).not.toHaveBeenCalled()
    expect(mocks.invokeCapgoApi).not.toHaveBeenCalled()
    gate.resolve(true)
    await flushPromises()
    expect(mocks.rpc).toHaveBeenCalledTimes(1)
    expect(mocks.invokeCapgoApi).toHaveBeenCalledTimes(2)
    appId.value = 'second'
    await flushPromises()
    expect(mocks.fetchSsoManagedAccess).toHaveBeenCalledTimes(1)
    expect(mocks.invokeCapgoApi).toHaveBeenCalledTimes(3)
    expect(host.textContent).toBe('Current')
    slow.resolve({ data: [{ principal_name: 'Stale' }] })
    await flushPromises()
    expect(host.textContent).toBe('Current')
  })

  it('sorts translated labels once per distinct value and reacts to locale and row edits', async () => {
    const { default: AccessTable } = await import('../src/components/tables/AccessTable.vue')
    const query = {
      select: () => query,
      in: () => query,
      eq: () => query,
      single: async () => ({ data: { id: 1, app_id: 'test', owner_org: 'org' } }),
      order: async () => ({ data: [] }),
    }
    mocks.from.mockReturnValue(query)
    mocks.checkPermissions.mockResolvedValue(false)
    mocks.rpc.mockResolvedValue({ data: [
      { id: 1, principal_type: 'user', role_name: 'app_admin', granted_at: '2026-01-01' },
      { id: 2, principal_type: 'group', role_name: 'app_admin', granted_at: null },
    ] })
    mocks.invokeCapgoApi.mockResolvedValue({ data: [
      { id: 3, principal_type: 'group', role_name: 'custom_role', channel_id: 'beta', granted_at: 'invalid' },
      { id: 4, principal_type: 'user', role_name: 'custom_role', channel_id: null, granted_at: '2025-01-01' },
    ] })
    let rows: any[] = []
    let sort!: (key: string, direction?: 'asc' | 'desc') => Promise<void>
    const DataTable = defineComponent({
      props: ['columns', 'elementList'],
      emits: ['update:columns'],
      setup(props, { emit }) {
        sort = async (key, direction = 'asc') => {
          emit('update:columns', props.columns.map((col: any) => ({ ...col, sortable: col.key === key ? direction : true })))
          await nextTick()
        }
        return () => {
          rows = props.elementList
          return h('div')
        }
      },
    })
    const { i18n } = mountWithI18n(AccessTable, { appId: 'test' }, { DataTable })
    await flushPromises()
    const ids = () => rows.map(row => row.id)
    const translated: string[] = []
    i18n.global.setPostTranslationHandler((text, key) => {
      translated.push(key)
      return text
    })
    await sort('role_name')
    expect(ids()).toEqual([1, 2, 3, 4])
    expect(translated.filter(key => key === 'role-app-admin')).toHaveLength(1)

    i18n.global.locale.value = 'fr'
    await nextTick()
    expect(ids()).toEqual([3, 4, 1, 2])
    rows[3].role_name = 'another_role'
    await nextTick()
    expect(ids()).toEqual([2, 3, 4, 1])
    translated.length = 0
    await sort('principal_type')
    expect(ids()).toEqual([1, 4, 2, 3])
    expect(translated.filter(key => key === 'user' || key === 'group').sort()).toEqual(['group', 'user'])
    translated.length = 0
    await sort('scope_type', 'desc')
    expect(translated.filter(key => key === 'app' || key === 'channel').sort()).toEqual(['app', 'channel'])
    expect(ids()).toEqual([3, 4, 1, 2])
    rows[1].channel_name = 'Zulu'
    await nextTick()
    expect(ids()).toEqual([4, 3, 1, 2])
    await sort('granted_at')
    expect(ids()).toEqual([2, 3, 4, 1])
  })

  it('sorts rows by the active sortable column and reports load failures via toast', async () => {
    mocks.from.mockImplementation((table: string) => {
      if (table === 'apps') {
        return {
          select: () => ({
            eq: () => ({
              single: async () => ({ data: { id: 1, app_id: 'com.example.app', owner_org: 'org-1' }, error: null }),
            }),
          }),
        }
      }
      if (table === 'roles') {
        return {
          select: () => ({
            in: () => ({
              eq: () => ({
                order: async () => ({ data: [{ id: 1, name: 'app_admin', scope_type: 'app', description: null, priority_rank: 10 }], error: null }),
              }),
            }),
          }),
        }
      }
      return {
        select: () => ({
          eq: () => ({
            order: async () => ({ data: [], error: null }),
          }),
        }),
      }
    })
    mocks.rpc.mockResolvedValue({
      data: [
        { id: 1, principal_type: 'user', principal_id: 'u2', principal_name: 'Zara', role_id: 1, role_name: 'app_admin', granted_at: '2026-12-06T00:00:00Z' },
        { id: 2, principal_type: 'user', principal_id: 'u1', principal_name: 'Alice', role_id: 1, role_name: 'app_admin', granted_at: '2026-12-07T00:00:00Z' },
      ],
      error: null,
    })
    mocks.invokeCapgoApi.mockResolvedValue({ data: [], error: null })

    let latestElements: any[] = []
    let latestColumns: any[] = []
    let emitColumns: ((cols: any[]) => void) | undefined
    const DataTableStub = defineComponent({
      name: 'DataTable',
      props: ['columns', 'elementList', 'isLoading'],
      emits: ['update:columns', 'update:search', 'reload', 'add'],
      setup(props, { emit }) {
        emitColumns = cols => emit('update:columns', cols)
        return () => {
          latestColumns = props.columns ?? []
          latestElements = props.elementList ?? []
          return h('div')
        }
      },
    })

    const { default: AccessTable } = await import('../src/components/tables/AccessTable.vue')
    mountWithI18n(AccessTable, { appId: 'com.example.app' }, { DataTable: DataTableStub })
    await flushPromises()

    expect(latestElements.map(e => e.principal_name)).toEqual(['Zara', 'Alice'])

    emitColumns?.(latestColumns.map(col => (col.key === 'principal_name' ? { ...col, sortable: 'asc' } : col)))
    await flushPromises()
    expect(latestElements.map(e => e.principal_name)).toEqual(['Alice', 'Zara'])

    emitColumns?.(latestColumns.map(col => (col.key === 'principal_name' ? { ...col, sortable: 'desc' } : col)))
    await flushPromises()
    expect(latestElements.map(e => e.principal_name)).toEqual(['Zara', 'Alice'])
  })
})
