<script lang="ts">
const MANIFEST_PAGE_SIZE = 1000
const MANIFEST_TABLE_PAGE_SIZE = 100
const manifestStringCollator = new Intl.Collator()
</script>

<script setup lang="ts">
import type { TableColumn } from '~/components/comp_def'
import type { BundleSummaryRow } from '~/services/bundleColumns'
import type { Database } from '~/types/database.types'
import { computed, h, nextTick, onBeforeUnmount, ref, shallowRef, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { useRoute, useRouter } from 'vue-router'
import EmptyState from '~/components/EmptyState.vue'
import PageHeader from '~/components/PageHeader.vue'
import IconAlertCircle from '~/icons/alert-circle.svg?component'
import { BUNDLE_SUMMARY_COLUMNS } from '~/services/bundleColumns'
import { getConsoleApiHost, useConsole } from '~/services/console'
import { formatBytes } from '~/services/conversion'
import { useDisplayStore } from '~/stores/display'
import { handleNavigationClick, resolveRouterHref } from '~/utils/navigationLink'

type ManifestViewRow = Pick<Database['public']['Views']['version_manifest']['Row'], 'file_name' | 'file_hash' | 'file_size'>
// View columns are typed nullable; every row the view returns is complete.
type ManifestEntry = { [K in keyof ManifestViewRow]: K extends 'file_size' ? ManifestViewRow[K] : NonNullable<ManifestViewRow[K]> }

type VersionRow = Pick<Database['public']['Tables']['app_versions']['Row'], 'id' | 'name' | 'created_at' | 'manifest_count' | 'app_id'>
type ManifestVersion = Pick<BundleSummaryRow, 'id' | 'app_id' | 'name'> & Partial<Pick<BundleSummaryRow, 'deleted' | 'manifest_count'>>

interface ManifestDownloadSizeResult {
  totalSize: number
  knownFiles: number
  unknownFiles: number
  files: Array<{
    file_name: string | null
    file_hash: string | null
    download_url: string | null
    size?: number
    error?: string
  }>
}

const route = useRoute('/app/[app].bundle.[bundle].manifest')
const router = useRouter()
const displayStore = useDisplayStore()
const { t } = useI18n()
const capgo = useConsole()
const packageId = ref<string>('')
const id = ref<number>(0)
const loading = ref(true)
const tableLoading = ref(false)
const version = shallowRef<ManifestVersion>()
// Loaded manifests are snapshots. Replace the array on refresh instead of
// tracking every file property read during search, sorting and comparison.
const manifestEntries = shallowRef<ManifestEntry[]>([])
// Only the default, server-ordered first page can be shown before the snapshot is complete.
const previewRows = shallowRef<ManifestEntry[]>([])
const isPreview = computed(() => loading.value && !!version.value && previewRows.value.length > 0)
const manifestLoadError = ref<string | null>(null)
const selectedCompareVersion = ref<VersionRow | null>(null)
const compareManifestEntries = shallowRef<ManifestEntry[]>([])
const compareManifestCache = new Map<number, ManifestEntry[]>()
const compareLoadError = ref<string | null>(null)
const diffDownloadSize = ref<ManifestDownloadSizeResult | null>(null)
const diffDownloadSizeLoading = ref(false)
const diffDownloadSizeRequestId = ref(0)
const pageLoadRequestId = ref(0)
let pageReads: AbortController
const search = ref('')
const currentPage = ref(1)
let isTableHydrating = true
const compareRequestId = ref(0)
const compareVersionId = computed(() => selectedCompareVersion.value?.id ?? null)
const deltaUploadCommand = 'npx @capgo/cli@latest bundle upload --delta'
const directUpdateConfigSnippet = `{
  "plugins": {
    "CapacitorUpdater": {
      "autoUpdate": true,
      "directUpdate": "atInstall"
    }
  }
}`
const differentialsDocUrl = 'https://capgo.app/docs/live-updates/differentials/'

function getRouteParam(value: string | string[]): string {
  return Array.isArray(value) ? value[0] ?? '' : value
}

function hideHash(hash: string) {
  if (!hash)
    return ''
  if (hash.length <= 12)
    return hash
  return `${hash.slice(0, 6)}...${hash.slice(-6)}`
}

const columns = ref<TableColumn[]>([
  {
    label: t('name'),
    key: 'file_name',
    mobile: true,
    head: true,
    sortable: true,
    class: 'max-w-[20rem]',
    renderFunction: (item: ManifestEntry) => h('span', {
      class: 'block truncate text-slate-800 dark:text-white',
      title: item.file_name,
    }, item.file_name),
  },
  {
    label: t('size'),
    key: 'file_size',
    mobile: false,
    sortable: true,
    displayFunction: (item: ManifestEntry) => {
      if (typeof item.file_size === 'number' && item.file_size > 0)
        return formatBytes(item.file_size)
      return t('metadata-not-found')
    },
  },
  {
    label: t('checksum'),
    key: 'file_hash',
    mobile: false,
    sortable: true,
    class: 'max-w-[16rem]',
    renderFunction: (item: ManifestEntry) => h('span', {
      class: 'block truncate font-mono text-xs text-slate-600 dark:text-slate-300',
      title: item.file_hash,
    }, hideHash(item.file_hash)),
  },
])

const compareEntriesByName = computed(() => {
  const map = new Map<string, string>()
  for (const entry of compareManifestEntries.value)
    map.set(entry.file_name, entry.file_hash)
  return map
})

const comparison = computed(() => {
  const changed: ManifestEntry[] = []
  const unchanged: ManifestEntry[] = []
  if (compareVersionId.value && !compareLoadError.value) {
    const compareMap = compareEntriesByName.value
    for (const entry of manifestEntries.value) {
      if (compareMap.get(entry.file_name) === entry.file_hash)
        unchanged.push(entry)
      else
        changed.push(entry)
    }
  }
  return { changed, unchanged }
})

const diffEntries = computed(() => compareVersionId.value ? comparison.value.changed : manifestEntries.value)
const unchangedEntries = computed(() => comparison.value.unchanged)
const searchLower = computed(() => search.value.trim().toLowerCase())

const displayEntries = computed(() => {
  if (!searchLower.value)
    return diffEntries.value
  return diffEntries.value.filter(entry => entry.file_name.toLowerCase().includes(searchLower.value) || entry.file_hash.toLowerCase().includes(searchLower.value))
})

const activeSort = computed(() => {
  const sortColumn = columns.value.find(col => col.sortable === 'asc' || col.sortable === 'desc')
  if (!sortColumn)
    return null
  return {
    key: sortColumn.key as 'file_name' | 'file_size' | 'file_hash',
    direction: sortColumn.sortable as 'asc' | 'desc',
  }
})

const activeSortKey = computed(() => (activeSort.value ? `${activeSort.value.key}:${activeSort.value.direction}` : ''))

const sortedEntries = computed(() => {
  const sort = activeSort.value
  if (!sort)
    return displayEntries.value
  const direction = sort.direction === 'asc' ? 1 : -1
  const key = sort.key
  return [...displayEntries.value].sort((a, b) => {
    if (key === 'file_size')
      return ((a.file_size ?? 0) - (b.file_size ?? 0)) * direction
    return manifestStringCollator.compare(a[key], b[key]) * direction
  })
})

const total = computed(() => sortedEntries.value.length)
const totalPages = computed(() => Math.max(1, Math.ceil(total.value / MANIFEST_TABLE_PAGE_SIZE)))

function clampPage(page: number, maxPage: number): number {
  const normalized = Number.isFinite(page) ? Math.trunc(page) : 1
  return Math.min(Math.max(1, normalized), maxPage)
}

const paginatedEntries = computed(() => {
  const page = clampPage(currentPage.value, totalPages.value)
  const start = (page - 1) * MANIFEST_TABLE_PAGE_SIZE
  return sortedEntries.value.slice(start, start + MANIFEST_TABLE_PAGE_SIZE)
})

const isTableVisible = computed(() =>
  !loading.value
  && Boolean(version.value)
  && !manifestLoadError.value
  && manifestEntries.value.length > 0
  && !compareLoadError.value,
)
let tableMountToken = 0
let pendingComparePageReset = false

watch(isTableVisible, (visible) => {
  if (!visible) {
    tableMountToken += 1
    isTableHydrating = true
  }
}, { flush: 'sync' })

watch(isTableVisible, async (visible) => {
  if (!visible)
    return
  const mountToken = ++tableMountToken
  // Let DataTable mount and hydrate search/sort/page from URL params before enabling
  // interactive page-reset watchers so bookmarked ?page=N&sort_* / ?search= URLs survive.
  await nextTick()
  await nextTick()
  if (mountToken === tableMountToken && isTableVisible.value)
    isTableHydrating = false
}, { flush: 'post' })

watch(
  [isTableVisible, tableLoading, compareLoadError],
  async ([visible, isLoading, hasCompareError]) => {
    if (!visible || isLoading || hasCompareError || !pendingComparePageReset)
      return
    const mountToken = tableMountToken
    await nextTick()
    if (mountToken !== tableMountToken || !isTableVisible.value || tableLoading.value || compareLoadError.value)
      return
    currentPage.value = 1
    pendingComparePageReset = false
  },
  { flush: 'post' },
)

watch([searchLower, activeSortKey], () => {
  if (isTableHydrating)
    return
  currentPage.value = 1
})

watch([totalPages, currentPage], ([maxPage, page]) => {
  const clamped = clampPage(page, maxPage)
  if (clamped !== page)
    currentPage.value = clamped
})

function formatSizeLabel(entries: ManifestEntry[]): string {
  if (entries.length === 0)
    return formatBytes(0)
  let totalSize = 0
  let hasSize = false
  for (const entry of entries) {
    if (typeof entry.file_size === 'number' && entry.file_size > 0) {
      totalSize += entry.file_size
      hasSize = true
    }
  }
  return hasSize ? formatBytes(totalSize) : t('metadata-not-found')
}

function formatManifestDownloadSize(result: ManifestDownloadSizeResult): string {
  if (result.files.length === 0)
    return formatBytes(0)
  if (result.knownFiles === 0)
    return t('metadata-not-found')

  const size = formatBytes(result.totalSize)
  if (result.unknownFiles > 0)
    return t('manifest-size-partial', { size, unknown: result.unknownFiles })
  return size
}

const downloadSizeLabel = computed(() => {
  if (!compareVersionId.value)
    return formatSizeLabel(diffEntries.value)
  if (diffDownloadSizeLoading.value)
    return t('loading')
  if (diffDownloadSize.value)
    return formatManifestDownloadSize(diffDownloadSize.value)
  return formatSizeLabel(diffEntries.value)
})
const unchangedSizeLabel = computed(() => formatSizeLabel(unchangedEntries.value))
const totalBundleSizeLabel = computed(() => formatSizeLabel(manifestEntries.value))

const compareStatusMessage = computed(() => {
  if (!manifestEntries.value.length || compareLoadError.value)
    return ''
  if (tableLoading.value)
    return t('loading')
  if (!compareVersionId.value)
    return t('manifest-status-full')
  const compareName = selectedCompareVersion.value?.name ?? t('unknown')
  if (compareManifestEntries.value.length === 0)
    return t('manifest-status-compare-empty', { bundle: compareName })
  if (diffEntries.value.length === 0)
    return t('manifest-diff-empty', { unchanged: unchangedEntries.value.length })
  return t('manifest-status-diff', {
    bundle: compareName,
    count: diffEntries.value.length,
    unchanged: unchangedEntries.value.length,
  })
})

async function fetchManifestEntries(versionId: number, isCurrent: () => boolean, onFirstPage?: (page: ManifestEntry[]) => void) {
  const allEntries: ManifestEntry[] = []
  let offset = 0
  while (true) {
    const { data, error } = await capgo
      .from('version_manifest')
      .select('file_name, file_hash, file_size')
      .eq('app_version_id', versionId)
      .order('file_name', { ascending: true })
      .order('id', { ascending: true })
      .abortSignal(pageReads.signal)
      .range(offset, offset + MANIFEST_PAGE_SIZE - 1)

    if (!isCurrent())
      return null
    if (error) {
      console.error('Failed to load manifest', error)
      throw error
    }

    if (!Array.isArray(data))
      throw new TypeError('Expected a manifest page')
    const batch = data as ManifestEntry[]
    allEntries.push(...batch)

    if (batch.length < MANIFEST_PAGE_SIZE)
      break

    if (offset === 0)
      onFirstPage?.(batch.slice(0, MANIFEST_TABLE_PAGE_SIZE))
    offset += MANIFEST_PAGE_SIZE
  }

  return allEntries
}

// The size endpoint deduplicates filename/hash pairs and takes MAX(size) by
// hash over the whole version, including unchanged files. Validate once per
// snapshot so every diff can use formatSizeLabel without another round trip.
const canSumManifestSizes = computed(() => {
  const bundle = version.value
  const entries = manifestEntries.value
  if (!bundle?.name || bundle.deleted !== false || !packageId.value || bundle.app_id !== packageId.value)
    return false
  if (!Number.isSafeInteger(id.value) || id.value <= 0 || bundle.id !== id.value || bundle.manifest_count !== entries.length)
    return false

  const names = new Set<string>()
  const sizes = new Map<string, number>()
  let sum = 0
  // The query already limits the rows to this version, so they do not carry its ID.
  for (const { file_name, file_hash, file_size } of entries) {
    if (typeof file_name !== 'string' || !file_name.trim() || names.has(file_name))
      return false
    if (typeof file_hash !== 'string' || !file_hash.trim())
      return false
    if (typeof file_size !== 'number' || !Number.isSafeInteger(file_size) || file_size <= 0)
      return false
    if (sizes.has(file_hash) && sizes.get(file_hash) !== file_size)
      return false
    names.add(file_name)
    sizes.set(file_hash, file_size)
    sum += file_size
  }
  return Number.isSafeInteger(sum)
})

function isManifestDownloadSizeResult(value: unknown): value is ManifestDownloadSizeResult {
  if (!value || typeof value !== 'object')
    return false
  const result = value as ManifestDownloadSizeResult
  return typeof result.totalSize === 'number'
    && typeof result.knownFiles === 'number'
    && typeof result.unknownFiles === 'number'
    && Array.isArray(result.files)
}

async function fetchManifestDownloadSize(entries: ManifestEntry[]): Promise<ManifestDownloadSizeResult | null> {
  if (!getConsoleApiHost() || !packageId.value || !version.value?.name)
    return null

  const response = await fetch(`${getConsoleApiHost()}/updates/manifest_size`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      app_id: packageId.value,
      device_id: '00000000-0000-0000-0000-000000000000',
      version_name: '0.0.0',
      version_build: '0.0.0',
      version_os: '18.0',
      is_emulator: false,
      is_prod: true,
      platform: 'ios',
      plugin_version: '8.47.0',
      version: version.value.name,
      version_id: id.value,
      manifest: entries.map(entry => ({
        file_name: entry.file_name,
        file_hash: entry.file_hash,
        download_url: null,
      })),
    }),
  })

  if (!response.ok)
    throw new Error(`Manifest size request failed with ${response.status}`)

  const result = await response.json()
  return isManifestDownloadSizeResult(result) ? result : null
}

async function getVersion() {
  if (!id.value)
    return null

  const { data, error } = await capgo
    .from('app_versions')
    .select(BUNDLE_SUMMARY_COLUMNS)
    .eq('app_id', packageId.value)
    .eq('id', id.value)
    .abortSignal(pageReads.signal)
    .maybeSingle()

  if (error)
    throw error
  return data as BundleSummaryRow | null
}

const isLoadingManifest = ref(false)
const manifestRequestId = ref(0)

function canPreviewFirstPage() {
  if (currentPage.value !== 1 || searchLower.value || activeSort.value)
    return false

  // DataTable writes page=1 even for the default view. Only wait for bookmarks
  // that change which rows belong on the first page when it hydrates.
  const params = new URLSearchParams(window.location.search)
  if (params.get('search')?.trim() || Number.parseInt(params.get('page') || '1', 10) !== 1)
    return false
  return !columns.value.some((column) => {
    const sort = params.get(`sort_${column.key}`)
    return column.sortable && (sort === 'asc' || sort === 'desc')
  })
}

async function loadManifest(requestId = pageLoadRequestId.value) {
  const targetVersionId = id.value
  if (!targetVersionId)
    return
  const loadId = ++manifestRequestId.value
  const isCurrent = () => loadId === manifestRequestId.value && requestId === pageLoadRequestId.value && id.value === targetVersionId
  manifestLoadError.value = null
  isLoadingManifest.value = true
  try {
    const entries = await fetchManifestEntries(targetVersionId, isCurrent, (page) => {
      if (loading.value && canPreviewFirstPage())
        previewRows.value = page
    })
    if (entries && isCurrent())
      manifestEntries.value = entries
  }
  catch {
    if (!isCurrent())
      return
    manifestEntries.value = []
    manifestLoadError.value = t('error-loading-data')
  }
  finally {
    if (isCurrent())
      isLoadingManifest.value = false
  }
}

async function loadCompareManifest(versionId: number, options: { bypassCache?: boolean } = {}) {
  const requestId = ++compareRequestId.value
  compareLoadError.value = null

  if (!options.bypassCache) {
    const cached = compareManifestCache.get(versionId)
    if (cached) {
      compareManifestEntries.value = cached
      tableLoading.value = false
      return
    }
  }
  else {
    compareManifestCache.delete(versionId)
  }

  compareManifestEntries.value = []
  tableLoading.value = true
  try {
    const entries = await fetchManifestEntries(versionId, () => requestId === compareRequestId.value)
    if (!entries || requestId !== compareRequestId.value)
      return
    compareManifestCache.set(versionId, entries)
    compareManifestEntries.value = entries
  }
  catch {
    if (requestId !== compareRequestId.value)
      return
    compareManifestEntries.value = []
    compareLoadError.value = t('error-loading-data')
    pendingComparePageReset = true
  }
  finally {
    if (requestId === compareRequestId.value)
      tableLoading.value = false
  }
}

async function retryCompareManifest() {
  if (!compareVersionId.value)
    return
  await loadCompareManifest(compareVersionId.value, { bypassCache: true })
}

async function refreshManifestSummary() {
  if (!version.value)
    return

  // Keep the identity for the server fallback, but never pair reloaded rows
  // with the old deletion flag or count if the summary read fails.
  const { id: versionId, app_id, name } = version.value
  const pending = { id: versionId, app_id, name }
  version.value = pending
  try {
    const { data, error } = await capgo.from('app_versions')
      .select('deleted, manifest_count')
      .eq('app_id', app_id)
      .eq('id', versionId)
      .maybeSingle()
    // Navigation and subsequent reloads both replace this object.
    if (version.value === pending && !error && data)
      version.value = { ...pending, deleted: data.deleted, manifest_count: data.manifest_count }
  }
  catch (error) {
    console.error('Failed to refresh manifest summary', error)
  }
}

async function reloadManifest() {
  const targetVersionId = id.value
  if (!targetVersionId)
    return
  const pageReqId = pageLoadRequestId.value
  const reloadToken = ++compareRequestId.value
  tableLoading.value = true
  try {
    await Promise.all([loadManifest(pageReqId), refreshManifestSummary()])
    if (reloadToken !== compareRequestId.value || pageReqId !== pageLoadRequestId.value || id.value !== targetVersionId)
      return
    if (!manifestLoadError.value && compareVersionId.value) {
      await loadCompareManifest(compareVersionId.value, { bypassCache: true })
    }
  }
  finally {
    if (reloadToken === compareRequestId.value && pageReqId === pageLoadRequestId.value)
      tableLoading.value = false
  }
}

function resetCompareSelection() {
  compareRequestId.value += 1
  selectedCompareVersion.value = null
  compareManifestEntries.value = []
  compareLoadError.value = null
  diffDownloadSize.value = null
  diffDownloadSizeLoading.value = false
  diffDownloadSizeRequestId.value += 1
  tableLoading.value = false
}

watch(compareVersionId, async (value) => {
  currentPage.value = 1
  if (!loading.value && !isTableVisible.value)
    pendingComparePageReset = true
  if (!value) {
    compareRequestId.value += 1
    compareLoadError.value = null
    compareManifestEntries.value = []
    tableLoading.value = false
    return
  }

  await loadCompareManifest(value)
})

watch([diffEntries, compareVersionId, tableLoading, compareLoadError], async ([entries, compareId, isTableLoading, isCompareError]) => {
  const requestId = ++diffDownloadSizeRequestId.value
  diffDownloadSize.value = null
  if (!compareId || isTableLoading || isCompareError || entries.length === 0 || canSumManifestSizes.value) {
    diffDownloadSizeLoading.value = false
    return
  }

  diffDownloadSizeLoading.value = true
  try {
    const result = await fetchManifestDownloadSize(entries)
    if (requestId !== diffDownloadSizeRequestId.value)
      return
    diffDownloadSize.value = result
  }
  catch (error) {
    console.error('Failed to load manifest download size', error)
  }
  finally {
    if (requestId === diffDownloadSizeRequestId.value)
      diffDownloadSizeLoading.value = false
  }
})

async function loadPage() {
  const requestId = ++pageLoadRequestId.value
  // Stop transport retries as well as ignoring late results from an old route.
  pageReads?.abort()
  pageReads = new AbortController()
  loading.value = true
  isTableHydrating = true
  packageId.value = getRouteParam(route.params.app)
  id.value = Number(getRouteParam(route.params.bundle))
  version.value = undefined
  previewRows.value = []
  manifestEntries.value = []
  manifestLoadError.value = null
  isLoadingManifest.value = false
  currentPage.value = 1
  pendingComparePageReset = false
  compareManifestCache.clear()
  resetCompareSelection()

  displayStore.NavTitle = t('bundle')
  const manifest = loadManifest(requestId)
  const summary = await getVersion().catch((error) => {
    if (requestId === pageLoadRequestId.value)
      console.error('Failed to load bundle summary', error)
    return undefined
  })
  if (requestId !== pageLoadRequestId.value)
    return
  if (summary) {
    version.value = summary
    if (summary.name) {
      displayStore.setBundleName(String(summary.id), summary.name)
      displayStore.NavTitle = summary.name
    }
    await manifest
    if (requestId !== pageLoadRequestId.value)
      return
  }
  else {
    // Stop paging when the summary is unavailable. A missing row is a
    // successful null result, whereas a failed request can be retried.
    manifestRequestId.value += 1
    pageReads.abort()
    manifestEntries.value = []
    isLoadingManifest.value = false
    manifestLoadError.value = summary === null ? null : t('error-loading-data')
  }
  loading.value = false
  previewRows.value = []
  displayStore.defaultBack = `/app/${packageId.value}/bundles`
}

watch(
  () => [route.params.app, route.params.bundle] as const,
  loadPage,
  { immediate: true },
)

onBeforeUnmount(() => {
  pageLoadRequestId.value += 1
  compareRequestId.value += 1
  pageReads.abort()
})
</script>

<template>
  <div>
    <PageLoader v-if="loading && !isPreview" />
    <div v-else-if="version || manifestLoadError">
      <div class="w-full h-full px-4 pt-4 mx-auto mb-8 space-y-5 overflow-y-auto sm:px-6 lg:px-8 max-w-9xl max-h-fit">
        <PageHeader
          :title="t('manifest')"
          :help="t('manifest-description')"
          :help-label="t('section-intro-question-manifest')"
          docs-url="https://capgo.app/docs/webapp/bundles/"
        >
          <template v-if="!manifestLoadError && (isPreview || manifestEntries.length > 0)" #actions>
            <!-- The picker starts paging channels and deployments as soon as it has an app ID. -->
            <BundleCompareSelect
              v-model="selectedCompareVersion"
              :app-id="isPreview ? '' : packageId"
              :current-version-id="id"
              :label="t('manifest-compare-label')"
              :none-label="t('manifest-compare-none')"
              :latest-label="t('manifest-compare-latest')"
              :results-label="t('manifest-compare-results')"
              :search-placeholder="t('search-by-name-or-bundle-id')"
              :no-results-label="t('no-versions-found')"
              :disabled="loading || isLoadingManifest"
              :inert="isPreview || isLoadingManifest"
              :show-spinner="tableLoading"
            />
          </template>
        </PageHeader>

        <div
          v-if="manifestLoadError"
          role="alert"
          data-test="manifest-load-error"
          class="flex flex-col items-center justify-center gap-3 rounded-xl border border-red-200 bg-red-50 p-6 text-center text-sm text-red-800 dark:border-red-500/30 dark:bg-red-500/10 dark:text-red-200"
        >
          <p>{{ manifestLoadError }}</p>
          <button
            type="button"
            class="d-btn d-btn-sm d-btn-outline"
            data-test="manifest-load-retry"
            @click="version ? reloadManifest() : loadPage()"
          >
            {{ t('retry') }}
          </button>
        </div>

        <div v-else-if="!isPreview && isLoadingManifest && manifestEntries.length === 0" data-test="manifest-loading" class="flex items-center justify-center px-4 py-12 bg-white border shadow-sm rounded-xl border-slate-200 dark:bg-slate-800/60 dark:border-white/10">
          <Spinner />
        </div>

        <div v-else-if="!isPreview && manifestEntries.length === 0" class="flex flex-col items-center justify-center px-4 py-12 bg-white border shadow-sm rounded-xl border-slate-200 dark:bg-slate-800/60 dark:border-white/10">
          <IconAlertCircle class="w-16 h-16 mb-4 text-amber-500" />
          <h4 class="text-lg font-medium text-gray-900 dark:text-gray-100">
            {{ t('no-manifest-bundle') }}
          </h4>
          <p class="mt-2 max-w-xl text-center text-sm text-slate-600 dark:text-slate-300">
            {{ t('manifest-no-manifest-body') }}
          </p>
          <div class="mt-6 w-full max-w-xl rounded-lg border border-slate-200 bg-slate-50 p-4 text-left text-sm text-slate-700 dark:border-white/10 dark:bg-white/[0.03] dark:text-slate-200">
            <div class="text-xs font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">
              {{ t('manifest-delta-command-label') }}
            </div>
            <div class="mt-2 rounded-md bg-white px-3 py-2 font-mono text-xs text-slate-800 shadow-sm dark:bg-slate-950 dark:text-slate-100">
              {{ deltaUploadCommand }}
            </div>
            <div class="mt-4 text-xs font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">
              {{ t('manifest-direct-update-config') }}
            </div>
            <pre class="mt-2 overflow-x-auto rounded-md bg-white px-3 py-2 text-xs font-mono text-slate-800 shadow-sm dark:bg-slate-950 dark:text-slate-100">{{ directUpdateConfigSnippet }}</pre>
          </div>
          <a
            class="mt-4 text-sm font-medium text-emerald-600 hover:underline dark:text-emerald-400"
            :href="differentialsDocUrl"
            target="_blank"
            rel="noopener noreferrer"
          >
            {{ t('manifest-docs-link') }}
          </a>
        </div>

        <template v-else>
          <div class="space-y-4">
            <!-- Summary cards: show different layout when comparing vs not -->
            <div v-if="!compareVersionId || tableLoading" class="grid grid-cols-2 gap-4">
              <div class="p-4 bg-white border rounded-xl shadow-sm border-slate-200 dark:border-white/10 dark:bg-slate-800/60">
                <div class="text-sm text-slate-600 dark:text-slate-400">
                  {{ t('manifest-summary-files') }}
                </div>
                <div class="mt-2 text-2xl font-semibold text-slate-900 dark:text-white">
                  {{ isPreview ? '—' : manifestEntries.length }}
                </div>
              </div>
              <div class="p-4 bg-white border rounded-xl shadow-sm border-slate-200 dark:border-white/10 dark:bg-slate-800/60">
                <div class="text-sm text-slate-600 dark:text-slate-400">
                  {{ t('size') }}
                </div>
                <div class="mt-2 text-2xl font-semibold text-slate-900 dark:text-white">
                  {{ isPreview ? '—' : totalBundleSizeLabel }}
                </div>
              </div>
            </div>

            <!-- Comparison mode: show download vs unchanged stats -->
            <div v-else-if="!compareLoadError" class="grid grid-cols-2 gap-4 lg:grid-cols-4">
              <!-- To download -->
              <div class="p-4 border rounded-xl border-emerald-200 bg-emerald-50 text-emerald-700 dark:border-emerald-800 dark:bg-emerald-950 dark:text-emerald-300">
                <div class="text-sm">
                  {{ t('manifest-to-download') }}
                </div>
                <div class="mt-2 text-2xl font-semibold text-emerald-900 dark:text-emerald-100">
                  {{ diffEntries.length }} {{ t('manifest-files-short') }}
                </div>
                <div class="mt-1 text-xs font-medium">
                  {{ downloadSizeLabel }}
                </div>
              </div>
              <!-- Already cached / unchanged -->
              <div class="p-4 bg-white border rounded-xl shadow-sm border-slate-200 text-slate-600 dark:border-white/10 dark:bg-slate-800/60 dark:text-slate-300">
                <div class="text-sm text-slate-600 dark:text-slate-400">
                  {{ t('manifest-already-cached') }}
                </div>
                <div class="mt-2 text-2xl font-semibold text-slate-900 dark:text-white">
                  {{ unchangedEntries.length }} {{ t('manifest-files-short') }}
                </div>
                <div class="mt-1 text-xs font-medium">
                  {{ unchangedSizeLabel }}
                </div>
              </div>
              <!-- Total bundle -->
              <div class="col-span-2 p-4 bg-white border rounded-xl shadow-sm border-slate-200 dark:border-white/10 dark:bg-slate-800/60">
                <div class="text-sm text-slate-600 dark:text-slate-400">
                  {{ t('manifest-total-bundle') }}
                </div>
                <div class="mt-2 text-2xl font-semibold text-slate-900 dark:text-white">
                  {{ manifestEntries.length }} {{ t('manifest-files-short') }} · {{ totalBundleSizeLabel }}
                </div>
              </div>
            </div>
            <div
              v-if="compareVersionId && !tableLoading && compareLoadError"
              role="alert"
              data-test="manifest-compare-error"
              class="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800 dark:border-red-500/30 dark:bg-red-500/10 dark:text-red-200"
            >
              <span>{{ compareLoadError }}</span>
              <button
                type="button"
                class="d-btn d-btn-sm d-btn-outline"
                data-test="manifest-compare-retry"
                @click="retryCompareManifest"
              >
                {{ t('retry') }}
              </button>
            </div>
            <output v-if="isPreview || compareStatusMessage" class="block text-xs text-slate-500 dark:text-slate-400">
              {{ isPreview ? t('loading') : compareStatusMessage }}
            </output>
            <p v-if="selectedCompareVersion && !compareLoadError && !tableLoading" class="text-xs text-slate-500 dark:text-slate-400">
              {{ t('manifest-download-estimate-note') }}
            </p>
          </div>

          <div v-if="!compareLoadError" class="relative overflow-hidden bg-white border shadow-sm rounded-xl border-slate-200 dark:bg-slate-800/60 dark:border-white/10">
            <DataTable
              v-show="!tableLoading"
              v-model:search="search" v-model:current-page="currentPage" v-model:columns="columns"
              :total="total" :offset="MANIFEST_TABLE_PAGE_SIZE" :element-list="isPreview ? previewRows : paginatedEntries"
              :preview="isPreview"
              :is-loading="tableLoading"
              :auto-reload="false"
              :search-placeholder="t('search-by-name')"
              @reload="reloadManifest"
              @reset="reloadManifest"
            />
            <div
              v-if="tableLoading"
              class="flex items-center justify-center py-12"
            >
              <Spinner size="w-10 h-10" />
            </div>
          </div>
        </template>
      </div>
    </div>
    <EmptyState
      v-else
      :icon="IconAlertCircle"
      icon-class="text-red-500"
      :title="t('bundle-not-found')"
      :description="t('bundle-not-found-description')"
    >
      <template #action>
        <a
          :href="resolveRouterHref(router, `/app/${packageId}/bundles`)"
          class="mt-4 text-white d-btn d-btn-primary"
          @click="handleNavigationClick($event, () => router.push(`/app/${packageId}/bundles`))"
        >
          {{ t('back-to-bundles') }}
        </a>
      </template>
    </EmptyState>
  </div>
</template>

<route lang="yaml">
meta:
  layout: app
</route>
