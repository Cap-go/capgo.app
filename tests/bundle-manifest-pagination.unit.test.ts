// @vitest-environment happy-dom
import type { App } from 'vue'
import { createPinia } from 'pinia'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createApp, defineComponent, nextTick, reactive } from 'vue'
import { createI18n } from 'vue-i18n'
import messages from '../messages/en.json'
import DataTable from '../src/components/DataTable.vue'

const mocks = vi.hoisted(() => ({
  from: vi.fn(),
  routerPush: vi.fn(),
  routerReplace: vi.fn().mockResolvedValue(undefined),
  setBundleName: vi.fn(),
}))

const route = reactive<{ path: string, params: Record<string, string>, query: Record<string, string | undefined> }>({
  path: '/app/com.example.app/bundle/10/manifest',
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

vi.mock('~/stores/display', () => ({
  useDisplayStore: () => ({
    NavTitle: '',
    defaultBack: '',
    setBundleName: mocks.setBundleName,
  }),
}))

const BundleCompareSelectStub = defineComponent({
  name: 'BundleCompareSelect',
  props: ['modelValue'],
  emits: ['update:modelValue'],
  template: `
    <div>
      <button type="button" data-test="pick-compare-20" @click="$emit('update:modelValue', { id: 20, name: '2.0.0', created_at: '2026-06-01T00:00:00Z', manifest_count: 250, app_id: 'com.example.app' })">Pick 20</button>
      <button type="button" data-test="clear-compare" @click="$emit('update:modelValue', null)">Clear</button>
    </div>
  `,
})

const PageLoaderStub = defineComponent({ template: '<div data-test="page-loader" />' })
const SpinnerStub = defineComponent({ template: '<div data-test="spinner" />' })

const { default: ManifestPage } = await import('../src/pages/app/[app].bundle.[bundle].manifest.vue')

let app: App | undefined

interface MockManifestRow {
  id: number
  file_name: string
  file_hash: string
  file_size: number
  s3_path: string
  app_version_id: number
}

function makeManifest(count: number, versionId: number, options: { changedEvery?: number, prefix?: string } = {}): MockManifestRow[] {
  const { changedEvery = 0, prefix = 'assets/file' } = options
  const rows: MockManifestRow[] = []
  for (let i = 1; i <= count; i++) {
    const padded = String(i).padStart(4, '0')
    const changed = changedEvery > 0 && i % changedEvery === 0
    rows.push({
      id: versionId * 100_000 + i,
      file_name: `${prefix}-${padded}.js`,
      file_hash: `${changed ? 'changed' : 'same'}-${padded}-abcdef123456`,
      file_size: 1000 + i,
      s3_path: `bundles/${versionId}/${prefix}-${padded}.js`,
      app_version_id: versionId,
    })
  }
  return rows
}

function createQueryChain(
  resolver: (filters: Record<string, unknown>, range?: [number, number]) => Promise<{ data: unknown, error: unknown }>,
) {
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
    order: () => chain,
    range: (from: number, to: number) => resolver(filters, [from, to]),
    single: () => resolver(filters),
    maybeSingle: () => resolver(filters),
  }
  return chain
}

async function settle() {
  for (let i = 0; i < 16; i++) {
    await Promise.resolve()
    await nextTick()
  }
}

function mountManifestPage() {
  document.body.innerHTML = '<div id="app"></div>'
  app = createApp(ManifestPage)
  app.use(createPinia())
  app.use(createI18n({ legacy: false, locale: 'en', messages: { en: messages } }))
  app.component('BundleCompareSelect', BundleCompareSelectStub)
  app.component('DataTable', DataTable)
  app.component('PageLoader', PageLoaderStub)
  app.component('Spinner', SpinnerStub)
  app.mount('#app')
}

function getRowFileNames(): string[] {
  return Array.from(document.querySelectorAll('#custom_table tbody tr th'))
    .map(cell => cell.textContent?.trim() ?? '')
}

function getCurrentPageNumber(): number {
  const badge = document.querySelector('nav[aria-label="Table navigation"] [aria-current="page"]')
  return Number(badge?.textContent?.trim() ?? '0')
}

function getNavButtons() {
  const buttons = Array.from(document.querySelectorAll<HTMLButtonElement>('nav[aria-label="Table navigation"] button'))
  return {
    fastBackward: buttons[0],
    prev: buttons[1],
    next: buttons[2],
    fastForward: buttons[3],
  }
}

describe('bundle manifest viewer client-side pagination', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    window.history.replaceState({}, '', '/app/com.example.app/bundle/10/manifest')
    route.path = '/app/com.example.app/bundle/10/manifest'
    route.params = { app: 'com.example.app', bundle: '10' }
    route.query = {}
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ totalSize: 4096, knownFiles: 10, unknownFiles: 0, files: [{ file_name: 'a.js', file_hash: 'h1', download_url: null, size: 4096 }] }),
    }))
  })

  afterEach(() => {
    app?.unmount()
    app = undefined
    document.body.innerHTML = ''
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  it('renders only 100 rows on page 1 for a 5,000-file manifest and navigates across pages', async () => {
    const manifest5k = makeManifest(5000, 10)
    mocks.from.mockImplementation((table: string) => createQueryChain(async (filters, range) => {
      if (table === 'app_versions')
        return { data: { id: 10, name: '2.4.0', app_id: 'com.example.app' }, error: null }
      if (table === 'version_manifest' && filters.app_version_id === 10) {
        const [from, to] = range ?? [0, manifest5k.length - 1]
        return { data: manifest5k.slice(from, to + 1), error: null }
      }
      return { data: [], error: null }
    }))

    mountManifestPage()
    await settle()

    // Page 1 renders 100 rows instead of mounting all 5,000 DOM rows at once.
    const page1Rows = getRowFileNames()
    expect(page1Rows).toHaveLength(100)
    expect(page1Rows[0]).toBe('assets/file-0001.js')
    expect(page1Rows[99]).toBe('assets/file-0100.js')
    expect(getCurrentPageNumber()).toBe(1)

    const navText1 = document.querySelector('nav[aria-label="Table navigation"]')?.textContent ?? ''
    expect(navText1).toContain('1–100')
    expect(navText1).toContain('5000')

    // Next -> page 2 (rows 101..200)
    const buttons = getNavButtons()
    expect(buttons.prev.disabled).toBe(true)
    expect(buttons.next.disabled).toBe(false)
    buttons.next.click()
    await settle()

    const page2Rows = getRowFileNames()
    expect(page2Rows).toHaveLength(100)
    expect(page2Rows[0]).toBe('assets/file-0101.js')
    expect(page2Rows[99]).toBe('assets/file-0200.js')
    expect(getCurrentPageNumber()).toBe(2)

    // Fast forward -> page 50 (rows 4901..5000)
    buttons.fastForward.click()
    await settle()

    const lastPageRows = getRowFileNames()
    expect(lastPageRows).toHaveLength(100)
    expect(lastPageRows[0]).toBe('assets/file-4901.js')
    expect(lastPageRows[99]).toBe('assets/file-5000.js')
    expect(getCurrentPageNumber()).toBe(50)
    expect(buttons.next.disabled).toBe(true)

    // Fast backward -> back to page 1
    buttons.fastBackward.click()
    await settle()
    expect(getCurrentPageNumber()).toBe(1)
    expect(getRowFileNames()[0]).toBe('assets/file-0001.js')
  })

  it('resets currentPage to 1 on sort, search, compare selection, and bundle route switch', async () => {
    vi.useFakeTimers()

    const manifest10: MockManifestRow[] = [
      { id: 1, file_name: 'beta.js', file_hash: 'h-beta', file_size: 100, s3_path: 'p1', app_version_id: 10 },
      { id: 2, file_name: 'alpha.js', file_hash: 'h-alpha', file_size: 200, s3_path: 'p2', app_version_id: 10 },
      ...makeManifest(248, 10, { prefix: 'z/file' }),
    ]
    const manifest20: MockManifestRow[] = [
      { id: 101, file_name: 'beta.js', file_hash: 'h-beta', file_size: 100, s3_path: 'p1', app_version_id: 20 },
      { id: 102, file_name: 'alpha.js', file_hash: 'h-alpha-old', file_size: 200, s3_path: 'p2', app_version_id: 20 },
      ...makeManifest(248, 20, { prefix: 'z/file', changedEvery: 2 }),
    ]
    const manifest11 = makeManifest(130, 11, { prefix: 'other/item' })

    mocks.from.mockImplementation((table: string) => createQueryChain(async (filters, range) => {
      if (table === 'app_versions') {
        const vid = Number(filters.id)
        return { data: { id: vid, name: vid === 11 ? '2.5.0' : '2.4.0', app_id: 'com.example.app' }, error: null }
      }
      if (table === 'version_manifest') {
        const list = filters.app_version_id === 20 ? manifest20 : filters.app_version_id === 11 ? manifest11 : manifest10
        const [from, to] = range ?? [0, list.length - 1]
        return { data: list.slice(from, to + 1), error: null }
      }
      return { data: [], error: null }
    }))

    mountManifestPage()
    await settle()

    // Go to page 3 (50 items: 201..250)
    getNavButtons().fastForward.click()
    await settle()
    expect(getCurrentPageNumber()).toBe(3)
    expect(getRowFileNames()).toHaveLength(50)

    // Clicking "Name" column header sorts ascending and resets to page 1.
    const nameHeader = document.querySelector<HTMLElement>('#custom_table thead th')!
    nameHeader.click()
    await settle()
    expect(getCurrentPageNumber()).toBe(1)
    const sortedRows = getRowFileNames()
    expect(sortedRows).toHaveLength(100)
    expect(sortedRows[0]).toBe('alpha.js')
    expect(sortedRows[1]).toBe('beta.js')

    // Go to page 2, then type into search -> debounced search resets currentPage back to 1.
    getNavButtons().next.click()
    await settle()
    expect(getCurrentPageNumber()).toBe(2)

    const searchInput = document.querySelector<HTMLInputElement>('input[type="text"], input:not([type])')!
    searchInput.value = 'z/file-01'
    searchInput.dispatchEvent(new Event('input', { bubbles: true }))
    await nextTick()
    vi.advanceTimersByTime(1100)
    await settle()

    expect(getCurrentPageNumber()).toBe(1)
    expect(getRowFileNames().every(name => name.includes('z/file-01'))).toBe(true)

    // Clear search and move to page 2, then pick compare version 20 -> resets to page 1 and computes diff accurately.
    searchInput.value = ''
    searchInput.dispatchEvent(new Event('input', { bubbles: true }))
    await nextTick()
    vi.advanceTimersByTime(1100)
    await settle()

    getNavButtons().next.click()
    await settle()
    expect(getCurrentPageNumber()).toBe(2)

    document.querySelector<HTMLButtonElement>('[data-test="pick-compare-20"]')!.click()
    await settle()

    expect(getCurrentPageNumber()).toBe(1)
    // 1 changed file (alpha.js) + 124 changed z/file entries = 125 diff entries -> 100 on page 1, 25 on page 2.
    expect(getRowFileNames()).toHaveLength(100)
    expect(document.body.textContent).toContain('125')

    getNavButtons().next.click()
    await settle()
    expect(getCurrentPageNumber()).toBe(2)
    expect(getRowFileNames()).toHaveLength(25)

    // Switching bundle route resets currentPage back to 1.
    route.path = '/app/com.example.app/bundle/11/manifest'
    route.params = { app: 'com.example.app', bundle: '11' }
    await settle()
    expect(getCurrentPageNumber()).toBe(1)
    expect(getRowFileNames()[0]).toBe('other/item-0001.js')
  })

  it('reuses comparison snapshots until reload and discards them on a bundle switch', async () => {
    let reads = 0
    mocks.from.mockImplementation((table: string) => createQueryChain(async (filters) => {
      if (table === 'app_versions')
        return { data: { id: filters.id, name: '2.4.0', app_id: 'com.example.app' }, error: null }
      if (filters.app_version_id === 20) {
        reads++
        return { data: makeManifest(3, 20, { changedEvery: reads }), error: null }
      }
      return { data: makeManifest(4, Number(filters.app_version_id)), error: null }
    }))

    async function pickComparison() {
      document.querySelector<HTMLButtonElement>('[data-test="pick-compare-20"]')!.click()
      await settle()
    }
    mountManifestPage()
    await settle()
    await pickComparison()
    expect(getRowFileNames()).toHaveLength(4)
    document.querySelector<HTMLButtonElement>('[data-test="clear-compare"]')!.click()
    await settle()
    await pickComparison()
    expect(reads).toBe(1)
    expect(getRowFileNames()).toHaveLength(4)

    document.querySelector<HTMLButtonElement>('button[aria-label="Reload"], button[title="Reload"]')!.click()
    await settle()
    expect(reads).toBe(2)
    // The second file changed and the fourth is absent from the older bundle.
    expect(getRowFileNames()).toEqual(['assets/file-0002.js', 'assets/file-0004.js'])

    route.params = { app: 'com.example.app', bundle: '11' }
    await settle()
    await pickComparison()
    expect(reads).toBe(3)
    expect(getRowFileNames()).toEqual(['assets/file-0003.js', 'assets/file-0004.js'])
  })

  describe('comparison download size', () => {
    const pick = () => document.querySelector<HTMLButtonElement>('[data-test="pick-compare-20"]')!.click()
    const reload = () => document.querySelector<HTMLButtonElement>('button[aria-label="Reload"], button[title="Reload"]')!.click()
    const downloadSize = () => Array.from(document.querySelectorAll('div'))
      .find(el => el.textContent?.trim() === messages['manifest-to-download'])?.parentElement?.lastElementChild?.textContent?.trim()

    async function compare(current: MockManifestRow[], previous: MockManifestRow[], summary = {}) {
      const readSummary = vi.fn(async (): Promise<{ data: unknown, error: unknown }> => ({
        data: { id: 10, name: '2.4.0', app_id: 'com.example.app', deleted: false, manifest_count: current.length, ...summary },
        error: null,
      }))
      mocks.from.mockImplementation((table: string) => createQueryChain(async (filters, range) => {
        if (table === 'app_versions')
          return readSummary()
        const rows = filters.app_version_id === 20 ? previous : current
        const [from, to] = range!
        return { data: rows.slice(from, to + 1), error: null }
      }))
      mountManifestPage()
      await settle()
      pick()
      await settle()
      return readSummary
    }

    it('never uploads a complete 10,000-file diff, including on cached reselection', async () => {
      const readSummary = await compare(makeManifest(10_000, 10), makeManifest(10_000, 20, { changedEvery: 1 }))
      expect(downloadSize()).toBe('57.23 MB')
      const reads = mocks.from.mock.calls.length
      document.querySelector<HTMLButtonElement>('[data-test="clear-compare"]')!.click()
      await settle()
      pick()
      await settle()
      expect(downloadSize()).toBe('57.23 MB')
      expect(mocks.from).toHaveBeenCalledTimes(reads)
      expect(readSummary).toHaveBeenCalledTimes(1)
      expect(fetch).not.toHaveBeenCalled()
    })

    it('counts shared content once per changed filename and excludes unchanged files', async () => {
      const current = makeManifest(3, 10)
      current[1].file_hash = current[0].file_hash
      current[0].file_size = 1024
      current[1].file_size = 1024
      await compare(current, makeManifest(3, 20).slice(2))
      expect(downloadSize()).toBe('2 KB')
      expect(fetch).not.toHaveBeenCalled()
    })

    it.each([
      ['deleted version', { deleted: true }, {}],
      ['missing deletion state', { deleted: null }, {}],
      ['stale summary', { id: 11 }, {}],
      ['different app', { app_id: 'com.example.other' }, {}],
      ['partial manifest', { manifest_count: 4 }, {}],
      ['missing count', { manifest_count: null }, {}],
      ['mixed versions', {}, { app_version_id: 11 }],
      ['blank filename', {}, { file_name: ' ' }],
      ['empty hash', {}, { file_hash: '' }],
      ['unknown size', {}, { file_size: null }],
      ['zero size', {}, { file_size: 0 }],
      ['negative size', {}, { file_size: -1 }],
      ['string size', {}, { file_size: '1002' }],
      ['fractional size', {}, { file_size: 1.5 }],
      ['unsafe total', {}, { file_size: Number.MAX_SAFE_INTEGER }],
      ['duplicate pair', {}, { file_name: 'assets/file-0002.js', file_hash: 'same-0002-abcdef123456', file_size: 1002 }],
      ['conflict with unchanged hash', {}, { file_hash: 'same-0001-abcdef123456' }],
    ] as const)('uses the size endpoint for %s', async (_label, summary, overrides) => {
      const current = makeManifest(3, 10)
      Object.assign(current[2], overrides)
      await compare(current, makeManifest(1, 20), summary)
      expect(fetch).toHaveBeenCalledExactlyOnceWith('https://api.capgo.test/updates/manifest_size', expect.objectContaining({ method: 'POST' }))
      expect(downloadSize()).toBe('4 KB')
    })

    it('keeps partial responses and falls back to known bytes if the lookup fails', async () => {
      const current = makeManifest(2, 10)
      current[0].file_size = 0
      vi.mocked(fetch).mockResolvedValueOnce(Response.json({ totalSize: 2048, knownFiles: 1, unknownFiles: 1, files: [{}, {}] }))
      await compare(current, makeManifest(2, 20, { changedEvery: 1 }))
      expect(downloadSize()).toBe('2 KB + 1 unknown')
      vi.mocked(fetch).mockRejectedValueOnce(new Error('offline'))
      reload()
      await settle()
      expect(downloadSize()).toBe('1,002 B')
    })

    it('checks deletion again on reload even when the file rows have not changed', async () => {
      const readSummary = await compare(makeManifest(2, 10), makeManifest(1, 20))
      expect(downloadSize()).toBe('1,002 B')
      readSummary.mockResolvedValueOnce({ data: { deleted: true, manifest_count: 2 }, error: null })
      vi.mocked(fetch).mockResolvedValueOnce(Response.json({ totalSize: 0, knownFiles: 0, unknownFiles: 1, files: [{}] }))
      reload()
      await settle()
      expect(readSummary).toHaveBeenCalledTimes(2)
      expect(fetch).toHaveBeenCalledTimes(1)
      expect(downloadSize()).toBe(messages['metadata-not-found'])
    })

    it.each([
      { data: null, error: new Error('offline') },
      { data: null, error: null },
      { data: { deleted: false, manifest_count: 3 }, error: null },
    ])('falls back on reload with an unavailable or mismatched summary %j', async (result) => {
      const readSummary = await compare(makeManifest(2, 10), makeManifest(1, 20))
      readSummary.mockResolvedValueOnce(result)
      reload()
      await settle()
      expect(downloadSize()).toBe('4 KB')
      expect(fetch).toHaveBeenCalledTimes(1)
      reload()
      await settle()
      expect(downloadSize()).toBe('1,002 B')
      expect(fetch).toHaveBeenCalledTimes(1)
    })

    it('ignores a stale reload after leaving and returning to the same bundle', async () => {
      const readSummary = await compare(makeManifest(2, 10), makeManifest(1, 20))
      let finish!: (value: { data: unknown, error: unknown }) => void
      readSummary.mockReturnValueOnce(new Promise(resolve => { finish = resolve }))
      reload()
      await settle()
      route.params = { app: 'com.example.app', bundle: '11' }
      await settle()
      route.params = { app: 'com.example.app', bundle: '10' }
      await settle()
      finish({ data: { deleted: true, manifest_count: 2 }, error: null })
      await settle()
      pick()
      await settle()
      expect(downloadSize()).toBe('1,002 B')
      expect(fetch).not.toHaveBeenCalled()
    })

    it('revalidates on reload and ignores an older pending size request', async () => {
      const current = makeManifest(2, 10)
      current[0].file_size = 0
      let finish!: (response: Response) => void
      vi.mocked(fetch).mockReturnValueOnce(new Promise(resolve => { finish = resolve }))
      await compare(current, makeManifest(1, 20))
      expect(downloadSize()).toBe(messages.loading)
      current[0] = { ...current[0], file_size: 256 }
      reload()
      await settle()
      expect(downloadSize()).toBe('1,002 B')
      finish(Response.json({ totalSize: 4096, knownFiles: 1, unknownFiles: 0, files: [{}] }))
      await settle()
      expect(downloadSize()).toBe('1,002 B')
      expect(fetch).toHaveBeenCalledTimes(1)
      current[1] = { ...current[1], file_size: 0 }
      reload()
      await settle()
      expect(fetch).toHaveBeenCalledTimes(2)
      expect(downloadSize()).toBe('4 KB')
    })
  })

  it('clamps currentPage when total shrinks on reload or when URL has an out-of-range page', async () => {
    window.history.replaceState({}, '', '/app/com.example.app/bundle/10/manifest?page=99')
    let currentManifest = makeManifest(250, 10)

    mocks.from.mockImplementation((table: string) => createQueryChain(async (filters, range) => {
      if (table === 'app_versions')
        return { data: { id: 10, name: '2.4.0', app_id: 'com.example.app' }, error: null }
      if (table === 'version_manifest' && filters.app_version_id === 10) {
        const [from, to] = range ?? [0, currentManifest.length - 1]
        return { data: currentManifest.slice(from, to + 1), error: null }
      }
      return { data: [], error: null }
    }))

    mountManifestPage()
    await settle()

    // Out-of-range ?page=99 is clamped to page 3 (last valid page of 250 items).
    expect(getCurrentPageNumber()).toBe(3)
    expect(getRowFileNames()).toHaveLength(50)
    expect(getRowFileNames()[0]).toBe('assets/file-0201.js')

    // Reload returns fewer items (120 items = 2 pages) -> currentPage clamps from 3 to 2, never landing on an empty page.
    currentManifest = makeManifest(120, 10)
    const reloadButton = document.querySelector<HTMLButtonElement>('button[aria-label="Reload"], button[title="Reload"]')!
    reloadButton.click()
    await settle()

    expect(getCurrentPageNumber()).toBe(2)
    const page2Rows = getRowFileNames()
    expect(page2Rows).toHaveLength(20)
    expect(page2Rows[0]).toBe('assets/file-0101.js')
    expect(page2Rows[19]).toBe('assets/file-0120.js')
  })

  it('preserves restored page when hydrating search and sort from URL params, while resetting on subsequent interactive changes', async () => {
    window.history.replaceState({}, '', '/app/com.example.app/bundle/10/manifest?page=3&sort_file_name=desc&search=assets/file')
    const manifest350 = makeManifest(350, 10)

    mocks.from.mockImplementation((table: string) => createQueryChain(async (filters, range) => {
      if (table === 'app_versions')
        return { data: { id: 10, name: '2.4.0', app_id: 'com.example.app' }, error: null }
      if (table === 'version_manifest' && filters.app_version_id === 10) {
        const [from, to] = range ?? [0, manifest350.length - 1]
        return { data: manifest350.slice(from, to + 1), error: null }
      }
      return { data: [], error: null }
    }))

    mountManifestPage()
    await settle()

    // Page 3 of descending-sorted 350 items (350..1): items 150..51.
    expect(getCurrentPageNumber()).toBe(3)
    const page3Rows = getRowFileNames()
    expect(page3Rows).toHaveLength(100)
    expect(page3Rows[0]).toBe('assets/file-0150.js')
    expect(page3Rows[99]).toBe('assets/file-0051.js')

    // Subsequent interactive sort click resets back to page 1.
    const nameHeader = document.querySelector<HTMLElement>('#custom_table thead th')!
    nameHeader.click()
    await settle()
    expect(getCurrentPageNumber()).toBe(1)
  })

  it('preserves bookmarked page and sort when retrying after an initial manifest load error', async () => {
    window.history.replaceState({}, '', '/app/com.example.app/bundle/10/manifest?page=3&sort_file_name=desc')
    const manifest350 = makeManifest(350, 10)
    let manifest10Calls = 0

    mocks.from.mockImplementation((table: string) => createQueryChain(async (filters, range) => {
      if (table === 'app_versions')
        return { data: { id: 10, name: '2.4.0', app_id: 'com.example.app' }, error: null }
      if (table === 'version_manifest' && filters.app_version_id === 10) {
        manifest10Calls += 1
        if (manifest10Calls === 1)
          return { data: null, error: new Error('initial manifest load failed') }
        const [from, to] = range ?? [0, manifest350.length - 1]
        return { data: manifest350.slice(from, to + 1), error: null }
      }
      return { data: [], error: null }
    }))

    mountManifestPage()
    await settle()

    expect(document.querySelector('[data-test="manifest-load-error"]')).not.toBeNull()

    document.querySelector<HTMLButtonElement>('[data-test="manifest-load-retry"]')!.click()
    await settle()

    expect(document.querySelector('[data-test="manifest-load-error"]')).toBeNull()
    expect(getCurrentPageNumber()).toBe(3)
    const page3Rows = getRowFileNames()
    expect(page3Rows).toHaveLength(100)
    expect(page3Rows[0]).toBe('assets/file-0150.js')
    expect(page3Rows[99]).toBe('assets/file-0051.js')

    // Subsequent interactive sort click still resets to page 1.
    document.querySelector<HTMLElement>('#custom_table thead th')!.click()
    await settle()
    expect(getCurrentPageNumber()).toBe(1)
  })

  it('resets to page 1 when retrying after a failed compare load from a bookmarked page', async () => {
    window.history.replaceState({}, '', '/app/com.example.app/bundle/10/manifest?page=3')
    const manifest350 = makeManifest(350, 10)
    const manifest20 = makeManifest(350, 20, { changedEvery: 2 })
    let manifest20Calls = 0

    mocks.from.mockImplementation((table: string) => createQueryChain(async (filters, range) => {
      if (table === 'app_versions')
        return { data: { id: 10, name: '2.4.0', app_id: 'com.example.app' }, error: null }
      if (table === 'version_manifest' && filters.app_version_id === 10) {
        const [from, to] = range ?? [0, manifest350.length - 1]
        return { data: manifest350.slice(from, to + 1), error: null }
      }
      if (table === 'version_manifest' && filters.app_version_id === 20) {
        manifest20Calls += 1
        if (manifest20Calls <= 2)
          return { data: null, error: new Error('compare query failed') }
        const [from, to] = range ?? [0, manifest20.length - 1]
        return { data: manifest20.slice(from, to + 1), error: null }
      }
      return { data: [], error: null }
    }))

    mountManifestPage()
    await settle()
    expect(getCurrentPageNumber()).toBe(3)

    // First compare attempt fails -> shows compare error and unmounts DataTable.
    document.querySelector<HTMLButtonElement>('[data-test="pick-compare-20"]')!.click()
    await settle()
    expect(document.querySelector('[data-test="manifest-compare-error"]')).not.toBeNull()

    // First retry also fails -> compare error remains visible.
    document.querySelector<HTMLButtonElement>('[data-test="manifest-compare-retry"]')!.click()
    await settle()
    expect(document.querySelector('[data-test="manifest-compare-error"]')).not.toBeNull()

    // Second retry succeeds -> opens diff on page 1 instead of stale ?page=3 from the URL.
    document.querySelector<HTMLButtonElement>('[data-test="manifest-compare-retry"]')!.click()
    await settle()
    expect(document.querySelector('[data-test="manifest-compare-error"]')).toBeNull()
    expect(getCurrentPageNumber()).toBe(1)
    expect(getRowFileNames()).toHaveLength(100)
    expect(getRowFileNames()[0]).toBe('assets/file-0002.js')
  })
})
