import { enforceServingPolicy, requestServingPolicy, SERVING_REGIONS_HEADER } from './servingPolicy.ts'
import type { SemVer } from '@std/semver'
import type { Context } from 'hono'
import type { ManifestEntry } from './downloadUrl.ts'
import type { MiddlewareKeyVariables } from './hono.ts'
import type { LazyPgClient } from './pg.ts'
import type { SnippetBlockedAction } from './snippetEdgeAnswer.ts'
import type { Database } from './supabase.types.ts'
import type { AppInfos, VersionUsageChannel } from './types.ts'
import {
  greaterOrEqual,
  greaterThan,
  lessThan,
  parse,
} from '@std/semver'
import { defaultAppStatusMiss, getAppStatus, setAppStatus } from './appStatus.ts'
import { mauPlatformForCollection, mauVersionBuildForCollection, parseDeviceDataCollection } from './deviceDataCollection.ts'
import { getBundleUrl, getManifestUrl, servingDownloadGrant } from './downloadUrl.ts'
import { BRES, simpleError200 } from './hono.ts'
import { notifyLegacyChannelShutdownForPassiveOverride } from './legacy_channel_shutdown.ts'
import { cloudlog } from './logging.ts'
import { isValidNativeBuild } from './nativeBuild.ts'
import { sendNotifOrgCached } from './notifications.ts'
import { sendNotifToOrgMembersCached } from './org_email_notifications.ts'
import { closeClient, createLazyPgClient, getAppBlockProviderInfraRequestsPostgres, getAppOwnerPostgres, getChannelDeviceOverridePg, getDatabaseURL, getPgExecutor, getReadReplicaBinding, getLazyPgQueryCount, getOverriddenDeviceIdsPg, getPgClient, refreshReplicationLag, requestInfosChannelDevicePostgres, requestInfosChannelPostgres, requestInfosPostgres, requestManifestEntriesPostgres, setReplicationLagHeader, withReadOnlyPgTransientRetry } from './pg.ts'
import { usesCurrentEncryptionKeyIdFormat } from './plugin_compatibility.ts'
import { makeDevice } from './plugin_parser.ts'
import { createStatsMau, createStatsVersion, onPremStats, sendStatsAndDevice } from './plugin_stats.ts'
import { getAppOwnerWithEdgeCache } from './pluginEdgeCacheReads.ts'
import { abandonPluginStateRequest, createPluginStateDatabase, isPluginStateMiss, markPluginStateResponse, shouldUsePluginState, startPluginStateRequest } from './pluginState.ts'
import { pluginStateQueriesFor } from './pluginStateRegistry.ts'
import { getClientIP } from './rate_limit.ts'
import { onPremiseAppResponse } from './rateLimitInfo.ts'
import { hasServingRegionExclusions } from './servingRegions.ts'
import { servingRegionReaderEpoch } from './servingRegionRollout.js'
import { sanitizeRolloutPercentageBps } from './rollout.ts'
import { getSnippetEdgeAnswerBps, getSnippetEdgeOfferAnswerBps, getSnippetEdgeReplay, setSnippetBlockedFill, setSnippetBuiltinFill, setSnippetOfferFill, setSnippetUpdatesFill, SNIPPET_EDGE_MAX_EXCLUDED_DEVICES, SNIPPET_EDGE_OFFER_MAX_MANIFEST_ENTRIES } from './snippetEdgeAnswer.ts'
import { shouldQueuePluginNotifications } from './supabase_write_guard.ts'
import { getUpdateResponseKind, resToVersion, updateResponseSupportsManifest } from './update_response.ts'
import { isUpdateEnumerationLimited, recordUpdateEnumerationMiss, updateEnumerationLimitedResponse } from './updateOracleGuard.ts'
import { canServeUpToDateFromCache, getUpdateReadCache, setUpdateReadCache } from './updateReadCache.ts'
import { getCachedDefaultChannel, planValidUntilMs, shouldUseUpdatesEdgeCache } from './updatesEdgeCache.ts'
import { backgroundTask, BROTLI_MIN_UPDATER_VERSION_V7, isDeprecatedPluginVersion, isInternalVersionName, isVersionDeleted } from './utils.ts'

export { getUpdateResponseKind, resToVersion, type UpdateResponseKind } from './update_response.ts'

const updatesMauRecordedByRequest = new WeakMap<object, boolean>()
const updatesMauInFlightByRequest = new WeakMap<object, Promise<void>>()

export async function recordUpdatesMauOnce(
  c: Context,
  deviceId: string,
  appId: string,
  ownerOrg: string,
  platform: string,
  versionBuild?: string | null,
) {
  const requestKey = c.req.raw
  if (updatesMauRecordedByRequest.get(requestKey))
    return
  const inFlight = updatesMauInFlightByRequest.get(requestKey)
  if (inFlight)
    return inFlight

  // On workerd, backgroundTask schedules the MAU write with waitUntil and returns
  // before the insert finishes; the recorded flag is set when dispatch succeeds.
  const tracked = Promise.resolve(backgroundTask(c, createStatsMau(c, deviceId, appId, ownerOrg, platform, versionBuild)))
    .then(() => {
      updatesMauRecordedByRequest.set(requestKey, true)
    })
    .finally(() => {
      updatesMauInFlightByRequest.delete(requestKey)
    })

  updatesMauInFlightByRequest.set(requestKey, tracked)
  return tracked
}

const updatesVersionGetStatsVersionRecordedByRequest = new WeakMap<object, boolean>()
const updatesVersionGetStatsDeviceRecordedByRequest = new WeakMap<object, boolean>()

/** Dedupe version `get` stats when a connection retry replays updateWithPG. */
export async function recordUpdatesVersionGetStatsOnce(
  c: Context,
  device: ReturnType<typeof makeDevice>,
  versionName: string,
  appId: string,
  channel: VersionUsageChannel,
) {
  const requestKey = c.req.raw
  const versionRecorded = updatesVersionGetStatsVersionRecordedByRequest.get(requestKey)
  const deviceRecorded = updatesVersionGetStatsDeviceRecordedByRequest.get(requestKey)
  if (versionRecorded && deviceRecorded)
    return

  const tasks: Promise<void>[] = []
  if (!versionRecorded) {
    tasks.push(createStatsVersion(c, versionName, appId, 'get', channel).then(() => {
      updatesVersionGetStatsVersionRecordedByRequest.set(requestKey, true)
    }))
  }
  if (!deviceRecorded) {
    tasks.push(sendStatsAndDevice(c, device, [{ action: 'get', versionName }]).then(() => {
      updatesVersionGetStatsDeviceRecordedByRequest.set(requestKey, true)
    }))
  }
  await Promise.all(tasks)
}

// Bandwidth is unlimited on every plan, so only MAU limits /updates.
const PLAN_LIMIT: Array<'mau' | 'storage'> = ['mau']
// Bound speculative channel prefetch wait so a hung second Hyperdrive client
// cannot stall /updates after owner is already ready.
const CHANNEL_PREFETCH_WAIT_MS = 50
const CHANNEL_SELF_STORE_MIN_V5 = '5.34.0'
const CHANNEL_SELF_STORE_MIN_V6 = '6.34.0'
const CHANNEL_SELF_STORE_MIN_V7 = '7.34.0'
const CHANNEL_SELF_STORE_MIN_V8 = '8.0.0'

type AutoUpdateBlockReason = 'major' | 'minor' | 'patch' | 'metadata' | 'under_native'

function notifyAutoUpdateVersionBlocked(
  c: Context,
  kind: 'upgrade' | 'downgrade',
  reason: AutoUpdateBlockReason,
  args: {
    appId: string
    deviceId: string
    platform: string
    orgId: string
    channelName: string
    channelId: number
    version: string
    versionBuild: string
    versionName: string
  },
) {
  const eventName = kind === 'upgrade' ? 'device:upgrade_blocked' : 'device:downgrade_blocked'
  const eventData = {
    app_id: args.appId,
    app_id_url: args.appId,
    device_id: args.deviceId,
    platform: args.platform,
    channel_name: args.channelName,
    channel_id: args.channelId,
    version: args.version,
    version_build: args.versionBuild,
    version_name: args.versionName,
    reason,
  }
  return backgroundTask(c, (async () => {
    // Cloudflare plugin sets queuePluginNotifications — enqueue only, no request DB client.
    if (shouldQueuePluginNotifications(c)) {
      await sendNotifToOrgMembersCached(
        c,
        eventName,
        'device_error',
        eventData,
        args.orgId,
        args.appId,
        '0 0 * * 0',
        // Unused on the queued path; avoid borrowing the request-scoped client.
        null as unknown as ReturnType<typeof getPgExecutor>,
      )
      return
    }

    // Non-queued fallback (local/Supabase): own a short-lived client so the request
    // pool can close without cancelling the Bento send.
    const pgClient = await getPgClient(c)
    const pgDb = getPgExecutor(pgClient, { logger: false })
    try {
      await sendNotifToOrgMembersCached(
        c,
        eventName,
        'device_error',
        eventData,
        args.orgId,
        args.appId,
        '0 0 * * 0',
        pgDb,
      )
    }
    finally {
      await closeClient(c, pgClient)
    }
  })())
}

interface InvalidIpInfo {
  blocked: boolean
  provider: 'google' | 'apple' | null
}

interface ProviderBlockContext {
  platform?: string
  versionName?: string
  versionBuild?: string
}

let loadInvalidIpInfo: Promise<((ip: string, context?: Context, options?: { platform?: string }) => Promise<InvalidIpInfo>)> | null = null

function getInvalidIpInfo(): Promise<(ip: string, context?: Context, options?: { platform?: string }) => Promise<InvalidIpInfo>> {
  loadInvalidIpInfo ??= import('./invalids_ip.ts').then(module => module.invalidIpInfo)
  return loadInvalidIpInfo
}

function hasDeviceDependentOfferUrl(res: ReturnType<typeof resToVersion>): boolean {
  const isDeviceUrl = (raw: string | null | undefined) => {
    if (!raw || !raw.includes('device_id='))
      return false
    try {
      return new URL(raw).searchParams.has('device_id')
    }
    catch {
      return true
    }
  }
  if (isDeviceUrl(res.url))
    return true
  return Array.isArray(res.manifest) && res.manifest.some(entry => isDeviceUrl(entry?.download_url))
}

function updateError200(c: Context, errorCode: string, message: string, moreInfo: Record<string, unknown> = {}) {
  return simpleError200(c, errorCode, message, {
    ...moreInfo,
    kind: getUpdateResponseKind(errorCode),
  })
}

async function getProviderInfrastructureInfo(c: Context, target: ProviderBlockContext) {
  // The snippet answered only devices outside the provider networks.
  if (getSnippetEdgeReplay(c))
    return null
  // Store reviewers always launch the submitted store binary (builtin). Once
  // blocked on builtin they never receive an OTA bundle, so a device already
  // running an OTA bundle is a real user (e.g. an employee on corporate Wi-Fi)
  // and should keep getting updates.
  if (target.versionName && target.versionBuild && !isOnBuiltinVersion(target.versionName, target.versionBuild))
    return null
  const requestIp = getClientIP(c)
  if (requestIp === 'unknown')
    return null

  const invalidIpInfo = await getInvalidIpInfo()
  const providerInfo = await invalidIpInfo(requestIp, c, { platform: target.platform })
  return { requestIp, providerInfo }
}

function providerInfrastructureBlockedResponse(c: Context, requestIp: string, providerInfo: InvalidIpInfo) {
  cloudlog({
    requestId: c.get('requestId'),
    message: 'Blocking update request from provider infrastructure IP',
    ip: requestIp,
    provider: providerInfo.provider,
  })
  // Answer exactly like a device that is already up to date: the block must
  // not be visible to the caller (store review sees an ordinary "no update").
  return updateError200(c, 'no_new_version_available', 'No new version available')
}

async function providerInfrastructureBlockResponse(c: Context, blockProviderInfraRequests: boolean, target: ProviderBlockContext, knownProviderInfo?: Awaited<ReturnType<typeof getProviderInfrastructureInfo>>) {
  if (!blockProviderInfraRequests)
    return null

  const providerInfo = knownProviderInfo ?? await getProviderInfrastructureInfo(c, target)
  if (!providerInfo?.providerInfo.blocked)
    return null

  return providerInfrastructureBlockedResponse(c, providerInfo.requestIp, providerInfo.providerInfo)
}

async function providerInfrastructureColdCacheBlockResponse(c: Context, appId: string, target: ProviderBlockContext, pgDb: ReturnType<typeof getPgExecutor>) {
  const providerInfo = await getProviderInfrastructureInfo(c, target)
  if (!providerInfo?.providerInfo.blocked)
    return null

  const blockProviderInfraRequests = await getAppBlockProviderInfraRequestsPostgres(c, appId, pgDb)
  if (blockProviderInfraRequests.status === 'error')
    return null
  if (blockProviderInfraRequests.status === 'found' && !blockProviderInfraRequests.blockProviderInfraRequests)
    return null

  return providerInfrastructureBlockedResponse(c, providerInfo.requestIp, providerInfo.providerInfo)
}

export const CHANNEL_UPDATE_PACKAGE_VALUES = ['all', 'zip', 'delta', 'zip_from_builtin', 'delta_from_builtin'] as const
export type ChannelUpdatePackage = typeof CHANNEL_UPDATE_PACKAGE_VALUES[number]
export type ResolvedChannelUpdatePackage = 'all' | 'zip' | 'delta'

export function isOnBuiltinVersion(versionName: string, versionBuild: string) {
  return versionName === 'builtin' || versionName === versionBuild
}

export function resolveChannelUpdatePackage(
  mode: ChannelUpdatePackage | null | undefined,
  isOnBuiltin: boolean,
): ResolvedChannelUpdatePackage {
  if (mode === 'zip' || mode === 'delta')
    return mode
  if (isOnBuiltin && mode === 'zip_from_builtin')
    return 'zip'
  if (isOnBuiltin && mode === 'delta_from_builtin')
    return 'delta'
  return 'all'
}

function hasChannelSelfStoreBinding(c: Context) {
  return Boolean((c as Context<MiddlewareKeyVariables>).env?.CHANNEL_SELF_STORE)
}

function usesLegacyChannelSelfStoreVersion(pluginVersion: SemVer) {
  return isDeprecatedPluginVersion(pluginVersion, CHANNEL_SELF_STORE_MIN_V5, CHANNEL_SELF_STORE_MIN_V6, CHANNEL_SELF_STORE_MIN_V7, CHANNEL_SELF_STORE_MIN_V8)
}

async function getStoredChannelSelfOverride(c: Context, appId: string, deviceId: string) {
  const { getChannelSelfOverride } = await import('./channelSelfStore.ts')
  return getChannelSelfOverride(c as Context<MiddlewareKeyVariables>, appId, deviceId)
}

export interface UpdatePathTiming {
  ownerMs?: number
  requestInfosMs?: number
  channelPrefetchHit?: boolean
  ownerCacheHit?: boolean
}

const UPDATES_OWNER_PG_OPTIONS = { rethrowReadOnlyConnectionErrors: true } as const

async function getAppOwnerFromEdgeCache(
  c: Context,
  appId: string,
  pgDb: ReturnType<typeof getPgExecutor>,
  pathTiming?: UpdatePathTiming,
) {
  // A connect failure is rethrown (never classified as on-prem), see pluginEdgeCacheReads.ts.
  const owner = await getAppOwnerWithEdgeCache(c, appId, pgDb, PLAN_LIMIT, UPDATES_OWNER_PG_OPTIONS)
  if (pathTiming)
    pathTiming.ownerCacheHit = owner.hit
  return owner.value
}

export async function updateWithPG(
  c: Context,
  body: AppInfos,
  pgDb: ReturnType<typeof getPgExecutor>,
  appStatus?: Awaited<ReturnType<typeof getAppStatus>>,
  pathTiming?: UpdatePathTiming,
) {
  const {
    version_name,
    version_build,
    device_id,
    platform,
    app_id,
    plugin_version = '2.3.3',
    defaultChannel,
  } = body
  // Request body is already logged with curated fields in plugins/updates.ts.
  // Avoid a second per-request cloudlog on this hot path (HAR CPU inspect).
  const cachedAppStatus = appStatus ?? await getAppStatus(c, app_id)
  const cachedStatus = cachedAppStatus.status
  if (cachedStatus === 'onprem') {
    const updateEnumerationLimit = await recordUpdateEnumerationMiss(c, app_id)
    if (updateEnumerationLimit.limited)
      return updateEnumerationLimitedResponse(c, updateEnumerationLimit.resetAt)

    const device = makeDevice(body, cachedAppStatus.allow_device_custom_id)
    c.set('deviceDataCollection', parseDeviceDataCollection(cachedAppStatus.device_data_collection))
    return onPremStats(c, app_id, 'get', device)
  }
  if (cachedStatus === 'cancelled') {
    const device = makeDevice(body, cachedAppStatus.allow_device_custom_id)
    c.set('deviceDataCollection', parseDeviceDataCollection(cachedAppStatus.device_data_collection))
    cloudlog({ requestId: c.get('requestId'), message: 'Cannot update, upgrade plan to continue to update', id: app_id })
    await sendStatsAndDevice(c, device, [{ action: 'needPlanUpgrade' }])
    return onPremiseAppResponse(c)
  }
  const existingUpdateEnumerationLimit = await isUpdateEnumerationLimited(c)
  if (existingUpdateEnumerationLimit.limited)
    return updateEnumerationLimitedResponse(c, existingUpdateEnumerationLimit.resetAt)

  const providerTarget: ProviderBlockContext = {
    platform,
    versionName: version_name,
    versionBuild: version_build,
  }
  if (!cachedAppStatus.cacheHit) {
    const providerBlockedResponse = await providerInfrastructureColdCacheBlockResponse(c, app_id, providerTarget, pgDb)
    if (providerBlockedResponse)
      return providerBlockedResponse
  }

  // Reject obviously invalid payloads before starting speculative DB work.
  if (body.version_build === 'unknown') {
    return updateError200(c, 'unknown_version_build', 'Version build is unknown, cannot proceed with update', { body })
  }
  if (!app_id || !device_id || !version_build || !version_name || !platform) {
    return updateError200(c, 'missing_info', 'Cannot find device_id or app_id')
  }
  const validNativeBuild = isValidNativeBuild(body.version_build)

  // Overlap owner lookup with default-channel prefetch on a second Hyperdrive
  // client when app-status cache already says cloud. Cuts Request Duration by
  // one serial replica RTT on the common path (CF chart != waitUntil).
  // Prefetch failures must never block owner — degrade to serial requestInfos.
  let prefetchedChannel: Awaited<ReturnType<typeof requestInfosChannelPostgres>> | null = null
  let channelPrefetchSettled = false
  let channelPrefetchValue: Awaited<ReturnType<typeof requestInfosChannelPostgres>> | null = null
  const startOwner = performance.now()
  const edgeCache = shouldUseUpdatesEdgeCache(c, app_id, device_id)
  const ownerPromise = edgeCache
    ? getAppOwnerFromEdgeCache(c, app_id, pgDb, pathTiming)
    // Snippet fills must not outlive a trial: they need its end date.
    : getAppOwnerPostgres(c, app_id, pgDb, PLAN_LIMIT, { ...UPDATES_OWNER_PG_OPTIONS, includeTrialAt: getSnippetEdgeAnswerBps(c) > 0 })
  // Answered by the KV plugin state: the same client, no second connection.
  const servedFromState = pluginStateQueriesFor(pgDb, app_id) !== null
  const channelPrefetchPromise = cachedStatus === 'cloud' && validNativeBuild
    ? (async () => {
        try {
          if (servedFromState)
            return await requestInfosChannelPostgres(c, platform, app_id, defaultChannel, pgDb, false, false) ?? null
          if (edgeCache) {
            // Lazy client: an edge cache hit answers without any connection.
            const prefetchClient = createLazyPgClient(c, true)
            try {
              const pgPrefetch = getPgExecutor(prefetchClient.client, { logger: false })
              const cached = await getCachedDefaultChannel(c, {
                appId: app_id,
                platform,
                defaultChannel: defaultChannel ?? '',
                mode: 'standard',
                includeMetadata: false,
              }, () => requestInfosChannelPostgres(c, platform, app_id, defaultChannel, pgPrefetch, false, false))
              return cached.value ?? null
            }
            finally {
              await prefetchClient.close()
            }
          }
          const prefetchClient = await getPgClient(c, true)
          try {
            const pgPrefetch = getPgExecutor(prefetchClient, { logger: false })
            return await requestInfosChannelPostgres(
              c,
              platform,
              app_id,
              defaultChannel,
              pgPrefetch,
              false,
              false,
            )
          }
          finally {
            await closeClient(c, prefetchClient)
          }
        }
        catch {
          return null
        }
      })().then((value) => {
        channelPrefetchSettled = true
        channelPrefetchValue = value ?? null
        return channelPrefetchValue
      }, () => {
        channelPrefetchSettled = true
        channelPrefetchValue = null
        return null
      })
    : null
  const appOwner = await ownerPromise
  if (pathTiming)
    pathTiming.ownerMs = Math.round(performance.now() - startOwner)
  // if version_build is not semver, then make it semver
  const device = makeDevice(body, appOwner?.allow_device_custom_id)
  const deviceDataCollection = parseDeviceDataCollection(appOwner?.device_data_collection ?? cachedAppStatus.device_data_collection)
  c.set('deviceDataCollection', deviceDataCollection)
  if (!appOwner) {
    const updateEnumerationLimit = await recordUpdateEnumerationMiss(c, app_id)
    if (updateEnumerationLimit.limited)
      return updateEnumerationLimitedResponse(c, updateEnumerationLimit.resetAt)

    await setAppStatus(c, app_id, 'onprem', true, cachedAppStatus.block_provider_infra_requests, deviceDataCollection, cachedAppStatus)
    return onPremStats(c, app_id, 'get', device)
  }
  const providerBlockedResponse = await providerInfrastructureBlockResponse(c, appOwner.block_provider_infra_requests, providerTarget)
  if (providerBlockedResponse)
    return providerBlockedResponse

  if (!appOwner.plan_valid) {
    await setAppStatus(c, app_id, 'cancelled', appOwner.allow_device_custom_id, appOwner.block_provider_infra_requests, deviceDataCollection, cachedAppStatus)
    cloudlog({ requestId: c.get('requestId'), message: 'Cannot update, upgrade plan to continue to update', id: app_id })
    await sendStatsAndDevice(c, device, [{ action: 'needPlanUpgrade' }])
    // Send weekly notification about missing payment (not configurable - payment related)
    await backgroundTask(c, sendNotifOrgCached(c, 'org:missing_payment', {
      app_id,
      device_id,
      app_id_url: app_id,
    }, appOwner.owner_org, app_id, '0 0 * * 1', appOwner.orgs.management_email, pgDb)) // Weekly on Monday
    return onPremiseAppResponse(c)
  }
  await setAppStatus(
    c,
    app_id,
    'cloud',
    appOwner.allow_device_custom_id,
    appOwner.block_provider_infra_requests,
    deviceDataCollection,
    cachedAppStatus,
  )
  const pluginVersion = parse(plugin_version)
  const shouldUseChannelSelfStore = usesLegacyChannelSelfStoreVersion(pluginVersion) && hasChannelSelfStoreBinding(c)
  const channelSelfOverride = shouldUseChannelSelfStore
    ? await getStoredChannelSelfOverride(c, app_id, device_id)
    : null
  const channelDeviceCount = appOwner.channel_device_count ?? 0
  const effectiveChannelDeviceCount = channelDeviceCount
  const manifestBundleCount = appOwner.manifest_bundle_count ?? 0
  const rolloutChannelCount = appOwner.rollout_channel_count ?? 0
  const rolloutPausedVersionNames = appOwner.rollout_paused_version_names ?? []
  // v5 is deprecated if < 5.10.0, v6 is deprecated if < 6.25.0, v7 is deprecated if < 7.25.0
  const isDeprecated = isDeprecatedPluginVersion(pluginVersion)
  // Ensure there is manifest and the plugin version support manifest fetching (v5.10.0+, v6.25.0+, v7.0.35+)
  const fetchManifestEntries = manifestBundleCount > 0 && !isDeprecatedPluginVersion(pluginVersion, undefined, undefined, BROTLI_MIN_UPDATER_VERSION_V7)
  if (!validNativeBuild) {
    // get app owner with app_id
    await backgroundTask(c, sendNotifOrgCached(c, 'user:semver_issue', {
      app_id,
      device_id,
      version_id: version_build,
      app_id_url: app_id,
    }, appOwner.owner_org, app_id, '0 0 * * 1', appOwner.orgs.management_email, pgDb))
    return updateError200(c, 'semver_error', `Native version: ${body.version_build} doesn't follow semver convention, please check https://capgo.app/semver_tester/ to learn more about semver usage in Capgo`)
  }
  // Reject v4 completely - it's no longer supported
  if (pluginVersion.major === 4) {
    cloudlog({ requestId: c.get('requestId'), message: 'Plugin version 4.x is no longer supported', plugin_version, app_id })
    await backgroundTask(c, sendNotifOrgCached(c, 'user:plugin_issue', {
      app_id,
      device_id,
      version_id: version_build,
      app_id_url: app_id,
    }, appOwner.owner_org, app_id, '0 0 * * 1', appOwner.orgs.management_email, pgDb))
    await sendStatsAndDevice(c, device, [{ action: 'backend_refusal' }])
    return updateError200(c, 'unsupported_plugin_version', `Plugin version ${plugin_version} (v4) is no longer supported. Please upgrade to v5.10.0 or later.`)
  }

  // Check if plugin_version is deprecated and send notification
  if (isDeprecated) {
    await backgroundTask(c, sendNotifOrgCached(c, 'user:plugin_issue', {
      app_id,
      device_id,
      version_id: version_build,
      app_id_url: app_id,
    }, appOwner.owner_org, app_id, '0 0 * * 1', appOwner.orgs.management_email, pgDb))
  }
  await recordUpdatesMauOnce(c, device_id, app_id, appOwner.owner_org, mauPlatformForCollection(platform, deviceDataCollection), mauVersionBuildForCollection(version_build, deviceDataCollection))

  // Only query link/comment if plugin supports it (v5.35.0+, v6.35.0+, v7.35.0+, v8.35.0+) AND app has expose_metadata enabled
  const needsMetadata = appOwner.expose_metadata && !isDeprecatedPluginVersion(pluginVersion, '5.35.0', '6.35.0', '7.35.0', '8.35.0')
  const hasPausedRolloutVersions = Array.isArray(rolloutPausedVersionNames) && rolloutPausedVersionNames.length > 0
  const isPausedRolloutVersion = hasPausedRolloutVersions && rolloutPausedVersionNames.includes(version_name)
  const shouldUseRolloutPath = (rolloutChannelCount ?? 0) > 0 || isPausedRolloutVersion
  const canUseChannelPrefetchResult = Boolean(
    channelPrefetchPromise
    && !needsMetadata
    && !shouldUseRolloutPath
    && !channelSelfOverride,
  )

  // Consume prefetch only when it will actually be used after owner gates.
  // Skip the bounded wait when rollout, metadata, or self-override will discard
  // the prefetched row anyway, and always clear the timeout timer in finally.
  if (canUseChannelPrefetchResult && channelPrefetchPromise) {
    if (channelPrefetchSettled) {
      prefetchedChannel = channelPrefetchValue
    }
    else {
      let timerId: ReturnType<typeof setTimeout> | undefined
      try {
        prefetchedChannel = await Promise.race([
          channelPrefetchPromise,
          new Promise<null>((resolve) => {
            timerId = setTimeout(() => resolve(null), CHANNEL_PREFETCH_WAIT_MS)
          }),
        ])
        if (!channelPrefetchSettled)
          prefetchedChannel = null
      }
      catch {
        prefetchedChannel = null
      }
      finally {
        if (timerId !== undefined)
          clearTimeout(timerId)
      }
    }
  }
  else if (channelPrefetchPromise) {
    void channelPrefetchPromise.catch(() => {})
  }

  const startRequestInfos = performance.now()
  const canUseChannelPrefetch = Boolean(prefetchedChannel)
  let requestedInto: Awaited<ReturnType<typeof requestInfosPostgres>>
  if (canUseChannelPrefetch) {
    let channelOverride: Awaited<ReturnType<typeof requestInfosChannelDevicePostgres>> | null = null
    if (effectiveChannelDeviceCount > 0) {
      channelOverride = await requestInfosChannelDevicePostgres(
        c,
        app_id,
        device_id,
        pgDb,
        false,
        false,
      ) ?? null
    }
    requestedInto = { channelData: prefetchedChannel, channelOverride }
    if (pathTiming)
      pathTiming.channelPrefetchHit = true
  }
  else {
    requestedInto = await requestInfosPostgres({
      c,
      platform,
      app_id,
      device_id,
      defaultChannel,
      pgDb,
      channelDeviceCount: effectiveChannelDeviceCount,
      manifestBundleCount,
      // Skip channel-query json_agg (P999 on up-to-date). New-version path loads
      // via indexed manifest.app_version_id fetch started right after this check.
      includeManifest: false,
      rolloutChannelCount,
      rolloutPausedVersionNames,
      currentVersionName: version_name,
      includeMetadata: needsMetadata,
      channelSelfOverrideChannelId: channelSelfOverride?.channel_id.id,
      loadDefaultChannel: edgeCache
        ? (mode, load) => getCachedDefaultChannel(c, {
            appId: app_id,
            platform,
            defaultChannel: defaultChannel ?? '',
            mode,
            includeMetadata: needsMetadata,
          }, load).then(cached => cached.value)
        : undefined,
    })
    if (pathTiming)
      pathTiming.channelPrefetchHit = false
  }
  const requestInfosMs = Math.round(performance.now() - startRequestInfos)
  if (pathTiming)
    pathTiming.requestInfosMs = requestInfosMs
  const { channelOverride } = requestedInto
  let { channelData } = requestedInto

  if (!channelData && !channelOverride) {
    cloudlog({ requestId: c.get('requestId'), message: 'Cannot get channel or override', id: app_id, date: new Date().toISOString() })
    await sendStatsAndDevice(c, device, [{ action: 'NoChannelOrOverride' }])
    return updateError200(c, 'no_channel', 'no default channel or override')
  }

  // Trigger only if the channel is overwritten but the version is not
  if (channelOverride)
    channelData = channelOverride

  if (!channelData) {
    return updateError200(c, 'null_channel_data', 'channel data still null')
  }

  if (
    channelSelfOverride
    && channelSelfOverride.is_device_self_set !== false
    && channelOverride?.channels.id === channelSelfOverride.channel_id.id
    && channelOverride.channels.allow_device_self_set
  ) {
    notifyLegacyChannelShutdownForPassiveOverride(
      c,
      pgDb,
      {
        orgId: appOwner.owner_org,
        appId: app_id,
        channel: channelOverride.channels.name,
        pluginVersion: plugin_version,
        source: 'updates_override',
      },
      {
        deviceId: device_id,
        channelId: channelSelfOverride.channel_id.id,
        isDeviceSelfSet: channelSelfOverride.is_device_self_set,
        lookupChannelDeviceOverride: async () => {
          const lookupClient = await getPgClient(c, true)
          try {
            const override = await getChannelDeviceOverridePg(
              c,
              app_id,
              device_id,
              getPgExecutor(lookupClient, { logger: false }),
              { rethrowErrors: true },
            )
            return override ? { channelId: override.channel_id.id } : null
          }
          finally {
            await closeClient(c, lookupClient)
          }
        },
      },
    )
  }

  // Paused channel: send nothing, every device keeps the bundle it runs.
  if (channelData.channels.paused_at) {
    cloudlog({ requestId: c.get('requestId'), message: 'Channel is paused', id: device_id, channel: channelData.channels.name })
    await sendStatsAndDevice(c, device, [{ action: 'channelPaused', versionName: version_name }])
    return updateError200(c, 'channel_paused', `Channel ${channelData.channels.name} is paused, no update is sent`)
  }

  const version = channelOverride?.version ?? channelData.version
  let manifestEntries = (channelOverride?.manifestEntries ?? channelData?.manifestEntries ?? []) as Partial<Database['public']['Views']['manifest']['Row']>[]
  const updatePackage = resolveChannelUpdatePackage(
    channelData.channels.update_package,
    isOnBuiltinVersion(version_name, version_build),
  )
  const pluginSupportsManifest = updateResponseSupportsManifest(plugin_version)
  // External URLs and old plugins cannot consume delta manifests — keep a zip.
  const serveZip = updatePackage !== 'delta' || !pluginSupportsManifest || Boolean(version.external_url)
  const serveDelta = updatePackage !== 'zip' && pluginSupportsManifest && !version.external_url

  if (!isInternalVersionName(version.name) && isVersionDeleted(version)) {
    cloudlog({
      requestId: c.get('requestId'),
      message: 'Channel or override targets a soft-deleted bundle',
      id: app_id,
      versionId: version.id,
      versionName: version.name,
      channel: channelData.channels.name,
      channelOverride: Boolean(channelOverride),
    })
    await sendStatsAndDevice(c, device, [{ action: 'missingBundle', versionName: version.name }])
    return updateError200(c, 'no_bundle', 'Cannot get bundle')
  }

  // device.version = versionData ? versionData.id : version.id

  // App-level manifest_bundle_count gates whether we may load files later.
  // Do not require version.manifest_count here — seed/legacy rows can lag that column
  // while still having manifest table entries (and the old json_agg path found them).
  const hasZip = Boolean(version.external_url || version.r2_path)
  const canServeDelta = serveDelta && (fetchManifestEntries || (manifestEntries && manifestEntries.length > 0))
  if (!isInternalVersionName(version.name) && !hasZip && !canServeDelta) {
    cloudlog({ requestId: c.get('requestId'), message: 'Cannot get bundle', id: app_id, version, manifestEntriesLength: manifestEntries ? manifestEntries.length : 0, channelData: channelData ? channelData.channels.name : 'no channel data', defaultChannel })
    await sendStatsAndDevice(c, device, [{ action: 'missingBundle', versionName: version.name }])
    return updateError200(c, 'no_bundle', 'Cannot get bundle')
  }

  // Check for encryption key mismatch between device and bundle
  // Only check if both device and bundle have key_id set (encrypted bundle)
  // Only enforce for plugin versions above ENCRYPTION_KEY_ID_FORMAT_MIN_VERSION (transitional period for key_id format change from 4 to 20 chars)
  if (body.key_id && version.key_id && body.key_id !== version.key_id && usesCurrentEncryptionKeyIdFormat(pluginVersion)) {
    cloudlog({ requestId: c.get('requestId'), message: 'Encryption key mismatch', device_id, deviceKeyId: body.key_id, bundleKeyId: version.key_id, versionName: version.name })
    await sendStatsAndDevice(c, device, [{ action: 'keyMismatch', versionName: version.name }])
    return updateError200(c, 'key_id_mismatch', 'Device encryption key does not match bundle encryption key. The device may have a different public key than the one used to encrypt this bundle.', {
      deviceKeyId: body.key_id,
      bundleKeyId: version.key_id,
    })
  }

  // Devices off the bundle may get a strategy block (v7 fill): tells the
  // snippet to look for one. Changing the strategy purges the app's entries.
  const autoUpdateStrategy = Boolean(channelData && (channelData.channels.disable_auto_update !== 'none' || channelData.channels.disable_auto_update_under_native))
  const channelRolloutVersion = (channelData as { rolloutVersion?: { id?: number | null, name?: string | null } }).rolloutVersion
  const channelHasActiveRollout = Boolean(channelData.channels.rollout_enabled && channelData.channels.rollout_version && channelRolloutVersion?.id)
  const channelRolloutPaused = Boolean(channelData.channels.rollout_paused_at)
  const channelRolloutPercentageBps = channelHasActiveRollout ? sanitizeRolloutPercentageBps(channelData.channels.rollout_percentage_bps) : 0
  const isFullUnpausedRollout = !hasPausedRolloutVersions && channelHasActiveRollout && !channelRolloutPaused && channelRolloutPercentageBps >= 10_000
  const rolloutAllowsNormalFill = !shouldUseRolloutPath || (!hasPausedRolloutVersions && (!channelHasActiveRollout || isFullUnpausedRollout))
  // Do not write while an override or partial/paused rollout is active.
  // A change created after this write shows up within the 60s TTL.
  const readCachePayload = (
    !channelOverride
    && !channelSelfOverride
    && rolloutAllowsNormalFill
    && appOwner.plan_valid
    && (appOwner.channel_device_count ?? 0) === 0
    && version?.name
    && (isInternalVersionName(version.name) || !isVersionDeleted(version))
  )
    ? {
        ownerOrg: appOwner.owner_org,
        allowDeviceCustomId: Boolean(appOwner.allow_device_custom_id),
        versionName: version.name,
        keyId: version.key_id ?? null,
        planValidUntil: planValidUntilMs(appOwner),
        autoUpdateStrategy,
      }
    : null
  // Snippet fills only (never the read cache): the same answer holds for every
  // device of this (app, platform, defaultChannel) but the app's few overridden
  // ones, which the fill lists (snippetEdgeAnswer.ts, v6).
  const edgeFillPayload = readCachePayload ?? (
    !channelOverride
    && !channelSelfOverride
    && rolloutAllowsNormalFill
    && appOwner.plan_valid
    && channelDeviceCount > 0
    && channelDeviceCount <= SNIPPET_EDGE_MAX_EXCLUDED_DEVICES
    && version?.name
    && (isInternalVersionName(version.name) || !isVersionDeleted(version))
  )
    ? {
        ownerOrg: appOwner.owner_org,
        allowDeviceCustomId: Boolean(appOwner.allow_device_custom_id),
        versionName: version.name,
        keyId: version.key_id ?? null,
        planValidUntil: planValidUntilMs(appOwner),
        autoUpdateStrategy,
      }
    : null
  // undefined: no override in the app; null: they cannot be listed, or snippet
  // answers are off (no fill either way, so no read).
  const edgeFillExclusions = () => {
    if (channelDeviceCount === 0)
      return Promise.resolve(undefined)
    if (getSnippetEdgeAnswerBps(c) <= 0)
      return Promise.resolve(null)
    return getOverriddenDeviceIdsPg(c, app_id, pgDb, SNIPPET_EDGE_MAX_EXCLUDED_DEVICES)
  }
  if (readCachePayload) {
    void setUpdateReadCache(c, {
      appId: app_id,
      platform,
      defaultChannel: defaultChannel ?? '',
    }, readCachePayload)
  }

  // cloudlog(c.get('requestId'), 'signedURL', device_id, version_name, version.name)
  if (version_name === version.name) {
    if (requestInfosMs >= 50) {
      cloudlog({
        requestId: c.get('requestId'),
        message: 'plugin_path_timing',
        path: 'updates',
        outcome: 'no_new_version',
        requestInfosMs,
        channelPrefetchHit: pathTiming?.channelPrefetchHit ?? false,
        app_id,
      })
    }
    // TODO: check why this event is send with wrong version_name
    await sendStatsAndDevice(c, device, [{ action: 'noNew', versionName: version.name }])
    // Same contract as the read cache: the answer holds for every device of
    // this (app, platform, defaultChannel) already on this bundle.
    if (edgeFillPayload) {
      const excludedDevices = await edgeFillExclusions()
      if (excludedDevices !== null) {
        await setSnippetUpdatesFill(c, app_id, edgeFillPayload, {
          blockProviderInfraRequests: Boolean(appOwner.block_provider_infra_requests),
          legacyChannelSelfStore: hasChannelSelfStoreBinding(c),
          excludedDevices,
        })
      }
    }
    return updateError200(c, 'no_new_version_available', 'No new version available')
  }

  // Manifest is loaded later (after gates) via indexed app_version_id — never
  // channel-query json_agg (that was the P999 tax on up-to-date).
  const needsDeferredManifest = serveDelta
    && !version.external_url
    && fetchManifestEntries
    && (!manifestEntries || manifestEntries.length === 0)

  if (channelData) {
    const notifyVersionBlocked = (
      kind: 'upgrade' | 'downgrade',
      reason: AutoUpdateBlockReason,
    ) => notifyAutoUpdateVersionBlocked(c, kind, reason, {
      appId: app_id,
      deviceId: device_id,
      platform,
      orgId: appOwner.owner_org,
      channelName: channelData.channels.name,
      channelId: channelData.channels.id,
      version: version.name,
      versionBuild: version_build,
      versionName: version_name,
    })
    // An auto-update strategy block depends on this device's version_build
    // (and, through the bundle checks above, on plugin_version and store-binary
    // state), never on its id: the snippet repeats it for those exact values.
    // A paused rollout version would send another version_name elsewhere.
    const teachBlocked = async (action: SnippetBlockedAction) => {
      if (!edgeFillPayload || channelOverride || (Array.isArray(rolloutPausedVersionNames) && rolloutPausedVersionNames.length > 0))
        return
      const excludedDevices = await edgeFillExclusions()
      if (excludedDevices === null)
        return
      await setSnippetBlockedFill(c, app_id, edgeFillPayload, {
        blockProviderInfraRequests: Boolean(appOwner.block_provider_infra_requests),
        legacyChannelSelfStore: hasChannelSelfStoreBinding(c),
        excludedDevices,
        rule: { a: action, vb: version_build, pv: plugin_version, ob: isOnBuiltinVersion(version_name, version_build) },
      })
    }
    // cloudlog(c.get('requestId'), 'check disableAutoUpdateToMajor', device_id)
    if (!channelData.channels.ios && platform === 'ios') {
      cloudlog({ requestId: c.get('requestId'), message: 'Cannot update, ios is disabled', id: device_id, date: new Date().toISOString() })
      await sendStatsAndDevice(c, device, [{ action: 'disablePlatformIos', versionName: version.name }])
      return updateError200(c, 'disabled_platform_ios', 'Cannot update, ios it\'s disabled', {
        version: version.name,
        old: version_name,
      })
    }
    if (!channelData.channels.android && platform === 'android') {
      cloudlog({ requestId: c.get('requestId'), message: 'Cannot update, android is disabled', id: device_id, date: new Date().toISOString() })
      await sendStatsAndDevice(c, device, [{ action: 'disablePlatformAndroid', versionName: version.name }])
      cloudlog({ requestId: c.get('requestId'), message: 'sendStats', date: new Date().toISOString() })
      return updateError200(c, 'disabled_platform_android', 'Cannot update, android is disabled', {
        version: version.name,
        old: version_name,
      })
    }
    if (!channelData.channels.electron && platform === 'electron') {
      cloudlog({ requestId: c.get('requestId'), message: 'Cannot update, electron is disabled', id: device_id, date: new Date().toISOString() })
      await sendStatsAndDevice(c, device, [{ action: 'disablePlatformElectron', versionName: version.name }])
      return updateError200(c, 'disabled_platform_electron', 'Cannot update, electron is disabled', {
        version: version.name,
        old: version_name,
      })
    }
    if (!isInternalVersionName(version.name) && channelData?.channels.disable_auto_update === 'major' && parse(version.name).major > parse(version_build).major) {
      cloudlog({ requestId: c.get('requestId'), message: 'Cannot upgrade major version', id: device_id, date: new Date().toISOString() })
      await sendStatsAndDevice(c, device, [{ action: 'disableAutoUpdateToMajor', versionName: version.name }])
      await notifyVersionBlocked('upgrade', 'major')
      await teachBlocked('disableAutoUpdateToMajor')
      return updateError200(c, 'disable_auto_update_to_major', 'Cannot upgrade major version', {
        major: true,
        version: version.name,
        old: version_build,
      })
    }

    if (!channelData.channels.allow_device_self_set && !channelData.channels.public && !channelOverride) {
      cloudlog({ requestId: c.get('requestId'), message: 'Cannot update via a private channel', id: device_id, date: new Date().toISOString() })
      await sendStatsAndDevice(c, device, [{ action: 'cannotUpdateViaPrivateChannel', versionName: version.name }])
      const errorMessage = defaultChannel
        ? `Cannot update via a private channel. The channel "${channelData.channels.name}" does not allow device self-assignment. Please ensure your defaultChannel "${defaultChannel}" has "Allow devices to self dissociate/associate" set to true.`
        : `Cannot update via a private channel. The channel "${channelData.channels.name}" does not allow device self-assignment. Please set a defaultChannel with "Allow devices to self dissociate/associate" enabled.`
      return updateError200(c, 'cannot_update_via_private_channel', errorMessage)
    }

    if (!isInternalVersionName(version.name) && channelData.channels.disable_auto_update === 'minor' && (
      parse(version.name).major !== parse(version_build).major
      || parse(version.name).minor !== parse(version_build).minor
    )) {
      cloudlog({ requestId: c.get('requestId'), message: 'Cannot upgrade minor version', id: device_id, date: new Date().toISOString() })
      await sendStatsAndDevice(c, device, [{ action: 'disableAutoUpdateToMinor', versionName: version.name }])
      await notifyVersionBlocked('upgrade', 'minor')
      await teachBlocked('disableAutoUpdateToMinor')
      return updateError200(c, 'disable_auto_update_to_minor', 'Cannot upgrade minor version', {
        major: true,
        version: version.name,
        old: version_build,
      })
    }

    cloudlog({ requestId: c.get('requestId'), message: 'version', version: version.name, old: version_name })
    if (!isInternalVersionName(version.name) && channelData.channels.disable_auto_update === 'patch' && (
      parse(version.name).major !== parse(version_build).major
      || parse(version.name).minor !== parse(version_build).minor
      || parse(version.name).patch !== parse(version_build).patch
    )) {
      cloudlog({ requestId: c.get('requestId'), message: 'Cannot upgrade patch version', id: device_id, date: new Date().toISOString() })
      await sendStatsAndDevice(c, device, [{ action: 'disableAutoUpdateToPatch', versionName: version.name }])
      await notifyVersionBlocked('upgrade', 'patch')
      await teachBlocked('disableAutoUpdateToPatch')
      return updateError200(c, 'disable_auto_update_to_patch', 'Cannot upgrade patch version', {
        major: true,
        version: version.name,
        old: version_build,
      })
    }

    if (!isInternalVersionName(version.name) && channelData.channels.disable_auto_update === 'version_number') {
      const minUpdateVersion = version.min_update_version

      // The channel is misconfigured
      if (minUpdateVersion === null) {
        cloudlog({ requestId: c.get('requestId'), message: 'Channel is misconfigured', channel: channelData.channels.name, date: new Date().toISOString() })
        await sendStatsAndDevice(c, device, [{ action: 'channelMisconfigured', versionName: version.name }])
        return updateError200(c, 'misconfigured_channel', `Channel ${channelData.channels.name} is misconfigured`, {
          version: version.name,
          old: version_build,
        })
      }

      // Check if the minVersion is greater then the current version
      if (greaterThan(parse(minUpdateVersion), parse(version_build))) {
        cloudlog({ requestId: c.get('requestId'), message: 'Cannot upgrade, metadata > current version', id: device_id, min: minUpdateVersion, old: version_name, date: new Date().toISOString() })
        await sendStatsAndDevice(c, device, [{ action: 'disableAutoUpdateMetadata', versionName: version.name }])
        await notifyVersionBlocked('upgrade', 'metadata')
        await teachBlocked('disableAutoUpdateMetadata')
        return updateError200(c, 'disable_auto_update_to_metadata', 'Cannot upgrade version, min update version > current version', {
          major: true,
          version: version.name,
          old: version_build,
        })
      }
    }

    // cloudlog(c.get('requestId'), 'check disableAutoUpdateUnderNative', device_id)
    if (!isInternalVersionName(version.name) && channelData.channels.disable_auto_update_under_native && lessThan(parse(version.name), parse(version_build))) {
      cloudlog({ requestId: c.get('requestId'), message: 'Cannot revert under native version', id: device_id, date: new Date().toISOString() })
      await sendStatsAndDevice(c, device, [{ action: 'disableAutoUpdateUnderNative', versionName: version.name }])
      await notifyVersionBlocked('downgrade', 'under_native')
      // For store-binary devices (`ob: true`), `old` equals `version_build`, so
      // the snippet's v7 answer is byte-for-byte identical for every matching device.
      if (isOnBuiltinVersion(version_name, version_build))
        await teachBlocked('disableAutoUpdateUnderNative')
      return updateError200(c, 'disable_auto_update_under_native', 'Cannot revert under native version', {
        version: version.name,
        old: version_name,
      })
    }

    if (!channelData.channels.allow_prod && body.is_prod) {
      cloudlog({ requestId: c.get('requestId'), message: 'Cannot update prod build is disabled', id: device_id, date: new Date().toISOString() })
      await sendStatsAndDevice(c, device, [{ action: 'disableProdBuild', versionName: version.name }])
      return updateError200(c, 'disable_prod_build', 'Cannot update, prod build is disabled', {
        version: version.name,
        old: version_name,
      })
    }
    if (!channelData.channels.allow_dev && !body.is_prod) {
      cloudlog({ requestId: c.get('requestId'), message: 'Cannot update dev build is disabled', id: device_id, date: new Date().toISOString() })
      await sendStatsAndDevice(c, device, [{ action: 'disableDevBuild', versionName: version.name }])
      return updateError200(c, 'disable_dev_build', 'Cannot update, dev build is disabled', {
        version: version.name,
        old: version_name,
      })
    }
    if (!channelData.channels.allow_device && !body.is_emulator) {
      cloudlog({ requestId: c.get('requestId'), message: 'Cannot update device is disabled', id: device_id, date: new Date().toISOString() })
      await sendStatsAndDevice(c, device, [{ action: 'disableDevice', versionName: version.name }])
      return updateError200(c, 'disable_device', 'Cannot update, device is disabled', {
        version: version.name,
        old: version_name,
      })
    }
    if (!channelData.channels.allow_emulator && body.is_emulator) {
      cloudlog({ requestId: c.get('requestId'), message: 'Cannot update emulator is disabled', id: device_id, date: new Date().toISOString() })
      await sendStatsAndDevice(c, device, [{ action: 'disableEmulator', versionName: version.name }])
      return updateError200(c, 'disable_emulator', 'Cannot update, emulator is disabled', {
        version: version.name,
        old: version_name,
      })
    }
  }
  if (version.name === 'builtin' && greaterOrEqual(parse(plugin_version), parse('6.2.0'))) {
    // plugin_parser rewrites version_name "builtin" -> version_build, so we cannot
    // compare version_name === "builtin" here. Store binary => names match build;
    // OTA bundle => version_name is the live bundle and differs from version_build.
    if (version_name === version_build) {
      // Same contract as the up-to-date fill: the answer holds for every device
      // of this (app, platform, defaultChannel) on its store binary that the
      // channel switches checked above let through.
      const excludedDevices = edgeFillPayload && channelData ? await edgeFillExclusions() : null
      if (edgeFillPayload && channelData && excludedDevices !== null) {
        await setSnippetBuiltinFill(c, app_id, edgeFillPayload, {
          blockProviderInfraRequests: Boolean(appOwner.block_provider_infra_requests),
          legacyChannelSelfStore: hasChannelSelfStoreBinding(c),
          excludedDevices,
          rule: {
            prod: Boolean(channelData.channels.allow_prod),
            dev: Boolean(channelData.channels.allow_dev),
            device: Boolean(channelData.channels.allow_device),
            emulator: Boolean(channelData.channels.allow_emulator),
          },
        })
      }
      return updateError200(c, 'already_on_builtin', 'Already on builtin')
    }
    // Kill-switch: tell plugin to reset to the store binary (no error/kind).
    await sendStatsAndDevice(c, device, [{ action: 'get', versionName: 'builtin' }])
    return c.json({ version: 'builtin' }, 200)
  }
  else if (version.name === 'builtin' && !greaterOrEqual(parse(plugin_version), parse('6.2.0'))) {
    return updateError200(c, 'revert_to_builtin_plugin_version_too_old', 'revert_to_builtin used, but plugin version is too old')
  }
  const startBundleUrl = performance.now()
  // An external provider cannot enforce a later regional preference change.
  const servingPolicy = requestServingPolicy(c)
  if (version.external_url && servingPolicy && hasServingRegionExclusions(servingPolicy))
    return updateError200(c, 'external_delivery_unavailable', 'This bundle cannot be delivered with these update regions')

  let signedURL = serveZip ? (version.external_url ?? '') : ''
  let manifest: ManifestEntry[] = []
  let manifestFetchMs = 0
  if (!version.external_url) {
    // Start indexed manifest only after gates pass (avoids wasted DB on blocked
    // updates). Overlap with signed URL — Hyperdrive Client is single-conn so
    // overlapping two DB queries would not help; URL work is not DB-bound.
    // Single Promise from .execute() — do NOT await the builder twice (re-runs SQL).
    const startManifestFetch = needsDeferredManifest ? performance.now() : 0
    const deferredManifestPromise = needsDeferredManifest
      ? requestManifestEntriesPostgres(c, version.id, pgDb, app_id).then((rows) => {
          manifestFetchMs = Math.round(performance.now() - startManifestFetch)
          return rows
        })
      : null
    const [url, deferredEntries] = await Promise.all([
      serveZip && version.r2_path
        ? getBundleUrl(c, version.r2_path, device_id, version.checksum ?? '')
        : Promise.resolve(null),
      deferredManifestPromise ?? Promise.resolve(null),
    ])
    if (needsDeferredManifest)
      manifestEntries = (deferredEntries ?? []) as Partial<Database['public']['Views']['manifest']['Row']>[]
    if (url) {
      // only count the size of the bundle if it's not external and zip for now
      signedURL = url
    }
    if (!version.r2_path && !isInternalVersionName(version.name) && !(serveDelta && manifestEntries && manifestEntries.length > 0)) {
      cloudlog({ requestId: c.get('requestId'), message: 'Cannot get bundle', id: app_id, version, manifestEntriesLength: 0, channelData: channelData ? channelData.channels.name : 'no channel data', defaultChannel })
      await sendStatsAndDevice(c, device, [{ action: 'missingBundle', versionName: version.name }])
      return updateError200(c, 'no_bundle', 'Cannot get bundle')
    }
    if (serveDelta) {
      // Enforcing builds sign the already-checked policy once for every file URL.
      const grant = servingRegionReaderEpoch ? await servingDownloadGrant(c) : null
      manifest = getManifestUrl(c, version.id, manifestEntries, device_id, grant, !!version.manifest_checksum)
    }
  }
  const endBundleUrl = performance.now()
  const bundleUrlMs = Math.round(endBundleUrl - startBundleUrl)
  if (bundleUrlMs >= 50) {
    cloudlog({ requestId: c.get('requestId'), message: 'bundle_url_timing', duration: `${bundleUrlMs}ms`, date: new Date().toISOString() })
  }
  //  check signedURL and if it's url
  if ((!signedURL || (!(signedURL.startsWith('http://') || signedURL.startsWith('https://')))) && !manifest.length) {
    cloudlog({ requestId: c.get('requestId'), message: 'Cannot get bundle signedURL', url: signedURL, id: app_id, date: new Date().toISOString() })
    await sendStatsAndDevice(c, device, [{ action: 'cannotGetBundle', versionName: version.name }])
    return updateError200(c, 'no_bundle_url', 'Cannot get bundle url')
  }
  if (manifest.length && !signedURL) {
    // TODO: remove this when all plugin accept no URL
    signedURL = 'https://404.capgo.app/no.zip'
  }
  // Keep device.version_name as the version the device reports running. The offered
  // bundle is not installed yet; /stats `set` records it once the device switches.
  // Attribute the offer to the channel that served it so channel stats and
  // release views can scope `get` counts (install/fail already carry it).
  await recordUpdatesVersionGetStatsOnce(c, device, version.name, app_id, {
    id: channelData.channels.id,
    name: channelData.channels.name,
  })
  if (requestInfosMs >= 50 || manifestFetchMs >= 50 || bundleUrlMs >= 50) {
    cloudlog({
      requestId: c.get('requestId'),
      message: 'plugin_path_timing',
      path: 'updates',
      outcome: 'new_version',
      requestInfosMs,
      channelPrefetchHit: pathTiming?.channelPrefetchHit ?? false,
      manifestFetchMs,
      bundleUrlMs,
      manifestCount: manifest.length,
      app_id,
    })
  }
  const res = resToVersion(plugin_version, signedURL, version as any, manifest, needsMetadata)
  if (!res.url && !res.manifest) {
    cloudlog({ requestId: c.get('requestId'), message: 'No url or manifest', id: app_id, version: version.name, date: new Date().toISOString() })
    return updateError200(c, 'no_url_or_manifest', 'No url or manifest')
  }
  const canTryOfferFill = (
    getSnippetEdgeOfferAnswerBps(c) > 0
    && getSnippetEdgeAnswerBps(c) > 0
    && Boolean(channelData)
    && !channelOverride
    && !channelSelfOverride
    && rolloutAllowsNormalFill
    && pluginSupportsManifest
    && channelData.channels.update_package !== 'zip_from_builtin'
    && channelData.channels.update_package !== 'delta_from_builtin'
    && manifest.length <= SNIPPET_EDGE_OFFER_MAX_MANIFEST_ENTRIES
    && !version.external_url
    && !servingPolicy
    && !c.res.headers.has(SERVING_REGIONS_HEADER)
    && !hasPausedRolloutVersions
    && !needsMetadata
    && !appOwner.expose_metadata
    && channelData.channels.disable_auto_update === 'none'
    && !channelData.channels.disable_auto_update_under_native
    && typeof channelData.channels.id === 'number'
    && Number.isSafeInteger(channelData.channels.id)
    && channelData.channels.id > 0
    && typeof channelData.channels.name === 'string'
    && channelData.channels.name.length > 0
    && channelData.channels.name.length <= 128
    && Boolean(version?.name)
    && !isInternalVersionName(version.name)
    && !isVersionDeleted(version)
    && Boolean(appOwner.plan_valid)
    && channelDeviceCount <= SNIPPET_EDGE_MAX_EXCLUDED_DEVICES
    && !hasDeviceDependentOfferUrl(res)
  )
  if (canTryOfferFill) {
    const excludedDevices = await edgeFillExclusions()
    if (excludedDevices !== null) {
      await setSnippetOfferFill(c, app_id, {
        versionName: version.name,
        keyId: version.key_id ?? null,
        planValidUntil: planValidUntilMs(appOwner),
      }, {
        blockProviderInfraRequests: Boolean(appOwner.block_provider_infra_requests),
        legacyChannelSelfStore: hasChannelSelfStoreBinding(c),
        excludedDevices,
        offer: {
          ver: version.name,
          pkg: updatePackage,
          key: version.key_id ?? null,
          prod: Boolean(channelData.channels.allow_prod),
          dev: Boolean(channelData.channels.allow_dev),
          device: Boolean(channelData.channels.allow_device),
          emulator: Boolean(channelData.channels.allow_emulator),
          chId: channelData.channels.id,
          chName: channelData.channels.name,
        },
      })
    }
  }
  return c.json(res, 200)
}

/**
 * Up-to-date answer from the per-colo read cache, without Postgres.
 * Accepted 60s contract: overrides and rollouts added after the write are
 * picked up when the entry expires (or is purged). The TTL is not refreshed
 * on a hit.
 */
async function upToDateFromReadCache(c: Context, body: AppInfos, appStatus: Awaited<ReturnType<typeof getAppStatus>>) {
  const cachedRead = await getUpdateReadCache(c, {
    appId: body.app_id,
    platform: body.platform,
    defaultChannel: body.defaultChannel ?? '',
  })
  if (!cachedRead || !canServeUpToDateFromCache(body, cachedRead, hasChannelSelfStoreBinding(c)))
    return null

  const existingUpdateEnumerationLimit = await isUpdateEnumerationLimited(c)
  if (existingUpdateEnumerationLimit.limited)
    return updateEnumerationLimitedResponse(c, existingUpdateEnumerationLimit.resetAt)

  const device = makeDevice(body, cachedRead.allowDeviceCustomId)
  const deviceDataCollection = appStatus.device_data_collection
  c.set('deviceDataCollection', deviceDataCollection)
  await setAppStatus(c, body.app_id, 'cloud', cachedRead.allowDeviceCustomId, appStatus.block_provider_infra_requests, deviceDataCollection)
  await backgroundTask(c, createStatsMau(c, body.device_id, body.app_id, cachedRead.ownerOrg, mauPlatformForCollection(body.platform, deviceDataCollection), mauVersionBuildForCollection(body.version_build, deviceDataCollection)))
  await sendStatsAndDevice(c, device, [{ action: 'noNew', versionName: cachedRead.versionName }], false, deviceDataCollection)
  if (shouldUseUpdatesEdgeCache(c, body.app_id, body.device_id))
    c.header('X-Updates-Cache', 'hit')
  await setSnippetUpdatesFill(c, body.app_id, cachedRead, {
    blockProviderInfraRequests: Boolean(appStatus.block_provider_infra_requests),
    legacyChannelSelfStore: hasChannelSelfStoreBinding(c),
    // No query ran: the read cache entry was filled from this region's replica.
    replicaSource: getReadReplicaBinding(c),
  })
  return updateError200(c, 'no_new_version_available', 'No new version available')
}

/**
 * Stats of an up-to-date, `already_on_builtin` or auto-update blocked
 * (`answer.action`) answer the Cloudflare Snippet served without a worker
 * (snippetEdgeAnswer.ts), replayed from
 * Logpush. Writes what the worker writes for the same answer; the decision itself was
 * made by the snippet and is not recomputed. The owner comes from the owner
 * cache, not from the snippet header (the device can read that header).
 */
export async function recordSnippetUpToDate(
  c: Context,
  body: AppInfos,
  answer: { versionName: string, action?: SnippetBlockedAction, kind?: 'offer', channelId?: number, channelName?: string },
) {
  await enforceServingPolicy(c, body.app_id)
  const pluginState = await startPluginStateRequest(c, body.app_id, body.device_id ?? '')
  const stateDatabase = pluginState ? createPluginStateDatabase(c, pluginState) : null
  const lazyClient = stateDatabase ? stateDatabase.lazy : createLazyPgClient(c, true)
  try {
    const owner = stateDatabase
      ? { value: await getAppOwnerPostgres(c, body.app_id, stateDatabase.pgSession, PLAN_LIMIT, UPDATES_OWNER_PG_OPTIONS), hit: false, lookupFailed: false }
      : await getAppOwnerWithEdgeCache(c, body.app_id, getPgExecutor(lazyClient.client, { logger: false }), PLAN_LIMIT, UPDATES_OWNER_PG_OPTIONS)
    // Deleted or no longer a cloud app: nothing to attribute the answer to.
    if (!owner.value) {
      if (owner.lookupFailed)
        throw new Error('snippet edge replay owner lookup failed')
      return c.json(BRES)
    }
    // The app's collection opt-outs, as the worker applies them to a live answer.
    const deviceDataCollection = parseDeviceDataCollection(owner.value.device_data_collection)
    c.set('deviceDataCollection', deviceDataCollection)
    await backgroundTask(c, createStatsMau(c, body.device_id, body.app_id, owner.value.owner_org, mauPlatformForCollection(body.platform, deviceDataCollection), mauVersionBuildForCollection(body.version_build, deviceDataCollection)))
    if (answer.kind === 'offer') {
      const device = makeDevice(body, owner.value.allow_device_custom_id)
      const channel = typeof answer.channelId === 'number' && answer.channelName
        ? { id: answer.channelId, name: answer.channelName }
        : null
      await Promise.all([
        createStatsVersion(c, answer.versionName, body.app_id, 'get', channel),
        sendStatsAndDevice(c, device, [{ action: 'get', versionName: answer.versionName }], false, deviceDataCollection),
      ])
      return c.json(BRES)
    }
    // `already_on_builtin` (v5 fill: the channel serves `builtin`, never an
    // up-to-date bundle name) writes the MAU only, like updateWithPG.
    if (answer.versionName === 'builtin')
      return c.json(BRES)
    const device = makeDevice(body, owner.value.allow_device_custom_id)
    // A v7 answer: the auto-update strategy block the worker wrote for it.
    await sendStatsAndDevice(c, device, [{ action: answer.action ?? 'noNew', versionName: answer.versionName }], false, deviceDataCollection)
    return c.json(BRES)
  }
  finally {
    await lazyClient.close()
  }
}

export async function update(c: Context, body: AppInfos) {
  await enforceServingPolicy(c, body.app_id)
  const startUpdate = performance.now()
  const usePluginState = shouldUsePluginState(c, body.app_id, body.device_id ?? '')
  if (usePluginState) {
    const pluginState = await startPluginStateRequest(c, body.app_id, body.device_id ?? '')
    if (pluginState) {
      const stateResponse = await updateWithPluginState(c, body, defaultAppStatusMiss(), pluginState, startUpdate)
      if (stateResponse)
        return stateResponse
    }
  }
  const startAppStatus = performance.now()
  const appStatus = await getAppStatus(c, body.app_id)
  const appStatusMs = Math.round(performance.now() - startAppStatus)
  if (appStatus.cacheHit) {
    const providerBlockedResponse = await providerInfrastructureBlockResponse(c, appStatus.block_provider_infra_requests, {
      platform: body.platform,
      versionName: body.version_name,
      versionBuild: body.version_build,
    })
    if (providerBlockedResponse)
      return providerBlockedResponse
  }
  if (appStatus.cacheHit && appStatus.status === 'cloud' && !usePluginState) {
    const upToDateResponse = await upToDateFromReadCache(c, body, appStatus)
    if (upToDateResponse)
      return upToDateResponse
  }
  return updateWithDatabase(c, body, appStatus, startUpdate, appStatusMs)
}

/**
 * /updates answered from the KV plugin state (pluginState.ts): the same
 * updateWithPG logic, with every query answered by the session. Returns null
 * when a key it needs is not synced yet: the caller then uses the database.
 */
async function updateWithPluginState(
  c: Context,
  body: AppInfos,
  appStatus: Awaited<ReturnType<typeof getAppStatus>>,
  pluginState: NonNullable<Awaited<ReturnType<typeof startPluginStateRequest>>>,
  startUpdate: number,
) {
  const pathTiming: UpdatePathTiming = {}
  const { pgSession, lazy } = createPluginStateDatabase(c, pluginState)
  try {
    const response = await updateWithPG(c, body, pgSession, appStatus, pathTiming)
    markPluginStateResponse(response, lazy.isConnected() ? 'kv-escaped' : 'kv')
    const totalMs = Math.round(performance.now() - startUpdate)
    if (totalMs >= 100) {
      cloudlog({
        requestId: c.get('requestId'),
        message: 'plugin_path_timing',
        path: 'updates',
        outcome: 'total',
        source: 'plugin_state',
        totalMs,
        ownerMs: pathTiming.ownerMs ?? 0,
        requestInfosMs: pathTiming.requestInfosMs ?? 0,
        app_id: body.app_id,
      })
    }
    return response
  }
  catch (error) {
    if (!isPluginStateMiss(error))
      throw error
    cloudlog({ requestId: c.get('requestId'), message: 'plugin state incomplete, using the database', app_id: body.app_id, error: error.message })
    abandonPluginStateRequest(c)
    return null
  }
  finally {
    await lazy.close()
  }
}

/**
 * /updates answered from the plugin state alone, or null: never reads the
 * database, and never answers what only the EU worker may decide (an app the
 * state does not hold, or an old plugin whose channel lives in the
 * CHANNEL_SELF_STORE KV, which is only current next to the EU worker).
 */
export async function answerUpdateFromPluginState(c: Context, body: AppInfos) {
  if (usesLegacyChannelSelfStoreVersion(parse(body.plugin_version || '2.3.3')))
    return null
  const pluginState = await startPluginStateRequest(c, body.app_id, body.device_id ?? '')
  if (!pluginState?.exists)
    return null
  return updateWithPluginState(c, body, defaultAppStatusMiss(), pluginState, performance.now())
}

async function updateWithDatabase(
  c: Context,
  body: AppInfos,
  appStatus: Awaited<ReturnType<typeof getAppStatus>>,
  startUpdate: number,
  appStatusMs: number,
) {
  if (shouldUseUpdatesEdgeCache(c, body.app_id, body.device_id))
    return updateWithEdgeCache(c, body, appStatus, startUpdate, appStatusMs)

  const startPgClient = performance.now()
  const pathTiming: UpdatePathTiming = {}
  let pgClientMs = 0
  let replicationLagMs = 0
  const response = await withReadOnlyPgTransientRetry(c, 'updates', async () => {
    const pgClient = await getPgClient(c, true)
    if (pgClientMs === 0)
      pgClientMs = Math.round(performance.now() - startPgClient)
    return {
      pgClient,
      pgSession: getPgExecutor(pgClient, { logger: false }),
      cleanup: () => closeClient(c, pgClient),
    }
  }, async (session) => {
    const startLag = performance.now()
    await setReplicationLagHeader(c, session.pgClient)
    replicationLagMs = Math.round(performance.now() - startLag)
    return updateWithPG(c, body, session.pgSession, appStatus, pathTiming)
  })
  const totalMs = Math.round(performance.now() - startUpdate)
  if (totalMs >= 100) {
    cloudlog({
      requestId: c.get('requestId'),
      message: 'plugin_path_timing',
      path: 'updates',
      outcome: 'total',
      totalMs,
      appStatusMs,
      pgClientMs,
      ownerMs: pathTiming.ownerMs ?? 0,
      requestInfosMs: pathTiming.requestInfosMs ?? 0,
      channelPrefetchHit: pathTiming.channelPrefetchHit ?? false,
      replicationLagMs,
      databaseSource: c.get('databaseSource') ?? c.res.headers.get('X-Database-Source') ?? null,
      app_id: body.app_id,
    })
  }
  return response
}

/**
 * /updates with the edge cache on: the request client connects on its first
 * query only, so answers built from cached app-level data never open a
 * database connection. `X-Updates-Cache` reports hit (zero queries) or miss.
 */
async function updateWithEdgeCache(
  c: Context,
  body: AppInfos,
  appStatus: Awaited<ReturnType<typeof getAppStatus>>,
  startUpdate: number,
  appStatusMs: number,
) {
  const pathTiming: UpdatePathTiming = {}
  let lazyClient!: LazyPgClient
  let closeInBackground = false
  try {
    try {
      getDatabaseURL(c, true)
    }
    catch {
      // No usable replica: the first query reports it.
    }

    const response = await withReadOnlyPgTransientRetry(c, 'updates_edge_cache', async () => {
      lazyClient = createLazyPgClient(c, true)
      return {
        pgClient: lazyClient.client,
        pgSession: getPgExecutor(lazyClient.client, { logger: false }),
        keepOpenAfterSuccess: true,
        cleanup: async () => {
          await lazyClient.close()
        },
      }
    }, async (session) => {
      await setReplicationLagHeader(c, session.pgClient, { probeOnMiss: false })
      return updateWithPG(c, body, session.pgSession, appStatus, pathTiming)
    }) as Awaited<ReturnType<typeof updateWithPG>>

    const dbQueries = getLazyPgQueryCount(c)
    if (lazyClient?.isConnected()) {
      closeInBackground = true
      await backgroundTask(c, refreshReplicationLag(c, lazyClient.client).finally(() => lazyClient.close()))
    }
    try {
      response.headers.set('X-Updates-Cache', dbQueries === 0 ? 'hit' : 'miss')
    }
    catch {
      // Immutable response headers: observability only.
    }
    const totalMs = Math.round(performance.now() - startUpdate)
    if (totalMs >= 100) {
      cloudlog({
        requestId: c.get('requestId'),
        message: 'plugin_path_timing',
        path: 'updates',
        outcome: 'total',
        totalMs,
        appStatusMs,
        ownerMs: pathTiming.ownerMs ?? 0,
        ownerCacheHit: pathTiming.ownerCacheHit ?? false,
        requestInfosMs: pathTiming.requestInfosMs ?? 0,
        channelPrefetchHit: pathTiming.channelPrefetchHit ?? false,
        dbQueries,
        databaseSource: c.get('databaseSource') ?? c.res.headers.get('X-Database-Source') ?? null,
        app_id: body.app_id,
      })
    }
    return response
  }
  finally {
    if (lazyClient && !closeInBackground)
      await lazyClient.close()
  }
}
