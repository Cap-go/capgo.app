<script setup lang="ts">
import type { ChannelChangeCompatibility, ChannelChangeResult } from '~/composables/useChannelChangeConfirm'
import type { BundlePickerRow } from '~/services/bundleColumns'
import type { Database } from '~/types/database.types'
import type { ConfirmedRollout } from '~/utils/channelRolloutConfirmFlows'
import { greaterOrEqual, parse } from '@std/semver'
import { computedAsync, onClickOutside } from '@vueuse/core'
import { computed, nextTick, ref, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { useRoute, useRouter } from 'vue-router'
import { toast } from 'vue-sonner'
import EmptyState from '~/components/EmptyState.vue'
import FormField from '~/components/forms/FormField.vue'
import PageHeader from '~/components/PageHeader.vue'
import { confirmChannelChange } from '~/composables/useChannelChangeConfirm'
import { useChannelRecord } from '~/composables/useChannelRecord'
import IconAlertCircle from '~/icons/alert-circle.svg?component'
import IconWarning from '~/icons/alert-triangle.svg?component'
import IconArrowRight from '~/icons/arrow-right.svg?component'
import IconDown from '~/icons/chevron-down.svg?component'
import IconCopy from '~/icons/clipboard-check.svg?component'
import IconCode from '~/icons/code.svg?component'
import IconExternalLink from '~/icons/external-link.svg?component'
import IconInformation from '~/icons/info.svg?component'
import IconLinkSlash from '~/icons/link-slash.svg?component'
import IconPackage from '~/icons/package.svg?component'
import IconSearch from '~/icons/search.svg?component'
import { BUNDLE_PICKER_COLUMNS } from '~/services/bundleColumns'
import { invalidateChannelImpact, warmChannelImpactCache } from '~/services/channelImpact'
import { readChannelRollbackContext } from '~/services/channelRollback'
import { channelUpdatePackageErrorKey } from '~/services/channelUpdatePackageError'
import { getConsoleApiHost, useConsole } from '~/services/console'
import { formatDate, formatLocalDate } from '~/services/date'
import { bundleChannelCompatibility, readBundleChannelCompatibility } from '~/services/nativePackageCompatibility'
import { checkPermissions, checkPermissionsBatch } from '~/services/permissions'
import { sendEvent } from '~/services/tracking'
import { isInternalVersionName, withBuiltinChannelVersion } from '~/services/versions'
import { useDialogV2Store } from '~/stores/dialogv2'
import { useDisplayStore } from '~/stores/display'
import { createChannelRolloutConfirmFlows, formatRolloutCacheTtlDisplay, formatRolloutCacheTtlHuman, isRolloutPercentageDraftChanged, parseRolloutCacheTtlSeconds } from '~/utils/channelRolloutConfirmFlows'
import { getUpdatePackageDescription as getUpdatePackageDescriptionCopy, getUpdatePackageInfoDescription as getUpdatePackageInfoDescriptionCopy, getUpdatePackageLabel as getUpdatePackageLabelCopy } from '~/utils/channelUpdatePackageCopy'
import { confirmConsequentialChannelChange } from '~/utils/confirmConsequentialChannelChange'
import { escapeIlike } from '~/utils/ilike'
import { handleNavigationClick, resolveRouterHref } from '~/utils/navigationLink'

interface Channel {
  version: Database['public']['Tables']['app_versions']['Row']
  rollout_version_info?: Pick<Database['public']['Tables']['app_versions']['Row'], 'id' | 'name'> | null
}

interface NotificationQueueResponse {
  queued?: boolean
}

type ChannelUpdate = Database['public']['Tables']['channels']['Update']
type EditableChannelKey = 'allow_dev'
  | 'allow_device'
  | 'allow_device_self_set'
  | 'bundle_alert_enabled'
  | 'allow_emulator'
  | 'allow_prod'
  | 'android'
  | 'disable_auto_update_under_native'
  | 'electron'
  | 'ios'
  | 'update_package'
  | 'rollout_cache_ttl_seconds'
  | 'rollout_enabled'
  | 'rollout_paused_at'
  | 'rollout_pause_reason'
  | 'rollout_percentage_bps'
  | 'rollout_version'
  | 'auto_pause_enabled'
  | 'auto_pause_window_minutes'
  | 'auto_pause_failure_rate_bps'
  | 'auto_pause_confidence'
  | 'auto_pause_min_attempts'
  | 'auto_pause_min_failures'
  | 'auto_pause_action'
  | 'auto_pause_cooldown_minutes'
  | 'paused_at'
  | 'review_hold_versions'
  | 'version'

// Bundle link dialog state
const bundleLinkVersions = ref<BundlePickerRow[]>([])
const bundleLinkSearchVal = ref('')
const bundleLinkSearchMode = ref(false)
const bundleLinkMode = ref<'stable' | 'rollout'>('stable')

// Promote-to-channel dialog state
interface PromoteTargetChannel {
  id: number
  name: string
  versionName: string | null
  rolloutActive: boolean
  isDefault: boolean
}
const promoteDialogId = 'promote-channel-bundle'
const promoteTargets = ref<PromoteTargetChannel[]>([])
const promoteTargetId = ref<number | null>(null)
const appHasDefaultChannel = ref(false)

const main = useMainStore()
const route = useRoute('/app/[app].channel.[channel]')
const router = useRouter()
const dialogStore = useDialogV2Store()
const displayStore = useDisplayStore()
const { t } = useI18n()
const capgo = useConsole()
const packageId = ref<string>('')
const id = ref<number>(0)
const loading = ref(true)
// Cached row first, then a background refresh; stale reads never apply (see useChannelRecord).
const { channel, load: loadChannel, beginNavigation, isMounted } = useChannelRecord<Database['public']['Tables']['channels']['Row'] & Channel>({
  normalize: row => withBuiltinChannelVersion(row) as any,
})
const defaultUploadChannel = ref<string | null>(null)
const isDefaultUploadChannel = computed(() => !!channel.value?.name && channel.value.name === defaultUploadChannel.value)
const rolloutConfigured = computed(() => !!channel.value?.rollout_version)
const rolloutPercentage = computed(() => (channel.value?.rollout_percentage_bps ?? 0) / 100)
const rolloutIsActive = computed(() => !!channel.value?.rollout_enabled && rolloutConfigured.value)
const rolloutIsServingDevices = computed(() =>
  rolloutIsActive.value
  && !channel.value?.rollout_paused_at
  && (channel.value?.rollout_percentage_bps ?? 0) > 0,
)
const rolloutTargetName = computed(() => channel.value?.rollout_version_info?.name ?? t('not-configured'))
const stableBundleName = computed(() => channel.value?.version?.name ?? t('not-configured'))
const rolloutPercentageText = computed(() => `${rolloutPercentage.value.toLocaleString(undefined, { maximumFractionDigits: 2 })}%`)
const rolloutDeliveryTitle = computed(() => {
  if (!rolloutIsActive.value)
    return ''
  if (!rolloutIsServingDevices.value) {
    return t('rollout-delivery-fallback-title', { fallback: stableBundleName.value })
  }
  if ((channel.value?.rollout_percentage_bps ?? 0) >= 10000)
    return t('rollout-delivery-all-title', { target: rolloutTargetName.value })
  return t('rollout-delivery-split-title', { percent: rolloutPercentageText.value, target: rolloutTargetName.value })
})
const rolloutDeliveryHint = computed(() => {
  if (!rolloutIsActive.value)
    return ''
  if (channel.value?.rollout_paused_at)
    return t('rollout-delivery-paused-hint', { target: rolloutTargetName.value })
  if ((channel.value?.rollout_percentage_bps ?? 0) <= 0)
    return t('rollout-delivery-zero-hint', { target: rolloutTargetName.value })
  return t('rollout-delivery-upload-hint')
})
const rolloutDeliveryBannerClass = computed(() => {
  if (!rolloutIsServingDevices.value) {
    return 'border-amber-300 bg-amber-50 text-amber-900 dark:border-amber-800/70 dark:bg-amber-950/30 dark:text-amber-100'
  }
  return 'border-sky-300 bg-sky-50 text-sky-900 dark:border-sky-800/70 dark:bg-sky-950/30 dark:text-sky-100'
})
const rolloutProgressClass = computed(() => {
  if (!rolloutConfigured.value || !channel.value?.rollout_enabled)
    return 'bg-slate-300 dark:bg-slate-600'
  if (channel.value.rollout_paused_at)
    return 'bg-amber-500 dark:bg-amber-400'
  return 'bg-sky-500 dark:bg-sky-400'
})
const rolloutProgressStyle = computed(() => {
  const percentage = Math.max(0, Math.min(100, rolloutPercentage.value))
  return `width: ${percentage}%`
})
// Paused: /updates sends nothing on this channel, devices keep their bundle.
const channelPaused = computed(() => !!channel.value?.paused_at)
const channelOnBuiltin = computed(() => channel.value?.version?.name === 'builtin')
const showRolloutSettings = computed(() => !!channel.value?.rollout_enabled)
const showRolloutEnableRow = computed(() => !!channel.value && !channel.value.rollout_enabled)

const canUpdateChannelSettings = computedAsync(async () => {
  if (!packageId.value || !id.value)
    return false
  return await checkPermissions('channel.update_settings', { appId: packageId.value, channelId: id.value })
}, false)
const rolloutControlsDisabled = computed(() => !canUpdateChannelSettings.value)
const rolloutActionsDisabled = computed(() => rolloutControlsDisabled.value || !rolloutConfigured.value)
const rolloutPauseDisabled = computed(() => rolloutActionsDisabled.value || !channel.value?.rollout_enabled)

const canPromoteBundle = computedAsync(async () => {
  if (!id.value)
    return false
  return await checkPermissions('channel.promote_bundle', { channelId: id.value })
}, false)
const rolloutTargetActionsDisabled = computed(() => !canPromoteBundle.value || !rolloutConfigured.value)
const rolloutEnableDisabled = computed(() => {
  if (!channel.value)
    return true
  return channel.value.rollout_version ? rolloutControlsDisabled.value : !canPromoteBundle.value
})
const fieldInputClass = 'min-h-11 w-full rounded-md border border-slate-200 bg-white px-3 text-sm font-medium text-slate-900 outline-none focus:border-sky-400 focus:ring-2 focus:ring-sky-100 disabled:cursor-not-allowed disabled:opacity-40 dark:border-slate-700 dark:bg-slate-900 dark:text-white dark:focus:border-sky-700 dark:focus:ring-sky-950'
const rolloutPercentageDraft = ref('0')
const rolloutCacheTtlDraft = ref('2592000')
const editingRolloutSettings = ref(false)
const rolloutPercentageInput = useTemplateRef<HTMLInputElement>('rolloutPercentageInput')
watch(
  () => [channel.value?.rollout_percentage_bps, channel.value?.rollout_cache_ttl_seconds] as const,
  ([bps, ttl]) => {
    if (editingRolloutSettings.value)
      return
    rolloutPercentageDraft.value = String((bps ?? 0) / 100)
    rolloutCacheTtlDraft.value = String(ttl ?? 2592000)
  },
  { immediate: true },
)
const rolloutSettingsDraftChanged = computed(() => {
  const ttl = parseRolloutCacheTtlSeconds(rolloutCacheTtlDraft.value)
  return isRolloutPercentageDraftChanged(rolloutPercentageDraft.value, channel.value?.rollout_percentage_bps ?? 0)
    || (ttl != null && ttl !== (channel.value?.rollout_cache_ttl_seconds ?? 2592000))
})
const rolloutCacheTtlText = computed(() => formatRolloutCacheTtlDisplay(channel.value?.rollout_cache_ttl_seconds ?? 2592000, t))
const rolloutCacheTtlDraftHuman = computed(() => {
  const parsed = parseRolloutCacheTtlSeconds(rolloutCacheTtlDraft.value)
  return parsed == null ? '' : formatRolloutCacheTtlHuman(parsed, t)
})

type AutoPauseAction = 'pause' | 'rollback' | 'notify'
interface AutoPauseDraft {
  failureRateBps: string
  action: AutoPauseAction
  windowMinutes: string
  confidence: string
  minAttempts: string
  minFailures: string
  cooldownMinutes: string
}
function autoPauseDraftFromChannel(row: NonNullable<typeof channel.value>): AutoPauseDraft {
  return {
    failureRateBps: row.auto_pause_failure_rate_bps == null ? '' : String(row.auto_pause_failure_rate_bps),
    action: (row.auto_pause_action as AutoPauseAction) || 'pause',
    windowMinutes: String(row.auto_pause_window_minutes),
    confidence: String(row.auto_pause_confidence),
    minAttempts: row.auto_pause_min_attempts == null ? '' : String(row.auto_pause_min_attempts),
    minFailures: row.auto_pause_min_failures == null ? '' : String(row.auto_pause_min_failures),
    cooldownMinutes: String(row.auto_pause_cooldown_minutes),
  }
}
const autoPauseDraft = ref<AutoPauseDraft>({
  failureRateBps: '',
  action: 'pause',
  windowMinutes: '60',
  confidence: '0.95',
  minAttempts: '',
  minFailures: '',
  cooldownMinutes: '60',
})
const editingAutoPause = ref(false)
watch(
  () => channel.value && [
    channel.value.auto_pause_failure_rate_bps,
    channel.value.auto_pause_action,
    channel.value.auto_pause_window_minutes,
    channel.value.auto_pause_confidence,
    channel.value.auto_pause_min_attempts,
    channel.value.auto_pause_min_failures,
    channel.value.auto_pause_cooldown_minutes,
  ],
  () => {
    if (!channel.value || editingAutoPause.value)
      return
    autoPauseDraft.value = autoPauseDraftFromChannel(channel.value)
  },
  { immediate: true },
)

const showDebugSection = ref(false)

// Auto update dropdown state
const autoUpdateDropdown = useTemplateRef('autoUpdateDropdown')
onClickOutside(autoUpdateDropdown, () => closeAutoUpdateDropdown())
const updatePackageDropdown = useTemplateRef('updatePackageDropdown')
onClickOutside(updatePackageDropdown, () => closeUpdatePackageDropdown())

function openBundle() {
  if (!channel.value || channel.value.version.storage_provider === 'revert_to_builtin')
    return
  if (isInternalVersionName(channel.value.version.name))
    return
  router.push(`/app/${route.params.app}/bundle/${channel.value.version.id}`)
}

async function getChannel(force = false) {
  await loadChannel(id.value, force)
}

async function getDefaultUploadChannel() {
  if (!packageId.value)
    return
  const { data, error } = await capgo
    .from('apps')
    .select('default_upload_channel')
    .eq('app_id', packageId.value)
    .maybeSingle()
  if (error) {
    console.error('cannot load default upload channel', error)
    return
  }
  defaultUploadChannel.value = data?.default_upload_channel ?? null
}

/**
 * Save channel columns. With `guard`, the write only applies while the channel
 * still has that rollout target and percentage: a confirm the user answered for
 * "A at 25%" never enables B, or A at another percentage, set meanwhile by
 * another session.
 */
async function saveChannelChanges(update: ChannelUpdate, guard?: ConfirmedRollout) {
  const changesStableVersion = Object.prototype.hasOwnProperty.call(update, 'version')
  const changesRolloutVersion = Object.prototype.hasOwnProperty.call(update, 'rollout_version')
  // Unlinking rollout_version (including disable) requires promote_bundle — matches refresh_channel_rollout_id.
  const canUpdate = changesStableVersion || changesRolloutVersion
    ? canPromoteBundle.value
    : canUpdateChannelSettings.value

  if (!canUpdate) {
    toast.error(t('no-permission'))
    return false
  }

  if (!id.value || !channel.value)
    return false

  if (Object.prototype.hasOwnProperty.call(update, 'version') && (update.version === undefined || (update.version !== null && typeof update.version !== 'number'))) {
    console.error('Invalid version ID:', update.version)
    toast.error(t('error-invalid-version'))
    return false
  }
  if (Object.prototype.hasOwnProperty.call(update, 'rollout_version') && (update.rollout_version === undefined || (update.rollout_version !== null && typeof update.rollout_version !== 'number'))) {
    console.error('Invalid rollout version ID:', update.rollout_version)
    toast.error(t('error-invalid-version'))
    return false
  }

  // The write, the cache invalidation and the refresh stay on the channel this
  // change was made for, even if the page switches channel meanwhile.
  const channelId = id.value
  try {
    let request = capgo
      .from('channels')
      .update(update)
      .eq('id', channelId)
    if (guard) {
      request = request
        .eq('rollout_version', guard.rolloutVersion)
        .eq('rollout_percentage_bps', guard.rolloutPercentageBps)
    }
    const { data: updated, error } = await request.select('id')
    if (error) {
      toast.error(t(channelUpdatePackageErrorKey(error) ?? 'error-update-channel'))
      console.error('no channel update', error)
      return false
    }
    if (guard && !updated?.length) {
      // The rollout changed after the user confirmed it: nothing was saved.
      toast.error(t('channel-rollout-target-changed'))
      if (id.value === channelId)
        await getChannel(true)
      return false
    }

    invalidateChannelImpact(channelId)
    if (id.value === channelId)
      await getChannel(true)
    toast.info(t('cloud-replication-delay'))
    return true
  }
  catch (error) {
    console.error(error)
    return false
  }
}

async function saveChannelChange<K extends EditableChannelKey>(key: K, val: ChannelUpdate[K]) {
  return await saveChannelChanges({ [key]: val } as ChannelUpdate)
}

type ChannelToggleKey = 'allow_dev' | 'allow_device' | 'allow_device_self_set' | 'allow_emulator' | 'allow_prod'
  | 'android' | 'auto_pause_enabled' | 'disable_auto_update_under_native' | 'electron' | 'ios'

// Toggles flip on click, so show the new value right away and put the saved one
// back if the write fails. Without this a failed save leaves the switch showing a
// value the server never stored.
async function saveChannelToggle(key: ChannelToggleKey, val: boolean) {
  const current = channel.value
  if (!current)
    return false
  const channelId = current.id
  const previous = current[key]
  current[key] = val as never
  const saved = await saveChannelChange(key, val as never)
  if (!saved && channel.value?.id === channelId && channel.value[key] === val)
    channel.value[key] = previous as never
  return saved
}

async function notificationAuthHeaders() {
  const { data } = await capgo.auth.getSession()
  const token = data.session?.access_token
  if (!token)
    throw new Error(t('not-authenticated'))
  return Object.fromEntries([
    ['Authorization', `Bearer ${token}`],
    ['Content-Type', 'application/json'],
  ])
}

async function notificationFetch<T>(path: string, init: RequestInit = {}) {
  const response = await fetch(`${getConsoleApiHost()}/notifications${path}`, {
    ...init,
    headers: {
      ...(await notificationAuthHeaders()),
      ...(init.headers || {}),
    },
  })
  if (!response.ok) {
    const body = await response.json().catch(() => ({})) as { error?: string, message?: string }
    throw new Error(body.message || body.error || t('notification-action-error'))
  }
  return await response.json() as T
}

async function queueChannelUpdateNotification(appId: string, channelName: string) {
  const response = await notificationFetch<NotificationQueueResponse>('/update-check', {
    method: 'POST',
    body: JSON.stringify({
      appId,
      target: { broadcast: true },
      channel: channelName,
    }),
  })
  if (!response.queued)
    throw new Error(t('notification-queue-unavailable'))
  toast.success(t('notification-update-push-success'))
}

async function isPushUpdateReady(appId: string) {
  try {
    const query = encodeURIComponent(appId)
    const [settings, providersResponse] = await Promise.all([
      notificationFetch<{ pushUpdateEnabled: boolean }>(`/settings?app_id=${query}`),
      notificationFetch<{ data: Array<{ status: string }> }>(`/providers?app_id=${query}`),
    ])
    if (!settings.pushUpdateEnabled)
      return false
    return (providersResponse.data || []).some(provider => provider.status === 'configured')
  }
  catch {
    // No permission, network error, or notifications unavailable — skip prompt.
    return false
  }
}

async function askUpdateNotificationAfterBundleChange(targetChannelName?: string) {
  if (!channel.value)
    return

  const routePath = route.path
  const appId = packageId.value
  const pageChannelName = channel.value.name
  const channelName = targetChannelName ?? pageChannelName
  if (!appId || !channelName)
    return
  if (!(await isPushUpdateReady(appId)))
    return
  if (
    route.path !== routePath
    || !route.path.includes('/channel/')
    || packageId.value !== appId
    || channel.value?.name !== pageChannelName
  ) {
    return
  }

  dialogStore.openDialog({
    title: t('notification-send-update-title'),
    description: t('notification-send-update-description', { channel: channelName }),
    buttons: [
      {
        text: t('button-cancel'),
        role: 'cancel',
      },
      {
        text: t('notification-send-update-action'),
        role: 'primary',
        handler: async () => {
          try {
            await queueChannelUpdateNotification(appId, channelName)
          }
          catch (error) {
            console.error(error)
            toast.error(error instanceof Error ? error.message : t('notification-action-error'))
          }
        },
      },
    ],
  })
  await dialogStore.onDialogDismiss()
}

// Load on navigation only: a watchEffect would also track the cached store
// channel read inside getChannel and refetch every time the refresh stores it.
watch(() => route.path, async () => {
  if (route.path.includes('/channel/')) {
    const isCurrent = beginNavigation()
    loading.value = true
    packageId.value = route.params.app as string
    id.value = Number(route.params.channel as string)
    await Promise.all([getChannel(), getDefaultUploadChannel()])
    if (!isCurrent())
      return
    loading.value = false
    if (!channel.value?.name)
      displayStore.NavTitle = t('channel')
    displayStore.defaultBack = `/app/${route.params.app}/channels`
  }
}, { immediate: true })

function goToDefaultChannelSettings() {
  router.push(`/app/${route.params.app}/settings`)
}

const currentChannelVersion = computed(() => {
  return channel.value?.version as any
})

const showSearchAndActions = computed(() => {
  return !bundleLinkSearchMode.value
})

/** Load native_packages for a picker row only when the user links that bundle. */
async function loadBundleNativePackagesForLink(bundle: Pick<BundlePickerRow, 'app_id' | 'id'>) {
  // Picker rows stay light (no native_packages). Load them only when linking so
  // compatibility still sees real deps instead of an empty array.
  const { data, error } = await capgo
    .from('app_versions')
    .select('id, app_id, name, native_packages')
    .eq('app_id', bundle.app_id)
    .eq('id', bundle.id)
    .single()
  if (error || !data) {
    console.error(error)
    toast.error(t('error-fetching-versions'))
    return null
  }
  return data
}

/**
 * Native packages of a bundle that the channel's current bundle does not ship.
 * The impact confirm explains them against the update strategy.
 */
async function bundleCompatibility(
  appVersion: Pick<Database['public']['Tables']['app_versions']['Row'], 'id' | 'app_id' | 'native_packages'>,
  channelName: string,
  compareVersionId?: number | null,
): Promise<ChannelChangeCompatibility | null> {
  return bundleChannelCompatibility(appVersion.app_id, channelName, appVersion.id, (appVersion.native_packages as any) ?? [], compareVersionId)
}

/** Name of the bundle a channel serves, or null for the store version. */
function servedBundleName(name: string | null | undefined) {
  return name && !isInternalVersionName(name) ? name : null
}

/**
 * True while the page still shows the channel a flow started on: the page is
 * mounted, and the route id and the loaded row both match (after A → B → A the
 * route is A again while the row of B can still be on screen until A reloads).
 */
function stillOnChannel(channelId: number) {
  return isMounted() && id.value === channelId && channel.value?.id === channelId
}

/** bundleCompatibility, with an error toast (and null) when the check itself fails. */
async function checkBundleCompatibility(...args: Parameters<typeof bundleCompatibility>) {
  try {
    return { compatibility: await bundleCompatibility(...args) }
  }
  catch (error) {
    // Never skip the native package warning because the check itself failed.
    console.error('Cannot check native package compatibility', error)
    toast.error(t('channel-impact-compat-check-failed'))
    return null
  }
}

type LinkBundle = NonNullable<Awaited<ReturnType<typeof loadBundleNativePackagesForLink>>>

/**
 * The impact confirm for a bundle picked in the bundle picker. Null when the
 * page left the channel before the confirm opened.
 */
async function confirmVersionLink(appVersion: LinkBundle, rollout: boolean, confirmedChannelId: number, rolloutPercentageBps?: number): Promise<ChannelChangeResult | null> {
  if (!channel.value || !stillOnChannel(confirmedChannelId))
    return null
  const check = await checkBundleCompatibility(appVersion, channel.value.name, channel.value.version?.id)
  // The dialog must describe the channel the save goes to.
  if (!check || !channel.value || !stillOnChannel(confirmedChannelId))
    return null
  const shown = channel.value
  const result = await confirmChannelChange({
    appId: shown.app_id,
    channelId: shown.id,
    channelName: shown.name,
    action: rollout ? 'rollout' : 'set',
    bundle: { id: appVersion.id, name: appVersion.name },
    currentBundleName: servedBundleName(shown.version?.name),
    rolloutPercentageBps: rolloutPercentageBps ?? shown.rollout_percentage_bps ?? 0,
    replacesRolloutTarget: rollout && shown.rollout_version != null && shown.rollout_version !== appVersion.id ? rolloutTargetName.value : null,
    // A new stable bundle resets a configured rollout (channel trigger); the
    // same bundle again does not change the version, so the rollout stays.
    stopsRolloutTarget: !rollout && rolloutConfigured.value && shown.version?.id !== appVersion.id ? rolloutTargetName.value : null,
    compatibility: check.compatibility,
  })
  if (!result.confirmed && result.next === 'view-dependencies' && check.compatibility)
    await router.push(check.compatibility.dependenciesPath)
  return result
}

/** Saves a confirmed bundle-picker link: the rollout target or the stable bundle. */
async function saveVersionLink(rollout: boolean, appVersionId: number) {
  if (rollout) {
    if (!(await saveChannelChanges({ rollout_version: appVersionId, rollout_enabled: true })))
      return
    toast.success(t('rollout-target-linked'))
  }
  else {
    if (!(await saveChannelChange('version', appVersionId)))
      return
    toast.success(t('linked-bundle'))
  }
  await askUpdateNotificationAfterBundleChange()
}

async function handleVersionLink(picked: BundlePickerRow) {
  if (!channel.value)
    return
  // The page can switch channel while a dialog is open: only save to the
  // channel the user confirmed.
  const confirmedChannelId = channel.value.id
  // Close the bundle picker once a bundle is chosen; the impact confirm and the
  // notification prompt below open their own dialogs.
  if (dialogStore.showDialog && dialogStore.dialogOptions?.title === t('bundle-management'))
    await dialogStore.closeDialog()
  const appVersion = await loadBundleNativePackagesForLink(picked)
  if (!appVersion)
    return
  const rollout = bundleLinkMode.value === 'rollout'
  const result = await confirmVersionLink(appVersion, rollout, confirmedChannelId)
  if (result?.confirmed && stillOnChannel(confirmedChannelId))
    await saveVersionLink(rollout, appVersion.id)
}

// Linking a bundle from the console is a direct channels UPDATE: RLS needs
// channel.update_settings and the version trigger needs channel.promote_bundle.
const promoteTargetPermissions = ['channel.promote_bundle', 'channel.update_settings'] as const

/**
 * Load the other channels of this app that the user can link a bundle to.
 * The "Promote to…" action stays hidden when this list is empty.
 */
async function loadPromoteTargets() {
  const source = channel.value
  // Promotion is offered from non-default channels only (e.g. preprod -> production).
  if (!source?.app_id || !source.id || source.public) {
    promoteTargets.value = []
    appHasDefaultChannel.value = false
    return
  }

  const { data, error } = await capgo
    .from('channels')
    .select('id, name, public, rollout_version, rollout_enabled, version:app_versions!channels_version_fkey(name)')
    .eq('app_id', source.app_id)
    .neq('id', source.id)
    .order('name', { ascending: true })
  if (error) {
    console.error('cannot load channels to promote to', error)
    promoteTargets.value = []
    appHasDefaultChannel.value = false
    return
  }

  const rows = data ?? []
  const allowed = await checkPermissionsBatch(rows.map(row => ({
    permissions: [...promoteTargetPermissions],
    scope: { appId: source.app_id, channelId: row.id },
  })))
  const eligible = rows.map((row, idx) => (allowed[idx] ? row : null))
  // Ignore stale results if the user navigated to another channel meanwhile.
  if (channel.value?.id !== source.id)
    return
  appHasDefaultChannel.value = (data ?? []).some(row => row.public)
  promoteTargets.value = eligible
    .filter(row => row !== null)
    .map(row => ({
      id: row.id,
      name: row.name,
      versionName: (row.version as { name: string } | null)?.name ?? null,
      rolloutActive: !!row.rollout_enabled && row.rollout_version != null,
      isDefault: !!row.public,
    }))
    // Default channels first: they are the usual promotion target.
    .sort((a, b) => Number(b.isDefault) - Number(a.isDefault))
}

watch(() => [channel.value?.id, channel.value?.public], () => {
  void loadPromoteTargets()
}, { immediate: true })

const showPromoteToChannel = computed(() =>
  !!channel.value
  && !channel.value.public
  && !isInternalVersionName(channel.value.version?.name ?? '')
  && appHasDefaultChannel.value
  && promoteTargets.value.length > 0,
)

async function openPromoteToChannel() {
  if (!channel.value?.version)
    return
  if (isInternalVersionName(channel.value.version.name)) {
    toast.error(t('promote-channel-no-bundle'))
    return
  }

  await loadPromoteTargets()
  if (!promoteTargets.value.length) {
    toast.error(t('promote-channel-no-target'))
    return
  }
  promoteTargetId.value = promoteTargets.value.find(item => item.isDefault)?.id ?? null

  dialogStore.openDialog({
    id: promoteDialogId,
    title: t('promote-to-channel'),
    description: t('promote-to-channel-description', { bundle: channel.value.version.name, channel: channel.value.name }),
    size: 'lg',
    buttons: [
      {
        text: t('button-cancel'),
        role: 'cancel',
      },
      {
        text: t('promote'),
        role: 'primary',
        handler: () => {
          if (promoteTargetId.value != null)
            return true
          toast.error(t('promote-channel-select-target'))
          return false
        },
      },
    ],
  })
  if (await dialogStore.onDialogDismiss())
    return

  const target = promoteTargets.value.find(item => item.id === promoteTargetId.value)
  if (target)
    await promoteBundleToChannel(target)
}

async function saveReviewedPromotion(channelId: number, bundleId: number, reviewedVersionId: number | null) {
  let promotion = capgo.from('channels').update({ version: bundleId }).eq('id', channelId)
  promotion = reviewedVersionId === null
    ? promotion.is('version', null)
    : promotion.eq('version', reviewedVersionId)
  const { data: updated, error } = await promotion.select('id')
  if (error || !updated?.length) {
    console.error('cannot promote bundle', error)
    toast.error(t(error ? (channelUpdatePackageErrorKey(error) ?? 'error-update-channel') : 'promotion-target-changed'))
    return false
  }
  return true
}

async function promoteBundleToChannel(target: PromoteTargetChannel) {
  const source = channel.value
  if (!source?.version)
    return
  if (!(await checkPermissions([...promoteTargetPermissions], { appId: source.app_id, channelId: target.id }))) {
    toast.error(t('no-permission'))
    return
  }

  const { data: appVersion, error: versionError } = await capgo
    .from('app_versions')
    .select('id, app_id, name, native_packages')
    .eq('id', source.version.id)
    .single()
  if (versionError || !appVersion) {
    console.error('cannot load bundle to promote', versionError)
    toast.error(t('error-fetching-versions'))
    return
  }

  // Read the target fresh: the confirm states what it serves now and which
  // rollout the promotion stops.
  const targetState = await readChannelRollbackContext(target.id)
  if (!targetState) {
    toast.error(t('error-fetching-channels'))
    return
  }
  const check = await checkBundleCompatibility(appVersion, target.name, targetState.versionId)
  if (!check)
    return
  const { compatibility } = check
  const result = await confirmChannelChange({
    appId: source.app_id,
    channelId: target.id,
    channelName: target.name,
    action: 'promote',
    bundle: { id: appVersion.id, name: appVersion.name },
    currentBundleName: targetState.versionName,
    // A new stable bundle resets the target's configured rollout (channel trigger).
    stopsRolloutTarget: targetState.versionId === appVersion.id ? null : targetState.rolloutTargetName,
    compatibility,
  })
  if (!result.confirmed) {
    if (result.next === 'view-dependencies' && compatibility)
      await router.push(compatibility.dependenciesPath)
    return
  }

  if (!(await saveReviewedPromotion(target.id, appVersion.id, targetState.versionId)))
    return

  if (compatibility && targetState.versionId !== appVersion.id) {
    void sendEvent({
      channel: 'bundle',
      event: 'Bundle Incompatible',
      org_id: source.owner_org,
      tracking_version: 2,
      tags: {
        source: 'promotion',
        app_id: source.app_id,
        channel: target.name,
        channel_overwritten: true,
        version_new_name: appVersion.name,
        ...(targetState.versionId !== null && { version_old_id: targetState.versionId }),
        ...(targetState.versionName && { version_old_name: targetState.versionName }),
      },
    })
  }
  invalidateChannelImpact(target.id)
  toast.info(t('cloud-replication-delay'))
  toast.success(t('promote-to-channel-success', { bundle: appVersion.name, channel: target.name }))
  void loadPromoteTargets()
  await askUpdateNotificationAfterBundleChange(target.name)
}

async function handleUnlink() {
  if (!channel.value || !main.auth)
    return
  if (!canPromoteBundle.value) {
    toast.error(t('no-permission'))
    return
  }
  // Unlinking serves the store version: show who goes back to it first.
  if (dialogStore.showDialog && dialogStore.dialogOptions?.title === t('bundle-management'))
    await dialogStore.closeDialog()
  if (!channel.value)
    return
  const confirmedChannelId = channel.value.id
  const result = await confirmChannelChange({
    appId: channel.value.app_id,
    channelId: channel.value.id,
    channelName: channel.value.name,
    action: 'set',
    currentBundleName: servedBundleName(channel.value.version?.name),
    // Clearing the stable bundle resets any configured rollout (channel trigger).
    stopsRolloutTarget: rolloutConfigured.value ? rolloutTargetName.value : null,
    title: `${t('unlink-bundle')} ${channel.value.version.name}`,
    confirmText: t('continue'),
  })
  if (!result.confirmed || !stillOnChannel(confirmedChannelId))
    return
  if (await saveChannelChange('version', null))
    await askUpdateNotificationAfterBundleChange()
}

// Warm the server-side device scan when the pointer reaches a bundle action, so
// the impact confirm usually opens with its numbers already cached.
function warmChannelImpact() {
  if (channel.value && canPromoteBundle.value)
    warmChannelImpactCache(channel.value.app_id, channel.value.id)
}

async function handleRevert() {
  if (!canPromoteBundle.value) {
    toast.error(t('no-permission'))
    return
  }
  if (!channel.value)
    return
  const confirmedChannelId = channel.value.id
  // Ask first whether to roll back to the channel's previous bundle or send every
  // device back to the store version, then show who each choice reaches.
  // Either way any progressive rollout stops, otherwise rollout devices would
  // keep getting the rollout bundle.
  const stopsRollout = !!channel.value.rollout_version || !!channel.value.rollout_enabled
  const { app_id: appId, name: channelName } = channel.value
  const currentVersionId = channel.value.version?.id
  const result = await confirmChannelChange({
    appId,
    channelId: channel.value.id,
    channelName,
    action: 'revert',
    currentBundleName: servedBundleName(channel.value.version?.name),
    stopsRolloutTarget: stopsRollout ? (channel.value.rollout_version_info?.name ?? null) : null,
    // Rolling back can bring native packages the current bundle does not ship.
    previousCompatibility: previous => readBundleChannelCompatibility(appId, channelName, previous.id, currentVersionId),
  })
  if (!result.confirmed) {
    if (result.next === 'select-bundle')
      await openSelectStableVersion(true)
    else if (result.next === 'view-dependencies' && result.dependenciesPath)
      await router.push(result.dependenciesPath)
    return
  }

  // The page switched channel while the dialog was open: do not save elsewhere.
  if (!stillOnChannel(confirmedChannelId))
    return
  const rollbackTo = result.choice === 'previous' ? result.previousBundle : null
  if (result.choice === 'previous' && !rollbackTo)
    return
  const changes: ChannelUpdate = { version: rollbackTo?.id ?? null }
  if (stopsRollout) {
    Object.assign(changes, {
      rollout_version: null,
      rollout_enabled: false,
      rollout_percentage_bps: 0,
      rollout_paused_at: null,
      rollout_pause_reason: null,
    })
  }
  if (await saveChannelChanges(changes)) {
    toast.success(rollbackTo ? t('channel-rolled-back-to-bundle', { bundle: rollbackTo.name }) : t('channel-reverted-to-builtin'))
    await askUpdateNotificationAfterBundleChange()
  }
}

async function toggleChannelPause() {
  if (!canUpdateChannelSettings.value) {
    toast.error(t('no-permission'))
    return
  }
  if (!channel.value)
    return
  const resuming = channelPaused.value
  await confirmConsequentialChannelChange(
    dialogStore,
    { cancel: t('button-cancel'), confirm: resuming ? t('channel-resume-updates') : t('channel-pause-updates') },
    {
      id: resuming ? 'confirm-resume-channel' : 'confirm-pause-channel',
      title: resuming ? t('channel-resume-confirm-title') : t('channel-pause-confirm-title'),
      description: resuming
        ? t('channel-resume-confirm-description', { bundle: rolloutIsActive.value ? `${stableBundleName.value} / ${rolloutTargetName.value}` : stableBundleName.value })
        : t('channel-pause-confirm-description'),
      confirmRole: resuming ? 'primary' : 'danger',
      onConfirm: async () => {
        if (!await saveChannelChange('paused_at', resuming ? null : new Date().toISOString()))
          return
        toast.success(resuming ? t('channel-updates-resumed') : t('channel-updates-paused'))
        if (resuming)
          await askUpdateNotificationAfterBundleChange()
      },
    },
  )
}

async function openSelectVersion(startInSearch = false) {
  if (!canPromoteBundle.value) {
    toast.error(t('no-permission'))
    return
  }
  if (!channel.value)
    return

  bundleLinkSearchVal.value = ''
  bundleLinkSearchMode.value = startInSearch
  // Fresh read every time the picker opens: a bundle uploaded seconds ago must be listed.
  if (!(await refreshFilteredVersions()))
    return

  // Open the dialog
  dialogStore.openDialog({
    title: t('bundle-management'),
    size: 'lg',
    buttons: [
      {
        text: t('button-cancel'),
        role: 'cancel',
      },
    ],
  })

  await dialogStore.onDialogDismiss()
}

async function openSelectStableVersion(startInSearch = false) {
  bundleLinkMode.value = 'stable'
  await openSelectVersion(startInSearch)
}

async function openSelectRolloutVersion() {
  bundleLinkMode.value = 'rollout'
  await openSelectVersion(true)
}

async function enableRollout() {
  await getRolloutConfirmFlows().enableRollout()
}

/**
 * Starting a configured rollout shows the same impact confirm as picking a
 * rollout target: who gets it first and the native-package warning. Resolves
 * with the target and percentage the dialog showed and the user confirmed.
 */
async function confirmRolloutStart(): Promise<ConfirmedRollout | null> {
  if (!channel.value?.rollout_version)
    return null
  const confirmedChannelId = channel.value.id
  const confirmed: ConfirmedRollout = {
    rolloutVersion: channel.value.rollout_version,
    rolloutPercentageBps: channel.value.rollout_percentage_bps ?? 0,
  }
  const target = await loadBundleNativePackagesForLink({ app_id: channel.value.app_id, id: confirmed.rolloutVersion })
  if (!target)
    return null
  // The dialog shows exactly the captured percentage, so the guard matches what the user saw.
  const result = await confirmVersionLink(target, true, confirmedChannelId, confirmed.rolloutPercentageBps)
  return result?.confirmed && stillOnChannel(confirmedChannelId) ? confirmed : null
}

function syncRolloutSettingsDraft() {
  rolloutPercentageDraft.value = String((channel.value?.rollout_percentage_bps ?? 0) / 100)
  rolloutCacheTtlDraft.value = String(channel.value?.rollout_cache_ttl_seconds ?? 2592000)
}

async function startEditRolloutSettings() {
  syncRolloutSettingsDraft()
  editingRolloutSettings.value = true
  await nextTick()
  rolloutPercentageInput.value?.focus()
  rolloutPercentageInput.value?.select()
}

function cancelEditRolloutSettings() {
  editingRolloutSettings.value = false
  syncRolloutSettingsDraft()
}

async function applyRolloutSettings() {
  await getRolloutConfirmFlows().applyRolloutSettings({
    percentage: rolloutPercentageDraft.value,
    cacheTtlSeconds: rolloutCacheTtlDraft.value,
  })
  if (!rolloutSettingsDraftChanged.value)
    editingRolloutSettings.value = false
}

function parseOptionalInteger(value: string, min: number, max: number) {
  const trimmed = value.trim()
  if (!trimmed)
    return { ok: true as const, value: null }
  const parsed = Number(trimmed)
  if (!Number.isInteger(parsed) || parsed < min || parsed > max)
    return { ok: false as const }
  return { ok: true as const, value: parsed }
}

function parseRequiredInteger(value: string, min: number, max: number) {
  const parsed = Number(value.trim())
  if (!Number.isInteger(parsed) || parsed < min || parsed > max)
    return { ok: false as const }
  return { ok: true as const, value: parsed }
}

function autoPauseActionLabel(action: string) {
  if (action === 'rollback')
    return t('rollback')
  if (action === 'notify')
    return t('notify')
  return t('pause')
}

function displayOptionalNumber(value: number | null | undefined) {
  return value == null ? t('not-configured') : String(value)
}

function buildAutoPauseChanges() {
  const row = channel.value
  const draft = autoPauseDraft.value
  if (!row)
    return null
  const failure = parseOptionalInteger(draft.failureRateBps, 0, 10000)
  const window = parseRequiredInteger(draft.windowMinutes, 1, 10080)
  const confidence = Number(Number(draft.confidence.trim()).toFixed(4))
  const minAttempts = parseOptionalInteger(draft.minAttempts, 0, Number.MAX_SAFE_INTEGER)
  const minFailures = parseOptionalInteger(draft.minFailures, 0, Number.MAX_SAFE_INTEGER)
  const cooldown = parseRequiredInteger(draft.cooldownMinutes, 0, 10080)
  if (!failure.ok || !window.ok || !minAttempts.ok || !minFailures.ok || !cooldown.ok
    || !Number.isFinite(confidence) || confidence <= 0 || confidence >= 1
    || !['pause', 'rollback', 'notify'].includes(draft.action)) {
    toast.error(t('error-update-channel'))
    return null
  }
  const next = {
    auto_pause_failure_rate_bps: failure.value,
    auto_pause_action: draft.action,
    auto_pause_window_minutes: window.value,
    auto_pause_confidence: confidence,
    auto_pause_min_attempts: minAttempts.value,
    auto_pause_min_failures: minFailures.value,
    auto_pause_cooldown_minutes: cooldown.value,
  }
  const changes: Record<string, unknown> = {}
  if (row.auto_pause_failure_rate_bps !== next.auto_pause_failure_rate_bps)
    changes.auto_pause_failure_rate_bps = next.auto_pause_failure_rate_bps
  if (row.auto_pause_action !== next.auto_pause_action)
    changes.auto_pause_action = next.auto_pause_action
  if (row.auto_pause_window_minutes !== next.auto_pause_window_minutes)
    changes.auto_pause_window_minutes = next.auto_pause_window_minutes
  if (Number(row.auto_pause_confidence) !== next.auto_pause_confidence)
    changes.auto_pause_confidence = next.auto_pause_confidence
  if (row.auto_pause_min_attempts !== next.auto_pause_min_attempts)
    changes.auto_pause_min_attempts = next.auto_pause_min_attempts
  if (row.auto_pause_min_failures !== next.auto_pause_min_failures)
    changes.auto_pause_min_failures = next.auto_pause_min_failures
  if (row.auto_pause_cooldown_minutes !== next.auto_pause_cooldown_minutes)
    changes.auto_pause_cooldown_minutes = next.auto_pause_cooldown_minutes
  return changes
}

function startEditAutoPause() {
  if (channel.value)
    autoPauseDraft.value = autoPauseDraftFromChannel(channel.value)
  editingAutoPause.value = true
}

function cancelEditAutoPause() {
  editingAutoPause.value = false
  if (channel.value)
    autoPauseDraft.value = autoPauseDraftFromChannel(channel.value)
}

async function applyAutoPauseSettings() {
  const changes = buildAutoPauseChanges()
  if (!changes)
    return
  if (Object.keys(changes).length === 0) {
    editingAutoPause.value = false
    return
  }
  await getRolloutConfirmFlows().applyAutoPauseSettings(changes)
  if (Object.keys(buildAutoPauseChanges() ?? {}).length === 0)
    editingAutoPause.value = false
}

async function rollbackRollout() {
  await getRolloutConfirmFlows().rollbackRollout()
}

async function promoteRollout() {
  await getRolloutConfirmFlows().promoteRollout()
}

async function toggleRolloutPause() {
  await getRolloutConfirmFlows().toggleRolloutPause()
}

const BUNDLE_PICKER_LIMIT = 10
let bundlePickerRequest = 0
const bundleLinkLoading = ref(false)

/** Load the picker list (latest bundles, or the ones matching the search). Returns false on error. */
async function refreshFilteredVersions() {
  if (!channel.value)
    return false
  const requestId = ++bundlePickerRequest
  const term = bundleLinkSearchVal.value.trim()
  bundleLinkLoading.value = true
  let query = capgo.from('app_versions')
    .select(BUNDLE_PICKER_COLUMNS)
    .eq('app_id', channel.value.app_id)
    .eq('deleted', false)
    .neq('id', channel.value.version.id)
    // Internal placeholder rows are not bundles a channel can serve.
    .not('name', 'in', '(builtin,unknown)')
  if (term)
    query = query.ilike('name', `%${escapeIlike(term)}%`)
  const { data, error } = await query
    .order('created_at', { ascending: false })
    .limit(BUNDLE_PICKER_LIMIT)
  // A slower response for an older search must not replace the current list.
  if (requestId !== bundlePickerRequest)
    return true
  bundleLinkLoading.value = false
  if (error) {
    console.error(error)
    toast.error(t('error-fetching-versions'))
    bundleLinkVersions.value = []
    return false
  }
  bundleLinkVersions.value = data ?? []
  return true
}

const debouncedRefreshFilteredVersions = useDebounceFn(() => {
  refreshFilteredVersions()
}, 500)

watch(() => bundleLinkSearchVal.value, () => {
  debouncedRefreshFilteredVersions()
})

function closeAutoUpdateDropdown() {
  if (autoUpdateDropdown.value) {
    autoUpdateDropdown.value.removeAttribute('open')
  }
}

function closeUpdatePackageDropdown() {
  if (updatePackageDropdown.value) {
    updatePackageDropdown.value.removeAttribute('open')
  }
}

function openChannelInfoDialog(id: string, title: string, description: string) {
  dialogStore.openDialog({
    id,
    title,
    description,
    size: 'lg',
    buttons: [
      {
        text: t('close'),
        role: 'primary',
      },
    ],
  })
}

function openRolloutSettingsInfo() {
  openChannelInfoDialog(
    'rollout-settings-info',
    t('progressive-rollout'),
    `${t('rollout-settings-help')}\n\n${t('rollout-percentage-help')}\n\n${t('cache-ttl-help')}`,
  )
}

function openAutoPauseInfo() {
  openChannelInfoDialog(
    'auto-pause-info',
    t('auto-pause'),
    t('auto-pause-help'),
  )
}

function openUpdatePackageInfo() {
  openChannelInfoDialog(
    'update-package-info',
    t('update-package'),
    getUpdatePackageInfoDescriptionCopy(t, channel.value?.update_package ?? 'all'),
  )
}

let rolloutConfirmFlows!: ReturnType<typeof createChannelRolloutConfirmFlows>

function getRolloutConfirmFlows() {
  return rolloutConfirmFlows
}

rolloutConfirmFlows = createChannelRolloutConfirmFlows({
  dialogStore,
  t,
  toast,
  canUpdateChannelSettings: () => canUpdateChannelSettings.value,
  closeUpdatePackageDropdown,
  getChannel: () => channel.value,
  rolloutTargetName: () => rolloutTargetName.value,
  stableBundleName: () => stableBundleName.value,
  rolloutPercentageText: () => rolloutPercentageText.value,
  saveChannelChange: async (key, value) => {
    await saveChannelChange(key as EditableChannelKey, value as any)
  },
  saveChannelChanges,
  askUpdateNotificationAfterBundleChange,
  openSelectRolloutVersion,
  confirmRolloutStart,
})

// One-line answer to "who gets what from this channel", shown above the details.
const channelPlatforms = computed(() => {
  if (!channel.value)
    return []
  return (['ios', 'android', 'electron'] as const)
    .filter(platform => channel.value?.[platform])
    .map(platform => t(`platform-${platform}`))
})

const channelAudience = computed(() => {
  if (channel.value?.public)
    return t('channel-summary-audience-default')
  if (channel.value?.allow_device_self_set)
    return t('channel-summary-audience-self-set')
  return t('channel-summary-audience-assigned')
})

function getAutoUpdateLabel(value: string) {
  switch (value) {
    case 'major':
      return t('major')
    case 'minor':
      return t('minor')
    case 'patch':
      return t('patch')
    case 'version_number':
      return t('metadata')
    case 'none':
      return t('none')
    default:
      return t('none')
  }
}

async function onChangeBundleAlert(event: Event) {
  const select = event.target as HTMLSelectElement
  const value = select.value
  select.value = String(channel.value?.bundle_alert_enabled ?? 'inherit')
  await saveChannelChange('bundle_alert_enabled', value === 'inherit' ? null : value === 'true')
}

async function onSelectAutoUpdate(value: Database['public']['Enums']['disable_update']) {
  if (!canUpdateChannelSettings.value) {
    toast.error(t('no-permission'))
    return false
  }

  if (value === 'version_number') {
    if (!channel.value?.version.min_update_version)
      toast.error(t('metadata-min-ver-not-set'))
  }

  // The page can switch channel during the write: the update, the cache
  // invalidation and the shown value all stay on the channel it started on.
  const channelId = id.value
  const { error } = await capgo
    .from('channels')
    .update({ disable_auto_update: value })
    .eq('id', channelId)

  if (error) {
    console.error(error)
  }
  else {
    // Previews computed under the previous strategy no longer apply.
    invalidateChannelImpact(channelId)
    toast.info(t('cloud-replication-delay'))
    if (stillOnChannel(channelId) && channel.value?.disable_auto_update)
      channel.value.disable_auto_update = value
    // A read started before the save would bring the old strategy back: a
    // forced read supersedes it and refreshes the cached row too.
    if (stillOnChannel(channelId))
      void loadChannel(channelId, true)
  }

  closeAutoUpdateDropdown()
}

const updatePackageOptions = [
  'all',
  'zip',
  'delta',
  'zip_from_builtin',
  'delta_from_builtin',
] as const satisfies Database['public']['Enums']['channel_update_package'][]

function getUpdatePackageLabel(value?: Database['public']['Enums']['channel_update_package'] | null) {
  return getUpdatePackageLabelCopy(t, value)
}

const reviewHoldVersionInput = ref('')
const reviewHoldVersions = computed(() =>
  Array.isArray(channel.value?.review_hold_versions) ? channel.value.review_hold_versions : [],
)

async function addReviewHoldVersion() {
  const current = channel.value
  if (!current || !canUpdateChannelSettings.value)
    return
  const candidate = reviewHoldVersionInput.value.trim()
  if (!candidate || candidate.length > 64 || /\s/.test(candidate)) {
    toast.error(t('review-hold-version-invalid'))
    return
  }
  const existing = reviewHoldVersions.value
  if (existing.includes(candidate)) {
    reviewHoldVersionInput.value = ''
    return
  }
  if (existing.length >= 50) {
    toast.error(t('review-hold-version-limit'))
    return
  }
  const next = [...existing, candidate]
  if (await saveChannelChange('review_hold_versions', next)) {
    reviewHoldVersionInput.value = ''
    toast.success(t('review-hold-version-added', { version: candidate }))
  }
}

async function removeReviewHoldVersion(version: string) {
  const current = channel.value
  if (!current || !canUpdateChannelSettings.value)
    return
  const next = reviewHoldVersions.value.filter(entry => entry !== version)
  if (await saveChannelChange('review_hold_versions', next))
    toast.success(t('review-hold-version-removed', { version }))
}

function getUpdatePackageDescription(value: Database['public']['Enums']['channel_update_package']) {
  return getUpdatePackageDescriptionCopy(t, value)
}

async function onSelectUpdatePackage(value: Database['public']['Enums']['channel_update_package']) {
  await getRolloutConfirmFlows().onSelectUpdatePackage(value)
}

function openLink(url?: string): void {
  if (url) {
    const win = window.open(url, '_blank')
    if (win)
      win.opener = null
  }
}

// Get the platform to use for testing based on channel settings
function getTestPlatform(): 'ios' | 'android' | 'electron' {
  if (!channel.value)
    return 'ios'
  // Prefer iOS if supported, then Android, then Electron
  if (channel.value.ios)
    return 'ios'
  if (channel.value.android)
    return 'android'
  if (channel.value.electron)
    return 'electron'
  return 'ios'
}

// Check if channel can be tested with the fake device data we use
const canTestChannel = computed(() => {
  if (!channel.value)
    return false
  const platform = getTestPlatform()
  // Check if channel allows the platform we're testing with
  const allowsPlatform = platform === 'ios'
    ? channel.value.ios
    : platform === 'android'
      ? channel.value.android
      : channel.value.electron
  const allowsProd = channel.value.allow_prod
  const allowsDevice = channel.value.allow_device
  // Channel must be public OR allow device self-assignment
  const isAccessible = channel.value.public || channel.value.allow_device_self_set
  return allowsPlatform && allowsProd && allowsDevice && isAccessible
})

// Generate a compatible version_name based on channel's version and update strategy
function getCompatibleVersionName(): string {
  if (!channel.value?.version?.name || isInternalVersionName(channel.value.version.name))
    return '1.0.0'

  const channelVersion = channel.value.version.name
  let channelSemver
  try {
    channelSemver = parse(channelVersion)
  }
  catch {
    return '1.0.0'
  }

  const { major, minor, patch } = channelSemver
  const strategy = channel.value.disable_auto_update

  // Generate a version that would trigger an update based on the strategy
  // We want a version slightly lower than the channel version to simulate a device needing an update
  let candidate = channelVersion
  switch (strategy) {
    case 'major':
      // Same major, device can receive update
      candidate = `${major}.0.0`
      break
    case 'minor':
      // Same major.minor, device can receive update
      candidate = `${major}.${minor}.0`
      break
    case 'patch':
      // Same major.minor.patch, device can receive update
      candidate = channelVersion
      break
    case 'version_number':
      // Uses min_update_version, return the min_update_version or channel version
      candidate = channel.value.version.min_update_version || channelVersion
      break
    case 'none':
    default:
      // Any version works, use a lower version to show update available
      candidate = `${major}.${minor}.0`
      break
  }

  const lowerFallback = () => {
    let fallback = '0.0.0-0'
    if (patch > 0)
      fallback = `${major}.${minor}.${patch - 1}`
    else if (minor > 0)
      fallback = `${major}.${minor - 1}.0`
    else if (major > 0)
      fallback = `${major - 1}.0.0`

    try {
      if (greaterOrEqual(parse(fallback), channelSemver))
        return '0.0.0-0'
    }
    catch {
      return '0.0.0-0'
    }

    return fallback
  }

  try {
    if (greaterOrEqual(parse(candidate), channelSemver))
      return lowerFallback()
  }
  catch {
    return lowerFallback()
  }

  return candidate
}

function getChannelCurlCommand() {
  if (!channel.value)
    return ''

  const versionName = getCompatibleVersionName()
  const platform = getTestPlatform()
  const versionOs = platform === 'ios' ? '18.0' : platform === 'android' ? '14' : '10.0'

  // Generate fake device data that fits the /updates endpoint schema
  const requestBody: Record<string, unknown> = {
    app_id: packageId.value,
    device_id: '00000000-0000-0000-0000-000000000000',
    version_name: versionName,
    version_build: versionName,
    version_os: versionOs,
    is_emulator: false,
    is_prod: true,
    platform,
    plugin_version: '8.40.6',
  }

  // Only include defaultChannel if the channel is NOT public (not the default)
  if (!channel.value.public) {
    requestBody.defaultChannel = channel.value.name
  }

  const jsonBody = JSON.stringify(requestBody, null, 2)

  return `curl -X POST '${getConsoleApiHost()}/updates' \\
  -H 'Content-Type: application/json' \\
  -d '${jsonBody}'`
}

async function copyCurlCommand() {
  try {
    const curl = getChannelCurlCommand()
    await navigator.clipboard.writeText(curl)
    toast.success(t('copy-success'))
  }
  catch (error) {
    console.error('Failed to copy curl command:', error)
    toast.error(t('copy-fail'))
  }
}
</script>

<template>
  <div>
    <PageLoader v-if="loading" />
    <div v-else-if="channel">
      <div class="w-full h-full px-4 pt-4 mx-auto mb-8 space-y-5 sm:px-6 lg:px-8 max-w-9xl max-h-fit">
        <PageHeader
          :title="channel.name"
          :help="t('channels-description')"
          :help-label="t('section-intro-question-channels')"
          docs-url="https://capgo.app/docs/live-updates/channels/#channels-in-action"
        >
          <template #badges>
            <span class="px-2 py-0.5 text-xs font-medium rounded-full border border-slate-200 bg-white/80 text-slate-600 dark:border-white/10 dark:bg-white/5 dark:text-slate-300">
              {{ channelAudience }}
            </span>
            <span
              v-if="isDefaultUploadChannel"
              class="px-2 py-0.5 text-xs font-medium rounded-full border border-slate-200 bg-white/80 text-slate-600 dark:border-white/10 dark:bg-white/5 dark:text-slate-300"
              :title="t('channel-default-upload-badge-hint')"
            >
              {{ t('channel-summary-default-upload') }}
            </span>
            <span
              class="px-2 py-0.5 text-xs font-medium rounded-full"
              :class="channelPlatforms.length ? 'border border-slate-200 bg-white/80 text-slate-600 dark:border-white/10 dark:bg-white/5 dark:text-slate-300' : 'bg-amber-100 text-amber-800 dark:bg-amber-900/40 dark:text-amber-200'"
            >
              {{ channelPlatforms.length ? channelPlatforms.join(' · ') : t('channel-summary-no-platform') }}
            </span>
          </template>
          <div v-if="channelPaused || !rolloutIsActive" class="mt-1" data-test="channel-summary">
            <p v-if="channelPaused" class="text-sm font-medium text-amber-800 dark:text-amber-200" data-test="channel-summary-paused">
              {{ t('channel-summary-paused') }}
            </p>
            <p v-else-if="channelOnBuiltin" class="text-sm text-slate-500 dark:text-slate-400">
              {{ t('channel-summary-builtin') }}
            </p>
            <p v-else class="text-sm text-slate-500 dark:text-slate-400">
              {{ t('channel-summary-serves', { bundle: channel.version.name }) }}
            </p>
          </div>
        </PageHeader>
        <dl class="-mx-4 sm:-mx-6 divide-y divide-slate-200 dark:divide-white/10">
          <InfoRow :label="t('name')">
            {{ channel.name }}
          </InfoRow>
          <div v-if="channelPaused" class="px-4 py-4 sm:px-6" data-test="channel-paused-banner">
            <div class="flex gap-3 rounded-md border px-4 py-3 border-amber-300 bg-amber-50 text-amber-900 dark:border-amber-800/70 dark:bg-amber-950/30 dark:text-amber-100">
              <IconWarning class="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
              <div class="min-w-0 space-y-1">
                <p class="text-sm font-semibold">
                  {{ t('channel-paused-banner-title') }}
                </p>
                <p class="text-xs opacity-90">
                  {{ t('channel-paused-banner-hint') }}
                </p>
              </div>
            </div>
          </div>
          <div v-else-if="rolloutIsActive" class="px-4 py-4 sm:px-6">
            <div class="flex gap-3 rounded-md border px-4 py-3" :class="rolloutDeliveryBannerClass">
              <IconWarning class="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
              <div class="min-w-0 space-y-1">
                <p class="text-sm font-semibold">
                  {{ rolloutDeliveryTitle }}
                </p>
                <p class="text-xs opacity-90">
                  {{ rolloutDeliveryHint }}
                </p>
              </div>
            </div>
          </div>
          <!-- Bundle assigned to this channel + channel-wide actions -->
          <div class="flex flex-col gap-3 px-4 py-4 sm:px-6 sm:py-5 lg:flex-row lg:items-center lg:justify-between" data-test="channel-bundle-row">
            <dt class="text-base font-bold leading-5 text-gray-700 dark:text-gray-200 lg:whitespace-nowrap">
              {{ rolloutIsActive ? t('stable-fallback') : t('bundle-assigned-to-this-channel') }}
            </dt>
            <dd class="flex flex-wrap items-center gap-2 lg:justify-end">
              <a
                v-if="!isInternalVersionName(channel.version.name) && channel.version.storage_provider !== 'revert_to_builtin'"
                :href="resolveRouterHref(router, `/app/${route.params.app}/bundle/${channel.version.id}`)"
                class="mr-1 text-base font-bold leading-5 text-blue-600 underline underline-offset-4 dark:text-blue-500"
                @click="handleNavigationClick($event, () => openBundle())"
              >
                {{ channel.version.name }}
              </a>
              <button
                v-else-if="!isInternalVersionName(channel.version.name)"
                type="button"
                class="mr-1 text-base font-bold leading-5 text-blue-600 underline underline-offset-4 dark:text-blue-500"
                @click="openBundle()"
              >
                {{ channel.version.name }}
              </button>
              <span v-else class="mr-1 text-base leading-5 text-slate-700 dark:text-slate-200">{{ t('builtin-bundle') }}</span>
              <span
                v-if="channelPaused"
                class="inline-flex items-center px-2 py-1 mr-1 text-xs font-semibold rounded-md bg-amber-100 text-amber-800 dark:bg-amber-900/40 dark:text-amber-200"
              >
                {{ t('channel-paused-badge') }}
              </span>
              <button
                v-if="showPromoteToChannel"
                type="button"
                class="d-btn d-btn-primary d-btn-sm"
                data-test="promote-to-channel"
                @pointerenter="warmChannelImpact"
                @focus="warmChannelImpact"
                @click="openPromoteToChannel()"
              >
                {{ t('promote-to-channel-button') }}
              </button>
              <button
                type="button"
                class="d-btn d-btn-outline d-btn-sm"
                data-test="channel-change-bundle"
                :disabled="!canPromoteBundle"
                @pointerenter="warmChannelImpact"
                @focus="warmChannelImpact"
                @click="openSelectStableVersion(channelOnBuiltin)"
              >
                {{ t('edit') }}
              </button>
              <button
                type="button"
                class="d-btn d-btn-outline d-btn-sm"
                data-test="channel-pause-toggle"
                :disabled="!canUpdateChannelSettings"
                @click="toggleChannelPause()"
              >
                {{ channelPaused ? t('resume') : t('pause') }}
              </button>
              <button
                type="button"
                class="d-btn d-btn-outline d-btn-error d-btn-sm"
                data-test="channel-revert-builtin"
                :disabled="!canPromoteBundle || (channelOnBuiltin && !rolloutConfigured)"
                @pointerenter="warmChannelImpact"
                @focus="warmChannelImpact"
                @click="handleRevert()"
              >
                {{ t('revert') }}
              </button>
            </dd>
          </div>
          <InfoRow v-if="channel.disable_auto_update === 'version_number'" :label="t('min-update-version')">
            {{ channel.version.min_update_version ?? t('undefined-fail') }}
          </InfoRow>
          <!-- Created At -->
          <InfoRow :label="t('created-at')">
            {{ formatDate(channel.created_at) }}
          </InfoRow>
          <!-- Last Update -->
          <InfoRow :label="t('last-update')">
            {{ formatDate(channel.updated_at) }}
          </InfoRow>
          <!-- Bundle Link -->
          <InfoRow
            v-if="channel.version.link"
            :label="t('bundle-link')"
            :is-link="channel.version.link ? true : false"
            @click="channel.version.link ? openLink(channel.version.link) : null"
          >
            {{ channel.version.link }}
          </InfoRow>
          <!-- Bundle Comment -->
          <InfoRow v-if="channel.version.comment" :label="t('bundle-comment')">
            {{ channel.version.comment }}
          </InfoRow>
          <InfoRow v-if="showRolloutEnableRow" :label="t('progressive-rollout')" :value="t('disabled')">
            <button type="button" class="d-btn d-btn-sm d-btn-outline" data-test="rollout-enable" :disabled="rolloutEnableDisabled" @pointerenter="warmChannelImpact" @focus="warmChannelImpact" @click="enableRollout()">
              {{ t('enable') }}
            </button>
          </InfoRow>
          <div v-if="showRolloutSettings" class="px-4 py-5 sm:px-6">
            <section class="space-y-6" aria-labelledby="rollout-settings-title">
              <div class="space-y-2">
                <div class="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
                  <div class="flex min-w-0 items-center gap-1.5">
                    <h2 id="rollout-settings-title" class="text-base font-semibold text-slate-950 dark:text-white">
                      {{ t('progressive-rollout') }}
                    </h2>
                    <button
                      type="button"
                      class="inline-flex h-8 w-8 items-center justify-center rounded-full text-slate-500 transition-colors hover:bg-slate-100 hover:text-slate-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40 dark:text-slate-300 dark:hover:bg-slate-800 dark:hover:text-slate-100"
                      data-test="rollout-settings-info"
                      :aria-label="t('rollout-settings-info')"
                      @click="openRolloutSettingsInfo()"
                    >
                      <IconInformation class="h-4 w-4" aria-hidden="true" />
                    </button>
                  </div>
                  <div class="flex min-w-0 flex-wrap items-center justify-end gap-2">
                    <p class="mr-1 text-sm text-slate-600 dark:text-slate-300">
                      <span>{{ t('rollout-target') }}:</span>
                      <span class="ml-1 font-semibold text-slate-900 dark:text-white">{{ channel?.rollout_version_info?.name ?? t('not-configured') }}</span>
                    </p>
                    <button type="button" class="d-btn d-btn-outline d-btn-sm" data-test="rollout-change-target" :disabled="!canPromoteBundle" @pointerenter="warmChannelImpact" @focus="warmChannelImpact" @click="openSelectRolloutVersion()">
                      {{ t('edit') }}
                    </button>
                    <button type="button" class="d-btn d-btn-outline d-btn-sm" :disabled="rolloutPauseDisabled" @click="toggleRolloutPause()">
                      {{ channel.rollout_paused_at ? t('resume') : t('pause') }}
                    </button>
                    <button type="button" class="d-btn d-btn-primary d-btn-sm" :disabled="rolloutTargetActionsDisabled" @click="promoteRollout()">
                      {{ t('promote') }}
                    </button>
                    <button type="button" class="d-btn d-btn-outline d-btn-error d-btn-sm" data-test="rollout-revert" :disabled="rolloutTargetActionsDisabled" @click="rollbackRollout()">
                      {{ t('revert') }}
                    </button>
                  </div>
                </div>
                <p v-if="channel.rollout_pause_reason" class="text-xs text-amber-700 dark:text-amber-300">
                  {{ channel.rollout_pause_reason }}
                </p>
              </div>

              <div class="space-y-3">
                <div class="h-1.5 overflow-hidden rounded-full bg-slate-100 dark:bg-slate-900">
                  <div class="h-full rounded-full transition-[width] duration-200" :class="rolloutProgressClass" :style="rolloutProgressStyle" />
                </div>

                <div class="grid items-end gap-3 sm:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto]">
                  <div class="space-y-1.5">
                    <label for="rollout-percentage-input" class="block text-xs font-medium text-slate-500 dark:text-slate-400">{{ t('rollout-percentage') }}</label>
                    <p class="text-xs text-slate-500 dark:text-slate-400">
                      {{ t('rollout-percentage-placeholder') }}
                    </p>
                    <div v-if="!editingRolloutSettings" class="min-h-11 font-semibold text-slate-900 dark:text-white">
                      {{ rolloutPercentageText }}
                    </div>
                    <div v-else class="flex min-h-11 items-center rounded-md border border-slate-200 bg-white px-3 focus-within:border-sky-400 focus-within:ring-2 focus-within:ring-sky-100 dark:border-slate-700 dark:bg-slate-900 dark:focus-within:border-sky-700 dark:focus-within:ring-sky-950">
                      <input
                        id="rollout-percentage-input"
                        ref="rolloutPercentageInput"
                        v-model="rolloutPercentageDraft"
                        class="w-full bg-transparent text-sm font-medium text-slate-900 outline-none disabled:cursor-not-allowed disabled:opacity-40 dark:text-white"
                        type="number"
                        min="0"
                        max="100"
                        step="0.01"
                        :placeholder="t('rollout-percentage-placeholder')"
                        :aria-label="t('rollout-percentage')"
                        :disabled="rolloutControlsDisabled"
                        @keydown.enter.prevent="applyRolloutSettings()"
                        @keydown.escape.prevent="cancelEditRolloutSettings()"
                      >
                      <span class="text-sm text-slate-400 dark:text-slate-500">%</span>
                    </div>
                  </div>
                  <div class="space-y-1.5">
                    <label for="rollout-cache-ttl-input" class="block text-xs font-medium text-slate-500 dark:text-slate-400">{{ t('cache-ttl-seconds') }}</label>
                    <p class="text-xs text-slate-500 dark:text-slate-400">
                      {{ t('cache-ttl-placeholder') }}
                    </p>
                    <div v-if="!editingRolloutSettings" class="min-h-11 font-semibold text-slate-900 dark:text-white">
                      {{ rolloutCacheTtlText }}
                    </div>
                    <div v-else class="flex min-h-11 items-center rounded-md border border-slate-200 bg-white px-3 focus-within:border-sky-400 focus-within:ring-2 focus-within:ring-sky-100 dark:border-slate-700 dark:bg-slate-900 dark:focus-within:border-sky-700 dark:focus-within:ring-sky-950">
                      <input
                        id="rollout-cache-ttl-input"
                        v-model="rolloutCacheTtlDraft"
                        class="w-full bg-transparent text-sm font-medium text-slate-900 outline-none disabled:cursor-not-allowed disabled:opacity-40 dark:text-white"
                        type="number"
                        min="60"
                        max="31536000"
                        step="60"
                        :placeholder="t('cache-ttl-placeholder')"
                        :aria-label="t('cache-ttl-seconds')"
                        :disabled="rolloutControlsDisabled"
                        @keydown.enter.prevent="applyRolloutSettings()"
                        @keydown.escape.prevent="cancelEditRolloutSettings()"
                      >
                      <span v-if="rolloutCacheTtlDraftHuman" class="shrink-0 pl-2 text-sm text-slate-400 dark:text-slate-500">{{ rolloutCacheTtlDraftHuman }}</span>
                    </div>
                  </div>
                  <div class="flex flex-wrap justify-end gap-2">
                    <button
                      v-if="editingRolloutSettings"
                      type="button"
                      class="d-btn d-btn-ghost d-btn-sm"
                      @click="cancelEditRolloutSettings()"
                    >
                      {{ t('button-cancel') }}
                    </button>
                    <button
                      type="button"
                      class="d-btn d-btn-outline d-btn-sm"
                      data-test="rollout-settings-edit"
                      :disabled="rolloutControlsDisabled || (editingRolloutSettings && !rolloutSettingsDraftChanged)"
                      @click="editingRolloutSettings ? applyRolloutSettings() : startEditRolloutSettings()"
                    >
                      {{ editingRolloutSettings ? t('apply') : t('edit') }}
                    </button>
                  </div>
                </div>
              </div>

              <div class="border-t border-slate-200 pt-5 dark:border-slate-700/80">
                <div class="mb-4 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                  <div class="flex items-center gap-1.5">
                    <h3 class="text-sm font-semibold text-slate-900 dark:text-white">
                      {{ t('auto-pause') }}
                    </h3>
                    <button
                      type="button"
                      class="inline-flex h-8 w-8 items-center justify-center rounded-full text-slate-500 transition-colors hover:bg-slate-100 hover:text-slate-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40 dark:text-slate-300 dark:hover:bg-slate-800 dark:hover:text-slate-100"
                      data-test="auto-pause-info"
                      :aria-label="t('auto-pause-info')"
                      @click="openAutoPauseInfo()"
                    >
                      <IconInformation class="h-4 w-4" aria-hidden="true" />
                    </button>
                  </div>
                  <div class="flex flex-wrap items-center gap-2">
                    <label class="inline-flex min-h-11 items-center gap-3 text-sm font-medium text-slate-700 dark:text-slate-200">
                      <input
                        class="d-toggle d-toggle-sm"
                        type="checkbox"
                        :checked="channel.auto_pause_enabled"
                        :disabled="rolloutControlsDisabled"
                        @change="saveChannelToggle('auto_pause_enabled', !channel.auto_pause_enabled)"
                      >
                      <span>{{ channel.auto_pause_enabled ? t('enabled') : t('disabled') }}</span>
                    </label>
                    <template v-if="channel.auto_pause_enabled">
                      <button
                        v-if="editingAutoPause"
                        type="button"
                        class="d-btn d-btn-ghost d-btn-sm"
                        @click="cancelEditAutoPause()"
                      >
                        {{ t('button-cancel') }}
                      </button>
                      <button
                        type="button"
                        class="d-btn d-btn-outline d-btn-sm"
                        data-test="auto-pause-edit"
                        :disabled="rolloutControlsDisabled"
                        @click="editingAutoPause ? applyAutoPauseSettings() : startEditAutoPause()"
                      >
                        {{ editingAutoPause ? t('apply') : t('edit') }}
                      </button>
                    </template>
                  </div>
                </div>

                <div v-if="channel.auto_pause_enabled" class="grid w-full gap-3 text-left sm:grid-cols-2 xl:grid-cols-4">
                  <div class="space-y-1.5">
                    <label for="auto-pause-failure-rate" class="block text-xs font-medium text-slate-500 dark:text-slate-400">{{ t('failure-rate-bps') }}</label>
                    <p class="text-xs text-slate-500 dark:text-slate-400">
                      {{ t('failure-rate-placeholder') }}
                    </p>
                    <div v-if="!editingAutoPause" class="min-h-11 font-semibold text-slate-900 dark:text-white">
                      {{ displayOptionalNumber(channel.auto_pause_failure_rate_bps) }}
                    </div>
                    <input
                      v-else
                      id="auto-pause-failure-rate"
                      v-model="autoPauseDraft.failureRateBps"
                      :class="fieldInputClass"
                      type="number"
                      min="0"
                      max="10000"
                      :placeholder="t('failure-rate-placeholder')"
                      :aria-label="t('failure-rate-bps')"
                      :disabled="rolloutControlsDisabled"
                    >
                  </div>
                  <div class="space-y-1.5">
                    <label for="auto-pause-action" class="block text-xs font-medium text-slate-500 dark:text-slate-400">{{ t('auto-pause-action') }}</label>
                    <p class="text-xs text-slate-500 dark:text-slate-400">
                      {{ t('auto-pause-action-placeholder') }}
                    </p>
                    <div v-if="!editingAutoPause" class="min-h-11 font-semibold text-slate-900 dark:text-white">
                      {{ autoPauseActionLabel(channel.auto_pause_action) }}
                    </div>
                    <select
                      v-else
                      id="auto-pause-action"
                      v-model="autoPauseDraft.action"
                      :class="fieldInputClass"
                      :aria-label="t('auto-pause-action')"
                      :disabled="rolloutControlsDisabled"
                    >
                      <option value="pause">
                        {{ t('pause') }}
                      </option>
                      <option value="rollback">
                        {{ t('rollback') }}
                      </option>
                      <option value="notify">
                        {{ t('notify') }}
                      </option>
                    </select>
                  </div>
                  <div class="space-y-1.5">
                    <label for="auto-pause-window" class="block text-xs font-medium text-slate-500 dark:text-slate-400">{{ t('window-minutes') }}</label>
                    <p class="text-xs text-slate-500 dark:text-slate-400">
                      {{ t('window-minutes-placeholder') }}
                    </p>
                    <div v-if="!editingAutoPause" class="min-h-11 font-semibold text-slate-900 dark:text-white">
                      {{ channel.auto_pause_window_minutes }}
                    </div>
                    <input
                      v-else
                      id="auto-pause-window"
                      v-model="autoPauseDraft.windowMinutes"
                      :class="fieldInputClass"
                      type="number"
                      min="1"
                      max="10080"
                      :placeholder="t('window-minutes-placeholder')"
                      :aria-label="t('window-minutes')"
                      :disabled="rolloutControlsDisabled"
                    >
                  </div>
                  <div class="space-y-1.5">
                    <label for="auto-pause-confidence" class="block text-xs font-medium text-slate-500 dark:text-slate-400">{{ t('confidence') }}</label>
                    <p class="text-xs text-slate-500 dark:text-slate-400">
                      {{ t('confidence-placeholder') }}
                    </p>
                    <div v-if="!editingAutoPause" class="min-h-11 font-semibold text-slate-900 dark:text-white">
                      {{ channel.auto_pause_confidence }}
                    </div>
                    <input
                      v-else
                      id="auto-pause-confidence"
                      v-model="autoPauseDraft.confidence"
                      :class="fieldInputClass"
                      type="number"
                      min="0.0001"
                      max="0.9999"
                      step="0.0001"
                      :placeholder="t('confidence-placeholder')"
                      :aria-label="t('confidence')"
                      :disabled="rolloutControlsDisabled"
                    >
                  </div>
                  <div class="space-y-1.5">
                    <label for="auto-pause-min-attempts" class="block text-xs font-medium text-slate-500 dark:text-slate-400">{{ t('min-attempts') }}</label>
                    <p class="text-xs text-slate-500 dark:text-slate-400">
                      {{ t('min-attempts-placeholder') }}
                    </p>
                    <div v-if="!editingAutoPause" class="min-h-11 font-semibold text-slate-900 dark:text-white">
                      {{ displayOptionalNumber(channel.auto_pause_min_attempts) }}
                    </div>
                    <input
                      v-else
                      id="auto-pause-min-attempts"
                      v-model="autoPauseDraft.minAttempts"
                      :class="fieldInputClass"
                      type="number"
                      min="0"
                      :placeholder="t('min-attempts-placeholder')"
                      :aria-label="t('min-attempts')"
                      :disabled="rolloutControlsDisabled"
                    >
                  </div>
                  <div class="space-y-1.5">
                    <label for="auto-pause-min-failures" class="block text-xs font-medium text-slate-500 dark:text-slate-400">{{ t('min-failures') }}</label>
                    <p class="text-xs text-slate-500 dark:text-slate-400">
                      {{ t('min-failures-placeholder') }}
                    </p>
                    <div v-if="!editingAutoPause" class="min-h-11 font-semibold text-slate-900 dark:text-white">
                      {{ displayOptionalNumber(channel.auto_pause_min_failures) }}
                    </div>
                    <input
                      v-else
                      id="auto-pause-min-failures"
                      v-model="autoPauseDraft.minFailures"
                      :class="fieldInputClass"
                      type="number"
                      min="0"
                      :placeholder="t('min-failures-placeholder')"
                      :aria-label="t('min-failures')"
                      :disabled="rolloutControlsDisabled"
                    >
                  </div>
                  <div class="space-y-1.5">
                    <label for="auto-pause-cooldown" class="block text-xs font-medium text-slate-500 dark:text-slate-400">{{ t('cooldown-minutes') }}</label>
                    <p class="text-xs text-slate-500 dark:text-slate-400">
                      {{ t('cooldown-minutes-placeholder') }}
                    </p>
                    <div v-if="!editingAutoPause" class="min-h-11 font-semibold text-slate-900 dark:text-white">
                      {{ channel.auto_pause_cooldown_minutes }}
                    </div>
                    <input
                      v-else
                      id="auto-pause-cooldown"
                      v-model="autoPauseDraft.cooldownMinutes"
                      :class="fieldInputClass"
                      type="number"
                      min="0"
                      max="10080"
                      :placeholder="t('cooldown-minutes-placeholder')"
                      :aria-label="t('cooldown-minutes')"
                      :disabled="rolloutControlsDisabled"
                    >
                  </div>
                </div>
              </div>
            </section>
          </div>
          <InfoRow :label="t('channel-is-public')">
            <div class="flex items-center justify-end w-full gap-3 text-right">
              <span
                class="inline-flex items-center px-2 py-1 text-xs font-semibold rounded-md"
                :class="channel?.public
                  ? 'bg-emerald-100 text-emerald-800 dark:bg-emerald-900/40 dark:text-emerald-200'
                  : 'bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-200'"
              >
                {{ channel?.public ? t('channel-default-active') : t('channel-default-inactive') }}
              </span>
              <button
                type="button"
                class="text-sm font-medium text-blue-600 underline dark:text-blue-400 hover:text-blue-500 decoration-dotted dark:hover:text-blue-300"
                @click="goToDefaultChannelSettings"
              >
                {{ t('manage-default-channel') }}
              </button>
              <div class="relative inline-flex group">
                <IconInformation class="w-4 h-4 transition-colors text-slate-400 cursor-help dark:text-slate-400 dark:group-hover:text-slate-200 group-hover:text-slate-600" />
                <div class="absolute right-0 w-56 px-3 py-2 mb-2 text-xs text-white transition-opacity duration-150 bg-gray-800 rounded-lg shadow-lg opacity-0 pointer-events-none bottom-full group-hover:opacity-100">
                  {{ t('channel-default-moved-info') }}
                  <div class="absolute w-2 h-2 rotate-45 bg-gray-800 -bottom-1 right-2" />
                </div>
              </div>
            </div>
          </InfoRow>
          <InfoRow :label="t('default-upload-channel')">
            <div class="flex items-center justify-end w-full gap-3 text-right">
              <span
                class="inline-flex items-center px-2 py-1 text-xs font-semibold rounded-md"
                :class="isDefaultUploadChannel
                  ? 'bg-azure-500/10 text-blue-700 ring-1 ring-azure-500/30 dark:text-azure-300'
                  : 'bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-200'"
              >
                {{ isDefaultUploadChannel ? t('channel-default-upload-active') : t('channel-default-upload-inactive') }}
              </span>
              <button
                type="button"
                class="text-sm font-medium text-blue-600 underline dark:text-blue-400 hover:text-blue-500 decoration-dotted dark:hover:text-blue-300"
                @click="goToDefaultChannelSettings"
              >
                {{ t('manage-default-channel') }}
              </button>
            </div>
          </InfoRow>
          <InfoRow
            v-for="platform in ['ios', 'android', 'electron'] as const"
            :key="platform"
            :label="t(`platform-${platform}`)"
          >
            <Toggle
              :value="channel?.[platform]"
              @change="saveChannelToggle(platform, !channel?.[platform])"
            />
          </InfoRow>
          <InfoRow :label="t('bundle-incompatible-alert')">
            <select
              :aria-label="t('bundle-incompatible-alert')"
              :disabled="!canUpdateChannelSettings"
              :value="String(channel.bundle_alert_enabled ?? 'inherit')"
              class="d-select d-select-bordered d-select-sm"
              @change="onChangeBundleAlert"
            >
              <option value="inherit">
                {{ t('bundle-alert-inherit') }}
              </option>
              <option value="true">
                {{ t('enabled') }}
              </option>
              <option value="false">
                {{ t('disabled') }}
              </option>
            </select>
          </InfoRow>
          <InfoRow :label="t('disable-auto-downgra')">
            <Toggle
              :value="channel?.disable_auto_update_under_native"
              @change="saveChannelToggle('disable_auto_update_under_native', !channel?.disable_auto_update_under_native)"
            />
          </InfoRow>
          <InfoRow :label="t('review-hold-versions')">
            <div class="flex flex-col items-end gap-2 w-full max-w-md ml-auto">
              <div class="flex items-center justify-end gap-2 w-full">
                <input
                  v-model="reviewHoldVersionInput"
                  type="text"
                  :disabled="!canUpdateChannelSettings"
                  :placeholder="t('review-hold-version-placeholder')"
                  :aria-label="t('review-hold-versions')"
                  class="d-input d-input-bordered d-input-sm w-40"
                  @keyup.enter="addReviewHoldVersion"
                >
                <button
                  type="button"
                  class="d-btn d-btn-outline d-btn-sm"
                  :disabled="!canUpdateChannelSettings || !reviewHoldVersionInput.trim()"
                  @click="addReviewHoldVersion"
                >
                  {{ t('review-hold-add') }}
                </button>
              </div>
              <div v-if="reviewHoldVersions.length > 0" class="flex flex-wrap justify-end gap-1.5">
                <span
                  v-for="heldVersion in reviewHoldVersions"
                  :key="heldVersion"
                  class="d-badge d-badge-outline gap-1.5 py-2.5 font-mono text-xs"
                >
                  {{ heldVersion }}
                  <button
                    v-if="canUpdateChannelSettings"
                    type="button"
                    class="hover:text-error cursor-pointer"
                    :aria-label="t('review-hold-remove', { version: heldVersion })"
                    @click="removeReviewHoldVersion(heldVersion)"
                  >
                    ×
                  </button>
                </span>
              </div>
              <p class="text-xs text-right text-gray-500 dark:text-gray-400">
                {{ t('review-hold-versions-help') }}
              </p>
            </div>
          </InfoRow>
          <InfoRow :label="t('disableAutoUpdateToMajor')">
            <div class="flex flex-col items-end gap-2">
              <details ref="autoUpdateDropdown" class="d-dropdown d-dropdown-end">
                <summary class="d-btn d-btn-outline d-btn-sm">
                  <span>{{ getAutoUpdateLabel(channel.disable_auto_update) }}</span>
                  <IconDown class="w-4 h-4 ml-1 fill-current" />
                </summary>
                <ul class="w-48 p-2 bg-white shadow d-dropdown-content dark:bg-base-200 rounded-box z-1">
                  <li class="block px-1 rounded-lg hover:bg-gray-100 dark:hover:bg-gray-600">
                    <a
                      class="block px-3 py-2 text-gray-900 dark:text-white"
                      @click="onSelectAutoUpdate('major')"
                    >
                      {{ t('major') }}
                    </a>
                  </li>
                  <li class="block px-1 rounded-lg hover:bg-gray-100 dark:hover:bg-gray-600">
                    <a
                      class="block px-3 py-2 text-gray-900 dark:text-white"
                      @click="onSelectAutoUpdate('minor')"
                    >
                      {{ t('minor') }}
                    </a>
                  </li>
                  <li class="block px-1 rounded-lg hover:bg-gray-100 dark:hover:bg-gray-600">
                    <a
                      class="block px-3 py-2 text-gray-900 dark:text-white"
                      @click="onSelectAutoUpdate('patch')"
                    >
                      {{ t('patch') }}
                    </a>
                  </li>
                  <li class="block px-1 rounded-lg hover:bg-gray-100 dark:hover:bg-gray-600">
                    <a
                      class="block px-3 py-2 text-gray-900 dark:text-white"
                      @click="onSelectAutoUpdate('version_number')"
                    >
                      {{ t('metadata') }}
                    </a>
                  </li>
                  <li class="block px-1 rounded-lg hover:bg-gray-100 dark:hover:bg-gray-600">
                    <a
                      class="block px-3 py-2 text-gray-900 dark:text-white"
                      @click="onSelectAutoUpdate('none')"
                    >
                      {{ t('none') }}
                    </a>
                  </li>
                </ul>
              </details>
              <a
                href="https://capgo.app/semver_tester/"
                target="_blank"
                rel="noopener noreferrer"
                class="inline-flex items-center gap-1 text-xs font-medium text-blue-600 transition-colors dark:text-blue-400 hover:text-blue-500 dark:hover:text-blue-300"
                :aria-label="t('version-rules-tester-description')"
                :title="t('version-rules-tester-description')"
              >
                {{ t('version-rules-tester') }}
                <IconExternalLink class="w-3.5 h-3.5" />
              </a>
            </div>
          </InfoRow>
          <InfoRow :label="t('update-package')">
            <div class="flex items-center justify-end w-full gap-2">
              <details ref="updatePackageDropdown" class="d-dropdown d-dropdown-end">
                <summary class="d-btn d-btn-outline d-btn-sm">
                  <span>{{ getUpdatePackageLabel(channel.update_package) }}</span>
                  <IconDown class="w-4 h-4 ml-1 fill-current" />
                </summary>
                <ul class="w-80 max-h-96 overflow-y-auto p-2 bg-white shadow d-dropdown-content dark:bg-base-200 rounded-box z-50">
                  <li
                    v-for="option in updatePackageOptions"
                    :key="option"
                    class="block px-1 rounded-lg hover:bg-gray-100 dark:hover:bg-gray-600"
                  >
                    <button
                      type="button"
                      class="block w-full px-3 py-2 text-left text-gray-900 dark:text-white"
                      :class="{ 'bg-sky-50 dark:bg-sky-950/40': channel.update_package === option }"
                      @click="onSelectUpdatePackage(option)"
                    >
                      <span class="block text-sm font-medium">{{ getUpdatePackageLabel(option) }}</span>
                      <span class="mt-0.5 block text-xs leading-snug text-slate-500 dark:text-slate-400">{{ getUpdatePackageDescription(option) }}</span>
                    </button>
                  </li>
                </ul>
              </details>
              <button
                type="button"
                class="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-slate-500 transition-colors hover:bg-slate-100 hover:text-slate-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/40 dark:text-slate-300 dark:hover:bg-slate-800 dark:hover:text-slate-100"
                data-test="update-package-info"
                :aria-label="t('update-package-info')"
                @click="openUpdatePackageInfo()"
              >
                <IconInformation class="h-4 w-4" aria-hidden="true" />
              </button>
            </div>
          </InfoRow>
          <InfoRow :label="t('allow-dev-build')">
            <Toggle
              :value="channel?.allow_dev"
              @change="saveChannelToggle('allow_dev', !channel?.allow_dev)"
            />
          </InfoRow>
          <InfoRow :label="t('allow-prod-build')">
            <Toggle
              :value="channel?.allow_prod"
              @change="saveChannelToggle('allow_prod', !channel?.allow_prod)"
            />
          </InfoRow>
          <InfoRow :label="t('allow-emulator')">
            <Toggle
              :value="channel?.allow_emulator"
              @change="saveChannelToggle('allow_emulator', !channel?.allow_emulator)"
            />
          </InfoRow>
          <InfoRow :label="t('allow-physical-device')">
            <Toggle
              :value="channel?.allow_device"
              @change="saveChannelToggle('allow_device', !channel?.allow_device)"
            />
          </InfoRow>
          <InfoRow :label="t('allow-device-to-self')">
            <Toggle
              :value="channel?.allow_device_self_set"
              @change="saveChannelToggle('allow_device_self_set', !channel?.allow_device_self_set)"
            />
          </InfoRow>
        </dl>

        <!-- Debug API Section -->
        <div class="overflow-hidden bg-white border shadow-xs rounded-xl border-slate-200 dark:bg-slate-800/60 dark:border-white/10">
          <button
            type="button"
            class="flex items-center justify-between w-full px-6 py-4 transition-colors dark:hover:bg-slate-700/50 hover:bg-slate-50"
            @click="showDebugSection = !showDebugSection"
          >
            <div class="flex items-center gap-2">
              <IconCode class="w-5 h-5 text-slate-600 dark:text-slate-300" />
              <span class="font-medium text-slate-700 dark:text-slate-200">{{ t('debug-channel-api-request') }}</span>
            </div>
            <IconDown
              class="w-5 h-5 transition-transform text-slate-600 dark:text-slate-300"
              :class="{ 'rotate-180': showDebugSection }"
            />
          </button>

          <div v-if="showDebugSection" class="px-6 pb-4">
            <!-- Warning if channel cannot be tested -->
            <div v-if="!canTestChannel" class="flex items-start gap-3 p-3 mb-4 rounded-lg bg-amber-50 dark:bg-amber-900/20">
              <IconWarning class="flex-shrink-0 w-5 h-5 mt-0.5 text-amber-600 dark:text-amber-400" />
              <p class="text-sm text-amber-800 dark:text-amber-200">
                {{ t('debug-channel-api-warning') }}
              </p>
            </div>

            <div class="relative">
              <pre class="p-4 overflow-x-auto text-sm rounded-lg bg-slate-900 text-slate-100"><code>{{ getChannelCurlCommand() }}</code></pre>
              <button
                type="button"
                class="absolute p-2 transition-colors rounded top-2 right-2 hover:bg-slate-700"
                :title="t('copy-curl')"
                @click="copyCurlCommand"
              >
                <IconCopy class="w-4 h-4 text-slate-300" />
              </button>
            </div>
            <p class="mt-2 text-sm text-slate-600 dark:text-slate-400">
              {{ t('debug-channel-api-description') }}
            </p>
            <p class="mt-1 text-xs text-slate-500 dark:text-slate-500 italic">
              {{ t('debug-channel-api-tip') }}
            </p>
          </div>
        </div>
      </div>
    </div>
    <EmptyState
      v-else
      :icon="IconAlertCircle"
      icon-class="text-red-500"
      :title="t('channel-not-found')"
      :description="t('channel-not-found-description')"
    >
      <template #action>
        <a
          :href="resolveRouterHref(router, `/app/${packageId}/channels`)"
          class="mt-4 text-white d-btn d-btn-primary"
          @click="handleNavigationClick($event, () => router.push(`/app/${packageId}/channels`))"
        >
          {{ t('back-to-channels') }}
        </a>
      </template>
    </EmptyState>
    <!-- Teleport Content for Promote To Channel Dialog -->
    <Teleport v-if="dialogStore.showDialog && dialogStore.dialogOptions?.id === promoteDialogId" defer to="#dialog-v2-content">
      <fieldset class="w-full space-y-2" data-test="promote-channel-targets">
        <legend class="mb-2 text-sm text-gray-600 dark:text-gray-400">
          {{ t('promote-channel-pick-target') }}
        </legend>
        <label
          v-for="target in promoteTargets"
          :key="target.id"
          class="flex items-center gap-3 p-3 border rounded-lg cursor-pointer transition-colors"
          :class="promoteTargetId === target.id
            ? 'border-primary bg-primary/5 dark:border-primary-500 dark:bg-primary/10'
            : 'border-gray-300 hover:bg-gray-50 dark:border-gray-600 dark:hover:bg-gray-700'"
        >
          <input
            v-model="promoteTargetId"
            type="radio"
            name="promote-target"
            class="d-radio d-radio-sm d-radio-primary"
            :value="target.id"
          >
          <span class="flex-1 min-w-0">
            <span class="block font-medium truncate">{{ target.name }}</span>
            <span class="block text-sm text-gray-600 truncate dark:text-gray-400">
              {{ t('promote-channel-current-bundle', { bundle: target.versionName ?? t('not-configured') }) }}
            </span>
            <span v-if="target.rolloutActive" class="block text-xs text-amber-700 dark:text-amber-300">
              {{ t('promote-channel-rollout-cleared') }}
            </span>
          </span>
          <span
            v-if="target.isDefault"
            class="px-2 py-0.5 text-xs font-medium rounded-md bg-sky-100 text-sky-800 dark:bg-sky-900/40 dark:text-sky-200"
          >
            {{ t('channel-default-badge') }}
          </span>
          <span v-if="target.versionName === channel?.version?.name" class="text-xs text-gray-500 dark:text-gray-400">
            {{ t('promote-channel-already-serving') }}
          </span>
        </label>
      </fieldset>
    </Teleport>
    <!-- Teleport Content for Bundle Link Dialog -->
    <Teleport v-if="dialogStore.showDialog && dialogStore.dialogOptions?.title === t('bundle-management')" defer to="#dialog-v2-content">
      <div class="w-full space-y-4">
        <div class="text-left">
          <p class="mb-4 text-sm text-gray-600 dark:text-gray-400">
            {{ bundleLinkMode === 'rollout' ? t('search-and-select-a-different-bundle') : t('select-bundle-action-for-channel') }}
          </p>
        </div>

        <!-- Search Input (only when in search mode) -->
        <div v-if="bundleLinkSearchMode" class="mb-6">
          <FormField
            v-model="bundleLinkSearchVal"
            :prefix-icon="IconSearch"
            enterkeyhint="send"
            :placeholder="t('search-versions')"
            :aria-label="t('search-versions')"
            outer-class="mb-0! w-full"
          />
        </div>

        <div class="space-y-3">
          <!-- Current Bundle Info -->
          <div class="flex flex-col gap-1 px-1">
            <div class="text-sm font-medium text-gray-500 dark:text-gray-400">
              {{ bundleLinkMode === 'rollout' ? t('current-rollout-target') : t('current-bundle') }}
            </div>
            <div class="flex items-center gap-2 text-base font-semibold text-gray-900 dark:text-white">
              <div class="w-2 h-2 bg-green-500 rounded-full animate-pulse" />
              {{ bundleLinkMode === 'rollout' ? (channel?.rollout_version_info?.name || t('not-configured')) : (currentChannelVersion?.name || t('unknown')) }}
            </div>
          </div>

          <p
            v-if="bundleLinkSearchMode && !bundleLinkLoading && bundleLinkVersions.length === 0"
            class="px-1 text-sm text-gray-500 dark:text-gray-400"
            data-test="bundle-picker-empty"
          >
            {{ t('no-versions-found') }}
          </p>

          <!-- Available Versions (when in search mode) -->
          <div v-if="bundleLinkSearchMode && bundleLinkVersions.length > 0" class="space-y-2">
            <h4 class="text-sm font-medium text-gray-700 dark:text-gray-300">
              {{ t('available-versions') }}
            </h4>
            <button
              v-for="version in bundleLinkVersions"
              :key="version.id"
              type="button"
              class="block w-full p-3 text-left border border-gray-300 rounded-lg cursor-pointer dark:border-gray-600 hover:bg-gray-50 dark:hover:bg-gray-700"
              @click="handleVersionLink(version)"
            >
              <span class="flex items-center justify-between">
                <span class="block">
                  <span class="block font-medium">
                    {{ version.name }}
                  </span>
                  <span class="block text-sm text-gray-600 dark:text-gray-400">
                    {{ t('created') }}: {{ version.created_at ? formatLocalDate(version.created_at) : t('unknown') }}
                  </span>
                </span>
                <span class="block text-blue-600 dark:text-blue-400">
                  <IconArrowRight class="size-5" />
                </span>
              </span>
            </button>
          </div>

          <!-- Action Cards (when not in search mode) -->
          <div v-if="showSearchAndActions" class="space-y-3">
            <!-- Link New Bundle -->
            <button
              type="button"
              class="block w-full p-3 text-left border border-gray-300 rounded-lg cursor-pointer dark:border-gray-600 hover:bg-gray-50 dark:hover:bg-gray-700"
              @click="bundleLinkSearchMode = true"
            >
              <span class="flex items-center justify-between">
                <span class="block">
                  <span class="block font-medium">
                    {{ t('link-new-bundle') }}
                  </span>
                  <span class="block text-sm text-gray-600 dark:text-gray-400">
                    {{ t('search-and-select-a-different-bundle') }}
                  </span>
                </span>
                <span class="block text-blue-600 dark:text-blue-400">
                  <IconPackage class="size-5" />
                </span>
              </span>
            </button>

            <!-- Unlink Bundle -->
            <button
              type="button"
              class="block w-full p-3 text-left border border-gray-300 rounded-lg cursor-pointer dark:border-gray-600 hover:bg-gray-50 dark:hover:bg-gray-700"
              @click="handleUnlink"
            >
              <span class="flex items-center justify-between">
                <span class="block">
                  <span class="block font-medium">
                    {{ t('unlink-bundle') }}
                  </span>
                  <span class="block text-sm text-gray-600 dark:text-gray-400">
                    {{ t('remove-bundle-from-this-channel') }}
                  </span>
                </span>
                <span class="block text-orange-600 dark:text-orange-400">
                  <IconLinkSlash class="size-5" />
                </span>
              </span>
            </button>

            <!-- Revert to Built-in -->
            <button
              type="button"
              class="block w-full p-3 text-left border border-red-300 rounded-lg cursor-pointer dark:border-red-600 hover:bg-red-50 dark:hover:bg-red-900/20"
              @click="handleRevert"
            >
              <span class="flex items-center justify-between">
                <span class="block">
                  <span class="block font-medium text-red-600 dark:text-red-400">
                    {{ t('revert-to-builtin') }}
                  </span>
                  <span class="block text-sm text-red-500 dark:text-red-300">
                    {{ t('revert-channel-to-built-in-version') }}
                  </span>
                </span>
                <span class="block text-red-600 dark:text-red-400">
                  <IconWarning class="size-5" />
                </span>
              </span>
            </button>
          </div>

          <!-- Empty state for search -->
          <div v-if="bundleLinkSearchMode && bundleLinkVersions.length === 0" class="py-8 text-center text-gray-500 dark:text-gray-400">
            <div class="mb-2 text-4xl">
              <IconSearch class="mx-auto size-9" />
            </div>
            <div class="font-medium">
              {{ t('no-versions-found') }}
            </div>
            <div class="mt-1 text-sm">
              {{ t('try-a-different-search-term') }}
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
