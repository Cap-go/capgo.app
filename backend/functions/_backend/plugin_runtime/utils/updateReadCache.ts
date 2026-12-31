import type { Context } from 'hono'
import type { AppInfos } from './types.ts'
import { parse } from '@std/semver'
import { CacheHelper } from './cache.ts'
import { isValidNativeBuild } from './nativeBuild.ts'
import { isPluginStateServed } from './pluginStateSwitch.ts'
import { usesCurrentEncryptionKeyIdFormat } from './plugin_compatibility.ts'
import { updatesCacheTags } from './updatesEdgeCache.ts'
import { backgroundTask, isDeprecatedPluginVersion } from './utils.ts'

const UPDATE_READ_CACHE_PATH = '/.update-read-v2'
const UPDATE_READ_CACHE_TTL_SECONDS = 60
const CHANNEL_SELF_STORE_MIN_V5 = '5.34.0'
const CHANNEL_SELF_STORE_MIN_V6 = '6.34.0'
const CHANNEL_SELF_STORE_MIN_V7 = '7.34.0'
const CHANNEL_SELF_STORE_MIN_V8 = '8.0.0'

export interface UpdateReadCachePayload {
  ownerOrg: string
  allowDeviceCustomId: boolean
  versionName: string
  keyId: string | null
  /** Unix ms when the trial behind plan_valid ends (no purge then), null when no date bounds it. */
  planValidUntil: number | null
  /** The channel's disable_auto_update is not `none` (snippet fills only; absent in older entries). */
  autoUpdateStrategy?: boolean
}

export interface UpdateReadCacheKey {
  appId: string
  platform: string
  defaultChannel: string
}

function buildUpdateReadRequest(c: Context, key: UpdateReadCacheKey) {
  const helper = new CacheHelper(c)
  return {
    helper,
    request: helper.buildRequest(UPDATE_READ_CACHE_PATH, {
      app_id: key.appId,
      platform: key.platform,
      channel: key.defaultChannel,
    }),
  }
}

export async function getUpdateReadCache(c: Context, key: UpdateReadCacheKey): Promise<UpdateReadCachePayload | null> {
  const cacheEntry = buildUpdateReadRequest(c, key)
  const payload = await cacheEntry.helper.matchJson<UpdateReadCachePayload>(cacheEntry.request)
  if (!payload?.ownerOrg || !payload.versionName || !('keyId' in payload) || !('planValidUntil' in payload))
    return null
  if (payload.planValidUntil !== null && payload.planValidUntil <= Date.now())
    return null
  return payload
}

export function setUpdateReadCache(c: Context, key: UpdateReadCacheKey, payload: UpdateReadCachePayload) {
  if (isPluginStateServed(c))
    return Promise.resolve()
  return backgroundTask(c, (async () => {
    const ttl = payload.planValidUntil === null
      ? UPDATE_READ_CACHE_TTL_SECONDS
      : Math.min(UPDATE_READ_CACHE_TTL_SECONDS, Math.floor((payload.planValidUntil - Date.now()) / 1000))
    if (ttl < 1)
      return
    const cacheEntry = buildUpdateReadRequest(c, key)
    await cacheEntry.helper.putJson(cacheEntry.request, payload, ttl, { timeoutMs: 20, tags: updatesCacheTags(c, key.appId) })
  })())
}

function usesLegacyChannelSelfStore(pluginVersion: string) {
  try {
    return isDeprecatedPluginVersion(parse(pluginVersion), CHANNEL_SELF_STORE_MIN_V5, CHANNEL_SELF_STORE_MIN_V6, CHANNEL_SELF_STORE_MIN_V7, CHANNEL_SELF_STORE_MIN_V8)
  }
  catch {
    return true
  }
}

/**
 * True only for the up-to-date /updates response.
 * Device overrides, rollouts, and a newer channel version still open Postgres
 * when they already existed at write time.
 * Accepted contract: an override or rollout created after the entry was written
 * is ignored until the 60s TTL. The TTL is not refreshed on hit. With the
 * /updates edge cache on, entries are tagged and purged on the change instead.
 */
export function canServeUpToDateFromCache(
  body: Pick<AppInfos, 'app_id' | 'device_id' | 'platform' | 'version_name' | 'version_build' | 'plugin_version' | 'key_id'>,
  payload: UpdateReadCachePayload,
  hasChannelSelfStore: boolean,
): boolean {
  if (!body.app_id || !body.device_id || !body.platform || !body.version_name || !body.version_build)
    return false
  if (body.version_build === 'unknown')
    return false
  if (!isValidNativeBuild(body.version_build))
    return false
  if (hasChannelSelfStore && usesLegacyChannelSelfStore(body.plugin_version || '0.0.0'))
    return false
  try {
    if (parse(body.plugin_version || '0.0.0').major === 4)
      return false
  }
  catch {
    return false
  }
  if (body.key_id && payload.keyId && body.key_id !== payload.keyId) {
    try {
      if (usesCurrentEncryptionKeyIdFormat(parse(body.plugin_version || '0.0.0')))
        return false
    }
    catch {
      return false
    }
  }
  return payload.versionName === body.version_name
}
