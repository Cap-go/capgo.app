<script setup lang="ts">
import type { TableColumn } from '../comp_def'
import type { DateRangePreset } from '~/services/dateRange'
import type { DeviceDataCollection } from '~/services/deviceDataCollection'
import type { Database } from '~/types/database.types'
import { computed, h, nextTick, onMounted, onUnmounted, ref, useTemplateRef, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { useRouter } from 'vue-router'
import { toast } from 'vue-sonner'
import ChannelOverrideRetentionNotice from '~/components/ChannelOverrideRetentionNotice.vue'
import DateRangePicker from '~/components/DateRangePicker.vue'
import IconInformationCircle from '~/icons/info.svg?component'
import IconSmartphone from '~/icons/smartphone.svg?component'
import { getConsoleApiHost, useConsole } from '~/services/console'
import { formatDate } from '~/services/date'
import {
  DEVICES_TABLE_DATE_RANGE_DEFAULT,
  getDateRangeForPreset,
  getTableDateRangeSignature,
  shouldRecountOnTableReload,
} from '~/services/dateRange'
import { DEFAULT_DEVICE_DATA_COLLECTION } from '~/services/deviceDataCollection'
import { DeviceCountCache, planDevicePageFetch, plannedDevicePage } from '~/services/devicePagination'
import { formatDeviceJson } from '~/utils/deviceExport'
import DeviceExportWorker from '~/utils/deviceExport.worker?worker'
import BundleMultiFilter from './BundleMultiFilter.vue'
import VersionCompareField from './VersionCompareField.vue'

type VersionCompareOp = 'eq' | 'gt' | 'gte' | 'lt' | 'lte'
type BundleCompareOp = VersionCompareOp | 'in'

const props = defineProps<{
  appId: string
  ids?: string[]
  /** Only devices forced to this channel; resolved by the API, never downloaded. */
  overrideChannelId?: number
  versionName?: string
  showAddButton?: boolean
  channel?: unknown
  deviceDataCollection?: DeviceDataCollection
}>()

const emit = defineEmits(['addDevice'])

const collection = computed(() => props.deviceDataCollection ?? DEFAULT_DEVICE_DATA_COLLECTION)
const showPlatformColumn = computed(() => collection.value.platform || collection.value.os_version)
const showPlatformFilter = computed(() => collection.value.platform)
const showOsVersionFilter = computed(() => collection.value.os_version)

// TODO: delete the old version check when all devices uses the new version system
type Device = Database['public']['Tables']['devices']['Row']
type PlatformOs = Database['public']['Enums']['platform_os']
interface DateRangePickerHandle {
  openPicker: (invoker?: HTMLElement) => Promise<void>
  togglePicker: (invoker?: HTMLElement) => void
}

const { t } = useI18n()
const capgo = useConsole()
const router = useRouter()
const total = ref(0)
const unfilteredTotal = ref<number | null>(null)
const search = ref('')
const elements = ref<Device[]>([])
const isLoading = ref(true)
const currentPage = ref(1)
const previousPage = ref(1)
const nextCursor = ref<string | undefined>(undefined)
const hasMore = ref(false)
const pageStartCursor = ref<Map<number, string | null | undefined>>(new Map([[1, undefined]]))
let appSwitchToken = 0
const activeLoadId = ref(0)
const lastQuerySignature = ref('')
const filters = ref({
  Override: false,
  CustomId: false,
})
const initialRange = getDateRangeForPreset(DEVICES_TABLE_DATE_RANGE_DEFAULT)
const dateRange = ref<[Date, Date] | null>([initialRange.start, initialRange.end])
const dateRangeMode = ref<DateRangePreset>(DEVICES_TABLE_DATE_RANGE_DEFAULT)
const selectedPlatform = ref<'' | PlatformOs>('')
const selectedDefaultChannel = ref('')
const channelNames = ref<string[]>([])
const selectedVersionNames = ref<string[]>(props.versionName ? [props.versionName] : [])
const bundleCompareOp = ref<BundleCompareOp>('in')
const osVersionOp = ref<VersionCompareOp>('gte')
const osVersionValue = ref('')
const isExporting = ref(false)
const bundleNames = ref<string[]>([])
const dateRangePickerRef = ref<DateRangePickerHandle>()
const skipFilterReload = ref(false)
const offset = 10
// Count without the date range, keyed by the other filters (see recountDevices).
const unfilteredCountCache = new DeviceCountCache()
function hasVersionDigits(value: string | undefined) {
  return Boolean(value && /\d/.test(value.trim()))
}
const activeExtraFilters = computed(() => {
  const bundleActive = bundleCompareOp.value === 'in'
    ? selectedVersionNames.value.length > 0
    : hasVersionDigits(selectedVersionNames.value[0])
  return ((showPlatformFilter.value && selectedPlatform.value) ? 1 : 0)
    + (selectedDefaultChannel.value ? 1 : 0)
    + (bundleActive ? 1 : 0)
    + ((showOsVersionFilter.value && hasVersionDigits(osVersionValue.value)) ? 1 : 0)
})
const bundleRangeValue = computed({
  get: () => selectedVersionNames.value[0] ?? '',
  set: (value: string) => {
    const trimmed = value.trim()
    selectedVersionNames.value = trimmed ? [trimmed] : []
  },
})
const platformOptions = computed(() => [
  { value: '' as const, label: t('all-platforms') },
  { value: 'ios' as const, label: t('platform-ios') },
  { value: 'android' as const, label: t('platform-android') },
  { value: 'electron' as const, label: t('platform-electron') },
])
const hiddenByTimeFilterCount = computed(() => {
  if (unfilteredTotal.value === null)
    return 0
  return Math.max(0, unfilteredTotal.value - total.value)
})

function clearExtraFilters() {
  // Values only — DataTable clear emits a filters update that triggers the single reload.
  // Keep skipFilterReload true until the next tick so platform/bundle watchers do not
  // schedule a second reload in the same clear action.
  skipFilterReload.value = true
  selectedPlatform.value = ''
  selectedDefaultChannel.value = ''
  selectedVersionNames.value = []
  bundleCompareOp.value = 'in'
  osVersionOp.value = 'gte'
  osVersionValue.value = ''
  nextTick(() => {
    skipFilterReload.value = false
  })
}

function openDateRangePicker(event: MouseEvent) {
  dateRangePickerRef.value?.togglePicker(event.currentTarget as HTMLElement)
}

function onDateRangeApply(payload: { start: Date, end: Date, mode: DateRangePreset }) {
  // Apply payload first so refresh does not race v-model flush and keep the old window.
  dateRangeMode.value = payload.mode
  dateRange.value = [payload.start, payload.end]
  void refreshData({ keepCountCache: true })
}

function clearDeviceViewFilters(clearFilters: () => void) {
  cancelScheduledReload()
  clearFilters()
}

const columnSort = ref<Record<string, TableColumn['sortable']>>({})

function platformDisplay(elem: Device) {
  const parts: string[] = []
  if (collection.value.platform && elem.platform)
    parts.push(elem.platform)
  if (collection.value.os_version && elem.os_version)
    parts.push(elem.os_version)
  return parts.join(' ')
}

const columns = computed<TableColumn[]>({
  get() {
    const cols: TableColumn[] = [
      {
        label: t('device-id'),
        key: 'device_id',
        class: 'truncate max-w-10',
        mobile: true,
        head: true,
        sortable: false,
        to: (elem: Device) => `/app/${props.appId}/device/${elem.device_id}`,
        onClick: (elem: Device) => openOne(elem),
        renderFunction: (item) => {
          const customId = item.custom_id?.trim()
          return h('div', { class: 'flex flex-col text-slate-800 dark:text-white' }, [
            h('div', { class: 'truncate font-medium' }, customId || item.device_id),
            customId
              ? h('div', { class: 'text-xs text-slate-500 dark:text-gray-400 truncate' }, item.device_id)
              : null,
          ])
        },
      },
      {
        label: t('updated-at'),
        key: 'updated_at',
        mobile: false,
        sortable: 'desc',
        displayFunction: (elem: Device) => formatDate(elem.updated_at ?? ''),
      },
    ]
    if (showPlatformColumn.value) {
      cols.push({
        label: t('platform'),
        key: 'platform',
        mobile: true,
        head: true,
        sortable: false,
        displayFunction: platformDisplay,
      })
    }
    cols.push({
      label: t('bundle'),
      key: 'version_name',
      mobile: true,
      head: true,
      sortable: false,
      displayFunction: (elem: Device) => elem.version_name ?? elem.version ?? t('unknown'),
      to: (elem: Device) => (props.appId && elem.version ? `/app/${props.appId}/bundle/${elem.version}` : null),
      onClick: (elem: Device) => openOneVersion(elem),
    })
    return cols.map(col => ({
      ...col,
      sortable: columnSort.value[col.key] ?? col.sortable,
    }))
  },
  set(next) {
    columnSort.value = Object.fromEntries(next.map(col => [col.key, col.sortable]))
  },
})

function getActiveOrder(columns: TableColumn[]) {
  return columns
    .filter(col => typeof col.sortable === 'string')
    .map(col => ({ key: col.key, sortable: col.sortable }))
}

function getSearchTerm() {
  const trimmed = search.value.trim()
  return trimmed.length ? trimmed : undefined
}

function getDateRangePayload() {
  // Always use the frozen session bounds. Recomputing rolling presets from
  // `now` on each page fetch desyncs API filters from cached cursors.
  if (!dateRange.value)
    return {}
  return {
    updated_at_gt: dateRange.value[0].toISOString(),
    updated_at_lte: dateRange.value[1].toISOString(),
  }
}

function snapRollingDateRangeBounds() {
  if (dateRangeMode.value === 'custom')
    return
  const rolling = getDateRangeForPreset(dateRangeMode.value)
  dateRange.value = [rolling.start, rolling.end]
}

function getVersionNameFilter(): string[] | undefined {
  return selectedVersionNames.value.length ? [...selectedVersionNames.value] : undefined
}

function getPlatformFilter(): PlatformOs | undefined {
  return selectedPlatform.value || undefined
}

function getDefaultChannelFilter(): string | undefined {
  return selectedDefaultChannel.value || undefined
}

function getOsVersionFilter() {
  const value = osVersionValue.value.trim()
  if (!value || !/\d/.test(value))
    return {}
  return {
    osVersion: value,
    osVersionOp: osVersionOp.value,
  }
}

function getBundleFilterPayload() {
  const names = getVersionNameFilter()
  if (bundleCompareOp.value === 'in')
    return { versionNames: names, versionNameOp: undefined as undefined }
  const value = names?.[0]
  if (!value || !/\d/.test(value))
    return { versionNames: undefined, versionNameOp: undefined as undefined }
  return { versionNames: [value], versionNameOp: bundleCompareOp.value }
}

function getDevicesFilterBody() {
  return {
    ...getBundleFilterPayload(),
    ...(showOsVersionFilter.value ? getOsVersionFilter() : {}),
    platform: showPlatformFilter.value ? getPlatformFilter() : undefined,
    defaultChannel: getDefaultChannelFilter(),
  }
}

function getQuerySignature() {
  const bundle = getBundleFilterPayload()
  const os = getOsVersionFilter()
  return JSON.stringify({
    appId: props.appId,
    versionNames: bundle.versionNames ?? [],
    versionNameOp: bundle.versionNameOp ?? 'in',
    osVersion: os.osVersion ?? '',
    osVersionOp: os.osVersionOp ?? osVersionOp.value,
    platform: getPlatformFilter() ?? '',
    defaultChannel: getDefaultChannelFilter() ?? '',
    search: getSearchTerm(),
    order: getActiveOrder(columns.value),
    override: filters.value.Override,
    customIdMode: filters.value.CustomId,
    ids: props.ids ? [...props.ids].sort().join(',') : '',
    overrideChannelId: props.overrideChannelId ?? '',
    // Stable mode identity — not rolling ISO bounds that move every millisecond.
    dateRange: getTableDateRangeSignature(dateRangeMode.value, dateRange.value),
  })
}

async function loadBundleNames(token: number) {
  const appId = props.appId
  if (!appId)
    return

  const { data, error } = await capgo
    .from('app_versions')
    .select('name')
    .eq('app_id', appId)
    .eq('deleted', false)
    .order('created_at', { ascending: false })
    .limit(200)

  // Ignore stale responses if the user switched apps while the query was in flight.
  if (appId !== props.appId || token !== appSwitchToken)
    return

  const names = error || !data ? [] : [...new Set(data.map(row => row.name).filter(Boolean))]
  const selected = getVersionNameFilter() ?? []
  for (const name of selected) {
    if (!names.includes(name))
      names.unshift(name)
  }
  bundleNames.value = names
  return !error && !!data
}

async function loadChannelNames(token: number) {
  const appId = props.appId
  if (!appId)
    return

  const { data, error } = await capgo
    .from('channels')
    .select('name')
    .eq('app_id', appId)
    .order('name', { ascending: true })
    .limit(200)

  // Ignore stale responses if the user switched apps while the query was in flight.
  if (appId !== props.appId || token !== appSwitchToken)
    return

  const names = error || !data ? [] : [...new Set(data.map(row => row.name).filter(Boolean))]
  const selected = selectedDefaultChannel.value
  if (selected && !names.includes(selected))
    names.unshift(selected)
  channelNames.value = names
  return !error && !!data
}

// Override filters are resolved by the API from channel_devices; the console
// never downloads every forced device id just to post them back.
function getDeviceIdsFilterBody() {
  return {
    ...(props.ids?.length ? { devicesId: props.ids } : {}),
    ...(filters.value.Override ? { overrides: true } : {}),
    ...(props.overrideChannelId !== undefined ? { overrideChannelId: props.overrideChannelId } : {}),
  }
}

/** Device count for the current filters, or null when the request failed. */
async function countDevices(options?: { includeDateRange?: boolean }): Promise<number | null> {
  // Snapshot the filters before awaiting, so the body matches the filters the
  // caller saw (and the count cache key it computed).
  const body = JSON.stringify({
    count: true,
    appId: props.appId,
    ...getDevicesFilterBody(),
    ...getDeviceIdsFilterBody(),
    search: getSearchTerm(),
    order: getActiveOrder(columns.value),
    customIdMode: filters.value.CustomId,
    ...(options?.includeDateRange === false ? {} : getDateRangePayload()),
  })
  const { data: currentSession } = await capgo.auth.getSession()!
  if (!currentSession.session)
    return null

  const currentJwt = currentSession.session.access_token

  try {
    const response = await fetch(`${getConsoleApiHost()}/private/devices`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'authorization': `Bearer ${currentJwt ?? ''}`,
      },
      body,
    })

    if (!response.ok) {
      console.log('Cannot get devices', response.status)
      return null
    }

    const dataD = await response.json() as { count: number }
    return dataD.count
  }
  catch (err) {
    console.log('Cannot get devices', err)
    return null
  }
}

function getUnfilteredCountKey() {
  const signature = JSON.parse(getQuerySignature()) as Record<string, unknown>
  // The order never changes a count, and this count ignores the date range.
  delete signature.dateRange
  delete signature.order
  return JSON.stringify(signature)
}

async function recountDevices(loadId: number) {
  // The count without the date range only depends on the other filters, so a
  // date range change (or a filter set seen before) reuses it.
  const unfilteredKey = getUnfilteredCountKey()
  const cachedAllCount = unfilteredCountCache.get(unfilteredKey)
  const [filteredCount, allCount] = await Promise.all([
    countDevices(),
    cachedAllCount ?? countDevices({ includeDateRange: false }),
  ])
  if (loadId !== activeLoadId.value)
    return
  // Cache successful counts only (a zero included), so a failure is retried.
  if (cachedAllCount === undefined && allCount !== null)
    unfilteredCountCache.set(unfilteredKey, allCount)
  total.value = filteredCount ?? 0
  unfilteredTotal.value = allCount ?? 0
}

interface DevicesResponse {
  data: Device[]
  nextCursor?: string
  hasMore: boolean
}

function clearPaginationState() {
  pageStartCursor.value = new Map([[1, undefined]])
  nextCursor.value = undefined
  hasMore.value = false
}

function resetTablePagination(options: { snapRolling?: boolean } = {}) {
  if (options.snapRolling)
    snapRollingDateRangeBounds()
  currentPage.value = 1
  previousPage.value = 1
  clearPaginationState()
  elements.value.length = 0
  lastQuerySignature.value = getQuerySignature()
}

let loadingPage = 1

// Wait for DataTable to restore its URL controls. It already debounces typing,
// so a second timer here would only delay mount, paging and sorting.
onMounted(() => {
  watch([currentPage, search, filters, () => JSON.stringify(getActiveOrder(columns.value))], () => {
    // Programmatic resets and page clamps already have a read in flight.
    if (currentPage.value === loadingPage && getQuerySignature() === lastQuerySignature.value)
      return
    cancelScheduledReload()
    void reload()
  }, { immediate: true })
})

async function reload() {
  const loadId = ++activeLoadId.value
  isLoading.value = true
  try {
    const requestedPage = currentPage.value
    loadingPage = requestedPage
    if (!lastQuerySignature.value && requestedPage > 1) {
      // A restored deep link needs the count first to clamp its offset.
      lastQuerySignature.value = getQuerySignature()
      await recountDevices(loadId)
      if (loadId !== activeLoadId.value)
        return
      await getData(loadId)
      if (loadId === activeLoadId.value)
        previousPage.value = currentPage.value
      return
    }
    const querySignature = getQuerySignature()
    const filtersChanged = lastQuerySignature.value !== querySignature
    const shouldRecount = shouldRecountOnTableReload({
      filtersChanged,
      previousPage: previousPage.value,
      requestedPage,
    })
    if (filtersChanged) {
      // Keep frozen date bounds; only drop cursors / page for the new filters.
      resetTablePagination()
    }

    if (shouldRecount) {
      // Toolbar reload (not a page change): snap rolling bounds and drop
      // cursors so the new window cannot reuse stale page offsets.
      if (!filtersChanged) {
        resetTablePagination({ snapRolling: true })
        // Same filters reloaded on purpose: recount instead of reusing the cache.
        unfilteredCountCache.clear()
      }
      // Both resets target page one, which never needs a count to clamp it.
      await Promise.all([recountDevices(loadId), getData(loadId)])
    }
    else {
      await getData(loadId)
    }
    if (loadId === activeLoadId.value)
      previousPage.value = currentPage.value
  }
  catch (error) {
    console.error(error)
  }
  finally {
    if (loadId === activeLoadId.value)
      isLoading.value = false
  }
}

async function refreshData(options: { keepCountCache?: boolean } = {}) {
  cancelScheduledReload()
  // Explicit refresh (toolbar or app change): counts must be fresh. A date
  // range change keeps the cache: that count ignores the date range.
  if (!options.keepCountCache)
    unfilteredCountCache.clear()
  const loadId = ++activeLoadId.value
  isLoading.value = true
  try {
    resetTablePagination({ snapRolling: true })
    await Promise.all([recountDevices(loadId), getData(loadId)])
    if (loadId === activeLoadId.value)
      previousPage.value = currentPage.value
  }
  catch (error) {
    console.error(error)
  }
  finally {
    if (loadId === activeLoadId.value)
      isLoading.value = false
  }
}

let reloadTimer: ReturnType<typeof setTimeout> | undefined

function cancelScheduledReload() {
  if (!reloadTimer)
    return
  clearTimeout(reloadTimer)
  reloadTimer = undefined
}

function debouncedReload() {
  cancelScheduledReload()
  reloadTimer = setTimeout(() => {
    reloadTimer = undefined
    reload()
  }, 300)
}

onUnmounted(() => {
  cancelScheduledReload()
  activeLoadId.value += 1
})

async function fetchDevicesPage(cursor: string | undefined | null, pageOffset = 0) {
  const searchTerm = getSearchTerm()

  const { data: currentSession } = await capgo.auth.getSession()!
  if (!currentSession.session)
    return
  const currentJwt = currentSession.session.access_token

  const response = await fetch(`${getConsoleApiHost()}/private/devices`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'authorization': `Bearer ${currentJwt ?? ''}`,
    },
    body: JSON.stringify({
      appId: props.appId,
      ...getDevicesFilterBody(),
      ...getDeviceIdsFilterBody(),
      search: searchTerm,
      order: getActiveOrder(columns.value),
      cursor: cursor ?? undefined,
      ...(pageOffset > 0 ? { offset: pageOffset } : {}),
      limit: offset,
      customIdMode: filters.value.CustomId,
      ...getDateRangePayload(),
    }),
  })

  if (!response.ok) {
    console.log('Cannot get devices', response.status)
    return
  }

  return await response.json() as DevicesResponse
}

/**
 * Fetch one page. A page whose start cursor is unknown is reached in one
 * request from the closest known page before it (cursor + offset) instead of
 * walking every page in between. Returns null past the end of the list and
 * undefined when a newer load superseded this one.
 */
async function fetchPageWithLoadId(page: number, loadId: number): Promise<DevicesResponse | null | undefined> {
  const target = Math.max(1, page)
  while (true) {
    const plan = planDevicePageFetch(pageStartCursor.value, target, offset)
    if (!plan)
      return null
    const reachedPage = plannedDevicePage(plan, offset)
    const data = await fetchDevicesPage(plan.cursor, plan.offset)
    if (loadId !== activeLoadId.value)
      return undefined
    if (!data)
      throw new Error(`Failed to fetch devices page ${reachedPage}`)
    pageStartCursor.value.set(reachedPage + 1, data.nextCursor ?? null)
    if (reachedPage >= target)
      return data
    // Jump longer than the offset bound: continue from the page just reached.
  }
}

async function getData(loadId: number) {
  try {
    const requestedPage = Math.max(1, currentPage.value)
    const maxPage = Math.max(1, Math.ceil(total.value / offset))
    const targetPage = Math.min(requestedPage, maxPage)

    loadingPage = targetPage
    if (targetPage !== requestedPage) {
      currentPage.value = targetPage
    }

    const dataD = await fetchPageWithLoadId(targetPage, loadId)
    if (dataD === undefined || loadId !== activeLoadId.value)
      return

    if (dataD === null) {
      elements.value = []
      hasMore.value = false
      nextCursor.value = undefined
      return
    }

    await ensureVersionNames(dataD.data)
    if (loadId !== activeLoadId.value)
      return

    elements.value = dataD.data
    nextCursor.value = dataD.nextCursor
    hasMore.value = dataD.hasMore
  }
  catch (error) {
    console.error(error)
    if (loadId === activeLoadId.value) {
      elements.value = []
      hasMore.value = false
      nextCursor.value = undefined
      toast.error(t('something-went-wrong-try-again-later'))
    }
  }
}

async function openOne(one: Device) {
  router.push(`/app/${props.appId}/device/${one.device_id}`)
}
async function openOneVersion(one: Device) {
  if (!props.appId) {
    toast.error(t('app-id-missing'))
    return
  }

  if (one.version) {
    router.push(`/app/${props.appId}/bundle/${one.version}`)
    return
  }

  const loadingToastId = toast.loading(t('loading-version'))
  const { data: versionRecord, error } = await capgo
    .from('app_versions')
    .select('id')
    .eq('app_id', props.appId)
    .eq('name', one.version_name)
    .single()
  toast.dismiss(loadingToastId)
  if (error || !versionRecord?.id) {
    toast.error(t('cannot-find-version'))
    return
  }
  router.push(`/app/${props.appId}/bundle/${versionRecord.id}`)
}

function handleAddDevice() {
  emit('addDevice')
}

// TODO: delete the old version check when all devices uses the new version system
async function ensureVersionNames(devices: Device[]) {
  const missingName = devices.filter(device => (!device.version_name || device.version_name === '') && typeof device.version === 'number')
  if (!missingName.length)
    return

  const versionIds = [...new Set(missingName.map(device => device.version as number))]
  if (!versionIds.length)
    return

  const { data: versionRecords, error } = await capgo
    .from('app_versions')
    .select('id, name')
    .in('id', versionIds)

  if (error || !versionRecords?.length)
    return

  const versionMap = versionRecords.reduce<Record<number, string>>((acc, record) => {
    acc[record.id] = record.name
    return acc
  }, {})

  missingName.forEach((device) => {
    const id = typeof device.version === 'number' ? device.version : null
    if (id && versionMap[id])
      device.version_name = versionMap[id]
  })
}

// FilterModal mounts its slot only while open. Keep choices across reopens.
const channelSelect = useTemplateRef<HTMLSelectElement>('channelSelect')
let loadedChoicesToken = -1
watch([channelSelect, () => props.appId], async ([select]) => {
  if (!select || loadedChoicesToken === appSwitchToken)
    return
  const token = appSwitchToken
  loadedChoicesToken = token
  const results = await Promise.allSettled([loadBundleNames(token), loadChannelNames(token)])
  if (token === appSwitchToken && results.some(result => result.status === 'rejected' || !result.value))
    loadedChoicesToken = -1
}, { flush: 'post' })

watch(() => props.appId, async (appId) => {
  cancelScheduledReload()
  // Invalidate in-flight reloads, cached counts, and query signature before awaiting.
  const switchToken = ++appSwitchToken
  const loadId = ++activeLoadId.value
  total.value = 0
  unfilteredTotal.value = null
  lastQuerySignature.value = ''
  unfilteredCountCache.clear()
  skipFilterReload.value = true
  selectedPlatform.value = ''
  selectedDefaultChannel.value = ''
  selectedVersionNames.value = props.versionName ? [props.versionName] : []
  bundleCompareOp.value = 'in'
  osVersionOp.value = 'gte'
  osVersionValue.value = ''
  bundleNames.value = []
  channelNames.value = []
  try {
    // Suppress only the filter changes caused by this reset.
    await nextTick()
  }
  finally {
    // Release filter suppression only if this watcher still owns the app switch.
    if (switchToken === appSwitchToken)
      skipFilterReload.value = false
  }
  if (appId !== props.appId || loadId !== activeLoadId.value)
    return
  await refreshData()
})

watch(() => props.versionName, (value) => {
  cancelScheduledReload()
  skipFilterReload.value = true
  bundleCompareOp.value = 'in'
  selectedVersionNames.value = value ? [value] : []
  nextTick(() => {
    skipFilterReload.value = false
    debouncedReload()
  })
})

watch(collection, (flags) => {
  if (!flags.platform)
    selectedPlatform.value = ''
  if (!flags.os_version)
    osVersionValue.value = ''
})

watch([selectedPlatform, selectedDefaultChannel, selectedVersionNames, bundleCompareOp, osVersionOp, osVersionValue], () => {
  if (skipFilterReload.value)
    return
  debouncedReload()
}, { deep: true })

watch(bundleCompareOp, (op, previous) => {
  if (skipFilterReload.value)
    return
  if ((op === 'in') !== (previous === 'in')) {
    selectedVersionNames.value = []
    return
  }
  if (op !== 'in' && selectedVersionNames.value.length > 1)
    selectedVersionNames.value = selectedVersionNames.value.slice(0, 1)
})

function downloadBlob(filename: string, blob: Blob) {
  const url = URL.createObjectURL(blob)
  const a = document.createElement('a')
  a.href = url
  a.download = filename
  document.body.appendChild(a)
  a.click()
  a.remove()
  setTimeout(() => URL.revokeObjectURL(url), 0)
}

async function prepareDeviceJson(body: Blob) {
  // Avoid worker startup for small exports. A Blob can be reused if the worker fails.
  if (body.size < 512 * 1024 || typeof Worker === 'undefined')
    return formatDeviceJson(body)

  let worker: Worker | undefined
  let timeout: ReturnType<typeof setTimeout> | undefined
  try {
    const result = await new Promise<Awaited<ReturnType<typeof formatDeviceJson>>>((resolve, reject) => {
      worker = new DeviceExportWorker()
      worker.onmessage = ({ data }) => data ? resolve(data) : reject(new Error('Invalid device export'))
      worker.onerror = worker.onmessageerror = reject
      // Bound the wait for a cold worker asset on slow or offline connections.
      timeout = setTimeout(reject, 1000)
      worker.postMessage(body)
    })
    return result
  }
  catch {
    return formatDeviceJson(body)
  }
  finally {
    clearTimeout(timeout)
    worker?.terminate()
  }
}

async function exportDevices(format: 'csv' | 'json') {
  if (isExporting.value)
    return
  isExporting.value = true
  const loadingToastId = toast.loading(t('exporting-devices'))
  try {
    const { data: currentSession } = await capgo.auth.getSession()!
    if (!currentSession.session) {
      toast.dismiss(loadingToastId)
      toast.error(t('not-logged-in'))
      return
    }
    const response = await fetch(`${getConsoleApiHost()}/private/devices/export`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'authorization': `Bearer ${currentSession.session.access_token}`,
      },
      body: JSON.stringify({
        appId: props.appId,
        ...getDevicesFilterBody(),
        ...getDeviceIdsFilterBody(),
        search: getSearchTerm(),
        order: getActiveOrder(columns.value),
        customIdMode: filters.value.CustomId,
        format,
        ...getDateRangePayload(),
      }),
    })
    if (!response.ok) {
      const err = (await response.json().catch(() => ({}))) as { message?: string }
      toast.dismiss(loadingToastId)
      toast.error(err?.message || t('export-failed'))
      return
    }
    let rowCount: number | undefined
    let limit: number | undefined
    if (format === 'json') {
      const result = await prepareDeviceJson(await response.blob())
      const filename = `capgo-devices-${props.appId}-${new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-')}.json`
      downloadBlob(filename, result.blob)
      rowCount = result.rowCount
      limit = result.limit
    }
    else {
      const data = await response.json() as {
        csv?: string
        filename?: string
        contentType?: string
        rowCount?: number
        limit?: number
      }
      if (!data.csv || !data.filename) {
        toast.dismiss(loadingToastId)
        toast.error(t('export-failed'))
        return
      }
      downloadBlob(data.filename, new Blob([data.csv], { type: data.contentType || 'text/csv; charset=utf-8' }))
      rowCount = data.rowCount
      limit = data.limit
    }
    toast.dismiss(loadingToastId)
    if ((rowCount ?? 0) >= (limit ?? 10_000))
      toast.success(t('export-limit-reached', { count: rowCount }))
    else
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
</script>

<template>
  <div>
    <DataTable
      v-model:filters="filters" v-model:columns="columns" v-model:current-page="currentPage" v-model:search="search"
      :total="total" :offset="offset" :element-list="elements"
      filter-text="Filters"
      :extra-filter-count="activeExtraFilters"
      :show-add="showAddButton"
      :exportable="true"
      :export-loading="isExporting"
      :is-loading="isLoading"
      :search-placeholder="t('search-by-device-id')"
      :auto-reload="false"
      @add="handleAddDevice"
      @reset="refreshData()"
      @clear-extra-filters="clearExtraFilters"
      @export="exportDevices"
    >
      <template #toolbar-extras>
        <ChannelOverrideRetentionNotice v-if="showAddButton" show-label />
        <DateRangePicker
          ref="dateRangePickerRef"
          v-model="dateRange"
          v-model:mode="dateRangeMode"
          compact
          @apply="onDateRangeApply"
        />
      </template>
      <template #table-notice>
        <div
          v-if="!isLoading && hiddenByTimeFilterCount > 0"
          role="status"
          class="mx-3 mb-3 flex items-start gap-2.5 rounded-md border border-slate-200 bg-slate-50 px-3 py-2.5 text-sm text-slate-700 dark:border-slate-700 dark:bg-slate-800/70 dark:text-slate-200"
          data-test="devices-range-filter-banner"
        >
          <IconInformationCircle
            data-test="devices-time-notice-icon"
            aria-hidden="true"
            class="mt-0.5 size-5 shrink-0 text-blue-500 dark:text-blue-400"
          />
          <div class="flex min-w-0 flex-wrap items-baseline gap-x-2 gap-y-1">
            <span>
              {{ hiddenByTimeFilterCount === 1
                ? t('devices-hidden-by-timeframe-one')
                : t('devices-hidden-by-timeframe-many', { count: hiddenByTimeFilterCount }) }}
            </span>
            <button
              type="button"
              class="d-btn d-btn-link h-auto min-h-0 rounded-sm border-0 p-0 font-semibold text-blue-600 underline underline-offset-2 shadow-none hover:text-blue-800 focus-visible:ring-2 focus-visible:ring-blue-500 focus-visible:ring-offset-2 focus-visible:outline-none dark:text-blue-400 dark:hover:text-blue-300 dark:focus-visible:ring-offset-slate-800"
              @click="openDateRangePicker"
            >
              {{ t('devices-change-timeframe') }}
            </button>
          </div>
        </div>
      </template>
      <template #empty-state="{ clearFilters, hasActiveFilters }">
        <div
          class="mx-auto flex max-w-2xl flex-col items-center px-4 py-6 text-left md:py-8"
          data-test="devices-empty-state"
        >
          <IconSmartphone class="mb-3 h-9 w-9 text-slate-400 dark:text-slate-500" aria-hidden="true" />
          <h3 class="text-center text-base font-semibold text-slate-900 dark:text-white">
            {{ t('devices-empty-title') }}
          </h3>
          <p class="mt-1 text-center text-sm text-slate-600 dark:text-slate-300">
            {{ t('devices-empty-intro') }}
          </p>
          <ul class="mt-4 w-full list-disc space-y-2 pl-5 text-sm leading-6 text-slate-600 dark:text-slate-300">
            <li>
              <span class="font-medium text-slate-800 dark:text-slate-100">{{ t('devices-empty-time-reason') }}</span>
              <button
                type="button"
                class="d-btn d-btn-link ml-1 h-auto min-h-0 p-0 text-sm font-medium text-azure-600 underline decoration-azure-600/40 underline-offset-2 hover:text-azure-700 focus-visible:rounded-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-azure-500 dark:text-azure-400 dark:hover:text-azure-300"
                @click="openDateRangePicker"
              >
                {{ t('devices-empty-change-time') }}
              </button>
            </li>
            <li v-if="hasActiveFilters">
              <span class="font-medium text-slate-800 dark:text-slate-100">{{ t('devices-empty-filters-reason') }}</span>
              <button
                type="button"
                class="d-btn d-btn-link ml-1 h-auto min-h-0 p-0 text-sm font-medium text-azure-600 underline decoration-azure-600/40 underline-offset-2 hover:text-azure-700 focus-visible:rounded-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-azure-500 dark:text-azure-400 dark:hover:text-azure-300"
                @click="clearDeviceViewFilters(clearFilters)"
              >
                {{ t('devices-empty-clear-filters') }}
              </button>
            </li>
            <li>
              <span class="font-medium text-slate-800 dark:text-slate-100">{{ t('devices-empty-contact-reason') }}</span>
              {{ t('devices-empty-contact-help') }}
            </li>
            <li>
              <span class="font-medium text-slate-800 dark:text-slate-100">{{ t('devices-empty-refresh-reason') }}</span>
              <button
                type="button"
                class="d-btn d-btn-link ml-1 h-auto min-h-0 p-0 text-sm font-medium text-azure-600 underline decoration-azure-600/40 underline-offset-2 hover:text-azure-700 focus-visible:rounded-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-azure-500 dark:text-azure-400 dark:hover:text-azure-300"
                @click="refreshData()"
              >
                {{ t('devices-empty-refresh') }}
              </button>
            </li>
          </ul>
        </div>
      </template>
      <template #filter-extras>
        <fieldset v-if="showPlatformFilter">
          <legend class="mb-2 text-xs font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">
            {{ t('platform') }}
          </legend>
          <div
            id="device-table-platform-filter"
            class="grid grid-cols-2 gap-2 sm:grid-cols-4"
            role="group"
            :aria-label="t('platform')"
            data-test="device-platform-filter"
          >
            <button
              v-for="option in platformOptions"
              :key="option.value || 'all'"
              type="button"
              class="min-h-11 rounded-md border px-2 text-sm font-medium transition-colors duration-150 focus:outline-hidden focus:ring-2 focus:ring-azure-500"
              :class="selectedPlatform === option.value
                ? 'border-azure-500 bg-azure-500/10 text-azure-700 dark:border-azure-400 dark:bg-azure-400/10 dark:text-azure-200'
                : 'border-slate-200 bg-white text-slate-700 hover:border-slate-300 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-200 dark:hover:bg-slate-800'"
              :aria-pressed="selectedPlatform === option.value"
              :data-test="`device-platform-${option.value || 'all'}`"
              @click="selectedPlatform = option.value"
            >
              {{ option.label }}
            </button>
          </div>
        </fieldset>
        <div class="flex w-full flex-col gap-2" data-test="device-default-channel-filter">
          <label
            for="device-table-default-channel-filter"
            class="text-xs font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400"
          >
            {{ t('default-channel') }}
          </label>
          <select
            id="device-table-default-channel-filter"
            ref="channelSelect"
            v-model="selectedDefaultChannel"
            name="device-default-channel"
            class="d-select d-select-bordered min-h-11 w-full border-slate-200 bg-white text-sm text-slate-900 dark:border-slate-700 dark:bg-slate-950 dark:text-white"
            data-test="device-default-channel-select"
          >
            <option value="">
              {{ t('all-channels') }}
            </option>
            <option v-for="name in channelNames" :key="name" :value="name">
              {{ name }}
            </option>
          </select>
        </div>
        <VersionCompareField
          v-if="showOsVersionFilter"
          :label="t('os-version')"
          :op="osVersionOp"
          :value="osVersionValue"
          :placeholder="t('os-version-placeholder')"
          test-id="device-os-version-filter"
          @update:op="osVersionOp = $event === 'in' ? 'gte' : $event"
          @update:value="osVersionValue = $event"
        />
        <VersionCompareField
          :label="t('bundle')"
          :op="bundleCompareOp"
          :value="bundleRangeValue"
          :placeholder="t('bundle-range-placeholder')"
          test-id="device-bundle-compare"
          include-in
          @update:op="bundleCompareOp = $event"
          @update:value="bundleRangeValue = $event"
        />
        <BundleMultiFilter
          v-if="bundleCompareOp === 'in'"
          v-model="selectedVersionNames"
          :options="bundleNames"
          hide-label
        />
      </template>
    </DataTable>
  </div>
</template>
