<script setup lang="ts">
import type { DeviceDataCollection } from '~/services/deviceDataCollection'
import type { Database } from '~/types/database.types'
import type { AppDeletionDetail, AppDeletionReason } from '~/utils/appDeletionFeedback'
import { Camera } from '@capacitor/camera'
import { useQueryCache } from '@pinia/colada'
import { computedAsync } from '@vueuse/core'
import mime from 'mime'
import { getActivePinia } from 'pinia'
import { useI18n } from 'vue-i18n'
import { toast } from 'vue-sonner'
import AppServingRegions from '~/components/dashboard/AppServingRegions.vue'
import AppSetupGuides from '~/components/dashboard/AppSetupGuides.vue'
import FormCheckbox from '~/components/forms/FormCheckbox.vue'
import FormField from '~/components/forms/FormField.vue'
import PageHeader from '~/components/PageHeader.vue'
import Toggle from '~/components/Toggle.vue'
import ArrowDownTray from '~/icons/download.svg?component'
import Pencil from '~/icons/pencil-square.svg?component'
import IconGearSix from '~/icons/settings.svg?component'
import IconTransfer from '~/icons/transfer.svg?component'
import ArrowUpTray from '~/icons/upload.svg?component'
import IconName from '~/icons/user.svg?component'
import { invokeCapgoApi } from '~/services/capgoApi'
import { useConsole } from '~/services/console'
import { DEVICE_DATA_COLLECTION_KEYS, parseAppRowDeviceDataCollection } from '~/services/deviceDataCollection'
import { sendOnboardingEvent } from '~/services/onboardingTracking'
import { checkPermissions, checkPermissionsBatch } from '~/services/permissions'
import { createSignedImageUrl, getImmediateImageUrl } from '~/services/storage'
import { useDashboardAppsStore } from '~/stores/dashboardApps'
import { useDialogV2Store } from '~/stores/dialogv2'
import { getAppDeletionTrackingProperties, isAppDeletionConfirmationValid } from '~/utils/appDeletionFeedback'
import { decodeImageDataUrlToBlob } from '~/utils/imageDataUrl'
import { isSafeImageFetchUrl } from '~/utils/urlSafety'

const props = defineProps<{ appId: string }>()
const DOWNLOAD_PLATFORMS = ['ios', 'android', 'electron'] as const
type DownloadPlatform = typeof DOWNLOAD_PLATFORMS[number]
interface DownloadChannel {
  id: number
  name: string
  ios: boolean
  android: boolean
  electron: boolean
  public: boolean
}

const isLoading = ref(false)
const isFirstLoading = ref(true)
const router = useRouter()
const capgo = useConsole()
const appRef = ref<Database['public']['Tables']['apps']['Row'] & { owner_org: Database['public']['Tables']['orgs']['Row'] } | null>(null)
const { t } = useI18n()
const dialogStore = useDialogV2Store()
const queryCache = getActivePinia() ? useQueryCache() : null
const forceBump = ref(0)
const forceDownloadBump = ref(0)
const organizationStore = useOrganizationStore()
const transferAppIdInput = ref('')
const selectedChannel = ref('')
const uploadSearch = ref('')
const channels = ref<DownloadChannel[]>([])
const selectedDownloadChannelIds = ref<Record<DownloadPlatform, number | null>>({ ios: null, android: null, electron: null })
const splitDownloadDefaults = ref(false)
const disableDownloadUpdates = ref(false)
const selectedCombinedChannelId = ref<number | null>(null)
const combinedSearch = ref('')
const downloadSearches = reactive<Record<DownloadPlatform, string>>({ ios: '', android: '', electron: '' })
const APP_DELETE_DIALOG_ID = 'app-delete-feedback'
const deleteDialogStage = ref<'feedback' | 'confirm'>('feedback')
const deletionReason = ref<AppDeletionReason | null>(null)
const deletionDetail = ref<AppDeletionDetail | null>(null)
const deletionNote = ref('')
const deletionConfirmation = ref('')
const isDeletingApp = ref(false)

const canUpdateSettings = computedAsync(async () => {
  if (!appRef.value)
    return false
  return await checkPermissions('app.update_settings', { appId: props.appId })
}, false)

const canDeleteApp = computedAsync(async () => {
  if (!appRef.value)
    return false
  return await checkPermissions('app.delete', { appId: props.appId })
}, false)

const DEFAULT_BUILD_TIMEOUT_SECONDS = 15 * 60
const MIN_BUILD_TIMEOUT_MINUTES = 5
const MAX_BUILD_TIMEOUT_MINUTES = 360

// Retention presets (value in seconds)
const RETENTION_PRESETS = [
  { value: 0, labelKey: 'retention-immediate' },
  { value: 604800, labelKey: 'retention-7-days' },
  { value: 2592000, labelKey: 'retention-30-days' },
  { value: 7776000, labelKey: 'retention-90-days' },
  { value: 15552000, labelKey: 'retention-6-months' },
  { value: 31536000, labelKey: 'retention-1-year' },
  { value: 63113904, labelKey: 'retention-never' },
  { value: -1, labelKey: 'retention-custom' },
]

const selectedRetentionPreset = ref<number>(2592000)
const customRetentionValue = ref<number>(0)
const isImportingStoreIcon = ref(false)
const isAppIconLoading = ref(false)

const isCustomRetention = computed(() => selectedRetentionPreset.value === -1)

const retentionOptions = computed(() => {
  return RETENTION_PRESETS.map(preset => ({
    label: t(preset.labelKey),
    value: preset.value,
  }))
})

const effectiveRetentionValue = computed(() => {
  return selectedRetentionPreset.value === -1
    ? customRetentionValue.value
    : selectedRetentionPreset.value
})

const buildTimeoutMinutes = computed(() => Math.trunc((appRef.value?.build_timeout_seconds ?? DEFAULT_BUILD_TIMEOUT_SECONDS) / 60))

function initializeRetentionPreset() {
  const current = appRef.value?.retention ?? 2592000
  const preset = RETENTION_PRESETS.find(p => p.value !== -1 && p.value === current)
  if (preset) {
    selectedRetentionPreset.value = preset.value
  }
  else {
    selectedRetentionPreset.value = -1
    customRetentionValue.value = current
  }
}

let appIconLoadRun = 0
async function loadAppSettingIcon(rawIconUrl: string | null | undefined, run: number) {
  if (!rawIconUrl || getImmediateImageUrl(rawIconUrl)) {
    if (run === appIconLoadRun)
      isAppIconLoading.value = false
    return
  }

  isAppIconLoading.value = true
  try {
    const signedIconUrl = await createSignedImageUrl(rawIconUrl)
    if (!signedIconUrl || run !== appIconLoadRun || !appRef.value)
      return

    appRef.value.icon_url = signedIconUrl
  }
  catch (error) {
    console.warn('Cannot load signed app setting icon', { appId: props.appId, error })
  }
  finally {
    if (run === appIconLoadRun)
      isAppIconLoading.value = false
  }
}

onMounted(async () => {
  isLoading.value = true

  const { error, data } = await capgo
    .from('apps')
    .select('*, owner_org ( name, id )')
    .eq('app_id', props.appId)
    .single()

  if (error) {
    toast.error(t('cannot-load-app-settings'))
    return
  }

  await organizationStore.awaitInitialLoad()
  const rawIconUrl = data.icon_url
  const iconLoadRun = ++appIconLoadRun
  appRef.value = {
    ...(data as any),
    icon_url: getImmediateImageUrl(rawIconUrl) || null,
  }
  void loadAppSettingIcon(rawIconUrl, iconLoadRun)
  initializeRetentionPreset()
  await loadChannels()
  isLoading.value = false
  isFirstLoading.value = false
})

const acronym = computed(() => {
  const words = appRef.value?.name?.split(' ') ?? []
  let res = appRef.value?.name?.slice(0, 2) || 'AP'
  if (words?.length > 1)
    res = words[0][0] + words[1][0]
  return res.toUpperCase()
})

function getDeletionEventProperties() {
  return getAppDeletionTrackingProperties({
    reason: deletionReason.value,
    detail: deletionDetail.value,
    note: deletionNote.value,
  }, {
    appId: props.appId,
    orgId: appRef.value?.owner_org.id,
  })
}

async function openDeleteAppDialog() {
  if (!canDeleteApp.value) {
    toast.error(t('no-permission'))
    return
  }

  deleteDialogStage.value = 'feedback'
  deletionReason.value = null
  deletionDetail.value = null
  deletionNote.value = ''
  deletionConfirmation.value = ''
  dialogStore.openDialog({
    id: APP_DELETE_DIALOG_ID,
    size: '4xl',
  })
  sendOnboardingEvent('app_deletion_feedback_opened', getDeletionEventProperties())
}

function cancelDeleteApp() {
  dialogStore.closeDialog({ text: t('button-cancel'), role: 'cancel' })
}

function continueDeleteApp() {
  if (!deletionReason.value)
    return

  sendOnboardingEvent('app_deletion_feedback_submitted', getDeletionEventProperties())
  deleteDialogStage.value = 'confirm'
  deletionConfirmation.value = ''
  sendOnboardingEvent('app_deletion_confirmation_viewed', getDeletionEventProperties())
}

function backToDeleteFeedback() {
  deleteDialogStage.value = 'feedback'
  deletionConfirmation.value = ''
}

// Deleting or transferring an app settles its open simulator sessions at the current time. The
// simulator list settles first the ones whose device already stopped, up to that stop.
async function settleSimulators() {
  try {
    await invokeCapgoApi(`private/simulator/?app_id=${encodeURIComponent(props.appId)}`, { method: 'GET', retries: 0 })
  }
  catch {
    // Best effort: the deletion or transfer settles anything left at the current time.
  }
}

function clearAppsPageCache() {
  if (!queryCache)
    return
  for (const entry of queryCache.getEntries({ key: ['apps-page'] }))
    queryCache.remove(entry)
}

async function deleteApp() {
  if (!isAppDeletionConfirmationValid(deletionConfirmation.value, props.appId) || isDeletingApp.value)
    return

  isDeletingApp.value = true
  sendOnboardingEvent('app_deletion_confirmed', getDeletionEventProperties())
  try {
    await settleSimulators()
    const org = organizationStore.getOrgByAppId(props.appId)
    const { error: errorIcon } = await capgo.storage
      .from(`images`)
      .remove([`org/${org?.gid}/${props.appId}/icon`])
    if (errorIcon)
      toast.error(t('cannot-delete-app-icon'))

    const { error: dbAppError } = await capgo
      .from('apps')
      .delete()
      .eq('app_id', props.appId)
    if (dbAppError) {
      toast.error(t('cannot-delete-app'))
      sendOnboardingEvent('app_deletion_failed', getDeletionEventProperties())
    }
    else {
      useDashboardAppsStore().reset()
      clearAppsPageCache()
      await organizationStore.fetchOrganizations()
      toast.success(t('app-deleted'))
      sendOnboardingEvent('app_deletion_completed', getDeletionEventProperties())
      dialogStore.closeDialog({ text: t('button-delete'), role: 'danger' })
      router.push('/apps')
    }
  }
  catch (error) {
    console.error(error)
    toast.error(t('cannot-delete-app'))
    sendOnboardingEvent('app_deletion_failed', getDeletionEventProperties())
  }
  finally {
    isDeletingApp.value = false
  }
}

const deviceDataCollection = computed(() => parseAppRowDeviceDataCollection(appRef.value as unknown))
const deviceDataCollectedCount = computed(() => DEVICE_DATA_COLLECTION_KEYS.filter(key => deviceDataCollection.value[key]).length)
const deviceDataCollectionOpen = ref(useRoute().hash === '#device-data-collection')

// Form values. The fields only render while `!isFirstLoading && !isLoading`, so they are
// re-seeded from the saved app every time the section shows again (e.g. after a submit).
const appNameInput = ref('')
const iosStoreUrlInput = ref('')
const androidStoreUrlInput = ref('')
const buildTimeoutMinutesInput = ref<number | string>(Math.trunc(DEFAULT_BUILD_TIMEOUT_SECONDS / 60))
const exposeMetadataInput = ref(false)
const allowPreviewInput = ref(false)
const allowDeviceCustomIdInput = ref(false)
const DEFAULT_SERVING_REGIONS = ['EU', 'NA', 'SA', 'OC', 'AS_INDIA', 'AS_JAPAN', 'HK', 'AF', 'ME']
const servingRegionsInput = ref<string[]>([])
const servingRegionModeInput = ref('route')
const blockProviderInfraRequestsInput = ref(false)
const bundleIncompatibleAlertInput = ref<'default' | 'all'>('default')
const collectInputs = reactive<DeviceDataCollection>(parseAppRowDeviceDataCollection(null))
const isAppFormVisible = computed(() => !isFirstLoading.value && !isLoading.value)

function seedAppForm() {
  servingRegionsInput.value = [...(appRef.value?.serving_regions ?? DEFAULT_SERVING_REGIONS)]
  servingRegionModeInput.value = appRef.value?.serving_region_mode ?? 'route'
  appNameInput.value = appRef.value?.name ?? ''
  iosStoreUrlInput.value = appRef.value?.ios_store_url ?? ''
  androidStoreUrlInput.value = appRef.value?.android_store_url ?? ''
  buildTimeoutMinutesInput.value = buildTimeoutMinutes.value
  exposeMetadataInput.value = appRef.value?.expose_metadata ?? false
  allowPreviewInput.value = appRef.value?.allow_preview ?? false
  allowDeviceCustomIdInput.value = appRef.value?.allow_device_custom_id ?? false
  blockProviderInfraRequestsInput.value = appRef.value?.block_provider_infra_requests ?? false
  bundleIncompatibleAlertInput.value = appRef.value?.bundle_incompatible_alert === 'all' ? 'all' : 'default'
  Object.assign(collectInputs, deviceDataCollection.value)
}
watch(isAppFormVisible, (visible) => {
  if (visible)
    seedAppForm()
}, { immediate: true })

// Ignore empty or non-numeric edits so a cleared field never saves an invalid retention.
function setCustomRetentionValue(value: string | number | null | undefined) {
  const parsed = Number(value)
  if (value === '' || value === null || value === undefined || !Number.isFinite(parsed))
    return
  customRetentionValue.value = Math.trunc(parsed)
}

// A second click while a save is running would repeat every update and toast.
let isSaving = false
async function onSubmit() {
  if (isSaving || isDeletingApp.value)
    return
  if (servingRegionsInput.value.length === 0) {
    toast.error(t('serving-regions-required'))
    return
  }
  isSaving = true
  try {
    await submitAppForm()
  }
  finally {
    isSaving = false
  }
}

async function submitAppForm() {
  await submit({
    app_name: appNameInput.value,
    ios_store_url: iosStoreUrlInput.value,
    android_store_url: androidStoreUrlInput.value,
    expose_metadata: exposeMetadataInput.value,
    allow_preview: allowPreviewInput.value,
    allow_device_custom_id: allowDeviceCustomIdInput.value,
    block_provider_infra_requests: blockProviderInfraRequestsInput.value,
    bundle_incompatible_alert: bundleIncompatibleAlertInput.value,
    collect_country: collectInputs.country,
    collect_platform: collectInputs.platform,
    collect_os_version: collectInputs.os_version,
    collect_plugin_version: collectInputs.plugin_version,
    collect_version_build: collectInputs.version_build,
    collect_is_emulator: collectInputs.is_emulator,
    collect_is_prod: collectInputs.is_prod,
    collect_install_source: collectInputs.install_source,
    build_timeout_minutes: buildTimeoutMinutesInput.value,
  })
}

async function submit(form: {
  app_name: string
  ios_store_url?: string
  android_store_url?: string
  expose_metadata: boolean
  allow_preview: boolean
  allow_device_custom_id: boolean
  block_provider_infra_requests: boolean
  bundle_incompatible_alert: 'default' | 'all'
  collect_country: boolean
  collect_platform: boolean
  collect_os_version: boolean
  collect_plugin_version: boolean
  collect_version_build: boolean
  collect_is_emulator: boolean
  collect_is_prod: boolean
  collect_install_source: boolean
  build_timeout_minutes?: number | string
}) {
  isLoading.value = true
  if (!canUpdateSettings.value) {
    toast.error(t('no-permission'))
    isLoading.value = false
    return
  }

  try {
    await updateServingRegions()
  }
  catch {
    toast.error(t('serving-region-save-error'))
  }

  try {
    await updateAppName(form.app_name)
  }
  catch (error) {
    toast.error(error as string)
  }

  try {
    await updateStoreUrls(form.ios_store_url ?? '', form.android_store_url ?? '')
  }
  catch (error) {
    toast.error(error as string)
  }

  try {
    await updateAppRetention(effectiveRetentionValue.value)
  }
  catch (error) {
    toast.error(error as string)
  }

  try {
    await updateBuildTimeout(form.build_timeout_minutes)
  }
  catch (error) {
    toast.error(error as string)
  }

  try {
    await updateExposeMetadata(form.expose_metadata)
  }
  catch (error) {
    toast.error(error as string)
  }

  try {
    await updateAllowPreview(form.allow_preview)
  }
  catch (error) {
    toast.error(error as string)
  }

  try {
    // Defensive: avoid flipping the flag if the value is missing/invalid.
    if (typeof form.allow_device_custom_id === 'boolean')
      await updateAllowDeviceCustomId(form.allow_device_custom_id)
  }
  catch (error) {
    toast.error(error as string)
  }

  try {
    if (typeof form.block_provider_infra_requests === 'boolean')
      await updateBlockProviderInfraRequests(form.block_provider_infra_requests)
  }
  catch (error) {
    toast.error(error as string)
  }

  try {
    await updateBundleIncompatibleAlert(form.bundle_incompatible_alert)
  }
  catch (error) {
    toast.error(error as string)
  }

  try {
    const currentCollection = deviceDataCollection.value
    await updateDeviceDataCollection({
      country: typeof form.collect_country === 'boolean' ? form.collect_country : currentCollection.country,
      platform: typeof form.collect_platform === 'boolean' ? form.collect_platform : currentCollection.platform,
      os_version: typeof form.collect_os_version === 'boolean' ? form.collect_os_version : currentCollection.os_version,
      plugin_version: typeof form.collect_plugin_version === 'boolean' ? form.collect_plugin_version : currentCollection.plugin_version,
      version_build: typeof form.collect_version_build === 'boolean' ? form.collect_version_build : currentCollection.version_build,
      is_emulator: typeof form.collect_is_emulator === 'boolean' ? form.collect_is_emulator : currentCollection.is_emulator,
      is_prod: typeof form.collect_is_prod === 'boolean' ? form.collect_is_prod : currentCollection.is_prod,
      install_source: typeof form.collect_install_source === 'boolean' ? form.collect_install_source : currentCollection.install_source,
    })
  }
  catch (error) {
    toast.error(error as string)
  }

  isLoading.value = false
}

const storeImportUrl = computed(() => appRef.value?.ios_store_url || appRef.value?.android_store_url || '')
const shouldShowStoreIconImport = computed(() => !appRef.value?.icon_url && !isAppIconLoading.value && !!storeImportUrl.value)

function normalizeStoreUrl(rawUrl: string, expectedHost: 'apps.apple.com' | 'play.google.com') {
  const trimmedUrl = rawUrl.trim()
  if (!trimmedUrl)
    return null

  let parsedUrl: URL
  try {
    parsedUrl = new URL(trimmedUrl)
  }
  catch {
    throw new Error(`Please enter a valid ${expectedHost === 'apps.apple.com' ? 'App Store' : 'Google Play'} link`)
  }

  if (parsedUrl.hostname !== expectedHost)
    throw new Error(`Please use a valid ${expectedHost === 'apps.apple.com' ? 'App Store' : 'Google Play'} link`)

  return trimmedUrl
}

async function updateStoreUrls(newIosStoreUrl: string, newAndroidStoreUrl: string) {
  const iosStoreUrl = normalizeStoreUrl(newIosStoreUrl, 'apps.apple.com')
  const androidStoreUrl = normalizeStoreUrl(newAndroidStoreUrl, 'play.google.com')
  const currentIosStoreUrl = appRef.value?.ios_store_url ?? null
  const currentAndroidStoreUrl = appRef.value?.android_store_url ?? null

  if (iosStoreUrl === currentIosStoreUrl && androidStoreUrl === currentAndroidStoreUrl)
    return Promise.resolve()

  const { error } = await capgo
    .from('apps')
    .update({
      ios_store_url: iosStoreUrl,
      android_store_url: androidStoreUrl,
    })
    .eq('app_id', props.appId)

  if (error)
    return Promise.reject(new Error('Unable to update the store link'))

  if (appRef.value) {
    appRef.value.ios_store_url = iosStoreUrl
    appRef.value.android_store_url = androidStoreUrl
  }

  toast.success('Store link updated')
}

async function uploadIconFromSource(iconSourceUrl: string) {
  if (!appRef.value)
    throw new Error('App not loaded')

  let blob: Blob
  if (iconSourceUrl.startsWith('data:')) {
    const decoded = decodeImageDataUrlToBlob(iconSourceUrl)
    if (!decoded)
      throw new Error('Unable to download the store icon')
    blob = decoded
  }
  else {
    if (!isSafeImageFetchUrl(iconSourceUrl))
      throw new Error('Unable to download the store icon')

    const response = await fetch(iconSourceUrl)
    if (!response.ok)
      throw new Error('Unable to download the store icon')

    const headerType = response.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase() ?? ''
    const fetchedBlob = await response.blob()
    const resolvedType = (headerType || fetchedBlob.type).toLowerCase()
    if (!resolvedType.startsWith('image/'))
      throw new Error('Unable to download the store icon')

    blob = fetchedBlob.type ? fetchedBlob : new Blob([fetchedBlob], { type: resolvedType })
  }

  const contentType = blob.type || 'image/png'
  const iconPath = `org/${appRef.value.owner_org.id}/${props.appId}/icon`

  const { error: uploadError } = await capgo.storage
    .from('images')
    .upload(iconPath, blob, {
      contentType,
      upsert: true,
    })

  if (uploadError) {
    console.error(uploadError)
    throw new Error(t('upload-img-error'))
  }

  const { error: updateError } = await capgo
    .from('apps')
    .update({ icon_url: iconPath })
    .eq('app_id', props.appId)

  if (updateError) {
    console.error(updateError)
    throw new Error(t('upload-img-error'))
  }

  appRef.value.icon_url = await createSignedImageUrl(iconPath)
  isAppIconLoading.value = false
}

async function importIconFromStore() {
  if (!canUpdateSettings.value) {
    toast.error(t('no-permission'))
    return
  }

  if (!storeImportUrl.value) {
    toast.error('Add a store link first')
    return
  }

  isImportingStoreIcon.value = true

  try {
    const { data, error } = await invokeCapgoApi('app/store-metadata', {
      method: 'POST',
      body: { url: storeImportUrl.value },
    })

    if (error)
      throw new Error(error.message || 'Unable to import the store icon')

    const iconSource = data?.icon_data_url || data?.icon_url
    if (!iconSource)
      throw new Error('No icon found for this store link')

    await uploadIconFromSource(iconSource)
    toast.success('Store icon imported')
  }
  catch (error) {
    console.error(error)
    toast.error(error instanceof Error ? error.message : 'Unable to import the store icon')
  }
  finally {
    isImportingStoreIcon.value = false
  }
}

async function updateAppName(newName: string) {
  if (newName === (appRef.value?.name ?? '')) {
    return Promise.resolve()
  }
  if (newName.length > 32) {
    toast.error(t('new-name-to-long'))
    return Promise.reject(t('new-name-to-long'))
  }

  const { error } = await capgo.from('apps').update({ name: newName }).eq('app_id', props.appId)
  if (error) {
    toast.error(t('cannot-change-name'))
    console.error(error)
    return
  }

  if (appRef.value)
    appRef.value.name = newName

  toast.success(t('changed-app-name'))
}

async function updateAppRetention(newRetention: number) {
  if (newRetention === appRef.value?.retention) {
    return Promise.resolve()
  }

  if (newRetention < 0) {
    return Promise.reject(t('retention-cannot-be-negative'))
  }

  if (newRetention > 63113904) {
    return Promise.reject(t('retention-to-big'))
  }

  const { error } = await capgo.from('apps').update({ retention: newRetention }).eq('app_id', props.appId)
  if (error) {
    return Promise.reject(t('cannot-change-retention'))
  }
  toast.success(t('changed-app-retention'))
  if (appRef.value)
    appRef.value.retention = newRetention
}

async function updateBuildTimeout(rawTimeoutMinutes: number | string | undefined) {
  const timeoutMinutes = Number(rawTimeoutMinutes)
  if (!Number.isFinite(timeoutMinutes))
    throw t('build-timeout-invalid')

  const normalizedMinutes = Math.trunc(timeoutMinutes)
  if (normalizedMinutes < MIN_BUILD_TIMEOUT_MINUTES || normalizedMinutes > MAX_BUILD_TIMEOUT_MINUTES)
    throw t('build-timeout-invalid')

  const timeoutSeconds = normalizedMinutes * 60
  if (timeoutSeconds === appRef.value?.build_timeout_seconds)
    return

  const { error } = await capgo.from('apps').update({ build_timeout_seconds: timeoutSeconds }).eq('app_id', props.appId)
  if (error)
    throw t('cannot-change-build-timeout')

  toast.success(t('changed-build-timeout'))
  if (appRef.value)
    appRef.value.build_timeout_seconds = timeoutSeconds
}

async function updateExposeMetadata(newExposeMetadata: boolean) {
  if (newExposeMetadata === appRef.value?.expose_metadata) {
    return Promise.resolve()
  }

  const { error } = await capgo.from('apps').update({ expose_metadata: newExposeMetadata }).eq('app_id', props.appId)
  if (error) {
    return Promise.reject(t('cannot-change-expose-metadata'))
  }
  toast.success(t('changed-expose-metadata'))
  if (appRef.value)
    appRef.value.expose_metadata = newExposeMetadata
}

async function updateBundleIncompatibleAlert(next: 'default' | 'all') {
  const current = appRef.value?.bundle_incompatible_alert === 'all' ? 'all' : 'default'
  if (next === current)
    return

  const { error } = await capgo.from('apps').update({ bundle_incompatible_alert: next }).eq('app_id', props.appId)
  if (error)
    throw t('cannot-change-bundle-incompatible-alert')

  toast.success(t('changed-bundle-incompatible-alert'))
  if (appRef.value)
    appRef.value.bundle_incompatible_alert = next
}

async function updateAllowPreview(newAllowPreview: boolean) {
  if (newAllowPreview === appRef.value?.allow_preview) {
    return Promise.resolve()
  }

  const { error } = await capgo.from('apps').update({ allow_preview: newAllowPreview }).eq('app_id', props.appId)
  if (error) {
    return Promise.reject(t('cannot-change-allow-preview'))
  }
  toast.success(t('changed-allow-preview'))
  if (appRef.value)
    appRef.value.allow_preview = newAllowPreview
}

async function updateAllowDeviceCustomId(newAllowDeviceCustomId: boolean) {
  // Defensive: if the backend ever returns null/undefined, treat it as false for
  // comparison so an explicit user toggle will still persist.
  const current = appRef.value?.allow_device_custom_id ?? false
  if (newAllowDeviceCustomId === current) {
    return Promise.resolve()
  }

  const { error } = await capgo.from('apps').update({ allow_device_custom_id: newAllowDeviceCustomId }).eq('app_id', props.appId)
  if (error) {
    return Promise.reject(t('cannot-change-allow-device-custom-id'))
  }
  toast.success(t('changed-allow-device-custom-id'))
  if (appRef.value)
    appRef.value.allow_device_custom_id = newAllowDeviceCustomId
}

async function updateDeviceDataCollection(next: DeviceDataCollection) {
  const { data: freshRow, error: readError } = await capgo
    .from('apps')
    .select('device_data_collection')
    .eq('app_id', props.appId)
    .single()
  if (readError)
    return Promise.reject(t('cannot-change-device-data-collection'))

  const current = parseAppRowDeviceDataCollection(freshRow)
  const merged = { ...current, ...next }
  if (DEVICE_DATA_COLLECTION_KEYS.every(key => current[key] === merged[key]))
    return Promise.resolve()

  const { error } = await capgo.from('apps').update({ device_data_collection: merged }).eq('app_id', props.appId)
  if (error)
    return Promise.reject(t('cannot-change-device-data-collection'))

  toast.success(t('changed-device-data-collection'))
  if (appRef.value)
    Object.assign(appRef.value, { device_data_collection: merged })
}

async function updateServingRegions() {
  const regions = [...servingRegionsInput.value]
  const mode = servingRegionModeInput.value
  const savedRegions = appRef.value?.serving_regions ?? DEFAULT_SERVING_REGIONS
  if (mode === (appRef.value?.serving_region_mode ?? 'route')
    && regions.length === savedRegions.length
    && savedRegions.every(region => regions.includes(region))) {
    return
  }

  const { error } = await capgo.from('apps').update({
    serving_regions: regions,
    serving_region_mode: mode,
  }).eq('app_id', props.appId)
  if (error)
    throw error
  if (appRef.value) {
    appRef.value.serving_regions = regions
    appRef.value.serving_region_mode = mode
  }
}

async function updateBlockProviderInfraRequests(enabled: boolean) {
  const current = appRef.value?.block_provider_infra_requests ?? false
  if (enabled === current)
    return Promise.resolve()

  const { error } = await capgo.from('apps').update({ block_provider_infra_requests: enabled }).eq('app_id', props.appId)
  if (error)
    return Promise.reject(t('cannot-change-block-provider-infra-requests'))

  toast.success(t('changed-block-provider-infra-requests'))
  if (appRef.value)
    appRef.value.block_provider_infra_requests = enabled
}

async function loadChannels() {
  const { data, error } = await capgo
    .from('channels')
    .select('id, name, ios, android, electron, public')
    .eq('app_id', props.appId)

  if (error) {
    console.error('Cannot load channels', error)
    toast.error(t('cannot-load-channels'))
    return
  }

  channels.value = data ?? []
}

const platformOptions = computed<Record<DownloadPlatform, DownloadChannel[]>>(() => ({
  ios: channels.value.filter(channel => channel.ios),
  android: channels.value.filter(channel => channel.android),
  electron: channels.value.filter(channel => channel.electron),
}))
const availableDownloadPlatforms = computed(() => DOWNLOAD_PLATFORMS.filter(platform => platformOptions.value[platform].length > 0))
const combinedOptions = computed(() => {
  const platforms = availableDownloadPlatforms.value
  if (!platforms.length)
    return []
  return channels.value.filter(channel => platforms.every(platform => channel[platform]))
})
const uploadChannelOptions = computed(() => {
  const seen = new Set<string>()
  return channels.value
    .filter((channel) => {
      if (seen.has(channel.name))
        return false
      seen.add(channel.name)
      return true
    })
    .map(channel => ({ id: channel.id, name: channel.name }))
    .sort((a, b) => a.name.localeCompare(b.name))
})

const filteredUploadChannels = computed(() => filterChannels(uploadChannelOptions.value, uploadSearch.value))

const visibleUploadChannels = computed(() => {
  const list = filteredUploadChannels.value
  if (uploadSearch.value.trim())
    return list
  const primary = list.slice(0, 3)
  if (selectedChannel.value) {
    const selected = list.find(channel => channel.name === selectedChannel.value)
    if (selected && !primary.some(channel => channel.name === selected.name))
      return [...primary, selected]
  }
  return primary
})

const uploadHasHidden = computed(() => !uploadSearch.value.trim() && filteredUploadChannels.value.length > 3)

async function setDefaultChannel() {
  if (!canUpdateSettings.value) {
    toast.error(t('no-permission'))
    return
  }

  await loadChannels()

  if (!uploadChannelOptions.value.length) {
    toast.error(t('no-channels-available'))
    return
  }

  uploadSearch.value = ''
  const currentDefault = appRef.value?.default_upload_channel
  if (currentDefault && uploadChannelOptions.value.some(channel => channel.name === currentDefault))
    selectedChannel.value = currentDefault
  else
    selectedChannel.value = uploadChannelOptions.value[0]?.name ?? ''

  dialogStore.openDialog({
    title: t('select-default-upload-channel-header'),
    description: t('select-default-upload-channel'),
    size: 'lg',
    preventAccidentalClose: true,
    buttons: [
      {
        text: t('button-cancel'),
        role: 'cancel',
      },
      {
        text: t('button-confirm'),
        role: 'primary',
        handler: async () => {
          if (!selectedChannel.value) {
            toast.error(t('please-select-channel'))
            return false
          }

          const hasMatchedChannel = uploadChannelOptions.value.some(channel => channel.name === selectedChannel.value)
          if (!hasMatchedChannel) {
            toast.error(t('channel-not-found'))
            return false
          }

          const { error: appError } = await capgo.from('apps')
            .update({ default_upload_channel: selectedChannel.value })
            .eq('app_id', appRef.value?.app_id ?? '')

          if (appError) {
            toast.error(t('cannot-change-default-upload-channel'))
            console.error(appError)
            return false
          }

          if (appRef.value) {
            appRef.value.default_upload_channel = selectedChannel.value
            forceBump.value += 1
          }
          toast.success(t('updated-default-upload-channel'))
          await loadChannels()
          return true
        },
      },
    ],
  })
}

const canSplitDownloadDefaults = computed(() => availableDownloadPlatforms.value.some(platform => platformOptions.value[platform].length > 0))
const hasCombinedOptions = computed(() => combinedOptions.value.length > 0)

function filterChannels(list: Array<{ id: number, name: string }>, search: string) {
  const term = search.trim().toLowerCase()
  if (!term)
    return list
  return list.filter(channel => channel.name.toLowerCase().includes(term))
}

function getDefaultChannel(platform: DownloadPlatform) {
  return channels.value.find(channel => channel.public && channel[platform]) ?? null
}

const defaultChannelByPlatform = computed<Record<DownloadPlatform, DownloadChannel | null>>(() => ({
  ios: getDefaultChannel('ios'),
  android: getDefaultChannel('android'),
  electron: getDefaultChannel('electron'),
}))

const filteredCombinedOptions = computed(() => filterChannels(combinedOptions.value, combinedSearch.value))
const visibleCombinedOptions = computed(() => {
  const filtered = filteredCombinedOptions.value
  if (combinedSearch.value.trim())
    return filtered

  const visible = filtered.slice(0, 3)
  const selected = filtered.find(channel => channel.id === selectedCombinedChannelId.value)
  return selected && !visible.some(channel => channel.id === selected.id)
    ? [...visible, selected]
    : visible
})
const combinedHasHidden = computed(() => !combinedSearch.value.trim() && filteredCombinedOptions.value.length > visibleCombinedOptions.value.length)

function getFilteredPlatformOptions(platform: DownloadPlatform) {
  return filterChannels(platformOptions.value[platform], downloadSearches[platform])
}

function getVisiblePlatformOptions(platform: DownloadPlatform) {
  const filtered = getFilteredPlatformOptions(platform)
  if (downloadSearches[platform].trim())
    return filtered

  const visible = filtered.slice(0, 3)
  const selected = filtered.find(channel => channel.id === selectedDownloadChannelIds.value[platform])
  return selected && !visible.some(channel => channel.id === selected.id)
    ? [...visible, selected]
    : visible
}

function platformHasHidden(platform: DownloadPlatform) {
  return !downloadSearches[platform].trim() && getFilteredPlatformOptions(platform).length > getVisiblePlatformOptions(platform).length
}

const downloadChannelSections = computed(() => availableDownloadPlatforms.value.map(platform => ({
  platform,
  title: t(`default-download-channel-${platform}-only-title`),
  description: t(`default-download-channel-${platform}-only-desc`),
  empty: t(`default-download-channel-${platform}-only-empty`),
})))

function getSelectedDownloadChannelIds() {
  return Object.fromEntries(DOWNLOAD_PLATFORMS.map(platform => [
    platform,
    platformOptions.value[platform].find(channel => channel.id === defaultChannelByPlatform.value[platform]?.id)?.id ?? null,
  ])) as Record<DownloadPlatform, number | null>
}

function resetDownloadSearches() {
  for (const platform of DOWNLOAD_PLATFORMS)
    downloadSearches[platform] = ''
}

const downloadChannelWarning = computed(() => {
  for (const platform of DOWNLOAD_PLATFORMS) {
    const defaults = channels.value.filter(channel => channel.public && channel[platform])
    if (defaults.length > 1)
      return t('default-download-channel-conflict')
  }

  const platforms = availableDownloadPlatforms.value
  for (const sourcePlatform of platforms) {
    const sourceDefault = defaultChannelByPlatform.value[sourcePlatform]
    if (!sourceDefault)
      continue

    for (const targetPlatform of platforms) {
      if (sourcePlatform === targetPlatform)
        continue

      const targetDefault = defaultChannelByPlatform.value[targetPlatform]
      if (targetDefault && sourceDefault.id !== targetDefault.id && sourceDefault[targetPlatform])
        return t('default-download-channel-conflict')
    }
  }

  return ''
})

function joinPlatformLabels(platforms: readonly DownloadPlatform[]) {
  const labels = platforms.map(platform => t(`platform-${platform}`))
  if (labels.length <= 1)
    return labels[0] ?? ''
  if (labels.length === 2)
    return labels.join(' & ')
  return `${labels.slice(0, -1).join(', ')} & ${labels[labels.length - 1]}`
}

const downloadChannelLabel = computed(() => {
  if (!channels.value.length)
    return t('default-download-channel-empty')

  const platforms = availableDownloadPlatforms.value
  const defaults = platforms.map(platform => defaultChannelByPlatform.value[platform])

  if (!defaults.some(Boolean))
    return t('capgo-updates-disabled')

  const firstDefault = defaults[0]
  if (firstDefault && defaults.every(channel => channel?.id === firstDefault.id))
    return `${firstDefault.name} (${joinPlatformLabels(platforms)})`

  return platforms
    .map((platform) => {
      const channel = defaultChannelByPlatform.value[platform]
      const label = t(`platform-${platform}`)
      return `${label}: ${channel ? channel.name : t('not-set')}`
    })
    .join(' • ')
})

async function openDefaultDownloadChannelDialog() {
  if (!canUpdateSettings.value) {
    toast.error(t('no-permission'))
    return
  }

  await loadChannels()

  if (!channels.value.length) {
    toast.error(t('no-channels-available'))
    return
  }

  combinedSearch.value = ''
  resetDownloadSearches()

  const platforms = availableDownloadPlatforms.value
  const defaultChannels = platforms.map(platform => defaultChannelByPlatform.value[platform])
  const firstDefault = defaultChannels[0]
  disableDownloadUpdates.value = !defaultChannels.some(Boolean)
  const sameDefaultChannel = !!firstDefault
    && defaultChannels.every(channel => channel?.id === firstDefault.id)
    && platforms.every(platform => firstDefault[platform])

  if (hasCombinedOptions.value && (!canSplitDownloadDefaults.value || sameDefaultChannel))
    splitDownloadDefaults.value = false
  else if (!hasCombinedOptions.value && canSplitDownloadDefaults.value)
    splitDownloadDefaults.value = true
  else if (defaultChannels.filter(Boolean).some(channel => channel?.id !== firstDefault?.id))
    splitDownloadDefaults.value = true
  else
    splitDownloadDefaults.value = !hasCombinedOptions.value

  const combinedFallback = combinedOptions.value.find(channel => platforms.some(platform => channel.id === defaultChannelByPlatform.value[platform]?.id))
    ?? combinedOptions.value[0]
    ?? null
  selectedCombinedChannelId.value = combinedFallback?.id ?? null

  selectedDownloadChannelIds.value = getSelectedDownloadChannelIds()

  if (!splitDownloadDefaults.value && selectedCombinedChannelId.value == null && combinedFallback)
    selectedCombinedChannelId.value = combinedFallback.id

  dialogStore.openDialog({
    title: t('select-default-download-channel-header'),
    size: 'lg',
    preventAccidentalClose: true,
    buttons: [
      {
        text: t('button-cancel'),
        role: 'cancel',
      },
      {
        text: t('button-confirm'),
        role: 'primary',
        handler: async () => {
          if (disableDownloadUpdates.value) {
            const { error } = await capgo
              .from('channels')
              .update({ public: false })
              .eq('app_id', props.appId)

            if (error) {
              toast.error(t('cannot-change-default-download-channel'))
              console.error(error)
              return false
            }

            channels.value = channels.value.map(channel => ({
              ...channel,
              public: false,
            }))
            await loadChannels()
            forceDownloadBump.value += 1
            toast.success(t('disabled-capgo-updates'))
            return true
          }

          if (!hasCombinedOptions.value && !canSplitDownloadDefaults.value) {
            toast.error(t('no-compatible-download-channel'))
            return false
          }

          const selectedChannels: Record<DownloadPlatform, DownloadChannel | null> = { ios: null, android: null, electron: null }
          const activePlatforms = availableDownloadPlatforms.value

          if (!splitDownloadDefaults.value) {
            if (selectedCombinedChannelId.value == null) {
              toast.error(t('please-select-combined-channel'))
              return false
            }
            const combinedChannel = combinedOptions.value.find(channel => channel.id === selectedCombinedChannelId.value) ?? null
            if (!combinedChannel) {
              toast.error(t('please-select-combined-channel'))
              return false
            }
            for (const platform of activePlatforms)
              selectedChannels[platform] = combinedChannel
          }
          else {
            for (const platform of activePlatforms) {
              const selectedId = selectedDownloadChannelIds.value[platform]

              if (selectedId == null && platformOptions.value[platform].length) {
                toast.error(t(`please-select-channel-${platform}`))
                return false
              }

              const selectedChannel = selectedId == null
                ? null
                : channels.value.find(channel => channel.id === selectedId) ?? null

              if (selectedChannel && !selectedChannel[platform]) {
                toast.error(t(`channel-not-compatible-with-${platform}`))
                return false
              }

              selectedChannels[platform] = selectedChannel
            }
          }

          for (const sourcePlatform of activePlatforms) {
            const sourceChannel = selectedChannels[sourcePlatform]
            if (!sourceChannel)
              continue

            for (const targetPlatform of activePlatforms) {
              if (sourcePlatform === targetPlatform)
                continue

              const targetChannel = selectedChannels[targetPlatform]
              if (sourceChannel[targetPlatform] && targetChannel?.id !== sourceChannel.id) {
                toast.error(t('default-download-channel-conflict'))
                return false
              }
            }
          }

          const idsToEnable = Array.from(new Set(Object.values(selectedChannels).map(channel => channel?.id).filter((id): id is number => typeof id === 'number')))

          if (idsToEnable.length > 0) {
            const { error } = await capgo
              .from('channels')
              .update({ public: true })
              .in('id', idsToEnable)
            if (error) {
              toast.error(t('cannot-change-default-download-channel'))
              console.error(error)
              return false
            }
          }

          for (const platform of DOWNLOAD_PLATFORMS) {
            if (!platformOptions.value[platform].length)
              continue

            const selectedChannel = selectedChannels[platform]
            let platformUpdate = capgo
              .from('channels')
              .update({ public: false })
              .eq('app_id', props.appId)
              .eq(platform, true)

            if (selectedChannel)
              platformUpdate = platformUpdate.neq('id', selectedChannel.id)

            const { error } = await platformUpdate
            if (error) {
              toast.error(t('cannot-change-default-download-channel'))
              console.error(error)
              return false
            }
          }

          const { error: hiddenError } = await capgo
            .from('channels')
            .update({ public: false })
            .eq('app_id', props.appId)
            .eq('ios', false)
            .eq('android', false)
            .eq('electron', false)

          if (hiddenError) {
            toast.error(t('cannot-change-default-download-channel'))
            console.error(hiddenError)
            return false
          }

          const newPublicIds = new Set(idsToEnable)
          channels.value = channels.value.map(channel => ({
            ...channel,
            public: newPublicIds.has(channel.id),
          }))

          await loadChannels()
          forceDownloadBump.value += 1
          toast.success(t('updated-default-download-channel'))
          return true
        },
      },
    ],
  })
}

function setUnifiedDownloadMode(unified: boolean) {
  if (unified) {
    if (!hasCombinedOptions.value) {
      toast.error(t('default-download-channel-no-unified'))
      return
    }
    splitDownloadDefaults.value = false
    const fallback = combinedOptions.value.find(channel => channel.id === selectedCombinedChannelId.value)
      ?? combinedOptions.value.find(channel => availableDownloadPlatforms.value.some(platform => channel.id === defaultChannelByPlatform.value[platform]?.id))
      ?? combinedOptions.value[0]
    selectedCombinedChannelId.value = fallback?.id ?? null
  }
  else {
    if (!canSplitDownloadDefaults.value) {
      toast.error(t('default-download-channel-split-unavailable'))
      return
    }
    splitDownloadDefaults.value = true
    selectedDownloadChannelIds.value = getSelectedDownloadChannelIds()
  }
}

async function editPhoto() {
  if (!canUpdateSettings.value) {
    toast.error(t('no-permission'))
    return
  }

  dialogStore.openDialog({
    title: t('what-to-do-with-photo'),
    description: `${t('what-to-do-with-photo-dec')}`,
    size: 'sm',
    preventAccidentalClose: true,
    buttons: [
      {
        text: t('button-cancel'),
        role: 'cancel',
      },
      {
        text: t('change'),
        role: 'primary',
        id: 'verify',
        handler: async () => {
          const rawPhotos = await Camera.pickImages({
            limit: 1,
            quality: 100,
          }).catch(err => console.log(err))

          if (!rawPhotos || rawPhotos.photos.length === 0) {
            toast.error(t('canceled-photo-selection'))
            return false
          }

          const photos = rawPhotos.photos

          const blob = await fetch(photos[0].webPath).then(async r => await r.arrayBuffer())
          const mimeType = mime.getType(photos[0].format)

          if (!mimeType) {
            toast.error(t('unknown-mime'))
            console.error(`Unknown mime type for ${photos[0].format}`)
            return false
          }

          const iconPath = `org/${appRef.value?.owner_org.id}/${props.appId}/icon`
          const { error } = await capgo.storage
            .from('images')
            .upload(iconPath, blob, {
              contentType: mimeType,
              upsert: true,
            })

          if (error) {
            toast.error(t('upload-img-error'))
            console.error(`Cannot upload picture: ${JSON.stringify(error)}`)
            return false
          }

          const { error: appUpdateErr } = await capgo.from('apps')
            .update({ icon_url: iconPath })
            .eq('app_id', props.appId)

          if (appUpdateErr) {
            toast.error(t('upload-img-error'))
            console.error(`Cannot upload picture (appUpdateErr): ${appUpdateErr}`)
            return false
          }

          if (appRef.value) {
            const refreshIcon = () => createSignedImageUrl(iconPath, { forceRefresh: true }).catch(() => '')
            let signedIconUrl = await refreshIcon()
            if (!signedIconUrl)
              signedIconUrl = await refreshIcon()
            if (signedIconUrl) {
              // Tokens issued in the same second can produce identical image URLs.
              const preview = new URL(signedIconUrl)
              preview.searchParams.set('v', String(Date.now()))
              appRef.value.icon_url = preview.href
            }
            isAppIconLoading.value = false
          }

          toast.success(t('picture-uploaded'))
        },
      },
      {
        text: t('delete'),
        id: 'verify',
        role: 'danger',
        handler: async () => {
          if (!appRef.value?.icon_url) {
            toast.error(t('no-app-icon'))
            return false
          }

          const { error } = await capgo
            .storage
            .from(`images`)
            .remove([`org/${appRef.value?.owner_org.id}/${props.appId}/icon`])

          if (error) {
            console.error('Cannot remove app logo', error)
            toast.error(t('picture-delete-fail'))
            return false
          }

          const { error: setAppError } = await capgo.from('apps')
            .update({ icon_url: '' })
            .eq('app_id', props.appId)

          if (setAppError) {
            console.error('Cannot remove app logo (set app)', error)
            toast.error(t('picture-delete-fail'))
            return false
          }

          toast.success(t('app-logo-deleted'))
          appRef.value.icon_url = ''
        },
      },
    ],
  })
}

function confirmTransferAppOwnership(org: Organization) {
  // Step 3: Final confirmation with app ID input
  transferAppIdInput.value = ''

  dialogStore.openDialog({
    title: t('confirm-transfer'),
    description: `${t('app-will-be-transferred').replace('$ORG_ID', org.name).replace('$APP_ID', props.appId)}`,
    size: 'xl',
    preventAccidentalClose: true,
    buttons: [
      {
        text: t('button-cancel'),
        role: 'cancel',
      },
      {
        text: t('transfer'),
        role: 'danger',
        handler: async () => {
          if (transferAppIdInput.value.trim() !== props.appId) {
            toast.error(t('incorrect-app-id'))
            return false
          }
          await settleSimulators()
          const { error } = await capgo.rpc('transfer_app', {
            p_app_id: props.appId,
            p_new_org_id: org.gid,
          })
          if (error) {
            toast.error(t('cannot-transfer-app'))
            console.error(error)
            return false
          }
          clearAppsPageCache()
          toast.success(t('app-transferred'))
          setTimeout(() => {
            router.push('/apps')
          }, 2500)
        },
      },
    ],
  })
}

async function transferAppOwnership() {
  const transferHistory: { transferred_at: string }[] = ((appRef.value as any)?.transfer_history as any) ?? []
  const lastTransfer = transferHistory.length > 0
    ? transferHistory.sort((a, b) =>
      new Date(b.transferred_at).getTime() - new Date(a.transferred_at).getTime(),
    )[0]
    : null
  if (lastTransfer && new Date(lastTransfer.transferred_at).getTime() + 32 * 24 * 60 * 60 * 1000 > Date.now()) {
    toast.error(t('transfer-app-ownership-too-soon'))
    return
  }

  // Check if user has permission to transfer this app
  const canTransfer = await checkPermissions('app.transfer', { appId: props.appId })
  if (!canTransfer) {
    toast.error(t('no-permission'))
    return
  }

  // Step 1: Initial confirmation
  dialogStore.openDialog({
    title: t('transfer-app-ownership'),
    description: t('transfer-app-ownership-requirements'),
    size: 'xl',
    buttons: [
      {
        text: t('button-cancel'),
        role: 'cancel',
      },
      {
        text: t('ok'),
        role: 'danger',
      },
    ],
  })
  if (await dialogStore.onDialogDismiss())
    return

  // Step 2: Organization selection - filter orgs where user has transfer permission
  const candidateOrgs = organizationStore.organizations
    .filter(org => org.gid !== appRef.value?.owner_org.id)
  const canTransferTo = await checkPermissionsBatch(candidateOrgs.map(org => ({
    permissions: 'app.transfer' as const,
    scope: { orgId: org.gid },
  })))
  const destinationOrgs = candidateOrgs.filter((_org, idx) => canTransferTo[idx])

  if (destinationOrgs.length === 0) {
    toast.error(t('no-super-admin-organizations'))
    return
  }

  dialogStore.openDialog({
    title: t('select-destination-organization'),
    description: t('select-organization-to-transfer'),
    size: 'xl',
    preventAccidentalClose: true,
    buttons: [
      ...destinationOrgs.map(org => ({
        text: org.name,
        role: 'secondary' as const,
        preventClose: true,
        handler: () => {
          confirmTransferAppOwnership(org)
        },
      })),
      {
        text: t('button-cancel'),
        role: 'cancel',
      },
    ],
  })
}
</script>

<template>
  <div class="h-full pb-8 md:pb-0 max-h-fit grow">
    <form id="update-app" novalidate @submit.prevent="onSubmit">
      <!-- Panel body -->
      <div class="px-4 py-4 space-y-6 sm:px-0 md:py-0">
        <PageHeader
          :title="t('app-info')"
          :help="t('app-info-desc')"
          docs-url="https://capgo.app/docs/webapp/settings/"
        />
        <!-- Picture -->
        <section>
          <div class="flex items-center">
            <div class="mr-4">
              <img
                v-if="appRef?.icon_url" class="object-cover w-20 h-20 d-mask d-mask-squircle" :src="appRef?.icon_url"
                width="80" height="80" alt="User upload"
              >
              <div
                v-else-if="isAppIconLoading"
                class="flex items-center justify-center w-20 h-20 bg-gray-700 d-mask d-mask-squircle"
                :aria-label="t('loading')"
              >
                <span class="w-8 h-8 rounded-full border-2 border-blue-400 border-t-transparent animate-spin" />
                <span class="sr-only">{{ t('loading') }}</span>
              </div>
              <div v-else class="p-6 text-xl bg-gray-700 d-mask d-mask-squircle">
                <span class="font-medium text-gray-300">
                  {{ acronym }}
                </span>
              </div>
            </div>
            <button id="change-org-pic" type="button" class="d-btn d-btn-outline" @click="editPhoto">
              {{ t('change') }}
            </button>
          </div>
        </section>

        <AppSetupGuides v-if="!isFirstLoading && appRef" :key="appId" :app-id="appId" />

        <!-- Personal Info -->
        <section v-if="!isFirstLoading && !isLoading">
          <div class="mt-5 space-y-4 sm:flex sm:items-center sm:space-y-0 sm:space-x-4">
            <div class="sm:w-1/2">
              <FormField
                type="text"
                name="app_id"
                :prefix-icon="IconName"
                :model-value="appRef?.app_id ?? ''"
                :label="t('app-id')"
                :disabled="true"
              />
              <FormField
                v-model="appNameInput"
                type="text"
                name="app_name"
                :prefix-icon="IconName"
                :label="t('app-name')"
              />
              <FormField
                v-model="iosStoreUrlInput"
                type="url"
                name="ios_store_url"
                label="App Store link"
                placeholder="https://apps.apple.com/..."
              />
              <FormField
                v-model="androidStoreUrlInput"
                type="url"
                name="android_store_url"
                label="Google Play link"
                placeholder="https://play.google.com/store/apps/details?id=..."
              />
              <div v-if="shouldShowStoreIconImport" class="mb-3 rounded-xl border border-slate-200 bg-white p-4 shadow-xs dark:border-white/10 dark:bg-slate-800/60">
                <div class="text-sm font-medium text-slate-800 dark:text-slate-100">
                  Import the app icon from the store
                </div>
                <p class="mt-1 text-sm text-slate-600 dark:text-slate-300">
                  Your app does not have an icon yet. We can fetch it from one of the store links above.
                </p>
                <button
                  type="button"
                  class="d-btn d-btn-outline mt-3"
                  :disabled="isImportingStoreIcon"
                  @click="importIconFromStore"
                >
                  {{ isImportingStoreIcon ? 'Importing...' : 'Import icon' }}
                </button>
              </div>
              <div v-else-if="!appRef?.icon_url" class="mb-3 rounded-xl border border-dashed border-slate-300 bg-white/70 p-4 text-sm text-slate-600 dark:border-white/15 dark:bg-slate-800/40 dark:text-slate-300">
                Add an App Store or Google Play link to auto-import the app icon if you do not want to upload one manually.
              </div>
              <div
                :key="forceBump"
                class="flex flex-row cursor-pointer"
                role="button"
                tabindex="0"
                @click="setDefaultChannel"
                @keydown.enter.prevent="setDefaultChannel"
                @keydown.space.prevent="setDefaultChannel"
              >
                <FormField
                  type="text"
                  name="default_upload_channel"
                  outer-class="flex-1 min-w-0"
                  input-class="cursor-pointer w-full truncate"
                  readonly
                  :prefix-icon="ArrowUpTray"
                  :model-value="appRef?.default_upload_channel ?? t('not-set')"
                  :label="t('default-upload-channel')"
                >
                  <template #suffix>
                    <button type="button" class="w-6 h-6 ml-auto mr-1" :aria-label="t('default-upload-channel')" @click.stop="setDefaultChannel">
                      <Pencil width="24px" height="24px" aria-hidden="true" />
                    </button>
                  </template>
                </FormField>
              </div>
              <div class="mb-4">
                <label for="bundle-incompatible-alert" class="inline-flex mb-1 text-sm font-bold text-neutral-700 dark:text-neutral-300">{{ t('bundle-incompatible-alert') }}</label>
                <div class="flex items-center w-full px-3 py-2 text-base border border-neutral-400 rounded-lg shadow bg-white dark:bg-transparent dark:border-neutral-500 focus-within:ring-1 focus-within:ring-blue-500 focus-within:border-blue-500">
                  <IconGearSix class="mr-2 -ml-1 w-[1em] h-[1em] shrink-0 text-neutral-600 dark:text-neutral-300" aria-hidden="true" />
                  <select
                    id="bundle-incompatible-alert"
                    v-model="bundleIncompatibleAlertInput"
                    name="bundle_incompatible_alert"
                    class="w-full min-w-0 p-0 text-base bg-transparent border-none outline-hidden focus:ring-0 text-neutral-700 dark:text-neutral-300"
                  >
                    <option value="default">
                      {{ t('bundle-incompatible-alert-default') }}
                    </option>
                    <option value="all">
                      {{ t('bundle-incompatible-alert-all') }}
                    </option>
                  </select>
                </div>
                <p class="mt-1 text-xs text-neutral-600 dark:text-neutral-400">
                  {{ t('bundle-incompatible-alert-help') }}
                </p>
              </div>
              <div
                :key="`download-${forceDownloadBump}`"
                class="flex flex-row mt-3 cursor-pointer"
                role="button"
                tabindex="0"
                @click="openDefaultDownloadChannelDialog"
                @keydown.enter.prevent="openDefaultDownloadChannelDialog"
                @keydown.space.prevent="openDefaultDownloadChannelDialog"
              >
                <FormField
                  type="text"
                  name="default_download_channel"
                  outer-class="flex-1 min-w-0"
                  input-class="cursor-pointer w-full truncate"
                  readonly
                  :prefix-icon="ArrowDownTray"
                  :model-value="downloadChannelLabel"
                  :label="t('default-download-channel')"
                  :help="t('default-download-channel-help')"
                >
                  <template #suffix>
                    <button type="button" class="w-6 h-6 ml-auto mr-1" :aria-label="t('default-download-channel')" @click.stop="openDefaultDownloadChannelDialog">
                      <Pencil width="24px" height="24px" aria-hidden="true" />
                    </button>
                  </template>
                </FormField>
              </div>
              <p
                v-if="downloadChannelWarning"
                class="-mt-3 mb-4 text-xs font-medium text-amber-600 dark:text-amber-400"
              >
                {{ downloadChannelWarning }}
              </p>
              <!-- Bundle Retention Setting -->
              <div class="mb-4">
                <label for="app-retention-preset" class="inline-flex mb-1 text-sm font-bold text-neutral-700 dark:text-neutral-300">{{ t('retention-label') }}</label>
                <div class="flex items-center w-full px-3 py-2 text-base border border-neutral-400 rounded-lg shadow bg-white dark:bg-transparent dark:border-neutral-500 focus-within:ring-1 focus-within:ring-blue-500 focus-within:border-blue-500">
                  <IconGearSix class="mr-2 -ml-1 w-[1em] h-[1em] shrink-0 text-neutral-600 dark:text-neutral-300" aria-hidden="true" />
                  <select
                    id="app-retention-preset"
                    v-model="selectedRetentionPreset"
                    name="retention_preset"
                    class="w-full min-w-0 p-0 text-base bg-transparent border-none outline-hidden focus:ring-0 text-neutral-700 dark:text-neutral-300"
                  >
                    <option v-for="option in retentionOptions" :key="option.value" :value="option.value">
                      {{ option.label }}
                    </option>
                  </select>
                </div>
              </div>
              <div v-if="isCustomRetention">
                <FormField
                  :model-value="customRetentionValue"
                  type="number"
                  name="custom_retention"
                  :prefix-icon="IconGearSix"
                  :label="t('retention-custom-value')"
                  :help="t('retention-custom-help')"
                  :min="0"
                  :max="63113903"
                  @update:model-value="setCustomRetentionValue"
                />
              </div>
              <p v-if="effectiveRetentionValue === 0" class="text-xs font-medium text-amber-600 dark:text-amber-400">
                {{ t('retention-immediate-warning') }}
              </p>
              <p v-if="effectiveRetentionValue >= 63113904" class="text-xs font-medium text-blue-600 dark:text-blue-400">
                {{ t('retention-never-info') }}
              </p>
              <FormField
                v-model="buildTimeoutMinutesInput"
                type="number"
                name="build_timeout_minutes"
                :prefix-icon="IconGearSix"
                :label="t('build-timeout-label')"
                :help="t('build-timeout-help')"
                :min="MIN_BUILD_TIMEOUT_MINUTES"
                :max="MAX_BUILD_TIMEOUT_MINUTES"
              />
              <FormCheckbox
                v-model="exposeMetadataInput"
                name="expose_metadata"
                :label="t('expose-metadata')"
                :help="t('expose-metadata-help')"
              />
              <FormCheckbox
                v-model="allowPreviewInput"
                name="allow_preview"
                :label="t('allow-preview')"
                :help="t('allow-preview-help')"
              />
              <FormCheckbox
                v-model="allowDeviceCustomIdInput"
                name="allow_device_custom_id"
                :label="t('allow-device-custom-id')"
                :help="t('allow-device-custom-id-help')"
              />
              <FormCheckbox
                v-model="blockProviderInfraRequestsInput"
                name="block_provider_infra_requests"
                :label="t('block-provider-infra-requests')"
                :help="t('block-provider-infra-requests-help')"
              />
              <AppServingRegions
                v-model:regions="servingRegionsInput"
                v-model:mode="servingRegionModeInput"
                :disabled="!canUpdateSettings"
                :app-id="props.appId"
                :saved-regions="appRef?.serving_regions ?? DEFAULT_SERVING_REGIONS"
                :saved-mode="appRef?.serving_region_mode ?? 'route'"
              />
              <details
                id="device-data-collection"
                class="pt-2 group"
                data-test="device-data-collection"
                :open="deviceDataCollectionOpen"
                @toggle="deviceDataCollectionOpen = ($event.target as HTMLDetailsElement).open"
              >
                <summary class="flex items-center justify-between gap-3 py-2 list-none cursor-pointer select-none [&::-webkit-details-marker]:hidden">
                  <span>
                    <span class="block text-sm font-medium text-slate-800 dark:text-slate-100">
                      {{ t('device-data-collection') }}
                    </span>
                    <span class="block text-sm text-neutral-600 dark:text-neutral-400" data-test="device-data-collection-summary">
                      {{ deviceDataCollectedCount === DEVICE_DATA_COLLECTION_KEYS.length
                        ? t('device-data-collection-summary-all')
                        : t('device-data-collection-summary-custom', { count: deviceDataCollectedCount, total: DEVICE_DATA_COLLECTION_KEYS.length }) }}
                    </span>
                  </span>
                  <span class="text-sm font-medium text-sky-600 dark:text-sky-400 shrink-0">
                    <span class="group-open:hidden">{{ t('device-data-collection-customize') }}</span>
                    <span class="hidden group-open:inline">{{ t('device-data-collection-hide') }}</span>
                  </span>
                </summary>
                <p class="mt-2 mb-3 text-sm text-neutral-700 dark:text-neutral-300">
                  {{ t('device-data-collection-help') }}
                </p>
                <FormCheckbox
                  id="collect-country"
                  v-model="collectInputs.country"
                  name="collect_country"
                  :label="t('collect-country')"
                  :help="t('collect-country-help')"
                />
                <FormCheckbox
                  id="collect-platform"
                  v-model="collectInputs.platform"
                  name="collect_platform"
                  :label="t('collect-platform')"
                  :help="t('collect-platform-help')"
                />
                <FormCheckbox
                  id="collect-os-version"
                  v-model="collectInputs.os_version"
                  name="collect_os_version"
                  :label="t('collect-os-version')"
                  :help="t('collect-os-version-help')"
                />
                <FormCheckbox
                  id="collect-plugin-version"
                  v-model="collectInputs.plugin_version"
                  name="collect_plugin_version"
                  :label="t('collect-plugin-version')"
                  :help="t('collect-plugin-version-help')"
                />
                <FormCheckbox
                  id="collect-version-build"
                  v-model="collectInputs.version_build"
                  name="collect_version_build"
                  :label="t('collect-version-build')"
                  :help="t('collect-version-build-help')"
                />
                <FormCheckbox
                  id="collect-is-emulator"
                  v-model="collectInputs.is_emulator"
                  name="collect_is_emulator"
                  :label="t('collect-is-emulator')"
                  :help="t('collect-is-emulator-help')"
                />
                <FormCheckbox
                  id="collect-is-prod"
                  v-model="collectInputs.is_prod"
                  name="collect_is_prod"
                  :label="t('collect-is-prod')"
                  :help="t('collect-is-prod-help')"
                />
                <FormCheckbox
                  id="collect-install-source"
                  v-model="collectInputs.install_source"
                  name="collect_install_source"
                  :label="t('collect-install-source')"
                  :help="t('collect-install-source-help')"
                />
              </details>
              <div class="flex flex-col mb-4">
                <p class="block mb-1 text-sm text-neutral-700 dark:text-neutral-300">
                  {{ t('change-app-organisation-owner') }}
                </p>
                <div>
                  <button
                    type="button"
                    class="d-btn d-btn-outline"
                    @click="transferAppOwnership"
                  >
                    <IconTransfer class="w-4 h-4 mr-2" aria-hidden="true" />
                    {{ t('transfer-app-ownership') }}
                  </button>
                </div>
              </div>
            </div>
          </div>
        </section>
      </div>
      <footer class="px-4 pt-6 sm:px-0">
        <button type="submit" class="d-btn d-btn-primary min-w-20" :disabled="isLoading || isDeletingApp || !canUpdateSettings">
          <Spinner v-if="isLoading" size="w-4 h-4" color="fill-gray-100 text-gray-200 dark:text-gray-600" />
          <span v-else>{{ t('save') }}</span>
        </button>
      </footer>
    </form>

    <!-- Danger zone -->
    <section
      v-if="canDeleteApp"
      data-test="app-danger-zone"
      class="mt-8 bg-white border border-red-300 shadow-sm md:rounded-xl dark:bg-slate-800/60 dark:border-red-500/40"
      aria-labelledby="app-danger-zone-title"
    >
      <header class="px-6 pt-5 pb-4 border-b border-red-200 dark:border-red-500/30">
        <h3 id="app-danger-zone-title" class="text-lg font-semibold text-red-600 dark:text-red-400">
          {{ t('danger-zone') }}
        </h3>
        <p class="mt-1 text-sm text-slate-600 dark:text-slate-400">
          {{ t('danger-zone-description') }}
        </p>
      </header>
      <div class="flex flex-col gap-4 px-6 py-5 md:flex-row md:items-center md:justify-between">
        <div class="min-w-0">
          <p class="font-medium text-slate-800 dark:text-white">
            {{ t('delete-app') }}
          </p>
          <p class="mt-1 text-sm text-slate-600 dark:text-slate-400">
            {{ t('delete-app-danger-description') }}
          </p>
        </div>
        <button type="button" class="d-btn d-btn-error shrink-0" :disabled="isLoading" @click="openDeleteAppDialog()">
          {{ t('delete-app') }}
        </button>
      </div>
    </section>

    <Teleport v-if="dialogStore.showDialog && dialogStore.dialogOptions?.id === APP_DELETE_DIALOG_ID && appRef" defer to="#dialog-v2-content">
      <AppDeleteDialogContent
        :stage="deleteDialogStage"
        :app-name="appRef.name || appRef.app_id"
        :app-id="appRef.app_id"
        :app-icon="appRef.icon_url"
        :app-acronym="acronym"
        :organization-name="appRef.owner_org.name"
        :created-at="appRef.created_at"
        :reason="deletionReason"
        :detail="deletionDetail"
        :note="deletionNote"
        :confirmation="deletionConfirmation"
        :deleting="isDeletingApp"
        @update:reason="deletionReason = $event"
        @update:detail="deletionDetail = $event"
        @update:note="deletionNote = $event"
        @update:confirmation="deletionConfirmation = $event"
        @cancel="cancelDeleteApp"
        @continue="continueDeleteApp"
        @back="backToDeleteFeedback"
        @confirm="deleteApp"
      />
    </Teleport>

    <!-- Teleport for Transfer App ID Input -->
    <Teleport v-if="dialogStore.showDialog && dialogStore.dialogOptions?.title === t('confirm-transfer')" defer to="#dialog-v2-content">
      <div class="w-full">
        <label for="transfer-app-id-input" class="sr-only">{{ t('type-app-id-to-confirm') }}</label>
        <input
          id="transfer-app-id-input"
          v-model="transferAppIdInput"
          type="text"
          :placeholder="t('type-app-id-to-confirm')"
          :aria-label="t('type-app-id-to-confirm')"
          class="w-full p-3 border border-gray-300 rounded-lg dark:text-white dark:bg-gray-800 dark:border-gray-600"
        >
      </div>
    </Teleport>

    <!-- Teleport for Default Upload Channel Selection -->
    <Teleport v-if="dialogStore.showDialog && dialogStore.dialogOptions?.title === t('select-default-upload-channel-header')" defer to="#dialog-v2-content">
      <div class="w-full space-y-3">
        <template v-if="uploadChannelOptions.length">
          <label for="upload-channel-search" class="sr-only">{{ t('default-upload-channel-search-placeholder') }}</label>
          <input
            id="upload-channel-search"
            v-model="uploadSearch"
            type="text"
            :placeholder="t('default-upload-channel-search-placeholder')"
            :aria-label="t('default-upload-channel-search-placeholder')"
            class="w-full px-3 py-2 text-sm bg-white border rounded-lg focus:border-blue-500 focus:ring-2 border-slate-200 text-slate-700 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100 focus:outline-hidden focus:ring-blue-500/20"
          >
          <div v-if="visibleUploadChannels.length" class="space-y-2">
            <label
              v-for="channel in visibleUploadChannels"
              :key="`upload-${channel.name}`"
              :for="`upload-channel-${channel.name}`"
              class="flex items-center gap-3 p-3 transition border rounded-lg hover:border-blue-400 border-slate-200 dark:border-slate-700 dark:hover:border-blue-500"
            >
              <input
                :id="`upload-channel-${channel.name}`"
                v-model="selectedChannel"
                type="radio"
                :value="channel.name"
                class="d-radio d-radio-primary"
              >
              <span class="text-sm font-medium">{{ channel.name }}</span>
            </label>
          </div>
          <div v-else class="px-3 py-6 text-sm text-center border border-dashed rounded-lg border-slate-200 text-slate-500 dark:border-slate-700 dark:text-slate-300">
            {{ t('default-upload-channel-no-results') }}
          </div>
          <p v-if="uploadHasHidden" class="text-xs text-slate-500 dark:text-slate-300">
            {{ t('default-upload-channel-more') }}
          </p>
        </template>
        <div v-else class="py-4 text-center text-gray-500 dark:text-gray-400">
          {{ t('no-channels-available') }}
        </div>
      </div>
    </Teleport>

    <!-- Teleport for Default Download Channel Selection -->
    <Teleport v-if="dialogStore.showDialog && dialogStore.dialogOptions?.title === t('select-default-download-channel-header')" defer to="#dialog-v2-content">
      <div class="w-full space-y-6">
        <a
          class="inline-flex items-center text-sm font-medium text-blue-600 underline transition dark:text-blue-400 hover:text-blue-700 dark:hover:text-blue-300"
          href="https://capgo.app/docs/live-updates/channels/"
          target="_blank"
          rel="noopener noreferrer"
        >
          {{ t('default-download-channel-doc-link') }}
        </a>
        <p class="text-sm text-slate-500 dark:text-slate-300">
          {{ t('default-download-channel-dialog-info') }}
        </p>

        <div class="p-4 space-y-2 border rounded-lg border-slate-200 dark:border-slate-700">
          <div class="flex items-start justify-between gap-4">
            <div>
              <h3 class="text-sm font-semibold text-slate-800 dark:text-slate-100">
                {{ t('disable-capgo-updates') }}
              </h3>
              <p class="text-xs text-slate-500 dark:text-slate-300">
                {{ t('disable-capgo-updates-desc') }}
              </p>
            </div>
            <Toggle
              class="shrink-0"
              :value="disableDownloadUpdates"
              @update:value="disableDownloadUpdates = $event"
            />
          </div>
        </div>

        <template v-if="!disableDownloadUpdates">
          <div v-if="hasCombinedOptions" class="p-4 space-y-4 border rounded-lg border-slate-200 dark:border-slate-700">
            <div class="flex flex-col gap-3 sm:flex-row sm:justify-between sm:items-start">
              <div>
                <h3 class="text-sm font-semibold text-slate-800 dark:text-slate-100">
                  {{ t('default-download-channel-use-unified') }}
                </h3>
                <p class="text-xs text-slate-500 dark:text-slate-300">
                  {{ t('default-download-channel-use-unified-desc') }}
                </p>
              </div>
              <div class="flex items-center gap-2">
                <Toggle
                  :value="!splitDownloadDefaults"
                  @update:value="setUnifiedDownloadMode"
                />
              </div>
            </div>

            <div v-if="!splitDownloadDefaults" class="space-y-3">
              <p class="text-xs text-slate-500 dark:text-slate-300">
                {{ t('default-download-channel-unified-hint') }}
              </p>
              <label for="combined-channel-search" class="sr-only">{{ t('default-download-channel-search-placeholder') }}</label>
              <input
                id="combined-channel-search"
                v-model="combinedSearch"
                type="text"
                :placeholder="t('default-download-channel-search-placeholder')"
                :aria-label="t('default-download-channel-search-placeholder')"
                class="w-full px-3 py-2 text-sm bg-white border rounded-lg focus:border-blue-500 focus:ring-2 border-slate-200 text-slate-700 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100 focus:outline-hidden focus:ring-blue-500/20"
              >
              <div v-if="visibleCombinedOptions.length" class="space-y-2">
                <label
                  v-for="channel in visibleCombinedOptions"
                  :key="`combined-${channel.id}`"
                  :for="`combined-channel-${channel.id}`"
                  class="flex items-start gap-3 p-3 transition border rounded-lg hover:border-blue-400 border-slate-200 dark:border-slate-700 dark:hover:border-blue-500"
                >
                  <input
                    :id="`combined-channel-${channel.id}`"
                    v-model="selectedCombinedChannelId"
                    type="radio"
                    :value="channel.id"
                    class="mt-1 d-radio d-radio-primary"
                  >
                  <div class="flex flex-col">
                    <span class="text-sm font-medium">{{ channel.name }}</span>
                  </div>
                </label>
              </div>
              <div v-else class="px-3 py-6 text-sm text-center border border-dashed rounded-lg border-slate-200 text-slate-500 dark:border-slate-700 dark:text-slate-300">
                {{ combinedSearch.trim() ? t('default-download-channel-no-results') : t('default-download-channel-no-unified') }}
              </div>
              <p v-if="combinedHasHidden" class="text-xs text-slate-500 dark:text-slate-300">
                {{ t('default-download-channel-more') }}
              </p>
            </div>
          </div>

          <div v-if="splitDownloadDefaults" class="space-y-6">
            <div
              v-for="section in downloadChannelSections"
              :key="`download-${section.platform}`"
              class="space-y-3"
            >
              <h3 class="text-sm font-semibold text-slate-800 dark:text-slate-100">
                {{ section.title }}
              </h3>
              <p class="text-xs text-slate-500 dark:text-slate-300">
                {{ section.description }}
              </p>
              <input
                v-if="platformOptions[section.platform].length"
                v-model="downloadSearches[section.platform]"
                type="text"
                :name="`download-search-${section.platform}`"
                :aria-label="section.title"
                :placeholder="t('default-download-channel-search-placeholder')"
                class="w-full px-3 py-2 text-sm bg-white border rounded-lg focus:border-blue-500 focus:ring-2 border-slate-200 text-slate-700 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100 focus:outline-hidden focus:ring-blue-500/20"
              >
              <div v-if="getVisiblePlatformOptions(section.platform).length" class="space-y-2">
                <label
                  v-for="channel in getVisiblePlatformOptions(section.platform)"
                  :key="`${section.platform}-${channel.id}`"
                  :for="`${section.platform}-channel-${channel.id}`"
                  class="flex items-start gap-3 p-3 transition border rounded-lg hover:border-blue-400 border-slate-200 dark:border-slate-700 dark:hover:border-blue-500"
                >
                  <input
                    :id="`${section.platform}-channel-${channel.id}`"
                    v-model="selectedDownloadChannelIds[section.platform]"
                    type="radio"
                    :value="channel.id"
                    class="mt-1 d-radio d-radio-primary"
                  >
                  <div class="flex flex-col">
                    <span class="text-sm font-medium">{{ channel.name }}</span>
                  </div>
                </label>
              </div>
              <div v-else class="px-3 py-6 text-sm text-center border border-dashed rounded-lg border-slate-200 text-slate-500 dark:border-slate-700 dark:text-slate-300">
                {{ downloadSearches[section.platform].trim() ? t('default-download-channel-no-results') : section.empty }}
              </div>
              <p v-if="platformHasHidden(section.platform)" class="text-xs text-slate-500 dark:text-slate-300">
                {{ t('default-download-channel-more') }}
              </p>
            </div>
          </div>

          <div v-if="!hasCombinedOptions && !canSplitDownloadDefaults" class="px-3 py-6 text-sm text-center border border-dashed rounded-lg border-slate-200 text-slate-500 dark:border-slate-700 dark:text-slate-300">
            {{ t('no-compatible-download-channel') }}
          </div>
        </template>
      </div>
    </Teleport>
  </div>
</template>
