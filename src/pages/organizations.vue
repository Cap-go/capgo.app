<script setup lang="ts">
import type { TableColumn } from '~/components/comp_def'
import type { Organization } from '~/stores/organization'
import { computed, h, onMounted, ref, watch, watchEffect } from 'vue'
import { useI18n } from 'vue-i18n'
import { useRoute, useRouter } from 'vue-router'
import DataTable from '~/components/DataTable.vue'
import PageHeader from '~/components/PageHeader.vue'
import Spinner from '~/components/Spinner.vue'
import IconSettings from '~/icons/settings.svg?component'
import { getCachedImageSrc } from '~/services/imageCache'
import { isNativeAppStoreContext } from '~/services/nativeCompliance'
import { useDisplayStore } from '~/stores/display'
import { getRbacRoleI18nKey, isPendingOrganizationInvite, useOrganizationStore } from '~/stores/organization'

interface OrganizationRow {
  id: string
  gid: string
  name: string
  role: string
  roleLabel: string
  appsCount: number | null
  isInvite: boolean
  isActive: boolean
  org: Organization
}

const { t } = useI18n()
const route = useRoute()
const router = useRouter()
const displayStore = useDisplayStore()
const organizationStore = useOrganizationStore()
const canCreateOrganization = !isNativeAppStoreContext()

type OrganizationSortKey = 'name' | 'roleLabel' | 'appsCount'
type SortDirection = 'asc' | 'desc'

const isLoading = ref(false)
const searchQuery = ref('')
const currentPage = ref(1)
const pageSize = 10
const sortKey = ref<OrganizationSortKey | null>(null)
const sortDirection = ref<SortDirection | null>(null)
let hasMounted = false

function acronym(name: string) {
  const trimmed = name.trim()
  if (!trimmed)
    return '?'
  const parts = trimmed.split(/\s+/)
  const first = parts[0]?.[0] ?? ''
  const second = parts.length > 1 ? (parts[1]?.[0] ?? '') : (parts[0]?.[1] ?? '')
  return (first + second).toUpperCase()
}

function formatRole(org: Organization) {
  if (isPendingOrganizationInvite(org))
    return t('invitation')
  const i18nKey = getRbacRoleI18nKey(org.role)
  return i18nKey ? t(i18nKey) : (org.role || '-')
}

function resolveAppsCount(org: Organization): number | null {
  if (typeof org.app_count === 'number' && Number.isFinite(org.app_count))
    return org.app_count
  if (!isPendingOrganizationInvite(org) && !organizationStore.appsCatalogError && !organizationStore.appsCatalogLoading)
    return organizationStore.getAppsByOrgId(org.gid).length
  return null
}

const allRows = computed<OrganizationRow[]>(() => {
  const activeGid = organizationStore.currentOrganization?.gid
  return organizationStore.organizations.map(org => ({
    id: org.gid,
    gid: org.gid,
    name: org.name,
    role: org.role,
    roleLabel: formatRole(org),
    appsCount: resolveAppsCount(org),
    isInvite: isPendingOrganizationInvite(org),
    isActive: Boolean(activeGid && org.gid === activeGid),
    org,
  }))
})

const filteredRows = computed(() => {
  const q = searchQuery.value.trim().toLowerCase()
  if (!q)
    return allRows.value
  return allRows.value.filter(row =>
    row.name.toLowerCase().includes(q) || row.gid.toLowerCase().includes(q),
  )
})

const sortedRows = computed(() => {
  const rows = filteredRows.value
  const key = sortKey.value
  const direction = sortDirection.value
  if (!key || !direction || rows.length < 2)
    return rows

  const multiplier = direction === 'asc' ? 1 : -1
  const collator = new Intl.Collator(undefined, { sensitivity: 'base', numeric: true })
  return [...rows].sort((a, b) => {
    let diff = 0
    if (key === 'appsCount') {
      if (a.appsCount === null && b.appsCount === null)
        diff = 0
      else if (a.appsCount === null)
        return 1
      else if (b.appsCount === null)
        return -1
      else
        diff = a.appsCount - b.appsCount
    }
    else {
      diff = collator.compare(a[key], b[key])
    }
    if (diff !== 0)
      return diff * multiplier
    const nameTie = collator.compare(a.name, b.name)
    if (nameTie !== 0)
      return nameTie
    return a.gid.localeCompare(b.gid)
  })
})

const totalPages = computed(() => Math.max(1, Math.ceil(sortedRows.value.length / pageSize)))
const normalizedCurrentPage = computed(() => Math.min(Math.max(1, currentPage.value), totalPages.value))

watch([totalPages, isLoading], ([maxPage, loading]) => {
  if (!loading && currentPage.value > maxPage)
    currentPage.value = maxPage
})

const paginatedRows = computed(() => {
  const start = (normalizedCurrentPage.value - 1) * pageSize
  return sortedRows.value.slice(start, start + pageSize)
})

function isSortableKey(key: string): key is OrganizationSortKey {
  return key === 'name' || key === 'roleLabel' || key === 'appsCount'
}

function getColumnSortable(key: OrganizationSortKey): TableColumn<OrganizationRow>['sortable'] {
  return sortKey.value === key && sortDirection.value ? sortDirection.value : true
}

function handleColumnsUpdate(updatedColumns: TableColumn<OrganizationRow>[]) {
  const activeColumn = updatedColumns.find(
    col => isSortableKey(col.key) && (col.sortable === 'asc' || col.sortable === 'desc'),
  )
  const nextKey: OrganizationSortKey | null = activeColumn && isSortableKey(activeColumn.key)
    ? activeColumn.key
    : null
  const nextDirection: SortDirection | null = activeColumn && (activeColumn.sortable === 'asc' || activeColumn.sortable === 'desc')
    ? activeColumn.sortable
    : null

  if (nextKey === sortKey.value && nextDirection === sortDirection.value)
    return

  sortKey.value = nextKey
  sortDirection.value = nextDirection
  if (hasMounted)
    currentPage.value = 1
}

function openOrganization(row: OrganizationRow) {
  if (row.isInvite) {
    void router.push({ path: '/apps', query: { invite_org: row.gid } })
    return
  }
  organizationStore.setCurrentOrganization(row.gid)
  void router.push('/apps')
}

function openOrganizationSettings(row: OrganizationRow) {
  if (row.isInvite)
    return
  organizationStore.setCurrentOrganization(row.gid)
  void router.push('/settings/organization')
}

function createOrganization() {
  if (!canCreateOrganization)
    return
  void router.push({ path: '/onboarding/app', query: { new_org: '1' } })
}

async function reloadOrganizations() {
  if (isLoading.value)
    return
  isLoading.value = true
  try {
    await organizationStore.fetchOrganizations()
  }
  finally {
    isLoading.value = false
  }
}

function renderLogo(org: Organization) {
  if (org.logo) {
    return h('img', {
      src: getCachedImageSrc(org.logo),
      alt: `${org.name} logo`,
      class: 'size-9 shrink-0 rounded-lg object-cover ring-1 ring-slate-200 dark:ring-white/10',
      width: 36,
      height: 36,
    })
  }
  if (org.logo_is_loading) {
    return h('span', {
      class: 'flex size-9 shrink-0 items-center justify-center rounded-lg bg-slate-200 dark:bg-slate-700',
    }, [
      h(Spinner, { size: 'size-4', color: 'fill-blue-500 text-slate-300 dark:text-slate-600' }),
    ])
  }
  return h('span', {
    'class': 'flex size-9 shrink-0 items-center justify-center rounded-lg bg-slate-200 text-xs font-semibold text-slate-700 dark:bg-slate-700 dark:text-slate-200',
    'aria-hidden': 'true',
  }, acronym(org.name))
}

const columns = computed<TableColumn<OrganizationRow>[]>(() => [
  {
    label: t('name'),
    key: 'name',
    mobile: true,
    sortable: getColumnSortable('name'),
    head: true,
    onClick: item => openOrganization(item),
    renderFunction: (item) => {
      const badges = []
      if (item.isActive) {
        badges.push(h('span', {
          class: 'd-badge d-badge-xs border-0 bg-azure-500/15 font-medium text-azure-700 dark:bg-azure-500/20 dark:text-azure-200',
        }, t('active')))
      }
      if (item.isInvite) {
        badges.push(h('span', {
          class: 'd-badge d-badge-xs d-badge-warning border-0 bg-amber-100 font-medium text-amber-800 dark:bg-amber-500/20 dark:text-amber-200',
        }, t('invitation')))
      }
      return h('div', { class: 'flex min-w-0 items-center gap-3' }, [
        renderLogo(item.org),
        h('div', { class: 'min-w-0' }, [
          h('div', { class: 'flex flex-wrap items-center gap-2' }, [
            h('span', { class: 'truncate font-medium text-slate-900 dark:text-white' }, item.name),
            ...badges,
          ]),
        ]),
      ])
    },
  },
  {
    label: t('role'),
    key: 'roleLabel',
    sortable: getColumnSortable('roleLabel'),
    mobile: true,
    onClick: item => openOrganization(item),
  },
  {
    label: t('apps'),
    key: 'appsCount',
    sortable: getColumnSortable('appsCount'),
    mobile: true,
    onClick: item => openOrganization(item),
    renderFunction: item => h(
      'span',
      { class: 'tabular-nums text-slate-600 dark:text-slate-300' },
      item.appsCount === null ? '—' : String(item.appsCount),
    ),
  },
  {
    label: t('actions'),
    key: 'actions',
    mobile: true,
    actions: [
      {
        title: t('settings'),
        icon: IconSettings,
        visible: item => !item.isInvite,
        onClick: item => openOrganizationSettings(item),
      },
    ],
  },
])

onMounted(async () => {
  hasMounted = true
  if (!organizationStore.organizations.length) {
    isLoading.value = true
    try {
      await organizationStore.awaitInitialLoad()
    }
    finally {
      isLoading.value = false
    }
  }
})

watchEffect(() => {
  if (route.path === '/organizations')
    displayStore.NavTitle = t('organizations')
})
displayStore.defaultBack = '/apps'
</script>

<template>
  <div class="relative h-full pb-4 overflow-hidden">
    <div class="w-full h-full px-4 pt-4 mx-auto mb-8 overflow-y-auto sm:px-6 lg:px-8 max-w-9xl max-h-fit">
      <div class="space-y-4">
        <PageHeader
          :title="t('organizations')"
          :help="t('organizations-help')"
        />

        <div class="flex flex-col overflow-hidden bg-white border shadow-sm md:rounded-xl border-slate-200 dark:bg-slate-800/60 dark:border-white/10">
          <DataTable
            :columns="columns"
            :element-list="paginatedRows"
            :total="sortedRows.length"
            :offset="pageSize"
            :current-page="normalizedCurrentPage"
            :search="searchQuery"
            :is-loading="isLoading"
            :auto-reload="false"
            :show-add="canCreateOrganization"
            :add-to="{ path: '/onboarding/app', query: { new_org: '1' } }"
            add-button-test-id="organizations-add-button"
            :search-placeholder="t('search-organizations')"
            @add="createOrganization"
            @reload="reloadOrganizations"
            @update:columns="handleColumnsUpdate"
            @update:current-page="(page: number) => { currentPage = page }"
            @update:search="(query: string) => { searchQuery = query; currentPage = 1 }"
          />
        </div>
      </div>
    </div>
  </div>
</template>
