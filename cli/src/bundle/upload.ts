import type { Buffer } from 'node:buffer'
import type { CurrentBundleResponse } from '../api/channels'
import type { CapacitorConfig } from '../config'
import type { UploadBundleResult } from '../schemas/bundle'
import type { AppVersionInsert, ChannelRow } from '../types/api'
import type { Compatibility, manifestType } from '../utils'
import type { AutoBumpLevel } from '../versionHelpers'
import type { BackgroundUpload } from './background-upload'
import type { ResolvedManifestUpload } from './manifest-upload'
import type { UploadReporter, UploadSpinner } from './reporter'
import type { OptionsUpload } from './upload_interface'
import { randomUUID } from 'node:crypto'
import { existsSync } from 'node:fs'
import { S3Client } from '@bradenmacdonald/s3-lite-client'
import { confirm as pConfirm, isCancel as pIsCancel, select as pSelect } from '@clack/prompts'
import { greaterOrEqual, parse } from '@std/semver'
// Native fetch is available in Node.js >= 18
import pack from '../../package.json'
import { trackEvent } from '../analytics/track'
import { fetchChannelCompatibilityContext } from '../api/channels'
import { fetchCliChannels, fetchLatestBundle } from '../api/cli-data'
import { printAgentUploadTrialNote, runCliPreflight } from '../api/preflight'
import { signedChecksumContentKey } from '../api/crypto'
import { startUpdateCheck } from '../api/update'
import { fetchBundleVersionRow, upsertAppVersion } from '../api/versions'
import { loadSavedCredentials } from '../build/credentials'
import { CORDOVA_DEFAULT_WEB_DIR } from '../cordova/project'
import { isCordovaMode } from '../framework/mode'
import { getRepoStarStatus, isRepoStarredInSession, starRepository } from '../github'
import { confirmWithRememberedChoice } from '../promptPreferences'
import { parsePackageJsonOptionPaths, resolveAppIdWithRecovery } from '../recovery/app-id'
import { ensureNotifyAppReadyInBuildFolder } from '../recovery/notify-app-ready'
import { showReplicationProgress } from '../replicationProgress'
import { CliUserError } from '../shared/cli-user-error'
import { isTransientNetworkError } from '../shared/network-error'
import { runWorkerPool } from '../shared/worker-pool'
import { formatTable } from '../terminal-table'
import { usesAlwaysDirectUpdate } from '../updaterConfig'
import { baseKeyV2, canPromptInteractively, channelUpdatePackageCliError, checkCompatibilityCloud, createCapgoClient, deletedFailedVersion, deltaManifestTooLargeMessage, findSavedKey, formatError, formatVerboseError, getBundleVersion, getCompatibilityDetails, getLocalConfig, getLocalDependencies, getOrganizationId, getPMAndCommand, getRemoteChecksums, getRemoteFileConfig, hasCliPermission, invokeCapgoCliApi, isCompatible, MAX_MANIFEST_ENTRIES, regexSemver, resolveUserIdFromApiKey, sendEvent, setVersionManifest, updateConfigUpdater, UPLOAD_TIMEOUT, UPLOAD_TIMEOUT_ERROR_NAME, uploadTimeoutMessage, uploadTUS, uploadUrl } from '../utils'
import { autoBumpVersionBy, getVersionSuggestions, interactiveVersionBump, normalizeAutoBumpInput } from '../versionHelpers'
import { resolveAutoBumpLevelFromAi } from './auto-bump-ai'
import { startBackgroundUpload } from './background-upload'
import { maybePromptBuilderCta, shouldBlockIncompatibleUpload } from './builder-cta'
import { checkIndexPosition, searchInDirectory } from './check'
import { summarizeUploadCompatibility } from './compatibility'
import { isManifestUploadAutoEnabled, MANIFEST_UPLOAD_PROTOCOL_VERSION, manifestUploadFileHashFormat, requestManifestUpload } from './manifest-upload'
import { manifestChecksum, manifestSigningKey } from './manifest-checksum'
import { ManifestPayloadCache } from './manifest-payload-cache'
import { generateDeltaManifest, PartialUploadValidationError, prepareManifestUploadEntries, uploadPartial } from './partial'
import { clackUploadReporter, getUploadReporter, runWithUploadReporter } from './reporter'
import { ManifestUploadAbandonError, resolveManifestUploadAbandonScope } from './upload-abandon-error'
import { formatUploadChannels, getChannelsToAssignByChecksum, parseUploadChannels } from './upload-channels'
import { buildNativePackagesPayload, prepareBundleArtifact, resolveDeltaEncryptionSettings } from './upload-artifact'
import { loadUploadProjectConfig } from './upload-config'
import { assertKeyVaultOptions, loadPrivateKeyFromVault } from '../key/vault'

type CapgoClientType = Awaited<ReturnType<typeof createCapgoClient>>
type pmType = ReturnType<typeof getPMAndCommand>
type localConfigType = Awaited<ReturnType<typeof getLocalConfig>>
type UploadTargetChannel = Pick<ChannelRow, 'id' | 'public' | 'version' | 'rollout_version' | 'rollout_enabled' | 'rollout_percentage_bps'>

export type { UploadBundleResult }
export type { UploadReporter, UploadSpinner }

const UPLOAD_CANCELLED_BY_USER = 'Upload cancelled by user'
const AUTO_BUMP_MAX_ATTEMPTS = 100
const AUTO_BUMP_PROBE_BATCH_SIZE = 16
const UPLOAD_CHANNEL_CONCURRENCY = 8

const log = {
  info: (message: string) => getUploadReporter().info(message),
  warn: (message: string) => getUploadReporter().warn(message),
  error: (message: string) => getUploadReporter().error(message),
  success: (message: string) => getUploadReporter().success(message),
}

/**
 * How long recording the zip waits for delta files that fill the uplink, and how long
 * a cancelled delta upload may take to stop. A stalled delta request must never hang
 * the CLI or keep the failed version in the database. Mutable for tests only.
 */
export const deltaWaitLimits = { settleMs: 120_000, cancelMs: 10_000 }

/** True when `promise` settled (either way) within `ms`. Leaves no timer behind. */
async function settledWithin(promise: Promise<unknown>, ms: number): Promise<boolean> {
  let timer: ReturnType<typeof setTimeout> | undefined
  const timedOut = new Promise<false>((resolve) => {
    timer = setTimeout(resolve, ms, false)
  })
  try {
    return await Promise.race([promise.then(() => true, () => true), timedOut])
  }
  finally {
    clearTimeout(timer)
  }
}

/**
 * Waits for the delta files to free the uplink; stops them if they take too long.
 * Returns true when it stopped them.
 */
async function waitForDeltaOrCancel(deltaUpload: BackgroundUpload<unknown>): Promise<boolean> {
  if (await settledWithin(deltaUpload.settled(), deltaWaitLimits.settleMs))
    return false
  log.warn('Delta files are taking too long: stopping them to record the bundle')
  await settledWithin(deltaUpload.cancel(), deltaWaitLimits.cancelMs)
  return true
}

/** Delta files stopped so the zip could be recorded: not a reason to delete the bundle. */
class DeltaStoppedForZipError extends Error {
  constructor() {
    super('delta files were stopped because they took too long')
    this.name = 'DeltaStoppedForZipError'
  }
}

// The upload path's single failure chokepoint. Every abort here is a deliberate,
// message-carrying stop — a bad flag, a duplicate version, a cancelled prompt,
// a backend refusal — not a CLI crash. Throwing `CliUserError` opts the whole
// path out of error tracking by type (via `shouldCapturePosthogException`), which
// covers `Version X already exists` and `Upload cancelled by user` without
// matching on message text. The non-zero exit and analytics events are unchanged;
// only the `$exception` capture goes away.
function uploadFail(message: string): never {
  log.error(message)
  throw new CliUserError(message)
}

async function uploadFailIfChannelError(error: unknown, fallback: () => string | Promise<string>): Promise<never> {
  const packageError = await channelUpdatePackageCliError(error)
  uploadFail(packageError || await fallback())
}

// A user-initiated cancel is an expected exit, not a crash: warn instead of
// error, and throw `CliUserError` so error tracking skips it.
function uploadCancel(): never {
  log.warn(UPLOAD_CANCELLED_BY_USER)
  throw new CliUserError(UPLOAD_CANCELLED_BY_USER)
}

/**
 * Thrown when `--fail-on-incompatible` aborts an upload because the bundle is
 * incompatible with the channel's current native packages. A dedicated type lets
 * `uploadBundle` skip the generic "retry the upload?" prompt — retrying an
 * incompatible bundle is pointless.
 *
 * Extends `CliUserError` so `shouldCapturePosthogException` skips it: the
 * `--fail-on-incompatible` abort is a state the user asked for, not a crash, so
 * it must not open an error tracking `$exception` issue. The non-zero exit, the
 * printed message, and the `Bundle Upload Blocked` event stay unchanged.
 */
export class IncompatibleBundleError extends CliUserError {}

async function persistVersionData(
  apikey: string,
  versionData: AppVersionInsert,
  action: 'add' | 'update',
  cliHost?: { apikey?: string, apiHost?: string },
) {
  try {
    return await upsertAppVersion(apikey, versionData, { apikey, ...cliHost })
  }
  catch (error) {
    uploadFail(`Cannot ${action} bundle ${formatError(error)}`)
  }
}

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

async function getBundle(config: CapacitorConfig, options: OptionsUpload) {
  const pkgVersion = getBundleVersion('', options.packageJson)
  // create bundle name format : 1.0.0-beta.x where x is a uuid
  const bundle = options.bundle
    || config?.plugins?.CapacitorUpdater?.version
    || pkgVersion
    || `0.0.1-beta.local-${randomUUID().split('-')[0]}`

  if (!regexSemver.test(bundle)) {
    uploadFail(`Your bundle name ${bundle}, is not valid it should follow semver convention : https://semver.org/`)
  }

  return bundle
}

function getApikey(options: OptionsUpload) {
  const apikey = options.apikey || findSavedKey()
  if (!apikey) {
    uploadFail('Missing API key, you need to provide an API key to upload your bundle')
  }

  return apikey
}

async function getAppIdAndPath(appId: string | undefined, options: OptionsUpload, config: CapacitorConfig, interactive: boolean) {
  const finalAppId = await resolveAppIdWithRecovery({
    explicitAppId: appId,
    config,
    apikey: options.apikey || findSavedKey(true),
    packageJsonPaths: parsePackageJsonOptionPaths(options.packageJson),
    interactive,
    apiHost: options.apiHost,
  })
  const path = options.path || config?.webDir || (isCordovaMode(options.mode) ? CORDOVA_DEFAULT_WEB_DIR : undefined)

  if (!finalAppId) {
    uploadFail(isCordovaMode(options.mode)
      ? 'Missing appId. Pass it on the command line or set id in config.xml / plugin.xml'
      : 'Missing argument, you need to provide a appid or be in a capacitor project')
  }
  if (!path) {
    uploadFail(isCordovaMode(options.mode)
      ? `Missing upload path. Pass --path or use the default Cordova web dir (${CORDOVA_DEFAULT_WEB_DIR})`
      : 'Missing argument, you need to provide a path (--path), or be in a capacitor project')
  }

  if (!existsSync(path)) {
    uploadFail(`Path ${path} does not exist, build your app first, or provide a valid path`)
  }

  return { appid: finalAppId, path }
}

export async function checkNotifyAppReady(
  options: OptionsUpload,
  path: string,
  interactive: boolean,
  deps: {
    searchInDirectory?: typeof searchInDirectory
    ensureNotifyAppReadyInBuildFolder?: typeof ensureNotifyAppReadyInBuildFolder
    checkIndexPosition?: typeof checkIndexPosition
  } = {},
) {
  if (options.codeCheck === false || options.ignoreNotifyAppReady)
    return

  const searchDir = deps.searchInDirectory ?? searchInDirectory
  const recoverNotifyAppReady = deps.ensureNotifyAppReadyInBuildFolder ?? ensureNotifyAppReadyInBuildFolder
  const hasRootIndex = deps.checkIndexPosition ?? checkIndexPosition

  if (!searchDir(path, 'notifyAppReady')) {
    const recovery = await recoverNotifyAppReady({
      webDir: path,
      interactive,
    })
    if (recovery === 'skipped')
      return

    if (!searchDir(path, 'notifyAppReady')) {
      const message = `notifyAppReady() is missing in the build folder of your app. see: https://capgo.app/docs/plugins/updater/notifyappready
      If you are sure your app has this code, you can use the --no-code-check or --ignore-notify-app-ready option`
      log.error(message)
      throw new Error(message.trim())
    }
  }

  const foundIndex = hasRootIndex(path)
  if (!foundIndex) {
    uploadFail(`index.html is missing in the root folder of ${path}`)
  }
}

async function verifyCompatibility(
  apikey: string,
  pm: pmType,
  options: OptionsUpload,
  channel: string,
  appid: string,
  bundle: string,
  orgId: string,
  loadLocalDependencies: () => Promise<Awaited<ReturnType<typeof getLocalDependencies>>> = () => getLocalDependencies(options.packageJson, options.nodeModules),
  useSpinner = true,
  currentBundle?: CurrentBundleResponse,
) {
  // Check compatibility here
  const ignoreMetadataCheck = options.ignoreMetadataCheck
  const autoMinUpdateVersion = options.autoMinUpdateVersion
  let minUpdateVersion = options.minUpdateVersion
  const cliHost = { apiHost: options.apiHost }

  let channelData: Awaited<ReturnType<typeof fetchChannelCompatibilityContext>> | null
  try {
    channelData = await fetchChannelCompatibilityContext(
      { apikey, ...cliHost },
      appid,
      channel,
      currentBundle,
    )
  }
  catch (error) {
    uploadFail(`Cannot load channel ${channel} for compatibility checks ${formatError(error)}`)
  }

  // The version currently live on the channel — what the new bundle is compared
  // against. Captured here (before the channel is repointed at the new bundle)
  // so the incompatible-bundle Bento signal can report the prior version.
  const oldVersion = channelData?.version ?? undefined

  const updateMetadataRequired = !!channelData && channelData.disable_auto_update === 'version_number'

  let localDependencies: Awaited<ReturnType<typeof getLocalDependencies>> | undefined
  let finalCompatibility: Awaited<ReturnType<typeof checkCompatibilityCloud>>['finalCompatibility'] | undefined

  // We only check compatibility IF the channel exists
  if (channelData?.version && channelData.version.native_packages != null && !ignoreMetadataCheck) {
    const spinner = useSpinner ? getUploadReporter().spinner() : null
    spinner?.start(`Checking bundle compatibility with channel ${channel}`)
    const preloadedLocalDependencies = await loadLocalDependencies()
    const {
      finalCompatibility: finalCompatibilityWithChannel,
      localDependencies: localDependenciesWithChannel,
    } = await checkCompatibilityCloud(
      apikey,
      appid,
      channel,
      options.packageJson,
      options.nodeModules,
      cliHost,
      channelData.version.native_packages,
      preloadedLocalDependencies,
    )

    finalCompatibility = finalCompatibilityWithChannel
    localDependencies = localDependenciesWithChannel

    // Check if any package is incompatible
    const incompatiblePackages = finalCompatibility.filter(x => !isCompatible(x))
    if (incompatiblePackages.length > 0) {
      if (spinner)
        spinner.error(`Bundle NOT compatible with ${channel} channel`)
      else
        log.error(`Bundle NOT compatible with ${channel} channel`)
      log.warn('')
      displayCompatibilityTable(finalCompatibility)
      log.warn('')
      log.warn('An app store update may be required for these changes to take effect.')

      if (autoMinUpdateVersion) {
        minUpdateVersion = bundle
        log.info(`Auto set min-update-version to ${minUpdateVersion}`)
      }
    }
    else if (autoMinUpdateVersion) {
      try {
        const lastMinUpdateVersion = channelData.version?.min_update_version
        if (!lastMinUpdateVersion || !regexSemver.test(lastMinUpdateVersion))
          uploadFail('Invalid remote min update version, skipping auto setting compatibility')

        minUpdateVersion = lastMinUpdateVersion
        if (spinner)
          spinner.stop(`Auto set min-update-version to ${minUpdateVersion}`)
        else
          log.info(`Auto set min-update-version to ${minUpdateVersion}`)
      }
      catch {
        uploadFail(`Cannot auto set compatibility, invalid data ${channelData}`)
      }
    }
    else {
      if (spinner)
        spinner.stop(`Bundle compatible with ${channel} channel`)
      else
        log.info(`Bundle compatible with ${channel} channel`)
    }
  }
  else if (!ignoreMetadataCheck) {
    log.warn(`Channel ${channel} is new or it's your first upload with compatibility check, it will be ignored this time`)
    localDependencies = await loadLocalDependencies()

    if (autoMinUpdateVersion) {
      minUpdateVersion = bundle
      log.info(`Auto set min-update-version to ${minUpdateVersion}`)
    }
  }

  const compatibilitySkipReason = finalCompatibility
    ? undefined
    : (ignoreMetadataCheck ? 'ignore_metadata_check' : 'no_remote_metadata')
  const compatibilitySummary = summarizeUploadCompatibility(finalCompatibility)
  void trackEvent({
    channel: 'bundle',
    event: 'Bundle Upload Compatibility Checked',
    apikey: options.apikey,
    appId: appid,
    orgId,
    tags: {
      result: compatibilitySummary.result,
      incompatible_count: compatibilitySummary.incompatibleCount,
      // `channel` is overwritten by the event category ('bundle') in PostHog, so
      // also send channel_name to keep the app channel queryable.
      channel,
      channel_name: channel,
      ...(compatibilitySummary.reasons.length > 0 ? { reasons: compatibilitySummary.reasons.join(',') } : {}),
      ...(compatibilitySkipReason ? { skip_reason: compatibilitySkipReason } : {}),
    },
  })

  if (updateMetadataRequired && !minUpdateVersion && !ignoreMetadataCheck) {
    uploadFail('You need to provide a min-update-version to upload a bundle to this channel')
  }

  if (minUpdateVersion) {
    if (!regexSemver.test(minUpdateVersion))
      uploadFail(`Your minimal version update ${minUpdateVersion}, is not valid it should follow semver convention : https://semver.org/`)
  }

  const nativePackages = buildNativePackagesPayload(localDependencies, options.ignoreMetadataCheck)

  return {
    nativePackages,
    minUpdateVersion,
    incompatibleCount: compatibilitySummary.incompatibleCount,
    compatibility: {
      result: compatibilitySummary.result,
      versionOldId: oldVersion?.id != null ? String(oldVersion.id) : undefined,
      versionOldName: oldVersion?.name,
    },
  }
}

export async function checkVersionExists(
  apikey: string,
  appid: string,
  bundle: string,
  { versionExistsOk, interactive, apiHost, pinned }: { versionExistsOk?: boolean, interactive: boolean, apiHost?: string, pinned: boolean },
): Promise<boolean | string> {
  const existingVersion = await fetchBundleVersionRow(apikey, appid, bundle, {
    apiHost,
    includeDeleted: true,
  }).catch(error => uploadFail(formatError(error)))

  if (existingVersion) {
    // The summary lookup cannot prove completion or which key signed a bundle.
    if (versionExistsOk && pinned)
      uploadFail(`Version ${bundle} already exists. Pinned uploads require a new version because --version-exists-ok cannot confirm the stored signature.`)
    if (versionExistsOk) {
      log.warn(`Version ${bundle} already exists - exiting gracefully due to --version-exists-ok option`)
      getUploadReporter().outro('Bundle version already exists - exiting gracefully 🎉')
      return true
    }

    // Interactive mode - offer to bump version
    if (interactive) {
      log.error(`❌ Version ${bundle} already exists`)

      const suggestions = getVersionSuggestions(bundle)
      log.info(`💡 Here are some suggestions:`)
      suggestions.forEach((suggestion, idx) => {
        log.info(`   ${idx + 1}. ${suggestion}`)
      })

      const choice = await pSelect({
        message: 'What would you like to do?',
        options: [
          { value: 'suggest1', label: `Use ${suggestions[0]}` },
          { value: 'suggest2', label: `Use ${suggestions[1]}` },
          { value: 'suggest3', label: `Use ${suggestions[2]}` },
          { value: 'suggest4', label: `Use ${suggestions[3]}` },
          { value: 'custom', label: 'Enter a custom version' },
          { value: 'cancel', label: 'Cancel upload' },
        ],
      })

      if (pIsCancel(choice) || typeof choice !== 'string' || choice === 'cancel') {
        uploadCancel()
      }

      let newVersion: string
      if (choice === 'custom') {
        const customVersion = await interactiveVersionBump(bundle, 'upload')
        if (!customVersion) {
          uploadCancel()
        }
        newVersion = customVersion
      }
      else {
        const suggestionIndex = Number.parseInt(choice.replace('suggest', '')) - 1
        newVersion = suggestions[suggestionIndex]
      }

      log.info(`🔄 Retrying with new version: ${newVersion}`)
      return newVersion // Return the new version to retry with
    }

    uploadFail(`Version ${bundle} already exists`)
  }

  return false
}

function pickHighestMinUpdateVersion(results: Array<{ minUpdateVersion?: string }>): string | undefined {
  let selected: string | undefined

  for (const { minUpdateVersion } of results) {
    if (!minUpdateVersion)
      continue
    if (!selected || greaterOrEqual(parse(minUpdateVersion), parse(selected)))
      selected = minUpdateVersion
  }

  return selected
}

export async function verifyCompatibilityForChannels(
  apikey: string,
  pm: pmType,
  options: OptionsUpload,
  channelsToAssign: string[],
  appid: string,
  bundle: string,
  orgId: string,
  fetchLocalDependencies: () => Promise<Awaited<ReturnType<typeof getLocalDependencies>>> = () => getLocalDependencies(options.packageJson, options.nodeModules),
  currentBundles?: Map<string, CurrentBundleResponse>,
): Promise<Array<Awaited<ReturnType<typeof verifyCompatibility>> & { channel: string }>> {
  let localDependenciesPromise: Promise<Awaited<ReturnType<typeof getLocalDependencies>>> | undefined
  const loadLocalDependenciesOnce = () => {
    localDependenciesPromise ??= fetchLocalDependencies()
    return localDependenciesPromise
  }

  const useSpinner = channelsToAssign.length <= 1
  return runWorkerPool(channelsToAssign.length, UPLOAD_CHANNEL_CONCURRENCY, async (index) => {
    const targetChannel = channelsToAssign[index]
    const compatibilityResult = await verifyCompatibility(
      apikey,
      pm,
      options,
      targetChannel,
      appid,
      bundle,
      orgId,
      loadLocalDependenciesOnce,
      useSpinner,
      currentBundles?.get(targetChannel),
    )
    return { channel: targetChannel, ...compatibilityResult }
  })
}

// ZIP equality cannot establish whether a channel has a manifest signed with the current pin.
export function shouldCheckZipChecksum(options: OptionsUpload, rolloutBps: number | null | undefined, hasManifestSigner: boolean) {
  return !hasManifestSigner && !options.ignoreChecksumCheck && rolloutBps == null && !options.rolloutAdvance
}

export async function getChannelsToAssignAfterChecksumCheck(
  apikey: string,
  appid: string,
  channels: string[],
  currentChecksum: string,
  httpOptions?: { apiHost?: string },
  contentKey: (checksum: string) => string = checksum => checksum,
  currentBundles?: Map<string, CurrentBundleResponse>,
): Promise<string[]> {
  const remoteChecksums = new Map<string, string | null>()
  const currentContent = contentKey(currentChecksum)
  const singleChannel = channels.length === 1
  const batchSpinner = singleChannel ? null : getUploadReporter().spinner()
  batchSpinner?.start(`Checking bundle checksum compatibility with ${channels.length} channels`)

  let fetchedChecksums: Array<string | null>
  try {
    fetchedChecksums = await runWorkerPool(channels.length, UPLOAD_CHANNEL_CONCURRENCY, async (index) => {
      const targetChannel = channels[index]
      const s = singleChannel ? getUploadReporter().spinner() : null
      s?.start(`Checking bundle checksum compatibility with channel ${targetChannel}`)
      try {
        const remoteChecksum = await getRemoteChecksums(apikey, appid, targetChannel, httpOptions, currentBundles)
        if (s) {
          if (!remoteChecksum)
            s.stop(`No checksum found for channel ${targetChannel}, the bundle will be uploaded`)
          else if (contentKey(remoteChecksum) === currentContent)
            s.stop(`Channel ${targetChannel} already has this bundle checksum`)
          else
            s.stop(`Checksum compatible with ${targetChannel} channel`)
        }
        return remoteChecksum
      }
      catch (error) {
        s?.error(`Failed to check bundle checksum compatibility with channel ${targetChannel}`)
        throw error
      }
    })
    batchSpinner?.stop(`Checked bundle checksum compatibility across ${channels.length} channels`)
  }
  catch (error) {
    batchSpinner?.error('Failed to check bundle checksum compatibility')
    throw error
  }

  for (let index = 0; index < channels.length; index++) {
    const targetChannel = channels[index]
    const remoteChecksum = fetchedChecksums[index]
    remoteChecksums.set(targetChannel, remoteChecksum)

    if (!singleChannel) {
      if (!remoteChecksum)
        log.info(`No checksum found for channel ${targetChannel}, the bundle will be uploaded`)
      else if (contentKey(remoteChecksum) === currentContent)
        log.info(`Channel ${targetChannel} already has this bundle checksum`)
      else
        log.info(`Checksum compatible with ${targetChannel} channel`)
    }
  }

  const { channelsAlreadyCurrent, channelsToAssign } = getChannelsToAssignByChecksum(channels, currentChecksum, remoteChecksums, contentKey)

  if (channelsToAssign.length === 0) {
    const channelLabel = formatUploadChannels(channels)
    log.error(`Cannot upload the same bundle content.\nCurrent bundle checksum matches remote bundle for channel${channels.length > 1 ? 's' : ''} ${channelLabel}\nDid you build your app before uploading?\nPS: You can ignore this check with "--ignore-checksum-check"`)
    throw new Error('Cannot upload the same bundle content')
  }

  if (channelsAlreadyCurrent.length > 0) {
    log.warn(`Skipping channel${channelsAlreadyCurrent.length > 1 ? 's' : ''} ${formatUploadChannels(channelsAlreadyCurrent)} because ${channelsAlreadyCurrent.length > 1 ? 'they already have' : 'it already has'} this bundle content.`)
  }

  return channelsToAssign
}

function hasS3UploadConfig(options: OptionsUpload): boolean {
  return !!(options.s3BucketName || options.s3Endpoint || options.s3Region || options.s3Apikey || options.s3Apisecret || options.s3Port || options.s3SSL)
}

function hasCompleteS3UploadConfig(options: OptionsUpload): boolean {
  return !!(options.s3BucketName && options.s3Endpoint && options.s3Region && options.s3Apikey && options.s3Apisecret && options.s3Port)
}

interface CompleteS3UploadConfig {
  s3Region: string
  s3Apikey: string
  s3Apisecret: string
  s3BucketName: string
  s3Endpoint: string
  s3Port: number
  s3SSL: boolean | undefined
}

function resolveS3UploadConfig(options: OptionsUpload): CompleteS3UploadConfig | undefined {
  if (!hasS3UploadConfig(options))
    return undefined

  const { s3Region, s3Apikey, s3Apisecret, s3BucketName, s3Endpoint, s3Port, s3SSL } = options
  if (!s3BucketName || !s3Endpoint || !s3Region || !s3Apikey || !s3Apisecret || !s3Port)
    uploadFail('Missing argument, for S3 upload you need to provide a bucket name, endpoint, region, port, API key, and API secret')

  return {
    s3Region,
    s3Apikey,
    s3Apisecret,
    s3BucketName,
    s3Endpoint,
    s3Port,
    s3SSL,
  }
}

function shouldUploadFullZip(options: OptionsUpload): boolean {
  return !options.partialOnly && !options.deltaOnly
}

export function zipUploadOrder(options: OptionsUpload, pinned: boolean) {
  if (!shouldUploadFullZip(options))
    return 'skip'
  return pinned ? 'manifest-first' : 'zip-first'
}

function shouldSendAppTooLargeEvent(options: OptionsUpload): boolean {
  return shouldUploadFullZip(options) || hasCompleteS3UploadConfig(options)
}

async function prepareBundleFile(path: string, options: OptionsUpload, apikey: string, orgId: string, appid: string, maxUploadLength: number, alertUploadSize: number, publicKeyFromConfig?: string) {
  // The encryption method is reported on `App Uploaded` instead of its own event.
  const { zipped, ivSessionKey, sessionKey, checksum, encryptionMethod, finalKeyData, keyId } = await prepareBundleArtifact(path, options, publicKeyFromConfig, { maxUploadLength })
  const mbSize = Math.floor((zipped?.byteLength ?? 0) / 1024 / 1024)
  const mbSizeMax = Math.floor(maxUploadLength / 1024 / 1024)
  if (zipped?.byteLength > maxUploadLength) {
    uploadFail(`The bundle size is ${mbSize} Mb, this is greater than the maximum upload length ${mbSizeMax} Mb, please reduce the size of your bundle`)
  }
  else if (zipped?.byteLength > alertUploadSize) {
    if (!shouldSendAppTooLargeEvent(options)) {
      if (options.verbose)
        log.info(`[Verbose] Skipping 'App Too Large' event (zip is not sent)`)
    }
    else {
      log.warn(`WARNING !!\nThe bundle size is ${mbSize} Mb, this may take a while to download for users\n`)
      log.info(`Learn how to optimize your assets https://capgo.app/blog/optimise-your-images-for-updates/\n`)

      if (options.verbose) {
        log.info(`[Verbose] Bundle size details:`)
        log.info(`  - Actual size: ${mbSize} MB (${zipped?.byteLength} bytes)`)
        log.info(`  - Alert threshold: ${Math.floor(alertUploadSize / 1024 / 1024)} MB`)
        log.info(`  - Maximum allowed: ${mbSizeMax} MB`)
        log.info(`[Verbose] Sending 'App Too Large' event to analytics...`)
      }

      await sendEvent(apikey, {
        channel: 'app-error',
        event: 'App Too Large',
        org_id: orgId,
        tracking_version: 2,
        tags: {
          'app-id': appid,
          'size_mb': mbSize,
          'recommended_size_mb': Math.floor(alertUploadSize / 1024 / 1024),
        },
      }, options.verbose)

      if (options.verbose)
        log.info(`[Verbose] Event sent successfully`)
    }
  }
  else if (options.verbose) {
    log.info(`[Verbose] Bundle size OK: ${mbSize} MB (under ${Math.floor(alertUploadSize / 1024 / 1024)} MB alert threshold)`)
  }

  if (options.verbose)
    log.info(`[Verbose] Bundle preparation complete, returning bundle data`)

  return { zipped, ivSessionKey, sessionKey, checksum, encryptionMethod, finalKeyData, keyId }
}

async function uploadBundleToCapgoCloud(apikey: string, client: CapgoClientType, appid: string, bundle: string, orgId: string, zipped: Buffer, options: OptionsUpload, tusChunkSize: number, deltaUpload?: BackgroundUpload<unknown>) {
  const spinner = getUploadReporter().spinner()
  spinner.start(`Uploading Bundle`)
  const startTime = performance.now()
  let isTus = false
  let deltaStopped = false

  if (options.verbose) {
    log.info(`[Verbose] uploadBundleToCapgoCloud called:`)
    log.info(`  - Bundle size: ${Math.floor(zipped.byteLength / 1024)} KB`)
    log.info(`  - App ID: ${appid}`)
    log.info(`  - Bundle version: ${bundle}`)
    log.info(`  - Chunk size: ${Math.floor(tusChunkSize / 1024 / 1024)} MB`)
  }

  if (options.dryUpload) {
    spinner.stop(`Dry run, bundle not uploaded\nBundle uploaded 💪 in 0 seconds`)
    if (options.verbose)
      log.info(`[Verbose] Dry upload mode - skipping actual upload`)
    return { method: 'dry-run', seconds: 0, deltaStopped: false } as const
  }

  try {
    const localConfig = await getLocalConfig()
    if (options.verbose)
      log.info(`[Verbose] Local config retrieved for upload`)

    if ((options.multipart !== undefined && options.multipart) || (options.tus !== undefined && options.tus)) {
      if (options.multipart) {
        log.info(`Uploading bundle with multipart is deprecated, we upload with TUS instead`)
      }
      else {
        log.info(`Uploading bundle with TUS protocol`)
      }

      if (options.verbose) {
        log.info(`[Verbose] Starting TUS resumable upload...`)
        log.info(`  - Host: ${localConfig.hostWeb}`)
        log.info(`  - Chunk size: ${Math.floor(tusChunkSize / 1024 / 1024)} MB`)
      }

      await uploadTUS(apikey, zipped, orgId, appid, bundle, spinner, localConfig, tusChunkSize)
      isTus = true

      if (options.verbose)
        log.info(`[Verbose] TUS upload completed, updating database with R2 path...`)

      const filePath = `orgs/${orgId}/apps/${appid}/${bundle}.zip`
      const recordPath = () => upsertAppVersion(apikey, {
        app_id: appid,
        name: bundle,
        r2_path: filePath,
      }, { apikey, apiHost: options.apiHost })
      try {
        try {
          await recordPath()
        }
        catch (error) {
          // Delta files sent at the same time can fill a slow uplink until this
          // request times out: send it once more when the uplink is free.
          if (!deltaUpload || !isTransientNetworkError(error))
            throw error
          deltaStopped = await waitForDeltaOrCancel(deltaUpload)
          await recordPath()
        }
      }
      catch (changeError) {
        log.error(`Cannot finish TUS upload ${formatError(changeError)}`)
        if (options.verbose)
          log.info(`[Verbose] Bundle record update failed: ${formatError(changeError)}`)
        throw new Error('Cannot finish TUS upload')
      }

      if (options.verbose)
        log.info(`[Verbose] Bundle record updated with R2 path: ${filePath}`)
    }
    else {
      if (options.verbose)
        log.info(`[Verbose] Using standard upload (non-TUS), getting presigned URL...`)

      const url = await uploadUrl(apikey, appid, bundle, options)
      if (!url) {
        log.error(`Cannot get upload url`)
        if (options.verbose)
          log.info(`[Verbose] Failed to retrieve presigned upload URL from database`)
        throw new Error('Cannot get upload url')
      }

      const uploadTimeoutMs = options.timeout || UPLOAD_TIMEOUT

      if (options.verbose) {
        log.info(`[Verbose] Presigned URL obtained, uploading via HTTP PUT...`)
        log.info(`  - Timeout: ${uploadTimeoutMs}ms`)
        log.info(`  - Retry attempts: 0 (standard upload does not retry, use --tus for resumable retries)`)
        log.info(`  - Content-Type: application/zip`)
      }

      const controller = new AbortController()
      const timeoutId = setTimeout(() => controller.abort(), uploadTimeoutMs)

      try {
        const response = await fetch(url, {
          method: 'PUT',
          body: zipped,
          headers: {
            'Content-Type': 'application/zip',
          },
          signal: controller.signal,
        })

        if (!response.ok) {
          throw new Error(`HTTP error! status: ${response.status}`)
        }
      }
      catch (putError: any) {
        // A timeout fires as an AbortError from our controller. Convert it into a
        // typed, descriptive error so the user sees what happened and how to work
        // around it, instead of the raw "This operation was aborted" message.
        if (controller.signal.aborted || putError?.name === 'AbortError') {
          const timeoutError = new Error(uploadTimeoutMessage(uploadTimeoutMs))
          timeoutError.name = UPLOAD_TIMEOUT_ERROR_NAME
          throw timeoutError
        }
        throw putError
      }
      finally {
        clearTimeout(timeoutId)
      }

      if (options.verbose)
        log.info(`[Verbose] HTTP PUT upload completed successfully`)
    }
  }
  catch (errorUpload: any) {
    const endTime = performance.now()
    const uploadTime = ((endTime - startTime) / 1000).toFixed(2)
    spinner.error(`Failed to upload bundle ( after ${uploadTime} seconds)`)

    if (options.verbose) {
      log.info(`[Verbose] Upload failed after ${uploadTime} seconds`)
      log.info(`[Verbose] Error type: ${errorUpload instanceof Error ? 'Error' : typeof errorUpload}`)
    }

    if (errorUpload instanceof Error && errorUpload.name === UPLOAD_TIMEOUT_ERROR_NAME) {
      // Already a descriptive, actionable message (names the elapsed budget and
      // points at --timeout / --tus); print it as-is without the generic prefix.
      log.error(errorUpload.message)
    }
    else if (errorUpload instanceof Error && errorUpload.message.includes('HTTP error')) {
      try {
        const statusMatch = errorUpload.message.match(/status: (\d+)/)
        const status = statusMatch ? statusMatch[1] : 'unknown'
        log.error(`Upload failed with status ${status}: ${errorUpload.message}`)
      }
      catch {
        log.error(`Upload failed: ${errorUpload.message}`)
      }
    }
    else {
      if (options.verbose)
        log.info(`[Verbose] Non-HTTP error: ${formatError(errorUpload)}`)

      if (!options.tus) {
        log.error(`Cannot upload bundle ( try again with --tus option) ${formatError(errorUpload)}`)
      }
      else {
        log.error(`Cannot upload bundle please contact support if the issue persists ${formatError(errorUpload)}`)
      }
    }

    if (options.verbose)
      log.info(`[Verbose] Cleaning up failed version from database...`)

    // No delta file may be sent for a version that is being deleted.
    if (deltaUpload)
      await settledWithin(deltaUpload.cancel(), deltaWaitLimits.cancelMs)
    try {
      await deletedFailedVersion(apikey, appid, bundle, options)
      if (options.verbose)
        log.info(`[Verbose] Failed version cleaned up`)
    }
    catch (cleanupError) {
      log.error(`Cleanup of the incomplete version failed (${formatError(cleanupError)}); delete bundle ${bundle} manually before retrying.`)
    }

    throw errorUpload instanceof Error ? errorUpload : new Error(String(errorUpload))
  }

  const endTime = performance.now()
  const uploadTime = ((endTime - startTime) / 1000).toFixed(2)
  spinner.stop(`Bundle uploaded 💪 in (${uploadTime} seconds)`)

  if (options.verbose) {
    log.info(`[Verbose] Upload successful:`)
    log.info(`  - Upload time: ${uploadTime} seconds`)
    log.info(`  - Upload method: ${isTus ? 'TUS (resumable)' : 'Standard HTTP PUT'}`)
    log.info(`  - Bundle size: ${Math.floor(zipped.byteLength / 1024)} KB`)
  }

  return { method: isTus ? 'tus' : 'http', seconds: Number(uploadTime), deltaStopped } as const
}

/** Escape hatch: send the zip first and the delta files after it, as before parallel uploads. */
export function sequentialUploadRequested(env: NodeJS.ProcessEnv = process.env): boolean {
  const value = env.CAPGO_SEQUENTIAL_UPLOAD?.trim().toLowerCase()
  return value === '1' || value === 'true' || value === 'yes'
}

/** Upload details reported once on `App Uploaded` instead of one event per upload step. */
export interface UploadTelemetry {
  encryption: 'none' | 'v1' | 'v2'
  uploadMethod?: 'tus' | 'http' | 's3' | 'external' | 'dry-run'
  uploadSeconds?: number
  deltaFiles?: number
  deltaBrotliFiles?: number
  deltaUploadSeconds?: number
  /** Zip and delta files were sent at the same time: both durations overlap, so never add them up. */
  uploadParallel?: boolean
  /** From the first upload starting to the last one ending. */
  uploadTotalSeconds?: number
}

/**
 * Encryption reported on `App Uploaded`. External bundles skip local preparation,
 * so an IV session key is the only sign that the caller encrypted them.
 */
export function uploadedEncryption(options: Pick<OptionsUpload, 'external' | 'ivSessionKey' | 'oldEncryption'>, preparedEncryption: UploadTelemetry['encryption']): UploadTelemetry['encryption'] {
  if (!options.external)
    return preparedEncryption
  if (!options.ivSessionKey)
    return 'none'
  return options.oldEncryption ? 'v1' : 'v2'
}

/** Event properties (not person properties) describing how a bundle was uploaded. */
export function appUploadedTelemetryTags(telemetry: UploadTelemetry): Record<string, string | number | boolean> {
  const delta = telemetry.deltaFiles !== undefined
  return {
    encryption: telemetry.encryption,
    upload_method: telemetry.uploadMethod ?? 'none',
    ...(telemetry.uploadSeconds !== undefined ? { upload_seconds: telemetry.uploadSeconds } : {}),
    delta,
    ...(delta ? { delta_files: telemetry.deltaFiles ?? 0, delta_brotli_files: telemetry.deltaBrotliFiles ?? 0 } : {}),
    ...(telemetry.deltaUploadSeconds !== undefined ? { delta_upload_seconds: telemetry.deltaUploadSeconds } : {}),
    ...(telemetry.uploadParallel !== undefined ? { upload_parallel: telemetry.uploadParallel } : {}),
    ...(telemetry.uploadTotalSeconds !== undefined ? { upload_total_seconds: telemetry.uploadTotalSeconds } : {}),
  }
}

type LinkedChannelVersion = {
  deleted: boolean
  id: number
  name: string
} | null

function getUploadRolloutPercentageBps(options: OptionsUpload) {
  if (options.rollout == null && options.rolloutPercentageBps == null)
    return undefined

  if (options.rolloutPercentageBps != null)
    return options.rolloutPercentageBps

  return Math.round((options.rollout ?? 0) * 100)
}

function formatRolloutPercentage(bps: number) {
  return `${Number((bps / 100).toFixed(2))}%`
}

async function versionExistsOnRemote(
  apikey: string,
  appid: string,
  bundle: string,
  httpOptions?: { apiHost?: string },
): Promise<boolean> {
  const version = await fetchBundleVersionRow(apikey, appid, bundle, {
    ...httpOptions,
    includeDeleted: true,
  })
  return !!version
}

async function getLatestRemoteAppVersion(
  apikey: string,
  appid: string,
  httpOptions?: { apiHost?: string },
): Promise<string | null> {
  // Includes deleted bundles: their names stay occupied, so they still anchor auto-bump.
  try {
    const latest = await fetchLatestBundle({ apikey, apiHost: httpOptions?.apiHost }, appid)
    return latest?.name ?? null
  }
  catch (error) {
    log.warn(`Cannot fetch latest remote version ${formatError(error)}`)
    return null
  }
}

export async function findFreeAutoBumpCandidate(
  apikey: string,
  appid: string,
  startCandidate: string,
  level: AutoBumpLevel,
  baseVersion: string,
  httpOptions?: { apiHost?: string },
  checkExists: (candidate: string) => Promise<boolean> = candidate => versionExistsOnRemote(apikey, appid, candidate, httpOptions),
): Promise<string> {
  // Probe the first candidate alone so the common zero-collision path stays 1 RTT.
  const firstExists = await checkExists(startCandidate)
  if (!firstExists) {
    if (startCandidate !== baseVersion)
      log.info(`🔢 Auto-bumped (${level}) version from ${baseVersion} to ${startCandidate}`)
    return startCandidate
  }

  let candidate = autoBumpVersionBy(startCandidate, level)
  let attempts = 1
  while (attempts < AUTO_BUMP_MAX_ATTEMPTS) {
    const batchSize = Math.min(AUTO_BUMP_PROBE_BATCH_SIZE, AUTO_BUMP_MAX_ATTEMPTS - attempts)
    const batch: string[] = []
    for (let i = 0; i < batchSize; i++) {
      batch.push(candidate)
      candidate = autoBumpVersionBy(candidate, level)
    }
    attempts += batch.length

    const results = await Promise.allSettled(
      batch.map(version => Promise.resolve().then(() => checkExists(version))),
    )
    for (let i = 0; i < results.length; i++) {
      const result = results[i]
      if (result.status === 'rejected')
        throw result.reason
      if (!result.value) {
        const freeCandidate = batch[i]
        if (freeCandidate !== baseVersion)
          log.info(`🔢 Auto-bumped (${level}) version from ${baseVersion} to ${freeCandidate}`)
        return freeCandidate
      }
    }
  }

  uploadFail(`Could not find a free ${level}-bumped version after ${AUTO_BUMP_MAX_ATTEMPTS} attempts (started from ${baseVersion})`)
}

async function resolveAutoBumpVersion(
  apikey: string,
  appid: string,
  channels: string[],
  localBundle: string,
  level: AutoBumpLevel,
  httpOptions?: { apiHost?: string },
): Promise<string> {
  const primaryChannel = channels[0]
  const linked = await getLinkedBundleOnChannel(apikey, appid, primaryChannel, httpOptions)
  let baseVersion = linked?.name ?? null

  if (baseVersion) {
    log.info(`📦 Auto-bump base from channel ${primaryChannel}: ${baseVersion}`)
  }
  else {
    baseVersion = await getLatestRemoteAppVersion(apikey, appid, httpOptions)
    if (baseVersion)
      log.info(`📦 Auto-bump base from latest remote app version: ${baseVersion}`)
  }

  if (!baseVersion) {
    log.info(`ℹ️ No remote versions found for auto-bump, keeping local version ${localBundle}`)
    return findFreeAutoBumpCandidate(apikey, appid, localBundle, level, localBundle, httpOptions)
  }

  const candidate = autoBumpVersionBy(baseVersion, level)
  return findFreeAutoBumpCandidate(apikey, appid, candidate, level, baseVersion, httpOptions)
}

// It is really important that this function never terminates the program, it should always return.
async function getLinkedBundleOnChannel(
  apikey: string,
  appid: string,
  channel: string,
  httpOptions?: { apiHost?: string },
): Promise<LinkedChannelVersion> {
  const params = new URLSearchParams({
    app_id: appid,
    channel,
    page: '0',
  })
  const { data, error } = await invokeCapgoCliApi<{
    version?: { id?: number, name?: string, deleted?: boolean } | null
  }>(`channel?${params.toString()}`, {
    apikey,
    method: 'GET',
    body: undefined,
    apiHost: httpOptions?.apiHost,
  })

  if (error) {
    log.error(`Cannot delete linked bundle on upload ${formatError(error)}`)
    return null
  }

  const channelRow = Array.isArray(data) ? data[0] : data
  const version = channelRow?.version
  if (!version?.id || !version.name) {
    log.warn('No linked bundle found in the channel you are trying to upload to')
    return null
  }
  if (version.deleted) {
    log.warn('The linked bundle is already deleted')
    return null
  }

  return {
    id: version.id,
    name: version.name,
    deleted: version.deleted ?? false,
  }
}

// It is really important that this function never terminates the program, it should always return.
async function deleteLinkedBundleOnUpload(
  apikey: string,
  version: LinkedChannelVersion,
  appid: string,
  httpOptions?: { apiHost?: string },
) {
  if (!version)
    return

  const { error: deleteError } = await invokeCapgoCliApi('bundle', {
    apikey,
    method: 'DELETE',
    body: {
      app_id: appid,
      version: version.name,
    },
    apiHost: httpOptions?.apiHost,
  })

  if (deleteError) {
    log.error(`Cannot delete linked bundle on upload ${formatError(deleteError)}`)
    return
  }

  log.info(`Linked bundle ${version.name} deleted`)
}

type ChannelRows = Awaited<ReturnType<typeof fetchCliChannels>>

/** Channels read ahead per upload; a longer `--channel` list reads the rest one by one. */
const MAX_TARGETS_AHEAD = 5

/**
 * Reads a target channel and its promote permission while the checksum and compatibility checks run.
 * Only a found channel with the permission granted is returned: for anything else the normal step
 * asks again and reports the refusal itself. Never rejects, and stops with the upload (`signal`).
 */
async function readTargetAhead(client: CapgoClientType, appid: string, channel: string, signal: AbortSignal): Promise<ChannelRows | undefined> {
  // Not instrumented: a read dropped with the upload is not a failed API call.
  const target = { apikey: client.apikey, apiHost: client.apiHost, instrument: false, signal }
  try {
    const query = new URLSearchParams({ app_id: appid, name: channel })
    const { data: rows } = await invokeCapgoCliApi<ChannelRows>(`private/cli/channels?${query}`, { ...target, method: 'GET', body: undefined })
    const channelId = Array.isArray(rows) ? rows.find(row => row.name === channel)?.id : undefined
    if (!rows || !channelId)
      return undefined
    const { data } = await invokeCapgoCliApi<{ permissions?: Record<string, boolean> }>('private/cli/permissions', {
      ...target,
      body: { permissions: ['channel.promote_bundle'], app_id: appid, channel_id: channelId },
    })
    return data?.permissions?.['channel.promote_bundle'] === true ? rows : undefined
  }
  catch {
    return undefined
  }
}

async function findUploadTargetChannel(
  apikey: string,
  appid: string,
  channel: string,
  failOnError = true,
  httpOptions?: { apiHost?: string },
  knownRows?: ChannelRows,
): Promise<UploadTargetChannel | null> {
  // Caller-key read: upload keys with channel.promote_bundle / app.create_channel
  // do not necessarily have app.read_channels (required by GET /channel).
  let rows: ChannelRows
  try {
    rows = knownRows ?? await fetchCliChannels({ apikey, apiHost: httpOptions?.apiHost }, appid, channel)
  }
  catch (error) {
    if (failOnError)
      uploadFail(`Cannot check channel ${channel}: ${formatError(error)}`)
    return null
  }

  const channelRow = rows.find(row => row.name === channel)
  if (!channelRow?.id)
    return null

  const stableVersionId = channelRow.version ?? null

  return {
    id: channelRow.id,
    public: channelRow.public ?? false,
    version: stableVersionId,
    rollout_version: channelRow.rollout_version ?? null,
    rollout_enabled: channelRow.rollout_enabled ?? false,
    rollout_percentage_bps: channelRow.rollout_percentage_bps ?? null,
  }
}

export function selectUniqueLinkedBundlesToDelete(
  linkedBundlesToDelete: Array<{ channel: string, version: LinkedChannelVersion }>,
  updatedChannels: ReadonlySet<string>,
): Array<{ channel: string, version: NonNullable<LinkedChannelVersion> }> {
  const seenVersionIds = new Set<number>()
  const uniqueBundles: Array<{ channel: string, version: NonNullable<LinkedChannelVersion> }> = []
  for (const linkedBundle of linkedBundlesToDelete) {
    if (!updatedChannels.has(linkedBundle.channel))
      continue
    if (!linkedBundle.version || seenVersionIds.has(linkedBundle.version.id))
      continue
    seenVersionIds.add(linkedBundle.version.id)
    uniqueBundles.push({ channel: linkedBundle.channel, version: linkedBundle.version })
  }
  return uniqueBundles
}

export async function preflightRequiredChannelAssignments(
  client: CapgoClientType,
  apikey: string,
  appid: string,
  channels: string[],
  selfAssign = false,
  rolloutPercentageBps?: number,
  rolloutAdvance = false,
  httpOptions?: { apiHost?: string },
  targetsAhead?: Map<string, Promise<ChannelRows | undefined>>,
): Promise<Map<string, UploadTargetChannel | null>> {
  const uniqueChannels = Array.from(new Set(channels))
  const assignsRollout = rolloutPercentageBps != null || rolloutAdvance

  const entries = await runWorkerPool(uniqueChannels.length, UPLOAD_CHANNEL_CONCURRENCY, async (index) => {
    const channel = uniqueChannels[index]
    const promotableRows = await targetsAhead?.get(channel)
    const targetChannel = await findUploadTargetChannel(apikey, appid, channel, true, httpOptions, promotableRows)

    if (targetChannel) {
      const canPromoteTargetChannel = !!promotableRows || await hasCliPermission(client, apikey, 'channel.promote_bundle', { appId: appid, channelId: targetChannel.id })
      if (!canPromoteTargetChannel)
        uploadFail('Cannot set channel because this API key lacks channel.promote_bundle for the target channel')

      const requiresSettingsUpdate = selfAssign || assignsRollout
      if (requiresSettingsUpdate) {
        const canUpdateChannelSettings = await hasCliPermission(client, apikey, 'channel.update_settings', { appId: appid, channelId: targetChannel.id })
        if (!canUpdateChannelSettings) {
          uploadFail(selfAssign
            ? 'Cannot enable device self-assign because this API key lacks channel.update_settings'
            : 'Cannot set rollout because this API key lacks channel.update_settings for the target channel')
        }
      }

      if (assignsRollout && !targetChannel.version)
        uploadFail(`Cannot set rollout, channel ${channel} needs a stable bundle before using progressive rollout`)
      if (rolloutAdvance && targetChannel.rollout_version == null)
        uploadFail(`Cannot advance rollout, channel ${channel} has no rollout target to promote to stable`)
      if (rolloutAdvance && rolloutPercentageBps == null && !((targetChannel.rollout_percentage_bps ?? 0) > 0))
        uploadFail(`Cannot advance rollout, channel ${channel} has no rollout percentage to reuse. Pass --rollout or --rollout-percentage-bps`)

      return [channel, targetChannel] as const
    }

    if (assignsRollout)
      uploadFail(`Cannot set rollout, channel ${channel} must already exist with a stable bundle`)

    const canCreateChannel = await hasCliPermission(client, apikey, 'app.create_channel', { appId: appid })
    if (!canCreateChannel)
      uploadFail('Cannot create target channel because this API key lacks app.create_channel')

    return [channel, null] as const
  })

  return new Map(entries)
}

async function formatFunctionInvokeError(error: unknown): Promise<string> {
  const context = (error as { context?: { json?: () => Promise<unknown> } } | null)?.context
  if (context?.json) {
    try {
      return JSON.stringify(await context.json())
    }
    catch {
      // Fall back to the generic formatter when the error body cannot be read.
    }
  }

  return formatError(error)
}

/** The server refused to link the bundle: name channel.promote_bundle when that is what the key lacks. */
async function channelLinkFailureMessage(client: CapgoClientType, apikey: string, appid: string, targetChannel: UploadTargetChannel, detail: string): Promise<string> {
  const canPromote = await hasCliPermission(client, apikey, 'channel.promote_bundle', { appId: appid, channelId: targetChannel.id }, true).catch(() => true)
  return canPromote
    ? `Cannot set channel because this API key does not have the required RBAC permission. ${detail}`
    : 'Cannot set channel because this API key lacks channel.promote_bundle for the target channel'
}

async function promoteExistingChannel(
  client: CapgoClientType,
  apikey: string,
  appid: string,
  versionId: number,
  targetChannel: UploadTargetChannel,
  localConfig: localConfigType,
  displayBundleUrl: boolean,
  options?: { apiHost?: string },
): Promise<boolean> {
  const { error } = await invokeCapgoCliApi('bundle', {
    apikey,
    method: 'PUT',
    body: {
      app_id: appid,
      version_id: versionId,
      channel_id: targetChannel.id,
    },
    apiHost: options?.apiHost,
  })

  if (error) {
    await uploadFailIfChannelError(error, async () => channelLinkFailureMessage(client, apikey, appid, targetChannel, await formatFunctionInvokeError(error)))
  }

  const bundleUrl = `${localConfig.hostWeb}/app/${appid}/channel/${targetChannel.id}`
  if (targetChannel.rollout_enabled && targetChannel.rollout_version != null) {
    log.warn('This channel has an active progressive rollout. Linking this bundle as the stable version resets that rollout, so devices receive the new bundle instead of the previous rollout target.')
  }
  else if (targetChannel.public) {
    log.info('Your update is now available in your public channel 🎉')
  }
  else {
    log.info(`Link device to this bundle to try it: ${bundleUrl}`)
  }

  if (displayBundleUrl)
    log.info(`Bundle url: ${bundleUrl}`)
  return true
}

async function setVersionInChannel(
  client: CapgoClientType,
  apikey: string,
  displayBundleUrl: boolean,
  bundle: string,
  versionId: number,
  channel: string,
  userId: string,
  orgId: string,
  appid: string,
  localConfig: localConfigType,
  targetChannel: UploadTargetChannel | null,
  requireChannelAssignment = false,
  selfAssign?: boolean,
  cliHost?: { apiHost?: string },
): Promise<boolean> {
  const canCreateChannel = targetChannel === null
    && await hasCliPermission(client, apikey, 'app.create_channel', { appId: appid })

  // preflightRequiredChannelAssignments already required channel.promote_bundle before the upload, and
  // PUT /bundle and POST /channel enforce it again on the write.
  if (targetChannel) {
    if (selfAssign) {
      const canUpdateChannelSettings = await hasCliPermission(client, apikey, 'channel.update_settings', { appId: appid, channelId: targetChannel.id })
      if (!canUpdateChannelSettings) {
        log.warn('Cannot enable device self-assign because this API key lacks channel.update_settings')
        return promoteExistingChannel(client, apikey, appid, versionId, targetChannel, localConfig, displayBundleUrl, cliHost)
      }
    }

    if (!selfAssign)
      return promoteExistingChannel(client, apikey, appid, versionId, targetChannel, localConfig, displayBundleUrl, cliHost)

    const { error: dbError3, data } = await invokeCapgoCliApi<{ id?: number, public?: boolean }>('channel', {
      apikey,
      method: 'POST',
      body: {
        app_id: appid,
        channel,
        version: bundle,
        allow_device_self_set: true,
      },
      apiHost: cliHost?.apiHost,
    })
    if (dbError3) {
      await uploadFailIfChannelError(dbError3, () => channelLinkFailureMessage(client, apikey, appid, targetChannel, formatError(dbError3)))
    }
    // POST /channel returns only { status } for existing channels; fall back to the row read earlier.
    const channelId = Number(data?.id ?? targetChannel.id)
    if (Number.isSafeInteger(channelId)) {
      const bundleUrl = `${localConfig.hostWeb}/app/${appid}/channel/${channelId}`
      if (targetChannel.rollout_enabled && targetChannel.rollout_version != null) {
        log.warn('This channel has an active progressive rollout. Linking this bundle as the stable version resets that rollout, so devices receive the new bundle instead of the previous rollout target.')
      }
      else if (data?.public ?? targetChannel.public) {
        log.info('Your update is now available in your public channel 🎉')
      }
      else {
        log.info(`Link device to this bundle to try it: ${bundleUrl}`)
      }
      if (displayBundleUrl)
        log.info(`Bundle url: ${bundleUrl}`)
    }
    return true
  }

  // The channel endpoint creates the preview channel, receives its scoped
  // lifecycle binding, and promotes this bundle in one transaction.
  if (canCreateChannel) {
    const { error, data } = await invokeCapgoCliApi('channel', {
      apikey,
      method: 'POST',
      body: {
        app_id: appid,
        channel,
        version: bundle,
        ...(selfAssign ? { allow_device_self_set: true } : {}),
      },
      apiHost: cliHost?.apiHost,
    })
    if (error) {
      await uploadFailIfChannelError(error, async () => `Cannot create channel and set its bundle because this API key does not have the required RBAC permission. ${await formatFunctionInvokeError(error)}`)
    }

    const createdChannel = data as { id?: unknown, public?: unknown } | null
    let createdChannelId = Number(createdChannel?.id)
    let createdChannelPublic = createdChannel?.public === true
    if (!Number.isSafeInteger(createdChannelId) || typeof createdChannel?.public !== 'boolean') {
      // Older channel endpoints do not return metadata, so only their fallback reads the new channel.
      const fallbackChannel = await findUploadTargetChannel(apikey, appid, channel, false, cliHost)
      const fallbackChannelId = Number(fallbackChannel?.id)
      if (!Number.isSafeInteger(fallbackChannelId)) {
        if (!Number.isSafeInteger(createdChannelId)) {
          log.info('Your update is now available 🎉')
          return true
        }
      }
      else {
        createdChannelId = fallbackChannelId
        createdChannelPublic = fallbackChannel?.public === true
      }
    }

    const bundleUrl = `${localConfig.hostWeb}/app/${appid}/channel/${createdChannelId}`
    if (createdChannelPublic)
      log.info('Your update is now available in your public channel 🎉')
    else
      log.info(`Link device to this bundle to try it: ${bundleUrl}`)

    if (displayBundleUrl)
      log.info(`Bundle url: ${bundleUrl}`)
    return true
  }

  const message = 'Cannot create target channel because this API key lacks app.create_channel'
  if (requireChannelAssignment)
    uploadFail(message)
  log.warn(message)
  return false
}

async function setRolloutVersionInChannel(
  client: CapgoClientType,
  apikey: string,
  displayBundleUrl: boolean,
  bundle: string,
  versionId: number,
  channel: string,
  appid: string,
  localConfig: localConfigType,
  targetChannel: UploadTargetChannel | null,
  rolloutPercentageBps: number,
  rolloutCacheTtlSeconds?: number,
  selfAssign?: boolean,
  cliHost?: { apiHost?: string },
  promoteCurrentRollout = false,
): Promise<boolean> {
  if (!targetChannel)
    uploadFail(`Cannot set rollout, channel ${channel} must already exist with a stable bundle`)
  if (!targetChannel.version)
    uploadFail(`Cannot set rollout, channel ${channel} needs a stable bundle before using progressive rollout`)
  if (promoteCurrentRollout && targetChannel.rollout_version == null)
    uploadFail(`Cannot advance rollout, channel ${channel} has no rollout target to promote to stable`)

  const [canPromote, canUpdateSettings] = await Promise.all([
    hasCliPermission(client, apikey, 'channel.promote_bundle', { appId: appid, channelId: targetChannel.id }),
    hasCliPermission(client, apikey, 'channel.update_settings', { appId: appid, channelId: targetChannel.id }),
  ])
  if (!canPromote)
    uploadFail('Cannot set rollout because this API key lacks channel.promote_bundle for the target channel')
  if (!canUpdateSettings)
    uploadFail('Cannot set rollout because this API key lacks channel.update_settings for the target channel')

  const shouldResumeSameRollout = targetChannel.rollout_version === versionId && rolloutPercentageBps > 0
  const { error: rolloutError } = await invokeCapgoCliApi('channel', {
    apikey,
    method: 'POST',
    body: {
      app_id: appid,
      channel,
      rolloutVersion: bundle,
      rolloutPercentageBps,
      rolloutEnabled: rolloutPercentageBps > 0,
      ...(promoteCurrentRollout ? { advanceRollout: true } : {}),
      ...(shouldResumeSameRollout ? { rolloutPaused: false } : {}),
      ...(rolloutCacheTtlSeconds != null ? { rolloutCacheTtlSeconds } : {}),
      ...(selfAssign ? { allow_device_self_set: true } : {}),
    },
    apiHost: cliHost?.apiHost,
  })

  if (rolloutError) {
    await uploadFailIfChannelError(rolloutError, async () => `Cannot set rollout in channel ${await formatFunctionInvokeError(rolloutError)}`)
  }

  const bundleUrl = `${localConfig.hostWeb}/app/${appid}/channel/${targetChannel.id}`
  if (promoteCurrentRollout)
    log.info(`Promoted the previous rollout to stable on ${channel} and set @${bundle} as the new rollout target (${formatRolloutPercentage(rolloutPercentageBps)})`)
  else
    log.info(`Set ${appid} channel ${channel} rollout target to @${bundle} (${formatRolloutPercentage(rolloutPercentageBps)})`)
  if (displayBundleUrl)
    log.info(`Bundle url: ${bundleUrl}`)
  return true
}
export async function getDefaultUploadChannel(
  appId: string,
  apikey: string,
  hostWeb: string,
  httpOptions?: { apiHost?: string },
) {
  const { error, data } = await invokeCapgoCliApi<{ default_upload_channel?: string }>(
    `app/${encodeURIComponent(appId)}`,
    {
      apikey,
      method: 'GET',
      body: undefined,
      apiHost: httpOptions?.apiHost,
    },
  )

  if (error || !data?.default_upload_channel) {
    throw new Error(`Cannot find default upload channel: ${formatError(error)}. You can set it here: ${hostWeb}/app/${appId}/info`)
  }

  return data.default_upload_channel
}

export async function uploadBundleInternal(preAppid: string, options: OptionsUpload, silent = false, reporter?: UploadReporter): Promise<UploadBundleResult> {
  return runWithUploadReporter(reporter, async () => {
    // Every exit path (version persistence, manifest authorization, ZIP upload or delta failures)
    // must remove the prepared delta bytes; a long-lived SDK/MCP process would otherwise keep a
    // bundle-sized temp directory per failed upload until it exits.
    const payloadCaches = new Set<ManifestPayloadCache>()
    if (!silent)
      getUploadReporter().intro(`Uploading with CLI version ${pack.version}`)
    const updateCheck = startUpdateCheck(getUploadReporter())
    const ended = new AbortController()
    try {
      return await uploadBundleInternalWithReporter(preAppid, options, silent, payloadCaches, updateCheck.report, ended.signal)
    }
    finally {
      ended.abort()
      updateCheck.report()
      updateCheck.stop()
      await Promise.all([...payloadCaches].map(cache => cache.dispose()))
    }
  })
}

async function uploadBundleInternalWithReporter(preAppid: string, options: OptionsUpload, silent: boolean, payloadCaches: Set<ManifestPayloadCache>, reportUpdate: () => void, ended: AbortSignal): Promise<UploadBundleResult> {
  let sessionKey: Buffer | undefined
  const pm = getPMAndCommand()
  const s3UploadConfig = resolveS3UploadConfig(options)

  if (options.verbose) {
    log.info(`[Verbose] Starting upload process with options:`)
    log.info(`  - API key: ${options.apikey ? 'provided' : 'from saved key'}`)
    log.info(`  - Path: ${options.path || 'from capacitor config'}`)
    log.info(`  - Channel: ${options.channel || 'from default upload channel'}`)
    log.info(`  - Bundle: ${options.bundle || 'auto-detected'}`)
    log.info(`  - External: ${options.external || 'false'}`)
    log.info(`  - Encryption: ${options.keyV2 || options.keyDataV2 ? 'v2' : options.key === false ? 'disabled' : 'auto'}`)
    log.info(`  - Upload method: ${options.tus ? 'TUS' : options.zip ? 'ZIP' : 'auto'}`)
    log.info(`  - Delta updates: ${options.delta || options.partial ? 'enabled' : 'disabled'}`)
  }

  const apikey = getApikey(options)
  if (options.verbose)
    log.info(`[Verbose] API key retrieved successfully`)

  const extConfig = await loadUploadProjectConfig(options, { appId: preAppid })
  if (options.verbose) {
    log.info(isCordovaMode(options.mode)
      ? `[Verbose] Cordova project config resolved (webDir: ${extConfig.config.webDir})`
      : `[Verbose] Capacitor config loaded successfully`)
  }

  // Record whether the user explicitly asked for a delta/partial upload BEFORE
  // any mutation of `options.delta`, while preserving the captured value across
  // recursive version-bump retries. The instant-update auto-enable below and the
  // flag fold later both set `options.delta = true`, so reading it back afterwards
  // cannot tell an auto-enabled delta from an explicit `--delta`.
  options.userRequestedDelta ??= !!(options.partial || options.delta || options.partialOnly || options.deltaOnly)

  const manifestPin = extConfig.config?.plugins?.CapacitorUpdater?.manifestPublicKey
  if (manifestPin) {
    options.userRequestedDelta = true
    options.delta = true
  }

  // Check if instant updates are enabled and auto-enable delta updates.
  const instantUpdateEnabled = usesAlwaysDirectUpdate(extConfig?.config?.plugins?.CapacitorUpdater)
  const interactive = canPromptInteractively({ silent })
  // S3 uploads are ZIP only, so never auto-enable delta for them.
  if (instantUpdateEnabled && options.delta === undefined && !hasS3UploadConfig(options)) {
    if (interactive) {
      log.info('💡 Instant updates are enabled in your config')
      log.info('   Delta updates send only changed files instead of the full bundle')
      const enableDelta = await pConfirm({
        message: 'Enable delta updates for this upload? (Recommended with instant updates)',
        initialValue: true,
      })
      if (!pIsCancel(enableDelta) && enableDelta) {
        options.delta = true
        if (options.verbose)
          log.info(`[Verbose] Delta updates auto-enabled due to instant update configuration`)
      }
    }
    else if (!silent) {
      // Non-interactive mode (CI/CD): auto-enable unless explicitly disabled
      if (options.delta !== false) {
        options.delta = true
        if (options.verbose)
          log.info(`[Verbose] Delta updates auto-enabled in CI/CD mode due to instant update configuration`)
      }
    }
  }

  // Loads the API config beside the files config. createCapgoClient below reuses it, or asks again and reports the failure.
  const apiConfigLoad = createCapgoClient(apikey, options.apiHost, true, undefined, options.filesHost).catch(() => {})
  const fileConfig = await getRemoteFileConfig(apikey)
  reportUpdate()
  if (options.verbose) {
    log.info(`[Verbose] Remote file config retrieved:`)
    log.info(`  - Max upload length: ${Math.floor(fileConfig.maxUploadLength / 1024 / 1024)} MB`)
    log.info(`  - Alert upload size: ${Math.floor(fileConfig.alertUploadSize / 1024 / 1024)} MB`)
    log.info(`  - TUS upload: ${fileConfig.TUSUpload ? 'enabled' : 'disabled'}`)
    log.info(`  - TUS upload forced: ${fileConfig.TUSUploadForced ? 'yes' : 'no'}`)
    log.info(`  - Delta upload: ${fileConfig.partialUpload ? 'enabled' : 'disabled'}`)
    log.info(`  - Max chunk size: ${Math.floor(fileConfig.maxChunkSize / 1024 / 1024)} MB`)
  }

  const { appid, path } = await getAppIdAndPath(preAppid, options, extConfig.config, interactive)
  const manifestKey = manifestSigningKey(manifestPin, process.env.CAPGO_ML_DSA_KEY_FILE, path)
  if (options.verbose)
    log.info(`[Verbose] App ID: ${appid}, Build path: ${path}`)

  if (options.keyVault) {
    assertKeyVaultOptions(options)
    // Decrypted in memory only; the key file never touches the disk.
    options.keyDataV2 = await loadPrivateKeyFromVault(appid, { apikey, apiHost: options.apiHost, vaultSecretFile: options.vaultSecretFile })
    options.keyVault = false
    // Encryption is now on: rerun the checks that depend on it (for example --force-crc32-checksum).
    checkValidOptions(options)
  }

  if (normalizeAutoBumpInput(options.autoBump) && options.bundle)
    uploadFail('Cannot use --bundle (-b) and --auto-bump together. Omit --bundle to auto-increment from the latest remote version.')

  let bundle = await getBundle(extConfig.config, options)
  if (options.verbose)
    log.info(`[Verbose] Bundle version: ${bundle}`)

  const defaultStorageProvider: Exclude<UploadBundleResult['storageProvider'], undefined> = options.external ? 'external' : 'r2-direct'
  let encryptionMethod: UploadBundleResult['encryptionMethod'] = 'none'
  const uploadTelemetry: Omit<UploadTelemetry, 'encryption'> = {}

  await checkNotifyAppReady(options, path, interactive)
  if (options.verbose)
    log.info(`[Verbose] Code check passed (notifyAppReady found and index.html present)`)

  const localConfig = await getLocalConfig()
  if (options.verbose)
    log.info(`[Verbose] Local config loaded: host=${localConfig.hostWeb}`)

  await apiConfigLoad
  const client = await createCapgoClient(apikey, options.apiHost, false, undefined, options.filesHost)
  if (options.verbose)
    log.info(`[Verbose] Capgo API client created successfully`)

  // One backend preflight BEFORE sending any bundle bytes: 2FA policy, app existence,
  // app.upload_bundle permission, storage plan and org CLI warnings. Otherwise the whole
  // bundle uploads first and the files backend rejects the TUS request with a raw
  // `app_not_found` 404, hiding the actionable `app add` guidance.
  const preflight = await runCliPreflight(client, {
    appId: appid,
    permission: 'app.upload_bundle',
    plan: 'upload',
    cliVersion: pack.version,
  }, {
    silent,
    permissionDeniedMessage: `Insufficient permissions for app ${appid}. Required RBAC permission for this action: app.upload_bundle.`,
  })
  if (options.verbose)
    log.info(`[Verbose] Preflight passed: app exists, app.upload_bundle granted, storage plan valid`)

  const userId = preflight?.userId ?? await resolveUserIdFromApiKey(client, apikey)
  if (options.verbose)
    log.info(`[Verbose] User verified successfully, user_id: ${userId}`)

  const requestedChannels = parseUploadChannels(options.channel)
  if (options.channel !== undefined && requestedChannels.length === 0)
    uploadFail('Missing channel name, pass one channel or a comma-separated list with --channel')

  const defaultUploadChannel = requestedChannels.length > 0 ? null : await getDefaultUploadChannel(appid, apikey, localConfig.hostWeb, options)
  const channels = requestedChannels.length > 0 ? requestedChannels : parseUploadChannels(defaultUploadChannel || 'production')
  if (channels.length === 0)
    uploadFail('Cannot resolve target channel')

  const channelLabel = formatUploadChannels(channels)
  let channelsToAssign = channels
  const rolloutPercentageBps = getUploadRolloutPercentageBps(options)
  if (options.verbose)
    log.info(`[Verbose] Target channel${channels.length > 1 ? 's' : ''}: ${channelLabel}`)

  // Preflight resolves the owner org; fall back to the app lookup when it was skipped.
  const orgId = preflight?.orgId ?? await getOrganizationId(apikey, appid, { apiHost: options.apiHost })
  if (options.verbose)
    log.info(`[Verbose] Organization ID: ${orgId}`)

  const autoBumpInput = normalizeAutoBumpInput(options.autoBump)
  if (autoBumpInput) {
    let level: AutoBumpLevel
    if (autoBumpInput === 'ai') {
      const decision = await resolveAutoBumpLevelFromAi({
        client,
        appid,
        channels,
        path,
        apikey,
        options: {
          apiHost: options.apiHost,
        },
      })
      log.info(`🤖 AI auto-bump chose ${decision.level}: ${decision.reason}`)
      level = decision.level
    }
    else {
      level = autoBumpInput
    }
    if (options.verbose)
      log.info(`[Verbose] Resolving auto-bump (${level}) version from channel/app remote versions...`)
    bundle = await resolveAutoBumpVersion(apikey, appid, channels, bundle, level, options)
    if (options.verbose)
      log.info(`[Verbose] Bundle version after auto-bump: ${bundle}`)
  }

  if (options.autoSetBundle) {
    if (isCordovaMode(options.mode)) {
      log.warn('--auto-set-bundle is not supported in Cordova mode (no capacitor.config to update)')
    }
    else {
      await updateConfigUpdater({ version: bundle })
      if (options.verbose)
        log.info(`[Verbose] Auto-set bundle version in ${extConfig.path}`)
    }
  }

  reportUpdate()
  log.info(`Upload ${appid}@${bundle} started from path "${path}" to Capgo cloud`)

  if (options.verbose)
    log.info(`[Verbose] Checking if version ${bundle} already exists...`)

  // Enable interactive mode only when TTY is available
  const versionExistsResult = await checkVersionExists(apikey, appid, bundle, {
    versionExistsOk: options.versionExistsOk,
    interactive,
    apiHost: options.apiHost,
    pinned: !!manifestKey,
  })

  if (options.verbose)
    log.info(`[Verbose] Version exists check: ${versionExistsResult ? (typeof versionExistsResult === 'string' ? `retry with ${versionExistsResult}` : 'yes (skipping)') : 'no (continuing)'}`)

  // If version exists and we got a boolean true, skip
  if (versionExistsResult === true) {
    return {
      success: true,
      appId: appid,
      skipped: true,
      reason: 'VERSION_EXISTS',
      bundle,
      checksum: null,
      encryptionMethod,
      storageProvider: defaultStorageProvider,
    }
  }

  // If we got a new version string, retry with that version
  if (typeof versionExistsResult === 'string') {
    log.info(`Retrying upload with new version: ${versionExistsResult}`)
    // Clear autoBump: retry already chose an explicit bundle; keeping autoBump
    // would trip the user-facing --bundle + --auto-bump guard.
    return uploadBundleInternal(preAppid, { ...options, bundle: versionExistsResult, autoBump: undefined }, silent)
  }

  if (options.external && !options.external.startsWith('https://')) {
    uploadFail(`External link should should start with "https://" current is "${options.external}"`)
  }

  const currentBundles = new Map<string, CurrentBundleResponse>()
  const targetsAhead = new Map<string, Promise<ChannelRows | undefined>>()

  let zipped: Buffer | null = null
  let finalKeyData = ''
  let preparedBundle: Awaited<ReturnType<typeof prepareBundleFile>> | undefined
  if (!options.external) {
    if (options.verbose)
      log.info(`[Verbose] Preparing bundle file from path: ${path}`)

    const publicKeyFromConfig = extConfig.config?.plugins?.CapacitorUpdater?.publicKey
    preparedBundle = await prepareBundleFile(path, options, apikey, orgId, appid, fileConfig.maxUploadLength, fileConfig.alertUploadSize, publicKeyFromConfig)
    sessionKey = preparedBundle.sessionKey
    zipped = preparedBundle.zipped
    encryptionMethod = preparedBundle.encryptionMethod
    finalKeyData = preparedBundle.finalKeyData

    if (options.verbose) {
      log.info(`[Verbose] Bundle prepared:`)
      log.info(`  - Size: ${Math.floor((preparedBundle.zipped?.byteLength ?? 0) / 1024)} KB`)
      log.info(`  - Checksum: ${preparedBundle.checksum}`)
      log.info(`  - Encryption: ${preparedBundle.encryptionMethod}`)
      log.info(`  - IV Session Key: ${preparedBundle.ivSessionKey ? 'present' : 'none'}`)
      log.info(`  - Key ID: ${preparedBundle.keyId || 'none'}`)
    }
    // A rollout is decided from the channel's current values, so it keeps reading them last.
    if (rolloutPercentageBps == null && !options.rolloutAdvance) {
      for (const channel of channels.slice(0, MAX_TARGETS_AHEAD))
        targetsAhead.set(channel, readTargetAhead(client, appid, channel, ended))
    }
    if (shouldCheckZipChecksum(options, rolloutPercentageBps, !!manifestKey)) {
      if (options.verbose)
        log.info(`[Verbose] Checking for duplicate checksum...`)
      // V4 checksums sign bytes encrypted with a fresh session key: compare the signed plaintext digest instead.
      const signingKey = preparedBundle.encryptionMethod === 'v2' ? preparedBundle.finalKeyData : ''
      const contentKey = signingKey
        ? (checksum: string) => signedChecksumContentKey(checksum, signingKey)
        : undefined
      channelsToAssign = await getChannelsToAssignAfterChecksumCheck(apikey, appid, channels, preparedBundle.checksum, options, contentKey, currentBundles)
      if (options.verbose)
        log.info(`[Verbose] Checksum is unique or already satisfied across target channels`)
    }
  }

  const assignmentChannelLabel = formatUploadChannels(channelsToAssign)
  if (options.verbose)
    log.info(`[Verbose] Checking compatibility with channel${channelsToAssign.length > 1 ? 's' : ''} ${assignmentChannelLabel}...`)

  const compatibilityResults = await verifyCompatibilityForChannels(apikey, pm, options, channelsToAssign, appid, bundle, orgId, undefined, currentBundles)

  const nativePackages = compatibilityResults.find(result => result.nativePackages)?.nativePackages
  const minUpdateVersion = pickHighestMinUpdateVersion(compatibilityResults)
  const incompatibleResults = compatibilityResults.filter(result => result.compatibility.result === 'incompatible')
  const incompatible = incompatibleResults.length > 0
  const incompatibleCount = incompatibleResults.reduce((count, result) => Math.max(count, result.incompatibleCount), 0)
  const incompatibleChannelLabel = formatUploadChannels(incompatibleResults.map(result => result.channel))

  // `--fail-on-incompatible`: abort the upload (exit non-zero) instead of shipping
  // an OTA update that cannot take effect without a native build. Emits a single
  // fire-and-forget telemetry event, then throws a dedicated error so the retry
  // prompt in `uploadBundle` is skipped. Closes over the upload context.
  const uploadFailIncompatible = (): never => {
    const blockedChannelLabel = incompatibleChannelLabel || assignmentChannelLabel
    void trackEvent({
      channel: 'bundle',
      event: 'Bundle Upload Blocked',
      apikey: options.apikey,
      appId: appid,
      orgId,
      tags: { reason: 'incompatible', channel: blockedChannelLabel, channel_name: blockedChannelLabel, channel_names: blockedChannelLabel, channel_count: incompatibleResults.length || channelsToAssign.length, incompatible_count: incompatibleCount, interactive },
    })
    const channelText = incompatibleResults.length === 1 ? 'channel' : 'channels'
    const message = `Upload aborted: bundle is incompatible with ${channelText} "${blockedChannelLabel}" (${incompatibleCount} native package(s) changed). A native build / app-store update is required. Run a native build with Capgo Builder (https://capgo.app/docs/cli/cloud-build/), or remove --fail-on-incompatible to upload anyway.`
    log.error(message)
    throw new IncompatibleBundleError(message)
  }

  // Incompatible bundle => a native build is required. Offer Capgo Builder:
  // onboarding if the app has no build credentials, otherwise a native build.
  // Accepting skips this OTA upload (a native build supersedes it). Skipped
  // entirely for the programmatic SDK path (silent), which must not prompt,
  // print, or emit CTA telemetry. Also skipped when `--accept-incompatible`
  // is set: the caller already marked the mismatch as handled.
  if (incompatible && !silent && !options.acceptIncompatible) {
    // CI / non-interactive with the flag: hard fail now, before the promotional
    // Builder ad prints (there is no escape-hatch prompt to offer).
    if (options.failOnIncompatible && !interactive)
      uploadFailIncompatible()

    const hasCredentials = (await loadSavedCredentials(appid)) !== null
    // A key that can upload but not build (an upload-only role) would accept the
    // offer and then be refused. If the check itself fails, still offer Builder:
    // the build commands run their own permission check.
    const canBuild = await hasCliPermission(client, apikey, 'app.build_native', { appId: appid }, true).catch(() => true)
    const builderAction = await maybePromptBuilderCta({ incompatible, interactive, hasCredentials, canBuild, appId: appid, orgId, apikey, incompatibleCount })
    if (builderAction === 'abort')
      uploadCancel()

    if (builderAction !== 'continue') {
      // Skip the OTA upload and hand the launch back to the CLI entry point, which
      // runs the Ink-based build commands. Doing it here would pull `ink` into the
      // programmatic SDK bundle (which also imports this module).
      return {
        success: true,
        appId: appid,
        skipped: true,
        reason: 'NATIVE_BUILD',
        builderAction,
        bundle,
        checksum: null,
        encryptionMethod,
        storageProvider: defaultStorageProvider,
      }
    }

    // Interactive and the user declined the native-build escape hatch.
    if (shouldBlockIncompatibleUpload({ incompatible, failOnIncompatible: !!options.failOnIncompatible, interactive, builderAction }))
      uploadFailIncompatible()
  }
  else if (incompatible && options.acceptIncompatible && !silent) {
    log.warn('Proceeding because --accept-incompatible was set. The incompatible-bundle crash warning will not be emailed.')
  }
  if (options.verbose) {
    log.info(`[Verbose] Compatibility check completed:`)
    log.info(`  - Native packages: ${nativePackages ? nativePackages.length : 0}`)
    log.info(`  - Min update version: ${minUpdateVersion || 'none'}`)
  }

  if (options.deleteLinkedBundleOnUpload) {
    log.warn(`Deleting linked bundle on upload is destructive, it will delete the currently linked bundle in the target channel${channelsToAssign.length > 1 ? 's' : ''}: ${assignmentChannelLabel}.`)
    log.warn('Please make sure you want to do this, if you are not sure, please do not use this option.')
  }
  const channelAssignmentRequired = channelsToAssign.length > 0
  // An incompatible bundle can wait on a prompt for minutes: read the channels again after it.
  const uploadTargetChannels = channelAssignmentRequired
    ? await preflightRequiredChannelAssignments(client, apikey, appid, channelsToAssign, !!options.selfAssign, rolloutPercentageBps, !!options.rolloutAdvance, options, incompatible ? undefined : targetsAhead)
    : new Map<string, UploadTargetChannel | null>()
  const versionData = {
    name: bundle,
    app_id: appid,
    session_key: options.external ? options.ivSessionKey : preparedBundle?.ivSessionKey,
    external_url: options.external,
    storage_provider: defaultStorageProvider,
    min_update_version: minUpdateVersion,
    native_packages: nativePackages,
    owner_org: orgId,
    user_id: userId,
    checksum: options.external ? options.encryptedChecksum : preparedBundle?.checksum,
    link: options.link || null,
    comment: options.comment || null,
    key_id: preparedBundle?.keyId || undefined,
    cli_version: pack.version,
  } as AppVersionInsert

  if (options.external) {
    if (options.verbose)
      log.info(`[Verbose] Using external URL: ${options.external}`)

    await sendEvent(apikey, {
      channel: 'app',
      event: 'App external',
      org_id: orgId,
      tracking_version: 2,
      tags: {
        'app-id': appid,
      },
    }, options.verbose)

    if (options.verbose) {
      log.info(`[Verbose] External bundle configured:`)
      log.info(`  - URL: ${options.external}`)
      log.info(`  - IV Session Key: ${options.ivSessionKey ? 'provided' : 'none'}`)
      log.info(`  - Encrypted Checksum: ${options.encryptedChecksum ? 'provided' : 'none'}`)
    }
  }

  if (options.zip) {
    options.tus = false
    if (options.verbose)
      log.info(`[Verbose] Upload method: ZIP (explicitly set via --zip)`)
  }
  // ALLOW TO OVERRIDE THE FILE CONFIG WITH THE OPTIONS IF THE FILE CONFIG IS FORCED
  else if (!fileConfig.TUSUpload || options.external) {
    options.tus = false
    if (options.verbose)
      log.info(`[Verbose] Upload method: Standard (TUS not available or external URL)`)
  }
  else {
    options.tus = options.tus || fileConfig.TUSUploadForced
    if (options.verbose)
      log.info(`[Verbose] Upload method: ${options.tus ? 'TUS (resumable)' : 'Standard'}`)
  }
  if (!fileConfig.partialUpload || options.external) {
    options.delta = false
    if (options.verbose && options.external)
      log.info(`[Verbose] Delta updates disabled (not available with external URLs)`)
  }
  else {
    options.delta = options.delta || options.partial || options.deltaOnly || options.partialOnly || fileConfig.partialUploadForced
    if (options.verbose)
      log.info(`[Verbose] Delta updates: ${options.delta ? 'enabled' : 'disabled'}`)
  }

  const { supportsHexChecksum, checksumSignatureFormat } = await resolveDeltaEncryptionSettings(options, encryptionMethod)

  if (options.verbose && options.delta)
    log.info(`[Verbose] Preparing delta update manifest...`)

  const manifest: manifestType = options.delta ? await generateDeltaManifest(path, options.encryptDelta ? encryptionMethod : 'none', finalKeyData, checksumSignatureFormat) : []

  const encryptionData = versionData.session_key && options.encryptDelta && sessionKey
    ? {
        sessionKey,
        ivSessionKey: versionData.session_key,
        ...(checksumSignatureFormat === 'v4' && { checksumV4PrivateKey: finalKeyData }),
      }
    : undefined
  if (manifestKey && (!options.delta || s3UploadConfig || options.dryUpload))
    uploadFail('ML-DSA-65 requires a Capgo delta upload')
  const shouldRequestManifestUpload = !!(options.delta && !options.dryUpload && !s3UploadConfig)
  const manifestUploadAutoEnabled = isManifestUploadAutoEnabled(!!options.userRequestedDelta, shouldUploadFullZip(options))
  if (shouldRequestManifestUpload && manifest.length === 0) {
    if (options.userRequestedDelta)
      uploadFail('Cannot request a manifest upload for an empty manifest')
    log.warn('Delta upload was auto-enabled, but the generated manifest is empty; continuing with ZIP-only upload')
    options.delta = false
  }
  let manifestUploadEntries: Awaited<ReturnType<typeof prepareManifestUploadEntries>> | undefined
  // Prepared delta bytes live in a temp directory until uploadPartial sends them.
  let manifestPayloadCache: ManifestPayloadCache | undefined
  if (shouldRequestManifestUpload && options.delta) {
    try {
      manifestPayloadCache = await ManifestPayloadCache.create()
      payloadCaches.add(manifestPayloadCache)
      manifestUploadEntries = await prepareManifestUploadEntries(manifest, path, encryptionData, options, undefined, manifestPayloadCache)
    }
    catch (error) {
      await manifestPayloadCache?.dispose()
      manifestPayloadCache = undefined
      if (!manifestUploadAutoEnabled || !(error instanceof PartialUploadValidationError))
        throw error
      log.warn(`${error.message} Continuing with ZIP-only upload.`)
      options.delta = false
    }
  }

  if (options.verbose && options.delta)
    log.info(`[Verbose] Delta manifest prepared with ${manifest.length} files`)

  // Refuse before creating a version row or uploading files (matches set_manifest cap).
  if (options.delta && manifest.length > MAX_MANIFEST_ENTRIES)
    uploadFail(deltaManifestTooLargeMessage(manifest.length))

  if (options.verbose)
    log.info(`[Verbose] Creating version record in database...`)

  const versionId = await persistVersionData(apikey, versionData, 'add', options)

  if (options.verbose)
    log.info(`[Verbose] Version record created successfully`)

  let manifestUploadAuthorization: ResolvedManifestUpload | undefined
  if (manifestUploadEntries) {
    const fileHashFormat = manifestUploadFileHashFormat(!!encryptionData, supportsHexChecksum)
    try {
      manifestUploadAuthorization = await requestManifestUpload(apikey, {
        protocol_version: MANIFEST_UPLOAD_PROTOCOL_VERSION,
        version_id: versionId,
        delta_encryption: { enabled: !!encryptionData },
        manifest_upload_auto_enabled: manifestUploadAutoEnabled,
        file_hash_format: fileHashFormat,
        entries: manifestUploadEntries,
      }, options)
    }
    catch (error) {
      if (manifestUploadAutoEnabled) {
        log.warn(`Cannot authorize manifest upload; continuing with ZIP-only upload. ${formatError(error)}`)
        options.delta = false
      }
      else {
        try {
          await deletedFailedVersion(apikey, appid, bundle, options)
        }
        catch (cleanupError) {
          uploadFail(`Cannot authorize manifest upload ${formatError(error)}. Cleanup of the incomplete version also failed (${formatError(cleanupError)}); delete bundle ${bundle} manually before retrying.`)
        }
        uploadFail(`Cannot authorize manifest upload ${formatError(error)}`)
      }
    }
  }

  if (options.dryUpload) {
    if (options.verbose)
      log.info(`[Verbose] Dry upload mode: skipping bundle publishing and channel assignment`)
    if (!silent)
      getUploadReporter().outro('Dry upload saved bundle metadata without uploading files or updating channels')
    return {
      success: true,
      appId: appid,
      bundle,
      checksum: versionData.checksum ?? null,
      encryptionMethod,
      sessionKey: sessionKey ? sessionKey.toString('base64') : undefined,
      ivSessionKey: typeof versionData.session_key === 'string' ? versionData.session_key : undefined,
      storageProvider: versionData.storage_provider,
      reason: 'DRY_UPLOAD',
    }
  }
  if (options.tusChunkSize && options.tusChunkSize > fileConfig.maxChunkSize) {
    log.error(`Chunk size ${options.tusChunkSize} is greater than the maximum chunk size ${fileConfig.maxChunkSize}, using the maximum chunk size`)
    options.tusChunkSize = fileConfig.maxChunkSize
  }
  else if (!options.tusChunkSize) {
    options.tusChunkSize = fileConfig.maxChunkSize
  }

  if (options.verbose)
    log.info(`[Verbose] TUS chunk size: ${Math.floor(options.tusChunkSize / 1024 / 1024)} MB`)

  if (zipped && s3UploadConfig) {
    const { s3Region, s3Apikey, s3Apisecret, s3BucketName, s3Endpoint, s3Port, s3SSL } = s3UploadConfig
    log.info('Uploading to S3')
    if (options.verbose) {
      log.info(`[Verbose] S3 configuration:`)
      log.info(`  - Endpoint: ${s3Endpoint}`)
      log.info(`  - Region: ${s3Region}`)
      log.info(`  - Bucket: ${s3BucketName}`)
      log.info(`  - Port: ${s3Port}`)
      log.info(`  - SSL: ${s3SSL ? 'enabled' : 'disabled'}`)
    }

    const endPoint = `${s3SSL ? 'https' : 'http'}://${s3Endpoint}${s3Port ? `:${s3Port}` : ''}`
    const s3Client = new S3Client({
      endPoint: s3Endpoint,
      region: s3Region,
      port: s3Port,
      pathStyle: true,
      bucket: s3BucketName,
      accessKey: s3Apikey,
      secretKey: s3Apisecret,
    })
    const fileName = `${appid}-${bundle}`
    const encodeFileName = encodeURIComponent(fileName)

    if (options.verbose)
      log.info(`[Verbose] Uploading to S3 as: ${fileName}`)

    try {
      await s3Client.putObject(fileName, Uint8Array.from(zipped))
      versionData.external_url = `${endPoint}/${encodeFileName}`
      versionData.storage_provider = 'external'
      await persistVersionData(apikey, versionData, 'update', options)
    }
    catch (error) {
      try {
        await deletedFailedVersion(apikey, appid, bundle, options)
      }
      catch (cleanupError) {
        uploadFail(`Cannot upload bundle to S3 ${formatError(error)}. Cleanup of the incomplete version also failed (${formatError(cleanupError)}); delete bundle ${bundle} manually before retrying.`)
      }
      uploadFail(`Cannot upload bundle to S3 ${formatError(error)}`)
    }

    uploadTelemetry.uploadMethod = 's3'
    if (options.verbose)
      log.info(`[Verbose] S3 upload complete, external URL: ${versionData.external_url}`)
  }
  else if (zipped) {
    const uploadStartedAt = performance.now()
    const uploadDelta = (authorization: ResolvedManifestUpload) => {
      if (options.verbose) {
        log.info(`[Verbose] Starting delta file upload...`)
        log.info(`  - Manifest entries: ${manifest.length}`)
        log.info(`  - Encryption: ${encryptionData ? 'enabled' : 'disabled'}`)
      }
      return uploadPartial(
        apikey,
        manifest,
        path,
        appid,
        orgId,
        encryptionData,
        options,
        authorization,
        manifestPayloadCache,
        uploadTelemetry,
      )
    }

    // A pinned app requires the manifest. Persist it while the staged row can
    // still be removed and before TUS recovery can cancel a concurrent upload.
    const zipOrder = zipUploadOrder(options, !!manifestKey)
    const { tusChunkSize } = options
    let deltaStoppedForZip = false
    let backgroundDelta: BackgroundUpload<Awaited<ReturnType<typeof uploadPartial>>> | undefined
    const uploadZip = async () => {
      if (options.verbose)
        log.info(`[Verbose] Starting full bundle upload to Capgo Cloud...`)
      uploadTelemetry.uploadParallel = !!backgroundDelta
      const zipUpload = await uploadBundleToCapgoCloud(apikey, client, appid, bundle, orgId, zipped, options, tusChunkSize, backgroundDelta)
      deltaStoppedForZip = zipUpload.deltaStopped
      uploadTelemetry.uploadMethod = zipUpload.method
      uploadTelemetry.uploadSeconds = zipUpload.seconds
    }
    if (zipOrder === 'zip-first') {
      // The plain HTTP PUT has one timeout for the whole zip, so it keeps the uplink for itself.
      // CAPGO_SEQUENTIAL_UPLOAD=1 restores the old order (zip, then delta files) if a network needs it.
      if (options.delta && manifestUploadAuthorization && (options.tus || options.multipart) && !sequentialUploadRequested()) {
        const authorization = manifestUploadAuthorization
        backgroundDelta = startBackgroundUpload(() => uploadDelta(authorization))
      }
      await uploadZip()
    }
    else if (zipOrder === 'skip' && options.verbose) {
      log.info(`[Verbose] Skipping full bundle upload (delta-only mode)`)
    }

    let finalManifest: Awaited<ReturnType<typeof uploadPartial>> | null = null
    try {
      if (options.dryUpload) {
        options.delta = false
        if (options.verbose)
          log.info(`[Verbose] Dry upload mode: skipping delta upload`)
      }
      if (options.delta) {
        if (!manifestUploadAuthorization)
          uploadFail('Cannot upload delta files without manifest upload authorization')
        if (deltaStoppedForZip) {
          // Show what the stopped delta upload printed, but treat it as a delta failure only.
          // A stopped upload that still ignores its cancel must not hang the command here either,
          // and its held output (spinner included) is only released once it has settled.
          if (backgroundDelta && await settledWithin(backgroundDelta.settled(), deltaWaitLimits.cancelMs))
            await backgroundDelta.join().catch(() => {})
          throw new DeltaStoppedForZipError()
        }
        finalManifest = await (backgroundDelta ? backgroundDelta.join() : uploadDelta(manifestUploadAuthorization))
        if (manifestKey && !finalManifest?.length)
          uploadFail('Cannot publish an empty ML-DSA-65 manifest')
      }

      if (options.verbose && finalManifest)
        log.info(`[Verbose] Delta upload complete with ${finalManifest.length} files`)
    }
    catch (err) {
      if (manifestKey) {
        try {
          await deletedFailedVersion(apikey, appid, bundle, options)
        }
        catch (cleanupError) {
          log.error(`Cleanup of the incomplete version failed (${formatError(cleanupError)}). Delete bundle ${bundle} manually before retrying.`)
        }
        throw err
      }
      if (err instanceof ManifestUploadAbandonError) {
        const abandonScope = resolveManifestUploadAbandonScope(err, manifestUploadAutoEnabled)
        if (abandonScope === 'manifest') {
          log.warn(err.message)
          finalManifest = null
        }
        else {
          const fatalError = err.scope === 'all'
            ? err
            : new ManifestUploadAbandonError('all', err.backendMessage, err.requestId)
          try {
            await deletedFailedVersion(apikey, appid, bundle, options)
          }
          catch (cleanupError) {
            log.error(`Cleanup of the incomplete version failed (${formatError(cleanupError)}); delete bundle ${bundle} manually before retrying.`)
          }
          throw fatalError
        }
      }
      // If user explicitly requested delta, the error was already thrown by uploadPartial
      // and we should propagate it. Read the explicit-request flag captured before
      // `options.delta` was mutated, so an auto-enabled delta degrades gracefully.
      else if (options.userRequestedDelta) {
        // Error already logged in uploadPartial, just re-throw
        throw err
      }
      else {
        // Auto-enabled delta that failed - not critical
        log.info(`Failed to upload delta files to capgo cloud. Error: ${formatError(err)}. This is not a critical error, the bundle has been uploaded without the delta files`)
        if (options.verbose)
          log.info(`[Verbose] Delta upload error details: ${formatError(err)}`)
      }
    }
    finally {
      await manifestPayloadCache?.dispose()
    }

    if (finalManifest?.length) {
      if (options.verbose)
        log.info(`[Verbose] Writing ${finalManifest.length} manifest rows via set_manifest...`)

      try {
        await setVersionManifest(apikey, appid, bundle, finalManifest, options, manifestChecksum(bundle, finalManifest, finalKeyData, manifestKey))
      }
      catch (error) {
        try {
          await deletedFailedVersion(apikey, appid, bundle, options)
        }
        catch (cleanupError) {
          uploadFail(`Cannot set bundle manifest ${formatError(error)}. Cleanup of the incomplete version also failed (${formatError(cleanupError)}); delete bundle ${bundle} manually before retrying.`)
        }
        uploadFail(`Cannot set bundle manifest ${formatError(error)}`)
      }

      if (options.verbose)
        log.info(`[Verbose] Manifest rows written (sizes filled by backend from R2)`)
    }

    if (zipOrder === 'manifest-first')
      await uploadZip()

    uploadTelemetry.uploadTotalSeconds = Number(((performance.now() - uploadStartedAt) / 1000).toFixed(2))

    // Keep jsonb null — legacy CLIs still upload via app_versions.manifest.
    versionData.storage_provider = 'r2'
    versionData.manifest = null

    if (options.verbose)
      log.info(`[Verbose] Updating version record with storage provider...`)

    await persistVersionData(apikey, versionData, 'update', options)

    if (options.verbose)
      log.info(`[Verbose] Version record updated successfully`)
  }

  // App existence and app.upload_bundle permission were already verified up front (before any
  // upload). Here we only need the extra bundle.delete permission for linked-bundle cleanup.
  // Nothing else reads it, so other uploads skip the request.
  const canDeleteBundle = (options.deleteLinkedBundleOnUpload || options.verbose)
    && await hasCliPermission(client, apikey, 'bundle.delete', { appId: appid })

  if (options.verbose) {
    log.info(`[Verbose] Permissions:`)
    log.info(`  - app.upload_bundle: yes`)
    log.info(`  - bundle.delete: ${canDeleteBundle ? 'yes' : 'no'}`)
    log.info(`  - channel permissions: checked per target channel`)
  }

  const shouldDeleteLinkedBundle = options.deleteLinkedBundleOnUpload && canDeleteBundle
  const linkedBundlesToDelete = shouldDeleteLinkedBundle
    ? await runWorkerPool(channelsToAssign.length, UPLOAD_CHANNEL_CONCURRENCY, async (index) => {
        const targetChannel = channelsToAssign[index]
        return {
          channel: targetChannel,
          version: await getLinkedBundleOnChannel(apikey, appid, targetChannel, options),
        }
      })
    : []
  if (options.deleteLinkedBundleOnUpload && !shouldDeleteLinkedBundle) {
    log.warn('Cannot delete linked bundle on upload because this API key lacks bundle.delete')
  }

  const uniqueChannelsToAssign = Array.from(new Set(channelsToAssign))
  const expectedChannelAssignments = uniqueChannelsToAssign.length
  const channelAssignmentResults = await runWorkerPool(uniqueChannelsToAssign.length, UPLOAD_CHANNEL_CONCURRENCY, async (index) => {
    const targetChannel = uniqueChannelsToAssign[index]
    if (options.verbose)
      log.info(`[Verbose] Setting bundle ${bundle} to channel ${targetChannel}...`)

    const uploadTargetChannel = uploadTargetChannels.has(targetChannel)
      ? uploadTargetChannels.get(targetChannel) ?? null
      : await findUploadTargetChannel(apikey, appid, targetChannel, true, options)
    const shouldAssignRollout = options.rolloutAdvance || rolloutPercentageBps != null
    const previousRolloutPercentageBps = uploadTargetChannel?.rollout_percentage_bps
    const nextRolloutPercentageBps = rolloutPercentageBps ?? previousRolloutPercentageBps ?? 0
    if (options.rolloutAdvance && rolloutPercentageBps == null && !((previousRolloutPercentageBps ?? 0) > 0))
      uploadFail(`Cannot advance rollout, channel ${targetChannel} has no rollout percentage to reuse. Pass --rollout or --rollout-percentage-bps`)
    const targetChannelVersionSet = shouldAssignRollout
      ? await setRolloutVersionInChannel(client, apikey, !!options.bundleUrl, bundle, versionId, targetChannel, appid, localConfig, uploadTargetChannel, nextRolloutPercentageBps, options.rolloutCacheTtlSeconds, options.selfAssign, options, !!options.rolloutAdvance)
      : await setVersionInChannel(client, apikey, !!options.bundleUrl, bundle, versionId, targetChannel, userId, orgId, appid, localConfig, uploadTargetChannel, channelAssignmentRequired, options.selfAssign, options)
    if (options.verbose)
      log.info(`[Verbose] Channel ${targetChannel} ${targetChannelVersionSet ? 'updated successfully' : 'was not updated'}`)
    return { channel: targetChannel, updated: targetChannelVersionSet }
  })

  const channelVersionSet = new Set<string>()
  for (const result of channelAssignmentResults) {
    if (result.updated)
      channelVersionSet.add(result.channel)
  }

  if (shouldDeleteLinkedBundle) {
    const uniqueLinkedBundles = selectUniqueLinkedBundlesToDelete(linkedBundlesToDelete, channelVersionSet)
    await runWorkerPool(uniqueLinkedBundles.length, UPLOAD_CHANNEL_CONCURRENCY, async (index) => {
      const linkedBundle = uniqueLinkedBundles[index]
      if (options.verbose)
        log.info(`[Verbose] Deleting previously linked bundle in channel ${linkedBundle.channel}...`)
      await deleteLinkedBundleOnUpload(apikey, linkedBundle.version, appid, options)
    })
  }

  if (channelVersionSet.size === 0)
    log.warn('Cannot set channel because this API key lacks the required RBAC permission')
  if (channelAssignmentRequired && channelVersionSet.size !== expectedChannelAssignments)
    uploadFail('Cannot complete upload because one or more target channels were not updated')
  if (options.verbose)
    log.info(`[Verbose] Sending upload event...`)

  const uploadedEvent = sendEvent(apikey, {
    channel: 'app',
    event: 'App Uploaded',
    org_id: orgId,
    tracking_version: 2,
    tags: {
      'app-id': appid,
      'bundle': bundle,
    },
    nonPersonTags: appUploadedTelemetryTags({
      ...uploadTelemetry,
      ...(options.external ? { uploadMethod: 'external' } : {}),
      encryption: uploadedEncryption(options, encryptionMethod),
    }),
  }, options.verbose)

  const consoleEvent = sendEvent(apikey, {
    channel: 'app',
    event: 'Bundle Uploaded',
    org_id: orgId,
    tracking_version: 2,
    tags: {
      'app-id': appid,
      'bundle': bundle,
    },
    notifyConsole: true,
  }).catch(() => {})
  await Promise.all([uploadedEvent, consoleEvent])

  // Record every incompatible upload in PostHog (`Bundle Incompatible`). The
  // channel_overwritten flag lets the backend gate the org-member email to
  // uploads that actually went live (i.e. overwrote the channel's version).
  for (const compatibilityResult of compatibilityResults) {
    if (compatibilityResult.compatibility.result !== 'incompatible')
      continue

    void trackEvent({
      channel: 'bundle',
      event: 'Bundle Incompatible',
      apikey,
      appId: appid,
      orgId,
      tags: {
        source: 'upload',
        // `channel` is overwritten by the event category ('bundle') in PostHog
        // (the backend still reads tags.channel); channel_name keeps it queryable.
        channel: compatibilityResult.channel,
        channel_name: compatibilityResult.channel,
        channel_overwritten: channelVersionSet.has(compatibilityResult.channel),
        version_new_name: bundle,
        ...(compatibilityResult.compatibility.versionOldId ? { version_old_id: compatibilityResult.compatibility.versionOldId } : {}),
        ...(compatibilityResult.compatibility.versionOldName ? { version_old_name: compatibilityResult.compatibility.versionOldName } : {}),
        ...(options.acceptIncompatible ? { incompatibility_accepted: true } : {}),
      },
    })
  }

  const result: UploadBundleResult = {
    success: true,
    appId: appid,
    bundle,
    updatedChannels: Array.from(channelVersionSet),
    checksum: versionData.checksum ?? null,
    encryptionMethod,
    sessionKey: sessionKey ? sessionKey.toString('base64') : undefined,
    ivSessionKey: typeof versionData.session_key === 'string' ? versionData.session_key : undefined,
    storageProvider: versionData.storage_provider,
  }

  if (options.verbose) {
    log.info(`[Verbose] Upload completed successfully:`)
    log.info(`  - Bundle: ${result.bundle}`)
    log.info(`  - Checksum: ${result.checksum}`)
    log.info(`  - Encryption: ${result.encryptionMethod}`)
    log.info(`  - Storage: ${result.storageProvider}`)
  }

  if (interactive && !result.skipped) {
    let shouldShowReplicationProgress = options.showReplicationProgress
    if (shouldShowReplicationProgress === undefined) {
      shouldShowReplicationProgress = await confirmWithRememberedChoice({
        preferenceKey: 'uploadShowReplicationProgress',
        message: 'Show Capgo global replication progress for this upload so you can confirm rollout in all regions?',
        initialValue: false,
        rememberMessage: 'Remember this replication progress preference for future uploads on this machine?',
      })
    }

    if (shouldShowReplicationProgress) {
      await showReplicationProgress({
        title: 'Replicating your bundle in all regions to guarantee fast updates.',
        completeMessage: 'Replication complete. Your update is now globally available.',
        interactive,
      })
    }
  }

  if (!silent && !result.skipped) {
    await printAgentUploadTrialNote(preflight)
    reportUpdate()
    getUploadReporter().outro('Time to share your update to the world 🌍')
  }

  return result
}

/**
 * Validate mutually-exclusive and dependent upload options, failing fast (via
 * `uploadFail`) before any network call. Exported so the option-conflict guards
 * (e.g. `--fail-on-incompatible` + `--ignore-metadata-check`, or
 * `--accept-incompatible` + `--fail-on-incompatible`) can be unit-tested
 * directly.
 */
export function checkValidOptions(options: OptionsUpload) {
  const noKey = options.key === false
  const hasUploadRollout = options.rollout != null || options.rolloutPercentageBps != null || options.rolloutAdvance === true
  const forceCrc32 = options.forceCrc32Checksum === true
  const hasEncryptionKey = (options.keyV2 || options.keyDataV2 || options.keyVault || existsSync(baseKeyV2))

  if (options.ivSessionKey && !options.external) {
    uploadFail('You need to provide an external url if you want to use the --iv-session-key option')
  }
  if (options.encryptedChecksum && !options.external) {
    uploadFail('You need to provide an external url if you want to use the --encrypted-checksum option')
  }
  if ((options.partial || options.delta || options.partialOnly || options.deltaOnly) && options.external) {
    uploadFail('You cannot use delta upload options (--delta/--delta-only, or deprecated --partial/--partial-only) with an external url')
  }
  if (options.tus && options.external) {
    uploadFail('You cannot use the --tus option with an external url')
  }
  if (options.dryUpload && options.external) {
    uploadFail('You cannot use the --dry-upload option with an external url')
  }
  if (options.multipart && options.external) {
    uploadFail('You cannot use the --multipart option with an external url')
  }
  // cannot set key if external
  if (options.external && (options.keyV2 || options.keyDataV2)) {
    uploadFail('You cannot set a key if you are uploading to an external url')
  }
  // cannot set key-v2 and key-data-v2
  if (options.keyV2 && options.keyDataV2) {
    uploadFail('You cannot set both key-v2 and key-data-v2')
  }
  // cannot set s3 and external
  if (options.external && (options.s3Region || options.s3Apikey || options.s3Apisecret || options.s3Endpoint || options.s3BucketName || options.s3Port || options.s3SSL)) {
    uploadFail('You cannot set S3 options if you are uploading to an external url, it\'s automatically handled')
  }
  resolveS3UploadConfig(options)
  // cannot set delta and s3, delta files are only uploaded to Capgo storage.
  // Once uploadBundle records userRequestedDelta, use it so a later re-check
  // (for example after --key-vault) does not reject an auto-enabled delta.
  const requestsDelta = options.userRequestedDelta ?? !!(options.partial || options.delta || options.partialOnly || options.deltaOnly)
  if (requestsDelta && hasS3UploadConfig(options)) {
    uploadFail('You cannot use delta upload options (--delta/--delta-only, or deprecated --partial/--partial-only) with S3 upload options')
  }
  // cannot set --encrypted-checksum if not external
  if (options.encryptedChecksum && !options.external) {
    uploadFail('You cannot set the --encrypted-checksum option if you are not uploading to an external url')
  }
  // cannot set min-update-version and auto-min-update-version
  if (options.minUpdateVersion && options.autoMinUpdateVersion) {
    uploadFail('You cannot set both min-update-version and auto-min-update-version, use only one of them')
  }
  if (options.rollout != null && (!Number.isFinite(options.rollout) || options.rollout < 0 || options.rollout > 100)) {
    uploadFail('Rollout percentage must be between 0 and 100')
  }
  if (options.rolloutPercentageBps != null && (!Number.isInteger(options.rolloutPercentageBps) || options.rolloutPercentageBps < 0 || options.rolloutPercentageBps > 10000)) {
    uploadFail('Rollout percentage basis points must be between 0 and 10000')
  }
  if (options.rolloutCacheTtlSeconds != null && (!Number.isInteger(options.rolloutCacheTtlSeconds) || options.rolloutCacheTtlSeconds < 60 || options.rolloutCacheTtlSeconds > 31536000)) {
    uploadFail('Rollout cache TTL seconds must be between 60 and 31536000')
  }
  if (hasUploadRollout && options.dryUpload) {
    uploadFail('You cannot use --rollout or --rollout-advance with --dry-upload because dry upload does not update channels')
  }
  if (hasUploadRollout && options.deleteLinkedBundleOnUpload) {
    uploadFail('You cannot use --rollout or --rollout-advance with --delete-linked-bundle-on-upload because rollout needs the stable channel bundle as fallback')
  }
  if (forceCrc32 && hasEncryptionKey && !noKey) {
    uploadFail('You cannot use --force-crc32-checksum when encryption is enabled. Remove the flag or disable encryption.')
  }
  if (options.failOnIncompatible && options.ignoreMetadataCheck) {
    uploadFail('You cannot use --fail-on-incompatible together with --ignore-metadata-check — the metadata check is exactly what --fail-on-incompatible enforces. Remove one of them.')
  }
  if (options.acceptIncompatible && options.failOnIncompatible) {
    uploadFail('You cannot use --accept-incompatible together with --fail-on-incompatible — one continues despite a mismatch, the other refuses it. Remove one of them.')
  }
  if (options.acceptIncompatible && options.ignoreMetadataCheck) {
    uploadFail('You cannot use --accept-incompatible together with --ignore-metadata-check — accepting a mismatch requires running the compatibility check. Remove one of them.')
  }
}

async function maybePromptStarCapgoRepo() {
  if (!canPromptInteractively())
    return

  const status = await getRepoStarStatus()
  if (isRepoStarredInSession(status.repository) || !status.ghInstalled || !status.ghLoggedIn || !status.repositoryExists || status.starred)
    return

  const doStar = await confirmWithRememberedChoice({
    preferenceKey: 'uploadStarCapgoRepo',
    message: `Would you like to star ${status.repository} on GitHub to support Capgo?`,
    rememberMessage: 'Remember this GitHub support preference for future uploads on this machine?',
  })
  if (!doStar) {
    return
  }

  try {
    const result = await starRepository(status.repository)
    if (result.alreadyStarred) {
      log.info(`🫶 ${result.repository} is already starred`)
    }
    else {
      log.success(`🙏 Thanks for starring ${result.repository} 🎉`)
    }
  }
  catch (error) {
    log.warn(`Cannot star ${status.repository} right now: ${formatError(error)}`)
  }
}

export async function uploadBundle(appid: string, options: OptionsUpload): Promise<UploadBundleResult> {
  return runWithUploadReporter(clackUploadReporter, () => uploadBundleWithReporter(appid, options))
}

async function uploadBundleWithReporter(appid: string, options: OptionsUpload): Promise<UploadBundleResult> {
  try {
    checkValidOptions(options)
    const result = await uploadBundleInternal(appid, options)
    if (!result.skipped)
      await maybePromptStarCapgoRepo()
    return result
  }
  catch (error) {
    if (error instanceof ManifestUploadAbandonError) {
      log.error(error.message)
      throw error
    }

    // Show simple message by default, full error details only with --verbose
    const simpleMessage = error instanceof Error ? error.message : String(error)
    const verboseMessage = formatVerboseError(error)

    if (simpleMessage === UPLOAD_CANCELLED_BY_USER)
      throw error instanceof Error ? error : new Error(String(error))

    if (options.verbose) {
      log.error(`uploadBundle failed:${verboseMessage}`)
    }
    else {
      log.error(`uploadBundle failed: ${simpleMessage}`)
    }

    // An incompatible-bundle failure (`--fail-on-incompatible`) is intentional and
    // not retryable — retrying the same bundle would just fail again. Re-throw
    // before the generic retry prompt, mirroring the isChecksumError special-case.
    if (error instanceof IncompatibleBundleError)
      throw error

    // Check if this is a checksum error - offer specific retry option
    const isChecksumError = simpleMessage.includes('Cannot upload the same bundle content')

    const interactive = canPromptInteractively()
    // Interactive retry for errors when running in an interactive environment
    if (!options.versionExistsOk && interactive) {
      try {
        if (isChecksumError) {
          // For checksum errors, offer to retry with --ignore-checksum-check
          const retryChoice = await pSelect({
            message: 'Would you like to retry the upload?',
            options: [
              { value: 'ignore', label: 'Retry with --ignore-checksum-check (force upload same content)' },
              { value: 'cancel', label: 'Cancel upload' },
            ],
          })

          if (pIsCancel(retryChoice) || retryChoice === 'cancel') {
            throw error instanceof Error ? error : new Error(String(error))
          }

          if (retryChoice === 'ignore') {
            log.info(`🔄 Retrying upload with --ignore-checksum-check...`)
            return uploadBundle(appid, { ...options, ignoreChecksumCheck: true })
          }
        }
        else {
          const retry = await pConfirm({ message: 'Would you like to retry the upload?' })

          if (pIsCancel(retry)) {
            throw error instanceof Error ? error : new Error(String(error))
          }

          if (retry) {
            log.info(`🔄 Retrying upload...`)
            return uploadBundle(appid, options)
          }
        }
      }
      catch {
        // If prompts fail (e.g., not a TTY), just throw the original error
        throw error instanceof Error ? error : new Error(String(error))
      }
    }

    throw error instanceof Error ? error : new Error(String(error))
  }
}
