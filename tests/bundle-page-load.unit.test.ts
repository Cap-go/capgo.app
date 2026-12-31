// @vitest-environment happy-dom
import type { App } from 'vue'
import { createPinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createApp, defineComponent, h, nextTick, reactive } from 'vue'
import { createI18n } from 'vue-i18n'
import messages from '../messages/en.json'

const APP_ID = 'com.example.app'

const routeState = reactive({ path: '', params: {} as Record<string, string> })

interface Answer { data: unknown, error: unknown }
interface PendingRead { table: string, filters: Record<string, unknown>, answer: (data: unknown, error?: unknown) => void }

const reads: PendingRead[] = []
const mocks = vi.hoisted(() => ({
  checkPermissionsBatch: vi.fn(),
  checkPermissions: vi.fn(async () => true),
  toastSuccess: vi.fn(),
  toastError: vi.fn(),
  confirmChannelChange: vi.fn(async () => ({ confirmed: true })),
}))

// Every read stays pending until the test answers it, so each test picks the order of the answers.
function query(table: string) {
  const filters: Record<string, unknown> = {}
  let write = false
  let execution: Promise<Answer> | undefined
  const builder: Record<string, unknown> = {
    then(onOk: (value: Answer) => unknown, onError: (reason: unknown) => unknown) {
      execution ??= write
        ? Promise.resolve({ data: null, error: null })
        : new Promise<Answer>((resolve) => {
          reads.push({ table, filters, answer: (data, error = null) => resolve({ data, error }) })
        })
      return execution.then(onOk, onError)
    },
  }
  for (const method of ['select', 'order', 'single', 'throwOnError'])
    builder[method] = () => builder
  builder.update = () => {
    write = true
    return builder
  }
  builder.eq = (column: string, value: unknown) => {
    filters[column] = value
    return builder
  }
  return builder
}

vi.mock('vue-router', () => ({ useRoute: () => routeState, useRouter: () => ({ push: vi.fn() }) }))
vi.mock('vue-sonner', () => ({ toast: { success: mocks.toastSuccess, error: mocks.toastError, info: vi.fn() } }))
vi.mock('~/services/console', () => ({ useConsole: () => ({ from: query }) }))
vi.mock('~/services/permissions', () => ({
  checkPermissions: mocks.checkPermissions,
  checkPermissionsBatch: mocks.checkPermissionsBatch,
}))
vi.mock('~/composables/useChannelChangeConfirm', () => ({ confirmChannelChange: mocks.confirmChannelChange }))
vi.mock('~/services/channelRollback', () => ({
  readChannelRollbackContext: async () => ({ versionId: 1, versionName: '1.0.0', rolloutTargetName: null }),
}))
vi.mock('~/services/channelImpact', () => ({ invalidateChannelImpact: vi.fn() }))
vi.mock('~/stores/main', () => ({ useMainStore: () => ({ user: { id: 'user-1' }, auth: { id: 'user-1' } }) }))
vi.mock('~/utils/navigationLink', () => ({ handleNavigationClick: vi.fn(), resolveRouterHref: (_router: unknown, to: string) => to }))
vi.mock('~/components/changelog/ChangelogUpdateBadge.vue', () => ({ default: { render: () => null } }))

const { default: BundlePage } = await import('../src/pages/app/[app].bundle.[bundle].vue')
const { useDisplayStore } = await import('../src/stores/display')

let mounted: { app: App, container: HTMLElement } | undefined
const vueErrors: unknown[] = []

function openBundle(bundle: string) {
  routeState.path = `/app/${APP_ID}/bundle/${bundle}`
  routeState.params = { app: APP_ID, bundle }
}

function mountPage(bundle: string) {
  openBundle(bundle)
  const container = document.createElement('div')
  document.body.appendChild(container)
  const app = createApp(BundlePage)
  const pinia = createPinia()
  app.config.errorHandler = error => vueErrors.push(error)
  app.use(pinia)
  app.use(createI18n({ legacy: false, locale: 'en', messages: { en: messages } }))
  app.component('PageLoader', defineComponent({ setup: () => () => h('div', { 'data-test': 'page-loader' }) }))
  app.component('InfoRow', defineComponent({ props: ['label'], setup: (props, { slots }) => () => h('div', { 'data-row': props.label }, slots.default?.()) }))
  app.mount(container)
  mounted = { app, container }
  return { app, container, display: useDisplayStore(pinia) }
}

async function settle() {
  await new Promise(resolve => setTimeout(resolve, 0))
  await nextTick()
}

/** Takes the oldest unanswered read of a table (for one bundle, when given). */
function take(table: string, bundle?: number) {
  const index = reads.findIndex(read => read.table === table && (bundle === undefined || read.filters.id === bundle))
  if (index < 0)
    throw new Error(`no pending ${table} read`)
  return reads.splice(index, 1)[0]!
}

function bundleRow(id: number) {
  return { id, app_id: APP_ID, name: `${id}.0.0`, manifest_count: 0, r2_path: `orgs/x/${id}`, session_key: null, checksum: null, native_packages: [] }
}

function channelRow(id: number, version: number, name = `channel-${id}`) {
  return { id, name, app_id: APP_ID, version, disable_auto_update: 'major' }
}

const loading = (container: HTMLElement) => !!container.querySelector('[data-test="page-loader"]')
const notFound = (container: HTMLElement) => container.textContent!.includes(messages['bundle-not-found'])
const summary = (container: HTMLElement) => container.querySelector('[data-test="bundle-summary"]')?.textContent ?? ''
const zipSize = (container: HTMLElement) => container.querySelector(`[data-row="${messages['zip-bundle']}"]`)?.textContent ?? ''

beforeEach(() => {
  vi.clearAllMocks()
  mocks.checkPermissionsBatch.mockImplementation(async (requests: unknown[]) => requests.map(() => true))
  vi.spyOn(console, 'error').mockImplementation(() => {})
  reads.length = 0
  vueErrors.length = 0
})

afterEach(() => {
  mounted?.app.unmount()
  mounted?.container.remove()
  mounted = undefined
  vi.restoreAllMocks()
  expect(vueErrors).toEqual([])
})

describe('bundle page load', () => {
  it('asks for the version, its size and the channels together, once each', async () => {
    const { container } = mountPage('1')
    await settle()
    expect(reads.map(read => read.table).sort()).toEqual(['app_versions', 'app_versions_meta', 'channels'])
    expect(reads.find(read => read.table === 'app_versions')!.filters).toEqual({ app_id: APP_ID, id: 1 })
    expect(reads.find(read => read.table === 'app_versions_meta')!.filters).toEqual({ id: 1 })
    expect(reads.find(read => read.table === 'channels')!.filters).toEqual({ app_id: APP_ID })

    take('app_versions').answer(bundleRow(1))
    take('app_versions_meta').answer({ id: 1, size: 2048 })
    await settle()
    expect(loading(container)).toBe(true)
    take('channels').answer([channelRow(10, 1, 'production'), channelRow(11, 2, 'beta')])
    await settle()

    expect(loading(container)).toBe(false)
    expect(summary(container)).toContain('production')
    expect(summary(container)).not.toContain('beta')
    expect(zipSize(container)).toContain('2')
    expect(reads).toEqual([])
    expect(mocks.checkPermissionsBatch.mock.calls).toEqual([[
      [10, 11].map(channelId => ({ permissions: 'channel.promote_bundle', scope: { appId: APP_ID, channelId } })),
    ]])
  })

  it('keeps the loader until the channel permissions are known, whatever arrives first', async () => {
    let allow!: (allowed: boolean[]) => void
    mocks.checkPermissionsBatch.mockImplementation(() => new Promise<boolean[]>((resolve) => {
      allow = resolve
    }))
    const { container } = mountPage('1')
    await settle()
    take('channels').answer([channelRow(10, 1)])
    await settle()
    take('app_versions_meta').answer(null)
    take('app_versions').answer(bundleRow(1))
    await settle()
    expect(loading(container)).toBe(true)
    allow([true])
    await settle()
    expect(loading(container)).toBe(false)
  })

  it('shows not found without waiting for the channels', async () => {
    const { container, display } = mountPage('404')
    await settle()
    take('app_versions').answer(null, { code: 'PGRST116' })
    take('app_versions_meta').answer(null, { code: 'PGRST116' })
    await settle()
    expect(loading(container)).toBe(false)
    expect(notFound(container)).toBe(true)
    expect(display.NavTitle).toBe(messages.bundle)
    // The channels answer later, or fail: nothing changes.
    take('channels').answer(null, { message: 'timeout' })
    await settle()
    expect(notFound(container)).toBe(true)
  })

  it.each(['not-a-number', '0'])('sends no request for the invalid id %s', async (bundle) => {
    const { container } = mountPage(bundle)
    await settle()
    expect(reads).toEqual([])
    expect(notFound(container)).toBe(true)
  })

  it('ignores the late answers of a bundle the user already left', async () => {
    const { container, display } = mountPage('1')
    await settle()
    const late = [take('app_versions', 1), take('app_versions_meta', 1), take('channels')]
    openBundle('2')
    await settle()
    // Bundle 1 answers while bundle 2 is still loading: the loader stays.
    late[0]!.answer(bundleRow(1))
    late[1]!.answer({ id: 1, size: 5 * 1024 * 1024 })
    await settle()
    expect(loading(container)).toBe(true)
    expect(display.NavTitle).toBe('')

    take('app_versions', 2).answer(bundleRow(2))
    take('app_versions_meta', 2).answer(null)
    take('channels').answer([channelRow(10, 2, 'production')])
    await settle()
    expect(display.NavTitle).toBe('2.0.0')
    expect(summary(container)).toContain('production')

    late[2]!.answer([channelRow(10, 1, 'outdated')])
    await settle()
    expect(display.NavTitle).toBe('2.0.0')
    expect(summary(container)).toContain('production')
    expect(zipSize(container)).toContain(messages['metadata-not-found'])
  })

  it('does not rename the next page when the answer comes after leaving', async () => {
    const { app, display } = mountPage('1')
    await settle()
    app.unmount()
    display.NavTitle = 'Next page'
    display.defaultBack = '/apps'
    take('app_versions').answer(bundleRow(1))
    take('app_versions_meta').answer(null)
    take('channels').answer([])
    await settle()
    expect(display.NavTitle).toBe('Next page')
    expect(display.defaultBack).toBe('/apps')
    mounted = undefined
  })

  it('does not keep the previous bundle or its size on screen', async () => {
    const { container } = mountPage('1')
    await settle()
    take('app_versions').answer(bundleRow(1))
    take('app_versions_meta').answer({ id: 1, size: 5 * 1024 * 1024 })
    take('channels').answer([])
    await settle()
    expect(zipSize(container)).not.toContain(messages['metadata-not-found'])

    openBundle('2')
    await settle()
    take('app_versions').answer(bundleRow(2))
    take('app_versions_meta').answer(null)
    take('channels').answer([])
    await settle()
    expect(zipSize(container)).toContain(messages['metadata-not-found'])

    openBundle('404')
    await settle()
    take('app_versions').answer(null, { code: 'PGRST116' })
    take('app_versions_meta').answer(null)
    await settle()
    expect(notFound(container)).toBe(true)
  })

  it('still shows the bundle when the size or the channels fail', async () => {
    const { container } = mountPage('1')
    await settle()
    take('app_versions').answer(bundleRow(1))
    take('app_versions_meta').answer(null, { message: 'timeout' })
    take('channels').answer(null, { message: 'timeout' })
    await settle()
    expect(loading(container)).toBe(false)
    expect(summary(container)).toContain(messages['bundle-summary-not-live'])
    expect(zipSize(container)).toContain(messages['metadata-not-found'])
    expect(mocks.checkPermissionsBatch).not.toHaveBeenCalled()
  })

  it('reloads only the channels after an edit, without the loader', async () => {
    const { container } = mountPage('1')
    await settle()
    take('app_versions').answer(bundleRow(1))
    take('app_versions_meta').answer(null)
    take('channels').answer([channelRow(10, 1, 'production')])
    await settle()

    const page = Reflect.get(mounted!.app._instance!, 'setupState') as { unlinkChannelBundle: (channel: unknown) => Promise<void> }
    const edit = page.unlinkChannelBundle(channelRow(10, 1, 'production'))
    await settle()
    expect(reads.map(read => [read.table, read.filters])).toEqual([['channels', { app_id: APP_ID }]])
    expect(loading(container)).toBe(false)
    take('channels').answer([channelRow(10, 7, 'production')])
    await edit
    await settle()
    expect(mocks.toastSuccess).toHaveBeenCalledWith(messages['channels-unlinked-successfully'])
    expect(summary(container)).toContain(messages['bundle-summary-not-live'])
    expect(reads).toEqual([])
  })
})
