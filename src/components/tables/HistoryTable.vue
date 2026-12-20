<script setup lang="ts">
import type { TableColumn, TableSort } from '~/components/comp_def'
import { computedAsync } from '@vueuse/core'
import { computed, onMounted, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { useRouter } from 'vue-router'
import { toast } from 'vue-sonner'
import { z } from 'zod'
import { confirmAndRollbackChannel, readChannelRollbackContext } from '~/services/channelRollback'
import { useConsole } from '~/services/console'
import { formatDate } from '~/services/date'
import { createHistoryContextLoader } from '~/services/historyContext'
import { checkPermissions } from '~/services/permissions'
import { useOrganizationStore } from '~/stores/organization'
import { escapeIlike } from '~/utils/ilike'

// Define custom type for deploy_history since it doesn't exist in Database types
interface DeployHistory {
  id: number
  version_id: number
  app_id: string
  channel_id: number
  deployed_at: string
  version: {
    id: number
    name: string
    app_id: string
    created_at: string
    deleted?: boolean
  }
  channel?: {
    id: number
    name: string
  }
  created_by: string
  user: {
    uid: string
    email: string
  } | null
  // For bundle history: distinguish between assigned and removed events
  event_type?: 'assigned' | 'removed'
}

const props = defineProps<{
  channelId?: number
  bundleId?: number
  appId: string
}>()

const bundleRemovalsSchema = z.object({
  data: z.array(z.object({
    id: z.number(),
    record_id: z.string(),
    user_id: z.string().nullable(),
    created_at: z.string(),
  })),
  count: z.number().int().nonnegative(),
})

const canRollbackBundle = computedAsync(async () => {
  if (!props.appId || !props.channelId)
    return false
  return await checkPermissions('channel.rollback_bundle', { appId: props.appId, channelId: props.channelId })
}, false)

const members = ref([] as ExtendedOrganizationMembers)
const { t } = useI18n()
const router = useRouter()
const capgo = useConsole()
const organizationStore = useOrganizationStore()

const deployHistory = ref<DeployHistory[]>([])
const loading = ref(true)
const sort = ref<TableSort>({
  deployed_at: 'desc',
})
const search = ref('')
const page = ref(1)
const pageSize = ref(10)
const total = ref(0)
const currentVersionId = ref<number | null>(null)
let latestDeployHistoryRequestId = 0

// Fetch current channel's version_id (only relevant for channel mode)
async function fetchCurrentVersion(isCurrent: () => boolean = () => true): Promise<boolean> {
  // Skip if in bundle mode
  if (props.bundleId)
    return true

  if (!props.channelId)
    return true

  const context = await readChannelRollbackContext(props.channelId)
  if (!context)
    return false
  if (isCurrent())
    currentVersionId.value = context.versionId
  return true
}

// Check if an item is the current version
function isCurrentVersion(item: DeployHistory): boolean {
  return item.version_id === currentVersionId.value
}

// Check if we're in bundle mode (showing deployment history for a specific bundle)
const isBundleMode = computed(() => !!props.bundleId)

function openOneChannel(item: DeployHistory) {
  if (item.channel?.id) {
    router.push(`/app/${props.appId}/channel/${item.channel.id}`)
  }
}

const columns = computed<TableColumn[]>(() => {
  // Bundle mode: show channel name instead of bundle name, and no rollback
  if (isBundleMode.value) {
    return [
      {
        label: t('channel'),
        key: 'channel.name',
        mobile: true,
        sortable: false,
        displayFunction: item => item.channel?.name || '-',
        to: (item: DeployHistory) => (item.channel?.id ? `/app/${props.appId}/channel/${item.channel.id}` : null),
        onClick: (item: DeployHistory) => openOneChannel(item),
      },
      {
        label: t('event'),
        key: 'event_type',
        mobile: true,
        sortable: false,
        displayFunction: item => item.event_type === 'removed' ? t('removed') : t('assigned'),
      },
      {
        label: t('date'),
        key: 'deployed_at',
        mobile: true,
        sortable: sort.value.deployed_at ?? true,
        displayFunction: item => formatDate(item.deployed_at),
      },
      {
        label: t('by'),
        key: 'created_by',
        mobile: false,
        displayFunction: item => item.user?.email || '-',
      },
    ]
  }

  const channelColumns: TableColumn[] = [
    {
      label: t('bundle-number'),
      key: 'version.name',
      mobile: true,
      sortable: false,
      displayFunction: item => item.version.name,
      to: (item: DeployHistory) => (!item.version?.deleted ? `/app/${props.appId}/bundle/${item.version_id}` : null),
      onClick: (item: DeployHistory) => openOneVersion(item),
    },
    {
      label: t('deploy-date'),
      key: 'deployed_at',
      mobile: true,
      sortable: sort.value.deployed_at ?? true,
      displayFunction: item => formatDate(item.deployed_at),
    },
    {
      label: t('deployed-by'),
      key: 'created_by',
      mobile: false,
      displayFunction: item => item.user?.email || '-',
    },
  ]

  if (!canRollbackBundle.value)
    return channelColumns

  channelColumns.push(
    {
      label: t('action'),
      key: 'rollback',
      mobile: true,
      class: 'text-center',
      displayFunction: (item) => {
        if (item.version?.deleted) {
          return t('bundle-deleted')
        }
        return isCurrentVersion(item) ? t('current') : t('rollback')
      },
      onClick: (item) => {
        if (!isCurrentVersion(item) && !item.version?.deleted) {
          handleRollback(item)
        }
        else if (item.version?.deleted) {
          toast.error(t('version-deleted-cannot-rollback'))
        }
        else {
          toast.error(t('cannot-rollback-to-current-version'))
        }
      },
    },
  )
  return channelColumns
})

async function openOneVersion(item: DeployHistory) {
  router.push(`/app/${props.appId}/bundle/${item.version_id}`)
}

// Members and the current bundle load once per scope (see historyContext.ts).
const historyContext = createHistoryContextLoader({
  scopeKey: () => JSON.stringify([organizationStore.currentOrganization?.gid ?? null, props.appId, props.channelId ?? null, props.bundleId ?? null]),
  loadCurrentVersion: fetchCurrentVersion,
  loadMembers: () => organizationStore.getMembers(),
  applyMembers: (loaded) => {
    members.value = loaded
  },
})

async function fetchDeployHistory(options: { refreshCurrentVersion?: boolean } = {}) {
  const requestId = ++latestDeployHistoryRequestId
  const requestedAppId = props.appId
  const requestedChannelId = props.channelId
  const requestedBundleId = props.bundleId
  const isCurrentRequest = () =>
    requestId === latestDeployHistoryRequestId
    && props.appId === requestedAppId
    && props.channelId === requestedChannelId
    && props.bundleId === requestedBundleId

  loading.value = true
  try {
    deployHistory.value = []
    await historyContext.load(options)
    if (!isCurrentRequest())
      return

    if (requestedBundleId) {
      // Bundle mode: fetch both assignments and removals
      await fetchBundleHistory(requestedAppId, requestedBundleId, isCurrentRequest)
    }
    else {
      // Channel mode: only fetch assignments from deploy_history
      await fetchChannelHistory(requestedAppId, requestedChannelId, isCurrentRequest)
    }
  }
  catch (error) {
    if (!isCurrentRequest())
      return
    console.error('Error fetching deploy history:', error)
    toast.error(t('error-fetching-deploy-history'))
  }
  finally {
    if (requestId === latestDeployHistoryRequestId)
      loading.value = false
  }
}

async function fetchChannelHistory(
  requestedAppId: string,
  requestedChannelId: number | undefined,
  isCurrentRequest: () => boolean,
) {
  const selectFields = `
    *,
    version:version_id (
      id,
      name,
      app_id,
      created_at,
      deleted
    )
  `

  const ascending = sort.value.deployed_at === 'asc'

  let query = capgo
    .from('deploy_history')
    .select(selectFields, { count: 'exact' })
    .eq('app_id', requestedAppId)
    .order('deployed_at', { ascending })

  if (requestedChannelId) {
    query = query.eq('channel_id', requestedChannelId)
  }

  if (search.value) {
    query = query.like('version.name', `%${escapeIlike(search.value)}%`)
  }

  const { data, error, count } = await query
    .range((page.value - 1) * pageSize.value, page.value * pageSize.value - 1)

  if (!isCurrentRequest())
    return

  if (error) {
    console.error('Error fetching deploy history:', error)
    toast.error(t('error-fetching-deploy-history'))
    return
  }

  const rows = (data ?? []) as unknown as DeployHistory[]
  const filteredData = rows.filter(item => item?.version !== null)

  deployHistory.value = filteredData
  for (const item of deployHistory.value) {
    item.event_type = 'assigned'
    const member = members.value.find(m => m.uid === item.created_by)
    if (member) {
      item.user = member
    }
  }

  total.value = count ?? 0
}

async function resolveMatchingChannelIds(
  requestedAppId: string,
  isCurrentRequest: () => boolean,
): Promise<{ ok: true, channelIds: string[] | null } | { ok: false }> {
  if (!search.value)
    return { ok: true, channelIds: null }
  const { data: matchingChannels, error: channelsError } = await capgo
    .from('channels')
    .select('id')
    .eq('app_id', requestedAppId)
    .ilike('name', `%${escapeIlike(search.value)}%`)
    .limit(1000)
  if (!isCurrentRequest())
    return { ok: false }
  if (channelsError) {
    console.error('Error fetching channels:', channelsError)
    toast.error(t('error-fetching-deploy-history'))
    return { ok: false }
  }
  return { ok: true, channelIds: (matchingChannels ?? []).map(channel => String(channel.id)) }
}

async function buildBundleRemovals(
  requestedAppId: string,
  bundleId: number,
  auditData: Array<{ id: number, record_id: string, user_id: string | null, created_at: string }>,
  isCurrentRequest: () => boolean,
): Promise<DeployHistory[] | null> {
  if (!auditData.length)
    return []

  const removedChannelIds = [...new Set(auditData.map(audit => Number(audit.record_id)))]
  const channelMap = new Map<number, { id: number, name: string }>()
  const { data: channelsData } = await capgo
    .from('channels')
    .select('id, name')
    .in('id', removedChannelIds)

  if (!isCurrentRequest())
    return null

  for (const ch of channelsData ?? [])
    channelMap.set(ch.id, { id: ch.id, name: ch.name })

  return auditData.map((audit) => {
    const channelId = Number(audit.record_id)
    const channel = channelMap.get(channelId)
    const member = members.value.find(m => m.uid === audit.user_id)
    return {
      id: Number(audit.id),
      version_id: bundleId,
      app_id: requestedAppId,
      channel_id: channelId,
      deployed_at: audit.created_at,
      version: {
        id: bundleId,
        name: '',
        app_id: requestedAppId,
        created_at: '',
      },
      channel: channel || { id: channelId, name: `Channel #${channelId}` },
      created_by: audit.user_id || '',
      user: member || null,
      event_type: 'removed' as const,
    }
  })
}

async function fetchBundleHistory(
  requestedAppId: string,
  bundleId: number,
  isCurrentRequest: () => boolean,
) {
  const ascending = Object.values(sort.value)[0] === 'asc'
  const requestedPage = page.value
  const mergedRows = requestedPage * pageSize.value

  const channelSearch = await resolveMatchingChannelIds(requestedAppId, isCurrentRequest)
  if (!channelSearch.ok)
    return
  const channelIds = channelSearch.channelIds
  if (channelIds && !channelIds.length) {
    deployHistory.value = []
    total.value = 0
    return
  }

  const assignmentSelectFields = `
    *,
    version:version_id (
      id,
      name,
      app_id,
      created_at,
      deleted
    ),
    channel:channel_id!inner (
      id,
      name
    )
  `

  let assignmentQuery = capgo
    .from('deploy_history')
    .select(assignmentSelectFields, { count: 'exact' })
    .eq('app_id', requestedAppId)
    .eq('version_id', bundleId)
  if (channelIds)
    assignmentQuery = assignmentQuery.in('channel_id', channelIds.map(Number))

  const removalQuery = capgo.rpc('get_bundle_channel_removals', {
    p_app_id: requestedAppId,
    p_version_id: bundleId,
    p_limit: mergedRows,
    p_ascending: ascending,
    p_channel_ids: channelIds ?? undefined,
  })

  const [
    { data: assignmentData, error: assignmentError, count: assignmentCount },
    { data: removalResult, error: auditError },
  ] = await Promise.all([
    assignmentQuery.order('deployed_at', { ascending }).limit(mergedRows),
    removalQuery,
  ])

  if (!isCurrentRequest())
    return

  const parsedRemovals = bundleRemovalsSchema.safeParse(removalResult)
  const auditData = parsedRemovals.success ? parsedRemovals.data.data : []
  const removalCount = parsedRemovals.success ? parsedRemovals.data.count : 0

  if (assignmentError) {
    console.error('Error fetching deploy history:', assignmentError)
    toast.error(t('error-fetching-deploy-history'))
    return
  }

  if (auditError)
    console.error('Error fetching audit logs:', auditError)
  else if (!parsedRemovals.success)
    console.error('Invalid bundle removals response:', parsedRemovals.error)

  // Merge before enrichment. Equal timestamps keep assignments first, as in
  // the original stable sort. Only the displayed page needs channel names.
  const assignments = (assignmentData ?? []) as unknown as DeployHistory[]
  const events = [
    ...assignments.map(row => ({ time: Date.parse(row.deployed_at), assignment: row })),
    ...auditData.map(row => ({ time: Date.parse(row.created_at), removal: row })),
  ]
  events.sort((a, b) => ascending ? a.time - b.time : b.time - a.time)
  const visible = events.slice(mergedRows - pageSize.value, mergedRows)
  const removalRows = visible.flatMap(event => 'removal' in event ? [event.removal] : [])
  const removals = await buildBundleRemovals(requestedAppId, bundleId, removalRows, isCurrentRequest)
  if (!removals || !isCurrentRequest())
    return

  let removalIndex = 0
  deployHistory.value = visible.map((event) => {
    if ('removal' in event)
      return removals[removalIndex++]
    const item = event.assignment
    return {
      ...item,
      event_type: 'assigned' as const,
      user: members.value.find(m => m.uid === item.created_by) || null,
    }
  })
  total.value = (assignmentCount ?? 0) + (auditError ? 0 : removalCount ?? 0)
}

async function handleRollback(item: DeployHistory) {
  if (isBundleMode.value)
    return

  if (!props.channelId)
    return

  // The table can switch channel while a dialog is open: everything below
  // stays bound to the channel the user confirmed.
  const appId = props.appId
  const channelId = props.channelId
  const stillSameChannel = () => props.channelId === channelId && props.appId === appId

  if (!canRollbackBundle.value) {
    toast.error(t('no-permission'))
    return
  }

  if (item.version?.deleted) {
    toast.error(t('version-deleted-cannot-rollback'))
    return
  }

  // Same impact confirm as setting a bundle: who gets it and why the others won't.
  const rolledBack = await confirmAndRollbackChannel({
    appId,
    channelId,
    bundle: { id: item.version_id, name: item.version.name },
    stillSameChannel,
    viewDependencies: path => router.push(path),
  })
  if (!rolledBack)
    return
  currentVersionId.value = item.version_id
  fetchDeployHistory()
}

function handleColumnsUpdate(nextColumns: TableColumn[]) {
  const activeCol = nextColumns.find(col => col.sortable === 'asc' || col.sortable === 'desc')
  const nextSort: TableSort = activeCol
    ? { [activeCol.key]: activeCol.sortable as 'asc' | 'desc' }
    : { deployed_at: 'desc' }
  if (JSON.stringify(nextSort) === JSON.stringify(sort.value))
    return
  sort.value = nextSort
}

// DataTable restores URL controls in its mounted hook. Read those values once,
// then let Vue batch page resets with the search or sort that triggered them.
onMounted(() => {
  const scope = [() => props.channelId, () => props.bundleId, () => props.appId, () => organizationStore.currentOrganization?.gid, search, sort]
  watch(scope, () => {
    page.value = 1
  })
  watch([...scope, page], () => {
    void fetchDeployHistory()
  }, { immediate: true })
})
</script>

<template>
  <DataTable
    :auto-reload="false"
    :is-loading="loading"
    :search="search"
    :search-placeholder="t('search-by-name')"
    :total="total"
    :offset="pageSize"
    :current-page="page"
    :columns="columns"
    :element-list="deployHistory"
    @update:search="search = $event"
    @update:current-page="page = $event"
    @update:columns="handleColumnsUpdate"
    @reset="fetchDeployHistory({ refreshCurrentVersion: true })"
  />
</template>
