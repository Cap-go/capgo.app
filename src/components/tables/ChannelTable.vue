<script setup lang="ts">
import type { Ref } from 'vue'
import type { TableColumn } from '../comp_def'
import type { Database } from '~/types/database.types'
import { computedAsync } from '@vueuse/core'
import { storeToRefs } from 'pinia'
import { computed, h, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { useRouter } from 'vue-router'
import { toast } from 'vue-sonner'
import AiAgentTaskCard from '~/components/dashboard/AiAgentTaskCard.vue'
import ChannelIntroduction from '~/components/dashboard/ChannelIntroduction.vue'
import FormField from '~/components/forms/FormField.vue'
import { useSetupMethodPreference } from '~/composables/useSetupMethodPreference'
import IconAlertTriangle from '~/icons/alert-triangle.svg?component'
import IconSettings from '~/icons/settings.svg?component'
import IconTrash from '~/icons/trash.svg?component'
import { useConsole } from '~/services/console'
import { formatDate } from '~/services/date'
import { formatNumberValue } from '~/services/formatLocale'
import { checkPermissions, checkPermissionsBatch } from '~/services/permissions'
import { refetchIfPageOutOfRange } from '~/services/tablePagination'
import { useAppAlertsStore } from '~/stores/appAlerts'
import { useDialogV2Store } from '~/stores/dialogv2'
import { useMainStore } from '~/stores/main'
import { useOrganizationStore } from '~/stores/organization'
import { handleNavigationClick, resolveRouterHref } from '~/utils/navigationLink'

const props = defineProps<{
  appId: string
}>()

const emit = defineEmits<(event: 'misconfigured', misconfigured: boolean) => void>()

interface Channel {
  version: {
    id: number
    name: string
    created_at: string
    min_update_version: string | null
  } | null
  rollout_version_info?: {
    id: number
    name: string
  } | null
  misconfigured: boolean | undefined
}
type Element = Database['public']['Tables']['channels']['Row'] & Channel
const columns: Ref<TableColumn[]> = ref<TableColumn[]>([])
const offset = 10
const { t } = useI18n()
const dialogStore = useDialogV2Store()
const organizationStore = useOrganizationStore()
const capgo = useConsole()
const router = useRouter()
const main = useMainStore()
// The AI agent card comes first unless the user last picked the manual way.
const { manualFirst, rememberSetupMethod } = useSetupMethodPreference()
const total = ref(0)
const search = ref('')
const elements = ref<(Element)[]>([])
const isLoading = ref(true)
const loadedQuery = ref<{ appId: string, search: string } | null>(null)
let dataRequestId = 0
const currentPage = ref(1)
const versionId = ref<number | null>(null)
const filters = ref()
const newChannelName = ref('')
const canPromoteChannel = ref<Record<number, boolean>>({})
const canReadChannel = ref<Record<number, boolean>>({})
const canDeleteChannel = ref<Record<number, boolean>>({})
const defaultUploadChannel = ref<string | null>(null)

const evaluatingCreatePermission = ref(false)
const createPermission = computedAsync(async () => {
  const appId = props.appId
  if (!appId)
    return { appId, allowed: false }
  try {
    return { appId, allowed: await checkPermissions('app.create_channel', { appId }) }
  }
  catch {
    return { appId, allowed: false }
  }
}, null, { evaluating: evaluatingCreatePermission })
const canCreateChannel = computed(() => !evaluatingCreatePermission.value
  && createPermission.value?.appId === props.appId
  && createPermission.value?.allowed === true)

const showIntroduction = computed(() => !isLoading.value
  && loadedQuery.value?.appId === props.appId
  && loadedQuery.value.search === ''
  && total.value === 0
  && !search.value)

const currentVersionsNumber = computed(() => {
  return (currentPage.value - 1) * offset
})
const { currentOrganization } = storeToRefs(organizationStore)

async function addChannel(name: string): Promise<boolean> {
  if (!name || !main.user)
    return false
  try {
    console.log('addChannel', name, versionId.value, main.user)
    const currentGid = organizationStore.currentOrganization?.gid
    if (!currentGid)
      return false
    // { name: channelId, app_id: appId, version: data.id, created_by: userId }
    const { data: dataChannel, error } = await capgo
      .from('channels')
      .insert([
        {
          name,
          app_id: props.appId,
          version: versionId.value,
          owner_org: currentGid as string,
          created_by: main.user?.id,
        },
      ])
      .select()
    if (error || !dataChannel?.length) {
      console.error('addChannel failed', error)
      toast.error(t('cannot-create-channel'))
      return false
    }
    toast.success(t('channel-created'))
    refreshData(true)
    return true
  }
  catch (error) {
    console.error(error)
    toast.error(t('cannot-create-channel'))
    return false
  }
}

let requestedPage = 0
async function getData() {
  requestedPage = currentPage.value
  const requestId = ++dataRequestId
  const appId = props.appId
  const requestedSearch = search.value
  const isCurrentRequest = () => requestId === dataRequestId && appId === props.appId && requestedSearch === search.value
  isLoading.value = true
  loadedQuery.value = null
  canPromoteChannel.value = {}
  canReadChannel.value = {}
  canDeleteChannel.value = {}
  try {
    let req = capgo
      .from('channels')
      .select(`
          id,
          name,
          app_id,
          public,
          version:app_versions!channels_version_fkey(
            id,
            name,
            created_at,
            min_update_version
          ),
          rollout_enabled,
          rollout_percentage_bps,
          rollout_paused_at,
          rollout_version,
          rollout_version_info:app_versions!channels_rollout_version_fkey(
            id,
            name
          ),
          created_at,
          updated_at,
          disable_auto_update
          `, { count: 'exact' })
      .eq('app_id', appId)
      .range(currentVersionsNumber.value, currentVersionsNumber.value + offset - 1)

    if (requestedSearch)
      req = req.like('name', `%${requestedSearch}%`)

    if (columns.value.length) {
      columns.value.forEach((col) => {
        if (col.sortable && typeof col.sortable === 'string')
          req = req.order(col.key as any, { ascending: col.sortable === 'asc' })
      })
    }
    const [{ data: dataVersions, count }, { data: appData }] = await Promise.all([
      req,
      capgo.from('apps').select('default_upload_channel').eq('app_id', appId).maybeSingle(),
    ])
    if (!isCurrentRequest())
      return
    defaultUploadChannel.value = appData?.default_upload_channel ?? null
    if (!dataVersions)
      return
    total.value = count ?? 0
    if (await refetchIfPageOutOfRange(currentPage, total.value, offset, getData))
      return
    if (!isCurrentRequest())
      return
    loadedQuery.value = { appId, search: requestedSearch }
    elements.value.length = 0
    elements.value.push(...dataVersions as any)

    // Look for misconfigured channels
    // This will trigger if the channel disables updates based on metadata + if the metadata is undefined
    let anyMisconfigured = false
    const channels = dataVersions
      .filter(e => e.disable_auto_update === 'version_number')
      .map(e => e as any as Element)

    for (const channel of channels) {
      if (channel.version && channel.version.min_update_version === null) {
        channel.misconfigured = true
        anyMisconfigured = true
      }
    }

    // Inform the parent component if there are any misconfigured channels
    emit('misconfigured', anyMisconfigured)
    versionId.value = null
    await loadChannelPermissions(elements.value, appId, requestId)
  }
  catch (error) {
    console.error(error)
  }
  finally {
    if (requestId === dataRequestId)
      isLoading.value = false
  }
}
async function refreshData(keepCurrentPage = false) {
  try {
    if (!keepCurrentPage)
      currentPage.value = 1

    elements.value.length = 0
    // getData clamps currentPage when deletes leave it past the last page
    await getData()
  }
  catch (error) {
    console.error(error)
  }
}
async function deleteOne(one: Element) {
  if (!(await checkPermissions('channel.delete', { appId: props.appId, channelId: one.id }))) {
    toast.error(t('no-permission'))
    return false
  }

  dialogStore.openDialog({
    title: t('alert-confirm-delete'),
    description: t('alert-delete-named-confirm', { name: one.name }),
    buttons: [
      {
        text: t('button-cancel'),
        role: 'cancel',
      },
      {
        text: t('button-delete'),
        role: 'danger',
        handler: async () => {
          try {
            const { error: delChanError } = await capgo
              .from('channels')
              .delete()
              .eq('app_id', props.appId)
              .eq('id', one.id)
            if (delChanError) {
              toast.error(t('cannot-delete-channel'))
            }
            else {
              await refreshData(true)
              toast.success(t('channel-deleted'))
            }
          }
          catch (error) {
            console.error(error)
            toast.error(t('cannot-delete-channel'))
          }
        },
      },
    ],
  })
  return dialogStore.onDialogDismiss()
}

async function loadChannelPermissions(rows: Element[], appId: string, requestId: number) {
  if (!rows.length) {
    canPromoteChannel.value = {}
    canReadChannel.value = {}
    canDeleteChannel.value = {}
    return
  }

  // One batched RPC for every row (3 checks per channel), cached across sorts and searches.
  const results = await checkPermissionsBatch(rows.flatMap(row => [
    { permissions: 'channel.read' as const, scope: { channelId: row.id } },
    { permissions: 'channel.promote_bundle' as const, scope: { channelId: row.id } },
    { permissions: 'channel.delete' as const, scope: { appId, channelId: row.id } },
  ]))
  const entries = rows.map((row, idx) => ({
    id: row.id,
    canRead: results[idx * 3],
    canPromote: results[idx * 3 + 1],
    canDelete: results[idx * 3 + 2],
  }))

  if (requestId !== dataRequestId || appId !== props.appId)
    return

  const nextPromote: Record<number, boolean> = {}
  const nextRead: Record<number, boolean> = {}
  const nextDelete: Record<number, boolean> = {}
  for (const entry of entries) {
    nextRead[entry.id] = entry.canRead
    nextPromote[entry.id] = entry.canPromote
    nextDelete[entry.id] = entry.canDelete
  }
  canPromoteChannel.value = nextPromote
  canReadChannel.value = nextRead
  canDeleteChannel.value = nextDelete
}

columns.value = [
  {
    label: t('name'),
    key: 'name',
    mobile: true,
    sortable: true,
    head: true,
    renderFunction: (elem: Element) => {
      const canRead = !!canReadChannel.value[elem.id]
      const title = canRead ? '' : t('channel-permission-read-required')
      const className = canRead
        ? 'w-full text-left hover:underline'
        : 'w-full text-left text-gray-400 dark:text-gray-500 cursor-not-allowed'
      const to = `/app/${props.appId}/channel/${elem.id}`
      const tag = canRead ? 'a' : 'button'
      const attrs = canRead
        ? {
            href: resolveRouterHref(router, to),
            class: `block ${className}`,
            title,
            onClick: (event: MouseEvent) => {
              event.stopPropagation()
              handleNavigationClick(event, () => openOne(elem))
            },
          }
        : {
            type: 'button',
            class: className,
            disabled: true,
            title,
          }
      return h(tag, attrs, [
        elem.name,
        // Download default = where new devices land; upload default = where CLI uploads go.
        elem.public
          ? h('span', {
              class: 'ml-2 my-0.5 inline-block whitespace-nowrap px-2 py-0.5 text-xs font-medium align-middle rounded-full bg-slate-100 text-slate-700 dark:bg-white/10 dark:text-slate-200',
              title: t('channel-default-badge-hint'),
            }, t('channel-default-badge'))
          : null,
        defaultUploadChannel.value === elem.name
          ? h('span', {
              class: 'ml-2 my-0.5 inline-block whitespace-nowrap px-2 py-0.5 text-xs font-medium align-middle rounded-full bg-slate-100 text-slate-700 dark:bg-white/10 dark:text-slate-200',
              title: t('channel-default-upload-badge-hint'),
            }, t('channel-default-upload-badge'))
          : null,
      ])
    },
  },
  {
    // This is the channel's own update time, not a bundle upload time.
    label: t('last-update'),
    key: 'updated_at',
    mobile: false,
    sortable: 'desc',
    displayFunction: (elem: Element) => formatDate(elem.updated_at ?? ''),
  },
  {
    label: t('channel-serving-bundle'),
    key: 'version',
    mobile: true,
    sortable: true,
    displayFunction: (elem: Element) => {
      const stable = elem.version?.name ?? t('channel-builtin')
      const servingRollout = !!elem.rollout_enabled
        && elem.rollout_version != null
        && !elem.rollout_paused_at
        && (elem.rollout_percentage_bps ?? 0) > 0
      const target = elem.rollout_version_info?.name
      if (!servingRollout || !target)
        return stable
      const percent = `${formatNumberValue((elem.rollout_percentage_bps ?? 0) / 100, { maximumFractionDigits: 2 })}%`
      return t('channel-version-with-rollout', { fallback: stable, target, percent })
    },
    to: (elem: Element) => servedBundlePath(elem),
    onClick: (elem: Element) => openOneVersion(elem),
  },
  {
    // "Misconfigured: no" is a double negative; say what state the channel is in.
    label: t('status'),
    mobile: false,
    key: 'misconfigured',
    renderFunction: (elem: Element) => elem.misconfigured
      ? h('span', {
          class: 'inline-flex items-center gap-1 font-medium text-amber-700 dark:text-amber-300',
          title: t('channel-status-misconfigured-hint'),
        }, [h(IconAlertTriangle, { class: 'size-4' }), t('misconfigured')])
      : h('span', { class: 'text-slate-500 dark:text-slate-400' }, t('ok')),
  },
  {
    key: 'action',
    label: t('action'),
    mobile: true,
    actions: [
      {
        icon: IconSettings,
        disabled: (elem: Element) => !canReadChannel.value[elem.id],
        title: (elem: Element) => (canReadChannel.value[elem.id]
          ? t('settings')
          : t('channel-permission-read-required')),
        to: (elem: Element) => (canReadChannel.value[elem.id] ? `/app/${props.appId}/channel/${elem.id}` : null),
        onClick: (elem: Element) => openOne(elem),
      },
      {
        icon: IconTrash,
        title: () => t('delete'),
        visible: (elem: Element) => !!canDeleteChannel.value[elem.id],
        onClick: (elem: Element) => deleteOne(elem),
      },
    ],
  },
]

async function showAddModal() {
  if (!currentOrganization.value || !canCreateChannel.value) {
    toast.error(t('no-permission'))
    return
  }

  newChannelName.value = ''
  dialogStore.openDialog({
    title: t('channel-create'),
    buttons: [
      {
        text: t('button-cancel'),
        role: 'cancel',
      },
      {
        text: t('channel-create'),
        role: 'primary',
        handler: async () => {
          const name = newChannelName.value.trim()
          console.log('newName', name)
          if (!name) {
            toast.error(t('missing-name'))
            return false
          }
          void rememberSetupMethod('manual')
          // Keep the dialog open on failure so the name can be fixed and retried.
          return await addChannel(name)
        },
      },
    ],
  })
  await dialogStore.onDialogDismiss()
}

// The copied prompt only hands the work to the agent: refresh the list until its channel
// shows up, for a bounded time.
const AGENT_CHANNEL_POLL_MS = 5000
const AGENT_CHANNEL_MAX_POLLS = 120
let agentChannelTimer: ReturnType<typeof setInterval> | undefined
// Invalidate pending baselines and in-flight polls as well as the interval.
let agentChannelGeneration = 0

function stopWatchingAgentChannel() {
  agentChannelGeneration += 1
  clearInterval(agentChannelTimer)
  agentChannelTimer = undefined
}

async function countChannels(appId: string) {
  const { count, error } = await capgo
    .from('channels')
    .select('id', { count: 'exact', head: true })
    .eq('app_id', appId)
  if (error)
    throw error
  return count ?? 0
}

async function watchForAgentChannel() {
  dialogStore.closeDialog()
  stopWatchingAgentChannel()
  const generation = agentChannelGeneration
  const appId = props.appId
  let countBefore: number
  try {
    countBefore = await countChannels(appId)
  }
  catch (error) {
    console.warn('Cannot count channels before the AI agent creates one', error)
    return
  }
  if (generation !== agentChannelGeneration)
    return
  let polls = 0
  let checking = false
  agentChannelTimer = setInterval(async () => {
    if (generation !== agentChannelGeneration)
      return
    polls += 1
    if (polls > AGENT_CHANNEL_MAX_POLLS) {
      stopWatchingAgentChannel()
      return
    }
    if (document.visibilityState === 'hidden' || checking)
      return
    checking = true
    try {
      if (await countChannels(appId) > countBefore && generation === agentChannelGeneration) {
        stopWatchingAgentChannel()
        await refreshData(true)
      }
    }
    catch (error) {
      console.warn('Cannot check for the channel created by the AI agent', error)
    }
    finally {
      checking = false
    }
  }, AGENT_CHANNEL_POLL_MS)
}

watch(() => props.appId, stopWatchingAgentChannel, { flush: 'sync' })
onBeforeUnmount(stopWatchingAgentChannel)

function servedBundlePath(one: Element): string | null {
  const servingRollout = !!one.rollout_enabled
    && one.rollout_version != null
    && !one.rollout_paused_at
    && (one.rollout_percentage_bps ?? 0) > 0
  const servedId = servingRollout ? one.rollout_version_info?.id : one.version?.id
  return servedId ? `/app/${props.appId}/bundle/${servedId}` : null
}

async function openOneVersion(one: Element) {
  const path = servedBundlePath(one)
  if (path)
    router.push(path)
}

async function openOne(one: Element) {
  router.push(`/app/${props.appId}/channel/${one.id}`)
}
const appAlertsStore = useAppAlertsStore()

// The child restores URL controls on mount and already debounces search.
onMounted(() => {
  watch([() => props.appId, search], () => refreshData())
  watch(columns, () => refreshData(true))
  watch(currentPage, (page) => {
    // Reset and page clamping already request the corrected page.
    if (page !== requestedPage)
      void refreshData(true)
  })
  void refreshData(true)
})
watch(() => appAlertsStore.deployedVersion, () => {
  if (appAlertsStore.lastDeployedAppId === props.appId)
    void refreshData(true)
})
</script>

<template>
  <div>
    <ChannelIntroduction v-if="showIntroduction" :can-create="canCreateChannel" @create="showAddModal" />
    <DataTable
      v-show="!showIntroduction"
      v-model:filters="filters" v-model:columns="columns" v-model:current-page="currentPage" v-model:search="search"
      :auto-reload="false"
      :total="total" :offset="offset" :element-list="elements"
      :show-add="canCreateChannel"
      add-button-test-id="channel-add"
      filter-text="Filters"
      :is-loading="isLoading"
      :search-placeholder="t('search-by-name')"
      @add="showAddModal"
      @reset="refreshData()"
    />

    <!-- Teleport Content for Add Channel Modal -->
    <Teleport v-if="dialogStore.showDialog && dialogStore.dialogOptions?.title === t('channel-create')" defer to="#dialog-v2-content">
      <div class="space-y-4">
        <AiAgentTaskCard v-if="!manualFirst" task="create-channel" :app-id="appId" :channel-name="newChannelName" compact or-separator="after" @copied="watchForAgentChannel" />
        <FormField
          v-model="newChannelName"
          type="text"
          :placeholder="t('channel-name-placeholder')"
          :aria-label="t('channel-name')"
        />
        <AiAgentTaskCard v-if="manualFirst" task="create-channel" :app-id="appId" :channel-name="newChannelName" compact or-separator="before" @copied="watchForAgentChannel" />
      </div>
    </Teleport>
  </div>
</template>
