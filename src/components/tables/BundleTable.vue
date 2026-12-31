<script setup lang="ts">
import type { Ref } from 'vue'
import type { TableColumn } from '../comp_def'
import type { BundleSummaryRow } from '~/services/bundleColumns'
import type { LinkedChannel } from '~/services/bundleLinkedChannels'
import type { ChannelPromotionTarget } from '~/services/channelPromotion'
import type { Database } from '~/types/database.types'
import { Capacitor } from '@capacitor/core'
import { computedAsync, useEventBus } from '@vueuse/core'
import { computed, h, onMounted, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { useRouter } from 'vue-router'
import { toast } from 'vue-sonner'
import BundleChannelsPopover from '~/components/tables/BundleChannelsPopover.vue'
import IconSettings from '~/icons/settings.svg?component'
import IconTrash from '~/icons/trash.svg?component'
import { BUNDLE_SUMMARY_COLUMNS } from '~/services/bundleColumns'
import { fetchLinkedChannelsForVersion, fetchLinkedChannelsForVersions, formatBundleListChannels, formatLinkedChannel, mergeBundleListChannels, unlinkLinkedChannels } from '~/services/bundleLinkedChannels'
import { findChannelsWithoutPromotionPermission, formatChannelPromotionTargets } from '~/services/channelPromotion'
import { useConsole } from '~/services/console'
import { formatBytes } from '~/services/conversion'
import { formatDate } from '~/services/date'
import { checkPermissions } from '~/services/permissions'
import { refetchIfPageOutOfRange } from '~/services/tablePagination'
import { useDialogV2Store } from '~/stores/dialogv2'

const props = defineProps<{
  appId: string
}>()

type Element = BundleSummaryRow & Database['public']['Tables']['app_versions_meta']['Row']

const canDeleteBundle = computedAsync(async () => {
  if (!props.appId)
    return false
  return await checkPermissions('bundle.delete', { appId: props.appId })
}, false)

const isMobile = Capacitor.isNativePlatform()
const offset = 10
const { t } = useI18n()
const dialogStore = useDialogV2Store()
const capgo = useConsole()
const router = useRouter()
const bundleUploadedEvent = useEventBus<string>('bundle-uploaded')
let overallCountRequest = 0
const total = ref(0)
const totalAllBundles = ref<number | null>(null)
// Every bundle the app has, active or soft-deleted, from one count (one snapshot).
// null while unknown (not loaded yet, or the count failed): only a known zero may hide the table.
const totalAnyBundles = ref<number | null>(null)
const search = ref('')
const columns: Ref<TableColumn[]> = ref<TableColumn[]>([])
const elements = ref<Element[]>([])
const selectedElements = ref<Element[]>([])
const isLoading = ref(true)
const currentPage = ref(1)
const filters = ref({
  'external-storage': false,
  'deleted': false,
  'encrypted': false,
})
const channelCache = ref<Record<number, { id: number, name: string }[]>>({})

const currentVersionsNumber = computed(() => {
  return (currentPage.value - 1) * offset
})

type DeletionMethod = 'normal' | 'unsafe' | null

async function showDeletionMethodDialog(): Promise<DeletionMethod> {
  let method: DeletionMethod = null

  dialogStore.openDialog({
    title: t('select-style-of-deletion'),
    description: t('select-style-of-deletion-msg'),
    buttons: [
      {
        text: t('button-cancel'),
        role: 'cancel',
      },
      {
        text: t('normal'),
        role: 'secondary',
        handler: () => {
          method = 'normal'
        },
      },
      {
        text: t('unsafe'),
        role: 'danger',
        handler: async () => {
          if (!canDeleteBundle.value) {
            toast.error(t('no-permission-ask-super-admin'))
            return false
          }
          method = 'unsafe'
        },
      },
    ],
  })

  const cancelled = await dialogStore.onDialogDismiss()
  return cancelled ? null : method
}

async function showDeleteConfirmationDialog(name: string, isPlural = false, askForMethod = true, _method: 'normal' | 'unsafe' = 'unsafe'): Promise<boolean> {
  let message: string

  if (isPlural) {
    message = t('alert-delete-bundles-confirm')
  }
  else if (askForMethod) {
    message = t('alert-delete-named-no-reuse-confirm', { name })
  }
  else {
    const baseMessage = t('alert-delete-named-confirm', { name })
    const unsafeWarning = t('you-are-deleting-unsafely')
    const formattedWarning = unsafeWarning
      .replace('$1', '<b><u>')
      .replace('$2', '</u></b>')
      .replace('$3', '<a href="https://capgo.app/docs/webapp/bundles/#delete-a-bundle">')
      .replace('$4', '</a>')
    message = `${baseMessage}\n${formattedWarning}.`
  }

  dialogStore.openDialog({
    title: t('alert-confirm-delete'),
    description: message,
    buttons: [
      {
        text: t('button-cancel'),
        role: 'cancel',
      },
      {
        text: t('button-delete'),
        role: 'danger',
      },
    ],
  })

  return !await dialogStore.onDialogDismiss()
}

async function didCancel(name: string, isPlural = false, askForMethod = true): Promise<boolean | 'normal' | 'unsafe'> {
  let method: 'normal' | 'unsafe' | null = null

  if (askForMethod) {
    method = await showDeletionMethodDialog()
    if (!method)
      return true // User cancelled
  }
  else {
    method = 'unsafe'
  }

  const confirmed = await showDeleteConfirmationDialog(name, isPlural, askForMethod, method)
  if (!confirmed)
    return true // User cancelled

  return method
}

async function showUnlinkDialog(message: string): Promise<boolean> {
  let shouldUnlink = false

  dialogStore.openDialog({
    title: t('want-to-unlink'),
    description: message,
    buttons: [
      {
        text: t('keep-bundle'),
        role: 'cancel',
      },
      {
        text: t('unlink-channels'),
        role: 'primary',
        handler: () => {
          shouldUnlink = true
        },
      },
    ],
  })

  const cancelled = await dialogStore.onDialogDismiss()
  return !cancelled && shouldUnlink
}

function showChannelUnlinkPermissionError(deniedChannels: ChannelPromotionTarget[]) {
  toast.error(t('channel-permission-unlink-required', {
    channels: formatChannelPromotionTargets(deniedChannels),
  }))
}

async function enhanceVersionElems(dataVersions: BundleSummaryRow[]) {
  const { data: dataVersionsMeta } = await capgo
    .from('app_versions_meta')
    .select()
    .in('id', dataVersions.map(({ id }) => id))
  const newVersions = dataVersions.map(({ id, ...rest }) => {
    const version = dataVersionsMeta ? dataVersionsMeta.find(({ id: idMeta }) => idMeta === id) : { size: 0, checksum: '' }
    return { id, ...rest, ...version } as Element
  })
  return newVersions
}

async function findChannelVersions(term: string) {
  const { data } = await capgo
    .from('channels')
    .select('id, version')
    .eq('app_id', props.appId)
    .ilike('name', `%${term}%`)

  return data?.map(channel => channel.version) ?? []
}

function buildBundleQuery(channelsToSearch: Awaited<ReturnType<typeof findChannelVersions>>) {
  // Same light projection as GET /bundle?fields=summary — never pull manifest /
  // native_packages for the list page (those arrays can be megabytes per row).
  let req = capgo
    .from('app_versions')
    .select(BUNDLE_SUMMARY_COLUMNS, { count: 'exact' })
    .eq('app_id', props.appId)
    .neq('storage_provider', 'revert_to_builtin')
    .range(currentVersionsNumber.value, currentVersionsNumber.value + offset - 1)

  if (search.value) {
    if (channelsToSearch.length > 0) {
      // Search by both version name or linked channel
      req = req.or(`name.ilike.%${search.value}%,id.in.(${channelsToSearch.join(',')})`)
    }
    else {
      // Search by version name only
      req = req.like('name', `%${search.value}%`)
    }
  }

  req = req.eq('deleted', filters.value.deleted)
  if (filters.value['external-storage'])
    req = req.neq('external_url', null)
  if (filters.value.encrypted)
    req = req.neq('session_key', null)
  if (columns.value.length) {
    columns.value.forEach((col) => {
      if (col.sortable && typeof col.sortable === 'string')
        req = req.order(col.key as any, { ascending: col.sortable === 'asc' })
    })
  }
  return req
}

const queryKey = computed(() => JSON.stringify([
  currentPage.value,
  search.value,
  filters.value,
  columns.value.map(column => column.sortable),
]))
let requestedKey: string | undefined

async function getData(request: number, usePageCount: boolean): Promise<void> {
  requestedKey = queryKey.value
  try {
    const channelsToSearch = search.value ? await findChannelVersions(search.value) : []
    if (request !== overallCountRequest)
      return

    const { data: dataVersions, count, error } = await buildBundleQuery(channelsToSearch)
    if (request !== overallCountRequest)
      return
    if (usePageCount)
      totalAllBundles.value = error || !dataVersions ? null : count ?? null
    if (!dataVersions)
      return
    total.value = count ?? 0
    if (await refetchIfPageOutOfRange(currentPage, total.value, offset, () => getData(request, usePageCount)))
      return
    if (request !== overallCountRequest)
      return
    if (!dataVersions.length) {
      elements.value = []
      return
    }
    const [enhancedVersions] = await Promise.all([
      enhanceVersionElems(dataVersions),
      fetchChannelsForVersions(dataVersions, request),
    ])
    if (request === overallCountRequest)
      elements.value = enhancedVersions
  }
  catch (error) {
    console.error(error)
    if (usePageCount && request === overallCountRequest)
      totalAllBundles.value = null
  }
}

async function fetchChannelsForVersions(versions: BundleSummaryRow[], request: number) {
  const versionIds = versions.filter(v => !v.deleted).map(v => v.id)
  if (versionIds.length === 0)
    return

  const [stableResult, rolloutResult] = await Promise.all([
    capgo
      .from('channels')
      .select('name, version, rollout_version, id')
      .eq('app_id', props.appId)
      .in('version', versionIds),
    capgo
      .from('channels')
      .select('name, version, rollout_version, id')
      .eq('app_id', props.appId)
      .in('rollout_version', versionIds),
  ])
  if (request !== overallCountRequest)
    return
  const error = stableResult.error ?? rolloutResult.error
  if (error) {
    console.error('Error fetching channels:', error)
    return
  }
  const channelData = [...(stableResult.data ?? []), ...(rolloutResult.data ?? [])]
  versionIds.forEach((id) => {
    const linked = channelData.filter(c => c.version === id || c.rollout_version === id)
      .map(c => ({ id: c.id, name: c.name }))
    channelCache.value[id] = mergeBundleListChannels(linked)
  })
}

async function refreshData() {
  currentPage.value = 1
  selectedElements.value.length = 0
  channelCache.value = {}
  await reload()
}

async function unlinkChannels(_appId: string, unlink: LinkedChannel[]) {
  const updateError = await unlinkLinkedChannels(unlink)
  if (updateError) {
    toast.error(t('unlink-error'))
    console.error('unlink error (updateError)', updateError)
    return Promise.reject(new Error('Unlink error'))
  }
}

async function deleteOne(one: Element) {
  try {
    // Check for linked channels
    const { data: channelFound, error: errorChannel } = await fetchLinkedChannelsForVersion(one.app_id, one.id)

    let unlink = [] as LinkedChannel[]
    if (errorChannel) {
      console.error('Error checking channels:', errorChannel)
      toast.error(t('error-checking-channels'))
      return
    }

    if (channelFound && channelFound.length > 0) {
      const linkedChannels = channelFound as LinkedChannel[]
      const deniedChannels = await findChannelsWithoutPromotionPermission(one.app_id, linkedChannels)
      if (deniedChannels.length > 0) {
        showChannelUnlinkPermissionError(deniedChannels)
        return
      }

      const channelsList = linkedChannels.map(formatLinkedChannel).join(', ')
      const message = t('channel-bundle-linked', { channels: channelsList })
      const shouldUnlink = await showUnlinkDialog(message)

      if (!shouldUnlink) {
        toast.error(t('canceled-delete'))
        return
      }

      unlink = linkedChannels
    }

    if (one.name === 'unknown' || one.name === 'builtin') {
      return
    }

    const didCancelRes = await didCancel(t('version'), false, !one.deleted)
    if (typeof didCancelRes === 'boolean' && didCancelRes === true)
      return

    try {
      await unlinkChannels(one.app_id, unlink)
    }
    catch {
      return
    }

    const { data: deletedRows, error: delAppError } = await (didCancelRes === 'normal'
      ? capgo
          .from('app_versions')
          .update({ deleted: true })
          .eq('app_id', one.app_id)
          .eq('id', one.id)
          .select('id')
      : capgo
          .from('app_versions')
          .delete()
          .eq('app_id', one.app_id)
          .eq('id', one.id)
          .select('id')
    )

    // Zero changed rows is not a success, even without an error.
    if (delAppError || !deletedRows?.length) {
      toast.error(t('cannot-delete-bundle'))
      return
    }
    toast.success(t('bundle-deleted'))
    await refreshData()
  }
  catch (error) {
    console.error(error)
    toast.error(t('cannot-delete-bundle'))
  }
}

columns.value = [
  {
    label: t('name'),
    key: 'name',
    mobile: true,
    sortable: true,
    head: true,
    to: (elem: Element) => (elem.deleted ? null : `/app/${props.appId}/bundle/${elem.id}`),
    onClick: (elem: Element) => openOne(elem),
  },
  {
    label: t('created-at'),
    key: 'created_at',
    mobile: true,
    sortable: 'desc',
    displayFunction: (elem: Element) => formatDate(elem.created_at ?? ''),
  },
  {
    label: t('channel'),
    key: 'channel',
    mobile: false,
    sortable: false,
    displayFunction: (elem: Element) => {
      if (elem.deleted)
        return t('deleted')
      return formatBundleListChannels(channelCache.value[elem.id] ?? []).label
    },
    renderFunction: (elem: Element) => {
      if (elem.deleted)
        return t('deleted')
      const channels = channelCache.value[elem.id] ?? []
      if (!channels.length)
        return ''
      return h(BundleChannelsPopover, {
        appId: props.appId,
        channels,
      })
    },
  },
  {
    label: t('size'),
    mobile: false,
    key: 'size',
    sortable: true,
    displayFunction: (elem: Element) => {
      if (elem.size)
        return formatBytes(elem.size)
      else if (elem.external_url)
        return t('stored-externally')
      else if (elem.deleted)
        return t('deleted')
      else
        return t('size-not-found')
    },
  },
  {
    key: 'actions',
    label: t('action'),
    mobile: true,
    actions: [
      {
        icon: IconSettings,
        title: () => t('settings'),
        to: (elem: Element) => (elem.deleted ? null : `/app/${props.appId}/bundle/${elem.id}`),
        onClick: (elem: Element) => openOne(elem),
      },
      {
        icon: IconTrash,
        title: () => t('delete'),
        visible: () => canDeleteBundle.value,
        onClick: (elem: Element) => deleteOne(elem),
      },
    ],
  },
]

async function reload() {
  const request = ++overallCountRequest
  // Only the default list counts exactly the same rows as the active total.
  const usePageCount = !search.value && !filters.value.deleted && !filters.value['external-storage'] && !filters.value.encrypted
  isLoading.value = true
  elements.value.length = 0
  try {
    await Promise.all([getData(request, usePageCount), updateOverallBundlesCount(request, usePageCount)])
  }
  catch (error) {
    console.error(error)
  }
  finally {
    if (request === overallCountRequest)
      isLoading.value = false
  }
}

bundleUploadedEvent.on((appId) => {
  if (appId === props.appId)
    void reload()
})

async function prepareBulkUnlink(appId: string, selection: Element[], selectionChanged: () => boolean): Promise<LinkedChannel[] | null> {
  let linkedChannelsList: LinkedChannel[][]
  try {
    linkedChannelsList = (await fetchLinkedChannelsForVersions(appId, selection)).filter(channels => channels.length)
  }
  catch (error) {
    console.error('Error checking channels:', error)
    if (!selectionChanged())
      toast.error(t('error-checking-channels'))
    return null
  }
  if (selectionChanged())
    return null

  if (!linkedChannelsList.length)
    return []

  const selectedVersionIds = new Set(selection.map(bundle => bundle.id))
  const unlink = linkedChannelsList.flatMap(channels => channels.map(channel => ({
    ...channel,
    stable_linked: channel.version != null && selectedVersionIds.has(channel.version),
    rollout_linked: channel.rollout_version != null && selectedVersionIds.has(channel.rollout_version),
  })))
  const deniedChannels = await findChannelsWithoutPromotionPermission(appId, unlink)
  if (selectionChanged())
    return null
  if (deniedChannels.length > 0) {
    showChannelUnlinkPermissionError(deniedChannels)
    return null
  }

  const channelsList = linkedChannelsList
    .map(channels => channels.map(formatLinkedChannel).join(', '))
    .join(', ')
  const message = t('channel-bundle-linked', { channels: channelsList })
  if (!await showUnlinkDialog(message)) {
    toast.error(t('canceled-delete'))
    return null
  }
  return unlink
}

async function massDelete() {
  console.log('massDelete')
  if (!canDeleteBundle.value) {
    toast.error(t('no-permission'))
    return
  }

  const appId = props.appId
  const selection = selectedElements.value
  const selectionChanged = () => props.appId !== appId || selectedElements.value !== selection || !selection.length
  if (!selection.length)
    return
  if (selection.some(bundle => bundle.name === 'unknown' || bundle.name === 'builtin')) {
    toast.error(t('cannot-delete-unknown-or-builtin'))
    return
  }

  const didCancelRes = await didCancel(t('version'), true, !filters.value.deleted)
  if (didCancelRes === true || selectionChanged())
    return

  const unlink = await prepareBulkUnlink(appId, selection, selectionChanged)
  if (unlink === null || selectionChanged())
    return
  try {
    await unlinkChannels(props.appId, unlink)
  }
  catch {
    return
  }

  if (selectionChanged()) {
    if (unlink.length)
      toast.error(t('cannot-delete-bundles'), { description: t('channels-unlinked-successfully') })
    return
  }
  const selectedIds = selection.map(bundle => bundle.id)
  const { data: deletedRows, error: delAppError } = await (didCancelRes === 'normal'
    ? capgo
        .from('app_versions')
        .update({ deleted: true })
        .eq('app_id', props.appId)
        .in('id', selectedIds)
        .select('id')
    : capgo
        .from('app_versions')
        .delete()
        .eq('app_id', props.appId)
        .in('id', selectedIds)
        .select('id')
  )

  // Zero changed rows is not a success, even without an error.
  if (delAppError || !deletedRows?.length) {
    toast.error(t('cannot-delete-bundles'))
  }
  else {
    toast.success(t('bundles-deleted'))
    await refreshData()
  }
}

function selectedElementsFilter(val: boolean[]) {
  console.log('selectedElementsFilter', val)
  selectedElements.value = (elements.value as any).filter((_: any, i: number) => val[i])
}

async function addOne() {
  router.push(`/app/${encodeURIComponent(props.appId)}/bundles/new`)
}

async function openOne(one: Element) {
  if (one.deleted)
    return
  router.push(`/app/${props.appId}/bundle/${one.id}`)
}

async function updateOverallBundlesCount(request: number, usePageCount: boolean) {
  try {
    const countBundles = (deleted?: boolean) => {
      let query = capgo
        .from('app_versions')
        .select('id', { count: 'exact', head: true })
        .eq('app_id', props.appId)
        .neq('storage_provider', 'revert_to_builtin')
      if (deleted !== undefined)
        query = query.eq('deleted', deleted)
      return query
    }
    const [active, any] = await Promise.all([usePageCount ? null : countBundles(false), countBundles()])
    // A newer count started after this one: its answer is the current one.
    if (request !== overallCountRequest)
      return
    // A failed count is unknown, not zero.
    if (active?.error)
      console.error(active.error)
    if (any.error)
      console.error(any.error)
    if (active)
      totalAllBundles.value = active.error ? null : active.count ?? null
    totalAnyBundles.value = any.error ? null : any.count ?? null
  }
  catch (error) {
    console.error(error)
    if (request === overallCountRequest) {
      if (!usePageCount)
        totalAllBundles.value = null
      totalAnyBundles.value = null
    }
  }
}

const isEmptyApp = computed(() => totalAllBundles.value === 0 && !search.value)
// Soft-deleted bundles are only reachable through the table's "deleted" filter, so the table is
// hidden only when one count says the app has no bundle at all, deleted or not (and that filter is off).
const hideTable = computed(() => isEmptyApp.value && totalAnyBundles.value === 0 && !filters.value.deleted)

// The child restores URL controls on mount and already debounces search input.
// A reset or page clamp starts its own read before the page watcher runs.
onMounted(() => {
  watch(queryKey, (key) => {
    if (key !== requestedKey)
      void reload()
  }, { immediate: true })
})

let lastAppId = props.appId
watch(props, async () => {
  if (props.appId !== lastAppId) {
    // The previous app's counts must not drive this app's empty state; unknown keeps the table shown.
    lastAppId = props.appId
    overallCountRequest++
    totalAllBundles.value = null
    totalAnyBundles.value = null
  }
  await refreshData()
})
</script>

<template>
  <div>
    <!-- No bundles yet: lead with this card. With nothing to list, the table under it would only repeat "nothing here" and a second Add button. -->
    <div
      v-if="isEmptyApp"
      class="px-4 py-8 bg-white border md:px-8 md:rounded-xl border-slate-200 dark:bg-slate-800/60 dark:border-white/10"
      :class="{ 'mb-6': !hideTable }"
      data-test="bundles-empty-state"
    >
      <h2 class="text-xl font-semibold text-slate-900 dark:text-white">
        {{ t('bundles-empty-title') }}
      </h2>
      <p class="mt-2 max-w-2xl text-slate-600 dark:text-slate-300">
        {{ t('bundles-empty-description') }}
      </p>
      <code class="block mt-4 w-fit max-w-full overflow-x-auto px-4 py-2 font-mono text-sm rounded-lg bg-slate-100 text-slate-800 dark:bg-slate-900 dark:text-slate-200">npx @capgo/cli@latest bundle upload</code>
      <div class="flex flex-wrap items-center gap-4 mt-6">
        <button type="button" class="d-btn d-btn-primary" @click="addOne()">
          {{ t('bundles-empty-cta') }}
        </button>
        <!-- Without the table there is no Reload control; keep a quiet one for uploads made from the CLI. -->
        <button v-if="hideTable" type="button" class="d-btn d-btn-ghost" data-test="bundles-empty-reload" @click="reload()">
          {{ t('reload') }}
        </button>
      </div>
    </div>

    <div v-if="!hideTable" class="flex overflow-hidden overflow-y-auto flex-col bg-white border shadow-sm md:rounded-xl border-slate-200 dark:bg-slate-800/60 dark:border-white/10">
      <DataTable
        v-model:filters="filters" v-model:columns="columns" v-model:current-page="currentPage" v-model:search="search"
        :auto-reload="false"
        :total="total"
        :offset="offset"
        :show-add="!isMobile"
        :add-to="`/app/${encodeURIComponent(props.appId)}/bundles/new`"
        :element-list="elements"
        filter-text="Filters"
        mass-select
        :is-loading="isLoading"
        :search-placeholder="t('search-by-name')"
        @select-row="selectedElementsFilter"
        @mass-delete="massDelete()"
        @add="addOne()"
        @reset="refreshData()"
      />
    </div>

    <!-- Teleport Content for Deletion Style Modal -->
    <Teleport v-if="dialogStore.showDialog && dialogStore.dialogOptions?.title === t('select-style-of-deletion')" defer to="#dialog-v2-content">
      <div class="mt-4 space-y-3">
        <p class="text-sm text-gray-600 dark:text-gray-400">
          {{ t('select-style-of-deletion-recommendation') }}
        </p>
        <p class="text-sm">
          {{ t('select-style-of-deletion-link') }}
          <a
            href="https://capgo.app/docs/webapp/bundles/#delete-a-bundle"
            target="_blank"
            class="ml-1 text-blue-500 underline hover:text-blue-600"
          >
            {{ t('here') }}
          </a>
        </p>
      </div>
    </Teleport>
  </div>
</template>
