import type { OptionsSetChannel } from '../schemas/channel'
import type { ChannelInsert } from '../types/api'
import type { Compatibility } from '../utils'
import { intro, log, outro } from '@clack/prompts'
import { check2FAComplianceForApp, checkAppExistsAndHasPermissionOrgErr } from '../api/app'
import { findChannel } from '../api/channels'
import { getLatestAppVersion, getVersionData, getVersionDataById } from '../api/versions'
import { sendUpdateNotificationsForChannels } from '../notifications/send-update'
import { printPreviewQrForResolvedTarget, resolveChannelPreviewTarget } from '../preview/qr'
import { CliUserError } from '../shared/cli-user-error'
import { formatTable } from '../terminal-table'
import { channelUpdatePackageCliError, checkCompatibilityNativePackages, createCapgoClient, findSavedKey, getAppId, getBundleVersion, getCapgoCliHttpStatus, getCompatibilityDetails, getConfig, getOrganizationId, invokeCapgoCliApi, isCompatible, readCapgoCliApiErrorPayload, resolveUserIdFromApiKey, sendEvent } from '../utils'

/**
 * Display a compatibility table for the given packages
 */
function displayCompatibilityTable(packages: Compatibility[]) {
  const rows = packages.map((entry) => {
    const details = getCompatibilityDetails(entry)
    return [
      entry.name,
      entry.localVersion || '-',
      entry.remoteVersion || '-',
      details.compatible ? '✅' : '❌',
      details.message,
    ]
  })

  log.info(formatTable({
    headers: ['Package', 'Local', 'Remote', 'Status', 'Details'],
    rows,
  }))
}

export type { OptionsSetChannel } from '../schemas/channel'

const disableAutoUpdatesPossibleOptions = ['major', 'minor', 'metadata', 'patch', 'none']
const updatePackagePossibleOptions = ['all', 'zip', 'delta', 'zip_from_builtin', 'delta_from_builtin'] as const

function assertIntegerInRange(value: number, label: string, min: number, max: number) {
  if (!Number.isFinite(value) || !Number.isInteger(value) || value < min || value > max)
    throw new Error(`${label} must be an integer between ${min} and ${max}`)
}

function assertOptionalIntegerInRange(value: number | null | undefined, label: string, min: number, max: number) {
  if (value == null)
    return
  assertIntegerInRange(value, label, min, max)
}

function assertOptionalConfidence(value: number | undefined) {
  if (value == null)
    return
  if (!Number.isFinite(value) || value <= 0 || value >= 1)
    throw new Error('Auto-pause confidence must be a number greater than 0 and less than 1')
}

/**
 * Warn (and optionally throw) when a bundle's native packages don't match the
 * channel. `--accept-incompatible` continues after the warning so callers can
 * mark a handled mismatch (runtime plugin guards, etc.).
 */
export function rejectOrAcceptIncompatibleChannelBundle(params: {
  silent: boolean
  acceptIncompatible?: boolean
  incompatible: boolean
  finalCompatibility: Compatibility[]
  heading: string
  errorMessage: string
}): void {
  if (!params.incompatible)
    return
  if (!params.silent) {
    log.warn(params.heading)
    log.warn('')
    displayCompatibilityTable(params.finalCompatibility)
    log.warn('')
    log.warn('An app store update may be required for these changes to take effect.')
  }
  if (params.acceptIncompatible) {
    if (!params.silent)
      log.warn('Proceeding because --accept-incompatible was set.')
    return
  }
  throw new CliUserError(params.errorMessage)
}

// Backend error codes for a channel write that the API key may not do.
const CHANNEL_WRITE_DENIED_ERROR_CODES = new Set(['cannot_access_app', 'cannot_promote_bundle', 'cannot_find_channel', 'cannot_find_version'])

async function isChannelWriteDenied(error: unknown) {
  const status = getCapgoCliHttpStatus(error)
  if (status === 401 || status === 403)
    return true
  const payload = await readCapgoCliApiErrorPayload(error)
  return !!payload?.error && CHANNEL_WRITE_DENIED_ERROR_CODES.has(payload.error)
}

/**
 * A permission denial is a user outcome (CliUserError). Network failures and
 * other API errors stay plain errors so error tracking still captures them.
 */
export async function throwChannelWriteError(error: Error, silent: boolean): Promise<never> {
  const packageError = await channelUpdatePackageCliError(error)
  if (packageError) {
    if (!silent)
      log.error(packageError)
    throw new Error(packageError)
  }
  if (!silent)
    log.error('Cannot set channel because this API key does not have the required RBAC permission.')
  const message = 'API key is not allowed to set this channel'
  if (await isChannelWriteDenied(error))
    throw new CliUserError(message)
  throw new Error(message, { cause: error })
}

export async function setChannelInternal(channel: string, appId: string, options: OptionsSetChannel, silent = false, showFrame = true) {
  if (!silent && showFrame)
    intro('Set channel')

  options.apikey = options.apikey || findSavedKey()
  const extConfig = await getConfig()
  appId = getAppId(appId, extConfig?.config)

  if (!options.apikey) {
    if (!silent)
      log.error('Missing API key, you need to provide an API key to upload your bundle')
    throw new Error('Missing API key')
  }

  if (!appId) {
    if (!silent)
      log.error('Missing argument, you need to provide a appId, or be in a capacitor project')
    throw new CliUserError('Missing appId')
  }

  if (!channel) {
    if (!silent)
      log.error('Missing argument, you need to provide a channel')
    throw new Error('Missing channel id')
  }

  if (options.acceptIncompatible && options.ignoreMetadataCheck) {
    const message = 'You cannot use --accept-incompatible together with --ignore-metadata-check — accepting a mismatch requires running the compatibility check. Remove one of them.'
    if (!silent)
      log.error(message)
    throw new Error(message)
  }

  const client = await createCapgoClient(options.apikey, options.apiHost)
  // The preflight already resolves the key's user and the app's org: no extra lookups.
  const preflight = await check2FAComplianceForApp(client, appId, silent)
  const userId = preflight?.userId ?? await resolveUserIdFromApiKey(client, options.apikey)

  const {
    bundle,
    state,
    downgrade,
    latest,
    latestRemote,
    ios,
    android,
    electron,
    pause,
    resume,
    selfAssign,
    disableAutoUpdate,
    updatePackage,
    dev,
    emulator,
    device,
    prod,
    rolloutBundle,
    rolloutPercentage,
    rolloutPercentageBps,
    rolloutEnable,
    rolloutDisable,
    rolloutPause,
    rolloutResume,
    rolloutRollback,
    rolloutPromote,
    rolloutCacheTtlSeconds,
    autoPauseEnabled,
    autoPauseDisabled,
    autoPauseWindowMinutes,
    autoPauseFailureRateBps,
    autoPauseConfidence,
    autoPauseMinAttempts,
    autoPauseMinFailures,
    autoPauseAction,
    autoPauseCooldownMinutes,
    sendUpdateNotification,
  } = options
  let bundleLinkChanged = false

  if (latest && bundle) {
    if (!silent)
      log.error('Cannot set latest and bundle at the same time')
    throw new Error('Cannot set both latest and bundle simultaneously')
  }

  if (latestRemote && bundle) {
    if (!silent)
      log.error('Cannot set latest remote and bundle at the same time')
    throw new Error('Cannot set both latest remote and bundle simultaneously')
  }

  if (latestRemote && latest) {
    if (!silent)
      log.error('Cannot set latest remote and latest at the same time')
    throw new Error('Cannot set both latest remote and latest simultaneously')
  }

  if (
    bundle == null
    && state == null
    && latest == null
    && latestRemote == null
    && downgrade == null
    && ios == null
    && android == null
    && electron == null
    && pause == null
    && resume == null
    && selfAssign == null
    && dev == null
    && emulator == null
    && device == null
    && prod == null
    && disableAutoUpdate == null
    && updatePackage == null
    && rolloutBundle == null
    && rolloutPercentage == null
    && rolloutPercentageBps == null
    && rolloutEnable == null
    && rolloutDisable == null
    && rolloutPause == null
    && rolloutResume == null
    && rolloutRollback == null
    && rolloutPromote == null
    && rolloutCacheTtlSeconds == null
    && autoPauseEnabled == null
    && autoPauseDisabled == null
    && autoPauseWindowMinutes == null
    && autoPauseFailureRateBps === undefined
    && autoPauseConfidence == null
    && autoPauseMinAttempts === undefined
    && autoPauseMinFailures === undefined
    && autoPauseAction == null
    && autoPauseCooldownMinutes == null
  ) {
    if (!silent)
      log.error('Missing argument, you need to provide a option to set')
    throw new Error('No channel option provided')
  }

  const hasStableBundlePromotion = bundle != null || latest === true || latestRemote === true
  const hasRolloutTargetChange = rolloutBundle != null || rolloutRollback === true || rolloutPromote === true
  const hasRolloutConfiguration = rolloutPercentage != null
    || rolloutPercentageBps != null
    || rolloutEnable != null
    || rolloutDisable != null
    || rolloutPause != null
    || rolloutResume != null
    || rolloutCacheTtlSeconds != null
    || autoPauseEnabled != null
    || autoPauseDisabled != null
    || autoPauseWindowMinutes != null
    || autoPauseFailureRateBps !== undefined
    || autoPauseConfidence != null
    || autoPauseMinAttempts !== undefined
    || autoPauseMinFailures !== undefined
    || autoPauseAction != null
    || autoPauseCooldownMinutes != null
  const hasSettingsUpdate = state != null
    || downgrade != null
    || ios != null
    || android != null
    || electron != null
    || pause != null
    || resume != null
    || selfAssign != null
    || disableAutoUpdate != null
    || updatePackage != null
    || dev != null
    || emulator != null
    || device != null
    || prod != null
    || hasRolloutTargetChange
    || hasRolloutConfiguration
  const hasBundlePromotion = hasStableBundlePromotion || hasRolloutTargetChange
  const { data: existingChannel, error: channelError } = await findChannel(client, appId, channel)
  if (channelError || !existingChannel) {
    if (!silent)
      log.error(`Cannot find channel ${channel}`)
    // No row, or the key cannot read the app: the channel is missing for this key.
    const channelStatus = channelError ? getCapgoCliHttpStatus(channelError) : undefined
    if (!channelError || channelStatus === 401 || channelStatus === 403 || channelStatus === 404)
      throw new CliUserError(`Cannot find channel ${channel}`, { appId, channel })
    throw new Error(`Cannot find channel ${channel}`, { cause: channelError })
  }

  // Disable unlinks only when a rollout bundle is linked; match API promote gating.
  const disableUnlinksRollout = rolloutDisable === true && existingChannel.rollout_version != null
  if (hasSettingsUpdate)
    await checkAppExistsAndHasPermissionOrgErr(client, options.apikey, appId, 'channel.update_settings', silent, true, existingChannel.id)
  if (hasBundlePromotion || disableUnlinksRollout)
    await checkAppExistsAndHasPermissionOrgErr(client, options.apikey, appId, 'channel.promote_bundle', silent, true, existingChannel.id)

  const orgId = preflight?.orgId ?? await getOrganizationId(options.apikey!, appId, { apiHost: options.apiHost })

  const channelPayload: ChannelInsert = {
    created_by: userId,
    app_id: appId,
    name: channel,
    owner_org: orgId,
    version: undefined as any,
  }
  const bundleLookupFields = options.ignoreMetadataCheck ? 'summary' as const : undefined
  let resolvedVersionName: string | undefined
  let resolvedRolloutVersionName: string | undefined

  async function findRemoteBundle(versionName: string) {
    return getVersionData(options.apikey!, appId, versionName, {
      silent,
      apikey: options.apikey!,
      apiHost: options.apiHost,
      fields: bundleLookupFields,
    })
  }

  const resolvedBundleVersion = latest
    ? (extConfig?.config?.plugins?.CapacitorUpdater?.version || getBundleVersion('', options.packageJson))
    : bundle

  if (resolvedBundleVersion != null) {
    const data = await getVersionData(options.apikey!, appId, resolvedBundleVersion, {
      silent,
      apikey: options.apikey!,
      apiHost: options.apiHost,
      fields: bundleLookupFields,
    })

    if (!options.ignoreMetadataCheck) {
      const { finalCompatibility, localDependencies } = await checkCompatibilityNativePackages(
        options.apikey!,
        appId,
        channel,
        (data.native_packages as any) ?? [],
        { apiHost: options.apiHost },
      )

      const incompatiblePackages = finalCompatibility.filter(item => !isCompatible(item))

      rejectOrAcceptIncompatibleChannelBundle({
        silent,
        acceptIncompatible: options.acceptIncompatible,
        incompatible: localDependencies.length > 0 && incompatiblePackages.length > 0,
        finalCompatibility,
        heading: `Bundle NOT compatible with ${channel} channel`,
        errorMessage: `Bundle is not compatible with ${channel} channel`,
      })

      if (!silent && !(localDependencies.length > 0 && incompatiblePackages.length > 0)) {
        if (localDependencies.length === 0 && finalCompatibility.length > 0)
          log.info(`Ignoring check compatibility with ${channel} channel because the bundle does not contain any native packages`)
        else
          log.info(`Bundle is compatible with ${channel} channel`)
      }
    }

    if (!silent)
      log.info(`Set ${appId} channel: ${channel} to @${resolvedBundleVersion}`)

    channelPayload.version = data.id
    resolvedVersionName = data.name
    bundleLinkChanged = bundleLinkChanged || existingChannel.version !== data.id
  }

  if (latestRemote) {
    const data = await getLatestAppVersion(options.apikey!, appId, {
      silent,
      apiHost: options.apiHost,
      fields: bundleLookupFields,
    })
    if (!data) {
      if (!silent)
        log.error('Cannot find latest remote version')
      throw new Error('Cannot find latest remote version')
    }

    if (!options.ignoreMetadataCheck) {
      const { finalCompatibility } = await checkCompatibilityNativePackages(
        options.apikey!,
        appId,
        channel,
        (data.native_packages as any) ?? [],
        { apiHost: options.apiHost },
      )

      const incompatiblePackages = finalCompatibility.filter(item => !isCompatible(item))

      rejectOrAcceptIncompatibleChannelBundle({
        silent,
        acceptIncompatible: options.acceptIncompatible,
        incompatible: incompatiblePackages.length > 0,
        finalCompatibility,
        heading: `Bundle NOT compatible with ${channel} channel`,
        errorMessage: `Latest remote bundle is not compatible with ${channel} channel`,
      })
    }

    if (!silent)
      log.info(`Set ${appId} channel: ${channel} to @${data.name}`)

    channelPayload.version = data.id
    resolvedVersionName = data.name
    bundleLinkChanged = bundleLinkChanged || existingChannel.version !== data.id
  }

  if (rolloutBundle != null) {
    const data = await findRemoteBundle(rolloutBundle)

    if (!options.ignoreMetadataCheck) {
      const { finalCompatibility, localDependencies } = await checkCompatibilityNativePackages(
        options.apikey!,
        appId,
        channel,
        (data.native_packages as any) ?? [],
        { apiHost: options.apiHost },
      )

      const incompatiblePackages = finalCompatibility.filter(item => !isCompatible(item))

      rejectOrAcceptIncompatibleChannelBundle({
        silent,
        acceptIncompatible: options.acceptIncompatible,
        incompatible: localDependencies.length > 0 && incompatiblePackages.length > 0,
        finalCompatibility,
        heading: `Rollout bundle NOT compatible with ${channel} channel`,
        errorMessage: `Rollout bundle is not compatible with ${channel} channel`,
      })

      if (!silent && !(localDependencies.length > 0 && incompatiblePackages.length > 0)) {
        if (localDependencies.length === 0 && finalCompatibility.length > 0)
          log.info(`Ignoring check compatibility with ${channel} channel because the rollout bundle does not contain any native packages`)
        else
          log.info(`Rollout bundle is compatible with ${channel} channel`)
      }
    }

    if (existingChannel.version == null && channelPayload.version == null)
      throw new Error('Cannot set rollout target without a stable bundle')

    channelPayload.rollout_version = data.id
    resolvedRolloutVersionName = data.name
    bundleLinkChanged = bundleLinkChanged || existingChannel.rollout_version !== data.id
    if (rolloutEnable == null)
      channelPayload.rollout_enabled = true
    if (!silent)
      log.info(`Set ${appId} channel: ${channel} rollout target to @${rolloutBundle}`)
  }

  if (rolloutPercentage != null) {
    if (!Number.isFinite(rolloutPercentage) || rolloutPercentage < 0 || rolloutPercentage > 100)
      throw new Error('Rollout percentage must be between 0 and 100')
  }
  const finalRolloutPercentageBps = rolloutPercentageBps ?? (rolloutPercentage == null ? undefined : Math.round(rolloutPercentage * 100))
  if (finalRolloutPercentageBps != null) {
    assertIntegerInRange(finalRolloutPercentageBps, 'Rollout percentage basis points', 0, 10000)
    channelPayload.rollout_percentage_bps = finalRolloutPercentageBps
  }

  if (rolloutEnable != null)
    channelPayload.rollout_enabled = !!rolloutEnable
  if (rolloutDisable) {
    bundleLinkChanged = bundleLinkChanged || existingChannel.rollout_version != null
    channelPayload.rollout_enabled = false
    channelPayload.rollout_version = null
    resolvedRolloutVersionName = undefined
    channelPayload.rollout_paused_at = null
    channelPayload.rollout_pause_reason = null
  }

  if (rolloutPause) {
    channelPayload.rollout_paused_at = new Date().toISOString()
    channelPayload.rollout_pause_reason = 'Paused from CLI'
  }

  if (rolloutResume) {
    channelPayload.rollout_paused_at = null
    channelPayload.rollout_pause_reason = null
  }

  if (rolloutRollback) {
    bundleLinkChanged = bundleLinkChanged || existingChannel.rollout_version != null
    channelPayload.rollout_version = null
    resolvedRolloutVersionName = undefined
    channelPayload.rollout_enabled = false
    channelPayload.rollout_percentage_bps = 0
    channelPayload.rollout_paused_at = null
    channelPayload.rollout_pause_reason = null
  }

  if (rolloutPromote) {
    const rolloutVersion = channelPayload.rollout_version ?? existingChannel.rollout_version
    if (!rolloutVersion)
      throw new Error('Cannot promote rollout without a rollout target')

    let promotedVersionName = channelPayload.rollout_version != null
      ? resolvedRolloutVersionName
      : existingChannel.rollout_version_info?.id === rolloutVersion
        ? existingChannel.rollout_version_info.name
        : undefined

    if (channelPayload.rollout_version == null && !options.ignoreMetadataCheck) {
      const data = await getVersionDataById(options.apikey!, appId, rolloutVersion, {
        silent,
        apiHost: options.apiHost,
      })
      if (!data)
        throw new Error('Cannot find rollout version to promote')
      promotedVersionName = data.name

      const { finalCompatibility, localDependencies } = await checkCompatibilityNativePackages(
        options.apikey!,
        appId,
        channel,
        (data.native_packages as any) ?? [],
        { apiHost: options.apiHost },
      )

      const incompatiblePackages = finalCompatibility.filter(item => !isCompatible(item))

      rejectOrAcceptIncompatibleChannelBundle({
        silent,
        acceptIncompatible: options.acceptIncompatible,
        incompatible: localDependencies.length > 0 && incompatiblePackages.length > 0,
        finalCompatibility,
        heading: `Rollout bundle NOT compatible with ${channel} channel`,
        errorMessage: `Rollout bundle is not compatible with ${channel} channel`,
      })
    }

    channelPayload.version = rolloutVersion
    resolvedVersionName = promotedVersionName
    bundleLinkChanged = bundleLinkChanged || existingChannel.version !== rolloutVersion
    channelPayload.rollout_version = null
    resolvedRolloutVersionName = undefined
    channelPayload.rollout_enabled = false
    channelPayload.rollout_percentage_bps = 0
    channelPayload.rollout_paused_at = null
    channelPayload.rollout_pause_reason = null
  }

  assertOptionalIntegerInRange(rolloutCacheTtlSeconds, 'Rollout cache TTL seconds', 60, 31536000)
  assertOptionalIntegerInRange(autoPauseWindowMinutes, 'Auto-pause window minutes', 1, 10080)
  assertOptionalIntegerInRange(autoPauseFailureRateBps, 'Auto-pause failure rate basis points', 0, 10000)
  assertOptionalConfidence(autoPauseConfidence)
  assertOptionalIntegerInRange(autoPauseMinAttempts, 'Auto-pause minimum attempts', 0, Number.MAX_SAFE_INTEGER)
  assertOptionalIntegerInRange(autoPauseMinFailures, 'Auto-pause minimum failures', 0, Number.MAX_SAFE_INTEGER)
  assertOptionalIntegerInRange(autoPauseCooldownMinutes, 'Auto-pause cooldown minutes', 0, 10080)

  if (rolloutCacheTtlSeconds != null)
    channelPayload.rollout_cache_ttl_seconds = rolloutCacheTtlSeconds

  if (autoPauseEnabled != null)
    channelPayload.auto_pause_enabled = !!autoPauseEnabled
  if (autoPauseDisabled)
    channelPayload.auto_pause_enabled = false
  if (autoPauseWindowMinutes != null)
    channelPayload.auto_pause_window_minutes = autoPauseWindowMinutes
  if (autoPauseFailureRateBps !== undefined)
    channelPayload.auto_pause_failure_rate_bps = autoPauseFailureRateBps
  if (autoPauseConfidence != null)
    channelPayload.auto_pause_confidence = autoPauseConfidence as any
  if (autoPauseMinAttempts !== undefined)
    channelPayload.auto_pause_min_attempts = autoPauseMinAttempts
  if (autoPauseMinFailures !== undefined)
    channelPayload.auto_pause_min_failures = autoPauseMinFailures
  if (autoPauseAction != null)
    channelPayload.auto_pause_action = autoPauseAction
  if (autoPauseCooldownMinutes != null)
    channelPayload.auto_pause_cooldown_minutes = autoPauseCooldownMinutes

  if (hasStableBundlePromotion && channelPayload.version == null) {
    if (!silent)
      log.error('Cannot set channel because no bundle version could be resolved')
    throw new Error('Cannot set channel without a bundle version')
  }

  // The refresh_channel_rollout_id trigger clears a leftover rollout when the stable bundle changes.
  if (
    !silent
    && hasStableBundlePromotion
    && rolloutBundle == null
    && existingChannel.rollout_version != null
    && channelPayload.version !== existingChannel.version
  ) {
    log.warn(`Channel ${channel} has a rollout in progress. Linking a new stable bundle stops it, so every device on the channel gets the new bundle.`)
  }

  if (state != null) {
    if (state !== 'normal' && state !== 'default') {
      if (!silent)
        log.error(`State ${state} is not known. The possible values are: normal, default.`)
      throw new Error(`Unknown state ${state}. Expected normal or default`)
    }

    if (!silent)
      log.info(`Set ${appId} channel: ${channel} to ${state}`)

    channelPayload.public = state === 'default'
  }

  if (downgrade != null) {
    if (!silent)
      log.info(`Set ${appId} channel: ${channel} to ${downgrade ? 'allow' : 'disallow'} downgrade`)
    channelPayload.disable_auto_update_under_native = !downgrade
  }

  if (ios != null) {
    if (!silent)
      log.info(`Set ${appId} channel: ${channel} to ${ios ? 'allow' : 'disallow'} ios update`)
    channelPayload.ios = !!ios
  }

  if (android != null) {
    if (!silent)
      log.info(`Set ${appId} channel: ${channel} to ${android ? 'allow' : 'disallow'} android update`)
    channelPayload.android = !!android
  }

  if (electron != null) {
    if (!silent)
      log.info(`Set ${appId} channel: ${channel} to ${electron ? 'allow' : 'disallow'} electron update`)
    channelPayload.electron = !!electron
  }

  if (pause && resume) {
    if (!silent)
      log.error('Cannot use --pause and --resume at the same time')
    throw new CliUserError('Cannot use --pause and --resume at the same time')
  }
  const channelPaused = pause ? true : resume ? false : undefined
  if (channelPaused !== undefined && !silent)
    log.info(`${channelPaused ? 'Pause' : 'Resume'} updates on ${appId} channel: ${channel}`)

  if (selfAssign != null) {
    if (!silent)
      log.info(`Set ${appId} channel: ${channel} to ${selfAssign ? 'allow' : 'disallow'} self assign to this channel`)
    channelPayload.allow_device_self_set = !!selfAssign
  }

  if (dev != null) {
    if (!silent)
      log.info(`Set ${appId} channel: ${channel} to ${dev ? 'allow' : 'disallow'} dev devices`)
    channelPayload.allow_dev = !!dev
  }

  if (emulator != null) {
    if (!silent)
      log.info(`Set ${appId} channel: ${channel} to ${emulator ? 'allow' : 'disallow'} emulator devices`)
    channelPayload.allow_emulator = !!emulator
  }

  if (device != null) {
    if (!silent)
      log.info(`Set ${appId} channel: ${channel} to ${device ? 'allow' : 'disallow'} physical devices`)
    channelPayload.allow_device = !!device
  }

  if (prod != null) {
    if (!silent)
      log.info(`Set ${appId} channel: ${channel} to ${prod ? 'allow' : 'disallow'} prod builds`)
    channelPayload.allow_prod = !!prod
  }

  if (disableAutoUpdate != null) {
    let finalDisableAutoUpdate = disableAutoUpdate.toLowerCase()

    if (!disableAutoUpdatesPossibleOptions.includes(finalDisableAutoUpdate)) {
      if (!silent)
        log.error(`Channel strategy ${finalDisableAutoUpdate} is not known. The possible values are: ${disableAutoUpdatesPossibleOptions.join(', ')}.`)
      throw new Error(`Unknown channel strategy ${finalDisableAutoUpdate}`)
    }

    if (finalDisableAutoUpdate === 'metadata')
      finalDisableAutoUpdate = 'version_number'

    channelPayload.disable_auto_update = finalDisableAutoUpdate as any

    if (!silent)
      log.info(`Set ${appId} channel: ${channel} to ${finalDisableAutoUpdate} disable update strategy to this channel`)
  }

  if (updatePackage != null) {
    if (!updatePackagePossibleOptions.includes(updatePackage)) {
      if (!silent)
        log.error(`Update package ${updatePackage} is not known. The possible values are: ${updatePackagePossibleOptions.join(', ')}.`)
      throw new Error(`Unknown update package ${updatePackage}`)
    }
    channelPayload.update_package = updatePackage
    if (!silent)
      log.info(`Set ${appId} channel: ${channel} update package to ${updatePackage}`)
  }

  if (hasStableBundlePromotion && !hasSettingsUpdate) {
    const { error } = await invokeCapgoCliApi('bundle', {
      apikey: options.apikey!,
      method: 'PUT',
      body: {
        app_id: appId,
        version_id: channelPayload.version,
        channel_id: existingChannel.id,
      },
      apiHost: options.apiHost,
    })
    if (error)
      await throwChannelWriteError(error, silent)
  }
  else {
    const channelBody: Record<string, unknown> = {
      app_id: appId,
      channel,
    }
    if (channelPayload.version !== undefined)
      channelBody.version = typeof channelPayload.version === 'number' ? undefined : channelPayload.version
    // POST channel expects version as version name string; reuse the name already resolved above when available
    if (typeof channelPayload.version === 'number') {
      if (resolvedVersionName) {
        channelBody.version = resolvedVersionName
      }
      else {
        const matched = await getVersionDataById(options.apikey!, appId, channelPayload.version, {
          silent: true,
          apiHost: options.apiHost,
          fields: 'summary',
        })
        if (!matched) {
          if (!silent)
            log.error('Cannot set channel because no bundle version could be resolved')
          throw new Error('Cannot set channel without a bundle version')
        }
        channelBody.version = matched.name
      }
    }
    else if (channelPayload.version === null) {
      channelBody.version = null
    }
    if (channelPayload.public !== undefined)
      channelBody.public = channelPayload.public
    if (channelPayload.disable_auto_update_under_native !== undefined)
      channelBody.disableAutoUpdateUnderNative = channelPayload.disable_auto_update_under_native
    if (channelPayload.disable_auto_update !== undefined)
      channelBody.disableAutoUpdate = channelPayload.disable_auto_update
    if (channelPayload.update_package !== undefined)
      channelBody.updatePackage = channelPayload.update_package
    if (channelPayload.ios !== undefined)
      channelBody.ios = channelPayload.ios
    if (channelPayload.android !== undefined)
      channelBody.android = channelPayload.android
    if (channelPayload.electron !== undefined)
      channelBody.electron = channelPayload.electron
    if (channelPaused !== undefined)
      channelBody.paused = channelPaused
    if (channelPayload.allow_device_self_set !== undefined)
      channelBody.allow_device_self_set = channelPayload.allow_device_self_set
    if (channelPayload.allow_emulator !== undefined)
      channelBody.allow_emulator = channelPayload.allow_emulator
    if (channelPayload.allow_device !== undefined)
      channelBody.allow_device = channelPayload.allow_device
    if (channelPayload.allow_dev !== undefined)
      channelBody.allow_dev = channelPayload.allow_dev
    if (channelPayload.allow_prod !== undefined)
      channelBody.allow_prod = channelPayload.allow_prod
    if (channelPayload.rollout_version !== undefined) {
      if (typeof channelPayload.rollout_version === 'number') {
        if (resolvedRolloutVersionName) {
          channelBody.rolloutVersion = resolvedRolloutVersionName
        }
        else {
          const matched = await getVersionDataById(options.apikey!, appId, channelPayload.rollout_version, {
            silent: true,
            apiHost: options.apiHost,
            fields: 'summary',
          })
          if (!matched) {
            if (!silent)
              log.error('Cannot set channel because no rollout bundle version could be resolved')
            throw new Error('Cannot set channel without a rollout bundle version')
          }
          channelBody.rolloutVersion = matched.name
        }
      }
      else {
        channelBody.rolloutVersion = channelPayload.rollout_version
      }
    }
    if (channelPayload.rollout_percentage_bps !== undefined)
      channelBody.rolloutPercentageBps = channelPayload.rollout_percentage_bps
    if (channelPayload.rollout_enabled !== undefined)
      channelBody.rolloutEnabled = channelPayload.rollout_enabled
    if (channelPayload.rollout_paused_at !== undefined)
      channelBody.rolloutPausedAt = channelPayload.rollout_paused_at
    if (channelPayload.rollout_pause_reason !== undefined)
      channelBody.rolloutPauseReason = channelPayload.rollout_pause_reason
    if (channelPayload.rollout_cache_ttl_seconds !== undefined)
      channelBody.rolloutCacheTtlSeconds = channelPayload.rollout_cache_ttl_seconds
    if (channelPayload.auto_pause_enabled !== undefined)
      channelBody.autoPauseEnabled = channelPayload.auto_pause_enabled
    if (channelPayload.auto_pause_window_minutes !== undefined)
      channelBody.autoPauseWindowMinutes = channelPayload.auto_pause_window_minutes
    if (channelPayload.auto_pause_failure_rate_bps !== undefined)
      channelBody.autoPauseFailureRateBps = channelPayload.auto_pause_failure_rate_bps
    if (channelPayload.auto_pause_confidence !== undefined)
      channelBody.autoPauseConfidence = channelPayload.auto_pause_confidence
    if (channelPayload.auto_pause_min_attempts !== undefined)
      channelBody.autoPauseMinAttempts = channelPayload.auto_pause_min_attempts
    if (channelPayload.auto_pause_min_failures !== undefined)
      channelBody.autoPauseMinFailures = channelPayload.auto_pause_min_failures
    if (channelPayload.auto_pause_action !== undefined)
      channelBody.autoPauseAction = channelPayload.auto_pause_action
    if (channelPayload.auto_pause_cooldown_minutes !== undefined)
      channelBody.autoPauseCooldownMinutes = channelPayload.auto_pause_cooldown_minutes

    const { error: dbError } = await invokeCapgoCliApi('channel', {
      apikey: options.apikey!,
      method: 'POST',
      body: channelBody,
      apiHost: options.apiHost,
    })
    if (dbError)
      await throwChannelWriteError(dbError, silent)
  }

  if (sendUpdateNotification && bundleLinkChanged) {
    try {
      await sendUpdateNotificationsForChannels({
        appId,
        apikey: options.apikey,
        channels: [channel],
        silent,
      })
    }
    catch {}
  }

  if (options.qrPreview && !silent) {
    const previewHttp = { apikey: options.apikey!, apiHost: options.apiHost }
    const previewTarget = await resolveChannelPreviewTarget(previewHttp, appId, channel)
    if (!previewTarget)
      throw new Error(`Channel ${channel} not found for app ${appId}`)
    await printPreviewQrForResolvedTarget(previewHttp, appId, previewTarget)
  }

  await sendEvent(options.apikey, {
    channel: 'channel',
    event: 'Set channel',
    org_id: orgId,
    tracking_version: 2,
    tags: {
      'app-id': appId,
    },
  }).catch(() => {})

  if (!silent && showFrame)
    outro('Done ✅')

  return true
}

export async function setChannel(channel: string, appId: string, options: OptionsSetChannel) {
  return setChannelInternal(channel, appId, options, false)
}
