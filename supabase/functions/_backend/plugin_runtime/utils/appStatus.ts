import type { Context } from 'hono'
import type { DeviceDataCollection } from './deviceDataCollection.ts'
import { CacheHelper } from './cache.ts'
import { DEFAULT_DEVICE_DATA_COLLECTION, DEVICE_DATA_COLLECTION_KEYS, parseDeviceDataCollection } from './deviceDataCollection.ts'
import { missingAppReadFromFreshReplica } from './pg.ts'
import { isPluginStateServed } from './pluginStateSwitch.ts'
import { getOnPremiseRetryAfterSeconds } from './rateLimitInfo.ts'
import { updatesCacheTags } from './updatesEdgeCache.ts'
import { backgroundTask, isStripeConfigured } from './utils.ts'

const APP_STATUS_CACHE_PATH = '/.app-status-v3'
const APP_STATUS_CACHE_TTL_SECONDS = 60

export type AppStatus = 'cloud' | 'onprem' | 'cancelled'

interface AppStatusCachePayload {
  status: AppStatus
  allow_device_custom_id: boolean
  block_provider_infra_requests: boolean
  device_data_collection?: DeviceDataCollection
}

export interface AppStatusResult {
  status: AppStatus | null
  allow_device_custom_id: boolean
  block_provider_infra_requests: boolean
  device_data_collection: DeviceDataCollection
  cacheHit: boolean
}

export function defaultAppStatusMiss(): AppStatusResult {
  return {
    status: null,
    allow_device_custom_id: true,
    block_provider_infra_requests: false,
    device_data_collection: DEFAULT_DEVICE_DATA_COLLECTION,
    cacheHit: false,
  }
}

const writtenAppStatusByRequest = new WeakMap<Request, Set<string>>()

function isSameDeviceDataCollection(a: DeviceDataCollection, b: DeviceDataCollection): boolean {
  for (const key of DEVICE_DATA_COLLECTION_KEYS) {
    if (a[key] !== b[key])
      return false
  }
  return true
}

function isUnchangedCachedAppStatus(
  existing: AppStatusResult | undefined,
  status: AppStatus,
  allowDeviceCustomId: boolean,
  blockProviderInfraRequests: boolean,
  deviceDataCollection: DeviceDataCollection,
): boolean {
  if (!existing?.cacheHit)
    return false
  return existing.status === status
    && existing.allow_device_custom_id === allowDeviceCustomId
    && existing.block_provider_infra_requests === blockProviderInfraRequests
    && isSameDeviceDataCollection(parseDeviceDataCollection(existing.device_data_collection), deviceDataCollection)
}

function buildAppStatusRequest(c: Context, appId: string) {
  const helper = new CacheHelper(c)
  // Do not check helper.available synchronously — CacheHelper resolves the
  // Cache API asynchronously. matchJson/putJson/delete await ensureCache().
  return {
    helper,
    request: helper.buildRequest(APP_STATUS_CACHE_PATH, { app_id: appId }),
  }
}

export async function getAppStatus(c: Context, appId: string): Promise<AppStatusResult> {
  if (isPluginStateServed(c))
    return defaultAppStatusMiss()
  const cacheEntry = buildAppStatusRequest(c, appId)
  const payload = await cacheEntry.helper.matchJson<AppStatusCachePayload>(cacheEntry.request)
  if (!payload)
    return defaultAppStatusMiss()
  const blockProviderInfraRequests = payload.block_provider_infra_requests ?? false
  const deviceDataCollection = parseDeviceDataCollection(payload.device_data_collection)
  if (payload.status === 'cancelled' && !isStripeConfigured(c)) {
    return {
      status: 'cloud',
      allow_device_custom_id: payload.allow_device_custom_id,
      block_provider_infra_requests: blockProviderInfraRequests,
      device_data_collection: deviceDataCollection,
      cacheHit: true,
    }
  }
  return {
    status: payload.status,
    allow_device_custom_id: payload.allow_device_custom_id,
    block_provider_infra_requests: blockProviderInfraRequests,
    device_data_collection: deviceDataCollection,
    cacheHit: true,
  }
}

export function setAppStatus(
  c: Context,
  appId: string,
  status: AppStatus,
  allowDeviceCustomId: boolean,
  blockProviderInfraRequests = false,
  deviceDataCollection: DeviceDataCollection = DEFAULT_DEVICE_DATA_COLLECTION,
  existingStatus?: AppStatusResult,
) {
  if (isPluginStateServed(c))
    return Promise.resolve()
  const normalizedCollection = parseDeviceDataCollection(deviceDataCollection)
  if (isUnchangedCachedAppStatus(existingStatus, status, allowDeviceCustomId, blockProviderInfraRequests, normalizedCollection))
    return Promise.resolve()
  const rawRequest = c.req?.raw
  if (rawRequest) {
    let written = writtenAppStatusByRequest.get(rawRequest)
    const writeKey = `${appId}\0${status}\0${allowDeviceCustomId ? 1 : 0}\0${blockProviderInfraRequests ? 1 : 0}`
    if (written?.has(writeKey))
      return Promise.resolve()
    if (!written) {
      written = new Set()
      writtenAppStatusByRequest.set(rawRequest, written)
    }
    written.add(writeKey)
  }
  return backgroundTask(c, (async () => {
    const cacheEntry = buildAppStatusRequest(c, appId)
    const payload: AppStatusCachePayload = {
      status,
      allow_device_custom_id: allowDeviceCustomId,
      block_provider_infra_requests: blockProviderInfraRequests,
      device_data_collection: normalizedCollection,
    }
    const tags = updatesCacheTags(c, appId)
    await cacheEntry.helper.putJson(cacheEntry.request, payload, appStatusTtlSeconds(c, appId, status, tags), { tags })
  })())
}

/**
 * An app Capgo does not know ('onprem') keeps that status for the on-prem
 * retry window: its 429 is already cached publicly that long, and an apps
 * INSERT purges the entry through its app tag. Its devices (/stats batches
 * answer 200, so they reach the worker) then stop reading the replica every
 * minute. Only when this request read "no such app" from a replica this
 * isolate measured current at that read: the INSERT's purges stop once
 * replicas should have caught up, so a lagging replica could still miss the
 * new app after the last purge, and an answer from a read cache does not say
 * which replica produced it. Otherwise (no or unknown lag figure included),
 * or without the tag (edge cache off, nothing would evict the entry), it
 * keeps the short TTL.
 */
function appStatusTtlSeconds(c: Context, appId: string, status: AppStatus, tags: string[] | undefined) {
  if (status !== 'onprem' || !tags?.length)
    return APP_STATUS_CACHE_TTL_SECONDS
  return missingAppReadFromFreshReplica(c, appId) ? getOnPremiseRetryAfterSeconds(c) : APP_STATUS_CACHE_TTL_SECONDS
}

export async function deleteAppStatus(c: Context, appId: string) {
  const cacheEntry = buildAppStatusRequest(c, appId)
  await cacheEntry.helper.delete(cacheEntry.request)
}
