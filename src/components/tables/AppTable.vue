<script setup lang="ts">
import type { TableColumn } from '~/components/comp_def'
import type { Database } from '~/types/database.types'
import { Capacitor } from '@capacitor/core'
import { computed, h, ref, watch, watchEffect } from 'vue'
import { useI18n } from 'vue-i18n'
import { useRouter } from 'vue-router'
import { toast } from 'vue-sonner'
import Spinner from '~/components/Spinner.vue'
import IconSettings from '~/icons/settings.svg?component'
import { useConsole } from '~/services/console'
import { formatDate } from '~/services/date'
import { useMainStore } from '~/stores/main'
import { getRbacRoleI18nKey, useOrganizationStore } from '~/stores/organization'

type AppRow = Omit<Database['public']['Tables']['apps']['Row'], 'onboarding' | 'device_data_collection' | 'transfer_history'> & {
  onboarding?: unknown
  device_data_collection?: unknown
  transfer_history?: unknown
}

const props = defineProps<{
  apps: AppRow[]
  deleteButton: boolean
  total?: number
  /** Fixed page size for server-side pagination controls */
  offset?: number
  currentPage?: number
  search?: string
  serverSidePagination?: boolean
  isLoading?: boolean
  addDisabled?: boolean
  addTooltip?: string
}>()
const emit = defineEmits([
  'addApp',
  'update:currentPage',
  'update:search',
  'reload',
  'reset',
])
const { t } = useI18n()
const isMobile = Capacitor.isNativePlatform()
const capgo = useConsole()
const router = useRouter()
const internalSearch = ref(props.search || '')
const internalCurrentPage = ref(props.currentPage || 1)
// The parent can move the page itself (e.g. back to page 1 when a later page comes back empty).
watch(() => props.currentPage, (page) => {
  if (page && page !== internalCurrentPage.value)
    internalCurrentPage.value = page
})
const filters = ref({})
const main = useMainStore()
const organizationStore = useOrganizationStore()
const appRoleByAppId = ref<Map<string, string>>(new Map())
const appRoleLoaded = ref(false)

// Create enriched apps with MAU data directly from props.apps so removals and empty states never render stale rows.
const mauDataLoaded = ref(false)
let mauLoadPromise: Promise<void> | null = null

function ensureMauLoaded() {
  if (mauDataLoaded.value)
    return Promise.resolve()
  if (mauLoadPromise)
    return mauLoadPromise

  mauLoadPromise = (async () => {
    await main.awaitInitialLoad()
    mauDataLoaded.value = true
  })().finally(() => {
    mauLoadPromise = null
  })

  return mauLoadPromise
}

watchEffect(() => {
  if (props.apps.length > 0 && !mauDataLoaded.value)
    void ensureMauLoaded()
})

const mauByAppId = computed(() => {
  const totals = new Map<string, number>()
  if (!mauDataLoaded.value)
    return totals

  for (const entry of main.dashboardByapp) {
    if (!entry.app_id)
      continue
    totals.set(entry.app_id, (totals.get(entry.app_id) ?? 0) + (entry.mau ?? 0))
  }
  return totals
})

const appsWithMau = computed(() => {
  if (!mauDataLoaded.value)
    return props.apps as any[]

  return props.apps.map((app: any) => ({
    ...app,
    mau: mauByAppId.value.get(app.app_id) ?? 0,
  }))
})

async function loadAppRoles() {
  const userId = main.user?.id
  const orgId = organizationStore.currentOrganization?.gid
  if (!userId || !orgId) {
    appRoleByAppId.value = new Map()
    appRoleLoaded.value = false
    return
  }

  appRoleLoaded.value = false
  try {
    const { data, error } = await capgo.rpc('get_org_user_access_rbac', {
      p_user_id: userId,
      p_org_id: orgId,
    })

    if (error)
      throw error

    const next = new Map<string, string>()
    for (const row of (data as any[] || [])) {
      if (row.scope_type === 'app' && row.app_id && row.role_name) {
        next.set(row.app_id, row.role_name)
      }
    }
    appRoleByAppId.value = next
  }
  catch (error) {
    console.error('Error loading app roles:', error)
    appRoleByAppId.value = new Map()
  }
  finally {
    appRoleLoaded.value = true
  }
}

watchEffect(async () => {
  if (props.apps.length > 0) {
    await loadAppRoles()
  }
  else {
    appRoleByAppId.value = new Map()
  }
})

function renderAvatar(item: any) {
  const sourceItem = props.apps.find((app: any) => app.app_id === item.app_id) as any || item
  const appName = sourceItem.name || item.name

  if (sourceItem.icon_url) {
    return h('img', {
      src: sourceItem.icon_url,
      alt: `App icon ${appName}`,
      class: 'mr-2 rounded-sm shrink-0 sm:mr-3 d-mask d-mask-squircle',
      width: 42,
      height: 42,
    })
  }

  if (sourceItem.icon_url_loading) {
    return h('div', {
      class: 'flex items-center justify-center mr-2 bg-gray-700 rounded-sm shrink-0 sm:mr-3 d-mask d-mask-squircle',
      style: 'width: 42px; height: 42px;',
    }, [
      h(Spinner, { 'inline': true, 'class': 'size-5 text-blue-400', 'aria-hidden': 'true' }),
      h('span', { class: 'sr-only' }, t('loading')),
    ])
  }

  return h('div', { class: 'p-2 mr-2 text-xl bg-gray-700 rounded-sm shrink-0 sm:mr-3 d-mask d-mask-squircle' }, [
    h('span', { class: 'font-medium text-gray-300' }, (appName?.slice(0, 2).toUpperCase() || 'AP')),
  ])
}

const columns = ref<TableColumn[]>([
  {
    label: t('name'),
    key: 'name',
    mobile: true,
    sortable: true,
    head: true,
    to: item => `/app/${item.app_id}`,
    onClick: item => openPackage(item),
    renderFunction: (item) => {
      const avatar = renderAvatar(item)
      const displayName = item.name || item.app_id
      const showSubtitle = Boolean(item.app_id && item.name && item.name !== item.app_id)

      return h('div', { class: 'flex items-center text-slate-800 dark:text-white' }, [
        avatar,
        h('div', { class: 'min-w-0 max-w-[13rem]' }, [
          h('div', { class: 'truncate font-medium', title: displayName }, displayName),
          showSubtitle
            ? h('div', { 'class': 'truncate font-mono text-xs text-slate-500 dark:text-slate-400', 'data-test': 'app-table-app-id', 'title': item.app_id }, item.app_id)
            : null,
        ]),
      ])
    },
  },
  {
    label: t('last-version'),
    key: 'last_version',
    mobile: true,
    sortable: true,
    onClick: item => openOneVersion(item),
  },
  {
    label: t('last-upload'),
    key: 'last_upload_at',
    mobile: false,
    sortable: 'desc',
    displayFunction: item => formatDate(item.last_upload_at ?? ''),
  },
  {
    label: t('mau'),
    key: 'mau',
    mobile: false,
    sortable: true,
  },
  {
    label: t('app-perm'),
    key: 'perm',
    mobile: false,
    displayFunction: (item) => {
      if (!appRoleLoaded.value)
        return t('loading')

      const appRole = appRoleByAppId.value.get(item.app_id)
      const orgRole = organizationStore.getOrgByAppId(item.app_id)?.role
      const roleName = appRole || orgRole

      if (!roleName)
        return t('unknown')

      // Get i18n key and translate, or fallback to human-readable format
      const i18nKey = getRbacRoleI18nKey(roleName)
      return i18nKey ? t(i18nKey) : roleName.replaceAll('_', ' ')
    },
  },
  {
    label: '',
    key: 'actions',
    mobile: true,
    actions: [
      {
        icon: IconSettings,
        title: () => t('settings'),
        to: item => `/app/${item.app_id}/settings`,
        onClick: item => openSettings(item),
      },
    ],
  },
])

function openSettings(app: Database['public']['Tables']['apps']['Row']) {
  router.push(`/app/${app.app_id}/settings`)
}

function openPackage(app: Database['public']['Tables']['apps']['Row']) {
  router.push(`/app/${app.app_id}`)
}

async function openOneVersion(app: Database['public']['Tables']['apps']['Row']) {
  if (!app.last_version)
    return
  const { data: versionData, error } = await capgo
    .from('app_versions')
    .select('id')
    .eq('app_id', app.app_id)
    .eq('name', app.last_version)
    .single()

  if (error || !versionData?.id) {
    console.error('Failed to find bundle version:', error)
    toast.error(t('cannot-find-version'))
    return
  }

  router.push(`/app/${app.app_id}/bundle/${versionData.id}`)
}

type SortableApp = Record<string, any>

type SortDirection = 'asc' | 'desc'

function normalizeSortValue(value: any, key: string) {
  if (key === 'mau')
    return value ?? 0

  return value ?? ''
}

function compareSortValues(aVal: any, bVal: any, direction: SortDirection) {
  if (typeof aVal === 'number' && typeof bVal === 'number') {
    const numericComparison = aVal - bVal
    return direction === 'asc' ? numericComparison : -numericComparison
  }

  const stringComparison = String(aVal).toLowerCase().localeCompare(String(bVal).toLowerCase())
  return direction === 'asc' ? stringComparison : -stringComparison
}

function sortAppsByColumn(apps: SortableApp[], sortColumn: TableColumn) {
  const key = sortColumn.key
  const direction: SortDirection = sortColumn.sortable === 'asc' ? 'asc' : 'desc'

  return [...apps].sort((a, b) => compareSortValues(
    normalizeSortValue(a[key], key),
    normalizeSortValue(b[key], key),
    direction,
  ))
}

// Filter apps based on search term
const filteredApps = computed(() => {
  // If MAU data isn't loaded yet, return original apps
  if (!mauDataLoaded.value) {
    // Return original apps while MAU is loading (without MAU column being sortable)
    return props.apps as any[]
  }

  let apps = appsWithMau.value

  // Apply search filter (only for client-side pagination)
  if (!props.serverSidePagination && internalSearch.value) {
    const searchLower = internalSearch.value.toLowerCase()
    apps = apps.filter((app) => {
      // Search by name (primary)
      const nameMatch = app.name?.toLowerCase().includes(searchLower)

      // Search by app_id (bundle ID - bonus feature)
      const bundleIdMatch = app.app_id.toLowerCase().includes(searchLower)

      return nameMatch || bundleIdMatch
    })
  }

  // Apply sorting by the raw value so dates order by ISO timestamps instead of localized labels.
  const sortColumn = columns.value.find(col => col.sortable && typeof col.sortable === 'string')
  if (sortColumn)
    return sortAppsByColumn(apps, sortColumn)

  return apps
})
</script>

<template>
  <div class="native-table-pad block w-full pb-14 md:pb-0">
    <div
      class="w-full col-span-full xl:col-span-16"
    >
      <DataTable
        v-model:filters="filters"
        v-model:columns="columns"
        v-model:current-page="internalCurrentPage"
        v-model:search="internalSearch"
        search-on-enter
        :show-add="!isMobile"
        :add-disabled="props.addDisabled"
        add-to="/app/new"
        :add-tooltip="props.addTooltip"
        :total="props.total ?? filteredApps.length"
        :offset="props.offset"
        :element-list="filteredApps"
        :search-placeholder="t('search-by-name-or-app-id')"
        :is-loading="props.isLoading ?? false"
        :auto-reload="false"
        filter-text="Filters"
        @add="emit('addApp')"
        @reload="emit('reload')"
        @reset="emit('reset')"
        @update:current-page="(page) => emit('update:currentPage', page)"
        @update:search="(val) => emit('update:search', val)"
      />
    </div>
  </div>
</template>

<style scoped>
@media (min-width: 768px) {
  .native-table-pad :deep(#custom_table thead th),
  .native-table-pad :deep(#custom_table tbody th),
  .native-table-pad :deep(#custom_table tbody td) {
    padding-left: 1rem;
    padding-right: 1rem;
  }
}
</style>
