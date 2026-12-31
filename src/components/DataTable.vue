<script setup lang="ts">
import type { TableColumn } from './comp_def'
import type { NavigationTarget } from '~/utils/navigationLink'
import { useDebounceFn, useTimeoutFn } from '@vueuse/core'
import {
  computed,
  nextTick,
  onMounted,
  onUnmounted,
  ref,
  useId,
  useSlots,
  watch,
} from 'vue'
import { useI18n } from 'vue-i18n'
import FilterModal from '~/components/FilterModal.vue'
import FormField from '~/components/forms/FormField.vue'
import RefreshButton from '~/components/RefreshButton.vue'
import { RenderCell } from '~/components/RenderCell'
import TableSearchContainer from '~/components/TableSearchContainer'
import { createClearedFilters } from '~/composables/useFilterModal'
import IconSortDown from '~/icons/chevron-down.svg?component'
import IconPrev from '~/icons/chevron-left.svg?component'
import IconNext from '~/icons/chevron-right.svg?component'
import IconSortUp from '~/icons/chevron-up.svg?component'
import IconFastBackward from '~/icons/chevrons-left.svg?component'
import IconFastForward from '~/icons/chevrons-right.svg?component'
import IconSort from '~/icons/chevrons-up-down.svg?component'
import IconDownload from '~/icons/download.svg?component'
import plusOutline from '~/icons/plus.svg?component'
import IconSearch from '~/icons/search.svg?component'
import IconFilter from '~/icons/sliders.svg?component'
import IconTrash from '~/icons/trash.svg?component'
import { buildTableColumnLinkMap, getOptionalRouter, handleNavigationClick, isPlainNavigationClick, pushNavigationTarget, resolveRouterHref, triggerTableColumn } from '~/utils/navigationLink'

interface Props {
  isLoading?: boolean
  /** Rows are readable while the full dataset and its total are still pending. */
  preview?: boolean
  filterText?: string
  filters?: { [key: string]: boolean }
  filterLabels?: { [key: string]: string }
  /** Extra active filters contributed by the filter-extras slot (e.g. selects). */
  extraFilterCount?: number
  searchPlaceholder?: string
  /** Submit pending text on plain Enter for tables that fetch on update:search. */
  searchOnEnter?: boolean
  showAdd?: boolean
  addTo?: NavigationTarget
  addDisabled?: boolean
  addTooltip?: string
  addButtonTestId?: string
  /** One line under the empty-state title: what shows up here and how it gets here. */
  emptyDescription?: string
  exportable?: boolean
  exportLoading?: boolean
  search?: string
  syncUrl?: boolean
  total: number
  /** Fixed page size used for last-page / next calculations. Prefer this over inferring from the current page length. */
  offset?: number
  currentPage: number
  columns: TableColumn[]
  elementList: { [key: string]: any }[]
  massSelect?: boolean
  autoReload?: boolean
  mobileFixedPagination?: boolean
}

const props = withDefaults(defineProps<Props>(), {
  autoReload: true,
  syncUrl: true,
  mobileFixedPagination: true,
  extraFilterCount: 0,
  exportable: false,
  exportLoading: false,
})
const emit = defineEmits([
  'add',
  'reload',
  'reset',
  'next',
  'prev',
  'fastForward',
  'fastBackward',
  'update:search',
  'update:filters',
  'update:columns',
  'update:currentPage',
  'plusClick',
  'selectRow',
  'massDelete',
  'clearExtraFilters',
  'export',
])
const isFilterModalOpen = ref(false)
const filterOpenButtonRef = ref<HTMLButtonElement | null>(null)
const filterModalTitleId = `${useId()}-filters-title`
const addTooltipId = `${useId()}-add-tooltip`
const exportMenuId = `${useId()}-export-menu`
const exportMenuOpen = ref(false)
const exportTriggerRef = ref<HTMLButtonElement | null>(null)
const searchInputId = `${useId()}-search`

function focusExportTrigger() {
  if (props.exportLoading)
    return
  exportTriggerRef.value?.focus()
}

function closeExportMenu() {
  exportMenuOpen.value = false
  nextTick(focusExportTrigger)
}

function toggleExportMenu() {
  if (exportMenuOpen.value)
    closeExportMenu()
  else
    exportMenuOpen.value = true
}

function onExportFocusOut(event: FocusEvent) {
  const root = event.currentTarget as HTMLElement | null
  const next = event.relatedTarget as Node | null
  if (!root || (next && root.contains(next)))
    return
  nextTick(() => {
    if (!root.contains(document.activeElement))
      exportMenuOpen.value = false
  })
}

function exportTable(format: 'csv' | 'json') {
  closeExportMenu()
  emit('export', format)
}

watch(() => props.exportLoading, (loading, wasLoading) => {
  if (wasLoading && !loading)
    nextTick(focusExportTrigger)
})
const slots = useSlots()
const { t } = useI18n()
const router = getOptionalRouter()
const searchVal = ref(props.search ?? '')
const searchAriaLabel = computed(() => props.searchPlaceholder || t('search'))
const pendingReset = ref(false)
const pendingAdd = ref(false)
// const sorts = ref<TableSort>({})
// get columns from elementList

// Page size must stay fixed across pages. Inferring it from the current page's
// row count breaks last-page / next controls when the final page is short
// (common after deletes).
const pageSize = computed(() => {
  if (props.offset && props.offset > 0)
    return props.offset
  if (!props.elementList || props.elementList.length === 0)
    return 1
  return props.elementList.length
})

const totalPages = computed(() => Math.max(1, Math.ceil(props.total / pageSize.value)))

const selectedRows = ref<boolean[]>(props.elementList.map(_ => false))
const previousSelectedRow = ref<number | null>(null)

const filterList = computed(() => {
  if (!props.filters)
    return []
  return Object.keys(props.filters)
})
const filterActivated = computed(() => {
  const booleanCount = props.filters
    ? Object.keys(props.filters).reduce((acc, key) => {
        if (props.filters![key])
          acc += 1
        return acc
      }, 0)
    : 0
  return booleanCount + (props.extraFilterCount ?? 0)
})
const hasActiveViewFilters = computed(() => Boolean(searchVal.value.trim()) || filterActivated.value > 0)

const showFilterMenu = computed(() =>
  Boolean(props.filterText && (filterList.value.length || slots['filter-extras'])),
)

function getFilterLabel(filter: string) {
  return props.filterLabels?.[filter] ?? t(filter)
}

function openFilterModal() {
  isFilterModalOpen.value = true
}

function closeFilterModal() {
  isFilterModalOpen.value = false
}

const debouncedReload = useDebounceFn(() => {
  emit('reload')
}, 1000)

function clearAllFilters() {
  // Emit a new filters object so DataTable's filters watcher performs one reload.
  // Extra filters are cleared without scheduling a second reload.
  if (props.filters)
    emit('update:filters', createClearedFilters(props.filters))
  emit('clearExtraFilters')
}

function clearViewFilters() {
  searchVal.value = ''
  submitSearch()
  emit('update:currentPage', 1)
  clearAllFilters()
  if (props.autoReload !== false)
    debouncedReload()
}

function sortClick(key: number) {
  if (props.preview || !props.columns[key].sortable)
    return
  let sortable = props.columns[key].sortable
  if (sortable === 'asc')
    sortable = 'desc'
  else if (sortable === 'desc')
    sortable = true
  else sortable = 'asc'

  const newColumns = [...props.columns]

  // Reset all other columns' sorting
  newColumns.forEach((col, index) => {
    if (index !== key && col.sortable && typeof col.sortable === 'string') {
      // Reset to true (sortable but not actively sorted)
      newColumns[index] = { ...col, sortable: true }
    }
  })

  // Set the clicked column's sorting
  newColumns[key].sortable = sortable
  emit('update:columns', newColumns)
}

const tableWrites = new Map<string, { original: string[], written: string[] }>()
let tablePath: string | undefined

function sameValues(a: string[], b: string[]) {
  return a.length === b.length && a.every((value, index) => value === b[index])
}

function updateUrlParams() {
  if (props.preview || !props.syncUrl)
    return
  if (tablePath !== window.location.pathname) {
    tableWrites.clear()
    tablePath = window.location.pathname
  }
  const previous = new URLSearchParams(window.location.search)
  const params = new URLSearchParams(previous)
  if (searchVal.value)
    params.set('search', searchVal.value)
  else params.delete('search')
  if (props.filters) {
    params.delete('filter')
    Object.entries(props.filters).forEach(([key, value]) => {
      if (value)
        params.append('filter', key)
    })
  }
  if (props.currentPage)
    params.set('page', props.currentPage.toString())
  else params.delete('page')
  props.columns.forEach((col) => {
    if (col.sortable && col.sortable !== true)
      params.set(`sort_${col.key}`, col.sortable)
    else params.delete(`sort_${col.key}`)
  })
  for (const key of new Set([...previous.keys(), ...params.keys()])) {
    const before = previous.getAll(key)
    const written = params.getAll(key)
    if (sameValues(before, written))
      continue
    const last = tableWrites.get(key)
    const original = last && sameValues(before, last.written) ? last.original : before
    tableWrites.set(key, { original, written })
  }
  const paramsString = params.toString() ? `?${params.toString()}` : ''
  window.history.replaceState(window.history.state, '', `${window.location.pathname}${paramsString}${window.location.hash}`)
}

const isSelectAllEnabled = computed(() => {
  return props.massSelect && selectedRows.value.find(Boolean)
})

function loadFromUrlParams() {
  if (!props.syncUrl)
    return
  const params = new URLSearchParams(window.location.search)
  const searchParam = params.get('search')
  if (searchParam && searchParam !== searchVal.value) {
    searchVal.value = searchParam
    submitSearch()
  }
  const pageParam = params.get('page')
  if (pageParam && pageParam !== props.currentPage.toString()) {
    const page = Number.parseInt(pageParam, 10)
    if (!Number.isNaN(page) && page !== props.currentPage) {
      emit('update:currentPage', page)
    }
  }
  const filterParams = params.getAll('filter')
  if (props.filters && filterParams.length > 0) {
    const newFilters = { ...props.filters }
    Object.keys(newFilters).forEach((key) => {
      newFilters[key] = filterParams.includes(key)
    })
    if (JSON.stringify(newFilters) !== JSON.stringify(props.filters)) {
      emit('update:filters', newFilters)
    }
  }
  const newColumns = [...props.columns]
  props.columns.forEach((col) => {
    const sortParam = params.get(`sort_${col.key}`)
    if (
      sortParam
      && col.sortable
      && (sortParam === 'asc' || sortParam === 'desc')
    ) {
      newColumns[props.columns.indexOf(col)].sortable = sortParam
    }
  })
  if (newColumns.length > 0) {
    emit('update:columns', newColumns)
  }
}

// Only undo this table's own writes. A temporary table must not erase
// query parameters supplied by the page or a subsequent navigation.
onUnmounted(() => {
  if (window.location.pathname !== tablePath)
    return
  const url = new URL(window.location.href)
  for (const [key, { original, written }] of tableWrites) {
    if (!sameValues(url.searchParams.getAll(key), written) || sameValues(original, written))
      continue
    url.searchParams.delete(key)
    for (const value of original)
      url.searchParams.append(key, value)
  }
  if (url.href !== window.location.href)
    window.history.replaceState(window.history.state, '', url.href)
})

onMounted(() => {
  if (!props.preview)
    loadFromUrlParams()
})

watch(() => props.preview, (preview) => {
  if (!preview)
    loadFromUrlParams()
})

// Restart on changes and cancel on scope disposal so an old table cannot rewrite the next route.
const { start: debouncedUpdateUrlParams } = useTimeoutFn(updateUrlParams, 1000, { immediate: false })

const searchTimer = useTimeoutFn(submitSearch, 1000, { immediate: false })
let submittedSearch = searchVal.value
let composingSearch = false
let ignoreEnterUntil = 0

function startSearchComposition() {
  if (!props.searchOnEnter)
    return
  composingSearch = true
  searchTimer.stop()
}

function endSearchComposition(event: Event) {
  if (!composingSearch)
    return
  composingSearch = false
  // WebKit can deliver the confirming keydown just after compositionend.
  // Release on keyup or after a short grace period for IMEs without keyup.
  ignoreEnterUntil = event.timeStamp + 50
  if (searchVal.value !== submittedSearch)
    searchTimer.start()
}

function submitSearch() {
  if (props.searchOnEnter && submittedSearch === searchVal.value)
    return
  submittedSearch = searchVal.value
  emit('update:search', submittedSearch)
}

function onSearchEnter(event: KeyboardEvent) {
  if (!props.searchOnEnter || event.defaultPrevented || event.repeat || event.isComposing)
    return
  if (composingSearch || event.timeStamp < ignoreEnterUntil)
    return
  if (!(event.target instanceof HTMLInputElement) || event.target.form || event.target.disabled)
    return
  searchTimer.stop()
  submitSearch()
}

const hasRunInitialFilterSync = ref(false)
const hasLoadingCycleCompleted = ref(false)
const shouldShowRows = computed(
  () => !props.isLoading && props.elementList.length !== 0,
)
const shouldShowEmptyState = computed(
  () =>
    !props.isLoading
    && props.elementList.length === 0
    && hasLoadingCycleCompleted.value,
)
const shouldShowSkeleton = computed(
  () => !shouldShowRows.value && !shouldShowEmptyState.value,
)

watch(
  () => props.columns,
  () => {
    debouncedUpdateUrlParams()
    if (props.autoReload === false)
      return
    debouncedReload()
  },
  { deep: true },
)

watch(
  () => props.filters,
  () => {
    debouncedUpdateUrlParams()
    if (!hasRunInitialFilterSync.value) {
      hasRunInitialFilterSync.value = true
      if (props.autoReload === false)
        return
    }
    if (props.autoReload === false)
      return
    debouncedReload()
  },
  { deep: true, immediate: true },
)

watch(searchVal, () => {
  if (!composingSearch)
    searchTimer.start()
  debouncedUpdateUrlParams()
  if (props.autoReload === false)
    return
  debouncedReload()
})

watch(
  () => props.currentPage,
  () => {
    debouncedUpdateUrlParams()
    if (props.autoReload === false)
      return
    debouncedReload()
  },
)

watch(
  () => props.isLoading,
  (loading, _previousLoading) => {
    if (!loading) {
      pendingReset.value = false
      pendingAdd.value = false
      hasLoadingCycleCompleted.value = true
    }
  },
  { immediate: true },
)

watch(
  () => props.elementList,
  (list) => {
    if (list.length > 0)
      hasLoadingCycleCompleted.value = true
  },
  { immediate: true },
)

function displayValueKey(elem: any, col: TableColumn | undefined) {
  if (!col)
    return ''
  return col.displayFunction ? col.displayFunction(elem) : elem[col.key]
}

function getActionTitle(action: NonNullable<TableColumn['actions']>[number], elem: any): string {
  if (!action.title)
    return ''
  return typeof action.title === 'function' ? action.title(elem) : action.title
}

function isActionDisabled(action: NonNullable<TableColumn['actions']>[number], elem: any): boolean {
  return Boolean(action.disabled && action.disabled(elem))
}

function resolveActionTarget(action: NonNullable<TableColumn['actions']>[number], elem: any): NavigationTarget | null {
  const target = typeof action.to === 'function' ? action.to(elem) : action.to
  return target ?? null
}

function actionLinkHref(action: NonNullable<TableColumn['actions']>[number], elem: any): string | undefined {
  if (isActionDisabled(action, elem))
    return undefined
  const target = resolveActionTarget(action, elem)
  return target ? resolveRouterHref(router, target) : undefined
}

function triggerAction(action: NonNullable<TableColumn['actions']>[number], elem: any) {
  if (action.onClick) {
    action.onClick(elem)
    return
  }
  const target = resolveActionTarget(action, elem)
  if (target)
    pushNavigationTarget(router, target)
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

function resolveHref(to: NavigationTarget): string {
  return resolveRouterHref(router, to)
}

const displayElemRange = computed(() => {
  if (props.elementList.length === 0)
    return '0'
  // Rows are counted from 1 for people: "1-10 of 42", not "0-10 of 42".
  const begin = (props.currentPage - 1) * pageSize.value
  const end = begin + props.elementList.length
  return `${begin + 1}–${end}`
})

function canNext() {
  return props.currentPage < totalPages.value
}
function canPrev() {
  return props.currentPage > 1
}

async function next() {
  if (canNext()) {
    emit('next')
    emit('update:currentPage', props.currentPage + 1)
  }
}
async function fastForward() {
  if (canNext()) {
    emit('fastForward')
    emit('update:currentPage', totalPages.value)
  }
}
async function prev() {
  if (canPrev()) {
    emit('prev')
    emit('update:currentPage', props.currentPage - 1)
  }
}
async function fastBackward() {
  if (canPrev()) {
    emit('fastBackward')
    emit('update:currentPage', 1)
  }
}

function handleResetClick() {
  pendingReset.value = true
  emit('reset')
  // Fallback: clear after two frames if parent doesn't toggle isLoading
  requestAnimationFrame(() => {
    requestAnimationFrame(() => {
      if (!props.isLoading)
        pendingReset.value = false
    })
  })
}

function handleAddClick() {
  if (props.addDisabled)
    return

  pendingAdd.value = true
  emit('add')
  requestAnimationFrame(() => {
    requestAnimationFrame(() => {
      if (!props.isLoading)
        pendingAdd.value = false
    })
  })
}
watch(
  () => props.elementList,
  (list) => {
    selectedRows.value = list.map(() => false)
    previousSelectedRow.value = null
  },
  { immediate: true },
)
async function handleCheckboxClick(i: number, e: MouseEvent) {
  if (e.shiftKey && previousSelectedRow.value !== null) {
    for (
      let y = Math.min(previousSelectedRow.value, i);
      y <= Math.max(previousSelectedRow.value, i);
      y++
    ) {
      if (i > previousSelectedRow.value && y === previousSelectedRow.value)
        continue

      selectedRows.value[y] = !selectedRows.value[y]
    }
    emit('selectRow', selectedRows.value)
  }
  else {
    selectedRows.value[i] = !selectedRows.value[i]
    emit('selectRow', selectedRows.value)
  }
  previousSelectedRow.value = i
}

function getSkeletonWidth(columnIndex?: number) {
  // Count visible columns (mobile-friendly columns on mobile, all on desktop)
  const visibleColumns = props.columns.filter(col => col.mobile !== false)
  const totalVisibleColumns = visibleColumns.length
  const hasMassSelect = props.massSelect

  if (columnIndex === undefined) {
    // Mass select column - tiny fixed width for checkbox
    return '60px'
  }

  // Data columns - distribute remaining width equally
  const remainingWidth = hasMassSelect
    ? `calc((100% - 60px) / ${totalVisibleColumns})`
    : `${100 / totalVisibleColumns}%`
  return remainingWidth
}

const isReloading = computed(() => props.isLoading || pendingReset.value)
const isAdding = computed(() => props.isLoading || pendingAdd.value)
const paginationClass = computed(() => props.mobileFixedPagination
  ? 'native-bottom-offset fixed bottom-0 left-0 z-40 flex items-center justify-between w-full px-4 py-3 border-t border-slate-200 bg-white/95 backdrop-blur md:relative md:border-t-0 md:bg-transparent md:backdrop-blur-none dark:border-white/10 dark:bg-slate-900/95 dark:md:bg-transparent'
  : 'flex items-center justify-between w-full px-4 py-3 md:bg-transparent')
</script>

<template>
  <div class="native-table-pad pb-4 overflow-x-auto md:pb-0">
    <div class="flex flex-wrap items-center justify-between gap-2 px-4 py-3 overflow-visible md:flex-nowrap">
      <div class="flex h-10 shrink-0 items-center gap-2">
        <RefreshButton
          size="sm"
          hide-label-on-mobile
          :label="t('reload')"
          :loading="isReloading || preview"
          @click="handleResetClick"
        />
        <div
          v-if="exportable"
          class="d-dropdown"
          @focusout="onExportFocusOut"
          @keydown.escape.prevent="closeExportMenu"
        >
          <button
            ref="exportTriggerRef"
            type="button"
            class="d-btn d-btn-outline h-9 min-h-9 gap-2 px-3 text-sm font-medium rounded-lg"
            :disabled="isLoading || exportLoading"
            data-test="data-table-export"
            :aria-label="t('export')"
            aria-haspopup="true"
            :aria-expanded="exportMenuOpen"
            :aria-controls="exportMenuId"
            @click="toggleExportMenu"
          >
            <IconDownload v-if="!exportLoading" class="w-4 h-4" />
            <Spinner v-else size="w-4 h-4" />
            <span class="hidden text-sm md:block">{{ t('export') }}</span>
          </button>
          <ul
            v-show="exportMenuOpen"
            :id="exportMenuId"
            class="d-dropdown-content d-menu z-20 mt-1 mr-2 w-40 rounded-md border border-slate-200 bg-white p-1 shadow-lg dark:border-slate-700 dark:bg-slate-900"
          >
            <li>
              <button
                type="button"
                class="d-btn d-btn-ghost d-btn-sm w-full justify-start rounded-md px-3 py-2 text-left text-sm font-normal text-slate-700 shadow-none dark:text-slate-200"
                data-test="data-table-export-csv"
                :disabled="isLoading || exportLoading"
                @click="exportTable('csv')"
              >
                {{ t('download-csv') }}
              </button>
            </li>
            <li>
              <button
                type="button"
                class="d-btn d-btn-ghost d-btn-sm w-full justify-start rounded-md px-3 py-2 text-left text-sm font-normal text-slate-700 shadow-none dark:text-slate-200"
                data-test="data-table-export-json"
                :disabled="isLoading || exportLoading"
                @click="exportTable('json')"
              >
                {{ t('download-json') }}
              </button>
            </li>
          </ul>
        </div>
        <div v-if="showAdd">
          <a
            v-if="addTo && !addDisabled"
            :href="resolveHref(addTo)"
            :data-test="addButtonTestId"
            :title="t('add-one')"
            class="d-btn d-btn-primary h-9 min-h-9 gap-2 px-3 text-sm font-semibold rounded-lg"
            @click="handleNavigationClick($event, handleAddClick)"
          >
            <plusOutline v-if="!isAdding" class="w-4 h-4" />
            <Spinner v-else size="w-4 h-4" color="fill-white text-white/30" />
            <!-- The primary action keeps its label on mobile: a lone "+" is easy to miss. -->
            <span class="text-sm">{{ t("add-one") }}</span>
          </a>
          <button
            v-else
            :data-test="addButtonTestId"
            :aria-describedby="addDisabled && addTooltip ? addTooltipId : undefined"
            :aria-disabled="addDisabled"
            :title="addDisabled ? addTooltip : t('add-one')"
            class="d-btn d-btn-primary h-9 min-h-9 gap-2 px-3 text-sm font-semibold rounded-lg aria-disabled:cursor-not-allowed aria-disabled:border-slate-200 aria-disabled:bg-slate-200 aria-disabled:text-slate-400 dark:aria-disabled:border-transparent dark:aria-disabled:bg-white/10 dark:aria-disabled:text-slate-500"
            type="button" @click="handleAddClick"
          >
            <plusOutline v-if="!isAdding" class="w-4 h-4" />
            <Spinner v-else size="w-4 h-4" color="fill-white text-white/30" />
            <!-- The primary action keeps its label on mobile: a lone "+" is easy to miss. -->
            <span class="text-sm">{{ t("add-one") }}</span>
          </button>
          <span v-if="addDisabled && addTooltip" :id="addTooltipId" class="sr-only">{{ addTooltip }}</span>
        </div>
        <slot name="toolbar-actions" />
        <div v-if="showFilterMenu" class="relative">
          <button
            ref="filterOpenButtonRef"
            type="button"
            class="relative d-btn d-btn-outline h-9 min-h-9 gap-2 px-3 text-sm font-medium rounded-lg"
            data-test="data-table-filters-open"
            :aria-expanded="isFilterModalOpen"
            aria-haspopup="dialog"
            :aria-label="t(filterText ?? 'Filters')"
            :title="t(filterText ?? 'Filters')"
            @click="openFilterModal"
          >
            <div
              v-if="filterActivated"
              class="absolute inline-flex items-center justify-center min-w-5 h-5 px-1 text-xs font-semibold text-white bg-blue-600 border-2 border-white rounded-full -top-2 -right-2 dark:border-slate-900"
            >
              {{ filterActivated }}
            </div>
            <IconFilter class="w-4 h-4" />
            <span class="hidden md:block">{{ t(filterText ?? '') }}</span>
          </button>
          <FilterModal
            :open="isFilterModalOpen"
            :title="t(filterText ?? 'Filters')"
            :subtitle="t('filter-modal-subtitle')"
            :title-id="filterModalTitleId"
            :clear-disabled="!filterActivated"
            :restore-focus-el="filterOpenButtonRef"
            test-id-prefix="data-table"
            @close="closeFilterModal"
            @clear="clearAllFilters"
          >
            <div v-if="$slots['filter-extras']" class="space-y-4">
              <slot name="filter-extras" />
            </div>
            <div
              v-if="$slots['filter-extras'] && filterList.length"
              class="border-t border-slate-200 dark:border-slate-700"
              role="separator"
            />
            <fieldset v-if="filterList.length" class="-mx-2 space-y-0.5">
              <legend class="mb-1.5 px-2 text-xs font-semibold uppercase tracking-wide text-slate-500 dark:text-slate-400">
                {{ t('filter-options') }}
              </legend>
              <label
                v-for="(f, i) in filterList"
                :key="f"
                :for="`filter-radio-example-${i}`"
                class="flex min-h-9 cursor-pointer items-center rounded-lg px-2 py-1.5 transition-colors duration-150 hover:bg-slate-50 dark:hover:bg-slate-700/50"
                :class="{ 'bg-azure-500/5 dark:bg-azure-500/10': filters?.[f] }"
              >
                <input
                  :id="`filter-radio-example-${i}`"
                  :checked="filters?.[f]"
                  type="checkbox"
                  :name="`filter-radio-${i}`"
                  class="h-4 w-4 shrink-0 rounded border-gray-300 text-azure-500 focus:ring-2 focus:ring-azure-500 dark:border-gray-600 dark:bg-gray-700 dark:ring-offset-gray-800"
                  @change="
                    emit('update:filters', { ...filters, [f]: !filters?.[f] })
                  "
                >
                <span class="ml-3 min-w-0 text-sm font-medium text-slate-900 first-letter:uppercase dark:text-slate-200">
                  {{ getFilterLabel(f) }}
                </span>
              </label>
            </fieldset>
          </FilterModal>
        </div>
      </div>
      <button
        v-if="isSelectAllEnabled"
        class="ml-auto d-btn d-btn-outline h-9 min-h-9 gap-2 px-3 text-sm font-medium rounded-lg"
        type="button" @click="
          selectedRows = selectedRows.map(() => true);
          emit('selectRow', selectedRows);
        "
      >
        <span class="text-sm">{{ t("select_all") }}</span>
      </button>
      <button
        v-if="isSelectAllEnabled"
        class="d-btn d-btn-outline d-btn-error h-9 min-h-9 px-3 rounded-lg"
        type="button"
        :aria-label="t('delete')"
        :title="t('delete')"
        @click="emit('massDelete')"
      >
        <IconTrash class="w-4 h-4 text-red-500" />
      </button>
      <div class="flex w-full min-w-0 flex-col items-stretch gap-2 overflow-visible sm:w-auto sm:min-w-0 sm:flex-1 sm:flex-row sm:items-center sm:justify-end md:w-auto md:flex-none">
        <div v-if="$slots['toolbar-extras']" class="flex h-10 shrink-0 items-center self-end sm:self-auto">
          <slot name="toolbar-extras" />
        </div>
        <TableSearchContainer
          class="min-w-0 w-full overflow-hidden sm:w-auto sm:max-w-[13rem] md:max-w-[14rem] lg:max-w-[16rem] xl:max-w-xs"
          @compositionstart="startSearchComposition"
          @compositionend="endSearchComposition"
          @focusout="endSearchComposition"
          @keydown.enter.exact="onSearchEnter"
          @keyup.enter="ignoreEnterUntil = 0"
        >
          <label :for="searchInputId" class="sr-only">{{ searchAriaLabel }}</label>
          <FormField
            :id="searchInputId"
            v-model="searchVal" :placeholder="searchPlaceholder" :prefix-icon="IconSearch"
            :aria-label="searchAriaLabel"
            :disabled="isLoading || preview" enterkeyhint="send" outer-class="mb-0! w-full sm:w-52 md:w-56 lg:w-64 xl:w-80"
          />
        </TableSearchContainer>
      </div>
    </div>
    <slot name="table-notice" />
    <div class="block">
      <table id="custom_table" class="native-table-pad w-full text-sm text-left text-slate-600 pb-14 md:pb-0 dark:text-slate-300">
        <thead class="text-xs font-semibold tracking-wide uppercase border-y border-slate-200 text-slate-500 bg-slate-50 dark:border-white/10 dark:text-slate-400 dark:bg-white/[0.03]">
          <tr>
            <th v-if="props.massSelect" class="px-4 md:px-6" />
            <th
              v-for="(col, i) in columns" :key="i" scope="col" class="px-4 py-2.5 md:px-6 font-semibold md:whitespace-nowrap" :class="{
                'cursor-pointer select-none hover:text-slate-900 dark:hover:text-white transition-colors': col.sortable && !preview,
                'hidden md:table-cell': !col.mobile,
              }" @click="sortClick(i)"
            >
              <div class="flex items-center gap-1 first-letter:uppercase">
                {{ col.label }}
                <div v-if="col.sortable && !preview" class="shrink-0">
                  <IconSortUp v-if="col.sortable === 'asc'" class="w-3.5 h-3.5 text-blue-600 dark:text-azure-400" />
                  <IconSortDown v-else-if="col.sortable === 'desc'" class="w-3.5 h-3.5 text-blue-600 dark:text-azure-400" />
                  <IconSort v-else class="w-3.5 h-3.5 opacity-50" />
                </div>
              </div>
            </th>
          </tr>
        </thead>
        <tbody v-if="shouldShowRows">
          <tr
            v-for="(elem, i) in elementList" :key="i"
            class="border-b border-slate-100 last:border-b-0 transition-colors hover:bg-slate-50 dark:border-white/5 dark:hover:bg-white/[0.03]"
          >
            <template v-if="true">
              <th v-if="props.massSelect" class="px-4 md:px-6">
                <input
                  :id="`select-row-${i}`"
                  :checked="selectedRows[i]"
                  class="size-4 rounded cursor-pointer accent-blue-600"
                  type="checkbox"
                  :aria-label="t('select_all')"
                  @click="(e: MouseEvent) => { handleCheckboxClick(i, e) }"
                >
              </th>
              <template v-for="(col, _y) in columns" :key="`${i}_${_y}`">
                <th
                  v-if="col.head" :class="`${col.class ?? ''}${!col.mobile ? ' hidden md:table-cell' : ''
                  } ${(col.onClick || getCellColumnLinkHref(i, _y))
                    ? 'cursor-pointer hover:underline clickable-cell'
                    : ''
                  }`" scope="row" class="px-4 py-3 font-medium text-slate-900 break-words md:whitespace-nowrap md:py-3.5 md:px-6 dark:text-white"
                  @click.stop="getCellColumnLinkHref(i, _y) ? (isPlainNavigationClick($event) && triggerColumn(col, elem)) : (col.onClick ? col.onClick(elem) : undefined)"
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
                  v-else-if="col.actions || col.icon" :class="`${col.class ?? ''} ${!col.mobile ? 'hidden md:table-cell' : ''
                  }`" class="px-4 py-2 md:px-6"
                >
                  <div class="flex items-center gap-1">
                    <template v-if="col.actions">
                      <template v-for="(action, actionIndex) in col.actions" :key="actionIndex">
                        <div v-if="!action.visible || action.visible(elem)">
                          <div class="relative inline-flex group">
                            <a
                              v-if="actionLinkHref(action, elem)"
                              :href="actionLinkHref(action, elem)"
                              :aria-label="getActionTitle(action, elem)"
                              :data-test="action.testId ? (typeof action.testId === 'function' ? action.testId(elem) : action.testId) : undefined"
                              class="inline-flex items-center justify-center size-8 text-slate-500 rounded-md cursor-pointer transition-colors duration-150 ease-out hover:text-slate-900 hover:bg-slate-100 active:bg-slate-200 dark:text-slate-400 dark:hover:bg-white/10 dark:active:bg-white/15 dark:hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-azure-500"
                              @click.stop="handleNavigationClick($event, () => triggerAction(action, elem))"
                            >
                              <component :is="action.icon" />
                            </a>
                            <button
                              v-else
                              type="button"
                              :disabled="isActionDisabled(action, elem)"
                              :aria-label="getActionTitle(action, elem)"
                              :data-test="action.testId ? (typeof action.testId === 'function' ? action.testId(elem) : action.testId) : undefined"
                              class="inline-flex items-center justify-center size-8 text-slate-500 rounded-md cursor-pointer transition-colors duration-150 ease-out hover:text-slate-900 hover:bg-slate-100 active:bg-slate-200 dark:text-slate-400 dark:hover:bg-white/10 dark:active:bg-white/15 dark:hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-azure-500 disabled:opacity-40 disabled:cursor-not-allowed disabled:hover:bg-transparent disabled:hover:text-slate-400"
                              @click.stop="triggerAction(action, elem)"
                            >
                              <component :is="action.icon" />
                            </button>
                            <span
                              v-if="getActionTitle(action, elem)"
                              aria-hidden="true"
                              class="pointer-events-none absolute bottom-full left-1/2 z-20 mb-2 hidden -translate-x-1/2 whitespace-nowrap rounded-md bg-slate-900 px-2 py-1 text-xs font-medium text-white shadow-lg transition-opacity duration-150 group-hover:block group-focus-within:block dark:bg-slate-100 dark:text-slate-900"
                            >
                              {{ getActionTitle(action, elem) }}
                            </span>
                          </div>
                        </div>
                      </template>
                    </template>
                    <template v-else-if="col.icon">
                      <a
                        v-if="getCellColumnLinkHref(i, _y)"
                        :href="getCellColumnLinkHref(i, _y)"
                        class="inline-flex items-center justify-center size-8 text-slate-500 rounded-md cursor-pointer transition-colors duration-150 ease-out hover:text-slate-900 hover:bg-slate-100 active:bg-slate-200 dark:text-slate-400 dark:hover:bg-white/10 dark:active:bg-white/15 dark:hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-azure-500"
                        :aria-label="col.label"
                        @click.stop="handleNavigationClick($event, () => triggerColumn(col, elem))"
                      >
                        <component :is="col.icon" />
                      </a>
                      <button
                        v-else
                        type="button"
                        class="inline-flex items-center justify-center size-8 text-slate-500 rounded-md cursor-pointer transition-colors duration-150 ease-out hover:text-slate-900 hover:bg-slate-100 active:bg-slate-200 dark:text-slate-400 dark:hover:bg-white/10 dark:active:bg-white/15 dark:hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-azure-500"
                        :aria-label="col.label"
                        @click.stop="triggerColumn(col, elem)"
                      >
                        <component :is="col.icon" />
                      </button>
                    </template>
                  </div>
                </td>
                <td
                  v-else
                  class="break-words md:overflow-hidden md:text-ellipsis md:whitespace-nowrap px-4 py-3 md:py-3.5 md:px-6"
                  :class="`${col.class ?? ''} ${!col.mobile ? 'hidden md:table-cell' : ''
                  } ${(col.onClick || getCellColumnLinkHref(i, _y))
                    ? 'cursor-pointer hover:underline clickable-cell'
                    : ''
                  }`"
                  @click.stop="getCellColumnLinkHref(i, _y) ? (isPlainNavigationClick($event) && triggerColumn(col, elem)) : (col.onClick ? col.onClick(elem) : undefined)"
                >
                  <a
                    v-if="getCellColumnLinkHref(i, _y)"
                    :href="getCellColumnLinkHref(i, _y)"
                    class="block w-full md:overflow-hidden md:text-ellipsis text-inherit"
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
            </template>
          </tr>
        </tbody>
        <tbody v-else-if="shouldShowEmptyState">
          <tr>
            <td
              :colspan="columns.length + (props.massSelect ? 1 : 0)"
              class="px-4 py-10 text-center text-slate-600 md:px-6 dark:text-slate-300"
            >
              <slot
                name="empty-state"
                :clear-filters="clearViewFilters"
                :has-active-filters="hasActiveViewFilters"
              >
                <div class="flex flex-col items-center mx-auto max-w-md" data-test="data-table-empty-state">
                  <p class="text-base font-semibold text-slate-900 dark:text-white">
                    {{ t("no_elements_found") }}
                  </p>
                  <p v-if="hasActiveViewFilters" class="mt-2 text-sm">
                    {{ t('data-table-empty-filtered') }}
                  </p>
                  <p v-else-if="emptyDescription" class="mt-2 text-sm">
                    {{ emptyDescription }}
                  </p>
                  <button
                    v-if="hasActiveViewFilters"
                    type="button"
                    class="mt-4 d-btn d-btn-outline d-btn-sm rounded-lg"
                    data-test="data-table-empty-clear"
                    @click="clearViewFilters"
                  >
                    {{ t('clear-filters') }}
                  </button>
                  <button
                    v-else-if="showAdd && !addDisabled"
                    type="button"
                    class="mt-4 d-btn d-btn-primary d-btn-sm rounded-lg"
                    data-test="data-table-empty-add"
                    @click="handleAddClick"
                  >
                    {{ t('add-one') }}
                  </button>
                </div>
              </slot>
            </td>
          </tr>
        </tbody>
        <tbody v-else>
          <tr v-for="i in 10" :key="i" class="border-b border-slate-100 dark:border-white/5" :class="{ 'animate-pulse duration-1000': shouldShowSkeleton }">
            <td
              v-if="props.massSelect" class="px-4 py-4 md:px-6"
              :style="`width: ${getSkeletonWidth()}`"
            >
              <div class="w-full h-2.5 rounded-full bg-slate-200 dark:bg-white/10" />
            </td>
            <td
              v-for="(col, y) in columns" :key="`${i}_${y}`" class="px-4 py-4 md:px-6"
              :class="{ 'hidden md:table-cell': !col.mobile }" :style="`width: ${getSkeletonWidth(y)}`"
            >
              <div
                class="w-full rounded-full bg-slate-200 dark:bg-white/10"
                :class="{ 'h-2.5': col.head, 'h-2': !col.head }"
              />
            </td>
          </tr>
        </tbody>
      </table>
    </div>

    <nav v-if="!preview" :class="paginationClass" aria-label="Table navigation">
      <span class="text-sm text-slate-500 dark:text-slate-400">
        <span class="hidden mr-1 md:inline-block">
          {{ t("showing") }}
        </span>
        <span class="font-semibold text-slate-900 dark:text-white">
          {{ displayElemRange }}
        </span>
        {{ t('of') }}
        <span class="font-semibold text-slate-900 dark:text-white">
          {{ total }}
        </span>
      </span>
      <ul class="inline-flex items-center gap-1">
        <li>
          <button type="button" class="inline-flex items-center justify-center size-8 rounded-lg border border-slate-200 bg-white text-slate-600 transition-colors duration-150 ease-out dark:border-white/10 dark:bg-white/5 dark:text-slate-300 enabled:hover:bg-slate-50 enabled:hover:text-slate-900 enabled:active:bg-slate-100 dark:enabled:hover:bg-white/10 dark:enabled:hover:text-white dark:enabled:active:bg-white/15 disabled:opacity-40 disabled:cursor-not-allowed focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-azure-500" :disabled="!canPrev()" @click="fastBackward">
            <span class="sr-only">{{ t("fast-backward") }}</span>
            <IconFastBackward class="w-4 h-4" />
          </button>
        </li>
        <li>
          <button type="button" class="inline-flex items-center justify-center size-8 rounded-lg border border-slate-200 bg-white text-slate-600 transition-colors duration-150 ease-out dark:border-white/10 dark:bg-white/5 dark:text-slate-300 enabled:hover:bg-slate-50 enabled:hover:text-slate-900 enabled:active:bg-slate-100 dark:enabled:hover:bg-white/10 dark:enabled:hover:text-white dark:enabled:active:bg-white/15 disabled:opacity-40 disabled:cursor-not-allowed focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-azure-500" :disabled="!canPrev()" @click="prev">
            <span class="sr-only">{{ t("previous") }}</span>
            <IconPrev class="w-4 h-4" />
          </button>
        </li>
        <li>
          <span
            aria-current="page"
            class="inline-flex items-center justify-center min-w-8 h-8 px-2 text-sm font-semibold rounded-lg bg-azure-500/10 text-blue-700 ring-1 ring-azure-500/30 dark:text-azure-300"
          >
            {{ currentPage }}
          </span>
        </li>
        <li>
          <button type="button" class="inline-flex items-center justify-center size-8 rounded-lg border border-slate-200 bg-white text-slate-600 transition-colors duration-150 ease-out dark:border-white/10 dark:bg-white/5 dark:text-slate-300 enabled:hover:bg-slate-50 enabled:hover:text-slate-900 enabled:active:bg-slate-100 dark:enabled:hover:bg-white/10 dark:enabled:hover:text-white dark:enabled:active:bg-white/15 disabled:opacity-40 disabled:cursor-not-allowed focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-azure-500" :disabled="!canNext()" @click="next">
            <span class="sr-only">{{ t("next") }}</span>
            <IconNext class="w-4 h-4" />
          </button>
        </li>
        <li>
          <button type="button" class="inline-flex items-center justify-center size-8 rounded-lg border border-slate-200 bg-white text-slate-600 transition-colors duration-150 ease-out dark:border-white/10 dark:bg-white/5 dark:text-slate-300 enabled:hover:bg-slate-50 enabled:hover:text-slate-900 enabled:active:bg-slate-100 dark:enabled:hover:bg-white/10 dark:enabled:hover:text-white dark:enabled:active:bg-white/15 disabled:opacity-40 disabled:cursor-not-allowed focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-azure-500" :disabled="!canNext()" @click="fastForward">
            <span class="sr-only"> {{ t("fast-forward") }} </span>
            <IconFastForward class="w-4 h-4" />
          </button>
        </li>
      </ul>
    </nav>
  </div>
</template>
