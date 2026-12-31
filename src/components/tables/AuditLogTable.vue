<script setup lang="ts">
import type { Ref } from 'vue'
import type { TableColumn } from '../comp_def'
import { useDebounceFn } from '@vueuse/core'
import { computed, onMounted, onUnmounted, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { toast } from 'vue-sonner'
import FormField from '~/components/forms/FormField.vue'
import RefreshButton from '~/components/RefreshButton.vue'
import TableSearchContainer from '~/components/TableSearchContainer'
import IconDown from '~/icons/chevron-down.svg?component'
import IconSortUp from '~/icons/chevron-up.svg?component'
import IconFastBackward from '~/icons/chevrons-left.svg?component'
import IconSort from '~/icons/chevrons-up-down.svg?component'
import IconSearch from '~/icons/search.svg?component'
import IconFilter from '~/icons/sliders.svg?component'
import { useConsole } from '~/services/console'
import { formatDate } from '~/services/date'
import { useDialogV2Store } from '~/stores/dialogv2'
import { useOrganizationStore } from '~/stores/organization'

type AuditActorType = 'user' | 'apikey' | 'system' | 'unknown'

interface AuditLogRow {
  id: number
  created_at: string
  table_name: string
  record_id: string
  operation: string
  user_id: string | null
  org_id: string
  old_record?: Record<string, unknown> | null
  new_record?: Record<string, unknown> | null
  changed_fields: string[] | null
  actor_type: AuditActorType
  actor_user_id: string | null
  actor_user_email: string | null
  actor_apikey_id: number | null
  actor_apikey_name: string | null
}

interface ExtendedAuditLog extends AuditLogRow {
  user?: {
    uid: string
    email: string
  } | null
}

const props = defineProps<{
  orgId: string
}>()

// List pages only render these columns. old_record/new_record are fetched when a row is opened.
const AUDIT_LOG_LIST_SELECT = 'id, created_at, table_name, record_id, operation, user_id, org_id, changed_fields, actor_type, actor_user_id, actor_user_email, actor_apikey_id, actor_apikey_name'
const AUDIT_LOG_DETAIL_SELECT = 'old_record, new_record'

const { t } = useI18n()
const capgo = useConsole()
const organizationStore = useOrganizationStore()
const dialogStore = useDialogV2Store()

const auditLogs = ref<ExtendedAuditLog[]>([])
let membersMap: Map<string, { uid: string, email: string }> | undefined
const isLoading = ref(true)
const search = ref('')
const currentPage = ref(1)
const total = ref(0)
const hasMore = ref(false)
const pageSize = 20
let latestFetchId = 0
let unmounted = false
let latestDetailFetchId = 0

// Modal state
const selectedLog = ref<ExtendedAuditLog | null>(null)
const detailsLoading = ref(false)
const detailsError = ref(false)

// Filter dropdown state - similar to LogTable
const filterDropdownOpen = ref(false)
const filterDropdownRef = ref<HTMLElement | null>(null)
const filterDropdownStyle = ref<{ top: string, left: string }>({ top: '0px', left: '0px' })
const filterSearchVal = ref('')

// All filter options combining table + operation
const actionFilters = ref<Record<string, boolean>>({
  'audit-orgs-insert': false,
  'audit-orgs-update': false,
  'audit-orgs-delete': false,
  'audit-apps-insert': false,
  'audit-apps-update': false,
  'audit-apps-delete': false,
  'audit-channels-insert': false,
  'audit-channels-update': false,
  'audit-channels-delete': false,
  'audit-app_versions-insert': false,
  'audit-app_versions-update': false,
  'audit-app_versions-delete': false,
  'audit-org_users-insert': false,
  'audit-org_users-update': false,
  'audit-org_users-delete': false,
})

// Mapping filter key to { table, operation }
const filterToTableOperation: Record<string, { table: string, operation: string }> = {
  'audit-orgs-insert': { table: 'orgs', operation: 'INSERT' },
  'audit-orgs-update': { table: 'orgs', operation: 'UPDATE' },
  'audit-orgs-delete': { table: 'orgs', operation: 'DELETE' },
  'audit-apps-insert': { table: 'apps', operation: 'INSERT' },
  'audit-apps-update': { table: 'apps', operation: 'UPDATE' },
  'audit-apps-delete': { table: 'apps', operation: 'DELETE' },
  'audit-channels-insert': { table: 'channels', operation: 'INSERT' },
  'audit-channels-update': { table: 'channels', operation: 'UPDATE' },
  'audit-channels-delete': { table: 'channels', operation: 'DELETE' },
  'audit-app_versions-insert': { table: 'app_versions', operation: 'INSERT' },
  'audit-app_versions-update': { table: 'app_versions', operation: 'UPDATE' },
  'audit-app_versions-delete': { table: 'app_versions', operation: 'DELETE' },
  'audit-org_users-insert': { table: 'org_users', operation: 'INSERT' },
  'audit-org_users-update': { table: 'org_users', operation: 'UPDATE' },
  'audit-org_users-delete': { table: 'org_users', operation: 'DELETE' },
}

const columns: Ref<TableColumn[]> = ref<TableColumn[]>([
  {
    label: 'date',
    key: 'created_at',
    mobile: true,
    sortable: 'desc',
    class: 'truncate max-w-8 md:max-w-none',
  },
  {
    label: 'resource',
    key: 'table_name',
    mobile: true,
    sortable: true,
    class: 'truncate max-w-8',
  },
  {
    label: 'action',
    key: 'operation',
    mobile: true,
    sortable: true,
    class: 'truncate max-w-8',
  },
  {
    label: 'actor',
    key: 'actor',
    mobile: false,
    sortable: false,
    // Emails and API key names need room; the full value is also exposed via the cell title.
    class: 'truncate min-w-48 max-w-64',
  },
  {
    label: 'changed-fields',
    key: 'changed_fields',
    mobile: false,
    sortable: false,
    class: 'truncate max-w-8',
  },
  {
    label: 'details',
    key: 'details',
    mobile: true,
    sortable: false,
    class: 'text-center cursor-pointer hover:underline',
  },
])

function toggleFilterDropdown() {
  if (filterDropdownOpen.value) {
    filterDropdownOpen.value = false
    return
  }
  if (filterDropdownRef.value) {
    const rect = filterDropdownRef.value.getBoundingClientRect()
    filterDropdownStyle.value = {
      top: `${rect.bottom + 4}px`,
      left: `${rect.left}px`,
    }
  }
  filterDropdownOpen.value = true
}

function handleClickOutside(event: MouseEvent) {
  if (filterDropdownOpen.value && filterDropdownRef.value && !filterDropdownRef.value.contains(event.target as Node)) {
    const dropdown = document.querySelector('.fixed.p-2.w-64.bg-white')
    if (dropdown && !dropdown.contains(event.target as Node)) {
      filterDropdownOpen.value = false
    }
  }
}

const filterList = computed(() => {
  const allFilters = Object.keys(actionFilters.value)
  if (!filterSearchVal.value)
    return allFilters
  const searchLower = filterSearchVal.value.toLowerCase()
  return allFilters.filter(f => t(f).toLowerCase().includes(searchLower))
})

const filterActivated = computed(() => {
  return Object.keys(actionFilters.value).reduce((acc, key) => {
    if (actionFilters.value[key])
      acc += 1
    return acc
  }, 0)
})

// Compute active filters for query
const activeFilters = computed(() => {
  const filters: { table: string, operation: string }[] = []
  for (const [filterKey, enabled] of Object.entries(actionFilters.value)) {
    if (enabled && filterToTableOperation[filterKey]) {
      filters.push(filterToTableOperation[filterKey])
    }
  }
  return filters.length > 0 ? filters : undefined
})

function getOperationLabel(operation: string): string {
  switch (operation) {
    case 'INSERT':
      return t('created')
    case 'UPDATE':
      return t('modified')
    case 'DELETE':
      return t('deleted')
    default:
      return operation
  }
}

function getTableLabel(tableName: string): string {
  switch (tableName) {
    case 'orgs':
      return t('organization')
    case 'apps':
      return t('app')
    case 'channels':
      return t('channel')
    case 'app_versions':
      return t('bundle')
    case 'org_users':
      return t('member')
    default:
      return tableName
  }
}

function getActorTypeLabel(actorType: AuditActorType): string {
  switch (actorType) {
    case 'user':
      return t('user')
    case 'apikey':
      return t('api-key')
    case 'system':
      return t('automated')
    default:
      return t('unknown')
  }
}

function getActorUserEmail(item: ExtendedAuditLog): string | null {
  if (item.actor_type !== 'user')
    return null

  return item.actor_user_email?.trim() || item.user?.email || null
}

function fallbackMemberId(item: ExtendedAuditLog) {
  if (item.actor_type !== 'user' || getActorUserEmail(item))
    return null
  return item.actor_user_id?.trim() || item.user_id?.trim()
}

function getActorDisplay(item: ExtendedAuditLog): string {
  if (item.actor_type === 'apikey') {
    const apiKey = item.actor_apikey_id ? `${t('api-key')} #${item.actor_apikey_id}` : t('api-key')
    return item.actor_apikey_name ? `${apiKey} (${item.actor_apikey_name})` : apiKey
  }

  if (item.actor_type === 'system')
    return t('automated')

  if (item.actor_type === 'user')
    return getActorUserEmail(item) || item.actor_user_id || item.user_id || '-'

  return t('unknown')
}

async function loadAuditLogRecords(item: ExtendedAuditLog, detailRequestId: number) {
  const requestedOrgId = props.orgId
  const isCurrent = () => detailRequestId === latestDetailFetchId && props.orgId === requestedOrgId && selectedLog.value?.id === item.id
  try {
    const { data, error } = await capgo
      .from('audit_logs')
      .select(AUDIT_LOG_DETAIL_SELECT)
      .eq('id', item.id)
      .eq('org_id', requestedOrgId)
      .maybeSingle()

    if (!isCurrent())
      return

    if (error || !data) {
      console.error('Error fetching audit log details:', error)
      detailsError.value = true
      toast.error(t('error-fetching-audit-logs'))
      return
    }

    selectedLog.value = {
      ...selectedLog.value!,
      old_record: (data.old_record ?? null) as Record<string, unknown> | null,
      new_record: (data.new_record ?? null) as Record<string, unknown> | null,
    }
  }
  catch (error) {
    if (!isCurrent())
      return
    console.error('Error fetching audit log details:', error)
    detailsError.value = true
    toast.error(t('error-fetching-audit-logs'))
  }
  finally {
    if (isCurrent())
      detailsLoading.value = false
  }
}

async function openDetails(item: ExtendedAuditLog) {
  const detailRequestId = ++latestDetailFetchId
  selectedLog.value = { ...item }
  detailsLoading.value = true
  detailsError.value = false
  dialogStore.openDialog({
    title: t('audit-log-details'),
    size: 'xl',
  })
  void loadAuditLogRecords(item, detailRequestId)
  await dialogStore.onDialogDismiss()
  if (detailRequestId === latestDetailFetchId)
    latestDetailFetchId += 1
  selectedLog.value = null
  detailsLoading.value = false
  detailsError.value = false
}

function getChangedFieldsDisplay(item: ExtendedAuditLog): string {
  if (!item.changed_fields || item.changed_fields.length === 0) {
    return '-'
  }
  return item.changed_fields.slice(0, 3).join(', ') + (item.changed_fields.length > 3 ? '...' : '')
}

function getCellTitle(elem: ExtendedAuditLog, col: TableColumn): string | undefined {
  if (col.key === 'actor')
    return getActorDisplay(elem)
  if (col.key === 'changed_fields' && elem.changed_fields?.length)
    return elem.changed_fields.join(', ')
  return undefined
}

function displayValueKey(elem: ExtendedAuditLog, col: TableColumn): string {
  switch (col.key) {
    case 'created_at':
      return formatDate(elem.created_at)
    case 'table_name':
      return getTableLabel(elem.table_name)
    case 'operation':
      return getOperationLabel(elem.operation)
    case 'actor':
      return getActorDisplay(elem)
    case 'changed_fields':
      return getChangedFieldsDisplay(elem)
    case 'details':
      return t('view')
    default:
      return String(elem[col.key as keyof ExtendedAuditLog] ?? '')
  }
}

const activeSort = computed<{ key: 'created_at' | 'table_name' | 'operation', ascending: boolean }>(() => {
  const activeColumn = columns.value.find(col => col.sortable === 'asc' || col.sortable === 'desc')
  if (activeColumn && (activeColumn.key === 'created_at' || activeColumn.key === 'table_name' || activeColumn.key === 'operation')) {
    return {
      key: activeColumn.key,
      ascending: activeColumn.sortable === 'asc',
    }
  }
  return {
    key: 'created_at',
    ascending: false,
  }
})

async function loadMembers(isCurrent: () => boolean) {
  try {
    const membersList = await organizationStore.getMembers()
    // getMembers also returns [] on RPC failure. Let the next legacy page retry.
    if (isCurrent() && membersList.length)
      membersMap = new Map(membersList.map(m => [m.uid, m]))
  }
  catch (error) {
    console.error('Error fetching members:', error)
  }
}

function buildAuditLogsQuery(requestedOrgId: string, sort: { key: 'created_at' | 'table_name' | 'operation', ascending: boolean }) {
  // Estimated: exact up to PostgREST's row cap, planner estimate beyond it, so a
  // large organization's audit trail is never counted row by row per page.
  let query = capgo
    .from('audit_logs')
    .select(AUDIT_LOG_LIST_SELECT, { count: 'estimated' })
    .eq('org_id', requestedOrgId)
    .order(sort.key, { ascending: sort.ascending })
  if (sort.key !== 'created_at')
    query = query.order('created_at', { ascending: false })

  if (activeFilters.value && activeFilters.value.length > 0) {
    const filterConditions = activeFilters.value.map(f => `and(table_name.eq.${f.table},operation.eq.${f.operation})`)
    query = query.or(filterConditions.join(','))
  }

  if (search.value)
    query = query.ilike('record_id', `%${search.value}%`)

  return query
}

function attachAuditLogMembers(rows: ExtendedAuditLog[]) {
  if (!membersMap)
    return
  for (const item of rows) {
    const memberId = fallbackMemberId(item)
    const member = memberId ? membersMap.get(memberId) : undefined
    if (member)
      item.user = member
  }
}

function applyAuditLogPage(rows: ExtendedAuditLog[], count: number | null, append: boolean) {
  if (append) {
    const seenIds = new Set(auditLogs.value.map(item => item.id))
    const nextRows = rows.filter(item => !seenIds.has(item.id))
    auditLogs.value = [...auditLogs.value, ...nextRows]
  }
  else {
    auditLogs.value = rows
  }
  total.value = count ?? auditLogs.value.length
  hasMore.value = rows.length === pageSize && (total.value === 0 || auditLogs.value.length < total.value)
}

async function fetchAuditLogs({ append = false } = {}) {
  const requestId = ++latestFetchId
  const requestedOrgId = props.orgId
  const requestedPage = currentPage.value
  const sort = activeSort.value
  const isCurrent = () => !unmounted && requestId === latestFetchId && props.orgId === requestedOrgId
  isLoading.value = true
  try {
    const { data, error, count } = await buildAuditLogsQuery(requestedOrgId, sort)
      .range((requestedPage - 1) * pageSize, requestedPage * pageSize - 1)

    if (!isCurrent())
      return

    if (error) {
      console.error('Error fetching audit logs:', error)
      toast.error(t('error-fetching-audit-logs'))
      if (append && currentPage.value > 1)
        currentPage.value -= 1
      return
    }

    const rows = (data ?? []) as ExtendedAuditLog[]
    if (!membersMap && rows.some(fallbackMemberId)) {
      await loadMembers(isCurrent)
      if (!isCurrent())
        return
    }
    attachAuditLogMembers(rows)
    applyAuditLogPage(rows, count, append)
  }
  catch (error) {
    if (!isCurrent())
      return
    console.error('Error fetching audit logs:', error)
    toast.error(t('error-fetching-audit-logs'))
    if (append && currentPage.value > 1)
      currentPage.value -= 1
  }
  finally {
    if (requestId === latestFetchId)
      isLoading.value = false
  }
}

function sortClick(key: number) {
  if (!columns.value[key].sortable)
    return
  let sortable = columns.value[key].sortable
  if (sortable === 'asc')
    sortable = 'desc'
  else if (sortable === 'desc')
    sortable = true
  else
    sortable = 'asc'
  columns.value = columns.value.map((col, index) => {
    if (index === key)
      return { ...col, sortable }
    if (typeof col.sortable === 'string')
      return { ...col, sortable: true }
    return col
  })
  refreshData()
}

function loadMore() {
  if (isLoading.value || !hasMore.value)
    return
  currentPage.value++
  void fetchAuditLogs({ append: true })
}

function refreshData() {
  currentPage.value = 1
  auditLogs.value = []
  hasMore.value = false
  void fetchAuditLogs({ append: false })
}

function formatJson(data: unknown): string {
  if (!data)
    return '-'
  try {
    return JSON.stringify(data, null, 2)
  }
  catch {
    return String(data)
  }
}

function getChangeDiff(oldRecord: unknown, newRecord: unknown, changedFields: string[] | null): { field: string, oldValue: string, newValue: string }[] {
  if (!changedFields || changedFields.length === 0) {
    return []
  }

  const oldObj = (oldRecord || {}) as Record<string, unknown>
  const newObj = (newRecord || {}) as Record<string, unknown>

  return changedFields.map((field) => {
    const oldVal = field in oldObj ? JSON.stringify(oldObj[field], null, 2) : '(not set)'
    const newVal = field in newObj ? JSON.stringify(newObj[field], null, 2) : '(not set)'
    return { field, oldValue: oldVal, newValue: newVal }
  })
}

const selectedLogChanges = computed(() => {
  if (!selectedLog.value || selectedLog.value.operation !== 'UPDATE') {
    return []
  }
  return getChangeDiff(
    selectedLog.value.old_record,
    selectedLog.value.new_record,
    selectedLog.value.changed_fields,
  )
})

const debouncedSearch = useDebounceFn(() => {
  if (unmounted)
    return
  currentPage.value = 1
  fetchAuditLogs()
}, 500)

watch(() => props.orgId, () => {
  membersMap = undefined
  refreshData()
})

watch(search, () => {
  debouncedSearch()
})

watch(actionFilters, () => {
  refreshData()
}, { deep: true })

onMounted(() => {
  fetchAuditLogs()
  document.addEventListener('click', handleClickOutside)
})

onUnmounted(() => {
  unmounted = true
  document.removeEventListener('click', handleClickOutside)
})
</script>

<template>
  <div class="pb-4 md:pb-0">
    <div class="flex items-start justify-between p-3 pb-4 overflow-visible md:items-center">
      <div class="flex h-10 items-center md:mb-0">
        <RefreshButton
          size="sm"
          hide-label-on-mobile
          class="mr-2"
          :label="t('reload')"
          :loading="isLoading"
          @click="refreshData"
        />
      </div>

      <!-- Filter Dropdown - same design as LogTable -->
      <div ref="filterDropdownRef" class="relative h-10 mr-2 md:mr-auto">
        <button
          type="button"
          class="relative d-btn d-btn-outline h-full px-3 font-medium"
          @click="toggleFilterDropdown"
        >
          <div
            v-if="filterActivated"
            class="inline-flex absolute -top-2 -right-2 justify-center items-center w-6 h-6 text-xs font-bold text-white bg-red-500 rounded-full border-2 border-white dark:border-gray-900"
          >
            {{ filterActivated }}
          </div>
          <IconFilter class="mr-2 w-4 h-4" />
          <span class="hidden md:block">{{ t('filter-actions') }}</span>
          <IconDown class="hidden ml-2 w-4 h-4 md:block" />
        </button>
        <Teleport to="body">
          <div
            v-if="filterDropdownOpen"
            class="fixed p-2 w-64 bg-white shadow-lg rounded-lg z-9999 dark:bg-gray-800 border border-gray-200 dark:border-gray-700"
            :style="filterDropdownStyle"
            @click.stop
          >
            <label for="audit-log-filter-search" class="sr-only">{{ t('search') }}</label>
            <input
              id="audit-log-filter-search"
              v-model="filterSearchVal"
              type="text"
              :placeholder="t('search')"
              :aria-label="t('search')"
              class="w-full px-3 py-2 mb-2 text-sm border border-gray-300 rounded-md dark:border-gray-600 dark:bg-gray-700 dark:text-white focus:outline-none focus:ring-2 focus:ring-blue-500"
              @click.stop
            >
            <ul class="max-h-64 overflow-y-auto">
              <li v-for="(f, i) in filterList" :key="i">
                <div
                  class="flex items-center p-2 rounded-sm cursor-pointer hover:bg-gray-100 dark:hover:bg-gray-600"
                >
                  <input
                    :id="`filter-radio-example-${i}`" :checked="actionFilters[f]" type="checkbox"
                    :name="`filter-radio-${i}`"
                    class="w-4 h-4 text-blue-600 bg-gray-100 border-gray-300 dark:bg-gray-700 dark:border-gray-600 dark:ring-offset-gray-800 focus:ring-2 focus:ring-blue-500 dark:focus:ring-blue-600 dark:focus:ring-offset-gray-800"
                    @change="actionFilters[f] = !actionFilters[f]"
                  >
                  <label
                    :for="`filter-radio-example-${i}`"
                    class="ml-2 w-full text-sm font-medium text-gray-900 rounded-sm dark:text-gray-300"
                  >{{ t(f) }}</label>
                </div>
              </li>
              <li v-if="filterList.length === 0" class="p-2 text-sm text-gray-500 dark:text-gray-400 text-center">
                {{ t('no-results') }}
              </li>
            </ul>
          </div>
        </Teleport>
      </div>

      <TableSearchContainer class="flex overflow-hidden md:w-auto">
        <FormField
          v-model="search"
          :placeholder="t('search-by-record-id')"
          :aria-label="t('search-by-record-id')"
          :prefix-icon="IconSearch"
          :disabled="isLoading"
          enterkeyhint="send"
          outer-class="mb-0! md:w-96"
        />
      </TableSearchContainer>
    </div>

    <div class="block overflow-x-auto">
      <table id="custom_table" class="w-full text-sm text-left text-slate-600 dark:text-slate-300">
        <thead class="text-[11px] font-semibold tracking-wider uppercase border-y border-slate-200 text-slate-500 bg-slate-50 dark:border-white/10 dark:text-slate-400 dark:bg-white/[0.03]">
          <tr>
            <th v-for="(col, i) in columns" :key="i" scope="col" class="px-1 py-3 md:px-6" :class="{ 'cursor-pointer': col.sortable, 'hidden md:table-cell': !col.mobile }" @click="sortClick(i)">
              <div class="flex items-center first-letter:uppercase">
                {{ t(col.label) }}
                <div v-if="col.sortable">
                  <IconSortUp v-if="col.sortable === 'asc'" />
                  <IconDown v-else-if="col.sortable === 'desc'" />
                  <IconSort v-else />
                </div>
              </div>
            </th>
          </tr>
        </thead>
        <tbody v-if="!isLoading && auditLogs.length !== 0">
          <tr
            v-for="(elem, i) in auditLogs" :key="i"
            class="border-b border-slate-100 last:border-b-0 transition-colors hover:bg-slate-50 dark:border-white/5 dark:hover:bg-white/[0.03]"
          >
            <template v-for="(col, y) in columns" :key="`${i}_${y}`">
              <td
                :class="`${col.class} ${!col.mobile ? 'hidden md:table-cell' : ''} ${col.key === 'details' ? 'cursor-pointer hover:underline clickable-cell' : ''}`"
                class="px-1 py-1 md:py-4 md:px-6"
                :title="getCellTitle(elem, col)"
                @click.stop="col.key === 'details' ? openDetails(elem) : undefined"
              >
                {{ displayValueKey(elem, col) }}
              </td>
            </template>
          </tr>
        </tbody>
        <tbody v-else-if="!isLoading && auditLogs.length === 0">
          <tr>
            <td :colspan="columns.length" class="px-1 py-1 text-center text-gray-500 md:py-4 md:px-6 dark:text-gray-400">
              {{ t('no_elements_found') }}
            </td>
          </tr>
        </tbody>
        <tbody v-else>
          <tr v-for="i in 10" :key="i" class="max-w-sm" :class="{ 'animate-pulse duration-1000': isLoading }">
            <td v-for="(_, y) in columns" :key="`${i}_${y}`" class="px-1 py-1 md:py-4 md:px-6">
              <div class="bg-gray-200 rounded-full dark:bg-gray-700 max-w-[300px] h-2 mb-2.5" />
            </td>
          </tr>
        </tbody>
      </table>
    </div>

    <nav class="native-bottom-offset fixed bottom-0 left-0 z-40 flex items-center justify-between w-full p-4 bg-white md:relative md:pt-4 md:bg-transparent dark:bg-gray-900 dark:md:bg-transparent" aria-label="Table navigation">
      <button
        v-if="hasMore"
        type="button"
        :disabled="isLoading"
        class="d-btn d-btn-outline whitespace-nowrap font-medium"
        @click="loadMore"
      >
        <IconFastBackward />
        <span>{{ t('load-older') }}</span>
      </button>
    </nav>

    <!-- Details Modal Content -->
    <Teleport v-if="dialogStore.showDialog && dialogStore.dialogOptions?.title === t('audit-log-details')" defer to="#dialog-v2-content">
      <div v-if="selectedLog" class="space-y-4">
        <div v-if="detailsLoading" class="flex items-center justify-center py-8">
          <Spinner size="w-6 h-6" class="text-blue-500" />
        </div>
        <div v-else-if="detailsError" class="py-4 text-sm text-red-600 dark:text-red-400">
          {{ t('error-fetching-audit-logs') }}
        </div>
        <template v-else>
          <div class="flex flex-wrap items-center gap-2">
            <span
              class="px-2 py-1 text-xs font-medium rounded"
              :class="{
                'bg-green-100 text-green-800 dark:bg-green-900 dark:text-green-300': selectedLog.operation === 'INSERT',
                'bg-yellow-100 text-yellow-800 dark:bg-yellow-900 dark:text-yellow-300': selectedLog.operation === 'UPDATE',
                'bg-red-100 text-red-800 dark:bg-red-900 dark:text-red-300': selectedLog.operation === 'DELETE',
              }"
            >
              {{ getOperationLabel(selectedLog.operation) }}
            </span>
            <span class="text-sm text-gray-600 dark:text-gray-400">
              {{ getTableLabel(selectedLog.table_name) }} #{{ selectedLog.record_id }}
            </span>
            <span class="text-sm text-gray-500 dark:text-gray-500">
              {{ formatDate(selectedLog.created_at) }}
            </span>
          </div>

          <div class="space-y-1 text-sm text-gray-700 dark:text-gray-300">
            <div>
              <span class="font-medium">{{ t('source') }}:</span>
              {{ getActorTypeLabel(selectedLog.actor_type) }}
            </div>
            <div v-if="selectedLog.actor_type === 'apikey' && selectedLog.actor_apikey_id">
              <span class="font-medium">{{ t('api-key-id') }}:</span>
              #{{ selectedLog.actor_apikey_id }}
            </div>
            <div v-if="selectedLog.actor_type === 'apikey' && selectedLog.actor_apikey_name">
              <span class="font-medium">{{ t('api-key-name') }}:</span>
              {{ selectedLog.actor_apikey_name }}
            </div>
            <div v-if="getActorUserEmail(selectedLog)">
              <span class="font-medium">{{ t('actor-user-email') }}:</span>
              {{ getActorUserEmail(selectedLog) }}
            </div>
          </div>

          <div v-if="selectedLog.operation === 'UPDATE' && selectedLog.changed_fields?.length">
            <h4 class="font-semibold mb-2 text-gray-900 dark:text-white">
              {{ t('changes') }}
            </h4>
            <div class="space-y-3">
              <div
                v-for="change in selectedLogChanges"
                :key="change.field"
                class="border border-gray-200 dark:border-gray-700 rounded-lg p-3"
              >
                <div class="font-medium text-sm mb-2 text-gray-900 dark:text-white">
                  {{ change.field }}
                </div>
                <div class="grid grid-cols-1 md:grid-cols-2 gap-2">
                  <div class="bg-red-50 dark:bg-red-900/20 p-2 rounded text-xs overflow-x-auto">
                    <div class="text-red-600 dark:text-red-400 text-xs mb-1">
                      {{ t('before') }}
                    </div>
                    <pre class="text-red-700 dark:text-red-300 font-mono whitespace-pre-wrap break-all">{{ change.oldValue }}</pre>
                  </div>
                  <div class="bg-green-50 dark:bg-green-900/20 p-2 rounded text-xs overflow-x-auto">
                    <div class="text-green-600 dark:text-green-400 text-xs mb-1">
                      {{ t('after') }}
                    </div>
                    <pre class="text-green-700 dark:text-green-300 font-mono whitespace-pre-wrap break-all">{{ change.newValue }}</pre>
                  </div>
                </div>
              </div>
            </div>
          </div>

          <div v-else-if="selectedLog.operation === 'INSERT'">
            <h4 class="font-semibold mb-2 text-gray-900 dark:text-white">
              {{ t('new-record') }}
            </h4>
            <pre class="bg-gray-100 dark:bg-gray-700 p-4 rounded-lg text-xs overflow-x-auto whitespace-pre-wrap text-gray-800 dark:text-gray-200">{{ formatJson(selectedLog.new_record) }}</pre>
          </div>

          <div v-else-if="selectedLog.operation === 'DELETE'">
            <h4 class="font-semibold mb-2 text-gray-900 dark:text-white">
              {{ t('deleted-record') }}
            </h4>
            <pre class="bg-gray-100 dark:bg-gray-700 p-4 rounded-lg text-xs overflow-x-auto whitespace-pre-wrap text-gray-800 dark:text-gray-200">{{ formatJson(selectedLog.old_record) }}</pre>
          </div>
        </template>
      </div>
    </Teleport>
  </div>
</template>
