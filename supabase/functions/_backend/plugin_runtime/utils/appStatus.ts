import type { Context } from 'hono'
import type { DeviceDataCollection } from './deviceDataCollection.ts'
import { CacheHelper } from './cache.ts'
import { isPluginStateServed } from './pluginStateSwitch.ts'
import { DEFAULT_DEVICE_DATA_COLLECTION, parseDeviceDataCollection } from './deviceDataCollection.ts'
import { missingAppReadSource } from './pg.ts'
import { getOnPremiseRetryAfterSeconds } from './rateLimitInfo.ts'
import { edgeCacheTtlForReplicaLag, isReadReplicaSource } from './replicaFreshness.ts'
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
  const cacheEntry = buildAppStatusRequest(c, appId)
  const payload = await cacheEntry.helper.matchJson<AppStatusCachePayload>(cacheEntry.request)
  if (!payload) {
    return {
      status: null,
      allow_device_custom_id: true,
      block_provider_infra_requests: false,
      device_data_collection: DEFAULT_DEVICE_DATA_COLLECTION,
      cacheHit: false,
    }
  }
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
) {
  if (isPluginStateServed(c))
    return Promise.resolve()
  return backgroundTask(c, (async () => {
    const cacheEntry = buildAppStatusRequest(c, appId)
    const payload: AppStatusCachePayload = {
      status,
      allow_device_custom_id: allowDeviceCustomId,
      block_provider_infra_requests: blockProviderInfraRequests,
      device_data_collection: parseDeviceDataCollection(deviceDataCollection),
    }
    const tags = updatesCacheTags(c, appId)
    await cacheEntry.helper.putJson(cacheEntry.request, payload, await appStatusTtlSeconds(c, appId, status, tags), { tags })
  })())
}

/**
 * An app Capgo does not know ('onprem') keeps that status for the on-prem
 * retry window: its 429 is already cached publicly that long, and an apps
 * INSERT purges the entry through its app tag. Its devices (/stats batches
 * answer 200, so they reach the worker) then stop reading the replica every
 * minute. Only when this request read "no such app" from a replica that is
 * not measured behind: the INSERT's purges stop once replicas should have
 * caught up, so a lagging replica could still miss the new app after the
 * last purge, and an answer from a read cache does not say which replica
 * produced it. Otherwise, or without the tag (edge cache off, nothing would
 * evict the entry), it keeps the short TTL.
 */
async function appStatusTtlSeconds(c: Context, appId: string, status: AppStatus, tags: string[] | undefined) {
  if (status !== 'onprem' || !tags?.length)
    return APP_STATUS_CACHE_TTL_SECONDS
  const source = missingAppReadSource(c, appId)
  if (!source || !isReadReplicaSource(source))
    return APP_STATUS_CACHE_TTL_SECONDS
  const retryAfter = getOnPremiseRetryAfterSeconds(c)
  return await edgeCacheTtlForReplicaLag(c, retryAfter, source) < retryAfter ? APP_STATUS_CACHE_TTL_SECONDS : retryAfter
}

export async function deleteAppStatus(c: Context, appId: string) {
  const cacheEntry = buildAppStatusRequest(c, appId)
  await cacheEntry.helper.delete(cacheEntry.request)
}
