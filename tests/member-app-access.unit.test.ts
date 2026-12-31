// @vitest-environment happy-dom
import { createPinia, defineStore } from 'pinia'
import { expect, it, vi } from 'vitest'
import { createApp, nextTick, useId } from 'vue'
import { createI18n } from 'vue-i18n'
import messages from '../messages/en.json'
import DataTable from '../src/components/DataTable.vue'
import RoleSelect from '../src/components/forms/RoleSelect.vue'
import Members from '../src/pages/settings/organization/Members.vue'
import { useDialogV2Store } from '../src/stores/dialogv2'

const mocks = vi.hoisted(() => ({ rpc: vi.fn(), from: vi.fn(), api: vi.fn(), error: vi.fn(), success: vi.fn() }))
vi.mock('vue-router', () => ({ useRouter: () => ({}), useRoute: () => ({}) }))
vi.mock('~/services/console', () => ({ useConsole: () => ({ rpc: mocks.rpc, from: mocks.from }) }))
vi.mock('~/services/runtimeConfig', () => ({ getRuntimeConfig: () => ({ captchaKey: '' }) }))
vi.mock('~/services/permissions', () => ({ checkPermissions: async (key: string) => key === 'org.update_user_roles' }))
vi.mock('~/services/capgoApi', () => ({ invokeCapgoApi: mocks.api }))
vi.mock('vue-sonner', () => ({ toast: { error: mocks.error, success: mocks.success } }))
vi.mock('~/services/storage', () => ({ getImmediateImageUrl: () => '' }))
vi.mock('~/stores/main', () => ({ useMainStore: () => ({ user: { id: 'viewer' } }) }))
vi.mock('~/stores/organization', () => ({
  useOrganizationStore: defineStore('member-access-test', {
    state: () => ({ currentOrganization: { gid: 'example' }, currentRole: 'org_super_admin' }),
  }),
  getRbacRoleI18nKey: () => undefined,
  isAdminRole: () => false,
}))

type Outcome = 'ok' | 'refused' | 'answer lost'
interface Binding { id: string, principal_type: string, principal_id: string, scope_type: string, app_id: string, role_name: string }

/** The access dialog on top of a server that keeps one role per member and app, like the API. */
async function withAccessDialog(appCount: number, seed: Record<string, string>, check: (page: Awaited<ReturnType<typeof mountPage>>) => Promise<void>) {
  vi.clearAllMocks()
  vi.useFakeTimers()
  vi.spyOn(console, 'error').mockImplementation(() => {})
  vi.stubGlobal('useRouter', () => ({}))
  vi.stubGlobal('useDisplayStore', () => ({}))
  vi.stubGlobal('useId', useId)
  const page = await mountPage(appCount, seed)
  try {
    await check(page)
  }
  finally {
    page.unmount()
    vi.useRealTimers()
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  }
}

async function mountPage(appCount: number, seed: Record<string, string>) {
  const apps = Array.from({ length: appCount }, (_, i) => ({ id: `app-${i}`, app_id: `com.example.${i}`, name: `App ${i}` }))
  const roles = ['app_reader', 'app_admin'].map(name => ({ id: name, name, scope_type: 'app', description: name, priority_rank: 1 }))
  const toBinding = (user: string, app: string, role: string): Binding => ({ id: `${user}/${app}`, principal_type: 'user', principal_id: user, scope_type: 'app', app_id: app, role_name: role })
  const server = {
    bindings: Object.entries(seed).map(([app, role]) => toBinding('first', app, role)),
    outcome: (_app: string): Outcome => 'ok',
    readsFail: false,
    /** Delays of the next reads, in order; 10 ms once used up. */
    readDelays: [] as number[],
    writes: [] as string[],
    active: 0,
    maxActive: 0,
  }

  mocks.rpc.mockResolvedValue({ data: ['first', 'second'].map(user => ({ user_id: user, email: `${user}@example.com`, role_name: 'org_member' })) })
  mocks.from.mockImplementation((table: string) => {
    const query: any = { select: () => query, eq: () => query, order: () => query, then: (done: any) => Promise.resolve({ data: table === 'apps' ? apps : roles }).then(done) }
    return query
  })
  mocks.api.mockImplementation(async (path: string, options: any = {}) => {
    if (!path.startsWith('private/role_bindings'))
      return { data: { users: {} } }
    if (options.method === 'GET') {
      await new Promise(resolve => setTimeout(resolve, server.readDelays.shift() ?? 10))
      return server.readsFail ? { error: new Error('offline') } : { data: server.bindings }
    }
    const [user, app] = options.method === 'PATCH' ? path.split('/').slice(-2) : [options.body.principal_id, options.body.app_id]
    server.writes.push(`${options.method} ${app}`)
    server.active += 1
    server.maxActive = Math.max(server.maxActive, server.active)
    const outcome = server.outcome(app)
    // Later requests answer first, so nothing may rely on the order of the answers.
    await new Promise(resolve => setTimeout(resolve, 100 - server.writes.length % 5 * 10))
    server.active -= 1
    if (outcome === 'refused')
      return { error: new Error('refused') }
    const exists = server.bindings.some(row => row.principal_id === user && row.app_id === app)
    if (exists !== (options.method === 'PATCH'))
      return { error: new Error('conflict') }
    server.bindings = [...server.bindings.filter(row => row.id !== `${user}/${app}`), toBinding(user, app, options.body.role_name)]
    return outcome === 'answer lost' ? { error: new Error('answer lost') } : { data: {} }
  })

  const app = createApp(Members)
  app.use(createPinia())
  app.use(createI18n({ legacy: false, locale: 'en', messages: { en: messages } }))
  app.component('DataTable', DataTable)
  app.component('RoleSelect', RoleSelect)
  const host = document.createElement('div')
  const content = document.createElement('div')
  content.id = 'dialog-v2-content'
  document.body.appendChild(content)
  app.mount(host)
  await vi.advanceTimersByTimeAsync(2100)
  const dialog = useDialogV2Store()
  const saveButton = () => dialog.dialogOptions.buttons!.find(button => button.id === 'app-access-save')!

  return {
    server,
    saved: (user = 'first') => Object.fromEntries(server.bindings.filter(row => row.principal_id === user).map(row => [row.app_id, row.role_name])),
    labels: () => Object.fromEntries([...content.querySelectorAll('label')].flatMap((label) => {
      const input = label.querySelector<HTMLInputElement>('input[name="app-access-app"]')
      const role = label.querySelector('.text-primary')?.textContent?.trim()
      return input && role && role !== messages['app-access-none'] ? [[input.value, role.replaceAll(' ', '_')]] : []
    })),
    open: async (row = 1) => {
      host.querySelector<HTMLButtonElement>(`tbody tr:nth-child(${row}) [aria-label="Access control"]`)!.click()
      await vi.advanceTimersByTimeAsync(50)
    },
    close: async () => {
      dialog.closeDialog()
      await vi.advanceTimersByTimeAsync(1)
    },
    select: async (role: string) => {
      for (const input of content.querySelectorAll<HTMLInputElement>('input[name="app-access-app"]:not(:checked)')) {
        input.click()
        await nextTick()
      }
      const select = content.querySelector('select')!
      select.value = role
      select.dispatchEvent(new Event('change', { bubbles: true }))
      await vi.advanceTimersByTimeAsync(1)
    },
    canSave: () => !saveButton().disabled,
    click: () => void dialog.closeDialog(saveButton()),
    unmount: () => {
      app.unmount()
      content.remove()
    },
  }
}

const every = (count: number, role: string) => Object.fromEntries(Array.from({ length: count }, (_, i) => [`app-${i}`, role]))
const settle = (ms = 10_000) => vi.advanceTimersByTimeAsync(ms)

it.each([1, 10, 300])('gives the chosen role on %i apps, five requests at a time', async (count) => {
  await withAccessDialog(count, {}, async ({ server, saved, labels, open, select, click }) => {
    await open()
    await select('app_reader')
    click()
    await settle()
    expect(saved()).toEqual(every(count, 'app_reader'))
    expect(labels()).toEqual(saved())
    expect(server.writes).toHaveLength(count)
    expect(server.maxActive).toBe(Math.min(count, 5))
    expect(mocks.success).toHaveBeenCalledExactlyOnceWith(messages['role-assigned'])
    expect(mocks.error).not.toHaveBeenCalled()
  })
})

it('adds missing roles, changes different ones and leaves equal ones alone', async () => {
  await withAccessDialog(8, { 'app-0': 'app_admin', 'app-3': 'app_reader', 'app-6': 'app_admin' }, async ({ server, saved, open, select, click }) => {
    await open()
    await select('app_reader')
    click()
    await settle()
    expect(saved()).toEqual(every(8, 'app_reader'))
    expect(server.writes).toEqual(['PATCH app-0', 'POST app-1', 'POST app-2', 'POST app-4', 'POST app-5', 'PATCH app-6', 'POST app-7'])
    expect(mocks.success).toHaveBeenCalledExactlyOnceWith(messages['permission-changed'])
  })
})

it.each([
  ['a refused write in the middle', 'app-7', 'refused'],
  ['a lost answer in the middle', 'app-7', 'answer lost'],
  ['a refused last write', 'app-11', 'refused'],
] as const)('after %s, shows one error and the saved access, and a retry finishes the rest', async (_name, failing, outcome) => {
  await withAccessDialog(12, { 'app-1': 'app_admin' }, async ({ server, saved, labels, open, select, click, canSave }) => {
    await open()
    await select('app_reader')
    server.outcome = app => app === failing ? outcome : 'ok'
    click()
    await settle()
    expect(mocks.error).toHaveBeenCalledOnce()
    expect(mocks.success).not.toHaveBeenCalled()
    expect(labels()).toEqual(saved())
    const missing = 12 - Object.keys(saved()).length
    expect(missing).toBeGreaterThan(0)
    expect(server.active).toBe(0)
    expect(canSave()).toBe(true)

    server.outcome = () => 'ok'
    server.writes.length = 0
    click()
    await settle()
    expect(saved()).toEqual(every(12, 'app_reader'))
    expect(labels()).toEqual(saved())
    expect(server.writes).toHaveLength(missing)
    expect(mocks.error).toHaveBeenCalledOnce()
    expect(mocks.success).toHaveBeenCalledOnce()
  })
})

it('stops after the failing group when the permission is lost, and saves nothing more', async () => {
  await withAccessDialog(20, {}, async ({ server, saved, open, select, click }) => {
    await open()
    await select('app_reader')
    server.outcome = () => server.writes.length > 5 ? 'refused' : 'ok'
    click()
    await settle()
    expect(saved()).toEqual(every(5, 'app_reader'))
    expect(server.writes).toHaveLength(10)
    expect(mocks.error).toHaveBeenCalledOnce()
  })
})

it('reads the saved access again before a retry when it could not be read after the failure', async () => {
  await withAccessDialog(10, {}, async ({ server, saved, open, select, click }) => {
    await open()
    await select('app_reader')
    server.outcome = app => app === 'app-6' ? 'answer lost' : 'ok'
    server.readsFail = true
    click()
    await settle()
    expect(mocks.error).toHaveBeenCalledOnce()

    server.outcome = () => 'ok'
    server.readsFail = false
    server.writes.length = 0
    click()
    await settle()
    // The first ten were all saved, one of them without an answer: nothing is sent twice.
    expect(server.writes).toEqual([])
    expect(saved()).toEqual(every(10, 'app_reader'))
    expect(mocks.error).toHaveBeenCalledOnce()
  })
})

it('saves once on a double click', async () => {
  await withAccessDialog(10, {}, async ({ server, open, select, click, canSave }) => {
    await open()
    await select('app_reader')
    click()
    click()
    await vi.advanceTimersByTimeAsync(20)
    expect(canSave()).toBe(false)
    click()
    await settle()
    expect(server.writes).toHaveLength(10)
    expect(mocks.success).toHaveBeenCalledOnce()
  })
})

it.each(['ok', 'refused'] as const)('never shows the access of a member whose dialog was closed while saving (%s)', async (outcome) => {
  await withAccessDialog(10, {}, async ({ server, saved, labels, open, close, select, click }) => {
    await open()
    await select('app_reader')
    server.outcome = app => app === 'app-7' ? outcome : 'ok'
    click()
    await vi.advanceTimersByTimeAsync(20)
    await close()
    await open(2)
    await settle()
    expect(Object.keys(saved())).toHaveLength(outcome === 'ok' ? 10 : 9)
    expect(labels()).toEqual({})

    server.outcome = () => 'ok'
    await select('app_admin')
    click()
    await settle()
    expect(saved('second')).toEqual(every(10, 'app_admin'))
    expect(Object.values(saved())).not.toContain('app_admin')
  })
})

it('never uses the access of another member opened while a retry reads the saved access', async () => {
  await withAccessDialog(3, {}, async ({ server, saved, open, close, select, click }) => {
    server.bindings = ['app-0', 'app-1'].map((app, i) => ({ id: `second/${app}`, principal_type: 'user', principal_id: 'second', scope_type: 'app', app_id: app, role_name: ['app_admin', 'app_reader'][i]! }))
    await open()
    await select('app_reader')
    server.outcome = () => 'refused'
    server.readsFail = true
    click()
    await settle()

    server.outcome = () => 'ok'
    server.readsFail = false
    server.readDelays = [500]
    server.writes.length = 0
    click()
    await vi.advanceTimersByTimeAsync(20)
    await close()
    await open(2)
    await settle()
    expect(server.writes).toEqual(['POST app-0', 'POST app-1', 'POST app-2'])
    expect(saved()).toEqual(every(3, 'app_reader'))
    expect(saved('second')).toEqual({ 'app-0': 'app_admin', 'app-1': 'app_reader' })
  })
})
