import { enforceServingPolicy } from '../utils/servingPolicy.ts'
import type { Context } from 'hono'
import type { MiddlewareKeyVariables } from '../utils/hono.ts'
import type { Database } from '../utils/supabase.types.ts'
import type { AppStats, StatsActions } from '../utils/types.ts'
import { greaterOrEqual, parse, tryParse } from '@std/semver'
import { Hono } from 'hono/tiny'
import { getAppStatus, setAppStatus } from '../utils/appStatus.ts'
import { mauPlatformForCollection, mauVersionBuildForCollection, parseDeviceDataCollection } from '../utils/deviceDataCollection.ts'
import { BRES, simpleError, simpleError200, simpleRateLimit } from '../utils/hono.ts'
import { invalidIpInfo } from '../utils/invalids_ip.ts'
import { cloudlog } from '../utils/logging.ts'
import { sendNotifOrgCached } from '../utils/notifications.ts'
import { closeClient, createLazyPgClient, getAppOwnerPostgres, getDrizzleClient, getEffectiveDeviceChannelNamePostgres, getLazyPgQueryCount, getPgClient, getReadReplicaBinding, lookupAppVersionPostgres, queryAppOwnerPostgres } from '../utils/pg.ts'
import { makeDevice, parsePluginBody } from '../utils/plugin_parser.ts'
import { createStatsMau, createStatsVersion, onPremStats, sendStatsAndDevice } from '../utils/plugin_stats.ts'
import { statsRequestSchema } from '../utils/plugin_validation.ts'
import { countsAsBundleFailure } from '../utils/legacyDownloadFail.ts'
import { getAppOwnerWithEdgeCache, lookupAppVersionWithEdgeCache } from '../utils/pluginEdgeCacheReads.ts'
import { abandonPluginStateRequest, createPluginStateDatabase, isPluginStateMiss, PluginStateMiss, markPluginStateResponse, startPluginStateRequest } from '../utils/pluginState.ts'
import { MAX_PLUGIN_STATE_DOCUMENTS } from '../utils/pluginStateReadBudget.ts'
import { getClientIP } from '../utils/rate_limit.ts'
import { getOnPremiseRetryAfterSeconds, onPremiseAppResponse } from '../utils/rateLimitInfo.ts'
import { getSnippetEdgeAnswerBps, getSnippetEdgeReplay, setSnippetStatsFill } from '../utils/snippetEdgeAnswer.ts'
import { isUpdatesEdgeCacheEnabled, planValidUntilMs, shouldUseUpdatesEdgeCache } from '../utils/updatesEdgeCache.ts'
import { backgroundTask, INVALID_STRING_APP_ID, isInternalVersionName, isLimited, MISSING_STRING_APP_ID, reverseDomainRegex } from '../utils/utils.ts'
import { isRunningVersionAction } from './stats_actions.ts'

const PLAN_ERROR = 'Cannot send stats, upgrade plan to continue to update'
const DOWNLOAD_FAIL_FIXED_PLUGIN_VERSION = parse('7.17.0')
const DOWNLOAD_FAIL_FIXED_PLUGIN_VERSION_V6 = parse('6.14.25')
/**
 * Largest /stats batch accepted. The updater plugins send at most 200 queued
 * events per flush (MAX_PENDING_STATS); the headroom covers older plugins.
 * Without a cap one request (one rate-limit hit) could hold a database
 * connection for as long as its batch is long.
 */
export const MAX_STATS_BATCH_SIZE = 500

type AppStatusResult = Awaited<ReturnType<typeof getAppStatus>>
type OwnerLookup = Awaited<ReturnType<typeof getAppOwnerWithEdgeCache>>
type AppOwner = Awaited<ReturnType<typeof getAppOwnerPostgres>>
type AppVersionLookup = Awaited<ReturnType<typeof lookupAppVersionPostgres>>
type EffectiveChannel = Awaited<ReturnType<typeof getEffectiveDeviceChannelNamePostgres>>

/**
 * Reads shared by the events of one processStatsEvents run, so a batch costs
 * one owner read, one read per distinct bundle and one channel read per
 * distinct device instead of about three reads per event. Scoped to one run
 * (one database client): a plugin-state miss reruns the batch on Postgres
 * with fresh reads. A failed read is never kept, so the next event retries it.
 */
interface StatsBatchReads {
  owners: Map<string, Promise<AppOwner>>
  versions: Map<string, Promise<AppVersionLookup>>
  channels: Map<string, Promise<EffectiveChannel>>
}

function createStatsBatchReads(): StatsBatchReads {
  return { owners: new Map(), versions: new Map(), channels: new Map() }
}

function memoizeRead<T>(cache: Map<string, Promise<T>>, key: string, read: () => Promise<T>, keep: (value: T) => boolean = () => true): Promise<T> {
  const cached = cache.get(key)
  if (cached)
    return cached
  const pending = read()
  cache.set(key, pending)
  const evict = () => {
    if (cache.get(key) === pending)
      cache.delete(key)
  }
  pending.then(value => keep(value) || evict(), evict)
  return pending
}

const ownerLookups = new WeakMap<Request, Map<string, Promise<OwnerLookup>>>()

/** Uncached owner read that reports a failure instead of reading as a missing (on-prem) app. */
async function queryOwnerLookup(c: Context, appId: string, drizzleClient: ReturnType<typeof getDrizzleClient>, planActions: Array<'mau'>): Promise<OwnerLookup> {
  try {
    return { value: await queryAppOwnerPostgres(c, appId, drizzleClient, planActions), hit: false }
  }
  catch (error) {
    cloudlog({ requestId: c.get('requestId'), message: 'stats replay owner lookup failed', app_id: appId, error })
    return { value: null, hit: false, lookupFailed: true }
  }
}

/**
 * One owner lookup per request and app: a batch reuses its first event's
 * lookup, so a lookup failure answers before any event of it is written (a
 * replay retries the whole batch).
 */
function getRequestOwnerLookup(c: Context, appId: string, drizzleClient: ReturnType<typeof getDrizzleClient>, planActions: Array<'mau'>, edgeCache: boolean) {
  let lookups = ownerLookups.get(c.req.raw)
  if (!lookups) {
    lookups = new Map()
    ownerLookups.set(c.req.raw, lookups)
  }
  let lookup = lookups.get(appId)
  if (!lookup) {
    lookup = edgeCache
      ? getAppOwnerWithEdgeCache(c, appId, drizzleClient, planActions)
      : queryOwnerLookup(c, appId, drizzleClient, planActions)
    // The edge read rethrows connection errors; a batch would catch them per
    // event and answer 200, which a replay never retries.
    if (getSnippetEdgeReplay(c)) {
      lookup = lookup.catch((error: unknown) => {
        cloudlog({ requestId: c.get('requestId'), message: 'stats replay owner lookup failed', app_id: appId, error })
        return { value: null, hit: false, lookupFailed: true }
      })
    }
    lookups.set(appId, lookup)
  }
  return lookup
}

async function blockProviderInfrastructure(c: Context, shouldBlockProviderInfrastructure = true) {
  // Replays too: the snippet answers /stats of apps it learned nothing about,
  // so it cannot leave every provider network to the worker. The replay
  // request carries the device IP from Logpush.
  if (!shouldBlockProviderInfrastructure)
    return null

  const requestIp = getClientIP(c)
  if (requestIp === 'unknown')
    return null

  const providerInfo = await invalidIpInfo(requestIp, c)
  if (!providerInfo.blocked)
    return null

  cloudlog({
    requestId: c.get('requestId'),
    message: 'Blocking /stats request from provider infrastructure IP',
    ip: requestIp,
    provider: providerInfo.provider,
  })
  return c.json({ error: 'provider_infrastructure_request_blocked', message: 'Provider infrastructure requests are blocked' }, 429)
}

export interface BatchStatsResult {
  status: 'ok' | 'error'
  error?: string
  message?: string
  index?: number
  moreInfo?: Record<string, unknown>
}

interface SnippetStatsFillInput {
  blockProviderInfraRequests: boolean
  planValidUntil: number | null
}

/** A batch fill holds for its strictest event; one event without a fill blocks it. */
function mergeSnippetStatsFill(current: SnippetStatsFillInput | null, next: SnippetStatsFillInput | undefined): SnippetStatsFillInput | null {
  if (!current || !next)
    return null
  const until = [current.planValidUntil, next.planValidUntil].filter((value): value is number => value !== null)
  return {
    blockProviderInfraRequests: current.blockProviderInfraRequests || next.blockProviderInfraRequests,
    planValidUntil: until.length > 0 ? Math.min(...until) : null,
  }
}

interface PostResult {
  success: boolean
  response?: Response
  error?: string
  message?: string
  isOnprem?: boolean
  moreInfo?: Record<string, unknown>
  /** Cloud app with a valid plan: what the snippet fill of its /stats needs. */
  snippetFill?: SnippetStatsFillInput
}

function normalizeStatsChannelName(channelName: string | null | undefined): string | null {
  const trimmed = channelName?.trim()
  return trimmed || null
}

function shouldRecordStatsAction(action: string, pluginVersion: string) {
  if (action !== 'download_fail')
    return true

  // Older updater plugins reported download_fail when there was no update to download.
  if (typeof pluginVersion !== 'string')
    return false

  const parsedPluginVersion = tryParse(pluginVersion)
  if (!parsedPluginVersion)
    return false

  return greaterOrEqual(parsedPluginVersion, DOWNLOAD_FAIL_FIXED_PLUGIN_VERSION)
    || (pluginVersion.startsWith('6.') && greaterOrEqual(parsedPluginVersion, DOWNLOAD_FAIL_FIXED_PLUGIN_VERSION_V6))
}

async function post(c: Context, drizzleClient: ReturnType<typeof getDrizzleClient>, body: AppStats, appStatus: AppStatusResult | undefined, edgeCache: boolean, reads: StatsBatchReads): Promise<PostResult> {
  const { app_id, action, version_name, old_version_name, plugin_version, metadata } = body

  // Bandwidth is unlimited on every plan, so only MAU limits /stats.
  const planActions: Array<'mau'> = ['mau']
  const cachedAppStatus = appStatus ?? await getAppStatus(c, app_id)
  const cachedStatus = cachedAppStatus.status
  if (cachedStatus === 'onprem') {
    const device = makeDevice(body, cachedAppStatus.allow_device_custom_id)
    c.set('deviceDataCollection', parseDeviceDataCollection(cachedAppStatus.device_data_collection))
    await onPremStats(c, app_id, action, device, metadata)
    return { success: true, isOnprem: true }
  }

  if (cachedStatus === 'cancelled') {
    const allowDeviceCustomId = cachedAppStatus.allow_device_custom_id
    const device = makeDevice(body, allowDeviceCustomId)
    const statsActions: StatsActions[] = [{ action: 'needPlanUpgrade' }]
    // Keep behavior backward compatible (default allow=true), but allow owners to
    // disable custom_id persistence from unauthenticated /stats traffic.
    if (allowDeviceCustomId === false && typeof body.custom_id === 'string' && body.custom_id.trim() !== '') {
      statsActions.push({ action: 'customIdBlocked' })
    }
    c.set('deviceDataCollection', parseDeviceDataCollection(cachedAppStatus.device_data_collection))
    await sendStatsAndDevice(c, device, statsActions)
    return { success: false, error: 'need_plan_upgrade', message: PLAN_ERROR }
  }
  // Same plan actions as /updates, so both endpoints share the cached owner entry.
  // Replays read the owner with failure reporting, with or without the edge cache.
  const ownerLookup = edgeCache || getSnippetEdgeReplay(c) ? await getRequestOwnerLookup(c, app_id, drizzleClient, planActions, edgeCache) : null
  // A failed lookup is not an on-prem app: a replay answers 503 so the queue
  // retries it, instead of dropping the stat and caching 'onprem'.
  if (ownerLookup?.lookupFailed && getSnippetEdgeReplay(c))
    return { success: false, response: c.json({ error: 'upstream_unavailable', message: 'App owner lookup failed' }, 503) }
  const appOwner = ownerLookup
    ? ownerLookup.value
    // Snippet fills must not outlive a trial: they need its end date.
    : await memoizeRead(reads.owners, app_id, () => getAppOwnerPostgres(c, app_id, drizzleClient as ReturnType<typeof getDrizzleClient>, planActions, { includeTrialAt: getSnippetEdgeAnswerBps(c) > 0 }))
  const allowDeviceCustomId = appOwner?.allow_device_custom_id
  const device = makeDevice(body, allowDeviceCustomId)
  const deviceDataCollection = parseDeviceDataCollection(appOwner?.device_data_collection ?? cachedAppStatus.device_data_collection)
  c.set('deviceDataCollection', deviceDataCollection)
  const blockProviderInfraRequests = appOwner?.block_provider_infra_requests ?? cachedAppStatus.block_provider_infra_requests
  const blocked = await blockProviderInfrastructure(c, blockProviderInfraRequests)
  if (blocked)
    return { success: false, response: blocked }

  if (!appOwner) {
    await setAppStatus(c, app_id, 'onprem', true, cachedAppStatus.block_provider_infra_requests, deviceDataCollection)
    await onPremStats(c, app_id, action, device, metadata)
    return { success: true, isOnprem: true }
  }
  if (!appOwner.plan_valid) {
    await setAppStatus(c, app_id, 'cancelled', appOwner.allow_device_custom_id, appOwner.block_provider_infra_requests, deviceDataCollection)
    cloudlog({ requestId: c.get('requestId'), message: 'Cannot update, upgrade plan to continue to update', id: app_id })
    const upgradeActions: StatsActions[] = [{ action: 'needPlanUpgrade' }]
    if (allowDeviceCustomId === false && typeof body.custom_id === 'string' && body.custom_id.trim() !== '') {
      upgradeActions.push({ action: 'customIdBlocked' })
    }
    await sendStatsAndDevice(c, device, upgradeActions, false, deviceDataCollection)
    // Send weekly notification about missing payment (not configurable - payment related)
    backgroundTask(c, sendNotifOrgCached(c, 'org:missing_payment', {
      app_id,
      device_id: body.device_id,
      app_id_url: app_id,
    }, appOwner.owner_org, app_id, '0 0 * * 1', appOwner.orgs.management_email, drizzleClient)) // Weekly on Monday
    return { success: false, error: 'need_plan_upgrade', message: 'Cannot update, upgrade plan to continue to update' }
  }
  await setAppStatus(c, app_id, 'cloud', appOwner.allow_device_custom_id, appOwner.block_provider_infra_requests, deviceDataCollection)
  const statsActions: StatsActions[] = []
  if (allowDeviceCustomId === false && typeof body.custom_id === 'string' && body.custom_id.trim() !== '') {
    statsActions.push({ action: 'customIdBlocked' })
  }
  const shouldRecordAction = shouldRecordStatsAction(action, plugin_version)
  // A download_fail of an older plugin may be a failed update check against the
  // running bundle: it stays in the logs, flagged, but is not a version fail.
  const countsAsVersionFailure = countsAsBundleFailure(action, plugin_version)

  if (!shouldRecordAction) {
    // Legacy plugins can report download_fail for a non-existent target version
    // when there was no update to download, so skip version validation too.
    await backgroundTask(c, createStatsMau(c, device.device_id, app_id, appOwner.owner_org, mauPlatformForCollection(device.platform, deviceDataCollection), mauVersionBuildForCollection(device.version_build, deviceDataCollection)))
    await sendStatsAndDevice(c, device, statsActions, !isRunningVersionAction(action), deviceDataCollection)
    return { success: true, snippetFill: { blockProviderInfraRequests: Boolean(blockProviderInfraRequests), planValidUntil: planValidUntilMs(appOwner) } }
  }

  // Client body.channel is ignored for version_usage; only defaultChannel and
  // server-side overrides (channel_devices / channel_self store) may attribute installs.
  let effectiveStatsChannelPromise: ReturnType<typeof getEffectiveDeviceChannelNamePostgres> | undefined
  const getEffectiveStatsChannel = () => {
    const defaultChannel = normalizeStatsChannelName(device.default_channel)
    const platform = device.platform ?? ''
    effectiveStatsChannelPromise ??= memoizeRead(
      reads.channels,
      JSON.stringify([app_id, device.device_id, defaultChannel, platform]),
      () => getEffectiveDeviceChannelNamePostgres(c, app_id, device.device_id, defaultChannel, platform, appOwner.channel_device_count > 0, drizzleClient as ReturnType<typeof getDrizzleClient>, { edgeCache }),
    )
    return effectiveStatsChannelPromise
  }

  let failureChannel: Awaited<ReturnType<typeof getEffectiveDeviceChannelNamePostgres>> = null
  const getVersionByName = async (versionName: string) => (await memoizeRead(
    reads.versions,
    JSON.stringify([app_id, versionName]),
    () => edgeCache
      ? lookupAppVersionWithEdgeCache(c, app_id, versionName, drizzleClient)
      : lookupAppVersionPostgres(c, app_id, versionName, undefined, drizzleClient as ReturnType<typeof getDrizzleClient>),
    lookup => !lookup.failed,
  )).value

  // Extract version from composite format if present (e.g., "1.2.3:main.js" -> "1.2.3")
  // Composite format is used for file-specific failure stats
  const colonIndex = version_name.indexOf(':')
  const versionOnly = colonIndex > 0 ? version_name.substring(0, colonIndex) : version_name

  // Devices keep running bundles after they are deleted, and builtin is reported as
  // the native version_build (see plugin_parser), which usually has no bundle row.
  // Resolve deleted and live bundles alike, and still record the log, device and MAU
  // when no bundle matches; only version_usage needs a known bundle.
  const appVersion = isInternalVersionName(versionOnly)
    ? null
    : await getVersionByName(versionOnly)
  if (!appVersion) {
    cloudlog({ requestId: c.get('requestId'), message: 'Stats version not found, skipping version usage', app_id, version_name, action })
  }
  else if (action === 'set' && !device.is_emulator && device.is_prod) {
    // Use versionOnly from the request body and resolve channel overrides only when configured.
    await createStatsVersion(c, versionOnly, app_id, 'install', await getEffectiveStatsChannel())
    if (old_version_name) {
      const oldVersion = await getVersionByName(old_version_name)
      if (oldVersion && oldVersion.id !== appVersion.id) {
        await createStatsVersion(c, old_version_name, app_id, 'uninstall', await getEffectiveStatsChannel())
        statsActions.push({ action: 'uninstall', versionName: old_version_name ?? 'unknown' })
      }
    }
  }
  // File-level failures ("1.2.3:main.js") are followed by a bundle-level failure for
  // the same update; count only the latter so one failed update is one version fail.
  else if (action.endsWith('_fail') && shouldRecordAction && colonIndex <= 0 && countsAsVersionFailure) {
    if (!device.is_emulator && device.is_prod) {
      // Keep version_usage fail and install cohorts aligned for rollout auto-pause.
      failureChannel = await getEffectiveStatsChannel()
      await createStatsVersion(c, versionOnly, app_id, 'fail', failureChannel)
      cloudlog({ requestId: c.get('requestId'), message: 'FAIL!' })
      // Daily fail ratio emails are now sent via cron job that checks aggregate stats
      // instead of per-device notifications. See process_daily_fail_ratio_email.
    }
  }
  if (shouldRecordAction) {
    // The failure log carries the same channel as its version_usage fail row so
    // the live release view can break failure reasons down per channel.
    statsActions.push({ action: action as Database['public']['Enums']['stats_action'], metadata, channel: failureChannel, ...(countsAsVersionFailure ? {} : { uncountedFailure: true }) })
  }

  await backgroundTask(c, createStatsMau(c, device.device_id, app_id, appOwner.owner_org, mauPlatformForCollection(device.platform, deviceDataCollection), mauVersionBuildForCollection(device.version_build, deviceDataCollection)))
  await sendStatsAndDevice(c, device, statsActions, !isRunningVersionAction(action), deviceDataCollection)
  return { success: true, snippetFill: { blockProviderInfraRequests: Boolean(blockProviderInfraRequests), planValidUntil: planValidUntilMs(appOwner) } }
}

// Plugin endpoints are intentionally public device endpoints: their responses are
// considered public data, so we do not require Capgo JWT/API-key auth or add
// checks beyond Supabase/platform protections. Endpoint-specific validation, plan
// checks, and rate limits still apply.
export const app = new Hono<MiddlewareKeyVariables>()

async function parseBodyRaw(c: Context): Promise<AppStats | AppStats[]> {
  try {
    const body = await c.req.json<AppStats | AppStats[]>()
    // Normalize device_id to lowercase for both single and array
    // Guard against non-object items to allow per-item validation errors
    if (Array.isArray(body)) {
      for (const item of body) {
        if (item && typeof item === 'object' && typeof (item as AppStats).device_id === 'string') {
          (item as AppStats).device_id = (item as AppStats).device_id.toLowerCase()
        }
      }
    }
    else if (body && typeof body === 'object' && typeof (body as AppStats).device_id === 'string') {
      (body as AppStats).device_id = (body as AppStats).device_id.toLowerCase()
    }
    return body
  }
  catch (e) {
    throw simpleError('invalid_json_parse_body', 'Invalid JSON body', { e })
  }
}

app.post('/', async (c) => {
  const body = await parseBodyRaw(c)
  const isBatch = Array.isArray(body)
  const events = isBatch ? body : [body]
  const requestIp = getClientIP(c)

  // Handle empty batch early - no need to acquire DB connection
  if (isBatch && events.length === 0) {
    return c.json({ status: 'ok', results: [] })
  }
  if (isBatch && events.length > MAX_STATS_BATCH_SIZE) {
    return c.json({
      error: 'stats_batch_too_large',
      message: `A stats batch can hold at most ${MAX_STATS_BATCH_SIZE} events`,
      moreInfo: { max: MAX_STATS_BATCH_SIZE, received: events.length },
    }, 413)
  }

  // Early validation of first event's app_id before using it in checks
  // Use optional chaining to safely handle null/primitive items
  const firstEvent = events[0]
  const firstAppId = (firstEvent as AppStats | null | undefined)?.app_id
  if (!firstAppId || typeof firstAppId !== 'string') {
    throw simpleError('invalid_app_id', MISSING_STRING_APP_ID)
  }
  if (!reverseDomainRegex.test(firstAppId)) {
    throw simpleError('invalid_app_id', INVALID_STRING_APP_ID)
  }

  // Validate all events in batch have valid app_ids and they all match
  if (isBatch) {
    for (let i = 1; i < events.length; i++) {
      const currentAppId = (events[i] as AppStats | null | undefined)?.app_id

      // Ensure each event has a valid string app_id in reverse-domain format
      if (!currentAppId || typeof currentAppId !== 'string') {
        return simpleError200(c, 'invalid_app_id', MISSING_STRING_APP_ID)
      }
      if (!reverseDomainRegex.test(currentAppId)) {
        return simpleError200(c, 'invalid_app_id', INVALID_STRING_APP_ID)
      }

      if (currentAppId !== firstAppId) {
        return simpleError200(c, 'mixed_app_ids', 'All events in a batch must have the same app_id')
      }
    }
  }

  // Rate limit check on app_id (all events share the same app)
  if (isLimited(c, firstAppId)) {
    return simpleRateLimit({ app_id: firstAppId })
  }

  await enforceServingPolicy(c, firstAppId)
  const appStatus = await getAppStatus(c, firstAppId)
  const appStatusByAppId = new Map<string, AppStatusResult>([[firstAppId, appStatus]])
  if (appStatus.cacheHit && requestIp !== 'unknown') {
    const blocked = await blockProviderInfrastructure(c, appStatus.block_provider_infra_requests)
    if (blocked)
      return blocked
  }
  // One decision per request: a batch follows its first event's device. A
  // request without a device id keeps the live path (no per-device bucket).
  const firstDeviceId = (firstEvent as AppStats).device_id
  const pluginState = typeof firstDeviceId === 'string' && firstDeviceId !== ''
    ? await startPluginStateRequest(c, firstAppId, firstDeviceId)
    : null
  if (pluginState) {
    const stateResponse = await statsWithPluginState(c, pluginState, events, isBatch, appStatus, appStatusByAppId, requestIp)
    if (stateResponse)
      return stateResponse
  }
  // A replay has no device waiting on it: it always takes the cached reads,
  // so most replayed events open no database connection.
  if ((getSnippetEdgeReplay(c) && isUpdatesEdgeCacheEnabled(c))
    || (typeof firstDeviceId === 'string' && firstDeviceId !== '' && shouldUseUpdatesEdgeCache(c, firstAppId, firstDeviceId)))
    return statsWithEdgeCache(c, events, isBatch, appStatus, appStatusByAppId, requestIp)

  // Plugin hot path must never hit primary. Device custom_id lives in Cloudflare
  // (Analytics Engine), not Postgres — never open primary from /stats for it.
  const pgClient = await getPgClient(c, true)
  const drizzleClient = getDrizzleClient(pgClient!, { logger: false })

  try {
    return await processStatsEvents(c, drizzleClient, events, isBatch, appStatus, appStatusByAppId, requestIp, false)
  }
  finally {
    if (pgClient)
      await closeClient(c, pgClient)
  }
})

/**
 * /stats answered from the KV plugin state (pluginState.ts): every query of
 * processStatsEvents is answered by the session. Null when a key it needs
 * is not synced yet (the caller then uses the database).
 */
async function statsWithPluginState(
  c: Context,
  pluginState: NonNullable<Awaited<ReturnType<typeof startPluginStateRequest>>>,
  events: AppStats[],
  isBatch: boolean,
  appStatus: AppStatusResult,
  appStatusByAppId: Map<string, AppStatusResult>,
  requestIp: string,
) {
  const { drizzle, lazy } = createPluginStateDatabase(c, pluginState)
  try {
    // Resolve all network-dependent reads before recording any event. Retrying
    // a partially recorded batch via the replica would otherwise count it twice.
    const versions = new Set<string>()
    const devices = new Set<string>()
    for (const event of events) {
      let parsed: AppStats
      try {
        parsed = parsePluginBody<AppStats>(c, event, statsRequestSchema)
      }
      catch {
        // processStatsEvents preserves the existing per-event validation response.
        continue
      }
      const version = parsed.version_name.split(':', 1)[0]
      if (!isInternalVersionName(version))
        versions.add(version)
      if (parsed.old_version_name)
        versions.add(parsed.old_version_name)
      if (parsed.device_id && Number(pluginState.doc.owner?.channel_device_count) > 0)
        devices.add(parsed.device_id)
    }
    const deviceDocuments = pluginState.doc.overrides === null ? devices.size : 0
    if (versions.size + deviceDocuments + 1 > MAX_PLUGIN_STATE_DOCUMENTS)
      throw new PluginStateMiss('stats batch exceeds document budget')
    await Promise.all([
      ...[...versions].map(name => pluginState.versionByName(name)),
      ...[...devices].map(id => pluginState.overrideChannelId(id)),
    ])
    const response = await processStatsEvents(c, drizzle, events, isBatch, appStatus, appStatusByAppId, requestIp, false)
    markPluginStateResponse(response, lazy.isConnected() ? 'kv-escaped' : 'kv')
    return response
  }
  catch (error) {
    if (!isPluginStateMiss(error))
      throw error
    abandonPluginStateRequest(c)
    return null
  }
  finally {
    await lazy.close()
  }
}

/**
 * /stats with the edge cache on (same UPDATES_EDGE_CACHE gate and device
 * sampling as /updates): the client connects on its first query only, so an
 * event answered from cached app-level reads opens no database connection.
 * `X-Updates-Cache` reports hit (zero queries) or miss.
 */
async function statsWithEdgeCache(
  c: Context,
  events: AppStats[],
  isBatch: boolean,
  appStatus: AppStatusResult,
  appStatusByAppId: Map<string, AppStatusResult>,
  requestIp: string,
) {
  const start = performance.now()
  const lazyClient = createLazyPgClient(c, true)
  try {
    const drizzleClient = getDrizzleClient(lazyClient.client, { logger: false })
    const response = await processStatsEvents(c, drizzleClient, events, isBatch, appStatus, appStatusByAppId, requestIp, true)
    const dbQueries = getLazyPgQueryCount(c)
    try {
      response.headers.set('X-Updates-Cache', dbQueries === 0 ? 'hit' : 'miss')
    }
    catch {
      // Immutable response headers: observability only.
    }
    const totalMs = Math.round(performance.now() - start)
    if (totalMs >= 100) {
      cloudlog({
        requestId: c.get('requestId'),
        message: 'plugin_path_timing',
        path: 'stats',
        outcome: 'total',
        totalMs,
        dbQueries,
        events: events.length,
        app_id: (events[0] as AppStats | undefined)?.app_id,
      })
    }
    return response
  }
  finally {
    await lazyClient.close()
  }
}

async function processStatsEvents(
  c: Context,
  drizzleClient: ReturnType<typeof getDrizzleClient>,
  events: AppStats[],
  isBatch: boolean,
  appStatus: AppStatusResult,
  appStatusByAppId: Map<string, AppStatusResult>,
  requestIp: string,
  edgeCache: boolean,
): Promise<Response> {
  const reads = createStatsBatchReads()
  // For single event, process directly and let errors propagate for proper status codes
  if (!isBatch) {
    const bodyParsed = parsePluginBody<AppStats>(c, events[0], statsRequestSchema)
    const result = await post(c, drizzleClient, bodyParsed, appStatus, edgeCache, reads)
    if (result.response) {
      return result.response
    }
    if (result.isOnprem) {
      return onPremiseAppResponse(c)
    }
    if (result.success) {
      if (result.snippetFill)
        await setSnippetStatsFill(c, bodyParsed.app_id, { ...result.snippetFill, replicaSource: getReadReplicaBinding(c) })
      return c.json(BRES)
    }
    if (result.error === 'need_plan_upgrade') {
      return onPremiseAppResponse(c)
    }
    return simpleError200(c, result.error!, result.message!, result.moreInfo)
  }

  // For batch, collect results and handle errors per event
  const results: BatchStatsResult[] = []
  let snippetFill: SnippetStatsFillInput | null = { blockProviderInfraRequests: false, planValidUntil: null }

  for (let i = 0; i < events.length; i++) {
    const event = events[i]
    try {
      const bodyParsed = parsePluginBody<AppStats>(c, event, statsRequestSchema)
      let eventAppStatus = appStatusByAppId.get(bodyParsed.app_id)
      if (!eventAppStatus) {
        eventAppStatus = await getAppStatus(c, bodyParsed.app_id)
        appStatusByAppId.set(bodyParsed.app_id, eventAppStatus)
        if (eventAppStatus.cacheHit && requestIp !== 'unknown') {
          const blocked = await blockProviderInfrastructure(c, eventAppStatus.block_provider_infra_requests)
          if (blocked)
            return blocked
        }
      }
      const result = await post(c, drizzleClient, bodyParsed, eventAppStatus, edgeCache, reads)
      if (result.response) {
        return result.response
      }

      if (result.isOnprem) {
        // Keep batch HTTP 200 + per-event results for backward compatibility.
        // Single-event path still returns onPremiseAppResponse (429 + headers).
        results.push({
          status: 'error',
          error: 'on_premise_app',
          message: 'On-premise app detected',
          index: i,
        })
      }
      else if (result.success) {
        snippetFill = mergeSnippetStatsFill(snippetFill, result.snippetFill)
        results.push({ status: 'ok', index: i })
      }
      else if (result.error === 'need_plan_upgrade') {
        return onPremiseAppResponse(c)
      }
      else {
        results.push({
          status: 'error',
          error: result.error,
          message: result.message,
          index: i,
          moreInfo: result.moreInfo,
        })
      }
    }
    catch (e) {
      if (isPluginStateMiss(e))
        throw e
      const err = e as Error & { cause?: { error?: string } }
      results.push({
        status: 'error',
        error: err?.cause?.error || 'processing_error',
        message: err?.message || 'Error processing event',
        index: i,
      })
    }
  }

  // For batch, return array of results
  const firstAppId = (events[0] as AppStats | undefined)?.app_id
  if (firstAppId && results.length > 0 && snippetFill
    && events.every(event => (event as AppStats | undefined)?.app_id === firstAppId)
    && results.every(result => result.status === 'ok')) {
    await setSnippetStatsFill(c, firstAppId, { ...snippetFill, replicaSource: getReadReplicaBinding(c) })
  }
  // An on-prem app's batch keeps HTTP 200 per event, with the single event's
  // cache lifetime: the snippet stores it like that 429 and stops sending the
  // app's /stats here, as it does for single events (for /stats actions,
  // onPremStats only ensures the app's store row exists).
  if (results.length > 0 && results.every(result => result.error === 'on_premise_app'))
    c.header('Cache-Control', `public, max-age=${getOnPremiseRetryAfterSeconds(c)}`)
  return c.json({ status: 'ok', results })
}

app.get('/', (c) => {
  return c.json(BRES)
})
