// @vitest-environment happy-dom
import type { App } from 'vue'
import type { ConsoleQueryRequest, QueryCatalog } from '../backend/functions/_backend/private/console_query_sql'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createApp, defineComponent, h } from 'vue'
import { createI18n } from 'vue-i18n'
import { toast } from 'vue-sonner'
import { compileConsoleQuery } from '../backend/functions/_backend/private/console_query_sql'
import messages from '../messages/en.json'
import BundleTable from '../src/components/tables/BundleTable.vue'
import { fetchLinkedChannelsForVersions } from '../src/services/bundleLinkedChannels'
import { createConsoleClient } from '../src/services/consoleClient'

const appId = 'com.example.test'
const bundles = [20, 10].map(id => ({ app_id: appId, id, name: String(id) }))
const shared = { id: 1, name: 'shared', version: 10, rollout_version: 20, version_info: { name: 'v1' }, rollout_version_info: { name: 'v2' } }
const stable = { ...shared, id: 2, name: 'stable', version: 20, rollout_version: null, rollout_version_info: null }
const both = { ...shared, id: 3, name: 'both', version: 20 }
const fetchMock = vi.fn()
const { checkPermissionsBatch, openDialog } = vi.hoisted(() => ({ checkPermissionsBatch: vi.fn(), openDialog: vi.fn() }))
vi.mock('~/services/console', () => ({ useConsole: () => createConsoleClient({ persistSession: false }) }))
vi.mock('~/services/permissions', () => ({ checkPermissions: async () => true, checkPermissionsBatch }))
vi.mock('~/stores/dialogv2', () => ({ useDialogV2Store: () => ({ openDialog, onDialogDismiss: async () => false }) }))
vi.mock('vue-router', () => ({ useRouter: () => ({}) }))
vi.mock('vue-sonner', () => ({ toast: { error: vi.fn(), success: vi.fn() } }))

function response(data: unknown[], count = data.length) {
  return Response.json({ data, count, status: 200, error: null })
}

function requests(): ConsoleQueryRequest[] {
  return fetchMock.mock.calls.map(([, options]) => JSON.parse(options.body))
}

let app: App | undefined
beforeEach(() => {
  vi.useFakeTimers()
  vi.mocked(toast.error).mockClear()
  vi.stubEnv('VITE_API_HOST', 'https://api.example.test')
  vi.stubGlobal('fetch', fetchMock.mockReset())
  openDialog.mockReset().mockImplementation(dialog => dialog.buttons.find((button: { text: string }) => [messages.normal, messages['unlink-channels']].includes(button.text))?.handler())
  checkPermissionsBatch.mockReset().mockResolvedValue([true, true])
})
afterEach(() => {
  app?.unmount()
  app = undefined
  vi.useRealTimers()
  vi.unstubAllEnvs()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('bulk channel discovery', () => {
  it('compiles one app-scoped read for a full page and preserves bundle order, stable first and overlapping links', async () => {
    const page = [...bundles, ...Array.from({ length: 8 }, (_, id) => ({ id: id + 1, app_id: appId }))]
    fetchMock.mockResolvedValueOnce(response([shared, stable, both]))
    const groups = await fetchLinkedChannelsForVersions(appId, page)
    expect(groups).toEqual([
      [
        { ...stable, stable_linked: true },
        { ...both, stable_linked: true, rollout_linked: true },
        { ...shared, rollout_linked: true },
      ],
      [{ ...shared, stable_linked: true }],
      ...Array.from({ length: 8 }, () => []),
    ])
    expect(fetchMock).toHaveBeenCalledOnce()
    const catalog: QueryCatalog = {
      columns: new Map([
        ['channels', ['id', 'app_id', 'name', 'version', 'rollout_version'].map(name => ({ name, udt: ['app_id', 'name'].includes(name) ? 'text' : 'int8' }))],
        ['app_versions', [{ name: 'id', udt: 'int8' }, { name: 'name', udt: 'text' }]],
      ]),
      foreignKeys: ['version', 'rollout_version'].map(sourceColumn => ({
        name: `channels_${sourceColumn}_fkey`,
        sourceTable: 'channels',
        sourceColumn,
        targetTable: 'app_versions',
        targetColumn: 'id',
        unique: false,
      })),
      functions: [],
    }
    const query = compileConsoleQuery(catalog, requests()[0])
    const ids = page.map(bundle => String(bundle.id))
    expect(query.values).toEqual([appId, ids, ids])
    expect(query.count).toBe(true)
    expect(query.text).toContain('t."app_id" = $1::text AND (t."version" = ANY($2::bigint[]) OR t."rollout_version" = ANY($3::bigint[]))')
    expect(query.text).toContain('LIMIT 1000')
  })

  it('skips empty selections and rejects mixed apps and nonnumeric or unsafe IDs before querying', async () => {
    expect(await fetchLinkedChannelsForVersions(appId, [])).toEqual([])
    for (const id of ['10', '1),id.gt.0', null, undefined, 1.5, Number.NaN, Number.MAX_SAFE_INTEGER + 1])
      await expect(fetchLinkedChannelsForVersions(appId, [{ app_id: appId, id: id as number }])).rejects.toThrow()
    await expect(fetchLinkedChannelsForVersions(appId, [...bundles, { id: 1, app_id: 'other' }])).rejects.toThrow()
    expect(fetchMock).not.toHaveBeenCalled()
  })

  const firstPage = Array.from({ length: 1000 }, (_, i) => ({ ...stable, id: i + 1 }))
  it('does not request another page when the exact total equals the cap', async () => {
    fetchMock.mockResolvedValueOnce(response(firstPage))
    expect((await fetchLinkedChannelsForVersions(appId, bundles))[0]).toHaveLength(1000)
    expect(fetchMock).toHaveBeenCalledOnce()
  })

  it('reads past the cap and rejects repeated rows, changed totals and failed pages', async () => {
    const last = { ...shared, id: 1001 }
    fetchMock.mockResolvedValueOnce(response(firstPage, 1001)).mockResolvedValueOnce(response([last], 1001))
    const [first, second] = await fetchLinkedChannelsForVersions(appId, bundles)
    expect(first).toHaveLength(1001)
    expect(second).toEqual([{ ...last, stable_linked: true }])
    expect(requests()[1].operations).toContainEqual({ method: 'range', args: [1000, 1999] })
    for (const partial of [response([shared], 1001), response([], 1000), new Response(null, { status: 403 })]) {
      fetchMock.mockResolvedValueOnce(response(firstPage, 1001)).mockResolvedValueOnce(partial)
      await expect(fetchLinkedChannelsForVersions(appId, bundles)).rejects.toThrow()
    }
  })

  it('uses the existing read retry on disconnect and accepts a verified zero', async () => {
    fetchMock.mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce(response([]))
    const result = fetchLinkedChannelsForVersions(appId, bundles)
    await vi.advanceTimersByTimeAsync(300)
    expect(await result).toEqual([[], []])
    expect(requests()).toHaveLength(2)
    expect(requests()[0]).toEqual(requests()[1])
  })
})

let clearSelection: () => void
async function mountTable() {
  const host = document.createElement('div')
  fetchMock.mockImplementation(async (_url, init) => response(JSON.parse(init.body).name === 'app_versions' ? bundles : []))
  app = createApp(() => h(BundleTable, { appId }))
  app.component('DataTable', defineComponent({
    emits: { 'select-row': (_selected: boolean[]) => true, 'mass-delete': () => true },
    props: { elementList: { type: Array, required: true } },
    setup(props, { emit }) {
      clearSelection = () => emit('select-row', [])
      return () => h('button', { onClick() {
        emit('select-row', [true, true])
        emit('mass-delete')
      } }, props.elementList.length)
    },
  }))
  app.use(createI18n({ legacy: false, locale: 'en', messages: { en: messages } }))
  app.mount(host)
  await vi.advanceTimersByTimeAsync(1)
  expect(host.textContent).toBe('2')
  fetchMock.mockReset()
  return async () => {
    host.querySelector('button')!.click()
    await vi.advanceTimersByTimeAsync(1000)
  }
}

describe('BundleTable mass delete', () => {
  it.each([
    ['missing rows', { data: null, count: 0 }],
    ['missing count', { data: [] }],
    ['missing version info', { data: [{ ...shared, version_info: undefined }], count: 1 }],
    ['missing rollout ID', { data: [{ ...shared, rollout_version: undefined }], count: 1 }],
    ['partial rows', { data: [shared], count: 2 }],
    ['invalid link', { data: [{ ...shared, version: '10' }], count: 1 }],
    ['unrelated row', { data: [{ ...shared, version: 1, rollout_version: null }], count: 1 }],
    ['denied read', { data: [], count: 0, error: { code: '42501', message: 'denied' } }],
  ])('stops before permission checks and mutations on %s', async (_label, payload) => {
    const run = await mountTable()
    vi.spyOn(console, 'error').mockImplementation(() => {})
    fetchMock.mockResolvedValueOnce(Response.json({ status: 200, ...payload }))
    await run()
    expect(requests().map(q => q.name)).toEqual(['channels'])
    expect(checkPermissionsBatch).not.toHaveBeenCalled()
    expect(toast.error).toHaveBeenCalledWith(messages['error-checking-channels'])
  })

  it('stops after the read retry budget is exhausted', async () => {
    const run = await mountTable()
    vi.spyOn(console, 'error').mockImplementation(() => {})
    fetchMock.mockRejectedValue(new Error('offline'))
    await run()
    expect(requests().map(q => q.name)).toEqual(['channels', 'channels', 'channels'])
    expect(checkPermissionsBatch).not.toHaveBeenCalled()
    expect(toast.error).toHaveBeenCalledExactlyOnceWith(messages['error-checking-channels'])
  })

  it('ignores a failed channel read for a selection that has since changed', async () => {
    const run = await mountTable()
    vi.spyOn(console, 'error').mockImplementation(() => {})
    fetchMock.mockImplementationOnce(async () => {
      clearSelection()
      return new Response(null, { status: 403 })
    })
    await run()
    expect(requests().map(q => q.name)).toEqual(['channels'])
    expect(toast.error).not.toHaveBeenCalled()
  })

  it('reports the completed unlink without deleting bundles when the selection changes during the write', async () => {
    const run = await mountTable()
    fetchMock.mockResolvedValueOnce(response([shared])).mockImplementation(async () => {
      clearSelection()
      return response([{ id: shared.id }])
    })
    await run()
    expect(requests().map(q => q.name)).toEqual(['channels', 'channels', 'channels'])
    expect(requests().slice(1).map(q => q.operations[0].method)).toEqual(['update', 'update'])
    expect(toast.error).toHaveBeenCalledExactlyOnceWith(messages['cannot-delete-bundles'], {
      description: messages['channels-unlinked-successfully'],
    })
  })

  it('checks both references and stops on a failed permission check', async () => {
    const run = await mountTable()
    fetchMock.mockResolvedValueOnce(response([shared]))
    checkPermissionsBatch.mockRejectedValueOnce(new Error('denied'))
    await run()
    expect(checkPermissionsBatch).toHaveBeenCalledWith([1, 1].map(channelId => ({ permissions: 'channel.promote_bundle', scope: { appId, channelId } })))
    expect(requests().map(q => q.name)).toEqual(['channels'])
    expect(openDialog).toHaveBeenCalledTimes(2)
  })

  it('stops if the selection changes while checking permissions', async () => {
    const run = await mountTable()
    fetchMock.mockResolvedValueOnce(response([shared]))
    checkPermissionsBatch.mockImplementationOnce(async () => {
      clearSelection()
      return [true, true]
    })
    await run()
    expect(checkPermissionsBatch).toHaveBeenCalledOnce()
    expect(requests().map(q => q.name)).toEqual(['channels'])
    expect(openDialog).toHaveBeenCalledTimes(2)
  })

  it('continues without an unlink prompt when there are no links', async () => {
    const run = await mountTable()
    fetchMock.mockResolvedValueOnce(response([])).mockImplementation(async () => response([{ id: 1 }]))
    await run()
    expect(checkPermissionsBatch).not.toHaveBeenCalled()
    expect(openDialog).toHaveBeenCalledTimes(2)
    expect(requests().filter(q => q.operations.some(op => op.method === 'update')).map(q => q.name)).toEqual(['app_versions'])
  })

  it('stops without writes when unlinking is cancelled', async () => {
    const run = await mountTable()
    fetchMock.mockResolvedValueOnce(response([shared]))
    openDialog.mockImplementation(dialog => dialog.buttons.find((button: { text: string }) => button.text === messages.normal)?.handler())
    await run()
    expect(openDialog).toHaveBeenCalledTimes(3)
    expect(requests().map(q => q.name)).toEqual(['channels'])
  })

  it('preserves both dialog entries and both unlink fields before soft deletion', async () => {
    const run = await mountTable()
    fetchMock.mockResolvedValueOnce(response([shared])).mockImplementation(async () => response([{ id: 1 }]))
    await run()
    expect(openDialog.mock.calls[2][0].description).toContain('shared (v1, v2), shared (v1, v2)')
    const writes = requests().filter(q => q.operations.some(op => op.method === 'update'))
    expect(writes.map(q => q.name)).toEqual(['channels', 'channels', 'app_versions'])
    for (const query of writes.slice(0, 2))
      expect(query.operations[0].args[0]).toMatchObject({ version: null, rollout_version: null, rollout_enabled: false })
    expect(writes[2].operations).toContainEqual({ method: 'in', args: ['id', [20, 10]] })
  })
})
