// @vitest-environment happy-dom
import type { App } from 'vue'
import { createPinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createApp, defineComponent, nextTick, reactive } from 'vue'
import { createI18n } from 'vue-i18n'
import messages from '../messages/en.json'

const mocks = vi.hoisted(() => ({
  from: vi.fn(),
  routerPush: vi.fn(),
  routerReplace: vi.fn().mockResolvedValue(undefined),
  fetchPlugins: vi.fn().mockResolvedValue([]),
  setBundleName: vi.fn(),
}))

const route = reactive<{ path: string, params: Record<string, string>, query: Record<string, string | undefined> }>({
  path: '/app/com.example.app/bundle/10/dependencies',
  params: { app: 'com.example.app', bundle: '10' },
  query: {},
})

vi.mock('vue-router', () => ({
  useRoute: () => route,
  useRouter: () => ({
    push: mocks.routerPush,
    replace: mocks.routerReplace,
  }),
}))

vi.mock('~/services/console', () => ({
  getConsoleApiHost: () => 'https://api.capgo.test',
  useConsole: () => ({
    from: mocks.from,
  }),
}))

vi.mock('~/services/changelog', () => ({
  fetchPlugins: mocks.fetchPlugins,
}))

vi.mock('~/stores/display', () => ({
  useDisplayStore: () => ({
    NavTitle: '',
    defaultBack: '',
    setBundleName: mocks.setBundleName,
  }),
}))

vi.mock('~/components/changelog/PackageChangelogLink.vue', () => ({
  default: defineComponent({ template: '<span />' }),
}))

const BundleCompareSelectStub = defineComponent({
  name: 'BundleCompareSelect',
  props: ['modelValue'],
  emits: ['update:modelValue'],
  template: `
    <div>
      <button type="button" data-test="pick-compare-20" @click="$emit('update:modelValue', { id: 20, name: '2.0.0', created_at: '2026-06-01T00:00:00Z', manifest_count: 2, app_id: 'com.example.app' })">Pick 20</button>
      <button type="button" data-test="clear-compare" @click="$emit('update:modelValue', null)">Clear</button>
    </div>
  `,
})

const DataTableStub = defineComponent({
  name: 'DataTable',
  props: ['elementList', 'isLoading'],
  emits: ['reload', 'reset'],
  template: `
    <div data-test="manifest-table" :data-count="elementList.length" :data-loading="String(isLoading)">
      <button type="button" data-test="table-reload" @click="$emit('reload')">Reload</button>
    </div>
  `,
})

const PageLoaderStub = defineComponent({ template: '<div data-test="page-loader" />' })
const SpinnerStub = defineComponent({ template: '<div data-test="spinner" />' })

const { default: DependenciesPage } = await import('../src/pages/app/[app].bundle.[bundle].dependencies.vue')
const { default: ManifestPage } = await import('../src/pages/app/[app].bundle.[bundle].manifest.vue')

let app: App | undefined

async function settle() {
  for (let i = 0; i < 12; i++) {
    await Promise.resolve()
    await nextTick()
  }
}

function mountPage(component: any) {
  document.body.innerHTML = '<div id="app"></div>'
  app = createApp(component)
  app.use(createPinia())
  app.use(createI18n({ legacy: false, locale: 'en', messages: { en: messages } }))
  app.component('BundleCompareSelect', BundleCompareSelectStub)
  app.component('DataTable', DataTableStub)
  app.component('PageLoader', PageLoaderStub)
  app.component('Spinner', SpinnerStub)
  app.mount('#app')
}

function createQueryChain(resolver: (filters: Record<string, unknown>) => Promise<{ data: unknown, error: unknown }>) {
  const filters: Record<string, unknown> = {}
  const chain: any = {
    select: (cols: string) => {
      filters.select = cols
      return chain
    },
    eq: (col: string, val: unknown) => {
      filters[col] = val
      return chain
    },
    not: () => chain,
    order: () => chain,
    abortSignal: () => chain,
    range: () => resolver(filters),
    single: () => resolver(filters),
    maybeSingle: () => resolver(filters),
  }
  return chain
}

describe('bundle dependencies and manifest compare error handling', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    route.path = '/app/com.example.app/bundle/10/dependencies'
    route.params = { app: 'com.example.app', bundle: '10' }
    route.query = {}
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ totalSize: 1024, knownFiles: 1, unknownFiles: 0, files: [{ file_name: 'a.js', file_hash: 'h1', download_url: null, size: 1024 }] }),
    }))
  })

  afterEach(() => {
    app?.unmount()
    app = undefined
    document.body.innerHTML = ''
    vi.unstubAllGlobals()
  })

  it('shows inline error alert instead of fake incompatibility verdict and does not cache failed baseline loads in dependencies.vue', async () => {
    let baselineCalls = 0
    mocks.from.mockImplementation(() => createQueryChain(async (filters) => {
      if (filters.id === 10) {
        return {
          data: {
            id: 10,
            name: '1.0.0',
            app_id: 'com.example.app',
            native_packages: [{ name: '@capgo/capacitor-updater', version: '8.0.0' }],
          },
          error: null,
        }
      }
      if (filters.id === 20) {
        baselineCalls += 1
        if (baselineCalls === 1)
          return { data: null, error: new Error('baseline db timeout') }
        return {
          data: {
            id: 20,
            native_packages: [{ name: '@capgo/capacitor-updater', version: '8.0.0' }],
          },
          error: null,
        }
      }
      return { data: null, error: null }
    }))

    mountPage(DependenciesPage)
    await settle()

    // Pick baseline 20 -> first fetch fails.
    document.querySelector<HTMLButtonElement>('[data-test="pick-compare-20"]')!.click()
    await settle()

    const alert = document.querySelector('[data-test="dependencies-compare-error"]')
    expect(alert?.getAttribute('role')).toBe('alert')
    expect(document.body.textContent).not.toContain('Incompatible')
    expect(document.body.textContent).not.toContain('We could not find any dependencies')

    // Click Retry -> succeeds because failed fetch was NOT cached.
    document.querySelector<HTMLButtonElement>('[data-test="dependencies-compare-retry"]')!.click()
    await settle()

    expect(baselineCalls).toBe(2)
    expect(document.querySelector('[data-test="dependencies-compare-error"]')).toBeNull()
    expect(document.body.textContent).toContain('Compatible')
  })

  it('drops stale bundle page loads on rapid bundle route switches in dependencies.vue', async () => {
    let resolveBundle10!: (value: { data: unknown, error: unknown }) => void
    mocks.from.mockImplementation(() => createQueryChain(async (filters) => {
      if (filters.id === 10) {
        return await new Promise((resolve) => {
          resolveBundle10 = resolve
        })
      }
      if (filters.id === 11) {
        return {
          data: {
            id: 11,
            name: '1.1.0',
            app_id: 'com.example.app',
            native_packages: [{ name: '@capacitor/core', version: '8.5.0' }],
          },
          error: null,
        }
      }
      return { data: null, error: null }
    }))

    mountPage(DependenciesPage)
    await nextTick()

    route.path = '/app/com.example.app/bundle/11/dependencies'
    route.params = { app: 'com.example.app', bundle: '11' }
    await settle()
    expect(document.body.textContent).toContain('@capacitor/core')

    // Late response for bundle 10 must not overwrite bundle 11.
    resolveBundle10({
      data: {
        id: 10,
        name: '1.0.0',
        app_id: 'com.example.app',
        native_packages: [{ name: '@stale/plugin', version: '1.0.0' }],
      },
      error: null,
    })
    await settle()
    expect(document.body.textContent).toContain('@capacitor/core')
    expect(document.body.textContent).not.toContain('@stale/plugin')
  })

  it('shows inline error alert instead of fake empty manifest or fake 100% diff and refreshes cache on reload in manifest.vue', async () => {
    route.path = '/app/com.example.app/bundle/10/manifest'
    route.params = { app: 'com.example.app', bundle: '10' }

    let manifest10Calls = 0
    let manifest20Calls = 0
    let resolveManifest10Retry!: (value: { data: unknown, error: unknown }) => void

    mocks.from.mockImplementation((table: string) => createQueryChain(async (filters) => {
      if (table === 'app_versions') {
        return { data: { id: 10, name: '1.0.0', app_id: 'com.example.app' }, error: null }
      }
      if (table === 'version_manifest' && filters.app_version_id === 10) {
        manifest10Calls += 1
        if (manifest10Calls === 1)
          return { data: null, error: new Error('manifest query failed') }
        if (manifest10Calls === 2) {
          return await new Promise((resolve) => {
            resolveManifest10Retry = resolve
          })
        }
        return {
          data: [
            { id: 1, file_name: 'index.html', file_hash: 'hash-a', file_size: 100, s3_path: 'a', app_version_id: 10 },
          ],
          error: null,
        }
      }
      if (table === 'version_manifest' && filters.app_version_id === 20) {
        manifest20Calls += 1
        if (manifest20Calls === 1)
          return { data: null, error: new Error('compare query failed') }
        return {
          data: [
            { id: 2, file_name: 'index.html', file_hash: 'hash-a', file_size: 100, s3_path: 'a', app_version_id: 20 },
          ],
          error: null,
        }
      }
      return { data: [], error: null }
    }))

    mountPage(ManifestPage)
    await settle()

    // Initial manifest load failed -> shows error alert, NOT "No delta files".
    const manifestAlert = document.querySelector('[data-test="manifest-load-error"]')
    expect(manifestAlert?.getAttribute('role')).toBe('alert')
    expect(document.body.textContent).not.toContain('No delta files')

    // Clicking Retry shows a pending loading state instead of flashing "No delta files".
    document.querySelector<HTMLButtonElement>('[data-test="manifest-load-retry"]')!.click()
    await nextTick()
    expect(document.querySelector('[data-test="manifest-loading"]')).not.toBeNull()
    expect(document.body.textContent).not.toContain('No delta files')

    resolveManifest10Retry({
      data: [
        { id: 1, file_name: 'index.html', file_hash: 'hash-a', file_size: 100, s3_path: 'a', app_version_id: 10 },
      ],
      error: null,
    })
    await settle()
    expect(document.querySelector('[data-test="manifest-loading"]')).toBeNull()
    expect(document.querySelector('[data-test="manifest-load-error"]')).toBeNull()
    expect(document.querySelector('[data-test="manifest-table"]')?.getAttribute('data-count')).toBe('1')
    expect(document.querySelector('[data-test="manifest-table"]')?.getAttribute('data-loading')).toBe('false')

    // Compare against bundle 20 fails first -> shows inline compare error, NOT fake 100% diff.
    document.querySelector<HTMLButtonElement>('[data-test="pick-compare-20"]')!.click()
    await settle()
    const compareAlert = document.querySelector('[data-test="manifest-compare-error"]')
    expect(compareAlert?.getAttribute('role')).toBe('alert')
    expect(document.querySelector('[data-test="manifest-table"]')).toBeNull()

    // Retry compare succeeds (not cached on error).
    document.querySelector<HTMLButtonElement>('[data-test="manifest-compare-retry"]')!.click()
    await settle()
    expect(manifest20Calls).toBe(2)
    expect(document.querySelector('[data-test="manifest-compare-error"]')).toBeNull()
    expect(document.querySelector('[data-test="manifest-table"]')?.getAttribute('data-count')).toBe('0')

    // Explicit table reload bypasses compareManifestCache and clears tableLoading even on failure.
    document.querySelector<HTMLButtonElement>('[data-test="table-reload"]')!.click()
    await settle()
    expect(manifest20Calls).toBe(3)
    expect(document.querySelector('[data-test="manifest-table"]')?.getAttribute('data-loading')).toBe('false')
  })
})
