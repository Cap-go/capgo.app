<script setup lang="ts">
import type { Ref } from 'vue'
import type { TableColumn } from '../comp_def'
import { useTimeoutFn } from '@vueuse/core'
import { computed, h, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { useRoute, useRouter } from 'vue-router'
import { toast } from 'vue-sonner'
import LogMetadataPopover from '~/components/tables/LogMetadataPopover.vue'
import { getConsoleApiHost, useConsole } from '~/services/console'
import { formatDate } from '~/services/date'
import { getDateRangeForPreset, getTimeWindowPageRange, TABLE_DATE_RANGE_DEFAULT } from '~/services/dateRange'
import { getLogDocUrl } from '~/services/logDocLinks'
import { extractLogOriginalMessage, logRowDisplayMetadata, parseLogVersionName } from '~/services/logTableDisplay'
import { actionToFilter, createActionFilterState, failureActionFilterKeys, filterToAction, observeActionFilterKeys, updateActionFilterKeys } from '~/services/statsActions'

const props = defineProps<{
  deviceId?: string
  appId?: string
  actions?: string[]
}>()

interface LogData {
  app_id: string
  device_id: string
  action: string
  version_name: string
  version?: number
  metadata?: Record<string, string> | string | null
  created_at: string
}
type Element = LogData & { originalMessage: string | null, displayMetadata: Record<string, string> | null }

function displayRow(row: LogData): Element {
  const metadata = logRowDisplayMetadata(row.version_name, row.metadata)
  return { ...row, displayMetadata: metadata, originalMessage: extractLogOriginalMessage(metadata) }
}

function getActiveOrder(columns: TableColumn[]) {
  return columns
    .filter(col => typeof col.sortable === 'string')
    .map(col => ({ key: col.key, sortable: col.sortable }))
}

const columns: Ref<TableColumn[]> = ref<TableColumn[]>([])
const router = useRouter()
const route = useRoute()
const { t } = useI18n()
const capgo = useConsole()
const search = ref('')
const elements = ref<Element[]>([])
const isLoading = ref(false)
const isExporting = ref(false)
const currentPage = ref(1)

// Initialize date range from query parameters if provided, otherwise table default.
function initializeDateRange(): [Date, Date] {
  const startParam = route.query.start
  const endParam = route.query.end

  if (startParam && endParam && typeof startParam === 'string' && typeof endParam === 'string') {
    try {
      const startDate = new Date(startParam)
      const endDate = new Date(endParam)

      // Validate dates
      if (!Number.isNaN(startDate.getTime()) && !Number.isNaN(endDate.getTime())) {
        return [startDate, endDate]
      }
    }
    catch (error) {
      console.warn('Invalid date parameters in URL:', error)
    }
  }

  const initial = getDateRangeForPreset(TABLE_DATE_RANGE_DEFAULT)
  return [initial.start, initial.end]
}

const range = ref<[Date, Date]>(initializeDateRange())
const filterShortcuts = [
  { label: 'filter-shortcut-all-fail', filters: failureActionFilterKeys },
  { label: 'filter-shortcut-updates', filters: updateActionFilterKeys },
  { label: 'filter-shortcut-observe', filters: observeActionFilterKeys },
]
let latestDataRequest = 0
let activeRead: AbortController | undefined
const actionFilters = ref<Record<string, boolean>>(createActionFilterState())
function formatAction(elem: Element): string {
  const filterKey = actionToFilter[elem.action]
  return filterKey ? t(filterKey) : elem.action
}

// Initialize action filters from URL query parameter
function initializeActionFilters(): void {
  const actionParams = [route.query.action]
    .flat()
    .filter((action): action is string => typeof action === 'string')

  actionParams.forEach((action) => {
    const filterKey = actionToFilter[action]
    if (filterKey && actionFilters.value[filterKey] !== undefined) {
      actionFilters.value[filterKey] = true
    }
  })
}

// Compute active actions based on filters
const activeActions = computed(() => {
  const actions: string[] = []
  for (const [filterKey, enabled] of Object.entries(actionFilters.value)) {
    if (enabled && filterToAction[filterKey]) {
      actions.push(filterToAction[filterKey])
    }
  }
  // If props.actions is provided, use those instead (for backward compatibility)
  if (props.actions?.length) {
    return props.actions
  }
  // If no filters are selected, return undefined to get all actions
  return actions.length > 0 ? actions : undefined
})

const paginatedRange = computed(() => {
  const rangeStart = range.value ? range.value[0].getTime() : undefined
  const rangeEnd = range.value ? range.value[1].getTime() : undefined

  if (rangeStart !== undefined && rangeEnd !== undefined)
    return getTimeWindowPageRange(rangeStart, rangeEnd, currentPage.value)

  return {
    rangeStart,
    rangeEnd,
  }
})

async function getData(options: { append?: boolean } = {}) {
  const append = options.append ?? true
  const requestId = ++latestDataRequest
  activeRead?.abort()
  const controller = new AbortController()
  activeRead = controller
  isLoading.value = true
  try {
    const { data: currentSession } = await capgo.auth.getSession()!
    if (requestId !== latestDataRequest || !currentSession.session)
      return
    const currentJwt = currentSession.session.access_token

    try {
      const response = await fetch(`${getConsoleApiHost()}/private/stats`, {
        method: 'POST',
        signal: controller.signal,
        headers: {
          'Content-Type': 'application/json',
          'authorization': `Bearer ${currentJwt ?? ''}`,
        },
        body: JSON.stringify({
          appId: props.appId,
          devicesId: props.deviceId ? [props.deviceId] : undefined,
          search: search.value ? search.value : undefined,
          order: getActiveOrder(columns.value),
          rangeStart: paginatedRange.value.rangeStart,
          rangeEnd: paginatedRange.value.rangeEnd,
          actions: activeActions.value,
        }),
      })

      if (requestId !== latestDataRequest)
        return

      if (!response.ok) {
        console.log('Cannot get stats', response.status)
        toast.error(t('something-went-wrong-try-again-later'))
        return
      }

      const dataD = await response.json() as LogData[]
      if (requestId !== latestDataRequest)
        return

      if (append)
        elements.value.push(...dataD.map(displayRow))
      else
        elements.value = dataD.map(displayRow)
    }
    catch (err) {
      if (requestId !== latestDataRequest)
        return
      console.log('Cannot get devices', err)
      toast.error(t('something-went-wrong-try-again-later'))
    }
  }
  catch (error) {
    if (requestId !== latestDataRequest)
      return
    console.error(error)
    toast.error(t('something-went-wrong-try-again-later'))
  }
  finally {
    if (requestId === latestDataRequest) {
      activeRead = undefined
      isLoading.value = false
    }
  }
}

function downloadText(filename: string, content: string, mime: string) {
  const blob = new Blob([content], { type: mime })
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  document.body.appendChild(a)
  a.click()
  a.remove()
  URL.revokeObjectURL(url)
}

async function exportCsv() {
  if (isExporting.value)
    return
  isExporting.value = true
  const loadingToastId = toast.loading(t('exporting-logs'))
  try {
    const { data: currentSession } = await capgo.auth.getSession()!
    if (!currentSession.session) {
      toast.dismiss(loadingToastId)
      toast.error(t('not-logged-in'))
      return
    }
    const currentJwt = currentSession.session.access_token

    const response = await fetch(`${getConsoleApiHost()}/private/stats/export`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'authorization': `Bearer ${currentJwt ?? ''}`,
      },
      body: JSON.stringify({
        appId: props.appId,
        devicesId: props.deviceId ? [props.deviceId] : undefined,
        search: search.value ? search.value : undefined,
        order: getActiveOrder(columns.value),
        rangeStart: range.value?.[0]?.toISOString(),
        rangeEnd: range.value?.[1]?.toISOString(),
        actions: activeActions.value,
        format: 'csv',
        limit: 10_000,
      }),
    })

    if (!response.ok) {
      const err = (await response.json().catch(() => ({}))) as { message?: string }
      toast.dismiss(loadingToastId)
      toast.error(err?.message || t('export-failed'))
      return
    }

    const data = await response.json() as { csv: string, filename: string, contentType: string }
    if (!data.csv || !data.filename) {
      toast.dismiss(loadingToastId)
      toast.error(t('export-failed'))
      return
    }

    downloadText(data.filename, data.csv, data.contentType || 'text/csv; charset=utf-8')
    toast.dismiss(loadingToastId)
    toast.success(t('export-ready'))
  }
  catch (error) {
    console.error(error)
    toast.dismiss(loadingToastId)
    toast.error(t('export-failed'))
  }
  finally {
    isExporting.value = false
  }
}
async function refreshData() {
  try {
    currentPage.value = 1
    await getData({ append: false })
  }
  catch (error) {
    console.error(error)
  }
}
const { start: debouncedRefreshData } = useTimeoutFn(refreshData, 700, { immediate: false })

onBeforeUnmount(() => {
  latestDataRequest += 1
  activeRead?.abort()
})

columns.value = [
  {
    label: t('created-at'),
    key: 'created_at',
    mobile: true,
    class: 'w-[15%] whitespace-nowrap md:px-3!',
    sortable: 'desc',
    displayFunction: (elem: Element) => formatDate(elem.created_at ?? ''),
  },
  {
    label: t('device-id'),
    key: 'device_id',
    class: 'w-[28%] overflow-hidden truncate',
    mobile: true,
    sortable: true,
    head: true,
  },
  {
    label: t('version'),
    key: 'version_name',
    class: 'w-[16%] max-w-0 overflow-hidden md:px-3!',
    mobile: false,
    sortable: false,
    renderFunction: (elem: Element) => {
      const version = parseLogVersionName(elem.version_name).version
      return h('span', {
        'class': 'block truncate',
        'title': elem.version_name,
        'data-test': 'log-row-version',
      }, version)
    },
  },
  {
    label: t('action'),
    key: 'action',
    mobile: true,
    class: 'w-[41%] min-w-0 overflow-hidden',
    sortable: true,
    head: true,
    renderFunction: (elem: Element) => {
      const actionLabel = formatAction(elem)
      const actionKey = elem.action
      const { displayMetadata: metadata, originalMessage } = elem
      const showKeyOnHover = actionLabel !== actionKey
      return h('div', { class: 'group flex w-full min-w-0 flex-col gap-0.5' }, [
        h('div', { class: 'flex w-full min-w-0 items-center gap-1.5' }, [
          h('a', {
            'href': getLogDocUrl(actionKey),
            'target': '_blank',
            'rel': 'noopener noreferrer',
            'title': actionKey,
            'class': 'block min-w-0 flex-1 truncate font-medium hover:underline',
            'data-test': 'log-row-action',
          }, [
            h('span', {
              'class': showKeyOnHover ? 'group-hover:hidden group-focus-within:hidden' : undefined,
              'data-test': 'log-row-action-name',
            }, actionLabel),
            showKeyOnHover
              ? h('span', {
                  'class': 'hidden font-mono group-hover:inline group-focus-within:inline',
                  'data-test': 'log-row-action-key',
                }, actionKey)
              : null,
          ]),
          metadata
            ? h(LogMetadataPopover, { metadata })
            : null,
        ]),
        originalMessage
          ? h('span', {
              'class': 'block min-w-0 break-all text-xs text-slate-500 dark:text-slate-400',
              'title': originalMessage,
              'data-test': 'log-row-original-error',
            }, originalMessage)
          : null,
      ])
    },
  },
]

// TableLog emits `reload` only from "Load older" after decrementing currentPage.
// Do not reset the page here — that pinned logs on the first window forever.
async function loadOlder() {
  try {
    await getData({ append: true })
  }
  catch (error) {
    console.error(error)
  }
}
async function openOneVersion(one: Element) {
  if (props.deviceId || !props.appId)
    return
  if (!one.version) {
    const loadingToastId = toast.loading(t('loading-version'))
    // Extract version from composite format if present (e.g., "1.2.3:main.js" -> "1.2.3")
    const parsed = parseLogVersionName(one.version_name)
    const versionName = parsed.version

    const { data: versionRecord, error } = await capgo
      .from('app_versions')
      .select('id')
      .eq('app_id', props.appId)
      .eq('name', versionName)
      .single()
    if (error || !versionRecord?.id) {
      toast.dismiss(loadingToastId)
      toast.error(t('cannot-find-version'))
      return
    }
    one.version = versionRecord.id
    toast.dismiss(loadingToastId)
  }
  if (one.version)
    router.push(`/app/${props.appId}/bundle/${one.version}`)
  else
    toast.error(t('version-name-missing'))
}
async function openOne(one: Element) {
  if (props.deviceId || !props.appId)
    return
  router.push(`/app/${props.appId}/device/${one.device_id}`)
}

const resolvedColumns = computed<TableColumn[]>(() => {
  const canNavigate = !props.deviceId && Boolean(props.appId)
  return columns.value.map((col) => {
    if (col.key === 'device_id') {
      return {
        ...col,
        to: canNavigate ? (elem: Element) => `/app/${props.appId}/device/${elem.device_id}` : undefined,
        onClick: canNavigate ? (elem: Element) => openOne(elem) : undefined,
      }
    }
    if (col.key === 'version_name') {
      return {
        ...col,
        to: canNavigate ? (elem: Element) => (elem.version ? `/app/${props.appId}/bundle/${elem.version}` : null) : undefined,
        onClick: canNavigate ? (elem: Element) => openOneVersion(elem) : undefined,
      }
    }
    return col
  })
})

function onUpdateColumns(nextColumns: TableColumn[]) {
  columns.value = columns.value.map((col, index) => ({
    ...col,
    sortable: nextColumns[index]?.sortable ?? col.sortable,
  }))
}
onMounted(() => {
  // TableLog has already restored URL sort, search and range by this point.
  // Subscribe only after all initial values are in place.
  initializeActionFilters()
  watch([columns, search, range, () => props.appId, () => props.deviceId, () => props.actions], refreshData, { deep: true })
  watch(actionFilters, () => debouncedRefreshData(), { deep: true })
  void refreshData()
})
</script>

<template>
  <div>
    <TableLog
      v-model:filters="actionFilters"
      v-model:current-page="currentPage"
      v-model:search="search"
      v-model:range="range"
      :columns="resolvedColumns"
      :element-list="elements"
      filter-text="filter-actions"
      :filter-shortcuts="filterShortcuts"
      :is-loading="isLoading"
      :exportable="true"
      :export-loading="isExporting"
      :auto-reload="false"
      :fixed-layout="true"
      :app-id="props.appId ?? ''"
      :search-placeholder="deviceId ? t('search-by-device-id-0') : t('search-by-device-id-')"
      @update:columns="onUpdateColumns"
      @reload="loadOlder()" @reset="refreshData()" @export="exportCsv()"
    />
  </div>
</template>
