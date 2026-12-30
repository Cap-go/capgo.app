import { enforceServingPolicy } from '../utils/servingPolicy.ts'
// channel self old function
import type { Context } from 'hono'
import type { MiddlewareKeyVariables } from '../utils/hono.ts'
import type { PluginPgClient } from '../utils/pg.ts'
import type { DeviceLink } from '../utils/plugin_parser.ts'
import type { StandardSchema } from '../utils/schema_validation.ts'
import type { Database } from '../utils/supabase.types.ts'
import { parse } from '@std/semver'
import { Hono } from 'hono/tiny'
import { defaultAppStatusMiss, getAppStatus, setAppStatus } from '../utils/appStatus.ts'
import type { ChannelSelfIPRateLimitStatus, ChannelSelfRateLimitStatus } from '../utils/channelSelfRateLimit.ts'
import { checkChannelSelfIPRateLimit, isChannelSelfRateLimited, recordChannelSelfIPRequest, recordChannelSelfRequest } from '../utils/channelSelfRateLimit.ts'
import { deleteChannelSelfOverride, getChannelSelfOverride, isChannelSelfStoreEnabled, setChannelSelfOverride } from '../utils/channelSelfStore.ts'
import { parseDeviceDataCollection } from '../utils/deviceDataCollection.ts'
import { BRES, parseBody, simpleError200, simpleRateLimit } from '../utils/hono.ts'
import { notifyLegacyChannelShutdown, notifyLegacyChannelShutdownForPassiveOverride } from '../utils/legacy_channel_shutdown.ts'
import { cloudlog } from '../utils/logging.ts'
import { sendNotifOrgCached } from '../utils/notifications.ts'
import { sendNotifToOrgMembersCached } from '../utils/org_email_notifications.ts'
import { closeClient, createLazyPgClient, deleteChannelDevicePg, getAppOwnerPostgres, getChannelByIdPg, getChannelByNamePg, getChannelDeviceOverridePg, getChannelsPg, getCompatibleChannelsPg, getDatabaseURL, getPgExecutor, getLazyPgQueryCount, getMainChannelsPg, getPgClient, logPgError, queryAppOwnerPostgres, refreshReplicationLag, setReplicationLagHeader, upsertChannelDevicePg } from '../utils/pg.ts'
import { convertQueryToBody, makeDevice, parsePluginBody } from '../utils/plugin_parser.ts'
import { sendStatsAndDevice } from '../utils/plugin_stats.ts'
import { channelSelfGetRequestSchema, channelSelfRequestSchema, isDevicePlatform } from '../utils/plugin_validation.ts'
import { getAppOwnerWithEdgeCache, getChannelByNameWithEdgeCache, getCompatibleChannelsWithEdgeCache } from '../utils/pluginEdgeCacheReads.ts'
import { abandonPluginStateRequest, createPluginStateDatabase, isPluginStateMiss, markPluginStateResponse, startPluginStateRequest } from '../utils/pluginState.ts'
import { buildRateLimitInfo, onPremiseAppResponse } from '../utils/rateLimitInfo.ts'
import { getSnippetEdgeReplay, setSnippetChannelSelfFill } from '../utils/snippetEdgeAnswer.ts'
import { logSkippedSupabaseWrite, shouldSkipChannelSelfPostgresFallback } from '../utils/supabase_write_guard.ts'
import { planValidUntilMs, shouldUseUpdatesEdgeCache } from '../utils/updatesEdgeCache.ts'
import { backgroundTask, isDeprecatedPluginVersion, isLimited } from '../utils/utils.ts'

// Minimum versions for local channel storage behavior
const CHANNEL_SELF_MIN_V5 = '5.34.0'
const CHANNEL_SELF_MIN_V6 = '6.34.0'
const CHANNEL_SELF_MIN_V7 = '7.34.0'
const CHANNEL_SELF_MIN_V8 = '8.0.0'

const PLAN_MAU_ACTIONS: Array<'mau'> = ['mau']
/** A failed owner read must fail the replay (retried), never read as a deleted app. */
const REPLAY_OWNER_PG_OPTIONS = { rethrowReadOnlyConnectionErrors: true }

async function assertChannelSelfIPRateLimit(c: Context, appId: string) {
  // IP rate limit: per-minute cap (default 1000/min via RATE_LIMIT_CHANNEL_SELF_IP) to mitigate device_id spoofing
  const ipRateLimitStatus = await checkChannelSelfIPRateLimit(c, appId, 'Channel self IP rate limited')
  if (ipRateLimitStatus.limited) {
    return simpleRateLimit({ reason: 'ip_rate_limit_exceeded', app_id: appId, ...buildRateLimitInfo(ipRateLimitStatus.resetAt) })
  }
}

async function recordChannelSelfIPRateLimitSafely(
  c: Context,
  appId: string,
  ipRateLimitStatus?: ChannelSelfIPRateLimitStatus,
) {
  try {
    if (ipRateLimitStatus && (ipRateLimitStatus.ip !== undefined || ipRateLimitStatus.prefetchedIpCounter !== undefined)) {
      await recordChannelSelfIPRequest(c, appId, {
        ip: ipRateLimitStatus.ip,
        existing: ipRateLimitStatus.prefetchedIpCounter,
      })
    }
    else {
      await recordChannelSelfIPRequest(c, appId)
    }
  }
  catch (error) {
    cloudlog({
      requestId: c.get('requestId'),
      message: 'Failed to record channel_self IP rate limit',
      app_id: appId,
      error,
    })
  }
}

async function recordChannelSelfRequestSafely(
  c: Context,
  appId: string,
  deviceId: string,
  operation: 'set' | 'get' | 'delete' | 'list',
  channel?: string,
  prefetchedOpCounter?: ChannelSelfRateLimitStatus['prefetchedOpCounter'],
) {
  // Intentionally awaited: in Cloudflare Workers local testing we disable
  // background tasks (`CAPGO_PREVENT_BACKGROUND_FUNCTIONS=true`) and
  // `waitUntil` is not guaranteed in all runtimes. Awaiting ensures the
  // Cache-based limiter is updated before a rapid follow-up request.
  try {
    if (prefetchedOpCounter !== undefined)
      await recordChannelSelfRequest(c, appId, deviceId, operation, channel, prefetchedOpCounter)
    else
      await recordChannelSelfRequest(c, appId, deviceId, operation, channel)
  }
  catch (error) {
    cloudlog({
      requestId: c.get('requestId'),
      message: `Failed to record channel_self ${operation} rate limit`,
      app_id: appId,
      device_id: deviceId,
      channel,
      error,
    })
  }
}

type AppOwnerResult = Awaited<ReturnType<typeof getAppOwnerPostgres>>
type AppStatusResult = Awaited<ReturnType<typeof getAppStatus>>
type ChannelSelfOverrideResult = (NonNullable<Awaited<ReturnType<typeof getChannelDeviceOverridePg>>> & { is_device_self_set?: boolean }) | null
type ChannelSelfDeviceOperation = 'set' | 'get' | 'delete'

async function assertChannelSelfCachedStatus(
  c: Context,
  cachedAppStatus: AppStatusResult,
  appId: string,
  device: ReturnType<typeof makeDevice>,
  operationLabel: string,
) {
  if (cachedAppStatus.status === 'onprem') {
    cloudlog({ requestId: c.get('requestId'), message: `Channel_self cache hit (${operationLabel}), app marked onprem`, app_id: appId })
    return onPremiseAppResponse(c)
  }
  if (cachedAppStatus.status === 'cancelled') {
    await sendStatsAndDevice(c, device, [{ action: 'needPlanUpgrade' }])
    return onPremiseAppResponse(c)
  }
}

async function assertChannelSelfAppOwnerPlanValid(
  c: Context,
  pgDb: ReturnType<typeof getPgExecutor>,
  appOwner: AppOwnerResult,
  appId: string,
  device: ReturnType<typeof makeDevice>,
  operationLabel: string,
  cachedBlockProviderInfraRequests: boolean,
  deviceId?: string,
  cachedAppStatus?: AppStatusResult,
): Promise<{ response: Response } | { appOwner: NonNullable<AppOwnerResult> }> {
  if (!appOwner) {
    cloudlog({ requestId: c.get('requestId'), message: `On-premise app detected in channel_self ${operationLabel}, returning 429`, app_id: appId })
    await setAppStatus(c, appId, 'onprem', true, cachedBlockProviderInfraRequests, undefined, cachedAppStatus)
    return { response: onPremiseAppResponse(c) }
  }

  if (!appOwner.plan_valid) {
    await setAppStatus(c, appId, 'cancelled', appOwner.allow_device_custom_id, appOwner.block_provider_infra_requests, parseDeviceDataCollection(appOwner.device_data_collection), cachedAppStatus)
    cloudlog({ requestId: c.get('requestId'), message: 'Cannot update, upgrade plan to continue to update', id: appId })
    await sendStatsAndDevice(c, device, [{ action: 'needPlanUpgrade' }])

    // Send weekly notification about missing payment (not configurable - payment related)
    const payload = deviceId
      ? { app_id: appId, device_id: deviceId, app_id_url: appId }
      : { app_id: appId, app_id_url: appId }
    backgroundTask(c, sendNotifOrgCached(
      c,
      'org:missing_payment',
      payload,
      appOwner.owner_org,
      appId,
      '0 0 * * 1',
      appOwner.orgs.management_email,
      pgDb,
    )) // Weekly on Monday

    return { response: onPremiseAppResponse(c) }
  }

  await setAppStatus(c, appId, 'cloud', appOwner.allow_device_custom_id, appOwner.block_provider_infra_requests, parseDeviceDataCollection(appOwner.device_data_collection), cachedAppStatus)
  return { appOwner }
}

function isChannelSelfLocalChannelStorageVersion(c: Context, body: DeviceLink, operationLabel: string) {
  const pluginVersion = body.plugin_version || '0.0.0'
  try {
    const parsed = parse(pluginVersion)
    return !isDeprecatedPluginVersion(parsed, CHANNEL_SELF_MIN_V5, CHANNEL_SELF_MIN_V6, CHANNEL_SELF_MIN_V7, CHANNEL_SELF_MIN_V8)
  }
  catch (error) {
    // If version parsing fails, assume old version
    cloudlog({ requestId: c.get('requestId'), message: `Failed to parse plugin version in ${operationLabel}, assuming old version`, plugin_version: pluginVersion, error })
    return false
  }
}

async function getChannelSelfOverrideForDevice(
  c: Context<MiddlewareKeyVariables>,
  appId: string,
  deviceId: string,
  pgDb: ReturnType<typeof getPgExecutor>,
): Promise<ChannelSelfOverrideResult> {
  if (isChannelSelfStoreEnabled(c)) {
    const storedOverride = await getChannelSelfOverride(c, appId, deviceId)
    if (!storedOverride)
      return null

    const channel = await getChannelByIdPg(c, appId, storedOverride.channel_id.id, pgDb)
    if (!channel)
      return null

    return {
      app_id: storedOverride.app_id,
      device_id: storedOverride.device_id,
      channel_id: {
        id: channel.id,
        allow_device_self_set: channel.allow_device_self_set,
        name: channel.name,
      },
      ...(typeof storedOverride.is_device_self_set === 'boolean' ? { is_device_self_set: storedOverride.is_device_self_set } : {}),
    }
  }

  return getChannelDeviceOverridePg(c, appId, deviceId, pgDb)
}

async function deleteChannelSelfOverrideForDevice(
  c: Context<MiddlewareKeyVariables>,
  appId: string,
  deviceId: string,
  pgDb: ReturnType<typeof getPgExecutor>,
) {
  if (isChannelSelfStoreEnabled(c))
    return deleteChannelSelfOverride(c, appId, deviceId)

  if (shouldSkipChannelSelfPostgresFallback(c)) {
    logSkippedSupabaseWrite(c, 'deleteChannelDevicePg fallback')
    return false
  }

  return deleteChannelDevicePg(c, appId, deviceId, pgDb)
}

async function upsertChannelSelfOverrideForDevice(
  c: Context<MiddlewareKeyVariables>,
  appId: string,
  deviceId: string,
  channel: NonNullable<Awaited<ReturnType<typeof getChannelByNamePg>>>,
  pgDb: ReturnType<typeof getPgExecutor>,
) {
  if (isChannelSelfStoreEnabled(c)) {
    return setChannelSelfOverride(c, appId, deviceId, {
      app_id: appId,
      device_id: deviceId,
      channel_id: {
        id: channel.id,
      },
      is_device_self_set: true,
    })
  }

  if (shouldSkipChannelSelfPostgresFallback(c)) {
    logSkippedSupabaseWrite(c, 'upsertChannelDevicePg fallback')
    return false
  }

  return upsertChannelDevicePg(c, {
    device_id: deviceId,
    channel_id: channel.id,
    app_id: appId,
    owner_org: channel.owner_org,
  }, pgDb)
}

async function prepareChannelSelfDeviceRequest(
  c: Context,
  pgDb: ReturnType<typeof getPgExecutor>,
  body: DeviceLink,
  operationLabel: string,
  cachedAppStatus: AppStatusResult,
  edgeCache = false,
): Promise<{ response: Response } | { appOwner: NonNullable<AppOwnerResult>, device: ReturnType<typeof makeDevice> }> {
  const { app_id, device_id } = body
  c.set('deviceDataCollection', parseDeviceDataCollection(cachedAppStatus.device_data_collection))
  const cachedLimit = await assertChannelSelfCachedStatus(c, cachedAppStatus, app_id, makeDevice(body, cachedAppStatus.allow_device_custom_id), operationLabel.toLowerCase())
  if (cachedLimit) {
    return { response: cachedLimit }
  }

  const appOwner = edgeCache
    ? (await getAppOwnerWithEdgeCache(c, app_id, pgDb, PLAN_MAU_ACTIONS)).value
    : await getAppOwnerPostgres(c, app_id, pgDb as ReturnType<typeof getPgExecutor>, PLAN_MAU_ACTIONS)
  const device = makeDevice(body, appOwner?.allow_device_custom_id)
  c.set('deviceDataCollection', parseDeviceDataCollection(appOwner?.device_data_collection ?? cachedAppStatus.device_data_collection))
  const blockProviderInfraRequests = appOwner?.block_provider_infra_requests ?? cachedAppStatus.block_provider_infra_requests

  const ownerRes = await assertChannelSelfAppOwnerPlanValid(c, pgDb, appOwner, app_id, device, operationLabel, blockProviderInfraRequests, device_id, cachedAppStatus)
  if ('response' in ownerRes) {
    return { response: ownerRes.response }
  }

  return { appOwner: ownerRes.appOwner, device }
}
async function post(c: Context, pgDb: ReturnType<typeof getPgExecutor>, body: DeviceLink, cachedAppStatus: AppStatusResult, edgeCache = false): Promise<Response> {
  const { app_id, device_id, channel } = body
  cloudlog({ requestId: c.get('requestId'), message: 'post channel self body', app_id, device_id, channel })

  const requestContext = await prepareChannelSelfDeviceRequest(c, pgDb, body, 'POST', cachedAppStatus, edgeCache)
  if ('response' in requestContext) {
    return requestContext.response
  }
  const { appOwner: validatedAppOwner, device } = requestContext

  const isNewVersion = isChannelSelfLocalChannelStorageVersion(c, body, 'POST')
  // Only old versions use server-side channel_self storage.
  const dataChannelOverride = isNewVersion ? null : await getChannelSelfOverrideForDevice(c, app_id, device_id, pgDb)

  if (!channel) {
    return simpleError200(c, 'cannot_override', 'Missing channel')
  }
  if (dataChannelOverride && !dataChannelOverride.channel_id.allow_device_self_set) {
    // Send weekly notification to org about self-assignment rejection
    backgroundTask(c, sendNotifToOrgMembersCached(
      c,
      'device:channel_self_set_rejected',
      'channel_self_rejected',
      {
        channel_name: dataChannelOverride.channel_id.name,
        channel_id: dataChannelOverride.channel_id.id,
        device_id: dataChannelOverride.device_id,
        app_id,
      },
      validatedAppOwner.owner_org,
      `${app_id}`,
      '0 0 * * 0', // Weekly on Sunday at midnight
      pgDb,
    ))
    return simpleError200(c, 'cannot_override', 'Cannot change device override current channel don\'t allow it')
  }
  // if channel set channel_override to it
  // get channel by name - Read operation can use v2 flag
  const dataChannel = edgeCache
    ? await getChannelByNameWithEdgeCache(c, app_id, channel, pgDb)
    : await getChannelByNamePg(c, app_id, channel, pgDb as ReturnType<typeof getPgExecutor>)

  if (!dataChannel) {
    return simpleError200(c, 'channel_not_found', `Cannot find channel`, { channel, app_id })
  }

  if (!dataChannel.allow_device_self_set) {
    // Send weekly notification to org about self-assignment rejection
    backgroundTask(c, sendNotifToOrgMembersCached(
      c,
      'device:channel_self_set_rejected',
      'channel_self_rejected',
      {
        channel_name: dataChannel.name,
        app_id,
      },
      validatedAppOwner.owner_org,
      `${app_id}`,
      '0 0 * * 0', // Weekly on Sunday at midnight
      pgDb,
    ))
    if (dataChannel.public) {
      return simpleError200(
        c,
        'public_channel_self_set_not_allowed',
        'This channel is public and does not allow device self-assignment. Unset the channel and the device will automatically use the public channel.',
        { channel, app_id },
      )
    }
    return simpleError200(c, 'channel_self_set_not_allowed', 'This channel does not allow devices to self associate', { channel, app_id })
  }

  // For vX.34.0+: only validate. Do not read or write server-side channel_self storage.
  if (isNewVersion) {
    // Return validation result only (plugin will store locally)
    await sendStatsAndDevice(c, device, [{ action: 'setChannel' }])
    return c.json({
      status: 'ok',
      allowSet: dataChannel.allow_device_self_set,
    })
  }

  // Old behavior (< v7.34.0): persist the override server-side.
  // Get the main channel - Read operation can use v2 flag
  const mainChannel = await getMainChannelsPg(c, app_id, pgDb as ReturnType<typeof getPgExecutor>)

  // We DO NOT return if there is no main channel as it's not a critical error
  // We will just set the override as the user requested
  let mainChannelName = null as string | null
  if (mainChannel && mainChannel.length > 0) {
    const devicePlatform = body.platform as Database['public']['Enums']['platform_os']
    const finalChannel = mainChannel.find((channel: { name: string, ios: boolean, android: boolean, electron: boolean }) => channel[devicePlatform])
    mainChannelName = (finalChannel !== undefined) ? finalChannel.name : null
  }

  // const mainChannelName = (!dbMainChannelError && mainChannel) ? mainChannel.name : null
  if (!mainChannel || mainChannel.length === 0)
    cloudlog({ requestId: c.get('requestId'), message: 'Cannot find main channel' })

  if (mainChannelName && mainChannelName === channel) {
    // Write operation - use the PG client created by the route handler

    const success = await deleteChannelSelfOverrideForDevice(c, app_id, device_id, pgDb)
    if (!success) {
      return simpleError200(c, 'override_not_allowed', `Cannot remove channel override`)
    }

    cloudlog({ requestId: c.get('requestId'), message: 'main channel set, removing override' })
    await sendStatsAndDevice(c, device, [{ action: 'setChannel' }])
    notifyLegacyChannelShutdown(c, pgDb, {
      orgId: validatedAppOwner.owner_org,
      appId: app_id,
      channel,
      pluginVersion: body.plugin_version,
      source: 'channel_self_set',
    })
    return c.json(BRES)
  }
  // if dataChannelOverride is same from dataChannel and exist then do nothing
  if (dataChannelOverride?.channel_id.id === dataChannel.id) {
    // already set
    cloudlog({ requestId: c.get('requestId'), message: 'channel already set' })
    notifyLegacyChannelShutdown(c, pgDb, {
      orgId: validatedAppOwner.owner_org,
      appId: app_id,
      channel,
      pluginVersion: body.plugin_version,
      source: 'channel_self_set',
    })
    return c.json(BRES)
  }

  cloudlog({ requestId: c.get('requestId'), message: 'setting channel' })

  // Write operations - use the PG client created by the route handler

  if (dataChannelOverride) {
    const success = await deleteChannelSelfOverrideForDevice(c, app_id, device_id, pgDb)
    if (!success) {
      return simpleError200(c, 'override_not_allowed', `Cannot remove channel override`)
    }
  }
  const success = await upsertChannelSelfOverrideForDevice(c, app_id, device_id, dataChannel, pgDb)
  if (!success) {
    return simpleError200(c, 'override_not_allowed', `Cannot do channel override`)
  }

  await sendStatsAndDevice(c, device, [{ action: 'setChannel' }])
  notifyLegacyChannelShutdown(c, pgDb, {
    orgId: validatedAppOwner.owner_org,
    appId: app_id,
    channel,
    pluginVersion: body.plugin_version,
    source: 'channel_self_set',
  })
  return c.json(BRES)
}

async function put(c: Context, pgDb: ReturnType<typeof getPgExecutor>, body: DeviceLink, cachedAppStatus: AppStatusResult, edgeCache = false): Promise<Response> {
  const { app_id, defaultChannel, device_id } = body
  cloudlog({ requestId: c.get('requestId'), message: 'put channel self body', app_id, device_id, channel: body.channel, defaultChannel })

  const requestContext = await prepareChannelSelfDeviceRequest(c, pgDb, body, 'PUT', cachedAppStatus, edgeCache)
  if ('response' in requestContext) {
    return requestContext.response
  }
  const { appOwner, device } = requestContext

  const isNewVersion = isChannelSelfLocalChannelStorageVersion(c, body, 'PUT')

  // For vX.34.0+: Use channel from request body (plugin sends its local channelOverride)
  if (isNewVersion) {
    cloudlog({ requestId: c.get('requestId'), message: 'Plugin vX.34.0+ detected in getChannel, using channel from request body' })
    const channelOverride = body.channel
    // The answer echoes the body: the snippet may build it (snippetEdgeAnswer.ts, v8 fill).
    await setSnippetChannelSelfFill(c, app_id, {
      planValidUntil: planValidUntilMs(appOwner),
    })

    if (channelOverride) {
      // Return the channel they sent (it's stored locally)
      await sendStatsAndDevice(c, device, [{ action: 'getChannel' }])
      return c.json({
        channel: channelOverride,
        status: 'override',
        allowSet: true, // Already validated when they set it
      })
    }
    else {
      // No override, use defaultChannel logic
      const channelName = defaultChannel || 'production' // Fallback to production if no defaultChannel
      await sendStatsAndDevice(c, device, [{ action: 'getChannel' }])
      return c.json({
        channel: channelName,
        status: 'default',
      })
    }
  }

  // Old behavior (< v7.34.0): query server-side override storage.
  // Read operations can use v2 flag
  const dataChannel = await getChannelsPg(c, app_id, defaultChannel ? { defaultChannel } : { public: true }, pgDb as ReturnType<typeof getPgExecutor>)

  const dataChannelOverride = await getChannelSelfOverrideForDevice(c, app_id, device_id, pgDb)
  if (dataChannelOverride?.channel_id) {
    if (dataChannelOverride.is_device_self_set !== false && dataChannelOverride.channel_id.allow_device_self_set) {
      const reminderInput = {
        orgId: appOwner.owner_org,
        appId: app_id,
        channel: dataChannelOverride.channel_id.name,
        pluginVersion: body.plugin_version,
        source: 'channel_self_get' as const,
      }
      if (isChannelSelfStoreEnabled(c)) {
        notifyLegacyChannelShutdownForPassiveOverride(c, pgDb, reminderInput, {
          deviceId: device_id,
          channelId: dataChannelOverride.channel_id.id,
          isDeviceSelfSet: dataChannelOverride.is_device_self_set,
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
        })
      }
      else {
        notifyLegacyChannelShutdown(c, pgDb, reminderInput)
      }
    }
    await sendStatsAndDevice(c, device, [{ action: 'getChannel' }])
    return c.json({
      channel: dataChannelOverride.channel_id.name,
      status: 'override',
      allowSet: dataChannelOverride.channel_id.allow_device_self_set,
    })
  }
  if (!dataChannel || dataChannel.length === 0) {
    return simpleError200(c, 'channel_not_found', 'Cannot find channel')
  }

  if (!isDevicePlatform(body.platform)) {
    return simpleError200(c, 'invalid_platform', 'Invalid device platform', { platform: body.platform })
  }

  const platform = body.platform
  const finalChannel = defaultChannel
    ? dataChannel.find((channel: { name: string }) => channel.name === defaultChannel)
    : dataChannel.find((channel: { ios: boolean, android: boolean, electron: boolean }) => channel[platform])

  if (!finalChannel) {
    return simpleError200(c, 'channel_not_found', 'Cannot find channel')
  }
  await sendStatsAndDevice(c, device, [{ action: 'getChannel' }])
  return c.json({
    channel: finalChannel.name,
    status: 'default',
  })
}

/**
 * Stats of a PUT /channel_self the Cloudflare Snippet answered without a
 * worker (v8 fill), replayed from Logpush: the `getChannel` stat and device
 * row the worker writes for a plugin x.34.0+ answer. The decision was made by
 * the snippet and is not recomputed; the owner comes from the owner cache.
 */
export async function recordSnippetChannelSelf(c: Context, body: DeviceLink) {
  await enforceServingPolicy(c, body.app_id)
  const pluginState = await startPluginStateRequest(c, body.app_id, body.device_id ?? '')
  const stateDatabase = pluginState ? createPluginStateDatabase(c, pluginState) : null
  const lazyClient = stateDatabase ? stateDatabase.lazy : createLazyPgClient(c, true)
  try {
    const owner = stateDatabase
      ? { value: await getAppOwnerPostgres(c, body.app_id, stateDatabase.pgSession, PLAN_MAU_ACTIONS, REPLAY_OWNER_PG_OPTIONS), lookupFailed: false }
      : await getAppOwnerWithEdgeCache(c, body.app_id, getPgExecutor(lazyClient.client, { logger: false }), PLAN_MAU_ACTIONS, REPLAY_OWNER_PG_OPTIONS)
    // Deleted or no longer a cloud app: nothing to attribute the answer to.
    if (!owner.value) {
      if (owner.lookupFailed)
        throw new Error('snippet edge replay owner lookup failed')
      return c.json(BRES)
    }
    c.set('deviceDataCollection', parseDeviceDataCollection(owner.value.device_data_collection))
    await sendStatsAndDevice(c, makeDevice(body, owner.value.allow_device_custom_id), [{ action: 'getChannel' }])
    return c.json(BRES)
  }
  finally {
    await lazyClient.close()
  }
}

async function deleteOverride(c: Context, pgDb: ReturnType<typeof getPgExecutor>, body: DeviceLink, cachedAppStatus: AppStatusResult, edgeCache = false): Promise<Response> {
  const {
    app_id,
    device_id,
    version_build,
  } = body
  cloudlog({ requestId: c.get('requestId'), message: 'delete channel self body', app_id, device_id, version_build })

  const requestContext = await prepareChannelSelfDeviceRequest(c, pgDb, body, 'DELETE', cachedAppStatus, edgeCache)
  if ('response' in requestContext) {
    return requestContext.response
  }
  const { appOwner: validatedAppOwner, device } = requestContext

  const isNewVersion = isChannelSelfLocalChannelStorageVersion(c, body, 'DELETE')

  // For vX.34.0+: do not read or write server-side channel_self storage.
  const dataChannelOverride = isNewVersion ? null : await getChannelSelfOverrideForDevice(c, app_id, device_id, pgDb)

  if (isNewVersion) {
    await sendStatsAndDevice(c, device, [{ action: 'setChannel' }])
    return c.json(BRES)
  }

  // Old behavior (< v7.34.0): Validate and delete the server-side override.

  if (!dataChannelOverride?.channel_id) {
    return simpleError200(c, 'cannot_override', 'Cannot change device override current channel don\'t allow it')
  }

  if (!dataChannelOverride.channel_id.allow_device_self_set) {
    // Send weekly notification to org about self-assignment rejection
    backgroundTask(c, sendNotifToOrgMembersCached(
      c,
      'device:channel_self_set_rejected',
      'channel_self_rejected',
      {
        channel_name: dataChannelOverride.channel_id.name,
        app_id,
      },
      validatedAppOwner.owner_org,
      `${app_id}`,
      '0 0 * * 0', // Weekly on Sunday at midnight
      pgDb,
    ))
    return simpleError200(c, 'cannot_override', 'Cannot change device override current channel don\'t allow it')
  }

  // Write operation - use the PG client created by the route handler

  const success = await deleteChannelSelfOverrideForDevice(c, app_id, device_id, pgDb)
  if (!success) {
    return simpleError200(c, 'override_not_allowed', `Cannot delete channel override`)
  }

  notifyLegacyChannelShutdown(c, pgDb, {
    orgId: validatedAppOwner.owner_org,
    appId: app_id,
    channel: dataChannelOverride.channel_id.name,
    pluginVersion: body.plugin_version,
    source: 'channel_self_delete',
  })

  try {
    await sendStatsAndDevice(c, device, [{ action: 'setChannel' }])
  }
  catch (error) {
    // Override already deleted — keep BRES so clients do not retry into override_not_allowed.
    cloudlog({ requestId: c.get('requestId'), message: 'setChannel stats failed after override delete', error })
  }
  return c.json(BRES)
}

/**
 * Owner read for the channel list. Every failure is rethrown: null means "app
 * missing" and answers a publicly cached on_premise_app 429, so a failed read
 * must surface as a retryable 503 instead.
 */
async function getListAppOwnerPg(c: Context, appId: string, pgDb: ReturnType<typeof getPgExecutor>) {
  try {
    return await queryAppOwnerPostgres(c, appId, pgDb, PLAN_MAU_ACTIONS)
  }
  catch (e: unknown) {
    logPgError(c, 'getListAppOwnerPg', e)
    throw e
  }
}

async function listCompatibleChannels(c: Context, pgDb: ReturnType<typeof getPgExecutor>, body: DeviceLink, cachedAppStatus: AppStatusResult, edgeCache = false): Promise<Response> {
  const { app_id, platform, is_emulator, is_prod } = body
  c.set('deviceDataCollection', parseDeviceDataCollection(cachedAppStatus.device_data_collection))
  const cachedLimit = await assertChannelSelfCachedStatus(c, cachedAppStatus, app_id, makeDevice(body, cachedAppStatus.allow_device_custom_id), 'list')
  if (cachedLimit) {
    return cachedLimit
  }

  // One owner read answers both the existence check and the owner lookup: the
  // owner row already carries owner_org and plan_valid, so a separate
  // apps-by-id read would fetch the same row (and run the plan check) twice.
  const appOwner = edgeCache
    ? (await getAppOwnerWithEdgeCache(c, app_id, pgDb, PLAN_MAU_ACTIONS)).value
    : await getListAppOwnerPg(c, app_id, pgDb as ReturnType<typeof getPgExecutor>)

  if (!appOwner) {
    // App doesn't exist in database - normalize response to avoid oracle
    return onPremiseAppResponse(c)
  }
  const device = makeDevice(body, appOwner?.allow_device_custom_id)
  c.set('deviceDataCollection', parseDeviceDataCollection(appOwner?.device_data_collection ?? cachedAppStatus.device_data_collection))
  const blockProviderInfraRequests = appOwner?.block_provider_infra_requests ?? cachedAppStatus.block_provider_infra_requests

  const ownerRes = await assertChannelSelfAppOwnerPlanValid(c, pgDb, appOwner, app_id, device, 'GET', blockProviderInfraRequests, undefined, cachedAppStatus)
  if ('response' in ownerRes) {
    return ownerRes.response
  }

  // Channels compatible with platform/device/build AND (public OR allow_device_self_set)
  const channels = edgeCache
    ? await getCompatibleChannelsWithEdgeCache(c, app_id, platform as 'ios' | 'android' | 'electron', is_emulator!, is_prod!, pgDb)
    : await getCompatibleChannelsPg(c, app_id, platform as 'ios' | 'android' | 'electron', is_emulator!, is_prod!, pgDb as ReturnType<typeof getPgExecutor>)

  if (!channels || channels.length === 0) {
    return c.json([])
  }

  const compatibleChannels = channels.map((channel: { id: number, name: string, public: boolean, allow_device_self_set: boolean }) => ({
    id: channel.id,
    name: channel.name,
    public: channel.public,
    allow_self_set: channel.allow_device_self_set,
  }))

  cloudlog({ requestId: c.get('requestId'), message: 'Found compatible channels', count: compatibleChannels.length })

  return c.json(compatibleChannels)
}

async function parseChannelSelfPluginRequest(
  c: Context,
  body: DeviceLink,
  logMessage: string,
  schema: StandardSchema<DeviceLink>,
  requireDevice = true,
): Promise<{ response: Response } | { body: DeviceLink, bodyParsed: DeviceLink }> {
  // Curated fields only — full body serialization was a top CPU cost on HAR inspect.
  cloudlog({
    requestId: c.get('requestId'),
    message: logMessage,
    app_id: body.app_id,
    device_id: body.device_id,
    channel: body.channel,
    version_name: body.version_name,
    plugin_version: body.plugin_version,
  })

  if (isLimited(c, body.app_id)) {
    // Pass curated metadata only — see simpleRateLimit contract in hono.ts.
    // Reflecting the raw `body` would echo the client's full DeviceLink
    // payload back inside the 429 response's `moreInfo`.
    return { response: simpleRateLimit({ app_id: body.app_id, device_id: body.device_id }) }
  }

  const bodyParsed = parsePluginBody<DeviceLink>(c, body, schema, requireDevice)

  await enforceServingPolicy(c, bodyParsed.app_id)

  return { body, bodyParsed }
}

async function runChannelSelfWithPgClient(
  c: Context,
  pgClient: PluginPgClient,
  run: (pgDb: ReturnType<typeof getPgExecutor>) => Promise<Response>,
  record: () => Promise<void>,
) {
  await setReplicationLagHeader(c, pgClient)

  try {
    return await run(getPgExecutor(pgClient as any, { logger: false }))
  }
  finally {
    await closeClient(c, pgClient)
    // Do not block the response on rate-limit Cache writes (P999 wall time).
    await backgroundTask(c, record())
  }
}

/**
 * Read-replica /channel_self with the edge cache on (same UPDATES_EDGE_CACHE
 * gate and device sampling as /updates): the client connects on its first
 * query only, so a request answered from cached app-level reads opens no
 * database connection. `X-Updates-Cache` reports hit (zero queries) or miss.
 */
async function runChannelSelfWithLazyPgClient(
  c: Context,
  run: (pgDb: ReturnType<typeof getPgExecutor>) => Promise<Response>,
  record: () => Promise<void>,
) {
  const lazyClient = createLazyPgClient(c, true)
  let closeInBackground = false
  try {
    // Pick the replica now (no connection) so the lag lookup uses its cache key.
    try {
      getDatabaseURL(c, true)
    }
    catch {
      // No usable replica: the first query reports it.
    }
    // Memory-only lag header: a cache hit must not trigger a background probe.
    await setReplicationLagHeader(c, lazyClient.client, { probeOnMiss: false })
    const response = await run(getPgExecutor(lazyClient.client, { logger: false }))
    const dbQueries = getLazyPgQueryCount(c)
    if (lazyClient.isConnected()) {
      // Probe lag only on requests that already use the database, then close.
      closeInBackground = true
      await backgroundTask(c, refreshReplicationLag(c, lazyClient.client).finally(() => lazyClient.close()))
    }
    try {
      response.headers.set('X-Updates-Cache', dbQueries === 0 ? 'hit' : 'miss')
    }
    catch {
      // Immutable response headers: observability only.
    }
    return response
  }
  finally {
    if (!closeInBackground)
      await lazyClient.close()
    // Do not block the response on rate-limit Cache writes (P999 wall time).
    await backgroundTask(c, record())
  }
}

/**
 * /channel_self answered from the KV plugin state (pluginState.ts): the same
 * handler with every query answered by the session. Null when a key it needs
 * is not synced yet (the caller then uses the database and records the
 * request itself).
 */
async function runChannelSelfWithPluginState(
  c: Context,
  pluginState: NonNullable<Awaited<ReturnType<typeof startPluginStateRequest>>>,
  run: (pgDb: ReturnType<typeof getPgExecutor>) => Promise<Response>,
  record: () => Promise<void>,
) {
  const { pgSession, lazy } = createPluginStateDatabase(c, pluginState)
  let fallback = false
  try {
    const response = await run(pgSession)
    markPluginStateResponse(response, lazy.isConnected() ? 'kv-escaped' : 'kv')
    return response
  }
  catch (error) {
    if (!isPluginStateMiss(error))
      throw error
    fallback = true
    abandonPluginStateRequest(c)
    return null
  }
  finally {
    await lazy.close()
    // Do not block the response on rate-limit Cache writes (P999 wall time).
    if (!fallback)
      await backgroundTask(c, record())
  }
}

async function runChannelSelfDeviceOperation(
  c: Context,
  bodyParsed: DeviceLink,
  operation: ChannelSelfDeviceOperation,
  operationLabel: string,
  run: (pgDb: ReturnType<typeof getPgExecutor>, appStatus: AppStatusResult, edgeCache: boolean) => Promise<Response>,
  channel?: string,
) {
  // Old KV-backed requests and new local-storage requests can use the read replica.
  const canUseReadReplica = isChannelSelfStoreEnabled(c) || isChannelSelfLocalChannelStorageVersion(c, bodyParsed, operationLabel)
  const [ipRateLimitStatus, rateLimitStatus, pluginState] = await Promise.all([
    checkChannelSelfIPRateLimit(c, bodyParsed.app_id, 'Channel self IP rate limited'),
    isChannelSelfRateLimited(c, bodyParsed.app_id, bodyParsed.device_id, operation, channel),
    canUseReadReplica ? startPluginStateRequest(c, bodyParsed.app_id, bodyParsed.device_id) : Promise.resolve(null),
  ])

  if (ipRateLimitStatus.limited) {
    c.header('X-Plugin-State', undefined)
    return simpleRateLimit({ reason: 'ip_rate_limit_exceeded', app_id: bodyParsed.app_id, ...buildRateLimitInfo(ipRateLimitStatus.resetAt) })
  }
  if (rateLimitStatus.limited) {
    c.header('X-Plugin-State', undefined)
    cloudlog({ requestId: c.get('requestId'), message: `Channel self ${operation} rate limited`, app_id: bodyParsed.app_id, device_id: bodyParsed.device_id, channel })
    return simpleRateLimit({ app_id: bodyParsed.app_id, device_id: bodyParsed.device_id, ...buildRateLimitInfo(rateLimitStatus.resetAt) })
  }

  const record = async () => {
    await Promise.all([
      recordChannelSelfRequestSafely(c, bodyParsed.app_id, bodyParsed.device_id, operation, channel, rateLimitStatus.prefetchedOpCounter),
      recordChannelSelfIPRateLimitSafely(c, bodyParsed.app_id, ipRateLimitStatus),
    ])
  }

  if (!canUseReadReplica && shouldSkipChannelSelfPostgresFallback(c)) {
    await record()
    logSkippedSupabaseWrite(c, 'channel_self channel_devices fallback')
    return simpleError200(c, 'channel_self_server_storage_unavailable', 'Server channel_self storage unavailable')
  }

  // The KV plugin state and the edge cache only serve read-replica requests; the primary fallback is unchanged.
  if (pluginState) {
    const stateResponse = await runChannelSelfWithPluginState(c, pluginState, pgDb => run(pgDb, defaultAppStatusMiss(), false), record)
    if (stateResponse)
      return stateResponse
  }

  const appStatus = await getAppStatus(c, bodyParsed.app_id)
  if (canUseReadReplica && shouldUseUpdatesEdgeCache(c, bodyParsed.app_id, bodyParsed.device_id))
    return await runChannelSelfWithLazyPgClient(c, pgDb => run(pgDb, appStatus, true), record)

  const pgClient = await getPgClient(c, canUseReadReplica)

  return await runChannelSelfWithPgClient(
    c,
    pgClient,
    pgDb => run(pgDb, appStatus, false),
    record,
  )
}

// Plugin endpoints are intentionally public device endpoints: their responses are
// considered public data, so we do not require Capgo JWT/API-key auth or add
// checks beyond Supabase/platform protections. Endpoint-specific validation, plan
// checks, and rate limits still apply.
export const app = new Hono<MiddlewareKeyVariables>()

app.post('/', async (c) => {
  const body = await parseBody<DeviceLink>(c)
  const parsed = await parseChannelSelfPluginRequest(c, body, 'post body', channelSelfRequestSchema)
  if ('response' in parsed) {
    return parsed.response
  }
  const { bodyParsed } = parsed
  if (!bodyParsed.channel) {
    const ipLimit = await assertChannelSelfIPRateLimit(c, bodyParsed.app_id)
    if (ipLimit) {
      return ipLimit
    }
    return simpleError200(c, 'missing_channel', 'Cannot find channel in body')
  }

  // Rate limit: max 10 set per second per device+app, and same set max once per 1 second
  return await runChannelSelfDeviceOperation(
    c,
    bodyParsed,
    'set',
    'POST',
    (pgDb, appStatus, edgeCache) => post(c, pgDb, bodyParsed, appStatus, edgeCache),
    bodyParsed.channel,
  )
})

app.put('/', async (c) => {
  // TODO: Used as get, should be refactor with query param instead
  const body = await parseBody<DeviceLink>(c)
  if (getSnippetEdgeReplay(c)?.endpoint === 'channel_self')
    return recordSnippetChannelSelf(c, parsePluginBody<DeviceLink>(c, body, channelSelfRequestSchema))
  const parsed = await parseChannelSelfPluginRequest(c, body, 'put body', channelSelfRequestSchema)
  if ('response' in parsed) {
    return parsed.response
  }
  const { bodyParsed } = parsed

  // Rate limit: max 10 get per second per device+app
  return await runChannelSelfDeviceOperation(
    c,
    bodyParsed,
    'get',
    'PUT',
    (pgDb, appStatus, edgeCache) => put(c, pgDb, bodyParsed, appStatus, edgeCache),
  )
})

app.delete('/', async (c) => {
  const body = convertQueryToBody(c.req.query())
  const parsed = await parseChannelSelfPluginRequest(c, body, 'delete body', channelSelfRequestSchema)
  if ('response' in parsed) {
    return parsed.response
  }
  const { bodyParsed } = parsed

  // Rate limit: max 10 delete per second per device+app
  return await runChannelSelfDeviceOperation(
    c,
    bodyParsed,
    'delete',
    'DELETE',
    (pgDb, appStatus, edgeCache) => deleteOverride(c, pgDb, bodyParsed, appStatus, edgeCache),
  )
})

app.get('/', async (c) => {
  const body = convertQueryToBody(c.req.query())
  const parsed = await parseChannelSelfPluginRequest(c, body, 'list compatible channels', channelSelfGetRequestSchema as StandardSchema<DeviceLink>, false)
  if ('response' in parsed) {
    return parsed.response
  }
  const { body: bodyRaw, bodyParsed } = parsed

  const [ipRateLimitStatus, rateLimitStatus, pluginState] = await Promise.all([
    checkChannelSelfIPRateLimit(c, bodyParsed.app_id, 'Channel self IP rate limited'),
    bodyRaw.device_id
      ? isChannelSelfRateLimited(c, bodyParsed.app_id, bodyRaw.device_id, 'list')
      : Promise.resolve(null),
    startPluginStateRequest(c, bodyParsed.app_id, bodyRaw.device_id ?? ''),
  ])

  if (ipRateLimitStatus.limited) {
    c.header('X-Plugin-State', undefined)
    return simpleRateLimit({ reason: 'ip_rate_limit_exceeded', app_id: bodyParsed.app_id, ...buildRateLimitInfo(ipRateLimitStatus.resetAt) })
  }

  // Rate limit: max 10 list per second per device+app (if device_id is provided)
  if (rateLimitStatus?.limited) {
    c.header('X-Plugin-State', undefined)
    cloudlog({ requestId: c.get('requestId'), message: 'Channel self list rate limited', app_id: bodyParsed.app_id, device_id: bodyRaw.device_id })
    return simpleRateLimit({ app_id: bodyParsed.app_id, device_id: bodyRaw.device_id, ...buildRateLimitInfo(rateLimitStatus.resetAt) })
  }

  const record = async () => {
    // Record the request for rate limiting (all requests to prevent abuse, if device_id is provided)
    if (bodyRaw.device_id) {
      await Promise.all([
        recordChannelSelfRequestSafely(c, bodyParsed.app_id, bodyRaw.device_id, 'list', undefined, rateLimitStatus?.prefetchedOpCounter),
        recordChannelSelfIPRateLimitSafely(c, bodyParsed.app_id, ipRateLimitStatus),
      ])
    }
    else {
      await recordChannelSelfIPRateLimitSafely(c, bodyParsed.app_id, ipRateLimitStatus)
    }
  }

  if (pluginState) {
    const stateResponse = await runChannelSelfWithPluginState(c, pluginState, pgDb => listCompatibleChannels(c, pgDb, bodyParsed, defaultAppStatusMiss()), record)
    if (stateResponse)
      return stateResponse
  }

  const appStatus = await getAppStatus(c, bodyParsed.app_id)

  // Without a device id there is no per-device bucket: keep the live path.
  if (bodyRaw.device_id && shouldUseUpdatesEdgeCache(c, bodyParsed.app_id, bodyRaw.device_id))
    return await runChannelSelfWithLazyPgClient(c, pgDb => listCompatibleChannels(c, pgDb, bodyParsed, appStatus, true), record)

  const pgClient = await getPgClient(c, true)

  return await runChannelSelfWithPgClient(
    c,
    pgClient,
    pgDb => listCompatibleChannels(c, pgDb, bodyParsed, appStatus),
    record,
  )
})
