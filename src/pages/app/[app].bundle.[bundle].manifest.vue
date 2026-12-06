<script setup lang="ts">
import type { TableColumn } from '~/components/comp_def'
import type { BundleSummaryRow } from '~/services/bundleColumns'
import type { Database } from '~/types/database.types'
import { computed, h, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { useRoute, useRouter } from 'vue-router'
import IconAlertCircle from '~icons/lucide/alert-circle'
import EmptyState from '~/components/EmptyState.vue'
import { BUNDLE_SUMMARY_COLUMNS } from '~/services/bundleColumns'
import { getConsoleApiHost, useConsole } from '~/services/console'
import { formatBytes } from '~/services/conversion'
import { useDisplayStore } from '~/stores/display'

type ManifestViewRow = Database['public']['Views']['version_manifest']['Row']
// View columns are typed nullable; every row the view returns is complete.
type ManifestEntry = { [K in keyof ManifestViewRow]: K extends 'file_size' ? ManifestViewRow[K] : NonNullable<ManifestViewRow[K]> }

type VersionRow = Pick<Database['public']['Tables']['app_versions']['Row'], 'id' | 'name' | 'created_at' | 'manifest_count' | 'app_id'>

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
const version = ref<BundleSummaryRow>()
const manifestEntries = ref<ManifestEntry[]>([])
const manifestLoadError = ref<string | null>(null)
const selectedCompareVersion = ref<VersionRow | null>(null)
const compareManifestEntries = ref<ManifestEntry[]>([])
const compareManifestCache = ref<Record<number, ManifestEntry[]>>({})
const compareLoadError = ref<string | null>(null)
const diffDownloadSize = ref<ManifestDownloadSizeResult | null>(null)
const diffDownloadSizeLoading = ref(false)
const diffDownloadSizeRequestId = ref(0)
const pageLoadRequestId = ref(0)
const search = ref('')
const currentPage = ref(1)
const MANIFEST_PAGE_SIZE = 1000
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

const diffEntries = computed(() => {
  if (!compareVersionId.value)
    return manifestEntries.value
  if (compareLoadError.value)
    return []
  const compareMap = new Map(compareManifestEntries.value.map(entry => [entry.file_name, entry.file_hash]))
  return manifestEntries.value.filter(entry => compareMap.get(entry.file_name) !== entry.file_hash)
})

const unchangedEntries = computed(() => {
  if (!compareVersionId.value || compareLoadError.value)
    return []
  const compareMap = new Map(compareManifestEntries.value.map(entry => [entry.file_name, entry.file_hash]))
  return manifestEntries.value.filter(entry => compareMap.get(entry.file_name) === entry.file_hash)
})

const summaryEntries = computed(() => (compareVersionId.value ? diffEntries.value : manifestEntries.value))
const searchLower = computed(() => search.value.trim().toLowerCase())

const displayEntries = computed(() => {
  if (!searchLower.value)
    return summaryEntries.value
  return summaryEntries.value.filter(entry => entry.file_name.toLowerCase().includes(searchLower.value) || entry.file_hash.toLowerCase().includes(searchLower.value))
})

const sortedEntries = computed(() => {
  const sortColumn = columns.value.find(col => col.sortable === 'asc' || col.sortable === 'desc')
  if (!sortColumn)
    return displayEntries.value
  const direction = sortColumn.sortable === 'asc' ? 1 : -1
  const key = sortColumn.key as 'file_name' | 'file_size' | 'file_hash'
  return [...displayEntries.value].sort((a, b) => {
    if (key === 'file_size')
      return ((a.file_size ?? 0) - (b.file_size ?? 0)) * direction
    return a[key].localeCompare(b[key]) * direction
  })
})

const total = computed(() => sortedEntries.value.length)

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
  if (compareVersionId.value && tableLoading.value)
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

async function fetchManifestEntries(versionId: number) {
  const allEntries: ManifestEntry[] = []
  let offset = 0
  while (true) {
    const { data, error } = await capgo
      .from('version_manifest')
      .select('id, file_name, file_hash, file_size, s3_path, app_version_id')
      .eq('app_version_id', versionId)
      .order('file_name', { ascending: true })
      .range(offset, offset + MANIFEST_PAGE_SIZE - 1)

    if (error) {
      console.error('Failed to load manifest', error)
      throw error
    }

    const batch = (data ?? []) as ManifestEntry[]
    allEntries.push(...batch)

    if (batch.length < MANIFEST_PAGE_SIZE)
      break

    offset += MANIFEST_PAGE_SIZE
  }

  return allEntries
}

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
    return

  try {
    const { data, error } = await capgo
      .from('app_versions')
      .select(BUNDLE_SUMMARY_COLUMNS)
      .eq('app_id', packageId.value)
      .eq('id', id.value)
      .single()

    if (error) {
      console.error('no version', error)
      return
    }

    version.value = data as BundleSummaryRow

    if (version.value.name)
      displayStore.setBundleName(String(version.value.id), version.value.name)
    displayStore.NavTitle = version.value.name ?? t('bundle')
  }
  catch (error) {
    console.error(error)
  }
}

const isLoadingManifest = ref(false)
const manifestRequestId = ref(0)

async function loadManifest(requestId = pageLoadRequestId.value) {
  const targetVersionId = id.value
  if (!targetVersionId)
    return
  const loadId = ++manifestRequestId.value
  manifestLoadError.value = null
  isLoadingManifest.value = true
  try {
    const entries = await fetchManifestEntries(targetVersionId)
    if (loadId !== manifestRequestId.value || requestId !== pageLoadRequestId.value || id.value !== targetVersionId)
      return
    manifestEntries.value = entries
  }
  catch {
    if (loadId !== manifestRequestId.value || requestId !== pageLoadRequestId.value || id.value !== targetVersionId)
      return
    manifestEntries.value = []
    manifestLoadError.value = t('error-loading-data')
  }
  finally {
    if (loadId === manifestRequestId.value && requestId === pageLoadRequestId.value && id.value === targetVersionId)
      isLoadingManifest.value = false
  }
}

async function loadCompareManifest(versionId: number, options: { bypassCache?: boolean } = {}) {
  const requestId = ++compareRequestId.value
  compareLoadError.value = null

  if (!options.bypassCache) {
    const cached = compareManifestCache.value[versionId]
    if (cached) {
      compareManifestEntries.value = cached
      tableLoading.value = false
      return
    }
  }
  else {
    delete compareManifestCache.value[versionId]
  }

  compareManifestEntries.value = []
  tableLoading.value = true
  try {
    const entries = await fetchManifestEntries(versionId)
    if (requestId !== compareRequestId.value)
      return
    compareManifestCache.value[versionId] = entries
    compareManifestEntries.value = entries
  }
  catch {
    if (requestId !== compareRequestId.value)
      return
    compareManifestEntries.value = []
    compareLoadError.value = t('error-loading-data')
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

async function reloadManifest() {
  const targetVersionId = id.value
  if (!targetVersionId)
    return
  const pageReqId = pageLoadRequestId.value
  const reloadToken = ++compareRequestId.value
  tableLoading.value = true
  try {
    await loadManifest(pageReqId)
    if (reloadToken !== compareRequestId.value || pageReqId !== pageLoadRequestId.value || id.value !== targetVersionId)
      return
    if (compareVersionId.value) {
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
  if (!compareId || isTableLoading || isCompareError) {
    diffDownloadSizeLoading.value = false
    return
  }
  if (entries.length === 0) {
    diffDownloadSize.value = {
      totalSize: 0,
      knownFiles: 0,
      unknownFiles: 0,
      files: [],
    }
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

watch(
  () => [route.params.app, route.params.bundle] as const,
  async ([appParam, bundleParam]) => {
    const requestId = ++pageLoadRequestId.value
    loading.value = true
    packageId.value = getRouteParam(appParam)
    id.value = Number(getRouteParam(bundleParam))
    version.value = undefined
    manifestEntries.value = []
    manifestLoadError.value = null
    isLoadingManifest.value = false
    compareManifestCache.value = {}
    resetCompareSelection()
    await Promise.all([getVersion(), loadManifest(requestId)])
    if (requestId !== pageLoadRequestId.value)
      return
    loading.value = false
    // getVersion already sets NavTitle from the summary row (or 'bundle' on miss).
    displayStore.defaultBack = `/app/${packageId.value}/bundles`
  },
  { immediate: true },
)
</script>

<template>
  <div>
    <PageLoader v-if="loading" />
    <div v-else-if="version">
      <div class="w-full h-full px-0 pt-0 mx-auto mb-8 overflow-y-auto sm:px-6 md:pt-8 lg:px-8 max-w-9xl max-h-fit">
        <div class="flex flex-col overflow-hidden overflow-y-auto bg-white border shadow-sm md:rounded-xl border-slate-200 dark:bg-slate-800/60 dark:border-white/10">
          <div class="px-4 py-5 border-b border-slate-200 dark:border-slate-700 sm:px-6">
            <h3 class="text-lg font-medium leading-6 text-gray-900 dark:text-gray-100">
              {{ t('manifest') }}
            </h3>
            <p class="mt-1 text-sm text-slate-600 dark:text-slate-300">
              {{ t('manifest-description') }}
            </p>
          </div>

          <div
            v-if="manifestLoadError"
            role="alert"
            data-test="manifest-load-error"
            class="m-4 flex flex-col items-center justify-center gap-3 rounded-lg border border-red-200 bg-red-50 p-6 text-center text-sm text-red-800 dark:border-red-500/30 dark:bg-red-500/10 dark:text-red-200"
          >
            <p>{{ manifestLoadError }}</p>
            <button
              type="button"
              class="d-btn d-btn-sm d-btn-outline"
              data-test="manifest-load-retry"
              @click="reloadManifest"
            >
              {{ t('retry') }}
            </button>
          </div>

          <div v-else-if="isLoadingManifest && manifestEntries.length === 0" data-test="manifest-loading" class="flex items-center justify-center px-4 py-12">
            <Spinner />
          </div>

          <div v-else-if="manifestEntries.length === 0" class="flex flex-col items-center justify-center px-4 py-12">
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
            <div class="px-4 pt-4 pb-3 border-b border-slate-200 dark:border-slate-700">
              <div class="flex flex-col gap-4 md:flex-row md:items-end md:justify-between">
                <BundleCompareSelect
                  v-model="selectedCompareVersion"
                  :app-id="packageId"
                  :current-version-id="id"
                  :label="t('manifest-compare-label')"
                  :none-label="t('manifest-compare-none')"
                  :latest-label="t('manifest-compare-latest')"
                  :results-label="t('manifest-compare-results')"
                  :search-placeholder="t('search-by-name-or-bundle-id')"
                  :no-results-label="t('no-versions-found')"
                  :disabled="loading"
                  :show-spinner="tableLoading"
                />

                <!-- Summary cards: show different layout when comparing vs not -->
                <div v-if="!compareVersionId" class="grid w-full grid-cols-2 gap-4 text-right md:w-auto md:text-left">
                  <div class="rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-xs text-slate-600 dark:border-white/10 dark:bg-white/[0.03] dark:text-slate-300">
                    <div class="uppercase tracking-wide">
                      {{ t('manifest-summary-files') }}
                    </div>
                    <div class="text-lg font-semibold text-slate-900 dark:text-white">
                      {{ manifestEntries.length }}
                    </div>
                  </div>
                  <div class="rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-xs text-slate-600 dark:border-white/10 dark:bg-white/[0.03] dark:text-slate-300">
                    <div class="uppercase tracking-wide">
                      {{ t('size') }}
                    </div>
                    <div class="text-lg font-semibold text-slate-900 dark:text-white">
                      {{ totalBundleSizeLabel }}
                    </div>
                  </div>
                </div>

                <!-- Comparison mode: show download vs unchanged stats -->
                <div v-else-if="!compareLoadError" class="grid w-full grid-cols-2 gap-3 text-right md:w-auto md:grid-cols-4 md:text-left">
                  <!-- To download -->
                  <div class="rounded-lg border border-emerald-200 bg-emerald-50 px-3 py-2 text-xs text-emerald-700 dark:border-emerald-800 dark:bg-emerald-950 dark:text-emerald-300">
                    <div class="uppercase tracking-wide">
                      {{ t('manifest-to-download') }}
                    </div>
                    <div class="text-lg font-semibold text-emerald-900 dark:text-emerald-100">
                      {{ diffEntries.length }} {{ t('manifest-files-short') }}
                    </div>
                    <div class="text-sm font-medium">
                      {{ downloadSizeLabel }}
                    </div>
                  </div>
                  <!-- Already cached / unchanged -->
                  <div class="rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-xs text-slate-600 dark:border-white/10 dark:bg-white/[0.03] dark:text-slate-300">
                    <div class="uppercase tracking-wide">
                      {{ t('manifest-already-cached') }}
                    </div>
                    <div class="text-lg font-semibold text-slate-900 dark:text-white">
                      {{ unchangedEntries.length }} {{ t('manifest-files-short') }}
                    </div>
                    <div class="text-sm font-medium">
                      {{ unchangedSizeLabel }}
                    </div>
                  </div>
                  <!-- Total bundle -->
                  <div class="col-span-2 rounded-xl border border-slate-200 bg-white px-3 py-2 text-xs text-slate-500 dark:border-white/10 dark:bg-slate-800/60 dark:text-slate-400 md:col-span-2">
                    <div class="uppercase tracking-wide">
                      {{ t('manifest-total-bundle') }}
                    </div>
                    <div class="text-base font-semibold text-slate-700 dark:text-slate-200">
                      {{ manifestEntries.length }} {{ t('manifest-files-short') }} · {{ totalBundleSizeLabel }}
                    </div>
                  </div>
                </div>
              </div>
              <div
                v-if="compareVersionId && !tableLoading && compareLoadError"
                role="alert"
                data-test="manifest-compare-error"
                class="mt-3 flex flex-wrap items-center justify-between gap-3 rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800 dark:border-red-500/30 dark:bg-red-500/10 dark:text-red-200"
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
              <p v-if="compareStatusMessage" class="mt-2 text-xs text-slate-500 dark:text-slate-400">
                {{ compareStatusMessage }}
              </p>
              <p v-if="selectedCompareVersion && !compareLoadError" class="mt-1 text-xs text-slate-500 dark:text-slate-400">
                {{ t('manifest-download-estimate-note') }}
              </p>
            </div>

            <div v-if="!compareLoadError" class="px-2 pb-2 relative">
              <DataTable
                v-model:search="search" v-model:current-page="currentPage" v-model:columns="columns"
                :total="total" :element-list="sortedEntries"
                :is-loading="tableLoading"
                :auto-reload="false"
                :search-placeholder="t('search-by-name')"
                @reload="reloadManifest"
                @reset="reloadManifest"
              />
              <div
                v-if="tableLoading"
                class="absolute inset-0 flex items-center justify-center bg-white/70 dark:bg-slate-900/70"
              >
                <Spinner size="w-10 h-10" />
              </div>
            </div>
          </template>
        </div>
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
        <button type="button" class="mt-4 text-white d-btn d-btn-primary" @click="router.push(`/app/${packageId}/bundles`)">
          {{ t('back-to-bundles') }}
        </button>
      </template>
    </EmptyState>
  </div>
</template>

<route lang="yaml">
meta:
  layout: app
</route>
