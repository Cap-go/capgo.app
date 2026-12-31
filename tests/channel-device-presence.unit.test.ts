// @vitest-environment happy-dom
import type { ConsoleQueryRequest } from '../backend/functions/_backend/private/console_query_sql'
import { createPinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createApp, h, nextTick, reactive } from 'vue'
import { createI18n } from 'vue-i18n'
import { toast } from 'vue-sonner'
import { compileConsoleQuery } from '../backend/functions/_backend/private/console_query_sql'
import en from '../messages/en.json'
import Devices from '../src/pages/app/[app].channel.[channel].devices.vue'
import { createConsoleClient } from '../src/services/consoleClient'

const appId = 'com.example.app'
function channelRoute(id: number) {
  return { path: `/app/${appId}/channel/${id}/devices`, params: { app: appId, channel: String(id) } }
}

const route = reactive(channelRoute(10))
vi.mock('vue-router', () => ({ useRoute: () => route, useRouter: () => ({}) }))
vi.mock('vue-sonner', () => ({ toast: { error: vi.fn() } }))
vi.mock('~/stores/organization', () => ({
  useOrganizationStore: () => ({ awaitInitialLoad: async () => {}, getCurrentRoleForApp: async () => null }),
}))
vi.mock('~/services/versions', () => ({ withBuiltinChannelVersion: (row: unknown) => row }))
vi.mock('~/services/console', () => ({ useConsole: () => client, getConsoleApiHost: () => 'https://example.test' }))

const client = createConsoleClient({ persistSession: false })
const query = vi.fn<(request: ConsoleQueryRequest) => Promise<Response>>()
const container = document.createElement('div')
let app: ReturnType<typeof createApp>

beforeEach(() => {
  Object.assign(route, channelRoute(10))
  vi.stubGlobal('fetch', async (_url: string, init: RequestInit) => {
    const request: ConsoleQueryRequest = JSON.parse(String(init.body))
    if (request.name === 'channel_devices')
      return query(request)
    if (request.name === 'apps')
      return Response.json({ data: null, error: null })
    return Response.json({ data: { id: Number(route.params.channel), app_id: appId, name: 'beta', version: { app_id: appId } }, error: null })
  })
  app = createApp(Devices).use(createPinia()).use(createI18n({ legacy: false, locale: 'en', messages: { en } }))
  app.component('PageLoader', () => h('div', 'loading'))
  app.component('DeviceTable', () => h('div', 'device table'))
})

afterEach(() => {
  app.unmount()
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
  vi.clearAllMocks()
})

describe('forced device presence', () => {
  it('uses the ordered channel probe and shows the table without a count', async () => {
    query.mockResolvedValueOnce(Response.json({ data: [{ channel_id: 10 }], count: null, error: null }))
    app.mount(container)
    await vi.waitFor(() => expect(container.textContent).toContain('device table'))

    const compiled = compileConsoleQuery({
      columns: new Map([['channel_devices', [{ name: 'channel_id', udt: 'int8' }, { name: 'app_id', udt: 'varchar' }]]]),
      foreignKeys: [],
      functions: [],
    }, query.mock.calls[0][0])
    expect(compiled.text).toContain('t."channel_id" = ANY($1::bigint[]) AND t."app_id" = $2::varchar ORDER BY t."channel_id" ASC LIMIT 1')
    expect(compiled.values).toEqual([[10], appId])
    expect(compiled.count).toBe(false)
  })

  it('offers retry on failure and shows the empty state only after a successful retry', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    query.mockResolvedValueOnce(new Response(null, { status: 500 }))
      .mockResolvedValueOnce(Response.json({ data: [], error: null }))
    app.mount(container)
    await vi.waitFor(() => expect(container.textContent).toContain(en['error-loading-data']))
    expect(container.textContent).not.toContain(en['forced-devices-not-found'])
    expect(toast.error).toHaveBeenCalledOnce()
    container.querySelector<HTMLButtonElement>('button.d-btn-primary')!.click()
    await vi.waitFor(() => expect(container.textContent).toContain(en['forced-devices-not-found']))
    expect(query).toHaveBeenCalledTimes(2)
  })

  it.each([false, true])('ignores a late response from the previous channel (failed=%s)', async (failed) => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    const slow = Promise.withResolvers<Response>()
    query.mockReturnValueOnce(slow.promise).mockResolvedValueOnce(Response.json({ data: [], error: null }))
    app.mount(container)
    await vi.waitFor(() => expect(query).toHaveBeenCalledOnce())
    Object.assign(route, channelRoute(20))
    await vi.waitFor(() => expect(container.textContent).toContain(en['forced-devices-not-found']))
    slow.resolve(failed ? new Response(null, { status: 500 }) : Response.json({ data: [{ channel_id: 10 }], error: null }))
    await new Promise(resolve => setTimeout(resolve, 0))
    await nextTick()
    expect(container.textContent).toContain(en['forced-devices-not-found'])
    expect(toast.error).not.toHaveBeenCalled()
  })
})
