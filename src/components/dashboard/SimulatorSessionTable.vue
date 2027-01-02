<script setup lang="ts">
import type { TableColumn } from '~/components/comp_def'
import type { SimulatorSummary } from '~/services/simulatorSessions'
import { computed, h, ref } from 'vue'
import { useI18n } from 'vue-i18n'
import DataTable from '~/components/DataTable.vue'
import IconOpen from '~/icons/external-link.svg?component'
import IconStop from '~/icons/stop-circle.svg?component'
import { formatLocalDateTime } from '~/services/date'
import { formatSimulatorDuration } from '~/services/simulatorSessions'
import { openSimulator } from '~/services/simulatorViewer'

// One simulator session as the table shows it: `running` is true while this
// console still treats it as live (Open and Stop apply only then).
export interface SimulatorRow extends SimulatorSummary {
  running: boolean
}

const props = defineProps<{
  appId: string
  rows: SimulatorRow[]
  isLoading: boolean
  busy: boolean
  stoppingId: string
}>()

const emit = defineEmits<{ stop: [id: string], reload: [] }>()
const search = defineModel<string>('search', { default: '' })

const { t } = useI18n()
const currentPage = ref(1)

function platformLabel(platform: string) {
  if (platform === 'android')
    return t('platform-android')
  return platform === 'ios' ? t('platform-ios') : '-'
}

const filteredRows = computed(() => {
  const query = search.value.trim().toLowerCase()
  if (!query)
    return props.rows
  return props.rows.filter(row => [platformLabel(row.platform), statusLabel(row), row.id]
    .some(value => value.toLowerCase().includes(query)))
})

function statusLabel(row: SimulatorRow) {
  if (row.id === props.stoppingId)
    return t('simulator-stopping')
  if (row.running || row.status === 'in-progress')
    return t('simulator-running')
  if (row.status === 'errored')
    return t('simulator-status-errored')
  return t('simulator-status-stopped')
}

function statusClass(row: SimulatorRow) {
  if (row.running || row.status === 'in-progress')
    return 'border-emerald-200 bg-emerald-50 text-emerald-700 dark:border-emerald-800 dark:bg-emerald-950/40 dark:text-emerald-300'
  if (row.status === 'errored')
    return 'border-red-200 bg-red-50 text-red-700 dark:border-red-800 dark:bg-red-950/40 dark:text-red-300'
  return 'border-slate-200 bg-slate-50 text-slate-600 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300'
}

function statusCell(row: SimulatorRow) {
  return h('span', {
    'class': `inline-flex items-center px-2 py-1 text-xs font-medium border rounded-full ${statusClass(row)}`,
    'data-test': 'simulator-status',
  }, statusLabel(row))
}

const columns = ref<TableColumn<SimulatorRow>[]>([
  {
    label: t('platform'),
    key: 'platform',
    mobile: true,
    head: true,
    displayFunction: row => platformLabel(row.platform),
  },
  {
    label: t('status'),
    key: 'status',
    mobile: true,
    renderFunction: statusCell,
  },
  {
    label: t('simulator-started-column'),
    key: 'started_at',
    mobile: false,
    displayFunction: row => row.started_at ? formatLocalDateTime(row.started_at) : '',
  },
  {
    label: t('simulator-ran-column'),
    key: 'build_time_seconds',
    mobile: true,
    displayFunction: row => formatSimulatorDuration(row.build_time_seconds),
  },
  {
    label: t('simulator-counted-column'),
    key: 'billable_seconds',
    mobile: false,
    displayFunction: row => formatSimulatorDuration(row.billable_seconds ?? row.build_time_seconds),
  },
  {
    key: 'action',
    label: t('action'),
    mobile: true,
    actions: [
      {
        icon: IconOpen,
        title: t('simulator-open'),
        testId: 'simulator-open',
        visible: row => row.running && !!row.url,
        onClick: row => openSimulator(props.appId, row.id, row.url),
      },
      {
        icon: IconStop,
        title: t('stop-simulator'),
        testId: 'simulator-stop',
        visible: row => row.running,
        disabled: () => props.busy,
        onClick: row => emit('stop', row.id),
      },
    ],
  },
])
</script>

<template>
  <DataTable
    v-model:columns="columns"
    v-model:current-page="currentPage"
    v-model:search="search"
    :total="filteredRows.length"
    :element-list="filteredRows"
    :is-loading="isLoading"
    :auto-reload="false"
    :mobile-fixed-pagination="false"
    :search-placeholder="t('simulator-search')"
    :empty-description="t('simulator-empty')"
    @reload="emit('reload')"
    @reset="emit('reload')"
  >
    <template #toolbar-actions>
      <slot name="toolbar-actions" />
    </template>
  </DataTable>
</template>
