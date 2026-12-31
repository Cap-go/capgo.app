// @vitest-environment happy-dom

import type { App } from 'vue'
import { createPinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createApp, defineComponent, h, nextTick, ref } from 'vue'
import { createI18n } from 'vue-i18n'
import en from '../messages/en.json'
import DataTable from '../src/components/DataTable.vue'
import ChannelTable from '../src/components/tables/ChannelTable.vue'
import { useDialogV2Store } from '../src/stores/dialogv2'

const state = vi.hoisted(() => ({
  rows: [] as any[],
  countChannels: vi.fn(),
  ranges: [] as number[],
  failed: false,
  canCreate: true,
  createPermissions: {} as Record<string, Promise<boolean>>,
  inserts: [] as any[],
  delayedApp: '',
  delayedResponse: null as Promise<unknown> | null,
  permissionChecks: [] as Array<{ permission: string, scope: { appId?: string, channelId?: number } }>,
}))

vi.mock('vue-router', () => ({ useRouter: () => ({ push: vi.fn() }) }))
vi.mock('vue-sonner', () => ({ toast: { error: vi.fn(), success: vi.fn() } }))
vi.mock('~/stores/main', () => ({ useMainStore: () => ({ user: { id: 'preview-user' } }) }))
vi.mock('~/stores/organization', async () => {
  const { defineStore } = await import('pinia')
  const { ref } = await import('vue')
  return { useOrganizationStore: defineStore('channel-test-org', () => ({ currentOrganization: ref({ gid: 'preview-org' }) })) }
})
vi.mock('~/services/permissions', () => {
  const checkPermissions = async (permission: string, scope: { appId?: string, channelId?: number }) => {
    state.permissionChecks.push({ permission, scope })
    return permission === 'app.create_channel' ? state.createPermissions[scope.appId!] ?? state.canCreate : true
  }
  return {
    checkPermissions,
    checkPermissionsBatch: async (requests: Array<{ permissions: string, scope: { appId?: string, channelId?: number } }>) =>
      Promise.all(requests.map(request => checkPermissions(request.permissions, request.scope))),
  }
})
vi.mock('~/components/dashboard/ChannelIntroduction.vue', async () => {
  const { defineComponent, h } = await import('vue')
  return { default: defineComponent({
    props: ['canCreate'],
    emits: ['create'],
    setup: (props, { emit }) => () => h('section', { 'data-test': 'channel-introduction' }, [
      props.canCreate ? h('button', { 'data-test': 'create-channel', 'onClick': () => emit('create') }, 'Create') : null,
    ]),
  }) }
})
vi.mock('~/components/dashboard/AiAgentTaskCard.vue', async () => {
  const { defineComponent, h } = await import('vue')
  return { default: defineComponent({
    emits: ['copied'],
    setup: (_, { emit }) => () => h('button', { 'data-test': 'copy-prompt', 'onClick': () => emit('copied') }),
  }) }
})
vi.mock('~/services/console', () => ({
  useConsole: () => ({
    from(table: string) {
      let appId = ''
      let search = ''
      let start = 0
      let insert: any[] | undefined
      const query: any = {
        select: (_fields: string, options?: { head?: boolean }) => options?.head
          ? { eq: (_column: string, id: string) => state.countChannels(id) }
          : query,
        eq: (column: string, value: string) => { if (column === 'app_id') appId = value; return query },
        order: () => query,
        range: (from: number) => { state.ranges.push(from); start = from; return query },
        like: (_column: string, value: string) => { search = value.slice(1, -1); return query },
        insert: (rows: any[]) => { insert = rows; return query },
        maybeSingle: async () => ({ data: { default_upload_channel: null } }),
        then(resolve: (value: unknown) => unknown, reject: (reason: unknown) => unknown) {
          if (table === 'channels' && appId === state.delayedApp && state.delayedResponse)
            return state.delayedResponse.then(resolve, reject)
          if (insert) {
            state.inserts.push(...insert)
            state.rows.push(...insert.map((row, index) => ({ ...row, id: index + 1 })))
          }
          const rows = state.rows.filter(row => !search || row.name.includes(search))
          return Promise.resolve(table === 'channels'
            ? { data: state.failed ? null : rows.slice(start, start + 10), count: state.failed ? null : rows.length }
            : { data: [] }).then(resolve, reject)
        },
      }
      return query
    },
  }),
}))

let app: App | undefined
let container: HTMLElement
let tableEmit: (event: string, value?: unknown) => void
let dialog: ReturnType<typeof useDialogV2Store>
let currentAppId = ref('')

async function settle() {
  for (let i = 0; i < 12; i++)
    await nextTick()
}

async function mountTable(appId = 'com.example.channels', realTable = false) {
  container = document.createElement('div')
  document.body.appendChild(container)
  const target = document.createElement('div')
  target.id = 'dialog-v2-content'
  document.body.appendChild(target)
  const pinia = createPinia()
  currentAppId = ref(appId)
  app = createApp({ setup: () => () => h(ChannelTable, { appId: currentAppId.value }) })
  app.use(pinia)
  app.use(createI18n({ legacy: false, locale: 'en', messages: { en } }))
  app.component('DataTable', realTable ? DataTable : defineComponent({
    props: ['isLoading', 'elementList', 'showAdd'],
    emits: ['update:search', 'add'],
    setup(props, { emit }) {
      tableEmit = emit
      return () => h('div', { 'data-test': 'channel-table', 'data-loading': props.isLoading, 'data-show-add': props.showAdd }, props.elementList.map((row: any) => row.name).join(', '))
    },
  }))
  app.mount(container)
  dialog = useDialogV2Store(pinia)
  await settle()
}

beforeEach(() => {
  state.rows = []
  state.countChannels.mockReset().mockResolvedValue({ count: 0 })
  state.ranges = []
  state.inserts = []
  state.failed = false
  state.canCreate = true
  state.createPermissions = {}
  state.delayedApp = ''
  state.delayedResponse = null
  state.permissionChecks = []
})
afterEach(() => {
  app?.unmount()
  window.history.replaceState({}, '', '/')
  vi.useRealTimers()
  document.body.innerHTML = ''
})

async function copyPrompt() {
  container.querySelector<HTMLButtonElement>('[data-test="create-channel"]')!.click()
  await settle()
  document.querySelector<HTMLButtonElement>('[data-test="copy-prompt"]')!.click()
  await settle()
  expect(dialog.showDialog).toBe(false)
}

describe('Channel creation prompt polling', () => {
  beforeEach(async () => {
    vi.useFakeTimers()
    await mountTable()
  })

  it('keeps one five-second poll budget when the first baseline finishes last', async () => {
    const first = Promise.withResolvers<{ count: number }>()
    state.countChannels.mockReturnValueOnce(first.promise)
    await copyPrompt()
    await copyPrompt()
    first.resolve({ count: 0 })
    await settle()
    await vi.advanceTimersByTimeAsync(4999)
    expect(state.countChannels).toHaveBeenCalledTimes(2)
    await vi.advanceTimersByTimeAsync(1)
    expect(state.countChannels).toHaveBeenCalledTimes(3)
    await vi.advanceTimersByTimeAsync(610000)
    expect(state.countChannels).toHaveBeenCalledTimes(122)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('ignores a slow poll after another copy and refreshes only for the new watch', async () => {
    await copyPrompt()
    const old = Promise.withResolvers<{ count: number }>()
    state.countChannels.mockReturnValueOnce(old.promise)
    await vi.advanceTimersByTimeAsync(15000)
    expect(state.countChannels).toHaveBeenCalledTimes(2)
    await copyPrompt()
    old.resolve({ count: 1 })
    await settle()
    expect(state.ranges).toEqual([0])
    state.countChannels.mockResolvedValue({ count: 1 })
    await vi.advanceTimersByTimeAsync(10000)
    expect(state.ranges).toEqual([0, 0])
    expect(state.countChannels).toHaveBeenCalledTimes(4)
  })

  it('does not let a queued expiry callback stop the next interval', async () => {
    const intervals = vi.spyOn(globalThis, 'setInterval')
    await copyPrompt()
    const expire = intervals.mock.calls.at(-1)![0] as () => void
    intervals.mockRestore()
    await vi.advanceTimersByTimeAsync(600000)
    await copyPrompt()
    expire()
    await vi.advanceTimersByTimeAsync(5000)
    expect(state.countChannels).toHaveBeenCalledTimes(123)
  })

  it('counts hidden ticks against the budget and retries a failed poll', async () => {
    await copyPrompt()
    const visibility = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden')
    await vi.advanceTimersByTimeAsync(590000)
    visibility.mockRestore()
    expect(state.countChannels).toHaveBeenCalledTimes(1)
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    state.countChannels.mockResolvedValueOnce({ error: new Error('offline') })
    await vi.advanceTimersByTimeAsync(20000)
    expect(warn).toHaveBeenCalledOnce()
    warn.mockRestore()
    expect(state.countChannels).toHaveBeenCalledTimes(3)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('invalidates pending counts even when navigating away and back', async () => {
    const first = Promise.withResolvers<{ count: number }>()
    state.countChannels.mockReturnValueOnce(first.promise)
    await copyPrompt()
    currentAppId.value = 'com.example.next'
    await settle()
    currentAppId.value = 'com.example.channels'
    await settle()
    first.resolve({ count: 0 })
    await settle()
    await vi.advanceTimersByTimeAsync(5000)
    expect(state.countChannels).toHaveBeenCalledTimes(1)
  })

  it('clears polling on unmount despite a dropped request and a late baseline', async () => {
    const first = Promise.withResolvers<{ count: number }>()
    state.countChannels.mockReturnValueOnce(first.promise)
    await copyPrompt()
    await copyPrompt()
    state.countChannels.mockReturnValueOnce(new Promise(() => {}))
    await vi.advanceTimersByTimeAsync(10000)
    app!.unmount()
    app = undefined
    first.resolve({ count: 0 })
    await settle()
    expect(vi.getTimerCount()).toBe(0)
    expect(state.countChannels).toHaveBeenCalledTimes(3)
  })
})

describe('Channels page empty state', () => {
  it('restores URL controls immediately and reads once per page, sort, reload and debounced search', async () => {
    vi.useFakeTimers()
    window.history.replaceState({}, '', '/?page=2&search=beta&sort_name=asc')
    state.rows = [{ id: 20, name: 'production' }, ...Array.from({ length: 11 }, (_, i) => ({ id: i + 1, name: `beta-${i}` }))]
    await mountTable(undefined, true)
    expect(container.textContent).toContain('beta-10')
    expect(container.textContent).not.toContain('beta-9')
    await vi.advanceTimersByTimeAsync(2100)
    expect(state.ranges).toEqual([10])
    const button = (label: string) => Array.from(container.querySelectorAll('button')).find(b => b.textContent.trim() === label)!
    button('Previous').click()
    await settle()
    expect(container.textContent).toContain('beta-9')
    container.querySelector<HTMLElement>('thead th')!.click()
    await settle()
    button('Next').click()
    await settle()
    button('Reload').click()
    await vi.advanceTimersByTimeAsync(2100)
    expect(state.ranges).toEqual([10, 0, 0, 10, 0])
    const input = container.querySelector<HTMLInputElement>('input')!
    input.value = 'prod'
    input.dispatchEvent(new Event('input', { bubbles: true }))
    await vi.advanceTimersByTimeAsync(500)
    expect(state.ranges).toHaveLength(5)
    await vi.advanceTimersByTimeAsync(1600)
    expect(state.ranges).toHaveLength(6)
    expect(container.textContent).toContain('production')
  })

  it('only requests the corrected page once for an out-of-range URL', async () => {
    vi.useFakeTimers()
    window.history.replaceState({}, '', '/?page=3')
    state.rows = [{ id: 1, name: 'production' }]
    await mountTable(undefined, true)
    await vi.advanceTimersByTimeAsync(2100)
    expect(state.ranges).toEqual([20, 0])
    expect(container.textContent).toContain('production')
  })

  it('shows the introduction after an empty read without automatically opening creation or writing data', async () => {
    await mountTable()
    expect(container.querySelector('[data-test="channel-introduction"]')).not.toBeNull()
    expect(dialog.showDialog).toBe(false)
    expect(state.inserts).toEqual([])
  })

  it('keeps the regular table when channels exist', async () => {
    state.rows = [{ id: 1, name: 'production' }]
    await mountTable()
    expect(container.querySelector('[data-test="channel-introduction"]')).toBeNull()
    expect(container.textContent).toContain('production')
  })

  it('checks delete access with both the requested app and each returned channel', async () => {
    state.rows = [{ id: 17, name: 'production' }, { id: 23, name: 'beta' }]
    await mountTable()
    expect(state.permissionChecks.filter(check => check.permission === 'channel.delete')).toEqual([
      { permission: 'channel.delete', scope: { appId: 'com.example.channels', channelId: 17 } },
      { permission: 'channel.delete', scope: { appId: 'com.example.channels', channelId: 23 } },
    ])
  })

  it('does not mistake an empty search result for an app without channels', async () => {
    state.rows = [{ id: 1, name: 'production' }]
    await mountTable()
    tableEmit('update:search', 'missing')
    await nextTick()
    await settle()
    expect(container.querySelector('[data-test="channel-introduction"]')).toBeNull()
    expect(dialog.showDialog).toBe(false)
  })

  it('does not treat a failed read as an empty app and ends the loading state', async () => {
    state.failed = true
    await mountTable()
    expect(container.querySelector('[data-test="channel-introduction"]')).toBeNull()
    expect(container.querySelector('[data-test="channel-table"]')?.getAttribute('data-loading')).toBe('false')
    expect(dialog.showDialog).toBe(false)
  })

  it('keeps a filtered zero count from showing the introduction before clearing search reloads', async () => {
    state.rows = [{ id: 1, name: 'production' }]
    await mountTable()
    tableEmit('update:search', 'missing')
    await nextTick()
    await settle()
    tableEmit('update:search', '')
    await settle()
    expect(container.querySelector('[data-test="channel-introduction"]')).toBeNull()
    await settle()
    expect(container.textContent).toContain('production')
  })

  it('ignores an obsolete empty response after switching to a populated app', async () => {
    let finishOldRequest!: (response: unknown) => void
    state.delayedApp = 'com.example.empty'
    state.delayedResponse = new Promise(resolve => finishOldRequest = resolve)
    await mountTable(state.delayedApp)
    state.rows = [{ id: 1, name: 'production' }]
    currentAppId.value = 'com.example.populated'
    await settle()
    expect(container.textContent).toContain('production')
    finishOldRequest({ data: [], count: 0 })
    await settle()
    expect(container.querySelector('[data-test="channel-introduction"]')).toBeNull()
    expect(container.textContent).toContain('production')
    expect(container.querySelector('[data-test="channel-table"]')?.getAttribute('data-loading')).toBe('false')
  })

  it('lets readers view the introduction without offering channel creation', async () => {
    state.canCreate = false
    await mountTable()
    expect(container.querySelector('[data-test="channel-introduction"]')).not.toBeNull()
    expect(container.querySelector('[data-test="create-channel"]')).toBeNull()
    expect(dialog.showDialog).toBe(false)
  })

  it.each([false, true])('hides creation while the current app permission is pending (populated: %s)', async (populated) => {
    if (populated)
      state.rows = [{ id: 1, name: 'production' }]
    await mountTable()
    let finishPermission!: (allowed: boolean) => void
    state.createPermissions['com.example.next'] = new Promise(resolve => finishPermission = resolve)
    currentAppId.value = 'com.example.next'
    await settle()
    expect(container.querySelector('[data-test="create-channel"]')).toBeNull()
    expect(container.querySelector('[data-test="channel-table"]')?.getAttribute('data-show-add')).toBe('false')
    tableEmit('add')
    await settle()
    expect(dialog.showDialog).toBe(false)
    finishPermission(true)
    await settle()
    expect(container.querySelector('[data-test="channel-table"]')?.getAttribute('data-show-add')).toBe('true')
  })

  it.each([false, true])('denies creation after the current app permission rejects (populated: %s)', async (populated) => {
    if (populated)
      state.rows = [{ id: 1, name: 'production' }]
    await mountTable()
    let rejectPermission!: (error: Error) => void
    state.createPermissions['com.example.next'] = new Promise((_resolve, reject) => rejectPermission = reject)
    currentAppId.value = 'com.example.next'
    await settle()
    rejectPermission(new Error('permission lookup unavailable'))
    await settle()
    expect(container.querySelector('[data-test="create-channel"]')).toBeNull()
    expect(container.querySelector('[data-test="channel-table"]')?.getAttribute('data-show-add')).toBe('false')
    tableEmit('add')
    await settle()
    expect(dialog.showDialog).toBe(false)
    expect(state.inserts).toEqual([])
  })

  it('ignores an obsolete allow result after a new app denies creation', async () => {
    let finishOldPermission!: (allowed: boolean) => void
    state.createPermissions['com.example.channels'] = new Promise(resolve => finishOldPermission = resolve)
    await mountTable()
    state.canCreate = false
    currentAppId.value = 'com.example.next'
    await settle()
    finishOldPermission(true)
    await settle()
    expect(container.querySelector('[data-test="create-channel"]')).toBeNull()
    expect(container.querySelector('[data-test="channel-table"]')?.getAttribute('data-show-add')).toBe('false')
  })

  it('opens the existing creation dialog only after the explicit action', async () => {
    await mountTable()
    container.querySelector<HTMLButtonElement>('[data-test="create-channel"]')!.click()
    await settle()
    expect(dialog.showDialog).toBe(true)
    expect(dialog.dialogOptions.title).toBe('Create channel')
    expect(state.inserts).toEqual([])
  })

  it('replaces the introduction with the channel table after creating a channel', async () => {
    await mountTable()
    container.querySelector<HTMLButtonElement>('[data-test="create-channel"]')!.click()
    await settle()
    const input = document.querySelector<HTMLInputElement>('#dialog-v2-content input')!
    input.value = 'beta'
    input.dispatchEvent(new Event('input', { bubbles: true }))
    await nextTick()
    await dialog.dialogOptions.buttons!.find(button => button.role === 'primary')!.handler!()
    await settle()
    expect(state.inserts).toHaveLength(1)
    expect(state.inserts[0]).toMatchObject({ name: 'beta', app_id: 'com.example.channels' })
    expect(container.querySelector('[data-test="channel-introduction"]')).toBeNull()
    expect(container.querySelector<HTMLElement>('[data-test="channel-table"]')!.style.display).not.toBe('none')
    expect(container.textContent).toContain('beta')
  })
})
