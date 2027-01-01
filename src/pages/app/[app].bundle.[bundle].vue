<script setup lang="ts">
import type { ChannelChangeCompatibility } from '~/composables/useChannelChangeConfirm'
import type { BundleSummaryWithNativePackages } from '~/services/bundleColumns'
import type { LinkedChannel } from '~/services/bundleLinkedChannels'
import type { ChannelPromotionTarget } from '~/services/channelPromotion'
import type { Database } from '~/types/database.types'
import { Capacitor } from '@capacitor/core'
import { computedAsync } from '@vueuse/core'
import { computed, onBeforeUnmount, ref, watch, watchEffect } from 'vue'
import { useI18n } from 'vue-i18n'
import { useRoute, useRouter } from 'vue-router'
import { toast } from 'vue-sonner'
import ChangelogUpdateBadge from '~/components/changelog/ChangelogUpdateBadge.vue'
import EmptyState from '~/components/EmptyState.vue'
import FormField from '~/components/forms/FormField.vue'
import PageHeader from '~/components/PageHeader.vue'
import { confirmChannelChange } from '~/composables/useChannelChangeConfirm'
import IconAlertCircle from '~/icons/alert-circle.svg?component'
import IconArchiveBoxArrowDown from '~/icons/archive-download.svg?component'
import IconBolt from '~/icons/bolt.svg?component'
import IconAndroid from '~/icons/brands/android.svg?component'
import IconApple from '~/icons/brands/apple.svg?component'
import IconCheckCircle from '~/icons/check-circle.svg?component'
import IconCircle from '~/icons/circle.svg?component'
import IconDocumentDuplicate from '~/icons/copy.svg?component'
import IconLinkSlash from '~/icons/link-slash.svg?component'
import IconLink from '~/icons/link.svg?component'
import IconPackage from '~/icons/package.svg?component'
import IconPencil from '~/icons/pencil.svg?component'
import IconSearch from '~/icons/search.svg?component'
import Settings from '~/icons/settings.svg?component'
import IconSmartphone from '~/icons/smartphone.svg?component'
import IconTrash from '~/icons/trash.svg?component'
import { BUNDLE_SUMMARY_COLUMNS } from '~/services/bundleColumns'
import { fetchLinkedChannelsForVersion, formatLinkedChannel, unlinkLinkedChannels } from '~/services/bundleLinkedChannels'
import { invalidateChannelImpact } from '~/services/channelImpact'
import { findChannelsWithoutPromotionPermission, formatChannelPromotionTargets } from '~/services/channelPromotion'
import { readChannelRollbackContext } from '~/services/channelRollback'
import { channelUpdatePackageErrorKey } from '~/services/channelUpdatePackageError'
import { useConsole } from '~/services/console'
import { formatBytes, getChecksumInfo } from '~/services/conversion'
import { formatDate, formatLocalDate } from '~/services/date'
import { resolveMinUpdateVersionCommit } from '~/services/minUpdateVersion'
import { bundleChannelCompatibility } from '~/services/nativePackageCompatibility'
import { checkPermissions, checkPermissionsBatch } from '~/services/permissions'
import { openVersion } from '~/services/versions'
import { useDialogV2Store } from '~/stores/dialogv2'
import { useDisplayStore } from '~/stores/display'
import { useMainStore } from '~/stores/main'
import { handleNavigationClick, resolveRouterHref } from '~/utils/navigationLink'

const { t } = useI18n()
const route = useRoute('/app/[app].bundle.[bundle]')
const router = useRouter()
const dialogStore = useDialogV2Store()
const displayStore = useDisplayStore()
const main = useMainStore()
const capgo = useConsole()
const packageId = ref<string>('')
const id = ref<number>()
const loading = ref(true)
const version = ref<BundleSummaryWithNativePackages>()
const channels = ref<(Database['public']['Tables']['channels']['Row'])[]>([])
const channel = ref<(Database['public']['Tables']['channels']['Row'])>()
const version_meta = ref<Database['public']['Tables']['app_versions_meta']['Row']>()
const showBundleMetadataInput = ref<boolean>(false)
const minUpdateVersionRow = ref<{ reset: () => void } | null>(null)
const savingMinUpdateVersionIds = ref(new Set<number>())
// Last successful min update version save, so a bundle load that overlapped it cannot bring back the old value.
let minUpdateSaveSeq = 0
const lastMinUpdateSaves = new Map<number, { value: string, seq: number }>()
const hasManifest = ref<boolean>(false)
const showChecksumTooltip = ref(false)
const metadataLink = ref('')
const metadataComment = ref('')

// Channel chooser state
const selectedChannelForLink = ref<Database['public']['Tables']['channels']['Row'] | null>(null)
const currentChannelAction = ref<'set' | 'open' | 'unlink' | null>(null)
const channelSearchVal = ref('')
const filteredChannels = ref<(Database['public']['Tables']['channels']['Row'])[]>([])
const promotableChannelIds = ref<Set<number>>(new Set())

function canPromoteChannel(channelId: number) {
  return promotableChannelIds.value.has(channelId)
}

function getPromotableChannels() {
  return channels.value.filter(channel => canPromoteChannel(channel.id))
}

function showChannelUnlinkPermissionError(deniedChannels: ChannelPromotionTarget[]) {
  toast.error(t('channel-permission-unlink-required', {
    channels: formatChannelPromotionTargets(deniedChannels),
  }))
}

// Watch for search changes
watch(() => channelSearchVal.value, () => {
  const promotableChannels = getPromotableChannels()
  if (channelSearchVal.value.trim()) {
    filteredChannels.value = promotableChannels.filter(channel =>
      channel.name.toLowerCase().includes(channelSearchVal.value.toLowerCase()),
    )
  }
  else {
    filteredChannels.value = promotableChannels
  }
})

// Update filtered channels when channels change
watch([() => channels.value, () => promotableChannelIds.value], () => {
  const promotableChannels = getPromotableChannels()
  if (channelSearchVal.value.trim()) {
    filteredChannels.value = promotableChannels.filter(channel =>
      channel.name.toLowerCase().includes(channelSearchVal.value.toLowerCase()),
    )
  }
  else {
    filteredChannels.value = promotableChannels
  }
}, { immediate: true })

const canPromoteBundle = computed(() => promotableChannelIds.value.size > 0)

const canEditBundleMetadata = computedAsync(async () => {
  if (!version.value?.app_id)
    return false
  return await checkPermissions('app.upload_bundle', { appId: version.value.app_id })
}, false)

const selectableChannels = computed(() => {
  return filteredChannels.value.filter(channel => canPromoteChannel(channel.id))
})

const canDeleteBundle = computedAsync(async () => {
  if (!version.value?.app_id)
    return false
  return await checkPermissions('bundle.delete', { appId: version.value.app_id })
}, false)

const canUpdateBundleMetadata = computedAsync(async () => {
  if (!version.value?.app_id)
    return false
  return await checkPermissions('app.update_settings', { appId: version.value.app_id })
}, false)

// Function to open link in a new tab
function openLink(url?: string): void {
  if (!url)
    return

  try {
    const parsedUrl = new URL(url, globalThis.location.origin)
    if (!['http:', 'https:'].includes(parsedUrl.protocol)) {
      console.warn('Blocked unsafe bundle link protocol')
      return
    }

    globalThis.open(parsedUrl.toString(), '_blank', 'noopener,noreferrer')
  }
  catch {
    console.warn('Cannot open invalid bundle link')
  }
}

async function copyToast(text: string) {
  try {
    await navigator.clipboard.writeText(text)
    console.log('displayStore.messageToast', displayStore.messageToast)
    toast.success(t('copied-to-clipboard'))
  }
  catch (err) {
    console.error('Failed to copy: ', err)
    // Display a modal with the copied key
    dialogStore.openDialog({
      title: t('cannot-copy'),
      description: text,
      buttons: [
        {
          text: t('ok'),
          role: 'primary',
        },
      ],
    })
    await dialogStore.onDialogDismiss()
  }
}

let channelsLoadId = 0
async function getChannels() {
  // Runs inside the page watchEffect: reading version here would reload the page on every version change.
  if (!id.value)
    return
  const loadId = ++channelsLoadId
  channel.value = undefined
  const appId = packageId.value
  const { data: dataChannel, error: channelsError } = await capgo
    .from('channels')
    .select()
    .eq('app_id', appId)
    // .eq('version', version.value.id)
    .order('updated_at', { ascending: false })

  // A newer load started while this one was in flight.
  if (loadId !== channelsLoadId)
    return
  if (channelsError) {
    console.error('Cannot load channels:', channelsError)
    channels.value = []
    filteredChannels.value = []
    promotableChannelIds.value = new Set()
    return
  }

  const loadedChannels = dataChannel ?? []
  channels.value = loadedChannels
  const promotable = await checkPermissionsBatch(loadedChannels.map(channel => ({
    permissions: 'channel.promote_bundle' as const,
    scope: { appId, channelId: channel.id },
  })))
  // A newer load replaced the channel list while this batch was in flight.
  if (loadId !== channelsLoadId)
    return
  const channelPermissions = loadedChannels.map((channel, idx) => ({ channelId: channel.id, allowed: promotable[idx] }))
  promotableChannelIds.value = new Set(channelPermissions.filter(result => result.allowed).map(result => result.channelId))
  showBundleMetadataInput.value = channels.value.some(c => c.disable_auto_update === 'version_number')
}

async function openChannelLink() {
  if (!version.value || !channel.value)
    return
  router.push(`/app/${version.value.app_id}/channel/${channel.value?.id}`)
}

const hasZip = computed(() => {
  return Boolean(version.value?.r2_path || version.value?.external_url)
})

const zipSizeLabel = computed(() => {
  if (version_meta.value?.size)
    return formatBytes(version_meta.value.size)
  if (version.value?.external_url)
    return t('stored-externally')
  return t('metadata-not-found')
})

const checksumInfo = computed(() => {
  return getChecksumInfo(version.value?.checksum, !!version.value?.session_key)
})

// add check compatibility here
async function setChannel(channel: Database['public']['Tables']['channels']['Row'], id: number | null) {
  if (!canPromoteChannel(channel.id)) {
    toast.error(t('no-permission'))
    throw new Error('No permission')
  }

  if (id !== null && typeof id !== 'number') {
    console.error('Invalid version ID:', id)
    toast.error(t('error-invalid-version'))
    throw new Error('Invalid version ID')
  }

  if (!(await checkPermissions('channel.promote_bundle', { channelId: channel.id }))) {
    toast.error(t('no-permission'))
    throw new Error('No permission to update channel version')
  }

  return capgo
    .from('channels')
    .update({
      version: id,
    })
    .eq('id', channel.id)
    .throwOnError()
}

async function ASChannelChooser() {
  if (!version.value)
    return
  if (!canPromoteBundle.value) {
    toast.error(t('no-permission'))
    return
  }

  selectedChannelForLink.value = null
  currentChannelAction.value = 'set'
  channelSearchVal.value = ''
  filteredChannels.value = getPromotableChannels()

  let picked: Database['public']['Tables']['channels']['Row'] | null = null
  dialogStore.openDialog({
    title: t('channel-linking'),
    size: 'lg',
    buttons: [
      {
        text: t('button-cancel'),
        role: 'cancel',
      },
      {
        text: t('set-bundle'),
        role: 'primary',
        handler: () => {
          if (!selectedChannelForLink.value) {
            toast.error(t('please-select-channel'))
            return false
          }
          picked = selectedChannelForLink.value
          return true
        },
      },
    ],
  })
  const canceled = await dialogStore.onDialogDismiss()
  // The chooser is closed first; the impact confirm opens as its own dialog.
  if (picked)
    await handleChannelLink(picked)
  return canceled
}

async function handleChannelLink(chan: Database['public']['Tables']['channels']['Row']) {
  if (!version.value)
    return
  if (!canPromoteChannel(chan.id)) {
    toast.error(t('no-permission'))
    return
  }

  try {
    const bundle = version.value
    // Read the channel fresh: another session may have changed its bundle or
    // started a rollout since the channel list loaded.
    const names = await readChannelBundleNames(chan, bundle.id)
    if (!names)
      return
    let compatibility: ChannelChangeCompatibility | null
    try {
      compatibility = await bundleChannelCompatibility(bundle.app_id, chan.name, bundle.id, (bundle.native_packages as any) ?? [], names.versionId)
    }
    catch (error) {
      // Never skip the native package warning because the check itself failed.
      console.error('Cannot check native package compatibility', error)
      toast.error(t('channel-impact-compat-check-failed'))
      return
    }
    const result = await confirmChannelChange({
      appId: bundle.app_id,
      channelId: chan.id,
      channelName: chan.name,
      action: 'set',
      bundle: { id: bundle.id, name: bundle.name },
      currentBundleName: names.currentBundleName,
      stopsRolloutTarget: names.rolloutTargetName,
      compatibility,
    })
    if (!result.confirmed) {
      if (result.next === 'view-dependencies' && compatibility)
        await router.push(compatibility.dependenciesPath)
      return
    }
    await setChannel(chan, bundle.id)
    invalidateChannelImpact(chan.id)
    await getChannels()
    toast.success(t('linked-bundle'))
    toast.info(t('cloud-replication-delay'))
  }
  catch (error) {
    console.error(error)
    toast.error(t(channelUpdatePackageErrorKey(error) ?? 'cannot-test-app-some'))
  }
}

/**
 * What the impact confirm says the channel serves now, and which rollout the
 * change stops, read fresh from the channel. Null (after an error toast) when it
 * cannot be read: the confirm must never describe a channel it could not read.
 */
async function readChannelBundleNames(chan: Database['public']['Tables']['channels']['Row'], nextVersionId: number | null) {
  const context = await readChannelRollbackContext(chan.id)
  if (!context) {
    toast.error(t('channel-impact-bundle-read-failed'))
    return null
  }
  return {
    versionId: context.versionId,
    currentBundleName: context.versionName,
    // A new stable bundle resets any configured rollout (channel trigger); the
    // same bundle again does not change the version, so the rollout stays.
    rolloutTargetName: context.versionId === nextVersionId ? null : context.rolloutTargetName,
  }
}

/** Unlink: the channel serves the store version again, so show who goes back to it first. */
async function unlinkChannelBundle(chan: Database['public']['Tables']['channels']['Row']) {
  if (!canPromoteChannel(chan.id)) {
    toast.error(t('no-permission'))
    return
  }
  const names = await readChannelBundleNames(chan, null)
  if (!names)
    return
  const result = await confirmChannelChange({
    appId: chan.app_id,
    channelId: chan.id,
    channelName: chan.name,
    action: 'set',
    currentBundleName: names.currentBundleName,
    stopsRolloutTarget: names.rolloutTargetName,
    title: t('unlink-channel'),
    confirmText: t('continue'),
  })
  if (!result.confirmed)
    return
  try {
    await setChannel(chan, null)
    invalidateChannelImpact(chan.id)
    await getChannels()
    toast.success(t('channels-unlinked-successfully'))
    toast.info(t('cloud-replication-delay'))
  }
  catch (error) {
    console.error(error)
    toast.error(t(channelUpdatePackageErrorKey(error) ?? 'cannot-test-app-some'))
  }
}

const liveChannels = computed(() => {
  const versionId = version.value?.id
  if (versionId == null)
    return []
  // A bundle is live on a channel when it is the stable bundle there or the
  // target of a rollout that is currently serving devices.
  return channels.value.filter(c => c.version === versionId
    || (c.rollout_version === versionId
      && !!c.rollout_enabled
      && !c.rollout_paused_at
      && (c.rollout_percentage_bps ?? 0) > 0))
})

async function openChannel(selChannel: Database['public']['Tables']['channels']['Row']) {
  channel.value = selChannel
  if (!version.value || !main.auth)
    return
  if (!channel.value)
    return ASChannelChooser()

  // Direct navigation to channel
  await openChannelLink()
}

async function openChannelSettings(selChannel: Database['public']['Tables']['channels']['Row']) {
  channel.value = selChannel
  if (!version.value || !main.auth)
    return
  if (!channel.value)
    return ASChannelChooser()

  selectedChannelForLink.value = selChannel
  currentChannelAction.value = 'open'

  dialogStore.openDialog({
    title: t('channel-actions'),
    size: 'lg',
    buttons: [
      {
        text: t('button-cancel'),
        role: 'cancel',
      },
    ],
  })
  return dialogStore.onDialogDismiss()
}

async function handleChannelAction(action: 'set' | 'open' | 'unlink') {
  if (!channel.value)
    return

  // Close the channel actions modal before performing actions
  dialogStore.closeDialog()

  if (action === 'set') {
    await ASChannelChooser()
  }
  else if (action === 'open') {
    await openChannelLink()
  }
  else if (action === 'unlink') {
    await unlinkChannelBundle(channel.value)
  }
}

async function downloadNow() {
  if (!version.value)
    return
  if (version.value.session_key) {
    const filename = version.value.r2_path?.replace('/', '_')
    const localPath = `./${filename}`
    const command = `npx @capgo/cli@latest bundle decrypt ${localPath}  ${version.value.session_key} --key ./.capgo_key`

    dialogStore.openDialog({
      title: t('to-open-encrypted-bu'),
      buttons: [
        {
          text: t('copy-command'),
          role: 'primary',
          handler: () => {
            copyToast(command)
          },
        },
      ],
    })
    await dialogStore.onDialogDismiss()
  }
  await openVersion(version.value)
}

async function openDownload() {
  if (!version.value || !main.auth)
    return
  dialogStore.openDialog({
    title: t('are-you-sure-you-want-to-download'),
    buttons: [
      {
        text: t('button-cancel'),
        role: 'cancel',
      },
      {
        text: Capacitor.isNativePlatform() ? t('launch-bundle') : t('download'),
        role: 'primary',
        handler: async () => {
          await downloadNow()
        },
      },
    ],
  })
  return dialogStore.onDialogDismiss()
}

function normalizeOptionalMetadata(value: string) {
  const trimmedValue = value.trim()
  return trimmedValue.length > 0 ? trimmedValue : null
}

async function saveBundleMetadata() {
  if (!version.value)
    return false

  if (!canUpdateBundleMetadata.value) {
    toast.error(t('no-permission'))
    return false
  }

  const { data, error } = await capgo
    .from('app_versions')
    .update({
      link: normalizeOptionalMetadata(metadataLink.value),
      comment: normalizeOptionalMetadata(metadataComment.value),
    })
    .eq('app_id', version.value.app_id)
    .eq('id', version.value.id)
    .select('id, link, comment')
    .single()

  if (error || !data) {
    console.error('Cannot update bundle metadata', error)
    toast.error(t('cannot-update-bundle-metadata'))
    return false
  }

  // Merge only the fields this handler writes, so a min update version saved meanwhile is kept.
  if (version.value?.id === data.id)
    version.value = { ...version.value, link: data.link, comment: data.comment }
  toast.success(t('bundle-metadata-updated'))
  return true
}

async function openBundleMetadataDialog() {
  if (!version.value)
    return

  if (!canUpdateBundleMetadata.value) {
    toast.error(t('no-permission'))
    return
  }

  metadataLink.value = version.value.link ?? ''
  metadataComment.value = version.value.comment ?? ''

  dialogStore.openDialog({
    title: t('edit-bundle-metadata'),
    size: 'lg',
    buttons: [
      {
        text: t('button-cancel'),
        role: 'cancel',
      },
      {
        text: t('update'),
        role: 'primary',
        handler: saveBundleMetadata,
      },
    ],
  })
  return dialogStore.onDialogDismiss()
}

let loadGeneration = 0
onBeforeUnmount(() => {
  loadGeneration++
})

async function getVersion(generation: number) {
  version.value = undefined
  version_meta.value = undefined
  if (!id.value)
    return
  const saveSeqAtStart = minUpdateSaveSeq
  try {
    const [{ data }, { data: dataVersionsMeta }] = await Promise.all([
      capgo
        .from('app_versions')
        .select(`${BUNDLE_SUMMARY_COLUMNS}, native_packages`)
        .eq('app_id', packageId.value)
        .eq('id', id.value)
        .single(),
      capgo
        .from('app_versions_meta')
        .select()
        .eq('id', id.value)
        .single(),
    ])
    // The user moved on while this load was in flight.
    if (generation !== loadGeneration)
      return
    if (!data) {
      console.error('no version found')
      return
    }
    // A min update version save finished while this load was in flight: the read may predate the write.
    const overlappingSave = lastMinUpdateSaves.get(data.id)
    if (overlappingSave && overlappingSave.seq > saveSeqAtStart)
      data.min_update_version = overlappingSave.value
    if (dataVersionsMeta)
      version_meta.value = dataVersionsMeta

    hasManifest.value = data.manifest_count > 0
    version.value = data
    if (version.value?.name)
      displayStore.setBundleName(String(version.value.id), version.value.name)
    displayStore.NavTitle = version.value?.name ?? t('bundle')
  }
  catch (error) {
    console.error(error)
  }
}

watchEffect(async () => {
  if (route.path.includes('/bundle/')) {
    const generation = ++loadGeneration
    loading.value = true
    packageId.value = route.params.app as string
    id.value = Number(route.params.bundle as string)
    const channelsLoad = getChannels()
    await getVersion(generation)
    // Without a bundle there is nothing to show the channels on.
    if (version.value)
      await channelsLoad
    if (generation !== loadGeneration)
      return
    loading.value = false
    if (!version.value?.name)
      displayStore.NavTitle = t('bundle')
    displayStore.defaultBack = `/app/${route.params.app}/bundles`
  }
})

function hideString(str: string) {
  const first = str.slice(0, 5)
  const last = str.slice(-5)
  return `${first}...${last}`
}

async function saveCustomId(input: string | undefined) {
  if (!id.value || !version.value)
    return

  if (!canEditBundleMetadata.value) {
    toast.error(t('no-permission'))
    minUpdateVersionRow.value?.reset()
    return
  }

  const commit = resolveMinUpdateVersionCommit(input, version.value.min_update_version)
  if (commit.kind === 'noop') {
    minUpdateVersionRow.value?.reset()
    return
  }
  if (commit.kind === 'empty') {
    // Never write an empty value: it blocks pushes on version_number channels.
    toast.error(t('min-update-version-required'))
    minUpdateVersionRow.value?.reset()
    return
  }
  if (commit.kind === 'invalid') {
    toast.error(t('invalid-version'))
    minUpdateVersionRow.value?.reset()
    return
  }

  // One save at a time per bundle: the field is read only until this one finishes,
  // so no newer draft or out of order response can race it.
  const savedId = id.value
  if (savingMinUpdateVersionIds.value.has(savedId))
    return
  savingMinUpdateVersionIds.value.add(savedId)
  let error: unknown = null
  try {
    const result = await capgo
      .from('app_versions')
      .update({
        min_update_version: commit.value,
      })
      .eq('id', savedId)
      .select('id')
    // A no match or RLS filtered update returns no row and no error: treat it as a failed save.
    error = result.error ?? (result.data?.length ? null : new Error('min_update_version update matched no bundle row'))
  }
  catch (failure) {
    error = failure
  }
  finally {
    savingMinUpdateVersionIds.value.delete(savedId)
  }

  if (error) {
    console.log('Cannot set min update version', error)
    toast.error(t('cannot-update-min-version'))
    if (version.value?.id === savedId)
      minUpdateVersionRow.value?.reset()
    return
  }

  lastMinUpdateSaves.set(savedId, { value: commit.value, seq: ++minUpdateSaveSeq })
  // The user may have opened another bundle while the save was in flight.
  if (version.value?.id === savedId)
    version.value = { ...version.value, min_update_version: commit.value }
  toast.success(t('updated-min-version'))
}

function guardMinAutoUpdate(event: Event) {
  if (!canEditBundleMetadata.value) {
    toast.error(t('no-permission'))
    event.preventDefault()
    return false
  }
}

function preventInputChangePerm(event: Event) {
  if (!canEditBundleMetadata.value) {
    event.preventDefault()
    return false
  }
}

// Replicated logic from BundleTable.vue for deletion
async function didCancel(name: string, askForMethod = true): Promise<boolean | 'normal' | 'unsafe'> {
  let method: 'normal' | 'unsafe' | null = null
  if (askForMethod) {
    dialogStore.openDialog({
      title: t('select-style-of-deletion'),
      description: t('select-style-of-deletion-msg'),
      buttons: [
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
    if (await dialogStore.onDialogDismiss() || !method)
      return true
  }
  else {
    method = 'unsafe' // If not asking, assume unsafe (used for already soft-deleted)
  }

  const description = askForMethod
    ? t('alert-delete-named-no-reuse-confirm', { name })
    : t('alert-delete-named-confirm', { name })

  dialogStore.openDialog({
    title: t('alert-confirm-delete'),
    description,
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

  if (await dialogStore.onDialogDismiss())
    return true
  if (method === null)
    throw new Error('Unreachable, method = null')

  return method
}

async function unlinkChannels(_appId: string, unlink: LinkedChannel[]) {
  // Unlink channels if confirmed
  const updateError = await unlinkLinkedChannels(unlink)
  if (updateError) {
    toast.error(t('unlink-error'))
    console.error('Channel unlink error:', updateError)
    return Promise.reject(new Error('Channel unlink error'))
  }
  toast.success(t('channels-unlinked-successfully')) // Add translation key
}

async function deleteBundle() {
  if (!version.value)
    return

  if (!canDeleteBundle.value) {
    toast.error(t('no-permission'))
    return
  }

  try {
    const { data: channelFound, error: errorChannel } = await fetchLinkedChannelsForVersion(version.value.app_id, version.value.id)

    let unlink = [] as LinkedChannel[]
    if (errorChannel) {
      console.error('Error checking channels:', errorChannel)
      toast.error(t('error-checking-channels'))
      return
    }

    if (channelFound && channelFound.length > 0) {
      const linkedChannels = channelFound as LinkedChannel[]
      const deniedChannels = await findChannelsWithoutPromotionPermission(version.value.app_id, linkedChannels)
      if (deniedChannels.length > 0) {
        showChannelUnlinkPermissionError(deniedChannels)
        return
      }

      let shouldUnlink = false

      dialogStore.openDialog({
        title: t('want-to-unlink'),
        description: t('channel-bundle-linked', {
          channels: linkedChannels.map(formatLinkedChannel).join(', '),
        }),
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
              unlink = linkedChannels
            },
          },
        ],
      })

      const cancelled = await dialogStore.onDialogDismiss()
      if (cancelled || !shouldUnlink) {
        toast.info(t('canceled-delete')) // Use info for cancellation
        return
      }
    }

    // Prevent deletion of essential bundles
    if (version.value.name === 'unknown' || version.value.name === 'builtin') {
      toast.error(t('cannot-delete-unknown-or-builtin'))
      return
    }

    const didCancelRes = await didCancel(t('bundle'), !version.value.deleted)
    if (typeof didCancelRes === 'boolean' && didCancelRes === true) {
      toast.info(t('canceled-delete'))
      return
    }

    await unlinkChannels(version.value.app_id, unlink)

    // Perform deletion (soft or hard)
    const deleteQuery = didCancelRes === 'normal'
      ? capgo
          .from('app_versions')
          .update({ deleted: true })
          .eq('id', version.value.id)
          .eq('app_id', version.value.app_id)
      : capgo
          .from('app_versions')
          .delete()
          .eq('id', version.value.id)
          .eq('app_id', version.value.app_id)

    const { error: deleteError } = await deleteQuery

    if (deleteError) {
      toast.error(t('cannot-delete-bundle'))
      console.error('Bundle deletion error:', deleteError)
    }
    else {
      toast.success(t('bundle-deleted'))
      // Navigate back to the bundle list
      router.push(`/app/${packageId.value}/bundles/`)
    }
  }
  catch (error) {
    console.error('Unexpected error during deletion:', error)
    toast.error(t('cannot-delete-bundle'))
  }
}
</script>

<template>
  <div>
    <PageLoader v-if="loading" />
    <div v-else-if="version">
      <div id="devices">
        <div class="w-full h-full px-4 pt-4 mx-auto mb-8 space-y-5 overflow-y-auto sm:px-6 lg:px-8 max-w-9xl max-h-fit">
          <PageHeader
            :title="version.name"
            :help="t('bundles-description')"
            :help-label="t('section-intro-question-bundles')"
            docs-url="https://capgo.app/docs/webapp/bundles/"
          >
            <!-- Where this bundle is live, before the technical details. -->
            <div class="mt-1" data-test="bundle-summary">
              <p v-if="liveChannels.length" class="text-sm text-slate-600 dark:text-slate-300">
                {{ t('bundle-summary-live-on') }}
                <template v-for="(chn, i) in liveChannels" :key="chn.id">
                  <span v-if="i > 0">, </span>
                  <a
                    :href="resolveRouterHref(router, `/app/${version.app_id}/channel/${chn.id}`)"
                    class="font-semibold text-blue-700 underline-offset-4 hover:underline dark:text-azure-400"
                    @click="handleNavigationClick($event, () => openChannel(chn))"
                  >
                    {{ chn.name }}
                  </a>
                </template>
              </p>
              <p v-else class="text-sm text-slate-500 dark:text-slate-400">
                {{ t('bundle-summary-not-live') }}
              </p>
            </div>
          </PageHeader>
          <dl class="-mx-4 sm:-mx-6 divide-y divide-slate-200 dark:divide-white/10">
            <InfoRow :label="t('bundle-number')">
              {{ version.name }}
            </InfoRow>
            <InfoRow :label="t('id')">
              {{ version.id.toString() }}
            </InfoRow>
            <InfoRow v-if="version.created_at" :label="t('created-at')">
              {{ formatDate(version.created_at) }}
            </InfoRow>
            <InfoRow v-if="version.updated_at" :label="t('updated-at')">
              {{ formatDate(version.updated_at) }}
            </InfoRow>
            <!-- Checksum -->
            <InfoRow
              v-if="version.checksum" :label="t('checksum')"
            >
              <span class="flex items-center gap-2">
                {{ hideString(version.checksum) }}
                <!-- Checksum type badge with tooltip -->
                <div class="relative">
                  <button
                    type="button"
                    class="inline-flex items-center px-2 py-0.5 text-xs font-medium rounded-full cursor-help"
                    :class="{
                      'bg-blue-100 text-blue-800 dark:bg-blue-900/50 dark:text-blue-200': checksumInfo.type === 'sha256',
                      'bg-green-100 text-green-800 dark:bg-green-900/50 dark:text-green-200': checksumInfo.type === 'crc32',
                      'bg-gray-100 text-gray-800 dark:bg-gray-700 dark:text-gray-200': checksumInfo.type === 'unknown',
                    }"
                    @click="showChecksumTooltip = !showChecksumTooltip"
                    @mouseenter="showChecksumTooltip = true"
                    @mouseleave="showChecksumTooltip = false"
                  >
                    {{ checksumInfo.label }}
                  </button>
                  <!-- Tooltip -->
                  <div
                    v-show="showChecksumTooltip"
                    class="absolute right-0 z-50 px-3 py-2 mb-2 text-xs text-white bg-gray-900 rounded-lg shadow-lg bottom-full dark:bg-gray-700 min-w-max"
                  >
                    <div class="mb-1 font-medium">{{ t('checksum-type-info') }}</div>
                    <div>{{ t('min-plugin-version') }}: {{ checksumInfo.minPluginVersion }}</div>
                    <div v-if="checksumInfo.type === 'sha256'" class="mt-1 text-blue-300">{{ t('checksum-sha256-desc') }}</div>
                    <div v-else-if="checksumInfo.type === 'crc32'" class="mt-1 text-green-300">{{ t('checksum-crc32-desc') }}</div>
                    <!-- Tooltip arrow -->
                    <div class="absolute -mt-px border-4 border-transparent right-4 top-full border-t-gray-900 dark:border-t-gray-700" />
                  </div>
                </div>
                <button
                  type="button"
                  class="p-1 transition-colors border border-gray-200 rounded-md dark:border-gray-700 hover:bg-gray-50 hover:border-gray-300 dark:hover:border-gray-600 dark:hover:bg-gray-800"
                  :aria-label="t('copy')"
                  @click="copyToast(version?.checksum ?? '')"
                >
                  <IconDocumentDuplicate class="w-4 h-4 text-gray-500 cursor-pointer dark:text-gray-400 hover:text-blue-500 dark:hover:text-blue-400" />
                </button>
              </span>
            </InfoRow>
            <!-- Min update version -->
            <InfoRow
              v-if="showBundleMetadataInput" id="metadata-bundle"
              ref="minUpdateVersionRow"
              :label="t('min-update-version')" editable
              :value="version.min_update_version ?? ''"
              :placeholder="t('min-update-version-placeholder')"
              :readonly="!canEditBundleMetadata || savingMinUpdateVersionIds.has(version.id)"
              @click="guardMinAutoUpdate" @update:value="saveCustomId" @keydown="preventInputChangePerm"
            />

            <InfoRow v-if="channels && channels.length > 0 && version && channels.some(c => c.version === version!.id)" :label="t('channel')">
              <div class="flex flex-wrap justify-end w-full gap-3">
                <div v-for="chn in channels.filter(c => c.version === version!.id)" :id="`open-channel-${chn.id}`" :key="chn.id" class="flex items-center gap-2">
                  <a
                    :href="resolveRouterHref(router, `/app/${version.app_id}/channel/${chn.id}`)"
                    class="font-bold text-blue-600 underline cursor-pointer dark:text-blue-500 hover:text-blue-700 underline-offset-4 dark:hover:text-blue-400"
                    @click="handleNavigationClick($event, () => openChannel(chn))"
                  >
                    {{ chn!.name }}
                  </a>
                  <button
                    type="button"
                    class="p-1 transition-colors border border-gray-200 rounded-md dark:border-gray-700 hover:bg-gray-50 hover:border-gray-300 dark:hover:border-gray-600 dark:hover:bg-gray-800"
                    :aria-label="t('settings')"
                    @click="openChannelSettings(chn)"
                  >
                    <Settings class="w-4 h-4 text-gray-500 cursor-pointer dark:text-gray-400 hover:text-blue-500 dark:hover:text-blue-400" />
                  </button>
                </div>
              </div>
            </InfoRow>
            <InfoRow
              v-else id="open-channel" :label="t('channel')" :is-link="true"
              @click="ASChannelChooser()"
            >
              {{ t('set-bundle') }}
            </InfoRow>
            <InfoRow
              v-if="version.session_key" :label="t('encryption')"
            >
              {{ t('encrypted') }}
            </InfoRow>
            <InfoRow
              v-else :label="t('encryption')"
            >
              {{ t('not-encrypted-bundle') }}
            </InfoRow>
            <!-- session_key -->
            <InfoRow
              v-if="version.session_key" :label="t('session_key')" :is-link="true"
              @click="copyToast(version?.session_key ?? '')"
            >
              {{ hideString(version.session_key) }}
            </InfoRow>
            <!-- key_id (public key prefix) -->
            <InfoRow
              v-if="version.key_id" :label="t('public-key-prefix')"
            >
              {{ version.key_id }}
            </InfoRow>
            <!-- cli_version -->
            <InfoRow
              v-if="version.cli_version" :label="t('cli-version')"
            >
              <span class="inline-flex flex-wrap items-center justify-end gap-2">
                {{ version.cli_version }}
                <ChangelogUpdateBadge
                  product="cli"
                  show-notes
                  :current="version.cli_version"
                  :features="[version.session_key ? 'encryption' : '', hasManifest ? 'delta' : ''].filter(Boolean)"
                />
              </span>
            </InfoRow>
            <!-- version.external_url -->
            <InfoRow
              v-if="version.external_url" :label="t('url')" :is-link="true" stacked
              @click="copyToast(version?.external_url ?? '')"
            >
              {{ version.external_url }}
            </InfoRow>
            <!-- Bundle Link -->
            <InfoRow
              v-if="version.link || !version.deleted" :label="t('bundle-link')"
              @click="version.link ? openLink(version.link) : null"
            >
              <div class="flex items-center justify-end w-full gap-3 text-right">
                <span
                  :class="{
                    'cursor-pointer font-bold text-blue-600 underline underline-offset-4 dark:text-blue-500': version.link,
                    'text-gray-500 dark:text-gray-400': !version.link,
                  }"
                >
                  {{ version.link || t('bundle-link-empty') }}
                </span>
                <button
                  v-if="!version.deleted"
                  type="button"
                  class="p-1 transition-colors border border-gray-200 rounded-md dark:border-gray-700 hover:bg-gray-50 hover:border-gray-300 dark:hover:border-gray-600 dark:hover:bg-gray-800"
                  :disabled="!canUpdateBundleMetadata"
                  :title="t('edit-bundle-metadata')"
                  :aria-label="t('edit-bundle-metadata')"
                  @click.stop="openBundleMetadataDialog"
                >
                  <IconPencil class="w-4 h-4 text-gray-500 cursor-pointer dark:text-gray-400 hover:text-blue-500 dark:hover:text-blue-400" />
                </button>
              </div>
            </InfoRow>
            <!-- Bundle Comment -->
            <InfoRow
              v-if="version.comment || !version.deleted" :label="t('bundle-comment')"
              @click="version.comment ? copyToast(version.comment) : null"
            >
              <div class="flex items-center justify-end w-full gap-3 text-right">
                <span :class="{ 'text-gray-500 dark:text-gray-400': !version.comment }">
                  {{ version.comment || t('bundle-comment-empty') }}
                </span>
                <button
                  v-if="!version.deleted"
                  type="button"
                  class="p-1 transition-colors border border-gray-200 rounded-md dark:border-gray-700 hover:bg-gray-50 hover:border-gray-300 dark:hover:border-gray-600 dark:hover:bg-gray-800"
                  :disabled="!canUpdateBundleMetadata"
                  :title="t('edit-bundle-metadata')"
                  :aria-label="t('edit-bundle-metadata')"
                  @click.stop="openBundleMetadataDialog"
                >
                  <IconPencil class="w-4 h-4 text-gray-500 cursor-pointer dark:text-gray-400 hover:text-blue-500 dark:hover:text-blue-400" />
                </button>
              </div>
            </InfoRow>
            <!-- zip -->
            <InfoRow :label="t('zip-bundle')">
              <span class="flex items-center gap-2">
                <template v-if="hasZip">
                  {{ zipSizeLabel }}
                  <button
                    type="button"
                    class="p-1 transition-colors border border-gray-200 rounded-md dark:border-gray-700 hover:bg-gray-50 hover:border-gray-300 dark:hover:border-gray-600 dark:hover:bg-gray-800"
                    :aria-label="t('download')"
                    @click="openDownload()"
                  >
                    <IconArchiveBoxArrowDown class="w-4 h-4 text-gray-500 cursor-pointer dark:text-gray-400 hover:text-blue-500 dark:hover:text-blue-400" />
                  </button>
                </template>
                <template v-else>
                  {{ t('no-zip-bundle') }}
                </template>
              </span>
            </InfoRow>
            <!-- manifest -->
            <InfoRow
              :label="t('manifest')"
              :is-link="hasManifest"
              :to="hasManifest && version?.id ? `/app/${packageId}/bundle/${version.id}/manifest` : undefined"
            >
              <span class="flex items-center gap-2">
                <template v-if="hasManifest">
                  {{ t('open') }}
                </template>
                <template v-else>
                  {{ t('no-manifest-bundle') }}
                </template>
              </span>
            </InfoRow>

            <!-- Delete Bundle Action -->
            <InfoRow
              v-if="!version.deleted"
              :label="t('status')"
            >
              <span class="flex items-center gap-2">
                {{ t('bundle-active') }}
                <button
                  type="button"
                  class="p-1 transition-colors border border-gray-200 rounded-md dark:border-gray-700 hover:bg-gray-50 hover:border-gray-300 dark:hover:border-gray-600 dark:hover:bg-gray-800"
                  :aria-label="t('delete')"
                  @click="deleteBundle"
                >
                  <IconTrash class="w-4 h-4 text-red-500 transition-colors cursor-pointer dark:text-red-400 hover:text-red-600" />
                </button>
              </span>
            </InfoRow>

            <!-- Show deleted status if applicable -->
            <InfoRow v-if="version.deleted" :label="t('status')">
              {{ t('bundle-deleted') }}
            </InfoRow>
          </dl>
        </div>
      </div>
    </div>
    <EmptyState
      v-else
      :icon="IconAlertCircle"
      icon-class="text-red-500"
      :title="t('bundle-not-found')"
      :description="t('bundle-not-found-description')"
    >
      <template #action>
        <a
          :href="resolveRouterHref(router, `/app/${packageId}/bundles/`)"
          class="mt-4 text-white d-btn d-btn-primary"
          @click="handleNavigationClick($event, () => router.push(`/app/${packageId}/bundles/`))"
        >
          {{ t('back-to-bundles') }}
        </a>
      </template>
    </EmptyState>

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

    <!-- Teleport Content for Encrypted Command Display -->
    <Teleport v-if="dialogStore.showDialog && dialogStore.dialogOptions?.title === t('to-open-encrypted-bu')" defer to="#dialog-v2-content">
      <div class="mt-4">
        <div class="p-3 bg-gray-100 rounded-lg dark:bg-gray-800">
          <code class="text-sm break-all">
            npx @capgo/cli@latest bundle decrypt ./{{ version?.r2_path?.replace('/', '_') }} {{ version?.session_key }} --key ./.capgo_key
          </code>
        </div>
      </div>
    </Teleport>

    <!-- Teleport Content for Unsafe Deletion Warning -->
    <Teleport v-if="dialogStore.showDialog && dialogStore.dialogOptions?.title === t('alert-confirm-delete') && version?.deleted" defer to="#dialog-v2-content">
      <div class="p-3 mt-4 border border-red-200 rounded-lg bg-red-50 dark:border-red-800 dark:bg-red-900/20">
        <p class="text-sm text-red-800 dark:text-red-200">
          <strong class="underline">{{ t('you-are-deleting-unsafely') }}</strong>
        </p>
        <p class="mt-2 text-sm text-red-600 dark:text-red-300">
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

    <!-- Teleport Content for Bundle Metadata Editor -->
    <Teleport v-if="dialogStore.showDialog && dialogStore.dialogOptions?.title === t('edit-bundle-metadata')" defer to="#dialog-v2-content">
      <div class="w-full space-y-4">
        <div>
          <label for="bundle-link-input" class="text-sm font-medium text-gray-700 dark:text-gray-200">
            {{ t('bundle-link') }}
          </label>
          <input
            id="bundle-link-input"
            v-model="metadataLink"
            type="url"
            class="d-input d-input-bordered mt-2 w-full text-sm"
            :placeholder="t('bundle-link-placeholder')"
          >
        </div>
        <div>
          <label for="bundle-comment-input" class="text-sm font-medium text-gray-700 dark:text-gray-200">
            {{ t('bundle-comment') }}
          </label>
          <textarea
            id="bundle-comment-input"
            v-model="metadataComment"
            rows="4"
            class="d-textarea d-textarea-bordered mt-2 w-full resize-y text-sm"
            :placeholder="t('bundle-comment-placeholder')"
          />
        </div>
      </div>
    </Teleport>

    <!-- Teleport Content for Channel Linking (Set Bundle) -->
    <Teleport v-if="dialogStore.showDialog && dialogStore.dialogOptions?.title === t('channel-linking') && currentChannelAction === 'set'" defer to="#dialog-v2-content">
      <div class="w-full space-y-4">
        <div class="text-center">
          <h3 class="mb-2 text-lg font-medium">
            {{ t('select-channel-to-link') }}
          </h3>
          <p class="mb-4 text-sm text-gray-600 dark:text-gray-400">
            {{ t('choose-which-channel-to-link-this-bundle-to') }}
          </p>
        </div>

        <!-- Search Input -->
        <div class="mb-6">
          <FormField
            v-model="channelSearchVal"
            :prefix-icon="IconSearch"
            enterkeyhint="send"
            :placeholder="t('search-channels')"
            :aria-label="t('search-channels')"
            outer-class="mb-0! w-full"
          />
        </div>

        <div class="space-y-3">
          <!-- Current Bundle Info -->
          <div v-if="version" class="p-3 border border-blue-300 rounded-lg bg-blue-50 dark:border-blue-600 dark:bg-blue-900/20">
            <div class="flex items-center justify-between">
              <div>
                <div class="font-medium text-blue-800 dark:text-blue-200">
                  {{ t('current-bundle') }}
                </div>
                <div class="text-sm text-blue-600 dark:text-blue-300">
                  {{ version.name }}
                </div>
              </div>
              <div class="text-xl text-blue-600 dark:text-blue-400">
                <IconPackage class="size-5" />
              </div>
            </div>
          </div>

          <!-- Available Channels -->
          <div v-if="selectableChannels.length > 0" class="space-y-2">
            <h4 class="text-sm font-medium text-gray-700 dark:text-gray-300">
              {{ t('available-channels') }}
            </h4>
            <div
              v-for="chan in selectableChannels"
              :key="chan.id"
              class="relative p-3 transition-colors border rounded-lg cursor-pointer has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-blue-500"
              :class="{
                'border-blue-500 bg-blue-50 dark:bg-blue-900/20': selectedChannelForLink?.id === chan.id,
                'border-gray-300 dark:border-gray-600 hover:bg-gray-50 dark:hover:bg-gray-700': selectedChannelForLink?.id !== chan.id,
                'border-green-500 bg-green-50 dark:bg-green-900/20': version && chan.version === version.id,
              }"
            >
              <input
                :checked="selectedChannelForLink?.id === chan.id"
                type="radio"
                name="bundle-channel"
                :value="chan.id"
                :aria-labelledby="`bundle-channel-${chan.id}`"
                class="absolute inset-0 w-full h-full opacity-0 cursor-pointer"
                @change="selectedChannelForLink = chan"
              >
              <div :id="`bundle-channel-${chan.id}`" class="flex items-center justify-between">
                <div>
                  <div class="flex items-center gap-2 font-medium">
                    {{ chan.name }}
                    <span v-if="version && chan.version === version.id" class="px-2 py-1 text-xs text-green-800 bg-green-100 rounded-full dark:text-green-200 dark:bg-green-800">
                      {{ t('current') }}
                    </span>
                  </div>
                  <div class="mt-1 text-sm text-gray-600 dark:text-gray-400">
                    {{ t('channel-id') }}: {{ chan.id }}
                    <span v-if="chan.public" class="ml-2 text-blue-600 dark:text-blue-400">• {{ t('public') }}</span>
                    <span v-else class="ml-2 text-gray-500 dark:text-gray-400">• {{ t('private') }}</span>
                  </div>
                  <div v-if="chan.ios || chan.android" class="mt-1 text-xs text-gray-500 dark:text-gray-400">
                    <span v-if="chan.ios" class="mr-2"><IconApple class="inline size-3.5" /> iOS</span>
                    <span v-if="chan.android"><IconAndroid class="inline size-3.5" /> Android</span>
                  </div>
                  <div v-if="chan.created_at" class="mt-1 text-xs text-gray-500 dark:text-gray-400">
                    {{ t('created') }}: {{ formatLocalDate(chan.created_at) }}
                  </div>
                </div>
                <div class="text-2xl">
                  <span v-if="selectedChannelForLink?.id === chan.id" class="text-blue-600 dark:text-blue-400"><IconCheckCircle class="size-5" /></span>
                  <span v-else-if="version && chan.version === version.id" class="text-green-600 dark:text-green-400"><IconLink class="size-5" /></span>
                  <span v-else class="text-gray-300 dark:text-gray-600"><IconCircle class="size-5" /></span>
                </div>
              </div>
            </div>
          </div>

          <!-- Empty states -->
          <div v-if="channels.length === 0" class="py-8 text-center text-gray-500 dark:text-gray-400">
            <div class="mb-2 text-4xl">
              <IconSmartphone class="mx-auto size-9" />
            </div>
            <div class="font-medium">
              {{ t('no-channels-available') }}
            </div>
            <div class="mt-1 text-sm">
              {{ t('create-a-channel-first-to-link-bundles') }}
            </div>
          </div>

          <div v-else-if="filteredChannels.length === 0 && channelSearchVal.trim()" class="py-8 text-center text-gray-500 dark:text-gray-400">
            <div class="mb-2 text-4xl">
              <IconSearch class="mx-auto size-9" />
            </div>
            <div class="font-medium">
              {{ t('no-channels-found') }}
            </div>
            <div class="mt-1 text-sm">
              {{ t('try-a-different-search-term') }}
            </div>
          </div>
        </div>
      </div>
    </Teleport>

    <!-- Teleport Content for Channel Actions (Settings) -->
    <Teleport v-if="dialogStore.showDialog && dialogStore.dialogOptions?.title === t('channel-actions') && currentChannelAction === 'open'" defer to="#dialog-v2-content">
      <div class="w-full space-y-4">
        <div class="text-left">
          <p class="mb-4 text-sm text-gray-600 dark:text-gray-400">
            {{ t('select-action-for-channel', { channel: selectedChannelForLink?.name || '' }) }}
          </p>
        </div>

        <div class="space-y-3">
          <!-- Set Bundle (if user has permissions) -->
          <div
            v-if="canPromoteBundle"
            class="p-3 border border-gray-300 rounded-lg cursor-pointer dark:border-gray-600 hover:bg-gray-50 dark:hover:bg-gray-700"
            @click="handleChannelAction('set')"
          >
            <div class="flex items-center justify-between">
              <div>
                <div class="font-medium">
                  {{ t('set-bundle') }}
                </div>
                <div class="text-sm text-gray-600 dark:text-gray-400">
                  {{ t('link-this-bundle-to-another-channel') }}
                </div>
              </div>
              <div class="text-green-600 dark:text-green-400">
                <IconBolt class="size-5" />
              </div>
            </div>
          </div>

          <!-- Unlink Channel (if user has permissions) -->
          <div
            v-if="selectedChannelForLink && canPromoteChannel(selectedChannelForLink.id)"
            class="p-3 border border-red-300 rounded-lg cursor-pointer dark:border-red-600 hover:bg-red-50 dark:hover:bg-red-900/20"
            @click="handleChannelAction('unlink')"
          >
            <div class="flex items-center justify-between">
              <div>
                <div class="font-medium text-red-600 dark:text-red-400">
                  {{ t('unlink-channel') }}
                </div>
                <div class="text-sm text-red-500 dark:text-red-300">
                  {{ t('remove-bundle-from-channel') }}
                </div>
              </div>
              <div class="text-red-600 dark:text-red-400">
                <IconLinkSlash class="size-5" />
              </div>
            </div>
          </div>
        </div>
      </div>
    </Teleport>
  </div>
</template>

<route lang="yaml">
meta:
  layout: app
</route>
