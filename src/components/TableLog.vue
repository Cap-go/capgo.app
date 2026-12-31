<script setup lang="ts">
import type { TableColumn } from './comp_def'
import type { DateRangePreset } from '~/services/dateRange'
import { useDebounceFn, useNow } from '@vueuse/core'
import { computed, onMounted, onUnmounted, ref, useId, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import DateRangePicker from '~/components/DateRangePicker.vue'
import FilterModal from '~/components/FilterModal.vue'
import FormField from '~/components/forms/FormField.vue'
import RefreshButton from '~/components/RefreshButton.vue'
import { RenderCell } from '~/components/RenderCell'
import TableSection from '~/components/TableSearchContainer'
import { createClearedFilters } from '~/composables/useFilterModal'
import IconCheck from '~/icons/check.svg?component'
import IconSortDown from '~/icons/chevron-down.svg?component'
import IconSortUp from '~/icons/chevron-up.svg?component'
import IconFastBackward from '~/icons/chevrons-left.svg?component'
import IconSort from '~/icons/chevrons-up-down.svg?component'
import IconDownload from '~/icons/download.svg?component'
import IconSearch from '~/icons/search.svg?component'
import IconFilter from '~/icons/sliders.svg?component'
import { clampDateRange, getDateRangeForPreset, inferDateRangePreset, TABLE_DATE_RANGE_DEFAULT } from '~/services/dateRange'
import { buildTableColumnLinkMap, getOptionalRouter, handleNavigationClick, isPlainNavigationClick, triggerTableColumn } from '~/utils/navigationLink'

interface Props {
  isLoading?: boolean
  exportable?: boolean
  exportLoading?: boolean
  filterText?: string
  filters?: { [key: string]: boolean }
  filterShortcuts?: { label: string, filters: string[] }[]
  range?: [Date, Date]
  searchPlaceholder?: string
  search?: string
  currentPage: number
  columns: TableColumn[]
  elementList: { [key: string]: any }[]
  appId: string
  autoReload?: boolean
  /** Pin column percentages from `col.class`. Logs only — do not enable on DeploymentTable. */
  fixedLayout?: boolean
}
const props = defineProps<Props>()
const emit = defineEmits([
  'reload',
  'reset',
  'export',
  'next',
  'prev',
  'fastForward',
  'fastBackward',
  'update:search',
  'update:filters',
  'update:range',
  'update:columns',
  'update:currentPage',
])

const { t } = useI18n()
const router = getOptionalRouter()
const searchVal = ref(props.search ?? '')

const filterSearchVal = ref('')
const isFilterModalOpen = ref(false)
const filterOpenButtonRef = ref<HTMLButtonElement | null>(null)
const filterModalTitleId = `${useId()}-log-filters-title`

function openFilterModal() {
  isFilterModalOpen.value = true
}

function closeFilterModal() {
  isFilterModalOpen.value = false
}

const hasFilterMenu = computed(() => Boolean(props.filterText && props.filters && Object.keys(props.filters).length))

const filterList = computed(() => {
  if (!props.filters)
    return []
  const allFilters = Object.keys(props.filters)
  if (!filterSearchVal.value)
    return allFilters
  const search = filterSearchVal.value.toLowerCase()
  return allFilters.filter(f => t(f).toLowerCase().includes(search))
})
const filterActivated = computed(() => {
  if (!props.filters)
    return 0
  return Object.keys(props.filters).reduce((acc, key) => {
    if (props.filters![key])
      acc += 1
    return acc
  }, 0)
})
const filterButtonLabel = computed(() => {
  if (!props.filterText)
    return ''
  const label = t(props.filterText)
  return filterActivated.value ? `${label} (${filterActivated.value})` : label
})
const preciseDates = ref<[Date, Date] | null>(null)
const rangeMode = ref<DateRangePreset>(TABLE_DATE_RANGE_DEFAULT)
const now = useNow({ interval: 60_000 })
const logsMinDate = computed(() => new Date(now.value.getTime() - 30 * 24 * 60 * 60 * 1000))
const timeZone = ref<string>()
watch(now, () => {
  timeZone.value = new Intl.DateTimeFormat().resolvedOptions().timeZone
}, { immediate: true })

function clampLogsRange(start: Date, end: Date): [Date, Date] {
  const clamped = clampDateRange({ start, end }, logsMinDate.value)
  return [clamped.start, clamped.end]
}

const autoReload = computed(() => props.autoReload ?? true)

function requestReload() {
  if (autoReload.value)
    emit('reload')
}

function reloadData() {
  emit('reset')
}

function exportData() {
  emit('export')
}

function sortClick(key: number) {
  if (!props.columns[key].sortable)
    return
  let sortable = props.columns[key].sortable
  if (sortable === 'asc')
    sortable = 'desc'
  else if (sortable === 'desc')
    sortable = true
  else
    sortable = 'asc'
  const newColumns = [...props.columns]

  newColumns.forEach((col, index) => {
    if (index !== key && col.sortable && typeof col.sortable === 'string')
      newColumns[index] = { ...col, sortable: true }
  })

  newColumns[key].sortable = sortable
  emit('update:columns', newColumns)
}

function rangesEqual(a?: [Date, Date] | null, b?: [Date, Date] | null) {
  if (!a || !b)
    return a === b
  return a[0].getTime() === b[0].getTime() && a[1].getTime() === b[1].getTime()
}

watch(() => props.range, (newRange) => {
  if (!newRange) {
    if (preciseDates.value)
      preciseDates.value = null
    return
  }
  const [start, end] = clampLogsRange(new Date(newRange[0]), new Date(newRange[1]))
  if (rangesEqual([start, end], preciseDates.value))
    return
  preciseDates.value = [start, end]
  rangeMode.value = inferDateRangePreset(start, end)
}, { immediate: true })

function displayValueKey(elem: any, col: TableColumn | undefined) {
  if (!col)
    return ''
  return col.displayFunction ? col.displayFunction(elem) : elem[col.key]
}

const cellColumnLinkHrefs = computed(() =>
  buildTableColumnLinkMap(router, props.elementList, props.columns),
)

function getCellColumnLinkHref(rowIndex: number, colIndex: number): string | undefined {
  return cellColumnLinkHrefs.value.get(`${rowIndex}:${colIndex}`)
}

function triggerColumn(col: TableColumn, elem: any) {
  triggerTableColumn(router, col, elem)
}

function onCellClick(event: MouseEvent, col: TableColumn, elem: any, rowIndex: number, colIndex: number) {
  if (getCellColumnLinkHref(rowIndex, colIndex)) {
    if (isPlainNavigationClick(event))
      triggerColumn(col, elem)
    return
  }
  col.onClick?.(elem)
}

function onCellKeydown(event: KeyboardEvent, col: TableColumn, elem: any) {
  if (event.target !== event.currentTarget || event.repeat)
    return
  if (event.key !== 'Enter' && event.key !== ' ')
    return
  if (!col.onClick)
    return
  event.preventDefault()
  triggerColumn(col, elem)
}

async function fastBackward() {
  if (props.isLoading)
    return
  emit('fastBackward')
  emit('update:currentPage', props.currentPage - 1)
  emit('reload')
}

function onRangeApply(payload: { start: Date, end: Date, mode: DateRangePreset }) {
  preciseDates.value = [payload.start, payload.end]
  rangeMode.value = payload.mode
  emit('update:range', preciseDates.value)
  updateUrlParams()
  requestReload()
}

function applyFilterShortcut(shortcut: { label: string, filters: string[] }) {
  if (!props.filters)
    return

  const nextFilters = createClearedFilters(props.filters)
  shortcut.filters.forEach((filter) => {
    if (filter in nextFilters)
      nextFilters[filter] = true
  })
  emit('update:filters', nextFilters)
}

function clearAllFilters() {
  if (!props.filters)
    return
  emit('update:filters', createClearedFilters(props.filters))
}

function isShortcutActive(shortcut: { filters: string[] }) {
  if (!props.filters || !shortcut.filters.length)
    return false
  const applicable = shortcut.filters.filter(filter => filter in props.filters!)
  if (!applicable.length)
    return false
  const selected = Object.entries(props.filters).filter(([, enabled]) => enabled).map(([key]) => key)
  if (selected.length !== applicable.length)
    return false
  const selectedSet = new Set(selected)
  return applicable.every(filter => selectedSet.has(filter))
}

function updateUrlParams() {
  const params = new URLSearchParams(window.location.search)
  if (searchVal.value)
    params.set('search', searchVal.value)
  else
    params.delete('search')
  if (preciseDates.value) {
    params.set('start', preciseDates.value[0].toISOString())
    params.set('end', preciseDates.value[1].toISOString())
  }
  else {
    params.delete('start')
    params.delete('end')
  }
  props.columns.forEach((col) => {
    if (col.sortable && col.sortable !== true)
      params.set(`sort_${col.key}`, col.sortable)
    else
      params.delete(`sort_${col.key}`)
  })
  const paramsString = params.toString() ? `?${params.toString()}` : ''
  window.history.replaceState({}, '', `${window.location.pathname}${paramsString}`)
}

function loadFromUrlParams() {
  const params = new URLSearchParams(window.location.search)
  const searchParam = params.get('search')
  if (searchParam) {
    searchVal.value = searchParam
    emit('update:search', searchVal.value)
  }

  const startParam = params.get('start')
  const endParam = params.get('end')
  if (startParam && endParam) {
    const start = new Date(startParam)
    const end = new Date(endParam)
    if (!Number.isNaN(start.getTime()) && !Number.isNaN(end.getTime())) {
      const clamped = clampLogsRange(start, end)
      preciseDates.value = clamped
      rangeMode.value = inferDateRangePreset(clamped[0], clamped[1])
      emit('update:range', preciseDates.value)
    }
  }
  else if (!preciseDates.value) {
    const initial = getDateRangeForPreset(TABLE_DATE_RANGE_DEFAULT)
    preciseDates.value = [initial.start, initial.end]
    rangeMode.value = TABLE_DATE_RANGE_DEFAULT
  }

  const hasSortParam = props.columns.some(col => params.has(`sort_${col.key}`))
  const newColumns = props.columns.map(col => ({
    ...col,
    sortable: hasSortParam && typeof col.sortable === 'string' ? true : col.sortable,
  }))
  props.columns.forEach((col, index) => {
    const sortParam = params.get(`sort_${col.key}`)
    if (sortParam && Boolean(col.sortable) && (sortParam === 'asc' || sortParam === 'desc')) {
      newColumns[index].sortable = sortParam
    }
  })
  emit('update:columns', newColumns)
}

// Cleanup on unmount
onUnmounted(() => {
  const params = new URLSearchParams(window.location.search)
  params.delete('search')
  params.delete('start')
  params.delete('end')
  props.columns.forEach((col) => {
    params.delete(`sort_${col.key}`)
  })
  const paramsString = params.toString() ? `?${params.toString()}` : ''
  window.history.replaceState({}, '', `${window.location.pathname}${paramsString}`)
})

// Add watches
watch(() => props.columns, useDebounceFn(() => {
  updateUrlParams()
  requestReload()
}, 500), { deep: true })

watch(preciseDates, useDebounceFn(() => {
  updateUrlParams()
}, 500))

watch(searchVal, useDebounceFn(() => {
  updateUrlParams()
  emit('update:search', searchVal.value)
  requestReload()
}, 500))

onMounted(() => {
  loadFromUrlParams()
})
</script>

<template>
  <div class="pb-4 md:pb-0">
    <div class="flex flex-wrap items-start justify-between gap-2 p-3 pb-4 overflow-visible md:items-center md:flex-nowrap">
      <div class="flex h-10 items-center shrink-0 md:mb-0">
        <RefreshButton
          size="sm"
          hide-label-on-mobile
          class="mr-2"
          :label="t('reload')"
          :loading="isLoading"
          @click="reloadData"
        />
        <button
          v-if="exportable"
          class="d-btn d-btn-outline mr-2 px-3 font-medium"
          type="button"
          :aria-label="t('download-csv')"
          :disabled="isLoading || exportLoading"
          @click="exportData"
        >
          <IconDownload v-if="!exportLoading" class="m-1 md:mr-2" />
          <Spinner v-else size="w-[16.8px] h-[16.8px] m-1 mr-2" />
          <span class="hidden text-sm md:block">{{ t('download-csv') }}</span>
        </button>
      </div>
      <div class="flex h-10 mr-2 shrink-0" :class="{ 'md:mr-auto': !hasFilterMenu }">
        <DateRangePicker
          v-model="preciseDates"
          v-model:mode="rangeMode"
          compact
          :min-date="logsMinDate"
          @apply="onRangeApply"
        />
      </div>
      <div v-if="hasFilterMenu" class="relative h-10 mr-2 shrink-0 md:mr-auto">
        <button
          ref="filterOpenButtonRef"
          type="button"
          :aria-label="filterButtonLabel"
          :aria-expanded="isFilterModalOpen"
          aria-haspopup="dialog"
          data-test="log-table-filters-open"
          class="d-btn d-btn-sm relative h-full min-h-10 border-gray-300 bg-white px-3 text-sm font-medium text-gray-500 hover:bg-gray-100 dark:border-gray-600 dark:bg-gray-800 dark:text-white dark:hover:border-gray-600 dark:hover:bg-gray-700"
          @click="openFilterModal"
        >
          <div
            v-if="filterActivated"
            class="inline-flex absolute -top-2 -right-2 justify-center items-center w-6 h-6 text-xs font-bold text-white bg-red-500 rounded-full border-2 border-white dark:border-gray-900"
          >
            {{ filterActivated }}
          </div>
          <IconFilter class="mr-2 w-4 h-4" />
          <span class="hidden md:block">{{ filterButtonLabel }}</span>
        </button>
        <FilterModal
          :open="isFilterModalOpen"
          :title="t(filterText ?? 'Filters')"
          :subtitle="t('filter-logs-modal-subtitle')"
          :title-id="filterModalTitleId"
          :clear-disabled="!filterActivated"
          :restore-focus-el="filterOpenButtonRef"
          test-id-prefix="log-table"
          @close="closeFilterModal"
          @clear="clearAllFilters"
        >
          <div v-if="filterShortcuts?.length" class="space-y-2">
            <p class="text-xs font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">
              {{ t('filter-shortcuts-label') }}
            </p>
            <div class="flex flex-wrap gap-2">
              <button
                v-for="shortcut in filterShortcuts"
                :key="shortcut.label"
                type="button"
                data-test="log-table-filter-shortcut"
                class="inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-full border px-3 text-sm font-medium transition-colors duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-azure-500 focus-visible:ring-offset-1"
                :class="isShortcutActive(shortcut)
                  ? 'border-azure-500 bg-azure-500/10 text-sky-700 dark:border-azure-400 dark:bg-azure-500/20 dark:text-sky-200'
                  : 'border-slate-200 bg-white text-slate-700 hover:border-slate-300 hover:bg-slate-50 dark:border-slate-600 dark:bg-transparent dark:text-slate-200 dark:hover:border-slate-500 dark:hover:bg-slate-700/60'"
                :aria-pressed="isShortcutActive(shortcut)"
                @click="applyFilterShortcut(shortcut)"
              >
                <IconCheck v-if="isShortcutActive(shortcut)" class="size-3.5" aria-hidden="true" />
                {{ t(shortcut.label) }}
              </button>
            </div>
          </div>

          <label for="log-filter-search" class="flex h-9 items-center gap-2 rounded-lg border border-slate-300 bg-white px-3 text-slate-400 focus-within:border-azure-500 focus-within:ring-2 focus-within:ring-azure-500/30 dark:border-slate-600 dark:bg-slate-900/60">
            <IconSearch class="size-4 shrink-0" aria-hidden="true" />
            <input
              id="log-filter-search"
              v-model="filterSearchVal"
              type="search"
              name="log-filter-search"
              :aria-label="t('search-actions')"
              :placeholder="t('search-actions')"
              class="w-full min-w-0 bg-transparent text-sm text-slate-900 placeholder:text-slate-400 outline-none dark:text-white dark:placeholder:text-slate-500"
            >
          </label>

          <fieldset v-if="filterList.length" class="-mx-2 space-y-0.5">
            <legend class="mb-1.5 px-2 text-xs font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">
              {{ t('filter-options') }}
            </legend>
            <label
              v-for="f in filterList"
              :key="f"
              :for="`log-filter-option-${f}`"
              class="flex min-h-9 cursor-pointer items-center rounded-lg px-2 py-1.5 transition-colors duration-150 hover:bg-slate-50 dark:hover:bg-slate-700/50"
              :class="{ 'bg-azure-500/5 dark:bg-azure-500/10': filters?.[f] }"
            >
              <input
                :id="`log-filter-option-${f}`"
                :checked="filters?.[f]"
                type="checkbox"
                :name="`log-filter-option-${f}`"
                class="h-4 w-4 shrink-0 rounded border-gray-300 text-azure-500 focus:ring-2 focus:ring-azure-500 dark:border-gray-600 dark:bg-gray-700 dark:ring-offset-gray-800"
                @change="emit('update:filters', { ...filters, [f]: !filters?.[f] })"
              >
              <span class="ml-3 min-w-0 text-sm font-medium text-slate-900 dark:text-slate-200">
                {{ t(f) }}
              </span>
            </label>
          </fieldset>
          <p v-else class="py-2 text-center text-sm text-slate-500 dark:text-slate-400">
            {{ t('no-results') }}
          </p>
        </FilterModal>
      </div>
      <TableSection class="flex min-w-0 max-w-[13rem] overflow-hidden sm:max-w-[14rem] md:max-w-[14rem] lg:max-w-[16rem] xl:max-w-xs md:w-auto">
        <FormField
          v-model="searchVal"
          :placeholder="searchPlaceholder"
          :aria-label="searchPlaceholder"
          :prefix-icon="IconSearch"
          enterkeyhint="send"
          outer-class="mb-0! w-48 sm:w-52 md:w-56 lg:w-64 xl:w-80"
        />
      </TableSection>
    </div>
    <TableSection class="block overflow-x-auto" :time-zone="timeZone">
      <table id="custom_table" class="w-full text-sm text-left text-slate-600 dark:text-slate-300" :class="{ 'table-fixed': fixedLayout }">
        <thead class="text-[11px] font-semibold tracking-wider uppercase border-y border-slate-200 text-slate-500 bg-slate-50 dark:border-white/10 dark:text-slate-400 dark:bg-white/[0.03]">
          <tr>
            <th v-for="(col, i) in columns" :key="i" scope="col" class="px-1 py-3 md:px-6" :class="[fixedLayout ? col.class : undefined, { 'cursor-pointer': col.sortable, 'hidden md:table-cell': !col.mobile }]" @click="sortClick(i)">
              <div class="flex items-center first-letter:uppercase">
                {{ col.label }}
                <div v-if="col.sortable">
                  <IconSortUp v-if="col.sortable === 'asc'" />
                  <IconSortDown v-else-if="col.sortable === 'desc'" />
                  <IconSort v-else />
                </div>
              </div>
            </th>
          </tr>
        </thead>
        <tbody v-if="elementList.length !== 0">
          <tr
            v-for="(elem, i) in elementList" :key="i"
            class="border-b border-slate-100 last:border-b-0 transition-colors hover:bg-slate-50 dark:border-white/5 dark:hover:bg-white/[0.03]"
          >
            <template v-for="(col, _y) in columns" :key="`${i}_${_y}`">
              <th
                v-if="col.head"
                :class="`${col.class ?? ''} ${!col.mobile ? 'hidden md:table-cell' : ''} ${(col.onClick || getCellColumnLinkHref(i, _y)) ? 'cursor-pointer hover:underline clickable-cell' : ''} ${fixedLayout ? 'overflow-hidden' : ''}`"
                scope="row"
                :tabindex="!getCellColumnLinkHref(i, _y) && col.onClick ? 0 : undefined"
                class="px-1 py-1 font-medium text-gray-900 whitespace-nowrap md:py-4 md:px-6 dark:text-white"
                @click.stop="onCellClick($event, col, elem, i, _y)"
                @keydown="onCellKeydown($event, col, elem)"
              >
                <a
                  v-if="getCellColumnLinkHref(i, _y)"
                  :href="getCellColumnLinkHref(i, _y)"
                  class="block w-full overflow-hidden text-ellipsis text-inherit"
                  @click.stop="handleNavigationClick($event, () => triggerColumn(col, elem))"
                >
                  <RenderCell v-if="col.renderFunction" :renderer="col.renderFunction" :item="elem" />
                  <template v-else>
                    {{ displayValueKey(elem, col) }}
                  </template>
                </a>
                <template v-else>
                  <RenderCell v-if="col.renderFunction" :renderer="col.renderFunction" :item="elem" />
                  <template v-else>
                    {{ displayValueKey(elem, col) }}
                  </template>
                </template>
              </th>
              <td
                v-else-if="col.icon"
                :class="`${col.class ?? ''} ${!col.mobile ? 'hidden md:table-cell' : ''}`"
                :tabindex="!getCellColumnLinkHref(i, _y) && col.onClick ? 0 : undefined"
                class="px-1 py-1 cursor-pointer md:py-4 md:px-6"
                @click.stop="onCellClick($event, col, elem, i, _y)"
                @keydown="onCellKeydown($event, col, elem)"
              >
                <a
                  v-if="getCellColumnLinkHref(i, _y)"
                  :href="getCellColumnLinkHref(i, _y)"
                  :aria-label="col.label"
                  class="inline-flex items-center justify-center text-inherit"
                  @click.stop="handleNavigationClick($event, () => triggerColumn(col, elem))"
                >
                  <component :is="col.icon" />
                </a>
                <component :is="col.icon" v-else />
              </td>
              <td
                v-else
                :class="`${col.class ?? ''} ${!col.mobile ? 'hidden md:table-cell' : ''} ${(col.onClick || getCellColumnLinkHref(i, _y)) ? 'cursor-pointer hover:underline clickable-cell' : ''} ${fixedLayout ? 'overflow-hidden' : ''}`"
                :tabindex="!getCellColumnLinkHref(i, _y) && col.onClick ? 0 : undefined"
                class="px-1 py-1 md:py-4 md:px-6"
                @click.stop="onCellClick($event, col, elem, i, _y)"
                @keydown="onCellKeydown($event, col, elem)"
              >
                <a
                  v-if="getCellColumnLinkHref(i, _y)"
                  :href="getCellColumnLinkHref(i, _y)"
                  class="block w-full overflow-hidden text-ellipsis text-inherit"
                  @click.stop="handleNavigationClick($event, () => triggerColumn(col, elem))"
                >
                  <RenderCell v-if="col.renderFunction" :renderer="col.renderFunction" :item="elem" />
                  <template v-else>
                    {{ displayValueKey(elem, col) }}
                  </template>
                </a>
                <template v-else>
                  <RenderCell v-if="col.renderFunction" :renderer="col.renderFunction" :item="elem" />
                  <template v-else>
                    {{ displayValueKey(elem, col) }}
                  </template>
                </template>
              </td>
            </template>
          </tr>
        </tbody>
        <tbody v-else-if="!isLoading && elementList.length === 0">
          <tr>
            <td :colspan="columns.length" class="px-1 py-1 text-center text-gray-500 md:py-4 md:px-6 dark:text-gray-400">
              {{ t('no_elements_found') }}
            </td>
          </tr>
        </tbody>
        <tbody v-else>
          <tr v-for="i in 10" :key="i" class="max-w-sm" :class="{ 'animate-pulse duration-1000': isLoading }">
            <td v-for="(col, y) in columns" :key="`${i}_${y}`" class="px-1 py-1 md:py-4 md:px-6">
              <div class="bg-gray-200 rounded-full dark:bg-gray-700 max-w-[300px]" :class="{ 'mb-4 h-2.5': col.head, 'h-2 mb-2.5': !col.head }" />
            </td>
          </tr>
        </tbody>
      </table>
    </TableSection>
    <nav class="native-bottom-offset fixed bottom-0 left-0 z-40 flex items-center justify-between w-full p-4 bg-white md:relative md:pt-4 md:bg-transparent dark:bg-gray-900 dark:md:bg-transparent" aria-label="Table navigation">
      <button
        type="button"
        class="d-btn d-btn-outline whitespace-nowrap font-medium"
        @click="fastBackward"
      >
        <IconFastBackward />
        <span>Load older</span>
      </button>
    </nav>
  </div>
</template>

<style scoped>
/* DateRangePicker owns its own theme. */
</style>
