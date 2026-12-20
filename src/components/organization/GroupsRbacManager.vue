<script setup lang="ts">
import type { Ref } from 'vue'
import type { TableColumn } from '~/components/comp_def'
import { computed, ref, shallowRef, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { useRouter } from 'vue-router'
import { toast } from 'vue-sonner'
import DataTable from '~/components/DataTable.vue'
import PageHeader from '~/components/PageHeader.vue'
import IconTrash from '~/icons/trash.svg?component'
import IconWrench from '~/icons/wrench.svg?component'
import { getCapgoApiErrorCode, invokeCapgoApi } from '~/services/capgoApi'
import { useConsole } from '~/services/console'
import { FunctionsHttpError } from '~/services/consoleClient'
import { formatDate } from '~/services/date'
import { useDialogV2Store } from '~/stores/dialogv2'
import { getRbacRoleI18nKey } from '~/stores/organization'

interface Group {
  id: string
  org_id: string
  name: string
  description: string | null
  created_at: string
  is_system: boolean
}

interface GroupRow extends Group {
  org_role: string | null
}

const props = defineProps<{
  orgId: string
  canManage: boolean
}>()

const { t } = useI18n()
const router = useRouter()
const capgo = useConsole()
const dialogStore = useDialogV2Store()

const isLoading = ref(false)
const isSubmitting = ref(false)
const groupRows = shallowRef<GroupRow[]>([])
let loadGeneration = 0
let loadedOrgId: string | null = null
let isDeleteFlowActive = false

const search = ref('')
const currentPage = ref(1)
const columns: Ref<TableColumn[]> = ref<TableColumn[]>([])

const filteredGroups = computed(() => {
  if (!search.value)
    return groupRows.value
  const searchLower = search.value.toLowerCase()
  return groupRows.value.filter((group: GroupRow) =>
    group.name.toLowerCase().includes(searchLower)
    || (group.description || '').toLowerCase().includes(searchLower)
    || getRoleDisplayName(group.org_role || '').toLowerCase().includes(searchLower),
  )
})

const dynamicColumns = computed<TableColumn[]>(() => {
  const tableColumns: TableColumn[] = [
    {
      label: t('name'),
      key: 'name',
      mobile: true,
      sortable: true,
      head: true,
    },
    {
      label: t('description'),
      key: 'description',
      mobile: false,
      displayFunction: (group: GroupRow) => group.description || t('none'),
    },
    {
      label: t('role'),
      key: 'org_role',
      mobile: true,
      displayFunction: (group: GroupRow) => group.org_role ? getRoleDisplayName(group.org_role) : t('none'),
    },
    {
      label: t('granted-at'),
      key: 'created_at',
      mobile: false,
      displayFunction: (group: GroupRow) => formatDate(group.created_at),
    },
  ]

  if (props.canManage) {
    tableColumns.push({
      key: 'actions',
      label: t('actions'),
      mobile: true,
      actions: [
        {
          icon: IconWrench,
          title: t('manage'),
          to: (group: GroupRow) => `/settings/organization/groups/${group.id}`,
          onClick: (group: GroupRow) => router.push(`/settings/organization/groups/${group.id}`),
        },
        {
          icon: IconTrash,
          title: t('remove'),
          onClick: (group: GroupRow) => deleteGroup(group),
        },
      ],
    })
  }

  return tableColumns
})

watch(dynamicColumns, (newColumns: TableColumn[]) => {
  columns.value = newColumns
}, { immediate: true })

watch(() => props.orgId, async (orgId: string) => {
  if (!orgId) {
    loadGeneration += 1
    loadedOrgId = null
    groupRows.value = []
    isLoading.value = false
    return
  }
  search.value = ''
  currentPage.value = 1
  await refreshData()
}, { immediate: true })

async function refreshData() {
  const targetOrgId = props.orgId
  if (!targetOrgId)
    return

  if (loadedOrgId !== targetOrgId) {
    loadedOrgId = null
    groupRows.value = []
  }

  const generation = ++loadGeneration
  isLoading.value = true
  try {
    const [loadedGroups, orgRoles] = await Promise.all([
      fetchGroups(targetOrgId),
      fetchGroupOrgRoles(targetOrgId),
    ])
    if (generation !== loadGeneration || props.orgId !== targetOrgId)
      return
    loadedOrgId = targetOrgId
    groupRows.value = loadedGroups.map(group => ({
      ...group,
      org_role: orgRoles.get(group.id) ?? null,
    }))
  }
  catch (error) {
    if (generation !== loadGeneration || props.orgId !== targetOrgId)
      return
    console.error('Error loading groups:', error)
    toast.error(t('error-fetching-groups'))
  }
  finally {
    if (generation === loadGeneration)
      isLoading.value = false
  }
}

async function fetchGroups(targetOrgId = props.orgId): Promise<Group[]> {
  const { data, error } = await capgo
    .from('groups')
    .select('id, org_id, name, description, created_at, is_system')
    .eq('org_id', targetOrgId)
    .order('name', { ascending: true })

  if (error)
    throw error

  return (Array.isArray(data) ? data : []).map(group => ({
    ...group,
    is_system: group.is_system === true,
  })) as Group[]
}

async function fetchGroupOrgRoles(targetOrgId: string) {
  const { data, error } = await capgo
    .from('role_bindings')
    .select('principal_id, roles(name)')
    .eq('org_id', targetOrgId)
    .eq('principal_type', 'group')
    .eq('scope_type', 'org')

  if (error)
    throw error

  const orgRoles = new Map<string, string | null>()
  for (const binding of data ?? []) {
    // Match the first binding even when its joined role is unavailable.
    if (!orgRoles.has(binding.principal_id))
      orgRoles.set(binding.principal_id, binding.roles?.name || null)
  }
  return orgRoles
}

function getRoleDisplayName(roleName: string): string {
  const i18nKey = getRbacRoleI18nKey(roleName)
  return i18nKey ? t(i18nKey) : roleName.replaceAll('_', ' ')
}

function navigateToCreate() {
  if (!props.canManage)
    return
  router.push('/settings/organization/groups/new')
}

async function toastForGroupDeleteError(error: unknown) {
  const apiError = (await getCapgoApiErrorCode(error) ?? '').toLowerCase()
  const status = error instanceof FunctionsHttpError && error.context instanceof Response
    ? error.context.status
    : undefined

  // Prefer HTTP status + stable substrings over exact backend copy.
  if (status === 409 || apiError.includes('last org_super_admin'))
    toast.error(t('alert-cannot-delete-owner-title'))
  else if (apiError.includes('system group'))
    toast.error(t('cannot-delete-system-group'))
  else if (apiError.includes('higher privileges'))
    toast.error(t('cannot-manage-higher-privilege-group'))
  else
    toast.error(t('error-removing-group'))
}

async function deleteGroup(group: GroupRow) {
  if (!props.canManage || isSubmitting.value || isDeleteFlowActive)
    return

  if (group.is_system) {
    toast.error(t('cannot-delete-system-group'))
    return
  }

  isDeleteFlowActive = true
  try {
    dialogStore.openDialog({
      id: 'delete-group-confirmation',
      title: t('remove-group'),
      description: t('remove-group-confirmation'),
      buttons: [
        {
          text: t('button-cancel'),
          role: 'cancel',
        },
        {
          text: t('remove'),
          role: 'danger',
        },
      ],
    })

    const wasCanceled = await dialogStore.onDialogDismiss()
    if (wasCanceled || dialogStore.lastButtonRole !== 'danger')
      return

    isSubmitting.value = true
    try {
      // Direct PostgREST delete / delete_group_with_bindings hit GROUP_DELETE_FORBIDDEN
      // for JWT callers; private API deletes as an internal request role.
      const { error } = await invokeCapgoApi(`private/groups/${group.id}`, {
        method: 'DELETE',
      })

      if (error) {
        await toastForGroupDeleteError(error)
        return
      }

      toast.success(t('group-removed'))
      await refreshData()
    }
    catch (error) {
      console.error('Error deleting group:', error)
      toast.error(t('error-removing-group'))
    }
    finally {
      isSubmitting.value = false
    }
  }
  finally {
    isDeleteFlowActive = false
  }
}

async function reload() {
  await refreshData()
}
</script>

<template>
  <div>
    <div class="flex flex-col h-full pb-8 md:pb-0 max-h-fit grow">
      <PageHeader
        class="w-full px-4 pt-4 mb-5 sm:px-0 md:pt-0"
        :title="t('groups')"
        :help="t('groups-create-description')"
        docs-url="https://capgo.app/docs/webapp/organization-roles/"
      />
      <div class="overflow-hidden bg-white border shadow-sm md:rounded-xl border-slate-200 dark:border-white/10 dark:bg-slate-800/60">
        <DataTable
          v-model:columns="columns"
          v-model:current-page="currentPage"
          v-model:search="search"
          :show-add="props.canManage"
          add-to="/settings/organization/groups/new"
          :total="filteredGroups.length"
          :element-list="filteredGroups"
          :search-placeholder="t('search-groups')"
          :is-loading="isLoading"
          :auto-reload="false"
          @reload="reload"
          @reset="refreshData"
          @add="navigateToCreate"
        />
      </div>
    </div>
  </div>
</template>
