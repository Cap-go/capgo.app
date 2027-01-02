// @vitest-environment happy-dom
import type { App } from 'vue'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createApp, defineComponent, nextTick, reactive, ref } from 'vue'
import { createI18n } from 'vue-i18n'
import messages from '../messages/en.json'
import { RenderCell } from '../src/components/RenderCell'
import Spinner from '../src/components/Spinner.vue'

const mocks = vi.hoisted(() => ({
  from: vi.fn(),
  rpc: vi.fn(),
  checkPermissions: vi.fn(),
  fetchSsoManagedAccess: vi.fn(),
  awaitInitialLoad: vi.fn(),
  dedupFetchOrganizations: vi.fn(),
  invokeCapgoApi: vi.fn(),
  routerPush: vi.fn(),
  routerReplace: vi.fn(),
  openDialog: vi.fn(),
  onDialogDismiss: vi.fn(),
  closeDialog: vi.fn(),
  toastSuccess: vi.fn(),
  toastError: vi.fn(),
  toastWarning: vi.fn(),
  setGroupName: vi.fn(),
}))

const currentOrganization = ref<{ gid: string } | null>({ gid: 'org-1' })
const route = reactive<{ params: Record<string, string> }>({
  params: { id: '11111111-1111-1111-1111-111111111111' },
})
const dialogState = reactive({
  showDialog: false,
  dialogOptions: null as { id?: string } | null,
  lastButtonRole: 'danger' as string | undefined,
})

vi.mock('vue-router', () => ({
  useRoute: () => route,
  useRouter: () => ({
    push: mocks.routerPush,
    replace: mocks.routerReplace,
  }),
}))

vi.mock('vue-sonner', () => ({
  toast: {
    success: mocks.toastSuccess,
    error: mocks.toastError,
    warning: mocks.toastWarning,
  },
}))

vi.mock('~/services/console', () => ({
  useConsole: () => ({
    from: mocks.from,
    rpc: mocks.rpc,
  }),
}))

vi.mock('~/services/capgoApi', () => ({
  getCapgoApiErrorCode: vi.fn().mockResolvedValue(null),
  getCapgoApiErrorName: async (error: { apiError?: string } | null) => error?.apiError,
  invokeCapgoApi: mocks.invokeCapgoApi,
}))

vi.mock('~/services/permissions', () => ({
  checkPermissions: mocks.checkPermissions,
}))

vi.mock('~/services/ssoManaged', () => ({
  fetchSsoManagedAccess: mocks.fetchSsoManagedAccess,
}))

vi.mock('~/stores/display', () => ({
  useDisplayStore: () => ({ NavTitle: '', setGroupName: mocks.setGroupName }),
}))

vi.mock('~/stores/main', () => ({
  useMainStore: () => ({ user: { id: 'user-1' } }),
}))

vi.mock('~/stores/organization', () => ({
  getRbacRoleI18nKey: () => null,
  useOrganizationStore: () => ({
    currentOrganization,
    awaitInitialLoad: mocks.awaitInitialLoad,
    dedupFetchOrganizations: mocks.dedupFetchOrganizations,
  }),
}))

vi.mock('~/stores/dialogv2', () => ({
  useDialogV2Store: () => ({
    get showDialog() {
      return dialogState.showDialog
    },
    get dialogOptions() {
      return dialogState.dialogOptions
    },
    get lastButtonRole() {
      return dialogState.lastButtonRole
    },
    openDialog: mocks.openDialog,
    onDialogDismiss: mocks.onDialogDismiss,
    closeDialog: mocks.closeDialog,
  }),
}))

const DataTableStub = defineComponent({
  name: 'DataTable',
  components: { RenderCell },
  props: ['elementList', 'columns', 'isLoading', 'syncUrl'],
  template: `
    <div data-test="groups-table" :data-loading="String(isLoading)">
      <button type="button" data-test="refresh-table" :data-sync-url="syncUrl" @click="$emit('reset')">Refresh</button>
      <button type="button" data-test="add-member" @click="$emit('add')">Add</button>
      <div v-for="item in elementList" :key="item.id" :data-group-id="item.id" :data-role-name="item.org_role">
        <span>{{ item.name || item.email }}</span>
        <RenderCell :renderer="columns.find(c => c.key === 'role_name')?.renderFunction" :item="item" />
        <button
          v-for="action in (columns.find(c => c.key === 'actions')?.actions || [])"
          :key="action.title"
          type="button"
          :data-action="action.title"
          :data-test="typeof action.testId === 'function' ? action.testId(item) : action.testId"
          @click="action.onClick(item)"
        >
          {{ action.title }}
        </button>
      </div>
    </div>
  `,
})

vi.mock('~/components/DataTable.vue', () => ({ default: DataTableStub }))
vi.mock('~/components/forms/RoleCapabilitiesHint.vue', () => ({ default: defineComponent({ template: '<span />' }) }))
vi.mock('~/components/forms/SearchInput.vue', () => ({ default: defineComponent({ template: '<input />' }) }))

const { default: GroupDetailPage } = await import('../src/pages/settings/organization/Groups.[id].vue')
const { default: GroupsRbacManager } = await import('../src/components/organization/GroupsRbacManager.vue')

let app: App | undefined

async function settle() {
  for (let i = 0; i < 12; i++) {
    await Promise.resolve()
    await nextTick()
  }
}

function makeChain(resolver: (ctx: { filters: Record<string, unknown>, op: string, payload?: unknown }) => Promise<{ data: unknown, error: unknown }>) {
  const ctx: { filters: Record<string, unknown>, op: string, payload?: unknown } = { filters: {}, op: 'select' }
  const chain: any = {
    select: () => chain,
    upsert: () => resolver({ ...ctx, op: 'upsert' }),
    insert: (payload: unknown) => {
      ctx.op = 'insert'
      ctx.payload = payload
      return chain
    },
    update: (payload: unknown) => {
      ctx.op = 'update'
      ctx.payload = payload
      return chain
    },
    delete: () => {
      ctx.op = 'delete'
      return chain
    },
    eq: (col: string, val: unknown) => {
      ctx.filters[col] = val
      return chain
    },
    in: () => chain,
    order: () => resolver(ctx),
    single: () => resolver(ctx),
    then: (onFulfilled: any, onRejected: any) => resolver(ctx).then(onFulfilled, onRejected),
  }
  return chain
}

describe('groups detail page and rbac manager race and submit guards', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    currentOrganization.value = { gid: 'org-1' }
    route.params = { id: '11111111-1111-1111-1111-111111111111' }
    dialogState.lastButtonRole = 'danger'
    mocks.awaitInitialLoad.mockResolvedValue(true)
    mocks.dedupFetchOrganizations.mockResolvedValue(undefined)
    mocks.checkPermissions.mockResolvedValue(true)
    mocks.fetchSsoManagedAccess.mockResolvedValue(new Map())
    mocks.rpc.mockResolvedValue({ data: [], error: null })
    mocks.invokeCapgoApi.mockResolvedValue({ error: null })
    mocks.onDialogDismiss.mockResolvedValue(false)
  })

  afterEach(() => {
    dialogState.showDialog = false
    dialogState.dialogOptions = null
    app?.unmount()
    app = undefined
    document.body.innerHTML = ''
  })

  it('keeps valid text edits out of app rows while updating Save and submitting the latest fields', async () => {
    const id = route.params.id
    const readAppName = vi.fn(() => 'Example app')
    const update = vi.fn()
    mocks.from.mockImplementation((table: string) => makeChain(async ({ op, payload }) => {
      if (table === 'groups') {
        if (op === 'update')
          update(payload)
        return { data: { id, org_id: 'org-1', name: 'Team' }, error: null }
      }
      if (table === 'apps')
        return { data: [{ id: 'app-1', get name() { return readAppName() } }], error: null }
      if (table === 'role_bindings') {
        return {
          data: [
            { principal_type: 'group', principal_id: id, scope_type: 'org', roles: { name: 'org_member' } },
            { principal_type: 'group', principal_id: id, scope_type: 'app', app_id: 'app-1', roles: { name: 'app_reader' } },
          ],
          error: null,
        }
      }
      return { data: [], error: null }
    }))

    document.body.innerHTML = '<div id="app"></div>'
    app = createApp(GroupDetailPage)
    app.use(createI18n({ legacy: false, locale: 'en', messages: { en: messages } }))
    app.component('Spinner', Spinner)
    app.component('RouterLink', defineComponent({ template: '<a><slot /></a>' }))
    app.mount('#app')
    await settle()

    const name = document.querySelector<HTMLInputElement>('#group-edit-name')!
    const description = document.querySelector<HTMLInputElement>('#group-edit-description')!
    const save = [...document.querySelectorAll('button')].find(button => button.textContent?.trim() === messages.save)!
    expect(readAppName).toHaveBeenCalled()
    readAppName.mockClear()
    for (const [input, text] of [[name, ' Team A '], [description, ' Releases ']] as const) {
      input.value = text
      input.dispatchEvent(new Event('input', { bubbles: true }))
      await nextTick()
      expect(readAppName).not.toHaveBeenCalled()
    }

    name.value = '  '
    name.dispatchEvent(new Event('input', { bubbles: true }))
    await nextTick()
    expect(save.disabled).toBe(true)
    name.dispatchEvent(new Event('compositionstart'))
    name.value = ' 開発 '
    name.dispatchEvent(new Event('input', { bubbles: true }))
    await nextTick()
    expect(save.disabled).toBe(true)
    name.dispatchEvent(new Event('compositionend'))
    await nextTick()
    expect(save.disabled).toBe(false)
    save.click()
    await settle()
    expect(update).toHaveBeenCalledWith({ name: '開発', description: 'Releases' })
  })

  async function mountGroupWithBindings() {
    const stale = ['app', 'bundle', 'channel']
    const groupId = route.params.id
    const writes: string[] = []
    mocks.from.mockImplementation((table: string) => makeChain(async ({ op }) => {
      if (op !== 'select')
        writes.push(`${op} ${table}`)
      if (table === 'groups')
        return { data: { id: groupId, org_id: 'org-1', name: 'Group' }, error: null }
      if (table === 'roles')
        return { data: ['valid_reader', 'app_reader', 'app_developer'].map(name => ({ id: name, name, scope_type: 'app' })), error: null }
      if (table === 'role_bindings') {
        return {
          data: [...stale, 'valid', 'org'].map(id => ({
            id,
            principal_type: 'group',
            principal_id: groupId,
            scope_type: id === 'valid' ? 'app' : id,
            app_id: id,
            roles: { name: `${id}_reader` },
          })),
          error: null,
        }
      }
      return { data: [], error: null }
    }))
    mocks.invokeCapgoApi.mockResolvedValue({ data: stale, error: null })
    document.body.innerHTML = '<div id="app"></div>'
    app = createApp(GroupDetailPage)
    app.use(createI18n({ legacy: false, locale: 'en', messages: { en: messages } }))
    app.component('Spinner', Spinner)
    app.component('RouterLink', defineComponent({ props: ['to'], template: '<a><slot /></a>' }))
    app.mount('#app')
    await settle()

    return { stale, groupId, writes }
  }

  it('keeps the group editable when the stale lookup fails', async () => {
    const error = new Error('Endpoint unavailable')
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      mocks.invokeCapgoApi.mockResolvedValueOnce({ data: null, error })
      const { writes } = await mountGroupWithBindings()
      expect(document.querySelector<HTMLInputElement>('#group-edit-name')?.value).toBe('Group')
      expect(document.body.textContent).not.toContain(messages['stale-group-roles'])
      expect(document.querySelector('[data-test="group-bindings-error"][role="alert"]')?.textContent).toContain(messages['error-fetching-role-bindings'])
      expect(mocks.toastError).toHaveBeenCalledExactlyOnceWith(messages['error-fetching-role-bindings'])
      expect(document.querySelector('[id^="group-app-role-"]')).toBeNull()
      writes.length = 0
      document.querySelector<HTMLButtonElement>('button.d-btn-primary')!.click()
      await settle()
      expect(writes).toEqual(['update groups'])
      expect(mocks.toastSuccess).toHaveBeenCalledWith(messages['group-updated'])
      expect(log).toHaveBeenCalledWith(expect.any(String), error)
    }
    finally {
      log.mockRestore()
    }
  })

  // A group with an organization role and one app role, backed by writable rows.
  async function mountEditableGroup(ownedApps: string[], extraRows: { id: string, scope_type: string, app_id: string | null, role: string }[] = []) {
    const groupId = route.params.id
    const server = {
      ownedApps,
      failAppWrites: false,
      beforeWrite: async () => {},
      writes: [] as string[],
      rows: [
        { id: 'b-org', scope_type: 'org', app_id: null, role: 'org_member' },
        { id: 'b-app', scope_type: 'app', app_id: 'app-1', role: 'app_reader' },
        ...extraRows,
      ] as { id: string, scope_type: string, app_id: string | null, role: string }[],
    }
    const roles = ['org_member', 'org_billing_admin', 'app_reader', 'app_developer']
      .map(name => ({ id: name, name, scope_type: name.split('_')[0] }))
    mocks.from.mockImplementation((table: string) => makeChain(async ({ filters, op, payload }) => {
      if (table === 'groups')
        return { data: { id: groupId, org_id: 'org-1', name: 'Group' }, error: null }
      if (table === 'roles')
        return { data: roles, error: null }
      if (table === 'apps')
        return { data: server.ownedApps.map(id => ({ id, app_id: id, name: id })), error: null }
      if (table !== 'role_bindings')
        return { data: [], error: null }
      if (op !== 'select') {
        await server.beforeWrite()
        if (server.failAppWrites && filters.id === 'b-app')
          return { data: null, error: new Error('Write refused') }
        if (op === 'insert') {
          server.writes.push(`insert ${(payload as { app_id: string }).app_id}`)
          return { data: null, error: new Error('Write refused') }
        }
        const row = server.rows.find(row => row.id === filters.id && row.role === filters.role_id)
        if (!row)
          return { data: [], error: null }
        const roleId = (payload as { role_id: string } | undefined)?.role_id
        server.writes.push(`${op} ${row.id} ${roleId ?? ''}`.trim())
        if (op === 'delete')
          server.rows = server.rows.filter(item => item !== row)
        else
          row.role = roleId!
        return { data: [{ id: row.id }], error: null }
      }
      return {
        data: server.rows.map(({ role, ...row }) => ({ ...row, principal_type: 'group', principal_id: groupId, role_id: role, roles: { name: role } })),
        error: null,
      }
    }))
    document.body.innerHTML = '<div id="app"></div>'
    app = createApp(GroupDetailPage)
    app.use(createI18n({ legacy: false, locale: 'en', messages: { en: messages } }))
    app.component('Spinner', Spinner)
    app.component('RouterLink', defineComponent({ props: ['to'], template: '<a><slot /></a>' }))
    app.mount('#app')
    await settle()
    return server
  }

  const lookupFailure = { data: null, error: new Error('Endpoint unavailable') }
  const appRoleSelect = () => document.getElementById('group-app-role-app-1') as HTMLSelectElement | null
  const checkedOrgRole = () => document.querySelector<HTMLInputElement>('input[name="org-role"]:checked')?.value

  async function click(selector: string) {
    document.querySelector<HTMLButtonElement>(selector)!.click()
    await settle()
  }

  async function chooseOrgRole(name: string) {
    const radio = document.querySelector<HTMLInputElement>(`input[name="org-role"][value="${name}"]`)!
    radio.checked = true
    radio.dispatchEvent(new Event('change'))
    await nextTick()
  }

  describe('while the stale lookup is unavailable', () => {
    beforeEach(() => {
      vi.spyOn(console, 'error').mockImplementation(() => {})
      mocks.invokeCapgoApi.mockResolvedValue(lookupFailure)
    })
    afterEach(() => {
      vi.mocked(console.error).mockRestore()
    })

    it('still revokes a live app role of an app the organization owns', async () => {
      const server = await mountEditableGroup(['app-1'])
      expect(document.querySelector('[data-test="group-bindings-error"]')).toBeTruthy()
      expect(appRoleSelect()?.value).toBe('app_reader')
      await click('#group-app-role-app-1 ~ button')
      await click('button.d-btn-primary')
      expect(server.writes).toEqual(['delete b-app'])
      expect(mocks.toastSuccess).toHaveBeenCalledWith(messages['group-updated'])
    })

    it('keeps the app editor closed in a group with an app the organization does not own', async () => {
      const server = await mountEditableGroup(['app-1'], [{ id: 'away', scope_type: 'app', app_id: 'app-2', role: 'app_reader' }])
      expect(document.querySelector('[id^="group-app-role-"]')).toBeNull()
      expect([...document.querySelectorAll('button')].some(button => button.textContent?.trim() === messages['add-app'])).toBe(false)
      expect(document.querySelector('[data-test="remove-stale-away"]')).toBeNull()
      await click('button.d-btn-primary')
      expect(server.writes).toEqual([])
      expect(mocks.toastSuccess).toHaveBeenCalledWith(messages['group-updated'])
    })

    it('writes the organization role again when it is changed back', async () => {
      const server = await mountEditableGroup([])
      expect(appRoleSelect()).toBeNull()
      await chooseOrgRole('org_billing_admin')
      await click('button.d-btn-primary')
      await chooseOrgRole('org_member')
      await click('button.d-btn-primary')
      expect(server.writes).toEqual(['update b-org org_billing_admin', 'update b-org org_member'])
      expect(mocks.toastSuccess).toHaveBeenCalledTimes(2)
    })

    it('reports app selections that Save skipped and keeps them through Retry', async () => {
      mocks.invokeCapgoApi.mockResolvedValueOnce({ data: [], error: null })
      const server = await mountEditableGroup(['app-1'])
      const select = appRoleSelect()!
      select.value = 'app_developer'
      select.dispatchEvent(new Event('change'))
      server.failAppWrites = true
      server.ownedApps = []
      await click('button.d-btn-primary')
      expect(appRoleSelect()).toBeNull()

      server.failAppWrites = false
      mocks.toastError.mockClear()
      await click('button.d-btn-primary')
      expect(mocks.toastError).toHaveBeenCalledWith(messages['group-app-roles-not-saved'])
      expect(mocks.toastSuccess).not.toHaveBeenCalled()
      expect(server.writes).toEqual([])

      mocks.invokeCapgoApi.mockResolvedValue({ data: [], error: null })
      await click('[data-test="group-bindings-error"] button')
      expect(document.querySelector('[data-test="group-bindings-error"]')).toBeNull()
      expect(appRoleSelect()?.value).toBe('app_developer')
      await click('button.d-btn-primary')
      expect(server.writes).toEqual(['update b-app app_developer'])
    })

    it.each([
      ['role', { id: 'b-app', role: 'app_developer' }],
      ['binding', { id: 'b-app-2', role: 'app_reader' }],
    ])('resets a pending app removal when Retry finds the %s replaced by someone else', async (_name, replacement) => {
      const server = await mountEditableGroup(['app-1'])
      await click('#group-app-role-app-1 ~ button')
      expect(appRoleSelect()).toBeNull()
      Object.assign(server.rows[1], replacement)
      mocks.invokeCapgoApi.mockResolvedValue({ data: [], error: null })
      await click('[data-test="group-bindings-error"] button')
      expect(mocks.toastError).toHaveBeenCalledWith(messages['group-bindings-changed-refreshed'])
      expect(appRoleSelect()?.value).toBe(replacement.role)
      await click('button.d-btn-primary')
      expect(server.writes).toEqual([])
    })

    it('keeps an app edit when Retry leaves the app roles unresolved', async () => {
      const server = await mountEditableGroup(['app-1'])
      const select = appRoleSelect()!
      select.value = 'app_developer'
      select.dispatchEvent(new Event('change'))
      server.ownedApps = []
      const retry = '[data-test="group-bindings-error"] button'
      await click(retry)
      expect(appRoleSelect()).toBeNull()
      await click('button.d-btn-primary')
      expect(mocks.toastError).toHaveBeenCalledWith(messages['group-app-roles-not-saved'])
      expect(mocks.toastSuccess).not.toHaveBeenCalled()
      mocks.invokeCapgoApi.mockResolvedValue({ data: [], error: null })
      await click(retry)
      expect(appRoleSelect()?.value).toBe('app_developer')
      await click('button.d-btn-primary')
      expect(server.writes).toEqual(['update b-app app_developer'])
    })

    it('retries in the page without dropping an unsaved organization role', async () => {
      const server = await mountEditableGroup([])
      await chooseOrgRole('org_billing_admin')
      await click('[data-test="group-bindings-error"] button')
      expect(document.querySelector('[data-test="group-bindings-error"]')).toBeTruthy()
      mocks.invokeCapgoApi.mockResolvedValue({ data: [], error: null })
      await click('[data-test="group-bindings-error"] button')
      expect(document.querySelector('[data-test="group-bindings-error"]')).toBeNull()
      expect(checkedOrgRole()).toBe('org_billing_admin')
      expect(appRoleSelect()?.value).toBe('app_reader')
      expect(server.writes).toEqual([])
    })

    it('resets the form when Retry finds an organization role changed by someone else', async () => {
      const server = await mountEditableGroup([])
      server.rows[0].role = 'org_billing_admin'
      mocks.invokeCapgoApi.mockResolvedValue({ data: [], error: null })
      await click('[data-test="group-bindings-error"] button')
      expect(checkedOrgRole()).toBe('org_billing_admin')
      expect(mocks.toastError).toHaveBeenCalledWith(messages['group-bindings-changed-refreshed'])
    })
  })

  it('resets a pending organization role when Retry finds its binding recreated with the same role', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      mocks.invokeCapgoApi.mockResolvedValue(lookupFailure)
      const server = await mountEditableGroup(['app-1'])
      await chooseOrgRole('')
      server.rows[0].id = 'b-org-2'
      mocks.invokeCapgoApi.mockResolvedValue({ data: [], error: null })
      await click('[data-test="group-bindings-error"] button')
      expect(mocks.toastError).toHaveBeenCalledWith(messages['group-bindings-changed-refreshed'])
      expect(checkedOrgRole()).toBe('org_member')
      await click('button.d-btn-primary')
      expect(server.writes).toEqual([])
    }
    finally {
      log.mockRestore()
    }
  })

  // Another stale binding keeps the refresh control on the page.
  const otherStale = { id: 'b-other', scope_type: 'app', app_id: 'app-9', role: 'app_reader' }
  const staleIds = (...ids: string[]) => mocks.invokeCapgoApi.mockResolvedValue({ data: ['b-other', ...ids], error: null })

  async function editAppRole(name: string) {
    if (!name)
      return click('#group-app-role-app-1 ~ button')
    await chooseAppRole('app-1', name)
  }

  async function chooseAppRole(appId: string, name: string) {
    const select = (document.getElementById(`group-app-role-${appId}`) as HTMLSelectElement | null)!
    select.value = name
    select.dispatchEvent(new Event('change'))
    await nextTick()
  }

  async function clickText(text: string) {
    [...document.querySelectorAll('button')].find(button => button.textContent?.trim() === text)!.click()
    await settle()
  }

  it.each([
    ['removal', '', undefined, 'delete b-app'],
    ['role change', 'app_developer', 'app_developer', 'update b-app app_developer'],
  ])('keeps a suspended app %s through Save and reports it as not saved', async (_name, role, restored, write) => {
    staleIds()
    const server = await mountEditableGroup(['app-1'], [otherStale])
    await editAppRole(role)
    staleIds('b-app')
    await click('[data-test="refresh-table"]')
    await click('button.d-btn-primary')
    expect(mocks.toastError).toHaveBeenCalledExactlyOnceWith(messages['group-app-roles-not-saved'])
    expect(mocks.toastSuccess).not.toHaveBeenCalled()
    expect(server.writes).toEqual([])

    staleIds()
    await click('[data-test="refresh-table"]')
    expect(appRoleSelect()?.value).toBe(restored)
    await click('button.d-btn-primary')
    expect(server.writes).toEqual([write])
  })

  it.each([
    ['removal', '', undefined, 'delete b-app'],
    ['role change', 'app_developer', 'app_developer', 'update b-app app_developer'],
  ])('restores a suspended app %s when the reload after Save finds the binding live', async (_name, role, restored, write) => {
    staleIds()
    const server = await mountEditableGroup(['app-1'], [otherStale])
    await editAppRole(role)
    staleIds('b-app')
    await click('[data-test="refresh-table"]')
    staleIds()
    await click('button.d-btn-primary')
    expect(appRoleSelect()?.value).toBe(restored)
    await click('button.d-btn-primary')
    expect(server.writes).toEqual([write])
    expect(mocks.toastSuccess).toHaveBeenCalledExactlyOnceWith(messages['group-updated'])
  })

  it('reports success when a suspended app role was never edited', async () => {
    staleIds()
    await mountEditableGroup(['app-1'], [otherStale])
    staleIds('b-app')
    await click('[data-test="refresh-table"]')
    await click('button.d-btn-primary')
    expect(mocks.toastSuccess).toHaveBeenCalledExactlyOnceWith(messages['group-updated'])
    expect(mocks.toastError).not.toHaveBeenCalled()
  })

  // Suspends an app edit, then leaves a refresh that finds the app live again in flight.
  async function suspendEditAndHoldRefresh(role: string) {
    staleIds()
    const server = await mountEditableGroup(['app-1'], [otherStale])
    await editAppRole(role)
    staleIds('b-app')
    await click('[data-test="refresh-table"]')
    const finishRefresh = holdStaleLookup()
    await click('[data-test="refresh-table"]')
    return { server, finishRefresh }
  }

  function holdStaleLookup() {
    let finish!: (result: unknown) => void
    mocks.invokeCapgoApi.mockImplementationOnce(() => new Promise((resolve) => {
      finish = resolve
    }))
    return async (result: unknown = { data: ['b-other'], error: null }) => {
      finish(result)
      await settle()
    }
  }

  it.each([
    ['removal', '', undefined, 'delete b-app'],
    ['role change', 'app_developer', 'app_developer', 'update b-app app_developer'],
  ])('keeps a suspended app %s when a refresh finishes during Save', async (_name, role, restored, write) => {
    const { server, finishRefresh } = await suspendEditAndHoldRefresh(role)
    const finishSave = holdStaleLookup()
    await click('button.d-btn-primary')
    await finishRefresh()
    await finishSave()
    expect(server.writes).toEqual([])
    expect(appRoleSelect()?.value).toBe(restored)
    expect(mocks.toastSuccess).not.toHaveBeenCalled()
    await click('button.d-btn-primary')
    expect(server.writes).toEqual([write])
  })

  it('applies a refresh that finished during a Save that failed before reloading', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      const { server, finishRefresh } = await suspendEditAndHoldRefresh('app_developer')
      let failOrgWrite!: () => void
      server.beforeWrite = () => new Promise((_, reject) => {
        failOrgWrite = () => reject(new Error('Write refused'))
      })
      await chooseOrgRole('org_billing_admin')
      await click('button.d-btn-primary')
      await finishRefresh()
      expect(appRoleSelect()).toBeNull()
      failOrgWrite()
      await settle()
      expect(mocks.toastError).toHaveBeenCalledExactlyOnceWith(messages['error-updating-group'])
      expect(appRoleSelect()?.value).toBe('app_developer')
    }
    finally {
      log.mockRestore()
    }
  })

  it.each([
    ['keeps pending edits when a failed Save finds a stale grant live again', 'app_reader', 'app_developer', 'error-updating-group'],
    ['resets the form when a failed Save finds a stale grant live with another role', 'app_developer', 'app_reader', 'group-bindings-changed-refreshed'],
  ] as const)('%s', async (_name, recoveredRole, expected, message) => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      staleIds()
      const server = await mountEditableGroup(['app-1', 'app-9'], [otherStale])
      await editAppRole('app_developer')
      server.failAppWrites = true
      server.rows.find(row => row.id === 'b-other')!.role = recoveredRole
      mocks.invokeCapgoApi.mockResolvedValue({ data: [], error: null })
      await click('button.d-btn-primary')
      expect(appRoleSelect()?.value).toBe(expected)
      expect((document.getElementById('group-app-role-app-9') as HTMLSelectElement | null)?.value).toBe(recoveredRole)
      expect(mocks.toastError.mock.calls[0]).toEqual([messages[message]])
      if (expected !== 'app_developer')
        return

      server.failAppWrites = false
      await click('button.d-btn-primary')
      expect(server.writes).toEqual(['update b-app app_developer'])
    }
    finally {
      log.mockRestore()
    }
  })

  it('keeps a suspended app removal when the lookup after Save fails and Retry succeeds', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      staleIds()
      const server = await mountEditableGroup(['app-1', 'app-2'], [otherStale, { id: 'b-live', scope_type: 'app', app_id: 'app-2', role: 'app_reader' }])
      await editAppRole('')
      staleIds('b-app')
      await click('[data-test="refresh-table"]')
      mocks.invokeCapgoApi.mockResolvedValue(lookupFailure)
      await click('button.d-btn-primary')
      staleIds()
      await click('[data-test="group-bindings-error"] button')
      expect(appRoleSelect()).toBeNull()
      expect(document.getElementById('group-app-role-app-2')).toBeTruthy()
      await click('button.d-btn-primary')
      expect(server.writes).toEqual(['delete b-app'])
    }
    finally {
      log.mockRestore()
    }
  })

  it.each(['recovered removal', 'transferred', 'recovered', 'live replacement', 'replaced', 'changed', 'added'])('checks grant identity after a failed Save: %s', async (scenario) => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      const second = { id: 'b-back', scope_type: 'app', app_id: 'app-2', role: 'app_reader' }
      const initiallyLive = ['transferred', 'recovered removal', 'live replacement'].includes(scenario)
      staleIds(...(initiallyLive ? [] : ['b-back']))
      const server = await mountEditableGroup(['app-1', 'app-2'], [otherStale, second])
      if (scenario === 'recovered removal') {
        await click('#group-app-role-app-2 ~ button')
        staleIds('b-back')
        await click('[data-test="refresh-table"]')
      }
      await editAppRole('app_developer')
      server.failAppWrites = true
      if (scenario === 'replaced' || scenario === 'live replacement')
        second.id = 'replacement'
      if (scenario === 'changed')
        second.role = 'app_developer'
      if (scenario === 'added')
        server.rows.push({ ...second, id: 'new', app_id: 'app-3' })
      staleIds(...(scenario === 'transferred' ? ['b-back'] : []))
      await click('button.d-btn-primary')
      if (['live replacement', 'replaced', 'changed', 'added'].includes(scenario)) {
        expect(mocks.toastError).toHaveBeenCalledWith(messages['group-bindings-changed-refreshed'])
        expect(appRoleSelect()?.value).toBe('app_reader')
        return
      }
      expect(mocks.toastError).not.toHaveBeenCalledWith(messages['group-bindings-changed-refreshed'])
      expect(appRoleSelect()?.value).toBe('app_developer')
      server.failAppWrites = false
      await click('button.d-btn-primary')
      expect(server.writes).toEqual(scenario === 'recovered removal'
        ? ['update b-app app_developer', 'delete b-back']
        : ['update b-app app_developer'])
    }
    finally {
      log.mockRestore()
    }
  })

  it('does not delete a changed app grant after a partial Save left its removal unwritten', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      staleIds()
      const server = await mountEditableGroup(['app-1', 'app-2'], [otherStale, { id: 'b-two', scope_type: 'app', app_id: 'app-2', role: 'app_reader' }])
      await editAppRole('')
      await chooseAppRole('app-2', 'app_developer')
      // Role changes run before removals, so the removal is never attempted.
      server.beforeWrite = async () => {
        server.rows.find(row => row.id === 'b-app')!.role = 'app_developer'
        throw new Error('Write refused')
      }
      await click('button.d-btn-primary')
      expect(mocks.toastError).toHaveBeenCalledWith(messages['group-bindings-changed-refreshed'])
      expect(appRoleSelect()?.value).toBe('app_developer')

      server.beforeWrite = async () => {}
      await click('button.d-btn-primary')
      expect(server.writes).toEqual([])
    }
    finally {
      log.mockRestore()
    }
  })

  it.each(['Retry', 'a failed Save'])('does not apply a pending app addition to a grant that %s first loads as stale', async (reload) => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      mocks.invokeCapgoApi.mockResolvedValue(lookupFailure)
      const server = await mountEditableGroup(['app-1', 'app-2'])
      await clickText(messages['add-app'])
      const option = [...document.querySelectorAll('label')].find(label => label.textContent?.includes('app-2'))!
      option.querySelector<HTMLInputElement>('input')!.click()
      await settle()
      await chooseAppRole('app-2', 'app_developer')

      server.rows.push({ id: 'b-theirs', scope_type: 'app', app_id: 'app-2', role: 'app_reader' })
      mocks.invokeCapgoApi.mockResolvedValue({ data: ['b-theirs'], error: null })
      await click(reload === 'Retry' ? '[data-test="group-bindings-error"] button' : 'button.d-btn-primary')
      // A failed Save reloads twice: once to compare, once to reset the form.
      await settle()
      expect(mocks.toastError).toHaveBeenCalledWith(messages['group-bindings-changed-refreshed'])

      mocks.invokeCapgoApi.mockResolvedValue({ data: [], error: null })
      await click('[data-test="refresh-table"]')
      expect((document.getElementById('group-app-role-app-2') as HTMLSelectElement | null)?.value).toBe('app_reader')
      server.writes.length = 0
      await click('button.d-btn-primary')
      expect(server.writes).toEqual([])
    }
    finally {
      log.mockRestore()
    }
  })

  describe.each([
    ['open', ['app-1', 'app-9']],
    ['closed', ['app-1']],
  ])('with a suspended app edit and the app editor %s', (_editor, owned) => {
    it.each([
      ['replaced', { id: 'b-app-2' }],
      ['changed', { role: 'org_member' }],
      ['removed', null],
    ])('reports the edit as dropped when Retry finds its stale grant %s', async (_name, change) => {
      const log = vi.spyOn(console, 'error').mockImplementation(() => {})
      try {
        staleIds()
        const server = await mountEditableGroup(owned, [otherStale])
        await editAppRole('app_developer')
        staleIds('b-app')
        await click('[data-test="refresh-table"]')
        mocks.invokeCapgoApi.mockResolvedValue(lookupFailure)
        await click('button.d-btn-primary')
        expect(mocks.toastError).toHaveBeenLastCalledWith(messages['group-app-roles-not-saved'])
        mocks.toastError.mockClear()

        if (change)
          Object.assign(server.rows[1], change)
        else
          server.rows.splice(1, 1)
        staleIds('b-app', 'b-app-2')
        await click('[data-test="group-bindings-error"] button')
        expect(mocks.toastError).toHaveBeenCalledExactlyOnceWith(messages['group-bindings-changed-refreshed'])
        expect(server.writes).toEqual([])
      }
      finally {
        log.mockRestore()
      }
    })
  })

  it('reports a suspended app edit as dropped when a failed Save finds its grant gone', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      staleIds()
      const server = await mountEditableGroup(['app-1', 'app-2'], [otherStale, { id: 'b-two', scope_type: 'app', app_id: 'app-2', role: 'app_reader' }])
      await editAppRole('app_developer')
      staleIds('b-app')
      await click('[data-test="refresh-table"]')
      await chooseAppRole('app-2', 'app_developer')
      server.beforeWrite = async () => {
        server.rows = server.rows.filter(row => row.id !== 'b-app')
        throw new Error('Write refused')
      }
      await click('button.d-btn-primary')
      expect(mocks.toastError).toHaveBeenCalledWith(messages['group-bindings-changed-refreshed'])
    }
    finally {
      log.mockRestore()
    }
  })

  it.each([
    ['removal', '', undefined, 'delete b-app'],
    ['role change', 'app_developer', 'app_developer', 'update b-app app_developer'],
  ])('keeps a later unwritten edit after a completed %s on a recovered app', async (_name, role, saved, write) => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      staleIds()
      const server = await mountEditableGroup(['app-1', 'app-2'], [otherStale, { id: 'b-two', scope_type: 'app', app_id: 'app-2', role: 'app_reader' }])
      await editAppRole(role)
      staleIds('b-app')
      await click('[data-test="refresh-table"]')
      staleIds()
      await click('[data-test="refresh-table"]')
      expect(appRoleSelect()?.value).toBe(saved)

      // Removals run last, so app-2 is written after app-1.
      await click('#group-app-role-app-2 ~ button')
      let attempts = 0
      server.beforeWrite = async () => {
        if (++attempts === 2)
          throw new Error('Write refused')
      }
      await click('button.d-btn-primary')
      expect(server.writes).toEqual([write])
      expect(mocks.toastError).toHaveBeenCalledExactlyOnceWith(messages['error-updating-group'])
      expect(appRoleSelect()?.value).toBe(saved)
      expect(document.getElementById('group-app-role-app-2')).toBeNull()

      await click('button.d-btn-primary')
      expect(server.writes).toEqual([write, 'delete b-two'])
      expect(mocks.toastSuccess).toHaveBeenCalledExactlyOnceWith(messages['group-updated'])
    }
    finally {
      log.mockRestore()
    }
  })

  it('does not insert an app role again after its stale binding is removed', async () => {
    staleIds()
    const server = await mountEditableGroup(['app-1'], [otherStale])
    staleIds('b-app')
    await click('[data-test="refresh-table"]')
    let confirm!: (canceled: boolean) => void
    mocks.onDialogDismiss.mockImplementationOnce(() => new Promise((resolve) => {
      confirm = resolve
    }))
    await click('[data-test="remove-stale-b-app"]')
    // The app returns while the confirmation is open, then leaves before it is confirmed.
    staleIds()
    await click('[data-test="refresh-table"]')
    expect(appRoleSelect()?.value).toBe('app_reader')
    staleIds('b-app')
    confirm(false)
    await settle()
    expect(mocks.invokeCapgoApi).toHaveBeenLastCalledWith('private/role_bindings/b-app/stale', { method: 'DELETE' })
    server.rows = server.rows.filter(row => row.id !== 'b-app')
    await click('button.d-btn-primary')
    expect(server.writes).toEqual([])
    expect(appRoleSelect()).toBeNull()
    expect(mocks.toastSuccess).toHaveBeenLastCalledWith(messages['group-updated'])
  })

  it('suspends an app edit when a failed Save finds the app transferred away', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      staleIds()
      const server = await mountEditableGroup(['app-1'], [otherStale])
      await editAppRole('app_developer')
      server.failAppWrites = true
      staleIds('b-app')
      await click('button.d-btn-primary')
      expect(mocks.toastError).toHaveBeenCalledWith(messages['error-updating-group'])
      expect(document.querySelector('[data-test="remove-stale-b-app"]')).toBeTruthy()
      expect(appRoleSelect()).toBeNull()

      server.failAppWrites = false
      await click('button.d-btn-primary')
      expect(server.writes).toEqual([])
      expect(mocks.toastError).toHaveBeenLastCalledWith(messages['group-app-roles-not-saved'])
      expect(mocks.toastSuccess).not.toHaveBeenCalled()

      staleIds()
      await click('[data-test="refresh-table"]')
      expect(appRoleSelect()?.value).toBe('app_developer')
    }
    finally {
      log.mockRestore()
    }
  })

  it('reloads the bindings when the server says a binding is no longer stale', async () => {
    const { stale } = await mountGroupWithBindings()
    mocks.invokeCapgoApi
      .mockResolvedValueOnce({ data: stale, error: null })
      .mockResolvedValueOnce({ data: null, error: { apiError: 'role_binding_not_stale' } })
      .mockResolvedValueOnce({ data: stale.filter(id => id !== 'app'), error: null })
    await click('[data-test="remove-stale-app"]')
    expect(document.querySelector('[data-test="remove-stale-app"]')).toBeNull()
    expect(document.querySelector('[data-test="remove-stale-bundle"]')).toBeTruthy()
    expect(mocks.toastWarning).toHaveBeenCalledWith(messages['group-bindings-changed-refreshed'])
    expect(mocks.toastError).not.toHaveBeenCalled()
  })

  it.each(['recheck', 'delete'])('keeps every pending edit when the %s finds a binding live again', async (step) => {
    mocks.invokeCapgoApi.mockResolvedValue({ data: ['b-back'], error: null })
    const server = await mountEditableGroup(['app-1', 'app-2'], [{ id: 'b-back', scope_type: 'app', app_id: 'app-2', role: 'app_developer' }])
    const name = document.querySelector<HTMLInputElement>('#group-edit-name')!
    name.value = 'Renamed'
    name.dispatchEvent(new Event('input'))
    await chooseOrgRole('org_billing_admin')
    await click('#group-app-role-app-1 ~ button')

    if (step === 'delete') {
      mocks.invokeCapgoApi
        .mockResolvedValueOnce({ data: ['b-back'], error: null })
        .mockResolvedValueOnce({ data: null, error: { apiError: 'role_binding_not_stale' } })
    }
    mocks.invokeCapgoApi.mockResolvedValue({ data: [], error: null })
    await click('[data-test="remove-stale-b-back"]')
    expect(mocks.toastWarning).toHaveBeenCalledExactlyOnceWith(messages['group-bindings-changed-refreshed'])
    expect(mocks.toastError).not.toHaveBeenCalled()
    expect(document.querySelector('[data-test="remove-stale-b-back"]')).toBeNull()
    expect(name.isConnected && name.value).toBe('Renamed')
    expect(checkedOrgRole()).toBe('org_billing_admin')
    expect(appRoleSelect()).toBeNull()
    expect((document.getElementById('group-app-role-app-2') as HTMLSelectElement | null)?.value).toBe('app_developer')

    // The binding that came back is not taken for a removal.
    await click('button.d-btn-primary')
    expect(server.writes).toEqual(['update b-org org_billing_admin', 'delete b-app'])
  })

  it('does not report a failed stale lookup after the group changes', async () => {
    let fail!: (error: Error) => void
    mocks.invokeCapgoApi.mockImplementationOnce(() => new Promise((_, reject) => {
      fail = reject
    }))
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      await mountGroupWithBindings()
      expect(mocks.invokeCapgoApi).toHaveBeenCalledTimes(1)
      route.params = { id: '22222222-2222-2222-2222-222222222222' }
      await settle()
      expect(mocks.invokeCapgoApi).toHaveBeenCalledTimes(2)
      fail(new Error('Endpoint unavailable'))
      await settle()
      expect(log).toHaveBeenCalled()
      expect(mocks.toastError).not.toHaveBeenCalled()
      expect(document.querySelector('[data-test="group-bindings-error"]')).toBeNull()
    }
    finally {
      log.mockRestore()
    }
  })

  it('ignores a stale lookup that finishes after a newer refresh', async () => {
    const { stale } = await mountGroupWithBindings()
    let finish!: () => void
    mocks.invokeCapgoApi.mockImplementationOnce(() => new Promise((resolve) => {
      finish = () => resolve({ data: stale, error: null })
    }))
    mocks.invokeCapgoApi.mockResolvedValueOnce({ data: [...stale, 'valid'], error: null })
    const refresh = document.querySelector<HTMLButtonElement>('[data-test="refresh-table"]')!
    refresh.click()
    refresh.click()
    await settle()
    finish()
    await settle()
    expect(document.querySelector('[data-test="remove-stale-valid"]')).toBeTruthy()
    expect(document.getElementById('group-app-role-valid')).toBeNull()
  })

  it('keeps an explicit removal when an app leaves and returns', async () => {
    const { stale } = await mountGroupWithBindings()
    document.querySelector<HTMLButtonElement>('#group-app-role-valid ~ button')!.click()
    await settle()
    mocks.invokeCapgoApi.mockResolvedValueOnce({ data: [...stale, 'valid'], error: null })
    for (let i = 0; i < 2; i++) {
      document.querySelector<HTMLButtonElement>('[data-test="refresh-table"]')!.click()
      await settle()
    }
    expect(document.querySelector('#group-app-role-valid')).toBeNull()
  })

  it('restores the server app role when a binding was stale on load and becomes valid on refresh', async () => {
    const { stale } = await mountGroupWithBindings()
    expect(document.querySelector('#group-app-role-app')).toBeNull()
    mocks.invokeCapgoApi.mockResolvedValueOnce({ data: stale.filter(id => id !== 'app'), error: null })
    document.querySelector<HTMLButtonElement>('[data-test="refresh-table"]')!.click()
    await settle()
    expect(document.querySelector('[data-test="remove-stale-app"]')).toBeNull()
    expect((document.getElementById('group-app-role-app') as HTMLSelectElement | null)?.value).toBe('app_reader')
  })

  it('suspends pending edits while stale and restores recovered roles on refresh', async () => {
    const { stale } = await mountGroupWithBindings()
    const roleSelect = (id: string) => document.getElementById(`group-app-role-${id}`) as HTMLSelectElement | null
    const role = roleSelect('valid')!
    role.value = 'app_developer'
    role.dispatchEvent(new Event('change'))
    mocks.invokeCapgoApi.mockResolvedValueOnce({ data: [...stale, 'valid'], error: null })
    document.querySelector<HTMLButtonElement>('[data-test="refresh-table"]')!.click()
    await settle()
    expect(document.querySelector('[data-test="remove-stale-valid"]')).toBeTruthy()
    expect(document.querySelector('#group-app-role-valid')).toBeNull()
    mocks.invokeCapgoApi.mockResolvedValueOnce({ data: ['bundle'], error: null })
    document.querySelector<HTMLButtonElement>('[data-test="refresh-table"]')!.click()
    await settle()
    expect(roleSelect('valid')?.value).toBe('app_developer')
    expect(roleSelect('app')?.value).toBe('app_reader')
  })

  it('lists only stale group roles and confirms each removal through the binding API', async () => {
    const { stale, groupId } = await mountGroupWithBindings()
    const button = (id: string) => document.querySelector<HTMLButtonElement>(`[data-test="remove-stale-${id}"]`)
    expect(mocks.invokeCapgoApi).toHaveBeenCalledWith(`private/groups/${groupId}/stale-bindings`, { method: 'GET' })
    expect(button('app')?.closest('[data-test="groups-table"]')).toBeTruthy()
    expect(document.querySelector('[data-test="refresh-table"]')?.getAttribute('data-sync-url')).toBe('false')
    expect(button('valid')).toBeNull()
    mocks.onDialogDismiss.mockResolvedValueOnce(true)
    button('app')!.click()
    await settle()
    expect(mocks.invokeCapgoApi).toHaveBeenCalledTimes(1)
    mocks.invokeCapgoApi.mockRejectedValueOnce(new Error('Recheck failed'))
    button('app')!.click()
    await settle()
    expect(mocks.invokeCapgoApi).toHaveBeenCalledTimes(2)
    expect(mocks.invokeCapgoApi).toHaveBeenLastCalledWith(`private/groups/${groupId}/stale-bindings`, { method: 'GET' })
    for (const id of stale) {
      expect(document.body.textContent).toContain(`${id} reader`)
      button(id)!.click()
      await settle()
      expect(mocks.invokeCapgoApi).toHaveBeenLastCalledWith(`private/role_bindings/${id}/stale`, { method: 'DELETE' })
      expect(button(id)).toBeNull()
    }
    expect(document.body.textContent).not.toContain(messages['stale-group-roles'])
  })

  it.each([
    ['42501', 'This group has a role binding whose scope no longer exists in this organization. Remove the role on the group page before adding members.'],
    ['42501', 'Cannot assign a role whose permissions exceed your own'],
    ['42501', 'new row violates row-level security policy for table "group_members"', messages['error-adding-member']],
    ['23505', 'Unexpected database detail', messages['error-adding-member']],
  ])('shows only containment denials when adding members (%s, %s)', async (code, message, expected = message) => {
    mocks.rpc.mockResolvedValue({ data: [{ user_id: 'user-2', email: 'member@example.com' }], error: null })
    mocks.from.mockImplementation((table: string) => makeChain(async ({ op }) => {
      if (table === 'groups')
        return { data: { id: route.params.id, org_id: 'org-1', name: 'Group' }, error: null }
      if (table === 'group_members' && op === 'upsert')
        return { data: null, error: { code, message } }
      return { data: [], error: null }
    }))

    document.body.innerHTML = '<div id="app"></div><div id="dialog-v2-content"></div>'
    app = createApp(GroupDetailPage)
    app.use(createI18n({ legacy: false, locale: 'en', messages: { en: messages } }))
    app.component('Spinner', Spinner)
    app.component('RouterLink', defineComponent({ props: ['to'], template: '<a><slot /></a>' }))
    app.mount('#app')
    await settle()
    const membersTab = [...document.querySelectorAll('button')].find(button => button.textContent?.trim() === messages.members)
    membersTab!.click()
    await settle()
    document.querySelector<HTMLButtonElement>('[data-test="add-member"]')!.click()
    const [dialog] = mocks.openDialog.mock.calls.at(-1)!
    dialogState.dialogOptions = dialog
    dialogState.showDialog = true
    await settle()
    document.querySelector<HTMLInputElement>('#dialog-v2-content input[type="checkbox"]')!.click()
    expect(await dialog.buttons.find((button: { role: string }) => button.role === 'primary').handler()).toBe(false)
    expect(mocks.toastError).toHaveBeenCalledExactlyOnceWith(expected)
  })

  it('fetches group before org-scoped queries using explicit group.org_id and drops stale loads in Groups.[id].vue', async () => {
    const groupAId = '11111111-1111-1111-1111-111111111111'
    const groupBId = '22222222-2222-2222-2222-222222222222'
    route.params = { id: groupAId }
    currentOrganization.value = { gid: 'org-current' }

    let resolveMembers!: (result: unknown) => void
    mocks.rpc.mockReturnValueOnce(new Promise((resolve) => {
      resolveMembers = resolve
    }))

    const events: string[] = []
    let resolveGroupA!: (value: { data: unknown, error: unknown }) => void

    mocks.from.mockImplementation((table: string) => makeChain(async ({ filters }) => {
      if (table === 'groups' && filters.id === groupAId) {
        events.push('groups:A')
        return await new Promise((resolve) => {
          resolveGroupA = resolve
        })
      }
      if (table === 'groups' && filters.id === groupBId) {
        events.push('groups:B')
        return {
          data: { id: groupBId, org_id: 'org-from-group-b', name: 'Group B', description: null, created_at: '2026-06-01T00:00:00Z' },
          error: null,
        }
      }
      if (table === 'role_bindings') {
        events.push(`role_bindings:${String(filters.org_id)}:${String(filters.principal_id)}`)
        return { data: [], error: null }
      }
      if (table === 'apps') {
        events.push(`apps:${String(filters.owner_org)}`)
        return { data: [], error: null }
      }
      if (table === 'roles')
        return { data: [], error: null }
      if (table === 'group_members') {
        events.push(`member-ids:${String(filters.group_id)}`)
        return { data: [{ user_id: 'user-b' }], error: null }
      }
      return { data: [], error: null }
    }))

    document.body.innerHTML = '<div id="app"></div>'
    app = createApp(GroupDetailPage)
    app.use(createI18n({ legacy: false, locale: 'en', messages: { en: messages } }))
    app.component('Spinner', Spinner)
    app.component('RouterLink', defineComponent({ props: ['to'], template: '<a><slot /></a>' }))
    app.mount('#app')
    await nextTick()

    // Switch to Group B while Group A is still awaiting groups query.
    route.params = { id: groupBId }
    await settle()

    // Group IDs can arrive first, but their emails need the organization directory.
    expect(events).toContain(`member-ids:${groupBId}`)
    resolveMembers({ data: [{ user_id: 'user-b', email: 'b@example.com' }], error: null })
    await settle()

    // Group B's org-scoped queries must run AFTER groups:B and use group B's org_id.
    expect(events.indexOf('groups:B')).toBeGreaterThan(-1)
    expect(events).toContain(`role_bindings:org-from-group-b:${groupBId}`)
    expect(events).toContain('apps:org-from-group-b')
    expect(events.indexOf(`role_bindings:org-from-group-b:${groupBId}`)).toBeGreaterThan(events.indexOf('groups:B'))
    expect(mocks.fetchSsoManagedAccess).toHaveBeenCalledWith('org-from-group-b')
    expect(mocks.setGroupName).toHaveBeenCalledWith(groupBId, 'Group B')
    expect(document.body.textContent).toContain('Group B')

    const membersTab = [...document.querySelectorAll('button')].find(button => button.textContent?.trim() === messages.members)
    membersTab!.click()
    await settle()
    expect(document.body.textContent).toContain('b@example.com')

    // Late Group A resolution must be dropped.
    resolveGroupA({
      data: { id: groupAId, org_id: 'org-from-group-a', name: 'Stale Group A', description: null, created_at: '2026-06-01T00:00:00Z' },
      error: null,
    })
    await settle()
    expect(document.body.textContent).toContain('Group B')
    expect(document.body.textContent).not.toContain('Stale Group A')
    expect(mocks.setGroupName).not.toHaveBeenCalledWith(groupAId, 'Stale Group A')
  })

  it.each([false, true])('waits for the new group bindings after membership fails (binding error: %s)', async (bindingError) => {
    const nextId = '22222222-2222-2222-2222-222222222222'
    let membershipReads = 0
    let resolveBindings!: (value: { data: unknown, error: unknown }) => void
    mocks.from.mockImplementation((table: string) => makeChain(async ({ filters }) => {
      if (table === 'groups')
        return { data: { id: filters.id, org_id: 'org-1', name: filters.id === nextId ? 'Next' : 'First' }, error: null }
      if (table === 'group_members' && filters.group_id === nextId) {
        if (++membershipReads === 1)
          return { data: null, error: new Error('Membership unavailable') }
        return { data: [{ user_id: 'recovered-member' }], error: null }
      }
      if (table === 'role_bindings') {
        if (filters.principal_id === nextId) {
          return await new Promise((resolve) => {
            resolveBindings = resolve
          })
        }
        return { data: [{ principal_id: filters.principal_id, principal_type: 'group', scope_type: 'org', roles: { name: 'org_admin' } }], error: null }
      }
      return { data: [], error: null }
    }))

    document.body.innerHTML = '<div id="app"></div>'
    app = createApp(GroupDetailPage)
    app.use(createI18n({ legacy: false, locale: 'en', messages: { en: messages } }))
    app.component('Spinner', Spinner)
    app.component('RouterLink', defineComponent({ props: ['to'], template: '<a><slot /></a>' }))
    app.mount('#app')
    await settle()
    expect(document.querySelector<HTMLInputElement>('#group-edit-name')?.value).toBe('First')

    route.params = { id: nextId }
    await settle()
    expect(document.querySelector('#group-edit-name')).toBeNull()
    resolveBindings({ data: [], error: bindingError ? new Error('Bindings unavailable') : null })
    await settle()
    expect(mocks.toastError).toHaveBeenCalledWith(messages['error-loading-group-data'])
    if (bindingError) {
      expect(document.querySelector('#group-edit-name')).toBeNull()
    }
    else {
      expect(document.querySelector<HTMLInputElement>('#group-edit-name')?.value).toBe('Next')
      expect(document.querySelector<HTMLInputElement>('input[name="org-role"]:checked')?.value).toBe('')
      const membersTab = [...document.querySelectorAll('button')].find(button => button.textContent?.trim() === messages.members)
      membersTab!.click()
      await settle()
      expect(document.querySelector('[data-test="groups-table"]')).toBeNull()
      const retry = document.querySelector<HTMLButtonElement>('[data-test="group-members-error"] button')
      expect(retry?.textContent?.trim()).toBe(messages.retry)
      retry!.click()
      await settle()
      expect(document.querySelector('[data-test="group-members-error"]')).toBeNull()
      expect(document.body.textContent).toContain('recovered-member')
    }
  })

  it('loads only group organization roles and preserves first-match and missing-role behavior', async () => {
    const groups = ['first', 'missing', 'none'].map(id => ({ id, name: id }))
    const bindings = [
      { principal_id: 'first', roles: { name: 'org_member' } },
      { principal_id: 'first', roles: { name: 'org_admin' } },
      { principal_id: 'missing', roles: null },
      { principal_id: 'missing', roles: { name: 'org_admin' } },
    ]
    const readBindings = vi.fn()
    mocks.from.mockImplementation((table: string) => makeChain(async ({ filters }) => {
      if (table === 'role_bindings') {
        readBindings(filters)
        return { data: bindings, error: null }
      }
      return { data: groups, error: null }
    }))
    document.body.innerHTML = '<div id="app"></div>'
    app = createApp(GroupsRbacManager, { orgId: 'org-1', canManage: false })
    app.use(createI18n({ legacy: false, locale: 'en', messages: { en: messages } }))
    app.mount('#app')
    await settle()

    expect(mocks.from).toHaveBeenCalledTimes(2)
    expect(readBindings).toHaveBeenCalledWith({ org_id: 'org-1', principal_type: 'group', scope_type: 'org' })
    expect([...document.querySelectorAll('[data-group-id]')].map(row => row.getAttribute('data-role-name')))
      .toEqual(['org_member', null, null])
  })

  it('does not mark another group stale when a conflict refresh fails after navigation', async () => {
    const groupAId = '11111111-1111-1111-1111-111111111111'
    const groupBId = '22222222-2222-2222-2222-222222222222'
    route.params = { id: groupAId }
    const roles = [
      { id: 'r-admin', name: 'org_admin', scope_type: 'org', description: 'Admin', priority_rank: 80 },
      { id: 'r-member', name: 'org_member', scope_type: 'org', description: 'Member', priority_rank: 40 },
    ]
    let groupALoads = 0
    let rejectRefresh!: (error: Error) => void
    const groupUpdates: unknown[] = []

    mocks.from.mockImplementation((table: string) => makeChain(async ({ filters, op }) => {
      if (table === 'groups' && op === 'update') {
        groupUpdates.push(filters.id)
        return { data: null, error: null }
      }
      if (table === 'groups')
        return { data: { id: filters.id, org_id: 'org-1', name: filters.id === groupBId ? 'Group B' : 'Group A', description: null, created_at: '2026-06-01T00:00:00Z' }, error: null }
      if (table === 'roles')
        return { data: roles, error: null }
      if (table === 'role_bindings' && op === 'update')
        return { data: [], error: null }
      if (table === 'role_bindings' && filters.principal_id === groupAId && ++groupALoads === 2) {
        return await new Promise((_resolve, reject) => {
          rejectRefresh = reject
        })
      }
      if (table === 'role_bindings') {
        return {
          data: [{ id: `b-${String(filters.principal_id)}`, principal_type: 'group', principal_id: filters.principal_id, scope_type: 'org', app_id: null, role_id: 'r-member', roles: { name: 'org_member' } }],
          error: null,
        }
      }
      return { data: [], error: null }
    }))

    document.body.innerHTML = '<div id="app"></div>'
    app = createApp(GroupDetailPage)
    app.use(createI18n({ legacy: false, locale: 'en', messages: { en: messages } }))
    app.component('Spinner', Spinner)
    app.component('RouterLink', defineComponent({ props: ['to'], template: '<a><slot /></a>' }))
    app.mount('#app')
    await settle()

    const adminRadio = document.querySelector<HTMLInputElement>('input[name="org-role"][value="org_admin"]')!
    adminRadio.checked = true
    adminRadio.dispatchEvent(new Event('change'))
    await nextTick()
    document.querySelector<HTMLButtonElement>('button.d-btn-primary')!.click()
    await settle()

    // Group A's refresh is still in flight when the operator opens group B.
    route.params = { id: groupBId }
    await settle()
    rejectRefresh(new Error('Bindings unavailable'))
    await settle()

    expect(mocks.toastError).not.toHaveBeenCalledWith(messages['group-bindings-refresh-failed'])
    expect(mocks.toastError).not.toHaveBeenCalledWith(messages['group-bindings-changed-refreshed'])

    // Group B is not stale: its Save writes instead of only reloading.
    document.querySelector<HTMLButtonElement>('button.d-btn-primary')!.click()
    await settle()
    expect(groupUpdates).toEqual([groupAId, groupBId])
    expect(mocks.toastSuccess).toHaveBeenCalledWith(messages['group-updated'])
  })

  it('keeps Save as a reload when the refresh after a Groups conflict fails', async () => {
    const groupId = '11111111-1111-1111-1111-111111111111'
    route.params = { id: groupId }
    const roles = [
      { id: 'r-admin', name: 'org_admin', scope_type: 'org', description: 'Admin', priority_rank: 80 },
      { id: 'r-billing', name: 'org_billing_admin', scope_type: 'org', description: 'Billing', priority_rank: 60 },
      { id: 'r-member', name: 'org_member', scope_type: 'org', description: 'Member', priority_rank: 40 },
    ]
    let bindingLoads = 0
    const updates: Record<string, unknown>[] = []

    mocks.from.mockImplementation((table: string) => makeChain(async ({ filters, op }) => {
      if (table === 'groups' && op === 'update')
        return { data: null, error: null }
      if (table === 'groups')
        return { data: { id: groupId, org_id: 'org-1', name: 'Group A', description: null, created_at: '2026-06-01T00:00:00Z' }, error: null }
      if (table === 'roles')
        return { data: roles, error: null }
      if (table === 'role_bindings' && op === 'update') {
        updates.push({ ...filters })
        return { data: [], error: null }
      }
      if (table === 'role_bindings') {
        bindingLoads++
        if (bindingLoads === 2)
          return { data: null, error: new Error('Bindings unavailable') }
        const role = bindingLoads === 1 ? roles[2] : roles[1]
        return {
          data: [{ id: 'b-org', principal_type: 'group', principal_id: groupId, scope_type: 'org', app_id: null, role_id: role.id, roles: { name: role.name } }],
          error: null,
        }
      }
      return { data: [], error: null }
    }))

    document.body.innerHTML = '<div id="app"></div>'
    app = createApp(GroupDetailPage)
    app.use(createI18n({ legacy: false, locale: 'en', messages: { en: messages } }))
    app.component('Spinner', Spinner)
    app.component('RouterLink', defineComponent({ props: ['to'], template: '<a><slot /></a>' }))
    app.mount('#app')
    await settle()

    const checkedRole = () => document.querySelector<HTMLInputElement>('input[name="org-role"]:checked')?.value
    const adminRadio = document.querySelector<HTMLInputElement>('input[name="org-role"][value="org_admin"]')!
    adminRadio.checked = true
    adminRadio.dispatchEvent(new Event('change'))
    await nextTick()
    const saveButton = () => document.querySelector<HTMLButtonElement>('button.d-btn-primary')!
    saveButton().click()
    await settle()

    expect(mocks.toastError).toHaveBeenCalledWith(messages['group-bindings-refresh-failed'])
    expect(checkedRole()).toBe('org_admin')

    // The retry only reloads: no write runs against the stale form.
    saveButton().click()
    await settle()

    expect(updates).toEqual([{ id: 'b-org', role_id: 'r-member' }])
    expect(bindingLoads).toBe(3)
    expect(mocks.toastError).toHaveBeenCalledWith(messages['group-bindings-changed-refreshed'])
    expect(mocks.toastSuccess).not.toHaveBeenCalled()
    expect(checkedRole()).toBe('org_billing_admin')
  })

  it('resets the form to refreshed server bindings when a Groups save hits a conflict', async () => {
    const groupId = '11111111-1111-1111-1111-111111111111'
    route.params = { id: groupId }
    const roles = [
      { id: 'r-admin', name: 'org_admin', scope_type: 'org', description: 'Admin', priority_rank: 80 },
      { id: 'r-billing', name: 'org_billing_admin', scope_type: 'org', description: 'Billing', priority_rank: 60 },
      { id: 'r-member', name: 'org_member', scope_type: 'org', description: 'Member', priority_rank: 40 },
    ]
    let bindingLoads = 0
    const updates: Record<string, unknown>[] = []

    mocks.from.mockImplementation((table: string) => makeChain(async ({ filters, op }) => {
      if (table === 'groups' && op === 'update')
        return { data: null, error: null }
      if (table === 'groups')
        return { data: { id: groupId, org_id: 'org-1', name: 'Group A', description: null, created_at: '2026-06-01T00:00:00Z' }, error: null }
      if (table === 'roles')
        return { data: roles, error: null }
      if (table === 'role_bindings' && op === 'update') {
        updates.push({ ...filters })
        // Another operator changed the binding first: the conditional update matches nothing.
        return { data: [], error: null }
      }
      if (table === 'role_bindings') {
        bindingLoads++
        const role = bindingLoads === 1 ? roles[2] : roles[1]
        return {
          data: [{ id: 'b-org', principal_type: 'group', principal_id: groupId, scope_type: 'org', app_id: null, role_id: role.id, roles: { name: role.name } }],
          error: null,
        }
      }
      return { data: [], error: null }
    }))

    document.body.innerHTML = '<div id="app"></div>'
    app = createApp(GroupDetailPage)
    app.use(createI18n({ legacy: false, locale: 'en', messages: { en: messages } }))
    app.component('Spinner', Spinner)
    app.component('RouterLink', defineComponent({ props: ['to'], template: '<a><slot /></a>' }))
    app.mount('#app')
    await settle()

    const checkedRole = () => document.querySelector<HTMLInputElement>('input[name="org-role"]:checked')?.value
    expect(checkedRole()).toBe('org_member')

    const adminRadio = document.querySelector<HTMLInputElement>('input[name="org-role"][value="org_admin"]')!
    adminRadio.checked = true
    adminRadio.dispatchEvent(new Event('change'))
    await nextTick()
    document.querySelector<HTMLButtonElement>('button.d-btn-primary')!.click()
    await settle()

    expect(updates).toEqual([{ id: 'b-org', role_id: 'r-member' }])
    expect(mocks.toastError).toHaveBeenCalledWith(messages['group-bindings-changed-refreshed'])
    expect(mocks.toastSuccess).not.toHaveBeenCalled()
    expect(bindingLoads).toBe(2)
    expect(checkedRole()).toBe('org_billing_admin')
  })

  it('guards GroupsRbacManager against stale org fetches and concurrent deleteGroup clicks', async () => {
    let resolveOrg1Groups!: (value: { data: unknown, error: unknown }) => void
    mocks.from.mockImplementation((table: string) => makeChain(async ({ filters }) => {
      if (table === 'groups' && filters.org_id === 'org-1') {
        return await new Promise((resolve) => {
          resolveOrg1Groups = resolve
        })
      }
      if (table === 'groups' && filters.org_id === 'org-2') {
        return {
          data: [{ id: 'g-2', org_id: 'org-2', name: 'Org 2 Group', description: null, created_at: '2026-06-01T00:00:00Z', is_system: false }],
          error: null,
        }
      }
      return { data: [], error: null }
    }))

    const orgIdRef = ref('org-1')
    document.body.innerHTML = '<div id="app"></div>'
    app = createApp({
      components: { GroupsRbacManager },
      setup: () => ({ orgId: orgIdRef }),
      template: '<GroupsRbacManager :org-id="orgId" :can-manage="true" />',
    })
    app.use(createI18n({ legacy: false, locale: 'en', messages: { en: messages } }))
    app.mount('#app')
    await nextTick()

    // Switch to org-2 before org-1 completes.
    orgIdRef.value = 'org-2'
    await settle()
    expect(document.body.textContent).toContain('Org 2 Group')

    // Late org-1 response must not overwrite org-2 groups.
    resolveOrg1Groups({
      data: [{ id: 'g-1', org_id: 'org-1', name: 'Stale Org 1 Group', description: null, created_at: '2026-06-01T00:00:00Z', is_system: false }],
      error: null,
    })
    await settle()
    expect(document.body.textContent).toContain('Org 2 Group')
    expect(document.body.textContent).not.toContain('Stale Org 1 Group')

    // Double-clicking delete triggers only one confirmation / DELETE call while in flight.
    let resolveDelete!: (value: unknown) => void
    mocks.invokeCapgoApi.mockImplementationOnce(() => new Promise((resolve) => {
      resolveDelete = resolve
    }))
    const deleteBtn = document.querySelector<HTMLButtonElement>('[data-action="Remove"]')!
    deleteBtn.click()
    deleteBtn.click()
    await settle()

    expect(mocks.openDialog).toHaveBeenCalledTimes(1)
    expect(mocks.invokeCapgoApi).toHaveBeenCalledTimes(1)

    resolveDelete({ error: null })
    await settle()

    // Switching to org-3 whose query fails immediately clears org-2 rows instead of leaving stale groups visible.
    mocks.from.mockImplementation((table: string) => makeChain(async () => {
      if (table === 'role_bindings')
        return { data: null, error: new Error('org-3 bindings failed') }
      return { data: [], error: null }
    }))
    orgIdRef.value = 'org-3'
    await settle()
    expect(document.body.textContent).not.toContain('Org 2 Group')
    expect(mocks.toastError).toHaveBeenCalledWith(messages['error-fetching-groups'])
  })

  it('fetches organizations when currentOrganization is missing in new mode, clears loading on error, and blocks double submit on createGroup and saveGroup', async () => {
    route.params = { id: 'new' }
    currentOrganization.value = null
    mocks.dedupFetchOrganizations.mockImplementationOnce(async () => {
      currentOrganization.value = { gid: 'org-1' }
    })
    mocks.from.mockImplementation((table: string) => makeChain(async ({ op }) => {
      if (table === 'roles')
        return { data: null, error: new Error('roles failed') }
      if (table === 'groups' && op === 'insert')
        return { data: { id: '33333333-3333-3333-3333-333333333333', org_id: 'org-1', name: 'New Group', description: null, created_at: '2026-06-01T00:00:00Z' }, error: null }
      return { data: [], error: null }
    }))

    document.body.innerHTML = '<div id="app"></div>'
    app = createApp(GroupDetailPage)
    app.use(createI18n({ legacy: false, locale: 'en', messages: { en: messages } }))
    app.component('Spinner', Spinner)
    app.component('RouterLink', defineComponent({ props: ['to'], template: '<a><slot /></a>' }))
    app.mount('#app')
    await settle()

    expect(mocks.dedupFetchOrganizations).toHaveBeenCalledTimes(1)
    expect(mocks.awaitInitialLoad).not.toHaveBeenCalled()
    expect(mocks.toastError).toHaveBeenCalledWith(messages['error-loading-group-data'])
    expect(document.querySelector('output.inline-flex')).toBeNull()

    // Now test double submit guard on createGroup.
    let resolveInsert!: (value: { data: unknown, error: unknown }) => void
    let insertCount = 0
    mocks.from.mockImplementation((table: string) => makeChain(async ({ op }) => {
      if (table === 'groups' && op === 'insert') {
        insertCount += 1
        return await new Promise((resolve) => {
          resolveInsert = resolve
        })
      }
      return { data: [], error: null }
    }))

    const nameInput = document.querySelector<HTMLInputElement>('#group-edit-name')!
    nameInput.value = 'QA Team'
    nameInput.dispatchEvent(new Event('input', { bubbles: true }))
    await nextTick()

    const submitBtn = Array.from(document.querySelectorAll<HTMLButtonElement>('button')).find(b => b.textContent?.trim() === messages.create)!
    submitBtn.click()
    submitBtn.click()
    await nextTick()
    expect(insertCount).toBe(1)

    resolveInsert({ data: { id: '33333333-3333-3333-3333-333333333333', org_id: 'org-1', name: 'QA Team', description: null, created_at: '2026-06-01T00:00:00Z' }, error: null })
    await settle()
  })
})
