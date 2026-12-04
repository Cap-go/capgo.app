import type { Context } from 'hono'
import type { MiddlewareKeyVariables } from './hono.ts'
import type { RlsPrincipal } from './pg_rls.ts'
import { parse } from '@std/semver'
import { getRuntimeKey } from 'hono/adapter'
import { CacheHelper } from './cache.ts'
import { quickError } from './hono.ts'
import { cloudlogErr, serializeError } from './logging.ts'
import { withRlsContext } from './pg_rls.ts'
import {
  CHANNEL_SELF_STORE_MIN_V5,
  CHANNEL_SELF_STORE_MIN_V6,
  CHANNEL_SELF_STORE_MIN_V7,
  CHANNEL_SELF_STORE_MIN_V8,
  CHANNEL_SELF_STORE_PLACEHOLDER_PLUGIN_VERSION,
  isLegacyChannelSelfStorePluginVersion,
} from './plugin_compatibility.ts'
import { isDeprecatedPluginVersion } from './utils.ts'

const CHANNEL_SELF_CACHE_PATH = '/.channel-self-override-v1'
const CHANNEL_SELF_CACHE_TTL_SECONDS = 60
const CHANNEL_SELF_KV_CACHE_TTL_SECONDS = 60

// TODO: Delete this legacy channel_self KV/cache bridge once old plugin versions are no longer used. // NOSONAR
// The cache layer only exists for those old versions so channel_self writes do not hit the primary database.
export interface ChannelSelfOverride {
  app_id: string
  device_id: string
  channel_id: {
    id: number
  }
}

export interface ChannelSelfOverrideWrite {
  app_id: string
  device_id: string
  channel_id: number
  plugin_version?: string | null
}

interface ChannelSelfOverridePayload {
  app_id: string
  device_id: string
  channel_id: number
  updated_at: string
}

type ChannelSelfOverrideCacheEntry = ChannelSelfOverridePayload | { missing: true }

type ChannelSelfContext = Context<MiddlewareKeyVariables>
type ChannelSelfOverrideSyncInput = Omit<ChannelSelfOverrideWrite, 'plugin_version'>

function getChannelSelfStore(c: ChannelSelfContext) {
  return c.env?.CHANNEL_SELF_STORE ?? null
}

function buildChannelSelfStoreKey(appId: string, deviceId: string) {
  return `channel_self:v1:${encodeURIComponent(appId)}:${encodeURIComponent(deviceId)}`
}

function buildChannelSelfCacheRequest(cache: CacheHelper, appId: string, deviceId: string) {
  return cache.buildRequest(CHANNEL_SELF_CACHE_PATH, {
    app_id: appId,
    device_id: deviceId,
  })
}

function toPayload(appId: string, deviceId: string, override: ChannelSelfOverride): ChannelSelfOverridePayload {
  return {
    app_id: appId,
    device_id: deviceId,
    channel_id: override.channel_id.id,
    updated_at: new Date().toISOString(),
  }
}

function fromPayload(appId: string, deviceId: string, payload: ChannelSelfOverridePayload | null): ChannelSelfOverride | null {
  if (
    payload?.app_id !== appId
    || payload.device_id !== deviceId
    || typeof payload.channel_id !== 'number'
  ) {
    return null
  }

  return {
    app_id: payload.app_id,
    device_id: payload.device_id,
    channel_id: {
      id: payload.channel_id,
    },
  }
}

export function isChannelSelfStoreEnabled(c: ChannelSelfContext) {
  return Boolean(getChannelSelfStore(c))
}

function shouldRequireChannelSelfStore() {
  // Supabase/Deno fallback cannot bind Cloudflare KV; Cloudflare API traffic must fail if the KV binding is missing.
  return getRuntimeKey() === 'workerd'
}

export function shouldSyncChannelSelfOverrideForPluginVersion(pluginVersion: string | null | undefined) {
  if (!pluginVersion)
    return false

  return isLegacyChannelSelfStorePluginVersion(pluginVersion)
}

export function shouldReadChannelSelfOverrideForPluginVersion(pluginVersion: string | null | undefined) {
  if (!pluginVersion)
    return true
  if (pluginVersion === CHANNEL_SELF_STORE_PLACEHOLDER_PLUGIN_VERSION)
    return true

  try {
    return isDeprecatedPluginVersion(
      parse(pluginVersion),
      CHANNEL_SELF_STORE_MIN_V5,
      CHANNEL_SELF_STORE_MIN_V6,
      CHANNEL_SELF_STORE_MIN_V7,
      CHANNEL_SELF_STORE_MIN_V8,
    )
  }
  catch {
    return true
  }
}

function shouldDeleteChannelSelfOverrideForPluginVersion(pluginVersion: string | null | undefined) {
  return shouldReadChannelSelfOverrideForPluginVersion(pluginVersion)
}

// Read as the caller (RLS), like the supabase-js client this replaced.
async function getChannelSelfOverridePluginVersion(c: ChannelSelfContext, principal: RlsPrincipal, appId: string, deviceId: string) {
  try {
    return await withRlsContext(c, principal, async (client) => {
      const result = await client.query<{ plugin_version: string | null }>(
        'SELECT plugin_version FROM public.devices WHERE app_id = $1 AND device_id = $2 LIMIT 2',
        [appId, deviceId.toLowerCase()],
      )
      if (result.rows.length > 1)
        throw new Error('Multiple devices matched')
      return result.rows[0]?.plugin_version ?? null
    })
  }
  catch (error) {
    quickError(500, 'device_error', 'Error reading device plugin version', { error, app_id: appId, device_id: deviceId })
  }
}

export async function syncLegacyChannelSelfOverrideForDevice(c: ChannelSelfContext, principal: RlsPrincipal, override: ChannelSelfOverrideSyncInput) {
  const pluginVersion = await getChannelSelfOverridePluginVersion(c, principal, override.app_id, override.device_id)
  return syncChannelSelfOverride(c, {
    ...override,
    plugin_version: pluginVersion,
  })
}

export async function syncLegacyChannelSelfOverrideDeleteForDevice(c: ChannelSelfContext, principal: RlsPrincipal, appId: string, deviceId: string) {
  const pluginVersion = await getChannelSelfOverridePluginVersion(c, principal, appId, deviceId)
  return syncChannelSelfOverrideDelete(c, appId, deviceId, pluginVersion)
}

export async function syncChannelSelfOverride(c: ChannelSelfContext, override: ChannelSelfOverrideWrite) {
  if (!shouldSyncChannelSelfOverrideForPluginVersion(override.plugin_version))
    return true

  if (!isChannelSelfStoreEnabled(c)) {
    if (shouldRequireChannelSelfStore()) {
      cloudlogErr({ requestId: c.get('requestId'), message: 'Missing channel_self override store binding', app_id: override.app_id, device_id: override.device_id })
      return false
    }
    return true
  }

  const normalizedDeviceId = override.device_id.toLowerCase()
  return setChannelSelfOverride(c, override.app_id, normalizedDeviceId, {
    app_id: override.app_id,
    device_id: normalizedDeviceId,
    channel_id: {
      id: override.channel_id,
    },
  })
}

export async function syncChannelSelfOverrideDelete(c: ChannelSelfContext, appId: string, deviceId: string, pluginVersion?: string | null) {
  if (!shouldDeleteChannelSelfOverrideForPluginVersion(pluginVersion))
    return true

  if (!isChannelSelfStoreEnabled(c)) {
    if (shouldRequireChannelSelfStore()) {
      cloudlogErr({ requestId: c.get('requestId'), message: 'Missing channel_self override store binding', app_id: appId, device_id: deviceId })
      return false
    }
    return true
  }

  return deleteChannelSelfOverride(c, appId, deviceId.toLowerCase())
}

export async function getChannelSelfOverride(c: ChannelSelfContext, appId: string, deviceId: string): Promise<ChannelSelfOverride | null> {
  const store = getChannelSelfStore(c)
  if (!store)
    return null

  const cache = new CacheHelper(c)
  const cacheRequest = buildChannelSelfCacheRequest(cache, appId, deviceId)
  const cachedEntry = await cache.matchJson<ChannelSelfOverrideCacheEntry>(cacheRequest)
  if (cachedEntry && 'missing' in cachedEntry && cachedEntry.missing === true)
    return null
  const cachedOverride = fromPayload(appId, deviceId, cachedEntry && !('missing' in cachedEntry) ? cachedEntry : null)
  if (cachedOverride)
    return cachedOverride

  const key = buildChannelSelfStoreKey(appId, deviceId)
  try {
    const payload = await store.get<ChannelSelfOverridePayload>(key, {
      type: 'json',
      cacheTtl: CHANNEL_SELF_KV_CACHE_TTL_SECONDS,
    })
    const override = fromPayload(appId, deviceId, payload)
    await cache.putJson(
      cacheRequest,
      override && payload ? payload : { missing: true },
      CHANNEL_SELF_CACHE_TTL_SECONDS,
    )
    return override
  }
  catch (error) {
    cloudlogErr({ requestId: c.get('requestId'), message: 'Error reading channel_self override store', app_id: appId, device_id: deviceId, error: serializeError(error) })
    return null
  }
}

export async function setChannelSelfOverride(c: ChannelSelfContext, appId: string, deviceId: string, override: ChannelSelfOverride) {
  const store = getChannelSelfStore(c)
  if (!store)
    return false

  const key = buildChannelSelfStoreKey(appId, deviceId)
  const payload = toPayload(appId, deviceId, override)
  try {
    await store.put(key, JSON.stringify(payload))
    const cache = new CacheHelper(c)
    await cache.putJson(buildChannelSelfCacheRequest(cache, appId, deviceId), payload, CHANNEL_SELF_CACHE_TTL_SECONDS)
    return true
  }
  catch (error) {
    cloudlogErr({ requestId: c.get('requestId'), message: 'Error writing channel_self override store', app_id: appId, device_id: deviceId, error: serializeError(error) })
    return false
  }
}

export async function deleteChannelSelfOverride(c: ChannelSelfContext, appId: string, deviceId: string) {
  const store = getChannelSelfStore(c)
  if (!store)
    return false

  const key = buildChannelSelfStoreKey(appId, deviceId)
  try {
    await store.delete(key)
    const cache = new CacheHelper(c)
    await cache.delete(buildChannelSelfCacheRequest(cache, appId, deviceId))
    return true
  }
  catch (error) {
    cloudlogErr({ requestId: c.get('requestId'), message: 'Error deleting channel_self override store', app_id: appId, device_id: deviceId, error: serializeError(error) })
    return false
  }
}
